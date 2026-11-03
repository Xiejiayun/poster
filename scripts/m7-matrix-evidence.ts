import assert from 'node:assert/strict';
import { assertM7VectorFixture, assertMobilePdfPair, assertPhotoPdfSource, assertWorkflowPdfStatistics, type WorkflowPdfEvidence } from './m7-pdf-evidence.ts';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { importNativePoster } from '@unidocs/doctype-poster';
import { assertBrowserProvenance, type BrowserProvenance, type VerificationEnvironment } from './provenance.ts';
import { browserProfile, ENGINES } from '../tests/e2e/browser-profiles.ts';
import businessStages from '../tests/e2e/required-business-stages.json' with { type: 'json' };
import { KEYBOARD_CASES } from '../tests/e2e/m7-keyboard-e2e.ts';
import { MOBILE_CASES } from '../tests/e2e/m7-mobile-e2e.ts';
import { assertM3Evidence } from './m3-summary-evidence.ts';
import { m4Summary } from './m4-summary.ts';
import { m5Summary } from './m5-summary.ts';
import { m6Summary } from './m6-summary.ts';
import { verifyM7MergeEvidence } from './m7-merge-evidence.ts';
import { readBoundEvidence } from './evidence-files.ts';
import { assertLifecycleEvidence, DESKTOP_RESOURCES, MOBILE_RESOURCES, MATRIX_ENGINE_RESOURCES, CAPACITY_RESOURCES, PREMIUM_RESOURCES, RESOURCE_RESOURCES } from './verification-lifecycle.ts';
import type { LifecycleEvidence } from './verification-contract.ts';
export const MATRIX_SCOPE = 'desktop-web' as const;
export const DEFERRED_MOBILE_ARTIFACT_PATHS = [
  'host-mobile-entry.png', 'narrow-editor.png', 'diagnostics-narrow.png', 'template-set-narrow.png',
] as const;
// Mobile and tablet adaptation is deferred; formal acceptance covers each desktop engine.
export const MATRIX_SLOTS = ENGINES.map(engine => ({ id: `${engine}-desktop`, engine, profile: 'desktop' as const }));
export const ORACLE_IDS = ['O1-fixed-v2-rgba', 'O2-local-fonts-disabled', 'O3-locked-icc-inputs', 'O4-native-pdf-pixels', 'O5-trig-runtimes', 'O6-fixed-build'] as const;
export interface BoundFile { bytes: number; sha256: string }
export interface MatrixSlot {
  id: string; engine: string; profile: string; report: string; identity: BoundFile;
  artifacts: Record<string, BoundFile>; status: 'complete' | 'failed';
}
export interface BrowserMatrix {
  format: 'poster-browser-matrix'; version: 2; scope: typeof MATRIX_SCOPE; runId: string; status: 'running' | 'complete' | 'failed'; startedAt: string; finishedAt?: string;
  source: { sha256: string; fileCount: number }; environment: VerificationEnvironment;
  build: { view: string; card: string; worker: string; initialSnapshot: string };
  slots: MatrixSlot[]; oracles: { id: string; owner: 'chromium-desktop'; evidence: string }[];
  engineLifecycles: { engine: string; lifecycle: LifecycleEvidence; failures: string[] }[];
  error?: string;
}
export const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export function assertBusinessStageInventory(checks: { name: string }[]): void {
  assert.deepEqual(checks.map(row => row.name), businessStages.stages, `Desktop browser must execute all ${businessStages.stages.length} required stages in order`);
}
export function assertOfflineCapability(value: unknown, engine: string): void {
  assert.equal(value, engine === 'chromium', 'Local font disabling is only proven by Chromium CDP');
}
export function assertSameEngineProcess(first: BrowserProvenance, next: BrowserProvenance): void {
  assert.deepEqual(next.browser, first.browser, 'All profiles of one engine must use the same actual browser version');
  assert.deepEqual(next.browserProcess, first.browserProcess, 'Browser process identity changed between desktop, phone and tablet');
}
export interface NativeModalFocus { tag: string; id: string; contained: boolean; hasFocus: boolean; modal: boolean }
export function assertTrustedTouchInput(frame: { touchPoints: number; coarsePointer: boolean; anyCoarsePointer: boolean }, input: { target: string; events: { type: string; isTrusted: boolean; pointerType?: string; touches?: number }[] }): void {
  assert(Number.isSafeInteger(frame.touchPoints) && frame.touchPoints >= 0); assert.equal(frame.coarsePointer, true); assert.equal(frame.anyCoarsePointer, true);
  assert.equal(input.target, 'real-host-view-design-panel'); assert.equal(input.events.length, 4);
  assert.deepEqual(input.events.map(event => event.type).sort(), ['pointerdown', 'pointerup', 'touchend', 'touchstart']);
  assert(input.events.every(event => event.isTrusted === true), 'Touch capability must be observed from trusted browser input in the actual Host View');
  for (const type of ['pointerdown', 'pointerup']) assert.equal(input.events.find(event => event.type === type)?.pointerType, 'touch');
  assert.equal(input.events.find(event => event.type === 'touchstart')?.touches, 1); assert.equal(input.events.find(event => event.type === 'touchend')?.touches, 0);
}
export function assertNativeModalFocus(evidence: { controls: number; observations: NativeModalFocus[]; browserUiTransitions: number }): void {
  assert(Number.isSafeInteger(evidence.controls) && evidence.controls > 0);
  assert(evidence.observations.length >= evidence.controls + 2);
  assert.equal(evidence.browserUiTransitions, evidence.observations.filter(row => !row.contained).length);
  for (const [index, row] of evidence.observations.entries()) {
    assert.equal(row.modal, true);
    if (!row.contained) {
      assert.equal(row.tag, 'BODY'); assert.equal(row.hasFocus, false, 'A focused document cannot put focus on background content');
      const next = evidence.observations[index + 1]; assert(next, 'Browser UI transition must be followed by return to the modal');
      assert.equal(next.contained, true); assert.equal(next.hasFocus, true); assert.equal(next.modal, true);
    }
  }
}
const GESTURE_CASES = ['m7-two-finger-cancel-and-drain', 'm7-third-finger-and-cancel', 'm7-fresh-touch-commit-and-one-undo'];
export const GESTURE_ARTIFACTS = [
  'before-navigation.poster', 'after-pinch.poster', 'after-cancel.poster', 'single-touch-edit.poster', 'single-touch-undone.poster',
  'before-navigation.png', 'after-navigation.png', 'gesture-workspace.png', 'gestures.json',
] as const;
export function assertGestureEvidence(checks: string[], returned: { mechanism: string; cases: { id: string; passed: boolean }[] }, file: { mechanism: string; cases: { id: string; passed: boolean }[]; physicalDeviceVerified: boolean }): void {
  assert.deepEqual(checks, GESTURE_CASES); assert.deepEqual(returned.cases.map(row => row.id), GESTURE_CASES);
  assert(returned.cases.every(row => row.passed === true)); assert.deepEqual(file.cases, returned.cases);
  assert.equal(returned.mechanism, 'synthetic PointerEvent plus touch compatibility events in the real Host View; no physical-device claim');
  assert.equal(file.mechanism, returned.mechanism); assert.equal(file.physicalDeviceVerified, false);
}
export async function assertGestureArtifacts(directory: string, artifacts: Record<string, BoundFile>): Promise<void> {
  // The runner's inventory can omit files. Independently require the whole gesture evidence contract.
  const files = Object.fromEntries(await Promise.all(GESTURE_ARTIFACTS.map(async name => {
    const path = `m7-canvas-gestures/${name}`;
    return [name, await readMatrixBoundFile(directory, path, artifacts[path])];
  })));
  const before = await importNativePoster(files['before-navigation.poster']);
  for (const name of ['after-pinch.poster', 'after-cancel.poster', 'single-touch-undone.poster']) {
    assert.deepEqual(await importNativePoster(files[name]), before, `Gesture cancellation or one Undo changed native content: ${name}`);
  }
  const edited = await importNativePoster(files['single-touch-edit.poster']);
  assert.notDeepEqual(edited.scene, before.scene, 'A fresh single-touch drag must change the native scene');
  assert.deepEqual(edited.assets, before.assets, 'A single-touch drag must preserve resource bytes');
  assert.deepEqual(edited.scene.assets, before.scene.assets, 'A single-touch drag must preserve image metadata');
  for (const name of ['before-navigation.png', 'after-navigation.png', 'gesture-workspace.png']) {
    assert.deepEqual([...files[name].subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `Invalid gesture PNG: ${name}`);
  }
  assert.deepEqual(files['after-navigation.png'], files['before-navigation.png'], 'Camera navigation must preserve exported page pixels');
}
export function assertFixedOracleUnits(unit: { success: boolean; testResults: { name: string; assertionResults: { fullName: string; status: string }[] }[] }): void {
  assert.equal(unit.success, true);
  for (const [file, names] of [
    ['m5-pdf-pixels.test.ts', [
      'M5 independent native pixel and canvas lifecycle acceptance calibrates fixed native sampling and checks all 36 DPI/origin/grid cases with complete RGBA evidence',
      'M5 independent native pixel and canvas lifecycle acceptance renders wide actual-font shadows exactly and zeros canvases on cold start, rejection, cancellation and injected failures',
      'M5 independent native pixel and canvas lifecycle acceptance cleans a fresh native farbling-context failure before growing the four backings',
      'M5 independent native pixel and canvas lifecycle acceptance cleans a fresh native farbling-readback failure before growing the four backings',
    ]],
    ['m4-trig-runtimes.test.ts', ['uses identical arc sin/cos IEEE-754 values in Node, Chromium and workerd']],
  ] as const) {
    const suites = unit.testResults.filter(row => row.name.replaceAll('\\', '/').endsWith(`/${file}`)); assert.equal(suites.length, 1, `Missing/duplicate fixed oracle suite ${file}`);
    assert.deepEqual(suites[0].assertionResults.map(row => row.fullName), [...names], `Fixed oracle inventory changed: ${file}`);
    assert(suites[0].assertionResults.every(row => row.status === 'passed'), `Fixed oracle failed or skipped: ${file}`);
  }
}
export async function readMatrixBoundFile(directory: string, path: string, expected: BoundFile): Promise<Buffer> {
  return readBoundEvidence(directory, path, expected);
}
export function assertMatrixInventory(matrix: BrowserMatrix, expected: { runId: string; source: BrowserMatrix['source']; environment: VerificationEnvironment }): void {
  assert.equal(matrix.format, 'poster-browser-matrix'); assert.equal(matrix.version, 2);
  assert.equal(matrix.scope, MATRIX_SCOPE, 'Browser matrix must declare the desktop-web acceptance scope');
  assert.equal(matrix.status, 'complete');
  assert.equal(matrix.runId, expected.runId); assert.deepEqual(matrix.source, expected.source); assert.deepEqual(matrix.environment, expected.environment);
  assert.deepEqual(matrix.slots.map(({ id, engine, profile }) => ({ id, engine, profile })), MATRIX_SLOTS, 'Missing, duplicate, reordered or misidentified browser slot');
  assert.deepEqual(matrix.engineLifecycles.map(row => row.engine), [...ENGINES], 'Missing/duplicate engine cleanup evidence');
  for (const row of matrix.engineLifecycles) {
    assertLifecycleEvidence(row.lifecycle, MATRIX_ENGINE_RESOURCES, `${row.engine} matrix owner`);
    assert.deepEqual(row.failures, []);
    assert(Date.parse(row.lifecycle.businessFinishedAt!) >= Date.parse(matrix.startedAt));
    assert(Date.parse(row.lifecycle.finalizedAt) <= Date.parse(matrix.finishedAt ?? ''));
  }
  assert.equal(new Set(matrix.slots.map(slot => slot.report)).size, MATRIX_SLOTS.length, 'Slots cannot share report paths');
  assert.deepEqual(matrix.oracles.map(row => row.id), [...ORACLE_IDS]);
  for (const oracle of matrix.oracles) { assert.equal(oracle.owner, 'chromium-desktop'); assert(oracle.evidence.length > 0); }
  assert(Date.parse(matrix.finishedAt ?? '') >= Date.parse(matrix.startedAt));
}
/** Independently reread every slot, its registered build and all public bytes.
 * A process exit code or a copied stage count is insufficient evidence. */
export async function validateBrowserMatrix(root: string, directory: string, matrix: BrowserMatrix,
  expected: { runId: string; source: BrowserMatrix['source']; environment: VerificationEnvironment }, detailed = true): Promise<void> {
  assertMatrixInventory(matrix, expected);
  const engineProcesses = new Map<string, BrowserProvenance>();
  for (const slot of matrix.slots) {
    assert.equal(slot.status, 'complete');
    const report = JSON.parse((await readMatrixBoundFile(directory, slot.report, slot.identity)).toString('utf8'));
    assert.equal(report.passed, true); assert.equal(report.status, 'complete'); assert.deepEqual(report.cleanupErrors ?? [], []);
    assertLifecycleEvidence(report.lifecycle, slot.profile === 'desktop' ? DESKTOP_RESOURCES : MOBILE_RESOURCES, slot.id);
    assert.equal(report.finishedAt, report.lifecycle.finalizedAt);
    assert(Date.parse(report.lifecycle.businessFinishedAt!) >= Date.parse(report.startedAt));
    assert(Date.parse(report.lifecycle.finalizedAt) <= Date.parse(matrix.engineLifecycles.find(row => row.engine === slot.engine)!.lifecycle.finalizedAt));
    assert.deepEqual(report.execution, { runId: expected.runId, source: expected.source }, 'Report belongs to another execution/source');
    const profile = browserProfile(slot.engine, slot.profile); assertBrowserProvenance(expected.environment, report.provenance, profile, report.registration);
    const first = engineProcesses.get(profile.engine); if (first) assertSameEngineProcess(first, report.provenance); else engineProcesses.set(profile.engine, report.provenance);
    assert.deepEqual(report.registration.artifactHashes, matrix.build); assert(Date.parse(report.startedAt) >= Date.parse(matrix.startedAt));
    const slotDirectory = dirname(join(directory, slot.report));
    assert(Object.keys(slot.artifacts).length > 0);
    for (const [path, identity] of Object.entries(slot.artifacts)) await readMatrixBoundFile(slotDirectory, path, identity);
    const read = async (path: string) => JSON.parse((await readMatrixBoundFile(slotDirectory, path, slot.artifacts[path])).toString('utf8'));
    const verifyPdf = async (prefix: string, evidence: WorkflowPdfEvidence, mode: WorkflowPdfEvidence['mode']) => {
      assertWorkflowPdfStatistics(evidence, mode);
      const pdf = await readMatrixBoundFile(slotDirectory, `${prefix}/${evidence.pdf}`, slot.artifacts[`${prefix}/${evidence.pdf}`]);
      assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
      const inspection = await read(`${prefix}/${evidence.inspection}`); assert.equal(inspection.status, 'passed'); assert.equal(inspection.profile, 'poster-pdf-1.4');
      assert.equal(inspection.strictParse, true); assert.equal(inspection.allXrefObjectsResolved, true); assert.equal(inspection.allStreamsDecoded, true);
      assert.equal(inspection.input.name, evidence.pdf); assert.equal(inspection.input.byteLength, pdf.length); assert.equal(inspection.input.sha256, hash(pdf));
      assert.equal(inspection.tools.pypdf, '6.10.0'); assert.equal(inspection.tools.Pillow, '12.3.0'); assert.equal(inspection.pages.length, 1);
      for (const box of ['MediaBox', 'CropBox', 'TrimBox', 'BleedBox']) assert.deepEqual(inspection.pages[0].boxesPt[box], [0, 0, evidence.width * .75, evidence.height * .75]);
      for (const name of [evidence.png, evidence.rendering]) {
        const bytes = await readMatrixBoundFile(slotDirectory, `${prefix}/${name}`, slot.artifacts[`${prefix}/${name}`]);
        assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
        assert.equal(bytes.readUInt32BE(16), evidence.width); assert.equal(bytes.readUInt32BE(20), evidence.height);
      }
      if (mode === 'natural-photo-diagnostic') {
        const proof = evidence.photoSource; assert(proof);
        const native = await readMatrixBoundFile(slotDirectory, `${prefix}/${proof.native}`, slot.artifacts[`${prefix}/${proof.native}`]);
        const normalized = await readMatrixBoundFile(slotDirectory, `${prefix}/${proof.normalizedJpeg}`, slot.artifacts[`${prefix}/${proof.normalizedJpeg}`]);
        await assertPhotoPdfSource(evidence, inspection, native, normalized);
        const decoded = await importNativePoster(native);
        assert.deepEqual(report.output.assets, Object.fromEntries(Object.entries(decoded.assets).map(([id, bytes]) => [id, hash(bytes)])));
      }
      return inspection;
    };
    if (profile.name === 'desktop') {
      assertBusinessStageInventory(report.checks);
      assert.deepEqual(report.failures, []);
      assert.deepEqual(report.pageErrorDiagnostics, []); assert.deepEqual(report.lifecycleFailures, []);
      assert(Array.isArray(report.consoleDiagnostics) && report.consoleDiagnostics.every((row: { attribution: string }) => row.attribution !== 'unexpected'));
      const keyboard = await read('m7-keyboard/evidence.json'); assert.equal(keyboard.passed, true); assert.equal(keyboard.input, 'native-playwright-keyboard'); assert.equal(keyboard.catalogCreated, true);
      assert.deepEqual(keyboard.checks.map((row: { id: string }) => row.id), [...KEYBOARD_CASES]);
      assert(keyboard.checks.every((row: { passed: boolean }) => row.passed === true)); assert.deepEqual(keyboard.manual, { physicalIme: 'not-run', softwareKeyboard: 'not-run', screenReader: 'not-run' });
      await verifyPdf('m7-keyboard', keyboard.pdfOutput, 'strict-whole-page');
      await verifyM7MergeEvidence(keyboard.mergeContinuation, 'keyboard', path => readMatrixBoundFile(slotDirectory, path, slot.artifacts[path]));
      const capacity = await read('capacity/evidence.json'), offline = capacity.checks.filter((row: { name: string }) => row.name === 'independent-offline-svg');
      assert.equal(capacity.status, 'passed'); assertLifecycleEvidence(capacity.lifecycle, CAPACITY_RESOURCES, 'Capacity helper');
      assert.deepEqual(capacity.failures, []); assert.equal(capacity.finalizedAt, capacity.lifecycle.finalizedAt);
      assert(Date.parse(capacity.finalizedAt) <= Date.parse(report.lifecycle.businessFinishedAt));
      assert.deepEqual(offline.map((row: { page: number }) => row.page), Array.from({ length: 18 }, (_, i) => i + 1), 'Every offline page must execute');
      assert.deepEqual(capacity.checks.filter((row: { name: string }) => row.name === 'page-switch').map((row: { page: number }) => row.page), Array.from({ length: 18 }, (_, i) => i + 1));
      for (const row of offline) { assertOfflineCapability(row.localFontsDisabled, profile.engine); assert.equal(row.offline, true); assert(row.meanDelta < 1 && row.headlineMeanDelta < 4); }
      const premium = await read('premium-templates.json'); assert.deepEqual(premium.templates.map((row: { id: string }) => row.id), ['atelier-editorial', 'slow-coffee-campaign', 'cyanotype-exhibition']);
      assert.equal(premium.status, 'passed'); assertLifecycleEvidence(premium.lifecycle, PREMIUM_RESOURCES, 'Premium template helper');
      assert.deepEqual(premium.failures, []); assert.equal(premium.finalizedAt, premium.lifecycle.finalizedAt);
      assert(Date.parse(premium.finalizedAt) <= Date.parse(report.lifecycle.businessFinishedAt));
      for (const row of premium.templates) { assertOfflineCapability(row.localFontsDisabled, profile.engine); assert(row.meanDelta < 1 && row.titleMeanDelta < 4); }
      const sets = await read('premium-sets.json'); assert.deepEqual(sets.map((row: { id: string }) => row.id), ['atelier-editorial-set', 'slow-coffee-set', 'cyanotype-exhibition-set']);
      for (const row of sets) { assert.equal(row.pages.length, 6); assert.equal(row.reload, true); assert.equal(row.nativeRoundtrip, true); }
      assert.equal((await read('curated-resources.json')).length, 16); assert.equal((await read('curated-templates.json')).length, 6);
      const resources = await read('resources/evidence.json'); assert.equal(resources.passed, true); assert.deepEqual(resources.errors, []);
      assertLifecycleEvidence(resources.lifecycle, RESOURCE_RESOURCES, 'Resource helper');
      assert.deepEqual(resources.failures, []); assert.equal(resources.finalizedAt, resources.lifecycle.finalizedAt);
      assert(Array.isArray(resources.consoleDiagnostics) && resources.consoleDiagnostics.every((row: { attribution: string }) => row.attribution !== 'unexpected'));
      assert(Date.parse(resources.finalizedAt) <= Date.parse(report.lifecycle.businessFinishedAt));
      const retained = resources.evidence.filter((row: { name: string }) => row.name === 'replacement-retention'); assert.equal(retained.length, 1); assert.equal(retained[0].replacements, 6);
      if (detailed) {
        const local = dirname(slotDirectory);
        const readArtifact = (path: string) => readMatrixBoundFile(slotDirectory, path, slot.artifacts[path]);
        await assertM3Evidence(root, local, report, await read('m3-resize/evidence.json'), await read('m3-migration/evidence.json'), { readArtifact, slotDirectory });
        await m4Summary(root, local, report.checks, String, profile.engine, readArtifact);
        await m5Summary(local, report.checks, report.m5Evidence, String, String, readArtifact, profile.engine);
        await m6Summary(local, report.checks, report.m6Evidence, report.provenance, String, String, report.registration, readArtifact);
      }
    } else {
      assert.deepEqual(report.errors, []); assert.deepEqual(report.artifacts, slot.artifacts);
      assert.deepEqual(report.failures, []); assert(Array.isArray(report.diagnostics) && report.diagnostics.every((row: { attribution: string }) => row.attribution !== 'unexpected'));
      assert.deepEqual(report.checks.map((row: { id: string }) => row.id), [...MOBILE_CASES]); assert(report.checks.every((row: { passed: boolean }) => row.passed === true));
      assert.equal(report.entry.catalogCreated, true); assert.equal(report.entry.opaqueOrigin, true); assert.deepEqual(report.entry.viewport, profile.viewport);
      assert.equal(report.entry.sandbox, 'allow-scripts'); assert.deepEqual(report.entry.isolation, { origin: 'null', parentAccessError: 'SecurityError' });
      assert(report.entry.frame.width <= profile.viewport.width && report.entry.frame.width > 250);
      assertTrustedTouchInput(report.entry.frame, report.touchInput);
      assert.deepEqual(report.input, { tap: 'native-playwright-touchscreen', multiPointer: 'synthetic-browser-events', composition: 'synthetic-browser-events' });
      assert.deepEqual(report.manual, { physicalIme: 'not-run', softwareKeyboard: 'not-run', screenReader: 'not-run' });
      await verifyM7MergeEvidence(report.mergeContinuation, 'touch', path => readMatrixBoundFile(slotDirectory, path, slot.artifacts[path]));
      assert.equal(report.conflict.rejectedStatus, 409); assert.equal(report.conflict.localBackupRetained, true); assert.equal(report.conflict.remoteFormalRetained, true);
      assert.equal(report.conflict.remoteVersion, report.conflict.baseVersion + 1);
      assert.deepEqual(report.hostNavigation.testedViewport, { width: 390, height: 844 }); assert.deepEqual(report.hostNavigation.wideViewport, { width: 1280, height: 820 });
      for (const name of ['domFocusContained', 'escapeRestored', 'sameRouteClosed', 'responsiveViewPreserved', 'compactFocusRestored', 'modalShortcutBlocked']) assert.equal(report.hostNavigation[name], true);
      assertNativeModalFocus(report.hostNavigation.nativeModalFocus);
      assert.deepEqual(report.hostDiscussion, { nonmodal: true, draftRetained: true, viewRetained: true, ordinaryDraftReload: true });
      assert.deepEqual(report.orientations, [{ viewport: { width: profile.viewport.height, height: profile.viewport.width }, historyReadOnly: true, historyReturned: true }, { viewport: profile.viewport, historyReadOnly: true, historyReturned: true }]);
      assert(Object.keys(report.output.assets).length > 0); assert(Object.values(report.output.assets).every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)));
      assertGestureEvidence(report.gestureChecks, report.gestures, await read('m7-canvas-gestures/gestures.json'));
      await assertGestureArtifacts(slotDirectory, slot.artifacts);
      assert.equal(report.output.pdfOutput.width, report.output.width); assert.equal(report.output.pdfOutput.height, report.output.height); await verifyPdf('m7-mobile', report.output.pdfOutput, 'natural-photo-diagnostic');
      const vector = report.output.strictVector; assertMobilePdfPair(report.output.pdfOutput, vector, report.entry.documentId);
      const inspection = await verifyPdf('m7-mobile', vector.pdfOutput, 'strict-whole-page');
      await assertM7VectorFixture(vector, inspection,
        await readMatrixBoundFile(slotDirectory, `m7-mobile/${vector.input}`, slot.artifacts[`m7-mobile/${vector.input}`]),
        await readMatrixBoundFile(slotDirectory, `m7-mobile/${vector.native}`, slot.artifacts[`m7-mobile/${vector.native}`]));
    }
  }
  const canonical = matrix.slots[0], canonicalDirectory = dirname(join(directory, canonical.report));
  const locked = JSON.parse((await readMatrixBoundFile(canonicalDirectory, 'resources/locked-inputs.json', canonical.artifacts['resources/locked-inputs.json'])).toString('utf8'));
  assert.deepEqual(Object.keys(locked), ['standard-srgb.jpg', 'standard-srgb.webp', ...Array.from({ length: 7 }, (_, i) => `large-${i}.jpg`)]);
  for (const slot of matrix.slots.filter(slot => slot.profile === 'desktop')) for (const [name, identity] of Object.entries(locked) as [string, BoundFile][]) {
    const bytes = await readMatrixBoundFile(dirname(join(directory, slot.report)), `resources/${name}`, slot.artifacts[`resources/${name}`]);
    assert.equal(bytes.length, identity.bytes); assert.equal(hash(bytes), identity.sha256, 'Every engine must upload the same locked source bytes');
  }
}
