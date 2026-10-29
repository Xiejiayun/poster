import Konva from 'konva';
import { resolvePaintGeometry, type Paint, type BlendMode } from '@unidocs/doctype-poster';

export const compositeOperation = (mode: BlendMode): GlobalCompositeOperation => mode === 'normal' ? 'source-over' : mode;
export function canvasPaint(context: CanvasRenderingContext2D, paint: Paint, frame: { width: number; height: number }, origin = { x: 0, y: 0 }): string | CanvasGradient {
  const resolved = resolvePaintGeometry(paint, frame);
  if (typeof resolved === 'string') return resolved;
  const gradient = resolved.kind === 'linear'
    ? context.createLinearGradient(resolved.from[0] - origin.x, resolved.from[1] - origin.y, resolved.to[0] - origin.x, resolved.to[1] - origin.y)
    : context.createRadialGradient(resolved.center[0] - origin.x, resolved.center[1] - origin.y, 0, resolved.center[0] - origin.x, resolved.center[1] - origin.y, resolved.radius);
  for (const stop of resolved.stops) gradient.addColorStop(stop.offset, stop.color);
  return gradient;
}

/** Override only paint application; Konva still owns transform, opacity and shadow. */
export function setShapePaint(shape: Konva.Shape, frame: { width: number; height: number }, fill: Paint, stroke: Paint = 'transparent', origin = { x: 0, y: 0 }): void {
  shape.fill(typeof fill === 'string' ? fill : '#000000');
  shape.stroke(typeof stroke === 'string' ? stroke : '#000000');
  // Gradients are used under the node's draw transform. Offset their actual
  // coordinates for centered shapes; a temporary context translation is lost.
  const resolved = (context: CanvasRenderingContext2D, paint: Paint) => canvasPaint(context, paint, frame, origin);
  shape._fillFunc = context => { context._context.fillStyle = resolved(context._context, fill); context.fill(shape.fillRule()); };
  shape._strokeFunc = context => { context._context.strokeStyle = resolved(context._context, stroke); context.stroke(); };
}

const xml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
const n = (value: number) => String(Math.round(value * 1e6) / 1e6);
/** All vector paints use the owning frame in element-local pixels. */
export function svgPaint(paint: Paint, frame: { width: number; height: number }, id: string, define: (value: string) => void): string {
  const resolved = resolvePaintGeometry(paint, frame);
  if (typeof resolved === 'string') return resolved === 'transparent' ? 'none' : resolved;
  const stops = resolved.stops.map(stop => `<stop offset="${n(stop.offset)}" stop-color="${xml(stop.color)}"/>`).join('');
  const safeId = xml(id);
  define(resolved.kind === 'linear'
    ? `<linearGradient id="${safeId}" gradientUnits="userSpaceOnUse" x1="${n(resolved.from[0])}" y1="${n(resolved.from[1])}" x2="${n(resolved.to[0])}" y2="${n(resolved.to[1])}">${stops}</linearGradient>`
    : `<radialGradient id="${safeId}" gradientUnits="userSpaceOnUse" cx="${n(resolved.center[0])}" cy="${n(resolved.center[1])}" r="${n(resolved.radius)}">${stops}</radialGradient>`);
  return `url(#${safeId})`;
}
