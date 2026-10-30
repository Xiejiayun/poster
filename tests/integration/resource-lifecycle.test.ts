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

  it('creates the cold fixture outside the measured context and enters its document directly without list font requests', async () => {
    const reached = new Error('injected stop after direct document entry'), closed: string[] = [], navigations: string[] = [];
    const entryUrl = `${registration.urls.portal}/portal/#/d/cold-document`;
    const measured = new EventEmitter(), setup = new EventEmitter(); let measuredUrl = 'about:blank', acquired = 0;
    const subject = Object.assign(new EventEmitter(), {
      frameLocator: () => ({ locator: () => ({ waitFor: async () => { throw reached; } }) }), isClosed: () => true,
      url: () => measuredUrl,
      goto: async (url: string) => { navigations.push(url); measuredUrl = url; measured.emit('request', { url: () => url }); },
    });
    const creator = Object.assign(new EventEmitter(), {
      goto: async (url: string) => {
        expect(url).toBe(`${registration.urls.portal}/portal/`);
        setup.emit('request', { url: () => `${registration.urls.portal}/view-bundles/old/font-regular.mjs` });
      },
      getByRole: () => ({ click: async () => {} }), getByLabel: () => ({ fill: async () => {}, selectOption: async () => {} }),
      waitForURL: async () => {}, url: () => entryUrl,
    });
    const measuredContext = Object.assign(measured, {
      pages: () => [], addCookies: async () => {},
      tracing: { start: async () => {}, stop: async () => { closed.push('measured-trace'); } },
      newPage: async () => { measured.emit('page', subject); return subject; }, close: async () => { closed.push('measured-context'); },
    });
    const setupContext = Object.assign(setup, {
      pages: () => [], addCookies: async () => {},
      tracing: { start: async () => {}, stop: async () => { closed.push('setup-trace'); } },
      newPage: async () => { setup.emit('page', creator); return creator; }, close: async () => { closed.push('setup-context'); },
    });
    const contexts = [measuredContext, setupContext];
    const browser = { browserType: () => ({ name: () => 'firefox' }), newContext: async () => contexts[acquired++]! };
    const page = { context: () => ({ browser: () => browser, cookies: async () => [] }) } as unknown as Page;
    const error = await runResourcesE2e({ page, registration, output, check: async (_name, work) => work() }).catch(value => value);
    expect(error).toBe(reached); expect(acquired).toBe(2); expect(navigations).toEqual([entryUrl]);
    expect(closed).toEqual(['setup-trace', 'setup-context', 'measured-trace', 'measured-context']);
    const final = await report(output);
    expect(final.evidence).toContainEqual({ name: 'cold-start-isolation', documentId: 'cold-document',
      beforeEntry: { url: 'about:blank', requests: 0 }, entryUrl, setupFontRequests: 1 });
    expect(final.fontResponses).toEqual([]); expect(final.lifecycle.primaryFailure).toBe(String(reached));
    for (const resource of ['resources-cold-setup-context', 'resources-cold-setup-trace']) {
      expect(final.lifecycle.cleanup.find((row: { resource: string }) => row.resource === resource))
        .toEqual({ resource, acquired: true, attempted: true, status: 'closed' });
    }
  });

  it('preserves failed cold setup initialization when its close also fails and still closes the measured context', async () => {
    const initialization = new Error('injected setup cookie failure'), closing = new Error('injected setup close failure');
    const closed: string[] = [], measured = new EventEmitter(), setup = new EventEmitter(); let acquired = 0, entered = false;
    const subject = Object.assign(new EventEmitter(), { frameLocator: () => ({}), isClosed: () => true,
      goto: async () => { entered = true; }, url: () => 'about:blank' });
    const measuredContext = Object.assign(measured, {
      pages: () => [], addCookies: async () => {},
      tracing: { start: async () => {}, stop: async () => { closed.push('measured-trace'); } },
      newPage: async () => { measured.emit('page', subject); return subject; }, close: async () => { closed.push('measured-context'); },
    });
    const setupContext = Object.assign(setup, {
      pages: () => [], addCookies: async () => { throw initialization; },
      close: async () => { closed.push('setup-context'); throw closing; },
    });
    const contexts = [measuredContext, setupContext];
    const browser = { browserType: () => ({ name: () => 'firefox' }), newContext: async () => contexts[acquired++]! };
    const page = { context: () => ({ browser: () => browser, cookies: async () => [] }) } as unknown as Page;
    const error = await runResourcesE2e({ page, registration, output, check: async (_name, work) => work() }).catch(value => value);
    expect(error).toBeInstanceOf(AggregateError); expect(error.cause).toBe(initialization); expect(error.errors).toEqual([initialization, closing]);
    expect(acquired).toBe(2); expect(entered).toBe(false); expect(closed).toEqual(['setup-context', 'measured-trace', 'measured-context']);
    const final = await report(output);
    expect(final.lifecycle.primaryFailure).toBe(String(initialization)); expect(final.failures).toEqual([initialization, closing].map(String));
    expect(final.lifecycle.cleanup.find((row: { resource: string }) => row.resource === 'resources-cold-setup-trace').acquired).toBe(false);
    expect(final.lifecycle.cleanup.find((row: { resource: string }) => row.resource === 'resources-cold-setup-context'))
      .toEqual({ resource: 'resources-cold-setup-context', acquired: true, attempted: true, status: 'failed', failure: String(closing) });
    expect(final.evidence).toContainEqual({ name: 'failure', stage: 'Resource cold start: blank canvas and catalog fetch no font modules', error: String(initialization) });
  });
});
