import type { DraftResourceEntry, LocalAssetBytes, PosterDraftScene, PosterSchemaVersion } from '@unidocs/doctype-poster';

/** A session-issued capability. Matching public fields alone never authorize an apply. */
export interface ScenePreviewBasis {
  readonly sessionIdentity: object;
  readonly connectionIdentity: object;
  readonly documentIdentity: string | null;
  readonly revision: number;
  readonly baseVersionIdx: number;
  readonly canonical: string;
}
export interface ScenePreviewInput {
  readonly basis: ScenePreviewBasis;
  readonly scene: PosterDraftScene;
  readonly bytes: LocalAssetBytes;
  readonly resources?: ReadonlyMap<string, DraftResourceEntry>;
}

/** Reviewable output of a session-owned import; public fields alone grant no authority. */
export interface PreparedPosterImport {
  readonly kind: 'native' | 'recovery' | 'clipboard' | 'component';
  readonly basis: ScenePreviewBasis;
  readonly sourceScene: PosterDraftScene;
  readonly sourceBytes: LocalAssetBytes;
  readonly sourceVersion: PosterSchemaVersion;
  readonly targetVersion: PosterSchemaVersion;
  readonly scene: PosterDraftScene;
  readonly bytes: LocalAssetBytes;
  readonly needsTextLayoutReview: boolean;
}

/** Public bytes can change in place, including to a different image of equal length. */
export function samePreviewBytes(current: LocalAssetBytes, owned: LocalAssetBytes): boolean {
  const keys = Object.keys(current);
  return keys.length === Object.keys(owned).length && keys.every(id => {
    const data = current[id], before = owned[id];
    return Object.hasOwn(owned, id) && data instanceof Uint8Array && data.byteLength === before.byteLength
      && data.every((byte, index) => byte === before[index]);
  });
}
