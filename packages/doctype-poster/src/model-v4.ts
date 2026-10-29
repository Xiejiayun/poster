/** V4 persisted model. Legacy representations remain in model-v1/v2/v3. */
import type { SBlob } from '@unidocs/protocol';
import { BUILTIN_FONTS, POSTER_LIMITS } from './model-v3.js';
import type { Crop, DraftAsset, ElementBase, ImageAdjustments, ImageMask, PosterAsset, PosterFont, PosterPageSize, ShapeStyle, TextBackground, TextOutline } from './model-v3.js';

export type Point = [number, number];
export type Color = string;
export interface GradientStop { offset: number; color: Color }
export type Paint = Color
  | { kind: 'linear'; from: Point; to: Point; stops: GradientStop[] }
  | { kind: 'radial'; center: Point; radius: number; stops: GradientStop[] };
export type BlendMode = 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten';
export interface ElementBaseV4 extends ElementBase { blendMode: BlendMode }
export interface InlineStyle {
  fontId: string; fontSize: number; fill: Paint; letterSpacing: number;
  italic: boolean; underline: boolean; strikethrough: boolean;
}
export type InlineStylePatch = Partial<InlineStyle>;
export interface TextRun { start: number; end: number; style: InlineStyle }
export interface TextParagraph { align: 'left' | 'center' | 'right'; verticalAlign: 'top' | 'middle' | 'bottom'; lineHeight: number }
export type TextFlow = { kind: 'box' } | { kind: 'arc'; center: Point; radius: number; startAngle: number; sweepAngle: number };
export interface TextElementV4 extends ElementBaseV4 {
  type: 'text'; text: string; defaultStyle: InlineStyle; runs: TextRun[]; paragraph: TextParagraph; flow: TextFlow;
  outline?: TextOutline | null; background?: TextBackground | null;
}
export interface BezierNode { anchor: Point; in?: Point; out?: Point; mode: 'corner' | 'smooth' | 'symmetric' }
export interface BezierSubpath { nodes: BezierNode[]; closed: boolean }
export type PathGeometry = { kind: 'polyline'; points: number[]; closed: boolean } | { kind: 'bezier'; subpaths: BezierSubpath[] };
export interface PathElementV4 extends ElementBaseV4 {
  type: 'path'; geometry: PathGeometry; fill: Paint; stroke: Paint; strokeWidth: number;
  fillRule: 'nonzero' | 'evenodd'; lineCap: 'butt' | 'round' | 'square'; lineJoin: 'miter' | 'round' | 'bevel'; miterLimit: number;
}
export interface ShapeStyleV4 extends Omit<ShapeStyle, 'fill' | 'stroke'> { fill: Paint; stroke: Paint }
export interface ShapeElementV4 extends ElementBaseV4, ShapeStyleV4 { type: 'shape' }
export interface ImageElementV4 extends ElementBaseV4 { type: 'image'; assetId: string | null; fit: 'contain' | 'cover'; crop: Crop; adjustments?: ImageAdjustments; mask?: ImageMask }
export interface GroupElementV4 extends ElementBaseV4 { type: 'group'; childIds: string[]; blendMode: 'normal'; shadow?: null }
export type PosterElementV4 = TextElementV4 | ShapeElementV4 | ImageElementV4 | PathElementV4 | GroupElementV4;
export interface PosterPageV4 { name: string; background: Paint; childIds: string[]; size: PosterPageSize }
export type BuiltinFontInstance = PosterFont & { kind: 'builtin' };
/** Weight/style describe the bytes' default instance, not arbitrary axis overrides. */
export interface UserFontInstance { kind: 'user'; sourceId: string; family: string; postscriptName: string; weight: number; style: 'normal' | 'italic' }
export type FontInstance = BuiltinFontInstance | UserFontInstance;
export const FONT_EMBEDDING_POLICY_VERSION = 'poster-font-embedding/1' as const;
export interface DraftFontSource {
  byteLength: number; digest: string; mediaType: 'font/ttf' | 'font/otf' | 'font/woff2';
  embedding: { fsType: number; policyVersion: typeof FONT_EMBEDDING_POLICY_VERSION };
}
export interface PosterFontSource extends DraftFontSource { blob: SBlob }
export interface PosterDocumentV4<A, F> {
  schemaVersion: 4; colorSpace: 'srgb'; pageSize: PosterPageSize;
  pageOrder: string[]; pages: Record<string, PosterPageV4>; elements: Record<string, PosterElementV4>;
  assets: Record<string, A>; fonts: Record<string, FontInstance>; fontSources: Record<string, F>;
}
export type PosterDraftSceneV4 = PosterDocumentV4<DraftAsset, DraftFontSource>;
export type PosterSnapshotV4 = PosterDocumentV4<PosterAsset, PosterFontSource>;
export const POSTER_LIMITS_V4 = Object.freeze({ ...POSTER_LIMITS,
  fontSources: 8, fonts: 64, fontSourceBytes: 4 * 1024 * 1024, decodedFontBytes: 16 * 1024 * 1024,
  textRuns: 256, totalTextRuns: 8192, pathNodes: 4000, pathSubpaths: 128, totalResourceBytes: 6 * 1024 * 1024,
});
export const BUILTIN_FONTS_V4: Readonly<Record<string, BuiltinFontInstance>> = Object.freeze(Object.fromEntries(
  Object.entries(BUILTIN_FONTS).map(([id, font]) => [id, Object.freeze({ ...font, kind: 'builtin' as const })]),
));
export function initialPosterSnapshotV4(): PosterSnapshotV4 {
  return { schemaVersion: 4, colorSpace: 'srgb', pageSize: { width: 1080, height: 1440 }, pageOrder: ['page-1'],
    pages: { 'page-1': { name: '海报', background: '#fffaf1', childIds: [], size: { width: 1080, height: 1440 } } },
    elements: {}, assets: {}, fonts: {}, fontSources: {} };
}
