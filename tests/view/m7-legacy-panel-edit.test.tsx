import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { createM7UiFixture } from './m7-ui-fixture.js';

describe('M7 legacy text input survives panel navigation', () => {
  let fixture: Awaited<ReturnType<typeof createM7UiFixture>>, page: Page;
  beforeAll(async () => { fixture = await createM7UiFixture(`
    import React from 'react';import{createRoot}from'react-dom/client';import{applyOperations,initialPosterScene,elementBase}from'@unidocs/doctype-poster';
    import{PosterSession}from'./packages/view-poster/src/session.ts';import{Editor}from'./packages/view-poster/src/editor.tsx';
    import'./packages/view-poster/src/styles.css';import'./packages/view-poster/src/studio.css';
    const scene=applyOperations(initialPosterScene(3),[{type:'addElement',pageId:'page-1',elementId:'text',element:{...elementBase('旧版标题',400,100),type:'text',text:'Original',fontId:'noto-regular',fontSize:24,fill:'#112233',lineHeight:1.2,letterSpacing:0,align:'left',verticalAlign:'top'}}]);
    const unsupported=async()=>{throw Error('Explicit local component fixture does not implement Host storage')};
    const host={saveDraft:async()=>{},loadDraft:async()=>null,listDrafts:async()=>[],readBlob:unsupported,storeBlob:unsupported,commitVersion:unsupported,download:unsupported};
    const session=window.m7Legacy=new PosterSession({host,scene,baseVersionIdx:0});
    createRoot(document.getElementById('root')).render(<Editor session={session} host={host} title="旧版输入测试" onComment={unsupported} focusIds={['text']}/>);
  `); }, 30000);
  beforeEach(async () => { page = await fixture.browser.newPage({ viewport: { width: 1400, height: 1000 } }); await page.goto(fixture.origin); await page.getByLabel('文字内容', { exact: true }).waitFor(); });
  afterEach(async () => { await page.close(); });
  afterAll(async () => { await fixture.close(); });
  const state = () => page.evaluate(() => { const s = (window as any).m7Legacy; return { text: s.scene.elements.text.text, pending: s.pendingInput, dirty: s.dirty, undo: s.canUndo }; });
  const oneUndo = async (value: string) => {
    expect(await state()).toEqual({ text: value, pending: false, dirty: true, undo: true });
    await page.evaluate(() => (window as any).m7Legacy.undo());
    expect(await state()).toEqual({ text: 'Original', pending: false, dirty: false, undo: false });
  };
  it('keeps Escape inside unfinished text until explicit completion, with one Undo', async () => {
    const input = page.getByLabel('文字内容', { exact: true }); await input.fill('保留输入');
    await page.keyboard.press('Escape');
    expect(await input.isVisible()).toBe(true); expect(await input.inputValue()).toBe('保留输入');
    expect(await input.evaluate(node => node === document.activeElement)).toBe(true);
    expect(await state()).toEqual({ text: 'Original', pending: true, dirty: false, undo: false });
    await page.getByRole('button', { name: '完成编辑', exact: true }).click();
    await page.getByRole('button', { name: '收起属性面板', exact: true }).click();
    await page.getByRole('button', { name: '属性面板', exact: true }).click(); await input.focus();
    expect(await input.inputValue()).toBe('保留输入');
    await page.getByRole('button', { name: '完成编辑', exact: true }).click(); await oneUndo('保留输入');
  });
  it('commits normal blur once before a close button or compact panel switch', async () => {
    const input = page.getByLabel('文字内容', { exact: true }); await input.fill('关闭前保存输入');
    await page.getByRole('button', { name: '收起属性面板', exact: true }).click();
    await page.locator('#poster-inspector').waitFor({ state: 'hidden' }); await oneUndo('关闭前保存输入');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: '属性面板', exact: true }).click(); await input.fill('切换前保存输入');
    await page.getByRole('button', { name: '图层', exact: true }).click();
    await page.locator('#poster-inspector').waitFor({ state: 'hidden' }); await page.locator('#poster-resources').waitFor();
    await oneUndo('切换前保存输入');
  });
  it('keeps the same composing textarea across rotation, panel switches, close and return-to-canvas attempts', async () => {
    const input = page.getByLabel('文字内容', { exact: true }); await input.fill('组合输入');
    await input.evaluate(node => { (window as any).m7Input = node; }); await input.dispatchEvent('compositionstart', { data: '中' });
    await page.setViewportSize({ width: 390, height: 390 });
    expect(await input.evaluate(node => node === (window as any).m7Input)).toBe(true);
    for (const name of ['图层', '收起属性面板', '返回画布']) {
      await page.getByRole('button', { name, exact: true }).click({ timeout: 3000 });
      expect(await input.isVisible()).toBe(true); expect(await input.evaluate(node => node === (window as any).m7Input)).toBe(true);
      expect(await input.inputValue()).toBe('组合输入'); expect((await state()).pending).toBe(true);
    }
    await input.focus(); expect(await input.inputValue()).toBe('组合输入');
    await input.dispatchEvent('compositionend', { data: '组合输入' });
    await page.getByRole('button', { name: '完成编辑', exact: true }).click({ timeout: 3000 }); await oneUndo('组合输入');
    await page.getByRole('button', { name: '返回画布', exact: true }).click({ timeout: 3000 });
    await page.locator('#poster-inspector').waitFor({ state: 'hidden' });
  }, 15000);
  it('keeps the local input and panel when the existing operation rejects a commit', async () => {
    const input = page.getByLabel('文字内容', { exact: true }); await input.fill('失败后保留');
    await page.evaluate(() => { (window as any).m7Legacy.apply = () => { throw Error('Fixture refuses text commit'); }; });
    await page.getByRole('button', { name: '收起属性面板', exact: true }).click();
    expect(await input.isVisible()).toBe(true); await input.focus(); expect(await input.inputValue()).toBe('失败后保留');
    expect(await state()).toEqual({ text: 'Original', pending: true, dirty: false, undo: false });
    expect(await page.locator('.notice').innerText()).toContain('Fixture refuses text commit');
  });
});
