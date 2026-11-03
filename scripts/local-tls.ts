/** Explicit local acceptance TLS. This is a fixed loopback bridge, never an
 * open proxy: each listener has exactly one Host direct socket as its target. */
import { execFile } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { Agent, request as httpRequest, type ClientRequest, type IncomingMessage, type RequestOptions } from 'node:http';
import { createServer } from 'node:https';
import { connect, type Socket } from 'node:net';
import { join, relative, resolve, sep } from 'node:path';
import { getCACertificates, rootCertificates, setDefaultCACertificates } from 'node:tls';
import { promisify } from 'node:util';

const ROOT = resolve(import.meta.dirname, '..');
const ownedTrust = new Map<string, { count: number; added: boolean }>();

/** Bound reuse from request dispatch, which precedes workerd's five-second
 * post-response idle period even when Node processes the response late. This
 * deadline never limits an active request: it only decides whether to reuse. */
export class LocalTlsUpstreamAgent extends Agent {
  private readonly reuseDeadlines = new WeakMap<Socket, number>();

  constructor() {
    // FIFO lets Node discard destroyed entries at the head before selection.
    // Keep active sockets unlimited so long-lived SSE cannot block other work.
    super({ keepAlive: true, maxFreeSockets: 8, scheduling: 'fifo' });
  }

  request(options: RequestOptions, onResponse: (response: IncomingMessage) => void): ClientRequest {
    const started = performance.now();
    // Timers and socket EOF callbacks can be delayed. Retire expired free sockets
    // synchronously before dispatch; do not mutate Agent's pool arrays or retry.
    for (const sockets of Object.values(this.freeSockets)) {
      for (const socket of sockets ?? []) {
        const deadline = this.reuseDeadlines.get(socket);
        if (deadline === undefined || started >= deadline) socket.destroy();
      }
    }
    const request = httpRequest({ ...options, agent: this }, onResponse);
    request.once('socket', socket => this.reuseDeadlines.set(socket, started + 4_000));
    return request;
  }

  override keepSocketAlive(socket: Socket): boolean {
    // Node 24 returns a boolean; the pinned @types/node still declares void.
    const retained: unknown = super.keepSocketAlive(socket);
    if (retained !== true) return false;
    const remaining = Math.floor((this.reuseDeadlines.get(socket) ?? 0) - performance.now());
    if (remaining <= 0) return false;
    socket.setTimeout(remaining);
    return true;
  }

  override reuseSocket(socket: Socket, request: ClientRequest): void {
    socket.setTimeout(0);
    super.reuseSocket(socket, request);
  }
}

/** Preserve existing trust and independently owned stacks, including out-of-order
 * cleanup. Changing default CAs adds trust; certificate verification stays on. */
export function trustLocalCertificate(certificate: string): () => void {
  const identity = new X509Certificate(certificate).fingerprint256;
  const same = (value: string) => new X509Certificate(value).fingerprint256 === identity;
  const entry = ownedTrust.get(identity);
  if (entry) entry.count++;
  else {
    const current = getCACertificates('default');
    const added = !current.some(same);
    if (added) setDefaultCACertificates([...current, certificate]);
    ownedTrust.set(identity, { count: 1, added });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = ownedTrust.get(identity)!;
    if (--current.count !== 0) return;
    if (current.added) setDefaultCACertificates(getCACertificates('default').filter(value => !same(value)));
    ownedTrust.delete(identity);
  };
}

function port(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1024 || value > 65535) throw new Error('Local TLS requires an explicit high loopback port');
}

export interface LocalTlsGateway { origin: string; upstreamPort: number }
export interface LocalTlsBridge {
  certificate: string;
  /** A network service binding; Miniflare 5 does not accept a network directly
   * as outboundService, so localTlsNetworkWorker supplies the supported hop. */
  networkService: { network: { allow: string[]; deny: string[]; tlsOptions: { trustBrowserCas: true; trustedCertificates: string[] } } };
  dispose(): Promise<void>;
}

