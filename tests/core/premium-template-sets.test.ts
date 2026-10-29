import { describe, expect, it } from 'vitest';
import { applyOperations, assertPosterScene, clonePoster, exportNativePoster, importNativePoster, instantiateTemplate, pageElementIds, POSTER_LIMITS, POSTER_TEMPLATES, PREMIUM_TEMPLATE_SETS } from '../../packages/doctype-poster/src/index.js';
import { instantiatePremiumTemplateSet } from '../../packages/doctype-poster/src/premium-template-sets.js';

const coverIds = ['atelier-editorial', 'slow-coffee-campaign', 'cyanotype-exhibition'];

describe('Six-page premium design sets', () => {
  it('offers three six-page sets alongside all original covers', () => {
    expect(PREMIUM_TEMPLATE_SETS).toHaveLength(3);
    expect(PREMIUM_TEMPLATE_SETS.every(set => set.pageCount === 6 && POSTER_TEMPLATES.includes(set))).toBe(true);
    for (const [index, template] of PREMIUM_TEMPLATE_SETS.entries()) {
      const set = instantiateTemplate(template.id, 3), cover = instantiateTemplate(coverIds[index]!, 3);
      const layers = (scene: typeof set) => pageElementIds(scene, scene.pageOrder[0]!).map(id => scene.elements[id]);
      expect(layers(set)).toEqual(layers(cover));
      expect(cover.pageOrder).toHaveLength(1);
    }
  });

  it.each(PREMIUM_TEMPLATE_SETS)('$name has six different self-contained page trees within document limits', template => {
    const scene = instantiateTemplate(template.id, 3);
    assertPosterScene(scene);
    expect(scene.pageOrder).toHaveLength(6);
    expect(scene.pageSize).toEqual({ width: 1200, height: 1600 });
    expect(Object.keys(scene.elements).length).toBeLessThanOrEqual(POSTER_LIMITS.elements);
    expect(scene.assets).toEqual({});
    const ids = scene.pageOrder.flatMap(id => pageElementIds(scene, id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(Object.keys(scene.elements).length);
    expect(new Set(scene.pageOrder.map(id => JSON.stringify(pageElementIds(scene, id).map(key => scene.elements[key])))).size).toBe(6);
    for (const element of Object.values(scene.elements)) {
      expect(element.hidden || element.locked).toBe(false);
      expect(element.transform[4]).toBeGreaterThanOrEqual(0);
      expect(element.transform[5]).toBeGreaterThanOrEqual(0);
      expect(element.transform[4] + element.width).toBeLessThanOrEqual(1200);
      expect(element.transform[5] + element.height).toBeLessThanOrEqual(1600);
      if (element.type === 'text') expect(scene.fonts[element.fontId]).toBeDefined();
      if (element.type === 'image') expect(element).toMatchObject({ assetId: null, slot: { key: 'premium-photo', state: 'placeholder' } });
    }
  });

  it.each(PREMIUM_TEMPLATE_SETS)('$name edits a later page independently and retains all six through native export', async template => {
    const scene = instantiateTemplate(template.id, 3), before = clonePoster(scene);
    const id = pageElementIds(scene, scene.pageOrder[4]!).find(key => scene.elements[key].type === 'text')!;
    const changed = applyOperations(scene, [{ type: 'updateText', elementId: id, text: '自定义这一页' }]);
    expect(Object.keys(changed.elements).filter(key => JSON.stringify(changed.elements[key]) !== JSON.stringify(before.elements[key]))).toEqual([id]);
    expect(scene).toEqual(before);
    expect(await importNativePoster(await exportNativePoster(changed, {}))).toEqual({ scene: changed, assets: {} });
  });

  it('rejects unknown set IDs', () => {
    expect(() => instantiatePremiumTemplateSet('missing', prefix => prefix)).toThrow('未知质感多页模板');
  });
});
