import assert from 'node:assert/strict';
import type { CleanupAttempt, LifecycleEvidence } from './verification-contract.ts';

export const DESKTOP_RESOURCES = ['desktop-browser', 'desktop-context', 'desktop-trace', 'desktop-historical-context', 'desktop-anonymous-request-context', 'desktop-typing-context', 'desktop-rival-context', 'desktop-clipboard-source-page', 'desktop-clipboard-target-page', 'desktop-gallery-page', 'desktop-keyboard-page'] as const;
export const MOBILE_RESOURCES = ['mobile-browser', 'mobile-context', 'mobile-trace', 'mobile-fresh-context', 'mobile-rival-context'] as const;
export const MERGE_RESOURCES = ['merge-owner-context', 'merge-owner-trace', 'merge-rival-context', 'merge-rival-trace'] as const;
export const MATRIX_ENGINE_RESOURCES = ['matrix-model', 'matrix-stack'] as const;
export const RESOURCE_RESOURCES = ['resources-context', 'resources-trace', 'resources-fault-release', 'resources-cold-setup-context', 'resources-cold-setup-trace', ...['safe-originals-reopened', 'conversion-reopened', 'replacement-reopened'].flatMap(name => [`resources-${name}-context`, `resources-${name}-trace`])] as const;
export const CAPACITY_RESOURCES = [...Array.from({ length: 18 }, (_, index) => `capacity-offline-${index + 1}`), 'capacity-eighteen-fresh-context', 'capacity-native-fresh-context', 'capacity-dense-fresh-context-508'] as const;
export const PREMIUM_RESOURCES = ['premium-comparison-context'] as const;
export const M4_DESIGN_RESOURCES = ['m4-text-runtime', 'm4-font-instances', 'm4-offline-context'] as const;
export const MERGE_BOUNDARY_RESOURCES = ['boundary-owner-context', 'boundary-owner-trace', 'boundary-rival-context', 'boundary-rival-trace'] as const;
export const HANDOFF_RESOURCES = [
  ...['handoff-dirty-draft', 'handoff-inflight-newer-edit', 'handoff-composition-blocked', 'handoff-save-failed', 'handoff-stale-conflict', 'handoff-connection-replaced', 'template-replace-page', 'template-insert-pages'].flatMap(id => [`agent-${id}-owner-context`, `agent-${id}-owner-trace`, `agent-${id}-owner-fault-restore`]),
  ...['handoff-dirty-draft', 'handoff-inflight-newer-edit', 'handoff-connection-replaced', 'template-replace-page', 'template-insert-pages'].flatMap(id => [`agent-${id}-fresh-after-context`, `agent-${id}-fresh-after-trace`]),
  'agent-handoff-stale-conflict-fresh-remote-after-context', 'agent-handoff-stale-conflict-fresh-remote-after-trace',
  'agent-handoff-stale-conflict-rival-context', 'agent-handoff-stale-conflict-rival-trace',
] as const;
export type LifecycleDiagnostics = LifecycleEvidence['diagnostics'];

