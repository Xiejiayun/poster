import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { create as createFont } from 'fontkit';
import { chromium, type Browser, type Page } from 'playwright';
import { applyOperations, elementBase, initialPosterScene, type LegacyPosterDraftScene as PosterDraftScene, type LegacyTextElement as TextElement } from '../../packages/doctype-poster/src/index.js';
import { BUILTIN_FONT_ASSETS } from '../../packages/view-poster/src/font-assets.js';

function text(name: string, value: string, width = 1000, height = 30): TextElement {
  return { ...elementBase(name, width, height, 20, 20), type: 'text', text: value, fontId: 'noto-regular', fontSize: 24, fill: '#112233', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' };
}
function fixture(): PosterDraftScene {
  return applyOperations(initialPosterScene(3), [
    { type: 'addPage', pageId: 'page-2', name: '需要检查的一页' },
    { type: 'addElement', pageId: 'page-2', elementId: 'multiline', element: text('四行标题', '第一行\n第二行\n第三行\n第四行') },
    { type: 'addElement', pageId: 'page-2', elementId: 'glyph', element: text('缺字标题', '💩', 100, 60) },
    { type: 'addElement', pageId: 'page-2', elementId: 'outside', element: { ...elementBase('画板外矩形', 80, 80, -60, 200), type: 'shape', kind: 'rect', fill: '#123456', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 } },
    { type: 'addElement', pageId: 'page-2', elementId: 'invisible', element: text('不可见标题', '💩\n多行\n溢出', 1, 1) },
    { type: 'groupElements', groupId: 'hidden-group', elementIds: ['invisible'] },
    { type: 'updateStyle', elementId: 'hidden-group', patch: { opacity: 0 } },
  ]);
}

describe('design inspection in Chromium', () => {
  let server: Server, browser: Browser, page: Page, address: string;
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    // The local Host stub only isolates editor interactions; real Host persistence
    // and diagnostics navigation are covered by the separate integration suite.
    const built = await build({ absWorkingDir: root, stdin: { contents: `
      import React from 'react'; import {createRoot} from 'react-dom/client';
      import Konva from 'konva';
      import {Editor} from './packages/view-poster/src/editor.tsx';
      import {PosterSession} from './packages/view-poster/src/session.ts';
      import * as render from './packages/view-poster/src/render.ts';
      import * as vector from './packages/view-poster/src/vector-export.ts';
      import {inspectDesign} from './packages/view-poster/src/design-check-panel.tsx';
      import './packages/view-poster/src/styles.css'; import './packages/view-poster/src/studio.css';
      window.checkApi={...render,...vector,inspectDesign,Konva};
      let root;
      window.openEditor=async(scene)=>{root?.unmount();window.session?.dispose(); await render.prepareFonts();
        const container=document.createElement('div');document.body.replaceChildren(container);root=createRoot(container);
        window.hostCalls=[];const host={setLocalDraft:async()=>{window.hostCalls.push('draft');return{};},download:async()=>{window.hostCalls.push('download');return{};}};
        const session=new PosterSession({scene,host,baseVersionIdx:0});window.session=session;
        root.render(React.createElement(Editor,{session,host,title:'检查测试',onComment:async()=>{}}));
      };
    `, sourcefile: 'design-check-test.ts', resolveDir: root }, bundle: true, write: false, outdir: 'test-output', platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    const modules = new Map<string, Uint8Array | string>([
      ['/test.js', built.outputFiles.find(file => file.path.endsWith('.js'))!.contents],
      ['/test.css', built.outputFiles.find(file => file.path.endsWith('.css'))!.contents],
    ]);
    for (const { file, module } of Object.values(BUILTIN_FONT_ASSETS)) {
      const bytes = await readFile(resolve(root, 'packages/view-poster/assets/fonts', file)), font = createFont(bytes);
      if (!('characterSet' in font)) throw new Error('Expected a single font');
      modules.set(`/${module}`, `export const base64=${JSON.stringify(bytes.toString('base64'))};export const characters=${JSON.stringify(font.characterSet)};`);
    }
    server = createServer((request, response) => {
      if (request.url === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/test.css"><script type="module" src="/test.js"></script>'); return; }
      const content = modules.get(request.url ?? '');
      if (!content) { response.statusCode = 404; response.end(); return; }
      response.setHeader('Content-Type', request.url?.endsWith('.css') ? 'text/css' : 'text/javascript'); response.end(content);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    address = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 60000);
  beforeEach(async () => {
    await page?.close(); page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(address); await page.waitForFunction(() => !!(window as any).checkApi);
  });
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server.close(() => done())); });

  it('distinguishes browser measurements, estimates and geometry and skips invisible ancestors', async () => {
    const findings = await page.evaluate(async scene => (window as any).checkApi.inspectDesign(scene), fixture());
    expect(findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'text-overflow', elementId: 'multiline', pageId: 'page-2', source: 'browser' }),
      expect.objectContaining({ code: 'missing-glyph', elementId: 'glyph', pageId: 'page-2', source: 'browser' }),
      expect.objectContaining({ code: 'text-capacity-estimate', elementId: 'multiline', source: 'estimate' }),
      expect.objectContaining({ code: 'outside-page', elementId: 'outside', source: 'structure' }),
    ]));
    expect(findings.some((item: any) => item.elementId === 'invisible')).toBe(false);
    const hidden = fixture(); hidden.elements['hidden-group'].opacity = 1; hidden.elements['hidden-group'].hidden = true;
    expect((await page.evaluate(async scene => (window as any).checkApi.inspectDesign(scene), hidden)).some((item: any) => item.elementId === 'invisible')).toBe(false);
  });

  it('detects an omitted wide glyph, blocks every image/PDF export and clears after a width correction', async () => {
    const scene = applyOperations(initialPosterScene(3), [{ type: 'addElement', pageId: 'page-1', elementId: 'wide', element: text('单字', 'W', 1, 300) }]);
    const result = await page.evaluate(async value => {
      const api = (window as any).checkApi; await api.prepareFonts();
      const findings = api.browserTextDiagnostics(value), overflow = api.textOverflows(value), failures = [];
      for (const exportFile of [() => api.exportRaster(value, {}, 'png'), () => api.exportRaster(value, {}, 'jpeg'), () => api.exportSvg(value, {}), () => api.exportPdf(value, {})]) {
        try { await exportFile(); failures.push(false); } catch (error) { failures.push(String(error).includes('溢出')); }
      }
      value.elements.wide.width = 100;
      return { findings, overflow, failures, fixed: api.textOverflows(value), exported: (await api.exportSvg(value, {})).length > 0 };
    }, scene);
    expect(result.overflow).toEqual(['wide']); expect(result.findings[0]).toMatchObject({ code: 'text-overflow', elementId: 'wide' });
    expect(result.failures).toEqual([true, true, true, true]); expect(result.fixed).toEqual([]); expect(result.exported).toBe(true);
  }, 30000);

  it('catches explicit blank lines and extreme letter spacing without flagging a fitting multiline text', async () => {
    const scene = applyOperations(initialPosterScene(3), [{ type: 'addElement', pageId: 'page-1', elementId: 'lines', element: text('空行', '一\n\n\n四') }]);
    const result = await page.evaluate(async value => {
      const api = (window as any).checkApi; await api.prepareFonts();
      const before = api.textOverflows(value); value.elements.lines.height = 150;
      const fits = api.textOverflows(value); Object.assign(value.elements.lines, { text: 'W', width: 80, letterSpacing: 200 });
      return { before, fits, spacing: api.textOverflows(value) };
    }, scene);
    expect(result).toEqual({ before: ['lines'], fits: [], spacing: ['lines'] });
  });

  it('detects negative tracking at both rendered edges and blocks every export until corrected', async () => {
    const scene = applyOperations(initialPosterScene(3), [
      { type: 'setPageSize', width: 160, height: 80 },
      { type: 'setBackground', pageId: 'page-1', background: 'transparent' },
      { type: 'addElement', pageId: 'page-1', elementId: 'tracked', element: { ...text('负字距', 'W', 10, 30), fontSize: 20, lineHeight: 1, letterSpacing: -20, transform: [1, 0, 0, 1, 60, 20] } },
    ]);
    const results = await page.evaluate(async value => {
      const api = (window as any).checkApi; await api.prepareFonts();
      const element = value.elements.tracked as TextElement;
      const cases = [
        { text: 'W', width: 10, align: 'left' },
        { text: 'WW', width: 60, align: 'left' },
        { text: 'W', width: 30, align: 'center' },
        { text: 'W', width: 60, align: 'right' },
      ] as const;
      const results = [];
      for (const sample of cases) {
        Object.assign(element, sample, { letterSpacing: -20 });
        // Observe actual Konva pixels independently of the diagnostic math.
        const stage = new api.Konva.Stage({ container: document.createElement('div'), width: 160, height: 80 });
        let paintedLeft = Infinity, paintedRight = -Infinity;
        try {
          api.renderScene(stage, value, new Map());
          const canvas = stage.toCanvas({ pixelRatio: 2 }), pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
          for (let index = 3; index < pixels.length; index += 4) if (pixels[index] > 16) {
            const x = ((index - 3) / 4) % canvas.width / 2 - element.transform[4];
            paintedLeft = Math.min(paintedLeft, x); paintedRight = Math.max(paintedRight, x + .5);
          }
        } finally { stage.destroy(); }
        const overflow = api.textOverflows(value), findings = await api.inspectDesign(value), failures = [];
        for (const exportFile of [() => api.exportRaster(value, {}, 'png'), () => api.exportRaster(value, {}, 'jpeg'), () => api.exportSvg(value, {}), () => api.exportPdf(value, {})]) {
          try { await exportFile(); failures.push(false); } catch (error) { failures.push(String(error).includes('溢出')); }
        }
        results.push({ ...sample, paintedLeft, paintedRight, overflow, findings, failures });
      }
      Object.assign(element, { text: 'W', width: 30, align: 'left', letterSpacing: -20 });
      const widerSingle = api.textOverflows(value);
      Object.assign(element, { text: 'W ' });
      const trailingSpace = api.textOverflows(value);
      Object.assign(element, { text: 'WW', width: 60, letterSpacing: -2 });
      const corrected = api.textOverflows(value);
      Object.assign(element, { text: 'AV', letterSpacing: 2 });
      return { results, widerSingle, trailingSpace, corrected, positive: api.textOverflows(value), exported: (await api.exportSvg(value, {})).length > 0 };
    }, scene);
    for (const sample of results.results) {
      expect(sample.overflow).toEqual(['tracked']);
      expect(sample.findings).toContainEqual(expect.objectContaining({ code: 'text-overflow', elementId: 'tracked', source: 'browser' }));
      expect(sample.failures).toEqual([true, true, true, true]);
      if (sample.text === 'WW') expect(sample.paintedLeft).toBeLessThan(0);
      else expect(sample.paintedRight).toBeGreaterThan(sample.width);
    }
    expect(results.widerSingle).toEqual([]); expect(results.trailingSpace).toEqual([]); expect(results.corrected).toEqual([]); expect(results.positive).toEqual([]); expect(results.exported).toBe(true);
  }, 30000);

  it('keeps tracked DM Sans right alignment inside its frame with matching Canvas and SVG pixels', async () => {
    const scene = applyOperations(initialPosterScene(3), [
      { type: 'setPageSize', width: 450, height: 100 },
      { type: 'setBackground', pageId: 'page-1', background: 'transparent' },
      { type: 'addElement', pageId: 'page-1', elementId: 'index', element: { ...text('品牌故事英文索引', 'OUR DAILY RITUAL', 365, 40), fontId: 'dm-regular', fontSize: 22, lineHeight: 1.3, letterSpacing: 1.8, align: 'right' } },
    ]);
    const result = await page.evaluate(async value => {
      const api = (window as any).checkApi; await api.prepareFonts();
      const element = value.elements.index as TextElement, buffers = [], bounds = [];
      for (const [bytes, type] of [[await api.exportRaster(value, {}, 'png'), 'image/png'], [await api.exportSvg(value, {}), 'image/svg+xml']]) {
        const image = new Image(), url = URL.createObjectURL(new Blob([bytes], { type }));
        try {
          image.src = url; await image.decode();
          const canvas = document.createElement('canvas'); canvas.width = 450; canvas.height = 100;
          const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
          const pixels = context.getImageData(0, 0, 450, 100).data;
          let left = Infinity, right = -Infinity;
          for (let index = 3; index < pixels.length; index += 4) if (pixels[index] > 16) {
            const x = ((index - 3) / 4) % 450 - element.transform[4];
            left = Math.min(left, x); right = Math.max(right, x + 1);
          }
          buffers.push(pixels); bounds.push({ left, right });
        } finally { URL.revokeObjectURL(url); }
      }
      let delta = 0, paintedPixels = 0;
      for (let index = 0; index < buffers[0].length; index += 4) {
        if (buffers[0][index + 3] || buffers[1][index + 3]) paintedPixels++;
        for (let channel = 0; channel < 4; channel++) delta += Math.abs(buffers[0][index + channel] - buffers[1][index + channel]);
      }
      return { overflow: api.textOverflows(value), bounds, paintedPixels, meanPaintedDelta: delta / (paintedPixels * 4) };
    }, scene);
    expect(result.overflow).toEqual([]); expect(result.paintedPixels).toBeGreaterThan(100);
    for (const bounds of result.bounds) { expect(bounds.left).toBeGreaterThanOrEqual(0); expect(bounds.right).toBeLessThanOrEqual(365); }
    expect(result.bounds[0]).toEqual(result.bounds[1]); expect(result.meanPaintedDelta).toBeLessThan(2);
  }, 30000);

  it('groups all pages, traps focus and locates the correct page and editable element', async () => {
    await page.evaluate(async scene => (window as any).openEditor(scene), fixture());
    const open = page.getByRole('button', { name: '设计检查', exact: true }); await open.click();
    const dialog = page.getByRole('dialog', { name: '设计检查', exact: true });
    await dialog.getByTestId('diagnostic-text-overflow-multiline').waitFor();
    expect(await dialog.getByRole('region').count()).toBe(2);
    expect(await dialog.getByText('浏览器实测', { exact: true }).count()).toBe(2);
    expect(await dialog.getByText('排版估计', { exact: true }).count()).toBeGreaterThan(0);
    await page.keyboard.press('Shift+Tab');
    expect(await dialog.locator('button').last().evaluate(node => document.activeElement === node)).toBe(true);
    await page.keyboard.press('Tab'); expect(await page.getByRole('button', { name: '关闭设计检查' }).evaluate(node => document.activeElement === node)).toBe(true);
    const before = await page.evaluate(() => JSON.stringify((window as any).session.scene));
    await page.keyboard.press('r'); await page.keyboard.press('Delete'); await page.keyboard.press('Control+z');
    expect(await page.evaluate(() => JSON.stringify((window as any).session.scene))).toBe(before);
    await dialog.getByTestId('diagnostic-text-overflow-multiline').click();
    expect(await dialog.count()).toBe(0);
    expect(await page.getByLabel('图层名称').inputValue()).toBe('四行标题');
    expect(await page.getByRole('button', { name: '第 2 页 需要检查的一页', exact: true }).getAttribute('aria-pressed')).toBe('true');
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '设计画布工作区');
    await open.click(); await page.getByRole('button', { name: '关闭设计检查' }).press('Escape');
    expect(await open.evaluate(node => document.activeElement === node)).toBe(true);
  });

  it('keeps composition intact and refreshes diagnostics after edits', async () => {
    await page.evaluate(async scene => (window as any).openEditor(scene), fixture());
    const open = page.getByRole('button', { name: '设计检查', exact: true }); await open.click();
    await page.getByTestId('diagnostic-text-overflow-multiline').click();
    const input = page.getByLabel('文字内容'); await input.focus();
    await input.dispatchEvent('compositionstart');
    expect(await open.isDisabled()).toBe(true);
    await input.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
    expect(await input.inputValue()).toBe('第一行\n第二行\n第三行\n第四行');
    await input.dispatchEvent('compositionend'); await input.fill('一行'); await page.getByRole('button', { name: '完成编辑', exact: true }).click();
    await open.click();
    const dialog = page.getByRole('dialog', { name: '设计检查', exact: true }); await dialog.getByTestId('diagnostic-missing-glyph-glyph').waitFor();
    expect(await dialog.getByTestId('diagnostic-text-overflow-multiline').count()).toBe(0);
    await page.evaluate(() => (window as any).session.apply([{ type: 'updateText', elementId: 'glyph', text: '中文' }]));
    await page.waitForFunction(() => !document.querySelector('[data-testid="diagnostic-missing-glyph-glyph"]') && !!document.querySelector('[data-testid="diagnostic-outside-page-outside"]'));
  });

  it('keeps the check entry and scrolling dialog usable at 390px', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(async scene => (window as any).openEditor(scene), fixture());
    await page.getByRole('button', { name: '设计检查', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '设计检查', exact: true }); await dialog.getByTestId('diagnostic-text-overflow-multiline').waitFor();
    const bounds = await dialog.boundingBox(); expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390); expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844);
    await dialog.getByTestId('diagnostic-outside-page-outside').click();
    expect(await page.getByLabel('图层名称').inputValue()).toBe('画板外矩形');
    expect(await page.getByLabel('图层名称').isVisible()).toBe(true);
  });
});
