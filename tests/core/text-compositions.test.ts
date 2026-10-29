import { describe, expect, it } from 'vitest';
import { applyOperations, assertPosterScene, clonePoster, exportNativePoster, importNativePoster } from '../../packages/doctype-poster/src/index.js';
import { BADGE_COMPONENTS, createBadgeComponent, createTextComposition, TEXT_COMPOSITIONS } from '../../packages/doctype-poster/src/text-compositions.js';

const components = [...TEXT_COMPOSITIONS.map(item => ({ ...item, create: createTextComposition })), ...BADGE_COMPONENTS.map(item => ({ ...item, create: createBadgeComponent }))];

describe('Editable text compositions and information badges', () => {
  it('provides 24 searchable text layouts and 12 searchable badge layouts with distinct IDs', () => {
    expect(TEXT_COMPOSITIONS).toHaveLength(24); expect(BADGE_COMPONENTS).toHaveLength(12);
    expect(new Set(components.map(item => item.id)).size).toBe(36);
    expect(new Set(TEXT_COMPOSITIONS.map(item => item.category))).toEqual(new Set(['杂志', '现代', '促销', '邀请', '引用', '日期']));
    for (const component of components) {
      expect(component.name.length).toBeGreaterThan(0);
      expect(component.tags.length).toBeGreaterThanOrEqual(3);
      expect(component.tags.every(tag => typeof tag === 'string' && tag.length > 0)).toBe(true);
    }
    // Geometry, hierarchy and font choices must vary, rather than supplying only color variants.
    const layouts = components.map(component => Object.values(component.create(component.id, 3).elements).map(element => ({
      type: element.type, transform: element.transform, width: element.width, height: element.height,
      ...(element.type === 'text' ? { fontId: element.fontId, fontSize: element.fontSize, align: element.align } : {}),
    })));
    expect(new Set(layouts.map(layout => JSON.stringify(layout))).size).toBe(36);
  });

  it.each(components)('$name creates a transparent, bounded component using only independent editable layers', component => {
    const scene = component.create(component.id, 3);
    assertPosterScene(scene);
    expect(scene.pageSize).toEqual({ width: component.width, height: component.height });
    expect(scene.pageOrder).toEqual(['component-page']);
    expect(scene.pages['component-page']).toMatchObject({ name: component.name, background: 'transparent' });
    expect(scene.assets).toEqual({});
    const elements = Object.values(scene.elements);
    expect(elements.length).toBeGreaterThanOrEqual(3); expect(elements.length).toBeLessThanOrEqual(10);
    expect(elements.every(element => ['text', 'shape', 'path'].includes(element.type) && !element.hidden && !element.locked)).toBe(true);
    expect(scene.pages['component-page']!.childIds).toEqual(Object.keys(scene.elements));
    expect(elements.filter(element => element.type === 'text').length).toBeGreaterThanOrEqual(2);
    for (const element of elements) if (element.type === 'text') {
      expect(scene.fonts[element.fontId]).toBeDefined();
      expect(element.slot).toMatchObject({ state: 'placeholder', label: element.name });
    }
  });

  it.each(components)('$name has deterministic local IDs and independent state across creations', component => {
    const first = component.create(component.id, 3), second = component.create(component.id, 3);
    expect(first).toEqual(second); expect(first).not.toBe(second);
    const firstId = first.pages['component-page']!.childIds[0]!;
    first.elements[firstId]!.name = '已修改';
    expect(second.elements[firstId]!.name).not.toBe('已修改');
    first.fonts['noto-regular']!.family = '已修改';
    expect(second.fonts['noto-regular']!.family).toBe('Noto Sans SC');
    expect(component.create(component.id, 3)).toEqual(second);
  });

  it.each(components)('$name permits independent text and style edits and preserves the result in native files', async component => {
    const scene = component.create(component.id, 3), before = clonePoster(scene);
    const [textId] = Object.entries(scene.elements).find(([, element]) => element.type === 'text')!;
    const revised = applyOperations(scene, [
      { type: 'updateText', elementId: textId, text: '自定义文字' },
      { type: 'updateStyle', elementId: textId, patch: { fill: '#336699' } },
    ]);
    assertPosterScene(revised);
    expect(revised.elements[textId]).toMatchObject({ text: '自定义文字', fill: '#336699', slot: { state: 'filled' } });
    expect(Object.entries(revised.elements).filter(([id, element]) => JSON.stringify(element) !== JSON.stringify(scene.elements[id]))).toHaveLength(1);
    expect(scene).toEqual(before);
    expect(await importNativePoster(await exportNativePoster(revised, {}))).toEqual({ scene: revised, assets: {} });
  });

  it('retains native editable text effects and vector badges', () => {
    const outline = Object.values(createTextComposition('modern-outline', 3).elements).find(element => element.type === 'text' && element.outline);
    expect(outline).toMatchObject({ type: 'text', fill: 'transparent', outline: { width: 2.5 } });
    const shadow = Object.values(createTextComposition('modern-shadow', 3).elements).find(element => element.type === 'text' && element.shadow);
    expect(shadow).toMatchObject({ type: 'text', shadow: { blur: 0, offsetX: 8, offsetY: 8 } });
    const tag = createBadgeComponent('badge-price-tag', 3);
    const [pathId, path] = Object.entries(tag.elements).find(([, element]) => element.type === 'path')!;
    const recolored = applyOperations(tag, [{ type: 'updateStyle', elementId: pathId, patch: { fill: '#DDEEFF' } }]);
    expect(recolored.elements[pathId]).toMatchObject({ fill: '#DDEEFF', transform: path.transform });
    if (path.type === 'path') expect(recolored.elements[pathId]).toMatchObject({ points: path.points });
  });

  it('rejects unknown or cross-catalog component IDs', () => {
    for (const id of ['missing', '__proto__', 'badge-date-card']) expect(() => createTextComposition(id, 3)).toThrow('未知文字组合');
    for (const id of ['missing', 'constructor', 'editorial-masthead']) expect(() => createBadgeComponent(id, 3)).toThrow('未知标签徽章');
  });
});
