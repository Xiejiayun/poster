import { sha256Hex, verifyBuiltinPhoto, type LoadedPhotoResource, type PhotoResource } from '@unidocs/doctype-poster';
import identity from '../assets/food-dining-v1/identity.json' with { type: 'json' };

export const FOOD_ASSET_PACK_LIMITS = Object.freeze({
  manifestBytes: 256 * 1024, assets: 243, imageBytes: 5 * 1024 * 1024,
  thumbnailBytes: 256 * 1024, thumbnailDimension: 192, cacheBytes: 8 * 1024 * 1024,
});
export interface FoodAssetImage {
  readonly file: string; readonly mediaType: 'image/webp'; readonly width: number; readonly height: number;
  readonly byteLength: number; readonly sha256: string;
}
export interface FoodAssetResource extends FoodAssetImage {
  readonly id: string; readonly name: string; readonly category: string; readonly tags: readonly string[];
  readonly style: string; readonly type: 'photography' | 'illustration_2d' | 'realistic_cutout' | 'render_3d';
  readonly transparent: boolean; readonly thumbnail: FoodAssetImage;
}
export interface FoodAssetManifest {
  readonly version: 1; readonly id: 'food-dining-v1'; readonly name: string;
  readonly assets: readonly FoodAssetResource[]; readonly provenanceFile: 'provenance.json'; readonly promptsFile: 'prompts.json';
  readonly provenanceSha256: string; readonly promptsSha256: string;
}
export interface FoodAssetReadOptions { readonly signal?: AbortSignal }
export interface FoodAssetPack {
  readonly manifest: FoodAssetManifest; readonly assets: readonly FoodAssetResource[]; readonly manifestSha256: string;
  get(id: string): FoodAssetResource | undefined;
  load(id: string, options?: FoodAssetReadOptions): Promise<LoadedPhotoResource>;
  loadThumbnail(id: string, options?: FoodAssetReadOptions): Promise<LoadedPhotoResource>;
}

export type CatalogAssetRequest = { catalogId: 'food-dining-v1'; variant: 'manifest' }
  | { catalogId: 'food-dining-v1'; assetId: string; variant: 'original' | 'thumbnail' };
export interface CatalogAssetResponse { bytes: ArrayBuffer; contentType: string; sha256: string; manifestSha256: string }
/** Structural until the pinned SDK exposes this Host capability. */
export interface CatalogHost { readCatalogAsset?(request: CatalogAssetRequest): Promise<CatalogAssetResponse> }

