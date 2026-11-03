import { afterAll, beforeAll, expect, test } from 'vitest';
import { createServer } from 'node:net';
import { request } from 'node:https';
import { X509Certificate } from 'node:crypto';
import { connect as tlsConnect, getCACertificates, setDefaultCACertificates } from 'node:tls';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { localTlsNetworkWorker, startLocalTlsBridge, trustLocalCertificate, type LocalTlsBridge } from '../../scripts/local-tls.ts';

async function unusedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture address');
  await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
  return address.port;
}
function httpsStatus(origin: string, options: { path?: string; headers?: Record<string, string>; servername?: string; ca?: string[] } = {}): Promise<number> {
  return new Promise((done, reject) => {
    const req = request(origin, { servername: '', ...options, agent: false }, response => { response.resume(); response.on('end', () => done(response.statusCode!)); });
    req.on('error', reject); req.end();
  });
}
let bridge: LocalTlsBridge, runtime: Miniflare, origin: string, upstreamPort: number;
let bundleOrigin: string, casOrigin: string;
const originalTrust = getCACertificates('default');
beforeAll(async () => {
  const publicPort = await unusedPort();
  upstreamPort = await unusedPort();
  origin = `https://127.0.0.1:${publicPort}`;
  const bundlePort = await unusedPort(), bundleUpstream = await unusedPort(), casPort = await unusedPort(), casUpstream = await unusedPort();
  bundleOrigin = `https://127.0.0.1:${bundlePort}`; casOrigin = `https://127.0.0.1:${casPort}`;
  bridge = await startLocalTlsBridge([{ origin, upstreamPort }, { origin: bundleOrigin, upstreamPort: bundleUpstream }, { origin: casOrigin, upstreamPort: casUpstream }]);
  try {
    runtime = new Miniflare(convertV4MiniflareOptions({ host: '127.0.0.1', port: 0, workers: [{
      name: 'fixture', modules: true, compatibilityDate: '2026-08-18',
      unsafeDirectSockets: [upstreamPort, bundleUpstream, casUpstream].map(port => ({ host: '127.0.0.1', port, proxy: true })),
      script: `export default { async fetch(request) {
        // Transport fixture only: the real Host/CAS save is covered by E2E.
        if (new URL(request.url).pathname === '/cross-origin-fixture') {
          return Response.json({ url:request.url, method:request.method, origin:request.headers.get('origin'),
            authorization:request.headers.get('authorization'), preflightMethod:request.headers.get('access-control-request-method'),
            preflightHeaders:request.headers.get('access-control-request-headers'), body:await request.text() },
            {headers:{'access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,OPTIONS',
              'access-control-allow-headers':'Authorization,Content-Type,Range','access-control-expose-headers':'Content-Range'}});
        }
        if (request.headers.get('upgrade') === 'websocket') {
          const pair = new WebSocketPair(); pair[1].accept();
          pair[1].addEventListener('message', event => pair[1].send(JSON.stringify({ url:request.url, message:event.data })));
          return new Response(null, {status:101, webSocket:pair[0]});
        }
        return Response.json({ url:request.url, origin:request.headers.get('origin'), cookie:request.headers.get('cookie'),
          csrf:request.headers.get('x-csrf-token'), body:await request.text() },
          {headers:{'set-cookie':'__Host-fixture=fixture-only; Secure; HttpOnly; SameSite=Lax; Path=/'}});
      } }`,
    }, {
      name: 'outbound', modules: true, compatibilityDate: '2026-08-18', outboundService: 'poster-local-tls-network',
      script: `export default { async fetch(request) { try { return await fetch(new URL(request.url).searchParams.get('target')); }
        catch { return new Response('certificate validation rejected', {status:502}); } } }`,
    }, localTlsNetworkWorker(bridge)] }));
    await runtime.ready;
  } catch (error) { await bridge.dispose(); throw error; }
}, 60_000);
afterAll(async () => { try { await runtime?.dispose(); } finally { await bridge?.dispose(); } }, 30_000);

test('preserves HTTPS request origin, session cookie, CSRF header, response cookie and bytes through workerd', async () => {
  const response = await fetch(`${origin}/fixture?query=1`, { method: 'POST', headers: {
    origin, cookie: '__Host-fixture=fixture-only', 'x-csrf-token': 'fixture-csrf' }, body: 'unchanged body' });
  expect(response.status).toBe(200);
  expect(response.headers.getSetCookie()).toEqual(['__Host-fixture=fixture-only; Secure; HttpOnly; SameSite=Lax; Path=/']);
  expect(await response.json()).toEqual({ url: `${origin}/fixture?query=1`, origin,
    cookie: '__Host-fixture=fixture-only', csrf: 'fixture-csrf', body: 'unchanged body' });
});

test('preserves WebSocket upgrade origin and bidirectional frames', async () => {
  const socket = new WebSocket(`${origin.replace('https:', 'wss:')}/socket`);
  try {
    const result = await new Promise<string>((done, reject) => {
      socket.addEventListener('open', () => socket.send('fixture frame'));
      socket.addEventListener('message', event => done(String(event.data)));
      socket.addEventListener('error', () => reject(new Error('Fixture WebSocket failed')));
    });
    expect(JSON.parse(result)).toEqual({ url: `${origin}/socket`, message: 'fixture frame' });
  } finally { socket.close(); }
}, 15_000);

