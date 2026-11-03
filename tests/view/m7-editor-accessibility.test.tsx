import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { createM7UiFixture } from './m7-ui-fixture.js';

describe('M7 editor keyboard ownership and responsive panels', () => {
  let fixture: Awaited<ReturnType<typeof createM7UiFixture>>, page: Page;
  const failures: string[] = [];
  beforeAll(async () => { fixture = await createM7UiFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {applyOperations,initialPosterScene,elementBase,migratePosterElementToV4} from '@unidocs/doctype-poster';
    import {PosterSession} from './packages/view-poster/src/session.ts';import {Editor} from './packages/view-poster/src/editor.tsx';
    import './packages/view-poster/src/styles.css';import './packages/view-poster/src/studio.css';
    const shape=(name,x)=>migratePosterElementToV4({...elementBase(name,80,80,x,100),type:'shape',kind:'rect',fill:'#123456',stroke:'transparent',strokeWidth:0,cornerRadius:0});
    const scene=applyOperations(initialPosterScene(4),[
      {type:'addElement',pageId:'page-1',elementId:'one',element:shape('盒子一',30)},
      {type:'addElement',pageId:'page-1',elementId:'two',element:shape('盒子二',130)},
      {type:'groupElements',elementIds:['one','two'],groupId:'group'},
      {type:'addElement',pageId:'page-1',elementId:'three',element:shape('独立方块',230)},
      {type:'addPage',pageId:'page-2',name:'第二页'}]);
    const unsupported=async()=>{throw Error('Explicit local component fixture does not implement Host storage')};
    const host={saveDraft:async value=>{if(value.state?.cleared&&test.deferDiscard)await new Promise((resolve,reject)=>{test.rejectDiscard=()=>reject(Error('Fixture storage refused clearing'))})},loadDraft:async()=>null,listDrafts:async()=>[],readBlob:unsupported,storeBlob:unsupported,commitVersion:unsupported,download:unsupported};
    const session=new PosterSession({host,scene,baseVersionIdx:0});const test=window.m7Editor={session,saves:0};session.save=async()=>{test.saves++};
    const root=createRoot(document.getElementById('root'));const draw=()=>root.render(<Editor session={session} host={host} title="可访问操作测试" onComment={unsupported}/>);draw();
    test.conflict=()=>{session.conflict=true;draw()};test.readonly=()=>{session.readOnly=true;draw()};
  `); }, 30000);
  beforeEach(async () => { failures.length = 0; page = await fixture.browser.newPage({ viewport: { width: 1400, height: 1000 } }); page.on('pageerror', error => failures.push(error.message)); await page.goto(fixture.origin); await page.getByRole('region', { name: '设计画布工作区' }).waitFor(); });
  afterEach(async () => { await page.close(); expect(failures).toEqual([]); });
  afterAll(async () => { await fixture.close(); });
  const snapshot = () => page.evaluate(() => { const s = (window as any).m7Editor.session; return { scene: JSON.stringify(s.scene), dirty: s.dirty, undo: s.canUndo, redo: s.canRedo, version: s.baseVersionIdx }; });
  it('lets buttons own Space and layer arrows move only focus while Enter selects', async () => {
    const before = await snapshot();
    await page.getByRole('button', { name: '显示网格', exact: true }).focus(); await page.keyboard.press('Space');
    expect(await page.getByRole('button', { name: '显示网格', exact: true }).getAttribute('aria-pressed')).toBe('true');
    expect(await page.locator('.canvas-viewport').evaluate(node => node.classList.contains('navigation-ready'))).toBe(false);
    await page.getByRole('button', { name: '进入图层', exact: true }).click();
    const rows = page.getByRole('group', { name: '图层列表' });
    expect(await rows.locator('button[tabindex="0"]').count()).toBe(1);
    await rows.locator('button[tabindex="0"]').focus(); await page.keyboard.press('ArrowDown');
    expect(await rows.locator('button[aria-pressed="true"]').count()).toBe(0);
    await page.keyboard.press('Enter'); expect(await rows.locator('button[aria-pressed="true"]').count()).toBe(1);
    await page.keyboard.press('r'); await page.keyboard.press('ArrowDown');
    expect(await snapshot()).toEqual(before);
    await page.keyboard.press('Tab'); expect(await rows.evaluate(node => node.contains(document.activeElement))).toBe(false);
  });
  it('provides search, explicit multiselect and group child access without Shift or dragging', async () => {
    const before = await snapshot(); await page.getByRole('button', { name: '进入图层', exact: true }).click();
    await page.getByLabel('搜索图层', { exact: true }).fill('盒子');
    const rows = page.getByRole('group', { name: '图层列表' }); expect(await rows.getByRole('button').count()).toBe(2);
    await page.getByRole('button', { name: '多选图层', exact: true }).click();
    await rows.getByRole('button', { name: '盒子一', exact: true }).click(); await rows.getByRole('button', { name: '盒子二', exact: true }).click();
    expect(await rows.locator('[aria-pressed="true"]').count()).toBe(2);
    expect(await rows.getByRole('button', { name: '盒子一', exact: true }).getAttribute('aria-description')).toContain('第 2 层');
    expect(await snapshot()).toEqual(before);
  });
  it('blocks background commands in help and restores focus, while workspace commands remain undoable', async () => {
    const workspace = page.getByRole('region', { name: '设计画布工作区' });
    const before = await snapshot(); await workspace.focus(); await page.keyboard.press('r');
    const edited = await snapshot(); expect(edited.scene).not.toBe(before.scene); expect(edited.undo).toBe(true);
    const opener = page.getByRole('button', { name: '键盘快捷键', exact: true }); await opener.click();
    const modal = page.getByRole('dialog', { name: '键盘快捷键', exact: true });
    expect(await page.locator('.editor-surface').getAttribute('inert')).not.toBeNull();
    for (const key of ['Control+s', 'Control+z', 'Delete', 't', 'r', 'Shift+Tab', 'Tab']) { await page.keyboard.press(key); expect(await modal.evaluate(node => node.contains(document.activeElement))).toBe(true); }
    expect(await snapshot()).toEqual(edited); expect(await page.evaluate(() => (window as any).m7Editor.saves)).toBe(0);
    await page.keyboard.press('Escape'); await modal.waitFor({ state: 'hidden' }); expect(await opener.evaluate(node => node === document.activeElement)).toBe(true);
    await workspace.focus(); await page.keyboard.press('Control+z'); expect((await snapshot()).scene).toEqual(before.scene);
  });
  it('keeps pages in one tab stop and does not change content when only page focus or selection changes', async () => {
    const before = await snapshot(), pages = page.getByRole('navigation', { name: '页面', exact: true });
    await pages.locator('button[data-roving][tabindex="0"]').focus(); await page.keyboard.press('End');
    expect(await pages.getByRole('button', { name: '第 1 页 海报', exact: true }).getAttribute('aria-pressed')).toBe('true');
    await page.keyboard.press('Space'); expect(await pages.getByRole('button', { name: '第 2 页 第二页', exact: true }).getAttribute('aria-pressed')).toBe('true');
    expect(await pages.locator('button[data-roving][tabindex="0"]').count()).toBe(1); expect(await snapshot()).toEqual(before);
  });
  it('uses one phone panel slot with a visible save status, large targets and a reachable return path after rotation', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: '收起素材面板', exact: true }).click();
    const before = await snapshot();
    await page.getByRole('button', { name: '属性面板', exact: true }).click();
    await page.locator('#poster-inspector').waitFor(); expect(await page.locator('#poster-resources').count()).toBe(0);
    expect(await page.locator('.save-state').isVisible()).toBe(true);
    const sizes = await page.locator('.toolbar button, .rail button, .property-title button').evaluateAll(nodes => nodes.filter(node => node.getClientRects().length).map(node => ({ width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height })));
    expect(sizes.every(size => size.width >= 44 && size.height >= 44)).toBe(true);
    const name = page.getByLabel('页面名称', { exact: true }); await name.focus();
    await page.setViewportSize({ width: 844, height: 390 });
    expect(await name.evaluate(node => node === document.activeElement)).toBe(true);
    await page.setViewportSize({ width: 390, height: 390 });
    expect(await page.locator('.canvas-area').isVisible()).toBe(false);
    expect(await name.evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Escape'); await page.locator('#poster-inspector').waitFor({ state: 'hidden' });
    expect(await page.getByRole('button', { name: '属性面板', exact: true }).evaluate(node => node === document.activeElement)).toBe(true);
    expect(await snapshot()).toEqual(before);
  });
  it('initially focuses discard cancellation and retains the draft and dialog after failed storage', async () => {
    await page.evaluate(() => { (window as any).m7Editor.deferDiscard = true; (window as any).m7Editor.conflict(); });
    const before = await snapshot(), opener = page.getByRole('button', { name: '已备份，丢弃本地草稿', exact: true }); await opener.click();
    const dialog = page.getByRole('alertdialog', { name: '丢弃本地草稿' });
    expect(await dialog.getByRole('button', { name: '取消', exact: true }).evaluate(node => node === document.activeElement)).toBe(true);
    await dialog.getByRole('button', { name: '确认丢弃', exact: true }).click(); await page.keyboard.press('Escape');
    expect(await dialog.count()).toBe(1); await page.waitForFunction(() => !!(window as any).m7Editor.rejectDiscard);
    await page.evaluate(() => (window as any).m7Editor.rejectDiscard()); await dialog.getByRole('alert').waitFor();
    expect(await snapshot()).toEqual(before); expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
    await dialog.getByRole('button', { name: '取消', exact: true }).click(); expect(await opener.evaluate(node => node === document.activeElement)).toBe(true);
  });
  it('preserves readonly navigation when editing panels become unavailable', async () => {
    await page.setViewportSize({ width: 390, height: 390 }); await page.getByRole('button', { name: '属性面板', exact: true }).click();
    await page.evaluate(() => (window as any).m7Editor.readonly());
    const workspace = page.getByRole('region', { name: '设计画布工作区' }); await workspace.waitFor({ state: 'visible' });
    const before = await snapshot(), x = await workspace.getAttribute('data-camera-x');
    await workspace.focus(); await page.keyboard.press('h'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('r');
    expect(await workspace.getAttribute('data-camera-x')).not.toBe(x); expect(await snapshot()).toEqual(before);
  });
});
