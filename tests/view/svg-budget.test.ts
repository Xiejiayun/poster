import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { create as createFont } from 'fontkit';
import { chromium, type Browser, type Page } from 'playwright';
import { BUILTIN_FONT_ASSETS } from '../../packages/view-poster/src/font-assets.js';

/** Real renderer/FontFace/PNG encoding; instrumentation counts allocation entry
 * points without substituting a generated SVG, image or budget result. */
describe('SVG refuses expanded output before materializing oversized buffers', () => {
  let server: Server, browser: Browser, page: Page, origin: string;
  const errors: string[] = [];
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    const built = await build({ absWorkingDir: root, stdin: { contents: `
      import {initialPosterScene, elementBase, assertPosterScene, BUILTIN_FONTS} from '@unidocs/doctype-poster';
      import {exportSvg} from './packages/view-poster/src/vector-export.ts';
      import {resourceUsage,releaseUnusedPageResources,acquirePageResources} from './packages/view-poster/src/page-resources.ts';
      import {textOverflows} from './packages/view-poster/src/render.ts';
      window.svgBudget={initialPosterScene,elementBase,assertPosterScene,exportSvg,resourceUsage,releaseUnusedPageResources,acquirePageResources,textOverflows,dmFont:BUILTIN_FONTS['dm-regular'],
        photo(){
          const scene=initialPosterScene(3);scene.pages['page-1'].size={width:128,height:96};
          const canvas=document.createElement('canvas');canvas.width=128;canvas.height=96;
          const context=canvas.getContext('2d'),image=context.createImageData(128,96);let seed=0x504f5354;
          for(let offset=0;offset<image.data.length;offset+=4){
            for(let channel=0;channel<3;channel++){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;image.data[offset+channel]=seed&255;}
            image.data[offset+3]=255;
          }
          context.putImageData(image,0,0);
          const data=Uint8Array.from(atob(canvas.toDataURL('image/png').split(',')[1]),character=>character.charCodeAt(0));
          scene.assets.photo={width:128,height:96,mediaType:'image/png',byteLength:data.length};
          scene.elements.photo={...elementBase('Noise',128,96),type:'image',assetId:'photo',fit:'contain',crop:{x:0,y:0,width:1,height:1},adjustments:{brightness:.01,contrast:0,saturation:0,grayscale:false}};
          scene.pages['page-1'].childIds=['photo'];assertPosterScene(scene);return {scene,bytes:{photo:data}};
        }
      };`, resolveDir: root, sourcefile: 'svg-budget-harness.ts' }, bundle: true, write: false, platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    const modules = new Map<string, Uint8Array | string>([['/test.js', built.outputFiles[0].contents]]);
    const asset = BUILTIN_FONT_ASSETS['dm-regular'], bytes = await readFile(resolve(root, 'packages/view-poster/assets/fonts', asset.file)), font = createFont(bytes);
    if (!('characterSet' in font)) throw new Error('Expected one font');
    modules.set('/' + asset.module, `export const base64=${JSON.stringify(bytes.toString('base64'))};export const characters=${JSON.stringify(font.characterSet)};`);
    server = createServer((request, response) => {
      if (request.url === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><script type="module" src="/test.js"></script>'); return; }
      const content = modules.get(request.url ?? '');
      if (!content) { response.statusCode = 404; response.end(); return; }
      response.setHeader('Content-Type', 'text/javascript'); response.end(content);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 30000);
  beforeEach(async () => {
    errors.length = 0; page = await browser.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin); await page.waitForFunction(() => !!(window as any).svgBudget);
  });
  afterEach(async () => { await page.close(); expect(errors).toEqual([]); });
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server.close(() => done())); });

  it('stops within a legal tracked-text element instead of first expanding every character', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as any).svgBudget, scene = api.initialPosterScene(3); scene.pages['page-1'].size = { width: 4096, height: 1000 };
      scene.fonts['dm-regular'] = api.dmFont;
      scene.elements.text = { ...api.elementBase('Tracked text', 4096, 1000), type: 'text', text: 'A'.repeat(10000), fontId: 'dm-regular', fontSize: 1, fill: '#000000', lineHeight: 1, letterSpacing: 1, align: 'left', verticalAlign: 'top' };
      scene.pages['page-1'].childIds = ['text']; api.assertPosterScene(scene);
      (await api.acquirePageResources(scene, {}, 'page-1')).release();
      const overflow = api.textOverflows(scene, 'page-1'), original = JSON.stringify(scene);
      const replace = String.prototype.replaceAll; let characters = 0, error = '';
      // XML escaping is done for each emitted glyph, after layout validation.
      String.prototype.replaceAll = function (this: string, search: string | RegExp, replacement: string) {
        if (String(this) === 'A' && search === '&' && replacement === '&amp;') characters++;
        return Reflect.apply(replace, this, [search, replacement]);
      } as typeof String.prototype.replaceAll;
      try { await api.exportSvg(scene, {}, 'page-1', { archive: true, workMemoryBytes: 8 * 1024 * 1024 }); }
      catch (reason) { error = String(reason); }
      finally { String.prototype.replaceAll = replace; }
      return { overflow, characters, error, unchanged: JSON.stringify(scene) === original, usage: api.resourceUsage() };
    });
    expect(result.overflow).toEqual([]); expect(result.error).toMatch(/预算/);
    expect(result.characters).toBeGreaterThan(0); expect(result.characters).toBeLessThan(10000);
    expect(result.unchanged).toBe(true); expect(result.usage.pinnedEntries).toBe(0);
  }, 30000);

  it('checks a real adjusted PNG Blob size before copying or base64-encoding it', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as any).svgBudget, { scene, bytes } = api.photo(), original = JSON.stringify(scene);
      const blob = HTMLCanvasElement.prototype.toBlob, url = HTMLCanvasElement.prototype.toDataURL, read = Blob.prototype.arrayBuffer;
      let blobBytes = 0, reads = 0, dataUrls = 0, error = '';
      HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
        return blob.call(this, value => { blobBytes = value?.size ?? 0; callback(value); }, type, quality);
      };
      HTMLCanvasElement.prototype.toDataURL = function (...args) { dataUrls++; return url.apply(this, args); };
      Blob.prototype.arrayBuffer = function () { reads++; return read.call(this); };
      // Reserve the exporter's owned input bytes and leave only 16 KiB for output,
      // so this case still reaches the adjusted-Blob boundary instead of failing earlier.
      const sourceBytes = Object.values(bytes as Record<string, Uint8Array>).reduce((sum, value) => sum + value.byteLength, 0);
      try { await api.exportSvg(scene, bytes, 'page-1', { archive: true, workMemoryBytes: sourceBytes + 16 * 1024 }); }
      catch (reason) { error = String(reason); }
      finally { HTMLCanvasElement.prototype.toBlob = blob; HTMLCanvasElement.prototype.toDataURL = url; Blob.prototype.arrayBuffer = read; }
      return { blobBytes, reads, dataUrls, error, unchanged: JSON.stringify(scene) === original, usage: api.resourceUsage() };
    });
    expect(result.blobBytes).toBeGreaterThan(16 * 1024); expect(result.error).toMatch(/预算/);
    expect(result.reads).toBe(0); expect(result.dataUrls).toBe(0); expect(result.unchanged).toBe(true);
    expect(result.usage.pinnedEntries).toBe(0); expect(result.usage.reservedPixels).toBe(0); expect(result.usage.scratchPixels).toBe(0);
  });

  it('cancels while native PNG encoding is pending and releases the export resource lease', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as any).svgBudget, { scene, bytes } = api.photo(), controller = new AbortController();
      const blob = HTMLCanvasElement.prototype.toBlob, read = Blob.prototype.arrayBuffer; let encodes = 0, reads = 0, error = '';
      HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
        encodes++; return blob.call(this, value => { controller.abort(new Error('PNG encoding cancelled fixture')); callback(value); }, type, quality);
      };
      Blob.prototype.arrayBuffer = function () { reads++; return read.call(this); };
      try { await api.exportSvg(scene, bytes, 'page-1', { archive: true, signal: controller.signal }); }
      catch (reason) { error = String(reason); }
      finally { HTMLCanvasElement.prototype.toBlob = blob; Blob.prototype.arrayBuffer = read; }
      const before = api.resourceUsage(); api.releaseUnusedPageResources(); return { encodes, reads, error, before, after: api.resourceUsage() };
    });
    expect(result.encodes).toBe(1); expect(result.reads).toBe(0); expect(result.error).toContain('PNG encoding cancelled fixture');
    expect(result.before.pinnedEntries).toBe(0); expect(result.before.reservedPixels).toBe(0); expect(result.before.scratchPixels).toBe(0);
    expect(result.after.entries).toBe(0); expect(result.after.sourceBytes).toBe(0);
  });
});
