import { SValueSchemaDialect, type SValueSchema } from '@unidocs/protocol';
import { BUILTIN_FONTS_V4 as BUILTIN_FONTS, POSTER_LIMITS_V4 as POSTER_LIMITS, FONT_EMBEDDING_POLICY_VERSION } from './model-v4.js';
export { initialPosterSnapshotV4 as initialPosterSnapshot } from './model-v4.js';
export const POSTER_CONTRACT_IDX = 0;
export const POSTER_ELEMENTS = 'unidocs.poster.elements/v1';
const id = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$', not: { enum: ['__proto__', 'constructor', 'prototype'] } };
const color = { anyOf: [{ const: 'transparent' }, { type: 'string', pattern: '^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$' }] };
const object = (properties: Record<string, unknown>, optional: string[] = []) => ({ type: 'object', required: Object.keys(properties).filter(key => !optional.includes(key)), additionalProperties: false, properties });
const number = (minimum: number, maximum: number) => ({ type: 'number', minimum, maximum });
const ids = { type: 'array', maxItems: POSTER_LIMITS.elements, uniqueItems: true, items: id };
const childIds = { ...ids };
const normalizedPoint = { type: 'array', minItems: 2, maxItems: 2, items: number(-4, 4) };
const geometryPoint = { type: 'array', minItems: 2, maxItems: 2, items: number(-65536, 65536) };
const stops = { type: 'array', minItems: 2, maxItems: 16, items: object({ offset: number(0, 1), color }) };
export const posterPaintSchema = { oneOf: [color,
  object({ kind: { const: 'linear' }, from: normalizedPoint, to: normalizedPoint, stops }),
  object({ kind: { const: 'radial' }, center: normalizedPoint, radius: { type: 'number', exclusiveMinimum: 0, maximum: 4 }, stops }),
] };
const paint = posterPaintSchema;
const blendMode = { enum: ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten'] };
const pageSize = object({ width: { type: 'integer', minimum: 64, maximum: POSTER_LIMITS.dimension }, height: { type: 'integer', minimum: 64, maximum: POSTER_LIMITS.dimension } });
const crop = object({ x: number(0, 1), y: number(0, 1), width: number(0.000001, 1), height: number(0.000001, 1) });
const shadow = { anyOf: [{ type: 'null' }, object({ color, blur: number(0, 200), offsetX: number(-1000, 1000), offsetY: number(-1000, 1000) })] };
const adjustments = object({ brightness: number(-1, 1), contrast: number(-100, 100), saturation: number(-1, 1), grayscale: { type: 'boolean' } });
const mask = { enum: ['rect', 'ellipse', 'rounded', 'diamond', 'triangle', 'star'] };
const outline = { anyOf: [{ type: 'null' }, object({ color, width: number(0, 64) })] };
const textBackground = { anyOf: [{ type: 'null' }, object({ color, padding: number(0, 128), cornerRadius: number(0, 512) })] };
const common = {
  name: { type: 'string', minLength: 1, maxLength: 128 },
  transform: { type: 'array', minItems: 6, maxItems: 6, items: number(-1000000, 1000000) },
  width: number(0.1, 65536), height: number(0.1, 65536), opacity: number(0, 1), locked: { type: 'boolean' }, hidden: { type: 'boolean' },
  slot: object({ key: { type: 'string', minLength: 1, maxLength: 128 }, state: { enum: ['placeholder', 'filled'] }, label: { type: 'string', minLength: 1, maxLength: 128 } }),
  shadow, blendMode,
};
const inlineFields = { fontId: id, fontSize: number(1, 512), fill: paint, letterSpacing: number(-20, 200), italic: { type: 'boolean' }, underline: { type: 'boolean' }, strikethrough: { type: 'boolean' } };
export const posterInlineStyleSchema = object(inlineFields);
const inlineStylePatch = object(inlineFields, Object.keys(inlineFields));
const paragraphFields = { lineHeight: number(0.5, 5), align: { enum: ['left', 'center', 'right'] }, verticalAlign: { enum: ['top', 'middle', 'bottom'] } };
const paragraph = object(paragraphFields);
const flow = { oneOf: [object({ kind: { const: 'box' } }), object({ kind: { const: 'arc' }, center: geometryPoint, radius: { type: 'number', exclusiveMinimum: 0, maximum: 65536 }, startAngle: number(-2 * Math.PI, 2 * Math.PI), sweepAngle: { ...number(-2 * Math.PI, 2 * Math.PI), not: { const: 0 } } })] };
const textOffset = { type: 'integer', minimum: 0, maximum: POSTER_LIMITS.textLength };
const runs = { type: 'array', maxItems: POSTER_LIMITS.textRuns, items: object({ start: textOffset, end: textOffset, style: posterInlineStyleSchema }) };
const textStyle = { defaultStyle: posterInlineStyleSchema, runs, paragraph, flow, outline, background: textBackground };
const shapeStyle = { kind: { enum: ['rect', 'ellipse', 'line', 'triangle', 'diamond', 'star', 'arrow'] }, fill: paint, stroke: paint, strokeWidth: number(0, 512), cornerRadius: number(0, 65536) };
const pathStyle = { stroke: paint, strokeWidth: number(0, 512), fill: paint, fillRule: { enum: ['nonzero', 'evenodd'] }, lineCap: { enum: ['butt', 'round', 'square'] }, lineJoin: { enum: ['miter', 'round', 'bevel'] }, miterLimit: number(1, 1000) };
const pathNode = object({ anchor: geometryPoint, in: geometryPoint, out: geometryPoint, mode: { enum: ['corner', 'smooth', 'symmetric'] } }, ['in', 'out']);
export const posterPathGeometrySchema = { oneOf: [
  object({ kind: { const: 'polyline' }, points: { type: 'array', minItems: 4, maxItems: POSTER_LIMITS.pathPoints, items: number(-65536, 65536) }, closed: { type: 'boolean' } }),
  object({ kind: { const: 'bezier' }, subpaths: { type: 'array', minItems: 1, maxItems: POSTER_LIMITS.pathSubpaths, items: object({ nodes: { type: 'array', minItems: 2, maxItems: POSTER_LIMITS.pathNodes, items: pathNode }, closed: { type: 'boolean' } }) } }),
] };
export const posterElementSchema = { oneOf: [
  object({ ...common, type: { const: 'text' }, text: { type: 'string', maxLength: POSTER_LIMITS.textLength }, ...textStyle }, ['slot', 'shadow', 'outline', 'background']),
  object({ ...common, type: { const: 'image' }, assetId: { anyOf: [id, { type: 'null' }] }, fit: { enum: ['cover', 'contain'] }, crop, adjustments, mask }, ['slot', 'shadow', 'adjustments', 'mask']),
  object({ ...common, type: { const: 'shape' }, ...shapeStyle }, ['slot', 'shadow']),
  object({ ...common, type: { const: 'path' }, geometry: posterPathGeometrySchema, ...pathStyle }, ['slot', 'shadow']),
  object({ ...common, type: { const: 'group' }, childIds, blendMode: { const: 'normal' }, shadow: { type: 'null' } }, ['slot', 'shadow']),
] };
export const posterAssetMetadataSchema = object({ byteLength: { type: 'integer', minimum: 1, maximum: POSTER_LIMITS.assetBytes }, mediaType: { enum: ['image/png', 'image/jpeg', 'image/webp'] }, width: { type: 'integer', minimum: 1, maximum: POSTER_LIMITS.dimension }, height: { type: 'integer', minimum: 1, maximum: POSTER_LIMITS.dimension } });
export const posterFontSourceMetadataSchema = object({ byteLength: { type: 'integer', minimum: 1, maximum: POSTER_LIMITS.fontSourceBytes }, digest: { type: 'string', pattern: '^[0-9a-f]{64}$' }, mediaType: { enum: ['font/ttf', 'font/otf', 'font/woff2'] }, embedding: object({ fsType: { type: 'integer', minimum: 0, maximum: 65535 }, policyVersion: { const: FONT_EMBEDDING_POLICY_VERSION } }) });
const builtinFontSchemas = Object.fromEntries(Object.entries(BUILTIN_FONTS).map(([fontId, font]) => [fontId, object(Object.fromEntries(Object.entries(font).map(([key, value]) => [key, { const: value }])))]));
const userFontSchema = object({ kind: { const: 'user' }, sourceId: id, family: common.name, postscriptName: common.name, weight: { type: 'integer', minimum: 1, maximum: 1000 }, style: { enum: ['normal', 'italic'] } });
export const posterFontInstanceSchema = { oneOf: [...Object.values(builtinFontSchemas), userFontSchema] };
export const posterSnapshotSchema = {
  $schema: SValueSchemaDialect,
  ...object({
    schemaVersion: { const: 4 }, colorSpace: { const: 'srgb' },
    pageSize,
    pageOrder: { ...ids, minItems: 1, maxItems: POSTER_LIMITS.pages },
    pages: { type: 'object', minProperties: 1, maxProperties: POSTER_LIMITS.pages, propertyNames: id, additionalProperties: object({ name: { type: 'string', minLength: 1, maxLength: 128 }, background: paint, childIds, size: pageSize }) },
    elements: { type: 'object', maxProperties: POSTER_LIMITS.elements, propertyNames: id, additionalProperties: posterElementSchema },
    assets: { type: 'object', maxProperties: POSTER_LIMITS.assets, propertyNames: id, additionalProperties: object({ ...posterAssetMetadataSchema.properties, blob: { 'x-unidocs-sblob': true, 'x-unidocs-blob-content-types': ['image/png', 'image/jpeg', 'image/webp'] } }) },
    fonts: { type: 'object', maxProperties: POSTER_LIMITS.fonts, propertyNames: id, properties: builtinFontSchemas, additionalProperties: userFontSchema },
    fontSources: { type: 'object', maxProperties: POSTER_LIMITS.fontSources, propertyNames: id, additionalProperties: object({ ...posterFontSourceMetadataSchema.properties, blob: { 'x-unidocs-sblob': true, 'x-unidocs-blob-content-types': ['font/ttf', 'font/otf', 'font/woff2'] } }) },
  }),
} as unknown as SValueSchema;
export const posterLocationSchema = {
  $schema: SValueSchemaDialect,
  ...object({ locationType: { const: POSTER_ELEMENTS }, payload: object({ pageId: id, elementIds: { ...ids, minItems: 1, maxItems: 128 } }) }),
} as unknown as SValueSchema;
const style = { ...shapeStyle, ...pathStyle, outline, background: textBackground, name: common.name, width: common.width, height: common.height, opacity: common.opacity, hidden: common.hidden, shadow, adjustments, mask, blendMode };
export const posterOperationSchema = { oneOf: [
  object({ type: { const: 'addPage' }, pageId: id, name: common.name, background: paint, afterPageId: id, size: pageSize }, ['name', 'background', 'afterPageId', 'size']),
  object({ type: { const: 'deletePage' }, pageId: id }),
  object({ type: { const: 'duplicatePage' }, pageId: id, newPageId: id, elementIdMap: { type: 'object', maxProperties: POSTER_LIMITS.elements, propertyNames: id, additionalProperties: id }, name: common.name }, ['name']),
  object({ type: { const: 'reorderPages' }, pageIds: { ...ids, minItems: 1, maxItems: POSTER_LIMITS.pages } }),
  object({ type: { const: 'renamePage' }, pageId: id, name: common.name }),
  object({ type: { const: 'addElement' }, pageId: id, parentId: id, elementId: id, element: posterElementSchema }, ['parentId']),
  object({ type: { const: 'updateText' }, elementId: id, text: { type: 'string', maxLength: POSTER_LIMITS.textLength } }),
  object({ type: { const: 'replaceTextRange' }, elementId: id, start: textOffset, end: textOffset, text: { type: 'string', maxLength: POSTER_LIMITS.textLength }, insertStyle: posterInlineStyleSchema }, ['insertStyle']),
  object({ type: { const: 'setTextRangeStyle' }, elementId: id, start: textOffset, end: textOffset, patch: inlineStylePatch }),
  object({ type: { const: 'setTextDefaultStyle' }, elementId: id, patch: inlineStylePatch }),
  object({ type: { const: 'setTextStyle' }, elementId: id, patch: inlineStylePatch }),
  object({ type: { const: 'setTextParagraph' }, elementId: id, patch: object(paragraphFields, Object.keys(paragraphFields)) }),
  object({ type: { const: 'setTextFlow' }, elementId: id, flow }),
  object({ type: { const: 'setPathGeometry' }, elementId: id, geometry: posterPathGeometrySchema }),
  object({ type: { const: 'updateStyle' }, elementId: id, patch: object(style, Object.keys(style)) }),
  object({ type: { const: 'setTransform' }, elementId: id, transform: common.transform }),
  object({ type: { const: 'setLocked' }, elementId: id, locked: { type: 'boolean' } }),
  object({ type: { const: 'replaceImage' }, elementId: id, assetId: id, asset: posterAssetMetadataSchema, fit: { enum: ['contain', 'cover'] } }, ['fit']),
  object({ type: { const: 'setCrop' }, elementId: id, crop, fit: { enum: ['contain', 'cover'] } }, ['fit']),
  object({ type: { const: 'reorderElements' }, parentId: id, childIds }),
  object({ type: { const: 'groupElements' }, elementIds: { ...ids, minItems: 1 }, groupId: id, name: common.name }, ['name']),
  object({ type: { const: 'ungroupElements' }, elementId: id }),
  object({ type: { const: 'deleteElements' }, elementIds: { ...ids, minItems: 1 } }),
  object({ type: { const: 'setPageSize' }, width: { type: 'integer', minimum: 64, maximum: POSTER_LIMITS.dimension }, height: { type: 'integer', minimum: 64, maximum: POSTER_LIMITS.dimension }, scaleContent: { type: 'boolean' } }, ['scaleContent']),
  object({ type: { const: 'setDefaultPageSize' }, ...pageSize.properties }),
  object({ type: { const: 'resizePages' }, pageIds: { ...ids, minItems: 1, maxItems: POSTER_LIMITS.pages }, ...pageSize.properties, fit: { enum: ['none', 'contain'] } }),
  object({ type: { const: 'setBackground' }, pageId: id, background: paint }),
] };
export interface PosterLocationPayload { pageId: string; elementIds: string[] }
export function readPosterLocation(location: { locationType: string; payload: unknown }): PosterLocationPayload | null {
  if (location.locationType !== POSTER_ELEMENTS || !location.payload || typeof location.payload !== 'object' || Array.isArray(location.payload)) return null;
  const p = location.payload as Partial<PosterLocationPayload>;
  const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
  if (Object.keys(p).sort().join(',') !== 'elementIds,pageId' || !validId(p.pageId) || !Array.isArray(p.elementIds) || !p.elementIds.length || p.elementIds.length > 128 || new Set(p.elementIds).size !== p.elementIds.length || p.elementIds.some(id => !validId(id))) return null;
  return { pageId: p.pageId, elementIds: [...p.elementIds] };
}

