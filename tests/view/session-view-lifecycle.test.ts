import type { ReactElement } from 'react';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SValue } from '@unidocs/protocol';
import { createSBlob } from '@unidocs/svalue-codec';
import type { HostImplementation } from '@unidocs/view-client';
import type { ViewContext, ViewRenderMode } from '@unidocs/protocol-platform';
import { clonePoster, initialPosterScene, initialPosterSnapshot, materializePosterSnapshot, type FontSourcesValidator } from '@unidocs/doctype-poster';
import { createTextEngine } from '@unidocs/doctype-poster/text-layout';
import type { PosterSession } from '../../packages/view-poster/src/session.js';
import { decodeDraft, encodeDraft } from '../../packages/view-poster/src/draft-codec.js';

const mocks = vi.hoisted(() => ({ roots: [] as { render: ReturnType<typeof vi.fn>; unmount: ReturnType<typeof vi.fn> }[], validate: vi.fn(), admit: vi.fn<FontSourcesValidator>(), raster: vi.fn(), svg: vi.fn(), pdf: vi.fn() }));
vi.mock('react-dom/client', () => ({ createRoot: () => { const root = { render: vi.fn(), unmount: vi.fn() }; mocks.roots.push(root); return root; } }));
vi.mock('../../packages/view-poster/src/editor.js', () => ({ Editor: () => null }));
vi.mock('../../packages/view-poster/src/render.js', () => ({ validateAssets: mocks.validate, exportRaster: mocks.raster }));
vi.mock('../../packages/view-poster/src/vector-export.js', () => ({ exportPdf: mocks.pdf, exportSvg: mocks.svg }));
// Node supplies the same pinned runtime bytes as the browser adapter. Font
// inspection/admission itself remains real, including asynchronous readiness.
vi.mock('../../packages/view-poster/src/v4-text-resources.js', () => ({ validateFontSources: mocks.admit }));
import { createPosterView } from '../../packages/view-poster/src/view.js';
import { claimPdfExport } from '../../packages/view-poster/src/pdf-export-job.js';
import type { RecoveryHandoff } from '../../packages/view-poster/src/merge-host.js';

