import { Transform } from 'konva/lib/Util.js';
import { parentIdOf, resizePathGeometry, scaleRichTextMetrics, type PathGeometry, type TextElementV4, type LegacyPosterElement, type LegacyElementStylePatch, type ElementStylePatch, type PosterDraftScene, type PosterElement } from '@unidocs/doctype-poster';

/** Geometry changes also affect descendants; ordinary child edits only inspect its ancestry. */
export function isEffectivelyLocked(scene: PosterDraftScene, id: string, options: { descendants?: boolean } = {}): boolean {
  if (!Object.hasOwn(scene.elements, id)) return true;
  const ancestors = new Set<string>(); let cursor: string | null = id;
  while (cursor && Object.hasOwn(scene.elements, cursor)) {
    if (ancestors.has(cursor)) return true;
    ancestors.add(cursor);
    if (scene.elements[cursor]!.locked) return true;
    cursor = parentIdOf(scene, cursor);
  }
  if (options.descendants === false) return false;
  const visited = new Set<string>();
  function lockedDescendant(elementId: string): boolean {
    if (visited.has(elementId) || !Object.hasOwn(scene.elements, elementId)) return true;
    visited.add(elementId); const element = scene.elements[elementId]!;
    return element.locked || (element.type === 'group' && element.childIds.some(lockedDescendant));
  }
  return lockedDescendant(id);
}

export interface ResizedElementFrame { width: number; height: number; scaleX: number; scaleY: number; resized: boolean }
function checkedScale(element: PosterElement, newScaleX: number, newScaleY: number) {
  const original = new Transform([...element.transform]).decompose();
  if (![original.scaleX, original.scaleY, newScaleX, newScaleY].every(value => Number.isFinite(value) && value !== 0)) throw new Error('元素缩放必须有限且非零');
  return original;
}
function bounded(value: number, minimum: number, maximum: number, label: string): number {
  if (!Number.isFinite(value) || value < minimum || value > maximum) throw new Error(`${label}超出允许范围（${minimum}–${maximum}），请减小缩放幅度`);
  return value;
}
/**
 * Only a user's new resize belongs in a text/image frame. Existing matrix scale
 * (including reflection and skew decomposition) remains in the transform so a
 * later rotation cannot shrink text or silently reset the image crop.
 */
export function resizedElementFrame(element: PosterElement, newScaleX: number, newScaleY: number): ResizedElementFrame {
  const original = checkedScale(element, newScaleX, newScaleY);
  if (element.type === 'group') return { width: element.width, height: element.height, scaleX: newScaleX, scaleY: newScaleY, resized: false };
  const rawX = newScaleX / original.scaleX, rawY = newScaleY / original.scaleY;
  if (rawX <= 0 || rawY <= 0) throw new Error('当前编辑器不支持翻转元素');
  const ratioX = Math.abs(rawX - 1) <= 1e-7 ? 1 : rawX, ratioY = Math.abs(rawY - 1) <= 1e-7 ? 1 : rawY;
  const width = bounded(element.width * ratioX, .1, 65536, '元素宽度'), height = bounded(element.height * ratioY, .1, 65536, '元素高度');
  return { width, height, scaleX: original.scaleX, scaleY: original.scaleY, resized: ratioX !== 1 || ratioY !== 1 };
}

export interface ElementResizeOptions {
  /** The Konva Transformer active anchor, still available during transformend. */
  anchor: string | null;
  /** Enable only for a single selected text element; edge anchors still reflow its frame. */
  scaleText?: boolean;
}
export interface ResizedElementStyle extends ResizedElementFrame { patch: ElementStylePatch | null; richText?: TextElementV4; pathGeometry?: PathGeometry }
const cornerAnchors = new Set(['top-left', 'top-right', 'bottom-left', 'bottom-right']);
const uniformRatio = (x: number, y: number) => Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(x), Math.abs(y));

/**
 * Convert a completed local-node resize to model style changes. Existing matrix
 * scale belongs to the element/its ancestry and must not be counted a second time.
 * Never clamp individual text metrics: that would distort a proportional resize.
 * Bounds match the persisted model; callers restore the node on a rejected gesture.
 */
