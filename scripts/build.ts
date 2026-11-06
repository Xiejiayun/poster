// Resolve local NodeNext TypeScript entrypoints consistently with registration.
import './source-loader.mjs';
import { build } from 'esbuild';
import { mkdir, readFile, readdir, writeFile, cp, rm } from 'node:fs/promises';
import { join, resolve, relative, extname } from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { create as createFont } from 'fontkit';
import ts from 'typescript';
import { buildOperator } from './build-operator.ts';
import { buildPhotoAssets } from './build-photo-assets.ts';
import { buildFoodAssetPack } from './build-food-asset-pack.ts';
import { buildTemplateCovers } from './build-template-covers.ts';
import { fontAssetModuleSource } from './build-font-assets.ts';
import { BUILTIN_FONT_ASSETS } from '../packages/doctype-poster/src/builtin-font-assets.ts';
import { buildBrowserTextRuntime, TEXT_RUNTIME_BROWSER_MODULE, writeViewLicenses } from './build-text-runtime.ts';
import { auditViewGraph } from './audit-view-graph.ts';

const root = resolve(import.meta.dirname, '..'), output = join(root, 'artifacts/view');
if (resolve(output) !== join(root, 'artifacts', 'view')) throw new Error('Invalid View output path');
await rm(output, { recursive: true, force: true }); await mkdir(output, { recursive: true });
const coreSource = join(root, 'packages/doctype-poster/src');
const coreEntries = (await readdir(coreSource, { recursive: true })).filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts')).map(name => join(coreSource, name));
await build({ absWorkingDir: root, entryPoints: coreEntries, outbase: coreSource, outdir: 'packages/doctype-poster/dist', platform: 'neutral', format: 'esm', target: 'es2024' });
const config = ts.parseJsonConfigFileContent(JSON.parse(await readFile(join(root, 'tsconfig.json'), 'utf8')), ts.sys, root);
const declarationOutput = join(root, 'artifacts/types');
const program = ts.createProgram(coreEntries, { ...config.options, noEmit: false, declaration: true, emitDeclarationOnly: true, rootDir: root, outDir: declarationOutput });
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, { getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n' }));
for (const entry of coreEntries) {
  const source = program.getSourceFile(entry); if (!source) throw new Error(`Missing source: ${entry}`);
  const result = program.emit(source); if (result.diagnostics.length) throw new Error('Could not emit doctype declarations');
}
await cp(join(declarationOutput, 'packages/doctype-poster/src'), join(root, 'packages/doctype-poster/dist'), { recursive: true });
const common = { absWorkingDir: root, bundle: true, platform: 'browser' as const, format: 'esm' as const, target: 'es2024', conditions: ['poster-source'], minify: true, define: { 'process.env.NODE_ENV': '"production"' }, legalComments: 'eof' as const };
const viewBuild = await build({ ...common, entryPoints: ['interactive', 'thumbnail'].map(entry => `packages/view-poster/src/${entry}.ts`), outdir: output, splitting: true, chunkNames: 'shared-[hash]', metafile: true });
const codeGraph = auditViewGraph(viewBuild.metafile);
const boundGraph = { ...codeGraph, outputs: await Promise.all(codeGraph.outputs.map(async record => ({ ...record,
  sha256: createHash('sha256').update(await readFile(resolve(root, record.path))).digest('hex'),
}))) };
await writeFile(join(root, 'artifacts/view-code-graph.json'), JSON.stringify(boundGraph, null, 2) + '\n');
await buildBrowserTextRuntime(root,output);
for (const entry of ['interactive', 'thumbnail']) {
  await writeFile(join(output, `${entry}.html`), `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Poster</title><link rel="stylesheet" href="./${entry}.css"></head><body><script type="module" src="./${entry}.js"></script></body></html>`);
}
// Read the newly built metadata so no stale dist snapshot controls font verification.
// Resolve the generated module at runtime so a clean checkout can typecheck
// before dist exists; its type still comes from the current source contract.
const modelModule = '../packages/doctype-poster/dist/model.js';
const { BUILTIN_FONTS } = await import(modelModule) as typeof import('../packages/doctype-poster/src/model.js');
if (Object.keys(BUILTIN_FONT_ASSETS).sort().join() !== Object.keys(BUILTIN_FONTS).sort().join()) throw new Error('Built-in font metadata and assets differ');
for (const [fontId, { file, module }] of Object.entries(BUILTIN_FONT_ASSETS)) {
  const bytes = await readFile(join(root, 'packages/view-poster/assets/fonts', file));
  if (createHash('sha256').update(bytes).digest('hex') !== BUILTIN_FONTS[fontId].digest) throw new Error(`Font changed: ${file}`);
  const font = createFont(bytes);
  if (!('characterSet' in font)) throw new Error('Expected a single font');
  await writeFile(join(output, module), fontAssetModuleSource(bytes, font.characterSet));
}
await writeViewLicenses(root,output);
await buildPhotoAssets(root, output);
await buildTemplateCovers(root, output);

// Generate the type-card from the same browser renderer as editing and export.
const sampleDir = join(root, 'artifacts/sample'); await mkdir(sampleDir, { recursive: true });
await build({ ...common, stdin: { contents: `import {instantiateTemplate} from '@unidocs/doctype-poster'; import {exportRaster} from './packages/view-poster/src/render.ts'; window.sample=async()=>Array.from(await exportRaster(instantiateTemplate('modern-art-exhibit'),{},'png'));`, resolveDir: root, sourcefile: 'sample.ts' }, outfile: join(sampleDir, 'sample.js') });
for (const { module } of Object.values(BUILTIN_FONT_ASSETS)) await cp(join(output, module), join(sampleDir, module));
await cp(join(output,TEXT_RUNTIME_BROWSER_MODULE),join(sampleDir,TEXT_RUNTIME_BROWSER_MODULE));
const server = createServer(async (request, response) => {
  const name = (request.url ?? '/').slice(1);
  if (name === '') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><script type="module" src="sample.js"></script>'); return; }
  if (!['sample.js', TEXT_RUNTIME_BROWSER_MODULE, ...Object.values(BUILTIN_FONT_ASSETS).map(asset => asset.module)].includes(name)) { response.statusCode = 404; response.end(); return; }
  response.setHeader('Content-Type', 'text/javascript'); response.end(await readFile(join(sampleDir, name)));
});
await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
let browser;
try {
  browser = await chromium.launch({ headless: true }); const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`);
  await page.waitForFunction(() => typeof (window as any).sample === 'function');
  const bytes = await page.evaluate(async () => (window as any).sample());
  await writeFile(join(root, 'packages/view-poster/type-card/sample.png'), new Uint8Array(bytes));
} finally { await browser?.close(); await new Promise<void>(done => server.close(() => done())); }

const mime: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
const assets = [];
for (const name of (await readdir(output)).sort()) {
  const bytes = await readFile(join(output, name));
  if (bytes.length > 4 * 1024 * 1024) throw new Error(`View file exceeds 4 MiB: ${name}`);
  assets.push({ path: relative(output, join(output, name)).replaceAll('\\', '/'), contentType: mime[extname(name)], sha256: createHash('sha256').update(bytes).digest('hex'), byteSize: bytes.length });
}
await writeFile(join(root, 'artifacts/view-assets.json'), JSON.stringify({ format: 'poster-view-assets', version: 1, entrypoints: { interactive: 'interactive.html', thumbnail: 'thumbnail.html' }, assets }, null, 2));
await mkdir(join(root, 'packages/view-poster/dist'), { recursive: true });
await cp(output, join(root, 'packages/view-poster/dist/bundle'), { recursive: true });
await buildOperator(root);
const foodPack = await buildFoodAssetPack(root, join(root, 'artifacts/food-dining-v1.poster-assets.zip'));
console.log(`Built Poster doctype, View (${assets.length} assets), type card, Operator, and independent food pack (${foodPack.assetCount} assets).`);
