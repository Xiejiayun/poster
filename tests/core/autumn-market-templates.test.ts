import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { createSBlob, isSBlob } from '@unidocs/svalue-codec';
import type { DocumentTypeContext } from '@unidocs/protocol';
import {
  applyLibraryTemplatePages, applyOperations, assertPosterScene, AUTUMN_MARKET_ASSET_IDS, AUTUMN_MARKET_TEMPLATES,
  clonePoster, createPosterDocumentType, createTemplateIdFactory, exportNativePoster, importNativePoster, initialPosterSnapshot,
  instantiateAutumnMarketTemplate, instantiateTemplate, materializeTemplateImages, migratePosterSceneToV4, POSTER_TEMPLATES,
  TEMPLATE_IMAGE_SETS, TEMPLATE_PHOTOS, toDraftScene, verifyBuiltinPhoto,
  type LoadedPhotoResource, type PhotoResource, type PosterAgentOperation,
} from '../../packages/doctype-poster/src/index.js';
import manifest from '../../packages/view-poster/assets/photos/manifest.json' with { type: 'json' };

const templateId = 'autumn-market-collage', root = new URL('../../', import.meta.url);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const resources = AUTUMN_MARKET_ASSET_IDS.map(id => `autumn-market-${id}`);
function expectBytes(actual: Uint8Array, expected: Uint8Array): void {
  expect(actual.byteLength).toBe(expected.byteLength);
  expect(Buffer.compare(actual, expected)).toBe(0);
}
function expectAssetBytes(actual: Record<string, Uint8Array>, expected: Record<string, Uint8Array>): void {
  expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort());
  for (const id of Object.keys(expected)) expectBytes(actual[id], expected[id]);
}
const loadPhoto = async (id: string) => {
  const resource = manifest.find(item => item.id === id); if (!resource) throw new Error('Missing bundled image: ' + id);
  return verifyBuiltinPhoto(resource as PhotoResource, await readFile(new URL('packages/view-poster/assets/photos/' + resource.file, root)));
};
function storage() {
  const blobs = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const context: DocumentTypeContext = {
    makeSBlob: vi.fn(async ({ data, contentType }) => { const bytes = data.slice(), hash = sha(bytes); blobs.set(hash, { bytes, contentType }); return createSBlob(hash); }),
    openSBlob: vi.fn(async blob => {
      expect(isSBlob(blob)).toBe(true); const record = blobs.get(blob.hash); if (!record) throw new Error('Missing test blob');
      return { size: record.bytes.length, contentType: record.contentType, readBytes: async ({ offset, length }: { offset: number; length?: number }) => record.bytes.slice(offset, length === undefined ? undefined : offset + length), async *read() { yield record.bytes.slice(); } };
    }),
  };
  return { context, blobs };
}

