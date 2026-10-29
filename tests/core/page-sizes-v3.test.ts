import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { decodeSValue, encodeSValue, isSBlob } from '@unidocs/svalue-codec';
import type { SValue } from '@unidocs/protocol';
import { describe, expect, it } from 'vitest';
import {
  applyOperations, assertPosterScene, assertPosterSceneV1, assertPosterSceneV2, assertPosterSnapshot,
  BUILTIN_FONTS_V2, checkPosterDocument, clonePoster, createPosterPage, effectivePageSize,
  elementBase, initialPosterScene, initialPosterSnapshot, migratePosterScene, migratePosterSceneToV2,
  migratePosterSceneToV3, migratePosterSnapshotToV2, migratePosterSnapshotToV3, POSTER_LIMITS_V2,
  posterLocationSchemaV2, posterOperationSchemaV2, posterSnapshotSchemaV2, posterSnapshotSchemaForVersion, posterElementSchemaV3 as posterElementSchema,
  posterOperationSchemaForVersion, posterLocationSchemaForVersion, posterLimitsForVersion, builtinFontsForVersion,
  importNativePoster, exportNativePoster, readPosterSnapshot, toDraftScene, worldTransform,
  BADGE_COMPONENTS, TEXT_COMPOSITIONS, VECTOR_ICONS, POSTER_TEMPLATES,
  createBadgeComponent, createTextComposition, createVectorIcon, instantiateTemplate, BUILTIN_FONTS, measurePosterSnapshotBudget, POSTER_HOST_SNAPSHOT_BYTES,
  type LocalAssetBytes, type LegacyPosterDraftScene as PosterDraftScene, type PosterDraftSceneV3, type LegacyPosterOperation as PosterOperation, type LegacyPosterSchemaVersion as PosterSchemaVersion,
} from '../../packages/doctype-poster/src/index.js';

const fixed = (path: string) => readFileSync(new URL(`../fixtures/v2/${path}`, import.meta.url));
const fixedJson = (path: string) => JSON.parse(fixed(path).toString('utf8'));
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function expectExactAssetBytes(actual: LocalAssetBytes, expected: LocalAssetBytes): void {
  expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort());
  // Compare every byte natively; generic deep equality walks hundreds of
  // thousands of indexed properties and can exhaust the test's time budget.
  for (const id of Object.keys(expected)) {
    expect(actual[id], id).toBeInstanceOf(Uint8Array);
    expect(Buffer.compare(actual[id], expected[id]), id).toBe(0);
  }
}
const shape = (name = '矩形') => ({ ...elementBase(name, 100, 80, 20, 30), type: 'shape' as const,
  kind: 'rect' as const, fill: '#abcdef', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 });
function mixed(): PosterDraftSceneV3 {
  return applyOperations(initialPosterScene(3), [
    { type: 'setPageSize', width: 1200, height: 1600 },
    { type: 'addElement', pageId: 'page-1', elementId: 'one', element: shape('竖页元素') },
    { type: 'addPage', pageId: 'square', size: { width: 1200, height: 1200 } },
    { type: 'addElement', pageId: 'square', elementId: 'two', element: shape('方页元素') },
    { type: 'addPage', pageId: 'landscape', size: { width: 1600, height: 900 } },
    { type: 'addElement', pageId: 'landscape', elementId: 'three', element: shape('横页元素') },
  ]) as PosterDraftSceneV3;
}
function withoutV3Size(scene: PosterDraftSceneV3, version: 1 | 2): PosterDraftScene {
  return { ...clonePoster(scene), schemaVersion: version,
    pages: Object.fromEntries(Object.entries(scene.pages).map(([id, { size: _size, ...page }]) => [id, page])) };
}

