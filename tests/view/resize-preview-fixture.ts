import type { Page } from 'playwright';

const stageNames = ['create-page', 'goto-load', 'editor-visible', 'canvas-idle'] as const;
type StageName = typeof stageNames[number];
type Stage = { name: StageName; state: 'not-started' | 'pending' | 'passed' | 'failed' | 'interrupted'; started?: number; ended?: number; errorClass?: string };
type Failure = { source: string; error: unknown };
type DisposalResult = { missing: string[]; errors: { operation: string; name: string; message: string; stack?: string }[] };

function errorClass(error: unknown): string {
  return error instanceof Error && /^[A-Za-z]+Error$/.test(error.name) ? error.name : 'Error';
}

/** Serialized into this fixture's page; partial startup must not skip the disposers that do exist. */
async function disposeResizePreview(): Promise<DisposalResult> {
  const api = (window as Window & { resizeTest?: any }).resizeTest;
  const result: DisposalResult = { missing: [], errors: [] };
  if (!api) { result.missing.push('resizeTest'); return result; }
  const operations = [
    ['unmount', api, 'unmount'],
    ['session.dispose', api.session, 'dispose'],
    ...(api.previousSession === undefined ? [] : [['previousSession.dispose', api.previousSession, 'dispose']]),
    ['resources.releaseUnusedPageResources', api.resources, 'releaseUnusedPageResources'],
  ] as const;
  for (const [operation, target, key] of operations) {
    if (typeof target?.[key] !== 'function') { result.missing.push(operation); continue; }
    try { await target[key](); }
    catch (error) {
      result.errors.push({ operation, name: error instanceof Error ? error.name : 'Error',
        message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined });
    }
  }
  return result;
}

/** A single resize test owns this state even after Vitest times out its beforeEach promise. */
export class ResizePreviewFixture {
  private readonly started = performance.now();
  private readonly stages: Stage[] = stageNames.map(name => ({ name, state: 'not-started' }));
  private readonly events: { event: string; elapsedMs: number; path?: string; status?: number; code?: string }[] = [];
  private readonly failures: Failure[] = [];
  private reportedFailures = 0;
  private page?: Page;
  private finished = false;
  private ready = false;
  private missing: string[] = [];
  private setupTask?: Promise<Page>;
  private cleanupTask?: Promise<void>;
  private disposalTask?: Promise<void>;
  private closeTask?: Promise<void>;

  constructor(private readonly options: {
    newPage: () => Promise<Page>;
    origin: string;
    report: (snapshot: ReturnType<ResizePreviewFixture['snapshot']>) => void;
    // The production fixture leaves one second within the unchanged 10-second afterEach budget for close.
    // Focused failure regressions can exercise the deadline without waiting nine seconds.
    disposalTimeoutMs?: number;
  }) {}

  snapshot() {
    const now = performance.now();
    return {
      ready: this.ready, finished: this.finished, elapsedMs: Math.round(now - this.started),
      stages: this.stages.map(stage => ({ name: stage.name, state: stage.state,
        startedAfterMs: stage.started === undefined ? undefined : Math.round(stage.started - this.started),
        elapsedMs: stage.started === undefined ? 0 : Math.round((stage.ended ?? now) - stage.started), errorClass: stage.errorClass })),
      events: this.events.map(event => ({ ...event })), missingCleanupApis: [...this.missing],
      failures: this.failures.map(failure => ({ source: failure.source, errorClass: errorClass(failure.error) })),
    };
  }

  start(): Promise<Page> {
    this.setupTask ??= this.setup();
    return this.setupTask;
  }

  private async setup(): Promise<Page> {
    try {
      const page = await this.stage('create-page', async () => {
        const owned = await this.options.newPage();
        this.page = owned;
        this.observe(owned);
        return owned;
      });
      await this.stage('goto-load', () => page.goto(this.options.origin));
      await this.stage('editor-visible', () => page.getByTestId('poster-editor').waitFor());
      await this.stage('canvas-idle', () => page.locator('.canvas-loading').waitFor({ state: 'hidden' }));
      if (this.finished) throw new Error('Resize fixture ended before setup completed');
      this.ready = true;
      return page;
    } catch (error) {
      this.failures.push({ source: 'setup', error });
      throw error;
    } finally {
      // newPage can resolve after afterEach has already run. Its page still belongs to this attempt.
      if (this.finished) await this.close();
    }
  }

