import { clonePoster, createPosterPage, effectivePageSize, multiplyTransform, posterLimitsForVersion, sameAssetMetadata, type LocalAssetBytes, type PosterDraftScene, type PosterDraftSceneV4, type Transform } from './model.js';
import { assertPosterScene } from './validation.js';
import { migratePosterScene } from './migrations.js';
import { pageElementIds } from './operations.js';
import { collectResourceEntries, collectResourceReferences, remapResourceReferences, sameResourceMetadata, type DraftResourceEntry } from './resources.js';
import { validateAssetBytes } from './native.js';

export type TargetResourceIndex = ReadonlyMap<string, DraftResourceEntry>;
/** IDs are document identifiers, not credentials. The caller owns a stable intent seed. */
export function createTemplateIdFactory(idPrefix: string): (prefix?: string) => string {
  if (typeof idPrefix !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(idPrefix)) throw new Error('模板 ID 前缀无效');
  let counter = 0;
  return (prefix = 'element') => {
    if (typeof prefix !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(prefix)) throw new Error('模板元素 ID 前缀无效');
    if (++counter > 100000) throw new Error('模板 ID 分配超过预算');
    return `${idPrefix}-${prefix}-${counter}`;
  };
}

export function templateForTargetVersion(source: PosterDraftScene, target: PosterDraftScene): PosterDraftScene {
  assertPosterScene(source); assertPosterScene(target);
  if (source.schemaVersion > target.schemaVersion) throw new Error('新版组件不能导入旧版文档，请使用对应版本的文档。');
  return migratePosterScene(source, target.schemaVersion);
}
/** v4 resources are reusable only with a known immutable kind, metadata and bytes. */
export function importV4Resources(target: PosterDraftSceneV4, source: PosterDraftSceneV4, sourceBytes: LocalAssetBytes, targetBytes: LocalAssetBytes, targetResources?: TargetResourceIndex, makeId: (prefix?: string) => string = createTemplateIdFactory('resource')): { source: PosterDraftSceneV4; bytes: LocalAssetBytes } {
  validateAssetBytes(source, sourceBytes);
  const known = new Map(targetResources), current = collectResourceEntries(target);
  for (const entry of current) {
    const previous = known.get(entry.id);
    if (previous && !sameResourceMetadata(previous, entry)) throw new Error('目标保留素材的类型或元数据不一致。');
    known.set(entry.id, entry);
  }
  const entries = collectResourceEntries(source).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0), reserved = new Set([...known.keys(), ...Object.keys(targetBytes), ...current.map(entry => entry.id), ...entries.map(entry => entry.id)]);
  const imageIds: Record<string, string> = {}, fontSourceIds: Record<string, string> = {}, fontIds: Record<string, string> = {}, bytes: LocalAssetBytes = {};
  const mappedResources = new Set<string>();
  for (const entry of entries) {
    const data = sourceBytes[entry.id];
    const reusable = [entry.id, ...[...known.keys()].sort()].find(id => {
      const previous = known.get(id), existing = bytes[id] ?? targetBytes[id];
      return !mappedResources.has(id) && previous && sameResourceMetadata(previous, entry) && existing instanceof Uint8Array && existing.byteLength === data.byteLength && existing.every((value, index) => value === data[index]);
    });
    let id = reusable ?? entry.id;
    if (!reusable && (known.has(id) || Object.hasOwn(targetBytes, id) || Object.hasOwn(bytes, id))) {
      do { id = makeId(entry.kind === 'font' ? 'font-source' : 'asset'); } while (reserved.has(id));
    }
    reserved.add(id); mappedResources.add(id);
    (entry.kind === 'image' ? imageIds : fontSourceIds)[entry.id] = id;
    if (!reusable) bytes[id] = Uint8Array.from(data);
    if (entry.kind === 'image') target.assets[id] = clonePoster(entry.metadata);
    else target.fontSources[id] = clonePoster(entry.metadata);
    known.set(id, { ...entry, id });
  }
  const reservedFonts = new Set([...Object.keys(target.fonts), ...Object.keys(source.fonts)]);
  for (const [original, value] of Object.entries(source.fonts).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const font = value.kind === 'user' ? { ...value, sourceId: fontSourceIds[value.sourceId] } : clonePoster(value);
    let id = original;
    // SDK CBOR and native/clipboard JSON may enumerate identical font fields differently.
    const equal = (a: typeof font, b: typeof font) => a.kind === 'user' && b.kind === 'user'
      ? a.sourceId === b.sourceId && a.family === b.family && a.postscriptName === b.postscriptName && a.weight === b.weight && a.style === b.style
      : a.kind === 'builtin' && b.kind === 'builtin' && a.family === b.family && a.weight === b.weight && a.style === b.style
        && a.builtinVersion === b.builtinVersion && a.digest === b.digest;
    if (target.fonts[id] && !equal(target.fonts[id], font)) {
      if (font.kind === 'builtin') throw new Error('内置字体标识不能重新绑定。');
      do { id = makeId('font'); } while (reservedFonts.has(id));
    }
    reservedFonts.add(id); fontIds[original] = id; target.fonts[id] = font;
  }
  const total = Object.values({ ...targetBytes, ...bytes }).reduce((sum, data) => sum + data.byteLength, 0);
  if (total > posterLimitsForVersion(4).totalResourceBytes) throw new RangeError('素材与保留历史超过本地草稿容量。');
  return { source: remapResourceReferences(source, { imageIds, fontSourceIds, fontIds }), bytes };
}

