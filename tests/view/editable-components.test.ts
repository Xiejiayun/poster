import type { ImageElement, ShapeElement, TextElement } from '../../packages/doctype-poster/src/model-v3.js';
import { describe, expect, it } from 'vitest';
import {
  applyOperations, assertPosterScene, BUILTIN_FONTS, clonePoster, elementBase, exportNativePoster, fullCrop, importNativePoster,
  initialPosterScene, pageElementIds, posterLimitsForVersion, worldTransform, type LocalAssetBytes, type PosterDraftScene,
} from '../../packages/doctype-poster/src/index.js';
import { createTextComposition } from '../../packages/doctype-poster/src/text-compositions.js';
import {
  canvasSelectionTarget, componentColors, componentElementIds, extractComponent, insertComponent, recolorComponent,
} from '../../packages/view-poster/src/editable-components.js';
import { boundsOf } from '../../packages/view-poster/src/editor-actions.js';

const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'));
const shape = (name: string, x = 10, y = 20): ShapeElement => ({ ...elementBase(name, 100, 80, x, y), type: 'shape', kind: 'rect', fill: '#12345680', stroke: '#123456', strokeWidth: 2, cornerRadius: 0 });
const text = (): TextElement => ({ ...elementBase('标题', 210, 80, 130, 30), type: 'text', text: '可编辑文字', fontId: 'noto-bold', fontSize: 30, fill: '#123456', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top',
  outline: { color: '#12345640', width: 1 }, background: { color: '#ABCDEF', padding: 4, cornerRadius: 2 }, shadow: { color: '#12345690', blur: 5, offsetX: 3, offsetY: 4 },
});
function grouped(): PosterDraftScene {
  return applyOperations(initialPosterScene(2), [
    { type: 'addElement', pageId: 'page-1', elementId: 'a', element: shape('部件 A') },
    { type: 'addElement', pageId: 'page-1', elementId: 'b', element: text() },
    { type: 'addElement', pageId: 'page-1', elementId: 'c', element: { ...elementBase('部件 C', 90, 60, 370, 50), type: 'path', points: [0, 0, 45, 60, 90, 0], fill: '#123456', stroke: '#ABCDEF', strokeWidth: 3, closed: true } },
    { type: 'addElement', pageId: 'page-1', elementId: 'outside', element: shape('未选择元素', 750, 800) },
    { type: 'groupElements', elementIds: ['a', 'b'], groupId: 'inner', name: '内层组合' },
    { type: 'groupElements', elementIds: ['inner', 'c'], groupId: 'outer', name: '外层组合' },
    { type: 'setTransform', elementId: 'outer', transform: [0, 1.5, -1.5, 0, 650, 80] },
  ]);
}
function imageScene(): { scene: PosterDraftScene; bytes: LocalAssetBytes } {
  const scene: PosterDraftScene = initialPosterScene(2); scene.pageSize = { width: 480, height: 320 };
  scene.pages['page-1']!.background = 'transparent';
  const image: ImageElement = { ...elementBase('真实图片', 100, 100, 50, 50), type: 'image', assetId: 'shared-photo', fit: 'cover', crop: fullCrop() };
  scene.elements = { photo: image, caption: { ...text(), transform: [1, 0, 0, 1, 170, 90] } };
  scene.pages['page-1']!.childIds = ['photo', 'caption']; scene.fonts = { 'noto-bold': { ...BUILTIN_FONTS['noto-bold']! } };
  scene.assets = { 'shared-photo': { byteLength: png.length, mediaType: 'image/png', width: 1, height: 1 } };
  assertPosterScene(scene); return { scene, bytes: { 'shared-photo': png.slice() } };
}

