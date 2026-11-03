import { describe, expect, it } from 'vitest';
import { realpath } from 'node:fs/promises';
import { chromium, firefox, webkit, type Page } from 'playwright';
import { BUILTIN_FONTS_V4, elementBase, initialPosterScene, migratePosterElementToV4 } from '../../packages/doctype-poster/src/index.js';
import { compareExports } from './premium-templates-e2e.ts';
import { compareOfflineSvg } from './capacity-e2e.ts';
import { inspectM4ExportPixels } from './m4-design-e2e.ts';
import { disableLocalFonts } from './browser-profiles.ts';
import { VerificationLifecycle } from '../../scripts/verification-lifecycle.ts';

/** Synthetic independent PNG/SVG pair for testing the verifier, not product exports or Host acceptance. */
async function comparisonFixture(page: Page) {
  const { png, photo } = await page.evaluate(() => {
    const photo = document.createElement('canvas'); photo.width = 16; photo.height = 16;
    const photoContext = photo.getContext('2d')!; photoContext.fillStyle = '#112233'; photoContext.fillRect(0, 0, 16, 16);
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64;
    const context = canvas.getContext('2d')!; context.fillStyle = '#ffffff'; context.fillRect(0, 0, 64, 64);
    context.drawImage(photo, 4, 4); context.fillStyle = '#445566'; context.fillRect(24, 24, 24, 8);
    return { png: canvas.toDataURL('image/png').split(',')[1], photo: photo.toDataURL('image/png').split(',')[1] };
  });
  const assets = { photo: new Uint8Array(Buffer.from(photo, 'base64')) }, scene = initialPosterScene(4);
  scene.pageSize = { width: 64, height: 64 }; scene.pages['page-1'].size = { ...scene.pageSize };
  scene.fonts['noto-regular'] = BUILTIN_FONTS_V4['noto-regular'];
  scene.pages['page-1'].childIds = ['photo-layer', 'title'];
  scene.assets.photo = { mediaType: 'image/png', byteLength: assets.photo.length, width: 16, height: 16 };
  scene.elements['photo-layer'] = migratePosterElementToV4({ ...elementBase('Photo', 16, 16, 4, 4), type: 'image', assetId: 'photo', fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 } });
  scene.elements.title = migratePosterElementToV4({ ...elementBase('Verifier outline fixture', 24, 8, 24, 24), type: 'text', text: '字', fontId: 'noto-regular', fontSize: 8, fill: '#445566', lineHeight: 1, letterSpacing: 0, align: 'left', verticalAlign: 'top' });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#ffffff"/><defs><image id="photo" width="16" height="16" href="data:image/png;base64,${photo}"/></defs><g id="photo-layer"><use href="#photo" x="4" y="4"/></g><g id="poster:glyphs:title"><path d="M24 24h24v8H24z" fill="#445566"/></g></svg>`;
  return { png: Buffer.from(png, 'base64'), svg: Buffer.from(svg), scene, assets };
}

describe('premium, capacity and M4 export comparison in isolated offline browsers', () => {
  for (const type of [chromium, firefox, webkit]) {
    it(`${type.name()}: decodes local image bytes while retaining corruption, pixel and resource gates`, async () => {
      const browser = await type.launch({ headless: true, ...(type === firefox && process.platform === 'win32' ? { executablePath: await realpath(type.executablePath()) } : {}) });
      try {
        const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
        try {
          const requests: string[] = [], errors: string[] = [];
          await context.route('**/*', route => { requests.push(route.request().url()); return route.abort(); });
          const page = await context.newPage();
          page.on('pageerror', error => errors.push(error.message));
          page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
          await disableLocalFonts(page);
          await page.setContent('<!doctype html><html><body></body></html>');
          const input = await comparisonFixture(page);
          const compare = (png = input.png, svg = input.svg, assets = input.assets) => compareExports(page, png, svg, input.scene, 'title', assets);
          expect(await compare()).toEqual({ meanDelta: 0, titleMeanDelta: 0 });
          const lifecycle = new VerificationLifecycle(['fixture-capacity'], { pageErrors: errors, unexpectedConsole: errors });
          const capacity = await compareOfflineSvg(browser, input.svg, input.png, { scene: input.scene, assets: input.assets }, 'page-1', {
            lifecycle, role: 'fixture-capacity', errors, observe: target => {
              target.on('pageerror', error => errors.push(error.message));
              target.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
            },
          });
          expect(capacity).toMatchObject({ meanDelta: 0, headlineMeanDelta: 0, photoFrames: 1 });
          expect(lifecycle.errors).toEqual([]); expect(browser.contexts()).toHaveLength(1);
          const m4 = await page.evaluate(inspectM4ExportPixels, { png: input.png.toString('base64'), svg: input.svg.toString('base64'), width: 64, height: 64,
            textIds: ['poster:glyphs:title'], expectedOutlines: { 'poster:glyphs:title': ['M24 24h24v8H24z'] } });
          expect(m4).toMatchObject({ meanDelta: 0, textMeanDelta: 0, parseErrors: 0, outlines: [true], deviceFonts: 0 });
          expect(requests).toEqual([]); expect(errors).toEqual([]);

          await expect(compare(Buffer.from('invalid PNG'))).rejects.toThrow();
          await expect(compare(input.png, Buffer.from('<svg>broken'))).rejects.toThrow();
          const changed = (from: string, to: string) => Buffer.from(input.svg.toString().replace(from, to));
          await expect(compare(input.png, changed('width="64"', 'width="65"'))).rejects.toThrow(/dimensions/);
          await expect(compare(input.png, changed('fill="#ffffff"', 'fill="#000000"'))).rejects.toThrow(/full-page mean/);
          // A small title-only defect stays below the full-page budget but must fail the headline gate.
          await expect(compare(input.png, changed('#445566', '#4c5d6e'))).rejects.toThrow(/headline mean/);
          await expect(compare(input.png, input.svg, { photo: new Uint8Array([0]) })).rejects.toThrow(/exact bytes/);
          await expect(compare(input.png, changed('</svg>', '<use href="https://example.invalid/external.svg#shape"/></svg>'))).rejects.toThrow(/sibling files or remote resources/);
          expect(requests).toEqual([]);
        } finally { await context.close(); }
      } finally { await browser.close(); }
    }, 60000);
  }
});
