import { readFile } from 'node:fs/promises';
import { crc32, deflateSync } from 'node:zlib';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { assertPerformancePng, assertPerformanceSvg, performanceDistribution, validatePerformanceSamples, type PerformanceCount, type PerformanceScenario, type PerformanceSample } from '../../scripts/performance-evidence.ts';
import { evidenceHash } from '../../scripts/evidence-files.ts';
import { performanceScene, PERFORMANCE_TARGET } from '../performance/scenes.ts';
import { createTextEngine, type TextLayout } from '../../packages/doctype-poster/src/text-layout/index.ts';
import type { PosterDraftScene, PosterDraftSceneV4 } from '../../packages/doctype-poster/src/index.ts';
import { exportSvg } from '../../packages/view-poster/src/vector-export.ts';

const resources = vi.hoisted(() => ({ layouts: new Map<string, TextLayout>() }));
// Exercise the real SVG serializer with real bundled-font outlines in Node.
// Only the browser resource lease is adapted; this is not browser acceptance.
vi.mock('../../packages/view-poster/src/render.js', () => ({
  acquirePageResources: async () => ({ key: 'performance-pure-fixture', textLayouts: resources.layouts, release() {} }),
  pageResourceKey: () => 'performance-pure-fixture', missingGlyphs: () => [], textOverflows: () => [],
}));

function scenario(): PerformanceScenario {
  const samples: PerformanceSample[] = [];
  for (const gesture of ['drag', 'zoom', 'undo'] as const) for (let iteration = 0; iteration < 35; iteration++) {
    samples.push({ gesture, iteration, warmup: iteration < 5, animationFrames: 1,
      eventType: { drag: 'mousemove', zoom: 'wheel', undo: 'keydown' }[gesture],
      inputToCanvasMs: iteration + 2, handlerToCanvasMs: iteration + 1, dispatchDelayMs: 1,
      ...(gesture === 'drag' ? { mouseUpCommandToSettledMs: 1 } : {}) });
  }
  return { count: 100, samples, exports: {}, checks: [] };
}
describe('Same-run performance sample contract', () => {
  it('uses the thirty measured values for the unchanged nearest-rank percentiles', () => {
    const result = validatePerformanceSamples(scenario());
    expect(result.drag).toEqual({ samples: 30, p50: 21, p95: 35, maximum: 36 });
    expect(result.undo).toEqual(result.drag); expect(result.zoom).toEqual(result.drag);
    expect(performanceDistribution(Array.from({ length: 30 }, (_, index) => 30 - index))).toEqual({ samples: 30, p50: 15, p95: 29, maximum: 30 });
  });
  it('rejects duplicate samples even when their count still matches', () => {
    const value = scenario(); value.samples[0] = { ...value.samples[1] };
    expect(() => validatePerformanceSamples(value)).toThrow('Duplicate');
  });
  it.each([
    ['missing sample', (value: PerformanceScenario) => { value.samples.pop(); }],
    ['misclassified warmup', (value: PerformanceScenario) => { value.samples[5].warmup = true; }],
    ['wrong input event', (value: PerformanceScenario) => { value.samples[0].eventType = 'wheel'; }],
    ['inconsistent timing', (value: PerformanceScenario) => { value.samples[0].handlerToCanvasMs = 100; }],
    ['nonfinite timing', (value: PerformanceScenario) => { value.samples[0].inputToCanvasMs = NaN; }],
    ['zero frame count', (value: PerformanceScenario) => { value.samples[0].animationFrames = 0; }],
    ['unmeasured drag settle', (value: PerformanceScenario) => { delete value.samples[0].mouseUpCommandToSettledMs; }],
    ['extra measurement', (value: PerformanceScenario) => { value.samples.push({ ...value.samples[0] }); }],
  ] as const)('rejects %s', (_name, mutate) => {
    const value = scenario(); mutate(value); expect(() => validatePerformanceSamples(value)).toThrow();
  });
});

