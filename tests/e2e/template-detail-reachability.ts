import assert from 'node:assert/strict';
import { effectivePageSize, instantiateTemplate, POSTER_TEMPLATES } from '@unidocs/doctype-poster';
import type { FrameLocator, Locator } from 'playwright';

/** Inspect a real Host View's open detail panel without applying its template. */
export async function inspectTemplateDetailReachability(
  editor: FrameLocator,
  templateId: string,
  activate: (target: Locator) => Promise<void>,
) {
  const template = POSTER_TEMPLATES.find(item => item.id === templateId); assert(template);
  const scene = instantiateTemplate(templateId), count = scene.pageOrder.length;
  const detail = editor.getByTestId('template-detail'), root = editor.getByTestId('poster-editor');
  const before = { version: await root.getAttribute('data-version'), dirty: await root.getAttribute('data-dirty'),
    undo: await editor.getByRole('button', { name: '撤销', exact: true }).isEnabled(),
    redo: await editor.getByRole('button', { name: '重做', exact: true }).isEnabled() };
  await detail.getByRole('heading', { name: template.name, exact: true }).waitFor();
  assert.equal((await detail.locator('.template-description').innerText()).trim(), template.description);
  assert.equal((await detail.locator('.template-detail-meta').innerText()).includes(`${count} 页`), true);
  assert.equal(await detail.locator('.template-page-choice').count(), count > 1 ? count : 0);

  const measurements: { role: string; top: number; bottom: number; panelTop: number; panelBottom: number; scrollTop: number; panelHeight: number }[] = [];
  async function reachable(target: Locator, role: string) {
    // Native scrolling followed by hit testing catches clipped content and
    // sticky actions covering a control, even when isVisible() is true.
    await target.scrollIntoViewIfNeeded();
    const result = await target.evaluate(element => {
      const box = element.getBoundingClientRect(), panel = element.closest<HTMLElement>('.resources')!;
      const panelBox = panel.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { top: box.top, bottom: box.bottom, left: box.left, right: box.right,
        panelTop: panelBox.top, panelBottom: panelBox.bottom, panelHeight: panel.clientHeight, scrollTop: panel.scrollTop,
        width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth,
        hit: !!hit && (element === hit || element.contains(hit)) };
    });
    assert(result.top >= Math.max(0, result.panelTop) - 1 && result.bottom <= Math.min(result.height, result.panelBottom) + 1,
      `${role} must be fully reachable inside the scrolling template panel: ${JSON.stringify(result)}`);
    assert(result.left >= -1 && result.right <= result.width + 1 && result.scrollWidth <= result.width + 1,
      `${role} must not require horizontal page scrolling`);
    assert(result.hit, `${role} must receive input without an overlay intercepting it`);
    measurements.push({ role, top: result.top, bottom: result.bottom, panelTop: result.panelTop,
      panelBottom: result.panelBottom, scrollTop: result.scrollTop, panelHeight: result.panelHeight });
  }
  await reachable(detail.locator('.template-description'), 'description');
  await reachable(detail.locator('.template-detail-meta'), 'page-count-and-dimensions');
  for (const index of count > 1 ? [count - 1, 0] : [0]) {
    if (count > 1) {
      const choice = detail.getByTestId(`template-page-${index}`);
      // PagePreview schedules its bitmap only after entering the scroll viewport.
      await choice.scrollIntoViewIfNeeded();
      await choice.locator('img.page-preview').waitFor({ timeout: 45_000 });
      await reachable(choice, `page-${index + 1}`); await activate(choice);
      assert.equal(await choice.getAttribute('aria-pressed'), 'true');
    }
    const pageId = scene.pageOrder[index], size = effectivePageSize(scene, pageId);
    await detail.locator('.template-page-caption').filter({ hasText: `${index + 1} / ${count} · ${scene.pages[pageId].name}` }).waitFor();
    assert((await detail.locator('.template-detail-meta').innerText()).includes(`${size.width} × ${size.height} px`));
    const image = detail.locator('.template-selected-preview img.page-preview');
    await image.waitFor({ timeout: 45_000 });
    const decoded = await image.evaluate(async element => { const image = element as HTMLImageElement; await image.decode(); return image.naturalWidth > 0 && image.naturalHeight > 0; });
    assert(decoded, 'Template preview must decode before its action is checked');
  }
  const actions = detail.locator('.template-detail-actions');
  assert.equal(await actions.evaluate(element => getComputedStyle(element).position), 'sticky');
  for (const id of [...(count > 1 ? ['template-insert-all'] : []), 'template-replace-page', 'template-insert-page']) {
    const button = detail.getByTestId(id); await button.waitFor();
    assert(await button.isEnabled(), `${id} must be enabled after its preview is ready`);
    await reachable(button, id);
  }
  const scroll = await detail.evaluate(element => {
    const panel = element.closest<HTMLElement>('.resources')!;
    return { clientHeight: panel.clientHeight, scrollHeight: panel.scrollHeight };
  });
  if (scroll.scrollHeight > scroll.clientHeight + 1) {
    assert(Math.max(...measurements.map(item => item.scrollTop)) > Math.min(...measurements.map(item => item.scrollTop)),
      'Inspection must actually scroll through the overflowing template details');
  }
  assert.deepEqual({ version: await root.getAttribute('data-version'), dirty: await root.getAttribute('data-dirty'),
    undo: await editor.getByRole('button', { name: '撤销', exact: true }).isEnabled(),
    redo: await editor.getByRole('button', { name: '重做', exact: true }).isEnabled() }, before,
  'Detail browsing must preserve saved version, dirty state and history');
  return { templateId, pageCount: count, scroll, measurements };
}
