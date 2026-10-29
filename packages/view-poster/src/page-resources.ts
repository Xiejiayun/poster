import { BUILTIN_FONTS, type ImageElement, type LocalAssetBytes, type PosterDraftScene, type TextLayout } from '@unidocs/doctype-poster';
import { preparePageFonts, visiblePageElements } from './font-resources.js';
import { prepareV4TextResources } from './v4-text-resources.js';
import { validateImageHeader } from './image-header.js';

/** Application-owned accounting: decoded/adjusted image pixels, reserved work,
 * adjustment ImageData, explicit upload/export/preview output canvases, and owned
 * compressed-byte snapshots. Browser decoder buffers, GPU copies, font memory
 * and Konva's internal stage/layer/export canvases are outside these counters;
 * these limits are not a bound on total browser heap or all live canvases. */
export const RESOURCE_LIMITS = Object.freeze({ imagePixels: 64_000_000, scratchPixels: 16_000_000, sourceBytes: 24 * 1024 * 1024, decodeConcurrency: 2 });
export class ResourceBudgetError extends Error { override name = 'ResourceBudgetError'; }
export const isResourceBudgetError = (error: unknown): error is ResourceBudgetError => error instanceof ResourceBudgetError;
export interface ResourceOptions { signal?: AbortSignal; priority?: 'interactive' | 'export' | 'preview' }
export interface PageResourceLease {
  readonly key: string;
  readonly pageId: string;
  readonly images: ReadonlyMap<string, HTMLImageElement>;
  readonly imageSources: ReadonlyMap<string, { source: HTMLImageElement | HTMLCanvasElement; variantKey: string }>;
  readonly visibleElementIds: ReadonlySet<string>;
  readonly fontIds: ReadonlySet<string>;
  readonly readyVersion: number;
  readonly textLayouts: ReadonlyMap<string, TextLayout>;
  release(): void;
}
type Source = { token: number; bytes: Uint8Array; refs: number; used: number };
type Entry = { key: string; source: Source; refs: number; used: number; pixels: number; controller: AbortController; value?: HTMLImageElement | HTMLCanvasElement; promise: Promise<HTMLImageElement | HTMLCanvasElement> };
const sources = new Set<Source>(), entries = new Map<string, Entry>();
let token = 0, tick = 0, retainedPixels = 0, reservedPixels = 0, scratchPixels = 0, sourceBytes = 0, activeDecodes = 0;
export function resourceUsage() { return { retainedPixels, reservedPixels, scratchPixels, sourceBytes, activeDecodes, queuedDecodes: decodeQueue.length, entries: entries.size, pinnedEntries: [...entries.values()].filter(entry => entry.refs > 0).length }; }
export function throwIfAborted(signal?: AbortSignal): void { if (signal?.aborted) throw signal.reason ?? new DOMException('已取消', 'AbortError'); }
function waitFor<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('已取消', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
function dispose(entry: Entry): void {
  if (!entry.value || entry.refs) return;
  entries.delete(entry.key); retainedPixels -= entry.pixels; entry.source.refs--;
  if (entry.value instanceof HTMLCanvasElement) { entry.value.width = 0; entry.value.height = 0; }
  else entry.value.src = '';
}
function evictPixels(needed: number): void {
  for (const entry of [...entries.values()].filter(entry => !entry.refs && entry.value).sort((a, b) => a.used - b.used)) {
    if (retainedPixels + reservedPixels + needed <= RESOURCE_LIMITS.imagePixels) break;
    dispose(entry);
  }
  if (retainedPixels + reservedPixels + needed > RESOURCE_LIMITS.imagePixels) throw new ResourceBudgetError('图片资源超过 6400 万像素预算，请减少当前页面图片或降低图片尺寸');
}
/** Test/debug cleanup evicts only resources no caller is using. */
export function releaseUnusedPageResources(): void {
  for (const entry of [...entries.values()]) dispose(entry);
  for (const source of sources) if (!source.refs) { sources.delete(source); sourceBytes -= source.bytes.length; }
}
function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  const a = new DataView(left.buffer, left.byteOffset, left.length), b = new DataView(right.buffer, right.byteOffset, right.length);
  let at = 0;
  for (; at + 4 <= left.length; at += 4) if (a.getUint32(at) !== b.getUint32(at)) return false;
  for (; at < left.length; at++) if (left[at] !== right[at]) return false;
  return true;
}
function sourceFor(bytes: Uint8Array): Source {
  for (const source of sources) if (equalBytes(source.bytes, bytes)) { source.used = ++tick; return source; }
  for (const entry of [...entries.values()].filter(entry => !entry.refs).sort((a, b) => a.used - b.used)) {
    if (sourceBytes + bytes.length <= RESOURCE_LIMITS.sourceBytes) break;
    dispose(entry);
  }
  for (const source of [...sources].filter(source => !source.refs).sort((a, b) => a.used - b.used)) {
    if (sourceBytes + bytes.length <= RESOURCE_LIMITS.sourceBytes) break;
    sources.delete(source); sourceBytes -= source.bytes.length;
  }
  if (sourceBytes + bytes.length > RESOURCE_LIMITS.sourceBytes) throw new ResourceBudgetError('图片原始字节缓存超过 24 MiB，请释放其他页面预览后重试');
  const source = { token: ++token, bytes: Uint8Array.from(bytes), refs: 0, used: ++tick }; sources.add(source); sourceBytes += bytes.length; return source;
}
export function normalizedAdjustments(value?: ImageElement['adjustments']): [number, number, number, boolean] {
  return [value?.brightness ?? 0, value?.contrast ?? 0, value?.saturation ?? 0, value?.grayscale ?? false];
}
function describePage(scene: PosterDraftScene, bytes: LocalAssetBytes, pageId: string) {
  const parts: unknown[] = [], images: { id: string; assetId: string; source: Source; asset: PosterDraftScene['assets'][string]; adjustment: ReturnType<typeof normalizedAdjustments> }[] = [];
  const pinnedSources = new Set<Source>(), assetSources = new Map<string, Source>();
  try {
    for (const { id, element } of visiblePageElements(scene, pageId)) {
      if (element.type === 'image' && element.assetId) {
        const asset = scene.assets[element.assetId], content = bytes[element.assetId];
        if (!asset || !content || content.byteLength !== asset.byteLength) throw new Error(`图片素材缺失：${element.assetId}`);
        let source = assetSources.get(element.assetId);
        if (!source) { source = sourceFor(content); assetSources.set(element.assetId, source); }
        const adjustment = normalizedAdjustments(element.adjustments);
        if (!pinnedSources.has(source)) { pinnedSources.add(source); source.refs++; }
        parts.push(['image', id, element.assetId, asset.mediaType, asset.width, asset.height, asset.byteLength, source.token, adjustment]);
        images.push({ id, assetId: element.assetId, source, asset, adjustment });
      } else if (element.type === 'text' && 'defaultStyle' in element) {
        parts.push(['v4-text', id, element, scene.fonts]);
        if (scene.schemaVersion === 4) for (const fontId of new Set([element.defaultStyle.fontId, ...element.runs.map(run => run.style.fontId)])) {
          const font = scene.fonts[fontId];
          if (font?.kind !== 'user') continue;
          const content = bytes[font.sourceId], metadata = scene.fontSources[font.sourceId];
          if (!content || !metadata || content.byteLength !== metadata.byteLength) throw new Error('字体原始字节缺失：' + font.sourceId);
          const source = sourceFor(content);
          if (!pinnedSources.has(source)) { pinnedSources.add(source); source.refs++; }
          parts.push(['font-source', font.sourceId, metadata, source.token]);
        }
      } else if (element.type === 'text') parts.push(['font', element.fontId, BUILTIN_FONTS[element.fontId].digest, [...new Set(element.text)].sort().join('')]);
      else if (element.type === 'image') parts.push(['placeholder', 'noto-regular', BUILTIN_FONTS['noto-regular'].digest]);
    }
    return { key: JSON.stringify(parts), images, pinnedSources };
  } catch (error) { for (const source of pinnedSources) source.refs--; throw error; }
}
/** Exact owned byte snapshots detect equal-content replacements and in-place mutation. */
export function pageResourceKey(scene: PosterDraftScene, bytes: LocalAssetBytes, pageId: string): string {
  const description = describePage(scene, bytes, pageId);
  for (const source of description.pinnedSources) source.refs--;
  return description.key;
}

