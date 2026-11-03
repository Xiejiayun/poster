import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { PosterRegistration } from '../../scripts/dev-local.ts';
import type { VerificationEnvironment } from '../../scripts/provenance.ts';
import { importNativePoster, effectivePageSize, toDraftScene } from '@unidocs/doctype-poster';
import { browserProvenance, contextOptions, expectedHostCspConsole, expectedHttpConsole, launchProfile, type BrowserProfile, type RunIdentity } from './browser-profiles.ts';
import { activate, createWorkflow, enterText, M7_IFRAME, ready, verifyMobileVectorPdf, verifyWorkflowPdf, visibleDialog } from './m7-workflow.ts';
import { runM7CanvasGestures } from './m7-canvas-gestures.ts';
import { runM7MergeWorkflow } from './m7-merge-workflow.ts';
import { beginSyntheticComposition } from './synthetic-composition.ts';
import { inspectTemplateDetailReachability } from './template-detail-reachability.ts';
import type { BrowserContext, Page } from 'playwright';
import { MOBILE_RESOURCES, VerificationLifecycle, observeOwnedContext, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';
export const MOBILE_CASES = ['real-catalog-entry', 'touch-template-and-panels', 'synthetic-composition-gate', 'touch-gestures', 'save-catalog-and-cookie-only-reopen', 'host-navigation-focus', 'host-discussion-retention', 'portrait-landscape-dialogs', 'native-png-pdf-downloads', 'invalid-input-preserves-draft', 'real-conflict-and-backup', 'merge-continuation'] as const;

export async function runM7MobileE2e(registration: PosterRegistration, output: string, environment: VerificationEnvironment, profile: BrowserProfile, execution?: RunIdentity): Promise<void> {
  assert(profile.name === 'phone' || profile.name === 'tablet'); await mkdir(output, { recursive: true });
  let browser!: Awaited<ReturnType<typeof launchProfile>>, context!: BrowserContext, page!: Page;
  let provenance: ReturnType<typeof browserProvenance> | undefined;
  const errors: string[] = [], diagnostics: { text: string; url: string; attribution: string }[] = [], checks: { id: string; passed: true; milliseconds: number }[] = [];
  const finalDiagnostics = { pageErrors: [] as string[], unexpectedConsole: [] as string[] };
  const lifecycle = new VerificationLifecycle(MOBILE_RESOURCES, finalDiagnostics);
  const directory = join(output, 'm7-mobile'), privateDirectory = `${output}-private`; await mkdir(privateDirectory, { recursive: true });
  let conflictEndpoint = '', report: Record<string, unknown> = {}, stage = 'setup';
  const observe = (target: typeof page) => {
    target.on('pageerror', error => { errors.push(error.message); finalDiagnostics.pageErrors.push(error.message); });
    target.on('console', message => {
      if (message.type() !== 'error') return;
      const text = message.text(), url = message.location().url;
      const csp = expectedHostCspConsole(profile.engine, text, url, registration.urls.portal);
      const cas = url === conflictEndpoint && expectedHttpConsole(profile.engine, text, 409);
      const attribution = csp ? 'existing Host CSP probe' : cas ? 'intentional stale-base Platform CAS rejection' : 'unexpected';
      diagnostics.push({ text, url, attribution }); if (attribution === 'unexpected') { errors.push(text); finalDiagnostics.unexpectedConsole.push(text); }
    });
  };
  const step = async (id: typeof MOBILE_CASES[number], work: () => Promise<void>) => { stage = id; console.log(`[m7] ${profile.engine}-${profile.name} ${id}`); const at = Date.now(); await work(); assert.deepEqual(errors, []); checks.push({ id, passed: true, milliseconds: Date.now() - at }); };
  const startedAt = new Date().toISOString();
  let flow!: Awaited<ReturnType<typeof createWorkflow>>, textId = '';
  const artifacts: Record<string, { bytes: number; sha256: string }> = {};
  await runWithLifecycle({ lifecycle, business: async () => {
    browser = await launchProfile(profile, environment, registration); lifecycle.own('mobile-browser', () => browser.close());
    provenance = browserProvenance(browser, environment);
    context = await browser.newContext(contextOptions(browser)); lifecycle.own('mobile-context', () => context.close());
    observeOwnedContext(context, observe); page = await context.newPage();
    await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    lifecycle.own('mobile-trace', () => context.tracing.stop({ path: join(privateDirectory, 'trace.zip') }));
    await step('real-catalog-entry', async () => {
      flow = await createWorkflow(page, registration, directory, 'touch', `M7 ${profile.engine} ${profile.name}`);
      assert.deepEqual(page.viewportSize(), profile.viewport); assert(await page.locator(M7_IFRAME).isVisible());
      const frame = await flow.view.getByTestId('poster-editor').evaluate(() => ({ width: innerWidth, height: innerHeight, touchPoints: navigator.maxTouchPoints,
        coarsePointer: matchMedia('(pointer: coarse)').matches, anyCoarsePointer: matchMedia('(any-pointer: coarse)').matches }));
      assert(frame.width <= profile.viewport.width && frame.width > 250 && frame.height > 100);
      assert(Number.isSafeInteger(frame.touchPoints) && frame.touchPoints >= 0); assert.equal(frame.coarsePointer, true); assert.equal(frame.anyCoarsePointer, true);
      await flow.view.getByTestId('poster-editor').evaluate(root => {
        const events: { type: string; isTrusted: boolean; pointerType?: string; touches?: number }[] = [];
        Object.defineProperty(root, '__posterM7TouchEvents', { value: events });
        for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchend']) root.addEventListener(type, event => {
          if (events.length < 20) events.push({ type: event.type, isTrusted: event.isTrusted,
            ...('pointerType' in event ? { pointerType: (event as PointerEvent).pointerType } : {}), ...('touches' in event ? { touches: (event as TouchEvent).touches.length } : {}) });
        }, { capture: true });
      });
      const sandbox = await page.locator(M7_IFRAME).getAttribute('sandbox');
      const isolation = await flow.view.getByTestId('poster-editor').evaluate(() => {
        let parentAccessError = ''; try { void parent.document; } catch (error) { parentAccessError = error instanceof Error ? error.name : 'unknown'; }
        return { origin: window.origin, parentAccessError };
      });
      assert.equal(sandbox, 'allow-scripts'); assert.deepEqual(isolation, { origin: 'null', parentAccessError: 'SecurityError' });
      report.entry = { catalogCreated: true, documentId: flow.documentId, viewport: page.viewportSize(), frame, opaqueOrigin: true, sandbox, isolation };
    });
    const { view } = flow;
    await step('touch-template-and-panels', async () => {
      await activate(page, view.getByRole('button', { name: '设计', exact: true }), 'touch');
      const touchEvents = await view.getByTestId('poster-editor').evaluate(root =>
        (root as HTMLElement & { __posterM7TouchEvents: { type: string; isTrusted: boolean; pointerType?: string; touches?: number }[] }).__posterM7TouchEvents);
      for (const type of ['pointerdown', 'pointerup']) assert(touchEvents.some(event => event.type === type && event.isTrusted && event.pointerType === 'touch'));
      assert(touchEvents.some(event => event.type === 'touchstart' && event.isTrusted && event.touches === 1));
      assert(touchEvents.some(event => event.type === 'touchend' && event.isTrusted && event.touches === 0));
      report.touchInput = { target: 'real-host-view-design-panel', events: touchEvents };
      await enterText(page, view.getByLabel('搜索模板', { exact: true }), '摄影', 'touch');
      // A real licensed photo template retains original resource bytes in all
      // mobile save/reopen/download checks below.
      await enterText(page, view.getByLabel('搜索模板', { exact: true }), '', 'touch');
      await activate(page, view.getByTestId('template-autumn-event-kit'), 'touch');
      report.templateDetail = await inspectTemplateDetailReachability(view, 'autumn-event-kit', target => activate(page, target, 'touch'));
      await activate(page, view.getByTestId('template-detail-back'), 'touch');
      await activate(page, view.getByTestId('template-atelier-editorial'), 'touch');
      await activate(page, view.getByTestId('template-replace-page'), 'touch'); await ready(view); await flow.save();
      const scene = await flow.snapshot(); assert(Object.keys(scene.assets).length > 0);
      textId = Object.keys(scene.elements).find(id => scene.elements[id].type === 'text')!; assert(textId); await flow.selectLayer(textId);
      assert(await view.getByLabel('图层名称', { exact: true }).isVisible());
      for (const name of ['保存版本', '设计检查', '导出设置']) {
        const box = await view.getByRole('button', { name, exact: true }).boundingBox(); assert(box); assert(box.width >= 44 && box.height >= 44, `${name} requires a 44px touch target`);
      }
    });
    await step('synthetic-composition-gate', async () => {
      await activate(page, view.getByRole('button', { name: '编辑富文本与弧文…', exact: true }), 'touch');
      const input = view.getByLabel('富文本内容', { exact: true }); await beginSyntheticComposition(input, '移动中文');
      assert(await view.getByRole('button', { name: '完成编辑', exact: true }).isDisabled(), 'Unfinished composition cannot commit the text transaction');
      assert.equal(await view.getByTestId('save-version').isDisabled(), true); await input.press('Escape');
      assert(await view.getByRole('dialog', { name: '富文本编辑', exact: true }).isVisible(), 'Composition Escape cannot dismiss the transaction');
      await input.dispatchEvent('compositionend', { data: '移动中文' }); await activate(page, view.getByRole('button', { name: '完成编辑', exact: true }), 'touch');
      await flow.save(); const text = (await flow.snapshot()).elements[textId]; assert(text.type === 'text'); assert.equal(text.text, '移动中文');
    });
    await step('touch-gestures', async () => {
      const returnCanvas = view.getByRole('button', { name: '返回画布', exact: true }); if (await returnCanvas.isVisible()) await returnCanvas.tap();
      await view.locator('.canvas-viewport canvas').first().waitFor({ state: 'visible', timeout: 90000 });
      const gestureChecks: string[] = [];
      report.gestures = await runM7CanvasGestures({ page, editor: view, output, download: flow.download, save: flow.save, snapshot: flow.snapshot, selectLayer: flow.selectLayer,
        check: async (name, work) => { await work(); gestureChecks.push(name); } });
      assert(gestureChecks.length > 0); report.gestureChecks = gestureChecks;
    });
    await step('save-catalog-and-cookie-only-reopen', async () => {
      const before = await flow.native('before-reopen'); await flow.save(); const saved = await flow.snapshot();
      await page.goto(`${registration.urls.portal}/portal/`); await activate(page, page.locator(`a[href*="${flow.documentId}"]`).first(), 'touch'); await ready(view, flow.version());
      assert.deepEqual(await flow.native('catalog-reopen'), before); assert.deepEqual(await flow.snapshot(), saved);
      const fresh = await browser.newContext(contextOptions(browser));
      lifecycle.own('mobile-fresh-context', () => fresh.close()); observeOwnedContext(fresh, observe);
      try {
        await fresh.addCookies(await context.cookies()); const target = await fresh.newPage(); await target.goto(flow.url); const freshView = target.frameLocator(M7_IFRAME); await ready(freshView, flow.version());
        await freshView.getByLabel('导出格式', { exact: true }).selectOption('poster'); const pending = target.waitForEvent('download'); await freshView.getByTestId('export').tap();
        const item = await pending, path = join(directory, 'cookie-only-reopen.poster'); await item.saveAs(path);
        assert.deepEqual(await importNativePoster(await readFile(path)), before, 'Cookie-only context must retrieve formal content and original resources through Host APIs');
      } finally { await lifecycle.release('mobile-fresh-context'); }
    });
    await step('host-navigation-focus', async () => {
      const before = await flow.native('before-host-navigation'), origin = await view.getByTestId('poster-editor').evaluate(() => performance.timeOrigin);
      await page.setViewportSize({ width: 390, height: 844 });
      const trigger = page.getByRole('button', { name: '打开主导航', exact: true }), dialog = page.getByRole('dialog', { name: '主导航', exact: true });
      const composingBefore = await page.getByRole('textbox', { name: '批注内容', exact: true }).count();
      const discussionBefore = await page.getByRole('button', { name: '讨论与批注', exact: true }).getAttribute('aria-expanded');
      await trigger.tap(); await dialog.waitFor(); assert.equal(await dialog.evaluate(node => node.contains(document.activeElement)), true);
      await page.keyboard.press('c'); assert.equal(await page.getByRole('textbox', { name: '批注内容', exact: true }).count(), composingBefore);
      assert.equal(await page.getByRole('button', { name: '讨论与批注', exact: true, includeHidden: true }).getAttribute('aria-expanded'), discussionBefore, 'Host C cannot open a background comment through modal navigation');
      const controls = await dialog.locator('a[href],button:not(:disabled),[tabindex="0"]').count();
      const nativeFocus = () => dialog.evaluate(node => { const document = node.ownerDocument, active = document.activeElement;
        return { tag: active?.tagName ?? '', id: active?.id ?? '', contained: node.contains(active), hasFocus: document.hasFocus(), modal: node.matches(':modal') }; });
      const focusObservations: Awaited<ReturnType<typeof nativeFocus>>[] = [];
      for (let i = 0; i < controls + 2; i++) {
        await page.keyboard.press('Tab'); const focus = await nativeFocus(); focusObservations.push(focus); assert.equal(focus.modal, true);
        if (!focus.contained) {
          // Native modal Tab navigation may enter browser UI. This is allowed
          // only while the document has lost focus and the modal remains open.
          assert.equal(focus.hasFocus, false); assert.equal(focus.tag, 'BODY');
          await page.keyboard.press('Tab'); const returned = await nativeFocus(); focusObservations.push(returned);
          assert.equal(returned.hasFocus, true); assert.equal(returned.contained, true); assert.equal(returned.modal, true);
        }
      }
      await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' }); assert.equal(await trigger.evaluate(node => node === document.activeElement), true);
      await trigger.tap(); await dialog.getByRole('link', { name: /我的作品/ }).tap(); await dialog.waitFor({ state: 'hidden' });
      const directoryUrl = page.url(); await trigger.tap(); await dialog.getByRole('link', { name: /我的作品/ }).tap(); await dialog.waitFor({ state: 'hidden' });
      assert.equal(page.url(), directoryUrl, 'Activating the current directory route must still close the drawer');
      assert.equal(await trigger.evaluate(node => node === document.activeElement), true);
      await page.locator(`a[href*="${flow.documentId}"]`).first().tap(); await ready(view, flow.version());
      const reopeningOrigin = await view.getByTestId('poster-editor').evaluate(() => performance.timeOrigin);
      await trigger.tap(); await page.setViewportSize({ width: 1280, height: 820 }); await dialog.waitFor({ state: 'hidden' });
      assert.equal(await page.locator('main').evaluate(node => node === document.activeElement), true);
      assert.equal(await view.getByTestId('poster-editor').evaluate(() => performance.timeOrigin), reopeningOrigin, 'Responsive navigation must not recreate the opaque View');
      await page.locator('#sidebar').getByRole('link', { name: /我的作品/ }).focus();
      await page.setViewportSize(profile.viewport);
      // Observe the Host's responsive focus handoff after its media/effect
      // update; never manufacture that state by focusing the trigger here.
      await trigger.and(page.locator(':focus')).waitFor({ state: 'visible', timeout: 90_000 });
      assert.equal(await trigger.evaluate(node => node === document.activeElement), true, 'A hidden desktop sidebar must return focus to the compact navigation trigger');
      assert.deepEqual(await flow.native('after-host-navigation'), before);
      report.hostNavigation = { testedViewport: { width: 390, height: 844 }, wideViewport: { width: 1280, height: 820 }, initialTimeOrigin: origin, afterCatalogTimeOrigin: reopeningOrigin,
        domFocusContained: true, nativeModalFocus: { controls, observations: focusObservations, browserUiTransitions: focusObservations.filter(row => !row.contained).length },
        escapeRestored: true, sameRouteClosed: true, responsiveViewPreserved: true, compactFocusRestored: true, modalShortcutBlocked: true };
    });
    await step('host-discussion-retention', async () => {
      await flow.selectLayer(textId); await enterText(page, view.getByLabel('图层名称', { exact: true }), '讨论开关保留草稿', 'touch'); await view.getByLabel('图层名称', { exact: true }).blur();
      const before = await flow.native('before-discussion'), origin = await view.getByTestId('poster-editor').evaluate(() => performance.timeOrigin);
      const toggle = page.getByRole('button', { name: '讨论与批注', exact: true }); await toggle.tap();
      const discussion = page.locator('#document-discussion'); await discussion.waitFor({ state: 'visible' }); assert.notEqual(await discussion.getAttribute('aria-modal'), 'true');
      await page.getByRole('button', { name: '关闭讨论面板', exact: true }).tap(); await discussion.waitFor({ state: 'hidden' });
      assert.equal(await view.getByTestId('poster-editor').evaluate(() => performance.timeOrigin), origin); assert.deepEqual(await flow.native('after-discussion'), before);
      await view.locator('[data-testid="poster-editor"][data-dirty="true"][data-status="本地草稿已保存"]').waitFor({ timeout: 90000 });
      await page.reload(); await ready(view, flow.version());
      await view.locator('[data-testid="poster-editor"][data-dirty="true"][data-status="本地草稿已恢复"]').waitFor({ timeout: 90000 });
      assert.deepEqual(await flow.native('ordinary-draft-reloaded'), before); await flow.save();
      report.hostDiscussion = { nonmodal: true, draftRetained: true, viewRetained: true, ordinaryDraftReload: true };
    });
    await step('portrait-landscape-dialogs', async () => {
      const before = await flow.native('before-orientation'), orientations: { viewport: { width: number; height: number }; historyReadOnly: true; historyReturned: true }[] = [];
      for (const viewport of [{ width: profile.viewport.height, height: profile.viewport.width }, profile.viewport]) {
        await page.setViewportSize(viewport); assert.deepEqual(page.viewportSize(), viewport);
        for (const [label, close] of [['设计检查', '关闭设计检查'], ['导出设置', '关闭导出设置']] as const) {
          await activate(page, view.getByRole('button', { name: label, exact: true }), 'touch'); await visibleDialog(view, label);
          await activate(page, view.getByRole('dialog', { name: label, exact: true }).getByRole('button', { name: close, exact: true }), 'touch');
        }
        await page.getByRole('button', { name: '版本历史', exact: true }).tap(); await page.getByLabel('查看版本', { exact: true }).selectOption('0');
        const historical = page.frameLocator('iframe[title="历史版本 v0 · 文档视图"]'); await ready(historical, 0); assert(await historical.getByTestId('save-version').isDisabled());
        const compactReturn = page.getByRole('button', { name: '关闭版本历史并返回讨论', exact: true });
        await (await compactReturn.isVisible() ? compactReturn : page.getByRole('button', { name: '返回讨论', exact: true })).tap(); await ready(view, flow.version());
        orientations.push({ viewport, historyReadOnly: true, historyReturned: true });
      }
      assert.deepEqual(await flow.native('after-orientation'), before); report.orientations = orientations; await page.screenshot({ path: join(directory, 'portrait-editor.png'), fullPage: true });
    });
    await step('native-png-pdf-downloads', async () => {
      const snapshot = await flow.snapshot(), size = effectivePageSize(snapshot, snapshot.pageOrder[0]);
      const png = await flow.download('png', 'mobile-output'); assert.equal(png.bytes.readUInt32BE(16), size.width); assert.equal(png.bytes.readUInt32BE(20), size.height);
      const nativeFile = await flow.download('poster', 'mobile-output'), native = await importNativePoster(nativeFile.bytes); assert.deepEqual(native.scene, toDraftScene(snapshot)); assert.deepEqual(Object.keys(native.assets).sort(), Object.keys(snapshot.assets).sort());
      const pdf = await flow.download('pdf', 'mobile-output');
      report.output = { width: size.width, height: size.height, assets: Object.fromEntries(Object.entries(native.assets).map(([id, bytes]) => [id, createHash('sha256').update(bytes).digest('hex')])),
        pdfOutput: await verifyWorkflowPdf(page, directory, pdf, png, size, { photoNative: nativeFile }),
        strictVector: await verifyMobileVectorPdf(page, registration, directory) };
    });
    await step('invalid-input-preserves-draft', async () => {
      const before = await flow.native('before-invalid'); await view.getByTestId('native-upload').setInputFiles({ name: 'invalid.poster', mimeType: 'application/octet-stream', buffer: Buffer.from('{"format":"poster","schemaVersion":999}') });
      await view.getByRole('status').filter({ hasText: /无效|不支持|格式|失败/ }).waitFor(); assert.deepEqual(await flow.native('after-invalid'), before);
    });
    await step('real-conflict-and-backup', async () => {
      await flow.selectLayer(textId); const base = flow.version(), rival = await browser.newContext(contextOptions(browser));
      lifecycle.own('mobile-rival-context', () => rival.close()); observeOwnedContext(rival, observe);
      try {
        await rival.addCookies(await context.cookies()); const other = await rival.newPage(); await other.goto(flow.url); const otherView = other.frameLocator(M7_IFRAME); await ready(otherView, base);
        await otherView.getByRole('button', { name: '图层', exact: true }).tap(); await otherView.getByTestId(`layer-${textId}`).tap();
        if (!await otherView.getByLabel('图层名称', { exact: true }).isVisible()) await otherView.getByRole('button', { name: '属性面板', exact: true }).tap();
        await otherView.getByLabel('图层名称', { exact: true }).fill('移动远端保留'); await otherView.getByLabel('图层名称', { exact: true }).blur(); await otherView.getByTestId('save-version').tap(); await ready(otherView, base + 1);
        await view.getByLabel('图层名称', { exact: true }).fill('移动本地保留'); await view.getByLabel('图层名称', { exact: true }).blur();
        conflictEndpoint = `${flow.api}/versions`; const rejected = page.waitForResponse(response => response.url() === conflictEndpoint && response.request().method() === 'POST' && response.status() === 409);
        await view.getByTestId('save-version').tap(); await rejected; await view.getByRole('alert').filter({ hasText: '版本冲突' }).waitFor();
        const backup = await flow.native('conflict-backup'); assert.equal(backup.scene.elements[textId].name, '移动本地保留');
        assert.equal((await flow.snapshot(base + 1)).elements[textId].name, '移动远端保留');
        await page.screenshot({ path: join(directory, 'conflict.png'), fullPage: true });
        report.conflict = { localBackupRetained: true, remoteFormalRetained: true, rejectedStatus: 409, baseVersion: base, remoteVersion: base + 1 };
      } finally { await lifecycle.release('mobile-rival-context'); }
    });
    await step('merge-continuation', async () => { report.mergeContinuation = await runM7MergeWorkflow(page, registration, output, 'touch'); });
    assert.deepEqual(checks.map(row => row.id), [...MOBILE_CASES]); assert.deepEqual(errors, []);
  }, failureArtifacts: async () => {
    if (page && !page.isClosed()) await page.screenshot({ path: join(privateDirectory, 'failure.png'), fullPage: true });
  }, collect: async () => {
    async function bind(relative: string): Promise<void> {
      for (const entry of await readdir(join(output, relative), { withFileTypes: true })) {
        const path = `${relative}/${entry.name}`;
        if (entry.isDirectory()) await bind(path); else if (entry.isFile()) { const bytes = await readFile(join(output, path)); artifacts[path] = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }; } else throw new Error('Nonregular mobile evidence file');
      }
    }
    if (checks.length === MOBILE_CASES.length) { await bind('m7-mobile'); await bind('m7-canvas-gestures'); await bind('m7-merge'); }
  }, publish: async finalLifecycle => {
    const cleanupErrors = finalLifecycle.cleanup.flatMap(row => row.failure ? [row.failure] : []);
    await writeFile(join(output, 'report.json'), JSON.stringify({ ...report, schemaVersion: 1, passed: finalLifecycle.outcome === 'complete', status: finalLifecycle.outcome, startedAt,
      finishedAt: finalLifecycle.finalizedAt, stage, provenance, execution, registration, checks, errors, diagnostics, cleanupErrors, artifacts,
      lifecycle: finalLifecycle, failures: lifecycle.errors.map(String), ...(finalLifecycle.primaryFailure ? { error: finalLifecycle.primaryFailure } : {}),
      input: { tap: 'native-playwright-touchscreen', multiPointer: 'synthetic-browser-events', composition: 'synthetic-browser-events' },
      manual: { physicalIme: 'not-run', softwareKeyboard: 'not-run', screenReader: 'not-run' } }, null, 2) + '\n');
  } });
}