describe('fixed M2 contract and versioned page shapes', () => {
  it('pins every original v2 payload and the exact immutable contract/initial state', () => {
    const manifest = fixedJson('manifest.json') as { files: { path: string; byteLength: number; sha256: string }[] };
    for (const entry of manifest.files) { const bytes = fixed(entry.path); expect(bytes.length).toBe(entry.byteLength); expect(digest(bytes)).toBe(entry.sha256); }
    expect(posterSnapshotSchemaV2).toEqual(fixedJson('contracts/snapshot.json'));
    expect(posterOperationSchemaV2).toEqual(fixedJson('contracts/operations.json'));
    expect(posterLocationSchemaV2).toEqual(fixedJson('contracts/location.json'));
    expect(POSTER_LIMITS_V2).toEqual(fixedJson('contracts/limits.json'));
    expect(BUILTIN_FONTS_V2).toEqual(fixedJson('contracts/fonts.json'));
    expect(posterElementSchema).toEqual(fixedJson('contracts/snapshot.json').properties.elements.additionalProperties);
    expect(initialPosterSnapshot(2)).toEqual(decodeSValue(fixed('initial-v2.svalue')));
  });
  it.each([1, 2, 3] as const)('constructs strict version %i pages without mutable aliases', version => {
    const size = { width: 800, height: 600 }, childIds = ['first'];
    const page = createPosterPage(version, { name: '页面', background: '#ffffff', childIds, size });
    size.width = 900; childIds.push('later'); expect(page.childIds).toEqual(['first']);
    if ('size' in page) expect(page.size).toEqual({ width: 800, height: 600 });
    else expect(Object.keys(page).sort()).toEqual(['background', 'childIds', 'name']);
    const scene = initialPosterScene(version); assertPosterScene(scene);
    const actual = effectivePageSize(scene, 'page-1'); (actual as { width: number }).width = 64;
    expect(effectivePageSize(scene, 'page-1').width).toBe(1080);
    expect(() => effectivePageSize(scene, 'missing')).toThrow(/页面不存在/);
  });
  it('constructs explicit v3 and rejects absent, inherited, extra, invalid and future sizes', () => {
    expect(initialPosterScene(3).schemaVersion).toBe(3);
    for (const bad of [undefined, null, { width: 100 }, { width: 100, height: 100, extra: 1 },
      { width: 63, height: 100 }, { width: 100.5, height: 100 }, { width: NaN, height: 100 },
      { width: Infinity, height: 100 }, { width: 4097, height: 100 }, { width: 4096, height: 4096 }]) {
      const scene = initialPosterScene(3); (scene.pages['page-1'] as unknown as { size: unknown }).size = bad;
      expect(() => assertPosterScene(scene)).toThrow(); expect(() => effectivePageSize(scene, 'page-1')).toThrow();
    }
    const missing = initialPosterScene(3); delete (missing.pages['page-1'] as Partial<typeof missing.pages['page-1']>).size;
    expect(() => assertPosterScene(missing)).toThrow(/缺少 size/);
    for (const version of [1, 2] as const) {
      const scene = initialPosterScene(version); Object.assign(scene.pages['page-1'], { size: scene.pageSize });
      expect(() => assertPosterScene(scene)).toThrow(/未知字段 size/);
    }
    expect(() => assertPosterSceneV1(initialPosterScene(2))).toThrow(/schemaVersion/);
    expect(() => assertPosterSceneV2(initialPosterScene(1))).toThrow(/schemaVersion/);
    const future = { ...initialPosterScene(3), schemaVersion: 5 };
    expect(() => assertPosterScene(future)).toThrow(/schemaVersion/);
    expect(() => effectivePageSize(future as PosterDraftScene, 'page-1')).toThrow(/版本/);
    for (const selector of [posterLimitsForVersion, builtinFontsForVersion, posterSnapshotSchemaForVersion, posterOperationSchemaForVersion, posterLocationSchemaForVersion]) expect(() => selector(5 as PosterSchemaVersion)).toThrow(/版本/);
  });
});

