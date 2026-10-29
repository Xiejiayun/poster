import { assertPosterPageSize, builtinFontsForVersion, centerCrop, clonePoster, createPosterPage, effectivePageSize, elementBaseV4 as elementBase, fullCrop, identityTransform, multiplyTransform, posterOperationLimitForVersion, sameAssetMetadata, type Crop, type DraftAsset, type ImageAdjustments, type ImageMask, type PosterPageSize, type Transform, type TextOutline, type TextBackground } from './model.js';
import { POSTER_LIMITS_V4, type PosterDraftSceneV4 as PosterDraftScene, type PosterElementV4 as PosterElement, type ShapeStyleV4, type PathElementV4, type InlineStyle, type InlineStylePatch, type TextParagraph, type TextFlow, type PathGeometry, type Paint } from './model-v4.js';
import { assertPosterSceneV4 as assertPosterScene, validateV4Element, validateV4Font } from './validation-v4.js';
import { assertPosterSnapshotFitsHost } from './snapshot-budget.js';
import { applyRichTextStyle, diffTextReplacement, replaceRichText, setRichTextDefaultStyle, setRichTextWholeStyle } from './rich-text.js';

export type ElementStylePatchV4 = Partial<ShapeStyleV4 & Pick<PathElementV4, 'fillRule' | 'lineCap' | 'lineJoin' | 'miterLimit'> & Pick<PosterElement, 'name' | 'width' | 'height' | 'opacity' | 'hidden' | 'shadow' | 'blendMode'> & { adjustments: ImageAdjustments; mask: ImageMask; outline: TextOutline | null; background: TextBackground | null }>;
export type PosterOperationV4 =
  | { type: 'addPage'; pageId: string; name?: string; background?: Paint; afterPageId?: string; size?: PosterPageSize }
  | { type: 'deletePage'; pageId: string }
  | { type: 'duplicatePage'; pageId: string; newPageId: string; elementIdMap: Record<string, string>; name?: string }
  | { type: 'reorderPages'; pageIds: string[] }
  | { type: 'renamePage'; pageId: string; name: string }
  | { type: 'addElement'; pageId: string; parentId?: string; elementId: string; element: PosterElement }
  | { type: 'updateText'; elementId: string; text: string }
  | { type: 'replaceTextRange'; elementId: string; start: number; end: number; text: string; insertStyle?: InlineStyle }
  | { type: 'setTextRangeStyle'; elementId: string; start: number; end: number; patch: InlineStylePatch }
  | { type: 'setTextDefaultStyle'; elementId: string; patch: InlineStylePatch }
  | { type: 'setTextStyle'; elementId: string; patch: InlineStylePatch }
  | { type: 'setTextParagraph'; elementId: string; patch: Partial<TextParagraph> }
  | { type: 'setTextFlow'; elementId: string; flow: TextFlow }
  | { type: 'setPathGeometry'; elementId: string; geometry: PathGeometry }
  | { type: 'updateStyle'; elementId: string; patch: ElementStylePatchV4 }
  | { type: 'setTransform'; elementId: string; transform: Transform }
  | { type: 'setLocked'; elementId: string; locked: boolean }
  | { type: 'replaceImage'; elementId: string; assetId: string; asset: DraftAsset; fit?: 'cover' | 'contain' }
  | { type: 'setCrop'; elementId: string; crop: Crop; fit?: 'cover' | 'contain' }
  | { type: 'reorderElements'; parentId: string; childIds: string[] }
  | { type: 'groupElements'; elementIds: string[]; groupId: string; name?: string }
  | { type: 'ungroupElements'; elementId: string }
  | { type: 'deleteElements'; elementIds: string[] }
  | { type: 'setPageSize'; width: number; height: number; scaleContent?: boolean }
  | { type: 'setDefaultPageSize'; width: number; height: number }
  | { type: 'resizePages'; pageIds: string[]; width: number; height: number; fit: 'none' | 'contain' }
  | { type: 'setBackground'; pageId: string; background: Paint };
