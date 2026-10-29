import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { create as createFont } from 'fontkit';
import { chromium, type Browser, type Page } from 'playwright';
import { BUILTIN_FONT_ASSETS } from '../../packages/view-poster/src/font-assets.js';
import type { M5PixelArtifact } from './m5-pdf-pixels-browser.js';
import type { M5LargeArtifact } from './m5-pdf-large-browser.js';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function rgbaPng(width: number, height: number, rgba: Buffer): Buffer {
  const chunk = (name: string, data: Buffer) => {
    const kind = Buffer.from(name), size = Buffer.alloc(4), checksum = Buffer.alloc(4);
    size.writeUInt32BE(data.length); checksum.writeUInt32BE(crc32(Buffer.concat([kind, data])));
    return Buffer.concat([size, kind, data, checksum]);
  };
  const raw = Buffer.alloc(height * (width * 4 + 1)), header = Buffer.alloc(13);
  for (let y = 0; y < height; y++) rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

describe('M5 independent native pixel and canvas lifecycle acceptance', () => {
  let server: Server | undefined, browser: Browser | undefined, directory: string, url: string;
  const errors: string[] = [], modules = new Map<string, Uint8Array>();
  const saved: Array<{ name: string; kind: string; byteLength: number; sha256: string }> = [];
  const servedModules = new Set<string>();
  const evidence: { pixels?: Awaited<ReturnType<Window['runAcceptance']>>; large?: Awaited<ReturnType<Window['runLargeSource']>>;
    coldFaults: Awaited<ReturnType<Window['runM5ColdFault']>>[] } = { coldFaults: [] };
  async function save(artifact: M5PixelArtifact | M5LargeArtifact) {
    if (!/^[a-z0-9-]+$/.test(artifact.name)) throw new Error('Invalid pixel artifact name');
    for (const [kind, field] of [['actual', 'actualRgbaBase64'], ['expected', 'expectedRgbaBase64']] as const) if (artifact[field]) {
      const bytes = Buffer.from(artifact[field]!, 'base64');
      expect(bytes.length).toBe(artifact.width * artifact.height * 4);
      await writeFile(join(directory, `${artifact.name}-${kind}.rgba`), bytes);
      await writeFile(join(directory, `${artifact.name}-${kind}.png`), rgbaPng(artifact.width, artifact.height, bytes));
      saved.push({ name: artifact.name, kind, byteLength: bytes.length, sha256: digest(bytes) });
    }
    if ('mismatches' in artifact) await writeFile(join(directory, `${artifact.name}-diff.json`), JSON.stringify(artifact.mismatches, null, 2));
  }
  async function freshPage(entry: string): Promise<Page> {
    const page = await browser!.newPage({ viewport: { width: 1000, height: 800 }, deviceScaleFactor: 1 });
    page.on('pageerror', error => errors.push(error.stack ?? String(error)));
    await page.exposeFunction('saveAcceptanceArtifact', save); await page.exposeFunction('saveLargeArtifact', save);
    await page.goto(`${url}/${entry}`); return page;
  }
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..'), artifacts = join(root, '.local/test-artifacts/m5-pdf-pixels');
    await mkdir(artifacts, { recursive: true }); directory = await mkdtemp(join(artifacts, 'native-'));
    for (const entry of ['pixels', 'large']) {
      const bundle = await build({ absWorkingDir: root, entryPoints: [`tests/view/m5-pdf-${entry}-browser.ts`], bundle: true, write: false,
        platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
      modules.set(`/${entry}.js`, bundle.outputFiles[0].contents);
      await writeFile(join(directory, `${entry}.js`), bundle.outputFiles[0].contents);
    }
    // Tests precede build in pnpm verify. Serve the checked-in, digest-verified
    // font bytes, never an old dist bundle from another verification run.
    const asset = BUILTIN_FONT_ASSETS['noto-regular'], bytes = await readFile(join(root, 'packages/view-poster/assets/fonts', asset.file));
    const font = createFont(bytes); if (!('characterSet' in font)) throw new Error('Expected one builtin font');
    modules.set(`/${asset.module}`, Buffer.from(`export const base64=${JSON.stringify(bytes.toString('base64'))}; export const characters=${JSON.stringify(font.characterSet)};`));
    server = createServer((request, response) => {
      if (request.url === '/pixels' || request.url === '/large') { response.setHeader('content-type', 'text/html'); response.end(`<!doctype html><meta charset="utf-8"><script type="module" src="${request.url}.js"></script>`); return; }
      const content = modules.get(request.url ?? '');
      if (!content) { response.statusCode = 404; response.end(); return; }
      servedModules.add(request.url!); response.setHeader('content-type', 'text/javascript'); response.end(content);
    });
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('No pixel test port');
    url = `http://127.0.0.1:${address.port}`; browser = await chromium.launch({ headless: true });
  }, 30_000);
  afterAll(async () => {
    const version = browser?.version(); await browser?.close();
    await new Promise<void>(done => { if (server) server.close(() => done()); else done(); });
    if (directory) await writeFile(join(directory, 'evidence.json'), JSON.stringify({ ...evidence, browser: version, saved, errors,
      modules: [...servedModules].map(name => ({ name, byteLength: modules.get(name)!.length, sha256: digest(modules.get(name)!) })) }, null, 2));
  });
  it('calibrates fixed native sampling and checks all 36 DPI/origin/grid cases with complete RGBA evidence', async () => {
    const page = await freshPage('pixels');
    try {
      await page.waitForFunction(() => typeof window.runAcceptance === 'function');
      const result = await page.evaluate(() => window.runAcceptance()); evidence.pixels = result;
      expect(result.status).toBe('passed'); expect(result.cases).toHaveLength(36);
      expect(result.filterStageCalibration).toHaveLength(20);
      expect(result.cases.every(row => row.invalid === 0 && row.oracleInvalid === 0 && row.gridInvalid === 0)).toBe(true);
      expect(result.cases.some(row => row.tiePixels > 0)).toBe(true);
      expect(result.cases.some(row => row.photoBoundaryPixels > 0)).toBe(true);
      expect(result.cases.every(row => row.peakBytes <= 64 * 1024 * 1024)).toBe(true);
      expect(Object.values(result.resourceUsage).every(value => value === 0)).toBe(true); expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 180_000);
  it('renders wide actual-font shadows exactly and zeros canvases on cold start, rejection, cancellation and injected failures', async () => {
    const page = await freshPage('large');
    try {
      await page.waitForFunction(() => typeof window.runLargeSource === 'function');
      const result = await page.evaluate(() => window.runLargeSource()); evidence.large = result;
      expect(result.status).toBe('passed'); expect(result.cases).toHaveLength(9);
      expect(result.cold.canvasCount).toBe(6); expect(result.cold.ratioProbeCount).toBe(1); expect(result.cold.farblingProbeCount).toBe(1); expect(result.cold.usedBytes).toBe(0);
      expect(result.fontLoaded).toBe(true); expect(result.fontIdentity.actualSha256).toBe(result.fontIdentity.expectedSha256);
      expect(Object.values(result.resources).every(value => value === 0)).toBe(true); expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 180_000);
  it.each(['farbling-context', 'farbling-readback'] as const)('cleans a fresh native %s failure before growing the four backings', async phase => {
    const page = await freshPage('large');
    try {
      await page.waitForFunction(() => typeof window.runM5ColdFault === 'function');
      const result = await page.evaluate(phase => window.runM5ColdFault(phase), phase); evidence.coldFaults.push(result);
      expect(result.status).toBe('passed'); expect(result.injected).toBe(true);
      expect(result.usedBytes).toBe(0); expect(result.scratch).toBe(0);
      expect(result.dimensions.every(([width, height]) => width === 0 && height === 0)).toBe(true);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  });
});
