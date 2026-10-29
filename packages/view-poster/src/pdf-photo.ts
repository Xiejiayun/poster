import type { ImageElement, OutlineCommand } from '@unidocs/doctype-poster';
import { imagePlacement, type Rect } from './print-settings.js';
import type { PdfGraphics, PdfPageWriter, PdfResource, OwnedPdfImageRows } from './pdf-writer.js';
import { DEFAULT_PDF_WRITER_LIMITS } from './pdf-writer.js';
import type { PdfControl } from './pdf-render.js';
import { imageMaskRadius, polygonPoints } from './render.js';
import { reserveScratchPixels, throwIfAborted } from './page-resources.js';

const SCAN_SIDE = 512;
const MAX_SOURCE_PIXELS = 16_000_000;
export interface PdfPhotoInput {
  readonly element: ImageElement;
  /** The page lease's actual decoded/adjusted source; never original JPEG bytes. */
  readonly source: HTMLImageElement | HTMLCanvasElement;
  readonly sourceSizePx: { readonly width: number; readonly height: number };
  readonly photoQuality: number;
}

function rectangle(rect: Rect): OutlineCommand[] {
  const { x, y, width, height } = rect;
  return [{ type: 'M', values: [x, y] }, { type: 'L', values: [x + width, y] },
    { type: 'L', values: [x + width, y + height] }, { type: 'L', values: [x, y + height] }, { type: 'Z', values: [] }];
}
function arc(commands: OutlineCommand[], cx: number, cy: number, rx: number, ry: number, from: number): void {
  // Four cubics per quarter keep ellipse approximation well below a source
  // pixel even for large frames; Canvas uses a true ellipse/roundRect path.
  const step = Math.PI / 8, k = 4 / 3 * Math.tan(step / 4);
  for (let i = 0; i < 4; i++) {
    const a = from + step * i, b = a + step;
    commands.push({ type: 'C', values: [cx + rx * (Math.cos(a) - k * Math.sin(a)), cy + ry * (Math.sin(a) + k * Math.cos(a)),
      cx + rx * (Math.cos(b) + k * Math.sin(b)), cy + ry * (Math.sin(b) - k * Math.cos(b)), cx + rx * Math.cos(b), cy + ry * Math.sin(b)] });
  }
}
function maskPath(element: ImageElement): OutlineCommand[] {
  const { width, height, mask } = element;
  if (!mask || mask === 'rect') return rectangle({ x: 0, y: 0, width, height });
  if (mask === 'ellipse') {
    const commands: OutlineCommand[] = [{ type: 'M', values: [width, height / 2] }];
    for (let i = 0; i < 4; i++) arc(commands, width / 2, height / 2, width / 2, height / 2, i * Math.PI / 2);
    commands.push({ type: 'Z', values: [] }); return commands;
  }
  if (mask === 'rounded') {
    const r = imageMaskRadius(width, height), commands: OutlineCommand[] = [{ type: 'M', values: [r, 0] }, { type: 'L', values: [width - r, 0] }];
    arc(commands, width - r, r, r, r, -Math.PI / 2); commands.push({ type: 'L', values: [width, height - r] });
    arc(commands, width - r, height - r, r, r, 0); commands.push({ type: 'L', values: [r, height] });
    arc(commands, r, height - r, r, r, Math.PI / 2); commands.push({ type: 'L', values: [0, r] });
    arc(commands, r, r, r, r, Math.PI); commands.push({ type: 'Z', values: [] }); return commands;
  }
  if (mask !== 'diamond' && mask !== 'triangle' && mask !== 'star') throw new TypeError('PDF 图片遮罩无效');
  const points = polygonPoints(mask, width, height), commands: OutlineCommand[] = [];
  for (let i = 0; i < points.length; i += 2) commands.push({ type: i === 0 ? 'M' : 'L', values: [points[i], points[i + 1]] });
  commands.push({ type: 'Z', values: [] }); return commands;
}
function* scanTiles(width: number, height: number): Generator<Rect> {
  for (let y = 0; y < height; y += SCAN_SIDE) for (let x = 0; x < width; x += SCAN_SIDE)
    yield { x, y, width: Math.min(SCAN_SIDE, width - x), height: Math.min(SCAN_SIDE, height - y) };
}

