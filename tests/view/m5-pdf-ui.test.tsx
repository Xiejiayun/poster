import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { basename, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import type { PdfPrintSettings } from '../../packages/view-poster/src/print-settings.js';

declare global { interface Window { pdfUiTest: { settings: PdfPrintSettings; downloads: number; cancellations: number; notice: string; settle(): void } } }

/** Real React UI in Chromium. The explicit task fixture exercises focus and
 * confirmation only; it is not rendering, download, or Host integration evidence. */
describe('M5 PDF preflight and settings UI', () => {
  let server: Server, browser: Browser, page: Page, origin: string;
  const failures: string[] = [];
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    const built = await build({ absWorkingDir: root, stdin: { contents: `
      import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
      import {applyOperations,initialPosterScene} from '@unidocs/doctype-poster';
      import {PdfExportDialog} from './packages/view-poster/src/pdf-export-dialog.tsx';
      import {PdfPrintSettingsFields} from './packages/view-poster/src/pdf-print-settings-fields.tsx';
      import {normalizePdfSettings,pagePrintGeometry} from './packages/view-poster/src/print-settings.ts';
      import './packages/view-poster/src/styles.css'; import './packages/view-poster/src/studio.css'; import './packages/view-poster/src/pdf-export.css';
      const fixture=window.pdfUiTest={settings:normalizePdfSettings(),downloads:0,cancellations:0,notice:'',settle:()=>{}};
      const scene=applyOperations(initialPosterScene(4),[{type:'addPage',pageId:'page-2',name:'第二页'}]);
      const batches=[0,1].map(index=>({index,filename:'part-'+index+'.pdf',contentType:'application/pdf',pageIds:[scene.pageOrder[index]],byteLength:4096,sha256:'test'}));
      let state={phase:'ready',cancelling:false,settings:normalizePdfSettings({preset:'print-ready'}),sourceLabel:'当前草稿',pageLabels:{'page-1':'1 · 海报','page-2':'2 · 第二页'},
        plan:{batches,pages:scene.pageOrder.map(pageId=>({pageId,report:{pageId,geometry:pagePrintGeometry(scene,pageId,normalizePdfSettings({preset:'print-ready'})),issues:[{severity:'warning',code:'low-source-dpi',message:'照片有效分辨率只有 84 DPI，请确认。',pageId,elementIds:['photo']}],sourceDpi:[{elementId:'photo',minimumDpi:84}],replacements:[],rasterAreaFraction:.125,textMode:'outlined'}}))}};
      const listeners=new Set(); const publish=patch=>{state={...state,...patch};for(const listener of listeners)listener()};
      const task={get state(){return state},subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener)},
        async download(){fixture.downloads++;publish({phase:'downloading',download:{phase:'downloading',completed:0,total:2,batchIndex:0}});await new Promise(resolve=>{fixture.settle=()=>{publish({phase:'finished',plan:undefined,outcome:{status:state.cancelling?'cancelled':'completed',completed:state.cancelling?1:2,total:2}});resolve()}})},
        cancel(){if(state.phase==='finished'||state.cancelling)return;fixture.cancellations++;if(state.phase==='downloading')publish({cancelling:true});else publish({phase:'finished',plan:undefined,outcome:{status:'cancelled',completed:0,total:2}})}
      };
      function App(){const[open,setOpen]=useState(false),[settings,setSettings]=useState(fixture.settings);
        return <><button onClick={()=>setOpen(true)}>打开导出</button><button>背景按钮</button>{new URLSearchParams(location.search).has('settings')?<div className="export-dialog"><PdfPrintSettingsFields scene={scene} pageIds={scene.pageOrder} value={settings} onChange={next=>{fixture.settings=next;setSettings(next)}}/></div>:open&&<PdfExportDialog task={task} onClose={()=>setOpen(false)} onFinish={message=>fixture.notice=message}/>}</>}
      createRoot(document.getElementById('root')).render(<App/>);
    `, resolveDir: root, sourcefile: 'm5-pdf-ui-harness.tsx', loader: 'tsx' }, bundle: true, write: false, outfile: 'test.js', platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    const modules = new Map(built.outputFiles.map(file => [`/${basename(file.path)}`, file.contents]));
    server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (path === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/test.css"><div id="root"></div><script type="module" src="/test.js"></script>'); return; }
      const content = modules.get(path); if (!content) { response.statusCode = 404; response.end(); return; }
      response.setHeader('Content-Type', path.endsWith('.css') ? 'text/css' : 'text/javascript'); response.end(content);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done)); origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 30000);
  beforeEach(async () => { failures.length = 0; page = await browser.newPage({ viewport: { width: 1100, height: 900 } }); page.on('pageerror', error => failures.push(error.message)); await page.goto(origin); });
  afterEach(async () => { await page.close(); expect(failures).toEqual([]); });
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server.close(() => done())); });

  it('displays frozen physical preflight and never starts a download without confirmation', async () => {
    await page.getByRole('button', { name: '打开导出' }).click(); const dialog = page.getByRole('dialog', { name: 'PDF 导出预检' });
    expect(await dialog.textContent()).toContain('当前草稿'); expect(await dialog.textContent()).toContain('300 DPI');
    expect(await dialog.textContent()).toContain('局部栅格覆盖 12.5%'); expect(await dialog.textContent()).toContain('84.0 DPI');
    expect(await dialog.textContent()).toContain('part-1.pdf'); expect(await page.evaluate(() => window.pdfUiTest.downloads)).toBe(0);
    await page.keyboard.press('Escape'); expect(await dialog.textContent()).toContain('已完成 0/2');
    await page.getByRole('button', { name: '关闭', exact: true }).click();
    expect(await page.getByRole('button', { name: '打开导出' }).evaluate(node => node === document.activeElement)).toBe(true);
  });
  it('keeps focus inside the modal after the confirmation button disappears and after cancellation', async () => {
    await page.getByRole('button', { name: '打开导出' }).click(); const dialog = page.getByRole('dialog', { name: 'PDF 导出预检' });
    await page.getByRole('button', { name: '确认并下载全部 2 个 PDF' }).click();
    expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
    for (let index = 0; index < 5; index++) { await page.keyboard.press('Tab'); expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true); }
    await page.keyboard.press('Escape'); expect(await dialog.textContent()).toContain('正在取消');
    await page.keyboard.press('Tab'); expect(await dialog.evaluate(node => node === document.activeElement)).toBe(true);
    await page.evaluate(() => window.pdfUiTest.settle()); await page.getByRole('button', { name: '关闭', exact: true }).waitFor();
    expect(await dialog.textContent()).toContain('已完成 1/2'); expect(await page.evaluate(() => window.pdfUiTest.downloads)).toBe(1);
    expect(await page.evaluate(() => window.pdfUiTest.notice)).toContain('PDF 导出已取消');
  });
  it('applies real print presets, individual physical widths, and custom settings', async () => {
    await page.goto(`${origin}/?settings`); await page.getByLabel('PDF 输出预设', { exact: true }).selectOption('print-ready');
    expect(await page.evaluate(() => window.pdfUiTest.settings)).toMatchObject({ preset: 'print-ready', rasterDpi: 300, bleedMm: 3, cropMarks: true });
    await page.getByText('分别设置页面宽度', { exact: true }).click();
    await page.getByLabel('单独设置第 2 页宽度', { exact: true }).check(); await page.getByLabel('第 2 页 PDF 宽度', { exact: true }).fill('210');
    await page.getByLabel('PDF 栅格效果 DPI', { exact: true }).fill('150'); await page.getByLabel('PDF 出血', { exact: true }).fill('5');
    await page.getByLabel('PDF 照片质量', { exact: true }).fill('70'); await page.getByLabel('PDF 输出预设', { exact: true }).selectOption('custom');
    expect(await page.evaluate(() => window.pdfUiTest.settings)).toMatchObject({ preset: 'custom', rasterDpi: 150, bleedMm: 5, photoQuality: .7, perPage: { 'page-2': { kind: 'width-mm', widthMm: 210 } } });
    await page.getByLabel('PDF 输出预设', { exact: true }).selectOption('screen');
    expect(await page.evaluate(() => window.pdfUiTest.settings)).toMatchObject({ preset: 'screen', rasterDpi: 96, bleedMm: 0, cropMarks: false, perPage: {}, photoQuality: .7 });
  });
});
