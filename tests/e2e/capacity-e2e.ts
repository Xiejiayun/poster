import { disableLocalFonts } from './browser-profiles.ts';
import { contextOptions, expectedHostCspConsole, profileFor } from './browser-profiles.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { unzipSync } from 'fflate';
import { collectSBlobRefs, decodeSValue, isSBlob } from '@unidocs/svalue-codec';
import {
  applyOperations, assertPosterScene, clonePoster, effectivePageSize, importNativePoster, initialPosterScene, instantiateTemplate, pageElementIds,
  PREMIUM_TEMPLATE_SETS, toDraftScene, worldTransform,
  type DraftAsset, type GroupElementV4 as GroupElement, type LocalAssetBytes, type PosterDraftScene, type PosterSnapshot, type TextElementV4 as TextElement,
} from '@unidocs/doctype-poster';
import type { Browser, Download, FrameLocator, Page } from 'playwright';
import type { PosterRegistration } from '../../scripts/dev-local.ts';
import { CAPACITY_RESOURCES, VerificationLifecycle, observeOwnedContext, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';
import { decodeDraft, type DecodedDraft } from '../../packages/view-poster/src/draft-codec.js';

const ROOT = resolve(import.meta.dirname, '../..');
const IFRAME = 'iframe[title="当前版本 · 文档视图"]';
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const SOURCES = [
  { template: 'atelier-editorial-set', photo: 'atelier-still-life', elements: 95 },
  { template: 'slow-coffee-set', photo: 'coffee-still-life', elements: 110 },
  { template: 'cyanotype-exhibition-set', photo: 'anna-atkins-ferns', elements: 132 },
] as const;
const FONT_IDS = ['bodoni-regular', 'dm-bold', 'dm-regular', 'noto-regular', 'noto-serif-bold', 'noto-serif-regular'];
type NativeDesign = Awaited<ReturnType<typeof importNativePoster>>;
interface Photo extends DraftAsset { id: string; file: string; sha256: string }
interface Evidence { name: string; [key: string]: unknown }

/** The expected document is assembled from source definitions and raw shipped
 * photographs. No View template insertion, materializer, clipboard or exported
 * document is used to manufacture the expected result. */
async function sourceOracle(): Promise<NativeDesign> {
  const manifest = JSON.parse(await readFile(join(ROOT, 'packages/view-poster/assets/photos/manifest.json'), 'utf8')) as Photo[];
  const scene = initialPosterScene(4), assets: LocalAssetBytes = {};
  scene.pageOrder = []; scene.pages = {};
  for (const [index, source] of SOURCES.entries()) {
    let serial = 0;
    const seed = instantiateTemplate(source.template, { targetVersion: 4, idFactory: prefix => `source-${index}-${prefix}-${++serial}` });
    assert.equal(seed.pageOrder.length, 6); assert.equal(Object.keys(seed.elements).length, source.elements);
    seed.pageOrder.forEach(id => assert.deepEqual(effectivePageSize(seed, id), { width: 1200, height: 1600 }));
    const photo = manifest.find(entry => entry.id === source.photo); assert(photo);
    const bytes = Uint8Array.from(await readFile(join(ROOT, 'packages/view-poster/assets/photos', photo.file)));
    assert.equal(digest(bytes), photo.sha256); assert.equal(bytes.length, photo.byteLength);
    const assetId = `source-photo-${photo.sha256}`;
    seed.assets[assetId] = { width: photo.width, height: photo.height, byteLength: photo.byteLength, mediaType: photo.mediaType };
    let images = 0;
    for (const element of Object.values(seed.elements)) if (element.type === 'image') {
      assert.equal(element.slot?.key, 'premium-photo'); images++;
      const ratio = photo.width / photo.height, frame = element.width / element.height;
      const width = frame / ratio, height = ratio / frame;
      element.crop = element.fit === 'contain' ? { x: 0, y: 0, width: 1, height: 1 }
        : ratio > frame ? { x: (1 - width) / 2, y: 0, width, height: 1 }
          : { x: 0, y: (1 - height) / 2, width: 1, height };
      element.assetId = assetId; element.slot!.state = 'filled';
    }
    assert.equal(images, 3);
    scene.pageOrder.push(...seed.pageOrder); Object.assign(scene.pages, seed.pages);
    Object.assign(scene.elements, seed.elements); Object.assign(scene.assets, seed.assets); Object.assign(scene.fonts, seed.fonts);
    assets[assetId] = bytes;
  }
  assertPosterScene(scene);
  assert.equal(scene.pageOrder.length, 18); assert.equal(Object.keys(scene.elements).length, 337);
  assert.equal(Object.values(assets).reduce((sum, bytes) => sum + bytes.length, 0), 563814);
  assert.deepEqual(Object.keys(scene.fonts).sort(), FONT_IDS);
  return { scene, assets };
}

/** Normalize only generated identity. Content, geometry, font metadata, page
 * order, tree order and image bytes remain part of the exact comparison. */
function normalized({ scene, assets }: NativeDesign): PosterDraftScene {
  assertPosterScene(scene);
  assert(scene.schemaVersion === 4, 'Current picker and native acceptance must retain v4');
  const next = clonePoster(scene), ids = new Map<string, string>(), photos = new Map<string, string>();
  let serial = 0;
  const visit = (id: string) => {
    assert(!ids.has(id), 'Every element must be reachable exactly once'); ids.set(id, `element-${++serial}`);
    const element = scene.elements[id]; if (element.type === 'group') element.childIds.forEach(visit);
  };
  scene.pageOrder.forEach((id, index) => { ids.set(id, `page-${index + 1}`); scene.pages[id].childIds.forEach(visit); });
  assert.equal(serial, Object.keys(scene.elements).length, 'No unreachable elements may disappear during normalization');
  for (const [id, metadata] of Object.entries(scene.assets)) {
    const bytes = assets[id]; assert(bytes, `Missing photo bytes: ${id}`); assert.equal(bytes.length, metadata.byteLength);
    photos.set(id, `photo-${digest(bytes)}`);
  }
  assert.equal(new Set(photos.values()).size, photos.size, 'Repeated frames must share a single photo record');
  assert.deepEqual(Object.keys(assets).sort(), Object.keys(scene.assets).sort());
  next.pageOrder = scene.pageOrder.map(id => ids.get(id)!);
  next.pages = Object.fromEntries(scene.pageOrder.map(id => [ids.get(id)!, { ...clonePoster(scene.pages[id]), childIds: scene.pages[id].childIds.map(child => ids.get(child)!) }]));
  next.elements = Object.fromEntries([...ids].filter(([id]) => scene.elements[id]).map(([id, normalizedId]) => {
    const element = clonePoster(scene.elements[id]);
    if (element.type === 'group') element.childIds = element.childIds.map(child => ids.get(child)!);
    if (element.type === 'image' && element.assetId) element.assetId = photos.get(element.assetId)!;
    return [normalizedId, element];
  }));
  next.assets = Object.fromEntries([...photos].map(([id, photo]) => [photo, clonePoster(scene.assets[id])]));
  // Native JSON and Host serialization both normalize negative zero.
  return JSON.parse(JSON.stringify(next)) as PosterDraftScene;
}

function exactDesign(actual: NativeDesign, expected: NativeDesign): void {
  assert.deepEqual(normalized(actual), normalized(expected), 'Every page, layer, text, transform, font and photo must match the independent source oracle');
  const sources = new Map(Object.values(expected.assets).map(bytes => [digest(bytes), bytes]));
  for (const bytes of Object.values(actual.assets)) assert.deepEqual(Uint8Array.from(bytes), sources.get(digest(bytes)), 'Actual Host photo bytes must equal an original source file');
}

function sharedPhotos(snapshot: PosterSnapshot): void {
  assert.equal(Object.keys(snapshot.assets).length, 3);
  for (const asset of Object.values(snapshot.assets)) assert(isSBlob(asset.blob), 'Formal photographs must be real branded SDK SBlob values');
  assert.equal(Object.keys(collectSBlobRefs(snapshot as never)).length, 3, 'Exactly three distinct Host blobs serve all photo frames');
  const references = Object.values(snapshot.elements).filter(element => element.type === 'image').map(element => element.assetId);
  assert.equal(references.length, 9); assert(references.every(id => id && snapshot.assets[id]));
  assert.deepEqual(Object.keys(snapshot.assets).map(id => references.filter(value => value === id).length).sort(), [3, 3, 3]);
  assert.equal(Object.values(snapshot.assets).reduce((sum, asset) => sum + asset.byteLength, 0), 563814);
}

function headline(scene: PosterDraftScene, pageId: string): string {
  const ids = pageElementIds(scene, pageId).filter(id => scene.elements[id].type === 'text' && /[\u3400-\u9fff]/.test((scene.elements[id] as TextElement).text));
  ids.sort((a, b) => (scene.elements[b] as TextElement).defaultStyle.fontSize - (scene.elements[a] as TextElement).defaultStyle.fontSize);
  assert(ids[0], 'Every acceptance page must include a Chinese headline'); return ids[0];
}

/** Independent geometry for grouping the real 33-layer exhibition route page,
 * then five UI-style copies of that group. The result remains eighteen pages. */
function denseOracle(source: NativeDesign, copies: number): NativeDesign {
  assert(source.scene.schemaVersion === 4);
  const scene = clonePoster(source.scene), pageId = scene.pageOrder[16], children = [...scene.pages[pageId].childIds];
  assert.equal(children.length, 33);
  const corners = children.flatMap(id => {
    const e = scene.elements[id], t = e.transform;
    assert.notEqual(e.type, 'group'); assert.equal(e.hidden, false); assert.equal(e.locked, false);
    return [[0, 0], [e.width, 0], [0, e.height], [e.width, e.height]].map(([x, y]) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]]);
  });
  const x = Math.min(...corners.map(p => p[0])), y = Math.min(...corners.map(p => p[1]));
  const group: GroupElement = {
    type: 'group', name: '组合', width: Math.max(.1, Math.max(...corners.map(p => p[0])) - x), height: Math.max(.1, Math.max(...corners.map(p => p[1])) - y),
    transform: [1, 0, 0, 1, x, y], opacity: 1, hidden: false, locked: false, childIds: children, blendMode: 'normal', shadow: null,
  };
  for (const id of children) { scene.elements[id].transform[4] -= x; scene.elements[id].transform[5] -= y; }
  scene.elements['capacity-group'] = group; scene.pages[pageId].childIds = ['capacity-group'];
  for (let copy = 1; copy <= copies; copy++) {
    const id = `capacity-group-${copy}`, copied = clonePoster(group);
    copied.childIds = children.map((child, index) => { const childId = `${id}-child-${index}`; scene.elements[childId] = clonePoster(scene.elements[child]); return childId; });
    copied.name += ' 副本'.repeat(copy); copied.transform[4] += 24 * copy; copied.transform[5] += 24 * copy;
    scene.elements[id] = copied; scene.pages[pageId].childIds.push(id);
  }
  assertPosterScene(scene); assert.equal(Object.keys(scene.elements).length, 338 + 34 * copies);
  return { scene, assets: source.assets };
}

