import { describe, expect, it } from 'vitest';
import { createSBlob } from '@unidocs/svalue-codec';
import { clonePoster, FONT_EMBEDDING_POLICY_VERSION, initialPosterScene, type DraftFontSource, type PosterSnapshotV4 } from '../../packages/doctype-poster/src/model.js';
import { collectResourceEntries, collectResourceReferences, measureRetainedResourceBudget, remapResourceReferences } from '../../packages/doctype-poster/src/resources.js';
import { assertPosterScene, assertPosterSnapshot } from '../../packages/doctype-poster/src/validation.js';
import { richScene } from './v4-test-support.js';
const fontSource = (byteLength = 3): DraftFontSource => ({ byteLength, digest: 'a'.repeat(64), mediaType: 'font/ttf', embedding: { fsType: 0, policyVersion: FONT_EMBEDDING_POLICY_VERSION } });
function resources() {
  const scene = richScene(); scene.fontSources.source = fontSource();
  scene.fonts.user = { kind: 'user', sourceId: 'source', family: 'Example', postscriptName: 'Example-Regular', weight: 400, style: 'normal' };
  scene.assets.photo = { byteLength: 2, width: 1, height: 1, mediaType: 'image/png' };
  const text = scene.elements.text; if (text.type !== 'text') throw new Error('test setup'); text.defaultStyle.fontId = 'user'; text.hidden = true;
  return scene;
}
describe('v4 images and fonts share immutable retained resource ownership', () => {
  it('collects declared orphan resources and referenced hidden/default fonts separately', () => {
    const scene = resources();
    expect(collectResourceEntries(scene).map(({ id, kind }) => [kind, id])).toEqual([['image', 'photo'], ['font', 'source']]);
    expect(collectResourceReferences(scene)).toEqual({ imageIds: [], fontIds: ['noto-regular', 'user'], fontSourceIds: ['source'] });
    const blob = createSBlob('b'.repeat(64));
    const snapshot: PosterSnapshotV4 = { ...scene, assets: { photo: { ...scene.assets.photo!, blob } }, fontSources: { source: { ...scene.fontSources.source!, blob } } };
    assertPosterSnapshot(snapshot); expect(collectResourceEntries(snapshot).every(entry => entry.metadata.blob === blob)).toBe(true);
  });
  it('remaps image, font and source IDs without aliases, collisions or builtin renaming', () => {
    const scene = resources(), before = clonePoster(scene), renamed = remapResourceReferences(scene, { imageIds: { photo: 'picture' }, fontIds: { user: 'user-new' }, fontSourceIds: { source: 'source-new' } });
    expect(renamed.fonts['user-new']).toMatchObject({ sourceId: 'source-new' }); expect(renamed.elements.text).toMatchObject({ defaultStyle: { fontId: 'user-new' } });
    expect(renamed.fontSources).toHaveProperty('source-new'); expect(renamed.assets).toHaveProperty('picture'); expect(scene).toEqual(before);
    expect(() => remapResourceReferences(scene, { imageIds: { photo: 'source' } })).toThrow(/不相交/);
    expect(() => remapResourceReferences(scene, { fontIds: { 'noto-regular': 'renamed' } })).toThrow(/内置字体/);
    scene.assets.other = { ...scene.assets.photo! }; expect(() => remapResourceReferences(scene, { imageIds: { photo: 'other' } })).toThrow(/冲突/);
  });
  it('deduplicates all retained declarations by exact metadata and bytes, rejecting reused IDs', () => {
    const scene = resources(), bytes = { photo: new Uint8Array([1, 2]), source: new Uint8Array([3, 4, 5]) };
    const result = measureRetainedResourceBudget([{ scene, assets: bytes }, { scene: clonePoster(scene), assets: { photo: bytes.photo.slice(), source: bytes.source.slice() } }]);
    expect(result).toMatchObject({ totalBytes: 5, imageBytes: 2, fontBytes: 3, imageCount: 1, fontSourceCount: 1 });
    expect(() => measureRetainedResourceBudget([{ scene, assets: bytes }, { scene, assets: { ...bytes, source: new Uint8Array([3, 4, 6]) } }])).toThrow(/字节冲突/);
    const otherKind = initialPosterScene(4); otherKind.assets.source = { ...scene.assets.photo!, byteLength: 3 };
    expect(() => measureRetainedResourceBudget([{ scene, assets: bytes }, { scene: otherKind, assets: { source: bytes.source } }])).toThrow(/类型/);
    const conflicting = clonePoster(scene); conflicting.fontSources.source!.digest = 'c'.repeat(64);
    expect(() => measureRetainedResourceBudget([{ scene, assets: bytes }, { scene: conflicting, assets: bytes }])).toThrow(/元数据/);
    expect(() => measureRetainedResourceBudget([{ scene, assets: { photo: bytes.photo } }])).toThrow(/缺失/);
  });
  it('keeps the existing 6 MiB combined budget across independent retained roots', () => {
    const first = initialPosterScene(4), second = initialPosterScene(4), length = 3 * 1024 * 1024;
    first.fontSources.a = fontSource(length); second.fontSources.b = fontSource(length + 1);
    assertPosterScene(first); assertPosterScene(second);
    expect(() => measureRetainedResourceBudget([{ scene: first, assets: { a: new Uint8Array(length) } }, { scene: second, assets: { b: new Uint8Array(length + 1) } }])).toThrow(/6 MiB/);
  });
});
