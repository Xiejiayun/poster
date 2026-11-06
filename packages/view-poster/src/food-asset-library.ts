import { applyOperations, effectivePageSize, elementBase, fullCrop, newPosterId, type PosterElement } from '@unidocs/doctype-poster';
import type { FoodAssetPack } from './food-asset-pack.js';
import type { PosterSession } from './session.js';

type FoodAssetSession = Pick<PosterSession, 'pendingInput' | 'captureScenePreview' | 'isScenePreviewCurrent' | 'releaseScenePreview' | 'applyResourceScenePreview'>;

/** The selected pack supplies original verified bytes; the session owns resource
 * admission, history and saving. The pack is never needed to reopen a saved image. */
export async function applyFoodAsset(session: FoodAssetSession, pageId: string, pack: Pick<FoodAssetPack, 'get' | 'load'>, id: string,
  options: { point?: { x: number; y: number }; signal?: AbortSignal } = {}): Promise<string> {
  const resource = pack.get(id);
  if (!resource) throw new Error('未知食品素材');
  if (session.pendingInput) throw new Error('请先完成文字输入，再添加素材');
  if (options.signal?.aborted) throw new Error('素材添加已取消');
  if (options.point && (!Number.isFinite(options.point.x) || !Number.isFinite(options.point.y))) throw new Error('素材位置无效');
  const preview = session.captureScenePreview();
  const cancel = () => session.releaseScenePreview(preview.basis);
  options.signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (!preview.scene.pages[pageId]) throw new Error('页面不存在');
    const loaded = await pack.load(id, { signal: options.signal });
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
    // The abort listener invalidates the session-issued basis even during async
    // resource admission, before it can publish a scene or create an Undo entry.
    await session.applyResourceScenePreview(preview.basis, next, { [assetId]: bytes });
    return elementId;
  } finally {
    options.signal?.removeEventListener('abort', cancel);
    session.releaseScenePreview(preview.basis);
  }
}
