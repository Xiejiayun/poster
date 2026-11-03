import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipSync } from 'fflate';
import { assertBrowserProvenance, assertHostUnchanged, assertRuntimeUnchanged, captureRuntimeIdentity, fingerprintHost, type VerificationEnvironment } from './provenance.ts';
import { bindEvidenceFile, evidenceReader, readEvidenceFile } from './evidence-files.ts';
import { assertCleanGit, assertGitUnchanged, captureGitState } from './verification-git.ts';
import { REPORT_INPUT_PATHS, GENERATED_REPORT_INPUT_PATHS } from './report-catalogue.ts';
import type { BuildIdentity, EvidenceFile, GitState, RunIdentity, VerificationEvidence } from './verification-contract.ts';

export interface SourceFingerprint { sha256: string; fileCount: number }

/** Isolate concurrent verification evidence without allowing an output path
 * outside this checkout's ignored .local tree, including via existing links. */
export function verificationDirectory(directory: string): string {
  const localRoot = resolve(directory, '.local');
  const target = resolve(directory, process.env.POSTER_VERIFY_DIR ?? '.local');
  const within = (parent: string, path: string) => {
    const value = relative(parent, path);
    return value === '' || (value !== '..' && !value.startsWith(`..${sep}`) && !isAbsolute(value));
  };
  if (!within(localRoot, target)) throw new Error('POSTER_VERIFY_DIR must be inside poster/.local');
  const canonicalRoot = realpathSync(directory);
  const canonicalLocal = existsSync(localRoot) ? realpathSync(localRoot) : join(canonicalRoot, '.local');
  let ancestor = target;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const canonicalTarget = resolve(realpathSync(ancestor), relative(ancestor, target));
  if (!within(canonicalRoot, canonicalLocal) || !within(canonicalLocal, canonicalTarget)) {
    throw new Error('POSTER_VERIFY_DIR resolves outside poster/.local');
  }
  return target;
}

/** Hash source, configuration, tests and bundled assets, never generated output
 * or local credentials. Sorting paths and hashing their contents also detects
 * additions and removals while another editor is working in this checkout. */
export async function fingerprintSources(directory: string): Promise<SourceFingerprint> {
  const files: string[] = [];
  const excludedDirectories = new Set(['node_modules', 'dist', 'artifacts', '.local', '.git', '.wrangler']);
  async function visit(relative: string): Promise<void> {
    for (const entry of await readdir(join(directory, relative), { withFileTypes: true })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!excludedDirectories.has(entry.name)) await visit(path);
      } else if (entry.isFile()) {
        if (path === 'packages/view-poster/type-card/sample.png') continue;
        if ((entry.name === '.dev.vars' || entry.name.startsWith('.dev.vars.')) && entry.name !== '.dev.vars.example') continue;
        if ((entry.name === '.env' || entry.name.startsWith('.env.')) && entry.name !== '.env.example') continue;
        files.push(path);
      }
    }
  }
  for (const name of ['packages', 'scripts', 'tests', 'patches']) await visit(name);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isFile() && (/\.(?:jsonc?|[cm]?[jt]s|ya?ml)$/.test(entry.name) || ['AGENTS.md', '.gitignore', '.gitattributes', '.npmrc'].includes(entry.name))) files.push(entry.name);
  }
  const entries: [string, string][] = [];
  for (const path of files.sort()) entries.push([path, createHash('sha256').update(await readFile(join(directory, path))).digest('hex')]);
  return { sha256: createHash('sha256').update(JSON.stringify(entries)).digest('hex'), fileCount: files.length };
}

export async function assertSourcesUnchanged(directory: string, expected: SourceFingerprint | undefined): Promise<void> {
  const current = await fingerprintSources(directory);
  if (!expected || current.sha256 !== expected.sha256 || current.fileCount !== expected.fileCount) {
    throw new Error('Poster source/config/test/asset files changed during or after verification; stop concurrent editing and rerun pnpm verify. No passing HTML was generated.');
  }
}

