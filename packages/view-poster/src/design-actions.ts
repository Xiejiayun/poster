import { applyOperations, clonePoster, effectivePageSize, multiplyTransform, pageElementIds, parentIdOf, posterOperationLimitForVersion, type PosterDraftScene, type PosterElement, type PosterOperation } from '@unidocs/doctype-poster';
import { isEffectivelyLocked } from './geometry.js';
import { selectionRoots } from './editor-actions.js';

export interface StyleClipboard { type: PosterElement['type']; patch: Record<string, unknown> }
export function captureStyle(element: PosterElement): StyleClipboard {
  const patch: Record<string, unknown> = { opacity: element.opacity };
  if (element.type !== 'group') patch.shadow = element.shadow ?? null;
  if (element.type === 'text') Object.assign(patch, { fontId: element.fontId, fontSize: element.fontSize, fill: element.fill, lineHeight: element.lineHeight, letterSpacing: element.letterSpacing, align: element.align, verticalAlign: element.verticalAlign, italic: element.italic ?? false, underline: element.underline ?? false, strikethrough: element.strikethrough ?? false, outline: element.outline ?? null, background: element.background ?? null });
  if (element.type === 'shape') Object.assign(patch, { fill: element.fill, stroke: element.stroke, strokeWidth: element.strokeWidth, cornerRadius: element.cornerRadius });
  if (element.type === 'path') Object.assign(patch, { fill: element.fill, stroke: element.stroke, strokeWidth: element.strokeWidth });
  if (element.type === 'image') Object.assign(patch, { adjustments: element.adjustments ?? { brightness: 0, contrast: 0, saturation: 0, grayscale: false }, mask: element.mask ?? 'rect' });
  return { type: element.type, patch: clonePoster(patch) };
}
export function pasteStyle(scene: PosterDraftScene, ids: string[], source: StyleClipboard): PosterOperation[] {
  const roots = selectionRoots(scene, ids);
  if (!roots.length || roots.some(id => scene.elements[id].type !== source.type)) throw new Error('请选择相同类型的元素以应用样式');
  if (roots.some(id => isEffectivelyLocked(scene, id))) throw new Error('请先解锁所选元素');
  return roots.map(elementId => ({ type: 'updateStyle', elementId, patch: clonePoster(source.patch) }));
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
    if (item.type === 'text' || item.type === 'shape') operations.push({ type: 'updateStyle', elementId, patch: { fill: colors[item.type === 'text' ? colors.length - 1 : index++ % (colors.length - 1) + 1]! } });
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
