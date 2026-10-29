import type { PosterDraftSceneV4, PosterElementV4 } from './model-v4.js';
import { collectResourceReferences } from './resources.js';
import { equal } from './merge-v4-common.js';
import { ownerIndex } from './merge-v4-structure.js';
import type { MergeIssue, MergeResourceBinding, ResourceCandidate } from './merge-v4-types.js';

/** Enforce the same protected deltas as operations-v4, relative to latest R. */
export function lockedDeltaIssues(remote: PosterDraftSceneV4, candidate: PosterDraftSceneV4,
  facts: readonly ResourceCandidate[], bindings: readonly MergeResourceBinding[]): MergeIssue[] {
  const issues: MergeIssue[] = [], reported = new Set<string>();
  const before = ownerIndex(remote), after = ownerIndex(candidate);
  const protectedIds = new Set<string>(), ancestors = new Set<string>();
  const issue = (target: string, message: string) => {
    if (!reported.has(target)) { reported.add(target); issues.push({ code: 'lock-policy', target, message }); }
  };
  for (const [id, element] of Object.entries(remote.elements)) {
    let parent: string | undefined = id, locked = false;
    while (parent && remote.elements[parent]) {
      if (remote.elements[parent]!.locked) locked = true;
      parent = before.get(parent);
    }
    if (locked) protectedIds.add(id);
    if (element.locked) {
      parent = before.get(id);
      while (parent && remote.elements[parent]) { ancestors.add(parent); parent = before.get(parent); }
      if (parent && !candidate.pages[parent]) issue(`pages.${parent}`, '不能删除含远端锁定元素的页面');
    }
  }
  const sameResource = (kind: 'image' | 'font', id: string): boolean => {
    const source = facts.find(fact => fact.source.side === 'remote' && fact.source.kind === kind && fact.source.id === id);
    const binding = bindings.find(row => row.outputId === id);
    const metadata = kind === 'image' ? candidate.assets[id] : candidate.fontSources[id];
    return !!source && !!binding && source.digest === binding.digest && equal(source.metadata, metadata);
  };
  for (const id of protectedIds) {
    if (!equal(remote.elements[id], candidate.elements[id]) || before.get(id) !== after.get(id)) {
      issue(`elements.${id}`, '不能修改、删除、解锁或移动远端锁定元素'); continue;
    }
    const refs = collectResourceReferences(remote, [id]);
    if (refs.imageIds.some(asset => !sameResource('image', asset))
      || refs.fontSourceIds.some(source => !sameResource('font', source))
      || refs.fontIds.some(font => !equal(remote.fonts[font], candidate.fonts[font]))) {
      issue(`elements.${id}`, '不能改变远端锁定元素所引用的真实图片或字体');
    }
  }
  const ancestorFields = (element: PosterElementV4 | undefined) => element
    ? Object.fromEntries(Object.entries(element).filter(([field]) => field !== 'childIds' && field !== 'locked')) : undefined;
  for (const id of ancestors) {
    if (!equal(ancestorFields(remote.elements[id]), ancestorFields(candidate.elements[id])) || before.get(id) !== after.get(id)) {
      issue(`elements.${id}`, '不能通过修改、删除或移动祖先组合绕过远端后代锁');
    }
  }
  for (const [id, parent] of [...Object.entries(remote.pages), ...Object.entries(remote.elements)]) {
    if (!('childIds' in parent)) continue;
    if (!protectedIds.has(id) && !parent.childIds.some(child => remote.elements[child]!.locked)) continue;
    const next = candidate.pages[id] ?? candidate.elements[id];
    if (!next || !('childIds' in next)) continue;
    const shared = new Set(parent.childIds.filter(child => after.get(child) === id));
    if (!equal(parent.childIds.filter(child => shared.has(child)), next.childIds.filter(child => shared.has(child)))) {
      issue(`${remote.pages[id] ? 'pages' : 'elements'}.${id}.childIds`, '直接子项含远端锁定元素，不能重排其现有兄弟顺序');
    }
  }
  return issues;
}
