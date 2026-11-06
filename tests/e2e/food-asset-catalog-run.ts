/** Focused real Host execution of the same food catalog case required by the matrix. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import { decodeSValue } from '@unidocs/svalue-codec';
import type { PosterSnapshot } from '@unidocs/doctype-poster';
import type { FoodAssetManifest } from '../../packages/view-poster/src/food-asset-pack.js';
import { startPosterStack } from '../../scripts/dev-local.ts';
import { assertSourcesUnchanged, fingerprintSources } from '../../scripts/verify.ts';
import { assertHostUnchanged, assertRuntimeUnchanged, captureRuntimeIdentity, fingerprintHost } from '../../scripts/provenance.ts';
import { VerificationLifecycle, observeOwnedContext, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';
import { browserProfile, browserProvenance, contextOptions, expectedHostCspConsole, launchProfile } from './browser-profiles.ts';
import { waitForSavedVersion } from './save-ui.ts';
import { runFoodAssetCatalogE2e } from './food-asset-catalog-e2e.ts';

const root = resolve(import.meta.dirname, '../..'), output = resolve(process.env.POSTER_E2E_OUTPUT ?? join(root, '.local/food-assets-focused'));
await mkdir(output, { recursive: true });
const source = await fingerprintSources(root), environment = { host: await fingerprintHost(root), runtime: await captureRuntimeIdentity(root) };
const diagnostics = { pageErrors: [] as string[], unexpectedConsole: [] as string[] };
const lifecycle = new VerificationLifecycle(['food-stack', 'food-browser', 'food-context'], diagnostics);
const profile = browserProfile(process.env.POSTER_BROWSER_ENGINE ?? 'chromium');
let stack: Awaited<ReturnType<typeof startPosterStack>>, browser: Browser, context: BrowserContext, page: Page;
let version = 0, stage = 'start', provenance: unknown;
const checks: { name: string; milliseconds: number }[] = [];
const legacyCatalogs: { schemaVersion: number; documentType: string; documentId: string; versionIdx: number; documentContractIdx: number; viewBundleId: string; manifestSha256: string; manifestStatus: number; assets: number; decodedThumbnails: number; cookieAuthorized: boolean }[] = [];
await runWithLifecycle({ lifecycle, business: async () => {
  stack = await startPosterStack({ output: join(output, 'stack'), portOffset: Number(process.env.POSTER_PORT_OFFSET ?? 2800), includeLegacyV1: true, includeLegacyV2: true, includeLegacyV3: true }); lifecycle.own('food-stack', () => stack.dispose());
  browser = await launchProfile(profile, environment, stack.registration); lifecycle.own('food-browser', () => browser.close());
  provenance = browserProvenance(browser, environment);
  context = await browser.newContext(contextOptions(browser)); lifecycle.own('food-context', () => context.close());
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
  async function legacyCatalogsThroughPortal(): Promise<void> {
    const manifestBytes = await readFile(join(root, 'packages/view-poster/assets/food-dining-v1/manifest.json'));
    const manifest = JSON.parse(manifestBytes.toString('utf8')) as FoodAssetManifest;
    const manifestSha256 = createHash('sha256').update(manifestBytes).digest('hex');
    assert.equal(manifestSha256, registration.foodCatalog?.manifestSha256);
    const legacyTypes = [registration.compatibleV1DocumentTypes, registration.compatibleV2DocumentTypes, registration.compatibleV3DocumentTypes];
    for (const [index, types] of legacyTypes.entries()) {
      const schemaVersion = index + 1, documentType = types?.[0];
      assert(documentType, `Food catalog acceptance requires an independently registered v${schemaVersion} type`);
      await page.goto(`${portal}/portal/`);
      await page.getByRole('button', { name: '新建文档', exact: true }).click();
      await page.getByLabel('名称', { exact: true }).fill(`Food catalog · legacy v${schemaVersion}`);
      await page.getByLabel('文档类型', { exact: true }).selectOption(documentType);
      // Capture the automatic Host RPC before creating the document. No direct
      // catalog fetch or injected View state can substitute for this UI request.
      const [response] = await Promise.all([
        page.waitForResponse(value => {
          const url = new URL(value.url());
          return url.origin === portal && url.pathname.endsWith('/catalog-assets') && url.searchParams.get('variant') === 'manifest';
        }, { timeout: 90000 }),
        (async () => {
          await page.getByRole('button', { name: '创建', exact: true }).click();
          await page.waitForURL(/#\/d\//);
          await editor.locator('[data-testid="poster-editor"][data-version="0"]').waitFor({ timeout: 90000 });
        })(),
      ]);
      const legacyDocumentId = decodeURIComponent(page.url().split('#/d/')[1]!.split('/')[0]!);
      const legacyBase = `${portal}/api/v1/tenants/${registration.tenantId}/documents/${legacyDocumentId}`;
      const authoritative = await page.evaluate(async ({ base, tenantBase }) => {
        const json = async <T>(url: string): Promise<T> => {
          const result = await fetch(url, { credentials: 'same-origin', redirect: 'error' });
          if (!result.ok) throw new Error('Legacy identity HTTP ' + result.status);
          return await result.json() as T;
        };
        const document = await json<{ documentType: string; currentVersionIdx: number }>(base);
        const version = await json<{ versionIdx: number; documentContractIdx: number }>(`${base}/versions/${document.currentVersionIdx}`);
        const bundle = await json<{ viewBundleId: string; supportedDocumentContractIdxs: number[] }>(`${tenantBase}/document-types/${encodeURIComponent(document.documentType)}/document-contracts/${version.documentContractIdx}/view`);
        const snapshot = await fetch(`${base}/versions/${version.versionIdx}/snapshot`, { credentials: 'same-origin', redirect: 'error' });
        if (!snapshot.ok) throw new Error('Legacy snapshot HTTP ' + snapshot.status);
        return { document, version, bundle, snapshot: Array.from(new Uint8Array(await snapshot.arrayBuffer())) };
      }, { base: legacyBase, tenantBase: `${portal}/api/v1/tenants/${registration.tenantId}` });
      assert.equal(authoritative.document.documentType, documentType);
      assert.equal(authoritative.document.currentVersionIdx, 0); assert.equal(authoritative.version.versionIdx, 0);
      assert.equal((decodeSValue(Uint8Array.from(authoritative.snapshot)) as unknown as PosterSnapshot).schemaVersion, schemaVersion);
      assert(authoritative.bundle.supportedDocumentContractIdxs.includes(authoritative.version.documentContractIdx));
      const url = new URL(response.url());
      assert.equal(url.pathname, new URL(`${legacyBase}/catalog-assets`).pathname);
      assert.deepEqual(Object.fromEntries(url.searchParams), { catalogId: manifest.id, variant: 'manifest', versionIdx: String(authoritative.version.versionIdx), viewBundleId: authoritative.bundle.viewBundleId });
      const headers = await response.request().allHeaders();
      assert(headers.cookie, 'The real Portal manifest request must carry its tenant session cookie');
      assert.equal(headers.authorization, undefined); assert.equal(response.request().frame(), page.mainFrame());
      assert.equal(response.status(), 200, `The registered v${schemaVersion} View must be approved for its own document type`);
      assert.equal(response.headers()['content-type'], 'application/json');
      assert.equal(response.headers()['x-unidocs-content-sha256'], manifestSha256);
      assert.equal(response.headers()['x-unidocs-catalog-manifest-sha256'], manifestSha256);
      assert.deepEqual(await response.body(), manifestBytes);
      assert.equal(await page.locator('iframe[title="当前版本 · 文档视图"]').getAttribute('sandbox'), 'allow-scripts');
      await editor.locator('.canvas-loading').waitFor({ state: 'hidden' }); assert.equal(await editor.locator('.canvas-error').count(), 0);
      await editor.getByRole('button', { name: '素材', exact: true }).click();
      await editor.getByRole('button', { name: '餐饮食品', exact: true }).click();
      const panel = editor.getByTestId('food-asset-panel');
      await panel.getByTestId('food-pack-status').waitFor({ timeout: 45000 });
      assert.equal(await panel.getByTestId('food-pack-status').innerText(), '243 张 · 48 摄影 · 195 透明');
      assert.equal(await panel.locator('input[type="file"]').count(), 0);
      const cards = panel.locator('.food-asset-card'); assert.equal(await cards.count(), 24);
      for (const [at, card] of (await cards.all()).entries()) {
        const resource = manifest.assets[at]; assert.equal(await card.getAttribute('data-testid'), `food-asset-${resource.id}`);
        const image = card.locator('img'); await image.waitFor({ timeout: 45000 });
        const dimensions = await image.evaluate(async element => { const image = element as HTMLImageElement; await image.decode(); return [image.naturalWidth, image.naturalHeight]; });
        assert.deepEqual(dimensions, [resource.thumbnail.width, resource.thumbnail.height]);
      }
      assert.equal(await panel.getByRole('alert').count(), 0);
      assert.equal(await panel.getByRole('button', { name: /^重试餐饮预览/ }).count(), 0);
      assert.deepEqual(diagnostics, { pageErrors: [], unexpectedConsole: [] });
      await panel.locator('h3').scrollIntoViewIfNeeded();
      await page.locator('iframe[title="当前版本 · 文档视图"]').screenshot({ path: join(output, 'food-assets', `catalog-legacy-v${schemaVersion}.png`) });
      legacyCatalogs.push({ schemaVersion, documentType, documentId: legacyDocumentId, versionIdx: authoritative.version.versionIdx, documentContractIdx: authoritative.version.documentContractIdx,
        viewBundleId: authoritative.bundle.viewBundleId, manifestSha256, manifestStatus: response.status(), assets: manifest.assets.length, decodedThumbnails: 24, cookieAuthorized: true });
    }
    assert.deepEqual(legacyCatalogs.map(item => item.schemaVersion), [1, 2, 3]);
    await writeFile(join(output, 'food-assets', 'legacy-catalogs.json'), JSON.stringify({ passed: true, observations: legacyCatalogs }, null, 2) + '\n');
  }
  await runFoodAssetCatalogE2e({ page, editor, output, snapshot,
    async save() { await editor.getByTestId('save-version').click(); await waitForSavedVersion(editor, ++version); },
    async download(format, name = 'food') {
      await editor.getByLabel('导出格式', { exact: true }).selectOption(format);
      const pending = page.waitForEvent('download', { timeout: 45000 }); await editor.getByTestId('export').click();
      const result = await pending, path = join(output, `${name}.${format === 'jpeg' ? 'jpg' : format}`); await result.saveAs(path); return { path, bytes: await readFile(path) };
    },
    async selectLayer(id) { await editor.getByRole('button', { name: '图层', exact: true }).click(); await editor.getByTestId(`layer-${id}`).click(); },
    async reload() { await page.reload(); await editor.locator(`[data-testid="poster-editor"][data-version="${version}"]`).waitFor({ timeout: 90000 }); },
    async check(name, run) { stage = name; const started = Date.now(); await run(); await legacyCatalogsThroughPortal(); checks.push({ name, milliseconds: Date.now() - started }); console.log(`PASS ${name}`); },
  });
  await assertSourcesUnchanged(root, source); await assertHostUnchanged(root, environment.host); await assertRuntimeUnchanged(root, environment.runtime);
}, failureArtifacts: async () => {
  if (page && !page.isClosed()) await page.locator('iframe[title="当前版本 · 文档视图"]').screenshot({ path: join(output, 'failure-editor.png') });
}, publish: async evidence => {
  await writeFile(join(output, 'report.json'), JSON.stringify({ passed: evidence.outcome === 'complete', stage, source, provenance, checks, legacyCatalogs, lifecycle: evidence }, null, 2) + '\n');
} });
