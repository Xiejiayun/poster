import { describe, expect, it } from 'vitest';
import {
  applyOperations, assertPosterScene, clonePoster, elementBase, fullCrop, initialPosterScene,
  effectivePageSize, pageElementIds, type LegacyPosterDraftScene as PosterDraftScene, type PosterSchemaVersion, type LegacyTextElement as TextElement,
} from '../../packages/doctype-poster/src/index.js';
import {
  bulkPageCapacity, bulkTextTargets, createBulkPages, parseBulkData, parseDelimitedData,
  previewBulkRow, suggestBulkBindings, type BulkData,
} from '../../packages/view-poster/src/bulk-create.js';
import { parseDesignData } from '../../packages/view-poster/src/widgets-panel.js';

function source(version: Exclude<PosterSchemaVersion, 4> = 2): PosterDraftScene {
  const title: TextElement = {
    ...elementBase('标题', 600, 120, 70, 120), type: 'text', text: '原始标题', fontId: 'noto-bold',
    fontSize: 70, fill: '#7C3AED', lineHeight: 1.2, letterSpacing: 2, align: 'center', verticalAlign: 'middle',
    slot: { key: 'title', label: '标题', state: 'placeholder' },
  };
  return applyOperations(initialPosterScene(version), [
    { type: 'addElement', pageId: 'page-1', elementId: 'title', element: title },
    { type: 'addElement', pageId: 'page-1', elementId: 'date', element: { ...title, name: '活动时间', text: '{{日期}}', slot: { key: 'date', label: '日期', state: 'placeholder' } } },
    { type: 'addElement', pageId: 'page-1', elementId: 'photo', element: { ...elementBase('照片', 500, 600), type: 'image', assetId: null, fit: 'cover', crop: fullCrop(), slot: { key: 'photo', label: '照片', state: 'placeholder' } } },
    { type: 'replaceImage', elementId: 'photo', assetId: 'shared-photo', asset: { byteLength: 2000, mediaType: 'image/png', width: 300, height: 400 } },
    { type: 'groupElements', elementIds: ['title', 'date'], groupId: 'text-group' },
    { type: 'setTransform', elementId: 'text-group', transform: [1.2, .2, -.1, 1.1, 40, 50] },
    { type: 'addPage', pageId: 'existing-page', name: '保留的其他页' },
  ]);
}
const data: BulkData = { headers: ['标题', '日期'], rows: [['春日音乐会', '2026.04.12'], ['夏夜读书会', '2026.06.20']] };
const bindings = [{ elementId: 'title', column: 0 }, { elementId: 'date', column: 1 }];

