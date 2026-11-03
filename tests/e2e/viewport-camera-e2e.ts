import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { effectivePageSize, importNativePoster } from '@unidocs/doctype-poster';
import type { EditableComponentsE2eContext } from './editable-components-e2e.ts';

type Camera = { x: number; y: number; zoom: number };
type Point = { x: number; y: number };
function near(actual: number, expected: number, description: string, tolerance = .5) {
  assert(Math.abs(actual - expected) <= tolerance, `${description}: expected ${expected}, got ${actual}`);
}

/** Observe only UI state; all camera changes below use real keyboard, mouse and wheel input. */
export async function runViewportCameraE2e(context: EditableComponentsE2eContext): Promise<void> {
  const { page, editor, save, snapshot, download, selectLayer, output, check } = context;
  const viewport = editor.locator('.canvas-viewport'), board = editor.locator('.page-wrap'), root = editor.getByTestId('poster-editor');
  const hand = editor.getByRole('button', { name: '平移画布', exact: true });
  const undo = editor.getByRole('button', { name: '撤销', exact: true }), redo = editor.getByRole('button', { name: '重做', exact: true });
  const fit = editor.getByRole('button', { name: '适合页面', exact: true });
  const observations: { gesture: string; camera: Camera }[] = [];
  async function drawn() {
    await viewport.locator('canvas').first().waitFor();
    await viewport.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await editor.locator('.canvas-error').count(), 0, 'Camera gestures must not cause canvas errors');
  }
  async function camera(): Promise<Camera> {
    return viewport.evaluate(element => {
      const read = (name: string) => { const raw = element.getAttribute(`data-camera-${name}`); if (raw === null || !Number.isFinite(Number(raw))) throw new Error(`Missing camera ${name} observation`); return Number(raw); };
      return { x: read('x'), y: read('y'), zoom: read('zoom') };
    });
  }
  async function changedCamera(before: Camera, gesture: string): Promise<Camera> {
    // Wheel input can be dispatched after mouse.wheel resolves; wait on observed state, not a fixed sleep.
    const next = await viewport.evaluate(async (element, previous) => {
      const deadline = performance.now() + 3000;
      while (performance.now() < deadline) {
        const next = { x: Number(element.getAttribute('data-camera-x')), y: Number(element.getAttribute('data-camera-y')), zoom: Number(element.getAttribute('data-camera-zoom')) };
        if (next.x !== previous.x || next.y !== previous.y || next.zoom !== previous.zoom) return next;
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      }
      throw new Error('Camera did not respond to the real input gesture');
    }, before);
    await drawn(); observations.push({ gesture, camera: next }); return next;
  }
  async function documentState() {
    return root.evaluate(element => ({ dirty: element.getAttribute('data-dirty'), version: element.getAttribute('data-version'), elements: element.getAttribute('data-element-count') }));
  }
  async function historyState() { return { undo: await undo.isEnabled(), redo: await redo.isEnabled() }; }
  async function fitBoard() {
    await fit.click(); await drawn();
    const surface = await viewport.boundingBox(), artboard = await board.boundingBox(); assert(surface && artboard);
    assert(artboard.width <= surface.width + 2 && artboard.height <= surface.height + 2, 'Fit must bring the complete fixed artboard back into view');
    near(artboard.x + artboard.width / 2, surface.x + surface.width / 2, 'Fit horizontally centers the artboard', 2);
    near(artboard.y + artboard.height / 2, surface.y + surface.height / 2, 'Fit vertically centers the artboard', 2);
    return camera();
  }
  async function blankPoint(): Promise<Point> {
    const surface = await viewport.boundingBox(), artboard = await board.boundingBox(); assert(surface && artboard);
    const candidates = [
      { x: surface.x + 12, y: surface.y + 12 }, { x: surface.x + surface.width - 12, y: surface.y + 12 },
      { x: surface.x + 12, y: surface.y + surface.height - 12 }, { x: surface.x + surface.width - 12, y: surface.y + surface.height - 12 },
    ];
    const point = candidates.find(p => p.x < artboard.x || p.x > artboard.x + artboard.width || p.y < artboard.y || p.y > artboard.y + artboard.height);
    assert(point, 'Fit must leave a workspace margin for a background drag'); return point;
  }
  async function contentPoint(): Promise<Point> {
    const artboard = await board.boundingBox(), surface = await viewport.boundingBox(); assert(artboard && surface);
    const x = artboard.x + artboard.width * .43, y = artboard.y + artboard.height * .3;
    assert(x > surface.x && x < surface.x + surface.width && y > surface.y && y < surface.y + surface.height, 'Test content point must be visible');
    return { x, y };
  }
  async function drag(from: Point, dx: number, dy: number, button: 'left' | 'middle' = 'left') {
    await page.mouse.move(from.x, from.y); await page.mouse.down({ button });
    try { await page.mouse.move(from.x + dx, from.y + dy, { steps: 12 }); }
    finally { await page.mouse.up({ button }); }
  }
  async function panWith(gesture: string, action: () => Promise<void>, dx: number, dy: number) {
    const before = await camera(); await action(); const after = await changedCamera(before, gesture);
    near(after.x - before.x, dx, `${gesture} X translation`, 1); near(after.y - before.y, dy, `${gesture} Y translation`, 1);
    near(after.zoom, before.zoom, `${gesture} must retain zoom`, 1e-9); await unchanged();
  }
  async function native(name: string) { return importNativePoster((await download('poster', name)).bytes); }
  async function unchanged() {
    assert.deepEqual(await documentState(), initialState, 'View gestures must not change dirty state, version or element count');
    assert.deepEqual(await historyState(), initialHistory, 'View gestures must retain Undo/Redo availability');
  }

  const original = await snapshot(), originalState = await documentState();
  assert.equal(originalState.dirty, 'false', 'Camera checks start from a saved design');
  const fixtureEntry = Object.entries(original.elements).find(([, element]) => element.type === 'text' && !element.locked && !element.hidden);
  assert(fixtureEntry, 'Camera checks need one editable text layer for an independent history fixture');
  const fixture = { id: fixtureEntry[0], x: fixtureEntry[1].transform[4] };
  let saved: typeof original, initialState: Awaited<ReturnType<typeof documentState>>, initialHistory: Awaited<ReturnType<typeof historyState>>;
  let savedNative: Awaited<ReturnType<typeof importNativePoster>>, expectedUndo: Awaited<ReturnType<typeof importNativePoster>>, beforePng: Buffer;
  let backingStores: { width: number; height: number; cssWidth: number; cssHeight: number; viewportWidth: number; viewportHeight: number; dpr: number }[] = [];

  await check('Space-drag and middle-button drag pan the workspace without editing the poster', async () => {
    // Establish a real, saved UI edit so history assertions do not depend on a previous test.
    await selectLayer(fixture.id); const x = editor.getByLabel('X', { exact: true });
    await x.fill(String(fixture.x + 10)); await x.blur(); await save();
    saved = await snapshot(); initialState = await documentState(); initialHistory = await historyState();
    assert.equal(saved.elements[fixture.id]!.transform[4], fixture.x + 10);
    assert.equal(initialState.dirty, 'false'); assert(initialHistory.undo, 'The saved fixture must provide a real Undo entry');
    await fitBoard(); savedNative = await native('viewport-before'); beforePng = (await download('png', 'viewport-before')).bytes;
    // Undo then Redo probes the existing history while returning it to the same position.
    await undo.click(); await drawn(); expectedUndo = await native('viewport-expected-undo');
    assert.notDeepEqual(expectedUndo.scene, savedNative.scene, 'The history probe must identify a real previous edit');
    await redo.click(); await drawn(); assert.deepEqual(await native('viewport-history-restored'), savedNative); await unchanged();
    if (await hand.getAttribute('aria-pressed') === 'true') await hand.click();
    const focus = await blankPoint(); await page.mouse.click(focus.x, focus.y);
    const from = await contentPoint();
    await panWith('Space + left drag', async () => {
      await page.keyboard.down('Space');
      try { await drag(from, 72, 48); } finally { await page.keyboard.up('Space'); }
    }, 72, 48);
    await fitBoard();
    await panWith('Middle-button drag', async () => { await drag(await contentPoint(), -64, 42, 'middle'); }, -64, 42);
    await fitBoard(); assert.deepEqual(await snapshot(), saved);
  });

  await check('Hand control, H shortcut and a background drag all move only the camera', async () => {
    assert.equal(await hand.getAttribute('aria-pressed'), 'false');
    await hand.click(); assert.equal(await hand.getAttribute('aria-pressed'), 'true');
    await panWith('Hand button drag', async () => { await drag(await contentPoint(), 66, -35); }, 66, -35);
    await hand.focus(); await page.keyboard.press('Space'); assert.equal(await hand.getAttribute('aria-pressed'), 'false', 'Native Space activates the hand button once'); await page.keyboard.press('Space'); assert.equal(await hand.getAttribute('aria-pressed'), 'true');
    await editor.getByRole('region', { name: '设计画布工作区', exact: true }).focus(); await page.keyboard.press('h'); assert.equal(await hand.getAttribute('aria-pressed'), 'false', 'H exits hand mode');
    await page.keyboard.press('h'); assert.equal(await hand.getAttribute('aria-pressed'), 'true', 'H enters hand mode');
    await fitBoard();
    await panWith('H hand-mode drag', async () => { await drag(await contentPoint(), -48, 51); }, -48, 51);
    await hand.click(); assert.equal(await hand.getAttribute('aria-pressed'), 'false'); await fitBoard();
    await panWith('Background left drag', async () => { await drag(await blankPoint(), 68, 44); }, 68, 44);
    await fitBoard(); assert.deepEqual(await snapshot(), saved);
  });

  await check('Wheel pans freely and Ctrl-wheel keeps the page point under the mouse fixed', async () => {
    const start = await contentPoint(); await page.mouse.move(start.x, start.y);
    await panWith('Ordinary wheel', async () => { await page.mouse.wheel(63, 87); }, -63, -87);
    const surface = await viewport.boundingBox(); assert(surface);
    const anchor = { x: surface.width * .61, y: surface.height * .42 };
    await page.mouse.move(surface.x + anchor.x, surface.y + anchor.y);
    const before = await camera(), world = { x: (anchor.x - before.x) / before.zoom, y: (anchor.y - before.y) / before.zoom };
    await page.keyboard.down('Control');
    try { await page.mouse.wheel(0, -120); } finally { await page.keyboard.up('Control'); }
    const after = await changedCamera(before, 'Ctrl-wheel zoom'); assert(after.zoom > before.zoom, 'Ctrl-wheel upward must zoom into the artboard');
    near(after.x + world.x * after.zoom, anchor.x, 'Zoom retains mouse X anchor', .25);
    near(after.y + world.y * after.zoom, anchor.y, 'Zoom retains mouse Y anchor', .25);
    const afterSurface = await viewport.boundingBox(); assert(afterSurface);
    near(afterSurface.x, surface.x, 'Ctrl-wheel must not scroll the outer page X', 1); near(afterSurface.y, surface.y, 'Ctrl-wheel must not scroll the outer page Y', 1);
    await unchanged();
    await panWith('Large wheel pan beyond the artboard', async () => { await page.mouse.wheel(1600, 1800); }, -1600, -1800);
    await fitBoard(); assert.deepEqual(await snapshot(), saved);
  });

  await check('The zoom slider spans 5–400% with viewport-sized canvas buffers and a reliable Fit action', async () => {
    const slider = editor.getByLabel('画布缩放', { exact: true });
    assert.equal(await slider.getAttribute('min'), '5'); assert.equal(await slider.getAttribute('max'), '400');
    const before = await camera(); await slider.focus(); await slider.press('End');
    const maximum = await changedCamera(before, 'Slider 400%'); near(maximum.zoom, 4, 'Maximum zoom', 1e-9); assert.equal(await slider.inputValue(), '400');
    backingStores = await viewport.locator('canvas').evaluateAll(elements => elements.map(element => {
      const canvas = element as HTMLCanvasElement, box = canvas.getBoundingClientRect(), surface = canvas.closest('.canvas-viewport')!.getBoundingClientRect();
      return { width: canvas.width, height: canvas.height, cssWidth: box.width, cssHeight: box.height, viewportWidth: surface.width, viewportHeight: surface.height, dpr: window.devicePixelRatio };
    }));
    assert(backingStores.length > 0);
    for (const buffer of backingStores) {
      assert(buffer.width > 0 && buffer.height > 0);
      assert(buffer.width <= Math.ceil(buffer.viewportWidth * buffer.dpr) + 2, '400% zoom must not allocate an artboard-width canvas');
      assert(buffer.height <= Math.ceil(buffer.viewportHeight * buffer.dpr) + 2, '400% zoom must not allocate an artboard-height canvas');
      assert(buffer.cssWidth <= buffer.viewportWidth + 2 && buffer.cssHeight <= buffer.viewportHeight + 2, 'Stage CSS dimensions must stay within the viewport');
    }
    await slider.press('Home'); const minimum = await changedCamera(maximum, 'Slider 5%'); near(minimum.zoom, .05, 'Minimum zoom', 1e-9); assert.equal(await slider.inputValue(), '5');
    const smallBoard = await board.boundingBox(); assert(smallBoard); near(smallBoard.width, effectivePageSize(saved, saved.pageOrder[0]).width * .05, 'Fixed artboard at 5%', 1);
    await unchanged(); await fitBoard(); await unchanged(); assert.deepEqual(await snapshot(), saved);
  });

  await check('Camera gestures preserve exact Undo history, native content and exported PNG pixels', async () => {
    await fitBoard(); await unchanged();
    await undo.click(); await drawn(); assert.deepEqual(await native('viewport-actual-undo'), expectedUndo!, 'Camera movement must not insert or alter an Undo entry');
    await redo.click(); await drawn(); await unchanged();
    assert.deepEqual(await native('viewport-after'), savedNative!, 'Camera gestures and Undo/Redo must retain the exact native scene and asset bytes');
    assert.deepEqual(await snapshot(), saved, 'Camera gestures must never create a saved document version');
    await fitBoard(); const afterPng = (await download('png', 'viewport-after')).bytes;
    const size = effectivePageSize(saved, saved.pageOrder[0]);
    assert.equal(afterPng.readUInt32BE(16), size.width); assert.equal(afterPng.readUInt32BE(20), size.height);
    const pixels = await page.evaluate(async ({ before, after }) => {
      const decode = async (base64: string) => {
        const bytes = Uint8Array.from(atob(base64), value => value.charCodeAt(0)), bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext('2d')!; context.drawImage(bitmap, 0, 0); bitmap.close();
        return { width: canvas.width, height: canvas.height, pixels: context.getImageData(0, 0, canvas.width, canvas.height).data };
      };
      const a = await decode(before), b = await decode(after); let mismatchedChannels = 0;
      if (a.pixels.length !== b.pixels.length) return { dimensions: [a.width, a.height, b.width, b.height], mismatchedChannels: -1 };
      for (let index = 0; index < a.pixels.length; index++) if (a.pixels[index] !== b.pixels[index]) mismatchedChannels++;
      return { dimensions: [a.width, a.height, b.width, b.height], mismatchedChannels };
    }, { before: beforePng!.toString('base64'), after: afterPng.toString('base64') });
    assert.equal(pixels.mismatchedChannels, 0, 'The fixed artboard must export identical pixels before and after all camera gestures');
    await selectLayer(fixture.id); const x = editor.getByLabel('X', { exact: true });
    await x.fill(String(fixture.x)); await x.blur(); await save();
    assert.deepEqual(JSON.parse(JSON.stringify(await snapshot())), JSON.parse(JSON.stringify(original)), 'Restore the original saved design after the camera fixture');
    const restoredState = await documentState();
    assert.equal(restoredState.dirty, 'false');
    assert.equal(Number(restoredState.version), Number(originalState.version) + 2, 'Only the intentional fixture and restoration saves may create versions');
    await fitBoard(); await download('png', 'viewport-restored');
    await page.screenshot({ path: join(output, 'viewport-camera-editor.png'), fullPage: true });
    await writeFile(join(output, 'viewport-camera.json'), JSON.stringify({ observations, backingStores, originalState, fixtureState: initialState, restoredState, pixels }, null, 2));
  });

  await check('Resize and rotation handles outside the artboard remain editable instead of panning', async () => {
    const baseline = await native('viewport-edge-baseline'), version = (await documentState()).version;
    await editor.getByRole('button', { name: '素材', exact: true }).click();
    await editor.getByRole('button', { name: '添加矩形', exact: true }).click();
    for (const [label, value] of [['元素宽度', '120'], ['元素高度', '120'], ['X', '0'], ['Y', '0']] as const) {
      const input = editor.getByLabel(label, { exact: true }); await input.fill(value); await input.blur();
    }
    await fitBoard();
    await drag(await contentPoint(), 0, 90, 'middle'); await drawn();
    const current = await camera(), bounds = await board.boundingBox(); assert(bounds);
    const before = await native('viewport-edge-shape');
    await page.mouse.move(bounds.x - 2, bounds.y - 2);
    assert.match(await editor.locator('.konvajs-content').evaluate(element => (element as HTMLElement).style.cursor), /resize$/, 'Top-left edge point must hit the real resize handle');
    await drag({ x: bounds.x - 2, y: bounds.y - 2 }, -20, -20); await drawn();
    assert.deepEqual(await camera(), current, 'An outside resize handle must not move the camera');
    assert(Number(await editor.getByLabel('元素宽度', { exact: true }).inputValue()) > 120);
    await undo.click(); await drawn(); assert.deepEqual(await native('viewport-edge-resize-undo'), before);
    const rotation = { x: bounds.x + 60 * current.zoom, y: bounds.y - 52 };
    await page.mouse.move(rotation.x, rotation.y);
    assert.equal(await editor.locator('.konvajs-content').evaluate(element => (element as HTMLElement).style.cursor), 'crosshair', 'Point must hit the actual rotation handle outside the artboard');
    await drag(rotation, 45, 20); await drawn();
    assert.deepEqual(await camera(), current, 'An outside rotation handle must not move the camera');
    assert(Math.abs(Number(await editor.getByLabel('旋转角度', { exact: true }).inputValue())) > 10);
    await undo.click(); await drawn(); assert.deepEqual(await native('viewport-edge-rotation-undo'), before);
    await editor.getByRole('button', { name: '删除元素', exact: true }).click(); await drawn();
    assert.deepEqual(await native('viewport-edge-restored'), baseline, 'Temporary edge fixture must leave the original design unchanged');
    assert.equal((await documentState()).version, version); assert.equal((await documentState()).dirty, 'false');
    await fitBoard(); await selectLayer(fixture.id);
  });
}
