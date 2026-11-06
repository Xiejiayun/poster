import { expectedHostCspConsole, expectedHttpConsole, profileFor, contextOptions } from './browser-profiles.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type { RecoveryIntentRecord, RecoveryRecord, RecoverySourceRecord } from '@unidocs/protocol-platform';
import { decodeSValue, isSBlob } from '@unidocs/svalue-codec';
import { applyOperations, assertPosterSnapshot, clonePoster, elementBase, exportNativePoster, importNativePoster, initialPosterScene, toDraftScene, type PosterDraftSceneV4, type PosterSnapshotV4 } from '@unidocs/doctype-poster';
import { decodeRecovery } from '../../packages/view-poster/src/draft-codec.ts';
import { decodeMergeEnvelope, materializeMergeBytes } from '../../packages/view-poster/src/merge-codec.ts';
import type { M6MergeE2eContext } from './m6-merge-e2e.ts';
import { MERGE_BOUNDARY_RESOURCES, VerificationLifecycle, observeOwnedContext, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';
import type { LifecycleEvidence } from '../../scripts/verification-contract.ts';

const IFRAME = 'iframe[title="当前版本 · 文档视图"]', PAGE = 'page-1', SHAPE = 'm6-boundary-shape', PHOTO = 'm6-boundary-photo';
const FAULT_KEY = '__posterM6BoundaryFault';
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
interface BoundaryFault { kind: 'blob-read' | 'merge-write'; armed: boolean; count: number; hash?: string; recordId?: string }
export const M6_MERGE_BOUNDARY_CHECK_NAMES = [
  'M6 a second remote update rejects confirmation and repeated old-intent adoption without losing B/L',
  'M6 an adopted readBlob failure preserves the source and cannot expose confirmation',
  'M6 an aborted saveRecoveryMerge transaction preserves the last durable review and downloadable source',
  'M6 the actual View controller refuses a 21-page candidate while retaining both valid branches',
  'M6 a real photo deletion versus modification needs explicit structural review and keeps its SBlob reference',
  'M6 conflicting page reorders require an explicit choice and survive a formal save and reopen',
  'M6 competing cross-page photo moves preserve independent edits and original SBlob bytes after explicit review',
] as const;

/** Additional actual Host/opaque-View checks. Failure injections only reject a
 * specific blob fetch or abort a real IndexedDB transaction once. They neither
 * replace successful responses nor alter persisted recovery records. */
export async function runM6MergeBoundaryChecks(context: M6MergeE2eContext): Promise<void> {
  const { registration, check } = context, directory = join(context.output, 'm6-merge-boundaries');
  await mkdir(directory, { recursive: true });
  const privateDirectory = join(`${context.output}-private`, 'm6-merge-boundaries'); await mkdir(privateDirectory, { recursive: true });
  const browser = context.page.context().browser(); assert(browser);
  const storageState = await context.page.context().storageState();
  const profiles: BrowserContext[] = [], evidence: Record<string, unknown>[] = [], unexpected: string[] = [], diagnostics: { text: string; attribution: string }[] = [];
  const pageErrors: string[] = [], unexpectedConsole: string[] = [];
  const lifecycle = new VerificationLifecycle(MERGE_BOUNDARY_RESOURCES, { pageErrors, unexpectedConsole });
  let owner: Page | undefined, rival: Page | undefined, documentId = '', activeCheck = 'setup', serial = 0, agentRequests = 0;
  const api = () => `${registration.urls.portal}/api/v1/tenants/${registration.tenantId}/documents/${documentId}`;
  const url = () => `${registration.urls.portal}/portal/#/d/${documentId}`;
  const editor = (page = owner!) => page.frameLocator(IFRAME);
  const panel = () => editor().getByTestId('merge-review');
  const photo = await readFile(resolve(import.meta.dirname, '../fixtures/v1/assets/october-still-life.jpg'));
  async function report(status: 'running' | 'passed' | 'failed', error?: unknown, final?: LifecycleEvidence) {
    await writeFile(join(directory, 'evidence.json'), JSON.stringify({ status, caseNames: M6_MERGE_BOUNDARY_CHECK_NAMES, checks: evidence, diagnostics,
      unexpected, failures: lifecycle.errors.map(String), ...(final ? { lifecycle: final, finalizedAt: final.finalizedAt } : {}),
      mechanism: 'Real catalog documents and Platform CAS through two isolated browser profiles and opaque Views. Durable records are inspected read-only. Explicit one-shot fixtures reject one photo read or abort one merge-review IndexedDB transaction; no success or persisted data is fabricated.',
      diagnosticArtifacts: { scope: 'private-sibling-directory', files: ['owner-trace.zip', 'rival-trace.zip', ...(status === 'failed' ? ['failure.png', 'failure-visible-text.txt'] : [])] },
      remainingCoverage: ['This checks the real 21-page merge rejection, not the complete Host 512 MiB database budget.', 'Uploaded-font conflicts and simultaneous multi-window choice CAS remain separate integration coverage.'],
      ...(status === 'failed' ? { failedCheck: activeCheck, error: error instanceof Error ? error.message : String(error) } : {}),
    }, null, 2) + '\n');
  }
  async function verify(name: string, work: () => Promise<Record<string, unknown>>) {
    activeCheck = name; await check(name, async () => { const result = await work(); assert.deepEqual(unexpected, [], 'Every M6 boundary browser error needs explicit attribution'); evidence.push({ name, ...result }); await report('running'); });
  }
  function observe(page: Page) {
    page.on('pageerror', error => { unexpected.push(error.message); pageErrors.push(error.message); });
    page.on('request', request => { if (request.method() === 'POST' && request.url() === `${api()}/agent-runs`) agentRequests++; });
    page.on('console', message => {
      if (message.type() !== 'error') return;
      const text = message.text(), location = message.location().url;
      const csp = expectedHostCspConsole(profileFor(browser!).engine, text, location, registration.urls.portal);
      const cas = location === `${api()}/versions` && expectedHttpConsole(profileFor(browser!).engine, text, 409);
      const attribution = csp ? 'existing Host CSP probe' : cas ? 'intentional stale-base Platform CAS rejection' : 'unexpected';
      diagnostics.push({ text, attribution }); if (attribution === 'unexpected') { unexpected.push(text); unexpectedConsole.push(text); }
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
      const response = await fetch(endpoint, { cache: 'no-store' }); if (!response.ok) throw new Error(`M6 boundary document HTTP ${response.status}`);
      const value: unknown = await response.json();
      if (!value || typeof value !== 'object' || !('currentVersionIdx' in value) || typeof value.currentVersionIdx !== 'number' || !Number.isInteger(value.currentVersionIdx)) throw new Error('Missing current version');
      return value.currentVersionIdx;
    }, api());
  }
  async function snapshot(at: number): Promise<PosterSnapshotV4> {
    const bytes = await owner!.evaluate(async endpoint => { const response = await fetch(endpoint, { cache: 'no-store' }); if (!response.ok) throw new Error(`M6 boundary snapshot HTTP ${response.status}`); return [...new Uint8Array(await response.arrayBuffer())]; }, `${api()}/versions/${at}/snapshot`);
    const result = decodeSValue(Uint8Array.from(bytes)); assertPosterSnapshot(result); assert.equal(result.schemaVersion, 4); return result as PosterSnapshotV4;
  }
  async function records(): Promise<RecoveryRecord[]> {
    const rows = await owner!.evaluate(async id => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open('unidocs-view-recoveries-v1', 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); request.onupgradeneeded = () => { request.transaction?.abort(); reject(new Error('Expected existing recovery database')); }; });
      try {
        const transaction = database.transaction(['records', 'payloads'], 'readonly');
        const all = <T>(store: string) => new Promise<T[]>((resolve, reject) => { const request = transaction.objectStore(store).getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
        const [headers, bodies] = await Promise.all([all<{ key: string; scope: string; record: Record<string, unknown> }>('records'), all<{ key: string; payload: ArrayBuffer; baseSnapshotCbor?: ArrayBuffer }>('payloads')]);
        return headers.filter(row => JSON.parse(row.scope)[2] === id).map(row => { const body = bodies.find(item => item.key === row.key); return { header: row.record, payload: body ? [...new Uint8Array(body.payload)] : null, baseSnapshotCbor: body?.baseSnapshotCbor ? [...new Uint8Array(body.baseSnapshotCbor)] : null }; });
      } finally { database.close(); }
    }, documentId);
    return rows.map(row => ({ ...row.header, ...(row.payload ? { payload: Uint8Array.from(row.payload).buffer } : {}), ...(row.baseSnapshotCbor ? { baseSnapshotCbor: Uint8Array.from(row.baseSnapshotCbor).buffer } : {}) }) as unknown as RecoveryRecord);
  }
  async function record(id: string) { const row = (await records()).find(item => item.ref.recordId === id); assert(row, `Missing recovery ${id}`); return row; }
  async function select(id: string, target = owner!) { await editor(target).getByRole('button', { name: '图层', exact: true }).click(); await editor(target).getByTestId(`layer-${id}`).click(); }
  async function name(id: string, value: string, target = owner!) { await select(id, target); await editor(target).getByLabel('图层名称', { exact: true }).fill(value); await editor(target).getByLabel('图层名称', { exact: true }).blur(); }
  async function save(at: number, target = owner!) { await editor(target).getByTestId('save-version').click(); await ready(at, target); await editor(target).locator('[data-testid="save-version"]:enabled').waitFor(); assert.equal(await currentVersion(), at); }
  async function download(button: string, label: string) {
    const pending = owner!.waitForEvent('download', { timeout: 45_000 }); await panel().getByRole('button', { name: button, exact: true }).click();
    const item = await pending, path = join(directory, `${++serial}-${label}.zip`); await item.saveAs(path); assert.equal(await item.failure(), null); return readFile(path);
  }
  async function importScene(scene: PosterDraftSceneV4, label: string, target = owner!) {
    const path = join(directory, `${++serial}-${label}.poster`); await writeFile(path, await exportNativePoster(scene, { [PHOTO]: photo }));
    await editor(target).getByTestId('native-upload').setInputFiles(path);
    await editor(target).getByTestId(`page-${scene.pageOrder.at(-1)!}`).filter({ hasText: scene.pages[scene.pageOrder.at(-1)!].name }).waitFor({ timeout: 90_000 });
    await editor(target).locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor({ timeout: 90_000 });
  }
  async function native(label: string) {
    await editor().getByLabel('导出格式', { exact: true }).selectOption('poster');
    const pending = owner!.waitForEvent('download', { timeout: 45_000 }); await editor().getByTestId('export').click();
    const item = await pending, path = join(directory, `${++serial}-${label}.poster`); await item.saveAs(path); assert.equal(await item.failure(), null);
    return importNativePoster(await readFile(path));
  }
  function seed(title: string, twoPages = false): PosterDraftSceneV4 {
    const scene = applyOperations(initialPosterScene(4), [{ type: 'resizePages', pageIds: [PAGE], width: 640, height: 480, fit: 'none' }]) as PosterDraftSceneV4;
    scene.pages[PAGE].name = title; scene.pages[PAGE].background = '#fffaf1';
    scene.elements[SHAPE] = { ...elementBase('unchanged shape', 180, 120, 20, 20), type: 'shape', kind: 'rect', blendMode: 'normal', fill: '#294fa4', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
    scene.assets[PHOTO] = { mediaType: 'image/jpeg', byteLength: photo.length, width: 1088, height: 1456 };
    scene.elements[PHOTO] = { ...elementBase('Original licensed fixture photograph', 180, 240, 20, 200), type: 'image', blendMode: 'normal', assetId: PHOTO, fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 } };
    scene.pages[PAGE].childIds = [SHAPE, PHOTO];
    if (twoPages) { scene.pages['base-end'] = { ...clonePoster(scene.pages[PAGE]), name: 'Unchanged final anchor', childIds: [] }; scene.pageOrder.push('base-end'); }
    return scene;
  }
  async function waitForHostFonts(target: Page) {
    // The final Agent message can request another Unicode font subset. Finish it
    // before fixture navigation so Firefox does not report a canceled download.
    await target.waitForFunction(() => document.fonts.status === 'loaded', undefined, { timeout: 30_000 });
  }
  async function create(title: string, twoPages = false) {
    await waitForHostFonts(owner!);
    await owner!.goto(`${registration.urls.portal}/portal/`); await owner!.getByRole('button', { name: '新建文档', exact: true }).click();
    await owner!.getByLabel('名称', { exact: true }).fill(`M6 boundary · ${title}`); await owner!.getByLabel('文档类型', { exact: true }).selectOption(registration.documentType); await owner!.getByRole('button', { name: '创建', exact: true }).click();
    await owner!.waitForURL(/#\/d\//); documentId = decodeURIComponent(new URL(owner!.url()).hash.match(/^#\/d\/([^/]+)/)![1]); await ready(0);
    const scene = seed(title, twoPages); await importScene(scene, title); await save(1); assert.deepEqual(json(toDraftScene(await snapshot(1))), json(scene));
    await waitForHostFonts(rival!); await rival!.goto(url()); await ready(1, rival); return scene;
  }
  async function createThreePages(title: string) {
    await create(title);
    for (const suffix of ['middle', 'last']) {
      await editor().getByRole('button', { name: '＋ 添加页面', exact: true }).click();
      await editor().getByLabel('页面名称', { exact: true }).fill(`${title} · ${suffix}`); await editor().getByLabel('页面名称', { exact: true }).blur();
    }
    await save(2); const formal = await snapshot(2); assert.equal(formal.pageOrder.length, 3);
    await rival!.reload(); await ready(2, rival); return { formal, base: toDraftScene(formal) as PosterDraftSceneV4 };
  }
  async function conflictAndPrepare() {
    await editor().getByTestId('save-version').click(); await editor().getByRole('alert').filter({ hasText: /冲突|版本/ }).first().waitFor({ timeout: 30_000 });
    await panel().getByRole('button', { name: '保留草稿并准备合并', exact: true }).click(); await owner!.getByRole('button', { name: '打开最新版本', exact: true }).waitFor({ timeout: 90_000 });
    assert(await editor().getByTestId('save-version').isDisabled()); const all = await records(), intents = all.filter((row): row is RecoveryIntentRecord => row.kind === 'intent' && row.state === 'prepared'); assert.equal(intents.length, 1);
    const intent = intents[0], source = all.find((row): row is RecoverySourceRecord => row.kind === 'source' && row.ref.recordId === intent.sourceRef.recordId); assert(source);
    const bytes = await download('下载源恢复包', 'retained-source'); assert.deepEqual(bytes, Buffer.from(source.payload)); assert.equal(`sha256:${hash(bytes)}`, source.ref.digest);
    return { intent, source, bytes };
  }
  async function open(at: number) {
    await owner!.getByRole('button', { name: '打开最新版本', exact: true }).click(); await ready(at);
    await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).waitFor({ timeout: 90_000 });
  }
  async function preserved(source: RecoverySourceRecord, bytes: Buffer) {
    const current = await record(source.ref.recordId); assert.equal(current.kind, 'source'); assert.deepEqual(current.ref, source.ref);
    if (current.kind === 'source') assert.deepEqual(Buffer.from(current.payload), bytes);
  }
  async function gated() {
    assert(await editor().getByTestId('save-version').isDisabled()); assert.match(await editor().getByTestId('agent-context').innerText(), /Agent 已暂停/);
    const before = agentRequests; await owner!.getByRole('button', { name: '让 Agent 跑一轮', exact: true }).click(); await owner!.getByText(/运行前保存检查未完成，Agent 没有启动/).first().waitFor({ timeout: 35_000 });
    assert.equal(agentRequests, before);
  }
  async function fault() { return owner!.evaluate(key => JSON.parse(sessionStorage.getItem(key) ?? 'null') as BoundaryFault | null, FAULT_KEY); }
  async function arm(value: Omit<BoundaryFault, 'armed' | 'count'>) { await owner!.evaluate(({ key, value }) => sessionStorage.setItem(key, JSON.stringify({ ...value, armed: true, count: 0 })), { key: FAULT_KEY, value }); }

  await runWithLifecycle({ lifecycle, business: async () => {
    await report('running');
    for (let index = 0; index < 2; index++) {
      const profile = await browser.newContext(contextOptions(browser, { storageState })); profiles.push(profile);
      const role = index ? 'boundary-rival' : 'boundary-owner'; lifecycle.own(`${role}-context`, () => profile.close());
      observeOwnedContext(profile, observe);
      await profile.tracing.start({ screenshots: true, snapshots: true, sources: true });
      lifecycle.own(`${role}-trace`, () => profile.tracing.stop({ path: join(privateDirectory, index ? 'rival-trace.zip' : 'owner-trace.zip') }));
    }
    owner = await profiles[0].newPage(); rival = await profiles[1].newPage();
    await owner.addInitScript(key => {
      if (window !== window.top) return;
      const state = () => JSON.parse(sessionStorage.getItem(key) ?? 'null') as BoundaryFault | null;
      const hit = (fault: BoundaryFault) => sessionStorage.setItem(key, JSON.stringify({ ...fault, armed: false, count: fault.count + 1 }));
      const fetchOriginal = window.fetch;
      window.fetch = async function(input, init) {
        const current = state(), endpoint = input instanceof Request ? input.url : new URL(String(input), location.href).href, method = init?.method ?? (input instanceof Request ? input.method : 'GET');
        if (current?.armed && current.kind === 'blob-read' && current.hash && method.toUpperCase() === 'GET' && new URL(endpoint).pathname.includes(current.hash) && new URLSearchParams(location.search).has('recoveryIntent')) {
          hit(current); throw new TypeError('M6 boundary fixture: one adopted photo read failed');
        }
        return Reflect.apply(fetchOriginal, this, [input, init]);
      };
      const putOriginal = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(value: unknown, itemKey?: IDBValidKey) {
        const current = state(), row = value as { record?: { kind?: string; state?: string; ref?: { recordId?: string } } };
        if (current?.armed && current.kind === 'merge-write' && this.transaction.db.name === 'unidocs-view-recoveries-v1' && this.name === 'records' && row?.record?.kind === 'merge' && row.record.state === 'review' && row.record.ref?.recordId === current.recordId) {
          hit(current); this.transaction.abort(); throw new DOMException('M6 boundary fixture: one merge-review transaction aborted', 'AbortError');
        }
        return itemKey === undefined ? Reflect.apply(putOriginal, this, [value]) : Reflect.apply(putOriginal, this, [value, itemKey]);
      };
    }, FAULT_KEY);

    await verify(M6_MERGE_BOUNDARY_CHECK_NAMES[0], async () => {
      await create('stale-intent'); await name(SHAPE, 'local retained name'); await name(PHOTO, 'first remote photo name', rival); await save(2, rival);
      const retained = await conflictAndPrepare(); await open(2); const oldUrl = owner!.url();
      await name(PHOTO, 'second remote photo name', rival); await save(3, rival);
      await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).click(); await panel().getByRole('alert').filter({ hasText: /正式版本已变化/ }).waitFor({ timeout: 90_000 });
      await gated(); assert.equal(await currentVersion(), 3); await preserved(retained.source, retained.bytes);
      const review = decodeMergeEnvelope(await download('下载合并审查包', 'stale-review')); assert.equal(review.envelope.confirmation, null); assert.equal(review.envelope.remote.versionIdx, 2);
      for (let attempt = 0; attempt < 2; attempt++) {
        // goto of the same URL with a fragment can stay in the current document; adoption requires a fresh Host page.
        assert.equal(owner!.url(), oldUrl); await owner!.reload(); await owner!.getByRole('button', { name: '返回正式最新版本（保留恢复包）', exact: true }).waitFor({ timeout: 90_000 });
        const stale = await record(retained.intent.ref.recordId); assert(stale.kind === 'intent' && stale.state === 'stale'); assert.equal(stale.target.versionIdx, 2);
        assert.equal(await editor().getByRole('button', { name: '确认并保存合并版本', exact: true }).count(), 0); await preserved(retained.source, retained.bytes); assert.equal(await currentVersion(), 3);
      }
      await owner!.screenshot({ path: join(directory, 'stale-intent-keeps-source.png'), fullPage: true });
      return { documentId, sourceId: retained.source.ref.recordId, sourceDigest: retained.source.ref.digest, reviewedRemote: 2, actualLatest: 3, rejectedOldIntentLoads: 2, noExtraCommit: true };
    });
    await verify(M6_MERGE_BOUNDARY_CHECK_NAMES[1], async () => {
      await create('read-blob-failure'); await name(SHAPE, 'local before failed blob read'); await name(PHOTO, 'remote before failed blob read', rival); await save(2, rival);
      const formal = await snapshot(2), blob = formal.assets[PHOTO].blob; assert(isSBlob(blob)); const retained = await conflictAndPrepare();
      await arm({ kind: 'blob-read', hash: blob.hash }); await owner!.getByRole('button', { name: '打开最新版本', exact: true }).click();
      await owner!.getByRole('button', { name: '重新加载视图', exact: true }).waitFor({ timeout: 90_000 }); await editor().getByText(/海报加载失败/).waitFor({ timeout: 90_000 });
      const observed = await fault(); assert.equal(observed?.count, 1); assert.equal(observed?.armed, false);
      const intent = await record(retained.intent.ref.recordId); assert(intent.kind === 'intent' && intent.state === 'adopted');
      const merge = await record(intent.mergeId); assert(merge.kind === 'merge' && merge.adopted && merge.state === 'reserved');
      assert.equal(await editor().getByRole('button', { name: '确认并保存合并版本', exact: true }).count(), 0); assert.equal(await editor().getByTestId('save-version').count(), 0);
      await preserved(retained.source, retained.bytes); assert.equal(await currentVersion(), 2);
      await owner!.screenshot({ path: join(directory, 'adopted-blob-read-failure.png'), fullPage: true });
      await owner!.getByRole('button', { name: '重新加载视图', exact: true }).click(); await ready(2); await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).waitFor({ timeout: 90_000 });
      assert.deepEqual(await download('下载源恢复包', 'source-after-blob-retry'), retained.bytes); await preserved(retained.source, retained.bytes); await gated();
      return { documentId, sourceId: retained.source.ref.recordId, sourceDigest: retained.source.ref.digest, adoptedBeforeFailure: true, blobReadFailures: observed!.count, realPhotoSha256: hash(photo), retryRestoredReview: true, formalVersion: 2 };
    });
    await verify(M6_MERGE_BOUNDARY_CHECK_NAMES[2], async () => {
      await create('merge-write-abort'); await name(SHAPE, 'local chosen after retry'); await name(SHAPE, 'remote rejected after retry', rival); await save(2, rival);
      const retained = await conflictAndPrepare(); await open(2);
      const before = (await records()).find(row => row.kind === 'merge' && row.state === 'review'); assert(before?.kind === 'merge' && before.state === 'review');
      await arm({ kind: 'merge-write', recordId: before.ref.recordId });
      await panel().getByRole('group', { name: new RegExp(`${SHAPE}.*name`) }).getByRole('button', { name: '我的修改', exact: true }).click();
      await panel().getByRole('alert').filter({ hasText: /恢复事务未完成|恢复事务已取消|transaction aborted/ }).waitFor({ timeout: 90_000 });
      const observed = await fault(); assert.equal(observed?.count, 1); assert.equal(observed?.armed, false); await gated();
      const after = await record(before.ref.recordId); assert(after.kind === 'merge' && after.state === 'review'); assert.deepEqual(after.ref, before.ref); assert.deepEqual(Buffer.from(after.payload), Buffer.from(before.payload));
      await preserved(retained.source, retained.bytes); assert.deepEqual(await download('下载源恢复包', 'source-after-review-abort'), retained.bytes);
      const attempted = decodeMergeEnvelope(await download('下载合并审查包', 'attempted-review-after-abort')); assert.equal(Object.keys(attempted.envelope.choices).length, 1); assert.equal(attempted.envelope.confirmation, null);
      assert.equal(await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).count(), 0); assert.equal(await currentVersion(), 2);
      await owner!.screenshot({ path: join(directory, 'review-write-aborted-source-kept.png'), fullPage: true });
      return { documentId, sourceId: retained.source.ref.recordId, sourceDigest: retained.source.ref.digest, durableMergeRevision: after.ref.revision, attemptedChoiceKeptInBackup: true, abortedTransactions: observed!.count, noExtraCommit: true };
    });
    await verify(M6_MERGE_BOUNDARY_CHECK_NAMES[3], async () => {
      const base = await create('capacity-21-pages', true), local = clonePoster(base), remote = clonePoster(base);
      const add = (scene: PosterDraftSceneV4, prefix: string, count: number, offset: number) => {
        const ids = Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
        for (const id of ids) scene.pages[id] = { ...clonePoster(scene.pages[PAGE]), name: id, childIds: [] };
        scene.pageOrder.splice(offset, 0, ...ids);
      };
      add(local, 'local-page', 10, 1); add(remote, 'remote-page', 9, 2);
      await importScene(local, 'valid-local-12-pages'); await importScene(remote, 'valid-remote-11-pages', rival); await save(2, rival);
      const retained = await conflictAndPrepare(); await open(2);
      await panel().getByText('合并候选数量超限：21 / 20', { exact: true }).first().waitFor({ timeout: 90_000 });
      assert.equal(await panel().getByText('双方修改可自动组合。请确认后保存为新的正式版本。', { exact: true }).count(), 0);
      assert(await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).isDisabled()); await gated();
      const review = decodeMergeEnvelope(await download('下载合并审查包', 'capacity-review'));
      assert.equal(review.envelope.candidate, null); assert.equal(review.envelope.confirmation, null);
      assert.equal(review.envelope.scenes.base.pageOrder.length, 2); assert.equal(review.envelope.scenes.local.pageOrder.length, 12); assert.equal(review.envelope.scenes.remote.pageOrder.length, 11);
      assert.equal(new Set([...review.envelope.scenes.local.pageOrder, ...review.envelope.scenes.remote.pageOrder]).size, 21);
      await preserved(retained.source, retained.bytes); const source = decodeRecovery(retained.bytes); assert.equal(source.content.scene.pageOrder.length, 12); assert.deepEqual(Buffer.from(source.bytes[PHOTO]), photo);
      assert.equal(await currentVersion(), 2); await owner!.screenshot({ path: join(directory, 'capacity-21-pages-blocked.png'), fullPage: true });
      return { documentId, sourceId: retained.source.ref.recordId, sourceDigest: retained.source.ref.digest, basePages: 2, localPages: 12, remotePages: 11, rejectedCombinedPages: 21, candidateAbsent: true, bothBranchesRetained: true, noExtraCommit: true };
    });
    await verify(M6_MERGE_BOUNDARY_CHECK_NAMES[4], async () => {
      await create('delete-modify-photo'); const original = await snapshot(1); assert(isSBlob(original.assets[PHOTO].blob));
      await name(SHAPE, 'independent local shape edit'); await select(PHOTO); await editor().getByRole('button', { name: '删除元素', exact: true }).click();
      await name(PHOTO, 'remote photo explicitly retained', rival); await save(2, rival);
      const retained = await conflictAndPrepare(); const source = decodeRecovery(retained.bytes); assert.equal(source.content.scene.elements[PHOTO], undefined); assert.deepEqual(Buffer.from(source.bytes[PHOTO]), photo);
      await open(2); const before = decodeMergeEnvelope(await download('下载合并审查包', 'delete-modify-unresolved'));
      assert(before.envelope.conflicts.some(row => row.kind === 'delete-modify' && row.target.includes(PHOTO))); assert.equal(before.envelope.candidate, null);
      const group = panel().getByRole('group', { name: new RegExp(`structure\\.${PHOTO}`) }); assert.equal(await group.count(), 1);
      await group.getByRole('button', { name: '最新版本', exact: true }).click(); await group.locator('button[aria-pressed="true"]:enabled').waitFor({ timeout: 90_000 });
      const review = decodeMergeEnvelope(await download('下载合并审查包', 'delete-modify-reviewed')); assert(review.envelope.candidate);
      assert.equal(review.envelope.candidate.scene.elements[PHOTO].name, 'remote photo explicitly retained'); assert.equal(review.envelope.candidate.scene.elements[SHAPE].name, 'independent local shape edit');
      const image = review.envelope.candidate.scene.elements[PHOTO]; assert(image.type === 'image'); assert.equal(image.assetId, PHOTO); assert(review.envelope.candidate.scene.pages[PAGE].childIds.includes(PHOTO));
      await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).click(); await ready(3); await editor().locator('[data-testid="save-version"]:enabled').waitFor({ timeout: 90_000 });
      const merged = await snapshot(3); assert(isSBlob(merged.assets[PHOTO].blob)); assert.equal(merged.assets[PHOTO].blob.hash, original.assets[PHOTO].blob.hash);
      assert.equal(merged.elements[PHOTO].name, 'remote photo explicitly retained'); assert.equal(merged.elements[SHAPE].name, 'independent local shape edit'); await preserved(retained.source, retained.bytes);
      await owner!.reload(); await ready(3); assert.equal(await currentVersion(), 3); await owner!.screenshot({ path: join(directory, 'delete-modify-photo-committed.png'), fullPage: true });
      return { documentId, sourceId: retained.source.ref.recordId, sourceDigest: retained.source.ref.digest, conflictKind: 'delete-modify', choice: 'remote', preservedPhotoHash: merged.assets[PHOTO].blob.hash, originalPhotoSha256: hash(photo), independentLocalEditPreserved: true, formalVersion: 3 };
    });
    await verify(M6_MERGE_BOUNDARY_CHECK_NAMES[5], async () => {
      const { formal, base } = await createThreePages('page-order-conflict'), [first, middle, last] = base.pageOrder;
      assert(isSBlob(formal.assets[PHOTO].blob));
      const local = clonePoster(base), remote = clonePoster(base); local.pageOrder = [middle, first, last]; remote.pageOrder = [first, last, middle];
      // The branches are made with the user-facing page ordering controls, not imported ordering or internal state changes.
      await editor().getByTestId(`page-${middle}`).click(); await editor().getByRole('button', { name: '页面前移', exact: true }).click();
      await editor(rival).getByTestId(`page-${middle}`).click(); await editor(rival).getByRole('button', { name: '页面后移', exact: true }).click(); await save(3, rival);
      assert.deepEqual(json(toDraftScene(await snapshot(3))), json(remote));
      const retained = await conflictAndPrepare(), source = decodeRecovery(retained.bytes); assert.equal(retained.source.base.versionIdx, 2);
      assert.deepEqual(json(source.content.source.savedScene), json(base)); assert.deepEqual(json(source.content.scene), json(local)); assert.deepEqual(Buffer.from(source.bytes[PHOTO]), photo);
      await open(3); await gated();
      const unresolved = decodeMergeEnvelope(await download('下载合并审查包', 'page-order-unresolved'));
      assert.equal(unresolved.envelope.candidate, null); assert.equal(unresolved.envelope.confirmation, null); assert.deepEqual(unresolved.envelope.choices, {});
      assert.deepEqual(unresolved.envelope.conflicts.map(row => ({ kind: row.kind, target: row.target })), [{ kind: 'order', target: 'pageOrder' }]);
      const branches = { base, local, remote };
      for (const side of ['base', 'local', 'remote'] as const) { assert.deepEqual(json(unresolved.envelope.scenes[side]), json(branches[side])); assert.deepEqual(Buffer.from(unresolved.bytes[side][PHOTO]), photo); }
      assert(await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).isDisabled());
      await panel().evaluate(element => { element.scrollTop = 0; }); await owner!.screenshot({ path: join(directory, 'page-order-unresolved.png'), fullPage: true });
      const conflict = unresolved.envelope.conflicts[0], group = panel().getByRole('group', { name: /^pageOrder · order$/ }); assert.equal(await group.count(), 1);
      await group.getByRole('button', { name: '我的修改', exact: true }).click(); await group.locator('button[aria-pressed="true"]:enabled').waitFor({ timeout: 90_000 });
      const reviewBytes = await download('下载合并审查包', 'page-order-reviewed'), review = decodeMergeEnvelope(reviewBytes); assert(review.envelope.candidate);
      assert.deepEqual(review.envelope.choices, { [conflict.id]: 'local' }); assert.equal(review.envelope.confirmation, null); assert.deepEqual(json(review.envelope.candidate.scene), json(local));
      assert.deepEqual(Buffer.from(materializeMergeBytes(review.envelope, review.bytes)[PHOTO]), photo);
      const durable = (await records()).find(row => row.kind === 'merge' && row.state === 'review' && row.sourceRef.recordId === retained.source.ref.recordId); assert(durable?.kind === 'merge'); assert.deepEqual(Buffer.from(durable.payload), reviewBytes);
      await panel().evaluate(element => { element.scrollTop = 0; }); await owner!.screenshot({ path: join(directory, 'page-order-reviewed.png'), fullPage: true });
      await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).click(); await ready(4); await editor().locator('[data-testid="save-version"]:enabled').waitFor({ timeout: 90_000 });
      const merged = await snapshot(4); assert.deepEqual(json(toDraftScene(merged)), json(local)); assert(isSBlob(merged.assets[PHOTO].blob)); assert.equal(merged.assets[PHOTO].blob.hash, formal.assets[PHOTO].blob.hash);
      const committed = await record(durable.ref.recordId); assert(committed.kind === 'merge' && committed.state === 'committed'); const confirmed = decodeMergeEnvelope(new Uint8Array(committed.payload)); assert(confirmed.envelope.confirmation); assert.deepEqual(confirmed.envelope.choices, { [conflict.id]: 'local' }); assert.deepEqual(json(confirmed.envelope.candidate?.scene), json(local));
      await preserved(retained.source, retained.bytes); await owner!.reload(); await ready(4); const reopened = await native('page-order-reopened'); assert.deepEqual(json(reopened.scene), json(local)); assert.deepEqual(Buffer.from(reopened.assets[PHOTO]), photo); assert.equal(await currentVersion(), 4);
      await owner!.screenshot({ path: join(directory, 'page-order-committed-reopened.png'), fullPage: true });
      return { documentId, sourceId: retained.source.ref.recordId, sourceDigest: retained.source.ref.digest, branchInput: 'Actual page forward/backward controls in two isolated Host Views', baseOrder: base.pageOrder, localOrder: local.pageOrder, remoteOrder: remote.pageOrder, conflictKind: conflict.kind, choice: 'local', reviewedPayloadSha256: hash(reviewBytes), persistedChoiceRevision: durable.ref.revision, formalVersion: 4, exactSceneAndPhotoAfterReopen: true };
    });
    await verify(M6_MERGE_BOUNDARY_CHECK_NAMES[6], async () => {
      const { formal, base } = await createThreePages('cross-page-photo-conflict'), [first, middle, last] = base.pageOrder;
      assert(isSBlob(formal.assets[PHOTO].blob)); const local = clonePoster(base), remote = clonePoster(base);
      // Explicit native fixtures start from the same real v2 snapshot. Import is the public path for moving an existing identity across pages.
      for (const [scene, target] of [[local, middle], [remote, last]] as const) { scene.pages[first].childIds = scene.pages[first].childIds.filter(id => id !== PHOTO); scene.pages[target].childIds.push(PHOTO); }
      local.elements[PHOTO].name = 'local cross-page photo name'; remote.elements[PHOTO].opacity = 0.55;
      await importScene(local, 'explicit-native-local-photo-to-middle'); await importScene(remote, 'explicit-native-remote-photo-to-last', rival); await save(3, rival);
      assert.deepEqual(json(toDraftScene(await snapshot(3))), json(remote));
      const retained = await conflictAndPrepare(), source = decodeRecovery(retained.bytes); assert.equal(retained.source.base.versionIdx, 2);
      assert.deepEqual(json(source.content.source.savedScene), json(base)); assert.deepEqual(json(source.content.scene), json(local)); assert.deepEqual(Buffer.from(source.bytes[PHOTO]), photo);
      await open(3); await gated(); const unresolved = decodeMergeEnvelope(await download('下载合并审查包', 'cross-page-photo-unresolved'));
      assert.equal(unresolved.envelope.candidate, null); assert.equal(unresolved.envelope.confirmation, null); assert.deepEqual(unresolved.envelope.choices, {});
      assert.deepEqual(unresolved.envelope.conflicts.map(row => ({ kind: row.kind, target: row.target })), [{ kind: 'owner', target: `structure.${PHOTO}` }]);
      const branches = { base, local, remote };
      for (const side of ['base', 'local', 'remote'] as const) { assert.deepEqual(json(unresolved.envelope.scenes[side]), json(branches[side])); assert.deepEqual(Buffer.from(unresolved.bytes[side][PHOTO]), photo); }
      assert(await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).isDisabled());
      await panel().evaluate(element => { element.scrollTop = 0; }); await owner!.screenshot({ path: join(directory, 'cross-page-photo-unresolved.png'), fullPage: true });
      const conflict = unresolved.envelope.conflicts[0], group = panel().getByRole('group', { name: new RegExp(`^structure\\.${PHOTO} ·`) }); assert.equal(await group.count(), 1);
      await group.getByRole('button', { name: '我的修改', exact: true }).click(); await group.locator('button[aria-pressed="true"]:enabled').waitFor({ timeout: 90_000 });
      const reviewBytes = await download('下载合并审查包', 'cross-page-photo-reviewed'), review = decodeMergeEnvelope(reviewBytes); assert(review.envelope.candidate);
      const expected = clonePoster(local); expected.elements[PHOTO].opacity = remote.elements[PHOTO].opacity;
      assert.deepEqual(review.envelope.choices, { [conflict.id]: 'local' }); assert.equal(review.envelope.confirmation, null); assert.deepEqual(json(review.envelope.candidate.scene), json(expected));
      const image = review.envelope.candidate.scene.elements[PHOTO]; assert(image.type === 'image'); assert.equal(image.assetId, PHOTO); assert.deepEqual(expected.pages[middle].childIds, [PHOTO]); assert(!expected.pages[first].childIds.includes(PHOTO)); assert(!expected.pages[last].childIds.includes(PHOTO));
      assert.deepEqual(Buffer.from(materializeMergeBytes(review.envelope, review.bytes)[PHOTO]), photo);
      const durable = (await records()).find(row => row.kind === 'merge' && row.state === 'review' && row.sourceRef.recordId === retained.source.ref.recordId); assert(durable?.kind === 'merge'); assert.deepEqual(Buffer.from(durable.payload), reviewBytes);
      await panel().evaluate(element => { element.scrollTop = 0; }); await owner!.screenshot({ path: join(directory, 'cross-page-photo-reviewed.png'), fullPage: true });
      await panel().getByRole('button', { name: '确认并保存合并版本', exact: true }).click(); await ready(4); await editor().locator('[data-testid="save-version"]:enabled').waitFor({ timeout: 90_000 });
      const merged = await snapshot(4); assert.deepEqual(json(toDraftScene(merged)), json(expected)); assert(isSBlob(merged.assets[PHOTO].blob)); assert.equal(merged.assets[PHOTO].blob.hash, formal.assets[PHOTO].blob.hash);
      const committed = await record(durable.ref.recordId); assert(committed.kind === 'merge' && committed.state === 'committed'); const confirmed = decodeMergeEnvelope(new Uint8Array(committed.payload)); assert(confirmed.envelope.confirmation); assert.deepEqual(confirmed.envelope.choices, { [conflict.id]: 'local' }); assert.deepEqual(json(confirmed.envelope.candidate?.scene), json(expected));
      await preserved(retained.source, retained.bytes); await owner!.reload(); await ready(4); await editor().getByTestId(`page-${middle}`).click(); const reopened = await native('cross-page-photo-reopened'); assert.deepEqual(json(reopened.scene), json(expected)); assert.deepEqual(Buffer.from(reopened.assets[PHOTO]), photo); assert.equal(await currentVersion(), 4);
      await owner!.screenshot({ path: join(directory, 'cross-page-photo-committed-reopened.png'), fullPage: true });
      return { documentId, sourceId: retained.source.ref.recordId, sourceDigest: retained.source.ref.digest, branchInput: 'Explicit .poster imports generated from the same actual v2 snapshot; no internal state mutation', baseOwner: first, localOwner: middle, remoteOwner: last, selectedOwner: middle, conflictKind: conflict.kind, choice: 'local', localPhotoName: expected.elements[PHOTO].name, remotePhotoOpacity: expected.elements[PHOTO].opacity, reviewedPayloadSha256: hash(reviewBytes), persistedChoiceRevision: durable.ref.revision, preservedPhotoHash: merged.assets[PHOTO].blob.hash, originalPhotoSha256: hash(photo), formalVersion: 4, exactSceneAndPhotoAfterReopen: true };
    });
  }, failureArtifacts: async () => {
    if (owner && !owner.isClosed()) {
      await lifecycle.attempt(() => owner!.screenshot({ path: join(privateDirectory, 'failure.png'), fullPage: true }));
      const visible: string[] = [];
      for (const [index, frame] of owner.frames().entries()) await lifecycle.attempt(async () => { visible.push(`Frame ${index}\n${await frame.evaluate(() => (document.body?.innerText ?? '').slice(0, 20_000))}`); });
      await lifecycle.attempt(() => writeFile(join(privateDirectory, 'failure-visible-text.txt'), visible.join('\n\n')));
    }
  }, publish: async final => { await report(final.outcome === 'complete' ? 'passed' : 'failed', lifecycle.errors[0], final); } });
}
