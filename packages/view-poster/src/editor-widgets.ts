import {
  applyOperations, effectivePageSize, elementBase, fullCrop, newPosterId, migratePosterElementToV4,
  type PosterDraftScene, type LegacyPosterElement as PosterElement, type PosterOperation, type LegacyTextElement as TextElement,
} from '@unidocs/doctype-poster';

export interface WidgetResult { scene: PosterDraftScene; ids: string[] }
export interface ChartRow { label: string; value: number }
export const CHART_EXAMPLE_ROWS: readonly ChartRow[] = [
  { label: '示例 A', value: 40 }, { label: '示例 B', value: 65 }, { label: '示例 C', value: 85 },
];
export const TABLE_EXAMPLE_CELLS: readonly (readonly string[])[] = [
  ['示例项目', '示例内容', '示例状态'], ['项目 A', '在此填写说明', '待填写'], ['项目 B', '在此填写说明', '待填写'],
];

function widgetFrame(scene: PosterDraftScene, pageId: string, maximumHeight: number) {
  if (!scene.pages[pageId]) throw new Error('目标页面不存在');
  const size = effectivePageSize(scene, pageId), width = Math.min(900, size.width * .84), height = Math.min(maximumHeight, size.height * .7);
  return { x: (size.width - width) / 2, y: (size.height - height) / 2, width, height };
}
function insertWidget(scene: PosterDraftScene, pageId: string, name: string, elements: PosterElement[]): WidgetResult {
  const ids = elements.map(() => newPosterId()), groupId = newPosterId('group');
  const operations: PosterOperation[] = elements.map((element, index) => ({ type: 'addElement', pageId, elementId: ids[index]!, element: scene.schemaVersion === 4 ? migratePosterElementToV4(element) : element }));
  operations.push({ type: 'groupElements', elementIds: ids, groupId, name });
  return { scene: applyOperations(scene, operations), ids: [groupId] };
}
function rectangle(name: string, x: number, y: number, width: number, height: number, fill: string, stroke = 'transparent'): PosterElement {
  return { ...elementBase(name, width, height, x, y), type: 'shape', kind: 'rect', fill, stroke, strokeWidth: stroke === 'transparent' ? 0 : 1, cornerRadius: 0 };
}
function label(name: string, content: string, x: number, y: number, width: number, height: number, fontSize: number, options: { fill?: string; bold?: boolean; align?: TextElement['align'] } = {}): TextElement {
  return {
    ...elementBase(name, width, height, x, y), type: 'text', text: content,
    fontId: options.bold ? 'noto-bold' : 'noto-regular', fontSize, fill: options.fill ?? '#343142', lineHeight: 1.2,
    letterSpacing: 0, align: options.align ?? 'left', verticalAlign: 'middle',
  };
}
function sizedText(content: string, width: number, height: number, maximum: number): number {
  const lines = content.split('\n'), length = Math.max(1, ...lines.map(line => Array.from(line).length));
  const fontSize = Math.min(maximum, width / length, height / (lines.length * 1.3));
  if (fontSize < 1) throw new Error('文字过长，请缩短内容或扩大页面');
  return fontSize;
}

/** Charts are editable primitives; rows are supplied explicitly, and the caller must label sample data. */
export function insertEditableChart(scene: PosterDraftScene, pageId: string, rows: readonly ChartRow[], options: { orientation?: 'vertical' | 'horizontal'; title?: string; sample?: boolean } = {}): WidgetResult {
  if (!rows.length || rows.length > 12) throw new Error('图表需要 1–12 个数据项');
  if (rows.some(row => !row || typeof row.label !== 'string' || !row.label.trim() || row.label.length > 40 || /[\r\n]/.test(row.label) || !Number.isFinite(row.value) || row.value < 0 || row.value > 1e12)) throw new Error('数据项名称限40字，数值必须是 0–1000000000000 的有限数字');
  if (options.orientation !== undefined && !['vertical', 'horizontal'].includes(options.orientation)) throw new Error('不支持的图表方向');
  const horizontal = options.orientation === 'horizontal', kind = horizontal ? '条形图' : '柱状图';
  const title = `${options.sample ? '示例：' : ''}${options.title?.trim() || '数据对比'}`;
  if (title.length > 100) throw new Error('图表标题不能超过100字');
  const frame = widgetFrame(scene, pageId, 620), elements: PosterElement[] = [];
  const pad = frame.width * .055, titleHeight = frame.height * .13;
  elements.push(rectangle(`${kind}背景`, frame.x, frame.y, frame.width, frame.height, '#FFFFFF'));
  elements.push(label('图表标题', title, frame.x + pad, frame.y + frame.height * .025, frame.width - pad * 2, titleHeight,
    sizedText(title, frame.width - pad * 2, titleHeight, 34), { bold: true }));
  const chart = { x: frame.x + pad, y: frame.y + frame.height * .22, width: frame.width - 2 * pad, height: frame.height * .65 };
  const maximum = Math.max(1, ...rows.map(row => row.value)), colors = ['#8B5CF6', '#06A7B5', '#E89869', '#688A75'];
  if (horizontal) {
    const slot = chart.height / rows.length, labelWidth = chart.width * .25, valueWidth = chart.width * .16, plotWidth = chart.width - labelWidth - valueWidth;
    rows.forEach((row, index) => {
      const y = chart.y + slot * index, barHeight = slot * .48, value = String(row.value);
      elements.push(label(`数据项 ${index + 1}`, row.label, chart.x, y, labelWidth * .9, slot, sizedText(row.label, labelWidth * .9, slot, 23)));
      elements.push(rectangle(`数据条 ${index + 1}`, chart.x + labelWidth, y + (slot - barHeight) / 2, Math.max(.1, plotWidth * row.value / maximum), barHeight, colors[index % colors.length]!));
      elements.push(label(`数值 ${index + 1}`, value, chart.x + labelWidth + plotWidth + valueWidth * .1, y, valueWidth * .9, slot, sizedText(value, valueWidth * .9, slot, 23), { bold: true }));
    });
  } else {
    const slot = chart.width / rows.length, barWidth = slot * .56, labelHeight = chart.height * .15, plotHeight = chart.height - labelHeight;
    elements.push(rectangle('图表基线', chart.x, chart.y + plotHeight, chart.width, Math.max(.1, frame.height / 620), '#DED9E7'));
    rows.forEach((row, index) => {
      const x = chart.x + slot * index, barHeight = plotHeight * .83 * row.value / maximum, value = String(row.value), valueHeight = plotHeight * .16;
      elements.push(rectangle(`数据柱 ${index + 1}`, x + (slot - barWidth) / 2, chart.y + plotHeight - barHeight, barWidth, Math.max(.1, barHeight), colors[index % colors.length]!));
      elements.push(label(`数值 ${index + 1}`, value, x, chart.y + plotHeight - barHeight - valueHeight, slot, valueHeight, sizedText(value, slot, valueHeight, 23), { bold: true, align: 'center' }));
      elements.push(label(`数据项 ${index + 1}`, row.label, x, chart.y + plotHeight + 4 * frame.height / 620, slot, labelHeight, sizedText(row.label, slot, labelHeight, 23), { align: 'center' }));
    });
  }
  return insertWidget(scene, pageId, `${options.sample ? '示例' : ''}${kind}`, elements);
}

