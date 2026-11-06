import React, { useState } from 'react';
import { fontFamilyFor, type ShapeStyle, type PosterSchemaVersion } from '@unidocs/doctype-poster';
import { DESIGN_PALETTES, SVG_RESOURCES, TEXT_PRESETS, svgDataUrl } from './library.js';
import { TemplatePanel } from './template-panel.js';
import { filterTemplates, TEMPLATE_CATEGORIES } from './template-catalog.js';
import type { TemplateApplication } from './template-loader.js';
import { ComponentPanel } from './component-panel.js';
import type { ComponentKind } from './component-library.js';
import type { PosterSession } from './session.js';
import { ILLUSTRATION_RESOURCES } from './illustration-library.js';
import { IllustrationCard } from './illustration-card.js';

export const TOOL_TABS = [['templates', 'grid', '设计'], ['elements', 'shape', '素材'], ['text', 'text', '文字'], ['icons', 'shape', '图标'], ['badges', 'bulk', '标签'], ['uploads', 'image', '上传'], ['styles', 'palette', '配色'], ['draw', 'pen', '绘图'], ['widgets', 'chart', '组件'], ['bulk', 'bulk', '批量'], ['layers', 'layers', '图层']] as const;
export interface ResourceProps {
  schemaVersion: PosterSchemaVersion;
  templateSession?: PosterSession;
  targetPageId?: string;
  tab: string; loadingTemplate?: string | null; loadingIllustration?: string | null; extraPanel?: React.ReactNode; uploadGallery?: React.ReactNode; foodAssetPanel?(query: string): React.ReactNode; layers: React.ReactNode; elementCount: number;
  onClose(): void; onTemplate(id: string, application?: TemplateApplication): void; onShape(kind: ShapeStyle['kind']): void;
  onKeyDown?(event: React.KeyboardEvent<HTMLElement>): void;
  onText(preset: typeof TEXT_PRESETS[number]): void;
  onSvg(resource: typeof SVG_RESOURCES[number]): void;
  onIllustration(id: string): void;
  onPalette(colors: readonly string[]): void; onColor(color: string): void;
  onUpload(): void; onImport(): void; onComponent(kind: ComponentKind, id: string): void; onImportComponent(): void;
}
export function ResourcePanel(p: ResourceProps) {
  const [query, setQuery] = useState(''), [category, setCategory] = useState('全部');
  const matches = (value: string) => value.toLocaleLowerCase().includes(query.toLocaleLowerCase());
  const categories = p.tab === 'templates' ? TEMPLATE_CATEGORIES : [...(p.foodAssetPanel ? ['餐饮食品'] : []), ...new Set([...ILLUSTRATION_RESOURCES, ...SVG_RESOURCES].map(r => r.category))];
  const templates = filterTemplates(query, category);
  const resources = SVG_RESOURCES.filter(r => matches(`${r.name} ${r.category} ${r.tags.join(' ')}`) && (category === '全部' || !categories.includes(category) || r.category === category));
  const illustrations = ILLUSTRATION_RESOURCES.filter(r => matches(`${r.name} ${r.category} ${r.tags.join(' ')}`) && (category === '全部' || !categories.includes(category) || r.category === category));
  return <aside className="resources" id="poster-resources" data-editor-panel="resources" aria-labelledby="poster-resources-heading" onKeyDown={p.onKeyDown}>
    <div className="panel-heading"><button className="resource-close" aria-label="收起素材面板" onClick={p.onClose}>×</button><h2 id="poster-resources-heading" tabIndex={-1}>{p.tab === 'templates' ? '找到你的设计灵感' : p.tab === 'elements' ? '让创意更有表现力' : p.tab === 'text' ? '文字' : p.tab === 'icons' ? '每个部件，都能编辑' : p.tab === 'badges' ? '让信息更醒目' : p.tab === 'styles' ? '颜色与风格' : p.tab === 'layers' ? '图层' : p.tab === 'draw' ? '绘图工具' : p.tab === 'widgets' ? '图表与布局' : p.tab === 'bulk' ? '批量创建设计' : '上传内容'}</h2><p>{p.tab === 'templates' ? '从可自由编辑的模板开始。' : p.tab === 'elements' ? '形状、插画与装饰，随心搭配。' : p.tab === 'layers' ? `${p.elementCount} 个元素 · 可开启多选模式` : p.tab === 'styles' ? '一组好颜色，赋予设计新的个性。' : p.tab === 'text' ? '从图层选择文字，在属性中打开文字编辑。' : p.tab === 'bulk' ? '连接文字与数据，一次生成多个版本。' : '把你的照片与作品带进设计。'}</p></div>
    {['templates', 'elements'].includes(p.tab) && <><div className="search-field"><span aria-hidden="true">⌕</span><input aria-label={p.tab === 'templates' ? '搜索模板' : '搜索素材'} placeholder={p.tab === 'templates' ? '搜索模板、用途、风格' : '搜索食物、植物、装饰…'} value={query} onChange={e => setQuery(e.target.value)}/>{query && <button aria-label="清空搜索" onClick={() => setQuery('')}>×</button>}</div><div className="filter-chips">{['全部', ...categories].map(c => <button key={c} className={(category === c || (c === '全部' && !categories.includes(category))) ? 'active' : ''} onClick={() => setCategory(c)}>{c}</button>)}</div></>}
    {p.tab === 'templates' && <TemplatePanel schemaVersion={p.schemaVersion} session={p.templateSession} targetPageId={p.targetPageId} templates={templates} filterKey={JSON.stringify([query, category])} loadingTemplate={p.loadingTemplate} onTemplate={p.onTemplate} onImport={p.onImport}/>}
    {p.tab === 'elements' && <>
      {(category === '全部' || category === '餐饮食品' || !categories.includes(category)) && p.foodAssetPanel?.(query)}
      {category !== '餐饮食品' && <>
      <div className="section-label">基础形状 <span>可修改颜色</span></div><div className="shape-presets">{([['rect', '矩形', '▰'], ['ellipse', '圆形', '●'], ['line', '线条', '━'], ['triangle', '三角形', '▲'], ['diamond', '菱形', '◆'], ['star', '星形', '★'], ['arrow', '箭头', '➜']] as const).filter(([, name]) => !query || matches(name)).map(([kind, name, symbol]) => <button key={kind} aria-label={`添加${name}`} draggable onDragStart={event => { event.dataTransfer.effectAllowed = 'copy'; event.dataTransfer.setData('application/x-poster-resource', JSON.stringify({ kind: 'shape', id: kind })); }} onClick={() => p.onShape(kind)}><span className="shape-glyph">{symbol}</span>{name}</button>)}</div>
      {!!illustrations.length && <><div className="section-label">秋日市集 · 透明插画 <span>{illustrations.length} 个素材</span></div><div className="asset-grid">{illustrations.map(resource => <IllustrationCard key={resource.id} resource={resource} loadingId={p.loadingIllustration} onInsert={p.onIllustration}/>)}</div></>}
      {!!resources.length && <><div className="section-label">原创插画 <span>{resources.length} 个素材</span></div><div className="asset-grid">{resources.map(r => <button key={r.id} draggable onDragStart={event => { event.dataTransfer.effectAllowed = 'copy'; event.dataTransfer.setData('application/x-poster-resource', JSON.stringify({ kind: 'svg', id: r.id })); }} title={r.name} aria-label={`添加素材 ${r.name}`} onClick={() => p.onSvg(r)}><img src={svgDataUrl(r.svg)} alt="" loading="lazy"/><span>{r.name}</span></button>)}</div></>}
      {!resources.length && !illustrations.length && <p className="empty-state">没有找到匹配的插画。</p>}
      </>}
    </>}
    {p.tab === 'text' && <><button className="button primary full" onClick={() => p.onText(TEXT_PRESETS[0])}>＋ 添加文本框</button><ComponentPanel kind="text" schemaVersion={p.schemaVersion} onInsert={p.onComponent} onImport={p.onImportComponent}/><div className="section-label">默认文字样式</div><div className="text-presets">{TEXT_PRESETS.map(preset => <button key={preset.id} draggable onDragStart={event => { event.dataTransfer.effectAllowed = "copy"; event.dataTransfer.setData("application/x-poster-resource", JSON.stringify({ kind: "text", id: preset.id })); }} onClick={() => p.onText(preset)} style={{ fontSize: Math.min(preset.fontSize / 2, 27), fontWeight: preset.bold ? 700 : 400, fontFamily: fontFamilyFor(preset.fontId ?? (preset.bold ? 'noto-bold' : 'noto-regular')), color: preset.fill }}>{preset.name}<span>＋</span></button>)}</div><div className="font-preview"><span>Aa</span><strong>衬线与无衬线</strong><small>思源宋体 · 思源黑体 · Bodoni Moda · DM Sans</small></div></>}
    {p.tab === 'uploads' && <><button className="button primary full" onClick={p.onUpload}>↑ 上传图片</button><button className="upload-box" onClick={p.onUpload}><span className="upload-symbol">▧</span><strong>添加照片或图片</strong><span>PNG、JPEG、WebP · 单张 5 MiB</span></button><p className="panel-tip">上传的图片随设计保存。选中图片后可裁剪、调色和替换。</p><button className="plain-button full" onClick={p.onImport}>导入可编辑 .poster 文件</button></>}
    {p.tab === 'styles' && <><div className="section-label">精选调色板 <span>应用到当前页</span></div><div className="palette-list">{DESIGN_PALETTES.map(palette => <div key={palette.id} className="palette-card"><button className="palette-title" onClick={() => p.onPalette(palette.colors)} aria-label={`应用配色 ${palette.name}`}><strong>{palette.name}</strong><span>应用 →</span></button><div className="swatches">{palette.colors.map(color => <button key={color} style={{ background: color }} aria-label={`使用颜色 ${color}`} title={color} onClick={() => p.onColor(color)}/>)}</div></div>)}</div><p className="panel-tip">点击色块修改所选元素颜色；未选择元素时修改页面背景。应用整组配色可撤销。</p></>}
    {["icons", "badges"].includes(p.tab) && <ComponentPanel key={p.tab} schemaVersion={p.schemaVersion} kind={p.tab === "text" ? "text" : p.tab === "icons" ? "icon" : "badge"} onInsert={p.onComponent} onImport={p.onImportComponent}/>}
    {p.tab === 'uploads' && p.uploadGallery}
    {p.extraPanel}
    {p.tab === 'layers' && <div className="layer-list">{p.layers}</div>}
  </aside>;
}
