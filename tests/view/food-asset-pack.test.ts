import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { FOOD_ASSET_PACK_LIMITS, loadFoodAssetCatalog, parseFoodAssetManifest,
  type CatalogAssetRequest, type CatalogAssetResponse, type CatalogHost } from '../../packages/view-poster/src/food-asset-pack.js';
import identity from '../../packages/view-poster/assets/food-dining-v1/identity.json' with { type: 'json' };
import { deferred, sha } from './food-asset-fixture.js';

const source = fileURLToPath(new URL('../../packages/view-poster/assets/food-dining-v1/', import.meta.url));
const manifestBytes = new Uint8Array(readFileSync(join(source, 'manifest.json')));
const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
const first = manifest.assets[0] as { id: string; file: string; thumbnail: { file: string } };
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
function response(bytes: Uint8Array, contentType: string): CatalogAssetResponse {
  return { bytes: Uint8Array.from(bytes).buffer, contentType, sha256: sha(bytes), manifestSha256: identity.manifestSha256 };
}
function read(request: CatalogAssetRequest): CatalogAssetResponse {
  const file = request.variant === 'manifest' ? 'manifest.json'
    : manifest.assets.find((asset: { id: string }) => asset.id === request.assetId)[request.variant === 'original' ? 'file' : 'thumbnail'];
  const path = typeof file === 'string' ? file : file.file;
  return response(new Uint8Array(readFileSync(join(source, path))), request.variant === 'manifest' ? 'application/json; charset=utf-8' : 'image/webp');
}
function host() { return { readCatalogAsset: vi.fn(async (request: CatalogAssetRequest) => read(request)) }; }

const rejected = ['vegetables-ingredients-broccoli-render-clay', 'chinese-dishes-kung-pao-chicken-render-clay',
  'dessert-ice-matcha-ice-cream-photo-editorial', 'chinese-staples-wonton-soup-illustration-paper-cut',
  'chinese-dishes-sweet-sour-pork-render-clay', 'chinese-dishes-steamed-fish-render-clay', 'tableware-glass-teapot-cutout'];

