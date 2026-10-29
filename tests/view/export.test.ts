import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { create as createFont } from 'fontkit';
import { unzipSync } from 'fflate';
import { chromium, type Browser, type Page } from 'playwright';
import { applyOperations, BUILTIN_FONTS, createPosterPage, effectivePageSize, elementBase, initialPosterScene, instantiateTemplate, PREMIUM_TEMPLATE_SETS, type LegacyPosterDraftScene as PosterDraftScene } from '../../packages/doctype-poster/src/index.js';
import { adjustPixels } from '../../packages/view-poster/src/render.js';
import { createRasterPdf } from '../../packages/view-poster/src/vector-export.js';
import { BUILTIN_FONT_ASSETS } from '../../packages/view-poster/src/font-assets.js';
import { inspectPdf, renderPdf, type RenderedPdfPage } from '../pdf/runtime.js';

async function inspectExport(bytes: number[], label: string, references?: number[][]) {
  const root = resolve(import.meta.dirname, '../../.local/test-artifacts/pdf-export');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, `${label}-`)), path = join(directory, 'export.pdf');
  await writeFile(path, Uint8Array.from(bytes));
  for (const [index, reference] of (references ?? []).entries()) await writeFile(join(directory, `reference-${index + 1}.png`), Uint8Array.from(reference));
  const inspection = await inspectPdf(path), rendered = await renderPdf(path, { dpi: 96 });
  expect(rendered.map(item => item.page)).toEqual(inspection.pages.map(item => item.page));
  return { inspection, rendered, directory };
}

/** Poppler resamples image edges even at 1:1. Check lossless PDF payloads
 * against every original Canvas pixel, then compare the complete PDF page to
 * an independently encoded page with those verified pixels and no hole clip.
 * Keep the direct Canvas/Poppler differences as diagnostics, not tolerances.
 */
