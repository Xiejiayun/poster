import Konva from 'konva';
import { stringToArray } from 'konva/lib/shapes/Text.js';
import { pathBounds, pathCommands, resolvePaintGeometry, sha256Hex,
  type BlendMode, type ImageElement, type OutlineCommand, type Paint, type PosterDraftScene } from '@unidocs/doctype-poster';
import { PdfCapacityError, type PdfWorkBudget } from './pdf-budget.js';
import { effectiveSourceDpi, imagePlacement, pagePrintGeometry, PDF_CROP_MARK_WIDTH_PT,
  type Matrix, type PdfIssue, type PdfPageGeometry, type PdfPagePreflight, type RasterReplacement, type Rect } from './print-settings.js';
import type { PdfFill, PdfGraphics, PdfPageWriter, PdfStroke, PdfWriter } from './pdf-writer.js';
import type { PageResourceLease } from './page-resources.js';
import { acquirePageResources, throwIfAborted } from './page-resources.js';
import { browserTextDiagnostics, makeElement, polygonPoints } from './render.js';
import { setShapePaint } from './paint-render.js';
import { readPdfInputInternal, type OwnedPdfInput } from './pdf-export-input.js';
import { appendPdfPhoto } from './pdf-photo.js';
import { appendPdfRasterRegion, measurePdfShadowSupport, pdfPixelEnvelope, planPdfRasterTiles,
  type PdfShadowSupport, type RasterSourceInk, type RasterTileSpec } from './pdf-raster-region.js';

/** A single export owns one budget, including capture, rendering and output. */
export interface PdfControl {
  readonly signal: AbortSignal;
  readonly budget: PdfWorkBudget;
  /** Must yield to an event task, so cancellation is observable between blocks. */
  yieldToEvents(): Promise<void>;
  onProgress?(event: {
    phase: 'preflight' | 'render' | 'hash';
    pageId?: string;
    completedPages: number;
    totalPages: number;
  }): void;
}

/** A page keeps one actual resource lease until the caller releases it. */
export interface PreparedPdfPage {
  readonly report: PdfPagePreflight;
  readonly layoutDigest: string;
  appendTo(writer: PdfWriter, control: PdfControl): Promise<void>;
  release(): void;
}

interface PathPaint {
  readonly commands: readonly OutlineCommand[];
  readonly fill: Paint;
  readonly stroke: Paint;
  readonly strokeWidth: number;
  readonly fillRule: 'nonzero' | 'evenodd';
  readonly order: 'fill-stroke' | 'stroke-fill';
}
/** Internal plan follows actual Konva source graphics, not nominal scene groups. */
export interface PdfPrimitive {
  readonly elementId: string;
  readonly node: Konva.Shape;
  readonly transform: Matrix;
  readonly opacity: number;
  readonly blend: BlendMode;
  readonly buffered: boolean;
  readonly inkLocal: Rect;
  readonly inkPage: Rect;
  readonly frame: { width: number; height: number };
  readonly paintOrigin: { x: number; y: number };
  readonly paths: readonly PathPaint[];
  readonly reasons: readonly string[];
  readonly photo?: { element: ImageElement; source: HTMLImageElement | HTMLCanvasElement; sourceSizePx: { width: number; height: number }; transform: Matrix };
}

