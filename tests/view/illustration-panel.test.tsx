import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Frame, Page } from 'playwright';
import { PHOTO_RESOURCES } from '../../packages/view-poster/src/photo-library.js';
import { createM7UiFixture } from './m7-ui-fixture.js';

const entries = PHOTO_RESOURCES.filter(resource => resource.collection === 'autumn-market-v1');
const pumpkin = entries.find(resource => resource.id === 'autumn-market-pumpkin')!;

describe('transparent illustration resource panel', () => {
  let fixture: Awaited<ReturnType<typeof createM7UiFixture>>, page: Page, frame: Frame;
  const modules = new Map<string, string>();
  let failPumpkin = false;
  const requests: string[] = [];
  beforeAll(async () => {
    for (const resource of entries) {
      const bytes = await readFile(resolve(import.meta.dirname, '../../packages/view-poster/assets/photos', resource.file));
      modules.set(`/${resource.module}`, `export const base64=${JSON.stringify(bytes.toString('base64'))};`);
    }
    fixture = await createM7UiFixture(`
      import React from 'react'; import {createRoot} from 'react-dom/client';
      import {ResourcePanel} from './packages/view-poster/src/resource-panel.tsx';
      import './packages/view-poster/src/styles.css'; import './packages/view-poster/src/studio.css';
      const root=createRoot(document.getElementById('root')), noop=()=>{};
      const test=window.illustrationPanel={inserted:[],loading:null};
      const draw=()=>root.render(<ResourcePanel schemaVersion={4} tab="elements" elementCount={0} layers={null}
        loadingIllustration={test.loading} onClose={noop} onTemplate={noop} onShape={noop} onText={noop} onSvg={noop}
        onIllustration={id=>test.inserted.push(id)} onPalette={noop} onColor={noop} onUpload={noop} onImport={noop}
        onComponent={noop} onImportComponent={noop}/>);
      test.setLoading=id=>{test.loading=id;draw()};draw();
    `, { opaqueOrigin: true });
  }, 30000);
  beforeEach(async () => {
    requests.length = 0; failPumpkin = false;
    page = await fixture.browser.newPage({ viewport: { width: 1400, height: 1100 } });
    await page.route('**/photo-autumn-market-*.mjs*', async route => {
      const url = new URL(route.request().url()); requests.push(url.pathname + url.search);
      await route.fulfill({ status: failPumpkin && url.pathname === `/${pumpkin.module}` ? 503 : 200,
        contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': 'null' },
        body: failPumpkin && url.pathname === `/${pumpkin.module}` ? 'Unavailable local asset' : modules.get(url.pathname)! });
    });
  });
  const open = async () => {
    await page.goto(`${fixture.origin}/opaque`);
    frame = page.frames().find(candidate => candidate.url() === `${fixture.origin}/`)!;
    await frame.getByRole('heading', { name: '让创意更有表现力' }).waitFor();
  };
  afterEach(async () => { await page.close(); });
  afterAll(async () => { await fixture.close(); });

  it('finds all ten cutouts by collection and searches Chinese names and English tags without photographs', async () => {
    await open(); await frame.getByRole('button', { name: '秋日市集', exact: true }).click();
    expect(await frame.locator('.illustration-card').count()).toBe(10);
    expect(await frame.getByRole('button', { name: /^添加素材 / }).count()).toBe(10);
    await frame.getByRole('textbox', { name: '搜索素材' }).fill('绿釉咖啡杯');
    expect(await frame.locator('.illustration-card').count()).toBe(1);
    await frame.getByRole('textbox', { name: '搜索素材' }).fill('coffee-cup');
    expect(await frame.getByTestId('illustration-autumn-market-coffee-cup').count()).toBe(1);
    await frame.getByRole('textbox', { name: '搜索素材' }).fill('不存在的插画');
    expect(await frame.getByText('没有找到匹配的插画。').count()).toBe(1);
  });

  it('loads real previews, emits one insertion, exposes a drag payload and disables repeats while inserting', async () => {
    await open(); const card = frame.getByTestId('illustration-autumn-market-pumpkin');
    await card.locator('img').waitFor();
    expect(await card.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(pumpkin.width);
    await card.click();
    expect(await frame.evaluate(() => (window as any).illustrationPanel.inserted)).toEqual([pumpkin.id]);
    const transfer = await frame.evaluateHandle(() => new DataTransfer());
    await card.dispatchEvent('dragstart', { dataTransfer: transfer });
    expect(JSON.parse(await transfer.evaluate(value => value.getData('application/x-poster-resource')))).toEqual({ kind: 'illustration', id: pumpkin.id });
    await transfer.dispose();
    await frame.evaluate(id => (window as any).illustrationPanel.setLoading(id), pumpkin.id);
    await frame.waitForFunction(() => document.querySelectorAll('.illustration-card:disabled').length === 10);
    expect(await card.getAttribute('draggable')).toBe('false');
    await frame.evaluate(() => (window as any).illustrationPanel.setLoading(null));
    await card.click(); expect(await frame.evaluate(() => (window as any).illustrationPanel.inserted)).toEqual([pumpkin.id, pumpkin.id]);
  });

  it('offers an explicit retry after a failed local preview without inserting a placeholder or retrying automatically', async () => {
    failPumpkin = true; await open();
    const retry = frame.getByRole('button', { name: `重试加载 ${pumpkin.name}`, exact: true });
    await retry.waitFor();
    expect(requests.filter(path => path.startsWith(`/${pumpkin.module}`))).toEqual([`/${pumpkin.module}`]);
    expect(await frame.evaluate(() => (window as any).illustrationPanel.inserted)).toEqual([]);
    failPumpkin = false; await retry.click();
    await frame.getByTestId('illustration-autumn-market-pumpkin').locator('img').waitFor();
    expect(requests.filter(path => path.startsWith(`/${pumpkin.module}`))).toEqual([`/${pumpkin.module}`, `/${pumpkin.module}?retry=1`]);
    expect(await frame.evaluate(() => (window as any).illustrationPanel.inserted)).toEqual([]);
  });
});
