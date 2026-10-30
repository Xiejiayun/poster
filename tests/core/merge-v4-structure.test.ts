import { describe, expect, it } from 'vitest';
import { planV4Merge } from '../../packages/doctype-poster/src/merge-v4.js';
import { richScene } from './v4-test-support.js';
import { add, addPage, candidate, chosen, copy, group, input, merged, move, remove, resolve, scene, shape } from './merge-v4-test-support.js';

describe('v4 merge structure and remote locks', () => {
  it('merges one-sided and common deletion without reviving the element', () => {
    const data = input(); remove(data.local.scene, 'a'); expect(merged(data).scene.elements).toEqual({});
    remove(data.remote.scene, 'a'); expect(merged(data).scene.pages['page-1']!.childIds).toEqual([]);
  });
  it('reviews deletion versus leaf modification with all three choices', () => {
    const data = input(); remove(data.local.scene, 'a'); data.remote.scene.elements.a!.opacity = 0.4;
    const plan = planV4Merge(data); expect(plan.conflicts.map(row => row.kind)).toEqual(['delete-modify']);
    expect(candidate(resolve(plan, chosen(plan, 'local'))).scene.elements).toEqual({});
    expect(candidate(resolve(plan, chosen(plan, 'remote'))).scene.elements.a!.opacity).toBe(0.4);
    expect(candidate(resolve(plan, chosen(plan, 'base'))).scene.elements.a!.opacity).toBe(1);
  });
  it('returns fresh review descriptions when structural choices reveal a different order conflict', () => {
    const data = input(scene(['a', 'b', 'c', 'd']));
    remove(data.local.scene, 'd'); data.local.scene.pages['page-1']!.childIds = ['b', 'a', 'c'];
    data.remote.scene.elements.d!.opacity = 0.5; data.remote.scene.pages['page-1']!.childIds = ['a', 'c', 'b', 'd'];
    const plan = planV4Merge(data), structure = plan.conflicts.find(row => row.kind === 'delete-modify')!, oldOrder = plan.conflicts.find(row => row.kind === 'order')!;
    const partial = resolve(plan, { [structure.id]: 'local' }); expect(partial.status).toBe('unresolved');
    if (partial.status !== 'unresolved') throw new Error('Expected the remaining order conflict');
    const order = partial.conflicts[0]!; expect(order.kind).toBe('order'); expect(order.id).not.toBe(oldOrder.id);
    expect(partial.reviewConflicts).toEqual([structure, order]); expect(partial.conflicts).toEqual([order]);
    expect(Object.isFrozen(partial.reviewConflicts)).toBe(true); expect(Object.isFrozen(order.candidates)).toBe(true);
    const resolved = candidate(resolve(plan, { [structure.id]: 'local', [order.id]: 'remote' }));
    expect(resolved.reviewConflicts).toEqual(partial.reviewConflicts); expect(Object.isFrozen(resolved.reviewConflicts)).toBe(true);
    expect(resolved.scene.pages['page-1']!.childIds).toEqual(['a', 'c', 'b']);
  });
  it.each(['group', 'page'])('keeps deletion of a %s and descendant edits in one component', kind => {
    const base = scene(['a', 'b']); if (kind === 'group') group(base, 'g', ['a', 'b']); else addPage(base, 'page-2');
    const data = input(base), target = kind === 'group' ? 'g' : 'page-1'; remove(data.local.scene, target); data.remote.scene.elements.a!.name = 'changed';
    const plan = planV4Merge(data); expect(plan.conflicts).toHaveLength(1);
    const selected = candidate(resolve(plan, chosen(plan, 'remote'))); expect(selected.scene.elements.a!.name).toBe('changed'); expect(selected.scene.elements.b).toBeDefined();
    expect(candidate(resolve(plan, chosen(plan, 'local'))).scene.elements.a).toBeUndefined();
  });
  it('includes a move into a concurrently deleted page', () => {
    const base = scene(); addPage(base, 'page-2'); const data = input(base); remove(data.local.scene, 'page-2'); move(data.remote.scene, 'a', 'page-2');
    const plan = planV4Merge(data); expect(plan.conflicts).toHaveLength(1);
    const remote = candidate(resolve(plan, chosen(plan, 'remote'))).scene; expect(remote.pages['page-2']!.childIds).toEqual(['a']);
    const local = candidate(resolve(plan, chosen(plan, 'local'))).scene; expect(local.pages['page-1']!.childIds).toEqual(['a']); expect(local.pages['page-2']).toBeUndefined();
  });
  it('automatically merges independent inserts in different anchor gaps', () => {
    const data = input(scene(['a', 'b', 'c'])); add(data.local.scene, 'l', 'page-1', shape('local'), 1); add(data.remote.scene, 'r', 'page-1', shape('remote'), 3);
    expect(merged(data).scene.pages['page-1']!.childIds).toEqual(['a', 'l', 'b', 'c', 'r']);
  });
  it('requires an order choice for cross-side inserts in the same gap and retains both', () => {
    const data = input(scene(['a', 'b'])); add(data.local.scene, 'l', 'page-1', shape(), 1); add(data.remote.scene, 'r', 'page-1', shape(), 1);
    const plan = planV4Merge(data); expect(plan.conflicts.map(row => row.kind)).toEqual(['order']);
    for (const side of ['base', 'local', 'remote'] as const) {
      const ids = candidate(resolve(plan, chosen(plan, side))).scene.pages['page-1']!.childIds; expect(new Set(ids)).toEqual(new Set(['a', 'b', 'l', 'r'])); expect(ids[0]).toBe('a'); expect(ids.at(-1)).toBe('b');
    }
  });
  it('coalesces identical additions only when complete identity and owner match', () => {
    const data = input(scene([])); add(data.local.scene, 'new'); add(data.remote.scene, 'new'); expect(merged(data).scene.pages['page-1']!.childIds).toEqual(['new']);
    data.remote.scene.elements.new!.name = 'different'; const plan = planV4Merge(data); expect(plan.conflicts[0]!.kind).toBe('add-id');
    expect(candidate(resolve(plan, chosen(plan, 'local'))).scene.elements.new!.name).toBe('new');
  });
  it('handles page versus element ID collisions as one entity decision', () => {
    const data = input(scene([])); addPage(data.local.scene, 'shared'); add(data.remote.scene, 'shared');
    const plan = planV4Merge(data); expect(plan.conflicts[0]!.kind).toBe('add-id');
    const l = candidate(resolve(plan, chosen(plan, 'local'))).scene; expect(l.pages.shared).toBeDefined(); expect(l.elements.shared).toBeUndefined();
    const r = candidate(resolve(plan, chosen(plan, 'remote'))).scene; expect(r.elements.shared).toBeDefined(); expect(r.pages.shared).toBeUndefined();
  });
  it('keeps type changes atomic', () => {
    const data = input(richScene()); data.local.scene.elements.text = shape('new shape'); data.remote.scene.elements.text!.opacity = 0.5;
    const plan = planV4Merge(data); expect(plan.conflicts[0]!.kind).toBe('type-change');
    expect(candidate(resolve(plan, chosen(plan, 'local'))).scene.elements.text).toEqual(shape('new shape'));
  });
  it('reviews competing owners without discarding unrelated local and remote styles', () => {
    const base = scene(); addPage(base, 'p2'); addPage(base, 'p3'); const data = input(base);
    move(data.local.scene, 'a', 'p2'); data.local.scene.elements.a!.name = 'local name'; move(data.remote.scene, 'a', 'p3'); data.remote.scene.elements.a!.opacity = 0.5;
    const plan = planV4Merge(data); const result = candidate(resolve(plan, chosen(plan, 'local'))).scene;
    expect(result.pages.p2!.childIds).toEqual(['a']); expect(result.pages.p3!.childIds).toEqual([]); expect(result.elements.a).toMatchObject({ name: 'local name', opacity: 0.5 });
  });
  it('does not apply an old local matrix to a newly selected parent', () => {
    const base = scene(); addPage(base, 'p2'); const data = input(base); move(data.local.scene, 'a', 'p2'); data.remote.scene.elements.a!.transform[4] = 50;
    const plan = planV4Merge(data); expect(plan.conflicts[0]!.kind).toBe('structure');
    const l = candidate(resolve(plan, chosen(plan, 'local'))).scene; expect(l.pages.p2!.childIds).toEqual(['a']); expect(l.elements.a!.transform[4]).toBe(0);
    const r = candidate(resolve(plan, chosen(plan, 'remote'))).scene; expect(r.pages['page-1']!.childIds).toEqual(['a']); expect(r.elements.a!.transform[4]).toBe(50);
  });
  it('groups structural dependencies while preserving independent descendant styles', () => {
    const data = input(scene(['a', 'b', 'c'])); group(data.local.scene, 'g', ['a', 'b']); data.remote.scene.elements.a!.opacity = 0.4; data.remote.scene.elements.c!.name = 'independent';
    const plan = planV4Merge(data); expect(plan.conflicts).toHaveLength(1);
    const result = candidate(resolve(plan, chosen(plan, 'local'))).scene; expect(result.elements.g).toMatchObject({ childIds: ['a', 'b'] }); expect(result.elements.a!.opacity).toBe(0.4); expect(result.elements.c!.name).toBe('independent');
  });
  it('accepts identical grouping on both sides without a false structure conflict', () => {
    const data = input(scene(['a', 'b'])); group(data.local.scene, 'g', ['a', 'b']); data.remote.scene = copy(data.local.scene);
    data.local.scene.elements.a!.name = 'local'; data.remote.scene.elements.a!.opacity = 0.4;
    const result = merged(data).scene; expect(result.elements.g).toMatchObject({ childIds: ['a', 'b'] }); expect(result.elements.a).toMatchObject({ name: 'local', opacity: 0.4 });
  });
  it('keeps an explicit remote unlock when local still matches the old lock', () => {
    const base = scene(); base.elements.a!.locked = true; const data = input(base); data.remote.scene.elements.a!.locked = false;
    expect(merged(data).scene.elements.a!.locked).toBe(false);
  });
  it('accepts one-sided reorder and reviews conflicting reorder', () => {
    const data = input(scene(['a', 'b', 'c'])); data.local.scene.pages['page-1']!.childIds = ['b', 'a', 'c']; expect(merged(data).scene.pages['page-1']!.childIds).toEqual(['b', 'a', 'c']);
    data.remote.scene.pages['page-1']!.childIds = ['a', 'c', 'b']; const plan = planV4Merge(data); expect(plan.conflicts[0]!.kind).toBe('order');
    expect(candidate(resolve(plan, chosen(plan, 'remote'))).scene.pages['page-1']!.childIds).toEqual(['a', 'c', 'b']);
  });
  it('reviews competing group moves that would otherwise produce a cycle', () => {
    const base = scene([]); group(base, 'g1', []); group(base, 'g2', []); const data = input(base); move(data.local.scene, 'g1', 'g2'); move(data.remote.scene, 'g2', 'g1');
    const plan = planV4Merge(data); expect(resolve(plan).status).toBe('unresolved'); expect(plan.conflicts.map(row => row.kind)).toEqual(['structure']);
    for (const side of ['base', 'local', 'remote'] as const) expect(candidate(resolve(plan, chosen(plan, side))).scene).toEqual(data[side].scene);
  });
  it.each(['edit', 'delete', 'ancestor-opacity', 'ancestor-transform'])('blocks %s against the remote lock baseline', operation => {
    const base = scene(['a', 'b']); group(base, 'g', ['a']); const data = input(base); data.remote.scene.elements.a!.locked = true;
    if (operation === 'edit') data.local.scene.elements.a!.name = 'local';
    if (operation === 'delete') remove(data.local.scene, 'g');
    if (operation === 'ancestor-opacity') data.local.scene.elements.g!.opacity = 0.5;
    if (operation === 'ancestor-transform') data.local.scene.elements.g!.transform[4] = 10;
    const plan = planV4Merge(data), result = resolve(plan, chosen(plan, 'local')); expect(result.status).toBe('blocked'); if (result.status === 'blocked') expect(result.issues.some(issue => issue.code === 'lock-policy')).toBe(true);
  });
  it('permits page reorder, canvas-only resize, and unlocked sibling insertion with a locked leaf', () => {
    const base = scene(['a', 'b']); addPage(base, 'p2'); const data = input(base); data.remote.scene.elements.a!.locked = true;
    data.local.scene.pageOrder.reverse(); data.local.scene.pages['page-1']!.size = { width: 800, height: 600 }; add(data.local.scene, 'new', 'page-1', shape(), 0);
    const result = merged(data).scene; expect(result.pageOrder).toEqual(['p2', 'page-1']); expect(result.pages['page-1']!.childIds).toEqual(['new', 'a', 'b']); expect(result.elements.a!.locked).toBe(true);
  });
  it('blocks actual sibling reorder involving a directly locked child', () => {
    const data = input(scene(['a', 'b'])); data.remote.scene.elements.a!.locked = true; data.local.scene.pages['page-1']!.childIds.reverse();
    expect(resolve(planV4Merge(data)).status).toBe('blocked');
  });
  it('permits sibling reorder of an unlocked group that contains a locked descendant', () => {
    const base = scene(['a', 'b']); group(base, 'g', ['a']); const data = input(base); data.remote.scene.elements.a!.locked = true; data.local.scene.pages['page-1']!.childIds.reverse();
    expect(merged(data).scene.pages['page-1']!.childIds).toEqual(['g', 'b']);
  });
  it('rejects stale choices when an entity is removed by a structure decision', () => {
    const data = input(scene(['a', 'b'])); group(data.base.scene, 'g', ['a']); data.local.scene = copy(data.base.scene); data.remote.scene = copy(data.base.scene);
    remove(data.local.scene, 'g'); data.remote.scene.elements.a!.opacity = 0.4;
    const plan = planV4Merge(data); const choices = { ...chosen(plan, 'local'), [`m6-${'f'.repeat(64)}`]: 'remote' as const };
    expect(resolve(plan, choices).status).toBe('blocked');
  });
  it('validates every result of deterministic small-tree choice enumeration', () => {
    let seed = 0x2468ace;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; };
    for (let iteration = 0; iteration < 16; iteration++) {
      const data = input(scene(['a', 'b', 'c'])); data.local.scene.elements.a!.opacity = random(); data.remote.scene.elements.a!.opacity = random();
      data.local.scene.elements.b!.name = `L${iteration}`; data.remote.scene.elements.c!.hidden = true; const before = copy(data), plan = planV4Merge(data);
      for (const side of ['base', 'local', 'remote'] as const) {
        const result = candidate(resolve(plan, chosen(plan, side))).scene; expect(result.elements.a!.opacity).toBe(data[side].scene.elements.a!.opacity);
        expect(result.elements.b!.name).toBe(`L${iteration}`); expect(result.elements.c!.hidden).toBe(true);
      }
      expect(data).toEqual(before);
    }
  });
});