export interface VerificationStep {
  name: string;
  command: string;
  startedAt: string;
  finishedAt?: string;
  exitCode?: number | null;
  signal?: string | null;
}
export interface VerificationRecord {
  runId: string;
  startedAt: string;
  finishedAt?: string;
  nodeVersion: string;
  status: 'running' | 'verified' | 'complete' | 'failed';
  steps: VerificationStep[];
  evidence?: VerificationEvidence;
  git?: { start: GitState; end?: GitState };
  build?: BuildIdentity;
  reportInputs?: Record<string, EvidenceFile>;
  source?: SourceFingerprint;
  environment?: VerificationEnvironment;
  error?: string;
}

/** pnpm verify runs in plain Node; its in-process evidence decoder also needs
 * the same local NodeNext source resolution as the E2E and summary children. */
export async function loadMatrixEvidence() {
  await import(new URL('./source-loader.mjs', import.meta.url).href);
  return import('./m7-matrix-evidence.ts');
}
async function verify(): Promise<void> {
const root = resolve(import.meta.dirname, '..'), local = verificationDirectory(root);
const require = createRequire(import.meta.url);
const record: VerificationRecord = { runId: randomUUID(), startedAt: new Date().toISOString(), nodeVersion: process.version, status: 'running', steps: [] };
const persist = () => writeFile(join(local, 'verification.json'), JSON.stringify(record, null, 2) + '\n');
// Use installed JavaScript entrypoints so Windows does not need .cmd shims.
const withLoader = (script: string, ...args: string[]) => ['--import', './scripts/source-loader.mjs', `scripts/${script}.ts`, ...args];
async function run(name: string, command: string, args: string[], env = process.env): Promise<void> {
  const step: VerificationStep = { name, command, startedAt: new Date().toISOString() };
  record.steps.push(step); await persist();
  console.log(`\n[verify] ${command}`);
  await new Promise<void>((done, fail) => {
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit', windowsHide: true });
    child.once('error', error => {
      step.exitCode = null; step.signal = null; step.finishedAt = new Date().toISOString();
      fail(error);
    });
    child.once('exit', (code, signal) => {
      step.exitCode = code; step.signal = signal; step.finishedAt = new Date().toISOString();
      if (code === 0) done(); else fail(new Error(`${command} failed (${signal ?? code})`));
    });
  });
  await persist();
}

await mkdir(local, { recursive: true });
// Invalidate previous evidence before starting any command. A failed run never
// regenerates a passing HTML report from results left by an earlier run.
await persist();
try {
  const gitStart = await captureGitState(root); assertCleanGit(gitStart); record.git = { start: gitStart };
  record.source = await fingerprintSources(root);
  record.environment = { host: await fingerprintHost(root), runtime: await captureRuntimeIdentity(root) };
  record.reportInputs = {};
  for (const path of REPORT_INPUT_PATHS) record.reportInputs[path] = await bindEvidenceFile(root, path);
  await persist();
  await run('typecheck', 'pnpm typecheck', [require.resolve('typescript/bin/tsc'), '--noEmit']);
  await run('typecheck-host', 'tsc -p tsconfig.host-preparation.json', [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.host-preparation.json']);
  const unitOutput = join(local, 'unit-results.json');
  await run('unit', `pnpm test --reporter=default --reporter=json --outputFile=${JSON.stringify(unitOutput)}`, [require.resolve('vitest/vitest.mjs'), 'run', '--config', 'tests/vitest.config.ts', '--reporter=default', '--reporter=json', `--outputFile=${unitOutput}`]);
  await run('build', 'pnpm build', ['scripts/build.ts']);
  await import(new URL('./source-loader.mjs', import.meta.url).href);
  const { registrationArtifacts } = await import('./register.ts');
  const { workerArtifactDigest } = await import('./build-text-runtime.ts');
  const assets = await registrationArtifacts(root), hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  record.build = { view: hash(assets.view), card: hash(assets.card), worker: await workerArtifactDigest(root), initialSnapshot: hash(assets.initialBytes) };
  for (const path of GENERATED_REPORT_INPUT_PATHS) record.reportInputs[path] = await bindEvidenceFile(root, path);
  assert.deepEqual(Buffer.from(unzipSync(assets.card)['sample.png']), await readEvidenceFile(root, record.reportInputs['packages/view-poster/type-card/sample.png']), 'The report preview must belong to this card build');
  await persist();
  await run('registration', 'pnpm register --dry-run', withLoader('register', '--dry-run'));
  const e2eEnvironment: NodeJS.ProcessEnv = { ...process.env, POSTER_E2E_OUTPUT: join(local, 'e2e'), POSTER_VERIFY_RUN_ID: record.runId };
  // Full verification always starts its own real local Platform/CAS/Operator.
  // Do not let a caller's existing-stack override accidentally reuse evidence.
  delete e2eEnvironment.POSTER_REGISTRATION;
  await run('e2e', 'pnpm test:e2e', ['--import', './scripts/source-loader.mjs', 'tests/e2e/run-matrix.ts'], e2eEnvironment);
  await assertSourcesUnchanged(root, record.source);
  await assertHostUnchanged(root, record.environment.host);
  await assertRuntimeUnchanged(root, record.environment.runtime);
  const browserReport = JSON.parse(await readFile(join(local, 'e2e/report.json'), 'utf8'));
  assertBrowserProvenance(record.environment, browserReport.provenance, undefined, browserReport.registration);
  const { validateBrowserMatrix, assertFixedOracleUnits } = await loadMatrixEvidence();
  assertFixedOracleUnits(JSON.parse(await readFile(unitOutput, 'utf8')));
  await validateBrowserMatrix(root, join(local, 'e2e'), JSON.parse(await readFile(join(local, 'e2e/browser-matrix.json'), 'utf8')),
    { runId: record.runId, source: record.source, environment: record.environment });
  assert.deepEqual(browserReport.registration.artifactHashes, record.build);
  const identity: RunIdentity = { runId: record.runId, source: record.source, environment: record.environment, build: record.build };
  const performanceInput = join(local, 'performance-input.json');
  await writeFile(performanceInput, JSON.stringify({ output: join(local, 'performance'), identity }, null, 2) + '\n');
  await run('performance', 'performance on the same frozen build', ['--import', './scripts/source-loader.mjs', 'tests/performance/run.ts'],
    { ...process.env, POSTER_PERFORMANCE_INPUT: performanceInput });
  const { validatePerformanceEvidence } = await import('./performance-evidence.ts');
  const performance = JSON.parse(await readFile(join(local, 'performance/report.json'), 'utf8'));
  await validatePerformanceEvidence(performance, identity, evidenceReader(join(local, 'performance'), performance.artifacts));
  await assertSourcesUnchanged(root, record.source); await assertHostUnchanged(root, record.environment.host); await assertRuntimeUnchanged(root, record.environment.runtime);
  for (const file of Object.values(record.reportInputs)) await readEvidenceFile(root, file);
  const graph = await readFile(join(root, 'artifacts/view-code-graph.json'));
  await writeFile(join(local, 'view-code-graph.json'), graph);
  record.evidence = { unit: await bindEvidenceFile(local, 'unit-results.json'), e2e: await bindEvidenceFile(local, 'e2e/report.json'),
    viewGraph: await bindEvidenceFile(local, 'view-code-graph.json'), browserMatrix: await bindEvidenceFile(local, 'e2e/browser-matrix.json'),
    performance: await bindEvidenceFile(local, 'performance/report.json') };
  record.git.end = await assertGitUnchanged(root, gitStart);
  record.status = 'verified'; await persist();
  await run('summary', 'pnpm summary', withLoader('summary'));
  await assertGitUnchanged(root, gitStart);
  for (const file of Object.values(record.reportInputs)) await readEvidenceFile(root, file);
  record.status = 'complete'; record.finishedAt = new Date().toISOString(); await persist();
  console.log(`\nVerified run ${record.runId}. HTML summary: ${join(local, 'summary.html')}`);
} catch (error) {
  record.status = 'failed'; record.finishedAt = new Date().toISOString(); record.error = String(error); await persist();
  throw error;
}
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await verify();
