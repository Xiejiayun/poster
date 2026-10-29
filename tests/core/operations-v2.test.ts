import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeSValue, encodeSValue, isSBlob } from '@unidocs/svalue-codec';
import type { SValue } from '@unidocs/protocol';
import {
  applyOperations, assertPosterScene, assertPosterSnapshot, BUILTIN_FONTS, clonePoster,
  elementBase, fullCrop, identityTransform, initialPosterSnapshot, measurePosterSnapshotBudget,
  migratePosterSnapshotToV2, readPosterSnapshot, toDraftScene,
  type LegacyElementStylePatch as ElementStylePatch, type LegacyPosterDraftScene as PosterDraftScene, type LegacyPosterElement as PosterElement, type LegacyPosterOperation as PosterOperation,
  type LegacyPosterSchemaVersion as PosterSchemaVersion, type LegacyTextElement as TextElement,
} from '../../packages/doctype-poster/src/index.js';

function mixedScene(version: PosterSchemaVersion = 2): PosterDraftScene {
  const scene = toDraftScene(initialPosterSnapshot(version));
  scene.fonts['noto-regular'] = { ...BUILTIN_FONTS['noto-regular'] };
  scene.assets.photo = { byteLength: 100, mediaType: 'image/png', width: 100, height: 100 };
  const shape: PosterElement = { ...elementBase('矩形', 100, 100), type: 'shape', kind: 'rect', fill: '#123456', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
  const title: TextElement = { ...elementBase('标题', 100, 100), type: 'text', text: '标题', fontId: 'noto-regular', fontSize: 24, fill: '#123456', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top', slot: { key: 'title', label: '标题', state: 'placeholder' } };
  scene.elements = {
    a: shape, b: { ...clonePoster(shape), name: '第二个矩形' }, title,
    body: { ...clonePoster(title), name: '正文' },
    path: { ...elementBase('路径', 100, 100), type: 'path', points: [0, 0, 65536, 100], stroke: '#123456', strokeWidth: 1, fill: 'transparent', closed: false },
    image: { ...elementBase('图片', 100, 100), type: 'image', assetId: 'photo', fit: 'cover', crop: fullCrop() },
  };
  scene.pages['page-1'].childIds = Object.keys(scene.elements);
  return scene;
}
const prime: PosterOperation = { type: 'setBackground', pageId: 'page-1', background: '#ffffff' };
const style = (elementId: string, patch: ElementStylePatch): PosterOperation => ({ type: 'updateStyle', elementId, patch });

describe('versioned operation batches retain per-step validation', () => {
  const invalidSteps: [string, PosterOperation, PosterOperation][] = [
    ['text length', { type: 'updateText', elementId: 'title', text: 'x'.repeat(10001) }, { type: 'updateText', elementId: 'title', text: '修复' }],
    ['shape style', style('a', { fill: 'invalid' }), style('a', { fill: '#123456' })],
    ['font reference', style('title', { fontId: 'missing' }), style('title', { fontId: 'noto-regular' })],
    ['text effect', style('title', { outline: { color: '#123456', width: 65 } }), style('title', { outline: null })],
    ['rescaled path points', style('path', { width: 200 }), style('path', { width: 100 })],
    ['image adjustment', style('image', { adjustments: { brightness: 2, contrast: 0, saturation: 0, grayscale: false } }), style('image', { adjustments: { brightness: 0, contrast: 0, saturation: 0, grayscale: false } })],
    ['transform', { type: 'setTransform', elementId: 'a', transform: [0, 0, 0, 0, 0, 0] }, { type: 'setTransform', elementId: 'a', transform: identityTransform() }],
    ['lock flag', { type: 'setLocked', elementId: 'a', locked: 'false' as unknown as boolean }, { type: 'setLocked', elementId: 'a', locked: false }],
    ['crop ratio', { type: 'setCrop', elementId: 'image', crop: { x: 0, y: 0, width: 0.5, height: 1 } }, { type: 'setCrop', elementId: 'image', crop: fullCrop() }],
    ['page size', { type: 'setPageSize', width: 0, height: 100 }, { type: 'setPageSize', width: 100, height: 100 }],
  ];
  it.each(invalidSteps)('rejects invalid %s before a later repair, leaving the input unchanged', (_name, invalid, repair) => {
    for (const version of [1, 2, 3] as const) {
      const scene = mixedScene(version), before = clonePoster(scene);
      // The first successful operation establishes the private v2 copy before
      // exercising subsequent operations; a final-only check would accept this.
      expect(() => applyOperations(scene, [prime, invalid, repair])).toThrow();
      expect(scene).toEqual(before);
    }
  });

  it('validates the actual edited element when an operation changes its target during execution', () => {
    const scene = mixedScene(), before = clonePoster(scene);
    const changing: Extract<PosterOperation, { type: 'updateStyle' }> = { type: 'updateStyle', elementId: 'title', get patch() {
      changing.elementId = 'body'; return { fontSize: 0 };
    } };
    expect(() => applyOperations(scene, [prime, changing, style('title', { fontSize: 24 })])).toThrow(/fontSize/);
    expect(scene).toEqual(before);
  });

  it('uses the executed branch when an operation changes its discriminator during execution', () => {
    const scene = mixedScene(), before = clonePoster(scene);
    const changing = { type: 'setPageSize', get width() { changing.type = 'setBackground'; return 0; }, height: 100 };
    expect(() => applyOperations(scene, [prime, changing as PosterOperation, { type: 'setPageSize', width: 100, height: 100 }])).toThrow(/pageSize/);
    expect(scene).toEqual(before);
  });

  it('applies only the captured style patch if the caller swaps it while it is being copied', () => {
    const scene = applyOperations(mixedScene(), [{ type: 'groupElements', elementIds: ['a', 'b'], groupId: 'pair' }]), before = clonePoster(scene);
    const changing: Extract<PosterOperation, { type: 'updateStyle' }> = { type: 'updateStyle', elementId: 'pair', patch: {} };
    changing.patch = new Proxy({ opacity: 0.5 }, { ownKeys(target) {
      changing.patch = { childIds: [] } as unknown as ElementStylePatch;
      return Reflect.ownKeys(target);
    } });
    const result = applyOperations(scene, [prime, changing]);
    expect(result.elements.pair).toMatchObject({ opacity: 0.5, childIds: ['a', 'b'] });
    expect(scene).toEqual(before); assertPosterScene(result);
  });

  it('checks the cloned scene before trusting it for incremental validation', () => {
    const scene = mixedScene(); let firstRead = true;
    Object.defineProperty(scene.elements.body, 'opacity', { enumerable: true, get() { if (firstRead) { firstRead = false; return 1; } return 2; } });
    expect(() => applyOperations(scene, [prime, style('body', { opacity: 1 })])).toThrow(/opacity/);
  });

  it('revalidates caller-owned scenes and previously returned results on every call', () => {
    const scene = mixedScene(), result = applyOperations(scene, [prime, style('a', { fill: '#abcdef' })]);
    scene.elements.b.opacity = Number.NaN;
    expect(() => applyOperations(scene, [prime])).toThrow(/opacity/);
    result.pages['page-1'].childIds.pop();
    expect(() => applyOperations(result, [prime])).toThrow(/无父级/);
  });

  it('copies nested input and operation data while adding and validating a built-in font', () => {
    const scene = mixedScene(), before = clonePoster(scene), transform = identityTransform(20, 30);
    const patch: ElementStylePatch = { fontId: 'noto-bold', outline: { color: '#ffffff', width: 3 }, background: { color: '#123456', padding: 2, cornerRadius: 4 } };
    const crop = fullCrop();
    const result = applyOperations(scene, [prime, style('title', patch), { type: 'setTransform', elementId: 'a', transform }, { type: 'setCrop', elementId: 'image', crop }]);
    patch.outline!.width = 64; patch.background!.padding = 100; transform[4] = 900; crop.width = 0.5;
    expect(scene).toEqual(before);
    expect(result.elements.title).toMatchObject({ fontId: 'noto-bold', outline: { width: 3 }, background: { padding: 2 } });
    expect(result.fonts['noto-bold']).toEqual(BUILTIN_FONTS['noto-bold']);
    expect(result.fonts['noto-bold']).not.toBe(BUILTIN_FONTS['noto-bold']);
    expect(result.elements.a.transform[4]).toBe(20);
    expect(result.elements.image).toMatchObject({ crop: fullCrop() });
    (result.elements.path as Extract<PosterElement, { type: 'path' }>).points[0] = 30;
    expect(scene.elements.path).toEqual(before.elements.path);
  });
});

describe('private parent indexes follow topology and live locks', () => {
  it.each([1, 2, 3] as const)('matches individually applied legal operations in v%s across grouping, page copying and deletion', version => {
    const scene = mixedScene(version), before = clonePoster(scene);
    const operations: PosterOperation[] = [prime,
      { type: 'groupElements', elementIds: ['a', 'b'], groupId: 'pair' },
      { type: 'setLocked', elementId: 'pair', locked: true },
      { type: 'setLocked', elementId: 'pair', locked: false },
      { type: 'setTransform', elementId: 'pair', transform: identityTransform(30, 40) },
      { type: 'addElement', pageId: 'page-1', parentId: 'pair', elementId: 'c', element: clonePoster(scene.elements.a) },
      { type: 'setTransform', elementId: 'c', transform: identityTransform(10, 10) },
      { type: 'ungroupElements', elementId: 'pair' },
      { type: 'groupElements', elementIds: ['b', 'c'], groupId: 'second-pair' },
      { type: 'deleteElements', elementIds: ['second-pair', 'b'] },
      { type: 'duplicatePage', pageId: 'page-1', newPageId: 'page-2', elementIdMap: { a: 'a-copy', title: 'title-copy', body: 'body-copy', path: 'path-copy', image: 'image-copy' } },
      { type: 'deletePage', pageId: 'page-1' },
      { type: 'setTransform', elementId: 'a-copy', transform: identityTransform(50, 60) },
      { type: 'updateText', elementId: 'title-copy', text: '复制后的页面' },
    ];
    const batch = applyOperations(scene, operations), separate = operations.reduce((current, op) => applyOperations(current, [op]), scene);
    expect(batch).toEqual(separate); expect(scene).toEqual(before); expect(batch.schemaVersion).toBe(version);
    expect(batch.pageOrder).toEqual(['page-2']); expect(Object.keys(batch.elements)).toHaveLength(5);
  });

  it.each(['direct child', 'new child', 'copied child', 'group transform', 'page deletion'] as const)('honors a new lock for a %s in the same batch', target => {
    const scene = mixedScene(), before = clonePoster(scene);
    const grouped: PosterOperation[] = [prime, { type: 'groupElements', elementIds: ['a', 'b'], groupId: 'pair' }];
    let tail: PosterOperation[];
    if (target === 'new child') tail = [{ type: 'addElement', pageId: 'page-1', parentId: 'pair', elementId: 'c', element: clonePoster(scene.elements.a) }, { type: 'setLocked', elementId: 'pair', locked: true }, style('c', { fill: '#ffffff' })];
    else if (target === 'copied child') tail = [{ type: 'duplicatePage', pageId: 'page-1', newPageId: 'page-2', elementIdMap: { pair: 'pair-copy', a: 'a-copy', b: 'b-copy', title: 'title-copy', body: 'body-copy', path: 'path-copy', image: 'image-copy' } }, { type: 'setLocked', elementId: 'pair-copy', locked: true }, style('a-copy', { fill: '#ffffff' })];
    else if (target === 'group transform') tail = [{ type: 'setLocked', elementId: 'a', locked: true }, { type: 'setTransform', elementId: 'pair', transform: identityTransform(1, 1) }];
    else if (target === 'page deletion') tail = [{ type: 'addPage', pageId: 'page-2' }, { type: 'setLocked', elementId: 'a', locked: true }, { type: 'deletePage', pageId: 'page-1' }];
    else tail = [{ type: 'setLocked', elementId: 'pair', locked: true }, style('a', { fill: '#ffffff' })];
    expect(() => applyOperations(scene, [...grouped, ...tail])).toThrow(/锁定/); expect(scene).toEqual(before);
  });
});

describe('formal encoding boundaries remain independent of incremental validation', () => {
  it('keeps the Host decoder budget at the final result, allowing an oversized draft to be reduced', () => {
    const scene = toDraftScene(initialPosterSnapshot(3));
    for (let index = 0; index < 250; index++) {
      const id = `path-${index}`;
      scene.elements[id] = { ...elementBase(id, 100, 100), type: 'path', points: Array.from({ length: 4000 }, () => 0), stroke: '#123456', strokeWidth: 1, fill: 'transparent', closed: false };
      scene.pages['page-1'].childIds.push(id);
    }
    const before = clonePoster(scene); assertPosterScene(scene);
    expect(() => applyOperations(scene, [])).toThrow(/解码值预算/);
    const result = applyOperations(scene, [prime, { type: 'deleteElements', elementIds: Array.from({ length: 50 }, (_, index) => `path-${index}`) }]);
    expect(measurePosterSnapshotBudget(result).fits).toBe(true);
    expect(Object.keys(result.elements)).toHaveLength(200); expect(scene).toEqual(before);
  });

  it('preserves real SDK blobs while a formal snapshot is edited through its draft scene', () => {
    const original = migratePosterSnapshotToV2(readPosterSnapshot(decodeSValue(readFileSync(new URL('../fixtures/v1/formal-v1.svalue', import.meta.url)))));
    const before = clonePoster(original), title = Object.entries(original.elements).find(([, e]) => e.type === 'text')![0];
    const draft = toDraftScene(original), pageId = draft.pageOrder[0];
    const changed = applyOperations(draft, [{ type: 'setBackground', pageId, background: '#ffffff' }, { type: 'updateText', elementId: title, text: '保留正式素材' }]);
    const snapshot = { ...changed, assets: clonePoster(original.assets) };
    assertPosterSnapshot(snapshot);
    const decoded = readPosterSnapshot(decodeSValue(encodeSValue(snapshot as unknown as SValue)));
    expect(decoded).toEqual(snapshot); expect(original).toEqual(before);
    expect(Object.keys(snapshot.assets).length).toBeGreaterThan(0);
    for (const [id, asset] of Object.entries(snapshot.assets)) {
      expect(isSBlob(asset.blob)).toBe(true); expect(asset.blob).toBe(original.assets[id].blob); expect(isSBlob(decoded.assets[id].blob)).toBe(true);
    }
  });
});
