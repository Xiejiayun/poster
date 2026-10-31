import { realpath } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { chromium, firefox, webkit, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertAnonymousSnapshotDenied } from './anonymous-snapshot.ts';

type SnapshotRequest = {
  requestId: string;
  path: string;
  method: string | undefined;
  status: number;
  cookiePresent: boolean;
  authorizationPresent: boolean;
};

const sessionName = 'snapshot_fixture_session';
const sessionValue = 'signed-in-fixture';

for (const [engineName, engine] of Object.entries({ chromium, firefox, webkit })) {
  describe(`${engineName} anonymous snapshot authorization`, () => {
    let browser: Browser | undefined, server: Server | undefined, origin: string;
    const requests: SnapshotRequest[] = [];
    let requestSequence = 0;

    beforeAll(async () => {
      const fixture = createServer((request, response) => {
        const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
        const requestId = `snapshot-fixture-${++requestSequence}`;
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.setHeader('X-Request-ID', requestId);
        if (path === '/login') {
          response.setHeader('Set-Cookie', `${sessionName}=${sessionValue}; Path=/; HttpOnly; SameSite=Lax`);
          response.end('<title>Signed in fixture</title>');
          return;
        }
        if (path === '/snapshot' || path === '/accepting-snapshot') {
          const cookiePresent = request.headers.cookie !== undefined;
          const authorizationPresent = request.headers.authorization !== undefined;
          const signedIn = request.headers.cookie?.split(';').some(cookie => cookie.trim() === `${sessionName}=${sessionValue}`) ?? false;
          const status = path === '/accepting-snapshot' || signedIn ? 200 : 401;
          // Keep the server-side oracle independent of Playwright's header reporting.
          // Retain presence flags only, never raw credential headers.
          requests.push({ requestId, path, method: request.method, status, cookiePresent, authorizationPresent });
          response.statusCode = status;
          response.end('<title>Snapshot fixture</title>');
          return;
        }
        response.statusCode = 404;
        response.end();
      });
      server = fixture;
      await new Promise<void>((resolve, reject) => {
        fixture.once('error', reject);
        fixture.listen(0, '127.0.0.1', () => { fixture.off('error', reject); resolve(); });
      });
      const address = fixture.address();
      if (!address || typeof address === 'string') throw new Error('HTTP snapshot fixture has no TCP address');
      origin = `http://127.0.0.1:${address.port}`;
      browser = await engine.launch({ headless: true,
        ...(engineName === 'firefox' && process.platform === 'win32' ? { executablePath: await realpath(engine.executablePath()) } : {}),
      });
    });

    afterAll(async () => {
      try { await browser?.close(); }
      finally {
        if (server?.listening) await new Promise<void>((resolve, reject) => {
          server!.close(error => error ? reject(error) : resolve());
          server!.closeAllConnections();
        });
      }
    });

    it('sends an anonymous request from a fresh context and preserves the signed-in session', async () => {
      const signedIn = await browser!.newContext();
      try {
        const page = await signedIn.newPage();
        expect((await page.goto(`${origin}/login`))?.status()).toBe(200);
        expect((await page.goto(`${origin}/snapshot`))?.status()).toBe(200);
        expect(requests.at(-1)).toMatchObject({ path: '/snapshot', method: 'GET', status: 200, cookiePresent: true, authorizationPresent: false });

        const anonymous = await browser!.newContext();
        try {
          expect(await anonymous.cookies()).toEqual([]);
          const result = await assertAnonymousSnapshotDenied(anonymous, `${origin}/snapshot`);
          expect(result).toMatchObject({ status: 401, cookiePresent: false, authorizationPresent: false });
          expect(result.requestId).toBeTypeOf('string');
          expect(requests.find(request => request.requestId === result.requestId)).toEqual({
            requestId: result.requestId, path: '/snapshot', method: 'GET', status: 401,
            cookiePresent: false, authorizationPresent: false,
          });
        } finally { await anonymous.close(); }

        expect((await page.goto(`${origin}/snapshot`))?.status()).toBe(200);
        expect(requests.at(-1)).toMatchObject({ path: '/snapshot', status: 200, cookiePresent: true, authorizationPresent: false });
        expect((await signedIn.cookies()).some(cookie => cookie.name === sessionName)).toBe(true);
      } finally { await signedIn.close(); }
    });

    it('rejects a snapshot endpoint that incorrectly accepts an anonymous request', async () => {
      const context = await browser!.newContext();
      try {
        const before = requests.length;
        await expect(assertAnonymousSnapshotDenied(context, `${origin}/accepting-snapshot`)).rejects.toThrow(/200/);
        expect(requests.slice(before)).toEqual([{
          requestId: expect.any(String), path: '/accepting-snapshot', method: 'GET', status: 200,
          cookiePresent: false, authorizationPresent: false,
        }]);
      } finally { await context.close(); }
    });

    it('rejects a context with cookies before sending a snapshot request', async () => {
      const context = await browser!.newContext();
      try {
        await context.addCookies([{ name: sessionName, value: sessionValue, url: origin }]);
        const before = requests.length;
        await expect(assertAnonymousSnapshotDenied(context, `${origin}/snapshot`)).rejects.toThrow(/cookie/i);
        expect(requests.length).toBe(before);
        expect((await context.cookies()).some(cookie => cookie.name === sessionName)).toBe(true);
      } finally { await context.close(); }
    });
  });
}
