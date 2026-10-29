import { describe, expect, it, vi } from 'vitest';
import {
  applyOperations, assertPosterScene, clonePoster, createPosterAgentKind, elementBase, exportNativePoster,
  importNativePoster, initialPosterSnapshot, type LegacyPosterDraftScene as PosterDraftScene, type LegacyPosterOperation as PosterOperation, type LegacyTextElement as TextElement,
} from '../../packages/doctype-poster/src/index.js';

function document(): PosterDraftScene {
  return applyOperations(initialPosterSnapshot(3), [{ type: 'addElement', pageId: 'page-1', elementId: 'title', element: {
    ...elementBase('标题', 300, 100, 50, 70), type: 'text', text: '海报标题', fontId: 'noto-bold', fontSize: 40,
    fill: '#223344', lineHeight: 1.2, letterSpacing: 0, align: 'center', verticalAlign: 'middle',
  } }]);
}

describe('Editable text effects', () => {
  it('keeps legacy text valid and changes outline and background without changing typography or bounds', () => {
    const original = document(), before = clonePoster(original);
    const patch = { outline: { color: '#ee8899', width: 8 }, background: { color: '#ffeedd80', padding: 16, cornerRadius: 20 } };
    const styled = applyOperations(original, [{ type: 'updateStyle', elementId: 'title', patch }]);
    expect(styled.elements.title).toEqual({ ...original.elements.title, ...patch });
    expect(original).toEqual(before); expect(original.elements.title).not.toHaveProperty('outline');
    const reset = applyOperations(styled, [{ type: 'updateStyle', elementId: 'title', patch: { outline: null, background: null } }]);
    expect(reset.elements.title).toEqual({ ...original.elements.title, outline: null, background: null });
    assertPosterScene(reset);
  });

  it('rejects non-finite, incomplete and unknown effect data atomically', () => {
    const original = document(), before = clonePoster(original);
    const invalid = [
      { outline: undefined }, { outline: {} }, { outline: { color: 'red', width: 2 } },
      { outline: { color: '#000000', width: -1 } }, { outline: { color: '#000000', width: 65 } },
      { outline: { color: '#000000', width: Number.NaN } }, { outline: { color: '#000000', width: 1, extra: true } },
      { background: undefined }, { background: { color: '#ffffff', padding: 2 } },
      { background: { color: '#ffffff', padding: -1, cornerRadius: 0 } },
      { background: { color: '#ffffff', padding: 129, cornerRadius: 0 } },
      { background: { color: '#ffffff', padding: 0, cornerRadius: 513 } },
      { background: { color: '#ffffff', padding: 0, cornerRadius: Number.POSITIVE_INFINITY } },
      { background: { color: '#ffffff', padding: 0, cornerRadius: 0, extra: 1 } },
    ];
    for (const patch of invalid) {
      expect(() => applyOperations(original, [{ type: 'updateText', elementId: 'title', text: '不能留下' }, { type: 'updateStyle', elementId: 'title', patch } as unknown as PosterOperation])).toThrow();
      const malformed = clonePoster(original); Object.assign(malformed.elements.title, patch); expect(() => assertPosterScene(malformed)).toThrow();
    }
    expect(original).toEqual(before);
  });

  it('enforces element types and locks and deep-copies effect properties on duplication', () => {
    const styled = applyOperations(document(), [
      { type: 'updateStyle', elementId: 'title', patch: { outline: { color: '#ffffff', width: 3 }, background: { color: '#123456', padding: 10, cornerRadius: 4 } } },
      { type: 'addElement', pageId: 'page-1', elementId: 'shape', element: { ...elementBase('形状', 100, 100), type: 'shape', kind: 'rect', fill: '#abcdef', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 } },
    ]);
    expect(() => applyOperations(styled, [{ type: 'updateStyle', elementId: 'shape', patch: { outline: { color: '#ffffff', width: 3 } } }])).toThrow(/不能修改/);
    const locked = applyOperations(styled, [{ type: 'setLocked', elementId: 'title', locked: true }]);
    expect(() => applyOperations(locked, [{ type: 'updateStyle', elementId: 'title', patch: { background: null } }])).toThrow(/锁定/);
    const copied = applyOperations(styled, [{ type: 'duplicatePage', pageId: 'page-1', newPageId: 'page-2', elementIdMap: { title: 'title-copy', shape: 'shape-copy' } }]);
    (copied.elements['title-copy'] as TextElement).outline!.color = '#ff0000';
    (copied.elements['title-copy'] as TextElement).background!.padding = 0;
    expect(copied.elements.title).toEqual(styled.elements.title);
  });

  it('round-trips text effects through native files and accepts typed Agent edits with stable locations', async () => {
    const before = { ...document(), assets: {} }, kind = createPosterAgentKind({ makeSBlob: vi.fn(), openSBlob: vi.fn() }, 3);
    const after = await kind.documentType.apply([{ kind: 'apply_operations', operations: [{ type: 'updateStyle', elementId: 'title', patch: {
      fill: 'transparent', outline: { color: '#225588', width: 3 }, background: { color: '#ddeeff', padding: 12, cornerRadius: 6 },
      shadow: { color: '#5588cc', blur: 12, offsetX: 0, offsetY: 0 },
    } }] }], before);
    expect(after.elements.title).toMatchObject({ type: 'text', text: '海报标题', fill: 'transparent', outline: { width: 3 } });
    expect(await importNativePoster(await exportNativePoster(after, {}))).toEqual({ scene: after, assets: {} });
    expect((await kind.locateResult(before, after, 0))[0]).toMatchObject({ payload: { pageId: 'page-1', elementIds: ['title'] } });
  });
});
