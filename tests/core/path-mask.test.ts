import { describe, expect, it, vi } from 'vitest';
import { createSBlob, decodeSValue, encodeSValue, isSBlob } from '@unidocs/svalue-codec';
import type { SValue } from '@unidocs/protocol';
import {
  applyOperations, assertPosterScene, clonePoster, createPosterAgentKind, elementBase, exportNativePoster,
  fullCrop, importNativePoster, initialPosterSnapshot, materializePosterSnapshot, POSTER_LIMITS, toDraftScene,
  type ImageMask, type LegacyPathElement as PathElement, type LegacyPosterDraftScene as PosterDraftScene, type LegacyPosterOperation as PosterOperation, type LegacyPosterSnapshot as PosterSnapshot,
} from '../../packages/doctype-poster/src/index.js';

function pathElement(): PathElement {
  return { ...elementBase('画笔路径', 100, 80, 120, 150), type: 'path', points: [0, 0, 40, 60, 100, 80], stroke: '#234567', strokeWidth: 4, closed: false, fill: 'transparent' };
}
function withPath(): PosterDraftScene {
  return applyOperations(initialPosterSnapshot(3), [{ type: 'addElement', pageId: 'page-1', elementId: 'path-1', element: pathElement() }]);
}
function withImage(): PosterDraftScene {
  return applyOperations(withPath(), [{ type: 'addElement', pageId: 'page-1', elementId: 'photo-1', element: {
    ...elementBase('图片', 100, 80), type: 'image', assetId: null, fit: 'contain', crop: fullCrop(), slot: { key: 'photo', state: 'placeholder', label: '图片' },
  } }]);
}

describe('Image masks', () => {
  it('leaves legacy images untouched and changes the mask independently from crop and assets', () => {
    const original = withImage(), before = clonePoster(original);
    assertPosterScene(original);
    expect(original.elements['photo-1']).not.toHaveProperty('mask');
    for (const mask of ['rect', 'ellipse', 'rounded', 'diamond', 'triangle', 'star'] satisfies ImageMask[]) {
      const next = applyOperations(original, [{ type: 'updateStyle', elementId: 'photo-1', patch: { mask } }]);
      expect(next.elements['photo-1']).toEqual({ ...original.elements['photo-1'], mask });
      expect(next.assets).toEqual(original.assets); expect(next.elements['path-1']).toEqual(original.elements['path-1']);
    }
    expect(original).toEqual(before);
  });

  it('rejects unknown masks and prevents applying image-specific styling to paths', () => {
    for (const mask of ['heart', null, undefined, 3]) {
      const scene = withImage(); Object.assign(scene.elements['photo-1']!, { mask });
      expect(() => assertPosterScene(scene)).toThrow(/mask/);
    }
    expect(() => applyOperations(withImage(), [{ type: 'updateStyle', elementId: 'path-1', patch: { mask: 'ellipse' } }])).toThrow(/不能修改/);
  });
});

