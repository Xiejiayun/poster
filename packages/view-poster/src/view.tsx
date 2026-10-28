import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { HostImplementation, ViewImplementation } from '@unidocs/view-client';
import type { DocumentLocation, ViewContext, ViewLocationResolution, ViewRenderMode } from '@unidocs/protocol-platform';
import { assertPosterSnapshot, initialPosterSnapshot, pageIdOf, pageElementIds, readPosterLocation, type PosterSnapshot } from '@unidocs/doctype-poster';
import { Editor } from './editor.js';
import { hydratePosterSnapshot, PosterSession } from './session.js';
import { exportRaster, prepareFonts, prepareImages } from './render.js';
import { exportPdf, exportSvg } from './vector-export.js';
import { composePosterComment } from './agent-handoff.js';

// Optional negotiated extension: older SDKs/Hosts retain the explicit save flow.
type PreparedPosterView = ViewImplementation & { prepareForAgent(): Promise<{ versionIdx: number }> };

export function createPosterView(thumbnail = false): PreparedPosterView {
  let host: HostImplementation, context: ViewContext, mode: ViewRenderMode, session: PosterSession | undefined, root: Root | undefined, container: HTMLDivElement | undefined, disposed = false;
  let focusIds: string[] = [], markerIds: string[] = [], markerRevision = -1, viewportRevision = -1;
  const draw = () => { if (!root || !session) return; root.render(<Editor session={session} host={host} title={context.document.name} thumbnail={thumbnail || mode.kind === 'thumbnail'} compare={mode.kind === 'interactive' && mode.compare} focusIds={focusIds} markerIds={markerIds} onComment={async (ids, pageId) => {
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
      host = currentHost; context = request.context; mode = request.mode; disposed = false;
      container = document.createElement('div'); document.body.replaceChildren(container); root = createRoot(container);
      root.render(<div className="boot">正在准备海报工作台…</div>); await prepareFonts();
      return { acceptedProtocol: 'unidocs-view-host/v1', exportFormats: ['png', 'jpeg', 'svg', 'pdf', 'poster'], capabilities: { inPlaceVersionUpdates: true, prepareForAgent: true } };
    },
    async loadSnapshot(request, currentHost) {
      if (disposed) throw new Error('View 已关闭');
      host = currentHost;
      const snapshot = request.snapshot ?? initialPosterSnapshot(); assertPosterSnapshot(snapshot);
      if (session) {
        const accepted = await session.acceptSnapshot(snapshot, request.context);
        if (accepted) context = request.context;
        draw(); return { renderedVersionIdx: session.baseVersionIdx };
      }
      try {
        const loaded = await hydratePosterSnapshot(snapshot as PosterSnapshot, host);
        await prepareImages(loaded.scene, loaded.bytes);
        const version = request.context.viewVersion?.versionIdx;
        if (version === undefined) throw new Error('文档没有可编辑基版');
        context = request.context;
        session = new PosterSession({ host, ...loaded, baseVersionIdx: version, sourceIdentity: { documentId: context.document.documentId, documentType: context.document.documentType }, validateAssets: async (scene, bytes) => { await prepareImages(scene, bytes); }, readOnly: context.readOnly || thumbnail || mode.kind === 'thumbnail' || (mode.kind === 'interactive' && mode.compare) });
        if (!session.readOnly) { try { await session.restoreDraft(); } catch { /* The session exposes the restoration failure and preserves the original draft. */ } }
        draw(); return { renderedVersionIdx: session.baseVersionIdx };
      } catch (error) { root?.render(<div className="boot error">海报加载失败：{error instanceof Error ? error.message : String(error)}</div>); throw error; }
    },
    async prepareForAgent() {
      if (!session) throw new Error('海报尚未加载完成，请稍后再运行 Agent。');
      return session.prepareForAgent();
    },
    async export(request) {
      if (!session) throw new Error('海报尚未加载');
      if (session.pendingInput) throw new Error('请先完成文字编辑，再导出');
      await session.whenReady();
      const format = request.format ?? 'png';
      if (!['png', 'jpeg', 'svg', 'pdf', 'poster'].includes(format)) throw new Error('不支持的导出格式');
      const bytes = format === 'poster' ? await session.exportNative() : format === 'svg' ? await exportSvg(session.scene, session.bytes) : format === 'pdf' ? await exportPdf(session.scene, session.bytes) : await exportRaster(session.scene, session.bytes, format as 'png' | 'jpeg');
      return { filename: `${context.document.name.replace(/[<>:"/\\|?*]/g, '_')}.${format}`, contentType: format === 'poster' ? 'application/octet-stream' : format === 'pdf' ? 'application/pdf' : format === 'svg' ? 'image/svg+xml' : `image/${format}`, bytes: Uint8Array.from(bytes).buffer };
    },
    async setViewport(request) { viewportRevision = Math.max(viewportRevision, request.revision); return { appliedRevision: viewportRevision }; },
    async setMarkers(request) { if (request.revision <= markerRevision) return; markerRevision = request.revision; markerIds = request.markers.flatMap(marker => resolve(marker.location).ids ?? []); draw(); },
    async focusLocation(location) { const result = resolve(location); if (result.located) { focusIds = result.ids!; draw(); } return { located: result.located, reason: result.reason }; },
    async resolveLocations(request) { return { resolutions: request.locations.map(location => { const { ids: _ids, ...result } = resolve(location); return result; }) }; },
    async dispose() { disposed = true; session?.dispose(); session = undefined; root?.unmount(); root = undefined; container?.remove(); },
  };
}
