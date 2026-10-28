import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SValue } from '@unidocs/protocol';
import { createSBlob } from '@unidocs/svalue-codec';
import type { HostImplementation } from '@unidocs/view-client';
import type { ViewContext, ViewRenderMode } from '@unidocs/protocol-platform';
import { initialPosterScene } from '@unidocs/doctype-poster';
import type { PosterSession } from '../../packages/view-poster/src/session.js';

const mocks = vi.hoisted(() => ({ roots: [] as { render: ReturnType<typeof vi.fn>; unmount: ReturnType<typeof vi.fn> }[], validate: vi.fn(), raster: vi.fn(), svg: vi.fn(), pdf: vi.fn() }));
vi.mock('react-dom/client', () => ({ createRoot: () => { const root = { render: vi.fn(), unmount: vi.fn() }; mocks.roots.push(root); return root; } }));
vi.mock('../../packages/view-poster/src/editor.js', () => ({ Editor: () => null }));
vi.mock('../../packages/view-poster/src/render.js', () => ({ validateAssets: mocks.validate, exportRaster: mocks.raster }));
vi.mock('../../packages/view-poster/src/vector-export.js', () => ({ exportPdf: mocks.pdf, exportSvg: mocks.svg }));
import { createPosterView } from '../../packages/view-poster/src/view.js';

const views: ReturnType<typeof createPosterView>[] = [];
beforeEach(() => {
  mocks.roots.length = 0; mocks.validate.mockReset().mockResolvedValue(undefined);
  for (const exporter of [mocks.raster, mocks.svg, mocks.pdf]) exporter.mockReset().mockResolvedValue(new Uint8Array([1, 2, 3]));
  vi.stubGlobal('document', { createElement: () => ({ remove: vi.fn() }), body: { replaceChildren: vi.fn() } });
});
afterEach(async () => { for (const view of views.splice(0)) await view.dispose({}, host()); vi.unstubAllGlobals(); });
function host(): HostImplementation {
  const unused = async (): Promise<never> => { throw new Error('Unused capability'); };
  return { readBlob: unused, storeBlob: unused, commitVersion: unused, saveDraft: unused, loadDraft: vi.fn(async () => null),
    listDrafts: async () => [], download: unused, composeComment: unused, selectThread: unused,
    listThreads: unused, getThread: unused, createThread: unused, appendComment: unused };
}
const context = (contextId = 'connection-1', documentId = 'poster-1', documentType = 'poster-v3'): ViewContext => ({
  contextId, document: { documentId, documentType, name: documentId }, viewBundleId: 'bundle', readOnly: false,
  viewVersion: { versionIdx: 0 },
}) as ViewContext;
function drawn(): PosterSession {
  const element = mocks.roots.at(-1)!.render.mock.calls.at(-1)![0] as ReactElement<{ session: PosterSession }>;
  return element.props.session;
}
async function initialized(thumbnail = false, mode: ViewRenderMode = { kind: 'interactive' }) {
  const view = createPosterView(thumbnail), transport = host(), ctx = context(); views.push(view);
  await view.initialize({ protocol: 'unidocs-view-host/v1', context: ctx, mode }, transport);
  await view.loadSnapshot({ context: ctx, snapshot: initialPosterScene(3) as unknown as SValue }, transport);
  return { view, host: transport, context: ctx, session: drawn() };
}

