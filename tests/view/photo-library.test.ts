import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { buildPhotoAssets } from '../../scripts/build-photo-assets.ts';
import { PHOTO_RESOURCES, TEMPLATE_PHOTOS } from '../../packages/view-poster/src/photo-library.js';
import { validateImageHeader } from '../../packages/view-poster/src/image-header.js';
import { assertPosterScene, centerCrop, elementBase, fullCrop, initialPosterScene, instantiateTemplate, POSTER_LIMITS, PREMIUM_TEMPLATES, PREMIUM_TEMPLATE_SETS, type LegacyPosterDraftScene as PosterDraftScene } from '../../packages/doctype-poster/src/index.js';

const root = resolve(import.meta.dirname, '../..');
const resource = PHOTO_RESOURCES[0]!;
const assetId = `photo-${resource.sha256}`;
const metadata = { mediaType: resource.mediaType, width: resource.width, height: resource.height, byteLength: resource.byteLength };
const moduleText = (bytes: Uint8Array) => `export const base64=${JSON.stringify(Buffer.from(bytes).toString('base64'))};\n`;

function templateScene(): PosterDraftScene {
  const scene = initialPosterScene(3);
  scene.elements = {
    cover: { ...elementBase('Cover photo', 600, 800, 15, 20), type: 'image', assetId: null, fit: 'cover', crop: fullCrop(), mask: 'rounded', locked: true, slot: { key: 'editorial-photo', state: 'placeholder', label: '静物照片' } },
    contain: { ...elementBase('Contained photo', 420, 260, 40, 1000), type: 'image', assetId: null, fit: 'contain', crop: fullCrop(), slot: { key: 'editorial-photo', state: 'placeholder', label: '静物照片副本' } },
    other: { ...elementBase('Other placeholder', 100, 80, 900, 30), type: 'image', assetId: null, fit: 'cover', crop: fullCrop(), slot: { key: 'other', state: 'placeholder', label: '另一张照片' } },
  };
  scene.pages['page-1']!.childIds = ['cover', 'contain', 'other'];
  assertPosterScene(scene); return scene;
}

/** Change a real PNG chunk while retaining its CRC, isolating digest/size checks. */
function changedPng(original: Uint8Array, chunk: 'IHDR' | 'IDAT'): Uint8Array {
  const result = Uint8Array.from(original), view = new DataView(result.buffer);
  let offset = 8;
  while (offset < result.length) {
    const length = view.getUint32(offset), kind = String.fromCharCode(...result.subarray(offset + 4, offset + 8));
    if (kind === chunk) {
      const changed = chunk === 'IHDR' ? offset + 11 : offset + 8 + Math.min(10, length - 1);
      result[changed] ^= 1;
      let crc = 0xFFFFFFFF;
      for (const byte of result.subarray(offset + 4, offset + 8 + length)) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0); }
      view.setUint32(offset + 8 + length, (crc ^ 0xFFFFFFFF) >>> 0); return result;
    }
    offset += 12 + length;
  }
  throw new Error(`Missing PNG chunk: ${chunk}`);
}

/** A valid JPEG frame/quantization change isolates metadata and digest checks. */
function changedImage(original: Uint8Array, target: 'dimensions' | 'pixels'): Uint8Array {
  if (original[0] === 137) return changedPng(original, target === 'dimensions' ? 'IHDR' : 'IDAT');
  const result = Uint8Array.from(original), view = new DataView(result.buffer);
  if (result[0] !== 255 || result[1] !== 216) throw new Error('Unsupported corruption fixture');
  let offset = 2;
  while (offset + 4 < result.length) {
    if (result[offset++] !== 255) throw new Error('Invalid JPEG fixture segment');
    while (result[offset] === 255) offset++;
    const marker = result[offset++]!, length = view.getUint16(offset), data = offset + 2;
    if (target === 'dimensions' && [0xC0, 0xC1, 0xC2].includes(marker)) {
      view.setUint16(data + 3, view.getUint16(data + 3) + 1); return result;
    }
    if (target === 'pixels' && marker === 0xDB) {
      result[data + 1] = result[data + 1] === 255 ? 254 : result[data + 1]! + 1; return result;
    }
    if (marker === 0xDA) break;
    offset += length;
  }
  throw new Error('Missing JPEG fixture segment');
}