function validRequest(request: IncomingMessage, authority: string): boolean {
  const target = request.url ?? '';
  const hostCount = request.rawHeaders.filter((header, index) => index % 2 === 0 && header.toLowerCase() === 'host').length;
  return hostCount === 1 && request.headers.host === authority && target.startsWith('/') && !target.startsWith('//')
    && !/[\\#\u0000-\u0020\u007f]/.test(target);
}

/** Keys always live below the repository's ignored .local directory. A fresh
 * certificate is used for each stack; no key is embedded or written to logs. */
export async function startLocalTlsBridge(gateways: LocalTlsGateway[]): Promise<LocalTlsBridge> {
  if (!gateways.length) throw new Error('Local TLS needs a fixed gateway');
  const listeners = new Set<number>();
  for (const gateway of gateways) {
    const parsed = new URL(gateway.origin);
    if (parsed.protocol !== 'https:' || parsed.hostname !== '127.0.0.1' || parsed.origin !== gateway.origin)
      throw new Error('Local TLS origins must be canonical HTTPS numeric loopback origins');
    port(Number(parsed.port)); port(gateway.upstreamPort);
    if (listeners.has(Number(parsed.port)) || Number(parsed.port) === gateway.upstreamPort) throw new Error('Local TLS ports must be distinct');
    listeners.add(Number(parsed.port));
  }
  if (gateways.some(gateway => listeners.has(gateway.upstreamPort))) throw new Error('Local TLS cannot proxy to a gateway');
  const canonicalRoot = await realpath(ROOT);
  const ownedDirectories: { path: string; canonical: string; ino: number; dev: number; birthtimeMs: number }[] = [];
  const rememberDirectory = async (path: string) => {
    const [stat, canonical] = await Promise.all([lstat(path), realpath(path)]);
    if (!stat.isDirectory() || stat.isSymbolicLink() || relative(canonicalRoot, canonical) !== relative(ROOT, path))
      throw new Error('Local TLS private directory must be a real workspace directory');
    ownedDirectories.push({ path, canonical, ino: stat.ino, dev: stat.dev, birthtimeMs: stat.birthtimeMs });
  };
  const local = join(ROOT, '.local'), parent = join(local, 'tls');
  await mkdir(local, { recursive: true }); await rememberDirectory(local);
  await mkdir(parent, { recursive: true }); await rememberDirectory(parent);
  const directory = await mkdtemp(join(parent, 'acceptance-'));
  if (!resolve(directory).startsWith(`${resolve(parent)}${sep}`)) throw new Error('Local TLS directory escaped its private workspace');
  await rememberDirectory(directory);
  const servers: ReturnType<typeof createServer>[] = [], sockets = new Set<Socket>(), agents: Agent[] = [];
  let releaseTrust: (() => void) | undefined, disposed = false;
  const track = (socket: Socket) => { if (sockets.has(socket)) return; sockets.add(socket); socket.once('close', () => sockets.delete(socket)); };
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    try {
      const closed = servers.map(server => new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())));
      for (const agent of agents) agent.destroy();
      for (const socket of sockets) socket.destroy();
      await Promise.all(closed);
    } finally {
      releaseTrust?.();
      // Check the original directory identities immediately before recursive
      // removal. A replaced directory or junction is never a cleanup target.
      for (const owned of ownedDirectories) {
        const [stat, canonical] = await Promise.all([lstat(owned.path), realpath(owned.path)]);
        if (!stat.isDirectory() || stat.isSymbolicLink() || canonical !== owned.canonical
          || stat.ino !== owned.ino || stat.dev !== owned.dev || stat.birthtimeMs !== owned.birthtimeMs)
          throw new Error('Local TLS cleanup refused a replaced private directory');
      }
      await rm(directory, { recursive: true, force: true });
    }
  };
  try {
    await chmod(directory, 0o700);
    const keyFile = join(directory, 'key.pem'), certificateFile = join(directory, 'certificate.pem');
    const candidates = process.platform === 'win32' ? ['openssl', 'C:/Program Files/Git/usr/bin/openssl.exe'] : ['openssl'];
    let generated = false;
    for (const executable of candidates) {
      try {
        await promisify(execFile)(executable, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
          '-subj', '/CN=Poster local acceptance', '-addext', 'subjectAltName=IP:127.0.0.1',
          '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', keyFile, '-out', certificateFile], { windowsHide: true });
        generated = true; break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Local TLS certificate generation failed');
      }
    }
    if (!generated) throw new Error('Explicit local TLS requires OpenSSL (Git for Windows includes it)');
    await chmod(keyFile, 0o600);
    const [key, certificate] = await Promise.all([readFile(keyFile, 'utf8'), readFile(certificateFile, 'utf8')]);
    releaseTrust = trustLocalCertificate(certificate);
    for (const gateway of gateways) {
      const authority = new URL(gateway.origin).host;
      // Bound idle retention without a finite active limit that SSE could exhaust.
      const agent = new LocalTlsUpstreamAgent(); agents.push(agent);
      const server = createServer({ key, cert: certificate, minVersion: 'TLSv1.2', requestTimeout: 30_000, headersTimeout: 10_000 }, (request, response) => {
        if (!validRequest(request, authority)) { response.writeHead(400).end(); return; }
        // workerd's PROXY direct socket reads this absolute target as request.url;
        // only the configured origin is authoritative. Headers and bytes pass through.
        const upstream = agent.request({ hostname: '127.0.0.1', port: gateway.upstreamPort, method: request.method,
          path: `${gateway.origin}${request.url}`, headers: request.rawHeaders }, incoming => {
          response.writeHead(incoming.statusCode ?? 502, incoming.rawHeaders);
          incoming.on('error', () => response.destroy());
          incoming.pipe(response);
        });
        upstream.on('socket', track);
        upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
        request.on('aborted', () => upstream.destroy());
        // A successful response also emits close; abort only interrupted transfers.
        response.on('close', () => { if (!response.writableFinished) upstream.destroy(); });
        request.pipe(upstream);
      });
      server.on('connection', track);
      server.on('connect', (_request, socket) => socket.end('HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n'));
      server.on('upgrade', (request, socket, head) => {
        if (!validRequest(request, authority) || request.method !== 'GET' || request.headers.upgrade?.toLowerCase() !== 'websocket') {
          socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); return;
        }
        socket.pause();
        const upstream = connect({ host: '127.0.0.1', port: gateway.upstreamPort });
        track(upstream);
        upstream.setTimeout(10_000, () => upstream.destroy());
        upstream.on('connect', () => {
          upstream.setTimeout(0);
          const headers: string[] = [];
          for (let index = 0; index < request.rawHeaders.length; index += 2) headers.push(`${request.rawHeaders[index]}: ${request.rawHeaders[index + 1]}`);
          upstream.write(`GET ${gateway.origin}${request.url} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`);
          if (head.length) upstream.write(head);
          socket.pipe(upstream); upstream.pipe(socket); socket.resume();
        });
        upstream.on('error', () => socket.destroy()); socket.on('error', () => upstream.destroy());
        upstream.on('close', () => socket.destroy()); socket.on('close', () => upstream.destroy());
      });
      await new Promise<void>((done, reject) => {
        server.once('error', reject);
        server.listen(Number(new URL(gateway.origin).port), '127.0.0.1', () => { server.off('error', reject); done(); });
      });
      servers.push(server);
    }
    return { certificate, networkService: { network: { allow: ['public', 'private', '240.0.0.0/4'], deny: [],
      // Match Miniflare's default internet service: Windows additionally needs
      // Node's bundled roots; NODE_EXTRA_CA_CERTS remains additive everywhere.
      tlsOptions: { trustBrowserCas: true, trustedCertificates: [
        ...(process.platform === 'win32' ? rootCertificates : []), ...getCACertificates('extra'), certificate,
      ] } } }, dispose };
  } catch (error) {
    try { await dispose(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Local TLS startup and cleanup failed'); }
    throw error;
  }
}

export function localTlsNetworkWorker(bridge: Pick<LocalTlsBridge, 'networkService'>) {
  return { name: 'poster-local-tls-network', modules: true, compatibilityDate: '2026-08-18',
    script: 'export default { fetch(request, env) { return env.LOCAL_NETWORK.fetch(request); } }',
    serviceBindings: { LOCAL_NETWORK: bridge.networkService } };
}
