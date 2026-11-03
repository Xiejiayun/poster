import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { create as createFont } from 'fontkit';
import { chromium, type Browser, type Page } from 'playwright';
import { BUILTIN_FONT_ASSETS } from '../../packages/view-poster/src/font-assets.js';
import { readTextRuntime } from '../../scripts/build-text-runtime.js';
import manifest from '../../packages/view-poster/assets/photos/manifest.json' with { type: 'json' };
import { ResizePreviewFixture } from './resize-preview-fixture.js';

declare global { interface Window { resizeTest: any } }

/** Real Editor, Session, Konva, fonts, fixed text WASM and licensed photos. The Host is explicitly in memory. */
describe('resize previews and transactions in Chromium', () => {
  let server: Server, browser: Browser, page: Page, origin: string;
  const fixtures = new Map<object, ResizePreviewFixture>();
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    const built = await build({ absWorkingDir: root, stdin: { contents: `
      import React from 'react'; import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';import Konva from 'konva';
      import * as core from '@unidocs/doctype-poster';
      import {PosterSession} from './packages/view-poster/src/session.ts';
      import {Editor} from './packages/view-poster/src/editor.tsx';
      import {ResizePanel} from './packages/view-poster/src/resize-panel.tsx';
      import {validateFontSources} from './packages/view-poster/src/v4-text-resources.ts';
      import * as preview from './packages/view-poster/src/resize-preview.ts';
      import * as plan from './packages/view-poster/src/resize-plan.ts';
      import * as photos from './packages/view-poster/src/photo-library.ts';
      import * as resources from './packages/view-poster/src/page-resources.ts';
      import * as previewCache from './packages/view-poster/src/page-preview-cache.ts';
      import * as render from './packages/view-poster/src/render.ts';
      import './packages/view-poster/src/styles.css';import './packages/view-poster/src/studio.css';
      const state=window.resizeTest={core,PosterSession,validateFontSources,preview,plan,photos,resources,render,previewCache,commits:0};
      let draft=null;const unsupported=async()=>{throw new Error('Unsupported mock Host capability')};
      const host=state.host={readBlob:unsupported,storeBlob:unsupported,download:unsupported,saveDraft:async value=>(draft={...value,bytes:value.bytes.slice(0),updatedAt:new Date().toISOString()}),loadDraft:async()=>draft,listDrafts:async()=>[],commitVersion:async()=>({versionIdx:++state.commits})};
      const shape={...core.elementBase('Rectangle',100,80,80,100),type:'shape',kind:'rect',fill:'#123456',stroke:'transparent',strokeWidth:0,cornerRadius:0};
      const initial=core.applyOperations(core.initialPosterScene(3),[
        {type:'setDefaultPageSize',width:700,height:700},{type:'resizePages',pageIds:['page-1'],width:600,height:800,fit:'none'},
        {type:'addElement',pageId:'page-1',elementId:'shape',element:shape},{type:'addPage',pageId:'second',name:'Landscape',size:{width:900,height:500}}
      ]);
      state.session=new PosterSession({host,scene:initial,baseVersionIdx:0});state.initial=JSON.stringify(initial);
      const container=document.createElement('div');document.body.append(container);const root=createRoot(container);
      state.mount=()=>flushSync(()=>root.render(<Editor session={state.session} host={host} title="尺寸测试" onComment={unsupported}/>));
      state.panelOnly=()=>flushSync(()=>root.render(<ResizePanel session={state.session} pageId={state.session.scene.pageOrder[0]} onClose={()=>root.render(null)} onLocate={finding=>{state.located=finding;}}/>));
      state.appliedPreview=async()=>{
        const scene=state.session.scene,bytes=state.session.bytes,pageId=scene.pageOrder[0],size=core.effectivePageSize(scene,pageId);
        const scale=Math.min(220/size.width,270/size.height),width=size.width*scale,height=size.height*scale;
        const lease=await resources.acquirePageResources(scene,bytes,pageId,{priority:'preview'});
        const stage=new Konva.Stage({container:document.createElement('div'),width,height,scale:{x:scale,y:scale},listening:false});
        let canvas;try{render.renderScene(stage,scene,lease,pageId);canvas=stage.toCanvas({pixelRatio:2});return canvas.toDataURL('image/webp',.82);}
        finally{if(canvas){canvas.width=0;canvas.height=0;}stage.destroy();lease.release();}
      };
      state.unmount=()=>flushSync(()=>root.render(null));state.mount();
    `, sourcefile: 'resize-harness.tsx', resolveDir: root, loader: 'tsx' }, bundle: true, write: false, outfile: 'test.js', platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    const modules = new Map<string, Uint8Array | string>(built.outputFiles.map(file => [`/${basename(file.path)}`, file.contents]));
    for (const asset of Object.values(BUILTIN_FONT_ASSETS)) {
      if (modules.has('/' + asset.module)) continue;
      const bytes = await readFile(resolve(root, 'packages/view-poster/assets/fonts', asset.file)), font = createFont(bytes);
      if (!('characterSet' in font)) throw new Error('Expected single font');
      modules.set('/' + asset.module, `export const base64=${JSON.stringify(bytes.toString('base64'))};export const characters=${JSON.stringify(font.characterSet)};`);
    }
    const runtime = await readTextRuntime(root);
    modules.set('/text-runtime.mjs', `export const modules=${JSON.stringify(Object.fromEntries(runtime.map(record => [record.id, record.bytes.toString('base64')])))};`);
    for (const photo of manifest) modules.set('/' + photo.module, `export const base64=${JSON.stringify((await readFile(resolve(root, 'packages/view-poster/assets/photos', photo.file))).toString('base64'))};`);
    server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (path === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/test.css"><script type="module" src="/test.js"></script>'); return; }
      // Catalog covers are outside this test; the resize preview uses verified actual photo bytes above.
      if (path.startsWith('/cover-')) { response.setHeader('Content-Type', 'text/javascript'); response.end('const c=document.createElement("canvas");c.width=280;c.height=280;export default {width:280,height:280,dataUrl:c.toDataURL("image/webp")};'); return; }
      const content = modules.get(path); if (!content) { response.statusCode = 404; response.end(); return; }
      response.setHeader('Content-Type', path.endsWith('.css') ? 'text/css' : 'text/javascript'); response.end(content);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done)); origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 60000);
  beforeEach(async ({ task }) => {
    const fixture = new ResizePreviewFixture({ origin,
      newPage: () => browser.newPage({ viewport: { width: 1500, height: 1000 } }),
      report: snapshot => console.error('[resize-preview fixture]', JSON.stringify(snapshot)),
    });
    fixtures.set(task, fixture);
    page = await fixture.start();
  });
  afterEach(async ({ task }) => { await fixtures.get(task)?.finish(task.result?.state === 'fail'); });
  afterAll(async () => {
    const errors: unknown[] = [];
    try { await browser?.close(); } catch (error) { errors.push(error); }
    // Vitest does not cancel timed-out hooks. Closing the browser settles their pending Playwright calls.
    await Promise.all([...fixtures.values()].map(fixture => fixture.settled()));
    for (const fixture of fixtures.values()) errors.push(...fixture.allErrors());
    try { if (server) await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())); }
    catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, 'Resize fixture suite cleanup failures');
  });
  const dialog = () => page.getByRole('dialog', { name: '调整页面尺寸' });
  const open = () => page.getByRole('button', { name: '调整页面尺寸', exact: true }).click();
  async function ready(): Promise<void> { await dialog().getByRole('button', { name: '生成预览', exact: true }).click(); await dialog().locator('img').first().waitFor(); }
  const serialized = () => page.evaluate(() => JSON.stringify(window.resizeTest.session.scene));
  const mountVersion = (version: 1 | 2 | 3 | 4) => page.evaluate(version => {
    const api = window.resizeTest; api.unmount(); api.session.dispose();
    const initial = JSON.parse(api.initial);
    const scene = version === 4 ? api.core.migratePosterSceneToV4(initial) : version === 3 ? initial
      : api.core.applyOperations(api.core.initialPosterScene(version), [{ type: 'addElement', pageId: 'page-1', elementId: 'shape', element: initial.elements.shape }]);
    api.session = new api.PosterSession({ host: api.host, scene, baseVersionIdx: 0, validateFontSources: api.validateFontSources,
      sourceIdentity: { documentId: 'template-document-A', documentType: 'poster-v' + version } }); api.mount();
  }, version);

  it('previews explicit selected pages, cancels cleanly, applies once and restores everything in one Undo', async () => {
    const before = await serialized(); await open(); await page.getByLabel('尺寸调整范围').selectOption('selected'); await page.getByLabel('调整第 2 页 Landscape').check();
    await page.getByLabel('目标页面宽度').fill('900'); await page.getByLabel('目标页面高度').fill('900'); await page.getByLabel('尺寸适配模式').selectOption('contain'); await ready();
    expect(await serialized()).toBe(before); expect(await dialog().locator('img').count()).toBe(4);
    await dialog().getByRole('button', { name: '取消', exact: true }).click(); expect(await serialized()).toBe(before);
    expect(await page.evaluate(() => ({ dirty: window.resizeTest.session.dirty, undo: window.resizeTest.session.canUndo, commits: window.resizeTest.commits }))).toEqual({ dirty: false, undo: false, commits: 0 });
    await open(); await page.getByLabel('尺寸调整范围').selectOption('all'); await page.getByLabel('目标页面宽度').fill('900'); await page.getByLabel('目标页面高度').fill('900'); await page.getByLabel('尺寸适配模式').selectOption('none'); await ready();
    await dialog().getByRole('button', { name: '应用尺寸', exact: true }).click();
    expect(await page.evaluate(() => ({ sizes: Object.values(window.resizeTest.session.scene.pages).map((value: any) => value.size), default: window.resizeTest.session.scene.pageSize, commits: window.resizeTest.commits }))).toEqual({ sizes: [{ width: 900, height: 900 }, { width: 900, height: 900 }], default: { width: 700, height: 700 }, commits: 0 });
    await page.getByRole('button', { name: '撤销', exact: true }).click(); expect(await serialized()).toBe(before); expect(await page.evaluate(() => window.resizeTest.session.canUndo)).toBe(false);
  });
  it('invalidates ready output on request changes and actual scene mutation rather than applying stale pixels', async () => {
    await open(); await ready(); await page.getByLabel('目标页面宽度').fill('700'); expect(await dialog().getByRole('button', { name: /^应用/ }).isEnabled()).toBe(false);
    await ready(); await page.evaluate(() => { window.resizeTest.session.scene.pages['page-1'].size.height = 801; });
    await dialog().getByRole('button', { name: /^应用/ }).click(); await dialog().getByRole('alert').waitFor();
    expect(await page.evaluate(() => ({ height: window.resizeTest.session.scene.pages['page-1'].size.height, undo: window.resizeTest.session.canUndo, commits: window.resizeTest.commits }))).toEqual({ height: 801, undo: false, commits: 0 });
  });
  it('contains controls at 390px and preserves composition and modal keyboard guards', async () => {
    await page.setViewportSize({ width: 390, height: 844 }); await page.evaluate(() => window.resizeTest.panelOnly());
    const bounds = await dialog().evaluate(element => ({ width: element.scrollWidth, client: element.clientWidth, right: element.getBoundingClientRect().right, left: element.getBoundingClientRect().left }));
    expect(bounds.width).toBeLessThanOrEqual(bounds.client); expect(bounds.right).toBeLessThanOrEqual(390); expect(bounds.left).toBeGreaterThanOrEqual(0);
    await page.getByLabel('目标页面宽度').dispatchEvent('keydown', { key: 'Escape', isComposing: true }); expect(await dialog().count()).toBe(1);
    await page.getByLabel('目标页面宽度').press('Control+z'); expect(await page.evaluate(() => window.resizeTest.session.canUndo)).toBe(false);
    await page.getByLabel('目标页面宽度').press('Escape'); await dialog().waitFor({ state: 'hidden' });
  });
  it('shows real font failures and keeps apply disabled without changing the draft', async () => {
    await page.route('**/font-dm-regular.mjs*', route => route.abort('failed'));
    await page.evaluate(() => {
      const api = window.resizeTest; api.unmount(); api.session.dispose();
      const scene = api.core.applyOperations(api.core.initialPosterScene(3), [{ type: 'addElement', pageId: 'page-1', elementId: 'text', element: { ...api.core.elementBase('Body', 400, 100, 50, 50), type: 'text', text: 'Actual font required', fontId: 'dm-regular', fontSize: 30, fill: '#112233', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' } }]);
      api.session = new api.PosterSession({ host: api.host, scene, baseVersionIdx: 0 }); api.panelOnly();
    });
    const before = await serialized(); await dialog().getByRole('button', { name: '生成预览', exact: true }).click(); await dialog().getByRole('alert').waitFor();
    expect(await dialog().getByRole('button', { name: /^应用/ }).isEnabled()).toBe(false); expect(await serialized()).toBe(before);
    expect(await page.evaluate(() => ({ dirty: window.resizeTest.session.dirty, undo: window.resizeTest.session.canUndo, usage: window.resizeTest.resources.resourceUsage() }))).toMatchObject({ dirty: false, undo: false, usage: { pinnedEntries: 0, scratchPixels: 0 } });
  });
  it('cancels a real photo decode and never publishes a late preview or document edit', async () => {
    await page.evaluate(async () => {
      const api = window.resizeTest; api.unmount(); api.session.dispose();
      const loaded = await api.photos.materializePhotoTemplate(api.core.instantiateTemplate('october-stillness', { targetVersion: 3 }), 'october-stillness');
      api.session = new api.PosterSession({ host: api.host, scene: loaded.scene, bytes: loaded.assets, baseVersionIdx: 0 });
      const original = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = async function () { api.decodeStarted = true; await new Promise<void>(resolve => { api.releaseDecode = resolve; }); return original.call(this); };
      api.panelOnly();
    });
    const before = await serialized(); await dialog().getByRole('button', { name: '生成预览', exact: true }).click(); await page.waitForFunction(() => window.resizeTest.decodeStarted);
    await dialog().getByRole('button', { name: '取消', exact: true }).click(); await page.evaluate(() => window.resizeTest.releaseDecode());
    await page.waitForFunction(() => window.resizeTest.resources.resourceUsage().activeDecodes === 0);
    expect(await serialized()).toBe(before); expect(await dialog().count()).toBe(0);
    expect(await page.evaluate(() => ({ dirty: window.resizeTest.session.dirty, undo: window.resizeTest.session.canUndo, commits: window.resizeTest.commits, usage: window.resizeTest.resources.resourceUsage() }))).toMatchObject({ dirty: false, undo: false, commits: 0, usage: { pinnedEntries: 0, scratchPixels: 0, reservedPixels: 0 } });
  });
  it('uses actual selected-page text measurement and reports a frame that cannot meet readability constraints', async () => {
    const result = await page.evaluate(async () => {
      const api = window.resizeTest; api.unmount();
      const text = { ...api.core.elementBase('Deliberately narrow title', 500, 140, 50, 50), type: 'text', text: 'A deliberately impossible title', fontId: 'dm-regular', fontSize: 90, fill: '#112233', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top', slot: { key: 'title', label: 'Title', state: 'filled' } };
      const scene = api.core.applyOperations(api.core.initialPosterScene(3), [{ type: 'addElement', pageId: 'page-1', elementId: 'title', element: text }, { type: 'addPage', pageId: 'unselected' }, { type: 'addElement', pageId: 'unselected', elementId: 'other', element: { ...text, fontId: 'noto-serif-bold', text: '另一页' } }]);
      const session = new api.PosterSession({ host: api.host, scene, baseVersionIdx: 0 }), input = session.captureScenePreview();
      try {
        const prepared = await api.preview.prepareResizePreview(input, { pageIds: ['page-1'], width: 200, height: 100, mode: 'adaptive', elements: { title: { x: { anchor: 'stretch', start: 80, end: 100 }, y: { anchor: 'stretch', start: 10, end: 10 } } } }, { signal: new AbortController().signal });
        prepared.release(); return { findings: prepared.findings, text: prepared.scene.elements.title.text, other: prepared.scene.pages.unselected, oldOther: input.scene.pages.unselected, actual: api.plan.worldFontSize(prepared.scene, 'title'), unchanged: JSON.stringify(session.scene) === JSON.stringify(input.scene) };
      } finally { session.releaseScenePreview(input.basis); session.dispose(); }
    });
    expect(result.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'text-overflow', pageId: 'page-1', elementId: 'title' })]));
    expect(result.text).toBe('A deliberately impossible title'); expect(result.other).toEqual(result.oldOther); expect(result.actual).toBeGreaterThanOrEqual(48); expect(result.unchanged).toBe(true);
  });
  it('requires an explicit v4 retained-template replacement preview before editing the document', async () => {
    await mountVersion(4);
    const before = await serialized(); await page.getByTestId('template-modern-art-exhibit').click();
    expect(await page.getByTestId('template-detail').count()).toBe(1);
    expect(await serialized()).toBe(before);
    await page.getByTestId('template-replacement-preview').getByRole('img').waitFor();
    expect(await page.getByLabel('模板替换尺寸策略').inputValue()).toBe('adopt-source');
    expect(await page.evaluate(() => ({ dirty: window.resizeTest.session.dirty, undo: window.resizeTest.session.canUndo, commits: window.resizeTest.commits }))).toEqual({ dirty: false, undo: false, commits: 0 });
    await page.getByTestId('template-replace-page').click(); await page.waitForFunction(() => window.resizeTest.session.canUndo);
    expect(await page.evaluate(() => window.resizeTest.session.scene.schemaVersion)).toBe(4);
    await page.getByRole('button', { name: '撤销', exact: true }).click(); expect(await serialized()).toBe(before);
    expect(await page.evaluate(() => window.resizeTest.session.canUndo)).toBe(false);
  }, 30000);
  it.each([
    [3, 'atelier-editorial', 'adopt-source', 0], [3, 'atelier-editorial', 'fit-current', 0],
    [3, 'atelier-editorial-set', 'adopt-source', 1], [3, 'atelier-editorial-set', 'fit-current', 1],
    [4, 'atelier-editorial', 'adopt-source', 0], [4, 'atelier-editorial', 'fit-current', 0],
    [4, 'atelier-editorial-set', 'adopt-source', 1], [4, 'atelier-editorial-set', 'fit-current', 1],
  ] as const)('shows exact v%i applied pixels for %s / %s, then replaces with one Undo', async (version, templateId, policy, selectedPage) => {
    await page.evaluate(version => {
      const api = window.resizeTest; api.unmount(); api.session.dispose(); let scene = JSON.parse(api.initial);
      scene.pages['page-1'].size = { width: 1000, height: 600 };
      scene.elements.other = { ...scene.elements.shape, name: 'Other page locked artwork', locked: true };
      scene.pages.second.childIds = ['other']; if (version === 4) scene = api.core.migratePosterSceneToV4(scene);
      api.session = new api.PosterSession({ host: api.host, scene, baseVersionIdx: 0, validateFontSources: api.validateFontSources }); api.mount();
    }, version);
    const before = await serialized();
    await page.getByTestId(`template-${templateId}`).click();
    await page.getByTestId('template-detail').waitFor();
    expect(await serialized()).toBe(before);
    if (selectedPage) await page.getByTestId(`template-page-${selectedPage}`).click();
    await page.getByLabel('模板替换尺寸策略').selectOption(policy);
    const preview = page.getByTestId('template-replacement-preview').getByRole('img');
    await preview.or(page.getByTestId('template-detail').getByRole('alert')).waitFor();
    expect(await page.getByTestId('template-detail').getByRole('alert').allTextContents()).toEqual([]);
    await preview.waitFor(); const image = await preview.getAttribute('src');
    const pixels = await preview.evaluate(async element => {
      const image = element as HTMLImageElement; await image.decode(); const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight; const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0); const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let nonflat = 0; for (let i = 4; i < rgba.length; i += 4) if (rgba[i] !== rgba[0] || rgba[i + 1] !== rgba[1] || rgba[i + 2] !== rgba[2]) nonflat++;
      return { width: canvas.width, height: canvas.height, nonflat };
    });
    expect(pixels).toMatchObject(policy === 'fit-current' ? { width: 440, height: 264 } : { width: 405, height: 540 }); expect(pixels.nonflat).toBeGreaterThan(10000);
    expect(await page.getByTestId('template-replacement-size').textContent()).toContain(policy === 'fit-current' ? '1000 × 600' : '1200 × 1600');
    expect(await page.evaluate(() => ({ dirty: window.resizeTest.session.dirty, undo: window.resizeTest.session.canUndo, commits: window.resizeTest.commits }))).toEqual({ dirty: false, undo: false, commits: 0 });
    await page.getByTestId('template-replace-page').click();
    await page.waitForFunction(() => window.resizeTest.session.canUndo);
    const after = await page.evaluate(async () => {
      const api = window.resizeTest; return { image: await api.appliedPreview(), scene: api.session.scene, commits: api.commits };
    });
    expect(after.image).toBe(image); expect(after.scene.pages['page-1'].size).toEqual(policy === 'fit-current' ? { width: 1000, height: 600 } : { width: 1200, height: 1600 });
    expect(after.scene.pages.second).toEqual(JSON.parse(before).pages.second); expect(after.scene.elements.other).toEqual(JSON.parse(before).elements.other); expect(after.scene.pageSize).toEqual({ width: 700, height: 700 }); expect(after.commits).toBe(0);
    await page.getByRole('button', { name: '撤销', exact: true }).click(); expect(await serialized()).toBe(before);
    expect(await page.evaluate(() => window.resizeTest.session.canUndo)).toBe(false);
  }, 30000);
  it.each([3, 4] as const)('updates v%i template previews for target dimensions and rejects same-reference edits at the apply click', async version => {
    await mountVersion(version);
    await page.getByTestId('template-atelier-editorial').click(); await page.getByLabel('模板替换尺寸策略').selectOption('fit-current');
    const preview = page.getByTestId('template-replacement-preview').getByRole('img'); await preview.waitFor(); const before = await preview.getAttribute('src');
    await page.evaluate(() => window.resizeTest.session.apply([{ type: 'resizePages', pageIds: ['page-1'], width: 1000, height: 600, fit: 'none' }]));
    await page.waitForFunction(() => document.querySelector('[data-testid="template-replacement-size"]')?.textContent?.includes('1000 × 600'));
    expect(await preview.getAttribute('src')).not.toBe(before);
    await page.evaluate(() => { window.resizeTest.session.scene.pages['page-1'].name = 'Newer in-place edit'; });
    await page.getByTestId('template-replace-page').click();
    expect(await page.evaluate(() => window.resizeTest.session.scene.pages['page-1'].name)).toBe('Newer in-place edit');
    await page.getByTestId('template-detail-back').click();
    await page.getByRole('button', { name: '撤销', exact: true }).click(); expect(await page.evaluate(() => window.resizeTest.session.canUndo)).toBe(false);
  }, 30000);
  it.each([3, 4] as const)('does not let a locked v%i replacement preview block adding template pages, and can cancel without edits', async version => {
    await page.evaluate(version => {
      const api = window.resizeTest; api.unmount(); api.session.dispose(); let scene = JSON.parse(api.initial); scene.elements.shape.locked = true;
      if (version === 4) scene = api.core.migratePosterSceneToV4(scene);
      api.session = new api.PosterSession({ host: api.host, scene, baseVersionIdx: 0, validateFontSources: api.validateFontSources }); api.mount();
    }, version);
    const before = await serialized(); await page.getByTestId('template-atelier-editorial-set').click(); await page.getByTestId('template-detail').getByRole('alert').waitFor();
    expect(await page.getByTestId('template-replace-page').isEnabled()).toBe(false); expect(await page.getByTestId('template-insert-all').isEnabled()).toBe(true);
    await page.getByTestId('template-detail-back').click(); expect(await serialized()).toBe(before); expect(await page.evaluate(() => window.resizeTest.session.canUndo)).toBe(false);
    await page.getByTestId('template-atelier-editorial-set').click(); await page.getByTestId('template-insert-all').click();
    await page.waitForFunction(() => window.resizeTest.session.scene.pageOrder.length === 8);
    expect(await page.evaluate(() => window.resizeTest.session.scene.elements.shape.locked)).toBe(true);
    await page.getByRole('button', { name: '撤销', exact: true }).click(); expect(await serialized()).toBe(before);
  }, 30000);
  it.each([3, 4] as const)('regenerates v%i replacement previews for a same-content replacement Session', async version => {
    await mountVersion(version);
    await page.evaluate(() => {
      const api = window.resizeTest, capture = api.session.captureScenePreview.bind(api.session);
      // Observe the actual capability without replacing preparation or rendering.
      api.session.captureScenePreview = () => { const input = capture(); api.lastPreviewBasis = input.basis; return input; };
    });
    const before = await serialized(); await page.getByTestId('template-atelier-editorial').click();
    await page.getByTestId('template-replacement-preview').getByRole('img').waitFor();
    const changed = await page.evaluate(() => {
      const api = window.resizeTest; api.previousSession = api.session; const oldBasis = api.lastPreviewBasis;
      api.session = new api.PosterSession({ host: api.host, scene: api.previousSession.scene, bytes: api.previousSession.bytes, baseVersionIdx: 0,
        validateFontSources: api.validateFontSources, sourceIdentity: { documentId: 'template-document-B', documentType: api.previousSession.sourceIdentity.documentType } });
      const capture = api.session.captureScenePreview.bind(api.session);
      api.session.captureScenePreview = () => { const input = capture(); api.lastPreviewBasis = input.basis; return input; };
      api.mount();
      return { acceptsOldBasis: api.session.isScenePreviewCurrent(oldBasis), capturedNewBasis: api.lastPreviewBasis !== oldBasis,
        disabled: (document.querySelector('[data-testid="template-replace-page"]') as HTMLButtonElement).disabled };
    });
    expect(changed).toEqual({ acceptsOldBasis: false, capturedNewBasis: true, disabled: true });
    expect(await serialized()).toBe(before);
    await page.getByTestId('template-replacement-preview').getByRole('img').waitFor();
    await page.getByTestId('template-replace-page').click(); await page.waitForFunction(() => window.resizeTest.session.canUndo);
    expect(await page.evaluate(() => ({ old: JSON.stringify(window.resizeTest.previousSession.scene), oldUndo: window.resizeTest.previousSession.canUndo,
      currentDocument: window.resizeTest.session.sourceIdentity.documentId, commits: window.resizeTest.commits }))).toEqual({ old: before, oldUndo: false, currentDocument: 'template-document-B', commits: 0 });
    await page.getByRole('button', { name: '撤销', exact: true }).click(); expect(await serialized()).toBe(before);
    expect(await page.evaluate(() => window.resizeTest.session.canUndo)).toBe(false);
  }, 30000);
  it.each([1, 2] as const)('preserves direct single-template application for v%i', async version => {
    await mountVersion(version); const before = await serialized();
    expect(await page.getByLabel('模板替换尺寸策略').count()).toBe(0);
    expect(await page.getByTestId('template-modern-art-exhibit').getAttribute('aria-label')).toContain('应用模板');
    await page.getByTestId('template-modern-art-exhibit').click(); await page.waitForFunction(() => window.resizeTest.session.canUndo);
    expect(await page.getByTestId('template-detail').count()).toBe(0);
    expect(await page.getByTestId('template-replacement-preview').count()).toBe(0);
    expect(await serialized()).not.toBe(before);
    expect(await page.evaluate(() => ({ version: window.resizeTest.session.scene.schemaVersion, commits: window.resizeTest.commits }))).toEqual({ version, commits: 0 });
    await page.getByRole('button', { name: '撤销', exact: true }).click(); expect(await serialized()).toBe(before);
    expect(await page.evaluate(() => window.resizeTest.session.canUndo)).toBe(false);
  }, 30000);
  it('blocks v4 replacement on a real text runtime loading failure without changing the draft', async () => {
    await mountVersion(4); await page.route('**/text-runtime.mjs*', route => route.abort('failed'));
    const before = await serialized(); await page.getByTestId('template-modern-art-exhibit').click();
    await page.getByTestId('template-detail').getByRole('alert').waitFor();
    expect(await page.getByTestId('template-replace-page').isDisabled()).toBe(true);
    expect(await page.getByTestId('template-replacement-preview').getByRole('img').count()).toBe(0);
    expect(await serialized()).toBe(before);
    expect(await page.evaluate(() => ({ dirty: window.resizeTest.session.dirty, undo: window.resizeTest.session.canUndo, commits: window.resizeTest.commits,
      usage: window.resizeTest.previewCache.previewOutputUsage() }))).toMatchObject({ dirty: false, undo: false, commits: 0, usage: { ownedEntries: 0 } });
  }, 30000);
  it('checks all 20 pages while keeping only one bounded preview batch, then applies all pages once', async () => {
    await page.evaluate(() => {
      const api = window.resizeTest; api.unmount(); api.session.dispose(); let scene = api.core.initialPosterScene(3);
      scene.pages['page-1'].size = { width: 1000, height: 1000 };
      for (let index = 1; index < 20; index++) scene = api.core.applyOperations(scene, [{ type: 'addPage', pageId: `page-${index + 1}`, name: `Page ${index + 1}`, size: { width: 1000, height: 1000 } }]);
      scene.elements.last = { ...api.core.elementBase('Last page overflow', 100, 100, 1190, 100), type: 'shape', kind: 'rect', fill: '#123456', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
      scene.pages['page-20'].childIds = ['last']; api.session = new api.PosterSession({ host: api.host, scene, baseVersionIdx: 0 }); api.panelOnly();
    });
    const before = await serialized(); await page.getByLabel('尺寸调整范围').selectOption('all'); await page.getByLabel('目标页面宽度').fill('1200'); await page.getByLabel('目标页面高度').fill('1200'); await page.getByLabel('尺寸适配模式').selectOption('none'); await ready();
    expect(await dialog().getByRole('status').textContent()).toContain('已检查 20 页'); expect(await dialog().locator('.resize-findings').textContent()).toContain('Last page overflow');
    for (let batch = 0; batch < 5; batch++) {
      const expected = `显示第 ${batch * 4 + 1}–${batch * 4 + 4} 页，共 20 页`;
      await page.waitForFunction(text => document.querySelector('[aria-label="页面预览分组"]')?.textContent?.includes(text), expected);
      expect(await dialog().locator('img').count()).toBe(8); expect(await serialized()).toBe(before);
      const usage = await page.evaluate(() => window.resizeTest.previewCache.previewOutputUsage());
      expect(usage.ownedEntries).toBe(8); expect(usage.outputPixels).toBeLessThanOrEqual(4_000_000); expect(usage.stringBytes).toBeLessThanOrEqual(8 * 1024 * 1024); expect(usage.entries).toBeLessThanOrEqual(32);
      expect(await page.evaluate(() => ({ dirty: window.resizeTest.session.dirty, undo: window.resizeTest.session.canUndo }))).toEqual({ dirty: false, undo: false });
      if (batch < 4) await page.getByRole('button', { name: '下一组页面', exact: true }).click();
    }
    await dialog().getByRole('button', { name: /^应用（/ }).click();
    const applied = await page.evaluate(() => ({ sizes: Object.values(window.resizeTest.session.scene.pages).map((value: any) => value.size), usage: window.resizeTest.previewCache.previewOutputUsage(), commits: window.resizeTest.commits }));
    expect(applied.sizes).toEqual(Array.from({ length: 20 }, () => ({ width: 1200, height: 1200 }))); expect(applied.usage.ownedEntries).toBe(0); expect(applied.commits).toBe(0);
    await page.evaluate(() => window.resizeTest.session.undo()); expect(await serialized()).toBe(before); expect(await page.evaluate(() => window.resizeTest.session.canUndo)).toBe(false);
  }, 30000);
  it('paginates large diagnostic lists without losing the total or element navigation', async () => {
    await page.evaluate(() => {
      const api = window.resizeTest; api.unmount(); api.session.dispose(); const scene = api.core.initialPosterScene(3);
      for (let index = 0; index < 200; index++) {
        const id = `outside-${index}`; scene.elements[id] = { ...api.core.elementBase(id, 10, 10, 2000 + index * 12, 100), type: 'shape', kind: 'rect', fill: '#123456', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 }; scene.pages['page-1'].childIds.push(id);
      }
      api.session = new api.PosterSession({ host: api.host, scene, baseVersionIdx: 0 }); api.panelOnly();
    });
    await page.getByLabel('尺寸适配模式').selectOption('none'); await ready();
    expect(await dialog().locator('.resize-findings > li').count()).toBe(50); expect(await page.getByTestId('resize-findings-count').textContent()).toContain('共 200 条提示');
    for (let group = 0; group < 3; group++) await page.getByRole('button', { name: '下一组提示', exact: true }).click();
    expect(await page.getByTestId('resize-findings-count').textContent()).toContain('151–200');
    await dialog().locator('.resize-findings > li').last().getByRole('button').click();
    expect(await page.evaluate(() => window.resizeTest.located.elementId)).toBe('outside-199');
    expect(await page.evaluate(() => ({ undo: window.resizeTest.session.canUndo, usage: window.resizeTest.previewCache.previewOutputUsage() }))).toMatchObject({ undo: false, usage: { ownedEntries: 0, ownedOutputPixels: 0, ownedStringBytes: 0 } });
  }, 30000);
  it.each(['atelier-editorial', 'october-stillness'])('measures and renders real %s photos at square and landscape sizes without changing source assets', async templateId => {
    const result = await page.evaluate(async templateId => {
      const api = window.resizeTest; api.unmount(); const source = api.core.instantiateTemplate(templateId, { targetVersion: 3 }), loaded = await api.photos.materializePhotoTemplate(source, templateId);
      const session = new api.PosterSession({ host: api.host, scene: loaded.scene, bytes: loaded.assets, baseVersionIdx: 0 }), output = [];
      try {
        for (const [width, height] of [[1200, 1200], [1600, 900]]) {
          const input = session.captureScenePreview(), result = await api.preview.prepareResizePreview(input, { pageIds: input.scene.pageOrder, width, height, mode: 'adaptive' }, { signal: new AbortController().signal });
          const title = Object.entries(result.scene.elements).filter(([, value]: [string, any]) => value.type === 'text' && /^title(?:$|-)/.test(value.slot?.key ?? ''));
          let uniform = true; for (const [id] of title) { const relative = api.core.multiplyTransform(api.core.worldTransform(result.scene, id), api.core.invertTransform(api.core.worldTransform(input.scene, id))); uniform &&= Math.abs(relative[0] - relative[3]) < 1e-8 && Math.abs(relative[1]) < 1e-8 && Math.abs(relative[2]) < 1e-8; }
          const photoEntry = Object.entries(result.scene.elements).find(([, value]: [string, any]) => value.type === 'image' && value.assetId)!;
          const image: any = photoEntry[1], original = input.scene.elements[photoEntry[0]], asset = result.scene.assets[image.assetId];
          const ratioError = Math.abs(image.crop.width * asset.width / (image.crop.height * asset.height) / (image.width / image.height) - 1);
          const decode = async (url: string) => { const image = new Image(); image.src = url; await image.decode(); const canvas = document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;const context=canvas.getContext('2d')!;context.drawImage(image,0,0);const bytes=context.getImageData(0,0,canvas.width,canvas.height).data;let nonflat=0;for(let i=4;i<bytes.length;i+=4)if(bytes[i]!==bytes[0]||bytes[i+1]!==bytes[1]||bytes[i+2]!==bytes[2])nonflat++;return {width:canvas.width,height:canvas.height,nonflat}; };
          output.push({ width, height, titleMinimum: Math.min(...title.map(([id]: [string, any]) => api.plan.worldFontSize(result.scene, id))), uniform, ratioError, centerX: image.crop.x + image.crop.width / 2, originalCenterX: original.crop.x + original.crop.width / 2, assetsEqual: JSON.stringify(result.scene.assets) === JSON.stringify(input.scene.assets), bytesEqual: Object.keys(loaded.assets).every(id => session.bytes[id].every((value: number,index: number) => value === loaded.assets[id][index])), errors: result.findings.filter((finding: any) => finding.severity === 'error'), before: await decode(result.previews[0].before.url), after: await decode(result.previews[0].after.url) });
          result.release(); session.releaseScenePreview(input.basis);
        }
      } finally { session.dispose(); }
      api.resources.releaseUnusedPageResources(); return { output, usage: api.resources.resourceUsage() };
    }, templateId);
    for (const sample of result.output) { expect(sample.errors).toEqual([]); expect(sample.titleMinimum).toBeGreaterThanOrEqual(48 - 1e-8); expect(sample.uniform).toBe(true); expect(sample.ratioError).toBeLessThanOrEqual(1e-6); expect(sample.centerX).toBeCloseTo(sample.originalCenterX, 8); expect(sample.assetsEqual).toBe(true); expect(sample.bytesEqual).toBe(true); expect(sample.before.nonflat).toBeGreaterThan(10000); expect(sample.after.nonflat).toBeGreaterThan(10000); expect(sample.after.width).toBe(600); expect(sample.after.height).toBe(sample.width === 1200 ? 600 : 337); }
    expect(result.usage.pinnedEntries).toBe(0); expect(result.usage.scratchPixels).toBe(0);
  }, 30000);
});