describe('autumn market editable template', () => {
  it('adds one discoverable composition without replacing the retired MVP or single-photo bindings', () => {
    expect(POSTER_TEMPLATES.filter(template => template.id === templateId)).toEqual(AUTUMN_MARKET_TEMPLATES);
    expect(POSTER_TEMPLATES.some(template => String(template.id) === 'autumn-market')).toBe(false);
    expect(Object.values(instantiateTemplate('autumn-market').elements).filter(element => element.type === 'image')).toHaveLength(1);
    expect(Object.keys(TEMPLATE_PHOTOS)).toHaveLength(9);
    expect(TEMPLATE_IMAGE_SETS[templateId].map(binding => binding.resource)).toEqual(resources);
    expect(() => instantiateAutumnMarketTemplate('unknown', createTemplateIdFactory('unknown'))).toThrow('未知秋日市集模板');
  });

  it.each([1, 2, 3, 4] as const)('authors v%i with ten movable image slots and independently editable copy', version => {
    const scene = instantiateTemplate(templateId, { targetVersion: version, idFactory: createTemplateIdFactory('design') });
    assertPosterScene(scene); expect(scene.schemaVersion).toBe(version); expect(scene.pageSize).toEqual({ width: 1080, height: 1440 });
    expect(scene.assets).toEqual({}); expect(scene.pageOrder).toHaveLength(1); expect(scene.pages[scene.pageOrder[0]].childIds).toHaveLength(20);
    const images = Object.entries(scene.elements).filter(([, element]) => element.type === 'image'); expect(images).toHaveLength(10);
    expect(images.map(([, element]) => element.slot?.key).sort()).toEqual([...resources].sort());
    for (const [id, element] of images) {
      expect(element).toMatchObject({ assetId: null, fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 }, locked: false, hidden: false, slot: { state: 'placeholder' } });
      expect(scene.pages[scene.pageOrder[0]].childIds).toContain(id);
    }
    for (const element of Object.values(scene.elements)) {
      expect(element.type).not.toBe('group'); expect(element.locked).toBe(false); expect(element.hidden).toBe(false);
      const [a, b, c, d, tx, ty] = element.transform;
      for (const [x, y] of [[0, 0], [element.width, 0], [0, element.height], [element.width, element.height]]) {
        expect(a * x + c * y + tx).toBeGreaterThanOrEqual(0); expect(a * x + c * y + tx).toBeLessThanOrEqual(1080);
        expect(b * x + d * y + ty).toBeGreaterThanOrEqual(0); expect(b * x + d * y + ty).toBeLessThanOrEqual(1440);
      }
    }
    const before = clonePoster(scene), [pumpkinId] = images.find(([, element]) => element.slot?.key === 'autumn-market-pumpkin')!;
    const moved = applyOperations(scene, [{ type: 'setTransform', elementId: pumpkinId, transform: [1, 0, 0, 1, 320, 740] }]);
    expect(Object.keys(scene.elements).filter(id => JSON.stringify(scene.elements[id]) !== JSON.stringify(moved.elements[id]))).toEqual([pumpkinId]);
    expect(scene).toEqual(before);
    expect(Object.values(scene.elements).filter(element => element.type === 'text' && element.slot?.state === 'placeholder').map(element => element.slot!.key)).toEqual(['date', 'venue']);
    expect(Object.values(scene.elements).find(element => element.slot?.key === 'title')).toMatchObject({ type: 'text', text: '秋日市集', slot: { state: 'filled' } });
    expect(Object.values(scene.elements).find(element => element.slot?.key === 'sample-label')).toMatchObject({ type: 'text', text: '示例时间与地点 · 请按实际活动修改', slot: { state: 'filled' } });
    if (version === 4) expect(scene).toEqual(migratePosterSceneToV4(instantiateTemplate(templateId, { targetVersion: 3, idFactory: createTemplateIdFactory('design') })));
  });
});

