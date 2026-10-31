import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright';
import { uploadArtPng } from '../fixtures/upload-art.js';

describe('real browser upload preservation and explicit normalization', () => {
  let server: Server, browser: Browser, page: Page;
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    const built = await build({ absWorkingDir: root, stdin: { contents: `import * as render from './packages/view-poster/src/render.ts'; import * as header from './packages/view-poster/src/image-header.ts'; window.uploadApi = {...render,...header};
      window.makeUpload = async (type = 'image/png', colorSpace = 'srgb') => {
        const canvas = document.createElement('canvas'); canvas.width=40; canvas.height=20;
        const context=canvas.getContext('2d',{colorSpace});
        ['#ff0000','#00ff00','#0000ff','#ffff00'].forEach((color,index)=>{context.fillStyle=color; context.fillRect(index%2*20,Math.floor(index/2)*10,20,10);});
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,type,.98)); return new File([blob],'test.'+type.split('/')[1],{type:blob.type});
      };`, resolveDir: root, sourcefile: 'upload-test.ts' }, bundle: true, write: false, platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    server = createServer((request, response) => { if (request.url === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><script type="module" src="/test.js"></script>'); } else { response.setHeader('Content-Type', 'text/javascript'); response.end(built.outputFiles[0].contents); } });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done)); browser = await chromium.launch({ headless: true }); page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`); await page.waitForFunction(() => !!(window as any).uploadApi);
  }, 30000);
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server.close(() => done())); });

  it.each(['chromium', 'firefox', 'webkit'] as const)('preserves the shared sRGB crop fixture in %s without requiring conversion', async engine => {
    const type = { chromium, firefox, webkit }[engine];
    const fixtureBrowser = await type.launch({ headless: true,
      ...(engine === 'firefox' && process.platform === 'win32' ? { executablePath: await realpath(type.executablePath()) } : {}) });
    try {
      const fixturePage = await fixtureBrowser.newPage(), errors: string[] = [];
      fixturePage.on('pageerror', error => errors.push(error.message));
      await fixturePage.goto(page.url()); await fixturePage.waitForFunction(() => !!(window as any).uploadApi);
      const original = uploadArtPng();
      const result = await fixturePage.evaluate(async bytes => {
        const api = (window as any).uploadApi, input = new Uint8Array(bytes);
        const output = await api.normalizeUpload(new File([input], 'original-test-art.png', { type: 'image/png' }));
        const bitmap = await createImageBitmap(new Blob([output.bytes], { type: output.mediaType }));
        const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext('2d', { colorSpace: 'srgb' })!; context.drawImage(bitmap, 0, 0); bitmap.close();
        const pixels = [[100, 200], [300, 50], [500, 200], [300, 200]].map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]);
        return { bytes: [...output.bytes], width: output.width, height: output.height, mediaType: output.mediaType,
          reasons: api.inspectImageImport(input, 'image/png').normalizationReasons, pixels };
      }, [...original]);
      expect(Buffer.from(result.bytes)).toEqual(original);
      expect(result).toMatchObject({ width: 600, height: 400, mediaType: 'image/png', reasons: [],
        pixels: [[226, 167, 71, 255], [45, 102, 82, 255], [219, 107, 67, 255], [255, 245, 223, 255]] });
      expect(errors).toEqual([]);
    } finally { await fixtureBrowser.close(); }
  }, 30000);

  it('preserves verified PNG/JPEG/WebP bytes and MIME without a transcode', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as any).uploadApi, results = [];
      for (const type of ['image/png', 'image/jpeg', 'image/webp']) {
        const file = await (window as any).makeUpload(type), original = new Uint8Array(await file.arrayBuffer());
        const output = await api.normalizeUpload(file);
        results.push({ same: output.bytes.length === original.length && output.bytes.every((byte: number, index: number) => byte === original[index]), type: output.mediaType, width: output.width, height: output.height });
      }
      return { results, usage: api.resourceUsage() };
    });
    expect(result.results).toEqual(['image/png', 'image/jpeg', 'image/webp'].map(type => ({ same: true, type, width: 40, height: 20 })));
    expect(result.usage.reservedPixels).toBe(0); expect(result.usage.scratchPixels).toBe(0);
  });

  it('applies every EXIF orientation once and requires an explicit choice for rotations and mirrors', async () => {
    const results = await page.evaluate(async () => {
      const api = (window as any).uploadApi, source = new Uint8Array(await (await (window as any).makeUpload('image/jpeg')).arrayBuffer()), results = [];
      for (let orientation = 1; orientation <= 8; orientation++) {
        const exif = new Uint8Array(36), view = new DataView(exif.buffer);
        exif.set([255, 225, 0, 34, 69, 120, 105, 102, 0, 0, 73, 73]); view.setUint16(12, 42, true); view.setUint32(14, 8, true); view.setUint16(18, 1, true); view.setUint16(20, 0x0112, true); view.setUint16(22, 3, true); view.setUint32(24, 1, true); view.setUint16(28, orientation, true);
        const bytes = new Uint8Array(source.length + exif.length); bytes.set(source.subarray(0, 2)); bytes.set(exif, 2); bytes.set(source.subarray(2), 38);
        const file = new File([bytes], 'oriented.jpg', { type: 'image/jpeg' });
        let requires = false; try { await api.normalizeUpload(file); } catch (error) { if (!api.isUploadNormalizationRequiredError(error)) throw error; requires = true; }
        const normalized = await api.normalizeUpload(file, { strategy: 'normalize', mediaType: 'image/png' });
        const bitmap = await createImageBitmap(new Blob([normalized.bytes], { type: normalized.mediaType })), canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext('2d')!; context.drawImage(bitmap, 0, 0); bitmap.close();
        const corner = [...context.getImageData(4, 4, 1, 1).data].slice(0, 3).map(value => value > 128 ? 255 : 0); canvas.width = 0;
        results.push({ orientation, requires, width: normalized.width, height: normalized.height, corner, reasons: api.inspectImageImport(normalized.bytes, normalized.mediaType).normalizationReasons });
      }
      return results;
    });
    const corners = [[255, 0, 0], [0, 255, 0], [255, 255, 0], [0, 0, 255], [255, 0, 0], [0, 0, 255], [255, 255, 0], [0, 255, 0]];
    results.forEach((value, index) => expect(value).toEqual({ orientation: index + 1, requires: index !== 0, width: index < 4 ? 40 : 20, height: index < 4 ? 20 : 40, corner: corners[index], reasons: [] }));
  });

  it('requires a choice for an actual Display-P3 profile and exports sRGB at the selected format and dimensions', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as any).uploadApi, file = await (window as any).makeUpload('image/png', 'display-p3');
      const input = api.inspectImageImport(new Uint8Array(await file.arrayBuffer()), file.type);
      let requires = false; try { await api.normalizeUpload(file); } catch (error) { if (!api.isUploadNormalizationRequiredError(error)) throw error; requires = true; }
      const outputs = [];
      for (const mediaType of ['image/png', 'image/jpeg', 'image/webp']) {
        const output = await api.normalizeUpload(file, { strategy: 'normalize', mediaType, quality: .7, maxDimension: 20 });
        const bitmap = await createImageBitmap(new Blob([output.bytes], { type: output.mediaType })), canvas = document.createElement('canvas'); canvas.width = 20; canvas.height = 10;
        const context = canvas.getContext('2d', { colorSpace: 'srgb' })!; context.drawImage(bitmap, 0, 0); bitmap.close();
        const pixel = [...context.getImageData(2, 2, 1, 1).data]; canvas.width = 0;
        outputs.push({ type: output.mediaType, width: output.width, height: output.height, reasons: api.inspectImageImport(output.bytes, output.mediaType).normalizationReasons, length: output.byteLength, pixel });
      }
      return { input, requires, outputs, usage: api.resourceUsage() };
    });
    expect(result.input.normalizationReasons.length).toBeGreaterThan(0); expect(result.requires).toBe(true);
    result.outputs.forEach((output, index) => {
      expect(output).toMatchObject({ type: ['image/png', 'image/jpeg', 'image/webp'][index], width: 20, height: 10, reasons: [] }); expect(output.length).toBeGreaterThan(0);
      expect(output.pixel[0]).toBeGreaterThan(235); expect(output.pixel[1]).toBeLessThan(20); expect(output.pixel[2]).toBeLessThan(20); expect(output.pixel[3]).toBe(255);
    });
    expect(result.usage.reservedPixels).toBe(0); expect(result.usage.scratchPixels).toBe(0);
  });

  it('releases decode and scratch reservations after cancellation or invalid options', async () => {
    const result = await page.evaluate(async () => {
      const api = (window as any).uploadApi, file = await (window as any).makeUpload(), controller = new AbortController();
      const pending = api.normalizeUpload(file, { strategy: 'normalize', signal: controller.signal }); controller.abort();
      let cancelled = false; try { await pending; } catch (error) { cancelled = (error as Error).name === 'AbortError'; }
      let invalid = 0;
      for (const options of [{ quality: 0 }, { maxDimension: 5000 }, { mediaType: 'image/gif' }]) try { await api.normalizeUpload(file, options); } catch { invalid++; }
      const recovered = await api.normalizeUpload(file, { strategy: 'normalize', maxDimension: 10 });
      return { cancelled, invalid, width: recovered.width, usage: api.resourceUsage() };
    });
    expect(result.cancelled).toBe(true); expect(result.invalid).toBe(3); expect(result.width).toBe(10); expect(result.usage.reservedPixels).toBe(0); expect(result.usage.scratchPixels).toBe(0);
  });
});
