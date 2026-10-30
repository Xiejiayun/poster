import type { SValue } from '@unidocs/protocol';
import type { ViewContext } from '@unidocs/protocol-platform';
import type { HostImplementation } from '@unidocs/view-client';
import { createSBlob, encodeSValue } from '@unidocs/svalue-codec';
import {
  admitPosterFontSources, applyOperations, assertPosterScene, assertPosterSnapshot, assertPosterSnapshotFitsHost, clonePoster, collectResourceEntries, exportNativePoster,
  hydratePosterSnapshot as hydrateSnapshot, importNativePoster, materializePosterSnapshot,
  migratePosterScene, posterLimitsForVersion, sha256Hex, toDraftScene,
  type DraftResourceEntry, type FontSourcesValidator, type LocalAssetBytes, type PosterDraftScene, type PosterOperation, type PosterSnapshot, type ResourceAdmissionOptions,
} from '@unidocs/doctype-poster';
import {
  canonicalScene, collectRetainedBytes, copyBytes, decodeDraft, decodeRecovery, draftFormat, draftScenes, encodeRecovery, expandedDraftBytes, RetainedDraftCache,
  MAX_DOWNLOAD_BYTES, MAX_DRAFT_BYTES, MAX_HISTORY, MAX_MIGRATION_SOURCES, mergeBytes, sameScene, validateSourceIdentity,
  type DraftContent, type MigrationSource, type SourceIdentity,
} from './draft-codec.js';
import { samePreviewBytes, type PreparedPosterImport, type ScenePreviewBasis, type ScenePreviewInput } from './preview-transaction.js';
import { decodePosterClipboard } from './system-clipboard.js';
import type { PosterMergeController, MergeSessionFrame } from './merge-controller.js';
import type { RecoveryHandoff, RecoveryMergeReceipt, MergeCommitHost } from './merge-host.js';
export type { PreparedPosterImport, ScenePreviewBasis, ScenePreviewInput } from './preview-transaction.js';

const textOf = (error: unknown) => error instanceof Error ? error.message : String(error);
export interface PosterBudgetUsage {
  readonly currentAssetBytes: number;
  readonly retainedAssetBytes: number;
  readonly maxRetainedAssetBytes: number;
  readonly draftBytes: number;
  readonly draftBytesExact: boolean;
  readonly draftBudgetError?: string;
  readonly maxDraftBytes: number;
  readonly snapshotBytes: number;
  readonly maxSnapshotBytes: number;
  readonly snapshotValueCount: number;
  readonly maxSnapshotValueCount: number;
}
interface AdmittedDraft { state: DraftContent; cache: RetainedDraftCache; bytes: LocalAssetBytes; encoded: Uint8Array; budget: PosterBudgetUsage }
export async function hydratePosterSnapshot(snapshot: PosterSnapshot, host: HostImplementation, options: ResourceAdmissionOptions = {}): Promise<{ scene: PosterDraftScene; bytes: LocalAssetBytes }> {
  assertPosterSnapshot(snapshot);
  const hydrated = await hydrateSnapshot(snapshot, async ({ blob, metadata }) => {
    const result = await host.readBlob({ blob: { blobHash: blob.hash, size: metadata.byteLength, contentType: metadata.mediaType }, range: null });
    if (!result.complete || result.contentType !== metadata.mediaType) throw new Error('素材读取不完整或格式不匹配。');
    return new Uint8Array(result.bytes);
  }, options);
  return { scene: hydrated.scene, bytes: hydrated.assets };
}

/** One editable scene, one serialized draft writer, and an explicit version boundary. */
export class PosterSession {
  scene: PosterDraftScene;
  bytes: LocalAssetBytes;
  #baseVersionIdx = 0;
  #readOnly = false;
  status = '已保存';
  error: string | null = null;
  #conflict = false;
  /** Owned by the text input layer, including IME composition. */
  #pendingInput = false;
  #sessionIdentity = Object.freeze({});
  #previewEpoch = 0;
  #preview: { basis: ScenePreviewBasis; bytes: LocalAssetBytes } | null = null;
  #preparedImports = new WeakMap<PreparedPosterImport, { admitted: AdmittedDraft; sourceCanonical: string; sceneCanonical: string; bytes: LocalAssetBytes; sourceBytes: LocalAssetBytes }>();
  readonly host: HostImplementation;
  readonly sourceIdentity: SourceIdentity | null;
  #cache = new RetainedDraftCache();
  #savedScene: PosterDraftScene;
  #migrationSource: MigrationSource[] = [];
  #inFlightScene: PosterDraftScene | null = null;
  #originalDraft: { bytes: Uint8Array; format: string } | null = null;
  #formal: { scene: PosterDraftScene; bytes: LocalAssetBytes; baseVersionIdx: number };
  #budget: PosterBudgetUsage;
  #undo: PosterDraftScene[] = [];
  #redo: PosterDraftScene[] = [];
  #listeners = new Set<() => void>();
  #revision = 0;
  #disposed = false;
  #saving: Promise<void> | null = null;
  #preparing: Promise<{ versionIdx: number }> | null = null;
  #draftQueue: Promise<void> = Promise.resolve();
  #draftTimer: ReturnType<typeof setTimeout> | undefined;
  #restoring = false;
  #draftUnread = false;
  #loading = false;
  #assetFailure = false;
  #ready: Promise<void> = Promise.resolve();
  #pending: { snapshot: PosterSnapshot; context: ViewContext } | null = null;
  #validateAssets: ((scene: PosterDraftScene, bytes: LocalAssetBytes) => Promise<void>) | undefined;
  #validateFontSources: FontSourcesValidator | undefined;
  #recoveryBlocked = false;
  #recoverySupported = false;
  #recovery: PosterMergeController | null = null;
  #completedRecoveries: PosterMergeController[] = [];
  #recoveryEpoch = crypto.randomUUID();

