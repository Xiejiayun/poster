import { applyOperations, applyTextStyleSpans, captureTextStyleSpans, clonePoster, effectivePageSize, multiplyTransform, pageElementIds, parentIdOf, posterOperationLimitForVersion, type InlineStyle, type PosterDraftScene, type PosterElement, type PosterOperation, type TextStyleSpan } from '@unidocs/doctype-poster';
import { isEffectivelyLocked } from './geometry.js';
import { selectionRoots } from './editor-actions.js';

export interface StyleClipboard {
  type: PosterElement['type']; patch: Record<string, unknown>; version?: 4;
  text?: { defaultStyle: InlineStyle; spans: TextStyleSpan[] };
}
export function captureStyle(element: PosterElement): StyleClipboard {
  const patch: Record<string, unknown> = { opacity: element.opacity };
  const version = 'blendMode' in element ? 4 : undefined;
  if ('blendMode' in element) patch.blendMode = element.blendMode;
  if (element.type !== 'group') patch.shadow = element.shadow ?? null;
  if (element.type === 'text') {
    Object.assign(patch, { outline: element.outline ?? null, background: element.background ?? null });
    if ('defaultStyle' in element) return { type: element.type, version: 4, patch: clonePoster(patch), text: {
      defaultStyle: clonePoster(element.defaultStyle),
      spans: element.text ? captureTextStyleSpans(element, { start: 0, end: element.text.length }) : [{ graphemeCount: 1, style: clonePoster(element.defaultStyle) }],
    } };
    Object.assign(patch, { fontId: element.fontId, fontSize: element.fontSize, fill: element.fill, lineHeight: element.lineHeight, letterSpacing: element.letterSpacing, align: element.align, verticalAlign: element.verticalAlign, italic: element.italic ?? false, underline: element.underline ?? false, strikethrough: element.strikethrough ?? false });
  }
  if (element.type === 'shape') Object.assign(patch, { fill: element.fill, stroke: element.stroke, strokeWidth: element.strokeWidth, cornerRadius: element.cornerRadius });
  if (element.type === 'path') {
    Object.assign(patch, { fill: element.fill, stroke: element.stroke, strokeWidth: element.strokeWidth });
    if ('geometry' in element) Object.assign(patch, { fillRule: element.fillRule, lineCap: element.lineCap, lineJoin: element.lineJoin, miterLimit: element.miterLimit });
  }
  if (element.type === 'image') Object.assign(patch, { adjustments: element.adjustments ?? { brightness: 0, contrast: 0, saturation: 0, grayscale: false }, mask: element.mask ?? 'rect' });
  return { type: element.type, patch: clonePoster(patch), ...(version ? { version } : {}) };
}
export function pasteStyle(scene: PosterDraftScene, ids: string[], source: StyleClipboard): PosterOperation[] {
  const roots = selectionRoots(scene, ids);
  if (!roots.length || roots.some(id => scene.elements[id].type !== source.type)) throw new Error('请选择相同类型的元素以应用样式');
  if (roots.some(id => isEffectivelyLocked(scene, id))) throw new Error('请先解锁所选元素');
  if ((scene.schemaVersion === 4) !== (source.version === 4)) throw new Error('不同文档版本的样式不能直接粘贴，请先显式迁入设计');
  return roots.flatMap((elementId): PosterOperation[] => {
    const operations: PosterOperation[] = [{ type: 'updateStyle', elementId, patch: clonePoster(source.patch) }];
    const element = scene.elements[elementId];
    if (element.type === 'text' && 'defaultStyle' in element) {
      if (!source.text) throw new Error('缺少可编辑文字样式');
      if (!element.text && source.text.spans.length > 1) throw new Error('混合样式需要具有相同字素数量的非空目标文字');
      // Map styles by complete graphemes, never by UTF-16 ratios. Paragraph and
      // flow stay with the target because they describe its layout, not its runs.
      if (element.text) {
        const styled = applyTextStyleSpans(element, { start: 0, end: element.text.length }, source.text.spans).element;
        // Clear old segmentation first so intermediate style operations cannot
        // exceed the run cap when the final copied segmentation fits it.
        operations.push({ type: 'setTextStyle', elementId, patch: clonePoster(styled.runs[0]!.style) });
        for (const run of styled.runs.slice(1)) operations.push({ type: 'setTextRangeStyle', elementId, start: run.start, end: run.end, patch: clonePoster(run.style) });
      }
      operations.push({ type: 'setTextDefaultStyle', elementId, patch: clonePoster(source.text.defaultStyle) });
    }
    return operations;
  });
}

/** Resize all pages together; scale root transforms once so nested content keeps its proportions. */
export function resizeDesign(scene: PosterDraftScene, width: number, height: number, fitContent: boolean): PosterDraftScene {
  const operations: PosterOperation[] = [{ type: 'setPageSize', width, height }];
  if (fitContent) {
    if (Object.values(scene.elements).some(e => e.locked)) throw new Error('等比适配需要先解锁设计中的元素');
    for (const pageId of scene.pageOrder) {
      const size = effectivePageSize(scene, pageId), scale = Math.min(width / size.width, height / size.height);
      const x = (width - size.width * scale) / 2, y = (height - size.height * scale) / 2;
      for (const elementId of scene.pages[pageId].childIds) operations.push({ type: 'setTransform', elementId, transform: multiplyTransform([scale, 0, 0, scale, x, y], scene.elements[elementId].transform) });
    }
  }
  // A full document can have the maximum roots plus the page-size operation. Keep
  // intermediate chunks private; the caller commits the final scene once.
  let next = scene; const batch = posterOperationLimitForVersion(scene.schemaVersion);
  for (let offset = 0; offset < operations.length; offset += batch) next = applyOperations(next, operations.slice(offset, offset + batch));
  return next;
}

/** Apply one palette to a page while preserving hidden and locked content. */
export function recolorPage(scene: PosterDraftScene, pageId: string, colors: readonly string[]): PosterDraftScene {
  if (!Array.isArray(colors) || colors.length < 2 || colors.some(color => typeof color !== 'string' || (color !== 'transparent' && !/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(color)))) throw new Error('配色至少需要两种有效颜色');
  const operations: PosterOperation[] = [{ type: 'setBackground', pageId, background: colors[0]! }];
  let index = 1;
  for (const elementId of pageElementIds(scene, pageId)) {
    const item = scene.elements[elementId]!;
    if (isEffectivelyLocked(scene, elementId)) continue;
    let cursor: string | null = elementId, hidden = false;
    while (cursor && scene.elements[cursor]) { hidden ||= scene.elements[cursor]!.hidden; cursor = parentIdOf(scene, cursor); }
    if (hidden) continue;
    if (item.type === 'text' || item.type === 'shape') operations.push({ type: item.type === 'text' && 'defaultStyle' in item ? 'setTextStyle' : 'updateStyle', elementId, patch: { fill: colors[item.type === 'text' ? colors.length - 1 : index++ % (colors.length - 1) + 1]! } });
  }
  let next = scene; const batch = posterOperationLimitForVersion(scene.schemaVersion);
  for (let offset = 0; offset < operations.length; offset += batch) next = applyOperations(next, operations.slice(offset, offset + batch));
  return next;
}

export function movePageBefore(scene: PosterDraftScene, source: string, target: string): PosterOperation {
  if (!scene.pages[source] || !scene.pages[target]) throw new Error('页面不存在');
  const pageIds = [...scene.pageOrder];
  if (source !== target) { pageIds.splice(pageIds.indexOf(source), 1); pageIds.splice(pageIds.indexOf(target), 0, source); }
  return { type: 'reorderPages', pageIds };
}