async function drawn(editor: FrameLocator): Promise<void> {
  await editor.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 });
  await editor.locator('.canvas-viewport canvas').first().evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  assert.equal(await editor.locator('.canvas-error').count(), 0, 'Capacity documents must render without a canvas error');
  await editor.locator('.preflight').getByText('字体覆盖完整', { exact: true }).waitFor({ timeout: 90_000 });
  const preflight = await editor.locator('.preflight').innerText();
  assert(!preflight.includes('处文字溢出'));
}

/** One clean offline BrowserContext per SVG prevents another page, the editor's
 * font cache or installed fonts from making a non-portable file appear valid. */
async function compareOfflineSvg(browser: Browser, svg: Uint8Array, png: Buffer, actual: NativeDesign, pageId: string,
  ownership: { lifecycle: VerificationLifecycle; role: string; observe(page: Page): void; errors: string[] }) {
  const scene = actual.scene, size = effectivePageSize(scene, pageId), titleId = headline(scene, pageId), title = scene.elements[titleId] as TextElement, matrix = worldTransform(scene, titleId);
  const corners = [[0, 0], [title.width, 0], [0, title.height], [title.width, title.height]].map(([x, y]) => [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]]);
  const bounds = { left: Math.max(0, Math.floor(Math.min(...corners.map(p => p[0])))), top: Math.max(0, Math.floor(Math.min(...corners.map(p => p[1])))), right: Math.min(size.width, Math.ceil(Math.max(...corners.map(p => p[0])))), bottom: Math.min(size.height, Math.ceil(Math.max(...corners.map(p => p[1])))) };
  const ids = pageElementIds(scene, pageId), texts = ids.filter(id => scene.elements[id].type === 'text').map(id => ({ id, text: (scene.elements[id] as TextElement).text }));
  const imageLayers = ids.flatMap(id => { const e = scene.elements[id]; return e.type === 'image' ? [{ id, assetId: e.assetId! }] : []; });
  const fonts = [...new Set(ids.flatMap(id => { const e = scene.elements[id]; return e.type === 'text' && 'defaultStyle' in e ? [e.defaultStyle.fontId, ...e.runs.map(run => run.style.fontId)] : []; }))].map(id => scene.fonts[id]);
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
  ownership.lifecycle.own(ownership.role, () => context.close());
  observeOwnedContext(context, ownership.observe);
  try {
    const requests: string[] = []; await context.route('**/*', route => { requests.push(route.request().url()); return route.abort(); });
    const page = await context.newPage(), errors = ownership.errors;
    const localFontsDisabled = await disableLocalFonts(page);
    await page.setContent('<!doctype html><meta charset="utf-8"><title>Independent offline SVG verification</title>');
    const result = await page.evaluate(async ({ svg, png, width, height, bounds, texts, imageLayers }) => {
      const markup = new TextDecoder().decode(Uint8Array.from(atob(svg), char => char.charCodeAt(0)));
      const doc = new DOMParser().parseFromString(markup, 'image/svg+xml'), style = doc.querySelector('style')?.textContent ?? '';
      const pixels: Uint8ClampedArray[] = [];
      for (const [base64, type] of [[png, 'image/png'], [svg, 'image/svg+xml']]) {
        const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0)), image = new Image(), url = URL.createObjectURL(new Blob([bytes], { type }));
        try {
          image.src = url; await image.decode();
          if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error('Export dimensions changed');
          const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
          const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); pixels.push(context.getImageData(0, 0, width, height).data);
          canvas.width = 0; canvas.height = 0;
        } finally { URL.revokeObjectURL(url); }
      }
      let total = 0, titleTotal = 0, titleChannels = 0;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let channel = 0; channel < 4; channel++) {
        const at = (y * width + x) * 4 + channel, delta = Math.abs(pixels[0][at] - pixels[1][at]); total += delta;
        if (x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom) { titleTotal += delta; titleChannels++; }
      }
      return {
        parseErrors: doc.querySelectorAll('parsererror').length, style,
        textNodes: doc.querySelectorAll('text').length,
        texts: texts.map(({ id, text }) => { const glyphs = doc.getElementById(`poster:glyphs:${id}`) ?? doc.getElementById(id); const paths = [...(glyphs?.querySelectorAll('path') ?? [])]; return { id, outlined: !text.trim() || paths.length > 0 && paths.every(path => !!path.getAttribute('d')) }; }),
        hrefs: [...doc.querySelectorAll('[href]')].map(element => element.getAttribute('href')!),
        imageDefinitions: doc.querySelectorAll('image').length,
        images: imageLayers.map(({ id, assetId }) => { const ref = doc.getElementById(id)?.querySelector('use')?.getAttribute('href'); return { id, assetId, href: ref?.startsWith('#') ? doc.getElementById(ref.slice(1))?.getAttribute('href') : null }; }),
        meanDelta: total / pixels[0].length, headlineMeanDelta: titleTotal / titleChannels,
      };
    }, { svg: Buffer.from(svg).toString('base64'), png: png.toString('base64'), ...size, bounds, texts, imageLayers });
    assert.equal(result.parseErrors, 0); assert(result.texts.every(item => item.outlined), 'All Chinese and Latin text must have explicit glyph outlines in each standalone v4 SVG');
    assert.equal(result.textNodes, 0, 'V4 SVG must not depend on device text layout; native acceptance above verifies every editable text and run exactly');
    assert(result.hrefs.every(href => href.startsWith('#') || href.startsWith('data:')), 'Standalone SVG must not reference sibling files or remote resources');
    assert(!/local\s*\(|@import|https?:|file:/i.test(result.style));
    const fontFaces = result.style.match(/@font-face\s*\{[^}]+\}/g) ?? [];
    assert.equal(fontFaces.length, 0, 'V4 outlined SVG embeds no browser font program; outline identity is verified by native content and offline pixels');
    assert.equal(result.imageDefinitions, new Set(imageLayers.map(image => image.assetId)).size);
    for (const image of result.images) {
      const prefix = `data:${scene.assets[image.assetId].mediaType};base64,`, href = image.href; assert(typeof href === 'string' && href.startsWith(prefix));
      assert.deepEqual(Buffer.from(href.slice(prefix.length), 'base64'), Buffer.from(actual.assets[image.assetId]), 'Each standalone SVG keeps original photo bytes');
    }
    assert(result.meanDelta < 1, `Offline SVG/PNG full-page mean difference: ${result.meanDelta}`);
    assert(result.headlineMeanDelta < 4, `Offline SVG/PNG headline mean difference: ${result.headlineMeanDelta}`);
    assert.deepEqual(errors, []); assert.deepEqual(requests, [], 'Portable SVG must make no network request');
    return { localFontsDisabled, meanDelta: result.meanDelta, headlineMeanDelta: result.headlineMeanDelta, fonts: fonts.map(font => `${font.family} ${font.weight}`), photoFrames: imageLayers.length };
  } finally { await ownership.lifecycle.release(ownership.role); }
}

