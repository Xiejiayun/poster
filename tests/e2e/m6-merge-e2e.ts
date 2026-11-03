import { expectedHostCspConsole, expectedHttpConsole, profileFor, contextOptions } from './browser-profiles.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserContext, Locator, Page } from 'playwright';
import type { RecoveryRecord, RecoverySourceRecord } from '@unidocs/protocol-platform';
import { decodeSValue, isSBlob } from '@unidocs/svalue-codec';
import { applyOperations, assertPosterSnapshot, elementBase, exportNativePoster, importNativePoster, initialPosterScene, toDraftScene, type PosterDraftSceneV4, type PosterSnapshotV4 } from '@unidocs/doctype-poster';
import type { PosterRegistration } from '../../scripts/dev-local.ts';
import { decodeDraft, decodeRecovery } from '../../packages/view-poster/src/draft-codec.ts';
import { decodeMergeEnvelope } from '../../packages/view-poster/src/merge-codec.ts';
import { activate, activateAndWaitFor, enterText, ready as readyM7, selectOption } from './m7-workflow.ts';
import { MERGE_RESOURCES, VerificationLifecycle, observeOwnedContext, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';
import type { LifecycleEvidence } from '../../scripts/verification-contract.ts';

const IFRAME = 'iframe[title="当前版本 · 文档视图"]', PAGE = 'page-1', LEFT = 'm6-left', RIGHT = 'm6-right', PHOTO = 'm6-photo';
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
type FaultWindow = Window & { __posterM6ResponseLoss?: { endpoint: string; armed: boolean; lost: number; actualSuccess: boolean; restore(): void } };
export interface M6MergeE2eContext {
  page: Page; registration: PosterRegistration; output: string;
  m7Input?: import('./m7-workflow.ts').M7Input;
  check(name: string, work: () => Promise<void>): Promise<void>;
  observePage?(page: Page): void;
}
export const M6_MERGE_CHECK_NAMES = [
  'M6 two isolated opaque Host Views load an actual SBlob fixture',
  'M6 stale CAS retains complete B/L before Host-controlled adoption',
  'M6 review persists both field choices and blocks ordinary save and Agent',
  'M6 explicit confirmation commits once and Undo restores only R with original photo bytes',
  'M6 actual Platform success with a lost response remains unknown and cannot blindly replay',
] as const;
export const M7_MERGE_CHECK_NAMES = [
  ...M6_MERGE_CHECK_NAMES,
  'M7 further remote update rejects an earlier merge confirmation and retains recovery evidence',
] as const;

/** Real catalog, two isolated profiles, opaque Views, IndexedDB and Platform CAS.
 * The response-loss case discards one actual successful HTTP response after the
 * server committed. It neither substitutes a success nor rewrites recovery data.
 * Pages have their own strict console attribution because CAS 409 is intentional.
 */
export async function runM6MergeChecks(context: M6MergeE2eContext): Promise<void> {
  const { registration, check, m7Input } = context, directoryName = m7Input ? 'm7-merge' : 'm6-merge';
  const directory = join(context.output, directoryName); await mkdir(directory, { recursive: true });
  const privateDirectory = join(`${context.output}-private`, directoryName); await mkdir(privateDirectory, { recursive: true });
  const browser = context.page.context().browser(); assert(browser);
  const profiles: BrowserContext[] = [], evidence: Record<string, unknown>[] = [], unexpected: string[] = [], diagnostics: { text: string; attribution: string }[] = [];
  const finalDiagnostics = { pageErrors: [] as string[], unexpectedConsole: [] as string[] };
  const lifecycle = new VerificationLifecycle(MERGE_RESOURCES, finalDiagnostics);
  let boundArtifacts: Record<string, { bytes: number; sha256: string }> = {};
  let documentId = '', activeCheck = 'setup', serial = 0, agentRequests = 0, lastDownloadName = '', owner: Page | undefined, rival: Page | undefined;
  const api = () => `${registration.urls.portal}/api/v1/tenants/${registration.tenantId}/documents/${documentId}`;
  const url = () => `${registration.urls.portal}/portal/#/d/${documentId}`;
  const editor = (page = owner!) => page.frameLocator(IFRAME);
  const panel = () => editor().getByTestId('merge-review');
  async function artifacts(): Promise<Record<string, { bytes: number; sha256: string }>> {
    const result: Record<string, { bytes: number; sha256: string }> = {};
    async function visit(path: string) {
      for (const entry of (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const file = join(path, entry.name);
        if (entry.isDirectory()) await visit(file);
        else if (file !== join(directory, 'evidence.json')) {
          const bytes = await readFile(file); result[relative(directory, file).replaceAll('\\', '/')] = { bytes: bytes.length, sha256: hash(bytes) };
        }
      }
    }
    await visit(directory); return result;
  }
  async function report(status: 'running' | 'passed' | 'failed', error?: unknown, finalLifecycle?: LifecycleEvidence) {
    await writeFile(join(directory, 'evidence.json'), JSON.stringify({ status, caseNames: m7Input ? M7_MERGE_CHECK_NAMES : M6_MERGE_CHECK_NAMES, checks: evidence, diagnostics,
      ...(m7Input ? { input: m7Input, setupFixture: 'explicit-native-file-through-ui-filechooser', ...(Object.keys(boundArtifacts).length ? { artifacts: boundArtifacts } : {}) } : {}),
      ...(finalLifecycle ? { lifecycle: finalLifecycle, failures: lifecycle.errors.map(String), unexpected } : {}),
      mechanism: 'Real Host UI, two isolated browser profiles, read-only durable-record inspection; one actual Platform success response is deliberately discarded before the Host can observe it.',
      diagnosticArtifacts: { scope: 'private-sibling-directory', files: ['owner-trace.zip', 'rival-trace.zip', ...(status === 'failed' ? ['failure.png', 'failure-visible-text.txt'] : [])] },
      remainingCoverage: ['Quota/abort and complete retention budgets are covered separately by Host/kernel tests.', 'This module does not run a real model or claim successful Agent output.', 'Multi-window simultaneous merge-choice CAS and uploaded-font conflicts require separate integration coverage.'],
      ...(status === 'failed' ? { failedCheck: activeCheck, error: error instanceof Error ? error.message : String(error) } : {}),
    }, null, 2) + '\n');
  }
  async function press(target: Locator, page = owner!) { if (m7Input) await activate(page, target, m7Input); else await target.click(); }
  async function text(target: Locator, value: string, page = owner!) { if (m7Input) await enterText(page, target, value, m7Input); else await target.fill(value); }
  async function option(target: Locator, value: string, page = owner!) { if (m7Input) await selectOption(page, target, value, m7Input); else await target.selectOption(value); }
  async function verify(name: string, work: () => Promise<Record<string, unknown>>) {
    activeCheck = name; await check(name, async () => { const result = await work(); assert.deepEqual(unexpected, [], 'M6 browser errors must have explicit attribution'); evidence.push({ name, ...result }); await report('running'); });
  }
  function observe(page: Page) {
    page.on('pageerror', error => { unexpected.push(error.message); finalDiagnostics.pageErrors.push(error.message); });
    page.on('request', request => { if (request.method() === 'POST' && request.url() === `${api()}/agent-runs`) agentRequests++; });
    page.on('console', message => {
      if (message.type() !== 'error') return;
      const text = message.text(), location = message.location().url;
      const csp = expectedHostCspConsole(profileFor(browser!).engine, text, location, registration.urls.portal);
      const conflict = location === `${api()}/versions` && expectedHttpConsole(profileFor(browser!).engine, text, 409);
      const attribution = csp ? 'existing Host CSP probe' : conflict ? 'intentional stale-base Platform CAS rejection' : 'unexpected';
      diagnostics.push({ text, attribution }); if (attribution === 'unexpected') { unexpected.push(text); finalDiagnostics.unexpectedConsole.push(text); }
    });
  }
  async function ready(at: number, target = owner!) {
    const view = editor(target);
    if (m7Input) await readyM7(view, at);
    else {
      await view.locator(`[data-testid="poster-editor"][data-version="${at}"]`).waitFor({ timeout: 90_000 });
      await view.locator('canvas').first().waitFor({ timeout: 90_000 }); await view.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 });
    }
    assert.equal(await view.locator('.canvas-error').count(), 0); assert.equal(await target.locator(IFRAME).getAttribute('sandbox'), 'allow-scripts');
    assert.equal(await view.getByTestId('poster-editor').evaluate(() => window.origin), 'null');
  }
  async function currentVersion(): Promise<number> {
    return owner!.evaluate(async endpoint => {
      const response = await fetch(endpoint, { cache: 'no-store' }); if (!response.ok) throw new Error(`M6 document HTTP ${response.status}`);
      const value: unknown = await response.json();
      if (!value || typeof value !== 'object' || !('currentVersionIdx' in value) || typeof value.currentVersionIdx !== 'number' || !Number.isInteger(value.currentVersionIdx)) throw new Error('M6 document response has no valid current version');
      return value.currentVersionIdx;
    }, api());
  }
  async function snapshot(at: number): Promise<PosterSnapshotV4> {
    const data = await owner!.evaluate(async endpoint => { const response = await fetch(endpoint, { cache: 'no-store' }); if (!response.ok) throw new Error(`M6 snapshot HTTP ${response.status}`); return [...new Uint8Array(await response.arrayBuffer())]; }, `${api()}/versions/${at}/snapshot`);
    const result = decodeSValue(Uint8Array.from(data)); assertPosterSnapshot(result); assert.equal(result.schemaVersion, 4);
    assert(isSBlob(result.assets[PHOTO].blob), 'The formal fixture photo must be a real SDK SBlob'); return result as PosterSnapshotV4;
  }
  async function select(id: string, target = owner!) {
    const view = editor(target); await press(view.getByRole('button', { name: '图层', exact: true }), target); await press(view.getByTestId(`layer-${id}`), target);
    if (m7Input && !await view.getByLabel('图层名称', { exact: true }).isVisible()) await press(view.getByRole('button', { name: '属性面板', exact: true }), target);
  }
  async function name(id: string, value: string, target = owner!) {
    await select(id, target); const field = editor(target).getByLabel('图层名称', { exact: true }); await text(field, value, target);
    if (!m7Input) await field.blur(); else if (m7Input === 'keyboard') await target.keyboard.press('Tab');
  }
  async function save(at: number, target = owner!) { await press(editor(target).getByTestId('save-version'), target); await ready(at, target); await editor(target).locator('[data-testid="save-version"]:enabled').waitFor(); assert.equal(await currentVersion(), at); }
  async function download(button: string, name: string) {
    const item = await activateAndWaitFor(owner!, panel().getByRole('button', { name: button, exact: true }), m7Input ?? 'mouse', () => owner!.waitForEvent('download', { timeout: 45_000 }));
    lastDownloadName = `${++serial}-${name}.zip`; const path = join(directory, lastDownloadName); await item.saveAs(path); assert.equal(await item.failure(), null); return readFile(path);
  }
  async function native(name: string) {
    await option(editor().getByLabel('导出格式', { exact: true }), 'poster');
    const item = await activateAndWaitFor(owner!, editor().getByTestId('export'), m7Input ?? 'mouse', () => owner!.waitForEvent('download', { timeout: 45_000 }));
    const path = join(directory, `${++serial}-${name}.poster`); await item.saveAs(path); return importNativePoster(await readFile(path));
  }
  async function records(): Promise<RecoveryRecord[]> {
    const rows = await owner!.evaluate(async id => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => { const open = indexedDB.open('unidocs-view-recoveries-v1', 1); open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); open.onupgradeneeded = () => { open.transaction?.abort(); reject(new Error('Recovery database must already exist')); }; });
      try {
        const transaction = database.transaction(['records', 'payloads'], 'readonly');
        const all = <T>(store: string) => new Promise<T[]>((resolve, reject) => { const request = transaction.objectStore(store).getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
        const [headers, bodies] = await Promise.all([all<{ key: string; scope: string; record: Record<string, unknown> }>('records'), all<{ key: string; payload: ArrayBuffer; baseSnapshotCbor?: ArrayBuffer }>('payloads')]);
        return headers.filter(row => JSON.parse(row.scope)[2] === id).map(row => { const body = bodies.find(value => value.key === row.key); return { header: row.record, payload: body ? [...new Uint8Array(body.payload)] : null, baseSnapshotCbor: body?.baseSnapshotCbor ? [...new Uint8Array(body.baseSnapshotCbor)] : null }; });
      } finally { database.close(); }
    }, documentId);
    return rows.map(row => ({ ...row.header, ...(row.payload ? { payload: Uint8Array.from(row.payload).buffer } : {}), ...(row.baseSnapshotCbor ? { baseSnapshotCbor: Uint8Array.from(row.baseSnapshotCbor).buffer } : {}) }) as unknown as RecoveryRecord);
  }
  async function record(recordId: string) { const result = (await records()).find(item => item.ref.recordId === recordId); assert(result, `Missing durable recovery record ${recordId}`); return result; }
  async function persistedDraft(at: number, dirty: boolean) {
    const readOnce = () => owner!.evaluate(async input => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('unidocs-view-drafts', 1);
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
        request.onupgradeneeded = () => { request.transaction?.abort(); reject(new Error('Expected the actual Host draft database')); };
      });
      try {
        const transaction = database.transaction('drafts', 'readonly');
        const complete = new Promise<void>((resolve, reject) => {
          transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error);
          transaction.onabort = () => reject(transaction.error ?? new Error('Draft observation transaction aborted'));
        });
        const request = transaction.objectStore('drafts').getAll();
        const [rows] = await Promise.all([new Promise<{ scope: string; baseVersionIdx: number; bytes: ArrayBuffer; state: { dirty?: boolean }; updatedAt: string }[]>((resolve, reject) => {
          request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
        }), complete]);
        const matches = rows.filter(row => {
          const scope = JSON.parse(row.scope) as unknown[];
          return scope.length === 3 && scope[0] === input.tenantId && typeof scope[1] === 'string' && scope[2] === input.documentId && row.baseVersionIdx === input.at;
        });
        if (matches.length > 1) throw new Error('Multiple Host drafts match the current tenant/document/version');
        const row = matches[0];
        return row?.state.dirty === input.dirty && row.bytes.byteLength > 0
          ? { baseVersionIdx: row.baseVersionIdx, dirty: row.state.dirty, updatedAt: row.updatedAt, bytes: [...new Uint8Array(row.bytes)] } : false;
      } finally { database.close(); }
    }, { tenantId: registration.tenantId, documentId, at, dirty });
    // waitForFunction tests the truthiness of an async predicate's Promise, so await each actual read here.
    const deadline = Date.now() + 90_000;
    let row = await readOnce();
    while (!row && Date.now() < deadline) { await delay(100); row = await readOnce(); }
    assert(row, `Timed out waiting for the actual Host draft at v${at} with dirty=${dirty}`);
    assert.equal(row.baseVersionIdx, at); assert.equal(row.dirty, dirty);
    const bytes = Uint8Array.from(row.bytes), decoded = decodeDraft(bytes);
    assert.equal(decoded.state.version, 4); assert.equal(decoded.state.dirty, dirty); assert.deepEqual(decoded.missingSavedAssetIds, []);
    return { bytes, decoded, updatedAt: row.updatedAt };
  }
  async function conflict() {
    await press(editor().getByTestId('save-version')); await editor().getByRole('alert').filter({ hasText: /冲突|版本/ }).first().waitFor({ timeout: 30_000 });
    await panel().getByRole('button', { name: '保留草稿并准备合并', exact: true }).waitFor();
  }
  async function prepare() {
    await press(panel().getByRole('button', { name: '保留草稿并准备合并', exact: true })); await owner!.getByRole('button', { name: '打开最新版本', exact: true }).waitFor({ timeout: 90_000 });
    assert(await editor().getByTestId('save-version').isDisabled()); const all = await records(), pending = all.filter(item => item.kind === 'intent' && item.state === 'prepared'); assert.equal(pending.length, 1);
    const intent = pending[0]; assert(intent.kind === 'intent'); const source = all.find((item): item is RecoverySourceRecord => item.kind === 'source' && item.ref.recordId === intent.sourceRef.recordId); assert(source);
    const bytes = await download('下载源恢复包', 'source'); assert.equal(`sha256:${hash(bytes)}`, source.ref.digest); assert.deepEqual(bytes, Buffer.from(source.payload));
    return { intent, source, bytes, sourceFile: lastDownloadName };
  }
  async function openLatest(at: number) {
    await press(owner!.getByRole('button', { name: '打开最新版本', exact: true })); await ready(at); await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).or(panel().getByRole('button', { name: '确认使用正式版本', exact: true })).waitFor({ timeout: 90_000 });
    assert(new URL(owner!.url()).searchParams.has('recoveryIntent'), 'Host control must carry only the opaque intent locator');
  }
  async function choose(id: string, side: '我的修改' | '最新版本') {
    const group = panel().getByRole('group', { name: new RegExp(`${id}.*name`) }); assert.equal(await group.count(), 1);
    await press(group.getByRole('button', { name: side, exact: true })); await group.locator('button[aria-pressed="true"]:enabled').waitFor({ timeout: 90_000 });
  }
  async function agentBlocked() {
    const before = agentRequests; assert(await editor().getByTestId('save-version').isDisabled()); assert.match(await editor().getByTestId('agent-context').innerText(), /Agent 已暂停/);
    await press(owner!.getByRole('button', { name: '让 Agent 跑一轮', exact: true })); await owner!.getByText(/运行前保存检查未完成，Agent 没有启动/).waitFor({ timeout: 35_000 });
    assert.equal(agentRequests, before, 'The Agent gate must reject before any agent-runs request');
  }

  await report('running');
  await runWithLifecycle({ lifecycle, business: async () => {
    const storageState = await context.page.context().storageState();
    for (let index = 0; index < 2; index++) {
      const profile = await browser.newContext(contextOptions(browser, { storageState })); profiles.push(profile);
      const role = index ? 'merge-rival' : 'merge-owner'; lifecycle.own(`${role}-context`, () => profile.close());
      observeOwnedContext(profile, observe);
      await profile.tracing.start({ screenshots: true, snapshots: true, sources: true });
      lifecycle.own(`${role}-trace`, () => profile.tracing.stop({ path: join(privateDirectory, index ? 'rival-trace.zip' : 'owner-trace.zip') }));
    }
    owner = await profiles[0].newPage(); rival = await profiles[1].newPage();
    await owner.addInitScript(() => {
      if (window !== window.top) return;
      const original = window.fetch, state: NonNullable<FaultWindow['__posterM6ResponseLoss']> = { endpoint: '', armed: false, lost: 0, actualSuccess: false, restore() { state.armed = false; window.fetch = original; } };
      (window as FaultWindow).__posterM6ResponseLoss = state;
      window.fetch = async function(input, init) {
        const endpoint = input instanceof Request ? input.url : new URL(String(input), location.href).href, method = init?.method ?? (input instanceof Request ? input.method : 'GET');
        const discard = state.armed && method.toUpperCase() === 'POST' && endpoint === state.endpoint;
        if (discard) state.armed = false;
        const response = await Reflect.apply(original, this, [input, init]);
        if (discard) { state.actualSuccess = response.ok; if (!response.ok) return response; await response.arrayBuffer(); state.lost++; throw new TypeError('M6 fixture: successful Platform response deliberately lost'); }
        return response;
      };
    });
    const photo = await readFile(resolve(import.meta.dirname, '../fixtures/v1/assets/october-still-life.jpg'));
    const seed = applyOperations(initialPosterScene(4), [{ type: 'resizePages', pageIds: [PAGE], width: 640, height: 480, fit: 'none' }]) as PosterDraftSceneV4;
    seed.pages[PAGE].name = 'M6 merge acceptance'; seed.pages[PAGE].background = '#fffaf1';
    for (const [index, id] of [LEFT, RIGHT].entries()) seed.elements[id] = { ...elementBase(id, 180, 120, 20 + index * 300, 20), type: 'shape', kind: 'rect', blendMode: 'normal', fill: index ? '#294fa4' : '#dc6e37', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
    seed.assets[PHOTO] = { mediaType: 'image/jpeg', byteLength: photo.length, width: 1088, height: 1456 };
    seed.elements[PHOTO] = { ...elementBase('Original licensed fixture photograph', 180, 240, 20, 200), type: 'image', blendMode: 'normal', assetId: PHOTO, fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 } };
    seed.pages[PAGE].childIds = [LEFT, RIGHT, PHOTO];
    await verify(M6_MERGE_CHECK_NAMES[0], async () => {
      await owner!.goto(`${registration.urls.portal}/portal/`); await press(owner!.getByRole('button', { name: '新建文档', exact: true }));
      await text(owner!.getByLabel('名称', { exact: true }), 'M6 · 真实三方合并验收'); await option(owner!.getByLabel('文档类型', { exact: true }), registration.documentType); await press(owner!.getByRole('button', { name: '创建', exact: true }));
      await owner!.waitForURL(/#\/d\//); documentId = decodeURIComponent(new URL(owner!.url()).hash.match(/^#\/d\/([^/]+)/)![1]); await ready(0);
      const path = join(directory, 'explicit-merge-fixture.poster'); await writeFile(path, await exportNativePoster(seed, { [PHOTO]: photo }));
      if (m7Input) {
        await press(editor().getByRole('button', { name: '上传', exact: true }));
        const chooser = await activateAndWaitFor(owner!, editor().getByRole('button', { name: '导入可编辑 .poster 文件', exact: true }), m7Input, () => owner!.waitForEvent('filechooser'));
        await chooser.setFiles(path);
      } else await editor().getByTestId('native-upload').setInputFiles(path);
      await editor().getByTestId(`page-${PAGE}`).filter({ hasText: seed.pages[PAGE].name }).waitFor(m7Input ? { state: 'attached' } : undefined); await save(1);
      assert.deepEqual(json(toDraftScene(await snapshot(1))), json(seed)); await rival!.goto(url()); await ready(1, rival);
      return { documentId, formalBase: 1, isolatedProfiles: 2, opaqueOrigin: true, photoSha256: hash(photo), actualSBlob: true };
    });
    let firstSource: RecoverySourceRecord, firstBytes: Buffer;
    await verify(M6_MERGE_CHECK_NAMES[1], async () => {
      await name(LEFT, 'local left chosen'); await text(editor().getByLabel('元素宽度', { exact: true }), '210'); await name(RIGHT, 'local right discarded');
      await name(LEFT, 'remote left discarded', rival); await text(editor(rival).getByLabel('X', { exact: true }), '55', rival); await name(RIGHT, 'remote right chosen', rival); await save(2, rival);
      await conflict(); const pinned = await prepare(); firstSource = pinned.source; firstBytes = pinned.bytes;
      assert.equal(firstSource.base.versionIdx, 1); const decoded = decodeRecovery(pinned.bytes); assert.equal(decoded.content.scene.elements[LEFT].name, 'local left chosen');
      assert.deepEqual(Buffer.from(decoded.bytes[PHOTO]), photo); assert.deepEqual(json(decoded.content.source.savedScene), json(toDraftScene(await snapshot(1))));
      assert.equal(await editor().getByTestId('poster-editor').getAttribute('data-version'), '1'); assert.equal(await currentVersion(), 2);
      await owner!.screenshot({ path: join(directory, 'source-retained-before-adoption.png'), fullPage: true });
      return { sourceId: firstSource.ref.recordId, sourceDigest: firstSource.ref.digest, sourceByteLength: firstBytes.length, sourceFile: pinned.sourceFile, base: 1, current: 2, noLocalBaseReset: true };
    });
    await verify(M6_MERGE_CHECK_NAMES[2], async () => {
      await openLatest(2); assert.equal(await editor().getByTestId('poster-editor').getAttribute('data-dirty'), 'false'); await agentBlocked();
      assert(await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).isDisabled());
      await choose(LEFT, '我的修改'); await choose(RIGHT, '最新版本');
      const previewSummary = panel().getByText('完整合并结果 · 1 页', { exact: true });
      if (m7Input) {
        // The narrow review scrolls independently; PagePreview only renders
        // after intersection. Reach and reopen its real disclosure with the
        // selected input so the preview enters that scroll viewport.
        if (await previewSummary.locator('..').getAttribute('open') !== null) await press(previewSummary);
        await press(previewSummary); assert.notEqual(await previewSummary.locator('..').getAttribute('open'), null);
      } else await previewSummary.scrollIntoViewIfNeeded();
      await panel().locator('img.page-preview').first().waitFor({ timeout: 90_000 });
      const archive = await download('下载合并审查包', 'two-field-review'), decoded = decodeMergeEnvelope(archive), candidate = decoded.envelope.candidate; assert(candidate);
      const beforeReopenReview = lastDownloadName;
      assert.equal(candidate.scene.elements[LEFT].name, 'local left chosen'); assert.equal(candidate.scene.elements[RIGHT].name, 'remote right chosen');
      assert.equal(candidate.scene.elements[LEFT].width, 210); assert.equal(candidate.scene.elements[LEFT].transform[4], 55); assert.equal(decoded.envelope.confirmation, null);
      assert.equal(Object.keys(decoded.envelope.choices).length, 2); assert.equal(await currentVersion(), 2);
      assert.deepEqual(Buffer.from((await record(firstSource.ref.recordId) as RecoverySourceRecord).payload), firstBytes);
      let reopenedChoices: Record<string, unknown> = {};
      if (m7Input) {
        await owner!.reload(); await ready(2); await panel().waitFor({ timeout: 90_000 });
        for (const [id, side] of [[LEFT, '我的修改'], [RIGHT, '最新版本']] as const) {
          const chosen = panel().getByRole('group', { name: new RegExp(`${id}.*name`) }).getByRole('button', { name: side, exact: true });
          await chosen.waitFor({ timeout: 90_000 }); assert.equal(await chosen.getAttribute('aria-pressed'), 'true'); assert(await chosen.isEnabled());
        }
        const reopenedArchive = await download('下载合并审查包', 'two-field-review-reopened'), reopened = decodeMergeEnvelope(reopenedArchive);
        for (const key of ['choices', 'base', 'remote', 'sourceRef', 'scenes'] as const) assert.deepEqual(reopened.envelope[key], decoded.envelope[key]);
        assert(reopened.envelope.candidate); assert.deepEqual(reopened.envelope.candidate.scene, candidate.scene); assert.deepEqual(reopened.envelope.candidate.resourceBindings, candidate.resourceBindings);
        for (const key of ['choiceRevision', 'algorithmVersion', 'policyVersion'] as const) assert.equal(reopened.envelope[key], decoded.envelope[key]);
        for (const key of ['planDigest', 'basisDigest', 'generation'] as const) assert.notEqual(reopened.envelope[key], decoded.envelope[key]);
        assert.notEqual(reopened.envelope.candidate.digest, candidate.digest);
        assert.equal(reopened.envelope.confirmation, null); assert.deepEqual(reopened.bytes, decoded.bytes);
        reopenedChoices = { choicesSurviveReopen: true, beforeReopenReview, afterReopenReview: lastDownloadName };
        assert.notEqual(beforeReopenReview, lastDownloadName); assert.equal(await currentVersion(), 2);
      } else await panel().evaluate(element => { element.scrollTop = 0; });
      await owner!.screenshot({ path: join(directory, 'two-field-review.png'), fullPage: true });
      return { reviewSha256: hash(archive), choiceRevision: decoded.envelope.choiceRevision, localChoice: LEFT, remoteChoice: RIGHT, automaticIndependentSizeAndTransform: true, agentRequests, ...reopenedChoices };
    });
    await verify(M6_MERGE_CHECK_NAMES[3], async () => {
      const remote = await snapshot(2); await press(panel().getByRole('button', { name: '确认并保存合并版本', exact: true })); await ready(3); await editor().locator('[data-testid="save-version"]:enabled').waitFor({ timeout: 90_000 });
      const merged = await snapshot(3); assert.equal(merged.elements[LEFT].name, 'local left chosen'); assert.equal(merged.elements[RIGHT].name, 'remote right chosen');
      assert.equal(merged.elements[LEFT].width, 210); assert.equal(merged.elements[LEFT].transform[4], 55); assert.equal(await editor().getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
      const committed = (await records()).find(item => item.kind === 'merge' && item.state === 'committed'); assert(committed?.kind === 'merge');
      const archive = decodeMergeEnvelope(new Uint8Array(committed.payload)); assert(archive.envelope.confirmation); assert.equal(await currentVersion(), 3);
      await press(editor().getByRole('button', { name: '撤销', exact: true })); const undone = await native('undo-is-remote'); assert.deepEqual(json(undone.scene), json(toDraftScene(remote))); assert.deepEqual(Buffer.from(undone.assets[PHOTO]), photo);
      // Observe the actual durable Undo before Redo so an older clean draft cannot satisfy the later condition.
      const undoDraft = await persistedDraft(3, true);
      assert.deepEqual(json(undoDraft.decoded.state.scene), json(toDraftScene(remote))); assert.deepEqual(json(undoDraft.decoded.state.savedScene), json(toDraftScene(merged)));
      assert.deepEqual(undoDraft.decoded.state.undo, []); assert.deepEqual(json(undoDraft.decoded.state.redo), [json(toDraftScene(merged))]); assert.deepEqual(Buffer.from(undoDraft.decoded.bytes[PHOTO]), photo);
      assert(await editor().getByRole('button', { name: '撤销', exact: true }).isDisabled()); await press(editor().getByRole('button', { name: '重做', exact: true }));
      // UI cleanliness is synchronous; wait for Host storage to contain the complete Redo state before navigating.
      const redoDraft = await persistedDraft(3, false);
      assert.deepEqual(json(redoDraft.decoded.state.scene), json(toDraftScene(merged))); assert.deepEqual(json(redoDraft.decoded.state.savedScene), json(toDraftScene(merged)));
      assert.deepEqual(json(redoDraft.decoded.state.undo), [json(toDraftScene(remote))]); assert.deepEqual(redoDraft.decoded.state.redo, []); assert.deepEqual(Buffer.from(redoDraft.decoded.bytes[PHOTO]), photo);
      await writeFile(join(directory, 'redo-persisted-draft.zip'), redoDraft.bytes);
      await owner!.reload(); await ready(3); const reopened = await native('merged-reopened'); assert.deepEqual(json(reopened.scene), json(toDraftScene(merged))); assert.deepEqual(Buffer.from(reopened.assets[PHOTO]), photo);
      assert.deepEqual(Buffer.from((await record(firstSource.ref.recordId) as RecoverySourceRecord).payload), firstBytes); assert(!new URL(owner!.url()).searchParams.has('recoveryIntent'));
      return { formalVersion: 3, mergeId: committed.ref.recordId, confirmedPayloadDigest: committed.ref.digest, undoOnlyRemote: true, redoDraftSha256: hash(redoDraft.bytes), redoDraftUpdatedAt: redoDraft.updatedAt, sourceStillRetained: true, exactPhotoAfterReopen: true };
    });
    await verify(M6_MERGE_CHECK_NAMES[4], async () => {
      await rival!.reload(); await ready(3, rival); await name(LEFT, 'unknown local content'); await name(RIGHT, 'unknown remote content', rival); await save(4, rival);
      await conflict(); await prepare(); await openLatest(4); await panel().locator('button.button.primary:enabled').waitFor({ timeout: 90_000 });
      await owner!.evaluate(endpoint => { const state = (window as FaultWindow).__posterM6ResponseLoss; if (!state) throw new Error('Missing explicit response-loss fixture'); state.endpoint = endpoint; state.armed = true; }, `${api()}/versions`);
      await press(panel().getByRole('button', { name: '确认并保存合并版本', exact: true })); await panel().getByText('提交结果尚未确认。重复保存与 Agent 已暂停；请保留备份并打开最新版本核对。', { exact: true }).waitFor({ timeout: 40_000 });
      const fault = await owner!.evaluate(() => { const state = (window as FaultWindow).__posterM6ResponseLoss!; return { lost: state.lost, actualSuccess: state.actualSuccess }; }); assert.deepEqual(fault, { lost: 1, actualSuccess: true });
      assert.equal(await currentVersion(), 5); assert.equal(await editor().getByTestId('poster-editor').getAttribute('data-version'), '4'); await agentBlocked();
      const unknown = (await records()).find(item => item.kind === 'merge' && item.state === 'unknown'); assert(unknown?.kind === 'merge' && unknown.state === 'unknown' && unknown.attempt);
      const unknownSource = await record(unknown.sourceRef.recordId); assert(unknownSource.kind === 'source');
      const archive = await download('下载合并审查包', 'unknown-confirmed-merge'), decoded = decodeMergeEnvelope(archive); assert(decoded.envelope.confirmation && decoded.envelope.candidate);
      const unknownReview = lastDownloadName;
      assert.deepEqual(json(decoded.envelope.candidate.scene), json(toDraftScene(await snapshot(5))));
      await press(panel().getByRole('button', { name: '重新核对并准备打开', exact: true })); await owner!.getByRole('button', { name: '打开最新版本', exact: true }).waitFor({ timeout: 90_000 });
      const successor = (await records()).find((item): item is RecoverySourceRecord => item.kind === 'source' && item.metadata.previousMergeId === unknown.ref.recordId); assert(successor); assert.equal(successor.base.versionIdx, 4);
      const newSource = decodeRecovery(new Uint8Array(successor.payload)); assert.deepEqual(json(newSource.content.source.savedScene), json(toDraftScene(await snapshot(4)))); assert.deepEqual(json(newSource.content.scene), json(toDraftScene(await snapshot(5))));
      await press(panel().getByRole('button', { name: '取消打开，保留源包', exact: true })); await panel().getByText('提交结果尚未确认。重复保存与 Agent 已暂停；请保留备份并打开最新版本核对。', { exact: true }).waitFor(); await agentBlocked();
      const count = (await records()).filter(item => item.kind === 'source').length; await press(panel().getByRole('button', { name: '重新核对并准备打开', exact: true })); await owner!.getByRole('button', { name: '打开最新版本', exact: true }).waitFor(); assert.equal((await records()).filter(item => item.kind === 'source').length, count);
      await openLatest(5); await panel().getByRole('button', { name: '确认使用正式版本', exact: true }).waitFor({ timeout: 90_000 }); assert(await editor().getByTestId('save-version').isDisabled());
      assert.equal(await panel().getByText('双方修改可自动组合。请确认后保存为新的正式版本。', { exact: true }).count(), 0);
      await press(panel().getByRole('button', { name: '确认使用正式版本', exact: true })); await editor().locator('[data-testid="save-version"]:enabled').waitFor({ timeout: 90_000 }); assert.equal(await currentVersion(), 5);
      const retainedUnknown = await record(unknown.ref.recordId); assert.equal(retainedUnknown.kind === 'merge' && retainedUnknown.state, 'unknown');
      const reconciled = (await records()).find(item => item.kind === 'merge' && item.state === 'ready' && item.sourceRef.recordId === successor.ref.recordId); assert(reconciled?.kind === 'merge' && reconciled.state === 'ready');
      assert.deepEqual(json(reconciled.metadata.reconciliation), { previousMergeId: unknown.ref.recordId, attemptDigest: unknown.attempt.snapshotDigest, observedIdentity: reconciled.adopted, acknowledged: true });
      assert.match(await editor().getByTestId('poster-editor').getAttribute('data-status') ?? '', /该内容已在正式版本中/); assert(!new URL(owner!.url()).searchParams.has('recoveryIntent'));
      const formalScene = toDraftScene(await snapshot(5)), reconciledDraft = await persistedDraft(5, false);
      assert.deepEqual(json(reconciledDraft.decoded.state.scene), json(formalScene)); assert.deepEqual(json(reconciledDraft.decoded.state.savedScene), json(formalScene));
      assert.deepEqual(reconciledDraft.decoded.state.undo, []); assert.deepEqual(reconciledDraft.decoded.state.redo, []); assert.deepEqual(Buffer.from(reconciledDraft.decoded.bytes[PHOTO]), photo);
      await writeFile(join(directory, 'reconciled-persisted-draft.zip'), reconciledDraft.bytes);
      await owner!.screenshot({ path: join(directory, 'unknown-explicit-reconciliation.png'), fullPage: true }); await owner!.reload(); await ready(5); assert.equal(await currentVersion(), 5);
      const reopened = await native('reconciled-formal-reopened'); assert.deepEqual(json(reopened.scene), json(formalScene)); assert.deepEqual(Buffer.from(reopened.assets[PHOTO]), photo);
      const reopenedUnknown = await record(unknown.ref.recordId); assert(reopenedUnknown.kind === 'merge' && reopenedUnknown.state === 'unknown'); assert.deepEqual(reopenedUnknown.ref, unknown.ref); assert.deepEqual(Buffer.from(reopenedUnknown.payload), Buffer.from(unknown.payload));
      for (const original of [firstSource, unknownSource, successor]) { const retained = await record(original.ref.recordId); assert(retained.kind === 'source'); assert.deepEqual(retained.ref, original.ref); assert.deepEqual(Buffer.from(retained.payload), Buffer.from(original.payload)); }
      assert.equal(await currentVersion(), 5);
      return { originalUnknownMergeId: unknown.ref.recordId, successorSourceId: successor.ref.recordId, attemptedBase: 4, actualFormalVersion: 5, formalCommitsFromFault: 1, responseLoss: fault, unknownReview, sourcePayloadSha256: hash(new Uint8Array(successor.payload)), reconciledDraftSha256: hash(reconciledDraft.bytes), reconciledDraftUpdatedAt: reconciledDraft.updatedAt, exactSceneAndPhotoAfterReopen: true, preservedUnknown: true, explicitReconciliation: true, noDuplicateVersion: true, agentRequests };
    });
    if (m7Input) await verify(M7_MERGE_CHECK_NAMES[5], async () => {
      // Reuse the reconciled document so the source budget is exactly the first
      // source, the unknown attempt, its successor, and this final stale review.
      const previousSources = (await records()).filter((item): item is RecoverySourceRecord => item.kind === 'source');
      assert.equal(previousSources.length, 3);
      await owner!.reload(); await ready(5); await rival!.reload(); await ready(5, rival);
      const base = await snapshot(5);
      await name(LEFT, 'stale local retained'); await name(RIGHT, 'stale first remote', rival); await save(6, rival);
      await conflict(); const pinned = await prepare(); assert.equal(pinned.source.base.versionIdx, 5);
      const source = decodeRecovery(pinned.bytes);
      assert.deepEqual(json(source.content.source.savedScene), json(toDraftScene(base))); assert.equal(source.content.scene.elements[LEFT].name, 'stale local retained');
      assert.deepEqual(Buffer.from(source.bytes[PHOTO]), photo); assert.equal((await records()).filter(item => item.kind === 'source').length, 4);
      await openLatest(6); const staleUrl = owner!.url(), remote = await snapshot(6);
      await name(RIGHT, 'stale further remote', rival); await save(7, rival);
      await press(panel().getByRole('button', { name: '确认并保存合并版本', exact: true }));
      await panel().getByRole('alert').filter({ hasText: /正式版本已变化/ }).waitFor({ timeout: 90_000 });
      assert(await editor().getByTestId('save-version').isDisabled()); assert.equal(await currentVersion(), 7);
      assert.equal((await snapshot(7)).elements[RIGHT].name, 'stale further remote');
      const sourceAgain = await download('下载源恢复包', 'stale-source-retained'), sourceFile = lastDownloadName;
      assert.deepEqual(sourceAgain, pinned.bytes);
      const reviewBytes = await download('下载合并审查包', 'stale-review-retained'), reviewFile = lastDownloadName, review = decodeMergeEnvelope(reviewBytes);
      assert.equal(review.envelope.confirmation, null); assert.equal(review.envelope.base.versionIdx, 5); assert.equal(review.envelope.remote.versionIdx, 6);
      assert.deepEqual(review.envelope.sourceRef, pinned.source.ref); assert.deepEqual(json(review.envelope.scenes.remote), json(toDraftScene(remote)));
      assert.deepEqual(json(review.envelope.scenes.local), json(source.content.scene));
      for (const side of ['base', 'local', 'remote'] as const) assert.deepEqual(Buffer.from(review.bytes[side][PHOTO]), photo);
      const storedReview = (await records()).find(item => item.kind === 'merge' && item.sourceRef.recordId === pinned.source.ref.recordId);
      assert(storedReview?.kind === 'merge'); assert.deepEqual(Buffer.from(storedReview.payload), reviewBytes);
      assert.equal(owner!.url(), staleUrl); await owner!.reload();
      await owner!.getByRole('button', { name: '返回正式最新版本（保留恢复包）', exact: true }).waitFor({ timeout: 90_000 });
      const staleIntent = await record(pinned.intent.ref.recordId); assert(staleIntent.kind === 'intent' && staleIntent.state === 'stale'); assert.equal(staleIntent.target.versionIdx, 6);
      if (await owner!.locator(IFRAME).count()) assert.equal(await editor().getByRole('button', { name: '确认并保存合并版本', exact: true }).count(), 0);
      for (const original of [...previousSources, pinned.source]) {
        const retained = await record(original.ref.recordId); assert(retained.kind === 'source');
        assert.deepEqual(retained.ref, original.ref); assert.deepEqual(Buffer.from(retained.payload), Buffer.from(original.payload));
      }
      const retainedReview = await record(storedReview.ref.recordId); assert(retainedReview.kind === 'merge');
      assert.deepEqual(retainedReview.ref, storedReview.ref); assert.deepEqual(Buffer.from(retainedReview.payload), reviewBytes);
      assert.equal((await records()).filter(item => item.kind === 'source').length, 4); assert.equal(await currentVersion(), 7);
      await owner!.screenshot({ path: join(directory, 'stale-intent-keeps-recovery.png'), fullPage: true });
      return { adoptedVersion: 6, currentVersion: 7, rejectedStaleConfirmation: true, noExtraCommit: true, staleIntentGuarded: true,
        sourceRetained: true, reviewRetained: true, sourceFile, reviewFile };
    });
  }, failureArtifacts: async () => {
    if (owner && !owner.isClosed()) {
      await lifecycle.attempt(() => owner!.screenshot({ path: join(privateDirectory, 'failure.png'), fullPage: true }));
      const visible = await Promise.all(owner.frames().map(async (frame, index) => `Frame ${index}\n${await frame.evaluate(() => (document.body?.innerText ?? '').slice(0, 20_000)).catch(failure => { lifecycle.fail(failure); return `Unavailable: ${String(failure)}`; })}`));
      await writeFile(join(privateDirectory, 'failure-visible-text.txt'), visible.join('\n\n'));
    }
  }, collect: async () => {
    if (m7Input && evidence.length === M7_MERGE_CHECK_NAMES.length) boundArtifacts = await artifacts();
  }, publish: finalLifecycle => report(finalLifecycle.outcome === 'complete' ? 'passed' : 'failed', finalLifecycle.primaryFailure, finalLifecycle) });
}
