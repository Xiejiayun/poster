import React, { useEffect, useRef, useState } from 'react';
import type { SvgDownloadPlan } from './export-options.js';

export function SvgDownloadDialog({ plan, pageLabels, sourceLabel, onDownload, onClose, onFinish }: {
  plan: SvgDownloadPlan; pageLabels: string[][]; sourceLabel: string;
  onDownload(file: { bytes: ArrayBuffer; filename: string; contentType: string }): Promise<unknown>;
  onClose(): void; onFinish(message: string): void;
}) {
  const [downloading, setDownloading] = useState(false), [completed, setCompleted] = useState(0);
  const panel = useRef<HTMLDivElement>(null), active = useRef(true), busy = useRef(false), released = useRef(false);
  const release = () => { if (!released.current) { released.current = true; plan.release(); } };
  useEffect(() => {
    active.current = true; const previous = document.activeElement as HTMLElement | null; panel.current?.querySelector<HTMLElement>('button')?.focus();
    return () => { active.current = false; release(); if (previous?.isConnected) previous.focus(); };
  }, []);
  const close = () => { release(); onClose(); };
  const download = async () => {
    if (busy.current) return; busy.current = true; panel.current?.focus(); setDownloading(true); let count = 0;
    try {
      for (const batch of plan.batches) {
        if (!active.current) return;
        const bytes = await batch.createBytes();
        if (!active.current) return;
        // The archive serializer returns its own exact ArrayBuffer; transferring it
        // avoids retaining a second whole ZIP alongside the current package.
        if (bytes.byteOffset !== 0 || bytes.byteLength !== bytes.buffer.byteLength) throw new Error('SVG ZIP 下载缓冲区大小无效');
        await onDownload({ filename: batch.filename, contentType: batch.contentType, bytes: bytes.buffer });
        count++; if (active.current) setCompleted(count);
      }
      if (active.current) onFinish(`已导出全部 ${count} 个 SVG ZIP · ${sourceLabel}`);
    } catch (reason) {
      if (active.current) onFinish(`SVG 分包下载未完成：已下载 ${count}/${plan.batches.length} 包，剩余 ${plan.batches.length - count} 包未完成。${reason instanceof Error ? reason.message : String(reason)}。可重新导出。`);
    } finally { release(); }
  };
  return <div className="modal-backdrop export-backdrop" onClick={() => { if (!downloading) close(); }}><div className="export-dialog" ref={panel} role="dialog" aria-modal="true" aria-label="SVG 分批下载" tabIndex={-1} onClick={event => event.stopPropagation()} onKeyDown={event => {
    event.stopPropagation();
    if (event.key === 'Escape' && !downloading) { event.preventDefault(); close(); }
    if (event.key === 'Tab') {
      const items = [...panel.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')], first = items[0], last = items.at(-1);
      if (!items.length) { event.preventDefault(); panel.current?.focus(); }
      else if (document.activeElement === panel.current) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  }}>
    <button className="dialog-close" aria-label="取消 SVG 分批下载" disabled={downloading} onClick={close}>×</button><h2>分批下载 SVG</h2><p className="panel-tip">{sourceLabel}的全部所选页面已验证。需要 {plan.batches.length} 个 ZIP，每包不超过 16 MiB；每份 SVG 都包含所需字体和图片。</p>
    <ul>{plan.batches.map((batch, index) => <li key={batch.filename}><strong>第 {index + 1} 包 · {(batch.byteLength / 1024 / 1024).toFixed(2)} MiB</strong><p>页面 {pageLabels[index].join('、')}</p></li>)}</ul>
    <p role="status">{downloading ? `正在下载 · 已完成 ${completed}/${plan.batches.length} 包` : '确认后将依次下载全部分包。'}</p>
    <button className="button primary full" disabled={downloading} onClick={() => void download()}>下载全部 {plan.batches.length} 包</button><button className="plain-button full" disabled={downloading} onClick={close}>取消</button>
  </div></div>;
}
