import {
  applyOperations, assertPosterPageSize, assertPosterScene, centerCrop, effectivePageSize,
  minimumTextFontSize, multiplyTransform, pageElementIds, parentIdOf, pathBounds, worldTransform,
  type Crop, type ImageElement, type PosterDraftScene, type PosterElement, type Transform,
} from '@unidocs/doctype-poster';

export type ResizeMode = 'none' | 'contain' | 'adaptive';
export type ResizeAnchor = 'start' | 'center' | 'end' | 'stretch';
export type ResizeRole = 'title' | 'body' | 'image' | 'background';
/** Explicit margins are fixed page-space pixels; omitted stretch margins retain their page ratio. */
export interface ResizeAxis { anchor: ResizeAnchor; start?: number; end?: number; offset?: number }
export interface ResizeElementSettings { role?: ResizeRole; x?: ResizeAxis; y?: ResizeAxis }
export interface ResizeRequest {
  pageIds: readonly string[]; width: number; height: number; mode: ResizeMode;
  minimumWorldFontSize?: { title: number; body: number };
  elements?: Readonly<Record<string, ResizeElementSettings>>;
}
export interface NormalizedResizeRequest extends ResizeRequest {
  minimumWorldFontSize: { title: number; body: number };
  elements: Readonly<Record<string, ResizeElementSettings>>;
}
export interface ResizeFinding {
  pageId: string; elementId?: string; relatedElementId?: string; code: string; message: string; severity: 'warning' | 'error';
  /** Collision degree is exact; only a bounded sample of partners is retained for direct navigation. */
  collisionCount?: number; relatedElementIds?: readonly string[];
}
export const RESIZE_COLLISION_PARTNERS = 5;
export interface ResizePlan { scene: PosterDraftScene; pageIds: readonly string[]; findings: ResizeFinding[]; requestKey: string; request: NormalizedResizeRequest }
export interface ResizeBounds { x: number; y: number; width: number; height: number }

