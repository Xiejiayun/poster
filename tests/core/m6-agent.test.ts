import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createSBlob, isSBlob } from '@unidocs/svalue-codec';
import type { DocumentTypeContext } from '@unidocs/protocol';
import {
  agentCheckBasisDigest, applyLibraryTemplatePages, applyOperations, bindTemplatePhoto, BUILTIN_FONT_ASSETS, checkAgentDocumentText,
  clonePoster, createPosterAgent, createPosterDocumentType, createTemplateIdFactory, initialPosterScene, initialPosterSnapshot,
  instantiateTemplate, POSTER_AGENT_CHECK_LIMITS, TEMPLATE_PHOTOS, toDraftScene, verifyBuiltinPhoto, workingCopyIdentity,
  type AgentTextCheck, type LocalAssetBytes, type PhotoResource, type PosterAgentOperation, type PosterDraftSceneV4, type PosterSnapshot,
  type TextElementV4,
} from '../../packages/doctype-poster/src/index.js';
import { createTextEngine } from '../../packages/doctype-poster/src/text-layout/index.js';
import { applyLibraryTemplatePages as viewApply } from '../../packages/view-poster/src/editor-actions.js';
import manifest from '../../packages/view-poster/assets/photos/manifest.json' with { type: 'json' };
import { operatorAssetModuleSource } from '../../scripts/build-operator-assets.js';
import { richScene, richText } from './v4-test-support.js';

const root = new URL('../../', import.meta.url), sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const loadPhoto = async (id: string) => {
  const metadata = manifest.find(item => item.id === id); if (!metadata) throw new Error('unknown photo');
  return verifyBuiltinPhoto(metadata as PhotoResource, new Uint8Array(await readFile(new URL('packages/view-poster/assets/photos/' + metadata.file, root))));
};
const readFont = async (id: string) => new Uint8Array(await readFile(new URL('packages/view-poster/assets/fonts/' + BUILTIN_FONT_ASSETS[id].file, root)));
let engine: Awaited<ReturnType<typeof createTextEngine>>;
beforeAll(async () => {
  const directory = new URL('packages/doctype-poster/assets/text-runtime/', root), metadata = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8'));
  const modules = Object.fromEntries(await Promise.all(metadata.modules.map(async (item: { id: string; file: string; sha256: string }) => {
    const bytes = await readFile(new URL(item.file, directory)); expect(sha(bytes)).toBe(item.sha256);
    return [item.id, new WebAssembly.Module(bytes)];
  })));
  engine = await createTextEngine({ hb: modules.harfbuzz, codec: modules.codec, callbacks: modules, identity: metadata.identity });
});
afterAll(() => engine?.dispose());
function storage() {
  const blobs = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const context: DocumentTypeContext = {
    makeSBlob: vi.fn(async ({ data, contentType }) => { const bytes = data.slice(), hash = sha(bytes); blobs.set(hash, { bytes, contentType }); return createSBlob(hash); }),
    openSBlob: vi.fn(async blob => {
      expect(isSBlob(blob)).toBe(true); const record = blobs.get(blob.hash); if (!record) throw new Error('missing test blob');
      return { size: record.bytes.length, contentType: record.contentType, readBytes: vi.fn(async ({ offset, length }) => record.bytes.slice(offset, length === undefined ? undefined : offset + length)), async *read() { yield record.bytes.slice(); } };
    }),
  };
  return { context, blobs };
}
const services = { loadPhoto, checkV4Text: (scene: Parameters<typeof checkAgentDocumentText>[0], bytes: LocalAssetBytes) => checkAgentDocumentText(scene, bytes, engine, readFont) };

