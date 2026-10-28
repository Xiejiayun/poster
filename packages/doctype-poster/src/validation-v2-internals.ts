import { BUILTIN_FONTS, POSTER_LIMITS, type Transform } from './model-v2.js';

// Internal validation primitives shared by the full v2 validator and operation batches.
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const colorPattern = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;
export function fail(path: string, message: string): never { throw new TypeError(`${path}: ${message}`); }
export function object(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null)) fail(path, '必须是普通对象');
  return value as Record<string, unknown>;
}
export function keys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[], path: string): void {
  for (const key of required) if (!Object.hasOwn(value, key)) fail(path, `缺少 ${key}`);
  for (const key of Object.keys(value)) if (!required.includes(key) && !optional.includes(key)) fail(path, `未知字段 ${key}`);
}
export function number(value: unknown, min: number, max: number, path: string, integer = false): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) fail(path, `数字超出 ${min}–${max}`);
}
export function text(value: unknown, path: string, max = 128, allowEmpty = false): asserts value is string {
  if (typeof value !== 'string' || (!allowEmpty && !value.length) || value.length > max) fail(path, '文本长度无效');
}
export function id(value: unknown, path: string): asserts value is string { if (typeof value !== 'string' || !idPattern.test(value) || ['__proto__', 'constructor', 'prototype'].includes(value)) fail(path, 'ID 无效'); }
export function color(value: unknown, path: string): void { if (typeof value !== 'string' || (value !== 'transparent' && !colorPattern.test(value))) fail(path, '颜色无效'); }
export function oneOf(value: unknown, allowed: readonly unknown[], path: string): void { if (!allowed.includes(value)) fail(path, '不支持的值'); }
export function ids(value: unknown, path: string, max: number = POSTER_LIMITS.elements): asserts value is string[] {
  if (!Array.isArray(value) || value.length > max || new Set(value).size !== value.length) fail(path, 'ID 列表无效');
  value.forEach((item, i) => id(item, `${path}[${i}]`));
}
export function validateV2Font(fontId: string, value: unknown): void {
  const font = object(value, `fonts.${fontId}`); const expected = BUILTIN_FONTS[fontId];
  if (!expected) fail('fonts', '未知内置字体');
  keys(font, ['family', 'weight', 'style', 'builtinVersion', 'digest'], [], `fonts.${fontId}`);
  for (const [key, field] of Object.entries(expected)) if (font[key] !== field) fail(`fonts.${fontId}.${key}`, '字体版本或摘要不一致');
}

interface ElementReferences { pages: Record<string, unknown>; assets: Record<string, unknown>; fonts: Record<string, unknown> }
const commonFields = ['type', 'name', 'transform', 'width', 'height', 'opacity', 'locked', 'hidden'];
const elementFields: Record<string, { required: readonly string[]; optional: readonly string[] }> = {
  text: { required: [...commonFields, 'text', 'fontId', 'fontSize', 'fill', 'lineHeight', 'letterSpacing', 'align', 'verticalAlign'], optional: ['slot', 'shadow', 'italic', 'underline', 'strikethrough', 'outline', 'background'] },
  image: { required: [...commonFields, 'assetId', 'fit', 'crop'], optional: ['slot', 'shadow', 'adjustments', 'mask'] },
  shape: { required: [...commonFields, 'kind', 'fill', 'stroke', 'strokeWidth', 'cornerRadius'], optional: ['slot', 'shadow'] },
  path: { required: [...commonFields, 'points', 'stroke', 'strokeWidth', 'closed', 'fill'], optional: ['slot', 'shadow'] },
  group: { required: [...commonFields, 'childIds'], optional: ['slot', 'shadow'] },
};
/** Validates one complete element; callers must separately validate the reference maps and ownership tree. */
export function validateV2Element(elementId: string, value: unknown, { pages, assets, fonts }: ElementReferences): void {
  id(elementId, 'elementId'); if (Object.hasOwn(pages, elementId)) fail(elementId, '元素与页面 ID 重复');
  const e = object(value, `elements.${elementId}`), path = `elements.${elementId}`;
  if (typeof e.type !== 'string' || !Object.hasOwn(elementFields, e.type)) fail(path, '未知元素类型');
  const fields = elementFields[e.type]!;
  keys(e, fields.required, fields.optional, path); text(e.name, `${path}.name`);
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