const BLENDS = new Set<BlendMode>(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten']);
const MAX_PAGE_COMMANDS = 1_000_000;
const RASTER_REASON_LABELS: Readonly<Record<string, string>> = {
  shadow: '阴影', 'unsupported-gradient': '无法保留为矢量的渐变', 'legacy-text': '旧版文字',
  placeholder: '图片占位内容', 'page-background': '半透明或渐变页面背景',
};
function finiteRect(rect: Rect): Rect {
  if (![rect.x, rect.y, rect.width, rect.height, rect.x + rect.width, rect.y + rect.height].every(Number.isFinite)
    || rect.width < 0 || rect.height < 0) throw new RangeError('PDF 图形墨迹边界无效');
  return rect;
}
export function pdfUnion(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return finiteRect({ x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y });
}
export function pdfIntersection(a: Rect, b: Rect): Rect | undefined {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y), right = Math.min(a.x + a.width, b.x + b.width), bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}
export function pdfTransformRect(rect: Rect, matrix: Matrix): Rect {
  const [a, b, c, d, e, f] = matrix;
  const points = [[rect.x, rect.y], [rect.x + rect.width, rect.y], [rect.x, rect.y + rect.height], [rect.x + rect.width, rect.y + rect.height]]
    .map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const x = Math.min(...points.map(point => point[0])), y = Math.min(...points.map(point => point[1]));
  return finiteRect({ x, y, width: Math.max(...points.map(point => point[0])) - x, height: Math.max(...points.map(point => point[1])) - y });
}
export function pdfMultiply(left: Matrix, right: Matrix): Matrix {
  const [a, b, c, d, e, f] = left, [g, h, i, j, k, l] = right;
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}
export function pdfRectPath(rect: Rect, radius = 0): OutlineCommand[] {
  const { x, y, width: w, height: h } = rect, r = Math.min(radius, w / 2, h / 2), k = .5522847498307936;
  if (!(r > 0)) return [{ type: 'M', values: [x, y] }, { type: 'L', values: [x + w, y] }, { type: 'L', values: [x + w, y + h] }, { type: 'L', values: [x, y + h] }, { type: 'Z', values: [] }];
  return [{ type: 'M', values: [x + r, y] }, { type: 'L', values: [x + w - r, y] },
    { type: 'C', values: [x + w - r + r * k, y, x + w, y + r - r * k, x + w, y + r] },
    { type: 'L', values: [x + w, y + h - r] }, { type: 'C', values: [x + w, y + h - r + r * k, x + w - r + r * k, y + h, x + w - r, y + h] },
    { type: 'L', values: [x + r, y + h] }, { type: 'C', values: [x + r - r * k, y + h, x, y + h - r + r * k, x, y + h - r] },
    { type: 'L', values: [x, y + r] }, { type: 'C', values: [x, y + r - r * k, x + r - r * k, y, x + r, y] }, { type: 'Z', values: [] }];
}
function ellipsePath(rx: number, ry: number): OutlineCommand[] {
  const k = .5522847498307936;
  return [{ type: 'M', values: [rx, 0] }, { type: 'C', values: [rx, ry * k, rx * k, ry, 0, ry] },
    { type: 'C', values: [-rx * k, ry, -rx, ry * k, -rx, 0] }, { type: 'C', values: [-rx, -ry * k, -rx * k, -ry, 0, -ry] },
    { type: 'C', values: [rx * k, -ry, rx, -ry * k, rx, 0] }, { type: 'Z', values: [] }];
}
function pointsPath(points: readonly number[], closed: boolean): OutlineCommand[] {
  const commands: OutlineCommand[] = [];
  for (let at = 0; at < points.length; at += 2) commands.push({ type: at ? 'L' : 'M', values: [points[at], points[at + 1]] });
  if (closed) commands.push({ type: 'Z', values: [] });
  return commands;
}
export function pdfColor(value: string): { rgb: readonly [number, number, number]; alpha: number } {
  if (value === 'transparent') return { rgb: [0, 0, 0], alpha: 0 };
  if (!/^#[\da-f]{6}([\da-f]{2})?$/i.test(value)) throw new TypeError('PDF 颜色格式无效');
  return { rgb: [parseInt(value.slice(1, 3), 16) / 255, parseInt(value.slice(3, 5), 16) / 255, parseInt(value.slice(5, 7), 16) / 255],
    alpha: value.length === 9 ? parseInt(value.slice(7, 9), 16) / 255 : 1 };
}
export function pdfPaintSupported(paint: Paint, stroke = false): boolean {
  if (typeof paint === 'string') { pdfColor(paint); return true; }
  return !stroke && paint.stops.every((stop, index) => pdfColor(stop.color).alpha === 1 && (index === 0 || stop.offset > paint.stops[index - 1].offset));
}
function paintVisible(paint: Paint): boolean { return typeof paint === 'string' ? pdfColor(paint).alpha > 0 : paint.stops.some(stop => pdfColor(stop.color).alpha > 0); }
function effectiveBlend(node: Konva.Node): BlendMode {
  for (let current: Konva.Node | null = node; current; current = current.getParent()) {
    const operation = current.globalCompositeOperation();
    if (!operation || operation === 'source-over') continue;
    if (!BLENDS.has(operation as BlendMode)) throw new Error('PDF 不支持混合模式：' + operation);
    return operation as BlendMode;
  }
  return 'normal';
}
function matrixFor(node: Konva.Node, root: Konva.Group): Matrix {
  const matrix = [...node.getAbsoluteTransform(root).getMatrix()] as [number, number, number, number, number, number];
  if (!matrix.every(Number.isFinite) || matrix[0] * matrix[3] - matrix[1] * matrix[2] === 0) throw new RangeError('PDF 图形变换退化');
  return matrix;
}
/** Canvas-native legacy metrics; no invented fallback overhang or v4 migration. */
function legacyInk(node: Konva.Text, control: PdfControl): Rect {
  const reservation = control.budget.reserve('canvas-backing', 300 * 150 * 4);
  let canvas: HTMLCanvasElement | undefined;
  try {
    canvas = document.createElement('canvas'); canvas.width = canvas.height = 0;
    const context = canvas.getContext('2d'); if (!context) throw new Error('PDF 无法测量旧版文字');
    context.font = node._getContextFont(); context.textAlign = 'left'; context.textBaseline = Konva.legacyTextRendering ? 'middle' : 'alphabetic';
    context.direction = node.direction() === 'rtl' ? 'rtl' : 'ltr';
    const lines = node.textArr, size = node.fontSize(), lineHeight = node.lineHeight() * size, pad = node.padding();
    const metrics = node.measureSize('M'), top = node.verticalAlign() === 'middle' ? (node.height() - lines.length * lineHeight - pad * 2) / 2
      : node.verticalAlign() === 'bottom' ? node.height() - lines.length * lineHeight - pad * 2 : 0;
    const baseline = Konva.legacyTextRendering ? lineHeight / 2 : (metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2 + lineHeight / 2;
    let result: Rect | undefined;
    const add = (rect: Rect) => { finiteRect(rect); if (rect.width || rect.height) result = result ? pdfUnion(result, rect) : rect; };
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index], x = pad + (node.align() === 'right' ? node.width() - line.width - pad * 2 : node.align() === 'center' ? (node.width() - line.width - pad * 2) / 2 : 0);
      const y = top + pad + baseline + index * lineHeight;
      const measure = (text: string, at: number) => {
        const m = context.measureText(text), values = [m.actualBoundingBoxLeft, m.actualBoundingBoxRight, m.actualBoundingBoxAscent, m.actualBoundingBoxDescent];
        if (!values.every(Number.isFinite)) throw new Error('PDF 浏览器缺少旧版文字的真实墨迹度量');
        add({ x: at - m.actualBoundingBoxLeft, y: y - m.actualBoundingBoxAscent, width: m.actualBoundingBoxLeft + m.actualBoundingBoxRight, height: m.actualBoundingBoxAscent + m.actualBoundingBoxDescent });
      };
      if (node.letterSpacing() && node.direction() !== 'rtl') {
        let at = x; for (const character of stringToArray(line.text)) { measure(character, at); at += node.measureSize(character).width + node.letterSpacing(); }
      } else measure(line.text, x);
      const decoration = node.textDecoration(), half = size / 30;
      for (const offset of [decoration.includes('underline') ? (node.underlineOffset() ?? (Konva.legacyTextRendering ? Math.round(size / 2) : Math.round(size / 4))) : undefined,
        decoration.includes('line-through') ? (Konva.legacyTextRendering ? 0 : -Math.round(size / 4)) : undefined]) {
        if (offset !== undefined) add({ x, y: y + offset - half, width: Math.round(line.width), height: half * 2 });
      }
    }
    return result ?? { x: 0, y: 0, width: 0, height: 0 };
  } finally { if (canvas) { canvas.width = 0; canvas.height = 0; } reservation.release(); }
}
function expandStroke(bounds: Rect, node: Konva.Shape, width: number): Rect {
  if (!(width > 0)) return bounds;
  const style = strokeStyle(node);
  const factor = Math.max(1, style.cap === 'square' ? Math.SQRT2 : 1, style.join === 'miter' ? style.miterLimit : 1), radius = width * factor / 2;
  return finiteRect({ x: bounds.x - radius, y: bounds.y - radius, width: bounds.width + radius * 2, height: bounds.height + radius * 2 });
}
function strokeStyle(node: Konva.Shape): Pick<PdfStroke, 'cap' | 'join' | 'miterLimit'> {
  // Konva getters leave unset attributes undefined; its native context retains
  // the Canvas defaults. Text sets a miter limit of 2 in its own scene function.
  return { cap: node.lineCap() ?? 'butt', join: node.lineJoin() ?? 'miter', miterLimit: node instanceof Konva.Text ? 2 : node.miterLimit() ?? 10 };
}

