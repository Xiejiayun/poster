import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_FONTS, initialPosterScene, type LocalAssetBytes, type PosterDraftSceneV4, type ShapeElementV4, type TextLayout } from '@unidocs/doctype-poster';
import { createPdfWorkBudget } from '../../packages/view-poster/src/pdf-budget.js';
import { capturePdfInput } from '../../packages/view-poster/src/pdf-export-input.js';
import { mergePdfReplacements, pdfOpaqueSolidBackground, planPdfReplacements, preparePdfPage, type PdfControl, type PdfReplacementInk } from '../../packages/view-poster/src/pdf-render.js';
import { createPdfWriter, DEFAULT_PDF_WRITER_LIMITS } from '../../packages/view-poster/src/pdf-writer.js';
import { normalizePdfSettings, pagePrintGeometry } from '../../packages/view-poster/src/print-settings.js';
import * as resources from '../../packages/view-poster/src/page-resources.js';

const box = (extra: Partial<ShapeElementV4> = {}): ShapeElementV4 => ({ type: 'shape', name: 'box', transform: [1, 0, 0, 1, 20, 30],
  width: 40, height: 20, hidden: false, locked: false, opacity: 1, blendMode: 'normal', kind: 'rect', cornerRadius: 0, fill: '#ff0000', stroke: 'transparent', strokeWidth: 0, ...extra });
function fixture() {
  const scene = initialPosterScene(4); scene.elements = { box: box() }; scene.pages['page-1'].childIds = ['box']; scene.pages['page-1'].background = 'transparent'; return scene;
}
function capture(scene: PosterDraftSceneV4 = fixture(), bytes: LocalAssetBytes = {}) {
  const budget = createPdfWorkBudget(), controller = new AbortController();
  const settings = normalizePdfSettings(), control: PdfControl = { budget, signal: controller.signal, yieldToEvents: async () => {} };
  const input = capturePdfInput({ scene, bytes, pageIds: ['page-1'], title: 'fixture', settings }, budget);
  return { input, budget, control, controller, settings };
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject };
}
afterEach(() => vi.restoreAllMocks());

