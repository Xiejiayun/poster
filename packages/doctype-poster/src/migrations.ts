import { clonePoster, type PosterDraftSceneV2, type PosterSnapshotV2 } from './model.js';
import { assertPosterScene, assertPosterSnapshot, readPosterScene, readPosterSnapshot } from './validation.js';
import { assertPosterSnapshotFitsHost } from './snapshot-budget.js';

/** Capacity is the only v2 model change. No IDs, styles, font identities or bytes are rewritten. */
export function migratePosterSceneToV2(value: unknown): PosterDraftSceneV2 {
  const source = readPosterScene(value);
  const result: PosterDraftSceneV2 = { ...clonePoster(source), schemaVersion: 2 };
  assertPosterScene(result); assertPosterSnapshotFitsHost(result);
  return result;
}

/** Preserve branded SBlobs; JSON/structuredClone would corrupt their SDK identity. */
export function migratePosterSnapshotToV2(value: unknown): PosterSnapshotV2 {
  const source = readPosterSnapshot(value);
  const result: PosterSnapshotV2 = { ...clonePoster(source), schemaVersion: 2 };
  assertPosterSnapshot(result); assertPosterSnapshotFitsHost(result);
  return result;
}
