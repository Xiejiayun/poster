import { describe, expect, it } from 'vitest';
import type { ImageElement, PathElement, PosterDraftScene, ShapeElement, TextElement } from '../../packages/doctype-poster/src/model-v3.js';
import {
  applyOperations, clonePoster, elementBase, fullCrop, initialPosterScene, multiplyTransform, worldTransform,
} from '../../packages/doctype-poster/src/index.js';
import { captureStyle, movePageBefore, pasteStyle, recolorPage, resizeDesign } from '../../packages/view-poster/src/design-actions.js';

function text(name: string, value: string, x = 20): TextElement {
  return { ...elementBase(name, 300, 100, x, 90), type: 'text', text: value, fontId: 'noto-regular', fontSize: 30, fill: '#123456', lineHeight: 1.3, letterSpacing: 1, align: 'left', verticalAlign: 'top' };
}
function shape(): ShapeElement {
  return { ...elementBase('形状', 120, 80, 300, 60), type: 'shape', kind: 'rect', fill: '#445566', stroke: '#123456', strokeWidth: 2, cornerRadius: 5 };
}
function design(): PosterDraftScene {
  return applyOperations(initialPosterScene(3), [
    { type: 'addElement', pageId: 'page-1', elementId: 'source', element: { ...text('样式来源', '原文'), fontId: 'noto-bold', fontSize: 58, fill: '#AABBCC', opacity: .7, italic: true, underline: true, strikethrough: true, shadow: { color: '#203040', blur: 10, offsetX: 2, offsetY: 4 }, outline: { color: '#112233', width: 3 }, background: { color: '#FFEEDD', padding: 8, cornerRadius: 12 } } },
    { type: 'addElement', pageId: 'page-1', elementId: 'target', element: text('目标', '保持的文字', 240) },
    { type: 'addElement', pageId: 'page-1', elementId: 'shape', element: shape() },
    { type: 'addPage', pageId: 'page-2' }, { type: 'addPage', pageId: 'page-3' },
  ]);
}

describe('style clipboard', () => {
  it('copies text appearance including effects without replacing target text, name, size, position or slot state', () => {
    const original = design(), before = clonePoster(original);
    const result = applyOperations(original, pasteStyle(original, ['target'], captureStyle(original.elements.source!)));
    const target = result.elements.target as TextElement, old = original.elements.target as TextElement;
    expect(target.text).toBe(old.text); expect(target.name).toBe(old.name); expect(target.width).toBe(old.width); expect(target.height).toBe(old.height);
    expect(target.transform).toEqual(old.transform); expect(target.locked).toBe(old.locked); expect(target.hidden).toBe(old.hidden);
    expect(captureStyle(target)).toEqual(captureStyle(original.elements.source!));
    expect(original).toEqual(before);
  });
  it('resets optional decorations to defaults and keeps clipboard nested objects independent', () => {
    const original = design(), clipboard = captureStyle(original.elements.source!);
    (original.elements.source as TextElement).shadow!.blur = 99;
    expect((clipboard.patch.shadow as { blur: number }).blur).toBe(10);
    const plain = captureStyle(text('普通', '普通'));
    const result = applyOperations(original, pasteStyle(original, ['source'], plain));
    const source = result.elements.source as TextElement;
    expect(source.italic).toBe(false); expect(source.underline).toBe(false); expect(source.strikethrough).toBe(false);
    expect(source.shadow).toBeNull(); expect(source.outline).toBeNull(); expect(source.background).toBeNull();
  });
  it('does not replace a shape kind, image pixels/crop or path points while pasting corresponding styles', () => {
    let original = design();
    const image: ImageElement = { ...elementBase('图片', 240, 160), type: 'image', assetId: null, fit: 'contain', crop: fullCrop(), slot: { key: 'image', label: '图片', state: 'placeholder' } };
    const path: PathElement = { ...elementBase('笔画', 100, 50), type: 'path', points: [0, 0, 50, 50, 100, 10], stroke: '#112233', strokeWidth: 5, closed: true, fill: '#FFFFFF' };
    original = applyOperations(original, [
      { type: 'addElement', pageId: 'page-1', elementId: 'image', element: image },
      { type: 'addElement', pageId: 'page-1', elementId: 'path', element: path },
    ]);
    const shapeResult = applyOperations(original, pasteStyle(original, ['shape'], captureStyle({ ...shape(), kind: 'star', fill: '#FFCCAA', width: 900 })));
    expect((shapeResult.elements.shape as ShapeElement).kind).toBe('rect'); expect(shapeResult.elements.shape!.width).toBe(120);
    const imageResult = applyOperations(original, pasteStyle(original, ['image'], captureStyle({ ...image, assetId: 'unrelated', fit: 'cover', mask: 'ellipse', crop: { x: .1, y: .2, width: .6, height: .5 }, adjustments: { brightness: .5, contrast: 12, saturation: .2, grayscale: true } })));
    const afterImage = imageResult.elements.image as ImageElement;
    expect(afterImage.assetId).toBeNull(); expect(afterImage.fit).toBe('contain'); expect(afterImage.crop).toEqual(fullCrop()); expect(afterImage.slot).toEqual(image.slot); expect(afterImage.mask).toBe('ellipse');
    const pathResult = applyOperations(original, pasteStyle(original, ['path'], captureStyle({ ...path, points: [0, 0, 100, 50], closed: false, strokeWidth: 12 })));
    expect((pathResult.elements.path as PathElement).points).toEqual(path.points); expect((pathResult.elements.path as PathElement).closed).toBe(true); expect((pathResult.elements.path as PathElement).strokeWidth).toBe(12);
  });
  it('rejects mixed types, no targets and inherited or descendant locks before applying any changes', () => {
    const original = design(), clipboard = captureStyle(original.elements.source!);
    expect(() => pasteStyle(original, [], clipboard)).toThrow(/相同类型/);
    expect(() => pasteStyle(original, ['target', 'shape'], clipboard)).toThrow(/相同类型/);
    const locked = applyOperations(original, [{ type: 'setLocked', elementId: 'target', locked: true }]);
    expect(() => pasteStyle(locked, ['source', 'target'], clipboard)).toThrow(/解锁/);
    const group = applyOperations(original, [{ type: 'groupElements', elementIds: ['source', 'target'], groupId: 'group' }, { type: 'setLocked', elementId: 'group', locked: true }]);
    expect(() => pasteStyle(group, ['target'], clipboard)).toThrow(/解锁/);
    const childLocked = applyOperations(original, [{ type: 'groupElements', elementIds: ['source', 'target'], groupId: 'group' }, { type: 'setLocked', elementId: 'target', locked: true }]);
    expect(() => pasteStyle(childLocked, ['group'], captureStyle(childLocked.elements.group!))).toThrow(/解锁/);
  });
});

