import { effectivePageSize, type ImageElement, type PosterDraftScene } from '@unidocs/doctype-poster';

export type Matrix = readonly [number, number, number, number, number, number];
export interface Rect { x: number; y: number; width: number; height: number }
export type PhysicalSize = { kind: 'logical-96ppi' } | { kind: 'width-mm'; widthMm: number };
export interface PdfPrintSettings {
  preset: 'screen' | 'print-ready' | 'custom';
  physical: PhysicalSize;
  perPage: Readonly<Record<string, PhysicalSize>>;
  rasterDpi: number;
  bleedMm: number;
  cropMarks: boolean;
  photoQuality: number;
  colorMode: 'rgb';
}
export interface PdfPageGeometry {
  pageId: string;
  trimLogicalPx: { width: number; height: number };
  pointsPerLogicalPx: number;
  logicalToPdfPt: Matrix;
  mediaBoxPt: Rect;
  cropBoxPt: Rect;
  trimBoxPt: Rect;
  bleedBoxPt: Rect;
  contentClipLogicalPx: Rect;
  rasterPixelsPerLogicalPx: number;
  cropMarkSegmentsPt: readonly (readonly [number, number, number, number])[];
}
export interface ImagePlacement {
  sourcePixelToLocalLogicalPx: Matrix;
  /** Source pixels that can contribute inside the local frame (before the mask). */
  sourceRectPx: Rect;
  localFramePx: Rect;
  branch: 'contain' | 'rect-cover' | 'masked-cover';
}
export type PdfIssueCode = 'text-overflow' | 'missing-glyph' | 'font-unavailable' | 'invalid-resource'
  | 'low-source-dpi' | 'edge-bleed-unverified' | 'raster-region' | 'full-page-raster-region' | 'placeholder' | 'budget';
export interface PdfIssue {
  severity: 'error' | 'warning' | 'info';
  code: PdfIssueCode;
  pageId: string;
  elementIds: readonly string[];
  message: string;
  details?: Readonly<Record<string, string | number>>;
}
export interface RasterReplacement { id: string; rectLogicalPx: Rect; sourceElementIds: readonly string[]; reasons: readonly string[] }
export interface PdfPagePreflight {
  pageId: string;
  geometry: PdfPageGeometry;
  issues: readonly PdfIssue[];
  sourceDpi: readonly { elementId: string; minimumDpi: number }[];
  replacements: readonly RasterReplacement[];
  rasterAreaFraction: number;
  textMode: 'outlined' | 'legacy-raster' | 'mixed' | 'none';
}