describe('editable component insertion', () => {
  it('inserts one grouped tree with fresh IDs without changing existing pages, elements or source objects', () => {
    const source = createTextComposition('modern-outline', 2);
    const target = applyOperations(grouped(), [{ type: 'addPage', pageId: 'page-2', name: '目标页', background: '#EEEEDD' }]);
    const before = clonePoster(target), sourceBefore = clonePoster(source);
    const inserted = insertComponent(target, 'page-2', source, {}, {}, { x: 800, y: 1000 }, '文字组合');
    assertPosterScene(inserted.scene);
    expect(inserted.ids).toHaveLength(1); expect(inserted.bytes).toEqual({});
    const groupId = inserted.ids[0]!, group = inserted.scene.elements[groupId]!;
    expect(group).toMatchObject({ type: 'group', name: '文字组合' });
    if (group.type !== 'group') throw new Error('Expected group');
    const members = componentElementIds(inserted.scene, [groupId]);
    expect(members).toHaveLength(Object.keys(source.elements).length + 1);
    expect(members.every(id => !(id in target.elements) && !(id in source.elements))).toBe(true);
    expect(group.childIds).toHaveLength(source.pages[source.pageOrder[0]!]!.childIds.length);
    expect(inserted.scene.pageSize).toEqual(target.pageSize);
    expect(inserted.scene.pageOrder).toEqual(target.pageOrder);
    expect(inserted.scene.pages['page-1']).toEqual(target.pages['page-1']);
    expect(inserted.scene.pages['page-2']).toEqual({ ...target.pages['page-2'], childIds: inserted.ids });
    for (const [id, element] of Object.entries(target.elements)) expect(inserted.scene.elements[id]).toEqual(element);
    const repeated = insertComponent(inserted.scene, 'page-2', source);
    expect(componentElementIds(repeated.scene, repeated.ids).some(id => members.includes(id))).toBe(false);
    expect(target).toEqual(before); expect(source).toEqual(sourceBefore);
  });

  it('preserves an existing source group and its nested world geometry during uniform placement', () => {
    const source = grouped();
    source.pages['page-1']!.childIds = ['outer']; delete source.elements.outside;
    const original = clonePoster(source), target = initialPosterScene(2); target.pageSize = { width: 540, height: 720 };
    const result = insertComponent(target, 'page-1', source, {}, {}, { x: 0, y: 0 }, '缩小组件');
    expect(pageElementIds(result.scene, 'page-1')).toHaveLength(Object.keys(source.elements).length);
    expect(result.scene.elements[result.ids[0]!]!.name).toBe('缩小组件');
    const sourceText = worldTransform(source, 'b');
    const copiedText = Object.entries(result.scene.elements).find(([, element]) => element.type === 'text')![0];
    const actual = worldTransform(result.scene, copiedText), ratio = Math.min(540 * .8 / 1080, 720 * .65 / 1440);
    actual.forEach((value, index) => expect(value).toBeCloseTo(sourceText[index]! * ratio));
    expect(source).toEqual(original);
  });

  it.each([1, 2] as const)('enforces the v%d element limit including the wrapper without mutating either scene', version => {
    const limit = posterLimitsForVersion(version).elements, target = initialPosterScene(version);
    for (let index = 0; index < limit - 3; index++) { const id = `kept-${index}`; target.elements[id] = shape(id); target.pages['page-1']!.childIds.push(id); }
    const source = initialPosterScene(version); source.pageSize = { width: 300, height: 180 };
    source.elements = { a: shape('A'), b: shape('B', 130) }; source.pages['page-1']!.childIds = ['a', 'b'];
    assertPosterScene(target); assertPosterScene(source);
    const before = clonePoster(target), sourceBefore = clonePoster(source);
    const allowed = insertComponent(target, 'page-1', source);
    expect(allowed.scene.schemaVersion).toBe(version); expect(Object.keys(allowed.scene.elements)).toHaveLength(limit);
    expect(componentElementIds(allowed.scene, allowed.ids)).toHaveLength(3);
    expect(allowed.scene.elements[allowed.ids[0]!]).toMatchObject({ type: 'group', childIds: expect.any(Array) });
    expect(target).toEqual(before); expect(source).toEqual(sourceBefore);
    target.elements.extra = shape('临界元素'); target.pages['page-1']!.childIds.push('extra');
    assertPosterScene(target); const crowdedBefore = clonePoster(target);
    expect(() => insertComponent(target, 'page-1', source)).toThrow(/预算|超限/);
    expect(target).toEqual(crowdedBefore); expect(source).toEqual(sourceBefore);
  });

  it('rejects empty, multipage and missing-target insertions without modifying input', () => {
    const target = grouped(), before = clonePoster(target), empty = initialPosterScene(2);
    expect(() => insertComponent(target, 'page-1', empty)).toThrow(/没有可插入/);
    const multiple = applyOperations(createTextComposition('promo-new', 2), [{ type: 'addPage', pageId: 'second' }]);
    expect(() => insertComponent(target, 'page-1', multiple)).toThrow(/只有一页/);
    expect(() => insertComponent(target, 'missing', createTextComposition('promo-new', 2))).toThrow(/目标页面/);
    expect(target).toEqual(before);
  });
});

