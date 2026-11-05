import { describe, expect, it } from 'vitest';
import { applyOperations, assertPosterScene, clonePoster, exportNativePoster, importNativePoster, instantiateTemplate, pageElementIds, POSTER_LIMITS, POSTER_TEMPLATES, POSTER_TEMPLATE_SETS, PREMIUM_TEMPLATE_SETS } from '../../packages/doctype-poster/src/index.js';
import { instantiateTemplateSet } from '../../packages/doctype-poster/src/template-sets.js';

describe('Coordinated multi-page template sets', () => {
  it('keeps the selected single-page templates alongside discoverable sets with accurate page counts', () => {
    expect(POSTER_TEMPLATE_SETS.map(template => [template.id, template.pageCount])).toEqual([
      ['autumn-event-kit', 3], ['studio-brand-kit', 3], ['idea-presentation', 4],
    ]);
    const original = POSTER_TEMPLATES.filter(template => ![...POSTER_TEMPLATE_SETS, ...PREMIUM_TEMPLATE_SETS].some(set => set.id === template.id));
    expect(original).toHaveLength(13);
    expect(original.every(template => instantiateTemplate(template.id, 3).pageOrder.length === 1)).toBe(true);
    expect(POSTER_TEMPLATE_SETS.every(template => template.category === '多页套装' && template.description.includes('套装'))).toBe(true);
  });

  it.each(POSTER_TEMPLATE_SETS)('$name has distinct usable layouts with independent page trees and marked editable content', template => {
    let serial = 0;
    const scene = instantiateTemplate(template.id, { targetVersion: 3, idFactory: prefix => `${prefix}-${++serial}` });
    assertPosterScene(scene);
    expect(scene.pageOrder).toHaveLength(template.pageCount);
    expect(scene.pageSize).toEqual({ width: template.width, height: template.height });
    expect(scene.pages[scene.pageOrder[0]].name).toBe(template.name);
    expect(Object.keys(scene.elements).length).toBeLessThan(POSTER_LIMITS.elements);
    expect(scene.assets).toEqual({});
    const signatures: string[] = [];
    const ids = scene.pageOrder.flatMap(pageId => {
      const tree = pageElementIds(scene, pageId), elements = tree.map(id => scene.elements[id]);
      expect(elements.filter(element => element.type === 'text').length).toBeGreaterThanOrEqual(4);
      expect(elements.some(element => element.type === 'text' && element.slot?.state === 'placeholder')).toBe(true);
      expect(elements.some(element => element.type === 'shape')).toBe(true);
      expect(elements.every(element => !element.locked && !element.hidden && element.type !== 'image')).toBe(true);
      signatures.push(JSON.stringify(elements.map(element => [element.type, element.width, element.height, element.transform])));
      return tree;
    });
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(Object.keys(scene.elements).length);
    expect(new Set(signatures).size).toBe(template.pageCount);
    const second = instantiateTemplate(template.id, 3);
    expect(second.pageOrder.some(id => id in scene.pages)).toBe(false);
    expect(Object.keys(second.elements).some(id => id in scene.elements)).toBe(false);
  });

  it.each(POSTER_TEMPLATE_SETS)('$name edits a later page without changing the cover, and preserves every page in native export', async template => {
    const scene = instantiateTemplate(template.id, 3), before = clonePoster(scene);
    const lastPage = scene.pageOrder.at(-1)!;
    const id = pageElementIds(scene, lastPage).find(id => scene.elements[id].type === 'text' && scene.elements[id].slot)!;
    const edited = applyOperations(scene, [{ type: 'updateText', elementId: id, text: '这一页的新内容' }]);
    expect(edited.elements[id]).toMatchObject({ text: '这一页的新内容', slot: { state: 'filled' } });
    expect(Object.entries(edited.elements).filter(([key, element]) => JSON.stringify(element) !== JSON.stringify(scene.elements[key]))).toHaveLength(1);
    expect(scene).toEqual(before);
    expect(await importNativePoster(await exportNativePoster(edited, {}))).toEqual({ scene: edited, assets: {} });
  });

  it('rejects unknown sets instead of silently supplying another design', () => {
    expect(() => instantiateTemplateSet('missing-template-set', prefix => prefix)).toThrow('未知多页模板');
  });
});
