import nativeCases from '../e2e/required-native-cases.json' with { type: 'json' };
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { m6BoundaryStages, m6MergeStages, m6Summary, readM6BoundFile, type M6EvidenceManifest } from '../../scripts/m6-summary.js';
import type { BrowserProvenance } from '../../scripts/provenance.js';
import { makeM6HandoffEvidenceFixture } from './m6-handoff-evidence-fixture.js';

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    if (relative(resolve(tmpdir()), directory) !== basename(directory) || !basename(directory).startsWith('poster-m6-report-')) throw new Error('Unsafe evidence fixture cleanup');
    await rm(directory, { recursive: true, force: true });
  }
});

type Stage = { name: string; [key: string]: unknown };
async function summaryFixture() {
  const root = await mkdtemp(join(tmpdir(), 'poster-m6-report-')); directories.push(root);
  const manifest: M6EvidenceManifest = {};
  const provenance: BrowserProvenance = {
    host: { repository: 'https://example.test/fixture/host.git', head: 'a'.repeat(40), source: { sha256: 'b'.repeat(64), fileCount: 1 },
      changes: { sha256: 'c'.repeat(64), fileCount: 0 }, generatedAssets: { sha256: 'd'.repeat(64), fileCount: 3 }, managedPatchSha256: 'e'.repeat(64) },
    runtime: { nodeVersion: 'fixture-node', pnpmVersion: 'fixture-pnpm', playwrightVersion: 'fixture-playwright', platform: 'fixture', arch: 'fixture' },
    browser: { name: 'chromium', version: 'fixture-browser' },
  };
  const merge = { status: 'passed', checks: m6MergeStages.map(name => ({ name })) as Stage[] };
  Object.assign(merge.checks.at(-1)!, { explicitReconciliation: true, preservedUnknown: true, noDuplicateVersion: true, responseLoss: { lost: 1, actualSuccess: true } });
  const boundaries = { status: 'passed', checks: m6BoundaryStages.map(name => ({ name })) as Stage[] };
  const checks = [{ name: 'unrelated earlier stage' }, ...merge.checks.map(({ name }) => ({ name })), ...boundaries.checks.map(({ name }) => ({ name })),
    { name: 'M6 native IndexedDB and Web Locks preserve recovery across explicit fault cases' }];
  const parentDirectories = new Map<string, Promise<unknown>>();
  async function put(path: string, value: Uint8Array | string) {
    const bytes = Buffer.from(value), file = join(root, 'e2e', path);
    const parent = dirname(file);
    if (!parentDirectories.has(parent)) parentDirectories.set(parent, mkdir(parent, { recursive: true }));
    await parentDirectories.get(parent); await writeFile(file, bytes);
    manifest[path] = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlWQAAAAASUVORK5CYII=', 'base64');
  await put('m6-merge/two-field-review.png', pixel);
  await put('m6-merge/unknown-explicit-reconciliation.png', pixel);
  await put('m6-host-checks/harness.js', '// Explicit report-validation fixture.\n');
  const host = { status: 'passed', passed: true, fullHostE2e: false, provenance: structuredClone(provenance),
    caseNames: [...nativeCases], checks: nativeCases.map(name => ({ name, passed: true, errors: [] })), errors: [],
    bundle: { ...manifest['m6-host-checks/harness.js']! } };
  const handoff = await makeM6HandoffEvidenceFixture(put, provenance);
  checks.push(...handoff.stages.map(name => ({ name })));
  async function render() {
    await put('m6-merge/evidence.json', JSON.stringify(merge));
    await put('m6-merge-boundaries/evidence.json', JSON.stringify(boundaries));
    await put('m6-host-checks/evidence.json', JSON.stringify(host));
    await handoff.write();
    return m6Summary(root, checks, manifest, provenance, String, String, handoff.registration);
  }
  return { merge, boundaries, checks, host, render };
}

// This suite validates the complete on-disk eight-case handoff evidence as well.
describe('M6 report evidence binding', { timeout: 15_000 }, () => {
  it('rejects a same-length post-run substitution in an otherwise valid artifact', async () => {
    const root = await mkdtemp(join(tmpdir(), 'poster-m6-report-')); directories.push(root);
    const path = 'm6-merge/evidence.json', bytes = Buffer.from('{"passed":true}');
    await mkdir(join(root, 'e2e/m6-merge'), { recursive: true }); await writeFile(join(root, 'e2e', path), bytes);
    const manifest = { [path]: { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } };
    expect(await readM6BoundFile(root, path, manifest)).toEqual(bytes);
    await writeFile(join(root, 'e2e', path), Buffer.from('{"passed":null}'));
    await expect(readM6BoundFile(root, path, manifest)).rejects.toThrow('Changed M6 evidence content');
  });
  it('requires an identity from this run before reading evidence', async () => {
    await expect(readM6BoundFile('.', 'm6-host-checks/evidence.json', {})).rejects.toThrow('Missing M6 evidence identity');
  });
  it.each(['../evidence.json', 'm6-merge/../report.json', 'm6-host-checks/../../.env', 'm6-merge//evidence.json'])('rejects an escaped evidence path: %s', async path => {
    await expect(readM6BoundFile('.', path, {})).rejects.toThrow('Invalid M6 evidence path');
  });
  it('accepts both complete ordered UI inventories and unrelated top-level stages', async () => {
    const fixture = await summaryFixture();
    expect(await fixture.render()).toContain('通过 12 项双窗口检查');
  });
  it.each(['merge', 'boundaries'] as const)('rejects an omitted required %s stage despite passed status and correctly bound bytes', async suite => {
    const fixture = await summaryFixture(); fixture[suite].checks.splice(1, 1);
    await expect(fixture.render()).rejects.toThrow(/M6 (merge|boundary) stages incomplete/);
  });
  it.each(['merge', 'boundaries'] as const)('rejects a duplicated %s row that conceals a missing stage at the expected count', async suite => {
    const fixture = await summaryFixture(); fixture[suite].checks[1] = { ...fixture[suite].checks[0]! };
    await expect(fixture.render()).rejects.toThrow(/M6 (merge|boundary) stages incomplete/);
  });
  it.each(['merge', 'boundaries'] as const)('rejects out-of-order %s stages even when all required names occur once', async suite => {
    const fixture = await summaryFixture(), rows = fixture[suite].checks;
    [rows[0], rows[1]] = [rows[1]!, rows[0]!];
    await expect(fixture.render()).rejects.toThrow(/M6 (merge|boundary) stages incomplete/);
  });
  it('rejects duplicate-only suites that claim the required count from two distinct stages', async () => {
    const fixture = await summaryFixture(), unknown = fixture.merge.checks.at(-1)!;
    fixture.merge.checks = Array.from({ length: m6MergeStages.length }, () => ({ ...unknown }));
    fixture.boundaries.checks = Array.from({ length: m6BoundaryStages.length }, () => ({ ...fixture.boundaries.checks[0]! }));
    fixture.checks.splice(0, fixture.checks.length, { name: unknown.name }, { name: fixture.boundaries.checks[0]!.name });
    await expect(fixture.render()).rejects.toThrow('M6 merge stages incomplete');
  });
  it.each(['missing', 'duplicate', 'reordered'] as const)('rejects a %s top-level completed stage even with complete suite evidence', async mutation => {
    const fixture = await summaryFixture(), rows = fixture.checks;
    if (mutation === 'missing') rows.splice(2, 1);
    else if (mutation === 'duplicate') rows.splice(2, 0, { ...rows[2]! });
    else [rows[1], rows[2]] = [rows[2]!, rows[1]!];
    await expect(fixture.render()).rejects.toThrow('M6 UI evidence must match every completed E2E stage once and in order');
  });
  it('still requires explicit reconciliation evidence after the stage inventory passes', async () => {
    const fixture = await summaryFixture(); fixture.merge.checks.at(-1)!.noDuplicateVersion = false;
    await expect(fixture.render()).rejects.toThrow();
  });
  it('still binds the native fault cases to the same Host, runtime and browser', async () => {
    const fixture = await summaryFixture(); fixture.host.provenance.host.source.sha256 = 'f'.repeat(64);
    await expect(fixture.render()).rejects.toThrow('M6 fault tests must identify the same Host, runtime and browser');
  });
  it('still checks the native harness bundle against the bound artifact identity', async () => {
    const fixture = await summaryFixture(); fixture.host.bundle.sha256 = 'f'.repeat(64);
    await expect(fixture.render()).rejects.toThrow();
  });
});
