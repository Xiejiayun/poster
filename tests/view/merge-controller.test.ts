import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SValue } from '@unidocs/protocol';
import { RECOVERY_EMPTY_DIGEST, type RecoveryOperationReceipt, type ViewContext } from '@unidocs/protocol-platform';
import type { HostImplementation } from '@unidocs/view-client';
import { encodeSValue } from '@unidocs/svalue-codec';
import { clonePoster, elementBaseV4, initialPosterScene, type PosterDraftSceneV4, type PosterSnapshot } from '@unidocs/doctype-poster';
import { PosterMergeController, type MergeSessionAdapter } from '../../packages/view-poster/src/merge-controller.js';
import { decodeMergeEnvelope, encodeMergeEnvelope, recoveryDigest, sameRef, MERGE_FORMAT, SOURCE_FORMAT } from '../../packages/view-poster/src/merge-codec.js';
import { decodeDraft, decodeRecovery, encodeDraft, encodeRecovery } from '../../packages/view-poster/src/draft-codec.js';
import type { RecoveryHandoff, RecoveryHost, RecoveryMergeRecord, RecoveryRecord, RecoveryRecordRef, RecoverySourceRecord, RecoveryVersionIdentity } from '../../packages/view-poster/src/merge-host.js';
import { PosterSession } from '../../packages/view-poster/src/session.js';
import MergePanel from '../../packages/view-poster/src/merge-panel.js';

vi.mock('../../packages/view-poster/src/page-preview.js', () => ({ PagePreview: () => null }));