function movedScene(count: PerformanceCount = 100): PosterDraftSceneV4 {
  const scene = performanceScene(count);
  if (scene.schemaVersion !== 4) throw new Error('Performance fixtures must use the current v4 scene');
  scene.elements[PERFORMANCE_TARGET.id].transform[4] += 32; return scene;
}
const exported = new Map<number, string>();
beforeAll(async () => {
  const directory = new URL('../../packages/doctype-poster/assets/text-runtime/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8')) as {
    identity: string; modules: { id: string; file: string; byteLength: number; sha256: string }[];
  };
  expect(evidenceHash(Buffer.from(JSON.stringify(manifest.modules)))).toBe(manifest.identity);
  const modules = Object.fromEntries(await Promise.all(manifest.modules.map(async record => {
    const bytes = await readFile(new URL(record.file, directory));
    expect(bytes.length).toBe(record.byteLength); expect(evidenceHash(bytes)).toBe(record.sha256);
    return [record.id, new WebAssembly.Module(bytes)];
  })));
  const engine = await createTextEngine({ hb: modules.harfbuzz, codec: modules.codec, callbacks: modules, identity: manifest.identity });
  try {
    const font = await readFile(new URL('../../packages/view-poster/assets/fonts/NotoSansSC-Regular.subset.otf', import.meta.url));
    expect(evidenceHash(font)).toBe('bf470d7c4e60bfa7a68116576d0800261a58a4593e7f2dee7160cf7d85f7fca8');
    const fonts = await engine.resolveFontInstances(movedScene(), {}, async id => { expect(id).toBe('noto-regular'); return new Uint8Array(font); });
    try {
      for (const count of [100, 500, 2000] as const) {
        const scene = movedScene(count); resources.layouts.clear();
        for (const [id, element] of Object.entries(scene.elements)) {
          if (element.type !== 'text' || !('defaultStyle' in element)) continue;
          const layout = engine.layoutText({ element, fonts });
          expect(layout.diagnostics).toEqual([]); expect(layout.glyphs).toHaveLength(2);
          expect(layout.paths.length).toBeGreaterThan(0);
          resources.layouts.set(id, layout);
        }
        exported.set(count, Buffer.from(await exportSvg(scene, {})).toString('utf8'));
      }
    } finally { fonts.release(); }
  } finally { engine.dispose(); resources.layouts.clear(); }
});

