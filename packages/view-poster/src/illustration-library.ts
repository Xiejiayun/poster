import { applyOperations, effectivePageSize, elementBase, fullCrop, newPosterId, type PosterElement } from '@unidocs/doctype-poster';
import { loadPhotoResource, PHOTO_RESOURCES } from './photo-library.js';
import type { PosterSession } from './session.js';

export const ILLUSTRATION_RESOURCES = Object.freeze(PHOTO_RESOURCES.filter(resource => resource.collection === 'autumn-market-v1'));

type IllustrationSession = Pick<PosterSession, 'pendingInput' | 'captureScenePreview' | 'isScenePreviewCurrent' | 'releaseScenePreview' | 'applyResourceScenePreview'>;

/** Reuse the verified local bytes; never rasterize or recompress a catalog image. */
export async function applyLoadedIllustration(session: IllustrationSession, pageId: string, resourceId: string, options: { point?: { x: number; y: number }; signal?: AbortSignal } = {}): Promise<string> {
  const resource = ILLUSTRATION_RESOURCES.find(item => item.id === resourceId);
  if (!resource) throw new Error('未知透明插画');
  if (session.pendingInput) throw new Error('请先完成文字输入，再添加素材');
  if (options.signal?.aborted) throw new Error('素材添加已取消');
  const preview = session.captureScenePreview();
  const cancel = () => session.releaseScenePreview(preview.basis);
  options.signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (!preview.scene.pages[pageId]) throw new Error('页面不存在');
    const loaded = await loadPhotoResource(resourceId);
    if (options.signal?.aborted || !session.isScenePreviewCurrent(preview.basis)) throw new Error('载入期间设计或页面已发生变化，请重新添加素材');
    const size = effectivePageSize(preview.scene, pageId), { asset, assetId, bytes } = loaded;
    const ratio = Math.min(1, size.width * .6 / asset.width, size.height * .6 / asset.height);
    const width = asset.width * ratio, height = asset.height * ratio, elementId = newPosterId();
    const x = Math.max(0, Math.min(size.width - width, (options.point?.x ?? size.width / 2) - width / 2));
    const y = Math.max(0, Math.min(size.height - height, (options.point?.y ?? size.height / 2) - height / 2));
    const element: PosterElement = {
      ...elementBase(resource.name, width, height, x, y), ...(preview.scene.schemaVersion === 4 ? { blendMode: 'normal' as const } : {}),
      type: 'image', assetId: null, fit: 'contain', crop: fullCrop(), slot: { key: resource.id, label: resource.name, state: 'placeholder' },
    };
    const next = applyOperations(preview.scene, [
      { type: 'addElement', pageId, elementId, element },
      { type: 'replaceImage', elementId, assetId, asset, fit: 'contain' },
    ]);
    // Aborting on page/session changes invalidates the basis even while resource
    // admission awaits image/font validation, before it can publish the new scene.
    await session.applyResourceScenePreview(preview.basis, next, { [assetId]: bytes });
    return elementId;
  } finally {
    options.signal?.removeEventListener('abort', cancel);
    session.releaseScenePreview(preview.basis);
  }
}