describe('component selection and color scope', () => {
  it('deduplicates nested descendants and resolves canvas clicks to selected groups or explicit children', () => {
    const scene = grouped();
    expect(componentElementIds(scene, ['outer', 'a', 'inner', 'outer', 'missing'])).toEqual(['outer', 'inner', 'a', 'b', 'c']);
    expect(canvasSelectionTarget(scene, 'a', [])).toBe('outer');
    expect(canvasSelectionTarget(scene, 'a', ['inner'])).toBe('inner');
    expect(canvasSelectionTarget(scene, 'a', ['outer'])).toBe('outer');
    expect(canvasSelectionTarget(scene, 'a', ['a'])).toBe('a');
    expect(canvasSelectionTarget(scene, 'a', ['outer'], true)).toBe('a');
    expect(canvasSelectionTarget(scene, 'outside', [])).toBe('outside');
  });

  it('replaces only matching selected-tree RGB values, retaining alpha and every unrelated style', () => {
    const scene = grouped(), before = clonePoster(scene);
    expect(componentColors(scene, ['outer', 'a'])).toEqual(['#123456', '#abcdef']);
    const changed = recolorComponent(scene, ['outer', 'b'], '#123456', '#FEDCBA');
    expect(changed.elements.a).toMatchObject({ fill: '#fedcba80', stroke: '#fedcba' });
    expect(changed.elements.b).toMatchObject({ fill: '#fedcba', outline: { color: '#fedcba40', width: 1 }, shadow: { color: '#fedcba90', blur: 5, offsetX: 3, offsetY: 4 }, background: { color: '#ABCDEF', padding: 4, cornerRadius: 2 } });
    expect(changed.elements.c).toMatchObject({ fill: '#fedcba', stroke: '#ABCDEF' });
    expect(changed.elements.outside).toEqual(scene.elements.outside);
    for (const id of Object.keys(scene.elements)) expect(changed.elements[id]!.transform).toEqual(scene.elements[id]!.transform);
    expect(scene).toEqual(before);
    const childOnly = recolorComponent(scene, ['b'], '#123456', '#556677');
    expect(childOnly.elements.a).toEqual(scene.elements.a); expect(childOnly.elements.c).toEqual(scene.elements.c);
    expect(childOnly.elements.b).toMatchObject({ fill: '#556677' });
  });

  it('ignores invisible paint in the palette and leaves it unchanged when recoloring a visible RGB', () => {
    const scene = grouped();
    Object.assign(scene.elements.a!, { fill: '#12345600', stroke: 'transparent' });
    Object.assign(scene.elements.c!, { fill: 'transparent', stroke: '#FA1234', strokeWidth: 0.1 });
    const colors = componentColors(scene, ['outer']);
    expect(colors).not.toContain('transparent'); expect(colors).toContain('#fa1234');
    const changed = recolorComponent(scene, ['outer'], '#123456', '#102030');
    expect(changed.elements.a).toMatchObject({ fill: '#12345600', stroke: 'transparent' });
    expect(changed.elements.b).toMatchObject({ fill: '#102030' });
  });

  it('refuses locked descendants or ancestors atomically and rejects invalid replacement colors', () => {
    const descendantLocked = applyOperations(grouped(), [{ type: 'setLocked', elementId: 'b', locked: true }]);
    const before = clonePoster(descendantLocked);
    expect(() => recolorComponent(descendantLocked, ['outer'], '#123456', '#102030')).toThrow(/锁定/);
    expect(descendantLocked).toEqual(before);
    const ancestorLocked = applyOperations(grouped(), [{ type: 'setLocked', elementId: 'outer', locked: true }]);
    expect(() => recolorComponent(ancestorLocked, ['a'], '#123456', '#102030')).toThrow(/锁定/);
    expect(() => recolorComponent(grouped(), ['outer'], '#123456', 'red')).toThrow(/RGB/);
    const noMatch = recolorComponent(before, ['outside'], '#999999', '#102030');
    expect(noMatch).toEqual(before); expect(noMatch).not.toBe(before);
  });
});

