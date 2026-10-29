import Konva from 'konva';
import { sha256Hex, type PosterDraftScene } from '@unidocs/doctype-poster';
import { PDF_WORK_BYTES, PdfCapacityError, type PdfWorkBudget } from './pdf-budget.js';
import type { Matrix, PdfPageGeometry, Rect } from './print-settings.js';
import type { PdfControl } from './pdf-render.js';
import { PDF_IMAGE_ROWS_MAX_SIDE, PDF_IMAGE_ROWS_MAX_PIXELS, type PdfPageWriter, type OwnedPdfImageRows } from './pdf-writer.js';
import type { PageResourceLease } from './page-resources.js';
import { RESOURCE_LIMITS, reserveScratchPixels, throwIfAborted } from './page-resources.js';
import { makeElement } from './render.js';
import { setShapePaint } from './paint-render.js';

/** Local source coverage may exceed the 256px output core. Actual backing bytes
 * and the shared scratch ledger decide admission. */
export const PDF_RASTER_MAX_WORK_SIDE = 16_384;
export interface RasterTileSpec {
  readonly regionId: string;
  readonly paddedLogicalPx: Rect;
  readonly coreLogicalPx: Rect;
  readonly paddedPixelSize: { width: number; height: number };
  readonly corePixelRect: Rect;
  /** Maps the PDF image unit square directly into PDF points, including Y flip. */
  readonly coreToPdfPt: Matrix;
}
export interface RgbTile {
  readonly width: number;
  readonly height: number;
  readonly rgb: Uint8Array<ArrayBuffer>;
  readonly alpha?: Uint8Array<ArrayBuffer>;
  release(): void;
}
/** Internal page renderer input. The public PreparedPdfPage does not expose it. */
export interface RasterPageSource {
  readonly scene: PosterDraftScene;
  readonly pageId: string;
  readonly resources: PageResourceLease;
  readonly geometry: PdfPageGeometry;
}

export interface PdfShadowSupport {
  readonly blurPx: number;
  readonly buffered: boolean;
  readonly haloPx: number;
  /** Same-session browser/Canvas observations, not a theoretical blur bound. */
  readonly observations: readonly { sourceWidth: number; sourceHeight: number; radius: number; guard: number; margin: number; sha256: string }[];
}
const shadowProfiles = new WeakMap<PdfWorkBudget, Map<string, Promise<PdfShadowSupport>>>();
const MAX_CALIBRATION_SIDE = 2048, MAX_SHADOW_PROFILES = 64;

async function shadowSample(blur: number, buffered: boolean, sourceWidth: number, sourceHeight: number, margin: number, control: PdfControl) {
  const width = sourceWidth + margin * 2, height = sourceHeight + margin * 2, pixels = width * height;
  if (width > MAX_CALIBRATION_SIDE || height > MAX_CALIBRATION_SIDE) throw new RangeError('PDF 阴影校准画布超过有界尺寸');
  const canvasCount = buffered ? 2 : 1;
  const reservations: { release(): void }[] = [];
  let canvas: HTMLCanvasElement | undefined, source: HTMLCanvasElement | undefined, alphaReservation: { release(): void } | undefined;
  let releaseScratch: (() => void) | undefined, alpha: Uint8Array<ArrayBuffer> | undefined;
  try {
    throwIfAborted(control.signal);
    reservations.push(control.budget.reserve('canvas-backing', canvasCount * Math.max(pixels, 300 * 150) * 4));
    releaseScratch = reserveScratchPixels(canvasCount * pixels + pixels);
    canvas = document.createElement('canvas'); canvas.width = canvas.height = 0; canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d', { colorSpace: 'srgb' }); if (!context) throw new Error('PDF 阴影校准缺少 Canvas');
    context.shadowColor = '#000000'; context.shadowBlur = blur; context.fillStyle = '#000000';
    if (buffered) {
      source = document.createElement('canvas'); source.width = source.height = 0; source.width = width; source.height = height;
      const sourceContext = source.getContext('2d'); if (!sourceContext) throw new Error('PDF 阴影校准缺少源画布');
      sourceContext.fillRect(margin, margin, sourceWidth, sourceHeight); context.drawImage(source, 0, 0);
    } else context.fillRect(margin, margin, sourceWidth, sourceHeight);
    reservations.push(control.budget.reserve('rgba-readback', pixels * 4));
    const rgba = context.getImageData(0, 0, width, height).data;
    alphaReservation = control.budget.reserve('alpha', pixels); alpha = new Uint8Array(pixels);
    for (let at = 0; at < pixels; at++) alpha[at] = rgba[at * 4 + 3];
  } catch (error) { alphaReservation?.release(); throw error; }
  finally {
    if (canvas) { canvas.width = 0; canvas.height = 0; } if (source) { source.width = 0; source.height = 0; }
    for (const reservation of reservations) reservation.release(); releaseScratch?.();
  }
  let released = false;
  return { width, height, alpha: alpha!, release() { if (!released) { released = true; alpha!.fill(0); alphaReservation!.release(); } } };
}

