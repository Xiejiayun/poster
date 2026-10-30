import { POSTER_LIMITS_V4, type PosterDraftSceneV4 } from './model-v4.js';
import { assertPosterSceneV4 } from './validation-v4.js';
import { assertPosterSnapshotFitsHost } from './snapshot-budget.js';
import { freezeOwned } from './text-layout/identity.js';
import { Decisions, equal, hash, ownJson, SIDES, sortedUnion, triple, value } from './merge-v4-common.js';
import { captureResources, mergeResources, retentionFor, restoreReferencedResources } from './merge-v4-resources.js';
import { mergeStructure } from './merge-v4-structure.js';
import { lockedDeltaIssues } from './merge-v4-locks.js';
import type { MergeBasis, MergeChange, MergeChoiceSet, MergeCurrent, MergeIssue, MergeSide, ResourceCandidate, V4MergeInput, V4MergePlan, V4MergeResolution } from './merge-v4-types.js';
export type * from './merge-v4-types.js';

export const MERGE_ALGORITHM_VERSION = 'poster.v4-three-way/1';
export const MERGE_POLICY_VERSION = 'poster.v4-merge-policy/1';
const provenance = new WeakSet<V4MergePlan>();
const digestPattern = /^[0-9a-f]{64}$/;
function dataProperty<T>(object: unknown, key: string): T {
  if (!object || typeof object !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(object))) throw new TypeError('合并输入必须是普通对象');
  const property = Object.getOwnPropertyDescriptor(object, key);
  if (!property || !('value' in property)) throw new TypeError(`合并输入缺少数据字段：${key}`);
  return property.value as T;
}
function basisCopy(input: MergeBasis): MergeBasis {
  const basis = ownJson(input);
  if (!basis || typeof basis !== 'object' || Array.isArray(basis)) throw new TypeError('合并 basis 无效');
  const strings = ['documentId', 'documentType', 'contractId', 'sourceRecoveryId', 'sourceRecoveryDigest', 'connectionEpoch'] as const;
  const numbers = ['baseVersionIdx', 'remoteVersionIdx', 'localRevision'] as const;
  if (Object.keys(basis).sort().join(',') !== [...strings, ...numbers].sort().join(',')) throw new TypeError('合并 basis 字段无效');
  for (const field of strings) if (typeof basis[field] !== 'string' || !basis[field].trim() || basis[field].length > 4096) throw new TypeError(`合并 basis.${field} 无效`);
  if (!/^sha256:[0-9a-f]{64}$/.test(basis.sourceRecoveryDigest)) throw new TypeError('合并 source recovery 摘要无效');
  for (const field of numbers) if (!Number.isSafeInteger(basis[field]) || basis[field] < 0) throw new TypeError(`合并 basis.${field} 无效`);
  return basis;
}
function calculate(sources: Record<MergeSide, PosterDraftSceneV4>, facts: readonly ResourceCandidate[], decisions: Decisions) {
  const resources = mergeResources(sources, facts, decisions);
  const structure = mergeStructure(resources.sources, decisions, sources);
  const scene: PosterDraftSceneV4 = { schemaVersion: 4, colorSpace: 'srgb',
    pageSize: decisions.merge('pageSize', ['width', 'height'], triple(side => sources[side].pageSize)),
    ...structure, assets: resources.assets, fonts: resources.fonts, fontSources: resources.fontSources };
  restoreReferencedResources(scene, resources, facts);
  return { scene, resources };
}
/** Input errors throw TypeError; valid-but-over-budget unions remain blocked plans. */
export function planV4Merge(input: V4MergeInput): V4MergePlan {
  const basis = basisCopy(dataProperty<MergeBasis>(input, 'basis'));
  const captured: V4MergeInput = { basis, ...triple(side => {
    const source = dataProperty<V4MergeInput[MergeSide]>(input, side);
    return { scene: dataProperty<PosterDraftSceneV4>(source, 'scene'), bytes: dataProperty<V4MergeInput[MergeSide]['bytes']>(source, 'bytes') };
  }) };
  const sources = triple(side => {
    try { const scene = ownJson(captured[side].scene); assertPosterSceneV4(scene); assertPosterSnapshotFitsHost(scene); return scene; }
    catch (error) { throw new TypeError(`${side}: ${error instanceof Error ? error.message : '合并输入无效'}`); }
  });
  const resourceCandidates = captureResources(sources, captured), retention = retentionFor(resourceCandidates), issues: MergeIssue[] = [];
  if (retention.totalBytes > POSTER_LIMITS_V4.totalResourceBytes) issues.push({ code: 'capacity', target: 'retention.totalBytes', message: '三方全部候选资源保留超过 6 MiB，不能丢弃落选资源以完成合并' });
  const decisions = new Decisions({}), result = calculate(sources, resourceCandidates, decisions);
  const basisDigest = hash({ basis, sources, resourceCandidates });
  const descriptor = { format: 'poster.merge-plan/1' as const, algorithmVersion: MERGE_ALGORITHM_VERSION, policyVersion: MERGE_POLICY_VERSION,
    basisDigest, basis, sources, conflicts: decisions.conflicts, issues, resourceCandidates, remaps: result.resources.remaps, retention };
  const plan: V4MergePlan = freezeOwned({ ...descriptor, planDigest: hash(descriptor) });
  provenance.add(plan); return plan;
}
function changes(before: PosterDraftSceneV4, after: PosterDraftSceneV4): MergeChange[] {
  const delta: MergeChange[] = [];
  const add = (target: string, a: unknown, b: unknown) => { if (!equal(a, b)) delta.push({ target, before: value(a), after: value(b) }); };
  add('pageSize', before.pageSize, after.pageSize); add('pageOrder', before.pageOrder, after.pageOrder);
  for (const collection of ['pages', 'elements', 'assets', 'fonts', 'fontSources'] as const) {
    for (const id of sortedUnion(Object.keys(before[collection]), Object.keys(after[collection]))) add(`${collection}.${id}`, before[collection][id], after[collection][id]);
  }
  return delta;
}
function capacityIssue(scene: PosterDraftSceneV4): MergeIssue | undefined {
  const counts: [string, number, number][] = [
    ['pageOrder', scene.pageOrder.length, POSTER_LIMITS_V4.pages], ['elements', Object.keys(scene.elements).length, POSTER_LIMITS_V4.elements],
    ['assets', Object.keys(scene.assets).length, POSTER_LIMITS_V4.assets], ['fontSources', Object.keys(scene.fontSources).length, POSTER_LIMITS_V4.fontSources],
    ['fonts', Object.keys(scene.fonts).length, POSTER_LIMITS_V4.fonts],
    ['textRuns', Object.values(scene.elements).reduce((sum, element) => sum + (element.type === 'text' ? element.runs.length : 0), 0), POSTER_LIMITS_V4.totalTextRuns],
  ];
  const over = counts.find(([, count, limit]) => count > limit);
  return over ? { code: 'capacity', target: over[0], message: `合并候选数量超限：${over[1]} / ${over[2]}` } : undefined;
}
const blocked = (code: MergeIssue['code'], target: string, message: string): V4MergeResolution => freezeOwned({ status: 'blocked', issues: [{ code, target, message }] });
export function resolveV4Merge(plan: V4MergePlan, choiceSet: MergeChoiceSet, current: MergeCurrent): V4MergeResolution {
  if (!plan || !provenance.has(plan)) return blocked('stale-basis', 'plan', '计划必须来自当前内核；磁盘数据须重新计算');
  let choices: MergeChoiceSet, now: MergeCurrent;
  try { choices = ownJson(choiceSet); now = ownJson(current); }
  catch { return blocked('invalid-choice', 'choices', '选择必须是有界普通 JSON'); }
  if (!choices || !now || choices.planDigest !== plan.planDigest || choices.basisDigest !== plan.basisDigest || now.basisDigest !== plan.basisDigest
    || !Number.isSafeInteger(choices.revision) || choices.revision < 0 || !Number.isSafeInteger(now.choiceRevision) || choices.revision !== now.choiceRevision) {
    return blocked('stale-basis', 'choices', '计划、basis 或选择修订已过期');
  }
  if (Object.keys(choices).sort().join(',') !== 'basisDigest,choices,planDigest,revision'
    || Object.keys(now).sort().join(',') !== 'basisDigest,choiceRevision'
    || !choices.choices || typeof choices.choices !== 'object' || Array.isArray(choices.choices)
    || Object.entries(choices.choices).some(([id, choice]) => !/^m6-[0-9a-f]{64}$/.test(id) || ![...SIDES, 'keep-both'].includes(choice))
    || !digestPattern.test(choices.planDigest)) return blocked('invalid-choice', 'choices', '选择字段或值无效');
  const decisions = new Decisions(choices.choices), result = calculate(plan.sources, plan.resourceCandidates, decisions);
  const issues = [...plan.issues, ...decisions.issues];
  for (const id of Object.keys(choices.choices)) if (!decisions.used.has(id)) issues.push({ code: 'invalid-choice', target: id, message: '未知或已不适用的冲突选择' });
  if (issues.length) return freezeOwned({ status: 'blocked', issues });
  if (decisions.unresolved.length) return freezeOwned({ status: 'unresolved', conflicts: decisions.unresolved, reviewConflicts: decisions.conflicts });
  const capacity = capacityIssue(result.scene); if (capacity) return freezeOwned({ status: 'blocked', issues: [capacity] });
  // No repair, pruning, coordinate clamping or synthetic resources are allowed.
  try { assertPosterSceneV4(result.scene); assertPosterSnapshotFitsHost(result.scene); }
  catch (error) {
    const message = error instanceof Error ? error.message : '合并候选校验失败';
    return blocked(/预算|超限|超过|最多|数量/.test(message) ? 'capacity' : 'structure', 'candidate', message);
  }
  const lockIssues = lockedDeltaIssues(plan.sources.remote, result.scene, plan.resourceCandidates, result.resources.bindings);
  if (lockIssues.length) return freezeOwned({ status: 'blocked', issues: lockIssues });
  const scene = ownJson(result.scene), resourceBindings = ownJson(result.resources.bindings), remaps = ownJson(result.resources.remaps);
  return freezeOwned({ status: 'candidate', scene, reviewConflicts: decisions.conflicts, resourceBindings, remaps, deltaFromRemote: changes(plan.sources.remote, scene),
    candidateDigest: hash({ planDigest: plan.planDigest, basisDigest: plan.basisDigest, choiceRevision: choices.revision, scene, resourceBindings }),
    requiredChecks: ['resource-bytes', 'image-decode', 'font-admission', 'retained-envelope-budget', 'persistence-readback', 'live-host-basis', 'formal-snapshot-budget'] });
}
