import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import type { Download } from 'playwright';
import { exportNativePoster, importNativePoster, toDraftScene, type PosterDraftSceneV4, type PosterSnapshot } from '@unidocs/doctype-poster';
import { M5_CAPACITY_FIXTURE as FIXTURE, M5_LOSSLESS_CAPACITY_FIXTURE, m5CapacityPng, m5CapacityScene, m5LosslessCapacityPng, m5LosslessCapacityScene } from '../fixtures/m5/pdf-capacity.ts';
import { inspectPdf } from '../pdf/runtime.ts';
import type { EditableComponentsE2eContext } from './editable-components-e2e.ts';
import { profileFor } from './browser-profiles.js';
import { assertM5BatchFile, m5BatchPlanFromUi, type M5BatchPlan } from '../../scripts/m5-summary.js';

const FILE_LIMIT = 16 * 1024 * 1024;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type PdfRequestMetadata = { filename: string; contentType: string; byteLength: number };
type ProbeStatus = {
  bound: boolean; originalParamsWereEmpty: boolean; prototypeRestored: boolean; listenerAttached: boolean;
  handlerRestored: boolean; handlerClearedByNativeClose: boolean; observationError: string | null;
  closeMethodRestored: boolean; portCloseCalls: number; requests: PdfRequestMetadata[]; duplicatePdfRequests: number;
  armed: boolean; holding: boolean; holdObserved: boolean; heldResponseWasSuccessful: boolean;
  forwardAttempts: number; forwardResult: 'not-attempted' | 'native-returned' | 'native-threw';
};
type BatchProbe = { status(): ProbeStatus; arm(): void; release(): ProbeStatus; cleanup(): ProbeStatus };
type ProbeWindow = Window & { __posterM5BatchProbe?: BatchProbe };

/** Real Host batch acceptance. The initial unmodified 下载源码 request only
 * identifies the current channel. A delegating observer counts PDF host.download
 * requests. For cancellation/lifecycle coverage, the actual Host handler runs
 * and initiates the actual browser download before its original response and
 * transfer arguments are held. No planner, renderer, handler or result is mocked.
 * Version history replaces the View while retaining the parent realm, permitting
 * a finally attempt to forward that exact old response even after port.close().
 */
