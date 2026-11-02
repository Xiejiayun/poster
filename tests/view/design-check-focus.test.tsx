import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { realpath } from 'node:fs/promises';
import { firefox, webkit, type Browser, type Page } from 'playwright';
import { createM7UiFixture } from './m7-ui-fixture.js';

describe.each(['chromium', 'firefox', 'webkit'] as const)('design-check return focus in %s', engine => {
  let fixture: Awaited<ReturnType<typeof createM7UiFixture>>, browser: Browser, page: Page;
  const errors: string[] = [];
  beforeAll(async () => {
    fixture = await createM7UiFixture(`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{applyOperations,initialPosterScene,elementBase,migratePosterElementToV4}from'@unidocs/doctype-poster';
      import{PosterSession}from'./packages/view-poster/src/session.ts';import{Editor}from'./packages/view-poster/src/editor.tsx';
      import'./packages/view-poster/src/styles.css';import'./packages/view-poster/src/studio.css';
      const scene=applyOperations(initialPosterScene(4),[{type:'addElement',pageId:'page-1',elementId:'outside',element:migratePosterElementToV4({...elementBase('越界图形',80,80,1200,100),type:'shape',kind:'rect',fill:'#123456',stroke:'transparent',strokeWidth:0,cornerRadius:0})}]);
      const unsupported=async()=>{throw Error('Explicit local focus fixture does not implement Host storage')};
      const host={saveDraft:async()=>{},loadDraft:async()=>null,listDrafts:async()=>[],readBlob:unsupported,storeBlob:unsupported,commitVersion:unsupported,download:unsupported};
      const session=window.focusSession=new PosterSession({host,scene,baseVersionIdx:0});
      createRoot(document.getElementById('root')).render(<Editor session={session} host={host} title="焦点回归" onComment={unsupported}/>);
    `, { opaqueOrigin: true });
    browser = engine === 'chromium' ? fixture.browser : await { firefox, webkit }[engine].launch({ headless: true,
      ...(engine === 'firefox' && process.platform === 'win32' ? { executablePath: await realpath(firefox.executablePath()) } : {}) });
  }, 30000);
  beforeEach(async () => {
    errors.length = 0; page = await browser.newPage({ viewport: { width: 1800, height: 1200 } });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${fixture.origin}/opaque`);
    await workspace().waitFor();
    expect(await editor().locator('body').evaluate(() => ({ origin: window.origin, secure: window.isSecureContext }))).toEqual({ origin: 'null', secure: true });
    await workspace().focus();
  });
  afterEach(async () => { await page?.close(); expect(errors).toEqual([]); });
  afterAll(async () => { try { if (browser && browser !== fixture?.browser) await browser.close(); } finally { await fixture?.close(); } });
  const editor = () => page.frameLocator('iframe');
  const workspace = () => editor().getByRole('region', { name: '设计画布工作区', exact: true });
  const opener = () => editor().getByRole('button', { name: '设计检查', exact: true });
  const panel = () => editor().getByRole('dialog', { name: '设计检查', exact: true });
  const state = () => editor().locator('body').evaluate(() => {
    const s = (window as any).focusSession; return { scene: JSON.stringify(s.scene), dirty: s.dirty, undo: s.canUndo, redo: s.canRedo, version: s.baseVersionIdx };
  });
  async function open(key?: 'Enter' | 'Space') {
    if (key) { await opener().focus(); await opener().press(key); } else await opener().click();
    await panel().getByRole('status').filter({ hasText: /^已检查/ }).waitFor();
  }
  it.each(['escape', 'close-button', 'backdrop', 'Enter', 'Space'] as const)('returns to the semantic opener after %s without changing content', async method => {
    const before = await state(); await open(method === 'Enter' || method === 'Space' ? method : undefined);
    await panel().getByRole('button').last().focus(); await page.keyboard.press('Tab');
    expect(await panel().evaluate(node => node.contains(node.ownerDocument.activeElement))).toBe(true);
    if (method === 'close-button') await panel().getByRole('button', { name: '关闭设计检查' }).click();
    else if (method === 'backdrop') await editor().locator('.design-check-backdrop').click({ position: { x: 2, y: 2 } });
    else await page.keyboard.press('Escape');
    await panel().waitFor({ state: 'hidden' });
    expect(await opener().evaluate(node => node === node.ownerDocument.activeElement)).toBe(true);
    expect(await state()).toEqual(before);
  });
  it('locates on the canvas, then restores the opener on the next ordinary close', async () => {
    const before = await state(); await open(); await panel().getByTestId('diagnostic-outside-page-outside').click();
    await panel().waitFor({ state: 'hidden' }); expect(await workspace().evaluate(node => node === node.ownerDocument.activeElement)).toBe(true);
    expect(await editor().getByLabel('图层名称', { exact: true }).inputValue()).toBe('越界图形');
    await open(); await page.keyboard.press('Escape'); await panel().waitFor({ state: 'hidden' });
    expect(await opener().evaluate(node => node === node.ownerDocument.activeElement)).toBe(true); expect(await state()).toEqual(before);
  });
  it.each(['hidden', 'disabled'] as const)('falls back to the canvas when the opener is %s', async mode => {
    const before = await state(); await open();
    await opener().evaluate((node, attribute) => node.setAttribute(attribute, ''), mode);
    await page.keyboard.press('Escape'); await panel().waitFor({ state: 'hidden' });
    expect(await workspace().evaluate(node => node === node.ownerDocument.activeElement)).toBe(true);
    expect(await state()).toEqual(before);
  });
});
