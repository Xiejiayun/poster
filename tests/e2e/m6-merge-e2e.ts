import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserContext, Page } from 'playwright';
import type { RecoveryRecord, RecoverySourceRecord } from '@unidocs/protocol-platform';
import { decodeSValue, isSBlob } from '@unidocs/svalue-codec';
import { applyOperations, assertPosterSnapshot, elementBase, exportNativePoster, importNativePoster, initialPosterScene, toDraftScene, type PosterDraftSceneV4, type PosterSnapshotV4 } from '@unidocs/doctype-poster';
import type { PosterRegistration } from '../../scripts/dev-local.ts';
import { decodeDraft, decodeRecovery } from '../../packages/view-poster/src/draft-codec.ts';
import { decodeMergeEnvelope } from '../../packages/view-poster/src/merge-codec.ts';

const IFRAME = 'iframe[title="当前版本 · 文档视图"]', PAGE = 'page-1', LEFT = 'm6-left', RIGHT = 'm6-right', PHOTO = 'm6-photo';
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
type FaultWindow = Window & { __posterM6ResponseLoss?: { endpoint: string; armed: boolean; lost: number; actualSuccess: boolean; restore(): void } };
export interface M6MergeE2eContext {
  page: Page; registration: PosterRegistration; output: string;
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

/** Real catalog, two isolated profiles, opaque Views, IndexedDB and Platform CAS.
 * The response-loss case discards one actual successful HTTP response after the
 * server committed. It neither substitutes a success nor rewrites recovery data.
 * Pages have their own strict console attribution because CAS 409 is intentional.
 */
export async function runM6MergeChecks(context: M6MergeE2eContext): Promise<void> {
  const { registration, check } = context, directory = join(context.output, 'm6-merge'); await mkdir(directory, { recursive: true });
  const browser = context.page.context().browser(); assert(browser);
  const storageState = await context.page.context().storageState();
  const profiles: BrowserContext[] = [], evidence: Record<string, unknown>[] = [], unexpected: string[] = [], diagnostics: { text: string; attribution: string }[] = [];
  let documentId = '', activeCheck = 'setup', serial = 0, agentRequests = 0, owner: Page | undefined, rival: Page | undefined;
  const api = () => `${registration.urls.portal}/api/v1/tenants/${registration.tenantId}/documents/${documentId}`;
  const url = () => `${registration.urls.portal}/portal/#/d/${documentId}`;
  const editor = (page = owner!) => page.frameLocator(IFRAME);
  const panel = () => editor().getByTestId('merge-review');
  async function report(status: 'running' | 'passed' | 'failed', error?: unknown) {
    await writeFile(join(directory, 'evidence.json'), JSON.stringify({ status, caseNames: M6_MERGE_CHECK_NAMES, checks: evidence, diagnostics,
      mechanism: 'Real Host UI, two isolated Chromium profiles, read-only durable-record inspection; one actual Platform success response is deliberately discarded before the Host can observe it.',
      diagnosticArtifacts: ['owner-trace.zip', 'rival-trace.zip', ...(status === 'failed' ? ['failure.png', 'failure-visible-text.txt'] : [])],
      remainingCoverage: ['Quota/abort and complete retention budgets are covered separately by Host/kernel tests.', 'This module does not run a real model or claim successful Agent output.', 'Multi-window simultaneous merge-choice CAS and uploaded-font conflicts require separate integration coverage.'],
      ...(status === 'failed' ? { failedCheck: activeCheck, error: error instanceof Error ? error.message : String(error) } : {}),
    }, null, 2) + '\n');
  }
  async function verify(name: string, work: () => Promise<Record<string, unknown>>) {
    activeCheck = name; await check(name, async () => { const result = await work(); assert.deepEqual(unexpected, [], 'M6 browser errors must have explicit attribution'); evidence.push({ name, ...result }); await report('running'); });
  }
  function observe(page: Page) {
    page.on('pageerror', error => unexpected.push(error.message));
    page.on('request', request => { if (request.method() === 'POST' && request.url() === `${api()}/agent-runs`) agentRequests++; });
    page.on('console', message => {
      if (message.type() !== 'error') return;
      const text = message.text(), location = message.location().url;
      const csp = text === " Note that 'script-src' was not explicitly set, so 'default-src' is used as a fallback." && location.startsWith(`${registration.urls.portal}/portal/assets/index-`) && location.endsWith('.js');
      const conflict = location === `${api()}/versions` && /^Failed to load resource: the server responded with a status of 409/.test(text);
      const attribution = csp ? 'existing Host CSP probe' : conflict ? 'intentional stale-base Platform CAS rejection' : 'unexpected';
      diagnostics.push({ text, attribution }); if (attribution === 'unexpected') unexpected.push(text);
    });
  }
  async function ready(at: number, target = owner!) {
    const view = editor(target); await view.locator(`[data-testid="poster-editor"][data-version="${at}"]`).waitFor({ timeout: 90_000 });
    await view.locator('canvas').first().waitFor({ timeout: 90_000 }); await view.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 });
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
  async function select(id: string, target = owner!) { await editor(target).getByRole('button', { name: '图层', exact: true }).click(); await editor(target).getByTestId(`layer-${id}`).click(); }
  async function name(id: string, value: string, target = owner!) { await select(id, target); await editor(target).getByLabel('图层名称', { exact: true }).fill(value); await editor(target).getByLabel('图层名称', { exact: true }).blur(); }
  async function save(at: number, target = owner!) { await editor(target).getByTestId('save-version').click(); await ready(at, target); await editor(target).locator('[data-testid="save-version"]:enabled').waitFor(); assert.equal(await currentVersion(), at); }
  async function download(button: string, name: string) {
    const pending = owner!.waitForEvent('download', { timeout: 45_000 }); await panel().getByRole('button', { name: button, exact: true }).click();
    const item = await pending, path = join(directory, `${++serial}-${name}.zip`); await item.saveAs(path); assert.equal(await item.failure(), null); return readFile(path);
  }
  async function native(name: string) {
    await editor().getByLabel('导出格式', { exact: true }).selectOption('poster'); const pending = owner!.waitForEvent('download', { timeout: 45_000 }); await editor().getByTestId('export').click();
    const item = await pending, path = join(directory, `${++serial}-${name}.poster`); await item.saveAs(path); return importNativePoster(await readFile(path));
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
    await editor().getByTestId('save-version').click(); await editor().getByRole('alert').filter({ hasText: /冲突|版本/ }).first().waitFor({ timeout: 30_000 });
    await panel().getByRole('button', { name: '保留草稿并准备合并', exact: true }).waitFor();
  }
  async function prepare() {
    await panel().getByRole('button', { name: '保留草稿并准备合并', exact: true }).click(); await owner!.getByRole('button', { name: '打开最新版本', exact: true }).waitFor({ timeout: 90_000 });
    assert(await editor().getByTestId('save-version').isDisabled()); const all = await records(), pending = all.filter(item => item.kind === 'intent' && item.state === 'prepared'); assert.equal(pending.length, 1);
    const intent = pending[0]; assert(intent.kind === 'intent'); const source = all.find((item): item is RecoverySourceRecord => item.kind === 'source' && item.ref.recordId === intent.sourceRef.recordId); assert(source);
    const bytes = await download('下载源恢复包', 'source'); assert.equal(`sha256:${hash(bytes)}`, source.ref.digest); assert.deepEqual(bytes, Buffer.from(source.payload));
    return { source, bytes };
  }
  async function openLatest(at: number) {
    await owner!.getByRole('button', { name: '打开最新版本', exact: true }).click(); await ready(at); await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).or(panel().getByRole('button', { name: '确认使用正式版本', exact: true })).waitFor({ timeout: 90_000 });
    assert(new URL(owner!.url()).searchParams.has('recoveryIntent'), 'Host control must carry only the opaque intent locator');
  }
  async function choose(id: string, side: '我的修改' | '最新版本') {
    const group = panel().getByRole('group', { name: new RegExp(`${id}.*name`) }); assert.equal(await group.count(), 1);
    await group.getByRole('button', { name: side, exact: true }).click(); await group.locator('button[aria-pressed="true"]:enabled').waitFor({ timeout: 90_000 });
  }
  async function agentBlocked() {
    const before = agentRequests; assert(await editor().getByTestId('save-version').isDisabled()); assert.match(await editor().getByTestId('agent-context').innerText(), /Agent 已暂停/);
    await owner!.getByRole('button', { name: '让 Agent 跑一轮', exact: true }).click(); await owner!.getByText(/运行前保存检查未完成，Agent 没有启动/).waitFor({ timeout: 35_000 });
    assert.equal(agentRequests, before, 'The Agent gate must reject before any agent-runs request');
  }

  await report('running');
  try {
    for (let index = 0; index < 2; index++) {
      const profile = await browser.newContext({ viewport: { width: 1800, height: 1200 }, locale: 'zh-CN', acceptDownloads: true, storageState }); profiles.push(profile);
      await profile.tracing.start({ screenshots: true, snapshots: true, sources: true });
    }
    owner = await profiles[0].newPage(); rival = await profiles[1].newPage(); observe(owner); observe(rival);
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
      await owner!.goto(`${registration.urls.portal}/portal/`); await owner!.getByRole('button', { name: '新建文档', exact: true }).click();
      await owner!.getByLabel('名称', { exact: true }).fill('M6 · 真实三方合并验收'); await owner!.getByLabel('文档类型', { exact: true }).selectOption(registration.documentType); await owner!.getByRole('button', { name: '创建', exact: true }).click();
      await owner!.waitForURL(/#\/d\//); documentId = decodeURIComponent(new URL(owner!.url()).hash.match(/^#\/d\/([^/]+)/)![1]); await ready(0);
      const path = join(directory, 'explicit-merge-fixture.poster'); await writeFile(path, await exportNativePoster(seed, { [PHOTO]: photo })); await editor().getByTestId('native-upload').setInputFiles(path);
      await editor().getByTestId(`page-${PAGE}`).filter({ hasText: seed.pages[PAGE].name }).waitFor(); await save(1);
      assert.deepEqual(json(toDraftScene(await snapshot(1))), json(seed)); await rival!.goto(url()); await ready(1, rival);
      return { documentId, formalBase: 1, isolatedProfiles: 2, opaqueOrigin: true, photoSha256: hash(photo), actualSBlob: true };
    });
    let firstSource: RecoverySourceRecord, firstBytes: Buffer;
    await verify(M6_MERGE_CHECK_NAMES[1], async () => {
      await name(LEFT, 'local left chosen'); await editor().getByLabel('元素宽度', { exact: true }).fill('210'); await name(RIGHT, 'local right discarded');
      await name(LEFT, 'remote left discarded', rival); await editor(rival).getByLabel('X', { exact: true }).fill('55'); await name(RIGHT, 'remote right chosen', rival); await save(2, rival);
      await conflict(); const pinned = await prepare(); firstSource = pinned.source; firstBytes = pinned.bytes;
      assert.equal(firstSource.base.versionIdx, 1); const decoded = decodeRecovery(pinned.bytes); assert.equal(decoded.content.scene.elements[LEFT].name, 'local left chosen');
      assert.deepEqual(Buffer.from(decoded.bytes[PHOTO]), photo); assert.deepEqual(json(decoded.content.source.savedScene), json(toDraftScene(await snapshot(1))));
      assert.equal(await editor().getByTestId('poster-editor').getAttribute('data-version'), '1'); assert.equal(await currentVersion(), 2);
      await owner!.screenshot({ path: join(directory, 'source-retained-before-adoption.png'), fullPage: true });
      return { sourceId: firstSource.ref.recordId, sourceDigest: firstSource.ref.digest, sourceByteLength: firstBytes.length, base: 1, current: 2, noLocalBaseReset: true };
    });
    await verify(M6_MERGE_CHECK_NAMES[2], async () => {
      await openLatest(2); assert.equal(await editor().getByTestId('poster-editor').getAttribute('data-dirty'), 'false'); await agentBlocked();
      assert(await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).isDisabled());
      await choose(LEFT, '我的修改'); await choose(RIGHT, '最新版本');
      await panel().getByText('完整合并结果 · 1 页', { exact: true }).scrollIntoViewIfNeeded(); await panel().locator('img.page-preview').first().waitFor({ timeout: 90_000 });
      const archive = await download('下载合并审查包', 'two-field-review'), decoded = decodeMergeEnvelope(archive), candidate = decoded.envelope.candidate; assert(candidate);
      assert.equal(candidate.scene.elements[LEFT].name, 'local left chosen'); assert.equal(candidate.scene.elements[RIGHT].name, 'remote right chosen');
      assert.equal(candidate.scene.elements[LEFT].width, 210); assert.equal(candidate.scene.elements[LEFT].transform[4], 55); assert.equal(decoded.envelope.confirmation, null);
      assert.equal(Object.keys(decoded.envelope.choices).length, 2); assert.equal(await currentVersion(), 2);
      assert.deepEqual(Buffer.from((await record(firstSource.ref.recordId) as RecoverySourceRecord).payload), firstBytes);
      await panel().evaluate(element => { element.scrollTop = 0; });
      await owner!.screenshot({ path: join(directory, 'two-field-review.png'), fullPage: true });
      return { reviewSha256: hash(archive), choiceRevision: decoded.envelope.choiceRevision, localChoice: LEFT, remoteChoice: RIGHT, automaticIndependentSizeAndTransform: true, agentRequests };
    });
    await verify(M6_MERGE_CHECK_NAMES[3], async () => {
      const remote = await snapshot(2); await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).click(); await ready(3); await editor().locator('[data-testid="save-version"]:enabled').waitFor({ timeout: 90_000 });
      const merged = await snapshot(3); assert.equal(merged.elements[LEFT].name, 'local left chosen'); assert.equal(merged.elements[RIGHT].name, 'remote right chosen');
      assert.equal(merged.elements[LEFT].width, 210); assert.equal(merged.elements[LEFT].transform[4], 55); assert.equal(await editor().getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
      const committed = (await records()).find(item => item.kind === 'merge' && item.state === 'committed'); assert(committed?.kind === 'merge');
      const archive = decodeMergeEnvelope(new Uint8Array(committed.payload)); assert(archive.envelope.confirmation); assert.equal(await currentVersion(), 3);
      await editor().getByRole('button', { name: '撤销', exact: true }).click(); const undone = await native('undo-is-remote'); assert.deepEqual(json(undone.scene), json(toDraftScene(remote))); assert.deepEqual(Buffer.from(undone.assets[PHOTO]), photo);
      // Observe the actual durable Undo before Redo so an older clean draft cannot satisfy the later condition.
      const undoDraft = await persistedDraft(3, true);
      assert.deepEqual(json(undoDraft.decoded.state.scene), json(toDraftScene(remote))); assert.deepEqual(json(undoDraft.decoded.state.savedScene), json(toDraftScene(merged)));
      assert.deepEqual(undoDraft.decoded.state.undo, []); assert.deepEqual(json(undoDraft.decoded.state.redo), [json(toDraftScene(merged))]); assert.deepEqual(Buffer.from(undoDraft.decoded.bytes[PHOTO]), photo);
      assert(await editor().getByRole('button', { name: '撤销', exact: true }).isDisabled()); await editor().getByRole('button', { name: '重做', exact: true }).click();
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
      await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).click(); await panel().getByText('提交结果尚未确认。重复保存与 Agent 已暂停；请保留备份并打开最新版本核对。', { exact: true }).waitFor({ timeout: 40_000 });
      const fault = await owner!.evaluate(() => { const state = (window as FaultWindow).__posterM6ResponseLoss!; return { lost: state.lost, actualSuccess: state.actualSuccess }; }); assert.deepEqual(fault, { lost: 1, actualSuccess: true });
      assert.equal(await currentVersion(), 5); assert.equal(await editor().getByTestId('poster-editor').getAttribute('data-version'), '4'); await agentBlocked();
      const unknown = (await records()).find(item => item.kind === 'merge' && item.state === 'unknown'); assert(unknown?.kind === 'merge' && unknown.state === 'unknown' && unknown.attempt);
      const unknownSource = await record(unknown.sourceRef.recordId); assert(unknownSource.kind === 'source');
      const archive = await download('下载合并审查包', 'unknown-confirmed-merge'), decoded = decodeMergeEnvelope(archive); assert(decoded.envelope.confirmation && decoded.envelope.candidate);
      assert.deepEqual(json(decoded.envelope.candidate.scene), json(toDraftScene(await snapshot(5))));
      await panel().getByRole('button', { name: '重新核对并准备打开', exact: true }).click(); await owner!.getByRole('button', { name: '打开最新版本', exact: true }).waitFor({ timeout: 90_000 });
      const successor = (await records()).find((item): item is RecoverySourceRecord => item.kind === 'source' && item.metadata.previousMergeId === unknown.ref.recordId); assert(successor); assert.equal(successor.base.versionIdx, 4);
      const newSource = decodeRecovery(new Uint8Array(successor.payload)); assert.deepEqual(json(newSource.content.source.savedScene), json(toDraftScene(await snapshot(4)))); assert.deepEqual(json(newSource.content.scene), json(toDraftScene(await snapshot(5))));
      await panel().getByRole('button', { name: '取消打开，保留源包', exact: true }).click(); await panel().getByText('提交结果尚未确认。重复保存与 Agent 已暂停；请保留备份并打开最新版本核对。', { exact: true }).waitFor(); await agentBlocked();
      const count = (await records()).filter(item => item.kind === 'source').length; await panel().getByRole('button', { name: '重新核对并准备打开', exact: true }).click(); await owner!.getByRole('button', { name: '打开最新版本', exact: true }).waitFor(); assert.equal((await records()).filter(item => item.kind === 'source').length, count);
      await openLatest(5); await panel().getByRole('button', { name: '确认使用正式版本', exact: true }).waitFor({ timeout: 90_000 }); assert(await editor().getByTestId('save-version').isDisabled());
      await panel().getByRole('button', { name: '确认使用正式版本', exact: true }).click(); await editor().locator('[data-testid="save-version"]:enabled').waitFor({ timeout: 90_000 }); assert.equal(await currentVersion(), 5);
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
      return { originalUnknownMergeId: unknown.ref.recordId, successorSourceId: successor.ref.recordId, attemptedBase: 4, actualFormalVersion: 5, formalCommitsFromFault: 1, responseLoss: fault, sourcePayloadSha256: hash(new Uint8Array(successor.payload)), reconciledDraftSha256: hash(reconciledDraft.bytes), reconciledDraftUpdatedAt: reconciledDraft.updatedAt, exactSceneAndPhotoAfterReopen: true, preservedUnknown: true, explicitReconciliation: true, noDuplicateVersion: true, agentRequests };
    });
    await report('passed');
  } catch (error) {
    await report('failed', error);
    if (owner && !owner.isClosed()) {
      await owner.screenshot({ path: join(directory, 'failure.png'), fullPage: true }).catch(failure => diagnostics.push({ text: String(failure), attribution: 'failure screenshot unavailable' }));
      const visible = await Promise.all(owner.frames().map(async (frame, index) => `Frame ${index}\n${await frame.evaluate(() => (document.body?.innerText ?? '').slice(0, 20_000)).catch(failure => `Unavailable: ${String(failure)}`)}`));
      await writeFile(join(directory, 'failure-visible-text.txt'), visible.join('\n\n'));
      await report('failed', error);
    }
    throw error;
  } finally {
    for (const [index, profile] of profiles.entries()) {
      try { await profile.tracing.stop({ path: join(directory, index ? 'rival-trace.zip' : 'owner-trace.zip') }); } finally { await profile.close(); }
    }
  }
}
