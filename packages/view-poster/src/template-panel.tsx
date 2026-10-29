import React, { useEffect, useMemo, useState } from 'react';
import { effectivePageSize, instantiateTemplate, POSTER_TEMPLATES, type PosterSchemaVersion } from '@unidocs/doctype-poster';
import { PagePreview } from './page-preview.js';
import { TemplateCover } from './template-cover.js';
import type { TemplateApplication } from './template-loader.js';
import type { PosterSession, ScenePreviewBasis } from './session.js';
import { canonicalScene } from './draft-codec.js';
import { prepareTemplateReplacementPreview, type TemplateReplacementPreview } from './template-preview.js';

interface TemplatePanelProps {
  templates: readonly typeof POSTER_TEMPLATES[number][];
  filterKey: string;
  schemaVersion?: PosterSchemaVersion;
  session?: PosterSession;
  targetPageId?: string;
  loadingTemplate?: string | null;
  onTemplate(id: string, application?: TemplateApplication): void;
  onImport(): void;
}

/** Browsing a set never changes the document; applying a page is an explicit action. */
export function TemplatePanel({ templates, filterKey, schemaVersion = 2, session, targetPageId, loadingTemplate, onTemplate, onImport }: TemplatePanelProps) {
  const [detailId, setDetailId] = useState<string | null>(null), [pageIndex, setPageIndex] = useState(0);
  const [sizePolicy, setSizePolicy] = useState<'adopt-source' | 'fit-current'>('adopt-source');
  const detail = POSTER_TEMPLATES.find(template => template.id === detailId);
  const detailScene = useMemo(() => detailId ? instantiateTemplate(detailId, schemaVersion) : null, [detailId, schemaVersion]);
  const busy = !!loadingTemplate;
  const requiresReplacementPreview = schemaVersion === 3 || schemaVersion === 4;
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [replacement, setReplacement] = useState<{ key: string; basis: ScenePreviewBasis; result: TemplateReplacementPreview } | null>(null);
  const [previewFailure, setPreviewFailure] = useState<{ key: string; message: string } | null>(null);
  // Session scenes are public and mutable. Inspect content on every render, then
  // recheck the session capability at publication and again at the actual click.
  const targetKey = detail && requiresReplacementPreview && session ? canonicalScene(session.scene) : '';
  const previewKey = JSON.stringify([detailId, pageIndex, sizePolicy, targetPageId, targetKey, previewAttempt,
    session?.baseVersionIdx, session?.readOnly, session?.pendingInput, session?.conflict, session?.saving, session?.preparing, session?.loading]);
  useEffect(() => {
    setReplacement(null); setPreviewFailure(null);
    if (!detailId || !requiresReplacementPreview || busy) return;
    if (!session || !targetPageId) { setPreviewFailure({ key: previewKey, message: '当前页面尚未加载，无法生成替换预览。' }); return; }
    const controller = new AbortController(); let basis: ScenePreviewBasis | undefined;
    try {
      const input = session.captureScenePreview(); basis = input.basis;
      void prepareTemplateReplacementPreview(input, targetPageId, detailId, { mode: 'replace-page', pageIndex, sizePolicy }, { signal: controller.signal })
        .then(result => {
          if (controller.signal.aborted) { result.release(); return; }
          if (!session.isScenePreviewCurrent(input.basis)) { result.release(); throw new Error('目标页面已变化，请重新生成预览。'); }
          setPreviewFailure(null);
          setReplacement({ key: previewKey, basis: input.basis, result });
        }).catch(error => {
          session.releaseScenePreview(input.basis);
          if (!controller.signal.aborted) setPreviewFailure({ key: previewKey, message: error instanceof Error ? error.message : String(error) });
        });
    } catch (error) { setPreviewFailure({ key: previewKey, message: error instanceof Error ? error.message : String(error) }); }
    return () => { controller.abort(); if (basis) session.releaseScenePreview(basis); };
  }, [previewKey, session, busy, schemaVersion, requiresReplacementPreview]);
  const replacementCurrent = replacement?.key === previewKey && !!session?.isScenePreviewCurrent(replacement.basis);
  useEffect(() => {
    if (replacement?.key === previewKey && !replacementCurrent) {
      replacement.result.release(); session?.releaseScenePreview(replacement.basis); setReplacement(null);
      setPreviewFailure({ key: previewKey, message: '目标页面已变化，请重新生成预览。' });
    }
  }, [replacement, replacementCurrent, previewKey, session]);
  const previewError = previewFailure?.key === previewKey ? previewFailure.message
    : replacement?.key === previewKey && !replacementCurrent ? '目标页面已变化，请重新生成预览。' : '';
  const sizeChoice = requiresReplacementPreview && <label className="template-size-policy">替换页面尺寸<select aria-label="模板替换尺寸策略" disabled={busy} value={sizePolicy} onChange={event => setSizePolicy(event.target.value as typeof sizePolicy)}><option value="adopt-source">采用模板页面尺寸</option><option value="fit-current">保持当前页尺寸并等比适配</option></select></label>;
  useEffect(() => { setDetailId(null); }, [filterKey]);
  if (detail) {
    const scene = detailScene!, pageId = scene.pageOrder[pageIndex], count = scene.pageOrder.length, size = effectivePageSize(scene, pageId);
    return <section className="template-detail" data-testid="template-detail" aria-label={`${detail.name}模板详情`}>
      <button className="plain-button template-back" data-testid="template-detail-back" disabled={busy} onClick={() => setDetailId(null)}>← 返回模板</button>
      <h3>{detail.name}</h3>
      <p className="template-description">{detail.description}</p>
      <div className="template-detail-meta"><span>{count} 页{count > 1 ? '成套设计' : '设计'}</span><span>模板 {size.width} × {size.height} px</span></div>
      {requiresReplacementPreview && sizeChoice}
      {requiresReplacementPreview ? <>
        <div className="template-selected-preview" data-testid="template-replacement-preview" aria-label="替换当前页后的实际预览" aria-busy={!replacementCurrent && !previewError}>
          {replacementCurrent ? <img className="page-preview" src={replacement!.result.image.url} width={replacement!.result.image.width} height={replacement!.result.image.height} alt="替换当前页后的实际预览"/>
            : <span>{previewError ? '替换预览不可用' : '正在生成替换预览…'}</span>}
        </div>
        {replacementCurrent && <p className="template-page-caption" data-testid="template-replacement-size">替换后：{effectivePageSize(replacement!.result.scene, replacement!.result.pageId).width} × {effectivePageSize(replacement!.result.scene, replacement!.result.pageId).height} px</p>}
        {previewError && <p className="template-preview-error" role="alert">{previewError} <button className="plain-button" disabled={busy} onClick={() => setPreviewAttempt(value => value + 1)}>重新生成预览</button></p>}
      </> : <div className="template-selected-preview" aria-label={`第 ${pageIndex + 1} 页预览`}>
        <PagePreview scene={scene} pageId={pageId} templateId={detail.id} retryKey={loadingTemplate === detail.id} width={Math.min(220, 270 * size.width / size.height)}/>
      </div>}
      <p className="template-page-caption" aria-live="polite">{pageIndex + 1} / {count} · {scene.pages[pageId].name}</p>
      {count > 1 && <div className="template-page-choices" aria-label="模板内的页面">
        {scene.pageOrder.map((id, index) => { const pageSize = effectivePageSize(scene, id); return <button key={id} className={index === pageIndex ? 'template-page-choice active' : 'template-page-choice'} data-testid={`template-page-${index}`} aria-label={`预览第 ${index + 1} 页 ${scene.pages[id].name}`} aria-pressed={index === pageIndex} disabled={busy} onClick={() => setPageIndex(index)}>
          <span className="template-page-art"><PagePreview scene={scene} pageId={id} templateId={detail.id} retryKey={loadingTemplate === detail.id} width={Math.min(92, 112 * pageSize.width / pageSize.height)}/></span>
          <span>{index + 1}. {scene.pages[id].name}</span>
        </button>; })}
      </div>}
      <div className="template-detail-actions" aria-busy={busy}>
        {count > 1 && <button className="button primary full" data-testid="template-insert-all" disabled={busy} onClick={() => onTemplate(detail.id, { mode: 'insert-pages' })}>{busy ? '正在载入…' : `添加全部 ${count} 页`}</button>}
        <div className="template-page-actions">
          <button className="plain-button" data-testid="template-replace-page" disabled={busy || (requiresReplacementPreview && !replacementCurrent)} onClick={() => {
            if (requiresReplacementPreview && (!replacement || replacement.key !== previewKey || !session?.isScenePreviewCurrent(replacement.basis))) { setPreviewFailure({ key: previewKey, message: '目标页面已变化，请重新生成预览。' }); return; }
            onTemplate(detail.id, { mode: 'replace-page', pageIndex, ...(requiresReplacementPreview ? { sizePolicy } : {}) });
          }}>替换当前页</button>
          <button className="plain-button" data-testid="template-insert-page" disabled={busy} onClick={() => onTemplate(detail.id, { mode: 'insert-pages', pageIndex })}>添加选中页</button>
        </div>
        <p>{requiresReplacementPreview ? '添加的页面保留模板各页尺寸。空白设计采用模板尺寸，新页面默认值保持不变；所有操作均可撤销。' : '添加到当前页之后。空白设计直接使用模板尺寸，所有操作均可撤销。'}</p>
      </div>
    </section>;
  }
  return <>
    {sizeChoice}
    <div className="section-label">为你精选 <span>{templates.length} 个模板</span></div>
    <div className="template-grid">{templates.map((template, index) => {
      const count = 'pageCount' in template ? template.pageCount : 1;
      return <button key={template.id} className="design-template" disabled={busy} aria-busy={loadingTemplate === template.id} aria-label={`${count > 1 || requiresReplacementPreview ? '查看模板' : '应用模板'} ${template.name}${count > 1 ? ` · ${count} 页` : ''}`} data-testid={template.id === 'autumn-market' ? 'apply-template' : `template-${template.id}`} onClick={() => { if (count > 1 || requiresReplacementPreview) { setPageIndex(0); setDetailId(template.id); } else onTemplate(template.id); }}>
        <div className={`template-art template-art-${index % 4}`}>
          <TemplateCover retryKey={loadingTemplate === template.id} template={template} width={Math.min(140, 170 * template.width / template.height)}/>
          {count > 1 && <span className="template-page-count">▤ {count} 页</span>}
        </div>
        <span>{loadingTemplate === template.id ? '正在载入…' : template.name}</span>
        <small>{template.category} · {template.width} × {template.height}</small>
      </button>;
    })}</div>
    {!templates.length && <p className="empty-state">没有找到匹配的模板，试试其他关键词。</p>}
    <button className="plain-button full" onClick={onImport}>导入 .poster 设计</button>
  </>;
}
