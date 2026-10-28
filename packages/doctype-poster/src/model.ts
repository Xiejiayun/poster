import type { SBlob } from '@unidocs/protocol';
import { isSBlob } from '@unidocs/svalue-codec';
import { POSTER_LIMITS as POSTER_LIMITS_V1, BUILTIN_FONTS as BUILTIN_FONTS_V1, initialPosterSnapshot as initialPosterSnapshotV1 } from './model-v1.js';
import type { PosterDraftScene as PosterDraftSceneV1, PosterSnapshot as PosterSnapshotV1, PosterPage as PosterPageV1 } from './model-v1.js';
import { POSTER_LIMITS as POSTER_LIMITS_V2, BUILTIN_FONTS as BUILTIN_FONTS_V2, initialPosterSnapshot as initialPosterSnapshotV2 } from './model-v2.js';
import type { PosterDraftSceneV2, PosterSnapshotV2, PosterPage as PosterPageV2 } from './model-v2.js';
export { POSTER_LIMITS_V1, BUILTIN_FONTS_V1, POSTER_LIMITS_V2, BUILTIN_FONTS_V2 };
export type { PosterDraftSceneV1, PosterSnapshotV1, PosterPageV1, PosterDraftSceneV2, PosterSnapshotV2, PosterPageV2 };
export type PosterSchemaVersion = 1 | 2 | 3;

