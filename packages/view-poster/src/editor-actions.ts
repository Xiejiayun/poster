import { applyPageTemplate, applyLibraryTemplatePages as copyLibraryTemplatePages, importV4Resources, templateForTargetVersion as forTargetVersion, type AppliedLibraryTemplate, type TemplateApplication, type TargetResourceIndex } from '@unidocs/doctype-poster';
export { applyPageTemplate };
export type { AppliedLibraryTemplate, TemplateApplication, TargetResourceIndex };
import { assertPosterScene, clonePoster, collectResourceReferences, effectivePageSize, invertTransform, newPosterId, pageIdOf, parentIdOf, sameAssetMetadata, validateAssetBytes, worldTransform, type LocalAssetBytes, type PosterDraftScene, type PosterOperation, type Transform } from '@unidocs/doctype-poster';
import { isEffectivelyLocked } from './geometry.js';

/** A selection may contain a group and its children. Act on the highest selected ancestor once. */
export function selectionRoots(scene: PosterDraftScene, ids: readonly string[]): string[] {
  const selected = new Set(ids.filter(id => Object.hasOwn(scene.elements, id)));
  return [...selected].filter(id => { let parent = parentIdOf(scene, id); while (parent && scene.elements[parent]) { if (selected.has(parent)) return false; parent = parentIdOf(scene, parent); } return true; });
}
export function boundsOf(scene: PosterDraftScene, id: string) {
  const e = scene.elements[id], t = worldTransform(scene, id);
  const points = [[0, 0], [e.width, 0], [0, e.height], [e.width, e.height]].map(([x, y]) => ({ x: t[0] * x + t[2] * y + t[4], y: t[1] * x + t[3] * y + t[5] }));
  const x = Math.min(...points.map(p => p.x)), y = Math.min(...points.map(p => p.y));
  return { x, y, width: Math.max(...points.map(p => p.x)) - x, height: Math.max(...points.map(p => p.y)) - y };
}
export function translated(scene: PosterDraftScene, id: string, dx: number, dy: number): Transform {
  const parent = parentIdOf(scene, id), inverse = parent && scene.elements[parent] ? invertTransform(worldTransform(scene, parent)) : [1, 0, 0, 1, 0, 0];
  const t: Transform = [...scene.elements[id].transform]; t[4] += inverse[0] * dx + inverse[2] * dy; t[5] += inverse[1] * dx + inverse[3] * dy; return t;
}
export function moveSelection(scene: PosterDraftScene, ids: string[], dx: number, dy: number): PosterOperation[] {
  return selectionRoots(scene, ids).map(id => ({ type: 'setTransform', elementId: id, transform: translated(scene, id, dx, dy) }));
}
export type Alignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom' | 'horizontal' | 'vertical';
export function alignSelection(scene: PosterDraftScene, ids: string[], alignment: Alignment): PosterOperation[] {
  const roots = selectionRoots(scene, ids);
  if (!roots.length) return [];
  const pageId = pageIdOf(scene, roots[0]);
  if (!pageId || roots.some(id => pageIdOf(scene, id) !== pageId)) throw new Error('只能对齐同一页面中的元素');
  const pageSize = effectivePageSize(scene, pageId);
  if (roots.some(id => isEffectivelyLocked(scene, id))) throw new Error('请先解锁所选元素');
  const boxes = roots.map(id => ({ id, ...boundsOf(scene, id) }));
  if (alignment === 'horizontal' || alignment === 'vertical') {
    if (boxes.length < 3) throw new Error('等距分布需要至少三个元素');
    const axis = alignment === 'horizontal' ? 'x' : 'y', dimension = alignment === 'horizontal' ? 'width' : 'height';
    boxes.sort((a, b) => a[axis] - b[axis]);
    const first = boxes[0], last = boxes[boxes.length - 1];
    const gap = (last[axis] + last[dimension] - first[axis] - boxes.reduce((sum, b) => sum + b[dimension], 0)) / (boxes.length - 1);
    let position = first[axis];
    return boxes.map(box => { const delta = position - box[axis]; position += box[dimension] + gap; return { type: 'setTransform', elementId: box.id, transform: translated(scene, box.id, axis === 'x' ? delta : 0, axis === 'y' ? delta : 0) }; });
  }
  const frame = roots.length === 1 ? { x: 0, y: 0, right: pageSize.width, bottom: pageSize.height } : { x: Math.min(...boxes.map(b => b.x)), y: Math.min(...boxes.map(b => b.y)), right: Math.max(...boxes.map(b => b.x + b.width)), bottom: Math.max(...boxes.map(b => b.y + b.height)) };
  return boxes.map(box => {
    const dx = alignment === 'left' ? frame.x - box.x : alignment === 'right' ? frame.right - box.x - box.width : alignment === 'center' ? (frame.x + frame.right - box.width) / 2 - box.x : 0;
    const dy = alignment === 'top' ? frame.y - box.y : alignment === 'bottom' ? frame.bottom - box.y - box.height : alignment === 'middle' ? (frame.y + frame.bottom - box.height) / 2 - box.y : 0;
    return { type: 'setTransform', elementId: box.id, transform: translated(scene, box.id, dx, dy) };
  });
}
export interface EditorClipboard { scene: PosterDraftScene; ids: string[]; bytes: LocalAssetBytes }
export interface PastedSelection { scene: PosterDraftScene; ids: string[]; bytes: LocalAssetBytes; needsTextLayoutReview: boolean; sourceScene?: PosterDraftScene }
export function captureSelection(scene: PosterDraftScene, bytes: LocalAssetBytes, ids: string[]): EditorClipboard {
  if (scene.schemaVersion !== 4) return { scene: clonePoster(scene), ids: selectionRoots(scene, ids), bytes: Object.fromEntries(Object.entries(bytes).map(([id, data]) => [id, Uint8Array.from(data)])) };
  return captureResourceSelection(scene, bytes, ids);
}
/** Closed selected tree for portable formats; legacy in-app capture keeps its original contract. */
export function captureResourceSelection(scene: PosterDraftScene, bytes: LocalAssetBytes, ids: string[]): EditorClipboard {
  assertPosterScene(scene);
  const roots = selectionRoots(scene, ids), pageId = roots.length ? pageIdOf(scene, roots[0]) : null;
  if (!pageId || roots.some(id => pageIdOf(scene, id) !== pageId)) throw new Error('只能复制同一页面中的有效元素');
  const selected = clonePoster(scene), retained = new Set<string>();
  const visit = (id: string) => { retained.add(id); const element = scene.elements[id]; if (element.type === 'group') element.childIds.forEach(visit); };
  roots.forEach(visit);
  for (const id of Object.keys(selected.elements)) if (!retained.has(id)) delete selected.elements[id];
  selected.pageOrder = [pageId];
  for (const id of Object.keys(selected.pages)) if (id !== pageId) delete selected.pages[id];
  selected.pages[pageId].childIds = [...roots];
  for (const id of roots) selected.elements[id].transform = worldTransform(scene, id);
  const closure = collectResourceReferences(scene, roots), resources = new Set([...closure.imageIds, ...closure.fontSourceIds]);
  for (const id of Object.keys(selected.assets)) if (!closure.imageIds.includes(id)) delete selected.assets[id];
  for (const id of Object.keys(selected.fonts)) if (!closure.fontIds.includes(id)) delete selected.fonts[id];
  if (selected.schemaVersion === 4) for (const id of Object.keys(selected.fontSources)) if (!closure.fontSourceIds.includes(id)) delete selected.fontSources[id];
  const owned = Object.fromEntries([...resources].map(id => {
    if (!(bytes[id] instanceof Uint8Array)) throw new Error(`所选素材字节缺失：${id}`);
    return [id, Uint8Array.from(bytes[id])];
  }));
  validateAssetBytes(selected, owned);
  return { scene: selected, ids: roots, bytes: owned };
}