const views: ReturnType<typeof createPosterView>[] = [];
let fontEngine: Awaited<ReturnType<typeof createTextEngine>>;
beforeAll(async () => {
  const directory = new URL('../../packages/doctype-poster/assets/text-runtime/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8')) as { identity: string; modules: { id: string; file: string; sha256: string }[] };
  const modules = Object.fromEntries(await Promise.all(manifest.modules.map(async record => { const bytes = await readFile(new URL(record.file, directory)); expect(createHash('sha256').update(bytes).digest('hex')).toBe(record.sha256); return [record.id, await WebAssembly.compile(bytes)]; })));
  fontEngine = await createTextEngine({ hb: modules.harfbuzz, codec: modules.codec, callbacks: modules, identity: manifest.identity });
});
afterAll(() => fontEngine?.dispose());
beforeEach(() => {
  mocks.roots.length = 0; mocks.validate.mockReset().mockResolvedValue(undefined);
  mocks.admit.mockReset().mockImplementation((scene, bytes) => fontEngine.validateFontSources(scene, bytes));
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
  async function fontDraftFixture() {
    const bytes = new Uint8Array(await readFile(new URL('../../packages/view-poster/assets/fonts/DMSans-Regular.ttf', import.meta.url))), prepared = await fontEngine.prepareFontSource(bytes);
    const scene = initialPosterScene(4); scene.fontSources.source = prepared.metadata; scene.fonts.face = { ...prepared.instance, sourceId: 'source' };
    const snapshot = await materializePosterSnapshot(scene, { source: bytes }, async () => createSBlob(prepared.metadata.digest), { validateFontSources: (scene, bytes) => fontEngine.validateFontSources(scene, bytes) });
    const edited = clonePoster(scene); edited.pages['page-1'].name = 'UNSAVED IMPORTANT DRAFT';
    const encoded = encodeDraft({ version: 4, scene: edited, savedScene: scene, undo: [scene], redo: [], dirty: true }, { source: bytes });
    return { snapshot, bytes, edited, draft: { baseVersionIdx: 0, format: 'unidocs.poster.draft/v4', bytes: Uint8Array.from(encoded).buffer, state: {}, updatedAt: new Date().toISOString() } };
  }
  it('restores a dirty draft after real user-font admission before allowing edits or draft writes', async () => {
    const fixture = await fontDraftFixture(), view = createPosterView(), transport = host(), ctx = context('font-context', 'font-document', 'poster-v4'); views.push(view);
    vi.spyOn(transport, 'readBlob').mockResolvedValue({ bytes: fixture.bytes.slice().buffer, complete: true, contentType: 'font/ttf' });
    vi.mocked(transport.loadDraft).mockResolvedValue(fixture.draft);
    const written: Uint8Array[] = [];
    vi.spyOn(transport, 'saveDraft').mockImplementation(async request => { written.push(new Uint8Array(request.bytes)); return { ...request, updatedAt: new Date().toISOString() }; });
    await view.initialize({ protocol: 'unidocs-view-host/v1', context: ctx, mode: { kind: 'interactive' } }, transport);
    await view.loadSnapshot({ context: ctx, snapshot: fixture.snapshot as unknown as SValue }, transport);
    const session = drawn(); expect(transport.loadDraft).toHaveBeenCalledOnce(); expect(session.scene).toEqual(fixture.edited); expect(session.loading).toBe(false); expect(session.dirty).toBe(true); expect(session.canUndo).toBe(true); expect(session.bytes.source).toEqual(fixture.bytes);
    expect(written).toEqual([]); session.apply([{ type: 'setBackground', pageId: 'page-1', background: '#123456' }]); await session.flushDraft();
    const saved = decodeDraft(written.at(-1)!); expect(saved.state.scene.pages['page-1'].name).toBe('UNSAVED IMPORTANT DRAFT'); expect(saved.state.scene.pages['page-1'].background).toBe('#123456'); expect(saved.bytes.source).toEqual(fixture.bytes);
  });
  it('cancels a superseded user-font readiness result before reading the old connection draft', async () => {
    const fixture = await fontDraftFixture(), view = createPosterView(), transport = host(), ctx = context('font-context', 'font-document', 'poster-v4'); views.push(view);
    vi.spyOn(transport, 'readBlob').mockResolvedValue({ bytes: fixture.bytes.slice().buffer, complete: true, contentType: 'font/ttf' });
    vi.mocked(transport.loadDraft).mockResolvedValue(fixture.draft);
    let release!: () => void, entered!: () => void, calls = 0;
    const gate = new Promise<void>(resolve => { release = resolve; }), arrived = new Promise<void>(resolve => { entered = resolve; });
    mocks.admit.mockImplementation(async (scene, bytes) => { await fontEngine.validateFontSources(scene, bytes); if (++calls === 2) { entered(); await gate; } });
    await view.initialize({ protocol: 'unidocs-view-host/v1', context: ctx, mode: { kind: 'interactive' } }, transport);
    const pending = view.loadSnapshot({ context: ctx, snapshot: fixture.snapshot as unknown as SValue }, transport), rejected = expect(pending).rejects.toThrow('旧载入结果已取消'); await arrived;
    const replacementHost = host(), next = context('next', 'replacement', 'poster-v4');
    await view.initialize({ protocol: 'unidocs-view-host/v1', context: next, mode: { kind: 'interactive' } }, replacementHost);
    await view.loadSnapshot({ context: next, snapshot: initialPosterScene(4) as unknown as SValue }, replacementHost); const current = drawn(), renderCount = mocks.roots.at(-1)!.render.mock.calls.length;
    release(); await rejected; expect(transport.loadDraft).not.toHaveBeenCalled(); expect(drawn()).toBe(current); expect(mocks.roots.at(-1)!.render.mock.calls).toHaveLength(renderCount); expect(current.sourceIdentity?.documentId).toBe('replacement');
  });
  it('disposes the prior session on initialize even for the same document, invalidating its preview', async () => {
    const loaded = await initialized(), preview = loaded.session.captureScenePreview(), previousRoot = mocks.roots[0];
    await loaded.view.initialize({ protocol: 'unidocs-view-host/v1', context: loaded.context, mode: { kind: 'interactive' } }, loaded.host);
    expect(loaded.session.isScenePreviewCurrent(preview.basis)).toBe(false); expect(previousRoot.unmount).toHaveBeenCalledOnce();
    await loaded.view.loadSnapshot({ context: loaded.context, snapshot: initialPosterScene(3) as unknown as SValue }, loaded.host);
    expect(drawn()).not.toBe(loaded.session); expect(drawn().isScenePreviewCurrent(preview.basis)).toBe(false);
  });

  it('consumes the initialize handoff once and never carries it into a replacement connection after a recovery failure', async () => {
    const view = createPosterView(), transport = host(), ctx = context('recovery-context', 'poster-1', 'poster-v4'); views.push(view);
    const digest = `sha256:${'a'.repeat(64)}` as const;
    const handoff: RecoveryHandoff = { sourceRef: { recordId: 'source', revision: 1, digest }, intentRef: { recordId: 'intent', revision: 2, digest }, mergeRef: { recordId: 'merge', revision: 1, digest }, adopted: { documentId: ctx.document.documentId, documentType: ctx.document.documentType, documentContractIdx: 0, versionIdx: 0, snapshotDigest: digest, snapshotByteLength: 1 } };
    // This negotiated fixture deliberately lacks recovery methods. Failure must
    // keep the first session gated without reusing its handoff in another one.
    await view.initialize({ protocol: 'unidocs-view-host/v1', context: ctx, mode: { kind: 'interactive' }, capabilities: { recoveryHandoffV1: true }, recoveryHandoff: handoff }, transport);
    await view.loadSnapshot({ context: ctx, snapshot: initialPosterScene(4) as unknown as SValue }, transport);
    const first = drawn(); expect(first.recoveryBlocked).toBe(true); expect(transport.loadDraft).not.toHaveBeenCalled();
    await expect(view.prepareForAgent()).rejects.toThrow('合并恢复');
    const next = context('replacement-context', 'poster-2', 'poster-v4');
    await view.loadSnapshot({ context: next, snapshot: initialPosterScene(4) as unknown as SValue }, transport);
    expect(drawn()).not.toBe(first); expect(drawn().recoveryBlocked).toBe(false); expect(drawn().recoveryController).toBeNull();
    expect(transport.loadDraft).toHaveBeenCalledOnce();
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
    const snapshot = initialPosterSnapshot(3);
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

  it('takes the shared PDF session claim before waiting for readiness and releases it on failure', async () => {
    const loaded = await initialized(); let resume!: () => void;
    vi.spyOn(loaded.session, 'whenReady').mockImplementationOnce(() => new Promise<void>(resolve => { resume = resolve; }));
    const pending = loaded.view.export({ format: 'pdf' }, loaded.host);
    expect(() => claimPdfExport(loaded.session)).toThrow('已有 PDF');
    await expect(loaded.view.export({ format: 'pdf' }, loaded.host)).rejects.toThrow('已有 PDF');
    loaded.session.pendingInput = true; resume(); await expect(pending).rejects.toThrow('完成文字编辑');
    expect(mocks.pdf).not.toHaveBeenCalled(); claimPdfExport(loaded.session)();
  });

  it.each(['initialize', 'document', 'transport', 'dispose'] as const)('aborts pending PDF work after %s and keeps its claim until settlement', async change => {
    const loaded = await initialized(); let resume!: () => void, signal!: AbortSignal;
    const entered = Promise.withResolvers<void>();
    mocks.pdf.mockImplementationOnce(async (_scene, _bytes, _pages, options) => {
      signal = options.signal; entered.resolve(); await new Promise<void>(resolve => { resume = resolve; }); return new Uint8Array([1]);
    });
    const pending = loaded.view.export({ format: 'pdf' }, loaded.host); await entered.promise;
    if (change === 'dispose') await loaded.view.dispose({}, loaded.host);
    else if (change === 'initialize') await loaded.view.initialize({ protocol: 'unidocs-view-host/v1', context: loaded.context, mode: { kind: 'interactive' } }, loaded.host);
    else await loaded.view.loadSnapshot({ context: change === 'document' ? context('connection-2', 'new-document') : loaded.context, snapshot: initialPosterScene(3) as unknown as SValue }, change === 'transport' ? host() : loaded.host);
    expect(signal.aborted).toBe(true); expect(() => claimPdfExport(loaded.session)).toThrow('已有 PDF');
    resume(); await expect(pending).rejects.toThrow('旧导出结果已取消'); claimPdfExport(loaded.session)();
  });

  it('returns the exact PDF ArrayBuffer without a second whole-file copy', async () => {
    const loaded = await initialized(), bytes = new Uint8Array([1, 2, 3]); mocks.pdf.mockResolvedValueOnce(bytes);
    const result = await loaded.view.export({ format: 'pdf' }, loaded.host); expect(result.bytes).toBe(bytes.buffer); claimPdfExport(loaded.session)();
  });
});