/** Resource ownership is registered immediately after acquisition, before the next await. */
export class VerificationLifecycle {
  private readonly owned = new Map<string, { close: () => Promise<unknown>; task?: Promise<void> }>();
  private readonly attempts = new Map<string, CleanupAttempt>();
  private readonly failures: unknown[] = [];
  private primary?: { error: unknown };
  private businessFinishedAt?: string;
  private evidence?: LifecycleEvidence;
  private readonly diagnostics: LifecycleDiagnostics;
  constructor(requiredResources: readonly string[], diagnostics: LifecycleDiagnostics) {
    this.diagnostics = diagnostics;
    for (const resource of requiredResources) {
      assert(/^[a-z][a-z0-9-]*$/.test(resource) && !this.attempts.has(resource), 'Cleanup roles must be fixed, unique identifiers');
      this.attempts.set(resource, { resource, acquired: false, attempted: false, status: 'not-acquired' });
    }
  }
  own(resource: string, close: () => Promise<unknown>): void {
    assert(!this.evidence && !this.owned.has(resource) && /^[a-z][a-z0-9-]*$/.test(resource), 'Invalid or duplicate cleanup ownership');
    this.owned.set(resource, { close });
    this.attempts.set(resource, { resource, acquired: true, attempted: false, status: 'failed' });
  }
  businessFinished(): void { assert(!this.evidence); this.businessFinishedAt = new Date().toISOString(); }
  fail(error: unknown): void { assert(!this.evidence); this.primary ??= { error }; if (!this.failures.includes(error)) this.failures.push(error); }
  get errors(): readonly unknown[] { return this.failures; }
  async attempt(work: () => Promise<unknown>): Promise<void> { try { await work(); } catch (error) { this.fail(error); } }
  /** Does not throw: another owned resource must still get its cleanup attempt. */
  async release(resource: string): Promise<void> {
    const owned = this.owned.get(resource); if (!owned) return;
    owned.task ??= (async () => {
      const attempt = this.attempts.get(resource)!; attempt.attempted = true;
      try { await owned.close(); attempt.status = 'closed'; }
      catch (error) { attempt.status = 'failed'; attempt.failure = String(error); this.failures.push(error); }
    })();
    await owned.task;
  }
  async cleanup(): Promise<void> {
    for (const resource of [...this.owned.keys()].reverse()) await this.release(resource);
  }
  finalize(): LifecycleEvidence {
    assert(!this.evidence, 'Lifecycle already finalized');
    const cleanup = [...this.attempts.values()].map(row => ({ ...row }));
    const diagnostics = { pageErrors: [...this.diagnostics.pageErrors], unexpectedConsole: [...this.diagnostics.unexpectedConsole] };
    const complete = !!this.businessFinishedAt && !this.failures.length && !diagnostics.pageErrors.length && !diagnostics.unexpectedConsole.length
      && cleanup.every(row => row.acquired && row.attempted && row.status === 'closed');
    this.evidence = { ...(this.businessFinishedAt ? { businessFinishedAt: this.businessFinishedAt } : {}), finalizedAt: new Date().toISOString(),
      ...(this.failures.length ? { primaryFailure: String(this.primary?.error ?? this.failures[0]) } : {}), diagnostics, cleanup, outcome: complete ? 'complete' : 'failed' };
    for (const row of cleanup) Object.freeze(row);
    Object.freeze(cleanup); Object.freeze(diagnostics.pageErrors); Object.freeze(diagnostics.unexpectedConsole); Object.freeze(diagnostics); Object.freeze(this.evidence);
    return this.evidence;
  }
  throwIfFailed(): void {
    assert(this.evidence, 'Finalize lifecycle before inspecting its outcome');
    if (this.evidence.outcome === 'complete') return;
    const errors = [...(this.primary ? [this.primary.error] : []), ...this.failures.filter(error => !this.primary || error !== this.primary.error), ...this.evidence.diagnostics.pageErrors.map(text => new Error(`Page error: ${text}`)),
      ...this.evidence.diagnostics.unexpectedConsole.map(text => new Error(`Unexpected console: ${text}`))];
    if (!errors.length) errors.push(new Error('Business or required resource lifecycle did not complete'));
    if (errors.length === 1) throw errors[0];
    throw new AggregateError(errors, 'Verification business, diagnostics or resource cleanup failed', { cause: errors[0] });
  }
}

/** Install before creating/navigating pages, and include existing pages without double subscription. */
export function observeOwnedContext<Page extends object>(context: { pages(): Page[]; on(event: 'page', observe: (page: Page) => void): unknown }, observe: (page: Page) => void): void {
  const seen = new WeakSet<Page>();
  const once = (page: Page) => { if (!seen.has(page)) { seen.add(page); observe(page); } };
  context.on('page', once);
  for (const page of context.pages()) once(page);
}

/** This is the production runner boundary; failure capture and collection also use the same path. */
export async function runWithLifecycle(options: {
  lifecycle: VerificationLifecycle;
  business: () => Promise<void>;
  failureArtifacts?: () => Promise<void>;
  collect?: () => Promise<void>;
  publish: (evidence: LifecycleEvidence) => Promise<void>;
}): Promise<void> {
  const { lifecycle } = options;
  try { await options.business(); lifecycle.businessFinished(); }
  catch (error) { lifecycle.fail(error); if (options.failureArtifacts) await lifecycle.attempt(options.failureArtifacts); }
  await lifecycle.cleanup();
  if (options.collect) await lifecycle.attempt(options.collect);
  const evidence = lifecycle.finalize();
  try { await options.publish(evidence); }
  catch (error) {
    // Publishing cannot discard an earlier business/cleanup failure or turn the run into success.
    try { lifecycle.throwIfFailed(); } catch (primary) { throw new AggregateError([primary, error], 'Verification and evidence publication failed', { cause: primary }); }
    throw error;
  }
  lifecycle.throwIfFailed();
}

export function assertLifecycleEvidence(value: unknown, requiredResources: readonly string[], label = 'Verification'): asserts value is LifecycleEvidence {
  const evidence = value as LifecycleEvidence;
  assert(evidence && evidence.outcome === 'complete', `${label} lifecycle did not complete`);
  assert.equal(evidence.primaryFailure, undefined, `${label} retained a primary failure`);
  assert(Number.isFinite(Date.parse(evidence.businessFinishedAt ?? '')) && Date.parse(evidence.finalizedAt) >= Date.parse(evidence.businessFinishedAt!), `${label} lifecycle timestamps are invalid`);
  assert.deepEqual(evidence.diagnostics, { pageErrors: [], unexpectedConsole: [] }, `${label} final diagnostics failed`);
  assert(Array.isArray(evidence.cleanup) && new Set(evidence.cleanup.map(row => row.resource)).size === evidence.cleanup.length, `${label} duplicate/missing cleanup`);
  for (const resource of requiredResources) assert(evidence.cleanup.some(row => row.resource === resource), `${label} missing resource ${resource}`);
  for (const row of evidence.cleanup) {
    assert(/^[a-z][a-z0-9-]*$/.test(row.resource)); assert.equal(row.acquired, true); assert.equal(row.attempted, true);
    assert.equal(row.status, 'closed'); assert.equal(row.failure, undefined);
  }
}
