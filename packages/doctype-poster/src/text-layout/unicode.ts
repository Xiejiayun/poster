import { graphemeSegments } from 'unicode-segmenter/grapheme';

/** Fixed Unicode data: validation and editing never depend on the host's Intl version. */
export const UNICODE_SEGMENTATION_VERSION = 'unicode-segmenter/0.17.3;Unicode/17.0.0;UAX29/47';
export function graphemeBoundaries(text: string): readonly number[] {
  const result = [0];
  for (const { index, segment } of graphemeSegments(text)) result.push(index + segment.length);
  return Object.freeze(result);
}
