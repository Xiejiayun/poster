import { expect, test } from 'vitest';
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { createServer as createHttpServer, type ClientRequest, type IncomingMessage } from 'node:http';
import { Agent, request } from 'node:https';
import { createServer, type Socket } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { LocalTlsUpstreamAgent, startLocalTlsBridge, type LocalTlsBridge } from '../../scripts/local-tls.ts';

const fixtureScript = `
const encoder = new TextEncoder();
let uploadChunks = 0, countedPosts = 0;
export default { async fetch(request, env, ctx) {
  const path = new URL(request.url).pathname;
  if (path === '/stats') return Response.json({ uploadChunks, countedPosts });
  if (path === '/idle-post' && request.method === 'POST') {
    countedPosts++;
    return Response.json({ countedPosts, body: await request.text() });
  }
  if (path.startsWith('/stream')) {
    let timer;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: fixture-start\\n\\n'));
        // Keep workerd's response pending without another chunk during the quiet test window.
        timer = setInterval(() => controller.enqueue(encoder.encode('data: fixture-tick\\n\\n')), path === '/stream/silent' ? 60_000 : 25);
      },
      cancel() { clearInterval(timer); }
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } });
  }
  if (path === '/upload') {
    const reader = request.body.getReader(); let bytes = 0;
    for (;;) { const value = await reader.read(); if (value.done) break; uploadChunks++; bytes += value.value.byteLength; }
    return Response.json({ bytes });
  }
  return new Response(await request.text(), { headers: { 'x-fixture': 'workerd' } });
} };`;

async function unusedPort() {
  const server = createServer();
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address(); assert(address && typeof address !== 'string');
  await new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done()));
  return address.port;
}
async function bounded<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(label)), ms); })]); }
  finally { clearTimeout(timer!); }
}
async function until(predicate: () => boolean, label: string, ms = 2_000) {
  const deadline = Date.now() + ms;
  while (!predicate()) { if (Date.now() >= deadline) throw new Error(label); await pause(10); }
}

async function closeNativeUpstream(server: ReturnType<typeof createHttpServer>, sockets: Set<Socket>, bridge?: LocalTlsBridge, client?: Agent) {
  const errors: unknown[] = [];
  client?.destroy();
  try { await bounded(bridge?.dispose() ?? Promise.resolve(), 3_000, 'Native fixture bridge cleanup timed out'); } catch (error) { errors.push(error); }
  for (const socket of sockets) socket.destroy();
  try {
    await bounded(new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done())), 3_000, 'Native fixture server cleanup timed out');
  } catch (error) { errors.push(error); }
  if (errors.length) throw new AggregateError(errors, 'Native fixture cleanup failed');
}

type UpstreamRecord = {
  request: ClientRequest; socket: Socket; route: string; createdAt: number;
  finishedAt?: number; freedAt?: number; freeTimeout?: number;
};
type OpenStream = { request: ClientRequest; response: IncomingMessage; upstream: UpstreamRecord; chunks: () => number; ended: () => boolean };

