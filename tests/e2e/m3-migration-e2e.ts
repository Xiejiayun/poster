import { contextOptions } from './browser-profiles.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { unzipSync, zipSync } from 'fflate';
import { decodeSValue, isSBlob } from '@unidocs/svalue-codec';
import {
  assertPosterSnapshot, clonePoster, exportNativePoster, importNativePoster, toDraftScene, worldTransform,
  type LocalAssetBytes, type PosterDraftScene, type PosterDraftSceneV3, type PosterSnapshot,
} from '@unidocs/doctype-poster';
import type { Page } from 'playwright';
import type { PosterRegistration } from '../../scripts/dev-local.ts';

const FIXTURES = resolve(import.meta.dirname, '../fixtures');
const IFRAME = 'iframe[title="当前版本 · 文档视图"]';
const hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
interface Source { identity: { documentId: string; documentType: string } | null; baseVersionIdx: number; savedScene: PosterDraftScene }
interface Draft { version: number; scene: PosterDraftScene; savedScene: PosterDraftScene; undo: PosterDraftScene[]; redo: PosterDraftScene[]; dirty: boolean; migrationSource?: Source[]; assets: AssetEntry[] }
interface Recovery { format: string; version: number; source: Source; scene: PosterDraftScene; undo: PosterDraftScene[]; redo: PosterDraftScene[]; migrationSource: Source[]; assets: AssetEntry[] }
interface AssetEntry { id: string; path: string; byteLength: number }
interface DraftRow { key: string; scope: string; baseVersionIdx: number; format: string; state: unknown; bytes: number[]; updatedAt: string }
interface PixelOracle { pageId: string; pageNumber: number; width: number; height: number; status: string; path: string; pixelSha256: string }
type PixelPage = Pick<PixelOracle, 'pageId' | 'pageNumber' | 'width' | 'height'>;
interface Manifest {
  files: { path: string; byteLength: number; sha256: string }[];
  fixtureSetSha256: string;
  provenance: { browser: { name: string; version: string } };
  fonts: { source: string; digest: string; byteLength: number }[];
  expected: { formal: { visual: PixelOracle[] }; large: { visual: PixelOracle[] } };
}
type Native = Awaited<ReturnType<typeof importNativePoster>>;
type Evidence = { name: string; [key: string]: unknown };

/** An independent migration oracle: the only allowed changes are the version
 * and a copy of the old document size on every existing page. */
function upgraded(scene: PosterDraftScene): PosterDraftSceneV3 {
  assert(scene.schemaVersion === 1 || scene.schemaVersion === 2);
  return { ...clonePoster(scene), schemaVersion: 3,
    pages: Object.fromEntries(Object.entries(scene.pages).map(([id, value]) => [id, { ...clonePoster(value), size: { ...scene.pageSize } }])) };
}
function packed<T extends { assets: AssetEntry[] }>(raw: Uint8Array, name: string): { metadata: T; assets: LocalAssetBytes } {
  const files = unzipSync(raw), metadata = JSON.parse(new TextDecoder().decode(files[name])) as T;
  const assets = Object.fromEntries(metadata.assets.map(entry => {
    assert(files[entry.path], `Missing retained bytes: ${entry.id}`);
    assert.equal(files[entry.path].length, entry.byteLength);
    return [entry.id, files[entry.path]];
  }));
  assert.equal(new Set(metadata.assets.map(entry => entry.id)).size, metadata.assets.length);
  return { metadata, assets };
}
function sameAssets(actual: LocalAssetBytes, expected: LocalAssetBytes) {
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
  for (const id of Object.keys(expected)) assert.deepEqual(Uint8Array.from(actual[id]), Uint8Array.from(expected[id]), `Exact retained resource: ${id}`);
}
function sceneAssets(scene: PosterDraftScene, bytes: LocalAssetBytes): LocalAssetBytes {
  return Object.fromEntries(Object.keys(scene.assets).map(id => [id, bytes[id]]));
}
function sameDraft(actual: Draft, expected: Omit<Draft, 'assets'>) {
  const { assets: _assets, ...state } = actual;
  assert.deepEqual(state, expected, 'Every ordered scene, saved base, history node and provenance entry must survive');
}

/** Replays only test-owned Host draft rows. The product still restores, migrates,
 * reads/writes blobs, commits, reopens and downloads via the real opaque View. */
