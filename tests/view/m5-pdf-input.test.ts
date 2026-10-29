import { describe, expect, it, vi } from 'vitest';
import { applyOperations, elementBase, initialPosterScene, migratePosterSceneToV4, type LocalAssetBytes, type PosterDraftScene } from '../../packages/doctype-poster/src/index.js';
import { createPdfWorkBudget, PDF_WORK_BYTES, PdfCapacityError } from '../../packages/view-poster/src/pdf-budget.js';
import { capturePdfInput, readPdfInputInternal, type PdfExportRequest } from '../../packages/view-poster/src/pdf-export-input.js';
import { normalizePdfSettings } from '../../packages/view-poster/src/print-settings.js';

function request(scene: PosterDraftScene = initialPosterScene(3), bytes: LocalAssetBytes = {}): PdfExportRequest {
  return { scene, bytes, pageIds: [...scene.pageOrder], title: '海报', settings: normalizePdfSettings() };
}
function photo(scene: PosterDraftScene, id: string, pageId = scene.pageOrder[0]) {
  scene.assets[id] = { mediaType: 'image/png', byteLength: 4, width: 1, height: 1 };
  scene.elements[id] = { ...elementBase(id, 100, 100, -5000, 0), ...(scene.schemaVersion === 4 ? { blendMode: 'normal' as const } : {}), type: 'image', assetId: id, fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 } };
  scene.pages[pageId].childIds.push(id);
}
describe('M5 synchronous owned PDF input', () => {
  it('captures original-version scene, settings/order/title and same-length source bytes before caller edits', () => {
    const scene = applyOperations(initialPosterScene(3), [{ type: 'addPage', pageId: 'second', name: 'Second' }]); photo(scene, 'photo');
    const bytes = { photo: new Uint8Array([1, 2, 3, 4]), ignored: new Uint8Array([9]) }, supplied = request(scene, bytes), budget = createPdfWorkBudget();
    const input = capturePdfInput(supplied, budget), owned = readPdfInputInternal(input);
    bytes.photo.fill(9); scene.pages['page-1'].name = 'Changed'; (supplied.pageIds as string[]).reverse(); supplied.title = 'Changed'; supplied.settings.bleedMm = 25;
    expect(owned.scene.schemaVersion).toBe(3); expect(owned.scene.pages['page-1'].name).toBe('海报'); expect(owned.pageIds).toEqual(['page-1', 'second']);
    expect(owned.title).toBe('海报'); expect(owned.settings.bleedMm).toBe(0); expect([...owned.bytes.photo]).toEqual([1, 2, 3, 4]); expect(owned.bytes.ignored).toBeUndefined();
    expect(Object.isFrozen(scene)).toBe(false); expect(Object.isFrozen(bytes.photo)).toBe(false); expect(Object.isFrozen(owned.scene.pages)).toBe(true); expect(Object.isFrozen(owned.bytes)).toBe(true);
    expect(Object.keys(input)).toEqual(['release']); expect(owned.budget).toBe(budget); expect(budget.usedBytes).toBe(4);
    input.release(); input.release(); expect(budget.usedBytes).toBe(0); expect(() => readPdfInputInternal(input)).toThrow(/释放/);
    expect([...bytes.photo]).toEqual([9, 9, 9, 9]);
  });
  it('copies selected-page visible images, including off-board images, while pruning invisible ancestors', () => {
    const scene = applyOperations(initialPosterScene(3), [{ type: 'addPage', pageId: 'second', name: 'Second' }]);
    for (const id of ['visible', 'hidden', 'transparent', 'nested']) photo(scene, id);
    photo(scene, 'other-page', 'second'); scene.elements.hidden.hidden = true; scene.elements.transparent.opacity = 0;
    scene.pages['page-1'].childIds = ['visible', 'hidden', 'transparent', 'group'];
    scene.elements.group = { ...elementBase('Group', 100, 100), type: 'group', childIds: ['nested'], hidden: true };
    const supplied = request(scene, { visible: new Uint8Array([1, 2, 3, 4]) }); supplied.pageIds = ['page-1'];
    const input = capturePdfInput(supplied, createPdfWorkBudget()); expect(Object.keys(readPdfInputInternal(input).bytes)).toEqual(['visible']); input.release();
  });
  it('owns every declared v4 font source even when the selected page has no text', () => {
    const scene = migratePosterSceneToV4(initialPosterScene(3)), bytes: LocalAssetBytes = {};
    for (const id of ['font', 'unused-font']) { scene.fontSources[id] = { byteLength: 4, digest: '0'.repeat(64), mediaType: 'font/ttf', embedding: { fsType: 0, policyVersion: 'poster-font-embedding/1' } }; bytes[id] = new Uint8Array([1, 2, 3, 4]); }
    const budget = createPdfWorkBudget(), input = capturePdfInput(request(scene, bytes), budget); bytes['unused-font'].fill(8);
    const owned = readPdfInputInternal(input); expect(Object.keys(owned.bytes).sort()).toEqual(['font', 'unused-font']); expect([...owned.bytes['unused-font']]).toEqual([1, 2, 3, 4]);
    expect(owned.scene.schemaVersion).toBe(4); expect(owned.sourceByteLength).toBe(8); expect(budget.usedBytes).toBe(8); input.release();
  });
  it.each([undefined, new Uint8Array(3), new Uint8Array(5)])('rejects missing or mismatched visible resource bytes before reserving/copying', source => {
    const scene = initialPosterScene(3); photo(scene, 'photo'); const budget = createPdfWorkBudget();
    expect(() => capturePdfInput(request(scene, source ? { photo: source } : {}), budget)).toThrow(/素材字节/); expect(budget.peakBytes).toBe(0);
  });
  it('rejects missing unused font bytes atomically', () => {
    const scene = migratePosterSceneToV4(initialPosterScene(3)); scene.fontSources.font = { byteLength: 4, digest: '0'.repeat(64), mediaType: 'font/ttf', embedding: { fsType: 0, policyVersion: 'poster-font-embedding/1' } };
    const budget = createPdfWorkBudget(); expect(() => capturePdfInput(request(scene), budget)).toThrow(/素材字节/); expect(budget.usedBytes).toBe(0);
  });
  it('precounts all source copies and leaves prior owners intact on capacity failure', () => {
    const scene = initialPosterScene(3); photo(scene, 'one'); photo(scene, 'two');
    const budget = createPdfWorkBudget(), existing = budget.reserve('writer-chunks', PDF_WORK_BYTES - 7), bytes = { one: new Uint8Array(4), two: new Uint8Array(4) };
    expect(() => capturePdfInput(request(scene, bytes), budget)).toThrow(PdfCapacityError); expect(budget.usedBytes).toBe(PDF_WORK_BYTES - 7); expect(budget.peakBytes).toBe(PDF_WORK_BYTES - 7); existing.release();
  });
  it('releases its reservation if a source read fails during copying', () => {
    const scene = initialPosterScene(3); photo(scene, 'photo'); let reads = 0;
    const bytes = Object.defineProperty({}, 'photo', { get() { if (++reads === 2) throw new Error('source read failed'); return new Uint8Array([1, 2, 3, 4]); } }) as LocalAssetBytes;
    const budget = createPdfWorkBudget(), existing = budget.reserve('writer-chunks', 100);
    expect(() => capturePdfInput(request(scene, bytes), budget)).toThrow('source read failed');
    expect(budget.peakBytes).toBe(104); expect(budget.usedBytes).toBe(100); existing.release();
  });
  it('computes exact bounded JSON accounting including escapes, astral text and lone surrogates', () => {
    const supplied = request(); supplied.title = '\"\\\b\t\n\f\r\u0000 海报😀\ud800X\udfff';
    const budget = createPdfWorkBudget(), input = capturePdfInput(supplied, budget), owned = readPdfInputInternal(input), json = JSON.stringify(owned.descriptor);
    expect(owned.jsonByteLength).toBe(new TextEncoder().encode(json).length); expect(owned.jsonStringBytes).toBe(json.length * 2); expect(owned.valueCount).toBeGreaterThan(20);
    expect(budget.usedBytes).toBe(0); input.release();
  });
  it('rejects large escaping/UTF-8 expansions before JSON.stringify or any reservation', () => {
    for (const title of ['\u0000'.repeat(1_400_000), '中'.repeat(2_800_000)]) {
      const supplied = request(); supplied.title = title; const budget = createPdfWorkBudget();
      const stringify = vi.spyOn(JSON, 'stringify');
      try { expect(() => capturePdfInput(supplied, budget)).toThrow(/8 MiB/); expect(stringify).not.toHaveBeenCalled(); expect(budget.peakBytes).toBe(0); }
      finally { stringify.mockRestore(); }
    }
  });
  it('accepts the exact 8 MiB descriptor boundary and rejects one additional UTF-8 byte', () => {
    const supplied = request(); supplied.title = ''; const budget = createPdfWorkBudget(), sample = capturePdfInput(supplied, budget);
    const overhead = readPdfInputInternal(sample).jsonByteLength; sample.release();
    supplied.title = 'a'.repeat(8 * 1024 * 1024 - overhead);
    const input = capturePdfInput(supplied, budget); expect(readPdfInputInternal(input).jsonByteLength).toBe(8 * 1024 * 1024); input.release();
    supplied.title += 'b'; expect(() => capturePdfInput(supplied, budget)).toThrow(/8 MiB/); expect(budget.usedBytes).toBe(0);
  });
  it('rejects cycles, getters, nonfinite values, non-JSON values and pathological object counts before clone', () => {
    const cyclic: Record<string, unknown> = {}; cyclic.loop = cyclic;
    const getter = vi.fn(() => 'secret'), accessor = Object.defineProperty({}, 'bad', { enumerable: true, get: getter });
    for (const invalid of [cyclic, accessor, { bad: Infinity }, { bad: undefined }, { bad: 1n }, new Date(), new Array(1_000_001).fill(0)]) {
      const supplied = request(); supplied.scene = invalid as PosterDraftScene; const budget = createPdfWorkBudget();
      expect(() => capturePdfInput(supplied, budget)).toThrow(); expect(budget.usedBytes).toBe(0);
    }
    expect(getter).not.toHaveBeenCalled();
  });
  it('rejects empty/duplicate/missing page selections and orphaned physical overrides', () => {
    for (const pageIds of [[], ['page-1', 'page-1'], ['absent']]) {
      const supplied = request(); supplied.pageIds = pageIds; expect(() => capturePdfInput(supplied, createPdfWorkBudget())).toThrow(/页面/);
    }
    const supplied = request(); supplied.settings = normalizePdfSettings({ perPage: { absent: { kind: 'logical-96ppi' } } });
    expect(() => capturePdfInput(supplied, createPdfWorkBudget())).toThrow(/引用不存在/);
  });
});
