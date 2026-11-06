import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { collectSBlobRefs } from '@unidocs/svalue-codec';
import { effectivePageSize, exportNativePoster, importNativePoster, initialPosterScene, POSTER_TEMPLATES, toDraftScene } from '@unidocs/doctype-poster';
import type { EditableComponentsE2eContext } from './editable-components-e2e.ts';
import { contextOptions, expectedHostCspConsole, profileFor } from './browser-profiles.ts';
import { VerificationLifecycle, observeOwnedContext, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';
import { assertSamePngPixels } from './png-pixels.ts';

export const AUTUMN_ASSET_PACK_STAGE = 'Autumn asset pack templates and searchable transparent elements retain independent layers and real Host image bytes';
const root = resolve(import.meta.dirname, '../..');
const iframe = 'iframe[title="当前版本 · 文档视图"]';
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type Native = Awaited<ReturnType<typeof importNativePoster>>;
interface Resource { id: string; name: string; file: string; width: number; height: number; sha256: string; mediaType: string; collection?: string; tags: string[] }

/** Shared by the full desktop matrix and the focused runner; no storage or
 * resource-loading success is mocked. The incoming design is restored last. */
export async function runAutumnAssetPackE2e(context: EditableComponentsE2eContext): Promise<void> {
  const { page, editor, save, snapshot, download, selectLayer, output, check } = context;
  await check(AUTUMN_ASSET_PACK_STAGE, async () => {
    const directory = join(output, 'autumn-asset-pack'); await mkdir(directory, { recursive: true });
    const resources = (JSON.parse(await readFile(join(root, 'packages/view-poster/assets/photos/manifest.json'), 'utf8')) as Resource[])
      .filter(resource => resource.collection === 'autumn-market-v1');
    assert.equal(resources.length, 10); assert.equal(new Set(resources.map(resource => resource.id)).size, 10);
    const template = POSTER_TEMPLATES.find(value => value.id === 'autumn-market-collage'); assert(template);
    const original = toDraftScene(await snapshot()), backup = await download('poster', 'autumn-original');
    const browser = page.context().browser(); assert(browser);
    const diagnostics = { pageErrors: [] as string[], unexpectedConsole: [] as string[] };
    const lifecycle = new VerificationLifecycle(['autumn-fresh-context'], diagnostics);
    const observations: Record<string, unknown> = {};
    async function native(name: string): Promise<Native> { return importNativePoster((await download('poster', `autumn-${name}`)).bytes); }
    async function drawn(): Promise<void> {
      await editor.locator('.canvas-loading').waitFor({ state: 'hidden' });
      await editor.locator('.canvas-viewport canvas').first().waitFor();
      assert.equal(await editor.locator('.canvas-error').count(), 0);
      const preflightPanel = editor.locator('.preflight');
      await preflightPanel.getByText('字体覆盖完整', { exact: true }).waitFor();
      const preflight = await preflightPanel.innerText();
      assert(!preflight.includes('缺字：'), 'The asset-pack poster must use supported title and detail glyphs');
      assert(!preflight.includes('处文字溢出'), 'The composed asset-pack poster must fit its text frames');
      await preflightPanel.getByText('2 项占位内容待确认', { exact: true }).waitFor();
    }
    async function assertImages(value: Native): Promise<void> {
      assert.equal(Object.keys(value.assets).length, 10);
      for (const resource of resources) {
        const entry = Object.entries(value.assets).find(([, bytes]) => digest(bytes) === resource.sha256); assert(entry, `Missing ${resource.id}`);
        const [id, bytes] = entry, metadata = value.scene.assets[id];
        assert.deepEqual(Buffer.from(bytes), await readFile(join(root, 'packages/view-poster/assets/photos', resource.file)));
        assert.deepEqual({ width: metadata.width, height: metadata.height, mediaType: metadata.mediaType }, { width: resource.width, height: resource.height, mediaType: resource.mediaType });
      }
    }
    await runWithLifecycle({ lifecycle, business: async () => {
      const empty = initialPosterScene(4);
      await editor.getByTestId('native-upload').setInputFiles({ name: 'autumn-empty.poster', mimeType: 'application/octet-stream', buffer: Buffer.from(await exportNativePoster(empty, {})) });
      await editor.locator('[data-testid="poster-editor"][data-element-count="0"]').waitFor();
      await editor.getByRole('button', { name: '设计', exact: true }).click();
      const back = editor.getByTestId('template-detail-back'); if (await back.isVisible()) await back.click();
      await editor.getByRole('button', { name: '全部', exact: true }).click();
      await editor.getByLabel('搜索模板', { exact: true }).fill(template.name);
      const card = editor.getByTestId('template-autumn-market-collage');
      await card.locator('img.page-preview').waitFor({ timeout: 45000 });
      await card.locator('img.page-preview').evaluate(async image => { await (image as HTMLImageElement).decode(); });
      await card.click();
      await editor.getByTestId('template-replacement-preview').locator('img').waitFor({ timeout: 45000 });
      await editor.getByTestId('template-replace-page').click();
      await editor.locator('[data-testid="poster-editor"][data-element-count="20"][data-dirty="true"]').waitFor();
      await drawn(); await save();
      const saved = await snapshot(), initial = await native('template');
      assert.equal(initial.scene.schemaVersion, 4); assert.deepEqual(toDraftScene(saved), initial.scene);
      assert.equal(initial.scene.pageOrder.length, 1);
      assert.deepEqual(effectivePageSize(initial.scene, initial.scene.pageOrder[0]), { width: 1080, height: 1440 });
      assert.equal(Object.keys(initial.scene.elements).length, 20);
      const images = Object.entries(initial.scene.elements).filter(([, element]) => element.type === 'image');
      assert.equal(images.length, 10); assert.equal(Object.keys(collectSBlobRefs(saved as never)).length, 10);
      assert(images.every(([id, element]) => element.type === 'image' && !!element.assetId && element.slot?.state === 'filled'
        && initial.scene.pages[initial.scene.pageOrder[0]].childIds.includes(id) && !element.locked && !element.hidden),
      'Every material must be a filled, visible and independently editable root image');
      const sampleFields = Object.values(initial.scene.elements).filter(element => element.slot?.state === 'placeholder')
        .map(element => ({ type: element.type, key: element.slot!.key, label: element.slot!.label })).sort((a, b) => a.key.localeCompare(b.key));
      assert.deepEqual(sampleFields, [
        { type: 'text', key: 'date', label: '示例活动时间 · 请修改' },
        { type: 'text', key: 'venue', label: '示例活动地点 · 请修改' },
      ], 'Only the example event date and venue may require confirmation');
      observations.sampleTextPlaceholders = sampleFields.map(field => field.key);
      await assertImages(initial);
      observations.alpha = await page.evaluate(async values => {
        const stats = [];
        for (const { id, mediaType, base64 } of values) {
          const image = new Image(); image.src = `data:${mediaType};base64,${base64}`; await image.decode();
          const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
          const ctx = canvas.getContext('2d')!; ctx.drawImage(image, 0, 0); const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let transparent = 0, partial = 0, opaque = 0, borderNontransparent = 0;
          for (let at = 3; at < rgba.length; at += 4) {
            const alpha = rgba[at], pixel = (at - 3) / 4, x = pixel % canvas.width, y = Math.floor(pixel / canvas.width);
            if (alpha === 0) transparent++; else if (alpha === 255) opaque++; else partial++;
            if ((x === 0 || y === 0 || x === canvas.width - 1 || y === canvas.height - 1) && alpha) borderNontransparent++;
          }
          if (!transparent || !opaque || borderNontransparent) throw new Error('Invalid transparent material: ' + id);
          stats.push({ id, transparent, partial, opaque, borderNontransparent }); canvas.width = canvas.height = 0;
        }
        return stats;
      }, Object.entries(initial.assets).map(([id, bytes]) => ({ id, mediaType: initial.scene.assets[id].mediaType, base64: Buffer.from(bytes).toString('base64') })));

      const pumpkin = resources.find(resource => resource.id === 'autumn-market-pumpkin'); assert(pumpkin);
      const pumpkinAsset = Object.entries(initial.assets).find(([, bytes]) => digest(bytes) === pumpkin.sha256)![0];
      const pumpkinId = images.find(([, element]) => element.type === 'image' && element.assetId === pumpkinAsset)![0];
      await selectLayer(pumpkinId);
      const x = editor.getByLabel('X', { exact: true }), beforeX = Number(await x.inputValue());
      await x.fill(String(beforeX + 24)); await x.press('Tab');
      const moved = await native('moved');
      const changed = Object.keys(initial.scene.elements).filter(id => JSON.stringify(initial.scene.elements[id]) !== JSON.stringify(moved.scene.elements[id]));
      assert.deepEqual(changed, [pumpkinId], 'Moving one material must not alter another layer');
      await editor.getByRole('button', { name: '撤销', exact: true }).click();
      assert.deepEqual(await native('move-undone'), initial);

      await editor.getByRole('button', { name: '素材', exact: true }).click();
      await editor.getByRole('button', { name: '秋日市集', exact: true }).click();
      const query = editor.getByLabel('搜索素材', { exact: true }); await query.fill('');
      assert.equal(await editor.locator('[data-testid^="illustration-autumn-market-"]').count(), 10);
      for (const resource of resources) {
        const image = editor.getByTestId(`illustration-${resource.id}`).locator('img');
        await image.scrollIntoViewIfNeeded(); await image.waitFor({ timeout: 45000 });
        await image.evaluate(async element => { await (element as HTMLImageElement).decode(); });
      }
      await editor.getByTestId(`illustration-${resources[0].id}`).scrollIntoViewIfNeeded();
      await page.locator(iframe).screenshot({ path: join(directory, 'elements-library.png') });
      await query.fill(pumpkin.name);
      assert.equal(await editor.locator('[data-testid^="illustration-autumn-market-"]').count(), 1);
      const pumpkinCard = editor.getByTestId(`illustration-${pumpkin.id}`); await pumpkinCard.click();
      await editor.locator('[data-testid="poster-editor"][data-element-count="21"]').waitFor();
      const clicked = await native('clicked'); await assertImages(clicked);
      const clickedId = Object.keys(clicked.scene.elements).find(id => !initial.scene.elements[id]); assert(clickedId);
      assert.equal((clicked.scene.elements[clickedId] as { assetId?: string }).assetId, pumpkinAsset);

      await editor.getByRole('button', { name: '素材', exact: true }).click();
      await query.fill('透明');
      assert.equal(await editor.locator('[data-testid^="illustration-autumn-market-"]').count(), 10, 'Shared tags must remain searchable');
      await query.fill(pumpkin.name);
      const target = editor.locator('.page-wrap'), bounds = await target.boundingBox(); assert(bounds);
      await pumpkinCard.dragTo(target, { targetPosition: { x: bounds.width * .78, y: bounds.height * .25 } });
      await editor.locator('[data-testid="poster-editor"][data-element-count="22"]').waitFor();
      const dragged = await native('dragged'); await assertImages(dragged);
      const draggedId = Object.keys(dragged.scene.elements).find(id => !clicked.scene.elements[id]); assert(draggedId);
      assert.equal((dragged.scene.elements[draggedId] as { assetId?: string }).assetId, pumpkinAsset);
      assert.notDeepEqual(dragged.scene.elements[draggedId].transform, clicked.scene.elements[clickedId].transform, 'Drop location must affect the new image');
      await editor.getByRole('button', { name: '撤销', exact: true }).click();
      await editor.getByRole('button', { name: '撤销', exact: true }).click();
      assert.deepEqual(await native('insertions-undone'), initial);
      observations.editing = { movedIds: changed, insertedImages: 2, reusedAssets: Object.keys(dragged.assets).length, undoRestored: true };

      await editor.getByLabel('导出格式', { exact: true }).selectOption('png');
      await editor.getByLabel('导出倍率', { exact: true }).selectOption('1');
      await editor.getByRole('button', { name: '导出设置', exact: true }).click();
      const settings = editor.getByRole('dialog', { name: '导出设置', exact: true });
      await settings.getByLabel('导出页面', { exact: true }).selectOption('default');
      await settings.getByLabel('导出透明背景', { exact: true }).uncheck();
      await settings.getByRole('button', { name: '完成设置', exact: true }).click();
      const png = await download('png', 'autumn-template');
      assert.equal(png.bytes.subarray(1, 4).toString(), 'PNG'); assert.equal(png.bytes.readUInt32BE(16), 1080); assert.equal(png.bytes.readUInt32BE(20), 1440);
      const version = await editor.getByTestId('poster-editor').getAttribute('data-version'); assert(version);
      const fresh = await browser.newContext(contextOptions(browser)); lifecycle.own('autumn-fresh-context', () => fresh.close());
      observeOwnedContext(fresh, targetPage => {
        targetPage.on('pageerror', error => diagnostics.pageErrors.push(error.message));
        targetPage.on('console', message => {
          if (message.type() === 'error' && !expectedHostCspConsole(profileFor(browser).engine, message.text(), message.location().url, new URL(page.url()).origin)) diagnostics.unexpectedConsole.push(message.text());
        });
      });
      await fresh.addCookies(await page.context().cookies());
      const reopenedPage = await fresh.newPage(); await reopenedPage.goto(page.url());
      const reopenedEditor = reopenedPage.frameLocator(iframe);
      await reopenedEditor.locator(`[data-testid="poster-editor"][data-version="${version}"][data-element-count="20"]`).waitFor({ timeout: 90000 });
      await reopenedEditor.locator('.canvas-loading').waitFor({ state: 'hidden' });
      await reopenedEditor.locator('.preflight').getByText('2 项占位内容待确认', { exact: true }).waitFor();
      async function reopenedDownload(format: 'poster' | 'png') {
        await reopenedEditor.getByLabel('导出格式', { exact: true }).selectOption(format);
        const pending = reopenedPage.waitForEvent('download', { timeout: 45000 }); await reopenedEditor.getByTestId('export').click();
        const downloaded = await pending, path = join(directory, `reopened.${format}`); await downloaded.saveAs(path); return readFile(path);
      }
      const restored = await importNativePoster(await reopenedDownload('poster')); assert.deepEqual(restored, initial);
      const reopenedPng = await reopenedDownload('png');
      const pngPixels = await assertSamePngPixels(page, png.bytes, reopenedPng, 'Autumn fresh Host reopen');
      await reopenedPage.locator(iframe).screenshot({ path: join(directory, 'editor-reopened.png') });
      observations.saved = { version: Number(version), realSBlobs: 10, freshCookieOnlyReopen: true, exactNativeBytes: true, pngPixels };
      await editor.getByTestId('native-upload').setInputFiles(backup.path);
      await editor.locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor();
      await save(); assert.deepEqual(toDraftScene(await snapshot()), original, 'The asset acceptance must restore the incoming design');
    }, publish: async evidence => {
      await writeFile(join(directory, 'acceptance.json'), JSON.stringify({ passed: evidence.outcome === 'complete', templateId: template.id,
        resourceIds: resources.map(resource => resource.id), observations, lifecycle: evidence }, null, 2) + '\n');
    } });
  });
}
