import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { importNativePoster } from '@unidocs/doctype-poster';
import { decodeDraft, decodeRecovery } from '../packages/view-poster/src/draft-codec.ts';
import { decodeMergeEnvelope, type MergeEnvelope } from '../packages/view-poster/src/merge-codec.ts';
import { m6MergeStages } from './m6-summary.ts';
import { assertLifecycleEvidence, MERGE_RESOURCES } from './verification-lifecycle.ts';

// Kept independently of the executable browser helper: changing that helper's
// inventory must not silently lower this matrix acceptance requirement.
export const M7_MERGE_STAGES = [...m6MergeStages,
  'M7 further remote update rejects an earlier merge confirmation and retains recovery evidence'] as const;
type Row = Record<string, any>;
type Identity = { bytes: number; sha256: string };
export interface M7MergeBinding { input: 'keyboard' | 'touch'; completed: string[]; evidence: Identity & { path: string } }
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

/** A reopened review preserves decisions and content, then derives a new plan
 * for its current connection. Persisted confirmation/capability data is stale. */
export function assertM7ReopenedReview(before: MergeEnvelope, after: MergeEnvelope): void {
  for (const key of ['choices', 'choiceRevision', 'algorithmVersion', 'policyVersion', 'base', 'remote', 'sourceRef', 'scenes'] as const) {
    assert.deepEqual(after[key], before[key], `Reopened merge changed ${key}`);
  }
  assert(before.candidate && after.candidate, 'Both reviews require a complete candidate');
  assert.deepEqual(after.candidate.scene, before.candidate.scene);
  assert.deepEqual(after.candidate.resourceBindings, before.candidate.resourceBindings);
  for (const key of ['planDigest', 'basisDigest', 'generation'] as const) assert.notEqual(after[key], before[key], `Reopened merge reused stale ${key}`);
  assert.notEqual(after.candidate.digest, before.candidate.digest, 'Reopened merge reused the prior connection candidate digest');
  assert.equal(before.confirmation, null); assert.equal(after.confirmation, null);
}

export function assertM7MergeInventory(evidence: Row, binding: M7MergeBinding, input: 'keyboard' | 'touch'): void {
  assert.equal(evidence.status, 'passed'); assert.equal(evidence.input, input); assert.equal(binding.input, input);
  assertLifecycleEvidence(evidence.lifecycle, MERGE_RESOURCES, 'M7 merge');
  assert.deepEqual(evidence.unexpected, []); assert.deepEqual(evidence.failures, []);
  assert.equal(evidence.setupFixture, 'explicit-native-file-through-ui-filechooser');
  assert.equal(binding.evidence.path, 'm7-merge/evidence.json');
  assert.deepEqual(evidence.caseNames, [...M7_MERGE_STAGES]); assert.deepEqual(binding.completed, [...M7_MERGE_STAGES]);
  assert.deepEqual(evidence.checks.map((row: Row) => row.name), [...M7_MERGE_STAGES]);
  assert(Array.isArray(evidence.diagnostics)); assert(evidence.diagnostics.every((row: Row) => row.attribution !== 'unexpected'));
  const [seed, source, choices, committed, unknown, stale] = evidence.checks as Row[];
  assert.equal(seed.formalBase, 1); assert.equal(seed.isolatedProfiles, 2); assert.equal(seed.opaqueOrigin, true); assert.equal(seed.actualSBlob, true);
  assert(typeof seed.documentId === 'string' && seed.documentId.length > 0 && /^[a-f0-9]{64}$/.test(seed.photoSha256));
  assert.equal(source.base, 1); assert.equal(source.current, 2); assert.equal(source.noLocalBaseReset, true);
  assert.equal(choices.choicesSurviveReopen, true); assert.equal(choices.localChoice, 'm6-left'); assert.equal(choices.remoteChoice, 'm6-right');
  assert.equal(choices.automaticIndependentSizeAndTransform, true); assert.equal(choices.agentRequests, 0);
  assert.equal(committed.formalVersion, 3);
  for (const key of ['undoOnlyRemote', 'sourceStillRetained', 'exactPhotoAfterReopen']) assert.equal(committed[key], true);
  assert.deepEqual(unknown.responseLoss, { lost: 1, actualSuccess: true });
  assert.equal(unknown.attemptedBase, 4); assert.equal(unknown.actualFormalVersion, 5); assert.equal(unknown.formalCommitsFromFault, 1); assert.equal(unknown.agentRequests, 0);
  for (const key of ['exactSceneAndPhotoAfterReopen', 'preservedUnknown', 'explicitReconciliation', 'noDuplicateVersion']) assert.equal(unknown[key], true);
  assert.equal(stale.adoptedVersion, 6); assert.equal(stale.currentVersion, 7);
  for (const key of ['rejectedStaleConfirmation', 'noExtraCommit', 'staleIntentGuarded', 'sourceRetained', 'reviewRetained']) assert.equal(stale[key], true);
  assert(evidence.artifacts && Object.keys(evidence.artifacts).length > 0, 'M7 merge artifacts must be bound');
}