const operationFields: Record<PosterOperationV4['type'], readonly string[]> = {
  addPage: ['pageId', 'name', 'background', 'afterPageId', 'size'], deletePage: ['pageId'], duplicatePage: ['pageId', 'newPageId', 'elementIdMap', 'name'],
  reorderPages: ['pageIds'], renamePage: ['pageId', 'name'],
  addElement: ['pageId', 'parentId', 'elementId', 'element'], updateText: ['elementId', 'text'], updateStyle: ['elementId', 'patch'],
  replaceTextRange: ['elementId', 'start', 'end', 'text', 'insertStyle'], setTextRangeStyle: ['elementId', 'start', 'end', 'patch'],
  setTextDefaultStyle: ['elementId', 'patch'], setTextStyle: ['elementId', 'patch'], setTextParagraph: ['elementId', 'patch'], setTextFlow: ['elementId', 'flow'], setPathGeometry: ['elementId', 'geometry'],
  setTransform: ['elementId', 'transform'], setLocked: ['elementId', 'locked'], replaceImage: ['elementId', 'assetId', 'asset', 'fit'],
  setCrop: ['elementId', 'crop', 'fit'], reorderElements: ['parentId', 'childIds'], groupElements: ['elementIds', 'groupId', 'name'],
  ungroupElements: ['elementId'], deleteElements: ['elementIds'], setPageSize: ['width', 'height', 'scaleContent'], setBackground: ['pageId', 'background'],
  setDefaultPageSize: ['width', 'height'], resizePages: ['pageIds', 'width', 'height', 'fit'],
};
const commonStyleFields = ['name', 'width', 'height', 'opacity', 'hidden', 'shadow', 'blendMode'];
const styleFields: Record<PosterElement['type'], readonly string[]> = {
  text: [...commonStyleFields, 'outline', 'background'],
  shape: [...commonStyleFields, 'kind', 'fill', 'stroke', 'strokeWidth', 'cornerRadius'],
  image: [...commonStyleFields, 'adjustments', 'mask'], path: [...commonStyleFields, 'stroke', 'strokeWidth', 'fill', 'fillRule', 'lineCap', 'lineJoin', 'miterLimit'], group: commonStyleFields,
};
type ParentIndex = ReadonlyMap<string, string>;
type OperationImpact = { kind: 'element'; elementId: string; addedFontIds?: string[] } | { kind: 'full'; topology: boolean };
const fullSceneImpact: OperationImpact = { kind: 'full', topology: false };
const topologyImpact: OperationImpact = { kind: 'full', topology: true };
/** Only build from the private copy after its complete ownership tree has passed validation. */
function parentIndex(scene: PosterDraftScene): ParentIndex {
  const parents = new Map<string, string>();
  for (const [id, page] of Object.entries(scene.pages)) for (const child of page.childIds) parents.set(child, id);
  for (const [id, e] of Object.entries(scene.elements)) if (e.type === 'group') for (const child of e.childIds) parents.set(child, id);
  return parents;
}
function parentOf(scene: PosterDraftScene, elementId: string, parents?: ParentIndex): string | null {
  return parents ? parents.get(elementId) ?? null : parentIdOf(scene, elementId);
}
export function parentIdOf(scene: PosterDraftScene, elementId: string): string | null {
  for (const [id, p] of Object.entries(scene.pages)) if (p.childIds.includes(elementId)) return id;
  for (const [id, e] of Object.entries(scene.elements)) if (e.type === 'group' && e.childIds.includes(elementId)) return id;
  return null;
}
export function pageIdOf(scene: PosterDraftScene, elementId: string): string | null {
  return pageOf(scene, elementId);
}
function pageOf(scene: PosterDraftScene, elementId: string, parents?: ParentIndex): string | null {
  let parent = parentOf(scene, elementId, parents);
  while (parent && !Object.hasOwn(scene.pages, parent)) parent = parentOf(scene, parent, parents);
  return parent;
}
/** Returns this page's complete element tree in stacking order, including groups. */
export function pageElementIds(scene: PosterDraftScene, pageId: string): string[] {
  if (!Object.hasOwn(scene.pages, pageId)) throw new Error('页面不存在');
  const result: string[] = [];
  function visit(id: string): void { result.push(id); const e = scene.elements[id]!; if (e.type === 'group') e.childIds.forEach(visit); }
  scene.pages[pageId]!.childIds.forEach(visit); return result;
}
function childrenOf(scene: PosterDraftScene, parentId: string): string[] {
  const p = scene.pages[parentId] ?? scene.elements[parentId];
  if (!p || !('childIds' in p)) throw new Error('父级不存在或不是组合'); return p.childIds;
}
function element(scene: PosterDraftScene, id: string): PosterElement { if (!Object.hasOwn(scene.elements, id)) throw new Error(`元素不存在：${id}`); return scene.elements[id]!; }
function mutable(scene: PosterDraftScene, id: string, parents?: ParentIndex, allowSelfLocked = false): PosterElement {
  const e = element(scene, id); if (e.locked && !allowSelfLocked) throw new Error(`元素已锁定：${e.name}`);
  let parent = parentOf(scene, id, parents);
  while (parent && scene.elements[parent]) { const ancestor = scene.elements[parent]!; if (ancestor.locked) throw new Error(`父组合已锁定：${ancestor.name}`); parent = parentOf(scene, parent, parents); }
  return e;
}
function subtreeMutable(scene: PosterDraftScene, id: string, parents?: ParentIndex): void { const e = mutable(scene, id, parents); if (e.type === 'group') e.childIds.forEach(child => subtreeMutable(scene, child, parents)); }
function ensureFont(scene: PosterDraftScene, e: PosterElement): string[] {
  const added: string[] = [], fonts = builtinFontsForVersion(4);
  if (e.type === 'text') for (const fontId of new Set([e.defaultStyle.fontId, ...e.runs.map(run => run.style.fontId)])) {
    if (!Object.hasOwn(scene.fonts, fontId) && Object.hasOwn(fonts, fontId)) { scene.fonts[fontId] = { ...fonts[fontId]! }; added.push(fontId); }
  }
  return added;
}
function pruneAssets(scene: PosterDraftScene): void {
  const used = new Set(Object.values(scene.elements).filter(e => e.type === 'image').map(e => e.assetId));
  for (const id of Object.keys(scene.assets)) if (!used.has(id)) delete scene.assets[id];
}
function safeId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id)) throw new Error('ID 无效');
}
function uniqueNonempty(ids: string[]): void { if (!Array.isArray(ids) || !ids.length || ids.length !== new Set(ids).size) throw new Error('元素列表为空或重复'); ids.forEach(safeId); }
function applyOne(scene: PosterDraftScene, op: PosterOperationV4, parents?: ParentIndex): OperationImpact {
  if (!op || typeof op !== 'object') throw new TypeError('操作无效');
  if (!Object.hasOwn(operationFields, op.type) || Object.keys(op).some(key => key !== 'type' && !operationFields[op.type].includes(key))) throw new TypeError('未知操作类型或字段');
  if ('elementId' in op) safeId(op.elementId);
  if ('pageId' in op) safeId(op.pageId);
  if ('parentId' in op && op.parentId !== undefined) safeId(op.parentId);
  if ('afterPageId' in op && op.afterPageId !== undefined) safeId(op.afterPageId);
  if ('scaleContent' in op && typeof op.scaleContent !== 'boolean') throw new TypeError('scaleContent 必须是布尔值');
  switch (op.type) {
    case 'addPage': {
      if (Object.hasOwn(scene.pages, op.pageId) || Object.hasOwn(scene.elements, op.pageId)) throw new Error('页面 ID 已存在');
      if (op.afterPageId !== undefined && !Object.hasOwn(scene.pages, op.afterPageId)) throw new Error('参考页面不存在');
      scene.pages[op.pageId] = createPosterPage(scene.schemaVersion, { name: op.name ?? `页面 ${scene.pageOrder.length + 1}`, background: op.background ?? '#ffffff', size: op.size === undefined ? scene.pageSize : clonePoster(op.size) });
      const index = op.afterPageId === undefined ? scene.pageOrder.length : scene.pageOrder.indexOf(op.afterPageId) + 1;
      scene.pageOrder.splice(index, 0, op.pageId); return topologyImpact;
    }
    case 'deletePage': {
      const ids = pageElementIds(scene, op.pageId);
      if (scene.pageOrder.length === 1) throw new Error('不能删除最后一页');
      ids.forEach(id => mutable(scene, id, parents));
      for (const id of ids) delete scene.elements[id];
      delete scene.pages[op.pageId]; scene.pageOrder.splice(scene.pageOrder.indexOf(op.pageId), 1); pruneAssets(scene); return topologyImpact;
    }
    case 'duplicatePage': {
      const sourceIds = pageElementIds(scene, op.pageId); safeId(op.newPageId);
      if (Object.hasOwn(scene.pages, op.newPageId) || Object.hasOwn(scene.elements, op.newPageId)) throw new Error('页面 ID 已存在');
      if (!op.elementIdMap || typeof op.elementIdMap !== 'object' || Array.isArray(op.elementIdMap) || ![Object.prototype, null].includes(Object.getPrototypeOf(op.elementIdMap) as object | null)) throw new Error('元素 ID 映射无效');
      if (Object.keys(op.elementIdMap).length !== sourceIds.length || sourceIds.some(id => !Object.hasOwn(op.elementIdMap, id))) throw new Error('元素 ID 映射必须完整覆盖来源页面');
      const newIds = Object.values(op.elementIdMap); newIds.forEach(safeId);
      if (new Set(newIds).size !== newIds.length || newIds.some(id => id === op.newPageId || Object.hasOwn(scene.elements, id) || Object.hasOwn(scene.pages, id))) throw new Error('复制必须使用全新且不重复的元素 ID');
      // Explicit IDs keep the operation deterministic across Host retries. Assets remain shared.
      for (const id of sourceIds) { const copied = clonePoster(scene.elements[id]!); if (copied.type === 'group') copied.childIds = copied.childIds.map(child => op.elementIdMap[child]!); scene.elements[op.elementIdMap[id]!] = copied; }
      const source = scene.pages[op.pageId]!;
      scene.pages[op.newPageId] = createPosterPage(scene.schemaVersion, { name: op.name ?? `${source.name.slice(0, 125)} 副本`, background: source.background, childIds: source.childIds.map(id => op.elementIdMap[id]!), size: effectivePageSize(scene, op.pageId) });
      scene.pageOrder.splice(scene.pageOrder.indexOf(op.pageId) + 1, 0, op.newPageId); return topologyImpact;
    }
    case 'reorderPages': {
      uniqueNonempty(op.pageIds);
      if (op.pageIds.length !== scene.pageOrder.length || op.pageIds.some(id => !Object.hasOwn(scene.pages, id))) throw new Error('页序必须包含原有全部页面');
      scene.pageOrder = [...op.pageIds]; break;
    }
    case 'renamePage': { if (!Object.hasOwn(scene.pages, op.pageId)) throw new Error('页面不存在'); scene.pages[op.pageId]!.name = op.name; break; }
    case 'addElement': {
      safeId(op.elementId); if (Object.hasOwn(scene.elements, op.elementId) || Object.hasOwn(scene.pages, op.elementId)) throw new Error('元素 ID 已存在');
      if (!scene.pages[op.pageId]) throw new Error('页面不存在'); const parentId = op.parentId ?? op.pageId;
      if (parentId !== op.pageId && pageOf(scene, parentId, parents) !== op.pageId) throw new Error('父级不属于指定页面');
      if (scene.elements[parentId]) mutable(scene, parentId, parents);
      const children = childrenOf(scene, parentId); const added = clonePoster(op.element); scene.elements[op.elementId] = added; children.push(op.elementId); ensureFont(scene, added); return topologyImpact;
    }
    case 'updateText': {
      const elementId = op.elementId, e = mutable(scene, elementId, parents); if (e.type !== 'text') throw new Error('目标不是文本');
      if (e.text !== op.text) { const replacement = diffTextReplacement(e.text, op.text); scene.elements[elementId] = replaceRichText(e, replacement, replacement.text).element; }
      const updated = scene.elements[elementId]!; if (updated.slot) updated.slot.state = 'filled'; return { kind: 'element', elementId };
    }
    case 'replaceTextRange': {
      const elementId = op.elementId, e = mutable(scene, elementId, parents); if (e.type !== 'text') throw new Error('目标不是文本');
      const updated = replaceRichText(e, { start: op.start, end: op.end }, op.text, op.insertStyle).element;
      if (updated.slot) updated.slot.state = 'filled'; scene.elements[elementId] = updated;
      return { kind: 'element', elementId, addedFontIds: ensureFont(scene, updated) };
    }
    case 'setTextRangeStyle': case 'setTextDefaultStyle': case 'setTextStyle': {
      const elementId = op.elementId, e = mutable(scene, elementId, parents); if (e.type !== 'text') throw new Error('目标不是文本');
      const updated = op.type === 'setTextRangeStyle' ? applyRichTextStyle(e, { start: op.start, end: op.end }, op.patch).element
        : op.type === 'setTextDefaultStyle' ? setRichTextDefaultStyle(e, op.patch) : setRichTextWholeStyle(e, op.patch);
      scene.elements[elementId] = updated; return { kind: 'element', elementId, addedFontIds: ensureFont(scene, updated) };
    }
    case 'setTextParagraph': {
      const elementId = op.elementId, e = mutable(scene, elementId, parents); if (e.type !== 'text') throw new Error('目标不是文本');
      const patch = op.patch; if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).some(key => !['align', 'verticalAlign', 'lineHeight'].includes(key))) throw new Error('段落样式字段无效');
      e.paragraph = { ...e.paragraph, ...patch }; return { kind: 'element', elementId };
    }
    case 'setTextFlow': {
      const elementId = op.elementId, e = mutable(scene, elementId, parents); if (e.type !== 'text') throw new Error('目标不是文本');
      e.flow = op.flow; return { kind: 'element', elementId };
    }
    case 'setPathGeometry': {
      const elementId = op.elementId, e = mutable(scene, elementId, parents); if (e.type !== 'path') throw new Error('目标不是路径');
      e.geometry = op.geometry; return { kind: 'element', elementId };
    }
    case 'updateStyle': {
      const elementId = op.elementId, e = mutable(scene, elementId, parents);
      // Check and apply the same owned patch. Accessors on a caller's patch must
      // not introduce topology fields after the style-field allowlist check.
      const patch = clonePoster(op.patch); if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('样式无效');
      if (e.type === 'group') subtreeMutable(scene, elementId, parents);
      const allowed = styleFields[e.type];
      for (const key of Object.keys(patch)) if (!allowed.includes(key)) throw new Error(`不能修改样式字段 ${key}`);
      // V4 keeps path geometry explicit; frame resizing is not a hidden geometry edit.
      Object.assign(e, patch);
      if (e.type === 'image' && e.assetId && ('width' in patch || 'height' in patch)) { const a = scene.assets[e.assetId]!; e.crop = e.fit === 'cover' ? centerCrop(a.width, a.height, e.width, e.height) : fullCrop(); }
      return { kind: 'element', elementId };
    }
    case 'setTransform': { const elementId = op.elementId, e = mutable(scene, elementId, parents); if (e.type === 'group') subtreeMutable(scene, elementId, parents); e.transform = clonePoster(op.transform); return { kind: 'element', elementId }; }
    case 'setLocked': { const elementId = op.elementId, e = mutable(scene, elementId, parents, true); e.locked = op.locked; return { kind: 'element', elementId }; }
    case 'replaceImage': {
      const e = mutable(scene, op.elementId, parents); if (e.type !== 'image') throw new Error('目标不是图片'); safeId(op.assetId);
      if (scene.assets[op.assetId] && !sameAssetMetadata(scene.assets[op.assetId], op.asset)) throw new Error('既有素材 ID 不能绑定不同元数据');
      scene.assets[op.assetId] = clonePoster(op.asset); e.assetId = op.assetId; e.fit = op.fit ?? 'cover';
      e.crop = e.fit === 'contain' ? fullCrop() : centerCrop(op.asset.width, op.asset.height, e.width, e.height); if (e.slot) e.slot.state = 'filled'; pruneAssets(scene); break;
    }
    case 'setCrop': { const elementId = op.elementId, e = mutable(scene, elementId, parents); if (e.type !== 'image') throw new Error('目标不是图片'); e.fit = op.fit ?? e.fit; e.crop = clonePoster(op.crop); return { kind: 'element', elementId }; }
    case 'reorderElements': {
      if (scene.elements[op.parentId]) mutable(scene, op.parentId, parents); const children = childrenOf(scene, op.parentId);
      if (!Array.isArray(op.childIds) || op.childIds.length !== children.length || new Set(op.childIds).size !== children.length || children.some(id => !op.childIds.includes(id))) throw new Error('层序必须包含原有全部元素');
      children.forEach(id => mutable(scene, id, parents)); children.splice(0, children.length, ...op.childIds); break;
    }
    case 'groupElements': {
      uniqueNonempty(op.elementIds); safeId(op.groupId); if (scene.elements[op.groupId] || scene.pages[op.groupId]) throw new Error('组合 ID 已存在');
      op.elementIds.forEach(id => subtreeMutable(scene, id, parents)); const parentId = parentOf(scene, op.elementIds[0]!, parents)!;
      if (op.elementIds.some(id => parentOf(scene, id, parents) !== parentId)) throw new Error('只能组合相同父级的元素');
      const children = childrenOf(scene, parentId), selected = new Set(op.elementIds), ordered = children.filter(id => selected.has(id));
      // Non-contiguous layers cannot be grouped without changing their relative visual stacking.
      const indexes = ordered.map(id => children.indexOf(id)); if (Math.max(...indexes) - Math.min(...indexes) + 1 !== indexes.length) throw new Error('请先将所选图层排在相邻位置再组合');
      const corners = ordered.flatMap(id => { const e = scene.elements[id]!, t = e.transform; return [[0, 0], [e.width, 0], [0, e.height], [e.width, e.height]].map(([x, y]) => ({ x: t[0] * x! + t[2] * y! + t[4], y: t[1] * x! + t[3] * y! + t[5] })); });
      const x = Math.min(...corners.map(p => p.x)), y = Math.min(...corners.map(p => p.y));
      const width = Math.max(0.1, Math.max(...corners.map(p => p.x)) - x), height = Math.max(0.1, Math.max(...corners.map(p => p.y)) - y);
      for (const id of ordered) scene.elements[id]!.transform = multiplyTransform(identityTransform(-x, -y), scene.elements[id]!.transform);
      scene.elements[op.groupId] = { ...elementBase(op.name ?? '组合', width, height, x, y), type: 'group', childIds: ordered, blendMode: 'normal', shadow: null };
      children.splice(Math.min(...indexes), ordered.length, op.groupId); return topologyImpact;
    }
    case 'ungroupElements': {
      const e = mutable(scene, op.elementId, parents); if (e.type !== 'group') throw new Error('目标不是组合'); subtreeMutable(scene, op.elementId, parents);
      if (e.opacity !== 1 || e.hidden) throw new Error('请先恢复组合的不透明度和可见性再解组');
      const siblings = childrenOf(scene, parentOf(scene, op.elementId, parents)!);
      for (const id of e.childIds) scene.elements[id]!.transform = multiplyTransform(e.transform, scene.elements[id]!.transform);
      siblings.splice(siblings.indexOf(op.elementId), 1, ...e.childIds); delete scene.elements[op.elementId]; return topologyImpact;
    }
    case 'deleteElements': {
      uniqueNonempty(op.elementIds); op.elementIds.forEach(id => subtreeMutable(scene, id, parents));
      function remove(id: string): void { const e = scene.elements[id]; if (!e) return; if (e.type === 'group') [...e.childIds].forEach(remove); const parentId = parentOf(scene, id, parents); if (parentId) { const siblings = childrenOf(scene, parentId); siblings.splice(siblings.indexOf(id), 1); } delete scene.elements[id]; }
      op.elementIds.forEach(remove); pruneAssets(scene); return topologyImpact;
    }
    case 'setPageSize': {
      const size = { width: op.width, height: op.height }; assertPosterPageSize(size);
      if (op.scaleContent) {
        Object.keys(scene.elements).forEach(id => mutable(scene, id, parents));
        for (const pageId of scene.pageOrder) {
          const previous = effectivePageSize(scene, pageId), sx = size.width / previous.width, sy = size.height / previous.height;
          for (const id of scene.pages[pageId].childIds) scene.elements[id].transform = multiplyTransform([sx, 0, 0, sy, 0, 0], scene.elements[id].transform);
        }
      }
      for (const pageId of scene.pageOrder) scene.pages[pageId].size = { ...size };
      scene.pageSize = size; break;
    }
    case 'setDefaultPageSize': {
      const size = { width: op.width, height: op.height }; assertPosterPageSize(size); scene.pageSize = size; break;
    }
    case 'resizePages': {
      const pageIds = clonePoster(op.pageIds), size = { width: op.width, height: op.height }, fit = op.fit;
      uniqueNonempty(pageIds); assertPosterPageSize(size);
      if (fit !== 'none' && fit !== 'contain') throw new Error('页面适配模式无效');
      for (const pageId of pageIds) {
        const previous = effectivePageSize(scene, pageId), scale = Math.min(size.width / previous.width, size.height / previous.height);
        const transform: Transform = [scale, 0, 0, scale, (size.width - previous.width * scale) / 2, (size.height - previous.height * scale) / 2];
        if (fit === 'contain' && (scale !== 1 || transform[4] !== 0 || transform[5] !== 0)) {
          // A locked descendant protects its whole root tree from indirect movement.
          for (const id of scene.pages[pageId].childIds) subtreeMutable(scene, id, parents);
          for (const id of scene.pages[pageId].childIds) scene.elements[id].transform = multiplyTransform(transform, scene.elements[id].transform);
        }
        scene.pages[pageId].size = { ...size };
      }
      break;
    }
    case 'setBackground': { const page = scene.pages[op.pageId]; if (!page) throw new Error('页面不存在'); page.background = op.background; break; }
    default: throw new TypeError('未知操作类型');
  }
  return fullSceneImpact;
}
/** Own and validate inputs once, then validate each changed leaf or topology atomically. */
export function applyOperations(scene: PosterDraftScene, operations: readonly PosterOperationV4[]): PosterDraftScene {
  assertPosterScene(scene); if (!Array.isArray(operations) || operations.length > posterOperationLimitForVersion(4)) throw new Error('操作数量超限');
  const next = clonePoster(scene); assertPosterScene(next);
  let parents: ParentIndex | undefined, totalRuns = Object.values(next.elements).reduce((sum, e) => sum + (e.type === 'text' ? e.runs.length : 0), 0);
  for (const callerOperation of operations) {
    // Accessors on caller-owned values cannot alter data after the closed-field checks.
    const op = clonePoster(callerOperation); if (!parents) parents = parentIndex(next);
    const old = op && 'elementId' in op ? next.elements[op.elementId] : undefined, oldRuns = old?.type === 'text' ? old.runs.length : 0;
    const impact = applyOne(next, op, parents);
    if (impact.kind === 'element') {
      if (Object.keys(next.fonts).length > POSTER_LIMITS_V4.fonts) throw new RangeError('字体实例数量超限');
      for (const fontId of impact.addedFontIds ?? []) validateV4Font(fontId, next.fonts[fontId], next.fontSources);
      const changed = next.elements[impact.elementId]!; validateV4Element(impact.elementId, changed, next);
      totalRuns += (changed.type === 'text' ? changed.runs.length : 0) - oldRuns;
      if (totalRuns > POSTER_LIMITS_V4.totalTextRuns) throw new RangeError('文档文字分段总预算超限');
    } else {
      assertPosterScene(next); totalRuns = Object.values(next.elements).reduce((sum, e) => sum + (e.type === 'text' ? e.runs.length : 0), 0);
      if (impact.topology) parents = undefined;
    }
  }
  assertPosterSnapshotFitsHost(next); return next;
}
export function worldTransform(scene: PosterDraftScene, elementId: string): Transform {
  const e = element(scene, elementId), parentId = parentIdOf(scene, elementId); return parentId && scene.elements[parentId] ? multiplyTransform(worldTransform(scene, parentId), e.transform) : [...e.transform];
}
export function translation(x: number, y: number): Transform { return identityTransform(x, y); }
