import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { unzipSync, zipSync } from 'fflate';
import { createSBlob, encodeSValue } from '@unidocs/svalue-codec';
import type { SValue } from '@unidocs/protocol';
import { clonePoster, initialPosterScene, measurePosterSnapshotBudget, planV4Merge, resolveV4Merge, type MergeChoice, type PosterDraftSceneV4 } from '@unidocs/doctype-poster';
import { encodeRecovery, MAX_DRAFT_BYTES, MAX_DRAFT_EXPANDED_BYTES } from '../../packages/view-poster/src/draft-codec.js';
import { decodeMergeEnvelope, decodeRecoverySource, encodeMergeEnvelope, materializeMergeBytes, recoveryDigest, SOURCE_FORMAT, type MergeBytes, type MergeEnvelope } from '../../packages/view-poster/src/merge-codec.js';
import type { RecoverySourceRecord } from '../../packages/view-poster/src/merge-host.js';

const scene = () => initialPosterScene(4) as PosterDraftSceneV4;
const hex = 'a'.repeat(64);
function fixture() {
  const base = scene(), local = clonePoster(base), remote = clonePoster(base);
  local.pages[local.pageOrder[0]].name = '我的标题'; remote.pages[remote.pageOrder[0]].name = '远端标题';
  const snapshot = encodeSValue(base as unknown as SValue);
  const identity = { documentId: 'document-a', documentType: 'unidocs.poster/v4', documentContractIdx: 0, versionIdx: 1, snapshotDigest: recoveryDigest(snapshot), snapshotByteLength: snapshot.length };
  const envelope: MergeEnvelope = { version: 1, sourceRef: { recordId: 'source-a', revision: 1, digest: `sha256:${hex}` }, base: identity, remote: { ...identity, versionIdx: 2 }, algorithmVersion: '1', policyVersion: '1', planDigest: hex, basisDigest: hex, choiceRevision: 0, generation: 'connection-1:0', scenes: { base, local, remote }, conflicts: [], choices: {}, candidate: null, confirmation: null, reconciliation: null };
  const bytes: MergeBytes = { base: {}, local: {}, remote: {} }; return { envelope, bytes };
}
function rewrite(bytes: Uint8Array, change: (data: Record<string, any>) => void): Uint8Array {
  const files = unzipSync(bytes), value = JSON.parse(new TextDecoder().decode(files['merge.json'])); change(value);
  files['merge.json'] = new TextEncoder().encode(JSON.stringify(value)); return zipSync(files);
}
function pathCandidate(pathCount: number) {
  const input = fixture(), { envelope, bytes } = input;
  const photo = Uint8Array.from(readFileSync(new URL('../fixtures/v1/assets/october-still-life.jpg', import.meta.url)));
  let seed = 0x2468ace;
  // Real bounded geometry with deterministic, poorly compressible coordinates.
  const coordinate = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000 * 1000; };
  for (const side of ['base', 'local', 'remote'] as const) {
    const current = envelope.scenes[side]; current.pages['page-1'].name = '海报';
    current.assets.photo = { mediaType: 'image/jpeg', byteLength: photo.length, width: 1088, height: 1456 };
    bytes[side].photo = photo.slice();
    current.elements.photo = { type: 'image', name: '照片', transform: [1, 0, 0, 1, 0, 0], width: 100, height: 100, opacity: 1, locked: false, hidden: false, blendMode: 'normal', assetId: 'photo', fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 } };
    current.pages['page-1'].childIds.push('photo');
    for (let index = 0; index < pathCount; index++) {
      const id = `path-${index}`;
      current.elements[id] = { type: 'path', name: id, transform: [1, 0, 0, 1, 0, 0], width: 1000, height: 1000, opacity: 1, locked: false, hidden: false, blendMode: 'normal',
        geometry: { kind: 'polyline', points: Array.from({ length: 4000 }, coordinate), closed: false }, fill: '#112233', stroke: '#000000', strokeWidth: 1, fillRule: 'nonzero', lineCap: 'butt', lineJoin: 'miter', miterLimit: 10 };
      current.pages['page-1'].childIds.push(id);
    }
    expect(measurePosterSnapshotBudget(current).fits).toBe(true);
  }
  for (const side of ['base', 'remote'] as const) {
    const current = envelope.scenes[side];
    const snapshot = encodeSValue({ ...current, assets: { photo: { ...current.assets.photo, blob: createSBlob(recoveryDigest(photo).slice(7)) } } } as unknown as SValue);
    envelope[side] = { ...envelope[side], snapshotDigest: recoveryDigest(snapshot), snapshotByteLength: snapshot.length };
  }
  const source = encodeRecovery({ source: { identity: { documentId: envelope.base.documentId, documentType: envelope.base.documentType }, baseVersionIdx: envelope.base.versionIdx, savedScene: envelope.scenes.base }, scene: envelope.scenes.local, undo: [], redo: [], migrationSource: [] }, bytes.local);
  envelope.sourceRef = { ...envelope.sourceRef, digest: recoveryDigest(source) };
  const plan = planV4Merge({ basis: { documentId: envelope.base.documentId, documentType: envelope.base.documentType, contractId: 'poster/4', sourceRecoveryId: envelope.sourceRef.recordId, sourceRecoveryDigest: envelope.sourceRef.digest, baseVersionIdx: 1, remoteVersionIdx: 2, localRevision: 1, connectionEpoch: 'connection-1' },
    base: { scene: envelope.scenes.base, bytes: bytes.base }, local: { scene: envelope.scenes.local, bytes: bytes.local }, remote: { scene: envelope.scenes.remote, bytes: bytes.remote } });
  expect(plan.issues).toEqual([]); expect(plan.retention.totalBytes).toBe(photo.length); expect(plan.retention.totalBytes).toBeLessThan(6 * 1024 * 1024);
  expect(plan.conflicts).toHaveLength(pathCount); expect(plan.conflicts.every(conflict => conflict.fields.length === 1 && conflict.fields[0] === 'geometry')).toBe(true);
  const choices: Record<string, MergeChoice> = Object.fromEntries(plan.conflicts.map(conflict => [conflict.id, 'local']));
  const result = resolveV4Merge(plan, { planDigest: plan.planDigest, basisDigest: plan.basisDigest, revision: 1, choices }, { basisDigest: plan.basisDigest, choiceRevision: 1 });
  expect(result.status).toBe('candidate'); if (result.status !== 'candidate') throw new Error('fixture must produce a complete candidate');
  expect(measurePosterSnapshotBudget(result.scene).fits).toBe(true);
  Object.assign(envelope, { algorithmVersion: plan.algorithmVersion, policyVersion: plan.policyVersion, planDigest: plan.planDigest, basisDigest: plan.basisDigest, conflicts: plan.conflicts, choices, choiceRevision: 1,
    candidate: { scene: result.scene, resourceBindings: result.resourceBindings, digest: result.candidateDigest } });
  envelope.confirmation = { planDigest: envelope.planDigest, basisDigest: envelope.basisDigest, choiceRevision: 1, candidateDigest: result.candidateDigest, generation: envelope.generation };
  return input;
}
describe('independent bounded merge recovery codec', () => {
  it('round-trips complete isolated candidates without inheriting draft history', () => {
    const input = fixture(), encoded = encodeMergeEnvelope(input.envelope, input.bytes), decoded = decodeMergeEnvelope(encoded);
    expect(decoded.envelope).toEqual(input.envelope); expect(decoded.bytes).toEqual(input.bytes);
    expect(decoded.envelope.scenes.local.pages['page-1'].name).toBe('我的标题');
    expect(decoded.envelope.scenes.remote.pages['page-1'].name).toBe('远端标题');
    expect(decoded.envelope).not.toHaveProperty('undo');
  });
  it('rejects unknown fields, stale confirmation and corrupt ZIP data', () => {
    const input = fixture(), encoded = encodeMergeEnvelope(input.envelope, input.bytes);
    expect(() => decodeMergeEnvelope(rewrite(encoded, value => { value.envelope.hiddenBytes = 'extra'; }))).toThrow('字段');
    expect(() => decodeMergeEnvelope(rewrite(encoded, value => { value.envelope.confirmation = { planDigest: hex, basisDigest: hex, choiceRevision: 9, candidateDigest: hex, generation: 'old' }; }))).toThrow('确认');
    const broken = encoded.slice(); broken[45] ^= 0x7f; expect(() => decodeMergeEnvelope(broken)).toThrow();
  });
  it('retains same resource ID with distinct side bytes and detects binding substitution', () => {
    const input = fixture();
    const photos = ['october-still-life.jpg', 'atelier-still-life.jpg', 'coffee-still-life.jpg'];
    for (const [index, side] of (['base', 'local', 'remote'] as const).entries()) {
      const data = Uint8Array.from(readFileSync(new URL(`../fixtures/v1/assets/${photos[index]}`, import.meta.url)));
      input.envelope.scenes[side].assets.photo = { mediaType: 'image/jpeg', byteLength: data.length, width: 1088, height: 1456 };
      input.bytes[side].photo = data;
    }
    const decoded = decodeMergeEnvelope(encodeMergeEnvelope(input.envelope, input.bytes));
    expect(decoded.bytes.base.photo).not.toEqual(decoded.bytes.local.photo); expect(decoded.bytes.remote.photo).toEqual(input.bytes.remote.photo);
    decoded.envelope.candidate = { scene: clonePoster(decoded.envelope.scenes.local), resourceBindings: [{ outputId: 'photo', source: { side: 'local', kind: 'image', id: 'photo' }, digest: recoveryDigest(decoded.bytes.local.photo).slice(7), byteLength: decoded.bytes.local.photo.length }], digest: hex };
    expect(materializeMergeBytes(decoded.envelope, decoded.bytes).photo).toEqual(input.bytes.local.photo);
    const substituted = { ...decoded.bytes, local: { ...decoded.bytes.local, photo: decoded.bytes.remote.photo } };
    expect(() => materializeMergeBytes(decoded.envelope, substituted)).toThrow('绑定');
  });
  it('counts all unselected side resources against the 6 MiB retained budget', () => {
    const input = fixture();
    for (const [index, side] of (['base', 'local', 'remote'] as const).entries()) {
      const data = new Uint8Array(2 * 1024 * 1024 + 1).fill(index);
      input.envelope.scenes[side].assets.photo = { mediaType: 'image/png', byteLength: data.length, width: 1, height: 1 }; input.bytes[side].photo = data;
    }
    expect(() => encodeMergeEnvelope(input.envelope, input.bytes)).toThrow('6 MiB');
  });
  it('rejects a complete merge ZIP over 8 MiB while preserving valid source scenes and bytes', () => {
    const small = pathCandidate(1), accepted = encodeMergeEnvelope(small.envelope, small.bytes);
    expect(accepted.length).toBeLessThan(MAX_DRAFT_BYTES);
    const decoded = decodeMergeEnvelope(accepted);
    expect(decoded.envelope).toEqual(small.envelope); expect(decoded.bytes).toEqual(small.bytes);

    const input = pathCandidate(48), before = JSON.stringify(input.envelope), bytesBefore = structuredClone(input.bytes);
    // Reuse the real codec's resource index and files: both fixtures contain the
    // same single JPEG. Only the complete, kernel-produced envelope grows.
    const files = unzipSync(accepted), metadata = JSON.parse(new TextDecoder().decode(files['merge.json']));
    metadata.envelope = input.envelope;
    files['merge.json'] = new TextEncoder().encode(JSON.stringify(metadata));
    expect(Object.values(files).reduce((sum, file) => sum + file.length, 0)).toBeLessThan(MAX_DRAFT_EXPANDED_BYTES);
    const actualZip = zipSync(files, { level: 6 });
    expect(actualZip.length).toBeGreaterThan(MAX_DRAFT_BYTES);
    expect(() => encodeMergeEnvelope(input.envelope, input.bytes)).toThrow(new RangeError('草稿超过本地保存上限。'));
    expect(JSON.stringify(input.envelope)).toBe(before); expect(input.bytes).toEqual(bytesBefore);
    expect(materializeMergeBytes(input.envelope, input.bytes).photo).toEqual(bytesBefore.local.photo);
  }, 30000);
  it('rejects a package self-reporting a saved scene different from Host-attested B', () => {
    const input = fixture(), raw = encodeRecovery({ source: { identity: { documentId: 'document-a', documentType: 'unidocs.poster/v4' }, baseVersionIdx: 1, savedScene: input.envelope.scenes.local }, scene: input.envelope.scenes.local, undo: [], redo: [], migrationSource: [] }, {});
    const cbor = encodeSValue(input.envelope.scenes.base as unknown as SValue);
    const record: RecoverySourceRecord = { kind: 'source', originatingOperationId: 'operation-a', createdAt: '2026-10-29T00:00:00Z', updatedAt: '2026-10-29T00:00:00Z', metadata: {}, ref: { recordId: 'source-a', revision: 1, digest: recoveryDigest(raw) }, format: SOURCE_FORMAT, payload: Uint8Array.from(raw).buffer, payloadByteLength: raw.length, payloadDigest: recoveryDigest(raw), base: input.envelope.base, baseSnapshotCbor: Uint8Array.from(cbor).buffer };
    expect(() => decodeRecoverySource(record, record.ref)).toThrow('基版');
  });
});
