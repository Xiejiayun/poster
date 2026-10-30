import { browserProfile, browserProvenance, launchProfile, expectedHostCspConsole, expectedHttpConsole, contextOptions, type BrowserProfile, type RunIdentity } from './browser-profiles.ts';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type Page, type BrowserContext, type ConsoleMessage } from 'playwright';
import { unzipSync } from 'fflate';
import { collectSBlobRefs, decodeSValue } from '@unidocs/svalue-codec';
import { effectivePageSize, exportNativePoster, importNativePoster, instantiateTemplate, PREMIUM_TEMPLATE_SETS, type PosterSnapshot, type TextElementV4 as TextElement, type ImageElement } from '@unidocs/doctype-poster';
import { openRichText, finishRichText, replaceSelectedText, readSelectedText } from './text-ui.ts';
import { confirmSinglePdfDownload, finishSinglePdfDownload } from './pdf-ui.ts';
import { waitForSavedVersion } from './save-ui.ts';
import { inspectPdf, renderPdf } from '../pdf/runtime.ts';
import { startPosterStack, type PosterRegistration } from '../../scripts/dev-local.ts';
import { POSTER_TEMPLATES } from '../../packages/doctype-poster/src/template.ts';
import { SVG_RESOURCES } from '../../packages/view-poster/src/library.ts';
import { runEditableComponentsE2e } from './editable-components-e2e.ts';
import { runViewportCameraE2e } from './viewport-camera-e2e.ts';
import { runTemplateSetsE2e } from './template-sets-e2e.ts';
import { runPremiumTemplatesE2e } from './premium-templates-e2e.ts';
import { runPremiumSetsE2e } from './premium-sets-e2e.ts';
import { runDiagnosticsE2e } from './diagnostics-e2e.ts';
import { runMigrationE2e } from './migration-e2e.ts';
import { runM3MigrationE2e } from './m3-migration-e2e.ts';
import { runM3ResizeE2e } from './m3-resize-e2e.ts';
import { runM4DesignE2e } from './m4-design-e2e.ts';
import { runM4MigrationE2e } from './m4-migration-e2e.ts';
import { runM5PrintExportE2e } from './m5-print-export-e2e.ts';
import { runM5PdfRpcE2e } from './m5-pdf-rpc-e2e.ts';
import { runM5PdfBatchesE2e } from './m5-pdf-batches-e2e.ts';
import { runM6MergeChecks } from './m6-merge-e2e.ts';
import { runM6MergeBoundaryChecks } from './m6-merge-boundaries-e2e.ts';
import { runM6HostChecks } from './m6-host-checks.ts';
import { runM6AgentHandoffChecks } from './m6-agent-handoff-e2e.ts';
import { createM6AgentModelFixture, type M6AgentModelFixture } from './m6-agent-model-fixture.ts';
import { runCapacityE2e } from './capacity-e2e.ts';
import { runResourcesE2e } from './resources-e2e.ts';
import { assertHostUnchanged, assertRuntimeUnchanged, captureRuntimeIdentity, fingerprintHost, type BrowserProvenance, type HostFingerprint, type RuntimeIdentity } from '../../scripts/provenance.ts';
import photoManifest from '../../packages/view-poster/assets/photos/manifest.json' with { type: 'json' };
import businessStages from './required-business-stages.json' with { type: 'json' };
import { runM7KeyboardE2e } from './m7-keyboard-e2e.ts';
import { beginSyntheticComposition } from './synthetic-composition.ts';
import { diagnosticTime, sanitizeDiagnosticText } from './m6-private-diagnostics.ts';
import { DESKTOP_RESOURCES, MATRIX_ENGINE_RESOURCES, VerificationLifecycle, observeOwnedContext, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const iframe = 'iframe[title="当前版本 · 文档视图"]';
interface Check { name: string; milliseconds: number }

export async function runBrowserE2e(registration: PosterRegistration, output: string, identity: { host: HostFingerprint; runtime: RuntimeIdentity }, fixture: M6AgentModelFixture, profile: BrowserProfile = browserProfile(), execution?: RunIdentity): Promise<void> {
  assert.equal(registration.modelMode, 'local-test-fixture', 'Full E2E requires its explicitly owned local model fixture');
  assert.equal(registration.modelConfigured, false, 'A local model fixture must not be reported as external model configuration');
  assert.equal(registration.localModelFixture?.model, fixture.model);
  await mkdir(output, { recursive: true });
  await mkdir(`${output}-private`, { recursive: true });
  await writeFile(join(output, 'report.json'), JSON.stringify({ passed: false, status: 'running', startedAt: new Date().toISOString() }, null, 2) + '\n');
  let browser!: Awaited<ReturnType<typeof launchProfile>>, context!: BrowserContext, page!: Page, provenance!: BrowserProvenance;
  let documentId = '', version = 0, stage = 'create', rivalContext: BrowserContext | undefined;
  type Observation = ReturnType<typeof diagnosticTime> & { observedStage: string; contextOrdinal: number; pageOrdinal: number; urlSha256: string };
  const failures: string[] = [], consoleDiagnostics: (Observation & { text: string; url: string; attribution: string })[] = [], checks: Check[] = [];
  const finalDiagnostics = { pageErrors: [] as string[], unexpectedConsole: [] as string[] };
  const lifecycle = new VerificationLifecycle(DESKTOP_RESOURCES, finalDiagnostics);
  const pageErrorDiagnostics: (Observation & { text: string; urlSource: 'page-url-at-observation' })[] = [];
  const requestFailedDiagnostics: (Observation & { method: string; resourceType: string; errorText: string | null })[] = [];
  const contextOrdinals = new WeakMap<BrowserContext, number>(), pageOrdinals = new WeakMap<Page, number>();
  let contextSequence = 0, pageSequence = 0;
  const observation = (target: Page, url: string): Observation => ({
    ...diagnosticTime(), observedStage: stage,
    contextOrdinal: contextOrdinals.get(target.context())!, pageOrdinal: pageOrdinals.get(target)!,
    // Hash the exact event URL bytes; no normalization or replacement by page.url().
    urlSha256: createHash('sha256').update(url, 'utf8').digest('hex'),
  });
  let expectedDeniedUrl: string | undefined, expectedRivalConflictUrl: string | undefined, rivalPage: Page | undefined;
  const recordConsole = (target: Page, message: ConsoleMessage) => {
    if (message.type() !== 'error') return;
    const text = message.text(), url = message.location().url;
    const observed = observation(target, url);
    const baseline = expectedHostCspConsole(profile.engine, text, url, registration.urls.portal);
    const denied = url === expectedDeniedUrl && expectedHttpConsole(profile.engine, text, 401);
    const rivalConflict = target === rivalPage && url === expectedRivalConflictUrl && expectedHttpConsole(profile.engine, text, 409);
    const attribution = baseline ? 'existing UniDocs portal CSP eval probe' : denied ? 'intentional anonymous-read denial' : rivalConflict ? 'intentional stale-base Platform CAS rejection' : 'unexpected';
    consoleDiagnostics.push({ ...observed, text, url, attribution });
    if (attribution === 'unexpected') { failures.push(`Console: ${text} (${url})`); finalDiagnostics.unexpectedConsole.push(text); }
  };
  const observePage = (target: Page) => {
    if (pageOrdinals.has(target)) return;
    const targetContext = target.context();
    if (!contextOrdinals.has(targetContext)) contextOrdinals.set(targetContext, ++contextSequence);
    pageOrdinals.set(target, ++pageSequence);
    target.on('pageerror', error => {
      failures.push(error.message);
      finalDiagnostics.pageErrors.push(error.message);
      pageErrorDiagnostics.push({ ...observation(target, target.url()), text: sanitizeDiagnosticText(error.message), urlSource: 'page-url-at-observation' });
    });
    target.on('console', message => recordConsole(target, message));
    target.on('requestfailed', request => {
      const observed = observation(target, request.url()), failure = request.failure();
      // Record all failures, including normal navigation/close aborts. This adds no acceptance gate or exception.
      requestFailedDiagnostics.push({ ...observed, method: request.method(), resourceType: request.resourceType(), errorText: failure ? sanitizeDiagnosticText(failure.errorText) : null });
    });
  };
  const ownedContext = async (role: string, options: Parameters<typeof browser.newContext>[0]) => {
    const value = await browser.newContext(options); lifecycle.own(role, () => value.close());
    observeOwnedContext(value, observePage); return value;
  };
  const ownedPage = async (role: string, owner = context) => {
    const value = await owner.newPage(); lifecycle.own(role, () => value.close()); return value;
  };
  const portal = registration.urls.portal, base = `${portal}/api/v1/tenants/${registration.tenantId}`;
  const editor = (target = page) => target.frameLocator(iframe);
  const start = Date.now();
  async function check(name: string, work: () => Promise<void>) {
    stage = name; const at = Date.now(); await work();
    // Apply the same final gate at a completed business-stage boundary, before recording a pass.
    assert.deepEqual(failures, [], 'No browser JavaScript exceptions');
    checks.push({ name, milliseconds: Date.now() - at });
    console.log(`PASS ${name}`);
  }
  async function json(path: string, target = page): Promise<Record<string, any>> {
    return target.evaluate(async url => { const response = await fetch(url); if (!response.ok) throw new Error(`Read HTTP ${response.status}`); return response.json(); }, base + path);
  }
  async function snapshot(at = version): Promise<PosterSnapshot> {
    const bytes = Uint8Array.from(await page.evaluate(async url => { const response = await fetch(url); if (!response.ok) throw new Error(`Snapshot HTTP ${response.status}`); return Array.from(new Uint8Array(await response.arrayBuffer())); }, `${base}/documents/${documentId}/versions/${at}/snapshot`));
    return decodeSValue(bytes) as unknown as PosterSnapshot;
  }
  async function ready(at: number, target = page) {
    await editor(target).locator(`[data-testid="poster-editor"][data-version="${at}"]`).waitFor({ timeout: 90000 });
    await editor(target).locator('canvas').first().waitFor({ timeout: 90000 });
  }
  async function selectLayer(id: string, target = page) {
    await editor(target).getByRole('button', { name: '图层', exact: true }).click();
    await editor(target).getByTestId(`layer-${id}`).click();
  }
  async function dragAt(x: number, y: number, dx: number, dy: number) {
    const bounds = await editor().locator('.page-wrap').boundingBox(); assert(bounds);
    const scale = bounds.width / 1080;
    await page.mouse.move(bounds.x + x * scale, bounds.y + y * scale);
    await page.mouse.down(); await page.mouse.move(bounds.x + (x + dx) * scale, bounds.y + (y + dy) * scale, { steps: 12 }); await page.mouse.up();
  }
  async function save(target = page, expected = version + 1) {
    await editor(target).getByTestId('save-version').click(); await waitForSavedVersion(editor(target), expected);
    assert.equal((await json(`/documents/${documentId}`, target)).currentVersionIdx, expected);
    if (target === page) version = expected;
  }
  async function download(format: 'png' | 'jpeg' | 'poster' | 'svg' | 'pdf', name = 'poster', target = page, view = editor(target)) {
    await view.getByLabel('导出格式', { exact: true }).selectOption(format);
    const pending = target.waitForEvent('download', { timeout: format === 'pdf' ? 120000 : 45000 });
    await view.getByTestId('export').click();
    if (format === 'pdf') await confirmSinglePdfDownload(view);
    const value = await pending, path = join(output, `${name}.${format === 'jpeg' ? 'jpg' : format}`);
    await value.saveAs(path); const bytes = await readFile(path); assert(bytes.length > 100, 'Export must contain content');
    if (format === 'pdf') await finishSinglePdfDownload(view);
    return { bytes, path };
  }
  const m5Evidence: Record<string, { bytes: number; sha256: string }> = {}, m6Evidence: Record<string, { bytes: number; sha256: string }> = {}, m7Evidence: Record<string, { bytes: number; sha256: string }> = {};
  await runWithLifecycle({ lifecycle, business: async () => {
    browser = await launchProfile(profile, identity, registration); lifecycle.own('desktop-browser', () => browser.close());
    provenance = browserProvenance(browser, identity);
    context = await ownedContext('desktop-context', contextOptions(browser));
    await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    lifecycle.own('desktop-trace', () => context.tracing.stop({ path: join(`${output}-private`, 'trace.zip') }));
    page = await context.newPage();
    await check('Create Poster from the real tenant catalog', async () => {
      await page.goto(`${portal}/portal/`);
      await page.getByRole('button', { name: '新建文档', exact: true }).click();
      await page.getByLabel('名称', { exact: true }).fill('Poster E2E · 秋日创意市集');
      await page.getByLabel('文档类型', { exact: true }).selectOption(registration.documentType);
      await page.getByRole('button', { name: '创建', exact: true }).click();
      await page.waitForURL(/#\/d\//); documentId = decodeURIComponent(page.url().split('#/d/')[1]!.split('/')[0]!);
      await ready(0); assert.equal(Object.keys((await snapshot()).elements).length, 0);
      const sandbox = await page.locator(iframe).getAttribute('sandbox'); assert.equal(sandbox, 'allow-scripts');
      const frame = await (await page.locator(iframe).elementHandle())!.contentFrame();
      assert.equal(await frame!.evaluate(() => window.origin), 'null', 'Registered View must use opaque origin');
    });
    const clipboardSource = await ownedPage('desktop-clipboard-source-page'), clipboardTarget = await ownedPage('desktop-clipboard-target-page');
    let clipboardTargetId = '', clipboardTargetVersion = 0, clipboardTextId = '';
    const clipboardObservations: Record<string, unknown>[] = [];
    async function createClipboardDocument(target: Page, name: string) {
      await target.bringToFront(); await target.goto(`${portal}/portal/`);
      await target.getByRole('button', { name: '新建文档', exact: true }).click();
      await target.getByLabel('名称', { exact: true }).fill(name);
      await target.getByLabel('文档类型', { exact: true }).selectOption(registration.documentType);
      await target.getByRole('button', { name: '创建', exact: true }).click();
      await target.waitForURL(/#\/d\//); await ready(0, target);
      assert.equal(await target.locator(iframe).getAttribute('sandbox'), 'allow-scripts');
      return decodeURIComponent(target.url().split('#/d/')[1]!.split('/')[0]!);
    }
    async function clipboardSnapshot(target: Page, id: string, at: number): Promise<PosterSnapshot> {
      const bytes = Uint8Array.from(await target.evaluate(async url => {
        const response = await fetch(url); if (!response.ok) throw new Error(`Clipboard snapshot HTTP ${response.status}`);
        return Array.from(new Uint8Array(await response.arrayBuffer()));
      }, `${base}/documents/${id}/versions/${at}/snapshot`));
      return decodeSValue(bytes) as unknown as PosterSnapshot;
    }
    async function clipboardSave(target: Page, id: string, at: number) {
      await editor(target).getByTestId('save-version').click(); await waitForSavedVersion(editor(target), at);
      assert.equal((await json(`/documents/${id}`, target)).currentVersionIdx, at);
    }
    try {
      await check('Native browser clipboard copies editable text and photos from all three premium sets into another Host project', async () => {
        clipboardTargetId = await createClipboardDocument(clipboardTarget, '跨项目粘贴 · 目标项目');
        const destination = editor(clipboardTarget);
        await destination.getByRole('region', { name: '设计画布工作区', exact: true }).press('t');
        await replaceSelectedText(destination, '目标项目原有文字');
        await clipboardSave(clipboardTarget, clipboardTargetId, ++clipboardTargetVersion);
        for (const template of PREMIUM_TEMPLATE_SETS) {
          const sourceId = await createClipboardDocument(clipboardSource, `跨项目复制 · ${template.name}`), source = editor(clipboardSource);
          await source.getByRole('button', { name: '多页套装', exact: true }).click();
          await source.getByLabel('搜索模板', { exact: true }).fill(template.name);
          const card = source.getByTestId(`template-${template.id}`);
          await card.locator('img.page-preview').waitFor({ timeout: 45000 }); await card.click();
          await source.getByTestId('template-insert-all').click();
          await source.locator('.page-tabs:has(.page-tab:nth-child(6))').waitFor();
          await clipboardSave(clipboardSource, sourceId, 1);
          const original = await clipboardSnapshot(clipboardSource, sourceId, 1), rootIds = original.pages[original.pageOrder[0]].childIds;
          const sourceTextId = rootIds.find(id => original.elements[id].type === 'text')!, sourceImageId = rootIds.find(id => original.elements[id].type === 'image')!;
          assert(sourceTextId && sourceImageId, 'Each six-page cover must have independent text and a real photo');
          const sourceText = original.elements[sourceTextId] as TextElement, sourceImage = original.elements[sourceImageId] as ImageElement;
          const sourceNative = await importNativePoster((await download('poster', `clipboard-source-${template.id}`, clipboardSource)).bytes);
          const before = await clipboardSnapshot(clipboardTarget, clipboardTargetId, clipboardTargetVersion), beforeCount = Object.keys(before.elements).length;
          await selectLayer(sourceTextId, clipboardSource);
          await source.getByTestId(`layer-${sourceImageId}`).click({ modifiers: ['Shift'] });
          await source.getByRole('region', { name: '设计画布工作区', exact: true }).press('Control+c');
          await source.getByRole('status').filter({ hasText: '已复制，可粘贴到其他项目' }).waitFor();
          await clipboardTarget.bringToFront();
          const destinationFocus = destination.getByRole('region', { name: '设计画布工作区', exact: true });
          await destinationFocus.click(); await destinationFocus.press('Control+v');
          await destination.locator(`[data-testid="poster-editor"][data-element-count="${beforeCount + 2}"]`).waitFor();
          await destination.getByRole('button', { name: '撤销', exact: true }).click();
          await destination.locator(`[data-testid="poster-editor"][data-element-count="${beforeCount}"]`).waitFor();
          await destination.getByRole('button', { name: '重做', exact: true }).click();
          await destination.locator(`[data-testid="poster-editor"][data-element-count="${beforeCount + 2}"]`).waitFor();
          await clipboardSave(clipboardTarget, clipboardTargetId, ++clipboardTargetVersion);
          const saved = await clipboardSnapshot(clipboardTarget, clipboardTargetId, clipboardTargetVersion);
          for (const [id, element] of Object.entries(before.elements)) assert.deepEqual(saved.elements[id], element, 'Pasting preserves existing destination layers');
          const added = Object.keys(saved.elements).filter(id => !before.elements[id]); assert.equal(added.length, 2);
          clipboardTextId = added.find(id => saved.elements[id].type === 'text')!;
          const pastedImageId = added.find(id => saved.elements[id].type === 'image')!;
          const pastedText = saved.elements[clipboardTextId] as TextElement, pastedImage = saved.elements[pastedImageId] as ImageElement;
          assert(!original.elements[clipboardTextId] && !original.elements[pastedImageId], 'Cross-project paste allocates independent element IDs');
          const shifted = (transform: number[]) => transform.map((value, index) => index >= 4 ? value + 24 : value);
          // SDK CBOR objects have null prototypes; normalize only the outer record
          // that is spread to construct the expectation, retaining every field check.
          assert.deepEqual({ ...pastedText }, { ...sourceText, name: `${sourceText.name} 副本`, transform: shifted(sourceText.transform) });
          assert.deepEqual({ ...pastedImage }, { ...sourceImage, assetId: pastedImage.assetId, name: `${sourceImage.name} 副本`, transform: shifted(sourceImage.transform) });
          for (const fontId of new Set([sourceText.defaultStyle.fontId, ...sourceText.runs.map(run => run.style.fontId)])) {
            assert.deepEqual(saved.fonts[fontId], original.fonts[fontId], 'Every rich-text font instance survives cross-project paste');
          }
          assert(pastedImage.assetId && sourceImage.assetId);
          assert.deepEqual(saved.assets[pastedImage.assetId], original.assets[sourceImage.assetId], 'The pasted photo is persisted as the same real Host blob');
          await clipboardTarget.reload(); await ready(clipboardTargetVersion, clipboardTarget);
          assert.deepEqual(await clipboardSnapshot(clipboardTarget, clipboardTargetId, clipboardTargetVersion), saved);
          await destination.locator('.canvas-loading').waitFor({ state: 'hidden' });
          assert.equal(await destination.locator('.canvas-error').count(), 0);
          const copiedNative = await importNativePoster((await download('poster', `clipboard-target-${template.id}`, clipboardTarget)).bytes);
          assert.deepEqual(copiedNative.assets[pastedImage.assetId], sourceNative.assets[sourceImage.assetId], 'Clipboard and Host reopen preserve exact original photo bytes');
          await selectLayer(clipboardTextId, clipboardTarget);
          await replaceSelectedText(destination, '只修改目标项目');
          assert.equal((await json(`/documents/${sourceId}`, clipboardSource)).currentVersionIdx, 1);
          assert.deepEqual(await clipboardSnapshot(clipboardSource, sourceId, 1), original, 'Editing the destination never mutates the source project');
          assert.equal(await source.getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
          await destination.getByRole('button', { name: '撤销', exact: true }).click();
          assert.equal(await readSelectedText(destination), sourceText.text);
          clipboardObservations.push({ templateId: template.id, sourceDocumentId: sourceId, sourceVersion: 1, destinationDocumentId: clipboardTargetId, destinationVersion: clipboardTargetVersion, copiedElements: 2, actualBrowserClipboard: true, exactPhotoBytes: true, undoRedo: true, reload: true });
        }
        await clipboardTarget.screenshot({ path: join(output, 'cross-project-clipboard.png'), fullPage: true });
        await writeFile(join(output, 'cross-project-clipboard.json'), JSON.stringify(clipboardObservations, null, 2) + '\n');
      });
      await check('Native text clipboard stays editable and unrelated or malformed clipboard contents never paste stale Poster layers', async () => {
        const destination = editor(clipboardTarget), before = await clipboardSnapshot(clipboardTarget, clipboardTargetId, clipboardTargetVersion);
        const beforeNative = await importNativePoster((await download('poster', 'clipboard-before-rejection', clipboardTarget)).bytes), count = Object.keys(before.elements).length;
        await clipboardTarget.bringToFront(); await selectLayer(clipboardTextId, clipboardTarget);
        await openRichText(destination);
        const input = destination.getByLabel('富文本内容', { exact: true });
        await input.fill('原生文字剪贴板'); await input.press('Control+a'); await input.press('Control+c'); await input.fill(''); await input.press('Control+v');
        assert.equal(await input.inputValue(), '原生文字剪贴板', 'Text fields must retain normal native copy/paste');
        await finishRichText(destination); await destination.getByRole('button', { name: '撤销', exact: true }).click();
        const canvasFocus = destination.getByRole('region', { name: '设计画布工作区', exact: true });
        await canvasFocus.press('Control+v');
        assert.equal(await destination.getByTestId('poster-editor').getAttribute('data-element-count'), String(count), 'Unrelated text must not paste the previous Poster selection');
        await selectLayer(clipboardTextId, clipboardTarget);
        await openRichText(destination);
        await input.fill('unidocs-poster-clipboard/v1\n{"invalid":true}');
        await input.press('Control+a'); await input.press('Control+c'); await finishRichText(destination);
        await destination.getByRole('button', { name: '撤销', exact: true }).click();
        if (await destination.getByRole('button', { name: '关闭提示', exact: true }).isVisible()) await destination.getByRole('button', { name: '关闭提示', exact: true }).click();
        await canvasFocus.press('Control+v');
        await destination.getByRole('status').filter({ hasText: '海报剪贴板内容无效' }).waitFor();
        assert.equal(await destination.getByTestId('poster-editor').getAttribute('data-element-count'), String(count));
        const afterNative = await importNativePoster((await download('poster', 'clipboard-after-rejection', clipboardTarget)).bytes);
        assert.deepEqual(afterNative, beforeNative, 'Rejected clipboard content preserves existing scene, photos and editable content');
        assert.equal(await destination.getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
      });
    } finally { await lifecycle.release('desktop-clipboard-source-page'); await lifecycle.release('desktop-clipboard-target-page'); await lifecycle.attempt(() => page.bringToFront()); }
    await check('Apply a retained catalog template and reopen retired template content through native import', async () => {
      assert.equal(await editor().locator('.design-template').count(), POSTER_TEMPLATES.length);
      assert.equal(await editor().getByRole('button', { name: /秋日创意市集/ }).count(), 0);
      await editor().getByTestId('template-modern-art-exhibit').click(); await editor().getByTestId('template-replace-page').click();
      await editor().locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor();
      const applied = await importNativePoster((await download('poster', 'retained-catalog-template')).bytes);
      assert.equal(applied.scene.pages[applied.scene.pageOrder[0]].name, '另一种视角');
      assert(Object.values(applied.scene.elements).some(element => element.type === 'path'));
      // The following geometry, image and history regressions intentionally use
      // the frozen MVP scene. Retiring its card must not prevent reopening it.
      const legacy = instantiateTemplate('autumn-market');
      await editor().getByTestId('native-upload').setInputFiles({ name: 'retired-autumn-market.poster', mimeType: 'application/octet-stream', buffer: Buffer.from(await exportNativePoster(legacy, {})) });
      await editor().getByTestId(`page-${legacy.pageOrder[0]}`).waitFor();
      await editor().locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor(); await save();
      const saved = await snapshot(); assert(Object.keys(saved.elements).length >= 8);
      // Host CBOR maps have null prototypes; compare every layer's data with
      // the original scene after normalizing only that transport distinction.
      assert.deepEqual(structuredClone(saved.elements), legacy.elements);
      assert(Object.values(saved.elements).some(element => element.type === 'image'));
      assert(Object.values(saved.elements).filter(element => element.type === 'text').length >= 3);
      assert.deepEqual({ ...saved.pageSize }, { width: 1080, height: 1440 });
    });
    let titleId = '', imageId = '', expectedText = '秋日创意市集\n让灵感自由生长';
    await check('Chinese text, image upload, cropping and unsaved draft recovery', async () => {
      const saved = await snapshot();
      titleId = Object.entries(saved.elements).find(([, element]) => element.type === 'text' && element.slot?.key === 'title')?.[0]
        ?? Object.entries(saved.elements).find(([, element]) => element.type === 'text')![0];
      imageId = Object.entries(saved.elements).find(([, element]) => element.type === 'image')![0];
      await selectLayer(titleId);
      await openRichText(editor());
      const text = editor().getByLabel('富文本内容', { exact: true });
      // A browser-dispatched composition sequence checks the editor's event
      // boundary. Physical OS IME behavior remains a separate manual check.
      await beginSyntheticComposition(text, expectedText); await text.dispatchEvent('compositionend', { data: expectedText }); await finishRichText(editor());
      await selectLayer(imageId);
      const base64 = await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = 600; canvas.height = 400;
        const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#2d6652'; ctx.fillRect(0, 0, 600, 400);
        ctx.fillStyle = '#e2a747'; ctx.fillRect(0, 0, 200, 400); ctx.fillStyle = '#db6b43'; ctx.fillRect(400, 0, 200, 400);
        ctx.fillStyle = '#fff5df'; ctx.beginPath(); ctx.arc(300, 200, 100, 0, Math.PI * 2); ctx.fill();
        return canvas.toDataURL('image/png').split(',')[1]!;
      });
      await editor().getByTestId('replace-image').click();
      await editor().getByTestId('image-upload').setInputFiles({ name: 'original-test-art.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') });
      const crop = editor().getByLabel('裁剪缩放', { exact: true });
      await crop.press('Home'); await crop.press('ArrowRight'); await crop.press('ArrowRight'); await crop.press('ArrowRight');
      await editor().getByRole('status').filter({ hasText: /草稿/ }).waitFor({ timeout: 30000 });
      await page.reload(); await ready(version);
      await selectLayer(titleId); assert.equal(await readSelectedText(editor()), expectedText);
      await save(); const next = await snapshot();
      assert.equal((next.elements[titleId] as TextElement).text, expectedText);
      assert.equal(next.elements[titleId].slot?.state, 'filled', 'Completed rich text replaces the template placeholder state');
      const image = next.elements[imageId] as ImageElement; assert(image.assetId); assert(next.assets[image.assetId]);
      assert(image.crop.width < 1 || image.crop.height < 1);
      assert(Object.keys(collectSBlobRefs(next as never)).length > 0, 'Image snapshot must contain branded SBlob references');
    });
    let savedWithImage: PosterSnapshot;
    await check('CAS image retention, reload and exact PNG/JPEG dimensions', async () => {
      savedWithImage = await snapshot(); await page.reload(); await ready(version);
      assert.deepEqual(await snapshot(), savedWithImage);
      await selectLayer(imageId);
      const png = await download('png'); assert.equal(png.bytes.subarray(1, 4).toString(), 'PNG');
      assert.equal(png.bytes.readUInt32BE(16), 1080); assert.equal(png.bytes.readUInt32BE(20), 1440);
      const pixel = await page.evaluate(async base64 => {
        const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0)); const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); image.close(); return Array.from(context.getImageData(540, 830, 1, 1).data);
      }, png.bytes.toString('base64'));
      assert.deepEqual(pixel, [255, 245, 223, 255], 'The retained/cropped image must be present in the exported pixels');
      const jpg = await download('jpeg'); assert.equal(jpg.bytes.readUInt16BE(0), 0xffd8);
      const dimensions = await page.evaluate(async base64 => { const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0)); const image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' })); const result = [image.width, image.height]; image.close(); return result; }, jpg.bytes.toString('base64'));
      assert.deepEqual(dimensions, [1080, 1440]);
      await page.screenshot({ path: join(output, 'editor.png'), fullPage: true });
    });
    await check('Historical image remains readable after deletion; persisted undo restores editable image bytes', async () => {
      const withImageVersion = version, before = await snapshot();
      const image = before.elements[imageId] as ImageElement; assert(image.assetId);
      const imageHash = Object.keys(collectSBlobRefs(before.assets[image.assetId]!.blob))[0]; assert(imageHash);
      await selectLayer(imageId);
      await editor().getByRole('button', { name: '删除元素', exact: true }).click(); await save();
      const deleted = await snapshot();
      assert.equal(deleted.elements[imageId], undefined);
      assert.equal(deleted.assets[image.assetId], undefined);
      assert.equal(Object.hasOwn(collectSBlobRefs(deleted as never), imageHash), false);
      await page.reload(); await ready(version);
      assert.deepEqual(await snapshot(), deleted);

      // Cookies authenticate a fresh context; no original View memory, browser
      // asset cache or IndexedDB draft is copied into this historical reader.
      const historicalContext = await ownedContext('desktop-historical-context', contextOptions(browser, { storageState: await context.storageState() }));
      try {
        const historicalPage = await historicalContext.newPage(); observePage(historicalPage);
        await historicalPage.goto(`${portal}/portal/#/d/${documentId}`); await ready(version, historicalPage);
        await historicalPage.getByRole('button', { name: '版本历史', exact: true }).click();
        await historicalPage.getByLabel('查看版本', { exact: true }).selectOption(String(withImageVersion));
        const historical = historicalPage.frameLocator(`iframe[title="历史版本 v${withImageVersion} · 文档视图"]`);
        await historical.locator(`[data-testid="poster-editor"][data-version="${withImageVersion}"]`).waitFor({ timeout: 90000 });
        assert(await historical.getByTestId('save-version').isDisabled());
        const png = await download('png', 'historical-image', historicalPage, historical);
        assert.equal(png.bytes.readUInt32BE(16), 1080); assert.equal(png.bytes.readUInt32BE(20), 1440);
        const pixel = await historicalPage.evaluate(async base64 => {
          const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0)); const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
          const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
          const context = canvas.getContext('2d')!; context.drawImage(bitmap, 0, 0); bitmap.close(); return Array.from(context.getImageData(540, 830, 1, 1).data);
        }, png.bytes.toString('base64'));
        assert.deepEqual(pixel, [255, 245, 223, 255], 'A fresh historical Host must still read and export the removed image');
        await historicalPage.screenshot({ path: join(output, 'historical-view.png'), fullPage: true });
        await historicalPage.getByRole('button', { name: '返回讨论', exact: true }).click(); await ready(version, historicalPage);
        assert.equal(await editor(historicalPage).getByTestId('poster-editor').getAttribute('data-element-count'), String(Object.keys(deleted.elements).length));
      } finally { await lifecycle.release('desktop-historical-context'); }

      // The original editor was also reloaded: this Undo must restore the image
      // from persisted local bytes even though its current Host cannot read it.
      await editor().getByRole('button', { name: '撤销', exact: true }).click(); await save();
      const restored = await snapshot();
      assert.deepEqual(restored.elements, before.elements);
      assert.deepEqual(restored.assets, before.assets);
      await page.reload(); await ready(version); await selectLayer(imageId);
      assert.equal(await editor().getByLabel('图层名称', { exact: true }).inputValue(), image.name);
    });
    await check('Portable editable .poster export and import', async () => {
      const before = await snapshot(); const native = await download('poster');
      await selectLayer(titleId); await replaceSelectedText(editor(), '导入前临时修改'); await save();
      await editor().getByTestId('native-upload').setInputFiles(native.path); await save();
      const after = await snapshot(); assert.deepEqual(after.elements, before.elements); assert.deepEqual(after.pageSize, before.pageSize);
      assert.equal(Object.keys(after.assets).length, Object.keys(before.assets).length);
    });
    await check('Pointer drag is one undo step; locked layers cannot move and can unlock', async () => {
      await selectLayer(titleId); const title = (await snapshot()).elements[titleId]!;
      const originalX = await editor().getByLabel('X', { exact: true }).inputValue();
      await dragAt(title.transform[4] + title.width / 2, title.transform[5] + title.height / 2, 70, 45);
      const movedX = await editor().getByLabel('X', { exact: true }).inputValue(); assert.notEqual(movedX, originalX);
      await editor().getByRole('button', { name: '撤销', exact: true }).click(); assert.equal(await editor().getByLabel('X', { exact: true }).inputValue(), originalX);
      await editor().getByRole('button', { name: '重做', exact: true }).click(); assert.equal(await editor().getByLabel('X', { exact: true }).inputValue(), movedX);
      await editor().getByRole('button', { name: '撤销', exact: true }).click();
      await editor().getByRole('button', { name: '锁定元素', exact: true }).click(); assert(await editor().getByLabel('X', { exact: true }).isDisabled());
      await dragAt(title.transform[4] + title.width / 2, title.transform[5] + title.height / 2, 70, 45);
      assert.equal(await editor().getByLabel('X', { exact: true }).inputValue(), originalX);
      await editor().getByRole('button', { name: '解锁元素', exact: true }).click(); assert(await editor().getByLabel('X', { exact: true }).isEnabled());
    });
    await check('Canvas double-click Chinese composition keeps an editable text element', async () => {
      const title = (await snapshot()).elements[titleId]!; await selectLayer(titleId);
      const bounds = await editor().locator('.page-wrap').boundingBox(); assert(bounds); const scale = bounds.width / 1080;
      await page.mouse.dblclick(bounds.x + (title.transform[4] + title.width / 2) * scale, bounds.y + (title.transform[5] + title.height / 2) * scale);
      const rich = editor().getByRole('dialog', { name: '富文本编辑', exact: true }); await rich.waitFor();
      const input = rich.getByLabel('富文本内容', { exact: true });
      await beginSyntheticComposition(input, '秋日创意市集\n在画布上编辑中文');
      assert(await rich.getByRole('button', { name: '完成编辑', exact: true }).isDisabled(), 'Unfinished Chinese composition cannot commit the text transaction');
      await input.dispatchEvent('compositionend', { data: '秋日创意市集\n在画布上编辑中文' }); await finishRichText(editor());
      await save(); assert.equal(((await snapshot()).elements[titleId] as TextElement).text, '秋日创意市集\n在画布上编辑中文');
    });
    await check('Group, rotate and ungroup preserve independent elements and original image crop', async () => {
      const before = await snapshot(), imageBefore = before.elements[imageId] as ImageElement;
      const ordered = before.pages[before.pageOrder[0]!]!.childIds, adjacentId = ordered[ordered.indexOf(imageId) - 1]!;
      await selectLayer(imageId); await editor().getByTestId(`layer-${adjacentId}`).click({ modifiers: ['Shift'] });
      await editor().getByRole('button', { name: '组合所选', exact: true }).click();
      await editor().getByLabel('旋转角度', { exact: true }).fill('12'); await editor().getByLabel('旋转角度', { exact: true }).blur();
      await editor().getByRole('button', { name: '解组', exact: true }).click(); await save();
      const after = await snapshot(), imageAfter = after.elements[imageId] as ImageElement;
      assert.equal(after.elements[titleId]!.type, 'text'); assert.equal(imageAfter.type, 'image');
      assert.deepEqual(imageAfter.crop, imageBefore.crop); assert.equal(imageAfter.assetId, imageBefore.assetId);
      assert.notDeepEqual(imageAfter.transform, imageBefore.transform);
      assert.equal(Object.values(after.elements).filter(element => element.type === 'group').length, 0);
    });
    await check('Element comment persists its stable location and focuses the selected layer', async () => {
      await selectLayer(titleId); await editor().getByRole('button', { name: '添加元素评论', exact: true }).click();
      await page.getByRole('textbox', { name: '批注内容', exact: true }).fill('海报验收批注：请保留这个标题。');
      await page.getByRole('button', { name: '添加', exact: true }).click();
      await page.getByText('海报验收批注：请保留这个标题。', { exact: true }).waitFor();
      const threads = await json(`/documents/${documentId}/threads`); assert.equal(threads.items.length, 1);
      const thread = await json(`/documents/${documentId}/threads/${threads.items[0].threadId}`);
      assert.equal(thread.comments[0].baseVersionIdx, version);
      assert.equal(thread.comments[0].location.locationType, 'unidocs.poster.elements/v1');
      assert.deepEqual(thread.comments[0].location.payload.elementIds, [titleId]);
      await page.goto(`${portal}/portal/#/d/${documentId}/${threads.items[0].threadId}/0`); await ready(version);
      await editor().getByLabel('图层名称', { exact: true }).waitFor();
      assert.equal(await editor().getByLabel('图层名称', { exact: true }).inputValue(), (await snapshot()).elements[titleId]!.name);
      await page.screenshot({ path: join(output, 'comment.png'), fullPage: true });
    });
    await check('Historical version is read only and unauthenticated reads are rejected', async () => {
      await page.getByRole('button', { name: '版本历史', exact: true }).click();
      await page.getByLabel('查看版本', { exact: true }).selectOption('1');
      const historical = page.frameLocator('iframe[title="历史版本 v1 · 文档视图"]');
      await historical.getByTestId('poster-editor').waitFor({ timeout: 90000 });
      assert(await historical.getByTestId('save-version').isDisabled());
      expectedDeniedUrl = `${base}/documents/${documentId}/versions/${version}/snapshot`;
      const anonymous = await page.evaluate(async url => (await fetch(url, { credentials: 'omit' })).status, expectedDeniedUrl);
      assert([401, 403].includes(anonymous), `Anonymous snapshot read must be denied, got ${anonymous}`);
      await page.getByRole('button', { name: '返回讨论', exact: true }).click(); await ready(version);
    });
    let firstPageId = '', secondPageId = '', secondTitleId = '', secondImageId = '';
    await check('Multipage editing, cross-page clipboard, text effects and original SVG assets survive Host save and reload', async () => {
      const before = await snapshot(); firstPageId = before.pageOrder[0]!;
      await editor().getByTestId(`page-${firstPageId}`).click();
      await selectLayer(titleId);
      // Real browser copy/paste events reach the opaque-origin editor from the
      // focused workspace, without async Clipboard API permission grants.
      await editor().getByRole('region', { name: '设计画布工作区', exact: true }).press('Control+c');
      await editor().getByRole('button', { name: '＋ 添加页面', exact: true }).click();
      await editor().getByLabel('页面名称', { exact: true }).fill('第二页设计验收');
      await editor().getByLabel('页面名称', { exact: true }).blur();
      await editor().getByRole('button', { name: '配色', exact: true }).click();
      const background = editor().getByRole('button', { name: '使用颜色 #21242D', exact: true });
      await background.click(); await editor().getByRole('region', { name: '设计画布工作区', exact: true }).press('Control+v');
      const rich = await openRichText(editor());
      await rich.getByLabel('富文本内容', { exact: true }).fill('第二页设计');
      await rich.getByLabel('文字样式范围', { exact: true }).selectOption('whole');
      await rich.getByLabel('富文本斜体', { exact: true }).check();
      await rich.getByLabel('富文本下划线', { exact: true }).check();
      await finishRichText(editor());
      await editor().getByLabel('阴影效果', { exact: true }).check();
      await editor().getByRole('button', { name: '素材', exact: true }).click();
      await editor().getByRole('button', { name: '添加星形', exact: true }).click();
      await editor().getByLabel('图层名称', { exact: true }).fill('第二页星形');
      await editor().getByLabel('X', { exact: true }).fill('420');
      await editor().getByLabel('Y', { exact: true }).fill('520');
      await editor().getByLabel('Y', { exact: true }).blur();
      await editor().getByLabel('搜索素材', { exact: true }).fill('自然枝叶');
      await editor().getByRole('button', { name: '添加素材 自然枝叶', exact: true }).click();
      await editor().getByTestId('replace-image').waitFor();
      await editor().getByLabel('图层名称', { exact: true }).fill('第二页原创枝叶');
      await editor().getByLabel('X', { exact: true }).fill('600');
      await editor().getByLabel('Y', { exact: true }).fill('820');
      await editor().getByLabel('Y', { exact: true }).blur();
      await editor().getByLabel('黑白滤镜', { exact: true }).check();
      await editor().getByLabel('亮度', { exact: true }).press('ArrowRight');
      await save();
      const saved = await snapshot(); assert.equal(saved.pageOrder.length, 2); secondPageId = saved.pageOrder[1]!;
      assert.equal(saved.pages[secondPageId]!.name, '第二页设计验收'); assert.equal(saved.pages[secondPageId]!.background, '#21242D');
      const secondIds = saved.pages[secondPageId]!.childIds;
      secondTitleId = secondIds.find(id => saved.elements[id]?.type === 'text')!;
      assert(secondTitleId && secondTitleId !== titleId, 'Cross-page paste must create independent element IDs');
      const secondText = saved.elements[secondTitleId] as TextElement;
      assert.equal(secondText.text, '第二页设计'); assert(secondText.runs.every(run => run.style.italic && run.style.underline)); assert(secondText.shadow);
      assert.equal((saved.elements[titleId] as TextElement).text, (before.elements[titleId] as TextElement).text, 'Editing a pasted title must preserve its source');
      assert(secondIds.some(id => saved.elements[id]?.type === 'shape' && saved.elements[id].kind === 'star'));
      secondImageId = secondIds.find(id => saved.elements[id]?.type === 'image')!;
      const image = saved.elements[secondImageId] as ImageElement;
      assert(image.assetId && saved.assets[image.assetId]); assert.equal(image.adjustments?.grayscale, true); assert.equal(image.adjustments?.brightness, .05);
      assert(Object.keys(collectSBlobRefs(saved as never)).length >= 2, 'Original SVG artwork must be retained as real Host image blobs');
      await page.goto(`${portal}/portal/#/d/${documentId}`); await page.reload(); await ready(version);
      assert.deepEqual(await snapshot(), saved, 'All pages and effects must survive a Host reload');
      await editor().getByTestId(`page-${secondPageId}`).click(); await selectLayer(secondTitleId);
      assert.equal(await readSelectedText(editor()), '第二页设计');
      const reopened = await openRichText(editor());
      await reopened.getByLabel('文字样式范围', { exact: true }).selectOption('whole');
      assert(await reopened.getByLabel('富文本斜体', { exact: true }).isChecked());
      await reopened.getByRole('button', { name: '取消富文本编辑', exact: true }).click();
      await page.screenshot({ path: join(output, 'multipage-editor.png'), fullPage: true });
    });
    await check('Host downloads current-page PNG and self-contained SVG plus confirmed all-page PDF', async () => {
      await editor().getByTestId(`page-${secondPageId}`).click();
      const png = await download('png', 'second-page');
      assert.equal(png.bytes.readUInt32BE(16), 1080); assert.equal(png.bytes.readUInt32BE(20), 1440);
      const pixel = await page.evaluate(async base64 => {
        const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0)), image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); image.close(); return [...context.getImageData(10, 10, 1, 1).data];
      }, png.bytes.toString('base64'));
      assert.deepEqual(pixel, [33, 36, 45, 255], 'PNG must render the selected second page');
      const svg = await download('svg', 'second-page'), svgText = svg.bytes.toString('utf8');
      assert(svgText.includes('<svg') && svgText.includes(`id="${secondTitleId}"`) && svgText.includes('<polygon'));
      assert(svgText.includes('<path d="') && !svgText.includes('<text') && !svgText.includes('@font-face'), 'V4 SVG preserves actual glyph outlines without device fonts');
      assert(svgText.includes('data:image/png;base64,'), 'SVG must embed image bytes');
      assert(!svgText.includes(`id="${titleId}"`), 'SVG must not include elements from the first page');
      assert(!/(?:href|src)=["']https?:/.test(svgText), 'SVG must not hotlink media');
      const pdf = await download('pdf', 'all-pages'), inspection = await inspectPdf(pdf.path);
      assert.equal(inspection.pages.length, 2); assert(inspection.counts.pathCommands > 0, 'Supported artwork and v4 text must retain paths');
      const rendered = await renderPdf(pdf.path, { page: 2 });
      const pdfPixel = await page.evaluate(async data => {
        const image = await createImageBitmap(new Blob([Uint8Array.from(data)], { type: 'image/png' }));
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); image.close(); return [...context.getImageData(10, 10, 1, 1).data];
      }, Array.from(rendered[0].bytes));
      assert.deepEqual(pdfPixel, [33, 36, 45, 255], 'Independent PDF rendering must preserve the second page background');
    });
    await check('A second-page comment stores its page ID and its link focuses that page', async () => {
      const before = await json(`/documents/${documentId}/threads`), previousIds = new Set(before.items.map((thread: { threadId: string }) => thread.threadId));
      await selectLayer(secondTitleId); await editor().getByRole('button', { name: '添加元素评论', exact: true }).click();
      await page.getByRole('textbox', { name: '批注内容', exact: true }).fill('第二页批注：验证跨页面元素定位。');
      await page.getByRole('button', { name: '添加', exact: true }).click();
      await page.getByText('第二页批注：验证跨页面元素定位。', { exact: true }).waitFor();
      const threads = await json(`/documents/${documentId}/threads`), added = threads.items.find((thread: { threadId: string }) => !previousIds.has(thread.threadId));
      assert(added, 'The second-page comment must persist a new thread');
      const thread = await json(`/documents/${documentId}/threads/${added.threadId}`);
      assert.equal(thread.comments[0].baseVersionIdx, version); assert.equal(thread.comments[0].location.payload.pageId, secondPageId);
      assert.deepEqual(thread.comments[0].location.payload.elementIds, [secondTitleId]);
      await page.goto(`${portal}/portal/#/d/${documentId}/${added.threadId}/0`); await ready(version);
      await editor().getByRole('button', { name: '编辑富文本与弧文…', exact: true }).waitFor();
      assert.equal(await editor().getByTestId(`page-${secondPageId}`).getAttribute('aria-pressed'), 'true');
      assert.equal(await readSelectedText(editor()), '第二页设计');
      await page.goto(`${portal}/portal/#/d/${documentId}`); await ready(version);
    });
    await check('Page duplication, ordering, deletion and undo preserve shared image assets and independent element IDs', async () => {
      await editor().getByTestId(`page-${secondPageId}`).click();
      await editor().getByRole('button', { name: '复制页面', exact: true }).click(); await save();
      const copied = await snapshot(); assert.equal(copied.pageOrder.length, 3); const copyPageId = copied.pageOrder[2]!;
      const originalIds = copied.pages[secondPageId]!.childIds, copiedIds = copied.pages[copyPageId]!.childIds;
      assert.equal(copiedIds.length, originalIds.length); assert(copiedIds.every(id => !originalIds.includes(id)));
      const copiedImageId = copiedIds.find(id => copied.elements[id]?.type === 'image')!;
      assert.equal((copied.elements[copiedImageId] as ImageElement).assetId, (copied.elements[secondImageId] as ImageElement).assetId);
      await editor().getByTestId(`page-${copyPageId}`).click();
      await editor().getByRole('button', { name: '页面前移', exact: true }).click(); await save();
      assert.deepEqual((await snapshot()).pageOrder, [firstPageId, copyPageId, secondPageId]);
      await editor().getByRole('button', { name: '删除页面', exact: true }).click(); await save();
      assert.deepEqual((await snapshot()).pageOrder, [firstPageId, secondPageId]);
      await editor().getByRole('button', { name: '撤销', exact: true }).click();
      await editor().getByTestId(`page-${copyPageId}`).waitFor(); await save();
      const restored = await snapshot(); assert.deepEqual(restored.pages[copyPageId], copied.pages[copyPageId]);
      assert.deepEqual(restored.elements[copiedImageId], copied.elements[copiedImageId]);
      await editor().getByTestId(`page-${copyPageId}`).click();
      await editor().getByRole('button', { name: '删除页面', exact: true }).click(); await save();
      const after = await snapshot(); assert.deepEqual(after.pageOrder, [firstPageId, secondPageId]);
      assert(after.assets[(after.elements[secondImageId] as ImageElement).assetId!], 'Deleting a duplicated page must retain an asset still used by its source page');
      await editor().getByTestId(`page-${firstPageId}`).click();
    });
    let featureBaseline: PosterSnapshot, featureBackup = '';
    await check('Text outline and background, style clipboard and triangle/star masks survive Host save and reload', async () => {
      featureBaseline = await snapshot();
      featureBackup = (await download('poster', 'before-extended-features')).path;
      await editor().getByTestId(`page-${firstPageId}`).click(); await selectLayer(titleId);
      await editor().getByLabel('文字描边', { exact: true }).check();
      await editor().getByLabel('文字描边粗细', { exact: true }).fill('4');
      await editor().getByLabel('文字底色', { exact: true }).check();
      await editor().getByLabel('文字底色留白', { exact: true }).fill('16');
      await editor().getByLabel('文字底色圆角', { exact: true }).fill('18');
      await editor().getByLabel('文字底色圆角', { exact: true }).blur();
      await editor().getByRole('button', { name: '复制样式', exact: true }).click();
      await editor().getByTestId(`page-${secondPageId}`).click(); await selectLayer(secondTitleId);
      await editor().getByRole('button', { name: '粘贴样式', exact: true }).click();
      assert(await editor().getByLabel('文字描边', { exact: true }).isChecked());
      assert(await editor().getByLabel('文字底色', { exact: true }).isChecked());
      assert.equal(await editor().getByLabel('文字描边粗细', { exact: true }).inputValue(), '4');
      await selectLayer(secondImageId); await editor().getByLabel('图片形状', { exact: true }).selectOption('star');
      await editor().getByTestId(`page-${firstPageId}`).click(); await selectLayer(imageId);
      await editor().getByLabel('图片形状', { exact: true }).selectOption('triangle');
      await save();
      const saved = await snapshot(), source = saved.elements[titleId] as TextElement, pasted = saved.elements[secondTitleId] as TextElement;
      assert.deepEqual({ ...source.outline }, { color: '#7136bc', width: 4 });
      assert.deepEqual({ ...source.background }, { color: '#f5dd78', padding: 16, cornerRadius: 18 });
      assert.deepEqual(pasted.outline, source.outline); assert.deepEqual(pasted.background, source.background);
      for (const key of ['text', 'name', 'width', 'height', 'transform'] as const) {
        assert.deepEqual(pasted[key], (featureBaseline.elements[secondTitleId] as TextElement)[key], `Style paste must preserve target ${key}`);
      }
      assert.equal((saved.elements[imageId] as ImageElement).mask, 'triangle');
      assert.equal((saved.elements[secondImageId] as ImageElement).mask, 'star');
      for (const id of [imageId, secondImageId]) {
        assert.deepEqual((saved.elements[id] as ImageElement).crop, (featureBaseline.elements[id] as ImageElement).crop, 'A frame mask must preserve the original crop');
        assert.equal((saved.elements[id] as ImageElement).assetId, (featureBaseline.elements[id] as ImageElement).assetId);
      }
      assert.deepEqual(saved.assets, featureBaseline.assets, 'Styles and masks must retain the existing Host image blobs');
      await page.reload(); await ready(version); assert.deepEqual(await snapshot(), saved);
      await editor().getByTestId(`page-${firstPageId}`).click(); await selectLayer(imageId);
      assert.equal(await editor().getByLabel('图片形状', { exact: true }).inputValue(), 'triangle');
      await editor().getByTestId(`page-${secondPageId}`).click(); await selectLayer(secondImageId);
      assert.equal(await editor().getByLabel('图片形状', { exact: true }).inputValue(), 'star');
      await selectLayer(secondTitleId);
      assert.equal(await editor().getByLabel('文字底色留白', { exact: true }).inputValue(), '16');
      assert.equal(await editor().getByLabel('文字底色圆角', { exact: true }).inputValue(), '18');
      await page.screenshot({ path: join(output, 'extended-text-effects.png'), fullPage: true });
    });
    await check('CSV upload and pasted data map to independent pages with retained Host images and one-step undo', async () => {
      const before = await snapshot(), sourceText = before.elements[secondTitleId] as TextElement;
      await editor().getByTestId(`page-${secondPageId}`).click();
      await editor().getByRole('button', { name: '批量', exact: true }).click();
      await editor().getByLabel('批量创建数据', { exact: true }).fill('页面名,海报标题\n粘贴预览,粘贴的中文标题');
      await editor().getByRole('button', { name: '读取数据', exact: true }).click();
      await editor().getByRole('table', { name: '批量数据预览', exact: true }).getByRole('cell', { name: '粘贴的中文标题', exact: true }).waitFor();
      const csv = '\uFEFF页面名,海报标题\r\n批量海报甲,批量标题甲\r\n批量海报乙,批量标题乙\r\n';
      await editor().getByTestId('bulk-data-upload').setInputFiles({ name: 'poster-batch.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
      await editor().getByRole('table', { name: '批量数据预览', exact: true }).getByRole('cell', { name: '批量标题乙', exact: true }).waitFor();
      await editor().getByLabel(`连接数据 ${sourceText.name}`, { exact: true }).selectOption('1');
      await editor().getByLabel('批量页面名称', { exact: true }).selectOption('0');
      await editor().getByLabel('预览数据行', { exact: true }).selectOption('1');
      await editor().getByRole('button', { name: '生成 2 页海报', exact: true }).click();
      await editor().getByRole('status').filter({ hasText: '已批量创建 2 页' }).waitFor();
      await save();
      const saved = await snapshot(), newPageIds = saved.pageOrder.filter(id => !before.pageOrder.includes(id));
      assert.equal(saved.pageOrder.length, before.pageOrder.length + 2); assert.equal(newPageIds.length, 2);
      assert.deepEqual(saved.pageOrder.slice(0, before.pageOrder.length), before.pageOrder, 'Batch pages append after all existing pages');
      assert.deepEqual(saved.pages[secondPageId], before.pages[secondPageId], 'Batch creation must preserve its template page');
      for (const id of before.pages[secondPageId]!.childIds) assert.deepEqual(saved.elements[id], before.elements[id]);
      for (const [index, id] of newPageIds.entries()) {
        const batch = saved.pages[id]!, textId = batch.childIds.find(elementId => saved.elements[elementId]?.type === 'text')!;
        const imageId = batch.childIds.find(elementId => saved.elements[elementId]?.type === 'image')!;
        assert.equal(batch.name, ['批量海报甲', '批量海报乙'][index]);
        assert(batch.childIds.every(elementId => !before.elements[elementId]), 'Every batch page must use independent element IDs');
        const text = saved.elements[textId] as TextElement;
        assert.equal(text.text, ['批量标题甲', '批量标题乙'][index]);
        assert.deepEqual(text.outline, sourceText.outline); assert.deepEqual(text.background, sourceText.background);
        assert.equal(text.slot?.state, 'filled');
        assert.equal((saved.elements[imageId] as ImageElement).assetId, (before.elements[secondImageId] as ImageElement).assetId);
        assert.equal((saved.elements[imageId] as ImageElement).mask, 'star');
      }
      assert.deepEqual(saved.assets, before.assets, 'Batch copies must reuse the existing CAS image blobs');
      await page.reload(); await ready(version); assert.deepEqual(await snapshot(), saved);
      await editor().getByTestId(`page-${newPageIds[1]}`).click();
      const batchTitleId = saved.pages[newPageIds[1]!]!.childIds.find(id => saved.elements[id]?.type === 'text')!;
      await selectLayer(batchTitleId); assert.equal(await readSelectedText(editor()), '批量标题乙');
      await page.screenshot({ path: join(output, 'bulk-created-pages.png'), fullPage: true });
      // Reload above discards View memory: Undo must come from the persisted
      // session history and remove the whole batch while retaining source bytes.
      await editor().getByRole('button', { name: '撤销', exact: true }).click(); await save();
      assert.deepEqual(await snapshot(), before, 'One Undo must restore the complete pre-batch design');
      await editor().getByTestId(`page-${secondPageId}`).click();
    });
    await check('Export settings download a selected transparent PNG and all-page PNG ZIP before restoring the fixture', async () => {
      await editor().getByLabel('导出格式', { exact: true }).selectOption('png');
      await editor().getByRole('button', { name: '导出设置', exact: true }).click();
      const settings = editor().getByRole('dialog', { name: '导出设置', exact: true });
      await settings.getByLabel('导出页面', { exact: true }).selectOption('range');
      await settings.getByLabel('导出页码范围', { exact: true }).fill('2');
      await settings.getByLabel('导出透明背景', { exact: true }).check();
      await settings.getByRole('button', { name: '完成设置', exact: true }).click();
      // Keep the first page selected: the explicit range must still export page 2.
      await editor().getByTestId(`page-${firstPageId}`).click();
      const png = await download('png', 'selected-transparent-page');
      const transparentCorner = await page.evaluate(async base64 => {
        const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0)), image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); image.close(); return [...context.getImageData(10, 10, 1, 1).data];
      }, png.bytes.toString('base64'));
      assert.deepEqual(transparentCorner, [0, 0, 0, 0], 'Transparent PNG must remove the selected page background');
      await editor().getByRole('button', { name: '导出设置', exact: true }).click();
      await settings.getByLabel('导出页面', { exact: true }).selectOption('current');
      await settings.getByRole('button', { name: '完成设置', exact: true }).click();
      await editor().getByTestId(`page-${secondPageId}`).click();
      const current = await download('png', 'current-transparent-page');
      assert.deepEqual(current.bytes, png.bytes, 'Page range 2 must match the current-page export of page 2 even when page 1 was selected');
      await editor().getByRole('button', { name: '导出设置', exact: true }).click();
      await settings.getByLabel('导出页面', { exact: true }).selectOption('all');
      await settings.getByLabel('导出透明背景', { exact: true }).uncheck();
      await settings.getByRole('button', { name: '完成设置', exact: true }).click();
      const pending = page.waitForEvent('download', { timeout: 45000 }); await editor().getByTestId('export').click();
      const zip = await pending; assert(zip.suggestedFilename().endsWith('.zip'));
      const zipPath = join(output, 'all-pages-png.zip'); await zip.saveAs(zipPath);
      const files = unzipSync(await readFile(zipPath)), names = Object.keys(files).sort();
      assert.equal(names.length, 2); assert(names[0]!.startsWith('01-')); assert(names[1]!.startsWith('02-'));
      for (const name of names) {
        assert(name.endsWith('.png')); const bytes = Buffer.from(files[name]!);
        assert.equal(bytes.subarray(1, 4).toString(), 'PNG'); assert.equal(bytes.readUInt32BE(16), 1080); assert.equal(bytes.readUInt32BE(20), 1440);
      }
      // Reset download preferences and restore the pre-feature native snapshot,
      // keeping the existing IME/conflict regressions independent of these cases.
      await editor().getByRole('button', { name: '导出设置', exact: true }).click();
      await settings.getByLabel('导出页面', { exact: true }).selectOption('default');
      await settings.getByRole('button', { name: '完成设置', exact: true }).click();
      await editor().getByTestId('native-upload').setInputFiles(featureBackup);
      await editor().locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor();
      await save(); assert.deepEqual(await snapshot(), featureBaseline, 'Extended feature tests must restore the original editable scene');
      await editor().getByTestId(`page-${firstPageId}`).click();
    });
    await check('Desktop drag-and-drop and narrow embedded panels preserve the saved design', async () => {
      const before = await snapshot();
      await editor().getByTestId(`page-${firstPageId}`).click();
      await editor().getByRole('button', { name: '文字', exact: true }).click();
      const preset = editor().locator('.text-presets button[draggable="true"]').filter({ hasText: '添加说明' });
      await preset.dragTo(editor().locator('.page-wrap'), { targetPosition: { x: 80, y: 80 } });
      await editor().locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(before.elements).length + 1}"]`).waitFor();
      await save();
      const inserted = await snapshot(), addedIds = Object.keys(inserted.elements).filter(id => !before.elements[id]);
      assert.equal(addedIds.length, 1);
      const added = inserted.elements[addedIds[0]!] as TextElement;
      assert.equal(added.type, 'text'); assert.equal(added.text, '在这里填写说明');
      assert(inserted.pages[firstPageId]!.childIds.includes(addedIds[0]!));
      assert.deepEqual(inserted.assets, before.assets);
      await editor().getByRole('button', { name: '撤销', exact: true }).click(); await save();
      assert.deepEqual(await snapshot(), before, 'Undo must remove one dragged text preset');
      await editor().getByTestId(`page-${secondPageId}`).dragTo(editor().getByTestId(`page-${firstPageId}`), { targetPosition: { x: 12, y: 12 } });
      await editor().locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor(); await save();
      const reordered = await snapshot(); assert.deepEqual(reordered.pageOrder, [secondPageId, firstPageId]);
      assert.deepEqual(reordered.elements, before.elements); assert.deepEqual(reordered.assets, before.assets);
      await editor().getByRole('button', { name: '撤销', exact: true }).click(); await save();
      assert.deepEqual(await snapshot(), before, 'Undo must restore the page order after a real drag');

      await editor().getByTestId(`page-${firstPageId}`).click(); await selectLayer(titleId);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(iframe).waitFor({ state: 'visible' });
      assert.equal(await page.getByRole('heading', { name: '请在电脑或平板上查看', exact: true }).count(), 0);
      await page.screenshot({ path: join(output, 'host-mobile-entry.png'), fullPage: false });
      await page.setViewportSize({ width: 1800, height: 1200 });
      // Retain the old embedded-container regression separately from the M7
      // real mobile catalog workflow, which has its own touch context.
      const embedded = page.locator(iframe), originalStyle = await embedded.getAttribute('style');
      await embedded.evaluate(element => { element.style.width = '390px'; element.style.height = '844px'; element.style.minHeight = '0'; });
      try {
        await editor().getByRole('button', { name: '属性', exact: true }).click();
        await editor().locator('.properties').waitFor({ state: 'visible' });
        assert.equal(await editor().locator('.resources').count(), 0, 'Opening mobile properties must close the resource panel');
        await editor().getByRole('button', { name: '切换素材面板', exact: true }).click();
        await editor().locator('.resources').waitFor({ state: 'visible' });
        await editor().locator('.properties').waitFor({ state: 'hidden' });
        await editor().getByRole('button', { name: '属性', exact: true }).click();
        await editor().locator('.properties').waitFor({ state: 'visible' });
        assert.equal(await editor().locator('.resources').count(), 0, 'Reopening properties after the top toolbar toggle must close resources');
        await editor().getByRole('button', { name: '批量', exact: true }).click();
        await editor().getByLabel('批量创建数据', { exact: true }).waitFor();
        await editor().locator('.properties').waitFor({ state: 'hidden' });
        assert(!((await editor().getByTestId('poster-editor').getAttribute('class')) ?? '').split(/\s+/).includes('inspector-open'), 'Opening a mobile resource tool must close properties');
        await editor().getByRole('button', { name: '导出设置', exact: true }).click();
        const dialog = editor().getByRole('dialog', { name: '导出设置', exact: true }); await dialog.waitFor();
        // Host chrome owns the outer document scroll area. Measure inside the
        // opaque-origin View so this check verifies the editor's own viewport.
        const geometry = await dialog.evaluate(element => {
          const box = element.getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width, height: box.height, viewportWidth: innerWidth, viewportHeight: innerHeight };
        });
        assert.equal(geometry.viewportWidth, 390, 'The real Host iframe must receive the requested narrow viewport');
        assert(geometry.x >= 0 && geometry.y >= 0 && geometry.x + geometry.width <= geometry.viewportWidth + 1 && geometry.y + geometry.height <= geometry.viewportHeight + 1, `Mobile export settings must fit inside the editor viewport: ${JSON.stringify(geometry)}`);
        await embedded.screenshot({ path: join(output, 'narrow-editor.png') });
        await dialog.getByRole('button', { name: '关闭导出设置', exact: true }).click();
      } catch (error) {
        lifecycle.fail(error);
        await lifecycle.attempt(() => embedded.screenshot({ path: join(`${output}-private`, 'narrow-editor-failure.png') }));
        throw error;
      } finally { await lifecycle.attempt(() => embedded.evaluate((element, style) => { if (style === null) element.removeAttribute('style'); else element.setAttribute('style', style); }, originalStyle)); }
      await editor().getByTestId(`page-${firstPageId}`).click(); await selectLayer(titleId);
      // Compact resource navigation closes properties. Restore the desktop
      // editing surface through its real entry point for the following checks.
      await editor().locator('[data-testid="poster-editor"]:not(.compact-layout)').waitFor();
      await editor().getByRole('button', { name: '进入属性', exact: true }).click();
      await editor().locator('.properties').waitFor({ state: 'visible' });
      assert.deepEqual(await snapshot(), before, 'Responsive panel navigation must preserve the complete saved design');
    });
    await check('Unfinished Chinese input survives a real Host version update and exports a conflict backup', async () => {
      const typingContext = await ownedContext('desktop-typing-context', contextOptions(browser, { storageState: await context.storageState() }));
      try {
        const typingPage = await typingContext.newPage(); observePage(typingPage);
        await typingPage.goto(`${portal}/portal/#/d/${documentId}`); await ready(version, typingPage);
        const typingBase = version, pendingText = '输入尚未完成\n请保留这段中文';
        await selectLayer(titleId, typingPage);
        await openRichText(editor(typingPage));
        const input = editor(typingPage).getByLabel('富文本内容', { exact: true });
        await beginSyntheticComposition(input, pendingText);
        await editor(typingPage).locator('[data-testid="save-version"]:disabled').waitFor();
        assert.equal(await editor(typingPage).getByTestId('poster-editor').getAttribute('data-dirty'), 'false', 'Input is pending outside the scene until composition and blur finish');
        await selectLayer(titleId); await replaceSelectedText(editor(), '外部更新后的正式标题'); await save();
        // Manual commits do not broadcast a version event in this Host. A real
        // comment mutation emits thread.updated, making the other Host reread
        // the authoritative document without reloading its focused iframe.
        await editor().getByRole('button', { name: '添加元素评论', exact: true }).click();
        await page.getByRole('textbox', { name: '批注内容', exact: true }).fill('输入保护验收：同步读取最新正式版本。');
        await page.getByRole('button', { name: '添加', exact: true }).click();
        await typingPage.getByRole('button', { name: '版本历史', exact: true }).filter({ hasText: new RegExp(`^v${version}$`) }).waitFor({ timeout: 30000 });
        await editor(typingPage).getByRole('alert').filter({ hasText: /冲突|版本/ }).waitFor({ timeout: 30000 });
        assert.equal(await input.inputValue(), pendingText);
        assert.equal(await editor(typingPage).getByTestId('poster-editor').getAttribute('data-version'), String(typingBase));
        assert.equal(await editor(typingPage).getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
        await input.dispatchEvent('compositionend', { data: pendingText }); await finishRichText(editor(typingPage));
        await editor(typingPage).getByTestId('save-version').click();
        await editor(typingPage).getByRole('alert').filter({ hasText: /冲突|正式版本已变化/ }).waitFor();
        assert.equal((await json(`/documents/${documentId}`, typingPage)).currentVersionIdx, version);
        assert.equal(((await snapshot()).elements[titleId] as TextElement).text, '外部更新后的正式标题');
        const backup = await download('poster', 'pending-input-conflict', typingPage);
        const restored = await importNativePoster(backup.bytes);
        assert.equal((restored.scene.elements[titleId] as TextElement).text, pendingText);
        await typingPage.screenshot({ path: join(output, 'pending-input-conflict.png'), fullPage: true });
      } finally { await lifecycle.release('desktop-typing-context'); }
    });
    await check('Two real Views retain local edits when the base version conflicts', async () => {
      rivalContext = await ownedContext('desktop-rival-context', contextOptions(browser, { storageState: await context.storageState() }));
      const rival = await rivalContext.newPage(); rivalPage = rival; await rival.goto(`${portal}/portal/#/d/${documentId}`); await ready(version, rival);
      await selectLayer(titleId, rival); await replaceSelectedText(editor(rival), '另一窗口尚未提交的草稿');
      await selectLayer(titleId); await replaceSelectedText(editor(), '主窗口正式版本'); await save();
      expectedRivalConflictUrl = `${base}/documents/${documentId}/versions`;
      await editor(rival).getByTestId('save-version').click();
      await editor(rival).getByRole('alert').filter({ hasText: /冲突|版本/ }).waitFor({ timeout: 30000 });
      assert.equal(await readSelectedText(editor(rival)), '另一窗口尚未提交的草稿');
      assert.equal((await snapshot()).elements[titleId]?.type, 'text'); assert.equal(((await snapshot()).elements[titleId] as TextElement).text, '主窗口正式版本');
      await rival.screenshot({ path: join(output, 'conflict.png'), fullPage: true });
    });
    await check('Photographic editorial template, family-preserving typography, real CAS reopen and exports', async () => {
      const previousDocumentId = documentId, previousVersion = version;
      await page.goto(`${portal}/portal/`);
      await page.getByRole('button', { name: '新建文档', exact: true }).click();
      await page.getByLabel('名称', { exact: true }).fill('摄影海报 · 秋日生活志');
      await page.getByLabel('文档类型', { exact: true }).selectOption(registration.documentType);
      await page.getByRole('button', { name: '创建', exact: true }).click();
      await page.waitForURL(/#\/d\//); documentId = decodeURIComponent(page.url().split('#/d/')[1]!.split('/')[0]!); version = 0;
      await ready(0);
      await editor().getByRole('button', { name: '摄影海报', exact: true }).click();
      await editor().getByTestId('template-october-editorial').locator('img.page-preview').waitFor({ timeout: 45000 });
      await editor().getByTestId('template-october-editorial').click();
      await editor().getByTestId('template-replace-page').click();
      await editor().locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor();
      await save();
      let photoScene = await snapshot();
      // CBOR maps intentionally decode with a null prototype; compare their values.
      assert.deepEqual(effectivePageSize(photoScene, photoScene.pageOrder[0]), { width: 1200, height: 1600 });
      assert.match(await editor().locator('.page-size-controls').innerText(), /当前页：1200 × 1600 px/, 'The active photograph page must show its actual size');
      const photo = Object.values(photoScene.elements).find(element => element.type === 'image' && element.slot?.key === 'editorial-photo') as ImageElement;
      assert(photo?.assetId && photo.slot?.state === 'filled');
      assert.equal(Object.keys(collectSBlobRefs(photoScene as never)).length, 1, 'Photo must be a real retained SBlob');
      const headlineId = Object.keys(photoScene.elements).find(id => { const e = photoScene.elements[id]; return e.type === 'text' && 'defaultStyle' in e && e.defaultStyle.fontId === 'bodoni-regular' && e.text === 'Make'; });
      assert(headlineId);
      await selectLayer(headlineId);
      let rich = await openRichText(editor());
      await rich.getByLabel('文字样式范围', { exact: true }).selectOption('whole');
      await rich.getByLabel('富文本字体', { exact: true }).selectOption('dm-bold');
      await finishRichText(editor());
      await save();
      assert.equal(((await snapshot()).elements[headlineId] as TextElement).defaultStyle.fontId, 'dm-bold');
      rich = await openRichText(editor());
      await rich.getByLabel('文字样式范围', { exact: true }).selectOption('whole');
      await rich.getByLabel('富文本字体', { exact: true }).selectOption('bodoni-regular');
      await finishRichText(editor());
      await save();
      photoScene = await snapshot();
      assert.equal((photoScene.elements[headlineId] as TextElement).defaultStyle.fontId, 'bodoni-regular');
      await page.reload(); await ready(version);
      assert.deepEqual(await snapshot(), photoScene, 'Reload must preserve photo and editable typography');
      await editor().locator('.canvas-loading').waitFor({ state: 'hidden' });
      assert(!await editor().locator('.canvas-footer').innerText().then(text => text.includes('文字溢出')));
      const photoPng = await download('png', 'photo-editorial');
      assert.equal(photoPng.bytes.readUInt32BE(16), 1200); assert.equal(photoPng.bytes.readUInt32BE(20), 1600);
      const photoSvg = await download('svg', 'photo-editorial');
      const photoSvgText = photoSvg.bytes.toString('utf8');
      assert(photoSvgText.includes(`id="${headlineId}"`) && photoSvgText.includes('<path d="') && !photoSvgText.includes('<text') && !photoSvgText.includes('@font-face'));
      const photoSource = photoManifest.find(resource => resource.id === 'october-still-life'); assert(photoSource);
      assert.equal(photoScene.assets[photo.assetId!].mediaType, photoSource.mediaType);
      assert(photoSvg.bytes.toString('utf8').includes(`data:${photoSource.mediaType};base64,`));
      const photoNative = await download('poster', 'photo-editorial');
      const restored = await importNativePoster(photoNative.bytes);
      assert.equal(Object.keys(restored.scene.assets).length, 1);
      assert.deepEqual(Buffer.from(restored.assets[photo.assetId!]), await readFile(join(ROOT, 'packages/view-poster/assets/photos', photoSource.file)));
      assert.equal((restored.scene.elements[headlineId] as TextElement).defaultStyle.fontId, 'bodoni-regular');
      await editor().getByRole('button', { name: '设计', exact: true }).click();
      await editor().getByRole('button', { name: '摄影海报', exact: true }).click();
      await page.screenshot({ path: join(output, 'photo-editorial-editor.png'), fullPage: true });
      await writeFile(join(output, 'photo-editorial-document.json'), JSON.stringify({ documentId, version, url: page.url() }, null, 2));
      documentId = previousDocumentId; version = previousVersion;
    });
    await check('Six curated templates render, edit independently, save and export through the real Host', async () => {
      await page.goto(`${portal}/portal/`);
      await page.getByRole('button', { name: '新建文档', exact: true }).click();
      await page.getByLabel('名称', { exact: true }).fill('Canva 风格参考 · 原创模板验收');
      await page.getByLabel('文档类型', { exact: true }).selectOption(registration.documentType);
      await page.getByRole('button', { name: '创建', exact: true }).click();
      await page.waitForURL(/#\/d\//); documentId = decodeURIComponent(page.url().split('#/d/')[1]!.split('/')[0]!); version = 0;
      await ready(0);
      const ids = ['modern-art-exhibit', 'editorial-newspaper', 'garden-party', 'vintage-announcement', 'handmade-process', 'planet-tomorrow'];
      const rendered = [];
      for (const id of ids) {
        const template = POSTER_TEMPLATES.find(value => value.id === id)!; assert(template);
        await editor().getByRole('button', { name: '设计', exact: true }).click();
        await editor().getByRole('button', { name: '全部', exact: true }).click();
        await editor().getByLabel('搜索模板', { exact: true }).fill(template.name);
        const card = editor().getByTestId(`template-${id}`);
        await card.locator('img.page-preview').waitFor({ timeout: 45000 });
        assert.equal(await editor().locator('.design-template').count(), 1, 'Template search must find the intended design');
        await card.click(); await editor().getByTestId('template-replace-page').click();
        await editor().locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor(); await save();
        const saved = await snapshot();
        assert.equal(Object.keys(saved.assets).length, 0, 'Curated artwork stays editable without flattened stock images');
        assert(Object.values(saved.elements).some(element => element.type === 'path'));
        await editor().locator('.canvas-loading').waitFor({ state: 'hidden' });
        assert(!((await editor().locator('.canvas-footer').innerText()).includes('文字溢出')), `${template.name} must fit its text frames`);
        const slot = Object.entries(saved.elements).find(([, element]) => element.type === 'text' && element.slot?.state === 'placeholder'); assert(slot);
        await selectLayer(slot[0]);
        await replaceSelectedText(editor(), '11.08'); await save();
        assert.equal(((await snapshot()).elements[slot[0]] as TextElement).text, '11.08');
        await editor().getByRole('button', { name: '撤销', exact: true }).click(); await save();
        assert.deepEqual(await snapshot(), saved, 'A curated text edit must undo independently');
        await page.reload(); await ready(version);
        assert.deepEqual(await snapshot(), saved, 'A new template must survive a real Host reopen');
        const png = await download('png', id);
        const size = effectivePageSize(saved, saved.pageOrder[0]);
        assert.equal(png.bytes.readUInt32BE(16), size.width); assert.equal(png.bytes.readUInt32BE(20), size.height);
        const native = await download('poster', id), restored = await importNativePoster(native.bytes);
        assert.deepEqual(JSON.parse(JSON.stringify(restored.scene.elements)), JSON.parse(JSON.stringify(saved.elements)), 'Native export must preserve every editable layer');
        rendered.push({ id, name: template.name, width: size.width, height: size.height, elements: Object.keys(saved.elements).length });
      }
      await editor().getByRole('button', { name: '设计', exact: true }).click();
      await editor().getByRole('button', { name: '全部', exact: true }).click();
      await editor().getByLabel('搜索模板', { exact: true }).fill('');
      await page.screenshot({ path: join(output, 'curated-editor.png'), fullPage: true });
      await writeFile(join(output, 'curated-templates.json'), JSON.stringify(rendered, null, 2));
      const gallery = await ownedPage('desktop-gallery-page');
      try {
        await gallery.setViewportSize({ width: 1380, height: 1440 });
        const cards = await Promise.all(rendered.map(async template => `<figure><img src="data:image/png;base64,${(await readFile(join(output, `${template.id}.png`))).toString('base64')}"/><figcaption>${template.name}</figcaption></figure>`));
        await gallery.setContent(`<html lang="zh-CN"><style>*{box-sizing:border-box}body{margin:0;padding:36px;background:#f1f0ea;color:#24463a;font:20px 'Microsoft YaHei',sans-serif}h1{font-size:30px;margin:0 0 8px}p{margin:0 0 24px;font-size:15px;color:#55544c}main{display:grid;grid-template-columns:repeat(3,1fr);gap:24px}figure{margin:0;background:white;padding:12px;border:1px solid #deddd5;border-radius:7px}img{display:block;width:100%}figcaption{padding:12px 0 4px}</style><h1>Poster · 六种新的设计表达</h1><p>真实 Host PNG 导出 · 1080 × 1440 · 每一层均可编辑</p><main>${cards.join('')}</main></html>`);
        await gallery.locator('img').evaluateAll(async elements => { await Promise.all(elements.map(element => (element as HTMLImageElement).decode())); });
        await gallery.screenshot({ path: join(output, 'curated-template-contact-sheet.png'), fullPage: true });
      } finally { await lifecycle.release('desktop-gallery-page'); }
    });
    await check('UniDocs theme matches real controls and preserves artwork colors', async () => {
      const before = await snapshot();
      const colors = await editor().getByTestId('poster-editor').evaluate(element => {
        const css = (selector: string) => getComputedStyle(element.querySelector(selector)!);
        return { toolbar: css('.toolbar').backgroundColor, button: css('.button.primary').backgroundColor, radius: css('.button.primary').borderRadius,
          selected: css('.rail button.active').backgroundColor, text: getComputedStyle(element).color, font: getComputedStyle(element).fontFamily };
      });
      assert.equal(colors.toolbar, 'rgb(255, 255, 255)'); assert.equal(colors.button, 'rgb(36, 70, 58)');
      assert.equal(colors.radius, '6px'); assert.equal(colors.selected, 'rgb(232, 235, 227)');
      assert.equal(colors.text, 'rgb(36, 37, 34)'); assert(colors.font.includes('Noto Sans SC'));
      await editor().getByLabel('搜索模板', { exact: true }).focus();
      const focus = await editor().locator('.search-field').evaluate(element => ({ style: getComputedStyle(element).outlineStyle, color: getComputedStyle(element).outlineColor }));
      assert.equal(focus.style, 'solid'); assert.equal(focus.color, 'rgb(36, 70, 58)');
      assert.deepEqual(await snapshot(), before, 'Editor theme must not recolor poster artwork');
      await writeFile(join(output, 'unidocs-theme.json'), JSON.stringify({ colors, focus }, null, 2));
    });
    await check('Sixteen new SVG resources search, decode, retain CAS bytes and export after reopen', async () => {
      const categories = ['手绘装饰', '手作拼贴', '细线植物', '复古边框'];
      const additions = SVG_RESOURCES.filter(resource => categories.includes(resource.category));
      assert.equal(additions.length, 16);
      const before = await snapshot();
      await editor().getByRole('button', { name: '素材', exact: true }).click();
      await editor().getByRole('button', { name: '全部', exact: true }).click();
      await editor().getByLabel('搜索素材', { exact: true }).fill('');
      for (const resource of additions) {
        await editor().getByLabel('搜索素材', { exact: true }).fill(resource.name);
        const button = editor().getByRole('button', { name: `添加素材 ${resource.name}`, exact: true });
        assert.equal(await editor().locator('.asset-grid button').count(), 1);
        await button.locator('img').evaluate(async element => { await (element as HTMLImageElement).decode(); });
        await button.click();
        await editor().locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(before.elements).length + additions.indexOf(resource) + 1}"]`).waitFor();
      }
      await save(); const saved = await snapshot();
      assert.equal(Object.keys(saved.assets).length, 16); assert.equal(Object.keys(collectSBlobRefs(saved as never)).length, 16);
      await page.reload(); await ready(version); assert.deepEqual(await snapshot(), saved);
      const native = await download('poster', 'curated-svg-library'), restored = await importNativePoster(native.bytes);
      assert.equal(Object.keys(restored.assets).length, 16);
      for (const [id, bytes] of Object.entries(restored.assets)) {
        assert.equal(Buffer.from(bytes).readUInt32BE(16), 480); assert.equal(Buffer.from(bytes).readUInt32BE(20), 480);
        assert.equal(bytes.length, saved.assets[id].byteLength, 'Retained resource bytes must match their saved metadata');
      }
      const svg = await download('svg', 'curated-svg-library');
      assert.equal((svg.bytes.toString('utf8').match(/data:image\/png;base64,/g) ?? []).length, 16);
      await writeFile(join(output, 'curated-resources.json'), JSON.stringify(additions.map(({ id, name, category }) => ({ id, name, category })), null, 2));
    });
    await runEditableComponentsE2e({ page, editor: editor(), save: () => save(), snapshot: () => snapshot(), download: (format, name) => download(format, name), selectLayer: id => selectLayer(id), output, check, reload: async () => { await page.reload(); await ready(version); } });
    await runViewportCameraE2e({ page, editor: editor(), save: () => save(), snapshot: () => snapshot(), download: (format, name) => download(format, name), selectLayer: id => selectLayer(id), output, check, reload: async () => { await page.reload(); await ready(version); } });
    await runTemplateSetsE2e({ page, editor: editor(), save: () => save(), snapshot: () => snapshot(), download: (format, name) => download(format, name), selectLayer: id => selectLayer(id), output, check, reload: async () => { await page.reload(); await ready(version); } });
    await runPremiumTemplatesE2e({ page, editor: editor(), save: () => save(), snapshot: () => snapshot(), download: (format, name) => download(format, name), selectLayer: id => selectLayer(id), output, check, reload: async () => { await page.reload(); await ready(version); } });
    await runPremiumSetsE2e({ page, editor: editor(), save: () => save(), snapshot: () => snapshot(), download: (format, name) => download(format, name), selectLayer: id => selectLayer(id), output, check, reload: async () => { await page.reload(); await ready(version); } });
    await runDiagnosticsE2e({ page, editor: editor(), save: () => save(), snapshot: () => snapshot(), download: (format, name) => download(format, name), selectLayer: id => selectLayer(id), output, check, reload: async () => { await page.reload(); await ready(version); } });
    await runM4DesignE2e({ page, editor: editor(), save: () => save(), snapshot: () => snapshot(), download: (format, name) => download(format, name), selectLayer: id => selectLayer(id), output, check, reload: async () => { await page.reload(); await ready(version); } });
    await runM5PrintExportE2e({ page, editor: editor(), save: () => save(), snapshot: () => snapshot(), download: (format, name) => download(format, name), selectLayer: id => selectLayer(id), output, check, reload: async () => { await page.reload(); await ready(version); } });
    await runM5PdfRpcE2e({ page, editor: editor(), save: () => save(), snapshot: () => snapshot(), download: (format, name) => download(format, name), selectLayer: id => selectLayer(id), output, check, reload: async () => { await page.reload(); await ready(version); } });
    await runM5PdfBatchesE2e({ page, editor: editor(), save: () => save(), snapshot: () => snapshot(), download: (format, name) => download(format, name), selectLayer: id => selectLayer(id), output, check, reload: async () => { await page.reload(); await ready(version); } });
    await runMigrationE2e({ page, registration, output, check });
    await runCapacityE2e({ page, registration, output, check });
    await runResourcesE2e({ page, registration, output, check });
    await runM3MigrationE2e({ page, registration, output, check, observePage });
    await runM3ResizeE2e({ page, registration, output, check, observePage });
    await runM4MigrationE2e({ page, registration, output, check, observePage });
    await runM6MergeChecks({ page, registration, output, check });
    await runM6MergeBoundaryChecks({ page, registration, output, check });
    await check('M6 native IndexedDB and Web Locks preserve recovery across explicit fault cases', async () => {
      const evidence = await runM6HostChecks({ browser, hostRoot: resolve(process.env.UNIDOCS_ROOT ?? join(ROOT, '.local/upstream/unidocs')), output, identity });
      assert.equal(evidence.passed, true, 'All prepared Host recovery fault cases must pass');
    });
    await runM6AgentHandoffChecks({ page, registration, output, check, fixture, provenance });
    assert.deepEqual(checks.map(row => row.name), businessStages.stages, 'Every original business stage and loop instance must execute once and in order');
    stage = 'M7 keyboard workflow';
    const keyboardPage = await ownedPage('desktop-keyboard-page');
    try { await runM7KeyboardE2e(keyboardPage, registration, output); } finally { await lifecycle.release('desktop-keyboard-page'); }
    assert.deepEqual(fixture.errors, [], 'No unexpected local model fixture requests or failed tool assertions');
    assert.deepEqual(failures, [], 'No browser JavaScript exceptions');
    if (identity) { await assertHostUnchanged(ROOT, identity.host); await assertRuntimeUnchanged(ROOT, identity.runtime); }
  }, failureArtifacts: async () => {
    if (!page || page.isClosed()) return;
    await lifecycle.attempt(() => page.screenshot({ path: join(`${output}-private`, 'failure.png'), fullPage: true }));
    const frames = await Promise.all(page.frames().map(async frame => ({ url: frame.url(), text: await frame.locator('body').innerText({ timeout: 3000 }).catch(error => { lifecycle.fail(error); return '<unavailable>'; }) })));
    await writeFile(join(`${output}-private`, 'failure.json'), JSON.stringify({ stage, documentId, version, frames, failures: lifecycle.errors.map(String) }, null, 2) + '\n');
  }, collect: async () => {
    if (checks.length !== businessStages.stages.length) return;
    async function bindEvidence(path: string, manifest: Record<string, { bytes: number; sha256: string }>): Promise<void> {
      for (const entry of await readdir(join(output, path), { withFileTypes: true })) {
        const child = `${path}/${entry.name}`;
        if (entry.isDirectory()) await bindEvidence(child, manifest);
        else if (entry.isFile()) { const bytes = await readFile(join(output, child)); manifest[child] = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }; }
        else throw new Error('Milestone evidence must be ordinary files/directories');
      }
    }
    for (const name of ['m5-print-export', 'm5-pdf-rpc', 'm5-pdf-batches']) await bindEvidence(name, m5Evidence);
    for (const name of ['m6-merge', 'm6-merge-boundaries', 'm6-host-checks', 'm6-agent-handoff']) await bindEvidence(name, m6Evidence);
    await bindEvidence('m7-keyboard', m7Evidence);
    await bindEvidence('m7-merge', m7Evidence);
  }, publish: async finalLifecycle => {
    await writeFile(join(output, 'report.json'), JSON.stringify({ passed: finalLifecycle.outcome === 'complete', status: finalLifecycle.outcome, startedAt: new Date(start).toISOString(), finishedAt: finalLifecycle.finalizedAt, durationMs: Date.now() - start, documentId, version, registration, provenance, execution, checks, failures, consoleDiagnostics, pageErrorDiagnostics, requestFailedDiagnostics, m5Evidence, m6Evidence, m7Evidence,
      lifecycle: finalLifecycle, lifecycleFailures: lifecycle.errors.map(String), cleanupErrors: finalLifecycle.cleanup.flatMap(row => row.failure ? [row.failure] : []), ...(finalLifecycle.primaryFailure ? { error: finalLifecycle.primaryFailure } : {}), stage,
      limitations: ['Physical IME, software keyboard and screen-reader testing: not-run. Browser composition events are synthetic.', 'Phone/tablet catalog acceptance is reported separately in the browser matrix; this desktop suite retains its narrow embedded-panel regression.', 'Agent handoff uses an explicit loopback scripted-model fixture with the actual Worker, Host and CAS. No external model run is claimed by this browser suite.'] }, null, 2) + '\n');
  } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const output = resolve(process.env.POSTER_E2E_OUTPUT ?? join(ROOT, '.local/e2e'));
  if (process.env.POSTER_REGISTRATION) throw new Error('Full E2E requires its own real Host and explicit local model fixture. Unset POSTER_REGISTRATION and run pnpm test:e2e.');
  const identity = { host: await fingerprintHost(ROOT), runtime: await captureRuntimeIdentity(ROOT) };
  let fixture: Awaited<ReturnType<typeof createM6AgentModelFixture>>, stack: Awaited<ReturnType<typeof startPosterStack>>;
  const diagnostics = { pageErrors: [] as string[], unexpectedConsole: [] as string[] };
  const lifecycle = new VerificationLifecycle(MATRIX_ENGINE_RESOURCES, diagnostics);
  await runWithLifecycle({ lifecycle, business: async () => {
    fixture = await createM6AgentModelFixture(); lifecycle.own('matrix-model', () => fixture.close());
    stack = await startPosterStack({ output: join(output, 'stack'), portOffset: Number(process.env.POSTER_PORT_OFFSET ?? 100),
      includeLegacyV1: true, includeLegacyV2: true, includeLegacyV3: true, localModelFixture: { origin: fixture.origin, model: fixture.model } });
    lifecycle.own('matrix-stack', () => stack.dispose());
    await runBrowserE2e(stack.registration, output, identity, fixture, browserProfile(process.env.POSTER_BROWSER ?? 'chromium'));
  }, collect: async () => { if (fixture) diagnostics.unexpectedConsole.push(...fixture.errors); }, publish: async evidence => {
    await mkdir(`${output}-private`, { recursive: true });
    await writeFile(join(`${output}-private`, 'runner-lifecycle.json'), JSON.stringify(evidence, null, 2) + '\n');
  } });
}
