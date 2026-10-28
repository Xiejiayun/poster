import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importOperatorSigningKey, signOperatorWebhook, type OperatorSigningKey } from '@unidocs/service-auth';
import { AgentApiV1BasePath, type OperatorWebhookRequest } from '@unidocs/protocol-platform';

const root = resolve(import.meta.dirname, '../..');
const documentPath = (documentId: string): string => `${AgentApiV1BasePath.replace('{tenantId}', 'tenant')}/documents/${documentId}`;
const requests: { method: string; path: string; signed: boolean }[] = [];
let runtime: Miniflare, server: Server, portalKey: OperatorSigningKey;
let platformOrigin = '';

// Test-only access to the actual inherited DO guard. SQL state is seeded through
// the SDK store to represent a pending round from before the Worker upgrade.
const harness = `
import worker, { PosterAgentSession as BaseSession } from './packages/poster-operator/src/worker.ts';
import { assertKnownPosterDocument } from './packages/poster-operator/src/http.ts';
import { createSqlSessionStore } from '@unidocs/operator-cloudflare';
export class PosterAgentSession extends BaseSession {
  async inspectGuard(action, key, event) {
    const store = createSqlSessionStore({ sql: this.ctx.storage.sql, transaction: fn => this.ctx.storage.transactionSync(fn) });
    if (action === 'pending') await store.update(key, state => ({ ...state, pending: { 'old-thread': 7 }, runId: 'old-run', attempt: 2 }));
    const before = await store.load(key);
    let error = null;
    try { if (action === 'pending') await this.alarm(); else await this.notify(key, event); }
    catch (value) { error = value instanceof Error ? value.message : String(value); }
    return { error, before, after: await store.load(key) };
  }
}
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === '/test-guard') {
      const { action, documentId, event, allowlist } = await request.json();
      const key = { tenantId: 'tenant', documentId };
      if (action === 'config') {
        try { await assertKnownPosterDocument({ ...env, POSTER_KNOWN_DOCUMENT_TYPES: allowlist }, key); return Response.json({ error: null }); }
        catch (value) { return Response.json({ error: value.message }); }
      }
      const stub = env.POSTER_AGENT_SESSION.get(env.POSTER_AGENT_SESSION.idFromName('tenant:' + documentId));
      return Response.json(await stub.inspectGuard(action, key, event));
    }
    return worker.fetch(request, env);
  }
};`;

function event(documentId: string): OperatorWebhookRequest {
  return { protocol: 'unidocs-operator-webhook/v2', tenantId: 'tenant', documentId,
    eventId: `event-${documentId}`, runId: `run-${documentId}`, reason: 'manual.run',
    currentVersionIdx: 0, newComments: [], occurredAt: new Date().toISOString() };
}
async function webhook(documentId: string, signed = true): ReturnType<Miniflare['dispatchFetch']> {
  const body = JSON.stringify(event(documentId));
  const proof = await signOperatorWebhook(new TextEncoder().encode(body), portalKey, new Date());
  return runtime.dispatchFetch(`http://operator.test/tenants/tenant/documents/${documentId}`, {
    method: 'POST', body, headers: { 'content-type': 'application/json',
      ...(signed ? { 'x-unidocs-webhook-timestamp': proof.timestamp, 'x-unidocs-webhook-signature': proof.signature, 'x-unidocs-webhook-key-id': proof.keyId! } : {}) },
  });
}
async function guard(body: object): Promise<{ error: string | null; before: unknown; after: unknown }> {
  const response = await runtime.dispatchFetch('http://operator.test/test-guard', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(response.status).toBe(200);
  return await response.json() as { error: string | null; before: unknown; after: unknown };
}

beforeAll(async () => {
  const generated = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const encoded = Buffer.from(await crypto.subtle.exportKey('pkcs8', generated.privateKey)).toString('base64');
  portalKey = (await importOperatorSigningKey(encoded))!;
  server = createServer((request, response) => {
    const url = new URL(request.url!, platformOrigin || 'http://localhost');
    if (url.pathname === '/.well-known/unidocs-platform-jwks') {
      response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ keys: [portalKey.publicJwk] })); return;
    }
    requests.push({ method: request.method!, path: url.pathname, signed: request.headers['x-unidocs-agent-key-id'] === portalKey.kid && !!request.headers.authorization });
    const match = /\/documents\/([^/]+)$/.exec(url.pathname);
    if (request.method === 'GET' && match) {
      const documentId = match[1];
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ documentId, name: 'Guard test', documentType: documentId.startsWith('known-v1') ? 'registered-v1' : documentId.startsWith('known-v2') ? 'registered-v2' : 'unknown-old-type', currentVersionIdx: 0, agentConsecutiveFailures: 0 })); return;
    }
    if (url.pathname.endsWith('/threads')) {
      response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ items: [], nextCursor: null })); return;
    }
    if (url.pathname.endsWith('/round/started') || url.pathname.endsWith('/round/ended')) { response.writeHead(204).end(); return; }
    response.writeHead(500).end('Unexpected test API request');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test platform did not listen');
  platformOrigin = `http://127.0.0.1:${address.port}`;
  const bundle = await build({ absWorkingDir: root, stdin: { contents: harness, resolveDir: root, sourcefile: 'operator-type-harness.ts' }, write: false,
    bundle: true, format: 'esm', platform: 'browser', target: 'es2024', conditions: ['poster-source', 'workerd', 'worker', 'browser'], external: ['cloudflare:workers', 'node:*'] });
  runtime = new Miniflare(convertV4MiniflareOptions({ host: '127.0.0.1', port: 0, modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: '2026-08-18', compatibilityFlags: ['nodejs_compat'],
    bindings: { OPERATOR_SIGNING_KEY: encoded, PLATFORM_ORIGIN: platformOrigin, POSTER_KNOWN_DOCUMENT_TYPES: JSON.stringify(['registered-v2', 'registered-v1']) },
    durableObjects: { POSTER_AGENT_SESSION: { className: 'PosterAgentSession', useSQLite: true } },
  }));
  await runtime.ready;
}, 30_000);

