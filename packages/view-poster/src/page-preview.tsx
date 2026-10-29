import React, { useEffect, useRef, useState } from 'react';
import Konva from 'konva';
import { effectivePageSize, type LocalAssetBytes, type PosterDraftScene } from '@unidocs/doctype-poster';
import { renderScene } from './render.js';
import { acquirePageResources, pageResourceKey, reserveScratchPixels, throwIfAborted } from './page-resources.js';
import { fontReadyVersion, visiblePageElements } from './font-resources.js';
import { v4TextReadyVersion } from './v4-text-resources.js';
import { materializePhotoTemplate } from './photo-library.js';
import { cachePagePreview, getCachedPagePreview, invalidatePagePreview, retainPagePreviewCache } from './page-preview-cache.js';

const EMPTY_BYTES: LocalAssetBytes = {};
type PreviewJob = { signal: AbortSignal; run(): Promise<void>; resolve(): void; reject(error: unknown): void; abort(): void };
const previewJobs: PreviewJob[] = [];
let runningPreview = false;
function drainPreview(): void {
  if (runningPreview) return;
  const job = previewJobs.shift(); if (!job) return;
  job.signal.removeEventListener('abort', job.abort); runningPreview = true;
  void job.run().then(job.resolve, job.reject).finally(() => { runningPreview = false; drainPreview(); });
}
/** A single global queue bounds detached preview stages, including detailed template previews. */
export function schedulePagePreview(signal: AbortSignal, run: () => Promise<void>): Promise<void> {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const job: PreviewJob = { signal, run, resolve, reject, abort() { const at = previewJobs.indexOf(job); if (at >= 0) previewJobs.splice(at, 1); reject(signal.reason ?? new DOMException('已取消', 'AbortError')); } };
    previewJobs.push(job); signal.addEventListener('abort', job.abort, { once: true }); drainPreview();
  });
}
export interface PagePreviewProps { scene: PosterDraftScene; pageId?: string; bytes?: LocalAssetBytes; width?: number; templateId?: string; retryKey?: boolean | number }
function previewInputKey(scene: PosterDraftScene, pageId: string, width: number, templateId: string | undefined, resourceKey: string): string {
  return JSON.stringify([pageId, effectivePageSize(scene, pageId), scene.pages[pageId]?.background, width, templateId,
    visiblePageElements(scene, pageId).map(({ id, element }) => [id, element]), resourceKey]);
}
/** Public scene/byte objects are mutable; derive the page's actual content on every render. */
export function pagePreviewKey(scene: PosterDraftScene, bytes: LocalAssetBytes, pageId: string, width: number, templateId?: string): string {
  return previewInputKey(scene, pageId, width, templateId, pageResourceKey(scene, bytes, pageId));
}

