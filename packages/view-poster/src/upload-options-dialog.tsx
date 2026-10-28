import React, { useEffect, useRef, useState } from 'react';
import type { UploadMediaType, UploadOptions } from './render.js';

export function UploadOptionsDialog({ filename, reason, onChoose }: { filename: string; reason: string; onChoose(value: UploadOptions | null): void }) {
  const [mediaType, setMediaType] = useState<UploadMediaType>('image/png'), [quality, setQuality] = useState(.9), [maxDimension, setMaxDimension] = useState(4096);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null; panel.current?.querySelector<HTMLElement>('button')?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  return <div className="modal-backdrop export-backdrop" onClick={() => onChoose(null)}><div className="export-dialog" ref={panel} role="dialog" aria-modal="true" aria-label="上传图片处理" onClick={event => event.stopPropagation()} onKeyDown={event => {
    event.stopPropagation();
    if (event.key === 'Escape') { event.preventDefault(); onChoose(null); }
    if (event.key === 'Tab') {
      const items = [...panel.current!.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled)')], first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  }}>
    <button className="dialog-close" aria-label="取消图片处理" onClick={() => onChoose(null)}>×</button><h2>处理上传图片</h2><p>{filename}</p><p className="panel-tip">{reason} 继续后会按图片方向校正并转为 sRGB。</p>
    <label>保存格式<select aria-label="上传图片保存格式" value={mediaType} onChange={event => setMediaType(event.target.value as UploadMediaType)}><option value="image/png">PNG · 保留透明度</option><option value="image/jpeg">JPEG · 白色底图</option><option value="image/webp">WebP · 支持透明度</option></select></label>
    {mediaType !== 'image/png' && <label>图像质量 · {Math.round(quality * 100)}%<input aria-label="上传图片质量" type="range" min="10" max="100" value={Math.round(quality * 100)} onChange={event => setQuality(Number(event.target.value) / 100)}/></label>}
    <label>最大边长<select aria-label="上传图片最大边长" value={maxDimension} onChange={event => setMaxDimension(Number(event.target.value))}><option value={4096}>4096 px · 不放大</option><option value={2048}>2048 px</option><option value={1600}>1600 px</option><option value={1024}>1024 px</option></select></label>
    <p className="panel-tip">处理后图片需小于 5 MiB。JPEG 会把透明区域填成白色；降低尺寸或质量可能损失细节。</p>
    <button className="button primary full" onClick={() => onChoose({ strategy: 'normalize', mediaType, quality, maxDimension })}>按此设置添加图片</button><button className="plain-button full" onClick={() => onChoose(null)}>取消</button>
  </div></div>;
}
