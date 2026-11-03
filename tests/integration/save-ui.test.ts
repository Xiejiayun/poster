import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { waitForSavedVersion } from '../e2e/save-ui.ts';

// Explicit DOM fixture for the E2E wait adapter, not a Host persistence test.
let browser: Browser, page: Page;
beforeAll(async () => { browser = await chromium.launch(); });
beforeEach(async () => { page = await browser.newPage(); });
afterEach(async () => { await page?.close(); });
afterAll(async () => { await browser?.close(); });

async function fixture(mode: 'success' | 'storage-failure' | 'conflict' | 'draft-after-commit') {
  await page.evaluate(mode => {
    const frame = document.createElement('iframe'); frame.id = 'save-fixture'; frame.setAttribute('sandbox', 'allow-scripts');
    frame.srcdoc = `<!doctype html><main data-testid="poster-editor" data-version="3"><div id="poster-save-state">尚未保存</div><button data-testid="save-version">保存</button><canvas></canvas></main><script>
      const editor=document.querySelector('main'), button=document.querySelector('button'), status=document.querySelector('#poster-save-state');
      button.onclick=()=>{
        button.disabled=true; status.textContent='正在提交';
        setTimeout(()=>{
          if('${mode}'==='success') { editor.dataset.version='4'; status.textContent='已保存为 v4'; setTimeout(()=>{button.disabled=false},80); }
          if('${mode}'==='storage-failure') { status.textContent='保存失败，草稿已保留'; button.disabled=false; }
          if('${mode}'==='conflict') { status.textContent='版本冲突，草稿已保留'; button.disabled=false; }
          if('${mode}'==='draft-after-commit') { editor.dataset.version='4'; status.textContent='已保存为 v4'; setTimeout(()=>{status.textContent='已保存为 v4，但本地草稿保存失败';button.disabled=false},80); }
        },80);
      };
    </script>`;
    document.body.appendChild(frame);
  }, mode);
  const editor = page.frameLocator('#save-fixture');
  await editor.getByTestId('save-version').click();
  return editor;
}

test('waits for the exact formal version and post-commit draft completion', async () => {
  const editor = await fixture('success'); await waitForSavedVersion(editor, 4);
  expect(await editor.getByTestId('poster-editor').getAttribute('data-version')).toBe('4');
  expect(await editor.getByTestId('save-version').isEnabled()).toBe(true);
  expect(await editor.locator('#poster-save-state').innerText()).toBe('已保存为 v4');
}, 15000);

test.each(['storage-failure', 'conflict', 'draft-after-commit'] as const)('reports %s without waiting for an uncommitted version', async mode => {
  const editor = await fixture(mode);
  await expect(waitForSavedVersion(editor, 4)).rejects.toThrow(/Host save did not complete/);
  expect(await editor.getByTestId('poster-editor').getAttribute('data-version')).toBe(mode === 'draft-after-commit' ? '4' : '3');
}, 15000);
