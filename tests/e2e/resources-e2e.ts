import { expectedHostCspConsole, expectedHttpConsole, profileFor, contextOptions } from './browser-profiles.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inflateSync } from 'fflate';
import { collectSBlobRefs, decodeSValue, isSBlob } from '@unidocs/svalue-codec';
import {
  BUILTIN_FONTS, BUILTIN_FONTS_V4, assertPosterScene, elementBase, exportNativePoster, importNativePoster, initialPosterScene, migratePosterElementToV4, toDraftScene,
  type DraftAsset, type ImageElement, type PosterSnapshot, type LegacyTextElement as TextElement,
} from '@unidocs/doctype-poster';
import type { BrowserContext, ConsoleMessage, FrameLocator, Page } from 'playwright';
import type { PosterRegistration } from '../../scripts/dev-local.ts';
import { RESOURCE_RESOURCES, VerificationLifecycle, observeOwnedContext, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';

const IFRAME = 'iframe[title="当前版本 · 文档视图"]';
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type NativeDesign = Awaited<ReturnType<typeof importNativePoster>>;
interface Photo extends DraftAsset { name: string; bytes: Buffer; sha256: string }
interface Evidence { name: string; [key: string]: unknown }

function serifDesign(): NativeDesign {
  const scene = initialPosterScene(4);
  scene.pages['page-1'].name = '同源宋体两种字重';
  for (const [index, fontId] of ['noto-serif-regular', 'noto-serif-bold'].entries()) {
    const id = `serif-${index}`;
    const text: TextElement = { ...elementBase(fontId, 900, 160, 90, 180 + index * 250), type: 'text',
      text: '万物有形 Make room', fontId, fontSize: 64, fill: '#172924', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' };
    scene.elements[id] = migratePosterElementToV4(text); scene.pages['page-1'].childIds.push(id); scene.fonts[fontId] = { ...BUILTIN_FONTS_V4[fontId] };
  }
  assertPosterScene(scene); return { scene, assets: {} };
}

function exactDesign(actual: NativeDesign, expected: NativeDesign): void {
  assert.deepEqual(actual.scene, expected.scene, 'Native scene must preserve every identity and property');
  assert.deepEqual(Object.keys(actual.assets).sort(), Object.keys(expected.assets).sort());
  for (const id of Object.keys(expected.assets)) assert.deepEqual(Uint8Array.from(actual.assets[id]), Uint8Array.from(expected.assets[id]), `Complete source bytes must survive: ${id}`);
}

function exactPhoto(design: NativeDesign, elementId: string, source: Photo): void {
  const element = design.scene.elements[elementId]; assert(element?.type === 'image' && element.assetId);
  assert.deepEqual(design.scene.assets[element.assetId], { width: source.width, height: source.height, mediaType: source.mediaType, byteLength: source.byteLength });
  assert.deepEqual(Buffer.from(design.assets[element.assetId]), source.bytes, `Original ${source.mediaType} bytes must not be re-encoded`);
}

/** Generate genuine browser encodings with a declared sRGB canvas. Preserve all
 * encoder metadata, including Chromium's standard ICC profile, in the oracle. */
async function sourcePhoto(page: Page, directory: string, name: string, mediaType: 'image/jpeg' | 'image/webp', width: number, height: number, seed: number): Promise<Photo> {
  const engine = page.context().browser()!.browserType().name();
  if (engine !== 'chromium') {
    const source = process.env.POSTER_RESOURCE_INPUT;
    assert(source, 'Portable resource acceptance requires the same-run locked Chromium source encodings');
    const manifest = JSON.parse(await readFile(join(source, 'locked-inputs.json'), 'utf8'));
    const expected = manifest[name], bytes = await readFile(join(source, name));
    assert.deepEqual(expected, { mediaType, width, height, seed, bytes: bytes.length, sha256: digest(bytes) }, 'Locked resource input metadata/bytes changed');
    await writeFile(join(directory, name), bytes);
    return { name, mediaType, width, height, bytes, byteLength: bytes.length, sha256: digest(bytes) };
  }
  const values = await page.evaluate(async ({ width, height, mediaType, seed }) => {
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d', { colorSpace: 'srgb' }); if (!context) throw new Error('sRGB fixture canvas unavailable');
    // Blocks align with JPEG macroblocks: large decoded images and distinct,
    // nontrivial source files still fit the unchanged eight-MiB history budget.
    let random = seed;
    for (let y = 0; y < height; y += 16) for (let x = 0; x < width; x += 16) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      context.fillStyle = `rgb(${random & 255},${random >>> 8 & 255},${random >>> 16 & 255})`; context.fillRect(x, y, 16, 16);
    }
    const blob = await new Promise<Blob>((done, fail) => canvas.toBlob(value => value ? done(value) : fail(new Error('Fixture encoding failed')), mediaType, .72));
    if (blob.type !== mediaType) throw new Error('Browser did not encode the requested fixture format');
    const bytes = [...new Uint8Array(await blob.arrayBuffer())]; canvas.width = 0; canvas.height = 0; return bytes;
  }, { width, height, mediaType, seed });
  const bytes = Buffer.from(values), photo = { name, mediaType, width, height, bytes, byteLength: bytes.length, sha256: digest(bytes) };
  assert(bytes.length > 10_000 && bytes.length < 750_000, 'Fixture must retain real image detail while allowing seven complete sources in draft history');
  await writeFile(join(directory, name), bytes);
  const manifestPath = join(directory, 'locked-inputs.json');
  let manifest: Record<string, unknown> = {};
  try { manifest = JSON.parse(await readFile(manifestPath, 'utf8')); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  manifest[name] = { mediaType, width, height, seed, bytes: bytes.length, sha256: digest(bytes) };
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n'); return photo;
}

function orientedJpeg(source: Photo): Photo {
  // Real EXIF IFD Orientation=6, rather than a mocked decoder or a relabelled file.
  const exif = Buffer.from([255, 225, 0, 34, 69, 120, 105, 102, 0, 0, 73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);
  const bytes = Buffer.concat([source.bytes.subarray(0, 2), exif, source.bytes.subarray(2)]);
  return { ...source, name: 'requires-orientation.jpg', bytes, byteLength: bytes.length, sha256: digest(bytes) };
}

/** Real Host boundary checks. Every document is opened in an isolated context
 * with cookies only; no draft storage, module cache or loaded FontFace is copied. */
export async function runResourcesE2e({ page, registration, output, check }: {
  page: Page; registration: PosterRegistration; output: string; check(name: string, work: () => Promise<void>): Promise<void>;
}): Promise<void> {
  const browser = page.context().browser(); assert(browser);
  const directory = join(output, 'resources'); await mkdir(directory, { recursive: true });
  const privateDirectory = join(`${output}-private`, 'resources'); await mkdir(privateDirectory, { recursive: true });
  const errors: string[] = [], evidence: Evidence[] = [], consoleDiagnostics: { text: string; url: string; attribution: string }[] = [];
  const pageErrors: string[] = [], unexpectedConsole: string[] = [];
  const lifecycle = new VerificationLifecycle(RESOURCE_RESOURCES, { pageErrors, unexpectedConsole });
  let subject: Page, stage = 'initialization', releaseFault: (() => void) | undefined;
  const requests: string[] = [], responses: { url: string; status: number }[] = [], injected = new Set<string>();
  const recordConsole = (message: ConsoleMessage) => {
    if (message.type() !== 'error') return;
    const text = message.text(), url = message.location().url;
    const baseline = expectedHostCspConsole(profileFor(browser!).engine, text, url, registration.urls.portal);
    const expected503 = injected.has(url) && expectedHttpConsole(profileFor(browser!).engine, text, 503);
    const attribution = baseline ? 'existing UniDocs portal CSP eval probe' : expected503 ? 'intentional exact font-module HTTP 503' : 'unexpected';
    consoleDiagnostics.push({ text, url, attribution });
    if (attribution === 'unexpected') { errors.push(`Console: ${text} (${url})`); unexpectedConsole.push(`${text} (${url})`); }
  };
  const observe = (target: Page) => { target.on('pageerror', error => { errors.push(`Page: ${error.message}`); pageErrors.push(error.message); }); target.on('console', recordConsole); };
  await runWithLifecycle({ lifecycle, business: async () => {
  const context = await browser.newContext(contextOptions(browser));
  lifecycle.own('resources-context', () => context.close());
  observeOwnedContext(context, observe);
  context.on('request', request => requests.push(request.url()));
  context.on('response', response => { if (/\/font-[^/]+\.mjs$/.test(new URL(response.url()).pathname)) responses.push({ url: response.url(), status: response.status() }); });
  await context.addCookies(await page.context().cookies());
  await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
  lifecycle.own('resources-trace', () => context.tracing.stop({ path: join(privateDirectory, 'trace.zip') }));
  subject = await context.newPage(); const editor = subject.frameLocator(IFRAME);
  lifecycle.own('resources-fault-release', async () => { releaseFault?.(); });
  let documentId = '', version = 0, serial = 0;
  const fontRequests = () => requests.filter(url => /\/font-[^/]+\.mjs$/.test(new URL(url).pathname));
  const documentUrl = () => `${registration.urls.portal}/portal/#/d/${documentId}`;
  async function noServiceWorker(target = subject) {
    // Playwright's serviceWorkers:'block' injects a serviceWorker getter read
    // into opaque Host iframes, which itself throws SecurityError. Observe the
    // ordinary top-level origin instead; cookie-only contexts copy no SW state.
    const state = await target.evaluate(async () => ({ topLevel: window.top === window, origin: window.origin,
      controller: navigator.serviceWorker.controller?.scriptURL ?? null,
      registrations: (await navigator.serviceWorker.getRegistrations()).map(registration => ({ scope: registration.scope,
        active: registration.active?.scriptURL ?? null, waiting: registration.waiting?.scriptURL ?? null, installing: registration.installing?.scriptURL ?? null })) }));
    assert.equal(state.topLevel, true); assert.equal(state.origin, registration.urls.portal);
    assert.equal(state.controller, null, 'No Service Worker may control the real Host requests');
    assert.deepEqual(state.registrations, [], 'A clean resource context must have no Service Worker registration');
    assert.deepEqual(target.context().serviceWorkers().map(worker => worker.url()), []);
    evidence.push({ name: 'no-service-worker', stage, ...state });
  }
  async function run(name: string, work: () => Promise<void>) {
    stage = name; await check(name, async () => { await work(); await noServiceWorker(); assert.deepEqual(errors, [], 'Every non-injected browser error fails resource acceptance'); });
  }
  async function drawn(view: FrameLocator = editor) {
    await view.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 });
    await view.locator('.canvas-error').waitFor({ state: 'hidden', timeout: 90_000 });
    await view.locator('.preflight').getByText('字体覆盖完整', { exact: true }).waitFor({ timeout: 90_000 });
    await view.locator('.canvas-viewport canvas').first().evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  }
  async function thumbnail(view: FrameLocator = editor) {
    const image = view.getByTestId('page-page-1').locator('img.page-preview'); await image.waitFor({ timeout: 90_000 });
    assert(await image.evaluate(async node => { const image = node as HTMLImageElement; await image.decode(); return image.complete && image.naturalWidth > 0; }), 'Page thumbnail must contain a decoded image');
    assert.equal(await view.getByTestId('page-page-1').locator('.page-preview-error').count(), 0);
  }
  async function ready(target = subject, at = version) {
    const view = target.frameLocator(IFRAME);
    await view.locator(`[data-testid="poster-editor"][data-version="${at}"]`).waitFor({ timeout: 90_000 });
    assert.equal(await target.locator(IFRAME).getAttribute('sandbox'), 'allow-scripts'); await drawn(view);
  }
  async function snapshot(target = subject): Promise<PosterSnapshot> {
    const bytes = await target.evaluate(async url => {
      const response = await fetch(url); if (!response.ok) throw new Error(`Resources snapshot HTTP ${response.status}`);
      return [...new Uint8Array(await response.arrayBuffer())];
    }, `${registration.urls.portal}/api/v1/tenants/${registration.tenantId}/documents/${documentId}/versions/${version}/snapshot`);
    return decodeSValue(Uint8Array.from(bytes)) as unknown as PosterSnapshot;
  }
  async function createThroughUi(target: Page, name: string): Promise<string> {
    await target.goto(`${registration.urls.portal}/portal/`); await target.getByRole('button', { name: '新建文档', exact: true }).click();
    await target.getByLabel('名称', { exact: true }).fill(`M2 resources · ${name}`);
    await target.getByLabel('文档类型', { exact: true }).selectOption(registration.documentType);
    await target.getByRole('button', { name: '创建', exact: true }).click(); await target.waitForURL(/#\/d\//);
    return decodeURIComponent(target.url().split('#/d/')[1]!.split('/')[0]!);
  }
  async function create(name: string, coldStart = false) {
    if (coldStart) {
      // Host list thumbnails load fonts for existing documents. Create outside
      // the measured context so those previews neither count nor warm its cache.
      const setup = await browser!.newContext(contextOptions(browser!));
      lifecycle.own('resources-cold-setup-context', () => setup.close());
      observeOwnedContext(setup, observe);
      let setupFontRequests = 0;
      setup.on('request', request => { if (/\/font-[^/]+\.mjs$/.test(new URL(request.url()).pathname)) setupFontRequests++; });
      try {
        await setup.addCookies(await page.context().cookies());
        await setup.tracing.start({ screenshots: true, snapshots: true, sources: true });
        lifecycle.own('resources-cold-setup-trace', () => setup.tracing.stop({ path: join(privateDirectory, 'cold-setup-trace.zip') }));
        documentId = await createThroughUi(await setup.newPage(), name);
      } catch (error) {
        // Record the business failure before finally records any cleanup error.
        lifecycle.fail(error); throw error;
      } finally {
        await lifecycle.release('resources-cold-setup-trace');
        await lifecycle.release('resources-cold-setup-context');
      }
      if (lifecycle.errors.length) throw lifecycle.errors[0];
      const beforeEntry = { url: subject.url(), requests: requests.length };
      assert.deepEqual(beforeEntry, { url: 'about:blank', requests: 0 }, 'The cold measurement context must not visit the Host list or load preview resources');
      const entryUrl = documentUrl(); await subject.goto(entryUrl);
      assert.equal(subject.url(), entryUrl, 'Cold resource acceptance must enter the new document directly');
      evidence.push({ name: 'cold-start-isolation', documentId, beforeEntry, entryUrl: subject.url(), setupFontRequests });
    } else documentId = await createThroughUi(subject, name);
    version = 0; await ready();
    const initial = await snapshot(); assert.equal(initial.schemaVersion, 4); assert.equal(Object.keys(initial.elements).length, 0);
    evidence.push({ name: 'created-document', scenario: name, documentId });
  }
  async function native(name: string, target = subject): Promise<NativeDesign> {
    const view = target.frameLocator(IFRAME); await view.getByLabel('导出格式', { exact: true }).selectOption('poster');
    const pending = target.waitForEvent('download', { timeout: 90_000 }); await view.getByTestId('export').click();
    const path = join(directory, `${++serial}-${name}.poster`); await (await pending).saveAs(path);
    return importNativePoster(await readFile(path));
  }
  async function draftSaved() {
    await editor.locator('[data-testid="poster-editor"][data-dirty="true"][data-status="本地草稿已保存"]').waitFor({ timeout: 90_000 });
  }
  async function save(expected: NativeDesign) {
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'true');
    await editor.getByTestId('save-version').click(); version++; await ready();
    await editor.locator('[data-testid="save-version"]:not(:disabled)').waitFor({ timeout: 90_000 });
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
    const formal = await snapshot(); assert.deepEqual(toDraftScene(formal), expected.scene);
    for (const asset of Object.values(formal.assets)) assert(isSBlob(asset.blob), 'Host save must create real SDK SBlob values');
    assert.equal(Object.keys(collectSBlobRefs(formal as never)).length, Object.keys(expected.scene.assets).length);
    return formal;
  }
  async function reopen(expected: NativeDesign, formal: PosterSnapshot, name: string) {
    const fresh: BrowserContext = await browser!.newContext(contextOptions(browser!));
    const role = `resources-${name}`; lifecycle.own(`${role}-context`, () => fresh.close());
    observeOwnedContext(fresh, observe);
    try {
      await fresh.addCookies(await subject.context().cookies());
      await fresh.tracing.start({ screenshots: true, snapshots: true, sources: true });
      lifecycle.own(`${role}-trace`, () => fresh.tracing.stop({ path: join(privateDirectory, `${name}-trace.zip`) }));
      const reader = await fresh.newPage(); await reader.goto(documentUrl()); await ready(reader);
      assert.equal(await reader.frameLocator(IFRAME).getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
      assert.deepEqual(await snapshot(reader), formal); exactDesign(await native(name, reader), expected); await noServiceWorker(reader);
    } finally { await lifecycle.release(`${role}-trace`); await lifecycle.release(`${role}-context`); }
  }
  async function append(source: Photo, count: number) {
    await editor.getByRole('button', { name: '上传', exact: true }).click();
    const pending = subject.waitForEvent('filechooser'); await editor.getByRole('button', { name: '↑ 上传图片', exact: true }).click();
    await (await pending).setFiles({ name: source.name, mimeType: source.mediaType, buffer: source.bytes });
    await editor.locator(`[data-testid="poster-editor"][data-element-count="${count}"]`).waitFor({ timeout: 90_000 });
    assert.equal(await editor.getByRole('dialog', { name: '上传图片处理', exact: true }).count(), 0, 'Safe standard-sRGB source must preserve bytes without a conversion prompt');
    await drawn();
  }
  async function history(direction: '撤销' | '重做') {
    await editor.getByRole('button', { name: direction, exact: true }).click(); await drawn();
  }
    await run('Resource cold start: blank canvas and catalog fetch no font modules', async () => {
      await create('cold fonts', true); await thumbnail();
      await editor.getByRole('button', { name: '设计', exact: true }).click();
      const cards = editor.locator('.design-template'); assert(await cards.count() > 5);
      for (let index = 0; index < await cards.count(); index++) {
        const card = cards.nth(index); await card.scrollIntoViewIfNeeded();
        const cover = card.locator('img.page-preview'); await cover.waitFor({ timeout: 90_000 });
        assert(await cover.evaluate(async node => { const image = node as HTMLImageElement; await image.decode(); return image.complete && image.naturalWidth > 0; }));
        assert.deepEqual(fontRequests(), [], 'Catalog covers must not eagerly fetch any embedded font');
      }
      const frame = await (await subject.locator(IFRAME).elementHandle())!.contentFrame(); assert(frame);
      assert.deepEqual(await frame.evaluate(() => [...document.fonts].map(face => [face.family, face.weight])), []);
      evidence.push({ name: 'cold-fonts', catalogCards: await cards.count(), fontRequests: fontRequests(), coverRequests: requests.filter(url => /\/cover-[^/]+\.mjs$/.test(new URL(url).pathname)).length });
    });

    await run('Resource font failure: concurrent canvas and thumbnail fail clearly then retry through real Host HTTP without reload', async () => {
      const expected = serifDesign(), path = join(directory, 'same-source-two-weights.poster'); await writeFile(path, await exportNativePoster(expected.scene, expected.assets));
      await editor.getByTestId('page-page-1').scrollIntoViewIfNeeded();
      const gate = new Promise<void>(done => { releaseFault = done; });
      await context.route('**/font-noto-serif.mjs*', async route => {
        assert(new URL(route.request().url()).pathname.endsWith('/font-noto-serif.mjs'));
        injected.add(route.request().url()); await gate;
        await route.fulfill({ status: 503, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: '/* Intentional resource acceptance HTTP 503. */' });
      });
      const request = subject.waitForRequest(request => new URL(request.url()).pathname.endsWith('/font-noto-serif.mjs'), { timeout: 90_000 });
      await editor.getByTestId('native-upload').setInputFiles(path); await request;
      await editor.locator('.canvas-loading').waitFor(); await editor.getByTestId('page-page-1').locator('.page-preview-loading').waitFor();
      await editor.getByTestId('page-page-1').evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      assert(releaseFault); releaseFault(); releaseFault = undefined;
      await editor.locator('.canvas-error').filter({ hasText: '内置字体模块加载失败：Noto Serif SC' }).waitFor({ timeout: 90_000 });
      await editor.getByTestId('page-page-1').locator('.page-preview-error').waitFor({ timeout: 90_000 });
      assert((await editor.locator('.preflight').innerText()).includes('字体覆盖尚未检查'));
      const frame = await (await subject.locator(IFRAME).elementHandle())!.contentFrame(); assert(frame);
      assert.deepEqual(await frame.evaluate(() => [...document.fonts].map(face => [face.family, face.weight])), []);
      exactDesign(await native('font-failed-native-still-exact'), expected);
      await subject.screenshot({ path: join(directory, 'font-failed.png'), fullPage: true });
      assert(responses.some(item => injected.has(item.url) && item.status === 503), 'Injected delivery failure must be observed as an actual HTTP 503');
      if (browser!.browserType().name() === 'chromium') assert(consoleDiagnostics.some(item => item.attribution === 'intentional exact font-module HTTP 503'), 'Chromium must expose the precisely attributed delivery failure');
      const attemptsBeforeRetry = fontRequests().length;
      assert.equal(attemptsBeforeRetry, injected.size, 'Every font delivery before explicit retry must be the deliberately failed module');
      const before = await frame.evaluate(() => ({ timeOrigin: performance.timeOrigin, url: location.href }));
      const navigation: string[] = [], onNavigation = (changed: import('playwright').Frame) => { if (changed === frame || changed === subject.mainFrame()) navigation.push(changed.url()); };
      subject.on('framenavigated', onNavigation);
      try {
        await context.unroute('**/font-noto-serif.mjs*');
        const delivered = subject.waitForResponse(response => {
          const url = new URL(response.url()); return url.pathname.endsWith('/font-noto-serif.mjs') && /^\d+$/.test(url.searchParams.get('retry') ?? '') && response.status() === 200;
        }, { timeout: 90_000 });
        await editor.getByRole('button', { name: '重试加载', exact: true }).click();
        const response = await delivered, module = await response.text();
        assert.equal(response.fromServiceWorker(), false, 'Font retry must be delivered by the real Host HTTP endpoint');
        const match = /export const base64=("[A-Za-z0-9+/=]+");/.exec(module); assert(match, 'Real Host must serve the actual font byte module on the retry query URL');
        const encoding = /export const encoding="([^"]+)";/.exec(module)?.[1];
        assert(encoding === undefined || encoding === 'deflate', 'Font byte transport must use a supported lossless encoding');
        const payload = Buffer.from(JSON.parse(match[1]) as string, 'base64'), source = encoding === 'deflate' ? inflateSync(payload) : payload;
        if (encoding === 'deflate') assert.equal(source.length, Number(/export const byteLength=(\d+);/.exec(module)?.[1]));
        assert.equal(digest(source), BUILTIN_FONTS['noto-serif-regular'].digest, 'Transport compression must preserve the registered original font identity');
        await drawn(); await thumbnail();
        assert.deepEqual(await frame.evaluate(() => ({ timeOrigin: performance.timeOrigin, url: location.href })), before); assert.deepEqual(navigation, []);
        const faces = await frame.evaluate(() => [...document.fonts].map(face => ({ family: face.family, weight: face.weight, status: face.status })));
        assert.deepEqual(faces, [], 'V4 uses validated outlines without registering a device FontFace');
        await editor.getByLabel('导出格式', { exact: true }).selectOption('svg');
        const svgDownload = subject.waitForEvent('download', { timeout: 90_000 }); await editor.getByTestId('export').click();
        const svgPath = join(directory, 'font-retried-outlines.svg'); await (await svgDownload).saveAs(svgPath);
        const outlines = await frame.evaluate(markup => { const doc = new DOMParser().parseFromString(markup, 'image/svg+xml'); return { textNodes: doc.querySelectorAll('text').length, weights: ['serif-0', 'serif-1'].map(id => [...(doc.getElementById(id)?.querySelectorAll('path') ?? [])].map(path => path.getAttribute('d')).join(' ')) }; }, await readFile(svgPath, 'utf8'));
        assert.equal(outlines.textNodes, 0); assert(outlines.weights.every(Boolean)); assert.notEqual(outlines.weights[0], outlines.weights[1], 'The two requested weights must produce distinct actual glyph outlines');
        assert.deepEqual(fontRequests().slice(attemptsBeforeRetry), [response.url()], 'One successful query retry serves both explicit font weights and both render consumers');
        exactDesign(await native('font-retried-native'), expected);
        await subject.screenshot({ path: join(directory, 'font-retried.png'), fullPage: true });
        evidence.push({ name: 'font-retry', failedUrls: [...injected], retryUrl: response.url(), status: response.status(), transportEncoding: encoding ?? 'raw', sourceByteLength: source.length, sourceDigest: BUILTIN_FONTS['noto-serif-regular'].digest, faces, navigations: navigation });
      } finally { subject.off('framenavigated', onNavigation); }
    });

    let jpeg: Photo, webp: Photo, safe: NativeDesign;
    await run('Resource uploads: standard-sRGB JPEG and WebP remain byte-exact through Host save and cookie-only reopen', async () => {
      await create('original image bytes');
      jpeg = await sourcePhoto(subject, directory, 'standard-srgb.jpg', 'image/jpeg', 1200, 900, 17);
      webp = await sourcePhoto(subject, directory, 'standard-srgb.webp', 'image/webp', 960, 720, 29);
      assert(jpeg.bytes.includes(Buffer.from('ICC_PROFILE\0')), 'Chromium JPEG fixture must exercise the standard sRGB ICC metadata path');
      assert(webp.bytes.includes(Buffer.from('ICCP')), 'Chromium WebP fixture must exercise the standard sRGB ICC metadata path');
      await append(jpeg, 1); await append(webp, 2); safe = await native('safe-originals');
      for (const source of [jpeg, webp]) {
        const entry = Object.entries(safe.scene.elements).find(([, element]) => element.name === source.name); assert(entry);
        exactPhoto(safe, entry[0], source);
      }
      const formal = await save(safe); await reopen(safe, formal, 'safe-originals-reopened');
      evidence.push({ name: 'safe-original-bytes', documentId, version, sources: [jpeg, webp].map(({ name, mediaType, width, height, byteLength, sha256 }) => ({ name, mediaType, width, height, byteLength, sha256 })) });
    });

    await run('Resource conversion: orientation requires an explicit choice, cancellation preserves the design, chosen conversion persists', async () => {
      const source = orientedJpeg(jpeg!); await writeFile(join(directory, source.name), source.bytes);
      await editor.getByRole('button', { name: '上传', exact: true }).click();
      const upload = () => editor.getByTestId('image-upload').setInputFiles({ name: source.name, mimeType: source.mediaType, buffer: source.bytes });
      await upload(); const dialog = editor.getByRole('dialog', { name: '上传图片处理', exact: true }); await dialog.waitFor();
      assert((await dialog.innerText()).includes('方向')); assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-element-count'), '2');
      await dialog.getByRole('button', { name: '取消', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
      exactDesign(await native('orientation-cancelled'), safe!); assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
      await upload(); await dialog.waitFor(); await dialog.getByLabel('上传图片保存格式').selectOption('image/webp');
      await dialog.getByLabel('上传图片质量').fill('70'); await dialog.getByLabel('上传图片最大边长').selectOption('1024');
      await dialog.getByRole('button', { name: '按此设置添加图片', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
      await editor.locator('[data-testid="poster-editor"][data-element-count="3"]').waitFor({ timeout: 90_000 }); await drawn();
      const converted = await native('orientation-converted'), image = Object.values(converted.scene.elements).find(element => element.name === source.name);
      assert(image?.type === 'image' && image.assetId); const metadata = converted.scene.assets[image.assetId], bytes = converted.assets[image.assetId];
      assert.deepEqual({ ...metadata, byteLength: undefined }, { width: 768, height: 1024, mediaType: 'image/webp', byteLength: undefined });
      assert.notEqual(digest(bytes), source.sha256); assert.equal(metadata.byteLength, bytes.length);
      const decoded = await subject.evaluate(async values => {
        const image = await createImageBitmap(new Blob([Uint8Array.from(values)], { type: 'image/webp' }));
        try { return { width: image.width, height: image.height }; } finally { image.close(); }
      }, [...bytes]);
      assert.deepEqual(decoded, { width: 768, height: 1024 });
      for (const id of Object.keys(safe!.scene.assets)) assert.deepEqual(Buffer.from(converted.assets[id]), Buffer.from(safe!.assets[id]), 'Converting a new file must not re-encode existing uploads');
      const formal = await save(converted); await reopen(converted, formal, 'conversion-reopened');
      evidence.push({ name: 'explicit-conversion', sourceDigest: source.sha256, convertedDigest: digest(bytes), metadata, decoded, cancelledWithoutChanges: true });
    });

    await run('Resource retention: repeated large replacements preserve all source bytes across undo, redo, draft recovery and Host reopen', async () => {
      await create('replacement history');
      const sources: Photo[] = [];
      for (let index = 0; index < 7; index++) sources.push(await sourcePhoto(subject, directory, `large-${index}.jpg`, 'image/jpeg', 4096, 3840, 100 + index * 37));
      assert.equal(new Set(sources.map(source => source.sha256)).size, sources.length);
      assert(sources.reduce((sum, source) => sum + source.byteLength, 0) < 6 * 1024 * 1024, 'All original history sources fit below the fixed draft budget');
      const states: NativeDesign[] = []; await append(sources[0], 1);
      await editor.getByLabel('亮度', { exact: true }).fill('0.1'); await drawn();
      states.push(await native('replacement-0'));
      const elementId = Object.keys(states[0].scene.elements)[0]; exactPhoto(states[0], elementId, sources[0]);
      assert.equal((states[0].scene.elements[elementId] as ImageElement).adjustments?.brightness, .1, 'Retain a real adjusted image alongside its original decoded source during cache turnover');
      await draftSaved();
      for (let index = 1; index < sources.length; index++) {
        const source = sources[index];
        await editor.getByRole('button', { name: '图层', exact: true }).click(); await editor.getByTestId(`layer-${elementId}`).click();
        // Observe this mutation before waiting for a settled draft. Otherwise the
        // previous "saved" label can match while async image validation still runs.
        const changed = editor.getByTestId('poster-editor').evaluate(node => new Promise<void>((done, fail) => {
          const timer = setTimeout(() => { observer.disconnect(); fail(new Error('Image replacement did not publish an edit')); }, 90_000);
          const observer = new MutationObserver(() => {
            if (node.getAttribute('data-status') === '未保存') { clearTimeout(timer); observer.disconnect(); done(); }
          });
          observer.observe(node, { attributes: true, attributeFilter: ['data-status'] });
        })).then(() => null, error => error as Error);
        const chooser = subject.waitForEvent('filechooser'); await editor.getByTestId('replace-image').click();
        await (await chooser).setFiles({ name: source.name, mimeType: source.mediaType, buffer: source.bytes });
        const changeError = await changed; if (changeError) throw changeError; await drawn();
        const actual = await native(`replacement-${index}`); exactPhoto(actual, elementId, source);
        assert.deepEqual(Object.keys(actual.scene.elements), [elementId]); assert.equal(Object.keys(actual.scene.assets).length, 1);
        const { assetId: _first, ...originalImage } = states[0].scene.elements[elementId] as ImageElement;
        const { assetId: _current, ...currentImage } = actual.scene.elements[elementId] as ImageElement;
        assert.deepEqual(currentImage, originalImage, 'Replacing a source preserves the same image layer and geometry');
        states.push(actual); await draftSaved();
      }
      for (let index = sources.length - 2; index >= 0; index--) { await history('撤销'); exactDesign(await native(`undo-${index}`), states[index]); exactPhoto(states[index], elementId, sources[index]); }
      for (let index = 1; index < sources.length; index++) { await history('重做'); exactDesign(await native(`redo-${index}`), states[index]); }
      // Persist both undo and redo branches, then rebuild the entire View from
      // Host-managed local draft bytes rather than its live in-memory session.
      await history('撤销'); exactDesign(await native('before-draft-reload'), states[5]); await draftSaved();
      await subject.reload(); await ready();
      await editor.locator('[data-testid="poster-editor"][data-status="本地草稿已恢复"]').waitFor({ timeout: 90_000 });
      exactDesign(await native('draft-restored'), states[5]);
      for (let index = 4; index >= 0; index--) { await history('撤销'); exactDesign(await native(`restored-undo-${index}`), states[index]); }
      for (let index = 1; index < sources.length; index++) { await history('重做'); exactDesign(await native(`restored-redo-${index}`), states[index]); }
      await draftSaved();
      const formal = await save(states[6]); await reopen(states[6], formal, 'replacement-reopened');
      evidence.push({ name: 'replacement-retention', documentId, version, sameElementId: elementId, replacements: sources.length - 1,
        decodedPixelsAcrossSources: sources.reduce((sum, source) => sum + source.width * source.height, 0), retainedSourceBytes: sources.reduce((sum, source) => sum + source.byteLength, 0),
        sources: sources.map(({ name, width, height, byteLength, sha256 }) => ({ name, width, height, byteLength, sha256 })), brightness: .1, restoredUndoAndRedo: true });
    });
  }, failureArtifacts: async () => {
    const error = String(lifecycle.errors[0]); evidence.push({ name: 'failure', stage, error });
    if (subject && !subject.isClosed()) {
      await lifecycle.attempt(() => subject.screenshot({ path: join(privateDirectory, 'failure.png'), fullPage: true }));
      const frames: { url: string; text: string }[] = [];
      for (const frame of subject.frames()) await lifecycle.attempt(async () => { frames.push({ url: frame.url(), text: await frame.locator('body').innerText({ timeout: 3000 }) }); });
      await lifecycle.attempt(() => writeFile(join(privateDirectory, 'failure.json'), JSON.stringify({ stage, error, frames }, null, 2)));
    }
  }, publish: async final => {
    await writeFile(join(directory, 'evidence.json'), JSON.stringify({ passed: final.outcome === 'complete', stage, evidence, fontResponses: responses, consoleDiagnostics, errors,
      lifecycle: final, failures: lifecycle.errors.map(String), finalizedAt: final.finalizedAt }, null, 2) + '\n');
  } });
}