  constructor(options: { host: HostImplementation; scene: PosterDraftScene; bytes?: LocalAssetBytes; baseVersionIdx: number; readOnly?: boolean; sourceIdentity?: SourceIdentity; validateAssets?: (scene: PosterDraftScene, bytes: LocalAssetBytes) => Promise<void>; validateFontSources?: FontSourcesValidator; recoverySupported?: boolean }) {
    assertPosterScene(options.scene);
    if (!Number.isSafeInteger(options.baseVersionIdx) || options.baseVersionIdx < 0) throw new Error('海报缺少有效基版。');
    this.host = options.host;
    this.#recoverySupported = options.recoverySupported ?? false;
    if (options.sourceIdentity) validateSourceIdentity(options.sourceIdentity);
    this.sourceIdentity = options.sourceIdentity ? Object.freeze({ ...options.sourceIdentity }) : null;
    this.scene = clonePoster(options.scene);
    this.bytes = copyBytes(collectRetainedBytes([this.scene], options.bytes ?? {}));
    this.#savedScene = this.#cache.own(this.scene);
    this.baseVersionIdx = options.baseVersionIdx;
    this.readOnly = options.readOnly ?? false;
    this.#validateAssets = options.validateAssets;
    this.#validateFontSources = options.validateFontSources;
    this.#formal = { scene: this.#savedScene, bytes: copyBytes(this.bytes), baseVersionIdx: this.baseVersionIdx };
    this.#budget = this.#formalBudget();
    if (this.readOnly) this.status = '只读';
    if (this.scene.schemaVersion === 4 && Object.keys(this.scene.fontSources).length) {
      if (!this.#validateFontSources) throw new Error('字体准入服务尚未就绪，不能采用此海报。');
      this.#loading = true; this.status = '正在验证字体素材';
      const scene = clonePoster(this.scene), bytes = copyBytes(this.bytes), revision = this.#revision;
      this.#ready = admitPosterFontSources(scene, bytes, this.#fontAdmission()).then(() => {
        this.#live(); if (this.#revision !== revision) return;
        this.#loading = false; this.status = this.readOnly ? '只读' : `已保存为 v${this.baseVersionIdx}`; this.#notify();
      }, error => { if (this.#revision === revision) { this.#loading = false; this.#assetFailure = true; this.#fail(error, '字体素材验证失败'); } throw error; });
      void this.#ready.catch(() => {});
    }
  }

  get baseVersionIdx(): number { return this.#baseVersionIdx; }
  set baseVersionIdx(value: number) { if (value !== this.#baseVersionIdx) this.#invalidatePreview(); this.#baseVersionIdx = value; }
  get readOnly(): boolean { return this.#readOnly; }
  set readOnly(value: boolean) { if (value !== this.#readOnly) this.#invalidatePreview(); this.#readOnly = value; }
  get conflict(): boolean { return this.#conflict; }
  set conflict(value: boolean) { if (value !== this.#conflict) this.#invalidatePreview(); this.#conflict = value; }
  get pendingInput(): boolean { return this.#pendingInput; }
  set pendingInput(value: boolean) { if (value !== this.#pendingInput) this.#invalidatePreview(); this.#pendingInput = value; }
  get dirty(): boolean { return !this.#cache.equal(this.scene, this.#savedScene); }
  get savedPageCount(): number { return this.#savedScene.pageOrder.length; }
  get preparing(): boolean { return this.#preparing !== null; }
  get recoveryBlocked(): boolean { return this.#recoveryBlocked; }
  get recoveryAvailable(): boolean { return this.#recoverySupported && this.scene.schemaVersion === 4 && !this.readOnly; }
  get recoveryController(): PosterMergeController | null { return this.#recovery; }
  get completedRecoveries(): readonly PosterMergeController[] { return this.#completedRecoveries.slice(); }
  get canUndo(): boolean { return !this.#recoveryBlocked && !this.readOnly && !this.#draftUnread && !this.#loading && !this.#assetFailure && !this.#restoring && this.#undo.length > 0; }
  get canRedo(): boolean { return !this.#recoveryBlocked && !this.readOnly && !this.#draftUnread && !this.#loading && !this.#assetFailure && !this.#restoring && this.#redo.length > 0; }
  get saving(): boolean { return this.#saving !== null; }
  get loading(): boolean { return this.#loading; }
  get budgetUsage(): Readonly<PosterBudgetUsage> { return this.#budget; }
  get originalDraftAvailable(): boolean { return this.#originalDraft !== null; }
  get canExportRecovery(): boolean { return !this.#disposed && !this.pendingInput && !this.#loading && !this.#assetFailure && !this.#restoring && !this.#saving && !this.#preparing && !this.#draftUnread; }
  get recoveryImportBlockedReason(): string | null {
    if (this.#disposed) return '此海报已关闭';
    if (this.#recoveryBlocked) return '请先完成合并恢复审查';
    if (this.scene.schemaVersion !== 2 && this.scene.schemaVersion !== 3 && this.scene.schemaVersion !== 4) return '请从目录新建 v2、v3 或 v4 海报';
    if (this.readOnly) return '目标文档必须可编辑';
    if (this.#loading || this.#assetFailure) return '请等待目标素材加载完成';
    if (this.#saving || this.#preparing || this.#restoring || this.pendingInput) return '请完成当前输入、保存或恢复操作';
    if (this.conflict || this.#draftUnread) return '请先处理版本冲突或未读草稿';
    if (this.#undo.length || this.#redo.length || this.#migrationSource.length || this.dirty) return '请选择没有未保存编辑和撤销／重做历史的新文档';
    return null;
  }
  whenReady(): Promise<void> { return this.#ready; }
  subscribe(listener: () => void): () => void { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; }
  #notify() { if (!this.#disposed) for (const listener of this.#listeners) listener(); }
  #live() { if (this.#disposed) throw new Error('此海报已关闭。'); }
  #writable(preparation = false) { this.#live(); if (this.#recoveryBlocked) throw new Error('合并恢复尚未完成，不能编辑、保存或交给 Agent。'); if (this.readOnly) throw new Error('历史或预览视图只读。'); if (this.#preparing && !preparation) throw new Error('正在为 Agent 保存画布，请稍候再编辑。'); if (this.#loading || this.#assetFailure) throw new Error('素材尚未加载完成，请等待或重新打开海报。'); if (this.#restoring || this.#draftUnread) throw new Error('草稿恢复未完成，请重试恢复后编辑。'); }
  #fail(error: unknown, label = '操作失败') { this.error = textOf(error); this.status = label; this.#notify(); }
  #cancelTimer() { if (this.#draftTimer) clearTimeout(this.#draftTimer); this.#draftTimer = undefined; }
  #invalidatePreview(): void { this.#preview = null; this.#previewEpoch++; }
  #previewAllowed(): boolean {
    return !this.#disposed && !this.readOnly && !this.pendingInput && !this.conflict && !this.#loading && !this.#assetFailure
      && !this.#saving && !this.#preparing && !this.#restoring && !this.#draftUnread && !this.#recoveryBlocked;
  }
  #assertPreviewCurrent(basis: ScenePreviewBasis): void {
    if (!this.isScenePreviewCurrent(basis)) throw new Error('预览期间海报状态发生变化，请重新生成预览。');
  }
  captureScenePreview(): ScenePreviewInput {
    this.#writable();
    if (!this.#previewAllowed()) throw new Error('请完成当前输入、保存、恢复或冲突处理，再生成预览。');
    this.#invalidatePreview();
    const revision = this.#revision, baseVersionIdx = this.baseVersionIdx, epoch = this.#previewEpoch;
    assertPosterScene(this.scene);
    const scene = clonePoster(this.scene); assertPosterScene(scene);
    // Include saved/history/provenance-only bytes, not just the visible page.
    // The returned copy and the private comparison copy never share a buffer.
    const bytes = copyBytes(collectRetainedBytes(draftScenes(this.#content(scene)), this.bytes));
    if (!samePreviewBytes(this.bytes, bytes)) throw new Error('预览素材与当前保留历史不一致。');
    const basis = Object.freeze({ sessionIdentity: this.#sessionIdentity, connectionIdentity: this.host, documentIdentity: this.sourceIdentity ? canonicalScene(this.sourceIdentity) : null, revision, baseVersionIdx, canonical: canonicalScene(scene) });
    if (this.#previewEpoch !== epoch) throw new Error('捕获期间海报状态发生变化，请重试预览。');
    this.#preview = { basis, bytes };
    if (!this.isScenePreviewCurrent(basis)) { this.#invalidatePreview(); throw new Error('捕获期间海报状态发生变化，请重试预览。'); }
    const resources = new Map<string, DraftResourceEntry>();
    for (const root of draftScenes(this.#content(scene))) for (const entry of collectResourceEntries(root)) resources.set(entry.id, clonePoster(entry));
    return { basis, scene, bytes: copyBytes(bytes), resources };
  }
  isScenePreviewCurrent(basis: ScenePreviewBasis): boolean {
    const preview = this.#preview;
    if (!preview || preview.basis !== basis) return false;
    if (basis.sessionIdentity !== this.#sessionIdentity || basis.connectionIdentity !== this.host || basis.documentIdentity !== (this.sourceIdentity ? canonicalScene(this.sourceIdentity) : null) || !this.#previewAllowed()
      || basis.revision !== this.#revision || basis.baseVersionIdx !== this.baseVersionIdx) { this.#invalidatePreview(); return false; }
    try {
      assertPosterScene(this.scene);
      const current = canonicalScene(this.scene) === basis.canonical && samePreviewBytes(this.bytes, preview.bytes);
      const valid = current && this.#preview === preview && this.#previewAllowed() && this.#revision === basis.revision && this.baseVersionIdx === basis.baseVersionIdx;
      if (!valid && this.#preview === preview) this.#invalidatePreview();
      return valid;
    } catch { if (this.#preview === preview) this.#invalidatePreview(); return false; }
  }
  applyScenePreview(basis: ScenePreviewBasis, nextScene: PosterDraftScene): void {
    this.#assertPreviewCurrent(basis);
    assertPosterScene(nextScene);
    const owned = clonePoster(nextScene); assertPosterScene(owned);
    // Validation/cloning can execute caller-owned accessors. Recheck after it.
    this.#assertPreviewCurrent(basis);
    this.#replace(owned, {}, basis);
    this.releaseScenePreview(basis);
  }
  async applyResourceScenePreview(basis: ScenePreviewBasis, nextScene: PosterDraftScene, resources: LocalAssetBytes = {}): Promise<void> {
    this.#assertPreviewCurrent(basis);
    const scene = clonePoster(nextScene), bytes = mergeBytes(this.bytes, resources);
    const state = this.#content(scene, this.#savedScene, [...this.#undo, this.scene].slice(-MAX_HISTORY), []);
    const admitted = this.#admit(state, bytes);
    await this.#validateRetained(admitted.state, admitted.bytes);
    this.#assertPreviewCurrent(basis);
    this.#publish(admitted); this.#changed(admitted.state.dirty);
  }
  releaseScenePreview(basis: ScenePreviewBasis): void { if (this.#preview?.basis === basis) this.#invalidatePreview(); }
  #content(scene = this.scene, savedScene = this.#savedScene, undo = this.#undo, redo = this.#redo, migrationSource = this.#migrationSource): DraftContent {
    return { version: scene.schemaVersion, scene, savedScene, undo, redo, dirty: !this.#cache.equal(scene, savedScene), ...(scene.schemaVersion !== 1 ? { migrationSource } : {}) };
  }
  #formalBudget(): PosterBudgetUsage {
    // Formal readability is governed by the immutable snapshot contract. A
    // complete local draft can be larger because it also retains savedScene.
    const scene = this.#cache.own(this.scene), snapshot = this.#cache.budget(scene);
    if (!snapshot.fits) throw new RangeError('正式快照超过 Host 字节预算。');
    const state = this.#content(scene), retained = this.#cache.collect(draftScenes(state), this.bytes);
    let draftBytes: number, draftBytesExact = true, draftBudgetError: string | undefined;
    try { draftBytes = this.#cache.encode(state, retained).length; }
    catch (error) {
      if (!(error instanceof RangeError)) throw error;
      draftBytes = expandedDraftBytes(state, retained); draftBytesExact = false; draftBudgetError = textOf(error);
    }
    this.#cache.retain([...draftScenes(state), this.#formal.scene]);
    const assetBytes = Object.values(retained).reduce((sum, data) => sum + data.byteLength, 0);
    return Object.freeze({ currentAssetBytes: assetBytes, retainedAssetBytes: assetBytes, maxRetainedAssetBytes: posterLimitsForVersion(this.scene.schemaVersion).totalAssetBytes,
      draftBytes, draftBytesExact, ...(draftBudgetError ? { draftBudgetError } : {}), maxDraftBytes: MAX_DRAFT_BYTES, snapshotBytes: snapshot.byteLength, maxSnapshotBytes: snapshot.maxByteLength,
      snapshotValueCount: snapshot.valueCount, maxSnapshotValueCount: snapshot.maxValueCount });
  }
  #admit(state: DraftContent, bytes: LocalAssetBytes): AdmittedDraft {
    if (state.version !== this.scene.schemaVersion) throw new Error('不能改变当前文档类型的格式版本，请新建对应版本海报后导入恢复包。');
    const cache = this.#cache.fork();
    state = { ...state, scene: cache.own(state.scene), savedScene: cache.own(state.savedScene), undo: state.undo.map(scene => cache.own(scene)), redo: state.redo.map(scene => cache.own(scene)),
      ...(state.migrationSource ? { migrationSource: state.migrationSource.map(source => Object.freeze({ ...source, ...('kind' in source ? {} : { identity: source.identity ? Object.freeze({ ...source.identity }) : null }), savedScene: cache.own(source.savedScene) })) } : {}) };
    const snapshot = cache.budget(state.scene);
    if (!snapshot.fits) throw new RangeError(`正式快照字节预算超限：${snapshot.byteLength} / ${snapshot.maxByteLength}（8 MiB）`);
    const inFlight = this.#inFlightScene ? cache.own(this.#inFlightScene) : null;
    const scenes = [...draftScenes(state), ...(inFlight ? [inFlight] : [])];
    for (const scene of scenes) if (!cache.budget(scene).fits) throw new RangeError('正式快照字节预算超限：保留场景超过 8 MiB');
    const retained = cache.collect(scenes, bytes);
    const encoded = cache.encode(state, retained);
    // A concurrent edit must remain admissible after captured A becomes the
    // saved base, even after A has fallen out of the 30-entry undo window.
    if (inFlight && state.savedScene !== inFlight) cache.encode({ ...state, savedScene: inFlight, dirty: !cache.equal(state.scene, inFlight) }, retained);
    const sum = (values: LocalAssetBytes) => Object.values(values).reduce((total, data) => total + data.byteLength, 0);
    const budget = Object.freeze({ currentAssetBytes: sum(cache.collect([state.scene], retained)), retainedAssetBytes: sum(retained), maxRetainedAssetBytes: posterLimitsForVersion(state.version).totalAssetBytes,
      draftBytes: encoded.length, draftBytesExact: true as const, maxDraftBytes: MAX_DRAFT_BYTES, snapshotBytes: snapshot.byteLength, maxSnapshotBytes: snapshot.maxByteLength, snapshotValueCount: snapshot.valueCount, maxSnapshotValueCount: snapshot.maxValueCount });
    cache.retain([...scenes, this.#formal.scene]);
    return { state, cache, bytes: retained, encoded, budget };
  }
  #publish(admitted: AdmittedDraft): void {
    this.#invalidatePreview();
    const state = admitted.state;
    // History may share a private node with the saved base or another position.
    // Never expose that frozen node through the intentionally mutable public API.
    this.scene = clonePoster(state.scene); this.#savedScene = state.savedScene; this.#undo = state.undo; this.#redo = state.redo; this.#cache = admitted.cache;
    this.#migrationSource = state.migrationSource ?? []; this.bytes = admitted.bytes; this.#budget = admitted.budget;
  }
  #fontAdmission(): ResourceAdmissionOptions { return { validateFontSources: this.#validateFontSources }; }
  async #validateRetained(state: DraftContent, bytes: LocalAssetBytes): Promise<void> {
    const checked = new Set<string>();
    for (const scene of draftScenes(state)) {
      // Reusing an admitted source does not establish that this scene's font
      // instances describe the actual bytes. Check every retained definition.
      await admitPosterFontSources(scene, bytes, this.#fontAdmission());
      if (this.#validateAssets && !Object.keys(scene.assets).every(id => checked.has(id))) {
        await this.#validateAssets(clonePoster(scene), copyBytes(bytes)); Object.keys(scene.assets).forEach(id => checked.add(id));
      }
    }
  }
  #changed(dirty: boolean) {
    this.#revision++;
    this.error = null;
    // The immediately published, validated admission already compared its
    // content with the saved base. Public reads still inspect live content.
    this.status = this.conflict ? '版本冲突，草稿已保留' : this.#saving ? '正在提交，新编辑保留为草稿' : dirty ? '未保存' : `已保存为 v${this.baseVersionIdx}，正在同步本地历史`;
    this.#notify();
    this.#cancelTimer();
    if (!dirty) {
      // Returning to the formal scene must replace any older Undo draft. The
      // queued write acknowledges this revision before reporting settled history.
      void this.flushDraft().catch(() => {});
      return;
    }
    this.#draftTimer = setTimeout(() => {
      this.#draftTimer = undefined;
      // flushDraft records the failure in visible state; the timer has no caller.
      void this.flushDraft().catch(() => {});
    }, 350);
  }

  apply(operations: readonly PosterOperation[], bytes: LocalAssetBytes = {}): void {
    this.#writable();
    try { this.replace(applyOperations(this.scene, operations), bytes); }
    catch (error) { this.#fail(error); throw error; }
  }

  replace(scene: PosterDraftScene, bytes: LocalAssetBytes = {}): void {
    this.#replace(scene, bytes);
  }
  #replace(scene: PosterDraftScene, bytes: LocalAssetBytes, basis?: ScenePreviewBasis): void {
    this.#writable();
    try {
      assertPosterScene(scene);
      const next = scene;
      if (next.schemaVersion !== this.scene.schemaVersion) throw new Error('不能改变当前文档类型的格式版本。');
      if (next.schemaVersion === 4 && this.scene.schemaVersion === 4) {
        for (const [id, source] of Object.entries(next.fontSources)) if (canonicalScene(source) !== canonicalScene(this.scene.fontSources[id])) throw new Error('新增或替换字体素材需要先异步准入并应用预览。');
        for (const [id, font] of Object.entries(next.fonts)) if (font.kind === 'user' && canonicalScene(font) !== canonicalScene(this.scene.fonts[id])) throw new Error('新增或替换字体实例需要先异步准入并应用预览。');
      }
      if (this.#cache.equal(this.scene, next)) { if (basis) this.#assertPreviewCurrent(basis); return; }
      const undo = [...this.#undo, this.scene].slice(-MAX_HISTORY);
      const state = this.#content(next, this.#savedScene, undo, []);
      const admitted = this.#admit(state, mergeBytes(this.bytes, bytes));
      if (basis) this.#assertPreviewCurrent(basis);
      this.#publish(admitted);
      this.#changed(admitted.state.dirty);
    } catch (error) { this.#fail(error); throw error; }
  }

  undo(): void {
    this.#writable();
    if (!this.canUndo) return;
    try {
      const state = this.#content(this.#undo.at(-1)!, this.#savedScene, this.#undo.slice(0, -1), [...this.#redo, this.scene]);
      const admitted = this.#admit(state, this.bytes); this.#publish(admitted); this.#changed(admitted.state.dirty);
    } catch (error) { this.#fail(error); throw error; }
  }

  redo(): void {
    this.#writable();
    if (!this.canRedo) return;
    try {
      const state = this.#content(this.#redo.at(-1)!, this.#savedScene, [...this.#undo, this.scene], this.#redo.slice(0, -1));
      const admitted = this.#admit(state, this.bytes); this.#publish(admitted); this.#changed(admitted.state.dirty);
    } catch (error) { this.#fail(error); throw error; }
  }

  async flushDraft(): Promise<void> {
    this.#live();
    if (this.#recoveryBlocked) throw new Error('合并恢复期间普通草稿写入已暂停。');
    if (this.readOnly) return;
    if (this.#draftUnread || this.#restoring) throw new Error('原草稿尚未恢复，不能覆盖。');
    this.#cancelTimer();
    const revision = this.#revision, baseVersionIdx = this.baseVersionIdx;
    let bytes: Uint8Array, state: DraftContent;
    try { state = this.#content(); const admitted = this.#admit(state, this.bytes); bytes = admitted.encoded; this.#budget = admitted.budget; this.#cache = admitted.cache; }
    catch (error) { this.#fail(error, '本地草稿保存失败'); throw error; }
    const dirty = state.dirty, format = draftFormat(state.version);
    const write = this.#draftQueue.then(async () => {
      this.#live();
      await this.host.saveDraft({ baseVersionIdx, format, bytes: Uint8Array.from(bytes).buffer, state: { dirty } });
      if (!this.#disposed && this.#revision === revision && !this.#saving) {
        this.error = null;
        this.status = this.conflict ? '版本冲突，草稿已保留' : this.dirty ? '本地草稿已保存' : `已保存为 v${this.baseVersionIdx}`;
        this.#notify();
      }
    });
    // A failed write must not poison later writes, but its own caller still rejects.
    this.#draftQueue = write.catch(() => {});
    try { await write; }
    catch (error) { this.#fail(error, '本地草稿保存失败'); throw error; }
  }

  async restoreDraft(): Promise<void> {
    this.#live();
    if (this.#recoveryBlocked) throw new Error('合并恢复不能采用普通旧草稿。');
    if (this.readOnly) return;
    if (this.#saving || this.#restoring || this.#loading || this.pendingInput || this.#preparing) throw new Error('请等待当前操作完成。');
    this.#invalidatePreview(); this.#cancelTimer(); this.#restoring = true;
    this.status = '正在恢复草稿'; this.#notify();
    try {
      await this.#draftQueue;
      const draft = await this.host.loadDraft({});
      this.#live();
      if (!draft || draft.bytes.byteLength === 0) { this.#originalDraft = null; this.#draftUnread = false; this.error = null; this.status = `已保存为 v${this.baseVersionIdx}`; return; }
      // Preserve the exact transport before parsing; even an unknown/corrupt
      // envelope must have a lossless escape path and must never be overwritten.
      this.#originalDraft = { bytes: Uint8Array.from(new Uint8Array(draft.bytes)), format: draft.format };
      if (!Number.isSafeInteger(draft.baseVersionIdx) || draft.baseVersionIdx < 0 || ![draftFormat(1), draftFormat(2), draftFormat(3), draftFormat(4)].includes(draft.format)) throw new Error('草稿格式不兼容，原草稿已保留。');
      const restored = decodeDraft(this.#originalDraft.bytes);
      if (draft.format !== draftFormat(restored.state.version) || restored.state.version !== this.scene.schemaVersion) throw new Error('草稿与文档格式版本不一致，请导出恢复包迁移。');
      if (!restored.state.dirty && draft.baseVersionIdx !== this.baseVersionIdx) { this.#draftUnread = false; this.error = null; this.status = `已保存为 v${this.baseVersionIdx}`; return; }
      if (restored.missingSavedAssetIds.length) {
        // Legacy M1 omitted bytes used only by savedScene. loadDraft is scoped
        // to this Host document; only its exact currently authorized formal base
        // can supplement them. Recovery-file provenance grants no blob access.
        if (!this.sourceIdentity || draft.baseVersionIdx !== this.#formal.baseVersionIdx || !sameScene(restored.state.savedScene, this.#formal.scene)) throw new Error('旧版草稿缺少已保存素材，当前授权基版不匹配。请先下载原始草稿备份。');
        const supplemental: LocalAssetBytes = {};
        for (const id of restored.missingSavedAssetIds) {
          const bytes = this.#formal.bytes[id];
          if (!bytes) throw new Error(`旧版草稿缺少已保存素材：${id}。请先下载原始草稿备份。`);
          supplemental[id] = bytes;
        }
        restored.bytes = mergeBytes(restored.bytes, supplemental);
      }
      const sameBase = draft.baseVersionIdx === this.baseVersionIdx;
      if (sameBase && !sameScene(restored.state.savedScene, this.#savedScene)) throw new Error('草稿保存基版内容与当前正式版本不一致，原草稿已保留。');
      const alreadyFormal = sameScene(restored.state.scene, this.#savedScene) && collectResourceEntries(restored.state.scene).every(({ id }) => {
        const restoredBytes = restored.bytes[id], formalBytes = this.bytes[id];
        return formalBytes && restoredBytes.length === formalBytes.length && restoredBytes.every((byte, index) => byte === formalBytes[index]);
      });
      const state = this.#content(restored.state.scene, sameBase || alreadyFormal ? this.#savedScene : restored.state.savedScene, restored.state.undo, restored.state.redo, restored.state.migrationSource ?? []);
      const admitted = this.#admit(state, mergeBytes(this.bytes, restored.bytes));
      await this.#validateRetained(state, admitted.bytes); this.#live();
      this.#publish(admitted);
      if (!alreadyFormal) this.baseVersionIdx = draft.baseVersionIdx;
      this.conflict = (!sameBase && !alreadyFormal) || (!!this.#pending && this.#pending.context.viewVersion?.versionIdx !== this.baseVersionIdx);
      this.#revision++; this.#draftUnread = false; this.#assetFailure = false; this.error = null;
      this.status = this.conflict ? '发现旧基版草稿，请先导出或查看最新版本' : this.dirty ? '本地草稿已恢复' : `已保存为 v${this.baseVersionIdx}`;
    } catch (error) { this.#draftUnread = true; this.#fail(error, '草稿恢复失败，原草稿已保留'); throw error; }
    finally { this.#restoring = false; this.#notify(); }
  }
  save(): Promise<void> {
    this.#writable(true);
    this.#invalidatePreview();
    if (this.pendingInput) return Promise.reject(new Error('请先完成文字输入，再保存版本。'));
    if (this.#saving) return this.#saving;
    if (this.conflict) { const error = new Error('正式版本已变化，请先导出草稿并重新打开最新版本。'); this.#fail(error, '版本冲突，草稿已保留'); return Promise.reject(error); }
    if (!this.dirty) return Promise.resolve();
    const scene = this.#cache.fork().own(this.scene), bytes = copyBytes(collectRetainedBytes([scene], this.bytes)), baseVersionIdx = this.baseVersionIdx;
    assertPosterSnapshotFitsHost(scene);
    this.#inFlightScene = scene;
    try { const admitted = this.#admit(this.#content(), this.bytes); this.#budget = admitted.budget; this.#cache = admitted.cache; }
    catch (error) { this.#inFlightScene = null; this.#fail(error); return Promise.reject(error); }
    this.status = '正在提交'; this.error = null;
    let committedVersion: number | null = null;
    const work = (async () => {
      try {
        // Persist recoverable bytes before issuing any leased CAS upload.
        await this.flushDraft();
        const snapshot = await materializePosterSnapshot(scene, bytes, async (data, mediaType) => {
          const ref = await this.host.storeBlob({ purpose: 'document_content', bytes: Uint8Array.from(data).buffer, contentType: mediaType });
          if (ref.size !== data.byteLength || ref.contentType !== mediaType) throw new Error('素材存储返回了不一致的元数据。');
          return createSBlob(ref.blobHash);
        }, this.#fontAdmission());
        this.#live();
        assertPosterSnapshotFitsHost(snapshot);
        const committed = await this.host.commitVersion({ snapshot: snapshot as unknown as SValue, baseVersionIdx });
        this.#live();
        if (!Number.isSafeInteger(committed.versionIdx) || committed.versionIdx < 0) throw new Error('平台返回了无效版本号。');
        this.baseVersionIdx = committed.versionIdx;
        committedVersion = committed.versionIdx;
        this.#savedScene = scene;
        this.#formal = { scene, bytes: copyBytes(bytes), baseVersionIdx: committed.versionIdx };
        if (this.#pending?.context.viewVersion?.versionIdx === committed.versionIdx) { this.#pending = null; this.conflict = false; }
        this.status = this.dirty ? `已保存为 v${committed.versionIdx}，另有本地编辑` : `已保存为 v${committed.versionIdx}`;
        // A is formal now. B and history remain local, with the advanced base.
        await this.flushDraft();
      } catch (error) {
        if (/conflict|current pointer|observed current|基线|基版|冲突/i.test(textOf(error))) this.conflict = true;
        this.#fail(error, committedVersion !== null ? `已保存为 v${committedVersion}，但本地草稿保存失败` : this.conflict ? '版本冲突，草稿已保留' : '保存失败，草稿已保留');
        throw error;
      } finally {
        this.#inFlightScene = null;
        this.#saving = null;
        // Every mutation admitted both the old and prospective saved base.
        if (!this.#disposed) {
          const admitted = this.#admit(this.#content(), this.bytes);
          this.bytes = admitted.bytes; this.#budget = admitted.budget; this.#cache = admitted.cache;
        }
        this.#notify();
      }
    })();
    this.#saving = work;
    this.#notify();
    return work;
  }

  /** An explicit Agent action saves the complete design before handing it off.
   * Freeze mutations while draining an older save, whose captured scene may not
   * include the latest edits. Failed storage and CAS conflicts keep the draft. */
  prepareForAgent(): Promise<{ versionIdx: number }> {
    this.#invalidatePreview();
    if (this.#preparing) return this.#preparing;
    const work = (async () => {
      await this.whenReady();
      this.#writable(true);
      if (this.pendingInput) throw new Error('请先完成文字输入，再让 Agent 处理。');
      if (this.#saving) await this.#saving;
      await this.save();
      this.#writable(true);
      if (this.pendingInput || this.dirty || this.conflict) throw new Error('画布尚未同步完成，草稿已保留。请保存成功后重试 Agent。');
      return { versionIdx: this.baseVersionIdx };
    })();
    this.#preparing = work.finally(() => { this.#preparing = null; this.#notify(); });
    this.#notify();
    return this.#preparing;
  }

  async acceptSnapshot(snapshot: PosterSnapshot, context: ViewContext): Promise<boolean> {
    this.#live();
    const version = context.viewVersion?.versionIdx;
    if (version !== this.baseVersionIdx) this.#invalidatePreview();
    assertPosterSnapshot(snapshot);
    assertPosterSnapshotFitsHost(snapshot);
    if (snapshot.schemaVersion !== this.scene.schemaVersion) throw new Error('正式版本与文档格式版本不一致。');
    if (version === undefined) throw new Error('正式快照没有版本号。');
    this.readOnly = context.readOnly;
    if (version === this.baseVersionIdx) return true;
    // Text and IME input stays in the editor until completion. Keep its original
    // version boundary even while the committed scene itself still looks clean.
    if (this.#recoveryBlocked || this.dirty || this.pendingInput || this.#saving || this.#restoring || this.#draftUnread) {
      this.#pending = { snapshot, context };
      this.conflict = true;
      this.status = '正式版本已更新，当前草稿已保留'; this.#notify();
      return false;
    }
    this.#cancelTimer();
    this.#cache = new RetainedDraftCache();
    this.scene = toDraftScene(snapshot); this.bytes = {}; this.#savedScene = this.#cache.own(this.scene);
    this.baseVersionIdx = version; this.readOnly = context.readOnly;
    this.#undo = []; this.#redo = []; this.#migrationSource = []; this.#originalDraft = null; this.#pending = null; this.conflict = false; this.error = null;
    this.#revision++;
    this.#loading = collectResourceEntries(snapshot).length > 0;
    this.#assetFailure = false;
    this.status = this.#loading ? '正在加载最新版本素材' : this.readOnly ? '只读' : `已保存为 v${version}`;
    // Host advances its blob allowlist only after the loadSnapshot ACK. Defer
    // reads until the response crossed MessagePort; block edits/export meanwhile.
    const revision = this.#revision;
    this.#ready = this.#loading ? (async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
      try {
        this.#live();
        const afterAcknowledgement: HostImplementation = { ...this.host, readBlob: async request => {
          const delays = [20, 50, 100, 250, 500];
          for (let attempt = 0; ; attempt++) {
            this.#live();
            try { return await this.host.readBlob(request); }
            catch (error) {
              // The same resource can briefly be denied while the Host handles
              // our just-sent ACK. Other failures retain their original meaning.
              if (textOf(error) !== '此视图无权读取该内容引用。' || attempt >= delays.length) throw error;
              await new Promise(resolve => setTimeout(resolve, delays[attempt]));
            }
          }
        } };
        const loaded = await hydratePosterSnapshot(snapshot, afterAcknowledgement, this.#fontAdmission());
        await this.#validateAssets?.(loaded.scene, loaded.bytes);
        this.#live();
        if (this.#revision !== revision) return;
        this.bytes = loaded.bytes;
        this.#formal = { scene: this.#savedScene, bytes: copyBytes(this.bytes), baseVersionIdx: version };
        this.#budget = this.#formalBudget();
        this.#loading = false;
        this.status = this.readOnly ? '只读' : `已保存为 v${version}`;
        this.#notify();
      } catch (error) {
        if (this.#revision === revision) { this.#loading = false; this.#assetFailure = true; this.#fail(error, '最新版本素材加载失败，请重新打开'); }
        throw error;
      }
    })() : Promise.resolve();
    if (!this.#loading) {
      this.#formal = { scene: this.#savedScene, bytes: {}, baseVersionIdx: version };
      this.#budget = this.#formalBudget();
    }
    // The view lifecycle has no caller waiting for deferred reads; failures are
    // visible and whenReady/export still reject rather than exporting blanks.
    void this.#ready.catch(() => {});
    this.#notify();
    return true;
  }

  async exportNative(): Promise<Uint8Array> {
    this.#live();
    if (this.pendingInput) throw new Error('请先完成文字输入，再导出。');
    await this.whenReady();
    const bytes = await exportNativePoster(clonePoster(this.scene), copyBytes(collectRetainedBytes([this.scene], this.bytes)), this.#fontAdmission());
    if (bytes.byteLength > MAX_DOWNLOAD_BYTES) throw new RangeError('原生文件超过 Host 下载上限。');
    return bytes;
  }

  async importNative(bytes: Uint8Array): Promise<void> {
    const candidate = await this.prepareNativeImport(bytes);
    try {
      if (candidate.needsTextLayoutReview) throw new Error('旧版海报迁入 v4 必须先审查文字布局预览，再明确应用。');
      this.applyPreparedImport(candidate);
    } catch (error) { this.#fail(error, '导入失败，当前海报未替换'); throw error; }
    finally { this.cancelPreparedImport(candidate); }
  }

  async prepareNativeImport(bytes: Uint8Array): Promise<PreparedPosterImport> {
    const preview = this.captureScenePreview();
    try {
      const input = Uint8Array.from(bytes), imported = await importNativePoster(input, this.#fontAdmission());
      const sourceScene = clonePoster(imported.scene), needsTextLayoutReview = sourceScene.schemaVersion < 4 && preview.scene.schemaVersion === 4;
      const scene = migratePosterScene(sourceScene, preview.scene.schemaVersion);
      const sources: MigrationSource[] = [...this.#migrationSource];
      if (needsTextLayoutReview) sources.push({ kind: 'file', format: 'native', digest: await sha256Hex(input), savedScene: sourceScene });
      if (sources.length > MAX_MIGRATION_SOURCES) throw new Error('迁移来源历史超过上限，当前文档未替换。');
      const same = this.#cache.equal(scene, this.scene);
      const state = this.#content(scene, this.#savedScene, same ? this.#undo : [...this.#undo, this.scene].slice(-MAX_HISTORY), same ? this.#redo : [], sources);
      const admitted = this.#admit(state, mergeBytes(this.bytes, imported.assets));
      await this.#validateRetained(admitted.state, admitted.bytes);
      this.#assertPreviewCurrent(preview.basis);
      return this.#preparedImport('native', preview.basis, sourceScene, admitted, needsTextLayoutReview);
    } catch (error) { this.releaseScenePreview(preview.basis); this.#fail(error, '导入准备失败，当前海报未替换'); throw error; }
  }

  #preparedImport(kind: PreparedPosterImport['kind'], basis: ScenePreviewBasis, sourceScene: PosterDraftScene, admitted: AdmittedDraft, needsTextLayoutReview: boolean, originalSourceBytes?: LocalAssetBytes): PreparedPosterImport {
    const sourceBytes = copyBytes(collectRetainedBytes([sourceScene], originalSourceBytes ?? admitted.bytes));
    const candidate: PreparedPosterImport = Object.freeze({ kind, basis, sourceScene: clonePoster(sourceScene), sourceBytes: copyBytes(sourceBytes), sourceVersion: sourceScene.schemaVersion,
      targetVersion: admitted.state.version, scene: clonePoster(admitted.state.scene), bytes: copyBytes(admitted.bytes), needsTextLayoutReview });
    this.#preparedImports.set(candidate, { admitted, sourceCanonical: canonicalScene(sourceScene), sceneCanonical: canonicalScene(admitted.state.scene), bytes: copyBytes(admitted.bytes), sourceBytes });
    return candidate;
  }

  /** A transfer's original payload supplies provenance; source identity is never guessed. */
  async prepareTransferImport(basis: ScenePreviewBasis, nextScene: PosterDraftScene, resources: LocalAssetBytes, source: { format: 'clipboard' | 'component'; payload: Uint8Array }): Promise<PreparedPosterImport> {
    this.#assertPreviewCurrent(basis);
    const scene = clonePoster(nextScene), input = Uint8Array.from(source.payload), incoming = copyBytes(resources), format = source.format;
    if (format !== 'clipboard' && format !== 'component') throw new Error('迁入文件格式不支持。');
    try {
      const parsed = format === 'component' ? await importNativePoster(input, this.#fontAdmission()) : (() => {
        const clipboard = decodePosterClipboard(new TextDecoder('utf-8', { fatal: true }).decode(input));
        if (!clipboard) throw new Error('海报剪贴板数据无效。');
        return { scene: clipboard.scene, assets: clipboard.bytes };
      })();
      const needsTextLayoutReview = parsed.scene.schemaVersion < 4 && scene.schemaVersion === 4;
      const sources: MigrationSource[] = [...this.#migrationSource];
      if (needsTextLayoutReview) sources.push({ kind: 'file', format, digest: await sha256Hex(input), savedScene: clonePoster(parsed.scene) });
      if (sources.length > MAX_MIGRATION_SOURCES) throw new Error('迁移来源历史超过上限，当前文档未替换。');
      const state = this.#content(scene, this.#savedScene, [...this.#undo, this.scene].slice(-MAX_HISTORY), [], sources);
      // Exact original provenance joins the same immutable-ID graph. A collision
      // is rejected instead of relabelling or silently dropping source evidence.
      const bytes = mergeBytes(mergeBytes(this.bytes, incoming), needsTextLayoutReview ? parsed.assets : {});
      const admitted = this.#admit(state, bytes);
      await this.#validateRetained(admitted.state, admitted.bytes);
      this.#assertPreviewCurrent(basis);
      const candidate = this.#preparedImport(format, basis, parsed.scene, admitted, needsTextLayoutReview, parsed.assets);
      return candidate;
    } catch (error) { this.releaseScenePreview(basis); this.#fail(error, '组件导入准备失败，当前海报未替换'); throw error; }
  }

  applyPreparedImport(candidate: PreparedPosterImport): void {
    const prepared = this.#preparedImports.get(candidate);
    if (!prepared) throw new Error('导入预览已失效，请重新读取文件。');
    try {
      this.#assertPreviewCurrent(candidate.basis);
      if (candidate.kind === 'recovery' && this.recoveryImportBlockedReason) throw new Error(this.recoveryImportBlockedReason);
      if (canonicalScene(candidate.sourceScene) !== prepared.sourceCanonical || canonicalScene(candidate.scene) !== prepared.sceneCanonical
        || !samePreviewBytes(candidate.bytes, prepared.bytes) || !samePreviewBytes(candidate.sourceBytes, prepared.sourceBytes)) throw new Error('导入预览内容已改变，请重新读取文件。');
      // Recheck after caller-owned getters have been evaluated. Only the private,
      // fully admitted graph is published; rendered copies never become authority.
      this.#assertPreviewCurrent(candidate.basis);
      this.#publish(prepared.admitted); this.#changed(prepared.admitted.state.dirty);
    } finally { this.cancelPreparedImport(candidate); }
  }

  cancelPreparedImport(candidate: PreparedPosterImport): void {
    this.#preparedImports.delete(candidate); this.releaseScenePreview(candidate.basis);
  }

  async exportOriginalDraft(): Promise<{ bytes: Uint8Array; filename: string; contentType: string }> {
    this.#live();
    if (!this.#originalDraft) throw new Error('没有已读取的原始草稿。');
    if (this.#originalDraft.bytes.length > MAX_DOWNLOAD_BYTES) throw new Error('原始草稿超过 Host 下载上限。');
    const recognized = /^unidocs\.poster\.draft\/v[1234]$/.test(this.#originalDraft.format);
    return { bytes: Uint8Array.from(this.#originalDraft.bytes), filename: recognized ? 'poster-original-draft.zip' : 'poster-original-draft.bin', contentType: recognized ? 'application/zip' : 'application/octet-stream' };
  }

  async exportRecovery(): Promise<Uint8Array> {
    this.#live(); await this.whenReady();
    if (!this.canExportRecovery) throw new Error('请完成当前输入、保存或草稿恢复；恢复失败时可下载原始草稿。');
    const state = this.#content(clonePoster(this.scene)), bytes = copyBytes(collectRetainedBytes(draftScenes(state), this.bytes));
    await this.#validateRetained(state, bytes);
    return encodeRecovery({ source: { identity: this.sourceIdentity, baseVersionIdx: this.baseVersionIdx, savedScene: clonePoster(state.savedScene) },
      scene: state.scene, undo: clonePoster(state.undo), redo: clonePoster(state.redo), migrationSource: clonePoster(state.migrationSource ?? []) }, bytes);
  }

  async importRecovery(bytes: Uint8Array): Promise<void> {
    const candidate = await this.prepareRecoveryImport(bytes);
    try {
      if (candidate.needsTextLayoutReview) throw new Error('旧版恢复包迁入 v4 必须先审查文字布局预览，再明确应用。');
      this.applyPreparedImport(candidate);
    } catch (error) { this.#fail(error, '恢复包导入失败，当前海报未替换'); throw error; }
    finally { this.cancelPreparedImport(candidate); }
  }

  async prepareRecoveryImport(bytes: Uint8Array): Promise<PreparedPosterImport> {
    this.#live();
    const blocked = this.recoveryImportBlockedReason;
    if (blocked) throw new Error(blocked);
    const preview = this.captureScenePreview();
    try {
      const imported = decodeRecovery(Uint8Array.from(bytes)), content = imported.content;
      const migrationSource = [content.source, ...content.migrationSource];
      if (migrationSource.length > MAX_MIGRATION_SOURCES) throw new Error('迁移来源历史超过上限，当前文档未替换。');
      // The target's own authoritative savedScene and Host base are retained.
      // Source identities describe provenance only and never grant CAS access.
      const migrate = (scene: PosterDraftScene) => migratePosterScene(scene, preview.scene.schemaVersion);
      const state = this.#content(migrate(content.scene), this.#savedScene,
        content.undo.map(migrate), content.redo.map(migrate), migrationSource);
      const admitted = this.#admit(state, mergeBytes(this.bytes, imported.bytes));
      await this.#validateRetained(admitted.state, admitted.bytes);
      this.#live();
      if (!this.isScenePreviewCurrent(preview.basis) || this.recoveryImportBlockedReason) throw new Error('导入期间目标海报状态发生变化，请重试导入。');
      return this.#preparedImport('recovery', preview.basis, content.scene, admitted, content.scene.schemaVersion < 4 && preview.scene.schemaVersion === 4);
    } catch (error) { this.releaseScenePreview(preview.basis); this.#fail(error, '恢复包导入准备失败，当前海报未替换'); throw error; }
  }

  #mergeFrame(): MergeSessionFrame {
    this.#live();
    if (this.scene.schemaVersion !== 4) throw new Error('安全合并仅支持 v4 海报。');
    const revision = this.#revision, baseVersionIdx = this.baseVersionIdx, scene = clonePoster(this.scene), bytes = copyBytes(this.bytes), canonical = canonicalScene(scene);
    return { scene, bytes, baseVersionIdx, assertCurrent: () => {
      this.#live();
      if (this.readOnly || this.#loading || this.#assetFailure || this.pendingInput || this.#revision !== revision || this.baseVersionIdx !== baseVersionIdx || canonicalScene(this.scene) !== canonical || !samePreviewBytes(this.bytes, bytes)) throw new Error('合并期间画布、资源或连接已变化。');
    } };
  }
  async #createRecoveryController(): Promise<PosterMergeController> {
    if (this.#recovery) return this.#recovery;
    if (!this.recoveryAvailable || !this.sourceIdentity || this.pendingInput || this.#saving || this.#preparing || this.#restoring || this.#draftUnread) throw new Error('当前状态不能开始安全合并恢复。');
    this.#live(); this.#recoveryBlocked = true; this.#cancelTimer(); this.#invalidatePreview();
    const frame = this.#mergeFrame();
    const [{ PosterMergeController }, { recoveryHost }] = await Promise.all([import('./merge-controller.js'), import('./merge-host.js')]); frame.assertCurrent();
    await this.#draftQueue; frame.assertCurrent();
    this.#recovery = new PosterMergeController(recoveryHost(this.host), {
      ...this.sourceIdentity, epoch: this.#recoveryEpoch,
      frame: () => this.#mergeFrame(), exportSource: () => this.exportRecovery(), assertLive: () => this.#live(),
      admit: async (scene, bytes) => { assertPosterSnapshotFitsHost(scene); await admitPosterFontSources(scene, bytes, this.#fontAdmission()); this.#live(); await this.#validateAssets?.(clonePoster(scene), copyBytes(bytes)); this.#live(); },
      persistAdoptedFormalDraft: check => this.#persistAdoptedFormalDraft(check),
      commit: (scene, bytes, receipt, check) => this.#commitRecovery(scene, bytes, receipt, check),
      notify: (message, blocked) => { this.#live(); this.#recoveryBlocked = blocked; this.status = message; this.error = this.#recovery?.error ?? null; this.#notify(); },
    });
    this.#notify(); return this.#recovery;
  }
  async beginRecoveryMerge(): Promise<void> {
    this.#writable();
    // A terminal review is only a backup from here on. Keep its downloads, but
    // start a fresh operation and frame for the next conflict in this session.
    if (this.#recovery?.phase === 'complete') {
      this.#recovery.dispose(); this.#completedRecoveries.push(this.#recovery); this.#recovery = null;
    }
    try { await (await this.#createRecoveryController()).begin(); }
    catch (error) { if (!this.#recovery) this.#recoveryBlocked = false; this.#fail(error, '安全合并恢复未完成，原草稿已保留'); throw error; }
  }
  async resumeRecoveryMerge(handoff: RecoveryHandoff, snapshot: PosterSnapshot, context: ViewContext): Promise<void> {
    this.#recoveryBlocked = true; this.#cancelTimer(); this.#invalidatePreview();
    try {
      const current = this.#mergeFrame(), bytes = encodeSValue(snapshot as unknown as SValue), snapshotDigest = `sha256:${await sha256Hex(bytes)}` as const; current.assertCurrent();
      const version = context.viewVersion;
      if (!version) throw new Error('恢复采用缺少正式版本。');
      const controller = await this.#createRecoveryController(); current.assertCurrent();
      await controller.resume(handoff, { documentId: context.document.documentId, documentType: context.document.documentType, documentContractIdx: version.documentContractIdx, versionIdx: version.versionIdx, snapshotDigest, snapshotByteLength: bytes.byteLength });
    } catch (error) { this.#fail(error, '恢复数据已保留，请重新核对恢复状态'); throw error; }
  }
  async #persistAdoptedFormalDraft(check: () => void): Promise<void> {
    const formal = this.#formal, baseVersionIdx = this.baseVersionIdx;
    const current = () => {
      check();
      if (!this.#recoveryBlocked || this.#saving || this.#pending || this.#formal !== formal || formal.baseVersionIdx !== baseVersionIdx
        || !sameScene(this.scene, formal.scene) || !samePreviewBytes(this.bytes, formal.bytes)) throw new Error('确认的正式版本已变化，不能完成草稿核对。');
    };
    current(); await this.#draftQueue; current();
    // The adopted formal version is already loaded. Keep old B/L and unknown
    // attempts in their recovery records, and never import their Undo into R.
    const admitted = this.#admit(this.#content(formal.scene, formal.scene, [], [], []), formal.bytes);
    await this.#validateRetained(admitted.state, admitted.bytes); current();
    const format = draftFormat(formal.scene.schemaVersion), bytes = Uint8Array.from(admitted.encoded);
    await this.host.saveDraft({ baseVersionIdx, format, bytes: bytes.slice().buffer, state: { dirty: false } }); current();
    const readback = await this.host.loadDraft({}); current();
    const metadata = readback?.state;
    const clean = !!metadata && typeof metadata === 'object' && !Array.isArray(metadata) && 'dirty' in metadata && metadata.dirty === false;
    if (!readback || readback.baseVersionIdx !== baseVersionIdx || readback.format !== format || !clean
      || readback.bytes.byteLength !== bytes.byteLength || new Uint8Array(readback.bytes).some((byte, index) => byte !== bytes[index])) {
      throw new Error('当前正式草稿回读不一致，恢复包仍保留，请重试核对。');
    }
    // Scene, bytes and formal identity are unchanged, so the captured merge
    // frame remains valid until the subsequent Host ready proof is read back.
    this.#publish(admitted); this.#originalDraft = null; this.#draftUnread = false; this.conflict = false;
  }
  async #commitRecovery(scene: PosterDraftScene, bytes: LocalAssetBytes, receipt: RecoveryMergeReceipt, check: () => void): Promise<{ versionIdx: number; journalUnavailable?: boolean }> {
    let submitted = false;
    try {
      check(); if (!this.#recoveryBlocked || this.#saving || this.#formal.baseVersionIdx !== this.baseVersionIdx) throw new Error('合并提交不属于当前正式基版。');
      const baseVersionIdx = this.baseVersionIdx;
      const admitted = this.#admit(this.#content(scene, this.#formal.scene, [this.#formal.scene], [], []), mergeBytes(this.#formal.bytes, bytes));
      await this.#validateRetained(admitted.state, admitted.bytes); check();
      const snapshot = await materializePosterSnapshot(scene, bytes, async (data, contentType) => {
        check(); const ref = await this.host.storeBlob({ purpose: 'document_content', bytes: Uint8Array.from(data).buffer, contentType }); check();
        if (ref.size !== data.byteLength || ref.contentType !== contentType) throw new Error('素材存储返回元数据不一致。'); return createSBlob(ref.blobHash);
      }, this.#fontAdmission()); check(); assertPosterSnapshotFitsHost(snapshot);
      submitted = true;
      const result = await (this.host as unknown as MergeCommitHost).commitVersion({ snapshot: snapshot as unknown as SValue, baseVersionIdx, recoveryMergeReceipt: receipt }); check();
      if (!Number.isSafeInteger(result.versionIdx) || result.versionIdx < 0) throw new Error('平台返回了无效版本号。');
      this.#publish(admitted); this.baseVersionIdx = result.versionIdx; this.#savedScene = this.#cache.own(scene);
      this.#formal = { scene: this.#savedScene, bytes: copyBytes(collectRetainedBytes([scene], bytes)), baseVersionIdx: result.versionIdx };
      this.#pending = null; this.conflict = false; this.#revision++; this.#originalDraft = null;
      let journalUnavailable = result.recoveryCommit?.journal === 'unavailable';
      // The version is authoritative even if the following ordinary local draft
      // fails. Old B history remains only in the source pin; Undo returns to R.
      try {
        const saved = this.#admit(this.#content(), this.bytes); this.#budget = saved.budget; this.#cache = saved.cache;
        await this.host.saveDraft({ baseVersionIdx: result.versionIdx, format: draftFormat(scene.schemaVersion), bytes: Uint8Array.from(saved.encoded).buffer, state: { dirty: false } }); this.#live();
      } catch { journalUnavailable = true; }
      this.#notify(); return { versionIdx: result.versionIdx, journalUnavailable };
    } catch (error) {
      if (!submitted && error instanceof Error) Object.defineProperty(error, 'recoveryNotSubmitted', { value: true });
      throw error;
    }
  }

  /** Explicit recovery action, after the user has retained a native backup. */
  async discardDraft(): Promise<void> {
    this.#live();
    if (this.#recoveryBlocked || this.readOnly || this.#saving || this.#preparing || this.#restoring || this.#loading) throw new Error('当前状态不能清除草稿。');
    this.#invalidatePreview(); this.#cancelTimer();
    this.#restoring = true;
    try {
      await this.#draftQueue;
      await this.host.saveDraft({ baseVersionIdx: this.baseVersionIdx, format: draftFormat(this.scene.schemaVersion), bytes: new ArrayBuffer(0), state: { cleared: true } });
      this.#live();
      // This iframe's write base has intentionally not been rebased. Reopening
      // creates a new Host context from the current formal version.
      this.readOnly = true;
      this.#draftUnread = false;
      this.#originalDraft = null;
      this.error = null;
      this.status = '本地草稿已清除，请重新打开最新版本';
    } catch (error) { this.#fail(error, '清除草稿失败，原草稿仍保留'); throw error; }
    finally { this.#restoring = false; this.#notify(); }
  }

  dispose(): void { this.#recovery?.dispose(); for (const recovery of this.#completedRecoveries) recovery.dispose(); this.#completedRecoveries = []; this.#invalidatePreview(); this.#disposed = true; this.#cancelTimer(); this.#listeners.clear(); this.#cache.clear(); }
}
