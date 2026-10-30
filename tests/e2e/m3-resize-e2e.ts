import { contextOptions } from './browser-profiles.ts';
import assert from 'node:assert/strict';
import { confirmSinglePdfDownload, finishSinglePdfDownload } from './pdf-ui.ts';
import { inspectPdf, renderPdf } from '../pdf/runtime.ts';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { unzipSync } from 'fflate';
import { decodeSValue } from '@unidocs/svalue-codec';
import {
  applyOperations, clonePoster, effectivePageSize, elementBase, exportNativePoster, importNativePoster,
  initialPosterScene, instantiateTemplate, migratePosterSceneToV4, multiplyTransform, pageElementIds, toDraftScene, worldTransform,
  type DraftAsset, type PosterDraftScene, type PosterSnapshot,
} from '@unidocs/doctype-poster';
import type { FrameLocator, Page } from 'playwright';
import type { PosterRegistration } from '../../scripts/dev-local.ts';

const ROOT = resolve(import.meta.dirname, '../..'), IFRAME = 'iframe[title="当前版本 · 文档视图"]';
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type Design = Awaited<ReturnType<typeof importNativePoster>>;
type Evidence = { name: string; [key: string]: unknown };

function mixedScene(): PosterDraftScene {
  return migratePosterSceneToV4(applyOperations(initialPosterScene(3), [
    { type: 'resizePages', pageIds: ['page-1'], width: 1200, height: 1600, fit: 'none' },
    { type: 'renamePage', pageId: 'page-1', name: 'Portrait' },
    { type: 'setBackground', pageId: 'page-1', background: '#ffeeee' },
    { type: 'addElement', pageId: 'page-1', elementId: 'portrait-marker', element: { ...elementBase('Portrait marker', 100, 100, 100, 100), type: 'shape', kind: 'rect', fill: '#aa0000', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 } },
    { type: 'addPage', pageId: 'square', name: 'Square', background: '#eeffee', size: { width: 1200, height: 1200 } },
    { type: 'addElement', pageId: 'square', elementId: 'square-marker', element: { ...elementBase('Square marker', 120, 80, 90, 90), type: 'shape', kind: 'ellipse', fill: '#00aa00', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 } },
    { type: 'addPage', pageId: 'landscape', name: 'Landscape', background: '#eeeeff', size: { width: 1600, height: 900 } },
    { type: 'addElement', pageId: 'landscape', elementId: 'landscape-marker', element: { ...elementBase('Landscape marker', 80, 120, 60, 60), type: 'shape', kind: 'rect', fill: '#0000aa', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 } },
  ]));
}

/** Original shipped photo bytes, with deterministic source template IDs. */
async function photography(): Promise<Design> {
  let serial = 0;
  const scene = instantiateTemplate('atelier-editorial', { targetVersion: 4, idFactory: prefix => `${prefix}-resize-${++serial}` });
  const manifest = JSON.parse(await readFile(join(ROOT, 'packages/view-poster/assets/photos/manifest.json'), 'utf8')) as (DraftAsset & { id: string; file: string; sha256: string })[];
  const photo = manifest.find(item => item.id === 'atelier-still-life'); assert(photo);
  const bytes = Uint8Array.from(await readFile(join(ROOT, 'packages/view-poster/assets/photos', photo.file)));
  assert.equal(hash(bytes), photo.sha256);
  scene.assets.photo = { width: photo.width, height: photo.height, mediaType: photo.mediaType, byteLength: bytes.length };
  for (const element of Object.values(scene.elements)) if (element.type === 'image') {
    element.assetId = 'photo'; if (element.slot) element.slot.state = 'filled';
    const ratio = photo.width / photo.height, frame = element.width / element.height;
    element.crop = ratio > frame ? { x: (1 - frame / ratio) / 2, y: 0, width: frame / ratio, height: 1 }
      : { x: 0, y: (1 - ratio / frame) / 2, width: 1, height: ratio / frame };
  }
  return { scene, assets: { photo: bytes } };
}

