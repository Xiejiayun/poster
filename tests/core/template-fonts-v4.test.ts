import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { BUILTIN_FONTS_V4, clonePoster, initialPosterScene, instantiateTemplate, migratePosterSceneToV4, pageIdOf, POSTER_TEMPLATES, PREMIUM_TEMPLATE_SETS } from '../../packages/doctype-poster/src/index.js';
import { instantiatePremiumTemplateSet } from '../../packages/doctype-poster/src/premium-template-sets.js';
import { instantiateEditorialSet } from '../../packages/doctype-poster/src/premium-editorial-set.js';
import { instantiateCoffeeSet } from '../../packages/doctype-poster/src/premium-coffee-set.js';
import { instantiateExhibitionSet } from '../../packages/doctype-poster/src/premium-exhibition-set.js';
import { finishPremiumSetV4 } from '../../packages/doctype-poster/src/premium-set-layout.js';
import { createTextEngine, type ResolvedFontSet, type LayoutDiagnostic } from '../../packages/doctype-poster/src/text-layout/index.js';
import { BUILTIN_FONT_ASSETS } from '../../packages/view-poster/src/font-assets.js';
import { readTextRuntime } from '../../scripts/build-text-runtime.js';
import runtimeManifest from '../../packages/doctype-poster/assets/text-runtime/manifest.json' with { type: 'json' };

const ids = () => { let index = 0; return (prefix: string) => `${prefix}-${++index}`; };
const factories = { 'atelier-editorial-set': instantiateEditorialSet, 'slow-coffee-set': instantiateCoffeeSet, 'cyanotype-exhibition-set': instantiateExhibitionSet };
const bilingualSets = ['atelier-editorial-set', 'slow-coffee-set'] as const;

describe('explicit fonts in newly authored v4 templates', () => {
  it.each(PREMIUM_TEMPLATE_SETS)('$id uses the same authored runs through public and direct factories', template => {
    const scene = instantiateTemplate(template.id, { targetVersion: 4, idFactory: ids() });
    expect(instantiatePremiumTemplateSet(template.id, ids(), 4)).toEqual(scene);
    const direct = factories[template.id](ids(), 4);
    expect(direct.elements).toEqual(scene.elements); expect(direct.fonts).toEqual(scene.fonts);
    const legacy = instantiateTemplate(template.id, { targetVersion: 3, idFactory: ids() }), before = clonePoster(legacy);
    const migrated = migratePosterSceneToV4(legacy), expected = clonePoster(migrated);
    expect(finishPremiumSetV4(legacy)).toEqual(scene); expect(legacy).toEqual(before);
    let changed = 0;
    for (const element of Object.values(expected.elements)) {
      if (element.type !== 'text' || element.slot?.key !== 'series' || template.id === 'cyanotype-exhibition-set') continue;
      const chinese = template.id === 'atelier-editorial-set' ? '日常之间' : '慢慢风味';
      expect(element.text.slice(0, 4)).toBe(chinese);
      expect(element.defaultStyle.fontId).toBe('dm-regular');
      expect(element.runs).toEqual([{ start: 0, end: element.text.length, style: element.defaultStyle }]);
      element.runs = [
        { start: 0, end: 4, style: { ...element.defaultStyle, fontId: 'noto-regular' } },
        { start: 4, end: element.text.length, style: { ...element.defaultStyle, fontId: 'dm-regular' } },
      ];
      changed++;
    }
    expect(changed).toBe(template.id === 'cyanotype-exhibition-set' ? 0 : 5);
    expect(scene).toEqual(expected);
  });
  it.each([1, 2, 3] as const)('preserves v%i factory text and the general migration representation', version => {
    for (const templateId of bilingualSets) {
      const scene = instantiateTemplate(templateId, { targetVersion: version, idFactory: ids() }), before = clonePoster(scene);
      expect(scene.schemaVersion).toBe(version);
      const migrated = migratePosterSceneToV4(scene);
      const footers = Object.entries(scene.elements).filter(([, element]) => element.slot?.key === 'series');
      expect(footers).toHaveLength(5);
      for (const [id, element] of footers) {
        if (element.type !== 'text') throw new Error('Expected series text');
        expect(element.fontId).toBe('dm-regular');
        const rich = migrated.elements[id]; if (rich.type !== 'text') throw new Error('Expected migrated text');
        expect(rich.runs).toEqual([{ start: 0, end: rich.text.length, style: rich.defaultStyle }]);
        expect(rich.defaultStyle.fontId).toBe('dm-regular');
      }
      expect(scene).toEqual(before);
      expect(instantiateTemplate(templateId, { targetVersion: version, idFactory: ids() })).toEqual(before);
    }
  });
});

/** Use the pinned native engine and exact bundled fonts; no browser fallback or fake glyphs. */
describe('all v4 template text with the real fixed engine', () => {
  let engine: Awaited<ReturnType<typeof createTextEngine>>, fonts: ResolvedFontSet;
  const examinedTemplates: string[] = [], diagnostics: { templateId: string; pageId: string; elementId: string; name: string; text: string; diagnostics: readonly LayoutDiagnostic[] }[] = [];
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..'), runtime = await readTextRuntime(root);
    const modules = Object.fromEntries(runtime.map(record => [record.id, new WebAssembly.Module(Uint8Array.from(record.bytes))]));
    engine = await createTextEngine({ hb: modules.harfbuzz!, codec: modules.codec!, callbacks: modules, identity: runtimeManifest.identity });
    const bytes = new Map(await Promise.all(Object.entries(BUILTIN_FONT_ASSETS).map(async ([id, asset]) =>
      [id, new Uint8Array(await readFile(resolve(root, 'packages/view-poster/assets/fonts', asset.file)))] as const)));
    const scene = initialPosterScene(4); scene.fonts = { ...BUILTIN_FONTS_V4 };
    fonts = await engine.resolveFontInstances(scene, {}, async id => {
      const source = bytes.get(id); if (!source) throw new Error('Missing bundled font: ' + id); return source.slice();
    });
  });
  afterAll(async () => {
    fonts?.release(); engine?.dispose();
    if (process.env.POSTER_TEMPLATE_DIAGNOSTICS) await writeFile(process.env.POSTER_TEMPLATE_DIAGNOSTICS,
      JSON.stringify({ expectedTemplates: POSTER_TEMPLATES.length, examinedTemplates, diagnostics }, null, 2) + '\n');
  });
  it.each(POSTER_TEMPLATES)('$id has no missing glyphs on any page and changes no unrelated authored data', template => {
    const scene = instantiateTemplate(template.id, { targetVersion: 4, idFactory: ids() });
    const findings = Object.entries(scene.elements).flatMap(([elementId, element]) => {
      if (element.type !== 'text') return [];
      const layout = engine.layoutText({ element, fonts });
      const pageId = pageIdOf(scene, elementId)!;
      return layout.diagnostics.length ? [{ templateId: template.id, pageId, elementId, name: element.name, text: element.text, diagnostics: layout.diagnostics }] : [];
    });
    examinedTemplates.push(template.id); diagnostics.push(...findings);
    expect(findings.flatMap(finding => finding.diagnostics.filter(diagnostic => diagnostic.code === 'missing-glyph').map(diagnostic => ({ element: finding.name, ...diagnostic })))).toEqual([]);
    if (!bilingualSets.some(id => id === template.id)) {
      const legacy = instantiateTemplate(template.id, { targetVersion: 3, idFactory: ids() });
      expect(scene).toEqual(migratePosterSceneToV4(legacy));
    }
  });
});
