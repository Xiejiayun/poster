import { clonePoster } from './model-v3.js';
import { POSTER_LIMITS_V4, type FontInstance, type InlineStyle, type InlineStylePatch, type TextElementV4, type TextFlow, type TextParagraph, type TextRun } from './model-v4.js';
import { assertPaint, samePaint } from './paint.js';
import { graphemeBoundaries } from './text-layout/unicode.js';

export interface TextRange { start: number; end: number }
export interface RichTextEditResult { element: TextElementV4; selection: TextRange; typingStyle: InlineStyle }
export interface TextReplacement extends TextRange { text: string }
export interface TextStyleSpan { graphemeCount: number; style: InlineStyle }
const styleKeys = ['fontId', 'fontSize', 'fill', 'letterSpacing', 'italic', 'underline', 'strikethrough'];
function fail(path: string, reason: string): never { throw new TypeError(`${path}: ${reason}`); }
function object(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(path, '必须是普通对象');
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, expected: readonly string[], path: string, optional = false): void {
  if ((!optional && expected.some(key => !Object.hasOwn(value, key))) || Object.keys(value).some(key => !expected.includes(key))) fail(path, '未知或缺失字段');
}
function number(value: unknown, min: number, max: number, path: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail(path, '数值超出允许范围');
}
export function assertTextEncoding(text: unknown, path = 'text'): asserts text is string {
  if (typeof text !== 'string' || text.length > POSTER_LIMITS_V4.textLength) fail(path, '文字长度无效');
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) { const next = text.charCodeAt(++i); if (!(next >= 0xdc00 && next <= 0xdfff)) fail(path, '文字包含孤立 surrogate'); }
    else if (code >= 0xdc00 && code <= 0xdfff) fail(path, '文字包含孤立 surrogate');
  }
}
export function assertInlineStyle(value: unknown, path = 'style', fonts?: Record<string, FontInstance>): asserts value is InlineStyle {
  const style = object(value, path); keys(style, styleKeys, path);
  if (typeof style.fontId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(style.fontId) || ['__proto__', 'constructor', 'prototype'].includes(style.fontId)) fail(`${path}.fontId`, '字体 ID 无效');
  if (fonts && !Object.hasOwn(fonts, style.fontId)) fail(`${path}.fontId`, '字体引用不存在');
  number(style.fontSize, 1, 512, `${path}.fontSize`); number(style.letterSpacing, -20, 200, `${path}.letterSpacing`); assertPaint(style.fill, `${path}.fill`);
  for (const key of ['italic', 'underline', 'strikethrough']) if (typeof style[key] !== 'boolean') fail(`${path}.${key}`, '必须是布尔值');
}
function assertPatch(patch: InlineStylePatch): void { keys(object(patch, 'patch'), styleKeys, 'patch', true); }
export function assertTextParagraph(value: unknown, path = 'paragraph'): asserts value is TextParagraph {
  const paragraph = object(value, path); keys(paragraph, ['align', 'verticalAlign', 'lineHeight'], path);
  if (!['left', 'center', 'right'].includes(paragraph.align as string)) fail(`${path}.align`, '对齐方式无效');
  if (!['top', 'middle', 'bottom'].includes(paragraph.verticalAlign as string)) fail(`${path}.verticalAlign`, '垂直对齐无效');
  number(paragraph.lineHeight, 0.5, 5, `${path}.lineHeight`);
}
export function assertTextFlow(value: unknown, path = 'flow'): asserts value is TextFlow {
  const flow = object(value, path);
  if (flow.kind === 'box') { keys(flow, ['kind'], path); return; }
  if (flow.kind !== 'arc') fail(`${path}.kind`, '未知文字流类型');
  keys(flow, ['kind', 'center', 'radius', 'startAngle', 'sweepAngle'], path);
  if (!Array.isArray(flow.center) || flow.center.length !== 2) fail(`${path}.center`, '圆心无效');
  flow.center.forEach((v, i) => number(v, -65536, 65536, `${path}.center[${i}]`));
  number(flow.radius, Number.MIN_VALUE, 65536, `${path}.radius`); number(flow.startAngle, -2 * Math.PI, 2 * Math.PI, `${path}.startAngle`); number(flow.sweepAngle, -2 * Math.PI, 2 * Math.PI, `${path}.sweepAngle`);
  if (flow.sweepAngle === 0) fail(`${path}.sweepAngle`, '圆弧角度不能为零');
}
export function sameInlineStyle(a: InlineStyle, b: InlineStyle): boolean {
  return a.fontId === b.fontId && a.fontSize === b.fontSize && a.letterSpacing === b.letterSpacing && a.italic === b.italic && a.underline === b.underline && a.strikethrough === b.strikethrough && samePaint(a.fill, b.fill);
}
function validateRuns(text: string, runs: readonly TextRun[], canonical: boolean, fonts?: Record<string, FontInstance>): void {
  assertTextEncoding(text);
  const temporaryLimit = canonical ? POSTER_LIMITS_V4.textRuns : 3 * POSTER_LIMITS_V4.textRuns + 2;
  if (!Array.isArray(runs) || runs.length > temporaryLimit || (!text.length && runs.length)) fail('runs', '文字分段预算或空文字分段无效');
  const boundaries = new Set(graphemeBoundaries(text)); let end = 0;
  for (const [i, raw] of runs.entries()) {
    const run = object(raw, `runs[${i}]`); keys(run, ['start', 'end', 'style'], `runs[${i}]`);
    if (!Number.isInteger(run.start) || !Number.isInteger(run.end) || run.start !== end || (run.end as number) <= end || (run.end as number) > text.length || !boundaries.has(run.start as number) || !boundaries.has(run.end as number)) fail(`runs[${i}]`, '文字分段必须连续覆盖并沿 grapheme 边界');
    assertInlineStyle(run.style, `runs[${i}].style`, fonts);
    if (canonical && i && sameInlineStyle(runs[i - 1]!.style, run.style)) fail(`runs[${i}]`, '相邻相同样式分段必须合并');
    end = run.end as number;
  }
  if (end !== text.length) fail('runs', '文字分段没有完整覆盖原文');
}
export function assertRichText(element: TextElementV4, fonts?: Record<string, FontInstance>): void {
  assertInlineStyle(element.defaultStyle, 'defaultStyle', fonts); validateRuns(element.text, element.runs, true, fonts);
  assertTextParagraph(element.paragraph); assertTextFlow(element.flow);
}
function appendRun(runs: TextRun[], start: number, end: number, style: InlineStyle): void {
  if (start === end) return;
  const last = runs[runs.length - 1];
  if (last && last.end === start && sameInlineStyle(last.style, style)) last.end = end;
  else runs.push({ start, end, style: clonePoster(style) });
}
export function normalizeTextRuns(text: string, runs: readonly TextRun[]): TextRun[] {
  validateRuns(text, runs, false); const result: TextRun[] = [];
  for (const run of runs) appendRun(result, run.start, run.end, run.style);
  validateRuns(text, result, true); return result;
}
function rangeBoundaries(element: TextElementV4, range: TextRange): readonly number[] {
  const boundaries = graphemeBoundaries(element.text);
  if (!Number.isInteger(range.start) || !Number.isInteger(range.end) || range.start < 0 || range.end < range.start || range.end > element.text.length || !boundaries.includes(range.start) || !boundaries.includes(range.end)) fail('range', '选区必须沿合法 grapheme 边界');
  return boundaries;
}
function styleAt(element: TextElementV4, offset: number, affinity: 'before' | 'after'): InlineStyle {
  if (!element.text.length) return element.defaultStyle;
  const position = affinity === 'before' ? Math.max(0, offset - 1) : Math.min(element.text.length - 1, offset);
  const run = element.runs.find(run => run.start <= position && position < run.end);
  if (!run) fail('runs', '缺少文字位置的样式'); return run.style;
}
export function inlineStyleAt(element: TextElementV4, offset: number, affinity: 'before' | 'after' = 'before'): InlineStyle {
  assertRichText(element); rangeBoundaries(element, { start: offset, end: offset });
  if (affinity !== 'before' && affinity !== 'after') fail('affinity', '位置方向无效');
  return clonePoster(styleAt(element, offset, affinity));
}
export function replaceRichText(element: TextElementV4, range: TextRange, text: string, insertStyle?: InlineStyle): RichTextEditResult {
  assertRichText(element); rangeBoundaries(element, range); assertTextEncoding(text, 'insertText');
  const chosen = clonePoster(insertStyle ?? styleAt(element, range.start, 'before')); assertInlineStyle(chosen);
  const result = clonePoster(element); result.text = element.text.slice(0, range.start) + text + element.text.slice(range.end); assertTextEncoding(result.text);
  const boundaries = graphemeBoundaries(result.text); result.runs = [];
  for (let i = 0; i + 1 < boundaries.length; i++) {
    const start = boundaries[i]!, end = boundaries[i + 1]!;
    // The grapheme's first scalar owns its style after insertion joins marks/ZWJ.
    const source = start < range.start ? start : start >= range.start + text.length ? start - text.length + range.end - range.start : undefined;
    appendRun(result.runs, start, end, source === undefined ? chosen : styleAt(element, source, 'after'));
  }
  if (!result.text) result.defaultStyle = clonePoster(chosen);
  const spliceEnd = range.start + text.length;
  const start = [...boundaries].reverse().find(offset => offset <= range.start) ?? 0;
  const end = boundaries.find(offset => offset >= spliceEnd) ?? result.text.length;
  assertRichText(result);
  return { element: result, selection: { start, end }, typingStyle: clonePoster(result.text ? styleAt(result, end, 'before') : result.defaultStyle) };
}
export function applyRichTextStyle(element: TextElementV4, range: TextRange, patch: InlineStylePatch): RichTextEditResult {
  assertRichText(element); rangeBoundaries(element, range); assertPatch(patch);
  const typingStyle = { ...clonePoster(styleAt(element, range.start, 'before')), ...clonePoster(patch) }; assertInlineStyle(typingStyle);
  const result = clonePoster(element);
  if (range.start === range.end) { if (!result.text) result.defaultStyle = clonePoster(typingStyle); return { element: result, selection: { ...range }, typingStyle }; }
  result.runs = [];
  for (const run of element.runs) {
    if (run.end <= range.start || run.start >= range.end) { appendRun(result.runs, run.start, run.end, run.style); continue; }
    const style = { ...clonePoster(run.style), ...clonePoster(patch) }; assertInlineStyle(style);
    appendRun(result.runs, run.start, Math.max(run.start, range.start), run.style);
    appendRun(result.runs, Math.max(run.start, range.start), Math.min(run.end, range.end), style);
    appendRun(result.runs, Math.min(run.end, range.end), run.end, run.style);
  }
  assertRichText(result); return { element: result, selection: { ...range }, typingStyle };
}
export function setRichTextDefaultStyle(element: TextElementV4, patch: InlineStylePatch): TextElementV4 {
  assertRichText(element); assertPatch(patch); const result = clonePoster(element);
  result.defaultStyle = { ...result.defaultStyle, ...clonePoster(patch) }; assertRichText(result); return result;
}
export function setRichTextWholeStyle(element: TextElementV4, patch: InlineStylePatch): TextElementV4 {
  const result = applyRichTextStyle(element, { start: 0, end: element.text.length }, patch).element;
  return setRichTextDefaultStyle(result, patch);
}
export function diffTextReplacement(before: string, after: string): TextReplacement {
  assertTextEncoding(before); assertTextEncoding(after);
  if (before === after) return { start: 0, end: 0, text: '' };
  const oldBoundaries = new Set(graphemeBoundaries(before)), newBoundaries = new Set(graphemeBoundaries(after));
  let prefix = 0; while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  while (!oldBoundaries.has(prefix) || !newBoundaries.has(prefix)) prefix--;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  while (!oldBoundaries.has(before.length - suffix) || !newBoundaries.has(after.length - suffix)) suffix--;
  return { start: prefix, end: before.length - suffix, text: after.slice(prefix, after.length - suffix) };
}
export function scaleRichTextMetrics(element: TextElementV4, scale: number): TextElementV4 {
  assertRichText(element); if (!Number.isFinite(scale) || scale <= 0) fail('scale', '文字缩放比例必须大于 0');
  const result = clonePoster(element); result.width *= scale; result.height *= scale;
  const styles = [result.defaultStyle, ...result.runs.map(run => run.style)]; for (const style of styles) { style.fontSize *= scale; style.letterSpacing *= scale; }
  if (result.flow.kind === 'arc') { result.flow.center = [result.flow.center[0] * scale, result.flow.center[1] * scale]; result.flow.radius *= scale; }
  if (result.outline) { result.outline.width *= scale; number(result.outline.width, 0, 64, 'outline.width'); }
  if (result.background) { result.background.padding *= scale; result.background.cornerRadius *= scale; number(result.background.padding, 0, 128, 'background.padding'); number(result.background.cornerRadius, 0, 512, 'background.cornerRadius'); }
  if (result.shadow) { result.shadow.blur *= scale; result.shadow.offsetX *= scale; result.shadow.offsetY *= scale; number(result.shadow.blur, 0, 200, 'shadow.blur'); number(result.shadow.offsetX, -1000, 1000, 'shadow.offsetX'); number(result.shadow.offsetY, -1000, 1000, 'shadow.offsetY'); }
  number(result.width, 0.1, 65536, 'width'); number(result.height, 0.1, 65536, 'height'); assertRichText(result); return result;
}
export function minimumTextFontSize(element: TextElementV4): number { assertRichText(element); return element.runs.length ? Math.min(...element.runs.map(run => run.style.fontSize)) : element.defaultStyle.fontSize; }
export function captureTextStyleSpans(element: TextElementV4, range: TextRange): TextStyleSpan[] {
  assertRichText(element); const boundaries = rangeBoundaries(element, range); if (range.start === range.end) fail('range', '复制混合样式需要非空选区');
  const result: TextStyleSpan[] = [];
  for (const start of boundaries) if (start >= range.start && start < range.end) {
    const style = styleAt(element, start, 'after'), prior = result[result.length - 1];
    if (prior && sameInlineStyle(prior.style, style)) prior.graphemeCount++;
    else result.push({ graphemeCount: 1, style: clonePoster(style) });
  }
  return result;
}
export function applyTextStyleSpans(element: TextElementV4, range: TextRange, spans: readonly TextStyleSpan[]): RichTextEditResult {
  assertRichText(element); const boundaries = rangeBoundaries(element, range), selected = boundaries.filter(offset => offset >= range.start && offset < range.end);
  if (!selected.length || !Array.isArray(spans) || !spans.length || spans.length > POSTER_LIMITS_V4.textRuns) fail('spans', '样式跨度或目标选区无效');
  for (const [i, raw] of spans.entries()) { const span = object(raw, `spans[${i}]`); keys(span, ['graphemeCount', 'style'], `spans[${i}]`); if (!Number.isInteger(span.graphemeCount) || (span.graphemeCount as number) < 1 || (span.graphemeCount as number) > POSTER_LIMITS_V4.textLength) fail(`spans[${i}]`, '样式跨度必须是正 grapheme 数'); assertInlineStyle(span.style, `spans[${i}].style`); }
  if (spans.length > 1 && spans.reduce((sum, span) => sum + span.graphemeCount, 0) !== selected.length) fail('spans', '混合样式与目标 grapheme 数量不匹配');
  const result = clonePoster(element); result.runs = []; let spanIndex = 0, consumed = 0;
  for (let i = 0; i + 1 < boundaries.length; i++) {
    const start = boundaries[i]!, end = boundaries[i + 1]!; let style = styleAt(element, start, 'after');
    if (start >= range.start && start < range.end) { style = spans[spanIndex]!.style; if (spans.length > 1 && ++consumed === spans[spanIndex]!.graphemeCount) { spanIndex++; consumed = 0; } }
    appendRun(result.runs, start, end, style);
  }
  assertRichText(result); return { element: result, selection: { ...range }, typingStyle: clonePoster(spans[0]!.style) };
}
