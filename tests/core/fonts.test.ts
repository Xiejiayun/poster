import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { create as createFont } from 'fontkit';
import { inflateSync, zipSync } from 'fflate';
import { applyOperations, assertPosterScene, BUILTIN_FONTS, clonePoster, elementBase, exportNativePoster, fontFallbackId, fontFamilyFor, fontWeightVariant, importNativePoster, initialPosterScene, posterSnapshotSchemaV3 as posterSnapshotSchema } from '../../packages/doctype-poster/src/index.js';
import { BUILTIN_FONT_ASSETS } from '../../packages/view-poster/src/font-assets.js';
import { fontAssetModuleSource } from '../../scripts/build-font-assets.js';

describe('Built-in font families', () => {
  it('preserves the legacy Noto metadata and keeps catalog, contract and packaged assets aligned', () => {
    expect(Object.keys(BUILTIN_FONTS)).toEqual(['noto-regular', 'noto-bold', 'bodoni-regular', 'bodoni-bold', 'dm-regular', 'dm-bold', 'noto-serif-regular', 'noto-serif-bold']);
    expect(Object.keys(BUILTIN_FONT_ASSETS)).toEqual(Object.keys(BUILTIN_FONTS));
    expect(BUILTIN_FONTS['noto-regular']).toEqual({ family: 'Noto Sans SC', weight: 400, style: 'normal', builtinVersion: '1', digest: 'bf470d7c4e60bfa7a68116576d0800261a58a4593e7f2dee7160cf7d85f7fca8' });
    expect(BUILTIN_FONTS['noto-bold']).toEqual({ family: 'Noto Sans SC', weight: 700, style: 'normal', builtinVersion: '1', digest: '70731de88d98b144f15cafdd379164fa230f1b8cb6a02da643943d2f6107ee6a' });
    const fonts = (posterSnapshotSchema as unknown as { properties: { fonts: { maxProperties: number; properties: object } } }).properties.fonts;
    expect(fonts.maxProperties).toBe(8); expect(Object.keys(fonts.properties)).toEqual(Object.keys(BUILTIN_FONTS));
  });

  it('packages fonts with the exact registered family, byte digest and retained OFL license', async () => {
    for (const [fontId, asset] of Object.entries(BUILTIN_FONT_ASSETS)) {
      const bytes = await readFile(resolve('packages/view-poster/assets/fonts', asset.file)), font = createFont(bytes);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(BUILTIN_FONTS[fontId].digest);
      if (!('characterSet' in font)) throw new Error('Expected a single font');
      expect(font.familyName).toBe(BUILTIN_FONTS[fontId].family);
      if (fontId.startsWith('noto-serif-')) {
        expect(font.subfamilyName).toBe('Regular');
        expect(font.variationAxes).toEqual({ wght: { name: 'Weight', min: 400, default: 400, max: 700 } });
        // Actual 400/700 glyph differences are checked in Chromium export tests;
        // fontkit 2.0.4 cannot instantiate a variation from its WOFF2 wrapper.
      } else {
        expect(font.subfamilyName).toBe(fontId.endsWith('-bold') ? 'Bold' : 'Regular'); expect(font.variationAxes).toEqual({});
      }
      expect(font.characterSet).toContain('A'.codePointAt(0));
    }
    for (const name of ['NotoSansSC', 'BodoniModa', 'DMSans', 'NotoSerifSC']) expect(await readFile(resolve('packages/view-poster/assets/fonts', `${name}-OFL.txt`), 'utf8')).toContain('SIL OPEN FONT LICENSE Version 1.1');
  });

  it('gives both serif weights the full legacy character coverage, beyond template-specific copy', async () => {
    const legacy = createFont(await readFile(resolve('packages/view-poster/assets/fonts', BUILTIN_FONT_ASSETS['noto-regular'].file)));
    if (!('characterSet' in legacy)) throw new Error('Expected a single legacy font');
    const required = [...new Set([...legacy.characterSet, ...Array.from('慢一点，才看得见把日常磨成风味万物有形蓝晒植物影像展。；：！？（）《》「」—·').map(character => character.codePointAt(0)!)])];
    expect(required.length).toBeGreaterThan(8_600);
    const files = new Map<string, number>();
    for (const fontId of ['noto-serif-regular', 'noto-serif-bold']) {
      const asset = BUILTIN_FONT_ASSETS[fontId], bytes = await readFile(resolve('packages/view-poster/assets/fonts', asset.file)), font = createFont(bytes);
      if (!('characterSet' in font)) throw new Error('Expected a single serif font');
      const covered = new Set(font.characterSet);
      expect(required.filter(codePoint => !covered.has(codePoint)), fontId).toEqual([]);
      expect(asset.mediaType).toBe('font/woff2'); expect(bytes.subarray(0, 4).toString('ascii')).toBe('wOF2');
      const sourceModule = fontAssetModuleSource(bytes, font.characterSet);
      expect(Buffer.byteLength(sourceModule)).toBeLessThan(4 * 1024 * 1024);
      files.set(asset.file, bytes.byteLength);
    }
    expect(BUILTIN_FONT_ASSETS['noto-serif-regular']).toEqual(BUILTIN_FONT_ASSETS['noto-serif-bold']);
    expect(files.size).toBe(1); expect([...files.values()][0]).toBeLessThan(3_000_000);
  });

  it('packages all font modules losslessly with their exact coverage and smaller ZIP transport', async () => {
    const raw: Record<string, Uint8Array> = {}, compressed: Record<string, Uint8Array> = {};
    for (const [fontId, asset] of Object.entries(BUILTIN_FONT_ASSETS)) {
      if (compressed[asset.module]) continue;
      const bytes = await readFile(resolve('packages/view-poster/assets/fonts', asset.file)), font = createFont(bytes);
      if (!('characterSet' in font)) throw new Error('Expected a single font');
      const source = fontAssetModuleSource(bytes, font.characterSet);
      const module = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`) as { encoding: string; byteLength: number; base64: string; characters: number[] };
      expect(module.encoding).toBe(asset.file.endsWith('.woff2') ? 'deflate' : 'brotli'); expect(module.byteLength).toBe(bytes.length); expect(module.characters).toEqual(font.characterSet);
      const transported = Buffer.from(module.base64, 'base64');
      const decoded = module.encoding === 'brotli' ? brotliDecompressSync(transported) : inflateSync(transported);
      expect(Buffer.from(decoded).equals(bytes)).toBe(true); expect(createHash('sha256').update(decoded).digest('hex')).toBe(BUILTIN_FONTS[fontId].digest);
      compressed[asset.module] = Buffer.from(source);
      raw[asset.module] = Buffer.from(`export const base64=${JSON.stringify(bytes.toString('base64'))};\nexport const characters=${JSON.stringify(font.characterSet)};\n`);
      expect(compressed[asset.module].length).toBeLessThan(4 * 1024 * 1024);
    }
    expect(Object.keys(compressed)).toHaveLength(7);
    expect(zipSync(raw, { level: 6 }).length - zipSync(compressed, { level: 6 }).length).toBeGreaterThan(300 * 1024);
    expect(() => fontAssetModuleSource(new Uint8Array(), [])).toThrow(/4 MiB/);
    expect(() => fontAssetModuleSource(new Uint8Array(4 * 1024 * 1024 + 1), [])).toThrow(/4 MiB/);
  // This integration check rebuilds all seven real font modules with quality-11
  // Brotli and compares both ZIPs; keep its CPU budget local to this test.
  }, 60000);

  it('toggles weight inside the selected family and provides an explicit same-weight Noto fallback', () => {
    for (const family of ['noto', 'bodoni', 'dm', 'noto-serif']) {
      expect(fontWeightVariant(`${family}-regular`, true)).toBe(`${family}-bold`);
      expect(fontWeightVariant(`${family}-bold`, false)).toBe(`${family}-regular`);
      expect(fontFallbackId(`${family}-regular`)).toBe('noto-regular'); expect(fontFallbackId(`${family}-bold`)).toBe('noto-bold');
    }
    expect(fontFamilyFor('noto-regular')).toBe('Noto Sans SC');
    expect(fontFamilyFor('bodoni-bold')).toBe('Bodoni Moda, Noto Sans SC');
    expect(fontFamilyFor('dm-regular')).toBe('DM Sans, Noto Sans SC');
    expect(fontFamilyFor('noto-serif-regular')).toBe('Noto Serif SC, Noto Sans SC');
    expect(() => fontFamilyFor('unknown')).toThrow(/未知/); expect(() => fontWeightVariant('unknown', true)).toThrow(/未知/);
  });

  it('imports old six-font documents without adding fonts or rewriting their metadata', async () => {
    const legacy = applyOperations(initialPosterScene(3), [{ type: 'addElement', pageId: 'page-1', elementId: 'text', element: {
      ...elementBase('旧版标题', 800, 160, 40, 80), type: 'text', text: '秋日旧作品', fontId: 'noto-regular', fontSize: 60,
      fill: '#123456', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top',
    } }]);
    legacy.fonts = Object.fromEntries(Object.entries(BUILTIN_FONTS).filter(([id]) => !id.startsWith('noto-serif-')).map(([id, font]) => [id, { ...font }]));
    const before = clonePoster(legacy), imported = await importNativePoster(await exportNativePoster(legacy, {}));
    expect(imported).toEqual({ scene: before, assets: {} }); expect(Object.keys(imported.scene.fonts)).toHaveLength(6);
    const updated = applyOperations(imported.scene, [{ type: 'updateStyle', elementId: 'text', patch: { fontId: 'noto-serif-regular' } }]);
    for (const [id, font] of Object.entries(before.fonts)) expect(updated.fonts[id]).toEqual(font);
    expect(Object.keys(updated.fonts)).toHaveLength(7); expect(imported.scene).toEqual(before);
  });

  it('changes family without changing text, geometry or other styling, round-trips every font, and rejects forged metadata', async () => {
    const initial = applyOperations(initialPosterScene(3), [{ type: 'addElement', pageId: 'page-1', elementId: 'text', element: {
      ...elementBase('标题', 800, 160, 40, 80), type: 'text', text: 'October 中文', fontId: 'noto-regular', fontSize: 60,
      fill: '#123456', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top',
    } }]);
    let scene = initial;
    for (const fontId of Object.keys(BUILTIN_FONTS)) {
      scene = applyOperations(scene, [{ type: 'updateStyle', elementId: 'text', patch: { fontId } }]);
      expect(scene.elements.text).toEqual({ ...initial.elements.text, fontId });
      expect(scene.fonts[fontId]).toEqual(BUILTIN_FONTS[fontId]);
    }
    expect(await importNativePoster(await exportNativePoster(scene, {}))).toEqual({ scene, assets: {} });
    const forged = clonePoster(scene); forged.fonts['bodoni-regular'].builtinVersion = '1-opsz72';
    expect(() => assertPosterScene(forged)).toThrow(/版本或摘要/);
    expect(() => applyOperations(scene, [{ type: 'updateStyle', elementId: 'text', patch: { fontId: 'system-serif' } }])).toThrow(/字体引用/);
  });
});
