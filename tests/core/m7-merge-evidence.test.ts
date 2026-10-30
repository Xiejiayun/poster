import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { clonePoster, initialPosterScene, type PosterDraftSceneV4 } from '@unidocs/doctype-poster';
import { planV4Merge, resolveV4Merge } from '../../packages/doctype-poster/src/merge-v4.ts';
import type { MergeChoice } from '../../packages/doctype-poster/src/merge-v4-types.ts';
import type { MergeEnvelope } from '../../packages/view-poster/src/merge-codec.ts';
import { assertM7MergeInventory, assertM7ReopenedReview, M7_MERGE_STAGES, verifyM7MergeEvidence, type M7MergeBinding } from '../../scripts/m7-merge-evidence.ts';
import { MERGE_RESOURCES } from '../../scripts/verification-lifecycle.ts';

function reviewFixture(epoch: string): MergeEnvelope {
  const base = initialPosterScene(4) as PosterDraftSceneV4, local = clonePoster(base), remote = clonePoster(base);
  local.pages['page-1'].name = 'Local fixture choice'; remote.pages['page-1'].name = 'Remote fixture choice';
  const sourceRef = { recordId: 'explicit-source-fixture', revision: 1, digest: `sha256:${'a'.repeat(64)}` as const };
  const identity = { documentId: 'explicit-review-fixture', documentType: 'unidocs.poster/v4', documentContractIdx: 0,
    versionIdx: 1, snapshotDigest: `sha256:${'b'.repeat(64)}` as const, snapshotByteLength: 1 };
  const plan = planV4Merge({ basis: { documentId: identity.documentId, documentType: identity.documentType, contractId: '0',
    sourceRecoveryId: sourceRef.recordId, sourceRecoveryDigest: sourceRef.digest, baseVersionIdx: 1, remoteVersionIdx: 2, localRevision: 0, connectionEpoch: epoch },
    base: { scene: base, bytes: {} }, local: { scene: local, bytes: {} }, remote: { scene: remote, bytes: {} } });
  const choices: Record<string, MergeChoice> = Object.fromEntries(plan.conflicts.map(conflict => [conflict.id, 'local']));
  const resolution = resolveV4Merge(plan, { planDigest: plan.planDigest, basisDigest: plan.basisDigest, revision: 2, choices }, { basisDigest: plan.basisDigest, choiceRevision: 2 });
  if (resolution.status !== 'candidate') throw new Error('Explicit review fixture must produce a candidate');
  return { version: 1, sourceRef, base: identity, remote: { ...identity, versionIdx: 2 }, algorithmVersion: plan.algorithmVersion, policyVersion: plan.policyVersion,
    planDigest: plan.planDigest, basisDigest: plan.basisDigest, generation: `${epoch}:1`, choiceRevision: 2, choices, scenes: clonePoster(plan.sources), conflicts: plan.conflicts,
    candidate: { scene: clonePoster(resolution.scene), resourceBindings: clonePoster(resolution.resourceBindings), digest: resolution.candidateDigest }, confirmation: null, reconciliation: null };
}

