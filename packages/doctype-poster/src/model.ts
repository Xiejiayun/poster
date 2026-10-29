import * as legacy from './model-v3.js';
import { BUILTIN_FONTS_V4, POSTER_LIMITS_V4, initialPosterSnapshotV4, type BuiltinFontInstance, type Paint, type PosterDraftSceneV4, type PosterSnapshotV4, type PosterElementV4, type PosterPageV4, type TextElementV4, type ImageElementV4, type ShapeElementV4, type PathElementV4, type GroupElementV4, type ElementBaseV4 } from './model-v4.js';
export * from './model-v3.js';
export * from './model-v4.js';

export type LegacyPosterSchemaVersion = legacy.PosterSchemaVersion;
export type LegacyPosterDraftScene = legacy.PosterDraftScene;
export type LegacyPosterSnapshot = legacy.PosterSnapshot;
export type LegacyPosterElement = legacy.PosterElement;
export type LegacyTextElement = legacy.TextElement;
export type LegacyPathElement = legacy.PathElement;
export type LegacyImageElement = legacy.ImageElement;
export type LegacyShapeElement = legacy.ShapeElement;
export type LegacyGroupElement = legacy.GroupElement;
export type PosterSchemaVersion = 1 | 2 | 3 | 4;
export type PosterDraftScene = legacy.PosterDraftScene | PosterDraftSceneV4;
export type PosterScene = PosterDraftScene;
export type PosterSnapshot = legacy.PosterSnapshot | PosterSnapshotV4;
export type VersionedPosterDraftScene = PosterDraftScene;
export type VersionedPosterSnapshot = PosterSnapshot;
export type PosterElement = legacy.PosterElement | PosterElementV4;
export type TextElement = legacy.TextElement | TextElementV4;
export type ImageElement = legacy.ImageElement | ImageElementV4;
export type ShapeElement = legacy.ShapeElement | ShapeElementV4;
export type PathElement = legacy.PathElement | PathElementV4;
export type GroupElement = legacy.GroupElement | GroupElementV4;
export type PosterPage = legacy.PosterPageV1 | legacy.PosterPageV2 | legacy.PosterPageV3 | PosterPageV4;
export const POSTER_LIMITS_V3 = legacy.POSTER_LIMITS;
export const BUILTIN_FONTS_V3 = legacy.BUILTIN_FONTS;

