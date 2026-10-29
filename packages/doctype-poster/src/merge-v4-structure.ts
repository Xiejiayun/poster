import type { PosterDraftSceneV4, PosterElementV4, PosterPageV4 } from './model-v4.js';
import { Decisions, equal, SIDES, sortedUnion, triple, value, type Row } from './merge-v4-common.js';
import type { MergeConflictKind, MergeSide } from './merge-v4-types.js';

interface Entity { kind: 'page' | PosterElementV4['type']; data: Row; owner: string | null }
type Index = Map<string, Entity>;
export function ownerIndex(scene: PosterDraftSceneV4): Map<string, string> {
  const owners = new Map<string, string>();
  for (const [id, parent] of [...Object.entries(scene.pages), ...Object.entries(scene.elements)]) {
    if ('childIds' in parent) for (const child of parent.childIds) owners.set(child, id);
  }
  return owners;
}
function index(scene: PosterDraftSceneV4): Index {
  const owners = ownerIndex(scene);
  return new Map([...Object.entries(scene.pages).map(([id, data]): [string, Entity] => [id, { kind: 'page', data: data as unknown as Row, owner: null }]),
    ...Object.entries(scene.elements).map(([id, data]): [string, Entity] => [id, { kind: data.type, data: data as unknown as Row, owner: owners.get(id)! }])]);
}
function subtree(entries: Index, root: string): Set<string> {
  const result = new Set<string>();
  function visit(id: string): void {
    if (result.has(id) || !entries.has(id)) return;
    result.add(id);
    for (const child of (entries.get(id)!.data.childIds as string[] | undefined) ?? []) visit(child);
  }
  visit(root); return result;
}
function pick(row: Row, fields: readonly string[]): Row {
  return Object.fromEntries(fields.filter(field => Object.hasOwn(row, field)).map(field => [field, row[field]]));
}
const textContent = ['text', 'defaultStyle', 'runs'];
const imageFrame = ['assetId', 'fit', 'crop', 'width', 'height', 'slot'];
function geometricFields(kind: Entity['kind']): readonly string[] {
  if (kind === 'page') return [];
  return ['transform', 'width', 'height', ...(kind === 'text' ? [...textContent, 'paragraph', 'flow'] : kind === 'image' ? imageFrame : kind === 'path' ? ['geometry'] : [])];
}
function mergeFields(id: string, rows: Record<MergeSide, Entity>, decisions: Decisions, structuralSide?: MergeSide, originals?: Record<MergeSide, Entity | undefined>): Entity {
  const kind = rows.base.kind, target = `${kind === 'page' ? 'pages' : 'elements'}.${id}`;
  const groups: { fields: string[]; kind?: MergeConflictKind }[] = kind === 'page'
    ? ['name', 'background', 'size'].map(field => ({ fields: [field] }))
    : ['name', 'opacity', 'hidden', 'shadow', 'blendMode'].map(field => ({ fields: [field] }));
  if (kind !== 'page') {
    groups.push({ fields: ['transform'] });
    if (kind === 'image') groups.push({ fields: imageFrame, kind: 'dependent-field' }, ...['adjustments', 'mask'].map(field => ({ fields: [field] })));
    else {
      groups.push({ fields: ['width', 'height'] }, { fields: ['slot'] });
      if (kind === 'text') groups.push({ fields: textContent, kind: 'text-content' }, ...['paragraph', 'flow', 'outline', 'background'].map(field => ({ fields: [field] })));
      if (kind === 'path') groups.push(...['geometry', 'fill', 'stroke', 'strokeWidth', 'fillRule', 'lineCap', 'lineJoin', 'miterLimit'].map(field => ({ fields: [field] })));
      if (kind === 'shape') groups.push(...['kind', 'fill', 'stroke', 'strokeWidth', 'cornerRadius'].map(field => ({ fields: [field] })));
    }
  }
  const data: Row = kind === 'page' ? {} : { type: kind };
  const geometry = new Set(geometricFields(kind));
  // Text resizing can change both the frame and inline/arc metrics. Do not mix
  // those snapshots with an independent edit to the old metrics.
  const geometryRows = triple(side => pick(rows[side].data, [...geometry]));
  let geometrySide = structuralSide;
  if (!geometrySide && kind === 'text') {
    const changed = (side: MergeSide, fields: string[]) => !equal(pick(rows.base.data, fields), pick(rows[side].data, fields));
    const scaled = (side: MergeSide) => changed(side, ['width', 'height']);
    if ((scaled('local') && changed('remote', [...textContent, 'flow'])) || (scaled('remote') && changed('local', [...textContent, 'flow']))) {
      if (!equal(geometryRows.local, geometryRows.remote) && !equal(geometryRows.local, geometryRows.base) && !equal(geometryRows.remote, geometryRows.base)) {
        const choice = decisions.conflict('dependent-field', target, [...geometry], geometryRows);
        geometrySide = choice && choice !== 'keep-both' ? choice : 'remote';
      }
    }
  }
  for (const group of groups) {
    const candidates = triple(side => pick(rows[side].data, group.fields));
    const remapped = (kind === 'image' && group.fields.includes('assetId') || kind === 'text' && group.fields.includes('runs'))
      && originals && SIDES.some(side => originals[side] && !equal(pick(originals[side]!.data, group.fields), candidates[side]));
    let selected: Row;
    if (geometrySide && group.fields.some(field => geometry.has(field))) selected = candidates[geometrySide];
    else if (remapped && (!equal(candidates.local, candidates.remote) || !equal(candidates.base, candidates.remote))) {
      const choice = decisions.conflict(group.kind ?? 'dependent-field', target, group.fields, candidates);
      selected = candidates[choice && choice !== 'keep-both' ? choice : 'remote'];
    } else selected = decisions.merge(target, group.fields, candidates, group.kind);
    Object.assign(data, selected);
  }
  if (kind !== 'page') {
    // R's locks are authoritative. Adding a local lock requires a review choice;
    // an old unlocked snapshot cannot silently unlock R.
    const locks = triple(side => rows[side].data.locked);
    if (locks.remote === true) data.locked = true;
    else if (locks.local === true && locks.local !== locks.base) {
      const choice = decisions.conflict('lock-policy', target, ['locked'], locks, ['local', 'remote']);
      data.locked = locks[choice === 'local' ? 'local' : 'remote'];
    } else data.locked = locks.remote;
  }
  return { kind, data, owner: structuralSide ? rows[structuralSide].owner : decisions.merge(target, ['owner'], triple(side => rows[side].owner), 'owner') };
}

