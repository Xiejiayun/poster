import type { SValue } from '@unidocs/protocol';
import { encodeSValue, isSBlob } from '@unidocs/svalue-codec';
import type { PosterDraftScene, PosterSnapshot } from './model.js';
import { assertPosterScene, assertPosterSnapshot } from './validation.js';

/** Pinned Host snapshot-validator and SValue decoder limits. Image bytes live in CAS. */
export const POSTER_HOST_SNAPSHOT_BYTES = 8 * 1024 * 1024;
export const POSTER_HOST_SNAPSHOT_VALUES = 1_000_000;
export interface PosterSnapshotBudget {
  byteLength: number;
  valueCount: number;
  maxByteLength: number;
  maxValueCount: number;
  fits: boolean;
}

/** Decoder tokens include map keys and both the SBlob tag and its byte string. */
function valueCount(value: unknown): number {
  if (isSBlob(value)) return 2;
  if (Array.isArray(value)) return 1 + value.reduce<number>((sum, item) => sum + valueCount(item), 0);
  if (value !== null && typeof value === 'object') return 1 + Object.values(value).reduce<number>((sum, item) => sum + 1 + valueCount(item), 0);
  return 1;
}

/**
 * Measure the formal encoding without inventing SBlob identities. Each metadata
 * map grows from four to five fields (same CBOR map header): key "blob" is five
 * bytes and tag 65536 + a 32-byte hash is 39 bytes, adding three decoder tokens.
 * A materialized snapshot is measured using its actual branded SBlob encoding.
 */
export function measurePosterSnapshotBudget(document: PosterDraftScene | PosterSnapshot): PosterSnapshotBudget {
  const snapshot = Object.values(document.assets).some(asset => Object.hasOwn(asset, 'blob'));
  if (snapshot) assertPosterSnapshot(document); else assertPosterScene(document);
  const assetCount = snapshot ? 0 : Object.keys(document.assets).length;
  const tokens = valueCount(document) + assetCount * 3;
  // Avoid allocating an encoded path-heavy document which the Host cannot read.
  if (tokens > POSTER_HOST_SNAPSHOT_VALUES) throw new RangeError(`正式快照解码值预算超限：${tokens} / ${POSTER_HOST_SNAPSHOT_VALUES}`);
  // Raising only this measurement ceiling lets callers report an exact oversize
  // result. Publication always uses the 8 MiB limit below and the normal codec.
  // The validated 2,000 elements bound even all-max-length CJK text below 128 MiB.
  const byteLength = encodeSValue(document as unknown as SValue, { limits: { maxEncodedBytes: 128 * 1024 * 1024 } }).byteLength + assetCount * 44;
  return { byteLength, valueCount: tokens, maxByteLength: POSTER_HOST_SNAPSHOT_BYTES,
    maxValueCount: POSTER_HOST_SNAPSHOT_VALUES, fits: byteLength <= POSTER_HOST_SNAPSHOT_BYTES };
}

/** Reject before local state publication/uploads, then check real snapshots again before commit. */
export function assertPosterSnapshotFitsHost(document: PosterDraftScene | PosterSnapshot): void {
  const budget = measurePosterSnapshotBudget(document);
  if (!budget.fits) throw new RangeError(`正式快照字节预算超限：${budget.byteLength} / ${budget.maxByteLength}（8 MiB）`);
}
