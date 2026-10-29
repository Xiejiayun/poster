import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createSBlob, isSBlob } from '@unidocs/svalue-codec';
import type { DocumentTypeContext, SValue } from '@unidocs/protocol';
import type { TextElement } from '../../packages/doctype-poster/src/model-v3.js';
import { richScene } from './v4-test-support.js';
import {
  applyOperations, clonePoster, createPosterAgent, createPosterAgentKind, createPosterDocumentType, elementBase, initialPosterSnapshot,
  exportNativePoster, importNativePoster, posterOperationSchemaForVersion, posterOperationLimitForVersion,
  toDraftScene, type PosterDraftScene, type PosterSnapshot, type PosterSchemaVersion, type PosterSnapshotV4, type TextElementV4,
} from '../../packages/doctype-poster/src/index.js';

const context: DocumentTypeContext = {
  makeSBlob: vi.fn(async () => { throw new Error('Unexpected CAS write'); }),
  openSBlob: vi.fn(async () => { throw new Error('Unexpected CAS read'); }),
};
const type = createPosterDocumentType(context, 3);
interface ReadResult {
  source: { kind: string; base: string; includesCurrentRoundEdits: boolean; includesBrowserDrafts: boolean };
  pageCount: number;
  pageDirectory: { pageNumber: number; pageId: string; name: string; elementCount: number; textSample: string; size: { width: number; height: number } }[];
  defaultPageSize: { width: number; height: number };
  document: PosterDraftScene;
  guidance: string;
}
const read = async (doc: PosterSnapshot) => await type.query({ kind: 'read_document' }, doc) as unknown as ReadResult;
function text(value: string): TextElement {
  return { ...elementBase('标题', 600, 100), type: 'text', text: value, fontId: 'noto-bold', fontSize: 40,
    fill: '#24463a', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' };
}
function fourPages(): PosterSnapshot {
  const scene = applyOperations(initialPosterSnapshot(3), [
    { type: 'renamePage', pageId: 'page-1', name: '同名页面' },
    { type: 'addElement', pageId: 'page-1', elementId: 'first-title', element: text('首张原始内容') },
    { type: 'addPage', pageId: 'page-9', name: '同名页面' },
    { type: 'addElement', pageId: 'page-9', elementId: 'last-title', element: text('晚加入的页面') },
    { type: 'addElement', pageId: 'page-9', elementId: 'last-caption', element: text('组合中的说明') },
    { type: 'groupElements', elementIds: ['last-title', 'last-caption'], groupId: 'text-group' },
    { type: 'addPage', pageId: 'empty-page', name: '空白页' },
    { type: 'addPage', pageId: 'page-2', name: '结束页' },
    { type: 'reorderPages', pageIds: ['page-9', 'empty-page', 'page-1', 'page-2'] },
  ]);
  return { ...scene, assets: {} };
}

describe('Poster Agent page context', () => {
  it('distinguishes actual per-page dimensions from the new-page default', async () => {
    const doc: PosterSnapshot = { ...applyOperations(initialPosterSnapshot(3), [
      { type: 'addPage', pageId: 'wide', size: { width: 1600, height: 900 } },
      { type: 'setDefaultPageSize', width: 600, height: 600 },
    ]), assets: {} };
    const result = await read(doc);
    expect(result.defaultPageSize).toEqual({ width: 600, height: 600 });
    expect(result.pageDirectory.map(page => page.size)).toEqual([{ width: 1080, height: 1440 }, { width: 1600, height: 900 }]);
  });
  it('reports every page in display order, including blank pages and grouped text, without changing existing fields', async () => {
    const doc = fourPages(), original = clonePoster(doc), result = await read(doc);
    expect(Object.keys(doc.pages)).toEqual(['page-1', 'page-9', 'empty-page', 'page-2']);
    expect(result.pageCount).toBe(4);
    expect(result.pageDirectory).toEqual([
      { pageNumber: 1, pageId: 'page-9', name: '同名页面', elementCount: 3, textSample: '晚加入的页面 · 组合中的说明', size: { width: 1080, height: 1440 } },
      { pageNumber: 2, pageId: 'empty-page', name: '空白页', elementCount: 0, textSample: '', size: { width: 1080, height: 1440 } },
      { pageNumber: 3, pageId: 'page-1', name: '同名页面', elementCount: 1, textSample: '首张原始内容', size: { width: 1080, height: 1440 } },
      { pageNumber: 4, pageId: 'page-2', name: '结束页', elementCount: 0, textSample: '', size: { width: 1080, height: 1440 } },
    ]);
    expect(result.document).toEqual(toDraftScene(doc));
    expect(result.guidance).toContain('修改只影响明确指定的元素');
    expect(doc).toEqual(original);
  });

  it('distinguishes the round working copy from a separate four-page browser draft without inventing a formal version', async () => {
    const formal = initialPosterSnapshot(3), browserDraft = fourPages();
    const result = await read(formal);
    expect(browserDraft.pageOrder).toHaveLength(4);
    expect(result.pageCount).toBe(1);
    expect(result.source).toEqual({ kind: 'agent_working_copy', base: 'latest_formal_snapshot_at_round_start', includesCurrentRoundEdits: true, includesBrowserDrafts: false });
    expect(result).not.toHaveProperty('version');
    expect(result).not.toHaveProperty('savedVersion');
    const updated = await type.apply([{ kind: 'apply_operations', operations: [{ type: 'addPage', pageId: 'in-round-page', name: '本轮新增' }] }], formal);
    expect((await read(updated)).pageDirectory[1]).toMatchObject({ pageNumber: 2, pageId: 'in-round-page', name: '本轮新增' });
    expect((await read(formal)).pageCount).toBe(1);
  });

  it('keeps directory samples brief and Unicode-safe while preserving full editable text', async () => {
    const value = '   春日\n\t手作   ' + '🪴'.repeat(200);
    const doc: PosterSnapshot = { ...applyOperations(initialPosterSnapshot(3), [
      { type: 'addElement', pageId: 'page-1', elementId: 'long-title', element: text(value) },
    ]), assets: {} };
    const result = await read(doc), sample = result.pageDirectory[0]!.textSample;
    expect(sample).toMatch(/^春日 手作 🪴/);
    expect(sample).not.toMatch(/[\n\t]/);
    expect(Array.from(sample)).toHaveLength(160);
    expect(sample.endsWith('🪴…')).toBe(true);
    expect((result.document.elements['long-title'] as TextElement).text).toBe(value);
  });

  it('targets a reordered page by its stable ID without altering same-named pages or existing text styles', async () => {
    const doc = fourPages(), directory = (await read(doc)).pageDirectory;
    const thirdPage = directory.find(page => page.pageNumber === 3)!;
    expect(thirdPage.pageId).toBe('page-1');
    const elementId = doc.pages[thirdPage.pageId]!.childIds[0]!;
    const updated = await type.apply([{ kind: 'apply_operations', operations: [{ type: 'updateText', elementId, text: '仅第三页的新标题' }] }], doc);
    const expected = clonePoster(doc); (expected.elements[elementId] as TextElement).text = '仅第三页的新标题';
    expect(updated).toEqual(expected);
    expect((await read(updated)).pageDirectory[2]!.textSample).toBe('仅第三页的新标题');
  });

  it('rejects a missing target atomically instead of applying the edit to another page', async () => {
    const doc = fourPages(), original = clonePoster(doc);
    expect((await read(doc)).pageDirectory.find(page => page.pageNumber === 5)).toBeUndefined();
    await expect(type.apply([{ kind: 'apply_operations', operations: [
      { type: 'updateText', elementId: 'first-title', text: '不能留下的部分修改' },
      { type: 'setBackground', pageId: 'missing-fifth-page', background: '#ff0000' },
    ] }], doc)).rejects.toThrow(/页面不存在/);
    expect(doc).toEqual(original);
    expect((await read(doc)).pageDirectory[2]!.textSample).toBe('首张原始内容');
  });
});

describe('M4 Agent font resource persistence', () => {
  const fontBytes = Uint8Array.from(readFileSync(new URL('../../packages/view-poster/assets/fonts/DMSans-Regular.ttf', import.meta.url)));
  const digest = createHash('sha256').update(fontBytes).digest('hex'), blob = createSBlob('6'.repeat(64));
  // This is a persistence/admission-channel boundary, not the actual font parser.
  const validateFontSources = vi.fn(async () => {}), admission = { validateFontSources };
  function snapshot(): PosterSnapshotV4 {
    const scene = richScene('Hello'), text = scene.elements.text as TextElementV4;
    scene.fonts.face = { kind: 'user', sourceId: 'source', family: 'DM Sans', postscriptName: 'DMSans-Regular', weight: 400, style: 'normal' };
    text.defaultStyle.fontId = 'face'; text.runs[0]!.style.fontId = 'face';
    return { ...scene, assets: {}, fontSources: { source: { byteLength: fontBytes.length, digest, mediaType: 'font/ttf', embedding: { fsType: 0, policyVersion: 'poster-font-embedding/1' }, blob } } };
  }
  function storage(bytes = fontBytes, contentType = 'font/ttf') {
    const readBytes = vi.fn(async ({ offset, length }: { offset: number; length: number }) => bytes.slice(offset, offset + length));
    const openSBlob: DocumentTypeContext['openSBlob'] = vi.fn(async ref => {
      expect(ref).toEqual(blob); expect(isSBlob(ref)).toBe(true);
      return { size: bytes.length, contentType, readBytes, async *read() { yield bytes.slice(); } };
    });
    const makeSBlob = vi.fn(async () => blob);
    return { context: { openSBlob, makeSBlob } satisfies DocumentTypeContext, openSBlob, makeSBlob, readBytes };
  }
  it('defaults the factories to v4 without advertising legacy capacity estimates as v4 layout checks', async () => {
    expect((await createPosterDocumentType(context).init()).schemaVersion).toBe(4);
    expect((await createPosterAgentKind(context).documentType.init()).schemaVersion).toBe(4);
    expect(createPosterAgent().instructions).toContain('每页有独立尺寸');
    const check = await createPosterDocumentType(context).query({ kind: 'check_document' }, initialPosterSnapshot(4)) as { precision: string };
    expect(check.precision).toContain('尚未执行 v4');
  });
  it('preserves actual source SBlobs through an Agent text edit and bounded native save/reopen', async () => {
    const doc = snapshot(), before = clonePoster(doc), store = storage(), docType = createPosterDocumentType(store.context, 4, admission);
    const changed = await docType.apply([{ kind: 'apply_operations', operations: [{ type: 'updateText', elementId: 'text', text: 'Hello!' }] }], doc);
    expect(changed.schemaVersion).toBe(4); if (changed.schemaVersion !== 4) throw new Error('Expected v4');
    expect(changed.fontSources).toEqual(doc.fontSources); expect(isSBlob(changed.fontSources.source.blob)).toBe(true); expect(changed.fonts).toEqual(doc.fonts); expect(doc).toEqual(before);
    const native = await docType.formats.poster.save(changed), reopened = await importNativePoster(native, admission);
    expect(reopened.scene).toEqual(toDraftScene(changed)); expect(reopened.assets.source).toEqual(fontBytes);
    expect(store.openSBlob).toHaveBeenCalledOnce(); expect(store.readBytes).toHaveBeenCalledWith({ offset: 0, length: fontBytes.length }); expect(store.makeSBlob).not.toHaveBeenCalled();
  });
  it('propagates admission through AgentKind load/save and refuses user font transport without it', async () => {
    const doc = snapshot(), native = await exportNativePoster(toDraftScene(doc), { source: fontBytes }, admission), store = storage();
    const bare = createPosterAgentKind(store.context, 4).documentType;
    await expect(bare.formats.poster.load(native)).rejects.toThrow('字体准入服务'); expect(store.makeSBlob).not.toHaveBeenCalled();
    await expect(bare.formats.poster.save(doc)).rejects.toThrow('字体准入服务');
    const kind = createPosterAgentKind(store.context, 4, admission), loaded = await kind.documentType.formats.poster.load(native);
    expect(loaded).toEqual(doc); expect(store.makeSBlob).toHaveBeenCalledOnce();
    expect(store.makeSBlob).toHaveBeenCalledWith({ data: fontBytes, contentType: 'font/ttf' });
    expect((await kind.documentType.formats.poster.save(loaded)).length).toBeGreaterThan(fontBytes.length);
    const rejecting = createPosterDocumentType(store.context, 4, { validateFontSources: async () => { throw new Error('Embedding policy rejected'); } });
    store.makeSBlob.mockClear(); await expect(rejecting.formats.poster.load(native)).rejects.toThrow('Embedding policy rejected'); expect(store.makeSBlob).not.toHaveBeenCalled();
  });
  it('rejects source bytes, size and media-type mismatches before returning an exported file', async () => {
    const corrupted = fontBytes.slice(); corrupted[corrupted.length - 1]! ^= 1;
    await expect(createPosterDocumentType(storage(corrupted).context, 4, admission).formats.poster.save(snapshot())).rejects.toThrow(/摘要/);
    const wrongSize = storage(fontBytes.subarray(0, fontBytes.length - 1));
    await expect(createPosterDocumentType(wrongSize.context, 4, admission).formats.poster.save(snapshot())).rejects.toThrow(/长度/); expect(wrongSize.readBytes).not.toHaveBeenCalled();
    const wrongType = storage(fontBytes, 'image/png');
    await expect(createPosterDocumentType(wrongType.context, 4, admission).formats.poster.save(snapshot())).rejects.toThrow(/格式/); expect(wrongType.readBytes).not.toHaveBeenCalled();
  });
  it('requires editor migration review for old native files before a v4 Agent format may upload anything', async () => {
    const store = storage(), docType = createPosterDocumentType(store.context, 4, admission);
    for (const version of [1, 2, 3] as const) {
      const native = await exportNativePoster(toDraftScene(initialPosterSnapshot(version)), {});
      await expect(docType.formats.poster.load(native)).rejects.toThrow(/审查文字布局/);
    }
    expect(store.makeSBlob).not.toHaveBeenCalled(); expect(store.openSBlob).not.toHaveBeenCalled();
  });
});

describe('Agent kind is bound to the exact registered schema version', () => {
  it.each([1, 2, 3, 4] as const)('uses only v%i operations and rejects snapshots from another type at every entry point', async version => {
    const kind = createPosterAgentKind(context, version), type = createPosterDocumentType(context, version);
    const doc = initialPosterSnapshot(version), other = initialPosterSnapshot(version === 3 ? 2 : 3);
    expect((await type.init()).schemaVersion).toBe(version);
    expect(kind.decodeSnapshot(kind.encodeSnapshot(doc))).toEqual(doc);
    const tool = createPosterAgent(version).tools.find(tool => tool.name === 'apply_operations'); expect(tool);
    expect(tool!.inputSchema).toEqual({ type: 'object', additionalProperties: false, required: ['operations'], properties: {
      operations: { type: 'array', minItems: 1, maxItems: posterOperationLimitForVersion(version), items: posterOperationSchemaForVersion(version) },
    } });
    expect(() => kind.decodeSnapshot(other as unknown as SValue)).toThrow(/注册文档类型不一致/);
    expect(() => kind.encodeSnapshot(other)).toThrow(/注册文档类型不一致/);
    await expect(type.query({ kind: 'read_document' }, other)).rejects.toThrow(/注册文档类型不一致/);
    await expect(type.apply([], other)).rejects.toThrow(/注册文档类型不一致/);
    await expect(type.formats.poster.save(other)).rejects.toThrow(/注册文档类型不一致/);
    expect((await type.formats.poster.load(await exportNativePoster(toDraftScene(doc), {}))).schemaVersion).toBe(version);
  });
  it('allows explicit format loading to upgrade before CAS but never downgrades', async () => {
    const old = await exportNativePoster(toDraftScene(initialPosterSnapshot(1)), {});
    expect((await createPosterDocumentType(context, 3).formats.poster.load(old)).schemaVersion).toBe(3);
    const current = await exportNativePoster(toDraftScene(initialPosterSnapshot(3)), {});
    await expect(createPosterDocumentType(context, 2).formats.poster.load(current)).rejects.toThrow(/降级/);
    await expect(createPosterDocumentType(context, 1).formats.poster.load(current)).rejects.toThrow(/旧版/);
  });
  it('rejects unknown registration versions before a kind can be used', () => {
    expect(() => createPosterAgent(5 as PosterSchemaVersion)).toThrow(/版本/);
    expect(() => createPosterAgentKind(context, 5 as PosterSchemaVersion)).toThrow(/版本/);
    expect(() => createPosterDocumentType(context, 5 as PosterSchemaVersion)).toThrow(/版本/);
  });
});
