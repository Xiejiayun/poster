import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { decodeSValue, encodeSValue, isSBlob } from '@unidocs/svalue-codec';
import type { DocumentTypeContext, SValue } from '@unidocs/protocol';
import {
  applyOperations, assertPosterScene, assertPosterSceneV1, assertPosterSnapshotFitsHost,
  BADGE_COMPONENTS, BUILTIN_FONTS, BUILTIN_FONTS_V1, clonePoster, createBadgeComponent,
  createPosterAgentKind, createPosterDocumentType, createTextComposition, createVectorIcon,
  elementBase, initialPosterSnapshot, instantiateTemplate, measurePosterSnapshotBudget,
  migratePosterSceneToV2, migratePosterSnapshotToV2, POSTER_HOST_SNAPSHOT_BYTES,
  POSTER_LIMITS_V1, POSTER_TEMPLATES, posterLimitsForVersion, posterLocationSchema,
  posterLocationSchemaV1, posterOperationLimitForVersion, posterOperationSchemaV1,
  posterSnapshotSchema, posterSnapshotSchemaV1, readPosterScene, readPosterSnapshot,
  TEXT_COMPOSITIONS, toDraftScene, VECTOR_ICONS,
  type LegacyPosterDraftScene as PosterDraftScene, type LegacyPosterElement as PosterElement, type LegacyPosterSchemaVersion as PosterSchemaVersion, type LegacyPosterSnapshot as PosterSnapshot,
} from '../../packages/doctype-poster/src/index.js';

const fixture = (path: string) => readFileSync(new URL(`../fixtures/v1/${path}`, import.meta.url));
const fixtureJson = (path: string) => JSON.parse(fixture(path).toString('utf8'));
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const formal = () => readPosterSnapshot(decodeSValue(fixture('formal-v1.svalue')));
const context: DocumentTypeContext = {
  makeSBlob: vi.fn(async () => { throw new Error('unexpected CAS write'); }),
  openSBlob: vi.fn(async () => { throw new Error('unexpected CAS read'); }),
};