describe('component extraction and native reuse', () => {
  it('extracts only a selected nested tree with style padding and preserves relative world transforms', () => {
    const source = grouped(), before = clonePoster(source), extracted = extractComponent(source, {}, ['inner', 'a']);
    assertPosterScene(extracted.scene);
    expect(extracted.name).toBe('内层组合'); expect(extracted.scene.pageOrder).toHaveLength(1);
    expect(extracted.scene.pages[extracted.scene.pageOrder[0]!]!.background).toBe('transparent');
    expect(Object.values(extracted.scene.elements)).toHaveLength(3);
    const captionId = Object.entries(extracted.scene.elements).find(([, element]) => element.type === 'text')![0];
    const shapeId = Object.entries(extracted.scene.elements).find(([, element]) => element.type === 'shape')![0];
    const caption = worldTransform(extracted.scene, captionId), original = worldTransform(source, 'b');
    expect(caption.slice(0, 4)).toEqual(original.slice(0, 4));
    expect(caption[4] - worldTransform(extracted.scene, shapeId)[4]).toBeCloseTo(original[4] - worldTransform(source, 'a')[4]);
    expect(caption[5] - worldTransform(extracted.scene, shapeId)[5]).toBeCloseTo(original[5] - worldTransform(source, 'a')[5]);
    for (const id of [captionId, shapeId]) { const box = boundsOf(extracted.scene, id); expect(box.x).toBeGreaterThanOrEqual(12); expect(box.y).toBeGreaterThanOrEqual(12); expect(box.x + box.width).toBeLessThan(extracted.scene.pageSize.width - 11); expect(box.y + box.height).toBeLessThan(extracted.scene.pageSize.height - 11); }
    expect(source).toEqual(before);
  });

  it.each([
    { name: 'rotated', transform: [Math.SQRT1_2, Math.SQRT1_2, -Math.SQRT1_2, Math.SQRT1_2, 400, 200] as const },
    { name: 'skewed', transform: [1.3, .4, .75, 1.1, 400, 200] as const },
    { name: 'reflected', transform: [-.8, .6, .6, .8, 400, 200] as const },
  ])('contains the full $name text background when extracting a component', ({ transform }) => {
    const source = initialPosterScene(2), padding = 100;
    source.fonts = { 'noto-bold': { ...BUILTIN_FONTS['noto-bold']! } };
    source.elements.title = { ...text(), transform: [...transform], background: { color: '#ABCDEF', padding, cornerRadius: 0 }, shadow: null, outline: null };
    source.pages['page-1']!.childIds = ['title'];
    const before = clonePoster(source), extracted = extractComponent(source, {}, ['title']);
    const copiedId = extracted.scene.pages['page-1']!.childIds[0]!, copied = extracted.scene.elements[copiedId]!, matrix = worldTransform(extracted.scene, copiedId);
    const corners = [[-padding, -padding], [copied.width + padding, -padding], [-padding, copied.height + padding], [copied.width + padding, copied.height + padding]];
    for (const [x, y] of corners) {
      const worldX = matrix[0] * x! + matrix[2] * y! + matrix[4], worldY = matrix[1] * x! + matrix[3] * y! + matrix[5];
      expect(worldX).toBeGreaterThanOrEqual(0); expect(worldY).toBeGreaterThanOrEqual(0);
      expect(worldX).toBeLessThanOrEqual(extracted.scene.pageSize.width); expect(worldY).toBeLessThanOrEqual(extracted.scene.pageSize.height);
    }
    expect(source).toEqual(before);
  });

  it('round-trips and reinserts selected image bytes without bringing unrelated assets or replacing the target design', async () => {
    const { scene, bytes } = imageScene();
    const groupedScene = applyOperations(scene, [{ type: 'groupElements', elementIds: ['photo', 'caption'], groupId: 'photo-group' }, { type: 'addElement', pageId: 'page-1', elementId: 'unselected', element: shape('无关元素') }]);
    const before = clonePoster(groupedScene), bytesBefore = bytes['shared-photo']!.slice();
    const extracted = extractComponent(groupedScene, bytes, ['photo-group', 'photo']);
    expect(Object.keys(extracted.scene.elements)).toHaveLength(3); expect(Object.keys(extracted.scene.assets)).toHaveLength(1);
    const exportBytes = await exportNativePoster(extracted.scene, extracted.bytes), reopened = await importNativePoster(exportBytes);
    expect(reopened).toEqual({ scene: extracted.scene, assets: extracted.bytes });
    const target = grouped(), targetBefore = clonePoster(target), inserted = insertComponent(target, 'page-1', reopened.scene, reopened.assets);
    const copiedImage = Object.values(inserted.scene.elements).find(element => element.type === 'image')!;
    if (copiedImage.type !== 'image' || !copiedImage.assetId) throw new Error('Expected retained image');
    expect(inserted.bytes[copiedImage.assetId]).toEqual(png); expect(inserted.bytes[copiedImage.assetId]).not.toBe(bytes['shared-photo']);
    expect(inserted.scene.assets[copiedImage.assetId]).toEqual(scene.assets['shared-photo']);
    expect(target).toEqual(targetBefore); expect(groupedScene).toEqual(before); expect(bytes['shared-photo']).toEqual(bytesBefore);
  });

  it('reimports a native component containing one locked layer and retains its protection inside the new wrapper', async () => {
    const source = applyOperations(grouped(), [{ type: 'setLocked', elementId: 'a', locked: true }]), sourceBefore = clonePoster(source);
    const extracted = extractComponent(source, {}, ['a']);
    const reopened = await importNativePoster(await exportNativePoster(extracted.scene, extracted.bytes)), importedBefore = clonePoster(reopened.scene);
    expect(Object.values(reopened.scene.elements)).toHaveLength(1);
    expect(Object.values(reopened.scene.elements)[0]).toMatchObject({ type: 'shape', locked: true });
    const target = applyOperations(grouped(), [{ type: 'setLocked', elementId: 'outside', locked: true }]), targetBefore = clonePoster(target);
    const inserted = insertComponent(target, 'page-1', reopened.scene, reopened.assets);
    assertPosterScene(inserted.scene);
    const wrapper = inserted.scene.elements[inserted.ids[0]!]!;
    expect(wrapper).toMatchObject({ type: 'group', locked: false });
    if (wrapper.type !== 'group') throw new Error('Expected wrapper group');
    expect(wrapper.childIds).toHaveLength(1);
    expect(inserted.scene.elements[wrapper.childIds[0]!]).toMatchObject({ type: 'shape', locked: true });
    expect(() => applyOperations(inserted.scene, [{ type: 'updateStyle', elementId: wrapper.childIds[0]!, patch: { fill: '#FFFFFF' } }])).toThrow(/锁定/);
    expect(inserted.scene.elements.outside).toEqual(target.elements.outside);
    expect(source).toEqual(sourceBefore); expect(target).toEqual(targetBefore); expect(reopened.scene).toEqual(importedBefore);
  });

  it('reimports multiple native roots with locked groups and descendants without losing any lock flags', async () => {
    const source = applyOperations(grouped(), [
      { type: 'setLocked', elementId: 'b', locked: true },
      { type: 'setLocked', elementId: 'inner', locked: true },
      { type: 'setLocked', elementId: 'c', locked: true },
    ]), sourceBefore = clonePoster(source);
    const extracted = extractComponent(source, {}, ['inner', 'b', 'c']);
    expect(extracted.scene.pages[extracted.scene.pageOrder[0]!]!.childIds).toHaveLength(2);
    const reopened = await importNativePoster(await exportNativePoster(extracted.scene, extracted.bytes)), importedBefore = clonePoster(reopened.scene);
    const target = applyOperations(grouped(), [{ type: 'setLocked', elementId: 'outer', locked: true }]), targetBefore = clonePoster(target);
    const inserted = insertComponent(target, 'page-1', reopened.scene, reopened.assets), wrapper = inserted.scene.elements[inserted.ids[0]!]!;
    assertPosterScene(inserted.scene);
    expect(wrapper).toMatchObject({ type: 'group', locked: false });
    if (wrapper.type !== 'group') throw new Error('Expected wrapper group');
    expect(wrapper.childIds).toHaveLength(2);
    const members = componentElementIds(inserted.scene, inserted.ids).map(id => inserted.scene.elements[id]!);
    expect(members).toHaveLength(5);
    expect(members.filter(element => element.locked)).toHaveLength(3);
    expect(members.find(element => element.type === 'text')).toMatchObject({ locked: true });
    expect(members.find(element => element.type === 'path')).toMatchObject({ locked: true });
    expect(members.find(element => element.type === 'shape')).toMatchObject({ locked: false });
    expect(members.filter(element => element.type === 'group' && element !== wrapper)).toMatchObject([{ locked: true }]);
    expect(() => recolorComponent(inserted.scene, inserted.ids, '#123456', '#FFFFFF')).toThrow(/锁定/);
    for (const [id, element] of Object.entries(target.elements)) expect(inserted.scene.elements[id]).toEqual(element);
    expect(source).toEqual(sourceBefore); expect(target).toEqual(targetBefore); expect(reopened.scene).toEqual(importedBefore);
  });

  it('reuses identical existing image bytes and avoids collisions with a different existing asset', () => {
    const source = imageScene(), target = imageScene();
    const reused = insertComponent(target.scene, 'page-1', source.scene, source.bytes, target.bytes);
    expect(Object.keys(reused.scene.assets)).toEqual(['shared-photo']); expect(reused.bytes).toEqual({});
    const otherBytes = { 'shared-photo': Uint8Array.from([...png, 0]) }, other = clonePoster(target.scene);
    other.assets['shared-photo']!.byteLength++;
    const inserted = insertComponent(other, 'page-1', source.scene, source.bytes, otherBytes);
    expect(Object.keys(inserted.scene.assets)).toHaveLength(2);
    const insertedImage = componentElementIds(inserted.scene, inserted.ids).map(id => inserted.scene.elements[id]).find(element => element.type === 'image')!;
    if (insertedImage.type !== 'image') throw new Error('Expected image');
    expect(insertedImage.assetId).not.toBe('shared-photo'); expect(inserted.bytes[insertedImage.assetId!]).toEqual(png);
    expect(inserted.scene.assets['shared-photo']).toEqual(other.assets['shared-photo']); expect(otherBytes['shared-photo']).toEqual(Uint8Array.from([...png, 0]));
  });

  it('rejects missing image bytes, stale extraction selections and oversized component frames atomically', () => {
    const source = imageScene(), target = grouped(), before = clonePoster(target), sourceBefore = clonePoster(source.scene);
    expect(() => insertComponent(target, 'page-1', source.scene)).toThrow(/字节/);
    expect(() => extractComponent(source.scene, {}, ['photo'])).toThrow(/字节/);
    expect(() => extractComponent(target, {}, ['missing'])).toThrow(/先选择/);
    const tooWide = applyOperations(initialPosterScene(2), [{ type: 'addElement', pageId: 'page-1', elementId: 'wide', element: { ...shape('超宽内容'), width: 5000 } }]);
    expect(() => extractComponent(tooWide, {}, ['wide'])).toThrow(/pageSize|4096/);
    expect(target).toEqual(before); expect(source.scene).toEqual(sourceBefore);
  });
});
