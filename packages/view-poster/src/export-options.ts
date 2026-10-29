import { zipSync } from 'fflate';
import { assertPosterScene, clonePoster, POSTER_LIMITS, sha256Hex, type LocalAssetBytes, type PosterDraftScene } from '@unidocs/doctype-poster';
import { exportRaster } from './render.js';
import { exportPdf, exportSvg } from './vector-export.js';
import { visiblePageElements } from './font-resources.js';
import { compressSvgEntry, planSvgDownloadBatches, serializeSvgArchive, SVG_ARCHIVE_WORK_BYTES, type CompressedSvgEntry, type SvgEntryMetadata } from './svg-archive.js';
export { planSvgDownloadBatches } from './svg-archive.js';

export type DownloadFormat = 'png' | 'jpeg' | 'svg' | 'pdf';
export interface DownloadOptions { format: DownloadFormat; pageIds: string[]; multiplier: number; transparent: boolean; quality: number }
export interface SvgDownloadPlan {
  batches: { filename: string; contentType: 'application/zip'; byteLength: number; pageIds: string[]; createBytes(): Promise<Uint8Array<ArrayBuffer>> }[];
  release(): void;
}
export class SvgDownloadBatchesRequiredError extends Error {
  override name = 'SvgDownloadBatchesRequiredError';
  constructor(readonly plan: SvgDownloadPlan) { super(`SVG 压缩后需要分为 ${plan.batches.length} 个 ZIP 下载，每包不超过 16 MiB`); }
}
export const isSvgDownloadBatchesRequiredError = (error: unknown): error is SvgDownloadBatchesRequiredError => error instanceof SvgDownloadBatchesRequiredError;

/** Page numbers are one-based and output stays in document order, including overlapping ranges. */
export function resolvePageSelection(scene: PosterDraftScene, currentPageId: string, mode: string, range: string): string[] {
  if (mode === 'all') return [...scene.pageOrder];
  if (mode === 'current') {
    if (!scene.pages[currentPageId]) throw new Error('当前页面不存在');
    return [currentPageId];
  }
  if (mode !== 'range' || !range.trim() || range.length > 200) throw new Error('请输入页码，例如 1, 3-5');
  const selected = new Set<number>();
  for (const part of range.replaceAll('，', ',').split(',')) {
    const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (!match) throw new Error('页码格式无效，请使用 1, 3-5');
    const first = Number(match[1]), last = Number(match[2] ?? first);
    if (first < 1 || last < first || last > scene.pageOrder.length) throw new Error(`页码须在 1–${scene.pageOrder.length} 之间`);
    for (let number = first; number <= last; number++) selected.add(number);
  }
  return scene.pageOrder.filter((_, index) => selected.has(index + 1));
}

export function safeDownloadName(value: string): string {
  let name = value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 80).replace(/[. ]+$/g, '') || 'Poster';
  // Windows reserves device stems even when a file extension is appended.
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) name = `_${name}`;
  return name.slice(0, 80).replace(/[. ]+$/g, '');
}

interface SvgSource { scene: PosterDraftScene; bytes: LocalAssetBytes; byteLength: number }
interface VerifiedSvgPage extends SvgEntryMetadata { pageId: string; digest: string; workBytes: number }
const DEFLATE_SCRATCH_BYTES = 1024 * 1024;
const svgBudgetError = () => new Error('SVG 批量导出超过 64 MiB 工作内存预算，请减少图片或所选页数');

/** Own selected-page images and every declared v4 font source before asynchronous export. */
function snapshotSvgSource(scene: PosterDraftScene, bytes: LocalAssetBytes, pageIds: string[]): SvgSource {
  const owned: LocalAssetBytes = Object.create(null); let byteLength = 0;
  const copySource = (id: string, expectedLength: number) => {
    if (owned[id]) return;
    const source = bytes[id];
    if (!(source instanceof Uint8Array) || source.byteLength !== expectedLength) throw new Error(`素材字节缺失或长度不符：${id}`);
    const copy = new Uint8Array(source);
    if (copy.byteLength !== expectedLength) throw new Error(`素材字节长度不符：${id}`);
    owned[id] = copy; byteLength += copy.byteLength;
  };
  for (const pageId of pageIds) for (const { element } of visiblePageElements(scene, pageId)) {
    if (element.type === 'image' && element.assetId) copySource(element.assetId, scene.assets[element.assetId].byteLength);
  }
  // Text admission validates every declaration, including sources unused on the selected pages.
  if (scene.schemaVersion === 4) for (const [id, source] of Object.entries(scene.fontSources)) copySource(id, source.byteLength);
  if (byteLength > POSTER_LIMITS.totalAssetBytes) throw new Error('素材总字节预算超限');
  return { scene, bytes: owned, byteLength };
}

