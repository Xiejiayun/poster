import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyOperations, elementBase, initialPosterScene, type LocalAssetBytes, type PosterDraftScene } from '../../packages/doctype-poster/src/index.js';
import { createPdfWorkBudget, PDF_WORK_BYTES, PdfCapacityError, type PdfWorkBudget } from '../../packages/view-poster/src/pdf-budget.js';
import { capturePdfInput, readPdfInputInternal, type OwnedPdfInput } from '../../packages/view-poster/src/pdf-export-input.js';
import { preparePdfDownload, PdfPreflightError, type PdfBatchLease, type PdfDownloadPlan } from '../../packages/view-poster/src/pdf-download-plan.js';
import { preparePdfPage, type PdfControl, type PreparedPdfPage } from '../../packages/view-poster/src/pdf-render.js';
import { normalizePdfSettings, pagePrintGeometry, type PdfPagePreflight } from '../../packages/view-poster/src/print-settings.js';
import { validateFontSources } from '../../packages/view-poster/src/v4-text-resources.js';

// Rendering/font admission have separate browser/native integration coverage.
// Here an injected bounded page uses the real PDF writer, Deflate, byte budgets,
// exact tail serializer and SHA-256 to exercise plan ownership and failure paths.
const config = vi.hoisted(() => ({ fileLimit: 16 * 1024 * 1024 }));
vi.mock('../../packages/view-poster/src/pdf-render.js', () => ({ preparePdfPage: vi.fn() }));
vi.mock('../../packages/view-poster/src/v4-text-resources.js', () => ({ validateFontSources: vi.fn() }));
vi.mock('../../packages/view-poster/src/pdf-writer.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../packages/view-poster/src/pdf-writer.js')>();
  return { ...actual, DEFAULT_PDF_WRITER_LIMITS: { ...actual.DEFAULT_PDF_WRITER_LIMITS, get maxFileBytes() { return config.fileLimit; } } };
});
const render = vi.mocked(preparePdfPage), admission = vi.mocked(validateFontSources);
const plans: PdfDownloadPlan[] = [], leases: PdfBatchLease[] = [], budgets: PdfWorkBudget[] = [];
const releases: ReturnType<typeof vi.fn>[] = [];
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function makeScene(count = 2): PosterDraftScene {
  return applyOperations(initialPosterScene(4), Array.from({ length: count - 1 }, (_, index) => ({ type: 'addPage' as const, pageId: `page-${index + 2}` })));
}
function withPhoto(scene: PosterDraftScene) {
  scene.assets.photo = { mediaType: 'image/png', byteLength: 4, width: 1, height: 1 };
  scene.elements.photo = { ...elementBase('Photo', 100, 100), ...(scene.schemaVersion === 4 ? { blendMode: 'normal' as const } : {}), type: 'image', assetId: 'photo', fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 } };
  scene.pages[scene.pageOrder[0]].childIds.push('photo');
}
function context(scene = makeScene(), bytes: LocalAssetBytes = {}) {
  const budget = createPdfWorkBudget(), abort = new AbortController(); budgets.push(budget);
  const input = capturePdfInput({ scene, bytes, pageIds: scene.pageOrder, title: '设计/<PDF>', settings: normalizePdfSettings() }, budget);
  const control: PdfControl = { budget, signal: abort.signal, yieldToEvents: () => new Promise(resolve => setTimeout(resolve, 0)) };
  return { input, control, abort, budget };
}
async function prepare(ctx: ReturnType<typeof context>) { const plan = await preparePdfDownload(ctx.input, ctx.control); plans.push(plan); return plan; }
async function acquire(plan: PdfDownloadPlan, index = 0) { const lease = await plan.acquireBatch(index); leases.push(lease); return lease; }
async function pageFixture(input: OwnedPdfInput, pageId: string): Promise<PreparedPdfPage> {
  const snapshot = readPdfInputInternal(input), geometry = pagePrintGeometry(snapshot.scene, pageId, snapshot.settings);
  const report: PdfPagePreflight = { pageId, geometry, issues: [], sourceDpi: [], replacements: [], rasterAreaFraction: 0, textMode: 'none' };
  const release = vi.fn(); releases.push(release);
  return { report, layoutDigest: 'a'.repeat(64), release,
    async appendTo(writer) {
      const page = writer.beginPage(geometry);
      await page.path([{ type: 'M', values: [0, 0] }, { type: 'L', values: [50, 0] }, { type: 'L', values: [50, 40] }, { type: 'Z', values: [] }], {
        fill: { kind: 'solid', rgb: [(snapshot.bytes.photo?.[0] ?? 125) / 255, .25, .75], alpha: .8 }, fillRule: 'nonzero', order: 'fill-stroke',
      });
      page.end();
    },
  };
}
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => { config.fileLimit = 16 * 1024 * 1024; render.mockReset().mockImplementation(pageFixture); admission.mockReset().mockResolvedValue(); });
afterEach(() => {
  leases.splice(0).forEach(lease => lease.release()); plans.splice(0).forEach(plan => plan.release());
  for (const budget of budgets.splice(0)) expect(budget.usedBytes).toBe(0);
  releases.splice(0); vi.restoreAllMocks();
});

