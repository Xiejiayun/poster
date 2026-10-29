import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importOperatorSigningKey, signOperatorWebhook, type OperatorSigningKey } from '@unidocs/service-auth';
import { AgentApiV1BasePath, type OperatorWebhookRequest } from '@unidocs/protocol-platform';
import { encodeSValue } from '@unidocs/svalue-codec';
import type { SValue } from '@unidocs/protocol';
import { applyOperations, BUILTIN_FONTS, initialPosterSnapshot, type PosterDraftScene, type PosterSchemaVersion, type PosterSnapshot } from '@unidocs/doctype-poster';
import { readTextRuntime } from '../../scripts/build-text-runtime.js';
import { posterOperatorAssetsPlugin } from '../../scripts/build-operator-assets.js';
import photoManifest from '../../packages/view-poster/assets/photos/manifest.json' with { type: 'json' };
import { richScene } from '../core/v4-test-support.js';

const root = resolve(import.meta.dirname, '../..');
const documentPath = (documentId: string): string => `${AgentApiV1BasePath.replace('{tenantId}', 'tenant')}/documents/${documentId}`;
const requests: { method: string; path: string; signed: boolean }[] = [];
let runtime: Miniflare, server: Server, portalKey: OperatorSigningKey;
let createTestRuntime: (modelBindings: Record<string, string>) => Miniflare;
let platformOrigin = '';
const unconfiguredModelRequests: string[] = [];
const threadId = (documentId: string) => `thread-${documentId}`;
interface OperationInputSchema { properties: { operations: { maxItems: number; items: { oneOf: { properties: { type: { const: string } } }[] } } } }
interface KindObservation { boundVersion: number; initializedVersion: number; initialHasPageSize: boolean; documentId: string; inputVersion: number; decodedVersion?: number; decodeError?: string; operations: OperationInputSchema }
interface GuardResult { error: string | null; before: unknown; after: unknown; version?: number; instanceId?: string; kinds?: KindObservation[]; evicted?: boolean }
interface ModelRequest {
  model: string;
  tools: { name: string; input_schema: unknown }[];
  messages: { role: string; content: { type: string; tool_use_id?: string; content?: { type: string; text?: string }[] }[] }[];
}
const roundSnapshots = new Map<string, PosterSnapshot>();
const modelCalls = new Map<string, ModelRequest[]>();
const modelReads = new Map<string, { data: { document: PosterDraftScene; pageDirectory: { pageId: string; size: { width: number; height: number } }[] }; version: number }>();
interface AgentCheckResult {
  complete: boolean; capability: string; workingCopyDigest: string; checkBasisDigest: string; engineVersion: string;
  fontDigests: { fontId: string; sha256: string }[];
  layoutInputs: { pageId: string; elementId: string; inputDigest: string }[];
  findings: { code: string; pageId: string; elementId: string; start?: number; end?: number }[];
}
const modelChecks = new Map<string, { data: AgentCheckResult; version: number }[]>();
const submissions = new Map<string, unknown>();
const roundReports = new Map<string, { outcome: string; reason?: string }>();
const serverErrors: string[] = [];
let claimBarrier: { documents: Set<string>; arrived: Set<string>; wait: Promise<void>; release(): void } | undefined;

// Only observations wrap the real factory. The SDK still selects and invokes
// it, then calls the real decode/query/tools. init is an explicit test probe:
// the SDK itself never initializes a missing formal version during a round.
const kindObserver = `
import { createPosterAgentKind as realFactory } from ${JSON.stringify(resolve(root, 'packages/doctype-poster/src/index.ts'))};
export * from ${JSON.stringify(resolve(root, 'packages/doctype-poster/src/index.ts'))};
const entries = [];
export function createPosterAgentKind(context, version, admission, services) {
  const kind = realFactory(context, version, admission, services);
  const entry = { boundVersion: version, operations: kind.agent.tools.find(tool => tool.name === 'apply_operations').inputSchema };
  const probe = kind.documentType.init().then(doc => {
    entry.initializedVersion = doc.schemaVersion;
    entry.initialHasPageSize = Object.hasOwn(doc.pages[doc.pageOrder[0]], 'size');
  });
  entries.push({ entry, probe });
  return { ...kind, decodeSnapshot(value) {
    entry.documentId = value.pages[value.pageOrder[0]].name; entry.inputVersion = value.schemaVersion;
    try { const doc = kind.decodeSnapshot(value); entry.decodedVersion = doc.schemaVersion; return doc; }
    catch (error) { entry.decodeError = error.message; throw error; }
  } };
}
export async function inspectKinds(documentId) {
  await Promise.all(entries.map(value => value.probe));
  return entries.map(value => value.entry).filter(entry => entry.documentId === documentId);
}`;