interface Component { ids: Set<string>; kinds: Set<MergeConflictKind> }
/** Structure conflicts own presence/type/owner/local geometry, not unrelated styles. */
export function mergeStructure(sources: Record<MergeSide, PosterDraftSceneV4>, decisions: Decisions, originalSources = sources): Pick<PosterDraftSceneV4, 'pageOrder' | 'pages' | 'elements'> {
  const indexes = triple(side => index(sources[side]));
  const originalIndexes = triple(side => index(originalSources[side]));
  const ids = sortedUnion(...SIDES.map(side => [...indexes[side].keys()]));
  const components: Component[] = [];
  function component(id: string, kind: MergeConflictKind, descendants = false): void {
    const members = new Set([id]);
    if (descendants) for (const side of SIDES) for (const child of subtree(indexes[side], id)) members.add(child);
    // A newly created or removed parent belongs to the same decision. Otherwise
    // choosing an old child owner could leave a phantom group or an orphan.
    for (const child of members) for (const side of SIDES) {
      const owner = indexes[side].get(child)?.owner;
      if (owner && SIDES.some(s => !indexes[s].has(owner) || !['group', 'page'].includes(indexes[s].get(owner)!.kind))) {
        members.add(owner);
        for (const s of SIDES) for (const descendant of subtree(indexes[s], owner)) members.add(descendant);
      }
    }
    const next: Component = { ids: members, kinds: new Set([kind]) };
    for (let i = components.length - 1; i >= 0; i--) if ([...components[i]!.ids].some(member => next.ids.has(member))) {
      for (const member of components[i]!.ids) next.ids.add(member);
      for (const reason of components[i]!.kinds) next.kinds.add(reason);
      components.splice(i, 1);
      // Earlier disjoint components can now overlap the enlarged component.
      i = components.length;
    }
    components.push(next);
  }
  function subtreeEqual(id: string, side: 'local' | 'remote'): boolean {
    const members = sortedUnion([...subtree(indexes.base, id)], [...subtree(indexes[side], id)]);
    return members.every(member => equal(indexes.base.get(member), indexes[side].get(member)));
  }
  for (const id of ids) {
    const b = indexes.base.get(id), l = indexes.local.get(id), r = indexes.remote.get(id);
    if (!b) { if (l && r && !equal(l, r)) component(id, 'add-id', true); continue; }
    if (!l || !r) {
      if (l && !subtreeEqual(id, 'local') || r && !subtreeEqual(id, 'remote')) component(id, 'delete-modify', true);
      continue;
    }
    if (l.kind !== b.kind || r.kind !== b.kind) {
      if (!equal(l, r) && !equal(l, b) && !equal(r, b)) component(id, 'type-change', true);
      continue;
    }
    const movedL = l.owner !== b.owner, movedR = r.owner !== b.owner;
    if (movedL && movedR && l.owner === r.owner && equal(pick(l.data, geometricFields(b.kind)), pick(r.data, geometricFields(b.kind)))) continue;
    if (movedL && movedR && l.owner !== r.owner) component(id, 'owner');
    else if (movedL || movedR) {
      const changed = movedL ? r : l;
      const groupChange = [b.owner, l.owner, r.owner].some(owner => owner && SIDES.some(side => !indexes[side].has(owner)));
      if (!equal(pick(b.data, geometricFields(b.kind)), pick(changed.data, geometricFields(b.kind)))
        || groupChange && !equal(b.data, changed.data)
        || b.kind === 'group' && !subtreeEqual(id, movedL ? 'remote' : 'local')) component(id, 'structure', b.kind === 'group');
    }
  }
  const selected = new Map<string, MergeSide>();
  for (const part of components.sort((a, b) => [...a.ids].sort()[0]! < [...b.ids].sort()[0]! ? -1 : 1)) {
    const members = [...part.ids].sort();
    const candidates = triple(side => Object.fromEntries(members.map(id => [id, value(indexes[side].get(id))])));
    const kind = part.kinds.size === 1 ? [...part.kinds][0]! : 'structure';
    const choice = decisions.conflict(kind, `structure.${members.join('|')}`, ['presence', 'type', 'owner', 'geometry'], candidates);
    for (const id of members) selected.set(id, choice && choice !== 'keep-both' ? choice : 'remote');
  }
  const entities = new Map<string, Entity>();
  for (const id of ids) {
    const rows = triple(side => indexes[side].get(id)), side = selected.get(id);
    let result: Entity | undefined;
    if (side) {
      result = rows[side];
      if (result && SIDES.every(s => rows[s]?.kind === result!.kind)) result = mergeFields(id, rows as Record<MergeSide, Entity>, decisions, side, triple(s => originalIndexes[s].get(id)));
    } else if (rows.base && rows.local && rows.remote && rows.base.kind === rows.local.kind && rows.base.kind === rows.remote.kind) {
      result = mergeFields(id, rows as Record<MergeSide, Entity>, decisions, undefined, triple(s => originalIndexes[s].get(id)));
    } else result = decisions.merge(`entities.${id}`, ['entity'], rows, rows.base ? 'delete-modify' : 'add-id');
    if (result) entities.set(id, { ...result, data: { ...result.data } });
  }
  const pages: Record<string, PosterPageV4> = {}, elements: Record<string, PosterElementV4> = {};
  for (const [id, entity] of entities) {
    if (entity.kind === 'page') pages[id] = entity.data as unknown as PosterPageV4;
    else elements[id] = entity.data as unknown as PosterElementV4;
  }
  for (const [id, entity] of entities) {
    if (entity.kind !== 'page' && entity.kind !== 'group') continue;
    const members = [...entities].filter(([, child]) => child.owner === id).map(([child]) => child);
    const lists = triple(side => (indexes[side].get(id)?.data.childIds as string[] | undefined) ?? []);
    const componentOrders = components.map(part => lists[selected.get([...part.ids][0]!)!].filter(child => part.ids.has(child)));
    entity.data.childIds = mergeOrder(`${entity.kind === 'page' ? 'pages' : 'elements'}.${id}.childIds`, members, lists, decisions, componentOrders);
  }
  const componentPageOrders = components.map(part => sources[selected.get([...part.ids][0]!)!].pageOrder.filter(id => part.ids.has(id)));
  return { pages, elements, pageOrder: mergeOrder('pageOrder', Object.keys(pages), triple(side => sources[side].pageOrder), decisions, componentPageOrders) };
}

