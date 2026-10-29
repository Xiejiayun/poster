import { describe, expect, it } from 'vitest';
import { initialPosterScene, type PosterDraftSceneV4, type ShapeElementV4, type TextLayout } from '@unidocs/doctype-poster';
import { createPdfWorkBudget, PdfCapacityError } from '../../packages/view-poster/src/pdf-budget.js';
import { appendPdfVectorPrimitive, buildPdfPrimitives, pdfPaintSupported, type PdfControl } from '../../packages/view-poster/src/pdf-render.js';
import { normalizePdfSettings, pagePrintGeometry } from '../../packages/view-poster/src/print-settings.js';
import { createPdfWriter, DEFAULT_PDF_WRITER_LIMITS } from '../../packages/view-poster/src/pdf-writer.js';
import type { PageResourceLease } from '../../packages/view-poster/src/page-resources.js';

const box = (extra: Partial<ShapeElementV4> = {}): ShapeElementV4 => ({ type: 'shape', name: 'box', transform: [1, 0, 0, 1, 20, 30],
  width: 40, height: 20, hidden: false, locked: false, opacity: 1, blendMode: 'normal', kind: 'rect', cornerRadius: 0, fill: '#ff0000', stroke: 'transparent', strokeWidth: 0, ...extra });
function fixture() {
  const scene = initialPosterScene(4); scene.elements = {}; scene.pages['page-1'].childIds = []; scene.pages['page-1'].background = 'transparent'; return scene;
}
function prepare(scene: PosterDraftSceneV4, layouts = new Map<string, TextLayout>()) {
  const budget = createPdfWorkBudget(), control: PdfControl = { budget, signal: new AbortController().signal, yieldToEvents: async () => {} };
  const geometry = pagePrintGeometry(scene, 'page-1', normalizePdfSettings());
  const resources: PageResourceLease = { key: 'fixture', pageId: 'page-1', visibleElementIds: new Set(Object.keys(scene.elements)), textLayouts: layouts,
    images: new Map(), imageSources: new Map(), fontIds: new Set(), readyVersion: 0, release() {} };
  return { ...buildPdfPrimitives(scene, 'page-1', resources, geometry, control), geometry, control, budget };
}