/** Builds no page-sized canvas. Only legacy native text requests a zero-size context. */
export function buildPdfPrimitives(scene: PosterDraftScene, pageId: string, resources: PageResourceLease, geometry: PdfPageGeometry, control: PdfControl): { root: Konva.Group; primitives: readonly PdfPrimitive[]; release(): void } {
  if (!scene.pages[pageId] || resources.pageId !== pageId || geometry.pageId !== pageId) throw new Error('PDF 页面图形与资源不匹配');
  const root = new Konva.Group(), primitives: PdfPrimitive[] = [];
  let commands = 0;
  try {
    const background = new Konva.Rect({ ...geometry.contentClipLogicalPx, listening: false });
    setShapePaint(background, geometry.trimLogicalPx, scene.pages[pageId].background, 'transparent', geometry.contentClipLogicalPx); root.add(background);
    const add = (elementId: string, node: Konva.Shape, paths: readonly PathPaint[], ink: Rect, frame: { width: number; height: number },
      origin = { x: 0, y: 0 }, extraReasons: string[] = [], photo?: PdfPrimitive['photo']) => {
      if (!node.isVisible() || node.getAbsoluteOpacity() === 0 || (!photo && !extraReasons.length && !paths.some(path => paintVisible(path.fill) || path.strokeWidth > 0 && paintVisible(path.stroke)))) return;
      if (ink.width === 0 && ink.height === 0) return;
      for (const path of paths) { commands += path.commands.length; if (commands > MAX_PAGE_COMMANDS) throw new RangeError('PDF 单页路径命令超过上限'); }
      const width = Math.max(node instanceof Konva.Text && node.hasStroke() ? node.strokeWidth() : 0, ...paths.filter(path => paintVisible(path.stroke)).map(path => path.strokeWidth));
      const inkLocal = expandStroke(ink, node, width), transform = matrixFor(node, root), reasons = [...extraReasons];
      if (node.hasShadow()) reasons.push('shadow');
      if (paths.some(path => !pdfPaintSupported(path.fill) || path.strokeWidth > 0 && !pdfPaintSupported(path.stroke, true))) reasons.push('unsupported-gradient');
      primitives.push({ elementId, node, transform, opacity: node.getAbsoluteOpacity(), blend: effectiveBlend(node), buffered: node._useBufferCanvas(),
        inkLocal, inkPage: pdfTransformRect(inkLocal, transform), frame, paintOrigin: origin, paths, reasons, ...(photo ? { photo } : {}) });
    };
    add('$background', background, [{ commands: pdfRectPath({ x: 0, y: 0, width: background.width(), height: background.height() }),
      fill: scene.pages[pageId].background, stroke: 'transparent', strokeWidth: 0, fillRule: 'nonzero', order: 'fill-stroke' }],
    { x: 0, y: 0, width: background.width(), height: background.height() }, geometry.trimLogicalPx, geometry.contentClipLogicalPx);
    const visit = (id: string, group: Konva.Group): void => {
      throwIfAborted(control.signal);
      const element = scene.elements[id]; if (!group.isVisible() || group.getAbsoluteOpacity() === 0) return;
      if (element.type === 'group') { for (const child of group.getChildren()) if (child instanceof Konva.Group && child.hasName('poster-element')) visit(child.id(), child); return; }
      const shapes = group.getChildren().filter((node): node is Konva.Shape => node instanceof Konva.Shape && node.name() !== 'hit-area');
      for (const node of shapes) {
        if (node.name() === 'text-background') {
          const rect = node as Konva.Rect;
          if (element.type !== 'text' || !element.background) throw new Error('PDF 文字背景与场景不一致');
          add(id, node, [{ commands: pdfRectPath({ x: 0, y: 0, width: rect.width(), height: rect.height() }, Number(rect.cornerRadius())), fill: element.background.color, stroke: 'transparent', strokeWidth: 0, fillRule: 'nonzero', order: 'fill-stroke' }],
            { x: 0, y: 0, width: rect.width(), height: rect.height() }, element); continue;
        }
        if (element.type === 'text') {
          if ('defaultStyle' in element) {
            const layout = resources.textLayouts.get(id); if (!layout) throw new Error('PDF 文字排版缺失：' + id);
            if (!layout.paths.length) continue;
            add(id, node, layout.paths.map(path => ({ commands: path.commands, fill: element.runs[path.runIndex].style.fill,
              stroke: element.outline?.color ?? 'transparent', strokeWidth: element.outline?.width ?? 0, fillRule: 'nonzero', order: 'stroke-fill' })), layout.inkBounds, element);
          } else add(id, node, [], legacyInk(node as Konva.Text, control), element, undefined, ['legacy-text']);
        } else if (element.type === 'shape') {
          const path = element.kind === 'ellipse' ? ellipsePath(element.width / 2, element.height / 2)
            : element.kind === 'rect' ? pdfRectPath({ x: 0, y: 0, width: element.width, height: element.height }, element.cornerRadius)
            : pointsPath(element.kind === 'line' ? [0, 0, element.width, element.height] : polygonPoints(element.kind, element.width, element.height), element.kind !== 'line');
          add(id, node, [{ commands: path, fill: element.kind === 'line' ? 'transparent' : element.fill, stroke: element.stroke, strokeWidth: element.strokeWidth,
            fillRule: 'nonzero', order: 'fill-stroke' }], node.getSelfRect(), element, { x: node.x(), y: node.y() });
        } else if (element.type === 'path') {
          const modern = 'geometry' in element;
          add(id, node, [{ commands: modern ? pathCommands(element.geometry) : pointsPath(element.points, element.closed),
            fill: modern || element.closed ? element.fill : 'transparent', stroke: element.stroke, strokeWidth: element.strokeWidth,
            fillRule: modern ? element.fillRule : 'nonzero', order: 'fill-stroke' }], modern ? pathBounds(element.geometry) : node.getSelfRect(), element);
        } else if (element.assetId) {
          const asset = scene.assets[element.assetId], source = resources.imageSources.get(id)?.source;
          if (!source) throw new Error('PDF 图片素材缺失：' + id);
          add(id, node, [], node.getSelfRect(), element, undefined, [], { element, source, sourceSizePx: asset, transform: matrixFor(group, root) });
        }
      }
      if (element.type === 'image' && !element.assetId) {
        for (const node of group.find((node: Konva.Node) => node instanceof Konva.Shape && node.name() !== 'hit-area') as Konva.Shape[]) {
          add(id, node, [], node instanceof Konva.Text ? legacyInk(node, control) : node.getSelfRect(), element, undefined, ['placeholder']);
        }
      }
    };
    for (const id of scene.pages[pageId].childIds) { const group = makeElement(scene, id, resources); root.add(group); visit(id, group); }
    return { root, primitives, release() { root.destroy(); } };
  } catch (error) { root.destroy(); throw error; }
}