afterAll(async () => {
  if (runtime) await runtime.dispose();
  if (server) { server.closeAllConnections(); await new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done())); }
});

describe('Operator exact registered type boundary in workerd', () => {
  it.each(['known-v1-http', 'known-v2-http'])('accepts a signed webhook for %s through the SDK', async documentId => {
    const response = await webhook(documentId);
    expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ accepted: true, eventId: `event-${documentId}` });
    const reads = requests.filter(request => request.path.endsWith(`/documents/${documentId}`));
    expect(reads.length).toBeGreaterThanOrEqual(2); expect(reads.every(request => request.signed)).toBe(true);
  });
  it('rejects unknown old registrations after verification and before forwarding to a session', async () => {
    const response = await webhook('unknown-http');
    expect(response.status).toBe(503); expect(await response.json()).toEqual({ error: 'operator_unavailable' });
    expect(requests.filter(request => request.path.includes('/documents/unknown-http'))).toEqual([
      { method: 'GET', path: documentPath('unknown-http'), signed: true },
    ]);
  });
  it('keeps SDK signature verification ahead of the document type lookup', async () => {
    expect((await webhook('unknown-unsigned', false)).status).toBe(401);
    expect(requests.some(request => request.path.includes('unknown-unsigned'))).toBe(false);
  });
  it('rejects a direct DO notification for an unknown type without changing state', async () => {
    const result = await guard({ action: 'notify', documentId: 'unknown-rpc', event: event('unknown-rpc') });
    expect(result.error).toBe('Unsupported Poster document type'); expect(result.after).toEqual(result.before);
    expect(requests.filter(request => request.path.includes('/documents/unknown-rpc'))).toHaveLength(1);
  });
  it('rejects an old persisted pending round before claims, snapshot reads or model execution', async () => {
    const result = await guard({ action: 'pending', documentId: 'unknown-pending' });
    expect(result.error).toBe('Unsupported Poster document type'); expect(result.after).toEqual(result.before);
    expect(result.before).toMatchObject({ pending: { 'old-thread': 7 }, runId: 'old-run', attempt: 2 });
    expect(requests.filter(request => request.path.includes('/documents/unknown-pending'))).toEqual([
      { method: 'GET', path: documentPath('unknown-pending'), signed: true },
    ]);
  });
  it.each([undefined, '', '[]', '{}', '[1]', 'null'])('fails closed with an invalid allowlist %s', async allowlist => {
    const result = await guard({ action: 'config', documentId: 'known-v2-invalid-config', allowlist });
    expect(result.error).toBe('Poster document type allowlist is not configured');
    expect(requests.some(request => request.path.includes('known-v2-invalid-config'))).toBe(false);
  });
});