/** An exact effective blur gets bounded tail/stability measurements in this job. */
export async function measurePdfShadowSupport(blurPx: number, buffered: boolean, control: PdfControl): Promise<PdfShadowSupport> {
  throwIfAborted(control.signal);
  if (!Number.isFinite(blurPx) || blurPx < 0 || blurPx > 256) throw new RangeError('PDF 阴影模糊超过当前校准范围');
  if (blurPx === 0) return { blurPx, buffered, haloPx: 2, observations: [] };
  let profiles = shadowProfiles.get(control.budget); if (!profiles) { profiles = new Map(); shadowProfiles.set(control.budget, profiles); }
  const key = `${navigator.userAgent}|${Konva.version}|native-2d/srgb/ratio-1|${blurPx}|${buffered}`;
  const previous = profiles.get(key); if (previous) { const result = await previous; throwIfAborted(control.signal); return result; }
  if (profiles.size >= MAX_SHADOW_PROFILES) throw new RangeError('PDF 单次导出的阴影校准参数超过 64 个');
  const pending = (async (): Promise<PdfShadowSupport> => {
    const observations: { sourceWidth: number; sourceHeight: number; radius: number; guard: number; margin: number; sha256: string }[] = [];
    for (const [sourceWidth, sourceHeight] of [[32, 32], [256, 24], [24, 256]]) {
      // This is a search seed only. Measurements, not this multiplier, admit it.
      let margin = Math.ceil(2 * blurPx + 16), accepted = false;
      for (let attempt = 0; attempt < 3 && !accepted; attempt++, margin *= 2) {
        await control.yieldToEvents(); throwIfAborted(control.signal);
        const first = await shadowSample(blurPx, buffered, sourceWidth, sourceHeight, margin, control);
        try {
          const larger = await shadowSample(blurPx, buffered, sourceWidth, sourceHeight, margin * 2, control);
          try {
            let radius = 0, guard = Infinity, changed = false;
            for (let y = 0; y < larger.height; y++) for (let x = 0; x < larger.width; x++) if (larger.alpha[y * larger.width + x]) {
              radius = Math.max(radius, margin * 2 - x, margin * 2 - y, x + 1 - margin * 2 - sourceWidth, y + 1 - margin * 2 - sourceHeight);
              guard = Math.min(guard, x, y, larger.width - x - 1, larger.height - y - 1);
            }
            for (let y = 0; y < first.height && !changed; y++) for (let x = 0; x < first.width; x++) {
              if (first.alpha[y * first.width + x] !== larger.alpha[(y + margin) * larger.width + x + margin]) { changed = true; break; }
            }
            if (!changed && guard >= 8 && radius + 8 < margin) {
              const reservation = control.budget.reserve('hash-input-copy', larger.alpha.length);
              try { const sha256 = await sha256Hex(larger.alpha); throwIfAborted(control.signal);
                observations.push({ sourceWidth, sourceHeight, radius, guard, margin, sha256 }); accepted = true; }
              finally { reservation.release(); }
            }
          } finally { larger.release(); }
        } finally { first.release(); }
      }
      if (!accepted) throw new RangeError('PDF 阴影核未通过边界与工作区稳定性校准');
    }
    return Object.freeze({ blurPx, buffered, haloPx: Math.max(...observations.map(record => record.radius + 8)), observations: Object.freeze(observations.map(record => Object.freeze(record))) });
  })();
  profiles.set(key, pending);
  try { return await pending; } catch (error) { profiles.delete(key); throw error; }
}