/** Validate every page once, then retain metadata only and regenerate one confirmed ZIP at a time. */
async function prepareSvgDownloadPlan(source: SvgSource | undefined, pageIds: string[], name: string): Promise<SvgDownloadPlan> {
  const controller = new AbortController(), pages: VerifiedSvgPage[] = [], current: CompressedSvgEntry[] = [];
  let generating = false;
  const checkActive = () => { if (!source) throw new Error('下载分包已释放，请重新导出'); };
  const release = () => {
    if (!source) return;
    source = undefined; controller.abort(new Error('下载分包已释放，请重新导出'));
    current.forEach(entry => { entry.chunks = []; }); current.length = 0;
  };
  const generate = async (pageId: string, filename: string, retainedBytes: number) => {
    checkActive();
    const available = SVG_ARCHIVE_WORK_BYTES - source!.byteLength - retainedBytes;
    let generationWorkBytes = 0;
    const data = await exportSvg(source!.scene, source!.bytes, pageId, { archive: true, workMemoryBytes: available, signal: controller.signal,
      onWorkBytes(value) { generationWorkBytes = Math.max(generationWorkBytes, value); } });
    checkActive();
    // Account for the SVG plus SHA-256's input copy or compressed chunks and bounded Deflate scratch.
    if (data.length * 2 + DEFLATE_SCRATCH_BYTES > available) throw svgBudgetError();
    const digest = await sha256Hex(data); checkActive();
    return { entry: compressSvgEntry(filename, data), digest, workBytes: Math.max(data.length * 6, generationWorkBytes) };
  };
  try {
    for (const pageId of pageIds) {
      const scene = source!.scene, filename = `${String(scene.pageOrder.indexOf(pageId) + 1).padStart(2, '0')}-${safeDownloadName(scene.pages[pageId].name)}.svg`;
      const { entry, digest, workBytes } = await generate(pageId, filename, 0);
      const { chunks: _chunks, ...metadata } = entry; entry.chunks = [];
      pages.push({ ...metadata, pageId, digest, workBytes });
    }
    // Include the renderer's measured reservation peak (e.g. adjusted image bytes
    // and text-shadow overlap); UTF-8 length also bounds the final string/encoding.
    // Preflight every page with preceding chunks before offering any download. Splitting
    // for working memory first can only reduce the subsequent real ZIP byte budget.
    const groups: VerifiedSvgPage[][] = []; let group: VerifiedSvgPage[] = [], retained = 0;
    for (const entry of pages) {
      const work = Math.max(entry.workBytes, entry.size * 2 + DEFLATE_SCRATCH_BYTES);
      if (source!.byteLength + work > SVG_ARCHIVE_WORK_BYTES) throw svgBudgetError();
      if (group.length && source!.byteLength + retained + work > SVG_ARCHIVE_WORK_BYTES) { groups.push(group); group = []; retained = 0; }
      group.push(entry); retained += entry.compressedSize;
    }
    if (group.length) groups.push(group);
    const batches = groups.flatMap(entries => planSvgDownloadBatches(entries));
    for (const batch of batches) if (source!.byteLength + batch.entries.reduce((sum, entry) => sum + entry.compressedSize, 0) + batch.byteLength > SVG_ARCHIVE_WORK_BYTES) throw svgBudgetError();
    return {
      batches: batches.map((batch, index) => ({
        filename: `${name}-${index + 1}-of-${batches.length}.zip`, contentType: 'application/zip', byteLength: batch.byteLength, pageIds: batch.entries.map(entry => entry.pageId),
        async createBytes() {
          checkActive(); if (generating) throw new Error('SVG 分包正在生成，请等待当前下载完成');
          generating = true; let retainedBytes = 0;
          try {
            for (const expected of batch.entries) {
              const { entry, digest, workBytes } = await generate(expected.pageId, expected.filename, retainedBytes); checkActive();
              current.push(entry); retainedBytes += entry.compressedSize;
              if (digest !== expected.digest || workBytes !== expected.workBytes || entry.filename !== expected.filename || entry.size !== expected.size || entry.compressedSize !== expected.compressedSize
                || entry.crc !== expected.crc || entry.compression !== expected.compression || entry.flag !== expected.flag) throw new Error(`SVG 页面 ${expected.filename} 与预检结果不一致，请重新导出`);
            }
            if (source!.byteLength + retainedBytes + batch.byteLength > SVG_ARCHIVE_WORK_BYTES) throw svgBudgetError();
            const data = serializeSvgArchive(current);
            if (data.byteLength !== batch.byteLength) throw new Error('SVG ZIP 大小与预检结果不一致，请重新导出');
            return data;
          } finally { current.forEach(entry => { entry.chunks = []; }); current.length = 0; generating = false; }
        },
      })),
      release,
    };
  } catch (error) { release(); throw error; }
}

