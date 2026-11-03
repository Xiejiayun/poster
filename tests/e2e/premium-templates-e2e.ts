import { disableLocalFonts } from './browser-profiles.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { collectSBlobRefs } from '@unidocs/svalue-codec';
import {
  applyOperations, BUILTIN_FONTS_V4, effectivePageSize, exportNativePoster, importNativePoster, initialPosterScene, instantiateTemplate, pageElementIds,
  POSTER_TEMPLATES, toDraftScene, worldTransform, type DraftAsset, type FontInstance, type PosterDraftScene, type PosterSnapshot, type TextElementV4 as TextElement,
} from '@unidocs/doctype-poster';
import type { Page } from 'playwright';
import type { EditableComponentsE2eContext } from './editable-components-e2e.ts';
import { BUILTIN_FONT_ASSETS } from '../../packages/view-poster/src/font-assets.ts';
import { openRichText, replaceSelectedText } from './text-ui.ts';
import { PREMIUM_RESOURCES, VerificationLifecycle, observeOwnedContext, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const TEMPLATE_IDS = ['atelier-editorial', 'slow-coffee-campaign', 'cyanotype-exhibition'] as const;
type NativeDesign = Awaited<ReturnType<typeof importNativePoster>>;
interface Sample { id: string; pageId: string; titleId: string; assetId: string; native: NativeDesign; png: Buffer; meanDelta: number; titleMeanDelta: number }
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function titleOf(scene: PosterDraftScene, pageId: string): [string, TextElement] {
  assert.equal(scene.schemaVersion, 4, 'Premium acceptance must exercise the current v4 document');
  const id = pageElementIds(scene, pageId).find(id => scene.elements[id].type === 'text' && scene.elements[id].slot?.key === 'title');
  assert(id, 'Every premium template must expose its headline as an independent title slot');
  const element = scene.elements[id]; assert(element.type === 'text' && 'defaultStyle' in element);
  assert(['noto-serif-regular', 'noto-serif-bold'].includes(element.defaultStyle.fontId), 'Premium Chinese headlines must use the bundled Chinese serif font');
  assert(element.runs.every(run => run.style.fontId === element.defaultStyle.fontId), 'Every headline run must retain its intended Chinese serif instance');
  return [id, element];
}

function unchangedPages(before: PosterDraftScene, after: PosterDraftScene, except: string[] = []): void {
  for (const id of before.pageOrder.filter(id => !except.includes(id))) {
    assert.deepEqual(after.pages[id], before.pages[id], 'Editing or adding another page must preserve existing page metadata');
    for (const elementId of pageElementIds(before, id)) assert.deepEqual(after.elements[elementId], before.elements[elementId], 'Editing or adding another page must preserve every unrelated layer');
  }
  for (const [id, asset] of Object.entries(before.assets)) assert.deepEqual(after.assets[id], asset, 'Existing page image references must remain intact');
}

/** Decode the actual downloaded files in the current acceptance browser.
 * The full-page gate matches its mean channel-difference budget; a separate
 * headline region prevents a large photograph from hiding incorrect typography. */
export async function compareExports(page: Page, png: Buffer, svg: Buffer, scene: PosterDraftScene, titleId: string, assets: NativeDesign['assets']) {
  assert(scene.schemaVersion === 4);
  const title = scene.elements[titleId]; assert(title.type === 'text');
  const texts = pageElementIds(scene, scene.pageOrder[0]).flatMap(id => {
    const element = scene.elements[id]; return element.type === 'text' ? [{ id, text: element.text, fontIds: [element.defaultStyle.fontId, ...element.runs.map(run => run.style.fontId)] }] : [];
  });
  for (const id of new Set(texts.flatMap(text => text.fontIds))) {
    const font: FontInstance = scene.fonts[id], source = BUILTIN_FONT_ASSETS[id]; assert(font?.kind === 'builtin' && source);
    assert.deepEqual(font, BUILTIN_FONTS_V4[id], 'Native typography must retain the exact pinned built-in font identity');
    assert.equal(digest(await readFile(join(ROOT, 'packages/view-poster/assets/fonts', source.file))), font.digest, 'The font identity must match the shipped original font bytes');
  }
  const size = effectivePageSize(scene, scene.pageOrder[0]);
  const imageLayers = pageElementIds(scene, scene.pageOrder[0]).flatMap(elementId => {
    const element = scene.elements[elementId];
    if (element.type !== 'image') return [];
    assert(element.assetId, 'The exported image must reference a real template asset');
    assert(!element.adjustments || (!element.adjustments.brightness && !element.adjustments.contrast && !element.adjustments.saturation && !element.adjustments.grayscale), 'These source-photo templates must preserve their unadjusted image bytes');
    return [{ elementId, assetId: element.assetId }];
  });
  const matrix = worldTransform(scene, titleId);
  const corners = [[0, 0], [title.width, 0], [0, title.height], [title.width, title.height]].map(([x, y]) => ({ x: matrix[0] * x + matrix[2] * y + matrix[4], y: matrix[1] * x + matrix[3] * y + matrix[5] }));
  const bounds = { left: Math.max(0, Math.floor(Math.min(...corners.map(point => point.x)))), top: Math.max(0, Math.floor(Math.min(...corners.map(point => point.y)))), right: Math.min(size.width, Math.ceil(Math.max(...corners.map(point => point.x)))), bottom: Math.min(size.height, Math.ceil(Math.max(...corners.map(point => point.y)))) };
  const result = await page.evaluate(async ({ png, svg, width, height, bounds, texts, imageLayers }) => {
    const markup = new TextDecoder().decode(Uint8Array.from(atob(svg), char => char.charCodeAt(0)));
    const document = new DOMParser().parseFromString(markup, 'image/svg+xml');
    const pixels: Uint8ClampedArray[] = [];
    for (const [base64, type] of [[png, 'image/png'], [svg, 'image/svg+xml']]) {
      // WebKit routes blob: image loads through its offline/request interception.
      // Decode the same downloaded bytes inline without relaxing network isolation.
      const image = new Image(); image.src = `data:${type};base64,${base64}`; await image.decode();
      if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error('Export dimensions must match the actual page');
      const canvas = window.document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); pixels.push(context.getImageData(0, 0, width, height).data);
    }
    let total = 0, titleTotal = 0, titleChannels = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let channel = 0; channel < 4; channel++) {
      const at = (y * width + x) * 4 + channel, delta = Math.abs(pixels[0][at] - pixels[1][at]); total += delta;
      if (x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom) { titleTotal += delta; titleChannels++; }
    }
    const style = [...document.querySelectorAll('style')].map(element => element.textContent).join('\n');
    return { meanDelta: total / pixels[0].length, titleMeanDelta: titleTotal / titleChannels,
      parseErrors: document.querySelectorAll('parsererror').length, textNodes: document.querySelectorAll('text').length,
      texts: texts.map(({ id, text }) => { const glyphs = document.getElementById(`poster:glyphs:${id}`) ?? document.getElementById(id); const paths = [...(glyphs?.querySelectorAll('path') ?? [])]; return { id, outlined: !text.trim() || paths.length > 0 && paths.every(path => !!path.getAttribute('d')) }; }),
      hrefs: [...document.querySelectorAll('[href]')].map(element => element.getAttribute('href')!), style, deviceFonts: window.document.fonts.size,
      imageDefinitions: document.querySelectorAll('image').length,
      images: imageLayers.map(({ elementId, assetId }) => {
        const reference = document.getElementById(elementId)?.querySelector('use')?.getAttribute('href');
        const image = reference?.startsWith('#') ? document.getElementById(reference.slice(1)) : null;
        return { elementId, assetId, href: image?.localName === 'image' ? image.getAttribute('href') : null };
      }) };
  }, { png: png.toString('base64'), svg: svg.toString('base64'), ...size, bounds, texts, imageLayers });
  assert.equal(result.parseErrors, 0, 'The downloaded SVG must be valid XML');
  assert(result.texts.every(text => text.outlined), 'Every Chinese and Latin text layer must export nonempty fixed glyph outlines');
  assert.equal(result.textNodes, 0, 'V4 SVG must render fixed outlines; native round-trip checks preserve editable text and runs');
  assert(result.hrefs.every(href => href.startsWith('#') || href.startsWith('data:')), 'Standalone SVG must not reference sibling files or remote resources');
  assert(!/@font-face|local\s*\(|@import|https?:|file:/i.test(result.style), 'V4 outlined SVG must not depend on browser font loading');
  assert.equal(result.deviceFonts, 0, 'Offline verification must not load a FontFace');
  assert(result.images.length > 0, 'The SVG must contain the template photographs');
  assert.equal(result.imageDefinitions, new Set(imageLayers.map(image => image.assetId)).size, 'SVG image definitions must match the referenced template assets');
  for (const image of result.images) {
    const asset: DraftAsset = scene.assets[image.assetId];
    const prefix = `data:${asset.mediaType};base64,`, href = image.href;
    assert(typeof href === 'string' && href.startsWith(prefix), `SVG layer ${image.elementId} must embed its own ${asset.mediaType} asset`);
    assert.deepEqual(Buffer.from(href.slice(prefix.length), 'base64'), Buffer.from(assets[image.assetId]), `SVG layer ${image.elementId} must retain the exact bytes of asset ${image.assetId}`);
  }
  assert(result.meanDelta < 1, `Canvas/SVG full-page mean channel difference must remain below 1: ${result.meanDelta}`);
  assert(result.titleMeanDelta < 4, `Canvas/SVG headline mean channel difference must remain below 4: ${result.titleMeanDelta}`);
  return { meanDelta: result.meanDelta, titleMeanDelta: result.titleMeanDelta };
}

