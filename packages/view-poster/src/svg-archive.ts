import { Zip, ZipDeflate, type ZipInputFile } from 'fflate';

export const SVG_ARCHIVE_WORK_BYTES = 64 * 1024 * 1024;
export const SVG_DOWNLOAD_BYTES = 16 * 1024 * 1024;
export interface SvgEntryMetadata { filename: string; compressedSize: number; size: number; crc: number; compression: number; flag: number }
export interface CompressedSvgEntry extends SvgEntryMetadata { chunks: Uint8Array[] }
/** Deflate each page before the caller discards its expanded SVG. */
export function compressSvgEntry(filename: string, bytes: Uint8Array): CompressedSvgEntry {
  if (bytes.length > SVG_ARCHIVE_WORK_BYTES) throw new Error('SVG 生成超过 64 MiB 工作内存预算');
  const file = new ZipDeflate(filename, { level: 6 }), chunks: Uint8Array[] = []; let compressedSize = 0;
  file.ondata = (error, chunk) => {
    if (error) throw error;
    compressedSize += chunk.length;
    if (bytes.length + compressedSize > SVG_ARCHIVE_WORK_BYTES) throw new Error('SVG 压缩超过 64 MiB 工作内存预算');
    chunks.push(chunk);
  };
  // Bounded input chunks avoid an additional full-sized Deflate working buffer.
  for (let at = 0; at < bytes.length; at += 65536) file.push(bytes.subarray(at, Math.min(bytes.length, at + 65536)), at + 65536 >= bytes.length);
  if (!bytes.length) file.push(bytes, true);
  return { filename, chunks, compressedSize, size: file.size, crc: file.crc, compression: file.compression, flag: file.flag };
}
function replay<T extends SvgEntryMetadata>(entries: readonly T[], emit: (chunk: Uint8Array) => void, payload: (entry: T) => readonly Uint8Array[]): void {
  const zip = new Zip((error, chunk) => { if (error) throw error; emit(chunk); });
  try {
    for (const entry of entries) {
      const file: ZipInputFile = { filename: entry.filename, size: entry.size, crc: entry.crc, compression: entry.compression, flag: entry.flag, mtime: new Date(2020, 0, 1) };
      zip.add(file);
      const chunks = payload(entry);
      chunks.forEach((chunk, index) => file.ondata!(null, chunk, index === chunks.length - 1));
    }
    zip.end();
  } catch (error) { zip.terminate(); throw error; }
}
/** Empty payloads measure the real UTF-8 headers, descriptors and directory without retaining page bytes. */
export function svgArchiveByteLength(entries: readonly SvgEntryMetadata[]): number {
  let length = entries.reduce((sum, entry) => sum + entry.compressedSize, 0);
  replay(entries, chunk => { length += chunk.length; }, () => [new Uint8Array(0)]);
  return length;
}
export function serializeSvgArchive(entries: readonly CompressedSvgEntry[], limit = SVG_DOWNLOAD_BYTES): Uint8Array<ArrayBuffer> {
  const length = svgArchiveByteLength(entries);
  if (length > limit) throw new Error('SVG ZIP 超过 16 MiB，请分批下载');
  const result = new Uint8Array(length); let at = 0;
  replay(entries, chunk => { result.set(chunk, at); at += chunk.length; }, entry => entry.chunks);
  if (at !== length) throw new Error('SVG ZIP 大小与压缩元数据不一致');
  return result;
}
export interface SvgDownloadBatch<T extends SvgEntryMetadata = CompressedSvgEntry> { entries: T[]; byteLength: number }
export function planSvgDownloadBatches<T extends SvgEntryMetadata>(entries: readonly T[], limit = SVG_DOWNLOAD_BYTES): SvgDownloadBatch<T>[] {
  if (!Number.isSafeInteger(limit) || limit < 22 || limit > SVG_DOWNLOAD_BYTES) throw new Error('SVG 下载分包上限无效');
  const result: SvgDownloadBatch<T>[] = []; let current: T[] = [];
  for (const entry of entries) {
    if (svgArchiveByteLength([entry]) > limit) throw new Error(`单页 ${entry.filename} 压缩后仍超过 16 MiB，无法分包，请改用 JPEG/PDF 或减少图片`);
    if (current.length && svgArchiveByteLength([...current, entry]) > limit) { result.push({ entries: current, byteLength: svgArchiveByteLength(current) }); current = []; }
    current.push(entry);
  }
  if (current.length) result.push({ entries: current, byteLength: svgArchiveByteLength(current) });
  return result;
}
