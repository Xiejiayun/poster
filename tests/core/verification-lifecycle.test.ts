import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { VerificationLifecycle, assertLifecycleEvidence, observeOwnedContext, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';
import type { LifecycleEvidence } from '../../scripts/verification-contract.ts';

const diagnostics = () => ({ pageErrors: [] as string[], unexpectedConsole: [] as string[] });

describe('verification runner lifecycle boundary', () => {
  it('collects evidence only after every resource closes and publishes the final snapshot', async () => {
    const events: string[] = [], lifecycle = new VerificationLifecycle(['fixture-browser', 'fixture-context'], diagnostics());
    let report!: LifecycleEvidence;
    await runWithLifecycle({ lifecycle, business: async () => {
      lifecycle.own('fixture-browser', async () => { events.push('browser'); });
      lifecycle.own('fixture-context', async () => { events.push('context'); }); events.push('business');
    }, collect: async () => { events.push('collect'); }, publish: async value => { report = value; events.push('publish'); } });
    expect(events).toEqual(['business', 'context', 'browser', 'collect', 'publish']);
    expect(() => assertLifecycleEvidence(report, ['fixture-browser', 'fixture-context'])).not.toThrow();
  });

  it.each(['pageerror', 'console'] as const)('rejects a %s delivered after the final business check while closing an observed context', async event => {
    const latePage = new EventEmitter(), existingPage = new EventEmitter(), context = new EventEmitter();
    const observed: EventEmitter[] = [], finalDiagnostics = diagnostics();
    const owned = Object.assign(context, { pages: () => [existingPage] });
    observeOwnedContext(owned, page => {
      observed.push(page);
      page.on('pageerror', (text: string) => finalDiagnostics.pageErrors.push(text));
      page.on('console', (text: string) => finalDiagnostics.unexpectedConsole.push(text));
    });
    context.emit('page', existingPage); context.emit('page', latePage); context.emit('page', latePage);
    const lifecycle = new VerificationLifecycle(['fixture-context'], finalDiagnostics); let report!: LifecycleEvidence;
    await expect(runWithLifecycle({ lifecycle, business: async () => {
      lifecycle.own('fixture-context', async () => { latePage.emit(event, 'late delivered error'); });
    }, publish: async value => { report = value; } })).rejects.toThrow('late delivered error');
    expect(observed).toEqual([existingPage, latePage]); expect(report.outcome).toBe('failed');
    expect(report.cleanup).toEqual([{ resource: 'fixture-context', acquired: true, attempted: true, status: 'closed' }]);
    expect(report.diagnostics[event === 'pageerror' ? 'pageErrors' : 'unexpectedConsole']).toEqual(['late delivered error']);
    expect(() => assertLifecycleEvidence({ ...report, outcome: 'complete' }, ['fixture-context'])).toThrow();
  });

  it('preserves the original business exception and independently attempts multiple failing closes', async () => {
    const lifecycle = new VerificationLifecycle(['fixture-browser', 'fixture-context', 'fixture-trace'], diagnostics());
    const primary = new Error('original business'), contextError = new Error('context close'), traceError = new Error('trace stop');
    const events: string[] = []; let report!: LifecycleEvidence;
    const error = await runWithLifecycle({ lifecycle, business: async () => {
      lifecycle.own('fixture-browser', async () => { events.push('browser'); });
      lifecycle.own('fixture-context', async () => { events.push('context'); throw contextError; });
      lifecycle.own('fixture-trace', async () => { events.push('trace'); throw traceError; });
      // A scoped finally may close first; its failure must not replace the business error.
      try { throw primary; } finally { await lifecycle.release('fixture-trace'); }
    }, publish: async value => { report = value; } }).catch(value => value);
    expect(error).toBeInstanceOf(AggregateError); expect(error.cause).toBe(primary);
    expect(error.errors).toEqual([primary, traceError, contextError]); expect(events).toEqual(['trace', 'context', 'browser']);
    expect(report.primaryFailure).toBe(String(primary)); expect(report.cleanup.filter(row => row.status === 'failed')).toHaveLength(2);
  });

  it('does not fabricate ownership when context creation fails after browser acquisition', async () => {
    const lifecycle = new VerificationLifecycle(['fixture-browser', 'fixture-context', 'fixture-trace'], diagnostics());
    const creation = new Error('context creation'); let closed = 0, report!: LifecycleEvidence;
    await expect(runWithLifecycle({ lifecycle, business: async () => {
      lifecycle.own('fixture-browser', async () => { closed++; }); throw creation;
    }, publish: async value => { report = value; } })).rejects.toBe(creation);
    expect(closed).toBe(1); expect(report.businessFinishedAt).toBeUndefined();
    expect(report.cleanup.slice(1)).toEqual(['fixture-context', 'fixture-trace'].map(resource => ({ resource, acquired: false, attempted: false, status: 'not-acquired' })));
  });

  it('retains failed screenshots and artifact reads after a business failure while still closing resources', async () => {
    const lifecycle = new VerificationLifecycle(['fixture-browser'], diagnostics());
    const primary = new Error('business'), screenshot = new Error('screenshot'), read = new Error('artifact read'); let closed = false, report!: LifecycleEvidence;
    const error = await runWithLifecycle({ lifecycle, business: async () => {
      lifecycle.own('fixture-browser', async () => { closed = true; }); throw primary;
    }, failureArtifacts: async () => { throw screenshot; }, collect: async () => { expect(closed).toBe(true); throw read; },
    publish: async value => { report = value; } }).catch(value => value);
    expect(error.errors).toEqual([primary, screenshot, read]); expect(report.primaryFailure).toBe(String(primary)); expect(report.outcome).toBe('failed');
  });

  it('rejects collection failure after business success instead of publishing an earlier passed flag', async () => {
    const lifecycle = new VerificationLifecycle(['fixture-browser'], diagnostics()); let report!: LifecycleEvidence;
    await expect(runWithLifecycle({ lifecycle, business: async () => { lifecycle.own('fixture-browser', async () => {}); },
      collect: async () => { throw new Error('missing output'); }, publish: async value => { report = value; } })).rejects.toThrow('missing output');
    expect(report.businessFinishedAt).toBeDefined(); expect(report.outcome).toBe('failed');
  });

  it('retains the original failure when evidence publication itself fails', async () => {
    const lifecycle = new VerificationLifecycle([], diagnostics()), primary = new Error('business'), writing = new Error('report write');
    const error = await runWithLifecycle({ lifecycle, business: async () => { throw primary; }, publish: async () => { throw writing; } }).catch(value => value);
    expect(error.errors).toEqual([primary, writing]); expect(error.cause).toBe(primary);
  });
});
