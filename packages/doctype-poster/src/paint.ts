import type { Color, Paint, Point } from './model-v4.js';

const solidPattern = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;
function fail(path: string, reason: string): never { throw new TypeError(`${path}: ${reason}`); }
function plain(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(path, '必须是普通对象');
  return value as Record<string, unknown>;
}
function fields(value: Record<string, unknown>, expected: string[], path: string): void {
  if (Object.keys(value).sort().join(',') !== [...expected].sort().join(',')) fail(path, '字段不匹配');
}
function coordinate(value: unknown, path: string): asserts value is Point {
  if (!Array.isArray(value) || value.length !== 2 || value.some(n => typeof n !== 'number' || !Number.isFinite(n) || n < -4 || n > 4)) fail(path, '渐变坐标必须是 -4–4 的有限数值对');
}
export function assertColor(value: unknown, path = 'color'): asserts value is Color {
  if (typeof value !== 'string' || (value !== 'transparent' && !solidPattern.test(value))) fail(path, '颜色无效');
}
export function assertPaint(value: unknown, path = 'paint'): asserts value is Paint {
  if (typeof value === 'string') { assertColor(value, path); return; }
  const paint = plain(value, path);
  if (paint.kind === 'linear') {
    fields(paint, ['kind', 'from', 'to', 'stops'], path); coordinate(paint.from, `${path}.from`); coordinate(paint.to, `${path}.to`);
    if (paint.from[0] === paint.to[0] && paint.from[1] === paint.to[1]) fail(path, '线性渐变端点不能重合');
  } else if (paint.kind === 'radial') {
    fields(paint, ['kind', 'center', 'radius', 'stops'], path); coordinate(paint.center, `${path}.center`);
    if (typeof paint.radius !== 'number' || !Number.isFinite(paint.radius) || paint.radius <= 0 || paint.radius > 4) fail(`${path}.radius`, '渐变半径必须在 0–4 内且大于 0');
  } else fail(`${path}.kind`, '未知填充类型');
  if (!Array.isArray(paint.stops) || paint.stops.length < 2 || paint.stops.length > 16) fail(`${path}.stops`, '渐变需要 2–16 个色标');
  let previous = -Infinity;
  for (const [index, raw] of paint.stops.entries()) {
    const stop = plain(raw, `${path}.stops[${index}]`); fields(stop, ['offset', 'color'], `${path}.stops[${index}]`);
    if (typeof stop.offset !== 'number' || !Number.isFinite(stop.offset) || stop.offset < 0 || stop.offset > 1 || stop.offset < previous) fail(`${path}.stops[${index}].offset`, '色标必须在 0–1 内按非递减顺序排列');
    previous = stop.offset; assertColor(stop.color, `${path}.stops[${index}].color`);
  }
}
export function samePaint(a: Paint, b: Paint): boolean {
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  if (a.kind !== b.kind || a.stops.length !== b.stops.length || a.stops.some((stop, i) => stop.offset !== b.stops[i]!.offset || stop.color !== b.stops[i]!.color)) return false;
  if (a.kind === 'linear' && b.kind === 'linear') return a.from[0] === b.from[0] && a.from[1] === b.from[1] && a.to[0] === b.to[0] && a.to[1] === b.to[1];
  return a.kind === 'radial' && b.kind === 'radial' && a.center[0] === b.center[0] && a.center[1] === b.center[1] && a.radius === b.radius;
}
export type ResolvedPaint = Paint;
/** Pixel coordinates are relative to the whole owning frame, never a glyph/run. */
export function resolvePaintGeometry(paint: Paint, frame: { width: number; height: number }): ResolvedPaint {
  assertPaint(paint);
  if (![frame.width, frame.height].every(n => Number.isFinite(n) && n > 0 && n <= 65536)) fail('frame', '填充框尺寸无效');
  if (typeof paint === 'string') return paint;
  const point = (p: Point): Point => [p[0] * frame.width, p[1] * frame.height];
  const stops = paint.stops.map(stop => ({ ...stop }));
  return paint.kind === 'linear' ? { kind: 'linear', from: point(paint.from), to: point(paint.to), stops }
    : { kind: 'radial', center: point(paint.center), radius: paint.radius * Math.min(frame.width, frame.height), stops };
}
