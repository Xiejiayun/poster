import React, { useEffect, useState } from 'react';
import type { DraftAsset, LocalAssetBytes, PosterDraftScene } from '@unidocs/doctype-poster';

function AssetPreview({ asset, bytes }: { asset: DraftAsset; bytes: Uint8Array }) {
  const [url, setUrl] = useState('');
  useEffect(() => { const value = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: asset.mediaType })); setUrl(value); return () => URL.revokeObjectURL(value); }, [asset.mediaType, bytes]);
  return url ? <img src={url} alt=""/> : <span>加载中</span>;
}
export function AssetGallery({ scene, bytes, onInsert }: { scene: PosterDraftScene; bytes: LocalAssetBytes; onInsert(id: string): void }) {
  const names = Object.fromEntries(Object.values(scene.elements).flatMap(e => e.type === 'image' && e.assetId ? [[e.assetId, e.name]] : []));
  return <><div className="section-label">当前设计的图片 <span>{Object.keys(scene.assets).length} 项</span></div><div className="asset-grid">{Object.entries(scene.assets).map(([id, asset]) => <button key={id} draggable onDragStart={event => { event.dataTransfer.effectAllowed = "copy"; event.dataTransfer.setData("application/x-poster-resource", JSON.stringify({ kind: "asset", id })); }} aria-label={`插入已有图片 ${names[id] ?? '图片'}`} title={names[id] ?? '图片'} onClick={() => onInsert(id)}>{bytes[id] && <AssetPreview asset={asset} bytes={bytes[id]}/>}<span>{names[id] ?? '图片'}</span></button>)}</div>{!Object.keys(scene.assets).length && <p className="empty-state">上传图片或添加插画后，即可在这里再次使用。</p>}</>;
}
