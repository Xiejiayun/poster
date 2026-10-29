import { randomFillSync, createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyOperations, elementBase, initialPosterScene, migratePosterSceneToV4, type LocalAssetBytes, type PosterDraftScene } from '../../packages/doctype-poster/src/index.js';
import { createDesignDownload, SvgDownloadBatchesRequiredError, type SvgDownloadPlan } from '../../packages/view-poster/src/export-options.js';
import { exportSvg } from '../../packages/view-poster/src/vector-export.js';
import * as archive from '../../packages/view-poster/src/svg-archive.js';

// Rendering has separate real Chromium coverage in export.test.ts. This suite
// injects page generation to exercise async snapshot/cancellation boundaries,
// while keeping real SHA-256, Deflate, ZIP sizing, planning and serialization.
vi.mock('../../packages/view-poster/src/vector-export.js', () => ({ exportSvg: vi.fn(), exportPdf: vi.fn() }));
const renderSvg = vi.mocked(exportSvg), encoder = new TextEncoder(), plans: SvgDownloadPlan[] = [];
const makeScene = (count = 2) => applyOperations(initialPosterScene(3), Array.from({ length: count - 1 }, (_, index) => ({ type: 'addPage' as const, pageId: `page-${index + 2}`, name: `页面 ${index + 2}` })));
const download = (scene: PosterDraftScene, bytes: LocalAssetBytes = {}, pageIds = scene.pageOrder) => createDesignDownload(scene, bytes, '全页海报', { format: 'svg', pageIds, multiplier: 1, quality: .9, transparent: false });
async function planFor(pending: ReturnType<typeof download>): Promise<SvgDownloadPlan> {
  try { await pending; throw new Error('Expected a batch confirmation'); }
  catch (error) { expect(error).toBeInstanceOf(SvgDownloadBatchesRequiredError); const plan = (error as SvgDownloadBatchesRequiredError).plan; plans.push(plan); return plan; }
}
function separatePages() {
  const original = archive.planSvgDownloadBatches;
  vi.spyOn(archive, 'planSvgDownloadBatches').mockImplementation(<T extends archive.SvgEntryMetadata>(entries: readonly T[], limit?: number) => entries.flatMap(entry => original([entry], limit)));
}
afterEach(() => { plans.splice(0).forEach(plan => plan.release()); vi.restoreAllMocks(); renderSvg.mockReset(); });

