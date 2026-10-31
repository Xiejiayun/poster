import { readFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium, firefox, webkit, type BrowserContext, type Frame, type Page } from 'playwright';
import { beforeAll, describe, expect, it } from 'vitest';
import { BUILTIN_FONTS, centerCrop, elementBase, initialPosterScene, migratePosterScene } from '../../packages/doctype-poster/src/index.js';
import { encodePosterClipboard } from '../../packages/view-poster/src/system-clipboard.js';
import { readNativeClipboardText } from '../e2e/native-clipboard.ts';

const origin = 'https://poster-native-clipboard.invalid';
const photo = Uint8Array.from(readFileSync(new URL('../../packages/view-poster/assets/photos/atelier-still-life.jpg', import.meta.url)));
const scene = initialPosterScene(2);
scene.elements = {
  photo: { ...elementBase('真实照片', 100, 100), type: 'image', assetId: 'photo', fit: 'cover', crop: centerCrop(1088, 1456, 100, 100) },
  title: { ...elementBase('中文标题', 300, 100), type: 'text', text: '第一行中文\n第二行\r\n第三行 — 本地剪贴板回归。'.repeat(32), fontId: 'noto-serif-bold', fontSize: 28, fill: '#344439', lineHeight: 1.3, letterSpacing: 0, align: 'left', verticalAlign: 'top', italic: false, underline: false },
};
scene.pages['page-1'].childIds = ['photo', 'title'];
scene.fonts = { 'noto-serif-bold': { ...BUILTIN_FONTS['noto-serif-bold']! } };
scene.assets = { photo: { byteLength: photo.length, mediaType: 'image/jpeg', width: 1088, height: 1456 } };
const payload = encodePosterClipboard(scene, { photo }, ['photo', 'title']);
// Only the envelope separator may change on Windows. The JSON body, including
// its escaped newlines and image bytes, must remain byte-for-byte identical.
const windowsPayload = payload.replace(/^(unidocs-poster-clipboard\/v\d+)\n/, '$1\r\n');

type Fixture = { page: Page; frame: Frame };
type CopyEvent = { type: string; trusted: boolean; active: string; owned: boolean; prevented: boolean };
type FixtureState = {
  events: CopyEvent[];
  completed: string[];
  errors: string[];
  removed: boolean;
  sourcePresent: boolean;
  restored: boolean[];
  temporaryTextareas: number;
};

