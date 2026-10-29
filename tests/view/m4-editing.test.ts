import { describe, expect, it } from 'vitest';
import { applyOperations, assertPosterScene, elementBase, initialPosterScene, migratePosterElementToV4, pathCommands, type TextElementV4 } from '../../packages/doctype-poster/src/index.js';
import { RichTextEditSession } from '../../packages/view-poster/src/rich-text-edit-session.js';
import { BezierEditSession, moveBezierPoint } from '../../packages/view-poster/src/bezier-edit-session.js';
import { parseSvgPath, parseSvgTransform } from '../../packages/view-poster/src/svg-path-import.js';
import { resizedElementStyle } from '../../packages/view-poster/src/geometry.js';
import { PosterSession } from '../../packages/view-poster/src/session.js';
import { insertEditableChart, insertEditableTable, insertImageGrid } from '../../packages/view-poster/src/editor-widgets.js';
import { createBulkPages } from '../../packages/view-poster/src/bulk-create.js';

const text = (value = 'office中文'): TextElementV4 => migratePosterElementToV4({ ...elementBase('文字', 400, 100, 0, 0), type: 'text', text: value, fontId: 'noto-regular', fontSize: 24, fill: '#112233', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' }) as TextElementV4;
const selection = (start: number, end = start) => ({ start, end, direction: 'none' as const });

describe('local rich text transaction', () => {
  it('marks completed placeholder text as filled without changing the source element', () => {
    const original = text('日期待填写'); original.slot = { key: 'date', label: '日期', state: 'placeholder' };
    const edit = new RichTextEditSession(original); edit.input('11 月 8 日', selection(8));
    expect(edit.commit().slot).toEqual({ key: 'date', label: '日期', state: 'filled' });
    expect(original.slot.state).toBe('placeholder'); expect(original.text).toBe('日期待填写');
  });
  it('preserves a placeholder for style-only edits, cancelled composition and a restored original string', () => {
    const original = text('日期待填写'); original.slot = { key: 'date', label: '日期', state: 'placeholder' };
    const style = new RichTextEditSession(original); style.style({ fill: '#abcdef' }, 'whole');
    expect(style.commit().slot).toEqual(original.slot);
    const restored = new RichTextEditSession(original); restored.input('新日期', selection(3)); restored.input(original.text, selection(original.text.length));
    expect(restored.commit()).toEqual(original);
    const composition = new RichTextEditSession(original); composition.startComposition(); composition.input('日期中', selection(3));
    expect(() => composition.commit()).toThrow(/输入法/); expect(composition.element.slot).toEqual(original.slot);
    composition.endComposition(original.text, selection(original.text.length)); expect(composition.commit()).toEqual(original);
  });
  it('commits completed IME placeholder text and restores its state with one Undo and Redo', () => {
    const original = text('日期待填写'); original.slot = { key: 'date', label: '日期', state: 'placeholder' };
    const scene = applyOperations(initialPosterScene(4), [{ type: 'addElement', pageId: 'page-1', elementId: 'text', element: original }]);
    const session = new PosterSession({ scene, host: { setLocalDraft: async () => ({}) } as never, baseVersionIdx: 0 });
    try {
      const edit = new RichTextEditSession(original); edit.startComposition(); edit.input('十一月', selection(3));
      expect(session.scene).toEqual(scene); edit.endComposition('十一月八日', selection(5));
      session.replace({ ...scene, elements: { ...scene.elements, text: edit.commit() } });
      expect(session.scene.elements.text.slot?.state).toBe('filled'); expect(session.scene.elements.text).toMatchObject({ text: '十一月八日' });
      session.undo(); expect(session.scene).toEqual(scene); expect(session.canUndo).toBe(false);
      session.redo(); expect(session.scene.elements.text.slot?.state).toBe('filled'); expect(session.canRedo).toBe(false);
    } finally { session.dispose(); }
  });
  it('holds incomplete IME input locally and commits the completed replacement once', () => {
    const original = text('Hello'), edit = new RichTextEditSession(original);
    edit.select(selection(5)); edit.startComposition(); edit.input('Hello\ud83d', selection(6));
    expect(edit.value).toBe('Hello\ud83d'); expect(edit.element).toEqual(original); expect(() => edit.commit()).toThrow(/输入法/);
    edit.endComposition('Hello中文', selection(7)); expect(edit.commit().text).toBe('Hello中文'); expect(original.text).toBe('Hello');
  });
  it('keeps collapsed selection styling for future typing without mutating existing runs', () => {
    const original = text('AB'), edit = new RichTextEditSession(original); edit.select(selection(1));
    edit.style({ fill: '#ff0000' }, 'selection'); edit.select(selection(1)); edit.style({ underline: true }, 'selection');
    expect(edit.element).toEqual(original); edit.input('AXB', selection(2));
    expect(edit.element.runs.map(run => [run.start, run.end, run.style.fill, run.style.underline])).toEqual([[0, 1, '#112233', false], [1, 2, '#ff0000', true], [2, 3, '#112233', false]]);
  });
  it('expands a styling range to fixed grapheme boundaries while retaining UTF-16 selection', () => {
    const edit = new RichTextEditSession(text('Ae\u0301B')); edit.select(selection(2, 3)); edit.style({ italic: true }, 'selection');
    expect(edit.selection).toEqual(selection(1, 3)); expect(edit.element.runs[1]).toMatchObject({ start: 1, end: 3, style: { italic: true } });
  });
  it('distinguishes selected runs, whole-frame style, and default style', () => {
    const edit = new RichTextEditSession(text()); edit.select(selection(1, 4)); edit.style({ fontSize: 40 }, 'selection');
    expect(edit.element.defaultStyle.fontSize).toBe(24); expect(edit.element.runs).toHaveLength(3);
    edit.style({ fill: '#abcdef' }, 'whole'); expect(edit.element.runs.every(run => run.style.fill === '#abcdef')).toBe(true); expect(edit.element.defaultStyle.fill).toBe('#abcdef');
  });
  it('publishes the finished local edit as a single session Undo', () => {
    const original = text(), scene = applyOperations(initialPosterScene(4), [{ type: 'addElement', pageId: 'page-1', elementId: 'text', element: original }]);
    const session = new PosterSession({ scene, host: { setLocalDraft: async () => ({}) } as never, baseVersionIdx: 0 });
    const edit = new RichTextEditSession(original); edit.select(selection(0, 6)); edit.style({ fontSize: 30 }, 'selection'); edit.input('OFFICE中文', selection(6));
    session.replace({ ...scene, elements: { ...scene.elements, text: edit.commit() } }); expect(session.canUndo).toBe(true); session.undo(); expect(session.scene).toEqual(scene); expect(session.canUndo).toBe(false); session.dispose();
  });
  it('scales all rich metrics and arc geometry together without a second world scale', () => {
    const element = text(); element.flow = { kind: 'arc', center: [100, 100], radius: 90, startAngle: 0, sweepAngle: Math.PI };
    element.runs[0].style.fontSize = 36;
    const resized = resizedElementStyle(element, 2, 2, { anchor: 'bottom-right', scaleText: true });
    expect(resized.richText?.defaultStyle.fontSize).toBe(48); expect(resized.richText?.runs[0].style.fontSize).toBe(72); expect(resized.richText?.flow).toMatchObject({ center: [200, 200], radius: 180 });
    expect(resized.scaleX).toBe(1); expect(resized.scaleY).toBe(1);
  });
});

describe('editable SVG path grammar and Bezier editing', () => {
  it('converts Q and reflected T to mathematically exact cubic handles', () => {
    const commands = pathCommands(parseSvgPath('M0 0 Q30 60 60 0 T120 0'));
    expect(commands).toEqual([{ type: 'M', values: [0, 0] }, { type: 'C', values: [20, 40, 40, 40, 60, 0] }, { type: 'C', values: [80, -40, 100, -40, 120, 0] }]);
  });
  it('supports relative commands and cubic reflection without retaining source strings', () => {
    const geometry = parseSvgPath('m10 10 c10 0 20 20 30 20 s20 -20 30 -20 l0 20 h-60 z');
    expect(geometry.kind).toBe('bezier'); expect(pathCommands(geometry).find((_, i) => i === 2)).toEqual({ type: 'C', values: [50, 30, 60, 10, 70, 10] });
    expect(JSON.stringify(geometry)).not.toContain('m10');
  });
  it.each(['M0 0 A10 10 0 0 0 20 20', 'M0 0 L1', 'M0 0 L1 2 garbage', 'L0 0', 'M0 0 LInfinity 0', 'M0 0 L1 1,', 'M0 0 L1 1;', 'M,0 0 L1 1', 'M0 0 L,1 1'])('rejects unsupported or partially consumed input %s', value => {
    expect(() => parseSvgPath(value)).toThrow();
  });
  it('composes affine transforms in SVG order and rejects unknown transforms', () => {
    expect(parseSvgTransform('translate(10 20) scale(2)')).toEqual([2, 0, 0, 2, 10, 20]); expect(() => parseSvgTransform('scale(0)')).toThrow(); expect(() => parseSvgTransform('matrix3d(1)')).toThrow();
    for (const invalid of ['translate(,1)', 'translate(1,,2)', 'translate(1,)', 'translate(1),']) expect(() => parseSvgTransform(invalid)).toThrow();
  });
  it('moves an anchor and its handles as a unit and preserves symmetric coupling', () => {
    const geometry = { kind: 'bezier' as const, subpaths: [{ closed: false, nodes: [{ anchor: [10, 10] as [number, number], in: [5, 10] as [number, number], out: [15, 10] as [number, number], mode: 'symmetric' as const }, { anchor: [30, 20] as [number, number], mode: 'corner' as const }] }] };
    const moved = moveBezierPoint(geometry, 0, 0, 'anchor', [20, 30]); expect(moved.subpaths[0].nodes[0]).toMatchObject({ anchor: [20, 30], in: [15, 30], out: [25, 30] });
    const handle = moveBezierPoint(moved, 0, 0, 'out', [20, 40]); expect(handle.subpaths[0].nodes[0]).toMatchObject({ in: [20, 20], out: [20, 40], mode: 'symmetric' }); expect(geometry.subpaths[0].nodes[0].anchor).toEqual([10, 10]);
  });
  it('splits a curve in a local edit and leaves the original unchanged on cancel', () => {
    const geometry = parseSvgPath('M0 0 C0 100 100 100 100 0'), before = structuredClone(geometry), edit = new BezierEditSession(geometry);
    edit.split(0, 0); expect(edit.geometry.subpaths[0].nodes[1].anchor).toEqual([50, 75]); expect(geometry).toEqual(before); expect(edit.finish()).toEqual(edit.geometry);
  });
});

describe('v4 existing creation entry points', () => {
  it('creates editable rich text and v4 image placeholders from every widget factory', () => {
    const source = initialPosterScene(4);
    for (const { scene } of [insertEditableChart(source, 'page-1', [{ label: '实际数据', value: 42 }]), insertEditableTable(source, 'page-1', [['标题', '数值'], ['实际数据', '42']]), insertImageGrid(source, 'page-1')]) {
      assertPosterScene(scene); expect(scene.schemaVersion).toBe(4);
      for (const element of Object.values(scene.elements)) {
        expect(element).toHaveProperty('blendMode', 'normal');
        if (element.type === 'text') { expect(element).toHaveProperty('defaultStyle'); expect(element).not.toHaveProperty('fontId'); }
      }
    }
    expect(source.elements).toEqual({});
  });
  it('replaces bulk-bound text as valid runs while retaining each page frame, flow and source', () => {
    const value = text('Title'); value.flow = { kind: 'arc', center: [200, 80], radius: 170, startAngle: -Math.PI, sweepAngle: Math.PI };
    const source = applyOperations(initialPosterScene(4), [{ type: 'addElement', pageId: 'page-1', elementId: 'title', element: value }]), before = structuredClone(source);
    const result = createBulkPages(source, 'page-1', { headers: ['标题'], rows: [['甲乙'], ['']] }, [{ elementId: 'title', column: 0 }]);
    assertPosterScene(result.scene); expect(source).toEqual(before);
    const targets = result.pageIds.map(id => result.scene.elements[result.scene.pages[id].childIds[0]] as TextElementV4);
    expect(targets.map(e => e.text)).toEqual(['甲乙', '']); expect(targets[0].runs).toEqual([{ start: 0, end: 2, style: value.defaultStyle }]); expect(targets[1].runs).toEqual([]);
    for (const element of targets) { expect(element.flow).toEqual(value.flow); expect(element.defaultStyle).toEqual(value.defaultStyle); }
  });
});