describe('two-pass bounded SVG download plans', () => {
  it('validates more than 48 MiB of compressed pages and regenerates complete legal batches without retaining earlier payloads', async () => {
    const scene = makeScene(6), content = randomFillSync(new Uint8Array(9 * 1024 * 1024)), digest = createHash('sha256').update(content).digest('hex');
    renderSvg.mockImplementation(async () => content.slice());
    const compress = vi.spyOn(archive, 'compressSvgEntry'), plan = await planFor(download(scene));
    expect(renderSvg).toHaveBeenCalledTimes(6);
    expect(compress.mock.results.reduce((sum, item) => sum + (item.value as archive.CompressedSvgEntry).compressedSize, 0)).toBeGreaterThan(48 * 1024 * 1024);
    expect(compress.mock.results.every(item => (item.value as archive.CompressedSvgEntry).chunks.length === 0)).toBe(true);
    expect(plan.batches.flatMap(batch => batch.pageIds)).toEqual(scene.pageOrder);
    for (const batch of plan.batches) {
      const bytes = await batch.createBytes();
      expect(bytes.byteLength).toBe(batch.byteLength); expect(bytes.byteLength).toBeLessThanOrEqual(archive.SVG_DOWNLOAD_BYTES);
      const files = Object.values(unzipSync(bytes)); expect(files).toHaveLength(batch.pageIds.length);
      for (const file of files) expect(createHash('sha256').update(file).digest('hex')).toBe(digest);
      expect(compress.mock.results.every(item => (item.value as archive.CompressedSvgEntry).chunks.length === 0)).toBe(true);
    }
    expect(renderSvg).toHaveBeenCalledTimes(12);
  }, 60000);

  it('splits for the later page generation peak before confirming downloads even when one ZIP would fit', async () => {
    const first = randomFillSync(new Uint8Array(6 * 1024 * 1024)), second = new Uint8Array(10 * 1024 * 1024).fill(97);
    renderSvg.mockImplementation(async (_scene, _bytes, pageId) => (pageId === 'page-1' ? first : second).slice());
    const compress = vi.spyOn(archive, 'compressSvgEntry'), plan = await planFor(download(makeScene()));
    expect(archive.svgArchiveByteLength(compress.mock.results.map(item => item.value as archive.CompressedSvgEntry))).toBeLessThan(archive.SVG_DOWNLOAD_BYTES);
    expect(plan.batches.map(batch => batch.pageIds)).toEqual([['page-1'], ['page-2']]);
    expect(renderSvg).toHaveBeenCalledTimes(2);
    for (const batch of plan.batches) expect((await batch.createBytes()).length).toBe(batch.byteLength);
  }, 30000);

  it('includes the renderer reservation peak when planning later pages, even if the final SVG is small', async () => {
    const first = randomFillSync(new Uint8Array(2 * 1024 * 1024));
    renderSvg.mockImplementation(async (_scene, _bytes, pageId, options) => {
      if (pageId === 'page-1') return first.slice();
      options?.onWorkBytes?.(63 * 1024 * 1024); return encoder.encode('<svg/>');
    });
    const plan = await planFor(download(makeScene()));
    expect(plan.batches.map(batch => batch.pageIds)).toEqual([['page-1'], ['page-2']]);
    for (const batch of plan.batches) expect((await batch.createBytes()).length).toBe(batch.byteLength);
  });

  it('owns and validates source bytes synchronously and preserves the confirmed snapshot across later edits', async () => {
    separatePages();
    const scene = makeScene(); scene.assets.photo = { mediaType: 'image/png', byteLength: 4, width: 1, height: 1 };
    scene.elements.photo = { ...elementBase('Photo', 10, 10), type: 'image', assetId: 'photo', fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 } }; scene.pages['page-1'].childIds.push('photo');
    const bytes = { photo: new Uint8Array([1, 2, 3, 4]), ignored: new Uint8Array([9]) }, order = [...scene.pageOrder], expected = structuredClone(scene);
    let resume!: () => void; const gate = new Promise<void>(resolve => { resume = resolve; }); let calls = 0;
    renderSvg.mockImplementation(async (ownedScene, ownedBytes, pageId) => {
      expect(ownedScene).not.toBe(scene); expect(ownedBytes.photo).not.toBe(bytes.photo); expect(ownedBytes.ignored).toBeUndefined();
      if (++calls === 1) await gate;
      return encoder.encode(JSON.stringify({ page: ownedScene.pages[pageId!], bytes: [...ownedBytes.photo] }));
    });
    const pending = planFor(download(scene, bytes, order));
    bytes.photo.fill(7); scene.pages['page-1'].background = '#112233'; scene.pages['page-2'].name = 'After start'; order.reverse(); resume();
    const plan = await pending;
    expect(Object.isFrozen(scene)).toBe(false); expect(Object.isFrozen(bytes.photo)).toBe(false);
    bytes.photo = new Uint8Array([8, 8, 8, 8]); scene.pages['page-1'].name = 'After confirmation';
    expect(plan.batches.flatMap(batch => batch.pageIds)).toEqual(expected.pageOrder);
    for (const batch of plan.batches) {
      const content = Object.values(unzipSync(await batch.createBytes()))[0];
      expect(JSON.parse(new TextDecoder().decode(content))).toEqual({ page: expected.pages[batch.pageIds[0]], bytes: [1, 2, 3, 4] });
    }
    expect(scene.pages['page-1'].name).toBe('After confirmation'); expect([...bytes.photo]).toEqual([8, 8, 8, 8]);
  });

  it('rejects source length mismatches before any page generation', async () => {
    const scene = makeScene(); scene.assets.photo = { mediaType: 'image/png', byteLength: 4, width: 1, height: 1 };
    scene.elements.photo = { ...elementBase('Photo', 10, 10), type: 'image', assetId: 'photo', fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 } }; scene.pages['page-1'].childIds.push('photo');
    await expect(download(scene, { photo: new Uint8Array(3) })).rejects.toThrow(/素材字节/); expect(renderSvg).not.toHaveBeenCalled();
  });

  it('owns all v4 font declarations before awaiting and counts each retained source in the work budget', async () => {
    separatePages();
    const scene = migratePosterSceneToV4(makeScene()), font = new Uint8Array([0, 1, 2, 3]), unused = new Uint8Array([4, 5, 6, 7]);
    for (const [id, source] of Object.entries({ font, unused })) scene.fontSources[id] = { byteLength: source.length, digest: createHash('sha256').update(source).digest('hex'), mediaType: 'font/ttf', embedding: { fsType: 0, policyVersion: 'poster-font-embedding/1' } };
    // Synthetic font bytes are only for this mocked renderer boundary. Actual
    // admission, outlines and corruption rejection run in m4-svg-download.test.ts.
    let resume!: () => void; const gate = new Promise<void>(resolve => { resume = resolve; }); let calls = 0;
    renderSvg.mockImplementation(async (_scene, bytes, pageId, options) => {
      expect(bytes.font).not.toBe(font); expect(bytes.unused).not.toBe(unused);
      expect([...bytes.font]).toEqual([0, 1, 2, 3]); expect([...bytes.unused]).toEqual([4, 5, 6, 7]);
      expect(options?.workMemoryBytes).toBe(archive.SVG_ARCHIVE_WORK_BYTES - 8);
      if (++calls === 1) await gate;
      return encoder.encode(`<svg>${pageId}</svg>`);
    });
    const pending = planFor(download(scene, { font, unused })); font.fill(8); unused.fill(9); resume();
    const plan = await pending;
    for (const batch of plan.batches) expect((await batch.createBytes()).length).toBe(batch.byteLength);
    expect(renderSvg).toHaveBeenCalledTimes(4);
  });

  it('rejects missing or short v4 font bytes before generating any page', async () => {
    const scene = migratePosterSceneToV4(makeScene());
    scene.fontSources.font = { byteLength: 4, digest: '0'.repeat(64), mediaType: 'font/ttf', embedding: { fsType: 0, policyVersion: 'poster-font-embedding/1' } };
    const invalidBytes: LocalAssetBytes[] = [{}, { font: new Uint8Array(3) }];
    for (const bytes of invalidBytes) await expect(download(scene, bytes)).rejects.toThrow(/素材字节/);
    expect(renderSvg).not.toHaveBeenCalled();
  });

  it('includes retained font bytes at the exact archive work-memory boundary', async () => {
    const scene = migratePosterSceneToV4(makeScene()), font = new Uint8Array(1024);
    scene.fontSources.font = { byteLength: font.length, digest: createHash('sha256').update(font).digest('hex'), mediaType: 'font/ttf', embedding: { fsType: 0, policyVersion: 'poster-font-embedding/1' } };
    const content = encoder.encode('<svg/>'), compressed = archive.compressSvgEntry('01-海报.svg', content).compressedSize;
    renderSvg.mockImplementation(async (_scene, _bytes, _pageId, options) => {
      options?.onWorkBytes?.(archive.SVG_ARCHIVE_WORK_BYTES - font.length - compressed);
      return content.slice();
    });
    expect((await download(scene, { font })).contentType).toBe('application/zip');
    renderSvg.mockImplementation(async (_scene, _bytes, _pageId, options) => {
      options?.onWorkBytes?.(archive.SVG_ARCHIVE_WORK_BYTES - font.length + 1);
      return content.slice();
    });
    await expect(download(scene, { font })).rejects.toThrow(/64 MiB/);
  });

  it('rejects a later invalid page before producing any plan and clears already compressed pages', async () => {
    renderSvg.mockImplementation(async (_scene, _bytes, pageId) => { if (pageId === 'page-3') throw new Error('文字溢出'); return encoder.encode(`<svg>${pageId}</svg>`); });
    const compress = vi.spyOn(archive, 'compressSvgEntry');
    await expect(download(makeScene(3))).rejects.toThrow('文字溢出'); expect(renderSvg).toHaveBeenCalledTimes(3);
    expect(compress.mock.results.every(item => (item.value as archive.CompressedSvgEntry).chunks.length === 0)).toBe(true);
  });

  it('refuses changed SHA-256 even when length, CRC and all compression metadata still agree', async () => {
    separatePages(); renderSvg.mockResolvedValue(encoder.encode('<svg>A</svg>'));
    const original = archive.compressSvgEntry, compress = vi.spyOn(archive, 'compressSvgEntry'), plan = await planFor(download(makeScene()));
    const first = compress.mock.results[0].value as archive.CompressedSvgEntry;
    renderSvg.mockResolvedValue(encoder.encode('<svg>B</svg>'));
    compress.mockImplementation((filename, bytes) => {
      const entry = original(filename, bytes); entry.crc = first.crc;
      for (const key of ['filename', 'size', 'compressedSize', 'crc', 'compression', 'flag'] as const) expect(entry[key]).toBe(first[key]);
      return entry;
    });
    await expect(plan.batches[0].createBytes()).rejects.toThrow(/与预检结果不一致/);
  });

  it('refuses changed compression metadata even when the regenerated SVG digest agrees', async () => {
    separatePages(); renderSvg.mockResolvedValue(encoder.encode('<svg>A</svg>'));
    const plan = await planFor(download(makeScene())), original = archive.compressSvgEntry;
    vi.spyOn(archive, 'compressSvgEntry').mockImplementation((filename, bytes) => { const entry = original(filename, bytes); entry.crc ^= 1; return entry; });
    await expect(plan.batches[0].createBytes()).rejects.toThrow(/与预检结果不一致/);
  });

  it('prevents parallel generation and aborts in-flight work on release without accepting its late result', async () => {
    separatePages(); renderSvg.mockResolvedValue(encoder.encode('<svg/>'));
    const plan = await planFor(download(makeScene())); let resume!: () => void, signal: AbortSignal | undefined;
    renderSvg.mockImplementation(async (_scene, _bytes, _pageId, options) => { signal = options?.signal; await new Promise<void>(resolve => { resume = resolve; }); return encoder.encode('<svg/>'); });
    const pending = plan.batches[0].createBytes();
    await expect(plan.batches[1].createBytes()).rejects.toThrow(/正在生成/);
    plan.release(); expect(signal?.aborted).toBe(true); resume();
    await expect(pending).rejects.toThrow(/已释放/);
    await expect(plan.batches[0].createBytes()).rejects.toThrow(/已释放/); plan.release();
  });

  it('returns a normal single ZIP only after validating and matching every page in both passes', async () => {
    renderSvg.mockImplementation(async (_scene, _bytes, pageId) => encoder.encode(`<svg>${pageId}</svg>`));
    const result = await download(makeScene());
    expect(result.filename).toBe('全页海报.zip'); expect(renderSvg).toHaveBeenCalledTimes(4);
    expect(Object.values(unzipSync(result.bytes)).map(bytes => new TextDecoder().decode(bytes))).toEqual(['<svg>page-1</svg>', '<svg>page-2</svg>']);
  });
});
