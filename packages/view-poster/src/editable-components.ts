import { applyOperations, assertPosterScene, clonePoster, createPosterPage, effectivePageSize, initialPosterScene, multiplyTransform, newPosterId, normalizeTextRuns, pageIdOf, parentIdOf, validateAssetBytes, worldTransform, type ElementStylePatch, type LocalAssetBytes, type Paint, type PosterDraftScene, type PosterElement, type PosterOperation } from '@unidocs/doctype-poster';
import { boundsOf, captureSelection, pasteSelection, selectionRoots, type TargetResourceIndex } from './editor-actions.js';
import { isEffectivelyLocked } from './geometry.js';

export function componentElementIds(scene: PosterDraftScene, roots: readonly string[]): string[] {
  const result: string[] = [];
  function visit(id: string) { const element = scene.elements[id]; if (!element) return; result.push(id); if (element.type === 'group') element.childIds.forEach(visit); }
  selectionRoots(scene, roots).forEach(visit); return result;
}

/** Clicking a composition selects it as a unit; explicit child selection remains editable. */
export function canvasSelectionTarget(scene: PosterDraftScene, id: string, selected: readonly string[], direct = false): string {
  if (direct || selected.includes(id)) return id;
  let target = id, parent = parentIdOf(scene, id);
  while (parent && scene.elements[parent]) { target = parent; if (selected.includes(parent)) break; parent = parentIdOf(scene, parent); }
  return target;
}

export function insertComponent(target: PosterDraftScene, pageId: string, source: PosterDraftScene, sourceBytes: LocalAssetBytes = {}, targetBytes: LocalAssetBytes = {}, point?: { x: number; y: number }, name?: string, targetResources?: TargetResourceIndex) {
  assertPosterScene(source);
  if (source.pageOrder.length !== 1) throw new Error('组件文件必须只有一页，请先选中需要的图层并导出组件');
  const sourcePage = source.pages[source.pageOrder[0]], roots = sourcePage.childIds;
  if (!roots.length) throw new Error('组件中没有可插入的图层');
  const copied = pasteSelection(target, pageId, captureSelection(source, sourceBytes, roots), 0, targetBytes, targetResources);
  // Scale the component's artboard uniformly, retaining every local path and text style.
  const targetSize = effectivePageSize(target, pageId), sourceSize = effectivePageSize(source, source.pageOrder[0]);
  const ratio = Math.min(1, targetSize.width * .8 / sourceSize.width, targetSize.height * .65 / sourceSize.height);
  const width = sourceSize.width * ratio, height = sourceSize.height * ratio;
  const x = Math.max(0, Math.min(targetSize.width - width, (point?.x ?? targetSize.width / 2) - width / 2));
  const y = Math.max(0, Math.min(targetSize.height - height, (point?.y ?? targetSize.height / 2) - height / 2));
  for (const id of copied.ids) copied.scene.elements[id].transform = multiplyTransform([ratio, 0, 0, ratio, x, y], copied.scene.elements[id].transform);
  let groupId = copied.ids[0];
  if (copied.ids.length !== 1 || copied.scene.elements[groupId].type !== 'group') {
    groupId = newPosterId('component');
    // Wrapping a new copied tree must preserve its lock flags. Grouping existing
    // artwork stays protected; only these unattached-to-session copies are unlocked
    // while computing the wrapper, then restored before validation/commit.
    const lockedIds = componentElementIds(copied.scene, copied.ids).filter(id => copied.scene.elements[id].locked);
    for (const id of lockedIds) copied.scene.elements[id].locked = false;
    copied.scene = applyOperations(copied.scene, [{ type: 'groupElements', elementIds: copied.ids, groupId, name: name ?? sourcePage.name }]);
    for (const id of lockedIds) copied.scene.elements[id].locked = true;
  } else copied.scene.elements[groupId].name = name ?? sourcePage.name;
  validateAssetBytes(copied.scene, { ...targetBytes, ...copied.bytes });
  return { ...copied, ids: [groupId] };
}

