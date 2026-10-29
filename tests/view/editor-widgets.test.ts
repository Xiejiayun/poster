import { describe, expect, it } from 'vitest';
import { applyOperations, assertPosterScene, clonePoster, elementBase, initialPosterScene, pageElementIds, posterLimitsForVersion, worldTransform, type LegacyPosterDraftScene as PosterDraftScene, type LegacyTextElement as TextElement } from '../../packages/doctype-poster/src/index.js';
import { CHART_EXAMPLE_ROWS, TABLE_EXAMPLE_CELLS, insertEditableChart, insertEditableTable, insertImageGrid } from '../../packages/view-poster/src/editor-widgets.js';

function twoPages(): PosterDraftScene { return applyOperations(initialPosterScene(3), [{ type: 'addPage', pageId: 'page-2', name: '第二页' }]); }

describe('editable chart widgets', () => {
  it.each(['horizontal', 'vertical'] as const)('inserts a %s chart on the selected page using editable elements and explicit user data', orientation => {
    const original = twoPages(), data = [{ label: '甲', value: 25 }, { label: '乙', value: 50 }, { label: '丙', value: 0 }];
    const { scene, ids } = insertEditableChart(original, 'page-2', data, { orientation, title: '用户输入数据' });
    assertPosterScene(scene); expect(scene.pages['page-1']).toEqual(original.pages['page-1']);
    expect(scene.pages['page-2']!.childIds).toEqual(ids); expect(scene.assets).toEqual({});
    const texts = Object.entries(scene.elements).filter((entry): entry is [string, TextElement] => entry[1].type === 'text');
    expect(texts.map(([, e]) => e.text)).toEqual(expect.arrayContaining(['用户输入数据', '甲', '乙', '丙', '25', '50', '0']));
    const [id] = texts.find(([, e]) => e.text === '甲')!;
    const edited = applyOperations(scene, [{ type: 'updateText', elementId: id, text: '更新标签' }]);
    expect((edited.elements[id] as TextElement).text).toBe('更新标签');
    const bars = Object.values(scene.elements).filter(e => /^数据[柱条] /.test(e.name));
    expect(bars).toHaveLength(3);
    const dimension = orientation === 'vertical' ? 'height' : 'width';
    expect(bars[1]![dimension]).toBeCloseTo(bars[0]![dimension] * 2);
    expect(bars[2]![dimension]).toBe(.1);
    expect(original.elements).toEqual({});
  });
  it('labels supplied sample data visibly instead of presenting it as real data', () => {
    const { scene, ids } = insertEditableChart(initialPosterScene(3), 'page-1', CHART_EXAMPLE_ROWS, { sample: true });
    expect(scene.elements[ids[0]!]!.name).toBe('示例柱状图');
    expect(Object.values(scene.elements).some(e => e.type === 'text' && e.text === '示例：数据对比')).toBe(true);
  });
  it('rejects unusable values without changing the source scene', () => {
    const source = initialPosterScene(3);
    for (const value of [-1, Infinity, NaN, 1e13]) expect(() => insertEditableChart(source, 'page-1', [{ label: '输入', value }])).toThrow(/数值/);
    expect(() => insertEditableChart(source, 'page-1', [])).toThrow(/数据项/);
    expect(() => insertEditableChart(source, 'deleted', CHART_EXAMPLE_ROWS)).toThrow(/目标页面/);
    expect(source.elements).toEqual({});
  });
});

