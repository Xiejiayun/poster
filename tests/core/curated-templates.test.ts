import { describe, expect, it } from 'vitest';
import { applyOperations, assertPosterScene, clonePoster, exportNativePoster, importNativePoster, instantiateTemplate, POSTER_TEMPLATES } from '../../packages/doctype-poster/src/index.js';
import { CURATED_TEMPLATES, instantiateCuratedTemplate } from '../../packages/doctype-poster/src/curated-templates.js';

describe('Original curated poster templates', () => {
  it('adds six different compositions alongside the existing photography and general templates', () => {
    expect(CURATED_TEMPLATES.map(template => template.id)).toEqual([
      'modern-art-exhibit', 'editorial-newspaper', 'garden-party', 'vintage-announcement', 'handmade-process', 'planet-tomorrow',
    ]);
    expect(POSTER_TEMPLATES).toHaveLength(38);
    expect(POSTER_TEMPLATES.filter(template => !CURATED_TEMPLATES.some(curated => curated.id === template.id))).toHaveLength(32);
    const compositions = CURATED_TEMPLATES.map(template => {
      const scene = instantiateTemplate(template.id, 3);
      assertPosterScene(scene);
      expect(scene.pageSize).toEqual({ width: 1080, height: 1440 });
      expect(Object.values(scene.elements).some(element => element.type === 'path')).toBe(true);
      expect(Object.values(scene.elements).some(element => element.type === 'text' && element.fontId.startsWith('dm-'))).toBe(true);
      return JSON.stringify(Object.values(scene.elements).map(element => [element.type, element.width, element.height, element.transform]));
    });
    expect(new Set(compositions).size).toBe(6);
  });

  it.each(CURATED_TEMPLATES)('$name edits factual text and illustration separately without remote or placeholder images', template => {
    const scene = instantiateTemplate(template.id, 3), before = clonePoster(scene), entries = Object.entries(scene.elements);
    expect(scene.assets).toEqual({});
    expect(entries.every(([, element]) => element.type !== 'image' && !element.locked && !element.hidden)).toBe(true);
    for (const key of ['date', 'venue']) {
      const entry = entries.find(([, element]) => element.slot?.key === key)!;
      expect(entry).toBeDefined();
      expect(entry[1]).toMatchObject({ type: 'text', slot: { state: 'placeholder' } });
      if (entry[1].type === 'text') expect(entry[1].text).toContain('待填写');
    }
    const [dateId] = entries.find(([, element]) => element.slot?.key === 'date')!;
    const [pathId, illustration] = entries.find(([, element]) => element.type === 'path')!;
    const changed = applyOperations(scene, [
      { type: 'updateText', elementId: dateId, text: '2026年11月7日' },
      { type: 'updateStyle', elementId: pathId, patch: { stroke: '#335577', strokeWidth: 3 } },
    ]);
    assertPosterScene(changed);
    expect(changed.elements[dateId]).toMatchObject({ text: '2026年11月7日', slot: { state: 'filled' } });
    expect(changed.elements[pathId]).toMatchObject({ stroke: '#335577', strokeWidth: 3, transform: illustration.transform });
    expect(Object.entries(changed.elements).filter(([id, element]) => JSON.stringify(element) !== JSON.stringify(scene.elements[id]))).toHaveLength(2);
    expect(scene).toEqual(before);
  });

  it.each(CURATED_TEMPLATES)('$name preserves editable text, vector points and layer ordering in a native export', async template => {
    const scene = instantiateTemplate(template.id, 3);
    const reopened = await importNativePoster(await exportNativePoster(scene, {}));
    expect(reopened.scene).toEqual(scene);
    expect(reopened.assets).toEqual({});
    const other = instantiateTemplate(template.id, 3);
    expect(Object.keys(other.elements).some(id => id in scene.elements)).toBe(false);
  });

  it('uses a serif newspaper masthead with a sans-serif headline and editable asymmetric article columns', () => {
    const scene = instantiateTemplate('editorial-newspaper', 3), elements = Object.values(scene.elements);
    expect(elements.find(element => element.slot?.key === 'masthead')).toMatchObject({ type: 'text', fontId: 'bodoni-bold' });
    expect(elements.find(element => element.slot?.key === 'title')).toMatchObject({ type: 'text', fontId: 'dm-bold' });
    const columns = ['column-copy-1', 'column-copy-2', 'column-copy-3'].map(key => elements.find(element => element.slot?.key === key)!);
    expect(columns.every(element => element.type === 'text')).toBe(true);
    expect(columns[1]!.width).toBeGreaterThan(columns[0]!.width);
    expect(columns[1]!.width).toBeGreaterThan(columns[2]!.width);
  });

  it('rejects unknown curated template identifiers', () => {
    expect(() => instantiateCuratedTemplate('missing-template', prefix => prefix)).toThrow('未知精选海报模板');
  });
});