describe('page resize and order', () => {
  it('scales every page root once and centers the design while preserving nested local transforms', () => {
    const original = applyOperations(design(), [
      { type: 'groupElements', elementIds: ['source', 'target'], groupId: 'inner' },
      { type: 'groupElements', elementIds: ['inner', 'shape'], groupId: 'outer' },
      { type: 'setTransform', elementId: 'outer', transform: [1.3, .2, -.4, .9, 170, 95] },
      { type: 'addElement', pageId: 'page-2', elementId: 'second', element: shape() },
    ]);
    const before = clonePoster(original), result = resizeDesign(original, 2160, 2160, true);
    expect(result.pageSize).toEqual({ width: 2160, height: 2160 });
    // Original 1080×1440 fits at 1.5× with 270px horizontal margin.
    const scale: [number, number, number, number, number, number] = [1.5, 0, 0, 1.5, 270, 0];
    expect(result.elements.outer!.transform).toEqual(multiplyTransform(scale, original.elements.outer!.transform));
    expect(result.elements.second!.transform).toEqual(multiplyTransform(scale, original.elements.second!.transform));
    for (const id of ['inner', 'source', 'target', 'shape']) expect(result.elements[id]!.transform).toEqual(original.elements[id]!.transform);
    const actual = worldTransform(result, 'source'), expected = multiplyTransform(scale, worldTransform(original, 'source'));
    actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index]!));
    expect(original).toEqual(before);
  });
  it('resizes page boundaries without moving content and rejects fitting any locked content', () => {
    const original = applyOperations(design(), [{ type: 'setLocked', elementId: 'source', locked: true }]), before = clonePoster(original);
    const result = resizeDesign(original, 800, 1200, false);
    expect(result.elements).toEqual(original.elements); expect(result.pageSize).toEqual({ width: 800, height: 1200 });
    expect(() => resizeDesign(original, 800, 1200, true)).toThrow(/解锁/);
    for (const dimension of [0, 63, 4097, NaN, Infinity, 200.5]) expect(() => resizeDesign(original, dimension, 1200, false)).toThrow();
    expect(original).toEqual(before);
  });
  it.each([{ version: 1 as const, count: 200 }, { version: 2 as const, count: 2000 }])('fits the maximum root count in format $version without exceeding its operation batch limit', ({ version, count }) => {
    const original = initialPosterScene(version);
    for (let index = 0; index < count; index++) { const id = `shape-${index}`; original.elements[id] = shape(); original.pages['page-1'].childIds.push(id); }
    const result = resizeDesign(original, 2160, 2880, true);
    expect(Object.keys(result.elements)).toHaveLength(count); expect(result.elements[`shape-${count - 1}`]!.transform).toEqual([2, 0, 0, 2, 600, 120]);
    expect(result.schemaVersion).toBe(version); expect(original.elements[`shape-${count - 1}`]!.transform).toEqual([1, 0, 0, 1, 300, 60]);
  }, 30_000);
  it('moves pages in both directions without dropping, duplicating or mutating existing page IDs', () => {
    const original = design(), before = clonePoster(original);
    expect(applyOperations(original, [movePageBefore(original, 'page-3', 'page-1')]).pageOrder).toEqual(['page-3', 'page-1', 'page-2']);
    expect(applyOperations(original, [movePageBefore(original, 'page-1', 'page-3')]).pageOrder).toEqual(['page-2', 'page-1', 'page-3']);
    expect(movePageBefore(original, 'page-2', 'page-2')).toEqual({ type: 'reorderPages', pageIds: ['page-1', 'page-2', 'page-3'] });
    expect(() => movePageBefore(original, 'missing', 'page-1')).toThrow(/页面不存在/);
    expect(() => movePageBefore(original, 'page-1', 'missing')).toThrow(/页面不存在/);
    expect(original).toEqual(before);
  });
});

