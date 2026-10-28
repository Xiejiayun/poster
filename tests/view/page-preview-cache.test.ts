import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PREVIEW_CACHE_LIMITS,
  cachePagePreview,
  getCachedPagePreview,
  invalidatePagePreview,
  previewCacheUsage,
  retainPagePreviewCache,
} from '../../packages/view-poster/src/page-preview-cache.js';

// String-only fixtures exercise retention; page-preview.test.ts verifies real raster output.
const dataUrl = 'data:image/webp;base64,UklGRg==';
const emptyUsage = { entries: 0, stringBytes: 0, outputPixels: 0, consumers: 0 };
const stringBytes = (...values: string[]) => 2 * values.reduce((total, value) => total + value.length, 0);

describe('bounded successful page preview cache', () => {
  const releases: (() => void)[] = [];
  const retain = () => { const release = retainPagePreviewCache(); releases.push(release); return release; };

  beforeEach(() => { expect(previewCacheUsage()).toEqual(emptyUsage); retain(); });
  afterEach(() => {
    for (const release of releases.splice(0)) release();
    expect(previewCacheUsage()).toEqual(emptyUsage);
  });

  it('exposes separate entry, retained-string and output-pixel limits', () => {
    expect(PREVIEW_CACHE_LIMITS).toEqual({ entries: 32, stringBytes: 8 * 1024 * 1024, outputPixels: 4_000_000 });
    expect(previewCacheUsage()).toEqual({ ...emptyUsage, consumers: 1 });
  });

  it('returns the exact successful value and accounts for all UTF-16 string code units', () => {
    const key = 'page-海报-🖼', resourceKey = 'resources-字体-😀', data = `${dataUrl}图`;
    cachePagePreview(key, resourceKey, 7, data, 160 * 100);
    expect(getCachedPagePreview(key, resourceKey, 7)).toBe(data);
    expect(previewCacheUsage()).toEqual({ entries: 1, stringBytes: stringBytes(key, resourceKey, data), outputPixels: 16_000, consumers: 1 });
    const beforeMiss = previewCacheUsage();
    expect(getCachedPagePreview('missing', resourceKey, 7)).toBeUndefined();
    expect(previewCacheUsage()).toEqual(beforeMiss);
  });

  it('retains the entry limit exactly and evicts the least recently used entry after a hit', () => {
    const keyFor = (index: number) => `page-${index.toString().padStart(2, '0')}`;
    for (let index = 0; index < PREVIEW_CACHE_LIMITS.entries; index++) cachePagePreview(keyFor(index), 'resource', 1, dataUrl, 1);
    const fullUsage = { entries: 32, stringBytes: 32 * stringBytes(keyFor(0), 'resource', dataUrl), outputPixels: 32, consumers: 1 };
    expect(previewCacheUsage()).toEqual(fullUsage);
    expect(getCachedPagePreview(keyFor(0), 'resource', 1)).toBe(dataUrl);

    cachePagePreview(keyFor(32), 'resource', 1, dataUrl, 1);
    expect(getCachedPagePreview(keyFor(1), 'resource', 1)).toBeUndefined();
    expect(getCachedPagePreview(keyFor(0), 'resource', 1)).toBe(dataUrl);
    for (let index = 2; index <= 32; index++) expect(getCachedPagePreview(keyFor(index), 'resource', 1)).toBe(dataUrl);
    expect(previewCacheUsage()).toEqual(fullUsage);
  });

  it.each(['key', 'resourceKey', 'data'] as const)('counts the complete %s toward the shared string budget', field => {
    const entry = { key: 'large-page', resourceKey: 'resource', data: dataUrl };
    const otherCharacters = Object.entries(entry).reduce((total, [name, value]) => total + (name === field ? 0 : value.length), 0);
    const fieldLength = PREVIEW_CACHE_LIMITS.stringBytes / 2 - otherCharacters;
    entry[field] += 'A'.repeat(fieldLength - entry[field].length);
    cachePagePreview(entry.key, entry.resourceKey, 1, entry.data, 1);
    expect(getCachedPagePreview(entry.key, entry.resourceKey, 1)).toBe(entry.data);
    expect(previewCacheUsage()).toEqual({ entries: 1, stringBytes: PREVIEW_CACHE_LIMITS.stringBytes, outputPixels: 1, consumers: 1 });

    cachePagePreview('small-page', 'small-resource', 1, dataUrl, 1);
    expect(getCachedPagePreview(entry.key, entry.resourceKey, 1)).toBeUndefined();
    expect(getCachedPagePreview('small-page', 'small-resource', 1)).toBe(dataUrl);
    expect(previewCacheUsage()).toEqual({ entries: 1, stringBytes: stringBytes('small-page', 'small-resource', dataUrl), outputPixels: 1, consumers: 1 });
  });

  it('evicts enough old entries to fit the independent output-pixel budget', () => {
    cachePagePreview('a', 'r', 1, dataUrl, 1_000_000);
    cachePagePreview('b', 'r', 1, dataUrl, 1_000_000);
    cachePagePreview('c', 'r', 1, dataUrl, 2_000_000);
    expect(previewCacheUsage()).toEqual({ entries: 3, stringBytes: 3 * stringBytes('a', 'r', dataUrl), outputPixels: PREVIEW_CACHE_LIMITS.outputPixels, consumers: 1 });
    expect(getCachedPagePreview('a', 'r', 1)).toBe(dataUrl);

    cachePagePreview('d', 'r', 1, dataUrl, 2_000_000);
    expect(getCachedPagePreview('b', 'r', 1)).toBeUndefined();
    expect(getCachedPagePreview('c', 'r', 1)).toBeUndefined();
    expect(getCachedPagePreview('a', 'r', 1)).toBe(dataUrl);
    expect(getCachedPagePreview('d', 'r', 1)).toBe(dataUrl);
    expect(previewCacheUsage()).toEqual({ entries: 2, stringBytes: 2 * stringBytes('a', 'r', dataUrl), outputPixels: 3_000_000, consumers: 1 });
  });

  it('replaces an existing value without double charging its strings or pixels', () => {
    cachePagePreview('page', 'old', 1, dataUrl, 1_000);
    cachePagePreview('other', 'r', 1, dataUrl, 100);
    const replacement = `${dataUrl}AAAA`;
    cachePagePreview('page', 'new-resource', 2, replacement, 2_000);
    expect(getCachedPagePreview('page', 'new-resource', 2)).toBe(replacement);
    expect(getCachedPagePreview('other', 'r', 1)).toBe(dataUrl);
    expect(previewCacheUsage()).toEqual({
      entries: 2,
      stringBytes: stringBytes('page', 'new-resource', replacement) + stringBytes('other', 'r', dataUrl),
      outputPixels: 2_100,
      consumers: 1,
    });
  });

  it('removes the old replacement charge before eviction and makes the replacement most recent', () => {
    cachePagePreview('a', 'r', 1, dataUrl, 1_000_000);
    cachePagePreview('b', 'r', 1, dataUrl, 1_000_000);
    cachePagePreview('c', 'r', 1, dataUrl, 2_000_000);
    cachePagePreview('a', 'r', 2, dataUrl, 1_000_000);
    expect(previewCacheUsage()).toEqual({ entries: 3, stringBytes: 3 * stringBytes('a', 'r', dataUrl), outputPixels: 4_000_000, consumers: 1 });

    cachePagePreview('d', 'r', 1, dataUrl, 1_000_000);
    expect(getCachedPagePreview('b', 'r', 1)).toBeUndefined();
    expect(getCachedPagePreview('a', 'r', 2)).toBe(dataUrl);
    expect(getCachedPagePreview('c', 'r', 1)).toBe(dataUrl);
    expect(getCachedPagePreview('d', 'r', 1)).toBe(dataUrl);
    expect(previewCacheUsage()).toEqual({ entries: 3, stringBytes: 3 * stringBytes('a', 'r', dataUrl), outputPixels: 4_000_000, consumers: 1 });
  });

  it.each(['key', 'resourceKey', 'data', 'outputPixels'] as const)('skips an oversized %s without evicting unrelated successful entries', field => {
    cachePagePreview('kept', 'resource', 1, dataUrl, 12);
    const before = previewCacheUsage(), entry = { key: 'large', resourceKey: 'r', data: dataUrl, outputPixels: 1 };
    if (field === 'outputPixels') entry.outputPixels = PREVIEW_CACHE_LIMITS.outputPixels + 1;
    else entry[field] += 'A'.repeat(PREVIEW_CACHE_LIMITS.stringBytes / 2);

    expect(() => cachePagePreview(entry.key, entry.resourceKey, 1, entry.data, entry.outputPixels)).not.toThrow();
    expect(getCachedPagePreview(entry.key, entry.resourceKey, 1)).toBeUndefined();
    expect(getCachedPagePreview('kept', 'resource', 1)).toBe(dataUrl);
    expect(previewCacheUsage()).toEqual(before);
  });

  it.each(['data', 'outputPixels'] as const)('removes an old same-key value when its %s replacement cannot be retained', field => {
    cachePagePreview('page', 'resource', 1, dataUrl, 100);
    cachePagePreview('kept', 'resource', 1, dataUrl, 12);
    const data = field === 'data' ? dataUrl + 'A'.repeat(PREVIEW_CACHE_LIMITS.stringBytes / 2) : dataUrl;
    const pixels = field === 'outputPixels' ? PREVIEW_CACHE_LIMITS.outputPixels + 1 : 100;
    cachePagePreview('page', 'resource', 2, data, pixels);
    expect(getCachedPagePreview('page', 'resource', 1)).toBeUndefined();
    expect(getCachedPagePreview('page', 'resource', 2)).toBeUndefined();
    expect(getCachedPagePreview('kept', 'resource', 1)).toBe(dataUrl);
    expect(previewCacheUsage()).toEqual({ entries: 1, stringBytes: stringBytes('kept', 'resource', dataUrl), outputPixels: 12, consumers: 1 });
  });

  it.each(['resourceKey', 'readyVersion'] as const)('deletes a stale entry and its charges when %s no longer matches', field => {
    cachePagePreview('page', 'resource', 3, dataUrl, 100);
    cachePagePreview('kept', 'resource', 3, dataUrl, 12);
    const resourceKey = field === 'resourceKey' ? 'changed-resource' : 'resource';
    const readyVersion = field === 'readyVersion' ? 4 : 3;
    expect(getCachedPagePreview('page', resourceKey, readyVersion)).toBeUndefined();
    expect(getCachedPagePreview('page', 'resource', 3)).toBeUndefined();
    expect(getCachedPagePreview('kept', 'resource', 3)).toBe(dataUrl);
    expect(previewCacheUsage()).toEqual({ entries: 1, stringBytes: stringBytes('kept', 'resource', dataUrl), outputPixels: 12, consumers: 1 });

    cachePagePreview('page', resourceKey, readyVersion, dataUrl, 100);
    expect(getCachedPagePreview('page', resourceKey, readyVersion)).toBe(dataUrl);
    expect(previewCacheUsage()).toEqual({
      entries: 2,
      stringBytes: stringBytes('kept', 'resource', dataUrl) + stringBytes('page', resourceKey, dataUrl),
      outputPixels: 112,
      consumers: 1,
    });
  });

  it('invalidates only the requested page and releases its charges exactly once', () => {
    cachePagePreview('page', 'resource', 1, dataUrl, 100);
    cachePagePreview('kept', 'resource', 1, dataUrl, 12);
    invalidatePagePreview('page'); invalidatePagePreview('page'); invalidatePagePreview('missing');
    expect(getCachedPagePreview('page', 'resource', 1)).toBeUndefined();
    expect(getCachedPagePreview('kept', 'resource', 1)).toBe(dataUrl);
    expect(previewCacheUsage()).toEqual({ entries: 1, stringBytes: stringBytes('kept', 'resource', dataUrl), outputPixels: 12, consumers: 1 });
    invalidatePagePreview('kept');
    expect(previewCacheUsage()).toEqual({ ...emptyUsage, consumers: 1 });
  });

  it('shares entries until the last consumer releases and starts the next lifetime empty', () => {
    const releaseFirst = releases[0], releaseSecond = retain();
    cachePagePreview('page', 'resource', 1, dataUrl, 100);
    expect(previewCacheUsage().consumers).toBe(2);
    releaseFirst(); releaseFirst();
    expect(getCachedPagePreview('page', 'resource', 1)).toBe(dataUrl);
    expect(previewCacheUsage()).toEqual({ entries: 1, stringBytes: stringBytes('page', 'resource', dataUrl), outputPixels: 100, consumers: 1 });
    releaseSecond(); releaseSecond();
    expect(previewCacheUsage()).toEqual(emptyUsage);

    retain();
    expect(getCachedPagePreview('page', 'resource', 1)).toBeUndefined();
    expect(previewCacheUsage()).toEqual({ ...emptyUsage, consumers: 1 });
    cachePagePreview('new-page', 'resource', 1, dataUrl, 10);
    expect(getCachedPagePreview('new-page', 'resource', 1)).toBe(dataUrl);
    expect(previewCacheUsage()).toEqual({ entries: 1, stringBytes: stringBytes('new-page', 'resource', dataUrl), outputPixels: 10, consumers: 1 });
  });
});
