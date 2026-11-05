import { readFile, readdir } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { instantiateTemplate, POSTER_TEMPLATES, PREMIUM_TEMPLATES } from '../../packages/doctype-poster/src/template.js';
import { assertPosterScene } from '../../packages/doctype-poster/src/validation.js';
import { applyOperations } from '../../packages/doctype-poster/src/operations.js';
import { createPosterAgent } from '../../packages/doctype-poster/src/agent.js';
import { exportNativePoster, importNativePoster } from '../../packages/doctype-poster/src/native.js';
import { SVG_RESOURCES, svgDataUrl, DESIGN_PALETTES } from '../../packages/view-poster/src/library.js';

const retiredTemplates = [
  'summer-festival', 'studio-social', 'wellness-story', 'product-launch', 'presentation-cover',
  'cafe-menu', 'editorial-resume', 'thank-you', 'weekend-sale', 'team-hiring', 'creative-course',
  'lantern-festival', 'new-year', 'restaurant-special', 'gallery-exhibition', 'wedding-invitation',
  'travel-escape', 'fitness-club', 'community-care',
] as const;

describe('Original editable template library', () => {
  it('offers the selected editorial, photography and coordinated designs', () => {
    expect(POSTER_TEMPLATES.map(template => template.id)).toEqual([
      'atelier-editorial', 'slow-coffee-campaign', 'cyanotype-exhibition',
      'atelier-editorial-set', 'slow-coffee-set', 'cyanotype-exhibition-set',
      'autumn-event-kit', 'studio-brand-kit', 'idea-presentation',
      'october-editorial', 'october-stillness', 'october-journal',
      'modern-art-exhibit', 'editorial-newspaper', 'garden-party', 'vintage-announcement',
      'handmade-process', 'planet-tomorrow', 'autumn-market-collage',
    ]);
    expect(new Set(POSTER_TEMPLATES.map(template => template.id)).size).toBe(POSTER_TEMPLATES.length);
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
  it('keeps the compatibility seed out of the public catalog and Agent template choices', () => {
    const catalogIds: readonly string[] = POSTER_TEMPLATES.map(template => template.id);
    for (const id of ['autumn-market', ...retiredTemplates]) expect(catalogIds).not.toContain(id);
    for (const version of [1, 2, 3, 4] as const) {
      const tool = createPosterAgent(version).tools.find(tool => tool.name === 'instantiate_template');
      expect(tool?.inputSchema).toMatchObject({ properties: { templateId: { enum: catalogIds } } });
      let explicitId = 0, defaultId = 0;
      const explicit = instantiateTemplate('autumn-market', { targetVersion: version, idFactory: prefix => `${prefix}-${++explicitId}` });
      const implicit = instantiateTemplate(undefined, { targetVersion: version, idFactory: prefix => `${prefix}-${++defaultId}` });
      expect(implicit).toEqual(explicit);
    }
  });
  it.each(retiredTemplates)('rejects new construction of retired template %s', id => {
    for (const version of [1, 2, 3, 4] as const) expect(() => instantiateTemplate(id, version)).toThrow('未知海报模板');
  });
  it('reopens and edits an existing retired design with its original layers intact', async () => {
    // Frozen before catalog removal; this scene must not be reconstructed from a live template.
    const previous: unknown = JSON.parse(await readFile(new URL('../fixtures/retired-templates/summer-festival-v3.json', import.meta.url), 'utf8'));
    assertPosterScene(previous);
    expect(() => instantiateTemplate('summer-festival', 3)).toThrow('未知海报模板');
    const reopened = await importNativePoster(await exportNativePoster(previous, {}));
    expect(reopened).toEqual({ scene: previous, assets: {} });
    const title = Object.entries(reopened.scene.elements).find(([, element]) => element.slot?.key === 'title')!;
    const edited = applyOperations(reopened.scene, [{ type: 'updateText', elementId: title[0], text: '已经保存的设计仍然可编辑' }]);
    expect(edited.elements[title[0]]).toMatchObject({ text: '已经保存的设计仍然可编辑' });
    expect(Object.keys(edited.elements).filter(id => JSON.stringify(edited.elements[id]) !== JSON.stringify(previous.elements[id]))).toEqual([title[0]]);
    expect(edited.pages).toEqual(previous.pages);
    expect(await importNativePoster(await exportNativePoster(edited, {}))).toEqual({ scene: edited, assets: {} });
  });
});

describe('Bundled SVG resource library', () => {
  it('contains unique self-contained SVG sources matching their portable files', async () => {
    expect(SVG_RESOURCES.map(resource => resource.id)).toEqual([
      'leaf-sprig', 'olive-branch', 'daisy', 'tulip', 'abstract-arch', 'color-waves', 'starburst',
      'checkerboard', 'coffee-cup', 'citrus-slice', 'tea-pot', 'red-lantern', 'paper-fan',
      'price-tag', 'pencil-ruler', 'soft-rainbow',
      'handdrawn-underline', 'star-divider', 'curved-doodle-arrow', 'editorial-corners',
      'torn-paper-note', 'washi-tape', 'stitched-border', 'cutpaper-window',
      'ginkgo-line-art', 'fern-line-art', 'wildflower-line-art', 'eucalyptus-line-art',
      'postage-stamp-frame', 'scalloped-vintage-frame', 'ornamental-corners', 'postmark-lines',
    ]);
    expect(new Set(SVG_RESOURCES.map(resource => resource.id)).size).toBe(SVG_RESOURCES.length);
    const files = await readdir(new URL('../../packages/view-poster/assets/illustrations/', import.meta.url));
    expect(files.filter(file => file.endsWith('.svg')).sort()).toEqual(SVG_RESOURCES.map(resource => `${resource.id}.svg`).sort());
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
    expect([...new Set(SVG_RESOURCES.map(resource => resource.category))]).toEqual([
      '植物', '花卉', '抽象', '几何', '生活', '餐饮', '节日', '商业', '教育',
      '手绘装饰', '手作拼贴', '细线植物', '复古边框',
    ]);
    for (const resource of SVG_RESOURCES) {
      expect(resource.name).not.toBe('');
      expect(resource.tags.length).toBeGreaterThanOrEqual(3);
    }
  });
});