/** Re-decode the downloaded source/review/native archives and read-only durable
 * drafts, so a boolean or a missing artifact cannot stand in for retained data. */
export async function verifyM7MergeEvidence(binding: M7MergeBinding, input: 'keyboard' | 'touch', readBound: (path: string) => Promise<Buffer>): Promise<void> {
  assert(binding && binding.evidence); const report = await readBound(binding.evidence.path);
  assert.equal(report.length, binding.evidence.bytes); assert.equal(hash(report), binding.evidence.sha256);
  const evidence: Row = JSON.parse(report.toString('utf8')); assertM7MergeInventory(evidence, binding, input);
  const [seed, sourceRow, choicesRow, , unknownRow, staleRow] = evidence.checks as Row[];
  const files = evidence.artifacts as Record<string, Identity>, loaded = new Map<string, Buffer>();
  const read = async (name: string) => {
    assert(typeof name === 'string' && /^[A-Za-z0-9._-]+$/.test(name) && name !== 'evidence.json', 'Invalid M7 merge file name');
    const identity = files[name]; assert(identity, `Missing M7 merge artifact: ${name}`);
    assert(Number.isSafeInteger(identity.bytes) && identity.bytes > 0 && /^[a-f0-9]{64}$/.test(identity.sha256));
    const bytes = loaded.get(name) ?? await readBound(`m7-merge/${name}`);
    assert.equal(bytes.length, identity.bytes); assert.equal(hash(bytes), identity.sha256); loaded.set(name, bytes); return bytes;
  };
  const suffix = async (ending: string) => {
    const names = Object.keys(files).filter(name => name.endsWith(ending)); assert.equal(names.length, 1, `Missing/duplicate M7 merge artifact ${ending}`); return read(names[0]);
  };
  for (const name of Object.keys(files)) await read(name);
  const fixture = await importNativePoster(await read('explicit-merge-fixture.poster'));
  const photo = Buffer.from(fixture.assets['m6-photo']); assert.equal(hash(photo), seed.photoSha256);
  const assertPhoto = (value: Uint8Array) => assert.deepEqual(Buffer.from(value), photo, 'Every merge continuation must retain the original photograph');
  const firstSourceBytes = await read(sourceRow.sourceFile), source = decodeRecovery(firstSourceBytes);
  assert.equal(`sha256:${hash(firstSourceBytes)}`, sourceRow.sourceDigest); assert.equal(firstSourceBytes.length, sourceRow.sourceByteLength);
  assert(!('kind' in source.content.source)); assert.equal(source.content.source.baseVersionIdx, 1); assert.equal(source.content.source.identity?.documentId, seed.documentId);
  assert.deepEqual(plain(source.content.source.savedScene), plain(fixture.scene)); assertPhoto(source.bytes['m6-photo']);
  assert.notEqual(choicesRow.beforeReopenReview, choicesRow.afterReopenReview, 'Reopened choices require a separate actual review download');
  const before = decodeMergeEnvelope(await read(choicesRow.beforeReopenReview)), after = decodeMergeEnvelope(await read(choicesRow.afterReopenReview));
  assertM7ReopenedReview(before.envelope, after.envelope);
  assert.equal(Object.keys(before.envelope.choices).length, 2); assert.deepEqual(Object.values(before.envelope.choices).sort(), ['local', 'remote']);
  assert.equal(before.envelope.base.versionIdx, 1); assert.equal(before.envelope.remote.versionIdx, 2); assert.equal(before.envelope.remote.documentId, seed.documentId);
  assert.equal(before.envelope.sourceRef.digest, sourceRow.sourceDigest); assert.equal(before.envelope.confirmation, null); assert.equal(after.envelope.confirmation, null);
  assert.deepEqual(plain(before.envelope.scenes.base), plain(fixture.scene)); assert.deepEqual(plain(before.envelope.scenes.local), plain(source.content.scene));
  for (const archive of [before, after]) for (const side of ['base', 'local', 'remote'] as const) assertPhoto(archive.bytes[side]['m6-photo']);
  const merged = before.envelope.candidate?.scene; assert(merged);
  assert.equal(merged.elements['m6-left'].name, 'local left chosen'); assert.equal(merged.elements['m6-right'].name, 'remote right chosen');
  assert.equal(merged.elements['m6-left'].width, 210); assert.equal(merged.elements['m6-left'].transform[4], 55);
  const undone = await importNativePoster(await suffix('-undo-is-remote.poster')), reopened = await importNativePoster(await suffix('-merged-reopened.poster'));
  assert.deepEqual(plain(undone.scene), plain(before.envelope.scenes.remote)); assert.deepEqual(plain(reopened.scene), plain(merged)); assertPhoto(undone.assets['m6-photo']); assertPhoto(reopened.assets['m6-photo']);
  const redo = decodeDraft(await read('redo-persisted-draft.zip'));
  assert.deepEqual(plain(redo.state.scene), plain(merged)); assert.deepEqual(plain(redo.state.savedScene), plain(merged)); assert.equal(redo.state.dirty, false);
  assert.deepEqual(plain(redo.state.undo), [plain(before.envelope.scenes.remote)]); assert.deepEqual(redo.state.redo, []); assertPhoto(redo.bytes['m6-photo']);
  const unknown = decodeMergeEnvelope(await read(unknownRow.unknownReview)); assert(unknown.envelope.confirmation && unknown.envelope.candidate);
  assert.equal(unknown.envelope.base.versionIdx, 3); assert.equal(unknown.envelope.remote.versionIdx, 4); assert.equal(unknown.envelope.remote.documentId, seed.documentId);
  const reconciled = decodeDraft(await read('reconciled-persisted-draft.zip'));
  assert.deepEqual(plain(reconciled.state.scene), plain(unknown.envelope.candidate.scene)); assert.deepEqual(plain(reconciled.state.savedScene), plain(unknown.envelope.candidate.scene));
  assert.equal(reconciled.state.dirty, false); assert.deepEqual(reconciled.state.undo, []); assert.deepEqual(reconciled.state.redo, []); assertPhoto(reconciled.bytes['m6-photo']);
  const formal = await importNativePoster(await suffix('-reconciled-formal-reopened.poster'));
  assert.deepEqual(plain(formal.scene), plain(reconciled.state.scene)); assertPhoto(formal.assets['m6-photo']);
  assert.notEqual(staleRow.sourceFile, sourceRow.sourceFile, 'The later conflict requires its own actual source recovery download');
  const staleSourceBytes = await read(staleRow.sourceFile), staleSource = decodeRecovery(staleSourceBytes), staleReview = decodeMergeEnvelope(await read(staleRow.reviewFile));
  assert(!('kind' in staleSource.content.source)); assert.equal(staleSource.content.source.baseVersionIdx, 5);
  assert.deepEqual(plain(staleSource.content.source.savedScene), plain(formal.scene)); assertPhoto(staleSource.bytes['m6-photo']);
  assert.equal(staleReview.envelope.base.versionIdx, 5); assert.equal(staleReview.envelope.remote.versionIdx, 6); assert.equal(staleReview.envelope.remote.documentId, seed.documentId);
  assert.equal(staleReview.envelope.confirmation, null); assert.equal(staleReview.envelope.sourceRef.digest, `sha256:${hash(staleSourceBytes)}`);
  assert.deepEqual(plain(staleReview.envelope.scenes.local), plain(staleSource.content.scene));
  for (const archive of [unknown, staleReview]) for (const side of ['base', 'local', 'remote'] as const) assertPhoto(archive.bytes[side]['m6-photo']);
}