export function pasteSelection(target: PosterDraftScene, pageId: string, clipboard: EditorClipboard, offset = 24, targetBytes: LocalAssetBytes = {}, targetResources?: TargetResourceIndex): PastedSelection {
  if (!target.pages[pageId]) throw new Error('目标页面不存在');
  const sourceScene = clonePoster(clipboard.scene), needsTextLayoutReview = sourceScene.schemaVersion < 4 && target.schemaVersion === 4;
  clipboard = { ...clipboard, scene: forTargetVersion(clipboard.scene, target) };
  if (target.schemaVersion === 4 && clipboard.scene.schemaVersion === 4) {
    const next = clonePoster(target), selected = captureSelection(clipboard.scene, clipboard.bytes, clipboard.ids);
    if (selected.scene.schemaVersion !== 4) throw new Error('组件版本无效');
    const imported = importV4Resources(next, selected.scene, selected.bytes, targetBytes, targetResources, newPosterId), source = imported.source;
    const reserved = new Set([...Object.keys(next.elements), ...Object.keys(next.pages)]);
    const copy = (id: string): string => {
      let nextId = newPosterId(); while (reserved.has(nextId)) nextId = newPosterId(); reserved.add(nextId);
      const element = clonePoster(source.elements[id]);
      if (element.type === 'group') element.childIds = element.childIds.map(copy);
      next.elements[nextId] = element; return nextId;
    };
    const ids = selected.ids.map(id => { const nextId = copy(id), element = next.elements[nextId]; element.transform[4] += offset; element.transform[5] += offset; element.name += ' 副本'; return nextId; });
    next.pages[pageId].childIds.push(...ids); validateAssetBytes(next, { ...targetBytes, ...imported.bytes });
    return { scene: next, ids, bytes: imported.bytes, needsTextLayoutReview, ...(needsTextLayoutReview ? { sourceScene } : {}) };
  }
  const next = clonePoster(target), bytes: LocalAssetBytes = {}, assetIds = new Map<string, string>();
  function copy(id: string): string {
    const e = clonePoster(clipboard.scene.elements[id]), newId = newPosterId();
    if (e.type === 'group') e.childIds = e.childIds.map(copy);
    if (e.type === 'text' && 'fontId' in e) next.fonts[e.fontId] = clonePoster(clipboard.scene.fonts[e.fontId]);
    if (e.type === 'image' && e.assetId) {
      const original = e.assetId;
      if (!assetIds.has(original)) {
        const asset = clipboard.scene.assets[original], source = clipboard.bytes[original], existing = targetBytes[original];
        if (!asset || !(source instanceof Uint8Array) || source.byteLength !== asset.byteLength) throw new Error('剪贴板图片字节缺失或损坏');
        // An ID can be imported from another design, so matching metadata alone is not proof of identical pixels.
        // Retained Undo bytes may also safely restore a deleted reference without spending the asset budget twice.
        const reusable = (!target.assets[original] || sameAssetMetadata(target.assets[original], asset))
          && existing instanceof Uint8Array && existing.byteLength === source.byteLength && existing.every((value, index) => value === source[index]);
        const assetId = reusable ? original : newPosterId('asset');
        assetIds.set(original, assetId); next.assets[assetId] = clonePoster(asset);
        if (!reusable) bytes[assetId] = Uint8Array.from(source);
      }
      e.assetId = assetIds.get(original)!;
    }
    next.elements[newId] = e; return newId;
  }
  const ids = clipboard.ids.map(id => { const newId = copy(id), e = next.elements[newId]; e.transform = worldTransform(clipboard.scene, id); e.transform[4] += offset; e.transform[5] += offset; e.name += ' 副本'; return newId; });
  next.pages[pageId].childIds.push(...ids); assertPosterScene(next); return { scene: next, ids, bytes, needsTextLayoutReview: false };
}

export function applyLibraryTemplate(scene: PosterDraftScene, pageId: string, template: PosterDraftScene, templateBytes: LocalAssetBytes = {}, targetBytes: LocalAssetBytes = {}): AppliedLibraryTemplate {
  return applyLibraryTemplatePages(scene, pageId, template, templateBytes, targetBytes);
}
export function applyLibraryTemplatePages(scene: PosterDraftScene, pageId: string, template: PosterDraftScene, templateBytes: LocalAssetBytes = {}, targetBytes: LocalAssetBytes = {}, application: TemplateApplication = { mode: 'replace-page' }, targetResources?: TargetResourceIndex, idPrefix = newPosterId('template')): AppliedLibraryTemplate {
  return copyLibraryTemplatePages(scene, pageId, template, templateBytes, targetBytes, application, targetResources, idPrefix);
}