async function workerdFixture(observeUpstream?: (record: UpstreamRecord) => void) {
  const publicPort = await unusedPort(), upstreamPort = await unusedPort();
  assert.notEqual(publicPort, upstreamPort);
  const origin = `https://127.0.0.1:${publicPort}`;
  const records: UpstreamRecord[] = [], upstreamSockets = new Set<Socket>(), live = new Set<Socket>(), downstreamSockets = new Set<Socket>();
  const closeListenerWarnings: string[] = [];
  const observer = ({ request: req }: { request: ClientRequest }) => {
    if (!req.path.startsWith(`${origin}/`)) return;
    const createdAt = performance.now();
    const register = (socket: Socket) => {
      const record: UpstreamRecord = { request: req, socket, route: new URL(req.path).pathname, createdAt };
      records.push(record);
      req.once('finish', () => { record.finishedAt = performance.now(); });
      socket.once('free', () => { record.freedAt = performance.now(); record.freeTimeout = socket.timeout; });
      observeUpstream?.(record);
      if (!upstreamSockets.has(socket)) {
        upstreamSockets.add(socket); live.add(socket);
        socket.once('close', () => live.delete(socket));
      }
    };
    if (req.socket) register(req.socket); else req.once('socket', register);
  };
  const warning = (value: Error & { type?: string }) => {
    if (value.name === 'MaxListenersExceededWarning' && value.type === 'close') closeListenerWarnings.push('close-listener-limit');
  };
  // Node's request.start fires at _finish, after a streaming upload ends.
  // request.created lets us observe the actual socket while the upload is open.
  const events = channel('http.client.request.created'); events.subscribe(observer as (message: unknown) => void);
  process.on('warning', warning);
  const client = new Agent({ keepAlive: true, maxSockets: 8 });
  let bridge: LocalTlsBridge | undefined, runtime: Miniflare | undefined;
  const trackDownstream = (req: ClientRequest) => req.on('socket', socket => downstreamSockets.add(socket));
  const call = (path: string, body = 'unchanged fixture bytes') => bounded(new Promise<{ status: number; body: string }>((done, fail) => {
    const req = request(`${origin}${path}`, { agent: client, method: 'POST' }, response => {
      const chunks: Buffer[] = []; response.on('data', chunk => chunks.push(Buffer.from(chunk)));
      response.on('error', fail); response.on('end', () => done({ status: response.statusCode!, body: Buffer.concat(chunks).toString() }));
    });
    trackDownstream(req); req.on('error', fail); req.end(body);
  }), 2_000, 'Ordinary request did not complete');
  const stream = (path: string) => bounded(new Promise<OpenStream>((done, fail) => {
    const req = request(`${origin}${path}`, { agent: client }, response => {
      let chunks = 0, ended = false;
      response.on('end', () => { ended = true; });
      response.on('error', () => { /* Expected cancellation/fault is asserted through close and incomplete state. */ });
      response.on('data', () => {
        if (++chunks === 1) {
          const upstream = records.findLast(row => row.route === path); assert(upstream);
          done({ request: req, response, upstream, chunks: () => chunks, ended: () => ended });
        }
      });
    });
    trackDownstream(req); req.on('error', fail); req.end();
  }), 2_000, 'Streaming response did not start');
  const cleanup = async () => {
    const errors: unknown[] = [];
    client.destroy();
    try { await bounded(bridge?.dispose() ?? Promise.resolve(), 3_000, 'Bridge cleanup timed out'); } catch (error) { errors.push(error); }
    try { await bounded(runtime?.dispose() ?? Promise.resolve(), 5_000, 'workerd cleanup timed out'); } catch (error) { errors.push(error); }
    try { await until(() => live.size === 0, 'Upstream sockets leaked after cleanup'); } catch (error) { errors.push(error); }
    events.unsubscribe(observer as (message: unknown) => void); process.off('warning', warning);
    if (errors.length) { throw new AggregateError(errors, 'Fixture cleanup failed'); }
  };
  try {
    bridge = await startLocalTlsBridge([{ origin, upstreamPort }]);
    runtime = new Miniflare(convertV4MiniflareOptions({ host: '127.0.0.1', port: 0, workers: [{
      name: 'lifecycle-fixture', modules: true, compatibilityDate: '2026-08-18',
      unsafeDirectSockets: [{ host: '127.0.0.1', port: upstreamPort, proxy: true }], script: fixtureScript,
    }] }));
    await runtime.ready;
    return { origin, upstreamPort, bridge, runtime, client, records, upstreamSockets, downstreamSockets, live, closeListenerWarnings, call, stream, cleanup, trackDownstream };
  } catch (error) {
    try { await cleanup(); } catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Fixture startup and cleanup failed'); }
    throw error;
  }
}

async function expectFreeBudget(record: UpstreamRecord, label: string) {
  await until(() => record.freedAt !== undefined && (record.freeTimeout ?? 0) > 0, label);
  expect(record.finishedAt).toBeDefined();
  expect(record.freeTimeout).toBeLessThanOrEqual(4_000);
  // request.created follows actual dispatch; allow only listener/rounding skew.
  expect(record.freeTimeout).toBeLessThanOrEqual(Math.ceil(4_000 - (record.freedAt! - record.createdAt)) + 20);
}

/** Hold this Node event loop while the separate workerd process keeps running.
 * No fake clock, socket events, or Agent pool entries are injected. */