test('preserves all three fixed HTTPS origins and third-origin preflight, authorization and response headers', async () => {
  const worker = await runtime.getWorker('outbound');
  for (const target of [origin, bundleOrigin, casOrigin]) {
    const response = await worker.fetch(`http://fixture/?target=${encodeURIComponent(`${target}/outbound`)}`);
    expect(response.status).toBe(200);
    expect((await response.json() as { url: string }).url).toBe(`${target}/outbound`);
  }
  const preflight = await fetch(`${casOrigin}/cross-origin-fixture`, { method: 'OPTIONS', headers: {
    origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type',
  } });
  expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
  expect(preflight.headers.get('access-control-allow-methods')).toBe('GET,POST,OPTIONS');
  expect(preflight.headers.get('access-control-allow-headers')).toBe('Authorization,Content-Type,Range');
  expect(await preflight.json()).toEqual({ url: `${casOrigin}/cross-origin-fixture`, method: 'OPTIONS', origin,
    authorization: null, preflightMethod: 'POST', preflightHeaders: 'authorization,content-type', body: '' });
  const transfer = await fetch(`${casOrigin}/cross-origin-fixture`, { method: 'POST', headers: {
    origin, authorization: 'Bearer fixture-only', 'content-type': 'application/octet-stream',
  }, body: 'unchanged fixture bytes' });
  expect(transfer.headers.get('access-control-expose-headers')).toBe('Content-Range');
  expect(await transfer.json()).toEqual({ url: `${casOrigin}/cross-origin-fixture`, method: 'POST', origin,
    authorization: 'Bearer fixture-only', preflightMethod: null, preflightHeaders: null, body: 'unchanged fixture bytes' });
  expect(await httpsStatus(casOrigin, { headers: { host: new URL(origin).host } })).toBe(400);
});

test('refuses foreign authority, absolute target, scheme-relative target and hostname mismatch', async () => {
  expect(await httpsStatus(origin, { headers: { host: 'example.com' } })).toBe(400);
  expect(await httpsStatus(origin, { path: 'https://example.com/data' })).toBe(400);
  expect(await httpsStatus(origin, { path: '//example.com/data' })).toBe(400);
  await expect(httpsStatus(origin, { servername: 'localhost' })).rejects.toMatchObject({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
  await expect(httpsStatus(origin, { ca: originalTrust })).rejects.toMatchObject({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
});

test('rejects duplicate Host headers and CONNECT instead of forwarding ambiguous authority', async () => {
  for (const raw of [`GET / HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nHost: example.com\r\n\r\n`,
    `CONNECT example.com:443 HTTP/1.1\r\nHost: ${new URL(origin).host}\r\n\r\n`]) {
    const response = await new Promise<string>((done, reject) => {
      const socket = tlsConnect({ host: '127.0.0.1', port: Number(new URL(origin).port) }, () => socket.write(raw));
      socket.on('error', reject); socket.once('data', data => { done(data.toString()); socket.destroy(); });
    });
    expect(response).toMatch(/^HTTP\/1.1 (400|405) /);
  }
});

test('workerd trusts the explicit certificate while continuing to validate hostnames', async () => {
  const worker = await runtime.getWorker('outbound');
  const trusted = await worker.fetch(`http://fixture/?target=${encodeURIComponent(`${origin}/outbound`)}`);
  expect(trusted.status).toBe(200);
  expect((await trusted.json() as { url: string }).url).toBe(`${origin}/outbound`);
  const wrongName = await worker.fetch(`http://fixture/?target=${encodeURIComponent(`${origin.replace('127.0.0.1', 'localhost')}/outbound`)}`);
  expect(wrongName.status).toBe(502);
  const otherOrigin = `https://127.0.0.1:${await unusedPort()}`;
  const unrelated = await startLocalTlsBridge([{ origin: otherOrigin, upstreamPort }]);
  try {
    // Node now trusts both certificates; the workerd service was explicitly
    // configured with only the first one and must reject this different CA.
    expect(await httpsStatus(otherOrigin)).toBe(200);
    const untrusted = await worker.fetch(`http://fixture/?target=${encodeURIComponent(`${otherOrigin}/outbound`)}`);
    expect(untrusted.status).toBe(502);
  } finally { await unrelated.dispose(); }
});

test('restores trust on failed startup and after overlapping owners close out of order', async () => {
  const trustBefore = getCACertificates('default');
  const port = await unusedPort();
  const other = await startLocalTlsBridge([{ origin: `https://127.0.0.1:${port}`, upstreamPort: await unusedPort() }]);
  const keepAlive = trustLocalCertificate(other.certificate);
  try {
    await other.dispose();
    expect(getCACertificates('default').map(value => new X509Certificate(value).fingerprint256)).toContain(new X509Certificate(other.certificate).fingerprint256);
    const duringOther = getCACertificates('default');
    await expect(startLocalTlsBridge([{ origin, upstreamPort: await unusedPort() }])).rejects.toMatchObject({ code: 'EADDRINUSE' });
    expect(getCACertificates('default')).toEqual(duringOther);
  } finally { keepAlive(); keepAlive(); await other.dispose(); }
  expect(getCACertificates('default')).toEqual(trustBefore);
  expect(await httpsStatus(origin)).toBe(200);
  setDefaultCACertificates([...trustBefore, other.certificate]);
  try {
    const preconfigured = getCACertificates('default');
    const release = trustLocalCertificate(other.certificate);
    release();
    expect(getCACertificates('default')).toEqual(preconfigured);
  } finally { setDefaultCACertificates(trustBefore); }
}, 30_000);

test.each(['https://localhost:20000', 'https://0.0.0.0:20000', 'https://127.1:20000', 'https://127.0.0.1:443',
  'https://127.0.0.1:20000/path', 'https://127.0.0.1:20000@evil.test'])('rejects noncanonical or non-loopback gateway %s', async invalid => {
  await expect(startLocalTlsBridge([{ origin: invalid, upstreamPort: 20001 }])).rejects.toThrow();
});
