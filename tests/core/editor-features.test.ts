import { describe, expect, it, vi } from 'vitest';
import { createSBlob, isSBlob } from '@unidocs/svalue-codec';
import {
  applyOperations, assertPosterScene, clonePoster, createPosterAgentKind, elementBase,
  exportNativePoster, fullCrop, importNativePoster, initialPosterSnapshot, materializePosterSnapshot,
  pageElementIds, pageIdOf, POSTER_ELEMENTS, POSTER_LIMITS, toDraftScene, worldTransform,
  type LegacyPosterDraftScene as PosterDraftScene, type LegacyPosterOperation as PosterOperation, type LegacyShapeElement as ShapeElement,
} from '../../packages/doctype-poster/src/index.js';

function shape(name = '形状'): ShapeElement {
  return { ...elementBase(name, 100, 100, 20, 40), type: 'shape', kind: 'rect', fill: '#6633aa', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
}
function twoPages(): PosterDraftScene {
  return applyOperations(initialPosterSnapshot(3), [
    { type: 'addElement', pageId: 'page-1', elementId: 'a', element: shape('第一页元素') },
    { type: 'addPage', pageId: 'page-2', name: '第二页', background: '#abcdef' },
    { type: 'addElement', pageId: 'page-2', elementId: 'b', element: shape('第二页元素') },
  ]);
}
function withGroupAndImage(): PosterDraftScene {
  return applyOperations(twoPages(), [
    { type: 'addElement', pageId: 'page-1', elementId: 'photo', element: { ...elementBase('图片', 100, 100), type: 'image', assetId: null, crop: fullCrop(), fit: 'contain', slot: { key: 'photo', state: 'placeholder', label: '图片' } } },
    { type: 'replaceImage', elementId: 'photo', assetId: 'shared-asset', asset: { mediaType: 'image/png', byteLength: 4, width: 100, height: 100 }, fit: 'contain' },
    { type: 'groupElements', elementIds: ['a', 'photo'], groupId: 'group' },
  ]);
}
function duplicate(scene: PosterDraftScene): PosterDraftScene {
  return applyOperations(scene, [{ type: 'duplicatePage', pageId: 'page-1', newPageId: 'page-copy', elementIdMap: { group: 'group-copy', a: 'a-copy', photo: 'photo-copy' } }]);
}

describe('Multi-page document editing', () => {
  it('adds, reorders and renames pages without altering other pages or source snapshots', () => {
    const original = twoPages(), before = clonePoster(original);
    const next = applyOperations(original, [
      { type: 'addPage', pageId: 'page-3', afterPageId: 'page-1' },
      { type: 'reorderPages', pageIds: ['page-2', 'page-3', 'page-1'] },
      { type: 'renamePage', pageId: 'page-2', name: '封面' },
    ]);
    expect(next.pageOrder).toEqual(['page-2', 'page-3', 'page-1']);
    expect(next.pages['page-2']).toEqual({ ...original.pages['page-2'], name: '封面' });
    expect(next.elements).toEqual(original.elements);
    expect(original).toEqual(before);
    expect(() => applyOperations(original, [{ type: 'reorderPages', pageIds: ['page-1'] }])).toThrow(/全部页面/);
  });

  it('duplicates nested elements with explicit independent IDs while sharing image assets', () => {
    const original = withGroupAndImage(), before = clonePoster(original), next = duplicate(original);
    expect(next.pageOrder).toEqual(['page-1', 'page-copy', 'page-2']);
    expect(pageElementIds(next, 'page-copy')).toEqual(['group-copy', 'a-copy', 'photo-copy']);
    expect(pageIdOf(next, 'photo-copy')).toBe('page-copy');
    expect(next.assets).toEqual(original.assets);
    expect(next.elements['photo-copy']).toEqual(original.elements.photo);
    expect(next.elements['group-copy']).toMatchObject({ childIds: ['a-copy', 'photo-copy'] });
    const edited = applyOperations(next, [{ type: 'updateStyle', elementId: 'a-copy', patch: { fill: '#abcdef' } }]);
    expect(edited.elements.a).toEqual(original.elements.a);
    expect(original).toEqual(before);
  });

  it('rejects incomplete, colliding and reused duplication IDs atomically', () => {
    const original = withGroupAndImage(), before = clonePoster(original);
    const invalidMaps: Record<string, string>[] = [
      { group: 'group-copy', a: 'a-copy' },
      { group: 'duplicate', a: 'duplicate', photo: 'photo-copy' },
      { group: 'group-copy', a: 'a', photo: 'photo-copy' },
      { group: 'group-copy', a: 'page-copy', photo: 'photo-copy' },
    ];
    for (const elementIdMap of invalidMaps) expect(() => applyOperations(original, [{ type: 'duplicatePage', pageId: 'page-1', newPageId: 'page-copy', elementIdMap }])).toThrow();
    expect(original).toEqual(before);
  });

  it('deletes a complete page tree and retains assets still referenced from another page', () => {
    const original = duplicate(withGroupAndImage());
    const deleted = applyOperations(original, [{ type: 'deletePage', pageId: 'page-1' }]);
    expect(deleted.elements.a).toBeUndefined(); expect(deleted.elements.group).toBeUndefined();
    expect(deleted.assets).toEqual(original.assets);
    const cleared = applyOperations(deleted, [{ type: 'deletePage', pageId: 'page-copy' }]);
    expect(cleared.assets).toEqual({}); expect(cleared.pageOrder).toEqual(['page-2']);
    expect(() => applyOperations(cleared, [{ type: 'deletePage', pageId: 'page-2' }])).toThrow(/最后一页/);
  });

  it('preserves locks across duplication and refuses deleting or scaling a page with a locked descendant', () => {
    const original = applyOperations(withGroupAndImage(), [{ type: 'setLocked', elementId: 'photo', locked: true }]);
    expect(duplicate(original).elements['photo-copy']!.locked).toBe(true);
    expect(() => applyOperations(original, [{ type: 'deletePage', pageId: 'page-1' }])).toThrow(/锁定/);
    expect(() => applyOperations(original, [{ type: 'setPageSize', width: 540, height: 720, scaleContent: true }])).toThrow(/锁定/);
  });

  it('scales root transforms on every page exactly once and retains group-local coordinates', () => {
    const original = withGroupAndImage();
    const next = applyOperations(original, [{ type: 'setPageSize', width: 540, height: 720, scaleContent: true }]);
    expect(next.elements.a!.transform).toEqual(original.elements.a!.transform);
    for (const id of ['a', 'photo', 'b']) expect(worldTransform(next, id)).toEqual(worldTransform(original, id).map(n => n * .5));
  });

  it('enforces page budgets and disallows cross-page parent references and ownership', () => {
    let scene = twoPages();
    for (let i = 3; i <= POSTER_LIMITS.pages; i++) scene = applyOperations(scene, [{ type: 'addPage', pageId: `page-${i}` }]);
    expect(() => applyOperations(scene, [{ type: 'addPage', pageId: 'overflow' }])).toThrow(/ID 列表/);
    expect(scene.pageOrder).toHaveLength(POSTER_LIMITS.pages);
    const grouped = withGroupAndImage();
    expect(() => applyOperations(grouped, [{ type: 'addElement', pageId: 'page-2', parentId: 'group', elementId: 'cross', element: shape() }])).toThrow(/指定页面/);
    const invalid = clonePoster(grouped); invalid.pages['page-2']!.childIds.push('photo');
    expect(() => assertPosterScene(invalid)).toThrow(/恰有一个父级/);
  });

  it('round-trips multiple pages and new styles through native export and branded Host snapshots', async () => {
    const scene = applyOperations(duplicate(withGroupAndImage()), [
      { type: 'updateStyle', elementId: 'photo-copy', patch: { adjustments: { brightness: .2, contrast: 20, saturation: -.3, grayscale: false } } },
      { type: 'updateStyle', elementId: 'a-copy', patch: { kind: 'star', shadow: { color: '#00000080', blur: 10, offsetX: 2, offsetY: 3 } } },
    ]);
    const bytes = { 'shared-asset': new Uint8Array([137, 80, 78, 71]) }, store = vi.fn(async () => createSBlob('a'.repeat(64)));
    const snapshot = await materializePosterSnapshot(scene, bytes, store);
    expect(store).toHaveBeenCalledOnce(); expect(isSBlob(snapshot.assets['shared-asset']!.blob)).toBe(true);
    expect(toDraftScene(snapshot)).toEqual(scene);
    expect(await importNativePoster(await exportNativePoster(scene, bytes))).toEqual({ scene, assets: bytes });
  });

  it('returns separate stable Agent locations for edits on different pages', async () => {
    const before = { ...twoPages(), assets: {} };
    const kind = createPosterAgentKind({ makeSBlob: vi.fn(), openSBlob: vi.fn() }, 3);
    const after = await kind.documentType.apply([{ kind: 'apply_operations', operations: [
      { type: 'updateStyle', elementId: 'a', patch: { fill: '#123456' } },
      { type: 'updateStyle', elementId: 'b', patch: { kind: 'triangle' } },
    ] }], before);
    expect(await kind.locateResult(before, after, 0)).toEqual([
      { documentContractIdx: 0, locationType: POSTER_ELEMENTS, payload: { pageId: 'page-1', elementIds: ['a'] } },
      { documentContractIdx: 0, locationType: POSTER_ELEMENTS, payload: { pageId: 'page-2', elementIds: ['b'] } },
    ]);
  });
});

describe('Extended element styles', () => {
  it('keeps legacy fields optional and supports independent text decoration and shadow reset', () => {
    const original = applyOperations(twoPages(), [{ type: 'addElement', pageId: 'page-1', elementId: 'title', element: {
      ...elementBase('标题', 300, 100), type: 'text', text: '多页设计', fontId: 'noto-bold', fontSize: 40,
      fill: '#223344', lineHeight: 1.2, letterSpacing: 0, align: 'center', verticalAlign: 'middle',
    } }]);
    expect(original.elements.title).not.toHaveProperty('italic');
    const styled = applyOperations(original, [{ type: 'updateStyle', elementId: 'title', patch: { italic: true, underline: true, strikethrough: false, shadow: { color: '#123456', blur: 8, offsetX: 3, offsetY: 5 } } }]);
    expect(styled.elements.title).toMatchObject({ italic: true, underline: true, strikethrough: false });
    expect(styled.elements.a).toEqual(original.elements.a);
    expect(applyOperations(styled, [{ type: 'updateStyle', elementId: 'title', patch: { shadow: null } }]).elements.title!.shadow).toBeNull();
  });

  it('rejects out-of-range, unknown and incompatible style fields', () => {
    const scene = withGroupAndImage();
    const invalid: PosterOperation[] = [
      { type: 'updateStyle', elementId: 'photo', patch: { adjustments: { brightness: 2, contrast: 0, saturation: 0, grayscale: false } } },
      { type: 'updateStyle', elementId: 'photo', patch: { adjustments: { brightness: 0, contrast: 101, saturation: 0, grayscale: false } } },
      { type: 'updateStyle', elementId: 'a', patch: { italic: true } },
      { type: 'updateStyle', elementId: 'a', patch: { shadow: { color: 'red', blur: 5, offsetX: 0, offsetY: 0 } } },
      { type: 'updateStyle', elementId: 'group', patch: { shadow: { color: '#000000', blur: 5, offsetX: 0, offsetY: 0 } } },
    ];
    for (const operation of invalid) expect(() => applyOperations(scene, [operation])).toThrow();
    expect(() => applyOperations(scene, [{ type: 'updateStyle', elementId: 'photo', patch: { adjustments: { brightness: 0, contrast: 0, saturation: 0, grayscale: false, unknown: 1 } } } as unknown as PosterOperation])).toThrow(/未知字段/);
  });
});