export interface RasterSourceInk {
  readonly elementId: string;
  readonly pixels: Rect;
  readonly fullSource: boolean;
  readonly shadow?: { dx: number; dy: number; halo: number };
}
function hull(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}
function overlaps(a: Rect, b: Rect): boolean { return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height; }
function grow(rect: Rect, amount: number): Rect { return { x: rect.x - amount, y: rect.y - amount, width: rect.width + amount * 2, height: rect.height + amount * 2 }; }
export function pdfPixelEnvelope(rect: Rect): Rect {
  const x = Math.floor(rect.x) || 0, y = Math.floor(rect.y) || 0;
  const result = { x, y, width: Math.ceil(rect.x + rect.width) - x, height: Math.ceil(rect.y + rect.height) - y };
  pixelRect(result, '像素包围区域'); return result;
}
/** Plan every allocation before drawing; source overflow never drops an effect. */
export function planPdfRasterTiles(regionId: string, regionPixels: Rect, sources: readonly RasterSourceInk[], geometry: PdfPageGeometry, budget?: PdfWorkBudget): RasterTileSpec[] {
  pixelRect(regionPixels, '替换区域');
  if (regionPixels.width > PDF_IMAGE_ROWS_MAX_SIDE || regionPixels.height > PDF_IMAGE_ROWS_MAX_SIDE
    || regionPixels.width * regionPixels.height > PDF_IMAGE_ROWS_MAX_PIXELS) throw new RangeError('PDF 替换区域超过单图像 16384 像素边长或 1600 万像素上限：' + regionId);
  for (const source of sources) {
    pixelRect(source.pixels, '源图形');
    const shadow = source.shadow;
    if (shadow && (![shadow.dx, shadow.dy, shadow.halo].every(Number.isFinite) || shadow.halo < 0)) throw new RangeError('PDF 阴影范围无效：' + source.elementId);
    const casts = shadow && overlaps(regionPixels, grow({ ...source.pixels, x: source.pixels.x + shadow.dx, y: source.pixels.y + shadow.dy }, shadow.halo));
    if (source.fullSource && overlaps(regionPixels, source.pixels) || casts) {
      // Subdividing the destination cannot make this required source smaller.
      const width = source.pixels.width + 4, height = source.pixels.height + 4, pixels = width * height;
      if (width > PDF_RASTER_MAX_WORK_SIDE || height > PDF_RASTER_MAX_WORK_SIDE || pixels * 4 + 1 > RESOURCE_LIMITS.scratchPixels
        || pixels * 16 + 8 > PDF_WORK_BYTES) throw new RangeError('PDF 效果的完整源图形超过本地画布或工作预算：' + source.elementId);
      if (pixels * 16 + 8 > PDF_WORK_BYTES - (budget?.usedBytes ?? 0)) throw new PdfCapacityError('batch-working-bytes', 'PDF 完整源图形的工作预算不足：' + source.elementId);
    }
  }
  const result: RasterTileSpec[] = [];
  const plan = (core: Rect, depth: number) => {
    let work = grow(core, 2);
    for (const source of sources) {
      if (source.fullSource && overlaps(core, source.pixels)) work = hull(work, grow(source.pixels, 2));
      if (source.shadow) {
        const { dx, dy, halo } = source.shadow;
        const reach = grow({ ...source.pixels, x: source.pixels.x + dx, y: source.pixels.y + dy }, halo);
        if (overlaps(core, reach)) work = hull(work, grow(source.pixels, 2));
      }
    }
    // Keep an integer global pixel lattice. A native shader phase is not a
    // completeness proof; source coverage above is established independently.
    work = pdfPixelEnvelope(work);
    const workPixels = work.width * work.height, corePixels = core.width * core.height;
    if (work.width <= PDF_RASTER_MAX_WORK_SIDE && work.height <= PDF_RASTER_MAX_WORK_SIDE
      && Math.max(4 * 300 * 150, workPixels * 4 + corePixels) <= RESOURCE_LIMITS.scratchPixels
      && Math.max(4 * 300 * 150 * 4, workPixels * 16) + corePixels * 8 <= PDF_WORK_BYTES - (budget?.usedBytes ?? 0)) {
      if (result.length >= 4096) throw new RangeError('PDF 单页栅格瓦片超过 4096 个');
      result.push(rasterTileSpec(regionId, work, core, geometry)); return;
    }
    if (depth >= 12 || core.width === 1 && core.height === 1) throw new PdfCapacityError('batch-working-bytes', 'PDF 局部源图形与阴影工作区超过当前容量：' + regionId);
    if (core.width >= core.height && core.width > 1) {
      const left = Math.floor(core.width / 2); plan({ ...core, width: left }, depth + 1); plan({ ...core, x: core.x + left, width: core.width - left }, depth + 1);
    } else {
      const top = Math.floor(core.height / 2); plan({ ...core, height: top }, depth + 1); plan({ ...core, y: core.y + top, height: core.height - top }, depth + 1);
    }
  };
  for (let y = regionPixels.y; y < regionPixels.y + regionPixels.height; y += 256) for (let x = regionPixels.x; x < regionPixels.x + regionPixels.width; x += 256) {
    plan({ x, y, width: Math.min(256, regionPixels.x + regionPixels.width - x), height: Math.min(256, regionPixels.y + regionPixels.height - y) }, 0);
  }
  return result;
}

