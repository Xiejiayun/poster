import { afterEach, describe, expect, it, vi } from 'vitest';
import { unzipSync, zipSync } from 'fflate';
import type { HostImplementation } from '@unidocs/view-client';
import type { ViewDraft } from '@unidocs/protocol-platform';
import { clonePoster, elementBase, fullCrop, initialPosterScene, type PosterDraftScene } from '@unidocs/doctype-poster';
import { decodeDraft, decodeRecovery, RetainedDraftCache } from '../../packages/view-poster/src/draft-codec.js';
import { PosterSession } from '../../packages/view-poster/src/session.js';

vi.mock('fflate', async importOriginal => {
  const actual = await importOriginal<typeof import('fflate')>();
  return { ...actual, zipSync: vi.fn(actual.zipSync) };
});

const sessions: PosterSession[] = [];
afterEach(() => { sessions.splice(0).forEach(session => session.dispose()); vi.useRealTimers(); vi.clearAllMocks(); });
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/mXPo5QAAAABJRU5ErkJggg==', 'base64'));
const background = (scene: PosterDraftScene) => {
  const paint = scene.pages['page-1'].background;
  if (typeof paint !== 'string') throw new Error('This cache test uses legacy solid backgrounds');
  return paint;
};
function fixture(scene: PosterDraftScene = initialPosterScene(3), bytes = {}) {
  let draft: ViewDraft | null = null, version = 0;
  const host = {
    saveDraft: vi.fn<HostImplementation['saveDraft']>(async request => {
      draft = { ...request, bytes: request.bytes.slice(0), updatedAt: new Date().toISOString() }; return draft;
    }),
    loadDraft: vi.fn(async () => draft),
    commitVersion: vi.fn<HostImplementation['commitVersion']>(async () => ({ versionIdx: ++version })),
    storeBlob: vi.fn<HostImplementation['storeBlob']>(async ({ bytes, contentType }) => ({ blobHash: 'a'.repeat(64), size: bytes.byteLength, contentType })),
  } as unknown as HostImplementation;
  const session = new PosterSession({ host, scene, bytes, baseVersionIdx: 0 }); sessions.push(session);
  return { session, host, draft: () => draft!, decoded: () => decodeDraft(new Uint8Array(draft!.bytes)) };
}
function change(session: PosterSession, color: string) { session.apply([{ type: 'setBackground', pageId: 'page-1', background: color }]); }
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

