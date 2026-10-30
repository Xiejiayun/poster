import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBrowserMatrix } from '../e2e/run-matrix.ts';

const state = vi.hoisted(() => ({
  closes: [] as string[], children: {} as Record<string, string>, childFailure: undefined as Error | undefined,
  stackFailure: undefined as Error | undefined, modelFailure: undefined as Error | undefined,
  stackCreationFailure: undefined as Error | undefined,
}));
vi.mock('../../scripts/verify.ts', () => ({ fingerprintSources: async () => ({ sha256: 'a'.repeat(64), fileCount: 1 }), assertSourcesUnchanged: async () => {} }));
vi.mock('../../scripts/provenance.ts', () => ({ fingerprintHost: async () => ({ fixture: 'explicit-parent-resource-test' }), captureRuntimeIdentity: async () => ({ fixture: 'runtime' }), assertHostUnchanged: async () => {}, assertRuntimeUnchanged: async () => {} }));
vi.mock('../e2e/browser-profiles.ts', () => ({ ENGINES: ['chromium', 'firefox', 'webkit'], browserProfile: (engine: string, name: string) => ({ engine, name }) }));
vi.mock('../../scripts/m7-matrix-evidence.ts', async () => {
  const { createHash } = await import('node:crypto');
  return {
    hash: (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex'),
    MATRIX_SLOTS: ['chromium', 'firefox', 'webkit'].flatMap(engine => ['desktop', 'phone', 'tablet'].map(profile => ({ id: `${engine}-${profile}`, engine, profile }))),
    ORACLE_IDS: [], validateBrowserMatrix: async () => {},
  };
});
vi.mock('../../scripts/dev-local.ts', () => ({ startPosterStack: async () => {
  if (state.stackCreationFailure) throw state.stackCreationFailure;
  return { registration: { artifactHashes: { view: '1', card: '2', worker: '3', initialSnapshot: '4' } },
    dispose: async () => { state.closes.push('stack'); if (state.stackFailure) throw state.stackFailure; } };
} }));
vi.mock('../e2e/m6-agent-model-fixture.ts', () => ({ createM6AgentModelFixture: async () => ({
  origin: 'http://explicit-unit-fixture.invalid', model: 'explicit-unit-fixture', errors: [],
  close: async () => { state.closes.push('model'); if (state.modelFailure) throw state.modelFailure; },
}) }));
// These deliberately incomplete children exercise the real parent runner's ownership only.
// Original child semantics, artifacts and browser acceptance remain separate mandatory gates.
async function child(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const report = JSON.stringify({ fixture: 'parent-lifecycle-only', passed: !state.childFailure,
    status: state.childFailure ? 'failed' : 'complete', lifecycle: { outcome: state.childFailure ? 'failed' : 'complete' } });
  state.children[join(directory, 'report.json')] = report;
  await writeFile(join(directory, 'report.json'), report);
  if (state.childFailure) throw state.childFailure;
}
vi.mock('../e2e/e2e.ts', () => ({ runBrowserE2e: async (_registration: unknown, directory: string) => child(directory) }));
vi.mock('../e2e/m7-mobile-e2e.ts', () => ({ runM7MobileE2e: async (_registration: unknown, directory: string) => child(directory) }));

describe('matrix owner lifecycle with injected stack and child runners', () => {
  let output: string;
  beforeEach(async () => {
    state.closes = []; state.children = {}; state.childFailure = state.stackFailure = state.modelFailure = state.stackCreationFailure = undefined;
    vi.stubEnv('POSTER_REGISTRATION', ''); vi.stubEnv('POSTER_RESOURCE_INPUT', '');
    output = await mkdtemp(join(tmpdir(), 'poster-matrix-parent-lifecycle-'));
  });
  afterEach(async () => { vi.unstubAllEnvs(); await rm(output, { recursive: true, force: true }); });

  it('finalizes each parent after its resources close without rewriting any successful child report', async () => {
    await runBrowserMatrix(output);
    expect(state.closes).toEqual(['stack', 'model', 'stack', 'model', 'stack', 'model']);
    for (const [file, original] of Object.entries(state.children)) expect(await readFile(file, 'utf8')).toBe(original);
    const matrix = JSON.parse(await readFile(join(output, 'browser-matrix.json'), 'utf8'));
    expect(matrix.status).toBe('complete'); expect(matrix.slots).toHaveLength(9);
    expect(matrix.engineLifecycles.map((row: any) => row.lifecycle.outcome)).toEqual(['complete', 'complete', 'complete']);
  });

  it('keeps completed child bytes and identities while rejecting every slot of an engine whose cleanup failed', async () => {
    state.stackFailure = new Error('stack cleanup'); state.modelFailure = new Error('model cleanup');
    const error = await runBrowserMatrix(output).catch(value => value);
    expect(error.errors).toEqual([state.stackFailure, state.modelFailure]); expect(state.closes).toEqual(['stack', 'model']);
    for (const [file, original] of Object.entries(state.children)) expect(await readFile(file, 'utf8')).toBe(original);
    const matrix = JSON.parse(await readFile(join(output, 'browser-matrix.json'), 'utf8'));
    expect(matrix.status).toBe('failed'); expect(matrix.slots.map((slot: any) => slot.status)).toEqual(['failed', 'failed', 'failed']);
    expect(matrix.engineLifecycles[0].lifecycle.cleanup.every((row: any) => row.attempted && row.status === 'failed')).toBe(true);
  });

  it('retains the child business exception before stack and model failures', async () => {
    state.childFailure = new Error('child business'); state.stackFailure = new Error('stack cleanup'); state.modelFailure = new Error('model cleanup');
    const error = await runBrowserMatrix(output).catch(value => value);
    expect(error.errors).toEqual([state.childFailure, state.stackFailure, state.modelFailure]); expect(error.cause).toBe(state.childFailure);
    const matrix = JSON.parse(await readFile(join(output, 'browser-matrix.json'), 'utf8'));
    expect(matrix.engineLifecycles[0].lifecycle.primaryFailure).toBe(String(state.childFailure));
    for (const [file, original] of Object.entries(state.children)) expect(await readFile(file, 'utf8')).toBe(original);
  });

  it('closes the model on stack creation failure without inventing a stack or child report', async () => {
    state.stackCreationFailure = new Error('stack creation');
    await expect(runBrowserMatrix(output)).rejects.toBe(state.stackCreationFailure); expect(state.closes).toEqual(['model']);
    const matrix = JSON.parse(await readFile(join(output, 'browser-matrix.json'), 'utf8'));
    expect(matrix.slots).toEqual([]);
    expect(matrix.engineLifecycles[0].lifecycle.cleanup.find((row: any) => row.resource === 'matrix-stack')).toEqual({ resource: 'matrix-stack', acquired: false, attempted: false, status: 'not-acquired' });
  });
});
