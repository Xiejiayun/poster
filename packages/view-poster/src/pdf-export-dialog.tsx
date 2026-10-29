import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import type { PdfEditorTask, PdfEditorState } from './pdf-editor-task.js';

export function pdfOutcomeMessage(state: PdfEditorState): string {
  const result = state.outcome;
  if (!result) return '';
  const count = result.total ? `已完成 ${result.completed}/${result.total} 个文件的下载请求` : '尚未下载文件';
  const prefix = result.status === 'completed' ? `PDF 导出完成 · ${state.sourceLabel}` : result.status === 'cancelled' ? 'PDF 导出已取消' : 'PDF 导出未完成';
  return `${prefix}，${count}。${result.uncertainFilename ? `${result.uncertainFilename} 的下载结果无法确认，请检查下载记录后再重试。` : ''}${result.status === 'failed' && result.message ? result.message : ''}`;
}
export function PdfExportDialog({ task, onClose, onFinish }: { task: PdfEditorTask; onClose(): void; onFinish(message: string): void }) {
  const state = useSyncExternalStore(task.subscribe, () => task.state), panel = useRef<HTMLDivElement>(null);
  const notified = useRef(false);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => { task.cancel(); if (previous?.isConnected) previous.focus(); };
  }, [task]);
  useEffect(() => { if (state.phase === 'finished' && !notified.current) { notified.current = true; onFinish(pdfOutcomeMessage(state)); } }, [state, onFinish]);
  useEffect(() => { if (!panel.current?.contains(document.activeElement) || document.activeElement?.matches(':disabled')) panel.current?.focus(); }, [state.phase, state.cancelling]);
  const close = () => { if (state.phase === 'finished') onClose(); else { panel.current?.focus(); task.cancel(); } };
  const progress = state.download, preparation = state.preparation;
  const status = state.phase === 'finished' ? pdfOutcomeMessage(state) : state.cancelling ? '正在取消。已发送的下载请求会等待结束，之后停止。'
    : state.phase === 'downloading' ? `${progress?.phase === 'downloading' ? '正在下载' : '正在生成'} · 已完成 ${progress?.completed ?? 0}/${state.plan!.batches.length} 个文件`
    : state.phase === 'preparing' ? preparation ? `正在预检全部所选页面 · ${preparation.completedPages}/${preparation.totalPages}` : '正在准备页面资源…'
    : '请查看以下预检结果，确认后依次下载全部文件。';
  return <div className="modal-backdrop export-backdrop"><div className="export-dialog pdf-export-dialog" role="dialog" aria-modal="true" aria-label="PDF 导出预检" tabIndex={-1} ref={panel} onKeyDown={event => {
    event.stopPropagation();
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (event.key === 'Tab') {
      const items = [...panel.current!.querySelectorAll<HTMLElement>('button:not(:disabled),summary')], first = items[0], last = items.at(-1);
      if (!items.length) { event.preventDefault(); panel.current?.focus(); }
      else if (document.activeElement === panel.current) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  }}>
    <button className="dialog-close" aria-label={state.phase === 'finished' ? '关闭 PDF 导出' : '取消 PDF 导出'} disabled={state.cancelling && state.phase !== 'finished'} onClick={close}>×</button>
    <h2>{state.phase === 'finished' ? 'PDF 导出结果' : 'PDF 导出预检'}</h2>
    <p className="panel-tip">{state.sourceLabel ? `${state.sourceLabel}的导出快照。` : ''}RGB 色彩 · 支持的图形保留矢量，v4 文字转曲。旧版文字及不支持的效果按下方结果栅格化。</p>
    <p className="panel-tip">栅格效果 {state.settings.rasterDpi} DPI · 出血 {state.settings.bleedMm} mm · {state.settings.cropMarks ? '包含' : '不含'}裁切标记。CMYK、ICC 转换与 PDF/X 尚不支持。</p>
    {state.plan && <>
      <ul className="pdf-page-results">{state.plan.pages.map(({ pageId, report }) => <li key={pageId}>
        <strong>页面 {state.pageLabels[pageId]}</strong>
        <p>成品尺寸 {(report.geometry.trimBoxPt.width * 25.4 / 72).toFixed(2)} × {(report.geometry.trimBoxPt.height * 25.4 / 72).toFixed(2)} mm · 局部栅格覆盖 {(report.rasterAreaFraction * 100).toFixed(1)}%</p>
        {report.sourceDpi.length > 0 && <p>图片最低有效分辨率 {Math.min(...report.sourceDpi.map(item => item.minimumDpi)).toFixed(1)} DPI</p>}
        {report.issues.length ? <ul>{report.issues.map((issue, index) => <li key={index} className={issue.severity === 'warning' ? 'field-warning' : ''}>{issue.message}</li>)}</ul> : <p>未发现导出问题。</p>}
      </li>)}</ul>
      <div className="export-summary"><strong>{state.plan.batches.length} 个 PDF · 每个不超过 16 MiB</strong><ul>{state.plan.batches.map(batch => <li key={batch.index}>{batch.filename} · {(batch.byteLength / 1024 / 1024).toFixed(2)} MiB<p>页面 {batch.pageIds.map(id => state.pageLabels[id]).join('、')}</p></li>)}</ul></div>
    </>}
    <p role={state.outcome?.status === 'failed' ? 'alert' : 'status'} aria-live="polite">{status}</p>
    {state.phase === 'ready' && <button className="button primary full" onClick={() => { panel.current?.focus(); void task.download(); }}>确认并下载全部 {state.plan!.batches.length} 个 PDF</button>}
    <button className="plain-button full" disabled={state.cancelling && state.phase !== 'finished'} onClick={close}>{state.phase === 'finished' ? '关闭' : state.cancelling ? '正在取消…' : '取消导出'}</button>
  </div></div>;
}
