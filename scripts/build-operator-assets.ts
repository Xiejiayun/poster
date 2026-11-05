import type { Plugin } from 'esbuild';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import manifest from '../packages/view-poster/assets/photos/manifest.json' with { type: 'json' };
import { BUILTIN_FONT_ASSETS } from '../packages/doctype-poster/src/builtin-font-assets.ts';
import type { PhotoResource } from '../packages/doctype-poster/src/template-assets.ts';

/** One pinned source catalog for both View and Worker, checked before bundle emission. */
export async function operatorAssetModuleSource(root: string): Promise<string> {
  // The source loader must be registered before resolving NodeNext .js imports.
  const [{ BUILTIN_FONTS }, { verifyBuiltinPhoto }] = await Promise.all([
    import('../packages/doctype-poster/src/model-v3.ts'),
    import('../packages/doctype-poster/src/template-assets.ts'),
  ]);
  const photos: Record<string, { metadata: PhotoResource; base64: string }> = {}, fonts: Record<string, { byteLength: number; base64: string }> = {};
  for (const resource of manifest) {
    const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[resource.mediaType];
    if (!extension || !new RegExp(`^[a-z0-9-]+\\.${extension}$`).test(resource.file) || !/^photo-[a-z0-9-]+\.mjs$/.test(resource.module) || !/^[a-z0-9-]+$/.test(resource.id) || Object.hasOwn(photos, resource.id)) throw new Error('内置摄影目录无效');
    const metadata = resource as PhotoResource, bytes = await readFile(join(root, 'packages/view-poster/assets/photos', resource.file));
    verifyBuiltinPhoto(metadata, bytes);
    photos[resource.id] = { metadata, base64: bytes.toString('base64') };
  }
  for (const [id, asset] of Object.entries(BUILTIN_FONT_ASSETS)) {
    const identity = BUILTIN_FONTS[id];
    if (!identity || !/^[A-Za-z0-9.-]+\.(otf|ttf|woff2)$/.test(asset.file)) throw new Error('内置字体目录无效：' + id);
    if (fonts[identity.digest]) continue;
    const bytes = await readFile(join(root, 'packages/view-poster/assets/fonts', asset.file));
    if (!bytes.length || bytes.length > 4 * 1024 * 1024 || createHash('sha256').update(bytes).digest('hex') !== identity.digest) throw new Error('内置字体摘要或大小不匹配：' + id);
    fonts[identity.digest] = { byteLength: bytes.length, base64: bytes.toString('base64') };
  }
  return `export const photos=${JSON.stringify(photos)};\nexport const fonts=${JSON.stringify(fonts)};\n`;
}

export function posterOperatorAssetsPlugin(root: string): Plugin {
  return { name: 'poster-bundled-assets', setup(build) {
    build.onResolve({ filter: /^poster:bundled-assets$/ }, () => ({ path: 'poster:bundled-assets', namespace: 'poster-bundled-assets' }));
    build.onLoad({ filter: /^poster:bundled-assets$/, namespace: 'poster-bundled-assets' }, async () => ({ contents: await operatorAssetModuleSource(root), loader: 'js' }));
  } };
}

export async function copyOperatorResourceLicenses(root: string, output: string): Promise<void> {
  const catalogs = {
    fonts: ['README.md', 'NotoSansSC-OFL.txt', 'NotoSerifSC-OFL.txt', 'BodoniModa-OFL.txt', 'DMSans-OFL.txt'],
    photos: ['README.md', 'PREMIUM.md', 'AUTUMN.md', 'manifest.json', 'october-provenance.json', 'premium-provenance.json', 'premium-prompts.json', 'autumn-market-provenance.json', 'autumn-market-prompts.json'],
  };
  for (const [kind, names] of Object.entries(catalogs)) {
    const destination = join(output, 'licenses', kind); await mkdir(destination, { recursive: true });
    for (const name of names) await copyFile(join(root, 'packages/view-poster/assets', kind, name), join(destination, name));
  }
}