/** Independent relative glyph matrix and crop checks, not the planner's own diagnostics. */
function assertAdaptive(before: PosterDraftScene, after: PosterDraftScene, pageId: string): void {
  assert.deepEqual(after.pageSize, before.pageSize);
  assert.deepEqual(after.assets, before.assets); assert.deepEqual(after.fonts, before.fonts);
  assert.deepEqual(Object.keys(after.elements).sort(), Object.keys(before.elements).sort());
  for (const id of pageElementIds(before, pageId)) {
    const old = before.elements[id], next = after.elements[id];
    if (old.locked) { assert.deepEqual(next, old); continue; }
    if (old.type === 'text' && next.type === 'text') {
      assert.equal(next.text, old.text);
      const oldSize='defaultStyle' in old?old.defaultStyle.fontSize:old.fontSize,newSize='defaultStyle' in next?next.defaultStyle.fontSize:next.fontSize;
      const a = worldTransform(before, id).slice(0, 4).map(v => v * oldSize), b = worldTransform(after, id).slice(0, 4).map(v => v * newSize);
      const determinant = a[0] * a[3] - a[1] * a[2]; assert(Math.abs(determinant) > 1e-12);
      const relative = [(b[0] * a[3] - b[2] * a[1]) / determinant, (b[1] * a[3] - b[3] * a[1]) / determinant,
        (b[2] * a[0] - b[0] * a[2]) / determinant, (b[3] * a[0] - b[1] * a[2]) / determinant];
      assert(Math.max(Math.abs(relative[1]), Math.abs(relative[2]), Math.abs(relative[0] - relative[3])) <= 1e-8, `${id}: uniform glyph transform`);
      const trace = b[0] ** 2 + b[1] ** 2 + b[2] ** 2 + b[3] ** 2, det = b[0] * b[3] - b[1] * b[2];
      const minimum = Math.sqrt((trace - Math.sqrt(Math.max(0, trace * trace - 4 * det * det))) / 2);
      assert(minimum + 1e-6 >= (old.slot?.key === 'title' ? 48 : 16), `${id}: world minimum font size`);
    }
    if (next.type === 'image' && next.assetId) {
      const asset = after.assets[next.assetId], crop = next.crop;
      assert(crop.x >= 0 && crop.y >= 0 && crop.x + crop.width <= 1 + 1e-9 && crop.y + crop.height <= 1 + 1e-9);
      if (next.fit === 'cover') assert(Math.abs((crop.width * asset.width / (crop.height * asset.height)) / (next.width / next.height) - 1) <= 1e-6);
    }
  }
}