// Test-only access to the actual inherited DO guard. SQL state is seeded through
// the SDK store to represent a pending round from before the Worker upgrade.
const harness = `
import worker, { PosterAgentSession as BaseSession } from './packages/poster-operator/src/worker.ts';
import { assertKnownPosterDocument } from './packages/poster-operator/src/http.ts';
import { createSqlSessionStore } from '@unidocs/operator-cloudflare';
import { inspectKinds } from 'poster-kind-observer';
import { createPosterAgentKind, initialPosterScene, toDraftScene } from '@unidocs/doctype-poster';
import { createSBlob, isSBlob } from '@unidocs/svalue-codec';
import { checkWorkerDocumentText, workerTextEngine, validateWorkerFontSources } from './packages/poster-operator/src/text-runtime.ts';
import { readBuiltinPhoto, readWorkerBuiltinFontBytes } from './packages/poster-operator/src/bundled-resources.ts';
const sha256 = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
export class PosterAgentSession extends BaseSession {
  instanceId = crypto.randomUUID();
  async evictForTest() { this.ctx.abort('Intentional test eviction after persisting pending work'); }
  async inspectGuard(action, key, event) {
    const store = createSqlSessionStore({ sql: this.ctx.storage.sql, transaction: fn => this.ctx.storage.transactionSync(fn) });
    if (action === 'pending') await store.update(key, state => ({ ...state, pending: { 'old-thread': 7 }, runId: 'old-run', attempt: 2 }));
    if (action === 'round' || action === 'seed') await store.update(key, state => ({ ...state, pending: { ['thread-' + key.documentId]: 0 }, runId: 'run-' + key.documentId }));
    const stateKey = store.currentKey() || key;
    const before = await store.load(stateKey);
    let error = null;
    try {
      if (['pending', 'round', 'alarm'].includes(action)) await this.alarm();
      else if (action !== 'seed') await this.notify(key, event);
    }
    catch (value) { error = value instanceof Error ? value.message : String(value); }
    // A negative decode case deliberately fails. Cancel only its test-created
    // retry alarm so later cases do not run the same expected failure again.
    if (action === 'round' || action === 'alarm') await this.ctx.storage.deleteAlarm();
    return { error, before, after: await store.load(stateKey), instanceId: this.instanceId, kinds: await inspectKinds(key.documentId) };
  }
}
export default {
  async fetch(request, env) {
    if (['/test-bundled-resources', '/test-agent-template'].includes(new URL(request.url).pathname)) {
      // The probes use actual bundled Worker readers and CompiledWasm. The only
      // fixture here is local SBlob persistence; no network/resource fallback is allowed.
      const savedFetch = globalThis.fetch; let fetchAttempts = 0;
      globalThis.fetch = () => { fetchAttempts++; throw new Error('Unexpected resource network request'); };
      try {
        const input = await request.json();
        if (new URL(request.url).pathname === '/test-bundled-resources') {
          const photos = [], fonts = [], rejected = [];
          for (const id of input.photoIds) {
            const first = await readBuiltinPhoto(id), sha = await sha256(first.bytes);
            first.bytes[0] ^= 1;
            const second = await readBuiltinPhoto(id);
            photos.push({ id, assetId: second.assetId, asset: second.asset, sha256: sha, owned: await sha256(second.bytes) === sha });
          }
          for (const id of input.fontIds) {
            const first = await readWorkerBuiltinFontBytes(id), sha = await sha256(first);
            first[0] ^= 1;
            const second = await readWorkerBuiltinFontBytes(id);
            fonts.push({ id, byteLength: second.length, sha256: sha, owned: await sha256(second) === sha });
          }
          for (const id of input.rejectedIds) {
            for (const [kind, load] of [['photo', readBuiltinPhoto], ['font', readWorkerBuiltinFontBytes]]) {
              try { await load(id); rejected.push({ kind, id, error: null }); }
              catch (error) { rejected.push({ kind, id, error: error.message }); }
            }
          }
          return Response.json({ photos, fonts, rejected, fetchAttempts });
        }
        const blobs = new Map(), context = {
          async makeSBlob({ data, contentType }) { const bytes = data.slice(), hash = await sha256(bytes); blobs.set(hash, { bytes, contentType }); return createSBlob(hash); },
          async openSBlob(blob) {
            if (!isSBlob(blob)) throw new Error('Expected actual SDK SBlob');
            const record = blobs.get(blob.hash); if (!record) throw new Error('Missing fixture blob');
            return { size: record.bytes.length, contentType: record.contentType,
              async readBytes({ offset, length }) { return record.bytes.slice(offset, length === undefined ? undefined : offset + length); },
              async *read() { yield record.bytes.slice(); } };
          }
        };
        const kind = createPosterAgentKind(context, 4, { validateFontSources: validateWorkerFontSources },
          { loadPhoto: readBuiltinPhoto, checkV4Text: checkWorkerDocumentText });
        const before = JSON.stringify(input.snapshot), after = await kind.documentType.apply([input.operation], input.snapshot);
        const again = await kind.documentType.apply([input.operation], input.snapshot);
        const check = await kind.documentType.query({ kind: 'check_document' }, after);
        const repeated = await kind.documentType.query({ kind: 'check_document' }, after);
        const read = await kind.documentType.query({ kind: 'read_document' }, after);
        const assets = await Promise.all(Object.entries(after.assets).map(async ([id, asset]) => {
          const record = blobs.get(asset.blob.hash);
          return { id, sdkBlob: isSBlob(asset.blob), byteLength: record.bytes.length, contentType: record.contentType, sha256: await sha256(record.bytes) };
        }));
        return Response.json({ scene: toDraftScene(after), assets, check, repeated, readDigest: read.workingCopyDigest,
          deterministic: JSON.stringify(after) === JSON.stringify(again), inputUnchanged: before === JSON.stringify(input.snapshot), fetchAttempts });
      } catch (error) { return Response.json({ error: error.message, fetchAttempts }); }
      finally { globalThis.fetch = savedFetch; }
    }
    // Test-only probe: the real Worker font service receives the same imported
    // CompiledWasm modules. Any attempt to compile supplied bytes fails visibly.
    if (new URL(request.url).pathname === '/test-font-admission') {
      const bytes = new Uint8Array(await request.arrayBuffer());
      const saved = Object.fromEntries(['Module', 'compile', 'compileStreaming', 'instantiate', 'instantiateStreaming'].map(key => [key, WebAssembly[key]]));
      let compilationAttempts = 0;
      const forbid = () => { compilationAttempts++; throw new Error('Runtime WASM compilation attempted'); };
      WebAssembly.Module = new Proxy(saved.Module, { construct: forbid });
      WebAssembly.compile = forbid; WebAssembly.compileStreaming = forbid; WebAssembly.instantiateStreaming = forbid;
      WebAssembly.instantiate = (module, imports) => { if (!(module instanceof saved.Module)) return forbid(); return saved.instantiate(module, imports); };
      try {
        const engine = await workerTextEngine(), prepared = await engine.prepareFontSource(bytes), scene = initialPosterScene(4);
        scene.fontSources.upload = prepared.metadata; scene.fonts.user = { ...prepared.instance, sourceId: 'upload' };
        await validateWorkerFontSources(scene, { upload: bytes });
        const fonts = await engine.resolveFontInstances(scene, { upload: bytes }, async () => { throw new Error('Unexpected builtin font read'); });
        try {
          const access = engine.access(fonts, 'user'), glyphs = access.shape('Ab');
          const outlineCommands = glyphs.reduce((sum, glyph) => sum + access.outline(glyph.gid).length, 0);
          return Response.json({ error: null, compilationAttempts, metadata: prepared.metadata, glyphIds: glyphs.map(glyph => glyph.gid), outlineCommands });
        } finally { fonts.release(); }
      } catch (error) { return Response.json({ error: error.message, compilationAttempts }); }
      finally { for (const [key, value] of Object.entries(saved)) WebAssembly[key] = value; }
    }
    if (new URL(request.url).pathname === '/test-guard') {
      const { action, documentId, event, versionMap, sessionDocumentId } = await request.json();
      const key = { tenantId: 'tenant', documentId };
      if (action === 'config') {
        try { const version = await assertKnownPosterDocument({ ...env, POSTER_DOCUMENT_TYPE_VERSIONS: versionMap }, key); return Response.json({ error: null, version }); }
        catch (value) { return Response.json({ error: value.message }); }
      }
      const stub = env.POSTER_AGENT_SESSION.get(env.POSTER_AGENT_SESSION.idFromName('tenant:' + (sessionDocumentId || documentId)));
      if (action === 'evict') {
        try { await stub.evictForTest(); return Response.json({ evicted: false }); }
        catch (error) { return Response.json({ evicted: true }); }
      }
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
async function guard(body: object, target = runtime): Promise<GuardResult> {
  const response = await target.dispatchFetch('http://operator.test/test-guard', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(response.status).toBe(200);
  return await response.json() as GuardResult;
}

interface FontProbe { error: string | null; compilationAttempts: number; metadata?: { byteLength: number; digest: string; mediaType: string; embedding: { fsType: number; policyVersion: string } }; glyphIds?: number[]; outlineCommands?: number }
interface CatalogProbe {
  error?: string; fetchAttempts: number;
  photos: { id: string; assetId: string; asset: { byteLength: number; mediaType: string }; sha256: string; owned: boolean }[];
  fonts: { id: string; byteLength: number; sha256: string; owned: boolean }[];
  rejected: { kind: string; id: string; error: string | null }[];
}
interface TemplateProbe {
  error?: string; scene: PosterDraftScene; fetchAttempts: number; inputUnchanged: boolean; deterministic: boolean;
  assets: { id: string; sdkBlob: boolean; byteLength: number; contentType: string; sha256: string }[];
  check: AgentCheckResult; repeated: AgentCheckResult; readDigest: string;
}
async function workerProbe<T>(path: string, input: unknown): Promise<T> {
  const response = await runtime.dispatchFetch(`http://operator.test/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
  expect(response.status).toBe(200); return await response.json() as T;
}
async function fontAdmission(bytes: Uint8Array): Promise<FontProbe> {
  const response = await runtime.dispatchFetch('http://operator.test/test-font-admission', { method: 'POST', body: bytes });
  expect(response.status).toBe(200); return await response.json() as FontProbe;
}
function restrictedEmbedding(original: Uint8Array): Uint8Array {
  const bytes = original.slice(), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let index = 0; index < view.getUint16(4); index++) {
    const directory = 12 + index * 16;
    if (String.fromCharCode(...bytes.subarray(directory, directory + 4)) !== 'OS/2') continue;
    const offset = view.getUint32(directory + 8), length = view.getUint32(directory + 12);
    view.setUint16(offset + 8, 2);
    // Keep the table structurally valid so the rejection tests fsType policy.
    let checksum = 0;
    for (let at = 0; at < length; at += 4) {
      let word = 0; for (let byte = 0; byte < 4; byte++) word = (word * 256 + (at + byte < length ? bytes[offset + at + byte]! : 0)) >>> 0;
      checksum = (checksum + word) >>> 0;
    }
    view.setUint32(directory + 4, checksum); return bytes;
  }
  throw new Error('Bundled font has no OS/2 table');
}