/** Explicit report-validation fixture, never browser acceptance evidence. */
function fixture() {
  const checks: Record<string, any>[] = [
    { formalBase: 1, isolatedProfiles: 2, opaqueOrigin: true, actualSBlob: true, documentId: 'validation-fixture', photoSha256: 'a'.repeat(64) },
    { base: 1, current: 2, noLocalBaseReset: true },
    { choicesSurviveReopen: true, localChoice: 'm6-left', remoteChoice: 'm6-right', automaticIndependentSizeAndTransform: true, agentRequests: 0 },
    { formalVersion: 3, undoOnlyRemote: true, sourceStillRetained: true, exactPhotoAfterReopen: true },
    { responseLoss: { lost: 1, actualSuccess: true }, attemptedBase: 4, actualFormalVersion: 5, formalCommitsFromFault: 1, agentRequests: 0,
      exactSceneAndPhotoAfterReopen: true, preservedUnknown: true, explicitReconciliation: true, noDuplicateVersion: true },
    { adoptedVersion: 6, currentVersion: 7, rejectedStaleConfirmation: true, noExtraCommit: true, staleIntentGuarded: true, sourceRetained: true, reviewRetained: true },
  ].map((row, i) => ({ name: M7_MERGE_STAGES[i], ...row }));
  const evidence = { status: 'passed', input: 'keyboard', setupFixture: 'explicit-native-file-through-ui-filechooser', caseNames: [...M7_MERGE_STAGES], checks, diagnostics: [],
    failures: [], unexpected: [], lifecycle: { outcome: 'complete', businessFinishedAt: '2026-10-29T00:01:00.000Z', finalizedAt: '2026-10-29T00:02:00.000Z',
      diagnostics: { pageErrors: [] as string[], unexpectedConsole: [] as string[] }, cleanup: MERGE_RESOURCES.map(resource => ({ resource, acquired: true, attempted: true, status: 'closed' })) },
    artifacts: { 'placeholder.zip': { bytes: 1, sha256: createHash('sha256').update('x').digest('hex') } } };
  const report = Buffer.from(JSON.stringify(evidence));
  const binding: M7MergeBinding = { input: 'keyboard', completed: [...M7_MERGE_STAGES], evidence: { path: 'm7-merge/evidence.json', bytes: report.length, sha256: createHash('sha256').update(report).digest('hex') } };
  return { evidence, report, binding };
}
describe('M7 merge continuation evidence', () => {
  it('accepts stable restored decisions and content with a newly derived connection plan', () => {
    expect(() => assertM7ReopenedReview(reviewFixture('before'), reviewFixture('reopened'))).not.toThrow();
  });
  it.each<[string, (after: MergeEnvelope, before: MergeEnvelope) => void]>([
    ['lost choices', after => { after.choices = {}; }],
    ['changed choice revision', after => { after.choiceRevision++; }],
    ['changed source identity', after => { after.sourceRef = { ...after.sourceRef, recordId: 'another-source' }; }],
    ['changed remote identity', after => { after.remote = { ...after.remote, versionIdx: after.remote.versionIdx + 1 }; }],
    ['changed saved local content', after => { after.scenes.local.pages['page-1'].name = 'lost'; }],
    ['changed candidate scene', after => { after.candidate!.scene.pages['page-1'].name = 'lost'; }],
    ['changed resource binding', after => { after.candidate!.resourceBindings = [{ outputId: 'wrong', source: { side: 'local', kind: 'image', id: 'wrong' }, digest: 'c'.repeat(64), byteLength: 1 }]; }],
    ['stale plan digest', (after, before) => { after.planDigest = before.planDigest; }],
    ['stale basis digest', (after, before) => { after.basisDigest = before.basisDigest; }],
    ['stale generation', (after, before) => { after.generation = before.generation; }],
    ['stale candidate digest', (after, before) => { after.candidate!.digest = before.candidate!.digest; }],
    ['restored confirmation', after => { after.confirmation = { planDigest: after.planDigest, basisDigest: after.basisDigest, choiceRevision: after.choiceRevision, candidateDigest: after.candidate!.digest, generation: after.generation }; }],
  ])('rejects reopened review with %s', (_description, mutate) => {
    const before = reviewFixture('before'), after = reviewFixture('reopened'); mutate(after, before);
    expect(() => assertM7ReopenedReview(before, after)).toThrow();
  });
  it('requires all six named continuation cases independently of the original 159 stages', () => {
    const { evidence, binding } = fixture(); expect(() => assertM7MergeInventory(evidence, binding, 'keyboard')).not.toThrow();
    evidence.checks.pop(); expect(() => assertM7MergeInventory(evidence, binding, 'keyboard')).toThrow();
  });
  it('rejects passed merge evidence with a final error or a missing independent context cleanup', () => {
    const late = fixture(); late.evidence.lifecycle.diagnostics.pageErrors.push('late error');
    expect(() => assertM7MergeInventory(late.evidence, late.binding, 'keyboard')).toThrow();
    const missing = fixture(); missing.evidence.lifecycle.cleanup.pop();
    expect(() => assertM7MergeInventory(missing.evidence, missing.binding, 'keyboard')).toThrow();
    const failed = fixture(); failed.evidence.lifecycle.cleanup[0].status = 'failed';
    expect(() => assertM7MergeInventory(failed.evidence, failed.binding, 'keyboard')).toThrow();
  });
  it.each([
    ['lost two-field choices', 2, 'choicesSurviveReopen', false],
    ['Agent request during review', 2, 'agentRequests', 1],
    ['incorrect merged version', 3, 'formalVersion', 4],
    ['duplicate unknown-result commit', 4, 'formalCommitsFromFault', 2],
    ['unacknowledged reconciliation', 4, 'explicitReconciliation', false],
    ['lost unknown evidence', 4, 'preservedUnknown', false],
    ['stale confirmation accepted', 5, 'rejectedStaleConfirmation', false],
    ['stale intent reused', 5, 'staleIntentGuarded', false],
    ['lost source recovery', 5, 'sourceRetained', false],
    ['lost merge review', 5, 'reviewRetained', false],
  ])('rejects %s', (_description, index, key, value) => {
    const { evidence, binding } = fixture(); evidence.checks[index as number][key as string] = value;
    expect(() => assertM7MergeInventory(evidence, binding, 'keyboard')).toThrow();
  });
  it('does not relabel one input mechanism or native setup fixture as another', () => {
    const { evidence, binding } = fixture(); expect(() => assertM7MergeInventory(evidence, binding, 'touch')).toThrow();
    evidence.setupFixture = 'template'; expect(() => assertM7MergeInventory(evidence, binding, 'keyboard')).toThrow();
  });
  it('rejects changed evidence before parsing or trusting any passed flags', async () => {
    const { report, binding } = fixture(); binding.evidence.sha256 = 'f'.repeat(64);
    await expect(verifyM7MergeEvidence(binding, 'keyboard', async () => report)).rejects.toThrow();
  });
  it('rejects jointly omitted native/recovery artifacts despite complete passed metadata', async () => {
    const { report, binding } = fixture(), paths: string[] = [];
    await expect(verifyM7MergeEvidence(binding, 'keyboard', async path => {
      paths.push(path); return path === 'm7-merge/evidence.json' ? report : Buffer.from('x');
    })).rejects.toThrow('Missing M7 merge artifact: explicit-merge-fixture.poster');
    expect(paths).toEqual(['m7-merge/evidence.json', 'm7-merge/placeholder.zip']);
  });
});
