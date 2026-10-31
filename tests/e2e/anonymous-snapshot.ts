import assert from 'node:assert/strict';
import type { BrowserContext } from 'playwright';

/** The caller owns a fresh context and its cleanup, separate from the signed-in editor. */
export async function assertAnonymousSnapshotDenied(context: BrowserContext, url: string): Promise<{
  status: number; cookiePresent: boolean; authorizationPresent: boolean; requestId: string | null;
}> {
  assert.equal(context.pages().length, 0, 'Anonymous snapshot context must be unused');
  assert.equal((await context.cookies()).length, 0, 'Anonymous snapshot context must have no cookies');
  const page = await context.newPage();
  // Windows WebKit can send session cookies despite fetch credentials: 'omit'.
  // A new cookie-free context exercises the actual anonymous browser boundary.
  const response = await page.goto(url);
  assert(response, 'Anonymous snapshot navigation must receive an HTTP response');
  assert.equal(response.url(), url, 'Anonymous snapshot read must not redirect');
  const request = response.request();
  assert.equal(request.redirectedFrom(), null, 'Anonymous snapshot read must not redirect');
  const headers = await request.allHeaders();
  const cookiePresent = Object.hasOwn(headers, 'cookie'), authorizationPresent = Object.hasOwn(headers, 'authorization');
  assert.equal(cookiePresent, false, 'Anonymous snapshot request must not send Cookie');
  assert.equal(authorizationPresent, false, 'Anonymous snapshot request must not send Authorization');
  const status = response.status();
  assert([401, 403].includes(status), `Anonymous snapshot read must be denied, got ${status}`);
  return { status, cookiePresent, authorizationPresent, requestId: await response.headerValue('x-request-id') };
}