function replaceContent(svg: string, id: string, mutate: (content: string) => string): string {
  return svg.replace(new RegExp(`(<g id="${id}"[^>]*><title>[^<]*</title>)([\\s\\S]*?)(</g>)`), (_match, prefix, content, suffix) => prefix + mutate(content) + suffix);
}
describe('Fixed performance SVG content evidence', () => {
  it.each([100, 500, 2000] as const)('accepts actual SVG serialization and bundled outlines for all %i layers', count => {
    expect(() => assertPerformanceSvg(Buffer.from(exported.get(count)!), movedScene(count))).not.toThrow();
  });
  it.each([
    ['missing late shape layer', (svg: string) => svg.replace(/<g id="performance-99"[^>]*>[\s\S]*?<\/g>/, '')],
    ['empty rectangle group', (svg: string) => replaceContent(svg, 'performance-3', () => '')],
    ['empty ellipse group', (svg: string) => replaceContent(svg, 'performance-2', () => '')],
    ['empty late text group', (svg: string) => replaceContent(svg, 'performance-95', () => '')],
    ['empty text path', (svg: string) => replaceContent(svg, 'performance-5', () => '<path d="" fill="#24463a"/>')],
    ['nonempty wrong text outline', (svg: string) => replaceContent(svg, 'performance-5', () => '<path d="M0 0 L1 0 L0 1 Z" fill="#24463a"/>')],
    ['wrong text paint', (svg: string) => replaceContent(svg, 'performance-5', content => content.replace('#24463a', '#587665'))],
    ['wrong rectangle size', (svg: string) => replaceContent(svg, 'performance-3', content => content.replace('width="22"', 'width="1"'))],
    ['wrong ellipse geometry', (svg: string) => replaceContent(svg, 'performance-2', content => content.replace('rx="11"', 'rx="1"'))],
    ['wrong shape paint', (svg: string) => replaceContent(svg, 'performance-2', content => content.replace('#587665', '#ffffff'))],
    ['hidden group', (svg: string) => svg.replace('opacity="1"', 'opacity="0"')],
    ['covering white layer', (svg: string) => svg.replace('</g></svg>', '<rect width="1200" height="1600" fill="#ffffff"/></g></svg>')],
    ['all empty groups and a dummy path', (svg: string) => svg.replace(/(<g id="[^"]+"[^>]*><title>[^<]*<\/title>)[\s\S]*?(<\/g>)/g, '$1$2').replace('</g>', '<path/></g>')],
  ] as const)('rejects %s even with the original IDs and transforms', (_name, mutate) => {
    const original = exported.get(100)!, corrupted = mutate(original);
    expect(corrupted).not.toBe(original);
    expect(() => assertPerformanceSvg(Buffer.from(corrupted), movedScene())).toThrow(/Performance SVG/);
  });
});

const WIDTH = 1200, HEIGHT = 1600;
function fillPixels(pixels: Buffer, x: number, y: number, width: number, height: number, rgba: readonly number[]): void {
  for (let py = Math.floor(y); py < Math.floor(y) + height; py++) for (let px = Math.floor(x); px < Math.floor(x) + width; px++) {
    pixels.set(rgba, (py * WIDTH + px) * 4);
  }
}
function layerRegion(pixels: Buffer, scene: PosterDraftScene, id: string, rgba = [255, 255, 255, 255]): void {
  const element = scene.elements[id]; fillPixels(pixels, element.transform[4], element.transform[5], Math.ceil(element.width) + 1, Math.ceil(element.height) + 1, rgba);
}
/** Synthetic pixel probes, not a second renderer or browser export fixture. */
function probePixels(scene: PosterDraftScene): Buffer {
  const pixels = Buffer.alloc(WIDTH * HEIGHT * 4, 255);
  for (const element of Object.values(scene.elements)) {
    const x = element.transform[4], y = element.transform[5];
    if (element.type === 'shape') {
      const fill = String(element.fill), rgb = [1, 3, 5].map(at => parseInt(fill.slice(at, at + 2), 16));
      fillPixels(pixels, Math.floor(x + element.width / 2) - 2, Math.floor(y + element.height / 2) - 2, 5, 5, [...rgb, 255]);
    } else {
      // Deliberately antialiased foreground mixtures over white, in both
      // glyph regions. These test presence/color coverage, not glyph identity.
      fillPixels(pixels, x + 2, y + 2, 4, 5, [124, 144, 137, 255]);
      fillPixels(pixels, x + 10, y + 2, 4, 5, [80, 107, 97, 255]);
    }
  }
  return pixels;
}
function pngFixture(pixels: Buffer, channels: 3 | 4 = 4): Buffer {
  const stride = WIDTH * channels, raw = Buffer.alloc((stride + 1) * HEIGHT);
  for (let y = 0; y < HEIGHT; y++) {
    if (channels === 4) pixels.copy(raw, y * (stride + 1) + 1, y * WIDTH * 4, (y + 1) * WIDTH * 4);
    else for (let x = 0; x < WIDTH; x++) pixels.copy(raw, y * (stride + 1) + 1 + x * 3, (y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 3);
  }
  const chunk = (kind: string, data: Buffer) => {
    const bytes = Buffer.alloc(data.length + 12); bytes.writeUInt32BE(data.length); bytes.write(kind, 4, 'ascii'); data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, bytes.length - 4)), bytes.length - 4); return bytes;
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(WIDTH); header.writeUInt32BE(HEIGHT, 4); header[8] = 8; header[9] = channels === 4 ? 6 : 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
describe('Fixed performance PNG layer probes', () => {
  it.each([100, 500, 2000] as const)('checks every layer in the %i-element synthetic probe fixture', count => {
    const scene = movedScene(count); expect(() => assertPerformancePng(pngFixture(probePixels(scene)), scene)).not.toThrow();
  });
  it('accepts RGB as well as opaque RGBA encoding', () => {
    const scene = movedScene(); expect(() => assertPerformancePng(pngFixture(probePixels(scene), 3), scene)).not.toThrow();
  });
  it.each([
    ['marker and white background only', (pixels: Buffer, scene: PosterDraftScene) => { pixels.fill(255); const target = scene.elements[PERFORMANCE_TARGET.id]; fillPixels(pixels, target.transform[4], target.transform[5], target.width, target.height, [228, 27, 148, 255]); }],
    ['missing late rectangle', (pixels: Buffer, scene: PosterDraftScene) => layerRegion(pixels, scene, 'performance-99')],
    ['missing ellipse', (pixels: Buffer, scene: PosterDraftScene) => layerRegion(pixels, scene, 'performance-2')],
    ['missing late text layer', (pixels: Buffer, scene: PosterDraftScene) => layerRegion(pixels, scene, 'performance-95')],
    ['missing second glyph', (pixels: Buffer, scene: PosterDraftScene) => { const e = scene.elements['performance-5']; fillPixels(pixels, e.transform[4] + 8, e.transform[5], 9, 11, [255, 255, 255, 255]); }],
    ['one pixel in place of text', (pixels: Buffer, scene: PosterDraftScene) => { layerRegion(pixels, scene, 'performance-5'); const e = scene.elements['performance-5']; fillPixels(pixels, e.transform[4] + 2, e.transform[5] + 2, 1, 1, [36, 70, 58, 255]); }],
    ['wrong text color', (pixels: Buffer, scene: PosterDraftScene) => layerRegion(pixels, scene, 'performance-5', [228, 27, 148, 255])],
    ['solid box in place of text', (pixels: Buffer, scene: PosterDraftScene) => layerRegion(pixels, scene, 'performance-5', [36, 70, 58, 255])],
    ['transparent shape', (pixels: Buffer, scene: PosterDraftScene) => layerRegion(pixels, scene, 'performance-2', [88, 118, 101, 0])],
  ] as const)('rejects %s', (_name, mutate) => {
    const scene = movedScene(), pixels = probePixels(scene); mutate(pixels, scene);
    expect(() => assertPerformancePng(pngFixture(pixels), scene)).toThrow(/Performance PNG/);
  });
});
