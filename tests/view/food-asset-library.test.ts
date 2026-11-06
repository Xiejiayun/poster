import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostImplementation } from '@unidocs/view-client';
import { clonePoster, elementBase, fullCrop, initialPosterScene, verifyBuiltinPhoto, type LoadedPhotoResource, type LocalAssetBytes, type PosterDraftScene } from '../../packages/doctype-poster/src/index.js';
import { applyFoodAsset } from '../../packages/view-poster/src/food-asset-library.js';
import { PosterSession } from '../../packages/view-poster/src/session.js';
import { deferred, foodManifest, foodWebp, sha } from './food-asset-fixture.js';

const resource = foodManifest().assets[0]!;
const loaded = (): LoadedPhotoResource => verifyBuiltinPhoto({ ...resource, module: '' }, foodWebp);
function catalog() {
  return { get: (id: string) => id === resource.id ? resource : undefined, load: vi.fn(async () => loaded()) };
}
const sessions: PosterSession[] = [];
function session(options: { version?: 1 | 2 | 3 | 4; scene?: PosterDraftScene; bytes?: LocalAssetBytes;
  validateAssets?: ConstructorParameters<typeof PosterSession>[0]['validateAssets'] } = {}) {
  const unused = async (): Promise<never> => { throw new Error('No Host storage in this insertion fixture'); };
  const host = { readBlob: unused, storeBlob: unused, commitVersion: vi.fn(unused), saveDraft: vi.fn(unused), loadDraft: async () => null,
    listDrafts: async () => [], download: unused, composeComment: unused, selectThread: unused, listThreads: unused,
    getThread: unused, createThread: unused, appendComment: unused } satisfies HostImplementation;
  const value = new PosterSession({ scene: options.scene ?? initialPosterScene(options.version ?? 4), host, baseVersionIdx: 0,
    bytes: options.bytes, validateAssets: options.validateAssets });
  sessions.push(value); return { value, host };
}
afterEach(() => sessions.splice(0).forEach(value => value.dispose()));

