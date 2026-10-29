import { afterEach, describe, expect, it, vi } from 'vitest';
import { initialPosterScene } from '@unidocs/doctype-poster';
import { createPdfWorkBudget, PDF_WORK_BYTES, PdfCapacityError } from '../../packages/view-poster/src/pdf-budget.js';
import { normalizePdfSettings, pagePrintGeometry, type Matrix } from '../../packages/view-poster/src/print-settings.js';
import { planPdfRasterTiles, rasterTileBytes, rasterTileSpec, renderFinalSceneTile, type RasterPageSource } from '../../packages/view-poster/src/pdf-raster-region.js';

const transform = (m: Matrix, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const geometry = () => pagePrintGeometry(initialPosterScene(4), 'page-1', normalizePdfSettings({ preset: 'print-ready' }));
afterEach(() => vi.unstubAllGlobals());

describe('M5 raster placement and allocation contract', () => {
  it('maps the top and bottom image samples through the same page lattice at 300 DPI', () => {
    const page = geometry(), scale = page.rasterPixelsPerLogicalPx;
    const tile = rasterTileSpec('test', { x: 31248, y: -64, width: 256, height: 128 }, { x: 31300, y: -17, width: 100, height: 40 }, page);
    const upperLeft = transform(tile.coreToPdfPt, 0, 1), lowerRight = transform(tile.coreToPdfPt, 1, 0);
    const wantedTop = transform(page.logicalToPdfPt, 31300 / scale, -17 / scale);
    const wantedBottom = transform(page.logicalToPdfPt, 31400 / scale, 23 / scale);
    upperLeft.forEach((value, i) => expect(value).toBeCloseTo(wantedTop[i], 9));
    lowerRight.forEach((value, i) => expect(value).toBeCloseTo(wantedBottom[i], 9));
    expect(tile.corePixelRect).toEqual({ x: 52, y: 47, width: 100, height: 40 });
    expect(Object.isFrozen(tile.coreToPdfPt)).toBe(true);
    expect(Object.isFrozen(tile.paddedLogicalPx)).toBe(true);
  });

  it('adjacent cores meet at exactly the same logical and PDF coordinates', () => {
    const page = geometry();
    const a = rasterTileSpec('a', { x: -8, y: -8, width: 272, height: 272 }, { x: 0, y: 0, width: 256, height: 256 }, page);
    const b = rasterTileSpec('b', { x: 248, y: -8, width: 272, height: 272 }, { x: 256, y: 0, width: 256, height: 256 }, page);
    expect(a.coreLogicalPx.x + a.coreLogicalPx.width).toBe(b.coreLogicalPx.x);
    expect(transform(a.coreToPdfPt, 1, 1)).toEqual(transform(b.coreToPdfPt, 0, 1));
    expect(transform(a.coreToPdfPt, 1, 0)).toEqual(transform(b.coreToPdfPt, 0, 0));
  });

  it('accounts for all four Konva backings, exact core readback and separate channels', () => {
    const tile = rasterTileSpec('bounded', { x: 0, y: 0, width: 512, height: 400 }, { x: 32, y: 40, width: 440, height: 300 }, geometry());
    expect(rasterTileBytes(tile)).toEqual({ backing: 4 * 4 * 512 * 400, readback: 4 * 440 * 300, channels: 4 * 440 * 300 });
  });

  it.each([
    [{ x: 0, y: 0, width: 16385, height: 10 }, { x: 0, y: 0, width: 1, height: 1 }],
    [{ x: 0, y: 0, width: 20, height: 10 }, { x: -1, y: 0, width: 1, height: 1 }],
    [{ x: .5, y: 0, width: 20, height: 10 }, { x: 1, y: 0, width: 1, height: 1 }],
    [{ x: Number.MAX_SAFE_INTEGER, y: 0, width: 20, height: 10 }, { x: 1, y: 0, width: 1, height: 1 }],
  ])('rejects invalid work/core geometry before allocating', (work, core) => {
    expect(() => rasterTileSpec('invalid', work, core, geometry())).toThrow(RangeError);
  });

  it('revalidates forged logical coordinates before touching DOM or reserving backing stores', async () => {
    const page = geometry(), budget = createPdfWorkBudget();
    const tile = rasterTileSpec('forged', { x: 0, y: 0, width: 32, height: 32 }, { x: 8, y: 8, width: 16, height: 16 }, page);
    const forged = { ...tile, coreLogicalPx: { ...tile.coreLogicalPx, x: tile.coreLogicalPx.x + 1 } };
    await expect(renderFinalSceneTile({ geometry: page } as RasterPageSource, forged,
      { budget, signal: new AbortController().signal, yieldToEvents: async () => {} })).rejects.toThrow('统一像素网格');
    expect(budget.peakBytes).toBe(0);
  });

  it('rejects intrinsically oversized full sources with the element identity before destination subdivision', () => {
    expect(() => planPdfRasterTiles('region', { x: 0, y: 0, width: 1, height: 1 },
      [{ elementId: 'large-glyph', pixels: { x: -100, y: -100, width: 4000, height: 3000 }, fullSource: true }], geometry())).toThrow(/工作预算.*large-glyph/);
    expect(() => planPdfRasterTiles('region', { x: 0, y: 0, width: 1, height: 1 },
      [{ elementId: 'off-trim-shadow', pixels: { x: -4000, y: 0, width: 4000, height: 3000 }, fullSource: false, shadow: { dx: 4000, dy: 0, halo: 8 } }], geometry())).toThrow(/工作预算.*off-trim-shadow/);
  });

  it('admits complete text and off-trim shadow sources wider than 512 pixels without reducing DPI', () => {
    const region = { x: 0, y: 0, width: 100, height: 100 }, page = geometry();
    for (const source of [
      { elementId: 'wide-text', pixels: { x: -100, y: -100, width: 600, height: 200 }, fullSource: true },
      { elementId: 'wide-shadow', pixels: { x: -800, y: 0, width: 600, height: 200 }, fullSource: false, shadow: { dx: 800, dy: 0, halo: 8 } },
    ]) {
      const tiles = planPdfRasterTiles('region', region, [source], page);
      expect(tiles).toHaveLength(1); expect(tiles[0].paddedPixelSize.width).toBeGreaterThan(512);
      expect(tiles[0].corePixelRect).toMatchObject({ width: 100, height: 100 });
      expect(tiles[0].paddedLogicalPx.x).toBeLessThanOrEqual(source.pixels.x / page.rasterPixelsPerLogicalPx);
    }
  });

  it('distinguishes retained batch memory from intrinsically unsupported source dimensions', () => {
    const budget = createPdfWorkBudget(), retained = budget.reserve('writer-chunks', PDF_WORK_BYTES - 1024);
    try { expect(() => planPdfRasterTiles('region', { x: 0, y: 0, width: 1, height: 1 },
      [{ elementId: 'wide-text', pixels: { x: -100, y: -100, width: 600, height: 200 }, fullSource: true }], geometry(), budget)).toThrow(PdfCapacityError); }
    finally { retained.release(); }
    expect(budget.usedBytes).toBe(0);
  });

  it.each(['backing', 'readback', 'scratch'] as const)('rejects %s exhaustion before constructing any DOM canvas and releases partial reservations', async phase => {
    const scene = initialPosterScene(4), page = geometry(), budget = createPdfWorkBudget();
    const createElement = vi.fn(() => { throw new Error('DOM must not be reached'); });
    vi.stubGlobal('document', { createElement });
    const size = phase === 'scratch' ? { width: 2000, height: 2000 } : { width: 600, height: 200 };
    const tile = rasterTileSpec('pre-admission', { x: 0, y: 0, ...size }, { x: 0, y: 0, width: 1, height: 1 }, page);
    const retainedBytes = phase === 'scratch' ? 0 : PDF_WORK_BYTES - (phase === 'backing' ? 1 : rasterTileBytes(tile).backing);
    const retained = budget.reserve('writer-chunks', retainedBytes);
    try {
      const source = { scene, pageId: 'page-1', geometry: page, resources: { pageId: 'page-1' } } as RasterPageSource;
      await expect(renderFinalSceneTile(source, tile, { budget, signal: new AbortController().signal, yieldToEvents: async () => {} })).rejects.toThrow();
      expect(createElement).not.toHaveBeenCalled(); expect(budget.usedBytes).toBe(retainedBytes);
    } finally { retained.release(); }
    expect(budget.usedBytes).toBe(0);
  });

  it('keeps ordinary large backdrops out of full-source admission and covers every core pixel once', () => {
    const region = { x: 0, y: 0, width: 600, height: 300 }, page = geometry();
    const tiles = planPdfRasterTiles('region', region,
      [{ elementId: 'background', pixels: { x: -200, y: -200, width: 2000, height: 2000 }, fullSource: false }], page);
    const counts = new Uint8Array(region.width * region.height);
    for (const tile of tiles) {
      expect(tile.paddedPixelSize.width).toBeLessThanOrEqual(512); expect(tile.paddedPixelSize.height).toBeLessThanOrEqual(512);
      const x = Math.round(tile.coreLogicalPx.x * page.rasterPixelsPerLogicalPx), y = Math.round(tile.coreLogicalPx.y * page.rasterPixelsPerLogicalPx);
      for (let dy = 0; dy < tile.corePixelRect.height; dy++) for (let dx = 0; dx < tile.corePixelRect.width; dx++) counts[(y + dy) * region.width + x + dx]++;
    }
    expect(counts.every(value => value === 1)).toBe(true);
  });

  it('refuses oversized single-image replacements instead of silently lowering the requested DPI', () => {
    expect(() => planPdfRasterTiles('large-region', { x: 0, y: 0, width: 16385, height: 1 }, [], geometry())).toThrow(/16384/);
    expect(() => planPdfRasterTiles('large-region', { x: 0, y: 0, width: 4096, height: 4096 }, [], geometry())).toThrow(/1600/);
    expect(planPdfRasterTiles('poster-300dpi', { x: 0, y: 0, width: 3375, height: 4500 }, [], geometry()).length).toBeGreaterThan(0);
  });
});