describe('M5 prepared PDF pages', () => {
  it('uses the real resource service and writer for vector pages without a canvas or image fallback', async () => {
    const scene = fixture(), before = JSON.stringify(scene), task = capture(scene);
    const page = await preparePdfPage(task.input, 'page-1', task.control);
    const writer = createPdfWriter(DEFAULT_PDF_WRITER_LIMITS, task.budget, task.control.yieldToEvents);
    try {
      expect(page.report.issues).toEqual([]); expect(page.report.replacements).toEqual([]); expect(page.report.textMode).toBe('none');
      expect(page.layoutDigest).toMatch(/^[a-f0-9]{64}$/); expect(Object.isFrozen(page.report.geometry)).toBe(true);
      await page.appendTo(writer, task.control); const file = writer.finish();
      try { const pdf = new TextDecoder().decode(file.bytes); expect(pdf).toContain('/Type /Page '); expect(pdf).not.toContain('/Subtype /Image'); }
      finally { file.release(); }
      expect(JSON.stringify(scene)).toBe(before);
      const repeated = await preparePdfPage(task.input, 'page-1', task.control);
      try { expect(repeated.layoutDigest).toBe(page.layoutDigest); expect(repeated.report).toEqual(page.report); }
      finally { repeated.release(); }
    } finally { page.release(); page.release(); writer.dispose(); task.input.release(); }
    expect(task.budget.usedBytes).toBe(0);
    await expect(page.appendTo(writer, task.control)).rejects.toThrow(/释放/);
  });

  it('admits a native-gradient replacement and reports its real local coverage', async () => {
    const scene = fixture(); scene.elements.box = box({ fill: { kind: 'linear', from: [0, 0], to: [1, 0],
      stops: [{ offset: .5, color: '#ff0000aa' }, { offset: .5, color: '#00ff0066' }] } });
    const task = capture(scene), page = await preparePdfPage(task.input, 'page-1', task.control);
    try {
      expect(page.report.replacements).toHaveLength(1); expect(page.report.replacements[0].sourceElementIds).toEqual(['box']);
      expect(page.report.rasterAreaFraction).toBeGreaterThan(0); expect(page.report.rasterAreaFraction).toBeLessThan(1);
      expect(page.report.issues.some(issue => issue.code === 'raster-region' && issue.severity === 'info')).toBe(true);
      expect(page.report.issues.filter(issue => issue.severity === 'error')).toEqual([]);
      // Real raster writing is exercised by the browser streaming/prepare suite.
    } finally { page.release(); task.input.release(); }
    expect(task.budget.usedBytes).toBe(0);
  });

  it('prepares a complete translucent backdrop and its overlap chain with real coverage', async () => {
    const scene = fixture(); scene.pageSize = scene.pages['page-1'].size = { width: 200, height: 160 };
    scene.elements = {
      tail: box({ transform: [1, 0, 0, 1, 108, 40], width: 40, height: 20, opacity: .7 }),
      backing: box({ transform: [1, 0, 0, 1, 10, 20], width: 100, height: 60, fill: '#3779c080' }),
      box: box({ transform: [1, 0, 0, 1, 40, 40], width: 20, height: 20, fill: { kind: 'linear', from: [0, 0], to: [1, 0],
        stops: [{ offset: 0, color: '#ff000000' }, { offset: 1, color: '#00ff0080' }] } }),
      separate: box({ transform: [1, 0, 0, 1, 160, 100], width: 10, height: 10 }),
    };
    scene.pages['page-1'].childIds = Object.keys(scene.elements);
    const task = capture(scene), page = await preparePdfPage(task.input, 'page-1', task.control);
    try {
      expect(page.report.replacements).toEqual([{ id: 'raster-1', rectLogicalPx: { x: 8, y: 18, width: 142, height: 64 },
        sourceElementIds: ['backing', 'box', 'tail'], reasons: ['unsupported-gradient'] }]);
      expect(page.report.rasterAreaFraction).toBe(142 * 64 / (200 * 160));
    } finally { page.release(); task.input.release(); }
    expect(task.budget.usedBytes).toBe(0);
  });

  it.each(['#12345680', { kind: 'linear' as const, from: [0, 0] as [number, number], to: [1, 0] as [number, number],
    stops: [{ offset: 0, color: '#123456' }, { offset: 1, color: '#abcdef' }] }])('reports a full-page replacement for a visible non-solid-opaque background: %j', async background => {
    const scene = fixture(); scene.pageSize = scene.pages['page-1'].size = { width: 200, height: 160 };
    scene.pages['page-1'].background = background;
    scene.elements.box = box({ fill: { kind: 'linear', from: [0, 0], to: [1, 0], stops: [{ offset: 0, color: '#ff000000' }, { offset: 1, color: '#00ff0080' }] } });
    const task = capture(scene), page = await preparePdfPage(task.input, 'page-1', task.control);
    try {
      expect(page.report.replacements).toHaveLength(1);
      expect(page.report.replacements[0].rectLogicalPx).toEqual({ x: 0, y: 0, width: 200, height: 160 });
      expect(page.report.replacements[0].sourceElementIds).toEqual(['$background', 'box']);
      expect(page.report.rasterAreaFraction).toBe(1);
      expect(page.report.issues.some(issue => issue.code === 'full-page-raster-region' && issue.severity === 'warning')).toBe(true);
    } finally { page.release(); task.input.release(); }
    expect(task.budget.usedBytes).toBe(0);
  });

  it.each(['#12345680', { kind: 'linear' as const, from: [0, 0] as [number, number], to: [1, 0] as [number, number],
    stops: [{ offset: 0, color: '#123456' }, { offset: 1, color: '#abcdef' }] }])('keeps a supported background entirely vector without another fallback: %j', async background => {
    const scene = fixture(); scene.pages['page-1'].background = background;
    const task = capture(scene), page = await preparePdfPage(task.input, 'page-1', task.control);
    const writer = createPdfWriter(DEFAULT_PDF_WRITER_LIMITS, task.budget, task.control.yieldToEvents);
    try {
      expect(page.report.replacements).toEqual([]); expect(page.report.rasterAreaFraction).toBe(0);
      await page.appendTo(writer, task.control); const file = writer.finish();
      try { expect(new TextDecoder().decode(file.bytes)).not.toContain('/Subtype /Image'); }
      finally { file.release(); }
    } finally { page.release(); writer.dispose(); task.input.release(); }
    expect(task.budget.usedBytes).toBe(0);
  });

  it('retains off-trim shadow casters and names intrinsically oversized sources', async () => {
    const scene = fixture(); scene.elements.box = box({ transform: [1, 0, 0, 1, -70, 30], shadow: { color: '#000000', blur: 0, offsetX: 80, offsetY: 0 } });
    let task = capture(scene), page = await preparePdfPage(task.input, 'page-1', task.control);
    try { expect(page.report.replacements[0].sourceElementIds).toEqual(['box']); expect(page.report.replacements[0].rectLogicalPx.x).toBe(0); }
    finally { page.release(); task.input.release(); }
    scene.elements.box = box({ width: 4000, height: 3000, shadow: { color: '#000000', blur: 0, offsetX: 10, offsetY: 0 } });
    task = capture(scene); page = await preparePdfPage(task.input, 'page-1', task.control);
    const writer = createPdfWriter(DEFAULT_PDF_WRITER_LIMITS, task.budget, task.control.yieldToEvents);
    try {
      expect(page.report.issues.some(issue => issue.code === 'budget' && /工作预算.*box/.test(issue.message))).toBe(true);
      const before = writer.finishedByteLength(); await expect(page.appendTo(writer, task.control)).rejects.toThrow(/工作预算.*box/);
      expect(writer.finishedByteLength()).toBe(before);
    } finally { page.release(); writer.dispose(); task.input.release(); }
    expect(task.budget.usedBytes).toBe(0);
  });

  it('reserves three declared font copies before entering the resource service, including failure cleanup', async () => {
    const scene = fixture(); scene.fontSources.unused = { byteLength: 4, digest: '0'.repeat(64), mediaType: 'font/ttf', embedding: { fsType: 0, policyVersion: 'poster-font-embedding/1' } };
    const task = capture(scene, { unused: new Uint8Array([1, 2, 3, 4]) }), gate = deferred<resources.PageResourceLease>();
    vi.spyOn(resources, 'acquirePageResources').mockImplementationOnce(() => { expect(task.budget.usedBytes).toBe(16); return gate.promise; });
    const pending = preparePdfPage(task.input, 'page-1', task.control); gate.reject(new Error('resource service failed'));
    await expect(pending).rejects.toThrow('resource service failed'); expect(task.budget.usedBytes).toBe(4);
    task.input.release(); expect(task.budget.usedBytes).toBe(0);
  });

  it('releases a resource lease that arrives after cancellation', async () => {
    const task = capture(), gate = deferred<resources.PageResourceLease>(), release = vi.fn();
    const lease = await resources.acquirePageResources(fixture(), {}, 'page-1');
    vi.spyOn(resources, 'acquirePageResources').mockReturnValueOnce(gate.promise);
    const pending = preparePdfPage(task.input, 'page-1', task.control); task.controller.abort();
    gate.resolve({ ...lease, release() { release(); lease.release(); } });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' }); expect(release).toHaveBeenCalledOnce();
    task.input.release(); expect(task.budget.usedBytes).toBe(0);
  });

  it('rejects concurrent append and defers lease disposal until an active append observes release', async () => {
    const task = capture(), lease = await resources.acquirePageResources(fixture(), {}, 'page-1'), release = vi.fn();
    vi.spyOn(resources, 'acquirePageResources').mockResolvedValueOnce({ ...lease, release() { release(); lease.release(); } });
    const page = await preparePdfPage(task.input, 'page-1', task.control), gate = deferred<void>(), entered = deferred<void>();
    const control: PdfControl = { ...task.control, async yieldToEvents() { entered.resolve(); await gate.promise; } };
    const writer = createPdfWriter(DEFAULT_PDF_WRITER_LIMITS, task.budget, control.yieldToEvents);
    const pending = page.appendTo(writer, control); await entered.promise;
    await expect(page.appendTo(writer, control)).rejects.toThrow(/正在渲染/);
    page.release(); expect(release).not.toHaveBeenCalled(); gate.resolve();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' }); expect(release).toHaveBeenCalledOnce();
    page.release(); expect(release).toHaveBeenCalledOnce(); writer.dispose(); task.input.release(); expect(task.budget.usedBytes).toBe(0);
  });

  it('uses actual layout diagnostics and engine identity instead of readyVersion', async () => {
    const scene = fixture(); scene.fonts['noto-regular'] = { ...BUILTIN_FONTS['noto-regular'], kind: 'builtin' };
    const style = { fontId: 'noto-regular', fontSize: 20, fill: '#ff0000', letterSpacing: 0, italic: false, underline: false, strikethrough: false };
    scene.elements.text = { type: 'text', name: 'text', transform: [1, 0, 0, 1, 0, 0], width: 60, height: 20, opacity: 1, hidden: false, locked: false, blendMode: 'normal',
      text: 'a', defaultStyle: style, runs: [{ start: 0, end: 1, style }], paragraph: { align: 'left', verticalAlign: 'top', lineHeight: 1 }, flow: { kind: 'box' } };
    scene.pages['page-1'].childIds.push('text');
    const layout: TextLayout = { engineVersion: 'test-engine-1', inputDigest: 'a'.repeat(64), paths: [], glyphs: [], groups: [], lines: [],
      logicalBounds: { x: 0, y: 0, width: 60, height: 20 }, inkBounds: { x: 0, y: 0, width: 0, height: 0 },
      diagnostics: [{ code: 'missing-glyph', severity: 'error', start: 0, end: 1, message: 'actual fixture diagnostic' }] };
    const task = capture(scene), makeLease = (version: number, entry = layout): resources.PageResourceLease => ({ key: 'injected-layout', pageId: 'page-1', images: new Map(), imageSources: new Map(),
      visibleElementIds: new Set(['box', 'text']), fontIds: new Set(['noto-regular']), readyVersion: version, textLayouts: new Map([['text', entry]]), release() {} });
    vi.spyOn(resources, 'acquirePageResources').mockResolvedValueOnce(makeLease(1)).mockResolvedValueOnce(makeLease(999)).mockResolvedValueOnce(makeLease(999, { ...layout, engineVersion: 'test-engine-2' }));
    const a = await preparePdfPage(task.input, 'page-1', task.control), b = await preparePdfPage(task.input, 'page-1', task.control), c = await preparePdfPage(task.input, 'page-1', task.control);
    try {
      expect(a.report.issues).toContainEqual({ severity: 'error', code: 'missing-glyph', pageId: 'page-1', elementIds: ['text'], message: 'text：actual fixture diagnostic' });
      expect(a.layoutDigest).toBe(b.layoutDigest); expect(a.layoutDigest).not.toBe(c.layoutDigest);
    } finally { a.release(); b.release(); c.release(); task.input.release(); }
    expect(task.budget.usedBytes).toBe(0);
  });

  it('merges outward-rounded and touching replacements and preserves source identities', () => {
    const geometry = pagePrintGeometry(fixture(), 'page-1', normalizePdfSettings());
    const merged = mergePdfReplacements([
      { elementId: 'first', rectLogicalPx: { x: 10.1, y: 20.1, width: 9.2, height: 10 }, reasons: ['shadow'] },
      { elementId: 'second', rectLogicalPx: { x: 20, y: 20, width: 5, height: 5 }, reasons: ['legacy-text'] },
      { elementId: 'outside', rectLogicalPx: { x: -20, y: 0, width: 10, height: 10 }, reasons: ['shadow'] },
    ], geometry);
    expect(merged).toEqual([{ id: 'raster-1', rectLogicalPx: { x: 10, y: 20, width: 15, height: 11 }, sourceElementIds: ['first', 'second'], reasons: ['legacy-text', 'shadow'] }]);
  });

  it('closes reverse-ordered overlap chains and revisits ink inside newly merged rectangular hulls', () => {
    const geometry = pagePrintGeometry(fixture(), 'page-1', normalizePdfSettings());
    const ink: PdfReplacementInk[] = [
      { elementId: 'hull-only', rectLogicalPx: { x: 35, y: 11, width: 5, height: 5 }, reasons: [] },
      { elementId: 'last-link', rectLogicalPx: { x: 88, y: 45, width: 10, height: 10 }, reasons: [] },
      { elementId: 'first-link', rectLogicalPx: { x: 79, y: 45, width: 10, height: 10 }, reasons: [] },
      { elementId: 'bridge', rectLogicalPx: { x: 19, y: 19, width: 52, height: 22 }, reasons: [] },
      { elementId: 'first', rectLogicalPx: { x: 10, y: 10, width: 10, height: 10 }, reasons: ['shadow'] },
      { elementId: 'second', rectLogicalPx: { x: 70, y: 40, width: 10, height: 10 }, reasons: ['unsupported-gradient'] },
      { elementId: 'separate', rectLogicalPx: { x: 110, y: 10, width: 10, height: 10 }, reasons: [] },
    ];
    const expected = [{ id: 'raster-1', rectLogicalPx: { x: 10, y: 10, width: 88, height: 45 },
      sourceElementIds: ['bridge', 'first', 'first-link', 'hull-only', 'last-link', 'second'], reasons: ['shadow', 'unsupported-gradient'] }];
    expect(planPdfReplacements(ink, geometry, 'transparent')).toEqual(expected);
    expect(planPdfReplacements([...ink].reverse(), geometry, 'transparent')).toEqual(expected);
  });

  it('closes individual leaves of one element and only clips their complete support at the page edge', () => {
    const geometry = pagePrintGeometry(fixture(), 'page-1', normalizePdfSettings());
    const ink: PdfReplacementInk[] = [
      { elementId: 'text', rectLogicalPx: { x: -40, y: 10, width: 55, height: 30 }, reasons: [] },
      { elementId: 'text', rectLogicalPx: { x: 14, y: 20, width: 40, height: 10 }, reasons: [] },
      { elementId: 'shadow', rectLogicalPx: { x: 5, y: 15, width: 5, height: 10 }, reasons: ['shadow'] },
      { elementId: 'off-trim', rectLogicalPx: { x: -50, y: 20, width: 10, height: 10 }, reasons: [] },
    ];
    expect(planPdfReplacements(ink, geometry, 'transparent')).toEqual([{ id: 'raster-1', rectLogicalPx: { x: 0, y: 10, width: 54, height: 30 },
      sourceElementIds: ['shadow', 'text'], reasons: ['shadow'] }]);
  });

  it('keeps opaque solid page paint out of local closure and keeps supported pages vector', () => {
    const geometry = pagePrintGeometry(fixture(), 'page-1', normalizePdfSettings());
    const ink: PdfReplacementInk[] = [
      { elementId: '$background', rectLogicalPx: geometry.contentClipLogicalPx, reasons: [] },
      { elementId: 'effect', rectLogicalPx: { x: 10, y: 20, width: 30, height: 40 }, reasons: ['shadow'] },
    ];
    for (const background of ['#123456', '#123456ff', 'transparent', '#12345600']) {
      const inputs = pdfOpaqueSolidBackground(background) ? ink : ink.slice(1);
      expect(planPdfReplacements(inputs, geometry, background)).toEqual([{ id: 'raster-1', rectLogicalPx: ink[1].rectLogicalPx,
        sourceElementIds: ['effect'], reasons: ['shadow'] }]);
    }
    expect(pdfOpaqueSolidBackground('#12345680')).toBe(false);
    const gradient = { kind: 'linear' as const, from: [0, 0] as [number, number], to: [1, 0] as [number, number],
      stops: [{ offset: 0, color: '#123456' }, { offset: 1, color: '#abcdef' }] };
    expect(pdfOpaqueSolidBackground(gradient)).toBe(false);
    expect(planPdfReplacements(ink.map(item => ({ ...item, reasons: [] })), geometry, gradient)).toEqual([]);
    expect(planPdfReplacements(ink.map(item => ({ ...item, reasons: [] })), geometry, '#12345680')).toEqual([]);
  });

  it('checks the final region count after supported bridges have joined the seeds', () => {
    const geometry = pagePrintGeometry(fixture(), 'page-1', normalizePdfSettings());
    const ink: PdfReplacementInk[] = Array.from({ length: 129 }, (_, index) => ({ elementId: `seed-${index}`, rectLogicalPx: { x: index * 3, y: 10, width: 1, height: 1 }, reasons: ['shadow'] }));
    expect(() => planPdfReplacements(ink, geometry, 'transparent')).toThrow(/128/);
    ink.push({ elementId: 'bridge', rectLogicalPx: { x: 0, y: 10, width: 385, height: 1 }, reasons: [] });
    expect(planPdfReplacements(ink, geometry, 'transparent')).toHaveLength(1);
  });
});
