import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFile, realpath } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, firefox, webkit, type Browser, type BrowserContext, type Page } from 'playwright';
import { activateAndWaitFor } from '../e2e/m7-workflow.ts';
import { VerificationLifecycle, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';
import type { LifecycleEvidence } from '../../scripts/verification-contract.ts';

/** Explicit native-control fixture, not a Host integration result. Only the
 * first real Tab is delayed to separate navigation time from event timeout. */
describe.each(['chromium', 'firefox', 'webkit'] as const)('M7 activation events in %s', engine => {
  let browser: Browser, context: BrowserContext, page: Page;
  const errors: string[] = [], payload = '原始下载字节';
  beforeAll(async () => {
    browser = await { chromium, firefox, webkit }[engine].launch({ headless: true,
      ...(engine === 'firefox' && process.platform === 'win32' ? { executablePath: await realpath(firefox.executablePath()) } : {}) });
  }, 30000);
  beforeEach(async () => {
    errors.length = 0; context = await browser.newContext(); page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent(`<button>Start</button><button id="download" onclick="document.getElementById('payload').click()">Download</button><a id="payload" hidden download="键盘.txt" href="data:text/plain;base64,${Buffer.from(payload).toString('base64')}">Payload</a><input id="file" type="file"><button id="none">No download</button><button id="disabled" disabled>Disabled</button><script>window.activations=[];document.addEventListener('click',event=>window.activations.push({id:event.target.id,trusted:event.isTrusted}));</script>`);
  });
  afterEach(async () => { vi.restoreAllMocks(); await context?.close(); expect(errors).toEqual([]); });
  afterAll(async () => { await browser?.close(); });
  function slowFirstTab() {
    const press = page.keyboard.press.bind(page.keyboard); let delayed = false;
    vi.spyOn(page.keyboard, 'press').mockImplementation(async (key, options) => {
      if (!delayed && key === 'Tab') { delayed = true; await delay(1200); }
      return press(key, options);
    });
  }
  it('starts the unchanged download deadline after slow native keyboard navigation', async () => {
    slowFirstTab();
    const download = await activateAndWaitFor(page, page.locator('#download'), 'keyboard', () => page.waitForEvent('download', { timeout: 1000 }));
    expect(download.suggestedFilename()).toBe('键盘.txt'); expect(await download.failure()).toBeNull();
    expect(await readFile((await download.path())!, 'utf8')).toBe(payload);
    expect(await page.evaluate(() => (window as any).activations)).toContainEqual({ id: 'download', trusted: true });
  }, 15000);
  it('observes a real file chooser after navigation longer than its event deadline', async () => {
    slowFirstTab();
    const chooser = await activateAndWaitFor(page, page.locator('#file'), 'keyboard', () => page.waitForEvent('filechooser', { timeout: 1000 }));
    await chooser.setFiles({ name: 'original.txt', mimeType: 'text/plain', buffer: Buffer.from(payload) });
    expect(await page.locator('#file').evaluate(node => (node as HTMLInputElement).files?.[0]?.name)).toBe('original.txt');
  }, 15000);
  it('subscribes before an immediate pointer-triggered download', async () => {
    const download = await activateAndWaitFor(page, page.locator('#download'), 'mouse', () => page.waitForEvent('download', { timeout: 1000 }));
    expect(await readFile((await download.path())!, 'utf8')).toBe(payload);
    expect(await page.evaluate(() => (window as any).activations)).toContainEqual({ id: 'download', trusted: true });
  });
  it.each(['missing-event', 'failed-action'] as const)('preserves %s as failure and completes lifecycle cleanup', async kind => {
    const lifecycle = new VerificationLifecycle(['fixture-context', 'fixture-trace'], { pageErrors: [], unexpectedConsole: [] });
    const closed: string[] = [];
    lifecycle.own('fixture-context', async () => { await context.close(); closed.push('context'); });
    await context.tracing.start({ screenshots: true, snapshots: true });
    lifecycle.own('fixture-trace', async () => { await context.tracing.stop(); closed.push('trace'); });
    let evidence: LifecycleEvidence | undefined, captured = false;
    page.setDefaultTimeout(100);
    const work = runWithLifecycle({ lifecycle, business: async () => {
      await activateAndWaitFor(page, page.locator(kind === 'missing-event' ? '#none' : '#disabled'), 'mouse',
        () => page.waitForEvent('download', { timeout: kind === 'missing-event' ? 100 : 2000 }));
    }, failureArtifacts: async () => { expect((await page.screenshot()).length).toBeGreaterThan(100); captured = true; },
    publish: async value => { evidence = value; } });
    await expect(work).rejects.toThrow(kind === 'missing-event' ? /waiting for event "download"/ : /locator.click/);
    expect(captured).toBe(true); expect(evidence?.outcome).toBe('failed');
    expect(evidence?.cleanup).toEqual(['fixture-context', 'fixture-trace'].map(resource => ({ resource, acquired: true, attempted: true, status: 'closed' })));
    expect(closed).toEqual(['trace', 'context']);
    expect(page.isClosed()).toBe(true); expect(browser.contexts()).not.toContain(context);
  }, 15000);
});
