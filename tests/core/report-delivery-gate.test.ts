import { describe, expect, it } from 'vitest';
import { assertDeliveryIdentity } from '../../scripts/package-report.ts';
import { deliveryFixture, gitState, head, host } from './report-fixtures.ts';

describe('final report delivery gate', () => {
  it('accepts one combined M7/M8 PR and final run on the exact clean main merge', () => {
    const { record, metadata, prs } = deliveryFixture();
    expect(metadata.milestones).toHaveLength(8); expect(prs).toHaveLength(7);
    expect(metadata.milestones[6].prNumber).toBe(metadata.milestones[7].prNumber);
    expect(metadata.milestones[6].validation).toEqual(metadata.milestones[7].validation);
    expect(() => assertDeliveryIdentity(record, metadata, gitState(), head, head, prs, host)).not.toThrow();
  });
  it.each(['pr', 'head', 'merge', 'mergedAt', 'runId', 'source', 'earlier-duplicate'] as const)('rejects inconsistent combined milestone identity: %s', mutation => {
    const { record, metadata, prs } = deliveryFixture(), m7 = metadata.milestones[6];
    if (mutation === 'pr') { m7.prNumber = 7; m7.prUrl = 'https://github.com/Xiejiayun/poster/pull/7'; }
    if (mutation === 'head') m7.head = 'f'.repeat(40);
    if (mutation === 'merge') m7.merge = 'f'.repeat(40);
    if (mutation === 'mergedAt') m7.mergedAt = '2026-10-28T00:00:00Z';
    if (mutation === 'runId') m7.validation.runId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    if (mutation === 'source') m7.validation.sourceSha256 = 'f'.repeat(64);
    if (mutation === 'earlier-duplicate') Object.assign(metadata.milestones[0], { prNumber: m7.prNumber, prUrl: m7.prUrl });
    expect(() => assertDeliveryIdentity(record, metadata, gitState(), head, head, prs, host)).toThrow();
  });
  it.each(['all-devices', undefined])('rejects delivery metadata scope %s', scope => {
    const { record, metadata, prs } = deliveryFixture(); Object.assign(metadata, { scope });
    expect(() => assertDeliveryIdentity(record, metadata, gitState(), head, head, prs, host)).toThrow('scope must be desktop-web');
  });
  it.each(['verified', 'running', 'failed'] as const)('rejects %s evidence even with a passing summary', status => {
    const { record, metadata, prs } = deliveryFixture(); record.status = status;
    expect(() => assertDeliveryIdentity(record, metadata, gitState(), head, head, prs, host)).toThrow('immutable complete');
  });
  it.each(['missing-end', 'wrong-commit', 'wrong-tree', 'dirty', 'index', 'changed-end', 'local-main', 'remote-main'] as const)('rejects mismatched Git identity: %s', mutation => {
    const { record, metadata, prs } = deliveryFixture(), current = gitState(); let main = head, remote = head;
    if (mutation === 'missing-end') delete record.git!.end;
    if (mutation === 'wrong-commit') current.head = 'f'.repeat(40);
    if (mutation === 'wrong-tree') current.tree = current.indexTree = 'f'.repeat(40);
    if (mutation === 'dirty') current.trackedClean = false;
    if (mutation === 'index') current.indexTree = 'f'.repeat(40);
    if (mutation === 'changed-end') record.git!.end!.head = 'f'.repeat(40);
    if (mutation === 'local-main') main = 'f'.repeat(40);
    if (mutation === 'remote-main') remote = 'f'.repeat(40);
    expect(() => assertDeliveryIdentity(record, metadata, current, main, remote, prs, host)).toThrow();
  });
  it.each(['missing', 'unmerged', 'branch', 'head', 'merge', 'date', 'url', 'duplicate', 'old-run'] as const)('rejects milestone identity: %s', mutation => {
    const { record, metadata, prs } = deliveryFixture();
    if (mutation === 'missing') metadata.milestones.pop();
    if (mutation === 'unmerged') prs[0].state = 'OPEN';
    if (mutation === 'branch') prs[0].baseRefName = 'develop';
    if (mutation === 'head') prs[0].headRefOid = 'f'.repeat(40);
    if (mutation === 'merge') prs[0].mergeCommit!.oid = 'f'.repeat(40);
    if (mutation === 'date') prs[0].mergedAt = '2026-10-28T00:00:00Z';
    if (mutation === 'url') prs[0].url = 'https://github.com/elsewhere/poster/pull/1';
    if (mutation === 'duplicate') prs[1] = prs[0];
    if (mutation === 'old-run') metadata.milestones[7].validation.runId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    expect(() => assertDeliveryIdentity(record, metadata, gitState(), head, head, prs, host)).toThrow();
  });
  it.each(['before-merge', 'host-sha', 'host-after-start', 'stale-metadata', 'stale-host', 'unreviewed-host', 'changed-upstream'] as const)('rejects sampling or timing mismatch: %s', mutation => {
    const { record, metadata, prs } = deliveryFixture(); let latest = host;
    if (mutation === 'before-merge') record.startedAt = '2026-10-28T00:00:00Z';
    if (mutation === 'host-sha') metadata.hostSample.sha = 'e'.repeat(40);
    if (mutation === 'host-after-start') metadata.hostSample.at = '2026-10-30T01:30:00Z';
    if (mutation === 'stale-metadata') metadata.sampledAt = '2026-10-30T01:30:00Z';
    if (mutation === 'stale-host') metadata.hostDeliverySample.at = '2026-10-30T01:30:00Z';
    if (mutation === 'unreviewed-host') metadata.hostDeliverySample.sha = 'e'.repeat(40);
    if (mutation === 'changed-upstream') latest = 'e'.repeat(40);
    expect(() => assertDeliveryIdentity(record, metadata, gitState(), head, head, prs, latest)).toThrow();
  });
  it('allows a changed upstream only with an explicit identified no-runtime-impact review', () => {
    const { record, metadata, prs } = deliveryFixture(), latest = 'e'.repeat(40);
    metadata.hostDeliverySample = { sha: latest, at: '2026-10-30T03:00:00Z', assessment: 'reviewed-no-runtime-impact', impactReviewSha256: 'a'.repeat(64), summary: 'Synthetic unit fixture: documentation-only change inspected.' };
    expect(() => assertDeliveryIdentity(record, metadata, gitState(), head, head, prs, latest)).not.toThrow();
  });
});