type DecodeJob = { priority: number; signal?: AbortSignal; run(): void; reject(reason: unknown): void; onAbort(): void };
const decodeQueue: DecodeJob[] = [];
function drainDecodes(): void {
  while (activeDecodes < RESOURCE_LIMITS.decodeConcurrency && decodeQueue.length) {
    decodeQueue.sort((a, b) => a.priority - b.priority);
    const job = decodeQueue.shift()!; job.signal?.removeEventListener('abort', job.onAbort); job.run();
  }
}
export function withImageDecode<T>(work: () => Promise<T>, options: ResourceOptions = {}): Promise<T> {
  throwIfAborted(options.signal);
  return new Promise<T>((resolve, reject) => {
    const job: DecodeJob = { priority: options.priority === 'preview' ? 2 : options.priority === 'export' ? 1 : 0, signal: options.signal, reject,
      onAbort() { const at = decodeQueue.indexOf(job); if (at >= 0) decodeQueue.splice(at, 1); reject(options.signal?.reason ?? new DOMException('已取消', 'AbortError')); },
      run() { activeDecodes++; void Promise.resolve().then(work).then(resolve, reject).finally(() => { activeDecodes--; drainDecodes(); }); } };
    decodeQueue.push(job); options.signal?.addEventListener('abort', job.onAbort, { once: true }); drainDecodes();
  });
}
export function reserveImagePixels(pixels: number): () => void {
  if (!Number.isSafeInteger(pixels) || pixels < 0) throw new Error('图片像素预算无效');
  evictPixels(pixels); reservedPixels += pixels; let released = false;
  return () => { if (!released) { released = true; reservedPixels -= pixels; } };
}
export function reserveScratchPixels(pixels: number): () => void {
  if (!Number.isSafeInteger(pixels) || pixels < 0) throw new Error('临时像素预算无效');
  if (scratchPixels + pixels > RESOURCE_LIMITS.scratchPixels) throw new ResourceBudgetError('临时画布超过 1600 万像素预算，请稍候或降低导出尺寸');
  scratchPixels += pixels; let released = false;
  return () => { if (!released) { released = true; scratchPixels -= pixels; } };
}
function acquireEntry(key: string, source: Source, pixels: number, work: (signal: AbortSignal) => Promise<HTMLImageElement | HTMLCanvasElement>): Entry {
  let entry = entries.get(key);
  if (entry?.controller.signal.aborted) entry = undefined;
  if (!entry) {
    const releaseReservation = reserveImagePixels(pixels); source.refs++;
    entry = { key, source, refs: 0, used: ++tick, pixels, controller: new AbortController(), promise: Promise.resolve(null!) };
    const created = entry; entries.set(key, entry);
    created.promise = Promise.resolve().then(() => { throwIfAborted(created.controller.signal); return work(created.controller.signal); }).then(value => {
      if (created.controller.signal.aborted) {
        if (value instanceof HTMLCanvasElement) { value.width = 0; value.height = 0; } else value.src = '';
        if (entries.get(key) === created) entries.delete(key); source.refs--; throwIfAborted(created.controller.signal);
      }
      created.value = value; retainedPixels += pixels; return value;
    }, error => {
      if (entries.get(key) === created) entries.delete(key); source.refs--; throw error;
    }).finally(releaseReservation);
  }
  entry.refs++; entry.used = ++tick; return entry;
}
function releaseEntry(entry: Entry): void { entry.refs--; entry.used = ++tick; if (!entry.refs && !entry.value) entry.controller.abort(); }
export function adjustPixels(data: Uint8ClampedArray, adjustments: NonNullable<ImageElement['adjustments']>): void {
  const saturation = adjustments.grayscale ? 0 : 1 + adjustments.saturation;
  const contrast = (1 + adjustments.contrast / 100) ** 2, brightness = adjustments.brightness * 255;
  for (let index = 0; index < data.length; index += 4) {
    const gray = .2126 * data[index] + .7152 * data[index + 1] + .0722 * data[index + 2];
    for (let channel = 0; channel < 3; channel++) data[index + channel] = ((gray + (data[index + channel] - gray) * saturation) - 127.5) * contrast + 127.5 + brightness;
  }
}
async function decodeSource(source: Source, mediaType: string, width: number, height: number, options: ResourceOptions): Promise<HTMLImageElement> {
  return withImageDecode(async () => {
    validateImageHeader(source.bytes, mediaType, { width, height }); throwIfAborted(options.signal);
    const url = URL.createObjectURL(new Blob([Uint8Array.from(source.bytes)], { type: mediaType })), image = new Image();
    const cancel = () => { image.src = ''; };
    options.signal?.addEventListener('abort', cancel, { once: true });
    try { image.src = url; await image.decode(); throwIfAborted(options.signal); if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error('图片尺寸不匹配'); return image; }
    catch (error) { image.src = ''; throw error; } finally { options.signal?.removeEventListener('abort', cancel); URL.revokeObjectURL(url); }
  }, options);
}
export async function acquirePageResources(scene: PosterDraftScene, bytes: LocalAssetBytes, pageId: string, options: ResourceOptions = {}): Promise<PageResourceLease> {
  throwIfAborted(options.signal);
  const description = describePage(scene, bytes, pageId), held = new Set<Entry>(), pinnedSources = description.pinnedSources;
  const images = new Map<string, HTMLImageElement>(), imageSources = new Map<string, { source: HTMLImageElement | HTMLCanvasElement; variantKey: string }>();
  let released = false;
  let textLease: Awaited<ReturnType<typeof prepareV4TextResources>> | undefined;
  const release = () => { if (released) return; released = true; textLease?.release(); for (const entry of held) releaseEntry(entry); for (const source of pinnedSources) source.refs--; };
  const hold = (key: string, source: Source, pixels: number, work: (signal: AbortSignal) => Promise<HTMLImageElement | HTMLCanvasElement>) => {
    const existing = entries.get(key); if (existing && held.has(existing)) return existing;
    const entry = acquireEntry(key, source, pixels, work); held.add(entry); return entry;
  };
  try {
    const fonts = scene.schemaVersion === 4 ? (textLease = await prepareV4TextResources(scene, bytes, pageId, options)) : await preparePageFonts(scene, pageId, options); throwIfAborted(options.signal);
    for (const { id, assetId, source, asset, adjustment } of description.images) {
      throwIfAborted(options.signal);
      const originalKey = JSON.stringify([source.token, asset.mediaType, asset.width, asset.height]), pixels = asset.width * asset.height;
      // Shared work is independent of one caller's cancellation; the caller checks again before accepting its lease.
      const original = hold(originalKey, source, pixels, signal => decodeSource(source, asset.mediaType, asset.width, asset.height, { priority: options.priority, signal }));
      const image = await waitFor(original.promise, options.signal) as HTMLImageElement; throwIfAborted(options.signal); images.set(assetId, image);
      if (!adjustment.some(Boolean)) imageSources.set(id, { source: image, variantKey: originalKey });
      else {
        const adjusted = hold(`${originalKey}:${JSON.stringify(adjustment)}`, source, pixels, async () => {
          const releaseScratch = reserveScratchPixels(pixels), canvas = document.createElement('canvas');
          try {
            canvas.width = asset.width; canvas.height = asset.height;
            const context = canvas.getContext('2d', { colorSpace: 'srgb' }); if (!context) throw new Error('浏览器不支持画布');
            context.drawImage(image, 0, 0); const data = context.getImageData(0, 0, canvas.width, canvas.height);
            adjustPixels(data.data, { brightness: adjustment[0], contrast: adjustment[1], saturation: adjustment[2], grayscale: adjustment[3] }); context.putImageData(data, 0, 0); return canvas;
          } catch (error) { canvas.width = 0; canvas.height = 0; throw error; } finally { releaseScratch(); }
        });
        imageSources.set(id, { source: await waitFor(adjusted.promise, options.signal), variantKey: adjusted.key }); throwIfAborted(options.signal);
      }
    }
    return { key: description.key, pageId, images, imageSources, visibleElementIds: new Set(visiblePageElements(scene, pageId).map(item => item.id)), fontIds: fonts.fontIds, readyVersion: fonts.readyVersion, textLayouts: textLease?.layouts ?? new Map(), release };
  } catch (error) { release(); throw error; }
}
/** Validate every recorded asset, including currently unused assets, without retaining a rendering lease. */
export async function validateAssets(scene: PosterDraftScene, bytes: LocalAssetBytes, options: ResourceOptions = {}): Promise<void> {
  for (const [id, asset] of Object.entries(scene.assets)) {
    throwIfAborted(options.signal); const content = bytes[id];
    if (!content || content.byteLength !== asset.byteLength) throw new Error(`图片素材缺失：${id}`);
    validateImageHeader(content, asset.mediaType, asset);
    const release = reserveImagePixels(asset.width * asset.height);
    try {
      await withImageDecode(async () => {
        throwIfAborted(options.signal); const url = URL.createObjectURL(new Blob([Uint8Array.from(content)], { type: asset.mediaType })), image = new Image();
        const cancel = () => { image.src = ''; }; options.signal?.addEventListener('abort', cancel, { once: true });
        try { image.src = url; await image.decode(); throwIfAborted(options.signal); if (image.naturalWidth !== asset.width || image.naturalHeight !== asset.height) throw new Error(`图片尺寸不匹配：${id}`); }
        finally { options.signal?.removeEventListener('abort', cancel); image.src = ''; URL.revokeObjectURL(url); }
      }, options);
    } finally { release(); }
  }
}