describe('offline photography resource build and opaque View loading', () => {
  let tempRoot: string, source: Buffer, pristineModule: string, servedModule: string, bundle: Uint8Array;
  let server: Server | undefined, browser: Browser | undefined, page: Page, frame: Frame;
  let moduleRequests: string[] = [], failModule = false;
  const pristineModules = new Map<string, string>();

  beforeAll(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'poster-photo-'));
    const output = join(tempRoot, 'view');
    await buildPhotoAssets(root, output);
    source = await readFile(join(root, 'packages/view-poster/assets/photos', resource.file));
    pristineModule = await readFile(join(output, resource.module), 'utf8');
    for (const entry of PHOTO_RESOURCES) pristineModules.set(`/${entry.module}`, await readFile(join(output, entry.module), 'utf8'));
    const compiled = await build({
      absWorkingDir: root, stdin: { contents: `import * as photo from './packages/view-poster/src/photo-library.ts'; window.photoForTest=photo;`, resolveDir: root, sourcefile: 'photo-library-test.ts' },
      bundle: true, write: false, platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'],
    });
    bundle = compiled.outputFiles[0]!.contents;
    server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      response.setHeader('Access-Control-Allow-Origin', '*');
      if (path === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><iframe sandbox="allow-scripts" src="/view.html"></iframe>'); return; }
      if (path === '/view.html') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><script type="module" src="./test.js"></script>'); return; }
      if (path === '/test.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(bundle); return; }
      if (path === `/${resource.module}`) {
        moduleRequests.push(request.url!);
        if (failModule) { response.statusCode = 503; response.end('Temporary local asset failure'); return; }
        response.setHeader('Content-Type', 'text/javascript'); response.end(servedModule); return;
      }
      if (pristineModules.has(path)) {
        moduleRequests.push(request.url!);
        response.setHeader('Content-Type', 'text/javascript'); response.end(pristineModules.get(path)); return;
      }
      response.statusCode = 404; response.end();
    });
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
    browser = await chromium.launch({ headless: true }); page = await browser.newPage();
  }, 60000);

  beforeEach(async () => {
    moduleRequests = []; failModule = false; servedModule = pristineModule;
    await page.goto(`http://127.0.0.1:${(server!.address() as import('node:net').AddressInfo).port}`);
    frame = page.frames().find(candidate => candidate.url().endsWith('/view.html'))!;
    await frame.waitForFunction(() => !!(window as any).photoForTest);
  });

  afterAll(async () => {
    await browser?.close();
    if (server) await new Promise<void>(done => server!.close(() => done()));
    if (tempRoot) {
      if (dirname(resolve(tempRoot)) !== resolve(tmpdir()) || !basename(tempRoot).startsWith('poster-photo-')) throw new Error('Unexpected photo-test cleanup path');
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('builds byte-preserving local modules under the View size limit', async () => {
    expect((await readdir(join(tempRoot, 'view'))).sort()).toEqual(PHOTO_RESOURCES.map(entry => entry.module).sort());
    expect(Buffer.byteLength(pristineModule)).toBeLessThan(4 * 1024 * 1024);
    expect(pristineModule).toBe(moduleText(source));
    expect(source.byteLength).toBe(resource.byteLength);
    expect(createHash('sha256').update(source).digest('hex')).toBe(resource.sha256);
    expect(new TextDecoder().decode(bundle)).not.toContain(source.toString('base64').slice(0, 160));
    for (const entry of PHOTO_RESOURCES) {
      const bytes = await readFile(join(root, 'packages/view-poster/assets/photos', entry.file));
      expect(pristineModules.get(`/${entry.module}`)).toBe(moduleText(bytes));
      expect(Buffer.byteLength(pristineModules.get(`/${entry.module}`)!)).toBeLessThan(4 * 1024 * 1024);
      expect(bytes.byteLength).toBe(entry.byteLength);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256);
      expect(validateImageHeader(bytes, entry.mediaType, entry)).toEqual({ width: entry.width, height: entry.height });
    }
  });

  it('fails the build before emitting a module when a pinned image is changed', async () => {
    const alteredRoot = join(tempRoot, 'altered'), photoDir = join(alteredRoot, 'packages/view-poster/assets/photos');
    await mkdir(photoDir, { recursive: true });
    await writeFile(join(photoDir, resource.file), changedImage(source, 'pixels'));
    await expect(buildPhotoAssets(alteredRoot, join(alteredRoot, 'view'))).rejects.toThrow(/SHA-256/);
  });

  it('loads and decodes the photograph in an opaque-origin sandbox, reusing a single module with independent copies', async () => {
    const result = await frame.evaluate(async id => {
      const api = (window as any).photoForTest;
      const [first, second] = await Promise.all([api.loadPhotoResource(id), api.loadPhotoResource(id)]);
      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', first.bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
      const bitmap = await createImageBitmap(new Blob([first.bytes], { type: first.asset.mediaType }));
      const dimensions = { width: bitmap.width, height: bitmap.height }; bitmap.close();
      const independent = first.bytes !== second.bytes && first.asset !== second.asset;
      first.bytes[0] = 0; first.asset.width = 1;
      const third = await api.loadPhotoResource(id);
      return { origin: self.origin, digest, assetId: third.assetId, asset: third.asset, dimensions, independent, firstByte: third.bytes[0], secondByte: second.bytes[0] };
    }, resource.id);
    expect(result).toEqual({ origin: 'null', digest: resource.sha256, assetId, asset: metadata, dimensions: { width: resource.width, height: resource.height }, independent: true, firstByte: source[0], secondByte: source[0] });
    expect(moduleRequests).toEqual([`/${resource.module}`]);
  });

  it('rejects unknown resources without requesting or manufacturing a placeholder', async () => {
    await expect(frame.evaluate(async () => (window as any).photoForTest.loadPhotoResource('missing-photo'))).rejects.toThrow(/未知图片素材/);
    expect(moduleRequests).toEqual([]);
  });

  it.each([
    ['byte length', (bytes: Uint8Array) => moduleText(bytes.subarray(0, bytes.length - 1)), /字节长度/],
    ['dimensions', (bytes: Uint8Array) => moduleText(changedImage(bytes, 'dimensions')), /尺寸与素材记录/],
    ['digest', (bytes: Uint8Array) => moduleText(changedImage(bytes, 'pixels')), /摘要校验/],
    ['module encoding', () => 'export const base64=42;', /编码或字节长度/],
  ] as const)('rejects incorrect %s and permits a later successful retry', async (_name, invalid, expected) => {
    servedModule = invalid(source);
    await expect(frame.evaluate(async id => (window as any).photoForTest.loadPhotoResource(id), resource.id)).rejects.toThrow(expected);
    servedModule = pristineModule;
    const recovered = await frame.evaluate(async id => {
      const value = await (window as any).photoForTest.loadPhotoResource(id); return { assetId: value.assetId, byteLength: value.bytes.byteLength };
    }, resource.id);
    expect(recovered).toEqual({ assetId, byteLength: resource.byteLength });
    expect(moduleRequests).toEqual([`/${resource.module}`, `/${resource.module}?retry=1`]);
  });

  it('retries a failed local module request without reloading the editor', async () => {
    failModule = true;
    await expect(frame.evaluate(async id => (window as any).photoForTest.loadPhotoResource(id), resource.id)).rejects.toThrow();
    failModule = false;
    expect(await frame.evaluate(async id => (await (window as any).photoForTest.loadPhotoResource(id)).assetId, resource.id)).toBe(assetId);
    expect(moduleRequests).toEqual([`/${resource.module}`, `/${resource.module}?retry=1`]);
  });

  it('fills every editorial slot, recomputes fit-aware crops and preserves the input and unrelated elements', async () => {
    const original = templateScene();
    const result = await frame.evaluate(async input => {
      const before = JSON.stringify(input);
      const api = (window as any).photoForTest, first = await api.materializePhotoTemplate(input, 'october-editorial');
      const second = await api.materializePhotoTemplate(first.scene, 'october-journal');
      return { scene: first.scene, originalUntouched: JSON.stringify(input) === before, byteIds: Object.keys(first.assets), byteLength: Object.values(first.assets).map((bytes: any) => bytes.byteLength), secondScene: second.scene, independent: first.assets[Object.keys(first.assets)[0]] !== second.assets[Object.keys(second.assets)[0]] };
    }, original);
    assertPosterScene(result.scene);
    expect(result.originalUntouched).toBe(true); expect(result.independent).toBe(true);
    expect(result.byteIds).toEqual([assetId]); expect(result.byteLength).toEqual([resource.byteLength]);
    expect(result.scene.assets).toEqual({ [assetId]: metadata });
    expect(result.scene.elements.cover).toEqual({ ...original.elements.cover, assetId, crop: centerCrop(resource.width, resource.height, 600, 800), slot: { ...original.elements.cover!.slot, state: 'filled' } });
    expect(result.scene.elements.contain).toEqual({ ...original.elements.contain, assetId, crop: fullCrop(), slot: { ...original.elements.contain!.slot, state: 'filled' } });
    expect(result.scene.elements.other).toEqual(original.elements.other);
    expect(result.secondScene).toEqual(result.scene);
    expect(moduleRequests).toEqual([`/${resource.module}`]);
  });

  it('leaves non-photographic templates alone without loading bytes', async () => {
    const original = initialPosterScene(3);
    const result = await frame.evaluate(async input => {
      const result = await (window as any).photoForTest.materializePhotoTemplate(input, 'other-template');
      return { ...result, independent: result.scene !== input && result.scene.pages !== input.pages };
    }, original);
    expect(result).toEqual({ scene: original, assets: {}, independent: true });
    expect(moduleRequests).toEqual([]);
  });

  it('does not bind an editorial-named slot in an unknown template', async () => {
    const original = templateScene();
    const result = await frame.evaluate(async input => (window as any).photoForTest.materializePhotoTemplate(input, 'unknown-template'), original);
    expect(result).toEqual({ scene: original, assets: {} });
    expect(moduleRequests).toEqual([]);
  });

  it('materializes three distinct premium photographs in the opaque View with independent cached bytes', async () => {
    const inputs = PREMIUM_TEMPLATES.map(template => ({ id: template.id, scene: instantiateTemplate(template.id, 3) }));
    const results = await frame.evaluate(async templates => {
      const api = (window as any).photoForTest;
      return Promise.all(templates.map(async ({ id, scene }) => {
        const before = JSON.stringify(scene), first = await api.materializePhotoTemplate(scene, id), second = await api.materializePhotoTemplate(scene, id);
        const image = Object.values(first.scene.elements).find((element: any) => element.type === 'image') as any;
        const bytes = first.assets[image.assetId], asset = first.scene.assets[image.assetId];
        const bitmap = await createImageBitmap(new Blob([bytes], { type: asset.mediaType }));
        const dimensions = { width: bitmap.width, height: bitmap.height }; bitmap.close();
        const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
        const independent = bytes !== second.assets[image.assetId]; bytes[0] = 0;
        const third = await api.materializePhotoTemplate(scene, id);
        return { id, scene: second.scene, dimensions, digest, independent, origin: self.origin, originalUntouched: JSON.stringify(scene) === before, firstByte: third.assets[image.assetId][0] };
      }));
    }, inputs);
    expect(new Set(results.map(result => result.digest)).size).toBe(3);
    for (const result of results) {
      const entry = PHOTO_RESOURCES.find(photo => photo.id === TEMPLATE_PHOTOS[result.id]!.resource)!;
      assertPosterScene(result.scene);
      expect(result).toMatchObject({ dimensions: { width: entry.width, height: entry.height }, digest: entry.sha256, independent: true, origin: 'null', originalUntouched: true, firstByte: 255 });
      expect(Object.values(result.scene.assets)).toEqual([{ mediaType: 'image/jpeg', width: entry.width, height: entry.height, byteLength: entry.byteLength }]);
      expect(Object.values(result.scene.elements).every(element => !element.slot || element.slot.state === 'filled')).toBe(true);
    }
    expect(moduleRequests.sort()).toEqual(PREMIUM_TEMPLATES.map(template => `/${PHOTO_RESOURCES.find(photo => photo.id === TEMPLATE_PHOTOS[template.id]!.resource)!.module}`).sort());
    // Switching between legacy and new templates retains old image bytes in undo history.
    expect(PHOTO_RESOURCES.reduce((sum, photo) => sum + photo.byteLength, 0)).toBeLessThanOrEqual(POSTER_LIMITS.totalAssetBytes);
  });

  it('loads all autumn cutouts with real alpha and composes ten independent template images in the opaque View', async () => {
    const entries = PHOTO_RESOURCES.filter(entry => entry.collection === 'autumn-market-v1');
    expect(entries).toHaveLength(10);
    const input = instantiateTemplate('autumn-market-collage', 4);
    const result = await frame.evaluate(async ({ entries, scene }) => {
      const api = (window as any).photoForTest, before = JSON.stringify(scene);
      const prepared = await api.materializePhotoTemplate(scene, 'autumn-market-collage');
      const images = await Promise.all(entries.map(async entry => {
        const loaded = await api.loadPhotoResource(entry.id);
        const bitmap = await createImageBitmap(new Blob([loaded.bytes], { type: loaded.asset.mediaType }));
        const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext('2d')!; context.drawImage(bitmap, 0, 0); bitmap.close();
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let transparent = 0, opaque = 0;
        for (let index = 3; index < pixels.length; index += 4) { if (pixels[index] === 0) transparent++; if (pixels[index] === 255) opaque++; }
        const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', loaded.bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
        return { id: entry.id, digest, width: canvas.width, height: canvas.height, transparent, opaque, independent: loaded.bytes !== prepared.assets[loaded.assetId] };
      }));
      return { origin: self.origin, scene: prepared.scene as typeof scene, byteIds: Object.keys(prepared.assets), originalUntouched: JSON.stringify(scene) === before, images };
    }, { entries, scene: input });
    expect(result.origin).toBe('null'); expect(result.originalUntouched).toBe(true); expect(result.byteIds).toHaveLength(10);
    assertPosterScene(result.scene);
    const elements = Object.values(result.scene.elements).filter(element => element.type === 'image');
    expect(elements).toHaveLength(10); expect(new Set(elements.map(element => element.assetId)).size).toBe(10);
    for (const element of elements) expect(element.slot?.state).toBe('filled');
    for (const entry of entries) {
      const image = result.images.find(image => image.id === entry.id)!;
      expect(image).toMatchObject({ digest: entry.sha256, width: entry.width, height: entry.height, independent: true });
      expect(image.transparent).toBeGreaterThan(0); expect(image.opaque).toBeGreaterThan(0);
    }
    expect(moduleRequests.sort()).toEqual(entries.map(entry => `/${entry.module}`).sort());
  });

  it.each(PREMIUM_TEMPLATE_SETS)('$name fills every page image while sharing one immutable asset', async template => {
    const input = instantiateTemplate(template.id, 3), before = structuredClone(input);
    const result = await frame.evaluate(async ({ scene, id }) => {
      const output = await (window as any).photoForTest.materializePhotoTemplate(scene, id);
      return { scene: output.scene as PosterDraftScene, byteKeys: Object.keys(output.assets) };
    }, { scene: input, id: template.id });
    assertPosterScene(result.scene);
    expect(result.scene.pageOrder).toHaveLength(6);
    expect(result.byteKeys).toHaveLength(1);
    const resource = PHOTO_RESOURCES.find(photo => photo.id === TEMPLATE_PHOTOS[template.id]!.resource)!;
    expect(result.byteKeys).toEqual([`photo-${resource.sha256}`]);
    const images = Object.values(result.scene.elements).filter(element => element.type === 'image');
    expect(images.length).toBeGreaterThan(1);
    for (const image of images) {
      expect(image.assetId).toBe(result.byteKeys[0]);
      expect(image.slot?.state).toBe('filled');
      expect(image.crop).toEqual(image.fit === 'contain' ? fullCrop() : centerCrop(resource.width, resource.height, image.width, image.height));
    }
    expect(input).toEqual(before);
    expect(moduleRequests).toEqual([`/${resource.module}`]);
  });

  it('rejects incompatible metadata for the immutable digest asset ID without changing the input', async () => {
    const original = templateScene(); original.assets[assetId] = { ...metadata, width: 1000 };
    const result = await frame.evaluate(async input => {
      const before = JSON.stringify(input);
      try { await (window as any).photoForTest.materializePhotoTemplate(input, 'october-editorial'); return { message: '', unchanged: false }; }
      catch (error) { return { message: String(error), unchanged: JSON.stringify(input) === before }; }
    }, original);
    expect(result.message).toMatch(/october-editorial.*不能绑定不同元数据/); expect(result.unchanged).toBe(true);
  });
});