describe('session retained history and archive caches', () => {
  it('keeps published status and recovery admission accurate through saved history and live public edits', async () => {
    const loaded = fixture(initialPosterScene(2)), session = loaded.session;
    const originalColor = background(session.scene);
    expect(session.recoveryImportBlockedReason).toBeNull();
    change(session, '#112233');
    expect(session.status).toBe('未保存'); expect(session.dirty).toBe(true);
    session.undo();
    expect(session.status).toBe('已保存为 v0，正在同步本地历史'); expect(session.dirty).toBe(false);
    // A clean scene with redo history is still an occupied recovery target.
    expect(session.recoveryImportBlockedReason).toContain('撤销／重做历史');
    session.redo();
    expect(session.status).toBe('未保存'); expect(background(session.scene)).toBe('#112233');
    await session.save();
    expect(session.dirty).toBe(false); expect(session.status).toBe('已保存为 v1');
    expect(session.recoveryImportBlockedReason).toContain('撤销／重做历史');
    session.undo();
    expect(session.status).toBe('未保存'); expect(background(session.scene)).toBe(originalColor);
    session.redo(); expect(session.status).toBe('已保存为 v1，正在同步本地历史');
    session.scene.pages['page-1'].background = '#334455';
    expect(session.dirty).toBe(true);
    await session.flushDraft();
    expect(loaded.decoded().state.dirty).toBe(true); expect(session.status).toBe('本地草稿已保存');

    const clean = fixture(initialPosterScene(2)).session;
    clean.scene.pages['page-1'].background = '#556677';
    expect(clean.recoveryImportBlockedReason).toContain('未保存编辑');
    clean.scene.pages['page-1'].background = originalColor;
    expect(clean.recoveryImportBlockedReason).toBeNull();
  });

  it.each([1, 2] as const)('reuses an admitted v%d archive on flush but observes in-place public scene edits', async version => {
    const loaded = fixture(initialPosterScene(version));
    change(loaded.session, '#112233');
    const compressed = vi.mocked(zipSync).mock.calls.length;
    await loaded.session.flushDraft(); await loaded.session.flushDraft();
    expect(vi.mocked(zipSync).mock.calls).toHaveLength(compressed);
    expect(background(loaded.decoded().state.scene)).toBe('#112233');
    loaded.session.scene.pages['page-1'].background = '#334455';
    await loaded.session.flushDraft();
    expect(vi.mocked(zipSync).mock.calls).toHaveLength(compressed + 1);
    expect(background(loaded.decoded().state.scene)).toBe('#334455');
    expect(loaded.decoded().state.dirty).toBe(true);
    loaded.session.scene.pages['page-1'].background = 'invalid-color';
    const savedCalls = vi.mocked(loaded.host.saveDraft).mock.calls.length;
    await expect(loaded.session.flushDraft()).rejects.toThrow();
    expect(vi.mocked(loaded.host.saveDraft).mock.calls).toHaveLength(savedCalls);
    loaded.session.scene.pages['page-1'].background = '#334455';
    await loaded.session.flushDraft();
    expect(vi.mocked(zipSync).mock.calls).toHaveLength(compressed + 1);
  });

  it('does not expose an interned saved or history node through undo and redo', async () => {
    const original = initialPosterScene(3), originalColor = background(original), loaded = fixture(original);
    change(loaded.session, '#112233'); change(loaded.session, originalColor);
    loaded.session.scene.pages['page-1'].background = '#334455';
    expect(loaded.session.dirty).toBe(true); expect(background(original)).toBe(originalColor);
    loaded.session.undo(); expect(background(loaded.session.scene)).toBe('#112233');
    loaded.session.undo(); expect(background(loaded.session.scene)).toBe(originalColor);
    loaded.session.scene.pages['page-1'].background = '#556677';
    const recovery = decodeRecovery(await loaded.session.exportRecovery());
    expect(background(recovery.content.source.savedScene)).toBe(originalColor);
    expect(recovery.content.redo.map(background)).toEqual(['#334455', '#112233']);
    loaded.session.redo(); expect(background(loaded.session.scene)).toBe('#112233');
    loaded.session.redo(); expect(background(loaded.session.scene)).toBe('#334455');
  });

  it('checks asset contents before reusing a ZIP even when the public array identity and length are unchanged', async () => {
    const scene: PosterDraftScene = initialPosterScene(3);
    scene.assets.photo = { byteLength: png.length, width: 1, height: 1, mediaType: 'image/png' };
    scene.elements.photo = { ...elementBase('Photo', 10, 10), type: 'image', assetId: 'photo', crop: fullCrop(), fit: 'cover' };
    scene.pages['page-1'].childIds.push('photo');
    const loaded = fixture(scene, { photo: png });
    await loaded.session.flushDraft(); const compressed = vi.mocked(zipSync).mock.calls.length;
    loaded.session.bytes.photo[0] ^= 1;
    await loaded.session.flushDraft();
    expect(vi.mocked(zipSync).mock.calls).toHaveLength(compressed + 1);
    // Admission has always checked asset metadata/length; pixel validation is a
    // separate import boundary. Inspect raw ZIP bytes without treating this
    // deliberate public corruption as a valid image or recoverable import.
    expect(unzipSync(new Uint8Array(loaded.draft().bytes))['assets/0.bin']).toEqual(loaded.session.bytes.photo);
    loaded.session.bytes.photo = new Uint8Array(png.length - 1);
    const writes = vi.mocked(loaded.host.saveDraft).mock.calls.length;
    await expect(loaded.session.flushDraft()).rejects.toThrow(/长度/);
    expect(vi.mocked(loaded.host.saveDraft).mock.calls).toHaveLength(writes);
    expect(png[0]).toBe(137);
  });

  it('writes the advanced saved scene and Host base after a commit with no intervening edit', async () => {
    const loaded = fixture(); change(loaded.session, '#112233');
    await loaded.session.flushDraft(); expect(loaded.decoded().state.dirty).toBe(true);
    await loaded.session.save();
    expect(loaded.draft().baseVersionIdx).toBe(1); expect(loaded.draft().state).toEqual({ dirty: false });
    expect(loaded.decoded().state.savedScene).toEqual(loaded.session.scene);
    expect(loaded.decoded().state.dirty).toBe(false); expect(loaded.decoded().state.undo).toHaveLength(1);
    const compressed = vi.mocked(zipSync).mock.calls.length;
    await loaded.session.flushDraft(); expect(vi.mocked(zipSync).mock.calls).toHaveLength(compressed);
  });

  it('keeps queued draft payloads independent when a public scene changes before the first write finishes', async () => {
    const loaded = fixture(); let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(loaded.host.saveDraft).mockImplementationOnce(async request => { await gate; return { ...request, updatedAt: new Date().toISOString() }; });
    change(loaded.session, '#112233'); const first = loaded.session.flushDraft();
    loaded.session.scene.pages['page-1'].background = '#334455'; const second = loaded.session.flushDraft();
    release(); await Promise.all([first, second]);
    const writes = vi.mocked(loaded.host.saveDraft).mock.calls;
    expect(writes.map(([request]) => background(decodeDraft(new Uint8Array(request.bytes)).state.scene))).toEqual(['#112233', '#334455']);
    expect(writes.map(([request]) => request.state)).toEqual([{ dirty: true }, { dirty: true }]);
  });

  it('immediately queues clean Redo behind an older Undo write and restores settled history-only assets', async () => {
    vi.useFakeTimers();
    const original = initialPosterScene(3);
    original.assets.photo = { byteLength: png.length, width: 1, height: 1, mediaType: 'image/png' };
    original.elements.photo = { ...elementBase('Photo', 10, 10), type: 'image', assetId: 'photo', crop: fullCrop(), fit: 'cover' };
    original.pages['page-1'].childIds.push('photo');
    const loaded = fixture(original, { photo: png }), session = loaded.session;
    const saved = clonePoster(original);
    delete saved.elements.photo; delete saved.assets.photo;
    saved.pages['page-1'].childIds = saved.pages['page-1'].childIds.filter(id => id !== 'photo');
    session.replace(saved); await session.save();
    const savedState = loaded.decoded().state, saveDraft = vi.mocked(loaded.host.saveDraft);
    const persist = saveDraft.getMockImplementation()!, undoWrite = deferred(), cleanWrite = deferred();
    saveDraft.mockClear();
    saveDraft.mockImplementationOnce(async request => { await undoWrite.promise; return persist(request); });
    saveDraft.mockImplementationOnce(async request => { await cleanWrite.promise; return persist(request); });

    session.undo();
    await vi.advanceTimersByTimeAsync(349); expect(saveDraft).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(decodeDraft(new Uint8Array(saveDraft.mock.calls[0][0].bytes)).state.scene).toEqual(original);
    session.redo();
    expect(session.dirty).toBe(false); expect(session.scene).toEqual(saved);
    expect(session.status).toBe('已保存为 v1，正在同步本地历史');
    undoWrite.resolve(); await vi.advanceTimersByTimeAsync(0);
    // No additional 350 ms elapsed: clean Redo was already queued behind Undo.
    expect(saveDraft).toHaveBeenCalledTimes(2);
    expect(loaded.decoded().state.dirty).toBe(true);
    expect(session.status).toBe('已保存为 v1，正在同步本地历史');
    cleanWrite.resolve(); await vi.advanceTimersByTimeAsync(0);
    expect(session.status).toBe('已保存为 v1'); expect(session.error).toBeNull();
    expect(loaded.draft().baseVersionIdx).toBe(1); expect(loaded.draft().state).toEqual({ dirty: false });
    expect(loaded.decoded().state).toEqual(savedState);
    expect(savedState.undo).toEqual([original]); expect(savedState.redo).toEqual([]);
    expect(loaded.decoded().bytes.photo).toEqual(png);

    session.dispose();
    const reopened = new PosterSession({ host: loaded.host, scene: saved, bytes: {}, baseVersionIdx: 1 }); sessions.push(reopened);
    await reopened.restoreDraft();
    expect(reopened.scene).toEqual(saved); expect(reopened.dirty).toBe(false);
    expect(reopened.status).toBe('已保存为 v1'); expect(reopened.canRedo).toBe(false);
    reopened.undo(); expect(reopened.scene).toEqual(original); expect(reopened.bytes.photo).toEqual(png);
    reopened.redo(); expect(reopened.scene).toEqual(saved); expect(reopened.canRedo).toBe(false);
    await reopened.flushDraft();
  });

  it('reports a failed clean write, preserves the previous draft and permits an explicit retry', async () => {
    vi.useFakeTimers();
    const loaded = fixture(), session = loaded.session;
    change(session, '#112233'); await session.save();
    const saved = clonePoster(session.scene);
    session.undo(); await session.flushDraft();
    const previousDraft = loaded.draft().bytes.slice(0);
    vi.mocked(loaded.host.saveDraft).mockRejectedValueOnce(new Error('disk full'));
    session.redo(); expect(session.status).toBe('已保存为 v1，正在同步本地历史');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.scene).toEqual(saved); expect(session.dirty).toBe(false);
    expect(session.status).toBe('本地草稿保存失败'); expect(session.error).toBe('disk full');
    expect(loaded.draft().bytes).toEqual(previousDraft); expect(loaded.decoded().state.dirty).toBe(true);
    expect(session.canUndo).toBe(true); expect(session.canRedo).toBe(false);

    await session.flushDraft();
    expect(session.status).toBe('已保存为 v1'); expect(session.error).toBeNull();
    expect(loaded.decoded().state.scene).toEqual(saved); expect(loaded.decoded().state.savedScene).toEqual(saved);
    expect(loaded.decoded().state.dirty).toBe(false); expect(loaded.decoded().state.undo).toHaveLength(1);
    expect(loaded.decoded().state.redo).toEqual([]);
  });

  it('does not mark a newer edit saved when an older clean draft is acknowledged', async () => {
    vi.useFakeTimers();
    const loaded = fixture(), session = loaded.session;
    change(session, '#112233'); await session.save();
    session.undo(); await session.flushDraft();
    const saveDraft = vi.mocked(loaded.host.saveDraft), persist = saveDraft.getMockImplementation()!, cleanWrite = deferred();
    saveDraft.mockClear();
    saveDraft.mockImplementationOnce(async request => { await cleanWrite.promise; return persist(request); });
    session.redo(); await vi.advanceTimersByTimeAsync(0);
    expect(saveDraft).toHaveBeenCalledTimes(1);
    change(session, '#334455');
    cleanWrite.resolve(); await vi.advanceTimersByTimeAsync(0);
    expect(loaded.decoded().state.dirty).toBe(false);
    expect(background(loaded.decoded().state.scene)).toBe('#112233');
    expect(session.dirty).toBe(true); expect(session.status).toBe('未保存');
    expect(background(session.scene)).toBe('#334455');
    await vi.advanceTimersByTimeAsync(349); expect(saveDraft).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(saveDraft).toHaveBeenCalledTimes(2);
    expect(session.status).toBe('本地草稿已保存');
    expect(loaded.decoded().state.dirty).toBe(true);
    expect(background(loaded.decoded().state.scene)).toBe('#334455');
    expect(background(loaded.decoded().state.savedScene)).toBe('#112233');
  });

  it('does not replace the admitted archive or history after a failed candidate or failed draft write', async () => {
    const loaded = fixture(); change(loaded.session, '#112233'); await loaded.session.flushDraft();
    const before = loaded.draft().bytes.slice(0), compressed = vi.mocked(zipSync).mock.calls.length;
    const invalid = clonePoster(loaded.session.scene); invalid.pages['page-1'].childIds.push('missing');
    expect(() => loaded.session.replace(invalid)).toThrow();
    vi.mocked(loaded.host.saveDraft).mockRejectedValueOnce(new Error('disk full'));
    await expect(loaded.session.flushDraft()).rejects.toThrow('disk full');
    await loaded.session.flushDraft();
    expect(vi.mocked(zipSync).mock.calls).toHaveLength(compressed);
    expect(loaded.draft().bytes).toEqual(before); expect(loaded.session.canUndo).toBe(true);
    loaded.session.undo(); expect(loaded.session.dirty).toBe(false);
  });

  it('rejects accessor changes during ownership without replacing the admitted scene, archive or history', async () => {
    const loaded = fixture(); change(loaded.session, '#112233'); await loaded.session.flushDraft();
    const before = loaded.session.scene, archive = loaded.draft().bytes.slice(0), compressed = vi.mocked(zipSync).mock.calls.length;
    const candidate = clonePoster(before); let copied = false;
    // An adversarial public object can observe its reader. Every validation and
    // canonical read looks valid; only copying materializes the invalid value.
    Object.defineProperty(candidate.pages['page-1'], 'background', { enumerable: true, get() {
      if (new Error().stack?.includes('clonePoster')) { copied = true; return 'invalid-color'; }
      return '#334455';
    } });
    expect(() => loaded.session.replace(candidate)).toThrow(/background/);
    expect(copied).toBe(true); expect(loaded.session.scene).toBe(before);
    await loaded.session.flushDraft();
    expect(loaded.draft().bytes).toEqual(archive); expect(vi.mocked(zipSync).mock.calls).toHaveLength(compressed);
    loaded.session.undo(); expect(loaded.session.dirty).toBe(false);
    loaded.session.redo(); expect(background(loaded.session.scene)).toBe('#112233');
  });
});

