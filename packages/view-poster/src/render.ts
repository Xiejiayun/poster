import Konva from 'konva';
import { stringToArray } from 'konva/lib/shapes/Text.js';
import { BUILTIN_FONTS, fontFallbackId, fontFamilyFor, parentIdOf, type PosterDraftScene, type LocalAssetBytes, type TextElement, type ShapeStyle, type ImageElement, type ElementBase } from '@unidocs/doctype-poster';
import { validateImageHeader } from './image-header.js';
import { BUILTIN_FONT_ASSETS } from './font-assets.js';

export type ImageCache = Map<string, HTMLImageElement>;
const fontLoads = new Map<string, Promise<void>>();
const fontCharacters = new Map<string, Set<number>>();
const fontSources = new Map<string, string>();
export function embeddedFontSources(): ReadonlyMap<string, string> { return fontSources; }
export function pageElementSet(scene: PosterDraftScene, pageId?: string): Set<string> {
  const result = new Set<string>();
  const visit = (id: string) => { result.add(id); const element = scene.elements[id]; if (element.type === 'group') element.childIds.forEach(visit); };
  for (const id of pageId === undefined ? scene.pageOrder : [pageId]) {
    if (!scene.pages[id]) throw new Error('页面不存在');
    scene.pages[id].childIds.forEach(visit);
  }
  return result;
}
function visible(scene: PosterDraftScene, id: string): boolean {
  for (let current: string | null = id; current && scene.elements[current]; current = parentIdOf(scene, current)) {
    if (scene.elements[current].hidden || scene.elements[current].opacity === 0) return false;
  }
  return true;
}
export async function prepareFonts(): Promise<void> {
  for (const [fontId, asset] of Object.entries(BUILTIN_FONT_ASSETS)) {
    const font = BUILTIN_FONTS[fontId], path = `./${asset.module}`;
    if (!fontLoads.has(fontId)) fontLoads.set(fontId, (async () => {
      const module = await import(/* @vite-ignore */ path);
      const bytes = Uint8Array.from(atob(module.base64), character => character.charCodeAt(0));
      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
      if (digest !== font.digest) throw new Error(`内置字体校验失败：${font.family}，请重新构建 View`);
      const face = await new FontFace(font.family, bytes.buffer, { weight: String(font.weight), style: font.style }).load();
      document.fonts.add(face);
      fontCharacters.set(fontId, new Set(module.characters));
      fontSources.set(fontId, module.base64);
    })());
    const load = fontLoads.get(fontId)!;
    try { await load; } catch (error) { if (fontLoads.get(fontId) === load) fontLoads.delete(fontId); throw error; }
  }
}

/** Include Noto in self-contained exports only when the primary family lacks a used glyph. */
export function textFontIds(element: TextElement): string[] {
  const covered = fontCharacters.get(element.fontId), fallbackId = fontFallbackId(element.fontId);
  if (!covered) throw new Error('请先等待内置字体加载完成');
  return fallbackId !== element.fontId && [...element.text].some(character => !/\s/u.test(character) && !covered.has(character.codePointAt(0)!))
    ? [element.fontId, fallbackId] : [element.fontId];
}

export function pageFontIds(scene: PosterDraftScene, pageId: string): Set<string> {
  const result = new Set<string>();
  for (const id of pageElementSet(scene, pageId)) {
    const element = scene.elements[id]; if (!visible(scene, id)) continue;
    if (element.type === 'text') textFontIds(element).forEach(fontId => result.add(fontId));
    if (element.type === 'image' && !element.assetId) result.add('noto-regular');
  }
  return result;
}

export function missingGlyphs(scene: PosterDraftScene, pageId?: string): string[] {
  const missing = new Set<string>();
  const included = pageElementSet(scene, pageId);
  for (const [id, element] of Object.entries(scene.elements)) {
    if (element.type !== 'text' || !included.has(id) || !visible(scene, id)) continue;
    for (const character of missingTextGlyphs(element)) missing.add(character);
  }
  return [...missing];
}

function missingTextGlyphs(element: TextElement): string[] {
  const covered = fontCharacters.get(element.fontId), fallback = fontCharacters.get(fontFallbackId(element.fontId));
  return [...new Set([...element.text].filter(character => !/\s/u.test(character) && !covered?.has(character.codePointAt(0)!) && !fallback?.has(character.codePointAt(0)!)))];
}

export async function prepareImages(scene: PosterDraftScene, bytes: LocalAssetBytes, pageId?: string): Promise<ImageCache> {
  const result: ImageCache = new Map();
  const included = pageElementSet(scene, pageId);
  const used = new Set([...included].flatMap(id => { const e = scene.elements[id]; return e.type === 'image' && e.assetId && visible(scene, id) ? [e.assetId] : []; }));
  await Promise.all(Object.entries(scene.assets).filter(([id]) => used.has(id)).map(async ([id, asset]) => {
    const content = bytes[id];
    if (!content || content.byteLength !== asset.byteLength) throw new Error(`图片素材缺失：${id}`);
    validateImageHeader(content, asset.mediaType, asset);
    const url = URL.createObjectURL(new Blob([Uint8Array.from(content)], { type: asset.mediaType }));
    try {
      const image = new Image(); image.src = url; await image.decode();
      if (image.naturalWidth !== asset.width || image.naturalHeight !== asset.height) throw new Error(`图片尺寸不匹配：${id}`);
      result.set(id, image);
    } finally { URL.revokeObjectURL(url); }
  }));
  return result;
}

