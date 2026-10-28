import React, { useEffect, useMemo, useState } from 'react';
import { instantiateTemplate, POSTER_TEMPLATES } from '@unidocs/doctype-poster';
import { PagePreview } from './page-preview.js';
import type { TemplateApplication } from './template-loader.js';

interface TemplatePanelProps {
  templates: readonly typeof POSTER_TEMPLATES[number][];
  filterKey: string;
  loadingTemplate?: string | null;
  onTemplate(id: string, application?: TemplateApplication): void;
  onImport(): void;
}

/** Browsing a set never changes the document; applying a page is an explicit action. */
export function TemplatePanel({ templates, filterKey, loadingTemplate, onTemplate, onImport }: TemplatePanelProps) {
  const scenes = useMemo(() => new Map(POSTER_TEMPLATES.map(template => [template.id, instantiateTemplate(template.id)])), []);
  const [detailId, setDetailId] = useState<string | null>(null), [pageIndex, setPageIndex] = useState(0);
  const detail = POSTER_TEMPLATES.find(template => template.id === detailId);
  const busy = !!loadingTemplate;
  useEffect(() => { setDetailId(null); }, [filterKey]);
  if (detail) {
    const scene = scenes.get(detail.id)!, pageId = scene.pageOrder[pageIndex], count = scene.pageOrder.length;
    return <section className="template-detail" data-testid="template-detail" aria-label={`${detail.name}模板详情`}>
      <button className="plain-button template-back" data-testid="template-detail-back" disabled={busy} onClick={() => setDetailId(null)}>← 返回模板</button>
      <h3>{detail.name}</h3>
      <p className="template-description">{detail.description}</p>
      <div className="template-detail-meta"><span>{count} 页成套设计</span><span>{detail.width} × {detail.height} px</span></div>
      <div className="template-selected-preview" aria-label={`第 ${pageIndex + 1} 页预览`}>
        <PagePreview scene={scene} pageId={pageId} templateId={detail.id} retryKey={loadingTemplate === detail.id} width={Math.min(220, 270 * detail.width / detail.height)}/>
      </div>
      <p className="template-page-caption" aria-live="polite">{pageIndex + 1} / {count} · {scene.pages[pageId].name}</p>
      <div className="template-page-choices" aria-label="模板内的页面">
        {scene.pageOrder.map((id, index) => <button key={id} className={index === pageIndex ? 'template-page-choice active' : 'template-page-choice'} data-testid={`template-page-${index}`} aria-label={`预览第 ${index + 1} 页 ${scene.pages[id].name}`} aria-pressed={index === pageIndex} disabled={busy} onClick={() => setPageIndex(index)}>
          <span className="template-page-art"><PagePreview scene={scene} pageId={id} templateId={detail.id} retryKey={loadingTemplate === detail.id} width={Math.min(92, 112 * detail.width / detail.height)}/></span>
          <span>{index + 1}. {scene.pages[id].name}</span>
        </button>)}
      </div>
      <div className="template-detail-actions" aria-busy={busy}>
        <button className="button primary full" data-testid="template-insert-all" disabled={busy} onClick={() => onTemplate(detail.id, { mode: 'insert-pages' })}>{busy ? '正在载入…' : `添加全部 ${count} 页`}</button>
        <div className="template-page-actions">
          <button className="plain-button" data-testid="template-replace-page" disabled={busy} onClick={() => onTemplate(detail.id, { mode: 'replace-page', pageIndex })}>替换当前页</button>
          <button className="plain-button" data-testid="template-insert-page" disabled={busy} onClick={() => onTemplate(detail.id, { mode: 'insert-pages', pageIndex })}>添加选中页</button>
        </div>
        <p>添加到当前页之后。空白设计直接使用模板尺寸，所有操作均可撤销。</p>
      </div>
    </section>;
  }
  return <>
    <div className="section-label">为你精选 <span>{templates.length} 个模板</span></div>
    <div className="template-grid">{templates.map((template, index) => {
      const scene = scenes.get(template.id)!, count = scene.pageOrder.length;
      return <button key={template.id} className="design-template" disabled={busy} aria-busy={loadingTemplate === template.id} aria-label={`${count > 1 ? '查看模板' : '应用模板'} ${template.name}${count > 1 ? ` · ${count} 页` : ''}`} data-testid={template.id === 'autumn-market' ? 'apply-template' : `template-${template.id}`} onClick={() => { if (count > 1) { setPageIndex(0); setDetailId(template.id); } else onTemplate(template.id); }}>
        <div className={`template-art template-art-${index % 4}`}>
          <PagePreview retryKey={loadingTemplate === template.id} templateId={template.id} scene={scene} width={Math.min(140, 170 * template.width / template.height)}/>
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
