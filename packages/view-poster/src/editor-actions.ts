import { assertPosterScene, clonePoster, collectResourceEntries, collectResourceReferences, createPosterPage, effectivePageSize, invertTransform, migratePosterScene, multiplyTransform, newPosterId, pageElementIds, pageIdOf, parentIdOf, posterLimitsForVersion, remapResourceReferences, sameAssetMetadata, sameResourceMetadata, validateAssetBytes, worldTransform, type DraftResourceEntry, type LocalAssetBytes, type PosterDraftScene, type PosterDraftSceneV4, type PosterOperation, type Transform } from '@unidocs/doctype-poster';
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
export type TargetResourceIndex = ReadonlyMap<string, DraftResourceEntry>;
export interface PastedSelection { scene: PosterDraftScene; ids: string[]; bytes: LocalAssetBytes; needsTextLayoutReview: boolean; sourceScene?: PosterDraftScene }
function forTargetVersion(source: PosterDraftScene, target: PosterDraftScene): PosterDraftScene {
  assertPosterScene(source); assertPosterScene(target);
  if (source.schemaVersion > target.schemaVersion) throw new Error('新版组件不能导入旧版文档，请使用对应版本的文档。');
  return migratePosterScene(source, target.schemaVersion);
}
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

/** v4 resources are reusable only with a known immutable kind, metadata and bytes. */
function importV4Resources(target: PosterDraftSceneV4, source: PosterDraftSceneV4, sourceBytes: LocalAssetBytes, targetBytes: LocalAssetBytes, targetResources?: TargetResourceIndex): { source: PosterDraftSceneV4; bytes: LocalAssetBytes } {
  validateAssetBytes(source, sourceBytes);
  const known = new Map(targetResources), current = collectResourceEntries(target);
  for (const entry of current) {
    const previous = known.get(entry.id);
    if (previous && !sameResourceMetadata(previous, entry)) throw new Error('目标保留素材的类型或元数据不一致。');
    known.set(entry.id, entry);
  }
  const entries = collectResourceEntries(source), reserved = new Set([...Object.keys(targetBytes), ...current.map(entry => entry.id), ...entries.map(entry => entry.id)]);
  const imageIds: Record<string, string> = {}, fontSourceIds: Record<string, string> = {}, fontIds: Record<string, string> = {}, bytes: LocalAssetBytes = {};
  const mappedResources = new Set<string>();
  for (const entry of entries) {
    const data = sourceBytes[entry.id];
    const reusable = [entry.id, ...known.keys()].find(id => {
      const previous = known.get(id), existing = bytes[id] ?? targetBytes[id];
      return !mappedResources.has(id) && previous && sameResourceMetadata(previous, entry) && existing instanceof Uint8Array && existing.byteLength === data.byteLength && existing.every((value, index) => value === data[index]);
    });
    let id = reusable ?? entry.id;
    if (!reusable && (known.has(id) || Object.hasOwn(targetBytes, id) || Object.hasOwn(bytes, id))) {
      do { id = newPosterId(entry.kind === 'font' ? 'font-source' : 'asset'); } while (reserved.has(id));
    }
    reserved.add(id); mappedResources.add(id);
    (entry.kind === 'image' ? imageIds : fontSourceIds)[entry.id] = id;
    if (!reusable) bytes[id] = Uint8Array.from(data);
    if (entry.kind === 'image') target.assets[id] = clonePoster(entry.metadata);
    else target.fontSources[id] = clonePoster(entry.metadata);
    known.set(id, { ...entry, id });
  }
  const reservedFonts = new Set([...Object.keys(target.fonts), ...Object.keys(source.fonts)]);
  for (const [original, value] of Object.entries(source.fonts)) {
    const font = value.kind === 'user' ? { ...value, sourceId: fontSourceIds[value.sourceId] } : clonePoster(value);
    let id = original;
    // SDK CBOR and native/clipboard JSON may enumerate identical font fields differently.
    const equal = (a: typeof font, b: typeof font) => a.kind === 'user' && b.kind === 'user'
      ? a.sourceId === b.sourceId && a.family === b.family && a.postscriptName === b.postscriptName && a.weight === b.weight && a.style === b.style
      : a.kind === 'builtin' && b.kind === 'builtin' && a.family === b.family && a.weight === b.weight && a.style === b.style
        && a.builtinVersion === b.builtinVersion && a.digest === b.digest;
    if (target.fonts[id] && !equal(target.fonts[id], font)) {
      if (font.kind === 'builtin') throw new Error('内置字体标识不能重新绑定。');
      do { id = newPosterId('font'); } while (reservedFonts.has(id));
    }
    reservedFonts.add(id); fontIds[original] = id; target.fonts[id] = font;
  }
  const total = Object.values({ ...targetBytes, ...bytes }).reduce((sum, data) => sum + data.byteLength, 0);
  if (total > posterLimitsForVersion(4).totalResourceBytes) throw new RangeError('素材与保留历史超过本地草稿容量。');
  return { source: remapResourceReferences(source, { imageIds, fontSourceIds, fontIds }), bytes };
}

