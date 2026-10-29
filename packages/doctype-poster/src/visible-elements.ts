import type { PosterDraftScene, PosterElement } from './model.js';
export interface VisiblePageElement { id: string; pageId: string; element: PosterElement }
/** Visit each visible descendant once, including groups and image placeholders. */
export function visiblePageElements(scene: PosterDraftScene, pageId?: string): VisiblePageElement[] {
  const result: VisiblePageElement[] = [];
  for (const id of pageId === undefined ? scene.pageOrder : [pageId]) {
    const page = scene.pages[id]; if (!page) throw new Error('页面不存在');
    const pending = [...page.childIds].reverse();
    while (pending.length) {
      const elementId = pending.pop()!, element = scene.elements[elementId];
      if (!element) throw new Error(`图层不存在：${elementId}`);
      if (element.hidden || element.opacity === 0) continue;
      result.push({ id: elementId, pageId: id, element });
      if (element.type === 'group') for (let index = element.childIds.length - 1; index >= 0; index--) pending.push(element.childIds[index]);
    }
  }
  return result;
}