export function resizedElementStyle(element: LegacyPosterElement, newScaleX: number, newScaleY: number, options: ElementResizeOptions): ResizedElementFrame & { patch: LegacyElementStylePatch | null };
export function resizedElementStyle(element: PosterElement, newScaleX: number, newScaleY: number, options: ElementResizeOptions): ResizedElementStyle;
export function resizedElementStyle(element: PosterElement, newScaleX: number, newScaleY: number, options: ElementResizeOptions): ResizedElementStyle {
  checkedScale(element, newScaleX, newScaleY);
  const retainedTransform = (): ResizedElementStyle => ({ width: element.width, height: element.height, scaleX: newScaleX, scaleY: newScaleY, resized: false, patch: null });
  // World rotation under a nonuniformly scaled parent can change the child's
  // local scale/skew decomposition. Keep that matrix intact rather than reflowing.
  if (options.anchor === null || options.anchor === 'rotater' || element.type === 'group') return retainedTransform();

  const frame = resizedElementFrame(element, newScaleX, newScaleY);
  if (!frame.resized) return { ...frame, patch: null };
  const ratioX = frame.width / element.width, ratioY = frame.height / element.height;
  const proportional = uniformRatio(ratioX, ratioY), ratio = (ratioX + ratioY) / 2;
  // A scalar stroke/blur cannot represent an anisotropic resize. Keeping the
  // matrix preserves the path and its stroke exactly, in both Canvas and SVG.
  if (element.type === 'path' && !proportional) return retainedTransform();
  const patch: LegacyElementStylePatch = { width: frame.width, height: frame.height };
  const scaleText = element.type === 'text' && options.scaleText && cornerAnchors.has(options.anchor ?? '');
  if (element.type === 'text' && 'defaultStyle' in element) {
    if (!scaleText) return { ...frame, patch };
    if (!proportional) throw new Error('文字角点请使用等比缩放；拖动侧边手柄可调整文本框换行');
    const richText = scaleRichTextMetrics(element, ratio);
    return { ...frame, width: richText.width, height: richText.height, richText, patch: { width: richText.width, height: richText.height, ...(richText.outline ? { outline: richText.outline } : {}), ...(richText.background ? { background: richText.background } : {}), ...(richText.shadow ? { shadow: richText.shadow } : {}) } };
  }
  if (scaleText) {
    if (!proportional) throw new Error('文字角点请使用等比缩放；拖动侧边手柄可调整文本框换行');
    // Remove harmless decomposition noise equally from frame and glyph metrics.
    patch.width = frame.width = bounded(element.width * ratio, .1, 65536, '元素宽度');
    patch.height = frame.height = bounded(element.height * ratio, .1, 65536, '元素高度');
    if (element.type === 'text' && !('defaultStyle' in element)) {
      patch.fontSize = bounded(element.fontSize * ratio, 1, 512, '字号');
      patch.letterSpacing = bounded(element.letterSpacing * ratio, -20, 200, '字距');
    }
    if (element.outline) patch.outline = { ...element.outline, width: bounded(element.outline.width * ratio, 0, 64, '描边宽度') };
    if (element.background) patch.background = { ...element.background,
      padding: bounded(element.background.padding * ratio, 0, 128, '文字背景边距'),
      cornerRadius: bounded(element.background.cornerRadius * ratio, 0, 512, '文字背景圆角'),
    };
  }
  if (element.type === 'path') {
    // updateStyle already scales local points from width/height. Check the actual
    // point domain here and return no points patch, avoiding a double resize.
    if (!('geometry' in element)) for (let index = 0; index < element.points.length; index++) bounded(element.points[index]! * (index % 2 ? ratioY : ratioX), -65536, 65536, '路径坐标');
    patch.strokeWidth = bounded(element.strokeWidth * ratio, 'geometry' in element ? 0 : Number.MIN_VALUE, 512, '路径线宽');
  }
  if ((scaleText || element.type === 'path') && element.shadow) patch.shadow = { ...element.shadow,
    blur: bounded(element.shadow.blur * ratio, 0, 200, '阴影模糊'),
    offsetX: bounded(element.shadow.offsetX * ratio, -1000, 1000, '阴影横向偏移'),
    offsetY: bounded(element.shadow.offsetY * ratio, -1000, 1000, '阴影纵向偏移'),
  };
  return { ...frame, patch, ...(element.type === 'path' && 'geometry' in element ? { pathGeometry: resizePathGeometry(element.geometry, element, frame) } : {}) };
}
