import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialPosterScene } from '../../packages/doctype-poster/src/index.js';
import { createPdfEditorTask, type PdfEditorTask } from '../../packages/view-poster/src/pdf-editor-task.js';
import { claimPdfExport } from '../../packages/view-poster/src/pdf-export-job.js';
import { preparePdfDownload, type PdfDownloadPlan } from '../../packages/view-poster/src/pdf-download-plan.js';
import { readPdfInputInternal } from '../../packages/view-poster/src/pdf-export-input.js';
import { normalizePdfSettings, pagePrintGeometry } from '../../packages/view-poster/src/print-settings.js';

vi.mock('../../packages/view-poster/src/pdf-download-plan.js', () => ({ preparePdfDownload: vi.fn() }));
const prepare = vi.mocked(preparePdfDownload), tasks: PdfEditorTask[] = [];
let lastPlan: PdfDownloadPlan, held = false;
beforeEach(() => {
  held = false;
  prepare.mockReset().mockImplementation(async input => {
    const snapshot = readPdfInputInternal(input);
    lastPlan = { sourceDigest: 'a',
      batches: [0, 1].map(index => ({ index, filename: `part-${index}.pdf`, contentType: 'application/pdf', pageIds: snapshot.pageIds, byteLength: 4, sha256: 'b' })),
      pages: snapshot.pageIds.map(pageId => ({ pageId, batchIndex: 0, spanStart: 10, spanByteLength: 10, spanSha256: 'a', layoutDigest: 'a',
        report: { pageId, geometry: pagePrintGeometry(snapshot.scene, pageId, snapshot.settings), issues: [], sourceDpi: [], replacements: [], rasterAreaFraction: 0, textMode: 'none' } })),
      release: vi.fn(() => input.release()),
      acquireBatch: vi.fn(async index => {
        expect(held).toBe(false); held = true;
        return { info: lastPlan.batches[index], bytes: new Uint8Array([index, 1, 2, 3]), release() { held = false; } };
      }),
    }; return lastPlan;
  });
});
afterEach(() => { for (const task of tasks.splice(0)) task.cancel(); });
function fixture() {
  const session = { scene: initialPosterScene(4), bytes: {}, pendingInput: false, dirty: false, baseVersionIdx: 4, whenReady: vi.fn(async () => {}) };
  const host = { download: vi.fn(async (_file: { bytes: ArrayBuffer; filename: string; contentType: string }) => {}) }, signal = new AbortController();
  const options = { session, host, title: 'Snapshot', currentPageId: 'page-1', scope: 'default', range: '', settings: normalizePdfSettings(), signal: signal.signal, ensureConnection: vi.fn() };
  const start = () => { const task = createPdfEditorTask(options); tasks.push(task); return task; };
  return { session, host, signal, options, start };
}
const phase = (task: PdfEditorTask, expected: PdfEditorTask['state']['phase']) => vi.waitFor(() => expect(task.state.phase).toBe(expected));

