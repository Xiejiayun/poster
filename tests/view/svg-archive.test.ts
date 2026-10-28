import { describe, expect, it } from 'vitest';
import { randomFillSync } from 'node:crypto';
import { unzipSync, Zip, ZipDeflate } from 'fflate';
import { compressSvgEntry, planSvgDownloadBatches, serializeSvgArchive, svgArchiveByteLength, SVG_DOWNLOAD_BYTES, type SvgEntryMetadata } from '../../packages/view-poster/src/svg-archive.js';

describe('bounded compressed SVG archives', () => {
  it('retains independently extractable pages while accepting expanded totals above the download limit', () => {
    const source = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><metadata>' + 'font-source '.repeat(800_000) + '</metadata></svg>');
    const entries = [compressSvgEntry('01-春日.svg', source), compressSvgEntry('02-夏日.svg', source)];
    expect(source.length * 2).toBeGreaterThan(SVG_DOWNLOAD_BYTES);
    const plan = planSvgDownloadBatches(entries); expect(plan).toHaveLength(1);
    const zip = serializeSvgArchive(plan[0].entries); expect(zip.length).toBe(plan[0].byteLength);
    const files = unzipSync(zip); expect(Object.keys(files)).toEqual(entries.map(entry => entry.filename));
    for (const data of Object.values(files)) expect(Buffer.from(data).equals(Buffer.from(source))).toBe(true);
  });
  it('uses actual UTF-8 ZIP overhead and keeps page order at exact batch boundaries', () => {
    const entries = ['01-春.svg', '02-夏.svg', '03-秋.svg'].map((name, index) => compressSvgEntry(name, new TextEncoder().encode(`<svg>${'x'.repeat(index * 100 + 50)}</svg>`)));
    const exact = svgArchiveByteLength(entries.slice(0, 2));
    const batches = planSvgDownloadBatches(entries, exact);
    expect(batches.map(batch => batch.entries.map(entry => entry.filename))).toEqual([['01-春.svg', '02-夏.svg'], ['03-秋.svg']]);
    for (const batch of batches) { const data = serializeSvgArchive(batch.entries, exact); expect(data.length).toBe(batch.byteLength); expect(data.length).toBeLessThanOrEqual(exact); }
    expect(planSvgDownloadBatches(entries.slice(0, 2), exact - 1)).toHaveLength(2);
  });
  it('plans exact archive lengths from metadata alone, including long Unicode names and subtype fields', () => {
    const names = ['01-春日\uD83C\uDF38.svg', `02-${'展览路线\uD83E\uDDED-'.repeat(70)}.svg`, '03-été-\u03BA\u03CC\u03C3\u03BC\u03BF\u03C2.svg', '04-empty.svg'];
    const sources = names.map((_, index) => new TextEncoder().encode(index === 3 ? '' : `<svg>${'real image and font bytes '.repeat(4000 * (index + 1))}</svg>`));
    const entries = names.map((name, index) => compressSvgEntry(name, sources[index]));
    const metadata: (SvgEntryMetadata & { pageId: string })[] = entries.map(({ chunks: _chunks, ...entry }, index) => ({ ...entry, pageId: `page-${index + 1}` }));
    // Independent streaming output never preallocates from the length being tested.
    const streamArchive = (filenames: string[]) => {
      const chunks: Uint8Array[] = [], zip = new Zip((error, chunk) => { if (error) throw error; chunks.push(chunk); });
      for (const filename of filenames) {
        const file = new ZipDeflate(filename, { level: 6 }), source = sources[names.indexOf(filename)]; file.mtime = new Date(2020, 0, 1); zip.add(file);
        for (let at = 0; at < source.length; at += 65536) file.push(source.subarray(at, Math.min(source.length, at + 65536)), at + 65536 >= source.length);
        if (!source.length) file.push(source, true);
      }
      zip.end(); return Buffer.concat(chunks);
    };
    const expectedAll = streamArchive(names), expectedBatches = [names.slice(0, 2), names.slice(2)].map(filenames => ({ bytes: streamArchive(filenames), filenames }));
    const exactPair = expectedBatches[0].bytes.length;
    expect(Buffer.from(serializeSvgArchive(entries))).toEqual(expectedAll);
    // Drop every original payload before planning; metadata must be sufficient on its own.
    entries.forEach(entry => { entry.chunks = []; });
    expect(metadata.every(entry => !('chunks' in entry))).toBe(true);
    expect(svgArchiveByteLength(metadata)).toBe(expectedAll.length);
    expect(svgArchiveByteLength([])).toBe(serializeSvgArchive([]).length);
    const planned = planSvgDownloadBatches(metadata, exactPair);
    expect(planned).toHaveLength(expectedBatches.length);
    expect(planned.flatMap(batch => batch.entries.map(entry => entry.pageId))).toEqual(names.map((_, index) => `page-${index + 1}`));
    planned.forEach((batch, index) => {
      expect(batch.byteLength).toBe(expectedBatches[index].bytes.length);
      expect(batch.entries.map(entry => entry.filename)).toEqual(expectedBatches[index].filenames);
      for (const entry of batch.entries) expect(entry).toBe(metadata.find(value => value.pageId === entry.pageId));
      const files = unzipSync(expectedBatches[index].bytes);
      for (const [filename, source] of Object.entries(files)) expect(source).toEqual(sources[names.indexOf(filename)]);
    });
    expect(planSvgDownloadBatches(metadata.slice(0, 2), exactPair - 1)).toHaveLength(2);
  });
  it('rejects a single incompressible page over the real compressed download bound', () => {
    const content = randomFillSync(new Uint8Array(SVG_DOWNLOAD_BYTES + 1024));
    const entry = compressSvgEntry('01.svg', content);
    expect(entry.compressedSize).toBeGreaterThan(SVG_DOWNLOAD_BYTES);
    expect(() => planSvgDownloadBatches([entry])).toThrow(/单页.*无法分包/);
    expect(() => serializeSvgArchive([entry])).toThrow(/16 MiB/);
  });
  it('plans legal downloads above 48 MiB of aggregate compressed pages without retaining payloads', () => {
    const metadata = (() => {
      const { chunks: _discarded, ...entry } = compressSvgEntry('source.svg', randomFillSync(new Uint8Array(9 * 1024 * 1024)));
      return entry;
    })();
    const pages = Array.from({ length: 6 }, (_, index) => ({ ...metadata, filename: `${index + 1}-完整页面.svg` }));
    expect(pages.reduce((sum, entry) => sum + entry.compressedSize, 0)).toBeGreaterThan(48 * 1024 * 1024);
    expect(pages.every(entry => !('chunks' in entry))).toBe(true);
    const batches = planSvgDownloadBatches(pages);
    expect(batches).toHaveLength(6);
    expect(batches.flatMap(batch => batch.entries)).toEqual(pages);
    for (const batch of batches) {
      expect(batch.entries).toHaveLength(1);
      expect(batch.byteLength).toBeGreaterThan(batch.entries[0].compressedSize);
      expect(batch.byteLength).toBeLessThanOrEqual(SVG_DOWNLOAD_BYTES);
    }
  });
});