let bundle: string;
beforeAll(async () => {
  bundle = (await build({
    stdin: { contents: `
      import { writeNativeClipboardText } from './packages/view-poster/src/native-clipboard.ts';
      import { ownsWorkspaceClipboard } from './packages/view-poster/src/editor-keyboard.ts';
      window.clipboardApi = { writeNativeClipboardText, ownsWorkspaceClipboard };
    `, resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, write: false, format: 'iife',
  })).outputFiles[0].text;
});

async function routedPage(context: BrowserContext, name: string, html: string): Promise<Page> {
  const page = await context.newPage();
  await page.route('**/*', route => new URL(route.request().url()).origin === origin
    ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
  await page.goto(`${origin}/${name}`);
  return page;
}

async function seedClipboard(context: BrowserContext): Promise<void> {
  const page = await routedPage(context, 'seed', '<textarea id="seed"></textarea><textarea id="check"></textarea>');
  try {
    const seed = 'OWN_POSTER_NATIVE_CLIPBOARD_SEED';
    await page.locator('#seed').fill(seed);
    await page.bringToFront();
    await page.locator('#seed').click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+c');
    await page.locator('#check').click();
    await page.keyboard.press('Control+v');
    // Never print or retain a user's pre-existing clipboard if native seeding fails.
    expect(await page.locator('#check').evaluate((node, expected) => (node as HTMLTextAreaElement).value === expected, seed)).toBe(true);
  } finally { await page.close(); }
}

async function fixture(context: BrowserContext, name: string, fixturePayload = payload): Promise<Fixture> {
  const html = `<style>body{font:18px sans-serif;padding:12px}#workspace,textarea,input{display:block;margin:16px 0;padding:12px;width:500px;min-height:40px}#workspace{border:2px solid #444}</style>
    <section id="workspace" tabindex="0"><span id="selection">原始选区 source range</span><input id="native" aria-label="原生输入"><div id="source">保留所选元素</div></section>
    <textarea id="sink" aria-label="粘贴目标"></textarea>`;
  const page = await routedPage(context, name, `<iframe title="opaque fixture" sandbox="allow-scripts" style="width:850px;height:650px" srcdoc="${html.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe>`);
  const frame = await (await page.locator('iframe').elementHandle())!.contentFrame();
  if (!frame) throw new Error('Opaque clipboard fixture is missing');
  await frame.locator('#workspace').waitFor();
  await frame.addScriptTag({ content: bundle });
  await frame.evaluate(({ payload, windowsPayload }) => {
    const api = (window as any).clipboardApi;
    const workspace = document.getElementById('workspace')!;
    const state = (window as any).clipboardFixture = {
      events: [] as CopyEvent[], completed: [] as string[], errors: [] as string[], removed: false, restored: [] as boolean[],
      pastes: [] as { trusted: boolean; exact: boolean }[], expected: payload, windowsExpected: windowsPayload,
    };
    const selectionState = () => {
      const selection = document.getSelection();
      return JSON.stringify({
        active: document.activeElement?.id,
        ranges: Array.from({ length: selection?.rangeCount ?? 0 }, (_, index) => {
          const range = selection!.getRangeAt(index);
          return { start: range.startContainer.parentElement?.id, startOffset: range.startOffset, end: range.endContainer.parentElement?.id, endOffset: range.endOffset, text: range.toString() };
        }),
      });
    };
    for (const type of ['copy', 'cut']) document.addEventListener(type, event => {
      const clipboardEvent = event as ClipboardEvent;
      const owned = api.ownsWorkspaceClipboard(clipboardEvent, workspace);
      const row = { type, trusted: event.isTrusted, active: document.activeElement?.tagName ?? '', owned, prevented: event.defaultPrevented };
      state.events.push(row);
      if (!owned) return;
      event.preventDefault();
      const before = selectionState();
      try {
        api.writeNativeClipboardText(document, payload);
        state.completed.push(type);
        if (type === 'cut') { document.getElementById('source')!.remove(); state.removed = true; }
      } catch (error) { state.errors.push(error instanceof Error ? error.message : String(error)); }
      finally { row.prevented = event.defaultPrevented; state.restored.push(selectionState() === before); }
    });
    document.addEventListener('paste', event => {
      const value = event.clipboardData?.getData('text/plain');
      state.pastes.push({ trusted: event.isTrusted, exact: value === state.expected || value === state.windowsExpected });
    });
  }, { payload: fixturePayload, windowsPayload: fixturePayload.replace(/^(unidocs-poster-clipboard\/v\d+)\n/, '$1\r\n') });
  return { page, frame };
}

async function copyFromWorkspace(source: Fixture, shortcut: 'c' | 'x'): Promise<void> {
  await source.page.bringToFront();
  await source.frame.locator('#workspace').click({ position: { x: 10, y: 10 } });
  await source.frame.evaluate(() => {
    const workspace = document.getElementById('workspace')!;
    workspace.focus();
    const range = document.createRange();
    range.setStart(document.getElementById('selection')!.firstChild!, 1);
    range.setEnd(document.getElementById('selection')!.firstChild!, 5);
    const selected = document.getSelection()!;
    selected.removeAllRanges(); selected.addRange(range);
    if (!document.hasFocus() || document.activeElement !== workspace) throw new Error('Workspace must hold native focus');
  });
  await source.page.keyboard.press(`Control+${shortcut}`);
}

async function fixtureState(source: Fixture): Promise<FixtureState> {
  return source.frame.evaluate(() => {
    const state = (window as any).clipboardFixture;
    return { events: state.events, completed: state.completed, errors: state.errors, removed: state.removed, sourcePresent: !!document.getElementById('source'), restored: state.restored,
      temporaryTextareas: document.querySelectorAll('textarea[aria-label="复制所选元素"]').length };
  });
}

async function pasteExact(target: Fixture, expected = payload, windowsExpected = windowsPayload): Promise<void> {
  await target.frame.evaluate(({ expected, windowsExpected }) => {
    const state = (window as any).clipboardFixture;
    state.expected = expected; state.windowsExpected = windowsExpected; state.pastes = [];
  }, { expected, windowsExpected });
  await target.page.bringToFront();
  await target.frame.locator('#sink').fill('');
  await target.frame.locator('#sink').click();
  await target.page.keyboard.press('Control+v');
  expect(await target.frame.evaluate(() => (window as any).clipboardFixture.pastes)).toEqual([{ trusted: true, exact: true }]);
  expect(await target.frame.locator('#sink').evaluate((node, value) => (node as HTMLTextAreaElement).value === value, expected)).toBe(true);
}

// These isolated native-clipboard fixtures are not a full Host acceptance run.
// Keep engines sequential: all three processes share the system clipboard.
describe.sequential('native Poster clipboard in an opaque sandbox', () => {
  for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) {
    it(`${name}: copies and cuts a large payload across pages without taking native input copy`, async () => {
      expect(payload.length).toBeGreaterThan(220_000);
      expect(payload.length).toBeLessThan(225_000);
      const browser = await engine.launch({ headless: true, executablePath: await realpath(engine.executablePath()) });
      try {
        const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
        context.setDefaultTimeout(5000);
        await seedClipboard(context);
        const source = await fixture(context, 'source');
        const target = await fixture(context, 'target');
        await copyFromWorkspace(source, 'c');
        expect(await fixtureState(source)).toEqual({
          events: [
            { type: 'copy', trusted: true, active: 'SECTION', owned: true, prevented: true },
            { type: 'copy', trusted: true, active: 'TEXTAREA', owned: false, prevented: false },
          ],
          completed: ['copy'], errors: [], removed: false, sourcePresent: true, restored: [true], temporaryTextareas: 0,
        });
        await pasteExact(source);
        await pasteExact(target);

        await copyFromWorkspace(source, 'x');
        expect(await fixtureState(source)).toEqual({
          events: [
            { type: 'copy', trusted: true, active: 'SECTION', owned: true, prevented: true },
            { type: 'copy', trusted: true, active: 'TEXTAREA', owned: false, prevented: false },
            { type: 'cut', trusted: true, active: 'SECTION', owned: true, prevented: true },
            { type: 'copy', trusted: true, active: 'TEXTAREA', owned: false, prevented: false },
          ],
          completed: ['copy', 'cut'], errors: [], removed: true, sourcePresent: false, restored: [true, true], temporaryTextareas: 0,
        });
        await pasteExact(target);

        const nativeText = '原生输入控件 keeps its own copy';
        await source.page.bringToFront();
        await source.frame.locator('#native').fill(nativeText);
        await source.frame.locator('#native').click();
        await source.page.keyboard.press('Control+a');
        await source.page.keyboard.press('Control+c');
        const nativeCopy = await fixtureState(source);
        expect(nativeCopy.events.slice(4)).toEqual([{ type: 'copy', trusted: true, active: 'INPUT', owned: false, prevented: false }]);
        expect(nativeCopy.completed).toEqual(['copy', 'cut']);
        expect(nativeCopy.errors).toEqual([]);
        expect(await source.frame.locator('#native').evaluate(node => {
          const input = node as HTMLInputElement;
          return document.activeElement === input && input.selectionStart === 0 && input.selectionEnd === input.value.length;
        })).toBe(true);
        await pasteExact(target, nativeText, nativeText);
        await context.close();
      } finally { await browser.close(); }
    }, 90_000);

    it(`${name}: reads complete v3 and v4 clipboard payloads through native top-level paste`, async () => {
      const browser = await engine.launch({ headless: true, executablePath: await realpath(engine.executablePath()) });
      try {
        const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
        context.setDefaultTimeout(5000);
        await seedClipboard(context);
        for (const version of [3, 4] as const) {
          const expected = encodePosterClipboard(migratePosterScene(scene, version), { photo }, ['photo', 'title']);
          const source = await fixture(context, `read-v${version}`, expected);
          await copyFromWorkspace(source, 'c');
          const state = await fixtureState(source);
          expect(state.completed).toEqual(['copy']); expect(state.errors).toEqual([]);
          const actual = await readNativeClipboardText(source.page, source.frame.locator('#workspace'));
          expect(actual.startsWith(`unidocs-poster-clipboard/v${version}\n`)).toBe(true);
          expect(actual === expected, 'Native paste must preserve the complete serialized payload').toBe(true);
          expect(await source.frame.evaluate(() => document.hasFocus() && document.activeElement?.id === 'workspace')).toBe(true);
          await source.page.close();
        }
        await context.close();
      } finally { await browser.close(); }
    }, 90_000);
  }

  it('keeps the cut source, focus and selection when native copy returns false, throws or is canceled', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
      context.setDefaultTimeout(5000);
      await seedClipboard(context);
      for (const mode of ['false', 'throw', 'cancel'] as const) {
        const source = await fixture(context, `failure-${mode}`);
        await source.frame.evaluate(mode => {
          if (mode === 'false') document.execCommand = () => false;
          else if (mode === 'throw') document.execCommand = () => { throw new Error('forced native command failure'); };
          else document.addEventListener('copy', event => {
            if (document.activeElement?.getAttribute('aria-label') === '复制所选元素') event.preventDefault();
          }, true);
        }, mode);
        await copyFromWorkspace(source, 'x');
        const state = await fixtureState(source);
        expect(state.completed, mode).toEqual([]);
        expect(state.errors, mode).toEqual([mode === 'throw' ? 'forced native command failure' : '写入剪贴板失败，原内容已保留']);
        expect(state.removed, mode).toBe(false);
        expect(state.sourcePresent, mode).toBe(true);
        expect(state.restored, mode).toEqual([true]);
        expect(state.temporaryTextareas, mode).toBe(0);
        expect(state.events, mode).toEqual([
          { type: 'cut', trusted: true, active: 'SECTION', owned: true, prevented: true },
          ...(mode === 'cancel' ? [{ type: 'copy', trusted: true, active: 'TEXTAREA', owned: false, prevented: true }] : []),
        ]);
        await source.page.close();
      }
      await context.close();
    } finally { await browser.close(); }
  }, 60_000);
});
