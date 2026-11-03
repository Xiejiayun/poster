import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { createM7UiFixture } from './m7-ui-fixture.js';

describe('shared modal focus without business side effects', () => {
  let fixture: Awaited<ReturnType<typeof createM7UiFixture>>, page: Page;
  beforeAll(async () => { fixture = await createM7UiFixture(`
    import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
    import {useDialogFocus,DialogFocusProvider} from './packages/view-poster/src/dialog-focus.ts';
    import {DialogFrame} from './packages/view-poster/src/dialog-frame.tsx';
    import './packages/view-poster/src/styles.css';import './packages/view-poster/src/studio.css';
    const state=window.m7Focus={requests:[],replace:null,allow:true};
    function Dialog({close}){const panel=useRef(null),[phase,setPhase]=useState(0);state.replace=setPhase;
      const focus=useDialogFocus({container:panel,initialFocus:()=>panel.current.querySelector('textarea'),canDismiss:()=>state.allow,onRequestClose:reason=>{state.requests.push(reason);close()}});
      return <div className="modal-backdrop" onPointerDown={focus.onPointerDown}><div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label="焦点测试" onKeyDown={focus.onKeyDown} style={{background:'white',padding:20}}>
        {phase===0&&<><textarea aria-label="内容" defaultValue="draft"/><details><summary>折叠设置</summary><input aria-label="收起的输入"/></details><button hidden>隐藏</button><button disabled>禁用</button><a href="#link">链接</a><button onClick={close}>关闭</button></>}
        {phase===1&&<button disabled>正在取消</button>}{phase===2&&<button onClick={close}>结束</button>}
      </div></div>}
    function App(){const[open,setOpen]=useState(false),[hidden,setHidden]=useState(false),[queued,setQueued]=useState(false);const fallback=useRef(null);window.m7Focus.hide=()=>setHidden(true);window.m7Focus.queue=()=>setQueued(true);
      return <DialogFocusProvider value={{fallbackFocus:()=>fallback.current}}><main><div inert={open||queued}><button hidden={hidden} onClick={()=>setOpen(true)}>打开</button><button ref={fallback}>回退位置</button></div>{open?<Dialog close={()=>setOpen(false)}/>:queued&&<DialogFrame label="排队的窗口" onRequestClose={()=>setQueued(false)}><button onClick={()=>setQueued(false)}>关闭后续窗口</button></DialogFrame>}</main></DialogFocusProvider>}
    createRoot(document.getElementById('root')).render(<App/>);
  `); }, 30000);
  beforeEach(async () => { page = await fixture.browser.newPage(); await page.goto(fixture.origin); await page.getByRole('button', { name: '打开', exact: true }).click(); });
  afterEach(async () => { await page.close(); });
  afterAll(async () => { await fixture.close(); });
  it('initializes on text, wraps both directions, and excludes collapsed, hidden and disabled controls', async () => {
    expect(await page.getByLabel('内容').evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Shift+Tab'); expect(await page.getByRole('button', { name: '关闭', exact: true }).evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Tab'); expect(await page.getByLabel('内容').evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Tab'); expect(await page.getByText('折叠设置').evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Tab'); expect(await page.getByRole('link').evaluate(node => node === document.activeElement)).toBe(true);
  });
  it('retains a container focus when the active control disappears or every action is disabled', async () => {
    await page.evaluate(() => (window as any).m7Focus.replace(1));
    const dialog = page.getByRole('dialog'); await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'dialog');
    await page.keyboard.press('Tab'); expect(await dialog.evaluate(node => node === document.activeElement)).toBe(true);
    await page.evaluate(() => (window as any).m7Focus.replace(2)); await page.getByRole('button', { name: '结束' }).waitFor(); await page.keyboard.press('Shift+Tab');
    expect(await page.getByRole('button', { name: '结束' }).evaluate(node => node === document.activeElement)).toBe(true);
  });
  it('honors composition, default prevention and the caller dismissal gate', async () => {
    await page.getByLabel('内容').dispatchEvent('keydown', { key: 'Escape', isComposing: true });
    await page.getByLabel('内容').dispatchEvent('compositionstart', { data: '中' }); await page.keyboard.press('Escape');
    await page.locator('.modal-backdrop').dispatchEvent('pointerdown'); expect(await page.getByRole('dialog').count()).toBe(1);
    await page.getByLabel('内容').dispatchEvent('compositionend', { data: '中' });
    await page.evaluate(() => { (window as any).m7Focus.allow = false; }); await page.keyboard.press('Escape');
    expect(await page.getByRole('dialog').count()).toBe(1);
    expect(await page.evaluate(() => (window as any).m7Focus.requests)).toEqual([]);
    await page.evaluate(() => { (window as any).m7Focus.allow = true; document.querySelector('textarea')!.addEventListener('keydown', event => event.preventDefault(), { once: true }); });
    await page.keyboard.press('Escape'); expect(await page.getByRole('dialog').count()).toBe(1);
    await page.keyboard.press('Escape'); await page.getByRole('dialog').waitFor({ state: 'hidden' });
    expect(await page.evaluate(() => (window as any).m7Focus.requests)).toEqual(['escape']);
    expect(await page.getByRole('button', { name: '打开', exact: true }).evaluate(node => node === document.activeElement)).toBe(true);
  });
  it('restores a visible fallback when a breakpoint hides the opener', async () => {
    await page.evaluate(() => (window as any).m7Focus.hide()); await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    expect(await page.getByRole('button', { name: '回退位置' }).evaluate(node => node === document.activeElement)).toBe(true);
  });
  it('keeps focus and content when a real backdrop click cannot dismiss', async () => {
    await page.evaluate(() => { (window as any).m7Focus.allow = false; });
    await page.locator('.modal-backdrop').click({ position: { x: 2, y: 2 } });
    expect(await page.getByRole('dialog').evaluate(node => node.contains(document.activeElement))).toBe(true);
    expect(await page.getByLabel('内容').inputValue()).toBe('draft');
    expect(await page.evaluate(() => (window as any).m7Focus.requests)).toEqual([]);
    await page.evaluate(() => { (window as any).m7Focus.allow = true; });
    await page.getByLabel('内容').dispatchEvent('compositionstart', { data: '中' });
    await page.locator('.modal-backdrop').click({ position: { x: 2, y: 2 } });
    expect(await page.getByRole('dialog').evaluate(node => node.contains(document.activeElement))).toBe(true);
    expect(await page.evaluate(() => (window as any).m7Focus.requests)).toEqual([]);
    await page.getByLabel('内容').dispatchEvent('compositionend', { data: '中' });
    await page.evaluate(() => {
      document.querySelector('.modal-backdrop')!.addEventListener('pointerdown', event => event.preventDefault(), { once: true });
    });
    await page.locator('.modal-backdrop').click({ position: { x: 2, y: 2 } });
    expect(await page.getByRole('dialog').evaluate(node => node.contains(document.activeElement))).toBe(true);
    expect(await page.evaluate(() => (window as any).m7Focus.requests)).toEqual([]);
    await page.getByLabel('内容').click();
    expect(await page.getByLabel('内容').evaluate(node => node === document.activeElement)).toBe(true);
  });
  it.each(['close-button', 'backdrop'] as const)('keeps focus in a queued modal after %s and restores the fallback after the whole sequence closes', async method => {
    await page.evaluate(() => (window as any).m7Focus.queue());
    if (method === 'backdrop') await page.locator('.modal-backdrop').click({ position: { x: 2, y: 2 } });
    else await page.getByRole('button', { name: '关闭', exact: true }).click();
    const queued = page.getByRole('dialog', { name: '排队的窗口' });
    expect(await queued.evaluate(node => node.contains(document.activeElement))).toBe(true);
    expect(await page.getByRole('button', { name: '回退位置' }).evaluate(node => !!node.closest('[inert]'))).toBe(true);
    await page.getByRole('button', { name: '关闭后续窗口' }).click();
    await queued.waitFor({ state: 'hidden' });
    expect(await page.getByRole('button', { name: '回退位置' }).evaluate(node => node === document.activeElement)).toBe(true);
  });
});
