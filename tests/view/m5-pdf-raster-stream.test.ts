import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { chromium, type Browser } from 'playwright';
import { describe, expect, it } from 'vitest';
import { inspectPdf, renderPdf } from '../pdf/runtime.js';
import type { M5RasterStreamCase } from './m5-pdf-raster-stream-browser.js';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
// Representative retained coverage: full-scene row bands, transparent exterior,
// semiopaque and opaque vector backdrops, 96/300 DPI, far origin and shifted grid.
// The complete 48-PDF investigative matrix is retained in the run's local evidence.
const specifications: readonly M5RasterStreamCase[] = [
  { variant: 'all', dpi: 96, shift: 0, grid: 0 },
  { variant: 'all', dpi: 300, shift: 10000, grid: 17 },
  { variant: 'edge', dpi: 96, shift: 0, grid: 17 },
  { variant: 'edge', dpi: 300, shift: 10000, grid: 17 },
  { variant: 'edge-opaque', dpi: 96, shift: 0, grid: 0 },
  { variant: 'edge-opaque', dpi: 300, shift: 10000, grid: 17 },
  { variant: 'edge', dpi: 96, shift: 0, grid: 0, prepare: true },
  { variant: 'edge', dpi: 300, shift: 0, grid: 0, prepare: true },
  { variant: 'edge-opaque', dpi: 96, shift: 0, grid: 0, prepare: true },
  { variant: 'edge-opaque', dpi: 300, shift: 0, grid: 0, prepare: true },
];

