import Konva from 'konva';
import { assertPosterScene } from '@unidocs/doctype-poster';
import { fixture, reference, intersection, union, expand, integer, sha } from '../fixtures/m5/pdf-raster-scene.js';
import { acquirePageResources, releaseUnusedPageResources, resourceUsage } from '../../packages/view-poster/src/page-resources.js';
import { createPdfWorkBudget } from '../../packages/view-poster/src/pdf-budget.js';
import { buildPdfPrimitives } from '../../packages/view-poster/src/pdf-render.js';
import { normalizePdfSettings, pagePrintGeometry, type Rect } from '../../packages/view-poster/src/print-settings.js';
import { measurePdfShadowSupport, pdfPixelEnvelope, planPdfRasterTiles, renderFinalSceneTile, type RasterSourceInk } from '../../packages/view-poster/src/pdf-raster-region.js';
const pause = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const b64 = (bytes: Uint8Array | Uint8ClampedArray) => { let value = ''; for (let at = 0; at < bytes.length; at += 32768) value += String.fromCharCode(...bytes.subarray(at, at + 32768)); return btoa(value); };
type P = readonly [number, number, number, number];
const premul = (v: ArrayLike<number>, at = 0): P => [v[at] * v[at + 3] / 255, v[at + 1] * v[at + 3] / 255, v[at + 2] * v[at + 3] / 255, v[at + 3]];
const close = (a: P, b: P) => Math.abs(a[3] - b[3]) <= 1 + 1e-8 && a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= 2 + 1e-8);
function over(base: P, source: P, multiply = false): P {
  const a = source[3] / 255, b = base[3] / 255;
  return [0, 1, 2].map(c => multiply ? source[c] * (1 - b) + base[c] * (1 - a) + source[c] * base[c] / 255 : source[c] + base[c] * (1 - a)).concat(source[3] + base[3] * (1 - a)) as unknown as P;
}
function gradientCandidates(px: number, py: number, scale: number, shift: number, full: boolean): P[] | undefined {
  const n = scale * 32, x = (2 * px + 1) * 16 - n * (75 + shift), y = (2 * py + 1) * 16 - n * (35 + shift);
  if (x < 0 || y < 0 || x >= 100 * n || y >= 105 * n) return undefined;
  if (2 * (100 * x + 105 * y) !== 21025 * n) return undefined;
  return [[51, 204, 255, 170], [255, 255, 0, 102]].map(color => {
    let value = premul(color); if (!full) return value;
    const wx = (px + .5) / scale - shift, wy = (py + .5) / scale - shift;
    if (wx >= 25 && wx < 205 && wy >= 30 && wy < 125) value = over(premul([55, 121, 192, 128]), value);
    if (wx >= 105 && wx < 210 && wy >= 78 && wy < 130) value = over(value, premul([250, 255, 136, 255 * .45]), true);
    return value;
  });
}
function quantizedCoordinates(value: number): number[] {
  const scaled = value * 16, nearest = Math.round(scaled);
  return Math.abs(scaled - nearest) < 1e-8 ? [(nearest - 1) / 16, nearest / 16] : [Math.floor(scaled) / 16, Math.ceil(scaled) / 16];
}
function photoModel(px: number, py: number, scale: number, shift: number, raw: Uint8ClampedArray) {
  const x = (px + .5) / scale - shift - 120, y = (py + .5) / scale - shift - 155;
  if (x < 0 || y < 0 || x >= 70 || y >= 80) return undefined;
  if (x * scale <= .5 || y * scale <= .5 || (70 - x) * scale <= .5 || (80 - y) * scale <= .5) return { boundary: false, elementEdge: true, candidates: [] as P[] };
  const sx = 32 + x * .8, sy = 10 + y * .8;
  const boundary = [62, 80, 98].some(edge => Math.abs(sx - edge) <= .5 + 1e-8) || [35, 50, 65].some(edge => Math.abs(sy - edge) <= .5 + 1e-8);
  if (!boundary) return { boundary, candidates: [] as P[] };
  const sample = (x: number, y: number) => premul(raw, (y * 160 + x) * 4);
  const candidates: P[] = [];
  for (const qx of quantizedCoordinates(sx - .5)) for (const qy of quantizedCoordinates(sy - .5)) {
    const ix = Math.floor(qx), iy = Math.floor(qy), fx = qx - ix, fy = qy - iy;
    const v = [0, 0, 0, 0];
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) { const color = sample(ix + dx, iy + dy), weight = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
      for (let c = 0; c < 4; c++) v[c] += color[c] * weight; }
    // Frozen independent native calibration: 8-bit filter, then opacity.
    candidates.push(v.map(value => Math.floor(Math.floor(value + 1e-8) * .8)) as unknown as P);
  }
  return { boundary, candidates, sx, sy };
}
function calibrateFilterStages() {
  const rows = [];
  const source = document.createElement('canvas'); source.width = 2; source.height = 1;
  try {
    const input = source.getContext('2d')!, data = input.createImageData(2, 1);
    data.data.set([255, 0, 0, 255, 0, 255, 255, 128]); input.putImageData(data, 0, 0);
    for (const fraction of [0, .25, .5, .75, 1]) for (const opacity of [1, .8, .45, .5]) {
      const canvas = document.createElement('canvas'); canvas.width = 4; canvas.height = 2;
      try {
        const context = canvas.getContext('2d')!;
        context.globalAlpha = opacity; context.drawImage(source, .5 - 2 * fraction, 0, 4, 2);
        const rgba = context.getImageData(1, 0, 1, 1).data;
        const filtered = [255 * (1 - fraction), 128 * fraction, 128 * fraction, 255 * (1 - fraction) + 128 * fraction];
        const staged = filtered.map(value => Math.floor(Math.floor(value) * opacity)) as unknown as P;
        const valid = close(premul(rgba), staged);
        rows.push({ fraction, opacity, filtered, staged, actual: [...rgba], valid });
        if (!valid) throw new Error('The independent native filter/opacity calibration changed; review the model without relaxing its fixed residual bounds');
      } finally { canvas.width = canvas.height = 0; }
    }
  } finally { source.width = source.height = 0; }
  return rows;
}
export async function runM5PixelAcceptance() {
  const filterStageCalibration = calibrateFilterStages();
  const image = document.createElement('canvas'); image.width = 160; image.height = 100; const ctx = image.getContext('2d')!;
  for (const [color, x, y] of [['#fc3316', 0, 0], ['#00aacc80', 80, 0], ['#47cb22', 0, 50], ['#ffd800', 80, 50]] as const) { ctx.fillStyle = color; ctx.fillRect(x, y, 80, 50); } ctx.clearRect(62, 35, 36, 30);
  const blob = await new Promise<Blob>(resolve => image.toBlob(value => resolve(value!), 'image/png')), bytes = new Uint8Array(await blob.arrayBuffer()); image.width = image.height = 0;
  const cases: any[] = []; let failed = false;
  for (const variant of ['gradient', 'photo-1', 'all']) for (const scale of [1, 1.5625, 3.125]) for (const shift of [0, 10000]) {
    const scene = fixture(shift); if (variant !== 'all') { scene.elements = { [variant]: scene.elements[variant] }; scene.pages['page-1'].childIds = [variant]; }
    scene.assets.photo = { mediaType: 'image/png', width: 160, height: 100, byteLength: bytes.length }; assertPosterScene(scene);
    const lease = await acquirePageResources(scene, { photo: bytes }, 'page-1', { priority: 'export' });
    const base = createPdfWorkBudget(), control = { budget: base, signal: new AbortController().signal, yieldToEvents: pause };
    const geometry = pagePrintGeometry(scene, 'page-1', normalizePdfSettings({ rasterDpi: scale * 96 }));
    geometry.contentClipLogicalPx = { x: shift - 16, y: shift - 16, width: 416, height: 288 };
    const output = integer({ x: (shift - 16) * scale, y: (shift - 16) * scale, width: 416 * scale, height: 288 * scale });
    const work = integer({ x: (shift - 100) * scale, y: (shift - 100) * scale, width: 584 * scale, height: 456 * scale });
    const oracle = reference(scene, lease, work, scale, output, shift).data;
    const graphics = buildPdfPrimitives(scene, 'page-1', lease, geometry, control); let raw: Uint8ClampedArray | undefined;
    if (variant !== 'gradient') { const source = lease.imageSources.get('photo-1')!.source; const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 100; const context = canvas.getContext('2d')!;
      context.drawImage(source, 0, 0); raw = context.getImageData(0, 0, 160, 100).data; canvas.width = canvas.height = 0; }
    try {
      const sources: RasterSourceInk[] = [];
      for (const p of graphics.primitives) {
        const ink = expand(p.inkPage, 2 / scale), pixels = pdfPixelEnvelope({ x: ink.x * scale, y: ink.y * scale, width: ink.width * scale, height: ink.height * scale });
        const abs = p.node.getAbsoluteScale(), shadow = p.node.hasShadow() ? { dx: p.node.shadowOffsetX() * abs.x * scale, dy: p.node.shadowOffsetY() * abs.y * scale,
          halo: (await measurePdfShadowSupport(p.node.shadowBlur() * Math.min(Math.abs(abs.x * scale), Math.abs(abs.y * scale)), p.buffered, control)).haloPx } : undefined;
        const fullSource = p.elementId !== '$background' && (p.buffered || !!p.photo || !(p.node instanceof Konva.Rect) || p.transform[1] !== 0 || p.transform[2] !== 0 || p.reasons.includes('unsupported-gradient'));
        sources.push({ elementId: p.elementId, pixels, fullSource, shadow });
      }
      let firstGrid: Uint8ClampedArray | undefined;
      for (const grid of [0, 17]) {
        const assembled = new Uint8ClampedArray(oracle.length), tiles = [];
        for (let y = output.y - grid; y < output.y + output.height; y += 256) for (let x = output.x - grid; x < output.x + output.width; x += 256) {
          const core = intersection({ x, y, width: 256, height: 256 }, output); if (core) tiles.push(...planPdfRasterTiles('fixture', core, sources, geometry, base));
        }
        for (const spec of tiles) {
          const tile = await renderFinalSceneTile({ scene, pageId: 'page-1', resources: lease, geometry }, spec, control);
          const left = Math.round(spec.coreLogicalPx.x * scale) - output.x, top = Math.round(spec.coreLogicalPx.y * scale) - output.y;
          for (let y = 0; y < tile.height; y++) for (let x = 0; x < tile.width; x++) { const from = y * tile.width + x, to = ((top + y) * output.width + left + x) * 4;
            assembled[to] = tile.rgb[from * 3]; assembled[to + 1] = tile.rgb[from * 3 + 1]; assembled[to + 2] = tile.rgb[from * 3 + 2]; assembled[to + 3] = tile.alpha?.[from] ?? 255; }
          tile.release(); if (base.usedBytes) throw new Error('tile budget leaked');
        }
        const mismatches: any[] = [], invalid: any[] = []; let tiePixels = 0, photoBoundaryPixels = 0, smallDifferences = 0, gridChanges = 0, oracleInvalid = 0, gridInvalid = 0;
        for (let at = 0; at < assembled.length; at += 4) {
          const x = at / 4 % output.width + output.x, y = Math.floor(at / 4 / output.width) + output.y, actual = premul(assembled, at), expected = premul(oracle, at);
          const candidates = variant !== 'photo-1' ? gradientCandidates(x, y, scale, shift, variant === 'all') : undefined;
          const photo = raw ? photoModel(x, y, scale, shift, raw) : undefined;
          let valid = true, category = 'exact';
          if (candidates) { tiePixels++; category = 'exact-hard-stop-tie'; valid = candidates.some(value => close(actual, value)); if (!candidates.some(value => close(expected, value))) oracleInvalid++; }
          else if (photo?.boundary) { photoBoundaryPixels++; category = 'independent-photo-footprint'; valid = photo.candidates.some(value => close(actual, value)); if (!photo.candidates.some(value => close(expected, value))) oracleInvalid++; }
          else if (!assembled.subarray(at, at + 4).every((c, i) => c === oracle[at + i])) {
            const wx = (x + .5) / scale - shift, wy = (y + .5) / scale - shift;
            const halfPixel = .5 / scale;
            category = 'smooth-gradient-quantization'; valid = variant !== 'photo-1' && wx + halfPixel >= 75 && wx - halfPixel <= 175 && wy + halfPixel >= 35 && wy - halfPixel <= 140 && close(actual, expected);
            if (valid) smallDifferences++;
          }
          const changed = !assembled.subarray(at, at + 4).every((c, i) => c === oracle[at + i]);
          if (changed || !valid) { const record = { x, y, category, valid, expected: [...oracle.subarray(at, at + 4)], actual: [...assembled.subarray(at, at + 4)], ...(candidates ? { candidates } : {}), ...(photo?.boundary ? { photo } : {}) };
            mismatches.push(record); if (!valid) invalid.push(record); }
          if (firstGrid && !assembled.subarray(at, at + 4).every((c, i) => c === firstGrid![at + i])) { gridChanges++; if (!candidates && !photo?.boundary && !close(actual, premul(firstGrid, at))) gridInvalid++; }
        }
        const name = `${variant}-${scale * 96}-s${shift}-g${grid}`;
        await window.saveAcceptanceArtifact({ name, width: output.width, height: output.height, actualRgbaBase64: b64(assembled), ...(grid ? {} : { expectedRgbaBase64: b64(oracle) }), mismatches });
        if (invalid.length || oracleInvalid || gridInvalid) failed = true;
        cases.push({ name, variant, dpi: scale * 96, shift, grid, output, tiles: tiles.length, peakBytes: base.peakBytes, changed: mismatches.length, invalid: invalid.length,
          firstInvalid: invalid.slice(0, 3), oracleInvalid, gridInvalid, tiePixels, photoBoundaryPixels, smallDifferences, gridChanges, actualSha256: await sha(assembled), referenceSha256: await sha(oracle) });
        if (!firstGrid) firstGrid = assembled;
      }
    } finally { graphics.release(); lease.release(); releaseUnusedPageResources(); }
  }
  return { status: failed ? 'failed' : 'passed', filterStageCalibration, sourcePngSha256: await sha(bytes), cases, resourceUsage: resourceUsage(), userAgent: navigator.userAgent, dpr: devicePixelRatio, konva: Konva.version };
}
window.runAcceptance = runM5PixelAcceptance;

export interface M5PixelArtifact { name: string; width: number; height: number; actualRgbaBase64: string; expectedRgbaBase64?: string; mismatches: unknown[] }
declare global { interface Window { runAcceptance: typeof runM5PixelAcceptance; saveAcceptanceArtifact(artifact: M5PixelArtifact): Promise<void> } }
