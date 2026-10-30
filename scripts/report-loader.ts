import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { unzipSync } from 'fflate';
import { registrationArtifacts } from './register.ts';
import { workerArtifactDigest } from './build-text-runtime.ts';
import { assertSourcesUnchanged, type VerificationRecord } from './verify.ts';
import { assertBrowserProvenance, assertHostUnchanged, assertRuntimeUnchanged } from './provenance.ts';
import { assertFixedOracleUnits, validateBrowserMatrix, type BrowserMatrix, type MatrixSlot } from './m7-matrix-evidence.ts';
import { evidenceHash, evidenceReader, readBoundEvidence, readEvidenceFile } from './evidence-files.ts';
import { assertCleanGit, assertGitUnchanged } from './verification-git.ts';
import { validatePerformanceEvidence, type PerformancePublicResult, type PerformanceReport } from './performance-evidence.ts';
import { REPORT_INPUT_PATHS, GENERATED_REPORT_INPUT_PATHS } from './report-catalogue.ts';
import type { BuildIdentity, EvidenceFile, EvidenceManifest, FileIdentity, ReadArtifact, RunIdentity } from './verification-contract.ts';

type InternalRow = Record<string, any>;
export interface LoadedSlot { descriptor: MatrixSlot; report: InternalRow; read: ReadArtifact }
export interface LoadedReportEvidence {
  root: string; directory: string; record: VerificationRecord; recordIdentity: FileIdentity;
  unit: InternalRow; matrix: BrowserMatrix; slots: LoadedSlot[]; build: BuildIdentity;
  performance: PerformancePublicResult; performanceRead: ReadArtifact;
  performanceArtifacts: EvidenceManifest;
  inputs: Map<string, Buffer>;
  /** Rechecks immutable inputs after rendering and before publishing the bytes. */
  assertUnchanged(): Promise<void>;
}

const identity = (bytes: Uint8Array): FileIdentity => ({ bytes: bytes.length, sha256: evidenceHash(bytes) });

export async function readReportInputs(root: string, descriptors: Record<string, EvidenceFile>): Promise<Map<string, Buffer>> {
  const names = [...REPORT_INPUT_PATHS, ...GENERATED_REPORT_INPUT_PATHS];
  assert.deepEqual(Object.keys(descriptors).sort(), [...names].sort(), 'Report input inventory changed');
  const inputs = new Map<string, Buffer>();
  for (const name of names) {
    const descriptor: EvidenceFile = descriptors[name]; assert.equal(descriptor.path, name);
    inputs.set(name, await readEvidenceFile(root, descriptor));
  }
  return inputs;
}

