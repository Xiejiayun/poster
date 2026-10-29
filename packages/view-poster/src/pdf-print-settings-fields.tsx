import React from 'react';
import { effectivePageSize, type PosterDraftScene } from '@unidocs/doctype-poster';
import { normalizePdfSettings, type PdfPrintSettings, type PhysicalSize } from './print-settings.js';

export function PdfPrintSettingsFields({ scene, pageIds, value, onChange }: {
  scene: PosterDraftScene; pageIds: readonly string[]; value: PdfPrintSettings; onChange(value: PdfPrintSettings): void;
}) {
  const update = (patch: Partial<PdfPrintSettings>) => onChange({ ...value, ...patch, preset: 'custom' });
  const width = (pageId: string, physical: PhysicalSize) => physical.kind === 'width-mm' ? physical.widthMm : effectivePageSize(scene, pageId).width * 25.4 / 96;
  return <fieldset className="pdf-print-settings"><legend>PDF 输出设置</legend>
    <label>输出预设<select aria-label="PDF 输出预设" value={value.preset} onChange={event => onChange(event.target.value === 'custom' ? { ...value, preset: 'custom' } : normalizePdfSettings({ preset: event.target.value, photoQuality: value.photoQuality }))}><option value="screen">屏幕 · 96 DPI，无出血</option><option value="print-ready">印刷准备 · 300 DPI，3 mm 出血</option><option value="custom">自定义</option></select></label>
    <label>页面物理尺寸<select aria-label="PDF 页面物理尺寸" value={value.physical.kind} onChange={event => update({ physical: event.target.value === 'logical-96ppi' ? { kind: 'logical-96ppi' } : { kind: 'width-mm', widthMm: width(pageIds[0] ?? scene.pageOrder[0], value.physical) } })}><option value="logical-96ppi">按设计尺寸换算（96 px / 英寸）</option><option value="width-mm">统一宽度，保持每页比例</option></select></label>
    {value.physical.kind === 'width-mm' && <label>成品宽度（mm）<input aria-label="PDF 成品宽度" type="number" min="1" max="5000" step="0.1" value={value.physical.widthMm} onChange={event => update({ physical: { kind: 'width-mm', widthMm: Number(event.target.value) } })}/></label>}
    <details><summary>分别设置页面宽度</summary>{pageIds.map(id => <div key={id}><label className="checkbox"><input type="checkbox" aria-label={`单独设置第 ${scene.pageOrder.indexOf(id) + 1} 页宽度`} checked={Object.hasOwn(value.perPage, id)} onChange={event => {
      const perPage = { ...value.perPage }; if (event.target.checked) perPage[id] = { kind: 'width-mm', widthMm: width(id, value.physical) }; else delete perPage[id]; update({ perPage });
    }}/>第 {scene.pageOrder.indexOf(id) + 1} 页 · {scene.pages[id].name}</label>{Object.hasOwn(value.perPage, id) && <label>宽度（mm）<input aria-label={`第 ${scene.pageOrder.indexOf(id) + 1} 页 PDF 宽度`} type="number" min="1" max="5000" step="0.1" value={width(id, value.perPage[id])} onChange={event => update({ perPage: { ...value.perPage, [id]: { kind: 'width-mm', widthMm: Number(event.target.value) } } })}/></label>}</div>)}</details>
    <label>栅格效果 DPI<input aria-label="PDF 栅格效果 DPI" type="number" min="72" max="600" step="1" value={value.rasterDpi} onChange={event => update({ rasterDpi: Number(event.target.value) })}/></label>
    <label>出血（mm）<input aria-label="PDF 出血" type="number" min="0" max="25" step="0.5" value={value.bleedMm} onChange={event => update({ bleedMm: Number(event.target.value) })}/></label>
    <label className="checkbox"><input aria-label="PDF 裁切标记" type="checkbox" checked={value.cropMarks} onChange={event => update({ cropMarks: event.target.checked })}/>添加裁切标记</label>
    <label>照片质量 · {Math.round(value.photoQuality * 100)}%<input aria-label="PDF 照片质量" type="range" min="10" max="100" value={Math.round(value.photoQuality * 100)} onChange={event => update({ photoQuality: Number(event.target.value) / 100 })}/></label>
    <p className="panel-tip">照片质量仅影响不透明照片；透明图片与局部效果使用无损编码。提高输出 DPI 不会补足原始照片的细节。RGB 输出；不提供 CMYK、ICC 转换或 PDF/X。</p>
  </fieldset>;
}
