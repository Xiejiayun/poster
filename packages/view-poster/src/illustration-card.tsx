import React, { useEffect, useState } from 'react';
import { loadPhotoResource, type PhotoResource } from './photo-library.js';
import './illustration-card.css';

export function IllustrationCard({ resource, loadingId, onInsert }: { resource: PhotoResource; loadingId?: string | null; onInsert(id: string): void }) {
  const [url, setUrl] = useState(''), [error, setError] = useState(''), [loading, setLoading] = useState(true), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true, objectUrl = '';
    setLoading(true); setError(''); setUrl('');
    void loadPhotoResource(resource.id).then(loaded => {
      if (!active) return;
      objectUrl = URL.createObjectURL(new Blob([Uint8Array.from(loaded.bytes)], { type: loaded.asset.mediaType }));
      setUrl(objectUrl); setLoading(false);
    }, reason => { if (active) { setError(reason instanceof Error ? reason.message : String(reason)); setLoading(false); } });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [resource.id, attempt]);
  const busy = loading || !!loadingId;
  return <button className="illustration-card" data-testid={`illustration-${resource.id}`} title={error || `${resource.name} · 透明插画`} disabled={busy}
    aria-label={error ? `重试加载 ${resource.name}` : `添加素材 ${resource.name}`} aria-busy={loading || loadingId === resource.id}
    draggable={!busy && !!url} onDragStart={event => { if (busy || !url) { event.preventDefault(); return; } event.dataTransfer.effectAllowed = 'copy'; event.dataTransfer.setData('application/x-poster-resource', JSON.stringify({ kind: 'illustration', id: resource.id })); }}
    onClick={() => error ? setAttempt(value => value + 1) : onInsert(resource.id)}>
    <span className="illustration-preview">{url ? <img src={url} alt="" draggable={false}/> : <span>{error ? '加载失败，点击重试' : '加载中…'}</span>}</span>
    <span>{loadingId === resource.id ? '正在添加…' : resource.name}</span>
  </button>;
}
