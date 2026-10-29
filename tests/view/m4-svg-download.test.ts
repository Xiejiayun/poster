import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { readTextRuntime } from '../../scripts/build-text-runtime.js';

/** Actual uploaded font admission, outline generation, and ZIP export in Chromium. */
describe('v4 multi-page SVG downloads with uploaded fonts', () => {
  let browser: Browser | undefined, server: Server | undefined, page: Page, origin: string, fontBase64: string;
  const errors: string[] = [];
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    fontBase64 = (await readFile(resolve(root, 'packages/view-poster/assets/fonts/DMSans-Regular.ttf'))).toString('base64');
    const built = await build({ absWorkingDir: root, stdin: { contents: `
      import {initialPosterScene,createPosterPage,elementBase,migratePosterElementToV4} from '@unidocs/doctype-poster';
      import {prepareFontSource} from './packages/view-poster/src/v4-text-resources.ts';
      import {exportSvg} from './packages/view-poster/src/vector-export.ts';
      import {createDesignDownload} from './packages/view-poster/src/export-options.ts';
      import {unzipSync} from 'fflate';
      window.svgFontApi={exportSvg,createDesignDownload,unzipSync};
      window.makeSvgFontFixture=async base64=>{
        const prepared=await prepareFontSource(Uint8Array.from(atob(base64),c=>c.charCodeAt(0)));
        const scene=initialPosterScene(4),bytes={'uploaded-source':prepared.sourceBytes,'unused-source':prepared.sourceBytes.slice()};
        scene.fontSources={'uploaded-source':prepared.metadata,'unused-source':structuredClone(prepared.metadata)};
        scene.fonts={'uploaded-dm':{...prepared.instance,sourceId:'uploaded-source'}};
        scene.pageOrder=['page-1','page-2','page-3'];
        for(let i=1;i<=2;i++){
          const id='title-'+i;
          scene.pages['page-'+i]=createPosterPage(4,{name:'Page '+i,background:'#ffffff',childIds:[id],size:{width:400,height:160}});
          scene.elements[id]=migratePosterElementToV4({...elementBase('User font '+i,360,100,20,20),type:'text',text:i===1?'Office poster':'Second page',fontId:'uploaded-dm',fontSize:32,fill:'#112233',lineHeight:1.2,letterSpacing:0,align:'left',verticalAlign:'top'});
        }
        // An unselected page's image is deliberately absent. Font declarations
        // remain complete because the text admission contract validates them all.
        scene.pages['page-3']=createPosterPage(4,{name:'Unselected',background:'#ffffff',childIds:['photo'],size:{width:400,height:160}});
        scene.assets.photo={byteLength:4,width:1,height:1,mediaType:'image/png'};
        scene.elements.photo={...elementBase('Unselected photo',10,10),type:'image',blendMode:'normal',assetId:'photo',fit:'contain',crop:{x:0,y:0,width:1,height:1}};
        return {scene,bytes};
      };
    `, resolveDir: root, sourcefile: 'm4-svg-download.ts' }, bundle: true, write: false, platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    const runtimeModule = `export const modules=${JSON.stringify(Object.fromEntries((await readTextRuntime(root)).map(record => [record.id, record.bytes.toString('base64')])))};`;
    server = createServer((request, response) => {
      if (request.url === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><script type="module" src="/test.js"></script>'); return; }
      if (request.url === '/test.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(built.outputFiles[0].contents); return; }
      if (request.url?.startsWith('/text-runtime.mjs')) { response.setHeader('Content-Type', 'text/javascript'); response.end(runtimeModule); return; }
      response.statusCode = 404; response.end();
    });
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done)); origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 60000);
  beforeEach(async () => {
    errors.length = 0; page = await browser!.newPage(); page.on('pageerror', error => errors.push(error.message));
    const cdp = await page.context().newCDPSession(page); await cdp.send('DOM.enable'); await cdp.send('CSS.enable'); await cdp.send('CSS.setLocalFontsEnabled', { enabled: false });
    await page.goto(origin); await page.waitForFunction(() => !!(window as any).svgFontApi);
  });
  afterEach(async () => { await page?.close(); expect(errors).toEqual([]); });
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server!.close(() => done())); });

  it('exports exact outlines for both pages and owns font bytes before asynchronous work', async () => {
    const result = await page.evaluate(async base64 => {
      const { scene, bytes } = await (window as any).makeSvgFontFixture(base64), api = (window as any).svgFontApi;
      const pageIds = ['page-1', 'page-2'], expected: string[] = [];
      for (const id of pageIds) expected.push(new TextDecoder().decode(await api.exportSvg(scene, bytes, id)));
      const pending = api.createDesignDownload(scene, bytes, 'Uploaded fonts', { format: 'svg', pageIds, multiplier: 1, transparent: false, quality: .94 });
      bytes['uploaded-source'].fill(0); bytes['unused-source'].fill(0); scene.elements['title-1'].text = 'Changed after start'; pageIds.reverse();
      const output = await pending, files = api.unzipSync(output.bytes) as Record<string, Uint8Array>;
      const values = Object.values(files).map(value => new TextDecoder().decode(value));
      return { filename: output.filename, contentType: output.contentType, names: Object.keys(files), equal: values.map((value, i) => value === expected[i]),
        outlines: values.map(value => { const doc = new DOMParser().parseFromString(value, 'image/svg+xml'); return { errors: doc.querySelectorAll('parsererror').length, paths: doc.querySelectorAll('path').length, text: doc.querySelectorAll('text').length, images: doc.querySelectorAll('image').length, embeddedFont: /@font-face/.test(value) }; }),
        deviceFonts: document.fonts.size, callerMutationRetained: bytes['uploaded-source'].every((value: number) => value === 0) && scene.elements['title-1'].text === 'Changed after start' };
    }, fontBase64);
    expect(result.filename).toBe('Uploaded fonts.zip'); expect(result.contentType).toBe('application/zip');
    expect(result.names).toEqual(['01-Page 1.svg', '02-Page 2.svg']); expect(result.equal).toEqual([true, true]);
    for (const item of result.outlines) { expect(item.paths).toBeGreaterThan(0); expect(item).toMatchObject({ errors: 0, text: 0, images: 0, embeddedFont: false }); }
    expect(result.deviceFonts).toBe(0); expect(result.callerMutationRetained).toBe(true);
  }, 30000);

  it('rejects same-length font corruption despite a previously admitted source', async () => {
    const error = await page.evaluate(async base64 => {
      const { scene, bytes } = await (window as any).makeSvgFontFixture(base64), api = (window as any).svgFontApi;
      await api.exportSvg(scene, bytes, 'page-1'); bytes['uploaded-source'][100] ^= 1;
      try { await api.createDesignDownload(scene, bytes, 'Corrupted fonts', { format: 'svg', pageIds: ['page-1', 'page-2'], multiplier: 1, transparent: false, quality: .94 }); return ''; }
      catch (error) { return String(error); }
    }, fontBase64);
    expect(error).toContain('字体来源字节、摘要、长度或格式与记录不符');
  }, 30000);
});