const emptyDigest = RECOVERY_EMPTY_DIGEST;
const dates = { createdAt: '2026-10-29T00:00:00.000Z', updatedAt: '2026-10-29T00:00:00.000Z' };
function identity(scene: PosterDraftSceneV4, versionIdx: number): RecoveryVersionIdentity {
  const cbor = encodeSValue(scene as unknown as SValue);
  return { documentId: 'document-a', documentType: 'unidocs.poster/v4', documentContractIdx: 0, versionIdx, snapshotDigest: recoveryDigest(cbor), snapshotByteLength: cbor.length };
}
function deferred() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function harness(conflict = false, configure?: (base: PosterDraftSceneV4, local: PosterDraftSceneV4, remote: PosterDraftSceneV4) => void) {
  const base = initialPosterScene(4) as PosterDraftSceneV4, local = clonePoster(base), remote = clonePoster(base);
  local.pages['page-1'].name = '我的修改';
  if (conflict) remote.pages['page-1'].name = '远端修改'; else remote.pages['page-1'].background = '#112233';
  configure?.(base, local, remote);
  const b = identity(base, 1), r = identity(remote, 2);
  const payload = encodeRecovery({ source: { identity: { documentId: b.documentId, documentType: b.documentType }, baseVersionIdx: 1, savedScene: base }, scene: local, undo: [base], redo: [], migrationSource: [] }, {});
  const source: RecoverySourceRecord = { kind: 'source', ...dates, metadata: {}, originatingOperationId: 'source-op', ref: { recordId: 'source-1', revision: 1, digest: recoveryDigest(payload) }, format: SOURCE_FORMAT, payload: Uint8Array.from(payload).buffer, payloadDigest: recoveryDigest(payload), payloadByteLength: payload.length, base: b, baseSnapshotCbor: Uint8Array.from(encodeSValue(base as unknown as SValue)).buffer };
  const merge: RecoveryMergeRecord = { kind: 'merge', ...dates, originatingOperationId: 'prepare-op', ref: { recordId: 'merge-1', revision: 1, digest: emptyDigest }, state: 'reserved', sourceRef: source.ref, intentId: 'intent-1', target: r, adopted: r, payload: new ArrayBuffer(0), payloadDigest: emptyDigest, payloadByteLength: 0 };
  const intent: RecoveryRecord = { kind: 'intent', ...dates, originatingOperationId: 'prepare-op', ref: { recordId: 'intent-1', revision: 2, digest: `sha256:${'b'.repeat(64)}` }, state: 'adopted', sourceRef: source.ref, target: r, mergeId: merge.ref.recordId };
  const records = new Map<string, RecoveryRecord>([[source.ref.recordId, source], [merge.ref.recordId, merge], [intent.ref.recordId, intent]]);
  const receipts = new Map<string, RecoveryOperationReceipt>();
  const operations = new Map<string, string>(); const events: string[] = [], notices: { text: string; blocked: boolean }[] = [];
  let live = true, dropSaveReply = false, corruptReadback = false;
  const host: RecoveryHost = {
    retainRecovery: vi.fn<RecoveryHost['retainRecovery']>(async request => {
      events.push('retain'); const id = `source-${records.size}`;
      const record: RecoverySourceRecord = { ...source, originatingOperationId: request.operationId, metadata: request.metadata ?? {}, ref: { recordId: id, revision: 1, digest: recoveryDigest(new Uint8Array(request.payload)) }, payload: request.payload.slice(0), payloadDigest: recoveryDigest(new Uint8Array(request.payload)), payloadByteLength: request.payload.byteLength, base: request.declaredBaseVersionIdx === 2 ? r : b, baseSnapshotCbor: Uint8Array.from(encodeSValue((request.declaredBaseVersionIdx === 2 ? remote : base) as unknown as SValue)).buffer };
      records.set(id, record); operations.set(request.operationId, id); return { ok: true, value: { sourceRef: record.ref, base: record.base, payloadByteLength: record.payloadByteLength } };
    }),
    loadRecovery: vi.fn<RecoveryHost['loadRecovery']>(async request => {
      const id = request.recordId ?? operations.get(request.operationId!);
      events.push(`load:${id}`); const record = id ? records.get(id) : null;
      const owned = record ? structuredClone(record) : null;
      if (corruptReadback && owned?.kind === 'merge' && owned.payload.byteLength) new Uint8Array(owned.payload)[0] ^= 1;
      return { ok: true, value: { record: owned ?? null, ...(request.operationId ? { receipt: receipts.get(request.operationId) } : {}) } };
    }),
    listRecoveries: vi.fn<RecoveryHost['listRecoveries']>(async () => ({ ok: true, value: { items: [...records.values()].map(record => ({ ref: record.ref, kind: record.kind, createdAt: record.createdAt, updatedAt: record.updatedAt, originatingOperationId: record.originatingOperationId, dependencies: [] })) } })),
    queryRecoveryLatest: vi.fn<RecoveryHost['queryRecoveryLatest']>(async () => ({ ok: true, value: { identity: r, snapshotCbor: Uint8Array.from(encodeSValue(remote as unknown as SValue)).buffer } })),
    prepareRecoveryReopen: vi.fn<RecoveryHost['prepareRecoveryReopen']>(async request => {
      events.push('prepare');
      const intentRef: RecoveryRecordRef = { recordId: `intent-${records.size}`, revision: 1, digest: `sha256:${'c'.repeat(64)}` }, mergeRef: RecoveryRecordRef = { recordId: `merge-${records.size}`, revision: 0, digest: emptyDigest };
      records.set(intentRef.recordId, { ...intent, ref: intentRef, state: 'prepared', sourceRef: request.sourceRef, target: request.expectedLatest, mergeId: mergeRef.recordId });
      records.set(mergeRef.recordId, { ...merge, ref: mergeRef, state: 'reserved', intentId: intentRef.recordId, sourceRef: request.sourceRef, target: request.expectedLatest, adopted: null });
      operations.set(request.operationId, intentRef.recordId);
      return { ok: true, value: { intentRef, mergeRef, state: 'prepared', target: request.expectedLatest } };
    }),
    saveRecoveryMerge: vi.fn<RecoveryHost['saveRecoveryMerge']>(async request => {
      events.push(`save:${request.phase}`); const current = records.get(request.mergeRef.recordId);
      if (!current || current.kind !== 'merge' || !current.adopted || !sameRef(current.ref, request.mergeRef)) return { ok: false, code: 'revision_conflict', message: 'another tab changed merge' };
      const digest = recoveryDigest(new Uint8Array(request.payload)), ref: RecoveryRecordRef = { recordId: current.ref.recordId, revision: current.ref.revision + 1, digest };
      records.set(ref.recordId, { ...current, adopted: current.adopted, metadata: request.metadata ?? {}, ref, state: request.phase, format: request.format, payload: request.payload.slice(0), payloadDigest: digest, payloadByteLength: request.payload.byteLength }); operations.set(request.operationId, ref.recordId);
      if (dropSaveReply) { dropSaveReply = false; throw new Error('RPC disconnected after durable write'); }
      return { ok: true, value: { mergeRef: ref, phase: request.phase } };
    }),
    releaseRecovery: vi.fn<RecoveryHost['releaseRecovery']>(async request => {
      const record = records.get(request.ref.recordId); if (record?.kind === 'intent') records.delete(record.mergeId); records.delete(request.ref.recordId);
      receipts.set(request.operationId, { operationId: request.operationId, recordId: request.ref.recordId, ref: request.ref, requestDigest: emptyDigest, action: request.action, completedAt: dates.updatedAt });
      return { ok: true, value: { releasedRecordId: request.ref.recordId, action: request.action } };
    }),
  };
  const check = () => { if (!live) throw new Error('old connection'); };
  const adapter: MergeSessionAdapter = {
    documentId: b.documentId, documentType: b.documentType, epoch: 'connection-test',
    frame: () => ({ scene: clonePoster(remote), bytes: {}, baseVersionIdx: 2, assertCurrent: check }),
    exportSource: async () => payload.slice(), admit: vi.fn(async () => {}), assertLive: check,
    notify: (text, blocked) => notices.push({ text, blocked }),
    persistAdoptedFormalDraft: vi.fn(async current => { current(); events.push('formal-draft'); }),
    commit: vi.fn(async (_scene, _bytes, receipt, current) => {
      current(); events.push('commit'); const record = records.get(receipt.mergeId);
      if (!record || record.kind !== 'merge' || record.state !== 'ready' || record.ref.revision !== receipt.revision || record.ref.digest !== receipt.payloadDigest) throw new Error('not ready');
      return { versionIdx: 3 };
    }),
  };
  const handoff: RecoveryHandoff = { sourceRef: source.ref, mergeRef: merge.ref, intentRef: intent.ref, adopted: r };
  return { host, adapter, handoff, records, events, notices, base, local, remote, source, r,
    controller: () => new PosterMergeController(host, adapter),
    loseReply: () => { dropSaveReply = true; }, corruptReadback: () => { corruptReadback = true; }, disconnect: () => { live = false; },
  };
}
function formalMatchHarness() {
  const h = harness();
  const payload = encodeRecovery({ source: { identity: { documentId: h.r.documentId, documentType: h.r.documentType }, baseVersionIdx: 1, savedScene: h.base }, scene: h.remote, undo: [], redo: [], migrationSource: [] }, {});
  const source = { ...h.source, ref: { ...h.source.ref, digest: recoveryDigest(payload) }, payload: Uint8Array.from(payload).buffer, payloadDigest: recoveryDigest(payload), payloadByteLength: payload.length, metadata: { previousMergeId: 'previous' } };
  h.records.set('source-1', source);
  for (const id of ['intent-1', 'merge-1']) { const record = h.records.get(id)!; if (record.kind !== 'source') h.records.set(id, { ...record, sourceRef: source.ref }); }
  h.records.set('previous', { ...(h.records.get('merge-1') as RecoveryMergeRecord), adopted: h.r, metadata: {}, format: MERGE_FORMAT, ref: { recordId: 'previous', revision: 8, digest: emptyDigest }, state: 'unknown', attempt: { attemptId: 'lost', snapshotDigest: h.r.snapshotDigest, snapshotByteLength: h.r.snapshotByteLength, base: source.base, submittedAt: dates.createdAt } });
  return { ...h, source, handoff: { ...h.handoff, sourceRef: source.ref } };
}
function formalSessionHarness() {
  const h = formalMatchHarness(), unused = async (): Promise<never> => { throw new Error('unused'); };
  const oldDraft = { baseVersionIdx: 1, format: 'unidocs.poster.draft/v4', bytes: Uint8Array.from(encodeDraft({ version: 4, scene: h.local, savedScene: h.base, undo: [h.base], redo: [], dirty: true, migrationSource: [] }, {})).buffer, state: { dirty: true }, updatedAt: dates.updatedAt };
  const drafts = new Map<number, typeof oldDraft>([[1, structuredClone(oldDraft)]]);
  const host = { ...h.host, readBlob: unused, storeBlob: unused, commitVersion: vi.fn(async () => { throw new Error('Acknowledgement must not submit a version'); }),
    saveDraft: vi.fn(async (request: Parameters<HostImplementation['saveDraft']>[0]) => {
      const metadata = request.state, dirty = !!metadata && typeof metadata === 'object' && 'dirty' in metadata && metadata.dirty === true;
      h.events.push('draft-write'); drafts.set(request.baseVersionIdx, structuredClone({ ...request, state: { dirty }, updatedAt: dates.updatedAt })); return { updatedAt: dates.updatedAt };
    }),
    loadDraft: vi.fn(async () => { h.events.push('draft-read'); return structuredClone(drafts.get(h.r.versionIdx) ?? oldDraft); }),
    listDrafts: async () => [], download: unused, composeComment: unused, selectThread: unused, listThreads: unused, getThread: unused, createThread: unused, appendComment: unused } as unknown as HostImplementation & RecoveryHost;
  const options = { host, scene: h.remote, baseVersionIdx: h.r.versionIdx, sourceIdentity: { documentId: h.r.documentId, documentType: h.r.documentType }, recoverySupported: true };
  const context = { readOnly: false, document: options.sourceIdentity, viewVersion: { versionIdx: h.r.versionIdx, documentContractIdx: 0 } } as ViewContext;
  return { ...h, host, drafts, oldDraft, options, context, session: new PosterSession(options) };
}
describe('merge controller with real pure kernel and durable transport boundary', () => {
  it('pins and reads back B/L before querying or preparing the new authoritative context', async () => {
    const h = harness(); h.adapter.frame = () => ({ scene: h.local, bytes: {}, baseVersionIdx: 1, assertCurrent: h.adapter.assertLive });
    const query = vi.mocked(h.host.queryRecoveryLatest).getMockImplementation()!;
    vi.mocked(h.host.queryRecoveryLatest).mockImplementation(async request => { h.events.push('latest'); return query(request); });
    const controller = h.controller(); await controller.begin();
    expect(h.events).toEqual(['retain', 'load:source-3', 'latest', 'prepare']);
    expect(controller.phase).toBe('prepared'); expect(controller.busy).toBe(false); expect(h.adapter.commit).not.toHaveBeenCalled();
    expect(controller.backupSource()).toEqual(new Uint8Array(h.source.payload));
  });
  it.each(['retain', 'prepare'] as const)('reconciles an unresolved %s operation after both reply and first lookup are lost without replay', async lost => {
    const h = harness(); h.adapter.frame = () => ({ scene: h.local, bytes: {}, baseVersionIdx: 1, assertCurrent: h.adapter.assertLive });
    const load = vi.mocked(h.host.loadRecovery).getMockImplementation()!; let failLookup = true;
    vi.mocked(h.host.loadRecovery).mockImplementation(async request => { if (request.operationId && failLookup) { failLookup = false; throw new Error('lookup disconnected'); } return load(request); });
    if (lost === 'retain') {
      const retain = vi.mocked(h.host.retainRecovery).getMockImplementation()!;
      vi.mocked(h.host.retainRecovery).mockImplementation(async request => { await retain(request); throw new Error('retain reply disconnected'); });
    } else {
      const prepare = vi.mocked(h.host.prepareRecoveryReopen).getMockImplementation()!;
      vi.mocked(h.host.prepareRecoveryReopen).mockImplementation(async request => { await prepare(request); throw new Error('prepare reply disconnected'); });
    }
    const controller = h.controller(); await expect(controller.begin()).rejects.toThrow('lookup disconnected');
    expect(controller.phase).toBe('failed'); expect(controller.backupSource()).toEqual(new Uint8Array(h.source.payload));
    expect(h.notices.at(-1)?.blocked).toBe(true); await controller.reopen();
    expect(controller.phase).toBe('prepared'); expect(controller.busy).toBe(false);
    expect(h.host.retainRecovery).toHaveBeenCalledTimes(1); expect(h.host.prepareRecoveryReopen).toHaveBeenCalledTimes(1);
    expect(h.adapter.commit).not.toHaveBeenCalled();
  });
  it('reconciles a lost cancel by receipt and preserves the source without creating a second intent', async () => {
    const h = harness(); h.adapter.frame = () => ({ scene: h.local, bytes: {}, baseVersionIdx: 1, assertCurrent: h.adapter.assertLive });
    const controller = h.controller(); await controller.begin();
    const release = vi.mocked(h.host.releaseRecovery).getMockImplementation()!, load = vi.mocked(h.host.loadRecovery).getMockImplementation()!; let failLookup = true;
    vi.mocked(h.host.releaseRecovery).mockImplementation(async request => { await release(request); throw new Error('cancel reply disconnected'); });
    vi.mocked(h.host.loadRecovery).mockImplementation(async request => { if (request.operationId && failLookup) { failLookup = false; throw new Error('lookup disconnected'); } return load(request); });
    await expect(controller.cancelPrepared()).rejects.toThrow('lookup disconnected');
    expect(controller.canCancel).toBe(true); await expect(controller.reopen()).rejects.toThrow('不能');
    await controller.cancelPrepared(); expect(controller.phase).toBe('complete'); expect(controller.busy).toBe(false);
    expect(h.host.releaseRecovery).toHaveBeenCalledTimes(1); expect(h.host.prepareRecoveryReopen).toHaveBeenCalledTimes(1);
    expect(h.records.get('source-3')).toMatchObject({ kind: 'source' }); expect(h.notices.at(-1)?.blocked).toBe(false);
  });
  it('requires complete review/readback, confirmed review/readback and ready/readback before commit', async () => {
    const h = harness(), controller = h.controller(); await controller.resume(h.handoff, h.r);
    expect(controller.canConfirm).toBe(true); expect(h.adapter.commit).not.toHaveBeenCalled();
    h.events.length = 0; await controller.confirm();
    expect(h.events).toEqual(['save:review', 'load:merge-1', 'save:ready', 'load:merge-1', 'commit']);
    const receipt = vi.mocked(h.adapter.commit).mock.calls[0][2]; expect(receipt.revision).toBe(4);
    const record = h.records.get('merge-1') as RecoveryMergeRecord, decoded = decodeMergeEnvelope(new Uint8Array(record.payload));
    expect(decoded.envelope.choiceRevision).toBe(0); expect(decoded.envelope.confirmation?.candidateDigest).toBe(decoded.envelope.candidate?.digest);
    expect(controller.phase).toBe('complete'); expect(h.notices.at(-1)?.blocked).toBe(false); expect(h.host.releaseRecovery).not.toHaveBeenCalled();
  });
  it('rejects late choice admission without borrowing the newer persistent ref', async () => {
    const h = harness(true), controller = h.controller(); await controller.resume(h.handoff, h.r);
    const id = controller.conflicts[0].id, gate = deferred(); let waiting = false;
    vi.mocked(h.adapter.admit).mockImplementation(async scene => { if (scene.pages['page-1'].name === '我的修改') { waiting = true; await gate.promise; } });
    const old = controller.choose(id, 'local'); const rejected = expect(old).rejects.toThrow('旧结果'); await vi.waitFor(() => expect(waiting).toBe(true));
    await controller.choose(id, 'remote'); const before = (h.records.get('merge-1') as RecoveryMergeRecord).ref;
    gate.release(); await rejected;
    expect((h.records.get('merge-1') as RecoveryMergeRecord).ref).toEqual(before); expect(controller.choices[id]).toBe('remote');
    expect(h.adapter.commit).not.toHaveBeenCalled();
  });
  it('recovers a lost save reply through operation lookup without resubmitting', async () => {
    const h = harness(), controller = h.controller(); h.loseReply(); await controller.resume(h.handoff, h.r);
    expect(controller.canConfirm).toBe(true); expect(h.host.saveRecoveryMerge).toHaveBeenCalledTimes(1);
    expect(vi.mocked(h.host.loadRecovery).mock.calls.some(([request]) => 'operationId' in request)).toBe(true);
  });
  it('blocks confirmation on readback corruption while preserving source and full merge bytes', async () => {
    const h = harness(), controller = h.controller(); h.corruptReadback(); await expect(controller.resume(h.handoff, h.r)).rejects.toThrow('回读');
    expect(controller.canConfirm).toBe(false); expect(controller.backupSource()).toEqual(new Uint8Array(h.source.payload));
    expect(controller.backupMerge().length).toBeGreaterThan(0); expect(h.adapter.commit).not.toHaveBeenCalled(); expect(h.host.releaseRecovery).not.toHaveBeenCalled();
  });
  it.each(['intent-1', 'source-1', 'merge-1'])('retries an adopted %s read through the original handoff without replacing B/L by R', async failedId => {
    const h = harness(), unused = async (): Promise<never> => { throw new Error('unused'); };
    const host = { ...h.host, readBlob: unused, storeBlob: unused, commitVersion: unused, saveDraft: vi.fn(async () => ({ updatedAt: dates.updatedAt })), loadDraft: vi.fn(async () => null), listDrafts: async () => [], download: unused, composeComment: unused, selectThread: unused, listThreads: unused, getThread: unused, createThread: unused, appendComment: unused } as unknown as HostImplementation;
    const load = vi.mocked(h.host.loadRecovery).getMockImplementation()!; let failRead = true;
    vi.mocked(h.host.loadRecovery).mockImplementation(async request => { if (request.recordId === failedId && failRead) { failRead = false; throw new Error('temporary read failure'); } return load(request); });
    const session = new PosterSession({ host, scene: h.remote, baseVersionIdx: 2, sourceIdentity: { documentId: h.r.documentId, documentType: h.r.documentType }, recoverySupported: true });
    try {
      const context = { readOnly: false, document: { documentId: h.r.documentId, documentType: h.r.documentType }, viewVersion: { versionIdx: 2, documentContractIdx: 0 } } as ViewContext;
      await expect(session.resumeRecoveryMerge(h.handoff, h.remote as unknown as PosterSnapshot, context)).rejects.toThrow('temporary');
      const controller = session.recoveryController!, exportSource = vi.spyOn(session, 'exportRecovery');
      expect(controller.phase).toBe('failed'); expect(session.recoveryBlocked).toBe(true);
      if (failedId === 'merge-1') { expect(controller.backupSource()).toEqual(new Uint8Array(h.source.payload)); expect(renderToStaticMarkup(createElement(MergePanel, { session, host }))).toContain('下载源恢复包'); }
      await expect(session.prepareForAgent()).rejects.toThrow('合并恢复');
      await controller.reopen();
      expect(session.recoveryController).toBe(controller); expect(controller.phase).toBe('review'); expect(session.recoveryBlocked).toBe(true);
      expect(controller.reviewPreview()?.scene.pages['page-1']).toMatchObject({ name: '我的修改', background: '#112233' });
      expect(controller.backupSource()).toEqual(new Uint8Array(h.source.payload)); expect(decodeRecovery(controller.backupSource()).content.undo).toEqual([h.base]);
      const envelope = decodeMergeEnvelope(controller.backupMerge()).envelope; expect(envelope.sourceRef).toEqual(h.source.ref); expect(envelope.base.versionIdx).toBe(1); expect(envelope.remote.versionIdx).toBe(2);
      expect(exportSource).not.toHaveBeenCalled(); expect(h.host.retainRecovery).not.toHaveBeenCalled(); expect(h.host.prepareRecoveryReopen).not.toHaveBeenCalled(); expect(h.host.releaseRecovery).not.toHaveBeenCalled();
    } finally { session.dispose(); }
  });
  it('recovers unread frozen M before creating a successor and never falls back to original L or R-only', async () => {
    const h = harness(), first = h.controller(); await first.resume(h.handoff, h.r);
    vi.mocked(h.adapter.commit).mockRejectedValue(new Error('Platform response lost')); await expect(first.confirm()).rejects.toThrow('lost');
    const saved = h.records.get('merge-1') as Exclude<RecoveryMergeRecord, { state: 'reserved' }>;
    h.records.set('merge-1', { ...saved, state: 'unknown', attempt: { attemptId: 'attempt-1', base: h.r, snapshotDigest: h.r.snapshotDigest, snapshotByteLength: h.r.snapshotByteLength, submittedAt: dates.createdAt } });
    const load = vi.mocked(h.host.loadRecovery).getMockImplementation()!; let failRead = true;
    vi.mocked(h.host.loadRecovery).mockImplementation(async request => { if (request.recordId === 'merge-1' && failRead) { failRead = false; throw new Error('temporary frozen read failure'); } return load(request); });
    const next = new PosterMergeController(h.host, { ...h.adapter, epoch: 'new-connection', exportSource: vi.fn(async () => { throw new Error('R-only fallback is forbidden'); }) });
    await expect(next.resume({ ...h.handoff, mergeRef: saved.ref }, h.r)).rejects.toThrow('temporary');
    expect(next.backupSource()).toEqual(new Uint8Array(h.source.payload)); await next.reopen();
    expect(next.phase).toBe('unknown'); expect(next.canConfirm).toBe(false); expect(h.host.retainRecovery).not.toHaveBeenCalled(); expect(h.host.prepareRecoveryReopen).not.toHaveBeenCalled();
    expect(decodeMergeEnvelope(next.backupMerge()).envelope.confirmation).not.toBeNull();
    await next.reopen();
    const retained = vi.mocked(h.host.retainRecovery).mock.calls[0][0], decoded = decodeRecovery(new Uint8Array(retained.payload));
    expect(retained.metadata).toEqual({ previousMergeId: 'merge-1' }); expect(retained.declaredBaseVersionIdx).toBe(2);
    expect(decoded.content.source.savedScene).toEqual(h.remote); expect(decoded.content.scene.pages['page-1']).toMatchObject({ name: '我的修改', background: '#112233' });
    expect(h.adapter.commit).toHaveBeenCalledTimes(1); expect(h.host.releaseRecovery).not.toHaveBeenCalled();
  });
  it('keeps an unknown formal commit frozen and never automatically retries or releases', async () => {
    const h = harness(), controller = h.controller(); await controller.resume(h.handoff, h.r);
    vi.mocked(h.adapter.commit).mockRejectedValue(new Error('Platform response lost'));
    await expect(controller.confirm()).rejects.toThrow('lost'); expect(controller.phase).toBe('unknown');
    await expect(controller.confirm()).rejects.toThrow('尚未'); expect(h.adapter.commit).toHaveBeenCalledTimes(1);
    expect(h.notices.at(-1)).toEqual({ text: '提交结果尚未确认', blocked: true }); expect(h.host.releaseRecovery).not.toHaveBeenCalled();
    expect(decodeMergeEnvelope(controller.backupMerge()).envelope.confirmation).not.toBeNull();
  });
  it('reopens confirmed M as new L against attempted R0, including after a fresh unknown session', async () => {
    const h = harness(), controller = h.controller(); await controller.resume(h.handoff, h.r);
    vi.mocked(h.adapter.commit).mockRejectedValue(new Error('Platform response lost')); await expect(controller.confirm()).rejects.toThrow('lost');
    const current = h.records.get('merge-1') as Exclude<RecoveryMergeRecord, { state: 'reserved' }>;
    h.records.set('merge-1', { ...current, state: 'unknown', attempt: { attemptId: 'attempt-1', base: h.r, snapshotDigest: h.r.snapshotDigest, snapshotByteLength: h.r.snapshotByteLength, submittedAt: dates.createdAt } });
    const next = new PosterMergeController(h.host, { ...h.adapter, epoch: 'new-connection' }); await next.resume({ ...h.handoff, mergeRef: current.ref }, h.r);
    expect(next.phase).toBe('unknown'); expect(next.canConfirm).toBe(false); await next.reopen();
    const request = vi.mocked(h.host.retainRecovery).mock.calls[0][0], decoded = decodeRecovery(new Uint8Array(request.payload));
    expect(request.declaredBaseVersionIdx).toBe(2); expect(request.metadata).toEqual({ previousMergeId: 'merge-1' });
    expect(decoded.content.source).toMatchObject({ baseVersionIdx: 2, savedScene: h.remote });
    expect(decoded.content.scene.pages['page-1']).toMatchObject({ name: '我的修改', background: '#112233' });
    expect(decoded.content.undo).toEqual([]); expect(h.adapter.commit).toHaveBeenCalledTimes(1); expect(h.host.releaseRecovery).not.toHaveBeenCalled();
    await next.cancelPrepared(); expect(next.phase).toBe('unknown'); expect(h.notices.at(-1)?.blocked).toBe(true);
    await next.reopen(); expect(h.host.retainRecovery).toHaveBeenCalledTimes(1); expect(h.host.prepareRecoveryReopen).toHaveBeenCalledTimes(2);
  });
  it('rejects late retention replies after disconnect before querying a new formal version', async () => {
    const h = harness(); h.adapter.frame = () => ({ scene: h.local, bytes: {}, baseVersionIdx: 1, assertCurrent: h.adapter.assertLive });
    const retain = vi.mocked(h.host.retainRecovery).getMockImplementation()!;
    vi.mocked(h.host.retainRecovery).mockImplementation(async request => { const result = await retain(request); h.disconnect(); return result; });
    const controller = h.controller(); await expect(controller.begin()).rejects.toThrow('old connection');
    expect(h.host.queryRecoveryLatest).not.toHaveBeenCalled(); expect(h.host.prepareRecoveryReopen).not.toHaveBeenCalled();
    expect(controller.backupSource()).toEqual(new Uint8Array(h.source.payload)); expect(h.notices.at(-1)?.blocked).toBe(true);
  });
  it.each(['review', 'ready'] as const)('revalidates persisted %s choices in a new epoch without restoring its old confirmation capability', async state => {
    const h = harness(true), first = h.controller(); await first.resume(h.handoff, h.r); await first.choose(first.conflicts[0].id, 'local');
    if (state === 'ready') await first.confirm();
    const current = h.records.get('merge-1') as Exclude<RecoveryMergeRecord, { state: 'reserved' }>, before = decodeMergeEnvelope(new Uint8Array(current.payload));
    const commits = vi.mocked(h.adapter.commit).mock.calls.length, writes = vi.mocked(h.host.saveRecoveryMerge).mock.calls.length;
    first.dispose(); const next = new PosterMergeController(h.host, { ...h.adapter, epoch: 'new-connection' });
    await next.resume({ ...h.handoff, mergeRef: current.ref }, h.r);
    const after = decodeMergeEnvelope(next.backupMerge());
    expect(next.choices).toEqual(before.envelope.choices); expect(next.canConfirm).toBe(true); expect(next.phase).toBe('review');
    expect(after.envelope.choiceRevision).toBe(before.envelope.choiceRevision); expect(after.envelope.confirmation).toBeNull();
    expect(after.envelope.candidate?.scene).toEqual(before.envelope.candidate?.scene);
    expect(after.envelope.candidate?.resourceBindings).toEqual(before.envelope.candidate?.resourceBindings);
    expect(after.bytes).toEqual(before.bytes);
    for (const key of ['planDigest', 'basisDigest', 'generation'] as const) expect(after.envelope[key]).not.toBe(before.envelope[key]);
    expect(after.envelope.candidate?.digest).not.toBe(before.envelope.candidate?.digest);
    expect(h.host.saveRecoveryMerge).toHaveBeenCalledTimes(writes + 1); expect(h.adapter.commit).toHaveBeenCalledTimes(commits);
    const persisted = h.records.get('merge-1') as Exclude<RecoveryMergeRecord, { state: 'reserved' }>;
    expect(persisted.state).toBe('review'); expect(new Uint8Array(persisted.payload)).toEqual(next.backupMerge());
    expect(persisted.ref.revision).toBe(current.ref.revision + 1); expect(next.backupSource()).toEqual(new Uint8Array(h.source.payload));
    const wrong = h.controller(); await expect(wrong.resume(h.handoff, { ...h.r, versionIdx: 99 })).rejects.toThrow('目标');
  });
  it.each(['algorithm', 'policy', 'conflict'] as const)('retains the original archive instead of replaying mismatched persisted %s choices', async mismatch => {
    const h = harness(true), first = h.controller(); await first.resume(h.handoff, h.r); await first.choose(first.conflicts[0].id, 'local');
    const current = h.records.get('merge-1') as Exclude<RecoveryMergeRecord, { state: 'reserved' }>, decoded = decodeMergeEnvelope(new Uint8Array(current.payload));
    if (mismatch === 'algorithm') decoded.envelope.algorithmVersion = 'unsupported-algorithm';
    else if (mismatch === 'policy') decoded.envelope.policyVersion = 'unsupported-policy';
    else {
      const id = `m6-${'f'.repeat(64)}`;
      decoded.envelope.conflicts = decoded.envelope.conflicts.map(conflict => ({ ...conflict, id })); decoded.envelope.choices = { [id]: 'local' };
    }
    const payload = encodeMergeEnvelope(decoded.envelope, decoded.bytes), ref = { ...current.ref, digest: recoveryDigest(payload) };
    h.records.set('merge-1', { ...current, ref, payload: Uint8Array.from(payload).buffer, payloadDigest: ref.digest, payloadByteLength: payload.length });
    const writes = vi.mocked(h.host.saveRecoveryMerge).mock.calls.length, next = new PosterMergeController(h.host, { ...h.adapter, epoch: 'new-connection' });
    await expect(next.resume({ ...h.handoff, mergeRef: ref }, h.r)).rejects.toThrow('持久合并选择');
    expect(next.canConfirm).toBe(false); expect(next.backupMerge()).toEqual(payload); expect(next.backupSource()).toEqual(new Uint8Array(h.source.payload));
    expect(h.host.saveRecoveryMerge).toHaveBeenCalledTimes(writes); expect(h.adapter.commit).not.toHaveBeenCalled();
  });
  it.each([false, true])('reopens and re-reviews a dynamic order choice after structural selection (complete=%s)', async complete => {
    const h = harness(true, (base, local, remote) => {
      for (const scene of [base, local, remote]) {
        scene.elements = Object.fromEntries(['a', 'b', 'c', 'd'].map(name => [name, { ...elementBaseV4(name, 100, 100), type: 'shape' as const, kind: 'rect' as const, fill: '#112233', stroke: '#000000', strokeWidth: 0, cornerRadius: 0 }]));
        scene.pages['page-1'].childIds = ['a', 'b', 'c', 'd'];
      }
      delete local.elements.d; local.pages['page-1'].childIds = ['b', 'a', 'c'];
      remote.elements.d.opacity = 0.5; remote.pages['page-1'].childIds = ['a', 'c', 'b', 'd'];
    });
    const first = h.controller(); await first.resume(h.handoff, h.r);
    const initialOrder = first.conflicts.find(row => row.kind === 'order')!, structure = first.conflicts.find(row => row.kind === 'delete-modify')!;
    await first.choose(structure.id, 'local');
    const order = first.conflicts.find(row => row.kind === 'order')!, pageName = first.conflicts.find(row => row.target === 'pages.page-1' && row.fields.includes('name'))!;
    expect(order.id).not.toBe(initialOrder.id); await first.choose(order.id, 'remote');
    if (complete) await first.choose(pageName.id, 'local');
    const current = h.records.get('merge-1') as Exclude<RecoveryMergeRecord, { state: 'reserved' }>, before = decodeMergeEnvelope(first.backupMerge());
    first.dispose(); const next = new PosterMergeController(h.host, { ...h.adapter, epoch: 'dynamic-order-reopen' });
    await next.resume({ ...h.handoff, mergeRef: current.ref }, h.r);
    const after = decodeMergeEnvelope(next.backupMerge());
    expect(after.envelope.choices).toEqual(before.envelope.choices); expect(after.envelope.choiceRevision).toBe(before.envelope.choiceRevision);
    expect(after.envelope.conflicts).toEqual(before.envelope.conflicts); expect(next.conflicts).toContainEqual(order);
    expect(next.conflicts.some(row => row.id === initialOrder.id)).toBe(false); expect(next.canConfirm).toBe(complete);
    expect(after.envelope.candidate?.scene).toEqual(before.envelope.candidate?.scene); expect(after.envelope.confirmation).toBeNull();
    const markup = renderToStaticMarkup(createElement(MergePanel, { session: { recoveryController: next, completedRecoveries: [], status: 'fixture' } as unknown as PosterSession, host: h.host as unknown as HostImplementation }));
    expect(markup).toContain(`data-merge-conflict="${order.id}"`); expect(markup).toContain('pages.page-1.childIds');
    if (!complete) await next.choose(pageName.id, 'local');
    await next.choose(order.id, 'base');
    const changed = decodeMergeEnvelope(next.backupMerge());
    expect(next.canConfirm).toBe(true); expect(changed.envelope.candidate!.scene.pages['page-1'].childIds).toEqual(['a', 'b', 'c']);
    expect(changed.envelope.choices[order.id]).toBe('base'); expect(h.adapter.commit).not.toHaveBeenCalled();
    const saved = h.records.get('merge-1') as Exclude<RecoveryMergeRecord, { state: 'reserved' }>;
    expect(new Uint8Array(saved.payload)).toEqual(next.backupMerge()); expect(next.backupSource()).toEqual(new Uint8Array(h.source.payload));
  });
  it('persists explicit same-content acknowledgement and does not replay a formal commit', async () => {
    const h = formalMatchHarness();
    // A previous attempt produced exactly R, while this recovery has L=R and
    // B=the attempted base. Its lineage remains unknown after acknowledgement.
    const controller = h.controller(); await controller.resume(h.handoff, h.r); expect(controller.formalMatch).toBe(true);
    expect(h.notices.at(-1)?.blocked).toBe(true); await controller.confirm();
    const envelope = decodeMergeEnvelope(new Uint8Array((h.records.get('merge-1') as RecoveryMergeRecord).payload)).envelope;
    expect(envelope.reconciliation).toMatchObject({ previousMergeId: 'previous', acknowledged: true, attemptDigest: h.r.snapshotDigest });
    const writes = vi.mocked(h.host.saveRecoveryMerge).mock.calls.map(([request]) => request);
    expect(writes.filter(request => request.phase === 'review').every(request => !request.metadata)).toBe(true);
    expect(writes.at(-1)?.metadata).toMatchObject({ reconciliation: { previousMergeId: 'previous', acknowledged: true } });
    expect(h.adapter.commit).not.toHaveBeenCalled(); expect(h.records.get('previous')).toMatchObject({ state: 'unknown' });
    expect(h.adapter.persistAdoptedFormalDraft).toHaveBeenCalledOnce(); expect(h.events.indexOf('formal-draft')).toBeLessThan(h.events.indexOf('save:ready'));
    expect(h.notices.at(-1)).toEqual({ text: '该内容已在正式版本中，原提交来源仍未确认', blocked: false });
  });
  it('persists and reads back the adopted formal draft before releasing acknowledgement gates', async () => {
    const h = formalSessionHarness(), previous = structuredClone(h.records.get('previous'));
    let reopened: PosterSession | undefined;
    try {
      await h.session.resumeRecoveryMerge(h.handoff, h.remote as unknown as PosterSnapshot, h.context);
      const source = h.session.recoveryController!.backupSource();
      await h.session.recoveryController!.confirm();
      expect(h.host.saveDraft).toHaveBeenCalledOnce(); expect(h.host.loadDraft).toHaveBeenCalledOnce();
      const write = h.events.indexOf('draft-write'), read = h.events.indexOf('draft-read'), ready = h.events.indexOf('save:ready');
      expect(write).toBeGreaterThan(-1); expect(read).toBeGreaterThan(write); expect(ready).toBeGreaterThan(read);
      const saved = h.drafts.get(h.r.versionIdx)!;
      expect(saved).toMatchObject({ baseVersionIdx: h.r.versionIdx, format: 'unidocs.poster.draft/v4', state: { dirty: false } });
      expect(decodeDraft(new Uint8Array(saved.bytes)).state).toMatchObject({ scene: h.remote, savedScene: h.remote, dirty: false, undo: [], redo: [], migrationSource: [] });
      expect(h.drafts.get(1)).toEqual(h.oldDraft); expect(h.records.get('previous')).toEqual(previous);
      expect(h.session.recoveryController!.backupSource()).toEqual(source); expect(h.host.commitVersion).not.toHaveBeenCalled();
      expect(h.session.recoveryBlocked).toBe(false); expect(h.session.canUndo).toBe(false); expect(h.session.canRedo).toBe(false);
      reopened = new PosterSession(h.options); await reopened.restoreDraft();
      expect(reopened.scene).toEqual(h.remote); expect(reopened.baseVersionIdx).toBe(h.r.versionIdx); expect(reopened.conflict).toBe(false); expect(reopened.dirty).toBe(false);
    } finally { h.session.dispose(); reopened?.dispose(); }
  });
  it.each(['write', 'read', 'bytes'] as const)('keeps acknowledgement blocked and retries the same source after ordinary draft %s failure', async failure => {
    const h = formalSessionHarness(), previous = structuredClone(h.records.get('previous'));
    const save = vi.mocked(h.host.saveDraft).getMockImplementation()!, load = vi.mocked(h.host.loadDraft).getMockImplementation()!;
    let failing = true;
    vi.mocked(h.host.saveDraft).mockImplementation(async request => { if (failing && failure === 'write') throw new Error('draft write unavailable'); return save(request); });
    vi.mocked(h.host.loadDraft).mockImplementation(async request => {
      if (failing && failure === 'read') throw new Error('draft read unavailable');
      const draft = await load(request);
      if (failing && failure === 'bytes' && draft) new Uint8Array(draft.bytes)[0] ^= 1;
      return draft;
    });
    try {
      await h.session.resumeRecoveryMerge(h.handoff, h.remote as unknown as PosterSnapshot, h.context);
      const controller = h.session.recoveryController!, source = controller.backupSource(), candidate = controller.reviewPreview();
      for (let attempt = 0; attempt < 5; attempt++) {
        await expect(controller.confirm()).rejects.toThrow(failure === 'bytes' ? '回读' : 'unavailable');
        expect(controller.phase).toBe('failed'); expect(h.session.recoveryBlocked).toBe(true); expect(h.session.scene).toEqual(h.remote);
        expect(h.events).not.toContain('save:ready'); expect(h.host.commitVersion).not.toHaveBeenCalled();
        expect(controller.backupSource()).toEqual(source); expect(h.records.get('previous')).toEqual(previous); expect(h.drafts.get(1)).toEqual(h.oldDraft);
        await expect(h.session.prepareForAgent()).rejects.toThrow('合并恢复');
        await controller.reopen(); expect(controller.phase).toBe('review'); expect(controller.canConfirm).toBe(true); expect(controller.reviewPreview()).toEqual(candidate);
      }
      expect(h.host.retainRecovery).not.toHaveBeenCalled(); expect(h.host.prepareRecoveryReopen).not.toHaveBeenCalled();
      expect([...h.records.values()].filter(row => row.kind === 'source')).toHaveLength(1);
      failing = false; await controller.confirm(); expect(controller.phase).toBe('complete'); expect(h.session.recoveryBlocked).toBe(false);
      expect(h.records.get('previous')).toEqual(previous); expect(h.host.commitVersion).not.toHaveBeenCalled();
    } finally { h.session.dispose(); }
  });
  it.each(['write', 'read'] as const)('does not release acknowledgement gates when the connection closes during ordinary draft %s', async boundary => {
    const h = formalSessionHarness(), gate = deferred(), reached = deferred(), previous = structuredClone(h.records.get('previous'));
    const operation = boundary === 'write' ? vi.mocked(h.host.saveDraft) : vi.mocked(h.host.loadDraft);
    if (boundary === 'write') {
      const save = vi.mocked(h.host.saveDraft).getMockImplementation()!;
      vi.mocked(h.host.saveDraft).mockImplementation(async request => { reached.release(); await gate.promise; return save(request); });
    } else {
      const load = vi.mocked(h.host.loadDraft).getMockImplementation()!;
      vi.mocked(h.host.loadDraft).mockImplementation(async request => { reached.release(); await gate.promise; return load(request); });
    }
    try {
      await h.session.resumeRecoveryMerge(h.handoff, h.remote as unknown as PosterSnapshot, h.context);
      const controller = h.session.recoveryController!, source = controller.backupSource(), pending = controller.confirm();
      const rejected = expect(pending).rejects.toThrow(/关闭/);
      await reached.promise; expect(operation).toHaveBeenCalledOnce(); h.session.dispose(); gate.release(); await rejected;
      expect(h.events).not.toContain('save:ready'); expect(h.session.recoveryBlocked).toBe(true); expect(h.host.commitVersion).not.toHaveBeenCalled();
      expect(controller.backupSource()).toEqual(source); expect(h.records.get('previous')).toEqual(previous);
    } finally { gate.release(); h.session.dispose(); }
  });
  it('requires a new Host-controlled reopen when R advances during an ordinary draft acknowledgement retry', async () => {
    const h = formalMatchHarness(), previous = structuredClone(h.records.get('previous'));
    vi.mocked(h.adapter.persistAdoptedFormalDraft).mockRejectedValue(new Error('draft storage unavailable'));
    const controller = h.controller(); await controller.resume(h.handoff, h.r);
    await expect(controller.confirm()).rejects.toThrow('unavailable');
    const newer = clonePoster(h.remote); newer.pages['page-1'].name = 'newer remote'; const latest = identity(newer, 3);
    vi.mocked(h.host.queryRecoveryLatest).mockResolvedValue({ ok: true, value: { identity: latest, snapshotCbor: Uint8Array.from(encodeSValue(newer as unknown as SValue)).buffer } });
    await controller.reopen(); expect(controller.phase).toBe('prepared'); expect(controller.canConfirm).toBe(false);
    expect(h.host.retainRecovery).toHaveBeenCalledOnce(); expect(h.host.prepareRecoveryReopen).toHaveBeenCalledOnce();
    expect(vi.mocked(h.host.prepareRecoveryReopen).mock.calls[0][0].expectedLatest).toEqual(latest);
    const source = decodeRecovery(controller.backupSource()); expect(source.content.source).toMatchObject({ baseVersionIdx: 2 });
    expect(source.content.source.savedScene).toEqual(h.remote); expect(source.content.scene).toEqual(h.remote);
    expect(h.records.get('source-1')).toEqual(h.source); expect(h.records.get('previous')).toEqual(previous); expect(h.adapter.commit).not.toHaveBeenCalled();
    expect(h.notices.at(-1)?.blocked).toBe(true);
  });
  it('retries the same formal acknowledgement after the ordinary draft succeeded but ready persistence was rejected', async () => {
    const h = formalSessionHarness(), previous = structuredClone(h.records.get('previous'));
    const persist = vi.mocked(h.host.saveRecoveryMerge).getMockImplementation()!;
    let rejectReady = true;
    vi.mocked(h.host.saveRecoveryMerge).mockImplementation(async request => rejectReady && request.phase === 'ready'
      ? { ok: false, code: 'storage_failed', message: 'ready storage unavailable' } : persist(request));
    try {
      await h.session.resumeRecoveryMerge(h.handoff, h.remote as unknown as PosterSnapshot, h.context);
      const controller = h.session.recoveryController!, source = controller.backupSource();
      await expect(controller.confirm()).rejects.toThrow('ready storage unavailable');
      expect(h.host.saveDraft).toHaveBeenCalledOnce(); expect(h.host.loadDraft).toHaveBeenCalledOnce(); expect(h.session.recoveryBlocked).toBe(true);
      await controller.reopen(); expect(controller.phase).toBe('review'); expect(controller.formalMatch).toBe(true); expect(controller.canConfirm).toBe(true);
      expect(h.host.retainRecovery).not.toHaveBeenCalled(); expect(h.host.prepareRecoveryReopen).not.toHaveBeenCalled();
      expect(controller.backupSource()).toEqual(source); expect(h.records.get('previous')).toEqual(previous);
      rejectReady = false; await controller.confirm(); expect(controller.phase).toBe('complete'); expect(h.session.recoveryBlocked).toBe(false);
      expect(h.host.commitVersion).not.toHaveBeenCalled(); expect(h.records.get('previous')).toEqual(previous);
    } finally { h.session.dispose(); }
  });
  it.each([
    ['review', 'readback'], ['ready', 'readback'], ['review', 'write-reply'], ['ready', 'write-reply'],
  ] as const)('recovers the original formal %s operation after a lost %s without replaying writes', async (phase, boundary) => {
    const h = formalSessionHarness(), previous = structuredClone(h.records.get('previous'));
    const persist = vi.mocked(h.host.saveRecoveryMerge).getMockImplementation()!, load = vi.mocked(h.host.loadRecovery).getMockImplementation()!;
    let operationId: string | undefined, lostReadback = false, lookupFailures = 0, hostGateReleased = false;
    vi.mocked(h.host.saveRecoveryMerge).mockImplementation(async request => {
      if (hostGateReleased) return { ok: false, code: 'frozen', message: 'Host already released its handoff gate' };
      const result = await persist(request);
      if (request.phase === phase && decodeMergeEnvelope(new Uint8Array(request.payload)).envelope.confirmation) {
        operationId = request.operationId;
        if (boundary === 'write-reply') throw new Error('write reply disconnected');
      }
      return result;
    });
    vi.mocked(h.host.loadRecovery).mockImplementation(async request => {
      const result = await load(request);
      // The Host may already have released its own gate before the reply is
      // lost. It must reject any subsequent rewrite of review or ready.
      if (result.ok && result.value.record?.kind === 'merge' && result.value.record.state === 'ready') hostGateReleased = true;
      if (operationId && request.operationId === operationId) {
        h.events.push(`lookup:${phase}`);
        if (lookupFailures++ < (boundary === 'write-reply' ? 2 : 1)) throw new Error('operation lookup unavailable');
      } else if (operationId && request.recordId === 'merge-1' && boundary === 'readback' && !lostReadback) {
        lostReadback = true; throw new Error('readback reply disconnected');
      }
      return result;
    });
    let reopened: PosterSession | undefined;
    try {
      await h.session.resumeRecoveryMerge(h.handoff, h.remote as unknown as PosterSnapshot, h.context);
      const controller = h.session.recoveryController!, source = controller.backupSource();
      await expect(controller.confirm()).rejects.toThrow(boundary === 'write-reply' ? 'operation lookup unavailable' : 'readback reply disconnected');
      const persistedRef = structuredClone(h.records.get('merge-1')!.ref), writes = vi.mocked(h.host.saveRecoveryMerge).mock.calls.length;
      expect(h.session.recoveryBlocked).toBe(true); expect(controller.phase).toBe('failed');
      expect(hostGateReleased).toBe(phase === 'ready');
      await expect(controller.reopen()).rejects.toThrow('operation lookup unavailable');
      expect(h.session.recoveryBlocked).toBe(true); expect(controller.phase).toBe('failed');
      expect(h.host.saveRecoveryMerge).toHaveBeenCalledTimes(writes); expect(h.records.get('merge-1')!.ref).toEqual(persistedRef);
      const beforeRetry = h.events.length;
      await controller.reopen(); expect(controller.phase).toBe('complete'); expect(h.session.recoveryBlocked).toBe(false);
      const retryEvents = h.events.slice(beforeRetry);
      expect(retryEvents.indexOf('draft-read')).toBeGreaterThan(retryEvents.indexOf('draft-write'));
      if (phase === 'ready') {
        expect(retryEvents.indexOf('draft-read')).toBeLessThan(retryEvents.indexOf('lookup:ready'));
        expect(h.records.get('merge-1')!.ref).toEqual(persistedRef);
      } else {
        expect(retryEvents.indexOf('lookup:review')).toBeLessThan(retryEvents.indexOf('draft-write'));
        expect(retryEvents.indexOf('draft-read')).toBeLessThan(retryEvents.indexOf('save:ready'));
      }
      const requests = vi.mocked(h.host.saveRecoveryMerge).mock.calls.map(([request]) => request);
      expect(requests.map(request => request.phase)).toEqual(['review', 'review', 'ready']);
      expect(vi.mocked(h.host.loadRecovery).mock.calls.filter(([request]) => request.operationId).every(([request]) => request.operationId === operationId)).toBe(true);
      expect(controller.backupSource()).toEqual(source); expect(h.records.get('source-1')).toEqual(h.source); expect(h.records.get('previous')).toEqual(previous);
      expect(h.drafts.get(1)).toEqual(h.oldDraft); expect(h.host.retainRecovery).not.toHaveBeenCalled(); expect(h.host.prepareRecoveryReopen).not.toHaveBeenCalled(); expect(h.host.commitVersion).not.toHaveBeenCalled();
      reopened = new PosterSession(h.options); await reopened.restoreDraft();
      expect(reopened.scene).toEqual(h.remote); expect(reopened.dirty).toBe(false); expect(reopened.canUndo).toBe(false);
    } finally { h.session.dispose(); reopened?.dispose(); }
  });
  it.each(['review', 'ready'] as const)('reopens the original source against newer R while preserving an uncertain formal %s operation', async phase => {
    const h = formalSessionHarness(), previous = structuredClone(h.records.get('previous'));
    const persist = vi.mocked(h.host.saveRecoveryMerge).getMockImplementation()!, load = vi.mocked(h.host.loadRecovery).getMockImplementation()!;
    let persisted = false, newerR = false;
    vi.mocked(h.host.saveRecoveryMerge).mockImplementation(async request => {
      const result = await persist(request);
      if (request.phase === phase && decodeMergeEnvelope(new Uint8Array(request.payload)).envelope.confirmation) persisted = true;
      return result;
    });
    vi.mocked(h.host.loadRecovery).mockImplementation(async request => {
      if (persisted && (request.recordId === 'merge-1' || request.operationId)) {
        if (newerR) return { ok: false, code: 'latest_changed', message: 'Host cannot acknowledge the older ready version' };
        throw new Error('formal readback unavailable');
      }
      return load(request);
    });
    try {
      await h.session.resumeRecoveryMerge(h.handoff, h.remote as unknown as PosterSnapshot, h.context);
      const controller = h.session.recoveryController!, source = controller.backupSource();
      await expect(controller.confirm()).rejects.toThrow('formal readback unavailable');
      const uncertain = structuredClone(h.records.get('merge-1')), writes = vi.mocked(h.host.saveRecoveryMerge).mock.calls.length;
      const remote = clonePoster(h.remote); remote.pages['page-1'].name = 'newer formal version'; const latest = identity(remote, 3);
      newerR = true;
      vi.mocked(h.host.queryRecoveryLatest).mockRejectedValueOnce(new Error('latest query unavailable')).mockResolvedValue({ ok: true, value: { identity: latest, snapshotCbor: Uint8Array.from(encodeSValue(remote as unknown as SValue)).buffer } });
      await expect(controller.reopen()).rejects.toThrow('latest query unavailable');
      expect(h.session.recoveryBlocked).toBe(true); expect(h.host.prepareRecoveryReopen).not.toHaveBeenCalled();
      await controller.reopen(); expect(controller.phase).toBe('prepared'); expect(controller.canConfirm).toBe(false); expect(h.session.recoveryBlocked).toBe(true);
      expect(vi.mocked(h.host.prepareRecoveryReopen).mock.calls[0][0]).toMatchObject({ sourceRef: h.source.ref, expectedLatest: latest });
      expect(h.host.retainRecovery).not.toHaveBeenCalled(); expect(h.host.commitVersion).not.toHaveBeenCalled(); expect(h.host.saveRecoveryMerge).toHaveBeenCalledTimes(writes);
      expect(controller.backupSource()).toEqual(source); expect(h.records.get('source-1')).toEqual(h.source); expect(h.records.get('previous')).toEqual(previous); expect(h.records.get('merge-1')).toEqual(uncertain);
      await controller.cancelPrepared(); expect(controller.phase).toBe('failed'); expect(h.session.recoveryBlocked).toBe(true);
      await controller.reopen(); expect(controller.phase).toBe('prepared'); expect(h.host.prepareRecoveryReopen).toHaveBeenCalledTimes(2);
      expect(h.host.retainRecovery).not.toHaveBeenCalled(); expect(h.host.saveRecoveryMerge).toHaveBeenCalledTimes(writes); expect(h.records.get('merge-1')).toEqual(uncertain);
    } finally { h.session.dispose(); }
  });
  it.each([false, true])('integrates with session: receipt commit, only R in Undo, and Agent/edit gates (draft failure=%s)', async failDraft => {
    const h = harness(), unused = async (): Promise<never> => { throw new Error('unused'); };
    const host = { ...h.host, readBlob: unused, storeBlob: unused, commitVersion: vi.fn(async () => ({ versionIdx: 3 })), saveDraft: vi.fn(async () => ({ updatedAt: new Date().toISOString() })), loadDraft: vi.fn(async () => null), listDrafts: async () => [], download: unused, composeComment: unused, selectThread: unused, listThreads: unused, getThread: unused, createThread: unused, appendComment: unused } as unknown as HostImplementation;
    if (failDraft) vi.mocked(host.saveDraft).mockRejectedValue(new Error('local draft unavailable'));
    const session = new PosterSession({ host, scene: h.remote, baseVersionIdx: 2, sourceIdentity: { documentId: h.r.documentId, documentType: h.r.documentType }, recoverySupported: true });
    try {
      const context = { readOnly: false, document: { documentId: h.r.documentId, documentType: h.r.documentType }, viewVersion: { versionIdx: 2, documentContractIdx: 0 } } as ViewContext;
      await session.resumeRecoveryMerge(h.handoff, h.remote as unknown as PosterSnapshot, context); expect(host.loadDraft).not.toHaveBeenCalled(); expect(session.recoveryBlocked).toBe(true);
      expect(() => session.apply([{ type: 'renamePage', pageId: 'page-1', name: 'outside' }])).toThrow('合并恢复');
      await expect(session.prepareForAgent()).rejects.toThrow('合并恢复');
      await session.recoveryController!.confirm(); expect(session.baseVersionIdx).toBe(3); expect(session.dirty).toBe(false); expect(session.recoveryBlocked).toBe(false);
      expect(session.status).toContain(failDraft ? '恢复日志写入失败' : '已保存为 v3');
      expect(vi.mocked(host.commitVersion).mock.calls[0][0]).toHaveProperty('recoveryMergeReceipt');
      session.undo(); expect(session.scene).toEqual(h.remote); expect(session.canUndo).toBe(false);
    } finally { session.dispose(); }
  });
  it('keeps session edit and Agent gates after cancelling a new intent from an unknown adopted merge', async () => {
    const h = harness(), unused = async (): Promise<never> => { throw new Error('unused'); };
    const host = { ...h.host, readBlob: unused, storeBlob: unused, commitVersion: vi.fn(async () => { throw new Error('Platform response lost'); }), saveDraft: vi.fn(async () => ({ updatedAt: dates.updatedAt })), loadDraft: vi.fn(async () => null), listDrafts: async () => [], download: unused, composeComment: unused, selectThread: unused, listThreads: unused, getThread: unused, createThread: unused, appendComment: unused } as unknown as HostImplementation;
    const session = new PosterSession({ host, scene: h.remote, baseVersionIdx: 2, sourceIdentity: { documentId: h.r.documentId, documentType: h.r.documentType }, recoverySupported: true });
    try {
      const context = { readOnly: false, document: { documentId: h.r.documentId, documentType: h.r.documentType }, viewVersion: { versionIdx: 2, documentContractIdx: 0 } } as ViewContext;
      await session.resumeRecoveryMerge(h.handoff, h.remote as unknown as PosterSnapshot, context);
      const controller = session.recoveryController!; await expect(controller.confirm()).rejects.toThrow('lost');
      await controller.reopen(); await controller.cancelPrepared();
      expect(controller.phase).toBe('unknown'); expect(session.recoveryBlocked).toBe(true); expect(session.baseVersionIdx).toBe(2);
      await expect(session.beginRecoveryMerge()).rejects.toThrow('合并恢复');
      expect(session.recoveryController).toBe(controller); expect(session.completedRecoveries).toEqual([]);
      expect(() => session.apply([{ type: 'renamePage', pageId: 'page-1', name: 'outside' }])).toThrow('合并恢复');
      await expect(session.prepareForAgent()).rejects.toThrow('合并恢复'); expect(host.commitVersion).toHaveBeenCalledTimes(1);
    } finally { session.dispose(); }
  });
  it.each(['commit', 'cancel'] as const)('starts a new recovery after %s without losing completed downloads or adopting the pending remote in place', async mode => {
    const h = harness(), unused = async (): Promise<never> => { throw new Error('unused'); };
    const host = { ...h.host, readBlob: unused, storeBlob: unused, commitVersion: vi.fn(async () => ({ versionIdx: 3 })), saveDraft: vi.fn(async () => ({ updatedAt: dates.updatedAt })), loadDraft: vi.fn(async () => null), listDrafts: async () => [], download: unused, composeComment: unused, selectThread: unused, listThreads: unused, getThread: unused, createThread: unused, appendComment: unused } as unknown as HostImplementation;
    const session = new PosterSession({ host, scene: mode === 'cancel' ? h.base : h.remote, baseVersionIdx: mode === 'cancel' ? 1 : 2, sourceIdentity: { documentId: h.r.documentId, documentType: h.r.documentType }, recoverySupported: true });
    try {
      if (mode === 'cancel') {
        session.apply([{ type: 'renamePage', pageId: 'page-1', name: 'first local change' }]);
        await session.beginRecoveryMerge(); await session.recoveryController!.cancelPrepared();
      } else {
        const context = { readOnly: false, document: { documentId: h.r.documentId, documentType: h.r.documentType }, viewVersion: { versionIdx: 2, documentContractIdx: 0 } } as ViewContext;
        await session.resumeRecoveryMerge(h.handoff, h.remote as unknown as PosterSnapshot, context); await session.recoveryController!.confirm();
      }
      const completed = session.recoveryController!, sourceBackup = completed.backupSource(), mergeBackup = completed.hasMerge ? completed.backupMerge() : null;
      expect(completed.phase).toBe('complete'); expect(session.recoveryBlocked).toBe(false);
      const base = mode === 'commit' ? clonePoster(session.scene) as PosterDraftSceneV4 : h.base, version = session.baseVersionIdx, baseIdentity = identity(base, version);
      const remote = clonePoster(base); remote.pages['page-1'].background = '#654321'; const latest = identity(remote, 4);
      vi.mocked(h.host.queryRecoveryLatest).mockResolvedValue({ ok: true, value: { identity: latest, snapshotCbor: Uint8Array.from(encodeSValue(remote as unknown as SValue)).buffer } });
      const earlierOperations = vi.mocked(h.host.retainRecovery).mock.calls.map(([request]) => request.operationId);
      vi.mocked(h.host.retainRecovery).mockImplementation(async request => {
        const digest = recoveryDigest(new Uint8Array(request.payload)), ref = { recordId: 'source-second', revision: 1, digest };
        const record: RecoverySourceRecord = { ...h.source, ref, originatingOperationId: request.operationId, metadata: request.metadata ?? {}, payload: request.payload.slice(0), payloadDigest: digest, payloadByteLength: request.payload.byteLength, base: baseIdentity, baseSnapshotCbor: Uint8Array.from(encodeSValue(base as unknown as SValue)).buffer };
        h.records.set(ref.recordId, record); return { ok: true, value: { sourceRef: ref, base: baseIdentity, payloadByteLength: request.payload.byteLength } };
      });
      session.apply([{ type: 'renamePage', pageId: 'page-1', name: 'second local change' }]);
      const nextContext = { readOnly: false, document: { documentId: latest.documentId, documentType: latest.documentType }, viewVersion: { versionIdx: 4, documentContractIdx: 0 } } as ViewContext;
      expect(await session.acceptSnapshot(remote as unknown as PosterSnapshot, nextContext)).toBe(false);
      expect(renderToStaticMarkup(createElement(MergePanel, { session, host }))).toContain('保留草稿并准备合并');
      await session.beginRecoveryMerge();
      expect(session.recoveryController).not.toBe(completed); expect(session.recoveryController!.phase).toBe('prepared'); expect(session.recoveryBlocked).toBe(true);
      expect(session.baseVersionIdx).toBe(version); expect(session.scene.pages['page-1'].name).toBe('second local change');
      const retained = vi.mocked(h.host.retainRecovery).mock.calls.at(-1)![0], second = decodeRecovery(new Uint8Array(retained.payload));
      expect(earlierOperations).not.toContain(retained.operationId); expect(retained.declaredBaseVersionIdx).toBe(version);
      expect(second.content.source.savedScene).toEqual(base); expect(second.content.scene.pages['page-1'].name).toBe('second local change');
      expect(session.completedRecoveries).toEqual([completed]); expect(completed.backupSource()).toEqual(sourceBackup);
      if (mergeBackup) expect(completed.backupMerge()).toEqual(mergeBackup);
      const panel = renderToStaticMarkup(createElement(MergePanel, { session, host }));
      expect(panel).toContain('下载第 1 次源恢复包'); if (mergeBackup) expect(panel).toContain('下载第 1 次合并审查包');
      expect(panel).not.toContain('保留草稿并准备合并'); expect(h.host.releaseRecovery).toHaveBeenCalledTimes(mode === 'cancel' ? 1 : 0);
    } finally { session.dispose(); }
  });
});
