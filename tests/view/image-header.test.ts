import { describe, expect, it, vi } from 'vitest';
import { zlibSync } from 'fflate';
import { inspectImageHeader, validateImageHeader } from '../../packages/view-poster/src/image-header.js';

const ascii = (text: string) => Uint8Array.from(text, character => character.charCodeAt(0));
function concat(...parts: Uint8Array[]): Uint8Array { const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let offset = 0; for (const part of parts) { result.set(part, offset); offset += part.length; } return result; }
function crc(bytes: Uint8Array): number { let result = 0xFFFFFFFF; for (const byte of bytes) { result ^= byte; for (let bit = 0; bit < 8; bit++) result = (result >>> 1) ^ ((result & 1) ? 0xEDB88320 : 0); } return (result ^ 0xFFFFFFFF) >>> 0; }
function pngChunk(kind: string, content: Uint8Array): Uint8Array {
  const result = new Uint8Array(content.length + 12), view = new DataView(result.buffer); view.setUint32(0, content.length); result.set(ascii(kind), 4); result.set(content, 8); view.setUint32(8 + content.length, crc(result.subarray(4, 8 + content.length))); return result;
}
function png(width = 1, height = 1, extras: Uint8Array[] = []): Uint8Array {
  const header = new Uint8Array(13), view = new DataView(header.buffer); view.setUint32(0, width); view.setUint32(4, height); header[8] = 8; header[9] = 6;
  return concat(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header), ...extras, pngChunk('IDAT', zlibSync(new Uint8Array([0, 255, 0, 0, 255]))), pngChunk('IEND', new Uint8Array()));
}
function segment(marker: number, content: Uint8Array): Uint8Array { const prefix = new Uint8Array(4); prefix.set([255, marker]); new DataView(prefix.buffer).setUint16(2, content.length + 2); return concat(prefix, content); }
function tiffOrientation(value: number): Uint8Array { const bytes = new Uint8Array(26), view = new DataView(bytes.buffer); bytes.set(ascii('II')); view.setUint16(2, 42, true); view.setUint32(4, 8, true); view.setUint16(8, 1, true); view.setUint16(10, 0x0112, true); view.setUint16(12, 3, true); view.setUint32(14, 1, true); view.setUint16(18, value, true); return bytes; }
/** Header-only JPEG fixture: deliberately does not model entropy decoding, which remains browser work. */
function jpeg(width = 800, height = 600, marker = 0xC0, orientation?: number): Uint8Array {
  const frame = new Uint8Array(9), view = new DataView(frame.buffer); frame[0] = 8; view.setUint16(1, height); view.setUint16(3, width); frame.set([1, 1, 0x11, 0], 5);
  const exif = orientation ? segment(0xE1, concat(ascii('Exif\0\0'), tiffOrientation(orientation))) : new Uint8Array();
  return concat(new Uint8Array([255, 216]), exif, segment(marker, frame), segment(0xDA, new Uint8Array([1, 1, 0, 0, 63, 0])), new Uint8Array([1, 2, 255, 0, 3, 255, 217]));
}
function webpChunk(kind: string, content: Uint8Array): Uint8Array { const result = new Uint8Array(8 + content.length + (content.length & 1)); result.set(ascii(kind)); new DataView(result.buffer).setUint32(4, content.length, true); result.set(content, 8); return result; }
function webp(...chunks: Uint8Array[]): Uint8Array { const payload = concat(ascii('WEBP'), ...chunks), header = new Uint8Array(8); header.set(ascii('RIFF')); new DataView(header.buffer).setUint32(4, payload.length, true); return concat(header, payload); }
/** WebP bitstream headers; complete compressed pixels are tested in browser E2E. */
function vp8(width: number, height: number): Uint8Array { const data = new Uint8Array(10), view = new DataView(data.buffer); data.set([0x10, 0, 0, 0x9d, 1, 0x2a]); view.setUint16(6, width, true); view.setUint16(8, height, true); return webpChunk('VP8 ', data); }
function vp8l(width: number, height: number): Uint8Array { const data = new Uint8Array(5); data[0] = 0x2F; new DataView(data.buffer).setUint32(1, (width - 1) | ((height - 1) << 14), true); return webpChunk('VP8L', data); }
function vp8x(width: number, height: number, flags = 0): Uint8Array { const data = new Uint8Array(10); data[0] = flags; for (let i = 0; i < 3; i++) { data[4 + i] = ((width - 1) >>> (i * 8)) & 255; data[7 + i] = ((height - 1) >>> (i * 8)) & 255; } return webpChunk('VP8X', data); }

