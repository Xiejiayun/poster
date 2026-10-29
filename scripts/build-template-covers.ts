import { build } from 'esbuild';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { TEXT_RUNTIME_BROWSER_MODULE } from './build-text-runtime.ts';

export function coverAliasModuleSource(name: string): string {
  if (!/^cover-[a-z0-9-]+\.mjs$/.test(name)) throw new Error('Invalid shared cover module');
  return `export default (await import('./${name}'+new URL(import.meta.url).search)).default;\n`;
}

/** Fixed catalog artwork is rendered at build time with the real local fonts,
 * photos and renderer. Opening the catalog therefore needs no decoded fonts. */
export async function buildTemplateCovers(root: string, output: string): Promise<void> {
  // build.ts registers the NodeNext source loader before calling this function.
  // A static source import would be linked before that registration executes.
  const { POSTER_TEMPLATES } = await import('../packages/doctype-poster/src/index.ts');
  const built = await build({ absWorkingDir: root, stdin: { contents: `
    import Konva from 'konva';
    import { effectivePageSize } from '@unidocs/doctype-poster';
    import { prepareTemplate } from './packages/view-poster/src/template-loader.ts';
    import { acquirePageResources, renderScene } from './packages/view-poster/src/render.ts';
    window.cover = async id => {
      const {scene, assets} = await prepareTemplate(id), pageId = scene.pageOrder[0];
      const lease = await acquirePageResources(scene, assets, pageId);
      let stage;
      try {
        const size = effectivePageSize(scene, pageId);
        const width = 280, scale = width / size.width, height = Math.round(size.height * scale);
        stage = new Konva.Stage({container:document.createElement('div'), width, height, scale:{x:scale,y:scale}, listening:false});
        renderScene(stage, scene, lease, pageId);
        return {width, height, dataUrl:stage.toDataURL({mimeType:'image/webp',quality:.88,pixelRatio:1})};
      } finally { stage?.destroy(); lease.release(); }
    };`, resolveDir: root, sourcefile: 'template-cover-build.ts' }, bundle: true, write: false, platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
  const resourceNames = new Set((await readdir(output)).filter(name => /^(font|photo)-[a-z0-9-]+\.mjs$/.test(name)));
  resourceNames.add(TEXT_RUNTIME_BROWSER_MODULE);
  const server = createServer((request, response) => {
    void (async () => {
      const name = new URL(request.url ?? '/', 'http://localhost').pathname.slice(1);
      if (!name) { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><script type="module" src="cover.js"></script>'); return; }
      response.setHeader('Content-Type', 'text/javascript');
      if (name === 'cover.js') response.end(built.outputFiles[0].contents);
      else if (resourceNames.has(name)) response.end(await readFile(join(output, name)));
      else { response.statusCode = 404; response.end(); }
    })().catch(error => { response.statusCode = 500; response.end(String(error)); });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  let browser;
  try {
    browser = await chromium.launch({ headless: true }); const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`);
    await page.waitForFunction(() => typeof (window as any).cover === 'function');
    const coversByDigest = new Map<string, { name: string; content: string }>();
    for (const template of POSTER_TEMPLATES) {
      if (!/^[a-z0-9-]+$/.test(template.id)) throw new Error('Invalid template cover ID');
      const cover = await page.evaluate(async id => (window as any).cover(id), template.id) as { width: number; height: number; dataUrl: string };
      if (!cover.dataUrl.startsWith('data:image/webp;base64,')) throw new Error(`WebP cover generation failed: ${template.id}`);
      const name = `cover-${template.id}.mjs`, content = JSON.stringify(cover), digest = createHash('sha256').update(content).digest('hex');
      const identical = coversByDigest.get(digest);
      // Forward retry generations to the shared cover too: changing only an
      // alias URL would leave a rejected static dependency in the module cache.
      if (identical?.content === content) await writeFile(join(output, name), coverAliasModuleSource(identical.name));
      else { await writeFile(join(output, name), `export default ${content};\n`); coversByDigest.set(digest, { name, content }); }
    }
  } finally { await browser?.close(); await new Promise<void>(done => server.close(() => done())); }
}
