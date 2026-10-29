import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialPosterScene, type PosterDraftScene, type TextElementV4, type TextLayout } from '@unidocs/doctype-poster';
import { richScene } from '../core/v4-test-support.js';
import type { ScenePreviewInput } from '../../packages/view-poster/src/preview-transaction.js';
import type { PageResourceLease } from '../../packages/view-poster/src/page-resources.js';

const boundary = vi.hoisted(() => ({ acquire: vi.fn(), releases: [] as ReturnType<typeof vi.fn>[], render: vi.fn(), diagnostics: vi.fn(), prepared: vi.fn(), scratch: vi.fn() }));
vi.mock('../../packages/view-poster/src/page-resources.js', () => ({
  acquirePageResources: boundary.acquire, reserveScratchPixels: () => boundary.scratch,
  throwIfAborted(signal?: AbortSignal) { if (signal?.aborted) throw signal.reason; },
}));
vi.mock('../../packages/view-poster/src/font-resources.js', () => ({
  missingTextGlyphs: () => [],
  visiblePageElements: (scene: PosterDraftScene, pageId: string) => scene.pages[pageId]!.childIds.map(id => ({ id, element: scene.elements[id] })),
}));
vi.mock('../../packages/view-poster/src/render.js', () => ({
  renderScene: boundary.render, browserTextDiagnostics: boundary.diagnostics,
  measurePreparedText: (_scene: PosterDraftScene, _element: TextElementV4, layout: TextLayout) => {
    if (!layout) throw new Error('Missing prepared layout');
    return { horizontal: false, vertical: layout.diagnostics.length > 0, requiredHeight: layout.logicalBounds.height };
  },
}));
vi.mock('../../packages/view-poster/src/page-preview.js', () => ({ schedulePagePreview: (_signal: AbortSignal, work: () => Promise<unknown>) => work() }));
vi.mock('../../packages/view-poster/src/template-loader.js', () => ({ prepareTemplate: boundary.prepared }));
vi.mock('konva', () => ({ default: { Stage: class {
  toCanvas() { return { width: 100, height: 100, toDataURL: () => 'data:image/webp;base64,preview' }; }
  destroy() {}
} } }));

import { prepareResizePreview } from '../../packages/view-poster/src/resize-preview.js';
import { prepareTemplateReplacementPreview } from '../../packages/view-poster/src/template-preview.js';

function input(scene: PosterDraftScene): ScenePreviewInput {
  return { scene, bytes: {}, basis: { sessionIdentity: {}, connectionIdentity: {}, documentIdentity: null, revision: 0, baseVersionIdx: 0, canonical: JSON.stringify(scene) } };
}
function layoutFor(element: TextElementV4): TextLayout {
  const bounds = { x: 0, y: 0, width: 80, height: 40 };
  return { engineVersion: 'explicit-test-boundary', inputDigest: String(element.height), paths: [], glyphs: [], groups: [], lines: [], logicalBounds: bounds, inkBounds: bounds,
    diagnostics: element.height < 40 ? [{ code: 'overflow-vertical', severity: 'error', start: 0, end: element.text.length, message: 'Too short' }] : [] };
}
function verifyLayouts(scene: PosterDraftScene, layouts: ReadonlyMap<string, TextLayout>) {
  for (const [id, element] of Object.entries(scene.elements)) if (element.type === 'text' && 'defaultStyle' in element) expect(layouts.get(id)?.inputDigest).toBe(String(element.height));
}
beforeEach(() => {
  vi.clearAllMocks(); boundary.releases.length = 0;
  vi.stubGlobal('document', { createElement: () => ({}) });
  boundary.acquire.mockImplementation(async (scene: PosterDraftScene, _bytes: unknown, pageId: string): Promise<PageResourceLease> => {
    const textLayouts = new Map<string, TextLayout>();
    for (const [id, element] of Object.entries(scene.elements)) if (element.type === 'text' && 'defaultStyle' in element) textLayouts.set(id, layoutFor(element));
    const release = vi.fn(); boundary.releases.push(release);
    return { key: 'test', pageId, images: new Map(), imageSources: new Map(), visibleElementIds: new Set(), fontIds: new Set(), readyVersion: 1, textLayouts, release };
  });
  boundary.render.mockImplementation((_stage: unknown, scene: PosterDraftScene, resources: PageResourceLease) => verifyLayouts(scene, resources.textLayouts));
  boundary.diagnostics.mockImplementation((scene: PosterDraftScene, _pageId: string, layouts: ReadonlyMap<string, TextLayout>) => { verifyLayouts(scene, layouts); return []; });
});
afterEach(() => vi.unstubAllGlobals());

/** These tests exercise resource/layout handoff and lifetime, not font engine admission or rendered pixels. */
describe('v4 preview layout ownership', () => {
  it('releases pre-reflow resources and prepares the changed text frame before diagnostics and rendering', async () => {
    const scene = richScene('Text'); scene.elements.text.height = 10;
    const preview = await prepareResizePreview(input(scene), { pageIds: ['page-1'], width: 1080, height: 1440, mode: 'adaptive' }, { signal: new AbortController().signal });
    try {
      expect(preview.scene.elements.text.height).toBe(40); expect(scene.elements.text.height).toBe(10);
      expect(boundary.acquire).toHaveBeenCalledTimes(3); expect(boundary.releases).toHaveLength(3);
      expect(boundary.releases.every(release => release.mock.calls.length === 1)).toBe(true);
      expect(boundary.diagnostics).toHaveBeenCalledOnce(); expect(boundary.render).toHaveBeenCalledTimes(2);
    } finally { preview.release(); }
  });
  it('retains the input when replacement layout preparation fails and releases the first lease exactly once', async () => {
    const scene = richScene('Text'); scene.elements.text.height = 10; const before = JSON.stringify(scene);
    const acquire = boundary.acquire.getMockImplementation()!;
    boundary.acquire.mockImplementationOnce(acquire).mockRejectedValueOnce(new Error('Font layout failed'));
    await expect(prepareResizePreview(input(scene), { pageIds: ['page-1'], width: 1080, height: 1440, mode: 'adaptive' }, { signal: new AbortController().signal })).rejects.toThrow('Font layout failed');
    expect(boundary.releases).toHaveLength(1); expect(boundary.releases[0]).toHaveBeenCalledOnce(); expect(boundary.render).not.toHaveBeenCalled(); expect(JSON.stringify(scene)).toBe(before);
  });
  it('passes the replacement template layout lease to diagnostics and render, then releases it', async () => {
    boundary.prepared.mockResolvedValue({ scene: richScene('Template'), assets: {} });
    const target = initialPosterScene(4), preview = await prepareTemplateReplacementPreview(input(target), 'page-1', 'test-template', { mode: 'replace-page' }, { signal: new AbortController().signal });
    try {
      expect(Object.values(preview.scene.elements).some(element => element.type === 'text' && element.text === 'Template')).toBe(true);
      expect(boundary.acquire).toHaveBeenCalledOnce(); expect(boundary.diagnostics).toHaveBeenCalledOnce(); expect(boundary.render).toHaveBeenCalledOnce(); expect(boundary.releases[0]).toHaveBeenCalledOnce(); expect(target.elements).toEqual({});
    } finally { preview.release(); }
  });
});
