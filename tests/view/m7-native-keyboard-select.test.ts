import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { selectOption } from '../e2e/m7-workflow.ts';

/** Native controls, including the disabled placeholder used by a multi-type
 * Host catalog. This fixture has no Host persistence or acceptance claim. */
describe('M7 native keyboard select traversal', () => {
  let browser: Browser, page: Page;
  const failures: string[] = [];
  beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
  beforeEach(async () => {
    failures.length = 0;
    page = await browser.newPage();
    page.on('pageerror', error => failures.push(error.message));
  });
  afterEach(async () => { await page.close(); expect(failures).toEqual([]); });
  afterAll(async () => { await browser?.close(); });

  async function fixture(options: string) {
    await page.setContent(`<label for="type">Document type</label><select id="type">${options}</select><button>After</button>`);
    await page.locator('select').evaluate(select => {
      if (!(select instanceof HTMLSelectElement)) throw new Error('Fixture select is missing');
      (window as any).selectionEvents = [];
      select.addEventListener('change', event => (window as any).selectionEvents.push({ value: select.value, trusted: event.isTrusted }));
    });
    return page.getByLabel('Document type', { exact: true });
  }

  it('selects the first and middle types when the catalog has a disabled placeholder', async () => {
    const select = await fixture('<option value="" disabled selected>Choose</option><option value="first">First</option><option value="middle">Middle</option><option value="last">Last</option>');
    for (const value of ['first', 'middle', 'last', 'first']) {
      await selectOption(page, select, value, 'keyboard');
      expect(await select.inputValue()).toBe(value);
    }
    const events = await page.evaluate(() => (window as any).selectionEvents as { value: string; trusted: boolean }[]);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every(event => event.trusted)).toBe(true);
  });

  it('skips disabled options and disabled optgroups while moving between enabled values', async () => {
    const select = await fixture('<option value="first">First</option><option value="disabled" disabled>Disabled</option><optgroup label="Unavailable" disabled><option value="group-disabled">Group disabled</option></optgroup><option value="middle">Middle</option><option value="last" selected>Last</option>');
    for (const value of ['middle', 'first', 'last']) {
      await selectOption(page, select, value, 'keyboard');
      expect(await select.inputValue()).toBe(value);
    }
  });

  it('retains the single-type catalog and the ordinary export-select behavior', async () => {
    let select = await fixture('<option value="only">Only</option>');
    await selectOption(page, select, 'only', 'keyboard');
    expect(await select.inputValue()).toBe('only');
    select = await fixture('<option value="poster">Poster</option><option value="png">PNG</option><option value="pdf" selected>PDF</option>');
    for (const value of ['png', 'poster', 'pdf']) {
      await selectOption(page, select, value, 'keyboard');
      expect(await select.inputValue()).toBe(value);
    }
  });
});