async function requestJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function sendJson(response: ServerResponse, body: unknown) {
  response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(body));
}
async function serveStub(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url!, platformOrigin || 'http://localhost');
  if (url.pathname === '/.well-known/unidocs-platform-jwks') { sendJson(response, { keys: [portalKey.publicJwk] }); return; }
  if (url.pathname.startsWith('/unconfigured-model/')) {
    unconfiguredModelRequests.push(url.pathname); response.writeHead(503).end('No model response fixture for an unconfigured provider'); return;
  }
  if (url.pathname === '/stub-model/v1/messages') {
    // Deterministic local model stub. The real provider translates these
    // responses and the actual AgentSession dispatches read_document/reply.
    const body = await requestJson(request) as ModelRequest;
    expect(body.model).toBe('explicit-local-test-stub');
    const reply = body.tools.find(tool => tool.name === 'reply')!;
    const thread = (reply.input_schema as { properties: { threadId: { enum: string[] } } }).properties.threadId.enum[0];
    const documentId = thread.slice('thread-'.length); expect(roundSnapshots.has(documentId)).toBe(true);
    const calls = modelCalls.get(documentId) ?? []; const step = calls.length; calls.push(body); modelCalls.set(documentId, calls);
    const textCheckRound = documentId === 'known-v4-text-check';
    let content: unknown[];
    if (step === 0) content = [{ type: 'tool_use', id: `read-${documentId}`, name: 'read_document', input: {} }];
    else if (step === 1) {
      const read = body.messages.flatMap(message => message.content).find(part => part.type === 'tool_result' && part.tool_use_id === `read-${documentId}`);
      expect(read).toBeDefined();
      const value = JSON.parse(read!.content!.find(part => part.type === 'text')!.text!);
      expect(value.data.document).toBeDefined(); modelReads.set(documentId, value);
      content = textCheckRound
        ? [{ type: 'tool_use', id: `check-${documentId}-0`, name: 'check_document', input: {} }]
        : [{ type: 'tool_use', id: `reply-${documentId}`, name: 'reply', input: { threadId: thread, text: `Local deterministic stub inspected schema ${value.data.document.schemaVersion}` } }];
    } else if (textCheckRound && step < 4) {
      const checked = body.messages.flatMap(message => message.content).find(part => part.type === 'tool_result' && part.tool_use_id === `check-${documentId}-${step - 2}`);
      expect(checked).toBeDefined();
      const value = JSON.parse(checked!.content!.find(part => part.type === 'text')!.text!);
      expect(value.data).toMatchObject({ complete: true, capability: 'structure+deterministic-text-layout' });
      const checks = modelChecks.get(documentId) ?? []; checks.push(value); modelChecks.set(documentId, checks);
      content = step === 2
        ? [{ type: 'tool_use', id: `check-${documentId}-1`, name: 'check_document', input: {} }]
        : [{ type: 'tool_use', id: `reply-${documentId}`, name: 'reply', input: { threadId: thread, text: 'Explicit local model fixture received real Worker text diagnostics.' } }];
    } else { expect(step).toBe(textCheckRound ? 4 : 2); content = [{ type: 'text', text: 'Local deterministic stub complete.' }]; }
    sendJson(response, { content, stop_reason: (content[0] as { type: string }).type === 'tool_use' ? 'tool_use' : 'end_turn' }); return;
  }
  requests.push({ method: request.method!, path: url.pathname, signed: request.headers['x-unidocs-agent-key-id'] === portalKey.kid && !!request.headers.authorization });
  const match = /\/documents\/([^/]+)(.*)$/.exec(url.pathname), documentId = match?.[1], suffix = match?.[2];
  if (request.method === 'GET' && documentId && suffix === '') {
    sendJson(response, { documentId, name: documentId, documentType: documentId.startsWith('known-v1') ? 'registered-v1' : documentId.startsWith('known-v2') ? 'registered-v2' : documentId.startsWith('known-v3') ? 'registered-v3' : documentId.startsWith('known-v4') ? 'registered-v4' : 'unknown-old-type', currentVersionIdx: 0, agentConsecutiveFailures: 0 }); return;
  }
  if (suffix === '/threads') {
    const items = documentId && roundSnapshots.has(documentId) && !submissions.has(documentId) ? [{ threadId: threadId(documentId), latestCommentIdx: 0, acknowledgedCommentIdx: null }] : [];
    sendJson(response, { items, nextCursor: null }); return;
  }
  if (documentId && roundSnapshots.has(documentId)) {
    if (suffix === '/claims' && request.method === 'POST') {
      expect(await requestJson(request)).toEqual({ threadIds: [threadId(documentId)] });
      if (claimBarrier?.documents.has(documentId)) {
        const barrier = claimBarrier; barrier.arrived.add(documentId);
        if (barrier.arrived.size === barrier.documents.size) barrier.release();
        await barrier.wait;
      }
      sendJson(response, { claimId: `claim-${documentId}`, threads: [{ threadId: threadId(documentId), throughCommentIdx: 0 }], expiresAt: new Date(Date.now() + 300_000).toISOString() }); return;
    }
    if (suffix === `/threads/${threadId(documentId)}`) {
      sendJson(response, { threadId: threadId(documentId), acknowledgedCommentIdx: null, comments: [{ commentIdx: 0, baseVersionIdx: 0,
        content: { text: 'Read this document and report its registered schema. This is a local stub test.', richContent: null, attachments: [] }, location: null }], replies: [] }); return;
    }
    if (suffix === '/versions/0/snapshot') {
      response.setHeader('content-type', 'application/cbor'); response.end(Buffer.from(encodeSValue(roundSnapshots.get(documentId)! as unknown as SValue))); return;
    }
    if (suffix === '/submissions') {
      const body = await requestJson(request) as { submissionId: string; threadUpdates: { threadId: string; respondThroughCommentIdx: number; content: unknown; resultLocations: unknown[] }[] };
      expect(body).not.toHaveProperty('newSnapshotBlob'); expect(body.threadUpdates).toHaveLength(1);
      expect(body.threadUpdates[0].threadId).toBe(threadId(documentId)); submissions.set(documentId, body);
      const committedAt = new Date().toISOString();
      sendJson(response, { submissionId: body.submissionId, state: 'committed', version: null, committedAt,
        replies: body.threadUpdates.map(update => ({ ...update, replyIdx: 0, authorAgentId: 'explicit-local-test-stub', submissionId: body.submissionId, createdAt: committedAt })) }); return;
    }
    if (suffix === `/claims/claim-${documentId}/release`) { await requestJson(request); response.writeHead(204).end(); return; }
  }
  if (suffix === '/round/started') { await requestJson(request); response.writeHead(204).end(); return; }
  if (documentId && suffix === '/round/ended') {
    roundReports.set(documentId, await requestJson(request) as { outcome: string; reason?: string }); response.writeHead(204).end(); return;
  }
  throw new Error(`Unexpected local stub request: ${request.method} ${url.pathname}`);
}

