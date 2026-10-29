import { beforeEach, describe, expect, it, vi } from 'vitest';
import { elementBase, initialPosterScene } from '../../packages/doctype-poster/src/index.js';
import { createPdfExportJob, claimPdfExport, assertSinglePdfDownload, PdfBatchesRequiredError, PdfConfirmationRequiredError } from '../../packages/view-poster/src/pdf-export-job.js';
import { preparePdfDownload, type PdfDownloadPlan, type PdfPageProof } from '../../packages/view-poster/src/pdf-download-plan.js';
import { readPdfInputInternal } from '../../packages/view-poster/src/pdf-export-input.js';
import { normalizePdfSettings, pagePrintGeometry, type PdfIssue } from '../../packages/view-poster/src/print-settings.js';

vi.mock('../../packages/view-poster/src/pdf-download-plan.js', () => ({ preparePdfDownload: vi.fn() }));
const prepare = vi.mocked(preparePdfDownload);
function request() {
  const scene = initialPosterScene(4);
  scene.assets.photo = { mediaType: 'image/png', byteLength: 4, width: 1, height: 1 };
  scene.elements.photo = { ...elementBase('Photo', 100, 100), blendMode: 'normal', type: 'image', assetId: 'photo', fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 } };
  scene.pages['page-1'].childIds.push('photo');
  return { scene, bytes: { photo: new Uint8Array([1, 2, 3, 4]) }, title: 'Captured', pageIds: scene.pageOrder, settings: normalizePdfSettings() };
}
function planFixture(release: () => void = vi.fn(), count = 1, issues: PdfIssue[] = []): PdfDownloadPlan {
  const scene = initialPosterScene(4), geometry = pagePrintGeometry(scene, 'page-1', normalizePdfSettings());
  const proof: PdfPageProof = { pageId: 'page-1', batchIndex: 0, spanStart: 10, spanByteLength: 10, spanSha256: 'a', layoutDigest: 'a', report: { pageId: 'page-1', geometry, issues, sourceDpi: [], replacements: [], rasterAreaFraction: 0, textMode: 'none' } };
  return { release, sourceDigest: 'a', pages: [proof], batches: Array.from({ length: count }, (_, index) => ({ index, filename: `part${index}.pdf`, contentType: 'application/pdf', pageIds: ['page-1'], byteLength: 100, sha256: 'b' })), acquireBatch: vi.fn() };
}
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => { prepare.mockReset(); });

describe('M5 lazy PDF job ownership', () => {
  it('shares an idempotent exclusive claim per session without blocking other sessions', () => {
    const owner = {}, other = {}, release = claimPdfExport(owner), releaseOther = claimPdfExport(other);
    expect(() => claimPdfExport(owner)).toThrow('已有 PDF'); release(); release();
    const second = claimPdfExport(owner); release(); expect(() => claimPdfExport(owner)).toThrow('已有 PDF');
    second(); releaseOther(); claimPdfExport(owner)();
  });
  it('captures scene, all byte contents and export settings before its first import await', async () => {
    const source = request();
    prepare.mockImplementation(async (input, control) => {
      const snapshot = readPdfInputInternal(input);
      expect(snapshot.budget).toBe(control.budget); expect(snapshot.title).toBe('Captured'); expect(snapshot.settings.rasterDpi).toBe(96);
      expect(snapshot.scene.pages['page-1'].name).toBe('海报'); expect([...snapshot.bytes.photo]).toEqual([1, 2, 3, 4]);
      return planFixture(vi.fn(() => input.release()));
    });
    const job = createPdfExportJob(source);
    source.title = 'Changed'; source.settings.rasterDpi = 600; source.scene.pages['page-1'].name = 'Changed'; source.bytes.photo.fill(9);
    expect(prepare).not.toHaveBeenCalled(); const plan = await job.ready;
    expect(job.budget.usedBytes).toBe(4); job.release(); job.release(); expect(plan.release).toHaveBeenCalledTimes(1); expect(job.budget.usedBytes).toBe(0);
  });
  it('cancels before the lazy module resolves without transferring or leaking source ownership', async () => {
    const job = createPdfExportJob(request()), pending = expect(job.ready).rejects.toMatchObject({ name: 'AbortError' });
    job.release(); await pending; expect(prepare).not.toHaveBeenCalled(); expect(job.budget.usedBytes).toBe(0);
  });
  it('accepts a pre-aborted external signal and preserves its reason', async () => {
    const abort = new AbortController(); abort.abort(new Error('连接已经失效'));
    const job = createPdfExportJob(request(), { signal: abort.signal }); await expect(job.ready).rejects.toThrow('连接已经失效');
    expect(prepare).not.toHaveBeenCalled(); expect(job.budget.usedBytes).toBe(0);
  });
  it('invalidates and releases a late plan instead of publishing it after cancellation', async () => {
    const started = deferred(), gate = deferred(), release = vi.fn();
    prepare.mockImplementation(async (input, control) => {
      started.resolve(); await gate.promise; expect(control.signal.aborted).toBe(true);
      return planFixture(() => { release(); input.release(); });
    });
    const job = createPdfExportJob(request()), pending = expect(job.ready).rejects.toMatchObject({ name: 'AbortError' });
    await started.promise; job.release(); expect(job.budget.usedBytes).toBe(4); gate.resolve(); await pending;
    expect(release).toHaveBeenCalledTimes(1); expect(job.budget.usedBytes).toBe(0);
  });
  it('propagates actual planner failure and keeps the original resources intact', async () => {
    const source = request(); prepare.mockImplementation(async input => { input.release(); throw new Error('字形缺失'); });
    const job = createPdfExportJob(source); await expect(job.ready).rejects.toThrow('字形缺失'); job.release();
    expect([...source.bytes.photo]).toEqual([1, 2, 3, 4]); expect(job.budget.usedBytes).toBe(0);
  });
  it('uses an event-task yield so a queued external cancellation interrupts work', async () => {
    const abort = new AbortController();
    prepare.mockImplementation(async (input, control) => {
      try { setTimeout(() => abort.abort(new Error('用户取消')), 0); await control.yieldToEvents(); throw new Error('unexpected continuation'); }
      finally { input.release(); }
    });
    const job = createPdfExportJob(request(), { signal: abort.signal }); await expect(job.ready).rejects.toThrow('用户取消'); expect(job.budget.usedBytes).toBe(0);
  });
});

describe('single-file PDF compatibility policy', () => {
  it('preserves ordinary local raster/placeholder compatibility without pretending it is vector content', () => {
    const issues: PdfIssue[] = ['raster-region', 'placeholder'].map(code => ({ code: code as PdfIssue['code'], severity: 'warning', pageId: 'page-1', elementIds: ['item'], message: 'explicit diagnostic' }));
    expect(() => assertSinglePdfDownload(planFixture(vi.fn(), 1, issues))).not.toThrow();
  });
  it('rejects multiple output files with a UI action instead of returning only the first', () => {
    expect(() => assertSinglePdfDownload(planFixture(vi.fn(), 2))).toThrow(PdfBatchesRequiredError);
  });
  it.each(['full-page-raster-region', 'low-source-dpi', 'edge-bleed-unverified'] as const)('requires UI confirmation for %s', code => {
    expect(() => assertSinglePdfDownload(planFixture(vi.fn(), 1, [{ code, severity: 'warning', pageId: 'page-1', elementIds: [], message: code }]))).toThrow(PdfConfirmationRequiredError);
  });
});
