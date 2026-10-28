import React, { useMemo, useRef, useState } from 'react';
import { posterLimitsForVersion, type LocalAssetBytes, type PosterDraftScene } from '@unidocs/doctype-poster';
import {
  BULK_DATA_MAX_CHARACTERS, bulkPageCapacity, bulkTextTargets, createBulkPages, parseBulkData,
  previewBulkRow, suggestBulkBindings, type BulkBinding, type BulkCreateResult, type BulkData,
} from './bulk-create.js';
import { PagePreview } from './page-preview.js';

export interface BulkCreatePanelProps {
  scene: PosterDraftScene; pageId: string; bytes?: LocalAssetBytes;
  onCreate(result: BulkCreateResult): void;
}

export function BulkCreatePanel({ scene, pageId, bytes, onCreate }: BulkCreatePanelProps) {
  const [input, setInput] = useState(''), [data, setData] = useState<BulkData | null>(null), [bindings, setBindings] = useState<BulkBinding[]>([]);
  const [nameColumn, setNameColumn] = useState(-1), [previewRow, setPreviewRow] = useState(0), [error, setError] = useState('');
  const [sourcePage, setSourcePage] = useState(pageId), fileInput = useRef<HTMLInputElement>(null);
  const targets = bulkTextTargets(scene, pageId), capacity = bulkPageCapacity(scene, pageId);
  const currentBindings = sourcePage === pageId ? bindings : [];
  const preview = useMemo(() => {
    if (!data || !currentBindings.length) return null;
    try { return { scene: previewBulkRow(scene, pageId, data, currentBindings, previewRow), error: '' }; }
    catch (reason) { return { scene: null, error: reason instanceof Error ? reason.message : String(reason) }; }
  }, [scene, pageId, data, currentBindings, previewRow]);
  const read = (text: string) => {
    try {
      const parsed = parseBulkData(text);
      setInput(text); setData(parsed); setBindings(suggestBulkBindings(scene, pageId, parsed));
      setSourcePage(pageId); setPreviewRow(0); setNameColumn(-1); setError('');
    } catch (reason) { setData(null); setError(reason instanceof Error ? reason.message : String(reason)); }
  };
  const connect = (elementId: string, column: number) => {
    setSourcePage(pageId);
    setBindings([...currentBindings.filter(binding => binding.elementId !== elementId), ...(column < 0 ? [] : [{ elementId, column }])]);
    setError('');
  };
  const create = () => {
    if (!data) return;
    try {
      onCreate(createBulkPages(scene, pageId, data, currentBindings, nameColumn < 0 ? {} : { pageNameColumn: nameColumn }));
      setData(null); setBindings([]); setError('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };
  return <div className="bulk-create-panel widgets-panel">
    <p className="panel-tip">用一页设计生成一组海报。第一行是列名，之后每行生成一页。数据只在本地读取。</p>
    <div className="section-label">1. 添加数据 <span>CSV / TSV</span></div>
    <button className="plain-button full" onClick={() => fileInput.current?.click()}>上传 CSV / TSV 文件</button>
    <input ref={fileInput} data-testid="bulk-data-upload" type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values" hidden onChange={event => {
      const file = event.target.files?.[0]; event.target.value = '';
      if (file) void (async () => {
        if (file.size > BULK_DATA_MAX_CHARACTERS * 4) throw new Error('数据文件不能超过 400 KB');
        const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); read(text);
      })().catch(reason => { setData(null); setError(reason instanceof Error ? reason.message : '无法读取文件，请使用 UTF-8 编码'); });
    }}/>
    <label>粘贴数据<textarea aria-label="批量创建数据" rows={6} value={input} placeholder={'标题,日期,地点\n春日音乐会,2026.04.12,城市公园'} onChange={event => { setInput(event.target.value); setData(null); setError(''); }}/></label>
    <button className="button primary full" disabled={!input.trim()} onClick={() => read(input)}>读取数据</button>
    {data && <>
      <p className="panel-tip">已读取 {data.rows.length} 行、{data.headers.length} 列。当前设计还可生成 {capacity} 页。</p>
      <div className="bulk-data-preview" style={{ maxWidth: '100%', overflowX: 'auto', margin: '12px 0' }}><table aria-label="批量数据预览"><thead><tr>{data.headers.map((header, index) => <th key={index}>{header}</th>)}</tr></thead><tbody>{data.rows.slice(0, 3).map((row, index) => <tr key={index}>{row.map((value, column) => <td key={column} title={value}>{value.length > 36 ? `${value.slice(0, 36)}…` : value || '（空）'}</td>)}</tr>)}</tbody></table></div>
      <div className="section-label">2. 连接文字 <span>当前页面</span></div>
      {!targets.length && <p className="empty-state">先在当前页添加文字，或应用一个模板。</p>}
      {sourcePage !== pageId && <p className="panel-tip">页面已切换，请为当前页重新连接文字。</p>}
      {targets.map(({ id, element, locked, hidden }) => <label key={id} className="bulk-binding">{element.name}{locked ? '（已锁定）' : hidden ? '（已隐藏）' : ''}<select aria-label={`连接数据 ${element.name}`} disabled={locked || hidden} value={currentBindings.find(binding => binding.elementId === id)?.column ?? -1} onChange={event => connect(id, Number(event.target.value))}><option value={-1}>保持原文字</option>{data.headers.map((header, column) => <option key={column} value={column}>{header}</option>)}</select></label>)}
      <label>生成的页面名称<select aria-label="批量页面名称" value={nameColumn} onChange={event => setNameColumn(Number(event.target.value))}><option value={-1}>原页面名称 + 序号</option>{data.headers.map((header, column) => <option value={column} key={column}>{header}</option>)}</select></label>
      <div className="section-label">3. 预览与生成</div>
      {currentBindings.length > 0 && <><label>预览数据行<select aria-label="预览数据行" value={previewRow} onChange={event => setPreviewRow(Number(event.target.value))}>{data.rows.map((_, index) => <option key={index} value={index}>第 {index + 1} 行</option>)}</select></label>{preview?.scene && <div style={{ display: 'flex', justifyContent: 'center', padding: 12 }}><PagePreview scene={preview.scene} pageId={pageId} bytes={bytes} width={180}/></div>}</>}
      <p className="panel-tip">新页面追加到设计末尾，原页面保留。文字样式与图片沿用当前页；生成后请检查文字溢出。可用一次撤销恢复。</p>
      {data.rows.length > capacity && <p className="field-warning" role="alert">数据有 {data.rows.length} 行，当前最多还能生成 {capacity} 页。请减少行数或模板元素。</p>}
      <button className="button primary full" onClick={create} disabled={!currentBindings.length || data.rows.length > capacity || !!preview?.error}>生成 {data.rows.length} 页海报</button>
    </>}
    {(error || preview?.error) && <p className="field-warning" role="alert">{error || preview?.error}</p>}
    <p className="panel-tip">全文上限：{posterLimitsForVersion(scene.schemaVersion).pages} 页、{posterLimitsForVersion(scene.schemaVersion).elements} 个元素。仅连接文字，不读取图片网址或执行公式。</p>
  </div>;
}