function fillFor(paint: Paint, primitive: PdfPrimitive, page: PdfPageWriter): PdfFill | undefined {
  if (typeof paint === 'string') { const color = pdfColor(paint); return color.alpha ? { kind: 'solid', ...color } : undefined; }
  if (!pdfPaintSupported(paint)) throw new Error('PDF 未替换不支持的渐变');
  const resolved = resolvePaintGeometry(paint, primitive.frame); if (typeof resolved === 'string') throw new Error('PDF 渐变解析失败');
  const stops = resolved.stops.map(stop => ({ offset: stop.offset, rgb: pdfColor(stop.color).rgb })), origin = primitive.paintOrigin;
  const resource = page.addShading(resolved.kind === 'linear' ? { kind: 'linear', from: [resolved.from[0] - origin.x, resolved.from[1] - origin.y],
    to: [resolved.to[0] - origin.x, resolved.to[1] - origin.y], stops } : { kind: 'radial', center: [resolved.center[0] - origin.x, resolved.center[1] - origin.y], radius: resolved.radius, stops });
  return { kind: 'shading', resource };
}
/** Caller owns page/root clips. Each source graphic scopes its own actual state. */
export async function appendPdfVectorPrimitive(primitive: PdfPrimitive, page: PdfPageWriter, target: PdfGraphics, control: PdfControl): Promise<void> {
  throwIfAborted(control.signal);
  if (primitive.reasons.length || primitive.photo) throw new Error('PDF 图形需要专用渲染路径');
  target.save();
  target.transform(primitive.transform);
  const graphics = primitive.buffered ? page.beginComposite(primitive.inkLocal) : target;
  graphics.useState({ opacity: primitive.buffered ? 1 : primitive.opacity, blend: primitive.buffered ? 'normal' : primitive.blend });
  for (const path of primitive.paths) {
    const fill = fillFor(path.fill, primitive, page);
    let stroke: PdfStroke | undefined;
    if (path.strokeWidth > 0 && typeof path.stroke === 'string') { const color = pdfColor(path.stroke); if (color.alpha) stroke = { color: color.rgb, alpha: color.alpha,
      width: path.strokeWidth, ...strokeStyle(primitive.node) }; }
    await graphics.path(path.commands, { fill, stroke, fillRule: path.fillRule, order: path.order }); throwIfAborted(control.signal);
  }
  if (primitive.buffered) page.endComposite(graphics, { opacity: primitive.opacity, blend: primitive.blend });
  // A failed writer invalidates the page. Let its checkpoint owner roll back;
  // restoring that scope would replace the original capacity/cancellation error.
  target.restore();
}