beforeAll(async () => {
  const generated = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const encoded = Buffer.from(await crypto.subtle.exportKey('pkcs8', generated.privateKey)).toString('base64');
  portalKey = (await importOperatorSigningKey(encoded))!;
  server = createServer((request, response) => { void serveStub(request, response).catch(error => {
    serverErrors.push(error instanceof Error ? error.message : String(error)); response.writeHead(500).end('Local protocol stub failed');
  }); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test platform did not listen');
  platformOrigin = `http://127.0.0.1:${address.port}`;
  const nativeModules = await readTextRuntime(root);
  const bundle = await build({ absWorkingDir: root, stdin: { contents: harness, resolveDir: root, sourcefile: 'operator-type-harness.ts' }, write: false,
    bundle: true, format: 'esm', platform: 'browser', target: 'es2024', conditions: ['poster-source', 'workerd', 'worker', 'browser'], external: ['cloudflare:workers', 'node:*'],
    plugins: [posterOperatorAssetsPlugin(root), { name: 'observe-real-kind', setup(plugin) {
      plugin.onResolve({ filter: /^poster-kind-observer$/ }, () => ({ path: 'poster-kind-observer', namespace: 'test-kind' }));
      plugin.onResolve({ filter: /^@unidocs\/doctype-poster$/ }, args => args.importer.replaceAll('\\', '/').endsWith('/poster-operator/src/worker.ts') ? { path: 'poster-kind-observer', namespace: 'test-kind' } : undefined);
      plugin.onLoad({ filter: /.*/, namespace: 'test-kind' }, () => ({ contents: kindObserver, loader: 'ts', resolveDir: root }));
      plugin.onResolve({ filter: /\.wasm$/ }, args => {
        const source = resolve(args.resolveDir, args.path);
        const record = nativeModules.find(value => source === resolve(root, 'packages/doctype-poster/assets/text-runtime', value.file));
        if (!record) throw new Error('Unrecognized Worker WASM input');
        return { path: `./${record.file}`, external: true };
      });
    } }] });
  createTestRuntime = modelBindings => new Miniflare(convertV4MiniflareOptions({ host: '127.0.0.1', port: 0,
    modules: [{ type: 'ESModule', path: resolve(root, 'operator-type-harness.js'), contents: bundle.outputFiles[0].text },
      ...nativeModules.map(record => ({ type: 'CompiledWasm' as const, path: resolve(root, record.file), contents: record.bytes }))],
    compatibilityDate: '2026-08-18', compatibilityFlags: ['nodejs_compat'],
    bindings: { OPERATOR_SIGNING_KEY: encoded, PLATFORM_ORIGIN: platformOrigin, POSTER_DOCUMENT_TYPE_VERSIONS: JSON.stringify({ 'registered-v1': 1, 'registered-v2': 2, 'registered-v3': 3, 'registered-v4': 4 }),
      ...modelBindings },
    durableObjects: { POSTER_AGENT_SESSION: { className: 'PosterAgentSession', useSQLite: true } },
  }));
  runtime = createTestRuntime({ LLM_PROVIDER: 'anthropic', LLM_BASE_URL: `${platformOrigin}/stub-model`, LLM_API_KEY: 'local-stub-only', LLM_MODEL: 'explicit-local-test-stub' });
  await runtime.ready;
}, 30_000);

afterAll(async () => {
  if (runtime) await runtime.dispose();
  if (server) { server.closeAllConnections(); await new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done())); }
  expect(serverErrors).toEqual([]);
});

