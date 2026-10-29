import { describe, expect, it } from 'vitest';
import { applyOperations, assertPosterScene, clonePoster, exportNativePoster, importNativePoster, instantiateTemplate, POSTER_TEMPLATES, PREMIUM_TEMPLATES } from '../../packages/doctype-poster/src/index.js';
import { instantiatePremiumTemplate } from '../../packages/doctype-poster/src/premium-templates.js';

describe('Art-directed editable premium templates', () => {
  it('makes three distinct finished compositions discoverable without replacing legacy templates', () => {
    expect(PREMIUM_TEMPLATES.map(template => template.id)).toEqual(['atelier-editorial', 'slow-coffee-campaign', 'cyanotype-exhibition']);
    expect(POSTER_TEMPLATES.slice(0, 3)).toEqual(PREMIUM_TEMPLATES);
    expect(POSTER_TEMPLATES.filter(template => template.category === '摄影海报').map(template => template.id)).toEqual(['october-editorial', 'october-stillness', 'october-journal']);
    const compositions = PREMIUM_TEMPLATES.map(template => {
      const scene = instantiateTemplate(template.id, 3); assertPosterScene(scene);
      return JSON.stringify(Object.values(scene.elements).map(element => [element.type, element.width, element.height, element.transform, element.type === 'text' ? element.text : '']));
    });
    expect(new Set(compositions).size).toBe(3);
  });

  it.each(PREMIUM_TEMPLATES)('$name keeps its CJK headline, copy and image slot independently editable', template => {
    const scene = instantiateTemplate(template.id, 3), before = clonePoster(scene), elements = Object.entries(scene.elements);
    expect(scene.pageSize).toEqual({ width: 1200, height: 1600 });
    expect(scene.pageOrder).toHaveLength(1); expect(scene.assets).toEqual({});
    const photos = elements.filter(([, element]) => element.type === 'image');
    expect(photos).toHaveLength(1);
    expect(photos[0]![1]).toMatchObject({ assetId: null, slot: { key: 'premium-photo', state: 'placeholder' } });
    const [titleId, title] = elements.find(([, element]) => element.slot?.key === 'title')!;
    expect(title).toMatchObject({ type: 'text', slot: { state: 'filled' } });
    if (title.type !== 'text') throw new Error('Expected a separate title text layer');
    expect(title.fontId).toMatch(/^noto-serif-(regular|bold)$/);
    expect(title.text).toMatch(/[\u4E00-\u9FFF]/);
    expect(elements.every(([, element]) => !element.hidden && !element.locked)).toBe(true);
    const usedFonts = [...new Set(elements.flatMap(([, element]) => element.type === 'text' ? [element.fontId] : []))];
    expect(Object.keys(scene.fonts).sort()).toEqual(usedFonts.sort());
    const changed = applyOperations(scene, [{ type: 'updateText', elementId: titleId, text: '向光而生' }]);
    expect(changed.elements[titleId]).toMatchObject({ text: '向光而生', fontId: title.fontId });
    expect(Object.entries(changed.elements).filter(([id, element]) => JSON.stringify(element) !== JSON.stringify(scene.elements[id])).map(([id]) => id)).toEqual([titleId]);
    expect(changed.elements[photos[0]![0]]).toEqual(scene.elements[photos[0]![0]]);
    expect(scene).toEqual(before);
  });

  it.each(PREMIUM_TEMPLATES)('$name round-trips editable text and fonts through the native format', async template => {
    const scene = instantiateTemplate(template.id, 3);
    const reopened = await importNativePoster(await exportNativePoster(scene, {}));
    expect(reopened.scene).toEqual(scene); expect(reopened.assets).toEqual({});
    const other = instantiateTemplate(template.id, 3);
    expect(Object.keys(other.elements).some(id => id in scene.elements)).toBe(false);
  });

  it('rejects unknown premium IDs without manufacturing a generic template', () => {
    expect(() => instantiatePremiumTemplate('missing-template', prefix => prefix)).toThrow('未知质感精选模板');
  });
});
