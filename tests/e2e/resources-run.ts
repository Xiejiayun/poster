/** Focused real-Host diagnosis. The full merge gate remains pnpm verify. */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { type Browser, type BrowserContext, type Page } from 'playwright';
import { browserProfile, contextOptions, launchProfile } from './browser-profiles.ts';
import { startPosterStack } from '../../scripts/dev-local.ts';
import { fingerprintSources, assertSourcesUnchanged } from '../../scripts/verify.ts';
import { fingerprintHost, assertHostUnchanged, captureRuntimeIdentity } from '../../scripts/provenance.ts';
import { runResourcesE2e } from './resources-e2e.ts';

const root = resolve(import.meta.dirname, '../..');
const output = resolve(process.env.POSTER_E2E_OUTPUT ?? join(root, '.local/resources-focused'));
await mkdir(output, { recursive: true });
const source = await fingerprintSources(root), host = await fingerprintHost(root), runtime = await captureRuntimeIdentity(root);
const checks: { name: string; milliseconds: number }[] = [], errors: string[] = [];
let stack: Awaited<ReturnType<typeof startPosterStack>> | undefined, browser: Browser | undefined, context: BrowserContext | undefined, page: Page | undefined;
let stage = 'start';
try {
  stack = await startPosterStack({ output: join(output, 'stack'), portOffset: Number(process.env.POSTER_PORT_OFFSET ?? 6200) });
  browser = await launchProfile(browserProfile(), { host, runtime }, stack.registration);
  context = await browser.newContext(contextOptions(browser));
  await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
  page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  // The scenario module owns its fresh cookie-only contexts and intentional fault diagnostics.
  await runResourcesE2e({ page, registration: stack.registration, output, async check(name, run) {
    stage = name; const started = Date.now(); await run(); checks.push({ name, milliseconds: Date.now() - started }); console.log(`PASS ${name}`);
  } });
  assert.deepEqual(errors, []); await assertSourcesUnchanged(root, source); await assertHostUnchanged(root, host);
  await writeFile(join(output, 'report.json'), JSON.stringify({ passed: true, source, host, runtime, browser: browser.version(), checks, errors }, null, 2));
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png'), fullPage: true }).catch(() => undefined);
  const frames = await Promise.all((page?.frames() ?? []).map(async frame => ({ url: frame.url(), text: await frame.locator('body').innerText({ timeout: 3000 }).catch(() => '<unavailable>') })));
  await writeFile(join(output, 'report.json'), JSON.stringify({ passed: false, stage, error: String(error), source, host, runtime, checks, errors, frames }, null, 2)); throw error;
} finally {
  try { await context?.tracing.stop({ path: join(output, 'trace.zip') }); }
  finally { try { await context?.close(); await browser?.close(); } finally { await stack?.dispose(); } }
}
