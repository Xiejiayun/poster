import React, { useState } from 'react';
import type { PosterDraftScene } from '@unidocs/doctype-poster';
import { CHART_EXAMPLE_ROWS, TABLE_EXAMPLE_CELLS, insertEditableChart, insertEditableTable, insertImageGrid } from './editor-widgets.js';
import { parseDelimitedData } from './bulk-create.js';

/** A small CSV/TSV reader supports spreadsheet pastes, quotes and embedded newlines. */
export function parseDesignData(text: string): string[][] {
  return parseDelimitedData(text, 20_000);
}

export function WidgetsPanel({ scene, pageId, onInsert }: { scene: PosterDraftScene; pageId: string; onInsert(result: { scene: PosterDraftScene; ids: string[] }): void }) {
  const [kind, setKind] = useState('chart'), [orientation, setOrientation] = useState<'vertical' | 'horizontal'>('vertical');
  const [chart, setChart] = useState(CHART_EXAMPLE_ROWS.map(row => `${row.label},${row.value}`).join('\n'));
  const [table, setTable] = useState(TABLE_EXAMPLE_CELLS.map(row => row.join(',')).join('\n'));
  const [chartExample, setChartExample] = useState(true), [tableExample, setTableExample] = useState(true), [error, setError] = useState('');
  const insert = (fn: () => { scene: PosterDraftScene; ids: string[] }) => { try { const result = fn(); onInsert(result); setError(''); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } };
  return <div className="widgets-panel"><div className="filter-chips">{[['chart', '图表'], ['table', '表格'], ['grid', '图片网格']].map(([value, label]) => <button key={value} className={kind === value ? 'active' : ''} onClick={() => { setKind(value); setError(''); }}>{label}</button>)}</div>
    {kind === 'chart' && <><p className="panel-tip">每行一个标签和数值，用逗号或 Tab 分隔。{chartExample && '当前是示例数据，请按需替换。'}</p><label>图表方向<select aria-label="图表方向" value={orientation} onChange={event => setOrientation(event.target.value as 'vertical' | 'horizontal')}><option value="vertical">柱状图</option><option value="horizontal">条形图</option></select></label><textarea aria-label="图表数据" value={chart} onChange={event => { setChart(event.target.value); setChartExample(false); }} rows={7}/><button className="button primary full" onClick={() => insert(() => { const rows = parseDesignData(chart).map(row => { if (row.length !== 2 || !row[1].trim()) throw new Error('每行需要标签与非负数值'); return { label: row[0].trim(), value: Number(row[1]) }; }); return insertEditableChart(scene, pageId, rows, { orientation, sample: chartExample }); })}>插入图表</button></>}
    {kind === 'table' && <><p className="panel-tip">粘贴 CSV 或电子表格中的单元格，第一行为表头。{tableExample && '当前为示例数据。'}</p><textarea aria-label="表格数据" value={table} onChange={event => { setTable(event.target.value); setTableExample(false); }} rows={7}/><button className="button primary full" onClick={() => insert(() => insertEditableTable(scene, pageId, parseDesignData(table), { header: true, sample: tableExample }))}>插入表格</button></>}
    {kind === 'grid' && <><p className="panel-tip">添加可独立替换的图片框，双击图片框上传图片。</p><div className="grid-presets">{[[2, 1], [2, 2], [3, 1], [3, 2]].map(([columns, rows]) => <button key={`${columns}-${rows}`} onClick={() => insert(() => insertImageGrid(scene, pageId, { columns, rows }))} aria-label={`插入 ${columns} 列 ${rows} 行图片网格`}><span style={{ display: 'grid', gridTemplateColumns: `repeat(${columns},1fr)`, gap: 4 }}>{Array.from({ length: columns * rows }, (_, i) => <i key={i}/>)}</span>{columns} 列 × {rows} 行</button>)}</div></>}
    <p className="panel-tip">插入后可通过图层选择各个文字、图形与图片框，或解组编辑。图表数值与图形在插入时生成，不会随文字修改自动重算。</p>{error && <p role="alert" className="field-warning">{error}</p>}
  </div>;
}
