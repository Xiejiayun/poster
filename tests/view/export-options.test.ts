import { describe, expect, it } from 'vitest';
import { applyOperations, initialPosterScene } from '../../packages/doctype-poster/src/index.js';
import { resolvePageSelection, safeDownloadName } from '../../packages/view-poster/src/export-options.js';

const scene = applyOperations(initialPosterScene(3), Array.from({ length: 4 }, (_, index) => ({ type: 'addPage' as const, pageId: `page-${index + 2}` })));

describe('download page selection', () => {
  it('resolves current and all pages independently of custom range input and returns a new array', () => {
    expect(resolvePageSelection(scene, 'page-3', 'current', 'garbage')).toEqual(['page-3']);
    const all = resolvePageSelection(scene, 'page-3', 'all', 'garbage');
    expect(all).toEqual(scene.pageOrder); expect(all).not.toBe(scene.pageOrder);
    expect(() => resolvePageSelection(scene, 'missing', 'current', '')).toThrow(/当前页面/);
  });
  it('deduplicates overlapping ranges and reversed input order into document order', () => {
    expect(resolvePageSelection(scene, 'page-2', 'range', ' 5， 3-4, 1,3,2-3 ')).toEqual(['page-1', 'page-2', 'page-3', 'page-4', 'page-5']);
    expect(resolvePageSelection(scene, 'page-2', 'range', '4,1,4')).toEqual(['page-1', 'page-4']);
    expect(resolvePageSelection(scene, 'page-1', 'range', '2 - 2')).toEqual(['page-2']);
  });
  it.each(['', ' ', ',', '1,', ',2', '0', '-1', '6', '1-6', '4-2', '1.5', 'a', '1;2', '1--2', '1e2', 'Infinity', '1'.repeat(201)])('rejects empty, invalid or out-of-bounds input %j', value => {
    expect(() => resolvePageSelection(scene, 'page-1', 'range', value)).toThrow();
  });
  it('rejects unknown selection modes', () => {
    expect(() => resolvePageSelection(scene, 'page-1', 'typo', '1')).toThrow();
  });
});

describe('download names', () => {
  it('retains readable Unicode and replaces control and reserved filesystem characters', () => {
    expect(safeDownloadName('海报 — 春日活动')).toBe('海报 — 春日活动');
    expect(safeDownloadName('活动/<一>:"二"\\三|四?五*\x00\n')).toBe('活动__一___二__三_四_五___');
    expect(safeDownloadName('测试...   ')).toBe('测试');
  });
  it('falls back for empty names and removes dots or spaces exposed by length truncation', () => {
    expect(safeDownloadName('')).toBe('Poster'); expect(safeDownloadName('...   ')).toBe('Poster');
    expect(safeDownloadName('a'.repeat(79) + '.tail')).toBe('a'.repeat(79));
    expect(safeDownloadName('a'.repeat(79) + ' tail')).toBe('a'.repeat(79));
    expect(safeDownloadName('海'.repeat(100))).toHaveLength(80);
  });
  it.each(['CON', 'con.txt', 'PRN', 'aux', 'NUL', 'COM1', 'com9.svg', 'LPT1', 'lpt9.txt', 'COM¹', 'LPT²'])('makes Windows device stem %s usable as a downloaded filename', name => {
    const result = safeDownloadName(name);
    expect(result).not.toMatch(/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i);
    expect(result.length).toBeLessThanOrEqual(80); expect(result).toContain(name);
  });
  it('keeps ordinary words that only start with reserved names unchanged', () => {
    expect(safeDownloadName('CONCERT')).toBe('CONCERT'); expect(safeDownloadName('LPT10')).toBe('LPT10'); expect(safeDownloadName('COM10')).toBe('COM10');
  });
});
