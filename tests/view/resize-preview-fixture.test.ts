import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser, type Page } from 'playwright';
import { ResizePreviewFixture } from './resize-preview-fixture.js';

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function messages(error: unknown): string[] {
  if (!(error instanceof Error)) return [String(error)];
  return [error.message, ...(error.cause === undefined ? [] : messages(error.cause)),
    ...(error instanceof AggregateError ? error.errors.flatMap(messages) : [])];
}

describe('resize preview fixture lifecycle in Chromium', () => {
  let browser: Browser, server: Server, origin: string;
  const fixtures: ResizePreviewFixture[] = [];
  const releasePending: (() => void)[] = [];
  beforeAll(async () => {
    server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname === '/') {
        response.setHeader('Content-Type', 'text/html');
        response.end(`<html><head><link rel="stylesheet" href="/test.css"><script type="module" src="/test.js?case=${url.searchParams.get('case')}"></script></head><body></body></html>`);
      } else if (url.pathname === '/test.css') {
        response.setHeader('Content-Type', 'text/css'); response.end('body { margin: 0; }');
      } else if (url.pathname === '/test.js') {
        response.setHeader('Content-Type', 'text/javascript');
        const mode = url.searchParams.get('case');
        response.end(mode === 'before' ? `throw new Error('bootstrap before API');`
          : mode === 'partial' ? `window.resizeTest={session:{dispose:async()=>window.recordCleanup('session')}};throw new Error('bootstrap after partial API');`
          : `window.resizeTest={unmount(){},session:{dispose(){}},resources:{releaseUnusedPageResources(){}}};document.body.innerHTML='<main data-testid="poster-editor">Ready</main>';`);
      } else { response.statusCode = 404; response.end(); }
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  });
  afterEach(async () => {
    // Test failures must also release browser resources owned by these failure-injection regressions.
    for (const release of releasePending.splice(0)) release();
    await Promise.all(browser.contexts().map(context => context.close()));
    for (const fixture of fixtures.splice(0)) {
      await fixture.settled();
      expect(fixture.takeErrors()).toEqual([]);
    }
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    const close = async (phase: 'browser-close' | 'server-close', operation: () => Promise<void>) => {
      const started = performance.now();
      const report = (state: 'started' | 'passed' | 'failed') => console.info('[resize-preview suite cleanup]',
        JSON.stringify({ phase, state, elapsedMs: Math.round(performance.now() - started) }));
      report('started');
      try { await operation(); report('passed'); }
      catch (error) { report('failed'); throw error; }
    };
    // Each owned resource starts cleanup even if the other close operation remains pending.
    const results = await Promise.allSettled([
      ...(browser ? [close('browser-close', () => browser.close())] : []),
      ...(server ? [close('server-close', () => new Promise<void>((done, reject) => {
        server.close(error => error ? reject(error) : done());
      }))] : []),
    ]);
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, 'Resize fixture suite cleanup failures');
  });

  function make(mode = 'ready', options: { newPage?: () => Promise<Page>; report?: () => void; disposalTimeoutMs?: number } = {}) {
    const reports: ReturnType<ResizePreviewFixture['snapshot']>[] = [];
    const fixture = new ResizePreviewFixture({ origin: `${origin}/?case=${mode}`, ...options,
      newPage: options.newPage ?? (() => browser.newPage()),
      report: snapshot => { reports.push(snapshot); options.report?.(); },
    });
    fixtures.push(fixture);
    return { fixture, reports };
  }

  it('records all four real setup phases, closes its page, and stays quiet on success', async () => {
    const { fixture, reports } = make();
    const page = await fixture.start();
    expect(fixture.snapshot().stages.map(stage => [stage.name, stage.state])).toEqual([
      ['create-page', 'passed'], ['goto-load', 'passed'], ['editor-visible', 'passed'], ['canvas-idle', 'passed'],
    ]);
    expect(fixture.snapshot().stages.every(stage => stage.elapsedMs >= 0 && stage.startedAfterMs !== undefined)).toBe(true);
    await fixture.finish();
    expect(page.isClosed()).toBe(true); expect(browser.contexts()).toHaveLength(0); expect(reports).toEqual([]);
  });

  it('retains the failed phase and script request cause without entering the business body or dereferencing an absent API', async () => {
    const page = await browser.newPage(); page.setDefaultTimeout(250);
    // Only the deliberately missing editor gets a short wait; navigation keeps the normal hook budget.
    page.setDefaultNavigationTimeout(10000);
    await page.route('**/test.js*', route => route.abort('failed'));
    const { fixture, reports } = make('ready', { newPage: async () => page });
    let entered = false;
    const primary = await fixture.start().then(() => { entered = true; }, error => error);
    expect(primary).toBeInstanceOf(Error); expect(entered).toBe(false);
    const error = await fixture.finish().catch(error => error);
    expect(error).toBeInstanceOf(AggregateError); expect(messages(error)).toContain(primary.message);
    expect(messages(error).some(message => message.includes('undefined'))).toBe(false);
    expect(page.isClosed()).toBe(true); expect(browser.contexts()).toHaveLength(0);
    expect(reports[0].stages).toContainEqual(expect.objectContaining({ name: 'editor-visible', state: 'failed', errorClass: 'TimeoutError' }));
    expect(reports[0].events).toContainEqual(expect.objectContaining({ event: 'requestfailed', path: '/test.js', code: 'net::ERR_FAILED' }));
    expect(fixture.snapshot().missingCleanupApis).toEqual(['resizeTest']);
    expect(JSON.stringify(reports)).not.toContain(origin); expect(JSON.stringify(reports)).not.toContain('?case=');
  });

  it.each(['before', 'partial'])('preserves %s initialization pageerrors and disposes any initialized resources', async mode => {
    const cleaned: string[] = [], page = await browser.newPage(); page.setDefaultTimeout(250);
    page.setDefaultNavigationTimeout(10000);
    await page.exposeFunction('recordCleanup', (name: string) => { cleaned.push(name); });
    const { fixture } = make(mode, { newPage: async () => page });
    await expect(fixture.start()).rejects.toThrow();
    const error = await fixture.finish().catch(error => error);
    expect(messages(error)).toContain(mode === 'before' ? 'bootstrap before API' : 'bootstrap after partial API');
    expect(messages(error)).toContain('Resize fixture pageerror failed');
    expect(messages(error).some(message => message.includes('undefined'))).toBe(false);
    expect(cleaned).toEqual(mode === 'before' ? [] : ['session']);
    expect(page.isClosed()).toBe(true);
  });

  it('tries every disposer and closes the page while preserving each disposal failure and pageerror', async () => {
    const cleaned: string[] = [], { fixture } = make(), page = await fixture.start();
    await page.exposeFunction('recordCleanup', (name: string) => { cleaned.push(name); });
    await page.evaluate(() => {
      const api = window.resizeTest, record = (window as any).recordCleanup;
      api.unmount = async () => { await record('unmount'); throw new Error('unmount failure'); };
      api.session.dispose = async () => { await record('session'); throw new Error('session failure'); };
      api.previousSession = { dispose: async () => { await record('previous'); throw new Error('previous failure'); } };
      api.resources.releaseUnusedPageResources = async () => { await record('resources'); throw new Error('resources failure'); };
    });
    await Promise.all([page.waitForEvent('pageerror'), page.evaluate(() => { setTimeout(() => { throw new Error('business pageerror'); }, 0); })]);
    const error = await fixture.finish().catch(error => error);
    expect(error).toBeInstanceOf(AggregateError);
    expect(messages(error)).toEqual(expect.arrayContaining(['business pageerror', 'unmount failure', 'session failure', 'previous failure', 'resources failure']));
    expect(cleaned).toEqual(['unmount', 'session', 'previous', 'resources']); expect(page.isClosed()).toBe(true);
  });

  it('fails missing cleanup APIs after ready instead of silently treating them as partial initialization', async () => {
    const { fixture } = make(), page = await fixture.start();
    await page.evaluate(() => { delete window.resizeTest.session; });
    const error = await fixture.finish().catch(error => error);
    expect(messages(error)).toContain('Missing ready fixture cleanup APIs: session.dispose');
    expect(page.isClosed()).toBe(true);
  });

  it('fails a ready page closed before cleanup instead of reporting successful disposal', async () => {
    const { fixture } = make(), page = await fixture.start();
    await page.close();
    const error = await fixture.finish().catch(error => error);
    expect(messages(error)).toContain('Ready resize fixture page closed before cleanup');
    expect(browser.contexts()).toHaveLength(0);
  });

  it('closes a page acquired after hook cleanup without navigating it or changing the next test page', async () => {
    const acquisition = deferred<Page>(), old = make('ready', { newPage: () => acquisition.promise });
    releasePending.push(() => acquisition.reject(new Error('Acquisition regression ended before resolution')));
    const result = old.fixture.start().catch(error => error);
    await old.fixture.finish(true);
    expect(old.reports[0].stages[0]).toMatchObject({ name: 'create-page', state: 'pending' });
    const next = make(), nextPage = await next.fixture.start(), latePage = await browser.newPage();
    const goto = vi.spyOn(latePage, 'goto');
    acquisition.resolve(latePage);
    await expect(result).resolves.toBeInstanceOf(Error);
    await old.fixture.settled();
    expect(goto).not.toHaveBeenCalled(); expect(latePage.isClosed()).toBe(true);
    expect(nextPage.isClosed()).toBe(false); expect(next.fixture.snapshot().ready).toBe(true);
    expect(messages(new AggregateError(old.fixture.takeErrors()))).toContain('Resize fixture ended during create-page');
    await next.fixture.finish(); expect(browser.contexts()).toHaveLength(0);
  });

  it('stops a late navigation continuation before editor waits and observes its error before final collection', async () => {
    const navigation = deferred<void>(), loaded = deferred<void>(), page = await browser.newPage(), realGoto = page.goto.bind(page);
    releasePending.push(() => navigation.resolve());
    vi.spyOn(page, 'goto').mockImplementation(async (...args) => {
      const response = await realGoto(...args); loaded.resolve(); await navigation.promise; return response;
    });
    const editorWait = vi.spyOn(page, 'getByTestId'), old = make('ready', { newPage: async () => page });
    const result = old.fixture.start().catch(error => error);
    await loaded.promise;
    await old.fixture.finish(true);
    expect(old.reports[0].stages[1]).toMatchObject({ name: 'goto-load', state: 'pending' });
    const next = make(), nextPage = await next.fixture.start();
    const settled = old.fixture.settled(); let observed = false; void settled.then(() => { observed = true; });
    await Promise.resolve(); expect(observed).toBe(false);
    navigation.resolve(); await settled;
    expect(await result).toBeInstanceOf(Error); expect(editorWait).not.toHaveBeenCalled(); expect(page.isClosed()).toBe(true);
    expect(messages(new AggregateError(old.fixture.takeErrors()))).toContain('Resize fixture ended during goto-load');
    expect(nextPage.isClosed()).toBe(false); await next.fixture.finish();
  });

  it('still closes when diagnostic output throws and preserves the diagnostic error', async () => {
    const { fixture } = make('ready', { report: () => { throw new Error('diagnostic failure'); } });
    const page = await fixture.start(), error = await fixture.finish(true).catch(error => error);
    expect(messages(error)).toContain('diagnostic failure'); expect(page.isClosed()).toBe(true);
  });

  it('closes despite a hung disposer and retains its late rejection for the final collection', async () => {
    const { fixture } = make('ready', { disposalTimeoutMs: 20 }), page = await fixture.start();
    const disposal = deferred<never>();
    releasePending.push(() => disposal.reject(new Error('Disposal regression ended before resolution')));
    vi.spyOn(page, 'evaluate').mockImplementation(() => disposal.promise);
    const error = await fixture.finish().catch(error => error);
    expect(messages(error)).toContain('Resize fixture disposal exceeded its cleanup budget'); expect(page.isClosed()).toBe(true);
    const settled = fixture.settled(); let observed = false; void settled.then(() => { observed = true; });
    await Promise.resolve(); expect(observed).toBe(false);
    disposal.reject(new Error('late disposal rejection'));
    await settled;
    expect(messages(new AggregateError(fixture.takeErrors()))).toContain('late disposal rejection');
  });

  it('retains close errors alongside the primary setup failure', async () => {
    const page = await browser.newPage(), primary = new Error('navigation failure'), closing = new Error('close failure');
    vi.spyOn(page, 'goto').mockRejectedValue(primary);
    vi.spyOn(page, 'close').mockRejectedValue(closing);
    const { fixture } = make('ready', { newPage: async () => page });
    await expect(fixture.start()).rejects.toBe(primary);
    const error = await fixture.finish().catch(error => error);
    expect(messages(error)).toEqual(expect.arrayContaining(['navigation failure', 'close failure']));
    expect(page.close).toHaveBeenCalledOnce();
  });

  it('retains all causes for final suite reporting when finish consumes them after a delayed close', async () => {
    const { fixture } = make(), page = await fixture.start(), realClose = page.close.bind(page);
    const closeStarted = deferred<void>(), releaseClose = deferred<void>(), closing = new Error('late close failure');
    releasePending.push(() => releaseClose.resolve());
    await page.evaluate(() => { window.resizeTest.unmount = () => { throw new Error('original disposal failure'); }; });
    vi.spyOn(page, 'close').mockImplementation(async () => {
      closeStarted.resolve(); await releaseClose.promise; await realClose(); throw closing;
    });
    const finish = fixture.finish().catch(error => error);
    await closeStarted.promise;
    // Model the runner moving to suite cleanup while the old afterEach is still awaiting close.
    const settled = fixture.settled(); let observed = false; void settled.then(() => { observed = true; });
    await Promise.resolve(); expect(observed).toBe(false);
    releaseClose.resolve();
    expect(await finish).toBeInstanceOf(AggregateError); await settled;
    expect(fixture.takeErrors()).toEqual([]);
    const finalErrors = fixture.allErrors();
    expect(messages(new AggregateError(finalErrors))).toEqual(expect.arrayContaining(['original disposal failure', 'late close failure']));
    expect(finalErrors.some(error => error.cause === closing)).toBe(true);
    expect(page.isClosed()).toBe(true);
  });
});
