import { centerCrop, clonePoster, fullCrop, sameAssetMetadata, type DraftAsset, type ImageElement, type LocalAssetBytes, type PosterDraftScene } from './model.js';
import { assertPosterScene } from './validation.js';
import { validateImageHeader } from './image-header.js';
import { digestBytes } from './text-layout/identity.js';

export interface PhotoResource extends Readonly<DraftAsset> {
  readonly id: string; readonly name: string; readonly category: string; readonly tags: readonly string[];
  readonly file: string; readonly module: string; readonly sha256: string;
}
export interface LoadedPhotoResource { assetId: string; asset: DraftAsset; bytes: Uint8Array }
export type PhotoTemplateBinding = Readonly<{ slot: string; resource: string }>;
export const TEMPLATE_PHOTOS: Readonly<Record<string, PhotoTemplateBinding>> = Object.freeze({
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

/** Both loaders verify the same pinned bytes. No URL or model-supplied identity is admitted. */
export function verifyBuiltinPhoto(resource: PhotoResource, input: Uint8Array): LoadedPhotoResource {
  const bytes = Uint8Array.from(input);
  if (bytes.byteLength !== resource.byteLength) throw new Error(`摄影素材字节长度不匹配：${resource.name}`);
  validateImageHeader(bytes, resource.mediaType, resource);
  const digest = digestBytes(bytes);
  if (digest !== resource.sha256) throw new Error(`摄影素材摘要校验失败：${resource.name}，请重新构建`);
  return { assetId: `photo-${digest}`, asset: { mediaType: resource.mediaType, width: resource.width, height: resource.height, byteLength: resource.byteLength }, bytes };
}

/** A pure editable-slot operation. The surrounding adapter owns async loading and publication. */
export function bindTemplatePhoto(scene: PosterDraftScene, binding: PhotoTemplateBinding, photo: LoadedPhotoResource): { scene: PosterDraftScene; assets: LocalAssetBytes } {
  assertPosterScene(scene);
  const next = clonePoster(scene), bytes = Uint8Array.from(photo.bytes), asset = { ...photo.asset }, assetId = photo.assetId;
  if (bytes.length !== asset.byteLength || assetId !== `photo-${digestBytes(bytes)}`) throw new Error('摄影素材身份或字节不匹配');
  validateImageHeader(bytes, asset.mediaType, asset);
  const slots = Object.values(next.elements).filter((element): element is ImageElement => element.type === 'image' && element.slot?.key === binding.slot);
  if (!slots.length) throw new Error('摄影模板缺少已声明的图片占位');
  if (next.assets[assetId] && !sameAssetMetadata(next.assets[assetId], asset)) throw new Error('既有摄影素材 ID 不能绑定不同元数据');
  next.assets[assetId] = asset;
  for (const element of slots) {
    element.assetId = assetId;
    element.crop = element.fit === 'contain' ? fullCrop() : centerCrop(asset.width, asset.height, element.width, element.height);
    element.slot!.state = 'filled';
  }
  assertPosterScene(next);
  return { scene: next, assets: { [assetId]: bytes } };
}