async function compareRasterReplacement(directory: string, rendered: RenderedPdfPage, backgroundRgb: number[]) {
  const manifest = join(directory, 'raster-comparison-input.json');
  await writeFile(manifest, JSON.stringify({ pdfPath: join(directory, 'export.pdf'),
    inspectionPath: join(directory, 'export.inspection.json'), renderedPngPath: rendered.path,
    referencePngPath: join(directory, `reference-${rendered.page}.png`), page: rendered.page, dpi: 96, backgroundRgb }, null, 2));
  const { stderr } = await promisify(execFile)(process.env.POSTER_PYTHON || 'python',
    ['-B', resolve(import.meta.dirname, '../pdf/compare_export_rasters.py'), manifest],
    { windowsHide: true, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
  expect(stderr.trim(), 'Independent PDF comparison must not emit diagnostics').toBe('');
  const comparison = JSON.parse(await readFile(join(directory, 'raster-comparison.json'), 'utf8'));
  expect(comparison.status).toBe('passed');
  for (const result of [comparison.rawPageVsCanvas, comparison.popplerVsIndependentPdf]) {
    expect(result.pixels).toBe(320 * 240); expect(result.changedPixels).toBe(0); expect(result.maxChannelDelta).toBe(0);
  }
}

describe('image adjustments', () => {
  it('preserves alpha and makes grayscale channels equal', () => {
    const pixels = new Uint8ClampedArray([200, 80, 30, 160, 20, 30, 80, 0]);
    adjustPixels(pixels, { brightness: 0, contrast: 0, saturation: 0, grayscale: true });
    expect(pixels[0]).toBe(pixels[1]); expect(pixels[1]).toBe(pixels[2]);
    expect(pixels[3]).toBe(160); expect(pixels[7]).toBe(0);
  });
  it('clamps brightness endpoints while leaving neutral pixels unchanged', () => {
    const source = new Uint8ClampedArray([200, 80, 30, 160]);
    const neutral = new Uint8ClampedArray(source); adjustPixels(neutral, { brightness: 0, contrast: 0, saturation: 0, grayscale: false }); expect(neutral).toEqual(source);
    const bright = new Uint8ClampedArray(source); adjustPixels(bright, { brightness: 1, contrast: 0, saturation: 0, grayscale: false }); expect([...bright]).toEqual([255, 255, 255, 160]);
    const dark = new Uint8ClampedArray(source); adjustPixels(dark, { brightness: -1, contrast: 0, saturation: 0, grayscale: false }); expect([...dark]).toEqual([0, 0, 0, 160]);
  });
});

describe('PDF serialization', () => {
  it('rejects empty documents, invalid page dimensions and non-JPEG streams', () => {
    expect(() => createRasterPdf([])).toThrow();
    expect(() => createRasterPdf([{ width: 100, height: 100, jpeg: new Uint8Array([1, 2]) }])).toThrow(/JPEG/);
    expect(() => createRasterPdf([{ width: 0, height: 100, jpeg: new Uint8Array([255, 216, 255, 217]) }])).toThrow(/尺寸/);
  });
});

describe('real browser SVG and multipage PDF export', () => {
  let server: Server | undefined, browser: Browser | undefined, page: Page;
  const fontModuleRequests: string[] = [];
  const scene = (): PosterDraftScene => applyOperations(initialPosterScene(3), [
    { type: 'setPageSize', width: 320, height: 240 },
    { type: 'setBackground', pageId: 'page-1', background: '#ff0000' },
    { type: 'addElement', pageId: 'page-1', elementId: 'title', element: { ...elementBase('Title <&>', 280, 100, 20, 20), type: 'text', text: 'Hello & 中文', fontId: 'noto-bold', fontSize: 24, fill: '#ffffff', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top', italic: true, underline: true } },
    { type: 'addPage', pageId: 'page-2', name: '蓝色页面', background: '#0000ff' },
    { type: 'addElement', pageId: 'page-2', elementId: 'star', element: { ...elementBase('Star', 90, 90, 110, 65), type: 'shape', kind: 'star', fill: '#ffff00', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 } },
  ]);
  const renderedPixels = (rendered: RenderedPdfPage[], positions: number[][], references?: number[][]) => page.evaluate(async input => {
    const decode = async (bytes: number[]) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: 'image/png' }));
      try {
        const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext('2d')!; context.drawImage(bitmap, 0, 0);
        return { width: canvas.width, height: canvas.height, rgba: context.getImageData(0, 0, canvas.width, canvas.height).data };
      } finally { bitmap.close(); }
    };
    const results = [];
    for (const [index, item] of input.pages.entries()) {
      const decoded = await decode(item.bytes), { width, height, rgba } = decoded;
      const at = (x: number, y: number) => {
        if (x < 0 || y < 0 || x >= width || y >= height) throw new RangeError('PDF sample lies outside the rendered page');
        return [...rgba.slice((y * width + x) * 4, (y * width + x) * 4 + 4)];
      };
      let meanRgbDelta: number | undefined;
      if (input.references?.[index]) {
        const reference = await decode(input.references[index]);
        if (reference.width !== width || reference.height !== height) throw new Error('PDF and reference PNG page dimensions differ');
        let delta = 0;
        for (let pixel = 0; pixel < rgba.length; pixel += 4) for (let channel = 0; channel < 3; channel++) delta += Math.abs(rgba[pixel + channel] - reference.rgba[pixel + channel]);
        meanRgbDelta = delta / (width * height * 3);
      }
      results.push({ page: item.page, width, height, colors: input.positions.map(([x, y]) => at(x, y)), edge: at(width - 1, height - 1), meanRgbDelta });
    }
    return results;
  }, { pages: rendered.map(item => ({ page: item.page, bytes: Array.from(item.bytes) })), positions, references });
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    const built = await build({ absWorkingDir: root, stdin: { contents: `import * as render from './packages/view-poster/src/render.ts'; import * as vector from './packages/view-poster/src/vector-export.ts'; import * as download from './packages/view-poster/src/export-options.ts'; window.exportsForTest = {...render, ...vector, ...download};`, resolveDir: root, sourcefile: 'export-test.ts' }, bundle: true, write: false, platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    const modules = new Map<string, Uint8Array | string>([['/test.js', built.outputFiles[0].contents]]);
    for (const { file, module } of Object.values(BUILTIN_FONT_ASSETS)) {
      const bytes = await readFile(resolve(root, 'packages/view-poster/assets/fonts', file)), font = createFont(bytes);
      if (!('characterSet' in font)) throw new Error('Expected one font');
      modules.set(`/${module}`, `export const base64=${JSON.stringify(bytes.toString('base64'))}; export const characters=${JSON.stringify(font.characterSet)};`);
    }
    server = createServer((request, response) => {
      if (request.url === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><script type="module" src="/test.js"></script>'); return; }
      const content = modules.get(request.url ?? ''); if (!content) { response.statusCode = 404; response.end(); return; }
      if (request.url?.startsWith('/font-')) fontModuleRequests.push(request.url);
      response.setHeader('Content-Type', 'text/javascript'); response.end(content);
    });
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
    browser = await chromium.launch({ headless: true }); page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`);
    await page.waitForFunction(() => !!(window as any).exportsForTest);
  }, 60000);
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server!.close(() => done())); });
  it('exports only the chosen page, preserves vector shapes and embeds fonts', async () => {
    const result = await page.evaluate(async input => {
      const api = (window as any).exportsForTest;
      const first = new TextDecoder().decode(await api.exportSvg(input, {}, 'page-1'));
      const second = new TextDecoder().decode(await api.exportSvg(input, {}, 'page-2'));
      const doc = new DOMParser().parseFromString(first, 'image/svg+xml');
      return { valid: !doc.querySelector('parsererror'), text: doc.querySelector('text')?.textContent, title: doc.querySelector('g title')?.textContent, embedded: first.includes('data:font/otf;base64,'), italic: first.includes('font-style="italic"'), page2HasPolygon: second.includes('<polygon'), page2HasTitle: second.includes('Hello'), hasRemoteReference: /(?:href|src)=["']https?:/.test(first + second) };
    }, scene());
    expect(result).toEqual({ valid: true, text: 'Hello & 中文', title: 'Title <&>', embedded: true, italic: true, page2HasPolygon: true, page2HasTitle: false, hasRemoteReference: false });
  }, 30000);
  it('renders selected-page raster colors and creates an independently parsed and rendered multipage PDF', async () => {
    const result = await page.evaluate(async input => {
      const api = (window as any).exportsForTest;
      const colors = [], pngs = [];
      for (const id of input.pageOrder) {
        const bytes = await api.exportRaster(input, {}, 'png', 1, id), image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
        const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); colors.push([...context.getImageData(5, 5, 1, 1).data]); image.close(); pngs.push(Array.from(bytes) as number[]);
      }
      return { colors, pngs, pdf: Array.from(await api.exportPdf(input, {})) as number[] };
    }, scene());
    expect(result.colors).toEqual([[255, 0, 0, 255], [0, 0, 255, 255]]);
    const { inspection, rendered, directory } = await inspectExport(result.pdf, 'multipage', result.pngs);
    expect(inspection.counts.pages).toBe(2); expect(inspection.counts.xrefObjects).toBeGreaterThan(0);
    expect(inspection.pages.map(item => item.boxesPt.MediaBox)).toEqual([[0, 0, 240, 180], [0, 0, 240, 180]]);
    const samples = await renderedPixels(rendered, [[5, 5], [150, 100]], result.pngs);
    expect(samples.map(item => [item.width, item.height])).toEqual([[320, 240], [320, 240]]);
    expect(samples.map(item => item.colors[0])).toEqual(result.colors);
    expect(samples[1].colors[1]).toEqual([255, 255, 0, 255]);
    await writeFile(join(directory, 'canvas-poppler-samples.json'), JSON.stringify(samples, null, 2));
    await compareRasterReplacement(directory, rendered[0], [255, 0, 0]);
    expect(samples[1].meanRgbDelta, 'Vector PDF page 2 must match the source PNG').toBeLessThan(1);
  }, 30000);
  it('does not let overflow on another page block a valid page export', async () => {
    const input = scene(); input.elements.title.height = 1;
    const result = await page.evaluate(async value => {
      const api = (window as any).exportsForTest;
      let rejected = false;
      try { await api.exportSvg(value, {}, 'page-1'); } catch (error) { rejected = String(error).includes('溢出'); }
      return { rejected, exported: (await api.exportSvg(value, {}, 'page-2')).length > 0 };
    }, input);
    expect(result).toEqual({ rejected: true, exported: true });
  }, 30000);
  it('exports mixed v3 page sizes independently of the default in raster, SVG, ZIP and reordered PDF pages', async () => {
    const input = applyOperations(initialPosterScene(3), [
      { type: 'setDefaultPageSize', width: 777, height: 888 },
      { type: 'resizePages', pageIds: ['page-1'], width: 96, height: 96, fit: 'none' },
      { type: 'setBackground', pageId: 'page-1', background: '#ff0000' },
      { type: 'addPage', pageId: 'landscape', name: 'Landscape', background: '#00ff00', size: { width: 160, height: 90 } },
      { type: 'addPage', pageId: 'portrait', name: 'Portrait', background: '#0000ff', size: { width: 90, height: 160 } },
    ]);
    const original = JSON.stringify(input);
    const result = await page.evaluate(async value => {
      const api = (window as any).exportsForTest;
      async function pixels(bytes: Uint8Array, type: string) {
        const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type })), image = new Image();
        try {
          image.src = url; await image.decode();
          const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
          const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
          return { width: canvas.width, height: canvas.height, edge: [...context.getImageData(canvas.width - 1, canvas.height - 1, 1, 1).data] };
        } finally { URL.revokeObjectURL(url); }
      }
      const raster = [], svg = [];
      for (const id of value.pageOrder) {
        for (const format of ['png', 'jpeg']) for (const scale of [1, 2]) {
          raster.push({ id, format, scale, ...await pixels(await api.exportRaster(value, {}, format, scale, id), `image/${format}`) });
        }
        const bytes = await api.exportSvg(value, {}, id), doc = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'image/svg+xml');
        svg.push({ id, width: doc.documentElement.getAttribute('width'), height: doc.documentElement.getAttribute('height'), viewBox: doc.documentElement.getAttribute('viewBox'),
          clip: [doc.querySelector('clipPath rect')?.getAttribute('width'), doc.querySelector('clipPath rect')?.getAttribute('height')], pixels: await pixels(bytes, 'image/svg+xml') });
      }
      const zip = await api.createDesignDownload(value, {}, 'Mixed', { format: 'png', pageIds: value.pageOrder, multiplier: 2, transparent: false, quality: 1 });
      const pdf = await api.exportPdf(value, {}, ['landscape', 'portrait', 'page-1']);
      return { raster, svg, zip: Array.from(zip.bytes) as number[], pdf: Array.from(pdf) as number[], unchanged: JSON.stringify(value) };
    }, input);
    expect(result.unchanged).toBe(original);
    const expected = { 'page-1': [96, 96, [255, 0, 0, 255]], landscape: [160, 90, [0, 255, 0, 255]], portrait: [90, 160, [0, 0, 255, 255]] } as const;
    for (const sample of result.raster) {
      const [width, height, color] = expected[sample.id as keyof typeof expected];
      expect([sample.width, sample.height]).toEqual([width * sample.scale, height * sample.scale]);
      sample.edge.forEach((value, index) => expect(Math.abs(value - color[index])).toBeLessThanOrEqual(sample.format === 'jpeg' ? 2 : 0));
    }
    for (const sample of result.svg) {
      const [width, height, color] = expected[sample.id as keyof typeof expected];
      expect([sample.width, sample.height, sample.viewBox, sample.clip]).toEqual([String(width), String(height), `0 0 ${width} ${height}`, [String(width), String(height)]]);
      expect(sample.pixels).toEqual({ width, height, edge: color });
    }
    const files = unzipSync(Uint8Array.from(result.zip));
    expect(Object.keys(files)).toEqual(['01-海报.png', '02-Landscape.png', '03-Portrait.png']);
    expect(Object.values(files).map(bytes => [Buffer.from(bytes).readUInt32BE(16), Buffer.from(bytes).readUInt32BE(20)])).toEqual([[192, 192], [320, 180], [180, 320]]);
    const { inspection, rendered } = await inspectExport(result.pdf, 'mixed-sizes');
    expect(inspection.pages.map(item => item.boxesPt.MediaBox)).toEqual([[0, 0, 120, 67.5], [0, 0, 67.5, 120], [0, 0, 72, 72]]);
    const samples = await renderedPixels(rendered, [[5, 5], [45, 45]]);
    expect(samples.map(item => [item.width, item.height])).toEqual([[160, 90], [90, 160], [96, 96]]);
    for (const [index, id] of (['landscape', 'portrait', 'page-1'] as const).entries()) {
      expect(samples[index].colors).toEqual([expected[id][2], expected[id][2]]);
      expect(samples[index].edge).toEqual(expected[id][2]);
    }
  }, 30000);
  it('owns page sizes, page selection, content and image bytes across asynchronous SVG and PDF export', async () => {
    const result = await page.evaluate(async value => {
      const api = (window as any).exportsForTest, source = document.createElement('canvas'); source.width = 40; source.height = 40;
      const context = source.getContext('2d')!; context.fillStyle = '#008800'; context.fillRect(0, 0, 40, 40);
      const blob = await new Promise<Blob>(resolve => source.toBlob(value => resolve(value!), 'image/png'));
      const originalBytes = new Uint8Array(await blob.arrayBuffer());
      value.assets.photo = { width: 40, height: 40, mediaType: 'image/png', byteLength: originalBytes.length };
      value.elements.photo = { type: 'image', name: 'Owned photo', width: 40, height: 40, transform: [1, 0, 0, 1, 10, 170], opacity: 1, locked: false, hidden: false,
        assetId: 'photo', fit: 'cover', crop: { x: 0, y: 0, width: 1, height: 1 }, mask: 'rect' };
      value.pages['page-1'].childIds.push('photo');
      value.pages['page-2'].childIds.push('photo-copy'); value.elements['photo-copy'] = structuredClone(value.elements.photo);
      const outcomes = [];
      for (const format of ['svg', 'pdf']) {
        const run = (input: typeof value, bytes: Record<string, Uint8Array>, ids: string[]) => format === 'svg' ? api.exportSvg(input, bytes, ids[0]) : api.exportPdf(input, bytes, ids);
        const expected: Uint8Array = await run(value, { photo: originalBytes }, [...value.pageOrder]);
        const changed = structuredClone(value), bytes = { photo: new Uint8Array(originalBytes) }, ids = [...changed.pageOrder];
        const pending: Promise<Uint8Array> = run(changed, bytes, ids);
        if (changed.schemaVersion === 3) { changed.pages['page-1'].size = { width: 96, height: 96 }; changed.pages['page-2'].size = { width: 90, height: 160 }; }
        changed.pages['page-1'].background = '#000000'; changed.elements.photo.transform[4] = 100;
        if (changed.elements.title.type === 'text') changed.elements.title.text = 'Mutated';
        bytes.photo.fill(0); ids.reverse();
        const actual = await pending;
        outcomes.push({ format, same: actual.length === expected.length && actual.every((byte, index) => byte === expected[index]) });
      }
      return outcomes;
    }, scene());
    expect(result).toEqual([{ format: 'svg', same: true }, { format: 'pdf', same: true }]);
  }, 30000);
  it('keeps cropped image adjustments self-contained and identical in SVG and PNG pixels', async () => {
    const result = await page.evaluate(async value => {
      const api = (window as any).exportsForTest;
      const source = document.createElement('canvas'); source.width = 120; source.height = 90;
      const sourceContext = source.getContext('2d')!; sourceContext.fillStyle = '#c85020'; sourceContext.fillRect(0, 0, 120, 90);
      const imageBytes = Uint8Array.from(atob(source.toDataURL('image/png').split(',')[1]), c => c.charCodeAt(0));
      value.assets.photo = { width: 120, height: 90, byteLength: imageBytes.length, mediaType: 'image/png' };
      // Definition IDs must not collide with valid user-controlled element IDs.
      value.elements['image-0'] = { ...value.elements.star, type: 'image', assetId: 'photo', fit: 'cover', crop: { x: .25, y: 0, width: .75, height: 1 }, adjustments: { brightness: .1, contrast: 10, saturation: 0, grayscale: true } } as any;
      delete value.elements.star; value.pages['page-2'].childIds = ['image-0'];
      for (const key of ['kind', 'fill', 'stroke', 'strokeWidth', 'cornerRadius']) delete (value.elements['image-0'] as any)[key];
      const bytes = { photo: imageBytes };
      const svg = await api.exportSvg(value, bytes, 'page-2'), png = await api.exportRaster(value, bytes, 'png', 1, 'page-2');
      const colors = [];
      for (const [file, type] of [[svg, 'image/svg+xml'], [png, 'image/png']]) {
        const image = new Image(), url = URL.createObjectURL(new Blob([file], { type }));
        try {
          image.src = url; await image.decode();
          const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
          const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); colors.push([...context.getImageData(150, 100, 1, 1).data]);
        } finally { URL.revokeObjectURL(url); }
      }
      return { colors, embedded: new TextDecoder().decode(svg).includes('data:image/png;base64,') };
    }, scene());
    expect(result.embedded).toBe(true); expect(result.colors[0]).toEqual(result.colors[1]);
    expect(result.colors[0][0]).toBe(result.colors[0][1]); expect(result.colors[0][1]).toBe(result.colors[0][2]);
  }, 30000);
  it('clips all image masks consistently and lets their shadows extend beyond the frame', async () => {
    const result = await page.evaluate(async value => {
      const api = (window as any).exportsForTest;
      const source = document.createElement('canvas'); source.width = 100; source.height = 100;
      const sourceContext = source.getContext('2d')!; sourceContext.fillStyle = '#c85020'; sourceContext.fillRect(0, 0, 100, 100);
      const imageBytes = Uint8Array.from(atob(source.toDataURL('image/png').split(',')[1]), c => c.charCodeAt(0));
      value.assets.photo = { width: 100, height: 100, byteLength: imageBytes.length, mediaType: 'image/png' };
      const colors = [];
      const pixels = async (file: Uint8Array, type: string, positions: number[][]) => {
        const image = new Image(), url = URL.createObjectURL(new Blob([Uint8Array.from(file)], { type }));
        try {
          image.src = url; await image.decode();
          const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
          const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
          return positions.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]);
        } finally { URL.revokeObjectURL(url); }
      };
      for (const mask of ['rect', 'ellipse', 'rounded', 'diamond']) {
        value.elements.star = { name: '蒙版', transform: [1, 0, 0, 1, 100, 50], width: 100, height: 100, opacity: 1, locked: false, hidden: false, type: 'image', assetId: 'photo', fit: 'cover', crop: { x: 0, y: 0, width: 1, height: 1 }, mask, adjustments: { brightness: .1, contrast: 0, saturation: 0, grayscale: false }, shadow: { color: '#000000', blur: 0, offsetX: 16, offsetY: 0 } } as any;
        const bytes = { photo: imageBytes }, positions = [[101, 51], [150, 100], [150, 51], [212, 100]];
        const png = await api.exportRaster(value, bytes, 'png', 1, 'page-2'), svg = await api.exportSvg(value, bytes, 'page-2');
        const pdf = await api.exportPdf(value, bytes, ['page-2']);
        colors.push({ mask, png: await pixels(png, 'image/png', positions), svg: await pixels(svg, 'image/svg+xml', positions),
          pngBytes: Array.from(png) as number[], pdf: Array.from(pdf) as number[] });
      }
      return colors;
    }, scene());
    for (const item of result) {
      expect(item.svg, `${item.mask} SVG must match canvas pixels`).toEqual(item.png);
      expect(item.png[0]).toEqual(item.mask === 'rect' ? [226, 106, 58, 255] : [0, 0, 255, 255]);
      expect(item.png[1]).toEqual([226, 106, 58, 255]); expect(item.png[2]).toEqual([226, 106, 58, 255]);
      expect(item.png[3]).toEqual([0, 0, 0, 255]);
      const { inspection, rendered, directory } = await inspectExport(item.pdf, `mask-${item.mask}`, [item.pngBytes]);
      expect(inspection.counts.pages).toBe(1);
      const [sample] = await renderedPixels(rendered, [[101, 51], [150, 100], [150, 51], [212, 100], [225, 100]], [item.pngBytes]);
      expect([sample.width, sample.height]).toEqual([320, 240]);
      // Retain the original solid-center check. Natural mask edges use the
      // exact whole-page independent PDF comparison below, including shadows.
      sample.colors[1].forEach((channel, index) => {
        expect(Math.abs(channel - item.png[1][index]), `${item.mask} PDF center, channel ${index}`).toBeLessThanOrEqual(5);
      });
      expect(sample.colors[4]).toEqual([0, 0, 255, 255]);
      await writeFile(join(directory, 'canvas-poppler-samples.json'), JSON.stringify({ canvas: item.png, poppler: sample }, null, 2));
      await compareRasterReplacement(directory, rendered[0], [0, 0, 255]);
    }
  }, 30000);
  it('renders open brush strokes and closed filled paths as matching SVG vectors and canvas pixels', async () => {
    const input = scene(); delete input.elements.star; input.pages['page-2'].childIds = ['open-path', 'closed-path'];
    input.elements['open-path'] = { ...elementBase('画笔', 100, 70, 50, 40), type: 'path', points: [0, 0, 100, 0, 100, 70], stroke: '#ff8800', strokeWidth: 12, fill: '#ffff00', closed: false };
    input.elements['closed-path'] = { ...elementBase('闭合路径', 90, 70, 180, 140), type: 'path', points: [0, 0, 90, 0, 45, 70], stroke: '#00aa00', strokeWidth: 8, fill: '#ffff00', closed: true };
    const result = await page.evaluate(async value => {
      const api = (window as any).exportsForTest;
      const svg = await api.exportSvg(value, {}, 'page-2'), png = await api.exportRaster(value, {}, 'png', 1, 'page-2');
      const colors = [];
      for (const [file, type] of [[svg, 'image/svg+xml'], [png, 'image/png']]) {
        const image = new Image(), url = URL.createObjectURL(new Blob([file], { type }));
        try {
          image.src = url; await image.decode();
          const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
          const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
          colors.push([[46, 40], [100, 40], [100, 80], [150, 114], [225, 165], [225, 140]].map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]));
        } finally { URL.revokeObjectURL(url); }
      }
      const markup = new TextDecoder().decode(svg);
      return { colors, open: markup.includes('<polyline'), closed: markup.includes('<polygon'), round: markup.includes('stroke-linecap="round" stroke-linejoin="round"') };
    }, input);
    expect(result.open && result.closed && result.round).toBe(true);
    expect(result.colors[0]).toEqual(result.colors[1]);
    expect(result.colors[0]).toEqual([[255, 136, 0, 255], [255, 136, 0, 255], [0, 0, 255, 255], [255, 136, 0, 255], [255, 255, 0, 255], [0, 170, 0, 255]]);
  }, 30000);

  it('preserves filled and hollow text outlines and padded backgrounds as editable SVG effects', async () => {
    const input = scene(); delete input.elements.star; input.pages['page-2'].childIds = ['effect-text'];
    input.elements['effect-text'] = { ...elementBase('描边高亮', 180, 85, 55, 65), type: 'text', text: 'HI', fontId: 'noto-bold', fontSize: 70,
      fill: '#ffffff', lineHeight: 1.1, letterSpacing: 0, align: 'center', verticalAlign: 'middle',
      outline: { color: '#ff0000', width: 8 }, background: { color: '#00aa00', padding: 12, cornerRadius: 8 }, shadow: { color: '#000000', blur: 0, offsetX: 12, offsetY: 4 } };
    const result = await page.evaluate(async value => {
      const api = (window as any).exportsForTest;
      const pixels = async (file: Uint8Array, type: string) => {
        const image = new Image(), url = URL.createObjectURL(new Blob([Uint8Array.from(file)], { type }));
        try {
          image.src = url; await image.decode();
          const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
          const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, 320, 240).data;
        } finally { URL.revokeObjectURL(url); }
      };
      const samples = []; let glyphPixel = 0;
      for (const hollow of [false, true]) {
        (value.elements['effect-text'] as any).fill = hollow ? 'transparent' : '#ffffff';
        const svg = await api.exportSvg(value, {}, 'page-2'), png = await api.exportRaster(value, {}, 'png', 1, 'page-2');
        const vectorPixels = await pixels(svg, 'image/svg+xml'), rasterPixels = await pixels(png, 'image/png');
        let red = 0, white = 0, delta = 0;
        for (let i = 0; i < rasterPixels.length; i += 4) {
          if (rasterPixels[i] === 255 && rasterPixels[i + 1] === 0 && rasterPixels[i + 2] === 0) red++;
          if (rasterPixels[i] === 255 && rasterPixels[i + 1] === 255 && rasterPixels[i + 2] === 255) { white++; glyphPixel = i; }
          for (let c = 0; c < 4; c++) delta += Math.abs(vectorPixels[i + c] - rasterPixels[i + c]);
        }
        const at = (x: number, y: number) => [...rasterPixels.slice((y * 320 + x) * 4, (y * 320 + x) * 4 + 4)];
        const doc = new DOMParser().parseFromString(new TextDecoder().decode(svg), 'image/svg+xml'), text = doc.querySelector('text');
        samples.push({ hollow, red, white, meanDelta: delta / rasterPixels.length, background: at(50, 80), outside: at(35, 80), attrs: [text?.getAttribute('stroke'), text?.getAttribute('stroke-width'), text?.getAttribute('paint-order')] });
      }
      (value.elements['effect-text'] as any).fill = '#ffffff'; value.elements['effect-text'].opacity = .5;
      const translucentSvg = await pixels(await api.exportSvg(value, {}, 'page-2'), 'image/svg+xml');
      const translucentPng = await pixels(await api.exportRaster(value, {}, 'png', 1, 'page-2'), 'image/png');
      return { samples, translucent: [[...translucentSvg.slice(glyphPixel, glyphPixel + 4)], [...translucentPng.slice(glyphPixel, glyphPixel + 4)]] };
    }, input);
    for (const sample of result.samples) {
      expect(sample.red).toBeGreaterThan(250);
      if (sample.hollow) expect(sample.white).toBe(0); else expect(sample.white).toBeGreaterThan(250);
      expect(sample.meanDelta).toBeLessThan(1);
      expect(sample.background).toEqual([0, 170, 0, 255]); expect(sample.outside).toEqual([0, 0, 255, 255]);
      expect(sample.attrs).toEqual(['#ff0000', '8', 'stroke fill']);
    }
    expect(result.translucent[0]).toEqual(result.translucent[1]);
  }, 30000);

  it('clips triangular and star frames in both contain and cover exports', async () => {
    const result = await page.evaluate(async value => {
      const api = (window as any).exportsForTest;
      const source = document.createElement('canvas'); source.width = 100; source.height = 100;
      const context = source.getContext('2d')!; context.fillStyle = '#ff8800'; context.fillRect(0, 0, 100, 100);
      const bytes = Uint8Array.from(atob(source.toDataURL('image/png').split(',')[1]), c => c.charCodeAt(0));
      value.assets.photo = { width: 100, height: 100, byteLength: bytes.length, mediaType: 'image/png' };
      const samples = [];
      for (const mask of ['triangle', 'star']) for (const fit of ['contain', 'cover']) {
        value.elements.star = { name: '形状相框', transform: [1, 0, 0, 1, 100, 50], width: 100, height: 100, opacity: 1, locked: false, hidden: false,
          type: 'image', assetId: 'photo', fit, crop: { x: 0, y: 0, width: 1, height: 1 }, mask } as any;
        const pixels = [];
        for (const [file, type] of [[await api.exportRaster(value, { photo: bytes }, 'png', 1, 'page-2'), 'image/png'], [await api.exportSvg(value, { photo: bytes }, 'page-2'), 'image/svg+xml']]) {
          const image = new Image(), url = URL.createObjectURL(new Blob([file], { type }));
          try {
            image.src = url; await image.decode(); const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
            const target = canvas.getContext('2d')!; target.drawImage(image, 0, 0);
            pixels.push([[105, 55], [190, 65], [150, 100], [150, 65]].map(([x, y]) => [...target.getImageData(x, y, 1, 1).data]));
          } finally { URL.revokeObjectURL(url); }
        }
        samples.push({ mask, fit, pixels });
      }
      return samples;
    }, scene());
    for (const sample of result) {
      expect(sample.pixels[0], `${sample.mask}/${sample.fit}`).toEqual(sample.pixels[1]);
      expect(sample.pixels[0]).toEqual([[0, 0, 255, 255], [0, 0, 255, 255], [255, 136, 0, 255], [255, 136, 0, 255]]);
    }
  }, 30000);

  it('encodes the selected JPEG quality and preserves it in PDF while rejecting invalid values', async () => {
    const result = await page.evaluate(async value => {
      const api = (window as any).exportsForTest;
      const source = document.createElement('canvas'); source.width = 320; source.height = 240;
      const context = source.getContext('2d')!, data = context.createImageData(320, 240);
      for (let i = 0; i < data.data.length; i += 4) { data.data[i] = (i * 13 + (i >> 8)) % 256; data.data[i + 1] = (i * 7 + (i >> 6)) % 256; data.data[i + 2] = (i * 19) % 256; data.data[i + 3] = 255; }
      context.putImageData(data, 0, 0);
      const bytes = Uint8Array.from(atob(source.toDataURL('image/png').split(',')[1]), c => c.charCodeAt(0));
      value.assets.photo = { width: 320, height: 240, byteLength: bytes.length, mediaType: 'image/png' };
      value.elements.star = { name: '质量测试', transform: [1, 0, 0, 1, 0, 0], width: 320, height: 240, opacity: 1, locked: false, hidden: false,
        type: 'image', assetId: 'photo', fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 } } as any;
      const low = await api.exportRaster(value, { photo: bytes }, 'jpeg', 1, 'page-2', { quality: .1 });
      const high = await api.exportRaster(value, { photo: bytes }, 'jpeg', 1, 'page-2', { quality: 1 });
      const image = await createImageBitmap(new Blob([low], { type: 'image/jpeg' })), dimensions = [image.width, image.height]; image.close();
      const pdf = await api.exportPdf(value, { photo: bytes }, ['page-2'], { quality: .1 });
      const highPdf = await api.exportPdf(value, { photo: bytes }, ['page-2'], { quality: 1 });
      const rejected = [];
      for (const quality of [0, 1.1, Number.NaN, Number.POSITIVE_INFINITY, '0.5', null]) {
        try { await api.exportRaster(value, { photo: bytes }, 'jpeg', 1, 'page-2', { quality }); rejected.push(false); }
        catch (error) { rejected.push(String(error).includes('质量')); }
      }
      let pdfRejected = false; try { await api.exportPdf(value, { photo: bytes }, ['page-2'], { quality: -.1 }); } catch (error) { pdfRejected = String(error).includes('质量'); }
      const lowDownload = await api.createDesignDownload(value, { photo: bytes }, 'quality', { format: 'jpeg', pageIds: ['page-2'], multiplier: 1, transparent: false, quality: .1 });
      const pdfDownload = await api.createDesignDownload(value, { photo: bytes }, 'quality', { format: 'pdf', pageIds: ['page-2'], multiplier: 1, transparent: false, quality: .1 });
      return { lowLength: low.length, highLength: high.length, dimensions, rejected, pdfRejected,
        pdf: Array.from(pdf) as number[], highPdf: Array.from(highPdf) as number[], reference: Array.from(bytes) as number[],
        downloadMatches: low.length === lowDownload.bytes.length && low.every((byte: number, i: number) => byte === lowDownload.bytes[i]),
        pdfMatches: pdf.length === pdfDownload.bytes.length && pdf.every((byte: number, i: number) => byte === pdfDownload.bytes[i]) };
    }, scene());
    expect(result.dimensions).toEqual([320, 240]); expect(result.highLength).toBeGreaterThan(result.lowLength);
    expect(result.rejected).toEqual([true, true, true, true, true, true]); expect(result.pdfRejected).toBe(true);
    expect(result.downloadMatches && result.pdfMatches).toBe(true);
    const lowPdf = await inspectExport(result.pdf, 'quality-low'), highPdf = await inspectExport(result.highPdf, 'quality-high');
    const jpegImages = [lowPdf, highPdf].map(value => value.inspection.images.filter(image => image.filters.includes('/DCTDecode')));
    for (const images of jpegImages) {
      expect(images).toHaveLength(1);
      expect(images[0]).toMatchObject({ width: 320, height: 240, colorSpace: '/DeviceRGB', fullyDecoded: true, softMask: null });
    }
    expect(jpegImages[0][0].decodedPixelsSha256).not.toBe(jpegImages[1][0].decodedPixelsSha256);
    expect(result.highPdf.length).toBeGreaterThan(result.pdf.length);
    const [lowPixels] = await renderedPixels(lowPdf.rendered, [], [result.reference]);
    const [highPixels] = await renderedPixels(highPdf.rendered, [], [result.reference]);
    expect([lowPixels.width, lowPixels.height, highPixels.width, highPixels.height]).toEqual([320, 240, 320, 240]);
    expect(lowPixels.meanRgbDelta).toBeGreaterThan(0);
    expect(highPixels.meanRgbDelta, 'Higher PDF photo quality must preserve more of the original source pixels').toBeLessThan(lowPixels.meanRgbDelta!);
  }, 30000);

  it('packages requested raster pages into one ZIP with their actual page numbers and export scale', async () => {
    const result = await page.evaluate(async value => {
      const api = (window as any).exportsForTest, before = JSON.stringify(value);
      const file = await api.createDesignDownload(value, {}, 'campaign', { format: 'png', pageIds: ['page-2', 'page-1'], multiplier: 2, transparent: false, quality: .94 });
      return { filename: file.filename, contentType: file.contentType, bytes: Array.from(file.bytes) as number[], unchanged: JSON.stringify(value) === before };
    }, scene());
    expect(result.filename).toBe('campaign.zip'); expect(result.contentType).toBe('application/zip'); expect(result.unchanged).toBe(true);
    const files = unzipSync(Uint8Array.from(result.bytes));
    expect(Object.keys(files)).toEqual(['02-蓝色页面.png', '01-海报.png']);
    const decoded = await page.evaluate(async entries => Promise.all(entries.map(async ([name, bytes]) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: 'image/png' }));
      const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
      const context = canvas.getContext('2d')!; context.drawImage(bitmap, 0, 0);
      const result = { name, size: [bitmap.width, bitmap.height], background: [...context.getImageData(5, 5, 1, 1).data] }; bitmap.close(); return result;
    })), Object.entries(files).map(([name, bytes]) => [name, Array.from(bytes)] as [string, number[]]));
    expect(decoded).toEqual([
      { name: '02-蓝色页面.png', size: [640, 480], background: [0, 0, 255, 255] },
      { name: '01-海报.png', size: [640, 480], background: [255, 0, 0, 255] },
    ]);
  }, 30000);

  it('removes only the selected export background for PNG and SVG and preserves the editable scene', async () => {
    const result = await page.evaluate(async value => {
      const api = (window as any).exportsForTest, before = JSON.stringify(value), samples = [];
      for (const format of ['png', 'svg', 'jpeg']) {
        const file = await api.createDesignDownload(value, {}, '透明作品', { format, pageIds: ['page-2'], multiplier: 1, transparent: true, quality: .94 });
        const image = new Image(), url = URL.createObjectURL(new Blob([file.bytes], { type: file.contentType }));
        try {
          image.src = url; await image.decode(); const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
          const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
          samples.push({ format, filename: file.filename, background: [...context.getImageData(5, 5, 1, 1).data], content: [...context.getImageData(155, 110, 1, 1).data] });
        } finally { URL.revokeObjectURL(url); }
      }
      return { samples, unchanged: JSON.stringify(value) === before };
    }, scene());
    expect(result.unchanged).toBe(true);
    for (const sample of result.samples) {
      expect(sample.filename).toBe(`透明作品.${sample.format}`);
      if (sample.format === 'jpeg') {
        expect(sample.background[2]).toBeGreaterThan(250); expect(sample.background[3]).toBe(255);
      } else {
        expect(sample.background).toEqual([0, 0, 0, 0]); expect(sample.content).toEqual([255, 255, 0, 255]);
      }
    }
  }, 30000);

  it('exports one selected PDF page even when another page contains overflowing text', async () => {
    const value = scene(); value.elements.title.height = 1;
    const result = await page.evaluate(async input => {
      const file = await (window as any).exportsForTest.createDesignDownload(input, {}, 'selected', { format: 'pdf', pageIds: ['page-2'], multiplier: 1, transparent: false, quality: .9 });
      return { filename: file.filename, contentType: file.contentType, bytes: Array.from(file.bytes) as number[] };
    }, value);
    expect(result.filename).toBe('selected.pdf'); expect(result.contentType).toBe('application/pdf');
    const { inspection, rendered } = await inspectExport(result.bytes, 'selected-page');
    expect(inspection.counts.pages).toBe(1);
    const [sample] = await renderedPixels(rendered, [[5, 5], [150, 100]]), background = sample.colors[0];
    expect([sample.width, sample.height]).toEqual([320, 240]);
    expect(background[0]).toBeLessThan(5); expect(background[1]).toBeLessThan(5); expect(background[2]).toBeGreaterThan(250); expect(background[3]).toBe(255);
    expect(sample.colors[1]).toEqual([255, 255, 0, 255]);
  }, 30000);

  it('downloads a compressed SVG package even when its expanded pages exceed 16 MiB and keeps the scene intact', async () => {
    const value = scene(); delete value.elements.star; delete value.pages['page-2']; value.pageOrder = ['page-1'];
    for (let number = 2; number <= 7; number++) {
      const pageId = `page-${number}`, textId = `title-${number}`;
      value.pageOrder.push(pageId); value.pages[pageId] = createPosterPage(3, { name: `Page ${number}`, background: '#ffffff', childIds: [textId], size: effectivePageSize(value, 'page-1') });
      value.elements[textId] = structuredClone(value.elements.title);
    }
    const result = await page.evaluate(async input => {
      const before = JSON.stringify(input);
      const api = (window as any).exportsForTest;
      const expandedPage = await api.exportSvg(input, {}, input.pageOrder[0]);
      const download = await api.createDesignDownload(input, {}, 'oversized', { format: 'svg', pageIds: input.pageOrder, multiplier: 1, transparent: false, quality: .94 });
      return { expandedTotal: expandedPage.length * input.pageOrder.length, size: download.bytes.length, type: download.contentType, unchanged: JSON.stringify(input) === before };
    }, value);
    expect(result.expandedTotal).toBeGreaterThan(16 * 1024 * 1024); expect(result.size).toBeLessThanOrEqual(16 * 1024 * 1024);
    expect(result.type).toBe('application/zip'); expect(result.unchanged).toBe(true);
  }, 30000);

  it('uses every registered font identity consistently in Canvas and self-contained SVG', async () => {
    const cases = Object.keys(BUILTIN_FONTS).map(fontId => applyOperations(scene(), [
      { type: 'updateText', elementId: 'title', text: 'Make room' },
      { type: 'updateStyle', elementId: 'title', patch: { fontId, fontSize: 40, italic: false, underline: false } },
    ]));
    const result = await page.evaluate(async scenes => {
      const api = (window as any).exportsForTest, results = [];
      for (const value of scenes) {
        const element = value.elements.title as any, svg = await api.exportSvg(value, {}, 'page-1'), png = await api.exportRaster(value, {}, 'png', 1, 'page-1');
        const markup = new TextDecoder().decode(svg), doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
        const pixels = [];
        for (const [bytes, type] of [[svg, 'image/svg+xml'], [png, 'image/png']]) {
          const image = new Image(), url = URL.createObjectURL(new Blob([bytes], { type }));
          try {
            image.src = url; await image.decode(); const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
            const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); pixels.push(context.getImageData(0, 0, 320, 240).data);
          } finally { URL.revokeObjectURL(url); }
        }
        let delta = 0; for (let i = 0; i < pixels[0].length; i++) delta += Math.abs(pixels[0][i] - pixels[1][i]);
        const config = api.textConfig(value, element), context = document.createElement('canvas').getContext('2d')!;
        context.font = `${value.fonts[element.fontId].weight} 40px ${config.fontFamily}`;
        results.push({ fontId: element.fontId, family: doc.querySelector('text')?.getAttribute('font-family'), weight: doc.querySelector('text')?.getAttribute('font-weight'),
          embeddedFamilies: [...(doc.querySelector('style')?.textContent ?? '').matchAll(/font-family:'([^']+)'/g)].map(match => match[1]),
          meanDelta: delta / pixels[0].length, width: context.measureText('Make room').width, bytes: svg.length, missing: api.missingGlyphs(value, 'page-1') });
      }
      return { results, sourceKeys: [...api.embeddedFontSources().keys()] };
    }, cases);
    expect(result.sourceKeys.sort()).toEqual(Object.keys(BUILTIN_FONT_ASSETS).sort());
    for (const entry of result.results) {
      const family = BUILTIN_FONTS[entry.fontId].family;
      expect(entry.family).toBe(family === 'Noto Sans SC' ? family : `${family}, Noto Sans SC`);
      expect(entry.weight).toBe(entry.fontId.endsWith('-bold') ? '700' : '400'); expect(entry.embeddedFamilies).toEqual([family]);
      expect(entry.missing).toEqual([]); expect(entry.meanDelta, entry.fontId).toBeLessThan(1);
      if (!entry.fontId.startsWith('noto-')) expect(entry.bytes).toBeLessThan(100_000);
    }
    expect(new Set(result.results.filter(entry => !entry.fontId.startsWith('noto-serif-')).map(entry => Math.round(entry.width)))).toHaveLength(6);
  }, 30000);

  it('fits all 18 premium template set pages with real fonts and no missing glyphs', async () => {
    const templates = PREMIUM_TEMPLATE_SETS.map(template => ({ templateId: template.id, scene: instantiateTemplate(template.id, 3) }));
    const results = await page.evaluate(async inputs => {
      const api = (window as any).exportsForTest;
      await api.prepareFonts();
      return inputs.flatMap(({ templateId, scene }) => scene.pageOrder.map(pageId => ({
        templateId, pageName: scene.pages[pageId].name, missing: api.missingGlyphs(scene, pageId),
        overflow: api.textOverflows(scene, pageId).map((elementId: string) => {
          const element = scene.elements[elementId];
          return { elementId, name: element.name, ...(element.type === 'text' ? {
            text: element.text, fontId: element.fontId, fontSize: element.fontSize,
            box: [element.width, element.height], lineHeight: element.lineHeight, letterSpacing: element.letterSpacing,
          } : {}) };
        }),
      })));
    }, templates);
    expect(results).toHaveLength(18);
    expect(results.filter(result => result.missing.length || result.overflow.length)).toEqual([]);
  }, 30000);

  it('renders editable Chinese serif copy with the primary font and matching SVG and Canvas output', async () => {
    const cases = ['noto-serif-regular', 'noto-serif-bold'].map(fontId => applyOperations(scene(), [
      { type: 'updateStyle', elementId: 'title', patch: { fontId: 'noto-regular' } },
      { type: 'updateText', elementId: 'title', text: '慢一点，才看得见\n把日常，磨成风味\n万物有形，蓝晒植物影像展' },
      { type: 'updateStyle', elementId: 'title', patch: { fontId, fontSize: 20, height: 180, italic: false, underline: false } },
    ]));
    const results = await page.evaluate(async inputs => {
      const api = (window as any).exportsForTest, results = [];
      let previousWeightPixels: Uint8ClampedArray | undefined;
      const rasterPixels = async (bytes: Uint8Array, type: string) => {
        const image = new Image(), url = URL.createObjectURL(new Blob([Uint8Array.from(bytes).buffer], { type }));
        try {
          image.src = url; await image.decode(); const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
          const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); return context.getImageData(0, 0, 320, 240).data;
        } finally { URL.revokeObjectURL(url); }
      };
      for (const input of inputs) {
        const fontId = (input.elements.title as any).fontId;
        const svg = await api.exportSvg(input, {}, 'page-1'), png = await api.exportRaster(input, {}, 'png', 1, 'page-1');
        const markup = new TextDecoder().decode(svg), vector = await rasterPixels(svg, 'image/svg+xml'), raster = await rasterPixels(png, 'image/png');
        let delta = 0; for (let index = 0; index < vector.length; index++) delta += Math.abs(vector[index] - raster[index]);
        const fonts = [...api.pageFontIds(input, 'page-1')], missing = api.missingGlyphs(input, 'page-1'), overflow = api.textOverflows(input, 'page-1');
        (input.elements.title as any).fontId = fontId.endsWith('-bold') ? 'noto-bold' : 'noto-regular';
        const fallback = await rasterPixels(await api.exportRaster(input, {}, 'png', 1, 'page-1'), 'image/png');
        let changedPixels = 0;
        for (let index = 0; index < raster.length; index += 4) if (Math.abs(raster[index] - fallback[index]) + Math.abs(raster[index + 1] - fallback[index + 1]) + Math.abs(raster[index + 2] - fallback[index + 2]) > 30) changedPixels++;
        let weightChangedPixels = 0;
        if (previousWeightPixels) for (let index = 0; index < raster.length; index += 4) if (Math.abs(raster[index] - previousWeightPixels[index]) + Math.abs(raster[index + 1] - previousWeightPixels[index + 1]) + Math.abs(raster[index + 2] - previousWeightPixels[index + 2]) > 30) weightChangedPixels++;
        previousWeightPixels = raster;
        results.push({ fontId, fonts, missing, overflow, embeddedWoff: markup.includes('data:font/woff2;base64,'), meanDelta: delta / vector.length, changedPixels, weightChangedPixels });
      }
      return results;
    }, cases);
    for (const result of results) {
      expect(result.fonts).toEqual([result.fontId]); expect(result.missing).toEqual([]); expect(result.overflow).toEqual([]);
      expect(result.embeddedWoff).toBe(true); expect(result.meanDelta).toBeLessThan(1);
      expect(result.changedPixels, 'Chinese serif must not silently render as the sans fallback').toBeGreaterThan(400);
    }
    expect(results[1].weightChangedPixels, 'The shared variable font must render distinct 400 and 700 weights').toBeGreaterThan(400);
    expect(fontModuleRequests.filter(path => path === '/font-noto-serif.mjs')).toHaveLength(1);
  }, 30000);

  it('embeds a shared variable font once for mixed weights while preserving static font sources and pixels', async () => {
    const cases = [
      ['noto-serif-regular', 'noto-serif-bold'], ['noto-serif-bold', 'noto-serif-regular'],
      ['noto-regular', 'noto-bold'], ['bodoni-regular', 'bodoni-bold'], ['dm-regular', 'dm-bold'],
    ].map(fontIds => {
      const text = fontIds[0].startsWith('noto-') ? '万物有形 · 2026' : 'Make room · 2026';
      return applyOperations(scene(), [
        { type: 'updateText', elementId: 'title', text },
        { type: 'updateStyle', elementId: 'title', patch: { fontId: fontIds[0], fontSize: 28, height: 80, italic: false, underline: false } },
        { type: 'addElement', pageId: 'page-1', elementId: 'second-weight', element: {
          ...elementBase('Second weight', 280, 80, 20, 140), type: 'text', text, fontId: fontIds[1], fontSize: 28,
          fill: '#ffffff', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top',
        } },
      ]);
    });
    const results = await page.evaluate(async inputs => {
      const api = (window as any).exportsForTest, results = [];
      for (const input of inputs) {
        const before = JSON.stringify(input), fontIds = [...api.pageFontIds(input, 'page-1')];
        const svg = await api.exportSvg(input, {}, 'page-1'), png = await api.exportRaster(input, {}, 'png', 1, 'page-1');
        const doc = new DOMParser().parseFromString(new TextDecoder().decode(svg), 'image/svg+xml'), css = doc.querySelector('style')?.textContent ?? '';
        const pixels: Uint8ClampedArray[][] = [];
        for (const [bytes, type] of [[svg, 'image/svg+xml'], [png, 'image/png']]) {
          const image = new Image(), url = URL.createObjectURL(new Blob([bytes], { type }));
          try {
            image.src = url; await image.decode(); const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
            const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
            pixels.push([context.getImageData(0, 0, 320, 120).data, context.getImageData(0, 120, 320, 120).data]);
          } finally { URL.revokeObjectURL(url); }
        }
        const meanDeltas = [0, 1].map(weight => {
          let delta = 0; for (let index = 0; index < pixels[0][weight].length; index++) delta += Math.abs(pixels[0][weight][index] - pixels[1][weight][index]);
          return delta / pixels[0][weight].length;
        });
        let weightChangedPixels = 0;
        for (let index = 0; index < pixels[0][0].length; index += 4) if (Math.abs(pixels[0][0][index] - pixels[0][1][index]) > 30 || Math.abs(pixels[0][0][index + 1] - pixels[0][1][index + 1]) > 30) weightChangedPixels++;
        results.push({ fontIds, unchanged: before === JSON.stringify(input), sourceCount: [...css.matchAll(/src:url\(data:font\//g)].length,
          faceWeights: [...css.matchAll(/font-weight:([^;]+);/g)].map(match => match[1]),
          textWeights: [...doc.querySelectorAll('text')].map(text => text.getAttribute('font-weight')),
          sourceLengths: [...css.matchAll(/;base64,([A-Za-z0-9+/=]+)\)/g)].map(match => match[1].length),
          expectedSourceLengths: fontIds.map(fontId => api.embeddedFontSources().get(fontId).length),
          meanDeltas, weightChangedPixels, bytes: svg.length });
      }
      return results;
    }, cases);
    for (const [index, result] of results.entries()) {
      const expectedIds = [(cases[index].elements.title as any).fontId, (cases[index].elements['second-weight'] as any).fontId], variable = index < 2;
      expect(result.fontIds).toEqual(expectedIds); expect(result.unchanged).toBe(true);
      expect(result.textWeights).toEqual(expectedIds.map(fontId => String(BUILTIN_FONTS[fontId].weight)));
      expect(result.faceWeights).toEqual(variable ? ['400 700'] : ['400', '700']);
      expect(result.sourceCount).toBe(variable ? 1 : 2);
      expect(result.sourceLengths).toEqual(variable ? [result.expectedSourceLengths[0]] : result.expectedSourceLengths);
      if (variable) expect(result.bytes).toBeLessThan(result.expectedSourceLengths[0] + 10_000);
      for (const delta of result.meanDeltas) expect(delta, expectedIds.join('/')).toBeLessThan(1);
      expect(result.weightChangedPixels, 'Both SVG weights must remain visually distinct').toBeGreaterThan(100);
    }
  }, 30000);

  it('renders Chinese with explicit same-weight Noto fallback and rejects glyphs outside both fonts', async () => {
    const cases = ['bodoni-regular', 'bodoni-bold', 'dm-regular', 'dm-bold'].map(fontId => applyOperations(scene(), [
      { type: 'updateText', elementId: 'title', text: 'October 中文' },
      { type: 'updateStyle', elementId: 'title', patch: { fontId, fontSize: 32, italic: false, underline: false } },
    ]));
    const result = await page.evaluate(async scenes => {
      const api = (window as any).exportsForTest, results = [];
      for (const value of scenes) {
        const fontId = (value.elements.title as any).fontId, svg = await api.exportSvg(value, {}, 'page-1'), png = await api.exportRaster(value, {}, 'png', 1, 'page-1');
        const doc = new DOMParser().parseFromString(new TextDecoder().decode(svg), 'image/svg+xml'), pixels = [];
        for (const [bytes, type] of [[svg, 'image/svg+xml'], [png, 'image/png']]) {
          const image = new Image(), url = URL.createObjectURL(new Blob([bytes], { type }));
          try {
            image.src = url; await image.decode(); const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
            const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); pixels.push(context.getImageData(0, 0, 320, 240).data);
          } finally { URL.revokeObjectURL(url); }
        }
        let delta = 0; for (let i = 0; i < pixels[0].length; i++) delta += Math.abs(pixels[0][i] - pixels[1][i]);
        const missingBefore = api.missingGlyphs(value, 'page-1'), fonts = [...api.pageFontIds(value, 'page-1')];
        (value.elements.title as any).text = 'October \u{1f4a9}';
        const missingAfter = api.missingGlyphs(value, 'page-1'), rejected = [];
        for (const format of ['svg', 'png']) {
          try { if (format === 'svg') await api.exportSvg(value, {}, 'page-1'); else await api.exportRaster(value, {}, 'png', 1, 'page-1'); rejected.push(false); }
          catch (error) { rejected.push(String(error).includes('不支持')); }
        }
        results.push({ fontId, fonts, missingBefore, missingAfter, rejected, meanDelta: delta / pixels[0].length,
          embeddedWeights: [...(doc.querySelector('style')?.textContent ?? '').matchAll(/font-weight:(\d+)/g)].map(match => match[1]) });
      }
      return results;
    }, cases);
    for (const entry of result) {
      const bold = entry.fontId.endsWith('-bold'); expect(entry.fonts).toEqual([entry.fontId, bold ? 'noto-bold' : 'noto-regular']);
      expect(entry.embeddedWeights).toEqual(bold ? ['700', '700'] : ['400', '400']);
      expect(entry.missingBefore).toEqual([]); expect(entry.missingAfter).toEqual(['💩']); expect(entry.rejected).toEqual([true, true]);
      expect(entry.meanDelta, entry.fontId).toBeLessThan(1);
    }
  }, 30000);
});