describe('page palettes', () => {
  const palette = ['#FFFFEE', '#88AACC', '#AB2233', '#112233'];
  it.each([{ version: 1 as const, count: 200 }, { version: 2 as const, count: 2000 }])('recolors the full capacity of format $version and its background atomically', ({ version, count }) => {
    const original = initialPosterScene(version);
    for (let index = 0; index < count; index++) { const id = `shape-${index}`; original.elements[id] = shape(); original.pages['page-1'].childIds.push(id); }
    const before = clonePoster(original), result = recolorPage(original, 'page-1', palette);
    expect(result.pages['page-1']!.background).toBe('#FFFFEE');
    expect(Object.keys(result.elements)).toHaveLength(count); expect(result.schemaVersion).toBe(version);
    expect(Object.values(result.elements).every(e => e.type === 'shape' && typeof e.fill === 'string' && palette.includes(e.fill) && e.fill !== '#445566')).toBe(true);
    expect(result.elements[`shape-${count - 1}`]!.transform).toEqual(original.elements[`shape-${count - 1}`]!.transform);
    expect(original).toEqual(before);
  }, 30_000);
  it('preserves locked or hidden subtrees and all other pages while keeping existing palette ordering', () => {
    const original = applyOperations(design(), [
      { type: 'groupElements', elementIds: ['source', 'target'], groupId: 'group' },
      { type: 'setLocked', elementId: 'group', locked: true },
      { type: 'addElement', pageId: 'page-2', elementId: 'other', element: text('其他页', '保持不变') },
    ]), before = clonePoster(original), result = recolorPage(original, 'page-1', palette);
    expect(result.elements.source).toEqual(original.elements.source); expect(result.elements.target).toEqual(original.elements.target);
    expect(result.elements.other).toEqual(original.elements.other); expect(result.pages['page-2']).toEqual(original.pages['page-2']);
    expect((result.elements.shape as ShapeElement).fill).toBe(palette[2]);
    expect(original).toEqual(before);
    const hidden = applyOperations(original, [{ type: 'setLocked', elementId: 'group', locked: false }, { type: 'updateStyle', elementId: 'group', patch: { hidden: true } }]);
    const hiddenResult = recolorPage(hidden, 'page-1', palette);
    expect(hiddenResult.elements.source).toEqual(hidden.elements.source); expect(hiddenResult.elements.target).toEqual(hidden.elements.target);
    const visibleResult = recolorPage(design(), 'page-1', palette);
    expect((visibleResult.elements.source as TextElement).fill).toBe(palette[3]);
    expect((visibleResult.elements.target as TextElement).fill).toBe(palette[3]);
  });
  it('rejects missing pages and invalid palettes without modifying the source', () => {
    const original = design(), before = clonePoster(original);
    expect(() => recolorPage(original, 'missing', palette)).toThrow(/页面不存在/);
    for (const invalid of [[], ['#FFFFFF'], ['#FFFFFF', 'invalid'], ['#FFFFFF', 'red']]) expect(() => recolorPage(original, 'page-1', invalid)).toThrow(/有效颜色/);
    expect(original).toEqual(before);
  });
});
