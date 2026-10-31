import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyOperations, exportNativePoster, instantiateTemplate } from '@unidocs/doctype-poster';
import { assertBusinessStageInventory, assertFixedOracleUnits, assertGestureArtifacts, assertGestureEvidence, assertMatrixInventory, assertNativeModalFocus, assertOfflineCapability, assertSameEngineProcess, assertTrustedTouchInput, GESTURE_ARTIFACTS, hash, MATRIX_SCOPE, MATRIX_SLOTS, ORACLE_IDS, readMatrixBoundFile, type BoundFile, type BrowserMatrix } from '../../scripts/m7-matrix-evidence.ts';
import { assertBrowserProvenance, type BrowserProvenance, type VerificationEnvironment } from '../../scripts/provenance.ts';
import { browserProfile, expectedHostCspConsole, expectedHttpConsole } from '../e2e/browser-profiles.ts';
import businessStages from '../e2e/required-business-stages.json' with { type: 'json' };
import { MATRIX_ENGINE_RESOURCES } from '../../scripts/verification-lifecycle.ts';
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, realpath: vi.fn(actual.realpath) };
});
const environment: VerificationEnvironment = {
  host: { repository: 'https://example.test/fixture/host.git', head: 'a'.repeat(40), source: { sha256: 'b'.repeat(64), fileCount: 1 }, changes: { sha256: 'c'.repeat(64), fileCount: 0 }, generatedAssets: { sha256: 'd'.repeat(64), fileCount: 3 }, managedPatchSha256: 'e'.repeat(64) },
  runtime: { nodeVersion: 'v24.19.0', pnpmVersion: '11.25.0', playwrightVersion: '1.63.0', platform: 'win32', arch: 'x64' },
};
function fixture(): BrowserMatrix {
  return { format: 'poster-browser-matrix', version: 2, scope: MATRIX_SCOPE, runId: 'explicit-validation-fixture', status: 'complete', startedAt: '2026-10-29T00:00:00.000Z', finishedAt: '2026-10-29T01:00:00.000Z',
    source: { sha256: 'f'.repeat(64), fileCount: 1 }, environment: structuredClone(environment), build: { view: '1'.repeat(64), card: '2'.repeat(64), worker: '3'.repeat(64), initialSnapshot: '4'.repeat(64) },
    slots: MATRIX_SLOTS.map(slot => ({ ...slot, status: 'complete', report: `${slot.id}/report.json`, identity: { bytes: 1, sha256: '5'.repeat(64) }, artifacts: {} })),
    engineLifecycles: ['chromium', 'firefox', 'webkit'].map(engine => ({ engine, failures: [], lifecycle: {
      outcome: 'complete', businessFinishedAt: '2026-10-29T00:01:00.000Z', finalizedAt: '2026-10-29T00:02:00.000Z', diagnostics: { pageErrors: [], unexpectedConsole: [] },
      cleanup: MATRIX_ENGINE_RESOURCES.map(resource => ({ resource, acquired: true, attempted: true, status: 'closed' })),
    } })),
    oracles: ORACLE_IDS.map(id => ({ id, owner: 'chromium-desktop', evidence: 'explicit fixture reference' })),
  };
}
const expected = (matrix: BrowserMatrix) => ({ runId: matrix.runId, source: matrix.source, environment: matrix.environment });
async function withGestureFixture(work: (fixture: {
  directory: string; artifacts: Record<string, BoundFile>; before: Uint8Array; edited: Uint8Array; changedAsset: Uint8Array; png: Uint8Array;
  bind(name: string, bytes: Uint8Array): Promise<void>;
}) => Promise<void>): Promise<void> {
  // Explicit validator fixture only; these files are not browser or Host acceptance evidence.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6zHcAAAAASUVORK5CYII=', 'base64');
  const template = instantiateTemplate('autumn-market', { targetVersion: 3 }), imageId = Object.entries(template.elements).find(([, element]) => element.slot?.key === 'hero')![0];
  const scene = applyOperations(template, [{ type: 'replaceImage', elementId: imageId, assetId: 'fixture-image', asset: { byteLength: png.length, mediaType: 'image/png', width: 1, height: 1 } }]);
  const editedScene = structuredClone(scene); editedScene.elements[imageId].transform[4] += 24;
  const before = await exportNativePoster(scene, { 'fixture-image': png }), edited = await exportNativePoster(editedScene, { 'fixture-image': png });
  const changedBytes = Uint8Array.from(png); changedBytes[changedBytes.length - 1] ^= 1;
  const changedAsset = await exportNativePoster(editedScene, { 'fixture-image': changedBytes });
  const directory = await mkdtemp(join(tmpdir(), 'poster-m7-gesture-fixture-')), artifacts: Record<string, BoundFile> = {};
  const bind = async (name: string, bytes: Uint8Array) => {
    const path = `m7-canvas-gestures/${name}`; await writeFile(join(directory, path), bytes); artifacts[path] = { bytes: bytes.length, sha256: hash(bytes) };
  };
  const files = {
    'before-navigation.poster': before, 'after-pinch.poster': before, 'after-cancel.poster': before, 'single-touch-edit.poster': edited, 'single-touch-undone.poster': before,
    'before-navigation.png': png, 'after-navigation.png': png, 'gesture-workspace.png': png, 'gestures.json': Buffer.from('{"fixture":"explicit-validator-unit"}'),
  };
  try {
    await mkdir(join(directory, 'm7-canvas-gestures'));
    for (const [name, bytes] of Object.entries(files)) await bind(name, bytes);
    await work({ directory, artifacts, before, edited, changedAsset, png, bind });
  } finally {
    for (const name of Object.keys(files)) await rm(join(directory, 'm7-canvas-gestures', name), { force: true });
    await rmdir(join(directory, 'm7-canvas-gestures')); await rmdir(directory);
  }
}
async function withMatrixFiles(files: Record<string, Buffer>, work: (directory: string, identities: Record<string, BoundFile>) => Promise<void>): Promise<void> {
  // Explicit reader fixtures only; none of these bytes are Host acceptance evidence.
  const directory = await mkdtemp(join(tmpdir(), 'poster-m7-bound-files-')), directories: string[] = [], identities: Record<string, BoundFile> = {};
  try {
    for (const [path, bytes] of Object.entries(files)) {
      const parts = path.split('/');
      for (let count = 1; count < parts.length; count++) {
        const child = join(directory, ...parts.slice(0, count));
        if (!directories.includes(child)) { await mkdir(child); directories.push(child); }
      }
      await writeFile(join(directory, path), bytes); identities[path] = { bytes: bytes.length, sha256: hash(bytes) };
    }
    await work(directory, identities);
  } finally {
    for (const path of Object.keys(files)) await rm(join(directory, path), { force: true });
    for (const path of directories.reverse()) await rmdir(path);
    await rmdir(directory);
  }
}
describe('M7 matrix evidence rejection', () => {
  it('requires trusted touch input in the actual Host View instead of a navigator touch-point claim', () => {
    const frame = { touchPoints: 0, coarsePointer: true, anyCoarsePointer: true };
    const input = { target: 'real-host-view-design-panel', events: [
      { type: 'pointerdown', isTrusted: true, pointerType: 'touch' }, { type: 'touchstart', isTrusted: true, touches: 1 },
      { type: 'pointerup', isTrusted: true, pointerType: 'touch' }, { type: 'touchend', isTrusted: true, touches: 0 },
    ] };
    expect(() => assertTrustedTouchInput(frame, input)).not.toThrow();
    expect(() => assertTrustedTouchInput({ ...frame, coarsePointer: false }, input)).toThrow();
    expect(() => assertTrustedTouchInput(frame, { ...input, events: input.events.slice(1) })).toThrow();
    expect(() => assertTrustedTouchInput(frame, { ...input, events: input.events.map(event => ({ ...event, isTrusted: false })) })).toThrow();
    expect(() => assertTrustedTouchInput(frame, { ...input, events: input.events.map(event => event.pointerType ? { ...event, pointerType: 'mouse' } : event) })).toThrow();
  });
  it('attributes only the observed engine-specific Host Zod CSP probe', () => {
    const portal = 'http://127.0.0.1:9295', url = `${portal}/portal/assets/index-ExplicitFixture.js`;
    const text = `[JavaScript Error: "Content-Security-Policy: The page’s settings blocked a JavaScript eval (script-src) from being executed because it violates the following directive: “default-src 'self'” (Missing 'unsafe-eval')" {file: "${url}" line: 9}]`;
    expect(expectedHostCspConsole('firefox', text, url, portal)).toBe(true);
    for (const changed of [text.replace('eval (script-src)', 'inline (script-src)'), text.replace('line: 9', 'line: 10'), text.replace("default-src 'self'", "script-src 'none'")]) expect(expectedHostCspConsole('firefox', changed, url, portal)).toBe(false);
    expect(expectedHostCspConsole('chromium', text, url, portal)).toBe(false);
    expect(expectedHostCspConsole('firefox', text, `${url}?token=fixture`, portal)).toBe(false);
    expect(expectedHostCspConsole('firefox', text, url.replace('/portal/', '/view/'), portal)).toBe(false);
    expect(expectedHostCspConsole('firefox', text, url, 'https://other.invalid')).toBe(false);
  });
  it('distinguishes native modal browser-UI navigation from leaked DOM focus', () => {
    const inside = { tag: 'BUTTON', id: 'dialog-button', contained: true, hasFocus: true, modal: true };
    const outside = { tag: 'BODY', id: '', contained: false, hasFocus: false, modal: true };
    const fixture = () => ({ controls: 1, observations: [{ ...inside }, { ...outside }, { ...inside }], browserUiTransitions: 1 });
    expect(() => assertNativeModalFocus(fixture())).not.toThrow();
    for (const change of [
      (row: typeof outside) => { row.hasFocus = true; },
      (row: typeof outside) => { row.tag = 'A'; },
      (row: typeof outside) => { row.modal = false; },
    ]) { const value = fixture(); change(value.observations[1]); expect(() => assertNativeModalFocus(value)).toThrow(); }
    const noReturn = fixture(); noReturn.observations[2] = { ...outside }; noReturn.browserUiTransitions = 2;
    expect(() => assertNativeModalFocus(noReturn)).toThrow();
  });
  it('requires exactly the three desktop engines in the fixed order', () => {
    expect(MATRIX_SLOTS).toEqual([
      { id: 'chromium-desktop', engine: 'chromium', profile: 'desktop' },
      { id: 'firefox-desktop', engine: 'firefox', profile: 'desktop' },
      { id: 'webkit-desktop', engine: 'webkit', profile: 'desktop' },
    ]);
    const matrix = fixture(); expect(() => assertMatrixInventory(matrix, expected(matrix))).not.toThrow();
    for (const mutate of [
      (m: BrowserMatrix) => { m.slots.pop(); },
      (m: BrowserMatrix) => { m.slots[1] = structuredClone(m.slots[0]); },
      (m: BrowserMatrix) => { m.slots[1].engine = 'chromium'; },
      (m: BrowserMatrix) => { m.slots[1].profile = 'phone'; },
      (m: BrowserMatrix) => { m.slots[1].id = 'firefox-phone'; },
      (m: BrowserMatrix) => { [m.slots[1], m.slots[2]] = [m.slots[2], m.slots[1]]; },
      (m: BrowserMatrix) => { m.slots[1].report = m.slots[0].report; },
      (m: BrowserMatrix) => { m.slots.push({ ...m.slots[0], id: 'chromium-phone', profile: 'phone', report: 'extra/report.json' }); },
      (m: BrowserMatrix) => { m.slots.push({ ...m.slots[0], id: 'chromium-tablet', profile: 'tablet', report: 'extra/report.json' }); },
    ]) { const changed = fixture(); mutate(changed); expect(() => assertMatrixInventory(changed, expected(matrix))).toThrow(); }
  });
  it('rejects legacy matrices and missing or forged desktop scope', () => {
    const matrix = fixture();
    for (const change of [
      (value: BrowserMatrix) => { Reflect.set(value, 'version', 1); },
      (value: BrowserMatrix) => { Reflect.deleteProperty(value, 'scope'); },
      (value: BrowserMatrix) => { Reflect.set(value, 'scope', 'desktop-phone-tablet'); },
    ]) { const changed = fixture(); change(changed); expect(() => assertMatrixInventory(changed, expected(matrix))).toThrow(); }
  });
  it.each(['running', 'failed'] as const)('rejects %s matrices and never promotes partial execution', status => {
    const matrix = fixture(); matrix.status = status; expect(() => assertMatrixInventory(matrix, expected(matrix))).toThrow();
  });
  it('rejects another run or source and a missing/reassigned fixed oracle', () => {
    const matrix = fixture(); expect(() => assertMatrixInventory(matrix, { ...expected(matrix), runId: 'other' })).toThrow();
    expect(() => assertMatrixInventory(matrix, { ...expected(matrix), source: { ...matrix.source, sha256: '0'.repeat(64) } })).toThrow();
    matrix.oracles.pop(); expect(() => assertMatrixInventory(matrix, expected(matrix))).toThrow();
  });
  it('requires every original helper and loop stage, not only a count', () => {
    const checks = businessStages.stages.map(name => ({ name })); expect(checks).toHaveLength(157); expect(() => assertBusinessStageInventory(checks)).not.toThrow();
    for (const stage of ['M4 ', 'M5 ', 'M6 Agent handoff:', 'M3 fixed v2 eighteen-pages']) {
      const copy = checks.filter(row => !row.name.startsWith(stage)); expect(() => assertBusinessStageInventory(copy)).toThrow();
    }
    const duplicate = [...checks]; duplicate[18] = duplicate[17]; expect(() => assertBusinessStageInventory(duplicate)).toThrow();
  });
  it('rejects a completed matrix when any engine owner has late diagnostics or incomplete cleanup', () => {
    for (const change of [
      (matrix: BrowserMatrix) => { matrix.engineLifecycles[1].lifecycle.diagnostics.pageErrors.push('late page failure'); },
      (matrix: BrowserMatrix) => { matrix.engineLifecycles[1].lifecycle.cleanup[0].status = 'failed'; },
      (matrix: BrowserMatrix) => { matrix.engineLifecycles[1].lifecycle.cleanup.pop(); },
      (matrix: BrowserMatrix) => { matrix.engineLifecycles.pop(); },
    ]) {
      const matrix = fixture(); change(matrix); expect(() => assertMatrixInventory(matrix, expected(matrix))).toThrow();
    }
  });
  it('never promotes portable SVG evidence to a CDP font capability', () => {
    for (const engine of ['firefox', 'webkit']) { expect(() => assertOfflineCapability(false, engine)).not.toThrow(); expect(() => assertOfflineCapability(true, engine)).toThrow(); }
    expect(() => assertOfflineCapability(false, 'chromium')).toThrow(); expect(() => assertOfflineCapability(true, 'chromium')).not.toThrow();
  });
  it('rejects a Chromium report relabelled as Firefox or a fake mobile profile', () => {
    const profile = browserProfile('firefox', 'phone'); expect(profile.isMobile).toBe(false); expect(profile.emulation).toBe('viewport-touch-context');
    const provenance: BrowserProvenance = { ...environment, browser: { name: 'firefox', version: '155.0' }, profile,
      browserProcess: { transport: 'local-launch', platform: 'win32', arch: 'x64', playwrightVersion: '1.63.0' } };
    expect(() => assertBrowserProvenance(environment, provenance, profile)).not.toThrow();
    expect(() => assertBrowserProvenance(environment, { ...provenance, browser: { name: 'chromium', version: '155.0' } }, profile)).toThrow();
    expect(() => assertBrowserProvenance(environment, { ...provenance, profile: { ...profile, isMobile: true } }, profile)).toThrow();
    expect(() => assertBrowserProvenance(environment, { ...provenance, browserProcess: { ...provenance.browserProcess!, transport: 'playwright-connect' } }, profile)).toThrow();
  });
  it.each([
    'm3-resize/29-photography-1200x1200-M3 resize · photography-1200x1200.png',
    '设计 素材/海报校验 · café😀.png',
  ])('reads an ordinary bound artifact using its literal generated filename: %s', async path => {
    const bytes = Buffer.from('Explicit Unicode filename reader fixture');
    await withMatrixFiles({ [path]: bytes }, async (directory, identities) => {
      await expect(readMatrixBoundFile(directory, path, identities[path])).resolves.toEqual(bytes);
    });
  });
  it('keeps percent escapes literal instead of decoding them into path separators or traversal', async () => {
    const path = '%2e%2e/report%2Fname.json', bytes = Buffer.from('literal percent filename');
    await withMatrixFiles({ [`slot/${path}`]: bytes, 'report/name.json': Buffer.from('outside slot fixture') }, async (directory, identities) => {
      await expect(readMatrixBoundFile(join(directory, 'slot'), path, identities[`slot/${path}`])).resolves.toEqual(bytes);
    });
  });
  it.each([
    '', '.', '..', '../report.json', 'slot/../../report.json', './report.json', 'slot/./report.json', 'slot/../report.json',
    'slot//report.json', 'slot/', '/report.json', '//server/share/report.json', 'C:/report.json', 'C:report.json',
    'slot\\report.json', '\\\\server\\share\\report.json', 'slot/report.json:stream',
    'slot/name\u0000.json', 'slot/name\n.json', 'slot/name\u001f.json', 'slot/name\u007f.json', 'slot/name\u0085.json',
  ])('rejects unsafe literal evidence path %j before filesystem access', async path => {
    await expect(readMatrixBoundFile('.', path, { bytes: 1, sha256: 'a'.repeat(64) })).rejects.toThrow('Invalid evidence path');
  });
  it.each([
    'slot/trace.zip', 'slot/owner-trace.zip', 'slot-private/cookie.json', 'stack-firefox/private-state.json',
    'slot/failure-visible-text.txt', '素材/手机 trace · 导出.png',
  ])('rejects private evidence %s before filesystem access', async path => {
    await expect(readMatrixBoundFile('.', path, { bytes: 1, sha256: 'a'.repeat(64) })).rejects.toThrow('Private diagnostics cannot be bound as acceptance artifacts');
  });
  it.each([
    ['public-canonical/evidence.json', false], ['private-policy/evidence.json', true], ['slot/owner-trace.zip', true],
    ['stack-firefox/evidence.json', true], ['slot/failure-visible-text.txt', true],
  ] as const)('checks the explicit canonical-path policy fixture %s', async (canonicalPath, blocked) => {
    // Only realpath is mocked; this portable policy test is not native NTFS alias acceptance.
    const native = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const path = 'public-alias/evidence.json', bytes = Buffer.from('Explicit canonical-path policy fixture');
    await withMatrixFiles({ [path]: bytes, [canonicalPath]: bytes }, async (directory, identities) => {
      vi.mocked(realpath).mockResolvedValueOnce(await native.realpath(directory)).mockResolvedValueOnce(await native.realpath(join(directory, canonicalPath)));
      try {
        if (blocked) await expect(readMatrixBoundFile(directory, path, identities[path])).rejects.toThrow('Private diagnostics cannot be bound as acceptance artifacts');
        else await expect(readMatrixBoundFile(directory, path, identities[path])).resolves.toEqual(bytes);
      } finally { vi.mocked(realpath).mockReset().mockImplementation(native.realpath); }
    });
  });
  it('rejects real Windows NTFS short-name aliases for private evidence while permitting public aliases', async context => {
    if (process.platform !== 'win32') context.skip('Native NTFS alias acceptance requires Windows; only the separate portable canonical-policy fixtures ran.');
    const bytes = Buffer.from('Explicit native short-name reader fixture'), names = ['public-evidence-files', 'private-m6-agent-traces'];
    await withMatrixFiles(Object.fromEntries(names.map(name => [`${name}/evidence.json`, bytes])), async (directory, identities) => {
      for (const name of names) {
        // Query the actual fixture alias; lack of 8.3 names is visible and is never a native acceptance pass.
        const shortName = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          '(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:POSTER_M7_ALIAS_DIRECTORY).ShortName',
        ], { encoding: 'utf8', env: { ...process.env, POSTER_M7_ALIAS_DIRECTORY: join(directory, name) }, windowsHide: true }).trim();
        if (shortName.toLowerCase() === name.toLowerCase()) context.skip('The fixture volume did not generate NTFS 8.3 names; native alias acceptance was not executed.');
        expect(shortName, 'The NTFS regression requires a real generated 8.3 alias').toContain('~');
        const path = `${name}/evidence.json`, alias = `${shortName}/evidence.json`, stat = await lstat(join(directory, shortName));
        expect(stat.isDirectory()).toBe(true); expect(stat.isSymbolicLink()).toBe(false);
        expect(await realpath(join(directory, alias))).toBe(await realpath(join(directory, path)));
        expect(await readFile(join(directory, alias))).toEqual(bytes);
        if (name === 'public-evidence-files') await expect(readMatrixBoundFile(directory, alias, identities[path])).resolves.toEqual(bytes);
        else {
          await expect(readMatrixBoundFile(directory, path, identities[path])).rejects.toThrow('Private diagnostics cannot be bound as acceptance artifacts');
          await expect(readMatrixBoundFile(directory, alias, identities[path])).rejects.toThrow('Private diagnostics cannot be bound as acceptance artifacts');
        }
      }
    });
  }, 15_000);
  it('requires the exact bound length and digest and detects same-length file changes', async () => {
    const path = 'nested/evidence.json', bytes = Buffer.from('bound original bytes');
    await withMatrixFiles({ [path]: bytes }, async (directory, identities) => {
      const identity = identities[path];
      await expect(readMatrixBoundFile(directory, path, identity)).resolves.toEqual(bytes);
      await expect(readMatrixBoundFile(directory, path, {} as BoundFile)).rejects.toThrow('Missing evidence identity');
      await expect(readMatrixBoundFile(directory, path, { ...identity, bytes: bytes.length + 1 })).rejects.toThrow();
      await expect(readMatrixBoundFile(directory, path, { ...identity, sha256: '0'.repeat(64) })).rejects.toThrow('Changed evidence');
      const changed = Buffer.from(bytes); changed[0] ^= 1; await writeFile(join(directory, path), changed);
      await expect(readMatrixBoundFile(directory, path, identity)).rejects.toThrow('Changed evidence');
    });
  });
  it('rejects a directory as evidence and an ordinary file as an intermediate directory', async () => {
    const path = 'nested/evidence.json';
    await withMatrixFiles({ [path]: Buffer.from('ordinary file fixture') }, async (directory, identities) => {
      await expect(readMatrixBoundFile(directory, 'nested', identities[path])).rejects.toThrow('ordinary');
      await expect(readMatrixBoundFile(directory, `${path}/child.json`, identities[path])).rejects.toThrow('ordinary');
    });
  });
  it.each(['inside', 'outside'] as const)('rejects an intermediate junction to an %s directory even with a valid byte identity', async location => {
    const bytes = Buffer.from('junction target fixture');
    await withMatrixFiles({ 'slot/ordinary/evidence.json': bytes, 'outside/evidence.json': bytes }, async (directory, identities) => {
      const slot = join(directory, 'slot'), alias = join(slot, 'alias');
      await symlink(join(directory, location === 'inside' ? 'slot/ordinary' : 'outside'), alias, 'junction');
      try {
        await expect(readMatrixBoundFile(slot, 'alias/evidence.json', identities['slot/ordinary/evidence.json'])).rejects.toThrow('ordinary');
      } finally { await unlink(alias); }
    });
  });
  it('does not classify arbitrary 409/503 console text as an expected HTTP failure', () => {
    expect(expectedHttpConsole('chromium', 'Failed to load resource: the server responded with a status of 409 (Conflict)', 409)).toBe(true);
    expect(expectedHttpConsole('chromium', 'Failed to load resource: the server responded with a status of 403 (Forbidden)', 403)).toBe(true);
    expect(expectedHttpConsole('webkit', 'Failed to load resource: the server responded with a status of 403 ()', 403)).toBe(true);
    for (const engine of ['chromium', 'firefox', 'webkit'] as const) {
      expect(expectedHttpConsole(engine, 'Uncaught application error 403', 403)).toBe(false);
      expect(expectedHttpConsole(engine, 'Uncaught application error 409', 409)).toBe(false);
      expect(expectedHttpConsole(engine, 'Failed to load resource: net::ERR_NO_BUFFER_SPACE', 503)).toBe(false);
      expect(expectedHttpConsole(engine, 'Failed to load resource: the server responded with a status of 409 anything', 409)).toBe(false);
    }
  });
  it('requires the native pixel and deterministic runtime suites, not a generic unit pass', () => {
    expect(() => assertFixedOracleUnits({ success: true, testResults: [] })).toThrow();
    expect(() => assertFixedOracleUnits({ success: true, testResults: [{ name: '/tests/view/m5-pdf-pixels.test.ts', assertionResults: [{ fullName: 'calibration', status: 'passed' }] }] })).toThrow();
  });
  it('rejects browser process drift between profiles and a receipt for a different version', () => {
    const first: BrowserProvenance = { ...environment, browser: { name: 'firefox', version: '155.0' }, profile: browserProfile('firefox'),
      browserProcess: { transport: 'playwright-connect', platform: 'linux', arch: 'x64', playwrightVersion: '1.63.0', version: '155.0', executableSha256: 'a'.repeat(64), receiptSha256: 'b'.repeat(64) } };
    const phone = { ...first, profile: browserProfile('firefox', 'phone') };
    expect(() => assertSameEngineProcess(first, phone)).not.toThrow();
    expect(() => assertBrowserProvenance(environment, phone, phone.profile)).not.toThrow();
    expect(() => assertSameEngineProcess(first, { ...phone, browser: { name: 'firefox', version: '156.0' } })).toThrow();
    expect(() => assertSameEngineProcess(first, { ...phone, browserProcess: { ...first.browserProcess!, receiptSha256: 'c'.repeat(64) } })).toThrow();
    expect(() => assertBrowserProvenance(environment, { ...phone, browser: { name: 'firefox', version: '156.0' } }, phone.profile)).toThrow();
  });
  it('requires every real-View synthetic gesture case and rejects a physical-device claim', () => {
    const checks = ['m7-two-finger-cancel-and-drain', 'm7-third-finger-and-cancel', 'm7-fresh-touch-commit-and-one-undo'];
    const returned = { mechanism: 'synthetic PointerEvent plus touch compatibility events in the real Host View; no physical-device claim', cases: checks.map(id => ({ id, passed: true })) };
    const file = { ...returned, physicalDeviceVerified: false };
    expect(() => assertGestureEvidence(checks, returned, file)).not.toThrow();
    expect(() => assertGestureEvidence(checks.slice(1), returned, file)).toThrow();
    expect(() => assertGestureEvidence(checks, { ...returned, cases: returned.cases.map((row, i) => ({ ...row, passed: i !== 0 })) }, file)).toThrow();
    expect(() => assertGestureEvidence(checks, returned, { ...file, physicalDeviceVerified: true })).toThrow();
    expect(() => assertGestureEvidence(checks, { ...returned, mechanism: 'physical phone' }, file)).toThrow();
  });
  it('independently accepts the complete native, PNG and screenshot gesture evidence contract', async () => {
    await withGestureFixture(async ({ directory, artifacts }) => { await expect(assertGestureArtifacts(directory, artifacts)).resolves.toBeUndefined(); });
  });
  it.each(GESTURE_ARTIFACTS)('rejects omitted gesture evidence even when both manifests omit %s', async name => {
    await withGestureFixture(async ({ directory, artifacts }) => {
      delete artifacts[`m7-canvas-gestures/${name}`];
      await expect(assertGestureArtifacts(directory, artifacts)).rejects.toThrow();
      await rm(join(directory, 'm7-canvas-gestures', name));
      await expect(assertGestureArtifacts(directory, artifacts)).rejects.toThrow();
    });
  });
  it.each(['after-pinch.poster', 'after-cancel.poster', 'single-touch-undone.poster'])('rejects native changes in %s even with updated byte identities', async name => {
    await withGestureFixture(async ({ directory, artifacts, edited, bind }) => {
      await bind(name, edited); await expect(assertGestureArtifacts(directory, artifacts)).rejects.toThrow('Gesture cancellation or one Undo changed native content');
    });
  });
  it('rejects a reported single-touch edit that did not change the scene', async () => {
    await withGestureFixture(async ({ directory, artifacts, before, bind }) => {
      await bind('single-touch-edit.poster', before); await expect(assertGestureArtifacts(directory, artifacts)).rejects.toThrow('must change the native scene');
    });
  });
  it('rejects resource changes during a single-touch edit even with valid native digests', async () => {
    await withGestureFixture(async ({ directory, artifacts, changedAsset, bind }) => {
      await bind('single-touch-edit.poster', changedAsset); await expect(assertGestureArtifacts(directory, artifacts)).rejects.toThrow('must preserve resource bytes');
    });
  });
  it('rejects changed navigation PNG bytes even with updated artifact identities', async () => {
    await withGestureFixture(async ({ directory, artifacts, png, bind }) => {
      await bind('after-navigation.png', Buffer.concat([png, Buffer.from([1])])); await expect(assertGestureArtifacts(directory, artifacts)).rejects.toThrow('must preserve exported page pixels');
    });
  });
  it('rejects non-PNG screenshots even when they are present and bound', async () => {
    await withGestureFixture(async ({ directory, artifacts, bind }) => {
      await bind('gesture-workspace.png', Buffer.from('explicit invalid screenshot fixture')); await expect(assertGestureArtifacts(directory, artifacts)).rejects.toThrow('Invalid gesture PNG');
    });
  });
});
