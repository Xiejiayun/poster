import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Request } from 'playwright';
import { collectSBlobRefs } from '@unidocs/svalue-codec';
import { exportNativePoster, importNativePoster, initialPosterScene, toDraftScene } from '@unidocs/doctype-poster';
import type { FoodAssetManifest, FoodAssetResource } from '../../packages/view-poster/src/food-asset-pack.js';
import type { EditableComponentsE2eContext } from './editable-components-e2e.ts';
import { contextOptions, expectedHostCspConsole, profileFor } from './browser-profiles.ts';
import { VerificationLifecycle, observeOwnedContext, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';
import { assertSamePngPixels } from './png-pixels.ts';

export const FOOD_ASSET_CATALOG_STAGE = 'Food catalog automatically browses 243 accepted assets and preserves inserted images through real Host save and catalog-offline reopen';
const root = resolve(import.meta.dirname, '../..'), iframe = 'iframe[title="当前版本 · 文档视图"]';
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const isCatalog = (value: string): boolean => { try { return new URL(value).pathname.endsWith('/catalog-assets'); } catch { return false; } };
type Native = Awaited<ReturnType<typeof importNativePoster>>;

/** Full matrix and focused execution share this real Host case. Only the
 * explicitly offline fresh-context catalog route is fault-injected. */
export async function runFoodAssetCatalogE2e(context: EditableComponentsE2eContext): Promise<void> {
  const { page, editor, save, snapshot, download, selectLayer, output, check } = context;
  await check(FOOD_ASSET_CATALOG_STAGE, async () => {
    const directory = join(output, 'food-assets'); await mkdir(directory, { recursive: true });
    const sourceDirectory = join(root, 'packages/view-poster/assets/food-dining-v1');
    const manifest = JSON.parse(await readFile(join(sourceDirectory, 'manifest.json'), 'utf8')) as FoodAssetManifest;
    assert.equal(manifest.assets.length, 243); assert.equal(new Set(manifest.assets.map(item => item.id)).size, 243);
    const sample = (['photography', 'illustration_2d', 'realistic_cutout', 'render_3d'] as const).map(type => {
      const resource = manifest.assets.find(item => item.type === type); assert(resource); return resource;
    });
    const original = toDraftScene(await snapshot()), backup = await download('poster', 'food-original');
    const browser = page.context().browser(); assert(browser);
    const diagnostics = { pageErrors: [] as string[], unexpectedConsole: [] as string[] };
    const lifecycle = new VerificationLifecycle(['food-catalog-traffic', 'food-fresh-context'], diagnostics);
    const requests: { url: string; variant: string | null; assetId: string | null }[] = [], observations: Record<string, unknown> = {};
    const onCatalogRequest = (request: Request) => {
      if (!isCatalog(request.url())) return;
      const query = new URL(request.url()).searchParams; requests.push({ url: request.url(), variant: query.get('variant'), assetId: query.get('assetId') });
    };
    async function native(name: string): Promise<Native> { return importNativePoster((await download('poster', `food-${name}`)).bytes); }
    async function images(value: Native): Promise<void> {
      assert.equal(Object.keys(value.assets).length, 4, 'Only the four inserted resources belong in the design');
      for (const resource of sample) {
        const found = Object.entries(value.assets).find(([, bytes]) => digest(bytes) === resource.sha256); assert(found, `Missing ${resource.id}`);
        const [id, bytes] = found, asset = value.scene.assets[id];
        assert.deepEqual(Buffer.from(bytes), await readFile(join(sourceDirectory, resource.file)));
        assert.deepEqual({ width: asset.width, height: asset.height, mediaType: asset.mediaType }, { width: resource.width, height: resource.height, mediaType: resource.mediaType });
      }
    }
    async function show(resource: FoodAssetResource) {
      await editor.getByRole('button', { name: '素材', exact: true }).click();
      await editor.getByRole('button', { name: '餐饮食品', exact: true }).click();
      await editor.getByLabel('餐饮分类', { exact: true }).selectOption('all');
      await editor.getByLabel('餐饮类型', { exact: true }).selectOption(resource.type);
      await editor.getByLabel('餐饮风格', { exact: true }).selectOption('all');
      await editor.getByLabel('搜索素材', { exact: true }).fill(resource.id);
      const card = editor.getByTestId(`food-asset-${resource.id}`); await card.locator('img').waitFor({ timeout: 45000 }); return card;
    }
    await runWithLifecycle({ lifecycle, business: async () => {
      page.on('request', onCatalogRequest); lifecycle.own('food-catalog-traffic', async () => { page.off('request', onCatalogRequest); });
      await editor.getByTestId('native-upload').setInputFiles({ name: 'food-empty.poster', mimeType: 'application/octet-stream', buffer: Buffer.from(await exportNativePoster(initialPosterScene(4), {})) });
      await editor.locator('[data-testid="poster-editor"][data-element-count="0"]').waitFor();
      await editor.getByRole('button', { name: '素材', exact: true }).click();
      await editor.getByLabel('搜索素材', { exact: true }).fill('');
      await editor.getByRole('button', { name: '餐饮食品', exact: true }).click();
      const panel = editor.getByTestId('food-asset-panel');
      await panel.getByTestId('food-pack-status').waitFor({ timeout: 45000 });
      assert.equal(await panel.getByTestId('food-pack-status').innerText(), '243 张 · 48 摄影 · 195 透明');
      assert.equal(await panel.locator('input[type="file"]').count(), 0, 'Catalog browsing must not require choosing a local archive');
      const seen = new Set<string>();
      for (let at = 0; at < Math.ceil(manifest.assets.length / 24); at++) {
        const cards = panel.locator('.food-asset-card'); assert.equal(await cards.count(), Math.min(24, manifest.assets.length - at * 24));
        for (const card of await cards.all()) {
          const id = (await card.getAttribute('data-testid'))!.slice('food-asset-'.length), resource = manifest.assets.find(item => item.id === id); assert(resource);
          const image = card.locator('img'); await image.waitFor({ timeout: 45000 });
          const dimensions = await image.evaluate(async element => { const image = element as HTMLImageElement; await image.decode(); return [image.naturalWidth, image.naturalHeight]; });
          assert.deepEqual(dimensions, [resource.thumbnail.width, resource.thumbnail.height]); seen.add(id);
        }
        if (at === 0) { await panel.locator('h3').scrollIntoViewIfNeeded(); await page.locator(iframe).screenshot({ path: join(directory, 'catalog-first-page.png') }); }
        if (at + 1 < Math.ceil(manifest.assets.length / 24)) await panel.getByRole('button', { name: '下一页餐饮素材' }).click();
      }
      assert.equal(seen.size, 243); assert.equal(requests.filter(item => item.variant === 'original').length, 0, 'Browsing thumbnails must not fetch full images');
      observations.browsing = { decodedThumbnails: seen.size, pageSize: 24, originalRequests: 0 };

      // Exercise the real top-level tenant authentication before catalog data
      // dispatch. Node has no cookie jar; the context request uses real cookies.
      const catalogUrl = requests.find(request => request.variant === 'thumbnail')?.url; assert(catalogUrl);
      const anonymous = await fetch(catalogUrl, { credentials: 'omit', redirect: 'error', headers: { Accept: 'image/webp' }, signal: AbortSignal.timeout(15000) });
      const anonymousBody = new Uint8Array(await anonymous.arrayBuffer());
      assert.equal(anonymous.status, 401, 'Anonymous catalog reads must fail at the tenant auth boundary');
      assert(anonymous.headers.get('content-type')?.startsWith('application/json')); assert(anonymousBody.length < 65536);
      assert.equal(JSON.parse(new TextDecoder().decode(anonymousBody)).error.code, 'unauthorized');
      assert.equal(anonymous.headers.get('x-unidocs-content-sha256'), null, 'Auth failures must not expose catalog image metadata');
      const crossSite = await page.context().request.get(catalogUrl, { headers: { Accept: 'image/webp', Origin: 'https://unrelated.invalid', 'Sec-Fetch-Site': 'cross-site' }, failOnStatusCode: false, maxRedirects: 0, timeout: 15000 });
      try {
        assert.equal(crossSite.status(), 403, 'A foreign origin with valid session cookies must still be rejected');
        assert(crossSite.headers()['content-type']?.startsWith('application/json')); assert((await crossSite.body()).length < 65536);
        assert.equal((await crossSite.json()).error.code, 'forbidden');
        assert.equal(crossSite.headers()['x-unidocs-content-sha256'], undefined);
      } finally { await crossSite.dispose(); }
      observations.auth = { anonymousStatus: 401, authenticatedCrossSiteStatus: 403, imageBytesReturned: false };

      // Exercise all three filters together, including the reviewed style label.
      const selected = sample[2];
      await editor.getByLabel('餐饮分类', { exact: true }).selectOption(selected.category);
      await editor.getByLabel('餐饮类型', { exact: true }).selectOption(selected.type);
      await editor.getByLabel('餐饮风格', { exact: true }).selectOption('写实透明');
      await editor.getByLabel('搜索素材', { exact: true }).fill(selected.id);
      assert.equal(await panel.locator('.food-asset-card').count(), 1);
      for (let index = 0; index < sample.length; index++) {
        const resource = sample[index], card = await show(resource); await card.click();
        await editor.locator(`[data-testid="poster-editor"][data-element-count="${index + 1}"]`).waitFor();
      }
      await editor.getByRole('button', { name: '撤销', exact: true }).click();
      await editor.locator('[data-testid="poster-editor"][data-element-count="3"]').waitFor();
      await (await show(sample[3])).click(); await editor.locator('[data-testid="poster-editor"][data-element-count="4"]').waitFor();
      const clicked = await native('clicked'); await images(clicked);
      assert(Object.values(clicked.scene.elements).every(element => element.type === 'image' && element.assetId && element.slot?.state === 'filled' && !element.hidden && !element.locked));

      const sampleAsset = Object.keys(clicked.assets).find(id => digest(clicked.assets[id]) === sample[0].sha256)!;
      const sampleId = Object.keys(clicked.scene.elements).find(id => { const element = clicked.scene.elements[id]; return element.type === 'image' && element.assetId === sampleAsset; })!;
      await selectLayer(sampleId); const x = editor.getByLabel('X', { exact: true }), beforeX = Number(await x.inputValue());
      await x.fill(String(beforeX + 24)); await x.press('Tab');
      const moved = await native('moved');
      const movedIds = Object.keys(clicked.scene.elements).filter(id => JSON.stringify(clicked.scene.elements[id]) !== JSON.stringify(moved.scene.elements[id]));
      assert.deepEqual(movedIds, [sampleId]); await editor.getByRole('button', { name: '撤销', exact: true }).click(); assert.deepEqual(await native('move-undone'), clicked);

      const dragCard = await show(sample[0]), target = editor.locator('.page-wrap'), bounds = await target.boundingBox(); assert(bounds);
      await dragCard.dragTo(target, { targetPosition: { x: bounds.width * .78, y: bounds.height * .25 } });
      await editor.locator('[data-testid="poster-editor"][data-element-count="5"]').waitFor();
      const dragged = await native('dragged'); await images(dragged);
      const draggedId = Object.keys(dragged.scene.elements).find(id => !clicked.scene.elements[id]); assert(draggedId);
      assert.equal((dragged.scene.elements[draggedId] as { assetId?: string }).assetId, sampleAsset);
      assert.notDeepEqual(dragged.scene.elements[draggedId].transform, clicked.scene.elements[sampleId].transform);
      await editor.getByRole('button', { name: '撤销', exact: true }).click(); assert.deepEqual(await native('drag-undone'), clicked);
      assert.deepEqual([...new Set(requests.filter(item => item.variant === 'original').map(item => item.assetId))].sort(), sample.map(item => item.id).sort());
      observations.editing = { distinctResources: 4, imageElements: 4, movedIds, undoAndReinsert: true, trustedNativeDrag: true, reusedDraggedBytes: true };

      observations.alpha = await page.evaluate(async entries => {
        const result = [];
        for (const entry of entries) {
          const image = new Image(); image.src = `data:image/webp;base64,${entry.base64}`; await image.decode();
          const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
          const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
          let transparent = 0, partial = 0, opaque = 0, borderNontransparent = 0;
          for (let offset = 3; offset < rgba.length; offset += 4) {
            const alpha = rgba[offset], pixel = (offset - 3) / 4, x = pixel % canvas.width, y = Math.floor(pixel / canvas.width);
            if (alpha === 0) transparent++; else if (alpha === 255) opaque++; else partial++;
            if ((x === 0 || y === 0 || x + 1 === canvas.width || y + 1 === canvas.height) && alpha) borderNontransparent++;
          }
          if (entry.transparent ? (!transparent || !opaque || borderNontransparent) : (transparent || partial)) throw new Error('Incorrect alpha for ' + entry.id);
          result.push({ id: entry.id, transparent, partial, opaque, borderNontransparent }); canvas.width = canvas.height = 0;
        }
        return result;
      }, sample.map(resource => ({ id: resource.id, transparent: resource.transparent, base64: Buffer.from(Object.values(clicked.assets).find(bytes => digest(bytes) === resource.sha256)!).toString('base64') })));
      await save(); const saved = await snapshot(); assert.deepEqual(toDraftScene(saved), clicked.scene); assert.equal(Object.keys(collectSBlobRefs(saved as never)).length, 4);
      await editor.getByLabel('导出格式', { exact: true }).selectOption('png'); await editor.getByLabel('导出倍率', { exact: true }).selectOption('1');
      await editor.getByRole('button', { name: '导出设置', exact: true }).click();
      const settings = editor.getByRole('dialog', { name: '导出设置', exact: true });
      await settings.getByLabel('导出页面', { exact: true }).selectOption('default'); await settings.getByLabel('导出透明背景', { exact: true }).uncheck(); await settings.getByRole('button', { name: '完成设置', exact: true }).click();
      const png = await download('png', 'food-saved'); assert.equal(png.bytes.subarray(1, 4).toString(), 'PNG');
      const version = await editor.getByTestId('poster-editor').getAttribute('data-version'); assert(version);

      const fresh = await browser.newContext(contextOptions(browser)); lifecycle.own('food-fresh-context', () => fresh.close());
      let blockedCatalogRequests = 0;
      await fresh.route(url => isCatalog(url.href), async route => { blockedCatalogRequests++; await route.fulfill({ status: 503, contentType: 'text/plain', body: 'Catalog unavailable for the explicit offline reopen test' }); });
      observeOwnedContext(fresh, targetPage => {
        targetPage.on('pageerror', error => diagnostics.pageErrors.push(error.message));
        targetPage.on('console', message => {
          if (message.type() !== 'error') return;
          if (isCatalog(message.location().url) && /503|Failed to load resource|NetworkError/i.test(message.text())) return;
          if (!expectedHostCspConsole(profileFor(browser).engine, message.text(), message.location().url, new URL(page.url()).origin)) diagnostics.unexpectedConsole.push(message.text());
        });
      });
      await fresh.addCookies(await page.context().cookies()); const reopenedPage = await fresh.newPage(); await reopenedPage.goto(page.url());
      const reopenedEditor = reopenedPage.frameLocator(iframe);
      await reopenedEditor.locator(`[data-testid="poster-editor"][data-version="${version}"][data-element-count="4"]`).waitFor({ timeout: 90000 });
      await reopenedEditor.locator('.canvas-loading').waitFor({ state: 'hidden' }); assert.equal(await reopenedEditor.locator('.canvas-error').count(), 0);
      async function reopenedDownload(format: 'poster' | 'png') {
        await reopenedEditor.getByLabel('导出格式', { exact: true }).selectOption(format);
        const pending = reopenedPage.waitForEvent('download', { timeout: 45000 }); await reopenedEditor.getByTestId('export').click();
        const downloaded = await pending, path = join(directory, `reopened.${format}`); await downloaded.saveAs(path); return readFile(path);
      }
      assert.deepEqual(await importNativePoster(await reopenedDownload('poster')), clicked);
      const reopenedPng = await reopenedDownload('png');
      const pngPixels = await assertSamePngPixels(page, png.bytes, reopenedPng, 'Food catalog-offline Host reopen');
      await reopenedEditor.getByRole('button', { name: '素材', exact: true }).click();
      await reopenedEditor.getByRole('button', { name: '重新加载餐饮素材库' }).waitFor(); assert(blockedCatalogRequests > 0);
      await reopenedPage.locator(iframe).screenshot({ path: join(directory, 'catalog-offline-reopened.png') });
      observations.saved = { version: Number(version), realSBlobs: 4, cookieOnlyReopen: true, catalogUnavailable: true, blockedCatalogRequests, exactNativeBytes: true, pngPixels };
      await editor.getByTestId('native-upload').setInputFiles(backup.path); await editor.locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor();
      await save(); assert.deepEqual(toDraftScene(await snapshot()), original, 'Food catalog acceptance restores the incoming design');
    }, publish: async evidence => {
      await writeFile(join(directory, 'acceptance.json'), JSON.stringify({ passed: evidence.outcome === 'complete', catalogId: manifest.id, catalogAssets: manifest.assets.length, sampleIds: sample.map(item => item.id), observations, lifecycle: evidence }, null, 2) + '\n');
    } });
  });
}
