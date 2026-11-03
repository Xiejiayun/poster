import assert from 'node:assert/strict';
import { request, type APIRequestContext } from 'playwright';

/** A separate HTTP session cannot inherit the editor's cookies or HTTP authentication. */
export function createAnonymousSnapshotContext(ignoreHTTPSErrors = false): Promise<APIRequestContext> {
  return request.newContext({ storageState: { cookies: [], origins: [] }, extraHTTPHeaders: {}, ignoreHTTPSErrors });
}

/** The caller owns this request context and disposes it through the verification lifecycle. */
export async function assertAnonymousSnapshotDenied(context: APIRequestContext, url: string): Promise<{
  transport: 'playwright-api'; status: number; initialCookieCount: number; requestId: string | null;
}> {
  const initialCookieCount = (await context.storageState()).cookies.length;
  assert.equal(initialCookieCount, 0, 'Anonymous snapshot context must have no cookies');
  // Test Host authorization without the editor's session or a browser JSON viewer.
  // Disabling redirects prevents a login page from satisfying this endpoint check.
  const response = await context.get(url, { maxRedirects: 0, failOnStatusCode: false });
  assert.equal(response.url(), url, 'Anonymous snapshot read must not redirect');
  const status = response.status();
  assert([401, 403].includes(status), `Anonymous snapshot read must be denied, got ${status}`);
  return { transport: 'playwright-api', status, initialCookieCount, requestId: response.headers()['x-request-id'] ?? null };
}