export function normalizeResizeRequest(scene: PosterDraftScene, request: ResizeRequest): NormalizedResizeRequest {
  if (scene.schemaVersion !== 3 && scene.schemaVersion !== 4) throw new Error('多尺寸调整需要显式迁入 v3 或 v4 文档');
  assertPosterPageSize({ width: request.width, height: request.height });
  if (!['none', 'contain', 'adaptive'].includes(request.mode)) throw new Error('尺寸调整模式无效');
  if (!Array.isArray(request.pageIds) || !request.pageIds.length || new Set(request.pageIds).size !== request.pageIds.length) throw new Error('请选择不重复的页面');
  for (const id of request.pageIds) effectivePageSize(scene, id);
  const pageIds = scene.pageOrder.filter(id => request.pageIds.includes(id));
  const minimumWorldFontSize = { ...(request.minimumWorldFontSize ?? { title: 48, body: 16 }) };
  if (![minimumWorldFontSize.title, minimumWorldFontSize.body].every(value => Number.isFinite(value) && value >= 1 && value <= 512)) throw new Error('最小字号需要介于 1 和 512');
  const targets = new Set(pageIds.flatMap(id => pageElementIds(scene, id))), elements: Record<string, ResizeElementSettings> = {};
  for (const id of Object.keys(request.elements ?? {}).sort()) {
    if (!targets.has(id)) throw new Error('布局设置中的元素不属于所选页面：' + id);
    const source = request.elements![id], setting: ResizeElementSettings = {};
    if (source.role !== undefined) {
      if (!['title', 'body', 'image', 'background'].includes(source.role)) throw new Error('元素布局角色无效');
      setting.role = source.role;
    }
    for (const axis of ['x', 'y'] as const) if (source[axis]) {
      const input = source[axis];
      if (!['start', 'center', 'end', 'stretch'].includes(input.anchor)) throw new Error('布局锚点无效');
      const value: ResizeAxis = { anchor: input.anchor };
      for (const key of ['start', 'end', 'offset'] as const) if (input[key] !== undefined) {
        if (!Number.isFinite(input[key]) || Math.abs(input[key]!) > 65536) throw new Error('布局边距必须是有限的页面坐标');
        value[key] = input[key];
      }
      setting[axis] = value;
    }
    elements[id] = setting;
  }
  return { pageIds, width: request.width, height: request.height, mode: request.mode, minimumWorldFontSize, elements };
}
export function resizeRequestKey(scene: PosterDraftScene, request: ResizeRequest): string { return JSON.stringify(normalizeResizeRequest(scene, request)); }
export function resizeRole(element: PosterElement, settings?: ResizeElementSettings): ResizeRole {
  if (settings?.role) return settings.role;
  if (element.type === 'image') return 'image';
  return element.type === 'text' && /^title(?:$|[-_])/u.test(element.slot?.key ?? '') ? 'title' : 'body';
}
/** Stable minimum singular value, including reflection and existing nonuniform/skew matrices. */
export function minimumLinearScale(t: Transform): number {
  const maximum = Math.max(Math.abs(t[0]), Math.abs(t[1]), Math.abs(t[2]), Math.abs(t[3]));
  if (!maximum) return 0;
  const [a, b, c, d] = [t[0] / maximum, t[1] / maximum, t[2] / maximum, t[3] / maximum];
  const sum = a * a + b * b + c * c + d * d, determinant = a * d - b * c;
  const large = Math.sqrt((sum + Math.sqrt(Math.max(0, sum * sum - 4 * determinant * determinant))) / 2);
  return large ? maximum * Math.abs(determinant) / large : 0;
}
export function worldFontSize(scene: PosterDraftScene, id: string): number {
  const element = scene.elements[id]; return element.type === 'text' ? minimumLinearScale(worldTransform(scene, id)) * ('defaultStyle' in element ? minimumTextFontSize(element) : element.fontSize) : 0;
}
function treeLocked(scene: PosterDraftScene, id: string): boolean {
  const element = scene.elements[id]; return element.locked || (element.type === 'group' && element.childIds.some(child => treeLocked(scene, child)));
}
function transformedBounds(points: number[], transform: Transform): ResizeBounds {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let i = 0; i < points.length; i += 2) {
    const x = transform[0] * points[i] + transform[2] * points[i + 1] + transform[4], y = transform[1] * points[i] + transform[3] * points[i + 1] + transform[5];
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}
/** Leaf content bounds, never the stale selection rectangle of a group. */
export function resizeElementBounds(scene: PosterDraftScene, id: string): ResizeBounds {
  const e = scene.elements[id], t = worldTransform(scene, id);
  if (e.type === 'group') {
    const children = e.childIds.map(child => resizeElementBounds(scene, child));
    if (!children.length) return transformedBounds([0, 0, e.width, e.height], t);
    const x = Math.min(...children.map(box => box.x)), y = Math.min(...children.map(box => box.y));
    return { x, y, width: Math.max(...children.map(box => box.x + box.width)) - x, height: Math.max(...children.map(box => box.y + box.height)) - y };
  }
  if (e.type === 'path' && 'geometry' in e) return pathBounds(e.geometry, t);
  const points = e.type === 'path' ? e.points : [0, 0, e.width, 0, 0, e.height, e.width, e.height];
  return transformedBounds(points, t);
}
function axisLayout(position: number, length: number, previous: number, target: number, axis: ResizeAxis | undefined): { position: number; length: number } {
  const anchor = axis?.anchor ?? 'stretch', right = previous - position - length;
  if (anchor === 'stretch') {
    const start = axis?.start ?? position * target / previous, end = axis?.end ?? right * target / previous;
    return { position: start, length: target - start - end };
  }
  if (anchor === 'start') return { position: axis?.start ?? position, length };
  if (anchor === 'end') return { position: target - (axis?.end ?? right) - length, length };
  return { position: target / 2 + (axis?.offset ?? position + length / 2 - previous / 2) - length / 2, length };
}
/** Keep normalized focal point and zoom relative to the minimum cover crop. */
export function resizeCoverCrop(element: ImageElement, sourceWidth: number, sourceHeight: number, width: number, height: number): Crop {
  if (element.fit === 'contain') return { ...element.crop };
  const oldBase = centerCrop(sourceWidth, sourceHeight, element.width, element.height), nextBase = centerCrop(sourceWidth, sourceHeight, width, height);
  const zoom = oldBase.width / element.crop.width;
  if (!Number.isFinite(zoom) || zoom < 1 - 1e-6) throw new Error('原图片裁剪无法保持相对缩放');
  const cropWidth = nextBase.width / zoom, cropHeight = nextBase.height / zoom;
  const x = Math.max(0, Math.min(1 - cropWidth, element.crop.x + element.crop.width / 2 - cropWidth / 2));
  const y = Math.max(0, Math.min(1 - cropHeight, element.crop.y + element.crop.height / 2 - cropHeight / 2));
  return { x, y, width: cropWidth, height: cropHeight };
}
function visibleLeaves(scene: PosterDraftScene, pageId: string): { id: string; root: string; box: ResizeBounds }[] {
  const result: { id: string; root: string; box: ResizeBounds }[] = [];
  const visit = (id: string, root: string) => {
    const e = scene.elements[id]; if (e.hidden || e.opacity === 0) return;
    if (e.type === 'group') e.childIds.forEach(child => visit(child, root));
    else result.push({ id, root, box: resizeElementBounds(scene, id) });
  };
  scene.pages[pageId].childIds.forEach(id => visit(id, id)); return result;
}
function overlap(a: ResizeBounds, b: ResizeBounds): number {
  const area = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return area / Math.max(1e-8, Math.min(a.width * a.height, b.width * b.height));
}
function contains(a: ResizeBounds, b: ResizeBounds): boolean { return a.x <= b.x + .1 && a.y <= b.y + .1 && a.x + a.width >= b.x + b.width - .1 && a.y + a.height >= b.y + b.height - .1; }
/** Run again after authoritative browser reflow so reports describe the final candidate. */
export function resizeGeometryFindings(before: PosterDraftScene, after: PosterDraftScene, request: NormalizedResizeRequest): ResizeFinding[] {
  const findings: ResizeFinding[] = [];
  for (const pageId of request.pageIds) {
    const size = effectivePageSize(after, pageId), previous = new Map(visibleLeaves(before, pageId).map(item => [item.id, item.box])), leaves = visibleLeaves(after, pageId);
    for (const { id, box } of leaves) {
      const e = after.elements[id];
      if (box.x < -.1 || box.y < -.1 || box.x + box.width > size.width + .1 || box.y + box.height > size.height + .1) findings.push({ pageId, elementId: id, code: 'outside-page', severity: 'warning', message: `${e.name} 的内容框超出目标画板，请确认裁切或调整锚点` });
      if (e.type === 'text') {
        const role = resizeRole(e, request.elements[id]), minimum = role === 'title' ? request.minimumWorldFontSize.title : request.minimumWorldFontSize.body, actual = worldFontSize(after, id);
        if (actual < minimum - 1e-6) findings.push({ pageId, elementId: id, code: 'minimum-font', severity: 'warning', message: `${e.name} 的实际最小字号为 ${actual.toFixed(1)} px，低于${role === 'title' ? '标题' : '正文'}下限 ${minimum} px；分组或锁定约束已保留` });
      }
    }
    const collisions = new Map<string, { count: number; partners: string[] }>();
    const record = (id: string, partner: string) => {
      let entry = collisions.get(id); if (!entry) { entry = { count: 0, partners: [] }; collisions.set(id, entry); }
      entry.count++; if (entry.partners.length < RESIZE_COLLISION_PARTNERS) entry.partners.push(partner);
    };
    for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) {
      const a = leaves[i], b = leaves[j]; if (a.root === b.root) continue;
      if (resizeRole(after.elements[a.id], request.elements[a.id]) === 'background' || resizeRole(after.elements[b.id], request.elements[b.id]) === 'background') continue;
      const oldA = previous.get(a.id)!, oldB = previous.get(b.id)!, oldOverlap = overlap(oldA, oldB), nextOverlap = overlap(a.box, b.box);
      // Existing containment captures intentional text-on-photo/background designs.
      if (contains(oldA, oldB) || contains(oldB, oldA)) continue;
      if (nextOverlap > .02 && nextOverlap > oldOverlap + .08) { record(a.id, b.id); record(b.id, a.id); }
    }
    for (const [id, collision] of collisions) findings.push({ pageId, elementId: id, relatedElementId: collision.partners[0], relatedElementIds: collision.partners,
      collisionCount: collision.count, code: 'collision', severity: 'warning', message: `${after.elements[id].name} 与 ${collision.count} 个对象新增或加重重叠，请调整位置或边距` });
  }
  return findings;
}