const PT_PER_MM = 72 / 25.4, MAX_SIDE_PT = 14_400;
export const PDF_CROP_MARK_WIDTH_PT = .25;
function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new TypeError(`${name} 无效`);
  return value as Record<string, unknown>;
}
function finite(value: unknown, min: number, max: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new RangeError(`${name} 超出范围`);
  return value;
}
function physicalSize(value: unknown): PhysicalSize {
  const physical = record(value, 'PDF 物理尺寸');
  if (physical.kind === 'logical-96ppi' && Object.keys(physical).length === 1) return { kind: 'logical-96ppi' };
  if (physical.kind === 'width-mm' && Object.keys(physical).length === 2) {
    const widthMm = finite(physical.widthMm, Number.MIN_VALUE, MAX_SIDE_PT * 25.4 / 72, 'PDF 宽度');
    return { kind: 'width-mm', widthMm };
  }
  throw new TypeError('PDF 物理尺寸无效');
}
/** Settings belong to an export task; they never change a document schema. */
export function normalizePdfSettings(input: unknown = undefined): PdfPrintSettings {
  const value = input === undefined ? {} : record(input, 'PDF 设置');
  const allowed = ['preset', 'physical', 'perPage', 'rasterDpi', 'bleedMm', 'cropMarks', 'photoQuality', 'colorMode'];
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new TypeError('未知 PDF 设置');
  const preset = value.preset === undefined ? 'screen' : value.preset;
  if (preset !== 'screen' && preset !== 'print-ready' && preset !== 'custom') throw new TypeError('PDF 预设无效');
  const print = preset === 'print-ready', rasterDpi = finite(value.rasterDpi === undefined ? (print ? 300 : 96) : value.rasterDpi, 72, 600, 'PDF 栅格 DPI');
  if (!Number.isInteger(rasterDpi)) throw new RangeError('PDF 栅格 DPI 必须是整数');
  const cropMarks = value.cropMarks === undefined ? print : value.cropMarks;
  if (typeof cropMarks !== 'boolean') throw new TypeError('PDF 裁切标记设置无效');
  if (value.colorMode !== undefined && value.colorMode !== 'rgb') throw new TypeError('PDF 仅支持 RGB 色彩');
  const perPage: Record<string, PhysicalSize> = {}, overrides = value.perPage === undefined ? {} : record(value.perPage, 'PDF 分页尺寸');
  if (Object.keys(overrides).length > 20) throw new RangeError('PDF 分页尺寸超过 20 页');
  for (const [id, physical] of Object.entries(overrides)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id) || ['constructor', 'prototype', '__proto__'].includes(id)) throw new TypeError('PDF 分页 ID 无效');
    perPage[id] = physicalSize(physical);
  }
  return { preset, physical: physicalSize(value.physical === undefined ? { kind: 'logical-96ppi' } : value.physical), perPage, rasterDpi,
    bleedMm: finite(value.bleedMm === undefined ? (print ? 3 : 0) : value.bleedMm, 0, 25, 'PDF 出血'), cropMarks,
    photoQuality: finite(value.photoQuality === undefined ? .9 : value.photoQuality, .1, 1, 'PDF 照片质量'), colorMode: 'rgb' };
}

export function pagePrintGeometry(scene: PosterDraftScene, pageId: string, input: PdfPrintSettings): PdfPageGeometry {
  const settings = normalizePdfSettings(input), size = effectivePageSize(scene, pageId);
  const physical = Object.hasOwn(settings.perPage, pageId) ? settings.perPage[pageId]! : settings.physical;
  const width = physical.kind === 'logical-96ppi' ? size.width * 72 / 96 : physical.widthMm * 72 / 25.4;
  const scale = width / size.width, height = size.height * scale, bleed = settings.bleedMm * PT_PER_MM;
  const marks = settings.cropMarks ? 7 * PT_PER_MM : 0, inset = bleed + marks;
  const mediaBoxPt = { x: 0, y: 0, width: width + 2 * inset, height: height + 2 * inset };
  if (!(scale > 0) || !Number.isFinite(scale) || !(width > 0) || !(height > 0) || mediaBoxPt.width > MAX_SIDE_PT || mediaBoxPt.height > MAX_SIDE_PT) throw new RangeError('PDF 页面尺寸超出 14,400 pt 边界');
  const trimBoxPt = { x: inset, y: inset, width, height }, bleedBoxPt = { x: marks, y: marks, width: width + 2 * bleed, height: height + 2 * bleed };
  const cropMarkSegmentsPt: [number, number, number, number][] = [];
  if (settings.cropMarks) {
    const gap = 2 * PT_PER_MM, length = 5 * PT_PER_MM;
    for (const x of [inset, inset + width]) {
      cropMarkSegmentsPt.push([x, marks - gap - length, x, marks - gap]);
      cropMarkSegmentsPt.push([x, marks + bleedBoxPt.height + gap, x, marks + bleedBoxPt.height + gap + length]);
    }
    for (const y of [inset, inset + height]) {
      cropMarkSegmentsPt.push([marks - gap - length, y, marks - gap, y]);
      cropMarkSegmentsPt.push([marks + bleedBoxPt.width + gap, y, marks + bleedBoxPt.width + gap + length, y]);
    }
  }
  const logicalBleed = bleed / scale;
  if (!Number.isFinite(logicalBleed)) throw new RangeError('PDF 出血映射无效');
  return { pageId, trimLogicalPx: size, pointsPerLogicalPx: scale,
    logicalToPdfPt: [scale, 0, 0, -scale, inset, inset + height], mediaBoxPt, cropBoxPt: { ...mediaBoxPt }, trimBoxPt, bleedBoxPt,
    contentClipLogicalPx: { x: -logicalBleed, y: -logicalBleed, width: size.width + 2 * logicalBleed, height: size.height + 2 * logicalBleed },
    rasterPixelsPerLogicalPx: scale * settings.rasterDpi / 72, cropMarkSegmentsPt };
}

