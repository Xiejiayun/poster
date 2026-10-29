import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { basename, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import type { PosterDraftScene, PosterOperation } from '@unidocs/doctype-poster';
import type { PosterSession } from '../../packages/view-poster/src/session.js';

interface EditorStateFixture {
  session: PosterSession;
  comments: { ids: string[]; pageId?: string }[];
  downloads: { filename: string; scene: PosterDraftScene }[];
  committedCount: number;
  mutationScene?: PosterDraftScene;
  waitingForReady: boolean;
  holdReady(): void;
  releaseReady(): void;
  add(id: string): void;
}
declare global { interface Window { editorStateTest: EditorStateFixture } }

/** Real Editor, PosterSession and native encoding in Chromium. The Host is an
 * explicit in-memory fixture; real Host acceptance remains in tests/e2e. */
describe('Editor state across renders and asynchronous actions', () => {
  let server: Server, browser: Browser, page: Page, origin: string;
  const failures: string[] = [];
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    const built = await build({ absWorkingDir: root, stdin: { contents: `
      import React from 'react'; import {createRoot} from 'react-dom/client';
      import {applyOperations, elementBase, initialPosterScene, importNativePoster} from '@unidocs/doctype-poster';
      import {PosterSession} from './packages/view-poster/src/session.ts';
      import {Editor} from './packages/view-poster/src/editor.tsx';
      import './packages/view-poster/src/styles.css'; import './packages/view-poster/src/studio.css';
      const state=window.editorStateTest={comments:[],downloads:[],committedCount:0,waitingForReady:false};
      const unsupported=async()=>{throw new Error('Unsupported mock Host call')};
      let draft=null;
      const host={
        saveDraft:async value=>(draft={...value,bytes:value.bytes.slice(0),updatedAt:new Date().toISOString()}),
        loadDraft:async()=>draft,listDrafts:async()=>[],readBlob:unsupported,storeBlob:unsupported,
        commitVersion:async request=>{if(request.baseVersionIdx!==state.committedCount)throw new Error('Host version conflict');return {versionIdx:++state.committedCount}},
        download:async file=>{const loaded=await importNativePoster(new Uint8Array(file.bytes));state.downloads.push({filename:file.filename,scene:loaded.scene})}
      };
      const shape=name=>({...elementBase(name,120,100,80,100),type:'shape',kind:'rect',fill:'#123456',stroke:'transparent',strokeWidth:0,cornerRadius:0});
      const initial=initialPosterScene(3);initial.pageSize={width:600,height:800};
      const scene=applyOperations(initial,[
        {type:'addElement',pageId:'page-1',elementId:'alpha',element:shape('Alpha')},
        {type:'addElement',pageId:'page-1',elementId:'beta',element:{...shape('Beta'),transform:[1,0,0,1,280,100]}},
        {type:'addPage',pageId:'page-2',name:'第二页'},
        {type:'addElement',pageId:'page-2',elementId:'other',element:shape('Other')}
      ]);
      state.session=new PosterSession({host,scene,baseVersionIdx:0});
      state.add=id=>state.session.apply([{type:'addElement',pageId:'page-1',elementId:id,element:shape(id)}]);
      // Hold only the existing readiness boundary so the test can edit after
      // the click but before download resumes. Session/export code stays real.
      state.holdReady=()=>{
        const ready=state.session.whenReady.bind(state.session);
        const gate=new Promise(resolve=>state.releaseReady=resolve);
        state.session.whenReady=async()=>{state.waitingForReady=true;await gate;await ready()};
      };
      const container=document.createElement('div');document.body.append(container);
      createRoot(container).render(<Editor session={state.session} host={host} title="状态测试" onComment={async(ids,pageId)=>{state.comments.push({ids:[...ids],pageId})}}/>);
    `, resolveDir: root, sourcefile: 'editor-state-harness.tsx', loader: 'tsx' }, bundle: true, write: false, outfile: 'test.js', platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    const modules = new Map(built.outputFiles.map(file => [`/${basename(file.path)}`, file.contents]));
    server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (path === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><link rel="stylesheet" href="/test.css"><script type="module" src="/test.js"></script>'); return; }
      if (path.startsWith('/cover-')) {
        // Catalog art is not under test; avoid depending on generated covers.
        response.setHeader('Content-Type', 'text/javascript'); response.end('const c=document.createElement("canvas");c.width=280;c.height=280;export default {width:280,height:280,dataUrl:c.toDataURL("image/webp")};'); return;
      }
      const content = modules.get(path);
      if (!content) { response.statusCode = 404; response.end(); return; }
      response.setHeader('Content-Type', path.endsWith('.css') ? 'text/css' : 'text/javascript'); response.end(content);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done)); origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 30000);
  beforeEach(async () => {
    failures.length = 0; page = await browser.newPage({ viewport: { width: 1800, height: 1100 } });
    page.on('pageerror', error => failures.push(error.message));
    await page.goto(origin); await page.getByTestId('poster-editor').waitFor();
    await page.locator('.canvas-loading').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '图层', exact: true }).click();
  });
  afterEach(async () => { await page.evaluate(() => window.editorStateTest.session.dispose()); await page.close(); expect(failures).toEqual([]); });
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server.close(() => done())); });

  const apply = (operations: PosterOperation[]) => page.evaluate(value => window.editorStateTest.session.apply(value), operations);
  const selectionLabel = () => page.locator('.context-label').textContent();
  async function checkDirty(dirty: boolean, version = 0): Promise<void> {
    await page.locator(`[data-testid="poster-editor"][data-dirty="${dirty}"][data-version="${version}"]`).waitFor();
    expect(await page.locator('.save-state i').getAttribute('class')).toBe(dirty ? 'unsaved' : '');
    expect(await page.getByTestId('agent-context').textContent()).toContain(dirty ? '当前草稿' : `Agent 可读取正式 v${version}`);
    expect(await page.getByTestId('comment-page').textContent()).toBe(dirty ? '保存并批注本页' : '批注当前页');
    expect(await page.locator('.preflight small').textContent()).toBe(dirty ? '导出来源：当前草稿' : `导出来源：正式版本 v${version}`);
  }
  async function commentSelection(): Promise<string[]> {
    await page.getByRole('button', { name: '添加元素评论', exact: true }).click();
    return page.evaluate(() => window.editorStateTest.comments.at(-1)!.ids);
  }

  it('keeps dirty presentation and recovery eligibility current through edit, Undo, Redo and save', async () => {
    const capacity = page.getByTestId('capacity-panel');
    const recovery = capacity.locator('button').filter({ hasText: '导入恢复包' });
    expect(await capacity.getAttribute('open')).toBeNull();
    expect(await recovery.isEnabled()).toBe(true);
    await checkDirty(false);
    await page.getByTestId('layer-alpha').click();
    await apply([{ type: 'updateStyle', elementId: 'alpha', patch: { fill: '#abcdef' } }]);
    await checkDirty(true);
    expect(await page.getByRole('button', { name: '添加元素评论', exact: true }).getAttribute('title')).toBe('保存画布并对所选元素评论');
    expect(await recovery.isDisabled()).toBe(true);
    const reason = await recovery.getAttribute('title');
    expect(reason).toContain('没有未保存编辑和撤销／重做历史');
    await capacity.locator('summary').click();
    expect(await capacity.locator('.capacity-reason').textContent()).toBe(`导入要求：${reason}`);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await checkDirty(false);
    expect(await page.getByRole('button', { name: '添加元素评论', exact: true }).getAttribute('title')).toBe('对所选元素评论');
    expect(await recovery.isDisabled()).toBe(true); // Redo history still blocks import.
    await page.getByRole('button', { name: '重做', exact: true }).click(); await checkDirty(true);
    await page.getByTestId('save-version').click(); await checkDirty(false, 1);
    expect(await page.evaluate(() => window.editorStateTest.committedCount)).toBe(1);
  });

  it('recomputes presentation after public in-place changes when only the camera rerenders', async () => {
    await checkDirty(false);
    const recovery = page.getByTestId('capacity-panel').locator('button').filter({ hasText: '导入恢复包' });
    const beforeZoom = await page.locator('.zoom-value').textContent();
    await page.evaluate(() => {
      const fixture = window.editorStateTest; fixture.mutationScene = fixture.session.scene;
      fixture.session.scene.pages['page-1'].background = '#abcdef';
    });
    await page.getByRole('button', { name: '放大', exact: true }).click(); await checkDirty(true);
    expect(await page.locator('.zoom-value').textContent()).not.toBe(beforeZoom);
    expect(await recovery.isDisabled()).toBe(true);
    expect(await page.evaluate(() => window.editorStateTest.session.scene === window.editorStateTest.mutationScene)).toBe(true);
    await page.evaluate(() => { window.editorStateTest.session.scene.pages['page-1'].background = '#fffaf1'; });
    await page.getByRole('button', { name: '缩小', exact: true }).click(); await checkDirty(false);
    expect(await recovery.isEnabled()).toBe(true);
  });

  it('preserves valid multi-selection order through unrelated edits, Undo and Redo', async () => {
    await page.getByTestId('layer-beta').click(); await page.getByTestId('layer-alpha').click({ modifiers: ['Shift'] });
    await apply([{ type: 'setBackground', pageId: 'page-1', background: '#abcdef' }]);
    expect(await selectionLabel()).toBe('2 个元素');
    expect(await commentSelection()).toEqual(['beta', 'alpha']);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    expect(await commentSelection()).toEqual(['beta', 'alpha']);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    expect(await commentSelection()).toEqual(['beta', 'alpha']);
  });

  it('prunes deleted selections and clears an undone creation without restoring stale selection on Redo', async () => {
    await page.getByTestId('layer-beta').click(); await page.getByTestId('layer-alpha').click({ modifiers: ['Shift'] });
    await apply([{ type: 'deleteElements', elementIds: ['beta'] }]);
    await page.locator('.context-label').filter({ hasText: /^Alpha$/ }).waitFor();
    expect(await commentSelection()).toEqual(['alpha']);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    expect(await commentSelection()).toEqual(['alpha']);
    await page.evaluate(() => window.editorStateTest.add('temporary'));
    await page.getByTestId('layer-temporary').click();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await page.locator('.context-label').filter({ hasText: /^设计画布$/ }).waitFor();
    expect(await page.locator('.canvas-footer').textContent()).toContain('2 页设计');
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await page.getByTestId('layer-temporary').waitFor();
    expect(await selectionLabel()).toBe('设计画布');
    expect(await page.locator('.layer.active').count()).toBe(0);
  });

  it('clears selection on page changes and when the active page is deleted externally', async () => {
    await page.getByTestId('layer-alpha').click();
    await page.getByTestId('page-page-2').click();
    expect(await selectionLabel()).toBe('设计画布');
    await page.getByTestId('layer-other').click(); expect(await selectionLabel()).toBe('Other');
    await apply([{ type: 'deletePage', pageId: 'page-2' }]);
    await page.locator('.context-label').filter({ hasText: /^设计画布$/ }).waitFor();
    expect(await page.getByTestId('page-page-1').getAttribute('aria-pressed')).toBe('true');
    expect(await page.locator('.layer.active').count()).toBe(0);
  });

  it.each([false, true])('uses live content and dirty state after download readiness resolves (initial dirty: %s)', async initialDirty => {
    if (initialDirty) {
      await page.evaluate(() => { window.editorStateTest.session.scene.pages['page-1'].background = '#abcdef'; });
      await page.getByRole('button', { name: '放大', exact: true }).click();
    }
    await checkDirty(initialDirty);
    await page.getByLabel('导出格式', { exact: true }).selectOption('poster');
    await page.evaluate(() => window.editorStateTest.holdReady());
    await page.getByTestId('export').click();
    await page.waitForFunction(() => window.editorStateTest.waitingForReady);
    expect(await page.evaluate(() => window.editorStateTest.downloads.length)).toBe(0);
    const background = initialDirty ? '#fffaf1' : '#abcdef';
    await page.evaluate(value => {
      const fixture = window.editorStateTest; fixture.session.scene.pages['page-1'].background = value; fixture.releaseReady();
    }, background);
    await page.locator('.notice').filter({ hasText: initialDirty ? '正式版本 v0' : '当前草稿' }).waitFor();
    await checkDirty(!initialDirty);
    const result = await page.evaluate(() => ({ downloads: window.editorStateTest.downloads, commits: window.editorStateTest.committedCount }));
    expect(result.downloads).toHaveLength(1);
    expect(result.downloads[0].filename).toBe('状态测试.poster');
    expect(result.downloads[0].scene.pages['page-1'].background).toBe(background);
    expect(result.commits).toBe(0);
  });
});
