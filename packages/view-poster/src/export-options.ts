import { zipSync } from 'fflate';
import { assertPosterScene, clonePoster, POSTER_LIMITS, type LocalAssetBytes, type PosterDraftScene } from '@unidocs/doctype-poster';
import { exportRaster } from './render.js';
import { exportPdf, exportSvg } from './vector-export.js';

export type DownloadFormat = 'png' | 'jpeg' | 'svg' | 'pdf';
export interface DownloadOptions { format: DownloadFormat; pageIds: string[]; multiplier: number; transparent: boolean; quality: number }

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

/** Build every file before asking Host for one download. No partial-download success state. */
export async function createDesignDownload(scene: PosterDraftScene, bytes: LocalAssetBytes, title: string, options: DownloadOptions) {
  assertPosterScene(scene);
  const { format, pageIds, multiplier, quality, transparent } = options;
  if (!['png', 'jpeg', 'svg', 'pdf'].includes(format)) throw new Error('不支持的导出格式');
  if (!pageIds.length || new Set(pageIds).size !== pageIds.length || pageIds.some(id => !scene.pages[id])) throw new Error('导出页面选择无效');
  if (!Number.isFinite(quality) || quality < .1 || quality > 1) throw new Error('图像质量应为 10%–100%');
  if (![1, 2].includes(multiplier)) throw new Error('导出倍率应为 1× 或 2×');
  const copy = clonePoster(scene);
  if (transparent && (format === 'png' || format === 'svg')) for (const id of pageIds) copy.pages[id].background = 'transparent';
  const name = safeDownloadName(title);
  const result = (data: Uint8Array, extension: string, contentType: string) => {
    if (data.length > POSTER_LIMITS.nativeBytes) throw new Error('导出超过 16 MiB，请减少页数或降低图像质量');
    return { bytes: data, filename: `${name}.${extension}`, contentType };
  };
  if (format === 'pdf') return result(await exportPdf(copy, bytes, pageIds, { quality }), 'pdf', 'application/pdf');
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
