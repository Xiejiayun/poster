import assert from 'node:assert/strict';
import { inspectPdf, renderPdf } from '../pdf/runtime.ts';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BUILTIN_FONTS_V4, clonePoster, createPosterPage, effectivePageSize, elementBase, exportNativePoster, fullCrop, identityTransform, importNativePoster, migratePosterElementToV4,
  initialPosterScene, instantiateTemplate, multiplyTransform, pageElementIds, POSTER_LIMITS,
  POSTER_TEMPLATES, toDraftScene, type LocalAssetBytes, type PosterDraftScene,
} from '@unidocs/doctype-poster';
import type { EditableComponentsE2eContext } from './editable-components-e2e.ts';
import { inspectTemplateDetailReachability } from './template-detail-reachability.ts';

/** Ignore allocated IDs while comparing the full editable page tree and its placement. */
function appearance(scene: PosterDraftScene, pageId: string, size = effectivePageSize(scene, pageId)) {
  const page = scene.pages[pageId];
  const sourceSize = effectivePageSize(scene, pageId);
  // Node and Chromium can differ by ~1e-13 when generating trigonometric path
  // coordinates. Normalize only source-template appearance comparisons; saved
  // scenes, retained pages and image bytes still use exact equality below.
  const normalize = (value: unknown): unknown => {
    if (typeof value === 'number') { const rounded = Number(value.toFixed(9)); return rounded === 0 ? 0 : rounded; }
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
    return value;
  };
  const visit = (id: string, root = false): unknown => {
    const element = scene.elements[id];
    const transform = root ? multiplyTransform([size.width / sourceSize.width, 0, 0, size.height / sourceSize.height, 0, 0], element.transform) : element.transform;
    if (element.type === 'group') {
      const { childIds, ...attributes } = element;
      return { ...attributes, transform, children: childIds.map(child => visit(child)) };
    }
    return { ...element, transform };
  };
  return normalize({ name: page.name, background: page.background, size, children: page.childIds.map(id => visit(id, true)) });
}

function retainedPages(before: PosterDraftScene, after: PosterDraftScene, except: string[] = []) {
  for (const id of before.pageOrder.filter(id => !except.includes(id))) {
    assert.deepEqual(after.pages[id], before.pages[id], `Existing page ${before.pages[id].name} must stay intact`);
    for (const elementId of pageElementIds(before, id)) assert.deepEqual(after.elements[elementId], before.elements[elementId], 'Unrelated page layers must remain unchanged');
  }
  assert.deepEqual(after.assets, before.assets, 'These vector template sets must preserve existing image references');
}