const LIMITS = FOOD_ASSET_PACK_LIMITS, DIGEST = /^[0-9a-f]{64}$/, ID = /^[a-z0-9][a-z0-9-]{0,119}$/;
const decoder = new TextDecoder('utf-8', { fatal: true });
function invalid(detail: string): never { throw new Error(`餐饮素材库无效：${detail}`); }
function checkAbort(signal?: AbortSignal): void { if (signal?.aborted) throw new DOMException('素材读取已取消', 'AbortError'); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('目录字段必须是对象');
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, expected: readonly string[]): void {
  if (Object.keys(value).length !== expected.length || expected.some(key => !Object.hasOwn(value, key))) invalid('目录字段不符合格式');
}
function label(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) invalid('目录文字无效或过长');
  return value;
}
function integer(value: unknown, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > maximum) invalid('目录数值越界');
  return value;
}
function imageMetadata(value: Record<string, unknown>, file: string, thumbnail: boolean): FoodAssetImage {
  if (value.file !== file || value.mediaType !== 'image/webp' || typeof value.sha256 !== 'string' || !DIGEST.test(value.sha256)) invalid('图片路径、格式或摘要无效');
  const width = integer(value.width, thumbnail ? LIMITS.thumbnailDimension : 4096);
  const height = integer(value.height, thumbnail ? LIMITS.thumbnailDimension : 4096);
  if (width * height > 16_000_000) invalid('图片像素超过上限');
  return Object.freeze({ file, mediaType: 'image/webp', width, height,
    byteLength: integer(value.byteLength, thumbnail ? LIMITS.thumbnailBytes : LIMITS.imageBytes), sha256: value.sha256 });
}
/** Structural validation is separate from the mandatory identity pin at the Host boundary. */
export function parseFoodAssetManifest(bytes: Uint8Array): FoodAssetManifest {
  if (!bytes.length || bytes.length > LIMITS.manifestBytes) invalid('目录超过 256 KiB 或为空');
  let parsed: unknown;
  try { parsed = JSON.parse(decoder.decode(bytes)); } catch { invalid('manifest.json 不是有效的 UTF-8 JSON'); }
  const root = object(parsed);
  keys(root, ['version', 'id', 'name', 'assets', 'provenanceFile', 'promptsFile', 'provenanceSha256', 'promptsSha256']);
  if (root.version !== 1 || root.id !== 'food-dining-v1' || root.provenanceFile !== 'provenance.json' || root.promptsFile !== 'prompts.json'
    || typeof root.provenanceSha256 !== 'string' || !DIGEST.test(root.provenanceSha256)
    || typeof root.promptsSha256 !== 'string' || !DIGEST.test(root.promptsSha256)) invalid('不支持此素材包版本或身份');
  if (!Array.isArray(root.assets) || root.assets.length !== identity.assetCount || root.assets.length !== LIMITS.assets) invalid('素材数量越界');
  const ids = new Set<string>();
  const assets = root.assets.map((input): FoodAssetResource => {
    const item = object(input);
    keys(item, ['id', 'name', 'category', 'tags', 'style', 'type', 'mediaType', 'width', 'height', 'byteLength', 'sha256', 'file', 'transparent', 'thumbnail']);
    if (typeof item.id !== 'string' || !ID.test(item.id) || ids.has(item.id)) invalid('素材 ID 无效或重复');
    ids.add(item.id);
    if (!Array.isArray(item.tags) || item.tags.length > 16) invalid('素材标签过多或格式无效');
    const tags = item.tags.map(tag => label(tag, 600));
    if (new Set(tags).size !== tags.length) invalid('素材标签重复');
    if (!['photography', 'illustration_2d', 'realistic_cutout', 'render_3d'].includes(item.type as string) || typeof item.transparent !== 'boolean') invalid('素材类型或透明标记无效');
    const thumbnail = object(item.thumbnail);
    keys(thumbnail, ['file', 'mediaType', 'width', 'height', 'byteLength', 'sha256']);
    return Object.freeze({ ...imageMetadata(item, `images/${item.id}.webp`, false), id: item.id,
      name: label(item.name, 200), category: label(item.category, 100), tags: Object.freeze(tags), style: label(item.style, 600),
      type: item.type as FoodAssetResource['type'], transparent: item.transparent,
      thumbnail: imageMetadata(thumbnail, `thumbnails/${item.id}.webp`, true) });
  });
  return Object.freeze({ version: 1, id: 'food-dining-v1', name: label(root.name, 160), assets: Object.freeze(assets), provenanceFile: 'provenance.json', promptsFile: 'prompts.json', provenanceSha256: root.provenanceSha256, promptsSha256: root.promptsSha256 });
}


function ownedResponse(response: CatalogAssetResponse, maximum: number, contentType: string, expectedSha256: string): Uint8Array {
  if (!response || !(response.bytes instanceof ArrayBuffer) || !response.bytes.byteLength || response.bytes.byteLength > maximum) invalid('Host 返回的资源为空或超过大小上限');
  if (typeof response.contentType !== 'string' || response.contentType.split(';', 1)[0]!.trim().toLowerCase() !== contentType) invalid('Host 返回的资源格式不匹配');
  if (response.manifestSha256 !== identity.manifestSha256) invalid('Host 返回的目录版本不符合已批准目录');
  if (response.sha256 !== expectedSha256) invalid('Host 资源摘要不符合已批准目录');
  return Uint8Array.from(new Uint8Array(response.bytes));
}
function copyLoaded(loaded: LoadedPhotoResource): LoadedPhotoResource {
  return { assetId: loaded.assetId, asset: { ...loaded.asset }, bytes: Uint8Array.from(loaded.bytes) };
}

