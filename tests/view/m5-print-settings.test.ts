import { describe, expect, it } from 'vitest';
import { applyOperations, elementBase, initialPosterScene, type LegacyImageElement } from '../../packages/doctype-poster/src/index.js';
import { effectiveSourceDpi, imagePlacement, normalizePdfSettings, pagePrintGeometry, PDF_CROP_MARK_WIDTH_PT, type Matrix } from '../../packages/view-poster/src/print-settings.js';

const mm = 72 / 25.4;
function sceneAt(width = 960, height = 480) { const scene = initialPosterScene(3); scene.pages['page-1'].size = { width, height }; return scene; }
function picture(overrides: Partial<LegacyImageElement> = {}): LegacyImageElement {
  return { ...elementBase('Photo', 100, 100), type: 'image', assetId: 'photo', fit: 'cover', crop: { x: .25, y: .1, width: .5, height: .5 }, ...overrides };
}
describe('M5 print settings and physical page geometry', () => {
  it('makes screen and RGB print presets explicit without modifying the scene', () => {
    const screen = normalizePdfSettings(undefined), print = normalizePdfSettings({ preset: 'print-ready' });
    expect(screen).toEqual({ preset: 'screen', physical: { kind: 'logical-96ppi' }, perPage: {}, rasterDpi: 96, bleedMm: 0, cropMarks: false, photoQuality: .9, colorMode: 'rgb' });
    expect(print).toMatchObject({ rasterDpi: 300, bleedMm: 3, cropMarks: true, colorMode: 'rgb' });
    const scene = sceneAt(), original = structuredClone(scene), geometry = pagePrintGeometry(scene, 'page-1', screen);
    expect(geometry.mediaBoxPt).toEqual({ x: 0, y: 0, width: 720, height: 360 });
    expect(geometry.cropBoxPt).toEqual(geometry.mediaBoxPt); expect(geometry.bleedBoxPt).toEqual(geometry.trimBoxPt);
    expect(geometry.logicalToPdfPt).toEqual([.75, 0, 0, -.75, 0, 360]); expect(geometry.rasterPixelsPerLogicalPx).toBe(1);
    expect(geometry.cropMarkSegmentsPt).toHaveLength(0); expect(scene).toEqual(original);
  });
  it('positions trim, bleed and eight physical crop marks independently of raster DPI', () => {
    const geometry = pagePrintGeometry(sceneAt(), 'page-1', normalizePdfSettings({ preset: 'print-ready' }));
    expect(geometry.trimBoxPt.x).toBeCloseTo(10 * mm, 10); expect(geometry.trimBoxPt.y).toBeCloseTo(10 * mm, 10);
    expect(geometry.trimBoxPt.width).toBe(720); expect(geometry.trimBoxPt.height).toBe(360);
    expect(geometry.bleedBoxPt.x).toBeCloseTo(7 * mm, 10); expect(geometry.bleedBoxPt.width).toBeCloseTo(720 + 6 * mm, 10);
    expect(geometry.mediaBoxPt.width).toBeCloseTo(720 + 20 * mm, 10); expect(geometry.mediaBoxPt.height).toBeCloseTo(360 + 20 * mm, 10);
    expect(geometry.contentClipLogicalPx.x).toBeCloseTo(-3 * 96 / 25.4, 10); expect(geometry.contentClipLogicalPx.y).toBeCloseTo(-3 * 96 / 25.4, 10);
    expect(geometry.contentClipLogicalPx.width).toBeCloseTo(960 + 6 * 96 / 25.4, 10); expect(geometry.rasterPixelsPerLogicalPx).toBe(3.125);
    expect(geometry.cropMarkSegmentsPt).toHaveLength(8); expect(PDF_CROP_MARK_WIDTH_PT).toBe(.25);
    const [x0, y0, x1, y1] = geometry.cropMarkSegmentsPt[0];
    expect(x0).toBeCloseTo(10 * mm, 10); expect(x1).toBe(x0); expect(y0).toBeCloseTo(0, 10); expect(y1).toBeCloseTo(5 * mm, 10);
    expect(geometry.bleedBoxPt.y - y1).toBeCloseTo(2 * mm, 10);
    for (const [a, b, c, d] of geometry.cropMarkSegmentsPt) expect(Math.hypot(c - a, d - b)).toBeCloseTo(5 * mm, 10);
  });
  it('applies custom width proportionally and per-page overrides by stable ID', () => {
    const scene = applyOperations(sceneAt(600, 300), [{ type: 'addPage', pageId: 'portrait', name: 'Portrait' }]);
    if (scene.schemaVersion !== 3) throw new Error('test scene version');
    scene.pages.portrait.size = { width: 300, height: 600 }; scene.pageOrder.reverse();
    const settings = normalizePdfSettings({ preset: 'custom', physical: { kind: 'width-mm', widthMm: 100 }, perPage: { portrait: { kind: 'width-mm', widthMm: 210 } }, rasterDpi: 300 });
    const landscape = pagePrintGeometry(scene, 'page-1', settings), portrait = pagePrintGeometry(scene, 'portrait', settings);
    expect(landscape.trimBoxPt.width).toBeCloseTo(100 * mm, 10); expect(landscape.trimBoxPt.height).toBeCloseTo(50 * mm, 10);
    expect(portrait.trimBoxPt.width).toBeCloseTo(210 * mm, 10); expect(portrait.trimBoxPt.height).toBeCloseTo(420 * mm, 10);
    expect(portrait.rasterPixelsPerLogicalPx).toBeCloseTo(210 / 25.4, 10);
  });
  it('preserves legacy shared-page sizing and v4 per-page sizing', () => {
    for (const version of [1, 2, 4] as const) {
      const scene = initialPosterScene(version); scene.pageSize = { width: 640, height: 320 };
      if (scene.schemaVersion === 4) scene.pages['page-1'].size = { width: 128, height: 256 };
      const geometry = pagePrintGeometry(scene, 'page-1', normalizePdfSettings());
      expect(geometry.trimBoxPt.width).toBe(version === 4 ? 96 : 480); expect(geometry.trimBoxPt.height).toBe(version === 4 ? 192 : 240);
    }
  });
  it('resolves valid page IDs that also name inherited Object members', () => {
    const scene = sceneAt(); scene.pages = { toString: scene.pages['page-1'] }; scene.pageOrder = ['toString'];
    expect(pagePrintGeometry(scene, 'toString', normalizePdfSettings()).trimBoxPt.width).toBe(720);
  });
  it.each([{ rasterDpi: 71 }, { rasterDpi: 601 }, { rasterDpi: 99.5 }, { rasterDpi: Infinity }, { bleedMm: -1 }, { bleedMm: 26 }, { photoQuality: .09 }, { photoQuality: 1.01 }, { colorMode: 'cmyk' }, { cropMarks: 'yes' }, { preset: 'press' }, { rasterDpi: null }, { bleedMm: null }, { physical: null }, { physical: { kind: 'width-mm', widthMm: 0 } }, { physical: { kind: 'width-mm', widthMm: NaN } }])('rejects unsupported settings %j', input => {
    expect(() => normalizePdfSettings(input)).toThrow();
  });
  it('owns normalized nested settings and rejects oversize PDF media including mark space', () => {
    const input = { perPage: { 'page-1': { kind: 'width-mm', widthMm: 100 } } }, settings = normalizePdfSettings(input);
    input.perPage['page-1'].widthMm = 200; expect(settings.perPage['page-1']).toEqual({ kind: 'width-mm', widthMm: 100 });
    expect(() => pagePrintGeometry(sceneAt(100, 200), 'page-1', normalizePdfSettings({ physical: { kind: 'width-mm', widthMm: 3000 } }))).toThrow(/14,400/);
    expect(() => pagePrintGeometry(sceneAt(100, 100), 'page-1', normalizePdfSettings({ physical: { kind: 'width-mm', widthMm: 5080 }, cropMarks: true }))).toThrow(/14,400/);
    expect(pagePrintGeometry(sceneAt(100, 100), 'page-1', normalizePdfSettings({ physical: { kind: 'width-mm', widthMm: 5080 } })).mediaBoxPt.width).toBe(14_400);
    expect(() => pagePrintGeometry(sceneAt(), 'absent', normalizePdfSettings())).toThrow();
  });
});