/** No top-level I/O. Both candidate summary and final delivery use the same gates. */
export async function loadReportEvidence(root: string, directory: string, final = false): Promise<LoadedReportEvidence> {
  root = resolve(root); directory = resolve(directory);
  const recordBytes = await readFile(join(directory, 'verification.json'));
  const recordIdentity = identity(recordBytes);
  // Ordinary-file and canonical-path checks apply to the controlling record too.
  await readBoundEvidence(directory, 'verification.json', recordIdentity);
  const record = JSON.parse(recordBytes.toString('utf8')) as VerificationRecord;
  assert(final ? record.status === 'complete' : ['verified', 'complete'].includes(record.status),
    'Report requires verified evidence; final delivery requires immutable complete evidence');
  assert(record.source && record.environment && record.evidence && record.git && record.reportInputs, 'Missing report identities');
  assert(record.git.end, 'Missing completed Git identity');
  assertCleanGit(record.git.start); assertCleanGit(record.git.end); assert.deepEqual(record.git.end, record.git.start);
  const required = ['typecheck', 'typecheck-host', 'unit', 'build', 'registration', 'e2e', 'performance'];
  assert.deepEqual(record.steps.filter(step => step.name !== 'summary').map(step => step.name), required, 'Incomplete verification step inventory');
  for (const name of required) {
    const step = record.steps.find(item => item.name === name)!;
    assert.equal(step.exitCode, 0, `Incomplete verification step: ${name}`); assert(Number.isFinite(Date.parse(step.finishedAt!)));
  }
  if (final) {
    const summary = record.steps.filter(step => step.name === 'summary'); assert.equal(summary.length, 1);
    assert.equal(summary[0].exitCode, 0); assert(Number.isFinite(Date.parse(summary[0].finishedAt!)));
    assert(Number.isFinite(Date.parse(record.finishedAt!)));
  }
  const artifacts = record.evidence;
  const top = async (name: keyof typeof artifacts) => JSON.parse((await readEvidenceFile(directory, artifacts[name])).toString('utf8')) as InternalRow;
  const unit = await top('unit'), report = await top('e2e'), matrix = await top('browserMatrix') as BrowserMatrix;
  assertFixedOracleUnits(unit as Parameters<typeof assertFixedOracleUnits>[0]);
  assert.equal(unit.success, true); assert(unit.numTotalTests > 0);
  assert.equal(unit.numPassedTests, unit.numTotalTests); assert.equal(unit.numFailedTests, 0); assert.equal(unit.numPendingTests, 0);
  assert(unit.startTime >= Date.parse(record.startedAt)); assert(Date.parse(report.startedAt) >= Date.parse(record.startedAt));
  assert.equal(report.passed, true);
  await validateBrowserMatrix(root, join(directory, 'e2e'), matrix,
    { runId: record.runId, source: record.source, environment: record.environment });
  assertBrowserProvenance(record.environment, report.provenance, undefined, report.registration);
  const built = await registrationArtifacts(root);
  const build: BuildIdentity = { view: evidenceHash(built.view), card: evidenceHash(built.card), worker: await workerArtifactDigest(root), initialSnapshot: evidenceHash(built.initialBytes) };
  assert.deepEqual(build, record.build, 'Build differs from the completed verification record');
  assert.deepEqual(build, matrix.build); assert.deepEqual(build, report.registration.artifactHashes);
  const graph = await top('viewGraph');
  assert.equal(graph.format, 'poster-view-code-graph'); assert.equal(graph.version, 1);
  assert(Array.isArray(graph.outputs) && graph.outputs.length > 0);
  await readBoundEvidence(root, 'artifacts/view-code-graph.json', artifacts.viewGraph);
  for (const output of graph.outputs) {
    assert(/^artifacts\/view\/[^/\\]+\.(?:js|css)$/.test(output.path));
    await readEvidenceFile(root, output as EvidenceFile);
  }
  const expected: RunIdentity = { runId: record.runId, source: record.source, environment: record.environment, build };
  const performanceReport = await top('performance') as PerformanceReport;
  const performanceRead = evidenceReader(dirname(join(directory, artifacts.performance.path)), performanceReport.artifacts as EvidenceManifest);
  const performance = await validatePerformanceEvidence(performanceReport, expected, performanceRead);
  const slots: LoadedSlot[] = [];
  for (const descriptor of matrix.slots) {
    const raw = await readBoundEvidence(join(directory, 'e2e'), descriptor.report, descriptor.identity);
    slots.push({ descriptor, report: JSON.parse(raw.toString('utf8')), read: evidenceReader(dirname(join(directory, 'e2e', descriptor.report)), descriptor.artifacts) });
  }
  const inputs = await readReportInputs(root, record.reportInputs);
  assert.deepEqual(inputs.get('packages/view-poster/type-card/sample.png'), Buffer.from(unzipSync(built.card)['sample.png']), 'Report sample differs from this build card');
  async function assertUnchanged(): Promise<void> {
    await readBoundEvidence(directory, 'verification.json', recordIdentity);
    await assertSourcesUnchanged(root, record.source);
    await assertHostUnchanged(root, record.environment!.host); await assertRuntimeUnchanged(root, record.environment!.runtime);
    await assertGitUnchanged(root, record.git!.start);
    for (const file of Object.values(record.evidence!)) await readEvidenceFile(directory, file);
    await readReportInputs(root, record.reportInputs!);
    for (const slot of slots) {
      await readBoundEvidence(join(directory, 'e2e'), slot.descriptor.report, slot.descriptor.identity);
      for (const path of Object.keys(slot.descriptor.artifacts)) await slot.read(path);
    }
    for (const path of Object.keys(performanceReport.artifacts)) await performanceRead(path);
    const current = await registrationArtifacts(root);
    assert.deepEqual({ view: evidenceHash(current.view), card: evidenceHash(current.card), worker: await workerArtifactDigest(root), initialSnapshot: evidenceHash(current.initialBytes) }, build);
  }
  await assertUnchanged();
  return { root, directory, record, recordIdentity, unit, matrix, slots, build, performance, performanceRead, performanceArtifacts: performanceReport.artifacts, inputs, assertUnchanged };
}