/** Host RPCs are not cancellable. An aborted caller waits for its request to settle
 * and discards the result; it never publishes or caches late bytes. */
export async function loadFoodAssetCatalog(host: CatalogHost, options: FoodAssetReadOptions = {}): Promise<FoodAssetPack> {
  checkAbort(options.signal);
  if (!host || typeof host.readCatalogAsset !== 'function') throw new Error('当前 Host 不支持餐饮素材库，请更新本地 Host');
  const readCatalogAsset = host.readCatalogAsset.bind(host);
  let response: CatalogAssetResponse;
  try { response = await readCatalogAsset({ catalogId: 'food-dining-v1', variant: 'manifest' }); }
  catch (error) { checkAbort(options.signal); throw error; }
  checkAbort(options.signal);
  const bytes = ownedResponse(response, LIMITS.manifestBytes, 'application/json', identity.manifestSha256);
  const manifestSha256 = await sha256Hex(bytes);
  checkAbort(options.signal);
  if (manifestSha256 !== response.sha256 || manifestSha256 !== identity.manifestSha256) invalid('目录摘要不属于已批准的餐饮素材库');
  const manifest = parseFoodAssetManifest(bytes), resources = new Map(manifest.assets.map(resource => [resource.id, resource]));
  const pending = new Map<string, Promise<LoadedPhotoResource>>(), cache = new Map<string, LoadedPhotoResource>();
  let cacheBytes = 0;
  const remember = (key: string, loaded: LoadedPhotoResource) => {
    const existing = cache.get(key);
    if (existing) { cache.delete(key); cache.set(key, existing); return; }
    while (cacheBytes + loaded.bytes.length > LIMITS.cacheBytes && cache.size) {
      const oldest = cache.keys().next().value!; cacheBytes -= cache.get(oldest)!.bytes.length; cache.delete(oldest);
    }
    cache.set(key, loaded); cacheBytes += loaded.bytes.length;
  };
  const load = async (id: string, thumbnail: boolean, readOptions: FoodAssetReadOptions = {}): Promise<LoadedPhotoResource> => {
    checkAbort(readOptions.signal);
    const resource = resources.get(id);
    if (!resource) throw new Error('未知食品素材');
    const variant = thumbnail ? 'thumbnail' : 'original', key = `${variant}:${id}`, cached = cache.get(key);
    if (cached) { remember(key, cached); return copyLoaded(cached); }
    let request = pending.get(key);
    if (!request) {
      const selected = thumbnail ? resource.thumbnail : resource;
      request = (async () => {
        const result = await readCatalogAsset({ catalogId: 'food-dining-v1', assetId: id, variant });
        const data = ownedResponse(result, thumbnail ? LIMITS.thumbnailBytes : LIMITS.imageBytes, 'image/webp', selected.sha256);
        const metadata: PhotoResource = { ...selected, id: resource.id, name: resource.name, category: resource.category, tags: resource.tags, module: '' };
        return verifyBuiltinPhoto(metadata, data);
      })();
      pending.set(key, request);
    }
    try {
      const loaded = await request;
      checkAbort(readOptions.signal);
      remember(key, loaded);
      return copyLoaded(loaded);
    } catch (error) { checkAbort(readOptions.signal); throw error; }
    finally { if (pending.get(key) === request) pending.delete(key); }
  };
  return Object.freeze({ manifest, assets: manifest.assets, manifestSha256, get: (id: string) => resources.get(id),
    load: (id: string, readOptions?: FoodAssetReadOptions) => load(id, false, readOptions),
    loadThumbnail: (id: string, readOptions?: FoodAssetReadOptions) => load(id, true, readOptions) });
}
