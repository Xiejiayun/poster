import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildFoodAssetPack, FOOD_ASSET_PACK_LIMITS, validateFoodAssetPack } from '../../scripts/build-food-asset-pack.ts';
import identity from '../../packages/view-poster/assets/food-dining-v1/identity.json' with { type: 'json' };

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value, null, 2) + '\n');
const excluded = [
  'vegetables-ingredients-broccoli-render-clay', 'chinese-dishes-kung-pao-chicken-render-clay',
  'dessert-ice-matcha-ice-cream-photo-editorial', 'chinese-staples-wonton-soup-illustration-paper-cut',
  'chinese-dishes-sweet-sour-pork-render-clay', 'chinese-dishes-steamed-fish-render-clay', 'tableware-glass-teapot-cutout',
];
function archive(files: Record<string, Uint8Array>): Uint8Array {
  const entries: Zippable = {};
  for (const [name, bytes] of Object.entries(files)) entries[name] = [bytes, { level: 0, mtime: new Date(2026, 0, 1) }];
  return zipSync(entries, { level: 0 });
}

describe('independent food asset package', () => {
  let temporary: string, bytes: Uint8Array, files: Record<string, Uint8Array>;
  beforeAll(async () => {
    temporary = await mkdtemp(join(tmpdir(), 'poster-food-pack-'));
    const result = await buildFoodAssetPack(root, join(temporary, 'food-dining-v1.zip'));
    expect(result.assetCount).toBe(243); expect(result.entryCount).toBe(489);
    bytes = new Uint8Array(await readFile(result.path)); files = unzipSync(bytes);
    expect(result.sha256).toBe(digest(bytes));
  }, 30_000);
  afterAll(async () => {
    if (!temporary) return;
    if (dirname(resolve(temporary)) !== resolve(tmpdir()) || !basename(temporary).startsWith('poster-food-pack-')) throw new Error('Unexpected temporary pack directory');
    await rm(temporary, { recursive: true, force: true });
  });

  it('pins exactly the 243 accepted assets with original dimensions and separate thumbnails', () => {
    const manifest = validateFoodAssetPack(bytes);
    expect(digest(files['manifest.json']!)).toBe(identity.manifestSha256);
    expect(manifest.assets).toHaveLength(243);
    expect(bytes.length).toBeLessThan(FOOD_ASSET_PACK_LIMITS.bytes);
    const types = Object.fromEntries([...Map.groupBy(manifest.assets, asset => asset.type)].map(([type, assets]) => [type, assets.length]));
    expect(types).toEqual({ photography: 48, illustration_2d: 100, realistic_cutout: 54, render_3d: 41 });
    expect(manifest.assets.filter(asset => asset.transparent)).toHaveLength(195);
    expect(manifest.assets.filter(asset => asset.type === 'photography').every(asset => asset.width === 1536 && asset.height === 1024)).toBe(true);
    expect(manifest.assets.every(asset => !excluded.includes(asset.id))).toBe(true);
    expect(manifest.assets.find(asset => asset.id === 'chinese-staples-xiaolongbao-illustration-screenprint')?.name).toBe('五只小笼包 · 复古丝网印刷插画');
    expect(manifest.assets.find(asset => asset.id === 'dessert-ice-strawberry-cake-photo-overhead')?.style).toBe('斜俯拍静物摄影');
  });

  it('retains the exact request prompts and honestly distinguishes historical archives', () => {
    const prompts = JSON.parse(new TextDecoder().decode(files['prompts.json']!));
    const provenance = JSON.parse(new TextDecoder().decode(files['provenance.json']!));
    expect(prompts.assets).toHaveLength(243); expect(provenance.assets).toHaveLength(243);
    expect(prompts.assets.filter((asset: { archiveKind: string }) => asset.archiveKind === 'historical-archive')).toHaveLength(119);
    expect(prompts.assets.filter((asset: { archiveKind: string }) => asset.archiveKind === 'saved-before-submission')).toHaveLength(124);
    for (const asset of prompts.assets) {
      expect(digest(asset.prompt)).toBe(asset.payloadPromptSha256);
      expect(digest(asset.prompt + '\n')).toBe(asset.promptFileSha256);
      expect(asset.parameters).toMatchObject({ model: 'gpt-image-2', n: 1, quality: 'medium', output_format: 'png' });
    }
    expect(provenance.assets.filter((asset: { derivative: { alphaVerified: boolean } }) => asset.derivative.alphaVerified)).toHaveLength(195);
    for (const file of ['manifest.json', 'prompts.json', 'provenance.json']) {
      expect(new TextDecoder().decode(files[file]!)).not.toMatch(/\.local[\\/]|[A-Z]:[\\/]|Bearer\s+[A-Za-z0-9._~+\/-]{20,}|\bsk-[A-Za-z0-9_-]{20,}\b/);
    }
  });

  it('builds identical bytes from the committed derivatives without the source generation workspace', async () => {
    const second = await buildFoodAssetPack(root, join(temporary, 'second.zip'));
    expect(second.sha256).toBe(digest(bytes));
    expect(second.byteLength).toBe(bytes.length);
  }, 30_000);

  it('rejects altered manifest identity, image bytes, and source records', () => {
    const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']!)); manifest.assets[0].name = '替换后的名称';
    expect(() => validateFoodAssetPack(archive({ ...files, 'manifest.json': encode(manifest) }))).toThrow(/pinned identity/);
    const imageName = Object.keys(files).find(name => name.startsWith('images/'))!;
    const changed = Uint8Array.from(files[imageName]!); changed[changed.length - 1]! ^= 1;
    expect(() => validateFoodAssetPack(archive({ ...files, [imageName]: changed }))).toThrow(/image identity/);
    expect(() => validateFoodAssetPack(archive({ ...files, 'provenance.json': encode({ version: 1 }) }))).toThrow(/metadata identity/);
  }, 30_000);

  it('rejects path traversal, undeclared history, compression, CRC corruption, and excessive archives', () => {
    expect(() => validateFoodAssetPack(archive({ '../manifest.json': new Uint8Array() }))).toThrow(/unsafe/);
    expect(() => validateFoodAssetPack(archive({ ...files, 'request-history.jsonl': new Uint8Array() }))).toThrow(/unsafe/);
    const compressed = Uint8Array.from(bytes); compressed[8] = 8;
    expect(() => validateFoodAssetPack(compressed)).toThrow(/STORE/);
    const corrupted = Uint8Array.from(bytes); corrupted[14]! ^= 1;
    expect(() => validateFoodAssetPack(corrupted)).toThrow(/CRC/);
    expect(() => validateFoodAssetPack(new Uint8Array(FOOD_ASSET_PACK_LIMITS.bytes))).toThrow(/64 MiB/);
    const many = Object.fromEntries(Array.from({ length: 600 }, (_, index) => [`images/item-${index}.webp`, new Uint8Array()]));
    expect(() => validateFoodAssetPack(archive(many))).toThrow(/too many/);
  }, 30_000);
});
