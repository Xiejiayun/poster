import { evidenceHash } from '../../scripts/evidence-files.ts';
import { projectPublicReport, reportBytes, type DeliveryMetadata, type PublicReport, type ReportArtifact } from '../../scripts/report-public.ts';
import type { LoadedReportEvidence } from '../../scripts/report-loader.ts';
import type { DeliveryPullRequest } from '../../scripts/package-report.ts';
import type { VerificationRecord } from '../../scripts/verify.ts';

export const runId = '12345678-1234-1234-1234-123456789abc';
export const digest = 'a'.repeat(64), head = '8'.repeat(40), tree = 'b'.repeat(40), host = 'c'.repeat(40);
export const identity = (bytes: Buffer) => ({ bytes: bytes.length, sha256: evidenceHash(bytes) });
export const gitState = () => ({ head, tree, indexTree: tree, trackedClean: true });

/** Synthetic schema fixture only: never accepted as an actual verification run. */
export function loadedReportFixture(): LoadedReportEvidence {
  const fingerprint = { sha256: digest, fileCount: 2 };
  const descriptors = ['chromium', 'firefox', 'webkit'].map(engine => ({ id: `${engine}-desktop`, engine, profile: 'desktop' }));
  const provenance = { browser: { version: 'test-browser' }, browserProcess: { platform: 'test', arch: 'x64', transport: 'local' }, profile: { viewport: { width: 1440, height: 1000 } } };
  const record = {
    runId, startedAt: '2026-10-30T01:00:00Z', finishedAt: '2026-10-30T02:00:00Z', nodeVersion: 'v24.14.0', status: 'complete',
    steps: ['typecheck', 'typecheck-host', 'unit', 'build', 'registration', 'e2e', 'performance', 'summary'].map(name => ({ name, command: 'PRIVATE-COMMAND', startedAt: '2026-10-30T01:00:00Z', finishedAt: '2026-10-30T02:00:00Z', exitCode: 0 })),
    git: { start: gitState(), end: gitState() }, source: fingerprint, reportInputs: {},
    environment: { host: { head: host, source: fingerprint, changes: fingerprint, generatedAssets: fingerprint, managedPatchSha256: digest },
      runtime: { nodeVersion: '24.14.0', pnpmVersion: '11.25.0', playwrightVersion: '1.63.0', platform: 'test', arch: 'x64' } },
  } as unknown as VerificationRecord;
  const inputs = new Map<string, Buffer>();
  inputs.set('docs/optimization-plan.md', Buffer.from(['第一轮', '第二轮', '第三轮'].map(round => `| ${round} | 测试主题 | 测试结论 | 测试整改 |`).join('\n')));
  const photos = ['october-still-life', 'atelier-still-life', 'coffee-still-life', 'anna-atkins-ferns'];
  inputs.set('packages/view-poster/assets/photos/manifest.json', reportBytes(photos.map(id => ({ id, name: id, width: 1200, height: 1600, sha256: digest }))));
  const origin = { source: { sha256: digest, file: 'PRIVATE-ARCHIVE-PATH' }, derivative: { sha256: digest } };
  inputs.set('packages/view-poster/assets/photos/october-provenance.json', reportBytes(origin));
  inputs.set('packages/view-poster/assets/photos/premium-provenance.json', reportBytes(photos.slice(1).map(id => ({ id, ...origin }))));
  for (const [path, bytes] of inputs) record.reportInputs![path] = { path, ...identity(bytes) };
  return { root: 'PRIVATE-ROOT', directory: 'PRIVATE-RUN-DIRECTORY', record, recordIdentity: { bytes: 42, sha256: digest },
    unit: { numTotalTests: 10, numPassedTests: 10, numFailedTests: 0, numPendingTests: 0 },
    build: { view: digest, card: digest, worker: digest, initialSnapshot: digest },
    matrix: { version: 2, scope: 'desktop-web', slots: descriptors },
    slots: descriptors.map(descriptor => ({ descriptor, report: { provenance, checks: [{ name: 'fixture stage', milliseconds: 123 }], lifecycle: { cleanup: [{ resource: 'fixture-context' }] } }, read: async () => Buffer.alloc(0) })),
    performance: { methodology: { id: 'fixture-method', version: 1, description: 'Fixture timing, not a measured result.' }, sampleCount: 315, warmups: 45, measured: 270,
      machine: { platform: 'test-platform', release: 'test-release', logicalCpuCount: 8, cpuModels: ['Fixture CPU'], totalMemoryBytes: 16 * 1024 ** 3, freeMemoryBytesAtStart: 8 * 1024 ** 3 },
      browser: { name: 'chromium', version: 'test-browser' }, scenarios: [] }, inputs,
    assertUnchanged: async () => {},
  } as unknown as LoadedReportEvidence;
}
export function publicReportFixture(): PublicReport { return projectPublicReport(loadedReportFixture()); }
export function projectionArtifact(report: PublicReport): ReportArtifact {
  const bytes = reportBytes(report);
  return { bytes, descriptor: { id: 'report/public-record', label: '公开记录', filename: 'Poster-验证与覆盖.json', mediaType: 'application/json', milestone: 'M8',
    ...identity(bytes), source: { kind: 'public-projection', runId, case: 'fixture', identity: report.run.originalRecord }, embedded: true, preview: false } };
}
export function sampleArtifact(report: PublicReport, bytes = Buffer.from('sample bytes')): ReportArtifact {
  return { bytes, descriptor: { id: 'chromium-desktop/sample', label: '测试附件', filename: 'sample.txt', mediaType: 'text/plain', milestone: 'M8',
    ...identity(bytes), source: { kind: 'current-run', runId: report.run.id, slot: 'chromium-desktop', case: 'fixture', identity: identity(bytes) }, embedded: true, preview: false } };
}
export function deliveryFixture(): { record: VerificationRecord; metadata: DeliveryMetadata; prs: DeliveryPullRequest[] } {
  const record = loadedReportFixture().record;
  const metadata: DeliveryMetadata = { scope: 'desktop-web', sampledAt: '2026-10-30T03:00:00Z', hostSample: { sha: host, at: '2026-10-30T00:00:00Z' },
    hostDeliverySample: { sha: host, at: '2026-10-30T03:00:00Z', assessment: 'unchanged' },
    milestones: Array.from({ length: 8 }, (_, index) => ({ id: `M${index + 1}`, prNumber: index + 1, prUrl: `https://github.com/Xiejiayun/poster/pull/${index + 1}`,
      head: 'd'.repeat(40), merge: String(index + 1).repeat(40), mergedAt: '2026-10-29T00:00:00Z',
      review: { status: 'approved', summary: 'Synthetic unit fixture review.' }, validation: { runId, sourceSha256: digest, status: 'passed' } })) };
  metadata.milestones[6] = { ...structuredClone(metadata.milestones[7]), id: 'M7' };
  const prs = metadata.milestones.slice(0, 7).map(row => ({ number: row.prNumber, url: row.prUrl, state: 'MERGED', baseRefName: 'main', headRefOid: row.head, mergeCommit: { oid: row.merge }, mergedAt: row.mergedAt }));
  return { record, metadata, prs };
}