/** A detached stage keeps previews identical to export without adding interactive canvases to the editor. */
export function PagePreview({ scene, pageId = scene.pageOrder[0], bytes = EMPTY_BYTES, width = 140, templateId, retryKey }: PagePreviewProps) {
  const [preview, setPreview] = useState(''), [error, setError] = useState('');
  const containerRef = useRef<HTMLSpanElement>(null), [visible, setVisible] = useState(false);
  const retry = useRef({ value: retryKey, pending: false });
  useEffect(() => retainPagePreviewCache(), []);
  useEffect(() => { const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)), { rootMargin: '100px' }); if (containerRef.current) observer.observe(containerRef.current); return () => observer.disconnect(); }, []);
  const size = effectivePageSize(scene, pageId), scale = width / size.width, height = size.height * scale;
  let previewKey = '', keyError = '';
  if (visible) try { previewKey = pagePreviewKey(scene, bytes, pageId, width, templateId); }
  catch (reason) { keyError = reason instanceof Error ? reason.message : String(reason); previewKey = `error:${pageId}:${keyError}`; }
  useEffect(() => {
    if (!Object.is(retry.current.value, retryKey)) { retry.current.value = retryKey; retry.current.pending = true; }
    if (!visible) return;
    if (keyError) { setPreview(''); setError(keyError); return; }
    const controller = new AbortController(), { signal } = controller;
    const forceRefresh = retry.current.pending;
    if (forceRefresh) invalidatePagePreview(previewKey);
    setPreview(''); setError('');
    void schedulePagePreview(signal, async () => {
      throwIfAborted(signal);
      const prepared = templateId ? await materializePhotoTemplate(scene, templateId) : { scene, assets: bytes };
      throwIfAborted(signal);
      const currentKeys = () => {
        const resourceKey = pageResourceKey(prepared.scene, prepared.assets, pageId);
        const actualKey = previewInputKey(prepared.scene, pageId, width, templateId, resourceKey);
        const requestKey = templateId ? pagePreviewKey(scene, bytes, pageId, width, templateId) : actualKey;
        if (requestKey !== previewKey) throw new Error('页面内容已变化，请重试预览');
        return { resourceKey, actualKey };
      };
      // The queue and template materialization can outlive mutable inputs. Check
      // their exact current content before reusing a successfully rendered bitmap.
      // A hit needs no new lease, font-byte admission, or output allocation.
      const before = currentKeys();
      if (forceRefresh) { invalidatePagePreview(before.actualKey); retry.current.pending = false; }
      else {
        const readyVersion = prepared.scene.schemaVersion === 4 ? v4TextReadyVersion() : fontReadyVersion();
        const cached = getCachedPagePreview(before.actualKey, before.resourceKey, readyVersion);
        if (cached !== undefined) { setPreview(cached); return; }
      }
      const resources = await acquirePageResources(prepared.scene, prepared.assets, pageId, { signal, priority: 'preview' });
      let stage: Konva.Stage | undefined, canvas: HTMLCanvasElement | undefined, releaseScratch: (() => void) | undefined;
      try {
        throwIfAborted(signal);
        // Queuing and resource acquisition cross awaits; callers can mutate the
        // public inputs in place without publishing a React update. Never use a
        // lease or cache entry for content different from the requested state.
        const { resourceKey, actualKey } = currentKeys();
        if (resourceKey !== resources.key) throw new Error('页面内容已变化，请重试预览');
        const cached = forceRefresh ? undefined : getCachedPagePreview(actualKey, resources.key, resources.readyVersion);
        if (cached !== undefined) { setPreview(cached); return; }
        releaseScratch = reserveScratchPixels(Math.ceil(width * 2) * Math.ceil(height * 2));
        stage = new Konva.Stage({ container: document.createElement('div'), width, height, scale: { x: scale, y: scale }, listening: false });
        renderScene(stage, prepared.scene, resources, pageId);
        canvas = stage.toCanvas({ pixelRatio: 2 });
        const data = canvas.toDataURL('image/webp', .82);
        throwIfAborted(signal);
        cachePagePreview(actualKey, resources.key, resources.readyVersion, data, canvas.width * canvas.height);
        setPreview(data);
      } finally { if (canvas) { canvas.width = 0; canvas.height = 0; } stage?.destroy(); releaseScratch?.(); resources.release(); }
    }).catch(reason => { if (!signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => controller.abort();
    // The semantic key includes all rendering inputs. A different page's edit
    // must not cancel and rebuild this page's thumbnail.
  }, [previewKey, visible, retryKey]);
  const name = scene.pages[pageId]?.name ?? '页面';
  return <span ref={containerRef} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', maxWidth: '100%' }}>{preview
    ? <img className="page-preview" src={preview} width={width} height={height} alt={`${name}缩略图`} style={{ display: 'block', maxWidth: '100%', height: 'auto' }}/>
    : <span className={`page-preview ${error ? 'page-preview-error' : 'page-preview-loading'}`} title={error || undefined} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width, height, maxWidth: '100%', fontSize: 11, color: '#666', background: typeof scene.pages[pageId]?.background === 'string' ? scene.pages[pageId].background as string : '#f2f2f2' }}>{error ? (templateId ? '预览失败 · 点击重试' : '缩略图加载失败') : '加载预览…'}</span>}</span>;
}
