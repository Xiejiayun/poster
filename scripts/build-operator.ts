import './source-loader.mjs';
import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { copyWorkerTextRuntime, textRuntimeLicenseBanner } from './build-text-runtime.ts';
import { copyOperatorResourceLicenses, posterOperatorAssetsPlugin } from './build-operator-assets.ts';

export async function buildOperator(root = resolve(import.meta.dirname, '..'), directory = join(root, 'packages/poster-operator/dist/worker'), sourceConditions: string[] = []): Promise<void> {
  await mkdir(directory, { recursive: true });
  await build({
    absWorkingDir: root, entryPoints: ['packages/poster-operator/src/worker.ts'],
    outfile: join(directory, 'worker.js'), bundle: true, format: 'esm', platform: 'browser',
    target: 'es2024', conditions: [...sourceConditions, 'workerd', 'worker', 'browser'],
    // Keep notices in the executable that is actually sent to Miniflare/Worker.
    // Supplying the banner to esbuild keeps generated source-map offsets valid.
    banner: { js: await textRuntimeLicenseBanner(root) },
    external: ['cloudflare:workers', 'node:*'], sourcemap: true,
    plugins:[posterOperatorAssetsPlugin(root), {name:'poster-static-wasm',setup(build){build.onResolve({filter:/\.wasm$/},args=>{
      const source=resolve(args.resolveDir,args.path),expected=join(root,'packages/doctype-poster/assets/text-runtime',basename(source));
      if(source!==expected)throw new Error('Unrecognized Worker WASM input');
      return {path:'./'+basename(source),external:true};
    });}}],
  });
  await copyWorkerTextRuntime(root,directory);
  await copyOperatorResourceLicenses(root,directory);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await buildOperator();
