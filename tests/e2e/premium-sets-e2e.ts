import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { collectSBlobRefs } from '@unidocs/svalue-codec';
import { exportNativePoster, importNativePoster, initialPosterScene, pageElementIds, PREMIUM_TEMPLATE_SETS, toDraftScene } from '@unidocs/doctype-poster';
import type { EditableComponentsE2eContext } from './editable-components-e2e.ts';

/** Exercise the real template picker, shared photo blobs, every interior page and Host reopen. */
export async function runPremiumSetsE2e(context: EditableComponentsE2eContext): Promise<void> {
  const { page, editor, save, snapshot, download, output, check, reload, selectLayer } = context;
  const original = await snapshot(), backup = await download('poster', 'premium-sets-baseline');
  const root = editor.getByTestId('poster-editor'), detail = editor.getByTestId('template-detail');
  const observations: Record<string, unknown>[] = [];
  async function blank() {
    await editor.getByTestId('native-upload').setInputFiles({ name: 'empty-set.poster', mimeType: 'application/octet-stream', buffer: Buffer.from(await exportNativePoster(initialPosterScene(), {})) });
    await editor.locator('[data-testid="poster-editor"][data-element-count="0"][data-dirty="true"]').waitFor();
    await save();
  }
  async function drawn() {
    await editor.locator('.canvas-loading').waitFor({ state: 'hidden' });
    await editor.locator('.canvas-viewport canvas').first().evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    assert.equal(await editor.locator('.canvas-error').count(), 0);
    const preflight = await editor.locator('.preflight').innerText();
    assert(!preflight.includes('缺字：'), 'All six pages must have complete font coverage');
    assert(!preflight.includes('处文字溢出'), 'All six pages must fit their text frames');
  }
  try {
    for (const template of PREMIUM_TEMPLATE_SETS) await check(`Premium set ${template.id} applies six editable pages and survives Host reload and native export`, async () => {
      await blank();
      await editor.getByRole('button', { name: '设计', exact: true }).click();
      if (await detail.isVisible()) await editor.getByTestId('template-detail-back').click();
      await editor.getByRole('button', { name: '质感精选', exact: true }).click();
      await editor.getByLabel('搜索模板', { exact: true }).fill(template.name);
      const card = editor.getByTestId(`template-${template.id}`);
      await card.locator('img.page-preview').waitFor({ timeout: 45000 });
      assert.match(await card.innerText(), /6\s*页/);
      await card.click(); await detail.waitFor();
      assert.equal(await editor.locator('.template-page-choice').count(), 6);
      const thumbnails: string[] = [];
      for (let index = 0; index < 6; index++) {
        const choice = editor.getByTestId(`template-page-${index}`);
        await choice.scrollIntoViewIfNeeded();
        const image = choice.locator('img.page-preview'); await image.waitFor({ timeout: 45000 });
        thumbnails.push((await image.getAttribute('src'))!);
      }
      assert.equal(new Set(thumbnails).size, 6, 'Each page must have a distinct rendered thumbnail');
      assert.equal(await root.getAttribute('data-dirty'), 'false', 'Browsing does not edit the saved document');
      await editor.getByTestId('template-insert-all').click();
      await editor.locator('.page-tabs:has(.page-tab:nth-child(6))').waitFor();
      assert.equal(await editor.locator('.page-tab').count(), 6);
      await drawn(); await save();
      const saved = await snapshot(), scene = toDraftScene(saved);
      assert.equal(saved.pageOrder.length, 6);
      assert.equal(Object.keys(saved.assets).length, 1, 'Repeated frames share one saved photo');
      assert.equal(Object.keys(collectSBlobRefs(saved as never)).length, 1, 'Photo is an actual Host SBlob');
      const imageIds = Object.values(scene.elements).filter(element => element.type === 'image').map(element => element.assetId);
      assert(imageIds.length > 1 && new Set(imageIds).size === 1 && imageIds[0]);
      const nativeFile = await download('poster', template.id), native = await importNativePoster(nativeFile.bytes);
      await reload(); assert.deepEqual(await snapshot(), saved);
      assert.equal(await root.getAttribute('data-dirty'), 'false');
      for (const [index, pageId] of saved.pageOrder.entries()) {
        await editor.getByTestId(`page-${pageId}`).click(); await drawn();
        await download('png', `${template.id}-${String(index + 1).padStart(2, '0')}`);
      }
      // Editing one late page must not modify the other five or their shared media.
      const editedPage = saved.pageOrder[4]!;
      await editor.getByTestId(`page-${editedPage}`).click();
      const titleId = pageElementIds(scene, editedPage).find(id => scene.elements[id].type === 'text')!;
      await selectLayer(titleId);
      const text = editor.getByLabel('文字内容', { exact: true }); await text.fill('自定义栏目'); await text.blur();
      await save();
      const changedSnapshot = await snapshot(), changed = toDraftScene(changedSnapshot);
      assert.deepEqual(Object.keys(changed.elements).filter(id => JSON.stringify(changed.elements[id]) !== JSON.stringify(scene.elements[id])), [titleId]);
      assert.deepEqual(changedSnapshot.assets, saved.assets, 'Text editing preserves the exact shared Host blob');
      await editor.getByRole('button', { name: '撤销', exact: true }).click(); await save();
      assert.deepEqual(await snapshot(), saved);
      const reopened = await importNativePoster((await download('poster', `${template.id}-roundtrip`)).bytes);
      assert.deepEqual(reopened, native, 'Native export preserves all six pages and exact photo bytes');
      // Commit a different baseline before reimport so the import exercises a real Host save.
      await blank();
      await editor.getByTestId('native-upload').setInputFiles(nativeFile.path);
      await editor.getByTestId(`page-${saved.pageOrder[0]}`).waitFor();
      await save(); await reload();
      assert.deepEqual(await snapshot(), saved, 'Native reimport and Host reopen preserve the complete set');
      await editor.getByTestId(`page-${saved.pageOrder[0]}`).click(); await drawn();
      await page.screenshot({ path: join(output, `${template.id}-editor.png`), fullPage: true });
      observations.push({ id: template.id, pages: saved.pageOrder.map(id => saved.pages[id].name), elementCount: Object.keys(saved.elements).length, photoAssets: 1, reload: true, nativeRoundtrip: true });
    });
  } finally {
    await editor.getByTestId('native-upload').setInputFiles(backup.path);
    await editor.getByTestId(`page-${original.pageOrder[0]}`).waitFor();
    if (await root.getAttribute('data-dirty') === 'true') await save();
    assert.deepEqual(await snapshot(), original, 'Restore the previous E2E design');
  }
  await writeFile(join(output, 'premium-sets.json'), JSON.stringify(observations, null, 2) + '\n');
}
