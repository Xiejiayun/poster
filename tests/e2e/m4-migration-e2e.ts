import { contextOptions } from './browser-profiles.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { unzipSync, zipSync } from 'fflate';
import { decodeSValue, isSBlob } from '@unidocs/svalue-codec';
import {
  assertPosterScene, assertPosterSnapshot, clonePoster, exportNativePoster, importNativePoster, toDraftScene, worldTransform,
  type LocalAssetBytes, type PosterDraftScene, type PosterDraftSceneV4, type PosterElementV4, type PosterSnapshot,
} from '@unidocs/doctype-poster';
import type { Page } from 'playwright';
import type { PosterRegistration } from '../../scripts/dev-local.ts';
import type { DraftContent, MigrationSource, RecoveryContent } from '../../packages/view-poster/src/draft-codec.ts';

const FIXTURES = resolve(import.meta.dirname, '../fixtures/v3');
const IFRAME = 'iframe[title="当前版本 · 文档视图"]';
const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value !== null && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}` : JSON.stringify(value);
interface AssetEntry { id: string; path: string; byteLength: number }
type Draft = DraftContent & { assets: AssetEntry[] };
type Recovery = RecoveryContent & { format: string; version: number; assets: AssetEntry[] };
interface DraftRow { key: string; scope: string; baseVersionIdx: number; format: string; state: unknown; bytes: number[]; updatedAt: string }
interface Manifest { files: { path: string; byteLength: number; sha256: string }[]; fixtureSetSha256: string }
type Native = Awaited<ReturnType<typeof importNativePoster>>;

/** Schema oracle built from the frozen legacy fields, not the migration API.
 * It describes preserved editable data, never equal v3/v4 rendered pixels. */
function upgraded(source: PosterDraftScene): PosterDraftSceneV4 {
  assert(source.schemaVersion < 4); const scene = clonePoster(source);
  const elements: Record<string, PosterElementV4> = {};
  for (const [id, element] of Object.entries(scene.elements)) {
    if (element.type === 'text') {
      const { fontId, fontSize, fill, letterSpacing, italic, underline, strikethrough, align, verticalAlign, lineHeight, ...base } = element;
      const style = { fontId, fontSize, fill, letterSpacing, italic: !!italic, underline: !!underline, strikethrough: !!strikethrough };
      elements[id] = { ...base, blendMode: 'normal', defaultStyle: style,
        runs: element.text.length ? [{ start: 0, end: element.text.length, style: { ...style } }] : [],
        paragraph: { align, verticalAlign, lineHeight }, flow: { kind: 'box' } };
    } else if (element.type === 'path') {
      const { points, closed, ...base } = element;
      elements[id] = { ...base, blendMode: 'normal', geometry: { kind: 'polyline', points, closed },
        fillRule: 'nonzero', lineCap: 'round', lineJoin: 'round', miterLimit: 10 };
    } else elements[id] = { ...element, blendMode: 'normal' };
  }
  const result: PosterDraftSceneV4 = { ...scene, schemaVersion: 4, elements, fontSources: {},
    fonts: Object.fromEntries(Object.entries(scene.fonts).map(([id, font]) => [id, { ...font, kind: 'builtin' }])),
    pages: Object.fromEntries(scene.pageOrder.map(id => [id, { ...scene.pages[id], size: scene.schemaVersion === 3 ? { ...scene.pages[id].size } : { ...scene.pageSize } }])) };
  assertPosterScene(result); return result;
}
function packed<T extends { assets: AssetEntry[] }>(raw: Uint8Array, name: string) {
  const files = unzipSync(raw), metadata = JSON.parse(new TextDecoder().decode(files[name])) as T;
  const assets: LocalAssetBytes = Object.fromEntries(metadata.assets.map(entry => {
    assert(files[entry.path]); assert.equal(files[entry.path].length, entry.byteLength); return [entry.id, files[entry.path]];
  }));
  assert.equal(Object.keys(assets).length, metadata.assets.length); return { metadata, assets };
}
function equalBytes(actual: Uint8Array, expected: Uint8Array, message = 'Exact original bytes') {
  assert(Buffer.from(actual.buffer, actual.byteOffset, actual.byteLength).equals(expected), message);
}
function sameAssets(actual: LocalAssetBytes, expected: LocalAssetBytes) {
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
  for (const id of Object.keys(expected)) equalBytes(actual[id], expected[id], `Exact retained resource ${id}`);
}
function sameDraft(actual: Draft, expected: DraftContent) { const { assets: _assets, ...state } = actual; assert.deepEqual(state, expected); }

/** All state transitions use the real opaque View and Host. The sole direct
 * state setup is replaying unchanged archival ZIP bytes in test-owned drafts. */
export async function runM4MigrationE2e({ page, registration, output, check, observePage }: {
  page: Page; registration: PosterRegistration; output: string;
  check(name: string, work: () => Promise<void>): Promise<void>; observePage(page: Page): void;
}): Promise<void> {
  const legacyType = registration.compatibleV3DocumentTypes?.[0]; assert(legacyType, 'M4 requires a separately registered immutable v3 type');
  assert.notEqual(legacyType, registration.documentType);
  const types = { 3: legacyType, 4: registration.documentType }, directory = join(output, 'm4-migration');
  await mkdir(directory, { recursive: true });
  const manifest = JSON.parse(await readFile(join(FIXTURES, 'manifest.json'), 'utf8')) as Manifest;
  const evidence: { name: string; [key: string]: unknown }[] = [], editor = page.frameLocator(IFRAME);
  const browser = page.context().browser(); assert(browser);
  let documentId = '', documentType = '', version = 0, serial = 0, lastPastedPayload = '';
  const documentUrl = () => `${registration.urls.portal}/portal/#/d/${documentId}`;
  const apiUrl = () => `${registration.urls.portal}/api/v1/tenants/${registration.tenantId}/documents/${documentId}`;
  const filename = (name: string) => join(directory, `${++serial}-${name}`);
  async function fixed(name: string): Promise<Uint8Array> {
    const item = manifest.files.find(entry => entry.path === name); assert(item, `Unlisted frozen v3 fixture: ${name}`);
    const bytes = await readFile(join(FIXTURES, name)); assert.equal(bytes.length, item.byteLength); assert.equal(hash(bytes), item.sha256);
    return Uint8Array.from(bytes);
  }
  async function rawSnapshot(at = version, target = page) {
    return Uint8Array.from(await target.evaluate(async url => {
      const response = await fetch(url); if (!response.ok) throw new Error(`M4 snapshot HTTP ${response.status}`);
      return Array.from(new Uint8Array(await response.arrayBuffer()));
    }, `${apiUrl()}/versions/${at}/snapshot`));
  }
  async function currentVersionIdx() {
    return page.evaluate(async url => {
      const response = await fetch(url, { cache: 'no-store' }); if (!response.ok) throw new Error(`M4 document HTTP ${response.status}`);
      return (await response.json() as { currentVersionIdx: number }).currentVersionIdx;
    }, apiUrl());
  }
  async function formalBaseline() {
    const current = await currentVersionIdx(); assert.equal(current, version);
    return { currentVersionIdx: current, formal: await rawSnapshot(current) };
  }
  async function formalUnchanged(before: { currentVersionIdx: number; formal: Uint8Array }) {
    const current = await currentVersionIdx(); assert.equal(current, before.currentVersionIdx, 'Rejected or uncommitted input must not advance the authoritative Host version');
    equalBytes(await rawSnapshot(current), before.formal, 'Authoritative Host snapshot must remain unchanged');
  }
  async function snapshot(at = version, target = page): Promise<PosterSnapshot> {
    const result = decodeSValue(await rawSnapshot(at, target)); assertPosterSnapshot(result);
    for (const asset of Object.values(result.assets)) assert(isSBlob(asset.blob), 'Formal images must be real SDK SBlobs');
    if (result.schemaVersion === 4) for (const source of Object.values(result.fontSources)) assert(isSBlob(source.blob));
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
  async function create(schema: 3 | 4, name: string) {
    await page.goto(`${registration.urls.portal}/portal/`); await page.getByRole('button', { name: '新建文档', exact: true }).click();
    await page.getByLabel('名称', { exact: true }).fill(`M4 migration · ${name}`);
    await page.getByLabel('文档类型', { exact: true }).selectOption(types[schema]); await page.getByRole('button', { name: '创建', exact: true }).click();
    await page.waitForURL(/#\/d\//); documentId = decodeURIComponent(page.url().split('#/d/')[1]!.split('/')[0]!); documentType = types[schema]; version = 0;
    await ready(); const initial = await snapshot(); assert.equal(initial.schemaVersion, schema); return clonePoster(toDraftScene(initial));
  }
  async function rows(): Promise<DraftRow[]> {
    return page.evaluate(async ({ id, tenantId }) => {
      const db = await new Promise<IDBDatabase>((done, fail) => { const request = indexedDB.open('unidocs-view-drafts'); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
      try {
        const all = await new Promise<(Omit<DraftRow, 'bytes'> & { bytes: ArrayBuffer })[]>((done, fail) => {
          const request = db.transaction('drafts', 'readonly').objectStore('drafts').getAll(); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error);
        });
        return all.filter(row => { const scope = JSON.parse(row.scope); return scope[0] === tenantId && scope[2] === id; }).map(row => ({ ...row, bytes: Array.from(new Uint8Array(row.bytes)) }));
      } finally { db.close(); }
    }, { id: documentId, tenantId: registration.tenantId });
  }
  async function persisted(expected: PosterDraftScene, state?: DraftContent) {
    const until = Date.now() + 90_000; let failure: unknown;
    while (Date.now() < until) {
      assert.deepEqual(await editor.getByRole('alert').allTextContents(), [], 'Unexpected migration error');
      try {
        const row = (await rows()).find(value => value.baseVersionIdx === version);
        if (row?.bytes.length) { const result = packed<Draft>(Uint8Array.from(row.bytes), 'draft.json'); assert.deepEqual(result.metadata.scene, expected); if (state) sameDraft(result.metadata, state); return { row, ...result }; }
      } catch (error) { failure = error; }
      await pause(100);
    }
    throw new Error('Timed out waiting for the real Host draft writer', { cause: failure });
  }
  async function save(expected: PosterDraftScene) {
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'true');
    await editor.getByTestId('save-version').click(); version++; await ready();
    await editor.locator('[data-testid="save-version"]:not(:disabled)').waitFor({ timeout: 90_000 });
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
    assert.equal(await currentVersionIdx(), version); assert.deepEqual(clonePoster(toDraftScene(await snapshot())), expected);
  }
  async function downloadNative(name: string, expected?: PosterDraftScene, bytes?: LocalAssetBytes, target = page, view = target.frameLocator(IFRAME)) {
    await view.getByLabel('导出格式', { exact: true }).selectOption('poster');
    const pending = target.waitForEvent('download', { timeout: 90_000 }); await view.getByTestId('export').click();
    const path = filename(`${name}.poster`); await (await pending).saveAs(path);
    const raw = Uint8Array.from(await readFile(path)), native = await importNativePoster(raw);
    if (expected) assert.deepEqual(native.scene, expected);
    if (bytes && expected) sameAssets(native.assets, Object.fromEntries(Object.keys(expected.assets).map(id => [id, bytes[id]])));
    return { ...native, raw, path };
  }
  async function capacity() { const panel = editor.getByTestId('capacity-panel'); if (!await panel.evaluate(element => (element as HTMLDetailsElement).open)) await panel.locator('summary').click(); return panel; }
  async function panelDownload(label: string, name: string) {
    const panel = await capacity(), pending = page.waitForEvent('download', { timeout: 90_000 }); await panel.getByRole('button', { name: label, exact: true }).click();
    const path = filename(name); await (await pending).saveAs(path); return { path, raw: Uint8Array.from(await readFile(path)) };
  }
  async function fresh(expected: PosterDraftScene, assets: LocalAssetBytes, name: string, history?: PosterDraftScene) {
    const context = await browser!.newContext(contextOptions(browser!));
    try {
      await context.addCookies(await page.context().cookies()); const reader = await context.newPage(); observePage(reader);
      await reader.goto(documentUrl()); await ready(reader); await downloadNative(`${name}-fresh`, expected, assets, reader);
      assert.deepEqual(clonePoster(toDraftScene(await snapshot(version, reader))), expected);
      if (history) {
        await reader.getByRole('button', { name: '版本历史', exact: true }).click(); await reader.getByLabel('查看版本', { exact: true }).selectOption('1');
        const selector = 'iframe[title="历史版本 v1 · 文档视图"]'; await ready(reader, 1, selector); const historical = reader.frameLocator(selector);
        assert(await historical.getByTestId('save-version').isDisabled()); await downloadNative(`${name}-history`, history, assets, reader, historical);
      }
      await reader.screenshot({ path: filename(`${name}-fresh.png`), fullPage: true });
    } finally { await context.close(); }
  }
  async function inputFile(raw: Uint8Array, name: string) { const path = filename(name); await writeFile(path, raw); return path; }
  async function seed(raw: Uint8Array, schema: number) {
    let matching = (await rows()).find(row => row.baseVersionIdx === version);
    if (!matching) { await editor.getByRole('region', { name: '设计画布工作区', exact: true }).press('t'); await editor.locator('[data-testid="poster-editor"][data-status="本地草稿已保存"]').waitFor({ timeout: 90_000 }); matching = (await rows()).find(row => row.baseVersionIdx === version); }
    assert(matching, 'Replay requires the actual Host-issued draft identity');
    await page.goto(`${registration.urls.portal}/portal/`); await page.getByRole('button', { name: '新建文档', exact: true }).waitFor();
    await page.evaluate(async ({ original, raw, schema }) => {
      const db = await new Promise<IDBDatabase>((done, fail) => { const request = indexedDB.open('unidocs-view-drafts'); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
      try {
        const tx = db.transaction('drafts', 'readwrite'), store = tx.objectStore('drafts');
        const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
        const request = store.index('scope').getAll(original.scope); request.onsuccess = () => {
          for (const row of request.result) store.delete(row.key);
          store.put({ ...original, format: `unidocs.poster.draft/v${schema}`, state: { dirty: true }, bytes: Uint8Array.from(raw).buffer, updatedAt: new Date().toISOString() });
        }; await done;
      } finally { db.close(); }
    }, { original: matching, raw: Array.from(raw), schema });
    equalBytes(Uint8Array.from((await rows())[0].bytes), raw, 'Replay cannot re-encode historical bytes');
    await page.goto(documentUrl()); await ready();
  }
  async function unchanged(before: { currentVersionIdx: number; formal: Uint8Array; scene: PosterDraftScene; rows: DraftRow[] }, name: string) {
    await formalUnchanged(before); assert.deepEqual(await rows(), before.rows, 'Rejected input must not alter draft bytes/history/provenance');
    assert.equal(await editor.getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
    assert(await editor.getByRole('button', { name: '撤销', exact: true }).isDisabled()); await downloadNative(`${name}-unchanged`, before.scene);
  }
  async function reviewCancelConfirm(trigger: () => Promise<unknown>, name: string, initial: PosterDraftScene, previewScenes: readonly [PosterDraftScene, PosterDraftScene]) {
    const before = { ...await formalBaseline(), scene: initial, rows: await rows() }, dialog = editor.getByRole('dialog', { name: '文字排版迁移预览', exact: true });
    await trigger(); await dialog.waitFor({ timeout: 90_000 });
    await dialog.getByText('正在检查两种排版…', { exact: true }).waitFor({ state: 'hidden', timeout: 90_000 });
    assert((await dialog.innerText()).includes('换行、字距及字形位置可能发生变化'));
    assert(await dialog.getByRole('button', { name: '确认应用迁移', exact: true }).isDisabled());
    assert.equal(await dialog.getByLabel('已检查迁移前后排版', { exact: true }).isChecked(), false);
    await formalUnchanged(before); assert.deepEqual(await rows(), before.rows);
    const previews: { side: string; page: number; sha256: string }[] = [];
    const sections = dialog.locator('.m4-columns > section'); assert.equal(await sections.count(), 2, 'Migration review requires both before and after previews');
    for (const [side, scene] of previewScenes.entries()) {
      const section = sections.nth(side), figures = section.locator('figure'); assert.equal(await section.locator('h3').innerText(), side === 0 ? '迁移前' : '迁移后');
      assert(scene.pageOrder.length > 0); assert.equal(await figures.count(), scene.pageOrder.length, 'Every page must have a migration preview');
      for (const [index, pageId] of scene.pageOrder.entries()) {
        const figure = figures.nth(index); assert.equal(await figure.locator('figcaption').innerText(), scene.pages[pageId].name, 'Preview order must match the expected page directory');
        await figure.scrollIntoViewIfNeeded(); const image = figure.locator('img.page-preview'); await image.waitFor({ timeout: 90_000 });
        assert(await image.evaluate(async node => { const image = node as HTMLImageElement; await image.decode(); return image.naturalWidth > 0 && image.naturalHeight > 0; }), 'Every migration preview must decode successfully');
        const src = await image.getAttribute('src'); assert(src); assert(src.startsWith('data:image/webp;base64,'));
        previews.push({ side: side === 0 ? 'v3 legacy text renderer' : 'v4 outline text renderer', page: index + 1, sha256: hash(Buffer.from(src.split(',')[1], 'base64')) });
      }
    }
    assert.equal(previews.length, previewScenes[0].pageOrder.length + previewScenes[1].pageOrder.length);
    await dialog.screenshot({ path: filename(`${name}-review.png`) });
    await dialog.getByRole('button', { name: '取消', exact: true }).click(); await dialog.waitFor({ state: 'hidden' }); await unchanged(before, `${name}-cancel`);
    await trigger(); await dialog.waitFor({ timeout: 90_000 });
    assert.equal(await dialog.getByLabel('已检查迁移前后排版', { exact: true }).isChecked(), false);
    assert(await dialog.getByRole('button', { name: '确认应用迁移', exact: true }).isDisabled());
    await dialog.getByLabel('已检查迁移前后排版', { exact: true }).check(); await dialog.getByRole('button', { name: '确认应用迁移', exact: true }).click({ timeout: 90_000 });
    await dialog.waitFor({ state: 'hidden' }); await formalUnchanged(before);
    evidence.push({ name: `${name}-explicit-review`, cancelledWithoutMutation: true, explicitUncheckedConfirmation: true, previews,
      renderingContract: 'Separate current-renderer before/after previews; text reflow may change. Encoded WebP digests identify previews, not an assertion of equal pixels.' });
  }
  async function sourceBase(name: string, base: number) {
    const initial = await create(3, name); assert.deepEqual(initial, toDraftScene(decodeSValue(await fixed('initial-v3.svalue')) as unknown as PosterSnapshot));
    if (base === 0) return; assert.equal(base, 2);
    const asset = await fixed('assets/october-still-life.jpg');
    for (const stage of ['history', 'formal']) {
      const frozen = decodeSValue(await fixed(`${stage}-v3.svalue`)); assertPosterSnapshot(frozen); const scene = clonePoster(toDraftScene(frozen));
      // Derived inputs only establish the authorized Host base; original fixture outputs are never regenerated.
      await editor.getByTestId('native-upload').setInputFiles(await inputFile(await exportNativePoster(scene, { 'fixture-photo-a': asset }), `${name}-derived-${stage}.poster`));
      await persisted(scene); await save(scene); assert.deepEqual(await snapshot(), frozen, 'CAS identities and legacy formal data must remain exact');
    }
  }
  async function migrateRecovery(raw: Uint8Array, name: string) {
    const frozen = packed<Recovery>(raw, 'recovery.json'), initial = await create(4, name), path = await inputFile(raw, `${name}.poster-recovery`);
    const expected = upgraded(frozen.metadata.scene);
    await capacity(); await reviewCancelConfirm(() => editor.getByTestId('recovery-upload').setInputFiles(path), name, initial, [frozen.metadata.scene, expected]);
    const expectedState: DraftContent = { version: 4, scene: expected, savedScene: initial,
      undo: frozen.metadata.undo.map(upgraded), redo: frozen.metadata.redo.map(upgraded), dirty: true,
      migrationSource: [frozen.metadata.source, ...frozen.metadata.migrationSource] };
    const migrated = await persisted(expected, expectedState); assert.equal(migrated.row.format, 'unidocs.poster.draft/v4'); sameAssets(migrated.assets, frozen.assets);
    await page.reload(); await ready(); sameAssets((await persisted(expected, expectedState)).assets, frozen.assets);
    const undo = editor.getByRole('button', { name: '撤销', exact: true }), redo = editor.getByRole('button', { name: '重做', exact: true });
    if (frozen.metadata.undo.length) { await undo.click(); await downloadNative(`${name}-undo`, upgraded(frozen.metadata.undo.at(-1)!), frozen.assets); await redo.click(); await persisted(expected, expectedState); }
    if (frozen.metadata.redo.length) { await redo.click(); await downloadNative(`${name}-original-redo`, upgraded(frozen.metadata.redo.at(-1)!), frozen.assets); await undo.click(); await persisted(expected, expectedState); }
    const exported = packed<Recovery>((await panelDownload('导出恢复包', `${name}-v4.poster-recovery`)).raw, 'recovery.json');
    assert.equal(exported.metadata.version, 3); assert.deepEqual(exported.metadata.migrationSource, expectedState.migrationSource); sameAssets(exported.assets, frozen.assets);
    await save(expected); await fresh(expected, frozen.assets, `${name}-committed`);
    const saved = await persisted(expected); assert.deepEqual(saved.metadata.migrationSource, expectedState.migrationSource); assert.deepEqual(saved.metadata.savedScene, expected); assert.equal(saved.metadata.dirty, false); sameAssets(saved.assets, frozen.assets);
    evidence.push({ name, sourceSha256: hash(raw), undo: frozen.metadata.undo.length, redo: frozen.metadata.redo.length,
      sourceVersions: expectedState.migrationSource!.map(source => source.savedScene.schemaVersion), retainedBytes: Object.fromEntries(Object.entries(frozen.assets).map(([id, bytes]) => [id, hash(bytes)])), freshCookieOnlyReopen: true });
  }

  await check('M4 frozen v3 inputs keep their original manifest and payload identities', async () => {
    assert.equal(manifest.fixtureSetSha256, '304cbae640c1d23c434dfb6befd1061820dccb4b6ba75be83fec0dc0f9665189');
    assert.equal(hash(canonical(manifest.files)), manifest.fixtureSetSha256); for (const item of manifest.files) await fixed(item.path);
    evidence.push({ name: 'fixed-input-identity', fixtureSetSha256: manifest.fixtureSetSha256, files: manifest.files.length, browser: browser.version() });
  });
  for (const item of [
    { name: 'v3-complete', file: 'draft-v3-complete.zip', base: 2 },
    { name: 'v3-saved-only', file: 'draft-v3-saved-only.zip', base: 2 },
    { name: 'v3-provenance-only', file: 'draft-v3-provenance-only.zip', base: 0 },
    { name: 'v3-from-v1', file: 'draft-v3-from-v1.zip', base: 0 },
  ]) await check(`M4 real Host ${item.name} replay preserves original bytes and migrates the complete retained graph only after review`, async () => {
    const raw = await fixed(item.file), frozen = packed<Draft>(raw, 'draft.json'); await sourceBase(item.name, item.base);
    assert.deepEqual(toDraftScene(await snapshot()), frozen.metadata.savedScene); const identity = { documentId, documentType };
    if (item.name === 'v3-complete') await fresh(frozen.metadata.savedScene, frozen.assets, `${item.name}-formal`, toDraftScene(decodeSValue(await fixed('history-v3.svalue')) as unknown as PosterSnapshot));
    await seed(raw, 3); await editor.locator('[data-testid="poster-editor"][data-status="本地草稿已恢复"]').waitFor({ timeout: 90_000 });
    await downloadNative(`${item.name}-restored`, frozen.metadata.scene, frozen.assets); equalBytes((await panelDownload('下载原始草稿', `${item.name}-original.zip`)).raw, raw);
    const recovery = await panelDownload('导出恢复包', `${item.name}.poster-recovery`), restored = packed<Recovery>(recovery.raw, 'recovery.json');
    assert.equal(restored.metadata.version, 2); assert.deepEqual(restored.metadata.source, { identity, baseVersionIdx: item.base, savedScene: frozen.metadata.savedScene });
    for (const key of ['scene', 'undo', 'redo'] as const) assert.deepEqual(restored.metadata[key], frozen.metadata[key]);
    assert.deepEqual(restored.metadata.migrationSource, frozen.metadata.migrationSource ?? []); sameAssets(restored.assets, frozen.assets);
    await migrateRecovery(recovery.raw, item.name); equalBytes(await fixed(item.file), raw);
  });
  for (const file of ['recovery-v3.zip', 'recovery-v3-from-v1.zip']) await check(`M4 original frozen ${file} retains original source identities and history through v4 review and commit`, () => fixed(file).then(raw => migrateRecovery(raw, file.replace('.zip', ''))));

  let validV4Native = '', validV4Recovery = '', validV4Component = '', validV4Clipboard = '';
  await check('M4 original v3 native requires cancel/confirm review, preserves file provenance, and reopens real SBlobs', async () => {
    const raw = await fixed('native-v3.poster'), source = await importNativePoster(raw), expected = upgraded(source.scene), initial = await create(4, 'native-v3');
    const path = await inputFile(raw, 'fixed-native-v3.poster'); await reviewCancelConfirm(() => editor.getByTestId('native-upload').setInputFiles(path), 'native-v3', initial, [source.scene, expected]);
    const migrated = await persisted(expected), provenance: MigrationSource = { kind: 'file', format: 'native', digest: hash(raw), savedScene: source.scene };
    assert.deepEqual(migrated.metadata.migrationSource, [provenance]); assert.deepEqual(migrated.metadata.undo, [initial]); assert.deepEqual(migrated.metadata.savedScene, initial); sameAssets(migrated.assets, source.assets);
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); await downloadNative('native-v3-one-undo', initial);
    await editor.getByRole('button', { name: '重做', exact: true }).click(); await persisted(expected);
    await save(expected); await fresh(expected, source.assets, 'native-v3-v4');
    validV4Native = (await downloadNative('native-v4', expected, source.assets)).path;
    validV4Recovery = (await panelDownload('导出恢复包', 'native-v4.poster-recovery')).path;
    const retained = packed<Recovery>(Uint8Array.from(await readFile(validV4Recovery)), 'recovery.json'); assert.deepEqual(retained.metadata.migrationSource, [provenance]);
    evidence.push({ name: 'native-file-provenance', originalSha256: hash(raw), originalSchema: source.scene.schemaVersion, realFormalSBlobReopen: true });
  });
  async function pastePayload(payload: string) {
    await page.bringToFront(); const close = editor.getByRole('button', { name: '关闭提示', exact: true }); if (await close.isVisible()) await close.click();
    await editor.getByTestId('poster-editor').evaluate(element => { window.addEventListener('paste', event => { element.setAttribute('data-m4-paste', event.clipboardData?.getData('text/plain') ?? ''); }, { once: true, capture: true }); });
    await page.evaluate(() => { const input = document.createElement('textarea'); input.id = 'm4-fixture-clipboard'; input.style.cssText = 'position:fixed;top:0;left:0;width:20px;height:20px;z-index:2147483647'; document.body.appendChild(input); });
    const input = page.locator('#m4-fixture-clipboard'); await input.fill(payload); await input.press('Control+a'); await input.press('Control+c'); await input.evaluate(element => element.remove());
    await editor.getByRole('region', { name: '设计画布工作区', exact: true }).press('Control+v');
    lastPastedPayload = await editor.getByTestId('poster-editor').getAttribute('data-m4-paste') ?? '';
    assert(lastPastedPayload === payload || lastPastedPayload === payload.replace('\n', '\r\n'), 'Only the documented Windows header newline normalization is allowed');
  }
  function compareTransfer(source: Native, actual: Native, component: boolean) {
    const expected = upgraded(source.scene), roots = source.scene.pages[source.scene.pageOrder[0]].childIds; assert.equal(actual.scene.schemaVersion, 4);
    let targetRoots = actual.scene.pages[actual.scene.pageOrder[0]].childIds;
    if (component) { assert.equal(targetRoots.length, 1); const group = actual.scene.elements[targetRoots[0]]; assert(group.type === 'group'); targetRoots = group.childIds; }
    assert.equal(targetRoots.length, roots.length); let visited = 0;
    const ratio = component ? Math.min(1, 1080 * .8 / source.scene.pageSize.width, 1440 * .65 / source.scene.pageSize.height) : 1;
    const delta = component ? [(1080 - source.scene.pageSize.width * ratio) / 2, (1440 - source.scene.pageSize.height * ratio) / 2] : [24, 24];
    function compare(beforeId: string, afterId: string, root: boolean) {
      visited++; assert.notEqual(beforeId, afterId); const before = clonePoster(expected.elements[beforeId]), after = clonePoster(actual.scene.elements[afterId]);
      assert.equal(after.type, before.type); assert.equal(after.name, before.name + (root ? ' 副本' : ''));
      const geometry = worldTransform(source.scene, beforeId).map(value => value * ratio); geometry[4] += delta[0]; geometry[5] += delta[1];
      worldTransform(actual.scene, afterId).forEach((value, index) => assert(Math.abs(value - geometry[index]) < 1e-8));
      if (before.type === 'group' && after.type === 'group') { assert.equal(before.childIds.length, after.childIds.length); before.childIds.forEach((id, index) => compare(id, after.childIds[index], false)); after.childIds = [...before.childIds]; }
      if (before.type === 'image' && after.type === 'image' && before.assetId) { assert(after.assetId); assert.deepEqual(actual.scene.assets[after.assetId], source.scene.assets[before.assetId]); equalBytes(actual.assets[after.assetId], source.assets[before.assetId]); after.assetId = before.assetId; }
      after.transform = before.transform; after.name = before.name; assert.deepEqual(after, before);
    }
    roots.forEach((id, index) => compare(id, targetRoots[index], true)); assert.equal(Object.keys(actual.scene.elements).length, visited + (component ? 1 : 0));
    assert.deepEqual(actual.scene.fonts, expected.fonts); assert.deepEqual(actual.scene.pageSize, { width: 1080, height: 1440 });
  }
  for (const component of [false, true]) await check(`M4 frozen v3 ${component ? 'editable component' : 'native browser clipboard'} reviews before publishing independent editable trees`, async () => {
    const name = component ? 'component-v3' : 'clipboard-v3', raw = await fixed(component ? 'component-v3.poster' : 'clipboard-v3.txt');
    const text = new TextDecoder().decode(raw), clipboard = component ? null : JSON.parse(text.slice(text.indexOf('\n') + 1)) as { scene: PosterDraftScene; assets: Record<string, string> };
    const source: Native = component ? await importNativePoster(raw) : { scene: clipboard!.scene, assets: Object.fromEntries(Object.entries(clipboard!.assets).map(([id, value]) => [id, Uint8Array.from(Buffer.from(value, 'base64'))])) };
    const initial = await create(4, name), path = component ? await inputFile(raw, 'fixed-component-v3.poster') : '';
    // Transfers keep the target's page directory while adding the imported editable trees.
    await reviewCancelConfirm(() => component ? editor.getByTestId('component-upload').setInputFiles(path) : pastePayload(text), name, initial, [source.scene, initial]);
    const current = await downloadNative(`${name}-v4`); compareTransfer(source, current, component); const state = await persisted(current.scene);
    // Clipboard provenance binds the actual browser event bytes, including an
    // allowed Windows CRLF header; no reconstructed payload is substituted.
    assert.deepEqual(state.metadata.migrationSource, [{ kind: 'file', format: component ? 'component' : 'clipboard', digest: component ? hash(raw) : hash(lastPastedPayload), savedScene: source.scene }]);
    for (const [id, bytes] of Object.entries(source.assets)) equalBytes(state.assets[id], bytes, 'Original provenance bytes remain alongside remapped transfer resources');
    assert.deepEqual(state.metadata.undo, [initial]); await editor.getByRole('button', { name: '撤销', exact: true }).click(); await downloadNative(`${name}-undo`, initial);
    await editor.getByRole('button', { name: '重做', exact: true }).click(); await persisted(current.scene);
    await editor.getByRole('region', { name: '设计画布工作区', exact: true }).press('Control+a');
    if (component) {
      const pending = page.waitForEvent('download', { timeout: 90_000 }); await editor.getByRole('button', { name: '导出所选组件', exact: true }).click();
      validV4Component = filename('selected-component-v4.poster'); await (await pending).saveAs(validV4Component);
    } else {
      await editor.getByTestId('poster-editor').evaluate(element => { window.addEventListener('copy', event => { element.setAttribute('data-m4-copy', event.clipboardData?.getData('text/plain') ?? ''); }, { once: true }); });
      await editor.getByRole('region', { name: '设计画布工作区', exact: true }).press('Control+c'); validV4Clipboard = await editor.getByTestId('poster-editor').getAttribute('data-m4-copy') ?? '';
      assert(validV4Clipboard.startsWith('unidocs-poster-clipboard/v4\n'));
    }
    await save(current.scene); await fresh(current.scene, current.assets, `${name}-committed`);
  });
  await check('M4 v4 native/recovery/component/clipboard downgrade to immutable v3 rejects atomically', async () => {
    const initial = await create(3, 'reject-v4-downgrade'), before = { ...await formalBaseline(), scene: initial, rows: await rows() };
    await editor.getByTestId('native-upload').setInputFiles(validV4Native); await editor.getByRole('alert').filter({ hasText: /降级|不能导入旧版/ }).waitFor(); await unchanged(before, 'native-downgrade');
    await page.reload(); await ready(); await capacity(); await editor.getByTestId('recovery-upload').setInputFiles(validV4Recovery); await editor.getByTestId('capacity-panel').getByRole('alert').filter({ hasText: '降级' }).waitFor(); await unchanged(before, 'recovery-downgrade');
    await page.reload(); await ready(); await editor.getByTestId('component-upload').setInputFiles(validV4Component); await editor.getByRole('status').filter({ hasText: '新版组件不能导入旧版文档' }).waitFor(); await unchanged(before, 'component-downgrade');
    await page.reload(); await ready(); await pastePayload(validV4Clipboard); await editor.getByRole('status').filter({ hasText: '新版组件不能导入旧版文档' }).waitFor(); await unchanged(before, 'clipboard-downgrade');
    evidence.push({ name: 'downgrade-v4-v3-atomic', boundaries: ['native', 'recovery', 'component', 'clipboard'] });
  });
  await check('M4 unknown version 5 rejects across native/component/recovery/clipboard and preserves the clean target', async () => {
    const initial = await create(4, 'future-transfers'), before = { ...await formalBaseline(), scene: initial, rows: await rows() };
    const native = JSON.parse(await readFile(validV4Native, 'utf8')); native.version = 5; native.scene.schemaVersion = 5;
    const path = await inputFile(new TextEncoder().encode(JSON.stringify(native)), 'derived-future-v5.poster');
    await editor.getByTestId('native-upload').setInputFiles(path); await editor.getByRole('alert').filter({ hasText: '未知海报文件版本' }).waitFor(); await unchanged(before, 'future-native');
    await page.reload(); await ready(); await editor.getByTestId('component-upload').setInputFiles(path); await editor.getByRole('status').filter({ hasText: '未知海报文件版本' }).waitFor(); await unchanged(before, 'future-component');
    await page.reload(); await ready(); await capacity(); const files = unzipSync(await readFile(validV4Recovery)), recovery = JSON.parse(new TextDecoder().decode(files['recovery.json']));
    recovery.version = 5; files['recovery.json'] = new TextEncoder().encode(JSON.stringify(recovery));
    await editor.getByTestId('recovery-upload').setInputFiles(await inputFile(zipSync(files, { level: 6 }), 'future-envelope.poster-recovery'));
    await editor.getByTestId('capacity-panel').getByRole('alert').filter({ hasText: '版本不支持' }).waitFor(); await unchanged(before, 'future-recovery');
    await page.reload(); await ready(); await pastePayload(validV4Clipboard.replace('clipboard/v4\n', 'clipboard/v5\n')); await editor.getByRole('status').filter({ hasText: '剪贴板版本不支持' }).waitFor(); await unchanged(before, 'future-clipboard');
    await page.reload(); await ready(); await capacity(); recovery.version = 3; recovery.scene.schemaVersion = 5; files['recovery.json'] = new TextEncoder().encode(JSON.stringify(recovery));
    await editor.getByTestId('recovery-upload').setInputFiles(await inputFile(zipSync(files, { level: 6 }), 'future-inner-scene.poster-recovery'));
    // Unknown schemas reach the closed legacy validator, which rejects the v4-only field first.
    await editor.getByTestId('capacity-panel').getByRole('alert').filter({ hasText: 'poster: 未知字段 fontSources' }).waitFor(); await unchanged(before, 'future-inner-scene');
    evidence.push({ name: 'unknown-v5-atomic', boundaries: ['native', 'component', 'recovery-envelope', 'recovery-scene', 'clipboard'] });
  });
  await check('M4 unknown v5 draft restore preserves original raw bytes and the authoritative Host version', async () => {
    await create(4, 'future-draft'); const before = await formalBaseline(), files = unzipSync(await fixed('draft-v3-complete.zip'));
    const metadata = JSON.parse(new TextDecoder().decode(files['draft.json'])); metadata.version = 5; files['draft.json'] = new TextEncoder().encode(JSON.stringify(metadata)); const raw = zipSync(files, { level: 6 });
    await seed(raw, 5); await editor.getByRole('alert').filter({ hasText: '草稿格式不兼容' }).waitFor(); await formalUnchanged(before); equalBytes(Uint8Array.from((await rows())[0].bytes), raw);
    equalBytes((await panelDownload('下载原始草稿', 'future-draft-original.bin')).raw, raw); assert(await (await capacity()).getByRole('button', { name: '导出恢复包', exact: true }).isDisabled());
    await formalUnchanged(before);
    evidence.push({ name: 'unknown-draft-atomic', originalSha256: hash(raw), authoritativeVersionUnchanged: true });
  });
  await writeFile(join(directory, 'evidence.json'), JSON.stringify({ fixtureSetSha256: manifest.fixtureSetSha256,
    replay: 'Unmodified historical ZIPs replayed into test-owned real Host draft rows. Restore, review, commit, blobs, reopen and downloads use the opaque View.',
    visuals: 'v3 uses the legacy text renderer; v4 uses fixed font outlines and may reflow. Separate before/after previews are explicitly reviewed. No exact v3/v4 pixel parity is asserted.', checks: evidence }, null, 2) + '\n');
}
