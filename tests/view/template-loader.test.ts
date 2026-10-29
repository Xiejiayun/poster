import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostImplementation } from '@unidocs/view-client';
import { applyOperations, clonePoster, initialPosterScene, type PosterDraftScene, type LocalAssetBytes } from '../../packages/doctype-poster/src/index.js';
const { materialize } = vi.hoisted(() => ({ materialize: vi.fn() }));
vi.mock('../../packages/view-poster/src/photo-library.js', () => ({ materializePhotoTemplate: materialize }));
import { applyLoadedTemplate } from '../../packages/view-poster/src/template-loader.js';
import { PosterSession } from '../../packages/view-poster/src/session.js';

const sessions: PosterSession[] = [];
afterEach(() => sessions.splice(0).forEach(value => value.dispose()));
function session() {
  const scene: PosterDraftScene = initialPosterScene(3);
  const unused = async (): Promise<never> => { throw new Error('Unused capability'); };
  const host = { readBlob: unused, storeBlob: unused, commitVersion: unused, saveDraft: unused, loadDraft: async () => null,
    listDrafts: async () => [], download: unused, composeComment: unused, selectThread: unused, listThreads: unused,
    getThread: unused, createThread: unused, appendComment: unused } satisfies HostImplementation;
  const value = new PosterSession({ scene, host, baseVersionIdx: 0 }); sessions.push(value);
  return Object.assign(value, { replace: vi.spyOn(value, 'replace') });
}
function deferred() {
  let resolve!: (value: { scene: PosterDraftScene; assets: LocalAssetBytes }) => void;
  const promise = new Promise<{ scene: PosterDraftScene; assets: LocalAssetBytes }>(done => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => materialize.mockReset());
describe('asynchronous template application', () => {
  it.each(['in-place', 'input-cycle', 'cancel', 'save-start', 'dispose'] as const)('rejects a late template after %s using the real session basis', async condition => {
    const s = session(), loading = deferred(); materialize.mockReturnValueOnce(loading.promise);
    const applying = applyLoadedTemplate(s, 'page-1', 'autumn-market');
    if (condition === 'in-place') s.scene.pages['page-1'].name = '原位编辑';
    if (condition === 'input-cycle') { s.pendingInput = true; s.pendingInput = false; }
    if (condition === 'cancel') s.releaseScenePreview(s.captureScenePreview().basis);
    if (condition === 'save-start') await s.save(); // Even a clean save invalidates the outstanding basis.
    if (condition === 'dispose') s.dispose();
    loading.resolve({ scene: initialPosterScene(3), assets: {} });
    await expect(applying).rejects.toThrow('设计已发生变化');
    expect(s.replace).not.toHaveBeenCalled(); expect(s.canUndo).toBe(false);
  });
  it.each(['replace-page', 'insert-pages'] as const)('rejects a stale loaded template during %s instead of overwriting newer scene edits', async mode => {
    const s = session(), loading = deferred();
    materialize.mockReturnValue(loading.promise);
    const applying = applyLoadedTemplate(s, 'page-1', 'autumn-market', { mode });
    s.scene = clonePoster(s.scene); s.scene.pages['page-1'].background = '#123456';
    loading.resolve({ scene: initialPosterScene(3), assets: {} });
    await expect(applying).rejects.toThrow('设计已发生变化');
    expect(s.replace).not.toHaveBeenCalled();
    expect(s.scene.pages['page-1'].background).toBe('#123456');
  });
  it('protects uncommitted text both before and during image loading', async () => {
    const s = session(); s.pendingInput = true;
    await expect(applyLoadedTemplate(s, 'page-1', 'autumn-market')).rejects.toThrow('完成文字输入');
    expect(materialize).not.toHaveBeenCalled();
    s.pendingInput = false;
    const loading = deferred(); materialize.mockReturnValue(loading.promise);
    const applying = applyLoadedTemplate(s, 'page-1', 'autumn-market');
    s.pendingInput = true; loading.resolve({ scene: initialPosterScene(3), assets: {} });
    await expect(applying).rejects.toThrow('设计已发生变化');
    expect(s.replace).not.toHaveBeenCalled();
  });
  it('keeps the previous document on resource failure and permits a later retry', async () => {
    const s = session(), previous = clonePoster(s.scene);
    materialize.mockRejectedValueOnce(new Error('摄影素材校验失败'));
    await expect(applyLoadedTemplate(s, 'page-1', 'autumn-market')).rejects.toThrow('摄影素材校验失败');
    expect(s.scene).toEqual(previous); expect(s.replace).not.toHaveBeenCalled();
    materialize.mockImplementationOnce(async (scene: PosterDraftScene) => ({ scene, assets: {} }));
    const pageId = await applyLoadedTemplate(s, 'page-1', 'autumn-market');
    expect(s.replace).toHaveBeenCalledTimes(1);
    const next = s.replace.mock.calls[0]![0] as PosterDraftScene;
    expect(next.pages[pageId].name).toBe('秋日创意市集');
  });
  it('inserts all template pages in one replacement and returns the first new page', async () => {
    const s = session();
    s.scene = applyOperations(s.scene, [{ type: 'addPage', pageId: 'existing-last', name: '已有末页' }]);
    const template = applyOperations(initialPosterScene(3), [
      { type: 'renamePage', pageId: 'page-1', name: '套系封面' },
      { type: 'addPage', pageId: 'template-detail', name: '套系内页' },
    ]);
    materialize.mockResolvedValueOnce({ scene: template, assets: {} });
    const pageId = await applyLoadedTemplate(s, 'page-1', 'autumn-market', { mode: 'insert-pages' });
    expect(s.replace).toHaveBeenCalledOnce();
    const next = s.replace.mock.calls[0]![0] as PosterDraftScene;
    expect(next.pageOrder).toHaveLength(4); expect(pageId).toBe(next.pageOrder[1]);
    expect(next.pageOrder.map(id => next.pages[id].name)).toEqual(['海报', '套系封面', '套系内页', '已有末页']);
  });
  it('selects a later template page and preserves the design when an invalid page is requested', async () => {
    const s = session(), template = applyOperations(initialPosterScene(3), [{ type: 'addPage', pageId: 'template-detail', name: '套系内页' }]);
    materialize.mockResolvedValue({ scene: template, assets: {} });
    const pageId = await applyLoadedTemplate(s, 'page-1', 'autumn-market', { mode: 'replace-page', pageIndex: 1 });
    const next = s.replace.mock.calls[0]![0] as PosterDraftScene;
    expect(next.pageOrder).toEqual([pageId]); expect(next.pages[pageId].name).toBe('套系内页');
    s.replace.mockClear(); const before = clonePoster(s.scene);
    await expect(applyLoadedTemplate(s, 'page-1', 'autumn-market', { mode: 'insert-pages', pageIndex: 2 })).rejects.toThrow('模板页面不存在');
    expect(s.replace).not.toHaveBeenCalled(); expect(s.scene).toEqual(before);
  });
});