export function posterLimitsForVersion(version: 4): typeof POSTER_LIMITS_V4;
export function posterLimitsForVersion(version: LegacyPosterSchemaVersion): ReturnType<typeof legacy.posterLimitsForVersion>;
export function posterLimitsForVersion(version: PosterSchemaVersion): typeof POSTER_LIMITS_V4 | ReturnType<typeof legacy.posterLimitsForVersion>;
export function posterLimitsForVersion(version: PosterSchemaVersion) {
  if (version === 4) return POSTER_LIMITS_V4;
  return legacy.posterLimitsForVersion(version);
}
export function posterOperationLimitForVersion(version: PosterSchemaVersion): number { return version === 4 ? 4096 : legacy.posterOperationLimitForVersion(version); }
export function builtinFontsForVersion(version: 4): Readonly<Record<string, BuiltinFontInstance>>;
export function builtinFontsForVersion(version: LegacyPosterSchemaVersion): Readonly<Record<string, legacy.PosterFont>>;
export function builtinFontsForVersion(version: PosterSchemaVersion): Readonly<Record<string, legacy.PosterFont | BuiltinFontInstance>>;
export function builtinFontsForVersion(version: PosterSchemaVersion) { return version === 4 ? BUILTIN_FONTS_V4 : legacy.builtinFontsForVersion(version); }
export function initialPosterSnapshot(version: 1): legacy.PosterSnapshotV1;
export function initialPosterSnapshot(version: 2): legacy.PosterSnapshotV2;
export function initialPosterSnapshot(version: 3): legacy.PosterSnapshotV3;
export function initialPosterSnapshot(version?: 4): PosterSnapshotV4;
export function initialPosterSnapshot(version: LegacyPosterSchemaVersion): legacy.PosterSnapshot;
export function initialPosterSnapshot(version: PosterSchemaVersion): PosterSnapshot;
export function initialPosterSnapshot(version: PosterSchemaVersion = 4): PosterSnapshot { return version === 4 ? initialPosterSnapshotV4() : legacy.initialPosterSnapshot(version); }
export function initialPosterScene(version: 1): legacy.PosterDraftSceneV1;
export function initialPosterScene(version: 2): legacy.PosterDraftSceneV2;
export function initialPosterScene(version: 3): legacy.PosterDraftSceneV3;
export function initialPosterScene(version?: 4): PosterDraftSceneV4;
export function initialPosterScene(version: LegacyPosterSchemaVersion): legacy.PosterDraftScene;
export function initialPosterScene(version: PosterSchemaVersion): PosterDraftScene;
export function initialPosterScene(version: PosterSchemaVersion = 4): PosterDraftScene { return toDraftScene(initialPosterSnapshot(version)); }
export interface PosterPageOptions { name: string; background: Paint; childIds?: readonly string[]; size: legacy.PosterPageSize }
export function createPosterPage(version: 1, options: legacy.PosterPageOptions): legacy.PosterPageV1;
export function createPosterPage(version: 2, options: legacy.PosterPageOptions): legacy.PosterPageV2;
export function createPosterPage(version: 3, options: legacy.PosterPageOptions): legacy.PosterPageV3;
export function createPosterPage(version: 4, options: PosterPageOptions): PosterPageV4;
export function createPosterPage(version: LegacyPosterSchemaVersion, options: legacy.PosterPageOptions): legacy.PosterPageV1 | legacy.PosterPageV2 | legacy.PosterPageV3;
export function createPosterPage(version: PosterSchemaVersion, options: PosterPageOptions): PosterPage;
export function createPosterPage(version: PosterSchemaVersion, options: PosterPageOptions): PosterPage {
  posterLimitsForVersion(version); legacy.assertPosterPageSize(options.size);
  if (version === 4) return { name: options.name, background: legacy.clonePoster(options.background), childIds: [...(options.childIds ?? [])], size: { ...options.size } };
  if (typeof options.background !== 'string') throw new TypeError('旧版页面不支持渐变背景');
  return legacy.createPosterPage(version, { ...options, background: options.background });
}
export function effectivePageSize(scene: PosterDraftScene | PosterSnapshot, pageId: string): Readonly<legacy.PosterPageSize> {
  if (scene.schemaVersion !== 4) return legacy.effectivePageSize(scene, pageId);
  if (!Object.hasOwn(scene.pages, pageId) || !scene.pageOrder.includes(pageId)) throw new TypeError('页面不存在：' + pageId);
  const size = scene.pages[pageId]!.size; legacy.assertPosterPageSize(size, `pages.${pageId}.size`); return { ...size };
}
export function toDraftScene(snapshot: PosterSnapshotV4): PosterDraftSceneV4;
export function toDraftScene(snapshot: legacy.PosterSnapshot): legacy.PosterDraftScene;
export function toDraftScene(snapshot: PosterSnapshot): PosterDraftScene;
export function toDraftScene(snapshot: PosterSnapshot): PosterDraftScene {
  if (snapshot.schemaVersion !== 4) return legacy.toDraftScene(snapshot);
  const next = legacy.clonePoster(snapshot);
  return { ...next,
    assets: Object.fromEntries(Object.entries(next.assets).map(([id, { blob: _blob, ...metadata }]) => [id, metadata])),
    fontSources: Object.fromEntries(Object.entries(next.fontSources).map(([id, { blob: _blob, ...metadata }]) => [id, metadata])),
  };
}
export function elementBaseV4(name: string, width: number, height: number, x = 0, y = 0): ElementBaseV4 { return { ...legacy.elementBase(name, width, height, x, y), blendMode: 'normal' }; }
