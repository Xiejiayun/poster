import React, { useEffect, useRef } from 'react';
import type { PosterDraftScene } from '@unidocs/doctype-poster';
import { resolvePageSelection } from './export-options.js';
import { PdfPrintSettingsFields } from './pdf-print-settings-fields.js';
import { normalizePdfSettings, pagePrintGeometry, type PdfPrintSettings } from './print-settings.js';

export interface ExportPreferences { scope: string; range: string; transparent: boolean; quality: number; pdf?: PdfPrintSettings }
export function ExportPanel({ scene, pageId, format, value, onChange, onClose }: {
  scene: PosterDraftScene; pageId: string; format: string; value: ExportPreferences;
  onChange(next: ExportPreferences): void; onClose(): void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLElement>('button')?.focus();
    return () => previous?.focus();
  }, []);
  const update = (patch: Partial<ExportPreferences>) => onChange({ ...value, ...patch });
  let error = '', pageIds = scene.pageOrder;
  try {
    if (format !== 'poster') pageIds = resolvePageSelection(scene, pageId, value.scope === 'default' ? format === 'pdf' ? 'all' : 'current' : value.scope, value.range);
    if (format === 'pdf') { const settings = normalizePdfSettings(value.pdf); for (const id of pageIds) pagePrintGeometry(scene, id, settings); }
  } catch (reason) { error = (reason as Error).message; }
  const count = pageIds.length;
  return <div className="modal-backdrop export-backdrop" onClick={onClose}><div className="export-dialog" ref={panel} role="dialog" aria-modal="true" aria-label="导出设置" onClick={event => event.stopPropagation()} onKeyDown={event => {
    event.stopPropagation();
    if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    if (event.key === 'Tab') { const items = [...panel.current!.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),summary')].filter(item => item.getClientRects().length); const first = items[0], last = items.at(-1); if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } }
  }}>
    <button className="dialog-close" aria-label="关闭导出设置" onClick={onClose}>×</button><h2>下载你的设计</h2><p className="panel-tip">{format === 'poster' ? '原生文件包含全部页面，重新导入后可以继续编辑。' : '选择需要的页面与图像设置，然后点击顶部「导出」。'}</p>
    {format !== 'poster' && <><label>导出页面<select aria-label="导出页面" value={value.scope} onChange={event => update({ scope: event.target.value })}><option value="default">默认（PDF 全部页，图片当前页）</option><option value="current">当前页面</option><option value="all">全部页面</option><option value="range">指定页码</option></select></label>{value.scope === 'range' && <label>页码范围<input aria-label="导出页码范围" placeholder="例如 1, 3-5" value={value.range} onChange={event => update({ range: event.target.value })}/></label>}
      {['png', 'svg'].includes(format) && <label className="checkbox"><input aria-label="导出透明背景" type="checkbox" checked={value.transparent} onChange={event => update({ transparent: event.target.checked })}/>透明背景</label>}
      {format === 'jpeg' && <label>图像质量 · {Math.round(value.quality * 100)}%<input aria-label="导出图像质量" type="range" min="10" max="100" value={Math.round(value.quality * 100)} onChange={event => update({ quality: Number(event.target.value) / 100 })}/></label>}
      {format === 'pdf' && <PdfPrintSettingsFields scene={scene} pageIds={pageIds} value={value.pdf ?? normalizePdfSettings()} onChange={pdf => update({ pdf })}/>}
    </>}
    {error ? <p role="alert" className="field-warning">{error}</p> : <div className="export-summary"><strong>{count} 页 · {format === 'poster' ? '.poster' : format === 'pdf' ? 'PDF' : count > 1 ? `${format.toUpperCase()} / ZIP` : format.toUpperCase()}</strong><p>{format === 'pdf' ? '点击导出后先检查全部所选页面；确认物理尺寸、局部栅格内容与图片分辨率后下载。大文件按页面分包，每个不超过 16 MiB。' : format === 'poster' ? '包含图片与全部可编辑元素。' : count > 1 ? format === 'svg' ? '每页保留完整字体与图片；按压缩后大小打包，超过 16 MiB 时确认分包下载。' : '每页单独生成文件，打包为一个 ZIP 下载。' : '以所选页面的实际尺寸导出。'}{value.transparent && ['png', 'svg'].includes(format) ? ' 仅移除页面底色，满版图片与图形会保留。' : ''}</p></div>}
    <button className="button primary full" disabled={!!error} onClick={onClose}>完成设置</button>
  </div></div>;
}
