import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { create as createFont } from 'fontkit';
import { chromium, type Browser, type Page } from 'playwright';
import type { LocalAssetBytes, PosterDraftScene } from '../../packages/doctype-poster/src/index.js';
import type { PagePreviewProps } from '../../packages/view-poster/src/page-preview.js';
import { readTextRuntime } from '../../scripts/build-text-runtime.js';

interface PreviewFixture { scene: PosterDraftScene; bytes: LocalAssetBytes }
interface PreviewProbe { created: number; destroyed: number; active: number; maximum: number; commits: number; fontCopies: number }
declare global {
  interface Window {
    migratePreviewV3: typeof import('../../packages/doctype-poster/src/index.js').migratePosterSceneToV3;
    previewApi: typeof import('../../packages/view-poster/src/page-preview.js');
    previewResources: typeof import('../../packages/view-poster/src/page-resources.js');
    previewCache: typeof import('../../packages/view-poster/src/page-preview-cache.js');
    previewFontResources: typeof import('../../packages/view-poster/src/font-resources.js');
    previewV4TextResources: typeof import('../../packages/view-poster/src/v4-text-resources.js');
    makePreviewFixture(images?: boolean): PreviewFixture;
    makeV4PreviewFixture(userFont?: boolean): Promise<PreviewFixture>;
    previewProbe: PreviewProbe;
    previewProps: PagePreviewProps | null;
    previewFault: 'none' | 'render';
    previewDecodeStarted: boolean;
    releasePreviewDecode(): void;
    releasePreviewQueue(): void;
    previewDisplayedSources: string[];
    renderPreview(props: PagePreviewProps): void;
    unmountPreview(): void;
  }
}