function prepareRound(documentId: string, version: PosterSchemaVersion) {
  const snapshot = initialPosterSnapshot(version), first = snapshot.pageOrder[0];
  snapshot.pages[first].name = documentId;
  if (snapshot.schemaVersion === 3 || snapshot.schemaVersion === 4) snapshot.pages[first].size = { width: 864, height: 640 };
  roundSnapshots.set(documentId, snapshot);
}
function expectBoundRound(documentId: string, version: PosterSchemaVersion, result: GuardResult) {
  expect(result.error).toBeNull();
  expect(result.after).toMatchObject({ pending: {}, attempt: 0 });
  expect(result.kinds).toHaveLength(1);
  const kind = result.kinds![0];
  expect(kind).toMatchObject({ documentId, boundVersion: version, initializedVersion: version,
    initialHasPageSize: version >= 3, inputVersion: version, decodedVersion: version });
  expect(kind.decodeError).toBeUndefined();
  expect(kind.operations.properties.operations.maxItems).toBe(version === 1 ? 200 : 4096);
  const operationTypes = kind.operations.properties.operations.items.oneOf.map(operation => operation.properties.type.const);
  for (const operation of ['setDefaultPageSize', 'resizePages']) expect(operationTypes.includes(operation)).toBe(version >= 3);
  expect(modelCalls.get(documentId)).toHaveLength(3);
  expect(modelCalls.get(documentId)![0].tools.find(tool => tool.name === 'apply_operations')!.input_schema).toEqual(kind.operations);
  const read = modelReads.get(documentId)!; expect(read).toBeDefined();
  expect(read.version).toBe(0); expect(read.data.document).toEqual(roundSnapshots.get(documentId));
  const doc = roundSnapshots.get(documentId)!;
  expect(read.data.pageDirectory).toMatchObject([{ pageId: doc.pageOrder[0], size: (doc.schemaVersion === 3 || doc.schemaVersion === 4) ? doc.pages[doc.pageOrder[0]].size : doc.pageSize }]);
  expect(submissions.get(documentId)).toMatchObject({ claimId: `claim-${documentId}`, runId: `run-${documentId}`,
    threadUpdates: [{ threadId: threadId(documentId), observedAcknowledgedCommentIdx: null, respondThroughCommentIdx: 0,
      content: { text: `Local deterministic stub inspected schema ${version}` } }] });
  expect(roundReports.get(documentId)).toMatchObject({ outcome: 'succeeded' });
  const accesses = requests.filter(request => request.path.startsWith(documentPath(documentId)));
  expect(accesses.every(request => request.signed)).toBe(true);
  expect(accesses.filter(request => request.path.endsWith('/claims') && request.method === 'POST')).toHaveLength(1);
  expect(accesses.filter(request => request.path.endsWith('/versions/0/snapshot'))).toHaveLength(1);
}

