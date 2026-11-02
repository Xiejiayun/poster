import { build } from 'esbuild';
import { createServer } from 'node:http';
import { basename, resolve } from 'node:path';
import { chromium } from 'playwright';

/** Local React component fixture. It does not claim Host storage or device coverage. */
export async function createM7UiFixture(contents: string, options: { opaqueOrigin?: boolean } = {}) {
  const root = resolve(import.meta.dirname, '../..');
  const built = await build({ absWorkingDir: root, stdin: { contents, resolveDir: root, sourcefile: 'm7-fixture.tsx', loader: 'tsx' }, bundle: true, write: false, outfile: 'test.js', platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
  const modules = new Map(built.outputFiles.map(file => [`/${basename(file.path)}`, file.contents]));
  const server = createServer((request, response) => {
    // Sandboxed View fixtures load modules with Origin: null, just like the Host View.
    if (options.opaqueOrigin) response.setHeader('Access-Control-Allow-Origin', 'null');
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (path === '/opaque' && options.opaqueOrigin) { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><iframe title="opaque editor" sandbox="allow-scripts" src="/" style="width:1700px;height:1100px;border:0"></iframe>'); return; }
    if (path === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/test.css"><div id="root"></div><script type="module" src="/test.js"></script>'); return; }
    if (path.startsWith('/cover-')) { response.setHeader('Content-Type', 'text/javascript'); response.end('const c=document.createElement("canvas");c.width=280;c.height=280;export default {width:280,height:280,dataUrl:c.toDataURL("image/webp")};'); return; }
    const content = modules.get(path); if (!content) { response.statusCode = 404; response.end(); return; }
    response.setHeader('Content-Type', path.endsWith('.css') ? 'text/css' : 'text/javascript'); response.end(content);
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const browser = await chromium.launch({ headless: true });
  return { browser, origin: `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`, async close() { await browser.close(); await new Promise<void>(done => server.close(() => done())); } };
}