/** One PDF image per replacement avoids independent image/clip edge AA. The
 * native Canvas work remains tiled; only one bounded row band is retained. */
export async function appendPdfRasterRegion(source: RasterPageSource, regionPixels: Rect, tiles: readonly RasterTileSpec[],
  page: PdfPageWriter, control: PdfControl): Promise<void> {
  pixelRect(regionPixels, '替换区域');
  const { width, height } = regionPixels;
  if (width > PDF_IMAGE_ROWS_MAX_SIDE || height > PDF_IMAGE_ROWS_MAX_SIDE
    || width * height > PDF_IMAGE_ROWS_MAX_PIXELS || !tiles.length || tiles.length > 4096) throw new RangeError('PDF 替换区域超过单图像容量');
  const scale = source.geometry.rasterPixelsPerLogicalPx;
  const cached = new Map<number, RgbTile>();
  let nextRow = 0;
  const cores = tiles.map(tile => {
    const core = { x: Math.round(tile.coreLogicalPx.x * scale) - regionPixels.x,
      y: Math.round(tile.coreLogicalPx.y * scale) - regionPixels.y, width: tile.corePixelRect.width, height: tile.corePixelRect.height };
    pixelRect(core, '替换区域核心');
    if (core.x < 0 || core.y < 0 || core.x + core.width > width || core.y + core.height > height) throw new RangeError('PDF 核心超出替换区域');
    return core;
  });
  try {
    const resource = await page.addRgbImageRows({ width, height, alpha: true, interpolate: false,
      async readRows(row, count): Promise<OwnedPdfImageRows> {
        throwIfAborted(control.signal);
        if (row !== nextRow || !Number.isSafeInteger(count) || count <= 0 || row + count > height || width * count * 3 > 64 * 1024) throw new RangeError('PDF 栅格区域行读取顺序无效');
        const reservations: { release(): void }[] = [];
        let rgb: Uint8Array | undefined, alpha: Uint8Array | undefined;
        try {
          reservations.push(control.budget.reserve('rgb', width * count * 3));
          reservations.push(control.budget.reserve('alpha', width * count));
          rgb = new Uint8Array(width * count * 3); alpha = new Uint8Array(width * count);
          let copied = 0;
          for (let index = 0; index < tiles.length; index++) {
            const core = cores[index], from = Math.max(row, core.y), to = Math.min(row + count, core.y + core.height);
            if (from >= to) continue;
            let tile = cached.get(index);
            if (!tile) { tile = await renderFinalSceneTile(source, tiles[index], control); cached.set(index, tile); }
            for (let y = from; y < to; y++) {
              const input = (y - core.y) * core.width, output = (y - row) * width + core.x;
              rgb.set(tile.rgb.subarray(input * 3, (input + core.width) * 3), output * 3);
              if (tile.alpha) alpha.set(tile.alpha.subarray(input, input + core.width), output);
              else alpha.fill(255, output, output + core.width);
              copied += core.width;
            }
            if (core.y + core.height <= row + count) { tile.release(); cached.delete(index); }
          }
          if (copied !== width * count) throw new Error('PDF 栅格核心未完整覆盖替换区域');
          nextRow += count;
          let released = false;
          return { rgb, alpha, release() { if (!released) { released = true; rgb!.fill(0); alpha!.fill(0); for (const reservation of reservations) reservation.release(); } } };
        } catch (error) { rgb?.fill(0); alpha?.fill(0); for (const reservation of reservations) reservation.release(); throw error; }
      },
    });
    throwIfAborted(control.signal);
    const x = regionPixels.x / scale, y = regionPixels.y / scale, w = width / scale, h = height / scale;
    const [a, b, c, d, e, f] = source.geometry.logicalToPdfPt;
    page.useState({ opacity: 1, blend: 'normal' });
    page.image(resource, [a * w, b * w, -c * h, -d * h, a * x + c * (y + h) + e, b * x + d * (y + h) + f]);
  } finally { for (const tile of cached.values()) tile.release(); cached.clear(); }
}

