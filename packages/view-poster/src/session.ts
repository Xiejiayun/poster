import type { SValue } from '@unidocs/protocol';
import type { ViewContext } from '@unidocs/protocol-platform';
import type { HostImplementation } from '@unidocs/view-client';
import { createSBlob } from '@unidocs/svalue-codec';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  applyOperations, assertPosterScene, assertPosterSnapshot, clonePoster, exportNativePoster,
  hydratePosterSnapshot as hydrateSnapshot, importNativePoster, materializePosterSnapshot, POSTER_LIMITS,
  validateAssetBytes, toDraftScene,
  type LocalAssetBytes, type PosterDraftScene, type PosterOperation, type PosterSnapshot,
} from '@unidocs/doctype-poster';

const DRAFT_FORMAT = 'unidocs.poster.draft/v1';
const MAX_DRAFT_BYTES = 8 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024;
const MAX_HISTORY = 30;
const copyBytes = (bytes: LocalAssetBytes): LocalAssetBytes => Object.fromEntries(Object.entries(bytes).map(([id, data]) => [id, Uint8Array.from(data)]));
const textOf = (error: unknown) => error instanceof Error ? error.message : String(error);
function canonicalScene(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalScene).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalScene((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
// Canonical CBOR reorders map keys. Map insertion order must never turn an
// unchanged reopened version into a dirty draft (array order remains meaningful).
const sameScene = (a: PosterDraftScene, b: PosterDraftScene) => canonicalScene(a) === canonicalScene(b);

function neededBytes(scenes: readonly PosterDraftScene[], bytes: LocalAssetBytes): LocalAssetBytes {
  const ids = new Set(scenes.flatMap(scene => Object.keys(scene.assets)));
  const result: LocalAssetBytes = {};
  let size = 0;
  for (const id of ids) {
    const data = bytes[id];
    if (!(data instanceof Uint8Array)) throw new Error(`图片字节缺失：${id}`);
    size += data.byteLength;
    if (size > POSTER_LIMITS.totalAssetBytes) throw new RangeError('图片与撤销历史超过本地草稿容量，请导出后减少图片。');
    result[id] = data;
  }
  for (const scene of scenes) validateAssetBytes(scene, result);
  return result;
}

function mergeBytes(current: LocalAssetBytes, incoming: LocalAssetBytes): LocalAssetBytes {
  const next = { ...current };
  for (const [id, bytes] of Object.entries(incoming)) {
    const previous = next[id];
    // Asset IDs identify immutable bytes, including while they live in Undo.
    if (previous && (previous.length !== bytes.length || previous.some((byte, index) => byte !== bytes[index]))) {
      throw new Error(`图片标识已被使用，请为替换图片分配新标识：${id}`);
    }
    next[id] = Uint8Array.from(bytes);
  }
  return next;
}

interface DraftState {
  version: 1;
  scene: PosterDraftScene;
  savedScene: PosterDraftScene;
  undo: PosterDraftScene[];
  redo: PosterDraftScene[];
  assets: { id: string; path: string; byteLength: number }[];
  dirty: boolean;
}

function encodeDraft(scene: PosterDraftScene, savedScene: PosterDraftScene, undo: PosterDraftScene[], redo: PosterDraftScene[], bytes: LocalAssetBytes, dirty: boolean): Uint8Array {
  const kept = neededBytes([scene, ...undo, ...redo], bytes);
  const files: Record<string, Uint8Array> = {};
  const assets = Object.entries(kept).map(([id, data], index) => {
    const path = `assets/${index}.bin`;
    files[path] = data;
    return { id, path, byteLength: data.byteLength };
  });
  const state: DraftState = { version: 1, scene, savedScene, undo, redo, assets, dirty };
  const metadata = strToU8(JSON.stringify(state));
  if (metadata.byteLength > MAX_DRAFT_BYTES) throw new RangeError('草稿编辑历史超过本地保存上限。');
  files['draft.json'] = metadata;
  const encoded = zipSync(files, { level: 6 });
  if (encoded.byteLength > MAX_DRAFT_BYTES) throw new RangeError('草稿超过本地保存上限。');
  return encoded;
}

function decodeDraft(bytes: Uint8Array): { state: DraftState; bytes: LocalAssetBytes } {
  if (!bytes.length || bytes.byteLength > MAX_DRAFT_BYTES) throw new RangeError('草稿文件大小无效。');
  const seen = new Set<string>();
  let size = 0;
  const files = unzipSync(bytes, { filter(file) {
    if (seen.has(file.name) || !(file.name === 'draft.json' || /^assets\/\d+\.bin$/.test(file.name))) throw new Error('草稿包含无效或重复路径。');
    seen.add(file.name);
    size += file.originalSize;
    if (file.originalSize > MAX_DRAFT_BYTES || size > MAX_DRAFT_BYTES + POSTER_LIMITS.totalAssetBytes) throw new RangeError('草稿解压后超过上限。');
    return true;
  } });
  if (!files['draft.json']) throw new Error('草稿缺少内容。');
  const state = JSON.parse(strFromU8(files['draft.json'])) as DraftState;
  if (state.version !== 1 || typeof state.dirty !== 'boolean' || !Array.isArray(state.undo) || !Array.isArray(state.redo) || state.undo.length > MAX_HISTORY || state.redo.length > MAX_HISTORY || !Array.isArray(state.assets) || state.assets.length > POSTER_LIMITS.assets * (MAX_HISTORY + 1)) throw new Error('草稿格式不支持。');
  for (const scene of [state.scene, state.savedScene, ...state.undo, ...state.redo]) assertPosterScene(scene);
  const result: LocalAssetBytes = {};
  const paths = new Set(['draft.json']);
  for (const asset of state.assets) {
    if (typeof asset.id !== 'string' || !asset.id || Object.hasOwn(result, asset.id) || !/^assets\/\d+\.bin$/.test(asset.path) || paths.has(asset.path)) throw new Error('草稿图片索引无效。');
    const data = files[asset.path];
    if (!data || data.byteLength !== asset.byteLength) throw new Error('草稿图片损坏。');
    paths.add(asset.path);
    Object.defineProperty(result, asset.id, { value: data, enumerable: true, configurable: true, writable: true });
  }
  if (paths.size !== Object.keys(files).length) throw new Error('草稿含未声明文件。');
  return { state, bytes: neededBytes([state.scene, ...state.undo, ...state.redo], result) };
}

export async function hydratePosterSnapshot(snapshot: PosterSnapshot, host: HostImplementation): Promise<{ scene: PosterDraftScene; bytes: LocalAssetBytes }> {
  assertPosterSnapshot(snapshot);
  const hydrated = await hydrateSnapshot(snapshot, async blob => {
    const metadata = Object.values(snapshot.assets).find(asset => asset.blob.hash === blob.hash)!;
    const result = await host.readBlob({ blob: { blobHash: blob.hash, size: metadata.byteLength, contentType: metadata.mediaType }, range: null });
    if (!result.complete || result.contentType !== metadata.mediaType) throw new Error('图片读取不完整或格式不匹配。');
    return new Uint8Array(result.bytes);
  });
  return { scene: hydrated.scene, bytes: hydrated.assets };
}

/** One editable scene, one serialized draft writer, and an explicit version boundary. */
export class PosterSession {
  scene: PosterDraftScene;
  bytes: LocalAssetBytes;
  baseVersionIdx: number;
  readOnly: boolean;
  status = '已保存';
  error: string | null = null;
  conflict = false;
  /** Owned by the text input layer, including IME composition. */
  pendingInput = false;
  readonly host: HostImplementation;
  #savedScene: PosterDraftScene;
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

  constructor(options: { host: HostImplementation; scene: PosterDraftScene; bytes?: LocalAssetBytes; baseVersionIdx: number; readOnly?: boolean; validateAssets?: (scene: PosterDraftScene, bytes: LocalAssetBytes) => Promise<void> }) {
    assertPosterScene(options.scene);
    if (!Number.isSafeInteger(options.baseVersionIdx) || options.baseVersionIdx < 0) throw new Error('海报缺少有效基版。');
    this.host = options.host;
    this.scene = clonePoster(options.scene);
    this.bytes = copyBytes(neededBytes([this.scene], options.bytes ?? {}));
    this.#savedScene = clonePoster(this.scene);
    this.baseVersionIdx = options.baseVersionIdx;
    this.readOnly = options.readOnly ?? false;
    this.#validateAssets = options.validateAssets;
    if (this.readOnly) this.status = '只读';
  }

  get dirty(): boolean { return !sameScene(this.scene, this.#savedScene); }
  get savedPageCount(): number { return this.#savedScene.pageOrder.length; }
  get preparing(): boolean { return this.#preparing !== null; }
  get canUndo(): boolean { return !this.readOnly && !this.#draftUnread && !this.#loading && !this.#assetFailure && !this.#restoring && this.#undo.length > 0; }
  get canRedo(): boolean { return !this.readOnly && !this.#draftUnread && !this.#loading && !this.#assetFailure && !this.#restoring && this.#redo.length > 0; }
  get saving(): boolean { return this.#saving !== null; }
  get loading(): boolean { return this.#loading; }
  whenReady(): Promise<void> { return this.#ready; }
  subscribe(listener: () => void): () => void { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; }
  #notify() { if (!this.#disposed) for (const listener of this.#listeners) listener(); }
  #live() { if (this.#disposed) throw new Error('此海报已关闭。'); }
  #writable(preparation = false) { this.#live(); if (this.readOnly) throw new Error('历史或预览视图只读。'); if (this.#preparing && !preparation) throw new Error('正在为 Agent 保存画布，请稍候再编辑。'); if (this.#loading || this.#assetFailure) throw new Error('素材尚未加载完成，请等待或重新打开海报。'); if (this.#restoring || this.#draftUnread) throw new Error('草稿恢复未完成，请重试恢复后编辑。'); }
  #fail(error: unknown, label = '操作失败') { this.error = textOf(error); this.status = label; this.#notify(); }
  #cancelTimer() { if (this.#draftTimer) clearTimeout(this.#draftTimer); this.#draftTimer = undefined; }
  #changed() {
    this.#revision++;
    this.error = null;
    this.status = this.conflict ? '版本冲突，草稿已保留' : this.#saving ? '正在提交，新编辑保留为草稿' : this.dirty ? '未保存' : `已保存为 v${this.baseVersionIdx}`;
    this.#notify();
    this.#cancelTimer();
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
    this.#writable();
    try {
      assertPosterScene(scene);
      const next = clonePoster(scene);
      const undo = [...this.#undo, clonePoster(this.scene)].slice(-MAX_HISTORY);
      const merged = neededBytes([next, ...undo], mergeBytes(this.bytes, bytes));
      if (sameScene(this.scene, next)) return;
      this.#undo = undo; this.#redo = []; this.scene = next; this.bytes = merged;
      this.#changed();
    } catch (error) { this.#fail(error); throw error; }
  }

  undo(): void {
    this.#writable();
    if (!this.canUndo) return;
    this.#redo.push(clonePoster(this.scene));
    this.scene = this.#undo.pop()!;
    this.bytes = neededBytes([this.scene, ...this.#undo, ...this.#redo], this.bytes);
    this.#changed();
  }

  redo(): void {
    this.#writable();
    if (!this.canRedo) return;
    this.#undo.push(clonePoster(this.scene));
    this.scene = this.#redo.pop()!;
    this.bytes = neededBytes([this.scene, ...this.#undo, ...this.#redo], this.bytes);
    this.#changed();
  }

  async flushDraft(): Promise<void> {
    this.#live();
    if (this.readOnly) return;
    if (this.#draftUnread || this.#restoring) throw new Error('原草稿尚未恢复，不能覆盖。');
    this.#cancelTimer();
    const revision = this.#revision, baseVersionIdx = this.baseVersionIdx;
    let bytes: Uint8Array;
    try { bytes = encodeDraft(this.scene, this.#savedScene, this.#undo, this.#redo, this.bytes, this.dirty); }
    catch (error) { this.#fail(error, '本地草稿保存失败'); throw error; }
    const dirty = this.dirty;
    const write = this.#draftQueue.then(async () => {
      this.#live();
      await this.host.saveDraft({ baseVersionIdx, format: DRAFT_FORMAT, bytes: Uint8Array.from(bytes).buffer, state: { dirty } });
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
    if (this.readOnly) return;
    if (this.#saving || this.#restoring || this.#loading) throw new Error('请等待当前操作完成。');
    this.#cancelTimer();
    this.#restoring = true;
    this.status = '正在恢复草稿'; this.#notify();
    try {
      await this.#draftQueue;
      const draft = await this.host.loadDraft({});
      this.#live();
      if (!draft || draft.bytes.byteLength === 0) { this.#draftUnread = false; this.status = `已保存为 v${this.baseVersionIdx}`; return; }
      if (draft.format !== DRAFT_FORMAT) throw new Error('草稿格式不兼容，原草稿已保留。');
      const restored = decodeDraft(new Uint8Array(draft.bytes));
      if (this.#validateAssets) {
        const checked = new Set<string>();
        for (const scene of [restored.state.scene, ...restored.state.undo, ...restored.state.redo]) {
          if (Object.keys(scene.assets).every(id => checked.has(id))) continue;
          // Avoid decoding unchanged images once per Undo entry while still
          // passing a complete valid scene to the browser validator.
          await this.#validateAssets(scene, restored.bytes);
          Object.keys(scene.assets).forEach(id => checked.add(id));
        }
        this.#live();
      }
      // Clean historical backups should never replace a newer formal version.
      if (!restored.state.dirty && draft.baseVersionIdx !== this.baseVersionIdx) { this.#draftUnread = false; this.status = `已保存为 v${this.baseVersionIdx}`; return; }
      const sameBase = draft.baseVersionIdx === this.baseVersionIdx;
      // A commit response may be lost after Platform accepted A. Reopening can
      // prove the retained draft is already formal by comparing complete scenes.
      const alreadyFormal = sameScene(restored.state.scene, this.#savedScene) && Object.keys(restored.state.scene.assets).every(id => {
        const restoredBytes = restored.bytes[id], formalBytes = this.bytes[id];
        return formalBytes && restoredBytes.length === formalBytes.length && restoredBytes.every((byte, index) => byte === formalBytes[index]);
      });
      this.scene = restored.state.scene;
      this.bytes = restored.bytes;
      this.#savedScene = sameBase || alreadyFormal ? this.#savedScene : restored.state.savedScene;
      this.#undo = restored.state.undo; this.#redo = restored.state.redo;
      this.conflict = !sameBase && !alreadyFormal;
      if (!alreadyFormal) this.baseVersionIdx = draft.baseVersionIdx;
      this.#revision++;
      this.#draftUnread = false;
      this.#assetFailure = false;
      this.error = null;
      this.status = this.conflict ? '发现旧基版草稿，请先导出或查看最新版本' : this.dirty ? '本地草稿已恢复' : `已保存为 v${this.baseVersionIdx}`;
    } catch (error) { this.#draftUnread = true; this.#fail(error, '草稿恢复失败，原草稿已保留'); throw error; }
    finally { this.#restoring = false; this.#notify(); }
  }

  save(): Promise<void> {
    this.#writable(true);
    if (this.pendingInput) return Promise.reject(new Error('请先完成文字输入，再保存版本。'));
    if (this.#saving) return this.#saving;
    if (this.conflict) { const error = new Error('正式版本已变化，请先导出草稿并重新打开最新版本。'); this.#fail(error, '版本冲突，草稿已保留'); return Promise.reject(error); }
    if (!this.dirty) return Promise.resolve();
    const scene = clonePoster(this.scene), bytes = copyBytes(neededBytes([scene], this.bytes)), baseVersionIdx = this.baseVersionIdx;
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
        });
        this.#live();
        const committed = await this.host.commitVersion({ snapshot: snapshot as unknown as SValue, baseVersionIdx });
        this.#live();
        if (!Number.isSafeInteger(committed.versionIdx) || committed.versionIdx < 0) throw new Error('平台返回了无效版本号。');
        this.baseVersionIdx = committed.versionIdx;
        committedVersion = committed.versionIdx;
        this.#savedScene = scene;
        if (this.#pending?.context.viewVersion?.versionIdx === committed.versionIdx) { this.#pending = null; this.conflict = false; }
        this.status = this.dirty ? `已保存为 v${committed.versionIdx}，另有本地编辑` : `已保存为 v${committed.versionIdx}`;
        // A is formal now. B and history remain local, with the advanced base.
        await this.flushDraft();
      } catch (error) {
        if (/conflict|current pointer|observed current|基线|基版|冲突/i.test(textOf(error))) this.conflict = true;
        this.#fail(error, committedVersion !== null ? `已保存为 v${committedVersion}，但本地草稿保存失败` : this.conflict ? '版本冲突，草稿已保留' : '保存失败，草稿已保留');
        throw error;
      } finally {
        this.#saving = null;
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
    assertPosterSnapshot(snapshot);
    const version = context.viewVersion?.versionIdx;
    if (version === undefined) throw new Error('正式快照没有版本号。');
    if (version === this.baseVersionIdx) return true;
    // Text and IME input stays in the editor until completion. Keep its original
    // version boundary even while the committed scene itself still looks clean.
    if (this.dirty || this.pendingInput || this.#saving || this.#restoring || this.#draftUnread) {
      this.#pending = { snapshot, context };
      this.conflict = true;
      this.status = '正式版本已更新，当前草稿已保留'; this.#notify();
      return false;
    }
    this.#cancelTimer();
    this.scene = toDraftScene(snapshot); this.bytes = {}; this.#savedScene = clonePoster(this.scene);
    this.baseVersionIdx = version; this.readOnly = context.readOnly;
    this.#undo = []; this.#redo = []; this.#pending = null; this.conflict = false; this.error = null;
    this.#revision++;
    this.#loading = Object.keys(snapshot.assets).length > 0;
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
        const loaded = await hydratePosterSnapshot(snapshot, afterAcknowledgement);
        await this.#validateAssets?.(loaded.scene, loaded.bytes);
        this.#live();
        if (this.#revision !== revision) return;
        this.bytes = loaded.bytes;
        this.#loading = false;
        this.status = this.readOnly ? '只读' : `已保存为 v${version}`;
        this.#notify();
      } catch (error) {
        if (this.#revision === revision) { this.#loading = false; this.#assetFailure = true; this.#fail(error, '最新版本素材加载失败，请重新打开'); }
        throw error;
      }
    })() : Promise.resolve();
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
    const bytes = await exportNativePoster(clonePoster(this.scene), copyBytes(neededBytes([this.scene], this.bytes)));
    if (bytes.byteLength > MAX_DOWNLOAD_BYTES) throw new RangeError('原生文件超过 Host 下载上限。');
    return bytes;
  }

  async importNative(bytes: Uint8Array): Promise<void> {
    this.#writable();
    const revision = this.#revision;
    try {
      const imported = await importNativePoster(Uint8Array.from(bytes));
      await this.#validateAssets?.(imported.scene, imported.assets);
      this.#writable();
      if (this.#revision !== revision) throw new Error('导入期间海报发生了编辑，请重试导入。');
      this.replace(imported.scene, imported.assets);
    } catch (error) { this.#fail(error, '导入失败，当前海报未替换'); throw error; }
  }

  /** Explicit recovery action, after the user has retained a native backup. */
  async discardDraft(): Promise<void> {
    this.#live();
    if (this.readOnly || this.#saving || this.#preparing || this.#restoring || this.#loading) throw new Error('当前状态不能清除草稿。');
    this.#cancelTimer();
    this.#restoring = true;
    try {
      await this.#draftQueue;
      await this.host.saveDraft({ baseVersionIdx: this.baseVersionIdx, format: DRAFT_FORMAT, bytes: new ArrayBuffer(0), state: { cleared: true } });
      this.#live();
      // This iframe's write base has intentionally not been rebased. Reopening
      // creates a new Host context from the current formal version.
      this.readOnly = true;
      this.#draftUnread = false;
      this.error = null;
      this.status = '本地草稿已清除，请重新打开最新版本';
    } catch (error) { this.#fail(error, '清除草稿失败，原草稿仍保留'); throw error; }
    finally { this.#restoring = false; this.#notify(); }
  }

  dispose(): void { this.#disposed = true; this.#cancelTimer(); this.#listeners.clear(); }
}
