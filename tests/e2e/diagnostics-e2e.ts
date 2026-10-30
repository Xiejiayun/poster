import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BUILTIN_FONTS, createPosterPage, effectivePageSize, elementBase, exportNativePoster, importNativePoster, initialPosterScene,
  type LegacyPosterDraftScene as PosterDraftScene, type LegacyTextElement as TextElement,
} from '@unidocs/doctype-poster';
import type { EditableComponentsE2eContext } from './editable-components-e2e.ts';

const normalized = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
const missingCharacter = '\u{1f4a9}';
function fixture(): PosterDraftScene {
  const scene = initialPosterScene(3);
  scene.fonts = { 'noto-regular': BUILTIN_FONTS['noto-regular']! };
  scene.pageOrder.push('diagnostic-page');
  scene.pages['page-1'] = createPosterPage(3, { name: '检查入口', background: '#ffffff', childIds: ['entry-title'], size: scene.pageSize });
  scene.pages['diagnostic-page'] = createPosterPage(3, { name: '待修正页面', background: '#ffffff', childIds: ['multiline', 'missing', 'clipped', 'hidden-group', 'zero-group'], size: scene.pageSize });
  const text = (name: string, value: string, width: number, height: number, x: number, y: number): TextElement => ({
    ...elementBase(name, width, height, x, y), type: 'text', text: value, fontId: 'noto-regular', fontSize: 20,
    fill: '#24463a', lineHeight: 1, letterSpacing: 0, align: 'left', verticalAlign: 'top',
  });
  scene.elements = {
    'entry-title': { ...text('待确认标题', '请确认活动标题', 500, 60, 40, 40), slot: { key: 'title', label: '活动标题', state: 'placeholder' } },
    multiline: text('四行文本', 'a\nb\nc\nd', 1000, 30, 40, 120),
    missing: text('缺字文本', `字体检查 ${missingCharacter}`, 400, 40, 40, 220),
    clipped: { ...elementBase('越界矩形', 80, 80, 1060, 320), type: 'shape', kind: 'rect', fill: '#ba7356', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 },
    'hidden-group': { ...elementBase('隐藏组合', 100, 100), type: 'group', childIds: ['hidden-text'], hidden: true },
    'hidden-text': { ...text('隐藏祖先文字', `${missingCharacter}\na\nb\nc`, 10, 10, 2000, 2000), slot: { key: 'hidden', label: '隐藏占位', state: 'placeholder' } },
    'zero-group': { ...elementBase('透明组合', 100, 100), type: 'group', childIds: ['zero-text'], opacity: 0 },
    'zero-text': { ...text('透明祖先文字', `${missingCharacter}\na\nb\nc`, 10, 10, 2000, 2000), slot: { key: 'zero', label: '透明占位', state: 'placeholder' } },
  };
  return scene;
}

