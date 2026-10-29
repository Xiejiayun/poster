import { describe, expect, it } from 'vitest';
import { planV4Merge } from '../../packages/doctype-poster/src/merge-v4.js';
import { BUILTIN_FONTS_V4, type PathElementV4 } from '../../packages/doctype-poster/src/model-v4.js';
import { assertPosterSnapshotFitsHost } from '../../packages/doctype-poster/src/snapshot-budget.js';
import { blackStyle, redStyle, richText } from './v4-test-support.js';
import { add, addPage, candidate, chosen, copy, group, input, resolve, scene, shape } from './merge-v4-test-support.js';

describe('v4 merge final capacity and geometry contracts', () => {
  it.each([20, 21])('enforces the final %i-page boundary without discarding either branch', total => {
    const data = input(scene([])); for (let i = 1; i < total; i++) addPage(i % 2 ? data.local.scene : data.remote.scene, `p-${i}`);
    const plan = planV4Merge(data), result = resolve(plan, chosen(plan, 'remote'));
    expect(result.status).toBe(total === 20 ? 'candidate' : 'blocked');
    if (result.status === 'candidate') expect(Object.keys(result.scene.pages)).toHaveLength(20); else if (result.status === 'blocked') expect(result.issues[0]!.code).toBe('capacity');
    expect(data.local.scene.pageOrder.length + data.remote.scene.pageOrder.length - 1).toBe(total);
  });
  it.each([2000, 2001])('enforces the final %i-element boundary', total => {
    const data = input(scene([])); for (let i = 0; i < total; i++) add(i % 2 ? data.local.scene : data.remote.scene, `e-${i}`);
    const plan = planV4Merge(data), result = resolve(plan, chosen(plan, 'remote')); expect(result.status).toBe(total === 2000 ? 'candidate' : 'blocked');
    if (result.status === 'candidate') expect(Object.keys(result.scene.elements)).toHaveLength(2000); else if (result.status === 'blocked') expect(result.issues[0]!.code).toBe('capacity');
  }, 20000);
  it.each([8192, 8193])('enforces the final %i-rich-text-run boundary', total => {
    const data = input(scene([]));
    for (const side of ['local', 'remote'] as const) data[side].scene.fonts['noto-regular'] = copy(BUILTIN_FONTS_V4['noto-regular']!);
    for (let offset = 0, index = 0; offset < total; offset += 256, index++) {
      const count = Math.min(256, total - offset), text = richText('a'.repeat(count));
      text.runs = Array.from({ length: count }, (_, run) => ({ start: run, end: run + 1, style: { ...(run % 2 ? redStyle : blackStyle) } }));
      add(index % 2 ? data.local.scene : data.remote.scene, `text-${index}`, 'page-1', text);
    }
    const plan = planV4Merge(data), result = resolve(plan, chosen(plan, 'remote')); expect(result.status).toBe(total === 8192 ? 'candidate' : 'blocked');
    if (result.status === 'blocked') expect(result.issues[0]!.code).toBe('capacity');
  }, 20000);
  it('accepts depth eight and rejects a source with depth nine', () => {
    const base = scene(['a']); for (let i = 0; i < 8; i++) group(base, `g-${i}`, [i ? `g-${i - 1}` : 'a']);
    const data = input(base); candidate(resolve(planV4Merge(data))); group(data.local.scene, 'too-deep', ['g-7']); expect(() => planV4Merge(data)).toThrow(/深度/);
  });
  it('detects an oversized formal snapshot created from two individually valid sources', () => {
    const data = input(scene([]));
    for (const side of ['local', 'remote'] as const) {
      data[side].scene.fonts['noto-regular'] = copy(BUILTIN_FONTS_V4['noto-regular']!);
      for (let i = 0; i < 160; i++) add(data[side].scene, `${side}-${i}`, 'page-1', richText('海'.repeat(10000)));
      assertPosterSnapshotFitsHost(data[side].scene);
    }
    const plan = planV4Merge(data), result = resolve(plan, chosen(plan, 'remote')); expect(result.status).toBe('blocked');
    if (result.status === 'blocked') expect(result.issues[0]).toMatchObject({ code: 'capacity', message: expect.stringContaining('8 MiB') });
  }, 30000);
  it('checks the Host decoded-value budget after merging valid path-heavy sources', () => {
    const data = input(scene([]));
    const { kind: _kind, cornerRadius: _corner, ...common } = shape();
    const path: PathElementV4 = { ...common, type: 'path', geometry: { kind: 'polyline', points: Array.from({ length: 4000 }, (_, i) => i % 200), closed: false }, fillRule: 'nonzero', lineCap: 'butt', lineJoin: 'miter', miterLimit: 10 };
    for (const side of ['local', 'remote'] as const) for (let i = 0; i < 130; i++) add(data[side].scene, `${side}-${i}`, 'page-1', copy(path));
    const plan = planV4Merge(data), result = resolve(plan, chosen(plan, 'remote')); expect(result.status).toBe('blocked');
    if (result.status === 'blocked') expect(result.issues[0]).toMatchObject({ code: 'capacity', message: expect.stringContaining('解码值预算') });
  }, 30000);
  it('does not combine a changed text frame with metrics authored against the old frame', () => {
    const base = scene([]); base.fonts['noto-regular'] = copy(BUILTIN_FONTS_V4['noto-regular']!); add(base, 'text', 'page-1', richText()); const data = input(base);
    data.local.scene.elements.text!.width = 500; const remote = data.remote.scene.elements.text!; if (remote.type !== 'text') throw new Error('fixture');
    remote.flow = { kind: 'arc', center: [100, 50], radius: 100, startAngle: 0, sweepAngle: Math.PI };
    const plan = planV4Merge(data); expect(plan.conflicts.map(row => row.kind)).toEqual(['dependent-field']);
    expect(candidate(resolve(plan, chosen(plan, 'remote'))).scene.elements.text).toEqual(remote);
  });
  it('treats Bezier geometry atomically while retaining independent paint changes', () => {
    const data = input(scene([])); const { kind: _kind, cornerRadius: _corner, ...common } = shape();
    const path: PathElementV4 = { ...common, type: 'path', geometry: { kind: 'bezier', subpaths: [{ closed: false, nodes: [{ anchor: [0, 0], mode: 'corner', out: [10, 0] }, { anchor: [20, 20], mode: 'corner', in: [20, 10] }] }] }, fillRule: 'nonzero', lineCap: 'round', lineJoin: 'round', miterLimit: 10 };
    for (const side of ['base', 'local', 'remote'] as const) add(data[side].scene, 'path', 'page-1', copy(path));
    const l = data.local.scene.elements.path!, r = data.remote.scene.elements.path!; if (l.type !== 'path' || r.type !== 'path' || l.geometry.kind !== 'bezier') throw new Error('fixture');
    l.geometry.subpaths[0]!.nodes[1]!.anchor = [25, 30]; r.fill = '#cc0000';
    const result = candidate(resolve(planV4Merge(data))).scene.elements.path!; expect(result).toMatchObject({ geometry: l.geometry, fill: '#cc0000' });
    r.geometry = { kind: 'polyline', points: [0, 0, 100, 100], closed: false }; const plan = planV4Merge(data); expect(plan.conflicts[0]!.fields).toEqual(['geometry']);
  });
});
