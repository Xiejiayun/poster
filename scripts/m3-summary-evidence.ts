import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import type { BrowserProvenance } from './provenance.ts';
import { assertM3MigrationDocumentIdentity } from './m3-summary-identity.ts';
import type { ReadArtifact } from './verification-contract.ts';
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type M3Record = Record<string, unknown>;
function m3Record(value: unknown, label: string): M3Record {
  assert(value && typeof value === 'object' && !Array.isArray(value), `Missing M3 ${label}`);
  return value as M3Record;
}
function m3Rows(value: unknown, label: string): M3Record[] {
  const rows = m3Record(value, label).checks;
  assert(Array.isArray(rows) && rows.length, `Missing M3 ${label}.checks`);
  return rows.map((row, index) => { const item = m3Record(row, `${label}[${index}]`); assert.equal(typeof item.name, 'string'); return item; });
}
function m3One(rows: M3Record[], name: string, key?: string, value?: unknown): M3Record {
  const found = rows.filter(row => row.name === name && (!key || row[key] === value));
  assert.equal(found.length, 1, `Expected one M3 record: ${name}${key ? ` / ${String(value)}` : ''}`);
  return found[0];
}
function m3True(row: M3Record, fields: string[]) { for (const field of fields) assert.equal(row[field], true, `M3 ${String(row.name)}.${field}`); }
function assertM3Resize(value: unknown, photoSha256: string): void {
  const rows = m3Rows(value, 'resize'); assert.equal(rows.length, 6, 'M3 resize must retain all six records');
  const defaults = m3One(rows, 'defaults-and-duplicates');
  assert.deepEqual(defaults.default, { width: 777, height: 888 });
  assert.deepEqual(defaults.pages, [{ width: 1200, height: 1600 }, { width: 777, height: 888 }, { width: 1200, height: 1200 }, { width: 1600, height: 900 }]);
  const scopes = m3One(rows, 'resize-scopes'); m3True(scopes, ['cancelUnchanged', 'settingsInvalidate', 'oneUndo', 'realSaveAndFreshReopen']);
  assert.deepEqual(scopes.sizes, [{ width: 1000, height: 1000 }, { width: 777, height: 888 }, { width: 1600, height: 900 }, { width: 1600, height: 900 }]);
  assert.deepEqual(m3One(rows, 'mixed-exports').formats, ['png-2x-zip', 'jpeg-2x-zip', 'svg-zip', 'pdf', 'poster']);
  for (const size of ['1200x1200', '1600x900']) {
    const photo = m3One(rows, `photography-${size}`);
    assert.equal(photo.titleMinimum, 48); assert.equal(photo.bodyMinimum, 16);
    assert.equal(photo.glyphTolerance, 1e-8); assert.equal(photo.cropTolerance, 1e-6); assert.equal(photo.anchorTolerancePixels, 1);
    assert.equal(photo.photoSha256, photoSha256);
    assert(Array.isArray(photo.findings) && photo.findings.every(text => typeof text === 'string'), `M3 ${size} findings must be explicit, including an empty array`);
  }
  const locked = m3One(rows, 'locked-unresolved'); m3True(locked, ['exactPreservation', 'locatable']);
  assert(typeof locked.elementId === 'string' && locked.elementId.length > 0);
}
interface M3PixelFixture { pageId: string; pageNumber: number; width: number; height: number; path: string; pixelSha256: string }
interface M3Manifest {
  fixtureSetSha256: string; files: { path: string; byteLength: number; sha256: string }[];
  provenance: { browser: { version: string } }; expected: { formal: { visual: M3PixelFixture[] }; large: { visual: M3PixelFixture[] } };
}
interface M3PackedMetadata {
  scene: { schemaVersion: number }; savedScene?: { schemaVersion: number }; undo?: unknown[]; redo?: unknown[];
  source?: { savedScene: { schemaVersion: number } }; migrationSource?: { savedScene: { schemaVersion: number } }[];
  assets: { id: string; path: string; byteLength: number }[];
}
export async function assertM3Evidence(root: string, local: string, report: { provenance: BrowserProvenance; registration: unknown; checks: { name: string }[] }, resizeValue: unknown, migrationValue: unknown,
  options: { readArtifact?: ReadArtifact; slotDirectory?: string } = {}): Promise<void> {
  const migrationDirectory = resolve(options.slotDirectory ?? join(local, 'e2e'), 'm3-migration');
  const readMigrationImage = async (value: string): Promise<Buffer> => {
    const path = resolve(value);
    assert.equal(resolve(path, '..'), migrationDirectory, 'M3 image must belong to this evidence directory');
    return options.readArtifact ? options.readArtifact(`m3-migration/${basename(path)}`) : readFile(path);
  };
  const photos = JSON.parse(await readFile(join(root, 'packages/view-poster/assets/photos/manifest.json'), 'utf8')) as { id: string; sha256: string }[];
  const photo = photos.find(item => item.id === 'atelier-still-life'); assert(photo);
  assertM3Resize(resizeValue, photo.sha256);
  const migration = m3Record(migrationValue, 'migration'), rows = m3Rows(migrationValue, 'migration');
  assert(typeof migration.replay === 'string' && migration.replay.length > 0);
  assert(typeof migration.pixelComparison === 'string' && migration.pixelComparison.length > 0);
  const manifests = {
    1: JSON.parse(await readFile(join(root, 'tests/fixtures/v1/manifest.json'), 'utf8')) as M3Manifest,
    2: JSON.parse(await readFile(join(root, 'tests/fixtures/v2/manifest.json'), 'utf8')) as M3Manifest,
  };
  assert.deepEqual(migration.fixtureSets, { v1: manifests[1].fixtureSetSha256, v2: manifests[2].fixtureSetSha256 });
  const identity = m3One(rows, 'fixed-input-identity');
  assert.equal(identity.v1, manifests[1].fixtureSetSha256); assert.equal(identity.v2, manifests[2].fixtureSetSha256);
  if (report.provenance.browser.name === 'chromium') assert.equal(identity.browser, manifests[2].provenance.browser.version); assert.equal(identity.browser, report.provenance.browser.version);
  async function fixed(version: 1 | 2, name: string): Promise<Buffer> {
    const file = manifests[version].files.find(item => item.path === name); assert(file, `Unlisted M3 fixture: v${version}/${name}`);
    const raw = await readFile(join(root, `tests/fixtures/v${version}`, name));
    assert.equal(raw.length, file.byteLength); assert.equal(sha(raw), file.sha256); return raw;
  }
  async function packed(version: 1 | 2, name: string, metadataName: string) {
    const raw = await fixed(version, name), files = unzipSync(raw), metadata = JSON.parse(new TextDecoder().decode(files[metadataName])) as M3PackedMetadata;
    const assets: Record<string, string> = {};
    for (const asset of metadata.assets) { assert.equal(files[asset.path]?.length, asset.byteLength); assets[asset.id] = sha(files[asset.path]); }
    return { raw, metadata, assets };
  }
  const graphInputs = [
    [1, 'v1-complete', 'draft-v1-complete.zip'], [1, 'v1-saved-only', 'draft-v1-saved-only-missing.zip'],
    [2, 'v2-complete', 'draft-v2-complete.zip'], [2, 'v2-saved-only', 'draft-v2-saved-only.zip'],
    [2, 'v2-provenance-only', 'draft-v2-provenance-only.zip'], [2, 'v2-from-v1', 'draft-v2-from-v1.zip'],
  ] as const;
  for (const [version, name, filename] of graphInputs) {
    const row = m3One(rows, name), source = await packed(version, filename, 'draft.json');
    if (version === 1 && !source.assets['fixture-photo-a']) source.assets['fixture-photo-a'] = sha(await fixed(1, 'assets/october-still-life.jpg'));
    assert.equal(row.sourceSchemaVersion, version); assert.equal(row.targetSchemaVersion, 3); assert.equal(row.fixtureSha256, sha(source.raw));
    assert.equal(row.undo, source.metadata.undo!.length); assert.equal(row.redo, source.metadata.redo!.length);
    assert.deepEqual(row.sourceVersions, [source.metadata.savedScene!.schemaVersion, ...(source.metadata.migrationSource ?? []).map(item => item.savedScene.schemaVersion)]);
    assert.deepEqual(row.retainedAssets, source.assets); m3True(row, ['freshCookieOnlyReopen']);
  }
  const recoveryInputs = ['recovery-v2.zip', 'recovery-v2-from-v1.zip', 'recovery-v1-source.zip'];
  for (const filename of recoveryInputs) {
    const row = m3One(rows, 'fixed-recovery-direct-import', 'fixture', filename), source = await packed(2, filename, 'recovery.json');
    assert.equal(row.sha256, sha(source.raw)); assert.equal(row.sourceVersion, source.metadata.scene.schemaVersion);
    assert.deepEqual(row.provenanceVersions, [source.metadata.source!.savedScene.schemaVersion, ...(source.metadata.migrationSource ?? []).map(item => item.savedScene.schemaVersion)]);
    m3True(row, ['exactRetainedAssets']);
  }
  const v2Pixels = [...manifests[2].expected.formal.visual, ...manifests[2].expected.large.visual]; assert.equal(v2Pixels.length, 20);
  const historical = report.provenance.browser.name === 'chromium', pixelRecord = historical ? 'v2-v3-pixel-identity' : 'v2-v3-same-renderer-pixel-identity';
  assert.equal(rows.filter(row => row.name === pixelRecord).length, v2Pixels.length);
  assert.equal(rows.filter(row => row.name === (historical ? 'v2-v3-same-renderer-pixel-identity' : 'v2-v3-pixel-identity')).length, 0);
  for (const pixel of v2Pixels) {
    const row = m3One(rows, pixelRecord, 'fixture', pixel.path);
    for (const field of ['pageId', 'width', 'height'] as const) assert.equal(row[field], pixel[field]);
    if (historical) assert.equal(row.rgbaSha256, pixel.pixelSha256);
    else { assert.equal(row.engine, report.provenance.browser.name); assert.match(String(row.rgbaSha256), /^[a-f0-9]{64}$/); assert.equal(row.baselineRgbaSha256, row.rgbaSha256);
      for (const field of ['baselinePath', 'targetPath']) { const png = await readMigrationImage(String(row[field])); assert.equal(png.readUInt32BE(16), pixel.width); assert.equal(png.readUInt32BE(20), pixel.height); }
    }
  }
  const v1Raw = await fixed(1, 'native-v1.poster'), v1 = JSON.parse(v1Raw.toString('utf8')) as { scene: { pageOrder: string[]; pageSize: { width: number; height: number } } };
  assert.equal(v1.scene.pageOrder.length, 2); assert.equal(rows.filter(row => row.name === 'v1-v3-same-renderer-pixel-identity').length, 2);
  for (const [index, pageId] of v1.scene.pageOrder.entries()) {
    const row = m3One(rows, 'v1-v3-same-renderer-pixel-identity', 'pageId', pageId);
    assert.equal(row.fixture, 'v1/native-v1.poster'); assert.equal(row.fixtureSha256, sha(v1Raw)); assert.equal(row.pageNumber, index + 1);
    assert.equal(row.width, v1.scene.pageSize.width); assert.equal(row.height, v1.scene.pageSize.height); assert.equal(row.browser, identity.browser);
    assert.equal(row.baselineCapture, 'Current renderer, real immutable v1 Host document; not a historical M1 PNG capture');
    assert(typeof row.baselineRgbaSha256 === 'string' && /^[a-f0-9]{64}$/.test(row.baselineRgbaSha256)); assert.equal(row.targetRgbaSha256, row.baselineRgbaSha256);
    assertM3MigrationDocumentIdentity(report.registration, row.baselineDocument, row.targetDocument);
    for (const field of ['baselinePath', 'targetPath']) {
      assert(typeof row[field] === 'string');
      const png = await readMigrationImage(row[field]); assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(png.readUInt32BE(16), v1.scene.pageSize.width); assert.equal(png.readUInt32BE(20), v1.scene.pageSize.height);
    }
  }
  m3True(m3One(rows, 'fixed-v2-transfers'), ['nativeSystemClipboard', 'exactResourceBytes', 'targetSizeUnchanged', 'independentEditableTrees']);
  for (const version of [1, 2]) assert.deepEqual(m3One(rows, `downgrade-v3-v${version}-atomic`).boundaries, ['native', 'recovery', 'component', 'clipboard']);
  m3True(m3One(rows, 'future-transfer-atomic'), ['subsequentValidImport']);
  const future = m3One(rows, 'future-draft-atomic'); m3True(future, ['authoritativeVersionUnchanged']);
  assert(typeof future.originalSha256 === 'string' && /^[a-f0-9]{64}$/.test(future.originalSha256));
  assert.equal(rows.length, 1 + graphInputs.length + recoveryInputs.length + v2Pixels.length + v1.scene.pageOrder.length + 5, 'M3 migration evidence has missing or duplicate records');
  const stages = [
    'M3 mixed page sizes preserve existing pages when changing defaults, adding and duplicating pages',
    'M3 current, selected and all page resize previews cancel, invalidate and apply as one Undo',
    'M3 mixed-size Host downloads retain each page size in PNG/JPEG ZIP, SVG, PDF and native roundtrip',
    ...['1200x1200', '1600x900'].map(size => `M3 real photography adaptive ${size} preserves glyph shape, photo crop, minimum font size and fixed anchors`),
    'M3 locked content stays exact and unresolved overflow remains locatable after adaptive preview',
    'M3 frozen producer fixtures, browser and font byte identities are unchanged',
    ...graphInputs.map(([, name]) => `M3 actual Host ${name} replay migrates the full graph and retained bytes to v3 and reopens after commit`),
    ...recoveryInputs.map(name => `M3 original fixed ${name} imports its current/history graph and original provenance into v3`),
    ...['formal-a', 'eighteen-pages'].map(name => `M3 fixed v2 ${name} native import keeps all editable content and exact page RGBA after v3 commit`),
    ...[1, 2].map(version => `M3 original fixed v${version} native file explicitly imports into v3 and survives a fresh Host reopen${version === 1 ? ' with exact same-renderer v1 page RGBA' : ''}`),
    'M3 fixed v2 system clipboard and editable component transfer retain independent trees, affine geometry and exact image bytes',
    ...[1, 2].map(version => `M3 v3 native, recovery, clipboard and component downgrade into v${version} reject atomically`),
    'M3 future native, component, recovery and clipboard versions reject without changing the target or its history',
    'M3 future draft restore preserves original bytes and the authoritative Host version',
  ];
  for (const name of stages) assert.equal(report.checks.filter((check: { name: string }) => check.name === name).length, 1, `Missing or duplicate current-run stage: ${name}`);
}
