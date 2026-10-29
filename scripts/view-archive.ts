import { deflateRawSync } from 'node:zlib';
import { Zip, ZipPassThrough } from 'fflate';

/** Match unchanged main; never inherit larger candidate-SDK package limits. */
export const posterViewBundleLimits = Object.freeze({ archiveBytes: 8 * 1024 * 1024, fileBytes: 4 * 1024 * 1024, expandedBytes: 32 * 1024 * 1024, entries: 512 });

export function validateBundlePath(path: string): string {
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes(':') || path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Invalid relative bundle path');
  return path;
}

/** fflate owns ZIP headers/CRC; Node supplies ordinary method-8 raw DEFLATE.
 * This adapter accepts one complete file, so separate DEFLATE streams can never
 * accidentally be concatenated for one ZIP entry. It is not a streaming API. */
class NodeZipDeflate extends ZipPassThrough {
  override compression = 8;
  readonly flag = 1; // PKZIP maximum-compression hint.
  protected override process(chunk: Uint8Array, final: boolean): void {
    if (!final) throw new Error('View archive entries require one complete chunk');
    this.ondata(null, deflateRawSync(chunk, { level: 9 }), true);
  }
}

/** Registration and installed bundles use the same lossless transport encoder.
 * Asset identity remains over decoded bytes, independent of ZIP compression. */
export function createViewArchive(files: Readonly<Record<string, Uint8Array>>): Uint8Array {
  const names = Object.keys(files).sort();
  if (names.length > posterViewBundleLimits.entries) throw new Error('View exceeds archive resource limits');
  let expandedBytes = 0;
  for (const name of names) {
    validateBundlePath(name);
    const bytes = files[name]!;
    if (bytes.length > posterViewBundleLimits.fileBytes) throw new Error(`View file exceeds byte limit: ${name}`);
    expandedBytes += bytes.length;
  }
  if (expandedBytes > posterViewBundleLimits.expandedBytes) throw new Error('View exceeds archive resource limits');
  const chunks: Uint8Array[] = [];
  let complete = false;
  const archive = new Zip((error, chunk, final) => {
    if (error) throw error;
    chunks.push(chunk);
    complete = final;
  });
  for (const name of names) {
    const entry = new NodeZipDeflate(name);
    // DOS timestamps have no timezone; fixed local calendar fields are stable
    // across build hosts, unlike converting a fixed UTC instant to local time.
    entry.mtime = new Date(2026, 0, 1, 0, 0, 0);
    entry.os = 0; entry.attrs = 0;
    archive.add(entry);
    entry.push(files[name]!, true);
  }
  archive.end();
  if (!complete) throw new Error('View archive did not finish synchronously');
  const bytes = Buffer.concat(chunks);
  if (bytes.length > posterViewBundleLimits.archiveBytes) throw new Error('View ZIP exceeds upload byte limit');
  return bytes;
}
