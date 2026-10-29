import { describe, expect, it } from 'vitest';
import { clonePoster, elementBaseV4, initialPosterScene, type PathElementV4, type PosterDraftSceneV4 } from '../../packages/doctype-poster/src/model.js';
import { applyOperations, type PosterOperationV4 } from '../../packages/doctype-poster/src/operations.js';
import { assertPosterScene } from '../../packages/doctype-poster/src/validation.js';
import { blackStyle, redStyle, richScene, richText } from './v4-test-support.js';
describe('v4 atomic versioned operations', () => {
  it('updates plain text through a minimal replacement and uses dedicated style operations', () => {
    const source = richScene();
    const mixed = applyOperations(source, [{ type: 'setTextRangeStyle', elementId: 'text', start: 1, end: 3, patch: { fill: redStyle.fill } }]);
    const result = applyOperations(mixed, [{ type: 'updateText', elementId: 'text', text: 'ABXC' }]);
    const text = result.elements.text; expect(text.type).toBe('text'); if (text.type !== 'text') throw new Error('test setup');
    expect(text.text).toBe('ABXC'); expect(text.runs.map(run => run.style.fill)).toEqual([blackStyle.fill, redStyle.fill]);
    expect(() => applyOperations(source, [{ type: 'updateStyle', elementId: 'text', patch: { fill: '#ff0000' } }])).toThrow(/不能修改/);
    expect(source.elements.text).toEqual(richText());
  });
  it('registers referenced builtins but rejects missing user fonts and invalid intermediate states', () => {
    const source = richScene(), before = clonePoster(source);
    const result = applyOperations(source, [{ type: 'setTextStyle', elementId: 'text', patch: { fontId: 'noto-bold' } }]);
    expect(result.fonts['noto-bold']).toMatchObject({ kind: 'builtin', weight: 700 });
    expect(() => applyOperations(source, [{ type: 'setTextDefaultStyle', elementId: 'text', patch: { fontId: 'missing' } }])).toThrow(/字体引用/);
    expect(() => applyOperations(source, [
      { type: 'setTextStyle', elementId: 'text', patch: { fontSize: 0 } },
      { type: 'setTextStyle', elementId: 'text', patch: { fontSize: 24 } },
    ])).toThrow(/fontSize/);
    expect(source).toEqual(before);
  });
  it('owns caller operations before inspecting fields and never publishes partial changes', () => {
    const source = richScene(), before = clonePoster(source);
    const op: PosterOperationV4 = { type: 'setTextParagraph', elementId: 'text', patch: { align: 'center' } };
    const result = applyOperations(source, [op]); op.patch.align = 'right';
    expect(result.elements.text).toMatchObject({ paragraph: { align: 'center' } });
    const bad = { type: 'setTextParagraph', elementId: 'text', patch: { align: 'center', get runs() { return []; } } };
    expect(() => applyOperations(source, [bad as PosterOperationV4])).toThrow(/段落/);
    expect(source).toEqual(before);
  });
  it('keeps path frame edits explicit and rejects foreign geometry or nonnormal group blend', () => {
    const path: PathElementV4 = { ...elementBaseV4('路径', 100, 100), type: 'path', geometry: { kind: 'polyline', points: [0, 0, 100, 100], closed: false }, fill: 'transparent', stroke: '#112233', strokeWidth: 3, fillRule: 'nonzero', lineCap: 'round', lineJoin: 'round', miterLimit: 10 };
    const source = applyOperations(richScene(), [{ type: 'addElement', pageId: 'page-1', elementId: 'path', element: path }]);
    expect(applyOperations(source, [{ type: 'updateStyle', elementId: 'path', patch: { width: 200 } }]).elements.path).toMatchObject({ width: 200, geometry: path.geometry });
    const malformed = { type: 'setPathGeometry', elementId: 'path', geometry: { kind: 'polyline', points: [0, 0, 10], closed: false } };
    expect(() => applyOperations(source, [malformed as PosterOperationV4])).toThrow();
    const grouped = applyOperations(source, [{ type: 'groupElements', groupId: 'group', elementIds: ['text', 'path'] }]);
    expect(() => applyOperations(grouped, [{ type: 'updateStyle', elementId: 'group', patch: { blendMode: 'multiply' } }])).toThrow(/blendMode/);
    const locked = applyOperations(grouped, [{ type: 'setLocked', elementId: 'group', locked: true }]);
    expect(() => applyOperations(locked, [{ type: 'setTextStyle', elementId: 'text', patch: { underline: true } }])).toThrow(/父组合/);
  });
  it('maintains the document run limit during incremental leaf edits', () => {
    const source: PosterDraftSceneV4 = initialPosterScene(4);
    for (let i = 0; i < 32; i++) {
      const count = i === 0 ? 255 : 256, element = richText('X'.repeat(count));
      element.runs = Array.from({ length: count }, (_, n) => ({ start: n, end: n + 1, style: { ...(n % 2 ? redStyle : blackStyle) } }));
      source.elements[`t${i}`] = element; source.pages['page-1']!.childIds.push(`t${i}`);
    }
    const normal = richScene(); source.fonts = normal.fonts; source.elements.empty = richText(''); source.pages['page-1']!.childIds.push('empty'); assertPosterScene(source);
    const atLimit = applyOperations(source, [{ type: 'replaceTextRange', elementId: 'empty', start: 0, end: 0, text: 'A' }]);
    expect(() => applyOperations(atLimit, [{ type: 'setBackground', pageId: 'page-1', background: '#ffffff' }, { type: 'replaceTextRange', elementId: 'empty', start: 1, end: 1, text: 'B', insertStyle: redStyle }])).toThrow(/分段总预算/);
    expect(atLimit.elements.empty).toMatchObject({ text: 'A' });
  });
});
