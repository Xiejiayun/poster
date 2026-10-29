import type { ImageElement, ShapeElement } from '../../packages/doctype-poster/src/model-v3.js';
import { describe, expect, it } from 'vitest';
import {
  applyOperations, assertPosterScene, clonePoster, elementBase, fullCrop, initialPosterScene, instantiateTemplate,
  pageElementIds, worldTransform, type PosterDraftScene,
} from '../../packages/doctype-poster/src/index.js';
import {
  alignSelection, applyPageTemplate, boundsOf, captureSelection, moveSelection, pasteSelection, selectionRoots,
} from '../../packages/view-poster/src/editor-actions.js';

function shape(name: string, x: number, y: number, width = 100, height = 80): ShapeElement {
  return { ...elementBase(name, width, height, x, y), type: 'shape', kind: 'rect', fill: '#123456', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
}
function simple(): PosterDraftScene {
  return applyOperations(initialPosterScene(2), [
    { type: 'addElement', pageId: 'page-1', elementId: 'a', element: shape('A', 10, 20, 100) },
    { type: 'addElement', pageId: 'page-1', elementId: 'b', element: shape('B', 300, 250, 80) },
    { type: 'addElement', pageId: 'page-1', elementId: 'c', element: shape('C', 700, 500, 60) },
  ]);
}
function grouped(): PosterDraftScene {
  return applyOperations(simple(), [
    { type: 'groupElements', elementIds: ['a', 'b'], groupId: 'group' },
    { type: 'setTransform', elementId: 'group', transform: [0, 2, -3, 0, 600, 100] },
  ]);
}
function withSharedImages(): PosterDraftScene {
  const image: ImageElement = { ...elementBase('共享图片', 200, 200, 70, 70), type: 'image', assetId: null, fit: 'cover', crop: fullCrop(), slot: { key: 'photo', label: '图片', state: 'placeholder' } };
  const asset = { byteLength: 4, mediaType: 'image/png' as const, width: 200, height: 200 };
  return applyOperations(initialPosterScene(2), [
    { type: 'addElement', pageId: 'page-1', elementId: 'photo-1', element: image },
    { type: 'replaceImage', elementId: 'photo-1', assetId: 'shared', asset },
    { type: 'addPage', pageId: 'page-2', name: '第二页' },
    { type: 'addElement', pageId: 'page-2', elementId: 'photo-2', element: image },
    { type: 'replaceImage', elementId: 'photo-2', assetId: 'shared', asset },
  ]);
}
function templateAtSize(width: number, height: number): PosterDraftScene {
  const scene = instantiateTemplate('modern-art-exhibit', 2);
  // Explicit fixture dimensions keep these legacy stretch checks independent of catalog formats.
  scene.pageSize = { width, height };
  return scene;
}

describe('selection geometry', () => {
  it('deduplicates selected descendants and ignores stale IDs', () => {
    const scene = grouped();
    expect(selectionRoots(scene, ['a', 'group', 'b', 'c', 'group', 'deleted'])).toEqual(['group', 'c']);
  });
  it('moves a rotated, scaled nested selection in page coordinates exactly once', () => {
    const scene = grouped(), before = worldTransform(scene, 'a');
    const movedChild = applyOperations(scene, moveSelection(scene, ['a'], 30, 20));
    const after = worldTransform(movedChild, 'a');
    expect(after.slice(0, 4)).toEqual(before.slice(0, 4));
    expect(after[4] - before[4]).toBeCloseTo(30);
    expect(after[5] - before[5]).toBeCloseTo(20);
    const operations = moveSelection(scene, ['group', 'a'], 30, 20);
    expect(operations).toHaveLength(1);
    const movedGroup = applyOperations(scene, operations);
    expect(worldTransform(movedGroup, 'a')[4] - before[4]).toBeCloseTo(30);
    expect(worldTransform(movedGroup, 'a')[5] - before[5]).toBeCloseTo(20);
    expect(scene).toEqual(grouped());
  });
  it('measures rotated element corners and aligns one element to the page', () => {
    const scene = applyOperations(simple(), [{ type: 'setTransform', elementId: 'a', transform: [0, 2, -3, 0, 600, 100] }]);
    expect(boundsOf(scene, 'a')).toEqual({ x: 360, y: 100, width: 240, height: 200 });
    const right = applyOperations(scene, alignSelection(scene, ['a'], 'right'));
    expect(boundsOf(right, 'a').x + boundsOf(right, 'a').width).toBe(scene.pageSize.width);
    const centered = applyOperations(scene, alignSelection(scene, ['a'], 'middle'));
    expect(boundsOf(centered, 'a').y + boundsOf(centered, 'a').height / 2).toBe(scene.pageSize.height / 2);
  });
  it('aligns several elements to the collective bounds and spaces unequal widths by equal gaps', () => {
    const scene = simple();
    const aligned = applyOperations(scene, alignSelection(scene, ['a', 'b', 'c'], 'left'));
    expect(['a', 'b', 'c'].map(id => boundsOf(aligned, id).x)).toEqual([10, 10, 10]);
    const distributed = applyOperations(scene, alignSelection(scene, ['c', 'a', 'b'], 'horizontal'));
    expect(['a', 'b', 'c'].map(id => boundsOf(distributed, id).x)).toEqual([10, 365, 700]);
    const boxes = ['a', 'b', 'c'].map(id => boundsOf(distributed, id));
    expect(boxes[1]!.x - boxes[0]!.x - boxes[0]!.width).toBe(boxes[2]!.x - boxes[1]!.x - boxes[1]!.width);
    expect(() => alignSelection(scene, ['a', 'b'], 'horizontal')).toThrow(/三个/);
  });
  it('refuses alignment and atomic movement when selected content is locked', () => {
    const scene = applyOperations(grouped(), [{ type: 'setLocked', elementId: 'a', locked: true }]), before = clonePoster(scene);
    expect(() => alignSelection(scene, ['group', 'c'], 'top')).toThrow(/解锁/);
    expect(() => applyOperations(scene, moveSelection(scene, ['c', 'group'], 10, 10))).toThrow(/锁定/);
    expect(scene).toEqual(before);
  });
});

describe('v3 page-scoped alignment', () => {
  it('aligns a single selection to its actual page instead of the document default', () => {
    const scene = applyOperations(initialPosterScene(3), [
      { type: 'setDefaultPageSize', width: 640, height: 640 },
      { type: 'resizePages', pageIds: ['page-1'], width: 1600, height: 900, fit: 'none' },
      { type: 'addElement', pageId: 'page-1', elementId: 'a', element: shape('A', 10, 20, 100, 80) },
      { type: 'addPage', pageId: 'second', name: '第二页', size: { width: 900, height: 1600 } },
      { type: 'addElement', pageId: 'second', elementId: 'b', element: shape('B', 10, 20, 100, 80) },
    ]);
    const right = applyOperations(scene, alignSelection(scene, ['a'], 'right'));
    expect(boundsOf(right, 'a').x).toBe(1500);
    const bottom = applyOperations(scene, alignSelection(scene, ['b'], 'bottom'));
    expect(boundsOf(bottom, 'b').y).toBe(1520);
    expect(() => alignSelection(scene, ['a', 'b'], 'center')).toThrow('同一页面');
    expect(right.pageSize).toEqual(scene.pageSize); expect(right.pages.second).toEqual(scene.pages.second);
  });
});

describe('copy and paste across pages', () => {
  it('copies the selected group only once with fresh tree IDs and independently editable children', () => {
    const scene = applyOperations(grouped(), [{ type: 'addPage', pageId: 'page-2' }]), before = clonePoster(scene);
    const copied = captureSelection(scene, {}, ['group', 'a']);
    const pasted = pasteSelection(scene, 'page-2', copied);
    expect(pasted.ids).toHaveLength(1);
    const root = pasted.scene.elements[pasted.ids[0]!]!;
    expect(root.type).toBe('group');
    if (root.type !== 'group') throw new Error('Expected a copied group');
    expect(root.childIds).toHaveLength(2);
    expect(root.childIds.every(id => !scene.elements[id])).toBe(true);
    expect(pageElementIds(pasted.scene, 'page-2')).toHaveLength(3);
    const original = worldTransform(scene, 'a'), moved = worldTransform(pasted.scene, root.childIds[0]!);
    expect(moved.slice(0, 4)).toEqual(original.slice(0, 4));
    expect(moved[4] - original[4]).toBeCloseTo(24); expect(moved[5] - original[5]).toBeCloseTo(24);
    const edited = applyOperations(pasted.scene, [{ type: 'updateStyle', elementId: root.childIds[0]!, patch: { fill: '#FFFFFF' } }]);
    expect(edited.elements.a).toEqual(scene.elements.a);
    expect(scene).toEqual(before);
  });
  it('pastes a selected nested child as a page child while preserving its world transform', () => {
    const source = grouped(), original = worldTransform(source, 'b');
    const pasted = pasteSelection(initialPosterScene(2), 'page-1', captureSelection(source, {}, ['b']), 0);
    expect(pasted.scene.pages['page-1']!.childIds).toEqual(pasted.ids);
    expect(worldTransform(pasted.scene, pasted.ids[0]!)).toEqual(original);
    expect(Object.keys(pasted.scene.elements)).toHaveLength(1);
  });
  it('retains independent clipboard bytes, deduplicates shared images, and avoids asset ID collisions', () => {
    const source = withSharedImages(), sourceBytes = { shared: new Uint8Array([137, 80, 78, 71]) };
    const clipboard = captureSelection(source, sourceBytes, ['photo-1', 'photo-2']);
    sourceBytes.shared[0] = 0;
    expect(clipboard.bytes.shared![0]).toBe(137);
    const pasted = pasteSelection(source, 'page-2', clipboard, 0);
    const images = pasted.ids.map(id => pasted.scene.elements[id] as ImageElement);
    expect(images[0]!.assetId).toBe(images[1]!.assetId);
    expect(images[0]!.assetId).not.toBe('shared');
    expect(Object.keys(pasted.bytes)).toHaveLength(1);
    expect(pasted.bytes[images[0]!.assetId!]!).toEqual(new Uint8Array([137, 80, 78, 71]));
    expect(pasted.scene.assets.shared).toEqual(source.assets.shared);
    expect(() => pasteSelection(source, 'deleted-page', clipboard)).toThrow(/目标页面/);
  });
  it('copies text fonts and all editable formatting into a blank document', () => {
    const source = instantiateTemplate('modern-art-exhibit', 2);
    const id = Object.entries(source.elements).find(([, e]) => e.type === 'text' && e.slot?.key === 'title')![0];
    const styled = applyOperations(source, [{ type: 'updateStyle', elementId: id, patch: { italic: true, underline: true, shadow: { color: '#223344', blur: 5, offsetX: 3, offsetY: 4 } } }]);
    const pasted = pasteSelection(initialPosterScene(2), 'page-1', captureSelection(styled, {}, [id]));
    assertPosterScene(pasted.scene);
    expect(pasted.scene.elements[pasted.ids[0]!]).toMatchObject({ type: 'text', italic: true, underline: true, shadow: { color: '#223344', blur: 5, offsetX: 3, offsetY: 4 } });
    expect(pasted.scene.fonts).toEqual({ 'dm-bold': styled.fonts['dm-bold'] });
  });
  it('duplicates a 4 MiB image in the same design without doubling its stored bytes or asset count', () => {
    const source = withSharedImages();
    source.assets.shared!.byteLength = 4 * 1024 * 1024;
    const bytes = { shared: new Uint8Array(source.assets.shared!.byteLength).fill(137) };
    const clipboard = captureSelection(source, bytes, ['photo-1']);
    const result = pasteSelection(source, 'page-2', clipboard, 24, bytes);
    assertPosterScene(result.scene);
    expect(Object.keys(result.scene.assets)).toEqual(['shared']);
    expect((result.scene.elements[result.ids[0]!] as ImageElement).assetId).toBe('shared');
    expect(result.bytes).toEqual({});
    expect(result.scene.assets.shared!.byteLength).toBe(4 * 1024 * 1024);
  });
  it('keeps different bytes with a colliding asset ID separate even when every metadata field matches', () => {
    const source = withSharedImages();
    const clipboard = captureSelection(source, { shared: new Uint8Array([137, 80, 78, 71]) }, ['photo-1']);
    const targetBytes = { shared: new Uint8Array([137, 80, 78, 99]) };
    const result = pasteSelection(source, 'page-2', clipboard, 24, targetBytes);
    const id = (result.scene.elements[result.ids[0]!] as ImageElement).assetId!;
    expect(id).not.toBe('shared');
    expect(Object.keys(result.scene.assets)).toHaveLength(2);
    expect(result.bytes[id]).toEqual(new Uint8Array([137, 80, 78, 71]));
    expect(targetBytes.shared).toEqual(new Uint8Array([137, 80, 78, 99]));
  });
  it('restores an asset retained only in Undo without duplicating its immutable bytes', () => {
    const source = withSharedImages(), bytes = { shared: new Uint8Array([137, 80, 78, 71]) };
    const clipboard = captureSelection(source, bytes, ['photo-1']);
    const deleted = applyOperations(source, [{ type: 'deleteElements', elementIds: ['photo-1', 'photo-2'] }]);
    expect(deleted.assets).toEqual({});
    const result = pasteSelection(deleted, 'page-2', clipboard, 24, bytes);
    expect((result.scene.elements[result.ids[0]!] as ImageElement).assetId).toBe('shared');
    expect(result.scene.assets).toEqual(source.assets); expect(result.bytes).toEqual({});
  });
});

describe('applying a template to the active page', () => {
  it('lets the first design define a blank document size', () => {
    const template = templateAtSize(1920, 1080), scene = applyPageTemplate(initialPosterScene(2), 'page-1', template);
    expect(scene.pageSize).toEqual({ width: 1920, height: 1080 });
    expect(scene).toEqual(template);
  });
  it('replaces only the active page, scales the template and preserves other pages and shared assets', () => {
    const source = withSharedImages(), before = clonePoster(source), template = templateAtSize(1080, 1080);
    const scene = applyPageTemplate(source, 'page-1', template);
    assertPosterScene(scene);
    expect(scene.pageOrder).toEqual(['page-1', 'page-2']);
    expect(scene.pageSize).toEqual(source.pageSize);
    expect(scene.pages['page-2']).toEqual(source.pages['page-2']);
    expect(scene.elements['photo-2']).toEqual(source.elements['photo-2']);
    expect(scene.elements['photo-1']).toBeUndefined();
    expect(scene.assets.shared).toEqual(source.assets.shared);
    for (const id of template.pages[template.pageOrder[0]!]!.childIds) {
      const expected = worldTransform(template, id), actual = worldTransform(scene, id);
      expect(actual[4]).toBeCloseTo(expected[4]); expect(actual[5]).toBeCloseTo(expected[5] * 1440 / 1080);
      expect(actual[3]).toBeCloseTo(expected[3] * 1440 / 1080);
    }
    expect(source).toEqual(before);
  });
  it('prunes assets used only on the replaced page while preserving the other page', () => {
    const scene = applyOperations(withSharedImages(), [{ type: 'deleteElements', elementIds: ['photo-2'] }]);
    const replaced = applyPageTemplate(scene, 'page-1', instantiateTemplate('modern-art-exhibit', 2));
    expect(replaced.assets).toEqual({}); expect(replaced.pages['page-2']).toEqual(scene.pages['page-2']);
  });
});
