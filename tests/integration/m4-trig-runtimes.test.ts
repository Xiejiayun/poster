import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';
import { deterministicSinCos, MAX_DETERMINISTIC_ARC_ANGLE } from '../../packages/doctype-poster/src/text-layout/deterministic-trig.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const bits = (value: number): string => {
  const buffer = new ArrayBuffer(8), view = new DataView(buffer); view.setFloat64(0, value);
  return view.getUint32(0).toString(16).padStart(8, '0') + view.getUint32(4).toString(16).padStart(8, '0');
};

// Full font/layout evidence is recorded separately with the official WASM
// builders. This small gate continuously checks the actual regression root:
// native Math.sin/cos differ between supported Node and Chromium/workerd VMs.
it('uses identical arc sin/cos IEEE-754 values in Node, Chromium and workerd', async () => {
  const angles = [Number.MIN_VALUE, -Number.MIN_VALUE, 0, -15.99984, 200194.2666247487, MAX_DETERMINISTIC_ARC_ANGLE, -MAX_DETERMINISTIC_ARC_ANGLE];
  let state = 0x1234abcd;
  for (let i = 0; i < 2048; i++) { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; angles.push((state / 0x100000000 * 2 - 1) * MAX_DETERMINISTIC_ARC_ANGLE); }
  for (let i = -16; i <= 16; i++) for (const delta of [0, -1e-12, 1e-12]) angles.push(i * Math.PI / 2 + delta, i * Math.PI / 2 + Math.PI / 4 + delta);
  const expected = angles.map(angle => deterministicSinCos(angle).map(bits));
  const source = `
    import { deterministicSinCos } from './packages/doctype-poster/src/text-layout/deterministic-trig.ts';
    export function evaluate(angles) {
      const buffer = new ArrayBuffer(8), view = new DataView(buffer);
      return angles.map(angle => deterministicSinCos(angle).map(value => {
        view.setFloat64(0, value);
        return view.getUint32(0).toString(16).padStart(8, '0') + view.getUint32(4).toString(16).padStart(8, '0');
      }));
    }
    export default { async fetch(request) { return Response.json(evaluate(await request.json())); } };
    globalThis.__posterTrigEvaluate = evaluate;
  `;
  const bundled = await build({ stdin: { contents: source, resolveDir: root, loader: 'js' }, bundle: true, format: 'esm', platform: 'browser', write: false });
  const code = bundled.outputFiles[0]!.text;
  let worker: Miniflare | undefined, browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    worker = new Miniflare(convertV4MiniflareOptions({ modules: true, script: code, compatibilityDate: '2026-08-18', host: '127.0.0.1', port: 0 }));
    const response = await worker.dispatchFetch('http://arc-regression/', { method: 'POST', body: JSON.stringify(angles) });
    expect(response.status).toBe(200); expect(await response.json()).toEqual(expected);
    await worker.dispose(); worker = undefined;
    browser = await chromium.launch({ headless: true }); const page = await browser.newPage();
    await page.addScriptTag({ type: 'module', content: code });
    const actual = await page.evaluate(angles => (globalThis as typeof globalThis & { __posterTrigEvaluate: (values: number[]) => string[][] }).__posterTrigEvaluate(angles), angles);
    expect(actual).toEqual(expected);
  } finally { await worker?.dispose(); await browser?.close(); }
}, 60_000);