/** Use the registered opaque-origin View, real input controls, and Host saves/downloads. */
export async function runDiagnosticsE2e(context: EditableComponentsE2eContext): Promise<void> {
  const { page, editor, save, snapshot, download, selectLayer, output, check, reload } = context;
  const openButton = editor.getByRole('button', { name: '设计检查', exact: true });
  const panel = editor.getByRole('dialog', { name: '设计检查', exact: true });
  const row = (code: string, id: string) => panel.getByTestId(`diagnostic-${code}-${id}`);
  const richDialog = editor.getByRole('dialog', { name: '富文本编辑', exact: true });
  const input = richDialog.getByLabel('富文本内容', { exact: true });
  const beginRichText = () => editor.getByRole('button', { name: '编辑富文本与弧文…', exact: true }).click();
  const undo = editor.getByRole('button', { name: '撤销', exact: true });
  const redo = editor.getByRole('button', { name: '重做', exact: true });
  async function open() {
    await openButton.click(); await panel.waitFor();
    await panel.getByRole('status').filter({ hasText: /^已检查/ }).waitFor();
  }
  async function locate(code: string, id: string, name: string) {
    await open(); await row(code, id).click(); await panel.waitFor({ state: 'hidden' });
    assert.equal(await editor.getByTestId('page-diagnostic-page').getAttribute('aria-pressed'), 'true', 'A diagnostic must switch to its owning page');
    assert.equal(await editor.getByLabel('图层名称', { exact: true }).inputValue(), name, 'A diagnostic must select its actual element');
  }
  async function editText(value: string) { await beginRichText(); await input.fill(value); await richDialog.getByRole('button', { name: '完成编辑', exact: true }).click(); }
  async function rejectedExport(message: string) {
    let downloads = 0;
    const observed = () => { downloads++; };
    page.on('download', observed);
    try {
      await editor.getByLabel('导出格式', { exact: true }).selectOption('png');
      await editor.getByTestId('export').click();
      await editor.getByRole('status').filter({ hasText: message }).waitFor();
      await editor.locator('[data-testid="export"]:not(:disabled)').waitFor();
      assert.equal(downloads, 0, 'Invalid text must be rejected before creating a Host download');
    } finally { page.off('download', observed); }
  }

  await check('M1 design checks report explicit newlines, missing glyphs and page bounds across pages without hidden-ancestor noise', async () => {
    const file = join(output, 'diagnostics-before.poster'); await writeFile(file, await exportNativePoster(fixture(), {}));
    await editor.getByTestId('native-upload').setInputFiles(file);
    const migration = editor.getByRole('dialog', { name: '文字排版迁移预览', exact: true }); await migration.waitFor();
    await migration.getByLabel('已检查迁移前后排版', { exact: true }).check();
    await migration.getByRole('button', { name: '确认应用迁移', exact: true }).click(); await migration.waitFor({ state: 'hidden' });
    await editor.getByTestId('page-diagnostic-page').waitFor(); await save();
    await editor.getByTestId('page-page-1').click();
    await editor.locator('.canvas-loading').waitFor({ state: 'hidden' });
    await open();
    await row('text-overflow', 'multiline').waitFor();
    assert.equal(await row('text-capacity-estimate', 'multiline').count(), 0, 'V4 precise shared-layout findings replace the legacy capacity heuristic');
    await row('outside-page', 'clipped').waitFor();
    await row('placeholder', 'entry-title').waitFor();
    assert((await row('missing-glyph', 'missing').innerText()).includes(missingCharacter), 'The check must identify the actual missing character');
    assert.equal(await panel.locator('[data-testid$="-hidden-text"], [data-testid$="-zero-text"]').count(), 0, 'Hidden or zero-opacity ancestors must suppress all child findings');
    assert((await panel.innerText()).includes('结构提示'), 'Structural geometry must retain its distinct label');
    assert((await panel.innerText()).includes('共享字体排版'), 'Precise shared-layout findings must be labelled separately');
    await page.screenshot({ path: join(output, 'diagnostics-panel.png'), fullPage: true });
    await row('text-overflow', 'multiline').click(); await panel.waitFor({ state: 'hidden' });
    assert.equal(await editor.getByTestId('page-diagnostic-page').getAttribute('aria-pressed'), 'true');
    await beginRichText(); assert.equal(await input.inputValue(), 'a\nb\nc\nd'); await richDialog.getByRole('button', { name: '取消', exact: true }).click();
  });

  await check('M1 check dialog traps focus, blocks editing shortcuts and respects unfinished composition', async () => {
    const before = await snapshot();
    await open(); await row('outside-page', 'clipped').focus();
    await row('outside-page', 'clipped').press('Delete');
    await row('outside-page', 'clipped').press('Control+z');
    await row('outside-page', 'clipped').press('t');
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false', 'Dialog shortcuts must not change document history or contents');
    const buttons = panel.getByRole('button'); await buttons.last().focus(); await buttons.last().press('Tab');
    assert(await panel.evaluate(element => element.contains(document.activeElement)), 'Tab must stay inside the check dialog');
    await panel.press('Escape'); await panel.waitFor({ state: 'hidden' });
    assert(await openButton.evaluate(element => element === document.activeElement), 'Closing the dialog returns focus to its opener');
    await selectLayer('multiline'); await beginRichText(); await input.focus();
    await input.dispatchEvent('compositionstart', { data: '测' });
    assert(await openButton.isDisabled(), 'Unfinished composition must block check navigation');
    await input.dispatchEvent('compositionend', { data: '' }); await richDialog.getByRole('button', { name: '取消', exact: true }).click();
    assert.deepEqual(await snapshot(), before, 'Inspection does not mutate the formal snapshot');
  });

  await check('M1 design checks and cross-page inspector navigation fit a 390px real Host sandbox', async () => {
    const embedded = page.locator('iframe[title="当前版本 · 文档视图"]'), originalStyle = await embedded.getAttribute('style');
    const properties = editor.locator('.properties'), toggleProperties = editor.getByRole('button', { name: '属性', exact: true });
    await embedded.evaluate(element => { element.style.width = '390px'; element.style.height = '844px'; element.style.minHeight = '0'; });
    try {
      // Compact panels are mutually exclusive. Open each through its real
      // control before checking that it can be dismissed for page navigation.
      await editor.locator('[data-testid="poster-editor"].compact-layout').waitFor();
      await editor.getByRole('button', { name: '图层', exact: true }).click();
      await editor.locator('.resources').waitFor({ state: 'visible' });
      await properties.waitFor({ state: 'hidden' });
      await editor.getByRole('button', { name: '切换素材面板', exact: true }).click();
      await editor.locator('.resources').waitFor({ state: 'hidden' });
      await toggleProperties.click();
      await properties.waitFor({ state: 'visible' });
      await toggleProperties.click(); await properties.waitFor({ state: 'hidden' });
      await editor.getByTestId('page-page-1').click();
      // Reopen resources so locating the result must actively dismiss them.
      await editor.getByRole('button', { name: '切换素材面板', exact: true }).click();
      await editor.locator('.resources').waitFor({ state: 'visible' });
      await open();
      const bounds = await panel.evaluate(element => {
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, viewportWidth: innerWidth, viewportHeight: innerHeight };
      });
      assert.equal(bounds.viewportWidth, 390);
      assert(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= bounds.viewportWidth + 1 && bounds.y + bounds.height <= bounds.viewportHeight + 1, 'The entire check dialog must fit inside the real narrow View');
      await embedded.screenshot({ path: join(output, 'diagnostics-narrow.png') });
      await row('text-overflow', 'multiline').click(); await panel.waitFor({ state: 'hidden' });
      await properties.waitFor({ state: 'visible' });
      assert.equal(await editor.getByLabel('图层名称', { exact: true }).inputValue(), '四行文本');
      assert.equal(await editor.locator('.resources').count(), 0, 'Locating a narrow-panel result must leave room for its inspector');
      assert.equal(await editor.getByTestId('page-diagnostic-page').getAttribute('aria-pressed'), 'true');
      await toggleProperties.click(); await properties.waitFor({ state: 'hidden' });
      await editor.getByTestId('page-page-1').click();
      assert.equal(await editor.getByTestId('page-page-1').getAttribute('aria-pressed'), 'true', 'The inspector must remain dismissible after locating a diagnostic so page navigation is reachable');
      assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false', 'Closing the inspector and changing pages must not edit the design');
    } finally {
      await embedded.evaluate((element, style) => { if (style === null) element.removeAttribute('style'); else element.setAttribute('style', style); }, originalStyle);
    }
  });

  await check('M1 corrections clear precise export blockers, remain independently undoable and locate clipping', async () => {
    await locate('missing-glyph', 'missing', '缺字文本');
    await rejectedExport('所选字体不支持这些字符'); await editText('字体检查通过');
    await locate('text-overflow', 'multiline', '四行文本');
    await rejectedExport('存在溢出的文字');
    await editText('a b c d');
    await open(); assert.equal(await row('text-overflow', 'multiline').count(), 0); await panel.press('Escape');
    await undo.click(); await open(); await row('text-overflow', 'multiline').waitFor(); await panel.press('Escape');
    await redo.click();
    await locate('outside-page', 'clipped', '越界矩形');
    await editor.getByLabel('X', { exact: true }).fill('900'); await editor.getByLabel('X', { exact: true }).blur();
    await open(); assert.equal(await row('outside-page', 'clipped').count(), 0); await panel.press('Escape');
    await save();
    const saved = await snapshot();
    assert(saved.elements.multiline.type === 'text' && saved.elements.missing.type === 'text');
    assert.equal(saved.elements.multiline.text, 'a b c d');
    assert.equal(saved.elements.missing.text, '字体检查通过');
    assert.equal(saved.elements.clipped!.transform[4], 900);
    await reload(); assert.deepEqual(await snapshot(), saved, 'Real Host reopen must preserve every correction');
    await editor.getByTestId('page-diagnostic-page').click();
    const png = await download('png', 'diagnostics-corrected');
    const size = effectivePageSize(saved, 'diagnostic-page');
    assert.equal(png.bytes.readUInt32BE(16), size.width); assert.equal(png.bytes.readUInt32BE(20), size.height);
    const svg = await download('svg', 'diagnostics-corrected');
    const outlined = await page.evaluate(markup => { const doc = new DOMParser().parseFromString(markup, 'image/svg+xml'); return { textNodes: doc.querySelectorAll('text').length, missingPaths: doc.getElementById('missing')?.querySelectorAll('path').length ?? 0 }; }, svg.bytes.toString('utf8'));
    assert.equal(outlined.textNodes, 0); assert(outlined.missingPaths > 0, 'Corrected text must export as portable glyph outlines');
    const native = await importNativePoster((await download('poster', 'diagnostics-corrected')).bytes);
    assert.deepEqual(normalized(native.scene.elements), normalized(saved.elements));
    assert.deepEqual(normalized(native.scene.pages), normalized(saved.pages));
    await writeFile(join(output, 'diagnostics-results.json'), JSON.stringify({
      multilineFrame: { width: 1000, height: 30, fontSize: 20, lines: 4 },
      hiddenAncestorsIgnored: true, preciseExportBlockedUntilCorrection: true, crossPageNavigation: true,
      undoRedo: true, hostReopen: true, nativePreserved: true,
    }, null, 2) + '\n');
  });
}