describe('shared multi-image preparation', () => {
  it('fills all image slots with pinned bytes and preserves every independent layer through native export', async () => {
    const scene = instantiateTemplate(templateId), before = clonePoster(scene), loader = vi.fn(loadPhoto);
    const prepared = await materializeTemplateImages(scene, templateId, loader);
    expect(loader.mock.calls.map(([id]) => id)).toEqual(resources); expect(scene).toEqual(before);
    expect(Object.keys(prepared.scene.assets)).toHaveLength(10); expect(Object.keys(prepared.assets)).toHaveLength(10);
    for (const [id, element] of Object.entries(scene.elements)) {
      const filled = prepared.scene.elements[id];
      if (element.type !== 'image') { expect(filled).toEqual(element); continue; }
      const photo = await loadPhoto(element.slot!.key);
      expect(filled).toEqual({ ...element, assetId: photo.assetId, slot: { ...element.slot, state: 'filled' } });
      expectBytes(prepared.assets[photo.assetId], photo.bytes); expect(prepared.assets[photo.assetId]).not.toBe(photo.bytes);
    }
    const reopened = await importNativePoster(await exportNativePoster(prepared.scene, prepared.assets));
    expect(reopened.scene).toEqual(prepared.scene); expectAssetBytes(reopened.assets, prepared.assets);
  });

  it('captures the template before loading and drains sibling loads when one image is missing', async () => {
    const loaded = new Map(await Promise.all(resources.map(async id => [id, await loadPhoto(id)] as const)));
    const scene = instantiateTemplate(templateId), before = clonePoster(scene);
    let finish!: (value: LoadedPhotoResource) => void, completed = false;
    const last = new Promise<LoadedPhotoResource>(resolve => { finish = resolve; });
    const loader = vi.fn((id: string) => { if (id === resources[0]) throw new Error('Missing collection image'); return id === resources.at(-1) ? last : Promise.resolve(loaded.get(id)!); });
    const outcome = materializeTemplateImages(scene, templateId, loader).then(() => null, error => { completed = true; return error; });
    await Promise.resolve(); await Promise.resolve(); expect(completed).toBe(false);
    expect(scene).toEqual(before); expect(loader).toHaveBeenCalledTimes(10);
    finish(loaded.get(resources.at(-1)!)!); expect(await outcome).toEqual(new Error('Missing collection image')); expect(scene).toEqual(before);

    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const preparing = materializeTemplateImages(scene, templateId, async id => { await held; return loaded.get(id)!; });
    scene.pages[scene.pageOrder[0]].name = 'Concurrent caller edit'; release();
    expect((await preparing).scene.pages[before.pageOrder[0]].name).toBe(before.pages[before.pageOrder[0]].name);
  });

  it('rejects a corrupt late image without mutating the caller or publishing any partial Agent blobs', async () => {
    const scene = instantiateTemplate(templateId), before = clonePoster(scene), store = storage();
    const loader = async (id: string) => {
      const photo = await loadPhoto(id); if (id === resources.at(-1)) photo.bytes[photo.bytes.length - 1] ^= 1; return photo;
    };
    await expect(materializeTemplateImages(scene, templateId, loader)).rejects.toThrow(/身份或字节/); expect(scene).toEqual(before);
    const initial = initialPosterSnapshot(4), type = createPosterDocumentType(store.context, 4, {}, { loadPhoto: loader });
    await expect(type.apply([{ kind: 'instantiate_template', templateId, idPrefix: 'failed', replace: false }], initial)).rejects.toThrow(/身份或字节/);
    expect(store.context.makeSBlob).not.toHaveBeenCalled(); expect(initial).toEqual(initialPosterSnapshot(4));
    await expect(materializeTemplateImages(scene, templateId)).rejects.toThrow('素材服务');
    expect(await materializeTemplateImages(scene, 'constructor')).toEqual({ scene, assets: {} });
  });
});

describe('Operator autumn template preparation', () => {
  it.each(['instantiate_template', 'apply_template_pages'] as const)('%s retains all ten real image resources through the same preparation used by the View', async kind => {
    const store = storage(), type = createPosterDocumentType(store.context, 4, {}, { loadPhoto }), initial = initialPosterSnapshot(4), prefix = 'autumn';
    const source = await materializeTemplateImages(instantiateTemplate(templateId, { targetVersion: 4, idFactory: createTemplateIdFactory(prefix) }), templateId, loadPhoto);
    const operation: PosterAgentOperation = kind === 'instantiate_template' ? { kind, templateId, idPrefix: prefix, replace: false }
      : { kind, templateId, templateVersion: '1', idPrefix: prefix, targetPageId: 'page-1', application: { mode: 'replace-page' } };
    const expectedScene = kind === 'instantiate_template' ? source.scene
      : applyLibraryTemplatePages(toDraftScene(initial), 'page-1', source.scene, source.assets, {}, { mode: 'replace-page' }, undefined, prefix).scene;
    const result = await type.apply([operation], initial);
    expect(toDraftScene(result)).toEqual(expectedScene); expect(Object.keys(result.assets)).toHaveLength(10); expect(store.blobs.size).toBe(10);
    for (const [id, asset] of Object.entries(result.assets)) {
      expect(isSBlob(asset.blob)).toBe(true); expectBytes(store.blobs.get(asset.blob.hash)!.bytes, source.assets[id]);
    }
    const reopened = await importNativePoster(await type.formats.poster.save(result));
    expect(reopened.scene).toEqual(expectedScene); expectAssetBytes(reopened.assets, source.assets);
  });
});
