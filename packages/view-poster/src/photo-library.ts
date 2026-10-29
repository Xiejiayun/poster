import {
  assertPosterScene, bindTemplatePhoto, clonePoster, TEMPLATE_PHOTOS, verifyBuiltinPhoto,
  type DraftAsset, type LoadedPhotoResource, type PhotoResource, type LocalAssetBytes, type PosterDraftScene,
} from '@unidocs/doctype-poster';
import manifest from '../assets/photos/manifest.json' with { type: 'json' };
export { TEMPLATE_PHOTOS, type LoadedPhotoResource, type PhotoResource } from '@unidocs/doctype-poster';

export const PHOTO_RESOURCES: readonly PhotoResource[] = Object.freeze(manifest.map(resource => Object.freeze({
  ...resource, mediaType: resource.mediaType as DraftAsset['mediaType'], tags: Object.freeze([...resource.tags]),
})));
const loads = new Map<string, Promise<LoadedPhotoResource>>();
const attempts = new Map<string, number>();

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
      return verifyBuiltinPhoto(resource, bytes);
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
  try {
    return bindTemplatePhoto(next, binding, await loadPhotoResource(binding.resource));
  } catch (error) {
    throw new Error(`摄影模板 ${templateId} 加载失败：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
