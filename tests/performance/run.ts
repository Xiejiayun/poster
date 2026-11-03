import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, freemem, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { chromium, type FrameLocator, type Page } from 'playwright';
import { decodeSValue } from '@unidocs/svalue-codec';
import { BUILTIN_FONTS, clonePoster, exportNativePoster, importNativePoster, type PosterSnapshot } from '../../packages/doctype-poster/src/index.ts';
import { startPosterStack, type PosterRegistration } from '../../scripts/dev-local.ts';
import { registrationArtifacts } from '../../scripts/register.ts';
import { workerArtifactDigest } from '../../scripts/build-text-runtime.ts';
import { bindEvidenceFile, evidenceReader } from '../../scripts/evidence-files.ts';
import type { RunIdentity } from '../../scripts/verification-contract.ts';
import { VerificationLifecycle, observeOwnedContext } from '../../scripts/verification-lifecycle.ts';
import { PERFORMANCE_METHOD, performanceArtifactPaths, validatePerformanceEvidence, type PerformanceReport, type PerformanceScenario } from '../../scripts/performance-evidence.ts';
import { browserProfile, browserProvenance, contextOptions, expectedHostCspConsole, launchProfile } from '../e2e/browser-profiles.ts';
import { waitForSavedVersion } from '../e2e/save-ui.ts';
import { fingerprintSources, assertSourcesUnchanged } from '../../scripts/verify.ts';
import { fingerprintHost, captureRuntimeIdentity, assertHostUnchanged, assertRuntimeUnchanged } from '../../scripts/provenance.ts';
import { BUILTIN_FONT_ASSETS } from '../../packages/view-poster/src/font-assets.ts';
import { performanceScene, PERFORMANCE_SEED, PERFORMANCE_TARGET } from './scenes.ts';
import { armCanvasProbe, canvasProbeResult, waitForMarker, type CanvasLatency } from './canvas-probe.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const WARMUPS = 5, SAMPLES = 30;
const iframe = 'iframe[title="当前版本 · 文档视图"]';
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
interface LongTask { startTime: number; duration: number }
interface ObservationWindow extends Window { __posterLongTasks?: LongTask[]; __posterLongTaskObserver?: PerformanceObserver; __posterPhaseStart?: number }
interface Sample extends CanvasLatency { iteration: number; warmup: boolean; gesture: 'drag' | 'zoom' | 'undo'; mouseUpCommandToSettledMs?: number }
type ScenarioResult = PerformanceScenario;

function distribution(values: number[]) {
  assert(values.length >= SAMPLES);
  const sorted = [...values].sort((a, b) => a - b);
  return { samples: values.length, p50: sorted[Math.ceil(sorted.length * .50) - 1], p95: sorted[Math.ceil(sorted.length * .95) - 1], maximum: sorted.at(-1)! };
}

async function fontObservation(editor: FrameLocator, deliveredModules: ReadonlySet<string>) {
  const faces = await editor.locator('body').evaluate(() => [...document.fonts].map(face => ({ family: face.family.replaceAll('"', ''), weight: face.weight, status: face.status })));
  const loaded = Object.entries(BUILTIN_FONTS).filter(([id]) => deliveredModules.has(BUILTIN_FONT_ASSETS[id].module));
  const unique = new Map(loaded.map(([id, font]) => [font.digest, { id, file: BUILTIN_FONT_ASSETS[id].file, digest: font.digest }]));
  let bytes = 0;
  for (const asset of unique.values()) { const content = await readFile(join(ROOT, 'packages/view-poster/assets/fonts', asset.file)); assert.equal(sha256(content), asset.digest); bytes += content.length; }
  return { faces, deliveredModules: [...deliveredModules].sort(), sourceFontIds: loaded.map(([id]) => id), uniqueDecodedSourceBytes: bytes, uniqueSourceFiles: [...unique.values()] };
}