describe('M6 shared templates and pinned photos', () => {
  it('uses the pinned image catalog and all nine legacy photo-template bindings', async () => {
    for (const resource of manifest) {
      const loaded = await loadPhoto(resource.id); expect(sha(loaded.bytes)).toBe(resource.sha256);
      const corrupted = loaded.bytes.slice(); corrupted[corrupted.length - 1] ^= 1;
      expect(() => verifyBuiltinPhoto(resource as PhotoResource, corrupted)).toThrow(/摘要|图片头/);
      expect(() => verifyBuiltinPhoto({ ...resource, sha256: '0'.repeat(64) } as PhotoResource, loaded.bytes)).toThrow(/摘要/);
      expect(() => verifyBuiltinPhoto(resource as PhotoResource, corrupted.subarray(1))).toThrow(/长度/);
    }
    for (const [id, binding] of Object.entries(TEMPLATE_PHOTOS)) {
      const template = instantiateTemplate(id, { targetVersion: 4, idFactory: createTemplateIdFactory('source') }), before = clonePoster(template);
      const photo = await loadPhoto(binding.resource), result = bindTemplatePhoto(template, binding, photo);
      expect(Object.values(result.scene.elements).filter(item => item.type === 'image' && item.slot?.key === binding.slot).every(item => item.type === 'image' && item.assetId === photo.assetId && item.slot?.state === 'filled')).toBe(true);
      expect(sha(result.assets[photo.assetId])).toBe(sha(photo.bytes)); expect(result.assets[photo.assetId]).not.toBe(photo.bytes); expect(template).toEqual(before);
    }
    const photo = await loadPhoto('october-still-life');
    expect(() => bindTemplatePhoto(initialPosterScene(4), TEMPLATE_PHOTOS['october-editorial'], photo)).toThrow(/占位/);
  }, 30000);

  it('uses one deterministic copier for the View and Agent, preserving non-target pages and exact image bytes', async () => {
    const store = storage(), type = createPosterDocumentType(store.context, 4, {}, services);
    const target = applyOperations(richScene('保留内容'), [{ type: 'addPage', pageId: 'target', size: { width: 900, height: 900 } }]);
    const operation: PosterAgentOperation = { kind: 'apply_template_pages', templateId: 'atelier-editorial-set', templateVersion: '1', targetPageId: 'target', application: { mode: 'replace-page', pageIndex: 2, sizePolicy: 'fit-current' }, idPrefix: 'intent' };
    const source = bindTemplatePhoto(instantiateTemplate(operation.templateId, { targetVersion: 4, idFactory: createTemplateIdFactory('intent') }), TEMPLATE_PHOTOS[operation.templateId], await loadPhoto('atelier-still-life'));
    const expected = viewApply(target, 'target', source.scene, source.assets, {}, operation.application, undefined, 'intent');
    const result = await type.apply([operation], { ...target, assets: {}, fontSources: {} });
    expect(toDraftScene(result)).toEqual(expected.scene); expect(result.pages['page-1']).toEqual(target.pages['page-1']); expect(result.elements.text).toEqual(target.elements.text); expect(result.pageOrder).toEqual(target.pageOrder);
    for (const asset of Object.values(result.assets)) expect(sha(store.blobs.get(asset.blob.hash)!.bytes)).toBe(asset.blob.hash);
    const again = await type.apply([operation], { ...target, assets: {}, fontSources: {} }); expect(again).toEqual(result);
    const insert = { ...operation, application: { mode: 'insert-pages' as const } };
    await expect(type.apply([insert], initialPosterSnapshot(4))).rejects.toThrow(/页面不存在/);
    const inserted = await type.apply([{ ...insert, targetPageId: 'page-1' }], initialPosterSnapshot(4));
    expect(inserted.pageOrder).toHaveLength(6); expect(Object.values(inserted.assets)).toHaveLength(1);
  }, 30000);

  it('rejects unknown versions, locks, missing anchors, unavailable assets and malformed application before publishing', async () => {
    const store = storage(), type = createPosterDocumentType(store.context, 4, {}, services), initial = richScene();
    const snapshot: PosterSnapshot = { ...initial, assets: {}, fontSources: {} };
    const operation: PosterAgentOperation = { kind: 'apply_template_pages', templateId: 'october-editorial', templateVersion: '1', targetPageId: 'page-1', application: { mode: 'replace-page' }, idPrefix: 'intent' };
    await expect(type.apply([{ ...operation, templateVersion: 'other' }], snapshot)).rejects.toThrow(/版本/);
    await expect(type.apply([{ ...operation, targetPageId: 'missing' }], snapshot)).rejects.toThrow(/页面不存在/);
    const locked = clonePoster(snapshot); locked.elements.text.locked = true;
    await expect(type.apply([operation], locked)).rejects.toThrow(/锁定/);
    await expect(createPosterDocumentType(store.context, 4).apply([operation], snapshot)).rejects.toThrow(/素材服务/);
    expect(store.context.makeSBlob).not.toHaveBeenCalled(); expect(snapshot).toEqual({ ...initial, assets: {}, fontSources: {} });
    const tool = createPosterAgent().tools.find(item => item.name === 'apply_template_pages'); if (!tool || tool.kind !== 'op') throw new Error('missing tool');
    expect(() => tool.toOps({ templateId: 'october-editorial', templateVersion: '1', targetPageId: 'page-1', idPrefix: 'intent', application: { mode: 'insert-pages', sizePolicy: 'fit-current' } })).toThrow(/参数/);
  });

  it('deterministically remaps colliding resource IDs including retained historical declarations', async () => {
    const photo = await loadPhoto('october-still-life'), prepared = bindTemplatePhoto(instantiateTemplate('october-editorial', { targetVersion: 4, idFactory: createTemplateIdFactory('source') }), TEMPLATE_PHOTOS['october-editorial'], photo);
    const source = prepared.scene; source.assets = { asset: { ...photo.asset } };
    for (const element of Object.values(source.elements)) if (element.type === 'image' && element.assetId) element.assetId = 'asset';
    const target = richScene('保留'), different = photo.bytes.slice(); different[different.length - 4] ^= 1;
    target.assets.asset = { ...photo.asset };
    const retained = new Map([['intent-asset-1', { kind: 'image' as const, id: 'intent-asset-1', metadata: { ...photo.asset } }]]);
    const result = applyLibraryTemplatePages(target, 'page-1', source, { asset: photo.bytes }, { asset: different }, { mode: 'insert-pages' }, retained, 'intent');
    expect(Object.keys(result.bytes)).toEqual(['intent-asset-2']); expect(sha(result.bytes['intent-asset-2'])).toBe(sha(photo.bytes));
    const reordered = clonePoster(source); reordered.elements = Object.fromEntries(Object.entries(source.elements).reverse()); reordered.fonts = Object.fromEntries(Object.entries(source.fonts).reverse());
    const again = applyLibraryTemplatePages(target, 'page-1', reordered, { asset: photo.bytes }, { asset: different }, { mode: 'insert-pages' }, retained, 'intent');
    expect(again.scene).toEqual(result.scene); expect(Object.keys(again.bytes)).toEqual(Object.keys(result.bytes));
  });

  it('embeds only the pinned catalog with shared source font digests', async () => {
    const source = await operatorAssetModuleSource(fileURLToPath(root));
    const records = JSON.parse(source.slice('export const photos='.length, source.indexOf(';\nexport const fonts='))) as Record<string, { metadata: PhotoResource; base64: string }>;
    expect(Object.keys(records).sort()).toEqual(manifest.map(item => item.id).sort());
    for (const record of Object.values(records)) expect(sha(Buffer.from(record.base64, 'base64'))).toBe(record.metadata.sha256);
  }, 30000);
});

