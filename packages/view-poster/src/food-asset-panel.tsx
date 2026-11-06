import React, { useEffect, useRef, useState } from 'react';
import type { FoodAssetPack } from './food-asset-pack.js';
import { foodAssetStyleLabel } from './food-asset-presentation.js';
import './food-asset-panel.css';

const PAGE_SIZE = 24;
const TYPES = { photography: '摄影', illustration_2d: '平面插画', realistic_cutout: '写实透明素材', render_3d: '3D 素材' } as const;
type Resource = FoodAssetPack['assets'][number];

function FoodAssetCard({ pack, resource, loadingId, blocked, onInsert }: {
  pack: FoodAssetPack; resource: Resource; loadingId: string | null; blocked: boolean; onInsert(id: string): void;
}) {
  const [url, setUrl] = useState(''), [error, setError] = useState(''), [loading, setLoading] = useState(true), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController(); let objectUrl = '';
    setUrl(''); setError(''); setLoading(true);
    void pack.loadThumbnail(resource.id, { signal: abort.signal }).then(loaded => {
      if (abort.signal.aborted) return;
      objectUrl = URL.createObjectURL(new Blob([Uint8Array.from(loaded.bytes)], { type: loaded.asset.mediaType }));
      setUrl(objectUrl); setLoading(false);
    }, reason => {
      if (abort.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : String(reason)); setLoading(false);
    });
    return () => { abort.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [pack, resource.id, attempt]);
  const busy = blocked || !!loadingId || loading;
  return <button className="food-asset-card" data-testid={`food-asset-${resource.id}`} disabled={busy}
    aria-label={error ? `重试餐饮预览 ${resource.name}` : `添加餐饮素材 ${resource.name}`} aria-busy={loading || loadingId === resource.id}
    title={error || `${resource.name} · ${resource.style} · ${resource.width} × ${resource.height}`}
    draggable={!busy && !!url} onDragStart={event => {
      if (busy || !url) { event.preventDefault(); return; }
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData('application/x-poster-resource', JSON.stringify({ kind: 'food-asset', id: resource.id }));
    }} onClick={() => error ? setAttempt(value => value + 1) : onInsert(resource.id)}>
    <span className={`food-asset-preview${resource.transparent ? ' transparent' : ''}`}>
      {url ? <img src={url} alt="" draggable={false}/> : <span>{error ? '预览失败，点击重试' : '加载预览…'}</span>}
    </span>
    <span className="food-asset-name">{loadingId === resource.id ? '正在添加…' : resource.name}</span>
    <small>{resource.transparent ? '透明' : '摄影'} · {resource.width} × {resource.height}</small>
  </button>;
}

export interface FoodAssetPanelProps {
  pack: FoodAssetPack | null;
  loading: boolean;
  error: string;
  globalQuery?: string;
  loadingId: string | null;
  blocked: boolean;
  onRetry(): void;
  onInsert(id: string): void;
}

/** Decode one page of previews; full image bytes are fetched only on insertion. */
export function FoodAssetPanel({ pack, loading, error, globalQuery = '', loadingId, blocked, onRetry, onInsert }: FoodAssetPanelProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [category, setCategory] = useState('all'), [type, setType] = useState('all'), [style, setStyle] = useState('all'), [page, setPage] = useState(0);
  useEffect(() => { setCategory('all'); setType('all'); setStyle('all'); setPage(0); }, [pack]);
  useEffect(() => { setPage(0); }, [globalQuery]);
  const categories = [...new Set(pack?.assets.map(resource => resource.category) ?? [])];
  const styles = [...new Set(pack?.assets.filter(resource => type === 'all' || resource.type === type).map(foodAssetStyleLabel) ?? [])];
  const needle = globalQuery.trim().toLocaleLowerCase();
  const filtered = pack?.assets.filter(resource => (category === 'all' || resource.category === category)
    && (type === 'all' || resource.type === type) && (style === 'all' || foodAssetStyleLabel(resource) === style)
    && `${resource.id} ${resource.name} ${resource.category} ${foodAssetStyleLabel(resource)} ${resource.style} ${resource.tags.join(' ')}`.toLocaleLowerCase().includes(needle)) ?? [];
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE)), currentPage = Math.min(page, pages - 1);
  const visible = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const photographyCount = pack?.assets.filter(resource => resource.type === 'photography').length ?? 0;
  const transparentCount = pack?.assets.filter(resource => resource.transparent).length ?? 0;
  const goTo = (next: number) => { setPage(next); heading.current?.focus(); heading.current?.scrollIntoView({ block: 'nearest' }); };
  return <section className="food-asset-panel" data-testid="food-asset-panel" aria-labelledby="food-asset-heading">
    <div className="food-asset-heading"><h3 id="food-asset-heading" ref={heading} tabIndex={-1}>餐饮食品</h3></div>
    {loading && <p className="food-pack-status" role="status">正在加载餐饮素材库…</p>}
    {error && <div className="food-pack-error" role="alert"><p>{error}</p><button className="button secondary full" disabled={loading} onClick={onRetry}>重新加载餐饮素材库</button></div>}
    {pack && <>
      <p className="food-pack-status" data-testid="food-pack-status" role="status">{pack.assets.length} 张 · {photographyCount} 摄影 · {transparentCount} 透明</p>
      <div className="food-asset-filters">
        <label>分类<select aria-label="餐饮分类" value={category} onChange={event => { setCategory(event.target.value); setPage(0); }}><option value="all">全部分类</option>{categories.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        <label>类型<select aria-label="餐饮类型" value={type} onChange={event => { setType(event.target.value); setStyle('all'); setPage(0); }}><option value="all">全部类型</option>{Object.entries(TYPES).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
        <label className="food-asset-style">风格<select aria-label="餐饮风格" value={style} onChange={event => { setStyle(event.target.value); setPage(0); }}><option value="all">全部风格</option>{styles.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      </div>
      <p className="food-asset-results" aria-live="polite">找到 {filtered.length} 张 · 第 {currentPage + 1} / {pages} 页</p>
      {visible.length ? <div className="food-asset-grid">{visible.map(resource => <FoodAssetCard key={resource.id} pack={pack} resource={resource} loadingId={loadingId} blocked={blocked || loading} onInsert={onInsert}/>)}</div> : <p className="empty-state">没有找到匹配的餐饮素材。</p>}
      {pages > 1 && <nav className="food-asset-pagination" aria-label="餐饮素材分页"><button className="plain-button" aria-label="上一页餐饮素材" disabled={currentPage === 0} onClick={() => goTo(currentPage - 1)}>← 上一页</button><span>{currentPage + 1} / {pages}</span><button className="plain-button" aria-label="下一页餐饮素材" disabled={currentPage + 1 === pages} onClick={() => goTo(currentPage + 1)}>下一页 →</button></nav>}
    </>}
  </section>;
}