function populated(count: number, version: PosterSchemaVersion = 2, kind: 'shape' | 'path' | 'text' = 'shape'): PosterDraftScene {
  const scene: PosterDraftScene = toDraftScene(initialPosterSnapshot(version));
  if (kind === 'text') scene.fonts = { 'noto-regular': { ...BUILTIN_FONTS['noto-regular'] } };
  for (let index = 0; index < count; index++) {
    const id = `element-${index}`, base = elementBase(`元素 ${index}`, 100, 100);
    const element: PosterElement = kind === 'path'
      ? { ...base, type: 'path', points: Array.from({ length: 4000 }, () => 0), stroke: '#123456', strokeWidth: 1, fill: 'transparent', closed: false }
      : kind === 'text'
        ? { ...base, type: 'text', text: '', fontId: 'noto-regular', fontSize: 24, fill: '#123456', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' }
        : { ...base, type: 'shape', kind: 'rect', fill: '#123456', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
    scene.elements[id] = element; scene.pages['page-1'].childIds.push(id);
  }
  return scene;
}

describe('frozen real M1 versions and explicit v2 migration', () => {
  it('pins every original payload and preserves the exact v1 registered schemas, limits and font identities', () => {
    const manifest = fixtureJson('manifest.json') as { files: { path: string; byteLength: number; sha256: string }[] };
    for (const file of manifest.files) { const bytes = fixture(file.path); expect(bytes.length).toBe(file.byteLength); expect(digest(bytes)).toBe(file.sha256); }
    expect(posterSnapshotSchemaV1).toEqual(fixtureJson('contracts/snapshot.json'));
    expect(posterOperationSchemaV1).toEqual(fixtureJson('contracts/operations.json'));
    expect(posterLocationSchemaV1).toEqual(fixtureJson('contracts/location.json'));
    expect(POSTER_LIMITS_V1).toEqual(fixtureJson('contracts/limits.json'));
    expect(BUILTIN_FONTS_V1).toEqual(fixtureJson('contracts/fonts.json'));
    expect(initialPosterSnapshot(1)).toEqual(decodeSValue(fixture('initial-v1.svalue')));
    expect(posterLocationSchema).toEqual(posterLocationSchemaV1);
    expect(posterSnapshotSchema).not.toEqual(posterSnapshotSchemaV1);
  });
  it.each(['initial-v1.svalue', 'history-v1.svalue', 'formal-v1.svalue'])('reads %s as v1 and upgrades only the declared version', path => {
    const original = readPosterSnapshot(decodeSValue(fixture(path))), before = clonePoster(original);
    expect(original.schemaVersion).toBe(1);
    const result = migratePosterSnapshotToV2(original);
    expect(result.schemaVersion).toBe(2); expect({ ...result, schemaVersion: 1 }).toEqual(before);
    expect(original).toEqual(before); expect(result).not.toBe(original); expect(result.elements).not.toBe(original.elements);
    for (const [id, asset] of Object.entries(result.assets)) {
      expect(isSBlob(asset.blob)).toBe(true); expect(asset.blob).toBe(original.assets[id].blob);
    }
    expect(decodeSValue(encodeSValue(result as unknown as SValue))).toEqual(result);
    const draft = toDraftScene(original), migrated = migratePosterSceneToV2(draft);
    expect({ ...migrated, schemaVersion: 1 }).toEqual(draft);
    expect(migratePosterSceneToV2(migrated)).toEqual(migrated);
  });
  it('preserves the historical six-font subset and all eight distinct modern identities', () => {
    const old = migratePosterSnapshotToV2(decodeSValue(fixture('history-v1.svalue'))), current = migratePosterSnapshotToV2(formal());
    expect(Object.keys(old.fonts)).toHaveLength(6); expect(Object.keys(current.fonts)).toHaveLength(8);
    expect(current.fonts['noto-serif-regular'].digest).toBe(current.fonts['noto-serif-bold'].digest);
    expect(current.fonts['noto-serif-regular'].weight).toBe(400); expect(current.fonts['noto-serif-bold'].weight).toBe(700);
  });
  it('rejects unknown versions and a relabeled oversize v1 without mutating the input', () => {
    const unknown = { ...initialPosterSnapshot(3), schemaVersion: 5 };
    expect(() => readPosterSnapshot(unknown)).toThrow(/schemaVersion/);
    expect(() => readPosterScene(unknown)).toThrow(/schemaVersion/);
    expect(() => migratePosterSceneToV2(unknown)).toThrow(/schemaVersion/);
    const invalidV1 = populated(201, 1), before = clonePoster(invalidV1);
    expect(() => migratePosterSceneToV2(invalidV1)).toThrow(/元素预算/); expect(invalidV1).toEqual(before);
  });
  it('retains explicit v2 construction and keeps v1 strict at 200 while v2 accepts exactly 2,000 elements', () => {
    expect(initialPosterSnapshot(2).schemaVersion).toBe(2); expect(initialPosterSnapshot(3).schemaVersion).toBe(3); expect(initialPosterSnapshot(1).schemaVersion).toBe(1);
    expect(posterLimitsForVersion(1).elements).toBe(200); expect(posterLimitsForVersion(2).elements).toBe(2000);
    assertPosterScene(populated(200, 1)); expect(() => assertPosterScene(populated(201, 1))).toThrow(/元素预算/);
    assertPosterScene(populated(2000)); expect(() => assertPosterScene(populated(2001))).toThrow(/元素预算/);
    expect(() => assertPosterSceneV1(populated(1))).toThrow(/schemaVersion/);
  });
  it('applies version-specific document batch limits and still rejects transient invalid states atomically', () => {
    const operations = Array.from({ length: 201 }, () => ({ type: 'setBackground' as const, pageId: 'page-1', background: '#123456' }));
    expect(posterOperationLimitForVersion(1)).toBe(200); expect(posterOperationLimitForVersion(2)).toBe(4096);
    expect(() => applyOperations(initialPosterSnapshot(1), operations)).toThrow(/数量/);
    expect(applyOperations(initialPosterSnapshot(2), operations).schemaVersion).toBe(2);
    const original = populated(1), before = clonePoster(original);
    expect(() => applyOperations(original, [
      { type: 'setTransform', elementId: 'element-0', transform: [0, 0, 0, 0, 0, 0] },
      { type: 'setTransform', elementId: 'element-0', transform: [1, 0, 0, 1, 0, 0] },
    ])).toThrow(/不可逆/); expect(original).toEqual(before);
  });
  it.each([1, 2] as const)('constructs every library entry directly for target v%s', version => {
    for (const template of POSTER_TEMPLATES) {
      const scene = instantiateTemplate(template.id, { targetVersion: version });
      expect(scene.schemaVersion).toBe(version); assertPosterScene(scene);
    }
    expect(instantiateTemplate('autumn-market', version).schemaVersion).toBe(version);
    for (const entry of TEXT_COMPOSITIONS) expect(createTextComposition(entry.id, version).schemaVersion).toBe(version);
    for (const entry of BADGE_COMPONENTS) expect(createBadgeComponent(entry.id, version).schemaVersion).toBe(version);
    for (const entry of VECTOR_ICONS) expect(createVectorIcon(entry.id, version).schemaVersion).toBe(version);
  });
  it.each([1, 2] as const)('keeps Agent mutations and template replacement in the actual v%s working copy', async version => {
    const type = createPosterDocumentType(context, version), blank = initialPosterSnapshot(version);
    const instantiated = await type.apply([{ kind: 'instantiate_template', templateId: 'autumn-market', idPrefix: `v${version}`, replace: false }], blank);
    expect(instantiated.schemaVersion).toBe(version);
    const textId = Object.keys(instantiated.elements).find(id => instantiated.elements[id].type === 'text')!;
    const next = await type.apply([{ kind: 'apply_operations', operations: [{ type: 'updateText', elementId: textId, text: '版本保持' }] }], instantiated);
    expect(next.schemaVersion).toBe(version);
    expect((await createPosterDocumentType(context, version).init()).schemaVersion).toBe(version);
    const kind = createPosterAgentKind(context, version);
    expect(kind.decodeSnapshot(kind.encodeSnapshot(next)).schemaVersion).toBe(version);
  });
});

describe('actual Host snapshot encoding budgets', () => {
  it.each([0, 1, 23, 24, 32])('forecasts exact SBlob bytes and decoder tokens across %i asset map entries', count => {
    const original = formal(), realBlob = Object.values(original.assets)[0].blob;
    const scene = toDraftScene(initialPosterSnapshot(3));
    // Synthetic tiny media metadata isolates CBOR map boundaries. The opaque
    // SBlob is from the independently committed fixture, never a fabricated hash.
    scene.assets = Object.fromEntries(Array.from({ length: count }, (_, i) => [`asset-${i}`, { byteLength: 1, mediaType: 'image/png' as const, width: 1, height: 1 }]));
    const snapshot: PosterSnapshot = { ...scene, assets: Object.fromEntries(Object.entries(scene.assets).map(([id, asset]) => [id, { ...asset, blob: realBlob }])) };
    const projected = measurePosterSnapshotBudget(scene), actual = measurePosterSnapshotBudget(snapshot), encoded = encodeSValue(snapshot as unknown as SValue);
    expect(projected).toEqual(actual); expect(projected.byteLength).toBe(encoded.length); expect(projected.fits).toBe(true);
    expect(() => decodeSValue(encoded, { limits: { maxValues: projected.valueCount } })).not.toThrow();
    expect(() => decodeSValue(encoded, { limits: { maxValues: projected.valueCount - 1 } })).toThrow(/value count/);
  });
  it('rejects path-heavy documents at the decoder token bound even when encoded bytes are small', () => {
    const below = populated(200, 2, 'path'), budget = measurePosterSnapshotBudget(below);
    expect(budget.byteLength).toBeLessThan(POSTER_HOST_SNAPSHOT_BYTES); expect(budget.valueCount).toBeLessThan(1_000_000);
    const above = populated(250, 2, 'path'); assertPosterScene(above);
    expect(() => assertPosterSnapshotFitsHost(above)).toThrow(/解码值预算/);
    const before = clonePoster(above); expect(() => applyOperations(above, [])).toThrow(/解码值预算/); expect(above).toEqual(before);
  });
  it('admits exactly 8 MiB and rejects the next text edit atomically using encoded UTF-8 bytes', () => {
    const scene = populated(300, 2, 'text');
    const texts = Object.values(scene.elements).filter(element => element.type === 'text');
    texts.slice(0, 270).forEach(element => { element.text = '界'.repeat(10000); });
    let remaining = POSTER_HOST_SNAPSHOT_BYTES - measurePosterSnapshotBudget(scene).byteLength, index = 270;
    while (remaining >= 10002) { texts[index++].text = 'x'.repeat(10000); remaining -= 10002; }
    // Empty CBOR text has a one-byte header; the length header adds one byte at
    // 24 and another at 256. Move one character if the remaining size falls in a gap.
    if (remaining === 24 || remaining === 257) { texts[index - 1].text = texts[index - 1].text.slice(1); remaining++; }
    const length = remaining >= 258 ? remaining - 2 : remaining >= 25 ? remaining - 1 : remaining;
    texts[index].text = 'x'.repeat(length);
    expect(measurePosterSnapshotBudget(scene).byteLength).toBe(POSTER_HOST_SNAPSHOT_BYTES);
    expect(() => assertPosterSnapshotFitsHost(scene)).not.toThrow();
    const id = `element-${index}`, before = clonePoster(scene);
    expect(() => applyOperations(scene, [{ type: 'updateText', elementId: id, text: texts[index].text + 'x' }])).toThrow(/字节预算/);
    expect(scene).toEqual(before);
  }, 30000);
});
