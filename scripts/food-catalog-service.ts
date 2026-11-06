import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { unzipSync } from 'fflate';
import identity from '../packages/view-poster/assets/food-dining-v1/identity.json' with { type: 'json' };
import { validateFoodAssetPack } from './build-food-asset-pack.ts';

export interface FoodCatalogApproval { documentType: string; viewBundleId: string }
const approvalKey = ({ documentType, viewBundleId }: FoodCatalogApproval) => JSON.stringify([documentType, viewBundleId]);

/** Local, read-only delivery behind the authenticated Portal route. Registration
 * grants an exact immutable View identity; neither URLs nor filesystem paths
 * come from a View request. The secret and approvals live only in this process. */
export async function startFoodCatalogService(archivePath: string): Promise<{
  origin: string; token: string; manifestSha256: string;
  approve(value: FoodCatalogApproval): void; dispose(): Promise<void>;
}> {
  const archive = await readFile(archivePath), manifest = validateFoodAssetPack(archive);
  // The parser above has rejected compressed/encrypted/duplicate/extra entries
  // and bounded the whole archive before fflate sees any untrusted ZIP bytes.
  const files = unzipSync(archive), approved = new Set<string>();
  const assets = new Map(manifest.assets.map(asset => [asset.id, asset]));
  const token = randomBytes(32).toString('base64url'), authorization = Buffer.from(`Bearer ${token}`);
  const authorize = (header: string | undefined) => {
    const candidate = Buffer.from(header ?? '');
    return candidate.length === authorization.length && timingSafeEqual(candidate, authorization);
  };
  const server = createServer({ maxHeaderSize: 16 * 1024, requestTimeout: 10_000 }, (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const reject = (status: number) => { response.writeHead(status); response.end(); };
    if (!authorize(request.headers.authorization)) return reject(401);
    if (request.method !== 'GET') return reject(405);
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/v1/catalog-assets') return reject(404);
    const values = url.searchParams, variant = values.get('variant');
    const keys = ['catalogId', 'variant', 'documentType', 'viewBundleId', ...(variant === 'manifest' ? [] : ['assetId'])];
    if (values.size !== keys.length || keys.some(key => values.getAll(key).length !== 1)
      || values.get('catalogId') !== identity.id || !['manifest', 'thumbnail', 'original'].includes(variant ?? '')) return reject(400);
    if (!approved.has(approvalKey({ documentType: values.get('documentType')!, viewBundleId: values.get('viewBundleId')! }))) return reject(403);
    const resource = variant === 'manifest' ? undefined : assets.get(values.get('assetId')!);
    if (variant !== 'manifest' && !resource) return reject(404);
    const metadata = variant === 'thumbnail' ? resource!.thumbnail : resource;
    const file = variant === 'manifest' ? 'manifest.json' : metadata!.file;
    const bytes = files[file];
    const sha256 = variant === 'manifest' ? identity.manifestSha256 : metadata!.sha256;
    // Recheck the public bytes before sending; all replies stay bound to the
    // approved manifest even if this delivery implementation changes later.
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== sha256) return reject(500);
    response.writeHead(200, {
      'Content-Type': variant === 'manifest' ? 'application/json' : 'image/webp',
      'Content-Length': bytes.length,
      'X-Unidocs-Content-Sha256': sha256,
      'X-Unidocs-Catalog-Manifest-Sha256': identity.manifestSha256,
    });
    response.end(bytes);
  });
  server.on('clientError', (_error, socket) => { socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); });
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', fail); done(); });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Catalog service has no loopback address');
  return {
    origin: `http://127.0.0.1:${address.port}`, token, manifestSha256: identity.manifestSha256,
    approve(value) {
      if (!/^[a-z][a-z0-9-]{0,63}$/.test(value.documentType) || !/^vb_[a-f0-9]{64}$/.test(value.viewBundleId)) throw new Error('Invalid registered catalog approval');
      approved.add(approvalKey(value));
    },
    async dispose() {
      approved.clear();
      await new Promise<void>((done, fail) => { server.close(error => error ? fail(error) : done()); server.closeAllConnections(); });
    },
  };
}