/** Exercise each premium design through the existing real Host session and then
 * restore the incoming design. No client snapshot or storage success is mocked. */
export async function runPremiumTemplatesE2e(context: EditableComponentsE2eContext): Promise<void> {
  const { page, editor, save, snapshot, download, selectLayer, output, check, reload } = context;
  const original = await snapshot(), backup = await download('poster', 'premium-baseline');
  const undo = editor.getByRole('button', { name: '撤销', exact: true }), redo = editor.getByRole('button', { name: '重做', exact: true });
  const samples: Sample[] = [], observations: Record<string, unknown>[] = [];
  const manifest = JSON.parse(await readFile(join(ROOT, 'packages/view-poster/assets/photos/manifest.json'), 'utf8')) as { id: string; file: string; sha256: string }[];
  const browser = page.context().browser(); assert(browser);
  const requests: string[] = [], comparisonErrors: string[] = [], unexpectedConsole: string[] = [];
  const lifecycle = new VerificationLifecycle(PREMIUM_RESOURCES, { pageErrors: comparisonErrors, unexpectedConsole });
  let restoredBaseline = false;
  await runWithLifecycle({ lifecycle, business: async () => {
  const comparisonContext = await browser.newContext({ offline: true, serviceWorkers: 'block' });
  lifecycle.own('premium-comparison-context', () => comparisonContext.close());
  observeOwnedContext(comparisonContext, target => {
    target.on('pageerror', error => comparisonErrors.push(error.message));
    target.on('console', message => { if (message.type() === 'error') unexpectedConsole.push(message.text()); });
  });
  await comparisonContext.route('**/*', route => { requests.push(route.request().url()); return route.abort(); });
  const comparison = await comparisonContext.newPage();
  const localFontsDisabled = await disableLocalFonts(comparison);
  await comparison.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');

  async function drawn(): Promise<void> {
    await editor.locator('.canvas-loading').waitFor({ state: 'hidden' });
    await editor.locator('.canvas-viewport canvas').first().evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await editor.locator('.canvas-error').count(), 0, 'Premium templates must render without canvas errors');
    const preflight = await editor.locator('.preflight').innerText();
    assert(!preflight.includes('缺字：'), 'Premium templates must use supported glyphs');
    assert(!preflight.includes('处文字溢出'), 'Premium templates must fit all text frames');
    assert(!preflight.includes('项占位内容待确认'), 'Finished premium templates must contain no placeholder content');
  }
  async function native(name: string): Promise<NativeDesign> { return importNativePoster((await download('poster', name)).bytes); }
  async function blank(): Promise<void> {
    const initial = initialPosterScene(4), scene = applyOperations(initial, [{ type: 'setPageSize', width: 1200, height: 1600 }, { type: 'resizePages', pageIds: initial.pageOrder, width: 1200, height: 1600, fit: 'none' }]);
    await editor.getByTestId('native-upload').setInputFiles({ name: 'premium-empty.poster', mimeType: 'application/octet-stream', buffer: Buffer.from(await exportNativePoster(scene, {})) });
    await editor.locator('[data-testid="poster-editor"][data-element-count="0"][data-dirty="true"]').waitFor();
    await editor.getByTestId(`page-${scene.pageOrder[0]}`).waitFor();
  }
  async function apply(id: typeof TEMPLATE_IDS[number]): Promise<void> {
    const template = POSTER_TEMPLATES.find(template => template.id === id); assert(template, `Missing premium template ${id}`);
    assert.equal(template.category, '质感精选');
    await editor.getByRole('button', { name: '设计', exact: true }).click();
    const back = editor.getByTestId('template-detail-back'); if (await back.isVisible()) await back.click();
    await editor.getByRole('button', { name: '质感精选', exact: true }).click();
    await editor.getByLabel('搜索模板', { exact: true }).fill(template.name);
    const card = editor.getByTestId(`template-${id}`), image = card.locator('img.page-preview');
    await image.waitFor({ timeout: 45000 });
    await image.evaluate(async element => { const image = element as HTMLImageElement; await image.decode(); if (!image.naturalWidth) throw new Error('Template preview is empty'); });
    await card.click();
    await editor.getByTestId('template-replace-page').click();
    await editor.locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor();
    // Adding a blank page already marks the document dirty. Wait for the
    // applied template's own page name so asynchronous image loading cannot
    // make that preexisting dirty state look like a completed application.
    await editor.locator('.page-tab.active').getByText(template.name, { exact: true }).waitFor({ timeout: 45000 });
    await drawn();
  }
  async function assertSourceBytes(value: NativeDesign): Promise<void> {
    for (const [id, bytes] of Object.entries(value.assets)) {
      const source = manifest.find(resource => resource.sha256 === digest(bytes)); assert(source, `Template image ${id} must match a bundled source asset`);
      assert.deepEqual(Buffer.from(bytes), await readFile(join(ROOT, 'packages/view-poster/assets/photos', source.file)), 'Real Host image bytes must equal the shipped asset');
    }
  }
  async function changeTitle(id: string, text: string): Promise<void> {
    await selectLayer(id); await replaceSelectedText(editor, text); await drawn();
  }
  async function exportDefaults(): Promise<void> {
    await editor.getByLabel('导出格式', { exact: true }).selectOption('png');
    await editor.getByLabel('导出倍率', { exact: true }).selectOption('1');
    await editor.getByRole('button', { name: '导出设置', exact: true }).click();
    const settings = editor.getByRole('dialog', { name: '导出设置', exact: true });
    await settings.getByLabel('导出页面', { exact: true }).selectOption('default');
    await settings.getByLabel('导出透明背景', { exact: true }).uncheck();
    await settings.getByRole('button', { name: '完成设置', exact: true }).click();
  }

    await exportDefaults();
    for (const id of TEMPLATE_IDS) await check(`Premium template ${id} previews, edits Chinese text, persists photos and exports through the real Host`, async () => {
      await blank(); await apply(id); await save();
      const saved = await snapshot(), scene = toDraftScene(saved), pageId = scene.pageOrder[0];
      assert.deepEqual(effectivePageSize(scene, scene.pageOrder[0]), { width: 1200, height: 1600 }); assert.equal(scene.pageOrder.length, 1);
      assert.equal(Object.keys(scene.elements).length, Object.keys(instantiateTemplate(id, 4).elements).length, 'The actual template must retain all editable source layers');
      assert(Object.values(scene.elements).every(element => element.slot?.state !== 'placeholder'), 'All sample content must be filled');
      const images = Object.entries(scene.elements).filter(([, element]) => element.type === 'image');
      assert.equal(images.length, 1, 'Each premium design must contain one independent primary photograph');
      const [imageId, image] = images[0]; assert(image.type === 'image' && image.assetId);
      assert.equal(Object.keys(collectSBlobRefs(saved as never)).length, 1, 'The photo must be committed as a real Host SBlob');
      assert(Object.values(scene.elements).filter(element => element.type === 'text').length >= 3, 'Headlines and supporting copy must remain editable layers');
      const [titleId, title] = titleOf(scene, pageId); assert.match(title.text, /[\u3400-\u9fff]/);
      await selectLayer(imageId); assert(await editor.getByTestId('replace-image').isEnabled(), 'The photograph must be independently replaceable');
      const before = await native(`${id}-before-edit`); await assertSourceBytes(before);
      await changeTitle(titleId, '向光'); await save();
      const edited = await snapshot(); assert.equal((edited.elements[titleId] as TextElement).text, '向光');
      const [, editedTitle] = titleOf(toDraftScene(edited), pageId); assert.deepEqual(editedTitle.defaultStyle, title.defaultStyle);
      for (const layerId of Object.keys(saved.elements).filter(layerId => layerId !== titleId)) assert.deepEqual(edited.elements[layerId], saved.elements[layerId], 'Editing a headline must not change its image or other layers');
      assert.deepEqual(edited.assets, saved.assets, 'A text edit must preserve the actual photo SBlob');
      await undo.click(); await save(); assert.deepEqual(await snapshot(), saved, 'One Undo must restore the full original template');
      await redo.click(); await save(); assert.deepEqual(await snapshot(), edited, 'Redo must restore only the Chinese headline edit');
      await undo.click(); await save(); await reload(); await drawn();
      assert.deepEqual(await snapshot(), saved, 'The image and editable typography must survive a real Host reopen');
      const png = await download('png', id), svg = await download('svg', id), restored = await native(id);
      assert.equal(png.bytes.readUInt32BE(16), 1200); assert.equal(png.bytes.readUInt32BE(20), 1600);
      assert.deepEqual(restored.scene, before.scene); assert.deepEqual(restored.assets, before.assets, 'Save/reopen/native export must preserve exact original photo bytes');
      const parity = await compareExports(comparison, png.bytes, svg.bytes, scene, titleId, restored.assets);
      assert.deepEqual(requests, [], 'Portable premium SVG must render offline without any network request'); assert.deepEqual(comparisonErrors, []);
      samples.push({ id, pageId, titleId, assetId: image.assetId, native: restored, png: png.bytes, ...parity });
      observations.push({ id, name: scene.pages[pageId].name, width: 1200, height: 1600, elements: Object.keys(scene.elements).length, assetSha256: digest(restored.assets[image.assetId]), titleFont: title.defaultStyle.fontId, offline: true, localFontsDisabled, ...parity });
    });

    let combined: PosterSnapshot, collection: NativeDesign;
    await check('Three premium templates coexist as independent pages with distinct real photo assets', async () => {
      assert.equal(new Set(samples.map(sample => digest(sample.native.assets[sample.assetId]))).size, 3, 'The three templates must use genuinely different photographs');
      await blank();
      let previous: PosterDraftScene | undefined;
      for (const [index, id] of TEMPLATE_IDS.entries()) {
        if (index) {
          await editor.getByRole('button', { name: '＋ 添加页面', exact: true }).click();
          await editor.locator(`.page-tabs:has(> .page-tab:nth-child(${index + 1})):not(:has(> .page-tab:nth-child(${index + 2})))`).waitFor();
        }
        await apply(id); await save(); const current = toDraftScene(await snapshot());
        assert.equal(current.pageOrder.length, index + 1);
        if (previous) unchangedPages(previous, current);
        previous = current;
      }
      combined = await snapshot(); collection = await native('premium-collection');
      assert.equal(combined.pageOrder.length, 3); assert.equal(Object.keys(combined.assets).length, 3);
      assert.equal(Object.keys(collectSBlobRefs(combined as never)).length, 3, 'Every different photo must have an actual persisted Host blob');
      const allLayers = combined.pageOrder.flatMap(id => pageElementIds(combined, id));
      assert.equal(new Set(allLayers).size, allLayers.length, 'Pages must own independent editable layers');
      for (const [index, pageId] of combined.pageOrder.entries()) {
        await editor.getByTestId(`page-${pageId}`).click(); await drawn();
        const png = await download('png', `premium-combined-${TEMPLATE_IDS[index]}`);
        assert.deepEqual(png.bytes, samples[index].png, 'Combining pages must leave the exact exported appearance unchanged');
        assert.deepEqual(collection.assets[samples[index].assetId], samples[index].native.assets[samples[index].assetId]);
      }
      await assertSourceBytes(collection);
    });

    await check('Editing one premium page preserves the other pages and their exported pixels', async () => {
      const pageId = combined.pageOrder[1], [titleId] = titleOf(toDraftScene(combined), pageId);
      await editor.getByTestId(`page-${pageId}`).click(); await changeTitle(titleId, '慢饮'); await save();
      const edited = await snapshot(); assert.equal((edited.elements[titleId] as TextElement).text, '慢饮');
      unchangedPages(toDraftScene(combined), toDraftScene(edited), [pageId]);
      assert.deepEqual(edited.assets, combined.assets, 'A page-local edit must keep all three saved image blobs');
      for (const index of [0, 2]) {
        await editor.getByTestId(`page-${combined.pageOrder[index]}`).click(); await drawn();
        assert.deepEqual((await download('png', `premium-unchanged-${TEMPLATE_IDS[index]}`)).bytes, samples[index].png, 'Other pages must export byte-identical PNG after the middle page changes');
      }
      await undo.click(); await save(); assert.deepEqual(await snapshot(), combined, 'One Undo must restore the middle page without disturbing its neighbors');
    });

    await check('The premium collection round-trips native files with exact image bytes and Chinese font identities', async () => {
      const exported = await download('poster', 'premium-collection');
      // Commit the empty scene before reimporting: returning to the existing
      // saved collection from an unsaved blank draft correctly clears dirty.
      await blank(); await save(); await reload();
      const empty = await snapshot();
      assert.equal(Object.keys(empty.elements).length, 0);
      assert.equal(Object.keys(collectSBlobRefs(empty as never)).length, 0, 'The formal baseline must be empty before collection reimport');
      await editor.getByTestId('native-upload').setInputFiles(exported.path);
      await editor.getByTestId(`page-${combined.pageOrder[0]}`).waitFor();
      await editor.locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(combined.elements).length}"][data-dirty="true"]`).waitFor();
      await save(); await reload(); await drawn();
      assert.deepEqual(await snapshot(), combined, 'Import/save/reopen must restore the exact scene and real SBlob identities');
      const restored = await native('premium-collection-roundtrip');
      assert.deepEqual(restored.scene, collection.scene, 'All page order, editable text, fonts and image crop data must survive native reimport');
      assert.deepEqual(restored.assets, collection.assets, 'All photograph bytes must survive native reimport');
      for (const [index, pageId] of combined.pageOrder.entries()) {
        await editor.getByTestId(`page-${pageId}`).click(); await drawn();
        const [titleId, title] = titleOf(restored.scene, pageId); await selectLayer(titleId);
        const dialog = await openRichText(editor), font = dialog.getByLabel('富文本字体', { exact: true });
        assert.equal(await font.inputValue(), title.defaultStyle.fontId);
        assert((await font.locator('option:checked').innerText()).includes(restored.scene.fonts[title.defaultStyle.fontId].family));
        await dialog.getByRole('button', { name: '取消', exact: true }).click();
        assert.deepEqual((await download('png', `premium-roundtrip-${TEMPLATE_IDS[index]}`)).bytes, samples[index].png, 'Native round-trip must retain exact rendered appearance');
      }
      await editor.getByRole('button', { name: '设计', exact: true }).click();
      await editor.getByRole('button', { name: '质感精选', exact: true }).click();
      await editor.getByLabel('搜索模板', { exact: true }).fill('');
      await page.screenshot({ path: join(output, 'premium-templates-editor.png'), fullPage: true });
      await editor.getByTestId('native-upload').setInputFiles(backup.path);
      await editor.locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor(); await save();
      assert.deepEqual(await snapshot(), original, 'Premium verification must restore the incoming saved design');
      restoredBaseline = true;
    });
  }, publish: async final => {
    await writeFile(join(output, 'premium-templates.json'), JSON.stringify({ templates: observations, collectionPages: 3, distinctPhotoAssets: 3, restoredBaseline,
      status: final.outcome === 'complete' ? 'passed' : 'failed', lifecycle: final, failures: lifecycle.errors.map(String), finalizedAt: final.finalizedAt }, null, 2) + '\n');
  } });
}
