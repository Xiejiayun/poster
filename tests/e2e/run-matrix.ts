import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startPosterStack } from '../../scripts/dev-local.ts';
import { fingerprintSources, assertSourcesUnchanged } from '../../scripts/verify.ts';
import { fingerprintHost, captureRuntimeIdentity, assertHostUnchanged, assertRuntimeUnchanged } from '../../scripts/provenance.ts';
import { DEFERRED_MOBILE_ARTIFACT_PATHS, hash, MATRIX_SCOPE, MATRIX_SLOTS, ORACLE_IDS, validateBrowserMatrix, type BrowserMatrix, type BoundFile } from '../../scripts/m7-matrix-evidence.ts';
import { browserProfile, ENGINES } from './browser-profiles.ts';
import { runBrowserE2e } from './e2e.ts';
import { createM6AgentModelFixture } from './m6-agent-model-fixture.ts';
import { MATRIX_ENGINE_RESOURCES, VerificationLifecycle, runWithLifecycle } from '../../scripts/verification-lifecycle.ts';
const ROOT = resolve(import.meta.dirname, '../..');
const PUBLIC_DIRECTORIES = new Set(['capacity', 'resources', 'migration', 'm3-migration', 'm3-resize', 'm4-design', 'm4-migration', 'm5-print-export', 'm5-pdf-rpc', 'm5-pdf-batches', 'm6-merge', 'm6-merge-boundaries', 'm6-host-checks', 'm6-agent-handoff', 'm7-keyboard', 'm7-merge', 'autumn-asset-pack', 'food-assets']);
async function bindPublic(directory: string): Promise<Record<string, BoundFile>> {
  const manifest: Record<string, BoundFile> = {};
  async function visit(path = ''): Promise<void> {
    for (const entry of await readdir(join(directory, path), { withFileTypes: true })) {
      if (entry.name === 'trace.zip' || entry.name.endsWith('-trace.zip') || ['failure.png', 'failure.json', 'failure-visible-text.txt', 'report.json', 'browser-matrix.json'].includes(entry.name)) continue;
      const child = path ? `${path}/${entry.name}` : entry.name;
      // Reusing an output directory must not bind deferred screenshots from an earlier run.
      if (DEFERRED_MOBILE_ARTIFACT_PATHS.some(name => name === child)) continue;
      if (entry.isDirectory()) { if (path || PUBLIC_DIRECTORIES.has(entry.name)) await visit(child); }
      else if (entry.isFile()) { const bytes = await readFile(join(directory, child)); manifest[child] = { bytes: bytes.length, sha256: hash(bytes) }; }
      else throw new Error('Public acceptance evidence must use regular files/directories');
    }
  }
  await visit(); return manifest;
}
export async function runBrowserMatrix(output: string): Promise<void> {
  assert(!process.env.POSTER_REGISTRATION, 'Full matrix must own its real local stack'); await mkdir(output, { recursive: true });
  const environment = { host: await fingerprintHost(ROOT), runtime: await captureRuntimeIdentity(ROOT) }, source = await fingerprintSources(ROOT);
  const matrix: BrowserMatrix = { format: 'poster-browser-matrix', version: 2, scope: MATRIX_SCOPE, runId: process.env.POSTER_VERIFY_RUN_ID ?? randomUUID(), status: 'running', startedAt: new Date().toISOString(), source, environment,
    build: { view: '', card: '', worker: '', initialSnapshot: '' }, slots: [], engineLifecycles: [], oracles: ORACLE_IDS.map(id => ({ id, owner: 'chromium-desktop', evidence: id === 'O4-native-pdf-pixels' || id === 'O5-trig-runtimes' ? 'verification unit-results.json' : id === 'O6-fixed-build' ? 'verification view-code-graph.json' : 'chromium-desktop report and bound artifacts' })) };
  const persist = () => writeFile(join(output, 'browser-matrix.json'), JSON.stringify(matrix, null, 2) + '\n'); await persist();
  try {
    for (const engine of ENGINES) {
      let fixture: Awaited<ReturnType<typeof createM6AgentModelFixture>>, stack: Awaited<ReturnType<typeof startPosterStack>>;
      const finalDiagnostics = { pageErrors: [] as string[], unexpectedConsole: [] as string[] };
      const lifecycle = new VerificationLifecycle(MATRIX_ENGINE_RESOURCES, finalDiagnostics);
      const engineSlots: { id: string; output: string }[] = [];
      const boundSlots: BrowserMatrix['slots'] = [];
      await runWithLifecycle({ lifecycle, business: async () => {
        fixture = await createM6AgentModelFixture(); lifecycle.own('matrix-model', () => fixture.close());
        stack = await startPosterStack({ output: join(output, `stack-${engine}`), portOffset: Number(process.env.POSTER_PORT_OFFSET ?? 100), includeLegacyV1: true, includeLegacyV2: true, includeLegacyV3: true, localModelFixture: { origin: fixture.origin, model: fixture.model } });
        lifecycle.own('matrix-stack', () => stack.dispose());
        if (engine === 'chromium') matrix.build = stack.registration.artifactHashes;
        else assert.deepEqual(stack.registration.artifactHashes, matrix.build, 'All engines must consume the same frozen build');
        for (const slot of MATRIX_SLOTS.filter(slot => slot.engine === engine)) {
          const profile = browserProfile(slot.engine, slot.profile);
          const directory = slot.id === 'chromium-desktop' ? output : join(output, 'engines', engine, 'e2e');
          console.log(`[matrix] ${slot.id}`); engineSlots.push({ id: slot.id, output: directory });
          assert.equal(profile.name, 'desktop', 'Formal acceptance only schedules desktop browsers');
          if (engine !== 'chromium') process.env.POSTER_RESOURCE_INPUT = join(output, 'resources');
          await runBrowserE2e(stack.registration, directory, environment, fixture, profile, { runId: matrix.runId, source });
          await assertSourcesUnchanged(ROOT, source); await assertHostUnchanged(ROOT, environment.host); await assertRuntimeUnchanged(ROOT, environment.runtime);
        }
      }, collect: async () => {
        if (fixture) finalDiagnostics.unexpectedConsole.push(...fixture.errors);
        for (const slot of engineSlots) await lifecycle.attempt(async () => {
          const path = join(slot.output, 'report.json'), bytes = await readFile(path), report = JSON.parse(bytes.toString('utf8'));
          const descriptor = MATRIX_SLOTS.find(value => value.id === slot.id)!;
          const artifacts = await bindPublic(slot.output);
          assert.equal(hash(await readFile(path)), hash(bytes), 'Child report changed after its owner finalized');
          boundSlots.push({ ...descriptor, status: report.passed === true && report.status === 'complete' && report.lifecycle?.outcome === 'complete' ? 'complete' : 'failed',
            report: relative(output, path).replaceAll('\\', '/'), identity: { bytes: bytes.length, sha256: hash(bytes) }, artifacts });
        });
      }, publish: async finalLifecycle => {
        matrix.engineLifecycles.push({ engine, lifecycle: finalLifecycle, failures: lifecycle.errors.map(String) });
        matrix.slots.push(...boundSlots.map(slot => ({ ...slot, status: finalLifecycle.outcome === 'complete' ? slot.status : 'failed' as const })));
        await persist();
      } });
    }
    matrix.status = 'complete'; matrix.finishedAt = new Date().toISOString();
    await validateBrowserMatrix(ROOT, output, matrix, { runId: matrix.runId, source, environment });
    await assertSourcesUnchanged(ROOT, source); await assertHostUnchanged(ROOT, environment.host); await assertRuntimeUnchanged(ROOT, environment.runtime); await persist();
  } catch (error) { matrix.status = 'failed'; matrix.error = String(error); matrix.finishedAt = new Date().toISOString(); await persist(); throw error; }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await runBrowserMatrix(resolve(process.env.POSTER_E2E_OUTPUT ?? join(ROOT, '.local/e2e')));
