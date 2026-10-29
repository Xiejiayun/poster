import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import manifest from '../packages/view-poster/assets/photos/manifest.json' with { type: 'json' };
import { validateImageHeader } from '../packages/doctype-poster/src/image-header.ts';

/** Emit offline image modules without changing or recompressing the pinned source. */
export async function buildPhotoAssets(root: string, output: string): Promise<void> {
  const modules: { name: string; source: string }[] = [];
  for (const resource of manifest) {
    const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[resource.mediaType];
    if (!extension || !new RegExp(`^[a-z0-9-]+\\.${extension}$`).test(resource.file) || !/^photo-[a-z0-9-]+\.mjs$/.test(resource.module)) {
      throw new Error(`Invalid bundled photo manifest: ${resource.id}`);
    }
    const bytes = await readFile(join(root, 'packages/view-poster/assets/photos', resource.file));
    if (bytes.byteLength !== resource.byteLength) throw new Error(`Bundled photo byte length changed: ${resource.file}`);
    validateImageHeader(bytes, resource.mediaType, resource);
    if (createHash('sha256').update(bytes).digest('hex') !== resource.sha256) throw new Error(`Bundled photo SHA-256 changed: ${resource.file}`);
    const source = `export const base64=${JSON.stringify(bytes.toString('base64'))};\n`;
    if (Buffer.byteLength(source) >= 4 * 1024 * 1024) throw new Error(`Bundled photo module must be smaller than 4 MiB: ${resource.module}`);
    modules.push({ name: resource.module, source });
  }
  await mkdir(output, { recursive: true });
  for (const module of modules) await writeFile(join(output, module.name), module.source);
}
