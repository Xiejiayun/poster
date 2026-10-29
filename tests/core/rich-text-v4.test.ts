import { describe, expect, it } from 'vitest';
import { clonePoster } from '../../packages/doctype-poster/src/model.js';
import { applyRichTextStyle, applyTextStyleSpans, assertRichText, captureTextStyleSpans, diffTextReplacement, inlineStyleAt, minimumTextFontSize, normalizeTextRuns, replaceRichText, scaleRichTextMetrics, setRichTextDefaultStyle, setRichTextWholeStyle } from '../../packages/doctype-poster/src/rich-text.js';
import { graphemeBoundaries, UNICODE_SEGMENTATION_VERSION } from '../../packages/doctype-poster/src/text-layout/unicode.js';
import { blackStyle, redStyle, richText } from './v4-test-support.js';

describe('v4 grapheme-safe canonical rich text', () => {
  it('pins Unicode and rejects splits inside combining, emoji, flag and CRLF graphemes', () => {
    expect(UNICODE_SEGMENTATION_VERSION).toContain('Unicode/17.0.0');
    for (const text of ['e\u0301', '👩🏽‍🚀', '🇨🇳', '\r\n', 'क्‍ष']) {
      expect(graphemeBoundaries(text)).toEqual([0, text.length]);
      const element = richText(text);
      expect(() => applyRichTextStyle(element, { start: 0, end: 1 }, { fill: '#cc0000' })).toThrow(/grapheme/);
      expect(() => replaceRichText(element, { start: 1, end: text.length }, '')).toThrow(/grapheme/);
    }
    for (const text of ['\ud800', '\udc00', 'a\ud800b']) expect(() => assertRichText(richText(text))).toThrow(/surrogate/);
  });
  it('requires complete canonical runs and normalizes only adjacent equal styles', () => {
    const element = richText('AB');
    element.runs = [{ start: 0, end: 1, style: blackStyle }, { start: 1, end: 2, style: { ...blackStyle } }];
    expect(() => assertRichText(element)).toThrow(/合并/);
    expect(normalizeTextRuns(element.text, element.runs)).toEqual([{ start: 0, end: 2, style: blackStyle }]);
    element.runs[1]!.start = 2; expect(() => normalizeTextRuns(element.text, element.runs)).toThrow(/连续/);
  });
  it('preserves mixed styles through replacement and merges the resulting adjacent runs', () => {
    const source = applyRichTextStyle(richText(), { start: 1, end: 3 }, { fill: redStyle.fill }).element, before = clonePoster(source);
    const result = replaceRichText(source, { start: 2, end: 4 }, 'XY');
    expect(result.element.text).toBe('ABXY');
    expect(result.element.runs).toEqual([{ start: 0, end: 1, style: blackStyle }, { start: 1, end: 4, style: redStyle }]);
    expect(result.selection).toEqual({ start: 2, end: 4 }); expect(source).toEqual(before);
    expect(inlineStyleAt(source, 1, 'before')).toEqual(blackStyle); expect(inlineStyleAt(source, 1, 'after')).toEqual(redStyle);
  });
  it('resegments insertions and assigns merged graphemes to their starting scalar', () => {
    const merged = replaceRichText(richText('e'), { start: 1, end: 1 }, '\u0301', redStyle);
    expect(merged.element.text).toBe('e\u0301'); expect(merged.element.runs).toEqual([{ start: 0, end: 2, style: blackStyle }]);
    expect(merged.selection).toEqual({ start: 0, end: 2 });
    const leading = replaceRichText(richText('\u0301'), { start: 0, end: 0 }, 'e', redStyle);
    expect(leading.element.runs).toEqual([{ start: 0, end: 2, style: redStyle }]);
    const diff = diffTextReplacement('eX', 'e\u0301X'); expect(diff).toEqual({ start: 0, end: 1, text: 'e\u0301' });
    expect(replaceRichText(richText('eX'), diff, diff.text).element.text).toBe('e\u0301X');
  });
  it('keeps collapsed selection styling in typing state and handles empty text defaults', () => {
    const source = richText(), result = applyRichTextStyle(source, { start: 2, end: 2 }, { underline: true });
    expect(result.element).toEqual(source); expect(result.typingStyle.underline).toBe(true);
    const empty = applyRichTextStyle(richText(''), { start: 0, end: 0 }, { fontSize: 40 }).element;
    expect(empty.defaultStyle.fontSize).toBe(40); expect(empty.runs).toEqual([]);
    expect(replaceRichText(source, { start: 0, end: 4 }, '', redStyle).element.defaultStyle).toEqual(redStyle);
  });
  it('distinguishes default, range, whole-frame and mixed clipboard styles', () => {
    const source = richText();
    const defaults = setRichTextDefaultStyle(source, { fontSize: 32 });
    expect(defaults.defaultStyle.fontSize).toBe(32); expect(defaults.runs[0]!.style.fontSize).toBe(24);
    const whole = setRichTextWholeStyle(source, { underline: true });
    expect(whole.defaultStyle.underline).toBe(true); expect(whole.runs[0]!.style.underline).toBe(true);
    const mixed = applyRichTextStyle(source, { start: 2, end: 4 }, { fill: redStyle.fill }).element;
    const spans = captureTextStyleSpans(mixed, { start: 0, end: 4 });
    expect(spans.map(span => span.graphemeCount)).toEqual([2, 2]);
    expect(applyTextStyleSpans(richText('中文测试'), { start: 0, end: 4 }, spans).element.runs.map(run => run.style.fill)).toEqual([blackStyle.fill, redStyle.fill]);
    expect(() => applyTextStyleSpans(richText('XYZ'), { start: 0, end: 3 }, spans)).toThrow(/数量不匹配/);
    expect(applyTextStyleSpans(richText('XYZ'), { start: 0, end: 3 }, [spans[1]!]).element.runs).toEqual([{ start: 0, end: 3, style: redStyle }]);
  });
  it('scales typography, arc geometry and effects together and enforces metric limits', () => {
    const source = richText(); source.flow = { kind: 'arc', center: [100, 50], radius: 40, startAngle: 0, sweepAngle: Math.PI };
    source.outline = { color: '#ffffff', width: 2 }; source.background = { color: '#ffffff', padding: 4, cornerRadius: 8 };
    const scaled = scaleRichTextMetrics(source, 2);
    expect([scaled.width, scaled.height, minimumTextFontSize(scaled)]).toEqual([600, 200, 48]);
    expect(scaled.flow).toEqual({ ...source.flow, center: [200, 100], radius: 80 });
    expect(scaled.outline?.width).toBe(4); expect(scaled.background?.padding).toBe(8);
    expect(() => scaleRichTextMetrics(source, 100)).toThrow();
  });
});