/** Each frame is an independent image element with its own replaceable placeholder slot. */
export function insertImageGrid(scene: PosterDraftScene, pageId: string, options: { columns?: number; rows?: number } = {}): WidgetResult {
  const columns = options.columns ?? 2, rows = options.rows ?? 2;
  if (![columns, rows].every(value => Number.isInteger(value) && value >= 1 && value <= 4) || columns * rows > 12) throw new Error('图片网格支持 1–4 行/列，最多12张图片');
  const frame = widgetFrame(scene, pageId, columns > rows ? 380 : 700), gap = Math.min(18, frame.width * .025);
  const width = (frame.width - gap * (columns - 1)) / columns, height = (frame.height - gap * (rows - 1)) / rows;
  const elements: PosterElement[] = [];
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const index = row * columns + column + 1;
    elements.push({
      ...elementBase(`网格图片 ${index}`, width, height, frame.x + column * (width + gap), frame.y + row * (height + gap)),
      type: 'image', assetId: null, fit: 'cover', crop: fullCrop(), slot: { key: newPosterId('grid'), label: `替换网格图片 ${index}`, state: 'placeholder' },
    });
  }
  return insertWidget(scene, pageId, `${rows} × ${columns} 图片网格`, elements);
}

/** Cell backgrounds and text remain individual layers so exported native files retain editability. */
export function insertEditableTable(scene: PosterDraftScene, pageId: string, cells: readonly (readonly string[])[], options: { header?: boolean; sample?: boolean } = {}): WidgetResult {
  const columns = cells[0]?.length ?? 0;
  if (!cells.length || cells.length > 12 || columns < 1 || columns > 6 || cells.some(row => row.length !== columns)) throw new Error('表格需要 1–12 行、1–6 列，每行列数相同');
  if (cells.some(row => row.some(value => typeof value !== 'string' || value.length > 120))) throw new Error('每个单元格限120字');
  const frame = widgetFrame(scene, pageId, 560), header = options.header ?? true, elements: PosterElement[] = [];
  const titleHeight = options.sample ? frame.height * .13 : 0, gridHeight = frame.height - titleHeight;
  const width = frame.width / columns, height = gridHeight / cells.length, pad = Math.min(16, width * .06, height * .12);
  if (options.sample) elements.push(label('表格示例说明', '示例表格 · 请替换为你的内容', frame.x, frame.y, frame.width, titleHeight,
    sizedText('示例表格 · 请替换为你的内容', frame.width, titleHeight, 24), { bold: true }));
  cells.forEach((row, rowIndex) => row.forEach((value, column) => {
    const isHeader = header && rowIndex === 0, x = frame.x + width * column, y = frame.y + titleHeight + height * rowIndex;
    elements.push(rectangle(`单元格 ${rowIndex + 1}-${column + 1}`, x, y, width, height, isHeader ? '#6F45BC' : rowIndex % 2 ? '#F3EFFA' : '#FFFFFF', '#DDD6E8'));
    elements.push(label(`表格文字 ${rowIndex + 1}-${column + 1}`, value, x + pad, y + pad, width - pad * 2, height - pad * 2,
      sizedText(value, width - pad * 2, height - pad * 2, 26), { fill: isHeader ? '#FFFFFF' : '#3A3347', bold: isHeader }));
  }));
  return insertWidget(scene, pageId, options.sample ? '示例表格' : '表格', elements);
}
