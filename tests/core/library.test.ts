import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { instantiateTemplate, POSTER_TEMPLATES, PREMIUM_TEMPLATES } from '../../packages/doctype-poster/src/template.js';
import { assertPosterScene } from '../../packages/doctype-poster/src/validation.js';
import { applyOperations } from '../../packages/doctype-poster/src/operations.js';
import { SVG_RESOURCES, svgDataUrl, DESIGN_PALETTES } from '../../packages/view-poster/src/library.js';

describe('Original editable template library', () => {
  it('covers common poster jobs with distinct searchable, editable templates', () => {
    expect(POSTER_TEMPLATES.length).toBeGreaterThanOrEqual(20);
    expect(new Set(POSTER_TEMPLATES.map(template => template.id)).size).toBe(POSTER_TEMPLATES.length);
    expect(POSTER_TEMPLATES.map(template => template.category)).toEqual(expect.arrayContaining(['营销推广', '招聘海报', '教育培训', '节日海报', '餐饮美食', '旅行户外', '运动健康', '公益海报']));
    for (const template of POSTER_TEMPLATES) {
      const scene = instantiateTemplate(template.id, 3);
      expect(Object.values(scene.elements).filter(element => element.type === 'text').length).toBeGreaterThanOrEqual(4);
      expect(template.description.length).toBeGreaterThan(12);
    }
  });
  it.each(POSTER_TEMPLATES)('$name creates an independent editable scene with explicit content state', template => {
    let serial = 0;
    const scene = instantiateTemplate(template.id, { targetVersion: 3, idFactory: prefix => `${prefix}-${++serial}` });
    assertPosterScene(scene);
    expect(scene.pageSize).toEqual({ width: template.width, height: template.height });
    expect(scene.pages[scene.pageOrder[0]!]!.name).toBe(template.name);
    const content = Object.entries(scene.elements), before = structuredClone(scene);
    expect(content.some(([, element]) => element.type === 'shape')).toBe(true);
    const premium = PREMIUM_TEMPLATES.some(candidate => candidate.id === template.id);
    if (premium) {
      // Finished concept copy has no invented date, price, or venue to confirm.
      const text = content.filter(([, element]) => element.type === 'text');
      expect(text.length).toBeGreaterThan(0);
      for (const [, element] of text) expect(element.slot).toMatchObject({ state: 'filled' });
    }
    const slot = content.find(([, element]) => element.type === 'text'
      && (premium ? element.slot?.key === 'title' : element.slot?.state === 'placeholder'))!;
    expect(slot).toBeDefined();
    expect(slot[1].slot!.state).toBe(premium ? 'filled' : 'placeholder');
    const revised = applyOperations(scene, [{ type: 'updateText', elementId: slot[0], text: '独立编辑的文字' }]);
    expect(revised.elements[slot[0]]).toMatchObject({ text: '独立编辑的文字', slot: { state: 'filled' } });
    expect(Object.entries(revised.elements).filter(([id, value]) => JSON.stringify(value) !== JSON.stringify(scene.elements[id])).map(([id]) => id)).toEqual([slot[0]]);
    expect(revised.pages).toEqual(scene.pages);
    expect(revised.fonts).toEqual(scene.fonts);
    expect(revised.assets).toEqual(scene.assets);
    expect(scene).toEqual(before);
    expect(scene.assets).toEqual({});
    const other = instantiateTemplate(template.id, 3);
    expect(Object.keys(other.elements).some(id => id in scene.elements)).toBe(false);
  });
  it('rejects unknown templates and preserves the autumn template identifiers and content', () => {
    expect(() => instantiateTemplate('unknown', 3)).toThrow('未知海报模板');
    const scene = instantiateTemplate('autumn-market', 3);
    expect(Object.values(scene.elements).filter(element => element.slot).map(element => element.slot!.key)).toEqual(['title', 'subtitle', 'hero', 'date', 'venue']);
    expect(Object.values(scene.elements).find(element => element.slot?.key === 'date')).toMatchObject({ text: '日期待填写' });
  });
});

describe('Bundled SVG resource library', () => {
  it('contains unique self-contained SVG sources matching their portable files', async () => {
    expect(SVG_RESOURCES.length).toBeGreaterThanOrEqual(64);
    expect(new Set(SVG_RESOURCES.map(resource => resource.id)).size).toBe(SVG_RESOURCES.length);
    for (const resource of SVG_RESOURCES) {
      expect(resource.svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
      expect(resource.svg).toContain(`viewBox="0 0 ${resource.width} ${resource.height}"`);
      expect(resource.svg).not.toMatch(/<script|<image|<foreignObject|<text|\bon\w+=|href=|url\(/i);
      expect(decodeURIComponent(svgDataUrl(resource.svg).split(',')[1]!)).toBe(resource.svg);
      const saved = await readFile(new URL(`../../packages/view-poster/assets/illustrations/${resource.id}.svg`, import.meta.url), 'utf8');
      expect(saved.trim()).toBe(resource.svg);
    }
  });
  it('uses explicit opaque hexadecimal palette colors', () => {
    expect(DESIGN_PALETTES.length).toBeGreaterThanOrEqual(16);
    expect(new Set(DESIGN_PALETTES.map(palette => palette.id)).size).toBe(DESIGN_PALETTES.length);
    for (const palette of DESIGN_PALETTES) {
      expect(palette.colors).toHaveLength(5);
      palette.colors.forEach(color => expect(color).toMatch(/^#[A-Fa-f0-9]{6}$/));
    }
  });
  it('provides searchable poster subjects and original decorative styles', () => {
    expect(SVG_RESOURCES.map(resource => resource.category)).toEqual(expect.arrayContaining(['餐饮', '活动', '节日', '商业', '教育', '手绘装饰', '手作拼贴', '细线植物', '复古边框']));
    for (const resource of SVG_RESOURCES) {
      expect(resource.name).not.toBe('');
      expect(resource.tags.length).toBeGreaterThanOrEqual(3);
    }
  });
});