/** Complete final primitive support, including stroke, measured shadow and a
 * two-output-pixel guard. Multiple leaves may belong to the same element. */
export interface PdfReplacementInk { rectLogicalPx: Rect; elementId: string; reasons: readonly string[] }
interface PlannedReplacement { replacement: RasterReplacement; pixels: Rect; tiles: readonly RasterTileSpec[] }
function growRect(rect: Rect, amount: number): Rect {
  return finiteRect({ x: rect.x - amount, y: rect.y - amount, width: rect.width + amount * 2, height: rect.height + amount * 2 });
}
function touching(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;
}
/** Integer outward rounding precedes merging, so even touching pixel cores have
 * one owner. Off-trim effects are intersected only after their full reach is known. */
export function mergePdfReplacements(candidates: readonly PdfReplacementInk[], geometry: PdfPageGeometry): RasterReplacement[] {
  return replacementResult(mergeReplacementPixels(candidates, geometry), geometry.rasterPixelsPerLogicalPx);
}
interface ReplacementPixels { pixels: Rect; elementIds: Set<string>; reasons: Set<string> }
function addReplacementPixels(merged: ReplacementPixels[], candidate: ReplacementPixels): void {
  let pixels = candidate.pixels;
  const elementIds = new Set(candidate.elementIds), reasons = new Set(candidate.reasons);
  for (let at = 0; at < merged.length;) {
    const previous = merged[at];
    if (!touching(previous.pixels, pixels)) { at++; continue; }
    pixels = pdfUnion(pixels, previous.pixels);
    for (const id of previous.elementIds) elementIds.add(id);
    for (const reason of previous.reasons) reasons.add(reason);
    merged.splice(at, 1); at = 0;
  }
  merged.push({ pixels, elementIds, reasons });
}
function replacementPixels(candidate: PdfReplacementInk, geometry: PdfPageGeometry): ReplacementPixels | undefined {
  const scale = geometry.rasterPixelsPerLogicalPx;
  finiteRect(candidate.rectLogicalPx);
  const clipped = pdfIntersection(candidate.rectLogicalPx, geometry.contentClipLogicalPx); if (!clipped) return;
  return { pixels: pdfPixelEnvelope({ x: clipped.x * scale, y: clipped.y * scale, width: clipped.width * scale, height: clipped.height * scale }),
    elementIds: new Set([candidate.elementId]), reasons: new Set(candidate.reasons) };
}
function mergeReplacementPixels(candidates: readonly PdfReplacementInk[], geometry: PdfPageGeometry): ReplacementPixels[] {
  const merged: ReplacementPixels[] = [];
  for (const candidate of candidates) {
    const pixels = replacementPixels(candidate, geometry); if (pixels) addReplacementPixels(merged, pixels);
  }
  return merged;
}
function replacementResult(merged: ReplacementPixels[], scale: number): RasterReplacement[] {
  if (merged.length > 128) throw new RangeError('PDF 单页替换区域超过 128 个');
  merged.sort((a, b) => a.pixels.y - b.pixels.y || a.pixels.x - b.pixels.x);
  return merged.map(({ pixels, elementIds, reasons }, index) => ({ id: `raster-${index + 1}`,
    rectLogicalPx: { x: pixels.x / scale, y: pixels.y / scale, width: pixels.width / scale, height: pixels.height / scale },
    sourceElementIds: [...elementIds].sort(), reasons: [...reasons].sort() }));
}
export function pdfOpaqueSolidBackground(paint: Paint): boolean { return typeof paint === 'string' && pdfColor(paint).alpha === 1; }
/** Close over complete leaf ink, then merge again until no primitive crosses a
 * replacement edge. Complementary PDF clips are antialiased independently and
 * cannot safely split translucent artwork. The guard keeps interior region
 * edges transparent (or the same opaque page color on both sides).
 *
 * Opaque solid page paint is drawn once underneath vector holes. Any visible
 * translucent/gradient page paint instead makes an existing replacement full
 * page; a page with no unsupported primitive remains entirely vector. */
