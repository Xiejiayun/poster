import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { realpath } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright';

/** Real Editor and image decoding with an explicitly in-memory Host fixture.
 * Actual Host storage/download acceptance lives in tests/e2e. */
describe('upload choices and stale-target protection in the browser', () => {
  let server: Server, browser: Browser, page: Page, origin: string;
  const failures: string[] = [];
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    const built = await build({ absWorkingDir: root, stdin: { contents: `
      import React from 'react'; import {createRoot} from 'react-dom/client';
      import {initialPosterScene} from '@unidocs/doctype-poster';
      import {PosterSession} from './packages/view-poster/src/session.ts';
      import {Editor} from './packages/view-poster/src/editor.tsx';
      import {SvgDownloadDialog} from './packages/view-poster/src/svg-download-dialog.tsx';
      import './packages/view-poster/src/styles.css'; import './packages/view-poster/src/studio.css';
      const container=document.createElement('div'); document.body.append(container); const root=createRoot(container);
      const unsupported=async()=>{throw new Error('Unsupported mock Host call')};
      const host={saveDraft:async value=>({...value,updatedAt:new Date().toISOString()}),loadDraft:async()=>null,
        listDrafts:async()=>[],readBlob:unsupported,storeBlob:unsupported,commitVersion:unsupported,download:unsupported};
      const state=window.uploadTest={session:new PosterSession({host,scene:initialPosterScene(3),baseVersionIdx:0}), downloads:[],generated:[],sameBuffers:[],released:0,result:''};
      state.mount=()=>root.render(<Editor session={state.session} host={host} title="上传测试" onComment={unsupported}/>);
      state.replaceSession=()=>{state.session.dispose();state.session=new PosterSession({host,scene:initialPosterScene(3),baseVersionIdx:0});state.mount()};
      state.unmount=()=>root.render(null);
      state.batch=(fail=false,hold=false,mode='')=>{
        let released=false; const buffers=new Map();
        const plan={batches:[1,2,3].map(n=>({filename:'batch-'+n+'.zip',contentType:'application/zip',byteLength:4,pageIds:['p'+n],createBytes:async()=>{state.generated.push(n);if(mode==='generation-hold')await new Promise(resolve=>state.resumeGenerate=resolve);if(mode==='generation-fail-'+n)throw new Error('SVG 页面与预检结果不一致');const bytes=new Uint8Array([n,2,3,4]);buffers.set('batch-'+n+'.zip',bytes.buffer);return bytes}})),release:()=>{if(!released){released=true;state.released++}}};
        root.render(<SvgDownloadDialog plan={plan} pageLabels={[['1'],['2'],['3']]} sourceLabel="当前草稿" onClose={()=>{plan.release();root.render(null)}} onDownload={async file=>{if(hold){hold=false;await new Promise(resolve=>state.resume=resolve)}if(fail&&state.downloads.length===1)throw new Error('Host download failed');state.sameBuffers.push(file.bytes===buffers.get(file.filename));state.downloads.push({filename:file.filename,bytes:Array.from(new Uint8Array(file.bytes))})}} onFinish={message=>{state.result=message;root.render(null)}}/>);
      };
      state.mount();`, resolveDir: root, sourcefile: 'upload-flow-harness.tsx', loader: 'tsx' }, bundle: true, write: false, outfile: 'test.js', platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    const modules = new Map(built.outputFiles.map(file => [`/${basename(file.path)}`, file.contents]));
    server = createServer((request, response) => {
      response.setHeader('Access-Control-Allow-Origin', '*');
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (path === '/drag-frame') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><iframe title="editor" sandbox="allow-scripts allow-downloads" src="/" style="width:1780px;height:1080px;border:0"></iframe>'); return; }
      if (path === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><link rel="stylesheet" href="/test.css"><script type="module" src="/test.js"></script>'); return; }
      if (path.startsWith('/cover-')) {
        // Catalog fixture: these tests exercise uploads, not template-cover art.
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
    failures.length = 0; page = await browser.newPage({ viewport: { width: 1800, height: 1100 } }); page.on('pageerror', error => failures.push(error.message));
    await page.goto(origin); await page.getByTestId('poster-editor').waitFor(); await page.locator('.canvas-loading').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '上传', exact: true }).click();
  });
  afterEach(async () => { await page.close(); expect(failures).toEqual([]); });
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server.close(() => done())); });
  async function photo(orientation = false): Promise<Buffer> {
    let bytes = await page.evaluate(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 48;
      const context = canvas.getContext('2d')!; context.fillStyle = '#e41b94'; context.fillRect(0, 0, 64, 48); context.fillStyle = '#1866dd'; context.fillRect(32, 0, 32, 48);
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/jpeg', .9)); return [...new Uint8Array(await blob.arrayBuffer())];
    });
    // Chromium may add its standard ICC profile even for this controlled sRGB
    // canvas. Remove that known fixture metadata to exercise safe byte-preserve.
    const segments = [Buffer.from(bytes.slice(0, 2))]; let offset = 2;
    while (offset < bytes.length && bytes[offset] === 255 && bytes[offset + 1] !== 218) {
      const length = bytes[offset + 2] * 256 + bytes[offset + 3], end = offset + 2 + length;
      if (bytes[offset + 1] !== 226) segments.push(Buffer.from(bytes.slice(offset, end)));
      offset = end;
    }
    segments.push(Buffer.from(bytes.slice(offset))); bytes = [...Buffer.concat(segments)];
    if (!orientation) return Buffer.from(bytes);
    // A real EXIF IFD Orientation=6, inserted as an APP1 segment after JPEG SOI.
    const exif = Buffer.from([255,225,0,34,69,120,105,102,0,0,73,73,42,0,8,0,0,0,1,0,18,1,3,0,1,0,0,0,6,0,0,0,0,0,0,0]);
    return Buffer.concat([Buffer.from(bytes.slice(0, 2)), exif, Buffer.from(bytes.slice(2))]);
  }
  const upload = (buffer: Buffer) => page.getByTestId('image-upload').setInputFiles({ name: 'sample.jpg', mimeType: 'image/jpeg', buffer });
  const contents = () => page.evaluate(() => { const s = (window as any).uploadTest.session; return { scene: s.scene, bytes: Object.fromEntries(Object.entries(s.bytes).map(([id, value]) => [id, [...value as Uint8Array]])) }; });
  it.each(['chromium', 'firefox', 'webkit'] as const)('keeps native resource drags local and rejects stale or unrelated drops in %s', async engine => {
    const type = { chromium, firefox, webkit }[engine];
    const dragBrowser = await type.launch({ headless: true,
      ...(engine === 'firefox' && process.platform === 'win32' ? { executablePath: await realpath(type.executablePath()) } : {}) });
    try {
      const dragPage = await dragBrowser.newPage({ viewport: { width: 1800, height: 1100 } }), errors: string[] = [];
      dragPage.setDefaultTimeout(10000);
      dragPage.on('pageerror', error => errors.push(error.message));
      await dragPage.goto(`${origin}/drag-frame`);
      const frame = dragPage.frameLocator('iframe'); await frame.getByTestId('poster-editor').waitFor(); await frame.locator('.canvas-loading').waitFor({ state: 'hidden' });
      await frame.getByRole('button', { name: '文字', exact: true }).click();
      const preset = frame.locator('.text-presets button[draggable="true"]').filter({ hasText: '添加说明' }), target = frame.locator('.page-wrap');
      await preset.evaluate(node => { node.id = 'catalog-drag'; });
      const state = () => frame.getByTestId('poster-editor').evaluate(() => (window as any).uploadTest.session.scene);
      const events = () => frame.getByTestId('poster-editor').evaluate(() => (window as any).dragEvents as { type: string; trusted: boolean; target: string }[]);
      const assertNativeDrag = async (since: number, source: string) => {
        const actual = (await events()).slice(since);
        expect(actual).toContainEqual({ type: 'dragstart', trusted: true, target: source });
        expect(actual).toContainEqual({ type: 'dragend', trusted: true, target: source });
      };
      const before = await state();
      await frame.getByTestId('poster-editor').evaluate(() => {
        (window as any).dragEvents = [];
        for (const type of ['dragstart', 'drop', 'dragend']) document.addEventListener(type, event => (window as any).dragEvents.push({ type, trusted: event.isTrusted, target: (event.target as HTMLElement).id }));
      });
      await preset.dragTo(target, { targetPosition: { x: 80, y: 80 } }); await frame.locator('[data-element-count="1"]').waitFor();
      expect(Object.values((await state()).elements)).toMatchObject([{ type: 'text', text: '在这里填写说明' }]);
      expect((await events()).map(({ type, trusted }) => ({ type, trusted }))).toEqual([{ type: 'dragstart', trusted: true }, { type: 'drop', trusted: true }, { type: 'dragend', trusted: true }]);
      await assertNativeDrag(0, 'catalog-drag');
      await frame.getByRole('button', { name: '撤销', exact: true }).click(); expect(await state()).toEqual(before);
      // Start a real drag, then change the design before releasing it. The old source must not apply to the new scene.
      await preset.scrollIntoViewIfNeeded(); const from = await preset.boundingBox(), to = await target.boundingBox(); expect(from).toBeTruthy(); expect(to).toBeTruthy();
      const staleStart = (await events()).length;
      await dragPage.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2); await dragPage.mouse.down();
      try {
        await dragPage.mouse.move(to!.x + 80, to!.y + 80, { steps: 12 });
        expect((await events()).slice(staleStart)).toContainEqual({ type: 'dragstart', trusted: true, target: 'catalog-drag' });
        await frame.getByTestId('poster-editor').evaluate(() => (window as any).uploadTest.session.apply([{ type: 'setBackground', pageId: 'page-1', background: '#112233' }]));
      } finally { await dragPage.mouse.up(); }
      await assertNativeDrag(staleStart, 'catalog-drag');
      const changed = await state(); expect(Object.keys(changed.elements)).toHaveLength(0); expect(changed.pages['page-1'].background).toBe('#112233');
      // An unrelated subsequent native text drag cannot reuse the previous catalog reference.
      await frame.getByTestId('poster-editor').evaluate(() => {
        const button = document.createElement('button'); button.id = 'external-drag'; button.textContent = 'Unrelated text'; button.draggable = true;
        button.style.cssText = 'position:fixed;left:8px;top:8px;z-index:9999';
        button.addEventListener('dragstart', event => event.dataTransfer!.setData('text/plain', 'unrelated'));
        document.body.appendChild(button);
      });
      const unrelatedStart = (await events()).length;
      await frame.locator('#external-drag').dragTo(target, { targetPosition: { x: 80, y: 80 } }); await assertNativeDrag(unrelatedStart, 'external-drag'); expect(await state()).toEqual(changed);
      // Cancelling over a non-canvas target leaves no reference for the next unrelated drag.
      const cancelStart = (await events()).length;
      await preset.dragTo(frame.locator('#external-drag')); await assertNativeDrag(cancelStart, 'catalog-drag'); expect(await state()).toEqual(changed);
      const afterCancel = (await events()).length;
      await frame.locator('#external-drag').dragTo(target, { targetPosition: { x: 80, y: 80 } }); await assertNativeDrag(afterCancel, 'external-drag'); expect(await state()).toEqual(changed);
      // Remove the real drag source while a drag is active, as a read-only transition does.
      await preset.scrollIntoViewIfNeeded(); const removalFrom = await preset.boundingBox(), removalTo = await target.boundingBox();
      const removalStart = (await events()).length;
      await dragPage.mouse.move(removalFrom!.x + removalFrom!.width / 2, removalFrom!.y + removalFrom!.height / 2); await dragPage.mouse.down();
      try {
        await dragPage.mouse.move(removalTo!.x + 80, removalTo!.y + 80, { steps: 12 });
        expect((await events()).slice(removalStart)).toContainEqual({ type: 'dragstart', trusted: true, target: 'catalog-drag' });
        await frame.getByTestId('poster-editor').evaluate(() => { const s = (window as any).uploadTest; s.session.readOnly = true; s.mount(); });
        await frame.locator('[data-editor-panel="resources"]').waitFor({ state: 'detached' });
      } finally { await dragPage.mouse.up(); }
      await frame.getByTestId('poster-editor').evaluate(() => { const s = (window as any).uploadTest; s.session.readOnly = false; s.mount(); });
      await frame.locator('[data-editor-panel="resources"]').waitFor();
      expect(await state()).toEqual(changed);
      // Only the OS file payload is simulated; all resource drag assertions above use trusted native events.
      await target.evaluate((node, bytes) => {
        const transfer = new DataTransfer(); transfer.items.add(new File([new Uint8Array(bytes)], 'external.jpg', { type: 'image/jpeg' }));
        node.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
      }, [...await photo()]);
      await frame.locator('[data-element-count="1"]').waitFor(); expect(Object.values((await state()).elements)).toMatchObject([{ type: 'image' }]);
      expect(errors).toEqual([]);
    } finally { await dragBrowser.close(); }
  }, 30000);
  it.each(['chromium', 'firefox', 'webkit'] as const)('inserts catalog SVGs directly but still confirms external color conversion in %s', async engine => {
    // Generate the external Display-P3 file in the existing Chromium fixture, so every engine receives identical profile metadata.
    const external = Buffer.from(await page.evaluate(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 40; canvas.height = 20;
      const context = canvas.getContext('2d', { colorSpace: 'display-p3' })!; context.fillStyle = '#ff0000'; context.fillRect(0, 0, 40, 20);
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!), 'image/png'));
      return [...new Uint8Array(await blob.arrayBuffer())];
    }));
    const type = { chromium, firefox, webkit }[engine];
    const catalogBrowser = await type.launch({ headless: true,
      ...(engine === 'firefox' && process.platform === 'win32' ? { executablePath: await realpath(type.executablePath()) } : {}) });
    try {
      const catalogPage = await catalogBrowser.newPage({ viewport: { width: 1800, height: 1100 } }), errors: string[] = [];
      catalogPage.on('pageerror', error => errors.push(error.message));
      await catalogPage.goto(origin); await catalogPage.getByTestId('poster-editor').waitFor(); await catalogPage.locator('.canvas-loading').waitFor({ state: 'hidden' });
      const snapshot = () => catalogPage.evaluate(() => {
        const s = (window as any).uploadTest.session;
        return { scene: s.scene, bytes: Object.fromEntries(Object.entries(s.bytes).map(([id, bytes]) => [id, [...bytes as Uint8Array]])) };
      });
      const before = await snapshot();
      // Upload compression preferences apply only to external files, not catalog art.
      await catalogPage.getByRole('button', { name: '上传', exact: true }).click();
      await catalogPage.getByLabel('上传前调整尺寸和压缩', { exact: true }).check();
      await catalogPage.getByRole('button', { name: '素材', exact: true }).click();
      await catalogPage.getByLabel('搜索素材', { exact: true }).fill('自然枝叶');
      await catalogPage.getByRole('button', { name: '添加素材 自然枝叶', exact: true }).click();
      await catalogPage.getByTestId('replace-image').waitFor();
      expect(await catalogPage.getByRole('dialog', { name: '上传图片处理' }).count()).toBe(0);
      const added = await snapshot(), asset = Object.values(added.scene.assets)[0] as any;
      expect(Object.values(added.scene.elements)).toHaveLength(1);
      expect(asset).toMatchObject({ mediaType: 'image/png', width: 480, height: 480 });
      expect(Object.values(added.bytes)[0].length).toBe(asset.byteLength);
      const pixels = await catalogPage.evaluate(async bytes => {
        const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
        const canvas = document.createElement('canvas'); canvas.width = 480; canvas.height = 480;
        const context = canvas.getContext('2d', { colorSpace: 'srgb' })!; context.drawImage(bitmap, 0, 0); bitmap.close();
        return [[0, 0], [238, 400]].map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]);
      }, Object.values(added.bytes)[0]);
      expect(pixels).toEqual([[0, 0, 0, 0], [49, 88, 75, 255]]);
      await catalogPage.getByRole('button', { name: '撤销', exact: true }).click(); expect((await snapshot()).scene).toEqual(before.scene);
      await catalogPage.getByRole('button', { name: '上传', exact: true }).click();
      await catalogPage.getByLabel('上传前调整尺寸和压缩', { exact: true }).uncheck();
      await catalogPage.getByTestId('image-upload').setInputFiles({ name: '自然枝叶.png', mimeType: 'image/png', buffer: external });
      const dialog = catalogPage.getByRole('dialog', { name: '上传图片处理' }); await dialog.waitFor();
      expect(await dialog.innerText()).toContain('自定义色彩描述');
      expect((await snapshot()).scene).toEqual(before.scene);
      await dialog.getByRole('button', { name: '取消', exact: true }).click(); expect((await snapshot()).scene).toEqual(before.scene);
      expect(errors).toEqual([]);
    } finally { await catalogBrowser.close(); }
  }, 30000);
  it('preserves verified JPEG bytes and undo restores the exact empty design', async () => {
    const original = await photo(), before = await contents(); await upload(original);
    await page.locator('[data-element-count="1"]').waitFor();
    const added = await contents(), asset = Object.values(added.scene.assets)[0] as any;
    expect(asset).toMatchObject({ mediaType: 'image/jpeg', width: 64, height: 48, byteLength: original.length });
    expect(Buffer.from(Object.values(added.bytes)[0])).toEqual(original);
    expect(await page.getByRole('dialog', { name: '上传图片处理' }).count()).toBe(0);
    await page.getByRole('button', { name: '撤销', exact: true }).click(); expect((await contents()).scene).toEqual(before.scene);
  });
  it('offers opt-in WebP compression without inserting until confirmed', async () => {
    await page.getByLabel('上传前调整尺寸和压缩', { exact: true }).check(); await upload(await photo());
    const dialog = page.getByRole('dialog', { name: '上传图片处理' }); await dialog.waitFor();
    expect(Object.keys((await contents()).scene.elements)).toHaveLength(0);
    await dialog.getByLabel('上传图片保存格式').selectOption('image/webp'); await dialog.getByLabel('上传图片质量').fill('70');
    await dialog.getByRole('button', { name: '按此设置添加图片' }).click(); await page.locator('[data-element-count="1"]').waitFor();
    expect(Object.values((await contents()).scene.assets)[0]).toMatchObject({ mediaType: 'image/webp', width: 64, height: 48 });
  });
  it('requires explicit orientation normalization and cancelling preserves the design', async () => {
    const before = await contents(); await upload(await photo(true));
    const dialog = page.getByRole('dialog', { name: '上传图片处理' }); await dialog.waitFor(); expect(await dialog.innerText()).toContain('方向');
    await dialog.getByRole('button', { name: '取消', exact: true }).click(); expect(await contents()).toEqual(before);
  });
  it('normalizes EXIF orientation only after confirmation', async () => {
    await upload(await photo(true)); const dialog = page.getByRole('dialog', { name: '上传图片处理' }); await dialog.waitFor();
    await dialog.getByRole('button', { name: '按此设置添加图片' }).click(); await page.locator('[data-element-count="1"]').waitFor();
    expect(Object.values((await contents()).scene.assets)[0]).toMatchObject({ mediaType: 'image/png', width: 48, height: 64 });
  });
  it('rejects a stale insertion after edits made while the choice is pending', async () => {
    await upload(await photo(true)); const dialog = page.getByRole('dialog', { name: '上传图片处理' }); await dialog.waitFor();
    await page.evaluate(() => (window as any).uploadTest.session.apply([{ type: 'setBackground', pageId: 'page-1', background: '#112233' }]));
    const edited = await contents(); await dialog.getByRole('button', { name: '按此设置添加图片' }).click();
    await page.locator('.notice').filter({ hasText: '图片处理期间设计、页面或选中图层已变化，请重新上传' }).waitFor(); expect(await contents()).toEqual(edited);
  });
  it('cancels the pending upload on a session replacement', async () => {
    await upload(await photo(true)); await page.getByRole('dialog', { name: '上传图片处理' }).waitFor();
    await page.evaluate(() => (window as any).uploadTest.replaceSession()); await page.getByRole('dialog', { name: '上传图片处理' }).waitFor({ state: 'hidden' });
    expect(Object.keys((await contents()).scene.elements)).toHaveLength(0); expect(Object.keys((await contents()).scene.assets)).toHaveLength(0);
  });
  it('rejects invalid input without offering a normalization workaround', async () => {
    const before = await contents(); await upload(Buffer.from('not an image'));
    await page.locator('.notice').waitFor(); expect(await page.getByRole('dialog').count()).toBe(0); expect(await contents()).toEqual(before);
  });
  it('downloads all explicitly accepted SVG batches in order and releases them', async () => {
    await page.evaluate(() => (window as any).uploadTest.batch()); const dialog = page.getByRole('dialog', { name: 'SVG 分批下载' }); await dialog.waitFor();
    expect(await page.evaluate(() => (window as any).uploadTest.downloads)).toEqual([]);
    await dialog.getByRole('button', { name: '下载全部 3 包' }).click(); await dialog.waitFor({ state: 'hidden' });
    const state = await page.evaluate(() => { const s = (window as any).uploadTest; return { downloads: s.downloads, sameBuffers: s.sameBuffers, released: s.released, result: s.result }; });
    expect(state.downloads).toEqual([1, 2, 3].map(n => ({ filename: `batch-${n}.zip`, bytes: [n, 2, 3, 4] })));
    expect(state.released).toBe(1); expect(state.result).toContain('已导出全部 3'); expect(state.sameBuffers).toEqual([true, true, true]);
  });
  it('keeps focus in the modal while every download control is disabled', async () => {
    await page.evaluate(() => {
      const before = document.createElement('button'), after = document.createElement('button'); before.textContent = 'Background before'; after.textContent = 'Background after';
      document.body.insertBefore(before, document.body.firstChild); document.body.appendChild(after); (window as any).uploadTest.batch(false, true);
    });
    const dialog = page.getByRole('dialog', { name: 'SVG 分批下载' }); await dialog.waitFor();
    await dialog.getByRole('button', { name: '下载全部 3 包' }).click();
    expect(await dialog.getByRole('button', { name: '下载全部 3 包' }).isDisabled()).toBe(true);
    for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Escape']) {
      await page.keyboard.press(key); expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
    }
    await page.evaluate(() => (window as any).uploadTest.resume()); await dialog.waitFor({ state: 'hidden' });
    expect(await page.evaluate(() => (window as any).uploadTest.downloads.length)).toBe(3);
  });
  it('reports the exact completed batch count on Host download failure', async () => {
    await page.evaluate(() => (window as any).uploadTest.batch(true)); const dialog = page.getByRole('dialog', { name: 'SVG 分批下载' }); await dialog.waitFor();
    await dialog.getByRole('button', { name: '下载全部 3 包' }).click(); await dialog.waitFor({ state: 'hidden' });
    const state = await page.evaluate(() => { const s = (window as any).uploadTest; return { downloads: s.downloads, released: s.released, result: s.result }; });
    expect(state.downloads).toHaveLength(1); expect(state.released).toBe(1); expect(state.result).toContain('已下载 1/3 包，剩余 2 包未完成'); expect(state.result).toContain('Host download failed');
  });
  it('releases a cancelled plan without generating or downloading any package', async () => {
    await page.evaluate(() => (window as any).uploadTest.batch()); const dialog = page.getByRole('dialog', { name: 'SVG 分批下载' }); await dialog.waitFor();
    await dialog.getByRole('button', { name: '取消', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    expect(await page.evaluate(() => { const s = (window as any).uploadTest; return { downloads: s.downloads, generated: s.generated, released: s.released }; })).toEqual({ downloads: [], generated: [], released: 1 });
  });
  it.each([1, 2])('rejects regeneration failure in package %s and reports completed and remaining packages exactly', async failing => {
    await page.evaluate(n => (window as any).uploadTest.batch(false, false, `generation-fail-${n}`), failing);
    const dialog = page.getByRole('dialog', { name: 'SVG 分批下载' }); await dialog.waitFor(); await dialog.getByRole('button', { name: '下载全部 3 包' }).click(); await dialog.waitFor({ state: 'hidden' });
    const state = await page.evaluate(() => { const s = (window as any).uploadTest; return { downloads: s.downloads, released: s.released, result: s.result }; });
    expect(state.downloads).toHaveLength(failing - 1); expect(state.released).toBe(1);
    expect(state.result).toContain(`已下载 ${failing - 1}/3 包，剩余 ${4 - failing} 包未完成`); expect(state.result).toContain('与预检结果不一致');
  });
  it('releases an unmounted plan during async generation and prevents the late Host download', async () => {
    await page.evaluate(() => (window as any).uploadTest.batch(false, false, 'generation-hold'));
    const dialog = page.getByRole('dialog', { name: 'SVG 分批下载' }); await dialog.waitFor(); await dialog.getByRole('button', { name: '下载全部 3 包' }).click();
    await page.waitForFunction(() => !!(window as any).uploadTest.resumeGenerate);
    await page.evaluate(() => (window as any).uploadTest.unmount()); await dialog.waitFor({ state: 'hidden' });
    expect(await page.evaluate(() => (window as any).uploadTest.released)).toBe(1);
    await page.evaluate(async () => { const s = (window as any).uploadTest; s.resumeGenerate(); await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(await page.evaluate(() => { const s = (window as any).uploadTest; return { downloads: s.downloads, generated: s.generated, released: s.released, result: s.result }; })).toEqual({ downloads: [], generated: [1], released: 1, result: '' });
  });
});
