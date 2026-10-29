import React, { useMemo, useState } from 'react';
import type { PosterSchemaVersion } from '@unidocs/doctype-poster';
import { createLibraryComponent, EDITABLE_COMPONENTS, type ComponentKind } from './component-library.js';
import { PagePreview } from './page-preview.js';

export function ComponentPanel({ kind, schemaVersion, onInsert, onImport }: { kind: ComponentKind; schemaVersion: PosterSchemaVersion; onInsert(kind: ComponentKind, id: string): void; onImport(): void }) {
  const [query, setQuery] = useState(''), [category, setCategory] = useState('全部');
  const catalog = EDITABLE_COMPONENTS.filter(item => item.kind === kind);
  const scenes = useMemo(() => new Map(EDITABLE_COMPONENTS.filter(item => item.kind === kind).map(item => [item.id, createLibraryComponent(kind, item.id, schemaVersion)])), [kind, schemaVersion]);
  const items = catalog.filter(item => `${item.name} ${item.category} ${item.tags.join(' ')}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()) && (category === '全部' || category === item.category));
  const label = kind === 'text' ? '文字组合' : kind === 'icon' ? '矢量图标' : '标签组件';
  return <section className={`component-library component-library-${kind}`} aria-label={label}>
    <div className="section-label">{label}<span>{catalog.length} 套 · 逐层可编辑</span></div>
    <p className="panel-tip">拖入画布或点击添加。选中组合后，在属性中选择文字或部件；双击文字即可改写。</p>
    <div className="search-field"><span aria-hidden="true">⌕</span><input aria-label={`搜索${label}`} placeholder={`搜索${label}、用途、风格`} value={query} onChange={event => setQuery(event.target.value)}/>{query && <button aria-label={`清空${label}搜索`} onClick={() => setQuery('')}>×</button>}</div>
    <div className="filter-chips">{['全部', ...new Set(catalog.map(item => item.category))].map(value => <button key={value} className={category === value ? 'active' : ''} onClick={() => setCategory(value)}>{value}</button>)}</div>
    <div className="component-grid">{items.map(item => <button key={item.id} className="component-card" draggable data-testid={`component-${item.id}`} aria-label={`添加${label} ${item.name}`} onClick={() => onInsert(kind, item.id)} onDragStart={event => { event.dataTransfer.effectAllowed = 'copy'; event.dataTransfer.setData('application/x-poster-resource', JSON.stringify({ kind: 'component', componentKind: kind, id: item.id })); }}>
      <span className="component-preview"><PagePreview scene={scenes.get(item.id)!} width={kind === 'icon' ? 68 : Math.min(260, 132 * item.width / item.height)}/></span><strong>{item.name}</strong><small>{item.category}</small>
    </button>)}</div>
    {!items.length && <p className="empty-state">没有匹配的组件，试试其他关键词。</p>}
    <button className="plain-button full" onClick={onImport}>导入 .poster 组件</button>
    <p className="panel-tip">自定义样式可用「导出所选组件」保存为文件，再导入其他设计。</p>
  </section>;
}