export type Transform = [number, number, number, number, number, number];
export interface Crop { x: number; y: number; width: number; height: number }
export interface Slot { key: string; state: 'placeholder' | 'filled'; label: string }
export interface Shadow { color: string; blur: number; offsetX: number; offsetY: number }
export interface TextOutline { color: string; width: number }
export interface TextBackground { color: string; padding: number; cornerRadius: number }
export interface ImageAdjustments { brightness: number; contrast: number; saturation: number; grayscale: boolean }
export type ImageMask = 'rect' | 'ellipse' | 'rounded' | 'diamond' | 'triangle' | 'star';
export interface ElementBase {
  name: string; transform: Transform; width: number; height: number;
  opacity: number; locked: boolean; hidden: boolean; slot?: Slot; shadow?: Shadow | null;
}
export interface TextStyle {
  fontId: string; fontSize: number; fill: string; lineHeight: number; letterSpacing: number;
  align: 'left' | 'center' | 'right'; verticalAlign: 'top' | 'middle' | 'bottom';
  italic?: boolean; underline?: boolean; strikethrough?: boolean;
  outline?: TextOutline | null; background?: TextBackground | null;
}
export interface TextElement extends ElementBase, TextStyle { type: 'text'; text: string }
export interface ImageElement extends ElementBase { type: 'image'; assetId: string | null; fit: 'contain' | 'cover'; crop: Crop; adjustments?: ImageAdjustments; mask?: ImageMask }
export interface ShapeStyle { kind: 'rect' | 'ellipse' | 'line' | 'triangle' | 'diamond' | 'star' | 'arrow'; fill: string; stroke: string; strokeWidth: number; cornerRadius: number }
export interface ShapeElement extends ElementBase, ShapeStyle { type: 'shape' }
export interface PathStyle { stroke: string; strokeWidth: number; closed: boolean; fill: string }
export interface PathElement extends ElementBase, PathStyle { type: 'path'; points: number[] }
export interface GroupElement extends ElementBase { type: 'group'; childIds: string[] }
export type PosterElement = TextElement | ImageElement | ShapeElement | PathElement | GroupElement;
export interface PosterPageSize { width: number; height: number }
export interface PosterPageV3 { name: string; background: string; childIds: string[]; size: PosterPageSize }
export type PosterPage = PosterPageV3;
export interface DraftAsset { byteLength: number; mediaType: 'image/png' | 'image/jpeg' | 'image/webp'; width: number; height: number }
export interface PosterAsset extends DraftAsset { blob: SBlob }
export function sameAssetMetadata(a: DraftAsset, b: DraftAsset): boolean { return a.byteLength === b.byteLength && a.mediaType === b.mediaType && a.width === b.width && a.height === b.height; }
export interface PosterFont { family: string; weight: number; style: 'normal'; builtinVersion: string; digest: string }
export interface PosterDocument<A> {
  schemaVersion: 3; colorSpace: 'srgb'; pageSize: PosterPageSize;
  pageOrder: string[]; pages: Record<string, PosterPage>; elements: Record<string, PosterElement>;
  assets: Record<string, A>; fonts: Record<string, PosterFont>;
}
export type PosterDraftSceneV3 = PosterDocument<DraftAsset>;
export type PosterSnapshotV3 = PosterDocument<PosterAsset>;
export type PosterDraftScene = PosterDraftSceneV1 | PosterDraftSceneV2 | PosterDraftSceneV3;
export type PosterScene = PosterDraftScene;
export type PosterSnapshot = PosterSnapshotV1 | PosterSnapshotV2 | PosterSnapshotV3;
export type VersionedPosterDraftScene = PosterDraftScene;
export type VersionedPosterSnapshot = PosterSnapshot;
export type LocalAssetBytes = Record<string, Uint8Array>;
export const POSTER_LIMITS = Object.freeze({ pages: 20, elements: 2000, pathPoints: 4000, assets: 32, assetBytes: 5 * 1024 * 1024, totalAssetBytes: 6 * 1024 * 1024, dimension: 4096, pixels: 16_000_000, textLength: 10000, groupDepth: 8, nativeBytes: 16 * 1024 * 1024 });
export function posterLimitsForVersion(version: PosterSchemaVersion) {
  if (version === 1) return POSTER_LIMITS_V1;
  if (version === 2) return POSTER_LIMITS_V2;
  if (version === 3) return POSTER_LIMITS;
  throw new TypeError('不支持的海报版本');
}
/** Document batches are independent of the Agent's network tool-call limit. */
export function posterOperationLimitForVersion(version: PosterSchemaVersion): number {
  posterLimitsForVersion(version);
  if (version === 1) return 200;
  if (version === 2 || version === 3) return 4096;
  throw new TypeError('不支持的海报版本');
}
export const BUILTIN_FONTS: Readonly<Record<string, PosterFont>> = Object.freeze({
  'noto-regular': Object.freeze({ family: 'Noto Sans SC', weight: 400, style: 'normal', builtinVersion: '1', digest: 'bf470d7c4e60bfa7a68116576d0800261a58a4593e7f2dee7160cf7d85f7fca8' }),
  'noto-bold': Object.freeze({ family: 'Noto Sans SC', weight: 700, style: 'normal', builtinVersion: '1', digest: '70731de88d98b144f15cafdd379164fa230f1b8cb6a02da643943d2f6107ee6a' }),
  'bodoni-regular': Object.freeze({ family: 'Bodoni Moda', weight: 400, style: 'normal', builtinVersion: '1-opsz18', digest: '0a02b2f64428a8e690dcf27b34aa01b2b675fb0a5ea6edd2ee89e378174b49d9' }),
  'bodoni-bold': Object.freeze({ family: 'Bodoni Moda', weight: 700, style: 'normal', builtinVersion: '1-opsz18', digest: '039733b213ada30705532bd3d4e974c19059ea34e3418fd78342aac571daa1d1' }),
  'dm-regular': Object.freeze({ family: 'DM Sans', weight: 400, style: 'normal', builtinVersion: '1-opsz14', digest: '0b3b3e2bc9d636a29a1f64f01d65c6d30b1c3b4ed2c05be3f732bc340b65136e' }),
  'dm-bold': Object.freeze({ family: 'DM Sans', weight: 700, style: 'normal', builtinVersion: '1-opsz14', digest: 'dc8e71c07e0eb450758b9b0aebc5fbf1f528ce983b1231359e564763eaa904da' }),
  // Two explicit document weights share one subset variable font in the View.
  'noto-serif-regular': Object.freeze({ family: 'Noto Serif SC', weight: 400, style: 'normal', builtinVersion: '1-wght400-700', digest: '4643f52fbfc9957298cd0f8622a4b2af4d59584883c2f5a465559adec2e4fdae' }),
  'noto-serif-bold': Object.freeze({ family: 'Noto Serif SC', weight: 700, style: 'normal', builtinVersion: '1-wght400-700', digest: '4643f52fbfc9957298cd0f8622a4b2af4d59584883c2f5a465559adec2e4fdae' }),
});
export function builtinFontsForVersion(version: PosterSchemaVersion): Readonly<Record<string, PosterFont>> {
  posterLimitsForVersion(version);
  if (version === 1) return BUILTIN_FONTS_V1;
  if (version === 2) return BUILTIN_FONTS_V2;
  if (version === 3) return BUILTIN_FONTS;
  throw new TypeError('不支持的海报版本');
}
/** Missing primary glyphs use the bundled Noto Sans font of the same weight. */
export function fontFallbackId(fontId: string): string {
  const font = BUILTIN_FONTS[fontId]; if (!font) throw new Error(`未知内置字体：${fontId}`);
  return font.weight === 700 ? 'noto-bold' : 'noto-regular';
}
export function fontFamilyFor(fontId: string): string {
  const font = BUILTIN_FONTS[fontId]; if (!font) throw new Error(`未知内置字体：${fontId}`);
  return font.family === 'Noto Sans SC' ? font.family : `${font.family}, Noto Sans SC`;
}
export function fontWeightVariant(fontId: string, bold: boolean): string {
  const font = BUILTIN_FONTS[fontId]; if (!font) throw new Error(`未知内置字体：${fontId}`);
  return Object.keys(BUILTIN_FONTS).find(id => BUILTIN_FONTS[id].family === font.family && BUILTIN_FONTS[id].weight === (bold ? 700 : 400))!;
}
export function newPosterId(prefix = 'element'): string { return `${prefix}-${crypto.randomUUID()}`; }
export function initialPosterSnapshot(version: 1): PosterSnapshotV1;
export function initialPosterSnapshot(version: 2): PosterSnapshotV2;
export function initialPosterSnapshot(version?: 3): PosterSnapshotV3;
export function initialPosterSnapshot(version: PosterSchemaVersion): PosterSnapshot;
export function initialPosterSnapshot(version: PosterSchemaVersion = 3): PosterSnapshot {
  posterLimitsForVersion(version);
  if (version === 1) return initialPosterSnapshotV1();
  if (version === 2) return initialPosterSnapshotV2(2);
  return { schemaVersion: 3, colorSpace: 'srgb', pageSize: { width: 1080, height: 1440 }, pageOrder: ['page-1'],
    pages: { 'page-1': createPosterPage(3, { name: '海报', background: '#fffaf1', size: { width: 1080, height: 1440 } }) }, elements: {}, assets: {}, fonts: {} };
}
export const initialPosterScene = initialPosterSnapshot;
/** Validate just the size, without repeatedly walking a previously validated scene. */
export function assertPosterPageSize(value: unknown, path = 'pageSize'): asserts value is PosterPageSize {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new TypeError(path + ': 页面尺寸无效');
  const size = value as PosterPageSize;
  if (Object.keys(size).sort().join(',') !== 'height,width' || !Number.isInteger(size.width) || !Number.isInteger(size.height) || size.width < 64 || size.height < 64 || size.width > POSTER_LIMITS.dimension || size.height > POSTER_LIMITS.dimension) throw new TypeError(path + ': 页面尺寸必须是 64–4096 的整数');
  if (size.width * size.height > POSTER_LIMITS.pixels) throw new TypeError(path + ': 页面像素预算超限');
}
/** Existing v3 pages never inherit the document's new-page default. */
export function effectivePageSize(scene: PosterDraftScene | PosterSnapshot, pageId: string): Readonly<PosterPageSize> {
  posterLimitsForVersion(scene.schemaVersion);
  if (!Object.hasOwn(scene.pages, pageId) || !scene.pageOrder.includes(pageId)) throw new Error('页面不存在：' + pageId);
  const size = scene.schemaVersion === 3 ? scene.pages[pageId].size : scene.pageSize;
  assertPosterPageSize(size, scene.schemaVersion === 3 ? 'pages.' + pageId + '.size' : 'pageSize');
  return { width: size.width, height: size.height };
}
export interface PosterPageOptions { name: string; background: string; childIds?: readonly string[]; size: PosterPageSize }
export function createPosterPage(version: 1, options: PosterPageOptions): PosterPageV1;
export function createPosterPage(version: 2, options: PosterPageOptions): PosterPageV2;
export function createPosterPage(version: 3, options: PosterPageOptions): PosterPageV3;
export function createPosterPage(version: PosterSchemaVersion, options: PosterPageOptions): PosterPageV1 | PosterPageV2 | PosterPageV3;
export function createPosterPage(version: PosterSchemaVersion, options: PosterPageOptions): PosterPageV1 | PosterPageV2 | PosterPageV3 {
  posterLimitsForVersion(version); assertPosterPageSize(options.size);
  const page = { name: options.name, background: options.background, childIds: [...(options.childIds ?? [])] };
  return version === 3 ? { ...page, size: { width: options.size.width, height: options.size.height } } : page;
}
/** structuredClone drops the SDK's non-enumerable SBlob brand. Keep immutable blobs intact. */
export function clonePoster<T>(value: T): T {
  if (isSBlob(value)) return value;
  if (Array.isArray(value)) return value.map(clonePoster) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clonePoster(v)])) as T;
  return value;
}
export function toDraftScene(snapshot: PosterSnapshot): PosterDraftScene {
  const next = clonePoster(snapshot) as PosterDraftScene;
  next.assets = Object.fromEntries(Object.entries(snapshot.assets).map(([id, { blob: _blob, ...asset }]) => [id, asset]));
  return next;
}
export function identityTransform(x = 0, y = 0): Transform { return [1, 0, 0, 1, x, y]; }
export function multiplyTransform(a: Transform, b: Transform): Transform {
  return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
}
export function invertTransform(t: Transform): Transform {
  const d = t[0] * t[3] - t[1] * t[2];
  if (!Number.isFinite(d) || Math.abs(d) < 1e-8) throw new Error('不可逆变换');
  return [t[3] / d, -t[1] / d, -t[2] / d, t[0] / d, (t[2] * t[5] - t[3] * t[4]) / d, (t[1] * t[4] - t[0] * t[5]) / d];
}
export function centerCrop(sourceWidth: number, sourceHeight: number, frameWidth: number, frameHeight: number): Crop {
  const sourceRatio = sourceWidth / sourceHeight, frameRatio = frameWidth / frameHeight;
  if (sourceRatio > frameRatio) { const width = frameRatio / sourceRatio; return { x: (1 - width) / 2, y: 0, width, height: 1 }; }
  const height = sourceRatio / frameRatio; return { x: 0, y: (1 - height) / 2, width: 1, height };
}
export const fullCrop = (): Crop => ({ x: 0, y: 0, width: 1, height: 1 });
export function elementBase(name: string, width: number, height: number, x = 0, y = 0): ElementBase {
  return { name, width, height, transform: identityTransform(x, y), opacity: 1, locked: false, hidden: false };
}