describe('pre-decode image header validation', () => {
  it('initializes the exact sRGB profile only for matching lengths and reuses it without trusting altered ICC bytes', async () => {
    // Recorded Skia sRGB ICC bytes, independent of the parser's private cache.
    const profile = Uint8Array.from(Buffer.from('AAAByAAAAAAEMAAAbW50clJHQiBYWVogB+AAAQABAAAAAAAAYWNzcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAPbWAAEAAAAA0y0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJZGVzYwAAAPAAAAAkclhZWgAAARQAAAAUZ1hZWgAAASgAAAAUYlhZWgAAATwAAAAUd3RwdAAAAVAAAAAUclRSQwAAAWQAAAAoZ1RSQwAAAWQAAAAoYlRSQwAAAWQAAAAoY3BydAAAAYwAAAA8bWx1YwAAAAAAAAABAAAADGVuVVMAAAAIAAAAHABzAFIARwBCWFlaIAAAAAAAAG+iAAA49QAAA5BYWVogAAAAAAAAYpkAALeFAAAY2lhZWiAAAAAAAAAkoAAAD4QAALbPWFlaIAAAAAAAAPbWAAEAAAAA0y1wYXJhAAAAAAAEAAAAAmZmAADypwAADVkAABPQAAAKWwAAAAAAAAAAbWx1YwAAAAAAAAABAAAADGVuVVMAAAAgAAAAHABHAG8AbwBnAGwAZQAgAEkAbgBjAC4AIAAyADAAMQA2', 'base64'));
    const withJpegProfile = (bytes: Uint8Array) => concat(new Uint8Array([255, 216]), segment(0xE2, concat(ascii('ICC_PROFILE\0'), new Uint8Array([1, 1]), bytes)), jpeg().subarray(2));
    const withWebpProfile = (bytes: Uint8Array) => webp(vp8x(1, 1, 0x20), webpChunk('ICCP', bytes), vp8l(1, 1));
    vi.resetModules(); const decode = vi.spyOn(globalThis, 'atob');
    try {
      const { inspectImageImport } = await import('../../packages/doctype-poster/src/image-header.js');
      expect(decode).not.toHaveBeenCalled();
      expect(inspectImageImport(jpeg(), 'image/jpeg').normalizationReasons).toEqual([]);
      for (const candidate of [profile.subarray(0, -1), concat(profile, new Uint8Array([0]))]) {
        expect(inspectImageImport(withJpegProfile(candidate), 'image/jpeg').normalizationReasons).toEqual(['图片含自定义 ICC 色彩描述，需要转换为 sRGB']);
        expect(inspectImageImport(withWebpProfile(candidate), 'image/webp').normalizationReasons).toEqual(['图片含自定义 ICC 色彩描述，需要转换为 sRGB']);
      }
      expect(decode).not.toHaveBeenCalled();
      for (let iteration = 0; iteration < 2; iteration++) {
        expect(inspectImageImport(withJpegProfile(profile), 'image/jpeg').normalizationReasons).toEqual([]);
        expect(inspectImageImport(withWebpProfile(profile), 'image/webp').normalizationReasons).toEqual([]);
        const changed = Uint8Array.from(profile); changed[100] ^= 1;
        expect(inspectImageImport(withJpegProfile(changed), 'image/jpeg').normalizationReasons).toEqual(['图片含自定义 ICC 色彩描述，需要转换为 sRGB']);
        expect(inspectImageImport(withWebpProfile(changed), 'image/webp').normalizationReasons).toEqual(['图片含自定义 ICC 色彩描述，需要转换为 sRGB']);
      }
      expect(decode).toHaveBeenCalledTimes(1);
    } finally { decode.mockRestore(); }
  });
  it('reads PNG dimensions and verifies matching metadata', () => {
    expect(inspectImageHeader(png(), 'image/png')).toEqual({ width: 1, height: 1 });
    expect(validateImageHeader(png(), 'image/png', { width: 1, height: 1 })).toEqual({ width: 1, height: 1 });
    expect(() => validateImageHeader(png(), 'image/png', { width: 2, height: 1 })).toThrow(/素材记录/);
  });
  it('rejects forged MIME, PNG CRC corruption, truncation and extra trailing data', () => {
    const corrupt = png(); corrupt[16] ^= 1;
    expect(() => inspectImageHeader(corrupt, 'image/png')).toThrow(/CRC/);
    expect(() => inspectImageHeader(png(), 'image/jpeg')).toThrow(/签名/);
    expect(() => inspectImageHeader(png().subarray(0, 35), 'image/png')).toThrow();
    expect(() => inspectImageHeader(concat(png(), new Uint8Array([0])), 'image/png')).toThrow(/结束/);
    expect(() => inspectImageHeader(png(), 'image/svg+xml')).toThrow(/静态/);
  });
  it('rejects APNG animation before pixel decoding', () => {
    for (const kind of ['acTL', 'fcTL', 'fdAT']) expect(() => inspectImageHeader(png(1, 1, [pngChunk(kind, new Uint8Array(8))]), 'image/png')).toThrow(/动画/);
  });
  it('rejects zero dimensions, excessive single edges, total pixels and byte budgets', () => {
    expect(() => validateImageHeader(png(0, 1), 'image/png')).toThrow(/正整数/);
    expect(() => validateImageHeader(png(5000, 1), 'image/png')).toThrow(/4096/);
    expect(() => validateImageHeader(png(4096, 4096), 'image/png')).toThrow(/1600/);
    expect(validateImageHeader(png(4000, 4000), 'image/png')).toEqual({ width: 4000, height: 4000 });
    expect(() => inspectImageHeader(new Uint8Array(5 * 1024 * 1024 + 1), 'image/png')).toThrow(/5 MiB/);
  });
  it('reads baseline and progressive JPEG SOF dimensions through scan escapes', () => {
    expect(inspectImageHeader(jpeg(), 'image/jpeg')).toEqual({ width: 800, height: 600 });
    expect(inspectImageHeader(jpeg(1200, 900, 0xC2), 'image/jpeg')).toEqual({ width: 1200, height: 900 });
  });
  it('accounts for EXIF orientation when validating decoded dimensions', () => {
    expect(validateImageHeader(jpeg(800, 600, 0xC0, 6), 'image/jpeg', { width: 600, height: 800 })).toEqual({ width: 600, height: 800 });
    expect(inspectImageHeader(png(100, 200, [pngChunk('eXIf', tiffOrientation(8))]), 'image/png')).toEqual({ width: 200, height: 100 });
  });
  it('rejects ambiguous JPEG frames, unsupported lossless SOF, truncated segments and missing EOI', () => {
    const valid = jpeg(), repeated = concat(valid.subarray(0, 2), valid.subarray(2, 15), valid.subarray(2));
    expect(() => inspectImageHeader(repeated, 'image/jpeg')).toThrow(/重复/);
    expect(() => inspectImageHeader(jpeg(10, 10, 0xC3), 'image/jpeg')).toThrow(/仅支持/);
    expect(() => inspectImageHeader(valid.subarray(0, 10), 'image/jpeg')).toThrow(/越界/);
    expect(() => inspectImageHeader(valid.subarray(0, valid.length - 2), 'image/jpeg')).toThrow();
    expect(() => inspectImageHeader(concat(valid, jpeg()), 'image/jpeg')).toThrow(/多个图像/);
  });
  it('reads lossy, lossless and extended static WebP headers', () => {
    expect(inspectImageHeader(webp(vp8(800, 600)), 'image/webp')).toEqual({ width: 800, height: 600 });
    expect(inspectImageHeader(webp(vp8l(1024, 768)), 'image/webp')).toEqual({ width: 1024, height: 768 });
    expect(inspectImageHeader(webp(vp8x(800, 600, 0x10), webpChunk('ALPH', new Uint8Array([0, 0])), vp8(800, 600)), 'image/webp')).toEqual({ width: 800, height: 600 });
  });
  it('rejects animated WebP and inconsistent or duplicate image dimensions', () => {
    expect(() => inspectImageHeader(webp(vp8x(10, 10, 2), vp8(10, 10)), 'image/webp')).toThrow(/动画/);
    expect(() => inspectImageHeader(webp(vp8x(10, 10), webpChunk('ANIM', new Uint8Array(6))), 'image/webp')).toThrow(/动画/);
    expect(() => inspectImageHeader(webp(vp8x(10, 10), vp8l(20, 20)), 'image/webp')).toThrow(/不一致/);
    expect(() => inspectImageHeader(webp(vp8(10, 10), vp8l(10, 10)), 'image/webp')).toThrow(/无损头/);
  });
  it('rejects malformed WebP RIFF lengths, reserved bits and truncated bitstream headers', () => {
    const invalidLength = webp(vp8(10, 10)); invalidLength[4]++;
    expect(() => inspectImageHeader(invalidLength, 'image/webp')).toThrow(/RIFF/);
    expect(() => inspectImageHeader(webp(vp8x(10, 10, 1), vp8(10, 10)), 'image/webp')).toThrow(/扩展头/);
    expect(() => inspectImageHeader(webp(webpChunk('VP8L', new Uint8Array([0x2F, 0, 0]))), 'image/webp')).toThrow(/无损头/);
  });
});