describe('independent image grid placeholders', () => {
  it('places widgets within the selected actual v3 page rather than the new-page default', () => {
    const source = applyOperations(twoPages(), [{ type: 'setDefaultPageSize', width: 2000, height: 2000 }, { type: 'resizePages', pageIds: ['page-2'], width: 700, height: 400, fit: 'none' }]);
    const { scene } = insertImageGrid(source, 'page-2');
    for (const id of pageElementIds(scene, 'page-2')) {
      const e = scene.elements[id]; if (e.type === 'group') continue; const t = worldTransform(scene, id);
      expect(t[4]).toBeGreaterThanOrEqual(0); expect(t[5]).toBeGreaterThanOrEqual(0); expect(t[4] + e.width).toBeLessThanOrEqual(700); expect(t[5] + e.height).toBeLessThanOrEqual(400);
    }
    expect(scene.pageSize).toEqual({ width: 2000, height: 2000 }); expect(scene.pages['page-1']).toEqual(source.pages['page-1']);
  });
  it.each([{ columns: 2, rows: 2 }, { columns: 3, rows: 1 }])('creates $rows × $columns replaceable image slots with spacing inside the page', options => {
    const { scene, ids } = insertImageGrid(twoPages(), 'page-2', options); assertPosterScene(scene);
    const imageIds = pageElementIds(scene, 'page-2').filter(id => scene.elements[id]!.type === 'image');
    expect(imageIds).toHaveLength(options.columns * options.rows); expect(scene.pages['page-2']!.childIds).toEqual(ids);
    for (const id of imageIds) {
      const e = scene.elements[id]!, t = worldTransform(scene, id);
      expect(e.slot?.state).toBe('placeholder'); expect(t[4]).toBeGreaterThanOrEqual(0); expect(t[5]).toBeGreaterThanOrEqual(0);
      expect(t[4] + e.width).toBeLessThanOrEqual(scene.pageSize.width); expect(t[5] + e.height).toBeLessThanOrEqual(scene.pageSize.height);
    }
    const filled = applyOperations(scene, [{ type: 'replaceImage', elementId: imageIds[0]!, assetId: 'photo', asset: { byteLength: 4, width: 200, height: 200, mediaType: 'image/png' } }]);
    expect(filled.elements[imageIds[0]!]!.slot?.state).toBe('filled');
    expect(imageIds.slice(1).every(id => filled.elements[id]!.slot?.state === 'placeholder')).toBe(true);
    expect(scene.pages['page-1']!.childIds).toEqual([]);
  });
  it('rejects excessive and fractional grid dimensions', () => {
    expect(() => insertImageGrid(initialPosterScene(3), 'page-1', { columns: 4, rows: 4 })).toThrow(/最多12/);
    expect(() => insertImageGrid(initialPosterScene(3), 'page-1', { columns: 2.5 })).toThrow();
  });
});

describe('editable table widgets', () => {
  it('preserves the supplied table values as separate editable text layers with header styling', () => {
    const { scene, ids } = insertEditableTable(twoPages(), 'page-2', [['名称', '数值'], ['用户输入', '23']]);
    assertPosterScene(scene); expect(scene.pages['page-2']!.childIds).toEqual(ids);
    const texts = Object.values(scene.elements).filter((e): e is TextElement => e.type === 'text');
    expect(texts.map(e => e.text)).toEqual(['名称', '数值', '用户输入', '23']);
    expect(texts[0]!.fill).toBe('#FFFFFF'); expect(texts[2]!.fill).toBe('#3A3347');
    expect(Object.values(scene.elements).filter(e => e.type === 'shape')).toHaveLength(4);
    expect(scene.pages['page-1']!.childIds).toEqual([]);
  });
  it('marks the default example in both its group name and visible caption', () => {
    const { scene, ids } = insertEditableTable(initialPosterScene(3), 'page-1', TABLE_EXAMPLE_CELLS, { sample: true });
    expect(scene.elements[ids[0]!]!.name).toBe('示例表格');
    expect(Object.values(scene.elements).some(e => e.type === 'text' && e.text.startsWith('示例表格'))).toBe(true);
  });
  it('rejects non-rectangular tables without changing the source scene', () => {
    const source = initialPosterScene(3);
    expect(() => insertEditableTable(source, 'page-1', [['一', '二'], ['三']])).toThrow(/列数相同/);
    expect(source.elements).toEqual({});
  });
  it.each([1, 2] as const)('honors the v%d element limit including the table wrapper and rejects one extra element atomically', version => {
    const limit = posterLimitsForVersion(version).elements, source = initialPosterScene(version);
    for (let index = 0; index < limit - 145; index++) {
      const id = `kept-${index}`;
      source.elements[id] = { ...elementBase(id, 20, 20), type: 'shape', kind: 'rect', fill: '#334455', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
      source.pages['page-1'].childIds.push(id);
    }
    assertPosterScene(source);
    const cells = Array.from({ length: 12 }, () => Array.from({ length: 6 }, () => '数据'));
    const before = clonePoster(source), cellsBefore = cells.map(row => [...row]);
    const allowed = insertEditableTable(source, 'page-1', cells), wrapper = allowed.scene.elements[allowed.ids[0]!]!;
    expect(allowed.scene.schemaVersion).toBe(version); expect(Object.keys(allowed.scene.elements)).toHaveLength(limit);
    expect(wrapper.type).toBe('group');
    if (wrapper.type !== 'group') throw new Error('Expected table wrapper');
    expect(wrapper.childIds).toHaveLength(144);
    expect(wrapper.childIds.filter(id => allowed.scene.elements[id].type === 'text')).toHaveLength(72);
    expect(wrapper.childIds.filter(id => allowed.scene.elements[id].type === 'shape')).toHaveLength(72);
    expect(source).toEqual(before); expect(cells).toEqual(cellsBefore);
    source.elements.extra = clonePoster(source.elements['kept-0']); source.pages['page-1'].childIds.push('extra');
    assertPosterScene(source); const crowdedBefore = clonePoster(source);
    expect(() => insertEditableTable(source, 'page-1', cells)).toThrow(/预算|超限/);
    expect(source).toEqual(crowdedBefore); expect(cells).toEqual(cellsBefore);
  });
});
