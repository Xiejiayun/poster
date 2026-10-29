import { describe, expect, it } from 'vitest';
import { Transform as KonvaTransform } from 'konva/lib/Util.js';
import { Group } from 'konva/lib/Group.js';
import { applyOperations, elementBase, initialPosterScene, invertTransform, multiplyTransform, worldTransform, type LegacyPosterDraftScene as PosterDraftScene, type LegacyPosterElement as PosterElement, type LegacyTextElement as TextElement, type Transform } from '../../packages/doctype-poster/src/index.js';
import { isEffectivelyLocked, resizedElementFrame, resizedElementStyle, type ElementResizeOptions } from '../../packages/view-poster/src/geometry.js';

function textElement(transform: Transform = [1, 0, 0, 1, 40, 80]): TextElement {
  return { ...elementBase('文字', 200, 100), transform, type: 'text', text: '中文标题', fontId: 'noto-regular', fontSize: 30, fill: '#123456', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' };
}
function grouped(): PosterDraftScene {
  return applyOperations(initialPosterScene(3), [
    { type: 'addElement', pageId: 'page-1', elementId: 'text-1', element: textElement() },
    { type: 'addElement', pageId: 'page-1', elementId: 'text-2', element: textElement([1, 0, 0, 1, 280, 80]) },
    { type: 'groupElements', elementIds: ['text-1', 'text-2'], groupId: 'group-1' },
  ]);
}
describe('effective geometry locks', () => {
  it('checks self, ancestors and descendants while allowing unlocked siblings', () => {
    const scene = applyOperations(grouped(), [{ type: 'setLocked', elementId: 'text-1', locked: true }]);
    expect(isEffectivelyLocked(scene, 'text-1')).toBe(true);
    expect(isEffectivelyLocked(scene, 'group-1')).toBe(true);
    expect(isEffectivelyLocked(scene, 'group-1', { descendants: false })).toBe(false);
    expect(isEffectivelyLocked(scene, 'text-2')).toBe(false);
    expect(isEffectivelyLocked(scene, 'deleted')).toBe(true);
    const locked = applyOperations(scene, [{ type: 'setLocked', elementId: 'group-1', locked: true }]);
    expect(isEffectivelyLocked(locked, 'text-2', { descendants: false })).toBe(true);
  });
  it('enforces nested group locks even when the locked child is hidden', () => {
    let scene = applyOperations(grouped(), [{ type: 'groupElements', elementIds: ['group-1'], groupId: 'outer' }, { type: 'updateStyle', elementId: 'text-1', patch: { hidden: true } }, { type: 'setLocked', elementId: 'text-1', locked: true }]);
    expect(isEffectivelyLocked(scene, 'outer')).toBe(true);
    scene = applyOperations(scene, [{ type: 'setLocked', elementId: 'text-1', locked: false }]);
    expect(isEffectivelyLocked(scene, 'outer')).toBe(false);
  });
});

function styledText(transform?: Transform): TextElement {
  return { ...textElement(transform), letterSpacing: 2, italic: true,
    outline: { color: '#202020', width: 3 }, background: { color: '#ffeeaa', padding: 5, cornerRadius: 10 },
    shadow: { color: '#00000080', blur: 4, offsetX: -6, offsetY: 8 },
  };
}
function withElement(element: PosterElement): PosterDraftScene {
  return applyOperations(initialPosterScene(3), [{ type: 'addElement', pageId: 'page-1', elementId: 'item', element }]);
}
/** Follow the editor boundary: normalize the local node, then commit model operations. */
function commitNodeTransform(scene: PosterDraftScene, id: string, matrix: Transform, options: ElementResizeOptions): PosterDraftScene {
  const node = new Group(new KonvaTransform([...matrix]).decompose());
  try {
    const resize = resizedElementStyle(scene.elements[id]!, node.scaleX(), node.scaleY(), options);
    node.scale({ x: resize.scaleX, y: resize.scaleY });
    return applyOperations(scene, [
      ...(resize.patch ? [{ type: 'updateStyle' as const, elementId: id, patch: resize.patch }] : []),
      { type: 'setTransform', elementId: id, transform: node.getTransform().getMatrix() as Transform },
    ]);
  } finally { node.destroy(); }
}

describe('text resize gestures', () => {
  it('scales corner typography and effects together without changing content or line-height', () => {
    const text = styledText(), source = structuredClone(text);
    const result = resizedElementStyle(text, 2, 2, { anchor: 'bottom-right', scaleText: true });
    expect(result).toEqual({ width: 400, height: 200, scaleX: 1, scaleY: 1, resized: true, patch: {
      width: 400, height: 200, fontSize: 60, letterSpacing: 4,
      outline: { color: '#202020', width: 6 }, background: { color: '#ffeeaa', padding: 10, cornerRadius: 20 },
      shadow: { color: '#00000080', blur: 8, offsetX: -12, offsetY: 16 },
    } });
    const committed = commitNodeTransform(withElement(text), 'item', [2, 0, 0, 2, 40, 80], { anchor: 'bottom-right', scaleText: true });
    expect(committed.elements.item).toMatchObject({ ...result.patch, text: '中文标题', fontId: 'noto-regular', lineHeight: 1.2, fill: '#123456', italic: true, transform: [1, 0, 0, 1, 40, 80] });
    expect(text).toEqual(source);
  });

  it.each([
    ['middle-left', 1.5, 1, 300, 100], ['middle-right', .5, 1, 100, 100],
    ['top-center', 1, 2, 200, 200], ['bottom-center', 1, .5, 200, 50],
  ] as const)('uses %s to resize the frame while retaining typography', (anchor, x, y, width, height) => {
    const text = styledText(), frame = resizedElementStyle(text, x, y, { anchor, scaleText: true });
    expect(frame.patch).toEqual({ width, height });
    const committed = applyOperations(withElement(text), [{ type: 'updateStyle', elementId: 'item', patch: frame.patch! }]);
    expect(committed.elements.item).toMatchObject({ fontSize: 30, letterSpacing: 2, outline: text.outline, background: text.background, shadow: text.shadow });
  });

  it('absorbs only the new proportional resize after an existing rotated, nonuniform scale', () => {
    const text = styledText([0, 2, -3, 0, 500, 200]);
    const result = resizedElementStyle(text, 3, 4.5, { anchor: 'top-left', scaleText: true });
    expect(result).toMatchObject({ width: 300, height: 150, scaleX: 2, scaleY: 3, patch: { fontSize: 45, letterSpacing: 3 } });
    expect(result.patch?.outline?.width).toBe(4.5);
    const committed = commitNodeTransform(withElement(text), 'item', [0, 3, -4.5, 0, 350, 125], { anchor: 'top-left', scaleText: true });
    const element = committed.elements.item as TextElement;
    expect(element.transform[1]).toBeCloseTo(2); expect(element.transform[2]).toBeCloseTo(-3);
    expect(element.fontSize * Math.abs(element.transform[2])).toBeCloseTo(135);
    expect(element.width * Math.abs(element.transform[1])).toBeCloseTo(600);
  });

  it('retains reflection and skew while scaling text only once', () => {
    const text = styledText([2, 0, 1, -3, 10, 20]);
    const committed = commitNodeTransform(withElement(text), 'item', [4, 0, 2, -6, 10, 20], { anchor: 'bottom-left', scaleText: true });
    expect(committed.elements.item).toMatchObject({ width: 400, height: 200, fontSize: 60 });
    committed.elements.item!.transform.forEach((value, index) => expect(value).toBeCloseTo(text.transform[index]!));
  });

  it('does not treat world rotation within a nonuniform parent as another text resize', () => {
    const scene = applyOperations(grouped(), [{ type: 'setTransform', elementId: 'group-1', transform: [2, 0, 0, 3, 50, 60] }]);
    const oldText = structuredClone(scene.elements['text-1']);
    const rotatedWorld = multiplyTransform([0, 1, -1, 0, 0, 0], worldTransform(scene, 'text-1'));
    const rotatedLocal = multiplyTransform(invertTransform(worldTransform(scene, 'group-1')), rotatedWorld);
    const local = new KonvaTransform(rotatedLocal).decompose();
    expect(local.scaleX).not.toBe(1); expect(local.scaleY).not.toBe(1);
    const result = resizedElementStyle(scene.elements['text-1']!, local.scaleX, local.scaleY, { anchor: 'rotater', scaleText: true });
    expect(result.patch).toBeNull(); expect(result.scaleX).toBe(local.scaleX); expect(result.scaleY).toBe(local.scaleY);
    const committed = commitNodeTransform(scene, 'text-1', rotatedLocal, { anchor: 'rotater', scaleText: true });
    expect(committed.elements['text-1']).toMatchObject({ width: oldText!.width, height: oldText!.height, fontSize: 30 });
    worldTransform(committed, 'text-1').forEach((value, index) => expect(value).toBeCloseTo(rotatedWorld[index]!));
    expect(committed.elements['group-1']).toEqual(scene.elements['group-1']);
  });

  it('keeps a later rotation and repeated corner resize independent', () => {
    let scene = commitNodeTransform(withElement(styledText()), 'item', [2, 0, 0, 2, 40, 80], { anchor: 'bottom-right', scaleText: true });
    scene = commitNodeTransform(scene, 'item', [0, 1, -1, 0, 40, 80], { anchor: 'rotater', scaleText: true });
    expect(scene.elements.item).toMatchObject({ width: 400, height: 200, fontSize: 60 });
    scene = commitNodeTransform(scene, 'item', [0, 1.5, -1.5, 0, 40, 80], { anchor: 'bottom-right', scaleText: true });
    expect(scene.elements.item).toMatchObject({ width: 600, height: 300, fontSize: 90, letterSpacing: 6 });
  });

  it('ignores decomposition noise and keeps an unclassified gesture in its transform', () => {
    expect(resizedElementStyle(styledText(), 1 + 1e-9, 1 - 1e-9, { anchor: 'bottom-right', scaleText: true }).patch).toBeNull();
    expect(resizedElementStyle(styledText(), 1.7, .8, { anchor: null, scaleText: true })).toMatchObject({ scaleX: 1.7, scaleY: .8, resized: false, patch: null });
    expect(() => resizedElementStyle(styledText(), 2, 3, { anchor: 'bottom-right', scaleText: true })).toThrow(/等比缩放/);
    expect(resizedElementStyle(styledText(), 2, 2, { anchor: 'bottom-right', scaleText: false }).patch).toEqual({ width: 400, height: 200 });
  });

  it.each([
    [{ fontSize: 300 }, 2, '字号'], [{ fontSize: 1 }, .5, '字号'],
    [{ letterSpacing: -15 }, 2, '字距'], [{ letterSpacing: 150 }, 2, '字距'],
    [{ outline: { color: '#000000', width: 40 } }, 2, '描边'],
    [{ background: { color: '#ffffff', padding: 80, cornerRadius: 10 } }, 2, '边距'],
    [{ background: { color: '#ffffff', padding: 5, cornerRadius: 300 } }, 2, '圆角'],
    [{ shadow: { color: '#000000', blur: 120, offsetX: 0, offsetY: 0 } }, 2, '模糊'],
    [{ shadow: { color: '#000000', blur: 4, offsetX: -600, offsetY: 0 } }, 2, '横向偏移'],
    [{ shadow: { color: '#000000', blur: 4, offsetX: 0, offsetY: 600 } }, 2, '纵向偏移'],
    [{ width: 40000 }, 2, '宽度'], [{ height: .1 }, .5, '高度'],
  ] as const)('rejects an out-of-range proportional style without mutating the source (%j)', (overrides, scale, label) => {
    const text = { ...styledText(), ...overrides } as TextElement, before = structuredClone(text);
    expect(() => resizedElementStyle(text, scale, scale, { anchor: 'bottom-right', scaleText: true })).toThrow(label);
    expect(text).toEqual(before);
  });
});

describe('path resize geometry', () => {
  const pathElement = (): PosterElement => ({ ...elementBase('矢量图标', 80, 40, 10, 20), transform: [2, 0, 0, 2, 10, 20], type: 'path', points: [0, 0, 80, 40, 40, 20], fill: '#445566', stroke: '#112233', strokeWidth: 4, closed: false, shadow: { color: '#00000080', blur: 3, offsetX: 4, offsetY: -5 } });

  it('rescales local path coordinates exactly once through updateStyle and preserves stroke proportions', () => {
    const element = pathElement(), before = structuredClone(element);
    const resized = resizedElementStyle(element, 4, 4, { anchor: 'bottom-right' });
    expect(resized.patch).toEqual({ width: 160, height: 80, strokeWidth: 8, shadow: { color: '#00000080', blur: 6, offsetX: 8, offsetY: -10 } });
    const committed = commitNodeTransform(withElement(element), 'item', [4, 0, 0, 4, 10, 20], { anchor: 'bottom-right' });
    const path = committed.elements.item;
    expect(path).toMatchObject({ width: 160, height: 80, points: [0, 0, 160, 80, 80, 40], strokeWidth: 8, transform: [2, 0, 0, 2, 10, 20] });
    expect(new KonvaTransform(path!.transform).point({ x: 160, y: 80 })).toEqual({ x: 330, y: 180 });
    expect(element).toEqual(before);
  });

  it('keeps anisotropic path scaling in the matrix so its stroke and geometry cannot disagree', () => {
    const element = pathElement();
    expect(resizedElementStyle(element, 3, 1, { anchor: 'middle-right' })).toMatchObject({ width: 80, height: 40, scaleX: 3, scaleY: 1, resized: false, patch: null });
    const committed = commitNodeTransform(withElement(element), 'item', [3, 0, 0, 1, 10, 20], { anchor: 'middle-right' });
    expect(committed.elements.item).toMatchObject({ points: [0, 0, 80, 40, 40, 20], strokeWidth: 4, transform: [3, 0, 0, 1, 10, 20] });
    expect(new KonvaTransform(committed.elements.item!.transform).point({ x: 80, y: 40 })).toEqual({ x: 250, y: 60 });
  });

  it('rejects oversized points, strokes and invalid input scales before committing any change', () => {
    const path = pathElement(); if (path.type !== 'path') throw new Error('Expected path');
    expect(() => resizedElementStyle({ ...path, points: [0, 0, 65530, 10] }, 4, 4, { anchor: 'bottom-right' })).toThrow(/路径坐标/);
    expect(() => resizedElementStyle({ ...path, strokeWidth: 300 }, 4, 4, { anchor: 'bottom-right' })).toThrow(/路径线宽/);
    for (const invalid of [0, NaN, Infinity]) expect(() => resizedElementStyle(path, invalid, 2, { anchor: 'bottom-right' })).toThrow();
    expect(() => resizedElementStyle(path, -2, 2, { anchor: 'bottom-right' })).toThrow(/翻转/);
  });

  it('leaves a scaled group and its descendants entirely in their transform hierarchy', () => {
    const scene = grouped(), group = scene.elements['group-1']!;
    expect(resizedElementStyle(group, 3, 2, { anchor: 'bottom-right', scaleText: true })).toEqual({ width: group.width, height: group.height, scaleX: 3, scaleY: 2, resized: false, patch: null });
    expect(scene.elements['text-1']).toMatchObject({ width: 200, height: 100, fontSize: 30 });
  });
});
describe('frame resizing preserves prior matrix scale', () => {
  it('keeps text glyph scale when rotating after a group has been scaled and ungrouped', () => {
    const scaled = applyOperations(grouped(), [{ type: 'setTransform', elementId: 'group-1', transform: [0, 2, -2, 0, 600, 100] }, { type: 'ungroupElements', elementId: 'group-1' }]);
    const text = scaled.elements['text-1']!, before = worldTransform(scaled, 'text-1');
    const node = new KonvaTransform(before).decompose();
    const frame = resizedElementFrame(text, node.scaleX, node.scaleY);
    expect(frame).toEqual({ width: text.width, height: text.height, scaleX: 2, scaleY: 2, resized: false });
    expect(text.type === 'text' && text.fontSize * frame.scaleY).toBe(60);
  });
  it('absorbs only the new resize into text frame geometry, retaining the original visual scale', () => {
    const text = textElement([2, 0, 0, 3, 10, 20]);
    expect(resizedElementFrame(text, 3, 6)).toEqual({ width: 300, height: 200, scaleX: 2, scaleY: 3, resized: true });
    expect(text.type === 'text' && text.fontSize).toBe(30);
  });
  it('preserves signed reflection scale and the skew decomposition baseline', () => {
    const reflected = textElement([2, 0, 1, -3, 0, 0]);
    const base = new KonvaTransform([...reflected.transform]).decompose();
    expect(base.skewX).not.toBe(0);
    expect(resizedElementFrame(reflected, base.scaleX, base.scaleY)).toEqual({ width: 200, height: 100, scaleX: 2, scaleY: -3, resized: false });
    expect(resizedElementFrame(reflected, base.scaleX * 2, base.scaleY * 1.5)).toEqual({ width: 400, height: 150, scaleX: 2, scaleY: -3, resized: true });
    expect(() => resizedElementFrame(reflected, base.scaleX, -base.scaleY)).toThrow(/翻转/);
  });
  it('reports no image resize for a pure rotation or tiny decomposition noise, preserving the existing crop', () => {
    const image: PosterElement = { ...elementBase('图片', 400, 300), transform: [0, 2, -3, 0, 600, 10], type: 'image', assetId: 'photo', fit: 'cover', crop: { x: .25, y: .3, width: .5, height: .4 } };
    const crop = structuredClone(image.crop), frame = resizedElementFrame(image, 2 + 1e-9, 3 - 1e-9);
    expect(frame.resized).toBe(false); expect(frame.width).toBe(400); expect(frame.height).toBe(300); expect(image.crop).toEqual(crop);
  });
  it('leaves group scaling in its transform and rejects zero or nonfinite scales', () => {
    const group = grouped().elements['group-1']!;
    expect(resizedElementFrame(group, 3, 2)).toEqual({ width: group.width, height: group.height, scaleX: 3, scaleY: 2, resized: false });
    expect(() => resizedElementFrame(textElement(), 0, 1)).toThrow();
    expect(() => resizedElementFrame(textElement(), Number.NaN, 1)).toThrow();
  });
});
