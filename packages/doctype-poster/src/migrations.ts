import { clonePoster, createPosterPage, posterLimitsForVersion, type PosterDraftScene, type PosterDraftSceneV2, type PosterDraftSceneV3, type PosterDraftSceneV4, type PosterSnapshot, type PosterSnapshotV2, type PosterSnapshotV3, type PosterSnapshotV4, type PosterSchemaVersion, type LegacyPosterElement, type PosterElementV4, type InlineStyle } from './model.js';
import { assertPosterScene, assertPosterSnapshot, readPosterScene, readPosterSnapshot } from './validation.js';
import { assertPosterSnapshotFitsHost } from './snapshot-budget.js';

/** Capacity is the only v2 model change; every newer source is rejected. */
export function migratePosterSceneToV2(value: unknown): PosterDraftSceneV2 {
  const source = readPosterScene(value);
  if (source.schemaVersion > 2) throw new Error('新版海报不能降级为 v2，请使用对应版本的文档');
  const result = { ...clonePoster(source), schemaVersion: 2 } as PosterDraftSceneV2;
  assertPosterScene(result); assertPosterSnapshotFitsHost(result); return result;
}
export function migratePosterSnapshotToV2(value: unknown): PosterSnapshotV2 {
  const source = readPosterSnapshot(value);
  if (source.schemaVersion > 2) throw new Error('新版海报不能降级为 v2，请使用对应版本的文档');
  const result = { ...clonePoster(source), schemaVersion: 2 } as PosterSnapshotV2;
  assertPosterSnapshot(result); assertPosterSnapshotFitsHost(result); return result;
}
/** v3 adds an owned size to every old page; visual content and resources stay exact. */
export function migratePosterSceneToV3(value: unknown): PosterDraftSceneV3 {
  const source = readPosterScene(value);
  if (source.schemaVersion === 4) throw new Error('新版海报不能降级为 v3，请使用对应版本的文档');
  const result: PosterDraftSceneV3 = source.schemaVersion === 3 ? source : {
    ...source, schemaVersion: 3, pages: Object.fromEntries(source.pageOrder.map(id => [id, createPosterPage(3, { ...source.pages[id], size: source.pageSize })])),
  };
  assertPosterScene(result); assertPosterSnapshotFitsHost(result); return result;
}
export function migratePosterSnapshotToV3(value: unknown): PosterSnapshotV3 {
  const source = readPosterSnapshot(value);
  if (source.schemaVersion === 4) throw new Error('新版海报不能降级为 v3，请使用对应版本的文档');
  const result: PosterSnapshotV3 = source.schemaVersion === 3 ? source : {
    ...source, schemaVersion: 3, pages: Object.fromEntries(source.pageOrder.map(id => [id, createPosterPage(3, { ...source.pages[id], size: source.pageSize })])),
  };
  assertPosterSnapshot(result); assertPosterSnapshotFitsHost(result); return result;
}
/** Structural element conversion. Text still needs explicit layout/admission review. */
export function migratePosterElementToV4(value: LegacyPosterElement): PosterElementV4 {
  const element = clonePoster(value);
  if (element.type === 'text') {
    const { fontId, fontSize, fill, letterSpacing, italic, underline, strikethrough, align, verticalAlign, lineHeight, ...rest } = element;
    const defaultStyle: InlineStyle = { fontId, fontSize, fill, letterSpacing, italic: italic ?? false, underline: underline ?? false, strikethrough: strikethrough ?? false };
    return { ...rest, blendMode: 'normal', defaultStyle, runs: element.text ? [{ start: 0, end: element.text.length, style: clonePoster(defaultStyle) }] : [], paragraph: { align, verticalAlign, lineHeight }, flow: { kind: 'box' } };
  }
  if (element.type === 'path') {
    const { points, closed, ...rest } = element;
    return { ...rest, blendMode: 'normal', geometry: { kind: 'polyline', points, closed }, fillRule: 'nonzero', lineCap: 'round', lineJoin: 'round', miterLimit: 10 };
  }
  if (element.type === 'group') {
    const { shadow, ...rest } = element;
    if (shadow !== undefined && shadow !== null) throw new TypeError('组合不支持阴影');
    return { ...rest, blendMode: 'normal', ...(shadow === null ? { shadow: null } : {}) };
  }
  return { ...element, blendMode: 'normal' };
}
function fromV3(source: PosterSnapshotV3): PosterSnapshotV4;
function fromV3(source: PosterDraftSceneV3): PosterDraftSceneV4;
function fromV3(source: PosterDraftSceneV3 | PosterSnapshotV3): PosterDraftSceneV4 | PosterSnapshotV4 {
  return { ...source, schemaVersion: 4, elements: Object.fromEntries(Object.entries(source.elements).map(([id, element]) => [id, migratePosterElementToV4(element)])),
    fonts: Object.fromEntries(Object.entries(source.fonts).map(([id, font]) => [id, { ...font, kind: 'builtin' as const }])), fontSources: {} };
}
/** Preserve branded SBlobs; same-version reads do not reshape text or normalize data. */
export function migratePosterSceneToV4(value: unknown): PosterDraftSceneV4 {
  const source = readPosterScene(value);
  const result = source.schemaVersion === 4 ? source : fromV3(migratePosterSceneToV3(source));
  assertPosterScene(result); assertPosterSnapshotFitsHost(result); return result;
}
export function migratePosterSnapshotToV4(value: unknown): PosterSnapshotV4 {
  const source = readPosterSnapshot(value);
  const result = source.schemaVersion === 4 ? source : fromV3(migratePosterSnapshotToV3(source));
  assertPosterSnapshot(result); assertPosterSnapshotFitsHost(result); return result;
}
/** Reading alone never upgrades; this explicit route rejects all downgrades. */
export function migratePosterScene(value: unknown, targetVersion: PosterSchemaVersion): PosterDraftScene {
  posterLimitsForVersion(targetVersion);
  if (targetVersion === 4) return migratePosterSceneToV4(value);
  if (targetVersion === 3) return migratePosterSceneToV3(value);
  if (targetVersion === 2) return migratePosterSceneToV2(value);
  const source = readPosterScene(value); if (source.schemaVersion !== 1) throw new Error('新版海报不能导入旧版文档，请使用对应版本的文档');
  assertPosterSnapshotFitsHost(source); return source;
}
export function migratePosterSnapshot(value: unknown, targetVersion: PosterSchemaVersion): PosterSnapshot {
  posterLimitsForVersion(targetVersion);
  if (targetVersion === 4) return migratePosterSnapshotToV4(value);
  if (targetVersion === 3) return migratePosterSnapshotToV3(value);
  if (targetVersion === 2) return migratePosterSnapshotToV2(value);
  const source = readPosterSnapshot(value); if (source.schemaVersion !== 1) throw new Error('新版海报不能导入旧版文档，请使用对应版本的文档');
  assertPosterSnapshotFitsHost(source); return source;
}
