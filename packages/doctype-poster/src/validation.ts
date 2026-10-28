import { isSBlob } from '@unidocs/svalue-codec';
import { BUILTIN_FONTS, POSTER_LIMITS, clonePoster, identityTransform, multiplyTransform, type PosterDraftScene, type PosterSnapshot, type PosterElement, type TextElement, type Transform } from './model.js';
import { assertPosterScene as assertPosterSceneV1, assertPosterSnapshot as assertPosterSnapshotV1 } from './validation-v1.js';
export { assertPosterSceneV1, assertPosterSnapshotV1 };

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const colorPattern = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;
function fail(path: string, message: string): never { throw new TypeError(`${path}: ${message}`); }
function object(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null)) fail(path, '必须是普通对象');
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[], path: string): void {
  for (const key of required) if (!Object.hasOwn(value, key)) fail(path, `缺少 ${key}`);
  for (const key of Object.keys(value)) if (!required.includes(key) && !optional.includes(key)) fail(path, `未知字段 ${key}`);
}
function number(value: unknown, min: number, max: number, path: string, integer = false): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) fail(path, `数字超出 ${min}–${max}`);
}
function text(value: unknown, path: string, max = 128, allowEmpty = false): asserts value is string {
  if (typeof value !== 'string' || (!allowEmpty && !value.length) || value.length > max) fail(path, '文本长度无效');
}
function id(value: unknown, path: string): asserts value is string { if (typeof value !== 'string' || !idPattern.test(value) || ['__proto__', 'constructor', 'prototype'].includes(value)) fail(path, 'ID 无效'); }
function color(value: unknown, path: string): void { if (typeof value !== 'string' || (value !== 'transparent' && !colorPattern.test(value))) fail(path, '颜色无效'); }
function oneOf(value: unknown, allowed: readonly unknown[], path: string): void { if (!allowed.includes(value)) fail(path, '不支持的值'); }
function ids(value: unknown, path: string, max: number = POSTER_LIMITS.elements): asserts value is string[] {
  if (!Array.isArray(value) || value.length > max || new Set(value).size !== value.length) fail(path, 'ID 列表无效');
  value.forEach((item, i) => id(item, `${path}[${i}]`));
}
function validate(value: unknown, snapshot: boolean): void {
  const doc = object(value, 'poster');
  if (doc.schemaVersion === 1) {
    if (snapshot) assertPosterSnapshotV1(value); else assertPosterSceneV1(value);
    return;
  }
  keys(doc, ['schemaVersion', 'colorSpace', 'pageSize', 'pageOrder', 'pages', 'elements', 'assets', 'fonts'], [], 'poster');
  oneOf(doc.schemaVersion, [2], 'schemaVersion'); oneOf(doc.colorSpace, ['srgb'], 'colorSpace');
  const size = object(doc.pageSize, 'pageSize'); keys(size, ['width', 'height'], [], 'pageSize');
  number(size.width, 64, POSTER_LIMITS.dimension, 'pageSize.width', true); number(size.height, 64, POSTER_LIMITS.dimension, 'pageSize.height', true);
  if (size.width * size.height > POSTER_LIMITS.pixels) fail('pageSize', '页面像素预算超限');
  ids(doc.pageOrder, 'pageOrder', POSTER_LIMITS.pages); if (!doc.pageOrder.length) fail('pageOrder', '至少需要一页');
  const pages = object(doc.pages, 'pages'), elements = object(doc.elements, 'elements'), assets = object(doc.assets, 'assets'), fonts = object(doc.fonts, 'fonts');
  if (Object.keys(pages).length !== doc.pageOrder.length || doc.pageOrder.some(pageId => !Object.hasOwn(pages, pageId))) fail('pages', '页面引用不一致');
  if (Object.keys(elements).length > POSTER_LIMITS.elements) fail('elements', '元素预算超限');
  if (Object.keys(assets).length > POSTER_LIMITS.assets) fail('assets', '素材数量超限');
  const total = Object.entries(assets).reduce((sum, [assetId, value]) => {
    id(assetId, 'assetId'); const asset = object(value, `assets.${assetId}`);
    keys(asset, ['byteLength', 'mediaType', 'width', 'height', ...(snapshot ? ['blob'] : [])], [], `assets.${assetId}`);
    number(asset.byteLength, 1, POSTER_LIMITS.assetBytes, `assets.${assetId}.byteLength`, true);
    number(asset.width, 1, POSTER_LIMITS.dimension, `assets.${assetId}.width`, true); number(asset.height, 1, POSTER_LIMITS.dimension, `assets.${assetId}.height`, true);
    if (asset.width * asset.height > POSTER_LIMITS.pixels) fail(`assets.${assetId}`, '图片像素预算超限');
    oneOf(asset.mediaType, ['image/png', 'image/jpeg', 'image/webp'], `assets.${assetId}.mediaType`);
    if (snapshot && !isSBlob(asset.blob)) fail(`assets.${assetId}.blob`, '必须使用真实 SDK SBlob');
    return sum + asset.byteLength;
  }, 0);
  if (total > POSTER_LIMITS.totalAssetBytes) fail('assets', '素材总字节超限');
  // Compressed-byte limits alone do not bound browser pixel allocations.
  const decodedPixels = Object.values(assets).reduce<number>((sum, value) => { const asset = value as { width: number; height: number }; return sum + asset.width * asset.height; }, 0);
  if (decodedPixels > 32_000_000) fail('assets', '图片解码总像素超过 3200 万');
  for (const [fontId, value] of Object.entries(fonts)) {
    const font = object(value, `fonts.${fontId}`); const expected = BUILTIN_FONTS[fontId];
    if (!expected) fail('fonts', '未知内置字体');
    keys(font, ['family', 'weight', 'style', 'builtinVersion', 'digest'], [], `fonts.${fontId}`);
    for (const [key, field] of Object.entries(expected)) if (font[key] !== field) fail(`fonts.${fontId}.${key}`, '字体版本或摘要不一致');
  }
  for (const [pageId, value] of Object.entries(pages)) {
    id(pageId, 'pageId'); const page = object(value, `pages.${pageId}`);
    keys(page, ['name', 'background', 'childIds'], [], `pages.${pageId}`); text(page.name, 'page.name'); color(page.background, 'page.background'); ids(page.childIds, 'page.childIds');
  }
  for (const [elementId, value] of Object.entries(elements)) {
    id(elementId, 'elementId'); if (Object.hasOwn(pages, elementId)) fail(elementId, '元素与页面 ID 重复');
    const e = object(value, `elements.${elementId}`), path = `elements.${elementId}`;
    const common = ['type', 'name', 'transform', 'width', 'height', 'opacity', 'locked', 'hidden'];
    const fields: Record<string, string[]> = { text: ['text', 'fontId', 'fontSize', 'fill', 'lineHeight', 'letterSpacing', 'align', 'verticalAlign'], image: ['assetId', 'fit', 'crop'], shape: ['kind', 'fill', 'stroke', 'strokeWidth', 'cornerRadius'], path: ['points', 'stroke', 'strokeWidth', 'closed', 'fill'], group: ['childIds'] };
    if (typeof e.type !== 'string' || !Object.hasOwn(fields, e.type)) fail(path, '未知元素类型');
    keys(e, [...common, ...fields[e.type]!], ['slot', 'shadow', ...(e.type === 'text' ? ['italic', 'underline', 'strikethrough', 'outline', 'background'] : e.type === 'image' ? ['adjustments', 'mask'] : [])], path); text(e.name, `${path}.name`);
    number(e.width, 0.1, 65536, `${path}.width`); number(e.height, 0.1, 65536, `${path}.height`); number(e.opacity, 0, 1, `${path}.opacity`);
    oneOf(e.locked, [true, false], `${path}.locked`); oneOf(e.hidden, [true, false], `${path}.hidden`);
    if (!Array.isArray(e.transform) || e.transform.length !== 6) fail(path, 'transform 必须为六个数字');
    e.transform.forEach((n, i) => number(n, -1000000, 1000000, `${path}.transform[${i}]`));
    const t = e.transform as Transform; if (Math.abs(t[0] * t[3] - t[1] * t[2]) < 1e-8) fail(path, '不可逆变换');
    if (e.slot !== undefined) { const slot = object(e.slot, `${path}.slot`); keys(slot, ['key', 'state', 'label'], [], `${path}.slot`); text(slot.key, `${path}.slot.key`); text(slot.label, `${path}.slot.label`); oneOf(slot.state, ['placeholder', 'filled'], `${path}.slot.state`); }
    if (Object.hasOwn(e, 'shadow') && e.shadow !== null) {
      if (e.type === 'group') fail(`${path}.shadow`, '组合不支持阴影，请对成员设置阴影');
      const shadow = object(e.shadow, `${path}.shadow`); keys(shadow, ['color', 'blur', 'offsetX', 'offsetY'], [], `${path}.shadow`);
      color(shadow.color, `${path}.shadow.color`); number(shadow.blur, 0, 200, `${path}.shadow.blur`);
      number(shadow.offsetX, -1000, 1000, `${path}.shadow.offsetX`); number(shadow.offsetY, -1000, 1000, `${path}.shadow.offsetY`);
    }
    if (e.type === 'text') {
      text(e.text, `${path}.text`, POSTER_LIMITS.textLength, true); id(e.fontId, `${path}.fontId`); if (!Object.hasOwn(fonts, e.fontId)) fail(path, '字体引用不存在');
      number(e.fontSize, 1, 512, `${path}.fontSize`); number(e.lineHeight, 0.5, 5, `${path}.lineHeight`); number(e.letterSpacing, -20, 200, `${path}.letterSpacing`); color(e.fill, `${path}.fill`);
      oneOf(e.align, ['left', 'center', 'right'], `${path}.align`); oneOf(e.verticalAlign, ['top', 'middle', 'bottom'], `${path}.verticalAlign`);
      for (const field of ['italic', 'underline', 'strikethrough']) if (Object.hasOwn(e, field)) oneOf(e[field], [true, false], `${path}.${field}`);
      if (Object.hasOwn(e, 'outline') && e.outline !== null) {
        const outline = object(e.outline, `${path}.outline`); keys(outline, ['color', 'width'], [], `${path}.outline`);
        color(outline.color, `${path}.outline.color`); number(outline.width, 0, 64, `${path}.outline.width`);
      }
      if (Object.hasOwn(e, 'background') && e.background !== null) {
        const background = object(e.background, `${path}.background`); keys(background, ['color', 'padding', 'cornerRadius'], [], `${path}.background`);
        color(background.color, `${path}.background.color`); number(background.padding, 0, 128, `${path}.background.padding`);
        number(background.cornerRadius, 0, 512, `${path}.background.cornerRadius`);
      }
    } else if (e.type === 'shape') {
      oneOf(e.kind, ['rect', 'ellipse', 'line', 'triangle', 'diamond', 'star', 'arrow'], `${path}.kind`); color(e.fill, `${path}.fill`); color(e.stroke, `${path}.stroke`);
      number(e.strokeWidth, 0, 512, `${path}.strokeWidth`); number(e.cornerRadius, 0, 65536, `${path}.cornerRadius`);
    } else if (e.type === 'image') {
      if (Object.hasOwn(e, 'mask')) oneOf(e.mask, ['rect', 'ellipse', 'rounded', 'diamond', 'triangle', 'star'], `${path}.mask`);
      if (Object.hasOwn(e, 'adjustments')) {
        const adjustments = object(e.adjustments, `${path}.adjustments`); keys(adjustments, ['brightness', 'contrast', 'saturation', 'grayscale'], [], `${path}.adjustments`);
        number(adjustments.brightness, -1, 1, `${path}.adjustments.brightness`); number(adjustments.contrast, -100, 100, `${path}.adjustments.contrast`);
        number(adjustments.saturation, -1, 1, `${path}.adjustments.saturation`); oneOf(adjustments.grayscale, [true, false], `${path}.adjustments.grayscale`);
      }
      oneOf(e.fit, ['contain', 'cover'], `${path}.fit`);
      if (e.assetId !== null) { id(e.assetId, `${path}.assetId`); if (!Object.hasOwn(assets, e.assetId)) fail(path, '图片引用不存在'); }
      else if ((e.slot as { state?: string } | undefined)?.state !== 'placeholder') fail(path, '空图片必须明确标为占位');
      const crop = object(e.crop, `${path}.crop`); keys(crop, ['x', 'y', 'width', 'height'], [], `${path}.crop`);
      number(crop.x, 0, 1, `${path}.crop.x`); number(crop.y, 0, 1, `${path}.crop.y`); number(crop.width, 1e-6, 1, `${path}.crop.width`); number(crop.height, 1e-6, 1, `${path}.crop.height`);
      if (crop.x + crop.width > 1 + 1e-7 || crop.y + crop.height > 1 + 1e-7) fail(path, '裁剪超出源图');
      if (e.fit === 'contain' && (crop.x !== 0 || crop.y !== 0 || crop.width !== 1 || crop.height !== 1)) fail(path, 'contain 必须使用完整源图');
      if (e.fit === 'cover' && e.assetId !== null) { const a = assets[e.assetId as string] as { width: number; height: number }; const ratio = crop.width * a.width / (crop.height * a.height); if (Math.abs(ratio / (e.width / e.height) - 1) > 1e-5) fail(path, '裁剪比例与图片框不一致'); }
    } else if (e.type === 'path') {
      if (!Array.isArray(e.points) || e.points.length < 4 || e.points.length > POSTER_LIMITS.pathPoints || e.points.length % 2 !== 0) fail(`${path}.points`, '路径需要 2–2000 个完整坐标点');
      for (let index = 0; index < e.points.length; index++) number(e.points[index], -65536, 65536, `${path}.points[${index}]`);
      color(e.stroke, `${path}.stroke`); color(e.fill, `${path}.fill`); oneOf(e.closed, [true, false], `${path}.closed`);
      number(e.strokeWidth, Number.MIN_VALUE, 512, `${path}.strokeWidth`);
    } else ids(e.childIds, `${path}.childIds`);
  }
  const owned = new Set<string>(), visiting = new Set<string>();
  function visit(childIds: string[], depth: number): void {
    if (depth > POSTER_LIMITS.groupDepth) fail('elements', '组合深度超限');
    for (const elementId of childIds) {
      if (!Object.hasOwn(elements, elementId)) fail(elementId, '子元素不存在');
      if (visiting.has(elementId)) fail(elementId, '组合循环引用');
      if (owned.has(elementId)) fail(elementId, '元素必须恰有一个父级');
      owned.add(elementId); visiting.add(elementId);
      const e = elements[elementId] as PosterElement; if (e.type === 'group') visit(e.childIds, depth + 1);
      visiting.delete(elementId);
    }
  }
  for (const pageId of doc.pageOrder) visit((pages[pageId] as { childIds: string[] }).childIds, 0);
  if (owned.size !== Object.keys(elements).length) fail('elements', '存在无父级元素或循环组合');
}
export function assertPosterScene(value: unknown): asserts value is PosterDraftScene { validate(value, false); }
export function assertPosterSnapshot(value: unknown): asserts value is PosterSnapshot { validate(value, true); }
/** Reading preserves the source version. Upgrading is an explicit migration. */
export function readPosterScene(value: unknown): PosterDraftScene { assertPosterScene(value); return clonePoster(value); }
export function readPosterSnapshot(value: unknown): PosterSnapshot { assertPosterSnapshot(value); return clonePoster(value); }
export function validatePosterScene(value: unknown): string[] { try { assertPosterScene(value); return []; } catch (error) { return [error instanceof Error ? error.message : String(error)]; } }
export function validatePosterSnapshot(value: unknown): string[] { try { assertPosterSnapshot(value); return []; } catch (error) { return [error instanceof Error ? error.message : String(error)]; } }
export interface PosterDiagnostic { code: 'placeholder' | 'outside-page' | 'text-capacity-estimate'; elementId: string; pageId: string; message: string; estimate: boolean }
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });
function textCapacityFinding(element: TextElement): string | null {
  if (!element.text) return null;
  const lines = element.text.split(/\r\n|\r|\n/u).map(line => [...graphemes.segment(line)].length);
  const lineHeight = element.fontSize * element.lineHeight;
  const advance = element.fontSize + element.letterSpacing;
  // This is a glyph-size heuristic, not font measurement. Non-positive advances
  // cannot be converted into a meaningful columns-per-line capacity.
  if (advance <= 0 && lines.some(length => length > 1)) return `${element.name} 的字距过小，无法可靠估算文本容量，请在浏览器预览中检查`;
  // A line has no trailing inter-glyph gap. Keep explicit empty lines, including
  // the one after a final newline, instead of treating them as spare capacity.
  const columns = advance > 0 ? Math.max(1, Math.floor((element.width - element.fontSize) / advance) + 1) : 1;
  const requiredLines = lines.reduce((sum, length) => sum + Math.max(1, Math.ceil(length / columns)), 0);
  if (requiredLines * lineHeight > element.height + 1e-6 || (element.width < element.fontSize && lines.some(length => length > 0))) {
    return `${element.name} 可能超出文本框（含换行与自动折行估计），请在浏览器预览中检查`;
  }
  return null;
}
function outsidePage(element: Exclude<PosterElement, { type: 'group' }>, transform: Transform, size: PosterDraftScene['pageSize']): boolean {
  // Paths may contain points outside their declared selection box. Other
  // elements use that box; glyph ink, strokes and shadows are not measured here.
  const points = element.type === 'path' ? element.points : [0, 0, element.width, 0, 0, element.height, element.width, element.height];
  for (let index = 0; index < points.length; index += 2) {
    const x = transform[0] * points[index] + transform[2] * points[index + 1] + transform[4];
    const y = transform[1] * points[index] + transform[3] * points[index + 1] + transform[5];
    if (x < -1e-6 || y < -1e-6 || x > size.width + 1e-6 || y > size.height + 1e-6) return true;
  }
  return false;
}
/** Advisory geometry and text estimates, not a render/export approval. Exact
 * glyph coverage, font layout and painted effect bounds belong to the renderer. */