async function beginLongTaskPhase(page: Page) {
  await Promise.all(page.frames().map(frame => frame.evaluate(() => { (window as ObservationWindow).__posterPhaseStart = performance.now(); })));
}
async function longTasks(page: Page) {
  return Promise.all(page.frames().map(async (frame, index) => ({ index, ...await frame.evaluate(() => {
    const state = window as ObservationWindow, start = state.__posterPhaseStart ?? 0, end = performance.now();
    for (const entry of state.__posterLongTaskObserver?.takeRecords() ?? []) state.__posterLongTasks!.push({ startTime: entry.startTime, duration: entry.duration });
    return { supported: PerformanceObserver.supportedEntryTypes.includes('longtask'), timeOrigin: performance.timeOrigin, phaseStart: start, phaseEnd: end,
      tasks: (state.__posterLongTasks ?? []).filter(entry => entry.startTime >= start && entry.startTime < end) };
  }) })));
}

async function runScenario(registration: PosterRegistration, output: string, count: 100 | 500 | 2000, browser: Awaited<ReturnType<typeof chromium.launch>>): Promise<ScenarioResult> {
  const result: ScenarioResult = { count, samples: [], exports: {}, checks: [] };
  const diagnostics = { pageErrors: [] as string[], unexpectedConsole: [] as string[] };
  const lifecycle = new VerificationLifecycle(['performance-context'], diagnostics);
  let ownedPage: Page | undefined;
  try {
  const context = await browser.newContext(contextOptions(browser, { viewport: { width: 1800, height: 1200 }, deviceScaleFactor: 1 }));
  lifecycle.own('performance-context', () => context.close());
  observeOwnedContext(context, observed => {
    observed.on('pageerror', error => diagnostics.pageErrors.push(error.message));
    observed.on('console', message => {
      if (message.type() === 'error' && !expectedHostCspConsole('chromium', message.text(), message.location().url, registration.urls.portal)) diagnostics.unexpectedConsole.push(message.text());
    });
  });
  // Standard browser APIs only. No app state, injected mutations or private
  // rendering callbacks determine success or latency.
  await context.addInitScript(() => {
    const target = window as ObservationWindow;
    target.__posterLongTasks = [];
    if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      target.__posterLongTaskObserver = new PerformanceObserver(list => { for (const entry of list.getEntries()) target.__posterLongTasks!.push({ startTime: entry.startTime, duration: entry.duration }); });
      target.__posterLongTaskObserver.observe({ type: 'longtask', buffered: true });
    }
  });
  const page = await context.newPage(); ownedPage = page;
  const deliveredFontModules = new Set<string>(), knownFontModules = new Set(Object.values(BUILTIN_FONT_ASSETS).map(asset => asset.module));
  page.on('requestfinished', request => { const name = new URL(request.url()).pathname.split('/').at(-1)!; if (knownFontModules.has(name)) deliveredFontModules.add(name); });
  page.setDefaultTimeout(90_000);
  const editor = page.frameLocator(iframe), viewport = editor.locator('.canvas-viewport');
  const undo = editor.getByRole('button', { name: '撤销', exact: true });
  const redo = editor.getByRole('button', { name: '重做', exact: true });
  let documentId = '', version = 0;
  async function ready() {
    await editor.locator(`[data-testid="poster-editor"][data-version="${version}"]`).waitFor();
    await editor.locator('canvas').first().waitFor();
    await editor.locator('.canvas-loading').waitFor({ state: 'hidden' });
    assert.equal(await editor.locator('.canvas-error').count(), 0);
  }
  async function snapshot() {
    const bytes = await page.evaluate(async url => { const response = await fetch(url); if (!response.ok) throw new Error(`Snapshot HTTP ${response.status}`); return Array.from(new Uint8Array(await response.arrayBuffer())); }, `${registration.urls.portal}/api/v1/tenants/${registration.tenantId}/documents/${documentId}/versions/${version}/snapshot`);
    return decodeSValue(Uint8Array.from(bytes)) as unknown as PosterSnapshot;
  }
  async function save() {
    const expected = version + 1;
    await editor.getByTestId('save-version').click(); await waitForSavedVersion(editor, expected);
    const formalVersion = await page.evaluate(async url => {
      const response = await fetch(url); if (!response.ok) throw new Error(`Document HTTP ${response.status}`);
      return (await response.json() as { currentVersionIdx: unknown }).currentVersionIdx;
    }, `${registration.urls.portal}/api/v1/tenants/${registration.tenantId}/documents/${documentId}`);
    assert.equal(formalVersion, expected); version = expected;
    await ready();
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
  }
  async function download(format: 'poster' | 'png' | 'svg', name: string) {
    await editor.getByLabel('导出格式', { exact: true }).selectOption(format);
    const pending = page.waitForEvent('download', { timeout: 120_000 }), started = performance.now();
    await editor.getByTestId('export').click(); const item = await pending;
    const path = join(output, `${count}-${name}.${format}`); await item.saveAs(path);
    const milliseconds = performance.now() - started, bytes = await readFile(path);
    assert(bytes.length > 100); result.exports[name] = { milliseconds, byteLength: bytes.length, sha256: sha256(bytes) };
    return bytes;
  }
  async function point() {
    const box = await editor.locator('.page-wrap').boundingBox(); assert(box);
    const zoom = box.width / 1200;
    return { x: box.x + (PERFORMANCE_TARGET.x + PERFORMANCE_TARGET.width / 2) * zoom, y: box.y + (PERFORMANCE_TARGET.y + PERFORMANCE_TARGET.height / 2) * zoom, zoom };
  }
    const coldStart = performance.now();
    await page.goto(`${registration.urls.portal}/portal/`);
    await page.getByRole('button', { name: '新建文档', exact: true }).click();
    await page.getByLabel('名称', { exact: true }).fill(`Poster performance ${count}`);
    await page.getByLabel('文档类型', { exact: true }).selectOption(registration.documentType);
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await page.waitForURL(/#\/d\//); documentId = decodeURIComponent(page.url().split('#/d/')[1]!.split('/')[0]!);
    await ready();
    assert.equal(await page.locator(iframe).getAttribute('sandbox'), 'allow-scripts');
    result.coldBlankReadyMs = performance.now() - coldStart;
    result.coldBlankFonts = await fontObservation(editor, deliveredFontModules);
    assert.equal(deliveredFontModules.size, 0, 'A blank v4 document must not load font byte modules');
    const scene = performanceScene(count), native = await exportNativePoster(scene, {});
    result.sceneSha256 = sha256(native);
    const nativePath = join(output, `${count}-input.poster`); await writeFile(nativePath, native);
    await editor.getByTestId('native-upload').setInputFiles(nativePath);
    await editor.locator(`[data-testid="poster-editor"][data-element-count="${count}"]`).waitFor();
    // Keep resources and inspector closed so viewport geometry is repeatable.
    if ((await editor.getByTestId('poster-editor').getAttribute('class'))?.includes('panels-open')) await editor.getByLabel('切换素材面板', { exact: true }).click();
    // The fixed reference in this scene makes default snapping deterministic
    // while retaining its real candidate search cost.
    const snapping = editor.getByRole('button', { name: '自动吸附', exact: true });
    if (await snapping.getAttribute('aria-pressed') !== 'true') await snapping.click();
    await editor.getByRole('button', { name: '适合页面', exact: true }).click(); await waitForMarker(viewport);
    await editor.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 });
    assert.equal(await editor.locator('.canvas-error').count(), 0);
    const observedFonts = await fontObservation(editor, deliveredFontModules);
    assert.deepEqual(observedFonts.deliveredModules, [BUILTIN_FONT_ASSETS['noto-regular'].module]);
    assert.deepEqual(observedFonts.faces, [], 'V4 renders verified outlines without device FontFace activation');
    result.usedPageFonts = observedFonts;
    await save(); assert.deepEqual((await importNativePoster(await download('poster', 'before'))).scene, scene);
    result.checks.push('Native import and formal Host save retain every input element');
    const select = await point(); await page.mouse.click(select.x, select.y); await waitForMarker(viewport);
    result.measurementGeometry = await viewport.evaluate(element => ({ width: element.clientWidth, height: element.clientHeight, zoom: Number(element.getAttribute('data-camera-zoom')), dpr: devicePixelRatio }));
    await beginLongTaskPhase(page);
    for (let iteration = 0; iteration < WARMUPS + SAMPLES; iteration++) {
      const from = await point(); await page.mouse.move(from.x, from.y); await page.mouse.down();
      let latency: CanvasLatency, released = 0;
      try { await armCanvasProbe(viewport, 'drag'); await page.mouse.move(from.x + 32 * from.zoom, from.y); latency = await canvasProbeResult(viewport); }
      finally { released = performance.now(); await page.mouse.up(); }
      await waitForMarker(viewport, PERFORMANCE_TARGET.x + 32);
      result.samples.push({ ...latency!, iteration, warmup: iteration < WARMUPS, gesture: 'drag', mouseUpCommandToSettledMs: performance.now() - released });
      // Undo bounds accumulated history identically in both runs. It is an
      // actual editor action, never a private-state reset.
      await viewport.focus(); await armCanvasProbe(viewport, 'undo', -32, 32);
      await page.keyboard.press('Control+z');
      result.samples.push({ ...await canvasProbeResult(viewport), iteration, warmup: iteration < WARMUPS, gesture: 'undo' });
      await waitForMarker(viewport);
    }
    result.dragAndUndoLongTasks = await longTasks(page); await beginLongTaskPhase(page);
    for (let iteration = 0; iteration < WARMUPS + SAMPLES; iteration++) {
      const anchor = await point(); await page.mouse.move(anchor.x, anchor.y);
      await page.keyboard.down('Control');
      try { await armCanvasProbe(viewport, 'zoom'); await page.mouse.wheel(0, iteration % 2 === 0 ? -320 : 320); result.samples.push({ ...await canvasProbeResult(viewport), iteration, warmup: iteration < WARMUPS, gesture: 'zoom' }); }
      finally { await page.keyboard.up('Control'); }
      await waitForMarker(viewport);
    }
    result.zoomLongTasks = await longTasks(page);
    result.distributions = Object.fromEntries((['drag', 'zoom', 'undo'] as const).map(gesture => [gesture, distribution(result.samples.filter(sample => sample.gesture === gesture && !sample.warmup).map(sample => sample.inputToCanvasMs))])) as NonNullable<ScenarioResult['distributions']>;
    result.checks.push('Five warmups and thirty bitmap-observed drag/zoom/undo samples each');
    await editor.getByRole('button', { name: '适合页面', exact: true }).click(); await waitForMarker(viewport);
    // The final drag's redo remains available and must survive persisted draft
    // restoration, including all 2,000 elements.
    await redo.click(); await waitForMarker(viewport, PERFORMANCE_TARGET.x + 32);
    await editor.getByRole('status').filter({ hasText: '本地草稿已保存' }).waitFor();
    const moved = (await importNativePoster(await download('poster', 'moved'))).scene;
    const expectedMoved = clonePoster(scene); expectedMoved.elements[PERFORMANCE_TARGET.id].transform[4] += 32;
    // Floating point camera inversion may perturb only the moved transform by a
    // few ulps. Every other layer and field must match the independent input.
    const normalized = clonePoster(moved);
    for (let index = 0; index < 6; index++) assert(Math.abs(normalized.elements[PERFORMANCE_TARGET.id].transform[index] - expectedMoved.elements[PERFORMANCE_TARGET.id].transform[index]) < 1e-7);
    normalized.elements[PERFORMANCE_TARGET.id].transform = expectedMoved.elements[PERFORMANCE_TARGET.id].transform;
    assert.deepEqual(normalized, expectedMoved);
    await page.reload(); await ready(); await waitForMarker(viewport, PERFORMANCE_TARGET.x + 32);
    assert.deepEqual((await importNativePoster(await download('poster', 'restored'))).scene, moved);
    await undo.click(); await waitForMarker(viewport);
    assert.deepEqual((await importNativePoster(await download('poster', 'undo'))).scene, scene);
    await redo.click(); await waitForMarker(viewport, PERFORMANCE_TARGET.x + 32); await save();
    const saved = await snapshot(); assert.equal(Object.keys(saved.elements).length, count); assert.deepEqual(clonePoster(saved), moved);
    await page.reload(); await ready(); await waitForMarker(viewport, PERFORMANCE_TARGET.x + 32);
    assert.deepEqual((await importNativePoster(await download('poster', 'reopened'))).scene, moved);
    result.checks.push('Edit, undo, redo, persisted draft reload, formal save and reopen preserve all layers');
    await download('png', 'output'); await download('svg', 'vector');
    await page.screenshot({ path: join(output, `${count}-canvas.png`) });
    assert.deepEqual(diagnostics.pageErrors, []); result.checks.push('PNG/SVG output and no browser exceptions');
    lifecycle.businessFinished();
  } catch (error) {
    lifecycle.fail(error);
    if (ownedPage) await lifecycle.attempt(() => ownedPage!.screenshot({ path: join(output, `${count}-failure.png`) }));
  }
  await lifecycle.cleanup(); result.lifecycle = lifecycle.finalize(); result.failures = lifecycle.errors.map(String);
  if (result.lifecycle.outcome !== 'complete') result.failure = result.lifecycle.primaryFailure ?? 'Performance scenario diagnostics or cleanup failed';
  return result;
}