async function withPixels<T>(input: PdfPhotoInput, work: Rect, control: PdfControl,
  callback: (canvas: HTMLCanvasElement, rgba: Uint8ClampedArray) => Promise<T> | T): Promise<T> {
  throwIfAborted(control.signal);
  const pixels = work.width * work.height;
  let canvas: HTMLCanvasElement | undefined;
  const reservations: { release(): void }[] = [];
  let releaseScratch: (() => void) | undefined;
  try {
    // Account for HTMLCanvasElement's constructor backing before creating it.
    reservations.push(control.budget.reserve('canvas-backing', 300 * 150 * 4));
    releaseScratch = reserveScratchPixels(Math.max(300 * 150, pixels * 2));
    canvas = document.createElement('canvas'); canvas.width = 0; canvas.height = 0;
    reservations.pop()!.release();
    reservations.push(control.budget.reserve('canvas-backing', pixels * 4));
    canvas.width = work.width; canvas.height = work.height;
    const context = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
    if (!context) throw new Error('PDF 图片画布不可用');
    // Read native source pixels; neither the alpha scan nor a channel strip
    // changes the image grid or creates separately painted PDF tiles.
    context.drawImage(input.source, work.x, work.y, work.width, work.height, 0, 0, work.width, work.height);
    reservations.push(control.budget.reserve('rgba-readback', pixels * 4));
    const rgba = context.getImageData(0, 0, work.width, work.height).data;
    throwIfAborted(control.signal);
    return await callback(canvas, rgba);
  } finally {
    if (canvas) { canvas.width = 0; canvas.height = 0; }
    for (const reservation of reservations) reservation.release(); releaseScratch?.();
  }
}
function jpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (!blob || blob.type !== 'image/jpeg') reject(new Error('PDF 照片 JPEG 编码失败'));
    else resolve(blob);
  }, 'image/jpeg', quality));
}

async function opaqueImage(input: PdfPhotoInput, page: PdfPageWriter, control: PdfControl): Promise<PdfResource> {
  const { width, height } = input.sourceSizePx, pixels = width * height;
  let backing: { release(): void } | undefined, output: { release(): void } | undefined;
  let construction: { release(): void } | undefined, copy: { release(): void } | undefined;
  let releaseScratch: (() => void) | undefined, canvas: HTMLCanvasElement | undefined, blob: Blob | undefined;
  try {
    // Application-owned phase 1: native-sized canvas plus a file-sized Blob
    // allowance. Browser/native encoder memory is outside this ledger. A Blob
    // exceeding the file cap is rejected on delivery without making a JS copy;
    // this allowance is not a guarantee of the encoder's native peak memory.
    backing = control.budget.reserve('canvas-backing', pixels * 4);
    const blobBound = DEFAULT_PDF_WRITER_LIMITS.maxFileBytes;
    output = control.budget.reserve('codec', blobBound);
    construction = control.budget.reserve('canvas-backing', 300 * 150 * 4);
    releaseScratch = reserveScratchPixels(Math.max(300 * 150, pixels));
    canvas = document.createElement('canvas'); canvas.width = 0; canvas.height = 0;
    construction.release(); construction = undefined; canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d', { colorSpace: 'srgb' });
    if (!context) throw new Error('PDF 图片画布不可用');
    context.drawImage(input.source, 0, 0);
    throwIfAborted(control.signal); blob = await jpegBlob(canvas, input.photoQuality);
    // toBlob's callback has completed. Drop backing before allocating the copy;
    // no later continuation writes dimensions or invokes the encoder again.
    canvas.width = 0; canvas.height = 0; canvas = undefined;
    backing.release(); backing = undefined; releaseScratch(); releaseScratch = undefined;
    throwIfAborted(control.signal);
    if (blob.size > blobBound) throw new RangeError('PDF 照片编码超过预留上限');
    // Phase 2 owns the exact Blob plus its arrayBuffer. The writer accounts for
    // its own copied stream blocks while these two buffers remain alive.
    output.release(); output = undefined; output = control.budget.reserve('codec', blob.size);
    copy = control.budget.reserve('codec', blob.size);
    const bytes = new Uint8Array(await blob.arrayBuffer()); throwIfAborted(control.signal);
    return page.addJpeg({ width, height, rgbJpeg: bytes, interpolate: true });
  } finally {
    blob = undefined; if (canvas) { canvas.width = 0; canvas.height = 0; }
    backing?.release(); output?.release(); construction?.release(); copy?.release(); releaseScratch?.();
  }
}