/** Pure, owned plan. It never mutates its input, loads fonts/images or publishes a session revision. */
export function planPageResize(scene: PosterDraftScene, input: ResizeRequest): ResizePlan {
  assertPosterScene(scene);
  const request = normalizeResizeRequest(scene, input), requestKey = JSON.stringify(request);
  const next = applyOperations(scene, [{ type: 'resizePages', pageIds: [...request.pageIds], width: request.width, height: request.height, fit: request.mode === 'contain' ? 'contain' : 'none' }]);
  const findings: ResizeFinding[] = [];
  if (request.mode === 'adaptive') for (const pageId of request.pageIds) {
    const old = effectivePageSize(scene, pageId), scale = Math.min(request.width / old.width, request.height / old.height);
    const pageTransform: Transform = [scale, 0, 0, scale, (request.width - old.width * scale) / 2, (request.height - old.height * scale) / 2];
    for (const id of scene.pages[pageId].childIds) {
      const before = scene.elements[id], after = next.elements[id], setting = request.elements[id];
      if (treeLocked(scene, id)) {
        if (old.width !== request.width || old.height !== request.height) findings.push({ pageId, elementId: id, code: 'locked-tree', severity: 'warning', message: `${before.name} 含锁定内容，整个对象保持原位；请检查新画板是否仍能容纳` });
        continue;
      }
      const [a, b, c, d] = before.transform;
      if (before.type === 'group' || before.type === 'path' || (before.type === 'text' && 'flow' in before && before.flow.kind === 'arc') || b !== 0 || c !== 0) {
        after.transform = multiplyTransform(pageTransform, before.transform);
        if (setting?.x || setting?.y) findings.push({ pageId, elementId: id, code: 'whole-object', severity: 'warning', message: `${before.name} 含分组、路径、弧形文字或旋转/斜切，保留整体等比变换；独立框锚点不适用` });
        continue;
      }
      const box = resizeElementBounds(scene, id), x = axisLayout(box.x, box.width, old.width, request.width, setting?.x), y = axisLayout(box.y, box.height, old.height, request.height, setting?.y);
      if (![x.position, y.position, x.length, y.length].every(Number.isFinite) || x.length <= 0 || y.length <= 0) {
        findings.push({ pageId, elementId: id, code: 'unsatisfiable-frame', severity: 'error', message: `${before.name} 的固定边距大于目标画板，无法得到有效内容框` }); continue;
      }
      let glyphScale = 1;
      if (before.type === 'text') {
        const minimum = resizeRole(before, setting) === 'title' ? request.minimumWorldFontSize.title : request.minimumWorldFontSize.body;
        glyphScale = Math.max(scale, minimum / worldFontSize(scene, id));
      }
      const nextA = a * glyphScale, nextD = d * glyphScale;
      const width = x.length / Math.abs(nextA), height = y.length / Math.abs(nextD);
      if (![width, height].every(value => Number.isFinite(value) && value >= .1 && value <= 65536)) {
        findings.push({ pageId, elementId: id, code: 'unsatisfiable-frame', severity: 'error', message: `${before.name} 的新内容框超出支持范围，请调整尺寸或边距` }); continue;
      }
      after.transform = [nextA, 0, 0, nextD, x.position - Math.min(0, nextA * width), y.position - Math.min(0, nextD * height)];
      after.width = width; after.height = height;
      if (before.type === 'image' && after.type === 'image' && before.assetId) {
        const asset = scene.assets[before.assetId]; after.crop = resizeCoverCrop(before, asset.width, asset.height, width, height);
      }
    }
  }
  assertPosterScene(next);
  if (request.mode === 'adaptive') for (const [id, setting] of Object.entries(request.elements)) {
    const parent = parentIdOf(scene, id);
    if ((setting.x || setting.y) && parent && scene.elements[parent]) {
      const pageId = request.pageIds.find(page => pageElementIds(scene, page).includes(id))!;
      findings.push({ pageId, elementId: id, code: 'grouped-anchor', severity: 'warning', message: `${scene.elements[id].name} 属于分组，保留组内关系；独立框锚点不适用，可先解组后调整` });
    }
  }
  findings.push(...resizeGeometryFindings(scene, next, request));
  return { scene: next, pageIds: request.pageIds, findings, requestKey, request };
}
