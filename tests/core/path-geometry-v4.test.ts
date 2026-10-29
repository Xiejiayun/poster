import { describe, expect, it } from 'vitest';
import type { PathGeometry, Point } from '../../packages/doctype-poster/src/model-v4.js';
import { assertPathGeometry, pathBounds, pathCommands, pathCoordinateCount, polylineToBezier, resizePathGeometry, setBezierNodeMode, splitBezierSegment, transformPathGeometry } from '../../packages/doctype-poster/src/path-geometry.js';
import { assertPaint, resolvePaintGeometry } from '../../packages/doctype-poster/src/paint.js';
const curve = (): Extract<PathGeometry, { kind: 'bezier' }> => ({ kind: 'bezier', subpaths: [{ closed: false, nodes: [{ anchor: [0, 0], out: [0, 100], mode: 'corner' }, { anchor: [100, 0], in: [100, 100], mode: 'corner' }] }] });
const sample = (a: Point, b: Point, c: Point, d: Point, t: number): Point => [0, 1].map(k => (1 - t) ** 3 * a[k]! + 3 * (1 - t) ** 2 * t * b[k]! + 3 * (1 - t) * t ** 2 * c[k]! + t ** 3 * d[k]!) as Point;
describe('v4 editable geometry and whole-frame paints', () => {
  it('computes true cubic extrema after the affine transform', () => {
    expect(pathBounds(curve())).toEqual({ x: 0, y: 0, width: 100, height: 75 });
    expect(pathBounds(curve(), [0, 1, -1, 0, 100, 20])).toEqual({ x: 25, y: 20, width: 75, height: 100 });
    expect(pathBounds(resizePathGeometry(curve(), { width: 100, height: 100 }, { width: 200, height: 300 }))).toEqual({ x: 0, y: 0, width: 200, height: 225 });
  });
  it('splits a curve without changing its locus, including closing segments', () => {
    const original = curve(), split = splitBezierSegment(original, 0, 0, 0.3), [a, mid, b] = split.subpaths[0]!.nodes;
    for (let i = 0; i <= 100; i++) {
      const t = i / 100, expected = sample([0, 0], [0, 100], [100, 100], [100, 0], t);
      const actual = t <= 0.3 ? sample(a!.anchor, a!.out!, mid!.in!, mid!.anchor, t / 0.3) : sample(mid!.anchor, mid!.out!, b!.in!, b!.anchor, (t - 0.3) / 0.7);
      expect(actual[0]).toBeCloseTo(expected[0], 10); expect(actual[1]).toBeCloseTo(expected[1], 10);
    }
    expect(original.subpaths[0]!.nodes).toHaveLength(2);
    original.subpaths[0]!.closed = true; original.subpaths[0]!.nodes[1]!.out = [70, -100]; original.subpaths[0]!.nodes[0]!.in = [30, -100];
    const closed = splitBezierSegment(original, 0, 1, 0.5);
    expect(pathCommands(closed).at(-1)).toEqual({ type: 'Z', values: [] });
    expect(pathBounds(closed)).toEqual(pathBounds(original));
  });
  it('preserves straight geometry and verifies node modes and aggregate scalar budgets', () => {
    const line: PathGeometry = { kind: 'polyline', points: [0, 0, 40, 10, 80, 0], closed: true };
    expect(pathCommands(polylineToBezier(line))).toEqual(pathCommands(line));
    const symmetric = setBezierNodeMode(polylineToBezier(line), 0, 1, 'symmetric');
    expect(() => assertPathGeometry(symmetric)).not.toThrow();
    const node = symmetric.subpaths[0]!.nodes[1]!; expect(node.in![0] + node.out![0]).toBeCloseTo(node.anchor[0] * 2);
    expect(() => assertPathGeometry({ ...curve(), d: 'M 0 0' })).toThrow(/字段/);
    node.in![0] += 3; expect(() => assertPathGeometry(symmetric)).toThrow(/模式/);
    const max: PathGeometry = { kind: 'polyline', points: Array(4000).fill(0), closed: false };
    expect(pathCoordinateCount(max)).toBe(4000); expect(() => assertPathGeometry(max)).not.toThrow();
    expect(() => assertPathGeometry({ ...max, points: [...max.points, 0, 0] })).toThrow();
    const tooManyHandles = { kind: 'bezier', subpaths: [{ closed: false, nodes: Array.from({ length: 667 }, () => ({ anchor: [0, 0], in: [-1, 0], out: [1, 0], mode: 'symmetric' })) }] };
    expect(() => assertPathGeometry(tooManyHandles)).toThrow(/坐标总预算/);
    expect(() => transformPathGeometry(line, [Infinity, 0, 0, 1, 0, 0])).toThrow();
  });
  it('allows hard stops but rejects malformed gradients and resolves whole-frame units', () => {
    const paint = { kind: 'linear' as const, from: [0, 0] as Point, to: [1, 1] as Point, stops: [{ offset: 0, color: '#000000' }, { offset: 0.5, color: '#ffffff' }, { offset: 0.5, color: '#ff0000' }] };
    expect(resolvePaintGeometry(paint, { width: 300, height: 100 })).toEqual({ ...paint, to: [300, 100] });
    expect(resolvePaintGeometry({ kind: 'radial', center: [0.5, 0.5], radius: 1, stops: paint.stops }, { width: 300, height: 100 })).toMatchObject({ center: [150, 50], radius: 100 });
    for (const bad of [{ ...paint, to: [0, 0] }, { ...paint, stops: [...paint.stops].reverse() }, { ...paint, from: [5, 0] }, { ...paint, extra: true }, { kind: 'radial', center: [0, 0], radius: 0, stops: paint.stops }]) expect(() => assertPaint(bad)).toThrow();
  });
});
