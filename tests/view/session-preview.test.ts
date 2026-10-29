import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostImplementation } from '@unidocs/view-client';
import type { ViewContext, ViewDraft } from '@unidocs/protocol-platform';
import { applyOperations, BUILTIN_FONTS, clonePoster, elementBase, initialPosterScene, initialPosterSnapshot, instantiateTemplate, type PosterDraftScene } from '@unidocs/doctype-poster';
import { PosterSession } from '../../packages/view-poster/src/session.js';

const sessions: PosterSession[] = [];
afterEach(() => { sessions.splice(0).forEach(session => session.dispose()); vi.useRealTimers(); });
function fixture(scene: PosterDraftScene = initialPosterScene(3)) {
  let draft: ViewDraft | null = null;
  const unused = async (): Promise<never> => { throw new Error('Unused capability'); };
  const host = {
    readBlob: unused, storeBlob: unused, commitVersion: vi.fn(async () => ({ versionIdx: 1 })),
    saveDraft: vi.fn<HostImplementation['saveDraft']>(async request => {
      draft = { ...request, bytes: request.bytes.slice(0), updatedAt: new Date().toISOString() }; return draft;
    }), loadDraft: vi.fn(async () => draft), listDrafts: async () => [], download: unused, composeComment: unused,
    selectThread: unused, listThreads: unused, getThread: unused, createThread: unused, appendComment: unused,
  } satisfies HostImplementation;
  const session = new PosterSession({ host, scene, baseVersionIdx: 0 }); sessions.push(session);
  return { session, host };
}
const resize = (scene: PosterDraftScene) => applyOperations(scene, [{ type: 'resizePages', pageIds: [scene.pageOrder[0]], width: 900, height: 900, fit: 'none' }]);