describe('Editable paths', () => {
  it('keeps path geometry independent from editable style and supports ordinary transforms and locks', () => {
    const original = withPath(), style = { stroke: '#bb3344', strokeWidth: .25, fill: '#aabbcc', closed: true, shadow: { color: '#00000080', blur: 8, offsetX: 2, offsetY: 4 } };
    const next = applyOperations(original, [{ type: 'updateStyle', elementId: 'path-1', patch: style }, { type: 'setTransform', elementId: 'path-1', transform: [0, 1, -1, 0, 200, 50] }]);
    expect(next.elements['path-1']).toMatchObject(style);
    expect((next.elements['path-1'] as PathElement).points).toEqual(pathElement().points);
    const locked = applyOperations(next, [{ type: 'setLocked', elementId: 'path-1', locked: true }]);
    expect(() => applyOperations(locked, [{ type: 'updateStyle', elementId: 'path-1', patch: { closed: false } }])).toThrow(/锁定/);
    expect(original.elements['path-1']).toEqual(pathElement());
  });

  it('scales local coordinates when a path frame is resized and rejects oversized resulting coordinates atomically', () => {
    const original = withPath();
    const next = applyOperations(original, [{ type: 'updateStyle', elementId: 'path-1', patch: { width: 200, height: 40 } }]);
    expect(next.elements['path-1']).toMatchObject({ width: 200, height: 40, points: [0, 0, 80, 30, 200, 40], strokeWidth: 4, transform: pathElement().transform });
    const unusual = withPath(); (unusual.elements['path-1'] as PathElement).points = [-65536, 0, 65536, 20];
    expect(() => applyOperations(unusual, [{ type: 'updateStyle', elementId: 'path-1', patch: { width: 200 } }])).toThrow(/points/);
    expect((unusual.elements['path-1'] as PathElement).points).toEqual([-65536, 0, 65536, 20]);
  });

  it('rejects incomplete, sparse, non-finite and excessive point arrays and invalid stroke widths', () => {
    const invalidPoints = [[], [0, 0], [0, 0, 1, 1, 2], [0, 0, Number.NaN, 1], [0, 0, Infinity, 1], [0, 0, 65537, 1], new Array<number>(4), new Array<number>(POSTER_LIMITS.pathPoints + 2).fill(0)];
    for (const points of invalidPoints) {
      const element = { ...pathElement(), points };
      expect(() => applyOperations(initialPosterSnapshot(3), [{ type: 'addElement', pageId: 'page-1', elementId: 'path-1', element }])).toThrow(/points/);
    }
    for (const strokeWidth of [0, -1, 513, Number.NaN]) expect(() => applyOperations(withPath(), [{ type: 'updateStyle', elementId: 'path-1', patch: { strokeWidth } }])).toThrow(/strokeWidth/);
    const valid = withPath(); (valid.elements['path-1'] as PathElement).points = new Array<number>(POSTER_LIMITS.pathPoints).fill(0); assertPosterScene(valid);
  });

  it('rejects unsupported style fields and preserves complete copies of grouped paths', () => {
    const original = applyOperations(withImage(), [{ type: 'groupElements', elementIds: ['path-1', 'photo-1'], groupId: 'group-1' }]);
    const copied = applyOperations(original, [{ type: 'duplicatePage', pageId: 'page-1', newPageId: 'page-2', elementIdMap: { 'path-1': 'path-2', 'photo-1': 'photo-2', 'group-1': 'group-2' } }]);
    expect(copied.elements['path-2']).toEqual(original.elements['path-1']);
    expect((copied.elements['path-2'] as PathElement).points).not.toBe((original.elements['path-1'] as PathElement).points);
    expect(() => applyOperations(original, [{ type: 'updateStyle', elementId: 'path-1', patch: { fontSize: 12 } }])).toThrow(/不能修改/);
    expect(() => applyOperations(original, [{ type: 'updateStyle', elementId: 'path-1', patch: { points: [1, 1, 2, 2] } } as unknown as PosterOperation])).toThrow(/不能修改/);
    const malformed = clonePoster(original); Object.assign(malformed.elements['path-1']!, { closed: 'true' });
    expect(() => assertPosterScene(malformed)).toThrow(/closed/);
  });

  it('round-trips masks, paths and effects through native files and true SBlob snapshots', async () => {
    const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'));
    const scene = applyOperations(withImage(), [
      { type: 'replaceImage', elementId: 'photo-1', assetId: 'asset-1', asset: { mediaType: 'image/png', byteLength: bytes.length, width: 1, height: 1 }, fit: 'contain' },
      { type: 'updateStyle', elementId: 'photo-1', patch: { mask: 'ellipse' } },
      { type: 'updateStyle', elementId: 'path-1', patch: { closed: true, fill: '#ccddff', shadow: { color: '#000000', blur: 5, offsetX: 1, offsetY: 2 } } },
    ]);
    const assets = { 'asset-1': bytes }, stored = await materializePosterSnapshot(scene, assets, async () => createSBlob('c'.repeat(64)));
    const snapshot = decodeSValue(encodeSValue(stored as unknown as SValue)) as unknown as PosterSnapshot;
    expect(isSBlob(snapshot.assets['asset-1']!.blob)).toBe(true);
    expect(toDraftScene(snapshot)).toEqual(scene);
    expect(await importNativePoster(await exportNativePoster(scene, assets))).toEqual({ scene, assets });
  });

  it('supports typed Agent path creation and masks without converting elements to images', async () => {
    const before: PosterSnapshot = { ...withImage(), assets: {} }, kind = createPosterAgentKind({ makeSBlob: vi.fn(), openSBlob: vi.fn() }, 3);
    const after = await kind.documentType.apply([{ kind: 'apply_operations', operations: [
      { type: 'addElement', pageId: 'page-1', elementId: 'path-agent', element: { ...pathElement(), closed: true, fill: '#eeddcc' } },
      { type: 'updateStyle', elementId: 'photo-1', patch: { mask: 'rounded' } },
    ] }], before);
    expect(after.elements['path-agent']!.type).toBe('path');
    expect(after.elements['photo-1']).toMatchObject({ type: 'image', mask: 'rounded' });
    expect(after.assets).toEqual({});
    expect((await kind.locateResult(before, after, 0))[0]).toMatchObject({ documentContractIdx: 0, payload: { pageId: 'page-1' } });
  });
});
