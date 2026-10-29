import type { Transform } from './model-v3.js';
import { POSTER_LIMITS_V4, type BezierNode, type PathGeometry, type Point } from './model-v4.js';

export interface Bounds { x: number; y: number; width: number; height: number }
export type PathCommand = { type: 'M' | 'L'; values: [number, number] }
  | { type: 'C'; values: [number, number, number, number, number, number] }
  | { type: 'Z'; values: [] };
type BezierGeometry = Extract<PathGeometry, { kind: 'bezier' }>;
const EPS = 1e-8;
function fail(path: string, reason: string): never { throw new TypeError(`${path}: ${reason}`); }
function plain(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(path, '必须是普通对象');
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, required: string[], optional: string[], path: string): void {
  if (required.some(key => !Object.hasOwn(value, key)) || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) fail(path, '字段不匹配');
}
function point(value: unknown, path: string): asserts value is Point {
  if (!Array.isArray(value) || value.length !== 2 || value.some(n => typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 65536)) fail(path, '坐标必须是 -65536–65536 内的有限数值对');
}
function handleRelation(node: BezierNode): 'corner' | 'smooth' | 'symmetric' {
  if (!node.in || !node.out) return 'corner';
  const ax = node.in[0] - node.anchor[0], ay = node.in[1] - node.anchor[1];
  const bx = node.out[0] - node.anchor[0], by = node.out[1] - node.anchor[1];
  const al = Math.hypot(ax, ay), bl = Math.hypot(bx, by);
  if (!al || !bl || ax * bx + ay * by >= 0 || Math.abs(ax * by - ay * bx) > EPS * al * bl) return 'corner';
  return Math.hypot(ax + bx, ay + by) <= EPS * Math.max(1, al, bl) ? 'symmetric' : 'smooth';
}
export function pathCoordinateCount(geometry: PathGeometry): number {
  return geometry.kind === 'polyline' ? geometry.points.length
    : geometry.subpaths.reduce((sum, subpath) => sum + subpath.nodes.reduce((n, node) => n + 2 + (node.in ? 2 : 0) + (node.out ? 2 : 0), 0), 0);
}
export function assertPathGeometry(value: unknown, path = 'geometry'): asserts value is PathGeometry {
  const geometry = plain(value, path);
  if (geometry.kind === 'polyline') {
    keys(geometry, ['kind', 'points', 'closed'], [], path);
    if (typeof geometry.closed !== 'boolean') fail(`${path}.closed`, '必须是布尔值');
    if (!Array.isArray(geometry.points) || geometry.points.length < 4 || geometry.points.length % 2 !== 0 || geometry.points.length > POSTER_LIMITS_V4.pathPoints) fail(`${path}.points`, '路径需要 2–2000 个完整坐标点');
    for (let i = 0; i < geometry.points.length; i++) if (typeof geometry.points[i] !== 'number' || !Number.isFinite(geometry.points[i]) || Math.abs(geometry.points[i]) > 65536) fail(`${path}.points[${i}]`, '路径坐标无效');
  } else if (geometry.kind === 'bezier') {
    keys(geometry, ['kind', 'subpaths'], [], path);
    if (!Array.isArray(geometry.subpaths) || !geometry.subpaths.length || geometry.subpaths.length > POSTER_LIMITS_V4.pathSubpaths) fail(`${path}.subpaths`, '子路径数量无效');
    let nodes = 0, scalars = 0;
    for (const [index, raw] of geometry.subpaths.entries()) {
      const base = `${path}.subpaths[${index}]`, subpath = plain(raw, base); keys(subpath, ['nodes', 'closed'], [], base);
      if (typeof subpath.closed !== 'boolean') fail(`${base}.closed`, '必须是布尔值');
      if (!Array.isArray(subpath.nodes) || subpath.nodes.length < 2) fail(`${base}.nodes`, '子路径至少需要两个节点');
      nodes += subpath.nodes.length; if (nodes > POSTER_LIMITS_V4.pathNodes) fail(base, '节点预算超限');
      for (const [nodeIndex, rawNode] of subpath.nodes.entries()) {
        const nodePath = `${base}.nodes[${nodeIndex}]`, node = plain(rawNode, nodePath); keys(node, ['anchor', 'mode'], ['in', 'out'], nodePath);
        point(node.anchor, `${nodePath}.anchor`); scalars += 2;
        for (const handle of ['in', 'out']) if (Object.hasOwn(node, handle)) { point(node[handle], `${nodePath}.${handle}`); scalars += 2; }
        if (!['corner', 'smooth', 'symmetric'].includes(node.mode as string)) fail(`${nodePath}.mode`, '未知节点模式');
        const relation = handleRelation(node as unknown as BezierNode);
        if (node.mode === 'smooth' && relation === 'corner' || node.mode === 'symmetric' && relation !== 'symmetric') fail(`${nodePath}.mode`, '节点模式与实际手柄几何不一致');
      }
      if (scalars > POSTER_LIMITS_V4.pathPoints) fail(base, '路径坐标总预算超限');
    }
  } else fail(`${path}.kind`, '未知路径类型');
}
function copyNode(node: BezierNode): BezierNode {
  return { anchor: [...node.anchor], mode: node.mode, ...(node.in ? { in: [...node.in] as Point } : {}), ...(node.out ? { out: [...node.out] as Point } : {}) };
}
function copyBezier(geometry: BezierGeometry): BezierGeometry {
  return { kind: 'bezier', subpaths: geometry.subpaths.map(subpath => ({ closed: subpath.closed, nodes: subpath.nodes.map(copyNode) })) };
}
export function pathCommands(geometry: PathGeometry): PathCommand[] {
  assertPathGeometry(geometry);
  if (geometry.kind === 'polyline') {
    const commands: PathCommand[] = [];
    for (let i = 0; i < geometry.points.length; i += 2) commands.push({ type: i ? 'L' : 'M', values: [geometry.points[i]!, geometry.points[i + 1]!] });
    if (geometry.closed) commands.push({ type: 'Z', values: [] }); return commands;
  }
  const commands: PathCommand[] = [];
  for (const subpath of geometry.subpaths) {
    commands.push({ type: 'M', values: [...subpath.nodes[0]!.anchor] });
    const segments = subpath.nodes.length - (subpath.closed ? 0 : 1);
    for (let i = 0; i < segments; i++) {
      const a = subpath.nodes[i]!, b = subpath.nodes[(i + 1) % subpath.nodes.length]!;
      if (!a.out && !b.in) {
        if (i + 1 < subpath.nodes.length) commands.push({ type: 'L', values: [...b.anchor] });
      } else {
        const c1 = a.out ?? a.anchor, c2 = b.in ?? b.anchor;
        commands.push({ type: 'C', values: [c1[0], c1[1], c2[0], c2[1], b.anchor[0], b.anchor[1]] });
      }
    }
    if (subpath.closed) commands.push({ type: 'Z', values: [] });
  }
  return commands;
}
function assertTransform(t: Transform): void {
  if (!Array.isArray(t) || t.length !== 6 || !t.every(n => Number.isFinite(n))) fail('transform', '路径变换无效');
}
function transformed(p: Point, t: Transform): Point { return [t[0] * p[0] + t[2] * p[1] + t[4], t[1] * p[0] + t[3] * p[1] + t[5]]; }
function cubicAt(a: number, b: number, c: number, d: number, t: number): number {
  const u = 1 - t; return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
}
function extrema(a: number, b: number, c: number, d: number): number[] {
  const qa = -a + 3 * b - 3 * c + d, qb = 2 * (a - 2 * b + c), qc = b - a;
  const tolerance = Number.EPSILON * 16 * Math.max(1, Math.abs(qa), Math.abs(qb), Math.abs(qc));
  if (Math.abs(qa) <= tolerance) return Math.abs(qb) <= tolerance ? [] : [-qc / qb].filter(t => t > 0 && t < 1);
  const discriminant = qb * qb - 4 * qa * qc;
  if (discriminant < 0) return [];
  const q = -0.5 * (qb + (qb < 0 ? -1 : 1) * Math.sqrt(discriminant));
  return (q === 0 ? [-qb / (2 * qa)] : [q / qa, qc / q]).filter(t => t > 0 && t < 1);
}
/** Curve bounds transform control points before finding true extrema. Excludes stroke/effects. */
export function pathBounds(geometry: PathGeometry, transform: Transform = [1, 0, 0, 1, 0, 0]): Bounds {
  assertTransform(transform); const commands = pathCommands(geometry);
  let minimumX = Infinity, minimumY = Infinity, maximumX = -Infinity, maximumY = -Infinity;
  const include = (p: Point) => { minimumX = Math.min(minimumX, p[0]); maximumX = Math.max(maximumX, p[0]); minimumY = Math.min(minimumY, p[1]); maximumY = Math.max(maximumY, p[1]); };
  let current: Point = [0, 0], first: Point = [0, 0];
  for (const command of commands) {
    if (command.type === 'Z') { current = first; include(first); continue; }
    if (command.type === 'C') {
      const b = transformed([command.values[0], command.values[1]], transform), c = transformed([command.values[2], command.values[3]], transform), d = transformed([command.values[4], command.values[5]], transform);
      include(current); include(d);
      for (const t of [...extrema(current[0], b[0], c[0], d[0]), ...extrema(current[1], b[1], c[1], d[1])]) include([cubicAt(current[0], b[0], c[0], d[0], t), cubicAt(current[1], b[1], c[1], d[1], t)]);
      current = d;
    } else { current = transformed(command.values, transform); include(current); if (command.type === 'M') first = current; }
  }
  if (![minimumX, maximumX, minimumY, maximumY].every(Number.isFinite)) fail('geometry', '路径边界不是有限数值');
  return { x: minimumX, y: minimumY, width: maximumX - minimumX, height: maximumY - minimumY };
}
export function transformPathGeometry(geometry: PathGeometry, transform: Transform): PathGeometry {
  assertPathGeometry(geometry); assertTransform(transform);
  const result: PathGeometry = geometry.kind === 'polyline' ? { ...geometry, points: geometry.points.flatMap((_, i) => i % 2 ? [] : transformed([geometry.points[i]!, geometry.points[i + 1]!], transform)) }
    : { kind: 'bezier', subpaths: geometry.subpaths.map(subpath => ({ closed: subpath.closed, nodes: subpath.nodes.map(node => ({ ...copyNode(node), anchor: transformed(node.anchor, transform), ...(node.in ? { in: transformed(node.in, transform) } : {}), ...(node.out ? { out: transformed(node.out, transform) } : {}) })) })) };
  assertPathGeometry(result); return result;
}
export function resizePathGeometry(geometry: PathGeometry, from: { width: number; height: number }, to: { width: number; height: number }): PathGeometry {
  if (![from.width, from.height, to.width, to.height].every(n => Number.isFinite(n) && n > 0)) fail('frame', '路径缩放尺寸无效');
  return transformPathGeometry(geometry, [to.width / from.width, 0, 0, to.height / from.height, 0, 0]);
}
export function polylineToBezier(geometry: Extract<PathGeometry, { kind: 'polyline' }>): BezierGeometry {
  assertPathGeometry(geometry);
  return { kind: 'bezier', subpaths: [{ closed: geometry.closed, nodes: geometry.points.flatMap((_, i): BezierNode[] => i % 2 ? [] : [{ anchor: [geometry.points[i]!, geometry.points[i + 1]!], mode: 'corner' }]) }] };
}
function selectedSubpath(geometry: BezierGeometry, subpathIndex: number) {
  if (!Number.isInteger(subpathIndex) || subpathIndex < 0 || subpathIndex >= geometry.subpaths.length) fail('subpathIndex', '子路径不存在');
  return geometry.subpaths[subpathIndex]!;
}
function keepValidMode(node: BezierNode): void {
  if (node.mode === 'corner') return;
  const relation = handleRelation(node);
  if (relation === 'corner') node.mode = 'corner';
  else if (node.mode === 'symmetric' && relation === 'smooth') node.mode = 'smooth';
}
const lerp = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export function splitBezierSegment(geometry: BezierGeometry, subpathIndex: number, segmentIndex: number, t: number): BezierGeometry {
  assertPathGeometry(geometry); if (!Number.isFinite(t) || t <= 0 || t >= 1) fail('t', '拆分参数必须大于 0 且小于 1');
  const next = copyBezier(geometry), subpath = selectedSubpath(next, subpathIndex), count = subpath.nodes.length;
  if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= count - (subpath.closed ? 0 : 1)) fail('segmentIndex', '线段不存在');
  const a = subpath.nodes[segmentIndex]!, b = subpath.nodes[(segmentIndex + 1) % count]!; let node: BezierNode;
  if (!a.out && !b.in) node = { anchor: lerp(a.anchor, b.anchor, t), mode: 'corner' };
  else {
    const q0 = lerp(a.anchor, a.out ?? a.anchor, t), q1 = lerp(a.out ?? a.anchor, b.in ?? b.anchor, t), q2 = lerp(b.in ?? b.anchor, b.anchor, t);
    const r0 = lerp(q0, q1, t), r1 = lerp(q1, q2, t);
    a.out = q0; b.in = q2; keepValidMode(a); keepValidMode(b);
    node = { anchor: lerp(r0, r1, t), in: r0, out: r1, mode: 'smooth' }; node.mode = handleRelation(node) === 'corner' ? 'corner' : 'smooth';
  }
  subpath.nodes.splice(segmentIndex + 1, 0, node); assertPathGeometry(next); return next;
}
export function setBezierNodeMode(geometry: BezierGeometry, subpathIndex: number, nodeIndex: number, mode: BezierNode['mode']): BezierGeometry {
  assertPathGeometry(geometry); if (!['corner', 'smooth', 'symmetric'].includes(mode)) fail('mode', '未知节点模式');
  const next = copyBezier(geometry), subpath = selectedSubpath(next, subpathIndex);
  if (!Number.isInteger(nodeIndex) || nodeIndex < 0 || nodeIndex >= subpath.nodes.length) fail('nodeIndex', '节点不存在');
  const node = subpath.nodes[nodeIndex]!; node.mode = mode;
  if (mode !== 'corner') {
    const prior = subpath.nodes[(nodeIndex + subpath.nodes.length - 1) % subpath.nodes.length]!, following = subpath.nodes[(nodeIndex + 1) % subpath.nodes.length]!;
    let dx = (node.out?.[0] ?? following.anchor[0]) - node.anchor[0], dy = (node.out?.[1] ?? following.anchor[1]) - node.anchor[1];
    if (!dx && !dy) { dx = node.anchor[0] - (node.in?.[0] ?? prior.anchor[0]); dy = node.anchor[1] - (node.in?.[1] ?? prior.anchor[1]); }
    if (!dx && !dy) dx = 1;
    const length = Math.hypot(dx, dy), outgoing = node.out ? length : Math.max(1, Math.hypot(following.anchor[0] - node.anchor[0], following.anchor[1] - node.anchor[1]) / 3);
    const incoming = mode === 'symmetric' ? outgoing : node.in ? Math.max(Number.EPSILON, Math.hypot(node.in[0] - node.anchor[0], node.in[1] - node.anchor[1])) : outgoing;
    node.out = [node.anchor[0] + dx / length * outgoing, node.anchor[1] + dy / length * outgoing];
    node.in = [node.anchor[0] - dx / length * incoming, node.anchor[1] - dy / length * incoming];
  }
  assertPathGeometry(next); return next;
}