describe('CSV and TSV parsing for local design data', () => {
  it('reads BOM, escaped quotes, quoted commas and embedded newlines without treating a quoted tab as a separator', () => {
    expect(parseBulkData('\uFEFF标题,日期\r\n"春日,音乐会","一\t二"\r\n"他说""你好""","两行\n文字"\r\n')).toEqual({
      headers: ['标题', '日期'], rows: [['春日,音乐会', '一\t二'], ['他说"你好"', '两行\n文字']],
    });
    expect(parseBulkData(' 标题 \t 日期 \n活动\t2026\n')).toEqual({ headers: ['标题', '日期'], rows: [['活动', '2026']] });
    expect(parseDesignData('"带\t制表符",25\n标签,30')).toEqual([['带\t制表符', '25'], ['标签', '30']]);
  });
  it('preserves empty cells, spaces and formula-like strings as plain data', () => {
    expect(parseBulkData('标题,说明\n, 空白标题 \n=1+2,@text')).toEqual({ headers: ['标题', '说明'], rows: [['', ' 空白标题 '], ['=1+2', '@text']] });
    expect(parseDelimitedData('a,b,')).toEqual([['a', 'b', '']]);
    expect(parseDelimitedData('""')).toEqual([['']]);
  });
  it('keeps explicitly quoted empty single-column records but ignores unquoted blank lines', () => {
    expect(parseBulkData('标题\n\n""\n   \n夏日\n"   "\n')).toEqual({ headers: ['标题'], rows: [[''], ['夏日'], ['   ']] });
    expect(parseBulkData('标题\r\n""\r\n\r\n""')).toEqual({ headers: ['标题'], rows: [[''], ['']] });
    expect(parseDelimitedData('标题\n\n""\n夏日')).toEqual([['标题'], [''], [''], ['夏日']]);
  });
  it('retains the established multi-column CSV and TSV empty-cell semantics', () => {
    expect(parseBulkData('标题,说明\n,\n"",\n,""\n\n')).toEqual({ headers: ['标题', '说明'], rows: [['', ''], ['', ''], ['', '']] });
    expect(parseBulkData('标题\t说明\n\t\n""\t\n\t""\n\n')).toEqual({ headers: ['标题', '说明'], rows: [['', ''], ['', ''], ['', '']] });
  });
  it.each(['', '\n\n', '标题', '标题,标题\n甲,乙', '标题,\n甲,乙', '标题,日期\n甲', '标题\n"未闭合', '标题\n"甲"乙', '标题\n甲"乙'])('rejects invalid batch data %j', input => {
    expect(() => parseBulkData(input)).toThrow();
  });
  it('rejects excessive input, cell lengths and row counts before changing any design', () => {
    expect(() => parseBulkData('标题\n' + 'a'.repeat(100_000))).toThrow(/字符/);
    expect(() => parseBulkData('标题\n' + 'a'.repeat(10_001))).toThrow(/单元格/);
    expect(() => parseBulkData('标题\n' + Array.from({ length: 21 }, () => '一').join('\n'))).toThrow(/数据/);
    expect(() => parseDesignData('a'.repeat(20_001))).toThrow(/20,000/);
  });
});

describe('v3 bulk page dimensions', () => {
  it('duplicates the source actual size, preserves unrelated pages/default and owns each new size object', () => {
    const original = applyOperations(source(3), [
      { type: 'setDefaultPageSize', width: 640, height: 640 },
      { type: 'resizePages', pageIds: ['page-1'], width: 1600, height: 900, fit: 'none' },
    ]), before = clonePoster(original);
    const result = createBulkPages(original, 'page-1', data, bindings);
    expect(result.scene.pageSize).toEqual({ width: 640, height: 640 });
    expect(result.scene.pages['existing-page']).toEqual(original.pages['existing-page']);
    expect(result.pageIds.map(id => effectivePageSize(result.scene, id))).toEqual([{ width: 1600, height: 900 }, { width: 1600, height: 900 }]);
    expect(result.scene.assets).toEqual(original.assets); expect(original).toEqual(before);
    if (result.scene.schemaVersion === 3) result.scene.pages[result.pageIds[0]].size.width = 1200;
    expect(effectivePageSize(result.scene, result.pageIds[1])).toEqual({ width: 1600, height: 900 });
    expect(effectivePageSize(result.scene, 'page-1')).toEqual({ width: 1600, height: 900 });
    expect(original).toEqual(before);
  });
});