describe('M5 actual two-pass PDF planning', () => {
  it('preflights all pages and verifies actual page spans and complete PDFs on rebuild', async () => {
    const ctx = context(), plan = await prepare(ctx);
    expect(render).toHaveBeenCalledTimes(2); expect(plan.batches).toHaveLength(1); expect(plan.sourceDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.isFrozen(plan.batches[0].pageIds)).toBe(true); expect(Object.isFrozen(plan.pages[0].report.geometry)).toBe(true);
    const file = await acquire(plan), content = new TextDecoder().decode(file.bytes);
    expect(render).toHaveBeenCalledTimes(4); expect(file.info.filename).toBe('设计__PDF_.pdf');
    expect(content.startsWith('%PDF-1.4')).toBe(true); expect(content).toContain('/Count 2'); expect(content.endsWith('%%EOF\n')).toBe(true);
    expect(digest(file.bytes)).toBe(plan.batches[0].sha256); expect(file.bytes.length).toBe(plan.batches[0].byteLength);
    expect(file.bytes.byteOffset).toBe(0); expect(file.bytes.buffer.byteLength).toBe(file.bytes.length);
    for (const proof of plan.pages) expect(digest(file.bytes.subarray(proof.spanStart, proof.spanStart + proof.spanByteLength))).toBe(proof.spanSha256);
    expect(releases.every(release => release.mock.calls.length === 1)).toBe(true);
    file.release(); plan.release(); expect(ctx.budget.usedBytes).toBe(0);
  });
  it('splits only at page boundaries, regenerates the boundary page and retains no first-pass payload', async () => {
    const single = await prepare(context(makeScene(1))); config.fileLimit = single.batches[0].byteLength + 16; single.release();
    render.mockClear(); const ctx = context(makeScene(3)), plan = await prepare(ctx);
    expect(plan.batches.map(batch => batch.pageIds)).toEqual([['page-1'], ['page-2'], ['page-3']]);
    expect(render.mock.calls.map(call => call[1])).toEqual(['page-1', 'page-2', 'page-2', 'page-3', 'page-3']);
    expect(ctx.budget.usedBytes).toBe(0);
    for (const info of plan.batches) {
      const file = await acquire(plan, info.index); expect(file.info.filename).toBe(`设计__PDF_-${info.index + 1}-of-3.pdf`);
      expect(file.bytes.length).toBeLessThanOrEqual(config.fileLimit); expect(digest(file.bytes)).toBe(info.sha256); file.release();
    }
    plan.release(); expect(ctx.budget.usedBytes).toBe(0);
  });
  it('splits when retained writer chunks prevent a later scratch reservation, then rebuilds the exact files', async () => {
    let emptyWriterBytes = 0, capacityFailures = 0;
    const secondPageUsage: number[] = [];
    render.mockImplementation(async (input, pageId) => {
      const fixture = await pageFixture(input, pageId);
      return { ...fixture, async appendTo(writer, control) {
        if (pageId === 'page-1') emptyWriterBytes = control.budget.usedBytes;
        else {
          secondPageUsage.push(control.budget.usedBytes);
          // Reserve before allocating a hypothetical maximum scratch surface.
          // The real writer's retained chunks are the only changing quantity.
          try { control.budget.reserve('canvas-backing', PDF_WORK_BYTES - emptyWriterBytes).release(); }
          catch (error) { expect(error).toBeInstanceOf(PdfCapacityError); expect((error as PdfCapacityError).kind).toBe('batch-working-bytes'); capacityFailures++; throw error; }
        }
        const page = writer.beginPage(fixture.report.geometry), rgbReservation = control.budget.reserve('rgb', 256 * 256 * 3);
        try {
          const rgb = new Uint8Array(256 * 256 * 3); let random = pageId === 'page-1' ? 123456789 : 987654321;
          for (let i = 0; i < rgb.length; i++) { random ^= random << 13; random ^= random >>> 17; random ^= random << 5; rgb[i] = random & 255; }
          const image = page.addRgbImage({ width: 256, height: 256, rgb });
          page.image(image, [256, 0, 0, 256, 0, 0]); page.end();
        } finally { rgbReservation.release(); }
      } };
    });
    const ctx = context(), plan = await prepare(ctx);
    expect(config.fileLimit).toBe(16 * 1024 * 1024); expect(capacityFailures).toBe(1);
    expect(plan.batches.map(batch => batch.pageIds)).toEqual([['page-1'], ['page-2']]);
    expect(plan.batches.every(batch => batch.byteLength < 300_000)).toBe(true);
    expect(render.mock.calls.map(call => call[1])).toEqual(['page-1', 'page-2', 'page-2']);
    expect(secondPageUsage[0]).toBeGreaterThan(secondPageUsage[1]); expect(secondPageUsage[1]).toBe(emptyWriterBytes);
    expect(ctx.budget.peakBytes).toBe(PDF_WORK_BYTES); expect(ctx.budget.usedBytes).toBe(0);
    for (const info of plan.batches) {
      const file = await acquire(plan, info.index); expect(digest(file.bytes)).toBe(info.sha256); expect(file.bytes.length).toBe(info.byteLength); file.release();
    }
    expect(capacityFailures).toBe(1); plan.release(); expect(ctx.budget.usedBytes).toBe(0);
  });
  it('counts Pages/xref/trailer bytes and atomically rejects one page that cannot fit', async () => {
    const baseline = await prepare(context(makeScene(1)));
    config.fileLimit = baseline.batches[0].byteLength - 1; baseline.release(); render.mockClear();
    const ctx = context(makeScene(1)); await expect(prepare(ctx)).rejects.toBeInstanceOf(PdfCapacityError);
    expect(render).toHaveBeenCalledTimes(1); expect(ctx.budget.usedBytes).toBe(0); expect(() => readPdfInputInternal(ctx.input)).toThrow(/释放/);
  });
  it('rejects a later page error without returning a partial plan or retrying intrinsic limits', async () => {
    render.mockImplementation(async (input, pageId) => {
      const page = await pageFixture(input, pageId);
      if (pageId === 'page-2') page.appendTo = async () => { throw new RangeError('单页路径超限'); };
      return page;
    });
    const ctx = context(); await expect(prepare(ctx)).rejects.toThrow('单页路径超限');
    expect(render).toHaveBeenCalledTimes(2); expect(releases.every(release => release.mock.calls.length === 1)).toBe(true); expect(ctx.budget.usedBytes).toBe(0);
  });
  it('blocks preflight errors and preserves their page/element location', async () => {
    render.mockImplementation(async (input, pageId) => {
      const page = await pageFixture(input, pageId);
      page.report.issues = [{ severity: 'error', code: 'missing-glyph', pageId, elementIds: ['title'], message: '缺少字形' }]; return page;
    });
    const ctx = context(); await expect(prepare(ctx)).rejects.toMatchObject({ name: 'PdfPreflightError', report: { pageId: 'page-1', issues: [{ elementIds: ['title'] }] } });
    expect(ctx.budget.usedBytes).toBe(0); expect(releases[0]).toHaveBeenCalledTimes(1); expect(PdfPreflightError.prototype).toBeInstanceOf(Error);
  });
  it('uses the captured scene/settings and same-length bytes after live edits', async () => {
    const scene = makeScene(1); withPhoto(scene); const bytes = { photo: new Uint8Array([5, 6, 7, 8]) };
    const ctx = context(scene, bytes), plan = await prepare(ctx), expectedDigest = plan.sourceDigest;
    scene.pages['page-1'].background = '#123456'; bytes.photo.fill(9);
    const file = await acquire(plan); expect(digest(file.bytes)).toBe(file.info.sha256); file.release();
    const changed = await prepare(context(scene, bytes)); expect(changed.sourceDigest).not.toBe(expectedDigest);
    plan.release(); changed.release(); expect(ctx.budget.usedBytes).toBe(0); expect([...bytes.photo]).toEqual([9, 9, 9, 9]);
  });
  it('binds source digest to resource contents even when lengths and declaration metadata are unchanged', async () => {
    const scene = makeScene(1); withPhoto(scene);
    const first = await prepare(context(scene, { photo: new Uint8Array([1, 2, 3, 4]) }));
    const second = await prepare(context(scene, { photo: new Uint8Array([1, 2, 3, 5]) }));
    expect(first.sourceDigest).not.toBe(second.sourceDigest); expect(first.batches[0].sha256).toBe(second.batches[0].sha256);
  });
  it('validates every declared font even on selected pages with no text', async () => {
    const scene = initialPosterScene(4); scene.fontSources.unused = { byteLength: 4, digest: '0'.repeat(64), mediaType: 'font/ttf', embedding: { fsType: 0, policyVersion: 'poster-font-embedding/1' } };
    admission.mockImplementation(async (owned, bytes) => { expect(owned.schemaVersion).toBe(4); expect([...bytes.unused]).toEqual([1, 2, 3, 4]); throw new Error('字体实际许可拒绝'); });
    const ctx = context(scene, { unused: new Uint8Array([1, 2, 3, 4]) }); await expect(prepare(ctx)).rejects.toThrow('字体实际许可拒绝');
    expect(render).not.toHaveBeenCalled(); expect(admission).toHaveBeenCalledTimes(1); expect(ctx.budget.usedBytes).toBe(0);
  });
  it('rejects a different budget and releases the transferred input', async () => {
    const scene = makeScene(1); withPhoto(scene); const ctx = context(scene, { photo: new Uint8Array(4) });
    await expect(preparePdfDownload(ctx.input, { ...ctx.control, budget: createPdfWorkBudget() })).rejects.toThrow('共用同一预算'); expect(ctx.budget.usedBytes).toBe(0);
  });
  it('keeps a generating batch exclusive and permits retry after a per-acquisition cancellation', async () => {
    const ctx = context(), plan = await prepare(ctx), started = deferred(), gate = deferred(), abort = new AbortController();
    render.mockImplementationOnce(async (input, pageId) => { started.resolve(); await gate.promise; return pageFixture(input, pageId); });
    const pending = plan.acquireBatch(0, abort.signal), rejection = expect(pending).rejects.toThrow('停止此批');
    await started.promise; await expect(plan.acquireBatch(0)).rejects.toThrow('等待 Host');
    abort.abort(new Error('停止此批')); gate.resolve(); await rejection;
    const retry = await acquire(plan); retry.release(); plan.release(); expect(ctx.budget.usedBytes).toBe(0);
  });
  it('retains a leased file through cancellation until its Host consumer releases it', async () => {
    const scene = makeScene(1); withPhoto(scene); const ctx = context(scene, { photo: new Uint8Array([1, 2, 3, 4]) });
    const plan = await prepare(ctx), file = await acquire(plan), bytes = file.bytes, held = ctx.budget.usedBytes;
    await expect(plan.acquireBatch(0)).rejects.toThrow('等待 Host'); ctx.abort.abort();
    expect(ctx.budget.usedBytes).toBe(held); expect(file.bytes).toBe(bytes); expect(digest(bytes)).toBe(file.info.sha256);
    await expect(plan.acquireBatch(0)).rejects.toThrow(); file.release(); file.release();
    expect(ctx.budget.usedBytes).toBe(0); expect(() => file.bytes).toThrow('租约已释放'); expect(() => readPdfInputInternal(ctx.input)).toThrow('释放');
  });
  it('does not republish a page or clear in-flight input ownership when cancelled during prepare', async () => {
    const scene = makeScene(1); withPhoto(scene); const ctx = context(scene, { photo: new Uint8Array(4) }), started = deferred(), gate = deferred();
    render.mockImplementationOnce(async (input, pageId) => { started.resolve(); await gate.promise; return pageFixture(input, pageId); });
    const pending = prepare(ctx), rejection = expect(pending).rejects.toThrow('退出导出');
    await started.promise; ctx.abort.abort(new Error('退出导出')); expect(readPdfInputInternal(ctx.input).sourceByteLength).toBe(4);
    gate.resolve(); await rejection; expect(releases[0]).toHaveBeenCalledTimes(1); expect(ctx.budget.usedBytes).toBe(0);
  });
  it.each([
    ['prepare', 'yield'], ['prepare', 'preflight'], ['prepare', 'hash'], ['rebuild', 'yield'], ['rebuild', 'hash'],
  ] as const)('cleans reservations after a %s %s callback throws', async (pass, failure) => {
    const scene = makeScene(1); withPhoto(scene); const ctx = context(scene, { photo: new Uint8Array([1, 2, 3, 4]) });
    const plan = pass === 'rebuild' ? await prepare(ctx) : undefined, error = new Error('injected callback failure');
    if (failure === 'yield') ctx.control.yieldToEvents = async () => { throw error; };
    else ctx.control.onProgress = event => { if (event.phase === failure) throw error; };
    await expect(plan ? plan.acquireBatch(0) : prepare(ctx)).rejects.toBe(error);
    // A rebuild failure keeps only the plan's captured input; preflight failure
    // consumes/releases the transferred input and cannot return a partial plan.
    expect(ctx.budget.usedBytes).toBe(plan ? 4 : 0); expect(releases.every(release => release.mock.calls.length === 1)).toBe(true);
    if (plan) {
      ctx.control.yieldToEvents = () => new Promise(resolve => setTimeout(resolve, 0)); ctx.control.onProgress = undefined;
      const retry = await acquire(plan); expect(digest(retry.bytes)).toBe(retry.info.sha256); retry.release(); plan.release();
    }
    expect(ctx.budget.usedBytes).toBe(0); expect(() => readPdfInputInternal(ctx.input)).toThrow(/释放/);
  });
  it.each(['prepare', 'rebuild'] as const)('retains and then releases actual hash/span/source ownership when aborted during %s hashing', async pass => {
    const scene = makeScene(1); withPhoto(scene); const ctx = context(scene, { photo: new Uint8Array([1, 2, 3, 4]) });
    const plan = pass === 'rebuild' ? await prepare(ctx) : undefined, started = deferred(), gate = deferred();
    let gateNextHash = pass === 'rebuild';
    ctx.control.onProgress = event => { if (event.phase === 'hash') gateNextHash = true; };
    const actualDigest = crypto.subtle.digest.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm, bytes) => {
      const result = await actualDigest(algorithm, bytes);
      if (gateNextHash) { gateNextHash = false; started.resolve(); await gate.promise; }
      return result;
    });
    const pending = plan ? plan.acquireBatch(0) : prepare(ctx), rejection = expect(pending).rejects.toThrow('abort during actual SHA');
    try {
      await started.promise;
      const held = ctx.budget.usedBytes; expect(held).toBeGreaterThan(4); expect(readPdfInputInternal(ctx.input).sourceByteLength).toBe(4);
      ctx.abort.abort(new Error('abort during actual SHA'));
      expect(ctx.budget.usedBytes).toBe(held); expect(readPdfInputInternal(ctx.input).sourceByteLength).toBe(4);
    } finally { gate.resolve(); }
    await rejection; expect(ctx.budget.usedBytes).toBe(0); expect(() => readPdfInputInternal(ctx.input)).toThrow(/释放/);
    expect(releases.every(release => release.mock.calls.length === 1)).toBe(true);
    if (plan) await expect(plan.acquireBatch(0)).rejects.toThrow('abort during actual SHA');
  });
  it.each(['layout', 'report', 'span'] as const)('rejects second-pass %s drift and allows a clean rebuild', async kind => {
    const ctx = context(makeScene(1)), plan = await prepare(ctx);
    render.mockImplementationOnce(async (input, pageId) => {
      const page = await pageFixture(input, pageId);
      if (kind === 'layout') return { ...page, layoutDigest: 'b'.repeat(64) };
      if (kind === 'report') page.report.rasterAreaFraction = .5;
      if (kind === 'span') page.appendTo = async writer => { const output = writer.beginPage(page.report.geometry); output.useState({ opacity: .2, blend: 'normal' }); output.end(); };
      return page;
    });
    await expect(plan.acquireBatch(0)).rejects.toThrow(/不一致|发生变化/); expect(ctx.budget.usedBytes).toBe(0);
    const file = await acquire(plan); expect(digest(file.bytes)).toBe(file.info.sha256); file.release();
  });
  it('rejects released plans and invalid indices without acquiring page resources', async () => {
    const ctx = context(makeScene(1)), plan = await prepare(ctx); render.mockClear();
    for (const index of [-1, 1, .5, NaN, Infinity]) await expect(plan.acquireBatch(index)).rejects.toThrow('索引无效');
    plan.release(); await expect(plan.acquireBatch(0)).rejects.toThrow(); expect(render).not.toHaveBeenCalled(); expect(ctx.budget.usedBytes).toBe(0);
  });
});
