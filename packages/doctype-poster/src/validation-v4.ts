import { isSBlob } from '@unidocs/svalue-codec';
import { assertPosterPageSize, type Transform } from './model-v3.js';
import { BUILTIN_FONTS_V4, FONT_EMBEDDING_POLICY_VERSION, POSTER_LIMITS_V4 as LIMITS, type FontInstance, type PosterDraftSceneV4, type PosterSnapshotV4, type PosterElementV4, type TextElementV4 } from './model-v4.js';
import { assertPaint } from './paint.js';
import { assertPathGeometry } from './path-geometry.js';
import { assertRichText } from './rich-text.js';
import { fail, object, keys, number, text, id, color, oneOf, ids, validateV2Element } from './validation-v2-internals.js';

const common = ['type', 'name', 'transform', 'width', 'height', 'opacity', 'locked', 'hidden', 'blendMode'];
const elementFields: Record<string, { required: string[]; optional: string[] }> = {
  text: { required: [...common, 'text', 'defaultStyle', 'runs', 'paragraph', 'flow'], optional: ['slot', 'shadow', 'outline', 'background'] },
  image: { required: [...common, 'assetId', 'fit', 'crop'], optional: ['slot', 'shadow', 'adjustments', 'mask'] },
  shape: { required: [...common, 'kind', 'fill', 'stroke', 'strokeWidth', 'cornerRadius'], optional: ['slot', 'shadow'] },
  path: { required: [...common, 'geometry', 'fill', 'stroke', 'strokeWidth', 'fillRule', 'lineCap', 'lineJoin', 'miterLimit'], optional: ['slot', 'shadow'] },
  group: { required: [...common, 'childIds'], optional: ['slot', 'shadow'] },
};
interface References { pages: Record<string, unknown>; assets: Record<string, unknown>; fonts: Record<string, unknown> }
export function validateV4Element(elementId: string, value: unknown, references: References): void {
  id(elementId, 'elementId'); if (Object.hasOwn(references.pages, elementId)) fail(elementId, '元素与页面 ID 重复');
  const path = `elements.${elementId}`, e = object(value, path);
  if (typeof e.type !== 'string' || !Object.hasOwn(elementFields, e.type)) fail(path, '未知元素类型');
  const fields = elementFields[e.type]!; keys(e, fields.required, fields.optional, path);
  text(e.name, `${path}.name`); number(e.width, 0.1, 65536, `${path}.width`); number(e.height, 0.1, 65536, `${path}.height`); number(e.opacity, 0, 1, `${path}.opacity`);
  oneOf(e.locked, [true, false], `${path}.locked`); oneOf(e.hidden, [true, false], `${path}.hidden`);
  oneOf(e.blendMode, e.type === 'group' ? ['normal'] : ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten'], `${path}.blendMode`);
  if (!Array.isArray(e.transform) || e.transform.length !== 6) fail(`${path}.transform`, 'transform 必须为六个数字');
  e.transform.forEach((value, i) => number(value, -1000000, 1000000, `${path}.transform[${i}]`));
  const transform = e.transform as Transform; if (Math.abs(transform[0] * transform[3] - transform[1] * transform[2]) < 1e-8) fail(path, '不可逆变换');
  if (Object.hasOwn(e, 'slot')) { const slot = object(e.slot, `${path}.slot`); keys(slot, ['key', 'state', 'label'], [], `${path}.slot`); text(slot.key, `${path}.slot.key`); text(slot.label, `${path}.slot.label`); oneOf(slot.state, ['placeholder', 'filled'], `${path}.slot.state`); }
  if (Object.hasOwn(e, 'shadow') && e.shadow !== null) {
    if (e.type === 'group') fail(`${path}.shadow`, '组合不支持阴影');
    const shadow = object(e.shadow, `${path}.shadow`); keys(shadow, ['color', 'blur', 'offsetX', 'offsetY'], [], `${path}.shadow`); color(shadow.color, `${path}.shadow.color`); number(shadow.blur, 0, 200, `${path}.shadow.blur`); number(shadow.offsetX, -1000, 1000, `${path}.shadow.offsetX`); number(shadow.offsetY, -1000, 1000, `${path}.shadow.offsetY`);
  }
  if (e.type === 'image') {
    // Image fields and crop semantics are exactly the frozen contract.
    const { blendMode: _blend, ...image } = e; validateV2Element(elementId, image, references);
  } else if (e.type === 'text') {
    assertRichText(e as unknown as TextElementV4, references.fonts as Record<string, FontInstance>);
    if (Object.hasOwn(e, 'outline') && e.outline !== null) { const outline = object(e.outline, `${path}.outline`); keys(outline, ['color', 'width'], [], `${path}.outline`); color(outline.color, `${path}.outline.color`); number(outline.width, 0, 64, `${path}.outline.width`); }
    if (Object.hasOwn(e, 'background') && e.background !== null) { const background = object(e.background, `${path}.background`); keys(background, ['color', 'padding', 'cornerRadius'], [], `${path}.background`); color(background.color, `${path}.background.color`); number(background.padding, 0, 128, `${path}.background.padding`); number(background.cornerRadius, 0, 512, `${path}.background.cornerRadius`); }
  } else if (e.type === 'shape') {
    oneOf(e.kind, ['rect', 'ellipse', 'line', 'triangle', 'diamond', 'star', 'arrow'], `${path}.kind`); assertPaint(e.fill, `${path}.fill`); assertPaint(e.stroke, `${path}.stroke`); number(e.strokeWidth, 0, 512, `${path}.strokeWidth`); number(e.cornerRadius, 0, 65536, `${path}.cornerRadius`);
  } else if (e.type === 'path') {
    assertPathGeometry(e.geometry, `${path}.geometry`); assertPaint(e.fill, `${path}.fill`); assertPaint(e.stroke, `${path}.stroke`); number(e.strokeWidth, 0, 512, `${path}.strokeWidth`);
    oneOf(e.fillRule, ['nonzero', 'evenodd'], `${path}.fillRule`); oneOf(e.lineCap, ['butt', 'round', 'square'], `${path}.lineCap`); oneOf(e.lineJoin, ['miter', 'round', 'bevel'], `${path}.lineJoin`); number(e.miterLimit, 1, 1000, `${path}.miterLimit`);
  } else ids(e.childIds, `${path}.childIds`);
}
export function validateV4Font(fontId: string, value: unknown, sources: Record<string, unknown>): void {
  id(fontId, 'fontId'); const path = `fonts.${fontId}`, font = object(value, path);
  if (font.kind === 'builtin') {
    const expected = BUILTIN_FONTS_V4[fontId]; if (!expected) fail(path, '未知内置字体');
    keys(font, Object.keys(expected), [], path); for (const [field, value] of Object.entries(expected)) if (font[field] !== value) fail(`${path}.${field}`, '字体版本或摘要不一致');
  } else if (font.kind === 'user') {
    if (Object.hasOwn(BUILTIN_FONTS_V4, fontId)) fail(path, '内置字体 ID 不能重新绑定');
    keys(font, ['kind', 'sourceId', 'family', 'postscriptName', 'weight', 'style'], [], path); id(font.sourceId, `${path}.sourceId`);
    if (!Object.hasOwn(sources, font.sourceId)) fail(path, '字体源引用不存在');
    text(font.family, `${path}.family`); text(font.postscriptName, `${path}.postscriptName`); number(font.weight, 1, 1000, `${path}.weight`, true); oneOf(font.style, ['normal', 'italic'], `${path}.style`);
  } else fail(`${path}.kind`, '未知字体实例类型');
}
function validate(value: unknown, snapshot: boolean): void {
  const doc = object(value, 'poster'); keys(doc, ['schemaVersion', 'colorSpace', 'pageSize', 'pageOrder', 'pages', 'elements', 'assets', 'fonts', 'fontSources'], [], 'poster');
  oneOf(doc.schemaVersion, [4], 'schemaVersion'); oneOf(doc.colorSpace, ['srgb'], 'colorSpace'); assertPosterPageSize(doc.pageSize);
  ids(doc.pageOrder, 'pageOrder', LIMITS.pages); if (!doc.pageOrder.length) fail('pageOrder', '至少需要一页');
  const pages = object(doc.pages, 'pages'), elements = object(doc.elements, 'elements'), assets = object(doc.assets, 'assets'), fonts = object(doc.fonts, 'fonts'), sources = object(doc.fontSources, 'fontSources');
  if (Object.keys(pages).length !== doc.pageOrder.length || doc.pageOrder.some(pageId => !Object.hasOwn(pages, pageId))) fail('pages', '页面引用不一致');
  if (Object.keys(elements).length > LIMITS.elements) fail('elements', '元素预算超限');
  if (Object.keys(assets).length > LIMITS.assets) fail('assets', '图片数量超限');
  if (Object.keys(sources).length > LIMITS.fontSources) fail('fontSources', '字体源数量超限');
  if (Object.keys(fonts).length > LIMITS.fonts) fail('fonts', '字体实例数量超限');
  let totalBytes = 0, decodedPixels = 0;
  for (const [assetId, value] of Object.entries(assets)) {
    id(assetId, 'assetId'); if (Object.hasOwn(sources, assetId)) fail(assetId, '图片与字体源 ID 必须不相交');
    const path = `assets.${assetId}`, asset = object(value, path); keys(asset, ['byteLength', 'mediaType', 'width', 'height', ...(snapshot ? ['blob'] : [])], [], path);
    number(asset.byteLength, 1, LIMITS.assetBytes, `${path}.byteLength`, true); number(asset.width, 1, LIMITS.dimension, `${path}.width`, true); number(asset.height, 1, LIMITS.dimension, `${path}.height`, true);
    if (asset.width * asset.height > LIMITS.pixels) fail(path, '图片像素预算超限'); decodedPixels += asset.width * asset.height; totalBytes += asset.byteLength;
    oneOf(asset.mediaType, ['image/png', 'image/jpeg', 'image/webp'], `${path}.mediaType`); if (snapshot && !isSBlob(asset.blob)) fail(`${path}.blob`, '必须使用真实 SDK SBlob');
  }
  if (decodedPixels > 32_000_000) fail('assets', '图片解码总像素超过 3200 万');
  for (const [sourceId, value] of Object.entries(sources)) {
    id(sourceId, 'fontSourceId'); const path = `fontSources.${sourceId}`, source = object(value, path);
    keys(source, ['byteLength', 'digest', 'mediaType', 'embedding', ...(snapshot ? ['blob'] : [])], [], path);
    number(source.byteLength, 1, LIMITS.fontSourceBytes, `${path}.byteLength`, true); totalBytes += source.byteLength;
    if (typeof source.digest !== 'string' || !/^[0-9a-f]{64}$/.test(source.digest)) fail(`${path}.digest`, '必须是 SHA-256 小写十六进制摘要');
    oneOf(source.mediaType, ['font/ttf', 'font/otf', 'font/woff2'], `${path}.mediaType`);
    const embedding = object(source.embedding, `${path}.embedding`); keys(embedding, ['fsType', 'policyVersion'], [], `${path}.embedding`); number(embedding.fsType, 0, 65535, `${path}.embedding.fsType`, true); oneOf(embedding.policyVersion, [FONT_EMBEDDING_POLICY_VERSION], `${path}.embedding.policyVersion`);
    if (snapshot && !isSBlob(source.blob)) fail(`${path}.blob`, '必须使用真实 SDK SBlob');
  }
  if (totalBytes > LIMITS.totalResourceBytes) fail('resources', '图片与字体原始资源总字节超过 6 MiB');
  for (const [fontId, value] of Object.entries(fonts)) validateV4Font(fontId, value, sources);
  for (const [pageId, value] of Object.entries(pages)) {
    id(pageId, 'pageId'); const path = `pages.${pageId}`, page = object(value, path); keys(page, ['name', 'background', 'childIds', 'size'], [], path);
    text(page.name, `${path}.name`); assertPaint(page.background, `${path}.background`); ids(page.childIds, `${path}.childIds`); assertPosterPageSize(page.size, `${path}.size`);
  }
  let totalRuns = 0;
  for (const [elementId, value] of Object.entries(elements)) { validateV4Element(elementId, value, { pages, assets, fonts }); const element = value as PosterElementV4; if (element.type === 'text') totalRuns += element.runs.length; }
  if (totalRuns > LIMITS.totalTextRuns) fail('elements', '文档文字分段总预算超限');
  const owned = new Set<string>(), visiting = new Set<string>();
  function visit(children: string[], depth: number): void {
    if (depth > LIMITS.groupDepth) fail('elements', '组合深度超限');
    for (const elementId of children) {
      if (!Object.hasOwn(elements, elementId)) fail(elementId, '子元素不存在');
      if (visiting.has(elementId)) fail(elementId, '组合循环引用'); if (owned.has(elementId)) fail(elementId, '元素必须恰有一个父级');
      owned.add(elementId); visiting.add(elementId); const element = elements[elementId] as PosterElementV4; if (element.type === 'group') visit(element.childIds, depth + 1); visiting.delete(elementId);
    }
  }
  for (const pageId of doc.pageOrder) visit((pages[pageId] as { childIds: string[] }).childIds, 0);
  if (owned.size !== Object.keys(elements).length) fail('elements', '存在无父级元素或循环组合');
}
export function assertPosterSceneV4(value: unknown): asserts value is PosterDraftSceneV4 { validate(value, false); }
export function assertPosterSnapshotV4(value: unknown): asserts value is PosterSnapshotV4 { validate(value, true); }
