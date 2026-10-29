import Konva from 'konva';
import { stringToArray } from 'konva/lib/shapes/Text.js';
import { effectivePageSize, fontFamilyFor, type PosterDraftScene, type LocalAssetBytes, type TextElement, type TextLayout, type ShapeStyle, type ImageElement, type ElementBase } from '@unidocs/doctype-poster';
import type { LegacyText } from './legacy-types.js';
import { makeV4Text, makeV4Path, paintV4Shape } from './render-v4.js';
import { compositeOperation, setShapePaint } from './paint-render.js';
import { inspectImageImport, validateImageHeader } from './image-header.js';
import { missingTextGlyphs, textFontsReady, fontReadyVersion, visiblePageElements } from './font-resources.js';
import { acquirePageResources, reserveImagePixels, reserveScratchPixels, throwIfAborted, withImageDecode, type PageResourceLease, type ResourceOptions } from './page-resources.js';
export { prepareFonts, embeddedFontSources, textFontIds, pageFontIds } from './font-resources.js';
export { acquirePageResources, pageResourceKey, validateAssets, ResourceBudgetError, isResourceBudgetError, resourceUsage, releaseUnusedPageResources, adjustPixels, type PageResourceLease } from './page-resources.js';

/** An empty legacy map remains useful for text-only renderer tests. Images require a lease. */
export type ImageCache = ReadonlyMap<string, HTMLImageElement>;
type RenderResources = PageResourceLease | ImageCache;
export function pageElementSet(scene: PosterDraftScene, pageId?: string): Set<string> {
  const result = new Set<string>();
  const visit = (id: string) => { result.add(id); const element = scene.elements[id]; if (element.type === 'group') element.childIds.forEach(visit); };
  for (const id of pageId === undefined ? scene.pageOrder : [pageId]) { if (!scene.pages[id]) throw new Error('页面不存在'); scene.pages[id].childIds.forEach(visit); }
  return result;
}
export function missingGlyphs(scene: PosterDraftScene, pageId?: string, layouts?: ReadonlyMap<string, TextLayout>): string[] {
  if (scene.schemaVersion === 4) return browserTextDiagnostics(scene, pageId, layouts).filter(item => item.code === 'missing-glyph').map(item => item.message);
  const missing = new Set<string>();
  for (const { element } of visiblePageElements(scene, pageId)) if (element.type === 'text' && !('defaultStyle' in element) && textFontsReady(element)) for (const character of missingTextGlyphs(element)) missing.add(character);
  return [...missing];
}

export function textConfig(scene: PosterDraftScene, element: LegacyText): Konva.TextConfig {
  return { width: element.width, height: element.height, listening: false, text: element.text,
    fontFamily: fontFamilyFor(element.fontId), fontSize: element.fontSize,
    fontStyle: [element.italic ? 'italic' : '', scene.fonts[element.fontId]?.weight === 700 ? 'bold' : 'normal'].filter(Boolean).join(' '),
    textDecoration: [element.underline ? 'underline' : '', element.strikethrough ? 'line-through' : ''].filter(Boolean).join(' '),
    fill: element.fill, lineHeight: element.lineHeight, letterSpacing: element.letterSpacing, align: element.align,
    stroke: element.outline?.color ?? undefined, strokeWidth: element.outline?.width ?? 0, fillAfterStrokeEnabled: true,
    verticalAlign: element.verticalAlign, wrap: 'word', ellipsis: false };
}

/** Konva 10.3.1 paints tracked text per stringToArray segment, without inter-
 * segment kerning. Use those same advances for wrapping and alignment instead
 * of measuring the whole string with kerning. Retain its trailing-gap convention. */
export class PosterText extends Konva.Text {
  override _getTextWidth(text: string): number {
    const spacing = this.letterSpacing();
    return spacing === 0 ? super._getTextWidth(text)
      : stringToArray(text).reduce((width, character) => width + this.measureSize(character).width + spacing, 0);
  }
}

export function polygonPoints(kind: ShapeStyle['kind'], width: number, height: number): number[] {
  if (kind === 'triangle') return [width / 2, 0, width, height, 0, height];
  if (kind === 'diamond') return [width / 2, 0, width, height / 2, width / 2, height, 0, height / 2];
  if (kind === 'arrow') return [0, height * .3, width * .6, height * .3, width * .6, 0, width, height / 2, width * .6, height, width * .6, height * .7, 0, height * .7];
  if (kind === 'star') return Array.from({ length: 10 }, (_, index) => {
    const angle = -Math.PI / 2 + index * Math.PI / 5, radius = index % 2 ? .22 : .5;
    return [width / 2 + Math.cos(angle) * width * radius, height / 2 + Math.sin(angle) * height * radius];
  }).flat();
  return [];
}