export function checkPosterDocument(scene: PosterDraftScene): PosterDiagnostic[] {
  assertPosterScene(scene); const findings: PosterDiagnostic[] = [];
  function visit(elementId: string, pageId: string, parentTransform: Transform): void {
    const element = scene.elements[elementId];
    if (element.hidden || element.opacity === 0) return;
    const transform = multiplyTransform(parentTransform, element.transform);
    if (element.slot?.state === 'placeholder') findings.push({ code: 'placeholder', elementId, pageId, message: `待替换：${element.slot.label}`, estimate: false });
    if (element.type === 'group') {
      // Group dimensions are selection metadata, not clipping bounds. Inspect
      // visible descendants instead, with all ancestor transforms applied.
      for (const childId of element.childIds) visit(childId, pageId, transform);
      return;
    }
    if (outsidePage(element, transform, scene.pageSize)) findings.push({ code: 'outside-page', elementId, pageId, message: `${element.name} 的几何边界超出画板，请确认是否有意裁切（不含描边、阴影与实际字形边界）`, estimate: false });
    if (element.type === 'text') {
      const message = textCapacityFinding(element);
      if (message) findings.push({ code: 'text-capacity-estimate', elementId, pageId, message, estimate: true });
    }
  }
  for (const pageId of scene.pageOrder) for (const elementId of scene.pages[pageId].childIds) visit(elementId, pageId, identityTransform());
  return findings;
}
