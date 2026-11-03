import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, firefox, webkit, type Browser } from 'playwright';
import { withFreshNavigation } from '../e2e/fresh-navigation-evidence.ts';

// Explicit transport fixture: an image response remains pending after DOMContentLoaded.
// This validates failure evidence and cleanup, not real Host navigation correctness.
describe.each(['chromium', 'firefox', 'webkit'] as const)('fresh navigation evidence in %s', engine => {
  let browser: Browser, server: Server, origin: string, privateRoot: string;
  beforeAll(async () => {
    privateRoot = await mkdtemp(join(tmpdir(), 'poster-navigation-evidence-'));
    server = createServer((request, response) => {
      if (request.url?.startsWith('/pending-image')) return;
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<html><body><h1>Actual reader</h1>${request.url === '/stall' ? '<img src="/pending-image?token=fixture-secret-sentinel">' : ''}</body></html>`);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browser = await { chromium, firefox, webkit }[engine].launch({ headless: true,
      ...(engine === 'firefox' && process.platform === 'win32' ? { executablePath: await realpath(firefox.executablePath()) } : {}) });
  }, 30000);
  afterAll(async () => {
    const cleanup: { resource: string; durationMs: number; status: string; error?: string }[] = [];
    const close = async (resource: string, work: () => Promise<unknown>) => {
      const start = Date.now(); console.info(`[fresh-cleanup] ${engine} ${resource} start`);
      try { await work(); cleanup.push({ resource, durationMs: Date.now() - start, status: 'closed' }); }
      catch (error) { cleanup.push({ resource, durationMs: Date.now() - start, status: 'failed', error: String(error) }); throw error; }
      finally { console.info(`[fresh-cleanup] ${engine} ${resource} settled after ${Date.now() - start}ms`); }
    };
    // Stop accepting first, then release the fixture's intentionally pending
    // image sockets. Neither server nor browser cleanup depends on the other.
    const results = await Promise.allSettled([
      close('server', () => new Promise<void>((done, fail) => {
        if (!server) { done(); return; }
        server.close(error => error ? fail(error) : done()); server.closeAllConnections();
      })),
      close('browser', () => browser?.close() ?? Promise.resolve()),
    ]);
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    try { if (privateRoot) await writeFile(join(privateRoot, 'cleanup.json'), JSON.stringify(cleanup, null, 2) + '\n', { flag: 'wx' }); }
    catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, 'Navigation fixture cleanup failed');
  }, 30000);
  const options = (name: string) => ({ browser, contextOptions: {}, privateRoot, name });
  const report = async (name: string) => JSON.parse(await readFile(join(privateRoot, name, 'report.json'), 'utf8'));
  const events = async (name: string) => (await readFile(join(privateRoot, name, 'events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));

  it('records successful load and closes the real context without retaining a success trace', async () => {
    const result = await withFreshNavigation(options('success'), async context => {
      const page = await context.newPage(); await page.goto(`${origin}/ready`); return page.locator('h1').innerText();
    });
    expect(result).toBe('Actual reader'); expect(browser.contexts()).toHaveLength(0);
    const evidence = await report('success'); expect(evidence.status).toBe('complete'); expect(evidence.budget.omitted).toBe(0);
    expect(evidence.states[0].document.readyState).toBe('complete'); expect(evidence.artifacts['trace.zip']).toBeUndefined();
    expect((await events('success')).some(row => row.type === 'load')).toBe(true);
    expect(evidence.lifecycle.cleanup.every((row: any) => row.status === 'closed')).toBe(true);
  }, 15000);

  it.each(['navigation', 'capture', 'trace', 'close'] as const)('preserves the navigation timeout and handles %s failure before final publication', async kind => {
    let primary: unknown, failure: any;
    try { await withFreshNavigation(options(kind), async context => {
      const page = await context.newPage();
      if (kind === 'capture') vi.spyOn(page, 'screenshot').mockRejectedValue(new Error('injected capture failure'));
      if (kind === 'trace') { const stop = context.tracing.stop.bind(context.tracing); vi.spyOn(context.tracing, 'stop').mockImplementation(async options => { await stop(options); throw new Error('injected trace failure'); }); }
      if (kind === 'close') { const close = context.close.bind(context); vi.spyOn(context, 'close').mockImplementation(async options => { await close(options); throw new Error('injected close failure'); }); }
      try { await page.goto(`${origin}/stall`, { timeout: 1000 }); } catch (error) { primary = error; throw error; }
    }); } catch (error) { failure = error; } finally { vi.restoreAllMocks(); }
    expect(primary).toBeDefined(); expect(String(primary)).toContain('page.goto: Timeout');
    if (kind === 'navigation' && engine !== 'webkit') expect(failure).toBe(primary);
    else {
      expect(failure).toBeInstanceOf(AggregateError); expect(failure.cause).toBe(primary); expect(failure.errors[0]).toBe(primary);
      if (kind !== 'navigation') expect(failure.errors.some((error: unknown) => String(error).includes(`injected ${kind} failure`))).toBe(true);
    }
    expect(browser.contexts()).toHaveLength(0);
    const evidence = await report(kind), rows = await events(kind);
    expect(evidence.status).toBe('failed'); expect(evidence.lifecycle.primaryFailure).toBe(String(primary));
    expect(evidence.lifecycle.cleanup.every((row: any) => row.attempted)).toBe(true);
    expect(evidence.states[0].document.readyState).toBe('interactive');
    const navigationHash = createHash('sha256').update(`${origin}/stall`).digest('hex');
    // Firefox may emit initial about:blank load; only the requested document counts.
    expect(rows.some(row => row.type === 'domcontentloaded' && row.urlSha256 === navigationHash)).toBe(true);
    expect(rows.some(row => row.type === 'load' && row.urlSha256 === navigationHash)).toBe(false);
    const expectedHash = createHash('sha256').update(`${origin}/pending-image?token=fixture-secret-sentinel`).digest('hex');
    expect(evidence.states[0].inflight.some((request: any) => request.resourceType === 'image' && request.urlSha256 === expectedHash)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('fixture-secret-sentinel');
    expect(evidence.artifacts['trace.zip'].bytes).toBeGreaterThan(100);
    if (kind === 'capture') expect(evidence.states[0].screenshotFailure).toContain('injected capture failure');
    else if (engine === 'webkit') {
      // Actual WebKit failure, not a bypass of its font wait: the original timeout
      // and failed screenshot remain explicit while network/trace and cleanup survive.
      expect(evidence.states[0].screenshotFailure).toContain('page.screenshot: Timeout 3000ms exceeded');
      expect(evidence.states[0].screenshotFailure).toContain('waiting for fonts to load');
      expect(evidence.artifacts['page-1-failure.png']).toBeUndefined();
    } else expect(evidence.artifacts['page-1-failure.png'].bytes).toBeGreaterThan(100);
  }, 20000);

  it('fails explicitly when real navigation events exceed the diagnostic budget', async () => {
    await expect(withFreshNavigation({ ...options('budget'), budget: { maxEvents: 1 } }, async context => {
      const page = await context.newPage(); await page.goto(`${origin}/ready`);
    })).rejects.toThrow('event budget');
    const evidence = await report('budget'); expect(evidence.status).toBe('failed'); expect(evidence.budget.omitted).toBeGreaterThan(0);
    expect(evidence.budget.accepted).toBe(1); expect(browser.contexts()).toHaveLength(0);
  }, 15000);

  it('keeps the navigation error primary when its event budget overflowed first', async () => {
    let primary: unknown, failure: any;
    try { await withFreshNavigation({ ...options('budget-and-timeout'), budget: { maxEvents: 1 } }, async context => {
      const page = await context.newPage();
      try { await page.goto(`${origin}/stall`, { timeout: 1000 }); } catch (error) { primary = error; throw error; }
    }); } catch (error) { failure = error; }
    expect(primary).toBeDefined(); expect(failure).toBeInstanceOf(AggregateError);
    expect(failure.cause).toBe(primary); expect(failure.errors[0]).toBe(primary);
    expect(failure.errors.some((error: unknown) => String(error).includes('event budget'))).toBe(true);
    const evidence = await report('budget-and-timeout'); expect(evidence.lifecycle.primaryFailure).toBe(String(primary));
    expect(evidence.budget.omitted).toBeGreaterThan(0); expect(evidence.artifacts['trace.zip'].bytes).toBeGreaterThan(100);
    expect(evidence.lifecycle.cleanup.every((row: any) => row.attempted)).toBe(true); expect(browser.contexts()).toHaveLength(0);
  }, 20000);
});