describe('owned session preview transactions', () => {
  it('applies a mixed-page preview once and restores the entire design in one Undo/Redo', () => {
    const { session, host } = fixture();
    session.apply([{ type: 'addPage', pageId: 'other', name: 'Other', background: '#ffffff', size: { width: 1600, height: 900 } }]);
    const before = clonePoster(session.scene), captured = session.captureScenePreview(), result = resize(captured.scene);
    session.applyScenePreview(captured.basis, result);
    expect(session.scene).toEqual(result); expect(session.scene.pageSize).toEqual(before.pageSize);
    expect(session.scene.pages.other).toEqual(before.pages.other);
    expect(session.isScenePreviewCurrent(captured.basis)).toBe(false);
    session.undo(); expect(session.scene).toEqual(before);
    session.redo(); expect(session.scene).toEqual(result);
    expect(session.baseVersionIdx).toBe(0); expect(host.commitVersion).not.toHaveBeenCalled();
  });

  it('isolates caller scene/byte copies and makes cancellation leave history, draft and saved state unchanged', () => {
    vi.useFakeTimers();
    const { session, host } = fixture(instantiateTemplate('autumn-market', 3));
    const heroId = Object.keys(session.scene.elements).find(id => session.scene.elements[id].type === 'image')!;
    const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/mXPo5QAAAABJRU5ErkJggg==', 'base64'));
    session.apply([{ type: 'replaceImage', elementId: heroId, assetId: 'photo', asset: { byteLength: bytes.length, mediaType: 'image/png', width: 1, height: 1 } }], { photo: bytes });
    const before = clonePoster(session.scene), state = { dirty: session.dirty, undo: session.canUndo, redo: session.canRedo, base: session.baseVersionIdx };
    const captured = session.captureScenePreview();
    captured.scene.pages[captured.scene.pageOrder[0]].name = 'preview only'; captured.bytes.photo[40] ^= 0xff;
    expect(session.isScenePreviewCurrent(captured.basis)).toBe(true);
    session.releaseScenePreview(captured.basis); session.releaseScenePreview(captured.basis);
    expect(session.scene).toEqual(before); expect(session.bytes.photo).toEqual(bytes);
    expect({ dirty: session.dirty, undo: session.canUndo, redo: session.canRedo, base: session.baseVersionIdx }).toEqual(state);
    expect(host.saveDraft).not.toHaveBeenCalled(); expect(host.commitVersion).not.toHaveBeenCalled();
  });

  it('rejects forged, superseded and cross-session capabilities; releasing an old one keeps the new one', () => {
    const { session } = fixture(), other = fixture().session;
    const first = session.captureScenePreview(), second = session.captureScenePreview();
    session.releaseScenePreview(first.basis);
    expect(session.isScenePreviewCurrent(first.basis)).toBe(false);
    expect(session.isScenePreviewCurrent({ ...second.basis })).toBe(false);
    expect(other.isScenePreviewCurrent(second.basis)).toBe(false);
    expect(session.isScenePreviewCurrent(second.basis)).toBe(true);
    expect(() => other.applyScenePreview(second.basis, resize(second.scene))).toThrow('重新生成预览');
    expect(Object.isFrozen(second.basis)).toBe(true);
  });

  it('detects an in-place scene mutation without relying on revision or reference identity', () => {
    const { session } = fixture(), captured = session.captureScenePreview();
    session.scene.pages['page-1'].name = 'later edit';
    expect(() => session.applyScenePreview(captured.basis, resize(captured.scene))).toThrow('重新生成预览');
    expect(session.scene.pages['page-1'].name).toBe('later edit'); expect(session.canUndo).toBe(false);
  });

  it('detects same-ID, same-buffer, same-length image changes', () => {
    const { session } = fixture(instantiateTemplate('autumn-market', 3));
    const heroId = Object.keys(session.scene.elements).find(id => session.scene.elements[id].type === 'image')!;
    const data = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/mXPo5QAAAABJRU5ErkJggg==', 'base64'));
    session.apply([{ type: 'replaceImage', elementId: heroId, assetId: 'photo', asset: { byteLength: data.length, mediaType: 'image/png', width: 1, height: 1 } }], { photo: data });
    const captured = session.captureScenePreview(); session.bytes.photo[40] ^= 0xff;
    expect(session.isScenePreviewCurrent(captured.basis)).toBe(false);
    expect(() => session.applyScenePreview(captured.basis, resize(captured.scene))).toThrow('重新生成预览');
  });

  it.each(['pendingInput', 'readOnly', 'conflict'] as const)('permanently invalidates a preview when %s changes and then clears', key => {
    const { session } = fixture(), captured = session.captureScenePreview();
    session[key] = true; expect(() => session.captureScenePreview()).toThrow(); session[key] = false;
    expect(session.isScenePreviewCurrent(captured.basis)).toBe(false);
    expect(session.isScenePreviewCurrent(session.captureScenePreview().basis)).toBe(true);
  });

  it('invalidates when the base changes and returns, while assigning the same base preserves it', () => {
    const { session } = fixture(), captured = session.captureScenePreview();
    session.baseVersionIdx = 0; expect(session.isScenePreviewCurrent(captured.basis)).toBe(true);
    session.baseVersionIdx = 1; session.baseVersionIdx = 0;
    expect(session.isScenePreviewCurrent(captured.basis)).toBe(false);
  });

  it('rejects candidate accessors that change the session while cloning, without adding history', () => {
    const { session } = fixture(), captured = session.captureScenePreview(), result = resize(captured.scene);
    Object.defineProperty(result.pages['page-1'], 'name', { enumerable: true, get() { session.pendingInput = true; session.pendingInput = false; return 'candidate'; } });
    expect(() => session.applyScenePreview(captured.basis, result)).toThrow('重新生成预览');
    expect(session.scene).toEqual(initialPosterScene(3)); expect(session.canUndo).toBe(false);
  });

  it('rejects invalid candidates atomically and allows a new valid preview afterward', () => {
    const { session } = fixture(), captured = session.captureScenePreview();
    const invalid = clonePoster(captured.scene); if (invalid.schemaVersion === 3) invalid.pages['page-1'].size.width = 0;
    expect(() => session.applyScenePreview(captured.basis, invalid)).toThrow();
    expect(session.scene).toEqual(initialPosterScene(3)); expect(session.canUndo).toBe(false);
    const fresh = session.captureScenePreview(); session.applyScenePreview(fresh.basis, resize(fresh.scene));
    expect(session.canUndo).toBe(true);
  });

  it('invalidates on a failed save even when the base and scene are unchanged', async () => {
    const { session, host } = fixture(); session.replace(resize(session.scene));
    const captured = session.captureScenePreview(); host.saveDraft.mockRejectedValueOnce(new Error('disk full'));
    await expect(session.save()).rejects.toThrow('disk full');
    expect(session.baseVersionIdx).toBe(0); expect(session.scene).toEqual(captured.scene);
    expect(session.isScenePreviewCurrent(captured.basis)).toBe(false);
    expect(session.isScenePreviewCurrent(session.captureScenePreview().basis)).toBe(true);
  });

  it('rejects a preview beyond the real Host snapshot budget without publishing scene, history or draft', () => {
    const { session, host } = fixture(), captured = session.captureScenePreview(), oversized = clonePoster(captured.scene);
    oversized.fonts['noto-regular'] = { ...BUILTIN_FONTS['noto-regular'] };
    for (let index = 0; index < 900; index++) {
      const id = `text-${index}`; oversized.pages['page-1'].childIds.push(id);
      oversized.elements[id] = { ...elementBase(id, 100, 100), type: 'text', text: 'a'.repeat(10000), fontId: 'noto-regular',
        fontSize: 16, fill: '#112233', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' };
    }
    expect(() => session.applyScenePreview(captured.basis, oversized)).toThrow('正式快照字节预算超限');
    expect(session.scene).toEqual(initialPosterScene(3)); expect(session.canUndo).toBe(false); expect(session.dirty).toBe(false);
    expect(host.saveDraft).not.toHaveBeenCalled(); expect(host.commitVersion).not.toHaveBeenCalled();
  });

  it('updates same-version read-only context and rejects previews after dispose/reconnect', async () => {
    const { session } = fixture(), captured = session.captureScenePreview();
    await session.acceptSnapshot(initialPosterSnapshot(3), { readOnly: true, viewVersion: { versionIdx: 0 } } as ViewContext);
    expect(session.readOnly).toBe(true); expect(session.isScenePreviewCurrent(captured.basis)).toBe(false);
    session.readOnly = false; const newer = session.captureScenePreview(); session.dispose();
    expect(session.isScenePreviewCurrent(newer.basis)).toBe(false);
    expect(fixture().session.isScenePreviewCurrent(newer.basis)).toBe(false);
  });
});