function pixelRect(rect: Rect, label: string): void {
  if (![rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) || rect.width <= 0 || rect.height <= 0
    || !Number.isSafeInteger(rect.x + rect.width) || !Number.isSafeInteger(rect.y + rect.height)) {
    throw new RangeError(`PDF ${label}必须是有界整数像素矩形`);
  }
}

/** Work and core use one page-wide pixel lattice, even far from the page origin. */
export function rasterTileSpec(regionId: string, workPixels: Rect, corePixels: Rect, geometry: PdfPageGeometry): RasterTileSpec {
  pixelRect(workPixels, '工作区域'); pixelRect(corePixels, '核心区域');
  if (workPixels.width > PDF_RASTER_MAX_WORK_SIDE || workPixels.height > PDF_RASTER_MAX_WORK_SIDE) throw new RangeError('PDF 局部工作区域超过 16384 像素边长上限');
  if (corePixels.x < workPixels.x || corePixels.y < workPixels.y
    || corePixels.x + corePixels.width > workPixels.x + workPixels.width
    || corePixels.y + corePixels.height > workPixels.y + workPixels.height) throw new RangeError('PDF 瓦片核心不在工作区域内');
  const scale = geometry.rasterPixelsPerLogicalPx;
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError('PDF 栅格比例无效');
  const toLogical = (rect: Rect): Rect => ({ x: rect.x / scale, y: rect.y / scale, width: rect.width / scale, height: rect.height / scale });
  const core = toLogical(corePixels), [a, b, c, d, e, f] = geometry.logicalToPdfPt;
  // Canvas rows run down; a PDF image's first sample row is at image-space y=1.
  const matrix: Matrix = [a * core.width, b * core.width, -c * core.height, -d * core.height,
    a * core.x + c * (core.y + core.height) + e, b * core.x + d * (core.y + core.height) + f];
  if (!matrix.every(Number.isFinite)) throw new RangeError('PDF 瓦片放置矩阵无效');
  return Object.freeze({ regionId, paddedLogicalPx: Object.freeze(toLogical(workPixels)), coreLogicalPx: Object.freeze(core),
    paddedPixelSize: Object.freeze({ width: workPixels.width, height: workPixels.height }),
    corePixelRect: Object.freeze({ x: corePixels.x - workPixels.x, y: corePixels.y - workPixels.y, width: corePixels.width, height: corePixels.height }),
    coreToPdfPt: Object.freeze(matrix) });
}

/** Bounds application-owned RGBA backing stores; excludes browser/GPU overhead. */
export function rasterTileBytes(tile: RasterTileSpec): { backing: number; readback: number; channels: number } {
  const { width, height } = tile.paddedPixelSize, core = tile.corePixelRect;
  pixelRect({ x: 0, y: 0, width, height }, '工作区域'); pixelRect(core, '核心区域');
  if (width > PDF_RASTER_MAX_WORK_SIDE || height > PDF_RASTER_MAX_WORK_SIDE || core.x < 0 || core.y < 0
    || core.x + core.width > width || core.y + core.height > height) throw new RangeError('PDF 瓦片尺寸无效');
  return { backing: 16 * width * height, readback: 4 * core.width * core.height, channels: 4 * core.width * core.height };
}

