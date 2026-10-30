import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { importNativePoster, worldTransform, type PosterSnapshot } from '@unidocs/doctype-poster';
import type { FrameLocator, Locator, Page } from 'playwright';

export interface M7CanvasGesturesOptions {
  page: Page; editor: FrameLocator; output: string;
  check(name: string, work: () => Promise<void>): Promise<void>;
  download(format: 'poster' | 'png', name: string): Promise<{ bytes: Buffer; path: string }>;
  save(): Promise<void>; snapshot(): Promise<PosterSnapshot>; selectLayer(id: string): Promise<void>;
}
type Contact = { id: number; x: number; y: number };

/** Shared with the component regression so the matrix's exact event sequence is
 * tested against real Konva, including its compatibility event cleanup. */
export async function dispatchCanvasTouch(viewport: Locator, kind: 'start' | 'move' | 'end' | 'cancel', active: Contact[], changed: Contact[]): Promise<void> {
  await viewport.evaluate((element, payload) => {
    const target = element.querySelector('.konvajs-content canvas'); if (!target) throw new Error('No live Canvas target');
    const pointerType = { start: 'pointerdown', move: 'pointermove', end: 'pointerup', cancel: 'pointercancel' }[payload.kind];
    for (const point of payload.changed) target.dispatchEvent(new PointerEvent(pointerType, { bubbles: true, cancelable: true, pointerId: point.id, pointerType: 'touch', isPrimary: point.id === 101, button: 0, buttons: payload.kind === 'end' || payload.kind === 'cancel' ? 0 : 1, clientX: point.x, clientY: point.y }));
    // Some engines do not expose a constructible Touch. Konva reads the public
    // TouchEvent fields, so provide the exact field shape and label the input.
    const touches = (points: Contact[]) => points.map(point => ({ identifier: point.id, target, clientX: point.x, clientY: point.y, pageX: point.x + scrollX, pageY: point.y + scrollY, screenX: point.x, screenY: point.y }));
    const event = new Event(`touch${payload.kind}`, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { touches: { value: touches(payload.active) }, targetTouches: { value: touches(payload.active) }, changedTouches: { value: touches(payload.changed) }, shiftKey: { value: false }, altKey: { value: false } }); target.dispatchEvent(event);
  }, { kind, active, changed });
  await viewport.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

/** Cross-engine handler integration in the actual opaque-origin View. These are
 * explicitly untrusted synthetic pointer/touch compatibility events. Chromium's
 * trusted CDP sequences are additionally covered in viewport-gestures-browser;
 * neither kind is evidence for a physical phone's gesture/IME behavior. */
export async function runM7CanvasGestures(options: M7CanvasGesturesOptions): Promise<{ mechanism: string; cases: { id: string; passed: boolean }[] }> {
  const { page, editor, output, check, download, save, snapshot, selectLayer } = options;
  const directory = join(output, 'm7-canvas-gestures'); await mkdir(directory, { recursive: true });
  const viewport = editor.locator('.canvas-viewport'), root = editor.getByTestId('poster-editor'), cases: { id: string; passed: boolean }[] = [];
  const observations: Record<string, unknown> = {}, mechanism = 'synthetic PointerEvent plus touch compatibility events in the real Host View; no physical-device claim';
  const drawn = () => viewport.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const camera = () => viewport.evaluate(element => ({ x: Number(element.getAttribute('data-camera-x')), y: Number(element.getAttribute('data-camera-y')), zoom: Number(element.getAttribute('data-camera-zoom')) }));
  const state = async () => ({ ...await root.evaluate(element => ({ dirty: element.getAttribute('data-dirty'), version: element.getAttribute('data-version'), elements: element.getAttribute('data-element-count') })), undo: await editor.getByRole('button', { name: '撤销', exact: true }).isEnabled(), redo: await editor.getByRole('button', { name: '重做', exact: true }).isEnabled() });
  const record = async (id: string, work: () => Promise<void>) => { await check(id, work); cases.push({ id, passed: true }); };
  const native = async (name: string) => { const result = await download('poster', name); await writeFile(join(directory, `${name}.poster`), result.bytes); return importNativePoster(result.bytes); };
  const closePanels = async () => {
    for (const label of ['收起属性面板', '收起素材面板']) { const button = editor.getByRole('button', { name: label, exact: true }); if (await button.isVisible()) await button.tap(); }
    await viewport.locator('canvas').first().waitFor({ state: 'visible' });
    await drawn();
  };
  const send = (kind: 'start' | 'move' | 'end' | 'cancel', active: Contact[], changed: Contact[]) => dispatchCanvasTouch(viewport, kind, active, changed);
  await save(); const formal = await snapshot();
  const firstPage = formal.pages[formal.pageOrder[0]], id = firstPage.childIds.find(id => { const element = formal.elements[id]; return !element.hidden && !element.locked && element.type !== 'group' && element.width > 30 && element.height > 20; });
  assert(id, 'Gesture regression requires an editable root layer in the real design');
  await selectLayer(id); await closePanels(); await editor.getByRole('button', { name: '适合页面', exact: true }).tap(); await drawn();
  const baseline = await native('before-navigation'), baselineState = await state(), beforePng = (await download('png', 'before-navigation')).bytes; await writeFile(join(directory, 'before-navigation.png'), beforePng);
  const pointFor = async () => {
    const element = formal.elements[id], matrix = worldTransform(formal, id), x = matrix[0] * element.width / 2 + matrix[2] * element.height / 2 + matrix[4], y = matrix[1] * element.width / 2 + matrix[3] * element.height / 2 + matrix[5];
    return viewport.evaluate((element, point) => { const rect = element.getBoundingClientRect(), zoom = Number(element.getAttribute('data-camera-zoom')); return { id: 101, x: rect.x + Number(element.getAttribute('data-camera-x')) + point.x * zoom, y: rect.y + Number(element.getAttribute('data-camera-y')) + point.y * zoom }; }, { x, y });
  };
  await record('m7-two-finger-cancel-and-drain', async () => {
    const first = await pointFor(), moved = { ...first, x: first.x + 14 }, second = { id: 102, x: first.x + 64, y: first.y };
    await send('start', [first], [first]); await send('move', [moved], [moved]);
    const before = await camera(); await send('start', [moved, second], [second]);
    const spread = [{ ...moved, x: moved.x - 8, y: moved.y + 8 }, { ...second, x: second.x + 12, y: second.y + 8 }]; await send('move', spread, spread);
    const after = await camera(); assert(after.zoom > before.zoom, 'The second finger must transfer to camera scaling');
    await send('end', [spread[0]], [spread[1]]); const draining = await camera(); const tail = { ...spread[0], x: spread[0].x + 25 }; await send('move', [tail], [tail]); assert.deepEqual(await camera(), draining, 'The surviving finger must drain without a new edit or pan'); await send('end', [], [tail]);
    assert.deepEqual(await state(), baselineState, 'Canceled previews and navigation must not create dirty/history/version changes'); assert.deepEqual(await native('after-pinch'), baseline, 'Canceled element previews must preserve the real native content and resource bytes'); observations.pinch = { before, after, draining };
  });
  await record('m7-third-finger-and-cancel', async () => {
    const rect = await viewport.evaluate(element => { const rect = element.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; });
    const first = { id: 101, x: rect.x + rect.width * .35, y: rect.y + rect.height * .5 }, second = { id: 102, x: first.x + 50, y: first.y }, third = { id: 103, x: first.x + 25, y: first.y + 25 };
    await send('start', [first], [first]); await send('start', [first, second], [second]); await send('start', [first, second, third], [third]); const before = await camera();
    const moved = [first, second, third].map(point => ({ ...point, x: point.x + 20 })); await send('move', moved, moved); assert.deepEqual(await camera(), before, 'A third finger ends navigation and drains the whole gesture'); await send('cancel', [], moved);
    assert.deepEqual(await state(), baselineState); assert.deepEqual(await native('after-cancel'), baseline);
    const png = (await download('png', 'after-navigation')).bytes; await writeFile(join(directory, 'after-navigation.png'), png); assert.deepEqual(png, beforePng, 'Camera navigation must not change exported page pixels');
  });
  await record('m7-fresh-touch-commit-and-one-undo', async () => {
    await editor.getByRole('button', { name: '适合页面', exact: true }).tap(); await drawn(); const first = await pointFor(), moved = { ...first, x: first.x + 24 };
    await send('start', [first], [first]); await send('move', [moved], [moved]); await send('end', [], [moved]);
    const changed = await native('single-touch-edit'); assert.notDeepEqual(changed.scene, baseline.scene, 'A fresh single-touch drag after cancellation must still edit');
    await editor.getByRole('button', { name: '撤销', exact: true }).tap(); await drawn(); assert.deepEqual(await native('single-touch-undone'), baseline, 'One Undo must restore the whole normal drag');
  });
  await page.screenshot({ path: join(directory, 'gesture-workspace.png'), fullPage: true });
  await writeFile(join(directory, 'gestures.json'), JSON.stringify({ mechanism, cases, observations, physicalDeviceVerified: false }, null, 2));
  return { mechanism, cases };
}
