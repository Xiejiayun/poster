import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function buildOperator(root = resolve(import.meta.dirname, '..')): Promise<void> {
  const directory = join(root, 'packages/poster-operator/dist/worker');
  await mkdir(directory, { recursive: true });
  await build({
    absWorkingDir: root, entryPoints: ['packages/poster-operator/src/worker.ts'],
    outfile: join(directory, 'worker.js'), bundle: true, format: 'esm', platform: 'browser',
    target: 'es2024', conditions: ['workerd', 'worker', 'browser'],
    external: ['cloudflare:workers', 'node:*'], sourcemap: true,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await buildOperator();