export async function runM5PdfBatchesE2e(context: EditableComponentsE2eContext & {
  enterSingletonDocument(): Promise<() => Promise<void>>;
}): Promise<void> {
  const { page, editor, save, snapshot, download, reload, check } = context;
  const directory = join(context.output, 'm5-pdf-batches'); await mkdir(directory, { recursive: true });
  const root = editor.getByTestId('poster-editor'), preflight = editor.getByRole('dialog', { name: 'PDF 导出预检', exact: true });
  const confirm = preflight.getByRole('button', { name: /^确认并下载全部 [1-9]\d* 个 PDF$/ });
  const engine = profileFor(page.context().browser()!).engine;
  assert.equal(await root.getAttribute('data-dirty'), 'false', 'M5 batch acceptance starts from a saved Host document');
  const original = await snapshot(), backup = await download('poster', 'm5-batches-baseline'), png = m5CapacityPng();
  assert.equal(original.schemaVersion, 4); assert.equal(png.length, FIXTURE.pngBytes); assert.equal(hash(png), FIXTURE.pngSha256);
  const observedPdfs: Download[] = [], evidence: Record<string, unknown>[] = [], protocolCleanup: Array<{ check: string; status: ProbeStatus }> = [];
  const observeDownload = (item: Download) => { if (/\.pdf$/i.test(item.suggestedFilename())) observedPdfs.push(item); };
  page.on('download', observeDownload);
  let activeCheck = 'setup', serial = 0, firstBatchHash = '';
  let firstPlan: M5BatchPlan | undefined;
  let losslessPng: Buffer | undefined;
  async function report(status: 'running' | 'passed' | 'failed', error?: unknown) {
    await writeFile(join(directory, 'evidence.json'), JSON.stringify({ status, fixture: FIXTURE,
      mechanism: 'Actual native import/save/reopen, real PDF UI and Host downloads. Scheduling holds only an actual Host response after its handler executes. Connection replacement uses version history, not a whole-page reload.',
      checks: evidence, protocolCleanup,
      ...(status === 'failed' ? { failedCheck: activeCheck, error: error instanceof Error ? error.message : String(error) } : {}),
    }, null, 2) + '\n');
  }
  async function verify(name: string, work: () => Promise<Record<string, unknown>>) {
    activeCheck = name;
    await check(name, async () => { evidence.push({ name, ...await work() }); await report('running'); });
  }
  async function drawn() {
    await editor.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 });
    assert.equal(await editor.locator('.canvas-error').count(), 0, 'Capacity fixture must render in the actual View');
  }
  function sourceForScene(scene: PosterDraftSceneV4) {
    const lossless = Object.hasOwn(scene.assets, 'noise-lossless');
    const assetId = lossless ? 'noise-lossless' : 'noise';
    const fixture = lossless ? M5_LOSSLESS_CAPACITY_FIXTURE : FIXTURE;
    assert.deepEqual(Object.keys(scene.assets), [assetId]);
    assert.deepEqual(scene.assets[assetId], { mediaType: 'image/png', width: fixture.width, height: fixture.height, byteLength: fixture.pngBytes });
    const bytes = lossless ? losslessPng ??= m5LosslessCapacityPng() : png;
    assert.equal(bytes.length, fixture.pngBytes); assert.equal(hash(bytes), fixture.pngSha256);
    return { fixture, bytes, assetId };
  }
  async function importFixture(singleton: boolean) {
    const scene = singleton && engine === 'webkit' ? m5LosslessCapacityScene() : m5CapacityScene(singleton);
    const path = join(directory, singleton ? 'singleton-source.poster' : 'three-batch-source.poster');
    const source = sourceForScene(scene);
    await writeFile(path, await exportNativePoster(scene, { [source.assetId]: source.bytes }));
    await editor.getByTestId('native-upload').setInputFiles(path);
    await editor.locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(scene.elements).length}"]`).waitFor({ timeout: 90_000 });
    await editor.getByTestId('page-capacity-1').waitFor(); await drawn(); await save(); await reload(); await drawn();
    assert.deepEqual(toDraftScene(await snapshot()), scene, 'Capacity input must survive actual Host save and reopen');
    assert.equal(await root.getAttribute('data-dirty'), 'false'); return scene;
  }
  async function nativeFromView(name: string, expected: PosterDraftSceneV4) {
    // The existing editor UI selects .poster and uses the actual Host download
    // API. The Host's own 下载源码 action sends {} and currently defaults to PNG.
    const { path, bytes } = await download('poster', join('m5-pdf-batches', `${++serial}-${name}`));
    const native = await importNativePoster(bytes);
    assert.deepEqual(native.scene, expected, 'The actual native export through Host download must retain the live design');
    const source = sourceForScene(expected);
    const actualPng = native.assets[source.assetId];
    assert.deepEqual(Buffer.from(actualPng), source.bytes, 'The actual native export through Host download must retain the exact source PNG');
    assert.equal(hash(actualPng), source.fixture.pngSha256);
    return { file: basename(path), sourcePngBytes: actualPng.length, sourcePngSha256: hash(actualPng) };
  }
  async function bindHostChannel() {
    const pending = page.waitForEvent('download', { predicate: item => /\.png$/i.test(item.suggestedFilename()), timeout: 45_000 });
    await page.getByRole('button', { name: '下载源码', exact: true }).click();
    const item = await pending, path = join(directory, `${++serial}-unmodified-host-default-export.png`);
    await item.saveAs(path); assert.equal(await item.failure(), null);
    const bytes = await readFile(path); assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    return { file: basename(path), actualFormat: 'png', byteLength: bytes.length, sha256: hash(bytes) };
  }
  async function unchanged(formal: PosterSnapshot, version: string | null) {
    assert.deepEqual(await snapshot(), formal, 'PDF export must not mutate the formal snapshot');
    assert.equal(await root.getAttribute('data-version'), version, 'PDF export must not save a new formal version');
    assert.equal(await root.getAttribute('data-dirty'), 'false', 'PDF export must not dirty the live design');
  }
  async function installProbe() {
    await page.evaluate(() => {
      const owner = window as ProbeWindow;
      if (owner.__posterM5BatchProbe) throw new Error('An M5 batch probe is already installed');
      const prototype = MessagePort.prototype, originalPostMessage = prototype.postMessage;
      let port: MessagePort | undefined, contextId: string | undefined, detach: (() => void) | undefined;
      let originalMessageHandler: MessagePort['onmessage'], observationError: string | null = null;
      let handlerClearedByNativeClose = false;
      let closeDescriptor: PropertyDescriptor | undefined, wrappedClose: MessagePort['close'] | undefined;
      let originalParamsWereEmpty = false, closeMethodRestored = true, portCloseCalls = 0, duplicatePdfRequests = 0;
      let armed = false, holdObserved = false, heldResponseWasSuccessful = false, selectedRequestId: string | undefined;
      let held: { port: MessagePort; message: unknown; extra: unknown[] } | undefined;
      let forwardAttempts = 0, forwardResult: ProbeStatus['forwardResult'] = 'not-attempted';
      const requests: PdfRequestMetadata[] = [], requestIds = new Set<string>();
      const restore = () => { if (prototype.postMessage === wrapped) prototype.postMessage = originalPostMessage; };
      const status = (): ProbeStatus => ({ bound: !!port, originalParamsWereEmpty, prototypeRestored: prototype.postMessage === originalPostMessage,
        listenerAttached: !!detach, handlerRestored: !port || port.onmessage === originalMessageHandler,
        handlerClearedByNativeClose: handlerClearedByNativeClose && !!port && port.onmessage === null, observationError,
        closeMethodRestored, portCloseCalls, requests: requests.map(value => ({ ...value })), duplicatePdfRequests,
        armed, holding: !!held, holdObserved, heldResponseWasSuccessful, forwardAttempts, forwardResult });
      const release = () => {
        armed = false; restore();
        if (held) {
          const actual = held; held = undefined; forwardAttempts++;
          // Exactly one attempt with the original object and transfer args. A
          // closed MessagePort can return silently: this does not prove delivery.
          try { Reflect.apply(originalPostMessage, actual.port, [actual.message, ...actual.extra]); forwardResult = 'native-returned'; }
          catch { forwardResult = 'native-threw'; }
        }
        return status();
      };
      const wrapped: MessagePort['postMessage'] = function(this: MessagePort, message: unknown, ...extra: unknown[]) {
        const envelope = message as Record<string, unknown> | null;
        if (!port && envelope && typeof envelope === 'object' && envelope.kind === 'request' && envelope.method === 'view.export') {
          const params = envelope.params;
          originalParamsWereEmpty = params !== null && typeof params === 'object' && !Array.isArray(params) && Reflect.ownKeys(params).length === 0;
          if (!originalParamsWereEmpty || typeof envelope.contextId !== 'string') { restore(); throw new Error('Unexpected Host default export request'); }
          port = this; contextId = envelope.contextId; restore();
          const boundPort = port, originalClose = port.close;
          closeDescriptor = Object.getOwnPropertyDescriptor(port, 'close'); closeMethodRestored = false;
          wrappedClose = function(this: MessagePort) {
            const hadObservedHandler = this === boundPort && this.onmessage === observedHandler;
            portCloseCalls++; const result = Reflect.apply(originalClose, this, []);
            // WebKit's native close clears onmessage. Preserve that closed state;
            // cleanup must not reattach the old Host handler to a closed port.
            if (hadObservedHandler && this.onmessage === null) handlerClearedByNativeClose = true;
            return result;
          };
          Object.defineProperty(port, 'close', { configurable: true, writable: true, value: wrappedClose });
          const observe = (event: MessageEvent) => {
            const request = event.data as Record<string, unknown> | null;
            if (!request || typeof request !== 'object' || request.kind !== 'request' || request.method !== 'host.download' || request.contextId !== contextId) return;
            const file = request.params as Record<string, unknown> | null;
            if (!file || file.contentType !== 'application/pdf') return;
            if (typeof request.id !== 'string' || typeof file.filename !== 'string' || !(file.bytes instanceof ArrayBuffer))
              throw new Error('Invalid actual Host PDF request');
            if (requestIds.has(request.id)) duplicatePdfRequests++; requestIds.add(request.id);
            requests.push({ filename: file.filename, contentType: file.contentType, byteLength: file.bytes.byteLength });
            if (armed && selectedRequestId === undefined) selectedRequestId = request.id;
          };
          // MessagePort dispatch can run the earlier onmessage handler and its
          // promise continuation before a later capture listener. Preserve and
          // immediately call the actual handler with the same event/this/return
          // value, recording the request synchronously before that call. Only
          // the subsequent real successful response is eligible to be held.
          originalMessageHandler = boundPort.onmessage;
          if (typeof originalMessageHandler !== 'function') throw new Error('Actual Host onmessage handler is unavailable');
          const handler = originalMessageHandler;
          const observedHandler: MessagePort['onmessage'] = function(this: MessagePort, event: MessageEvent) {
            try { observe(event); } catch (error) { observationError = error instanceof Error ? error.message : String(error); }
            return Reflect.apply(handler, this, [event]);
          };
          boundPort.onmessage = observedHandler;
          detach = () => { if (boundPort.onmessage === observedHandler) boundPort.onmessage = handler; };
        }
        if (armed && this === port && envelope && typeof envelope === 'object' && envelope.kind === 'response'
          && envelope.contextId === contextId && selectedRequestId !== undefined && envelope.id === selectedRequestId) {
          // The real receive(host.download) has already returned. Hold only its
          // actual response, never the incoming request or actual handler.
          held = { port: this, message, extra }; holdObserved = true;
          heldResponseWasSuccessful = !('error' in envelope); armed = false; restore(); return;
        }
        return Reflect.apply(originalPostMessage, this, [message, ...extra]);
      };
      owner.__posterM5BatchProbe = {
        status, release,
        arm() {
          if (!port || held || holdObserved || prototype.postMessage !== originalPostMessage) throw new Error('Cannot arm the actual-response hold');
          armed = true; prototype.postMessage = wrapped;
        },
        cleanup() {
          release(); detach?.(); detach = undefined;
          if (port && port.close === wrappedClose) {
            if (closeDescriptor) Object.defineProperty(port, 'close', closeDescriptor);
            else Reflect.deleteProperty(port, 'close');
            closeMethodRestored = true;
          }
          const final = status(); delete owner.__posterM5BatchProbe; return final;
        },
      };
      prototype.postMessage = wrapped;
    });
  }
  async function probeStatus() {
    return page.evaluate(() => { const probe = (window as ProbeWindow).__posterM5BatchProbe; if (!probe) throw new Error('Missing batch probe'); return probe.status(); });
  }
  async function releaseResponse() {
    return page.evaluate(() => { const probe = (window as ProbeWindow).__posterM5BatchProbe; if (!probe) throw new Error('Missing batch probe'); return probe.release(); });
  }
  async function cleanupProbe() {
    return page.evaluate(() => (window as ProbeWindow).__posterM5BatchProbe?.cleanup());
  }
  async function withProbe(scene: PosterDraftSceneV4, work: () => Promise<Record<string, unknown>>) {
    await installProbe();
    let result: Record<string, unknown> | undefined, binding: Awaited<ReturnType<typeof bindHostChannel>> | undefined;
    let primary: unknown, failed = false, cleanup: ProbeStatus | undefined;
    try {
      binding = await bindHostChannel();
      const bound = await probeStatus(); assert(bound.bound && bound.originalParamsWereEmpty && bound.prototypeRestored && bound.listenerAttached);
      await nativeFromView('before-pdf-case', scene);
      result = await work();
    } catch (error) { failed = true; primary = error; }
    finally {
      try { cleanup = await cleanupProbe(); if (cleanup) protocolCleanup.push({ check: activeCheck, status: cleanup }); }
      catch (error) { if (!failed) { failed = true; primary = error; } }
    }
    if (failed) throw primary;
    assert(cleanup?.prototypeRestored && (cleanup.handlerRestored || (cleanup.portCloseCalls > 0 && cleanup.handlerClearedByNativeClose))
      && cleanup.closeMethodRestored && !cleanup.listenerAttached && !cleanup.holding && !cleanup.armed, 'Protocol scheduling must be restored and the Host handler restored or cleared by native close');
    assert.equal(cleanup.observationError, null, 'Actual Host requests must satisfy the observation contract');
    return { ...result, binding, protocol: cleanup };
  }
  async function settings() {
    await editor.getByLabel('导出格式', { exact: true }).selectOption('pdf');
    await editor.getByRole('button', { name: '导出设置', exact: true }).click();
    const dialog = editor.getByRole('dialog', { name: '导出设置', exact: true }); await dialog.waitFor();
    await dialog.getByLabel('导出页面', { exact: true }).selectOption('all');
    await dialog.getByLabel('PDF 输出预设', { exact: true }).selectOption('screen');
    const quality = dialog.getByLabel('PDF 照片质量', { exact: true }); await quality.focus(); await quality.press('End');
    assert.equal(await quality.inputValue(), '100', 'The frozen real encoder quality must be selected through the UI');
    await dialog.getByRole('button', { name: '完成设置', exact: true }).click();
  }
  async function noMorePdfs(before: number, expected: number, label: string) {
    await pause(350);
    assert.equal(observedPdfs.length - before, expected, `${label}: exact actual browser PDF downloads`);
    const state = await probeStatus(); assert.equal(state.requests.length, expected, `${label}: exact actual Host PDF requests`);
    assert.equal(state.duplicatePdfRequests, 0, `${label}: no repeated request identity`); return state;
  }
  async function openPreflight(name: string, singleton = false) {
    await settings(); const before = observedPdfs.length;
    await editor.getByTestId('export').click(); await preflight.waitFor();
    await confirm.or(preflight.getByRole('alert')).first().waitFor({ timeout: 90_000 });
    await preflight.screenshot({ path: join(directory, `${name}-preflight.png`) });
    let plan: M5BatchPlan | undefined;
    if (!singleton) {
      assert.equal(await preflight.getByRole('alert').count(), 0, `Actual preflight failed: ${await preflight.textContent()}`);
      assert(await confirm.isVisible()); assert.equal(await preflight.locator('.pdf-page-results > li').count(), FIXTURE.pageCount);
      plan = m5BatchPlanFromUi(await confirm.textContent() ?? '', await preflight.locator('.export-summary > strong').textContent() ?? '',
        await preflight.locator('.export-summary > ul > li > p').allTextContents(), engine);
      firstPlan ??= plan;
      assert.deepEqual(plan, firstPlan, 'The same saved design and settings must retain their preflight plan');
    }
    await noMorePdfs(before, 0, 'Preflight before confirmation'); return { before, plan, text: await preflight.textContent() ?? '' };
  }
  async function heldFirstResponse() {
    await page.waitForFunction(() => (window as ProbeWindow).__posterM5BatchProbe?.status().holding, undefined, { timeout: 90_000 });
    const state = await probeStatus(); assert(state.holdObserved && state.heldResponseWasSuccessful && state.prototypeRestored);
    assert.equal(state.requests.length, 1); assert.equal(state.forwardAttempts, 0); return state;
  }
  async function pdfFiles(before: number, count: number, name: string, plan: M5BatchPlan) {
    const deadline = Date.now() + 10_000;
    while (observedPdfs.length < before + count && Date.now() < deadline) await pause(50);
    assert.equal(observedPdfs.length - before, count, 'Exactly the expected actual browser PDF downloads must exist');
    const requests = (await probeStatus()).requests; assert.equal(requests.length, count);
    const files: Array<Record<string, unknown> & { sha256: string }> = [];
    for (let index = 0; index < count; index++) {
      const item = observedPdfs[before + index], request = requests[index], path = join(directory, `${name}-${index + 1}.pdf`);
      assert.equal(item.suggestedFilename(), request.filename); assert.equal(request.contentType, 'application/pdf');
      await item.saveAs(path); assert.equal(await item.failure(), null);
      const bytes = await readFile(path); assert.equal(bytes.length, request.byteLength); assert(bytes.length <= FILE_LIMIT);
      const inspection = await inspectPdf(path);
      const file = { file: basename(path), filename: request.filename, byteLength: bytes.length, sha256: hash(bytes),
        originalPages: [...plan.pageGroups[index]], inspection: basename(path).replace(/\.pdf$/, '.inspection.json') };
      assertM5BatchFile(file, inspection, plan, index); files.push(file);
    }
    return files;
  }
  async function closeResult() {
    await preflight.getByRole('button', { name: '关闭', exact: true }).click(); await preflight.waitFor({ state: 'hidden' });
  }

  await report('running');
  try {
    await verify('M5 real Host exports twelve frozen capacity pages as independently parsed PDF batches', async () => {
      const scene = await importFixture(false), formal = await snapshot(), version = await root.getAttribute('data-version');
      return withProbe(scene, async () => {
        const ready = await openPreflight('three-batches'); assert(ready.plan); const plan = ready.plan, total = plan.total; await confirm.click();
        await preflight.getByRole('status').filter({ hasText: 'PDF 导出完成' }).waitFor({ timeout: 90_000 });
        const status = await preflight.getByRole('status').textContent(); assert.match(status ?? '', new RegExp(`已完成 ${total}/${total} 个文件的下载请求`));
        await noMorePdfs(ready.before, total, 'Completed batch export'); const files = await pdfFiles(ready.before, total, 'completed', plan);
        assert.deepEqual(files.flatMap(file => file.originalPages), Array.from({ length: FIXTURE.pageCount }, (_, index) => index + 1));
        firstBatchHash = files[0].sha256; await closeResult(); await unchanged(formal, version);
        const native = await nativeFromView('after-completed', scene);
        await noMorePdfs(ready.before, total, 'Completed export after independent parsing and native verification');
        return { plan, actualDownloads: total, outcome: { status: 'completed', completed: total, total }, status, files, unchangedDesignAndVersion: true, native };
      });
    });
    await verify('M5 cancellation while the first actual Host response is pending completes exactly one planned download without retry', async () => {
      const scene = m5CapacityScene(), formal = await snapshot(), version = await root.getAttribute('data-version');
      return withProbe(scene, async () => {
        const ready = await openPreflight('cancel-after-real-first-download'); assert(ready.plan); const plan = ready.plan;
        await page.evaluate(() => (window as ProbeWindow).__posterM5BatchProbe!.arm());
        try {
          await confirm.click(); await heldFirstResponse();
          await preflight.getByRole('button', { name: '取消导出', exact: true }).click();
          await preflight.getByRole('status').filter({ hasText: '正在取消。已发送的下载请求会等待结束，之后停止。' }).waitFor();
          assert(await preflight.getByRole('button', { name: '正在取消…', exact: true }).isDisabled());
        } finally { await releaseResponse(); }
        await preflight.getByRole('status').filter({ hasText: 'PDF 导出已取消' }).waitFor({ timeout: 10_000 });
        const status = await preflight.getByRole('status').textContent(); assert.equal(status, `PDF 导出已取消，已完成 1/${plan.total} 个文件的下载请求。`);
        const settled = await noMorePdfs(ready.before, 1, 'Cancellation after the first actual Host response');
        assert.equal(settled.forwardAttempts, 1); assert.equal(settled.forwardResult, 'native-returned'); assert.equal(settled.portCloseCalls, 0);
        const files = await pdfFiles(ready.before, 1, 'cancelled', plan); assert.equal(files[0].sha256, firstBatchHash);
        await closeResult(); await unchanged(formal, version); const native = await nativeFromView('after-cancelled', scene);
        await noMorePdfs(ready.before, 1, 'Cancelled export after independent parsing and native verification');
        return { plan, actualDownloads: 1, outcome: { status: 'cancelled', completed: 1, total: plan.total }, status, files, unchangedDesignAndVersion: true, native };
      });
    });
    await verify('M5 connection replacement by version switch stops the old batch task and leaves the new current View usable', async () => {
      const scene = m5CapacityScene(), formal = await snapshot(), version = await root.getAttribute('data-version');
      assert(version !== null && Number(version) > 0);
      return withProbe(scene, async () => {
        const ready = await openPreflight('connection-replacement'); assert(ready.plan); const plan = ready.plan;
        await page.evaluate(() => (window as ProbeWindow).__posterM5BatchProbe!.arm());
        let native: Awaited<ReturnType<typeof nativeFromView>> | undefined;
        try {
          await confirm.click(); await heldFirstResponse();
          await page.getByRole('button', { name: '版本历史', exact: true }).click();
          const previous = String(Number(version) - 1); await page.getByLabel('查看版本', { exact: true }).selectOption(previous);
          const historical = page.frameLocator(`iframe[title="历史版本 v${previous} · 文档视图"]`);
          await historical.locator(`[data-testid="poster-editor"][data-version="${previous}"]`).waitFor({ timeout: 90_000 });
          assert(await historical.getByTestId('save-version').isDisabled());
          await page.waitForFunction(() => ((window as ProbeWindow).__posterM5BatchProbe?.status().portCloseCalls ?? 0) > 0, undefined, { timeout: 10_000 });
          await page.getByRole('button', { name: '返回讨论', exact: true }).click();
          await editor.locator(`[data-testid="poster-editor"][data-version="${version}"]`).waitFor({ timeout: 90_000 }); await drawn();
          native = await nativeFromView('new-current-view-after-version-switch', scene);
        } finally { await releaseResponse(); }
        const settled = await noMorePdfs(ready.before, 1, 'Version-switch connection replacement');
        assert(settled.portCloseCalls > 0); assert.equal(settled.forwardAttempts, 1);
        assert.notEqual(settled.forwardResult, 'not-attempted'); assert(!settled.holding);
        const files = await pdfFiles(ready.before, 1, 'connection-replaced', plan); assert.equal(files[0].sha256, firstBatchHash);
        await unchanged(formal, version); assert.equal(await preflight.count(), 0);
        await noMorePdfs(ready.before, 1, 'Replaced connection after independent parsing and native verification');
        return { plan, actualDownloads: 1, oldHostPdfRequests: 1, files, unchangedDesignAndVersion: true, newViewNativeExport: native,
          oldResponse: { attemptedExactlyOnce: true, actualPortCloseObserved: true, result: settled.forwardResult, delivery: 'unconfirmed after actual port.close; an already issued download is not revoked' } };
      });
    });
    await verify('M5 one legal page with five real photos fails the actual preflight with zero Host PDF requests or downloads', async () => {
      // The independent singleton fixture must not inherit another document's
      // saved/Undo assets: together the two legal PNGs exceed the 6 MiB budget.
      const restoreDocument = await context.enterSingletonDocument();
      const scene = await importFixture(true), formal = await snapshot(), version = await root.getAttribute('data-version');
      const result = await withProbe(scene, async () => {
        const ready = await openPreflight('singleton-capacity-rejection', true), alert = await preflight.getByRole('alert').textContent();
        assert.match(alert ?? '', /PDF 导出未完成/); assert.match(alert ?? '', /尚未下载文件/); assert.match(alert ?? '', /PDF 超过文件上限/);
        assert.equal(await confirm.count(), 0); await noMorePdfs(ready.before, 0, 'Singleton capacity rejection');
        await closeResult(); await unchanged(formal, version); const native = await nativeFromView('after-singleton-rejection', scene);
        await noMorePdfs(ready.before, 0, 'Singleton rejection after native verification');
        return { singletonFixture: sourceForScene(scene).fixture, actualDownloads: 0, actualHostPdfRequests: 0,
          outcome: { status: 'failed', completed: 0, total: 0 }, alert, unchangedDesignAndVersion: true, native };
      });
      // Preserve the failing document for the outer runner's screenshot/trace.
      // On success the probe is already cleaned before returning to the caller.
      await restoreDocument(); return { ...result, isolatedDocument: true };
    });
    await verify('M5 batch acceptance restores the incoming saved design', async () => {
      await editor.getByTestId('native-upload').setInputFiles(backup.path);
      await editor.locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(original.elements).length}"]`).waitFor({ timeout: 90_000 });
      await drawn(); await save(); assert.deepEqual(await snapshot(), original); return { restoredSavedSnapshot: true };
    });
    await report('passed');
  } catch (error) { await report('failed', error); throw error; }
  finally { page.off('download', observeDownload); await cleanupProbe(); }
}