export function planPdfReplacements(ink: readonly PdfReplacementInk[], geometry: PdfPageGeometry, background: Paint): RasterReplacement[] {
  const opaqueBackground = pdfOpaqueSolidBackground(background), seeds: ReplacementPixels[] = [], remaining: ReplacementPixels[] = [];
  for (const primitive of ink) {
    if (primitive.elementId === '$background' && opaqueBackground) continue;
    const candidate = replacementPixels(primitive, geometry); if (!candidate) continue;
    if (primitive.reasons.length) addReplacementPixels(seeds, candidate); else remaining.push(candidate);
  }
  if (!seeds.length) return [];
  if (!opaqueBackground && paintVisible(background)) {
    addReplacementPixels(seeds, replacementPixels({ elementId: '$background', rectLogicalPx: geometry.contentClipLogicalPx, reasons: ['page-background'] }, geometry)!);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (let at = 0; at < remaining.length;) {
      const primitive = remaining[at];
      if (!seeds.some(region => touching(region.pixels, primitive.pixels))) { at++; continue; }
      addReplacementPixels(seeds, primitive); remaining.splice(at, 1); changed = true;
    }
  }
  // Apply the region-count limit after closure: supported bridges may join an
  // initially large set of disjoint unsupported effects into a single region.
  return replacementResult(seeds, geometry.rasterPixelsPerLogicalPx);
}
function freezeReport<T>(value: T): T {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) freezeReport(child); Object.freeze(value); }
  return value;
}
async function digestRecord(record: unknown, bound: number, control: PdfControl): Promise<string> {
  if (!Number.isSafeInteger(bound) || bound > 8 * 1024 * 1024) throw new RangeError('PDF 文字排版证明超过 8 MiB');
  const reservations: { release(): void }[] = [];
  try {
    reservations.push(control.budget.reserve('scene-json-string', bound));
    const text = JSON.stringify(record);
    if (text.length * 2 > bound) throw new Error('PDF 文字排版证明超出预留空间');
    reservations.push(control.budget.reserve('scene-json-bytes', bound));
    const bytes = new TextEncoder().encode(text);
    if (bytes.length > bound) throw new Error('PDF 文字排版证明编码超出预留空间');
    reservations.push(control.budget.reserve('hash-input-copy', bytes.length));
    const result = await sha256Hex(bytes); throwIfAborted(control.signal); return result;
  } finally { for (const reservation of reservations) reservation.release(); }
}
async function actualLayoutDigest(primitives: readonly PdfPrimitive[], lease: PageResourceLease, shadows: readonly PdfShadowSupport[], control: PdfControl): Promise<string> {
  let digest = await digestRecord(['poster-pdf-layout-1', Konva.version, Konva.legacyTextRendering], 1024, control);
  // Hash a bounded record at a time. This uses actual engine/input identities,
  // never cache readyVersion, which changes when unrelated pages load fonts.
  for (const [id, layout] of lease.textLayouts) {
    digest = await digestRecord([digest, id, layout.engineVersion, layout.inputDigest],
      1024 + 12 * (id.length + layout.engineVersion.length + layout.inputDigest.length), control);
    await control.yieldToEvents(); throwIfAborted(control.signal);
  }
  for (const primitive of primitives) if (primitive.node instanceof Konva.Text) {
    const node = primitive.node, font = node._getContextFont(), lines = node.textArr.map(line => [line.text, line.width, line.lastInParagraph]);
    const agent = typeof navigator === 'undefined' ? 'no-browser' : navigator.userAgent;
    const bound = 4096 + 12 * (primitive.elementId.length + font.length + agent.length + node.text().length) + lines.length * 128;
    digest = await digestRecord([digest, primitive.elementId, agent, font, lines, node.measureSize('M'), primitive.inkLocal,
      node.width(), node.height(), node.align(), node.verticalAlign(), node.lineHeight(), node.padding(), node.letterSpacing()], bound, control);
    await control.yieldToEvents(); throwIfAborted(control.signal);
  }
  for (const shadow of shadows) digest = await digestRecord([digest, shadow], 8192, control);
  return digest;
}

/** Owns the real page lease and source graphics until release. It never mutates
 * the captured document or uses the editor's live layout/resource maps. */
