import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostImplementation } from '@unidocs/view-client';
import type { ViewContext, ViewDraft } from '@unidocs/protocol-platform';
import { createSBlob } from '@unidocs/svalue-codec';
import { clonePoster, initialPosterScene, materializePosterSnapshot, type FontSourcesValidator, type PosterDraftSceneV4 } from '@unidocs/doctype-poster';
import { PosterSession } from '../../packages/view-poster/src/session.js';
import { decodeDraft } from '../../packages/view-poster/src/draft-codec.js';

const fontBytes = Uint8Array.from(readFileSync(resolve('packages/view-poster/assets/fonts/DMSans-Regular.ttf')));
const digest = createHash('sha256').update(fontBytes).digest('hex');
const nativeV3 = Uint8Array.from(readFileSync(resolve('tests/fixtures/v3/native-v3.poster')));
const sessions: PosterSession[] = [];
afterEach(async () => { sessions.splice(0).forEach(session => session.dispose()); await setImmediate(); });
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; }); return { promise, resolve, reject };
}
function fontScene(): PosterDraftSceneV4 {
  const scene = initialPosterScene(4);
  scene.fontSources.source = { byteLength: fontBytes.length, digest, mediaType: 'font/ttf', embedding: { fsType: 0, policyVersion: 'poster-font-embedding/1' } };
  scene.fonts.face = { kind: 'user', sourceId: 'source', family: 'DM Sans', postscriptName: 'DMSans-Regular', weight: 400, style: 'normal' };
  return scene;
}
const admission: FontSourcesValidator = async () => {};
function hostFor() {
  let draft: ViewDraft | null = null, version = 0;
  const unused = async (): Promise<never> => { throw new Error('Unused capability'); };
  const host = {
    loadDraft: vi.fn(async () => draft), saveDraft: vi.fn<HostImplementation['saveDraft']>(async request => {
      draft = { ...request, bytes: request.bytes.slice(0), updatedAt: new Date().toISOString() }; return draft;
    }), commitVersion: vi.fn<HostImplementation['commitVersion']>(async ({ baseVersionIdx }) => {
      if (baseVersionIdx !== version) throw new Error('base conflict'); return { versionIdx: ++version };
    }), storeBlob: vi.fn<HostImplementation['storeBlob']>(async ({ bytes, contentType }) => ({ blobHash: createHash('sha256').update(new Uint8Array(bytes)).digest('hex'), size: bytes.byteLength, contentType })),
    readBlob: vi.fn<HostImplementation['readBlob']>(async () => ({ bytes: fontBytes.slice().buffer, complete: true, contentType: 'font/ttf' })),
    listDrafts: async () => [], download: unused, composeComment: unused,
    selectThread: unused, listThreads: unused, getThread: unused, createThread: unused, appendComment: unused,
  } satisfies HostImplementation;
  return { host, draft: () => draft, setDraft: (value: ViewDraft | null) => { draft = value; } };
}
function target(validateFontSources: FontSourcesValidator = admission) {
  const transport = hostFor(), scene = initialPosterScene(4);
  const session = new PosterSession({ host: transport.host, scene, baseVersionIdx: 0, sourceIdentity: { documentId: 'm4-target', documentType: 'unidocs.poster/v4' }, validateFontSources });
  sessions.push(session); return { ...transport, scene, session };
}

