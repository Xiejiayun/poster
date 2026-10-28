import { clonePoster, createPosterPage, posterLimitsForVersion, type PosterDraftScene, type PosterDraftSceneV2, type PosterDraftSceneV3, type PosterSnapshot, type PosterSnapshotV2, type PosterSnapshotV3, type PosterSchemaVersion } from './model.js';
import { assertPosterScene, assertPosterSnapshot, readPosterScene, readPosterSnapshot } from './validation.js';
import { assertPosterSnapshotFitsHost } from './snapshot-budget.js';

/** Capacity is the only v2 model change. No IDs, styles, font identities or bytes are rewritten. */
export function migratePosterSceneToV2(value: unknown): PosterDraftSceneV2 {
  const source = readPosterScene(value);
  if (source.schemaVersion === 3) throw new Error('新版海报不能降级为 v2，请使用对应版本的文档');
  const result: PosterDraftSceneV2 = { ...clonePoster(source), schemaVersion: 2 };
  assertPosterScene(result); assertPosterSnapshotFitsHost(result);
  return result;
}

/** Preserve branded SBlobs; JSON/structuredClone would corrupt their SDK identity. */
export function migratePosterSnapshotToV2(value: unknown): PosterSnapshotV2 {
  const source = readPosterSnapshot(value);
  if (source.schemaVersion === 3) throw new Error('新版海报不能降级为 v2，请使用对应版本的文档');
  const result: PosterSnapshotV2 = { ...clonePoster(source), schemaVersion: 2 };
  assertPosterSnapshot(result); assertPosterSnapshotFitsHost(result);
  return result;
}

/** v3 adds an owned size to every old page; visual content and resources stay exact. */
export function migratePosterSceneToV3(value: unknown): PosterDraftSceneV3 {
  const source = readPosterScene(value);
  const result: PosterDraftSceneV3 = source.schemaVersion === 3 ? source : {
    ...source, schemaVersion: 3,
    pages: Object.fromEntries(source.pageOrder.map(id => [id, createPosterPage(3, { ...source.pages[id], size: source.pageSize })])),
  };
  assertPosterScene(result); assertPosterSnapshotFitsHost(result); return result;
}

export function migratePosterSnapshotToV3(value: unknown): PosterSnapshotV3 {
  const source = readPosterSnapshot(value);
  const result: PosterSnapshotV3 = source.schemaVersion === 3 ? source : {
    ...source, schemaVersion: 3,
    pages: Object.fromEntries(source.pageOrder.map(id => [id, createPosterPage(3, { ...source.pages[id], size: source.pageSize })])),
  };
  assertPosterSnapshot(result); assertPosterSnapshotFitsHost(result); return result;
}

/** The only cross-version route used by imports. Reading alone never upgrades. */
export function migratePosterScene(value: unknown, targetVersion: PosterSchemaVersion): PosterDraftScene {
  posterLimitsForVersion(targetVersion);
  if (targetVersion === 3) return migratePosterSceneToV3(value);
  if (targetVersion === 2) return migratePosterSceneToV2(value);
  const source = readPosterScene(value);
  if (source.schemaVersion !== 1) throw new Error('新版海报不能导入旧版文档，请使用对应版本的文档');
  assertPosterSnapshotFitsHost(source); return source;
}

export function migratePosterSnapshot(value: unknown, targetVersion: PosterSchemaVersion): PosterSnapshot {
  posterLimitsForVersion(targetVersion);
  if (targetVersion === 3) return migratePosterSnapshotToV3(value);
  if (targetVersion === 2) return migratePosterSnapshotToV2(value);
  const source = readPosterSnapshot(value);
  if (source.schemaVersion !== 1) throw new Error('新版海报不能导入旧版文档，请使用对应版本的文档');
  assertPosterSnapshotFitsHost(source); return source;
}