/** A selected side fixes otherwise ambiguous stacking; other additions survive. */
function completeSelectedOrder(members: readonly string[], lists: Record<MergeSide, string[]>, side: MergeSide): string[] {
  const wanted = new Set(members), result = lists[side].filter(id => wanted.has(id));
  for (const other of [side, ...SIDES.filter(s => s !== side)]) {
    const list = lists[other].filter(id => wanted.has(id));
    for (let i = 0; i < list.length; i++) {
      const id = list[i]!; if (result.includes(id)) continue;
      const after = list.slice(i + 1).find(next => result.includes(next));
      const before = list.slice(0, i).reverse().find(previous => result.includes(previous));
      const at = after ? result.indexOf(after) : before ? result.indexOf(before) + 1 : result.length;
      result.splice(at, 0, id);
    }
  }
  for (const id of members) if (!result.includes(id)) result.push(id);
  return result;
}
function mergeOrder(target: string, members: readonly string[], original: Record<MergeSide, string[]>, decisions: Decisions, componentOrders: readonly string[][] = []): string[] {
  const wanted = new Set(members), lists = triple(side => original[side].filter(id => wanted.has(id)));
  const core = lists.base.filter(id => lists.local.includes(id) && lists.remote.includes(id)), coreSet = new Set(core);
  const orders = triple(side => lists[side].filter(id => coreSet.has(id)));
  let order: string[] | undefined;
  if (equal(orders.local, orders.remote)) order = orders.local;
  else if (equal(orders.local, orders.base)) order = orders.remote;
  else if (equal(orders.remote, orders.base)) order = orders.local;
  const edges = new Map(members.map(id => [id, new Set<string>()]));
  const add = (a: string | undefined, b: string | undefined) => { if (a && b && a !== b) edges.get(a)!.add(b); };
  if (order) {
    for (let i = 1; i < order.length; i++) add(order[i - 1], order[i]);
    for (const componentOrder of componentOrders) {
      const selected = componentOrder.filter(id => wanted.has(id));
      for (let i = 1; i < selected.length; i++) add(selected[i - 1], selected[i]);
    }
    for (const side of SIDES) {
      const list = lists[side];
      for (let i = 0; i < list.length; i++) if (!coreSet.has(list[i]!)) {
        // Base contributes only members missing from both live sides. Its old
        // anchor order must not defeat an explicit one-sided reorder.
        if (side === 'base' && (lists.local.includes(list[i]!) || lists.remote.includes(list[i]!))) continue;
        add(list[i - 1], list[i]); add(list[i], list[i + 1]);
      }
    }
    const incoming = new Map(members.map(id => [id, 0]));
    for (const neighbors of edges.values()) for (const id of neighbors) incoming.set(id, incoming.get(id)! + 1);
    const output: string[] = [], remaining = new Set(members);
    while (remaining.size) {
      const ready = [...remaining].filter(id => incoming.get(id) === 0);
      if (ready.length !== 1) break;
      const id = ready[0]!; output.push(id); remaining.delete(id);
      for (const next of edges.get(id)!) incoming.set(next, incoming.get(next)! - 1);
    }
    if (output.length === members.length) return output;
  }
  const choice = decisions.conflict('order', target, ['order'], lists);
  return completeSelectedOrder(members, lists, choice && choice !== 'keep-both' ? choice : 'remote');
}