/** Keep all three existing Canvas image branches, including asymmetric masked cover. */
export function imagePlacement(element: ImageElement, sourceSizePx: { width: number; height: number }): ImagePlacement {
  const { width: sw, height: sh } = sourceSizePx, { width, height } = element;
  for (const value of [sw, sh, width, height]) finite(value, Number.MIN_VALUE, Number.MAX_VALUE, '图片尺寸');
  const localFramePx = { x: 0, y: 0, width, height };
  if (element.fit === 'contain') {
    const scale = Math.min(width / sw, height / sh);
    if (!(scale > 0) || !Number.isFinite(scale)) throw new RangeError('图片映射无效');
    return { branch: 'contain', sourcePixelToLocalLogicalPx: [scale, 0, 0, scale, (width - sw * scale) / 2, (height - sh * scale) / 2],
      sourceRectPx: { x: 0, y: 0, width: sw, height: sh }, localFramePx };
  }
  if (element.fit !== 'cover') throw new TypeError('图片 fit 无效');
  const crop = element.crop;
  for (const value of [crop.x, crop.y]) finite(value, 0, 1, '图片裁剪位置');
  for (const value of [crop.width, crop.height]) finite(value, Number.MIN_VALUE, 1, '图片裁剪尺寸');
  if (crop.x + crop.width > 1 + 1e-7 || crop.y + crop.height > 1 + 1e-7) throw new RangeError('图片裁剪超出源尺寸');
  const masked = !!element.mask && element.mask !== 'rect', sx = width / (crop.width * sw), sy = masked ? sx : height / (crop.height * sh);
  if (![sx, sy].every(value => Number.isFinite(value) && value > 0)) throw new RangeError('图片映射无效');
  return { branch: masked ? 'masked-cover' : 'rect-cover', sourcePixelToLocalLogicalPx: [sx, 0, 0, sy, -crop.x * sw * sx, -crop.y * sh * sy],
    sourceRectPx: { x: crop.x * sw, y: crop.y * sh, width: Math.min(width / sx, sw * (1 - crop.x)), height: Math.min(height / sy, sh * (1 - crop.y)) }, localFramePx };
}

/** Smallest source DPI under any rotation/shear/nonuniform stretch, in pt/source px. */
export function effectiveSourceDpi(matrix: Matrix): number {
  if (matrix.length !== 6 || !matrix.every(Number.isFinite)) throw new RangeError('图片 DPI 变换必须包含六个有限数值');
  const norm = Math.max(...matrix.slice(0, 4).map(Math.abs));
  if (norm === 0) throw new RangeError('图片 DPI 变换不可退化');
  const [a, b, c, d] = matrix.map(value => value / norm), x = a * a + b * b, y = c * c + d * d, dot = a * c + b * d;
  if (a * d - b * c === 0) throw new RangeError('图片 DPI 变换不可退化');
  const dpi = 72 / (norm * Math.sqrt((x + y + Math.hypot(x - y, 2 * dot)) / 2));
  if (!(dpi > 0) || !Number.isFinite(dpi)) throw new RangeError('图片有效 DPI 超出数值范围');
  return dpi;
}