export async function preparePdfPage(input: OwnedPdfInput, pageId: string, original: PdfControl): Promise<PreparedPdfPage> {
  const snapshot = readPdfInputInternal(input);
  if (snapshot.budget !== original.budget) throw new Error('PDF 页面必须使用输入的同一工作预算');
  if (!snapshot.pageIds.includes(pageId)) throw new Error('PDF 页面不在本次选择中：' + pageId);
  throwIfAborted(original.signal);
  const { scene, bytes, settings } = snapshot, geometry = pagePrintGeometry(scene, pageId, settings);
  const lifetime = new AbortController();
  let lease: PageResourceLease | undefined, graphics: ReturnType<typeof buildPdfPrimitives> | undefined;
  let released = false, disposed = false, active = false;
  const dispose = () => {
    if (disposed || active) return;
    disposed = true; original.signal.removeEventListener('abort', onAbort);
    try { graphics?.release(); } finally { graphics = undefined; lease?.release(); lease = undefined; }
  };
  const release = () => {
    if (!released) { released = true; lifetime.abort(new DOMException('PDF 页面已释放', 'AbortError')); }
    dispose();
  };
  const onAbort = () => { lifetime.abort(original.signal.reason); release(); };
  original.signal.addEventListener('abort', onAbort, { once: true });
  const control: PdfControl = { budget: original.budget, signal: lifetime.signal,
    async yieldToEvents() { throwIfAborted(lifetime.signal); await original.yieldToEvents(); throwIfAborted(lifetime.signal); } };
  // An abort during asynchronous preparation must not release a resource still
  // being used by the current operation. Cleanup occurs after that operation.
  active = true;
  try {
    if (original.signal.aborted) onAbort();
    throwIfAborted(control.signal);
    const fontBytes = scene.schemaVersion === 4 ? Object.values(scene.fontSources).reduce((sum, source) => sum + source.byteLength, 0) : 0;
    const fontCopies = control.budget.reserve('source-copy', fontBytes * 3);
    try { lease = await acquirePageResources(scene, bytes, pageId, { signal: control.signal, priority: 'export' }); }
    finally { fontCopies.release(); }
    throwIfAborted(control.signal);
    const issues: PdfIssue[] = [];
    if (scene.schemaVersion === 4) {
      for (const [id, layout] of lease.textLayouts) for (const diagnostic of layout.diagnostics) {
        const code = diagnostic.code === 'missing-glyph' ? 'missing-glyph' : diagnostic.code === 'font-unavailable' || diagnostic.code === 'font-invalid' ? 'font-unavailable'
          : diagnostic.code === 'layout-budget' ? 'budget' : 'text-overflow';
        issues.push({ severity: 'error', code, pageId, elementIds: [id], message: `${id}：${code === 'text-overflow' ? '文字溢出：' : ''}${diagnostic.message}` });
      }
    } else for (const finding of browserTextDiagnostics(scene, pageId, lease.textLayouts)) {
      issues.push({ severity: 'error', code: finding.code, pageId, elementIds: [finding.elementId],
        message: `${finding.elementId}：${finding.code === 'text-overflow' ? '文字溢出：' : ''}${finding.message}` });
    }
    graphics = buildPdfPrimitives(scene, pageId, lease, geometry, control);
    const primitives = graphics.primitives, primitiveInk: PdfReplacementInk[] = [], sources: RasterSourceInk[] = [], shadows: PdfShadowSupport[] = [];
    const sourceDpi: { elementId: string; minimumDpi: number }[] = [], outlined = new Set<string>(), legacy = new Set<string>(), placeholders = new Set<string>(), bleedEdges = new Set<string>();
    const scale = geometry.rasterPixelsPerLogicalPx;
    for (const primitive of primitives) {
      throwIfAborted(control.signal);
      const { node, elementId } = primitive, ink = growRect(primitive.inkPage, 2 / scale);
      const pixels = pdfPixelEnvelope({ x: ink.x * scale, y: ink.y * scale, width: ink.width * scale, height: ink.height * scale });
      let fullInk = ink, shadow: RasterSourceInk['shadow'];
      if (node.hasShadow()) {
        const abs = node.getAbsoluteScale(), blur = node.shadowBlur() * Math.min(Math.abs(abs.x * scale), Math.abs(abs.y * scale));
        const support = await measurePdfShadowSupport(blur, primitive.buffered, control); shadows.push(support);
        shadow = { dx: node.shadowOffsetX() * abs.x * scale, dy: node.shadowOffsetY() * abs.y * scale, halo: support.haloPx };
        fullInk = pdfUnion(ink, growRect({ ...primitive.inkPage, x: primitive.inkPage.x + shadow.dx / scale, y: primitive.inkPage.y + shadow.dy / scale }, (shadow.halo + 2) / scale));
      }
      // These classes have actually needed full source coverage in P2 probes.
      // An ordinary unbuffered axis-aligned solid rectangle does not acquire a
      // spurious page-sized source requirement merely because it is a backdrop.
      const fullSource = elementId !== '$background' && (primitive.buffered || !!primitive.photo || !(node instanceof Konva.Rect)
        || primitive.transform[1] !== 0 || primitive.transform[2] !== 0 || primitive.reasons.includes('unsupported-gradient'));
      sources.push({ elementId, pixels, fullSource, ...(shadow ? { shadow } : {}) });
      primitiveInk.push({ elementId, rectLogicalPx: fullInk, reasons: primitive.reasons });
      if (primitive.reasons.includes('placeholder')) placeholders.add(elementId);
      const element = scene.elements[elementId];
      if (element?.type === 'text') ('defaultStyle' in element ? outlined : legacy).add(elementId);
      if (primitive.photo) {
        const photo = primitive.photo, placement = imagePlacement(photo.element, photo.sourceSizePx);
        const minimumDpi = effectiveSourceDpi(pdfMultiply(geometry.logicalToPdfPt, pdfMultiply(photo.transform, placement.sourcePixelToLocalLogicalPx)));
        sourceDpi.push({ elementId, minimumDpi });
        if (minimumDpi + 1e-8 < settings.rasterDpi) issues.push({ severity: 'warning', code: 'low-source-dpi', pageId, elementIds: [elementId],
          message: `${elementId}：原图有效分辨率约 ${Math.round(minimumDpi)} DPI，低于目标 ${settings.rasterDpi} DPI`, details: { minimumDpi, targetDpi: settings.rasterDpi } });
      }
      if (settings.bleedMm && elementId !== '$background' && pdfIntersection(fullInk, geometry.contentClipLogicalPx)
        && (fullInk.x <= 0 || fullInk.y <= 0 || fullInk.x + fullInk.width >= geometry.trimLogicalPx.width || fullInk.y + fullInk.height >= geometry.trimLogicalPx.height)) bleedEdges.add(elementId);
      await control.yieldToEvents();
    }
    if (placeholders.size) issues.push({ severity: 'warning', code: 'placeholder', pageId, elementIds: [...placeholders], message: '页面含未替换的图片占位图' });
    if (bleedEdges.size) issues.push({ severity: 'warning', code: 'edge-bleed-unverified', pageId, elementIds: [...bleedEdges], message: '背景已延伸到出血区；这些边缘图文的出血覆盖仍需人工检查' });
    const replacements = planPdfReplacements(primitiveInk, geometry, scene.pages[pageId].background), planned: PlannedReplacement[] = [];
    const underlay = replacements.length && pdfOpaqueSolidBackground(scene.pages[pageId].background) ? primitives.find(primitive => primitive.elementId === '$background') : undefined;
    let tileCount = 0, rasterArea = 0;
    for (const [index, replacement] of replacements.entries()) {
      const rect = replacement.rectLogicalPx;
      const pixels = { x: Math.round(rect.x * scale), y: Math.round(rect.y * scale), width: Math.round(rect.width * scale), height: Math.round(rect.height * scale) };
      const clipped = pdfIntersection(rect, geometry.contentClipLogicalPx)!; rasterArea += clipped.width * clipped.height;
      try {
        const tiles = planPdfRasterTiles(replacement.id, pixels, sources, geometry, control.budget); tileCount += tiles.length;
        if (tileCount > 4096) throw new RangeError('PDF 单页栅格瓦片超过 4096 个');
        planned.push({ replacement, pixels, tiles });
      } catch (error) {
        if (error instanceof PdfCapacityError) throw error;
        issues.push({ severity: 'error', code: 'budget', pageId, elementIds: replacement.sourceElementIds, message: error instanceof Error ? error.message : String(error) });
      }
      issues.push({ severity: 'info', code: 'raster-region', pageId, elementIds: replacement.sourceElementIds,
        message: `区域 ${index + 1}：${replacement.reasons.map(reason => RASTER_REASON_LABELS[reason] ?? '需栅格化的效果').join('、')}，将连同相交图形一起栅格化`, details: { widthPixels: pixels.width, heightPixels: pixels.height, dpi: settings.rasterDpi } });
    }
    const rasterAreaFraction = rasterArea / (geometry.contentClipLogicalPx.width * geometry.contentClipLogicalPx.height);
    if (rasterAreaFraction >= 1 - 1e-10) issues.push({ severity: 'warning', code: 'full-page-raster-region', pageId, elementIds: [...new Set(replacements.flatMap(item => item.sourceElementIds))], message: '本页全部出血画面都需要区域栅格化' });
    const report: PdfPagePreflight = freezeReport({ pageId, geometry, issues, sourceDpi, replacements, rasterAreaFraction,
      textMode: outlined.size ? legacy.size ? 'mixed' : 'outlined' : legacy.size ? 'legacy-raster' : 'none' });
    const layoutDigest = await actualLayoutDigest(primitives, lease, shadows, control);
    throwIfAborted(control.signal); active = false;
    return Object.freeze({ report, layoutDigest, release,
      async appendTo(writer: PdfWriter, request: PdfControl): Promise<void> {
        if (released || disposed) throw new DOMException('PDF 页面已释放', 'AbortError');
        if (active) throw new Error('PDF 页面正在渲染');
        if (request.budget !== original.budget) throw new Error('PDF 页面与输出必须共用同一工作预算');
        readPdfInputInternal(input); throwIfAborted(request.signal); throwIfAborted(lifetime.signal);
        const errors = report.issues.filter(issue => issue.severity === 'error');
        if (errors.length) throw new Error(errors.map(issue => issue.message).join('；'));
        active = true;
        const abort = () => lifetime.abort(request.signal.reason);
        request.signal.addEventListener('abort', abort, { once: true });
        const drawing: PdfControl = { signal: lifetime.signal, budget: request.budget,
          async yieldToEvents() { throwIfAborted(lifetime.signal); await request.yieldToEvents(); throwIfAborted(lifetime.signal); } };
        try {
          const page = writer.beginPage(geometry);
          page.save(); await page.clip(pdfRectPath(geometry.bleedBoxPt), 'nonzero');
          page.save(); page.transform(geometry.logicalToPdfPt);
          // A solid opaque underlay also fills the raster guard. Avoid cutting
          // it into independently antialiased complementary clips.
          if (underlay) await appendPdfVectorPrimitive(underlay, page, page, drawing);
          // Closure keeps all other complete primitive support on one side of
          // each hole. Final-scene images are painted later at opacity 1 / Normal.
          await page.clip([ ...pdfRectPath(geometry.contentClipLogicalPx), ...replacements.flatMap(region => pdfRectPath(region.rectLogicalPx)) ], 'evenodd');
          for (const primitive of primitives) {
            throwIfAborted(drawing.signal);
            if (primitive.reasons.length || primitive === underlay) continue;
            if (primitive.photo) {
              page.save(); page.transform(primitive.photo.transform); page.useState({ opacity: primitive.opacity, blend: primitive.blend });
              await appendPdfPhoto({ ...primitive.photo, photoQuality: settings.photoQuality }, page, page, drawing);
              page.restore();
            } else await appendPdfVectorPrimitive(primitive, page, page, drawing);
            await drawing.yieldToEvents();
          }
          page.restore();
          for (const region of planned) await appendPdfRasterRegion({ scene, pageId, resources: lease!, geometry }, region.pixels, region.tiles, page, drawing);
          page.restore(); page.useState({ opacity: 1, blend: 'normal' });
          for (const [x1, y1, x2, y2] of geometry.cropMarkSegmentsPt) await page.path([{ type: 'M', values: [x1, y1] }, { type: 'L', values: [x2, y2] }],
            { stroke: { color: [0, 0, 0], alpha: 1, width: PDF_CROP_MARK_WIDTH_PT, cap: 'butt', join: 'miter', miterLimit: 10 }, fillRule: 'nonzero', order: 'fill-stroke' });
          throwIfAborted(drawing.signal); page.end();
        } finally { request.signal.removeEventListener('abort', abort); active = false; if (released || lifetime.signal.aborted) { released = true; dispose(); } }
      },
    });
  } catch (error) { active = false; release(); throw error; }
}
