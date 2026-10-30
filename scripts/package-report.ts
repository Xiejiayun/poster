import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { evidenceHash, readBoundEvidence } from './evidence-files.ts';
import { captureGitState, assertCleanGit, assertGitUnchanged } from './verification-git.ts';
import { verificationDirectory, type VerificationRecord } from './verify.ts';
import { loadReportEvidence } from './report-loader.ts';
import { collectReportArtifacts, projectDeliveryMetadata, projectPublicReport, reportBytes, type DeliveryMetadata } from './report-public.ts';
import { renderPortableReport } from './report-render.ts';
import { MATRIX_SCOPE } from './m7-matrix-evidence.ts';
import type { FileIdentity, GitState } from './verification-contract.ts';

const exec = promisify(execFile);
export interface DeliveryPullRequest {
  number: number; url: string; state: string; baseRefName: string;
  headRefOid: string; mergeCommit: { oid: string } | null; mergedAt: string | null;
}
export interface DeliveryReceipt {
  format: 'poster-delivery-receipt'; version: 2; scope: typeof MATRIX_SCOPE; runId: string; commit: string; tree: string;
  html: FileIdentity & { filename: string }; publicRecord: FileIdentity; originalRecord: FileIdentity;
  metadata: FileIdentity; packagedAt: string;
  offline: { status: 'not-run' | 'automated-passed' | 'complete'; evidence: FileIdentity | null;
    visualReview?: { at: string; summary: string; screenshots: FileIdentity[] } };
}

/** A final package can only describe the exact merged commit which was revalidated. */
export function assertDeliveryIdentity(record: VerificationRecord, metadata: DeliveryMetadata, current: GitState,
  main: string, remoteMain: string, prs: readonly DeliveryPullRequest[], latestHost: string): void {
  projectDeliveryMetadata(metadata);
  assert.equal(record.status, 'complete', 'Final delivery requires immutable complete evidence');
  assert(record.git?.end && record.environment, 'Missing completed verification identity');
  for (const state of [record.git.start, record.git.end, current]) assertCleanGit(state);
  assert.deepEqual(record.git.start, record.git.end); assert.deepEqual(current, record.git.start);
  const m8 = metadata.milestones.at(-1)!;
  assert.equal(m8.id, 'M8'); assert.equal(current.head, m8.merge, 'Revalidate the exact M8 merge before delivery');
  assert.equal(main, current.head, 'Local main differs from delivery');
  assert.equal(remoteMain, current.head, 'Fetched origin/main differs from delivery');
  assert.equal(metadata.hostSample.sha, record.environment.host.head, 'Host sample differs from the actual verified Host');
  assert.equal(metadata.hostDeliverySample.sha, latestHost, 'Latest upstream Host changed after the recorded delivery assessment');
  const started = Date.parse(record.startedAt), finished = Date.parse(record.finishedAt!);
  assert(Number.isFinite(started) && Number.isFinite(finished) && started <= finished);
  assert(Date.parse(m8.mergedAt) <= started, 'Final verification ran before M8 merged');
  assert(Date.parse(metadata.hostSample.at) <= started, 'Host baseline was sampled after verification started');
  assert(Date.parse(metadata.sampledAt) >= finished, 'Milestone metadata predates completed verification');
  assert(Date.parse(metadata.hostDeliverySample.at) >= finished, 'Latest Host must be sampled after completed verification');
  assert.equal(prs.length, new Set(metadata.milestones.map(row => row.prNumber)).size);
  assert.equal(new Set(prs.map(pr => pr.number)).size, prs.length, 'Duplicate PR identity');
  for (const milestone of metadata.milestones) {
    const pr = prs.find(row => row.number === milestone.prNumber); assert(pr, `Missing ${milestone.id} PR`);
    assert.equal(pr.state, 'MERGED'); assert.equal(pr.baseRefName, 'main');
    assert.equal(pr.url, milestone.prUrl); assert.equal(pr.headRefOid, milestone.head);
    assert.equal(pr.mergeCommit?.oid, milestone.merge); assert.equal(pr.mergedAt, milestone.mergedAt);
  }
  assert.equal(m8.validation.runId, record.runId, 'M8 delivery must identify this final validation run');
  assert.equal(m8.validation.sourceSha256, record.source?.sha256);
}