/** Export only the selected tree and its real bytes, independent of the original page. */
export function extractComponent(scene: PosterDraftScene, bytes: LocalAssetBytes, ids: string[]) {
  assertPosterScene(scene);
  const roots = selectionRoots(scene, ids);
  if (!roots.length) throw new Error('请先选择需要复用的图层');
  const pageId = pageIdOf(scene, roots[0]);
  if (!pageId || roots.some(id => pageIdOf(scene, id) !== pageId)) throw new Error('只能导出同一页面中的组件');
  const boxes = componentElementIds(scene, roots).map(id => {
    const element = scene.elements[id], t = worldTransform(scene, id), box = boundsOf(scene, id);
    const padding = (element.type === 'text' ? Math.max(element.background?.padding ?? 0, element.outline?.width ?? 0) : 'strokeWidth' in element ? element.strokeWidth : 0)
      + (element.shadow ? element.shadow.blur * 2 + Math.max(Math.abs(element.shadow.offsetX), Math.abs(element.shadow.offsetY)) : 0);
    // Project the local effect rectangle through the full affine transform.
    // Column lengths alone underestimate padding on rotated or skewed text.
    const insetX = padding * (Math.abs(t[0]) + Math.abs(t[2])) + 12;
    const insetY = padding * (Math.abs(t[1]) + Math.abs(t[3])) + 12;
    return { x: box.x - insetX, y: box.y - insetY, right: box.x + box.width + insetX, bottom: box.y + box.height + insetY };
  });
  const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y));
  const blank = initialPosterScene(scene.schemaVersion); blank.pageSize = { width: Math.max(64, Math.ceil(Math.max(...boxes.map(box => box.right)) - x)), height: Math.max(64, Math.ceil(Math.max(...boxes.map(box => box.bottom)) - y)) };
  const name = roots.length === 1 ? scene.elements[roots[0]].name : '自定义组件';
  blank.pages['page-1'] = createPosterPage(blank.schemaVersion, { name, background: 'transparent', size: blank.pageSize });
  const copied = pasteSelection(blank, 'page-1', captureSelection(scene, bytes, roots), 0);
  for (const id of copied.ids) { copied.scene.elements[id].transform[4] -= x; copied.scene.elements[id].transform[5] -= y; }
  validateAssetBytes(copied.scene, copied.bytes);
  return { scene: copied.scene, bytes: copied.bytes, name };
}

const rgb = (color: string) => color === 'transparent' || color.slice(7).toLowerCase() === '00' ? null : color.slice(0, 7).toLowerCase();
const paintColors = (paint: Paint): string[] => typeof paint === 'string' ? [paint] : paint.stops.map(stop => stop.color);
function colorsOf(element: PosterElement): string[] {
  return [...('fill' in element ? paintColors(element.fill) : []), ...('stroke' in element && element.strokeWidth > 0 ? paintColors(element.stroke) : []),
    ...(element.type === 'text' && 'defaultStyle' in element ? [element.defaultStyle.fill, ...element.runs.map(run => run.style.fill)].flatMap(paintColors) : []),
    ...(element.shadow ? [element.shadow.color] : []), ...(element.type === 'text' ? [element.outline?.color, element.background?.color].filter((color): color is string => !!color) : [])];
}
export function componentColors(scene: PosterDraftScene, ids: readonly string[]): string[] {
  return [...new Set(componentElementIds(scene, ids).flatMap(id => colorsOf(scene.elements[id])).map(rgb).filter((color): color is string => !!color))];
}
export function recolorComponent(scene: PosterDraftScene, ids: readonly string[], from: string, to: string): PosterDraftScene {
  if (!/^#[a-f\d]{6}$/i.test(to)) throw new Error('请选择有效的 RGB 颜色');
  const members = componentElementIds(scene, ids);
  if (members.some(id => isEffectivelyLocked(scene, id))) throw new Error('组件包含锁定图层，请先解锁再修改配色');
  const replace = (color: string) => rgb(color) === rgb(from) ? to.toLowerCase() + color.slice(7) : color;
  if (scene.schemaVersion === 4) {
    const next = clonePoster(scene);
    const paint = (value: Paint): Paint => typeof value === 'string' ? replace(value) : { ...value, stops: value.stops.map(stop => ({ ...stop, color: replace(stop.color) })) };
    for (const id of members) {
      const element = next.elements[id];
      if ('fill' in element) element.fill = paint(element.fill);
      if ('stroke' in element) element.stroke = paint(element.stroke);
      if (element.shadow) element.shadow.color = replace(element.shadow.color);
      if (element.type === 'text') {
        element.defaultStyle.fill = paint(element.defaultStyle.fill);
        element.runs = normalizeTextRuns(element.text, element.runs.map(run => ({ ...run, style: { ...run.style, fill: paint(run.style.fill) } })));
        if (element.outline) element.outline.color = replace(element.outline.color);
        if (element.background) element.background.color = replace(element.background.color);
      }
    }
    assertPosterScene(next); return next;
  }
  const operations: PosterOperation[] = members.flatMap(elementId => {
    const e = scene.elements[elementId], patch: ElementStylePatch = {};
    if ('fill' in e && replace(e.fill) !== e.fill) patch.fill = replace(e.fill);
    if ('stroke' in e && replace(e.stroke) !== e.stroke) patch.stroke = replace(e.stroke);
    if (e.shadow && replace(e.shadow.color) !== e.shadow.color) patch.shadow = { ...e.shadow, color: replace(e.shadow.color) };
    if (e.type === 'text') {
      if (e.outline && replace(e.outline.color) !== e.outline.color) patch.outline = { ...e.outline, color: replace(e.outline.color) };
      if (e.background && replace(e.background.color) !== e.background.color) patch.background = { ...e.background, color: replace(e.background.color) };
    }
    return Object.keys(patch).length ? [{ type: 'updateStyle', elementId, patch }] : [];
  });
  return operations.length ? applyOperations(scene, operations) : clonePoster(scene);
}