describe('food catalog insertion transaction', () => {
  it.each([1, 2, 3, 4] as const)('inserts the selected original in v%d with one undo step and its verified source identity', async version => {
    const { value: s, host } = session({ version }), pack = catalog(), before = clonePoster(s.scene);
    const id = await applyFoodAsset(s, 'page-1', pack, resource.id, { point: { x: 120, y: 180 } });
    const assetId = `photo-${sha(foodWebp)}`;
    expect(pack.load).toHaveBeenCalledWith(resource.id, { signal: undefined });
    expect(s.scene.elements[id]).toMatchObject({ name: resource.name, type: 'image', assetId, fit: 'contain',
      crop: { x: 0, y: 0, width: 1, height: 1 }, transform: [1, 0, 0, 1, 119.5, 179.5], slot: { key: resource.id, state: 'filled' } });
    expect(s.scene.pages['page-1'].childIds).toEqual([id]); expect(s.bytes[assetId]).toEqual(foodWebp);
    expect(host.commitVersion).not.toHaveBeenCalled();
    const inserted = clonePoster(s.scene); s.undo(); expect(s.scene).toEqual(before); expect(s.canUndo).toBe(false);
    s.redo(); expect(s.scene).toEqual(inserted); expect(s.bytes[assetId]).toEqual(foodWebp);
  });

  it('keeps separate movable copies bound to the same original resource', async () => {
    const { value: s } = session(), pack = catalog();
    const first = await applyFoodAsset(s, 'page-1', pack, resource.id);
    const second = await applyFoodAsset(s, 'page-1', pack, resource.id, { point: { x: -40, y: -70 } });
    expect(first).not.toBe(second); expect(Object.keys(s.scene.assets)).toEqual([loaded().assetId]);
    expect(Object.keys(s.bytes)).toEqual([loaded().assetId]); expect(s.scene.elements[second].transform).toEqual([1, 0, 0, 1, 0, 0]);
    s.undo(); expect(s.scene.pages['page-1'].childIds).toEqual([first]);
  });

  it('rejects a slow load after page changes without overwriting the newer scene', async () => {
    const { value: s, host } = session(), pack = catalog(), gate = deferred<LoadedPhotoResource>();
    pack.load.mockReturnValueOnce(gate.promise);
    const applying = applyFoodAsset(s, 'page-1', pack, resource.id);
    s.scene.pages['page-1'].name = '新页面内容'; const changed = clonePoster(s.scene);
    gate.resolve(loaded());
    await expect(applying).rejects.toThrow('设计或页面已发生变化');
    expect(s.scene).toEqual(changed); expect(s.bytes).toEqual({}); expect(s.canUndo).toBe(false);
    expect(host.saveDraft).not.toHaveBeenCalled(); expect(host.commitVersion).not.toHaveBeenCalled();
  });

  it('invalidates an aborted insertion while resource admission is awaiting validation', async () => {
    const validation = deferred<void>(), entered = deferred<void>(), abort = new AbortController();
    const { value: s, host } = session({ validateAssets: async () => { entered.resolve(); await validation.promise; } });
    const before = clonePoster(s.scene), pack = catalog();
    const applying = applyFoodAsset(s, 'page-1', pack, resource.id, { signal: abort.signal });
    await entered.promise; abort.abort(); validation.resolve();
    await expect(applying).rejects.toThrow('状态发生变化');
    expect(s.scene).toEqual(before); expect(s.bytes).toEqual({}); expect(s.canUndo).toBe(false);
    expect(host.saveDraft).not.toHaveBeenCalled(); expect(host.commitVersion).not.toHaveBeenCalled();
  });

  it('preserves scene, bytes, history and draft when the real asset-count budget is exhausted', async () => {
    const scene = initialPosterScene(4), bytes: LocalAssetBytes = {}, image = loaded();
    for (let index = 0; index < 32; index++) {
      const id = `existing-${index}`; scene.assets[id] = { ...image.asset }; bytes[id] = foodWebp.slice();
      scene.elements[id] = { ...elementBase(id, 1, 1), blendMode: 'normal', type: 'image', assetId: id, fit: 'contain', crop: fullCrop() };
      scene.pages['page-1'].childIds.push(id);
    }
    const { value: s, host } = session({ scene, bytes }), before = clonePoster(s.scene), beforeBytes = structuredClone(s.bytes), pack = catalog();
    await expect(applyFoodAsset(s, 'page-1', pack, resource.id)).rejects.toThrow(/素材|assets/);
    expect(s.scene).toEqual(before); expect(s.bytes).toEqual(beforeBytes); expect(s.canUndo).toBe(false); expect(s.dirty).toBe(false);
    expect(host.saveDraft).not.toHaveBeenCalled(); expect(host.commitVersion).not.toHaveBeenCalled();
  });

  it('keeps the document on load failure and allows an explicit retry', async () => {
    const { value: s } = session(), pack = catalog(), before = clonePoster(s.scene);
    pack.load.mockRejectedValueOnce(new Error('Host image digest mismatch'));
    await expect(applyFoodAsset(s, 'page-1', pack, resource.id)).rejects.toThrow('digest mismatch');
    expect(s.scene).toEqual(before); expect(s.bytes).toEqual({}); expect(s.canUndo).toBe(false);
    await applyFoodAsset(s, 'page-1', pack, resource.id); expect(s.scene.pages['page-1'].childIds).toHaveLength(1);
  });

  it('does not load unknown resources, unfinished input, missing pages, or pre-aborted requests', async () => {
    const { value: s } = session(), pack = catalog(), abort = new AbortController(); abort.abort();
    await expect(applyFoodAsset(s, 'page-1', pack, 'missing')).rejects.toThrow('未知食品素材');
    s.pendingInput = true;
    await expect(applyFoodAsset(s, 'page-1', pack, resource.id)).rejects.toThrow('完成文字输入'); s.pendingInput = false;
    await expect(applyFoodAsset(s, 'missing-page', pack, resource.id)).rejects.toThrow('页面不存在');
    await expect(applyFoodAsset(s, 'page-1', pack, resource.id, { signal: abort.signal })).rejects.toThrow('已取消');
    expect(pack.load).not.toHaveBeenCalled(); expect(s.canUndo).toBe(false);
  });
});
