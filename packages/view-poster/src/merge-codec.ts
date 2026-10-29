import { assertPosterScene, assertPosterSnapshot, clonePoster, collectResourceEntries, toDraftScene, validateAssetBytes, type LocalAssetBytes, type PosterDraftSceneV4 } from '@unidocs/doctype-poster';
import { digestBytes as sha256Hex } from '../../doctype-poster/src/text-layout/identity.js';
import { decodeSValue } from '@unidocs/svalue-codec';
import type { MergeChoice, MergeConflict, MergeResourceBinding, MergeSide } from '../../doctype-poster/src/merge-v4-types.js';
import { canonicalScene, decodeRecovery, MAX_DRAFT_BYTES, packPosterArchive, sameScene, unpackPosterArchive } from './draft-codec.js';
import { validateImageHeader } from './image-header.js';
import type { RecoveryDigest, RecoveryRecordRef, RecoverySourceRecord, RecoveryVersionIdentity } from './merge-host.js';

export const MERGE_FORMAT = 'unidocs.poster.merge/v1';
export const SOURCE_FORMAT = 'unidocs.poster.recovery/v3';
const SIDES = ['base', 'local', 'remote'] as const;
const MAX_RESOURCES = 6 * 1024 * 1024;
export const recoveryDigest = (bytes: Uint8Array): RecoveryDigest => `sha256:${sha256Hex(bytes)}`;
export const sameIdentity = (a: RecoveryVersionIdentity, b: RecoveryVersionIdentity): boolean => canonicalScene(a) === canonicalScene(b);
export const sameRef = (a: RecoveryRecordRef, b: RecoveryRecordRef): boolean => a.recordId === b.recordId && a.revision === b.revision && a.digest === b.digest;
export interface MergeConfirmation { planDigest: string; basisDigest: string; choiceRevision: number; candidateDigest: string; generation: string }
export interface MergeEnvelope {
  version: 1; sourceRef: RecoveryRecordRef; base: RecoveryVersionIdentity; remote: RecoveryVersionIdentity;
  algorithmVersion: string; policyVersion: string; planDigest: string; basisDigest: string; choiceRevision: number; generation: string;
  scenes: Record<MergeSide, PosterDraftSceneV4>; conflicts: readonly MergeConflict[]; choices: Record<string, MergeChoice>;
  candidate: { scene: PosterDraftSceneV4; resourceBindings: readonly MergeResourceBinding[]; digest: string } | null;
  confirmation: MergeConfirmation | null;
  reconciliation: { previousMergeId: string; attemptDigest: RecoveryDigest; observedIdentity: RecoveryVersionIdentity; acknowledged: boolean } | null;
}
export type MergeBytes = Record<MergeSide, LocalAssetBytes>;
function object(value: unknown): Record<string, unknown> { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('合并恢复数据无效。'); return value as Record<string, unknown>; }
function keys(value: Record<string, unknown>, expected: string[]): void { if (Object.keys(value).sort().join('|') !== expected.sort().join('|')) throw new Error('合并恢复字段不兼容。'); }
function hex(value: unknown): void { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('合并摘要无效。'); }
export function assertRecoveryIdentity(value: unknown): asserts value is RecoveryVersionIdentity {
  const x = object(value); keys(x, ['documentId', 'documentType', 'documentContractIdx', 'versionIdx', 'snapshotDigest', 'snapshotByteLength']);
  if (typeof x.documentId !== 'string' || !x.documentId || typeof x.documentType !== 'string' || !x.documentType || !Number.isSafeInteger(x.documentContractIdx) || Number(x.documentContractIdx) < 0 || !Number.isSafeInteger(x.versionIdx) || Number(x.versionIdx) < 0 || !Number.isSafeInteger(x.snapshotByteLength) || Number(x.snapshotByteLength) <= 0 || Number(x.snapshotByteLength) > MAX_DRAFT_BYTES || typeof x.snapshotDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(x.snapshotDigest)) throw new Error('正式版本身份无效。');
}
export function assertRecoveryRef(value: unknown): asserts value is RecoveryRecordRef {
  const x = object(value); keys(x, ['recordId', 'revision', 'digest']);
  if (typeof x.recordId !== 'string' || !x.recordId || x.recordId.length > 200 || !Number.isSafeInteger(x.revision) || Number(x.revision) < 0 || typeof x.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(x.digest)) throw new Error('恢复记录引用无效。');
}
export function assertMergeEnvelope(value: unknown): asserts value is MergeEnvelope {
  const x = object(value); keys(x, ['version', 'sourceRef', 'base', 'remote', 'algorithmVersion', 'policyVersion', 'planDigest', 'basisDigest', 'choiceRevision', 'generation', 'scenes', 'conflicts', 'choices', 'candidate', 'confirmation', 'reconciliation']);
  if (x.version !== 1 || typeof x.algorithmVersion !== 'string' || typeof x.policyVersion !== 'string' || typeof x.generation !== 'string' || !x.generation || !Number.isSafeInteger(x.choiceRevision) || Number(x.choiceRevision) < 0) throw new Error('合并恢复版本无效。');
  assertRecoveryRef(x.sourceRef); assertRecoveryIdentity(x.base); assertRecoveryIdentity(x.remote); hex(x.planDigest); hex(x.basisDigest);
  if (x.base.documentId !== x.remote.documentId || x.base.documentType !== x.remote.documentType || x.base.documentContractIdx !== x.remote.documentContractIdx) throw new Error('合并来源文档或契约不一致。');
  const scenes = object(x.scenes); keys(scenes, [...SIDES]);
  for (const side of SIDES) { assertPosterScene(scenes[side]); if (scenes[side].schemaVersion !== 4) throw new Error('合并恢复仅支持 v4 海报。'); }
  if (!Array.isArray(x.conflicts) || x.conflicts.length > 10000) throw new Error('合并冲突列表无效。');
  const ids = new Map<string, readonly string[]>();
  for (const raw of x.conflicts) { const c = object(raw); if (typeof c.id !== 'string' || ids.has(c.id) || !Array.isArray(c.allowedChoices) || c.allowedChoices.some(v => !['base', 'local', 'remote', 'keep-both'].includes(v))) throw new Error('合并冲突标识无效。'); ids.set(c.id, c.allowedChoices); }
  for (const [id, choice] of Object.entries(object(x.choices))) if (!ids.get(id)?.includes(String(choice))) throw new Error('合并选择不属于当前冲突。');
  if (x.candidate !== null) {
    const c = object(x.candidate); keys(c, ['scene', 'resourceBindings', 'digest']); assertPosterScene(c.scene); if (c.scene.schemaVersion !== 4) throw new Error('合并结果格式无效。'); hex(c.digest);
    if (!Array.isArray(c.resourceBindings) || c.resourceBindings.length > 2800) throw new Error('合并资源绑定无效。');
    const seen = new Set<string>();
    for (const raw of c.resourceBindings) { const binding = object(raw), source = object(binding.source); keys(binding, ['outputId', 'source', 'digest', 'byteLength']); keys(source, ['side', 'kind', 'id']); hex(binding.digest);
      if (!SIDES.includes(source.side as MergeSide) || !['image', 'font'].includes(String(source.kind)) || typeof source.id !== 'string' || typeof binding.outputId !== 'string' || seen.has(binding.outputId) || !Number.isSafeInteger(binding.byteLength) || Number(binding.byteLength) <= 0) throw new Error('合并资源绑定无效。'); seen.add(binding.outputId); }
  }
  if (x.confirmation !== null) {
    const c = object(x.confirmation); keys(c, ['planDigest', 'basisDigest', 'choiceRevision', 'candidateDigest', 'generation']);
    if (!x.candidate || c.planDigest !== x.planDigest || c.basisDigest !== x.basisDigest || c.choiceRevision !== x.choiceRevision || c.generation !== x.generation || c.candidateDigest !== object(x.candidate).digest) throw new Error('合并确认已过期。');
  }
  if (x.reconciliation !== null) {
    const r = object(x.reconciliation); keys(r, ['previousMergeId', 'attemptDigest', 'observedIdentity', 'acknowledged']); assertRecoveryIdentity(r.observedIdentity);
    if (typeof r.previousMergeId !== 'string' || !r.previousMergeId || typeof r.acknowledged !== 'boolean' || r.attemptDigest !== x.remote.snapshotDigest || !sameIdentity(r.observedIdentity, x.remote) || (r.acknowledged && !x.confirmation)) throw new Error('正式内容核对记录无效。');
  }
}
export function materializeMergeBytes(envelope: MergeEnvelope, bytes: MergeBytes): LocalAssetBytes {
  if (!envelope.candidate) throw new Error('合并尚未形成完整结果。');
  const result: LocalAssetBytes = {};
  for (const binding of envelope.candidate.resourceBindings) {
    const data = bytes[binding.source.side][binding.source.id];
    const declared = collectResourceEntries(envelope.scenes[binding.source.side]).find(entry => entry.id === binding.source.id && entry.kind === binding.source.kind);
    if (!declared || !data || data.byteLength !== binding.byteLength || sha256Hex(data) !== binding.digest) throw new Error('合并素材绑定已变化。');
    Object.defineProperty(result, binding.outputId, { value: data.slice(), enumerable: true });
  }
  validateAssetBytes(envelope.candidate.scene, result); return result;
}
export function encodeMergeEnvelope(envelope: MergeEnvelope, bytes: MergeBytes): Uint8Array {
  assertMergeEnvelope(envelope);
  const files: LocalAssetBytes = {}, resources: { side: MergeSide; id: string; key: string; digest: string; byteLength: number }[] = [], byDigest = new Map<string, string>();
  let total = 0;
  for (const side of SIDES) {
    validateAssetBytes(envelope.scenes[side], bytes[side]);
    for (const entry of collectResourceEntries(envelope.scenes[side])) {
      const data = bytes[side][entry.id], digest = sha256Hex(data); let key = byDigest.get(digest);
      if (!key) { key = `r${byDigest.size}`; byDigest.set(digest, key); files[key] = data.slice(); total += data.byteLength; }
      resources.push({ side, id: entry.id, key, digest, byteLength: data.byteLength });
    }
  }
  if (total > MAX_RESOURCES) throw new RangeError('完整合并候选素材超过 6 MiB，源恢复包仍保留。');
  if (envelope.candidate) materializeMergeBytes(envelope, bytes);
  return packPosterArchive('merge.json', { envelope, resources }, files, MAX_DRAFT_BYTES, 4);
}
export function decodeMergeEnvelope(bytes: Uint8Array): { envelope: MergeEnvelope; bytes: MergeBytes } {
  const { files } = unpackPosterArchive(bytes, 'merge.json', MAX_DRAFT_BYTES);
  const metadata = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files['merge.json']))); keys(metadata, ['envelope', 'resources', 'assets']); assertMergeEnvelope(metadata.envelope);
  if (!Array.isArray(metadata.assets) || !Array.isArray(metadata.resources) || metadata.resources.length > 8400) throw new Error('合并资源索引无效。');
  const entries = new Map<string, Uint8Array>(), paths = new Set(['merge.json']); let total = 0;
  for (const raw of metadata.assets) { const a = object(raw); keys(a, ['id', 'path', 'byteLength']);
    if (typeof a.id !== 'string' || !/^r\d+$/.test(a.id) || entries.has(a.id) || typeof a.path !== 'string' || paths.has(a.path) || !files[a.path] || files[a.path].byteLength !== a.byteLength) throw new Error('合并资源文件无效。');
    paths.add(a.path); entries.set(a.id, files[a.path]); total += files[a.path].length; }
  if (paths.size !== Object.keys(files).length || total > MAX_RESOURCES) throw new Error('合并候选资源超限或包含未声明文件。');
  const result: MergeBytes = { base: {}, local: {}, remote: {} }, used = new Set<string>();
  for (const raw of metadata.resources) { const r = object(raw); keys(r, ['side', 'id', 'key', 'digest', 'byteLength']);
    if (!SIDES.includes(r.side as MergeSide) || typeof r.id !== 'string' || typeof r.key !== 'string' || Object.hasOwn(result[r.side as MergeSide], r.id)) throw new Error('合并资源侧别或标识无效。');
    const data = entries.get(r.key); if (!data || data.length !== r.byteLength || sha256Hex(data) !== r.digest) throw new Error('合并素材摘要不一致。'); used.add(r.key);
    Object.defineProperty(result[r.side as MergeSide], r.id, { value: data.slice(), enumerable: true }); }
  if (used.size !== entries.size) throw new Error('合并含未使用资源。');
  for (const side of SIDES) {
    const scene = metadata.envelope.scenes[side]; validateAssetBytes(scene, result[side]);
    const entries = collectResourceEntries(scene); if (entries.length !== Object.keys(result[side]).length) throw new Error('合并包含未声明素材。');
    for (const entry of entries) if (entry.kind === 'image') validateImageHeader(result[side][entry.id], entry.metadata.mediaType, entry.metadata);
  }
  if (metadata.envelope.candidate) materializeMergeBytes(metadata.envelope, result);
  return { envelope: clonePoster(metadata.envelope), bytes: result };
}
export function decodeRecoverySource(record: RecoverySourceRecord, expected: RecoveryRecordRef): ReturnType<typeof decodeRecovery> {
  assertRecoveryRef(record.ref); assertRecoveryIdentity(record.base);
  if (!sameRef(record.ref, expected) || record.format !== SOURCE_FORMAT || record.payload.byteLength !== record.payloadByteLength || recoveryDigest(new Uint8Array(record.payload)) !== record.ref.digest || record.payloadDigest !== record.ref.digest || record.baseSnapshotCbor.byteLength !== record.base.snapshotByteLength || recoveryDigest(new Uint8Array(record.baseSnapshotCbor)) !== record.base.snapshotDigest) throw new Error('Host 恢复源回读不一致。');
  const snapshot = decodeSValue(new Uint8Array(record.baseSnapshotCbor)); assertPosterSnapshot(snapshot);
  const decoded = decodeRecovery(new Uint8Array(record.payload));
  if (snapshot.schemaVersion !== 4 || decoded.content.scene.schemaVersion !== 4 || 'kind' in decoded.content.source || decoded.content.source.identity?.documentId !== record.base.documentId || decoded.content.source.identity?.documentType !== record.base.documentType || decoded.content.source.baseVersionIdx !== record.base.versionIdx || !sameScene(decoded.content.source.savedScene, toDraftScene(snapshot))) throw new Error('恢复源的正式基版与 Host 证明不一致。');
  return decoded;
}