/**
 * Render the complete final scene, including off-trim shadow casters, into a
 * tile-local Stage. The caller must establish the working source coverage; this
 * routine deliberately makes no blur-radius or leaf-culling approximation.
 */
export async function renderFinalSceneTile(page: RasterPageSource, tile: RasterTileSpec, control: PdfControl): Promise<RgbTile> {
  throwIfAborted(control.signal);
  const scale = page.geometry.rasterPixelsPerLogicalPx, { width, height } = tile.paddedPixelSize;
  const ledger = rasterTileBytes(tile), core = tile.corePixelRect;
  if (!Number.isFinite(scale) || scale <= 0
    || Math.abs(tile.paddedLogicalPx.width * scale - width) > 1e-7
    || Math.abs(tile.paddedLogicalPx.height * scale - height) > 1e-7) throw new RangeError('PDF 瓦片比例不一致');
  const left = Math.round(tile.paddedLogicalPx.x * scale), top = Math.round(tile.paddedLogicalPx.y * scale);
  const expected = rasterTileSpec(tile.regionId, { x: left, y: top, width, height },
    { x: left + core.x, y: top + core.y, width: core.width, height: core.height }, page.geometry);
  const close = (actual: number, wanted: number) => Number.isFinite(actual) && Math.abs(actual - wanted) <= 1e-7;
  if (!(['x', 'y', 'width', 'height'] as const).every(key => close(tile.paddedLogicalPx[key], expected.paddedLogicalPx[key])
    && close(tile.coreLogicalPx[key], expected.coreLogicalPx[key])) || tile.coreToPdfPt.length !== 6
    || !tile.coreToPdfPt.every((value, index) => close(value, expected.coreToPdfPt[index]))) throw new RangeError('PDF 瓦片坐标不在统一像素网格');
  if (page.resources.pageId !== page.pageId || page.geometry.pageId !== page.pageId || !page.scene.pages[page.pageId]) throw new Error('PDF 页面资源不匹配');
  await control.yieldToEvents(); throwIfAborted(control.signal);
  // New HTML canvases briefly start at their native 300x150 default. Ratios are
  // changed at zero dimensions, before any work-sized backing store can exist.
  let releaseScratch: (() => void) | undefined;
  let backing: { release(): void } | undefined, readback: { release(): void } | undefined;
  let rgbReservation: { release(): void } | undefined, alphaReservation: { release(): void } | undefined;
  let stage: Konva.Stage | undefined, layer: Konva.Layer | undefined;
  const canvases: HTMLCanvasElement[] = [];
  let container: HTMLDivElement | undefined;
  let rgb: Uint8Array<ArrayBuffer> | undefined, alpha: Uint8Array<ArrayBuffer> | undefined;
  const autoDrawEnabled = Konva.autoDrawEnabled;
  try {
    try {
      // This complete scope is synchronous and draws explicitly. In particular,
      // a partially constructed Layer must not queue a RAF against a missing
      // canvas before its constructor can return an object we can destroy.
      Konva.autoDrawEnabled = false;
      // Reserve the entire worst-case tile before constructing any DOM canvas.
      // This also covers the short-lived 300x150 native constructor defaults.
      backing = control.budget.reserve('canvas-backing', Math.max(4 * 300 * 150 * 4, ledger.backing));
      readback = control.budget.reserve('rgba-readback', ledger.readback);
      rgbReservation = control.budget.reserve('rgb', core.width * core.height * 3);
      alphaReservation = control.budget.reserve('alpha', core.width * core.height);
      releaseScratch = reserveScratchPixels(Math.max(4 * 300 * 150, 4 * width * height + core.width * core.height));
      container = document.createElement('div');
      // Capture before getContext/setSize: a throwing Konva constructor never
      // assigns stage/layer, but its already-created backing still needs zeroing.
      // This synchronous scope cannot overlap another event-loop task.
      const createCanvas = Konva.Util.createCanvasElement;
      Konva.Util.createCanvasElement = () => { const canvas = createCanvas(); canvases.push(canvas); return canvas; };
      try {
        stage = new Konva.Stage({ container, width: 0, height: 0, listening: false });
        stage.bufferCanvas.setPixelRatio(1); stage.bufferHitCanvas.setPixelRatio(1);
        layer = new Konva.Layer({ listening: false });
        layer.getCanvas().setPixelRatio(1); layer.getHitCanvas().setPixelRatio(1);
        // The first Shape otherwise creates a 300x150 farbling probe after
        // all four backings have grown. Warm it while they are zero-sized;
        // capture also owns its Canvas if native context/readback fails.
        Konva.Util.isCanvasFarblingActive();
      } finally { Konva.Util.createCanvasElement = createCanvas; }
      stage.add(layer);
      stage.size({ width, height });
      // Cold-start ratio detection may create a temporary, already-zeroed
      // canvas. It still belongs in cleanup, but is not one of our backings.
      const backings = [stage.bufferCanvas._canvas, stage.bufferHitCanvas._canvas,
        layer.getNativeCanvasElement(), layer.getHitCanvas()._canvas];
      if (backings.some(canvas => canvas.width !== width || canvas.height !== height)) throw new Error('PDF 瓦片 backing 尺寸与预算不一致');
      const root = new Konva.Group({ x: -left, y: -top,
        scaleX: scale, scaleY: scale, listening: false });
      const bleed = page.geometry.contentClipLogicalPx;
      const background = new Konva.Rect({ ...bleed, listening: false });
      setShapePaint(background, page.geometry.trimLogicalPx, page.scene.pages[page.pageId].background, 'transparent', { x: bleed.x, y: bleed.y });
      root.add(background);
      for (const id of page.scene.pages[page.pageId].childIds) root.add(makeElement(page.scene, id, page.resources));
      layer.add(root);
      throwIfAborted(control.signal);
      layer.drawScene();
      throwIfAborted(control.signal);
      const context = layer.getNativeCanvasElement().getContext('2d');
      if (!context) throw new Error('PDF 无法读取 Canvas 像素');
      const rgba = context.getImageData(core.x, core.y, core.width, core.height).data;
      let opaque = true;
      for (let at = 3; at < rgba.length; at += 4) if (rgba[at] !== 255) { opaque = false; break; }
      rgb = new Uint8Array(core.width * core.height * 3);
      if (!opaque) alpha = new Uint8Array(core.width * core.height);
      else { alphaReservation.release(); alphaReservation = undefined; }
      for (let pixel = 0; pixel < core.width * core.height; pixel++) {
        const input = pixel * 4, output = pixel * 3;
        rgb[output] = rgba[input]; rgb[output + 1] = rgba[input + 1]; rgb[output + 2] = rgba[input + 2];
        if (alpha) alpha[pixel] = rgba[input + 3];
      }
    } finally {
      // Keep direct native references: global releaseCanvasOnDestroy is mutable.
      const failures: unknown[] = [];
      const clean = (action: () => void) => { try { action(); } catch (error) { failures.push(error); } };
      clean(() => { stage?.destroy(); }); clean(() => { layer?.destroy(); });
      for (const canvas of canvases) {
        clean(() => { canvas.width = 0; }); clean(() => { canvas.height = 0; });
      }
      clean(() => { container?.remove(); }); clean(() => { backing?.release(); });
      clean(() => { readback?.release(); });
      clean(() => { releaseScratch?.(); });
      Konva.autoDrawEnabled = autoDrawEnabled;
      if (failures.length) throw new AggregateError(failures, 'PDF 瓦片资源清理失败');
    }
  } catch (error) {
    rgb?.fill(0); alpha?.fill(0); rgbReservation?.release(); alphaReservation?.release();
    throw error;
  }
  let released = false;
  const release = () => { if (!released) { released = true; rgb!.fill(0); alpha?.fill(0); rgbReservation!.release(); alphaReservation?.release(); } };
  try { await control.yieldToEvents(); throwIfAborted(control.signal); }
  catch (error) { release(); throw error; }
  return { width: core.width, height: core.height, rgb: rgb!, ...(alpha ? { alpha } : {}), release };
}
