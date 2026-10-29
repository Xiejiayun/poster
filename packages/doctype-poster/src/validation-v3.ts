import { isSBlob } from '@unidocs/svalue-codec';
import { POSTER_LIMITS, clonePoster, assertPosterPageSize, effectivePageSize, identityTransform, multiplyTransform, type PosterDraftScene, type PosterSnapshot, type PosterElement, type TextElement, type Transform } from './model-v3.js';
import { assertPosterScene as assertPosterSceneV1, assertPosterSnapshot as assertPosterSnapshotV1 } from './validation-v1.js';
import { fail, object, keys, number, text, id, color, oneOf, ids, validateV2Font, validateV2Element } from './validation-v2-internals.js';
import { assertPosterScene as assertPosterSceneV2, assertPosterSnapshot as assertPosterSnapshotV2 } from './validation-v2.js';
export { assertPosterSceneV1, assertPosterSnapshotV1, assertPosterSceneV2, assertPosterSnapshotV2 };

function validate(value: unknown, snapshot: boolean): void {
  const doc = object(value, 'poster');
  if (doc.schemaVersion === 1) {
    if (snapshot) assertPosterSnapshotV1(value); else assertPosterSceneV1(value);
    return;
  }
  if (doc.schemaVersion === 2) {
    if (snapshot) assertPosterSnapshotV2(value); else assertPosterSceneV2(value);
    return;
  }
  keys(doc, ['schemaVersion', 'colorSpace', 'pageSize', 'pageOrder', 'pages', 'elements', 'assets', 'fonts'], [], 'poster');
  oneOf(doc.schemaVersion, [3], 'schemaVersion'); oneOf(doc.colorSpace, ['srgb'], 'colorSpace');
  const size = object(doc.pageSize, 'pageSize'); keys(size, ['width', 'height'], [], 'pageSize');
  number(size.width, 64, POSTER_LIMITS.dimension, 'pageSize.width', true); number(size.height, 64, POSTER_LIMITS.dimension, 'pageSize.height', true);
  if (size.width * size.height > POSTER_LIMITS.pixels) fail('pageSize', '页面像素预算超限');
  ids(doc.pageOrder, 'pageOrder', POSTER_LIMITS.pages); if (!doc.pageOrder.length) fail('pageOrder', '至少需要一页');
  const pages = object(doc.pages, 'pages'), elements = object(doc.elements, 'elements'), assets = object(doc.assets, 'assets'), fonts = object(doc.fonts, 'fonts');
  if (Object.keys(pages).length !== doc.pageOrder.length || doc.pageOrder.some(pageId => !Object.hasOwn(pages, pageId))) fail('pages', '页面引用不一致');
  if (Object.keys(elements).length > POSTER_LIMITS.elements) fail('elements', '元素预算超限');
  if (Object.keys(assets).length > POSTER_LIMITS.assets) fail('assets', '素材数量超限');
  const total = Object.entries(assets).reduce((sum, [assetId, value]) => {
    id(assetId, 'assetId'); const asset = object(value, `assets.${assetId}`);
    keys(asset, ['byteLength', 'mediaType', 'width', 'height', ...(snapshot ? ['blob'] : [])], [], `assets.${assetId}`);
    number(asset.byteLength, 1, POSTER_LIMITS.assetBytes, `assets.${assetId}.byteLength`, true);
    number(asset.width, 1, POSTER_LIMITS.dimension, `assets.${assetId}.width`, true); number(asset.height, 1, POSTER_LIMITS.dimension, `assets.${assetId}.height`, true);
    if (asset.width * asset.height > POSTER_LIMITS.pixels) fail(`assets.${assetId}`, '图片像素预算超限');
    oneOf(asset.mediaType, ['image/png', 'image/jpeg', 'image/webp'], `assets.${assetId}.mediaType`);
    if (snapshot && !isSBlob(asset.blob)) fail(`assets.${assetId}.blob`, '必须使用真实 SDK SBlob');
    return sum + asset.byteLength;
  }, 0);
  if (total > POSTER_LIMITS.totalAssetBytes) fail('assets', '素材总字节超限');
  // Compressed-byte limits alone do not bound browser pixel allocations.
  const decodedPixels = Object.values(assets).reduce<number>((sum, value) => { const asset = value as { width: number; height: number }; return sum + asset.width * asset.height; }, 0);
  if (decodedPixels > 32_000_000) fail('assets', '图片解码总像素超过 3200 万');
  for (const [fontId, value] of Object.entries(fonts)) validateV2Font(fontId, value);
  for (const [pageId, value] of Object.entries(pages)) {
    id(pageId, 'pageId'); const page = object(value, `pages.${pageId}`);
    keys(page, ['name', 'background', 'childIds', 'size'], [], `pages.${pageId}`); assertPosterPageSize(page.size, `pages.${pageId}.size`); text(page.name, 'page.name'); color(page.background, 'page.background'); ids(page.childIds, 'page.childIds');
  }
  const references = { pages, assets, fonts };
  for (const [elementId, value] of Object.entries(elements)) validateV2Element(elementId, value, references);
  const owned = new Set<string>(), visiting = new Set<string>();
  function visit(childIds: string[], depth: number): void {
    if (depth > POSTER_LIMITS.groupDepth) fail('elements', '组合深度超限');
    for (const elementId of childIds) {
      if (!Object.hasOwn(elements, elementId)) fail(elementId, '子元素不存在');
      if (visiting.has(elementId)) fail(elementId, '组合循环引用');
      if (owned.has(elementId)) fail(elementId, '元素必须恰有一个父级');
      owned.add(elementId); visiting.add(elementId);
      const e = elements[elementId] as PosterElement; if (e.type === 'group') visit(e.childIds, depth + 1);
      visiting.delete(elementId);
    }
  }
  for (const pageId of doc.pageOrder) visit((pages[pageId] as { childIds: string[] }).childIds, 0);
  if (owned.size !== Object.keys(elements).length) fail('elements', '存在无父级元素或循环组合');
}
export function assertPosterScene(value: unknown): asserts value is PosterDraftScene { validate(value, false); }
export function assertPosterSnapshot(value: unknown): asserts value is PosterSnapshot { validate(value, true); }
/** Reading preserves the source version. Upgrading is an explicit migration. */
export function readPosterScene(value: unknown): PosterDraftScene { assertPosterScene(value); return clonePoster(value); }
export function readPosterSnapshot(value: unknown): PosterSnapshot { assertPosterSnapshot(value); return clonePoster(value); }
export function validatePosterScene(value: unknown): string[] { try { assertPosterScene(value); return []; } catch (error) { return [error instanceof Error ? error.message : String(error)]; } }
export function validatePosterSnapshot(value: unknown): string[] { try { assertPosterSnapshot(value); return []; } catch (error) { return [error instanceof Error ? error.message : String(error)]; } }
export interface PosterDiagnostic { code: 'placeholder' | 'outside-page' | 'text-capacity-estimate'; elementId: string; pageId: string; message: string; estimate: boolean }
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });
function textCapacityFinding(element: TextElement): string | null {
  if (!element.text) return null;
  const lines = element.text.split(/\r\n|\r|\n/u).map(line => [...graphemes.segment(line)].length);
  const lineHeight = element.fontSize * element.lineHeight;
  const advance = element.fontSize + element.letterSpacing;
  // This is a glyph-size heuristic, not font measurement. Non-positive advances
  // cannot be converted into a meaningful columns-per-line capacity.
  if (advance <= 0 && lines.some(length => length > 1)) return `${element.name} 的字距过小，无法可靠估算文本容量，请在浏览器预览中检查`;
  // A line has no trailing inter-glyph gap. Keep explicit empty lines, including
  // the one after a final newline, instead of treating them as spare capacity.
  const columns = advance > 0 ? Math.max(1, Math.floor((element.width - element.fontSize) / advance) + 1) : 1;
  const requiredLines = lines.reduce((sum, length) => sum + Math.max(1, Math.ceil(length / columns)), 0);
  if (requiredLines * lineHeight > element.height + 1e-6 || (element.width < element.fontSize && lines.some(length => length > 0))) {
    return `${element.name} 可能超出文本框（含换行与自动折行估计），请在浏览器预览中检查`;
  }
  return null;
}
function outsidePage(element: Exclude<PosterElement, { type: 'group' }>, transform: Transform, size: PosterDraftScene['pageSize']): boolean {
  // Paths may contain points outside their declared selection box. Other
  // elements use that box; glyph ink, strokes and shadows are not measured here.
  const points = element.type === 'path' ? element.points : [0, 0, element.width, 0, 0, element.height, element.width, element.height];
  for (let index = 0; index < points.length; index += 2) {
    const x = transform[0] * points[index] + transform[2] * points[index + 1] + transform[4];
    const y = transform[1] * points[index] + transform[3] * points[index + 1] + transform[5];
    if (x < -1e-6 || y < -1e-6 || x > size.width + 1e-6 || y > size.height + 1e-6) return true;
  }
  return false;
}
/** Advisory geometry and text estimates, not a render/export approval. Exact
 * glyph coverage, font layout and painted effect bounds belong to the renderer. */