describe('Operator exact registered type boundary in workerd', () => {
  it.each(['default', 'anthropic', 'openai'])('reports missing %s model credentials through the actual SDK round without sending a model request or submission', async provider => {
    const documentId = `known-v4-unconfigured-${provider}`; prepareRound(documentId, 4);
    const before = JSON.stringify(roundSnapshots.get(documentId));
    // Platform/CAS remain protocol fixtures. This independent Worker has no
    // model key or model response fixture; the installed SDK provider must fail.
    const isolated = createTestRuntime({ LLM_BASE_URL: `${platformOrigin}/unconfigured-model/${provider}`,
      ...(provider === 'default' ? {} : { LLM_PROVIDER: provider }) });
    try {
      await isolated.ready;
      const result = await guard({ action: 'round', documentId }, isolated);
      expect(result.error).toBeNull();
      expect(result.kinds).toHaveLength(1);
      expect(result.kinds![0]).toMatchObject({ documentId, boundVersion: 4, initializedVersion: 4, inputVersion: 4, decodedVersion: 4 });
      expect(result.kinds![0].decodeError).toBeUndefined();
      expect(result.after).toMatchObject({ pending: { [threadId(documentId)]: 0 }, attempt: 1, history: [] });
      expect(roundReports.get(documentId)).toMatchObject({ outcome: 'failed', reason: expect.stringMatching(/^Agent run failed: Error: No API key set/) });
      expect(unconfiguredModelRequests).toEqual([]); expect(modelCalls.has(documentId)).toBe(false); expect(submissions.has(documentId)).toBe(false);
      const accesses = requests.filter(request => request.path.startsWith(documentPath(documentId)));
      expect(accesses.every(request => request.signed)).toBe(true);
      expect(accesses.filter(request => request.path.endsWith('/claims') && request.method === 'POST')).toHaveLength(1);
      expect(accesses.filter(request => request.path.endsWith('/versions/0/snapshot'))).toHaveLength(1);
      expect(accesses.some(request => /\/(?:submissions|blobs|versions)$/.test(request.path))).toBe(false);
      expect(JSON.stringify(roundSnapshots.get(documentId))).toBe(before);
    } finally { await isolated.dispose(); }
  }, 30_000);

  it('reads owned bytes from the fixed Worker photo/font catalog and never resolves an arbitrary URL', async () => {
    const rejectedIds = ['https://unavailable.invalid/model-photo.jpg', '../private/font.ttf', 'data:image/png;base64,AAAA'];
    const result = await workerProbe<CatalogProbe>('test-bundled-resources', { photoIds: photoManifest.map(photo => photo.id), fontIds: Object.keys(BUILTIN_FONTS), rejectedIds });
    expect(result.error).toBeUndefined(); expect(result.fetchAttempts).toBe(0);
    expect(result.photos).toHaveLength(photoManifest.length);
    for (const photo of photoManifest) expect(result.photos.find(item => item.id === photo.id)).toMatchObject({ assetId: `photo-${photo.sha256}`, sha256: photo.sha256, owned: true,
      asset: { byteLength: photo.byteLength, mediaType: photo.mediaType, width: photo.width, height: photo.height } });
    expect(result.fonts).toHaveLength(Object.keys(BUILTIN_FONTS).length);
    for (const [id, identity] of Object.entries(BUILTIN_FONTS)) expect(result.fonts.find(item => item.id === id)).toMatchObject({ sha256: identity.digest, owned: true });
    expect(result.rejected).toHaveLength(rejectedIds.length * 2);
    for (const rejected of result.rejected) expect(rejected.error).toMatch(/未知/);
  }, 30_000);

  it.each(['replace-page', 'insert-pages'] as const)('runs editable photographic %s in the actual Worker with pinned assets and real text checks', async mode => {
    const source = applyOperations(richScene('保留内容'), [{ type: 'addPage', pageId: 'target', size: { width: 900, height: 900 } }]);
    const snapshot = { ...source, assets: {}, fontSources: {} };
    const application = mode === 'replace-page' ? { mode, pageIndex: 2, sizePolicy: 'fit-current' } : { mode };
    const result = await workerProbe<TemplateProbe>('test-agent-template', { snapshot, operation: {
      kind: 'apply_template_pages', templateId: 'atelier-editorial-set', templateVersion: '1', targetPageId: 'target', application, idPrefix: 'worker-photo',
    } });
    expect(result.error).toBeUndefined(); expect(result.fetchAttempts).toBe(0); expect(result.inputUnchanged).toBe(true); expect(result.deterministic).toBe(true);
    expect(result.scene.pages['page-1']).toEqual(source.pages['page-1']); expect(result.scene.elements.text).toEqual(source.elements.text);
    expect(result.scene.pageOrder).toHaveLength(mode === 'replace-page' ? 2 : 8);
    expect(result.scene.pageOrder.slice(0, 2)).toEqual(source.pageOrder);
    if (result.scene.schemaVersion !== 4) throw new Error('Expected v4 Worker result');
    expect(result.scene.pages.target.size).toEqual({ width: 900, height: 900 });
    if (mode === 'insert-pages') expect(result.scene.pages.target).toEqual(source.pages.target);
    const photo = photoManifest.find(item => item.id === 'atelier-still-life')!;
    expect(result.assets).toEqual([{ id: `photo-${photo.sha256}`, sdkBlob: true, byteLength: photo.byteLength, contentType: photo.mediaType, sha256: photo.sha256 }]);
    const images = Object.values(result.scene.elements).filter(element => element.type === 'image');
    expect(images.length).toBeGreaterThan(0);
    expect(images.every(element => element.type === 'image' && element.assetId === `photo-${photo.sha256}` && element.slot?.state === 'filled')).toBe(true);
    expect(Object.values(result.scene.elements).filter(element => element.type === 'text').length).toBeGreaterThan(1);
    expect(result.check).toMatchObject({ complete: true, capability: 'structure+deterministic-text-layout', workingCopyDigest: result.readDigest });
    expect(result.check.engineVersion.length).toBeGreaterThan(0); expect(result.check.layoutInputs.length).toBeGreaterThan(1);
    for (const font of result.check.fontDigests) expect(font.sha256).toBe(BUILTIN_FONTS[font.fontId].digest);
    expect(result.repeated).toEqual(result.check);
  }, 30_000);

  it('returns actual deterministic text findings through SDK query tools with an explicit local model fixture', async () => {
    const documentId = 'known-v4-text-check', scene = applyOperations(richScene('中A🙂'), [
      { type: 'setTextRangeStyle', elementId: 'text', start: 1, end: 2, patch: { fontId: 'dm-regular' } },
    ]);
    scene.pages['page-1'].name = documentId; scene.elements.text.width = 12; scene.elements.text.height = 10;
    roundSnapshots.set(documentId, { ...scene, assets: {}, fontSources: {} });
    const result = await guard({ action: 'round', documentId });
    expect(result.error).toBeNull(); expect(result.after).toMatchObject({ pending: {}, attempt: 0 });
    expect(result.kinds).toHaveLength(1); expect(result.kinds![0]).toMatchObject({ boundVersion: 4, decodedVersion: 4 });
    expect(modelCalls.get(documentId)).toHaveLength(5);
    const checks = modelChecks.get(documentId)!; expect(checks).toHaveLength(2); expect(checks[1]).toEqual(checks[0]);
    expect(checks[0].version).toBe(0);
    expect(checks[0].data).toMatchObject({ complete: true, capability: 'structure+deterministic-text-layout' });
    expect(checks[0].data.fontDigests).toEqual(expect.arrayContaining([
      expect.objectContaining({ fontId: 'noto-regular', sha256: BUILTIN_FONTS['noto-regular'].digest }),
      expect.objectContaining({ fontId: 'dm-regular', sha256: BUILTIN_FONTS['dm-regular'].digest }),
    ]));
    expect(checks[0].data.layoutInputs).toEqual([expect.objectContaining({ pageId: 'page-1', elementId: 'text' })]);
    expect(checks[0].data.findings).toContainEqual(expect.objectContaining({ code: 'missing-glyph', pageId: 'page-1', elementId: 'text', start: 2, end: 4 }));
    expect(roundReports.get(documentId)).toMatchObject({ outcome: 'succeeded' });
    expect(submissions.get(documentId)).toMatchObject({ threadUpdates: [{ content: { text: 'Explicit local model fixture received real Worker text diagnostics.' } }] });
  }, 30_000);

  it('admits a real WOFF2 source and shapes outlines using only statically compiled Worker modules', async () => {
    const bytes = new Uint8Array(await readFile(resolve(root, 'packages/view-poster/assets/fonts/NotoSerifSC-Variable.subset.woff2'))), before = bytes.slice();
    const result = await fontAdmission(bytes);
    expect(result.error).toBeNull(); expect(result.compilationAttempts).toBe(0);
    expect(result.metadata).toMatchObject({ byteLength: bytes.length, mediaType: 'font/woff2', digest: createHash('sha256').update(bytes).digest('hex'), embedding: { fsType: 0, policyVersion: 'poster-font-embedding/1' } });
    expect(result.glyphIds).toHaveLength(2); expect(result.glyphIds!.every(id => id > 0)).toBe(true); expect(result.outlineCommands).toBeGreaterThan(0);
    expect(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).equals(before)).toBe(true);
  });

  it('rejects actual restricted fsType font bytes without attempting runtime WASM compilation', async () => {
    const original = new Uint8Array(await readFile(resolve(root, 'packages/view-poster/assets/fonts/DMSans-Regular.ttf'))), before = original.slice();
    const result = await fontAdmission(restrictedEmbedding(original));
    expect(result.error).toMatch(/嵌入权限/); expect(result.compilationAttempts).toBe(0); expect(result.metadata).toBeUndefined();
    expect(Buffer.from(original.buffer, original.byteOffset, original.byteLength).equals(before)).toBe(true);
  });

  it.each(['known-v1-http', 'known-v2-http', 'known-v3-http', 'known-v4-http'])('accepts a signed webhook for %s through the SDK', async documentId => {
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
  it.each([undefined, '', '[]', '{}', '[1]', 'null', '{"registered-v4":5}', '{"registered-v2":"2"}', '{"registered-v1":0}', '{"bad/type":3}'])('fails closed with an invalid version map %s', async versionMap => {
    const result = await guard({ action: 'config', documentId: 'known-v2-invalid-config', versionMap });
    expect(result.error).toBe('Poster document type version map is not configured');
    expect(requests.some(request => request.path.includes('known-v2-invalid-config'))).toBe(false);
  });
  it.each([1, 2, 3, 4])('selects v%s solely from the trusted document registration', async version => {
    const result = await guard({ action: 'config', documentId: `known-v${version}-select`, versionMap: JSON.stringify({ 'registered-v1': 1, 'registered-v2': 2, 'registered-v3': 3, 'registered-v4': 4 }) });
    expect(result).toEqual({ error: null, version });
  });
  it('does not lend the schema binding or persisted state to another document on the same DO', async () => {
    const original = 'known-v1-shared-session';
    const first = await guard({ action: 'notify', documentId: original, event: event(original) });
    expect(first.error).toBeNull();
    const second = await guard({ action: 'notify', documentId: 'known-v3-wrong-session', sessionDocumentId: original, event: event('known-v3-wrong-session') });
    expect(second.error).toBe('Poster session belongs to another document'); expect(second.after).toEqual(second.before);
    expect(requests.some(request => request.path.includes('known-v3-wrong-session'))).toBe(false);
  });
  it.each([1, 2, 3, 4] as const)('runs the actual SDK kind/decode/query/tools for v%s under a nonempty claim with a local model stub', async version => {
    const documentId = `known-v${version}-claimed-round`; prepareRound(documentId, version);
    const result = await guard({ action: 'round', documentId });
    expectBoundRound(documentId, version, result);
  });
  it('keeps v1 and v3 factories isolated when two DO claims resume together', async () => {
    const ids = ['known-v1-concurrent-round', 'known-v3-concurrent-round'] as const;
    prepareRound(ids[0], 1); prepareRound(ids[1], 3);
    let release!: () => void; const wait = new Promise<void>(done => { release = done; });
    const barrier = { documents: new Set<string>(ids), arrived: new Set<string>(), wait, release }; claimBarrier = barrier;
    // Both trusted registration reads finish before either actual kind factory
    // executes. A module-global registration slot would contaminate one round.
    const timeout = setTimeout(release, 5_000);
    try {
      const results = await Promise.all(ids.map(documentId => guard({ action: 'round', documentId })));
      expect([...barrier.arrived].sort()).toEqual([...ids].sort());
      expectBoundRound(ids[0], 1, results[0]); expectBoundRound(ids[1], 3, results[1]);
      expect(results[0].instanceId).not.toBe(results[1].instanceId);
    } finally { clearTimeout(timeout); release(); claimBarrier = undefined; }
  }, 20_000);
  it('reconstructs the trusted v2 binding on a cold alarm after eviction with only persisted pending SQL state', async () => {
    const documentId = 'known-v2-cold-alarm'; prepareRound(documentId, 2);
    const seeded = await guard({ action: 'seed', documentId });
    expect(seeded.kinds).toEqual([]); expect(seeded.instanceId).toBeTypeOf('string');
    expect(requests.some(request => request.path.startsWith(documentPath(documentId)))).toBe(false);
    expect((await guard({ action: 'evict', documentId })).evicted).toBe(true);
    const resumed = await guard({ action: 'alarm', documentId });
    expect(resumed.instanceId).not.toBe(seeded.instanceId);
    expect(resumed.before).toEqual(seeded.after);
    expectBoundRound(documentId, 2, resumed);
  });
  it.each([[1, 3], [2, 3], [3, 2], [4, 3], [3, 4]] as const)('rejects a v%s registration carrying a v%s snapshot in the real SDK decode before model execution', async (registered, actual) => {
    const documentId = `known-v${registered}-wrong-snapshot-v${actual}`; prepareRound(documentId, actual);
    const result = await guard({ action: 'round', documentId });
    // The real core catches a decoder error, reports failure and retains work.
    expect(result.error).toBeNull(); expect(result.kinds).toHaveLength(1);
    expect(result.kinds![0]).toMatchObject({ boundVersion: registered, initializedVersion: registered, inputVersion: actual,
      decodeError: '海报版本与已注册文档类型不一致' });
    expect(result.kinds![0].decodedVersion).toBeUndefined();
    expect(result.after).toMatchObject({ pending: { [threadId(documentId)]: 0 }, attempt: 1, history: [] });
    expect(modelCalls.has(documentId)).toBe(false); expect(submissions.has(documentId)).toBe(false);
    expect(roundReports.get(documentId)).toMatchObject({ outcome: 'failed', reason: '海报版本与已注册文档类型不一致' });
  });
});