export function applyPageTemplate(scene: PosterDraftScene, pageId: string, template: PosterDraftScene): PosterDraftScene {
  if (collectResourceEntries(template).length) throw new Error('含图片或字体源的模板需要同时应用素材字节');
  return copyTemplatePages(scene, pageId, template, {}, {}, { mode: 'replace-page' }, true, undefined, createTemplateIdFactory('template')).scene;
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
export function applyLibraryTemplatePages(scene: PosterDraftScene, pageId: string, template: PosterDraftScene, templateBytes: LocalAssetBytes = {}, targetBytes: LocalAssetBytes = {}, application: TemplateApplication = { mode: 'replace-page' }, targetResources?: TargetResourceIndex, idPrefix = 'template'): AppliedLibraryTemplate {
  const result = copyTemplatePages(scene, pageId, template, templateBytes, targetBytes, application, false, targetResources, createTemplateIdFactory(idPrefix));
  validateAssetBytes(result.scene, { ...targetBytes, ...result.bytes });
  return result;
}

function copyTemplatePages(scene: PosterDraftScene, pageId: string, template: PosterDraftScene, templateBytes: LocalAssetBytes, targetBytes: LocalAssetBytes, application: TemplateApplication, preserveIds: boolean, targetResources: TargetResourceIndex | undefined, makeId: (prefix?: string) => string): AppliedLibraryTemplate {
  assertPosterScene(scene); assertPosterScene(template);
  const sourceScene = clonePoster(template), needsTextLayoutReview = sourceScene.schemaVersion < 4 && scene.schemaVersion === 4;
  template = templateForTargetVersion(template, scene);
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
    const imported = importV4Resources(next, template, templateBytes, targetBytes, targetResources, makeId);
    template = imported.source; Object.assign(transferred, imported.bytes);
  } else Object.assign(next.fonts, clonePoster(template.fonts));
  const reserved = new Set([...Object.keys(scene.elements), ...Object.keys(next.pages)]);
  const targetPageIds = sourcePageIds.map((sourcePageId, index) => {
    let copiedId = next.schemaVersion >= 3 && application.mode === 'replace-page' ? pageId
      : blank && index === 0 ? sourcePageId : application.mode === 'replace-page' ? pageId : makeId('page');
    if (application.mode !== 'replace-page' || blank) {
      while (reserved.has(copiedId)) copiedId = makeId('page');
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
    const reusable = [original, ...Object.keys(targetBytes).sort(), ...Object.keys(bytes).sort()].find(id => {
      const existing = bytes[id] ?? targetBytes[id], metadata = next.assets[id] ?? scene.assets[id];
      return (!metadata || sameAssetMetadata(metadata, asset)) && existing instanceof Uint8Array
        && existing.byteLength === data.byteLength && existing.every((value, index) => value === data[index]);
    });
    let assetId = reusable ?? original;
    if (!reusable) {
      while (Object.hasOwn(next.assets, assetId) || Object.hasOwn(targetBytes, assetId) || Object.hasOwn(bytes, assetId)) assetId = makeId('asset');
      bytes[assetId] = Uint8Array.from(data);
    }
    assets.set(original, assetId); next.assets[assetId] = clonePoster(asset); return assetId;
  }
  function copy(id: string): string {
    let copiedId = preserveIds && !reserved.has(id) ? id : makeId();
    while (reserved.has(copiedId)) copiedId = makeId();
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
