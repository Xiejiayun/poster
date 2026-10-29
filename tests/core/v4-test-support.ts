import { elementBaseV4, initialPosterScene, type InlineStyle, type TextElementV4, type PosterDraftSceneV4 } from '../../packages/doctype-poster/src/model.js';
import { applyOperations } from '../../packages/doctype-poster/src/operations.js';
export const blackStyle: InlineStyle = { fontId: 'noto-regular', fontSize: 24, fill: '#112233', letterSpacing: 0, italic: false, underline: false, strikethrough: false };
export const redStyle: InlineStyle = { ...blackStyle, fill: '#cc0000' };
export function richText(text = 'ABCD'): TextElementV4 {
  return { ...elementBaseV4('文字', 300, 100), type: 'text', text, defaultStyle: { ...blackStyle }, runs: text ? [{ start: 0, end: text.length, style: { ...blackStyle } }] : [], paragraph: { align: 'left', verticalAlign: 'top', lineHeight: 1.2 }, flow: { kind: 'box' } };
}
export function richScene(text = 'ABCD'): PosterDraftSceneV4 {
  return applyOperations(initialPosterScene(4), [{ type: 'addElement', pageId: 'page-1', elementId: 'text', element: richText(text) }]);
}
