/** These budgets bound the cache's own strings and represented output pixels.
 * React/DOM may still retain an evicted image, and browser string, image and GPU
 * allocations are not measured here; this is not a total browser heap limit. */
export const PREVIEW_CACHE_LIMITS = Object.freeze({ entries: 32, stringBytes: 8 * 1024 * 1024, outputPixels: 4_000_000 });
type PreviewEntry = { resourceKey: string; readyVersion: number; data: string; outputPixels: number; stringBytes: number };
const previews = new Map<string, PreviewEntry>();
let stringBytes = 0, outputPixels = 0, consumers = 0;

export function previewCacheUsage() { return { entries: previews.size, stringBytes, outputPixels, consumers }; }
export function invalidatePagePreview(key: string): void {
  const entry = previews.get(key); if (!entry) return;
  previews.delete(key); stringBytes -= entry.stringBytes; outputPixels -= entry.outputPixels;
}
export function getCachedPagePreview(key: string, resourceKey: string, readyVersion: number): string | undefined {
  const entry = previews.get(key); if (!entry) return;
  if (entry.resourceKey !== resourceKey || entry.readyVersion !== readyVersion) { invalidatePagePreview(key); return; }
  previews.delete(key); previews.set(key, entry); return entry.data;
}
/** Only call after successful rendering. No scenes, byte arrays, leases or
 * canvases are retained. Count full keys as well as data URLs, without hashes. */
export function cachePagePreview(key: string, resourceKey: string, readyVersion: number, data: string, pixels: number): void {
  invalidatePagePreview(key);
  const bytes = 2 * (key.length + resourceKey.length + data.length);
  if (!Number.isSafeInteger(pixels) || pixels < 0 || pixels > PREVIEW_CACHE_LIMITS.outputPixels || bytes > PREVIEW_CACHE_LIMITS.stringBytes) return;
  while (previews.size >= PREVIEW_CACHE_LIMITS.entries || stringBytes + bytes > PREVIEW_CACHE_LIMITS.stringBytes || outputPixels + pixels > PREVIEW_CACHE_LIMITS.outputPixels) {
    invalidatePagePreview(previews.keys().next().value!);
  }
  previews.set(key, { resourceKey, readyVersion, data, outputPixels: pixels, stringBytes: bytes });
  stringBytes += bytes; outputPixels += pixels;
}
/** The last mounted preview releases all cache-owned string references. */
export function retainPagePreviewCache(): () => void {
  consumers++; let released = false;
  return () => {
    if (released) return; released = true;
    if (--consumers === 0) { previews.clear(); stringBytes = 0; outputPixels = 0; }
  };
}
