import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { decodeSValue } from '@unidocs/svalue-codec';
import { clonePoster, exportNativePoster, importNativePoster, toDraftScene, type LocalAssetBytes, type PosterDraftScene, type PosterSnapshot } from '@unidocs/doctype-poster';
import type { Page } from 'playwright';
import type { PosterRegistration } from '../../scripts/dev-local.ts';

const FIXTURES = resolve(import.meta.dirname, '../fixtures/v1');
const IFRAME = 'iframe[title="当前版本 · 文档视图"]';
const hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
interface FrozenDraft { version: 1; scene: PosterDraftScene; savedScene: PosterDraftScene; undo: PosterDraftScene[]; redo: PosterDraftScene[]; assets: { id: string; path: string }[] }
interface DraftRow { key: string; scope: string; baseVersionIdx: number; format: string; state: unknown; bytes: number[]; updatedAt: string }
interface Evidence { name: string; [key: string]: unknown }

/** Fixed M1 payload replay through the actual Host draft store. Only rows of
 * documents created by this test are seeded; the View still uses loadDraft,
 * readBlob, storeBlob, commitVersion and download over its real MessagePort. */
export async function runMigrationE2e({ page, registration, output, check }: {
  page: Page; registration: PosterRegistration; output: string; check(name: string, work: () => Promise<void>): Promise<void>;
}): Promise<void> {
  const legacyType = registration.compatibleV1DocumentTypes?.[0];
  const targetType = registration.compatibleV2DocumentTypes?.[0];
  assert(targetType, 'M2 migration requires a separately registered immutable v2 target');
  assert(legacyType, 'Migration acceptance requires an explicitly registered frozen v1 type');
  const directory = join(output, 'migration'); await mkdir(directory, { recursive: true });
  const editor = page.frameLocator(IFRAME), evidence: Evidence[] = [];
  const fixtureManifest = JSON.parse(await readFile(join(FIXTURES, 'manifest.json'), 'utf8'));
  async function fixed(name: string): Promise<Uint8Array> {
    const bytes = await readFile(join(FIXTURES, name));
    const item = fixtureManifest.files.find((entry: { path: string }) => entry.path === name); assert(item);
    assert.equal(hash(bytes), item.sha256, `Frozen fixture identity: ${name}`); return Uint8Array.from(bytes);
  }
  const originalA = await fixed('assets/october-still-life.jpg');
  const history = toDraftScene(decodeSValue(await fixed('history-v1.svalue')) as unknown as PosterSnapshot);
  const formal = toDraftScene(decodeSValue(await fixed('formal-v1.svalue')) as unknown as PosterSnapshot);
  const emptyV1 = toDraftScene(decodeSValue(await fixed('initial-v1.svalue')) as unknown as PosterSnapshot);
  const v2 = (scene: PosterDraftScene): PosterDraftScene => {assert.equal(scene.schemaVersion,1);if(scene.schemaVersion!==1)throw new Error('Expected frozen v1 scene');return {...clonePoster(scene),schemaVersion:2};};
  const emptyV2 = v2(emptyV1);
  let documentId = '', version = 0, serial = 0;
  const documentUrl = (id = documentId) => `${registration.urls.portal}/portal/#/d/${id}`;
  async function ready() {
    await editor.locator(`[data-testid="poster-editor"][data-version="${version}"]`).waitFor({ timeout: 90_000 });
    await editor.locator('canvas').first().waitFor({ timeout: 90_000 });
    await editor.locator('.canvas-loading').waitFor({ state: 'hidden', timeout: 90_000 });
    assert.equal(await page.locator(IFRAME).getAttribute('sandbox'), 'allow-scripts');
  }
  async function create(type: string, name: string) {
    await page.goto(`${registration.urls.portal}/portal/`);
    await page.getByRole('button', { name: '新建文档', exact: true }).click();
    await page.getByLabel('名称', { exact: true }).fill(`M2 migration · ${name}`);
    await page.getByLabel('文档类型', { exact: true }).selectOption(type);
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await page.waitForURL(/#\/d\//); documentId = decodeURIComponent(page.url().split('#/d/')[1]!.split('/')[0]!); version = 0;
    await ready(); return documentId;
  }
  async function snapshot(at = version) {
    const bytes = await page.evaluate(async url => { const response = await fetch(url); if (!response.ok) throw new Error(`Migration snapshot HTTP ${response.status}`); return Array.from(new Uint8Array(await response.arrayBuffer())); },
      `${registration.urls.portal}/api/v1/tenants/${registration.tenantId}/documents/${documentId}/versions/${at}/snapshot`);
    return decodeSValue(Uint8Array.from(bytes)) as unknown as PosterSnapshot;
  }
  async function persisted() { await editor.locator('[data-testid="poster-editor"][data-status="本地草稿已保存"]').waitFor({ timeout: 90_000 }); }
  async function save() {
    await editor.getByTestId('save-version').click(); version++; await ready();
    await editor.locator('[data-testid="save-version"]:not(:disabled)').waitFor({ timeout: 90_000 });
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
  }
  async function native(name: string, expected?: PosterDraftScene, assets?: LocalAssetBytes) {
    await editor.getByLabel('导出格式', { exact: true }).selectOption('poster');
    const pending = page.waitForEvent('download', { timeout: 90_000 }); await editor.getByTestId('export').click();
    const path = join(directory, `${++serial}-${name}.poster`); await (await pending).saveAs(path);
    const imported = await importNativePoster(await readFile(path));
    if (expected) assert.deepEqual(imported.scene, clonePoster(expected));
    if (assets && expected) for (const id of Object.keys(expected.assets)) assert.deepEqual(imported.assets[id], Uint8Array.from(assets[id]), `Exact photo bytes: ${id}`);
    return imported;
  }
  async function importSeed(scene: PosterDraftScene, name: string) {
    const path = join(directory, `${name}.poster`);
    await writeFile(path, await exportNativePoster(scene, { 'fixture-photo-a': originalA }));
    await editor.getByTestId('native-upload').setInputFiles(path); await persisted();
    await native(`${name}-accepted`, scene); await save(); assert.deepEqual(clonePoster(toDraftScene(await snapshot())), scene);
  }
  async function source(name: string) {
    await create(legacyType!, name); await importSeed(history, `${name}-history`); await importSeed(formal, `${name}-formal`);
    assert.equal(version, 2); return documentId;
  }
  async function historicalReader() {
    const browser = page.context().browser(); assert(browser);
    const context = await browser.newContext({ viewport: { width: 1800, height: 1200 }, locale: 'zh-CN', acceptDownloads: true });
    try {
      await context.addCookies(await page.context().cookies()); const reader = await context.newPage(), errors: string[] = [];
      reader.on('pageerror', error => errors.push(error.message)); await reader.goto(documentUrl());
      await reader.frameLocator(IFRAME).locator('[data-testid="poster-editor"][data-version="2"]').waitFor({ timeout: 90_000 });
      await reader.getByRole('button', { name: '版本历史', exact: true }).click(); await reader.getByLabel('查看版本', { exact: true }).selectOption('1');
      const historical = reader.frameLocator('iframe[title="历史版本 v1 · 文档视图"]');
      await historical.locator('[data-testid="poster-editor"][data-version="1"]').waitFor({ timeout: 90_000 });
      assert(await historical.getByTestId('save-version').isDisabled());
      await historical.getByLabel('导出格式', { exact: true }).selectOption('poster');
      const pending = reader.waitForEvent('download', { timeout: 90_000 }); await historical.getByTestId('export').click();
      const path = join(directory, 'historical-v1.poster'); await (await pending).saveAs(path);
      const reopened = await importNativePoster(await readFile(path)); assert.deepEqual(reopened.scene, history);
      assert.deepEqual(reopened.assets['fixture-photo-a'], originalA); assert.deepEqual(errors, []);
      await reader.screenshot({ path: join(directory, 'historical-v1.png'), fullPage: true });
      evidence.push({ name: 'fresh-history-v1', schemaVersion: 1, readOnly: true, exactOriginalPhoto: true });
    } finally { await context.close(); }
  }
  async function rows(id = documentId): Promise<DraftRow[]> {
    return page.evaluate(async ({ id, tenantId }) => {
      const db = await new Promise<IDBDatabase>((done, fail) => { const request = indexedDB.open('unidocs-view-drafts'); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
      try {
        const values = await new Promise<(Omit<DraftRow, 'bytes'> & { bytes: ArrayBuffer })[]>((done, fail) => { const request = db.transaction('drafts', 'readonly').objectStore('drafts').getAll(); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
        return values.filter(row => { const scope = JSON.parse(row.scope); return scope[0] === tenantId && scope[2] === id; }).map(row => ({ ...row, bytes: Array.from(new Uint8Array(row.bytes)) }));
      } finally { db.close(); }
    }, { id, tenantId: registration.tenantId });
  }
  async function seed(raw: Uint8Array) {
    const id = documentId, matching = (await rows()).find(row => row.baseVersionIdx === version); assert(matching, 'Use an actual Host-issued draft identity');
    // Unmount the writer before replaying original bytes. This is a fixed old
    // writer fixture, not a new output from a reimplemented v1 writer.
    await page.goto(`${registration.urls.portal}/portal/`); await page.getByRole('button', { name: '新建文档', exact: true }).waitFor();
    await page.evaluate(async ({ original, raw }) => {
      const db = await new Promise<IDBDatabase>((done, fail) => { const request = indexedDB.open('unidocs-view-drafts'); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
      try {
        const tx = db.transaction('drafts', 'readwrite'), store = tx.objectStore('drafts');
        const completed = new Promise<void>((done, fail) => { tx.oncomplete = () => done(); tx.onerror = () => fail(tx.error); tx.onabort = () => fail(tx.error); });
        const request = store.index('scope').getAll(original.scope);
        request.onsuccess = () => {
          for (const row of request.result) store.delete(row.key);
          store.put({ ...original, key: JSON.stringify([original.scope, 2]), baseVersionIdx: 2, format: 'unidocs.poster.draft/v1', state: { dirty: true }, bytes: Uint8Array.from(raw).buffer, updatedAt: new Date().toISOString() });
        };
        await completed;
      } finally { db.close(); }
    }, { original: matching, raw: Array.from(raw) });
    assert.deepEqual(Uint8Array.from((await rows(id))[0].bytes), raw, 'Replay keeps the original fixed ZIP bytes');
    await page.goto(documentUrl(id)); await ready();
  }
  async function capacity() { const panel = editor.getByTestId('capacity-panel'); if (!await panel.evaluate(element => (element as HTMLDetailsElement).open)) await panel.locator('summary').click(); return panel; }
  async function panelDownload(label: string, name: string) {
    const panel = await capacity(), pending = page.waitForEvent('download', { timeout: 90_000 });
    await panel.getByRole('button', { name: label, exact: true }).click();
    const path = join(directory, name); await (await pending).saveAs(path); return { path, bytes: Uint8Array.from(await readFile(path)) };
  }
  async function restored() { await editor.locator('[data-testid="poster-editor"][data-status="本地草稿已恢复"]').waitFor({ timeout: 90_000 }); }
  function assertPackageAssets(bytes: Uint8Array, metadataName: string, expected: LocalAssetBytes) {
    const files = unzipSync(bytes), metadata = JSON.parse(new TextDecoder().decode(files[metadataName]));
    assert.deepEqual(metadata.assets.map((entry: { id: string }) => entry.id).sort(), Object.keys(expected).sort());
    for (const entry of metadata.assets as { id: string; path: string }[]) assert.deepEqual(files[entry.path], Uint8Array.from(expected[entry.id]), `Retained image bytes in ${metadataName}: ${entry.id}`);
    return metadata;
  }
  async function replayAndMigrate(filename: string, name: string) {
    const original = await fixed(filename), files = unzipSync(original), frozen = JSON.parse(new TextDecoder().decode(files['draft.json'])) as FrozenDraft;
    const assets: LocalAssetBytes = { 'fixture-photo-a': originalA, ...Object.fromEntries(frozen.assets.map(asset => [asset.id, files[asset.path]])) };
    const sourceId = await source(name); if (name === 'complete') await historicalReader(); await seed(original); await restored();
    await native(`${name}-restored-v1`, frozen.scene, assets);
    const raw = await panelDownload('下载原始草稿', `${name}-original.zip`); assert.deepEqual(raw.bytes, original);
    const recovery = await panelDownload('导出恢复包', `${name}.poster-recovery`);
    const envelope = assertPackageAssets(recovery.bytes, 'recovery.json', assets);
    assert.deepEqual(envelope.source, { identity: { documentId: sourceId, documentType: legacyType }, baseVersionIdx: 2, savedScene: frozen.savedScene });
    assert.deepEqual(envelope.scene, frozen.scene); assert.deepEqual(envelope.undo, frozen.undo); assert.deepEqual(envelope.redo, frozen.redo);
    assert.equal(envelope.assets.length, Object.keys(assets).length, 'Recovery includes the formal-only photo as well as current/history photos');
    const undo = editor.getByRole('button', { name: '撤销', exact: true }), redo = editor.getByRole('button', { name: '重做', exact: true });
    await undo.click(); await native(`${name}-source-undo`, frozen.undo.at(-1), assets);
    await redo.click(); await native(`${name}-source-redo`, frozen.scene, assets); await save();
    assert.equal((await snapshot()).schemaVersion, 1, 'An edited old type still writes v1');
    await page.reload(); await ready(); await native(`${name}-source-reopen`, frozen.scene, assets);
    await create(targetType!, `${name}-target`); await capacity();
    await editor.getByTestId('recovery-upload').setInputFiles(recovery.path); await persisted();
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-version'), '0', 'Import preserves the target Host base');
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'true', 'Import is a local draft until a Host commit');
    await native(`${name}-migrated`, v2(frozen.scene), assets);
    const row = (await rows()).find(row => row.baseVersionIdx === 0); assert(row);
    const migrated = assertPackageAssets(Uint8Array.from(row.bytes), 'draft.json', assets);
    assert.equal(row.format, 'unidocs.poster.draft/v2'); assert.deepEqual(migrated.savedScene, emptyV2);
    assert.deepEqual(migrated.undo, frozen.undo.map(v2)); assert.deepEqual(migrated.redo, frozen.redo.map(v2));
    assert.deepEqual(migrated.migrationSource, [envelope.source]);
    await page.reload(); await ready(); await native(`${name}-draft-reload`, v2(frozen.scene), assets);
    await undo.click(); await native(`${name}-target-undo`, v2(frozen.undo.at(-1)!), assets);
    await redo.click(); await native(`${name}-target-redo`, v2(frozen.scene), assets);
    await redo.click(); await native(`${name}-target-original-redo`, v2(frozen.redo.at(-1)!), assets);
    await undo.click(); await save(); assert.deepEqual(clonePoster(toDraftScene(await snapshot())), v2(frozen.scene));
    await page.reload(); await ready(); await native(`${name}-saved-reopen`, v2(frozen.scene), assets);
    const savedDraft = (await rows()).find(row => row.baseVersionIdx === version); assert(savedDraft);
    assertPackageAssets(Uint8Array.from(savedDraft.bytes), 'draft.json', assets);
    await page.screenshot({ path: join(directory, `${name}-reopened.png`), fullPage: true });
    evidence.push({ name, fixtureSha256: hash(original), sourceSchemaVersion: 1, targetSchemaVersion: 2, undo: frozen.undo.length, redo: frozen.redo.length, retainedPhotoBytes: Object.values(assets).reduce((sum, value) => sum + value.length, 0), recoverySha256: hash(recovery.bytes) });
    return { original, frozen, assets, recovery };
  }

  await check('M2 real frozen v1 draft replay retains every history node and photo through explicit v2 migration, Undo/Redo, save and reopen', async () => { await replayAndMigrate('draft-v1-complete.zip', 'complete'); });
  await check('M2 legacy saved-only missing photo is repaired solely from the exact authorized formal base and retained in migration', async () => { await replayAndMigrate('draft-v1-saved-only-missing.zip', 'saved-only'); });
  await check('M2 a stale-base missing-asset draft fails without overwriting original bytes and offers a raw backup', async () => {
    const raw = await fixed('draft-v1-saved-only-missing.zip'); await source('stale-base');
    const changed = clonePoster(formal); changed.pages[changed.pageOrder[0]].name = '更新的正式版本'; await importSeed(changed, 'stale-base-newer');
    await importSeed(formal, 'stale-base-same-content');
    assert.equal(version, 4); assert.deepEqual(clonePoster(toDraftScene(await snapshot())), formal, 'Only the base version differs from the frozen draft; content and images match exactly');
    const authoritative = await snapshot(); await seed(raw);
    await editor.getByRole('alert').filter({ hasText: '当前授权基版不匹配' }).waitFor();
    assert.equal(await (await capacity()).getByRole('button', { name: '导出恢复包', exact: true }).isEnabled(), false);
    assert.deepEqual((await panelDownload('下载原始草稿', 'stale-original.zip')).bytes, raw);
    assert.deepEqual(Uint8Array.from((await rows())[0].bytes), raw); assert.deepEqual(await snapshot(), authoritative);
    evidence.push({ name: 'stale-base-rejected', originalSha256: hash(raw), formalVersion: version });
  });
  await check('M2 unknown recovery versions reject atomically and leave a clean target available for a valid import', async () => {
    await create(targetType!, 'future-package'); const before = await snapshot();
    const valid = await readFile(join(directory, 'complete.poster-recovery')), files = unzipSync(valid);
    const metadata = JSON.parse(new TextDecoder().decode(files['recovery.json'])); metadata.version = 999;
    files['recovery.json'] = new TextEncoder().encode(JSON.stringify(metadata)); const future = zipSync(files, { level: 6 });
    const path = join(directory, 'unknown.poster-recovery'); await writeFile(path, future); const panel = await capacity();
    await editor.getByTestId('recovery-upload').setInputFiles(path);
    await panel.getByRole('alert').filter({ hasText: '版本不支持' }).waitFor();
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false'); assert.deepEqual(await snapshot(), before);
    await native('unknown-rejected-current', emptyV2);
    await editor.getByTestId('recovery-upload').setInputFiles(join(directory, 'complete.poster-recovery')); await persisted();
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'true');
    evidence.push({ name: 'future-version-rejected', unchangedFormal: true, subsequentValidImport: true });
  });
  await writeFile(join(directory, 'evidence.json'), JSON.stringify({ fixtureSetSha256: fixtureManifest.fixtureSetSha256, replay: 'Unmodified M1 ZIP bytes in actual Host-scoped IndexedDB rows; all subsequent recovery and persistence use registered View/Host APIs.', checks: evidence }, null, 2) + '\n');
}
