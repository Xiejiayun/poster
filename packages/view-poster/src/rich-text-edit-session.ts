import { applyRichTextStyle, assertRichText, diffTextReplacement, inlineStyleAt, replaceRichText, setRichTextWholeStyle, graphemeBoundaries, type InlineStyle, type InlineStylePatch, type TextElementV4 } from '@unidocs/doctype-poster';

export interface NativeTextSelection { start: number; end: number; direction: 'forward' | 'backward' | 'none' }
/** Local transaction: composition and cursor styling never mutate the document. */
export class RichTextEditSession {
  readonly #originalText: string;
  element: TextElementV4;
  value: string;
  typingStyle: InlineStyle;
  selection: NativeTextSelection = { start: 0, end: 0, direction: 'none' };
  composing = false;
  constructor(element: TextElementV4) { assertRichText(element); this.#originalText = element.text; this.element = structuredClone(element); this.value = element.text; this.typingStyle = structuredClone(element.defaultStyle); }
  select(selection: NativeTextSelection): void {
    const unchanged = selection.start === this.selection.start && selection.end === this.selection.end;
    this.selection = { ...selection };
    if (this.composing || unchanged) return;
    const boundaries = graphemeBoundaries(this.element.text), start = [...boundaries].reverse().find(index => index <= selection.start) ?? 0;
    this.typingStyle = inlineStyleAt(this.element, start);
  }
  input(value: string, selection: NativeTextSelection): void {
    this.value = value; this.selection = { ...selection };
    if (this.composing || value === this.element.text) return;
    const change = diffTextReplacement(this.element.text, value);
    this.element = replaceRichText(this.element, change, change.text, this.typingStyle).element;
  }
  startComposition(): void { this.composing = true; }
  endComposition(value: string, selection: NativeTextSelection): void { this.composing = false; this.input(value, selection); }
  style(patch: InlineStylePatch, scope: 'selection' | 'whole'): void {
    if (this.composing) throw new Error('请先完成输入法组词');
    if (scope === 'whole') { this.element = setRichTextWholeStyle(this.element, patch); this.typingStyle = { ...this.typingStyle, ...structuredClone(patch) }; return; }
    if (this.selection.start === this.selection.end) {
      // An empty selection changes future typing, never existing characters/defaults.
      const offset = [...graphemeBoundaries(this.element.text)].reverse().find(index => index <= this.selection.start) ?? 0;
      const result = applyRichTextStyle(this.element, { start: offset, end: offset }, { ...this.typingStyle, ...patch }); this.typingStyle = result.typingStyle; return;
    }
    const boundaries = graphemeBoundaries(this.element.text);
    const start = [...boundaries].reverse().find(index => index <= this.selection.start) ?? 0, end = boundaries.find(index => index >= this.selection.end) ?? this.element.text.length;
    const result = applyRichTextStyle(this.element, { start, end }, patch);
    this.element = result.element; this.typingStyle = result.typingStyle; this.selection = { ...this.selection, start, end };
  }
  commit(): TextElementV4 {
    if (this.composing) throw new Error('请先完成输入法组词');
    assertRichText(this.element); const result = structuredClone(this.element);
    // Styling, cancelled IME input and returning to the original text do not fill a slot.
    if (result.slot && result.text !== this.#originalText) result.slot.state = 'filled';
    return result;
  }
}