describe('M6 captured working-copy checks', () => {
  it('hashes hidden content, all actual resource bytes, sizes and order; object key order is irrelevant', () => {
    const scene = richScene('一字'), bytes = { asset: new Uint8Array([1, 2, 3]) };
    scene.assets.asset = { mediaType: 'image/png', width: 1, height: 1, byteLength: 3 };
    const first = workingCopyIdentity(scene, bytes), reordered = { ...scene, elements: Object.fromEntries(Object.entries(scene.elements).reverse()), assets: { ...scene.assets } };
    expect(workingCopyIdentity(reordered, bytes)).toEqual(first);
    expect(workingCopyIdentity(scene, { asset: new Uint8Array([1, 2, 4]) }).digest).not.toBe(first.digest);
    const hidden = clonePoster(scene); hidden.elements.text.hidden = true;
    expect(workingCopyIdentity(hidden, bytes).digest).not.toBe(first.digest);
    const sized = clonePoster(scene); sized.pages['page-1'].size.width++;
    expect(workingCopyIdentity(sized, bytes).digest).not.toBe(first.digest);
    expect(() => workingCopyIdentity(scene, {})).toThrow(/字节/);
  });

  it('runs real mixed-font layout and reports stable per-element inputs, UTF-16 ranges, and captured identities', async () => {
    const store = storage(), type = createPosterDocumentType(store.context, 4, {}, services);
    const scene = applyOperations(richScene('中A🙂'), [{ type: 'setTextRangeStyle', elementId: 'text', start: 1, end: 2, patch: { fontId: 'dm-regular' } }]), text = scene.elements.text as TextElementV4; text.width = 12; text.height = 10;
    const snapshot = { ...scene, assets: {}, fontSources: {} };
    const result = await type.query({ kind: 'check_document' }, snapshot) as any;
    expect(result).toMatchObject({ complete: true, source: 'agent_working_copy', capability: 'structure+deterministic-text-layout' });
    expect(result.engineVersion).toBe(engine.engineVersion); expect(result.layoutInputs).toHaveLength(1);
    expect(result.findings.some((item: any) => item.code === 'missing-glyph' && item.elementId === 'text' && item.pageId === 'page-1' && item.start === 2 && item.end === 4)).toBe(true);
    const read = await type.query({ kind: 'read_document' }, snapshot) as any; expect(read.workingCopyDigest).toBe(result.workingCopyDigest);
    const again = await type.query({ kind: 'check_document' }, snapshot); expect(again).toEqual(result);
    const changed = await type.apply([{ kind: 'apply_operations', operations: [{ type: 'updateText', elementId: 'text', text: '另一字' }] }], snapshot);
    expect((await type.query({ kind: 'check_document' }, changed) as any).checkBasisDigest).not.toBe(result.checkBasisDigest);
    expect(agentCheckBasisDigest({ ...result, engineVersion: result.engineVersion + '/other' })).not.toBe(result.checkBasisDigest);
    expect(store.context.makeSBlob).not.toHaveBeenCalled(); expect(store.context.openSBlob).not.toHaveBeenCalled();
  });

  it('checks empty-text default fonts, ignores hidden ancestor text, and never treats missing services or budgets as passed', async () => {
    const empty = await checkAgentDocumentText(richScene(''), {}, engine, readFont);
    expect(empty.fontDigests.map(item => item.fontId)).toEqual(['noto-regular']); expect(empty.layoutInputs).toHaveLength(1);
    const scene = applyOperations(richScene('🙂'), [{ type: 'addElement', pageId: 'page-1', elementId: 'second', element: richText('B') }, { type: 'groupElements', groupId: 'hidden', elementIds: ['text', 'second'] }, { type: 'updateStyle', elementId: 'hidden', patch: { hidden: true } }]);
    expect((await checkAgentDocumentText(scene, {}, engine, readFont)).layoutInputs).toEqual([]);
    const bare = await createPosterDocumentType(storage().context, 4).query({ kind: 'check_document' }, initialPosterSnapshot(4));
    expect(bare).toMatchObject({ complete: false, unsupported: 'deterministic-text-layout' });
    const crowded: PosterDraftSceneV4 = initialPosterScene(4); crowded.fonts = richScene().fonts;
    for (let index = 0; index <= POSTER_AGENT_CHECK_LIMITS.textElements; index++) { const id = 'text-' + index; crowded.elements[id] = richText(''); crowded.pages['page-1'].childIds.push(id); }
    await expect(checkAgentDocumentText(crowded, {}, engine, readFont)).rejects.toThrow(/工作预算/);
    await expect(checkAgentDocumentText(richScene(), {}, engine, async () => new Uint8Array([1]))).rejects.toThrow();
  });

  it('uses admitted user-font bytes and reports arc diagnostics with releasable font leases', async () => {
    const bytes = await readFont('dm-regular'), prepared = await engine.prepareFontSource(bytes), scene = richScene('A\nB');
    scene.fontSources.source = prepared.metadata; scene.fonts.user = { ...prepared.instance, sourceId: 'source' };
    const text = scene.elements.text as TextElementV4; text.defaultStyle.fontId = 'user'; text.runs[0].style.fontId = 'user';
    text.flow = { kind: 'arc', center: [150, 50], radius: 40, startAngle: 0, sweepAngle: Math.PI };
    const result = await checkAgentDocumentText(scene, { source: bytes }, engine, readFont);
    expect(result.fontDigests).toEqual([{ fontId: 'user', sha256: sha(bytes), axes: {} }]);
    expect(result.findings.some(item => item.code === 'arc-newline' && item.elementId === 'text')).toBe(true);
    const corrupted = bytes.slice(); corrupted[corrupted.length - 1] ^= 1;
    await expect(checkAgentDocumentText(scene, { source: corrupted }, engine, readFont)).rejects.toThrow(/摘要|字节/);
    expect((await checkAgentDocumentText(scene, { source: bytes }, engine, readFont)).layoutInputs).toEqual(result.layoutInputs);
  });

  it('reads actual owned SBlob bytes for document identity instead of trusting a matching blob label', async () => {
    const store = storage(), type = createPosterDocumentType(store.context, 4, {}, services);
    const doc = await type.apply([{ kind: 'instantiate_template', templateId: 'october-editorial', idPrefix: 'owned', replace: false }], initialPosterSnapshot(4));
    const readsBefore = vi.mocked(store.context.openSBlob).mock.calls.length;
    const first = await type.query({ kind: 'read_document' }, doc) as any;
    expect(vi.mocked(store.context.openSBlob).mock.calls.length).toBeGreaterThan(readsBefore);
    const [id, resource] = Object.entries(doc.assets)[0], original = store.blobs.get(resource.blob.hash)!;
    expect(first.identity.resources).toContainEqual({ kind: 'image', id, byteLength: original.bytes.length, sha256: sha(original.bytes) });
    // Deliberately dishonest storage fixture: identical SBlob label/length, changed bytes.
    // The real Host owns immutable blobs; this asserts the query actually reads them.
    original.bytes[original.bytes.length - 4] ^= 1;
    const changed = await type.query({ kind: 'read_document' }, doc) as any;
    expect(changed.workingCopyDigest).not.toBe(first.workingCopyDigest);
    expect(changed.identity.resources[0].sha256).not.toBe(first.identity.resources[0].sha256);
  });
});
