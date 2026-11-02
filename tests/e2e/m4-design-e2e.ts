import { disableLocalFonts } from './browser-profiles.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { unzipSync } from 'fflate';
import { collectSBlobRefs, isSBlob } from '@unidocs/svalue-codec';
import {
  applyOperations, BUILTIN_FONTS_V4, clonePoster, effectivePageSize, elementBase, exportNativePoster,
  importNativePoster, initialPosterScene, migratePosterElementToV4, pageElementIds, worldTransform,
  type BlendMode, type FontSourcesValidator, type PosterDraftSceneV4, type PosterSnapshotV4, type TextElementV4, type Transform,
} from '@unidocs/doctype-poster';
import { createTextEngine } from '@unidocs/doctype-poster/text-layout';
import { inspectSfnt } from '../../packages/doctype-poster/src/text-layout/font-inspection.ts';
import { BUILTIN_FONT_ASSETS } from '../../packages/view-poster/src/font-assets.ts';
import type { EditableComponentsE2eContext } from './editable-components-e2e.ts';
import { finishRichText, openRichText } from './text-ui.ts';
import { M4_DESIGN_RESOURCES, VerificationLifecycle, observeOwnedContext, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';

const ROOT = resolve(import.meta.dirname, '../..'), MODES: BlendMode[] = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten'];
const TITLE = 'm4-title', ARC = 'm4-arc', COPY = 'm4-style-target', ELLIPSE = 'm4-gradient';
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const normalized = <T>(value: T): T => JSON.parse(JSON.stringify(value));
type Native = Awaited<ReturnType<typeof importNativePoster>>;
const textAt = (scene: PosterSnapshotV4 | PosterDraftSceneV4, id: string): TextElementV4 => { const element = scene.elements[id]; assert(element?.type === 'text'); return element; };
const near = (actual: number, expected: number, label: string, tolerance = 1e-5) => assert(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${label}: ${actual} != ${expected}`);
function tree(scene: PosterSnapshotV4, id: string): string[] { const element = scene.elements[id]; return [id, ...(element.type === 'group' ? element.childIds.flatMap(child => tree(scene, child)) : [])]; }
function sameMatrix(actual: Transform, expected: Transform) { actual.forEach((value, index) => near(value, expected[index], `matrix ${index}`)); }
function multiplied(a: Transform, b: Transform): Transform { return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]]; }
function text(name: string, value: string, x: number, y: number, width: number, height: number, fontId = 'dm-regular'): TextElementV4 {
  const element = migratePosterElementToV4({ ...elementBase(name, width, height, x, y), type: 'text', text: value, fontId, fontSize: 32, fill: '#243347', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' });
  assert(element.type === 'text'); return element;
}
function seed(): PosterDraftSceneV4 {
  const scene = applyOperations(initialPosterScene(4), [{ type: 'resizePages', pageIds: ['page-1'], width: 1000, height: 850, fit: 'none' }]);
  scene.fonts = { ...BUILTIN_FONTS_V4 }; scene.pages['page-1'].name = 'M4 design acceptance'; scene.pages['page-1'].background = '#ffffff';
  scene.elements[TITLE] = text('Font source', 'Upload font source', 40, 40, 900, 90); scene.pages['page-1'].childIds = [TITLE]; return scene;
}

/** A negative fixture derived from a real licensed font. Change only fsType and
 * the required checksums, so admission must reject permissions, not corruption. */
function restrictedEmbedding(original: Buffer): Buffer {
  const bytes = Buffer.from(original), tableCount = bytes.readUInt16BE(4);
  let os2 = -1, head = -1;
  for (let index = 0; index < tableCount; index++) { const at = 12 + index * 16, tag = bytes.toString('ascii', at, at + 4); if (tag === 'OS/2') os2 = at; if (tag === 'head') head = bytes.readUInt32BE(at + 8); }
  assert(os2 >= 0 && head >= 0);
  const checksum = (data: Uint8Array) => { let sum = 0; for (let at = 0; at < data.length; at += 4) sum = (sum + (((data[at] ?? 0) << 24) | ((data[at + 1] ?? 0) << 16) | ((data[at + 2] ?? 0) << 8) | (data[at + 3] ?? 0))) >>> 0; return sum; };
  const offset = bytes.readUInt32BE(os2 + 8), length = bytes.readUInt32BE(os2 + 12);
  bytes.writeUInt16BE(2, offset + 8); bytes.writeUInt32BE(checksum(bytes.subarray(offset, offset + length)), os2 + 4);
  bytes.writeUInt32BE(0, head + 8); bytes.writeUInt32BE((0xb1b0afba - checksum(bytes)) >>> 0, head + 8);
  assert.throws(() => inspectSfnt(bytes), /嵌入权限不允许编辑/); return bytes;
}

async function textRuntime() {
  const directory = join(ROOT, 'packages/doctype-poster/assets/text-runtime');
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')) as { identity: string; modules: { id: string; file: string; byteLength: number; sha256: string }[] };
  const modules = Object.fromEntries(await Promise.all(manifest.modules.map(async record => { const bytes = await readFile(join(directory, record.file)); assert.equal(bytes.length, record.byteLength); assert.equal(digest(bytes), record.sha256); return [record.id, await WebAssembly.compile(bytes)]; })));
  return createTextEngine({ hb: modules.harfbuzz, codec: modules.codec, callbacks: modules, identity: manifest.identity });
}

/** Runs in the isolated comparison page; all design-specific gates remain at the call site. */
export async function inspectM4ExportPixels({ png, svg, width, height, textIds, expectedOutlines }: {
  png: string; svg: string; width: number; height: number; textIds: string[]; expectedOutlines: Record<string, string[]>;
}) {
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(Uint8Array.from(atob(svg), char => char.charCodeAt(0))), 'image/svg+xml'), values: Uint8ClampedArray[] = [];
  for (const [base64, type] of [[png, 'image/png'], [svg, 'image/svg+xml']]) {
    // Inline bytes retain offline isolation without WebKit intercepting a blob: load.
    const image = new Image(); image.src = `data:${type};base64,${base64}`; await image.decode();
    if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error('Export dimensions changed');
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d')!; ctx.drawImage(image, 0, 0); values.push(ctx.getImageData(0, 0, width, height).data);
  }
  let total = 0, textTotal = 0, textCount = 0; for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let channel = 0; channel < 4; channel++) { const at = (y * width + x) * 4 + channel, delta = Math.abs(values[0][at] - values[1][at]); total += delta; if (y < 430) { textTotal += delta; textCount++; } }
  return { parseErrors: doc.querySelectorAll('parsererror').length, textNodes: doc.querySelectorAll('text').length, imageNodes: doc.querySelectorAll('image').length, fontFaces: /@font-face/.test([...doc.querySelectorAll('style')].map(node => node.textContent).join('')), deviceFonts: document.fonts.size,
    outlines: textIds.map(id => { const paths = [...(doc.getElementById(id)?.querySelectorAll('path') ?? [])].map(path => path.getAttribute('d')); return paths.length > 0 && JSON.stringify(paths) === JSON.stringify(expectedOutlines[id]); }),
    linear: doc.querySelectorAll('linearGradient').length, radial: doc.querySelectorAll('radialGradient').length, meanDelta: total / values[0].length, textMeanDelta: textTotal / textCount,
    blends: values.map(data => Array.from({ length: 6 }, (_, index) => [...data.slice((740 * width + 95 + index * 160) * 4, (740 * width + 95 + index * 160) * 4 + 4)])) };
}

/** Real Host feature chain. Seed files are actual native input; all feature edits,
 * uploads, clipboard events, saves, downloads and reopen checks use the live UI. */
export async function runM4DesignE2e(context: EditableComponentsE2eContext): Promise<void> {
  const { page, editor, save, snapshot, download, selectLayer, reload, check } = context;
  const directory = join(context.output, 'm4-design'); await mkdir(directory, { recursive: true });
  const original = await snapshot(), backup = await download('poster', 'm4-design-baseline'); assert.equal(original.schemaVersion, 4);
  const fontPath = join(ROOT, 'packages/view-poster/assets/fonts/DMSans-Regular.ttf'), originalFont = await readFile(fontPath);
  inspectSfnt(originalFont);
  const evidence: Record<string, unknown>[] = [], pageErrors: string[] = [], unexpectedConsole: string[] = [];
  const lifecycle = new VerificationLifecycle(M4_DESIGN_RESOURCES, { pageErrors, unexpectedConsole });
  let restoredBaseline = false;
  await runWithLifecycle({ lifecycle, business: async () => {
  const runtime = await textRuntime(), validateFontSources: FontSourcesValidator = (scene, bytes) => runtime.validateFontSources(scene, bytes), admission = { validateFontSources };
  lifecycle.own('m4-text-runtime', async () => { runtime.dispose(); });
  const undo = editor.getByRole('button', { name: '撤销', exact: true }), redo = editor.getByRole('button', { name: '重做', exact: true });
  let sourceId = '', fontId = '', vectorId = '', groupId = '', fontOnly: Native;
  async function current(): Promise<PosterSnapshotV4> { const value = await snapshot(); assert(value.schemaVersion === 4); return value; }
  async function drawn() { await editor.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90000 }); assert.equal(await editor.locator('.canvas-error').count(), 0); }
  async function number(label: string, value: number) { const field = editor.getByLabel(label, { exact: true }); await field.fill(String(value)); await field.blur(); }
  async function native(name: string) { return importNativePoster((await download('poster', name)).bytes, admission); }
  async function selectRange(start: number, end: number) {
    const input = editor.getByRole('dialog', { name: '富文本编辑', exact: true }).getByLabel('富文本内容', { exact: true }); await input.focus(); await input.press('Control+Home');
    for (let index = 0; index < start; index++) await input.press('ArrowRight'); for (let index = start; index < end; index++) await input.press('Shift+ArrowRight');
    assert.deepEqual(await input.evaluate(node => [(node as HTMLTextAreaElement).selectionStart, (node as HTMLTextAreaElement).selectionEnd]), [start, end]);
  }
  async function importDesign(scene: PosterDraftSceneV4, bytes: Native['assets'], name: string) {
    await editor.getByTestId('native-upload').setInputFiles({ name: `${name}.poster`, mimeType: 'application/octet-stream', buffer: Buffer.from(await exportNativePoster(scene, bytes, admission)) });
    await editor.locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(scene.elements).length}"]`).waitFor(); await drawn(); await save();
  }
  async function undoRedo(before: PosterSnapshotV4, after: PosterSnapshotV4, label: string) {
    await undo.click(); await save(); assert.deepEqual(await current(), before, `${label} must be one complete Undo`);
    await redo.click(); await save(); assert.deepEqual(await current(), after, `${label} must restore exact identities and values on Redo`);
  }
  async function preserveFont(value: Native) {
    assert(value.scene.schemaVersion === 4); assert.equal(Object.keys(value.scene.assets).length, 0, 'This design has font resources without any image asset');
    assert.equal(Object.keys(value.scene.fontSources).length, 1); assert.deepEqual(Buffer.from(value.assets[sourceId]), originalFont, 'Native export must retain the original uploaded font bytes');
    assert.equal(value.scene.fontSources[sourceId].digest, digest(originalFont));
  }

  await check('M4 font-only document rejects restricted embedding and persists an actual uploaded font through Host SBlob, reopen and native export', async () => {
    await importDesign(seed(), {}, 'm4-font-only'); await selectLayer(TITLE);
    const before = await current(), fontInput = editor.locator('.properties').getByLabel('上传本地字体', { exact: true });
    await fontInput.setInputFiles({ name: 'DMSans-restricted-negative-fixture.ttf', mimeType: 'font/ttf', buffer: restrictedEmbedding(originalFont) });
    await editor.getByRole('status').filter({ hasText: '字体嵌入权限不允许编辑' }).waitFor({ timeout: 45000 });
    assert.deepEqual(await current(), before); assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
    assert.equal(await editor.getByRole('button', { name: /^加入文档/ }).count(), 0);
    await fontInput.setInputFiles(fontPath);
    const apply = editor.getByRole('button', { name: '加入文档并应用到「Font source」整框', exact: true }); await apply.waitFor({ timeout: 45000 }); await apply.click();
    await editor.getByRole('status').filter({ hasText: '字体已加入当前文档' }).waitFor(); await drawn(); await save();
    const saved = await current(); sourceId = Object.keys(saved.fontSources)[0]; fontId = textAt(saved, TITLE).defaultStyle.fontId;
    assert.equal(Object.keys(saved.assets).length, 0); assert.equal(Object.keys(saved.fontSources).length, 1); assert(isSBlob(saved.fontSources[sourceId].blob));
    assert.equal(Object.keys(collectSBlobRefs(saved as never)).length, 1); assert.equal(saved.fontSources[sourceId].byteLength, originalFont.length);
    assert.equal(saved.fonts[fontId].kind, 'user'); assert.equal(saved.fontSources[sourceId].digest, digest(originalFont));
    await undoRedo(before, saved, 'User font registration and assignment');
    await reload(); await drawn(); assert.deepEqual(await current(), saved);
    fontOnly = await native('m4-font-only-reopened'); await preserveFont(fontOnly);
    evidence.push({ feature: 'font-only', sourceId, fontId, sha256: digest(originalFont), byteLength: originalFont.length, actualSBlob: true, restrictedEmbeddingRejected: true, exactNativeBytes: true });
  });

  await check('M4 rich Chinese/Latin ranges and arc editing preserve local transactions and rich style copying', async () => {
    assert(fontOnly.scene.schemaVersion === 4); const scene = clonePoster(fontOnly.scene);
    scene.elements[ARC] = text('Arc text', 'Arc Office', 40, 140, 360, 300, fontId);
    scene.elements[COPY] = text('Style target', 'Layout 汉字', 520, 160, 420, 100, 'noto-regular');
    scene.elements[ELLIPSE] = { ...elementBase('Gradient ellipse', 220, 150, 600, 330), type: 'shape', kind: 'ellipse', blendMode: 'normal', fill: '#e1653b', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
    scene.pages['page-1'].childIds.push(ARC, COPY, ELLIPSE);
    for (const [index, mode] of MODES.entries()) {
      const base = `m4-backdrop-${mode}`, sample = `m4-blend-${mode}`, x = 25 + index * 160;
      scene.elements[base] = { ...elementBase(`Backdrop ${mode}`, 140, 100, x, 690), type: 'shape', kind: 'rect', blendMode: 'normal', fill: '#40a0c0', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
      scene.elements[sample] = { ...elementBase(`Blend ${mode}`, 110, 70, x + 15, 705), type: 'shape', kind: 'rect', blendMode: 'normal', fill: '#c04080', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
      scene.pages['page-1'].childIds.push(base, sample);
    }
    await importDesign(scene, fontOnly.assets, 'm4-editable-composition'); await selectLayer(TITLE);
    const before = await current(), dialog = await openRichText(editor);
    await dialog.getByLabel('富文本内容', { exact: true }).fill('Design 中文'); await selectRange(7, 9);
    await dialog.getByLabel('富文本字体', { exact: true }).selectOption('noto-regular'); await dialog.getByLabel('富文本字号', { exact: true }).fill('38'); await dialog.getByLabel('富文本下划线', { exact: true }).check();
    await dialog.getByLabel('文字填充类型', { exact: true }).selectOption('linear'); await dialog.getByLabel('文字填充色标1', { exact: true }).fill('#b22b66'); await dialog.getByLabel('文字填充色标2', { exact: true }).fill('#285fba'); await dialog.getByRole('button', { name: '应用文字填充', exact: true }).click();
    await selectRange(0, 6); await dialog.getByLabel('富文本斜体', { exact: true }).check();
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false', 'Local dialog changes must wait for one completion');
    await finishRichText(editor); await save(); const rich = await current(), title = textAt(rich, TITLE);
    assert.equal(title.text, 'Design 中文'); assert.equal(title.defaultStyle.fontId, fontId);
    assert.deepEqual(title.runs.map(run => [run.start, run.end, run.style.fontId, run.style.italic, run.style.underline]), [[0, 6, fontId, true, false], [6, 7, fontId, false, false], [7, 9, 'noto-regular', false, true]]);
    assert.equal(title.runs[2].style.fontSize, 38); assert.equal(typeof title.runs[2].style.fill, 'object'); await undoRedo(before, rich, 'Mixed rich-text edit');
    await selectLayer(ARC); const beforeArc = await current(), arcDialog = await openRichText(editor);
    await arcDialog.getByLabel('文字路径', { exact: true }).selectOption('arc'); await arcDialog.getByLabel('弧文半径', { exact: true }).fill('140'); await finishRichText(editor); await save();
    const afterArc = await current(), arc = textAt(afterArc, ARC); assert.deepEqual(normalized(arc.flow), { kind: 'arc', center: [180, 150], radius: 140, startAngle: -Math.PI, sweepAngle: Math.PI });
    await undoRedo(beforeArc, afterArc, 'Arc edit');
    await selectLayer(TITLE); await editor.getByRole('button', { name: '复制样式', exact: true }).click(); await selectLayer(COPY);
    const beforeStyle = await current(); await editor.getByRole('button', { name: '粘贴样式', exact: true }).click(); await save(); const afterStyle = await current(), target = textAt(afterStyle, COPY), oldTarget = textAt(beforeStyle, COPY);
    assert.equal(target.text, oldTarget.text); assert.deepEqual(target.transform, oldTarget.transform); assert.deepEqual(target.paragraph, oldTarget.paragraph); assert.deepEqual(target.flow, oldTarget.flow);
    assert.deepEqual(target.runs, title.runs); assert.deepEqual(target.defaultStyle, title.defaultStyle); await undoRedo(beforeStyle, afterStyle, 'Rich style paste');
    evidence.push({ feature: 'rich-text-and-arc', titleId: TITLE, runs: title.runs.length, chineseRange: [7, 9], arcId: ARC, copiedTextPreserved: true });
  });

  await check('M4 editable SVG import, Bezier session, gradients and six blend modes retain native geometry and one-step Undo', async () => {
    const before = await current();
    await editor.getByLabel('导入可编辑 SVG', { exact: true }).setInputFiles({ name: 'curve.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path id="Editable curve" transform="translate(40 480)" d="M0 50 Q100 -30 200 50 T400 50" fill="none" stroke="#263e5a" stroke-width="10" stroke-linecap="round"/></svg>') });
    await editor.locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(before.elements).length + 1}"]`).waitFor(); await save();
    const imported = await current(); vectorId = Object.keys(imported.elements).find(id => !before.elements[id])!;
    const vector = imported.elements[vectorId]; assert(vector.type === 'path' && vector.geometry.kind === 'bezier'); assert.equal(vector.geometry.subpaths[0].nodes.length, 3);
    assert(!JSON.stringify(vector).includes('Q100')); assert.equal(Object.keys(imported.assets).length, 0); await undoRedo(before, imported, 'Editable SVG import');
    await selectLayer(vectorId); await editor.getByRole('button', { name: '编辑路径节点…', exact: true }).click();
    const dialog = editor.getByRole('dialog', { name: '贝塞尔路径编辑', exact: true });
    await dialog.getByLabel('路径锚点X', { exact: true }).fill('12'); await dialog.getByRole('button', { name: '在后续线段中点插入节点', exact: true }).click();
    await dialog.getByLabel('路径节点', { exact: true }).selectOption('0:1'); await dialog.getByLabel('节点模式', { exact: true }).selectOption('smooth');
    await dialog.getByRole('button', { name: '完成路径编辑', exact: true }).click(); await save(); const edited = await current(), editedPath = edited.elements[vectorId];
    assert(editedPath.type === 'path' && editedPath.geometry.kind === 'bezier'); assert.equal(editedPath.geometry.subpaths[0].nodes.length, 4); assert.equal(editedPath.geometry.subpaths[0].nodes[0].anchor[0], 12); assert.equal(editedPath.geometry.subpaths[0].nodes[1].mode, 'smooth');
    await undoRedo(imported, edited, 'Bezier edit');
    await selectLayer(vectorId); await editor.getByLabel('路径描边类型', { exact: true }).selectOption('radial'); await editor.getByLabel('路径描边色标1', { exact: true }).fill('#c42e70'); await editor.getByLabel('路径描边色标2', { exact: true }).fill('#1d4f82'); await editor.getByRole('button', { name: '应用路径描边', exact: true }).click();
    await selectLayer(ELLIPSE); await editor.getByLabel('形状填充类型', { exact: true }).selectOption('radial'); await editor.getByLabel('形状填充色标1', { exact: true }).fill('#f5ce70'); await editor.getByLabel('形状填充色标2', { exact: true }).fill('#bb4160'); await editor.getByRole('button', { name: '应用形状填充', exact: true }).click();
    for (const mode of MODES) { await selectLayer(`m4-blend-${mode}`); await editor.getByLabel('混合模式', { exact: true }).selectOption(mode); }
    await save(); const painted = await current(); for (const mode of MODES) assert.equal(painted.elements[`m4-blend-${mode}`].blendMode, mode);
    const path = painted.elements[vectorId], ellipse = painted.elements[ELLIPSE]; assert(path.type === 'path' && typeof path.stroke === 'object' && path.stroke.kind === 'radial'); assert(ellipse.type === 'shape' && typeof ellipse.fill === 'object' && ellipse.fill.kind === 'radial');
    const rejectedBefore = await native('m4-before-rejected-svg');
    await editor.getByLabel('导入可编辑 SVG', { exact: true }).setInputFiles({ name: 'unsupported.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L10 10"/><text>Unsupported</text></svg>') });
    await editor.getByRole('status').filter({ hasText: '不支持 SVG 元素 text' }).waitFor(); assert.deepEqual(await native('m4-after-rejected-svg'), rejectedBefore, 'Unsupported SVG must not partially add the valid preceding path');
    evidence.push({ feature: 'paths-and-paint', vectorId, nativeBezierNodes: 4, blendModes: MODES, atomicUnsupportedSvg: true });
  });

  await check('M4 rich/arc groups rotate without rewriting typography and real browser clipboard retains uploaded font resources', async () => {
    const before = await current(); await selectLayer(TITLE); await editor.getByTestId(`layer-${ARC}`).click({ modifiers: ['Shift'] }); await editor.getByRole('button', { name: '组合所选', exact: true }).click(); await save();
    const grouped = await current(); groupId = Object.keys(grouped.elements).find(id => !before.elements[id])!; assert(grouped.elements[groupId].type === 'group');
    for (const id of [TITLE, ARC]) sameMatrix(worldTransform(grouped, id), worldTransform(before, id));
    await selectLayer(groupId); await number('旋转角度', 5); await save(); const rotated = await current();
    for (const id of [TITLE, ARC]) { assert.deepEqual(rotated.elements[id], grouped.elements[id]); sameMatrix(worldTransform(rotated, id), multiplied(rotated.elements[groupId].transform, grouped.elements[id].transform)); }
    await undoRedo(grouped, rotated, 'Group rotation'); await selectLayer(groupId);
    await editor.getByRole('region', { name: '设计画布工作区', exact: true }).press('Control+c'); await editor.getByRole('region', { name: '设计画布工作区', exact: true }).press('Control+v');
    const count = Object.keys(rotated.elements).length + tree(rotated, groupId).length;
    await editor.locator(`[data-testid="poster-editor"][data-element-count="${count}"]`).waitFor(); await save(); const pasted = await current();
    const copiedRoot = pasted.pages[pasted.pageOrder[0]].childIds.find(id => !rotated.elements[id])!; assert(copiedRoot);
    function exactCopiedTree(sourceId: string, targetId: string, root: boolean) {
      const source = rotated.elements[sourceId], target = pasted.elements[targetId]; assert.equal(target.type, source.type);
      const expected = normalized(source); if (root) { expected.name += ' 副本'; expected.transform[4] += 24; expected.transform[5] += 24; }
      if (expected.type === 'group' && target.type === 'group') { assert.equal(target.childIds.length, expected.childIds.length); expected.childIds.forEach((id, index) => exactCopiedTree(id, target.childIds[index], false)); expected.childIds = [...target.childIds]; }
      assert.deepEqual(normalized(target), expected);
    }
    exactCopiedTree(groupId, copiedRoot, true); for (const [id, element] of Object.entries(rotated.elements)) assert.deepEqual(pasted.elements[id], element);
    assert.deepEqual(pasted.fontSources, rotated.fontSources); assert.deepEqual(pasted.fonts, rotated.fonts); assert.equal(Object.keys(collectSBlobRefs(pasted as never)).length, 1);
    await preserveFont(await native('m4-clipboard-font')); await undoRedo(rotated, pasted, 'Browser clipboard paste'); await undo.click(); await save(); assert.deepEqual(await current(), rotated);
    evidence.push({ feature: 'group-and-clipboard', groupId, copiedElements: tree(rotated, groupId).length, nativeClipboardEvents: true, fontSourceCount: 1 });
  });

  await check('M4 composed design survives native/Host round trips and offline Canvas/SVG pixel comparison', async () => {
    const saved = await current(); await reload(); await drawn(); assert.deepEqual(await current(), saved);
    await editor.getByLabel('导出格式', { exact: true }).selectOption('png'); await editor.getByLabel('导出倍率', { exact: true }).selectOption('1');
    await editor.getByRole('button', { name: '导出设置', exact: true }).click(); const settings = editor.getByRole('dialog', { name: '导出设置', exact: true });
    await settings.getByLabel('导出页面', { exact: true }).selectOption('default'); await settings.getByLabel('导出透明背景', { exact: true }).uncheck(); await settings.getByRole('button', { name: '完成设置', exact: true }).click();
    const png = await download('png', 'm4-composition'), svg = await download('svg', 'm4-composition'), portable = await download('poster', 'm4-composition'), restored = await importNativePoster(portable.bytes, admission);
    await preserveFont(restored); assert(restored.scene.schemaVersion === 4);
    const textIds = pageElementIds(saved, saved.pageOrder[0]).filter(id => saved.elements[id].type === 'text');
    for (const id of textIds) assert.deepEqual(normalized(restored.scene.elements[id]), normalized(saved.elements[id]), 'Native text, every style run and arc geometry must remain editable');
    assert.deepEqual(normalized(restored.scene.elements[vectorId]), normalized(saved.elements[vectorId]));
    const expectedOutlines: Record<string, string[]> = {}, requiredFonts = new Set(textIds.flatMap(id => { const element = textAt(saved, id); return [element.defaultStyle.fontId, ...element.runs.map(run => run.style.fontId)]; }));
    const fonts = await runtime.resolveFontInstances(restored.scene, restored.assets, async id => new Uint8Array(await readFile(join(ROOT, 'packages/view-poster/assets/fonts', BUILTIN_FONT_ASSETS[id].file))), requiredFonts);
    lifecycle.own('m4-font-instances', async () => { fonts.release(); });
    try { for (const id of textIds) { const layout = runtime.layoutText({ element: textAt(restored.scene, id), fonts }); assert.deepEqual(layout.diagnostics, []); expectedOutlines[id] = layout.paths.map(path => path.commands.map(command => command.type + command.values.map(value => String(Math.round(value * 1e6) / 1e6)).join(' ')).join(' ')); } }
    finally { await lifecycle.release('m4-font-instances'); }
    const offlineEvidence: Record<string, unknown> = { feature: 'offline-exports' };
    const browser = page.context().browser(); assert(browser); const offline = await browser.newContext({ offline: true, serviceWorkers: 'block' });
    lifecycle.own('m4-offline-context', () => offline.close());
    observeOwnedContext(offline, target => {
      target.on('pageerror', error => pageErrors.push(error.message));
      target.on('console', message => { if (message.type() === 'error') unexpectedConsole.push(message.text()); });
    });
    try {
      const requests: string[] = []; await offline.route('**/*', route => { requests.push(route.request().url()); return route.abort(); }); const comparison = await offline.newPage(), errors = pageErrors;
      const localFontsDisabled = await disableLocalFonts(comparison); await comparison.setContent('<!doctype html><meta charset="utf-8">');
      const size = effectivePageSize(saved, saved.pageOrder[0]);
      const pixels = await comparison.evaluate(inspectM4ExportPixels, { png: png.bytes.toString('base64'), svg: svg.bytes.toString('base64'), ...size, textIds, expectedOutlines });
      assert.equal(pixels.parseErrors, 0); assert.equal(pixels.textNodes, 0); assert.equal(pixels.imageNodes, 0); assert.equal(pixels.fontFaces, false); assert.equal(pixels.deviceFonts, 0); assert(pixels.outlines.every(Boolean)); assert(pixels.linear > 0 && pixels.radial > 0);
      assert(pixels.meanDelta < 1, `Full composed Canvas/SVG mean channel delta: ${pixels.meanDelta}`); assert(pixels.textMeanDelta < 4, `Rich/arc text region mean channel delta: ${pixels.textMeanDelta}`);
      for (const [index, mode] of MODES.entries()) {
        const source = [192, 64, 128], backdrop = [64, 160, 192], expected = source.map((s, channel) => { const b = backdrop[channel]; return mode === 'multiply' ? Math.round(s * b / 255) : mode === 'screen' ? Math.round(255 - (255 - s) * (255 - b) / 255) : mode === 'overlay' ? Math.round(b < 128 ? 2 * s * b / 255 : 255 - 2 * (255 - s) * (255 - b) / 255) : mode === 'darken' ? Math.min(s, b) : mode === 'lighten' ? Math.max(s, b) : s; });
        for (const output of pixels.blends) [...expected, 255].forEach((value, channel) => near(output[index][channel], value, `${mode} channel ${channel}`, 2 / Math.max(1, Math.abs(value))));
      }
      assert.deepEqual(requests, []); assert.deepEqual(errors, []); Object.assign(offlineEvidence, { ...pixels, offline: true, localFontsDisabled });
    } finally { await lifecycle.release('m4-offline-context'); }
    // Use the real page-copy, Host commit/reopen and ZIP download path. Both
    // pages retain the uploaded font, and their outlines must match the runtime.
    await editor.getByTestId(`page-${saved.pageOrder[0]}`).click(); await editor.getByRole('button', { name: '复制页面', exact: true }).click();
    await editor.locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(saved.elements).length * 2}"]`).waitFor(); await drawn(); await save(); await reload(); await drawn();
    const multi = await current(); assert.equal(multi.pageOrder.length, 2); await preserveFont(await native('m4-multi-page-reopened'));
    const copiedTextIds = multi.pageOrder.map(pageId => pageElementIds(multi, pageId).filter(id => multi.elements[id].type === 'text'));
    for (const ids of copiedTextIds) { assert.equal(ids.length, textIds.length); ids.forEach((id, index) => assert.deepEqual(normalized(multi.elements[id]), normalized(saved.elements[textIds[index]]))); }
    assert(requiredFonts.has(fontId) && multi.fonts[fontId].kind === 'user');
    await editor.getByLabel('导出格式', { exact: true }).selectOption('svg'); await editor.getByRole('button', { name: '导出设置', exact: true }).click();
    await settings.getByLabel('导出页面', { exact: true }).selectOption('all'); await settings.getByRole('button', { name: '完成设置', exact: true }).click();
    const zipPending = page.waitForEvent('download', { timeout: 45000 }); await editor.getByTestId('export').click(); const zipDownload = await zipPending;
    assert(zipDownload.suggestedFilename().endsWith('.zip')); const zipPath = join(directory, 'm4-multi-page-svg.zip'); await zipDownload.saveAs(zipPath);
    const zipBytes = await readFile(zipPath), files = unzipSync(zipBytes), filenames = Object.keys(files);
    assert.deepEqual(filenames, multi.pageOrder.map((id, index) => `${String(index + 1).padStart(2, '0')}-${multi.pages[id].name}.svg`));
    const multiPages = await page.evaluate(({ values, copiedTextIds, expected }) => values.map((value, index) => {
      const doc = new DOMParser().parseFromString(value, 'image/svg+xml');
      return { parseErrors: doc.querySelectorAll('parsererror').length, textNodes: doc.querySelectorAll('text').length, imageNodes: doc.querySelectorAll('image').length, fontFaces: /@font-face/.test(value),
        outlines: copiedTextIds[index].map((id, textIndex) => { const paths = [...(doc.getElementById(id)?.querySelectorAll('path') ?? [])].map(path => path.getAttribute('d')); return paths.length > 0 && JSON.stringify(paths) === JSON.stringify(expected[textIndex]); }) };
    }), { values: filenames.map(name => new TextDecoder().decode(files[name])), copiedTextIds, expected: textIds.map(id => expectedOutlines[id]) });
    const allOutlined = multiPages.every(value => !value.parseErrors && !value.textNodes && !value.imageNodes && !value.fontFaces), uploadedFontPathsMatch = multiPages.every(value => value.outlines.every(Boolean));
    assert(allOutlined); assert(uploadedFontPathsMatch);
    await editor.getByRole('button', { name: '导出设置', exact: true }).click(); await settings.getByLabel('导出页面', { exact: true }).selectOption('default'); await settings.getByRole('button', { name: '完成设置', exact: true }).click();
    // Import into an actually saved blank state, so this cannot pass by retaining
    // the existing scene or its loaded font bytes in the active document.
    const blank = initialPosterScene(4); await importDesign(blank, {}, 'm4-empty-roundtrip'); await reload();
    await editor.getByTestId('native-upload').setInputFiles(portable.path); await editor.locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(saved.elements).length}"]`).waitFor(); await save(); await reload(); await drawn();
    assert.deepEqual(await current(), saved); const reopened = await native('m4-composition-roundtrip'); assert.deepEqual(reopened, restored); await preserveFont(reopened);
    evidence.push({ ...offlineEvidence, multiPageSvg: { pageCount: multiPages.length, allOutlined, uploadedFontPathsMatch, filenames, sha256: digest(zipBytes), file: 'm4-design/m4-multi-page-svg.zip', afterRestoreMatches: true } });
    await page.screenshot({ path: join(directory, 'm4-composition.png'), fullPage: true });
  });

  await check('M4 design verification restores the incoming saved design', async () => {
    await editor.getByTestId('native-upload').setInputFiles(backup.path); await editor.locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(original.elements).length}"]`).waitFor(); await save(); assert.deepEqual(await snapshot(), original);
    restoredBaseline = true;
  });
  }, publish: async final => {
    await writeFile(join(directory, 'evidence.json'), JSON.stringify({ checks: evidence, restoredBaseline,
      status: final.outcome === 'complete' ? 'passed' : 'failed', lifecycle: final, failures: lifecycle.errors.map(String), finalizedAt: final.finalizedAt }, null, 2) + '\n');
  } });
}
