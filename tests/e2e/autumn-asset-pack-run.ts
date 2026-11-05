/** Focused real Host execution of the same autumn case required by the matrix. */
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import { decodeSValue } from '@unidocs/svalue-codec';
import type { PosterSnapshot } from '@unidocs/doctype-poster';
import { startPosterStack } from '../../scripts/dev-local.ts';
import { assertSourcesUnchanged, fingerprintSources } from '../../scripts/verify.ts';
import { assertHostUnchanged, assertRuntimeUnchanged, captureRuntimeIdentity, fingerprintHost } from '../../scripts/provenance.ts';
import { VerificationLifecycle, observeOwnedContext, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';
import { browserProfile, browserProvenance, contextOptions, expectedHostCspConsole, launchProfile } from './browser-profiles.ts';
import { waitForSavedVersion } from './save-ui.ts';
import { runAutumnAssetPackE2e } from './autumn-asset-pack-e2e.ts';

const root = resolve(import.meta.dirname, '../..'), output = resolve(process.env.POSTER_E2E_OUTPUT ?? join(root, '.local/autumn-assets-focused'));
await mkdir(output, { recursive: true });
const source = await fingerprintSources(root), environment = { host: await fingerprintHost(root), runtime: await captureRuntimeIdentity(root) };
const diagnostics = { pageErrors: [] as string[], unexpectedConsole: [] as string[] };
const lifecycle = new VerificationLifecycle(['autumn-stack', 'autumn-browser', 'autumn-context'], diagnostics);
const profile = browserProfile(process.env.POSTER_BROWSER_ENGINE ?? 'chromium');
let stack: Awaited<ReturnType<typeof startPosterStack>>, browser: Browser, context: BrowserContext, page: Page;
let version = 0, stage = 'start', provenance: unknown;
const checks: { name: string; milliseconds: number }[] = [];
await runWithLifecycle({ lifecycle, business: async () => {
  stack = await startPosterStack({ output: join(output, 'stack'), portOffset: Number(process.env.POSTER_PORT_OFFSET ?? 2600) }); lifecycle.own('autumn-stack', () => stack.dispose());
  browser = await launchProfile(profile, environment, stack.registration); lifecycle.own('autumn-browser', () => browser.close());
  provenance = browserProvenance(browser, environment);
  context = await browser.newContext(contextOptions(browser)); lifecycle.own('autumn-context', () => context.close());
  observeOwnedContext(context, target => {
    target.on('pageerror', error => diagnostics.pageErrors.push(error.message));
    target.on('console', message => {
      if (message.type() === 'error' && !expectedHostCspConsole(profile.engine, message.text(), message.location().url, stack.registration.urls.portal)) diagnostics.unexpectedConsole.push(message.text());
    });
  });
  page = await context.newPage();
  const registration = stack.registration, portal = registration.urls.portal, documentId = registration.documentId;
  const base = `${portal}/api/v1/tenants/${registration.tenantId}/documents/${documentId}`;
  await page.goto(`${portal}/portal/#/d/${documentId}`);
  const editor = page.frameLocator('iframe[title="当前版本 · 文档视图"]');
  await editor.locator('[data-testid="poster-editor"][data-version="0"]').waitFor({ timeout: 90000 });
  assert.equal(await page.locator('iframe[title="当前版本 · 文档视图"]').getAttribute('sandbox'), 'allow-scripts');
  async function snapshot(): Promise<PosterSnapshot> {
    const data = await page.evaluate(async url => { const response = await fetch(url); if (!response.ok) throw new Error('Snapshot HTTP ' + response.status); return Array.from(new Uint8Array(await response.arrayBuffer())); }, `${base}/versions/${version}/snapshot`);
    return decodeSValue(Uint8Array.from(data)) as unknown as PosterSnapshot;
  }
  await runAutumnAssetPackE2e({ page, editor, output, snapshot,
    async save() { await editor.getByTestId('save-version').click(); await waitForSavedVersion(editor, ++version); },
    async download(format, name = 'autumn') {
      await editor.getByLabel('导出格式', { exact: true }).selectOption(format);
      const pending = page.waitForEvent('download', { timeout: 45000 }); await editor.getByTestId('export').click();
      const result = await pending, path = join(output, `${name}.${format === 'jpeg' ? 'jpg' : format}`); await result.saveAs(path); return { path, bytes: await readFile(path) };
    },
    async selectLayer(id) { await editor.getByRole('button', { name: '图层', exact: true }).click(); await editor.getByTestId(`layer-${id}`).click(); },
    async reload() { await page.reload(); await editor.locator(`[data-testid="poster-editor"][data-version="${version}"]`).waitFor({ timeout: 90000 }); },
    async check(name, run) { stage = name; const started = Date.now(); await run(); checks.push({ name, milliseconds: Date.now() - started }); console.log(`PASS ${name}`); },
  });
  await assertSourcesUnchanged(root, source); await assertHostUnchanged(root, environment.host); await assertRuntimeUnchanged(root, environment.runtime);
}, failureArtifacts: async () => {
  if (page && !page.isClosed()) await page.locator('iframe[title="当前版本 · 文档视图"]').screenshot({ path: join(output, 'failure-editor.png') });
}, publish: async evidence => {
  await writeFile(join(output, 'report.json'), JSON.stringify({ passed: evidence.outcome === 'complete', stage, source, provenance, checks, lifecycle: evidence }, null, 2) + '\n');
} });
