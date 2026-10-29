import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SValue } from '@unidocs/protocol';
import type { ViewContext, ViewDraft } from '@unidocs/protocol-platform';
import type { HostImplementation, ViewImplementation } from '@unidocs/view-client';
import { createLocalChannel } from '@unidocs/view-client';
import { decodeSValue, encodeSValue, isSBlob } from '@unidocs/svalue-codec';
import { clonePoster, instantiateTemplate, materializePosterSnapshot, pageElementIds, type PosterDraftScene, type PosterSnapshot } from '@unidocs/doctype-poster';
import { hydratePosterSnapshot, PosterSession } from '../../packages/view-poster/src/session.js';
import { composePosterComment } from '../../packages/view-poster/src/agent-handoff.js';

const sessions: PosterSession[] = [];
afterEach(() => { sessions.forEach(session => session.dispose()); sessions.length = 0; vi.useRealTimers(); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

function hostFixture() {
  let draft: ViewDraft | null = null;
  let version = 0;
  const committed: { snapshot: SValue; baseVersionIdx: number | null }[] = [];
  const stored = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const unsupported = async (): Promise<never> => { throw new Error('Unused capability'); };
  const host = {
    readBlob: vi.fn<HostImplementation['readBlob']>(async ({ blob }) => {
      const found = stored.get(blob.blobHash);
      if (!found) throw new Error('Blob not retained');
      return { bytes: Uint8Array.from(found.bytes).buffer, contentType: found.contentType, complete: true };
    }),
    storeBlob: vi.fn<HostImplementation['storeBlob']>(async ({ bytes, contentType }) => {
      const blobHash = String(stored.size + 1).padStart(64, '0');
      stored.set(blobHash, { bytes: new Uint8Array(bytes.slice(0)), contentType });
      return { blobHash, size: bytes.byteLength, contentType };
    }),
    commitVersion: vi.fn<HostImplementation['commitVersion']>(async request => {
      if (request.baseVersionIdx !== version) throw new Error('The observed current version does not match the current pointer');
      committed.push(request); return { versionIdx: ++version };
    }),
    saveDraft: vi.fn<HostImplementation['saveDraft']>(async request => {
      draft = { ...request, bytes: request.bytes.slice(0), updatedAt: new Date().toISOString() }; return draft;
    }),
    loadDraft: vi.fn<HostImplementation['loadDraft']>(async () => draft),
    listDrafts: async () => [], download: unsupported, composeComment: unsupported,
    selectThread: unsupported, listThreads: unsupported, getThread: unsupported, createThread: unsupported, appendComment: unsupported,
  } satisfies HostImplementation;
  return { host, committed, stored, draft: () => draft, setDraft(value: ViewDraft | null) { draft = value; } };
}

function sessionFor(host: HostImplementation, scene: PosterDraftScene = instantiateTemplate(), baseVersionIdx = 0) {
  const session = new PosterSession({ host, scene, baseVersionIdx }); sessions.push(session); return session;
}
const titleId = (scene: PosterDraftScene) => Object.entries(scene.elements).find(([, value]) => value.slot?.key === 'title')![0];
const heroId = (scene: PosterDraftScene) => Object.entries(scene.elements).find(([, value]) => value.slot?.key === 'hero')![0];
const title = (scene: PosterDraftScene) => { const element = scene.elements[titleId(scene)]!; return element.type === 'text' ? element.text : ''; };
const changeTitle = (session: PosterSession, text: string) => session.apply([{ type: 'updateText', elementId: titleId(session.scene), text }]);
const addPhoto = (session: PosterSession, assetId = 'photo-1') => {
  const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/mXPo5QAAAABJRU5ErkJggg==', 'base64'));
  session.apply([{ type: 'replaceImage', elementId: heroId(session.scene), assetId, asset: { byteLength: bytes.length, mediaType: 'image/png', width: 1, height: 1 } }], { [assetId]: bytes });
  return bytes;
};
const contextFor = (versionIdx: number) => ({ readOnly: false, viewVersion: { versionIdx } }) as ViewContext;

describe('PosterSession', () => {
  it('saves all four draft pages before preparing the Agent', async () => {
    const fixture = hostFixture(), session = sessionFor(fixture.host);
    for (let i = 2; i <= 4; i++) session.apply([{ type: 'addPage', pageId: `page-${i}`, name: `页面 ${i}`, background: '#ffffff' }]);
    expect(session.savedPageCount).toBe(1);
    expect(await session.prepareForAgent()).toEqual({ versionIdx: 1 });
    expect((fixture.committed[0]!.snapshot as unknown as PosterSnapshot).pageOrder).toHaveLength(4);
    expect(session.dirty).toBe(false); expect(session.savedPageCount).toBe(4);
    expect(session.preparing).toBe(false);
  });

  it('drains an older in-flight save and commits subsequent edits before the Agent sees them', async () => {
    const fixture = hostFixture(), session = sessionFor(fixture.host), gate = deferred<void>();
    const commit = fixture.host.commitVersion.getMockImplementation()!;
    fixture.host.commitVersion.mockImplementationOnce(async request => { await gate.promise; return commit(request); });
    changeTitle(session, '第一份编辑');
    const saving = session.save();
    changeTitle(session, 'Agent 应读取这份编辑');
    const preparation = session.prepareForAgent();
    expect(() => changeTitle(session, '保存期间继续编辑')).toThrow('正在为 Agent 保存画布');
    gate.resolve(); await saving;
    expect(await preparation).toEqual({ versionIdx: 2 });
    expect(fixture.committed).toHaveLength(2);
    const latest = fixture.committed[1]!.snapshot as unknown as PosterSnapshot;
    expect(latest.elements[titleId(session.scene)]).toMatchObject({ text: 'Agent 应读取这份编辑' });
    expect(session.dirty).toBe(false);
  });

  it('blocks Agent preparation for unfinished text, conflicts and failed storage without losing edits', async () => {
    const fixture = hostFixture(), session = sessionFor(fixture.host);
    changeTitle(session, '保留我的编辑');
    session.pendingInput = true;
    await expect(session.prepareForAgent()).rejects.toThrow('完成文字输入');
    session.pendingInput = false; session.conflict = true;
    await expect(session.prepareForAgent()).rejects.toThrow('正式版本已变化');
    session.conflict = false;
    fixture.host.saveDraft.mockRejectedValueOnce(new Error('磁盘空间不足'));
    await expect(session.prepareForAgent()).rejects.toThrow('磁盘空间不足');
    expect(fixture.host.commitVersion).not.toHaveBeenCalled();
    expect(session.preparing).toBe(false); expect(session.dirty).toBe(true);
    expect(title(session.scene)).toBe('保留我的编辑');
    expect(await session.prepareForAgent()).toEqual({ versionIdx: 1 });
  });

  it('saves a new page before opening a page-scoped comment with its actual page number', async () => {
    const fixture = hostFixture(), session = sessionFor(fixture.host);
    const pageId = session.scene.pageOrder[0]!;
    session.apply([{ type: 'addPage', pageId: 'earlier', name: '前一页', background: '#ffffff' }, { type: 'reorderPages', pageIds: ['earlier', pageId] }]);
    const composeComment = vi.fn<HostImplementation['composeComment']>(async request => {
      expect(session.dirty).toBe(false); expect(request.baseVersionIdx).toBe(1);
      expect(request.location.payload).toEqual({ pageId, elementIds: session.scene.pages[pageId]!.childIds });
      expect(request.label).toContain('第 2 页');
    });
    await composePosterComment(session, { ...fixture.host, composeComment }, [], pageId);
    expect(composeComment).toHaveBeenCalledOnce();
    changeTitle(session, '保存失败也保留');
    fixture.host.commitVersion.mockRejectedValueOnce(new Error('当前版本冲突'));
    await expect(composePosterComment(session, { ...fixture.host, composeComment }, [], pageId)).rejects.toThrow('冲突');
    expect(composeComment).toHaveBeenCalledTimes(1);
    expect(session.dirty).toBe(true);
  });

  it('tracks atomic edits, undo/redo, and formal save state', async () => {
    const fixture = hostFixture(), session = sessionFor(fixture.host);
    const original = title(session.scene);
    changeTitle(session, '周末灵感市集');
    expect(session.dirty).toBe(true);
    session.undo(); expect(title(session.scene)).toBe(original); expect(session.dirty).toBe(false);
    session.redo(); expect(title(session.scene)).toBe('周末灵感市集');
    await session.save();
    expect(session.baseVersionIdx).toBe(1); expect(session.dirty).toBe(false); expect(session.status).toContain('v1');
    expect(fixture.committed).toHaveLength(1);
  });

  it('saves frozen A while B remains an editable durable draft', async () => {
    const fixture = hostFixture(), session = sessionFor(fixture.host), commit = deferred<{ versionIdx: number }>();
    fixture.host.commitVersion.mockImplementation(async request => { fixture.committed.push(request); return commit.promise; });
    changeTitle(session, 'Snapshot A');
    const saving = session.save();
    await vi.waitFor(() => expect(fixture.host.commitVersion).toHaveBeenCalledOnce());
    changeTitle(session, 'Draft B');
    commit.resolve({ versionIdx: 1 }); await saving;
    expect(title(fixture.committed[0]!.snapshot as unknown as PosterDraftScene)).toBe('Snapshot A');
    expect(title(session.scene)).toBe('Draft B'); expect(session.dirty).toBe(true); expect(session.baseVersionIdx).toBe(1);
    const reopened = sessionFor(fixture.host, fixture.committed[0]!.snapshot as unknown as PosterDraftScene, 1);
    await reopened.restoreDraft(); expect(title(reopened.scene)).toBe('Draft B'); expect(reopened.dirty).toBe(true);
  });

  it('recognizes a clean draft after canonical CBOR changed object key order', async () => {
    const fixture = hostFixture(), original = sessionFor(fixture.host);
    changeTitle(original, '正式保存的海报'); addPhoto(original);
    await original.save();
    const snapshot = decodeSValue(encodeSValue(fixture.committed[0]!.snapshot)) as unknown as PosterSnapshot;
    const loaded = await hydratePosterSnapshot(snapshot, fixture.host);
    expect(JSON.stringify(loaded.scene)).not.toEqual(JSON.stringify(original.scene));
    const reopened = new PosterSession({ host: fixture.host, ...loaded, baseVersionIdx: 1 }); sessions.push(reopened);
    await reopened.restoreDraft();
    expect(reopened.dirty).toBe(false); expect(reopened.status).toBe('已保存为 v1');
    expect(reopened.conflict).toBe(false);
  });

  it('recognizes a retained draft already committed when the commit response was lost', async () => {
    const fixture = hostFixture(), original = sessionFor(fixture.host);
    const commit = fixture.host.commitVersion.getMockImplementation()!;
    fixture.host.commitVersion.mockImplementationOnce(async request => { await commit(request); throw new Error('Commit response disconnected'); });
    changeTitle(original, '已提交但响应丢失');
    await expect(original.save()).rejects.toThrow('disconnected'); expect(original.baseVersionIdx).toBe(0);
    const loaded = await hydratePosterSnapshot(fixture.committed[0]!.snapshot as unknown as PosterSnapshot, fixture.host);
    const reopened = new PosterSession({ host: fixture.host, ...loaded, baseVersionIdx: 1 }); sessions.push(reopened);
    await reopened.restoreDraft();
    expect(reopened.dirty).toBe(false); expect(reopened.conflict).toBe(false); expect(reopened.baseVersionIdx).toBe(1);
  });

  it('keeps image bytes for unsaved recovery and undo after image removal was saved', async () => {
    const fixture = hostFixture(), initial = instantiateTemplate(), session = sessionFor(fixture.host, initial), bytes = addPhoto(session);
    await session.flushDraft();
    const recovered = sessionFor(fixture.host, initial);
    await recovered.restoreDraft(); expect(recovered.bytes['photo-1']).toEqual(bytes);
    await recovered.save();
    recovered.apply([{ type: 'deleteElements', elementIds: [heroId(recovered.scene)] }]);
    await recovered.save();
    expect(recovered.scene.assets).toEqual({});
    const reopened = sessionFor(fixture.host, recovered.scene, 2);
    await reopened.restoreDraft(); reopened.undo();
    expect(reopened.scene.assets['photo-1']).toBeDefined(); expect(reopened.bytes['photo-1']).toEqual(bytes);
    // No readBlob was needed: the removed image came from the durable draft.
    expect(fixture.host.readBlob).not.toHaveBeenCalled();
    await reopened.save(); expect(reopened.baseVersionIdx).toBe(3);
  });

  it('serializes draft writes so a slow old write cannot replace a newer one', async () => {
    const fixture = hostFixture(), initial = instantiateTemplate(), session = sessionFor(fixture.host, initial), first = deferred<ViewDraft>();
    const save = fixture.host.saveDraft.getMockImplementation()!;
    fixture.host.saveDraft.mockImplementationOnce(async () => first.promise).mockImplementation(save);
    changeTitle(session, 'One'); const one = session.flushDraft();
    await vi.waitFor(() => expect(fixture.host.saveDraft).toHaveBeenCalledOnce());
    changeTitle(session, 'Two'); const two = session.flushDraft();
    expect(fixture.host.saveDraft).toHaveBeenCalledTimes(1);
    first.resolve({ ...fixture.host.saveDraft.mock.calls[0]![0], updatedAt: new Date().toISOString() });
    await Promise.all([one, two]);
    const reopened = sessionFor(fixture.host, initial); await reopened.restoreDraft(); expect(title(reopened.scene)).toBe('Two');
  });

  it('reports storage failure, retains edits and retries without a poisoned queue', async () => {
    const fixture = hostFixture(), session = sessionFor(fixture.host);
    changeTitle(session, 'Keep me');
    fixture.host.saveDraft.mockRejectedValueOnce(new Error('IndexedDB quota exceeded'));
    await expect(session.flushDraft()).rejects.toThrow('quota'); expect(session.status).toContain('失败'); expect(session.dirty).toBe(true);
    await session.flushDraft(); expect(session.error).toBeNull(); expect(session.status).toBe('本地草稿已保存');
  });

  it('does not call CAS or commit when the recoverable draft could not be stored', async () => {
    const fixture = hostFixture(), session = sessionFor(fixture.host); addPhoto(session);
    fixture.host.saveDraft.mockRejectedValue(new Error('IndexedDB unavailable'));
    await expect(session.save()).rejects.toThrow('unavailable');
    expect(fixture.host.storeBlob).not.toHaveBeenCalled(); expect(fixture.host.commitVersion).not.toHaveBeenCalled();
    expect(session.dirty).toBe(true);
  });

  it('retains old-base edits on a real version conflict and does not retry the write', async () => {
    const fixture = hostFixture(), one = sessionFor(fixture.host), two = sessionFor(fixture.host, one.scene);
    changeTitle(one, 'First'); changeTitle(two, 'Second');
    await one.save(); await expect(two.save()).rejects.toThrow('current pointer');
    expect(two.conflict).toBe(true); expect(two.baseVersionIdx).toBe(0); expect(title(two.scene)).toBe('Second');
    await expect(two.save()).rejects.toThrow('正式版本已变化'); expect(fixture.host.commitVersion).toHaveBeenCalledTimes(2);
  });

  it('rejects external snapshot replacement while dirty', async () => {
    const fixture = hostFixture(), session = sessionFor(fixture.host); changeTitle(session, 'Unsaved');
    const external = await materializePosterSnapshot(instantiateTemplate(), {}, async () => { throw new Error('No assets'); });
    expect(await session.acceptSnapshot(external, contextFor(5))).toBe(false);
    expect(session.baseVersionIdx).toBe(0); expect(title(session.scene)).toBe('Unsaved'); expect(session.conflict).toBe(true);
  });

  it('retains a newer Host conflict which arrives while the old draft is being restored', async () => {
    const fixture = hostFixture(), initial = instantiateTemplate(), author = sessionFor(fixture.host, initial);
    changeTitle(author, 'Retained local draft'); await author.flushDraft();
    const stored = fixture.draft()!, gate = deferred<ViewDraft | null>(), reopened = sessionFor(fixture.host, initial);
    fixture.host.loadDraft.mockImplementationOnce(async () => gate.promise);
    const restoring = reopened.restoreDraft(); await vi.waitFor(() => expect(fixture.host.loadDraft).toHaveBeenCalledOnce());
    const incoming = await materializePosterSnapshot(initial, {}, async () => { throw new Error('No assets'); });
    expect(await reopened.acceptSnapshot(incoming, contextFor(1))).toBe(false);
    gate.resolve(stored); await restoring;
    expect(title(reopened.scene)).toBe('Retained local draft'); expect(reopened.baseVersionIdx).toBe(0); expect(reopened.conflict).toBe(true);
    await expect(reopened.save()).rejects.toThrow('正式版本已变化');
  });

  it('keeps the input version boundary when an external title update arrives before text completion', async () => {
    const fixture = hostFixture(), editor = sessionFor(fixture.host), author = sessionFor(fixture.host, editor.scene);
    const before = clonePoster(editor.scene);
    // Text remains owned by the input layer until blur or composition completes.
    editor.pendingInput = true;
    changeTitle(author, 'Another author\'s formal title'); await author.save();
    const external = fixture.committed[0]!.snapshot as unknown as PosterSnapshot;
    expect(editor.dirty).toBe(false);
    expect(await editor.acceptSnapshot(external, contextFor(1))).toBe(false);
    expect(editor.scene).toEqual(before); expect(editor.baseVersionIdx).toBe(0);
    expect(editor.pendingInput).toBe(true); expect(editor.conflict).toBe(true);

    editor.pendingInput = false;
    changeTitle(editor, 'My completed input'); await editor.flushDraft();
    await expect(editor.save()).rejects.toThrow('正式版本已变化');
    expect(fixture.committed).toHaveLength(1);
    expect(title(external)).toBe('Another author\'s formal title');
    expect(title(editor.scene)).toBe('My completed input');
    expect(editor.baseVersionIdx).toBe(0); expect(fixture.draft()?.baseVersionIdx).toBe(0);
  });

  it('keeps the active text element when an external version deletes it during input', async () => {
    const fixture = hostFixture(), editor = sessionFor(fixture.host), author = sessionFor(fixture.host, editor.scene);
    const id = titleId(editor.scene), before = clonePoster(editor.scene);
    editor.pendingInput = true;
    author.apply([{ type: 'deleteElements', elementIds: [id] }]); await author.save();
    const external = fixture.committed[0]!.snapshot as unknown as PosterSnapshot;
    expect(external.elements[id]).toBeUndefined();
    expect(await editor.acceptSnapshot(external, contextFor(1))).toBe(false);
    expect(editor.scene).toEqual(before); expect(editor.baseVersionIdx).toBe(0);
    expect(editor.pendingInput).toBe(true); expect(editor.conflict).toBe(true);

    editor.pendingInput = false;
    changeTitle(editor, 'Input retained after concurrent deletion');
    await expect(editor.save()).rejects.toThrow('正式版本已变化');
    expect(title(editor.scene)).toBe('Input retained after concurrent deletion');
    expect(fixture.committed).toHaveLength(1);
  });

  it('ACKs an external image snapshot before reading its newly allowed blob', async () => {
    const fixture = hostFixture(), author = sessionFor(fixture.host); addPhoto(author); await author.save();
    const snapshot = fixture.committed[0]!.snapshot as unknown as PosterSnapshot;
    const viewer = sessionFor(fixture.host), read = fixture.host.readBlob.getMockImplementation()!;
    let acknowledged = false;
    fixture.host.readBlob.mockImplementation(async request => { if (!acknowledged) throw new Error('此视图无权读取该内容引用。'); return read(request); });
    expect(await viewer.acceptSnapshot(snapshot, contextFor(1))).toBe(true);
    expect(fixture.host.readBlob).not.toHaveBeenCalled(); expect(viewer.loading).toBe(true);
    expect(() => changeTitle(viewer, 'Blocked while loading')).toThrow('素材尚未加载');
    acknowledged = true;
    await viewer.whenReady(); expect(viewer.bytes['photo-1']).toBeDefined(); expect(viewer.loading).toBe(false);
  });

  it('handles the Host processing the snapshot ACK after the first deferred read', async () => {
    const fixture = hostFixture(), author = sessionFor(fixture.host); addPhoto(author); await author.save();
    const snapshot = fixture.committed[0]!.snapshot as unknown as PosterSnapshot;
    const viewer = sessionFor(fixture.host), read = fixture.host.readBlob.getMockImplementation()!;
    fixture.host.readBlob.mockRejectedValueOnce(new Error('此视图无权读取该内容引用。')).mockImplementation(read);
    await viewer.acceptSnapshot(snapshot, contextFor(1));
    await viewer.whenReady(); expect(viewer.loading).toBe(false); expect(fixture.host.readBlob).toHaveBeenCalledTimes(2);
    expect(viewer.error).toBeNull(); expect(viewer.bytes['photo-1']).toEqual(author.bytes['photo-1']);
  });

  it('keeps corrupt drafts intact and blocks edits until recovery is retried', async () => {
    const fixture = hostFixture(), session = sessionFor(fixture.host);
    fixture.setDraft({ baseVersionIdx: 0, format: 'unidocs.poster.draft/v1', bytes: Uint8Array.of(1, 2, 3).buffer, state: {}, updatedAt: new Date().toISOString() });
    await expect(session.restoreDraft()).rejects.toThrow();
    expect(() => changeTitle(session, 'Cannot overwrite')).toThrow('草稿恢复未完成');
    expect(fixture.host.saveDraft).not.toHaveBeenCalled();
    fixture.setDraft(null); await session.restoreDraft(); changeTitle(session, 'Recovered');
  });

  it('reports a formal success accurately when saving the advanced draft fails', async () => {
    const fixture = hostFixture(), session = sessionFor(fixture.host);
    const save = fixture.host.saveDraft.getMockImplementation()!;
    fixture.host.saveDraft.mockImplementationOnce(save).mockRejectedValueOnce(new Error('Quota after commit'));
    changeTitle(session, 'Saved formally'); await expect(session.save()).rejects.toThrow('Quota');
    expect(session.baseVersionIdx).toBe(1); expect(session.dirty).toBe(false); expect(session.status).toBe('已保存为 v1，但本地草稿保存失败');
  });

  it('disallows modifications in read-only mode and preserves content on invalid native input', async () => {
    const fixture = hostFixture(), session = sessionFor(fixture.host);
    const before = session.scene;
    await expect(session.importNative(Uint8Array.of(123))).rejects.toThrow(); expect(session.scene).toBe(before);
    session.readOnly = true;
    expect(() => changeTitle(session, 'No')).toThrow('只读'); expect(() => session.save()).toThrow('只读');
    await session.restoreDraft(); await session.flushDraft(); expect(fixture.host.saveDraft).not.toHaveBeenCalled();
  });

  it('requires browser asset validation before replacing an imported document', async () => {
    const fixture = hostFixture(), source = sessionFor(fixture.host); addPhoto(source);
    const native = await source.exportNative();
    const validateAssets = vi.fn(async () => { throw new Error('Image decoder rejected damaged pixels'); });
    const target = new PosterSession({ host: fixture.host, scene: instantiateTemplate(), baseVersionIdx: 0, validateAssets }); sessions.push(target);
    const original = target.scene;
    await expect(target.importNative(native)).rejects.toThrow('decoder');
    expect(validateAssets).toHaveBeenCalledOnce(); expect(target.scene).toBe(original); expect(target.dirty).toBe(false);
  });

  it('supports explicit stale-draft discard without reapplying it on reopen', async () => {
    const fixture = hostFixture(), stale = sessionFor(fixture.host);
    changeTitle(stale, 'Old draft'); await stale.flushDraft();
    const formal = instantiateTemplate(), current = sessionFor(fixture.host, formal, 3);
    await current.restoreDraft(); expect(current.conflict).toBe(true);
    await current.discardDraft(); expect(current.readOnly).toBe(true);
    const reopened = sessionFor(fixture.host, formal, 3); await reopened.restoreDraft();
    expect(reopened.conflict).toBe(false); expect(reopened.scene).toEqual(formal); expect(reopened.baseVersionIdx).toBe(3);
  });

  it('preserves true SBlob across the SDK serialization boundary and hydrates through Host', async () => {
    const fixture = hostFixture(); let session!: PosterSession;
    const unsupported = async (): Promise<never> => { throw new Error('Unused'); };
    const view: ViewImplementation = {
      async initialize(_request, host) {
        session = sessionFor(host); addPhoto(session); await session.save();
        return { acceptedProtocol: 'unidocs-view-host/v1' };
      },
      loadSnapshot: unsupported, export: unsupported, setViewport: unsupported, setMarkers: unsupported,
      focusLocation: unsupported, resolveLocations: unsupported, dispose: async () => {},
    };
    const channel = createLocalChannel({ view, host: fixture.host });
    await channel.callView('initialize', { protocol: 'unidocs-view-host/v1', context: contextFor(0), mode: { kind: 'interactive' } });
    const snapshot = fixture.committed[0]!.snapshot as unknown as PosterSnapshot;
    expect(isSBlob(snapshot.assets['photo-1']!.blob)).toBe(true);
    const hydrated = await hydratePosterSnapshot(snapshot, fixture.host);
    expect(hydrated.bytes['photo-1']).toEqual(session.bytes['photo-1']); expect('blob' in hydrated.scene.assets['photo-1']!).toBe(false);
    channel.dispose();
  });

  it('saves and reloads multiple pages with shared true SBlob assets through the SDK channel', async () => {
    const fixture = hostFixture(); let author!: PosterSession;
    const unsupported = async (): Promise<never> => { throw new Error('Unused'); };
    const view: ViewImplementation = {
      async initialize(_request, host) {
        author = sessionFor(host); addPhoto(author);
        const pageId = author.scene.pageOrder[0]!;
        author.apply([{ type: 'duplicatePage', pageId, newPageId: 'second-page', elementIdMap: Object.fromEntries(pageElementIds(author.scene, pageId).map((id, i) => [id, `second-${i}`])), name: '另一种配色' }]);
        author.apply([{ type: 'setBackground', pageId: 'second-page', background: '#ddeeff' }, { type: 'reorderPages', pageIds: ['second-page', pageId] }]);
        await author.save();
        return { acceptedProtocol: 'unidocs-view-host/v1' };
      },
      loadSnapshot: unsupported, export: unsupported, setViewport: unsupported, setMarkers: unsupported,
      focusLocation: unsupported, resolveLocations: unsupported, dispose: async () => {},
    };
    const channel = createLocalChannel({ view, host: fixture.host });
    try {
      await channel.callView('initialize', { protocol: 'unidocs-view-host/v1', context: contextFor(0), mode: { kind: 'interactive' } });
      const snapshot = decodeSValue(encodeSValue(fixture.committed[0]!.snapshot)) as unknown as PosterSnapshot;
      expect(snapshot.pageOrder).toEqual(author.scene.pageOrder); expect(snapshot.pageOrder).toHaveLength(2);
      expect(isSBlob(snapshot.assets['photo-1']!.blob)).toBe(true);
      expect(fixture.host.storeBlob).toHaveBeenCalledOnce();
      expect(Object.values(snapshot.elements).filter(e => e.type === 'image' && e.assetId === 'photo-1')).toHaveLength(2);
      const loaded = await hydratePosterSnapshot(snapshot, author.host);
      const reopened = new PosterSession({ host: author.host, ...loaded, baseVersionIdx: 1 }); sessions.push(reopened);
      await reopened.restoreDraft();
      expect(reopened.scene).toEqual(author.scene); expect(reopened.bytes).toEqual(author.bytes);
      expect(reopened.dirty).toBe(false); expect(reopened.conflict).toBe(false);
      expect(fixture.host.readBlob).toHaveBeenCalledOnce();
    } finally { channel.dispose(); }
  });

  it('restores every page and local image byte with undo after a native import was saved and reopened', async () => {
    const sourceFixture = hostFixture(), source = sessionFor(sourceFixture.host); addPhoto(source, 'source-photo');
    source.apply([{ type: 'addPage', pageId: 'source-extra', name: '导入附页', background: '#001122' }]);
    const native = await source.exportNative();
    const fixture = hostFixture(), target = sessionFor(fixture.host); const originalBytes = addPhoto(target, 'original-photo');
    target.apply([{ type: 'addPage', pageId: 'original-second', name: '原第二页' }, { type: 'addPage', pageId: 'original-third', name: '原第三页' }]);
    const original = clonePoster(target.scene);
    await target.importNative(native);
    expect(target.scene).toEqual(source.scene); expect(target.scene.pageOrder).toHaveLength(2);
    await target.save();
    const saved = fixture.committed[0]!.snapshot as unknown as PosterSnapshot;
    expect(Object.keys(saved.assets)).toEqual(['source-photo']);
    const loaded = await hydratePosterSnapshot(saved, fixture.host);
    const reopened = new PosterSession({ host: fixture.host, ...loaded, baseVersionIdx: 1 }); sessions.push(reopened);
    await reopened.restoreDraft(); expect(reopened.dirty).toBe(false);
    reopened.undo();
    expect(reopened.scene).toEqual(original); expect(reopened.scene.pageOrder).toHaveLength(3);
    expect(reopened.bytes['original-photo']).toEqual(originalBytes); expect(reopened.dirty).toBe(true);
    reopened.redo(); expect(reopened.scene).toEqual(source.scene);
    expect(reopened.bytes['source-photo']).toEqual(source.bytes['source-photo']);
  });

  it('keeps newly added pages as a durable advanced draft while a prior page snapshot commits', async () => {
    const fixture = hostFixture(), session = sessionFor(fixture.host), commit = deferred<{ versionIdx: number }>();
    fixture.host.commitVersion.mockImplementation(async request => { fixture.committed.push(request); return commit.promise; });
    addPhoto(session); session.apply([{ type: 'addPage', pageId: 'committing-page', name: '即将保存' }]);
    const saving = session.save();
    await vi.waitFor(() => expect(fixture.host.commitVersion).toHaveBeenCalledOnce());
    session.apply([{ type: 'addPage', pageId: 'draft-only-page', afterPageId: session.scene.pageOrder[0], name: '提交期间新增' }]);
    const advanced = clonePoster(session.scene);
    commit.resolve({ versionIdx: 1 }); await saving;
    const formal = fixture.committed[0]!.snapshot as unknown as PosterSnapshot;
    expect(formal.pageOrder).toHaveLength(2); expect(formal.pages['draft-only-page']).toBeUndefined();
    expect(session.dirty).toBe(true); expect(session.scene.pageOrder).toHaveLength(3);
    const loaded = await hydratePosterSnapshot(formal, fixture.host);
    const reopened = new PosterSession({ host: fixture.host, ...loaded, baseVersionIdx: 1 }); sessions.push(reopened);
    await reopened.restoreDraft();
    expect(reopened.scene).toEqual(advanced); expect(reopened.dirty).toBe(true); expect(reopened.conflict).toBe(false);
    expect(reopened.bytes['photo-1']).toEqual(session.bytes['photo-1']);
  });
});
