import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, BrowserContext, BrowserContextOptions, Page, Request } from 'playwright';
import { VerificationLifecycle, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';

const DEFAULT_BUDGET = { maxEvents: 10000, maxBytes: 4 * 1024 * 1024, maxEntryBytes: 8192 };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
async function identify(path: string) {
  const digest = createHash('sha256'); let bytes = 0;
  for await (const chunk of createReadStream(path)) { digest.update(chunk); bytes += chunk.length; }
  return { bytes, sha256: digest.digest('hex') };
}
async function bounded<T>(work: () => Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([Promise.resolve().then(work), new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} capture exceeded 3000ms`)), 3000);
  })]); } finally { if (timer) clearTimeout(timer); }
}

/** Observe the actual isolated reader before navigation. Diagnostics never retry
 * navigation, alter its deadline, or substitute the still-open original page. */
export async function withFreshNavigation<T>(options: {
  browser: Browser; contextOptions: BrowserContextOptions; privateRoot: string; name: string;
  budget?: Partial<typeof DEFAULT_BUDGET>;
}, work: (context: BrowserContext) => Promise<T>): Promise<T> {
  assert(/^[a-z0-9][a-z0-9.-]{0,100}$/.test(options.name), 'Fresh reader evidence needs a fixed safe name');
  const budget = { ...DEFAULT_BUDGET, ...options.budget, accepted: 0, bytes: 0, omitted: 0 };
  for (const key of ['maxEvents', 'maxBytes', 'maxEntryBytes'] as const)
    assert(Number.isSafeInteger(budget[key]) && budget[key] > 0 && budget[key] <= DEFAULT_BUDGET[key]);
  await mkdir(options.privateRoot, { recursive: true });
  const directory = join(options.privateRoot, options.name); await mkdir(directory);
  const startedAt = new Date().toISOString(), events: string[] = [], states: Record<string, unknown>[] = [];
  const lifecycle = new VerificationLifecycle(['fresh-context', 'fresh-trace', 'fresh-state'], { pageErrors: [], unexpectedConsole: [] });
  const requests = new WeakMap<Request, number>(), pages: { page: Page; id: number; inflight: Map<number, Record<string, unknown>> }[] = [];
  const artifacts: Record<string, { bytes: number; sha256: string }> = {};
  let context: BrowserContext, result: T, requestId = 0, retainTrace = false;
  let budgetFailure: Error | undefined, budgetRecorded = false;
  const recordBudgetFailure = () => {
    if (budgetFailure && !budgetRecorded) { lifecycle.fail(budgetFailure); budgetRecorded = true; }
  };
  const location = (url: string) => {
    let origin: string; try { origin = new URL(url).origin; } catch { origin = 'invalid'; }
    return { origin, urlSha256: hash(url) };
  };
  const record = (pageId: number, type: string, detail: Record<string, unknown> = {}) => {
    const line = JSON.stringify({ at: new Date().toISOString(), monotonicMs: performance.now(), pageId, type, ...detail });
    const bytes = Buffer.byteLength(line) + 1;
    if (bytes > budget.maxEntryBytes || budget.accepted >= budget.maxEvents || budget.bytes + bytes > budget.maxBytes) {
      if (budget.omitted++ === 0) budgetFailure = new Error('Fresh navigation diagnostic exceeded its event budget; evidence is incomplete');
      return;
    }
    events.push(line); budget.accepted++; budget.bytes += bytes;
  };
  const observe = (page: Page) => {
    const state = { page, id: pages.length + 1, inflight: new Map<number, Record<string, unknown>>() }; pages.push(state);
    page.on('request', request => {
      const id = ++requestId; requests.set(request, id);
      const detail = { requestId: id, method: request.method(), resourceType: request.resourceType(), ...location(request.url()) };
      state.inflight.set(id, detail); record(state.id, 'request', detail);
    });
    page.on('response', response => record(state.id, 'response', { requestId: requests.get(response.request()), status: response.status() }));
    page.on('requestfinished', request => { const id = requests.get(request); if (id) state.inflight.delete(id); record(state.id, 'requestfinished', { requestId: id, timing: request.timing() }); });
    page.on('requestfailed', request => { const id = requests.get(request); if (id) state.inflight.delete(id); record(state.id, 'requestfailed', { requestId: id, error: request.failure()?.errorText }); });
    page.on('domcontentloaded', () => record(state.id, 'domcontentloaded', location(page.url())));
    page.on('load', () => record(state.id, 'load', location(page.url())));
    page.on('framenavigated', frame => record(state.id, 'framenavigated', { main: frame === page.mainFrame(), ...location(frame.url()) }));
    page.on('pageerror', error => record(state.id, 'pageerror', { messageSha256: hash(error.message) }));
    page.on('close', () => record(state.id, 'close'));
  };
  await runWithLifecycle({ lifecycle, business: async () => {
    context = await options.browser.newContext(options.contextOptions); lifecycle.own('fresh-context', () => context.close());
    context.on('page', observe);
    await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    lifecycle.own('fresh-trace', async () => {
      retainTrace = lifecycle.errors.length > 0;
      await context.tracing.stop(retainTrace ? { path: join(directory, 'trace.zip') } : undefined);
    });
    lifecycle.own('fresh-state', async () => {
      // The business boundary records its error first. A diagnostic overflow can
      // precede a navigation timeout in time, but must never replace it as cause.
      recordBudgetFailure();
      for (const { page, id, inflight } of pages) {
        const state: Record<string, unknown> = { pageId: id, at: new Date().toISOString(), closed: page.isClosed(), location: location(page.url()), inflight: [...inflight.values()] };
        states.push(state);
        if (page.isClosed()) continue;
        await lifecycle.attempt(async () => { state.document = await bounded(() => page.evaluate(() => ({
          readyState: document.readyState, frames: document.querySelectorAll('iframe').length,
          images: [...document.images].map(image => ({ complete: image.complete, width: image.naturalWidth, height: image.naturalHeight })),
        })), 'Fresh reader state'); });
        if (lifecycle.errors.length) {
          const before = lifecycle.errors.length;
          await lifecycle.attempt(async () => {
            const name = `page-${id}-failure.png`; await page.screenshot({ path: join(directory, name), fullPage: true, timeout: 3000 });
            artifacts[name] = await identify(join(directory, name)); state.screenshot = name;
          });
          // A still-loading WebKit page can also block screenshot font readiness.
          // Keep this diagnostic failure visible, then retain trace and close normally.
          if (lifecycle.errors.length > before) state.screenshotFailure = String(lifecycle.errors[before]);
        }
      }
    });
    result = await work(context);
  }, collect: async () => {
    // Closing a context can itself produce the event that exceeds the budget.
    recordBudgetFailure();
    await writeFile(join(directory, 'events.jsonl'), events.join('\n') + '\n', { flag: 'wx' });
    artifacts['events.jsonl'] = await identify(join(directory, 'events.jsonl'));
    if (retainTrace) await lifecycle.attempt(async () => { artifacts['trace.zip'] = await identify(join(directory, 'trace.zip')); });
  }, publish: async evidence => {
    await writeFile(join(directory, 'report.json'), JSON.stringify({ format: 'poster-fresh-navigation-diagnostic', version: 1,
      startedAt, finishedAt: evidence.finalizedAt, status: evidence.outcome, budget, states, artifacts,
      lifecycle: evidence, failures: lifecycle.errors.map(String),
      scope: 'isolated-reader-diagnostics; business assertions and navigation deadlines belong to the caller',
    }, null, 2) + '\n', { flag: 'wx' });
  } });
  return result!;
}