export function pasteSelection(target: PosterDraftScene, pageId: string, clipboard: EditorClipboard, offset = 24, targetBytes: LocalAssetBytes = {}, targetResources?: TargetResourceIndex): PastedSelection {
  if (!target.pages[pageId]) throw new Error('目标页面不存在');
  const sourceScene = clonePoster(clipboard.scene), needsTextLayoutReview = sourceScene.schemaVersion < 4 && target.schemaVersion === 4;
  clipboard = { ...clipboard, scene: forTargetVersion(clipboard.scene, target) };
  if (target.schemaVersion === 4 && clipboard.scene.schemaVersion === 4) {
    const next = clonePoster(target), selected = captureSelection(clipboard.scene, clipboard.bytes, clipboard.ids);
    if (selected.scene.schemaVersion !== 4) throw new Error('组件版本无效');
    const imported = importV4Resources(next, selected.scene, selected.bytes, targetBytes, targetResources), source = imported.source;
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
export function applyPageTemplate(scene: PosterDraftScene, pageId: string, template: PosterDraftScene): PosterDraftScene {
  if (collectResourceEntries(template).length) throw new Error('含图片或字体源的模板需要同时应用素材字节');
  return copyTemplatePages(scene, pageId, template, {}, {}, { mode: 'replace-page' }, true).scene;
}

export interface AppliedLibraryTemplate { scene: PosterDraftScene; bytes: LocalAssetBytes; pageId: string; needsTextLayoutReview: boolean; sourceScene?: PosterDraftScene }
export type TemplateApplication =
  | { mode: 'replace-page'; pageIndex?: number; sizePolicy?: 'adopt-source' | 'fit-current' }
  | { mode: 'insert-pages'; pageIndex?: number };

/** Apply an already materialized template in one session.replace call, including its immutable image bytes. */
export function applyLibraryTemplate(scene: PosterDraftScene, pageId: string, template: PosterDraftScene, templateBytes: LocalAssetBytes = {}, targetBytes: LocalAssetBytes = {}): AppliedLibraryTemplate {
  return applyLibraryTemplatePages(scene, pageId, template, templateBytes, targetBytes);
}

/** Copy a selected template page or an entire set as one validated, undoable change. */
export function applyLibraryTemplatePages(scene: PosterDraftScene, pageId: string, template: PosterDraftScene, templateBytes: LocalAssetBytes = {}, targetBytes: LocalAssetBytes = {}, application: TemplateApplication = { mode: 'replace-page' }, targetResources?: TargetResourceIndex): AppliedLibraryTemplate {
  const result = copyTemplatePages(scene, pageId, template, templateBytes, targetBytes, application, false, targetResources);
  validateAssetBytes(result.scene, { ...targetBytes, ...result.bytes });
  return result;
}

function copyTemplatePages(scene: PosterDraftScene, pageId: string, template: PosterDraftScene, templateBytes: LocalAssetBytes, targetBytes: LocalAssetBytes, application: TemplateApplication, preserveIds: boolean, targetResources?: TargetResourceIndex): AppliedLibraryTemplate {
  assertPosterScene(scene); assertPosterScene(template);
  const sourceScene = clonePoster(template), needsTextLayoutReview = sourceScene.schemaVersion < 4 && scene.schemaVersion === 4;
  template = forTargetVersion(template, scene);
  const limits = posterLimitsForVersion(scene.schemaVersion);
  if (!scene.pages[pageId]) throw new Error('目标页面不存在');
  if (!['replace-page', 'insert-pages'].includes(application.mode)) throw new Error('模板应用方式无效');
  if (Object.hasOwn(application, 'sizePolicy') && (application.mode !== 'replace-page' || !['adopt-source', 'fit-current'].includes(application.sizePolicy!))) throw new Error('模板尺寸策略无效');
  const pageIndex = application.pageIndex ?? 0;
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= template.pageOrder.length) throw new Error('模板页面不存在');
  const sourcePageIds = application.mode === 'insert-pages' && application.pageIndex === undefined ? template.pageOrder : [template.pageOrder[pageIndex]];
  const removed = application.mode === 'replace-page' ? pageElementIds(scene, pageId) : [];
  if (removed.some(id => scene.elements[id].locked)) throw new Error('页面包含锁定元素，请先解锁后应用模板');
  const blank = scene.pageOrder.length === 1 && Object.keys(scene.elements).length === 0;
  const pageCount = blank ? sourcePageIds.length : scene.pageOrder.length + (application.mode === 'insert-pages' ? sourcePageIds.length : 0);
  if (pageCount > limits.pages) throw new Error(`添加模板后超过 ${limits.pages} 页上限`);
  const elementCount = Object.keys(scene.elements).length - removed.length + sourcePageIds.reduce((sum, id) => sum + pageElementIds(template, id).length, 0);
  if (elementCount > limits.elements) throw new Error(`模板超出元素预算：整个设计最多 ${limits.elements} 个元素`);
  const next = clonePoster(scene);
  if (blank) {
    // Frozen v1/v2 templates retain their global-size and stretch behavior.
    // A v3 blank design adopts actual source pages, keeping its new-page default.
    if (next.schemaVersion < 3) next.pageSize = clonePoster(template.pageSize);
    next.pageOrder = []; next.pages = {}; next.fonts = {};
  }
  for (const id of removed) delete next.elements[id];
  const transferred: LocalAssetBytes = {};
  if (next.schemaVersion === 4 && template.schemaVersion === 4) {
    // Restrict imported tables to the selected template pages before remapping.
    const closure = collectResourceReferences(template, sourcePageIds.flatMap(id => template.pages[id].childIds));
    template = clonePoster(template);
    for (const id of Object.keys(template.assets)) if (!closure.imageIds.includes(id)) delete template.assets[id];
    for (const id of Object.keys(template.fontSources)) if (!closure.fontSourceIds.includes(id)) delete template.fontSources[id];
    for (const id of Object.keys(template.fonts)) if (!closure.fontIds.includes(id)) delete template.fonts[id];
    const selectedElements = new Set(sourcePageIds.flatMap(id => pageElementIds(template, id)));
    for (const id of Object.keys(template.elements)) if (!selectedElements.has(id)) delete template.elements[id];
    for (const id of Object.keys(template.pages)) if (!sourcePageIds.includes(id)) delete template.pages[id];
    template.pageOrder = [...sourcePageIds];
    const imported = importV4Resources(next, template, templateBytes, targetBytes, targetResources);
    template = imported.source; Object.assign(transferred, imported.bytes);
  } else Object.assign(next.fonts, clonePoster(template.fonts));
  const reserved = new Set([...Object.keys(next.elements), ...Object.keys(next.pages)]);
  const targetPageIds = sourcePageIds.map((sourcePageId, index) => {
    let copiedId = next.schemaVersion >= 3 && application.mode === 'replace-page' ? pageId
      : blank && index === 0 ? sourcePageId : application.mode === 'replace-page' ? pageId : newPosterId('page');
    if (application.mode !== 'replace-page' || blank) {
      while (reserved.has(copiedId)) copiedId = newPosterId('page');
    }
    reserved.add(copiedId);
    if (next.schemaVersion === 3 || next.schemaVersion === 4) {
      const size = !blank && application.mode === 'replace-page' && application.sizePolicy === 'fit-current'
        ? effectivePageSize(scene, pageId) : effectivePageSize(template, sourcePageId);
      next.pages[copiedId] = next.schemaVersion === 4 ? createPosterPage(4, { ...template.pages[sourcePageId], childIds: [], size }) : createPosterPage(3, { ...template.pages[sourcePageId], background: template.pages[sourcePageId].background as string, childIds: [], size });
    } else {
      const sourcePage = template.pages[sourcePageId];
      if (typeof sourcePage.background !== 'string') throw new Error('旧版页面不支持渐变背景');
      next.pages[copiedId] = { name: sourcePage.name, background: sourcePage.background, childIds: [] };
    }
    return copiedId;
  });
  if (blank) next.pageOrder = targetPageIds;
  else if (application.mode === 'insert-pages') next.pageOrder.splice(next.pageOrder.indexOf(pageId) + 1, 0, ...targetPageIds);
  const bytes: LocalAssetBytes = transferred, assets = new Map<string, string>();
  function copyAsset(original: string): string {
    const known = assets.get(original); if (known) return known;
    const asset = template.assets[original], data = templateBytes[original];
    if (!asset || !(data instanceof Uint8Array) || data.byteLength !== asset.byteLength) throw new Error('模板图片字节缺失或损坏');
    // Matching IDs or metadata alone cannot establish immutable image identity. Include
    // bytes retained only by Undo, so reapplying a bundled photo does not spend its budget twice.
    const reusable = [original, ...Object.keys(targetBytes), ...Object.keys(bytes)].find(id => {
      const existing = bytes[id] ?? targetBytes[id], metadata = next.assets[id] ?? scene.assets[id];
      return (!metadata || sameAssetMetadata(metadata, asset)) && existing instanceof Uint8Array
        && existing.byteLength === data.byteLength && existing.every((value, index) => value === data[index]);
    });
    let assetId = reusable ?? original;
    if (!reusable) {
      while (Object.hasOwn(next.assets, assetId) || Object.hasOwn(targetBytes, assetId) || Object.hasOwn(bytes, assetId)) assetId = newPosterId('asset');
      bytes[assetId] = Uint8Array.from(data);
    }
    assets.set(original, assetId); next.assets[assetId] = clonePoster(asset); return assetId;
  }
  function copy(id: string): string {
    let copiedId = preserveIds && !reserved.has(id) ? id : newPosterId();
    while (reserved.has(copiedId)) copiedId = newPosterId();
    reserved.add(copiedId);
    const element = clonePoster(template.elements[id]);
    if (element.type === 'group') element.childIds = element.childIds.map(copy);
    if (element.type === 'image' && element.assetId && next.schemaVersion !== 4) element.assetId = copyAsset(element.assetId);
    next.elements[copiedId] = element; return copiedId;
  }
  sourcePageIds.forEach((sourcePageId, index) => {
    let scale: Transform = [1, 0, 0, 1, 0, 0];
    if (next.schemaVersion < 3) scale = [next.pageSize.width / template.pageSize.width, 0, 0, next.pageSize.height / template.pageSize.height, 0, 0];
    else if (!blank && application.mode === 'replace-page' && application.sizePolicy === 'fit-current') {
      const source = effectivePageSize(template, sourcePageId), target = effectivePageSize(next, targetPageIds[index]);
      const ratio = Math.min(target.width / source.width, target.height / source.height);
      scale = [ratio, 0, 0, ratio, (target.width - source.width * ratio) / 2, (target.height - source.height * ratio) / 2];
    }
    next.pages[targetPageIds[index]].childIds = template.pages[sourcePageId].childIds.map(id => {
      const copiedId = copy(id), element = next.elements[copiedId];
      element.transform = multiplyTransform(scale, element.transform); return copiedId;
    });
  });
  const used = new Set(Object.values(next.elements).flatMap(e => e.type === 'image' && e.assetId ? [e.assetId] : []));
  for (const id of Object.keys(next.assets)) if (!used.has(id)) delete next.assets[id];
  if (next.schemaVersion === 4) {
    const closure = collectResourceReferences(next);
    for (const id of Object.keys(next.fonts)) if (!closure.fontIds.includes(id)) delete next.fonts[id];
    for (const id of Object.keys(next.fontSources)) if (!closure.fontSourceIds.includes(id)) delete next.fontSources[id];
  }
  assertPosterScene(next); return { scene: next, bytes, pageId: targetPageIds[0], needsTextLayoutReview, ...(needsTextLayoutReview ? { sourceScene } : {}) };
}
