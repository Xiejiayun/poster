import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { create as createFont } from 'fontkit';
import { chromium, type Browser, type Page } from 'playwright';
import { BUILTIN_FONTS, elementBase, exportNativePoster, importNativePoster, initialPosterScene, type PosterDraftSceneV4, type TextElementV4 } from '../../packages/doctype-poster/src/index.js';
import { BUILTIN_FONT_ASSETS } from '../../packages/view-poster/src/font-assets.js';
import runtimeManifest from '../../packages/doctype-poster/assets/text-runtime/manifest.json' with { type: 'json' };

/** Real Editor, resource loader, fixed text engine and local session in Chromium.
 * Only the Host persistence boundary and unrelated catalog cover art are fixtures. */
describe('v4 editor transactions in a browser', () => {
  let browser: Browser | undefined, server: Server | undefined, page: Page, origin: string;
  const failures: string[] = [], root = resolve(import.meta.dirname, '../..');
  beforeAll(async () => {
    const built = await build({ absWorkingDir: root, stdin: { contents: `
      import React from 'react'; import {createRoot} from 'react-dom/client'; import Konva from 'konva';
      import {applyOperations,BUILTIN_FONTS_V4,effectivePageSize,elementBase,initialPosterScene,migratePosterElementToV4} from '@unidocs/doctype-poster';
      import {PosterSession} from './packages/view-poster/src/session.ts';
      import {Editor} from './packages/view-poster/src/editor.tsx';
      import {validateFontSources} from './packages/view-poster/src/v4-text-resources.ts';
      import {acquirePageResources,exportRaster,renderScene} from './packages/view-poster/src/render.ts';
      import {createLibraryComponent} from './packages/view-poster/src/component-library.ts';
      import {exportSvg} from './packages/view-poster/src/vector-export.ts';
      import {commandsData} from './packages/view-poster/src/render-v4.ts';
      import './packages/view-poster/src/styles.css'; import './packages/view-poster/src/studio.css';
      let draft=null; const downloads=[],unsupported=async()=>{throw new Error('Unsupported mock Host call')};
      const host={saveDraft:async value=>(draft={...value,bytes:value.bytes.slice(0),updatedAt:new Date().toISOString()}),loadDraft:async()=>draft,listDrafts:async()=>[],readBlob:unsupported,storeBlob:unsupported,commitVersion:unsupported,download:async value=>{downloads.push({...value,bytes:Array.from(new Uint8Array(value.bytes))})}};
      const text=(name,y)=>migratePosterElementToV4({...elementBase(name,400,80,40,y),type:'text',text:'office text',fontId:'noto-regular',fontSize:24,fill:'#112233',lineHeight:1.2,letterSpacing:0,align:'left',verticalAlign:'top'});
      const scene=applyOperations({...initialPosterScene(4),fonts:{...BUILTIN_FONTS_V4}},[
        {type:'resizePages',pageIds:['page-1'],width:600,height:500,fit:'none'},
        {type:'addElement',pageId:'page-1',elementId:'text',element:text('Title',40)},
        {type:'addElement',pageId:'page-1',elementId:'other',element:text('Other',160)},
        {type:'addElement',pageId:'page-1',elementId:'path',element:{...elementBase('Curve',200,100,80,300),type:'path',blendMode:'normal',geometry:{kind:'bezier',subpaths:[{closed:false,nodes:[{anchor:[0,50],out:[40,0],mode:'corner'},{anchor:[200,50],in:[150,100],mode:'corner'}]}]},fill:'transparent',stroke:'#223344',strokeWidth:4,fillRule:'nonzero',lineCap:'round',lineJoin:'round',miterLimit:4}}
      ]);
      const session=new PosterSession({host,scene,baseVersionIdx:0,validateFontSources,sourceIdentity:{documentId:'document-A',documentType:'poster-v4'}});window.m4Editor={session,downloads,initial:structuredClone(scene),api:{acquirePageResources,exportRaster,exportSvg,commandsData,Konva,renderScene,effectivePageSize,createLibraryComponent}};
      const container=document.createElement('div');document.body.append(container);const root=createRoot(container);const draw=()=>root.render(<Editor session={window.m4Editor.session} host={host} title="V4 transaction test" onComment={unsupported}/>);draw();
      window.m4Editor.replaceSession=()=>{session.dispose();window.m4Editor.session=new PosterSession({host,scene:structuredClone(window.m4Editor.initial),baseVersionIdx:0,validateFontSources,sourceIdentity:{documentId:'document-B',documentType:'poster-v4'}});draw()};
      window.m4Editor.useVersion=version=>{window.m4Editor.session.dispose();window.m4Editor.session=new PosterSession({host,scene:initialPosterScene(version),baseVersionIdx:0,validateFontSources,sourceIdentity:{documentId:'component-'+version,documentType:'poster-v'+version}});draw()};
    `, resolveDir: root, sourcefile: 'm4-editor-browser.tsx', loader: 'tsx' }, bundle: true, write: false, outfile: 'test.js', platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    const modules = new Map<string, Uint8Array | string>(built.outputFiles.map(file => [`/${basename(file.path)}`, file.contents]));
    for (const asset of Object.values(BUILTIN_FONT_ASSETS)) {
      if (modules.has(`/${asset.module}`)) continue;
      const bytes = await readFile(resolve(root, 'packages/view-poster/assets/fonts', asset.file)), font = createFont(bytes);
      if (!('characterSet' in font)) throw new Error('Expected single font');
      modules.set(`/${asset.module}`, `export const base64=${JSON.stringify(bytes.toString('base64'))};export const characters=${JSON.stringify(font.characterSet)};`);
    }
    const wasm = Object.fromEntries(await Promise.all(runtimeManifest.modules.map(async record => [record.id, (await readFile(resolve(root, 'packages/doctype-poster/assets/text-runtime', record.file))).toString('base64')])));
    modules.set('/text-runtime.mjs', `export const modules=${JSON.stringify(wasm)};`);
    server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (path === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><link rel="stylesheet" href="/test.css"><script type="module" src="/test.js"></script>'); return; }
      if (path.startsWith('/cover-')) { response.setHeader('Content-Type', 'text/javascript'); response.end('const c=document.createElement("canvas");c.width=280;c.height=280;export default {width:280,height:280,dataUrl:c.toDataURL("image/webp")};'); return; }
      const content = modules.get(path); if (!content) { response.statusCode = 404; response.end(); return; }
      response.setHeader('Content-Type', path.endsWith('.css') ? 'text/css' : 'text/javascript'); response.end(content);
    });
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done)); origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 60000);
  beforeEach(async () => {
    failures.length = 0; page = await browser!.newPage({ viewport: { width: 1800, height: 1100 } }); page.on('pageerror', error => failures.push(error.message));
    await page.goto(origin); await page.getByTestId('poster-editor').waitFor(); await page.locator('.canvas-loading').waitFor({ state: 'hidden' });
    expect(await page.locator('.canvas-error').count()).toBe(0); await page.getByRole('button', { name: '图层', exact: true }).click();
  }, 30000);
  afterEach(async () => { await page.evaluate(() => (window as any).m4Editor?.session.dispose()); await page.close(); expect(failures).toEqual([]); });
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server!.close(() => done())); });
  const snapshot = () => page.evaluate(() => (window as any).m4Editor.session.scene as PosterDraftSceneV4);
  const rich = () => page.getByRole('dialog', { name: '富文本编辑', exact: true });
  async function editText() { await page.getByTestId('layer-text').click(); await page.getByRole('button', { name: '编辑富文本与弧文…', exact: true }).click(); await rich().waitFor(); }
  async function legacyFile() {
    const scene = initialPosterScene(3); scene.fonts = { 'noto-regular': BUILTIN_FONTS['noto-regular'] };
    scene.elements.legacy = { ...elementBase('Legacy title', 400, 100, 40, 40), type: 'text', text: 'Migration text', fontId: 'noto-regular', fontSize: 24, fill: '#112233', letterSpacing: 0, lineHeight: 1.2, align: 'left', verticalAlign: 'top' }; scene.pages['page-1'].childIds = ['legacy'];
    return Buffer.from(await exportNativePoster(scene, {}));
  }

  it.each([
    { kind: 'text', tab: '文字', id: 'editorial-masthead' },
    { kind: 'badge', tab: '标签', id: 'badge-date-card' },
  ] as const)('renders $kind component cards with the current document layout before and after a version change', async ({ kind, tab, id }) => {
    await page.getByRole('button', { name: tab, exact: true }).click();
    const observed: string[] = [];
    for (const version of [4, 3, 4] as const) {
      await page.evaluate(value => (window as any).m4Editor.useVersion(value), version);
      const expected = await page.evaluate(async ({ kind, id, version }) => {
        const api = (window as any).m4Editor.api, scene = api.createLibraryComponent(kind, id, version), pageId = scene.pageOrder[0];
        const size = api.effectivePageSize(scene, pageId), width = Math.min(260, 132 * size.width / size.height), height = size.height * width / size.width;
        const lease = await api.acquirePageResources(scene, {}, pageId), stage = new api.Konva.Stage({ container: document.createElement('div'), width, height, scale: { x: width / size.width, y: width / size.width }, listening: false });
        let canvas: HTMLCanvasElement | undefined;
        try { api.renderScene(stage, scene, lease, pageId); canvas = stage.toCanvas({ pixelRatio: 2 }); return canvas!.toDataURL('image/webp', .82); }
        finally { if (canvas) { canvas.width = 0; canvas.height = 0; } stage.destroy(); lease.release(); }
      }, { kind, id, version });
      const card = page.getByTestId(`component-${id}`), image = card.locator('img.page-preview');
      await card.scrollIntoViewIfNeeded();
      await expect.poll(() => image.getAttribute('src'), { timeout: 15000 }).toBe(expected); observed.push(expected);
      await card.click();
      await page.waitForFunction(() => Object.keys((window as any).m4Editor.session.scene.elements).length > 0);
      const inserted = await page.evaluate(() => (window as any).m4Editor.session.scene);
      expect(inserted.schemaVersion).toBe(version);
      const texts = Object.values(inserted.elements).filter((element: any) => element.type === 'text');
      expect(texts.length).toBeGreaterThan(0);
      expect(texts.every(element => 'defaultStyle' in (element as object))).toBe(version === 4);
      await page.getByRole('button', { name: '撤销', exact: true }).click();
    }
    expect(observed[0]).not.toBe(observed[1]); expect(observed[2]).toBe(observed[0]);
  }, 60000);

  it('retains the native selection while typing multiple numeric digits and publishes one Undo', async () => {
    const before = await snapshot(); await editText(); const input = rich().getByLabel('富文本内容', { exact: true });
    await input.focus(); await input.press('Home'); for (let i = 0; i < 4; i++) await input.press('ArrowRight'); for (let i = 0; i < 3; i++) await input.press('Shift+ArrowLeft');
    expect(await input.evaluate(node => { const text = node as HTMLTextAreaElement; return [text.selectionStart, text.selectionEnd, text.selectionDirection]; })).toEqual([1, 4, 'backward']);
    const size = rich().getByLabel('富文本字号', { exact: true }); await size.fill('4'); await size.press('2');
    expect(await size.inputValue()).toBe('42'); expect(await size.evaluate(node => node === document.activeElement)).toBe(true);
    await rich().getByLabel('富文本下划线', { exact: true }).check(); expect(await snapshot()).toEqual(before);
    await rich().getByRole('button', { name: '完成编辑', exact: true }).click();
    const updated = (await snapshot()).elements.text as TextElementV4;
    expect(updated.runs.map(run => [run.start, run.end, run.style.fontSize, run.style.underline])).toEqual([[0, 1, 24, false], [1, 4, 42, true], [4, 11, 24, false]]);
    await page.getByRole('button', { name: '撤销', exact: true }).click(); expect(await snapshot()).toEqual(before); expect(await page.getByRole('button', { name: '撤销', exact: true }).isDisabled()).toBe(true);
  });
  it('keeps composition local, blocks finish and Escape mid-composition, then commits the final Chinese string', async () => {
    const before = await snapshot(); await editText(); const input = rich().getByLabel('富文本内容', { exact: true });
    await input.dispatchEvent('compositionstart', { data: '中' }); await input.fill('office 中文');
    expect(await rich().getByRole('button', { name: '完成编辑', exact: true }).isDisabled()).toBe(true); expect(await snapshot()).toEqual(before);
    await input.press('Escape'); expect(await rich().count()).toBe(1);
    await input.dispatchEvent('compositionend', { data: '中文' }); await rich().getByRole('button', { name: '完成编辑', exact: true }).click();
    expect(((await snapshot()).elements.text as TextElementV4).text).toBe('office 中文');
    await page.getByRole('button', { name: '撤销', exact: true }).click(); expect(await snapshot()).toEqual(before);
  });
  it('cancels the full rich edit without publishing scene/history and returns focus to its opener', async () => {
    const before = await snapshot(); await editText(); await rich().getByLabel('富文本内容', { exact: true }).fill('Cancelled content');
    await rich().getByRole('button', { name: '取消', exact: true }).click(); expect(await snapshot()).toEqual(before);
    expect(await page.getByRole('button', { name: '撤销', exact: true }).isDisabled()).toBe(true);
    expect(await page.getByRole('button', { name: '编辑富文本与弧文…', exact: true }).evaluate(node => node === document.activeElement)).toBe(true);
  });
  it.each(['text', 'path'] as const)('preserves and backs up the local %s edit while rejecting a same-content replacement session', async kind => {
    const before = await snapshot();
    if (kind === 'text') { await editText(); await rich().getByLabel('富文本内容', { exact: true }).fill('EDIT INTENDED FOR DOCUMENT A'); }
    else { await page.getByTestId('layer-path').click(); await page.getByRole('button', { name: '编辑路径节点…', exact: true }).click(); await page.getByLabel('路径锚点X', { exact: true }).fill('70'); }
    expect(await page.evaluate(() => (window as any).m4Editor.session.pendingInput)).toBe(true);
    await page.evaluate(() => (window as any).m4Editor.replaceSession());
    const dialog = page.getByRole('dialog', { name: kind === 'text' ? '富文本编辑' : '贝塞尔路径编辑', exact: true });
    await dialog.getByRole('alert').filter({ hasText: '编辑目标已变化' }).waitFor(); await page.locator('.canvas-loading').waitFor({ state: 'hidden' });
    expect(await dialog.getByRole('button', { name: kind === 'text' ? '完成编辑' : '完成路径编辑', exact: true }).isDisabled()).toBe(true);
    expect(await dialog.getByLabel(kind === 'text' ? '富文本内容' : '路径锚点X', { exact: true }).inputValue()).toBe(kind === 'text' ? 'EDIT INTENDED FOR DOCUMENT A' : '70');
    expect(await snapshot()).toEqual(before);
    expect(await page.evaluate(() => { const session = (window as any).m4Editor.session; return { document: session.sourceIdentity.documentId, pending: session.pendingInput, dirty: session.dirty, undo: session.canUndo, redo: session.canRedo }; })).toEqual({ document: 'document-B', pending: false, dirty: false, undo: false, redo: false });
    await dialog.getByRole('button', { name: '备份未完成编辑', exact: true }).click(); await dialog.getByRole('status').filter({ hasText: '备份已下载' }).waitFor();
    const backup = await page.evaluate(() => (window as any).m4Editor.downloads.at(-1)), restored = await importNativePoster(Uint8Array.from(backup.bytes));
    expect(backup.filename).toBe('未完成编辑备份.poster'); expect(restored.scene.schemaVersion).toBe(4);
    if (kind === 'text') expect((restored.scene.elements.text as TextElementV4).text).toBe('EDIT INTENDED FOR DOCUMENT A');
    else { const path = restored.scene.elements.path; expect(path.type).toBe('path'); if (path.type === 'path' && 'geometry' in path && path.geometry.kind === 'bezier') expect(path.geometry.subpaths[0].nodes[0].anchor[0]).toBe(70); else throw new Error('Missing editable Bezier backup'); }
    expect(await snapshot()).toEqual(before); await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: '图层', exact: true }).click();
    if (kind === 'text') { await editText(); expect(await rich().getByLabel('富文本内容', { exact: true }).inputValue()).toBe('office text'); }
    else { await page.getByTestId('layer-path').click(); await page.getByRole('button', { name: '编辑路径节点…', exact: true }).click(); expect(await page.getByLabel('路径锚点X', { exact: true }).inputValue()).toBe('0'); }
    await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
  });
  it('retains unfinished IME during an incoming version and exports the completed conflict draft', async () => {
    const before = await snapshot(), pendingText = '尚未完成的中文草稿'; await editText(); const input = rich().getByLabel('富文本内容', { exact: true });
    await input.dispatchEvent('compositionstart'); await input.fill(pendingText);
    const accepted = await page.evaluate(async () => {
      const state = (window as any).m4Editor, remote = structuredClone(state.initial), title = remote.elements.text;
      title.text = 'Remote version'; title.runs = [{ start: 0, end: title.text.length, style: { ...title.defaultStyle } }];
      return state.session.acceptSnapshot(remote, { readOnly: false, viewVersion: { versionIdx: 1 } });
    });
    expect(accepted).toBe(false); expect(await input.inputValue()).toBe(pendingText); expect(await snapshot()).toEqual(before);
    expect(await rich().getByRole('button', { name: '完成编辑', exact: true }).isDisabled()).toBe(true);
    expect(await page.evaluate(() => { const session = (window as any).m4Editor.session; return { base: session.baseVersionIdx, dirty: session.dirty, pendingInput: session.pendingInput, conflict: session.conflict }; })).toEqual({ base: 0, dirty: false, pendingInput: true, conflict: true });
    await input.dispatchEvent('compositionend', { data: pendingText }); await rich().getByRole('button', { name: '完成编辑', exact: true }).click();
    expect(((await snapshot()).elements.text as TextElementV4).text).toBe(pendingText);
    const result = await page.evaluate(async () => { const session = (window as any).m4Editor.session; return { base: session.baseVersionIdx, dirty: session.dirty, pendingInput: session.pendingInput, conflict: session.conflict, bytes: Array.from(await session.exportNative()) as number[] }; });
    expect({ ...result, bytes: undefined }).toEqual({ base: 0, dirty: true, pendingInput: false, conflict: true, bytes: undefined });
    const restored = await importNativePoster(Uint8Array.from(result.bytes)); expect((restored.scene.elements.text as TextElementV4).text).toBe(pendingText); expect(restored.scene).toEqual(await snapshot());
  });
  it('composites overlapping rich glyphs and decorations once for text opacity, blend and shadow', async () => {
    const results = await page.evaluate(async () => {
      const { initial, api } = (window as any).m4Editor, results = [];
      for (const kind of ['decoration-opacity', 'rich-opacity', 'rich-blend', 'rich-shadow', 'rich-background']) {
        const scene = structuredClone(initial); scene.pages['page-1'].size = { width: 300, height: 180 }; scene.pages['page-1'].background = '#b0d0e0'; scene.pages['page-1'].childIds = ['text'];
        const element = scene.elements.text, decoration = kind === 'decoration-opacity';
        element.width = 220; element.height = 140; element.transform = [1, 0, 0, 1, 30, 20]; element.text = decoration ? 'gg' : 'WW';
        element.defaultStyle = { fontId: 'noto-regular', fontSize: 60, fill: '#c04080', letterSpacing: decoration ? 0 : -20, italic: false, underline: false, strikethrough: decoration };
        element.runs = decoration ? [{ start: 0, end: 2, style: { ...element.defaultStyle } }] : [{ start: 0, end: 1, style: { ...element.defaultStyle } }, { start: 1, end: 2, style: { ...element.defaultStyle, fill: '#4080c0' } }];
        element.opacity = kind.endsWith('opacity') || kind === 'rich-background' ? .5 : 1; element.blendMode = kind === 'rich-blend' ? 'multiply' : 'normal';
        if (kind === 'rich-shadow' || kind === 'rich-background') element.shadow = { color: '#000000', blur: 4, offsetX: 4, offsetY: 4 };
        if (kind === 'rich-background') element.background = { color: '#f0c080', padding: 8, cornerRadius: 4 };
        scene.elements = { text: element }; const values: Uint8ClampedArray[] = [];
        for (const [bytes, type] of [[await api.exportRaster(scene, {}, 'png', 1, 'page-1'), 'image/png'], [await api.exportSvg(scene, {}, 'page-1'), 'image/svg+xml']] as const) {
          const url = URL.createObjectURL(new Blob([bytes], { type })), image = new Image();
          try { image.src = url; await image.decode(); const canvas = document.createElement('canvas'); canvas.width = 300; canvas.height = 180; const ctx = canvas.getContext('2d')!; ctx.drawImage(image, 0, 0); values.push(ctx.getImageData(0, 0, 300, 180).data); } finally { URL.revokeObjectURL(url); }
        }
        let total = 0, max = 0; for (let at = 0; at < values[0].length; at++) { const delta = Math.abs(values[0][at] - values[1][at]); total += delta; max = Math.max(max, delta); }
        const [x, y] = decoration ? [36, 65] : kind === 'rich-shadow' ? [73, 53] : [72, 57], at = (y * 300 + x) * 4;
        results.push({ kind, mean: total / values[0].length, max, sample: values.map(value => [...value.slice(at, at + 4)]), background: values.map(value => [...value.slice((130 * 300 + 40) * 4, (130 * 300 + 40) * 4 + 4)]), outside: values.map(value => [...value.slice((171 * 300 + 261) * 4, (171 * 300 + 261) * 4 + 4)]) });
      }
      return results;
    });
    for (const result of results) {
      expect(result.max, JSON.stringify(result)).toBeLessThanOrEqual(8);
      expect(result.mean, JSON.stringify(result)).toBeLessThan(.2);
      result.sample[0].forEach((value, index) => expect(Math.abs(value - result.sample[1][index]), JSON.stringify(result)).toBeLessThanOrEqual(2));
      if (result.kind === 'rich-background') { expect(result.background).toEqual([[208, 200, 176, 255], [208, 200, 176, 255]]); expect(result.outside).toEqual([[176, 208, 224, 255], [176, 208, 224, 255]]); }
    }
  });
  it('drags a Bezier anchor locally, traps focus and publishes one path edit', async () => {
    const before = await snapshot(); await page.getByTestId('layer-path').click(); await page.getByRole('button', { name: '编辑路径节点…', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '贝塞尔路径编辑', exact: true }), anchor = dialog.locator('svg > g > circle').first();
    const box = await anchor.boundingBox(); expect(box).toBeTruthy(); await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2); await page.mouse.down(); await page.mouse.move(box!.x + box!.width / 2 + 25, box!.y + box!.height / 2 + 15); await page.mouse.up();
    expect(await snapshot()).toEqual(before); expect(Number(await dialog.getByLabel('路径锚点X', { exact: true }).inputValue())).toBeGreaterThan(0);
    const finish = dialog.getByRole('button', { name: '完成路径编辑', exact: true }); await finish.focus(); await finish.press('Tab'); expect(await dialog.getByRole('button', { name: '取消路径编辑', exact: true }).evaluate(node => node === document.activeElement)).toBe(true);
    await finish.click(); expect((await snapshot()).elements.path).not.toEqual(before.elements.path);
    await page.getByRole('button', { name: '撤销', exact: true }).click(); expect(await snapshot()).toEqual(before);
  });
  it('admits actual uploaded font bytes and applies them to the captured text even after selection changes', async () => {
    const before = await snapshot(); await page.getByTestId('layer-text').click();
    await page.getByLabel('上传本地字体', { exact: true }).setInputFiles(resolve(root, 'packages/view-poster/assets/fonts/DMSans-Regular.ttf'));
    const add = page.getByRole('button', { name: '加入文档并应用到「Title」整框', exact: true }); await add.waitFor();
    await page.getByTestId('layer-other').click(); await add.click();
    await page.waitForFunction(() => Object.keys((window as any).m4Editor.session.scene.fontSources).length === 1);
    const after = await snapshot(), fontId = (after.elements.text as TextElementV4).defaultStyle.fontId;
    expect(after.fonts[fontId].kind).toBe('user'); expect(after.elements.other).toEqual(before.elements.other);
    await page.getByRole('button', { name: '撤销', exact: true }).click(); expect(await snapshot()).toEqual(before);
  }, 30000);
  it('requires an explicit before/after migration review and cancellation preserves the current document', async () => {
    const before = await snapshot(), file = { name: 'legacy.poster', mimeType: 'application/octet-stream', buffer: await legacyFile() };
    await page.getByTestId('native-upload').setInputFiles(file);
    const migration = page.getByRole('dialog', { name: '文字排版迁移预览', exact: true }); await migration.waitFor();
    expect(await migration.getByRole('button', { name: '确认应用迁移', exact: true }).isDisabled()).toBe(true); expect(await snapshot()).toEqual(before);
    await migration.getByRole('button', { name: '取消', exact: true }).click(); expect(await snapshot()).toEqual(before);
    await page.getByTestId('native-upload').setInputFiles(file); await migration.waitFor(); await migration.getByLabel('已检查迁移前后排版', { exact: true }).check();
    await migration.getByRole('button', { name: '确认应用迁移', exact: true }).click(); await migration.waitFor({ state: 'hidden' });
    const after = await snapshot(); expect(after.schemaVersion).toBe(4); expect((after.elements.legacy as TextElementV4).text).toBe('Migration text');
    await page.getByRole('button', { name: '撤销', exact: true }).click(); expect(await snapshot()).toEqual(before);
  }, 30000);
  it('rejects native input read against a stale basis without overwriting an intervening edit', async () => {
    await page.evaluate(() => { const state = (window as any).m4Editor, original = File.prototype.arrayBuffer; const gate = new Promise<void>(done => { state.releaseFile = done; }); File.prototype.arrayBuffer = async function () { if (this.name === 'slow.poster') { state.reading = true; await gate; } return original.call(this); }; });
    await page.getByTestId('native-upload').setInputFiles({ name: 'slow.poster', mimeType: 'application/octet-stream', buffer: await legacyFile() });
    await page.waitForFunction(() => (window as any).m4Editor.reading);
    await page.evaluate(() => { const state = (window as any).m4Editor; state.session.apply([{ type: 'updateStyle', elementId: 'text', patch: { name: 'Intervening edit' } }]); state.releaseFile(); });
    await page.getByRole('status').filter({ hasText: '文件读取期间文档已改变' }).waitFor();
    expect((await snapshot()).elements.text.name).toBe('Intervening edit'); expect(await page.getByRole('dialog', { name: '文字排版迁移预览', exact: true }).count()).toBe(0);
  });
  it('rejects a recovery file read against a changed Host connection without creating history or migration state', async () => {
    const before = await snapshot(), recovery = await page.evaluate(async () => Array.from(await (window as any).m4Editor.session.exportRecovery()) as number[]);
    await page.evaluate(() => { const state = (window as any).m4Editor, original = File.prototype.arrayBuffer; const gate = new Promise<void>(done => { state.releaseFile = done; }); File.prototype.arrayBuffer = async function () { if (this.name === 'slow.poster-recovery') { state.reading = true; await gate; } return original.call(this); }; });
    await page.getByTestId('capacity-panel').locator('summary').click();
    await page.getByTestId('recovery-upload').setInputFiles({ name: 'slow.poster-recovery', mimeType: 'application/vnd.unidocs.poster-recovery+zip', buffer: Buffer.from(recovery) });
    await page.waitForFunction(() => (window as any).m4Editor.reading);
    await page.evaluate(() => { const state = (window as any).m4Editor; state.session.host = { ...state.session.host }; state.releaseFile(); });
    await page.getByRole('alert').filter({ hasText: '恢复包读取期间文档已改变' }).waitFor();
    expect(await snapshot()).toEqual(before);
    expect(await page.getByRole('dialog', { name: '文字排版迁移预览', exact: true }).count()).toBe(0);
    expect(await page.evaluate(() => { const session = (window as any).m4Editor.session; return { dirty: session.dirty, canUndo: session.canUndo, canRedo: session.canRedo, recoveryImportBlockedReason: session.recoveryImportBlockedReason }; })).toEqual({ dirty: false, canUndo: false, canRedo: false, recoveryImportBlockedReason: null });
  });
  it('uses the same outline geometry for multi-style and arc text in Canvas and standalone SVG', async () => {
    const result = await page.evaluate(async () => {
      const { initial, api } = (window as any).m4Editor, scene = structuredClone(initial), title = scene.elements.text, arc = scene.elements.other;
      title.text = 'Office 中文'; title.defaultStyle = { ...title.defaultStyle, fontId: 'dm-regular', fontSize: 36, fill: { kind: 'linear', from: [0, 0], to: [1, 0], stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] } };
      title.runs = [{ start: 0, end: 6, style: { ...title.defaultStyle, italic: true, underline: true } }, { start: 6, end: title.text.length, style: { ...title.defaultStyle, fontId: 'noto-bold', strikethrough: true } }]; title.outline = { color: '#223344', width: 1 };
      arc.text = 'Arc Office'; arc.width = 400; arc.height = 360; arc.transform = [1, 0, 0, 1, 80, 120]; arc.defaultStyle = { ...arc.defaultStyle, fontSize: 28 }; arc.runs = [{ start: 0, end: arc.text.length, style: { ...arc.defaultStyle, underline: true } }]; arc.flow = { kind: 'arc', center: [200, 180], radius: 150, startAngle: -Math.PI, sweepAngle: Math.PI };
      scene.pages['page-1'].childIds = ['text', 'other']; delete scene.elements.path;
      const lease = await api.acquirePageResources(scene, {}, 'page-1'), svg = await api.exportSvg(scene, {}, 'page-1'), png = await api.exportRaster(scene, {}, 'png', 1, 'page-1');
      try {
        const doc = new DOMParser().parseFromString(new TextDecoder().decode(svg), 'image/svg+xml');
        const matching = ['text', 'other'].every(id => { const expected = lease.textLayouts.get(id).paths.map((path: any) => api.commandsData(path.commands)); const actual = [...(doc.getElementById(id)?.querySelectorAll('path') ?? [])].map(path => path.getAttribute('d')); return JSON.stringify(expected) === JSON.stringify(actual); });
        const images = [];
        for (const [bytes, type] of [[png, 'image/png'], [svg, 'image/svg+xml']]) {
          const url = URL.createObjectURL(new Blob([bytes], { type })), image = new Image();
          try { image.src = url; await image.decode(); const canvas = document.createElement('canvas'); canvas.width = 600; canvas.height = 500; const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); images.push(context.getImageData(0, 0, 600, 500).data); }
          finally { URL.revokeObjectURL(url); }
        }
        let total = 0, painted = 0; for (let i = 0; i < images[0].length; i++) { total += Math.abs(images[0][i] - images[1][i]); if (i % 4 === 0 && images[0][i] < 220) painted++; }
        return { matching, meanDelta: total / images[0].length, painted, textNodes: doc.querySelectorAll('text').length, faces: doc.querySelectorAll('style').length, loadedDeviceFonts: document.fonts.size };
      } finally { lease.release(); }
    });
    expect(result.matching).toBe(true); expect(result.painted).toBeGreaterThan(100); expect(result.meanDelta).toBeLessThan(1); expect(result.textNodes).toBe(0); expect(result.faces).toBe(0); expect(result.loadedDeviceFonts).toBe(0);
  }, 30000);
});
