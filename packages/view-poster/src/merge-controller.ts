import { clonePoster, collectResourceEntries, type LocalAssetBytes, type PosterDraftSceneV4 } from '@unidocs/doctype-poster';
import { planV4Merge, resolveV4Merge } from '../../doctype-poster/src/merge-v4.js';
import type { MergeChoice, MergeChoiceSet, MergeConflict, MergeIssue, V4MergePlan } from '../../doctype-poster/src/merge-v4-types.js';
import { canonicalScene, collectRetainedBytes, copyBytes, encodeRecovery, mergeBytes } from './draft-codec.js';
import { decodeMergeEnvelope, decodeRecoverySource, encodeMergeEnvelope, materializeMergeBytes, MERGE_FORMAT, recoveryDigest, sameIdentity, sameRef, SOURCE_FORMAT, type MergeBytes, type MergeEnvelope } from './merge-codec.js';
import { RecoveryFailure, recoveryValue, type RecoveryHandoff, type RecoveryHost, type RecoveryMergeReceipt, type RecoveryMergeRecord, type RecoveryRecord, type RecoveryRecordRef, type RecoverySourceRecord, type RecoveryVersionIdentity } from './merge-host.js';

export interface MergeSessionFrame { scene: PosterDraftSceneV4; bytes: LocalAssetBytes; baseVersionIdx: number; assertCurrent(): void }
export interface MergeSessionAdapter {
  readonly documentId: string; readonly documentType: string; readonly epoch: string;
  frame(): MergeSessionFrame;
  exportSource(): Promise<Uint8Array>;
  admit(scene: PosterDraftSceneV4, bytes: LocalAssetBytes): Promise<void>;
  persistAdoptedFormalDraft(check: () => void): Promise<void>;
  commit(scene: PosterDraftSceneV4, bytes: LocalAssetBytes, receipt: RecoveryMergeReceipt, check: () => void): Promise<{ versionIdx: number; journalUnavailable?: boolean }>;
  notify(message: string, blocked: boolean): void;
  assertLive(): void;
}
type Phase = 'idle' | 'retaining' | 'prepared' | 'loading' | 'review' | 'confirming' | 'committing' | 'unknown' | 'failed' | 'complete';
type RetainAttempt = { operationId: string; payload: Uint8Array; ref?: RecoveryRecordRef; previousMergeId?: string };
type PrepareAttempt = { operationId: string; sourceRef: RecoveryRecordRef; target: RecoveryVersionIdentity };
type MergeWriteAttempt = { operationId: string; expected: RecoveryRecordRef; phase: 'review' | 'ready'; payload: Uint8Array; envelope: MergeEnvelope };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const ownBuffer = (bytes: Uint8Array): ArrayBuffer => Uint8Array.from(bytes).buffer;
const uuid = () => crypto.randomUUID();
export class PosterMergeController {
  #phase: Phase = 'idle'; #error: string | null = null; #busy = false; #generation = 0;
  #source: RecoverySourceRecord | null = null; #handoff: RecoveryHandoff | null = null;
  #ref: RecoveryRecordRef | null = null; #plan: V4MergePlan | null = null; #envelope: MergeEnvelope | null = null;
  #bytes: MergeBytes | null = null; #frame: MergeSessionFrame | null = null; #choiceRevision = 0;
  #choices: Record<string, MergeChoice> = {}; #lastArchive: Uint8Array | null = null; #formalMatch = false;
  #sourceArchive: Uint8Array | null = null; #pendingRetain: RetainAttempt | null = null; #pendingPrepare: PrepareAttempt | null = null;
  #pendingCancel: { operationId: string; ref: RecoveryRecordRef } | null = null;
  #resumed = false; #resumeReadbackPending = false; #preparedFrom: 'failed' | 'unknown' | null = null;
  #formalAcknowledgementPending = false;
  #pendingFormalWrite: MergeWriteAttempt | null = null;
  #conflicts: readonly MergeConflict[] = []; #issues: readonly MergeIssue[] = []; #reconciliation: MergeEnvelope['reconciliation'] = null;
  #listeners = new Set<() => void>(); #disposed = false;
  constructor(readonly host: RecoveryHost, readonly adapter: MergeSessionAdapter) {}
  get phase(): Phase { return this.#phase; }
  get error(): string | null { return this.#error; }
  get busy(): boolean { return this.#busy; }
  get conflicts() { return this.#conflicts; }
  get issues() { return this.#issues; }
  get choices(): Readonly<Record<string, MergeChoice>> { return { ...this.#choices }; }
  get canConfirm(): boolean { return this.#phase === 'review' && !this.#busy && !!this.#envelope?.candidate && (!this.#envelope.confirmation || this.#formalAcknowledgementPending); }
  get formalMatch(): boolean { return this.#formalMatch; }
  get hasSource(): boolean { return !!this.#source || !!this.#sourceArchive; }
  get hasMerge(): boolean { return !!this.#lastArchive; }
  get canCancel(): boolean { return this.#phase === 'prepared' || !!this.#pendingCancel; }
  get reviewRevision(): string | undefined { return this.#envelope ? this.#ref?.digest : undefined; }
  reviewPreview(): { scene: PosterDraftSceneV4; bytes: LocalAssetBytes } | null { return this.#envelope?.candidate && this.#bytes ? { scene: clonePoster(this.#envelope.candidate.scene), bytes: materializeMergeBytes(this.#envelope, this.#bytes) } : null; }
  subscribe(listener: () => void): () => void { this.#listeners.add(listener); return () => this.#listeners.delete(listener); }
  #changed(): void { if (!this.#disposed) for (const listener of this.#listeners) listener(); }
  #emit(text: string, blocked = true): void { if (this.#disposed) return; this.adapter.notify(text, blocked); this.#changed(); }
  #live(): void { if (this.#disposed) throw new Error('合并会话已关闭。'); this.adapter.assertLive(); }
  #capture(): () => void {
    this.#live(); const generation = this.#generation, frame = this.#frame, ref = this.#ref, plan = this.#plan, choice = this.#choiceRevision;
    return () => { this.#live(); frame?.assertCurrent(); if (this.#generation !== generation || this.#choiceRevision !== choice || this.#plan !== plan || (ref && (!this.#ref || !sameRef(ref, this.#ref)))) throw new Error('合并选择或连接已变化，旧结果已取消。'); };
  }
  #fail(error: unknown, unknown = false): never {
    this.#error = message(error); this.#phase = unknown ? 'unknown' : 'failed';
    this.#emit(unknown ? '提交结果尚未确认' : '合并恢复未完成，恢复包已保留'); throw error;
  }
  async #load(recordId: string, check: () => void): Promise<RecoveryRecord> {
    const value = recoveryValue(await this.host.loadRecovery({ recordId })); check();
    if (!value.record || value.record.ref.recordId !== recordId) throw new Error('恢复记录不存在，不能继续采用。'); return value.record;
  }
  async #retain(payload: Uint8Array, base: number, check: () => void, previousMergeId?: string): Promise<RecoverySourceRecord> {
    if (this.#pendingRetain) throw new Error('源恢复写入结果尚未核对，不能重复保留。');
    this.#sourceArchive = payload.slice();
    const attempt: RetainAttempt = { operationId: uuid(), payload: payload.slice(), previousMergeId }; this.#pendingRetain = attempt;
    try { attempt.ref = recoveryValue(await this.host.retainRecovery({ operationId: attempt.operationId, format: SOURCE_FORMAT, payload: ownBuffer(payload), declaredBaseVersionIdx: base, ...(previousMergeId ? { metadata: { previousMergeId } } : {}) })).sourceRef; }
    catch (error) {
      // Reconcile a lost local transaction reply by its creation ID, never by
      // issuing another retain or assuming a timeout means it did not persist.
      if (error instanceof RecoveryFailure && error.code !== 'outcome_unknown') { this.#pendingRetain = null; throw error; }
    }
    return this.#readRetain(attempt, check);
  }
  async #readRetain(attempt: RetainAttempt, check: () => void): Promise<RecoverySourceRecord> {
    check();
    if (!attempt.ref) {
      const observed = recoveryValue(await this.host.loadRecovery({ operationId: attempt.operationId })); check();
      if (observed.record?.kind !== 'source') throw new Error('源恢复写入结果尚未确认，请稍后重新核对。'); attempt.ref = observed.record.ref;
    }
    const record = await this.#load(attempt.ref.recordId, check);
    if (record.kind !== 'source' || record.ref.digest !== recoveryDigest(attempt.payload) || record.metadata.previousMergeId !== attempt.previousMergeId) throw new Error('源恢复包回读不一致。');
    const decoded = decodeRecoverySource(record, attempt.ref);
    if (record.base.documentId !== this.adapter.documentId || record.base.documentType !== this.adapter.documentType) throw new Error('恢复源不属于当前文档。');
    await this.adapter.admit(decoded.content.source.savedScene as PosterDraftSceneV4, decoded.bytes); check();
    await this.adapter.admit(decoded.content.scene as PosterDraftSceneV4, decoded.bytes); check();
    this.#pendingRetain = null; return record;
  }
  async #prepare(source: RecoverySourceRecord, check: () => void): Promise<void> {
    if (this.#pendingPrepare) throw new Error('打开意图的结果尚未核对，不能重复准备。');
    const latest = recoveryValue(await this.host.queryRecoveryLatest({})); check();
    if (latest.identity.documentId !== this.adapter.documentId || latest.identity.documentType !== this.adapter.documentType || latest.identity.documentContractIdx !== source.base.documentContractIdx || latest.snapshotCbor.byteLength !== latest.identity.snapshotByteLength || recoveryDigest(new Uint8Array(latest.snapshotCbor)) !== latest.identity.snapshotDigest) throw new Error('最新正式版本身份不一致。');
    const attempt: PrepareAttempt = { operationId: uuid(), sourceRef: source.ref, target: latest.identity }; this.#pendingPrepare = attempt;
    let prepared: { intentRef: RecoveryRecordRef; mergeRef: RecoveryRecordRef; target: RecoveryVersionIdentity };
    try { prepared = recoveryValue(await this.host.prepareRecoveryReopen({ operationId: attempt.operationId, sourceRef: source.ref, expectedLatest: latest.identity })); }
    catch (error) {
      if (error instanceof RecoveryFailure && error.code !== 'outcome_unknown') { this.#pendingPrepare = null; throw error; }
      await this.#readPrepare(attempt, check); return;
    }
    check(); if (!sameIdentity(prepared.target, latest.identity)) throw new Error('打开意图的目标回执不一致。');
    this.#pendingPrepare = null; this.#handoff = { intentRef: prepared.intentRef, sourceRef: source.ref, mergeRef: prepared.mergeRef, adopted: prepared.target };
    this.#phase = 'prepared'; this.#emit('恢复包已保留，请点击 Host 的“打开最新版本”继续审查');
  }
  async #readPrepare(attempt: PrepareAttempt, check: () => void): Promise<void> {
    const observed = recoveryValue(await this.host.loadRecovery({ operationId: attempt.operationId })); check();
    if (observed.record?.kind !== 'intent' || observed.record.state !== 'prepared' || !sameRef(observed.record.sourceRef, attempt.sourceRef) || !sameIdentity(observed.record.target, attempt.target)) throw new Error('打开意图结果尚未确认，请保留恢复包并重新核对。');
    const merge = await this.#load(observed.record.mergeId, check);
    if (merge.kind !== 'merge' || merge.state !== 'reserved' || merge.intentId !== observed.record.ref.recordId || !sameRef(merge.sourceRef, attempt.sourceRef) || !sameIdentity(merge.target, attempt.target)) throw new Error('打开意图与保留的合并槽不一致。');
    this.#handoff = { intentRef: observed.record.ref, sourceRef: attempt.sourceRef, mergeRef: merge.ref, adopted: attempt.target }; this.#pendingPrepare = null;
    this.#phase = 'prepared'; this.#emit('已核对保留的打开意图，请从 Host 打开最新版本');
  }
  async begin(): Promise<void> {
    if (this.#busy || this.#phase !== 'idle') throw new Error('恢复流程已开始，请完成或取消当前操作。');
    this.#frame = this.adapter.frame(); this.#busy = true; this.#phase = 'retaining'; this.#emit('正在保留完整恢复包'); const check = this.#capture();
    try { const payload = await this.adapter.exportSource(); check(); this.#source = await this.#retain(payload, this.#frame.baseVersionIdx, check); await this.#prepare(this.#source, check); }
    catch (error) { this.#fail(error); } finally { this.#busy = false; this.#emit(this.phase === 'prepared' ? '恢复包已保留，请从 Host 打开最新版本' : '恢复流程需要处理'); }
  }
  async cancelPrepared(): Promise<void> {
    if (this.#busy || !this.canCancel || !this.#handoff) throw new Error('当前恢复意图不能取消。');
    const check = this.#capture(), retry = this.#pendingCancel, attempt = retry ?? { ref: this.#handoff.intentRef, operationId: uuid() }; this.#busy = true;
    this.#pendingCancel = attempt;
    try {
      let acknowledged = false;
      if (!retry) {
        try { const result = recoveryValue(await this.host.releaseRecovery({ ...attempt, action: 'cancel_intent' })); check(); acknowledged = result.action === 'cancel_intent' && result.releasedRecordId === attempt.ref.recordId; }
        catch (error) { if (error instanceof RecoveryFailure && error.code !== 'outcome_unknown') { this.#pendingCancel = null; throw error; } }
      }
      if (!acknowledged) { const result = recoveryValue(await this.host.loadRecovery({ operationId: attempt.operationId })); check(); if (result.receipt?.action !== 'cancel_intent' || result.receipt.operationId !== attempt.operationId || result.receipt.recordId !== attempt.ref.recordId || !sameRef(result.receipt.ref, attempt.ref)) throw new Error('取消意图的结果尚未确认，请重新核对。'); }
      check(); this.#pendingCancel = null; this.#error = null;
      this.#phase = this.#resumed ? this.#preparedFrom ?? 'failed' : 'complete'; this.#preparedFrom = null;
      this.#emit(this.#resumed ? '已取消新的打开请求，原合并恢复仍待处理' : '已取消打开最新版本，恢复源包继续保留', this.#resumed);
    } catch (error) { this.#fail(error); } finally { this.#busy = false; this.#changed(); }
  }
  async resume(handoff: RecoveryHandoff, actual: RecoveryVersionIdentity): Promise<void> {
    this.#live(); if (this.#busy || this.#phase !== 'idle') throw new Error('合并恢复已经开始。');
    if (!sameIdentity(handoff.adopted, actual)) throw new Error('Host 初载与恢复目标不一致。');
    this.#frame = this.adapter.frame(); this.#resumed = true; this.#resumeReadbackPending = true; this.#busy = true; this.#phase = 'loading'; this.#handoff = clonePoster(handoff); this.#emit('正在验证恢复源与最新版本');
    let check = this.#capture();
    try {
      const intent = await this.#load(handoff.intentRef.recordId, check);
      if (intent.kind !== 'intent' || intent.state !== 'adopted' || !sameRef(intent.ref, handoff.intentRef) || !sameRef(intent.sourceRef, handoff.sourceRef) || !sameIdentity(intent.target, actual) || intent.mergeId !== handoff.mergeRef.recordId) throw new Error('恢复意图尚未采用或已变化。');
      const source = await this.#load(handoff.sourceRef.recordId, check);
      if (source.kind !== 'source') throw new Error('恢复源格式无效。');
      this.#sourceArchive = new Uint8Array(source.payload).slice();
      const decoded = decodeRecoverySource(source, handoff.sourceRef);
      this.#source = source;
      const merge = await this.#load(handoff.mergeRef.recordId, check);
      if (merge.kind !== 'merge' || !merge.adopted || !sameIdentity(merge.adopted, actual) || !sameRef(merge.sourceRef, source.ref) || merge.intentId !== intent.ref.recordId || !sameRef(merge.ref, handoff.mergeRef)) throw new Error('合并记录与已采用正式版本不一致。');
      this.#ref = merge.ref; check = this.#capture();
      let restored: ReturnType<typeof decodeMergeEnvelope> | undefined;
      if (merge.state !== 'reserved') {
        this.#lastArchive = new Uint8Array(merge.payload).slice();
        if (merge.format !== MERGE_FORMAT || recoveryDigest(new Uint8Array(merge.payload)) !== merge.ref.digest) throw new Error('持久合并包摘要不符。');
        restored = decodeMergeEnvelope(new Uint8Array(merge.payload));
        const envelope = restored.envelope;
        if (!sameRef(envelope.sourceRef, source.ref) || !sameIdentity(envelope.base, source.base) || !sameIdentity(envelope.remote, actual) || canonicalScene(envelope.scenes.base) !== canonicalScene(decoded.content.source.savedScene) || canonicalScene(envelope.scenes.local) !== canonicalScene(decoded.content.scene) || canonicalScene(envelope.scenes.remote) !== canonicalScene(this.#frame.scene)) throw new Error('持久合并包不属于当前恢复来源与正式版本。');
      }
      this.#resumeReadbackPending = false;
      if (merge.state === 'committing' || merge.state === 'unknown') {
        this.#envelope = restored!.envelope; this.#bytes = restored!.bytes;
        this.#phase = 'unknown'; this.#emit('提交结果尚未确认'); return;
      }
      if (merge.state === 'committed' || merge.state === 'rejected') throw new Error('此合并已经冻结，请保留记录并重新打开最新版本。');
      const sides: MergeBytes = { base: collectRetainedBytes([decoded.content.source.savedScene], decoded.bytes), local: collectRetainedBytes([decoded.content.scene], decoded.bytes), remote: copyBytes(this.#frame.bytes) };
      for (const [scene, bytes] of [[decoded.content.source.savedScene, sides.base], [decoded.content.scene, sides.local], [this.#frame.scene, sides.remote]] as const) { await this.adapter.admit(scene as PosterDraftSceneV4, bytes); check(); }
      const plan = planV4Merge({ basis: { documentId: actual.documentId, documentType: actual.documentType, contractId: String(actual.documentContractIdx), sourceRecoveryId: source.ref.recordId, sourceRecoveryDigest: source.ref.digest, baseVersionIdx: source.base.versionIdx, remoteVersionIdx: actual.versionIdx, localRevision: 0, connectionEpoch: this.adapter.epoch }, base: { scene: decoded.content.source.savedScene as PosterDraftSceneV4, bytes: sides.base }, local: { scene: decoded.content.scene as PosterDraftSceneV4, bytes: sides.local }, remote: { scene: this.#frame.scene, bytes: sides.remote } });
      if (restored) {
        const saved = restored.envelope;
        if (saved.algorithmVersion !== plan.algorithmVersion || saved.policyVersion !== plan.policyVersion) throw new Error('持久合并选择的算法或策略已变化，请保留原包并重新审查。');
        for (const side of ['base', 'local', 'remote'] as const) {
          if (canonicalScene(Object.keys(restored.bytes[side]).sort()) !== canonicalScene(Object.keys(sides[side]).sort())
            || Object.entries(sides[side]).some(([id, bytes]) => recoveryDigest(bytes) !== recoveryDigest(restored.bytes[side][id]))) throw new Error('持久合并选择的素材已变化，请保留原包并重新审查。');
        }
        // A saved decision is data, not a capability from the old connection.
        // Revalidate all choices against this freshly captured plan before the
        // normal candidate admission, persistence and complete readback below.
        const choices = { ...saved.choices }, revision = saved.choiceRevision;
        const replay = resolveV4Merge(plan, { planDigest: plan.planDigest, basisDigest: plan.basisDigest, revision, choices }, { basisDigest: plan.basisDigest, choiceRevision: revision });
        if (replay.status === 'blocked') throw new Error(`持久合并选择无法在当前计划中重建：${replay.issues.map(issue => issue.message).join('；')}`);
        this.#choices = choices; this.#choiceRevision = revision;
      }
      this.#plan = plan; this.#conflicts = plan.conflicts; this.#bytes = sides; this.#generation++; check = this.#capture();
      // Rebuild every candidate in this epoch; an old confirmation, private
      // candidate or connection capability must never be restored.
      if (typeof source.metadata?.previousMergeId === 'string') {
        const previous = await this.#load(source.metadata.previousMergeId, check);
        if (previous.kind === 'merge' && previous.state !== 'reserved' && previous.attempt && sameIdentity(previous.attempt.base, source.base)) {
          this.#formalMatch = previous.attempt.snapshotDigest === actual.snapshotDigest && previous.attempt.snapshotByteLength === actual.snapshotByteLength;
          if (this.#formalMatch) this.#reconciliation = { previousMergeId: previous.ref.recordId, attemptDigest: previous.attempt.snapshotDigest, observedIdentity: actual, acknowledged: false };
        }
      }
      await this.#review(check);
    } catch (error) { this.#fail(error); } finally { this.#busy = false; this.#emit(this.phase === 'unknown' ? '提交结果尚未确认' : this.phase === 'review' ? '请审查三方合并结果' : '恢复数据已保留'); }
  }
  async #persist(envelope: MergeEnvelope, phase: 'review' | 'ready', check: () => void): Promise<void> {
    check(); if (!this.#ref || !this.#bytes) throw new Error('合并存储尚未准备。');
    if (this.#pendingFormalWrite) throw new Error('原正式确认写入结果尚未核对，不能重复保存。');
    const payload = encodeMergeEnvelope(envelope, this.#bytes), expected = this.#ref, operationId = uuid(); this.#lastArchive = payload.slice();
    const attempt: MergeWriteAttempt = { operationId, expected: clonePoster(expected), phase, payload, envelope: clonePoster(envelope) };
    if (this.#formalAcknowledgementPending) this.#pendingFormalWrite = attempt;
    let ref: RecoveryRecordRef;
    try { const result = recoveryValue(await this.host.saveRecoveryMerge({ operationId, mergeRef: expected, format: MERGE_FORMAT, payload: ownBuffer(payload), phase, ...(phase === 'ready' && envelope.reconciliation?.acknowledged ? { metadata: { reconciliation: { ...envelope.reconciliation, observedIdentity: { ...envelope.reconciliation.observedIdentity } } } } : {}) })); ref = result.mergeRef; if (result.currentRef && !sameRef(result.currentRef, ref)) throw new Error('另一窗口已更新合并选择。'); }
    catch (error) {
      if (error instanceof RecoveryFailure && error.code !== 'outcome_unknown') { if (this.#pendingFormalWrite === attempt) this.#pendingFormalWrite = null; throw error; }
      const recovered = recoveryValue(await this.host.loadRecovery({ operationId })); check();
      if (recovered.record?.kind !== 'merge' || recovered.record.state !== phase || recovered.record.ref.revision !== expected.revision + 1 || recovered.record.ref.digest !== recoveryDigest(payload)) throw error; ref = recovered.record.ref;
    }
    check(); if (ref.recordId !== expected.recordId || ref.revision !== expected.revision + 1 || ref.digest !== recoveryDigest(payload)) throw new Error('合并写入回执无效。');
    const record = await this.#load(ref.recordId, check);
    if (!sameRef(record.ref, ref)) throw new Error('合并完整回读失败。');
    this.#acceptWriteReadback(attempt, record, check);
  }
  #acceptWriteReadback(attempt: MergeWriteAttempt, record: RecoveryRecord, check: () => void): void {
    const { expected, phase, payload, envelope } = attempt, ref = record.ref;
    if (ref.recordId !== expected.recordId || ref.revision !== expected.revision + 1 || ref.digest !== recoveryDigest(payload)) throw new Error('合并写入回执无效。');
    if (record.kind !== 'merge' || record.state !== phase || record.format !== MERGE_FORMAT || record.payloadDigest !== ref.digest || record.payload.byteLength !== record.payloadByteLength || recoveryDigest(new Uint8Array(record.payload)) !== ref.digest || !record.adopted || !sameIdentity(record.adopted, envelope.remote) || !sameRef(record.sourceRef, envelope.sourceRef)) throw new Error('合并完整回读失败。');
    const readback = decodeMergeEnvelope(new Uint8Array(record.payload)); if (canonicalScene(readback.envelope) !== canonicalScene(envelope)) throw new Error('合并回读内容不一致。');
    check(); this.#ref = clonePoster(ref); this.#envelope = readback.envelope;
    if (this.#pendingFormalWrite === attempt) this.#pendingFormalWrite = null;
  }
  async #readFormalWrite(attempt: MergeWriteAttempt, check: () => void): Promise<void> {
    const observed = recoveryValue(await this.host.loadRecovery({ operationId: attempt.operationId })); check();
    if (!observed.record) throw new Error('原正式确认写入结果尚未确认，请稍后重新核对。');
    this.#acceptWriteReadback(attempt, observed.record, check);
  }
  #completeFormalAcknowledgement(): void {
    this.#formalAcknowledgementPending = false; this.#error = null;
    this.#phase = 'complete'; this.#emit('该内容已在正式版本中，原提交来源仍未确认', false);
  }
  async #finishFormalAcknowledgement(check: () => void): Promise<void> {
    if (!this.#envelope?.confirmation) throw new Error('正式版本确认尚未回读。');
    // The Host releases its handoff gate when it reads back the ready
    // acknowledgement. Make ordinary reopen safe before sending that proof.
    await this.adapter.persistAdoptedFormalDraft(check); check();
    await this.#persist(this.#envelope, 'ready', check);
    this.#completeFormalAcknowledgement();
  }
  async #review(check: () => void): Promise<void> {
    if (!this.#plan || !this.#source || !this.#handoff || !this.#bytes) throw new Error('合并计划未准备。');
    const resolve = () => resolveV4Merge(this.#plan!, { planDigest: this.#plan!.planDigest, basisDigest: this.#plan!.basisDigest, revision: this.#choiceRevision, choices: { ...this.#choices } } satisfies MergeChoiceSet, { basisDigest: this.#plan!.basisDigest, choiceRevision: this.#choiceRevision });
    let resolution = resolve();
    // Structural/resource decisions can retire dependent field choices. Dropping
    // those choices is part of this action; it never chooses a replacement side.
    for (let remaining = Object.keys(this.#choices).length; remaining > 0 && resolution.status === 'blocked'; remaining--) {
      const obsolete = resolution.issues.filter(issue => issue.code === 'invalid-choice' && Object.hasOwn(this.#choices, issue.target));
      if (!obsolete.length) break;
      this.#choices = Object.fromEntries(Object.entries(this.#choices).filter(([id]) => !obsolete.some(issue => issue.target === id))); resolution = resolve();
    }
    this.#issues = resolution.status === 'blocked' ? resolution.issues : this.#plan.issues;
    // Structural choices can reveal new order/field conflicts. Derive their
    // descriptions from this resolution, including when reopening saved choices.
    if (resolution.status !== 'blocked') this.#conflicts = resolution.reviewConflicts;
    const envelope: MergeEnvelope = { version: 1, sourceRef: this.#source.ref, base: this.#source.base, remote: this.#handoff.adopted, algorithmVersion: this.#plan.algorithmVersion, policyVersion: this.#plan.policyVersion, planDigest: this.#plan.planDigest, basisDigest: this.#plan.basisDigest, choiceRevision: this.#choiceRevision, generation: `${this.adapter.epoch}:${this.#generation}`, scenes: clonePoster(this.#plan.sources), conflicts: this.#conflicts, choices: { ...this.#choices }, candidate: resolution.status === 'candidate' ? { scene: resolution.scene, resourceBindings: resolution.resourceBindings, digest: resolution.candidateDigest } : null, confirmation: null, reconciliation: this.#reconciliation };
    if (resolution.status === 'blocked') this.#error = resolution.issues.map(issue => issue.message).join('；');
    if (envelope.candidate) { await this.adapter.admit(envelope.candidate.scene, materializeMergeBytes(envelope, this.#bytes)); check(); }
    await this.#persist(envelope, 'review', check); this.#phase = 'review'; this.#emit(this.#error ?? '合并候选已持久保存，请逐项审查');
  }
  async choose(conflictId: string, choice: MergeChoice): Promise<void> {
    if (this.#phase !== 'review' || !this.#plan) throw new Error('当前不能修改合并选择。');
    if (!this.#conflicts.find(item => item.id === conflictId)?.allowedChoices.includes(choice)) throw new Error('不支持此合并选择。');
    this.#generation++; this.#choiceRevision++; this.#choices = { ...this.#choices, [conflictId]: choice }; this.#envelope = null; this.#error = null; this.#busy = true;
    const check = this.#capture(), generation = this.#generation; this.#emit('正在验证并保存选择');
    try { await this.#review(check); }
    catch (error) { if (generation === this.#generation) this.#fail(error); else throw error; }
    finally { if (generation === this.#generation) { this.#busy = false; this.#emit(this.#phase === 'review' ? '合并选择已回读验证' : '合并选择尚未保存'); } }
  }
  async confirm(): Promise<void> {
    if (!this.canConfirm || !this.#envelope?.candidate || !this.#bytes || !this.#ref) throw new Error('完整合并候选尚未持久确认。');
    this.#busy = true; this.#phase = 'confirming'; this.#emit('正在持久确认合并结果'); let commitIssued = false;
    try {
      let check = this.#capture(); const latest = recoveryValue(await this.host.queryRecoveryLatest({})); check();
      if (!sameIdentity(latest.identity, this.#envelope.remote)) throw new Error('正式版本已变化，请保留合并包并重新审查。');
      const envelope = clonePoster(this.#envelope), c = envelope.candidate!;
      if (this.#formalMatch && (canonicalScene(c.scene) !== canonicalScene(this.#frame!.scene) || canonicalScene(Object.entries(materializeMergeBytes(envelope, this.#bytes)).map(([id, data]) => [id, recoveryDigest(data)]).sort()) !== canonicalScene(Object.entries(this.#frame!.bytes).map(([id, data]) => [id, recoveryDigest(data)]).sort()))) throw new Error('当前审查结果与正式版本不同，不能确认已正式存在。');
      envelope.confirmation = { planDigest: envelope.planDigest, basisDigest: envelope.basisDigest, choiceRevision: envelope.choiceRevision, candidateDigest: c.digest, generation: envelope.generation };
      if (envelope.reconciliation) envelope.reconciliation.acknowledged = true;
      if (this.#formalMatch) this.#formalAcknowledgementPending = true;
      await this.#persist(envelope, 'review', check); check = this.#capture();
      if (this.#formalMatch) { await this.#finishFormalAcknowledgement(check); return; }
      await this.#persist(envelope, 'ready', check); check = this.#capture();
      const receipt: RecoveryMergeReceipt = { mergeId: this.#ref.recordId, revision: this.#ref.revision, payloadDigest: this.#ref.digest };
      this.#phase = 'committing'; this.#emit('正在提交已确认合并结果'); commitIssued = true;
      const result = await this.adapter.commit(c.scene, materializeMergeBytes(envelope, this.#bytes), receipt, check);
      this.#live(); this.#phase = 'complete'; this.#emit(`已保存为 v${result.versionIdx}${result.journalUnavailable ? '，恢复日志写入失败，原包仍保留' : ''}`, false);
    } catch (error) { this.#fail(error, commitIssued && !(error instanceof Error && 'recoveryNotSubmitted' in error)); } finally { this.#busy = false; this.#changed(); }
  }
  async reopen(): Promise<void> {
    this.#live(); if (this.#busy || this.#pendingCancel || !this.#frame || !['failed', 'unknown'].includes(this.#phase)) throw new Error('当前不能重新准备打开。');
    if (this.#formalAcknowledgementPending) {
      // This acknowledgement chain has never submitted a version. Recover
      // uncertain writes by their original operation IDs, without rewriting
      // a ready record whose read may already have released the Host gate.
      this.#busy = true; let check = this.#capture();
      try {
        if (this.#pendingPrepare) { await this.#readPrepare(this.#pendingPrepare, check); return; }
        const latest = recoveryValue(await this.host.queryRecoveryLatest({})); check();
        if (this.#pendingFormalWrite) {
          const attempt = this.#pendingFormalWrite;
          if (!sameIdentity(latest.identity, attempt.envelope.remote)) {
            // A ready read can now be rejected by Host's latest-version check.
            // Keep that operation and the original unknown lineage intact;
            // reopen the trusted source against the new R for a fresh review.
            if (!this.#source) throw new Error('原恢复来源尚未读取，不能准备新的审查。');
            this.#preparedFrom ??= 'failed';
            await this.#prepare(this.#source, check); return;
          }
          if (attempt.phase === 'ready') { await this.adapter.persistAdoptedFormalDraft(check); check(); }
          await this.#readFormalWrite(attempt, check); check = this.#capture();
          if (attempt.phase === 'review') await this.#finishFormalAcknowledgement(check);
          else this.#completeFormalAcknowledgement();
          return;
        }
        if (this.#envelope && sameIdentity(latest.identity, this.#envelope.remote)) {
          this.#error = null; this.#phase = 'review'; this.#emit('原合并确认与恢复包已保留，请重试保存当前正式草稿'); return;
        }
        this.#formalAcknowledgementPending = false;
      } catch (error) { this.#fail(error); } finally { this.#busy = false; this.#changed(); }
    }
    if (this.#resumeReadbackPending) {
      // The adopted R is never a replacement for unread B/L or a frozen M.
      // Retry the original descriptor before deciding which source to prepare.
      this.#capture()();
      if (!this.#handoff) throw new Error('原恢复意图尚未读取，不能创建新的恢复源。');
      const handoff = clonePoster(this.#handoff); this.#phase = 'idle'; this.#error = null;
      await this.resume(handoff, handoff.adopted); return;
    }
    this.#preparedFrom ??= this.#phase as 'failed' | 'unknown'; this.#busy = true; this.#error = null; const check = this.#capture();
    try {
      let retained = false;
      if (this.#pendingRetain) { this.#source = await this.#readRetain(this.#pendingRetain, check); retained = true; }
      if (this.#pendingPrepare) { await this.#readPrepare(this.#pendingPrepare, check); return; }
      if (!this.#source) { const payload = this.#sourceArchive ?? await this.adapter.exportSource(); check(); this.#source = await this.#retain(payload, this.#frame.baseVersionIdx, check); retained = true; }
      // A confirmed M becomes a new L against its actual attempted base R0.
      // Unresolved previews instead retain the original trusted B/L source.
      if (!retained && this.#envelope?.confirmation && this.#envelope.candidate && this.#bytes && this.#ref && (this.#source.metadata.previousMergeId !== this.#ref.recordId || !sameIdentity(this.#source.base, this.#envelope.remote))) {
        const scene = this.#envelope.candidate.scene, resources = materializeMergeBytes(this.#envelope, this.#bytes);
        const payload = encodeRecovery({ source: { identity: { documentId: this.adapter.documentId, documentType: this.adapter.documentType }, baseVersionIdx: this.#envelope.remote.versionIdx, savedScene: this.#envelope.scenes.remote }, scene, undo: [], redo: [], migrationSource: [] }, mergeBytes(this.#bytes.remote, resources));
        this.#source = await this.#retain(payload, this.#envelope.remote.versionIdx, check, this.#ref.recordId);
      }
      await this.#prepare(this.#source, check);
    } catch (error) { this.#fail(error, this.#phase === 'unknown'); } finally { this.#busy = false; this.#changed(); }
  }
  backupSource(): Uint8Array { if (this.#sourceArchive) return this.#sourceArchive.slice(); if (!this.#source) throw new Error('尚未捕获完整恢复源。'); return new Uint8Array(this.#source.payload).slice(); }
  backupMerge(): Uint8Array { if (!this.#lastArchive) throw new Error('尚未生成完整合并包。'); return this.#lastArchive.slice(); }
  dispose(): void { this.#disposed = true; this.#generation++; this.#listeners.clear(); }
}
