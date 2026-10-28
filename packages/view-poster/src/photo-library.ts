import {
  assertPosterScene, centerCrop, clonePoster, fullCrop, sameAssetMetadata,
  type DraftAsset, type ImageElement, type LocalAssetBytes, type PosterDraftScene,
} from '@unidocs/doctype-poster';
import manifest from '../assets/photos/manifest.json' with { type: 'json' };
import { validateImageHeader } from './image-header.js';

export interface PhotoResource extends Readonly<DraftAsset> {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly tags: readonly string[];
  readonly file: string;
  readonly module: string;
  readonly sha256: string;
}
export interface LoadedPhotoResource { assetId: string; asset: DraftAsset; bytes: Uint8Array }

export const PHOTO_RESOURCES: readonly PhotoResource[] = Object.freeze(manifest.map(resource => Object.freeze({
  ...resource, mediaType: resource.mediaType as DraftAsset['mediaType'], tags: Object.freeze([...resource.tags]),
})));
const loads = new Map<string, Promise<LoadedPhotoResource>>();
const attempts = new Map<string, number>();

/** Explicit bindings prevent an unrelated template/slot from receiving the autumn photo. */
export const TEMPLATE_PHOTOS: Readonly<Record<string, Readonly<{ slot: string; resource: string }>>> = Object.freeze({
  'october-editorial': { slot: 'editorial-photo', resource: 'october-still-life' },
  'october-stillness': { slot: 'editorial-photo', resource: 'october-still-life' },
  'october-journal': { slot: 'editorial-photo', resource: 'october-still-life' },
  'atelier-editorial': { slot: 'premium-photo', resource: 'atelier-still-life' },
  'slow-coffee-campaign': { slot: 'premium-photo', resource: 'coffee-still-life' },
  'cyanotype-exhibition': { slot: 'premium-photo', resource: 'anna-atkins-ferns' },
  'atelier-editorial-set': { slot: 'premium-photo', resource: 'atelier-still-life' },
  'slow-coffee-set': { slot: 'premium-photo', resource: 'coffee-still-life' },
  'cyanotype-exhibition-set': { slot: 'premium-photo', resource: 'anna-atkins-ferns' },
});

/** Local modules work in the opaque-origin View just like its bundled fonts. */
export async function loadPhotoResource(id: string): Promise<LoadedPhotoResource> {
  const resource = PHOTO_RESOURCES.find(candidate => candidate.id === id);
  if (!resource) throw new Error(`未知摄影素材：${id}`);
  let pending = loads.get(id);
  if (!pending) {
    const attempt = attempts.get(id) ?? 0;
    attempts.set(id, attempt + 1);
    pending = (async () => {
      // Failed module evaluations can remain in the browser's import cache. A
      // fresh local URL allows explicit retries after the failed promise is removed.
      const path = `./${resource.module}${attempt ? `?retry=${attempt}` : ''}`;
      const module: unknown = await import(/* @vite-ignore */ path);
      const base64 = (module as { base64?: unknown } | null)?.base64;
      if (typeof base64 !== 'string' || base64.length !== Math.ceil(resource.byteLength / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
        throw new Error(`摄影素材编码或字节长度无效：${resource.name}`);
      }
      const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
      if (bytes.byteLength !== resource.byteLength) throw new Error(`摄影素材字节长度不匹配：${resource.name}`);
      validateImageHeader(bytes, resource.mediaType, resource);
      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
      if (digest !== resource.sha256) throw new Error(`摄影素材摘要校验失败：${resource.name}，请重新构建 View`);
      const asset: DraftAsset = { mediaType: resource.mediaType, width: resource.width, height: resource.height, byteLength: resource.byteLength };
      return { assetId: `photo-${digest}`, asset, bytes };
    })();
    loads.set(id, pending);
  }
  try {
    const loaded = await pending;
    // Callers own these bytes. One edit/import must not corrupt cached resources
    // or another template's draft, even when both await the same pending load.
    return { assetId: loaded.assetId, asset: { ...loaded.asset }, bytes: Uint8Array.from(loaded.bytes) };
  } catch (error) {
    if (loads.get(id) === pending) loads.delete(id);
    throw error;
  }
}

/** Supply photograph bytes to editable slots without modifying the template. */
export async function materializePhotoTemplate(scene: PosterDraftScene, templateId: string): Promise<{ scene: PosterDraftScene; assets: LocalAssetBytes }> {
  assertPosterScene(scene);
  const next = clonePoster(scene);
  const binding = TEMPLATE_PHOTOS[templateId];
  if (!binding) return { scene: next, assets: {} };
  const slots = Object.values(next.elements).filter((element): element is ImageElement => element.type === 'image' && element.slot?.key === binding.slot);
  if (!slots.length) return { scene: next, assets: {} };
  try {
    const { assetId, asset, bytes } = await loadPhotoResource(binding.resource);
    if (next.assets[assetId] && !sameAssetMetadata(next.assets[assetId], asset)) throw new Error('既有摄影素材 ID 不能绑定不同元数据');
    next.assets[assetId] = asset;
    for (const element of slots) {
      element.assetId = assetId;
      element.crop = element.fit === 'contain' ? fullCrop() : centerCrop(asset.width, asset.height, element.width, element.height);
      element.slot!.state = 'filled';
    }
    assertPosterScene(next);
    return { scene: next, assets: { [assetId]: bytes } };
  } catch (error) {
    throw new Error(`摄影模板 ${templateId} 加载失败：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