describe('M5 actual raster streaming PDF and replacement boundaries', () => {
  it('preserves actual RGB/SMask rows, independent rendered boundaries and cross-band cancellation cleanup', async () => {
    const root = resolve(import.meta.dirname, '../..'), artifacts = join(root, '.local/test-artifacts/m5-pdf-raster-stream');
    await mkdir(artifacts, { recursive: true }); const output = await mkdtemp(join(artifacts, 'real-'));
    const bundle = await build({ absWorkingDir: root, entryPoints: ['tests/view/m5-pdf-raster-stream-browser.ts'], bundle: true, write: false,
      platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'], define: { 'process.env.NODE_ENV': '"production"' } });
    const source = bundle.outputFiles[0].contents, errors: string[] = [], saved = new Set<string>();
    const server = createServer((request, response) => {
      void (async () => {
        if (request.method === 'GET' && request.url === '/') { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><meta charset="utf-8"><script type="module" src="/probe.js"></script>'); }
        else if (request.method === 'GET' && request.url === '/probe.js') { response.setHeader('content-type', 'text/javascript'); response.end(source); }
        else if (request.method === 'PUT' && /^\/artifact\/[A-Za-z0-9_.-]+$/.test(request.url ?? '')) {
          const file = request.url!.slice('/artifact/'.length); assert(!saved.has(file), `Duplicate artifact ${file}`); saved.add(file);
          let length = 0;
          const bounded = new Transform({ transform(chunk, _encoding, done) { length += chunk.length; done(length > 20 * 1024 * 1024 ? new Error('Artifact exceeds bounded transport limit') : null, chunk); } });
          await pipeline(request, bounded, createWriteStream(join(output, file), { flags: 'wx' })); response.statusCode = 204; response.end();
        } else { response.statusCode = 404; response.end(); }
      })().catch(error => { errors.push(String(error)); response.statusCode = 500; response.end(); });
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    let browser: Browser | undefined;
    let browserResult: Awaited<ReturnType<Window['m5RasterStream']['run']>>;
    try {
      browser = await chromium.launch({ headless: true });
      const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, deviceScaleFactor: 1 });
      page.on('pageerror', error => errors.push(String(error)));
      const address = server.address(); assert(address && typeof address !== 'string');
      await page.goto(`http://127.0.0.1:${address.port}/`); await page.waitForFunction(() => !!window.m5RasterStream);
      browserResult = await page.evaluate(values => window.m5RasterStream.run(values), specifications);
      Object.assign(browserResult, { browser: browser.version(), node: process.version, checkedAt: new Date().toISOString(), errors, bundleSha256: digest(source) });
      await writeFile(join(output, 'browser-result.json'), JSON.stringify(browserResult, null, 2) + '\n'); expect(errors).toEqual([]);
    } finally { await browser?.close(); await new Promise<void>(done => server.close(() => done())); }
    expect([...saved].filter(file => file.endsWith('.pdf'))).toHaveLength(specifications.length);
    const independent: Record<string, unknown>[] = [];
    for (const row of browserResult!.cases) {
      expect(row.ledger.finalBytes).toBe(0); expect(row.ledger.peakBytes).toBeLessThanOrEqual(64 * 1024 * 1024);
      expect(Object.values(row.resourceUsage).every(value => value === 0)).toBe(true);
      if (!row.pdf) {
        expect(row.status).toBe('cancelled-as-requested'); expect(row.actualPdfFiles).toBe(0);
        expect(row.cancelledAt.row + row.cancelledAt.count).toBeGreaterThan(row.cancelledAt.boundary);
        expect(row.cancelledAt.liveBytes).toBeGreaterThan(0); continue;
      }
      if (row.variant.startsWith('edge')) {
        expect(row.rawGuard.invalidPixels).toBe(0); expect(row.rawGuard.pixels).toBeGreaterThan(0);
        expect(row.replacement.sourceElementIds).toEqual(['backing', 'gradient']);
      }
      if (row.prepare) {
        expect(row.preflight.issues.some((issue: { severity: string }) => issue.severity === 'error')).toBe(false);
        expect(row.preflight.replacements).toEqual([row.replacement]);
      }
      const path = join(output, row.pdf.file), bytes = await readFile(path); expect(bytes.length).toBe(row.pdf.byteLength); expect(digest(bytes)).toBe(row.pdf.sha256);
      const inspection = await inspectPdf(path); expect(inspection.pages).toHaveLength(1); expect(inspection.images).toHaveLength(2);
      expect(inspection.pages[0].imagePlacements).toHaveLength(1);
      const colors = inspection.images.filter(image => image.colorSpace === '/DeviceRGB'); expect(colors).toHaveLength(1);
      const color = colors[0], mask = inspection.images.find(image => image.object === color.softMask); expect(mask).toBeDefined();
      expect([color.width, color.height, mask!.width, mask!.height]).toEqual([row.region.width, row.region.height, row.region.width, row.region.height]);
      expect(color.decodedPixelsSha256).toBe(row.rgbSha256); expect(mask!.decodedPixelsSha256).toBe(row.alphaSha256);
      expect([color.bitsPerComponent, mask!.bitsPerComponent]).toEqual([8, 8]);
      expect(color.filters).toEqual(['/FlateDecode']); expect(mask!.filters).toEqual(['/FlateDecode']);
      expect(color).toMatchObject({ interpolate: false }); expect(mask).toMatchObject({ interpolate: false });
      if (row.variant.startsWith('edge')) { expect(inspection.pages[0].counts.pathPaints).toBeGreaterThanOrEqual(2); expect(inspection.pages[0].operatorCounts['W*']).toBeGreaterThanOrEqual(1); }
      const rendered = await renderPdf(path, { dpi: row.dpi }); expect(rendered).toHaveLength(1);
      independent.push({ name: row.name, strictParse: true, exactDecodedRgbAndAlpha: true, pdfSha256: row.pdf.sha256, imageObjects: inspection.images.length,
        renderPath: rendered[0].path, renderSha256: digest(rendered[0].bytes) });
    }
    const manifest = { ...browserResult!, independent, fixedRules: { decodedPayload: 'exact RGB and alpha hashes',
      popplerImage: 'Exactly matches an independently encoded pypdf RGB+SMask image at the same physical size. Unresampled raw differences remain diagnostic.',
      outerBoundary: 'Every pixel must match an independent positioned-image/background/marker PDF without any hole clip. The complete and stable Canvas perimeter bands remain diagnostic.',
      originalSeam: 'The old gradient-only right boundary is checked against the fixed constant backing color, within 2 levels per channel; the entire new raw guard must be transparent or exactly the opaque page color.',
      nativeSampling: 'Full-image cases retain Canvas differences as diagnostics and have separate native-model tests. Edge cases also enforce the frozen rational hard-stop/gradient-footprint model on every captured pixel.' } };
    const manifestPath = join(output, 'manifest.json'); await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    await promisify(execFile)(process.env.POSTER_PYTHON || 'python', ['-B', join(root, 'tests/pdf/compare_raster_stream.py'), manifestPath], { windowsHide: true, timeout: 60_000, maxBuffer: 2 * 1024 * 1024 });
    const result = JSON.parse(await readFile(join(output, 'result.json'), 'utf8'));
    expect(result.status).toBe('passed'); expect(result.cases).toHaveLength(specifications.length + 1);
  }, 120_000);
});
