import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostImplementation } from '@unidocs/view-client';
import { clonePoster, initialPosterScene, type LoadedPhotoResource } from '../../packages/doctype-poster/src/index.js';
import { PosterSession } from '../../packages/view-poster/src/session.js';

const { load } = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('../../packages/view-poster/src/photo-library.js', () => ({
  PHOTO_RESOURCES: [{ id: 'autumn-market-pumpkin', name: '橙色南瓜', category: '秋日市集', collection: 'autumn-market-v1', tags: ['南瓜', '果实'] }],
  loadPhotoResource: load,
}));
import { applyLoadedIllustration } from '../../packages/view-poster/src/illustration-library.js';

// Small, real PNG bytes isolate insertion transactions from the catalog loader,
// whose byte/alpha decoding is covered by the opaque-sandbox integration tests.
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/mXPo5QAAAABJRU5ErkJggg==', 'base64'));
const loaded = (): LoadedPhotoResource => ({ assetId: 'fixture-image', asset: { mediaType: 'image/png', width: 1, height: 1, byteLength: png.length }, bytes: png.slice() });
const sessions: PosterSession[] = [];
function session(version: 1 | 2 | 3 | 4 = 4, validateAssets?: ConstructorParameters<typeof PosterSession>[0]['validateAssets']) {
  const unused = async (): Promise<never> => { throw new Error('No Host storage in this transaction fixture'); };
  const host = { readBlob: unused, storeBlob: unused, commitVersion: unused, saveDraft: unused, loadDraft: async () => null,
    listDrafts: async () => [], download: unused, composeComment: unused, selectThread: unused, listThreads: unused,
    getThread: unused, createThread: unused, appendComment: unused } satisfies HostImplementation;
  const result = new PosterSession({ scene: initialPosterScene(version), host, baseVersionIdx: 0, validateAssets });
  sessions.push(result); return result;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => { load.mockReset(); load.mockImplementation(async () => loaded()); });
afterEach(() => sessions.splice(0).forEach(value => value.dispose()));

describe('bundled transparent illustration insertion', () => {
  it.each([1, 2, 3, 4] as const)('inserts original bytes into v%d as an independent contain image in one undo step', async version => {
    const s = session(version), before = clonePoster(s.scene);
    const id = await applyLoadedIllustration(s, 'page-1', 'autumn-market-pumpkin', { point: { x: 120, y: 180 } });
    expect(s.scene.pages['page-1'].childIds).toEqual([id]);
    expect(s.scene.elements[id]).toMatchObject({ name: '橙色南瓜', type: 'image', assetId: 'fixture-image', fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 }, transform: [1, 0, 0, 1, 119.5, 179.5], slot: { state: 'filled' } });
    expect(s.bytes['fixture-image']).toEqual(png); expect(s.canUndo).toBe(true);
    const inserted = clonePoster(s.scene); s.undo(); expect(s.scene).toEqual(before); expect(s.canUndo).toBe(false);
    s.redo(); expect(s.scene).toEqual(inserted); expect(s.bytes['fixture-image']).toEqual(png);
  });

  it('reuses one pinned asset across separately movable copies and clamps a drop to the page', async () => {
    const s = session();
    const first = await applyLoadedIllustration(s, 'page-1', 'autumn-market-pumpkin');
    const second = await applyLoadedIllustration(s, 'page-1', 'autumn-market-pumpkin', { point: { x: -40, y: -70 } });
    expect(first).not.toBe(second); expect(Object.keys(s.scene.assets)).toEqual(['fixture-image']);
    expect(Object.keys(s.bytes)).toEqual(['fixture-image']); expect(s.scene.elements[second].transform).toEqual([1, 0, 0, 1, 0, 0]);
    s.undo(); expect(s.scene.pages['page-1'].childIds).toEqual([first]);
  });

  it.each(['in-place', 'input-cycle', 'save-start', 'dispose'] as const)('rejects stale bytes after %s without inserting a partial image', async condition => {
    const s = session(), pending = deferred<LoadedPhotoResource>(); load.mockReturnValueOnce(pending.promise);
    const applying = applyLoadedIllustration(s, 'page-1', 'autumn-market-pumpkin');
    if (condition === 'in-place') s.scene.pages['page-1'].name = '新编辑';
    if (condition === 'input-cycle') { s.pendingInput = true; s.pendingInput = false; }
    if (condition === 'save-start') await s.save();
    if (condition === 'dispose') s.dispose();
    pending.resolve(loaded());
    await expect(applying).rejects.toThrow('设计或页面已发生变化');
    expect(s.scene.pages['page-1'].childIds).toEqual([]); expect(s.scene.assets).toEqual({}); expect(s.bytes).toEqual({}); expect(s.canUndo).toBe(false);
  });

  it('cancels a page switch even while resource admission is awaiting validation', async () => {
    const validation = deferred<void>(), entered = deferred<void>(), abort = new AbortController();
    const s = session(4, async () => { entered.resolve(); await validation.promise; });
    const before = clonePoster(s.scene);
    const applying = applyLoadedIllustration(s, 'page-1', 'autumn-market-pumpkin', { signal: abort.signal });
    await entered.promise; abort.abort(); validation.resolve();
    await expect(applying).rejects.toThrow('状态发生变化');
    expect(s.scene).toEqual(before); expect(s.bytes).toEqual({}); expect(s.canUndo).toBe(false);
  });

  it('keeps state on loading or admission failure and supports an explicit retry', async () => {
    const s = session(), before = clonePoster(s.scene);
    load.mockRejectedValueOnce(new Error('图片素材摘要校验失败'));
    await expect(applyLoadedIllustration(s, 'page-1', 'autumn-market-pumpkin')).rejects.toThrow('摘要校验失败');
    expect(s.scene).toEqual(before); expect(s.bytes).toEqual({}); expect(s.canUndo).toBe(false);
    await applyLoadedIllustration(s, 'page-1', 'autumn-market-pumpkin');
    expect(s.scene.pages['page-1'].childIds).toHaveLength(1);
    const blocked = session(4, async () => { throw new Error('解码失败'); });
    await expect(applyLoadedIllustration(blocked, 'page-1', 'autumn-market-pumpkin')).rejects.toThrow('解码失败');
    expect(blocked.scene.assets).toEqual({}); expect(blocked.bytes).toEqual({}); expect(blocked.canUndo).toBe(false);
  });

  it('rejects unknown resources, unfinished text and missing pages before loading', async () => {
    const s = session();
    await expect(applyLoadedIllustration(s, 'page-1', 'missing')).rejects.toThrow('未知透明插画');
    s.pendingInput = true;
    await expect(applyLoadedIllustration(s, 'page-1', 'autumn-market-pumpkin')).rejects.toThrow('完成文字输入');
    s.pendingInput = false;
    await expect(applyLoadedIllustration(s, 'missing-page', 'autumn-market-pumpkin')).rejects.toThrow('页面不存在');
    expect(load).not.toHaveBeenCalled(); expect(s.canUndo).toBe(false);
  });
});