function blockUntil(deadline: number) {
  const signal = new Int32Array(new SharedArrayBuffer(4));
  while (performance.now() < deadline) Atomics.wait(signal, 0, 0, Math.ceil(deadline - performance.now()));
}

type WorkerdFixture = Awaited<ReturnType<typeof workerdFixture>>;
function directWorkerdRequest(fixture: WorkerdFixture, agent: LocalTlsUpstreamAgent, path: string, method = 'POST') {
  let req: ClientRequest;
  const result = bounded(new Promise<{ status: number; body: string }>((done, fail) => {
    req = agent.request({ hostname: '127.0.0.1', port: fixture.upstreamPort, method,
      path: `${fixture.origin}${path}`, headers: { host: new URL(fixture.origin).host } }, response => {
      const chunks: Buffer[] = []; response.on('data', chunk => chunks.push(Buffer.from(chunk)));
      response.on('error', fail); response.on('end', () => done({ status: response.statusCode!, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', fail);
  }), 10_000, 'Direct workerd request did not complete');
  // A synchronous assertion can fail before the caller awaits, then cleanup
  // rejects this request. Observe that rejection early, but return the original
  // promise so every normal await still receives and fails on the same error.
  void result.catch(() => {});
  return { request: req!, result };
}
function directWorkerdCall(fixture: WorkerdFixture, agent: LocalTlsUpstreamAgent, path: string, body = 'unchanged fixture bytes') {
  const call = directWorkerdRequest(fixture, agent, path); call.request.end(body); return call.result;
}
function directWorkerdStream(fixture: WorkerdFixture, agent: LocalTlsUpstreamAgent, path: string) {
  return bounded(new Promise<OpenStream>((done, fail) => {
    const req = agent.request({ hostname: '127.0.0.1', port: fixture.upstreamPort, method: 'GET',
      path: `${fixture.origin}${path}`, headers: { host: new URL(fixture.origin).host } }, response => {
      let chunks = 0, ended = false;
      response.on('end', () => { ended = true; });
      response.on('error', () => { /* Cancellation is asserted through the socket's close state. */ });
      response.on('data', () => {
        if (++chunks === 1) {
          const upstream = fixture.records.findLast(row => row.route === path); assert(upstream);
          done({ request: req, response, upstream, chunks: () => chunks, ended: () => ended });
        }
      });
    });
    req.on('error', fail); req.end();
  }), 2_000, 'Direct workerd stream did not start');
}

test('real workerd sequential requests reuse one upstream socket without accumulating close listeners', async () => {
  const fixture = await workerdFixture();
  try {
    const idleCloseCounts: number[] = [];
    for (let index = 0; index < 48; index++) {
      expect(await fixture.call(`/reuse/${index}`, `body-${index}`)).toEqual({ status: 200, body: `body-${index}` });
      await pause(2);
      idleCloseCounts.push(fixture.records.at(-1)!.socket.listenerCount('close'));
    }
    expect(fixture.records).toHaveLength(48);
    expect(fixture.upstreamSockets.size).toBe(1);
    expect(new Set(idleCloseCounts).size).toBe(1);
    expect(idleCloseCounts[0]).toBeLessThan(8);
    expect(fixture.closeListenerWarnings).toEqual([]);
  } finally { await fixture.cleanup(); }
}, 30_000);

test('normal response completion leaves the same upstream socket available for the next request', async () => {
  const fixture = await workerdFixture();
  try {
    expect((await fixture.call('/normal/first')).status).toBe(200);
    const first = fixture.records.at(-1)!.socket; await pause(20);
    const firstDestroyedBeforeNext = first.destroyed;
    expect((await fixture.call('/normal/second')).status).toBe(200);
    const second = fixture.records.at(-1)!.socket;
    expect(firstDestroyedBeforeNext).toBe(false); expect(second).toBe(first); expect(second.destroyed).toBe(false);
  } finally { await fixture.cleanup(); }
}, 30_000);

test('real workerd reuses a socket within its request deadline and retires it before the next POST', async () => {
  const fixture = await workerdFixture();
  try {
    expect((await fixture.call('/retention/first')).status).toBe(200);
    const firstRecord = fixture.records.at(-1)!, first = firstRecord.socket;
    await expectFreeBudget(firstRecord, 'First response did not enter the bounded free pool');
    await pause(1_000);
    expect(first.destroyed).toBe(false);
    let idleStarted = 0, timeoutEvents = 0;
    first.once('free', () => { idleStarted = performance.now(); });
    first.on('timeout', () => { timeoutEvents++; });
    expect((await fixture.call('/retention/reuse')).status).toBe(200);
    const reused = fixture.records.at(-1)!;
    expect(reused.socket).toBe(first); expect(reused.request.reusedSocket).toBe(true);
    await expectFreeBudget(reused, 'Reused response did not rearm the remaining free budget');
    expect(idleStarted).toBeGreaterThan(0);
    await until(() => first.destroyed && !fixture.live.has(first), 'Idle upstream was not retired', 6_500);
    expect(performance.now() - reused.createdAt).toBeGreaterThanOrEqual(3_900);
    expect(timeoutEvents).toBe(1);
    expect(await fixture.call('/idle-post', 'must-not-be-replayed')).toEqual({
      status: 200, body: JSON.stringify({ countedPosts: 1, body: 'must-not-be-replayed' }),
    });
    const post = fixture.records.find(row => row.route === '/idle-post')!;
    expect(post.socket).not.toBe(first); expect(post.request.reusedSocket).toBe(false);
    expect(fixture.records.filter(row => row.route === '/idle-post')).toHaveLength(1);
    expect(JSON.parse((await fixture.call('/stats')).body).countedPosts).toBe(1);
  } finally { await fixture.cleanup(); }
}, 30_000);

test('real workerd response processing delay consumes the request reuse budget instead of extending it', async () => {
  let headersReceivedAt = 0, releasedAt = 0, responseStatus: number | undefined, closedAt = 0, timeoutEvents = 0;
  const fixture = await workerdFixture(record => {
    if (record.route !== '/delayed-free') return;
    record.socket.once('close', () => { closedAt = performance.now(); });
    record.socket.on('timeout', () => { timeoutEvents++; });
    record.request.prependOnceListener('response', response => {
      // These real headers prove workerd has responded before Node is stalled.
      responseStatus = response.statusCode; headersReceivedAt = performance.now();
      blockUntil(headersReceivedAt + 1_250); releasedAt = performance.now();
    });
  });
  const agent = new LocalTlsUpstreamAgent();
  try {
    expect(await directWorkerdCall(fixture, agent, '/delayed-free', 'delayed response bytes')).toEqual({ status: 200, body: 'delayed response bytes' });
    const record = fixture.records.find(row => row.route === '/delayed-free')!;
    await expectFreeBudget(record, 'Delayed response did not enter the bounded free pool');
    expect(responseStatus).toBe(200); expect(headersReceivedAt).toBeGreaterThan(record.createdAt);
    expect(releasedAt - headersReceivedAt).toBeGreaterThanOrEqual(1_250);
    expect(record.freedAt).toBeGreaterThanOrEqual(releasedAt);
    expect(record.freeTimeout).toBeLessThan(2_800);
    await until(() => closedAt > 0 && !fixture.live.has(record.socket), 'Delayed response socket was not retired', 5_000);
    expect(closedAt - record.createdAt).toBeGreaterThanOrEqual(3_900);
    // The remaining budget is bounded above, not event-loop callback latency.
    expect(timeoutEvents).toBe(1);
    expect(fixture.records.filter(row => row.route === '/delayed-free')).toHaveLength(1);
  } finally { agent.destroy(); await fixture.cleanup(); }
}, 30_000);

test('real workerd POST synchronously rejects an expired free socket before delayed timers can run', async () => {
  const fixture = await workerdFixture(), agent = new LocalTlsUpstreamAgent();
  try {
    expect((await directWorkerdCall(fixture, agent, '/blocked-dispatch/warm')).status).toBe(200);
    const first = fixture.records.at(-1)!;
    await expectFreeBudget(first, 'Dispatch fixture did not enter the free pool');
    let timeoutEvents = 0;
    first.socket.on('timeout', () => { timeoutEvents++; });
    blockUntil(first.createdAt + 4_250);
    expect(first.socket.destroyed).toBe(false); expect(timeoutEvents).toBe(0);
    // Keep creation and the synchronous assertion in this same turn. Going via
    // HTTPS would yield before the bridge dispatch and let timers hide the bug.
    const post = directWorkerdRequest(fixture, agent, '/idle-post');
    expect(first.socket.destroyed).toBe(true); expect(timeoutEvents).toBe(0);
    post.request.end('must-not-be-replayed');
    expect(await post.result).toEqual({ status: 200, body: JSON.stringify({ countedPosts: 1, body: 'must-not-be-replayed' }) });
    const observed = fixture.records.find(row => row.route === '/idle-post')!;
    expect(observed.socket).not.toBe(first.socket); expect(observed.request.reusedSocket).toBe(false);
    expect(fixture.records.filter(row => row.route === '/idle-post')).toHaveLength(1);
    expect(JSON.parse((await directWorkerdCall(fixture, agent, '/stats')).body).countedPosts).toBe(1);
  } finally { agent.destroy(); await fixture.cleanup(); }
}, 30_000);

test('mixed workerd pool retires an expired tail, reuses the healthy socket, and preserves active SSE', async () => {
  const fixture = await workerdFixture(), agent = new LocalTlsUpstreamAgent();
  try {
    const upload = directWorkerdRequest(fixture, agent, '/upload');
    // Observe errors immediately while this upload deliberately remains active.
    const uploadOutcome = upload.result.then(result => ({ result }), error => ({ error }));
    upload.request.write('first'); upload.request.flushHeaders();
    await until(() => fixture.records.some(row => row.route === '/upload'), 'Mixed-pool upload did not acquire a socket');
    const older = fixture.records.find(row => row.route === '/upload')!;
    const stream = await directWorkerdStream(fixture, agent, '/stream/silent');
    // A fresh Node socket has timeout undefined until setTimeout is called.
    // Preserve that initial no-timeout state rather than requiring an assignment.
    const activeTimeout = stream.upstream.socket.timeout;
    let activeTimeoutEvents = 0;
    stream.upstream.socket.on('timeout', () => { activeTimeoutEvents++; });
    expect(activeTimeout ?? 0).toBe(0);
    await pause(1_500);
    expect(await directWorkerdCall(fixture, agent, '/mixed-pool/fresh', 'fresh response')).toEqual({ status: 200, body: 'fresh response' });
    const healthy = fixture.records.find(row => row.route === '/mixed-pool/fresh')!;
    await expectFreeBudget(healthy, 'Healthy mixed-pool socket did not become free');
    upload.request.end('last');
    expect(await uploadOutcome).toEqual({ result: { status: 200, body: JSON.stringify({ bytes: Buffer.byteLength('firstlast') }) } });
    await expectFreeBudget(older, 'Older mixed-pool upload did not become free');
    expect(healthy.socket).not.toBe(older.socket);
    // Build this order through real responses, never by editing Agent internals.
    expect(Object.values(agent.freeSockets).some(pool => pool?.[0] === healthy.socket && pool[1] === older.socket)).toBe(true);
    let timeoutEvents = 0;
    older.socket.on('timeout', () => { timeoutEvents++; });
    blockUntil(older.createdAt + 4_250);
    expect(older.socket.destroyed).toBe(false); expect(timeoutEvents).toBe(0);
    expect(performance.now() - healthy.createdAt).toBeLessThan(3_500);
    const post = directWorkerdRequest(fixture, agent, '/idle-post');
    expect(older.socket.destroyed).toBe(true); expect(healthy.socket.destroyed).toBe(false);
    expect(stream.upstream.socket.destroyed).toBe(false); expect(stream.upstream.socket.timeout).toBe(activeTimeout);
    post.request.end('mixed-pool-single-post');
    expect(await post.result).toEqual({ status: 200, body: JSON.stringify({ countedPosts: 1, body: 'mixed-pool-single-post' }) });
    const observed = fixture.records.find(row => row.route === '/idle-post')!;
    expect(observed.socket).toBe(healthy.socket); expect(observed.request.reusedSocket).toBe(true);
    expect(fixture.records.filter(row => row.route === '/idle-post')).toHaveLength(1);
    expect(fixture.records.filter(row => row.route === '/upload')).toHaveLength(1);
    expect(JSON.parse((await directWorkerdCall(fixture, agent, '/stats')).body).countedPosts).toBe(1);
    expect(stream.chunks()).toBe(1); expect(stream.ended()).toBe(false); expect(stream.response.complete).toBe(false);
    expect(stream.upstream.socket.destroyed).toBe(false); expect(stream.upstream.socket.timeout).toBe(activeTimeout);
    expect(activeTimeoutEvents).toBe(0);
    stream.response.destroy();
    await until(() => !fixture.live.has(stream.upstream.socket), 'Mixed-pool SSE cancellation did not close its socket');
  } finally { agent.destroy(); await fixture.cleanup(); }
}, 30_000);

test('a silent workerd SSE reused from the free pool has no active timeout after four seconds', async () => {
  const fixture = await workerdFixture();
  try {
    expect((await fixture.call('/silent/warm')).status).toBe(200);
    const warmRecord = fixture.records.at(-1)!, warm = warmRecord.socket;
    await expectFreeBudget(warmRecord, 'SSE warm socket did not enter the bounded free pool');
    let timeoutEvents = 0;
    // Observe the socket itself: Node need not forward an active timeout to the request.
    warm.on('timeout', () => { timeoutEvents++; });
    const stream = await fixture.stream('/stream/silent');
    expect(stream.upstream.socket).toBe(warm); expect(stream.upstream.request.reusedSocket).toBe(true);
    expect(warm.timeout).toBe(0);
    await pause(4_300);
    expect(stream.chunks()).toBe(1); expect(stream.ended()).toBe(false); expect(stream.response.complete).toBe(false);
    expect(warm.destroyed).toBe(false); expect(warm.timeout).toBe(0); expect(timeoutEvents).toBe(0);
    stream.response.destroy();
    await until(() => warm.destroyed && !fixture.live.has(warm), 'Cancelled silent SSE left its upstream open');
    expect(fixture.records.filter(row => row.route === '/stream/silent')).toHaveLength(1);
  } finally { await fixture.cleanup(); }
}, 30_000);

test('a slow workerd upload reused from the free pool has no active timeout and completes once', async () => {
  const fixture = await workerdFixture();
  try {
    expect((await fixture.call('/slow-upload/warm')).status).toBe(200);
    const warmRecord = fixture.records.at(-1)!, warm = warmRecord.socket;
    await expectFreeBudget(warmRecord, 'Upload warm socket did not enter the bounded free pool');
    let timeoutEvents = 0;
    warm.on('timeout', () => { timeoutEvents++; });
    const upload = request(`${fixture.origin}/upload`, { agent: fixture.client, method: 'POST' });
    fixture.trackDownstream(upload);
    const completion = new Promise<{ status: number; body: string; complete: boolean }>((done, fail) => {
      upload.on('response', response => {
        const chunks: Buffer[] = []; response.on('data', chunk => chunks.push(Buffer.from(chunk)));
        response.on('error', fail);
        response.on('end', () => done({ status: response.statusCode!, body: Buffer.concat(chunks).toString(), complete: response.complete }));
      });
      upload.on('error', fail);
    });
    // Retain early failures while the request is intentionally left unfinished.
    const outcome = completion.then(result => ({ result }), error => ({ error }));
    const firstChunk = 'first slow upload chunk', lastChunk = 'last slow upload chunk';
    upload.write(firstChunk); upload.flushHeaders();
    await until(() => fixture.records.some(row => row.route === '/upload'), 'Slow upload did not acquire an upstream');
    const upstream = fixture.records.find(row => row.route === '/upload')!;
    expect(upstream.socket).toBe(warm); expect(upstream.request.reusedSocket).toBe(true); expect(warm.timeout).toBe(0);
    let received = false;
    for (let index = 0; index < 50 && !received; index++) {
      received = JSON.parse((await fixture.call('/stats')).body).uploadChunks > 0;
      if (!received) await pause(10);
    }
    expect(received).toBe(true);
    await pause(4_300);
    expect(warm.destroyed).toBe(false); expect(warm.timeout).toBe(0); expect(timeoutEvents).toBe(0);
    expect(upload.writableFinished).toBe(false);
    upload.end(lastChunk);
    expect(await bounded(outcome, 2_000, 'Slow upload did not finish')).toEqual({ result: {
      status: 200, body: JSON.stringify({ bytes: Buffer.byteLength(firstChunk + lastChunk) }), complete: true,
    } });
    expect(fixture.records.filter(row => row.route === '/upload')).toHaveLength(1);
  } finally { await fixture.cleanup(); }
}, 30_000);

test('live workerd SSE permits ordinary requests and client response cancellation closes its upstream', async () => {
  const fixture = await workerdFixture();
  try {
    const stream = await fixture.stream('/stream/concurrent');
    for (let index = 0; index < 8; index++) expect(await fixture.call(`/ordinary/${index}`, `ordinary-${index}`)).toEqual({ status: 200, body: `ordinary-${index}` });
    await until(() => stream.chunks() >= 2, 'SSE did not remain live');
    expect(stream.ended()).toBe(false); expect(stream.response.complete).toBe(false); expect(stream.upstream.socket.destroyed).toBe(false);
    stream.response.destroy();
    await until(() => stream.upstream.socket.destroyed && !fixture.live.has(stream.upstream.socket), 'Cancelled response did not close upstream');
    expect(fixture.records.filter(row => row.route === '/stream/concurrent')).toHaveLength(1);
  } finally { await fixture.cleanup(); }
}, 30_000);

test('client cancellation during an unfinished workerd upload closes the upstream socket', async () => {
  const fixture = await workerdFixture();
  try {
    let cancellationRequested = false;
    const unexpectedUploadErrors: unknown[] = [];
    const upload = request(`${fixture.origin}/upload`, { agent: fixture.client, method: 'POST' });
    fixture.trackDownstream(upload); upload.on('error', error => { if (!cancellationRequested) unexpectedUploadErrors.push(error); });
    upload.write('first unfinished upload chunk'); upload.flushHeaders();
    let received = false;
    for (let index = 0; index < 50 && !received; index++) {
      received = JSON.parse((await fixture.call('/stats')).body).uploadChunks > 0;
      if (!received) await pause(10);
    }
    expect(received).toBe(true);
    const upstream = fixture.records.find(row => row.route === '/upload')!; expect(upstream).toBeDefined();
    cancellationRequested = true;
    upload.destroy();
    await until(() => upstream.socket.destroyed && !fixture.live.has(upstream.socket), 'Cancelled upload did not close upstream');
    expect(unexpectedUploadErrors).toEqual([]);
    expect(fixture.records.filter(row => row.route === '/upload')).toHaveLength(1);
  } finally { await fixture.cleanup(); }
}, 30_000);

test('dispose closes idle and active upstream sockets and finishes within a bounded interval', async () => {
  const fixture = await workerdFixture();
  try {
    const first = await fixture.stream('/stream/dispose-one'), second = await fixture.stream('/stream/dispose-two');
    expect((await fixture.call('/idle-before-dispose')).status).toBe(200); await pause(20);
    const idle = fixture.records.findLast(row => row.route === '/idle-before-dispose')!.socket;
    const hadIdleUpstream = !idle.destroyed;
    expect(first.upstream.socket.destroyed).toBe(false); expect(second.upstream.socket.destroyed).toBe(false);
    const started = performance.now(); await bounded(fixture.bridge.dispose(), 3_000, 'dispose exceeded bound');
    await until(() => fixture.live.size === 0 && [...fixture.downstreamSockets].every(socket => socket.destroyed), 'dispose left a socket alive');
    const elapsedMs = performance.now() - started;
    expect(hadIdleUpstream).toBe(true); expect(idle.destroyed).toBe(true); expect(elapsedMs).toBeLessThan(3_000);
    await bounded(fixture.bridge.dispose(), 1_000, 'Repeated dispose did not finish');
  } finally { await fixture.cleanup(); }
}, 30_000);

test('upstream closes a reused idle connection and the next POST reconnects exactly once', async () => {
  const received: { method: string; body: string; socket: Socket }[] = [], live = new Set<Socket>();
  const upstream = createHttpServer((req, response) => {
    const chunks: Buffer[] = []; req.on('data', chunk => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString();
      received.push({ method: req.method!, body, socket: req.socket }); response.end(body || 'ready');
    });
  });
  upstream.on('connection', socket => { live.add(socket); socket.once('close', () => live.delete(socket)); });
  await new Promise<void>(done => upstream.listen(0, '127.0.0.1', done));
  const address = upstream.address(); assert(address && typeof address !== 'string');
  const origin = `https://127.0.0.1:${await unusedPort()}`, client = new Agent({ keepAlive: true });
  let bridge: LocalTlsBridge | undefined;
  const call = (method: string, body = '') => bounded(new Promise<{ status: number; body: string }>((done, fail) => {
    const req = request(origin, { agent: client, method }, response => {
      const chunks: Buffer[] = []; response.on('data', chunk => chunks.push(Buffer.from(chunk)));
      response.on('error', fail); response.on('end', () => done({ status: response.statusCode!, body: Buffer.concat(chunks).toString() }));
    }); req.on('error', fail); req.end(body);
  }), 2_000, 'Idle-close reconnect did not complete');
  try {
    bridge = await startLocalTlsBridge([{ origin, upstreamPort: address.port }]);
    expect(await call('GET')).toEqual({ status: 200, body: 'ready' });
    expect(await call('GET')).toEqual({ status: 200, body: 'ready' });
    const reusedBeforeIdleClose = received[0].socket === received[1].socket, old = received[1].socket;
    old.end(); await until(() => !live.has(old), 'Upstream idle close did not finish'); await pause(20);
    expect(await call('POST', 'must-not-be-replayed')).toEqual({ status: 200, body: 'must-not-be-replayed' });
    const posts = received.filter(row => row.method === 'POST');
    expect(reusedBeforeIdleClose).toBe(true); expect(old.destroyed).toBe(true);
    expect(posts).toHaveLength(1); expect(posts[0].socket).not.toBe(old);
  } finally {
    await closeNativeUpstream(upstream, live, bridge, client);
  }
}, 30_000);

test.each(['before-headers', 'partial-body'] as const)('actual TCP upstream disconnect %s is visible and is not retried', async mode => {
  let upstreamRequests = 0, responseEnded = false, clientResponse: IncomingMessage | undefined;
  const upstreamSockets = new Set<Socket>();
  const upstream = createHttpServer((_request, response) => {
    upstreamRequests++;
    if (mode === 'before-headers') response.destroy();
    else {
      response.writeHead(200, { 'content-length': '100', 'x-fixture': 'deliberately-incomplete' });
      response.write('partial'); setTimeout(() => response.destroy(), 20);
    }
  });
  upstream.on('connection', socket => { upstreamSockets.add(socket); socket.once('close', () => upstreamSockets.delete(socket)); });
  await new Promise<void>(done => upstream.listen(0, '127.0.0.1', done));
  const address = upstream.address(); assert(address && typeof address !== 'string');
  const origin = `https://127.0.0.1:${await unusedPort()}`;
  let bridge: LocalTlsBridge | undefined;
  try {
    bridge = await startLocalTlsBridge([{ origin, upstreamPort: address.port }]);
    const result = await bounded(new Promise<{ status: number; body: string; complete: boolean }>((done, fail) => {
      const req = request(origin, { agent: false, method: 'POST' }, response => {
        clientResponse = response;
        const chunks: Buffer[] = []; response.on('data', chunk => chunks.push(Buffer.from(chunk)));
        response.on('end', () => { responseEnded = true; });
        response.on('error', () => { /* Incomplete body is asserted below after close. */ });
        response.on('close', () => done({ status: response.statusCode!, body: Buffer.concat(chunks).toString(), complete: response.complete }));
      }); req.on('error', fail); req.end('must-not-be-replayed');
    }), 2_000, 'Upstream disconnect was not delivered');
    await pause(50);
    expect(upstreamRequests).toBe(1);
    if (mode === 'before-headers') expect(result).toEqual({ status: 502, body: '', complete: true });
    else { expect(result).toEqual({ status: 200, body: 'partial', complete: false }); expect(responseEnded).toBe(false); expect(clientResponse!.aborted).toBe(true); }
  } finally {
    await closeNativeUpstream(upstream, upstreamSockets, bridge);
  }
}, 30_000);