describe('automatic Host food catalog', () => {
  it('pins the official 243-item manifest and reads no image bytes while opening', async () => {
    const api = host(), pack = await loadFoodAssetCatalog(api);
    expect(api.readCatalogAsset.mock.calls).toEqual([[{ catalogId: 'food-dining-v1', variant: 'manifest' }]]);
    expect(pack.manifestSha256).toBe(identity.manifestSha256); expect(pack.manifest).toEqual(manifest);
    expect(pack.assets).toHaveLength(243); expect(pack.assets).toBe(pack.manifest.assets);
    expect(pack.get(first.id)).toBe(pack.assets[0]); expect(pack.get('missing')).toBeUndefined();
    expect(rejected.every(id => pack.get(id) === undefined)).toBe(true);
    expect(pack.assets.filter(asset => asset.transparent)).toHaveLength(195);
    expect(Object.isFrozen(pack)).toBe(true); expect(Object.isFrozen(pack.assets[0].tags)).toBe(true);
    expect(Object.isFrozen(pack.assets[0].thumbnail)).toBe(true);
    expect(pack.get('chinese-staples-xiaolongbao-illustration-screenprint')?.name).toBe('五只小笼包 · 复古丝网印刷插画');
  });

  it('lazily coalesces image requests and owns every cached bytes and metadata copy', async () => {
    const api = host(), pack = await loadFoodAssetCatalog(api); api.readCatalogAsset.mockClear();
    const thumbnail = await pack.loadThumbnail(first.id);
    expect(api.readCatalogAsset.mock.calls).toEqual([[{ catalogId: 'food-dining-v1', assetId: first.id, variant: 'thumbnail' }]]);
    api.readCatalogAsset.mockClear();
    const [a, b] = await Promise.all([pack.load(first.id), pack.load(first.id)]);
    expect(api.readCatalogAsset).toHaveBeenCalledTimes(1); expect(a.assetId).toBe('photo-' + sha(a.bytes));
    expect(a.bytes).toEqual(b.bytes); expect(a.bytes).not.toBe(b.bytes);
    a.bytes.fill(0); a.asset.width = 3;
    const again = await pack.load(first.id); expect(again.bytes).toEqual(b.bytes); expect(again.asset.width).toBe(1536);
    expect(api.readCatalogAsset).toHaveBeenCalledTimes(1); expect(thumbnail.bytes.length).toBeLessThan(b.bytes.length);
  });

  it('reports absent or rejecting Host support and permits a fresh catalog retry', async () => {
    await expect(loadFoodAssetCatalog({} as CatalogHost)).rejects.toThrow('Host 不支持');
    const api = host(); api.readCatalogAsset.mockRejectedValueOnce(new Error('Host catalog unavailable'));
    await expect(loadFoodAssetCatalog(api)).rejects.toThrow('Host catalog unavailable');
    expect((await loadFoodAssetCatalog(api)).assets).toHaveLength(243);
  });

  it('rejects wrong media types, excess bytes, incorrect response SHA, and a forged manifest under the official pin', async () => {
    const corrupt = manifestBytes.slice(); corrupt[corrupt.length - 2] ^= 1;
    const cases: CatalogAssetResponse[] = [
      { ...response(manifestBytes, 'image/webp') },
      { ...response(new Uint8Array(FOOD_ASSET_PACK_LIMITS.manifestBytes + 1), 'application/json'), sha256: identity.manifestSha256 },
      { ...response(manifestBytes, 'application/json'), sha256: '0'.repeat(64) },
      { ...response(manifestBytes, 'application/json'), manifestSha256: '0'.repeat(64) },
      { ...response(corrupt, 'application/json'), sha256: identity.manifestSha256 },
    ];
    for (const result of cases) await expect(loadFoodAssetCatalog({ readCatalogAsset: async () => result })).rejects.toThrow('餐饮素材库无效');
  });

  it('validates bounded schema, safe paths and unique IDs independently of provenance', () => {
    for (const change of [
      (data: any) => { data.version = 2; }, (data: any) => { data.extra = true; },
      (data: any) => { data.assets[0].file = '../outside.webp'; },
      (data: any) => { data.assets[0].width = 5000; },
      (data: any) => { data.assets[0].thumbnail.width = 193; },
      (data: any) => { data.assets[0].tags = ['duplicate', 'duplicate']; },
      (data: any) => { data.assets[1] = data.assets[0]; },
      (data: any) => { data.assets.pop(); },
    ]) { const data = structuredClone(manifest); change(data); expect(() => parseFoodAssetManifest(encode(data))).toThrow('餐饮素材库无效'); }
    expect(() => parseFoodAssetManifest(new Uint8Array([0xff]))).toThrow('UTF-8 JSON');
  });

  it('rejects corrupted originals and thumbnails and never retains a failed request', async () => {
    for (const variant of ['original', 'thumbnail'] as const) {
      const api = host(), pack = await loadFoodAssetCatalog(api); api.readCatalogAsset.mockClear();
      api.readCatalogAsset.mockRejectedValueOnce(new Error('Host asset unavailable'));
      await expect(variant === 'original' ? pack.load(first.id) : pack.loadThumbnail(first.id)).rejects.toThrow('Host asset unavailable');
      api.readCatalogAsset.mockImplementationOnce(async request => ({ ...read(request), manifestSha256: '0'.repeat(64) }));
      await expect(variant === 'original' ? pack.load(first.id) : pack.loadThumbnail(first.id)).rejects.toThrow('目录版本');
      api.readCatalogAsset.mockImplementationOnce(async request => {
        const result = read(request), corrupt = new Uint8Array(result.bytes); corrupt[corrupt.length - 1] ^= 1; return result;
      });
      await expect(variant === 'original' ? pack.load(first.id) : pack.loadThumbnail(first.id)).rejects.toThrow();
      const loaded = await (variant === 'original' ? pack.load(first.id) : pack.loadThumbnail(first.id));
      expect(loaded.assetId).toBe('photo-' + sha(loaded.bytes)); expect(api.readCatalogAsset).toHaveBeenCalledTimes(4);
    }
  });

  it('does not request unknown or pre-aborted reads', async () => {
    const api = host(), aborted = new AbortController(); aborted.abort();
    await expect(loadFoodAssetCatalog(api, { signal: aborted.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(api.readCatalogAsset).not.toHaveBeenCalled();
    const pack = await loadFoodAssetCatalog(api); api.readCatalogAsset.mockClear();
    await expect(pack.load('missing')).rejects.toThrow('未知食品素材');
    await expect(pack.loadThumbnail(first.id, { signal: aborted.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(api.readCatalogAsset).not.toHaveBeenCalled();
  });

  it('waits for a slow Host manifest to settle before discarding an aborted result', async () => {
    const api = host(), gate = deferred<CatalogAssetResponse>(), abort = new AbortController();
    api.readCatalogAsset.mockImplementationOnce(async () => gate.promise);
    let settled = false;
    const pending = loadFoodAssetCatalog(api, { signal: abort.signal }).finally(() => { settled = true; });
    abort.abort(); await Promise.resolve(); expect(settled).toBe(false);
    const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    gate.resolve(response(manifestBytes, 'application/json')); await assertion;
  });

  it('discards late aborted image bytes without poisoning the cache or another subscriber', async () => {
    const api = host(), pack = await loadFoodAssetCatalog(api), abort = new AbortController(), gate = deferred<CatalogAssetResponse>();
    api.readCatalogAsset.mockClear(); api.readCatalogAsset.mockImplementationOnce(async () => gate.promise);
    let settled = false;
    const pending = pack.load(first.id, { signal: abort.signal }).finally(() => { settled = true; });
    abort.abort(); await Promise.resolve(); expect(settled).toBe(false);
    const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    gate.resolve(read({ catalogId: 'food-dining-v1', assetId: first.id, variant: 'original' })); await assertion;
    await pack.load(first.id); expect(api.readCatalogAsset).toHaveBeenCalledTimes(2);
    const secondAbort = new AbortController(), secondGate = deferred<CatalogAssetResponse>();
    api.readCatalogAsset.mockImplementationOnce(async () => secondGate.promise);
    const cancelled = pack.loadThumbnail(first.id, { signal: secondAbort.signal }), active = pack.loadThumbnail(first.id);
    secondAbort.abort(); const rejected = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    secondGate.resolve(read({ catalogId: 'food-dining-v1', assetId: first.id, variant: 'thumbnail' }));
    await rejected; expect((await active).bytes.length).toBeGreaterThan(0);
    await pack.loadThumbnail(first.id); expect(api.readCatalogAsset).toHaveBeenCalledTimes(3);
  });
});
