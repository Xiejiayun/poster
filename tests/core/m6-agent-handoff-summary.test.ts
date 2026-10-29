// Promotion target: tests/core/m6-agent-handoff-summary.test.ts.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readM6BoundFile, type M6EvidenceManifest } from '../../scripts/m6-summary.js';
import { verifyM6AgentHandoff } from '../../scripts/m6-agent-handoff-summary.js';
import type { BrowserProvenance } from '../../scripts/provenance.js';
import { fixtureCasHash, makeM6HandoffEvidenceFixture } from './m6-handoff-evidence-fixture.js';
import { decodeDraft, encodeDraft } from '../../packages/view-poster/src/draft-codec.js';

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    if (relative(resolve(tmpdir()), directory) !== basename(directory) || !basename(directory).startsWith('poster-m6-handoff-report-')) throw new Error('Unsafe evidence fixture cleanup');
    await rm(directory, { recursive: true, force: true });
  }
});
const provenance: BrowserProvenance = {
  host: { repository: 'https://example.test/explicit-report-fixture.git', head: 'a'.repeat(40), source: { sha256: 'b'.repeat(64), fileCount: 1 },
    changes: { sha256: 'c'.repeat(64), fileCount: 0 }, generatedAssets: { sha256: 'd'.repeat(64), fileCount: 3 }, managedPatchSha256: 'e'.repeat(64) },
  runtime: { nodeVersion: 'fixture-node', pnpmVersion: 'fixture-pnpm', playwrightVersion: 'fixture-playwright', platform: 'fixture', arch: 'fixture' },
  browser: { name: 'chromium', version: 'fixture-browser' },
};
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'poster-m6-handoff-report-')); directories.push(root);
  const manifest: M6EvidenceManifest = {};
  const parentDirectories = new Map<string, Promise<unknown>>();
  async function put(path: string, value: Uint8Array | string) {
    const bytes = Buffer.from(value), target = join(root, 'e2e', path), parent = dirname(target);
    if (!parentDirectories.has(parent)) parentDirectories.set(parent, mkdir(parent, { recursive: true }));
    await parentDirectories.get(parent); await writeFile(target, bytes);
    manifest[path] = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  const data = await makeM6HandoffEvidenceFixture(put, provenance), checks = data.stages.map(name => ({ name }));
  const verify = () => verifyM6AgentHandoff(path => readM6BoundFile(root, path, manifest), checks, provenance, data.registration);
  return { ...data, root, manifest, checks, verify, async render() { await data.write(); return verify(); } };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Mutation = [string, (fixture: Fixture) => void];

// Every case reads real CBOR, native ZIP and photo files across eight scenarios.
// The measured full evidence checks can exceed 5s on Windows; this is not a latency test.
describe('M6 handoff summary semantic evidence gate', { timeout: 15_000 }, () => {
  it('accepts all eight ordered stages with formal CBOR, native drafts, actual-byte photo fixtures and distinct formal/local counters', async () => {
    const f = await fixture(); const evidence = await f.render();
    expect(evidence.cases).toHaveLength(8);
    expect(f.operators[1].formalVersionIdx).toBe(2); expect(f.operators[1].reads[0].version).toBe(0);
    expect(evidence.cases[6].resources[0].blobHash).not.toBe(evidence.cases[6].resources[0].file.sha256);
  });
  it.each<Mutation>([
    ['missing stage', f => { f.evidence.cases.splice(1, 1); }],
    ['same-count duplicate stage', f => { f.evidence.cases[1] = structuredClone(f.evidence.cases[0]); }],
    ['reordered stages', f => { [f.evidence.cases[0], f.evidence.cases[1]] = [f.evidence.cases[1], f.evidence.cases[0]]; }],
    ['unknown ninth stage', f => { f.evidence.cases.push({ ...f.evidence.cases[0], caseId: 'ninth-unpromised-case' }); }],
    ['missing top-level stage', f => { f.checks.splice(1, 1); }],
    ['duplicate top-level stage', f => { f.checks.splice(1, 0, { ...f.checks[1] }); }],
    ['unknown top-level handoff', f => { f.checks.push({ name: 'M6 Agent handoff: ninth-unpromised-case' }); }],
    ['another Host', f => { f.evidence.provenance.host.source.sha256 = 'f'.repeat(64); }],
    ['another built Worker', f => { f.evidence.artifactHashes.worker = 'f'.repeat(64); }],
    ['local fake key reported as external model configuration', f => { f.registration.modelConfigured = true; }],
    ['external model success claim', f => { f.evidence.fixture.externalModelValidated = true; }],
    ['unattributed browser error', f => { f.evidence.diagnostics.push({ caseId: f.evidence.cases[0].caseId, attribution: 'unexpected', text: 'error' }); }],
    ['arbitrary browser error relabeled as an expected diagnostic', f => { f.evidence.diagnostics.push({ caseId: f.evidence.cases[4].caseId, attribution: 'real stale-base CAS rejection', text: 'Arbitrary error' }); }],
    ['different model', f => { f.operators[0].model = 'external-model'; }],
    ['raw document borrowed from another case', f => { f.evidence.cases[0].baseline.raw.document = f.evidence.cases[1].baseline.raw.document; }],
    ['formal version borrowed from another round', f => { f.operators[0].formalVersionIdx = 2; }],
    ['formal version substituted for round-local counter', f => { f.operators[1].calls[0].result.version = 2; }],
    ['old A read despite fresh B save', f => { f.operators[1].calls[0].result.data.document.pages.target.name = 'Earlier in-flight A'; }],
    ['wrong full-scene page order', f => { f.operators[0].calls[0].result.data.document.pageOrder.reverse(); }],
    ['blocked handoff issued an Agent request', f => { f.evidence.cases[2].traffic.agentRuns.push({ sequence: 10, method: 'POST', endpoint: 'agent-runs', status: 202 }); }],
    ['blocked handoff started a model call', f => { f.evidence.cases[3].detail.modelCallsAfter = 1; }],
    ['unsettled failed preparation', f => { delete f.evidence.cases[3].detail.settled; }],
    ['save failure without the armed transaction abort', f => { f.evidence.cases[3].detail.fault.kind = 'synthetic-success'; }],
    ['save failure that never consumed its fault', f => { f.evidence.cases[3].detail.fault.armed = true; }],
    ['save failure with an additional abort', f => { f.evidence.cases[3].detail.fault.count = 2; }],
    ['unfinished composition reached the version endpoint', f => { f.evidence.cases[2].traffic.versionPosts.push({ sequence: 1, method: 'POST', endpoint: 'versions', status: 503 }); }],
    ['failed local storage reached the version endpoint', f => { f.evidence.cases[3].traffic.versionPosts.push({ sequence: 1, method: 'POST', endpoint: 'versions', status: 503 }); }],
    ['positive model counter disconnected from transcript', f => { f.evidence.cases[0].detail.modelCallsAfter++; }],
    ['lost composition text', f => { f.evidence.cases[2].detail.input.valueAfterRejection = 'lost'; }],
    ['missing actual replacement connection', f => { f.evidence.cases[5].detail.connection.newFrameLoaded = false; }],
    ['connection retired before both real document responses were held', f => { f.evidence.cases[5].detail.connection.heldDocumentResponses = 1; }],
    ['missing pending parent refresh observation', f => { delete f.evidence.cases[5].detail.connection.pendingRefresh; }],
    ['connection replacement without the real pre-save request', f => { f.evidence.cases[5].traffic.versionPosts = []; }],
    ['truncated Operator transcript', f => { f.operators[2].calls.splice(3, 1); }],
    ['duplicate tool call identity', f => { f.operators[2].calls[3].toolCallId = f.operators[2].calls[0].toolCallId; }],
    ['reads disconnected from raw tool results', f => { f.operators[2].reads = [structuredClone(f.operators[2].reads[0])]; }],
    ['checks disconnected from raw tool results', f => { f.operators[2].checks = []; }],
    ['template op failure labeled completed', f => { f.operators[2].calls[3].result.success = false; }],
    ['template targets another stable page', f => { f.operators[2].calls[3].input.targetPageId = 'page-1'; }],
    ['unsupported template version', f => { f.operators[2].calls[3].input.templateVersion = 'unsupported'; }],
    ['replacement selects the wrong template page', f => { f.operators[2].calls[3].input.application.pageIndex = 0; }],
    ['replacement silently changes target size policy', f => { f.operators[2].calls[3].input.application.sizePolicy = 'template'; }],
    ['inserted set uses replacement-only parameters', f => { f.operators[3].calls[3].input.application.pageIndex = 2; }],
    ['another known template substituted for the fixed set', f => { f.operators[2].calls[3].input.templateId = 'autumn-market'; }],
    ['incomplete deterministic check', f => { f.operators[2].calls[5].result.data.complete = false; }],
    ['stale before-edit check basis', f => { f.operators[2].calls[5].result.data.checkBasisDigest = f.operators[2].calls[2].result.data.checkBasisDigest; }],
    ['changed runtime identity', f => { f.operators[2].calls[5].result.data.engineVersion += '-other'; }],
    ['empty layout inputs for actual template text', f => { f.operators[2].calls[5].result.data.layoutInputs = []; }],
    ['missing actual post-commit CBOR', f => { f.evidence.cases[6].snapshots = f.evidence.cases[6].snapshots.filter((item: any) => item.versionIdx !== 2); }],
    ['submission unrelated to the actual reply', f => { f.evidence.cases[6].final.versions.find((item: any) => item.versionIdx === 2).submissionId = 'other-submission'; }],
    ['template commit has another base', f => { f.evidence.cases[6].final.versions.find((item: any) => item.versionIdx === 2).parentVersionIdx = 0; }],
    ['missing actual CAS photo files', f => { f.evidence.cases[6].resources = []; }],
    ['unknown photo provenance', f => { f.evidence.cases[6].resources[0].catalogPhotoId = 'unlicensed-url'; }],
  ])('rejects %s even after JSON evidence hashes are rebound', async (_label, mutate) => {
    const f = await fixture(); mutate(f); await expect(f.render()).rejects.toThrow();
  });
  it('rejects a referenced raw artifact omitted from the run manifest', async () => {
    const f = await fixture(); await f.write(); delete f.manifest[f.evidence.cases[0].operator.path];
    await expect(f.verify()).rejects.toThrow('Missing M6 evidence identity');
  });
  it('rejects escaped and cross-suite raw file references', async () => {
    const f = await fixture(); f.evidence.cases[0].operator.path = 'm6-agent-handoff/../other.json';
    await expect(f.render()).rejects.toThrow();
  });
  it('rejects actual photo-byte substitution even when the file and manifest identities are rebound', async () => {
    const f = await fixture(), resource = f.evidence.cases[6].resources[0], ref = resource.file;
    const bytes = await readFile(join(f.root, 'e2e', ref.path)); bytes[bytes.length - 4] ^= 1;
    await f.rebind(ref, bytes); resource.blobHash = fixtureCasHash(bytes, resource.mediaType);
    await expect(f.render()).rejects.toThrow('photo is not the pinned source');
  });
  it('rejects a payload SHA-256 substituted for the actual CAS root', async () => {
    const f = await fixture(), resource = f.evidence.cases[6].resources[0];
    resource.blobHash = resource.file.sha256;
    await expect(f.render()).rejects.toThrow('CAS blob differs from canonical resource node');
  });
  it('rejects a changed content type with unchanged payload bytes and CAS root', async () => {
    const f = await fixture(); f.evidence.cases[6].resources[0].mediaType = 'image/png';
    await expect(f.render()).rejects.toThrow('CAS blob differs from canonical resource node');
  });
  it('rejects a root with child references substituted for the pinned single-node representation', async () => {
    const f = await fixture(), resource = f.evidence.cases[6].resources[0];
    resource.blobHash = fixtureCasHash(await readFile(join(f.root, 'e2e', resource.file.path)), resource.mediaType, ['a'.repeat(64)]);
    await expect(f.render()).rejects.toThrow('CAS blob differs from canonical resource node');
  });
  it('rejects changed payload bytes even when file evidence is rebound and the photo source claim is removed', async () => {
    const f = await fixture(), resource = f.evidence.cases[6].resources[0], ref = resource.file;
    const bytes = await readFile(join(f.root, 'e2e', ref.path)); bytes[bytes.length - 4] ^= 1;
    await f.rebind(ref, bytes); delete resource.catalogPhotoId;
    await expect(f.render()).rejects.toThrow('CAS blob differs from canonical resource node');
  });
  it('rejects dropped draft bytes after an actual preparation failure', async () => {
    const f = await fixture(), pair = f.evidence.cases[3].drafts;
    const other = f.evidence.cases[2].drafts[0]; await f.rebind(pair[1].file, await readFile(join(f.root, 'e2e', other.file.path)));
    await expect(f.render()).rejects.toThrow('blocked handoff lost original draft bytes');
  });
  it('rejects an aborted durable record rewrite even when its live scene and resource identity are unchanged', async () => {
    const f = await fixture(), ref = f.evidence.cases[3].drafts[1].file;
    const decoded = decodeDraft(await readFile(join(f.root, 'e2e', ref.path)));
    decoded.state.savedScene.pages.target.name = 'Rewritten durable saved state';
    await f.rebind(ref, encodeDraft(decoded.state, decoded.bytes));
    await expect(f.render()).rejects.toThrow('aborted transaction changed durable draft bytes');
  });
  it('rejects replacement connection readback of content different from the actual successful pre-save', async () => {
    const f = await fixture(), snapshots = f.evidence.cases[5].snapshots;
    const before = snapshots.find((item: any) => item.versionIdx === 0), after = snapshots.find((item: any) => item.versionIdx === 1);
    await f.rebind(after.file, await readFile(join(f.root, 'e2e', before.file.path)));
    await expect(f.render()).rejects.toThrow('replacement connection formal content differs from preserved draft');
  });
  it.each([
    ['snapshot was never held', { fault: { holdSnapshot: true, snapshotHolds: 0 }, notice: '正在刷新文档版本…', busy: 'true', iframeCount: 0 }],
    ['snapshot released before the observation', { fault: { holdSnapshot: false, snapshotHolds: 1 }, notice: '正在刷新文档版本…', busy: 'true', iframeCount: 0 }],
    ['replacement reported ready during refresh', { fault: { holdSnapshot: true, snapshotHolds: 1 }, notice: '正在刷新文档版本…', busy: 'false', iframeCount: 0 }],
    ['stale iframe attached during refresh', { fault: { holdSnapshot: true, snapshotHolds: 1 }, notice: '正在刷新文档版本…', busy: 'true', iframeCount: 1 }],
    ['generic bundle loading substituted for refresh barrier', { fault: { holdSnapshot: true, snapshotHolds: 1 }, notice: '装载文档视图…', busy: 'true', iframeCount: 0 }],
  ])('rejects an invalid pending refresh observation: %s', async (_label, value) => {
    const f = await fixture(), ref = f.evidence.cases[5].detail.connection.pendingRefresh;
    f.objects.get(ref.path)!.value = value;
    await expect(f.render()).rejects.toThrow();
  });
});