describe('M5 editor PDF transaction (real capture, mocked page plan and Host)', () => {
  it('prepares before confirmation, snapshots labels and settings, and does not change design state', async () => {
    const { session, options, host, start } = fixture(), original = JSON.stringify(session.scene), task = start();
    options.settings.rasterDpi = 600; options.title = 'Changed';
    await phase(task, 'ready');
    expect(task.state.sourceLabel).toBe('正式版本 v4'); expect(task.state.settings.rasterDpi).toBe(96);
    session.scene.pages['page-1'].name = 'Renamed'; expect(task.state.pageLabels['page-1']).toBe('1 · 海报');
    expect(host.download).not.toHaveBeenCalled(); expect(lastPlan.acquireBatch).not.toHaveBeenCalled();
    session.scene.pages['page-1'].name = '海报'; await task.download();
    expect(task.state.outcome).toEqual({ status: 'completed', completed: 2, total: 2 });
    expect(JSON.stringify(session.scene)).toBe(original); expect(session.dirty).toBe(false); expect(session.baseVersionIdx).toBe(4);
    expect(host.download).toHaveBeenCalledTimes(2); expect(held).toBe(false); claimPdfExport(session)();
  });
  it('claims before readiness and rechecks pending input after readiness', async () => {
    const { session, host, start } = fixture(), gate = Promise.withResolvers<void>(); session.whenReady.mockReturnValueOnce(gate.promise);
    const task = start(); expect(() => claimPdfExport(session)).toThrow('已有 PDF'); session.pendingInput = true; gate.resolve();
    await phase(task, 'finished'); expect(task.state.outcome).toMatchObject({ status: 'failed', completed: 0, message: '请先完成文字编辑，再导出' });
    expect(prepare).not.toHaveBeenCalled(); expect(host.download).not.toHaveBeenCalled(); claimPdfExport(session)();
  });
  it('waits for pending readiness to settle on cancellation before releasing the claim', async () => {
    const { session, host, start } = fixture(), gate = Promise.withResolvers<void>(); session.whenReady.mockReturnValueOnce(gate.promise);
    const task = start(); task.cancel(); expect(task.state.cancelling).toBe(true); expect(() => claimPdfExport(session)).toThrow('已有 PDF');
    gate.resolve(); await phase(task, 'finished'); expect(task.state.outcome?.status).toBe('cancelled');
    expect(prepare).not.toHaveBeenCalled(); expect(host.download).not.toHaveBeenCalled(); claimPdfExport(session)();
  });
  it('releases a ready plan and its claim when confirmation is cancelled', async () => {
    const { session, host, start } = fixture(), task = start(); await phase(task, 'ready'); task.cancel(); task.cancel();
    expect(task.state.phase).toBe('finished'); expect(task.state.outcome).toEqual({ status: 'cancelled', completed: 0, total: 2 });
    expect(lastPlan.release).toHaveBeenCalledTimes(1); expect(host.download).not.toHaveBeenCalled(); claimPdfExport(session)();
  });
  it.each(['cancel', 'disconnect'] as const)('retains the claim and exact bytes while Host is pending after %s', async mode => {
    const { session, host, signal, start } = fixture(), gate = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), task = start();
    let dispatched: ArrayBuffer | undefined;
    host.download.mockImplementationOnce(async file => { dispatched = file.bytes; entered.resolve(); await gate.promise; expect(new Uint8Array(file.bytes)).toEqual(new Uint8Array([0, 1, 2, 3])); });
    await phase(task, 'ready'); const pending = task.download(); await entered.promise;
    if (mode === 'cancel') task.cancel(); else signal.abort(new Error('连接失效'));
    expect(task.state.phase).toBe('downloading'); expect(held).toBe(true); expect(dispatched?.byteLength).toBe(4);
    expect(() => claimPdfExport(session)).toThrow('已有 PDF'); await task.download(); expect(host.download).toHaveBeenCalledTimes(1);
    gate.resolve(); await pending; expect(task.state.outcome).toMatchObject({ status: 'cancelled', completed: 1, total: 2 });
    expect(lastPlan.acquireBatch).toHaveBeenCalledTimes(1); expect(held).toBe(false); claimPdfExport(session)();
  });
  it('preserves uncertainty if the dispatched Host request rejects after cancellation', async () => {
    const { session, host, start } = fixture(), gate = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), task = start();
    host.download.mockImplementationOnce(async () => { entered.resolve(); await gate.promise; });
    await phase(task, 'ready'); const pending = task.download(); await entered.promise; task.cancel(); gate.reject(new Error('Host 超时')); await pending;
    expect(task.state.outcome).toMatchObject({ status: 'cancelled', completed: 0, total: 2, uncertainFilename: 'part-0.pdf' });
    expect(host.download).toHaveBeenCalledTimes(1); expect(held).toBe(false); claimPdfExport(session)();
  });
  it('checks the live connection after readiness and again before confirmed generation', async () => {
    const { session, options, host, start } = fixture(), task = start(); await phase(task, 'ready');
    options.ensureConnection.mockImplementation(() => { throw new Error('旧连接'); }); await task.download();
    expect(task.state.outcome).toMatchObject({ status: 'failed', completed: 0, message: '旧连接' });
    expect(host.download).not.toHaveBeenCalled(); expect(lastPlan.acquireBatch).not.toHaveBeenCalled(); claimPdfExport(session)();
  });
  it('releases after preflight failure without dispatching partial output', async () => {
    const { session, host, start } = fixture(); prepare.mockImplementationOnce(async input => { input.release(); throw new Error('后页缺字'); });
    const task = start(); await phase(task, 'finished'); expect(task.state.outcome).toMatchObject({ status: 'failed', completed: 0, message: '后页缺字' });
    expect(host.download).not.toHaveBeenCalled(); claimPdfExport(session)();
  });
});