describe('batch poster creation', () => {
  it('copies the entire source page once per row, appends in data order and retains shared assets and nested editable styles', () => {
    const original = source(), before = clonePoster(original), result = createBulkPages(original, 'page-1', data, bindings, { pageNameColumn: 0 });
    assertPosterScene(result.scene);
    expect(result.scene.pageOrder).toEqual(['page-1', 'existing-page', ...result.pageIds]);
    expect(result.pageIds.map(id => result.scene.pages[id]!.name)).toEqual(['春日音乐会', '夏夜读书会']);
    expect(result.scene.assets).toEqual(original.assets);
    expect(result.scene.pages['page-1']).toEqual(original.pages['page-1']);
    expect(result.scene.pages['existing-page']).toEqual(original.pages['existing-page']);
    for (const [index, pageId] of result.pageIds.entries()) {
      const ids = pageElementIds(result.scene, pageId);
      expect(ids).toHaveLength(4); expect(ids.every(id => !Object.hasOwn(original.elements, id))).toBe(true);
      const titleId = ids.find(id => result.scene.elements[id]!.name === '标题')!, title = result.scene.elements[titleId] as TextElement;
      expect(title.text).toBe(data.rows[index]![0]); expect(title.slot?.state).toBe('filled');
      expect(title.fontSize).toBe(70); expect(title.fill).toBe('#7C3AED');
      const group = ids.map(id => result.scene.elements[id]!).find(e => e.type === 'group')!;
      expect(group.transform).toEqual(original.elements['text-group']!.transform);
      const image = ids.map(id => result.scene.elements[id]!).find(e => e.type === 'image')!;
      expect(image).toEqual(original.elements.photo);
      const edited = applyOperations(result.scene, [{ type: 'updateText', elementId: titleId, text: '独立编辑' }]);
      expect((edited.elements.title as TextElement).text).toBe('原始标题');
    }
    expect(original).toEqual(before);
  });
  it('builds a reversible preview without appending or modifying the source scene', () => {
    const original = source(), preview = previewBulkRow(original, 'page-1', data, bindings, 1);
    expect(preview.pageOrder).toEqual(original.pageOrder); expect(preview.assets).toEqual(original.assets);
    expect((preview.elements.title as TextElement).text).toBe('夏夜读书会');
    expect((original.elements.title as TextElement).text).toBe('原始标题');
    expect(() => previewBulkRow(original, 'page-1', data, bindings, 2)).toThrow(/预览/);
  });
  it('suggests exact column matches by element name, slot and template tokens', () => {
    expect(suggestBulkBindings(source(), 'page-1', data)).toEqual(bindings);
    const otherData = { headers: ['title', '无关列'], rows: [['一', '二']] };
    expect(suggestBulkBindings(source(), 'page-1', otherData)).toEqual([{ elementId: 'title', column: 0 }]);
  });
  it('never fills hidden or locked text, including inherited group restrictions', () => {
    const original = source();
    for (const id of ['title', 'text-group']) {
      const locked = applyOperations(original, [{ type: 'setLocked', elementId: id, locked: true }]);
      expect(() => createBulkPages(locked, 'page-1', data, bindings)).toThrow(/解锁/);
      expect(suggestBulkBindings(locked, 'page-1', data).some(binding => binding.elementId === 'title')).toBe(false);
      const hidden = applyOperations(original, [{ type: 'updateStyle', elementId: id, patch: { hidden: true } }]);
      expect(() => createBulkPages(hidden, 'page-1', data, bindings)).toThrow(/显示/);
      expect(bulkTextTargets(hidden, 'page-1').find(target => target.id === 'title')!.hidden).toBe(true);
    }
    const lockedPhoto = applyOperations(original, [{ type: 'setLocked', elementId: 'photo', locked: true }]);
    const result = createBulkPages(lockedPhoto, 'page-1', data, bindings);
    expect(pageElementIds(result.scene, result.pageIds[0]!).some(id => result.scene.elements[id]!.type === 'image' && result.scene.elements[id]!.locked)).toBe(true);
  });
  it('rejects stale, duplicate, non-text and out-of-range mappings atomically', () => {
    const original = source(), before = clonePoster(original);
    for (const invalid of [[], [{ elementId: 'missing', column: 0 }], [{ elementId: 'photo', column: 0 }], [bindings[0]!, bindings[0]!], [{ elementId: 'title', column: -1 }], [{ elementId: 'title', column: 2 }]]) {
      expect(() => createBulkPages(original, 'page-1', data, invalid)).toThrow();
    }
    expect(() => createBulkPages(original, 'existing-page', data, bindings)).toThrow(/当前页/);
    expect(() => createBulkPages(original, 'page-1', data, bindings, { pageNameColumn: 2 })).toThrow(/名称列/);
    expect(original).toEqual(before);
  });
  it('enforces remaining page and element budgets without partial page creation', () => {
    let full = source();
    full = applyOperations(full, Array.from({ length: 17 }, (_, index) => ({ type: 'addPage' as const, pageId: `extra-${index}` })));
    expect(bulkPageCapacity(full, 'page-1')).toBe(1);
    expect(() => createBulkPages(full, 'page-1', data, bindings)).toThrow(/最多还能批量创建 1 页/);
    expect(full.pageOrder).toHaveLength(19);
    const sourcePage = source(1), title = sourcePage.elements.title as TextElement;
    const dense = applyOperations(sourcePage, Array.from({ length: 63 }, (_, index) => ({ type: 'addElement' as const, pageId: 'page-1', elementId: `dense-${index}`, element: title })));
    expect(bulkPageCapacity(dense, 'page-1')).toBe(1);
    expect(() => createBulkPages(dense, 'page-1', data, bindings)).toThrow(/200 个元素/);
    expect(Object.keys(dense.elements)).toHaveLength(67);
    expect(bulkPageCapacity(initialPosterScene(3), 'page-1')).toBe(0);
  });
  it('uses the v2 2000-element budget and rejects a batch atomically at that boundary', () => {
    const dense = source(2), title = dense.elements.title as TextElement;
    for (let index = 0; index < 663; index++) { const id = `dense-${index}`; dense.elements[id] = clonePoster(title); dense.pages['page-1'].childIds.push(id); }
    assertPosterScene(dense); const before = clonePoster(dense);
    expect(bulkPageCapacity(dense, 'page-1')).toBe(1);
    expect(() => createBulkPages(dense, 'page-1', data, bindings)).toThrow(/2000 个元素/);
    expect(dense).toEqual(before);
  });
  it('supports clearing text and safe fallback page names, with no CSV expression evaluation', () => {
    const result = createBulkPages(source(), 'page-1', { headers: ['标题'], rows: [[''], ['=2+3']] }, [{ elementId: 'title', column: 0 }], { pageNameColumn: 0 });
    expect(result.scene.pages[result.pageIds[0]!]!.name).toBe('海报 · 1');
    expect(result.scene.pages[result.pageIds[1]!]!.name).toBe('=2+3');
    const texts = pageElementIds(result.scene, result.pageIds[0]!).map(id => result.scene.elements[id]!).filter(e => e.type === 'text');
    expect(texts.some(e => e.text === '')).toBe(true);
  });
  it('creates a page that clears the bound text for an imported quoted-empty record', () => {
    const result = createBulkPages(source(), 'page-1', parseBulkData('标题\n""\n夏日'), [{ elementId: 'title', column: 0 }]);
    expect(result.pageIds).toHaveLength(2);
    const values = result.pageIds.map(pageId => pageElementIds(result.scene, pageId)
      .map(id => result.scene.elements[id]!).find(e => e.type === 'text' && e.name === '标题') as TextElement);
    expect(values.map(e => e.text)).toEqual(['', '夏日']);
    expect(values.every(e => e.slot?.state === 'filled')).toBe(true);
  });
  it.each([{ version: 1 as const, perPage: 10 }, { version: 2 as const, perPage: 100 }])('fills the complete per-version document budget ($version)', ({ version, perPage }) => {
    const title = source(version).elements.title as TextElement;
    const original = applyOperations(initialPosterScene(version), Array.from({ length: perPage }, (_, index) => ({ type: 'addElement' as const, pageId: 'page-1', elementId: `text-${index}`, element: title })));
    const fullData = { headers: ['标题'], rows: Array.from({ length: 19 }, (_, index) => [`第 ${index + 1} 项`]) };
    const allBindings = Object.keys(original.elements).map(elementId => ({ elementId, column: 0 }));
    const result = createBulkPages(original, 'page-1', fullData, allBindings);
    expect(result.scene.pageOrder).toHaveLength(20); expect(Object.keys(result.scene.elements)).toHaveLength(perPage * 20);
    expect(result.scene.schemaVersion).toBe(version);
    const finalPage = pageElementIds(result.scene, result.pageIds[18]!);
    expect(finalPage.every(id => (result.scene.elements[id] as TextElement).text === '第 19 项')).toBe(true);
    expect(Object.keys(original.elements)).toHaveLength(perPage);
  }, 30_000);
});
