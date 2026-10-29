import { expect } from 'vitest';
import { initialPosterSnapshotV4, type PosterDraftSceneV4, type PosterElementV4, type ShapeElementV4 } from '../../packages/doctype-poster/src/model-v4.js';
import { planV4Merge, resolveV4Merge, type MergeChoice, type MergeBasis, type V4MergeInput, type V4MergePlan, type V4MergeResolution } from '../../packages/doctype-poster/src/merge-v4.js';
import { assertPosterSceneV4 } from '../../packages/doctype-poster/src/validation-v4.js';
export const basis: MergeBasis = { documentId: 'document', documentType: 'poster', contractId: 'poster/4', sourceRecoveryId: 'source', sourceRecoveryDigest: `sha256:${'a'.repeat(64)}`, baseVersionIdx: 1, remoteVersionIdx: 2, localRevision: 3, connectionEpoch: 'connection-1' };
export const copy = <T>(value: T): T => structuredClone(value);
export function shape(name = 'shape'): ShapeElementV4 {
  return { type: 'shape', name, transform: [1, 0, 0, 1, 0, 0], width: 100, height: 100, opacity: 1, locked: false, hidden: false, blendMode: 'normal', kind: 'rect', fill: '#112233', stroke: '#000000', strokeWidth: 0, cornerRadius: 0 };
}
export function scene(ids: string[] = ['a']): PosterDraftSceneV4 {
  const result = initialPosterSnapshotV4() as PosterDraftSceneV4;
  result.elements = Object.fromEntries(ids.map(id => [id, shape(id)])); result.pages['page-1']!.childIds = ids; return result;
}
export function input(base = scene()): V4MergeInput {
  return { basis: copy(basis), base: { scene: copy(base), bytes: {} }, local: { scene: copy(base), bytes: {} }, remote: { scene: copy(base), bytes: {} } };
}
export function resolve(plan: V4MergePlan, choices: Record<string, MergeChoice> = {}, revision = 0): V4MergeResolution {
  return resolveV4Merge(plan, { planDigest: plan.planDigest, basisDigest: plan.basisDigest, revision, choices }, { basisDigest: plan.basisDigest, choiceRevision: revision });
}
export function chosen(plan: V4MergePlan, side: MergeChoice): Record<string, MergeChoice> {
  return Object.fromEntries(plan.conflicts.map(conflict => [conflict.id, conflict.allowedChoices.includes(side) ? side : 'remote']));
}
export function candidate(result: V4MergeResolution): Extract<V4MergeResolution, { status: 'candidate' }> {
  expect(result).toHaveProperty('status', 'candidate'); if (result.status !== 'candidate') throw new Error(JSON.stringify(result));
  assertPosterSceneV4(result.scene); return result;
}
export function merged(data: V4MergeInput) { return candidate(resolve(planV4Merge(data))); }
export function addPage(data: PosterDraftSceneV4, id: string): void {
  data.pages[id] = { name: id, background: '#ffffff', size: { width: 640, height: 480 }, childIds: [] }; data.pageOrder.push(id);
}
export function add(data: PosterDraftSceneV4, id: string, parent = 'page-1', element: PosterElementV4 = shape(id), index?: number): void {
  data.elements[id] = element;
  const row = data.pages[parent] ?? data.elements[parent]; if (!row || !('childIds' in row)) throw new Error('test parent');
  row.childIds.splice(index ?? row.childIds.length, 0, id);
}
export function group(data: PosterDraftSceneV4, id: string, children: string[], parent = 'page-1'): void {
  const owner = data.pages[parent] ?? data.elements[parent]; if (!owner || !('childIds' in owner)) throw new Error('test parent');
  owner.childIds = owner.childIds.filter(child => !children.includes(child));
  const { kind: _kind, fill: _fill, stroke: _stroke, strokeWidth: _strokeWidth, cornerRadius: _cornerRadius, ...base } = shape(id);
  add(data, id, parent, { ...base, type: 'group', blendMode: 'normal', shadow: null, childIds: children });
}
export function move(data: PosterDraftSceneV4, id: string, parent: string): void {
  for (const owner of [...Object.values(data.pages), ...Object.values(data.elements)]) if ('childIds' in owner) owner.childIds = owner.childIds.filter(child => child !== id);
  const target = data.pages[parent] ?? data.elements[parent]; if (!target || !('childIds' in target)) throw new Error('test parent'); target.childIds.push(id);
}
export function remove(data: PosterDraftSceneV4, id: string): void {
  const entity = data.pages[id] ?? data.elements[id]; if (entity && 'childIds' in entity) [...entity.childIds].forEach(child => remove(data, child));
  for (const owner of [...Object.values(data.pages), ...Object.values(data.elements)]) if ('childIds' in owner) owner.childIds = owner.childIds.filter(child => child !== id);
  delete data.elements[id]; delete data.pages[id]; data.pageOrder = data.pageOrder.filter(page => page !== id);
}