export async function runM3ResizeE2e({ page, registration, output, check, observePage }: {
  page: Page; registration: PosterRegistration; output: string;
  check(name: string, work: () => Promise<void>): Promise<void>; observePage(page: Page): void;
}): Promise<void> {
  const directory = join(output, 'm3-resize'); await mkdir(directory, { recursive: true });
  const editor = page.frameLocator(IFRAME), evidence: Evidence[] = []; let documentId = '', version = 0, serial = 0;
  const url = () => `${registration.urls.portal}/portal/#/d/${documentId}`;
  async function ready(target = editor) {
    await target.locator(`[data-testid="poster-editor"][data-version="${version}"]`).waitFor({ timeout: 90_000 });
    await target.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 });
    assert.equal(await target.locator('.canvas-error').count(), 0);
  }
  async function create(name: string) {
    await page.goto(`${registration.urls.portal}/portal/`); await page.getByRole('button', { name: '新建文档', exact: true }).click();
    await page.getByLabel('文档类型', { exact: true }).selectOption(registration.documentType); await page.getByLabel('名称', { exact: true }).fill(`M3 resize · ${name}`);
    await page.getByRole('button', { name: '创建', exact: true }).click(); await page.waitForURL(/#\/d\//);
    documentId = page.url().split('/d/')[1]; version = 0; await ready();
  }
  async function download(format: string, name: string, target = editor, targetPage = page) {
    await target.getByLabel('导出格式', { exact: true }).selectOption(format);
    const pending = targetPage.waitForEvent('download', { timeout: 90_000 }); await target.getByTestId('export').click();
    if (format === 'pdf') await confirmSinglePdfDownload(target);
    const item = await pending, path = join(directory, `${++serial}-${name}-${item.suggestedFilename()}`); await item.saveAs(path);
    if (format === 'pdf') await finishSinglePdfDownload(target);
    return { path, bytes: await readFile(path) };
  }
  async function native(name: string): Promise<Design> { return importNativePoster((await download('poster', name)).bytes); }
  async function importDesign(design: Design) {
    await editor.getByTestId('native-upload').setInputFiles({ name: 'resize-source.poster', mimeType: 'application/octet-stream', buffer: Buffer.from(await exportNativePoster(design.scene, design.assets)) });
    // A previous import may already display "本地草稿已保存". Wait for the
    // actual Host draft payload, rather than accepting that stale status text.
    const deadline = Date.now() + 90_000; let persistedScene: unknown;
    while (Date.now() < deadline) {
      assert.deepEqual(await editor.getByRole('alert').allTextContents(), [], 'The imported design must not report an error');
      const raw = await page.evaluate(async ({ documentId, tenantId, version }) => {
        const db = await new Promise<IDBDatabase>((done, fail) => { const request = indexedDB.open('unidocs-view-drafts'); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
        try {
          const rows = await new Promise<{ scope: string; baseVersionIdx: number; bytes: ArrayBuffer }[]>((done, fail) => {
            const request = db.transaction('drafts', 'readonly').objectStore('drafts').getAll(); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error);
          });
          const row = rows.find(row => { const scope = JSON.parse(row.scope); return scope[0] === tenantId && scope[2] === documentId && row.baseVersionIdx === version; });
          return row ? Array.from(new Uint8Array(row.bytes)) : null;
        } finally { db.close(); }
      }, { documentId, tenantId: registration.tenantId, version });
      if (raw?.length) {
        persistedScene = JSON.parse(new TextDecoder().decode(unzipSync(Uint8Array.from(raw))['draft.json'])).scene;
        if (isDeepStrictEqual(persistedScene, design.scene)) break;
      }
      await pause(100);
    }
    assert.deepEqual(persistedScene, design.scene, 'The actual imported design must reach Host draft storage'); await ready();
    assert.deepEqual(await native('imported'), design);
  }
  async function save() {
    await editor.getByTestId('save-version').click(); version++; await ready();
    await editor.locator('[data-testid="poster-editor"][data-dirty="false"]').waitFor({ timeout: 90_000 });
  }
  async function snapshot(): Promise<PosterSnapshot> {
    const bytes = await page.evaluate(async path => { const response = await fetch(path); if (!response.ok) throw new Error(`Snapshot ${response.status}`); return Array.from(new Uint8Array(await response.arrayBuffer())); }, `${registration.urls.portal}/api/v1/tenants/${registration.tenantId}/documents/${documentId}/versions/${version}/snapshot`);
    return decodeSValue(Uint8Array.from(bytes)) as unknown as PosterSnapshot;
  }
  async function openResize(pageId: string, width: number, height: number, mode: string, scope = 'current') {
    await editor.getByTestId(`page-${pageId}`).click(); await editor.getByRole('button', { name: '调整页面尺寸', exact: true }).click();
    const dialog = editor.getByRole('dialog', { name: '调整页面尺寸', exact: true });
    await dialog.getByLabel('尺寸调整范围').selectOption(scope); await dialog.getByLabel('目标页面宽度').fill(String(width)); await dialog.getByLabel('目标页面高度').fill(String(height));
    await dialog.getByLabel('尺寸适配模式').selectOption(mode); return dialog;
  }
  async function preview(dialog: ReturnType<FrameLocator['getByRole']>) {
    await dialog.getByRole('button', { name: '生成预览', exact: true }).click();
    await dialog.getByRole('status').filter({ hasText: /^已检查/ }).waitFor({ timeout: 90_000 });
    for (const image of await dialog.locator('.resize-comparison img').all()) await image.evaluate(async element => { await (element as HTMLImageElement).decode(); });
  }
  async function apply(dialog: ReturnType<FrameLocator['getByRole']>) {
    await dialog.getByRole('button', { name: /^应用(?:尺寸|（保留)/ }).click(); await dialog.waitFor({ state: 'hidden' }); await ready();
  }
  async function undoRedo(before: Design, after: Design) {
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); assert.deepEqual(await native('one-undo'), before);
    await editor.getByRole('button', { name: '重做', exact: true }).click(); assert.deepEqual(await native('one-redo'), after);
  }
  async function freshReopen(expected: Design) {
    const browser = page.context().browser()!, context = await browser.newContext(contextOptions(browser));
    try { await context.addCookies(await page.context().cookies()); const fresh = await context.newPage(); observePage(fresh); await fresh.goto(url()); const view = fresh.frameLocator(IFRAME); await ready(view);
      assert.deepEqual(await importNativePoster((await download('poster', 'fresh-reopen', view, fresh)).bytes), expected);
    } finally { await context.close(); }
  }

  await check('M3 mixed page sizes preserve existing pages when changing defaults, adding and duplicating pages', async () => {
    await create('mixed'); const source = { scene: mixedScene(), assets: {} }; await importDesign(source);
    await editor.getByTestId('page-page-1').click();
    await editor.getByLabel('新页面默认宽度').fill('777'); await editor.getByLabel('新页面默认高度').fill('888');
    const changed = await native('default-changed'); assert.deepEqual(changed.scene.pages, source.scene.pages); assert.deepEqual(changed.scene.elements, source.scene.elements); assert.deepEqual(changed.scene.pageSize, { width: 777, height: 888 });
    await editor.getByRole('button', { name: '＋ 添加页面', exact: true }).click(); const added = await native('default-page');
    assert.equal(added.scene.pageOrder.length, 4); const newId = added.scene.pageOrder.find(id => !source.scene.pages[id]); assert(newId);
    assert.deepEqual(effectivePageSize(added.scene, newId), { width: 777, height: 888 });
    await editor.getByTestId('page-landscape').click(); await editor.getByRole('button', { name: '复制页面', exact: true }).click();
    const duplicated = await native('duplicate-page'); const duplicate = duplicated.scene.pageOrder.find(id => !added.scene.pages[id]); assert(duplicate);
    assert.deepEqual(effectivePageSize(duplicated.scene, duplicate), { width: 1600, height: 900 });
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); assert.deepEqual(await native('duplicate-undone'), added);
    evidence.push({ name: 'defaults-and-duplicates', default: changed.scene.pageSize, pages: added.scene.pageOrder.map(id => effectivePageSize(added.scene, id)) });
  });
  await check('M3 current, selected and all page resize previews cancel, invalidate and apply as one Undo', async () => {
    const before = await native('scope-before');
    let dialog = await openResize('page-1', 1000, 1000, 'none'); await preview(dialog); await dialog.getByRole('button', { name: '取消', exact: true }).click();
    assert.deepEqual(await native('cancelled'), before);
    dialog = await openResize('page-1', 1000, 1000, 'none'); await preview(dialog);
    await dialog.getByLabel('目标页面宽度').fill('1100'); assert(await dialog.getByRole('button', { name: '应用尺寸', exact: true }).isDisabled());
    await dialog.getByLabel('目标页面宽度').fill('1000'); await preview(dialog); await apply(dialog);
    const current = await native('current-sized'); assert.deepEqual(current.scene.elements, before.scene.elements);
    assert.deepEqual(effectivePageSize(current.scene, 'page-1'), { width: 1000, height: 1000 });
    for (const id of before.scene.pageOrder.filter(id => id !== 'page-1')) assert.deepEqual(current.scene.pages[id], before.scene.pages[id]);
    await undoRedo(before, current);
    dialog = await openResize('page-1', 1600, 900, 'contain', 'selected');
    await dialog.getByLabel('调整第 1 页 Portrait', { exact: true }).uncheck();
    for (const id of ['square', 'landscape']) await dialog.getByLabel(`调整第 ${current.scene.pageOrder.indexOf(id) + 1} 页 ${current.scene.pages[id].name}`, { exact: true }).check();
    await preview(dialog); await dialog.screenshot({ path: join(directory, 'selected-preview.png') }); await apply(dialog);
    const selected = await native('selected-sized');
    for (const id of ['square', 'landscape']) {
      assert.deepEqual(effectivePageSize(selected.scene, id), { width: 1600, height: 900 });
      const size = effectivePageSize(current.scene, id), scale = Math.min(1600 / size.width, 900 / size.height);
      for (const root of current.scene.pages[id].childIds) assert.deepEqual(selected.scene.elements[root].transform, multiplyTransform([scale, 0, 0, scale, (1600 - size.width * scale) / 2, (900 - size.height * scale) / 2], current.scene.elements[root].transform));
    }
    for (const id of current.scene.pageOrder.filter(id => !['square', 'landscape'].includes(id))) {
      assert.deepEqual(selected.scene.pages[id], current.scene.pages[id]); for (const element of pageElementIds(current.scene, id)) assert.deepEqual(selected.scene.elements[element], current.scene.elements[element]);
    }
    await undoRedo(current, selected);
    dialog = await openResize('page-1', 1200, 1200, 'none', 'all'); await preview(dialog); await apply(dialog);
    const all = await native('all-sized'); assert.deepEqual(all.scene.elements, selected.scene.elements); all.scene.pageOrder.forEach(id => assert.deepEqual(effectivePageSize(all.scene, id), { width: 1200, height: 1200 }));
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); assert.deepEqual(await native('all-undone'), selected);
    await save(); assert.deepEqual(toDraftScene(await snapshot()), selected.scene); await freshReopen(selected);
    evidence.push({ name: 'resize-scopes', cancelUnchanged: true, settingsInvalidate: true, oneUndo: true, realSaveAndFreshReopen: true, sizes: selected.scene.pageOrder.map(id => effectivePageSize(selected.scene, id)) });
  });
  await check('M3 mixed-size Host downloads retain each page size in PNG/JPEG ZIP, SVG, PDF and native roundtrip', async () => {
    const expected = await native('mixed-export-source');
    await editor.getByLabel('导出格式', { exact: true }).selectOption('png');
    await editor.getByRole('button', { name: '导出设置', exact: true }).click(); await editor.getByLabel('导出页面', { exact: true }).selectOption('all'); await editor.getByRole('button', { name: '完成设置', exact: true }).click();
    for (const format of ['png', 'jpeg']) {
      await editor.getByLabel('导出格式', { exact: true }).selectOption(format); await editor.getByLabel('导出倍率', { exact: true }).selectOption('2');
      const files = unzipSync((await download(format, `mixed-${format}`)).bytes); assert.equal(Object.keys(files).length, expected.scene.pageOrder.length);
      const decoder = await page.context().browser()!.newContext();
      try { const blank = await decoder.newPage(); for (const [index, bytes] of Object.values(files).entries()) {
        const dimensions = await blank.evaluate(async ({ bytes, type }) => { const image = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type })); const size = [image.width, image.height]; image.close(); return size; }, { bytes: Array.from(bytes), type: `image/${format}` });
        const size = effectivePageSize(expected.scene, expected.scene.pageOrder[index]); assert.deepEqual(dimensions, [size.width * 2, size.height * 2]);
      } } finally { await decoder.close(); }
    }
    const svgFiles = unzipSync((await download('svg', 'mixed-svg')).bytes); assert.equal(Object.keys(svgFiles).length, expected.scene.pageOrder.length);
    Object.values(svgFiles).forEach((bytes, index) => { const size = effectivePageSize(expected.scene, expected.scene.pageOrder[index]), text = new TextDecoder().decode(bytes); assert(text.includes(`viewBox="0 0 ${size.width} ${size.height}"`)); });
    const pdf = await download('pdf', 'mixed-pdf'), inspection = await inspectPdf(pdf.path);
    assert.deepEqual(inspection.pages.map(item => item.boxesPt.MediaBox), expected.scene.pageOrder.map(id => { const size = effectivePageSize(expected.scene, id); return [0, 0, size.width * .75, size.height * .75]; }));
    const rendered = await renderPdf(pdf.path);
    assert.deepEqual(rendered.map(item => [Buffer.from(item.bytes).readUInt32BE(16), Buffer.from(item.bytes).readUInt32BE(20)]), expected.scene.pageOrder.map(id => { const size = effectivePageSize(expected.scene, id); return [size.width, size.height]; }));
    const intermediate = clonePoster(expected); intermediate.scene.pages[intermediate.scene.pageOrder[0]].background = '#123456';
    await importDesign(intermediate); await importDesign(expected); assert.deepEqual(await native('mixed-reimported'), expected);
    evidence.push({ name: 'mixed-exports', formats: ['png-2x-zip', 'jpeg-2x-zip', 'svg-zip', 'pdf', 'poster'] });
  });
  for (const [width, height] of [[1200, 1200], [1600, 900]]) await check(`M3 real photography adaptive ${width}x${height} preserves glyph shape, photo crop, minimum font size and fixed anchors`, async () => {
    await create(`photography-${width}x${height}`); const source = await photography(); await importDesign(source); const pageId = source.scene.pageOrder[0];
    const titleId = pageElementIds(source.scene, pageId).find(id => source.scene.elements[id].type === 'text' && source.scene.elements[id].slot?.key === 'title'); assert(titleId);
    const dialog = await openResize(pageId, width, height, 'adaptive');
    await dialog.getByText('元素锚点与固定边距', { exact: true }).click(); await dialog.getByLabel('调整布局的元素').selectOption(titleId);
    await dialog.getByLabel('x 轴锚点').selectOption('start'); await dialog.getByLabel('x start', { exact: true }).fill('76');
    await dialog.getByLabel('y 轴锚点').selectOption('start'); await dialog.getByLabel('y start', { exact: true }).fill('124');
    await preview(dialog); const findings = await dialog.locator('.resize-findings').allTextContents();
    await dialog.locator('.resize-comparison').first().scrollIntoViewIfNeeded();
    await dialog.screenshot({ path: join(directory, `photography-${width}x${height}-preview.png`) }); await apply(dialog);
    const result = await native(`photography-${width}x${height}`); assertAdaptive(source.scene, result.scene, pageId);
    assert.deepEqual(effectivePageSize(result.scene, pageId), { width, height });
    assert(Math.abs(worldTransform(result.scene, titleId)[4] - 76) <= 1); assert(Math.abs(worldTransform(result.scene, titleId)[5] - 124) <= 1);
    assert.deepEqual(result.assets.photo, source.assets.photo); await undoRedo(source, result);
    // Export preflight remains authoritative; successful template cases must be exportable.
    await download('png', `photography-${width}x${height}`); await download('svg', `photography-${width}x${height}`);
    await save(); await freshReopen(result);
    evidence.push({ name: `photography-${width}x${height}`, glyphTolerance: 1e-8, cropTolerance: 1e-6, anchorTolerancePixels: 1, titleMinimum: 48, bodyMinimum: 16, findings, photoSha256: hash(result.assets.photo) });
  });
  await check('M3 locked content stays exact and unresolved overflow remains locatable after adaptive preview', async () => {
    await create('locked'); const source = await photography(), pageId = source.scene.pageOrder[0];
    const footer = pageElementIds(source.scene, pageId).find(id => source.scene.elements[id].slot?.key === 'footer'); assert(footer);
    source.scene.elements[footer].locked = true; await importDesign(source);
    let dialog = await openResize(pageId, 1600, 900, 'adaptive'); await preview(dialog);
    const finding = dialog.locator('.resize-findings button').filter({ hasText: source.scene.elements[footer].name }).first(); await finding.click();
    await dialog.waitFor({ state: 'hidden' }); assert.equal(await editor.getByTestId(`page-${pageId}`).getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await native('located-without-apply'), source);
    dialog = await openResize(pageId, 1600, 900, 'adaptive'); await preview(dialog); await apply(dialog);
    const result = await native('locked-result'); assert.deepEqual(result.scene.elements[footer], source.scene.elements[footer]); await undoRedo(source, result);
    evidence.push({ name: 'locked-unresolved', elementId: footer, exactPreservation: true, locatable: true });
  });
  await writeFile(join(directory, 'evidence.json'), JSON.stringify({ checks: evidence }, null, 2) + '\n');
}