export async function runM3MigrationE2e({ page, registration, output, check, observePage }: {
  page: Page; registration: PosterRegistration; output: string;
  check(name: string, work: () => Promise<void>): Promise<void>;
  observePage(page: Page): void;
}): Promise<void> {
  const v1Type = registration.compatibleV1DocumentTypes?.[0], v2Type = registration.compatibleV2DocumentTypes?.[0];
  assert(v1Type && v2Type, 'M3 acceptance requires separately registered immutable v1 and v2 types');
  const v3Type=registration.compatibleV3DocumentTypes?.[0];assert(v3Type,'M3 compatibility requires a separate immutable v3 registration');
  const types = { 1: v1Type, 2: v2Type, 3: v3Type };
  assert.equal(new Set(Object.values(types)).size, 3);
  const directory = join(output, 'm3-migration'); await mkdir(directory, { recursive: true });
  const manifests = {
    1: JSON.parse(await readFile(join(FIXTURES, 'v1/manifest.json'), 'utf8')) as Manifest,
    2: JSON.parse(await readFile(join(FIXTURES, 'v2/manifest.json'), 'utf8')) as Manifest,
  };
  const evidence: Evidence[] = [], editor = page.frameLocator(IFRAME);
  const browser = page.context().browser(); assert(browser);
  let documentId = '', documentType = '', version = 0, serial = 0;
  const documentUrl = () => `${registration.urls.portal}/portal/#/d/${documentId}`;
  const apiUrl = () => `${registration.urls.portal}/api/v1/tenants/${registration.tenantId}/documents/${documentId}`;
  const filename = (name: string) => join(directory, `${++serial}-${name}`);
  async function fixed(source: 1 | 2, name: string): Promise<Uint8Array> {
    const item = manifests[source].files.find(entry => entry.path === name); assert(item, `Unlisted v${source} fixture: ${name}`);
    const bytes = await readFile(join(FIXTURES, `v${source}`, name));
    assert.equal(bytes.length, item.byteLength); assert.equal(hash(bytes), item.sha256, `Fixed v${source} identity: ${name}`);
    return Uint8Array.from(bytes);
  }
  async function rawSnapshot(at = version, target = page) {
    return Uint8Array.from(await target.evaluate(async url => {
      const response = await fetch(url); if (!response.ok) throw new Error(`M3 snapshot HTTP ${response.status}`);
      return Array.from(new Uint8Array(await response.arrayBuffer()));
    }, `${apiUrl()}/versions/${at}/snapshot`));
  }
  async function snapshot(at = version, target = page): Promise<PosterSnapshot> {
    const result = decodeSValue(await rawSnapshot(at, target)); assertPosterSnapshot(result);
    for (const asset of Object.values(result.assets)) assert(isSBlob(asset.blob), 'Formal resources must remain SDK SBlob values');
    return result;
  }
  async function ready(target = page, at = version, selector = IFRAME) {
    const view = target.frameLocator(selector);
    await view.locator(`[data-testid="poster-editor"][data-version="${at}"]`).waitFor({ timeout: 90_000 });
    await view.locator('canvas').first().waitFor({ timeout: 90_000 });
    await view.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 });
    assert.equal(await target.locator(selector).getAttribute('sandbox'), 'allow-scripts');
    assert.equal(await view.getByTestId('poster-editor').evaluate(() => window.origin), 'null');
  }
  async function create(schema: 1 | 2 | 3, name: string) {
    await page.goto(`${registration.urls.portal}/portal/`);
    await page.getByRole('button', { name: '新建文档', exact: true }).click();
    await page.getByLabel('名称', { exact: true }).fill(`M3 migration · ${name}`);
    await page.getByLabel('文档类型', { exact: true }).selectOption(types[schema]);
    await page.getByRole('button', { name: '创建', exact: true }).click(); await page.waitForURL(/#\/d\//);
    documentId = decodeURIComponent(page.url().split('#/d/')[1]!.split('/')[0]!); documentType = types[schema]; version = 0;
    await ready(); const initial = await snapshot(); assert.equal(initial.schemaVersion, schema); return initial;
  }
  async function save(expected: PosterDraftScene) {
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'true');
    await editor.getByTestId('save-version').click(); version++; await ready();
    await editor.locator('[data-testid="save-version"]:not(:disabled)').waitFor({ timeout: 90_000 });
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
    const currentVersion = await page.evaluate(async url => {
      const response = await fetch(url); if (!response.ok) throw new Error(`M3 document HTTP ${response.status}`);
      return (await response.json() as { currentVersionIdx: number }).currentVersionIdx;
    }, apiUrl());
    assert.equal(currentVersion, version); assert.deepEqual(clonePoster(toDraftScene(await snapshot())), expected);
  }
  async function downloadNative(name: string, expected?: PosterDraftScene, bytes?: LocalAssetBytes, target = page, view = target.frameLocator(IFRAME)) {
    await view.getByLabel('导出格式', { exact: true }).selectOption('poster');
    const pending = target.waitForEvent('download', { timeout: 90_000 }); await view.getByTestId('export').click();
    const path = filename(`${name}.poster`); await (await pending).saveAs(path);
    const raw = Uint8Array.from(await readFile(path)), native = await importNativePoster(raw);
    if (expected) assert.deepEqual(native.scene, expected);
    if (bytes && expected) sameAssets(native.assets, sceneAssets(expected, bytes));
    return { ...native, path, raw };
  }
  async function rows(): Promise<DraftRow[]> {
    return page.evaluate(async ({ id, tenantId }) => {
      const db = await new Promise<IDBDatabase>((done, fail) => { const request = indexedDB.open('unidocs-view-drafts'); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
      try {
        const all = await new Promise<(Omit<DraftRow, 'bytes'> & { bytes: ArrayBuffer })[]>((done, fail) => {
          const request = db.transaction('drafts', 'readonly').objectStore('drafts').getAll(); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error);
        });
        return all.filter(row => { const scope = JSON.parse(row.scope); return scope[0] === tenantId && scope[2] === id; })
          .map(row => ({ ...row, bytes: Array.from(new Uint8Array(row.bytes)) }));
      } finally { db.close(); }
    }, { id: documentId, tenantId: registration.tenantId });
  }
  async function persisted(expected: PosterDraftScene, state?: Omit<Draft, 'assets'>) {
    const until = Date.now() + 90_000; let failure: unknown;
    while (Date.now() < until) {
      const alerts = await editor.getByRole('alert').allTextContents(); assert.deepEqual(alerts, [], 'Unexpected migration error');
      try {
        const row = (await rows()).find(value => value.baseVersionIdx === version);
        if (row?.bytes.length) {
          const result = packed<Draft>(Uint8Array.from(row.bytes), 'draft.json');
          assert.deepEqual(result.metadata.scene, expected);
          if (state) sameDraft(result.metadata, state);
          return { row, ...result };
        }
      } catch (error) { failure = error; }
      await pause(100);
    }
    throw new Error('Timed out waiting for the real Host draft writer', { cause: failure });
  }
  async function importRaw(raw: Uint8Array, expected: PosterDraftScene, name: string) {
    const path = filename(`${name}.poster`); await writeFile(path, raw);
    await editor.getByTestId('native-upload').setInputFiles(path); await persisted(expected); return path;
  }
  async function seed(raw: Uint8Array, schema: number, expectedBase = version) {
    let matching = (await rows()).find(row => row.baseVersionIdx === version);
    if (!matching) {
      // Establish a Host-issued identity on this newly created test document.
      await editor.getByRole('region', { name: '设计画布工作区', exact: true }).press('t');
      await editor.locator('[data-testid="poster-editor"][data-status="本地草稿已保存"]').waitFor({ timeout: 90_000 });
      matching = (await rows()).find(row => row.baseVersionIdx === version);
    }
    assert(matching, 'Replay requires the actual Host-issued draft identity');
    assert.equal(version, expectedBase);
    await page.goto(`${registration.urls.portal}/portal/`); await page.getByRole('button', { name: '新建文档', exact: true }).waitFor();
    await page.evaluate(async ({ original, raw, schema }) => {
      const db = await new Promise<IDBDatabase>((done, fail) => { const request = indexedDB.open('unidocs-view-drafts'); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
      try {
        const tx = db.transaction('drafts', 'readwrite'), store = tx.objectStore('drafts');
        const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
        const request = store.index('scope').getAll(original.scope);
        request.onsuccess = () => {
          for (const row of request.result) store.delete(row.key);
          store.put({ ...original, format: `unidocs.poster.draft/v${schema}`, state: { dirty: true }, bytes: Uint8Array.from(raw).buffer, updatedAt: new Date().toISOString() });
        };
        await done;
      } finally { db.close(); }
    }, { original: matching, raw: Array.from(raw), schema });
    assert.deepEqual(Uint8Array.from((await rows())[0].bytes), raw, 'Replay must not re-encode historical bytes');
    await page.goto(documentUrl()); await ready();
  }
  async function capacity() {
    const panel = editor.getByTestId('capacity-panel'); if (!await panel.evaluate(element => (element as HTMLDetailsElement).open)) await panel.locator('summary').click(); return panel;
  }
  async function panelDownload(label: string, name: string) {
    const panel = await capacity(), pending = page.waitForEvent('download', { timeout: 90_000 });
    await panel.getByRole('button', { name: label, exact: true }).click(); const path = filename(name); await (await pending).saveAs(path);
    return { path, raw: Uint8Array.from(await readFile(path)) };
  }
  async function fresh(expected: PosterDraftScene, assets: LocalAssetBytes, name: string, history?: PosterDraftScene) {
    const context = await browser!.newContext(contextOptions(browser!));
    try {
      // Copy authentication only: no IndexedDB, localStorage or existing draft.
      await context.addCookies(await page.context().cookies()); const reader = await context.newPage(); observePage(reader);
      await reader.goto(documentUrl()); await ready(reader);
      await downloadNative(`${name}-fresh`, expected, assets, reader);
      assert.deepEqual(clonePoster(toDraftScene(await snapshot(version, reader))), expected);
      if (history) {
        await reader.getByRole('button', { name: '版本历史', exact: true }).click(); await reader.getByLabel('查看版本', { exact: true }).selectOption('1');
        const historySelector = 'iframe[title="历史版本 v1 · 文档视图"]';
        const historical = reader.frameLocator(historySelector); await ready(reader, 1, historySelector);
        assert(await historical.getByTestId('save-version').isDisabled());
        await downloadNative(`${name}-history`, history, assets, reader, historical);
      }
      await reader.screenshot({ path: filename(`${name}-fresh.png`), fullPage: true });
    } finally { await context.close(); }
  }
  async function setupSource(schema: 1 | 2, name: string, base: number) {
    const initial = await create(schema, name);
    assert.deepEqual(initial, decodeSValue(await fixed(schema, `initial-v${schema}.svalue`)));
    if (base === 0) return;
    assert.equal(base, 2);
    const originalA = await fixed(schema, 'assets/october-still-life.jpg');
    for (const stage of ['history', 'formal']) {
      const frozen = decodeSValue(await fixed(schema, `${stage}-v${schema}.svalue`)); assertPosterSnapshot(frozen);
      const scene = clonePoster(toDraftScene(frozen));
      // These derived UI input files establish a matching authorized base. They
      // are deliberately not labeled as original old-writer native outputs.
      await importRaw(await exportNativePoster(scene, { 'fixture-photo-a': originalA }), scene, `${name}-derived-${stage}`);
      await save(scene); assert.deepEqual(await snapshot(), frozen, 'Formal content, fonts and CAS SBlob identities remain exact');
    }
  }
  async function replayAndMigrate(schema: 1 | 2, name: string, fixture: string, base: number) {
    const raw = await fixed(schema, fixture), frozen = packed<Draft>(raw, 'draft.json');
    const retained = { ...frozen.assets };
    if (schema === 1 && !retained['fixture-photo-a']) retained['fixture-photo-a'] = await fixed(1, 'assets/october-still-life.jpg');
    await setupSource(schema, name, base);
    const sourceIdentity = { documentId, documentType }, formalBase = clonePoster(toDraftScene(await snapshot()));
    assert.deepEqual(formalBase, frozen.metadata.savedScene);
    if (name.endsWith('complete')) {
      const historical = toDraftScene(decodeSValue(await fixed(schema, `history-v${schema}.svalue`)) as unknown as PosterSnapshot);
      await fresh(formalBase, retained, `${name}-old-formal`, historical);
    }
    await seed(raw, schema, base);
    await editor.locator('[data-testid="poster-editor"][data-status="本地草稿已恢复"]').waitFor({ timeout: 90_000 });
    await downloadNative(`${name}-restored`, frozen.metadata.scene, retained);
    assert.deepEqual((await panelDownload('下载原始草稿', `${name}-original.zip`)).raw, raw);
    const recoveryFile = await panelDownload('导出恢复包', `${name}.poster-recovery`), recovery = packed<Recovery>(recoveryFile.raw, 'recovery.json');
    assert.equal(recovery.metadata.version, 2);
    assert.deepEqual(recovery.metadata.source, { identity: sourceIdentity, baseVersionIdx: base, savedScene: frozen.metadata.savedScene });
    for (const key of ['scene', 'undo', 'redo'] as const) assert.deepEqual(recovery.metadata[key], frozen.metadata[key]);
    assert.deepEqual(recovery.metadata.migrationSource, frozen.metadata.migrationSource ?? []); sameAssets(recovery.assets, retained);
    if (name.endsWith('complete')) {
      await save(frozen.metadata.scene); assert.equal((await snapshot()).schemaVersion, schema);
      await fresh(frozen.metadata.scene, retained, `${name}-old-edited`);
    }
    const targetInitial = await create(3, `${name}-v3`), initialRaw = await rawSnapshot();
    await capacity(); await editor.getByTestId('recovery-upload').setInputFiles(recoveryFile.path);
    const expected = upgraded(frozen.metadata.scene), target = await persisted(expected);
    const expectedState = { version: 3, scene: expected, savedScene: clonePoster(toDraftScene(targetInitial)),
      undo: frozen.metadata.undo.map(upgraded), redo: frozen.metadata.redo.map(upgraded), dirty: true,
      migrationSource: [recovery.metadata.source, ...recovery.metadata.migrationSource] };
    assert.equal(target.row.format, 'unidocs.poster.draft/v3'); assert.equal(target.row.baseVersionIdx, 0);
    sameDraft(target.metadata, expectedState); sameAssets(target.assets, retained);
    assert.deepEqual(await rawSnapshot(), initialRaw, 'Local migration must not commit or replace the target formal base');
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'true');
    await page.reload(); await ready(); await downloadNative(`${name}-v3-reloaded`, expected, retained);
    const reopened = await persisted(expected, expectedState); sameAssets(reopened.assets, retained);
    const undo = editor.getByRole('button', { name: '撤销', exact: true }), redo = editor.getByRole('button', { name: '重做', exact: true });
    if (frozen.metadata.undo.length) {
      await undo.click(); await downloadNative(`${name}-v3-undo`, upgraded(frozen.metadata.undo.at(-1)!), retained);
      await redo.click(); await downloadNative(`${name}-v3-redo`, expected, retained);
    }
    if (frozen.metadata.redo.length) {
      await redo.click(); await downloadNative(`${name}-v3-original-redo`, upgraded(frozen.metadata.redo.at(-1)!), retained);
      await undo.click(); await downloadNative(`${name}-v3-original-undo`, expected, retained);
    }
    const beforeCommit = await persisted(expected, expectedState); sameAssets(beforeCommit.assets, retained);
    await save(expected); await fresh(expected, retained, `${name}-v3-committed`);
    const saved = await persisted(expected); sameAssets(saved.assets, retained);
    assert.deepEqual(saved.metadata.migrationSource, expectedState.migrationSource);
    assert.deepEqual(saved.metadata.savedScene, expected); assert.equal(saved.metadata.dirty, false);
    evidence.push({ name, sourceSchemaVersion: schema, targetSchemaVersion: 3, fixtureSha256: hash(raw),
      undo: frozen.metadata.undo.length, redo: frozen.metadata.redo.length, sourceVersions: expectedState.migrationSource.map(source => source.savedScene.schemaVersion),
      retainedAssets: Object.fromEntries(Object.entries(retained).map(([id, bytes]) => [id, hash(bytes)])), freshCookieOnlyReopen: true });
  }

  await check('M3 frozen producer fixtures, browser and font byte identities are unchanged', async () => {
    assert.equal(manifests[2].fixtureSetSha256, '01cfde9349a8ad9d4d1380f72c8bd9028c3bba6f982b4b6eceb971bcc292f72c');
    for (const file of manifests[2].files) await fixed(2, file.path);
    if (browser.browserType().name() === 'chromium') assert.equal(browser.version(), manifests[2].provenance.browser.version, 'Exact RGBA acceptance requires the pinned fixture Chromium');
    for (const font of manifests[2].fonts) {
      const bytes = await readFile(resolve(FIXTURES, '../..', font.source)); assert.equal(bytes.length, font.byteLength); assert.equal(hash(bytes), font.digest);
    }
    assert.equal(manifests[2].expected.formal.visual.length + manifests[2].expected.large.visual.length, 20);
    evidence.push({ name: 'fixed-input-identity', v1: manifests[1].fixtureSetSha256, v2: manifests[2].fixtureSetSha256, browser: browser.version() });
  });
  for (const item of [
    { schema: 1, name: 'v1-complete', file: 'draft-v1-complete.zip', base: 2 },
    { schema: 1, name: 'v1-saved-only', file: 'draft-v1-saved-only-missing.zip', base: 2 },
    { schema: 2, name: 'v2-complete', file: 'draft-v2-complete.zip', base: 2 },
    { schema: 2, name: 'v2-saved-only', file: 'draft-v2-saved-only.zip', base: 2 },
    { schema: 2, name: 'v2-provenance-only', file: 'draft-v2-provenance-only.zip', base: 0 },
    { schema: 2, name: 'v2-from-v1', file: 'draft-v2-from-v1.zip', base: 0 },
  ] as const) await check(`M3 actual Host ${item.name} replay migrates the full graph and retained bytes to v3 and reopens after commit`, () => replayAndMigrate(item.schema, item.name, item.file, item.base));

  for (const fixture of ['recovery-v2.zip', 'recovery-v2-from-v1.zip', 'recovery-v1-source.zip']) {
    await check(`M3 original fixed ${fixture} imports its current/history graph and original provenance into v3`, async () => {
      const raw = await fixed(2, fixture), frozen = packed<Recovery>(raw, 'recovery.json');
      const initial = await create(3, fixture), initialRaw = await rawSnapshot();
      const path = filename(`${fixture}.poster-recovery`); await writeFile(path, raw);
      await capacity(); await editor.getByTestId('recovery-upload').setInputFiles(path);
      const expected = upgraded(frozen.metadata.scene), expectedState = { version: 3, scene: expected, savedScene: clonePoster(toDraftScene(initial)),
        undo: frozen.metadata.undo.map(upgraded), redo: frozen.metadata.redo.map(upgraded), dirty: true,
        migrationSource: [frozen.metadata.source, ...frozen.metadata.migrationSource] };
      const state = await persisted(expected, expectedState); sameAssets(state.assets, frozen.assets);
      assert.equal(state.row.baseVersionIdx, 0); assert.deepEqual(await rawSnapshot(), initialRaw);
      await downloadNative(`${fixture}-migrated`, expected, frozen.assets); await save(expected);
      await fresh(expected, frozen.assets, `${fixture}-committed`);
      evidence.push({ name: 'fixed-recovery-direct-import', fixture, sha256: hash(raw), sourceVersion: frozen.metadata.scene.schemaVersion,
        provenanceVersions: expectedState.migrationSource.map(source => source.savedScene.schemaVersion), exactRetainedAssets: true });
    });
  }

  const pixelContext = await browser.newContext(), pixelPage = await pixelContext.newPage(); observePage(pixelPage);
  async function pixels(raw: Uint8Array, oracle: Pick<PixelOracle, 'width' | 'height'>): Promise<Buffer> {
    // Decode in a separate cookie-free about:blank context: Portal CSP does not
    // permit blob image URLs, and no Host policy is changed for comparison.
    const decoded = await pixelPage.evaluate(async ({ base64, width, height }) => {
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0)), bitmap = new Image();
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' })), canvas = document.createElement('canvas');
      try {
        bitmap.src = url; await bitmap.decode();
        if (bitmap.naturalWidth !== width || bitmap.naturalHeight !== height) throw new Error('M3 migration changed output dimensions');
        canvas.width = width; canvas.height = height;
        const drawing = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true }); if (!drawing) throw new Error('Cannot decode RGBA');
        drawing.drawImage(bitmap, 0, 0); const rgba = drawing.getImageData(0, 0, width, height).data;
        let binary = ''; for (let offset = 0; offset < rgba.length; offset += 32768) binary += String.fromCharCode(...rgba.subarray(offset, offset + 32768));
        return btoa(binary);
      } finally { canvas.width = 0; canvas.height = 0; URL.revokeObjectURL(url); }
    }, { base64: Buffer.from(raw).toString('base64'), width: oracle.width, height: oracle.height });
    const rgba = Buffer.from(decoded, 'base64'); assert.equal(rgba.length, oracle.width * oracle.height * 4); return rgba;
  }
  async function configurePixelExport() {
    await editor.getByLabel('导出格式', { exact: true }).selectOption('png'); await editor.getByLabel('导出倍率', { exact: true }).selectOption('1');
    await editor.getByRole('button', { name: '导出设置', exact: true }).click(); const dialog = editor.getByRole('dialog', { name: '导出设置', exact: true });
    await dialog.getByLabel('导出页面', { exact: true }).selectOption('current'); await dialog.getByLabel('导出透明背景', { exact: true }).uncheck();
    await dialog.getByRole('button', { name: '完成设置', exact: true }).click();
  }
  async function renderedPixels(oracle: PixelPage, name: string) {
    await editor.getByTestId(`page-${oracle.pageId}`).click();
    await editor.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 });
    await editor.locator('.preflight').getByText('字体覆盖完整', { exact: true }).waitFor({ timeout: 90_000 });
    const pending = page.waitForEvent('download', { timeout: 90_000 }); await editor.getByTestId('export').click();
    const path = filename(`${name}-page-${String(oracle.pageNumber).padStart(2, '0')}.png`); await (await pending).saveAs(path);
    return { path, rgba: await pixels(await readFile(path), oracle) };
  }
  async function comparePixels(oracles: PixelOracle[], name: string, runtimeBaseline?: Map<string, { rgba: Buffer; path: string }>) {
    await configurePixelExport();
    for (const oracle of oracles) {
      assert.equal(oracle.status, 'captured');
      const historical = browser!.browserType().name() === 'chromium';
      const baseline = historical ? await pixels(await fixed(2, oracle.path), oracle) : runtimeBaseline!.get(oracle.pageId)!.rgba;
      const rendered = await renderedPixels(oracle, name), current = rendered.rgba;
      if (historical) {
        assert.equal(hash(baseline), oracle.pixelSha256, `Frozen RGBA identity: ${oracle.path}`);
        assert.equal(hash(current), oracle.pixelSha256, `Migrated RGBA identity: ${oracle.path}`);
      }
      assert(baseline.equals(current), `Every RGBA channel must match: ${oracle.path}`);
      evidence.push({ name: historical ? 'v2-v3-pixel-identity' : 'v2-v3-same-renderer-pixel-identity', fixture: oracle.path, pageId: oracle.pageId, width: oracle.width, height: oracle.height, rgbaSha256: hash(current),
        ...(historical ? {} : { engine: browser!.browserType().name(), baselineRgbaSha256: hash(baseline), baselinePath: runtimeBaseline!.get(oracle.pageId)!.path, targetPath: rendered.path }) });
    }
  }
  let validV3Native = '', validV3Recovery = '', validV3Component = '', validV3Clipboard = '';
  try {
    for (const item of [
      { name: 'formal-a', file: 'formal-a-v2.poster', formal: 'formal-v2.svalue', visual: manifests[2].expected.formal.visual },
      { name: 'eighteen-pages', file: 'eighteen-pages-v2.poster', formal: 'eighteen-pages-v2.svalue', visual: manifests[2].expected.large.visual },
    ]) await check(`M3 fixed v2 ${item.name} native import keeps all editable content and exact page RGBA after v3 commit`, async () => {
      const raw = await fixed(2, item.file), source = await importNativePoster(raw), expected = upgraded(source.scene);
      const formal = decodeSValue(await fixed(2, item.formal)); assertPosterSnapshot(formal); assert.deepEqual(toDraftScene(formal), source.scene);
      const runtimeBaseline = new Map<string, { rgba: Buffer; path: string }>();
      if (browser.browserType().name() !== 'chromium') {
        await create(2, `${item.name}-same-renderer-baseline`); await importRaw(raw, source.scene, `${item.name}-v2-baseline`);
        await save(source.scene); await fresh(source.scene, source.assets, `${item.name}-v2-baseline`); await configurePixelExport();
        for (const oracle of item.visual) runtimeBaseline.set(oracle.pageId, await renderedPixels(oracle, `${item.name}-v2-baseline`));
        assert.equal(runtimeBaseline.size, item.visual.length);
      }
      await create(3, item.name); await importRaw(raw, expected, item.name); await downloadNative(`${item.name}-migrated`, expected, source.assets);
      await save(expected); await fresh(expected, source.assets, item.name); await comparePixels(item.visual, item.name, runtimeBaseline);
      assert.deepEqual((await snapshot()).assets, formal.assets, 'Migration preserves exact original resource metadata and SBlob identities');
    });
    for (const schema of [1, 2] as const) await check(`M3 original fixed v${schema} native file explicitly imports into v3 and survives a fresh Host reopen${schema === 1 ? ' with exact same-renderer v1 page RGBA' : ''}`, async () => {
      const raw = await fixed(schema, `native-v${schema}.poster`), source = await importNativePoster(raw), expected = upgraded(source.scene);
      const v1Pixels: { page: PixelPage; path: string; rgba: Buffer }[] = [];
      let v1Identity: { documentId: string; documentType: string; version: number } | undefined;
      if (schema === 1) {
        // M1 has no captured PNG baseline. Render the unmodified fixed native
        // bytes through an actual immutable v1 Host type using today's View;
        // compare this run's v3 output without claiming an M1-era pixel oracle.
        assert.equal(source.scene.schemaVersion, 1);
        await create(1, 'native-v1-current-renderer-baseline');
        await importRaw(raw, source.scene, 'fixed-native-v1-old-type'); await save(source.scene);
        await fresh(source.scene, source.assets, 'native-v1-old-type');
        v1Identity = { documentId, documentType, version }; await configurePixelExport();
        for (const [index, pageId] of source.scene.pageOrder.entries()) {
          const oracle = { pageId, pageNumber: index + 1, ...source.scene.pageSize };
          v1Pixels.push({ page: oracle, ...await renderedPixels(oracle, 'native-v1-current-renderer-baseline') });
        }
        assert.equal(v1Pixels.length, source.scene.pageOrder.length);
      }
      await create(3, `native-v${schema}`); await importRaw(raw, expected, `fixed-native-v${schema}`); await save(expected);
      validV3Native = (await downloadNative(`native-v${schema}-now-v3`, expected, source.assets)).path;
      validV3Recovery = (await panelDownload('导出恢复包', `native-v${schema}-now-v3.poster-recovery`)).path;
      await fresh(expected, source.assets, `native-v${schema}`);
      if (schema === 1) {
        await configurePixelExport(); assert(v1Identity); assert.equal(v1Identity.documentType, types[1]);
        for (const baseline of v1Pixels) {
          const current = await renderedPixels(baseline.page, 'native-v1-migrated-v3');
          assert(baseline.rgba.equals(current.rgba), `Every v1-to-v3 RGBA channel must match in the same renderer: ${baseline.page.pageId}`);
          evidence.push({ name: 'v1-v3-same-renderer-pixel-identity', fixture: 'v1/native-v1.poster', fixtureSha256: hash(raw),
            baselineCapture: 'Current renderer, real immutable v1 Host document; not a historical M1 PNG capture',
            browser: browser.version(), baselineDocument: v1Identity, targetDocument: { documentId, documentType, version },
            ...baseline.page, baselinePath: baseline.path, targetPath: current.path,
            baselineRgbaSha256: hash(baseline.rgba), targetRgbaSha256: hash(current.rgba) });
        }
      }
    });
  } finally { await pixelContext.close(); }

  async function pastePayload(payload: string) {
    // Seed the operating-system/browser clipboard via native text copy, then
    // send a real paste event to the opaque editor; no product state injection.
    await page.bringToFront();
    const close = editor.getByRole('button', { name: '关闭提示', exact: true }); if (await close.isVisible()) await close.click();
    await page.evaluate(() => { const input = document.createElement('textarea'); input.id = 'm3-fixture-clipboard'; input.style.cssText = 'position:fixed;top:0;left:0;width:20px;height:20px;z-index:2147483647'; document.body.appendChild(input); });
    const input = page.locator('#m3-fixture-clipboard'); await input.fill(payload); await input.press('Control+a'); await input.press('Control+c');
    await input.evaluate(element => element.remove()); await editor.getByRole('region', { name: '设计画布工作区', exact: true }).press('Control+v');
  }
  function compareTransfer(source: Native, actual: Native, component: boolean) {
    const sourceRoots = source.scene.pages[source.scene.pageOrder[0]].childIds, targetPage = actual.scene.pages[actual.scene.pageOrder[0]];
    assert.equal(actual.scene.schemaVersion, 3); assert.deepEqual(actual.scene.pageSize, { width: 1080, height: 1440 });
    assert(actual.scene.schemaVersion === 3); assert.deepEqual(targetPage, { name: '海报', background: '#fffaf1', childIds: targetPage.childIds, size: { width: 1080, height: 1440 } });
    let roots = targetPage.childIds;
    if (component) { assert.equal(roots.length, 1); const group = actual.scene.elements[roots[0]]; assert.equal(group.type, 'group'); assert(group.type === 'group'); roots = group.childIds; }
    assert.equal(roots.length, sourceRoots.length);
    // Components preserve their shape under the documented uniform fit (80%
    // of target width / 65% of height); clipboard paste only translates 24 px.
    const ratio = component ? Math.min(1, 1080 * .8 / source.scene.pageSize.width, 1440 * .65 / source.scene.pageSize.height) : 1;
    const delta = component ? { x: (1080 - source.scene.pageSize.width * ratio) / 2, y: (1440 - source.scene.pageSize.height * ratio) / 2 } : { x: 24, y: 24 };
    let visited = 0;
    function compare(beforeId: string, afterId: string, root: boolean) {
      visited++; assert.notEqual(afterId, beforeId);
      const before = clonePoster(source.scene.elements[beforeId]), after = clonePoster(actual.scene.elements[afterId]);
      assert.equal(after.type, before.type); assert.equal(after.name, before.name + (root ? ' 副本' : ''));
      const transform = worldTransform(source.scene, beforeId), actualTransform = worldTransform(actual.scene, afterId);
      for (let index = 0; index < transform.length; index++) transform[index] *= ratio;
      transform[4] += delta.x; transform[5] += delta.y;
      actualTransform.forEach((value, index) => assert(Math.abs(value - transform[index]) < 1e-8, 'Transferred affine geometry must preserve the documented uniform fit and placement'));
      if (before.type === 'group' && after.type === 'group') {
        assert.equal(before.childIds.length, after.childIds.length); before.childIds.forEach((id, index) => compare(id, after.childIds[index], false)); after.childIds = [...before.childIds];
      }
      if (before.type === 'image' && after.type === 'image' && before.assetId) {
        assert(after.assetId); assert.deepEqual(actual.scene.assets[after.assetId], source.scene.assets[before.assetId]);
        assert.deepEqual(actual.assets[after.assetId], source.assets[before.assetId]); after.assetId = before.assetId;
      }
      after.transform = before.transform; after.name = before.name; assert.deepEqual(after, before, 'All non-placement fields, paths, locks and crop stay exact');
    }
    sourceRoots.forEach((id, index) => compare(id, roots[index], true));
    assert.equal(Object.keys(actual.scene.elements).length, visited + (component ? 1 : 0));
    assert.deepEqual(actual.scene.fonts, source.scene.fonts);
  }
  await check('M3 fixed v2 system clipboard and editable component transfer retain independent trees, affine geometry and exact image bytes', async () => {
    const text = new TextDecoder().decode(await fixed(2, 'clipboard-v2.txt'));
    const clipboard = JSON.parse(text.slice(text.indexOf('\n') + 1)) as { scene: PosterDraftScene; assets: Record<string, string> };
    const source: Native = { scene: clipboard.scene, assets: Object.fromEntries(Object.entries(clipboard.assets).map(([id, data]) => [id, Uint8Array.from(Buffer.from(data, 'base64'))])) };
    await create(3, 'clipboard-v2'); await pastePayload(text);
    await editor.locator('[data-testid="poster-editor"][data-dirty="true"]').waitFor({ timeout: 90_000 });
    const pasted = await downloadNative('clipboard-v2-migrated'); compareTransfer(source, pasted, false); await persisted(pasted.scene);
    await editor.getByTestId('poster-editor').evaluate(element => { window.addEventListener('copy', event => { element.setAttribute('data-m3-copy', event.clipboardData?.getData('text/plain') ?? ''); }, { once: true }); });
    await editor.getByRole('region', { name: '设计画布工作区', exact: true }).press('Control+c');
    validV3Clipboard = await editor.getByTestId('poster-editor').getAttribute('data-m3-copy') ?? ''; assert(validV3Clipboard.startsWith('unidocs-poster-clipboard/v3\n'));
    await save(pasted.scene); await fresh(pasted.scene, pasted.assets, 'clipboard-v3');
    const componentRaw = await fixed(2, 'component-v2.poster'), component = await importNativePoster(componentRaw);
    await create(3, 'component-v2'); const path = filename('fixed-component-v2.poster'); await writeFile(path, componentRaw);
    await editor.getByTestId('component-upload').setInputFiles(path);
    await editor.getByRole('status').filter({ hasText: '组件已导入当前页面' }).waitFor();
    const inserted = await downloadNative('component-v2-migrated'); compareTransfer(component, inserted, true); await persisted(inserted.scene);
    const pending = page.waitForEvent('download', { timeout: 90_000 }); await editor.getByRole('button', { name: '导出所选组件', exact: true }).click();
    validV3Component = filename('selected-component-v3.poster'); await (await pending).saveAs(validV3Component);
    assert.equal((await importNativePoster(await readFile(validV3Component))).scene.schemaVersion, 3);
    await save(inserted.scene); await fresh(inserted.scene, inserted.assets, 'component-v3');
    evidence.push({ name: 'fixed-v2-transfers', nativeSystemClipboard: true, exactResourceBytes: true, targetSizeUnchanged: true, independentEditableTrees: true });
  });

  async function unchanged(before: { formal: Uint8Array; scene: PosterDraftScene; rows: DraftRow[] }, name: string) {
    assert.deepEqual(await rawSnapshot(), before.formal); assert.deepEqual(await rows(), before.rows, 'Rejected input must not alter stored draft bytes, history or metadata');
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
    await downloadNative(`${name}-unchanged`, before.scene);
    assert(await editor.getByRole('button', { name: '撤销', exact: true }).isDisabled());
  }
  for (const target of [1, 2] as const) await check(`M3 v3 native, recovery, clipboard and component downgrade into v${target} reject atomically`, async () => {
    const initial = await create(target, `reject-downgrade-v${target}`), before = { formal: await rawSnapshot(), scene: clonePoster(toDraftScene(initial)), rows: await rows() };
    await editor.getByTestId('native-upload').setInputFiles(validV3Native);
    await editor.getByRole('alert').filter({ hasText: /降级|不能导入旧版/ }).waitFor(); await unchanged(before, `native-downgrade-v${target}`);
    await page.reload(); await ready();
    const panel = await capacity();
    if (target === 1) {
      assert(await panel.getByRole('button', { name: '导入恢复包', exact: true }).isDisabled(), 'Frozen v1 does not expose recovery import');
      await panel.getByText('导入要求：请从目录新建 v2、v3 或 v4 海报', { exact: true }).waitFor();
    } else {
      await editor.getByTestId('recovery-upload').setInputFiles(validV3Recovery);
      await panel.getByRole('alert').filter({ hasText: '降级' }).waitFor();
    }
    await unchanged(before, `recovery-downgrade-v${target}`);
    await page.reload(); await ready();
    await editor.getByTestId('component-upload').setInputFiles(validV3Component);
    await editor.getByRole('status').filter({ hasText: '新版组件不能导入旧版文档' }).waitFor(); await unchanged(before, `component-downgrade-v${target}`);
    await page.reload(); await ready();
    await pastePayload(validV3Clipboard);
    await editor.getByRole('status').filter({ hasText: '新版组件不能导入旧版文档' }).waitFor(); await unchanged(before, `clipboard-downgrade-v${target}`);
    evidence.push({ name: `downgrade-v3-v${target}-atomic`, boundaries: ['native', 'recovery', 'component', 'clipboard'] });
  });
  await check('M3 future native, component, recovery and clipboard versions reject without changing the target or its history', async () => {
    const initial = await create(3, 'future-transfers'), before = { formal: await rawSnapshot(), scene: clonePoster(toDraftScene(initial)), rows: await rows() };
    const native = JSON.parse(await readFile(validV3Native, 'utf8')); native.version = 5; native.scene.schemaVersion = 5;
    const nativePath = filename('derived-future-v5.poster'); await writeFile(nativePath, JSON.stringify(native));
    await editor.getByTestId('native-upload').setInputFiles(nativePath);
    await editor.getByRole('alert').filter({ hasText: '未知海报文件版本' }).waitFor(); await unchanged(before, 'future-native');
    await page.reload(); await ready();
    await editor.getByTestId('component-upload').setInputFiles(nativePath);
    await editor.getByRole('status').filter({ hasText: '未知海报文件版本' }).waitFor(); await unchanged(before, 'future-component');
    await page.reload(); await ready();
    const panel = await capacity(), files = unzipSync(await readFile(validV3Recovery));
    const recovery = JSON.parse(new TextDecoder().decode(files['recovery.json'])); recovery.version = 999;
    files['recovery.json'] = new TextEncoder().encode(JSON.stringify(recovery)); const path = filename('derived-future-recovery.poster-recovery'); await writeFile(path, zipSync(files, { level: 6 }));
    await editor.getByTestId('recovery-upload').setInputFiles(path);
    await panel.getByRole('alert').filter({ hasText: '版本不支持' }).waitFor(); await unchanged(before, 'future-recovery');
    await page.reload(); await ready();
    await pastePayload(validV3Clipboard.replace('clipboard/v3\n', 'clipboard/v5\n'));
    await editor.getByRole('status').filter({ hasText: '剪贴板版本不支持' }).waitFor(); await unchanged(before, 'future-clipboard');
    await page.reload(); await ready(); await capacity();
    // A supported envelope must not hide an unknown scene version either.
    recovery.version = 2; recovery.scene.schemaVersion = 5;
    files['recovery.json'] = new TextEncoder().encode(JSON.stringify(recovery)); const inner = filename('derived-future-scene.poster-recovery'); await writeFile(inner, zipSync(files, { level: 6 }));
    await editor.getByTestId('recovery-upload').setInputFiles(inner);
    await panel.getByRole('alert').filter({ hasText: 'schemaVersion' }).waitFor(); await unchanged(before, 'future-recovery-scene');
    await page.reload(); await ready(); await capacity();
    await editor.getByTestId('recovery-upload').setInputFiles(validV3Recovery);
    await persisted((await importNativePoster(await readFile(validV3Native))).scene);
    evidence.push({ name: 'future-transfer-atomic', subsequentValidImport: true });
  });
  await check('M3 future draft restore preserves original bytes and the authoritative Host version', async () => {
    await create(3, 'future-draft'); const originalFormal = await rawSnapshot();
    const files = unzipSync(await fixed(2, 'draft-v2-complete.zip')), metadata = JSON.parse(new TextDecoder().decode(files['draft.json']));
    metadata.version = 5; files['draft.json'] = new TextEncoder().encode(JSON.stringify(metadata)); const raw = zipSync(files, { level: 6 });
    await seed(raw, 5); await editor.getByRole('alert').filter({ hasText: '草稿格式不兼容' }).waitFor();
    assert.deepEqual(await rawSnapshot(), originalFormal); assert.deepEqual(Uint8Array.from((await rows())[0].bytes), raw);
    assert.deepEqual((await panelDownload('下载原始草稿', 'future-draft-original.bin')).raw, raw);
    assert.equal(await (await capacity()).getByRole('button', { name: '导出恢复包', exact: true }).isEnabled(), false);
    evidence.push({ name: 'future-draft-atomic', originalSha256: hash(raw), authoritativeVersionUnchanged: true });
  });
  await writeFile(join(directory, 'evidence.json'), JSON.stringify({ fixtureSets: { v1: manifests[1].fixtureSetSha256, v2: manifests[2].fixtureSetSha256 },
    replay: 'Unmodified historical ZIPs in actual test-owned Host draft rows; all product restore, migration, commit, blob and download calls cross the real opaque View boundary.',
    pixelComparison: browser!.browserType().name() === 'chromium'
      ? 'Exact decoded RGBA8 sRGB identity with 20 fixed M2 pages, plus every fixed v1 native page rendered through real v1 and v3 Host types with the current renderer. The v1 comparison is not an M1-era PNG capture. No tolerance and no regenerated historical fixtures.'
      : 'Exact decoded RGBA8 sRGB identity between the current engine rendering the 20 original fixed M2 pages through real v2 and v3 Host types, plus every fixed v1 native page through real v1 and v3 Host types. This proves same-renderer migration equivalence, not historical Chromium pixel identity. No tolerance and no regenerated historical fixtures.', checks: evidence }, null, 2) + '\n');
}