/** No publishing occurs here; the HTML and receipt remain in the ignored run folder. */
export async function packageFinalReport(root: string, directory: string, metadataPath: string): Promise<string> {
  root = resolve(root); directory = resolve(directory); metadataPath = resolve(metadataPath);
  const metadataBytes = await readFile(metadataPath);
  const metadataIdentity = { bytes: metadataBytes.length, sha256: evidenceHash(metadataBytes) };
  await readBoundEvidence(dirname(metadataPath), basename(metadataPath), metadataIdentity);
  const metadata = projectDeliveryMetadata(JSON.parse(metadataBytes.toString('utf8')));
  const evidence = await loadReportEvidence(root, directory, true);
  const command = async (program: string, args: string[]) => (await exec(program, args, { cwd: root, windowsHide: true, maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
  const git = (...args: string[]) => command('git', args);
  // Refresh the configured remote ref instead of trusting an old origin/main.
  await git('fetch', '--no-tags', 'origin', 'main');
  const current = await captureGitState(root);
  const main = await git('rev-parse', 'refs/heads/main'), remoteMain = await git('rev-parse', 'refs/remotes/origin/main');
  const prs: DeliveryPullRequest[] = [];
  for (const prNumber of new Set(metadata.milestones.map(row => row.prNumber))) prs.push(JSON.parse(await command('gh', ['pr', 'view', String(prNumber),
    '--repo', 'Xiejiayun/poster', '--json', 'number,url,state,baseRefName,headRefOid,mergeCommit,mergedAt'])));
  const latestHost = await command('gh', ['api', 'repos/Digital-Artifact-MoE/unidocs/commits/main', '--jq', '.sha']);
  assertDeliveryIdentity(evidence.record, metadata, current, main, remoteMain, prs, latestHost);
  for (const merge of new Set(metadata.milestones.map(row => row.merge))) await git('merge-base', '--is-ancestor', merge, current.head);
  const report = projectPublicReport(evidence, metadata);
  const rendered = renderPortableReport(report, await collectReportArtifacts(evidence, report));
  await evidence.assertUnchanged();
  await readBoundEvidence(dirname(metadataPath), basename(metadataPath), metadataIdentity);
  await assertGitUnchanged(root, current);
  assert.equal(await git('rev-parse', 'refs/heads/main'), main);
  assert.equal(await git('rev-parse', 'refs/remotes/origin/main'), remoteMain);
  const actualMain = (await git('ls-remote', '--exit-code', 'origin', 'refs/heads/main')).split(/\s/)[0];
  assert.equal(actualMain, current.head, 'Remote main changed while packaging');
  assert.equal(await command('gh', ['api', 'repos/Digital-Artifact-MoE/unidocs/commits/main', '--jq', '.sha']), latestHost,
    'Upstream Host changed while packaging');
  const target = join(directory, 'delivery'), filename = `poster-final-${current.head}.html`;
  const receipt: DeliveryReceipt = { format: 'poster-delivery-receipt', version: 2, scope: report.scope, runId: report.run.id,
    commit: current.head, tree: current.tree, html: { filename, bytes: rendered.bytes, sha256: rendered.sha256 },
    publicRecord: rendered.publicIdentity, originalRecord: evidence.recordIdentity, metadata: metadataIdentity,
    packagedAt: new Date().toISOString(), offline: { status: 'not-run', evidence: null } };
  await mkdir(target, { recursive: true });
  await writeFile(join(target, filename), rendered.html, { encoding: 'utf8', flag: 'wx' });
  await writeFile(join(target, 'delivery-receipt.json'), reportBytes(receipt), { flag: 'wx' });
  return join(target, filename);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(import.meta.dirname, '..'), metadata = process.env.POSTER_DELIVERY_METADATA;
  assert(metadata, 'POSTER_DELIVERY_METADATA must identify the independently sampled milestone and Host identities');
  console.log(await packageFinalReport(root, verificationDirectory(root), metadata));
}
