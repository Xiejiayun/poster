import { describe, expect, it, vi } from 'vitest';
import {
  applyOperations, BUILTIN_FONTS, POSTER_TEMPLATES, assertPosterScene, checkPosterDocument, clonePoster,
  createPosterDocumentType, createPosterPage, elementBase, identityTransform, initialPosterSnapshot, instantiateTemplate,
  type LegacyPosterDraftScene as PosterDraftScene, type LegacyPosterElement as PosterElement, type LegacyTextElement as TextElement, type Transform,
} from '../../packages/doctype-poster/src/index.js';

function text(value: string, patch: Partial<TextElement> = {}): TextElement {
  return { ...elementBase('标题', 1000, 30), type: 'text', text: value, fontId: 'noto-regular',
    fontSize: 20, fill: '#123456', lineHeight: 1, letterSpacing: 0, align: 'left', verticalAlign: 'top', ...patch };
}
function sceneWith(element: PosterElement): PosterDraftScene {
  const scene = initialPosterSnapshot(3);
  scene.fonts = { 'noto-regular': { ...BUILTIN_FONTS['noto-regular'] } };
  scene.elements.target = element; scene.pages['page-1'].childIds = ['target'];
  return scene;
}
function textFindings(element: TextElement) {
  return checkPosterDocument(sceneWith(element)).filter(finding => finding.code === 'text-capacity-estimate');
}
function rect(transform: Transform = identityTransform()): PosterElement {
  return { ...elementBase('色块', 20, 10), transform, type: 'shape', kind: 'rect', fill: '#123456', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
}
function smallScene(element: PosterElement): PosterDraftScene {
  return applyOperations(sceneWith(element), [{ type: 'setPageSize', width: 100, height: 100 }]);
}
function wrap(scene: PosterDraftScene, id: string, transform = identityTransform(), properties: { hidden?: boolean; opacity?: number } = {}): void {
  const children = [...scene.pages['page-1'].childIds];
  scene.elements[id] = { ...elementBase(id, 500, 500), ...properties, transform, type: 'group', childIds: children };
  scene.pages['page-1'].childIds = [id];
}

describe('advisory text capacity diagnostics', () => {
  it.each(['\n', '\r\n', '\r'])('counts explicit %j newlines even in a very wide text box', newline => {
    expect(textFindings(text(['a', 'b', 'c', 'd'].join(newline)))).toEqual([
      expect.objectContaining({ code: 'text-capacity-estimate', elementId: 'target', pageId: 'page-1', estimate: true }),
    ]);
  });
  it('keeps empty and trailing lines and estimates wrapping separately for each line', () => {
    expect(textFindings(text('a\n\n', { height: 40 }))).toHaveLength(1);
    expect(textFindings(text('AB\nCD', { width: 40, height: 40 }))).toEqual([]);
    expect(textFindings(text('ABC\nD', { width: 40, height: 40 }))).toHaveLength(1);
    expect(textFindings(text('', { width: 1, height: 1 }))).toEqual([]);
  });
  it.each(['😀😀', '𠀀𠀀', 'e\u0301e\u0301', '👨‍👩‍👧‍👦👨‍👩‍👧‍👦'])('counts graphemes rather than UTF-16 units for %s', value => {
    expect(textFindings(text(value, { width: 40, height: 20 }))).toEqual([]);
    expect(textFindings(text(value, { width: 20, height: 20 }))).toHaveLength(1);
  });
  it('reports uncertainty for zero or negative estimated advances without hiding overflow', () => {
    for (const letterSpacing of [-20, -15]) {
      const findings = textFindings(text('abcdefgh', { fontSize: 15, letterSpacing }));
      expect(findings).toHaveLength(1); expect(findings[0].estimate).toBe(true);
      expect(findings[0].message).toContain('无法可靠估算');
    }
  });
  it('allows ordinary negative spacing and omits the gap after the last estimated glyph', () => {
    expect(textFindings(text('AB', { width: 30, height: 20, letterSpacing: -10 }))).toEqual([]);
    expect(textFindings(text('ABC', { width: 30, height: 20, letterSpacing: -10 }))).toHaveLength(1);
    expect(textFindings(text('A', { width: 20, height: 20, letterSpacing: 200 }))).toEqual([]);
    expect(textFindings(text('AB', { width: 20, height: 20, letterSpacing: 200 }))).toHaveLength(1);
    expect(textFindings(text('A', { width: 10, height: 20 }))).toHaveLength(1);
    expect(textFindings(text('A', { width: 20, height: 10 }))).toHaveLength(1);
  });
});

describe('page geometry and visibility diagnostics', () => {
  it.each([{ hidden: true }, { opacity: 0 }])('ignores directly invisible elements: %j', properties => {
    const scene = sceneWith(text('a\nb\nc\nd', { ...properties, transform: identityTransform(-20), slot: { key: 'title', label: '标题', state: 'placeholder' } }));
    expect(checkPosterDocument(scene)).toEqual([]);
  });
  it.each([{ hidden: true }, { opacity: 0 }])('ignores all descendants of invisible ancestors: %j', properties => {
    const scene = sceneWith(text('a\nb\nc\nd', { transform: identityTransform(-20), slot: { key: 'title', label: '标题', state: 'placeholder' } }));
    wrap(scene, 'inner'); wrap(scene, 'outer', identityTransform(), properties);
    expect(checkPosterDocument(scene)).toEqual([]);
    Object.assign(scene.elements.outer, { hidden: false, opacity: 1 });
    expect(checkPosterDocument(scene).map(finding => finding.code)).toEqual(['placeholder', 'outside-page', 'text-capacity-estimate']);
  });
  it.each<Transform>([
    [0, 1, -1, 0, 10, 40],
    [-1, 0, 0, 1, 20, 0],
    [1, 0, 0, -1, 0, 10],
  ])('does not report transformed edges that exactly touch the page: %j', (...values) => {
    expect(checkPosterDocument(smallScene(rect(values as Transform)))).toEqual([]);
  });
  it.each<Transform>([
    [0, 1, -1, 0, 9, 40],
    [-1, 0, 0, 1, 19, 0],
    [1, 0, 0, -1, 0, 9],
    [1, 0, 0, 1, 81, 0],
    [1, 0, 0, 1, 0, 91],
  ])('reports transformed edges outside the page: %j', (...values) => {
    expect(checkPosterDocument(smallScene(rect(values as Transform)))).toEqual([
      expect.objectContaining({ code: 'outside-page', elementId: 'target', pageId: 'page-1', estimate: false }),
    ]);
  });
  it('composes ancestor rotation and child reflection and ignores stale group selection bounds', () => {
    const scene = smallScene(rect([-1, 0, 0, 1, 15, 0]));
    wrap(scene, 'rotated', [0, 1, -1, 0, 20, 30]); wrap(scene, 'outer');
    expect(checkPosterDocument(scene)).toEqual([]);
    scene.elements.rotated.transform = [0, 1, -1, 0, 9, 30];
    expect(checkPosterDocument(scene).map(finding => finding.elementId)).toEqual(['target']);
  });
  it('uses path vertices instead of assuming they fit their selection box', () => {
    const scene = smallScene({ ...elementBase('路径', 10, 10), type: 'path', points: [-5, 0, 10, 10], stroke: '#123456', strokeWidth: 1, fill: 'transparent', closed: false });
    expect(checkPosterDocument(scene)[0].code).toBe('outside-page');
    scene.elements.target = { ...elementBase('路径', 1000, 1000), type: 'path', points: [10, 10, 20, 20], stroke: '#123456', strokeWidth: 1, fill: 'transparent', closed: false };
    expect(checkPosterDocument(scene)).toEqual([]);
  });
  it('tolerates floating-point edge noise and does not claim to measure painted effects', () => {
    const scene = smallScene(rect(identityTransform(-1e-10)));
    scene.elements.target.shadow = { color: '#000000', blur: 20, offsetX: -50, offsetY: 0 };
    expect(checkPosterDocument(scene)).toEqual([]);
  });
  it('returns stable page locations in page order without changing a valid document', () => {
    const scene = sceneWith(text('a\nb\nc\nd'));
    scene.pages.second = createPosterPage(scene.schemaVersion, { name: '同名页面', background: '#ffffff', childIds: ['second-target'], size: scene.pageSize });
    scene.elements['second-target'] = rect(identityTransform(-1));
    scene.pageOrder = ['second', 'page-1'];
    const before = clonePoster(scene), findings = checkPosterDocument(scene);
    expect(findings.map(({ pageId, elementId }) => ({ pageId, elementId }))).toEqual([
      { pageId: 'second', elementId: 'second-target' }, { pageId: 'page-1', elementId: 'target' },
    ]);
    expect(scene).toEqual(before); assertPosterScene(scene);
  });
  it('keeps every existing template valid and unchanged even when intentional crop edges have findings', () => {
    for (const template of POSTER_TEMPLATES) {
      const scene = instantiateTemplate(template.id, 3), before = clonePoster(scene);
      const findings = checkPosterDocument(scene);
      expect(findings.every(finding => scene.pages[finding.pageId] && scene.elements[finding.elementId])).toBe(true);
      expect(scene).toEqual(before); assertPosterScene(scene);
    }
  });
});

describe('Agent check precision', () => {
  it('returns actionable page locations and distinguishes structural checks from rendered verification', async () => {
    const context = { makeSBlob: vi.fn(), openSBlob: vi.fn() };
    const document = createPosterDocumentType(context, 3);
    const result = await document.query({ kind: 'check_document' }, sceneWith(text('a\nb\nc\nd')) as ReturnType<typeof initialPosterSnapshot>);
    expect(result).toMatchObject({ findings: [expect.objectContaining({ elementId: 'target', pageId: 'page-1', estimate: true })] });
    expect(result).toHaveProperty('precision', expect.stringContaining('几何边界'));
    expect(result).toHaveProperty('precision', expect.stringContaining('浏览器预览'));
    expect(result).toHaveProperty('precision', expect.stringContaining('无告警不代表视觉验收通过'));
    expect(context.makeSBlob).not.toHaveBeenCalled(); expect(context.openSBlob).not.toHaveBeenCalled();
  });
});
