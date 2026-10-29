import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { create as createFont } from 'fontkit';
import { chromium, type Browser, type Page } from 'playwright';
import { applyOperations, BUILTIN_FONTS_V4, elementBase, initialPosterScene, migratePosterElementToV4, type BlendMode, type PosterDraftSceneV4 } from '@unidocs/doctype-poster';
import { BUILTIN_FONT_ASSETS } from '../../packages/view-poster/src/font-assets.js';
import runtimeManifest from '../../packages/doctype-poster/assets/text-runtime/manifest.json' with { type: 'json' };
import { inspectPdf, renderPdf } from '../pdf/runtime.js';

const root = resolve(import.meta.dirname, '../..');
const modes: BlendMode[] = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten'];
function blank(width: number, height: number) {
  return applyOperations(initialPosterScene(4), [{ type: 'resizePages', pageIds: ['page-1'], width, height, fit: 'none' },
    { type: 'setBackground', pageId: 'page-1', background: '#ffffff' }]);
}
function fonts() {
  const scene = blank(800, 520);
  scene.fonts = { ...BUILTIN_FONTS_V4 };
  for (const [index, fontId] of ['noto-regular', 'noto-bold', 'noto-serif-regular', 'noto-serif-bold'].entries()) {
    scene.elements[`text-${index}`] = migratePosterElementToV4({ ...elementBase(fontId, 740, 100, 30, 20 + index * 120), type: 'text',
      text: '中文海报 office', fontId, fontSize: 56, fill: '#202020', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' });
  }
  scene.pages['page-1'].childIds = Object.keys(scene.elements); return scene;
}
function paints() {
  const scene = blank(600, 400);
  for (const [index, mode] of modes.entries()) {
    const x = index % 3 * 200 + 10, y = Math.floor(index / 3) * 150 + 10;
    scene.elements[`back-${index}`] = { ...elementBase('Backdrop', 180, 130, x, y), type: 'shape', kind: 'rect', blendMode: 'normal', fill: '#40a0c0', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
    scene.elements[`front-${index}`] = { ...elementBase(mode, 140, 90, x + 20, y + 20), type: 'shape', kind: 'rect', blendMode: mode, fill: '#c04080', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
  }
  scene.elements.gradient = { ...elementBase('Opaque gradient', 260, 50, 20, 330), type: 'shape', kind: 'rect', blendMode: 'normal',
    fill: { kind: 'linear', from: [0, 0], to: [1, 0], stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] },
    stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
  scene.elements.buffered = { ...elementBase('Buffered reflected ellipse', 100, 45, 490, 325), transform: [-1, .15, .3, 1, 490, 325], type: 'shape', kind: 'ellipse', blendMode: 'normal',
    opacity: .6, fill: '#16b6b0', stroke: '#4b2270', strokeWidth: 10, cornerRadius: 0 };
  scene.pages['page-1'].childIds = Object.keys(scene.elements); return scene;
}

/** Real scene/resource/font engine -> two-pass planner -> PDF writer. Poppler
 * supplies the independent PDF image; Canvas is the existing editor oracle. */
describe('M5 complete vector PDF scenes and font outlines', () => {
  let browser: Browser | undefined, server: Server | undefined, page: Page, directory: string;
  const failures: string[] = [];
  beforeAll(async () => {
    const code = `
      import {createPdfExportJob} from './packages/view-poster/src/pdf-export-job.ts';
      import {normalizePdfSettings} from './packages/view-poster/src/print-settings.ts';
      import {exportRaster} from './packages/view-poster/src/render.ts';
      const base64 = bytes => new Promise((resolve,reject) => {const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(new Blob([bytes]));});
      window.producePdfScene = async scene => {
        const before=JSON.stringify(scene),job=createPdfExportJob({scene,bytes:{},pageIds:scene.pageOrder,title:'M5 real scene',settings:normalizePdfSettings()});
        let output,planReady=false;
        try {
          const plan=await job.ready;planReady=true;
          const lease=await plan.acquireBatch(0);
          try {output={pdf:await base64(lease.bytes),reports:plan.pages.map(p=>p.report),batchCount:plan.batches.length,batch:plan.batches[0],sourceDigest:plan.sourceDigest};}
          finally {lease.release();}
          output.reference=await base64(await exportRaster(scene,{},'png',2,scene.pageOrder[0]));
        } catch(error) {output={error:String(error),name:error.name};}
        finally {job.release();}
        return {...output,planReady,unchanged:before===JSON.stringify(scene),used:job.budget.usedBytes,peak:job.budget.peakBytes};
      };`;
    const built = await build({ absWorkingDir: root, stdin: { contents: code, resolveDir: root, sourcefile: 'm5-pdf-scene.ts' }, bundle: true,
      write: false, platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    const modules = new Map<string, Uint8Array | string>([['/test.js', built.outputFiles[0].contents]]);
    for (const asset of Object.values(BUILTIN_FONT_ASSETS)) {
      if (modules.has(`/${asset.module}`)) continue;
      const bytes = await readFile(join(root, 'packages/view-poster/assets/fonts', asset.file)), font = createFont(bytes);
      if (!('characterSet' in font)) throw new Error('Expected single font');
      modules.set(`/${asset.module}`, `export const base64=${JSON.stringify(bytes.toString('base64'))};export const characters=${JSON.stringify(font.characterSet)};`);
    }
    const wasm = Object.fromEntries(await Promise.all(runtimeManifest.modules.map(async record => [record.id,
      (await readFile(join(root, 'packages/doctype-poster/assets/text-runtime', record.file))).toString('base64')])));
    modules.set('/text-runtime.mjs', `export const modules=${JSON.stringify(wasm)};`);
    server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (path === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><script type="module" src="/test.js"></script>'); return; }
      const content = modules.get(path); if (!content) { response.statusCode = 404; response.end(); return; }
      response.setHeader('Content-Type', 'text/javascript'); response.end(content);
    });
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
    browser = await chromium.launch({ headless: true }); page = await browser.newPage();
    page.on('pageerror', error => failures.push(error.message));
    await page.goto(`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`);
    await page.waitForFunction(() => typeof (window as any).producePdfScene === 'function');
    const base = join(root, '.local/test-artifacts/m5-scene'); await mkdir(base, { recursive: true }); directory = await mkdtemp(join(base, 'run-'));
  }, 60000);
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server!.close(() => done())); });

  async function produce(scene: PosterDraftSceneV4, name: string) {
    const result = await page.evaluate(scene => (window as any).producePdfScene(scene), scene);
    await writeFile(join(directory, `${name}.json`), JSON.stringify({ ...result, pdf: undefined, reference: undefined }, null, 2));
    expect(result.error).toBeUndefined(); expect(result.unchanged).toBe(true); expect(result.used).toBe(0); expect(result.peak).toBeLessThanOrEqual(64 * 1024 * 1024);
    expect(result.planReady).toBe(true); expect(result.batchCount).toBe(1); expect(result.reports).toHaveLength(1);
    expect(result.reports[0].replacements).toEqual([]);
    const path = join(directory, `${name}.pdf`), reference = Buffer.from(result.reference, 'base64');
    await writeFile(path, Buffer.from(result.pdf, 'base64')); await writeFile(join(directory, `${name}-canvas.png`), reference);
    const inspection = await inspectPdf(path), renderedPages = await renderPdf(path, { dpi: 192 });
    expect(inspection.pages).toHaveLength(1); expect(renderedPages).toHaveLength(1);
    const [rendered] = renderedPages;
    expect(inspection.images).toEqual([]); expect(inspection.counts.pathCommands).toBeGreaterThan(0);
    expect(inspection.input.sha256).toBe(result.batch.sha256);
    const difference = await page.evaluate(async ({ actual, reference }) => {
      const decode = async (data: string) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        try { const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
          const context = canvas.getContext('2d')!; context.drawImage(bitmap, 0, 0); return { width: canvas.width, height: canvas.height, rgba: context.getImageData(0, 0, canvas.width, canvas.height).data }; }
        finally { bitmap.close(); }
      };
      const a = await decode(actual), b = await decode(reference);
      if (a.width !== b.width || a.height !== b.height) throw new Error('PDF and Canvas full-page dimensions differ');
      let total = 0, large = 0, maximum = 0;
      const canvas = document.createElement('canvas'); canvas.width = a.width; canvas.height = a.height;
      const context = canvas.getContext('2d')!, diff = context.createImageData(a.width, a.height);
      for (let at = 0; at < a.rgba.length; at += 4) {
        let pixelMax = 0;
        for (let c = 0; c < 3; c++) { const delta = Math.abs(a.rgba[at + c] - b.rgba[at + c]); total += delta; pixelMax = Math.max(pixelMax, delta); diff.data[at + c] = Math.min(255, delta * 4); }
        maximum = Math.max(maximum, pixelMax); if (pixelMax > 12) large++; diff.data[at + 3] = 255;
      }
      context.putImageData(diff, 0, 0);
      const sample = (x: number, y: number) => [...a.rgba.slice((y * a.width + x) * 4, (y * a.width + x) * 4 + 4)];
      const ink = Array.from({ length: 4 }, (_, line) => {
        let value = 0;
        for (let y = (20 + line * 120) * 2; y < (120 + line * 120) * 2 && y < a.height; y++) for (let x = 60; x < Math.min(a.width, 700); x++) value += (255 - a.rgba[(y * a.width + x) * 4]) / 255;
        return value;
      });
      return { width: a.width, height: a.height, mean: total / (a.width * a.height * 3), largeFraction: large / (a.width * a.height), maximum,
        blendSamples: Array.from({ length: 6 }, (_, index) => sample((index % 3 * 200 + 100) * 2, (Math.floor(index / 3) * 150 + 70) * 2)),
        gradientSamples: [40, 150, 260].map(x => sample(x * 2, 355 * 2)).filter(row => row.length === 4), ink, diff: canvas.toDataURL('image/png').split(',')[1] };
    }, { actual: Buffer.from(rendered.bytes).toString('base64'), reference: reference.toString('base64') });
    await writeFile(join(directory, `${name}-difference.png`), Buffer.from(difference.diff, 'base64'));
    await writeFile(join(directory, `${name}-comparison.json`), JSON.stringify({ ...difference, diff: undefined }, null, 2));
    // Frozen before the first full-scene run. Edge AA maxima are recorded rather
    // than used to hide a whole-page shift; large-error area is independently capped.
    expect(difference.mean).toBeLessThanOrEqual(.7); expect(difference.largeFraction).toBeLessThanOrEqual(.01);
    expect(failures).toEqual([]); return { inspection, difference };
  }
  it('preserves actual Chinese/Latin 400/700 glyph outlines, including variable serif sources', async () => {
    const { difference } = await produce(fonts(), 'font-outlines');
    expect(difference.ink[1]).toBeGreaterThan(difference.ink[0] * 1.1);
    expect(difference.ink[3]).toBeGreaterThan(difference.ink[2] * 1.1);
  }, 90000);
  it('preserves six blends, gradient geometry and a reflected buffered fill/stroke source', async () => {
    const { inspection, difference } = await produce(paints(), 'vector-paints');
    expect(inspection.pages[0].formPlacements.length).toBeGreaterThan(0);
    expect(inspection.pages[0].shadingPlacements.length).toBeGreaterThan(0);
    for (const [index, mode] of modes.entries()) {
      const expected = [192, 64, 128].map((s, channel) => { const b = [64, 160, 192][channel];
        if (mode === 'multiply') return Math.round(s * b / 255);
        if (mode === 'screen') return Math.round(255 - (255 - s) * (255 - b) / 255);
        if (mode === 'overlay') return Math.round(b < 128 ? 2 * s * b / 255 : 255 - 2 * (255 - s) * (255 - b) / 255);
        if (mode === 'darken') return Math.min(s, b); if (mode === 'lighten') return Math.max(s, b); return s;
      });
      expected.forEach((value, channel) => expect(Math.abs(difference.blendSamples[index][channel] - value)).toBeLessThanOrEqual(3));
    }
    [40, 150, 260].forEach((x, index) => { const t = (x + .25 - 20) / 260;
      [255 * (1 - t), 0, 255 * t].forEach((value, channel) => expect(Math.abs(difference.gradientSamples[index][channel] - value)).toBeLessThanOrEqual(5)); });
  }, 90000);
  it('rejects a later page with a real missing glyph without publishing a plan or changing input', async () => {
    const scene = fonts(), text = scene.elements['text-0']; if (text.type !== 'text') throw new Error('Expected text fixture');
    scene.pages['page-2'] = { ...scene.pages['page-1'], name: 'Missing glyph', childIds: ['bad'] }; scene.pageOrder.push('page-2');
    scene.elements.bad = { ...structuredClone(text), text: '\u{10ffff}', runs: [{ start: 0, end: 2, style: structuredClone(text.defaultStyle) }] };
    const result = await page.evaluate(scene => (window as any).producePdfScene(scene), scene);
    await writeFile(join(directory, 'missing-glyph.json'), JSON.stringify(result, null, 2));
    expect(result.name).toBe('PdfPreflightError'); expect(result.error).toContain('bad：字体缺少字符');
    expect(result.planReady).toBe(false); expect(result.pdf).toBeUndefined(); expect(result.used).toBe(0); expect(result.unchanged).toBe(true);
  }, 90000);
});
