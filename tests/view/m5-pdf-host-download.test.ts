import { describe, expect, it, vi } from 'vitest';
import { downloadPdfBatches } from '../../packages/view-poster/src/pdf-host-download.js';
import type { PdfDownloadPlan } from '../../packages/view-poster/src/pdf-download-plan.js';

function fixture(count = 3) {
  const held: boolean[] = [], buffers: Uint8Array<ArrayBuffer>[] = [], release = vi.fn();
  const batches = Array.from({ length: count }, (_, index) => ({ index, filename: `part-${index}.pdf`, contentType: 'application/pdf' as const, pageIds: [`page-${index}`], byteLength: 4, sha256: 'a' }));
  const plan: PdfDownloadPlan = { sourceDigest: 'a', pages: [], batches, release,
    acquireBatch: vi.fn(async index => {
      if (held.some(Boolean)) throw new Error('Concurrent lease');
      held[index] = true; const bytes = new Uint8Array([index, 1, 2, 3]); buffers[index] = bytes;
      return { bytes, info: batches[index], release: vi.fn(() => { held[index] = false; }) };
    }),
  };
  const abort = new AbortController(), options = { signal: abort.signal, ensureConnection: vi.fn(), download: vi.fn(async (_file: { bytes: ArrayBuffer; filename: string; contentType: string }) => {}) };
  return { plan, held, buffers, abort, options };
}
function deferred() { let resolve!: () => void, reject!: (reason: Error) => void; const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; }

describe('M5 serial Host PDF downloads', () => {
  it('passes exact buffers without app copies and releases before acquiring the next batch', async () => {
    const { plan, held, buffers, options } = fixture();
    options.download.mockImplementation(async file => { const index = Number(file.filename.match(/\d+/)![0]); expect(held[index]).toBe(true); expect(file.bytes).toBe(buffers[index].buffer); });
    expect(await downloadPdfBatches(plan, options)).toEqual({ status: 'completed', completed: 3, total: 3 });
    expect(options.download).toHaveBeenCalledTimes(3); expect(held).toEqual([false, false, false]); expect(plan.release).not.toHaveBeenCalled();
  });
  it('cancels before generation without a Host call', async () => {
    const { plan, abort, options } = fixture(); abort.abort(new Error('用户取消'));
    expect(await downloadPdfBatches(plan, options)).toMatchObject({ status: 'cancelled', completed: 0, total: 3, message: '用户取消' });
    expect(plan.acquireBatch).not.toHaveBeenCalled(); expect(options.download).not.toHaveBeenCalled();
  });
  it('checks connection again after awaited generation and releases a stale file', async () => {
    const { plan, held, options } = fixture(), acquire = plan.acquireBatch, gate = deferred(), started = deferred(); let connected = true;
    plan.acquireBatch = vi.fn(async index => { const lease = await acquire(index); started.resolve(); await gate.promise; return lease; });
    options.ensureConnection.mockImplementation(() => { if (!connected) throw new Error('连接已改变'); });
    const pending = downloadPdfBatches(plan, options); await started.promise; connected = false; gate.resolve();
    expect(await pending).toMatchObject({ status: 'failed', completed: 0, message: '连接已改变' });
    expect(options.download).not.toHaveBeenCalled(); expect(held).toEqual([false]);
  });
  it('cancels after generation but before dispatch, including cancellation from a progress callback', async () => {
    const { plan, held, abort, options } = fixture();
    const result = await downloadPdfBatches(plan, { ...options, onProgress(event) { if (event.phase === 'downloading') abort.abort(); } });
    expect(result).toMatchObject({ status: 'cancelled', completed: 0 }); expect(options.download).not.toHaveBeenCalled(); expect(held).toEqual([false]);
  });
  it('retains the in-flight lease on cancel, waits for Host success, and reports the completed request', async () => {
    const { plan, held, abort, options } = fixture(), gate = deferred(), started = deferred();
    options.download.mockImplementation(async () => { started.resolve(); await gate.promise; });
    const pending = downloadPdfBatches(plan, options); await started.promise; abort.abort(new Error('用户取消'));
    expect(held).toEqual([true]); expect(plan.acquireBatch).toHaveBeenCalledTimes(1); gate.resolve();
    expect(await pending).toEqual({ status: 'cancelled', completed: 1, total: 3, message: '用户取消' });
    expect(held).toEqual([false]); expect(options.download).toHaveBeenCalledTimes(1);
  });
  it('reports a potentially downloaded file if the in-flight Host request rejects after cancellation', async () => {
    const { plan, held, abort, options } = fixture(), gate = deferred(), started = deferred();
    options.download.mockImplementation(async () => { started.resolve(); await gate.promise; });
    const pending = downloadPdfBatches(plan, options); await started.promise; abort.abort(); gate.reject(new Error('Host 超时'));
    expect(await pending).toEqual({ status: 'cancelled', completed: 0, total: 3, uncertainFilename: 'part-0.pdf', message: 'Host 超时' });
    expect(held).toEqual([false]); expect(options.download).toHaveBeenCalledTimes(1);
  });
  it('keeps the exact successful count on later Host failure and never automatically retries', async () => {
    const { plan, held, options } = fixture(); options.download.mockResolvedValueOnce().mockRejectedValueOnce(new Error('RPC 超时'));
    expect(await downloadPdfBatches(plan, options)).toEqual({ status: 'failed', completed: 1, total: 3, uncertainFilename: 'part-1.pdf', message: 'RPC 超时' });
    expect(options.download).toHaveBeenCalledTimes(2); expect(plan.acquireBatch).toHaveBeenCalledTimes(2); expect(held).toEqual([false, false]);
  });
  it('does not describe generation failure as a potentially downloaded file', async () => {
    const { plan, options } = fixture(); plan.acquireBatch = vi.fn().mockRejectedValue(new Error('摘要不符'));
    expect(await downloadPdfBatches(plan, options)).toEqual({ status: 'failed', completed: 0, total: 3, message: '摘要不符' }); expect(options.download).not.toHaveBeenCalled();
  });
  it('reports actual completed files if a connection changes during the final request', async () => {
    const { plan, held, options } = fixture(1); let connected = true;
    options.ensureConnection.mockImplementation(() => { if (!connected) throw new Error('连接已改变'); });
    options.download.mockImplementation(async () => { connected = false; });
    expect(await downloadPdfBatches(plan, options)).toEqual({ status: 'failed', completed: 1, total: 1, message: '连接已改变' }); expect(held).toEqual([false]);
  });
  it('keeps the successful count if a completed-progress callback fails', async () => {
    const { plan, held, options } = fixture();
    expect(await downloadPdfBatches(plan, { ...options, onProgress(event) { if (event.phase === 'completed') throw new Error('进度显示失败'); } })).toEqual({ status: 'failed', completed: 1, total: 3, message: '进度显示失败' });
    expect(held).toEqual([false]); expect(options.download).toHaveBeenCalledTimes(1);
  });
});
