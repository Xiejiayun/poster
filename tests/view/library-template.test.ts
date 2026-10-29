import type { ImageElement, ShapeElement } from '../../packages/doctype-poster/src/model-v3.js';
import { describe, expect, it } from 'vitest';
import type { HostImplementation } from '@unidocs/view-client';
import {
  applyOperations, assertPosterScene, clonePoster, effectivePageSize, elementBase, fullCrop, initialPosterScene, pageElementIds, posterLimitsForVersion, worldTransform,
  type PosterDraftScene, type LegacyPosterSchemaVersion,
} from '../../packages/doctype-poster/src/index.js';
import { applyLibraryTemplate, applyLibraryTemplatePages, applyPageTemplate } from '../../packages/view-poster/src/editor-actions.js';
import { PosterSession } from '../../packages/view-poster/src/session.js';

function shape(): ShapeElement {
  return { ...elementBase('Editable decoration', 100, 100, 30, 60), type: 'shape', kind: 'rect', fill: '#334455', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
}
function photoTemplate(assetId = 'photo-asset', bytes = new Uint8Array([1, 2, 3, 4]), version: LegacyPosterSchemaVersion = 2): { scene: PosterDraftScene; bytes: Record<string, Uint8Array> } {
  const image: ImageElement = { ...elementBase('Photo', 300, 300, 90, 120), type: 'image', assetId: null, fit: 'cover', crop: fullCrop(), slot: { key: 'editorial-photo', label: 'Photo', state: 'placeholder' } };
  const scene = applyOperations(initialPosterScene(version), [
    { type: 'addElement', pageId: 'page-1', elementId: 'photo', element: image },
    { type: 'replaceImage', elementId: 'photo', assetId, asset: { byteLength: bytes.length, mediaType: 'image/png', width: 1, height: 1 } },
    { type: 'addElement', pageId: 'page-1', elementId: 'decoration', element: shape() },
  ]);
  return { scene, bytes: { [assetId]: bytes } };
}
const imageId = (scene: PosterDraftScene, pageId: string) => pageElementIds(scene, pageId).find(id => scene.elements[id].type === 'image')!;

describe('Materialized template application', () => {
  it('adopts the first design dimensions and transfers independent bytes in one replacement', () => {
    const template = photoTemplate(); template.scene.pageSize = { width: 1200, height: 1600 };
    const original = clonePoster(template.scene), result = applyLibraryTemplate(initialPosterScene(2), 'page-1', template.scene, template.bytes);
    assertPosterScene(result.scene);
    expect(result.scene.pageSize).toEqual(template.scene.pageSize); expect(result.pageId).toBe('page-1');
    expect(result.scene.elements.photo).toBeUndefined();
    expect(result.scene.assets).toEqual(template.scene.assets); expect(result.bytes).toEqual(template.bytes);
    template.bytes['photo-asset']![0] = 99; expect(result.bytes['photo-asset']![0]).toBe(1);
    expect(template.scene).toEqual(original);
  });

  it('copies only the first page tree, scales its roots, and preserves other target pages despite colliding IDs', () => {
    const template = photoTemplate();
    template.scene = applyOperations(template.scene, [
      { type: 'groupElements', elementIds: ['photo', 'decoration'], groupId: 'group' },
      { type: 'addPage', pageId: 'extra-page' }, { type: 'addElement', pageId: 'extra-page', elementId: 'unrelated', element: shape() },
    ]);
    template.scene.pageSize = { width: 540, height: 720 };
    const target = applyOperations(initialPosterScene(2), [
      { type: 'addElement', pageId: 'page-1', elementId: 'old', element: shape() },
      { type: 'addPage', pageId: 'other-page' }, { type: 'addElement', pageId: 'other-page', elementId: 'photo', element: shape() },
    ]), before = clonePoster(target);
    const result = applyLibraryTemplate(target, 'page-1', template.scene, template.bytes);
    expect(result.scene.pageOrder).toEqual(target.pageOrder); expect(result.scene.pageSize).toEqual(target.pageSize);
    expect(result.scene.elements.photo).toEqual(target.elements.photo);
    expect(result.scene.pages['other-page']).toEqual(target.pages['other-page']);
    expect(result.scene.elements.old).toBeUndefined(); expect(result.scene.elements.unrelated).toBeUndefined();
    expect(pageElementIds(result.scene, 'page-1')).toHaveLength(3);
    const copied = worldTransform(result.scene, imageId(result.scene, 'page-1')), source = worldTransform(template.scene, 'photo');
    expect(copied).toEqual(source.map(value => value * 2)); expect(target).toEqual(before);
  });

  it('reuses identical image bytes across IDs and preserves photos shared with another page', () => {
    const target = photoTemplate('existing');
    target.scene = applyOperations(target.scene, [
      { type: 'addPage', pageId: 'other-page' },
      { type: 'addElement', pageId: 'other-page', elementId: 'shared-photo', element: clonePoster(target.scene.elements.photo) },
    ]);
    const template = photoTemplate('bundled');
    const result = applyLibraryTemplate(target.scene, 'page-1', template.scene, template.bytes, target.bytes);
    expect(Object.keys(result.scene.assets)).toEqual(['existing']); expect(result.bytes).toEqual({});
    expect((result.scene.elements[imageId(result.scene, 'page-1')] as ImageElement).assetId).toBe('existing');
    expect(result.scene.elements['shared-photo']).toEqual(target.scene.elements['shared-photo']);
  });

  it('keeps colliding IDs with different bytes immutable and prunes obsolete page references', () => {
    const target = photoTemplate('same-id', new Uint8Array([1, 2, 3, 4])), template = photoTemplate('same-id', new Uint8Array([5, 6, 7, 8]));
    const result = applyLibraryTemplate(target.scene, 'page-1', template.scene, template.bytes, target.bytes);
    const newAsset = (result.scene.elements[imageId(result.scene, 'page-1')] as ImageElement).assetId!;
    expect(newAsset).not.toBe('same-id'); expect(result.scene.assets['same-id']).toBeUndefined();
    expect(result.bytes[newAsset]).toEqual(template.bytes['same-id']); expect(target.bytes['same-id']).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it('restores photo bytes retained only in Undo without creating another asset allocation', () => {
    const template = photoTemplate(), deleted = applyOperations(template.scene, [{ type: 'deleteElements', elementIds: ['photo'] }]);
    const result = applyLibraryTemplate(deleted, 'page-1', template.scene, template.bytes, template.bytes);
    expect(result.scene.assets).toEqual(template.scene.assets); expect(result.bytes).toEqual({});
  });

  it('rejects locked descendants, missing bytes and missing pages without changing inputs', () => {
    const template = photoTemplate(), target = applyOperations(template.scene, [
      { type: 'groupElements', elementIds: ['photo', 'decoration'], groupId: 'group' },
      { type: 'setLocked', elementId: 'photo', locked: true },
    ]), before = clonePoster(target);
    expect(() => applyLibraryTemplate(target, 'page-1', template.scene, template.bytes, template.bytes)).toThrow(/解锁/);
    expect(target).toEqual(before);
    expect(() => applyLibraryTemplate(initialPosterScene(2), 'page-1', template.scene)).toThrow(/模板图片字节/);
    expect(() => applyLibraryTemplate(initialPosterScene(2), 'missing', template.scene, template.bytes)).toThrow(/目标页面/);
    expect(() => applyPageTemplate(initialPosterScene(2), 'page-1', template.scene)).toThrow(/素材字节/);
  });

  it.each([1, 2] as const)('honors the v%d element limit across retained pages and rejects one extra element atomically', version => {
    const limit = posterLimitsForVersion(version).elements, template = photoTemplate('photo-asset', undefined, version);
    const target = initialPosterScene(version); target.pageOrder.push('other-page'); target.pages['other-page'] = { name: 'Other', background: '#FFFFFF', childIds: [] };
    for (let index = 0; index < limit - 2; index++) { const id = `retained-${index}`; target.elements[id] = shape(); target.pages['other-page'].childIds.push(id); }
    assertPosterScene(target);
    const before = clonePoster(target), sourceBefore = clonePoster(template.scene), bytesBefore = template.bytes['photo-asset'].slice();
    const result = applyLibraryTemplate(target, 'page-1', template.scene, template.bytes);
    expect(result.scene.schemaVersion).toBe(version); expect(Object.keys(result.scene.elements)).toHaveLength(limit);
    expect(pageElementIds(result.scene, 'page-1')).toHaveLength(2); expect(result.scene.pages['other-page']).toEqual(target.pages['other-page']);
    expect(target).toEqual(before);
    target.elements.extra = shape(); target.pages['other-page'].childIds.push('extra');
    assertPosterScene(target); const crowdedBefore = clonePoster(target);
    expect(() => applyLibraryTemplate(target, 'page-1', template.scene, template.bytes)).toThrow(/元素预算/);
    expect(target).toEqual(crowdedBefore); expect(template.scene).toEqual(sourceBefore); expect(template.bytes['photo-asset']).toEqual(bytesBefore);
  });

  it.each([1, 2] as const)('keeps v%d session state and Undo unchanged when retained image history would exceed the draft budget', version => {
    const target = photoTemplate('old-photo', new Uint8Array(4 * 1024 * 1024).fill(1), version);
    const template = photoTemplate('new-photo', new Uint8Array(3 * 1024 * 1024).fill(2), version);
    // This synchronous integration exercises session.replace; no Host capability is invoked.
    const session = new PosterSession({ host: {} as HostImplementation, scene: target.scene, bytes: target.bytes, baseVersionIdx: 0 });
    try {
      const result = applyLibraryTemplate(session.scene, 'page-1', template.scene, template.bytes, session.bytes);
      expect(() => session.replace(result.scene, result.bytes)).toThrow(/保留历史/);
      expect(session.scene).toEqual(target.scene); expect(Object.keys(session.bytes)).toEqual(['old-photo']);
      expect(session.bytes['old-photo']!.byteLength).toBe(4 * 1024 * 1024); expect(session.bytes['old-photo']!.every(value => value === 1)).toBe(true);
      expect(session.canUndo).toBe(false); expect(session.dirty).toBe(false);
    } finally { session.dispose(); }
  });
});

describe('v3 template page sizes', () => {
  function mixedTemplate() {
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/mXPo5QAAAABJRU5ErkJggg==', 'base64'));
    const source = photoTemplate('mixed-photo', png, 3);
    source.scene = applyOperations(source.scene, [
      { type: 'resizePages', pageIds: ['page-1'], width: 1200, height: 1600, fit: 'none' },
      { type: 'addPage', pageId: 'landscape', name: '横版', size: { width: 1600, height: 900 } },
      { type: 'addElement', pageId: 'landscape', elementId: 'landscape-shape', element: shape() },
    ]);
    source.scene.elements.decoration.locked = true;
    return source;
  }
  function target() {
    return applyOperations(initialPosterScene(3), [
      { type: 'setDefaultPageSize', width: 640, height: 640 },
      { type: 'resizePages', pageIds: ['page-1'], width: 1000, height: 1000, fit: 'none' },
      { type: 'addElement', pageId: 'page-1', elementId: 'old', element: shape() },
      { type: 'addPage', pageId: 'untouched', name: '保留页', size: { width: 800, height: 1200 } },
    ]);
  }

  it('inserts each source page at its own dimensions without changing default, other pages or source geometry', () => {
    const source = mixedTemplate(), destination = target(), before = clonePoster({ source: source.scene, destination });
    const result = applyLibraryTemplatePages(destination, 'page-1', source.scene, source.bytes, {}, { mode: 'insert-pages' });
    expect(result.scene.pageOrder).toHaveLength(4); expect(result.scene.pageSize).toEqual({ width: 640, height: 640 });
    const added = result.scene.pageOrder.slice(1, 3);
    expect(added.map(id => effectivePageSize(result.scene, id))).toEqual([{ width: 1200, height: 1600 }, { width: 1600, height: 900 }]);
    for (const [index, id] of added.entries()) {
      const sourceId = source.scene.pageOrder[index];
      const actual = result.scene.pages[id].childIds.map(elementId => result.scene.elements[elementId]);
      const expected = source.scene.pages[sourceId].childIds.map(elementId => source.scene.elements[elementId]);
      expect(actual).toEqual(expected);
    }
    expect(result.scene.pages['page-1']).toEqual(destination.pages['page-1']);
    expect(result.scene.pages.untouched).toEqual(destination.pages.untouched);
    expect({ source: source.scene, destination }).toEqual(before);
    if (result.scene.schemaVersion === 3) result.scene.pages[added[0]].size.width = 900;
    expect(effectivePageSize(source.scene, 'page-1')).toEqual({ width: 1200, height: 1600 });
  });

  it.each(['adopt-source', 'fit-current'] as const)('replaces only the selected page using %s and preserves locked copied artwork', sizePolicy => {
    const source = mixedTemplate(), destination = target();
    const result = applyLibraryTemplatePages(destination, 'page-1', source.scene, source.bytes, {}, { mode: 'replace-page', sizePolicy });
    expect(result.pageId).toBe('page-1'); expect(result.scene.pageOrder).toEqual(destination.pageOrder);
    expect(result.scene.pageSize).toEqual(destination.pageSize); expect(result.scene.pages.untouched).toEqual(destination.pages.untouched);
    expect(effectivePageSize(result.scene, 'page-1')).toEqual(sizePolicy === 'adopt-source' ? { width: 1200, height: 1600 } : { width: 1000, height: 1000 });
    const decoration = result.scene.pages['page-1'].childIds.map(id => result.scene.elements[id]).find(element => element.name === 'Editable decoration')!;
    expect(decoration.locked).toBe(true);
    expect(decoration.transform).toEqual(sizePolicy === 'adopt-source' ? [1, 0, 0, 1, 30, 60] : [.625, 0, 0, .625, 143.75, 37.5]);
    expect(decoration.width).toBe(100); expect(decoration.height).toBe(100);
  });

  it('defaults replace to adopt-source and uses source actual sizes for blank designs while preserving default and target identity', () => {
    const source = mixedTemplate(), destination = initialPosterScene(3);
    destination.pageSize = { width: 640, height: 640 };
    const replace = applyLibraryTemplatePages(destination, 'page-1', source.scene, source.bytes);
    expect(replace.pageId).toBe('page-1'); expect(replace.scene.pageOrder).toEqual(['page-1']);
    expect(replace.scene.pageSize).toEqual(destination.pageSize);
    expect(effectivePageSize(replace.scene, 'page-1')).toEqual({ width: 1200, height: 1600 });
    const inserted = applyLibraryTemplatePages(destination, 'page-1', source.scene, source.bytes, {}, { mode: 'insert-pages' });
    expect(inserted.scene.pageOrder).toHaveLength(2); expect(inserted.scene.pageSize).toEqual(destination.pageSize);
    expect(inserted.scene.pageOrder.map(id => effectivePageSize(inserted.scene, id))).toEqual([{ width: 1200, height: 1600 }, { width: 1600, height: 900 }]);
  });

  it('rejects invalid policies and replacement of locked target content atomically', () => {
    const source = mixedTemplate(), destination = target(), before = clonePoster(destination);
    expect(() => applyLibraryTemplatePages(destination, 'page-1', source.scene, source.bytes, {}, { mode: 'replace-page', sizePolicy: 'stretch' } as never)).toThrow('尺寸策略');
    destination.elements.old.locked = true;
    expect(() => applyLibraryTemplatePages(destination, 'page-1', source.scene, source.bytes, {}, { mode: 'replace-page', sizePolicy: 'adopt-source' })).toThrow('锁定');
    expect(destination).toEqual({ ...before, elements: { ...before.elements, old: { ...before.elements.old, locked: true } } });
  });
});

function photoTemplateSet(version: LegacyPosterSchemaVersion = 2) {
  const template = photoTemplate('photo-asset', undefined, version);
  template.scene = applyOperations(template.scene, [
    { type: 'renamePage', pageId: 'page-1', name: '封面' },
    { type: 'groupElements', elementIds: ['photo', 'decoration'], groupId: 'group' },
    { type: 'duplicatePage', pageId: 'page-1', newPageId: 'detail-page', name: '活动详情', elementIdMap: { group: 'detail-group', photo: 'detail-photo', decoration: 'detail-decoration' } },
    { type: 'setBackground', pageId: 'detail-page', background: '#abcdef' },
  ]);
  return template;
}

describe('Multi-page template sets', () => {
  it('replaces the current page with the selected template page and preserves other pages', () => {
    const template = photoTemplateSet();
    const target = applyOperations(initialPosterScene(2), [
      { type: 'addElement', pageId: 'page-1', elementId: 'old', element: shape() },
      { type: 'addPage', pageId: 'untouched', name: '已有页面' },
      { type: 'addElement', pageId: 'untouched', elementId: 'kept', element: shape() },
    ]), before = clonePoster(target), sourceBefore = clonePoster(template.scene);
    const result = applyLibraryTemplatePages(target, 'page-1', template.scene, template.bytes, {}, { mode: 'replace-page', pageIndex: 1 });
    expect(result.pageId).toBe('page-1'); expect(result.scene.pageOrder).toEqual(target.pageOrder);
    expect(result.scene.pages['page-1']).toMatchObject({ name: '活动详情', background: '#abcdef' });
    expect(result.scene.pages.untouched).toEqual(target.pages.untouched); expect(result.scene.elements.kept).toEqual(target.elements.kept);
    expect(result.scene.elements.old).toBeUndefined(); expect(pageElementIds(result.scene, 'page-1')).toHaveLength(3);
    expect(pageElementIds(result.scene, 'page-1').some(id => Object.hasOwn(template.scene.elements, id))).toBe(false);
    expect(template.scene).toEqual(sourceBefore); expect(target).toEqual(before);
  });

  it('inserts the complete ordered set after a locked current page with shared assets and independent group trees', () => {
    const template = photoTemplateSet(); template.scene.pageSize = { width: 540, height: 720 };
    const target = photoTemplate('existing');
    target.scene = applyOperations(target.scene, [
      { type: 'setLocked', elementId: 'photo', locked: true },
      { type: 'addPage', pageId: 'last-page', name: '末页' },
    ]);
    const before = clonePoster(target.scene);
    const result = applyLibraryTemplatePages(target.scene, 'page-1', template.scene, template.bytes, target.bytes, { mode: 'insert-pages' });
    expect(result.scene.pageOrder).toHaveLength(4);
    const inserted = result.scene.pageOrder.slice(1, 3);
    expect(result.pageId).toBe(inserted[0]); expect(result.scene.pageOrder.at(-1)).toBe('last-page');
    expect(inserted.map(id => result.scene.pages[id].name)).toEqual(['封面', '活动详情']);
    expect(result.scene.pages['page-1']).toEqual(before.pages['page-1']); expect(result.scene.pages['last-page']).toEqual(before.pages['last-page']);
    for (const [id, element] of Object.entries(before.elements)) expect(result.scene.elements[id]).toEqual(element);
    expect(result.scene.pageSize).toEqual(before.pageSize); expect(Object.keys(result.scene.assets)).toEqual(['existing']); expect(result.bytes).toEqual({});
    const copiedIds = inserted.flatMap(id => pageElementIds(result.scene, id));
    expect(copiedIds).toHaveLength(6); expect(new Set(copiedIds).size).toBe(6);
    expect(copiedIds.some(id => Object.hasOwn(before.elements, id) || Object.hasOwn(template.scene.elements, id))).toBe(false);
    for (const pageId of inserted) {
      expect(worldTransform(result.scene, imageId(result.scene, pageId))).toEqual(worldTransform(template.scene, 'photo').map(value => value * 2));
      expect((result.scene.elements[imageId(result.scene, pageId)] as ImageElement).assetId).toBe('existing');
    }
    expect(target.scene).toEqual(before);
  });

  it('uses an empty design for the first inserted page, adopts dimensions, and loads shared bytes only once', () => {
    const template = photoTemplateSet(); template.scene.pageSize = { width: 1200, height: 1600 };
    const result = applyLibraryTemplatePages(initialPosterScene(2), 'page-1', template.scene, template.bytes, {}, { mode: 'insert-pages' });
    expect(result.scene.pageOrder).toHaveLength(2); expect(result.scene.pageSize).toEqual(template.scene.pageSize);
    expect(result.scene.pageOrder.map(id => result.scene.pages[id].name)).toEqual(['封面', '活动详情']);
    expect(Object.keys(result.bytes)).toEqual(['photo-asset']); expect(Object.keys(result.scene.assets)).toEqual(['photo-asset']);
    expect(result.scene.pageOrder.flatMap(id => pageElementIds(result.scene, id))).toHaveLength(6);
    template.bytes['photo-asset'][0] = 99; expect(result.bytes['photo-asset'][0]).toBe(1);
  });

  it('inserts just the selected page and does not require unrelated template image bytes', () => {
    const template = photoTemplate();
    template.scene = applyOperations(template.scene, [
      { type: 'addPage', pageId: 'plain-page', name: '独立文字页' },
      { type: 'addElement', pageId: 'plain-page', elementId: 'plain-decoration', element: shape() },
    ]);
    const target = applyOperations(initialPosterScene(2), [{ type: 'addElement', pageId: 'page-1', elementId: 'retained', element: shape() }]);
    const result = applyLibraryTemplatePages(target, 'page-1', template.scene, {}, {}, { mode: 'insert-pages', pageIndex: 1 });
    expect(result.scene.pageOrder).toHaveLength(2); expect(result.scene.pages[result.pageId].name).toBe('独立文字页');
    expect(result.scene.elements.retained).toEqual(target.elements.retained); expect(result.scene.assets).toEqual({}); expect(result.bytes).toEqual({});
    expect(pageElementIds(result.scene, result.pageId)).toHaveLength(1);
  });

  it('rejects invalid selection, locked replacement and missing bytes without partial changes', () => {
    const template = photoTemplateSet(), target = photoTemplate(), before = clonePoster(target.scene);
    for (const pageIndex of [-1, 2, .5, NaN]) expect(() => applyLibraryTemplatePages(target.scene, 'page-1', template.scene, template.bytes, target.bytes, { mode: 'insert-pages', pageIndex })).toThrow(/模板页面/);
    expect(() => applyLibraryTemplatePages(target.scene, 'page-1', template.scene, {}, target.bytes, { mode: 'insert-pages' })).toThrow(/模板图片字节/);
    const locked = applyOperations(target.scene, [{ type: 'setLocked', elementId: 'photo', locked: true }]);
    expect(() => applyLibraryTemplatePages(locked, 'page-1', template.scene, template.bytes, target.bytes, { mode: 'replace-page', pageIndex: 1 })).toThrow(/解锁/);
    expect(target.scene).toEqual(before);
  });

  it.each([1, 2] as const)('honors the v%d page limit and rejects an overflowing set without partial changes', version => {
    const limit = posterLimitsForVersion(version).pages, template = photoTemplateSet(version);
    const target = applyOperations(initialPosterScene(version), Array.from({ length: limit - 3 }, (_, index) => ({ type: 'addPage' as const, pageId: `extra-${index}` })));
    const before = clonePoster(target), sourceBefore = clonePoster(template.scene), bytesBefore = template.bytes['photo-asset'].slice();
    const result = applyLibraryTemplatePages(target, 'page-1', template.scene, template.bytes, {}, { mode: 'insert-pages' });
    expect(result.scene.schemaVersion).toBe(version); expect(result.scene.pageOrder).toHaveLength(limit); expect(target).toEqual(before);
    const crowded = applyOperations(target, [{ type: 'addPage', pageId: 'extra-page' }]), crowdedBefore = clonePoster(crowded);
    expect(() => applyLibraryTemplatePages(crowded, 'page-1', template.scene, template.bytes, {}, { mode: 'insert-pages' })).toThrow(/20 页上限/);
    expect(crowded).toEqual(crowdedBefore); expect(template.scene).toEqual(sourceBefore); expect(template.bytes['photo-asset']).toEqual(bytesBefore);
  });

  it.each([1, 2] as const)('honors the v%d element limit including template groups and rejects one extra element atomically', version => {
    const limit = posterLimitsForVersion(version).elements, template = photoTemplateSet(version), target = initialPosterScene(version);
    for (let index = 0; index < limit - 6; index++) { const id = `retained-${index}`; target.elements[id] = shape(); target.pages['page-1'].childIds.push(id); }
    assertPosterScene(target);
    const before = clonePoster(target), sourceBefore = clonePoster(template.scene), bytesBefore = template.bytes['photo-asset'].slice();
    const result = applyLibraryTemplatePages(target, 'page-1', template.scene, template.bytes, {}, { mode: 'insert-pages' });
    expect(result.scene.schemaVersion).toBe(version); expect(Object.keys(result.scene.elements)).toHaveLength(limit);
    expect(result.scene.pageOrder.slice(1).flatMap(id => pageElementIds(result.scene, id))).toHaveLength(6); expect(target).toEqual(before);
    target.elements.extra = shape(); target.pages['page-1'].childIds.push('extra');
    assertPosterScene(target); const crowdedBefore = clonePoster(target);
    expect(() => applyLibraryTemplatePages(target, 'page-1', template.scene, template.bytes, {}, { mode: 'insert-pages' })).toThrow(/元素预算/);
    expect(target).toEqual(crowdedBefore); expect(template.scene).toEqual(sourceBefore); expect(template.bytes['photo-asset']).toEqual(bytesBefore);
  });

  it('undoes and redoes a complete set in one history step while preserving the shared image bytes', () => {
    const template = photoTemplateSet(), original = initialPosterScene(2);
    const session = new PosterSession({ host: {} as HostImplementation, scene: original, baseVersionIdx: 0 });
    try {
      const result = applyLibraryTemplatePages(session.scene, 'page-1', template.scene, template.bytes, session.bytes, { mode: 'insert-pages' });
      session.replace(result.scene, result.bytes);
      expect(session.scene.pageOrder).toHaveLength(2); expect(session.canUndo).toBe(true);
      session.undo(); expect(session.scene).toEqual(original); expect(session.canUndo).toBe(false); expect(session.canRedo).toBe(true);
      expect(session.bytes['photo-asset']).toEqual(template.bytes['photo-asset']);
      session.redo(); expect(session.scene).toEqual(result.scene); expect(session.bytes['photo-asset']).toEqual(template.bytes['photo-asset']);
    } finally { session.dispose(); }
  });
});
