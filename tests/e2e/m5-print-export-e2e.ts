import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { unzipSync } from 'fflate';
import type { Download } from 'playwright';
import {
  applyOperations, BUILTIN_FONTS_V4, elementBase, exportNativePoster, importNativePoster, initialPosterScene, migratePosterElementToV4, toDraftScene,
  type LocalAssetBytes, type PosterDraftScene, type PosterDraftSceneV4,
} from '@unidocs/doctype-poster';
import { inspectPdf, renderPdf } from '../pdf/runtime.ts';
import type { EditableComponentsE2eContext } from './editable-components-e2e.ts';
import { confirmSinglePdfDownload, finishSinglePdfDownload } from './pdf-ui.ts';

const PAGE = 'page-1', PHOTO = 'm5-low-dpi-photo', PT_PER_MM = 72 / 25.4;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type Point = { label: string; x: number; y: number };
type DraftState = { scene: PosterDraftScene; savedScene: PosterDraftScene; undo: PosterDraftScene[]; redo: PosterDraftScene[]; dirty: boolean };
type DraftObservation = { baseVersionIdx: number; state: DraftState; resources: { name: string; byteLength: number; sha256: string }[] };
const near = (actual: number, expected: number, label: string, tolerance = 1e-4) => assert(Math.abs(actual - expected) <= tolerance, `${label}: expected ${expected}, got ${actual}`);
function color(actual: number[], expected: number[], label: string, tolerance = 0) {
  assert.equal(actual.length, 4, `${label}: RGBA sample`);
  actual.forEach((value, index) => near(value, expected[index], `${label} channel ${index}`, tolerance));
}
function scene(name: string): PosterDraftSceneV4 {
  const value = applyOperations(initialPosterScene(4), [{ type: 'resizePages', pageIds: [PAGE], width: 320, height: 240, fit: 'none' }]);
  value.pages[PAGE].name = name; value.pages[PAGE].background = '#fff2d6'; return value;
}
export function vectorFixture(): PosterDraftSceneV4 {
  const value = scene('M5 vector and outlined text fixture');
  // V4 starts with no fonts; the migrated text still needs its font declaration.
  value.fonts['noto-bold'] = { ...BUILTIN_FONTS_V4['noto-bold'] };
  value.elements['m5-red'] = { ...elementBase('Red vector rectangle', 100, 60, 20, 30), type: 'shape', kind: 'rect', blendMode: 'normal', fill: '#e04030', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
  value.elements['m5-blue'] = { ...elementBase('Blue vector ellipse', 100, 80, 180, 30), type: 'shape', kind: 'ellipse', blendMode: 'normal', fill: '#2040d0', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
  value.elements['m5-title'] = migratePosterElementToV4({ ...elementBase('Outlined PDF text', 220, 60, 20, 140), type: 'text', text: 'PDF vector', fontId: 'noto-bold', fontSize: 28,
    fill: '#222222', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' });
  value.pages[PAGE].childIds = Object.keys(value.elements); return value;
}
function shadowFixture(): PosterDraftSceneV4 {
  const value = scene('M5 required 300 DPI shadow fixture'); value.pages[PAGE].background = '#ffffff';
  value.elements['m5-shadow'] = { ...elementBase('Required raster shadow', 40, 40, 80, 80), type: 'shape', kind: 'rect', blendMode: 'normal', fill: '#e04030',
    stroke: 'transparent', strokeWidth: 0, cornerRadius: 0, shadow: { color: '#000000', blur: 0, offsetX: 12, offsetY: 8 } };
  value.pages[PAGE].childIds = ['m5-shadow']; return value;
}

/** Real Host acceptance. Native files below are explicitly named test inputs;
 * export, storage, confirmation and cancellation always use the running UI.
 * The final shadow case deliberately remains a required success assertion: a
 * fail-closed P2 gate is a reported missing capability, never a skipped pass.
 */
export async function runM5PrintExportE2e(context: EditableComponentsE2eContext): Promise<void> {
  const { page, editor, save, snapshot, download, reload, check } = context;
  const directory = join(context.output, 'm5-print-export'); await mkdir(directory, { recursive: true });
  const root = editor.getByTestId('poster-editor'), settings = editor.getByRole('dialog', { name: '导出设置', exact: true });
  const preflight = editor.getByRole('dialog', { name: 'PDF 导出预检', exact: true });
  const undo = editor.getByRole('button', { name: '撤销', exact: true }), redo = editor.getByRole('button', { name: '重做', exact: true });
  assert.equal(await root.getAttribute('data-dirty'), 'false', 'M5 acceptance must begin from a saved Host document');
  const original = await snapshot(), backup = await download('poster', 'm5-print-baseline');
  assert.equal(original.schemaVersion, 4, 'M5 vector acceptance requires the current v4 document');
  const documentId = decodeURIComponent(new URL(page.url()).hash.match(/^#\/d\/([^/]+)/)?.[1] ?? ''); assert(documentId);
  const evidence: Record<string, unknown>[] = [], observedDownloads: Download[] = [];
  const observeDownload = (item: Download) => { observedDownloads.push(item); };
  page.on('download', observeDownload);
  let activeCheck = 'setup', serial = 0;
  async function report(status: 'running' | 'passed' | 'failed', error?: unknown) {
    await writeFile(join(directory, 'evidence.json'), JSON.stringify({ status, checks: evidence,
      ...(status === 'failed' ? { failedCheck: activeCheck, error: error instanceof Error ? error.message : String(error) } : {}) }, null, 2) + '\n');
  }
  async function verify(name: string, work: () => Promise<Record<string, unknown>>) {
    activeCheck = name;
    await check(name, async () => { const result = await work(); evidence.push({ name, ...result }); await report('running'); });
  }
  async function drawn() {
    await editor.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 });
    assert.equal(await editor.locator('.canvas-error').count(), 0, 'M5 fixtures must render in the actual editor');
  }
  async function importFixture(value: PosterDraftSceneV4, bytes: LocalAssetBytes, name: string) {
    const path = join(directory, `${name}.poster`); await writeFile(path, await exportNativePoster(value, bytes));
    await editor.getByTestId('native-upload').setInputFiles(path);
    await editor.getByTestId(`page-${PAGE}`).filter({ hasText: value.pages[PAGE].name }).waitFor({ timeout: 90_000 });
    await drawn(); await save(); await reload(); await drawn();
    assert.deepEqual(toDraftScene(await snapshot()), value, 'The fixture must reach the real formal Host snapshot');
    assert.equal(await root.getAttribute('data-dirty'), 'false');
  }
  async function openSettings() {
    await editor.getByLabel('导出格式', { exact: true }).selectOption('pdf');
    await editor.getByRole('button', { name: '导出设置', exact: true }).click(); await settings.waitFor();
    await settings.getByLabel('导出页面', { exact: true }).selectOption('all');
  }
  async function screenSettings() {
    await openSettings(); await settings.getByLabel('PDF 输出预设', { exact: true }).selectOption('screen');
    await settings.getByRole('button', { name: '完成设置', exact: true }).click();
  }
  async function printSettings(widthMm?: number) {
    await openSettings(); await settings.getByLabel('PDF 输出预设', { exact: true }).selectOption('print-ready');
    assert.equal(await settings.getByLabel('PDF 栅格效果 DPI', { exact: true }).inputValue(), '300');
    assert.equal(await settings.getByLabel('PDF 出血', { exact: true }).inputValue(), '3');
    assert(await settings.getByLabel('PDF 裁切标记', { exact: true }).isChecked());
    if (widthMm !== undefined) {
      await settings.getByLabel('PDF 页面物理尺寸', { exact: true }).selectOption('width-mm');
      await settings.getByLabel('PDF 成品宽度', { exact: true }).fill(String(widthMm));
      await settings.getByLabel('PDF 成品宽度', { exact: true }).blur();
    }
    await settings.getByRole('button', { name: '完成设置', exact: true }).click();
  }
  async function openPreflight(name: string) {
    await editor.getByLabel('导出格式', { exact: true }).selectOption('pdf');
    const beforeDownloads = observedDownloads.length;
    await editor.getByTestId('export').click(); await preflight.waitFor();
    const confirm = preflight.getByRole('button', { name: /^确认并下载全部 \d+ 个 PDF$/ });
    await confirm.or(preflight.getByRole('alert')).first().waitFor({ timeout: 90_000 });
    await preflight.screenshot({ path: join(directory, `${name}-preflight.png`) });
    assert.equal(await preflight.getByRole('alert').count(), 0, `Required PDF capability did not prepare: ${await preflight.textContent()}`);
    assert.equal(await confirm.textContent(), '确认并下载全部 1 个 PDF', 'M5 print fixtures require one actual PDF');
    // Let queued browser events run after ready, while confirmation is withheld.
    await pause(350);
    assert.equal(observedDownloads.length, beforeDownloads, 'Preflight must not start a browser download before confirmation');
    return { beforeDownloads, text: await preflight.textContent() ?? '' };
  }
  async function confirmPdf(name: string, beforeDownloads: number) {
    const pending = page.waitForEvent('download', { timeout: 90_000 });
    await confirmSinglePdfDownload(editor);
    const item = await pending, path = join(directory, `${++serial}-${name}.pdf`);
    assert(item.suggestedFilename().endsWith('.pdf')); await item.saveAs(path); assert.equal(await item.failure(), null);
    await finishSinglePdfDownload(editor);
    assert.equal(observedDownloads.length, beforeDownloads + 1, 'Confirmation must produce exactly one download for this fixture');
    const inspection = await inspectPdf(path); assert.equal(inspection.pages.length, 1);
    return { path, inspection, bytes: await readFile(path) };
  }
  async function pixels(bytes: Uint8Array, points: Point[], darkRegions: Point[] = [], reference?: Uint8Array) {
    return page.evaluate(async input => {
      const decode = async (data: number[]) => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(data)], { type: 'image/png' }));
        try {
          const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
          const context = canvas.getContext('2d')!; context.drawImage(bitmap, 0, 0);
          return { width: canvas.width, height: canvas.height, rgba: context.getImageData(0, 0, canvas.width, canvas.height).data };
        } finally { bitmap.close(); }
      };
      const image = await decode(input.bytes), { width, height, rgba } = image;
      const at = (x: number, y: number) => {
        x = Math.floor(x); y = Math.floor(y);
        if (x < 0 || y < 0 || x >= width || y >= height) throw new RangeError('M5 PDF sample falls outside the rendered page');
        return [...rgba.slice((y * width + x) * 4, (y * width + x) * 4 + 4)];
      };
      let meanRgbDelta: number | undefined;
      if (input.reference) {
        const expected = await decode(input.reference);
        if (expected.width !== width || expected.height !== height) throw new Error('M5 PDF and source PNG dimensions differ');
        let delta = 0;
        for (let index = 0; index < rgba.length; index += 4) for (let channel = 0; channel < 3; channel++) delta += Math.abs(rgba[index + channel] - expected.rgba[index + channel]);
        meanRgbDelta = delta / (width * height * 3);
      }
      return { width, height, meanRgbDelta, samples: input.points.map(point => ({ ...point, rgba: at(point.x, point.y) })),
        marks: input.darkRegions.map(point => {
          let darkPixels = 0;
          for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) if (at(point.x + x, point.y + y).slice(0, 3).every(value => value < 200)) darkPixels++;
          return { ...point, darkPixels };
        }) };
    }, { bytes: Array.from(bytes), points, darkRegions, reference: reference ? Array.from(reference) : undefined });
  }
  async function draftOnce(): Promise<DraftObservation | null> {
    const baseVersionIdx = Number(await root.getAttribute('data-version'));
    const raw = await page.evaluate(async input => {
      if (!(await indexedDB.databases()).some(database => database.name === 'unidocs-view-drafts')) throw new Error('The actual Host draft database is missing');
      const db = await new Promise<IDBDatabase>((done, fail) => { const request = indexedDB.open('unidocs-view-drafts'); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
      try {
        const rows = await new Promise<{ scope: string; baseVersionIdx: number; bytes: ArrayBuffer }[]>((done, fail) => {
          const request = db.transaction('drafts', 'readonly').objectStore('drafts').getAll(); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error);
        });
        const matches = rows.filter(row => JSON.parse(row.scope)[2] === input.documentId && row.baseVersionIdx === input.baseVersionIdx);
        if (matches.length > 1) throw new Error('Multiple Host drafts match the current document/version');
        return matches[0] ? Array.from(new Uint8Array(matches[0].bytes)) : null;
      } finally { db.close(); }
    }, { documentId, baseVersionIdx });
    if (!raw) return null;
    const files = unzipSync(Uint8Array.from(raw)); assert(files['draft.json'], 'Host draft must contain its actual state');
    const state = JSON.parse(new TextDecoder().decode(files['draft.json'])) as DraftState;
    assert(Array.isArray(state.undo) && Array.isArray(state.redo));
    const resources = Object.entries(files).filter(([name]) => name !== 'draft.json').map(([name, bytes]) => ({ name, byteLength: bytes.length, sha256: hash(bytes) })).sort((a, b) => a.name.localeCompare(b.name));
    return { baseVersionIdx, state, resources };
  }
  async function settledDraft(expected: (value: DraftObservation) => boolean): Promise<DraftObservation> {
    const deadline = Date.now() + 90_000; let previous: DraftObservation | null = null, stable = 0;
    while (Date.now() < deadline) {
      const value = await draftOnce(), status = await root.getAttribute('data-status');
      const saved = value && (value.state.dirty ? status === '本地草稿已保存' : status === `已保存为 v${value.baseVersionIdx}`);
      if (value && saved && expected(value)) {
        stable = previous && isDeepStrictEqual(previous, value) ? stable + 1 : 0;
        if (stable >= 2) return value;
        previous = value;
      } else { previous = null; stable = 0; }
      await pause(150);
    }
    throw new Error('The actual Host draft did not settle to the expected scene/history');
  }

  await report('running');
  try {
    await verify('M5 default Host PDF retains vector objects and outlined text with independent whole-page rendering', async () => {
      const input = vectorFixture(); await importFixture(input, {}, 'vector-source');
      const source = await download('png', 'm5-default-source'); await writeFile(join(directory, 'default-source.png'), source.bytes);
      await openSettings();
      assert.equal(await settings.getByLabel('PDF 输出预设', { exact: true }).inputValue(), 'screen');
      assert.equal(await settings.getByLabel('PDF 栅格效果 DPI', { exact: true }).inputValue(), '96');
      assert.equal(await settings.getByLabel('PDF 出血', { exact: true }).inputValue(), '0');
      assert(!(await settings.getByLabel('PDF 裁切标记', { exact: true }).isChecked()));
      await settings.getByRole('button', { name: '完成设置', exact: true }).click();
      const ready = await openPreflight('default'); assert.match(ready.text, /96 DPI/); assert.match(ready.text, /局部栅格覆盖 0\.0%/);
      const file = await confirmPdf('default', ready.beforeDownloads), inspected = file.inspection;
      assert.equal(inspected.counts.imageResources, 0, 'Pure supported vectors and v4 text must not become a whole-page image');
      assert.equal(inspected.counts.fontResources, 0, 'v4 text is exported as outlines'); assert(inspected.counts.pathPaints >= 3);
      assert.deepEqual(inspected.pages[0].boxesPt.MediaBox, [0, 0, 240, 180]);
      const [rendered] = await renderPdf(file.path, { dpi: 96 });
      const sample = await pixels(rendered.bytes, [{ label: 'background', x: 5, y: 5 }, { label: 'red rectangle', x: 50, y: 60 }, { label: 'blue ellipse', x: 230, y: 70 }], [], source.bytes);
      assert.deepEqual([sample.width, sample.height], [320, 240]);
      color(sample.samples[0].rgba, [255, 242, 214, 255], 'default background'); color(sample.samples[1].rgba, [224, 64, 48, 255], 'default vector rectangle'); color(sample.samples[2].rgba, [32, 64, 208, 255], 'default vector ellipse');
      assert(sample.meanRgbDelta !== undefined && sample.meanRgbDelta < 1, 'The whole PDF page, including its text, must match the actual Host PNG');
      return { file: basename(file.path), sha256: hash(file.bytes), counts: inspected.counts, rendering: sample, confirmationWithheldDownloads: 0 };
    });

    await verify('M5 print-ready settings produce 210 mm physical width, 3 mm bleed and visible crop marks', async () => {
      await printSettings(210);
      const ready = await openPreflight('print-210mm'); assert.match(ready.text, /300 DPI/); assert.match(ready.text, /出血 3 mm/); assert.match(ready.text, /包含裁切标记/); assert.match(ready.text, /成品尺寸 210\.00 × 157\.50 mm/);
      const file = await confirmPdf('print-210mm', ready.beforeDownloads), boxes = file.inspection.pages[0].boxesPt;
      const expectedMm = { MediaBox: [0, 0, 230, 177.5], CropBox: [0, 0, 230, 177.5], TrimBox: [10, 10, 220, 167.5], BleedBox: [7, 7, 223, 170.5] };
      for (const key of ['MediaBox', 'CropBox', 'TrimBox', 'BleedBox'] as const) boxes[key].forEach((value, index) => near(value, expectedMm[key][index] * PT_PER_MM, `${key}[${index}]`));
      const dpi = 300, mm = (value: number) => value * dpi / 25.4;
      const cropMarks = [[10, 2.5], [220, 2.5], [10, 175], [220, 175], [2.5, 10], [227.5, 10], [2.5, 167.5], [227.5, 167.5]].map(([x, y], index) => ({ label: `crop mark ${index + 1}`, x: mm(x), y: mm(y) }));
      const [rendered] = await renderPdf(file.path, { dpi });
      const sample = await pixels(rendered.bytes, [{ label: 'outer white margin', x: mm(2), y: mm(50) }, { label: 'left bleed background', x: mm(8), y: mm(50) },
        { label: 'red rectangle at physical scale', x: mm(10 + 50 * 210 / 320), y: mm(10 + 60 * 210 / 320) }], cropMarks);
      assert.deepEqual([sample.width, sample.height], [Math.ceil(mm(230)), Math.ceil(mm(177.5))]);
      color(sample.samples[0].rgba, [255, 255, 255, 255], 'outer mark margin'); color(sample.samples[1].rgba, [255, 242, 214, 255], 'background extends through bleed'); color(sample.samples[2].rgba, [224, 64, 48, 255], 'physical content position');
      sample.marks.forEach(mark => assert(mark.darkPixels > 0, `${mark.label} must be painted at the independently calculated position`));
      return { file: basename(file.path), sha256: hash(file.bytes), boxesPt: boxes, rendering: sample,
        note: 'This vector fixture verifies print geometry and UI settings; actual 300 DPI raster effects are required separately below.' };
    });

    await verify('M5 low-resolution source warns before confirmation and remains a real source image in the PDF', async () => {
      const png = Uint8Array.from(await page.evaluate(async () => {
        const canvas = document.createElement('canvas'); canvas.width = 16; canvas.height = 16; const context = canvas.getContext('2d')!;
        for (const [x, y, color] of [[0, 0, '#e04030'], [8, 0, '#20a060'], [0, 8, '#2040d0'], [8, 8, '#f0c020']] as const) { context.fillStyle = color; context.fillRect(x, y, 8, 8); }
        const blob = await new Promise<Blob>((done, fail) => canvas.toBlob(value => value ? done(value) : fail(new Error('Low-DPI fixture PNG encoding failed')), 'image/png'));
        return Array.from(new Uint8Array(await blob.arrayBuffer()));
      }));
      const input = scene('M5 synthetic 16px low-DPI input'); input.pages[PAGE].background = '#ffffff';
      input.assets.photo = { width: 16, height: 16, mediaType: 'image/png', byteLength: png.length };
      input.elements[PHOTO] = { ...elementBase('Explicit synthetic 16px source', 128, 128, 80, 60), type: 'image', blendMode: 'normal', assetId: 'photo', fit: 'contain', mask: 'rect', crop: { x: 0, y: 0, width: 1, height: 1 } };
      input.pages[PAGE].childIds = [PHOTO]; await importFixture(input, { photo: png }, 'low-dpi-source'); await screenSettings();
      const ready = await openPreflight('low-dpi'); assert.match(ready.text, /图片最低有效分辨率 12\.0 DPI/);
      assert.match(ready.text, /m5-low-dpi-photo：原图有效分辨率约 12 DPI，低于目标 96 DPI/);
      const file = await confirmPdf('low-dpi', ready.beforeDownloads), placements = file.inspection.pages[0].imagePlacements;
      assert.equal(placements.length, 1); near(placements[0].minimumDpi, 12, 'Independent source DPI');
      assert(file.inspection.images.some(image => image.width === 16 && image.height === 16 && image.fullyDecoded));
      const [rendered] = await renderPdf(file.path, { dpi: 96 });
      const sample = await pixels(rendered.bytes, [{ label: 'low-DPI red source', x: 112, y: 92 }, { label: 'low-DPI blue source', x: 112, y: 156 }]);
      color(sample.samples[0].rgba, [224, 64, 48, 255], 'low-DPI red image', 5); color(sample.samples[1].rgba, [32, 64, 208, 255], 'low-DPI blue image', 5);
      return { file: basename(file.path), sha256: hash(file.bytes), sourceSha256: hash(png), sourcePixels: [16, 16], independentMinimumDpi: placements[0].minimumDpi, rendering: sample };
    });

    await verify('M5 cancelling ready preflight preserves settled Host draft, formal snapshot and both history branches', async () => {
      await editor.getByTestId(`page-${PAGE}`).click();
      const background = editor.getByLabel('背景颜色', { exact: true });
      await background.fill('#f5e1c8'); await background.blur();
      await settledDraft(value => value.state.dirty && value.state.scene.pages[PAGE].background === '#f5e1c8');
      await background.fill('#dce9ff'); await background.blur();
      const secondEdit = await settledDraft(value => value.state.dirty && value.state.scene.pages[PAGE].background === '#dce9ff');
      await undo.click();
      const before = await settledDraft(value => value.state.dirty && value.state.scene.pages[PAGE].background === '#f5e1c8' && value.state.redo.length > 0);
      assert(before.state.undo.length > 0 && before.state.redo.length > 0, 'Cancellation fixture must exercise both retained history branches');
      const formalBefore = await snapshot(), buttonsBefore = { undo: await undo.isEnabled(), redo: await redo.isEnabled() };
      const ready = await openPreflight('cancel-draft'); assert.match(ready.text, /当前草稿/);
      await preflight.getByRole('button', { name: '取消导出', exact: true }).click();
      await preflight.getByRole('status').filter({ hasText: 'PDF 导出已取消' }).waitFor();
      assert.match(await preflight.textContent() ?? '', /已完成 0\/1 个文件/);
      await preflight.getByRole('button', { name: '关闭', exact: true }).click(); await pause(350);
      assert.equal(observedDownloads.length, ready.beforeDownloads, 'Cancelled preflight must not download any file');
      const after = await settledDraft(value => value.state.scene.pages[PAGE].background === '#f5e1c8');
      assert.deepEqual(after, before, 'Compare settled draft content/history/resources, excluding Host/ZIP timestamps');
      assert.deepEqual(await snapshot(), formalBefore, 'Cancellation must not commit or change the formal snapshot');
      assert.equal(Number(await root.getAttribute('data-version')), before.baseVersionIdx);
      assert.deepEqual({ undo: await undo.isEnabled(), redo: await redo.isEnabled() }, buttonsBefore);
      const native = await importNativePoster((await download('poster', 'm5-cancel-draft')).bytes);
      assert.deepEqual(native.scene, before.state.scene, 'The live editor draft must still match the persisted draft');
      await redo.click();
      const redone = await settledDraft(value => isDeepStrictEqual(value.state.scene, secondEdit.state.scene));
      assert.deepEqual(redone.state, secondEdit.state, 'Redo must restore the exact second edit and its history');
      await undo.click(); assert.deepEqual(await settledDraft(value => isDeepStrictEqual(value.state.scene, before.state.scene)), before, 'Undo must restore the exact pre-cancellation draft and branches');
      return { samplePoints: ['after two edits and one Undo, after draft status and content settled', 'after cancellation, before any subsequent model edit', 'after real Redo and Undo'],
        baseVersionIdx: before.baseVersionIdx, undoDepth: before.state.undo.length, redoDepth: before.state.redo.length, retainedResources: before.resources, downloadsDuringPreflightAndCancel: 0 };
    });

    await verify('M5 required 300 DPI shadow export paints the effect at measured raster density', async () => {
      await importFixture(shadowFixture(), {}, 'required-shadow-source'); await printSettings();
      const ready = await openPreflight('required-shadow-300dpi');
      assert.match(ready.text, /300 DPI/); assert(!/局部栅格覆盖 0\.0%/.test(ready.text), 'The shadow must require an actual raster effect');
      const file = await confirmPdf('required-shadow-300dpi', ready.beforeDownloads), placements = file.inspection.pages[0].imagePlacements;
      assert(placements.length > 0, '300 DPI verification requires real painted raster resources');
      placements.forEach((item, index) => near(item.minimumDpi, 300, `Raster effect ${index} independently measured DPI`, .05));
      const [rendered] = await renderPdf(file.path, { dpi: 300 }), at = (logical: number) => 10 * 300 / 25.4 + logical * 300 / 96;
      const sample = await pixels(rendered.bytes, [{ label: 'shadow source', x: at(90), y: at(90) }, { label: 'shadow beyond source frame', x: at(126), y: at(124) }, { label: 'beyond shadow', x: at(138), y: at(138) }]);
      color(sample.samples[0].rgba, [224, 64, 48, 255], '300 DPI source'); color(sample.samples[1].rgba, [0, 0, 0, 255], '300 DPI external shadow'); color(sample.samples[2].rgba, [255, 255, 255, 255], '300 DPI outside effect');
      return { file: basename(file.path), sha256: hash(file.bytes), minimumDpi: placements.map(item => item.minimumDpi), rendering: sample };
    });

    await verify('M5 print acceptance restores the incoming saved design', async () => {
      await editor.getByTestId('native-upload').setInputFiles(backup.path);
      await editor.locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(original.elements).length}"]`).waitFor();
      await drawn(); await save(); assert.deepEqual(await snapshot(), original);
      return { restoredSavedSnapshot: true };
    });
    await report('passed');
  } catch (error) { await report('failed', error); throw error; }
  finally { page.off('download', observeDownload); }
}
