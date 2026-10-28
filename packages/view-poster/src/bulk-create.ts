import {
  applyOperations, assertPosterScene, newPosterId, pageElementIds, parentIdOf, POSTER_LIMITS, posterLimitsForVersion, posterOperationLimitForVersion,
  type PosterDraftScene, type PosterOperation, type TextElement,
} from '@unidocs/doctype-poster';
import { isEffectivelyLocked } from './geometry.js';

export interface BulkData { headers: string[]; rows: string[][] }
export interface BulkBinding { elementId: string; column: number }
export interface BulkCreateResult { scene: PosterDraftScene; pageIds: string[] }
export interface BulkTextTarget { id: string; element: TextElement; locked: boolean; hidden: boolean }
export const BULK_DATA_MAX_CHARACTERS = 100_000;

/** Detect separators outside quotes: a tab inside a quoted CSV cell is data. */
function delimiterOf(text: string): ',' | '\t' {
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (!quoted && c === '\t') return '\t';
    else if (!quoted && (c === '\n' || c === '\r')) break;
  }
  return ',';
}

interface ParsedDataRow { cells: string[]; hasQuotedCell: boolean }

function parseDelimitedRows(input: string, maximum: number): ParsedDataRow[] {
  if (typeof input !== 'string' || input.length > maximum) throw new Error(`数据最多 ${maximum.toLocaleString('en-US')} 个字符`);
  const text = input.replace(/^\uFEFF/, ''), delimiter = delimiterOf(text), rows: ParsedDataRow[] = [];
  let row: string[] = [], value = '', quoted = false, endedQuote = false, fieldStarted = false, hasQuotedCell = false;
  const field = () => { row.push(value); value = ''; endedQuote = false; fieldStarted = false; };
  const finishRow = () => { field(); rows.push({ cells: row, hasQuotedCell }); row = []; hasQuotedCell = false; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { value += '"'; i++; }
        else { quoted = false; endedQuote = true; }
      } else value += c;
      continue;
    }
    if (c === '"') {
      if (fieldStarted || endedQuote) throw new Error('引号只能出现在字段开头；内容中的引号请写成两个引号');
      quoted = true; fieldStarted = true; hasQuotedCell = true; continue;
    }
    if (c === delimiter) { field(); continue; }
    if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      finishRow(); continue;
    }
    if (endedQuote) { if (c.trim()) throw new Error('引号后的内容无效'); }
    else { value += c; fieldStarted = true; }
  }
  if (quoted) throw new Error('数据中存在未闭合的引号');
  if (fieldStarted || endedQuote || row.length || value || !rows.length) finishRow();
  return rows;
}

/** Local CSV/TSV only. Formula-looking values are ordinary text, never executed. */
export function parseDelimitedData(input: string, maximum = BULK_DATA_MAX_CHARACTERS): string[][] {
  return parseDelimitedRows(input, maximum).map(row => row.cells);
}

function assertBulkData(data: BulkData): void {
  if (!data || !Array.isArray(data.headers) || !Array.isArray(data.rows)) throw new Error('批量数据格式无效');
  if (!data.headers.length || data.headers.length > 40 || data.headers.some(header => typeof header !== 'string' || !header.trim() || header.length > 80)) throw new Error('第一行需要 1–40 个非空列名，每个列名最多80字');
  if (new Set(data.headers.map(header => header.trim())).size !== data.headers.length) throw new Error('列名不能重复');
  if (!data.rows.length || data.rows.length > POSTER_LIMITS.pages) throw new Error(`需要 1–${POSTER_LIMITS.pages} 行数据（不含列名）`);
  let length = data.headers.join('').length;
  for (const [index, row] of data.rows.entries()) {
    if (!Array.isArray(row) || row.length !== data.headers.length) throw new Error(`第 ${index + 2} 行的列数与列名不一致`);
    if (row.some(value => typeof value !== 'string' || value.length > POSTER_LIMITS.textLength)) throw new Error(`第 ${index + 2} 行的单元格内容超过 ${POSTER_LIMITS.textLength} 字或格式无效`);
    length += row.join('').length;
  }
  if (length > BULK_DATA_MAX_CHARACTERS) throw new Error('批量数据超过 100,000 个字符');
}

export function parseBulkData(input: string): BulkData {
  // A quoted empty value is an intentional record (for clearing template text),
  // while an unquoted blank physical line is whitespace between records.
  const rows = parseDelimitedRows(input, BULK_DATA_MAX_CHARACTERS)
    .filter(row => row.hasQuotedCell || row.cells.length !== 1 || !!row.cells[0]!.trim())
    .map(row => row.cells);
  const data = { headers: (rows.shift() ?? []).map(header => header.trim()), rows };
  assertBulkData(data); return data;
}

