import { afterEach, describe, expect, it } from 'vitest';
import { cachePagePreview, ownPreviewOutputs, PREVIEW_CACHE_LIMITS, previewCacheUsage, previewOutputUsage, retainPagePreviewCache } from '../../packages/view-poster/src/page-preview-cache.js';

const cleanup: (() => void)[] = [];
afterEach(() => { cleanup.splice(0).forEach(release => release()); retainPagePreviewCache()(); });
function owner() { const controller = new AbortController(), output = ownPreviewOutputs(controller.signal); cleanup.push(output.release); return { controller, output }; }

describe('shared preview output admission', () => {
  it('evicts cached images for live results and rejects a second live result that exceeds the same pixel budget', () => {
    cachePagePreview('old', 'resource', 0, 'old-data', 3_000_000);
    const first = owner(); first.output.retain('owned-data', 2_500_000);
    expect(previewCacheUsage().entries).toBe(0); expect(previewOutputUsage().outputPixels).toBe(2_500_000);
    cachePagePreview('fits', 'resource', 0, 'cache-data', 1_000_000);
    expect(previewOutputUsage().outputPixels).toBe(3_500_000);
    const second = owner(); expect(() => second.output.retain('too-large', 1_500_001)).toThrow('共享输出预算');
    expect(previewOutputUsage().ownedOutputPixels).toBe(2_500_000);
    second.output.retain('fits-exactly', 1_500_000); expect(previewOutputUsage().outputPixels).toBe(PREVIEW_CACHE_LIMITS.outputPixels);
    first.output.release(); second.controller.abort(); expect(previewOutputUsage().ownedOutputPixels).toBe(0);
  });
  it('counts exact UTF-16 output bytes and entries, then releases completed results on abort', () => {
    const first = owner(); expect(() => first.output.retain('x'.repeat(PREVIEW_CACHE_LIMITS.stringBytes / 2 + 1), 1)).toThrow('共享输出预算');
    for (let i = 0; i < PREVIEW_CACHE_LIMITS.entries; i++) first.output.retain(`image-${i}`, 1);
    expect(previewOutputUsage().ownedEntries).toBe(32); expect(() => first.output.retain('one-too-many', 1)).toThrow('共享输出预算');
    first.controller.abort(); first.output.release(); expect(previewOutputUsage()).toMatchObject({ entries: 0, stringBytes: 0, outputPixels: 0 });
    expect(() => first.output.retain('late', 1)).toThrow();
  });
  it('keeps live results accounted when the last thumbnail unmounts', () => {
    const unmount = retainPagePreviewCache(), first = owner(); cachePagePreview('cached', 'resource', 0, 'cached', 100);
    first.output.retain('live', 200); unmount();
    expect(previewCacheUsage().entries).toBe(0); expect(previewOutputUsage()).toMatchObject({ entries: 1, outputPixels: 200, stringBytes: 8 });
  });
});
