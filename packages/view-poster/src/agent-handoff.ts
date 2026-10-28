import { pageIdOf, POSTER_ELEMENTS } from '@unidocs/doctype-poster';
import type { HostImplementation } from '@unidocs/view-client';
import type { PosterSession } from './session.js';

/** Save before creating a location, so newly inserted pages and elements exist
 * in the formal snapshot the Host validates and the Agent will actually read. */
export async function composePosterComment(session: PosterSession, host: HostImplementation, ids: string[], currentPageId?: string): Promise<void> {
  const pageId = currentPageId ?? (ids.length ? pageIdOf(session.scene, ids[0]) : null);
  if (!pageId || !session.scene.pages[pageId]) throw new Error('找不到要批注的页面。');
  const elementIds = currentPageId ? session.scene.pages[pageId].childIds.slice(0, 128) : [...ids];
  if (!elementIds.length) throw new Error('当前页面为空，请先添加内容，或从整篇批注描述你想创建的海报。');
  if (elementIds.some(id => pageIdOf(session.scene, id) !== pageId)) throw new Error('评论元素必须属于同一页面。');
  const { versionIdx } = await session.prepareForAgent();
  const pageNumber = session.scene.pageOrder.indexOf(pageId) + 1;
  const label = `第 ${pageNumber} 页 · ${session.scene.pages[pageId].name}${currentPageId ? '（本页）' : ` · ${elementIds.map(id => session.scene.elements[id].name).join('、')}`}`;
  await host.composeComment({ baseVersionIdx: versionIdx,
    location: { documentContractIdx: 0, locationType: POSTER_ELEMENTS, payload: { pageId, elementIds } },
    anchor: { top: 70, left: 340, width: 250, height: 150 }, label });
}