async function imageRows(input: PdfPhotoInput, row: number, count: number, control: PdfControl): Promise<OwnedPdfImageRows> {
  await control.yieldToEvents(); throwIfAborted(control.signal);
  const width = input.sourceSizePx.width, pixels = width * count;
  return withPixels(input, { x: 0, y: row, width, height: count }, control, (_canvas, rgba) => {
    const rgbLease = control.budget.reserve('rgb', pixels * 3);
    let alphaLease: { release(): void } | undefined;
    try {
      alphaLease = control.budget.reserve('alpha', pixels);
      let rgb: Uint8Array | undefined = new Uint8Array(pixels * 3), alpha: Uint8Array | undefined = new Uint8Array(pixels);
      for (let pixel = 0; pixel < pixels; pixel++) {
        rgb[pixel * 3] = rgba[pixel * 4]; rgb[pixel * 3 + 1] = rgba[pixel * 4 + 1]; rgb[pixel * 3 + 2] = rgba[pixel * 4 + 2]; alpha[pixel] = rgba[pixel * 4 + 3];
      }
      return { get rgb() { if (!rgb) throw new Error('PDF 照片行已释放'); return rgb; },
        get alpha() { if (!alpha) throw new Error('PDF 照片行已释放'); return alpha; },
        release() { rgb = undefined; alpha = undefined; rgbLease.release(); alphaLease!.release(); } };
    } catch (error) { alphaLease?.release(); rgbLease.release(); throw error; }
  });
}

/** Called in the element's local coordinate system, with its absolute effects
 * already selected by the renderer. It never applies that transform/opacity a
 * second time. One continuous image avoids antialiased internal clip seams.
 * The surrounding page transaction owns rollback on any failure. */
export async function appendPdfPhoto(input: PdfPhotoInput, page: PdfPageWriter, graphics: PdfGraphics, control: PdfControl): Promise<void> {
  throwIfAborted(control.signal);
  const { width, height } = input.sourceSizePx;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > 4096 || height > 4096 || width * height > MAX_SOURCE_PIXELS
    || !Number.isFinite(input.photoQuality) || input.photoQuality < 0.1 || input.photoQuality > 1) throw new RangeError('PDF 照片尺寸或质量无效');
  const image = input.source instanceof HTMLImageElement;
  if ((image && (!input.source.complete || input.source.naturalWidth !== width || input.source.naturalHeight !== height))
    || (!image && (input.source.width !== width || input.source.height !== height))) throw new Error('PDF 照片实际源尺寸不匹配');
  const placement = imagePlacement(input.element, input.sourceSizePx), [sx, , , sy, tx, ty] = placement.sourcePixelToLocalLogicalPx;
  const commands = maskPath(input.element);
  // The actual leased source is stable for the page lifetime. Scan it in small
  // blocks before selecting normalized JPEG or a lossless RGB+SMask image.
  let opaque = true;
  for (const tile of scanTiles(width, height)) {
    await control.yieldToEvents(); throwIfAborted(control.signal);
    const tileOpaque = await withPixels(input, tile, control, (_canvas, rgba) => {
      for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return false;
      return true;
    });
    if (!tileOpaque) { opaque = false; break; }
  }
  const resource = opaque ? await opaqueImage(input, page, control) : await page.addRgbImageRows({ width, height, alpha: true,
    interpolate: true, readRows: (row, count) => imageRows(input, row, count, control) });
  throwIfAborted(control.signal);
  graphics.save(); await graphics.clip(commands, 'nonzero');
  graphics.image(resource, [sx * width, 0, 0, -sy * height, tx, ty + sy * height]);
  graphics.restore();
}