export function bulkTextTargets(scene: PosterDraftScene, pageId: string): BulkTextTarget[] {
  return pageElementIds(scene, pageId).flatMap(id => {
    const element = scene.elements[id]!;
    let cursor: string | null = id, hidden = false;
    while (cursor && scene.elements[cursor]) { hidden ||= scene.elements[cursor]!.hidden; cursor = parentIdOf(scene, cursor); }
    return element.type === 'text' ? [{ id, element, locked: isEffectivelyLocked(scene, id), hidden }] : [];
  });
}

export function suggestBulkBindings(scene: PosterDraftScene, pageId: string, data: BulkData): BulkBinding[] {
  return bulkTextTargets(scene, pageId).flatMap(({ id, element, locked, hidden }) => {
    const names = [element.name, element.slot?.key, element.slot?.label].filter(Boolean);
    const column = data.headers.findIndex(header => names.includes(header) || element.text.trim() === `{{${header}}}`);
    return !locked && !hidden && column >= 0 ? [{ elementId: id, column }] : [];
  });
}

export function bulkPageCapacity(scene: PosterDraftScene, pageId: string): number {
  const count = pageElementIds(scene, pageId).length, limits = posterLimitsForVersion(scene.schemaVersion);
  return Math.max(0, Math.min(limits.pages - scene.pageOrder.length, count ? Math.floor((limits.elements - Object.keys(scene.elements).length) / count) : 0));
}

function validateBindings(scene: PosterDraftScene, pageId: string, data: BulkData, bindings: readonly BulkBinding[]): void {
  assertPosterScene(scene); assertBulkData(data);
  const targets = new Map(bulkTextTargets(scene, pageId).map(target => [target.id, target]));
  if (!Array.isArray(bindings) || !bindings.length) throw new Error('请至少连接一个文字元素与数据列');
  const used = new Set<string>();
  for (const binding of bindings) {
    const target = targets.get(binding?.elementId);
    if (!target) throw new Error('连接的元素不是当前页中的文字');
    if (target.locked) throw new Error(`请先解锁文字或其父组合：${target.element.name}`);
    if (target.hidden) throw new Error(`请先显示文字或其父组合：${target.element.name}`);
    if (used.has(binding.elementId)) throw new Error('同一个文字元素不能重复连接');
    used.add(binding.elementId);
    if (!Number.isInteger(binding.column) || binding.column < 0 || binding.column >= data.headers.length) throw new Error('连接的数据列不存在');
  }
}

export function previewBulkRow(scene: PosterDraftScene, pageId: string, data: BulkData, bindings: readonly BulkBinding[], rowIndex = 0): PosterDraftScene {
  validateBindings(scene, pageId, data, bindings);
  if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex >= data.rows.length) throw new Error('预览数据行不存在');
  return applyOperations(scene, bindings.map(binding => ({ type: 'updateText', elementId: binding.elementId, text: data.rows[rowIndex]![binding.column]! })));
}

/** One atomic scene update keeps the source page and reuses immutable image assets. */
export function createBulkPages(scene: PosterDraftScene, pageId: string, data: BulkData, bindings: readonly BulkBinding[], options: { pageNameColumn?: number } = {}): BulkCreateResult {
  validateBindings(scene, pageId, data, bindings);
  const capacity = bulkPageCapacity(scene, pageId), limits = posterLimitsForVersion(scene.schemaVersion);
  if (data.rows.length > capacity) throw new Error(`当前设计最多还能批量创建 ${capacity} 页；全文最多 ${limits.pages} 页、${limits.elements} 个元素。请减少数据行或模板元素`);
  if (options.pageNameColumn !== undefined && (!Number.isInteger(options.pageNameColumn) || options.pageNameColumn < 0 || options.pageNameColumn >= data.headers.length)) throw new Error('页面名称列不存在');
  const sourceIds = pageElementIds(scene, pageId), pageIds: string[] = [], operations: PosterOperation[] = [];
  data.rows.forEach((row, rowIndex) => {
    const newPageId = newPosterId('page'), elementIdMap = Object.fromEntries(sourceIds.map(id => [id, newPosterId()]));
    pageIds.push(newPageId);
    const name = options.pageNameColumn === undefined ? '' : row[options.pageNameColumn]!.trim();
    operations.push({ type: 'duplicatePage', pageId, newPageId, elementIdMap, name: name.slice(0, 128) || `${scene.pages[pageId]!.name.slice(0, 115)} · ${rowIndex + 1}` });
    for (const binding of bindings) operations.push({ type: 'updateText', elementId: elementIdMap[binding.elementId]!, text: row[binding.column]! });
  });
  operations.push({ type: 'reorderPages', pageIds: [...scene.pageOrder, ...pageIds] });
  // Duplication plus text updates can exceed the version's operation limit. Keep chunks private so the
  // caller still receives one validated update, or no update on any failure.
  let next = scene; const batch = posterOperationLimitForVersion(scene.schemaVersion);
  for (let offset = 0; offset < operations.length; offset += batch) next = applyOperations(next, operations.slice(offset, offset + batch));
  return { scene: next, pageIds };
}