describe('M5 actual source-graphic plan', () => {
  it.each([false, true])('preserves writer capacity errors for checkpoint rollover when buffered=%s', async buffered => {
    const scene = fixture(); scene.elements.box = box(buffered ? { opacity: .5, stroke: '#000000', strokeWidth: 4 } : {});
    scene.pages['page-1'].childIds = ['box'];
    const plan = prepare(scene), writer = createPdfWriter({ ...DEFAULT_PDF_WRITER_LIMITS, maxObjects: 2 }, plan.budget, plan.control.yieldToEvents);
    try {
      expect(plan.primitives[0].buffered).toBe(buffered);
      const page = writer.beginPage(plan.geometry);
      await expect(appendPdfVectorPrimitive(plan.primitives[0], page, page, plan.control)).rejects.toBeInstanceOf(PdfCapacityError);
    } finally { plan.release(); writer.dispose(); }
    expect(plan.budget.usedBytes).toBe(0);
  });

  it('keeps ordinary scene-group opacity per primitive and uses a Form only for the actual buffered source', async () => {
    const scene = fixture();
    scene.elements = {
      parent: { type: 'group', name: 'parent', transform: [-1, 0, 0, 2, 300, 10], width: 100, height: 100, hidden: false, locked: false, opacity: .5, blendMode: 'normal', childIds: ['plain', 'buffered'] },
      plain: box(), buffered: box({ stroke: '#000000', strokeWidth: 4 }),
    };
    scene.pages['page-1'].childIds = ['parent'];
    const plan = prepare(scene), writer = createPdfWriter(DEFAULT_PDF_WRITER_LIMITS, plan.budget, plan.control.yieldToEvents);
    try {
      expect(plan.primitives).toHaveLength(2);
      expect(plan.primitives.map(p => p.buffered)).toEqual([false, true]);
      expect(plan.primitives.map(p => p.opacity)).toEqual([.5, .5]);
      // Konva reconstructs reflections through rotation, retaining sin(pi) noise.
      plan.primitives[0].transform.forEach((value, index) => expect(value).toBeCloseTo([-1, 0, 0, 2, 280, 70][index], 12));
      const page = writer.beginPage(plan.geometry);
      for (const primitive of plan.primitives) await appendPdfVectorPrimitive(primitive, page, page, plan.control);
      page.end(); const file = writer.finish();
      try {
        const pdf = new TextDecoder().decode(file.bytes);
        expect(pdf.match(/\/Subtype \/Form/g)).toHaveLength(1);
        expect(pdf).not.toContain('/Subtype /Image');
      } finally { file.release(); }
    } finally { plan.release(); writer.dispose(); }
    expect(plan.budget.usedBytes).toBe(0);
  });

  it('uses editable path ink beyond its nominal frame and conservative miter extent', () => {
    const scene = fixture();
    scene.elements.path = { ...box(), type: 'path', width: 5, height: 5, geometry: { kind: 'polyline', points: [-20, -30, 200, 300], closed: false },
      fill: 'transparent', stroke: '#ff0000', strokeWidth: 4, fillRule: 'evenodd', lineCap: 'square', lineJoin: 'miter', miterLimit: 10 };
    scene.pages['page-1'].childIds = ['path'];
    const plan = prepare(scene);
    try {
      expect(plan.primitives[0].inkLocal).toEqual({ x: -40, y: -50, width: 260, height: 370 });
      expect(plan.primitives[0].inkPage).toEqual({ x: -20, y: -20, width: 260, height: 370 });
      expect(plan.primitives[0].paths[0].fillRule).toBe('evenodd');
    } finally { plan.release(); }
  });

  it('keeps text foreground and padded background independent, using actual layout ink', () => {
    const scene = fixture(), style = { fontId: 'noto-regular', fontSize: 20, fill: '#ff0000', letterSpacing: 0, italic: false, underline: false, strikethrough: false };
    scene.elements.text = { type: 'text', name: 'text', transform: [1, 0, 0, 1, 50, 80], width: 60, height: 20, opacity: .5, hidden: false, locked: false, blendMode: 'normal',
      text: 'a', defaultStyle: style, runs: [{ start: 0, end: 1, style }], paragraph: { align: 'left', verticalAlign: 'top', lineHeight: 1 }, flow: { kind: 'box' },
      outline: { color: '#000000', width: 2 }, background: { color: '#fff000', padding: 8, cornerRadius: 4 } };
    scene.pages['page-1'].childIds = ['text'];
    const layout: TextLayout = { engineVersion: 'fixture', inputDigest: 'fixture', paths: [{ runIndex: 0, commands: [{ type: 'M', values: [-10, -5] }, { type: 'L', values: [90, 40] }] }],
      inkBounds: { x: -10, y: -5, width: 100, height: 45 }, logicalBounds: { x: 0, y: 0, width: 60, height: 20 }, glyphs: [], groups: [], lines: [], diagnostics: [] };
    const plan = prepare(scene, new Map([['text', layout]]));
    try {
      expect(plan.primitives).toHaveLength(2);
      expect(plan.primitives[0].inkPage).toEqual({ x: 42, y: 72, width: 76, height: 36 });
      expect(plan.primitives[0].buffered).toBe(false);
      expect(plan.primitives[1].inkLocal).toEqual({ x: -12, y: -7, width: 104, height: 49 });
      expect(plan.primitives[1].buffered).toBe(true);
      expect(plan.primitives[1].paths[0].commands).toBe(layout.paths[0].commands);
      expect(plan.primitives[1].paths[0].order).toBe('stroke-fill');
    } finally { plan.release(); }
  });

  it('classifies alpha and repeated stops as final-scene regions without changing the paints', () => {
    expect(pdfPaintSupported('#ff000080')).toBe(true);
    const gradient = { kind: 'linear' as const, from: [0, 0] as [number, number], to: [1, 0] as [number, number], stops: [{ offset: .2, color: '#ff0000' }, { offset: .8, color: '#00ff00' }] };
    expect(pdfPaintSupported(gradient)).toBe(true);
    expect(pdfPaintSupported(gradient, true)).toBe(false);
    expect(pdfPaintSupported({ ...gradient, stops: [{ offset: .5, color: '#ff0000' }, { offset: .5, color: '#00ff00' }] })).toBe(false);
    const scene = fixture(); scene.elements.shape = box({ fill: { ...gradient, stops: [{ offset: 0, color: '#ff000000' }, { offset: 1, color: '#00ff00' }] } }); scene.pages['page-1'].childIds = ['shape'];
    const plan = prepare(scene);
    try { expect(plan.primitives[0].reasons).toEqual(['unsupported-gradient']); expect(plan.primitives[0].paths[0].fill).toBe(scene.elements.shape.fill); }
    finally { plan.release(); }
  });
});
