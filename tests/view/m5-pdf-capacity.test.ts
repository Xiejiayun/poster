import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { chromium, type Browser, type Page } from 'playwright';
import { inspectPdf, type PdfInspection } from '../pdf/runtime.js';
import type { M5CapacityCleanup, M5CapacityPrepared } from './m5-pdf-capacity-browser.js';
import { M5_CAPACITY_FIXTURE as FIXTURE, m5CapacityPng } from '../fixtures/m5/pdf-capacity.js';

const FILE_LIMIT = 16 * 1024 * 1024, WORK_LIMIT = 64 * 1024 * 1024;
const m5Sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
function m5AssertClean(cleanup: M5CapacityCleanup): void {
  expect(cleanup.used).toBe(0); expect(cleanup.peak).toBeLessThanOrEqual(WORK_LIMIT);
  expect(cleanup.resources).toEqual({ retainedPixels: 0, reservedPixels: 0, scratchPixels: 0, sourceBytes: 0,
    activeDecodes: 0, queuedDecodes: 0, entries: 0, pinnedEntries: 0 });
}

describe('M5 real two-pass PDF capacity', () => {
  let server: Server | undefined, browser: Browser | undefined, page: Page, directory: string;
  const writes: string[] = [], serverErrors: string[] = [];
  const evidence: { fixture: typeof FIXTURE; browser?: string; preparation?: M5CapacityPrepared;
    batches: Array<{ index: number; pageIds: readonly string[]; byteLength: number; sha256: string; inspection: PdfInspection; heldBytes: number; afterReleaseBytes: number; peak: number }>;
    cleanup?: M5CapacityCleanup; singleton?: Awaited<ReturnType<Window['m5Capacity']['rejectSingleton']>> } = { fixture: FIXTURE, batches: [] };

  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..'), artifacts = join(root, '.local/test-artifacts/m5-pdf-capacity');
    await mkdir(artifacts, { recursive: true }); directory = await mkdtemp(join(artifacts, 'real-'));
    const png = m5CapacityPng();
    expect(png.length).toBe(FIXTURE.pngBytes); expect(m5Sha(png)).toBe(FIXTURE.pngSha256);
    expect(png.length).toBeLessThan(5 * 1024 * 1024);
    await writeFile(join(directory, 'source.png'), png);
    const bundle = await build({ absWorkingDir: root, entryPoints: ['tests/view/m5-pdf-capacity-browser.ts'], bundle: true, write: false,
      platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    server = createServer((request, response) => {
      void (async () => {
        if (request.method === 'PUT' && /^\/m5-batch-\d{1,2}\.pdf$/.test(request.url ?? '')) {
          const name = request.url!.slice(1);
          await pipeline(request, createWriteStream(join(directory, name), { flags: 'wx' }));
          writes.push(name); response.statusCode = 204; response.end(); return;
        }
        if (request.url === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><script type="module" src="/m5-capacity.js"></script>'); }
        else if (request.url === '/m5-capacity.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(bundle.outputFiles[0].contents); }
        else if (request.url === '/m5-source.png') { response.setHeader('Content-Type', 'image/png'); response.end(png); }
        else { response.statusCode = 404; response.end(); }
      })().catch(error => { serverErrors.push(String(error)); response.statusCode = 500; response.end(); });
    });
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
    browser = await chromium.launch({ headless: true }); evidence.browser = browser.version(); page = await browser.newPage();
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('No capacity test port');
    await page.goto(`http://127.0.0.1:${address.port}`); await page.waitForFunction(() => !!window.m5Capacity);
  }, 30_000);

  afterAll(async () => {
    try { if (page && !page.isClosed()) await page.evaluate(() => window.m5Capacity?.release()); }
    finally {
      await browser?.close();
      await new Promise<void>(done => { if (server) server.close(() => done()); else done(); });
      if (directory) await writeFile(join(directory, 'evidence.json'), JSON.stringify({ ...evidence, writes, serverErrors }, null, 2));
    }
  });

  it('rolls real 16 MiB files into three batches and independently verifies every regenerated page and hash', async () => {
    try {
      const result = await page.evaluate(() => window.m5Capacity.prepare());
      evidence.preparation = result;
      expect(result.fileLimit).toBe(FILE_LIMIT); expect(result.sourceBytes).toBe(FIXTURE.pngBytes);
      // First-pass PDF bytes are discarded; only the one source copy survives.
      expect(result.used).toBe(FIXTURE.pngBytes); expect(result.peak).toBeLessThanOrEqual(WORK_LIMIT);
      expect(result.sourceDigest).toMatch(/^[a-f0-9]{64}$/);
      const ids = Array.from({ length: FIXTURE.pageCount }, (_, index) => `capacity-${index + 1}`);
      expect(result.pages.map(proof => proof.pageId)).toEqual(ids);
      expect(result.batches.map(batch => batch.pageIds)).toEqual([ids.slice(0, 4), ids.slice(4, 8), ids.slice(8, 12)]);
      expect(new Set(result.batches.flatMap(batch => batch.pageIds)).size).toBe(FIXTURE.pageCount);
      expect(result.pages.every(proof => proof.report.issues.length === 0 && proof.report.replacements.length === 0)).toBe(true);
      for (let index = 0; index < result.batches.length - 1; index++) {
        // The next page alone pushes actual file bytes over the real limit.
        // These are measured spans, so this cannot pass via a tiny mocked limit
        // or a rollover caused solely by the separate 64 MiB work budget.
        const nextPage = result.pages.find(proof => proof.batchIndex === index + 1)!;
        expect(result.batches[index].byteLength + nextPage.spanByteLength).toBeGreaterThan(FILE_LIMIT);
      }
      let globalPage = 0, decodedPhotoHash: string | undefined;
      for (const batch of result.batches) {
        const lifetime = await page.evaluate(index => window.m5Capacity.download(index), batch.index);
        expect(lifetime.heldBytes).toBe(FIXTURE.pngBytes + batch.byteLength);
        expect(lifetime.afterReleaseBytes).toBe(FIXTURE.pngBytes); expect(lifetime.peak).toBeLessThanOrEqual(WORK_LIMIT);
        const path = join(directory, `m5-batch-${batch.index}.pdf`), bytes = await readFile(path), sha256 = m5Sha(bytes);
        expect(bytes.length).toBe(batch.byteLength); expect(bytes.length).toBeLessThanOrEqual(FILE_LIMIT); expect(sha256).toBe(batch.sha256);
        const inspection = await inspectPdf(path);
        evidence.batches.push({ index: batch.index, pageIds: batch.pageIds, byteLength: bytes.length, sha256, inspection, ...lifetime });
        expect(inspection.input.sha256).toBe(batch.sha256); expect(inspection.pages).toHaveLength(batch.pageIds.length);
        expect(inspection.images).toHaveLength(batch.pageIds.length);
        for (const proof of result.pages.filter(proof => proof.batchIndex === batch.index)) {
          expect(m5Sha(bytes.subarray(proof.spanStart, proof.spanStart + proof.spanByteLength))).toBe(proof.spanSha256);
        }
        for (const parsed of inspection.pages) {
          expect(parsed.boxesPt.MediaBox).toEqual([0, 0, (320 + globalPage) * .75, 180]);
          expect(parsed.imagePlacements).toHaveLength(1); globalPage++;
        }
        for (const photo of inspection.images) {
          expect([photo.width, photo.height]).toEqual([FIXTURE.width, FIXTURE.height]);
          expect(photo.filters).toEqual(['/DCTDecode']); expect(photo.colorSpace).toBe('/DeviceRGB');
          expect(photo.fullyDecoded).toBe(true); expect(photo.softMask).toBeNull();
          decodedPhotoHash ??= photo.decodedPixelsSha256; expect(photo.decodedPixelsSha256).toBe(decodedPhotoHash);
        }
      }
      expect(globalPage).toBe(FIXTURE.pageCount); expect(writes).toEqual(['m5-batch-0.pdf', 'm5-batch-1.pdf', 'm5-batch-2.pdf']);
      expect(serverErrors).toEqual([]);
    } finally { evidence.cleanup = await page.evaluate(() => window.m5Capacity.release()); m5AssertClean(evidence.cleanup); }
  }, 60_000);

  it('rejects one legal page whose five real encoded photographs exceed 16 MiB and releases its work', async () => {
    const before = [...writes], result = await page.evaluate(() => window.m5Capacity.rejectSingleton());
    evidence.singleton = result;
    expect(result.sourceBytes).toBe(FIXTURE.pngBytes); expect(result.unexpectedlySucceeded).toBe(false);
    expect(result.error).toMatchObject({ name: 'PdfCapacityError', kind: 'file-bytes' });
    expect(result.error!.message).toMatch(/PDF|MiB|容量|文件/);
    expect(writes).toEqual(before); expect(serverErrors).toEqual([]); m5AssertClean(result.cleanup);
  }, 30_000);
});
