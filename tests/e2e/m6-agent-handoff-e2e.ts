import { expectedHostCspConsole, expectedHttpConsole, profileFor, contextOptions } from './browser-profiles.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { BrowserContext, Page, Request as PlaywrightRequest, Response as PlaywrightResponse } from 'playwright';
import type { ThreadDetail, VersionRecord } from '@unidocs/protocol-platform';
import { decodeSValue, isSBlob } from '@unidocs/svalue-codec';
import {
  BUILTIN_FONT_ASSETS, BUILTIN_FONTS_V4, assertPosterSnapshot, clonePoster, createPosterPage, effectivePageSize,
  elementBase, exportNativePoster, importNativePoster, initialPosterScene, instantiateTemplate, migratePosterElementToV4,
  pageElementIds, toDraftScene, workingCopyIdentity, type LocalAssetBytes, type PosterDraftScene,
  type PosterDraftSceneV4, type PosterSnapshotV4,
} from '@unidocs/doctype-poster';
import { TEXT_LAYOUT_POLICY } from '../../packages/doctype-poster/src/text-layout/index.ts';
import runtimeManifest from '../../packages/doctype-poster/assets/text-runtime/manifest.json' with { type: 'json' };
import photoManifest from '../../packages/view-poster/assets/photos/manifest.json' with { type: 'json' };
import { decodeDraft } from '../../packages/view-poster/src/draft-codec.ts';
import type { PosterRegistration } from '../../scripts/dev-local.ts';
import type { BrowserProvenance } from '../../scripts/provenance.ts';
import type { M6AgentAction, M6AgentModelFixture, M6AgentModelObservation } from './m6-agent-model-fixture.ts';
import { finishRichText, openRichText } from './text-ui.ts';
import { boundedDiagnostic, diagnosticTime, sanitizeDiagnosticText, sanitizeDiagnosticUrl, withFailureDiagnostics } from './m6-private-diagnostics.ts';
import { beginSyntheticComposition } from './synthetic-composition.ts';
import { HANDOFF_RESOURCES, VerificationLifecycle, observeOwnedContext, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';
import type { LifecycleEvidence } from '../../scripts/verification-contract.ts';

/** Real Host/Operator handoff acceptance. This module owns only
 * new cookie-only browser contexts and new real Host documents. The caller owns
 * the unchanged Worker, Host/CAS stack and explicit localhost model fixture. */
export interface M6AgentHandoffE2eContext {
  page: Page;
  registration: PosterRegistration;
  output: string;
  check(name: string, work: () => Promise<void>): Promise<void>;
  fixture: M6AgentModelFixture;
  provenance: BrowserProvenance;
}
export const M6_AGENT_HANDOFF_CASE_IDS = [
  'handoff-dirty-draft', 'handoff-inflight-newer-edit', 'handoff-composition-blocked', 'handoff-save-failed',
  'handoff-stale-conflict', 'handoff-connection-replaced', 'template-replace-page', 'template-insert-pages',
] as const;
export const M6_AGENT_HANDOFF_CHECK_NAMES = M6_AGENT_HANDOFF_CASE_IDS.map(id => `M6 Agent handoff: ${id}`);
type CaseId = typeof M6_AGENT_HANDOFF_CASE_IDS[number];
type FileRef = { path: string; sha256: string; byteLength: number };
type DocumentState = {
  documentId: string; documentType: string; currentVersionIdx: number | null;
  runningSince: string | null; runningRunId: string | null;
  lastRun: { runId: string | null; outcome: 'succeeded' | 'failed'; reason: string | null; endedAt: string } | null;
};
type State = { document: DocumentState; versions: VersionRecord[]; thread: ThreadDetail; raw: { document: FileRef; versions: FileRef; thread: FileRef } };
type HttpExchange = {
  sequence: number; method: 'POST'; endpoint: 'agent-runs' | 'versions';
  observedCurrentVersionIdx?: number; status?: number; response?: unknown;
};
type Native = Awaited<ReturnType<typeof importNativePoster>>;
type PageRole = 'owner' | 'probe' | 'fresh' | 'rival' | 'popup';
type PageIdentity = { caseId: CaseId; contextLabel: string; pageRole: PageRole; pageId: string };
type ConsoleDiagnostic = PageIdentity & ReturnType<typeof diagnosticTime> & { text: string; url: string; attribution: string };
type PrivateProfile = { caseId: CaseId; contextLabel: string; pathPrefix: string; startedAt: ReturnType<typeof diagnosticTime>; events: Record<string, unknown>[] };
type GeneratedNotice = Promise<{ visible: true } | { visible: false; error: unknown }>;
type DraftRow = { baseVersionIdx: number; format: string; bytes: number[]; state: unknown; updatedAt: string };
type FaultState = {
  endpoint: string; documentId: string; holdCommit: boolean; holdDocument: boolean; holdSnapshot: boolean; abortDraft: boolean;
  commitHolds: number; documentHolds: number; snapshotHolds: number; aborts: number;
};
type BrowserFaultControl = {
  state: FaultState; release(kind: 'commit' | 'document' | 'snapshot'): void; restore(): void;
};
type FaultWindow = Window & { __posterM6Handoff?: BrowserFaultControl };
interface CaseEvidence {
  caseId: CaseId; name: string; documentId: string; threadId: string; targetPageId: string;
  baseline?: State; final?: State;
  traffic: { agentRuns: HttpExchange[]; versionPosts: HttpExchange[] };
  snapshots: { versionIdx: number; file: FileRef }[];
  nativeFiles: { purpose: string; file: FileRef; workingCopyDigest: string; versionIdx?: number }[];
  drafts: { purpose: string; file: FileRef; baseVersionIdx: number; format: string; state: unknown; updatedAt: string }[];
  resources: { purpose: string; assetId: string; kind: 'image' | 'font'; blobHash?: string; file: FileRef; mediaType: string; catalogPhotoId?: string }[];
  operator?: FileRef; detail: Record<string, unknown>;
}
const IFRAME = 'iframe[title="当前版本 · 文档视图"]';
const TARGET = 'page-1', FIRST = 'page-z', LAST = 'page-a', TEXT = 'm6-handoff-title', PHOTO = 'm6-handoff-original-photo';
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const same = (actual: unknown, expected: unknown, message: string) => assert.deepEqual(json(actual), json(expected), message);

/** Only latency and one transaction failure are injected. Every held response
 * was returned by the real Host; no fulfilled response or durable row is made up. */
function installFaults() {
  if (window !== window.top) return;
  const host = window as FaultWindow;
  const originalFetch = window.fetch, originalPut = IDBObjectStore.prototype.put;
  const state: FaultState = { endpoint: '', documentId: '', holdCommit: false, holdDocument: false, holdSnapshot: false, abortDraft: false, commitHolds: 0, documentHolds: 0, snapshotHolds: 0, aborts: 0 };
  const pending = { commit: [] as (() => void)[], document: [] as (() => void)[], snapshot: [] as (() => void)[] };
  const release = (kind: 'commit' | 'document' | 'snapshot') => {
    if (kind === 'commit') state.holdCommit = false;
    else if (kind === 'document') state.holdDocument = false;
    else state.holdSnapshot = false;
    for (const resolve of pending[kind].splice(0)) resolve();
  };
  window.fetch = async function(input, init) {
    const url = input instanceof Request ? input.url : new URL(String(input), location.href).href;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const response = await Reflect.apply(originalFetch, this, [input, init]) as Response;
    if (state.holdCommit && method === 'POST' && url === `${state.endpoint}/versions` && response.ok) {
      state.holdCommit = false; state.commitHolds++;
      await new Promise<void>(resolve => pending.commit.push(resolve));
    }
    if (state.holdDocument && method === 'GET' && url === state.endpoint && response.ok) {
      const body = await response.clone().json() as { currentVersionIdx: number | null };
      if (body.currentVersionIdx === 1 && state.holdDocument) {
        state.documentHolds++;
        await new Promise<void>(resolve => pending.document.push(resolve));
      }
    }
    if (state.holdSnapshot && method === 'GET' && url === `${state.endpoint}/versions/1/snapshot` && response.ok) {
      state.snapshotHolds++;
      await new Promise<void>(resolve => pending.snapshot.push(resolve));
    }
    return response;
  };
  IDBObjectStore.prototype.put = function(value: unknown, key?: IDBValidKey) {
    const row = value as { scope?: string };
    if (state.abortDraft && this.transaction.db.name === 'unidocs-view-drafts' && this.name === 'drafts' && row.scope) {
      const scope: unknown = JSON.parse(row.scope);
      if (Array.isArray(scope) && scope[2] === state.documentId) {
        state.abortDraft = false; state.aborts++;
        // Let the real request and transaction reject; do not throw an extra
        // synchronous exception that could leave Host's completion unobserved.
        const request = key === undefined ? Reflect.apply(originalPut, this, [value]) : Reflect.apply(originalPut, this, [value, key]);
        this.transaction.abort(); return request;
      }
    }
    return key === undefined ? Reflect.apply(originalPut, this, [value]) : Reflect.apply(originalPut, this, [value, key]);
  };
  host.__posterM6Handoff = { state, release, restore() { release('commit'); release('document'); release('snapshot'); state.abortDraft = false; window.fetch = originalFetch; IDBObjectStore.prototype.put = originalPut; } };
}

export async function runM6AgentHandoffChecks(context: M6AgentHandoffE2eContext): Promise<void> {
  const { registration, fixture, check } = context;
  const modelMode = (registration as PosterRegistration & { modelMode?: string }).modelMode;
  assert.equal(modelMode, 'local-test-fixture', 'Handoff acceptance requires explicit fixture stack configuration');
  assert.equal(registration.modelConfigured, false, 'A scripted fixture must not be reported as a configured external model');
  const directory = join(context.output, 'm6-agent-handoff'); await mkdir(directory, { recursive: true });
  const browser = context.page.context().browser(); assert(browser, 'The handoff runner requires a connected real browser');
  same(context.provenance.browser, { name: browser.browserType().name(), version: browser.version() }, 'Browser provenance must identify the actual test browser');
  const storage = await context.page.context().storageState();
  // Deliberately omit localStorage and IndexedDB: every fresh profile must fetch
  // the formal SBlobs through the real Host rather than recover this test's draft.
  const storageState = { cookies: storage.cookies, origins: [] };
  const profiles: BrowserContext[] = [], cases: CaseEvidence[] = [], diagnostics: ConsoleDiagnostic[] = [];
  const profileRoles = new Map<BrowserContext, string>(), closedProfiles = new Set<BrowserContext>(), cleanupErrors: string[] = [];
  const pageErrors: string[] = [], unexpectedConsole: string[] = [];
  const lifecycle = new VerificationLifecycle(HANDOFF_RESOURCES, { pageErrors, unexpectedConsole });
  const privateDirectory = join(context.output, 'private-m6-agent-traces'); await mkdir(privateDirectory, { recursive: true });
  const privateProfiles = new Map<BrowserContext, PrivateProfile>(), pageIdentities = new WeakMap<Page, PageIdentity>();
  const capturedFailures = new WeakMap<Page, Set<unknown>>(); let pageSequence = 0;
  let owner: Page, probe: Page, current: CaseEvidence | undefined, sequence = 0;
  const outstanding = new Set<Promise<void>>(), unexpected: string[] = [];
  const requests = new Map<PlaywrightRequest, HttpExchange>();
  const originalPhoto = await readFile(resolve(import.meta.dirname, '../fixtures/v1/assets/october-still-life.jpg'));
  const originalManifest = photoManifest.find(item => item.id === 'october-still-life'); assert(originalManifest);
  assert.equal(hash(originalPhoto), originalManifest.sha256);
  const builtinFontHashes = Object.fromEntries(await Promise.all(Object.entries(BUILTIN_FONT_ASSETS).map(async ([id, asset]) =>
    [id, hash(await readFile(resolve(import.meta.dirname, '../../packages/view-poster/assets/fonts', asset.file)))] as const)));
  const runtimeIdentity = { engineVersion: `${TEXT_LAYOUT_POLICY};modules/${runtimeManifest.identity}`, runtimeManifest, builtinFontHashes };
  await writeFile(join(directory, 'runtime-identity.json'), JSON.stringify(runtimeIdentity, null, 2) + '\n');
  const runtimeBytes = await readFile(join(directory, 'runtime-identity.json'));
  const runtimeIdentityFile: FileRef = { path: 'm6-agent-handoff/runtime-identity.json', sha256: hash(runtimeBytes), byteLength: runtimeBytes.length };
  const api = () => `${registration.urls.portal}/api/v1/tenants/${registration.tenantId}/documents/${current!.documentId}`;
  const url = () => `${registration.urls.portal}/portal/#/d/${current!.documentId}`;
  const editor = (page = owner) => page.frameLocator(IFRAME);
  async function report(status: 'running' | 'passed' | 'failed', error?: unknown, final?: LifecycleEvidence) {
    await writeFile(join(directory, 'evidence.json'), JSON.stringify({
      schemaVersion: 1, status, caseIds: M6_AGENT_HANDOFF_CASE_IDS, checkNames: M6_AGENT_HANDOFF_CHECK_NAMES,
      documentType: registration.documentType, contractIdx: registration.contractIdx,
      artifactHashes: registration.artifactHashes, provenance: context.provenance, browser: { name: browser!.browserType().name(), version: browser!.version() },
      fixture: { kind: 'explicit-local-model-fixture', model: fixture.model, modelMode, modelConfigured: registration.modelConfigured, externalModelValidated: false }, runtimeIdentity: runtimeIdentityFile,
      mechanism: 'Real opaque View, Host, SDK tool dispatch, Poster Worker and CAS. Only localhost model choices, real-response latency and one IndexedDB transaction abort are deterministic fixtures. No Platform, submission or tool result is mocked.',
      cases, diagnostics, unexpected, cleanupErrors, fixtureErrors: [...fixture.errors], failures: lifecycle.errors.map(diagnosticError),
      ...(final ? { lifecycle: final, finalizedAt: final.finalizedAt } : {}),
      ...(error ? { failedCaseId: current?.caseId ?? 'setup', error: error instanceof Error ? error.message : String(error) } : {}),
    }, null, 2) + '\n');
  }
  async function file(name: string, bytes: Uint8Array): Promise<FileRef> {
    const path = join(directory, current!.caseId, name); await mkdir(join(directory, current!.caseId), { recursive: true }); await writeFile(path, bytes);
    return { path: relative(context.output, path).replaceAll('\\', '/'), sha256: hash(bytes), byteLength: bytes.byteLength };
  }
  async function jsonFile(name: string, value: unknown) { return file(name, Buffer.from(JSON.stringify(value, null, 2) + '\n')); }
  async function poll<T>(read: () => Promise<T>, accept: (value: T) => boolean, label: string, timeout = 90_000): Promise<T> {
    const deadline = Date.now() + timeout;
    while (true) { const result = await read(); if (accept(result)) return result; assert(Date.now() < deadline, `Timed out: ${label}`); await pause(100); }
  }
  async function responseJson(response: PlaywrightResponse): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Playwright's Response.body/json use kNoTimeout even when the context has
      // a default. A failed read still reaches verify's context-close finally,
      // which cancels the underlying browser request before this case exits.
      return await Promise.race([response.json(), new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out reading an actual Host response body')), 30_000);
      })]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }
  const diagnosticError = (error: unknown) => sanitizeDiagnosticText(error instanceof Error ? error.message : String(error));
  function privateEvent(page: Page, type: string, detail: Record<string, unknown> = {}) {
    const identity = pageIdentities.get(page)!, profile = privateProfiles.get(page.context())!;
    profile.events.push({ ...identity, ...diagnosticTime(), type, closing: closedProfiles.has(page.context()), ...detail });
  }
  function observe(page: Page, pageRole: PageRole) {
    // Capture the case object and role now: late events must not use a later
    // case's mutable `current`, including POST attribution during cleanup.
    const observedCase = current!, profile = privateProfiles.get(page.context())!;
    const identity: PageIdentity = Object.freeze({ caseId: profile.caseId, contextLabel: profile.contextLabel, pageRole, pageId: `page-${++pageSequence}` });
    pageIdentities.set(page, identity);
    const observedApi = () => `${registration.urls.portal}/api/v1/tenants/${registration.tenantId}/documents/${observedCase.documentId}`;
    privateEvent(page, 'page-created');
    page.on('pageerror', error => { const text = diagnosticError(error); unexpected.push(text); pageErrors.push(text); privateEvent(page, 'pageerror', { text }); });
    page.on('crash', () => privateEvent(page, 'crash', { url: sanitizeDiagnosticUrl(page.url()) }));
    page.on('requestfailed', request => {
      let frameUrl = '';
      try { frameUrl = sanitizeDiagnosticUrl(request.frame().url()); } catch { frameUrl = '[frame-unavailable]'; }
      // Aborted streams during normal context close are diagnostic observations,
      // not a new acceptance gate. Existing console/pageerror gates stay intact.
      const failure = request.failure();
      privateEvent(page, 'requestfailed', { method: request.method(), resourceType: request.resourceType(), url: sanitizeDiagnosticUrl(request.url()), frameUrl, errorText: failure ? sanitizeDiagnosticText(failure.errorText) : null });
    });
    page.on('console', message => {
      if (message.type() !== 'error') return;
      const originalText = message.text(), location = message.location().url, text = sanitizeDiagnosticText(originalText);
      const csp = expectedHostCspConsole(profileFor(browser!).engine, originalText, location, registration.urls.portal);
      const cas = identity.caseId === 'handoff-stale-conflict' && location === `${observedApi()}/versions` && expectedHttpConsole(profileFor(browser!).engine, originalText, 409);
      const attribution = csp ? 'existing Host CSP probe' : cas ? 'real stale-base CAS rejection' : 'unexpected';
      const diagnostic = { ...identity, ...diagnosticTime(), text, url: sanitizeDiagnosticUrl(location), attribution };
      diagnostics.push(diagnostic); profile.events.push({ ...diagnostic, type: 'console', closing: closedProfiles.has(page.context()) });
      if (attribution === 'unexpected') { unexpected.push(text); unexpectedConsole.push(text); }
    });
    page.on('request', request => {
      if (request.method() !== 'POST') return;
      const endpoint = request.url() === `${observedApi()}/agent-runs` ? 'agent-runs' : request.url() === `${observedApi()}/versions` ? 'versions' : null;
      if (!endpoint) return;
      const entry: HttpExchange = { sequence: ++sequence, method: 'POST', endpoint };
      if (endpoint === 'versions') {
        const body = request.postDataJSON() as { observedCurrentVersionIdx?: unknown };
        if (typeof body.observedCurrentVersionIdx === 'number') entry.observedCurrentVersionIdx = body.observedCurrentVersionIdx;
      }
      (endpoint === 'agent-runs' ? observedCase.traffic.agentRuns : observedCase.traffic.versionPosts).push(entry); requests.set(request, entry);
    });
    page.on('response', response => {
      const entry = requests.get(response.request()); if (!entry) return;
      const work = (async () => { entry.status = response.status(); entry.response = await responseJson(response); })(); outstanding.add(work);
      void work.then(() => outstanding.delete(work), error => { outstanding.delete(work); unexpected.push(error instanceof Error ? error.message : String(error)); lifecycle.fail(error); });
    });
  }
  async function profile(traceLabel: 'owner' | 'rival' | `fresh-${string}`): Promise<BrowserContext> {
    const caseId = current!.caseId, contextLabel = traceLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
    const role = `agent-${caseId}-${traceLabel}`;
    const value = await browser!.newContext(contextOptions(browser!, { storageState }));
    lifecycle.own(`${role}-context`, async () => {
      closedProfiles.add(value);
      try { await value.close(); } catch (error) { cleanupErrors.push(`Browser context close failed: ${diagnosticError(error)}`); throw error; }
    });
    profiles.push(value); profileRoles.set(value, role);
    value.setDefaultTimeout(45_000); value.setDefaultNavigationTimeout(90_000);
    const pathPrefix = join(privateDirectory, `${caseId}-${contextLabel}`);
    privateProfiles.set(value, { caseId, contextLabel, pathPrefix, startedAt: diagnosticTime(), events: [] });
    let pageCount = 0;
    observeOwnedContext(value, page => {
      pageCount++;
      observe(page, traceLabel === 'owner' ? pageCount === 1 ? 'owner' : pageCount === 2 ? 'probe' : 'popup' : traceLabel === 'rival' ? 'rival' : 'fresh');
    });
    // Every fresh profile is traced too. These authenticated traces and private
    // failure artifacts must never be referenced by portable evidence.
    await value.tracing.start({ screenshots: true, snapshots: true, sources: true });
    lifecycle.own(`${role}-trace`, async () => {
      closedProfiles.add(value);
      try { await value.tracing.stop({ path: `${pathPrefix}.zip` }); } catch (error) { cleanupErrors.push(`Private trace stop failed: ${diagnosticError(error)}`); throw error; }
    });
    return value;
  }
  async function closeProfile(profile: BrowserContext) {
    const role = profileRoles.get(profile)!;
    await lifecycle.release(`${role}-fault-restore`);
    await lifecycle.release(`${role}-trace`);
    await lifecycle.release(`${role}-context`);
  }
  async function capturePageFailure(page: Page, phase: string, error: unknown) {
    const seen = capturedFailures.get(page) ?? new Set<unknown>(); if (seen.has(error)) return;
    seen.add(error); capturedFailures.set(page, seen);
    const identity = pageIdentities.get(page)!, profile = privateProfiles.get(page.context())!;
    const pathPrefix = `${profile.pathPrefix}-${identity.pageRole}-failure-${seen.size}`;
    privateEvent(page, 'failure-capture', { phase, error: diagnosticError(error) });
    const [screenshot, host, frames] = await Promise.allSettled([
      boundedDiagnostic(() => page.screenshot({ path: `${pathPrefix}.png`, fullPage: true, timeout: 5_000 })),
      boundedDiagnostic(() => page.evaluate(selector => {
        const iframes = [...document.querySelectorAll<HTMLIFrameElement>(selector)];
        return { readyState: document.readyState, alerts: [...document.querySelectorAll('[role="alert"]')].slice(0, 8).map(node => node.textContent?.slice(0, 1_000) ?? ''), iframeCount: iframes.length,
          inertCount: document.querySelectorAll('[inert]').length, busyCount: document.querySelectorAll('[aria-busy="true"]').length,
          iframes: iframes.slice(0, 4).map(node => ({ title: node.title, inert: node.inert || !!node.closest('[inert]'), ariaBusy: node.getAttribute('aria-busy'), ancestorAriaBusy: node.parentElement?.closest('[aria-busy]')?.getAttribute('aria-busy') ?? null })) };
      }, IFRAME)),
      boundedDiagnostic(async () => {
        const handles = await page.locator(IFRAME).elementHandles();
        try { return await Promise.all(handles.slice(0, 4).map(async (handle, index) => {
          try {
            const frame = await handle.contentFrame(); if (!frame) return { index, attached: false };
            const state = await frame.evaluate(() => {
              const editor = document.querySelector('[data-testid="poster-editor"]');
              const texts = (selector: string) => [...document.querySelectorAll(selector)].slice(0, 8).map(node => node.textContent?.slice(0, 1_000) ?? '');
              return { readyState: document.readyState, boot: texts('.boot'), errors: texts('.canvas-error, [role="alert"]'), loading: texts('.canvas-loading'),
                editor: editor ? { version: editor.getAttribute('data-version'), dirty: editor.getAttribute('data-dirty'), status: editor.getAttribute('data-status') } : null };
            });
            return { index, attached: !frame.isDetached(), url: sanitizeDiagnosticUrl(frame.url()), state };
          } catch (failure) { lifecycle.fail(failure); return { index, error: diagnosticError(failure) }; }
        })); } finally {
          const disposed = await Promise.allSettled(handles.map(handle => handle.dispose()));
          for (const result of disposed) if (result.status === 'rejected') { lifecycle.fail(result.reason); privateEvent(page, 'capture-handle-disposal-failed', { error: diagnosticError(result.reason) }); }
        }
      }),
    ]);
    for (const result of [screenshot, host, frames]) if (result.status === 'rejected') lifecycle.fail(result.reason);
    const safeState = (value: unknown): unknown => typeof value === 'string' ? sanitizeDiagnosticText(value)
      : Array.isArray(value) ? value.map(safeState) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, safeState(item)])) : value;
    const captured = (result: PromiseSettledResult<unknown>) => result.status === 'fulfilled' ? { ok: true, value: safeState(result.value) } : { ok: false, error: diagnosticError(result.reason) };
    await boundedDiagnostic(() => writeFile(`${pathPrefix}.json`, JSON.stringify({ schemaVersion: 1, ...identity, ...diagnosticTime(), phase, error: diagnosticError(error), url: sanitizeDiagnosticUrl(page.url()), closed: page.isClosed(),
      screenshot: screenshot.status === 'fulfilled' ? { ok: true } : { ok: false, error: diagnosticError(screenshot.reason) }, host: captured(host), frames: captured(frames) }, null, 2) + '\n'));
  }
  const captureFailure = <T>(page: Page, phase: string, work: () => Promise<T>) => withFailureDiagnostics(work,
    error => { lifecycle.fail(error); return capturePageFailure(page, phase, error); }, error => { lifecycle.fail(error); privateEvent(page, 'capture-failed', { phase, error: diagnosticError(error) }); });
  async function ready(at: number, page = owner) {
    await captureFailure(page, `ready-v${at}`, async () => {
      const view = editor(page); await view.locator(`[data-testid="poster-editor"][data-version="${at}"]`).waitFor({ timeout: 90_000 });
      await view.locator('canvas').first().waitFor({ timeout: 90_000 }); await view.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 });
      assert.equal(await view.locator('.canvas-error').count(), 0); assert.equal(await page.locator(IFRAME).getAttribute('sandbox'), 'allow-scripts');
      assert.equal(await view.getByTestId('poster-editor').evaluate(() => window.origin), 'null');
    });
  }
  async function get<T>(suffix = ''): Promise<T> {
    return probe.evaluate(async endpoint => { const response = await fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(30_000) }); if (!response.ok) throw new Error(`Handoff observation HTTP ${response.status}`); return response.json(); }, api() + suffix) as Promise<T>;
  }
  async function state(purpose: string): Promise<State> {
    const document = await get<DocumentState>(), versions: VersionRecord[] = [];
    let cursor: string | null = null;
    do { const page: { items: VersionRecord[]; nextCursor: string | null } = await get(`/versions?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`); versions.push(...page.items); cursor = page.nextCursor; } while (cursor);
    versions.sort((a, b) => a.versionIdx - b.versionIdx);
    const thread = await get<ThreadDetail>(`/threads/${current!.threadId}`);
    const raw = { document: await jsonFile(`${purpose}-document.json`, document), versions: await jsonFile(`${purpose}-versions.json`, versions), thread: await jsonFile(`${purpose}-thread.json`, thread) };
    return { document, versions, thread, raw };
  }
  async function snapshot(at: number): Promise<PosterSnapshotV4> {
    const bytes = Uint8Array.from(await probe.evaluate(async endpoint => { const response = await fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(30_000) }); if (!response.ok) throw new Error(`Snapshot HTTP ${response.status}`); return [...new Uint8Array(await response.arrayBuffer())]; }, `${api()}/versions/${at}/snapshot`));
    const value = decodeSValue(bytes); assertPosterSnapshot(value); assert.equal(value.schemaVersion, 4);
    for (const asset of Object.values(value.assets)) assert(isSBlob(asset.blob), 'Formal images must be real SDK SBlobs');
    const bound = await file(`formal-v${at}.cbor`, bytes), prior = current!.snapshots.find(item => item.versionIdx === at);
    if (prior) same(prior.file, bound, 'Formal snapshots must be immutable'); else current!.snapshots.push({ versionIdx: at, file: bound });
    return value as PosterSnapshotV4;
  }
  async function native(purpose: string, page = owner, versionIdx?: number): Promise<Native> {
    await editor(page).getByLabel('导出格式', { exact: true }).selectOption('poster');
    const pending = page.waitForEvent('download', { timeout: 45_000 }); await editor(page).getByTestId('export').click();
    const download = await pending, path = join(directory, current!.caseId, `${purpose}.poster`); await mkdir(join(directory, current!.caseId), { recursive: true }); await download.saveAs(path); assert.equal(await download.failure(), null);
    const bytes = await readFile(path), value = await importNativePoster(bytes), bound = await file(`${purpose}.poster`, bytes);
    current!.nativeFiles.push({ purpose, file: bound, workingCopyDigest: workingCopyIdentity(value.scene, value.assets).digest, ...(versionIdx === undefined ? {} : { versionIdx }) }); return value;
  }
  async function resources(value: Native, purpose: string, formal?: PosterSnapshotV4) {
    for (const [assetId, asset] of Object.entries(value.scene.assets)) {
      const bytes = value.assets[assetId], photo = photoManifest.find(item => item.sha256 === hash(bytes));
      const blob = formal?.assets[assetId]?.blob; if (formal) assert(blob && isSBlob(blob));
      if (photo) { assert.equal(bytes.length, photo.byteLength); assert.equal(asset.mediaType, photo.mediaType); }
      current!.resources.push({ purpose, assetId, kind: 'image', ...(blob ? { blobHash: blob.hash } : {}), file: await file(`${purpose}-resource-${assetId}.bin`, bytes), mediaType: asset.mediaType, ...(photo ? { catalogPhotoId: photo.id } : {}) });
    }
    assert.equal(value.scene.schemaVersion, 4);
    assert.equal(Object.keys((value.scene as PosterDraftSceneV4).fontSources).length, 0, 'This handoff fixture uses bundled fonts only');
  }
  async function fresh(at: number, purpose: string, expected?: Native): Promise<Native> {
    const context = await profile(`fresh-${purpose}`), page = await context.newPage();
    try { return await captureFailure(page, `fresh-${purpose}`, async () => { await page.goto(url()); await ready(at, page); const result = await native(purpose, page, at), formal = await snapshot(at);
      same(result.scene, toDraftScene(formal), 'Fresh cookie-only View export must equal actual formal CBOR');
      if (expected) { same(result.scene, expected.scene, 'Reopened scene changed'); same(workingCopyIdentity(result.scene, result.assets), workingCopyIdentity(expected.scene, expected.assets), 'Reopened resource bytes changed'); }
      await resources(result, purpose, formal); return result;
    });
    } finally { await closeProfile(context); }
  }
  async function draftRow(baseVersionIdx: number): Promise<DraftRow | undefined> {
    return owner.evaluate(async ({ id, base }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open('unidocs-view-drafts', 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); request.onupgradeneeded = () => { request.transaction?.abort(); reject(new Error('Expected existing real draft database')); }; });
      try { const rows = await new Promise<(Omit<DraftRow, 'bytes'> & { scope: string; bytes: ArrayBuffer })[]>((resolve, reject) => {
        const transaction = db.transaction('drafts', 'readonly'), request = transaction.objectStore('drafts').getAll();
        transaction.oncomplete = () => resolve(request.result); transaction.onerror = () => reject(transaction.error); transaction.onabort = () => reject(transaction.error ?? new Error('Readonly draft transaction aborted')); request.onerror = () => reject(request.error);
      });
        const row = rows.find(item => JSON.parse(item.scope)[2] === id && item.baseVersionIdx === base);
        return row ? { baseVersionIdx: row.baseVersionIdx, format: row.format, bytes: [...new Uint8Array(row.bytes)], state: row.state, updatedAt: row.updatedAt } : undefined;
      } finally { db.close(); }
    }, { id: current!.documentId, base: baseVersionIdx });
  }
  async function durable(purpose: string, baseVersionIdx: number, expected: PosterDraftScene) {
    const row = await poll(() => draftRow(baseVersionIdx), value => !!value && isDeepStrictEqual(json(decodeDraft(Uint8Array.from(value.bytes)).state.scene), json(expected)), 'expected complete durable draft'); assert(row);
    const bytes = Uint8Array.from(row.bytes), decoded = decodeDraft(bytes);
    same(decoded.state.scene, expected, 'Durable draft scene differs');
    current!.drafts.push({ purpose, file: await file(`${purpose}.draft`, bytes), baseVersionIdx, format: row.format, state: row.state, updatedAt: row.updatedAt }); return { row, bytes, decoded };
  }
  async function faults() { return owner.evaluate(() => { assertBrowserFault(); return { ...(window as FaultWindow).__posterM6Handoff!.state }; function assertBrowserFault() { if (!(window as FaultWindow).__posterM6Handoff) throw new Error('Missing test fault controls'); } }); }
  async function arm(kind: 'holdCommit' | 'holdDocument' | 'holdSnapshot' | 'abortDraft') { await owner.evaluate(({ kind, endpoint, documentId }) => { const control = (window as FaultWindow).__posterM6Handoff; if (!control) throw new Error('Missing test fault controls'); Object.assign(control.state, { endpoint, documentId, [kind]: true }); }, { kind, endpoint: api(), documentId: current!.documentId }); }
  async function release(kind: 'commit' | 'document' | 'snapshot') { await owner.evaluate(kind => { const control = (window as FaultWindow).__posterM6Handoff; if (!control) throw new Error('Missing test fault controls'); control.release(kind); }, kind); }
  async function name(value: string, page = owner, elementId = TEXT, pageId = TARGET) {
    await editor(page).getByTestId(`page-${pageId}`).click(); await editor(page).getByRole('button', { name: '图层', exact: true }).click(); await editor(page).getByTestId(`layer-${elementId}`).click();
    await editor(page).getByLabel('图层名称', { exact: true }).fill(value); await editor(page).getByLabel('图层名称', { exact: true }).blur();
  }
  async function save(at: number, page = owner) { await editor(page).getByTestId('save-version').click(); await ready(at, page); await editor(page).locator('[data-testid="save-version"]:enabled').waitFor(); assert.equal((await get<DocumentState>()).currentVersionIdx, at); }
  function seed(caseId: string): PosterDraftSceneV4 {
    const value = initialPosterScene(4); value.pageSize = { width: 640, height: 480 }; value.pageOrder = [FIRST, TARGET, LAST];
    value.pages = Object.fromEntries(value.pageOrder.map((id, index) => [id, createPosterPage(4, { name: index < 2 ? `重复页名 · ${caseId}` : '保留末页', background: '#fffaf1', size: { width: 640 + index * 64, height: 480 }, childIds: [] })]));
    value.fonts = clonePoster(BUILTIN_FONTS_V4);
    for (const [index, pageId] of value.pageOrder.entries()) {
      const id = pageId === TARGET ? TEXT : `${TEXT}-${index}`;
      value.elements[id] = migratePosterElementToV4({ ...elementBase(`Original title ${index}`, 520, 100, 30, 30), type: 'text', text: `第 ${index + 1} 页 / stable page identity`, fontId: 'noto-regular', fontSize: 28, fill: '#243347', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' });
      value.pages[pageId].childIds.push(id);
    }
    value.assets[PHOTO] = { mediaType: 'image/jpeg', byteLength: originalPhoto.length, width: 1088, height: 1456 };
    value.elements[PHOTO] = { ...elementBase('Original licensed fixture photograph', 180, 240, 40, 160), type: 'image', blendMode: 'normal', assetId: PHOTO, fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 } };
    value.pages[LAST].childIds.push(PHOTO); return value;
  }
  async function create(caseId: CaseId) {
    current = { caseId, name: `M6 Agent handoff: ${caseId}`, documentId: '', threadId: '', targetPageId: TARGET, traffic: { agentRuns: [], versionPosts: [] }, snapshots: [], nativeFiles: [], drafts: [], resources: [], detail: {} }; cases.push(current);
    const context = await profile('owner'); owner = await context.newPage();
    const ownerPage = owner;
    lifecycle.own(`${profileRoles.get(context)!}-fault-restore`, async () => {
      try { if (!ownerPage.isClosed()) await ownerPage.evaluate(() => (window as FaultWindow).__posterM6Handoff?.restore()); }
      catch (error) { cleanupErrors.push(`Fault cleanup failed: ${diagnosticError(error)}`); throw error; }
    });
    await owner.addInitScript(installFaults);
    probe = await context.newPage(); await probe.goto(`${registration.urls.portal}/portal/`);
    await owner.goto(`${registration.urls.portal}/portal/`); await owner.getByRole('button', { name: '新建文档', exact: true }).click();
    await owner.getByLabel('名称', { exact: true }).fill(`M6 Agent · ${caseId}`); await owner.getByLabel('文档类型', { exact: true }).selectOption(registration.documentType); await owner.getByRole('button', { name: '创建', exact: true }).click();
    await owner.waitForURL(/#\/d\//); current.documentId = decodeURIComponent(new URL(owner.url()).hash.match(/^#\/d\/([^/]+)/)![1]); await ready(0);
    // The pinned Host only dispatches manual runs. The real thread is created
    // first so it can await a later unsaved browser draft without auto-running.
    await owner.getByRole('heading', { level: 1 }).getByRole('button', { name: '对整篇文档写批注', exact: true }).click();
    await owner.getByRole('textbox', { name: '整篇批注内容', exact: true }).fill(`M6 local deterministic model fixture · ${caseId}`);
    const pending = owner.waitForResponse(response => response.request().method() === 'POST' && response.url() === `${api()}/threads`);
    await owner.getByRole('button', { name: '添加', exact: true }).click(); const response = await pending; assert(response.ok());
    const thread = await responseJson(response) as { threadId: string }; assert.equal(typeof thread.threadId, 'string'); current.threadId = thread.threadId;
    const scene = seed(caseId), bytes = await exportNativePoster(scene, { [PHOTO]: originalPhoto });
    const input = await file('seed.poster', bytes); await editor().getByTestId('native-upload').setInputFiles(resolve(contextOutput(), input.path));
    await editor().getByTestId(`page-${LAST}`).waitFor({ timeout: 90_000 }); await editor().locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor();
    await editor().locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 }); current.detail.seed = input;
    assert.equal(current.traffic.agentRuns.length, 0); assert.equal(fixture.observations(current.documentId).length, 0); return { scene, assets: { [PHOTO]: originalPhoto } };
  }
  function contextOutput() { return context.output; }
  async function baseline() { current!.baseline = await state('baseline'); await snapshot(current!.baseline.document.currentVersionIdx!); }
  function plan(expected: Native, formalVersionIdx: number, action: M6AgentAction = { kind: 'read-only' }) {
    fixture.registerPlan({ documentId: current!.documentId, threadId: current!.threadId, formalVersionIdx, expectedBefore: { scene: expected.scene, workingCopyDigest: workingCopyIdentity(expected.scene, expected.assets).digest }, actions: [action], replyText: `M6 verified real tool round: ${current!.caseId}` });
  }
  async function clickAgent(generatedVersionIdx?: number): Promise<{ generated?: GeneratedNotice }> {
    // Host displays this result for four seconds. Observe it before dispatch so
    // later CBOR/resource reads cannot miss it; handle rejection immediately.
    const generated: GeneratedNotice | undefined = generatedVersionIdx === undefined ? undefined
      : owner.getByText(`已生成 v${generatedVersionIdx}`, { exact: true }).first().waitFor({ state: 'visible', timeout: 195_000 })
        .then(() => ({ visible: true as const }), error => ({ visible: false as const, error }));
    await owner.getByRole('button', { name: /^让 Agent / }).click();
    return { generated };
  }
  async function rejected(): Promise<string> {
    const failure = owner.getByText(/Agent 没有启动/).first(); await failure.waitFor({ timeout: 40_000 });
    await owner.getByRole('button', { name: '正在保存当前编辑…', exact: true }).waitFor({ state: 'hidden', timeout: 40_000 });
    const message = (await failure.textContent())!; assert(message.includes('Agent 没有启动'));
    return message;
  }
  function modelCalls() { return fixture.observations(current!.documentId).reduce((total, item) => total + item.modelCalls, 0); }
  async function finishBlocked(message: string, formalVersionIdx: number, detail: Record<string, unknown> = {}) {
    await Promise.all([...outstanding]); current!.final = await state('final'); await snapshot(formalVersionIdx);
    assert.equal(current!.traffic.agentRuns.length, 0, 'Rejected preparation must never call the real agent-runs API'); assert.equal(modelCalls(), 0);
    assert.equal(current!.final.document.currentVersionIdx, formalVersionIdx); assert.equal(current!.final.document.runningSince, null);
    same(current!.final.document.lastRun, current!.baseline!.document.lastRun, 'No round may complete after a rejected handoff');
    same(current!.final.thread.replies, current!.baseline!.thread.replies, 'Rejected handoff cannot fabricate a reply');
    Object.assign(current!.detail, { settled: { kind: 'preparation-rejected', message }, modelCallsBefore: 0, modelCallsAfter: 0, formalBefore: current!.baseline!.document.currentVersionIdx, formalAfter: formalVersionIdx, ...detail });
  }
  async function finishRound(formalVersionIdx: number, expectedVersionIdx: number, generated?: GeneratedNotice): Promise<M6AgentModelObservation> {
    await poll(async () => { await Promise.all([...outstanding]); return current!.traffic.agentRuns[0]; }, entry => !!entry && !!entry.response, 'real Agent run receipt');
    assert.equal(current!.traffic.agentRuns.length, 1);
    const receipt = current!.traffic.agentRuns[0]; assert(receipt.status && receipt.status >= 200 && receipt.status < 300);
    const run = receipt.response as { runId: string; delivery: string }; assert.equal(run.delivery, 'accepted'); assert.equal(typeof run.runId, 'string');
    if (expectedVersionIdx !== formalVersionIdx) assert(generated, 'Generated-version visibility must be observed before Agent dispatch');
    await Promise.all([
      poll(() => get<DocumentState>(), value => value.runningSince === null && value.lastRun?.runId === run.runId, 'actual Operator round settlement', 150_000),
      generated?.then(result => { if (!result.visible) throw result.error; }),
    ]);
    current!.final = await state('final'); assert.equal(current!.final.document.lastRun?.outcome, 'succeeded'); assert.equal(current!.final.document.currentVersionIdx, expectedVersionIdx);
    const observation = fixture.assertComplete(current!.threadId); assert.equal(observation.formalVersionIdx, formalVersionIdx); assert.equal(fixture.errors.length, 0);
    for (const check of observation.checks) {
      assert.equal(check.data.engineVersion, runtimeIdentity.engineVersion); assert.equal(check.data.complete, true); assert.equal(check.data.capability, 'structure+deterministic-text-layout');
      for (const font of check.data.fontDigests) assert.equal(font.sha256, builtinFontHashes[font.fontId], `Actual font bytes differ: ${font.fontId}`);
    }
    current!.operator = await jsonFile('operator.json', observation);
    const reply = current!.final.thread.replies.at(-1); assert(reply); assert(reply.submissionId); assert.equal(reply.respondThroughCommentIdx, current!.final.thread.comments.at(-1)!.commentIdx);
    assert.equal(reply.content.text, observation.replyText); assert.equal(reply.content.richContent, null); assert.deepEqual(reply.content.attachments, []);
    Object.assign(current!.detail, { settled: { kind: 'operator-succeeded', runId: run.runId }, formalVersionIdx, modelCallsBefore: 0, modelCallsAfter: observation.modelCalls });
    await ready(expectedVersionIdx); await owner.getByRole('button', { name: '正在保存当前编辑…', exact: true }).waitFor({ state: 'hidden' });
    if (expectedVersionIdx === formalVersionIdx) await owner.getByRole('button', { name: /^让 Agent / }).waitFor({ timeout: 45_000 });
    return observation;
  }
  function assertHumanVersions(indices: number[]) {
    assert.equal(current!.traffic.versionPosts.length, indices.length);
    for (const [index, versionIdx] of indices.entries()) {
      const request = current!.traffic.versionPosts[index]; assert(request.status && request.status >= 200 && request.status < 300);
      assert.equal((request.response as { versionIdx: number }).versionIdx, versionIdx);
      assert.equal(request.observedCurrentVersionIdx, versionIdx - 1);
      if (current!.traffic.agentRuns[0]) assert(request.sequence < current!.traffic.agentRuns[0].sequence);
      const version = current!.final!.versions.find(item => item.versionIdx === versionIdx); assert(version); assert.equal(version.parentVersionIdx, versionIdx - 1);
      assert.notEqual(version.authorAgentId, current!.final!.thread.replies.at(-1)?.authorAgentId, 'Pre-run saves must remain human authored');
      assert.notEqual(version.submissionId, current!.final!.thread.replies.at(-1)?.submissionId, 'Pre-run save and Agent reply need distinct real submissions');
    }
  }
  async function verify(caseId: CaseId, work: () => Promise<void>) {
    await check(`M6 Agent handoff: ${caseId}`, async () => {
      const firstProfile = profiles.length;
      try { await create(caseId); await work(); await Promise.all([...outstanding]); assert.deepEqual(unexpected, [], 'Every browser error needs explicit attribution'); assert.deepEqual(fixture.errors, [], 'No unexpected model request is allowed'); }
      catch (error) { lifecycle.fail(error); throw error; }
      finally {
        for (const profile of profiles.slice(firstProfile).reverse()) await closeProfile(profile);
      }
      await Promise.all([...outstanding]);
      assert.deepEqual(unexpected, [], 'Browser errors during cleanup must also be attributed');
      assert.deepEqual(fixture.errors, [], 'No late unexpected model request is allowed');
      assert.deepEqual(cleanupErrors, [], 'All actual test contexts and private traces must close'); await report('running');
    });
  }

  await runWithLifecycle({ lifecycle, business: async () => {
    await report('running');
    await verify('handoff-dirty-draft', async () => {
      await name('Unsaved whole-document handoff'); const expected = await native('before'); await durable('before', 0, expected.scene); await baseline();
      plan(expected, 1); await clickAgent(); const observed = await finishRound(1, 1); assertHumanVersions([1]);
      same(observed.reads[0].data.document, expected.scene, 'Actual Operator must read the entire dirty design after pre-save');
      assert.deepEqual(current!.final!.versions.map(item => item.versionIdx), [0, 1]);
      assert.equal(await owner.getByText(/已生成 v1/).count(), 0, 'A reply-only round cannot label the human pre-save as Agent output');
      await fresh(1, 'after', expected); Object.assign(current!.detail, { beforeNativePurpose: 'before', freshNativePurpose: 'after' });
    });

    await verify('handoff-inflight-newer-edit', async () => {
      await name('A captured by the first save'); const a = await native('save-a'); await baseline(); await arm('holdCommit');
      await editor().getByTestId('save-version').click(); await poll(faults, value => value.commitHolds === 1, 'first real commit response held');
      assert.equal((await get<DocumentState>()).currentVersionIdx, 1); same(toDraftScene(await snapshot(1)), a.scene, 'First actual committed version is A');
      await name('B entered while A save response is in flight');
      const b = await native('before');
      const expectedB = clonePoster(a.scene); expectedB.elements[TEXT].name = 'B entered while A save response is in flight'; same(b.scene, expectedB, 'The public export must contain the actual newer edit');
      // Read the complete durable draft as well, without touching Session internals.
      const kept = await durable('inflight-b', 0, b.scene); same(workingCopyIdentity(kept.decoded.state.scene, kept.decoded.bytes), workingCopyIdentity(b.scene, b.assets), 'Durable B bytes differ');
      plan(b, 2); await clickAgent(); await owner.getByRole('button', { name: '正在保存当前编辑…', exact: true }).waitFor();
      await editor().getByTestId('agent-context').filter({ hasText: '正在保存画布，准备交给 Agent' }).waitFor();
      assert.equal(await editor().getByLabel('图层名称', { exact: true }).count(), 0, 'Preparation removes the editable inspector'); assert.equal(current!.traffic.agentRuns.length, 0); assert.equal(modelCalls(), 0);
      const gated = await jsonFile('inflight-gate.json', { fault: await faults(), formalVersionIdx: (await get<DocumentState>()).currentVersionIdx, agentRequests: current!.traffic.agentRuns.length, modelCalls: modelCalls(), latestDraftPurpose: 'inflight-b' });
      await release('commit'); const observed = await finishRound(2, 2); assertHumanVersions([1, 2]);
      same(toDraftScene(await snapshot(2)), b.scene, 'Second actual save must contain complete B'); same(observed.reads[0].data.document, b.scene, 'Operator must start from B');
      assert.deepEqual(current!.final!.versions.map(item => item.versionIdx), [0, 1, 2]); await fresh(2, 'after', b);
      await name('C entered after handoff'); const c = await native('post-handoff-draft'); await durable('post-handoff-draft', 2, c.scene);
      assert.equal((await get<DocumentState>()).currentVersionIdx, 2); assert.notEqual(workingCopyIdentity(c.scene, c.assets).digest, observed.reads[0].data.workingCopyDigest);
      assert.equal(await editor().getByTestId('poster-editor').getAttribute('data-dirty'), 'true');
      Object.assign(current!.detail, { firstSavedNativePurpose: 'save-a', beforeNativePurpose: 'before', beforeDraftPurpose: 'inflight-b', freshNativePurpose: 'after', postHandoffNativePurpose: 'post-handoff-draft', gate: gated });
    });

    await verify('handoff-composition-blocked', async () => {
      await name('Pending input fixture'); const before = await native('before'); await durable('before', 0, before.scene); await baseline();
      const dialog = await openRichText(editor()), input = dialog.getByLabel('富文本内容', { exact: true });
      const valueBefore = await input.inputValue(), pending = '尚未完成的中文输入 / kept pending';
      await beginSyntheticComposition(input, pending); assert(await dialog.getByRole('button', { name: '完成编辑', exact: true }).isDisabled());
      await clickAgent(); const message = await rejected(), valueAfterRejection = await input.inputValue(); assert.equal(valueAfterRejection, pending);
      const retained = await durable('after-rejection', 0, before.scene); assert.equal(retained.decoded.state.scene.elements[TEXT].type, 'text');
      await input.dispatchEvent('compositionend', { data: pending }); await finishRichText(editor());
      const after = await native('after-input-finished'); const element = after.scene.elements[TEXT]; assert.equal(element.type, 'text'); if (element.type === 'text') assert.equal(element.text, pending);
      const inputEvidence = { elementId: TEXT, valueBefore, valueAfterRejection, valueAfterCompositionEnd: element.type === 'text' ? element.text : null, syntheticCompositionEvents: true, physicalImeValidated: false };
      await finishBlocked(message, 0, { preservedDraftPurposes: ['before', 'after-rejection'], input: { ...inputEvidence, artifact: await jsonFile('input.json', inputEvidence) } });
      assert.equal(current!.traffic.versionPosts.length, 0);
    });

    await verify('handoff-save-failed', async () => {
      await name('Recoverable draft before failed storage'); const before = await native('before'), kept = await durable('before', 0, before.scene); await baseline();
      await arm('abortDraft'); await clickAgent(); const message = await rejected(), fault = await faults(); assert.equal(fault.aborts, 1); assert.equal(fault.abortDraft, false);
      const after = await durable('after-rejection', 0, before.scene); assert.deepEqual(after.bytes, kept.bytes, 'Aborted transaction must preserve the exact previously durable bytes');
      const live = await native('after-rejection'); same(workingCopyIdentity(live.scene, live.assets), workingCopyIdentity(before.scene, before.assets), 'Failed preparation lost live content');
      await resources(live, 'retained-draft'); await finishBlocked(message, 0, { preservedDraftPurposes: ['before', 'after-rejection'], fault: { kind: 'indexeddb-transaction-abort', armed: fault.abortDraft, count: fault.aborts } });
      assert.equal(current!.traffic.versionPosts.length, 0);
    });

    await verify('handoff-stale-conflict', async () => {
      await save(1); const rivalContext = await profile('rival'), rival = await rivalContext.newPage(); await rival.goto(url()); await ready(1, rival);
      await name('L retained against stale v1'); const before = await native('before'); await durable('before', 1, before.scene); await baseline();
      await name('R committed from another profile', rival); await save(2, rival); const remote = await snapshot(2); assert.equal(remote.elements[TEXT].name, 'R committed from another profile');
      // Do not guess whether the SSE update arrived first. A real user save
      // observes the current pointer (or real 409), then keeps the local scene.
      await editor().getByTestId('save-version').click(); await editor().getByRole('alert').filter({ hasText: /冲突|版本/ }).first().waitFor({ timeout: 30_000 });
      await clickAgent(); const message = await rejected(); const live = await native('after-rejection'); same(live.scene, before.scene, 'Stale conflict replaced the local branch');
      await durable('after-rejection', 1, before.scene); await resources(live, 'retained-draft'); await finishBlocked(message, 2, { preservedDraftPurposes: ['before', 'after-rejection'], rivalCommittedVersionIdx: 2 });
      assert.equal(current!.final!.versions.length, 3); await fresh(2, 'remote-after');
    });

    await verify('handoff-connection-replaced', async () => {
      await name('Draft saved before the retired channel completes'); const before = await native('before'); await durable('before', 0, before.scene); await baseline();
      const oldFrame = await owner.locator(IFRAME).elementHandle().then(handle => handle?.contentFrame()); assert(oldFrame);
      await arm('holdDocument'); await clickAgent();
      // Both the post-commit refresh and the preparation's final getDocument
      // must reach the real server. Holding only the first could test refresh
      // latency while accidentally allowing runAgent through the second.
      await poll(faults, value => value.documentHolds >= 2, 'refresh and final preparation document responses held');
      await editor().locator('[data-testid="save-version"]:enabled').waitFor(); await ready(1);
      await owner.getByRole('button', { name: '正在保存当前编辑…', exact: true }).waitFor(); assert.equal(current!.traffic.agentRuns.length, 0);
      const held = await faults(); await owner.getByRole('button', { name: '版本历史', exact: true }).click();
      await owner.locator(IFRAME).waitFor({ state: 'detached' }); assert(oldFrame.isDetached());
      // Keep the parent refresh pending after its coherent old v0 state has
      // survived the history transition. The actual v1 response is retained;
      // a replacement View must not initialize and restore the old v0 draft.
      await arm('holdSnapshot');
      await release('document'); const message = await rejected(); assert.match(message, /编辑器连接已变化/);
      await poll(faults, value => value.snapshotHolds >= 1, 'real refreshed v1 snapshot held');
      await owner.getByRole('button', { name: '返回讨论', exact: true }).click();
      const region = owner.getByRole('region', { name: '当前版本', exact: true });
      const refreshNotice = region.getByText('正在刷新文档版本…', { exact: true });
      await refreshNotice.waitFor();
      const pendingRefresh = { fault: await faults(), notice: await refreshNotice.textContent(), busy: await region.getAttribute('aria-busy'), iframeCount: await region.locator('iframe').count() };
      assert.equal(pendingRefresh.fault.holdSnapshot, true); assert(pendingRefresh.fault.snapshotHolds >= 1);
      assert.equal(pendingRefresh.busy, 'true'); assert.equal(pendingRefresh.iframeCount, 0, 'Pending parent refresh must not expose an editable stale connection');
      const pendingArtifact = await jsonFile('connection-refresh-pending.json', pendingRefresh);
      await release('snapshot'); await ready(1);
      const newFrame = await owner.locator(IFRAME).elementHandle().then(handle => handle?.contentFrame()); assert(newFrame && newFrame !== oldFrame);
      const kept = await native('after-rejection'); same(kept.scene, before.scene, 'New connection lost the successful real pre-save'); await durable('after-rejection', 1, kept.scene);
      await finishBlocked(message, 1, { preservedDraftPurposes: ['before', 'after-rejection'], connection: { oldFrameDetached: oldFrame.isDetached(), newFrameLoaded: !newFrame.isDetached(), heldDocumentResponses: held.documentHolds, pendingRefresh: pendingArtifact } });
      assertHumanVersions([1]); await fresh(1, 'after', before); Object.assign(current!.detail, { beforeNativePurpose: 'before', freshNativePurpose: 'after' });
    });

    for (const mode of ['replace-page', 'insert-pages'] as const) await verify(`template-${mode}`, async () => {
      await save(1); const before = await native('before', owner, 1); await baseline();
      const idPrefix = `m6-${mode}`, action: M6AgentAction = { kind: 'template', mode, templateId: 'atelier-editorial-set', templateVersion: '1', targetPageId: TARGET, idPrefix, ...(mode === 'replace-page' ? { pageIndex: 2, sizePolicy: 'fit-current' as const } : {}) };
      plan(before, 1, action); const { generated } = await clickAgent(2); const observation = await finishRound(1, 2, generated); assertHumanVersions([1]);
      const after = await fresh(2, 'after'), formal = await snapshot(2); same(observation.reads[1].data.document, after.scene, 'Real template working copy did not reach actual Host submission');
      assert.equal(observation.reads[1].data.workingCopyDigest, workingCopyIdentity(after.scene, after.assets).digest);
      assert.notEqual(observation.reads[0].data.workingCopyDigest, observation.reads[1].data.workingCopyDigest);
      const unchanged = mode === 'replace-page' ? before.scene.pageOrder.filter(id => id !== TARGET) : before.scene.pageOrder;
      for (const pageId of unchanged) { same(after.scene.pages[pageId], before.scene.pages[pageId], 'Template changed an unrelated page'); for (const id of pageElementIds(before.scene, pageId)) same(after.scene.elements[id], before.scene.elements[id], 'Template changed an unrelated editable element'); }
      const catalogScene = instantiateTemplate('atelier-editorial-set');
      if (mode === 'replace-page') {
        same(after.scene.pageOrder, before.scene.pageOrder, 'Replacement changed page IDs or order'); same(effectivePageSize(after.scene, TARGET), effectivePageSize(before.scene, TARGET), 'fit-current must retain the target size');
        assert.equal(after.scene.pages[TARGET].name, catalogScene.pages[catalogScene.pageOrder[2]].name, 'Replacement must apply the selected zero-based template page');
      } else {
        assert.equal(after.scene.pageOrder.length, before.scene.pageOrder.length + 6); same(after.scene.pageOrder.slice(0, 2), before.scene.pageOrder.slice(0, 2), 'Insert must retain target page placement'); assert.equal(after.scene.pageOrder.at(-1), LAST); assert(after.scene.pageOrder.slice(2, 8).every(id => !before.scene.pageOrder.includes(id)));
        same(after.scene.pageOrder.slice(2, 8).map(id => after.scene.pages[id].name), catalogScene.pageOrder.map(id => catalogScene.pages[id].name), 'Inserted pages must follow the catalog set order');
      }
      const photo = photoManifest.find(item => item.id === 'atelier-still-life'); assert(photo); const assetId = `photo-${photo.sha256}`;
      assert(formal.assets[assetId] && isSBlob(formal.assets[assetId].blob)); assert.equal(hash(after.assets[assetId]), photo.sha256); assert.equal(after.assets[assetId].length, photo.byteLength);
      assert.equal(hash(after.assets[PHOTO]), hash(originalPhoto)); assert(isSBlob(formal.assets[PHOTO].blob));
      const editedIds = mode === 'replace-page' ? pageElementIds(after.scene, TARGET) : after.scene.pageOrder.slice(2, 8).flatMap(id => pageElementIds(after.scene, id));
      assert(editedIds.some(id => after.scene.elements[id].type === 'text')); assert(editedIds.some(id => after.scene.elements[id].type === 'image'));
      const version = current!.final!.versions.find(item => item.versionIdx === 2), reply = current!.final!.thread.replies.at(-1); assert(version && reply);
      assert.equal(version.parentVersionIdx, 1); assert.equal(version.submissionId, reply.submissionId); assert.equal(version.authorAgentId, reply.authorAgentId);
      assert(version.addressedComments.some(item => item.threadId === current!.threadId && item.commentIdx === reply.respondThroughCommentIdx));
      Object.assign(current!.detail, { mode, idPrefix, targetPageId: TARGET, beforeVersionIdx: 1, afterVersionIdx: 2, beforeNativePurpose: 'before', afterNativePurpose: 'after', freshNativePurpose: 'after', insertedPageCount: mode === 'insert-pages' ? 6 : 0 });
      // v1 resources are bound separately so summary can recompute both actual
      // formal identities without trusting the fixture's cached reads array.
      await resources(before, 'before', await snapshot(1));
      const appliedPages = mode === 'replace-page' ? [TARGET] : after.scene.pageOrder.slice(2, 8);
      const previews: { pageId: string; file: FileRef }[] = [];
      for (const pageId of appliedPages) {
        await editor().getByTestId(`page-${pageId}`).click();
        await editor().locator('.canvas-loading').waitFor({ state: 'hidden' });
        previews.push({ pageId, file: await file(`applied-${pageId}.png`, await editor().locator('.canvas-viewport').screenshot({ animations: 'disabled' })) });
      }
      current!.detail.appliedPagePreviews = previews;
    });
    assert.deepEqual(cases.map(item => item.caseId), [...M6_AGENT_HANDOFF_CASE_IDS]);
  }, collect: async () => {
    while (outstanding.size) {
      for (const result of await Promise.allSettled([...outstanding])) if (result.status === 'rejected') lifecycle.fail(result.reason);
    }
    if (fixture.errors.length) lifecycle.fail(new Error(`Unexpected model fixture errors: ${fixture.errors.join('; ')}`));
    for (const { pathPrefix, ...data } of privateProfiles.values()) await lifecycle.attempt(async () => {
      try { await writeFile(`${pathPrefix}.diagnostics.json`, JSON.stringify({ schemaVersion: 1, ...data, closedAt: diagnosticTime() }, null, 2) + '\n'); }
      catch (error) { cleanupErrors.push(`Private diagnostic write failed: ${diagnosticError(error)}`); throw error; }
    });
  }, publish: async final => { await report(final.outcome === 'complete' ? 'passed' : 'failed', lifecycle.errors[0], final); } });
}