/** Validate every selected file before asking Host for a download. SVG plans regenerate bounded batches. */
export async function createDesignDownload(scene: PosterDraftScene, bytes: LocalAssetBytes, title: string, options: DownloadOptions) {
  assertPosterScene(scene);
  const { format, multiplier, quality, transparent } = options, pageIds = [...options.pageIds];
  if (!['png', 'jpeg', 'svg', 'pdf'].includes(format)) throw new Error('不支持的导出格式');
  if (!pageIds.length || new Set(pageIds).size !== pageIds.length || pageIds.some(id => !scene.pages[id])) throw new Error('导出页面选择无效');
  if (!Number.isFinite(quality) || quality < .1 || quality > 1) throw new Error('图像质量应为 10%–100%');
  if (![1, 2].includes(multiplier)) throw new Error('导出倍率应为 1× 或 2×');
  const copy = clonePoster(scene); assertPosterScene(copy);
  if (pageIds.some(id => !copy.pages[id])) throw new Error('导出页面选择无效');
  if (transparent && (format === 'png' || format === 'svg')) for (const id of pageIds) copy.pages[id].background = 'transparent';
  const name = safeDownloadName(title);
  const result = (data: Uint8Array, extension: string, contentType: string) => {
    if (data.length > POSTER_LIMITS.nativeBytes) throw new Error('导出超过 16 MiB，请减少页数或降低图像质量');
    return { bytes: data, filename: `${name}.${extension}`, contentType };
  };
  if (format === 'pdf') return result(await exportPdf(copy, bytes, pageIds, { quality }), 'pdf', 'application/pdf');
  if (format === 'svg' && pageIds.length > 1) {
    const plan = await prepareSvgDownloadPlan(snapshotSvgSource(copy, bytes, pageIds), pageIds, name);
    if (plan.batches.length > 1) throw new SvgDownloadBatchesRequiredError(plan);
    try { return result(await plan.batches[0].createBytes(), 'zip', 'application/zip'); }
    finally { plan.release(); }
  }
  const files: Record<string, Uint8Array> = Object.create(null); let total = 0;
  for (const pageId of pageIds) {
    const data = format === 'svg' ? await exportSvg(copy, bytes, pageId) : await exportRaster(copy, bytes, format, multiplier, pageId, { quality });
    total += data.length;
    // Bound uncompressed memory too: SVG files include fonts and can be large despite ZIP compression.
    if (total > POSTER_LIMITS.nativeBytes) throw new Error('多页导出总量超过 16 MiB，请减少页数');
    if (pageIds.length === 1) return result(data, format, format === 'svg' ? 'image/svg+xml' : `image/${format}`);
    files[`${String(scene.pageOrder.indexOf(pageId) + 1).padStart(2, '0')}-${safeDownloadName(scene.pages[pageId].name)}.${format}`] = data;
  }
  return result(zipSync(files, { level: format === 'svg' ? 6 : 0 }), 'zip', 'application/zip');
}