export function checkPosterDocument(scene: PosterDraftScene): PosterDiagnostic[] {
  assertPosterScene(scene); const findings: PosterDiagnostic[] = [];
  function visit(elementId: string, pageId: string, parentTransform: Transform): void {
    const element = scene.elements[elementId];
    if (element.hidden || element.opacity === 0) return;
    const transform = multiplyTransform(parentTransform, element.transform);
    if (element.slot?.state === 'placeholder') findings.push({ code: 'placeholder', elementId, pageId, message: `待替换：${element.slot.label}`, estimate: false });
    if (element.type === 'group') {
      // Group dimensions are selection metadata, not clipping bounds. Inspect
      // visible descendants instead, with all ancestor transforms applied.
      for (const childId of element.childIds) visit(childId, pageId, transform);
      return;
    }
    if (outsidePage(element, transform, effectivePageSize(scene, pageId))) findings.push({ code: 'outside-page', elementId, pageId, message: `${element.name} 的几何边界超出画板，请确认是否有意裁切（不含描边、阴影与实际字形边界）`, estimate: false });
    if (element.type === 'text') {
      const message = textCapacityFinding(element);
      if (message) findings.push({ code: 'text-capacity-estimate', elementId, pageId, message, estimate: true });
    }
  }
  for (const pageId of scene.pageOrder) for (const elementId of scene.pages[pageId].childIds) visit(elementId, pageId, identityTransform());
  return findings;
}