describe('explicit v3 migration preserves fixed content and SBlob identities', () => {
  it.each(['initial-v2.svalue', 'history-v2.svalue', 'formal-v2.svalue', 'eighteen-pages-v2.svalue'])('migrates %s by adding only version and page sizes', path => {
    const source = readPosterSnapshot(decodeSValue(fixed(path))), before = clonePoster(source);
    const next = migratePosterSnapshotToV3(source);
    expect(next.schemaVersion).toBe(3); expect(source).toEqual(before);
    expect(withoutV3Size(toDraftScene(next) as PosterDraftSceneV3, 2)).toEqual(toDraftScene(source));
    for (const pageId of next.pageOrder) expect(effectivePageSize(next, pageId)).toEqual(source.pageSize);
    for (const [id, asset] of Object.entries(next.assets)) { expect(asset.blob).toBe(source.assets[id].blob); expect(isSBlob(asset.blob)).toBe(true); }
    expect(decodeSValue(encodeSValue(next as unknown as SValue))).toEqual(next);
    expect(migratePosterSceneToV3(toDraftScene(source))).toEqual(toDraftScene(next));
    expect(migratePosterSnapshotToV3(next)).toEqual(next);
    expect(() => migratePosterSceneToV2(toDraftScene(next))).toThrow(/降级/);
    expect(() => migratePosterSnapshotToV2(next)).toThrow(/降级/);
  });
  it('preserves fixed v1 pages and rejects every downgrade without touching the source', () => {
    const original = readPosterSnapshot(decodeSValue(readFileSync(new URL('../fixtures/v1/formal-v1.svalue', import.meta.url))));
    const next = migratePosterSnapshotToV3(original);
    expect(withoutV3Size(toDraftScene(next) as PosterDraftSceneV3, 1)).toEqual(toDraftScene(original));
    const source = mixed(), before = clonePoster(source);
    for (const target of [1, 2] as const) expect(() => migratePosterScene(source, target)).toThrow(/旧版|降级/);
    expect(source).toEqual(before); expect(migratePosterScene(source, 3)).toEqual(source);
  });
  it('rejects a migration whose added page fields exceed the formal budget without removing content', () => {
    const scene = initialPosterScene(2); scene.fonts = { 'noto-regular': { ...BUILTIN_FONTS['noto-regular'] } };
    for (let index = 0; index < 300; index++) {
      const id = `text-${index}`; scene.pages['page-1'].childIds.push(id);
      scene.elements[id] = { ...elementBase(id, 100, 100), type: 'text', text: index < 270 ? '界'.repeat(10000) : '',
        fontId: 'noto-regular', fontSize: 24, fill: '#123456', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' };
    }
    const texts = Object.values(scene.elements).filter(element => element.type === 'text');
    let remaining = POSTER_HOST_SNAPSHOT_BYTES - measurePosterSnapshotBudget(scene).byteLength, index = 270;
    while (remaining >= 10002) { texts[index++].text = 'x'.repeat(10000); remaining -= 10002; }
    if (remaining === 24 || remaining === 257) { texts[index - 1].text = texts[index - 1].text.slice(1); remaining++; }
    texts[index].text = 'x'.repeat(remaining >= 258 ? remaining - 2 : remaining >= 25 ? remaining - 1 : remaining);
    expect(measurePosterSnapshotBudget(scene).byteLength).toBe(POSTER_HOST_SNAPSHOT_BYTES);
    const before = clonePoster(scene);
    expect(() => migratePosterSceneToV3(scene)).toThrow(/字节预算/); expect(scene).toEqual(before);
  });
  it.each(['native-v2.poster', 'formal-a-v2.poster', 'component-v2.poster', 'eighteen-pages-v2.poster'])('imports fixed %s with exact original assets', async name => {
    const raw = fixed(name), source = await importNativePoster(raw), upgraded = await importNativePoster(raw, { targetVersion: 3 });
    expect(source.scene.schemaVersion).toBe(2); expect(upgraded.scene).toEqual(migratePosterSceneToV3(source.scene));
    expectExactAssetBytes(upgraded.assets, source.assets);
    const again = await importNativePoster(await exportNativePoster(upgraded.scene, upgraded.assets));
    expect(Object.keys(again).sort()).toEqual(Object.keys(upgraded).sort());
    expect(again.scene).toEqual(upgraded.scene); expectExactAssetBytes(again.assets, upgraded.assets);
    for (const targetVersion of [1, 2] as const) await expect(importNativePoster(await exportNativePoster(upgraded.scene, upgraded.assets), { targetVersion })).rejects.toThrow(/旧版|降级/);
  });
});

describe('independent default and page resize operations', () => {
  it('changes only the new-page default and copies exact source sizes when duplicating', () => {
    const before = mixed(), updated = applyOperations(before, [{ type: 'setDefaultPageSize', width: 800, height: 600 }]) as PosterDraftSceneV3;
    expect(updated.pages).toEqual(before.pages); expect(updated.elements).toEqual(before.elements);
    const next = applyOperations(updated, [{ type: 'addPage', pageId: 'default' },
      { type: 'duplicatePage', pageId: 'landscape', newPageId: 'copy', elementIdMap: { three: 'three-copy' } }]) as PosterDraftSceneV3;
    expect(next.pages.default.size).toEqual({ width: 800, height: 600 }); expect(next.pages.copy.size).toEqual({ width: 1600, height: 900 });
    next.pages.default.size.width = 900; next.pages.copy.size.width = 900;
    expect(next.pageSize.width).toBe(800); expect(next.pages.landscape.size.width).toBe(1600);
  });
  it('none changes selected boards only, including locked trees', () => {
    const source = mixed(); source.elements.one.locked = true; const before = clonePoster(source);
    const next = applyOperations(source, [{ type: 'resizePages', pageIds: ['page-1', 'square'], width: 1600, height: 900, fit: 'none' }]) as PosterDraftSceneV3;
    expect(next.elements).toEqual(before.elements); expect(next.pageSize).toEqual(before.pageSize);
    expect(next.pages.landscape).toEqual(before.pages.landscape); expect(next.pages['page-1'].size).toEqual({ width: 1600, height: 900 }); expect(source).toEqual(before);
  });
  it('contain transforms roots once with per-page proportions and leaves nested local transforms exact', () => {
    const source = applyOperations(mixed(), [{ type: 'groupElements', elementIds: ['one'], groupId: 'group' }]) as PosterDraftSceneV3;
    const before = clonePoster(source), childTransform = worldTransform(source, 'one');
    const next = applyOperations(source, [{ type: 'resizePages', pageIds: ['page-1', 'square'], width: 1200, height: 1200, fit: 'contain' }]) as PosterDraftSceneV3;
    expect(next.elements.one.transform).toEqual(before.elements.one.transform);
    expect(worldTransform(next, 'one')).toEqual([childTransform[0] * .75, childTransform[1] * .75, childTransform[2] * .75, childTransform[3] * .75, childTransform[4] * .75 + 150, childTransform[5] * .75]);
    expect(next.elements.two).toEqual(before.elements.two); expect(next.pages.landscape).toEqual(before.pages.landscape); expect(next.pageSize).toEqual(before.pageSize);
  });
  it.each(['one', 'group'])('rejects indirect movement of a locked %s and permits an identity contain', id => {
    const source = applyOperations(mixed(), [{ type: 'groupElements', elementIds: ['one'], groupId: 'group' }, { type: 'setLocked', elementId: id, locked: true }]) as PosterDraftSceneV3;
    const before = clonePoster(source);
    expect(() => applyOperations(source, [{ type: 'resizePages', pageIds: ['square', 'page-1'], width: 1600, height: 900, fit: 'contain' }])).toThrow(/锁定/);
    expect(source).toEqual(before);
    expect(applyOperations(source, [{ type: 'resizePages', pageIds: ['page-1'], width: 1200, height: 1600, fit: 'contain' }])).toEqual(before);
  });
  it.each([[], ['page-1', 'page-1'], ['missing']].map(pageIds => ({ pageIds })))('rejects invalid page selection $pageIds atomically', ({ pageIds }) => {
    const source = mixed(), before = clonePoster(source);
    expect(() => applyOperations(source, [{ type: 'resizePages', pageIds, width: 800, height: 600, fit: 'none' }])).toThrow(); expect(source).toEqual(before);
  });
  it.each([1, 2] as const)('does not open v3 operations or addPage fields to frozen v%i', version => {
    const source = initialPosterScene(version);
    const operations: PosterOperation[] = [{ type: 'setDefaultPageSize', width: 800, height: 600 },
      { type: 'resizePages', pageIds: ['page-1'], width: 800, height: 600, fit: 'none' },
      { type: 'addPage', pageId: 'new', size: { width: 800, height: 600 } }];
    for (const operation of operations) expect(() => applyOperations(source, [operation])).toThrow(/v3/);
  });
  it.each([1, 2, 3] as const)('preserves legacy nonuniform global resizing for v%i', version => {
    const source = applyOperations(initialPosterScene(version), [{ type: 'setPageSize', width: 1000, height: 1000 },
      { type: 'addElement', pageId: 'page-1', elementId: 'one', element: shape() }]);
    const next = applyOperations(source, [{ type: 'setPageSize', width: 800, height: 400, scaleContent: true }]);
    expect(next.elements.one.transform).toEqual([.8, 0, 0, .4, 16, 12]); expect(effectivePageSize(next, 'page-1')).toEqual({ width: 800, height: 400 });
  });
  it('uses each prior effective size for legacy global resizing of mixed v3 pages', () => {
    const source = mixed(), next = applyOperations(source, [{ type: 'setPageSize', width: 1200, height: 1200, scaleContent: true }]);
    expect(next.elements.one.transform).toEqual([1, 0, 0, .75, 20, 22.5]); expect(next.elements.two.transform).toEqual(source.elements.two.transform);
    expect(next.elements.three.transform).toEqual([.75, 0, 0, 4 / 3, 15, 40]);
    for (const id of next.pageOrder) expect(effectivePageSize(next, id)).toEqual({ width: 1200, height: 1200 });
  });
  it('checks geometry against actual page bounds even after changing the default', () => {
    const source = mixed(); source.elements.two.transform[4] = 1190;
    const next = applyOperations(source, [{ type: 'setDefaultPageSize', width: 4096, height: 1000 }]);
    expect(checkPosterDocument(next).filter(finding => finding.code === 'outside-page').map(finding => finding.elementId)).toEqual(['two']);
  });
});

describe('all template factories construct complete versioned pages', () => {
  it.each([1, 2, 3] as const)('keeps every template, composition, badge and icon valid in v%i', version => {
    for (const entry of POSTER_TEMPLATES) {
      let serial = 0;
      const scene = instantiateTemplate(entry.id, { targetVersion: version, idFactory: prefix => `${prefix}-${++serial}` });
      assertPosterScene(scene); expect(scene.schemaVersion).toBe(version);
      for (const id of scene.pageOrder) expect(effectivePageSize(scene, id)).toEqual({ width: entry.width, height: entry.height });
      if (version === 3) {
        serial = 0; const old = instantiateTemplate(entry.id, { targetVersion: 2, idFactory: prefix => `${prefix}-${++serial}` });
        expect(withoutV3Size(scene as PosterDraftSceneV3, 2)).toEqual(old);
      }
    }
    for (const [entries, factory] of [[TEXT_COMPOSITIONS, createTextComposition], [BADGE_COMPONENTS, createBadgeComponent], [VECTOR_ICONS, createVectorIcon]] as const) {
      for (const entry of entries) { const scene = factory(entry.id, version); assertPosterScene(scene); expect(scene.schemaVersion).toBe(version); for (const id of scene.pageOrder) expect(effectivePageSize(scene, id)).toEqual(scene.pageSize); }
    }
  });
});
