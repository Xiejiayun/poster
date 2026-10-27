import { describe, expect, it, vi } from 'vitest';
import type { DocumentTypeContext } from '@unidocs/protocol';
import {
  applyOperations, clonePoster, createPosterDocumentType, elementBase, initialPosterSnapshot,
  toDraftScene, type PosterDraftScene, type PosterSnapshot, type TextElement,
} from '../../packages/doctype-poster/src/index.js';

const context: DocumentTypeContext = {
  makeSBlob: vi.fn(async () => { throw new Error('Unexpected CAS write'); }),
  openSBlob: vi.fn(async () => { throw new Error('Unexpected CAS read'); }),
};
const type = createPosterDocumentType(context);
interface ReadResult {
  source: { kind: string; base: string; includesCurrentRoundEdits: boolean; includesBrowserDrafts: boolean };
  pageCount: number;
  pageDirectory: { pageNumber: number; pageId: string; name: string; elementCount: number; textSample: string }[];
  document: PosterDraftScene;
  guidance: string;
}
const read = async (doc: PosterSnapshot) => await type.query({ kind: 'read_document' }, doc) as unknown as ReadResult;
function text(value: string): TextElement {
  return { ...elementBase('标题', 600, 100), type: 'text', text: value, fontId: 'noto-bold', fontSize: 40,
    fill: '#24463a', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' };
}
function fourPages(): PosterSnapshot {
  const scene = applyOperations(initialPosterSnapshot(), [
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
  it('reports every page in display order, including blank pages and grouped text, without changing existing fields', async () => {
    const doc = fourPages(), original = clonePoster(doc), result = await read(doc);
    expect(Object.keys(doc.pages)).toEqual(['page-1', 'page-9', 'empty-page', 'page-2']);
    expect(result.pageCount).toBe(4);
    expect(result.pageDirectory).toEqual([
      { pageNumber: 1, pageId: 'page-9', name: '同名页面', elementCount: 3, textSample: '晚加入的页面 · 组合中的说明' },
      { pageNumber: 2, pageId: 'empty-page', name: '空白页', elementCount: 0, textSample: '' },
      { pageNumber: 3, pageId: 'page-1', name: '同名页面', elementCount: 1, textSample: '首张原始内容' },
      { pageNumber: 4, pageId: 'page-2', name: '结束页', elementCount: 0, textSample: '' },
    ]);
    expect(result.document).toEqual(toDraftScene(doc));
    expect(result.guidance).toContain('修改只影响明确指定的元素');
    expect(doc).toEqual(original);
  });

  it('distinguishes the round working copy from a separate four-page browser draft without inventing a formal version', async () => {
    const formal = initialPosterSnapshot(), browserDraft = fourPages();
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
    const doc: PosterSnapshot = { ...applyOperations(initialPosterSnapshot(), [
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
