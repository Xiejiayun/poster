import { describe, expect, it } from 'vitest';
import { applyOperations, assertPosterScene, clonePoster, elementBaseV4, initialPosterScene, pathBounds, type PathElementV4, type TextElementV4 } from '@unidocs/doctype-poster';
import { blackStyle, redStyle, richScene, richText } from '../core/v4-test-support.js';
import { captureStyle, pasteStyle, recolorPage } from '../../packages/view-poster/src/design-actions.js';
import { planPageResize, resizeElementBounds, worldFontSize } from '../../packages/view-poster/src/resize-plan.js';

describe('v4 style clipboard and palette', () => {
  it('copies complete grapheme style spans while retaining the target text, frame, paragraph and flow', () => {
    const source = richText('A\u0301B'); source.runs = [{ start: 0, end: 2, style: { ...blackStyle } }, { start: 2, end: 3, style: { ...redStyle, italic: true } }];
    source.defaultStyle = { ...blackStyle, fontSize: 41 }; source.blendMode = 'multiply';
    const target = richText('😀中'); target.paragraph = { align: 'right', verticalAlign: 'bottom', lineHeight: 2 };
    target.flow = { kind: 'arc', center: [150, 100], radius: 100, startAngle: 0, sweepAngle: Math.PI };
    const scene = applyOperations(initialPosterScene(4), [{ type: 'addElement', pageId: 'page-1', elementId: 'target', element: target }]), before = clonePoster(scene), copied = captureStyle(source);
    source.runs[1]!.style.fill = '#abcdef';
    const after = applyOperations(scene, pasteStyle(scene, ['target'], copied)), text = after.elements.target as TextElementV4;
    expect(text.text).toBe('😀中'); expect(text.runs).toEqual([{ start: 0, end: 2, style: blackStyle }, { start: 2, end: 3, style: { ...redStyle, italic: true } }]);
    expect(text.defaultStyle.fontSize).toBe(41); expect(text.blendMode).toBe('multiply');
    expect(text.paragraph).toEqual(target.paragraph); expect(text.flow).toEqual(target.flow); expect(text.transform).toEqual(target.transform);
    expect(scene).toEqual(before); expect('fontId' in text).toBe(false); assertPosterScene(after);
  });
  it('rejects incompatible mixed spans and legacy targets without changing a candidate', () => {
    const source = richText('AB'); source.runs = [{ start: 0, end: 1, style: blackStyle }, { start: 1, end: 2, style: redStyle }];
    const copied = captureStyle(source), scene = richScene('XYZ'), before = clonePoster(scene);
    expect(() => pasteStyle(scene, ['text'], copied)).toThrow(/grapheme/); expect(scene).toEqual(before);
    const empty = richScene(''); expect(() => pasteStyle(empty, ['text'], copied)).toThrow(/非空/);
    const legacy = initialPosterScene(3); legacy.elements.text = { name: '旧文字', width: 100, height: 100, transform: [1, 0, 0, 1, 0, 0], locked: false, hidden: false, opacity: 1, type: 'text', text: 'AB', fontId: 'noto-regular', fontSize: 24, fill: '#112233', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' }; legacy.pages['page-1'].childIds = ['text'];
    expect(() => pasteStyle(legacy, ['text'], copied)).toThrow(/文档版本/);
  });
  it('uses the real empty text default as one reusable style and preserves every target character', () => {
    const source = richText(''); source.defaultStyle = { ...redStyle, fontSize: 52, underline: true };
    const scene = richScene('A\u0301😀 中文'), after = applyOperations(scene, pasteStyle(scene, ['text'], captureStyle(source)));
    const text = after.elements.text as TextElementV4;
    expect(text.text).toBe('A\u0301😀 中文'); expect(text.runs).toEqual([{ start: 0, end: text.text.length, style: source.defaultStyle }]); expect(text.defaultStyle).toEqual(source.defaultStyle);
    const empty = richScene(''), emptyAfter = applyOperations(empty, pasteStyle(empty, ['text'], captureStyle(source))).elements.text as TextElementV4;
    expect(emptyAfter.runs).toEqual([]); expect(emptyAfter.defaultStyle).toEqual(source.defaultStyle);
  });
  it('copies path paints and stroke behavior without copying geometry or the frame', () => {
    const path: PathElementV4 = { ...elementBaseV4('Path', 300, 100), type: 'path', geometry: { kind: 'polyline', points: [0, 0, 300, 100], closed: false }, fill: 'transparent', stroke: '#112233', strokeWidth: 3, fillRule: 'nonzero', lineCap: 'butt', lineJoin: 'miter', miterLimit: 10 };
    const source = { ...clonePoster(path), lineCap: 'round' as const, lineJoin: 'bevel' as const, blendMode: 'screen' as const, fill: { kind: 'linear' as const, from: [0, 0] as [number, number], to: [1, 1] as [number, number], stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#ffffff' }] } };
    const scene = applyOperations(initialPosterScene(4), [{ type: 'addElement', pageId: 'page-1', elementId: 'path', element: path }]);
    const after = applyOperations(scene, pasteStyle(scene, ['path'], captureStyle(source))).elements.path as PathElementV4;
    expect(after.geometry).toEqual(path.geometry); expect(after.width).toBe(path.width); expect(after.lineCap).toBe('round'); expect(after.lineJoin).toBe('bevel'); expect(after.fill).toEqual(source.fill); expect(after.blendMode).toBe('screen');
  });
  it('recolors all rich spans and the empty-input default, preserving hidden and locked content', () => {
    let scene = richScene('AB'); (scene.elements.text as TextElementV4).runs = [{ start: 0, end: 1, style: blackStyle }, { start: 1, end: 2, style: { ...redStyle, underline: true } }];
    scene = applyOperations(scene, [{ type: 'addElement', pageId: 'page-1', elementId: 'locked', element: { ...richText('Keep'), locked: true } }]);
    const before = clonePoster(scene), result = recolorPage(scene, 'page-1', ['#ffffff', '#987654', '#aabbcc']), text = result.elements.text as TextElementV4;
    expect(text.defaultStyle.fill).toBe('#aabbcc'); expect(text.runs.every(run => run.style.fill === '#aabbcc')).toBe(true); expect(text.runs[1]!.style.underline).toBe(true);
    expect(result.elements.locked).toEqual(scene.elements.locked); expect(scene).toEqual(before); assertPosterScene(result);
  });
});

describe('v4 adaptive resize planning', () => {
  it('uses the smallest actual run size while keeping default and run metrics unchanged', () => {
    const scene = richScene('AB'), text = scene.elements.text as TextElementV4;
    text.defaultStyle.fontSize = 1; text.runs = [{ start: 0, end: 1, style: { ...blackStyle, fontSize: 40 } }, { start: 1, end: 2, style: { ...redStyle, fontSize: 10 } }];
    text.transform = [2, 0, 0, 2, 20, 20]; const before = clonePoster(scene);
    expect(worldFontSize(scene, 'text')).toBe(20);
    const plan = planPageResize(scene, { pageIds: ['page-1'], width: 540, height: 720, mode: 'adaptive', minimumWorldFontSize: { title: 48, body: 16 } });
    expect(worldFontSize(plan.scene, 'text')).toBeCloseTo(16); expect((plan.scene.elements.text as TextElementV4).runs).toEqual(text.runs); expect((plan.scene.elements.text as TextElementV4).defaultStyle).toEqual(text.defaultStyle); expect(scene).toEqual(before);
    const empty = richScene(''); (empty.elements.text as TextElementV4).defaultStyle.fontSize = 7; expect(worldFontSize(empty, 'text')).toBe(7);
  });
  it('preserves arc geometry through one uniform object transform and reports inapplicable box anchors', () => {
    const scene = richScene('Arc'), text = scene.elements.text as TextElementV4;
    text.flow = { kind: 'arc', center: [140, 50], radius: 150, startAngle: 0, sweepAngle: Math.PI }; text.transform = [1, 0, 0, 1, 80, 90];
    const plan = planPageResize(scene, { pageIds: ['page-1'], width: 540, height: 720, mode: 'adaptive', elements: { text: { x: { anchor: 'start', start: 0 } } } });
    const resized = plan.scene.elements.text as TextElementV4;
    expect(resized.flow).toEqual(text.flow); expect(resized.width).toBe(text.width); expect(resized.height).toBe(text.height); expect(resized.transform).toEqual([.5, 0, 0, .5, 40, 45]);
    expect(plan.findings.some(finding => finding.code === 'whole-object')).toBe(true); assertPosterScene(plan.scene);
  });
  it('uses transformed Bezier extrema rather than the stale path frame', () => {
    const path: PathElementV4 = { ...elementBaseV4('Curve', 1, 1, 20, 30), type: 'path', geometry: { kind: 'bezier', subpaths: [{ closed: false, nodes: [{ anchor: [0, 0], out: [0, 100], mode: 'corner' }, { anchor: [100, 0], in: [100, 100], mode: 'corner' }] }] }, fill: 'transparent', stroke: '#000000', strokeWidth: 1, fillRule: 'nonzero', lineCap: 'butt', lineJoin: 'miter', miterLimit: 10 };
    const scene = applyOperations(initialPosterScene(4), [{ type: 'addElement', pageId: 'page-1', elementId: 'path', element: path }]);
    expect(resizeElementBounds(scene, 'path')).toEqual(pathBounds(path.geometry, path.transform)); expect(resizeElementBounds(scene, 'path')).toEqual({ x: 20, y: 30, width: 100, height: 75 });
    const plan = planPageResize(scene, { pageIds: ['page-1'], width: 540, height: 720, mode: 'adaptive' });
    expect((plan.scene.elements.path as PathElementV4).geometry).toEqual(path.geometry); expect(resizeElementBounds(plan.scene, 'path')).toEqual({ x: 10, y: 15, width: 50, height: 37.5 });
  });
});