export async function runPerformance(options?: { output: string; identity: RunIdentity }): Promise<void> {
  const label = options ? 'optimized' : process.env.POSTER_PERFORMANCE_LABEL;
  assert(label === 'baseline' || label === 'optimized', 'Set POSTER_PERFORMANCE_LABEL=baseline or optimized');
  const output = options?.output ?? join(ROOT, '.local/performance', `${label}-${randomUUID()}`); await mkdir(output, { recursive: true });
  const source = await fingerprintSources(ROOT), host = await fingerprintHost(ROOT), runtime = await captureRuntimeIdentity(ROOT);
  if (options) {
    assert.deepEqual(source, options.identity.source); assert.deepEqual({ host, runtime }, options.identity.environment);
  } else {
    // Standalone diagnostics build once; formal verification consumes its frozen matrix build.
    const built = await promisify(execFile)(process.execPath, [join(ROOT, 'scripts/build.ts')], { cwd: ROOT, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    await writeFile(join(output, 'build.log'), built.stdout + built.stderr); await assertSourcesUnchanged(ROOT, source);
  }
  const head = (await promisify(execFile)('git', ['rev-parse', 'HEAD'], { cwd: ROOT, windowsHide: true })).stdout.trim();
  const assets = await registrationArtifacts(ROOT);
  const build = { view: sha256(assets.view), card: sha256(assets.card), worker: await workerArtifactDigest(ROOT), initialSnapshot: sha256(assets.initialBytes) };
  if (options) assert.deepEqual(build, options.identity.build);
  const report: PerformanceReport = {
    status: 'running', label, startedAt: new Date().toISOString(), head, source, environment: { host, runtime }, build,
    runId: options?.identity.runId ?? randomUUID(), artifacts: {},
    machine: { platform: platform(), release: release(), cpus: cpus().map(cpu => ({ model: cpu.model, nominalMHz: cpu.speed })), totalMemoryBytes: totalmem(), freeMemoryBytesAtStart: freemem() },
    methodology: { ...PERFORMANCE_METHOD, seed: PERFORMANCE_SEED, warmups: WARMUPS, samples: SAMPLES, viewport: { width: 1800, height: 1200 }, endpoint: 'Input event timestamp to RAF-observed canvas bitmap change; includes pixel-readback overhead, not compositor presentation.', drag: 'One real 32px world-space movement; default snapping enabled with a fixed exact-alignment reference; mouseup completes, then real Ctrl+Z resets history after every sample; Undo input-to-bitmap latency is measured separately and included in targets.', zoom: 'Real Ctrl-wheel +/-320 anchored at the marker center; opposite wheel steps return to the same camera.', fontBytes: 'Verified original builtin source bytes corresponding to completed font module requests after successful v4 canvas preparation; sourceFontIds lists all instances sharing those sources, not separately activated instances. No FontFace is used. View ZIP delivery is recorded separately; this is not a network-saving claim.', isolation: 'Run with no competing task builds, test suites or source edits. Other OS workload is not controlled.' },
    viewArchiveBytes: assets.view.length, scenarios: [] as ScenarioResult[],
  };
  const persist = () => writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await persist(); console.log(`Performance evidence: ${output}`);
  const lifecycle = new VerificationLifecycle(['performance-stack', 'performance-browser'], { pageErrors: [], unexpectedConsole: [] });
  let stack: Awaited<ReturnType<typeof startPosterStack>> | undefined, browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    stack = await startPosterStack({ output: join(output, 'stack'), portOffset: Number(process.env.POSTER_PORT_OFFSET ?? 4000) });
    lifecycle.own('performance-stack', () => stack!.dispose());
    assert.deepEqual(stack.registration.artifactHashes, build); report.artifactHashes = build;
    browser = await launchProfile(browserProfile('chromium', 'desktop'), { host, runtime }, stack.registration);
    lifecycle.own('performance-browser', () => browser!.close());
    report.provenance = browserProvenance(browser, { host, runtime });
    report.registration = { urls: stack.registration.urls, ...(stack.registration.localTls ? { localTls: stack.registration.localTls } : {}) };
    for (const count of [100, 500, 2000] as const) { const result = await runScenario(stack.registration, output, count, browser); (report.scenarios as ScenarioResult[]).push(result); await persist(); console.log(`${result.failure ? 'FAIL' : 'PASS'} ${count} elements${result.failure ? `: ${result.failure}` : ''}`); }
    await assertSourcesUnchanged(ROOT, source); await assertHostUnchanged(ROOT, host); await assertRuntimeUnchanged(ROOT, runtime);
    const scenarios = report.scenarios as ScenarioResult[];
    const targets = scenarios.filter(result => result.count !== 2000).map(result => ({ count: result.count, limitMs: result.count === 100 ? 50 : 100, passed: !result.failure && (['drag', 'zoom', 'undo'] as const).every(gesture => distribution(result.samples.filter(sample => sample.gesture === gesture && !sample.warmup).map(sample => sample.inputToCanvasMs)).p95 < (result.count === 100 ? 50 : 100)) }));
    report.targets = targets;
    if (scenarios.some(result => result.failure) || (label === 'optimized' && targets.some(target => !target.passed))) throw new Error('Performance validation failed; inspect recorded scenario evidence.');
    lifecycle.businessFinished();
  } catch (error) { lifecycle.fail(error); }
  await lifecycle.cleanup();
  await lifecycle.attempt(async () => { await assertSourcesUnchanged(ROOT, source); await assertHostUnchanged(ROOT, host); await assertRuntimeUnchanged(ROOT, runtime); });
  for (const count of [100, 500, 2000]) for (const path of performanceArtifactPaths(count)) await lifecycle.attempt(async () => {
    const { bytes, sha256 } = await bindEvidenceFile(output, path); report.artifacts[path] = { bytes, sha256 };
  });
  report.lifecycle = lifecycle.finalize(); report.status = report.lifecycle.outcome; report.finishedAt = new Date().toISOString();
  report.failures = lifecycle.errors.map(String);
  let evidenceFailure: unknown;
  if (report.status === 'complete' && options) {
    try { await validatePerformanceEvidence(report, options.identity, evidenceReader(output, report.artifacts)); }
    catch (error) { report.status = 'failed'; report.failure = String(error); (report.failures as string[]).push(String(error)); evidenceFailure = error; }
  } else if (report.status === 'failed') report.failure = report.lifecycle.primaryFailure ?? 'Performance diagnostics or cleanup failed';
  const failures: unknown[] = [];
  try { lifecycle.throwIfFailed(); } catch (error) { failures.push(error); }
  if (evidenceFailure) failures.push(evidenceFailure);
  try { await persist(); } catch (error) { failures.push(error); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Performance verification and publication failed', { cause: failures[0] });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const input = process.env.POSTER_PERFORMANCE_INPUT;
  await runPerformance(input ? JSON.parse(await readFile(input, 'utf8')) : undefined);
}
