import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { create as createFont } from 'fontkit';
import { deflateSync } from 'fflate';
import { chromium, type Browser, type Page } from 'playwright';
import { elementBase, initialPosterScene, type LegacyPosterDraftScene as PosterDraftScene, type LegacyTextElement as TextElement } from '../../packages/doctype-poster/src/index.js';
import { BUILTIN_FONT_ASSETS } from '../../packages/view-poster/src/font-assets.js';
import { fontAssetModuleSource } from '../../scripts/build-font-assets.js';

declare global {
  interface Window {
    fontResources: typeof import('../../packages/view-poster/src/font-resources.js');
    fontCounters: { decode: number; digest: number; faceLoad: number };
    fontFault: 'none' | 'digest' | 'face';
  }
}

function text(fontId = 'dm-regular', value = 'Make room'): TextElement {
  return { ...elementBase('文字', 600, 100, 20, 20), type: 'text', text: value, fontId, fontSize: 24,
    fill: '#112233', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' };
}
function scene(fontId = 'dm-regular', value = 'Make room'): PosterDraftScene {
  const result = initialPosterScene(2); result.elements.title = text(fontId, value); result.pages['page-1'].childIds = ['title']; return result;
}

describe('page font resources in a cold browser document', () => {
  let server: Server | undefined, browser: Browser | undefined, page: Page, origin: string;
  const requests: string[] = [];
  const fontBytes = new Map<string, Buffer>(), fontCharacters = new Map<string, number[]>();
  let failedModule = '', replacementModule: { path: string; source: string } | undefined;
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    const built = await build({ absWorkingDir: root, stdin: { contents: `import * as fonts from './packages/view-poster/src/font-resources.ts'; window.fontResources=fonts;`, resolveDir: root, sourcefile: 'font-resources-test.ts' }, bundle: true, write: false, platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    const modules = new Map<string, Uint8Array | string>([['/test.js', built.outputFiles[0].contents]]);
    for (const { file, module } of Object.values(BUILTIN_FONT_ASSETS)) {
      if (modules.has(`/${module}`)) continue;
      const bytes = await readFile(resolve(root, 'packages/view-poster/assets/fonts', file)), font = createFont(bytes);
      if (!('characterSet' in font)) throw new Error('Expected a single font');
      fontBytes.set(module, bytes); fontCharacters.set(module, font.characterSet);
      modules.set(`/${module}`, fontAssetModuleSource(bytes, font.characterSet));
    }
    server = createServer((request, response) => {
      if (request.url === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><script type="module" src="/test.js"></script>'); return; }
      const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
      const content = modules.get(pathname);
      if (!content) { response.statusCode = 404; response.end(); return; }
      if (request.url!.startsWith('/font-')) requests.push(request.url!);
      if (request.url === failedModule) { failedModule = ''; response.statusCode = 503; response.end('Temporary font delivery failure'); return; }
      if (replacementModule && request.url === replacementModule.path) { const source = replacementModule.source; replacementModule = undefined; response.setHeader('Content-Type', 'text/javascript'); response.end(source); return; }
      response.setHeader('Content-Type', 'text/javascript'); response.end(content);
    });
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 60000);
  beforeEach(async () => {
    requests.length = 0;
    failedModule = ''; replacementModule = undefined;
    page = await browser!.newPage();
    await page.addInitScript(() => {
      window.fontCounters = { decode: 0, digest: 0, faceLoad: 0 }; window.fontFault = 'none';
      const decode = window.atob.bind(window), digest = crypto.subtle.digest.bind(crypto.subtle);
      window.atob = value => { window.fontCounters.decode++; return decode(value); };
      crypto.subtle.digest = (...args) => {
        window.fontCounters.digest++;
        if (window.fontFault === 'digest') { window.fontFault = 'none'; return Promise.resolve(new ArrayBuffer(32)); }
        return digest(...args);
      };
      const NativeFontFace = FontFace;
      window.FontFace = class extends NativeFontFace {
        override load(): Promise<FontFace> {
          window.fontCounters.faceLoad++;
          if (window.fontFault === 'face') { window.fontFault = 'none'; return Promise.reject(new Error('Injected font decode failure')); }
          return super.load();
        }
      };
    });
    await page.goto(origin); await page.waitForFunction(() => !!window.fontResources);
  });
  afterEach(async () => { await page?.close(); });
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server!.close(() => done())); });

  it('loads no document fonts for a blank page', async () => {
    const result = await page.evaluate(async input => {
      const fonts = await window.fontResources.preparePageFonts(input, 'page-1');
      return { ids: [...fonts.fontIds], version: fonts.readyVersion, faces: document.fonts.size, counters: window.fontCounters };
    }, initialPosterScene(2));
    expect(result).toEqual({ ids: [], version: 0, faces: 0, counters: { decode: 0, digest: 0, faceLoad: 0 } });
    expect(requests).toEqual([]);
  });

  it('restores compressed Noto bytes exactly for FontFace and offline SVG embedding', async () => {
    const result = await page.evaluate(async input => {
      const api = window.fontResources; await api.preparePageFonts(input);
      return { source: api.embeddedFontSources().get('noto-regular'), missing: api.missingTextGlyphs(input.elements.title as TextElement), counters: window.fontCounters };
    }, scene('noto-regular', 'October 中文'));
    expect(result.source).toBe(fontBytes.get('font-regular.mjs')!.toString('base64'));
    expect(result.missing).toEqual([]); expect(result.counters).toEqual({ decode: 1, digest: 2, faceLoad: 1 });
    expect(requests).toEqual(['/font-regular.mjs']);
  });

  it('keeps existing raw base64 font fixtures compatible', async () => {
    const module = 'font-dm-regular.mjs', bytes = fontBytes.get(module)!;
    replacementModule = { path: `/${module}`, source: `export const base64=${JSON.stringify(bytes.toString('base64'))};export const characters=${JSON.stringify(fontCharacters.get(module))};` };
    const result = await page.evaluate(async input => {
      const api = window.fontResources; await api.preparePageFonts(input);
      return { source: api.embeddedFontSources().get('dm-regular'), missing: api.missingTextGlyphs(input.elements.title as TextElement), counters: window.fontCounters };
    }, scene());
    expect(result.source).toBe(bytes.toString('base64')); expect(result.missing).toEqual([]);
    expect(result.counters).toEqual({ decode: 1, digest: 1, faceLoad: 1 });
  });

  it('rejects altered Brotli transport before decoding and retries the exact builtin source', async () => {
    const module = 'font-dm-regular.mjs', original = fontBytes.get(module)!;
    const source = fontAssetModuleSource(original, fontCharacters.get(module)!);
    expect(source).toContain('"brotli"');
    const match = /export const base64="([^"]+)"/.exec(source); expect(match).not.toBeNull();
    const corrupted = Buffer.from(match![1], 'base64'); corrupted[Math.floor(corrupted.length / 2)] ^= 1;
    replacementModule = { path: `/${module}`, source: source.replace(match![1], corrupted.toString('base64')) };
    const result = await page.evaluate(async input => {
      const api = window.fontResources;
      const failed = await Promise.allSettled([api.readBuiltinFontBytes('dm-regular'), api.preparePageFonts(input)]);
      const before = { faces: document.fonts.size, sources: api.embeddedFontSources().size, version: api.fontReadyVersion(), counters: { ...window.fontCounters } };
      const restored = await api.readBuiltinFontBytes('dm-regular');
      return { failures: failed.map(value => value.status === 'rejected' ? String(value.reason) : ''), before, restored: Array.from(restored), counters: window.fontCounters };
    }, scene());
    expect(result.failures).toHaveLength(2); expect(result.failures.every(error => error.includes('校验失败'))).toBe(true);
    expect(result.before).toEqual({ faces: 0, sources: 0, version: 0, counters: { decode: 1, digest: 1, faceLoad: 0 } });
    expect(Buffer.from(result.restored).equals(original)).toBe(true);
    expect(result.counters).toEqual({ decode: 2, digest: 3, faceLoad: 0 });
    expect(requests).toEqual([`/${module}`, `/${module}?retry=1`]);
  });

  it.each(['invalid-stream', 'truncated', 'short-declaration', 'long-declaration', 'over-limit', 'expansion', 'changed-bytes'] as const)('rejects a %s compressed module and retries the original font', async fault => {
    const module = 'font-dm-regular.mjs', original = fontBytes.get(module)!, characters = fontCharacters.get(module)!;
    let bytes = Uint8Array.from(original), declared = original.length;
    if (fault === 'short-declaration') declared--;
    if (fault === 'long-declaration') declared++;
    if (fault === 'over-limit') declared = 4 * 1024 * 1024 + 1;
    if (fault === 'expansion') { bytes = new Uint8Array(4 * 1024 * 1024 + 1); declared = 1; }
    if (fault === 'changed-bytes') bytes[100] ^= 1;
    let compressed = deflateSync(bytes, { level: 9 });
    if (fault === 'invalid-stream') compressed = new Uint8Array([255]);
    if (fault === 'truncated') compressed = compressed.subarray(0, Math.floor(compressed.length / 2));
    replacementModule = { path: `/${module}`, source: `export const encoding="deflate";export const byteLength=${declared};export const base64=${JSON.stringify(Buffer.from(compressed).toString('base64'))};export const characters=${JSON.stringify(characters)};` };
    const result = await page.evaluate(async input => {
      const api = window.fontResources;
      const failed = await Promise.allSettled([api.preparePageFonts(input), api.preparePageFonts(input)]);
      const before = { ready: api.textFontsReady(input.elements.title as TextElement), sources: api.embeddedFontSources().size, faces: document.fonts.size, version: api.fontReadyVersion(), counters: { ...window.fontCounters } };
      const prepared = await api.preparePageFonts(input);
      return { failures: failed.map(result => result.status === 'rejected' ? String(result.reason) : ''), before, ids: [...prepared.fontIds], source: api.embeddedFontSources().get('dm-regular'), counters: window.fontCounters };
    }, scene());
    expect(result.failures).toHaveLength(2); expect(result.failures.every(error => error.includes(fault === 'changed-bytes' ? '校验失败' : '解码失败'))).toBe(true);
    expect(result.before).toEqual({ ready: false, sources: 0, faces: 0, version: 0, counters: { decode: fault === 'over-limit' ? 0 : 1, digest: fault === 'changed-bytes' ? 1 : 0, faceLoad: 0 } });
    expect(result.ids).toEqual(['dm-regular']); expect(result.source).toBe(original.toString('base64'));
    expect(result.counters.faceLoad).toBe(1); expect(requests).toEqual([`/${module}`, `/${module}?retry=1`]);
  });

  it('loads only a Latin primary, then the matching fallback when its text changes to Chinese', async () => {
    const input = scene(); input.pageOrder.push('page-2'); input.pages['page-2'] = { name: 'Other page', background: '#fff', childIds: ['other'] }; input.elements.other = text('bodoni-bold', '中文');
    const result = await page.evaluate(async value => {
      const api = window.fontResources, element = value.elements.title as TextElement;
      const coldReady = api.textFontsReady(element);
      let coldError = ''; try { api.missingTextGlyphs(element); } catch (error) { coldError = String(error); }
      const latin = await api.preparePageFonts(value, 'page-1');
      const latinState = { ids: [...latin.fontIds], sources: [...api.embeddedFontSources().keys()], missing: api.missingTextGlyphs(element), ready: api.textFontsReady(element), version: latin.readyVersion };
      element.text = 'Make room 中文';
      const changedReady = api.textFontsReady(element), chinese = await api.preparePageFonts(value, 'page-1');
      element.text += '💩';
      return { coldReady, coldError, latinState, changedReady, chinese: [...chinese.fontIds], missing: api.missingTextGlyphs(element), version: chinese.readyVersion, faces: [...document.fonts].map(face => [face.family, face.weight]) };
    }, input);
    expect(result.coldReady).toBe(false); expect(result.coldError).toContain('尚未就绪');
    expect(result.latinState).toEqual({ ids: ['dm-regular'], sources: ['dm-regular'], missing: [], ready: true, version: 1 });
    expect(result.changedReady).toBe(false); expect(result.chinese).toEqual(['dm-regular', 'noto-regular']);
    expect(result.missing).toEqual(['💩']); expect(result.version).toBe(2);
    expect(result.faces).toEqual([['DM Sans', '400'], ['Noto Sans SC', '400']]);
    expect(requests).toEqual(['/font-dm-regular.mjs', '/font-regular.mjs']);
  });

  it('loads a real 700-weight Noto fallback for bold Latin text with Chinese', async () => {
    const result = await page.evaluate(async input => {
      const api = window.fontResources, fonts = await api.preparePageFonts(input);
      return { ids: [...fonts.fontIds], missing: api.missingTextGlyphs(input.elements.title as TextElement), faces: [...document.fonts].map(face => [face.family, face.weight]) };
    }, scene('bodoni-bold', 'October 中文'));
    expect(result.ids).toEqual(['bodoni-bold', 'noto-bold']); expect(result.missing).toEqual([]);
    expect(result.faces).toEqual([['Bodoni Moda', '700'], ['Noto Sans SC', '700']]);
    expect(requests).toEqual(['/font-bodoni-bold.mjs', '/font-bold.mjs']);
  });

  it('skips hidden and zero-opacity ancestor subtrees but loads the visible placeholder label', async () => {
    const input = initialPosterScene(2);
    input.elements.hidden = { ...elementBase('Hidden', 500, 300), type: 'group', childIds: ['hidden-text'], hidden: true };
    input.elements['hidden-text'] = text('bodoni-bold', '中文');
    input.elements.transparent = { ...elementBase('Transparent', 500, 300), type: 'group', childIds: ['nested'], opacity: 0 };
    input.elements.nested = { ...elementBase('Nested', 500, 300), type: 'group', childIds: ['transparent-text'] };
    input.elements['transparent-text'] = text('noto-serif-bold', '中文');
    input.elements.photo = { ...elementBase('Placeholder', 400, 300), type: 'image', assetId: null, fit: 'cover', crop: { x: 0, y: 0, width: 1, height: 1 } };
    input.pages['page-1'].childIds = ['hidden', 'transparent', 'photo'];
    const result = await page.evaluate(async value => {
      const api = window.fontResources, prepared = await api.preparePageFonts(value);
      return { elements: api.visiblePageElements(value).map(item => [item.id, item.pageId]), fonts: [...prepared.fontIds], pageFonts: [...api.pageFontIds(value, 'page-1')] };
    }, input);
    expect(result).toEqual({ elements: [['photo', 'page-1']], fonts: ['noto-regular'], pageFonts: ['noto-regular'] });
    expect(requests).toEqual(['/font-regular.mjs']);
  });

  it('shares one variable source decode and verification across concurrent pages and explicit weights', async () => {
    const input = scene('noto-serif-regular', '万物有形');
    input.pageOrder.push('page-2'); input.pages['page-2'] = { name: 'Bold', background: '#fff', childIds: ['bold'] }; input.elements.bold = text('noto-serif-bold', '万物有形');
    const result = await page.evaluate(async value => {
      const api = window.fontResources;
      const prepared = await Promise.all([api.preparePageFonts(value, 'page-1'), api.preparePageFonts(value, 'page-2'), api.preparePageFonts(value)]);
      const context = document.createElement('canvas').getContext('2d')!, widths: number[] = [];
      for (const weight of [400, 700]) { context.font = `${weight} 40px "Noto Serif SC"`; widths.push(context.measureText('Make room').width); }
      return { ids: prepared.map(result => [...result.fontIds]), counters: window.fontCounters, version: api.fontReadyVersion(), faces: [...document.fonts].map(face => [face.family, face.weight]), sourceCount: new Set(api.embeddedFontSources().values()).size, widths };
    }, input);
    expect(result.ids).toEqual([['noto-serif-regular'], ['noto-serif-bold'], ['noto-serif-regular', 'noto-serif-bold']]);
    expect(result.counters).toEqual({ decode: 1, digest: 1, faceLoad: 2 }); expect(result.version).toBe(2); expect(result.sourceCount).toBe(1);
    expect(result.faces.sort()).toEqual([['Noto Serif SC', '400'], ['Noto Serif SC', '700']]);
    expect(result.widths[0]).not.toBe(result.widths[1]); expect(requests).toEqual(['/font-noto-serif.mjs']);
  });

  it.each(['digest', 'face'] as const)('rejects concurrent callers on a %s failure and retries without publishing a false ready state', async fault => {
    const result = await page.evaluate(async ({ input, fault }) => {
      const api = window.fontResources; window.fontFault = fault;
      const failed = await Promise.allSettled([api.preparePageFonts(input), api.preparePageFonts(input)]);
      const before = { ready: api.textFontsReady(input.elements.title as TextElement), sources: api.embeddedFontSources().size, faces: document.fonts.size, version: api.fontReadyVersion() };
      const retried = await api.preparePageFonts(input);
      return { failures: failed.map(result => result.status === 'rejected' ? String(result.reason) : ''), before, ids: [...retried.fontIds], version: retried.readyVersion, counters: window.fontCounters };
    }, { input: scene(), fault });
    expect(result.failures).toHaveLength(2); expect(result.failures.every(error => error.includes(fault === 'digest' ? '校验失败' : 'Injected font decode failure'))).toBe(true);
    expect(result.before).toEqual({ ready: false, sources: 0, faces: 0, version: 0 }); expect(result.ids).toEqual(['dm-regular']); expect(result.version).toBe(1);
    expect(result.counters).toEqual(fault === 'digest' ? { decode: 2, digest: 3, faceLoad: 1 } : { decode: 1, digest: 2, faceLoad: 2 });
    expect(requests).toEqual(fault === 'digest' ? ['/font-dm-regular.mjs', '/font-dm-regular.mjs?retry=1'] : ['/font-dm-regular.mjs']);
  });

  it('cancels only the waiter and preserves a concurrent page load', async () => {
    const result = await page.evaluate(async input => {
      const api = window.fontResources, controller = new AbortController();
      const cancelled = api.preparePageFonts(input, 'page-1', { signal: controller.signal }), survivor = api.preparePageFonts(input, 'page-1');
      controller.abort();
      const results = await Promise.allSettled([cancelled, survivor]);
      let preAborted = ''; const unused = structuredClone(input); (unused.elements.title as TextElement).fontId = 'bodoni-bold';
      try { await api.preparePageFonts(unused, 'page-1', { signal: controller.signal }); } catch (error) { preAborted = (error as Error).name; }
      return { statuses: results.map(result => result.status), aborted: results[0].status === 'rejected' ? results[0].reason.name : '', preAborted,
        sources: [...api.embeddedFontSources().keys()], ready: api.textFontsReady(input.elements.title as TextElement), counters: window.fontCounters };
    }, scene());
    expect(result.statuses).toEqual(['rejected', 'fulfilled']); expect(result.aborted).toBe('AbortError'); expect(result.preAborted).toBe('AbortError');
    expect(result.sources).toEqual(['dm-regular']); expect(result.ready).toBe(true); expect(result.counters).toEqual({ decode: 1, digest: 2, faceLoad: 1 });
    expect(requests).toEqual(['/font-dm-regular.mjs']);
  });

  it('retries a transient font module delivery failure in the same document', async () => {
    failedModule = '/font-dm-regular.mjs';
    const result = await page.evaluate(async input => {
      const api = window.fontResources;
      let failed = false, cause = false; try { await api.preparePageFonts(input); } catch (error) { failed = String(error).includes('模块加载失败'); cause = (error as Error).cause instanceof Error; }
      const before = { faces: document.fonts.size, version: api.fontReadyVersion() };
      const retried = await api.preparePageFonts(input);
      return { failed, cause, before, ids: [...retried.fontIds] };
    }, scene());
    expect(result).toEqual({ failed: true, cause: true, before: { faces: 0, version: 0 }, ids: ['dm-regular'] });
    expect(requests).toEqual(['/font-dm-regular.mjs', '/font-dm-regular.mjs?retry=1']);
  });
});