describe('bounded private snapshot interning', () => {
  it('derives canonical identity and serialized content from one validated owned copy', () => {
    const cache = new RetainedDraftCache(), source = initialPosterScene(3); let reads = 0;
    Object.defineProperty(source.pages['page-1'], 'background', { enumerable: true, get: () => ['#112233', '#334455', '#556677'][Math.min(reads++, 2)] });
    const owned = cache.own(source);
    expect(background(owned)).toBe('#334455');
    expect(cache.own(clonePoster(owned))).toBe(owned);
    const invalidPrototype = clonePoster(owned);
    Object.setPrototypeOf(invalidPrototype.pages['page-1'], { inherited: true });
    expect(() => cache.own(invalidPrototype)).toThrow();
  });

  it('owns independent immutable copies and releases unreachable entries without changing history order', () => {
    const cache = new RetainedDraftCache(), source = initialPosterScene(3), first = cache.own(source);
    expect(cache.own(clonePoster(source))).toBe(first);
    source.pages['page-1'].background = '#112233';
    const second = cache.own(source);
    expect(background(first)).not.toBe(background(second));
    expect(() => { first.pages['page-1'].background = '#334455'; }).toThrow();
    cache.retain([second]);
    expect(cache.own(initialPosterScene(3))).not.toBe(first);
    const staged = cache.fork(); staged.own({ ...source, pages: { 'page-1': { ...source.pages['page-1'], background: '#334455' } } });
    staged.retain([]);
    expect(cache.own(clonePoster(source))).toBe(second);
  });
});