function applyShadow(node: Konva.Shape, shadow: ElementBase['shadow']): void {
  if (!shadow) return;
  node.setAttrs({ shadowColor: shadow.color, shadowBlur: shadow.blur, shadowOffsetX: shadow.offsetX, shadowOffsetY: shadow.offsetY, shadowOpacity: 1 });
}

export function imageMaskRadius(width: number, height: number): number { return Math.min(width, height) * .12; }
function traceImageMask(context: Konva.Context, mask: ImageElement['mask'], width: number, height: number): void {
  context.beginPath();
  if (mask === 'ellipse') context.ellipse(width / 2, height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
  else if (mask === 'rounded') context.roundRect(0, 0, width, height, imageMaskRadius(width, height));
  else if (mask === 'diamond' || mask === 'triangle' || mask === 'star') {
    const points = polygonPoints(mask, width, height); context.moveTo(points[0], points[1]);
    for (let index = 2; index < points.length; index += 2) context.lineTo(points[index], points[index + 1]);
  }
  else context.rect(0, 0, width, height);
  context.closePath();
}
function imageMaskShape(element: ImageElement, attrs: Konva.ShapeConfig = {}): Konva.Shape {
  return new Konva.Shape({ width: element.width, height: element.height, listening: false, ...attrs,
    sceneFunc: (context, shape) => { traceImageMask(context, element.mask, element.width, element.height); context.fillStrokeShape(shape); } });
}

export function applyElementNodeProps(group: Konva.Group, scene: PosterDraftScene, id: string): void {
  const element = scene.elements[id], transform = new Konva.Transform([...element.transform]).decompose();
  group.setAttrs({ id, ...transform, width: element.width, height: element.height, opacity: element.opacity, visible: !element.hidden, name: 'poster-element', globalCompositeOperation: 'blendMode' in element ? compositeOperation(element.blendMode) : 'source-over' });
}
export function makeElement(scene: PosterDraftScene, id: string, resources: RenderResources, options: { children?: boolean } = {}): Konva.Group {
  const element = scene.elements[id], group = new Konva.Group();
  applyElementNodeProps(group, scene, id);
  const size = { width: element.width, height: element.height, listening: false };
  if (element.type === 'group') {
    if (options.children !== false) for (const child of element.childIds) group.add(makeElement(scene, child, resources));
  } else if (element.type === 'text') {
    if (element.background) {
      const { color, padding, cornerRadius } = element.background;
      group.add(new Konva.Rect({ x: -padding, y: -padding, width: element.width + padding * 2, height: element.height + padding * 2,
        fill: color, cornerRadius: Math.min(cornerRadius, (element.width + padding * 2) / 2, (element.height + padding * 2) / 2), listening: false, name: 'text-background' }));
    }
    if ('defaultStyle' in element) {
      try { if (!('visibleElementIds' in resources) || resources.visibleElementIds.has(id)) group.add(makeV4Text(element, 'textLayouts' in resources ? resources.textLayouts.get(id) : undefined)); }
      catch (error) { throw new Error(`${id}：${error instanceof Error ? error.message : String(error)}`); }
    } else group.add(new PosterText(textConfig(scene, element)));
  } else if (element.type === 'shape') {
    const style = { ...size, fill: typeof element.fill === 'string' ? element.fill : '#000000', stroke: typeof element.stroke === 'string' ? element.stroke : '#000000', strokeWidth: element.strokeWidth };
    if (element.kind === 'ellipse') group.add(new Konva.Ellipse({ ...style, x: element.width / 2, y: element.height / 2, radiusX: element.width / 2, radiusY: element.height / 2 }));
    else if (element.kind === 'line') group.add(new Konva.Line({ ...style, points: [0, 0, element.width, element.height] }));
    else if (element.kind === 'rect') group.add(new Konva.Rect({ ...style, cornerRadius: element.cornerRadius }));
    else group.add(new Konva.Line({ ...style, points: polygonPoints(element.kind, element.width, element.height), closed: true }));
    if ('blendMode' in element) for (const node of group.getChildren()) if (node instanceof Konva.Shape) paintV4Shape(node, element);
  } else if (element.type === 'path' && 'geometry' in element) {
    group.add(makeV4Path(element));
  } else if (element.type === 'path') {
    group.add(new Konva.Line({ ...size, points: element.points, stroke: element.stroke, strokeWidth: element.strokeWidth, fill: element.closed ? element.fill : 'transparent', closed: element.closed, lineCap: 'round', lineJoin: 'round' }));
  } else if (element.assetId) {
    const asset = scene.assets[element.assetId];
    const source = 'imageSources' in resources ? resources.imageSources.get(id)?.source : undefined;
    if (source) {
      if (element.mask && element.mask !== 'rect') {
        const scale = element.fit === 'contain' ? Math.min(element.width / asset.width, element.height / asset.height) : element.width / (element.crop.width * asset.width);
        const x = element.fit === 'contain' ? (element.width - asset.width * scale) / 2 : -element.crop.x * asset.width * scale;
        const y = element.fit === 'contain' ? (element.height - asset.height * scale) / 2 : -element.crop.y * asset.height * scale;
        // Pattern fills cast a shadow from the masked alpha silhouette. Clipping a
        // normal Image node would also clip away the shadow outside the frame.
        const masked = imageMaskShape(element, { fillPatternRepeat: 'no-repeat', fillPatternScaleX: scale, fillPatternScaleY: scale, fillPatternX: x, fillPatternY: y });
        // The typed setter supports canvases returned by image adjustments;
        // Konva's constructor configuration type only lists HTMLImageElement.
        masked.fillPatternImage(source); group.add(masked);
      } else if (element.fit === 'contain') {
        const scale = Math.min(element.width / asset.width, element.height / asset.height);
        group.add(new Konva.Image({ image: source, width: asset.width * scale, height: asset.height * scale, x: (element.width - asset.width * scale) / 2, y: (element.height - asset.height * scale) / 2, listening: false }));
      } else group.add(new Konva.Image({ ...size, image: source, crop: { x: element.crop.x * asset.width, y: element.crop.y * asset.height, width: element.crop.width * asset.width, height: element.crop.height * asset.height } }));
    } else if ('visibleElementIds' in resources ? resources.visibleElementIds.has(id) : !element.hidden && element.opacity !== 0) throw new Error('图片渲染资源尚未就绪：' + id);
  } else {
    if (element.shadow) group.add(imageMaskShape(element, { fill: '#e8aa70' }));
    const illustration = new Konva.Group({ clipFunc: context => traceImageMask(context, element.mask, element.width, element.height), listening: false });
    illustration.add(new Konva.Rect({ ...size, fill: '#e8aa70' }));
    illustration.add(new Konva.Circle({ x: element.width * .7, y: element.height * .34, radius: Math.min(element.width, element.height) * .23, fill: '#f8de8c', listening: false }));
    illustration.add(new Konva.Ellipse({ x: element.width * .32, y: element.height * .76, radiusX: element.width * .42, radiusY: element.height * .45, rotation: -25, fill: '#6b7554', listening: false }));
    illustration.add(new Konva.Ellipse({ x: element.width * .72, y: element.height * .87, radiusX: element.width * .32, radiusY: element.height * .44, rotation: 25, fill: '#bb573c', listening: false }));
    if (scene.schemaVersion !== 4) illustration.add(new Konva.Text({ x: 18, y: element.height - 48, width: element.width - 36, text: '双击替换主视觉 · 图片占位', fontFamily: 'Noto Sans SC', fontSize: 18, fill: '#fff7e7', align: 'center', listening: false }));
    group.add(illustration);
  }
  // Text shadows belong to the glyphs, so highlighting remains a flat background.
  if (element.type !== 'group') for (const node of group.getChildren()) if (node instanceof Konva.Shape && node.name() !== 'text-background') applyShadow(node, element.shadow);
  // A transparent hit area makes whitespace in text boxes selectable.
  const hitArea = new Konva.Rect({ width: element.width, height: element.height, fill: 'rgba(0,0,0,0)', name: 'hit-area' });
  group.add(hitArea);
  // Group whitespace is draggable, while children must receive double-clicks and
  // explicit part editing. A topmost group hit area would intercept every child.
  if (element.type === 'group') hitArea.moveToBottom();
  return group;
}

/** Replace this element's visuals while preserving child groups and handlers. */
export function replaceElementVisuals(group: Konva.Group, scene: PosterDraftScene, id: string, resources: RenderResources): void {
  const replacement = makeElement(scene, id, resources, { children: false });
  for (const node of [...group.getChildren()]) if (!node.hasName('poster-element')) node.destroy();
  for (const node of [...replacement.getChildren()]) node.moveTo(group);
  group.getChildren().find(node => node.hasName('hit-area'))?.moveToBottom(); replacement.destroy();
}
export function renderScene(stage: Konva.Stage, scene: PosterDraftScene, resources: RenderResources, pageId = scene.pageOrder[0]): Konva.Layer {
  stage.destroyChildren();
  const layer = new Konva.Layer();
  const page = scene.pages[pageId], size = effectivePageSize(scene, pageId);
  const background = new Konva.Rect({ width: size.width, height: size.height, listening: false });
  setShapePaint(background, size, page.background); layer.add(background);
  for (const id of page.childIds) layer.add(makeElement(scene, id, resources));
  stage.add(layer); layer.draw(); return layer;
}

export function textOverflows(scene: PosterDraftScene, pageId?: string, layouts?: ReadonlyMap<string, TextLayout>): string[] {
  if (scene.schemaVersion === 4) return browserTextDiagnostics(scene, pageId, layouts).filter(item => item.code === 'text-overflow').map(item => item.elementId);
  return visiblePageElements(scene, pageId).flatMap(({id, element: e}) => {
    if (e.type !== 'text' || 'defaultStyle' in e || !textFontsReady(e)) return [];
    const overflow = measureTextOverflow(scene, e);
    return overflow.horizontal || overflow.vertical ? [id] : [];
  });
}

export interface PreparedTextMeasurement { horizontal: boolean; vertical: boolean; requiredHeight: number }
const textMeasurements = new Map<string, PreparedTextMeasurement>();
/** Requires the same prepared bundled fonts used by the renderer. */
export function measurePreparedText(scene: PosterDraftScene, element: TextElement, layout?: TextLayout): PreparedTextMeasurement {
  if ('defaultStyle' in element) {
    if (!layout) throw new Error('v4 文字排版资源尚未就绪');
    return { horizontal: layout.diagnostics.some(item => ['overflow-horizontal', 'arc-overflow', 'arc-newline'].includes(item.code)), vertical: layout.diagnostics.some(item => item.code === 'overflow-vertical'), requiredHeight: layout.logicalBounds.height };
  }
  if (!textFontsReady(element)) throw new Error('字体尚未就绪，暂时无法完成浏览器文字检查');
  return { ...measureTextOverflow(scene, element) };
}
function measureTextOverflow(scene: PosterDraftScene, element: LegacyText): PreparedTextMeasurement {
  const font = scene.fonts[element.fontId];
  const key = JSON.stringify([fontReadyVersion(), element.fontId, (font && 'digest' in font ? font.digest : ''), element.text, element.width, element.height, element.fontSize, element.italic, element.lineHeight, element.letterSpacing, element.align]);
  const cached = textMeasurements.get(key); if (cached) { textMeasurements.delete(key); textMeasurements.set(key, cached); return cached; }
  const { height: _height, ...config } = textConfig(scene, element);
  const measure = new PosterText(config);
  try {
    // Konva can omit an entire word/paragraph when even one glyph cannot fit.
    // Measuring height alone then reports zero lines and misses the lost text.
    // Its wrapping trims whitespace, so compare the remaining visible content.
    const content = (text: string) => text.replace(/\s/gu, '');
    const horizontal = content(measure.textArr.map(line => line.text).join('')) !== content(element.text)
      || measure.textArr.some(line => {
        if (!element.letterSpacing) return line.width > element.width + .1;
        // Konva includes a trailing gap in line.width and uses it for alignment,
        // but paints tracked text one grapheme at a time. Inspect those actual
        // advance intervals: negative spacing can move the next glyph left, and
        // the final glyph still needs its full width even when the gap is negative.
        let x = element.align === 'center' ? (element.width - line.width) / 2 : element.align === 'right' ? element.width - line.width : 0;
        for (const character of stringToArray(line.text)) {
          const width = measure.measureSize(character).width;
          if (!/^\s+$/u.test(character) && (x < -.1 || x + width > element.width + .1)) return true;
          x += width + element.letterSpacing;
        }
        return false;
      });
    const result = { horizontal, vertical: measure.height() > element.height + .1, requiredHeight: measure.height() };
    textMeasurements.set(key, result); if (textMeasurements.size > 2048) textMeasurements.delete(textMeasurements.keys().next().value!);
    return result;
  } finally { measure.destroy(); }
}

export interface BrowserTextDiagnostic {
  code: 'text-overflow' | 'missing-glyph';
  elementId: string;
  pageId: string;
  message: string;
}

/** Measure the same loaded fonts and wrapped text that the canvas/export renderer uses. */
export function browserTextDiagnostics(scene: PosterDraftScene, selectedPageId?: string, layouts?: ReadonlyMap<string, TextLayout>): BrowserTextDiagnostic[] {
  const findings: BrowserTextDiagnostic[] = [];
  for (const {pageId, id: elementId, element} of visiblePageElements(scene, selectedPageId)) {
    if (element.type !== 'text') continue;
    if ('defaultStyle' in element) {
      const layout = layouts?.get(elementId); if (!layout) throw new Error(`文字排版资源尚未就绪：${elementId}`);
      for (const code of ['missing-glyph', 'text-overflow'] as const) {
        const messages = layout.diagnostics.filter(diagnostic => (diagnostic.code === 'missing-glyph' ? 'missing-glyph' : 'text-overflow') === code).map(diagnostic => diagnostic.message);
        if (messages.length) findings.push({ code, elementId, pageId, message: [...new Set(messages)].join('；') });
      }
      continue;
    }
    if (!textFontsReady(element)) throw new Error('字体尚未就绪，暂时无法完成浏览器文字检查');
    const missing = missingTextGlyphs(element);
    if (missing.length) findings.push({ code: 'missing-glyph', elementId, pageId, message: `字体缺少字符：${missing.slice(0, 12).join(' ')}${missing.length > 12 ? '…' : ''}；替换字符或字体后才能导出` });
    // Fallback system fonts cannot provide authoritative layout for missing glyphs.
    if (missing.length) continue;
    const overflow = measureTextOverflow(scene, element);
    if (overflow.horizontal || overflow.vertical) findings.push({ code: 'text-overflow', elementId, pageId,
      message: overflow.horizontal ? '文字横向超出或无法排入文本框；调整文本框、字号、字距或对齐后才能导出' : '文字高度超出文本框；扩大文本框或减小字号后才能导出' });
  }
  return findings;
}

export interface RasterExportOptions { quality?: number }
export async function exportRaster(scene: PosterDraftScene, bytes: LocalAssetBytes, format: 'png' | 'jpeg', multiplier = 1, pageId = scene.pageOrder[0], options: RasterExportOptions = {}): Promise<Uint8Array> {
  // Resource loading crosses awaits. Keep geometry, contents and bytes from the
  // same owned input even if a public scene is modified in place while loading.
  const exportScene = structuredClone(scene), exportBytes = Object.fromEntries(Object.entries(bytes).map(([id, value]) => [id, new Uint8Array(value)]));
  const size = effectivePageSize(exportScene, pageId);
  const quality = options.quality === undefined ? .94 : options.quality;
  if (typeof quality !== 'number' || !Number.isFinite(quality) || quality < .1 || quality > 1) throw new Error('JPEG 质量需要介于 10% 和 100%');
  if (![1, 2].includes(multiplier) || size.width * size.height * multiplier ** 2 > 16_000_000) throw new Error('导出最多 1600 万像素，请选择 1× 或缩小页面');
  const resources = await acquirePageResources(exportScene, exportBytes, pageId, { priority: 'export' });
  let stage: Konva.Stage | undefined, canvas: HTMLCanvasElement | undefined, releaseScratch: (() => void) | undefined;
  try {
    const missing = missingGlyphs(exportScene, pageId, resources.textLayouts);
    if (missing.length) throw new Error('所选字体不支持这些字符：' + missing.slice(0, 12).join(' ') + '。请打开设计检查，定位并更换字体或字符后导出。');
    if (textOverflows(exportScene, pageId, resources.textLayouts).length) throw new Error('存在溢出的文字，请扩大文本框或减小字号再导出');
    releaseScratch = reserveScratchPixels(size.width * size.height * multiplier ** 2);
    stage = new Konva.Stage({ container: document.createElement('div'), width: size.width, height: size.height });
    if (format === 'jpeg' && exportScene.pages[pageId].background === 'transparent') exportScene.pages[pageId].background = '#ffffff';
    renderScene(stage, exportScene, resources, pageId);
    canvas = stage.toCanvas({ x: 0, y: 0, width: size.width, height: size.height, pixelRatio: multiplier });
    const blob = await new Promise<Blob>((resolve, reject) => canvas!.toBlob(value => value ? resolve(value) : reject(new Error('图像编码失败')), 'image/' + format, quality));
    if (blob.size > 16 * 1024 * 1024) throw new Error('导出超过 16 MiB，请改用 JPEG 或降低倍率');
    return new Uint8Array(await blob.arrayBuffer());
  } finally { if (canvas) { canvas.width = 0; canvas.height = 0; } stage?.destroy(); releaseScratch?.(); resources.release(); }
}

export type UploadMediaType = 'image/png' | 'image/jpeg' | 'image/webp';
export interface UploadOptions { strategy?: 'preserve' | 'normalize'; mediaType?: UploadMediaType; quality?: number; maxDimension?: number; signal?: AbortSignal }
export class UploadNormalizationRequiredError extends Error { override name = 'UploadNormalizationRequiredError'; constructor(readonly reasons: readonly string[]) { super(reasons.join('；')); } }
export const isUploadNormalizationRequiredError = (error: unknown): error is UploadNormalizationRequiredError => error instanceof UploadNormalizationRequiredError;
export async function normalizeUpload(file: File, options: UploadOptions = {}): Promise<{ bytes: Uint8Array; width: number; height: number; mediaType: UploadMediaType; byteLength: number }> {
  const { strategy = 'preserve', mediaType = 'image/png', quality = .9, maxDimension = 4096, signal } = options;
  if (!['preserve', 'normalize'].includes(strategy)) throw new Error('上传图片处理策略无效');
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !['image/png', 'image/jpeg', 'image/webp'].includes(mediaType)) throw new Error('请选择 PNG、JPEG 或 WebP 图片');
  if (!Number.isFinite(quality) || quality < .1 || quality > 1) throw new Error('图片质量需要介于 10% 和 100%');
  if (!Number.isInteger(maxDimension) || maxDimension < 1 || maxDimension > 4096) throw new Error('图片最大边长需要介于 1 和 4096');
  if (file.size > 5 * 1024 * 1024) throw new Error('单张图片不能超过 5 MiB');
  throwIfAborted(signal);
  const original = new Uint8Array(await file.arrayBuffer()), expected = inspectImageImport(original, file.type);
  if (strategy === 'preserve' && expected.normalizationReasons.length) throw new UploadNormalizationRequiredError(expected.normalizationReasons);
  const releaseImage = reserveImagePixels(expected.width * expected.height);
  let bitmap: ImageBitmap | undefined, canvas: HTMLCanvasElement | undefined, releaseScratch: (() => void) | undefined;
  try {
    bitmap = await withImageDecode(() => createImageBitmap(file, { imageOrientation: 'from-image', colorSpaceConversion: 'default' }), { signal });
    throwIfAborted(signal);
    if (bitmap.width !== expected.width || bitmap.height !== expected.height) throw new Error('图片解码尺寸与头信息不一致');
    if (strategy === 'preserve') return { bytes: original, width: bitmap.width, height: bitmap.height, mediaType: file.type as UploadMediaType, byteLength: original.length };
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
    releaseScratch = reserveScratchPixels(width * height); canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d', { colorSpace: 'srgb' }); if (!context) throw new Error('浏览器不支持画布');
    if (mediaType === 'image/jpeg') { context.fillStyle = '#ffffff'; context.fillRect(0, 0, width, height); }
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob>((resolve, reject) => canvas!.toBlob(value => value ? resolve(value) : reject(new Error('图片编码失败')), mediaType, quality));
    throwIfAborted(signal);
    if (blob.type !== mediaType) throw new Error('浏览器不支持所选图片格式');
    if (blob.size > 5 * 1024 * 1024) throw new Error('处理后图片超过 5 MiB，请缩小尺寸或降低质量');
    const content = new Uint8Array(await blob.arrayBuffer()); validateImageHeader(content, mediaType, { width, height });
    return { bytes: content, width, height, mediaType, byteLength: content.length };
  } finally { bitmap?.close(); if (canvas) { canvas.width = 0; canvas.height = 0; } releaseScratch?.(); releaseImage(); }
}
