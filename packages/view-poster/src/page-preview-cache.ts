/** These budgets bound the cache's own strings and represented output pixels.
 * React/DOM may still retain an evicted image, and browser string, image and GPU
 * allocations are not measured here; this is not a total browser heap limit. */
export const PREVIEW_CACHE_LIMITS = Object.freeze({ entries: 32, stringBytes: 8 * 1024 * 1024, outputPixels: 4_000_000 });
type PreviewEntry = { resourceKey: string; readyVersion: number; data: string; outputPixels: number; stringBytes: number };
const previews = new Map<string, PreviewEntry>();
let stringBytes = 0, outputPixels = 0, consumers = 0;
let ownedEntries = 0, ownedStringBytes = 0, ownedOutputPixels = 0;

export function previewCacheUsage() { return { entries: previews.size, stringBytes, outputPixels, consumers }; }
/** Cache and live operation results share one output budget; this is not browser heap accounting. */
export function previewOutputUsage() {
  return { entries: previews.size + ownedEntries, stringBytes: stringBytes + ownedStringBytes, outputPixels: outputPixels + ownedOutputPixels,
    ownedEntries, ownedStringBytes, ownedOutputPixels };
}
function makeRoom(entries: number, bytes: number, pixels: number): boolean {
  const fits = () => previews.size + ownedEntries + entries <= PREVIEW_CACHE_LIMITS.entries
    && stringBytes + ownedStringBytes + bytes <= PREVIEW_CACHE_LIMITS.stringBytes
    && outputPixels + ownedOutputPixels + pixels <= PREVIEW_CACHE_LIMITS.outputPixels;
  while (!fits() && previews.size) invalidatePagePreview(previews.keys().next().value!);
  return fits();
}
/** The owner must release when hiding/replacing its images. Aborting also releases completed results. */
export function ownPreviewOutputs(signal: AbortSignal): { retain(data: string, pixels: number): void; release(): void } {
  let entries = 0, bytes = 0, pixels = 0, released = false;
  const release = () => {
    if (released) return; released = true;
    ownedEntries -= entries; ownedStringBytes -= bytes; ownedOutputPixels -= pixels;
    signal.removeEventListener('abort', release);
  };
  signal.addEventListener('abort', release, { once: true });
  if (signal.aborted) release();
  return { release, retain(data, count) {
    if (released || signal.aborted) throw signal.reason ?? new DOMException('已取消', 'AbortError');
    const size = data.length * 2;
    if (!Number.isSafeInteger(count) || count < 0 || !makeRoom(1, size, count)) throw new RangeError('预览图片超过共享输出预算，请关闭其他预览或减少当前预览页数。');
    entries++; bytes += size; pixels += count; ownedEntries++; ownedStringBytes += size; ownedOutputPixels += count;
  } };
}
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
  if (!makeRoom(1, bytes, pixels)) return;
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
