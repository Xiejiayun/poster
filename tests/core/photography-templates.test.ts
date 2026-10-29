import { describe, expect, it } from 'vitest';
import { applyOperations, assertPosterScene, clonePoster, instantiateTemplate, POSTER_TEMPLATES } from '../../packages/doctype-poster/src/index.js';

describe('Editable photography templates', () => {
  it('offers three distinct photography layouts without inventing stored image assets', () => {
    const templates = POSTER_TEMPLATES.filter(template => template.category === '摄影海报');
    expect(templates.map(template => template.id)).toEqual(['october-editorial', 'october-stillness', 'october-journal']);
    const layouts = templates.map(template => {
      const scene = instantiateTemplate(template.id, 3); assertPosterScene(scene);
      expect(scene.pageSize).toEqual({ width: 1200, height: 1600 }); expect(scene.assets).toEqual({});
      const photos = Object.values(scene.elements).filter(element => element.type === 'image');
      expect(photos).toHaveLength(1);
      expect(photos[0]).toMatchObject({ assetId: null, locked: false, slot: { key: 'editorial-photo', state: 'placeholder' } });
      const text = Object.values(scene.elements).filter(element => element.type === 'text');
      expect(text.length).toBeGreaterThanOrEqual(4);
      expect(text.every(element => element.fontId.startsWith('bodoni-') || element.fontId.startsWith('dm-'))).toBe(true);
      expect(Object.values(scene.elements).every(element => !element.locked && !element.hidden)).toBe(true);
      return photos[0]!.transform.concat(photos[0]!.width, photos[0]!.height).join(',');
    });
    expect(new Set(layouts).size).toBe(3);
  });

  it('reconstructs the reference headline, copy, footer, and smooth terracotta corner as separate editable content', () => {
    const scene = instantiateTemplate('october-editorial', 3), before = clonePoster(scene);
    const entries = Object.entries(scene.elements), texts = entries.filter(([, element]) => element.type === 'text');
    expect(texts).toHaveLength(10);
    expect(texts.slice(1, 5).map(([, element]) => element.type === 'text' ? element.text : '')).toEqual(['Make', 'room for', 'the good', 'things.']);
    const heading = texts[1]![1];
    expect(heading).toMatchObject({ type: 'text', fontId: 'bodoni-regular', fontSize: 158, fill: '#591E1B' });
    expect(heading.transform[4]).toBe(87);
    for (let index = 2; index <= 4; index++) expect(texts[index]![1].transform[5] - texts[index - 1]![1].transform[5]).toBeCloseTo(153);
    const [curveId, curve] = entries.find(([, element]) => element.type === 'path')!;
    expect(curve).toMatchObject({ type: 'path', closed: true, width: 540, height: 518, transform: [1, 0, 0, 1, 0, 1082] });
    if (curve.type !== 'path') throw new Error('Expected editable corner path');
    expect(curve.points).toHaveLength(100);
    expect(curve.points.slice(0, 2)).toEqual([0, 0]);
    expect(curve.points.slice(48, 50)).toEqual([318.75, 187.375]);
    expect(curve.points.slice(-4)).toEqual([540, 518, 0, 518]);
    const changed = applyOperations(scene, [{ type: 'updateText', elementId: texts[1]![0], text: 'Enjoy' }, { type: 'updateStyle', elementId: curveId, patch: { fill: '#775544' } }]);
    expect(Object.entries(changed.elements).filter(([id, element]) => JSON.stringify(element) !== JSON.stringify(scene.elements[id]))).toHaveLength(2);
    expect(scene).toEqual(before);
  });
});
