import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import type { PosterRegistration } from '../../scripts/dev-local.ts';
import { runResourcesE2e } from '../e2e/resources-e2e.ts';

// Injected resource failures exercise the production helper's ownership only.
// No synthetic page or file in these tests is browser/Host acceptance evidence.
describe('resource helper lifecycle with injected browser resources', () => {
  let temporary: string, output: string;
  beforeEach(async () => { temporary = await mkdtemp(join(tmpdir(), 'poster-resource-lifecycle-')); output = join(temporary, 'run'); });
  afterEach(async () => { await rm(temporary, { recursive: true, force: true }); });
  const registration = { urls: { portal: 'https://explicit-lifecycle-fixture.invalid' } } as PosterRegistration;
  const report = async (directory: string) => JSON.parse(await readFile(join(directory, 'resources/evidence.json'), 'utf8'));

  it('closes the acquired context after cookie initialization fails and captures a page delivered while closing', async () => {
    const initialization = new Error('injected cookie initialization failure'), context = new EventEmitter(), latePage = new EventEmitter();
    let closed = false;
    const owned = Object.assign(context, {
      pages: () => [], addCookies: async () => { throw initialization; },
      close: async () => { closed = true; context.emit('page', latePage); latePage.emit('pageerror', new Error('late initialization page error')); },
    });
    const browser = { browserType: () => ({ name: () => 'chromium' }), newContext: async () => owned };
    const page = { context: () => ({ browser: () => browser, cookies: async () => [] }) } as unknown as Page;
    const error = await runResourcesE2e({ page, registration, output, check: async () => { throw new Error('Business must not start'); } }).catch(value => value);
    expect(error).toBeInstanceOf(AggregateError); expect(error.cause).toBe(initialization); expect(closed).toBe(true);
    const final = await report(output);
    expect(final.passed).toBe(false); expect(final.lifecycle.primaryFailure).toBe(String(initialization));
    expect(final.lifecycle.diagnostics.pageErrors).toEqual(['late initialization page error']);
    expect(final.lifecycle.cleanup.find((row: { resource: string }) => row.resource === 'resources-context')).toEqual({ resource: 'resources-context', acquired: true, attempted: true, status: 'closed' });
    expect(final.lifecycle.cleanup.find((row: { resource: string }) => row.resource === 'resources-trace').acquired).toBe(false);
    expect(final.finalizedAt).toBe(final.lifecycle.finalizedAt);
  });

  it('preserves the original business failure plus failed artifacts and both failed closes in the final report', async () => {
    const business = new Error('injected resource business failure'), screenshot = new Error('injected screenshot failure'), frame = new Error('injected frame read failure');
    const trace = new Error('injected trace stop failure'), closing = new Error('injected context close failure'), closes: string[] = [];
    const context = new EventEmitter(), subject = Object.assign(new EventEmitter(), {
      frameLocator: () => ({}), isClosed: () => false, screenshot: async () => { throw screenshot; },
      frames: () => [{ url: () => 'about:blank', locator: () => ({ innerText: async () => { throw frame; } }) }],
    });
    const owned = Object.assign(context, {
      pages: () => [], addCookies: async () => {},
      tracing: { start: async () => {}, stop: async () => { closes.push('trace'); throw trace; } },
      newPage: async () => { context.emit('page', subject); expect(subject.listenerCount('pageerror')).toBe(1); expect(subject.listenerCount('console')).toBe(1); return subject; },
      close: async () => {
        closes.push('context'); subject.emit('console', { type: () => 'error', text: () => 'late resource console error', location: () => ({ url: 'about:blank' }) }); throw closing;
      },
    });
    const browser = { browserType: () => ({ name: () => 'chromium' }), newContext: async () => owned };
    const page = { context: () => ({ browser: () => browser, cookies: async () => [] }) } as unknown as Page;
    const error = await runResourcesE2e({ page, registration, output, check: async () => { throw business; } }).catch(value => value);
    expect(error).toBeInstanceOf(AggregateError); expect(error.cause).toBe(business);
    expect(error.errors.slice(0, 5)).toEqual([business, screenshot, frame, trace, closing]); expect(closes).toEqual(['trace', 'context']);
    const final = await report(output);
    expect(final.passed).toBe(false); expect(final.failures).toEqual([business, screenshot, frame, trace, closing].map(String));
    expect(final.lifecycle.primaryFailure).toBe(String(business)); expect(final.lifecycle.diagnostics.unexpectedConsole).toEqual(['late resource console error (about:blank)']);
    expect(final.lifecycle.cleanup.filter((row: { acquired: boolean; status: string }) => row.acquired && row.status === 'failed')).toHaveLength(2);
    expect(final.finalizedAt).toBe(final.lifecycle.finalizedAt);
  });
});
