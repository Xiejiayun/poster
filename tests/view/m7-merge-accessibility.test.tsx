import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { createM7UiFixture } from './m7-ui-fixture.js';

/** Local controller fixture checks UI announcements only; persistence remains covered by M6 integration. */
describe('M7 nonmodal merge review focus and truthful announcements', () => {
  let fixture: Awaited<ReturnType<typeof createM7UiFixture>>, page: Page;
  beforeAll(async () => { fixture = await createM7UiFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';import MergePanel from './packages/view-poster/src/merge-panel.tsx';
    import './packages/view-poster/src/styles.css';import './packages/view-poster/src/studio.css';
    const listeners=new Set();const emit=()=>{for(const listener of listeners)listener()};let finish;
    const controller={phase:'review',busy:false,error:null,reviewRevision:0,choices:{},issues:[],formalMatch:false,hasSource:false,hasMerge:false,canCancel:false,canConfirm:false,
      conflicts:[{id:'conflict-A',target:'标题',fields:['fill'],kind:'property',allowedChoices:['local','remote'],candidates:{base:{present:false},local:{present:false},remote:{present:false}}}],
      subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener)},reviewPreview(){return null},
      async choose(id,choice){this.choices={...this.choices,[id]:choice};this.busy=true;emit();await new Promise(resolve=>{finish=phase=>{this.phase=phase;this.busy=false;this.error=phase==='review'?null:'选择未持久保存';emit();resolve()}})},
      async confirm(){this.busy=true;this.canConfirm=false;emit();await new Promise(resolve=>{finish=phase=>{this.phase=phase;this.busy=false;emit();resolve()}})}
    };
    window.m7Merge={finish:phase=>finish(phase),enableConfirm:()=>{controller.canConfirm=true;emit()},setCandidate:state=>{controller.conflicts=[];Object.assign(controller,state);emit()}};
    const session={status:'待审查',recoveryController:controller,recoveryBlocked:true,completedRecoveries:[],conflict:false};
    createRoot(document.getElementById('root')).render(<><MergePanel session={session} host={{}}/><button>外部文档入口</button></>);
  `); }, 30000);
  beforeEach(async () => { page = await fixture.browser.newPage(); await page.goto(fixture.origin); });
  afterEach(async () => { await page.close(); });
  afterAll(async () => { await fixture.close(); });
  it('announces only after review persistence resolves and retains the chosen button focus', async () => {
    const button = page.getByRole('button', { name: '我的修改', exact: true }); await button.click();
    expect(await page.locator('.merge-review [role=status]').textContent()).toBe('');
    await page.evaluate(() => (window as any).m7Merge.finish('review'));
    await page.waitForFunction(() => document.querySelector('.merge-review [role=status]')?.textContent?.includes('选择已持久保存'));
    expect(await button.evaluate(node => node === document.activeElement)).toBe(true);
  });
  it.each(['failed', 'unknown'])('does not announce success when the controller resolves with phase %s', async phase => {
    await page.getByRole('button', { name: '我的修改', exact: true }).click();
    await page.evaluate(phase => (window as any).m7Merge.finish(phase), phase);
    await page.getByText('选择未持久保存', { exact: true }).waitFor(); expect(await page.locator('.merge-review [role=status]').textContent()).toBe('');
  });
  it('allows Tab to leave the region and never treats Escape as cancellation', async () => {
    expect(await page.getByRole('dialog').count()).toBe(0);
    await page.getByText('查看三方内容', { exact: true }).focus(); await page.keyboard.press('Escape'); await page.keyboard.press('Tab');
    expect(await page.getByRole('button', { name: '外部文档入口', exact: true }).evaluate(node => node === document.activeElement)).toBe(true);
  });
  it('continues confirmation focus at the stable region after its button is removed', async () => {
    await page.evaluate(() => (window as any).m7Merge.enableConfirm());
    await page.getByRole('button', { name: '确认并保存合并版本', exact: true }).click();
    const region = page.getByRole('region', { name: '版本合并审查', exact: true });
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'merge-review');
    await page.evaluate(() => (window as any).m7Merge.finish('complete'));
    await page.getByText('上次恢复已完成，备份继续保留。', { exact: true }).waitFor();
    expect(await region.evaluate(node => node === document.activeElement)).toBe(true);
    expect(await page.getByRole('dialog').count()).toBe(0);
  });
  it('does not pull focus back when the user leaves during confirmation', async () => {
    await page.evaluate(() => (window as any).m7Merge.enableConfirm());
    await page.getByRole('button', { name: '确认并保存合并版本', exact: true }).click();
    const external = page.getByRole('button', { name: '外部文档入口', exact: true }); await external.focus();
    await page.evaluate(() => (window as any).m7Merge.finish('complete'));
    await page.getByText('上次恢复已完成，备份继续保留。', { exact: true }).waitFor();
    expect(await external.evaluate(node => node === document.activeElement)).toBe(true);
  });
  it.each([
    { name: 'ready candidate', canConfirm: true, formalMatch: false, error: null, visible: true },
    { name: 'capacity rejection', canConfirm: false, formalMatch: false, error: '合并候选数量超限：21 / 20', visible: false },
    { name: 'persistence still pending', canConfirm: false, formalMatch: false, error: null, visible: false },
    { name: 'matching formal version', canConfirm: true, formalMatch: true, error: null, visible: false },
  ])('shows the new-version prompt only for a confirmable $name', async ({ canConfirm, formalMatch, error, visible }) => {
    await page.evaluate(state => (window as any).m7Merge.setCandidate(state), { canConfirm, formalMatch, error });
    const prompt = page.getByText('双方修改可自动组合。请确认后保存为新的正式版本。', { exact: true });
    await page.waitForFunction(expected => Boolean(document.querySelector('.merge-review')?.textContent?.includes('双方修改可自动组合')) === expected, visible);
    expect(await prompt.count()).toBe(visible ? 1 : 0);
    if (error) expect(await page.getByRole('alert').textContent()).toBe(error);
    const confirm = page.getByRole('button', { name: formalMatch ? '确认使用正式版本' : '确认并保存合并版本', exact: true });
    expect(await confirm.isEnabled()).toBe(canConfirm);
  });
});
