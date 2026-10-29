import { createFontService, type TextEngineModules } from './fonts.js';
import { createTextLayout } from './layout.js';
export async function createTextEngine(modules:TextEngineModules) {
  const fonts=await createFontService(modules);
  return {...fonts,...createTextLayout(fonts)};
}
export type { TextEngineModules, ResolvedFontSet, PreparedFontSource } from './fonts.js';
export type { TextLayout, OutlineCommand, TextBounds, LayoutDiagnostic, LayoutPath } from './types.js';
export { TEXT_LAYOUT_POLICY } from './layout.js';
export { UNICODE_SEGMENTATION_VERSION, graphemeBoundaries } from './unicode.js';