/** Actual UI/Host acceptance for eighteen template pages and a separate 508
 * element case. It creates its own v4 documents and leaves the caller's design
 * untouched; failures stay visible for the enclosing runner's screenshot. */
export async function runCapacityE2e({ page, registration, output, check }: {
  page: Page; registration: PosterRegistration; output: string; check(name: string, work: () => Promise<void>): Promise<void>;
}): Promise<void> {
  const browser = page.context().browser(); assert(browser);
  const originalUrl = page.url(), directory = join(output, 'capacity'); await mkdir(directory, { recursive: true });
  const editor = page.frameLocator(IFRAME), evidence: Evidence[] = [], expected = await sourceOracle();
  const errors: string[] = [], unexpectedConsole: string[] = [];
  const lifecycle = new VerificationLifecycle(CAPACITY_RESOURCES, { pageErrors: errors, unexpectedConsole });
  const observe = (target: Page) => {
    target.on('pageerror', error => errors.push(error.message));
    target.on('console', message => {
      if (message.type() === 'error' && !expectedHostCspConsole(profileFor(browser).engine, message.text(), message.location().url, registration.urls.portal)) unexpectedConsole.push(`${message.text()} (${message.location().url})`);
    });
  };
  const undo = editor.getByRole('button', { name: '撤销', exact: true }), redo = editor.getByRole('button', { name: '重做', exact: true });
  let documentId = '', version = 0, serial = 0, actual: NativeDesign, edited: NativeDesign, originalDocumentId = '', originalVersion = 0, nativePath = '';
  let saved: PosterSnapshot;
  const documentUrl = (id = documentId) => `${registration.urls.portal}/portal/#/d/${id}`;
  async function ready(target = page, at = version) {
    const view = target.frameLocator(IFRAME);
    await view.locator(`[data-testid="poster-editor"][data-version="${at}"]`).waitFor({ timeout: 90_000 });
    await view.locator('.canvas-viewport canvas').first().waitFor({ timeout: 90_000 });
    await view.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 });
    assert.equal(await target.locator(IFRAME).getAttribute('sandbox'), 'allow-scripts');
  }
  async function create(name: string) {
    await page.goto(`${registration.urls.portal}/portal/`); await page.getByRole('button', { name: '新建文档', exact: true }).click();
    await page.getByLabel('名称', { exact: true }).fill(`M2 capacity · ${name}`);
    await page.getByLabel('文档类型', { exact: true }).selectOption(registration.documentType);
    await page.getByRole('button', { name: '创建', exact: true }).click(); await page.waitForURL(/#\/d\//);
    documentId = decodeURIComponent(page.url().split('#/d/')[1]!.split('/')[0]!); version = 0; await ready();
    const initial = await snapshot(); assert.equal(initial.schemaVersion, 4); assert.equal(Object.keys(initial.elements).length, 0);
  }
  async function snapshot(target = page): Promise<PosterSnapshot> {
    const bytes = await target.evaluate(async url => { const response = await fetch(url); if (!response.ok) throw new Error(`Capacity snapshot HTTP ${response.status}`); return Array.from(new Uint8Array(await response.arrayBuffer())); }, `${registration.urls.portal}/api/v1/tenants/${registration.tenantId}/documents/${documentId}/versions/${version}/snapshot`);
    return decodeSValue(Uint8Array.from(bytes)) as unknown as PosterSnapshot;
  }
  async function save() {
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'true', 'This acceptance save must create a real Host version');
    await editor.getByTestId('save-version').click(); version++; await ready();
    await editor.locator('[data-testid="save-version"]:not(:disabled)').waitFor({ timeout: 90_000 });
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
  }
  async function download(format: 'poster' | 'png', name: string, target = page) {
    const view = target.frameLocator(IFRAME); await view.getByLabel('导出格式', { exact: true }).selectOption(format);
    if (format === 'png') await view.getByLabel('导出倍率', { exact: true }).selectOption('1');
    const pending = target.waitForEvent('download', { timeout: 90_000 }); await view.getByTestId('export').click();
    const path = join(directory, `${++serial}-${name}.${format}`); await (await pending).saveAs(path);
    return { path, bytes: await readFile(path) };
  }
  async function native(name: string, oracle: NativeDesign, target = page) {
    const file = await download('poster', name, target), imported = await importNativePoster(file.bytes); exactDesign(imported, oracle);
    return { ...file, imported };
  }
  async function persistedCleanDraft(oracle: NativeDesign, previous?: DecodedDraft): Promise<DecodedDraft & { sha256: string }> {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      // The Host owns this IndexedDB. Read its committed row without changing
      // the opaque View's draft or substituting an in-memory editor snapshot.
      const raw = await page.evaluate(async input => {
        if (!(await indexedDB.databases()).some(database => database.name === 'unidocs-view-drafts')) throw new Error('The actual Host draft database is missing');
        const db = await new Promise<IDBDatabase>((done, fail) => { const request = indexedDB.open('unidocs-view-drafts'); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
        try {
          const rows = await new Promise<{ scope: string; baseVersionIdx: number; bytes: ArrayBuffer; state: { dirty?: boolean } }[]>((done, fail) => {
            const request = db.transaction('drafts', 'readonly').objectStore('drafts').getAll(); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error);
          });
          const matches = rows.filter(row => JSON.parse(row.scope)[2] === input.documentId && row.baseVersionIdx === input.version);
          if (matches.length > 1) throw new Error('Multiple Host drafts match the capacity document/version');
          const row = matches[0]; return row ? { bytes: Array.from(new Uint8Array(row.bytes)), dirty: row.state?.dirty } : null;
        } finally { db.close(); }
      }, { documentId, version });
      const status = await editor.getByTestId('poster-editor').getAttribute('data-status');
      if (raw?.dirty === false && status === `已保存为 v${version}`) {
        const bytes = Uint8Array.from(raw.bytes), decoded = decodeDraft(bytes);
        assert.equal(decoded.state.dirty, false); assert.deepEqual(decoded.missingSavedAssetIds, []);
        exactDesign({ scene: decoded.state.scene, assets: decoded.bytes }, oracle);
        exactDesign({ scene: decoded.state.savedScene, assets: decoded.bytes }, oracle);
        assert.equal(decoded.state.redo.length, 0); assert(decoded.state.undo.length > 0);
        exactDesign({ scene: decoded.state.undo.at(-1)!, assets: decoded.bytes }, denseOracle(edited, 4));
        if (previous) {
          assert.deepEqual(decoded.state, previous.state, 'Redo must persist the exact saved scene and complete Undo/Redo history before reload');
          assert.deepEqual(decoded.bytes, previous.bytes, 'Redo must retain every actual Host draft resource byte');
        }
        return { ...decoded, sha256: digest(bytes) };
      }
      await pause(100);
    }
    throw new Error('The actual Host draft did not acknowledge the clean capacity scene before reload');
  }
  async function settings(format: 'png' | 'svg', scope: 'all' | 'current') {
    await editor.getByLabel('导出格式', { exact: true }).selectOption(format);
    if (format === 'png') await editor.getByLabel('导出倍率', { exact: true }).selectOption('1');
    await editor.getByRole('button', { name: '导出设置', exact: true }).click();
    const dialog = editor.getByRole('dialog', { name: '导出设置', exact: true });
    await dialog.getByLabel('导出页面', { exact: true }).selectOption(scope); await dialog.getByLabel('导出透明背景', { exact: true }).uncheck();
    await dialog.getByRole('button', { name: '完成设置', exact: true }).click();
  }
  async function fresh(oracle: NativeDesign, formal: PosterSnapshot, name: string) {
    const context = await browser!.newContext(contextOptions(browser!));
    const role = `capacity-${name}`; lifecycle.own(role, () => context.close()); observeOwnedContext(context, observe);
    try {
      // Cookie-only auth: no draft IndexedDB, localStorage or font cache is copied.
      await context.addCookies(await page.context().cookies()); const reader = await context.newPage();
      await reader.goto(documentUrl()); await ready(reader);
      assert.equal(await reader.frameLocator(IFRAME).getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
      assert.deepEqual(await snapshot(reader), formal); await native(name, oracle, reader);
      assert.deepEqual(errors, []);
    } finally { await lifecycle.release(role); }
  }
  async function svgDownloads(): Promise<{ name: string; bytes: Buffer }[]> {
    await settings('svg', 'all'); const events: Download[] = [];
    let targetCount = 1, delivered: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    const collect = (download: Download) => { events.push(download); if (events.length >= targetCount) delivered?.(); };
    page.on('download', collect);
    try {
      const first = page.waitForEvent('download', { timeout: 180_000 });
      await editor.getByTestId('export').click();
      const batch = editor.getByRole('dialog', { name: 'SVG 分批下载', exact: true });
      const refusal = editor.locator('.notice').filter({ hasText: /SVG.*(?:失败|超过|无法)/ });
      await Promise.race([
        first.then(() => 'single'), batch.waitFor({ timeout: 180_000 }).then(() => 'batch'),
        refusal.waitFor({ timeout: 180_000 }).then(async () => { throw new Error(`SVG export refused: ${await refusal.innerText()}`); }),
      ]);
      let count = 1;
      if (await batch.isVisible()) {
        count = await batch.locator('li').count(); assert(count > 1);
        await batch.getByRole('button', { name: `下载全部 ${count} 包`, exact: true }).click();
        await batch.waitFor({ state: 'hidden', timeout: 180_000 });
      }
      await first;
      await editor.locator('[data-testid="export"]:not(:disabled)').waitFor({ timeout: 180_000 });
      targetCount = count;
      if (events.length < count) await new Promise<void>((done, fail) => {
        delivered = done; timer = setTimeout(() => fail(new Error(`Only ${events.length}/${count} SVG ZIP download events arrived`)), 30_000);
      });
      assert.equal(events.length, count, 'Every planned SVG ZIP must be downloaded');
      const files: { name: string; bytes: Buffer }[] = [];
      for (const [index, event] of events.entries()) {
        assert.match(event.suggestedFilename(), /\.zip$/i);
        const path = join(directory, `all-pages-${index + 1}.zip`); await event.saveAs(path); const bytes = await readFile(path);
        assert(bytes.length <= 16 * 1024 * 1024); files.push({ name: event.suggestedFilename(), bytes });
      }
      return files;
    } finally { if (timer) clearTimeout(timer); page.off('download', collect); }
  }

  await runWithLifecycle({ lifecycle, business: async () => {
  await check('M2 real picker combines three premium sets into 18 pages, 337 editable elements, 9 photo frames and 6 fonts', async () => {
    await create('eighteen real template pages'); let elements = 0;
    for (const [index, source] of SOURCES.entries()) {
      if (index) { await editor.locator('.page-tab').last().click(); await drawn(editor); }
      await editor.getByRole('button', { name: '设计', exact: true }).click();
      if (await editor.getByTestId('template-detail').isVisible()) await editor.getByTestId('template-detail-back').click();
      await editor.getByRole('button', { name: '质感精选', exact: true }).click();
      const template = PREMIUM_TEMPLATE_SETS.find(item => item.id === source.template)!;
      await editor.getByLabel('搜索模板', { exact: true }).fill(template.name);
      const card = editor.getByTestId(`template-${source.template}`); await card.locator('img.page-preview').waitFor({ timeout: 90_000 });
      await card.click(); await editor.getByTestId('template-detail').waitFor(); await editor.getByTestId('template-insert-all').click();
      elements += source.elements;
      await editor.locator(`[data-testid="poster-editor"][data-element-count="${elements}"]`).waitFor({ timeout: 90_000 });
      assert.equal(await editor.locator('.page-tab').count(), (index + 1) * 6); await drawn(editor);
    }
    actual = (await native('picker-source-oracle', expected)).imported;
    assert.equal(Object.keys(actual.scene.elements).length, 337); assert.deepEqual(Object.keys(actual.scene.fonts).sort(), FONT_IDS);
    evidence.push({ name: 'picker', documentId, schemaVersion: 4, pages: 18, elements: 337, photoFrames: 9, uniquePhotos: 3, photoBytes: 563814, fonts: FONT_IDS, oracle: 'instantiateTemplate definitions plus manifest-verified original photo bytes; independent composition and ID normalization' });
  });
  await check('M2 every one of 18 thumbnails and page switches renders, and a deep-page text edit supports exact Undo/Redo', async () => {
    const previews: string[] = [];
    for (const [index, id] of actual.scene.pageOrder.entries()) {
      const tab = editor.getByTestId(`page-${id}`); await tab.scrollIntoViewIfNeeded();
      const thumbnail = tab.locator('img.page-preview'); await thumbnail.waitFor({ timeout: 90_000 });
      await thumbnail.evaluate(async element => { const image = element as HTMLImageElement; await image.decode(); if (!image.naturalWidth) throw new Error('Empty page thumbnail'); });
      previews.push((await thumbnail.getAttribute('src'))!); await tab.click(); await drawn(editor);
      assert.equal(await tab.getAttribute('aria-pressed'), 'true'); assert.match(await editor.locator('.canvas-meta').innerText(), new RegExp(actual.scene.pages[id].name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      evidence.push({ name: 'page-switch', page: index + 1, pageName: actual.scene.pages[id].name, thumbnail: true });
    }
    assert.equal(new Set(previews).size, 18, 'The eighteen different source pages must have distinct thumbnails');
    const last = actual.scene.pageOrder[17], id = headline(actual.scene, last);
    const sourceLast = expected.scene.pageOrder[17], sourceId = headline(expected.scene, sourceLast);
    edited = { scene: applyOperations(expected.scene, [{ type: 'updateText', elementId: sourceId, text: '慢看万物' }]), assets: expected.assets };
    await editor.getByRole('button', { name: '图层', exact: true }).click(); await editor.getByTestId(`layer-${id}`).click();
    await editor.getByRole('button', { name: '编辑富文本与弧文…', exact: true }).click();
    const dialog = editor.getByRole('dialog', { name: '富文本编辑', exact: true }); await dialog.getByLabel('富文本内容', { exact: true }).fill('慢看万物'); await dialog.getByRole('button', { name: '完成编辑', exact: true }).click(); await drawn(editor);
    await native('deep-page-edited', edited); await undo.click(); await native('deep-page-undo', expected);
    await redo.click(); actual = (await native('deep-page-redo', edited)).imported;
    evidence.push({ name: 'deep-page-edit', page: 18, text: '慢看万物', undoExact: true, redoExact: true });
  });
  await check('M2 eighteen pages save through the actual Host and reopen identically in reload and a fresh cookie-only context', async () => {
    await save(); saved = await snapshot(); sharedPhotos(saved);
    exactDesign({ scene: toDraftScene(saved), assets: actual.assets }, edited);
    const file = await native('eighteen-saved', edited); nativePath = file.path;
    originalDocumentId = documentId; originalVersion = version;
    await page.reload(); await ready(); assert.deepEqual(await snapshot(), saved);
    await native('eighteen-reload', edited); await fresh(edited, saved, 'eighteen-fresh-context');
    evidence.push({ name: 'eighteen-host-reopen', documentId, version, freshContext: true, realSBlobs: 3 });
  });
  await check('M2 native export imports into a fresh v4 document and preserves exactly 3 real shared SBlobs across 9 image frames', async () => {
    await create('native import into fresh document'); await editor.getByTestId('native-upload').setInputFiles(nativePath);
    await editor.locator('[data-testid="poster-editor"][data-element-count="337"][data-dirty="true"]').waitFor({ timeout: 90_000 });
    actual = (await native('native-fresh-document', edited)).imported; await save(); const imported = await snapshot(); sharedPhotos(imported);
    assert.deepEqual(imported, saved, 'Native reimport preserves exact IDs, source content and Host content-addressed image references');
    await page.reload(); await ready(); await native('native-reload', edited); await fresh(edited, imported, 'native-fresh-context');
    evidence.push({ name: 'native-fresh-document', documentId, version, realSBlobs: 3, photoFrames: 9, originalPhotoBytes: true });
    documentId = originalDocumentId; version = originalVersion; await page.goto(documentUrl()); await ready();
    actual = (await native('return-to-source', edited)).imported;
  });
  await check('M2 all 18 SVG pages download and render independently offline with installed fonts disabled', async () => {
    const archives = await svgDownloads(), entries = archives.flatMap(archive => Object.entries(unzipSync(archive.bytes)));
    assert.equal(entries.length, 18); assert.equal(new Set(entries.map(([name]) => name)).size, 18);
    assert(entries.every(([name]) => /^\d{2}-.+\.svg$/.test(name))); entries.sort(([a], [b]) => a.localeCompare(b));
    await settings('png', 'current');
    for (const [index, [name, svg]] of entries.entries()) {
      assert(name.startsWith(`${String(index + 1).padStart(2, '0')}-`)); const id = actual.scene.pageOrder[index];
      await writeFile(join(directory, `${String(index + 1).padStart(2, '0')}-standalone.svg`), svg);
      await editor.getByTestId(`page-${id}`).click(); await drawn(editor);
      const png = await download('png', `page-${index + 1}`);
      const comparison = await compareOfflineSvg(browser, svg, png.bytes, actual, id, { lifecycle, role: `capacity-offline-${index + 1}`, observe, errors });
      evidence.push({ name: 'independent-offline-svg', page: index + 1, svg: name, bytes: svg.length, offline: true, ...comparison });
    }
    evidence.push({ name: 'svg-archives', archives: archives.map(archive => ({ name: archive.name, bytes: archive.bytes.length })), standalonePages: 18 });
  });
  await check('M2 actual UI group duplication reaches 508 elements within 18 pages and survives save, Undo/Redo and fresh reopen', async () => {
    const id = actual.scene.pageOrder[16]; await editor.getByTestId(`page-${id}`).click(); await drawn(editor);
    assert.equal(actual.scene.pages[id].childIds.length, 33);
    await editor.getByRole('button', { name: '图层', exact: true }).click();
    await editor.getByRole('region', { name: '设计画布工作区', exact: true }).press('Control+a');
    await editor.getByRole('button', { name: '组合所选', exact: true }).click();
    await editor.locator('[data-testid="poster-editor"][data-element-count="338"]').waitFor();
    await native('dense-grouped', denseOracle(edited, 0));
    for (let copy = 1; copy <= 5; copy++) {
      await editor.getByRole('button', { name: '复制所选', exact: true }).click();
      await editor.locator(`[data-testid="poster-editor"][data-element-count="${338 + 34 * copy}"]`).waitFor({ timeout: 90_000 });
    }
    const dense = denseOracle(edited, 5); actual = (await native('dense-508', dense)).imported;
    assert.equal(await editor.locator('.page-tab').count(), 18); await drawn(editor); await save();
    const denseSaved = await snapshot(); sharedPhotos(denseSaved);
    const savedDraft = await persistedCleanDraft(dense);
    await undo.click(); await native('dense-undo-474', denseOracle(edited, 4));
    await redo.click(); await native('dense-redo-508', dense);
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false', 'Redo returns to the exact committed 508-element document');
    const redoDraft = await persistedCleanDraft(dense, savedDraft);
    await page.reload(); await ready(); assert.deepEqual(await snapshot(), denseSaved);
    await native('dense-reload-508', dense); await fresh(dense, denseSaved, 'dense-fresh-context-508');
    await editor.getByTestId(`page-${id}`).click(); await drawn(editor); await page.screenshot({ path: join(directory, 'dense-508-editor.png'), fullPage: true });
    evidence.push({ name: 'dense-508', documentId, version, pages: 18, elements: 508, groupedSourcePage: 17, originalPageElements: 33, groupCopies: 5, undoElements: 474, realSBlobs: 3, save: true, reload: true, freshContext: true,
      persistedDraft: { savedSha256: savedDraft.sha256, redoSha256: redoDraft.sha256, exactSceneHistoryAndResources: true } });
  });
  if (originalUrl && originalUrl !== 'about:blank') { await page.goto(originalUrl); await editor.getByTestId('poster-editor').waitFor({ timeout: 90_000 }); }
  }, publish: async final => {
    await writeFile(join(directory, 'evidence.json'), JSON.stringify({ oracle: 'Independent template definitions and verified source photos; no first-export oracle', checks: evidence,
      status: final.outcome === 'complete' ? 'passed' : 'failed', lifecycle: final, failures: lifecycle.errors.map(String), finalizedAt: final.finalizedAt }, null, 2) + '\n');
  } });
}
