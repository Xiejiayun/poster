import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { effectivePageSize } from '@unidocs/doctype-poster';
import type { PosterRegistration } from '../../scripts/dev-local.ts';
import { activate, createWorkflow, enterText, ready, tabTo, trapAndRestore, verifyWorkflowPdf, visibleDialog } from './m7-workflow.ts';
import { profileFor } from './browser-profiles.ts';
import { runM7MergeWorkflow } from './m7-merge-workflow.ts';
export const KEYBOARD_CASES = ['catalog-create', 'template-and-save', 'layers-text-undo-redo', 'modal-focus-and-status', 'keyboard-png-native-pdf', 'catalog-reopen', 'merge-continuation'] as const;

export async function runM7KeyboardE2e(page: Page, registration: PosterRegistration, output: string) {
  const directory = join(output, 'm7-keyboard'), checks: { id: string; passed: true; milliseconds: number }[] = [];
  const profile = profileFor(page.context().browser()!);
  const step = async (id: typeof KEYBOARD_CASES[number], work: () => Promise<void>) => { console.log(`[m7] ${profile.engine}-${profile.name} keyboard-${id}`); const at = Date.now(); await work(); checks.push({ id, passed: true, milliseconds: Date.now() - at }); };
  let flow!: Awaited<ReturnType<typeof createWorkflow>>, textId = '', pdfOutput: Awaited<ReturnType<typeof verifyWorkflowPdf>> | undefined, mergeContinuation: Awaited<ReturnType<typeof runM7MergeWorkflow>> | undefined;
  const expectedText = '键盘可达';
  await step('catalog-create', async () => { flow = await createWorkflow(page, registration, directory, 'keyboard', 'M7 键盘完整流程'); });
  const { view } = flow;
  await step('template-and-save', async () => {
    await enterText(page, view.getByLabel('搜索模板', { exact: true }), '另一种视角', 'keyboard');
    await activate(page, view.getByTestId('template-modern-art-exhibit'), 'keyboard');
    // Wait for the asynchronous replacement preview before native Tab traversal.
    await view.locator('[data-testid="template-replace-page"]:enabled').waitFor({ state: 'visible', timeout: 90000 });
    await activate(page, view.getByTestId('template-replace-page'), 'keyboard');
    await ready(view); await flow.save();
    const saved = await flow.snapshot(); assert(Object.keys(saved.elements).length > 5);
    // Keep the Chinese editing workflow on the template's Chinese text layer.
    // Its first text layer uses Latin-only DM Sans, which correctly blocks export.
    const editable = Object.entries(saved.elements).filter(([, element]) => element.type === 'text' && element.slot?.key === 'exhibition');
    assert.equal(editable.length, 1);
    const [id, element] = editable[0]; assert(element.type === 'text');
    assert.equal(element.defaultStyle.fontId, 'noto-bold'); textId = id;
  });
  await step('layers-text-undo-redo', async () => {
    const before = await flow.native('before-text'); await flow.selectLayer(textId);
    const trigger = view.getByRole('button', { name: '编辑富文本与弧文…', exact: true }); await activate(page, trigger, 'keyboard');
    await visibleDialog(view, '富文本编辑');
    await enterText(page, view.getByLabel('富文本内容', { exact: true }), expectedText, 'keyboard');
    await activate(page, view.getByRole('button', { name: '完成编辑', exact: true }), 'keyboard');
    assert.equal(await trigger.evaluate(element => element === element.ownerDocument.activeElement), true);
    await tabTo(page, view.getByRole('region', { name: '设计画布工作区', exact: true })); await page.keyboard.press('ControlOrMeta+z');
    assert.deepEqual((await flow.native('undo-text')).scene, before.scene);
    await tabTo(page, view.getByRole('region', { name: '设计画布工作区', exact: true })); await page.keyboard.press('ControlOrMeta+Shift+z');
    assert.equal((await flow.native('redo-text')).scene.elements[textId].type, 'text');
    await flow.save(); const result = await flow.snapshot(); const text = result.elements[textId]; assert(text.type === 'text'); assert.equal(text.text, expectedText);
  });
  await step('modal-focus-and-status', async () => {
    for (const [label, name, closeLabel] of [
      ['设计检查', '设计检查', '关闭设计检查'], ['导出设置', '导出设置', '关闭导出设置'], ['键盘快捷键', '键盘快捷键', '关闭快捷键'],
    ] as const) {
      const trigger = view.getByRole('button', { name: label, exact: true }); await activate(page, trigger, 'keyboard');
      await trapAndRestore(page, view, name, trigger, view.getByRole('dialog', { name, exact: true }).getByRole('button', { name: closeLabel, exact: true }));
    }
    await flow.selectLayer(textId);
    const rich = view.getByRole('button', { name: '编辑富文本与弧文…', exact: true }); await activate(page, rich, 'keyboard');
    await trapAndRestore(page, view, '富文本编辑', rich, view.getByRole('button', { name: '取消富文本编辑', exact: true }));
    const status = view.locator('.save-state[role="status"]'); assert(await status.isVisible()); assert.equal(await status.getAttribute('aria-live'), 'polite');
    assert((await status.innerText()).trim().length > 0);
  });
  await step('keyboard-png-native-pdf', async () => {
    const saved = await flow.snapshot(), size = effectivePageSize(saved, saved.pageOrder[0]);
    const png = await flow.download('png', 'keyboard-output'); assert.equal(png.bytes.readUInt32BE(16), size.width); assert.equal(png.bytes.readUInt32BE(20), size.height);
    const native = await flow.native('keyboard-output'); assert.deepEqual(JSON.parse(JSON.stringify(native.scene.elements)), JSON.parse(JSON.stringify(saved.elements)));
    const pdf = await flow.download('pdf', 'keyboard-output'); pdfOutput = await verifyWorkflowPdf(page, directory, pdf, png, size);
  });
  await step('catalog-reopen', async () => {
    const saved = await flow.snapshot(); await page.goto(`${registration.urls.portal}/portal/`);
    // Link discovery is read-only; activation still traverses the actual catalog.
    const link = page.locator(`a[href*="${flow.documentId}"]`).first(); await activate(page, link, 'keyboard');
    await ready(view, flow.version()); assert.deepEqual(await flow.snapshot(), saved);
    const fresh = await flow.native('keyboard-reopened'); const text = fresh.scene.elements[textId]; assert(text.type === 'text'); assert.equal(text.text, expectedText);
    await page.screenshot({ path: join(directory, 'keyboard-reopened.png'), fullPage: true });
  });
  await step('merge-continuation', async () => { mergeContinuation = await runM7MergeWorkflow(page, registration, output, 'keyboard'); });
  assert.deepEqual(checks.map(row => row.id), [...KEYBOARD_CASES]);
  const evidence = { schemaVersion: 1, passed: true, input: 'native-playwright-keyboard', catalogCreated: true, documentId: flow.documentId,
    checks, pdfOutput, mergeContinuation, manual: { physicalIme: 'not-run', softwareKeyboard: 'not-run', screenReader: 'not-run' } };
  await writeFile(join(directory, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n'); return evidence;
}