  private async stage<T>(name: StageName, action: () => Promise<T>): Promise<T> {
    if (this.finished) throw new Error(`Resize fixture ended before ${name}`);
    const stage = this.stages.find(value => value.name === name)!;
    stage.started = performance.now(); stage.state = 'pending';
    try {
      const result = await action();
      if (this.finished) throw new Error(`Resize fixture ended during ${name}`);
      stage.state = 'passed';
      return result;
    } catch (error) {
      stage.state = this.finished ? 'interrupted' : 'failed'; stage.errorClass = errorClass(error);
      throw error;
    } finally { stage.ended = performance.now(); }
  }

  private observe(page: Page) {
    const event = (name: string, detail: { path?: string; status?: number; code?: string } = {}) => {
      this.events.push({ event: name, elapsedMs: Math.round(performance.now() - this.started), ...detail });
    };
    const trackedPath = (url: string) => {
      const path = new URL(url).pathname;
      return ['/', '/test.js', '/test.css'].includes(path) ? path : undefined;
    };
    page.on('pageerror', error => { this.failures.push({ source: 'pageerror', error }); event('pageerror'); });
    page.on('crash', () => { this.failures.push({ source: 'crash', error: new Error('Resize fixture page crashed') }); event('crash'); });
    page.on('domcontentloaded', () => event('domcontentloaded'));
    page.on('load', () => event('load'));
    page.on('response', response => {
      const path = trackedPath(response.url()); if (path) event('response', { path, status: response.status() });
    });
    page.on('requestfailed', request => {
      const path = trackedPath(request.url());
      if (path) event('requestfailed', { path, code: request.failure()?.errorText.match(/(?:net::)?ERR_[A-Z0-9_]+/)?.[0] ?? 'request-failed' });
    });
  }

  private report() {
    // Diagnostic output must never prevent cleanup. Only safe paths and error classifications leave this snapshot.
    try { this.options.report(this.snapshot()); }
    catch (error) { this.failures.push({ source: 'diagnostic', error }); }
  }

  async finish(testFailed = false): Promise<void> {
    if (!this.cleanupTask) {
      this.finished = true;
      if (!this.ready || testFailed || this.failures.length) this.report();
      this.cleanupTask = this.cleanup();
    }
    await this.cleanupTask;
    const errors = this.takeErrors();
    if (errors.length) {
      this.report();
      errors.push(...this.takeErrors());
      throw new AggregateError(errors, 'Resize fixture setup, page or cleanup failures');
    }
  }

  private async cleanup(): Promise<void> {
    const page = this.page;
    if (!page) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (page.isClosed() && this.ready && !this.closeTask) {
        this.failures.push({ source: 'unexpected-close', error: new Error('Ready resize fixture page closed before cleanup') });
      }
      if (!page.isClosed()) {
        // Keep the original operation observed even if closing the page terminates it after the deadline.
        this.disposalTask = page.evaluate(disposeResizePreview).then(result => {
          this.missing = result.missing;
          if (this.ready && result.missing.length) this.failures.push({ source: 'cleanup-api', error: new Error(`Missing ready fixture cleanup APIs: ${result.missing.join(', ')}`) });
          for (const failure of result.errors) {
            const error = new Error(failure.message); error.name = failure.name; error.stack = failure.stack;
            this.failures.push({ source: `cleanup-${failure.operation}`, error });
          }
        }, error => { this.failures.push({ source: 'cleanup-evaluate', error }); });
        await Promise.race([this.disposalTask, new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Resize fixture disposal exceeded its cleanup budget')), this.options.disposalTimeoutMs ?? 9000);
        })]);
      }
    } catch (error) { this.failures.push({ source: 'cleanup', error }); }
    finally {
      if (timer !== undefined) clearTimeout(timer);
      await this.close();
    }
  }

  private async close(): Promise<void> {
    const page = this.page;
    if (!page) return;
    this.closeTask ??= (async () => {
      try { await page.close(); }
      catch (error) { this.failures.push({ source: 'close', error }); }
    })();
    await this.closeTask;
  }

  /** Call after closing the suite browser, which terminates pending acquisitions/navigation/evaluation. */
  async settled(): Promise<void> {
    await Promise.allSettled([this.setupTask, this.cleanupTask, this.disposalTask]);
    await this.closeTask;
  }

  takeErrors(): Error[] {
    const pending = this.allErrors().slice(this.reportedFailures);
    this.reportedFailures = this.failures.length;
    return pending;
  }

  /** A timed-out afterEach may consume errors when it eventually finishes; suite reporting must retain them. */
  allErrors(): Error[] {
    return this.failures.map(failure => new Error(`Resize fixture ${failure.source} failed`, { cause: failure.error }));
  }
}
