import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { applyOperations, elementBase, initialPosterScene, type BlendMode, type Paint, type PosterDraftSceneV4, type ShapeElementV4 } from '../../packages/doctype-poster/src/index.js';

const modes: BlendMode[] = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten'];
const shape = (fill: Paint, blendMode: BlendMode = 'normal', kind: ShapeElementV4['kind'] = 'rect'): ShapeElementV4 => ({ ...elementBase('Paint sample', 160, 100, 20, 20), type: 'shape', kind, fill, blendMode, stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 });
const sceneWith = (element: ShapeElementV4): PosterDraftSceneV4 => applyOperations(initialPosterScene(4), [
  { type: 'resizePages', pageIds: ['page-1'], width: 200, height: 140, fit: 'none' },
  { type: 'setBackground', pageId: 'page-1', background: '#40a0c0' },
  { type: 'addElement', pageId: 'page-1', elementId: 'item', element },
]);

describe('v4 actual Canvas/SVG paints and strict editable SVG import', () => {
  let browser: Browser | undefined, server: Server | undefined, page: Page;
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    const built = await build({ absWorkingDir: root, stdin: { contents: `import * as render from './packages/view-poster/src/render.ts'; import * as vector from './packages/view-poster/src/vector-export.ts'; import * as svg from './packages/view-poster/src/svg-path-import.ts'; window.m4 = {...render,...vector,...svg};`, resolveDir: root, sourcefile: 'm4-paint-test.ts' }, bundle: true, write: false, platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    server = createServer((request, response) => {
      if (request.url === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><script type="module" src="/test.js"></script>'); }
      else if (request.url === '/test.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(built.outputFiles[0].contents); }
      else { response.statusCode = 404; response.end(); }
    });
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
    browser = await chromium.launch({ headless: true }); page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`);
    await page.waitForFunction(() => !!(window as any).m4);
  }, 60000);
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server!.close(() => done())); });

  async function pixels(scene: PosterDraftSceneV4, points: number[][]) {
    return page.evaluate(async ({ scene, points }) => {
      const api = (window as any).m4, output = [];
      for (const [bytes, type] of [[await api.exportRaster(scene, {}, 'png', 1, 'page-1'), 'image/png'], [await api.exportSvg(scene, {}, 'page-1'), 'image/svg+xml']] as const) {
        const url = URL.createObjectURL(new Blob([bytes], { type })), image = new Image();
        try { image.src = url; await image.decode(); const canvas = document.createElement('canvas'); canvas.width = 200; canvas.height = 140; const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); output.push(points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data])); }
        finally { URL.revokeObjectURL(url); }
      }
      return output;
    }, { scene, points });
  }
  const near = (a: number[], b: number[], tolerance = 2) => a.forEach((value, i) => expect(Math.abs(value - b[i]), JSON.stringify({ actual: a, expected: b })).toBeLessThanOrEqual(tolerance));

  it.each(modes)('renders %s with real compositing in both outputs, including nested groups', async mode => {
    const scene = applyOperations(sceneWith(shape('#c04080', mode)), [{ type: 'groupElements', elementIds: ['item'], groupId: 'group' }]);
    const samples = await pixels(scene, [[100, 70]]), source = [192, 64, 128], backdrop = [64, 160, 192];
    const expected = source.map((s, i) => {
      const b = backdrop[i];
      if (mode === 'multiply') return Math.round(s * b / 255);
      if (mode === 'screen') return Math.round(255 - (255 - s) * (255 - b) / 255);
      if (mode === 'overlay') return Math.round(b < 128 ? 2 * s * b / 255 : 255 - 2 * (255 - s) * (255 - b) / 255);
      if (mode === 'darken') return Math.min(s, b); if (mode === 'lighten') return Math.max(s, b); return s;
    });
    near(samples[0][0], [...expected, 255]); near(samples[1][0], [...expected, 255]); near(samples[0][0], samples[1][0], 1);
  });
  it.each(['rect', 'ellipse'] as const)('uses the entire %s frame for linear gradients despite shape-local origins', async kind => {
    const fill: Paint = { kind: 'linear', from: [0, 0], to: [1, 0], stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] };
    const samples = await pixels(sceneWith(shape(fill, 'normal', kind)), [[40, 70], [100, 70], [160, 70]]);
    samples[0].forEach((value, i) => near(value, samples[1][i], 1));
    near(samples[0][0], [222, 0, 33, 255]); near(samples[0][1], [127, 0, 128, 255]); near(samples[0][2], [31, 0, 224, 255]);
  });
  it('renders radial stroke on a Bezier path in the owning frame and preserves stroke interior pixels', async () => {
    const scene = sceneWith(shape('#ffffff'));
    scene.elements.item = { ...elementBase('Curve', 160, 100, 20, 20), type: 'path', blendMode: 'normal', geometry: { kind: 'bezier', subpaths: [{ closed: false, nodes: [{ anchor: [10, 50], out: [50, 50], mode: 'corner' }, { anchor: [150, 50], in: [100, 50], mode: 'corner' }] }] }, fill: 'transparent', stroke: { kind: 'radial', center: [.5, .5], radius: .8, stops: [{ offset: 0, color: '#ffffff' }, { offset: 1, color: '#000000' }] }, strokeWidth: 12, fillRule: 'nonzero', lineCap: 'butt', lineJoin: 'miter', miterLimit: 4 };
    const samples = await pixels(scene, [[50, 70], [100, 70], [150, 70]]);
    samples[0].forEach((value, i) => near(value, samples[1][i], 1));
    expect(samples[0][1][0]).toBeGreaterThan(250); expect(samples[0][0][0]).toBeLessThan(110); expect(samples[0][2][0]).toBeLessThan(110);
  });
  it('uses the page frame for background gradients', async () => {
    const scene = sceneWith(shape('transparent'));
    scene.pages['page-1'].background = { kind: 'radial', center: [.5, .5], radius: .5, stops: [{ offset: 0, color: '#ffffff' }, { offset: 1, color: '#000000' }] };
    const samples = await pixels(scene, [[100, 70], [100, 10], [10, 70]]);
    samples[0].forEach((value, i) => near(value, samples[1][i], 1)); expect(samples[0][2][0]).toBe(0);
  });
  it('imports only explicit editable paths, retaining affine geometry and exact quadratic conversion', async () => {
    const result = await page.evaluate(() => (window as any).m4.importEditableSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" width="200" height="100"><g transform="translate(10 5)" fill="#ff0000"><path d="M0 0 Q30 60 60 0 T100 0" stroke="#000000" stroke-width="2"/></g></svg>'));
    expect(result).toHaveLength(1); expect(result[0].geometry.kind).toBe('bezier'); expect(result[0].fill).toBe('#ff0000'); expect(result[0].transform.slice(0, 4)).toEqual([2, 0, 0, 2]); expect(JSON.stringify(result)).not.toContain('Q30');
  });
  it.each(['<text>Hello</text>', '<image href="https://example.com/image.png"/>', '<path d="M0 0L10 10" style="fill:red"/>', '<path d="M0 0L10 10" filter="url(#f)"/>', '<g opacity=".5"><path d="M0 0L10 10"/></g>', '<path d="M0 0A10 10 0 0 0 10 10"/>', '<path d="M,0 0 L10 10"/>'])('rejects unsupported SVG without partial imported results: %s', async contents => {
    expect(await page.evaluate(contents => { try { (window as any).m4.importEditableSvg(`<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L1 1"/>${contents}</svg>`); return false; } catch { return true; } }, contents)).toBe(true);
  });
});