describe('M4 session resource and review boundaries', () => {
  it('requires explicit v3 layout-review adoption and preserves real file provenance without a fabricated Host base', async () => {
    const { session, host, draft } = target(), before = clonePoster(session.scene);
    await expect(session.importNative(nativeV3)).rejects.toThrow('审查'); expect(session.scene).toEqual(before);
    const candidate = await session.prepareNativeImport(nativeV3);
    expect(candidate.sourceVersion).toBe(3); expect(candidate.targetVersion).toBe(4); expect(candidate.needsTextLayoutReview).toBe(true);
    expect(session.scene).toEqual(before); expect(host.commitVersion).not.toHaveBeenCalled();
    session.applyPreparedImport(candidate); expect(session.scene).toEqual(candidate.scene); expect(session.canUndo).toBe(true); expect(session.baseVersionIdx).toBe(0);
    await session.flushDraft(); const restored = decodeDraft(new Uint8Array(draft()!.bytes));
    const provenance = restored.state.migrationSource![0];
    expect(provenance).toEqual({ kind: 'file', format: 'native', digest: createHash('sha256').update(nativeV3).digest('hex'), savedScene: candidate.sourceScene });
    expect(Object.hasOwn(provenance, 'baseVersionIdx')).toBe(false); expect(Object.hasOwn(provenance, 'identity')).toBe(false);
    session.undo(); expect(session.scene).toEqual(before);
  });

  it.each(['scene', 'source', 'bytes', 'edit', 'readonly', 'base'] as const)('rejects a stale or altered prepared import: %s', async mutation => {
    const { session } = target(), candidate = await session.prepareNativeImport(nativeV3), before = clonePoster(session.scene);
    if (mutation === 'scene') candidate.scene.pages[candidate.scene.pageOrder[0]].name = 'tampered';
    if (mutation === 'source') candidate.sourceScene.pages[candidate.sourceScene.pageOrder[0]].name = 'tampered';
    if (mutation === 'bytes') candidate.bytes[Object.keys(candidate.bytes)[0]][0] ^= 1;
    if (mutation === 'edit') { const next = clonePoster(session.scene); next.pages['page-1'].name = 'new edit'; session.replace(next); }
    if (mutation === 'readonly') session.readOnly = true;
    if (mutation === 'base') session.baseVersionIdx = 1;
    expect(() => session.applyPreparedImport(candidate)).toThrow();
    expect(session.scene).toEqual(mutation === 'edit' ? { ...before, pages: { 'page-1': { ...before.pages['page-1'], name: 'new edit' } } } : before);
  });

  it('blocks new user-font registration through sync replace and adopts an admitted resource preview once', async () => {
    const { session } = target(), candidate = fontScene();
    expect(() => session.replace(candidate, { source: fontBytes })).toThrow('准入');
    const preview = session.captureScenePreview();
    await session.applyResourceScenePreview(preview.basis, candidate, { source: fontBytes });
    expect(session.scene).toEqual(candidate); expect(session.bytes.source).toEqual(fontBytes); expect(session.canUndo).toBe(true);
    session.undo(); expect(session.scene.fonts).toEqual({}); expect(session.bytes.source).toEqual(fontBytes);
    session.redo(); expect(session.scene).toEqual(candidate);
  });

  it('does not publish an async font candidate after the target changes', async () => {
    const gate = deferred<void>(), entered = deferred<void>();
    const { session } = target(async () => { entered.resolve(); await gate.promise; });
    const preview = session.captureScenePreview(), pending = session.applyResourceScenePreview(preview.basis, fontScene(), { source: fontBytes });
    const rejected = expect(pending).rejects.toThrow('变化'); await entered.promise;
    const edited = clonePoster(session.scene); edited.pages['page-1'].name = 'user edit'; session.replace(edited);
    gate.resolve(); await rejected; expect(session.scene).toEqual(edited); expect(session.bytes).toEqual({});
  });

  it('retains the in-flight source beyond 30 undo edits, then preserves it as the saved base', async () => {
    const { session, host, draft } = target(), preview = session.captureScenePreview();
    await session.applyResourceScenePreview(preview.basis, fontScene(), { source: fontBytes });
    const entered = deferred<void>(), gate = deferred<void>();
    host.storeBlob.mockImplementation(async ({ bytes, contentType }) => { entered.resolve(); await gate.promise; return { blobHash: digest, size: bytes.byteLength, contentType }; });
    const saving = session.save(); await entered.promise;
    const removed = initialPosterScene(4); removed.pages['page-1'].name = 'removed'; session.replace(removed);
    for (let index = 0; index < 32; index++) { const next = clonePoster(session.scene); next.pages['page-1'].name = `edit-${index}`; session.replace(next); }
    expect(session.bytes.source).toEqual(fontBytes); gate.resolve(); await saving;
    expect(session.dirty).toBe(true); expect(session.bytes.source).toEqual(fontBytes);
    const decoded = decodeDraft(new Uint8Array(draft()!.bytes)); expect(decoded.state.savedScene.fonts.face).toBeDefined(); expect(decoded.bytes.source).toEqual(fontBytes);
    await session.save(); expect(session.bytes).toEqual({}); expect(session.dirty).toBe(false);
  });

  it('keeps draft bytes after a commit conflict and rejects same-length font mutations before upload', async () => {
    const { session, host, draft } = target(), preview = session.captureScenePreview();
    await session.applyResourceScenePreview(preview.basis, fontScene(), { source: fontBytes });
    session.bytes.source[100] ^= 1;
    await expect(session.save()).rejects.toThrow('摘要'); expect(host.storeBlob).not.toHaveBeenCalled(); expect(draft()).not.toBeNull();
    session.bytes.source = fontBytes.slice(); host.commitVersion.mockRejectedValueOnce(new Error('base conflict'));
    await expect(session.save()).rejects.toThrow('conflict'); expect(session.dirty).toBe(true); expect(session.conflict).toBe(true); expect(session.bytes.source).toEqual(fontBytes);
  });

  it('font-only snapshots ACK before read and keep edits/export blocked through async admission', async () => {
    const gate = deferred<void>(), entered = deferred<void>(), { session, host } = target(async () => { entered.resolve(); await gate.promise; });
    const snapshot = await materializePosterSnapshot(fontScene(), { source: fontBytes }, async () => createSBlob(digest), { validateFontSources: admission });
    await session.acceptSnapshot(snapshot, { readOnly: false, viewVersion: { versionIdx: 1 } } as ViewContext);
    expect(host.readBlob).not.toHaveBeenCalled(); expect(session.loading).toBe(true);
    await entered.promise; expect(session.loading).toBe(true);
    expect(() => session.replace(initialPosterScene(4))).toThrow('素材');
    let exported = false; const exporting = session.exportNative().then(() => { exported = true; });
    await setImmediate(); expect(exported).toBe(false);
    gate.resolve(); await session.whenReady(); await exporting; expect(session.loading).toBe(false); expect(session.bytes.source).toEqual(fontBytes);
  });
});
