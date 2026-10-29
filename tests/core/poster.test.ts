import { describe, expect, it, vi } from 'vitest';
import { createSBlob, decodeSValue, encodeSValue, isSBlob, refsFromSValue } from '@unidocs/svalue-codec';
import type { DocumentTypeContext, SValue } from '@unidocs/protocol';
import {
  applyOperations, assertPosterScene, assertPosterSnapshot, centerCrop, checkPosterDocument, clonePoster,
  createPosterAgentKind, createPosterDocumentType, elementBase, exportNativePoster, fullCrop, hydratePosterSnapshot,
  identityTransform, importNativePoster, initialPosterSnapshot, instantiateTemplate, materializePosterSnapshot,
  multiplyTransform, POSTER_ELEMENTS, POSTER_LIMITS, readPosterLocation, toDraftScene, validatePosterScene,
  validatePosterSnapshot, worldTransform, type LocalAssetBytes, type LegacyPosterDraftScene as PosterDraftScene, type LegacyPosterOperation as PosterOperation,
  type LegacyPosterSnapshot as PosterSnapshot, type LegacyTextElement as TextElement,
} from '../../packages/doctype-poster/src/index.js';

function template(): PosterDraftScene { let index = 0; return instantiateTemplate('autumn-market', { targetVersion: 3, idFactory: prefix => `${prefix}-${++index}` }); }
function slot(scene: { elements: Record<string, { slot?: { key: string } }> }, key: string): string { return Object.entries(scene.elements).find(([, e]) => e.slot?.key === key)![0]; }
function withImage(): { scene: PosterDraftScene; assets: LocalAssetBytes; imageId: string } {
  const scene = template(), imageId = slot(scene, 'hero'), bytes = new Uint8Array([137, 80, 78, 71]);
  return { scene: applyOperations(scene, [{ type: 'replaceImage', elementId: imageId, assetId: 'photo-1', asset: { byteLength: bytes.length, mediaType: 'image/png', width: 1200, height: 800 } }]), assets: { 'photo-1': bytes }, imageId };
}
function emptyContext(): DocumentTypeContext {
  return { makeSBlob: vi.fn(async () => { throw new Error('unexpected CAS write'); }), openSBlob: vi.fn(async () => { throw new Error('unexpected CAS read'); }) };
}
function simple(): PosterDraftScene {
  const scene = initialPosterSnapshot(3);
  return applyOperations(scene, [1, 2, 3].map(i => ({ type: 'addElement', pageId: 'page-1', elementId: `rect-${i}`, element: { ...elementBase(`矩形 ${i}`, 100, 80, i * 120, i * 60), type: 'shape', kind: 'rect', fill: '#123456', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 } })));
}
describe('Poster contracts and template', () => {
  it('bounds decoded pixels independently of compressed asset bytes', () => {
    const scene = template();
    scene.assets = Object.fromEntries([1, 2, 3].map(i => [`photo-${i}`, { byteLength: 100, mediaType: 'image/png' as const, width: 4000, height: 4000 }]));
    expect(validatePosterScene(scene)[0]).toMatch(/解码总像素/);
  });
  it('creates a small, tenant-independent blank snapshot and validates the template', () => {
    const snapshot = initialPosterSnapshot(3); assertPosterSnapshot(snapshot);
    expect(refsFromSValue(snapshot as unknown as SValue)).toEqual({});
    expect(encodeSValue(snapshot as unknown as SValue).byteLength).toBeLessThan(65536);
    expect(snapshot.elements).toEqual({}); expect(snapshot.fonts).toEqual({});
    assertPosterScene(template()); expect(Object.values(template().elements).some(e => e.type === 'image' && e.assetId === null)).toBe(true);
  });
  it('instantiates independent IDs and explicit placeholders without inventing dates or venues', () => {
    const a = instantiateTemplate('autumn-market', 3), b = instantiateTemplate('autumn-market', 3);
    expect(Object.keys(a.elements).some(id => Object.hasOwn(b.elements, id))).toBe(false);
    expect(checkPosterDocument(a).filter(f => f.code === 'placeholder')).toHaveLength(5);
    expect((a.elements[slot(a, 'date')] as TextElement).text).toBe('日期待填写');
  });
  it('rejects unbranded hashes in formal snapshots and local blob references in drafts', () => {
    const { scene } = withImage();
    const forged = { ...scene, assets: { 'photo-1': { ...scene.assets['photo-1'], blob: { hash: 'a'.repeat(64) } } } };
    expect(validatePosterSnapshot(forged)[0]).toMatch(/SBlob/); expect(validatePosterScene(forged)[0]).toMatch(/未知字段/);
  });
  it('rejects unknown versions, orphan and duplicate references, cycles, invalid matrices and budgets', () => {
    const base = simple();
    const mutations: ((s: PosterDraftScene) => void)[] = [
      s => { (s as { schemaVersion: number }).schemaVersion = 4; },
      s => { s.pages['page-1']!.childIds.pop(); },
      s => { s.pages['page-1']!.childIds.push('rect-1'); },
      s => { s.elements['rect-1']!.transform = [1, 0, 0, 0, 0, 0]; },
      s => { s.elements['rect-1']!.opacity = Number.NaN; },
      s => { s.pageSize.width = POSTER_LIMITS.dimension + 1; },
      s => { s.elements['rect-1'] = { ...elementBase('循环', 100, 100), type: 'group', childIds: ['rect-1'] }; },
    ];
    for (const mutate of mutations) { const scene = clonePoster(base); mutate(scene); expect(() => assertPosterScene(scene)).toThrow(); }
  });
  it('validates known versioned font metadata and reports long text as an estimate', () => {
    const scene = template(), id = slot(scene, 'title');
    const long = applyOperations(scene, [{ type: 'updateText', elementId: id, text: '测试文本'.repeat(100) }]);
    expect(checkPosterDocument(long).find(f => f.code === 'text-capacity-estimate')?.estimate).toBe(true);
    long.fonts['noto-bold']!.digest = '0'.repeat(64); expect(() => assertPosterScene(long)).toThrow(/摘要/);
  });
});
describe('Poster atomic operations and geometry', () => {
  it('changes only the requested text and marks its slot filled', () => {
    const base = template(), id = slot(base, 'title'), expected = clonePoster(base);
    (expected.elements[id] as TextElement).text = '周末见'; expected.elements[id]!.slot!.state = 'filled';
    expect(applyOperations(base, [{ type: 'updateText', elementId: id, text: '周末见' }])).toEqual(expected);
    expect((base.elements[id] as TextElement).text).not.toBe('周末见');
  });
  it('rejects a whole batch without changing the input when a later operation fails', () => {
    const base = template(), before = clonePoster(base), id = slot(base, 'title');
    expect(() => applyOperations(base, [{ type: 'updateText', elementId: id, text: '不应保留' }, { type: 'setTransform', elementId: id, transform: [0, 0, 0, 0, 0, 0] }])).toThrow();
    expect(base).toEqual(before);
  });
  it('enforces locks for direct edits, ancestors, destructive operations and group transforms', () => {
    let scene = simple(); scene = applyOperations(scene, [{ type: 'groupElements', elementIds: ['rect-1', 'rect-2'], groupId: 'group-1' }, { type: 'setLocked', elementId: 'rect-1', locked: true }]);
    expect(() => applyOperations(scene, [{ type: 'setTransform', elementId: 'group-1', transform: identityTransform(10, 20) }])).toThrow(/锁定/);
    expect(() => applyOperations(scene, [{ type: 'deleteElements', elementIds: ['group-1'] }])).toThrow(/锁定/);
    scene = applyOperations(scene, [{ type: 'setLocked', elementId: 'rect-1', locked: false }, { type: 'setLocked', elementId: 'group-1', locked: true }]);
    expect(() => applyOperations(scene, [{ type: 'updateStyle', elementId: 'rect-1', patch: { fill: '#ffffff' } }])).toThrow(/父组合/);
  });
  it('groups and ungroups transformed layers without changing their world positions', () => {
    const base = applyOperations(simple(), [{ type: 'setTransform', elementId: 'rect-1', transform: [0, 1, -1, 0, 210, 70] }]);
    const grouped = applyOperations(base, [{ type: 'groupElements', elementIds: ['rect-1', 'rect-2'], groupId: 'group-1' }]);
    expect(worldTransform(grouped, 'rect-1')).toEqual(worldTransform(base, 'rect-1'));
    expect(worldTransform(grouped, 'rect-2')).toEqual(worldTransform(base, 'rect-2'));
    const groupTransform: [number, number, number, number, number, number] = [0, 2, -2, 0, 700, 400];
    const rotated = applyOperations(grouped, [{ type: 'setTransform', elementId: 'group-1', transform: groupTransform }]);
    const before = worldTransform(rotated, 'rect-1');
    const ungrouped = applyOperations(rotated, [{ type: 'ungroupElements', elementId: 'group-1' }]);
    expect(worldTransform(ungrouped, 'rect-1')).toEqual(before); expect(ungrouped.pages['page-1']!.childIds).toEqual(['rect-1', 'rect-2', 'rect-3']);
  });
  it('requires contiguous sibling layers for grouping to avoid implicit stacking changes', () => {
    expect(() => applyOperations(simple(), [{ type: 'groupElements', elementIds: ['rect-1', 'rect-3'], groupId: 'g' }])).toThrow(/相邻/);
  });
  it('requires a full permutation for reorder and prunes deleted image metadata', () => {
    expect(() => applyOperations(simple(), [{ type: 'reorderElements', parentId: 'page-1', childIds: ['rect-1'] }])).toThrow();
    const { scene, imageId } = withImage(); const deleted = applyOperations(scene, [{ type: 'deleteElements', elementIds: [imageId] }]); expect(deleted.assets).toEqual({});
  });
  it('preserves text font size when resizing its frame and scales content only when requested', () => {
    const scene = template(), id = slot(scene, 'title'), previous = scene.elements[id] as TextElement;
    const changed = applyOperations(scene, [{ type: 'updateStyle', elementId: id, patch: { width: 800 } }]); expect((changed.elements[id] as TextElement).fontSize).toBe(previous.fontSize);
    const boundary = applyOperations(scene, [{ type: 'setPageSize', width: 540, height: 720 }]); expect(boundary.elements).toEqual(scene.elements);
    const scaled = applyOperations(scene, [{ type: 'setPageSize', width: 540, height: 720, scaleContent: true }]); expect(scaled.elements[id]!.transform).toEqual(multiplyTransform([0.5, 0, 0, 0.5, 0, 0], previous.transform));
  });
  it('rejects unknown operation fields, prototype IDs and invalid type-specific style changes', () => {
    const base = simple(); expect(() => applyOperations(base, [{ type: 'updateStyle', elementId: 'rect-1', patch: { fontSize: 12 } }])).toThrow();
    expect(() => applyOperations(base, [{ type: 'setBackground', pageId: 'page-1', background: '#ffffff', typo: true } as unknown as PosterOperation])).toThrow();
    expect(() => applyOperations(base, [{ type: 'setLocked', elementId: 'constructor', locked: false }])).toThrow();
  });
});
describe('Poster crops, assets, and portable files', () => {
  it('computes source-normalized crops and rejects invalid aspect ratios or contain crops', () => {
    const centered = centerCrop(1200, 800, 400, 400); expect(centered.x).toBeCloseTo(1 / 6); expect(centered.width).toBeCloseTo(2 / 3); expect(centered.y).toBe(0); expect(centered.height).toBe(1);
    const { scene, imageId } = withImage();
    expect(() => applyOperations(scene, [{ type: 'setCrop', elementId: imageId, crop: fullCrop() }])).toThrow(/比例/);
    expect(() => applyOperations(scene, [{ type: 'setCrop', elementId: imageId, fit: 'contain', crop: { x: 0.1, y: 0, width: 0.9, height: 1 } }])).toThrow(/完整源图/);
    expect(() => applyOperations(scene, [{ type: 'setCrop', elementId: imageId, crop: { x: 0.9, y: 0, width: 0.9, height: 1 } }])).toThrow(/超出/);
  });
  it('materializes real SBlob refs and reloads bytes without losing the SDK brand', async () => {
    const { scene, assets } = withImage(), store = vi.fn(async () => createSBlob('a'.repeat(64)));
    const snapshot = await materializePosterSnapshot(scene, assets, store); assertPosterSnapshot(snapshot); expect(store).toHaveBeenCalledOnce();
    expect(isSBlob(clonePoster(snapshot).assets['photo-1']!.blob)).toBe(true);
    const decoded = decodeSValue(encodeSValue(snapshot as unknown as SValue)); assertPosterSnapshot(decoded);
    const hydrated = await hydratePosterSnapshot(decoded, async () => assets['photo-1']!.slice()); expect(hydrated).toEqual({ scene, assets });
  });
  it('validates all asset bytes before starting uploads and rejects missing or forged storage results', async () => {
    const { scene, assets } = withImage(), store = vi.fn(async () => createSBlob('a'.repeat(64)));
    await expect(materializePosterSnapshot(scene, {}, store)).rejects.toThrow(/字节/); expect(store).not.toHaveBeenCalled();
    await expect(materializePosterSnapshot(scene, assets, async () => ({ hash: 'a'.repeat(64) }) as never)).rejects.toThrow(/SBlob/);
  });
  it('exports and imports an editable scene with bytes, preserving semantics', async () => {
    const { scene, assets } = withImage(); const bytes = await exportNativePoster(scene, assets); const restored = await importNativePoster(bytes);
    expect(restored).toEqual({ scene, assets }); expect(restored.scene.elements[slot(scene, 'title')]!.type).toBe('text');
  });
  it('rejects tampered, over-budget, unknown-version or incomplete native files', async () => {
    const { scene, assets } = withImage(), bytes = await exportNativePoster(scene, assets); const raw = JSON.parse(new TextDecoder().decode(bytes));
    raw.assets['photo-1'].sha256 = '0'.repeat(64); await expect(importNativePoster(new TextEncoder().encode(JSON.stringify(raw)))).rejects.toThrow(/摘要/);
    raw.version = 4; await expect(importNativePoster(new TextEncoder().encode(JSON.stringify(raw)))).rejects.toThrow(/版本/);
    await expect(importNativePoster(new Uint8Array(POSTER_LIMITS.nativeBytes + 1))).rejects.toThrow(/预算/);
    await expect(exportNativePoster(scene, {})).rejects.toThrow(/缺失/);
  });
});
describe('Poster Agent integration', () => {
  it('initializes and instantiates a deterministic template without CAS, then changes only one title', async () => {
    const context = emptyContext(), kind = createPosterAgentKind(context, 3), blank = await kind.documentType.init();
    const created = await kind.documentType.apply([{ kind: 'instantiate_template', templateId: 'autumn-market', idPrefix: 'agent-test', replace: false }], blank);
    const id = slot(created, 'title'), updated = await kind.documentType.apply([{ kind: 'apply_operations', operations: [{ type: 'updateText', elementId: id, text: '周末灵感市集' }] }], created);
    const expected = clonePoster(created); (expected.elements[id] as TextElement).text = '周末灵感市集'; expected.elements[id]!.slot!.state = 'filled';
    expect(updated).toEqual(expected); expect(context.makeSBlob).not.toHaveBeenCalled();
    expect(await kind.locateResult(created, updated, 0)).toEqual([{ documentContractIdx: 0, locationType: POSTER_ELEMENTS, payload: { pageId: updated.pageOrder[0], elementIds: [id] } }]);
  });
  it('refuses stale/deleted targets, unlocking, non-explicit replacement and fabricated asset metadata', async () => {
    const type = createPosterDocumentType(emptyContext(), 3), scene = template(), doc: PosterSnapshot = { ...scene, assets: {} }, id = slot(scene, 'title');
    await expect(type.apply([{ kind: 'apply_operations', operations: [{ type: 'updateText', elementId: 'deleted-title', text: '新标题' }] }], doc)).rejects.toThrow(/不存在/);
    await expect(type.apply([{ kind: 'apply_operations', operations: [{ type: 'setLocked', elementId: id, locked: false }] }], doc)).rejects.toThrow(/不解除/);
    await expect(type.apply([{ kind: 'instantiate_template', templateId: 'autumn-market', idPrefix: 'new', replace: false }], doc)).rejects.toThrow(/非空/);
    await expect(type.apply([{ kind: 'apply_operations', operations: [{ type: 'replaceImage', elementId: slot(scene, 'hero'), assetId: 'fake', asset: { byteLength: 1, mediaType: 'image/png', width: 10, height: 10 } }] }], doc)).rejects.toThrow(/现有素材/);
  });
  it('validates comment location payloads and describes stable element IDs', () => {
    expect(readPosterLocation({ locationType: 'wrong', payload: {} })).toBeNull();
    expect(readPosterLocation({ locationType: POSTER_ELEMENTS, payload: { pageId: 'page-1', elementIds: ['same', 'same'] } })).toBeNull();
    const kind = createPosterAgentKind(emptyContext(), 3); expect(kind.describeLocation({ documentContractIdx: 0, locationType: POSTER_ELEMENTS, payload: { pageId: 'page-1', elementIds: ['title-1'] } })).toContain('title-1');
  });
  it('reuses a committed image after CBOR reorders metadata keys and Agent JSON uses a different order', async () => {
    const { scene, assets, imageId } = withImage();
    const materialized = await materializePosterSnapshot(scene, assets, async () => createSBlob('b'.repeat(64)));
    const decoded = decodeSValue(encodeSValue(materialized as unknown as SValue)); assertPosterSnapshot(decoded);
    const metadata = decoded.assets['photo-1']!, reordered = { height: metadata.height, width: metadata.width, mediaType: metadata.mediaType, byteLength: metadata.byteLength };
    const op: PosterOperation = { type: 'replaceImage', elementId: imageId, assetId: 'photo-1', asset: reordered, fit: 'contain' };
    expect(applyOperations(toDraftScene(decoded), [op]).elements[imageId]).toMatchObject({ fit: 'contain', crop: fullCrop() });
    const updated = await createPosterDocumentType(emptyContext(), 3).apply([{ kind: 'apply_operations', operations: [op] }], decoded);
    expect(updated.assets['photo-1']!.blob.hash).toBe('b'.repeat(64));
    expect(updated.elements[imageId]).toMatchObject({ fit: 'contain', crop: fullCrop() });
  });
  it('refuses template replacement with reused element or page IDs so comments cannot drift', async () => {
    const type = createPosterDocumentType(emptyContext(), 3);
    const first = await type.apply([{ kind: 'instantiate_template', templateId: 'autumn-market', idPrefix: 'first', replace: false }], initialPosterSnapshot(3));
    await expect(type.apply([{ kind: 'instantiate_template', templateId: 'autumn-market', idPrefix: 'first', replace: true }], first)).rejects.toThrow(/全新 idPrefix/);
    const next = await type.apply([{ kind: 'instantiate_template', templateId: 'autumn-market', idPrefix: 'second', replace: true }], first);
    const beforeIds = new Set([...Object.keys(first.elements), ...Object.keys(first.pages)]);
    expect([...Object.keys(next.elements), ...Object.keys(next.pages)].some(id => beforeIds.has(id))).toBe(false);
  });
});
