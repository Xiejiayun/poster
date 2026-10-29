import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import type { Download } from 'playwright';
import {
  applyOperations, elementBase, exportNativePoster, initialPosterScene, toDraftScene,
  type LocalAssetBytes, type PosterDraftSceneV4,
} from '@unidocs/doctype-poster';
import { inspectPdf, renderPdf } from '../pdf/runtime.ts';
import type { EditableComponentsE2eContext } from './editable-components-e2e.ts';

const PAGE = 'page-1', PHOTO = 'm5-rpc-low-dpi-photo';
const LOW_DPI_REASON = 'PDF 包含需要确认的预检提示，请在海报编辑器中查看并确认导出';
const BUSY_REASON = '此海报已有 PDF 导出任务，请等待完成或取消';
// The pinned Host maps non-PlatformError RPC failures to this generic notice.
const HOST_FAILURE_NOTICE = '操作没有成功，请稍后再试。';
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type PdfRpcResponse = { status: 'fulfilled'; byteLength: number; filename: string; contentType: string }
  | { status: 'rejected'; expectedReasonMatched: boolean } | { status: 'invalid' };
type PdfRpcProbe = {
  consumed: boolean; restored: boolean; originalParamsWereEmpty: boolean;
  response: PdfRpcResponse | null; cleanup(): void;
};
type ProbeWindow = Window & { __posterM5PdfRpcProbe?: PdfRpcProbe };