describe('M5 source image geometry and effective DPI', () => {
  it('uses centered contain for both rectangular and nonrectangular masks and ignores cover crop', () => {
    for (const mask of ['rect', 'ellipse', 'diamond'] as const) {
      const placement = imagePlacement(picture({ fit: 'contain', mask }), { width: 400, height: 200 });
      expect(placement.branch).toBe('contain'); expect(placement.sourcePixelToLocalLogicalPx).toEqual([.25, 0, 0, .25, 0, 25]);
      expect(placement.sourceRectPx).toEqual({ x: 0, y: 0, width: 400, height: 200 });
    }
  });
  it('preserves rectangular nonuniform cover and the distinct uniform masked-cover branch', () => {
    const rect = imagePlacement(picture(), { width: 400, height: 200 }), masked = imagePlacement(picture({ mask: 'ellipse' }), { width: 400, height: 200 });
    expect(rect.branch).toBe('rect-cover'); expect(rect.sourcePixelToLocalLogicalPx).toEqual([.5, 0, 0, 1, -50, -20]);
    expect(rect.sourceRectPx).toEqual({ x: 100, y: 20, width: 200, height: 100 });
    expect(masked.branch).toBe('masked-cover'); expect(masked.sourcePixelToLocalLogicalPx).toEqual([.5, 0, 0, .5, -50, -10]);
    // The existing masked branch ignores crop.height: the final 10 logical px
    // fall beyond the image bottom, so the contributing source stops at y=200.
    expect(masked.sourceRectPx).toEqual({ x: 100, y: 20, width: 200, height: 180 });
    expect(masked.localFramePx).toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });
  it.each([
    [[.24, 0, 0, .24, 0, 0], 300], [[0, .24, -.24, 0, 900, -20], 300],
    [[-.5, 0, 0, .25, 2, 3], 144], [[.24, 0, 0, 1.2, 0, 0], 60],
    [[1, 0, 1, 1, 0, 0], 72 / ((1 + Math.sqrt(5)) / 2)],
  ] as [Matrix, number][])('computes minimum source DPI from singular stretch %j', (matrix, dpi) => { expect(effectiveSourceDpi(matrix)).toBeCloseTo(dpi, 10); });
  it.each(([[0, 0, 0, 0, 0, 0], [1, 1, 1, 1, 0, 0], [Infinity, 0, 0, 1, 0, 0], [1, 0, 0, 1, NaN, 0]] as Matrix[]).map(matrix => [matrix] as const))('rejects degenerate/nonfinite source transforms %j', matrix => { expect(() => effectiveSourceDpi(matrix)).toThrow(RangeError); });
  it('rejects invalid image dimensions and keeps raster DPI separate from source DPI', () => {
    expect(() => imagePlacement(picture(), { width: 0, height: 200 })).toThrow();
    const geometry = pagePrintGeometry(sceneAt(), 'page-1', normalizePdfSettings({ rasterDpi: 600 }));
    expect(geometry.rasterPixelsPerLogicalPx).toBe(6.25); expect(effectiveSourceDpi([.75, 0, 0, -.75, 0, 0])).toBe(96);
  });
});