export function textConfig(scene: PosterDraftScene, element: TextElement): Konva.TextConfig {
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

/** Shared pixel math keeps image adjustments identical in canvas, SVG and PDF. */
export function adjustPixels(data: Uint8ClampedArray, adjustments: NonNullable<ImageElement['adjustments']>): void {
  const saturation = adjustments.grayscale ? 0 : 1 + adjustments.saturation;
  const contrast = (1 + adjustments.contrast / 100) ** 2, brightness = adjustments.brightness * 255;
  for (let index = 0; index < data.length; index += 4) {
    const gray = .2126 * data[index] + .7152 * data[index + 1] + .0722 * data[index + 2];
    for (let channel = 0; channel < 3; channel++) data[index + channel] = ((gray + (data[index + channel] - gray) * saturation) - 127.5) * contrast + 127.5 + brightness;
  }
}

export function adjustedImage(image: HTMLImageElement, adjustments?: ImageElement['adjustments']): HTMLImageElement | HTMLCanvasElement {
  if (!adjustments || (!adjustments.brightness && !adjustments.contrast && !adjustments.saturation && !adjustments.grayscale)) return image;
  const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d', { colorSpace: 'srgb' }); if (!context) throw new Error('浏览器不支持画布');
  context.drawImage(image, 0, 0); const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  adjustPixels(pixels.data, adjustments); context.putImageData(pixels, 0, 0); return canvas;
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

export function makeElement(scene: PosterDraftScene, id: string, images: ImageCache): Konva.Group {
  const element = scene.elements[id];
  const transform = new Konva.Transform([...element.transform]).decompose();
  const group = new Konva.Group({ id, ...transform, width: element.width, height: element.height, opacity: element.opacity, visible: !element.hidden, name: 'poster-element' });
  const size = { width: element.width, height: element.height, listening: false };
  if (element.type === 'group') {
    for (const child of element.childIds) group.add(makeElement(scene, child, images));
  } else if (element.type === 'text') {
    if (element.background) {
      const { color, padding, cornerRadius } = element.background;
      group.add(new Konva.Rect({ x: -padding, y: -padding, width: element.width + padding * 2, height: element.height + padding * 2,
        fill: color, cornerRadius: Math.min(cornerRadius, (element.width + padding * 2) / 2, (element.height + padding * 2) / 2), listening: false, name: 'text-background' }));
    }
    group.add(new PosterText(textConfig(scene, element)));
  } else if (element.type === 'shape') {
    const style = { ...size, fill: element.fill, stroke: element.stroke, strokeWidth: element.strokeWidth };
    if (element.kind === 'ellipse') group.add(new Konva.Ellipse({ ...style, x: element.width / 2, y: element.height / 2, radiusX: element.width / 2, radiusY: element.height / 2 }));
    else if (element.kind === 'line') group.add(new Konva.Line({ ...style, points: [0, 0, element.width, element.height] }));
    else if (element.kind === 'rect') group.add(new Konva.Rect({ ...style, cornerRadius: element.cornerRadius }));
    else group.add(new Konva.Line({ ...style, points: polygonPoints(element.kind, element.width, element.height), closed: true }));
  } else if (element.type === 'path') {
    group.add(new Konva.Line({ ...size, points: element.points, stroke: element.stroke, strokeWidth: element.strokeWidth, fill: element.closed ? element.fill : 'transparent', closed: element.closed, lineCap: 'round', lineJoin: 'round' }));
  } else if (element.assetId) {
    const asset = scene.assets[element.assetId], image = images.get(element.assetId);
    if (image) {
      const source = adjustedImage(image, element.adjustments);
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
    }
  } else {
    if (element.shadow) group.add(imageMaskShape(element, { fill: '#e8aa70' }));
    const illustration = new Konva.Group({ clipFunc: context => traceImageMask(context, element.mask, element.width, element.height), listening: false });
    illustration.add(new Konva.Rect({ ...size, fill: '#e8aa70' }));
    illustration.add(new Konva.Circle({ x: element.width * .7, y: element.height * .34, radius: Math.min(element.width, element.height) * .23, fill: '#f8de8c', listening: false }));
    illustration.add(new Konva.Ellipse({ x: element.width * .32, y: element.height * .76, radiusX: element.width * .42, radiusY: element.height * .45, rotation: -25, fill: '#6b7554', listening: false }));
    illustration.add(new Konva.Ellipse({ x: element.width * .72, y: element.height * .87, radiusX: element.width * .32, radiusY: element.height * .44, rotation: 25, fill: '#bb573c', listening: false }));
    illustration.add(new Konva.Text({ x: 18, y: element.height - 48, width: element.width - 36, text: '双击替换主视觉 · 图片占位', fontFamily: 'Noto Sans SC', fontSize: 18, fill: '#fff7e7', align: 'center', listening: false }));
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

export function renderScene(stage: Konva.Stage, scene: PosterDraftScene, images: ImageCache, pageId = scene.pageOrder[0]): Konva.Layer {
  stage.destroyChildren();
  const layer = new Konva.Layer();
  const page = scene.pages[pageId]; if (!page) throw new Error('页面不存在');
  layer.add(new Konva.Rect({ width: scene.pageSize.width, height: scene.pageSize.height, fill: page.background, listening: false }));
  for (const id of page.childIds) layer.add(makeElement(scene, id, images));
  stage.add(layer); layer.draw(); return layer;
}

export function textOverflows(scene: PosterDraftScene, pageId?: string): string[] {
  const included = pageElementSet(scene, pageId);
  return Object.entries(scene.elements).flatMap(([id, e]) => {
    if (e.type !== 'text' || !included.has(id) || !visible(scene, id)) return [];
    const overflow = measureTextOverflow(scene, e);
    return overflow.horizontal || overflow.vertical ? [id] : [];
  });
}

function measureTextOverflow(scene: PosterDraftScene, element: TextElement): { horizontal: boolean; vertical: boolean } {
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
    return { horizontal, vertical: measure.height() > element.height + .1 };
  } finally { measure.destroy(); }
}

export interface BrowserTextDiagnostic {
  code: 'text-overflow' | 'missing-glyph';
  elementId: string;
  pageId: string;
  message: string;
}

/** Measure the same loaded fonts and wrapped text that the canvas/export renderer uses. */
export function browserTextDiagnostics(scene: PosterDraftScene): BrowserTextDiagnostic[] {
  const findings: BrowserTextDiagnostic[] = [];
  for (const pageId of scene.pageOrder) for (const elementId of pageElementSet(scene, pageId)) {
    const element = scene.elements[elementId];
    if (element.type !== 'text' || !visible(scene, elementId)) continue;
    if (!fontCharacters.has(element.fontId) || !fontCharacters.has(fontFallbackId(element.fontId))) throw new Error('字体尚未就绪，暂时无法完成浏览器文字检查');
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
  const quality = options.quality === undefined ? .94 : options.quality;
  if (typeof quality !== 'number' || !Number.isFinite(quality) || quality < .1 || quality > 1) throw new Error('JPEG 质量需要介于 10% 和 100%');
  if (![1, 2].includes(multiplier) || scene.pageSize.width * scene.pageSize.height * multiplier ** 2 > 16_000_000) throw new Error('导出最多 1600 万像素，请选择 1× 或缩小页面');
  await prepareFonts();
  const missing = missingGlyphs(scene, pageId);
  if (missing.length) throw new Error(`内置字体不支持这些字符：${missing.slice(0, 12).join(' ')}。请替换后导出。`);
  if (textOverflows(scene, pageId).length) throw new Error('存在溢出的文字，请扩大文本框或减小字号再导出');
  const images = await prepareImages(scene, bytes, pageId);
  const container = document.createElement('div');
  const stage = new Konva.Stage({ container, width: scene.pageSize.width, height: scene.pageSize.height });
  try {
    const exportScene = structuredClone(scene);
    if (format === 'jpeg' && exportScene.pages[pageId].background === 'transparent') exportScene.pages[pageId].background = '#ffffff';
    renderScene(stage, exportScene, images, pageId);
    const canvas = stage.toCanvas({ x: 0, y: 0, width: scene.pageSize.width, height: scene.pageSize.height, pixelRatio: multiplier });
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('图像编码失败')), `image/${format}`, quality));
    if (blob.size > 16 * 1024 * 1024) throw new Error('导出超过 16 MiB，请改用 JPEG 或降低倍率');
    return new Uint8Array(await blob.arrayBuffer());
  } finally { stage.destroy(); }
}

export async function normalizeUpload(file: File): Promise<{ bytes: Uint8Array; width: number; height: number; mediaType: 'image/png'; byteLength: number }> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('请选择 PNG、JPEG 或 WebP 图片');
  if (file.size > 5 * 1024 * 1024) throw new Error('单张图片不能超过 5 MiB');
  const original = new Uint8Array(await file.arrayBuffer());
  const expected = validateImageHeader(original, file.type);
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image', colorSpaceConversion: 'default' });
  try {
    if (bitmap.width !== expected.width || bitmap.height !== expected.height) throw new Error('图片解码尺寸与头信息不一致');
    if (bitmap.width * bitmap.height > 16_000_000) throw new Error('图片不能超过 1600 万像素');
    const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext('2d', { colorSpace: 'srgb' }); if (!context) throw new Error('浏览器不支持画布');
    context.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('图片解码失败')), 'image/png'));
    if (blob.size > 5 * 1024 * 1024) throw new Error('规范化后图片超过 5 MiB，请先缩小图片');
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width: bitmap.width, height: bitmap.height, mediaType: 'image/png', byteLength: blob.size };
  } finally { bitmap.close(); }
}
