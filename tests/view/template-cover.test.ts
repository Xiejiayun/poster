import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { coverAliasModuleSource } from '../../scripts/build-template-covers.js';

declare global {
  interface Window { importCoverDeliveryModule(path: string): Promise<{ default: unknown }> }
}

describe('shared template cover module delivery', () => {
  it('retries a failed shared dependency once for two aliases in the same Chromium document', async () => {
    // This small payload verifies module delivery and identity, not rendered cover artwork.
    const cover = { fixture: 'shared-cover-module', width: 280, height: 180 };
    const aliasPaths = ['/cover-single.mjs', '/cover-set.mjs'];
    const aliasSource = coverAliasModuleSource('cover-shared.mjs');
    const deliveries: { url: string; status: number }[] = [];
    let fail = true, browser: Browser | undefined;
    const server = createServer((request, response) => {
      const url = request.url ?? '/', pathname = new URL(url, 'http://localhost').pathname;
      if (pathname === '/') {
        // Keep native browser import syntax out of Vitest's server-side transform.
        response.setHeader('Content-Type', 'text/html');
        response.end('<!doctype html><title>Cover module delivery fixture</title><script type="module">window.importCoverDeliveryModule=path=>import(path);</script>'); return;
      }
      response.setHeader('Content-Type', 'text/javascript');
      if (aliasPaths.includes(pathname)) { response.end(aliasSource); return; }
      if (pathname === '/cover-shared.mjs') {
        response.statusCode = fail ? 503 : 200;
        deliveries.push({ url, status: response.statusCode });
        response.end(fail ? '/* Intentional shared module delivery failure. */' : `export default ${JSON.stringify(cover)};`); return;
      }
      response.statusCode = 404; response.end();
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    try {
      browser = await chromium.launch({ headless: true });
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/`);
      await page.waitForFunction(() => typeof window.importCoverDeliveryModule === 'function');
      const before = await page.evaluate(() => ({ timeOrigin: performance.timeOrigin, url: location.href }));
      const navigations: string[] = [];
      page.on('framenavigated', frame => navigations.push(frame.url()));
      const failed = await page.evaluate(async paths => {
        const results = await Promise.allSettled(paths.map(path => window.importCoverDeliveryModule(path)));
        return results.map(result => result.status);
      }, aliasPaths);
      expect(failed).toEqual(['rejected', 'rejected']);
      expect(deliveries).toEqual([{ url: '/cover-shared.mjs', status: 503 }]);

      fail = false;
      const retried = await page.evaluate(async paths => {
        const [first, second, canonical] = await Promise.all(paths.map(path => window.importCoverDeliveryModule(path)));
        return {
          covers: [first.default, second.default, canonical.default],
          sharedIdentity: first.default === second.default && first.default === canonical.default,
          timeOrigin: performance.timeOrigin, url: location.href,
        };
      }, [...aliasPaths.map(path => `${path}?retry=1`), '/cover-shared.mjs?retry=1']);
      expect(retried.covers).toEqual([cover, cover, cover]);
      expect(retried.sharedIdentity).toBe(true);
      expect({ timeOrigin: retried.timeOrigin, url: retried.url }).toEqual(before);
      expect(navigations).toEqual([]);
      expect(deliveries).toEqual([{ url: '/cover-shared.mjs', status: 503 }, { url: '/cover-shared.mjs?retry=1', status: 200 }]);
    } finally {
      try { await browser?.close(); }
      finally { await new Promise<void>(done => server.close(() => done())); }
    }
  }, 30000);

  it('rejects shared cover names containing paths, query strings or source text', () => {
    for (const name of ['../cover-shared.mjs', '/cover-shared.mjs', 'cover-shared.mjs?retry=1', "cover-shared.mjs');throw 1;//", 'other.mjs']) {
      expect(() => coverAliasModuleSource(name)).toThrow('Invalid shared cover module');
    }
  });
});