describe('Poster View session lifecycle', () => {
  it('disposes the prior session on initialize even for the same document, invalidating its preview', async () => {
    const loaded = await initialized(), preview = loaded.session.captureScenePreview(), previousRoot = mocks.roots[0];
    await loaded.view.initialize({ protocol: 'unidocs-view-host/v1', context: loaded.context, mode: { kind: 'interactive' } }, loaded.host);
    expect(loaded.session.isScenePreviewCurrent(preview.basis)).toBe(false); expect(previousRoot.unmount).toHaveBeenCalledOnce();
    await loaded.view.loadSnapshot({ context: loaded.context, snapshot: initialPosterScene(3) as unknown as SValue }, loaded.host);
    expect(drawn()).not.toBe(loaded.session); expect(drawn().isScenePreviewCurrent(preview.basis)).toBe(false);
  });

  it.each(['context', 'document', 'type'] as const)('creates a new session when the %s identity changes', async changed => {
    const loaded = await initialized(), preview = loaded.session.captureScenePreview();
    const next = changed === 'context' ? context('connection-2') : changed === 'document' ? context('connection-1', 'poster-2') : context('connection-1', 'poster-1', 'poster-v2');
    await loaded.view.loadSnapshot({ context: next, snapshot: initialPosterScene(changed === 'type' ? 2 : 3) as unknown as SValue }, loaded.host);
    expect(drawn()).not.toBe(loaded.session); expect(loaded.session.isScenePreviewCurrent(preview.basis)).toBe(false);
    expect(drawn().sourceIdentity).toEqual({ documentId: next.document.documentId, documentType: next.document.documentType });
  });

  it.each([{ thumbnail: true, mode: { kind: 'interactive' } }, { thumbnail: false, mode: { kind: 'interactive', compare: true } },
    { thumbnail: false, mode: { kind: 'thumbnail', viewport: { width: 200, height: 200, devicePixelRatio: 1 }, background: 'document' } }] as { thumbnail: boolean; mode: ViewRenderMode }[])
  ('preserves the strongest read-only mode on same-version context updates: $mode.kind', async ({ thumbnail, mode }) => {
    const loaded = await initialized(thumbnail, mode);
    await loaded.view.loadSnapshot({ context: { ...loaded.context, readOnly: false }, snapshot: initialPosterScene(3) as unknown as SValue }, loaded.host);
    expect(drawn().readOnly).toBe(true); expect(() => drawn().captureScenePreview()).toThrow('只读');
    expect(loaded.host.loadDraft).not.toHaveBeenCalled();
  });

  it.each(['hydrate', 'validate'] as const)('ignores a prior connection %s result that finishes after the new connection', async phase => {
    const view = createPosterView(), transport = host(), first = context(); views.push(view);
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), arrived = new Promise<void>(resolve => { entered = resolve; });
    const snapshot = initialPosterScene(3);
    if (phase === 'validate') mocks.validate.mockImplementationOnce(async () => { entered(); await gate; });
    else {
      const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/mXPo5QAAAABJRU5ErkJggg==', 'base64'));
      snapshot.assets.photo = { blob: createSBlob('a'.repeat(64)), mediaType: 'image/png', width: 1, height: 1, byteLength: png.length };
      vi.spyOn(transport, 'readBlob').mockImplementation(async () => { entered(); await gate; return { bytes: png.buffer, contentType: 'image/png', complete: true }; });
    }
    await view.initialize({ protocol: 'unidocs-view-host/v1', context: first, mode: { kind: 'interactive' } }, transport);
    const old = view.loadSnapshot({ context: first, snapshot: snapshot as unknown as SValue }, transport); await arrived;
    const next = context('connection-2', 'new-document');
    await view.initialize({ protocol: 'unidocs-view-host/v1', context: next, mode: { kind: 'interactive' } }, transport);
    await view.loadSnapshot({ context: next, snapshot: initialPosterScene(3) as unknown as SValue }, transport);
    const current = drawn(), renderCount = mocks.roots.at(-1)!.render.mock.calls.length;
    release(); await expect(old).rejects.toThrow('旧载入结果已取消');
    expect(drawn()).toBe(current); expect(mocks.roots.at(-1)!.render.mock.calls).toHaveLength(renderCount);
    expect(current.sourceIdentity?.documentId).toBe('new-document');
  });

  it('does not invent a schema for an empty document, and preserves existing edits when a formal snapshot is missing', async () => {
    const loaded = await initialized(); loaded.session.apply([{ type: 'setBackground', pageId: 'page-1', background: '#123456' }]);
    const before = loaded.session.scene;
    await expect(loaded.view.loadSnapshot({ context: loaded.context, snapshot: null }, loaded.host)).rejects.toThrow('正式版本缺少');
    expect(loaded.session.scene).toBe(before); expect(loaded.session.dirty).toBe(true);
    const empty = { ...context('empty', 'new-empty', 'unknown-old-type'), viewVersion: null };
    expect(await loaded.view.loadSnapshot({ context: empty, snapshot: null }, loaded.host)).toEqual({ renderedVersionIdx: null });
    await expect(loaded.view.prepareForAgent()).rejects.toThrow('尚未加载');
  });

  it.each(['initialize', 'document', 'dispose'] as const)('rejects an export waiting for resources after %s instead of reading the replacement session', async change => {
    const loaded = await initialized();
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), arrived = new Promise<void>(resolve => { entered = resolve; });
    vi.spyOn(loaded.session, 'whenReady').mockImplementationOnce(async () => { entered(); await gate; });
    const exporting = loaded.view.export({ format: 'png' }, loaded.host); await arrived;
    if (change === 'dispose') await loaded.view.dispose({}, loaded.host);
    else {
      const next = change === 'document' ? context('connection-2', 'document-B') : loaded.context;
      if (change === 'initialize') await loaded.view.initialize({ protocol: 'unidocs-view-host/v1', context: next, mode: { kind: 'interactive' } }, loaded.host);
      await loaded.view.loadSnapshot({ context: next, snapshot: initialPosterScene(3) as unknown as SValue }, loaded.host);
    }
    release(); await expect(exporting).rejects.toThrow('旧导出结果已取消');
    expect(mocks.raster).not.toHaveBeenCalled();
  });

  it.each(['png', 'jpeg', 'svg', 'pdf', 'poster'])('rejects a late %s encoding result after switching documents', async format => {
    const loaded = await initialized();
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), arrived = new Promise<void>(resolve => { entered = resolve; });
    // Encoding is explicitly gated here; this test exercises the real View/Session boundary.
    const exporter = format === 'poster' ? vi.spyOn(loaded.session, 'exportNative') : format === 'svg' ? mocks.svg : format === 'pdf' ? mocks.pdf : mocks.raster;
    exporter.mockImplementationOnce(async () => { entered(); await gate; return new Uint8Array([1, 2, 3]); });
    const exporting = loaded.view.export({ format }, loaded.host); await arrived;
    await loaded.view.loadSnapshot({ context: context('connection-2', 'document-B'), snapshot: initialPosterScene(3) as unknown as SValue }, loaded.host);
    const replacement = drawn(); release(); await expect(exporting).rejects.toThrow('旧导出结果已取消');
    expect(drawn()).toBe(replacement); expect(replacement.dirty).toBe(false); expect(replacement.canUndo).toBe(false);
  });

  it('keeps the original export filename across a same-connection rename', async () => {
    const loaded = await initialized();
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), arrived = new Promise<void>(resolve => { entered = resolve; });
    mocks.raster.mockImplementationOnce(async () => { entered(); await gate; return new Uint8Array([1, 2, 3]); });
    const exporting = loaded.view.export({ format: 'png' }, loaded.host); await arrived;
    const renamed = { ...loaded.context, document: { ...loaded.context.document, name: 'Renamed document' } };
    await loaded.view.loadSnapshot({ context: renamed, snapshot: initialPosterScene(3) as unknown as SValue }, loaded.host);
    release(); const file = await exporting;
    expect(file.filename).toBe('poster-1.png'); expect(new Uint8Array(file.bytes)).toEqual(new Uint8Array([1, 2, 3]));
    expect(drawn()).toBe(loaded.session);
  });
});
