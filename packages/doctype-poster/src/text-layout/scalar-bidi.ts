/// <reference path="./vendor-types.d.ts" />
import bidiFactory from 'bidi-js';

export interface ScalarBidiEmbedding {
  levels: Uint8Array;
  paragraphs: { start: number; end: number; level: number }[];
}

// bidi-js 1.0.3 indexes its input with length/[i] throughout embeddingLevels.js,
// including bracket and NSM processing. Its character helpers accept full scalar
// strings, but indexing a JS string passes individual surrogate halves instead.
// Keep this audited adapter local: other bidi-js APIs retain their string types.
const embedScalars = bidiFactory().getEmbeddingLevels as unknown as
  (scalars: readonly string[], direction?: 'ltr' | 'rtl') => ScalarBidiEmbedding;

/** Resolve by Unicode scalar, then expose the original UTF-16 document offsets. */
export function scalarEmbeddingLevels(text: string, direction?: 'ltr' | 'rtl'): ScalarBidiEmbedding {
  if (!text.isWellFormed()) throw new TypeError('双向文字包含孤立 surrogate');
  const scalars = [...text], offsets = [0];
  for (const scalar of scalars) offsets.push(offsets[offsets.length - 1]! + scalar.length);
  const embedding = embedScalars(scalars, direction);
  if (embedding.levels.length !== scalars.length) throw new Error('双向文字引擎返回了无效长度');
  const levels = new Uint8Array(text.length);
  for (let i = 0; i < scalars.length; i++) levels.fill(embedding.levels[i]!, offsets[i], offsets[i + 1]);
  const paragraphs = embedding.paragraphs.map(paragraph => {
    if (!Number.isInteger(paragraph.start) || !Number.isInteger(paragraph.end) || paragraph.start < 0 || paragraph.end < paragraph.start || paragraph.end >= scalars.length) throw new Error('双向文字引擎返回了无效段落');
    return { start: offsets[paragraph.start]!, end: offsets[paragraph.end + 1]! - 1, level: paragraph.level };
  });
  return { levels, paragraphs };
}