describe('semantic page previews in Chromium', () => {
  let server: Server | undefined, browser: Browser | undefined, page: Page, origin: string;
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    const fontBytes = await readFile(resolve(root, 'packages/view-poster/assets/fonts/DMSans-Regular.ttf'));
    const built = await build({ absWorkingDir: root, stdin: { contents: `
      import React from 'react'; import {createRoot} from 'react-dom/client';
      import Konva from 'konva';
      import * as previews from './packages/view-poster/src/page-preview.tsx';
      import * as resources from './packages/view-poster/src/page-resources.ts';
      import * as cache from './packages/view-poster/src/page-preview-cache.ts';
      import * as fonts from './packages/view-poster/src/font-resources.ts';
      import * as v4Text from './packages/view-poster/src/v4-text-resources.ts';
      import {initialPosterScene, elementBase, builtinFontsForVersion, migratePosterSceneToV3, migratePosterSceneToV4} from '@unidocs/doctype-poster';
      window.migratePreviewV3=migratePosterSceneToV3;
      window.previewApi=previews;window.previewResources=resources;window.previewCache=cache;window.previewFontResources=fonts;window.previewFault='none';
      window.previewV4TextResources=v4Text;
      window.previewProbe={created:0,destroyed:0,active:0,maximum:0,commits:0,fontCopies:0};
      // Observe real source ownership at the font admission boundary. No font,
      // layout, image, or resource result is replaced by this diagnostic counter.
      const sourceSlice=Uint8Array.prototype.slice;
      Uint8Array.prototype.slice=function(...args){if(this.byteLength===${fontBytes.length})window.previewProbe.fontCopies++;return sourceSlice.apply(this,args);};
      const NativeStage=Konva.Stage,activeStages=new WeakSet();
      Konva.Stage=class extends NativeStage {
        constructor(config){super(config);activeStages.add(this);const probe=window.previewProbe;probe.created++;probe.active++;probe.maximum=Math.max(probe.maximum,probe.active);}
        destroy(){if(activeStages.delete(this)){window.previewProbe.destroyed++;window.previewProbe.active--;}return super.destroy();}
        toCanvas(config){if(window.previewFault==='render'){window.previewFault='none';throw new Error('Injected preview render failure');}return super.toCanvas(config);}
      };
      window.makePreviewFixture=(images=false)=>{
        const scene=initialPosterScene(2),bytes={};scene.pageSize={width:160,height:100};
        scene.pages['page-1']={name:'First',background:'#ffffff',childIds:['first-shape']};
        scene.pages['page-2']={name:'Second',background:'#eeeeee',childIds:['second-shape']};scene.pageOrder.push('page-2');
        for(const [index,id] of ['first-shape','second-shape'].entries())scene.elements[id]={...elementBase(id,40,40,10,10),type:'shape',kind:'rect',fill:index?'#0000ee':'#ee0000',stroke:'transparent',strokeWidth:0,cornerRadius:0};
        if(images)for(let index=0;index<2;index++){
          const canvas=document.createElement('canvas');canvas.width=4;canvas.height=4;const context=canvas.getContext('2d');
          context.fillStyle=index?'#448800':'#884400';context.fillRect(0,0,4,4);
          const content=Uint8Array.from(atob(canvas.toDataURL('image/png').split(',')[1]),character=>character.charCodeAt(0)),assetId='asset-'+index,id='image-'+index;
          bytes[assetId]=content;scene.assets[assetId]={width:4,height:4,mediaType:'image/png',byteLength:content.length};
          scene.elements[id]={...elementBase(id,16,16,100,40),type:'image',assetId,fit:'cover',crop:{x:0,y:0,width:1,height:1}};
          scene.pages['page-'+(index+1)].childIds.push(id);
        }
        return {scene,bytes};
      };
      window.makeV4PreviewFixture=async(userFont=false)=>{
        const fixture=window.makePreviewFixture(),legacy=fixture.scene,bytes=fixture.bytes;
        legacy.fonts['dm-regular']=builtinFontsForVersion(legacy.schemaVersion)['dm-regular'];
        legacy.elements.title={...elementBase('Title',140,32,10,60),type:'text',text:'Poster',fontId:'dm-regular',fontSize:20,fill:'#112233',lineHeight:1.2,letterSpacing:0,align:'left',verticalAlign:'top'};
        legacy.pages['page-1'].childIds.push('title');
        const scene=migratePosterSceneToV4(legacy);
        if(userFont){
          const prepared=await v4Text.prepareFontSource(await fonts.readBuiltinFontBytes('dm-regular'));
          scene.fontSources['uploaded-source']=prepared.metadata;bytes['uploaded-source']=prepared.sourceBytes;
          scene.fonts['uploaded-dm']={...prepared.instance,sourceId:'uploaded-source'};
          scene.elements.title.defaultStyle.fontId='uploaded-dm';for(const run of scene.elements.title.runs)run.style.fontId='uploaded-dm';
        }
        return {scene,bytes};
      };
      const container=document.createElement('div');document.body.append(container);const root=createRoot(container);
      function PreviewRoot(props){React.useLayoutEffect(()=>{window.previewProbe.commits++;});return React.createElement(previews.PagePreview,props);}
      window.previewProps=null;window.renderPreview=props=>{window.previewProps=props;root.render(React.createElement(PreviewRoot,props));};
      window.unmountPreview=()=>root.unmount();
    `, sourcefile: 'page-preview-test.tsx', resolveDir: root }, bundle: true, write: false, platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    const font = createFont(fontBytes);
    if (!('characterSet' in font)) throw new Error('Expected a single font');
    const fontModule = `export const base64=${JSON.stringify(fontBytes.toString('base64'))};export const characters=${JSON.stringify(font.characterSet)};`;
    const runtimeModule = `export const modules=${JSON.stringify(Object.fromEntries((await readTextRuntime(root)).map(record => [record.id, record.bytes.toString('base64')])))};`;
    server = createServer((request, response) => {
      if (request.url === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><script type="module" src="/test.js"></script>'); return; }
      if (request.url === '/test.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(built.outputFiles[0].contents); return; }
      if (request.url?.startsWith('/font-dm-regular.mjs')) { response.setHeader('Content-Type', 'text/javascript'); response.end(fontModule); return; }
      if (request.url?.startsWith('/text-runtime.mjs')) { response.setHeader('Content-Type', 'text/javascript'); response.end(runtimeModule); return; }
      response.statusCode = 404; response.end();
    });
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 60000);
  beforeEach(async () => { page = await browser!.newPage(); await page.goto(origin); await page.waitForFunction(() => !!window.previewApi); });
  afterEach(async () => { await page?.close(); });
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server!.close(() => done())); });

  async function waitForPreview(created: number, src?: string) {
    await page.waitForFunction(({ created, src }) => {
      const image = document.querySelector<HTMLImageElement>('img.page-preview');
      return window.previewProbe.created === created && image?.complete && image.naturalWidth > 0 && (src === undefined || image.src === src);
    }, { created, src });
  }
  async function samplePreview() {
    return page.evaluate(() => {
      const image = document.querySelector<HTMLImageElement>('img.page-preview')!, canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
      return { src: image.src, first: [...context.getImageData(30, 30, 1, 1).data], moved: [...context.getImageData(80, 30, 1, 1).data], photo: [...context.getImageData(108, 48, 1, 1).data], probe: { ...window.previewProbe }, cache: window.previewCache.previewCacheUsage() };
    });
  }

  it('uses each v3 page size in preview keys and pixels while ignoring unrelated/default size edits', async () => {
    const keys = await page.evaluate(() => {
      const fixture = window.makePreviewFixture(), scene = window.migratePreviewV3(fixture.scene), bytes = fixture.bytes;
      scene.pageSize = { width: 900, height: 900 }; scene.pages['page-2'].size = { width: 240, height: 120 };
      const key = () => window.previewApi.pagePreviewKey(scene, bytes, 'page-1', 80), before = key();
      scene.pageSize.height = 1000; const changedDefault = key(); scene.pages['page-2'].size.width = 300; const changedOther = key();
      scene.pages['page-1'].size.height = 200; const changedCurrent = key(); window.renderPreview({ scene, bytes, width: 80 });
      return { before, changedDefault, changedOther, changedCurrent };
    });
    expect(keys.changedDefault).toBe(keys.before); expect(keys.changedOther).toBe(keys.before); expect(keys.changedCurrent).not.toBe(keys.before);
    await waitForPreview(1);
    expect(await page.locator('img.page-preview').evaluate(image => ({ width: (image as HTMLImageElement).naturalWidth, height: (image as HTMLImageElement).naturalHeight }))).toEqual({ width: 160, height: 200 });
  });
  async function pauseNextImageDecode() {
    await page.evaluate(() => {
      const native = HTMLImageElement.prototype.decode;
      const gate = new Promise<void>(resolve => { window.releasePreviewDecode = resolve; });
      window.previewDecodeStarted = false;
      HTMLImageElement.prototype.decode = function () {
        HTMLImageElement.prototype.decode = native; window.previewDecodeStarted = true;
        return gate.then(() => native.call(this));
      };
    });
  }

  it('keys actual page content while ignoring other pages and equal object copies', async () => {
    const result = await page.evaluate(() => {
      const api = window.previewApi, { scene, bytes } = window.makePreviewFixture(true), key = () => api.pagePreviewKey(scene, bytes, 'page-1', 80);
      const initial = key(), copied = api.pagePreviewKey(structuredClone(scene), structuredClone(bytes), 'page-1', 80);
      scene.elements['second-shape'].transform[4] += 20; scene.pages['page-2'].background = '#112233'; bytes['asset-1'][0] ^= 1;
      const otherPage = key(); scene.elements['first-shape'].transform[4] += 20;
      const transform = key(); scene.elements['first-shape'].transform[4] -= 20;
      bytes['asset-0'][bytes['asset-0'].length - 1] ^= 1; const mutatedBytes = key(); bytes['asset-0'][bytes['asset-0'].length - 1] ^= 1;
      const restored = key(), previewWidth = api.pagePreviewKey(scene, bytes, 'page-1', 81);
      scene.pageSize.height += 10; const pageSize = key(); scene.pageSize.height -= 10;
      const template = api.pagePreviewKey(scene, bytes, 'page-1', 80, 'different-template');
      window.previewResources.releaseUnusedPageResources();
      return { initial, copied, otherPage, transform, mutatedBytes, restored, previewWidth, pageSize, template, usage: window.previewResources.resourceUsage() };
    });
    expect(result.copied).toBe(result.initial); expect(result.otherPage).toBe(result.initial); expect(result.restored).toBe(result.initial);
    for (const key of [result.transform, result.mutatedBytes, result.previewWidth, result.pageSize, result.template]) expect(key).not.toBe(result.initial);
    expect(result.usage.sourceBytes).toBe(0);
  });

  it('runs one preview at a time and removes a cancelled queued job before it starts', async () => {
    const result = await page.evaluate(async () => {
      const api = window.previewApi, cancelled = new AbortController(), order: string[] = []; let active = 0, maximum = 0, releaseFirst!: () => void;
      const gate = new Promise<void>(resolve => { releaseFirst = resolve; });
      const run = async (id: string, wait?: Promise<void>) => { active++; maximum = Math.max(maximum, active); order.push(id); try { await wait; } finally { active--; } };
      const first = api.schedulePagePreview(new AbortController().signal, () => run('first', gate));
      const second = api.schedulePagePreview(cancelled.signal, () => run('cancelled')).catch(error => (error as Error).name);
      const third = api.schedulePagePreview(new AbortController().signal, () => run('third'));
      const beforeRelease = [...order]; cancelled.abort(); releaseFirst();
      const outcomes = await Promise.all([first, second, third]);
      return { order, beforeRelease, maximum, active, cancelledName: outcomes[1] };
    });
    expect(result).toEqual({ order: ['first', 'third'], beforeRelease: ['first'], maximum: 1, active: 0, cancelledName: 'AbortError' });
  });

  it('continues the queue after an asynchronous failure and rejects an already aborted request', async () => {
    const result = await page.evaluate(async () => {
      const api = window.previewApi, controller = new AbortController(), order: string[] = []; controller.abort();
      let preAborted = ''; try { await api.schedulePagePreview(controller.signal, async () => { order.push('pre-aborted'); }); } catch (error) { preAborted = (error as Error).name; }
      const failed = api.schedulePagePreview(new AbortController().signal, async () => { order.push('failed'); await Promise.resolve(); throw new Error('Injected preview failure'); });
      const next = api.schedulePagePreview(new AbortController().signal, async () => { order.push('next'); });
      const results = await Promise.allSettled([failed, next]);
      return { preAborted, order, statuses: results.map(result => result.status), error: results[0].status === 'rejected' ? String(results[0].reason) : '' };
    });
    expect(result.preAborted).toBe('AbortError'); expect(result.order).toEqual(['failed', 'next']);
    expect(result.statuses).toEqual(['rejected', 'fulfilled']); expect(result.error).toContain('Injected preview failure');
  });

  it('renders actual pixels and rebuilds only when the displayed page changes', async () => {
    await page.evaluate(() => { const { scene, bytes } = window.makePreviewFixture(); window.renderPreview({ scene, bytes, pageId: 'page-1', width: 80 }); });
    await page.waitForFunction(() => { const image = document.querySelector<HTMLImageElement>('img.page-preview'); return image?.complete && image.naturalWidth > 0; });
    const first = await page.evaluate(() => {
      const image = document.querySelector<HTMLImageElement>('img.page-preview')!, canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
      return { dimensions: [image.naturalWidth, image.naturalHeight], red: [...context.getImageData(30, 30, 1, 1).data], background: [...context.getImageData(150, 90, 1, 1).data], src: image.src, probe: { ...window.previewProbe } };
    });
    expect(first.dimensions).toEqual([160, 100]); expect(first.red[0]).toBeGreaterThan(230); expect(first.red[1]).toBeLessThan(8); expect(first.red[2]).toBeLessThan(8); expect(first.red[3]).toBe(255);
    expect(first.background).toEqual([255, 255, 255, 255]); expect(first.probe.created).toBe(1); expect(first.probe.destroyed).toBe(1); expect(first.probe.active).toBe(0);
    await page.evaluate(() => {
      const previous = window.previewProps!, scene = structuredClone(previous.scene); scene.elements['second-shape'].transform[4] += 30;
      window.renderPreview({ ...previous, scene, bytes: structuredClone(previous.bytes) });
    });
    await page.waitForFunction(() => window.previewProbe.commits === 2);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const unchanged = await page.evaluate(() => ({ src: document.querySelector<HTMLImageElement>('img.page-preview')!.src, probe: { ...window.previewProbe } }));
    expect(unchanged.src).toBe(first.src); expect(unchanged.probe.created).toBe(1);
    await page.evaluate(() => { const props = window.previewProps!; props.scene.elements['first-shape'].transform[4] += 50; window.renderPreview(props); });
    await page.waitForFunction(() => { const image = document.querySelector<HTMLImageElement>('img.page-preview'); return window.previewProbe.created === 2 && image?.complete && image.naturalWidth > 0; });
    const changed = await page.evaluate(() => {
      const src = document.querySelector<HTMLImageElement>('img.page-preview')!.src; window.unmountPreview(); window.previewResources.releaseUnusedPageResources();
      return { src, probe: { ...window.previewProbe }, usage: window.previewResources.resourceUsage() };
    });
    expect(changed.src).not.toBe(first.src); expect(changed.probe).toMatchObject({ created: 2, destroyed: 2, active: 0, maximum: 1 });
    expect(changed.usage).toMatchObject({ scratchPixels: 0, reservedPixels: 0, retainedPixels: 0, sourceBytes: 0, pinnedEntries: 0 });
  });

  it('reuses completed Undo and Redo pixels across equal copies and in-place scene edits', async () => {
    await page.evaluate(() => { const { scene, bytes } = window.makePreviewFixture(); window.renderPreview({ scene, bytes, pageId: 'page-1', width: 80 }); });
    await waitForPreview(1); const initial = await samplePreview();
    await page.evaluate(() => { const props = window.previewProps!, scene = structuredClone(props.scene); scene.elements['first-shape'].transform[4] += 50; window.renderPreview({ ...props, scene }); });
    await waitForPreview(2); const moved = await samplePreview();
    expect(initial.first[0]).toBeGreaterThan(230); expect(initial.first[1]).toBeLessThan(8); expect(initial.moved).toEqual([255, 255, 255, 255]);
    expect(moved.first).toEqual([255, 255, 255, 255]); expect(moved.moved[0]).toBeGreaterThan(230); expect(moved.moved[1]).toBeLessThan(8);
    await page.evaluate(() => { const props = window.previewProps!; props.scene.elements['first-shape'].transform[4] -= 50; window.renderPreview(props); });
    await waitForPreview(2, initial.src); const undone = await samplePreview();
    await page.evaluate(() => { const props = window.previewProps!, scene = structuredClone(props.scene); scene.elements['first-shape'].transform[4] += 50; window.renderPreview({ ...props, scene }); });
    await waitForPreview(2, moved.src); const redone = await samplePreview();
    expect(undone.first).toEqual(initial.first); expect(undone.moved).toEqual(initial.moved);
    expect(redone.first).toEqual(moved.first); expect(redone.moved).toEqual(moved.moved);
    expect(redone.probe).toMatchObject({ created: 2, destroyed: 2, active: 0, maximum: 1 }); expect(redone.cache.entries).toBe(2);
    const released = await page.evaluate(() => { window.unmountPreview(); window.previewResources.releaseUnusedPageResources(); return { cache: window.previewCache.previewCacheUsage(), resources: window.previewResources.resourceUsage() }; });
    expect(released.cache).toEqual({ entries: 0, stringBytes: 0, outputPixels: 0, consumers: 0 });
    expect(released.resources).toMatchObject({ scratchPixels: 0, reservedPixels: 0, retainedPixels: 0, sourceBytes: 0, pinnedEntries: 0 });
  });

  it('detects equal-length in-place image byte changes and reuses restored image content', async () => {
    const sizes = await page.evaluate(() => { const { scene, bytes } = window.makePreviewFixture(true); window.renderPreview({ scene, bytes, pageId: 'page-1', width: 80 }); return [bytes['asset-0'].length, bytes['asset-1'].length]; });
    expect(sizes[0]).toBe(sizes[1]);
    await waitForPreview(1); const original = await samplePreview();
    const originalBytes = await page.evaluate(() => [...window.previewProps!.bytes!['asset-0']]);
    await page.evaluate(() => { const props = window.previewProps!; props.bytes!['asset-0'].set(props.bytes!['asset-1']); window.renderPreview(props); });
    await waitForPreview(2); const changed = await samplePreview();
    expect(original.photo[0]).toBeGreaterThan(120); expect(changed.photo[0]).toBeLessThan(80); expect(changed.photo[1]).toBeGreaterThan(120); expect(changed.src).not.toBe(original.src);
    await page.evaluate(content => { const props = window.previewProps!; props.bytes!['asset-0'].set(content); window.renderPreview({ ...props, scene: structuredClone(props.scene) }); }, originalBytes);
    await waitForPreview(2, original.src); expect((await samplePreview()).photo).toEqual(original.photo);
    expect(await page.evaluate(() => window.previewResources.resourceUsage())).toMatchObject({ pinnedEntries: 0, reservedPixels: 0, scratchPixels: 0 });
  });

  it('reuses verified v4 Undo/Redo pixels before font admission and still misses an advanced layout generation', async () => {
    await page.evaluate(async () => { const { scene, bytes } = await window.makeV4PreviewFixture(); window.renderPreview({ scene, bytes, width: 80 }); });
    await waitForPreview(1); const initial = await samplePreview();
    expect(initial.probe.fontCopies).toBeGreaterThan(0);
    await page.evaluate(() => { const props = window.previewProps!, scene = structuredClone(props.scene); scene.elements['first-shape'].transform[4] += 50; window.renderPreview({ ...props, scene }); });
    await waitForPreview(2); const moved = await samplePreview();
    expect(moved.probe.fontCopies).toBeGreaterThan(initial.probe.fontCopies);
    await page.evaluate(() => { const props = window.previewProps!; props.scene.elements['first-shape'].transform[4] -= 50; window.renderPreview(props); });
    await waitForPreview(2, initial.src); const undone = await samplePreview();
    await page.evaluate(() => { const props = window.previewProps!, scene = structuredClone(props.scene); scene.elements['first-shape'].transform[4] += 50; window.renderPreview({ ...props, scene }); });
    await waitForPreview(2, moved.src); const redone = await samplePreview();
    expect(undone.first).toEqual(initial.first); expect(redone.moved).toEqual(moved.moved);
    expect(undone.probe.fontCopies).toBe(moved.probe.fontCopies); expect(redone.probe.fontCopies).toBe(moved.probe.fontCopies);
    const changedGeneration = await page.evaluate(async () => {
      const api = window.previewV4TextResources, before = api.v4TextReadyVersion(), props = window.previewProps!, scene = structuredClone(props.scene);
      if (scene.schemaVersion !== 4 || scene.elements.title.type !== 'text') throw new Error('Expected v4 text');
      scene.elements.title.text = 'Canvas';
      const resources = await api.prepareV4TextResources(scene, props.bytes!, 'page-1'); resources.release();
      return { before, after: api.v4TextReadyVersion(), copies: window.previewProbe.fontCopies, faces: document.fonts.size };
    });
    expect(changedGeneration.after).toBeGreaterThan(changedGeneration.before); expect(changedGeneration.faces).toBe(0);
    await page.evaluate(() => { const props = window.previewProps!, scene = structuredClone(props.scene); scene.elements['first-shape'].transform[4] -= 50; window.renderPreview({ ...props, scene }); });
    await waitForPreview(3, initial.src);
    expect((await samplePreview()).probe.fontCopies).toBeGreaterThan(changedGeneration.copies);
  });

  it('rejects same-length in-place uploaded font mutations before reusing v4 cached pixels', async () => {
    await page.evaluate(async () => { const { scene, bytes } = await window.makeV4PreviewFixture(true); window.renderPreview({ scene, bytes, width: 80 }); });
    await waitForPreview(1); const initial = await samplePreview();
    await page.evaluate(() => { const props = window.previewProps!, bytes = props.bytes!['uploaded-source']; bytes[bytes.length - 1] ^= 1; window.renderPreview(props); });
    await page.waitForFunction(() => document.querySelector('.page-preview-error')?.getAttribute('title')?.includes('字体来源字节'));
    const failed = await page.evaluate(() => ({ image: !!document.querySelector('img.page-preview'), copies: window.previewProbe.fontCopies, created: window.previewProbe.created }));
    expect(failed.image).toBe(false); expect(failed.created).toBe(1); expect(failed.copies).toBeGreaterThan(initial.probe.fontCopies);
    await page.evaluate(() => { const props = window.previewProps!, bytes = props.bytes!['uploaded-source']; bytes[bytes.length - 1] ^= 1; window.renderPreview(props); });
    await waitForPreview(1, initial.src);
    expect((await samplePreview()).probe.fontCopies).toBe(failed.copies);
    expect(await page.evaluate(() => window.previewResources.resourceUsage())).toMatchObject({ pinnedEntries: 0, reservedPixels: 0, scratchPixels: 0 });
  });

  it.each(['scene', 'bytes'] as const)('rechecks %s after queuing before a successful cache hit', async kind => {
    await page.evaluate(() => { const { scene, bytes } = window.makePreviewFixture(true); window.renderPreview({ scene, bytes, width: 80 }); });
    await waitForPreview(1); const initial = await samplePreview();
    await page.evaluate(() => { const props = window.previewProps!, scene = structuredClone(props.scene); scene.elements['first-shape'].transform[4] += 50; window.renderPreview({ ...props, scene }); });
    await waitForPreview(2); const moved = await samplePreview();
    await page.evaluate(() => {
      void window.previewApi.schedulePagePreview(new AbortController().signal, () => new Promise<void>(resolve => { window.releasePreviewQueue = resolve; }));
      const props = window.previewProps!, scene = structuredClone(props.scene); scene.elements['first-shape'].transform[4] -= 50; window.renderPreview({ ...props, scene });
    });
    await page.waitForFunction(() => !!document.querySelector('.page-preview-loading'));
    await page.evaluate(kind => {
      const props = window.previewProps!;
      if (kind === 'scene') props.scene.elements['first-shape'].transform[4] += 50;
      else props.bytes!['asset-0'].set(props.bytes!['asset-1']);
      window.previewDisplayedSources = [];
      new MutationObserver(() => { const image = document.querySelector<HTMLImageElement>('img.page-preview'); if (image) window.previewDisplayedSources.push(image.src); }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
      window.releasePreviewQueue();
    }, kind);
    await waitForPreview(kind === 'scene' ? 2 : 3, kind === 'scene' ? moved.src : undefined);
    const current = await samplePreview();
    expect(await page.evaluate(() => window.previewDisplayedSources)).not.toContain(initial.src);
    if (kind === 'scene') expect(current.first).toEqual([255, 255, 255, 255]);
    else { expect(current.photo[0]).toBeLessThan(80); expect(current.photo[1]).toBeGreaterThan(120); }
  });

  it('invalidates cached success on every boolean retry transition and exposes render failure', async () => {
    await page.evaluate(() => { const { scene, bytes } = window.makePreviewFixture(); window.renderPreview({ scene, bytes, width: 80, retryKey: false }); });
    await waitForPreview(1);
    await page.evaluate(() => { window.previewFault = 'render'; window.renderPreview({ ...window.previewProps!, retryKey: true }); });
    await page.waitForFunction(() => document.querySelector('.page-preview-error')?.getAttribute('title')?.includes('Injected preview render failure'));
    expect(await page.evaluate(() => ({ image: !!document.querySelector('img.page-preview'), cache: window.previewCache.previewCacheUsage(), probe: window.previewProbe }))).toMatchObject({ image: false, cache: { entries: 0 }, probe: { created: 2, destroyed: 2, active: 0 } });
    await page.evaluate(() => window.renderPreview({ ...window.previewProps!, retryKey: false }));
    await waitForPreview(3);
    await page.evaluate(() => window.renderPreview({ ...window.previewProps!, retryKey: true }));
    await waitForPreview(4);
    expect(await page.evaluate(() => window.previewCache.previewCacheUsage())).toMatchObject({ entries: 1, outputPixels: 16000 });
  });

  it('exposes resource acquisition failure without redisplaying a previous successful image', async () => {
    await page.evaluate(() => { const { scene, bytes } = window.makePreviewFixture(true); window.renderPreview({ scene, bytes, width: 80 }); });
    await waitForPreview(1);
    const failedKey = await page.evaluate(() => {
      window.previewResources.releaseUnusedPageResources();
      const native = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = function () { HTMLImageElement.prototype.decode = native; return Promise.reject(new Error('Injected image decode failure')); };
      const props = window.previewProps!, key = window.previewApi.pagePreviewKey(props.scene, props.bytes!, 'page-1', 80);
      window.renderPreview({ ...props, retryKey: 1 }); return key;
    });
    await page.waitForFunction(() => document.querySelector('.page-preview-error')?.getAttribute('title') === 'Injected image decode failure');
    const failed = await page.evaluate(key => ({ image: !!document.querySelector('img.page-preview'), created: window.previewProbe.created, cached: window.previewCache.getCachedPagePreview(key, window.previewResources.pageResourceKey(window.previewProps!.scene, window.previewProps!.bytes!, 'page-1'), 0), resources: window.previewResources.resourceUsage() }), failedKey);
    expect(failed).toMatchObject({ image: false, created: 1, cached: undefined, resources: { pinnedEntries: 0, reservedPixels: 0, scratchPixels: 0 } });
    await page.evaluate(() => window.renderPreview({ ...window.previewProps!, retryKey: 2 }));
    await waitForPreview(2);
  });

  it('misses earlier success after the font readiness version advances', async () => {
    await page.evaluate(() => { const { scene, bytes } = window.makePreviewFixture(); window.renderPreview({ scene, bytes, width: 80 }); });
    await waitForPreview(1); const original = await samplePreview();
    await page.evaluate(async () => {
      const { scene } = window.makePreviewFixture();
      scene.elements['first-shape'] = { ...scene.elements['first-shape'], type: 'text', text: 'A', fontId: 'dm-regular', fontSize: 24, fill: '#112233', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' };
      await window.previewFontResources.preparePageFonts(scene, 'page-1');
      const props = window.previewProps!, next = structuredClone(props.scene); next.elements['first-shape'].transform[4] += 50; window.renderPreview({ ...props, scene: next });
    });
    await waitForPreview(2);
    await page.evaluate(() => { const props = window.previewProps!, scene = structuredClone(props.scene); scene.elements['first-shape'].transform[4] -= 50; window.renderPreview({ ...props, scene }); });
    await waitForPreview(3, original.src);
    expect(await page.evaluate(() => window.previewFontResources.fontReadyVersion())).toBe(1);
  });

  it.each(['scene', 'bytes'] as const)('rejects a stale request after %s mutation during acquisition and only caches the new state', async kind => {
    await pauseNextImageDecode();
    const requested = await page.evaluate(() => {
      const { scene, bytes } = window.makePreviewFixture(true);
      const key = window.previewApi.pagePreviewKey(scene, bytes, 'page-1', 80), resourceKey = window.previewResources.pageResourceKey(scene, bytes, 'page-1');
      window.renderPreview({ scene, bytes, width: 80 }); return { key, resourceKey, originalBytes: [...bytes['asset-0']], replacementLength: bytes['asset-1'].length };
    });
    expect(requested.originalBytes.length).toBe(requested.replacementLength);
    await page.waitForFunction(() => window.previewDecodeStarted);
    await page.evaluate(kind => {
      const props = window.previewProps!;
      if (kind === 'scene') props.scene.elements['first-shape'].transform[4] += 50;
      else props.bytes!['asset-0'].set(props.bytes!['asset-1']);
      window.releasePreviewDecode();
    }, kind);
    // Publishing the explicit stale-input error triggers a new React render.
    // That new request may render the now-current input, but the original key
    // must never name pixels rendered from the mutated scene or an old lease.
    await waitForPreview(1); const current = await samplePreview();
    if (kind === 'scene') { expect(current.first).toEqual([255, 255, 255, 255]); expect(current.moved[1]).toBeLessThan(8); }
    else { expect(current.first[1]).toBeLessThan(8); expect(current.photo[0]).toBeLessThan(80); expect(current.photo[1]).toBeGreaterThan(120); }
    expect(await page.evaluate(({ key, resourceKey }) => window.previewCache.getCachedPagePreview(key, resourceKey, 0), requested)).toBeUndefined();
    expect(current.cache.entries).toBe(1);
    expect(await page.evaluate(() => window.previewResources.resourceUsage())).toMatchObject({ pinnedEntries: 0, reservedPixels: 0, scratchPixels: 0 });
    await page.evaluate(({ kind, originalBytes }) => {
      const props = window.previewProps!;
      if (kind === 'scene') props.scene.elements['first-shape'].transform[4] -= 50;
      else props.bytes!['asset-0'].set(originalBytes);
      window.renderPreview({ ...props, retryKey: 1 });
    }, { kind, originalBytes: requested.originalBytes });
    await waitForPreview(2);
  });

  it('does not publish or cache a cancelled acquisition after the next preview completes', async () => {
    await pauseNextImageDecode();
    await page.evaluate(() => { const { scene, bytes } = window.makePreviewFixture(true); window.renderPreview({ scene, bytes, width: 80 }); });
    await page.waitForFunction(() => window.previewDecodeStarted);
    await page.evaluate(() => { const { scene, bytes } = window.makePreviewFixture(); scene.elements['first-shape'].transform[4] += 50; window.renderPreview({ scene, bytes, width: 80 }); });
    await waitForPreview(1); const current = await samplePreview();
    expect(current.first).toEqual([255, 255, 255, 255]); expect(current.moved[1]).toBeLessThan(8); expect(current.cache.entries).toBe(1);
    await page.evaluate(() => window.releasePreviewDecode());
    await page.waitForFunction(() => window.previewResources.resourceUsage().activeDecodes === 0);
    expect((await samplePreview()).src).toBe(current.src);
    const released = await page.evaluate(() => { window.unmountPreview(); window.previewResources.releaseUnusedPageResources(); return { cache: window.previewCache.previewCacheUsage(), resources: window.previewResources.resourceUsage() }; });
    expect(released.cache).toEqual({ entries: 0, stringBytes: 0, outputPixels: 0, consumers: 0 });
    expect(released.resources).toMatchObject({ pinnedEntries: 0, retainedPixels: 0, reservedPixels: 0, scratchPixels: 0, sourceBytes: 0 });
  });

  it('displays successfully rendered oversized keys without retaining them in the cache', async () => {
    await page.evaluate(() => {
      const { scene, bytes } = window.makePreviewFixture(); scene.elements['first-shape'].name = '名'.repeat(window.previewCache.PREVIEW_CACHE_LIMITS.stringBytes / 2);
      window.renderPreview({ scene, bytes, width: 80 });
    });
    await waitForPreview(1); const result = await samplePreview();
    expect(result.first[0]).toBeGreaterThan(230); expect(result.first[1]).toBeLessThan(8);
    expect(result.cache).toEqual({ entries: 0, stringBytes: 0, outputPixels: 0, consumers: 1 });
    expect(await page.evaluate(() => window.previewResources.resourceUsage())).toMatchObject({ pinnedEntries: 0, reservedPixels: 0, scratchPixels: 0 });
  });
});
