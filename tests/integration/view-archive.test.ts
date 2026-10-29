import { randomBytes } from 'node:crypto';
import { crc32, inflateRawSync } from 'node:zlib';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { createViewArchive, posterViewBundleLimits } from '../../scripts/view-archive.ts';

describe('Node View ZIP transport', () => {
  it('preserves every path and byte with standard DEFLATE, valid CRC and fixed metadata', () => {
    const files = {
      'nested/图像.bin': Uint8Array.from({ length: 16384 }, (_, index) => (index * 17 + (index >>> 7)) & 255),
      'interactive.html': new TextEncoder().encode('<!doctype html><script type="module" src="./code.js"></script>'),
      'code.js': new TextEncoder().encode('export const message="中文与 emoji 🙂";\n'),
      'empty.txt': new Uint8Array(),
      'licenses.html': new TextEncoder().encode('<pre>Original license\r\nAll rights reserved.\n</pre>'),
    };
    const before = Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, bytes.slice()]));
    const archive = createViewArchive(files), decoded = unzipSync(archive);
    expect(Object.keys(decoded)).toEqual(Object.keys(files).sort());
    for (const [name, bytes] of Object.entries(files)) {
      expect(Buffer.from(decoded[name]).equals(bytes)).toBe(true);
      expect(Buffer.from(bytes).equals(before[name])).toBe(true);
    }
    // Independent central-directory and Node inflater checks: this guards the
    // custom encoder's method, data descriptor, CRC and timezone-free timestamp.
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength), end = archive.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(Object.keys(files).length);
    let offset = view.getUint32(end + 16, true);
    for (const name of Object.keys(files).sort()) {
      expect(view.getUint32(offset, true)).toBe(0x02014b50);
      const flags = view.getUint16(offset + 8, true), compressed = view.getUint32(offset + 20, true);
      const nameLength = view.getUint16(offset + 28, true), extraLength = view.getUint16(offset + 30, true), commentLength = view.getUint16(offset + 32, true);
      const local = view.getUint32(offset + 42, true), data = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      expect(new TextDecoder().decode(archive.subarray(offset + 46, offset + 46 + nameLength))).toBe(name);
      expect(view.getUint16(offset + 10, true)).toBe(8); expect(flags & 8).toBe(8); expect(flags & 1).toBe(0);
      expect(view.getUint16(offset + 12, true)).toBe(0); expect(view.getUint16(offset + 14, true)).toBe(((2026 - 1980) << 9) | (1 << 5) | 1);
      expect(view.getUint16(offset + 4, true) >>> 8).toBe(0); expect(view.getUint32(offset + 38, true)).toBe(0);
      expect(view.getUint32(offset + 16, true)).toBe(crc32(files[name as keyof typeof files]));
      expect(inflateRawSync(archive.subarray(data, data + compressed)).equals(files[name as keyof typeof files])).toBe(true);
      offset += 46 + nameLength + extraLength + commentLength;
    }
    expect(offset).toBe(end);
  });

  it('produces identical bytes regardless of insertion order or later packaging time', () => {
    const first = { 'z.js': new Uint8Array([0, 1, 2, 255]), 'a.js': new TextEncoder().encode('export {};\n') };
    const second = Object.fromEntries(Object.entries(first).reverse());
    expect(Buffer.from(createViewArchive(first)).equals(createViewArchive(second))).toBe(true);
    expect(Buffer.from(createViewArchive(first)).equals(createViewArchive(first))).toBe(true);
  });

  it('keeps archive, file, expanded and entry budgets and rejects unsafe relative paths', () => {
    expect(posterViewBundleLimits).toEqual({ archiveBytes: 8 * 1024 * 1024, fileBytes: 4 * 1024 * 1024, expandedBytes: 32 * 1024 * 1024, entries: 512 });
    for (const name of ['', '/absolute', '../escape', 'a/../b', 'a\\b', 'a:b', 'a//b']) expect(() => createViewArchive({ [name]: new Uint8Array() })).toThrow(/path/);
    expect(() => createViewArchive({ 'large.bin': new Uint8Array(posterViewBundleLimits.fileBytes + 1) })).toThrow(/file exceeds/);
    expect(() => createViewArchive(Object.fromEntries(Array.from({ length: 513 }, (_, i) => [`file-${i}`, new Uint8Array()])))).toThrow(/resource limits/);
    const file = new Uint8Array(posterViewBundleLimits.fileBytes);
    expect(() => createViewArchive(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`file-${i}`, file])))).toThrow(/resource limits/);
    // Incompressible bytes make the transport budget fail independently of all
    // other limits; reusing the source object does not permit ZIP deduplication.
    const random = randomBytes(3 * 1024 * 1024);
    expect(() => createViewArchive({ 'one.bin': random, 'two.bin': random, 'three.bin': random })).toThrow(/ZIP exceeds upload/);
  });
});