/** The fixture uses the real Host and restores the incoming design when it is complete. */
export async function runTemplateSetsE2e(context: EditableComponentsE2eContext): Promise<void> {
  const { page, editor, save, snapshot, download, output, check, reload } = context;
  const root = editor.getByTestId('poster-editor'), detail = editor.getByTestId('template-detail');
  const undo = editor.getByRole('button', { name: '撤销', exact: true }), redo = editor.getByRole('button', { name: '重做', exact: true });
  const autumn = instantiateTemplate('autumn-event-kit'), studio = instantiateTemplate('studio-brand-kit'), ideas = instantiateTemplate('idea-presentation');
  const original = await snapshot(), backup = await download('poster', 'template-sets-baseline');
  // The preceding component tests intentionally leave a vector-only document.
  // Reuse the real Host export verified by the earlier editorial-photo stage.
  const photoSource = await importNativePoster(await readFile(join(output, 'photo-editorial.poster')));
  const photo = Object.values(photoSource.scene.elements).find(element => element.type === 'image' && element.assetId);
  assert(photo?.type === 'image' && photo.assetId, 'The earlier real Host photo export must supply the retention fixture');
  const photoElement = clonePoster(photo), photoId = photo.assetId, photoBytes = { [photoId]: photoSource.assets[photoId] };
  const observations: { action: string; pageNames: string[]; pageIds: string[]; elements: number }[] = [];
  const replacementPreviews: { policy: string; size: { width: number; height: number }; pixels: number[]; sha256: string }[] = [];
  const detailReachability: Awaited<ReturnType<typeof inspectTemplateDetailReachability>>[] = [];
  let blank: PosterDraftScene, inserted: PosterDraftScene, final: PosterDraftScene;

  // Separate fixtures retain real Host image bytes and isolate page-placement cases.
  function existingDesign(replaceTarget = false): PosterDraftScene {
    const fixture: PosterDraftScene = initialPosterScene();
    fixture.pageSize = clonePoster(replaceTarget ? autumn.pageSize : studio.pageSize);
    fixture.pageOrder = ['fixture-current', 'fixture-last'];
    fixture.pages = {
      'fixture-current': createPosterPage(4, { name: '已有设计', background: '#fffaf1', childIds: [replaceTarget ? 'fixture-title' : 'fixture-image'], size: fixture.pageSize }),
      'fixture-last': createPosterPage(4, { name: '保留页面', background: '#e9eeef', childIds: replaceTarget ? ['fixture-image'] : [], size: fixture.pageSize }),
    };
    fixture.elements = { 'fixture-image': { ...clonePoster(photoElement), name: '已有图片 · E2E 保留检查', width: 200, height: 200, transform: identityTransform(60, 60), opacity: 1, hidden: false, locked: false, fit: 'contain', crop: fullCrop() } };
    fixture.assets = { [photoId]: clonePoster(photoSource.scene.assets[photoId]) };
    if (replaceTarget) {
      fixture.fonts = clonePoster(BUILTIN_FONTS_V4);
      fixture.elements['fixture-title'] = migratePosterElementToV4({ ...elementBase('待替换文字 · E2E', 500, 80, 60, 300), type: 'text', text: '已有设计内容', fontId: 'noto-regular', fontSize: 36, fill: '#334455', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' });
    }
    return fixture;
  }

  async function native(name: string) { return (await importNativePoster((await download('poster', name)).bytes)).scene; }
  async function replacementPreview(policy: string, size: { width: number; height: number }) {
    await detail.getByTestId('template-replacement-size').filter({ hasText: `替换后：${size.width} × ${size.height} px` }).waitFor();
    const result = await detail.getByTestId('template-replacement-preview').locator('img').evaluate(async element => {
      const image = element as HTMLImageElement; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
      const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let colored = 0;
      for (let index = 0; index < rgba.length; index += 4) if (rgba[index + 3] && Math.min(rgba[index], rgba[index + 1], rgba[index + 2]) < 220) colored++;
      return { src: image.src, width: canvas.width, height: canvas.height, colored };
    });
    assert(Math.abs(result.width - result.height * size.width / size.height) <= 2, 'The replacement preview must use the chosen output aspect ratio');
    assert(result.colored > result.width * result.height * .01, 'The replacement preview must contain actual artwork');
    assert.match(result.src, /^data:image\/webp;base64,/);
    const bytes = Buffer.from(result.src.slice(result.src.indexOf(',') + 1), 'base64');
    await writeFile(join(output, `template-replacement-${policy}.webp`), bytes);
    replacementPreviews.push({ policy, size, pixels: [result.width, result.height], sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  async function drawn() {
    await editor.locator('.canvas-loading').waitFor({ state: 'hidden' });
    await editor.locator('.canvas-viewport canvas').first().evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await editor.locator('.canvas-error').count(), 0, 'Template pages must render without canvas errors');
  }
  async function pages(count: number) {
    await editor.locator(`.page-tabs:has(> .page-tab:nth-child(${count})):not(:has(> .page-tab:nth-child(${count + 1})))`).waitFor();
    assert.equal(await editor.locator('.page-tab').count(), count);
    await drawn();
  }
  async function importFixture(scene: PosterDraftScene, bytes: LocalAssetBytes = {}) {
    await editor.getByTestId('native-upload').setInputFiles({ name: 'template-flow-fixture.poster', mimeType: 'application/octet-stream', buffer: Buffer.from(await exportNativePoster(scene, bytes)) });
    await editor.locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(scene.elements).length}"][data-dirty="true"]`).waitFor();
    await editor.getByTestId(`page-${scene.pageOrder[0]}`).waitFor();
    await pages(scene.pageOrder.length);
  }
  async function openTemplate(id: string) {
    await editor.getByRole('button', { name: '设计', exact: true }).click();
    if (await detail.isVisible()) await editor.getByTestId('template-detail-back').click();
    await editor.getByRole('button', { name: '全部', exact: true }).click();
    const template = POSTER_TEMPLATES.find(template => template.id === id); assert(template);
    await editor.getByLabel('搜索模板', { exact: true }).fill(template.name);
    const card = editor.getByTestId(`template-${id}`);
    await card.locator('img.page-preview').waitFor({ timeout: 45000 });
    assert.match(await card.innerText(), /[34]\s*页/, 'The template card must disclose its page count');
    await card.click(); await detail.waitFor();
  }
  function observe(action: string, scene: PosterDraftScene) {
    observations.push({ action, pageNames: scene.pageOrder.map(id => scene.pages[id].name), pageIds: [...scene.pageOrder], elements: Object.keys(scene.elements).length });
  }
  async function inspectPages(scene: PosterDraftScene, ids = scene.pageOrder) {
    for (const id of ids) {
      await editor.getByTestId(`page-${id}`).click(); await drawn();
      assert(!(await editor.locator('.canvas-footer').innerText()).includes('文字溢出'), `${scene.pages[id].name} must fit its text frames`);
      assert(!(await editor.locator('.preflight').innerText()).includes('缺字：'), `${scene.pages[id].name} must use supported glyphs`);
    }
  }

  await check('Multipage template details preview each page without editing the design', async () => {
    await editor.getByTestId('native-upload').setInputFiles({ name: 'template-set-empty.poster', mimeType: 'application/octet-stream', buffer: Buffer.from(await exportNativePoster(initialPosterScene(), {})) });
    await editor.locator('[data-testid="poster-editor"][data-element-count="0"][data-dirty="true"]').waitFor();
    await save(); blank = toDraftScene(await snapshot());
    const beforeHistory = { undo: await undo.isEnabled(), redo: await redo.isEnabled() }, version = await root.getAttribute('data-version');
    await openTemplate('autumn-event-kit');
    detailReachability.push(await inspectTemplateDetailReachability(editor, 'autumn-event-kit', target => target.click()));
    const images: string[] = [];
    for (let index = 0; index < autumn.pageOrder.length; index++) {
      const preview = editor.getByTestId(`template-page-${index}`);
      await preview.scrollIntoViewIfNeeded();
      const image = preview.locator('img.page-preview'); await image.waitFor({ timeout: 45000 });
      images.push((await image.getAttribute('src'))!);
      await preview.click(); assert.equal(await preview.getAttribute('aria-pressed'), 'true');
    }
    assert.equal(new Set(images).size, autumn.pageOrder.length, 'Template detail thumbnails must show genuinely different page layouts');
    await editor.getByLabel('搜索模板', { exact: true }).fill('工作室品牌提案');
    await detail.waitFor({ state: 'hidden' });
    await editor.getByTestId('template-studio-brand-kit').click(); await detail.waitFor();
    await editor.getByRole('button', { name: '多页套装', exact: true }).click();
    await detail.waitFor({ state: 'hidden' });
    await editor.getByLabel('搜索模板', { exact: true }).fill('');
    const allSets = POSTER_TEMPLATES.filter(template => instantiateTemplate(template.id).pageOrder.length > 1);
    assert.equal(allSets.length, 6);
    assert.equal(await editor.locator('.design-template').count(), allSets.length);
    for (const template of allSets) assert.equal(await editor.getByTestId(`template-${template.id}`).count(), 1, `${template.name} must appear in the multi-page category`);
    await editor.getByLabel('搜索模板', { exact: true }).fill('慢慢风味');
    assert.equal(await editor.locator('.design-template').count(), 1, 'Search must still narrow the multi-page category');
    assert.equal(await editor.getByTestId('template-slow-coffee-set').count(), 1);
    await openTemplate('autumn-event-kit');
    assert.equal(await root.getAttribute('data-dirty'), 'false'); assert.equal(await root.getAttribute('data-version'), version);
    assert.deepEqual({ undo: await undo.isEnabled(), redo: await redo.isEnabled() }, beforeHistory, 'Browsing a template set must not add Undo entries');
    assert.deepEqual(await native('template-set-browsing'), blank);
    await detail.screenshot({ path: join(output, 'template-set-detail.png') });
  });

  await check('Template page choices and actions fit a narrow real Host iframe', async () => {
    const embedded = page.locator('iframe[title="当前版本 · 文档视图"]'), originalStyle = await embedded.getAttribute('style');
    await embedded.evaluate(element => { element.style.width = '390px'; element.style.height = '844px'; element.style.minHeight = '0'; });
    try {
      const actions = detail.locator('.template-detail-actions'); await actions.scrollIntoViewIfNeeded();
      const geometry = await actions.evaluate(element => {
        const box = element.getBoundingClientRect(), panel = element.closest('.resources')!.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, panelX: panel.x, panelRight: panel.right, viewportWidth: innerWidth, viewportHeight: innerHeight, scrollWidth: document.documentElement.scrollWidth };
      });
      assert.equal(geometry.viewportWidth, 390);
      assert(geometry.panelX >= 0 && geometry.panelRight <= geometry.viewportWidth + 1, 'Template panel must stay within the narrow iframe');
      assert(geometry.x >= 0 && geometry.y >= 0 && geometry.x + geometry.width <= geometry.viewportWidth + 1 && geometry.y + geometry.height <= geometry.viewportHeight + 1, `All template action buttons must be reachable inside the narrow viewport: ${JSON.stringify(geometry)}`);
      assert(geometry.scrollWidth <= geometry.viewportWidth + 1, 'Template details must not cause horizontal page scrolling');
      await embedded.screenshot({ path: join(output, 'template-set-narrow.png') });
      assert.equal(await root.getAttribute('data-dirty'), 'false', 'Responsive template navigation must preserve the saved blank design');
    } finally { await embedded.evaluate((element, style) => { if (style === null) element.removeAttribute('style'); else element.setAttribute('style', style); }, originalStyle); }
    // Compact layout closes the inspector while resources are active. Restore
    // desktop inspection before checking the inserted pages and their fonts.
    await editor.locator('[data-testid="poster-editor"]:not(.compact-layout)').waitFor();
    await editor.getByRole('button', { name: '进入属性', exact: true }).click();
    await editor.locator('.properties').waitFor({ state: 'visible' });
    assert.equal(await root.getAttribute('data-dirty'), 'false', 'Restoring desktop inspection must preserve the saved blank design');
  });

  await check('An entire template set fills an empty design in one undoable action', async () => {
    await editor.getByTestId('template-insert-all').click(); await pages(autumn.pageOrder.length);
    inserted = await native('template-set-inserted');
    assert.deepEqual(inserted.pageSize, blank.pageSize, 'The empty v3 design keeps its new-page default while inserted pages adopt source sizes');
    assert.equal(new Set(inserted.pageOrder).size, autumn.pageOrder.length);
    inserted.pageOrder.forEach((id, index) => assert.deepEqual(appearance(inserted, id), appearance(autumn, autumn.pageOrder[index]), 'All pages must retain their editable layout and source order'));
    const pageLayerIds = inserted.pageOrder.flatMap(id => pageElementIds(inserted, id));
    assert.equal(new Set(pageLayerIds).size, pageLayerIds.length, 'Each template page must own independent layer IDs');
    await undo.click(); await pages(1); assert.deepEqual(await native('template-set-undone'), blank, 'One Undo must remove the complete set');
    await redo.click(); await pages(autumn.pageOrder.length); assert.deepEqual(await native('template-set-redone'), inserted, 'Redo must restore the same page and layer IDs');
    await inspectPages(inserted); await save();
    assert.deepEqual(toDraftScene(await snapshot()), inserted);
    observe('insert-all-into-blank', inserted);
    await page.screenshot({ path: join(output, 'template-set-pages.png'), fullPage: true });
  });

  await check('Adding a template set between existing pages preserves real Host image content', async () => {
    const existing = existingDesign(); await importFixture(existing, photoBytes); await save();
    const savedBefore = await snapshot(), before = toDraftScene(savedBefore), anchor = before.pageOrder[0];
    assert(Object.keys(studio.elements).length + Object.keys(before.elements).length <= POSTER_LIMITS.elements, 'The full studio set and minimal existing image must fit the product limit');
    await editor.getByTestId(`page-${anchor}`).click(); await openTemplate('studio-brand-kit');
    await editor.getByTestId('template-insert-all').click(); await pages(before.pageOrder.length + studio.pageOrder.length);
    const expanded = await native('template-set-combined'), added = expanded.pageOrder.filter(id => !before.pageOrder.includes(id));
    assert.equal(added.length, studio.pageOrder.length);
    assert.deepEqual(expanded.pageOrder, [anchor, ...added, before.pageOrder[1]]);
    retainedPages(before, expanded); assert.deepEqual(expanded.pageSize, before.pageSize);
    added.forEach((id, index) => assert.deepEqual(appearance(expanded, id), appearance(studio, studio.pageOrder[index]), 'Inserted pages must retain their source size and complete editable layout'));
    await undo.click(); await pages(before.pageOrder.length); assert.deepEqual(await native('template-set-existing-undone'), before, 'One Undo must restore both existing pages and the image reference');
    await redo.click(); await pages(expanded.pageOrder.length); assert.deepEqual(await native('template-set-existing-redone'), expanded);
    await inspectPages(expanded, added); await save();
    assert.deepEqual((await snapshot()).assets, savedBefore.assets, 'Adding a full set must preserve the existing real SBlob identity');
    await reload();
    assert.deepEqual(toDraftScene(await snapshot()), expanded, 'The inserted template set and existing pages must survive a real Host reload');
    const exported = await importNativePoster((await download('poster', 'template-set-existing-image')).bytes);
    assert.deepEqual(exported.assets[photoId], photoSource.assets[photoId], 'The inserted set must retain the exact preexisting image bytes');
    observe('insert-all-after-current', expanded);
  });

  await check('A selected template page can replace the current page or be inserted independently', async () => {
    const existing = existingDesign(true); await importFixture(existing, photoBytes); await save();
    const savedBefore = await snapshot(), before = toDraftScene(savedBefore), target = before.pageOrder[0];
    await editor.getByTestId(`page-${target}`).click(); await openTemplate('idea-presentation');
    await editor.getByTestId('template-page-1').click();
    await editor.getByTestId('template-replace-page').click();
    await editor.locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor(); await drawn();
    // Native download observes the draft, independent of any formal Host commit.
    const replaced = await native('template-set-selected-replacement');
    assert.deepEqual(replaced.pageOrder, before.pageOrder); retainedPages(before, replaced, [target]);
    assert.deepEqual(appearance(replaced, target), appearance(ideas, ideas.pageOrder[1]), 'The chosen second page must use its source size and content');
    assert.deepEqual(replaced.pageSize, before.pageSize, 'Adopting source size must preserve the new-page default');
    await undo.click(); await drawn(); assert.deepEqual(await native('template-set-replacement-undone'), before);
    await redo.click(); await drawn(); assert.deepEqual(await native('template-set-replacement-redone'), replaced);
    await openTemplate('idea-presentation'); await editor.getByTestId('template-page-2').click();
    await editor.getByTestId('template-insert-page').click(); await pages(replaced.pageOrder.length + 1);
    final = await native('template-set-selected-insertion');
    const added = final.pageOrder.filter(id => !replaced.pageOrder.includes(id)); assert.equal(added.length, 1);
    assert.deepEqual(final.pageOrder, [target, added[0], ...replaced.pageOrder.slice(1)]); retainedPages(replaced, final);
    assert.deepEqual(appearance(final, added[0]), appearance(ideas, ideas.pageOrder[2]));
    await inspectPages(final); await save(); await reload();
    assert.deepEqual(toDraftScene(await snapshot()), final, 'Selected pages and their independent layers must survive save and reopen');
    assert.deepEqual((await snapshot()).assets, savedBefore.assets, 'Page replacement must preserve the real image on the unrelated page');
    const exported = await importNativePoster((await download('poster', 'template-set-reopened')).bytes);
    assert.deepEqual(exported.scene, final, '.poster export must preserve every page and its order');
    assert.deepEqual(exported.assets[photoId], photoSource.assets[photoId], 'Page operations must preserve exact image bytes across Host save and reopen');
    observe('replace-selected-and-insert-selected', final);
  });

  await check('M3 template fit-current uses centered uniform scaling and survives one Undo and Host reopen', async () => {
    const existing = existingDesign(true); await importFixture(existing, photoBytes); await save();
    const before = toDraftScene(await snapshot()), target = before.pageOrder[0], sourceId = ideas.pageOrder[1];
    const sourceSize = effectivePageSize(ideas, sourceId), targetSize = effectivePageSize(before, target);
    assert.notDeepEqual(sourceSize, targetSize, 'The replacement fixture must exercise different source and target aspect ratios');
    await editor.getByTestId(`page-${target}`).click(); await openTemplate('idea-presentation');
    await editor.getByTestId('template-page-1').click();
    await editor.getByLabel('模板替换尺寸策略', { exact: true }).selectOption('adopt-source');
    await replacementPreview('adopt-source', sourceSize);
    await editor.getByLabel('模板替换尺寸策略', { exact: true }).selectOption('fit-current');
    await replacementPreview('fit-current', targetSize);
    assert.notEqual(replacementPreviews[0].sha256, replacementPreviews[1].sha256, 'Choosing fit-current must render the actual fitted result');
    await detail.screenshot({ path: join(output, 'template-replacement-fit-current.png') });
    await editor.getByTestId('template-replace-page').click();
    await editor.locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor(); await drawn();
    const fitted = await native('template-fit-current');
    const expected = clonePoster(ideas), ratio = Math.min(targetSize.width / sourceSize.width, targetSize.height / sourceSize.height);
    expected.pages[sourceId] = createPosterPage(4, { ...expected.pages[sourceId], size: targetSize });
    for (const id of expected.pages[sourceId].childIds) expected.elements[id].transform = multiplyTransform([ratio, 0, 0, ratio, (targetSize.width - sourceSize.width * ratio) / 2, (targetSize.height - sourceSize.height * ratio) / 2], expected.elements[id].transform);
    assert.deepEqual(appearance(fitted, target), appearance(expected, sourceId));
    assert.deepEqual(fitted.pageSize, before.pageSize); retainedPages(before, fitted, [target]);
    await undo.click(); await drawn(); assert.deepEqual(await native('template-fit-undone'), before);
    await redo.click(); await drawn(); assert.deepEqual(await native('template-fit-redone'), fitted);
    await save(); await reload(); assert.deepEqual(toDraftScene(await snapshot()), fitted);
    const exported = await importNativePoster((await download('poster', 'template-fit-reopened')).bytes);
    assert.deepEqual(exported.scene, fitted); assert.deepEqual(exported.assets[photoId], photoBytes[photoId]);
    observe('fit-current-reopen', fitted);
    final = fitted;
  });

  await check('An oversized template-set insertion preserves the draft and adds no Undo entry', async () => {
    const crowded = initialPosterScene(), needed = POSTER_LIMITS.elements - Object.keys(ideas.elements).length + 1;
    assert(needed >= 1 && needed <= POSTER_LIMITS.elements, 'The capacity fixture must be a valid existing design');
    for (let index = 0; index < needed; index++) {
      const id = `budget-element-${index}`;
      crowded.elements[id] = { ...elementBase('容量检查 · E2E', 20, 20, 40 + index % 20 * 25, 40 + Math.floor(index / 20) * 25), type: 'shape', kind: 'rect', fill: '#334455', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0, blendMode:'normal' };
      crowded.pages[crowded.pageOrder[0]].childIds.push(id);
    }
    await importFixture(crowded); const before = await native('template-set-capacity-before');
    const version = await root.getAttribute('data-version'), history = { undo: await undo.isEnabled(), redo: await redo.isEnabled() };
    await openTemplate('idea-presentation'); await editor.getByTestId('template-insert-all').click();
    await editor.locator('.notice').filter({ hasText: '模板超出元素预算' }).waitFor();
    assert.deepEqual(await native('template-set-capacity-refused'), before, 'Capacity refusal must keep every existing draft element');
    assert.equal(await root.getAttribute('data-version'), version); assert.equal(await root.getAttribute('data-dirty'), 'true');
    assert.deepEqual({ undo: await undo.isEnabled(), redo: await redo.isEnabled() }, history, 'A rejected insertion must not change history');
    await undo.click(); await pages(final.pageOrder.length);
    assert.deepEqual(await native('template-set-capacity-restored'), final, 'One Undo must undo only the explicit fixture import');
    assert.equal(await root.getAttribute('data-dirty'), 'false');
    observe('over-budget-refused', before);
  });

  await check('Every page of the presentation template set renders with complete fonts and fitting text', async () => {
    const empty = initialPosterScene(); await importFixture(empty);
    await openTemplate('idea-presentation');
    await editor.getByTestId('template-insert-all').click(); await pages(ideas.pageOrder.length);
    const allIdeas = await native('template-set-full-presentation'), added = allIdeas.pageOrder;
    assert.equal(added.length, ideas.pageOrder.length); assert.deepEqual(allIdeas.pageSize, empty.pageSize);
    added.forEach((id, index) => assert.deepEqual(appearance(allIdeas, id), appearance(ideas, ideas.pageOrder[index])));
    await inspectPages(allIdeas, added);
    for (let index = 0; index < added.length; index++) {
      await editor.getByTestId(`page-${added[index]}`).click(); await drawn();
      await download('png', `template-set-presentation-${index + 1}`);
    }
    await page.screenshot({ path: join(output, 'template-set-presentation.png'), fullPage: true });
    await undo.click(); await pages(1); assert.deepEqual(await native('template-set-presentation-undone'), empty, 'The complete presentation must undo in one step');
    await undo.click(); await pages(final.pageOrder.length);
    assert.deepEqual(await native('template-set-presentation-restored'), final, 'Undoing the temporary import must restore the saved design and image');
    assert.equal(await root.getAttribute('data-dirty'), 'false');
  });

  await check('Multipage template designs export all pages to PDF and preserve the previous design', async () => {
    await editor.getByLabel('导出格式', { exact: true }).selectOption('pdf');
    await editor.getByRole('button', { name: '导出设置', exact: true }).click();
    const settings = editor.getByRole('dialog', { name: '导出设置', exact: true });
    await settings.getByLabel('导出页面', { exact: true }).selectOption('all');
    await settings.getByRole('button', { name: '完成设置', exact: true }).click();
    const pdf = await download('pdf', 'template-set-all-pages'), inspection = await inspectPdf(pdf.path);
    assert.equal(inspection.pages.length, final.pageOrder.length); assert(inspection.counts.pathCommands > 0);
    const rendered = await renderPdf(pdf.path); assert.equal(rendered.length, final.pageOrder.length);
    for (const [index, item] of rendered.entries()) {
      const size = effectivePageSize(final, final.pageOrder[index]), bytes = Buffer.from(item.bytes);
      assert.equal(bytes.readUInt32BE(16), size.width); assert.equal(bytes.readUInt32BE(20), size.height);
    }
    await editor.getByRole('button', { name: '导出设置', exact: true }).click();
    await settings.getByLabel('导出页面', { exact: true }).selectOption('default');
    await settings.getByRole('button', { name: '完成设置', exact: true }).click();
    await editor.getByTestId('native-upload').setInputFiles(backup.path);
    await editor.locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor(); await save();
    assert.deepEqual(await snapshot(), original, 'Template flow verification must restore the original saved design and real image blobs');
    await writeFile(join(output, 'template-sets.json'), JSON.stringify({ observations, replacementPreviews, detailReachability, pdfPages: final.pageOrder.length, restoredBaseline: true }, null, 2) + '\n');
  });
}