function fixture(name: string): PosterDraftSceneV4 {
  const scene = applyOperations(initialPosterScene(4), [{ type: 'resizePages', pageIds: [PAGE], width: 320, height: 240, fit: 'none' }]);
  scene.pages[PAGE].name = name; scene.pages[PAGE].background = '#fff2d6'; return scene;
}
function vectorFixture(): PosterDraftSceneV4 {
  const scene = fixture('M5 explicit RPC vector input');
  scene.elements['m5-rpc-red'] = { ...elementBase('RPC red vector rectangle', 100, 60, 20, 30), type: 'shape', kind: 'rect', blendMode: 'normal', fill: '#e04030', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
  scene.elements['m5-rpc-blue'] = { ...elementBase('RPC blue vector ellipse', 100, 80, 180, 30), type: 'shape', kind: 'ellipse', blendMode: 'normal', fill: '#2040d0', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
  scene.pages[PAGE].childIds = Object.keys(scene.elements); return scene;
}

/** Real Host RPC coverage using protocol request parameter driving. The Host's
 * actual “下载源码” button currently sends view.export({}); it does not offer a
 * PDF format chooser. Only the next outgoing view.export params are changed to
 * { format: 'pdf' }. Its peer, id/context, transfer arguments, 30-second timeout,
 * response handling, notice and browser download remain the real Host's.
 *
 * The response observer never stores an envelope, request identity, error body
 * or bytes: successful results retain only ArrayBuffer length/name/MIME, and
 * rejection results retain only whether the expected code/message matched.
 * The Host currently displays a generic failure notice; the specific low-DPI
 * warning is separately checked in the actual editor preflight.
 */
export async function runM5PdfRpcE2e(context: EditableComponentsE2eContext): Promise<void> {
  const { page, editor, save, snapshot, download, reload, check } = context;
  const directory = join(context.output, 'm5-pdf-rpc'); await mkdir(directory, { recursive: true });
  const root = editor.getByTestId('poster-editor');
  const preflight = editor.getByRole('dialog', { name: 'PDF 导出预检', exact: true });
  const confirm = preflight.getByRole('button', { name: '确认并下载全部 1 个 PDF', exact: true });
  assert.equal(await root.getAttribute('data-dirty'), 'false', 'M5 RPC acceptance must start from a saved Host document');
  const original = await snapshot(), backup = await download('poster', 'm5-rpc-baseline');
  assert.equal(original.schemaVersion, 4, 'M5 RPC acceptance requires the current v4 document');
  const observedDownloads: Download[] = [], evidence: Record<string, unknown>[] = [];
  const observeDownload = (item: Download) => { observedDownloads.push(item); };
  page.on('download', observeDownload);
  let activeCheck = 'setup', serial = 0;
  async function report(status: 'running' | 'passed' | 'failed', error?: unknown) {
    await writeFile(join(directory, 'evidence.json'), JSON.stringify({ status,
      mechanism: 'Protocol request parameter driving of the actual Host 下载源码 action; no existing Host PDF chooser is implied. The pinned Host shows a generic failure notice for rejected View RPCs; the exact RPC reason is checked before discarding its error body, and low-DPI details are separately verified in the editor preflight.',
      checks: evidence,
      ...(status === 'failed' ? { failedCheck: activeCheck, error: error instanceof Error ? error.message : String(error) } : {}),
    }, null, 2) + '\n');
  }
  async function verify(name: string, work: () => Promise<Record<string, unknown>>) {
    activeCheck = name;
    await check(name, async () => { evidence.push({ name, ...await work() }); await report('running'); });
  }
  async function drawn() {
    await editor.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 });
    assert.equal(await editor.locator('.canvas-error').count(), 0, 'RPC fixture must render in the actual editor');
  }
  async function importFixture(scene: PosterDraftSceneV4, bytes: LocalAssetBytes, name: string) {
    const path = join(directory, `${name}.poster`); await writeFile(path, await exportNativePoster(scene, bytes));
    await editor.getByTestId('native-upload').setInputFiles(path);
    await editor.getByTestId(`page-${PAGE}`).filter({ hasText: scene.pages[PAGE].name }).waitFor({ timeout: 90_000 });
    await drawn(); await save(); await reload(); await drawn();
    assert.deepEqual(toDraftScene(await snapshot()), scene, 'RPC input must be the actual saved and reopened Host scene');
    assert.equal(await root.getAttribute('data-dirty'), 'false');
  }
  async function cleanupProbe() {
    await page.evaluate(() => { (window as ProbeWindow).__posterM5PdfRpcProbe?.cleanup(); });
  }
  async function invokePdfRpc(expectedRejectionReason?: string): Promise<PdfRpcResponse> {
    await page.evaluate(expectedReason => {
      const owner = window as ProbeWindow;
      if (owner.__posterM5PdfRpcProbe) throw new Error('An M5 PDF RPC probe is already installed');
      const prototype = MessagePort.prototype, originalPostMessage = prototype.postMessage;
      let detach: (() => void) | undefined;
      const state: PdfRpcProbe = { consumed: false, restored: false, originalParamsWereEmpty: false, response: null,
        cleanup() { restore(); detach?.(); detach = undefined; delete owner.__posterM5PdfRpcProbe; },
      };
      const restore = () => { if (prototype.postMessage === wrapped) prototype.postMessage = originalPostMessage; state.restored = prototype.postMessage === originalPostMessage; };
      const wrapped: MessagePort['postMessage'] = function(this: MessagePort, message: unknown, ...extra: unknown[]) {
        const request = message as Record<string, unknown> | null;
        if (!request || typeof request !== 'object' || request.kind !== 'request' || request.method !== 'view.export')
          return Reflect.apply(originalPostMessage, this, [message, ...extra]);
        // Consume once and restore before dispatch, including on invalid input
        // or a native postMessage exception. Do not wrap any subsequent request.
        state.consumed = true; restore();
        const params = request.params;
        state.originalParamsWereEmpty = params !== null && typeof params === 'object' && !Array.isArray(params) && Reflect.ownKeys(params).length === 0;
        if (!state.originalParamsWereEmpty || typeof request.id !== 'string' || typeof request.contextId !== 'string')
          throw new Error('The actual Host export request differs from the empty-params protocol fixture');
        const requestId = request.id, contextId = request.contextId, port = this;
        const observe = (event: MessageEvent) => {
          const response = event.data as Record<string, unknown> | null;
          if (!response || typeof response !== 'object' || response.kind !== 'response' || response.id !== requestId || response.contextId !== contextId) return;
          detach?.(); detach = undefined;
          if ('error' in response) {
            const error = response.error as Record<string, unknown> | null;
            state.response = { status: 'rejected', expectedReasonMatched: expectedReason !== null
              && error !== null && typeof error === 'object' && error.code === 'view_rpc_error' && error.message === expectedReason };
            return;
          }
          const result = response.result as Record<string, unknown> | null;
          if (!result || typeof result !== 'object' || !(result.bytes instanceof ArrayBuffer) || typeof result.filename !== 'string' || typeof result.contentType !== 'string') {
            state.response = { status: 'invalid' }; return;
          }
          state.response = { status: 'fulfilled', byteLength: result.bytes.byteLength, filename: result.filename, contentType: result.contentType };
        };
        detach = () => port.removeEventListener('message', observe);
        port.addEventListener('message', observe);
        try { return Reflect.apply(originalPostMessage, this, [{ ...request, params: { format: 'pdf' } }, ...extra]); }
        catch (error) { detach?.(); detach = undefined; throw error; }
      };
      owner.__posterM5PdfRpcProbe = state;
      prototype.postMessage = wrapped;
    }, expectedRejectionReason ?? null);
    try {
      await page.getByRole('button', { name: '下载源码', exact: true }).click();
      // The SDK retains its own original 30s timeout. This observation deadline
      // is slightly longer and never resolves or substitutes an RPC response.
      await page.waitForFunction(() => (window as ProbeWindow).__posterM5PdfRpcProbe?.response != null, undefined, { timeout: 35_000 });
      const result = await page.evaluate(() => {
        const state = (window as ProbeWindow).__posterM5PdfRpcProbe;
        if (!state) throw new Error('The M5 PDF RPC probe disappeared');
        return { consumed: state.consumed, restored: state.restored, originalParamsWereEmpty: state.originalParamsWereEmpty, response: state.response };
      });
      assert(result.consumed && result.restored && result.originalParamsWereEmpty, 'Exactly one empty-params Host request must be driven and the method immediately restored');
      assert(result.response && result.response.status !== 'invalid', 'The real RPC response must contain either an error or the transferred export ArrayBuffer');
      if (expectedRejectionReason !== undefined) assert(result.response.status === 'rejected' && result.response.expectedReasonMatched,
        'The actual RPC rejection code/message must match the expected PDF reason');
      return result.response;
    } finally { await cleanupProbe(); }
  }
  async function noDownload(before: number, label: string) {
    await pause(350); assert.equal(observedDownloads.length, before, `${label}: no browser download may occur`);
  }
  async function hostNotice(name: string) {
    const notice = page.locator('.page-notice-text').filter({ hasText: HOST_FAILURE_NOTICE });
    await notice.waitFor({ timeout: 5000 });
    assert.equal(await notice.textContent(), HOST_FAILURE_NOTICE, 'The actual Host must present its generic RPC failure notice');
    await notice.screenshot({ path: join(directory, `${name}-host-notice.png`) });
    return HOST_FAILURE_NOTICE;
  }
  async function successfulDownload(response: PdfRpcResponse, before: number, name: string) {
    assert(response.status === 'fulfilled', 'The real Host PDF RPC must succeed');
    assert.equal(response.contentType, 'application/pdf'); assert(response.byteLength > 0);
    assert.match(response.filename, /\.pdf$/);
    const deadline = Date.now() + 5000;
    while (observedDownloads.length === before && Date.now() < deadline) await pause(50);
    assert.equal(observedDownloads.length, before + 1, 'The Host export action must produce exactly one actual download');
    const item = observedDownloads[before], path = join(directory, `${++serial}-${name}.pdf`);
    assert.equal(item.suggestedFilename(), response.filename);
    await item.saveAs(path); assert.equal(await item.failure(), null);
    const bytes = await readFile(path); assert.equal(bytes.length, response.byteLength, 'Downloaded bytes must equal the real transferred buffer length');
    await pause(350); assert.equal(observedDownloads.length, before + 1, 'The RPC must not also trigger a second View download');
    return { path, bytes, response };
  }
  async function verifyVectorPdf(path: string, reference: Uint8Array) {
    const inspection = await inspectPdf(path);
    assert.equal(inspection.pages.length, 1);
    assert.deepEqual(inspection.pages[0].boxesPt.MediaBox, [0, 0, 240, 180]);
    assert.equal(inspection.counts.imageResources, 0, 'Pure vectors must stay vector through the real Host RPC');
    assert.equal(inspection.counts.fontResources, 0); assert(inspection.counts.pathPaints >= 2);
    const rendered = await renderPdf(path, { dpi: 96 }); assert.equal(rendered.length, 1);
    const pixels = await page.evaluate(async input => {
      const decode = async (data: number[]) => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(data)], { type: 'image/png' }));
        try {
          const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
          const context = canvas.getContext('2d')!; context.drawImage(bitmap, 0, 0);
          return { width: canvas.width, height: canvas.height, rgba: context.getImageData(0, 0, canvas.width, canvas.height).data };
        } finally { bitmap.close(); }
      };
      const actual = await decode(input.actual), expected = await decode(input.expected);
      if (actual.width !== expected.width || actual.height !== expected.height) throw new Error('Independent PDF render and actual Host PNG dimensions differ');
      let difference = 0;
      for (let index = 0; index < actual.rgba.length; index += 4) for (let channel = 0; channel < 3; channel++) difference += Math.abs(actual.rgba[index + channel] - expected.rgba[index + channel]);
      return { width: actual.width, height: actual.height, meanRgbDelta: difference / (actual.width * actual.height * 3),
        samples: [[5, 5], [50, 60], [230, 70]].map(([x, y]) => [...actual.rgba.slice((y * actual.width + x) * 4, (y * actual.width + x) * 4 + 4)]),
      };
    }, { actual: Array.from(rendered[0].bytes), expected: Array.from(reference) });
    assert.deepEqual([pixels.width, pixels.height], [320, 240]);
    assert.deepEqual(pixels.samples, [[255, 242, 214, 255], [224, 64, 48, 255], [32, 64, 208, 255]]);
    assert(pixels.meanRgbDelta < 1, 'The complete independently rendered RPC PDF must match the actual Host PNG');
    return { counts: inspection.counts, rendering: pixels };
  }
  async function openPreflight(name: string) {
    const settings = editor.getByRole('dialog', { name: '导出设置', exact: true });
    await editor.getByLabel('导出格式', { exact: true }).selectOption('pdf');
    await editor.getByRole('button', { name: '导出设置', exact: true }).click(); await settings.waitFor();
    await settings.getByLabel('导出页面', { exact: true }).selectOption('all');
    await settings.getByLabel('PDF 输出预设', { exact: true }).selectOption('screen');
    await settings.getByRole('button', { name: '完成设置', exact: true }).click();
    const before = observedDownloads.length;
    await editor.getByTestId('export').click(); await preflight.waitFor();
    await confirm.or(preflight.getByRole('alert')).first().waitFor({ timeout: 90_000 });
    await preflight.screenshot({ path: join(directory, `${name}-preflight.png`) });
    assert.equal(await preflight.getByRole('alert').count(), 0, `The real PDF preflight did not become ready: ${await preflight.textContent()}`);
    assert(await confirm.isVisible()); await noDownload(before, 'Ready preflight with confirmation withheld');
    return { beforeDownloads: before, text: await preflight.textContent() ?? '' };
  }
  async function cancelPreflight(before: number) {
    await preflight.getByRole('button', { name: '取消导出', exact: true }).click();
    await preflight.getByRole('status').filter({ hasText: 'PDF 导出已取消' }).waitFor();
    assert.match(await preflight.textContent() ?? '', /已完成 0\/1 个文件/);
    await preflight.getByRole('button', { name: '关闭', exact: true }).click();
    await preflight.waitFor({ state: 'hidden' }); await noDownload(before, 'Cancellation of the UI PDF task');
  }

  await report('running');
  try {
    await verify('M5 real Host PDF RPC transfers a single vector PDF and downloads an independently verified file', async () => {
      await importFixture(vectorFixture(), {}, 'vector-source');
      const reference = await download('png', 'm5-rpc-vector-reference'); await writeFile(join(directory, 'vector-reference.png'), reference.bytes);
      const formal = await snapshot(), version = await root.getAttribute('data-version'), before = observedDownloads.length;
      const file = await successfulDownload(await invokePdfRpc(), before, 'vector-rpc');
      const verified = await verifyVectorPdf(file.path, reference.bytes);
      assert.equal(await preflight.count(), 0, 'A no-warning single-file RPC must not open the View confirmation UI');
      assert.deepEqual(await snapshot(), formal); assert.equal(await root.getAttribute('data-version'), version); assert.equal(await root.getAttribute('data-dirty'), 'false');
      return { response: file.response, file: basename(file.path), sha256: hash(file.bytes), actualDownloads: 1, ...verified };
    });

    await verify('M5 low source DPI rejects the real Host PDF RPC, shows the Host notice and downloads nothing', async () => {
      const png = Uint8Array.from(await page.evaluate(async () => {
        const canvas = document.createElement('canvas'); canvas.width = 16; canvas.height = 16; const context = canvas.getContext('2d')!;
        for (const [x, y, color] of [[0, 0, '#e04030'], [8, 0, '#20a060'], [0, 8, '#2040d0'], [8, 8, '#f0c020']] as const) { context.fillStyle = color; context.fillRect(x, y, 8, 8); }
        const blob = await new Promise<Blob>((done, fail) => canvas.toBlob(value => value ? done(value) : fail(new Error('Explicit synthetic RPC PNG encoding failed')), 'image/png'));
        return Array.from(new Uint8Array(await blob.arrayBuffer()));
      }));
      const scene = fixture('M5 explicit RPC 16px source at 12 DPI'); scene.pages[PAGE].background = '#ffffff';
      scene.assets.photo = { width: 16, height: 16, mediaType: 'image/png', byteLength: png.length };
      scene.elements[PHOTO] = { ...elementBase('Explicit synthetic low-DPI RPC source', 128, 128, 80, 60), type: 'image', blendMode: 'normal', assetId: 'photo', fit: 'contain', mask: 'rect', crop: { x: 0, y: 0, width: 1, height: 1 } };
      scene.pages[PAGE].childIds = [PHOTO]; await importFixture(scene, { photo: png }, 'low-dpi-source');
      const formal = await snapshot(), version = await root.getAttribute('data-version'), before = observedDownloads.length;
      const response = await invokePdfRpc(LOW_DPI_REASON); assert.equal(response.status, 'rejected');
      const notice = await hostNotice('low-dpi'); await noDownload(before, 'Rejected low-DPI RPC');
      const ready = await openPreflight('low-dpi-reason');
      assert.match(ready.text, /图片最低有效分辨率 12\.0 DPI/);
      const warning = `${PHOTO}：原图有效分辨率约 12 DPI，低于目标 96 DPI`; assert(ready.text.includes(warning));
      await cancelPreflight(before);
      assert.deepEqual(await snapshot(), formal); assert.equal(await root.getAttribute('data-version'), version); assert.equal(await root.getAttribute('data-dirty'), 'false');
      return { response, expectedRpcRejectionReason: LOW_DPI_REASON, actualHostNotice: notice, actualUiPreflightWarning: warning, sourcePixels: [16, 16], placedLogicalPixels: [128, 128], sourceSha256: hash(png), actualDownloads: 0 };
    });

    await verify('M5 ready UI PDF task rejects concurrent Host RPC; real cancellation releases the task for a successful RPC', async () => {
      await importFixture(vectorFixture(), {}, 'concurrent-vector-source');
      const reference = await download('png', 'm5-rpc-after-cancel-reference');
      await writeFile(join(directory, 'after-cancel-reference.png'), reference.bytes);
      const formal = await snapshot(), version = await root.getAttribute('data-version');
      const ready = await openPreflight('concurrent-ui');
      const response = await invokePdfRpc(BUSY_REASON); assert.equal(response.status, 'rejected');
      const notice = await hostNotice('concurrent-ui'); await noDownload(ready.beforeDownloads, 'Concurrent RPC while UI preflight is ready');
      assert(await confirm.isVisible()); assert.deepEqual(await preflight.textContent(), ready.text, 'Rejected RPC must leave the existing ready UI task intact');
      await cancelPreflight(ready.beforeDownloads);
      const file = await successfulDownload(await invokePdfRpc(), ready.beforeDownloads, 'after-ui-cancel-rpc');
      const verified = await verifyVectorPdf(file.path, reference.bytes);
      assert.deepEqual(await snapshot(), formal); assert.equal(await root.getAttribute('data-version'), version); assert.equal(await root.getAttribute('data-dirty'), 'false');
      return { busyResponse: response, expectedRpcRejectionReason: BUSY_REASON, actualHostNotice: notice, downloadsWhileReadyOrCancelling: 0, responseAfterCancellation: file.response,
        file: basename(file.path), sha256: hash(file.bytes), actualDownloadsAfterCancellation: 1, ...verified };
    });

    await verify('M5 RPC acceptance restores the incoming saved design and removes its protocol observer', async () => {
      await editor.getByTestId('native-upload').setInputFiles(backup.path);
      await editor.locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(original.elements).length}"]`).waitFor();
      await drawn(); await save(); assert.deepEqual(await snapshot(), original);
      assert(await page.evaluate(() => !(window as ProbeWindow).__posterM5PdfRpcProbe));
      return { restoredSavedSnapshot: true, protocolObserverRemoved: true };
    });
    await report('passed');
  } catch (error) { await report('failed', error); throw error; }
  finally { page.off('download', observeDownload); await cleanupProbe(); }
}
