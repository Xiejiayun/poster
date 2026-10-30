import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';

describe('workspace clipboard event ownership', () => {
  let browser: Browser, page: Page;
  beforeAll(async () => {
    const built = await build({ stdin: { contents: `
      import {ownsWorkspaceClipboard,ownsWorkspaceKeyboard} from './packages/view-poster/src/editor-keyboard.ts';
      window.ownership={ownsWorkspaceClipboard,ownsWorkspaceKeyboard};
    `, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, format: 'iife' });
    browser = await chromium.launch({ headless: true }); page = await browser.newPage();
    await page.setContent(`<section id="workspace" tabindex="0"><div id="canvas" tabindex="0"></div>
      <input id="input"><button id="button">Button</button><div id="editable" contenteditable="true"></div>
      <div data-editor-panel><div id="panel" tabindex="0"></div></div>
      <div role="dialog"><div id="dialog" tabindex="0"></div></div></section>
      <aside id="resources"></aside><textarea id="outside"></textarea>`);
    await page.addScriptTag({ content: built.outputFiles[0].text });
  });
  afterAll(async () => { await browser?.close(); });

  async function owns(focus: string, type = 'copy', target = 'body', prevented = false) {
    return page.evaluate(({ focus, type, target, prevented }) => {
      const workspace = document.getElementById('workspace')!, active = document.getElementById(focus)!;
      active.focus();
      if (document.activeElement !== active || !document.hasFocus()) throw new Error('Clipboard fixture must establish real document focus');
      const node = target === 'body' ? document.body : document.getElementById(target)!;
      const event = new ClipboardEvent(type, { bubbles: true, cancelable: true });
      if (prevented) event.preventDefault();
      let accepted = false, keyboard = false;
      node.addEventListener(type, event => {
        const api = (window as any).ownership;
        accepted = api.ownsWorkspaceClipboard(event, workspace);
        keyboard = api.ownsWorkspaceKeyboard(event, workspace);
      }, { once: true });
      node.dispatchEvent(event); return { accepted, keyboard };
    }, { focus, type, target, prevented });
  }

  it('owns clipboard events at an old selection target through current workspace focus', async () => {
    for (const type of ['copy', 'cut', 'paste']) {
      expect(await owns('workspace', type)).toEqual({ accepted: true, keyboard: false });
      expect(await owns('canvas', type)).toEqual({ accepted: true, keyboard: false });
      expect(await owns('canvas', type, 'resources')).toEqual({ accepted: true, keyboard: false });
      expect(await owns('canvas', type, 'canvas')).toEqual({ accepted: true, keyboard: true });
    }
  });

  it('leaves native controls, editor panels, dialogs and outside focus alone', async () => {
    for (const focus of ['input', 'button', 'editable', 'panel', 'dialog', 'outside']) {
      for (const type of ['copy', 'cut', 'paste']) expect((await owns(focus, type)).accepted).toBe(false);
    }
  });

  it('preserves prevented events and never takes clipboard actions from a focused input', async () => {
    expect((await owns('canvas', 'copy', 'body', true)).accepted).toBe(false);
    expect((await owns('outside', 'paste', 'canvas')).accepted).toBe(false);
    expect(await page.evaluate(() => (window as any).ownership.ownsWorkspaceClipboard(new ClipboardEvent('copy'), null))).toBe(false);
  });
});
