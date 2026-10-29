import { describe, expect, it } from 'vitest';
import { applyOperations } from '../../packages/doctype-poster/src/operations.js';
import { clonePoster } from '../../packages/doctype-poster/src/model.js';
import { assertPosterScene } from '../../packages/doctype-poster/src/validation.js';
import { exportNativePoster, importNativePoster } from '../../packages/doctype-poster/src/native.js';
import { createVectorIcon, VECTOR_ICONS } from '../../packages/doctype-poster/src/vector-icons.js';

describe('Editable native vector icon library', () => {
  it('provides 72 distinct searchable icons in eight balanced categories', () => {
    expect(VECTOR_ICONS).toHaveLength(72);
    expect(new Set(VECTOR_ICONS.map(icon => icon.id)).size).toBe(72);
    expect(new Set(VECTOR_ICONS.map(icon => icon.name)).size).toBe(72);
    const categories = [...new Set(VECTOR_ICONS.map(icon => icon.category))];
    expect(categories).toHaveLength(8);
    for (const category of categories) expect(VECTOR_ICONS.filter(icon => icon.category === category)).toHaveLength(9);
    for (const icon of VECTOR_ICONS) {
      expect(icon.name).toMatch(/[\u4e00-\u9fff]/);
      expect(icon.tags.length).toBeGreaterThanOrEqual(3);
      expect(new Set(icon.tags).size).toBe(icon.tags.length);
      expect([icon.width, icon.height]).toEqual([240, 240]);
    }
    const geometry = VECTOR_ICONS.map(icon => Object.values(createVectorIcon(icon.id, 3).elements).map(({ name: _name, ...element }) => element));
    expect(new Set(geometry.map(value => JSON.stringify(value))).size).toBe(72);
  });

  it.each(VECTOR_ICONS)('$name is a transparent scene of a few independently editable colored components', icon => {
    const scene = createVectorIcon(icon.id, 3), elements = Object.values(scene.elements);
    assertPosterScene(scene);
    expect(scene.pageSize).toEqual({ width: 240, height: 240 });
    expect(scene.pageOrder).toHaveLength(1);
    expect(scene.pages[scene.pageOrder[0]!]).toMatchObject({ name: icon.name, background: 'transparent', childIds: Object.keys(scene.elements) });
    expect(scene.assets).toEqual({}); expect(scene.fonts).toEqual({});
    expect(elements.length).toBeGreaterThanOrEqual(2); expect(elements.length).toBeLessThanOrEqual(12);
    const colors = new Set<string>();
    for (const element of elements) {
      expect(['shape', 'path']).toContain(element.type);
      expect(element).toMatchObject({ opacity: 1, locked: false, hidden: false });
      if (element.type !== 'shape' && element.type !== 'path') throw new Error('Vector icons must use native primitives');
      for (const color of [element.fill, element.stroke]) if (color !== 'transparent') { expect(color).toMatch(/^#[A-F0-9]{6}$/); colors.add(color); }
      expect(element.fill !== 'transparent' || (element.stroke !== 'transparent' && element.strokeWidth > 0)).toBe(true);
      if (element.type === 'path') for (let i = 0; i < element.points.length; i++) {
        expect(element.points[i]).toBeGreaterThanOrEqual(-.001);
        expect(element.points[i]).toBeLessThanOrEqual((i % 2 ? element.height : element.width) + .001);
      }
    }
    expect(colors.size).toBeGreaterThanOrEqual(2); expect(colors.size).toBeLessThanOrEqual(4);
  });

  it.each(VECTOR_ICONS)('$name recolors one component without changing its neighbors or shared source data', icon => {
    const scene = createVectorIcon(icon.id, 3), before = clonePoster(scene), [id, part] = Object.entries(scene.elements)[0]!;
    if (part.type !== 'shape' && part.type !== 'path') throw new Error('Expected a native vector component');
    const key = part.fill === 'transparent' ? 'stroke' : 'fill';
    const changed = applyOperations(scene, [{ type: 'updateStyle', elementId: id, patch: { [key]: '#A34761' } }]);
    assertPosterScene(changed);
    expect(changed.elements[id]).toMatchObject({ [key]: '#A34761', transform: part.transform, width: part.width, height: part.height });
    expect(Object.entries(changed.elements).filter(([elementId, element]) => JSON.stringify(element) !== JSON.stringify(scene.elements[elementId]))).toHaveLength(1);
    expect(scene).toEqual(before);
    const fresh = createVectorIcon(icon.id, 3); expect(fresh).toEqual(before);
    expect(fresh.elements[id]).not.toBe(scene.elements[id]);
    const pathId = Object.keys(scene.elements).find(elementId => scene.elements[elementId]!.type === 'path');
    if (pathId) {
      const first = scene.elements[pathId], second = fresh.elements[pathId];
      if (first.type === 'path' && second.type === 'path') expect(first.points).not.toBe(second.points);
    }
  });

  it.each(VECTOR_ICONS)('$name keeps component geometry and layer order after a native export/import', async icon => {
    const scene = createVectorIcon(icon.id, 3), encoded = await exportNativePoster(scene, {}), restored = await importNativePoster(encoded);
    expect(restored.scene).toEqual(scene); expect(restored.assets).toEqual({});
    expect(Object.values(restored.scene.elements).every(element => element.type === 'shape' || element.type === 'path')).toBe(true);
    expect(encoded.byteLength).toBeLessThan(100_000);
  });

  it('rejects unknown and inherited object-property identifiers', () => {
    for (const id of ['unknown', '', 'constructor', '__proto__']) expect(() => createVectorIcon(id, 3)).toThrow('未知矢量图标');
  });
});
