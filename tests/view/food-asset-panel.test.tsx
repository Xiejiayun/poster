import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Frame, Page } from 'playwright';
import { createM7UiFixture } from './m7-ui-fixture.js';

/** UI-only fixture: archive/Host integrity and image admission are tested separately. */
describe('food asset catalog panel', () => {
  let fixture: Awaited<ReturnType<typeof createM7UiFixture>>, page: Page, frame: Frame;
  beforeAll(async () => {
    fixture = await createM7UiFixture(`
      import React from 'react'; import {createRoot} from 'react-dom/client';
      import {FoodAssetPanel} from './packages/view-poster/src/food-asset-panel.tsx';
      import {ResourcePanel} from './packages/view-poster/src/resource-panel.tsx';
      import './packages/view-poster/src/styles.css'; import './packages/view-poster/src/studio.css';
      const root=createRoot(document.getElementById('root'));
      const test=window.foodPanel={loaded:[],inserted:[],retries:0,fail:false,busy:null,error:'',loading:false};
      const bytes=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),v=>v.charCodeAt(0));
      const assets=Array.from({length:25},(_,index)=>({id:'food-'+index,name:'食物 '+index,category:index<12?'面点':'饮品',tags:['food','tag-'+index],style:index%2?'自然光环境摄影':'现代扁平色块插画，带较多芝麻、葱花与脆底装饰细节',type:index%2?'photography':'illustration_2d',transparent:index%2===0,width:1024,height:1024,mediaType:'image/webp',byteLength:1,sha256:'f'.repeat(64),file:'images/food-'+index+'.webp',thumbnail:{}}));
      const pack={assets,async loadThumbnail(id){test.loaded.push(id);if(test.fail)throw new Error('预览数据损坏');return{bytes,asset:{mediaType:'image/png'}}}};
      const noop=()=>{};
      const draw=()=>root.render(<ResourcePanel schemaVersion={4} tab="elements" elementCount={0} layers={null}
        onClose={noop} onTemplate={noop} onShape={noop} onText={noop} onSvg={noop} onIllustration={noop} onPalette={noop} onColor={noop} onUpload={noop} onImport={noop} onComponent={noop} onImportComponent={noop}
        foodAssetPanel={globalQuery=><FoodAssetPanel pack={test.loading||test.error?null:pack} loading={test.loading} error={test.error} globalQuery={globalQuery} loadingId={test.busy} blocked={false} onRetry={()=>test.retries++} onInsert={id=>test.inserted.push(id)}/>}/>);
      test.update=values=>{Object.assign(test,values);draw()};draw();
    `, { opaqueOrigin: true });
  }, 30000);
  beforeEach(async () => {
    page = await fixture.browser.newPage({ viewport: { width: 1400, height: 1100 } });
    // Unrelated autumn bytes are not exercised here: the empty module produces
    // its normal, visible validation failure instead of a network console error.
    await page.route('**/photo-*.mjs*', route => route.fulfill({ contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': 'null' }, body: "export const base64='';" }));
    await page.goto(`${fixture.origin}/opaque`);
    frame = page.frames().find(candidate => candidate.url() === `${fixture.origin}/`)!;
    await frame.getByTestId('food-pack-status').waitFor();
  });
  afterEach(async () => { await page.close(); });
  afterAll(async () => { await fixture.close(); });

  it('loads one page of previews, keeps photographs distinct, and pages by keyboard', async () => {
    await frame.getByTestId('food-asset-food-23').locator('img').waitFor();
    expect(await frame.locator('.food-asset-card').count()).toBe(24);
    expect(await frame.evaluate(() => (window as any).foodPanel.loaded)).toHaveLength(24);
    expect(await frame.getByTestId('food-pack-status').innerText()).toBe('25 张 · 12 摄影 · 13 透明');
    expect(await frame.getByTestId('food-asset-food-1').locator('.food-asset-preview').getAttribute('class')).not.toContain('transparent');
    const next = frame.getByRole('button', { name: '下一页餐饮素材' }); await next.focus(); await next.press('Enter');
    await frame.getByTestId('food-asset-food-24').locator('img').waitFor();
    expect(await frame.locator('.food-asset-card').count()).toBe(1);
    expect(await frame.evaluate(() => document.activeElement?.id)).toBe('food-asset-heading');
    expect(await frame.getByRole('button', { name: '下一页餐饮素材' }).isDisabled()).toBe(true);
  });

  it('combines name/tag searches with category, type and style filters', async () => {
    await frame.getByLabel('餐饮分类', { exact: true }).selectOption('面点');
    await frame.getByLabel('餐饮类型', { exact: true }).selectOption('illustration_2d');
    await frame.getByLabel('餐饮风格', { exact: true }).selectOption('扁平插画');
    expect(await frame.locator('.food-asset-card').count()).toBe(6);
    await frame.getByLabel('搜索素材', { exact: true }).fill('tag-10');
    expect(await frame.locator('.food-asset-card').count()).toBe(1);
    expect(await frame.getByTestId('food-asset-food-10').count()).toBe(1);
    await frame.getByLabel('搜索素材', { exact: true }).fill('不存在');
    await frame.getByText('没有找到匹配的餐饮素材。', { exact: true }).waitFor();
  });

  it('respects the outer search and collection so autumn browsing never shows unrelated food cards', async () => {
    await frame.getByLabel('搜索素材', { exact: true }).fill('tag-10');
    expect(await frame.locator('.food-asset-card').count()).toBe(1);
    await frame.getByLabel('搜索素材', { exact: true }).fill('');
    await frame.getByRole('button', { name: '秋日市集', exact: true }).click();
    expect(await frame.getByTestId('food-asset-panel').count()).toBe(0);
    expect(await frame.locator('.illustration-card').count()).toBe(10);
    await frame.getByRole('button', { name: '餐饮食品', exact: true }).click();
    expect(await frame.locator('.food-asset-card').count()).toBe(24);
    expect(await frame.locator('.illustration-card').count()).toBe(0);
    expect(await frame.getByRole('button', { name: '添加矩形', exact: true }).count()).toBe(0);
  });

  it('emits click and drag identities and blocks repeat insertion while admission is pending', async () => {
    const card = frame.getByTestId('food-asset-food-0'); await card.locator('img').waitFor(); await card.click();
    expect(await frame.evaluate(() => (window as any).foodPanel.inserted)).toEqual(['food-0']);
    const transfer = await frame.evaluateHandle(() => new DataTransfer());
    await card.dispatchEvent('dragstart', { dataTransfer: transfer });
    expect(JSON.parse(await transfer.evaluate(value => value.getData('application/x-poster-resource')))).toEqual({ kind: 'food-asset', id: 'food-0' });
    await transfer.dispose();
    await frame.evaluate(() => (window as any).foodPanel.update({ busy: 'food-0' }));
    await frame.waitForFunction(() => document.querySelectorAll('.food-asset-card:disabled').length === 24);
    expect(await card.getAttribute('draggable')).toBe('false');
  });

  it('offers explicit catalog and preview retries without inserting on failure', async () => {
    await frame.evaluate(() => (window as any).foodPanel.update({ error: '素材库暂时不可用' }));
    await frame.getByRole('button', { name: '重新加载餐饮素材库' }).click();
    expect(await frame.evaluate(() => (window as any).foodPanel.retries)).toBe(1);
    await frame.evaluate(() => (window as any).foodPanel.update({ error: '', fail: true }));
    const retry = frame.getByRole('button', { name: '重试餐饮预览 食物 0', exact: true }); await retry.waitFor();
    const count = await frame.evaluate(() => (window as any).foodPanel.loaded.length);
    expect(await frame.evaluate(() => (window as any).foodPanel.inserted)).toEqual([]);
    await frame.evaluate(() => (window as any).foodPanel.update({ fail: false })); await retry.click();
    await frame.getByTestId('food-asset-food-0').locator('img').waitFor();
    expect(await frame.evaluate(() => (window as any).foodPanel.loaded.length)).toBe(count + 1);
    expect(await frame.evaluate(() => (window as any).foodPanel.inserted)).toEqual([]);
  });
});
