import React, { useEffect, useRef, useState } from 'react';
import Konva from 'konva';
import type { LocalAssetBytes, PosterDraftScene } from '@unidocs/doctype-poster';
import { prepareFonts, prepareImages, renderScene } from './render.js';
import { materializePhotoTemplate } from './photo-library.js';

const EMPTY_BYTES: LocalAssetBytes = {};
export interface PagePreviewProps { scene: PosterDraftScene; pageId?: string; bytes?: LocalAssetBytes; width?: number; templateId?: string; retryKey?: boolean }

/** A detached stage keeps previews identical to export without adding interactive canvases to the editor. */
export function PagePreview({ scene, pageId = scene.pageOrder[0], bytes = EMPTY_BYTES, width = 140, templateId, retryKey }: PagePreviewProps) {
  const [preview, setPreview] = useState(''), [error, setError] = useState('');
  const containerRef = useRef<HTMLSpanElement>(null), [visible, setVisible] = useState(false);
  useEffect(() => { const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)), { rootMargin: '100px' }); if (containerRef.current) observer.observe(containerRef.current); return () => observer.disconnect(); }, []);
  const scale = width / scene.pageSize.width, height = scene.pageSize.height * scale;
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let stage: Konva.Stage | undefined;
    setPreview(''); setError('');
    void (async () => {
      await prepareFonts();
      const prepared = templateId ? await materializePhotoTemplate(scene, templateId) : { scene, assets: bytes };
      const images = await prepareImages(prepared.scene, prepared.assets, pageId);
      if (cancelled) return;
      const container = document.createElement('div');
      stage = new Konva.Stage({ container, width, height, scale: { x: scale, y: scale }, listening: false });
      renderScene(stage, prepared.scene, images, pageId);
      const data = stage.toDataURL({ pixelRatio: 2 });
      if (!cancelled) setPreview(data);
    })().catch(reason => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => { stage?.destroy(); stage = undefined; });
    return () => { cancelled = true; stage?.destroy(); stage = undefined; };
  }, [scene, pageId, bytes, width, height, scale, visible, templateId, retryKey]);
  const name = scene.pages[pageId]?.name ?? '页面';
  return <span ref={containerRef} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', maxWidth: '100%' }}>{preview
    ? <img className="page-preview" src={preview} width={width} height={height} alt={`${name}缩略图`} style={{ display: 'block', maxWidth: '100%', height: 'auto' }}/>
    : <span className={`page-preview ${error ? 'page-preview-error' : 'page-preview-loading'}`} title={error || undefined} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width, height, maxWidth: '100%', fontSize: 11, color: '#666', background: scene.pages[pageId]?.background ?? '#f2f2f2' }}>{error ? (templateId ? '预览失败 · 点击重试' : '缩略图加载失败') : '加载预览…'}</span>}</span>;
}
