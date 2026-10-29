import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { HostImplementation, ViewImplementation } from '@unidocs/view-client';
import type { DocumentLocation, ViewContext, ViewLocationResolution, ViewRenderMode } from '@unidocs/protocol-platform';
import { assertPosterSnapshot, pageIdOf, pageElementIds, readPosterLocation } from '@unidocs/doctype-poster';
import { Editor } from './editor.js';
import { hydratePosterSnapshot, PosterSession } from './session.js';
import { exportRaster, validateAssets } from './render.js';
import { exportPdf, exportSvg } from './vector-export.js';
import { validateFontSources } from './v4-text-resources.js';
import { composePosterComment } from './agent-handoff.js';
import { claimPdfExport } from './pdf-export-job.js';
import type { RecoveryHandoff } from './merge-host.js';

// Optional negotiated extension: older SDKs/Hosts retain the explicit save flow.
type PreparedPosterView = ViewImplementation & { prepareForAgent(): Promise<{ versionIdx: number }> };

export function createPosterView(thumbnail = false): PreparedPosterView {
  let host: HostImplementation, context: ViewContext, mode: ViewRenderMode, session: PosterSession | undefined, root: Root | undefined, container: HTMLDivElement | undefined, disposed = false;
  let focusIds: string[] = [], markerIds: string[] = [], markerRevision = -1, viewportRevision = -1;
  let generation = 0, loadRevision = 0;
  let recoveryNegotiated = false, initialHandoff: RecoveryHandoff | undefined;
  let exportConnection = new AbortController();
  const invalidateExports = () => { exportConnection.abort(new Error('海报连接已变化，旧导出结果已取消。')); exportConnection = new AbortController(); };
  const clearSession = () => { invalidateExports(); session?.dispose(); session = undefined; focusIds = []; markerIds = []; markerRevision = -1; viewportRevision = -1; };
  const effectiveReadOnly = (value: ViewContext) => value.readOnly || thumbnail || mode.kind === 'thumbnail' || (mode.kind === 'interactive' && !!mode.compare);
  const sameConnection = (a: ViewContext, b: ViewContext) => a.contextId === b.contextId && a.document.documentId === b.document.documentId
    && a.document.documentType === b.document.documentType && a.viewBundleId === b.viewBundleId;
  const draw = () => { if (!root || !session) return; root.render(<Editor session={session} host={host} exportSignal={exportConnection.signal} title={context.document.name} thumbnail={thumbnail || mode.kind === 'thumbnail'} compare={mode.kind === 'interactive' && mode.compare} focusIds={focusIds} markerIds={markerIds} onComment={async (ids, pageId) => {
    if (!session) throw new Error('海报尚未加载。');
    await composePosterComment(session, host, ids, pageId);
  }}/>); };
  const resolve = (location: DocumentLocation): ViewLocationResolution & { ids?: string[] } => {
    if (location.documentContractIdx !== 0 || location.locationType !== 'unidocs.poster.elements/v1') return { located: false, reason: 'unsupported_type', order: null, label: null };
    const payload = readPosterLocation(location);
    if (!session || !payload || !Object.hasOwn(session.scene.pages, payload.pageId) || payload.elementIds.some(id => !Object.hasOwn(session!.scene.elements, id) || pageIdOf(session!.scene, id) !== payload.pageId)) return { located: false, reason: 'unresolvable', order: null, label: null };
    const ids = payload.elementIds;
    return { located: true, reason: 'located', order: session.scene.pageOrder.flatMap(pageId => pageElementIds(session!.scene, pageId)).indexOf(ids[0]), label: ids.map(id => session!.scene.elements[id].name).join('、'), ids };
  };
  return {
    async initialize(request, currentHost) {
      generation++; loadRevision++; clearSession(); root?.unmount(); container?.remove();
      host = currentHost; context = request.context; mode = request.mode; disposed = false;
      recoveryNegotiated = request.capabilities?.recoveryHandoffV1 === true;
      initialHandoff = request.recoveryHandoff;
      container = document.createElement('div'); document.body.replaceChildren(container); root = createRoot(container);
      root.render(<div className="boot">正在准备海报工作台…</div>);
      return { acceptedProtocol: 'unidocs-view-host/v1', exportFormats: ['png', 'jpeg', 'svg', 'pdf', 'poster'], capabilities: { inPlaceVersionUpdates: true, prepareForAgent: true, recoveryHandoffV1: true } };
    },
    async loadSnapshot(request, currentHost) {
      if (disposed) throw new Error('View 已关闭');
      const currentGeneration = generation, revision = ++loadRevision;
      const active = () => !disposed && generation === currentGeneration && loadRevision === revision;
      const ensureActive = () => { if (!active()) throw new Error('海报连接已变化，旧载入结果已取消。'); };
      if (!sameConnection(context, request.context)) clearSession();
      else if (host !== currentHost) invalidateExports();
      const snapshot = request.snapshot;
      if (snapshot === null) {
        if (request.context.viewVersion !== null) throw new Error('正式版本缺少海报快照，当前草稿已保留。');
        clearSession(); context = request.context; host = currentHost;
        root?.render(<div className="boot">此文档暂无海报版本。</div>);
        return { renderedVersionIdx: null };
      }
      assertPosterSnapshot(snapshot);
      host = currentHost;
      if (session) {
        const currentSession = session;
        const accepted = await currentSession.acceptSnapshot(snapshot, { ...request.context, readOnly: effectiveReadOnly(request.context) });
        ensureActive();
        if (accepted) context = request.context;
        draw(); return { renderedVersionIdx: currentSession.baseVersionIdx };
      }
      let loadedSession: PosterSession | undefined;
      try {
        const loaded = await hydratePosterSnapshot(snapshot, currentHost, { validateFontSources }); ensureActive();
        await validateAssets(loaded.scene, loaded.bytes);
        ensureActive();
        const version = request.context.viewVersion?.versionIdx;
        if (version === undefined) throw new Error('文档没有可编辑基版');
        loadedSession = new PosterSession({ host: currentHost, ...loaded, baseVersionIdx: version, sourceIdentity: { documentId: request.context.document.documentId, documentType: request.context.document.documentType }, validateAssets, validateFontSources, readOnly: effectiveReadOnly(request.context), recoverySupported: recoveryNegotiated });
        // User-font admission is asynchronous. Restore only after the new
        // session is ready, otherwise its loading guard skips the saved draft.
        await loadedSession.whenReady(); ensureActive();
        const handoff = request.recoveryHandoff ?? initialHandoff;
        if (handoff) {
          if (!recoveryNegotiated || loadedSession.readOnly) throw new Error('当前连接未授权合并恢复。');
          try { await loadedSession.resumeRecoveryMerge(handoff, snapshot, request.context); } catch { /* Keep R and expose the recovery failure with its blocking gate. */ }
        } else if (!loadedSession.readOnly) { try { await loadedSession.restoreDraft(); } catch { /* The session exposes the restoration failure and preserves the original draft. */ } }
        ensureActive(); context = request.context; session = loadedSession; initialHandoff = undefined;
        draw(); return { renderedVersionIdx: session.baseVersionIdx };
      } catch (error) {
        if (loadedSession !== session) loadedSession?.dispose();
        if (active()) root?.render(<div className="boot error">海报加载失败：{error instanceof Error ? error.message : String(error)}</div>);
        throw error;
      }
    },
    async prepareForAgent() {
      if (!session) throw new Error('海报尚未加载完成，请稍后再运行 Agent。');
      return session.prepareForAgent();
    },
    async export(request) {
      if (!session) throw new Error('海报尚未加载');
      const currentSession = session, currentGeneration = generation, currentHost = host, signal = exportConnection.signal;
      const exportContext = { ...context, document: { ...context.document } };
      const ensureActive = () => {
        if (disposed || signal.aborted || generation !== currentGeneration || session !== currentSession || host !== currentHost || !sameConnection(context, exportContext)) {
          throw new Error('海报连接已变化，旧导出结果已取消。');
        }
      };
      if (currentSession.pendingInput) throw new Error('请先完成文字编辑，再导出');
      const format = request.format ?? 'png';
      if (!['png', 'jpeg', 'svg', 'pdf', 'poster'].includes(format)) throw new Error('不支持的导出格式');
      const releasePdf = format === 'pdf' ? claimPdfExport(currentSession) : undefined;
      try {
        await currentSession.whenReady(); ensureActive();
        if (currentSession.pendingInput) throw new Error('请先完成文字编辑，再导出');
        const bytes = format === 'poster' ? await currentSession.exportNative() : format === 'svg' ? await exportSvg(currentSession.scene, currentSession.bytes) : format === 'pdf' ? await exportPdf(currentSession.scene, currentSession.bytes, currentSession.scene.pageOrder, { signal }) : await exportRaster(currentSession.scene, currentSession.bytes, format as 'png' | 'jpeg');
        ensureActive();
        if (format === 'pdf' && (!(bytes.buffer instanceof ArrayBuffer) || bytes.byteOffset !== 0 || bytes.byteLength !== bytes.buffer.byteLength)) throw new Error('PDF 下载缓冲区大小无效');
        return { filename: `${exportContext.document.name.replace(/[<>:"/\\|?*]/g, '_')}.${format}`, contentType: format === 'poster' ? 'application/octet-stream' : format === 'pdf' ? 'application/pdf' : format === 'svg' ? 'image/svg+xml' : `image/${format}`, bytes: format === 'pdf' ? bytes.buffer as ArrayBuffer : Uint8Array.from(bytes).buffer };
      } finally { releasePdf?.(); }
    },
    async setViewport(request) { viewportRevision = Math.max(viewportRevision, request.revision); return { appliedRevision: viewportRevision }; },
    async setMarkers(request) { if (request.revision <= markerRevision) return; markerRevision = request.revision; markerIds = request.markers.flatMap(marker => resolve(marker.location).ids ?? []); draw(); },
    async focusLocation(location) { const result = resolve(location); if (result.located) { focusIds = result.ids!; draw(); } return { located: result.located, reason: result.reason }; },
    async resolveLocations(request) { return { resolutions: request.locations.map(location => { const { ids: _ids, ...result } = resolve(location); return result; }) }; },
    async dispose() { generation++; loadRevision++; disposed = true; clearSession(); root?.unmount(); root = undefined; container?.remove(); container = undefined; },
  };
}
