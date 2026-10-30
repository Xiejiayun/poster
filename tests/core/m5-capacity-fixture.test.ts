import { createHash } from 'node:crypto';
import { crc32, inflateSync } from 'node:zlib';
import { Zlib } from 'fflate';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PDF_WRITER_LIMITS } from '../../packages/view-poster/src/pdf-writer.js';
import { M5_CAPACITY_FIXTURE, M5_LOSSLESS_CAPACITY_FIXTURE, m5CapacityPng, m5CapacityScene,
  m5LosslessCapacityPng, m5LosslessCapacityScene } from '../fixtures/m5/pdf-capacity.js';

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function pixelsFromPng(png: Buffer, channels: 3 | 4): Buffer {
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const data: Buffer[] = []; let width = 0, height = 0;
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset), kind = png.toString('ascii', offset + 4, offset + 8);
    const body = png.subarray(offset + 8, offset + 8 + length);
    expect(crc32(png.subarray(offset + 4, offset + 8 + length))).toBe(png.readUInt32BE(offset + 8 + length));
    if (kind === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      expect([...body.subarray(8)]).toEqual([8, channels === 3 ? 2 : 6, 0, 0, 0]);
    } else if (kind === 'IDAT') data.push(body);
    offset += length + 12;
  }
  expect([width, height]).toEqual([1280, 960]);
  const raw = inflateSync(Buffer.concat(data)), stride = 1 + width * channels;
  expect(raw.length).toBe(height * stride);
  const pixels = Buffer.alloc(width * height * channels);
  for (let row = 0; row < height; row++) {
    if (raw[row * stride] !== 0) throw new Error('Capacity fixture must retain PNG filter 0');
    raw.copy(pixels, row * width * channels, row * stride + 1, (row + 1) * stride);
  }
  return pixels;
}

describe('M5 frozen PDF capacity fixtures', () => {
  it('preserves the original opaque PNG and Chromium calibration parameters', () => {
    expect(M5_CAPACITY_FIXTURE).toEqual({ seed: 0x5EEDC0DE, width: 1280, height: 960, pageCount: 12, singletonImages: 5, quality: 1,
      pngBytes: 3_687_983, pngSha256: 'd28e35d7b07fe21f6015bebc9ec37b6dd6a26e329c20612b86beacf14d080c66' });
    const png = m5CapacityPng();
    expect(png.length).toBe(3_687_983);
    expect(sha256(png)).toBe('d28e35d7b07fe21f6015bebc9ec37b6dd6a26e329c20612b86beacf14d080c66');
    expect(pixelsFromPng(png, 3).length).toBe(1280 * 960 * 3);
    const pages = m5CapacityScene();
    expect(pages.pageOrder).toEqual(Array.from({ length: 12 }, (_, index) => `capacity-${index + 1}`));
    expect(Object.keys(pages.elements)).toHaveLength(12);
    const singleton = m5CapacityScene(true);
    expect(singleton.pageOrder).toEqual(['capacity-1']);
    expect(Object.values(singleton.elements).map(element => [element.transform, element.width, element.height]))
      .toEqual(Array.from({ length: 5 }, (_, index) => [[1, 0, 0, 1, 5 + index * 62, 16], 60, 45]));
  });

  it('freezes one nonopaque black pixel and proves the real compressed RGB payload exceeds the file limit', () => {
    const fixture = M5_LOSSLESS_CAPACITY_FIXTURE, png = m5LosslessCapacityPng();
    expect(fixture).toEqual({ assetId: 'noise-lossless', seed: 0x5EEDC0DE, width: 1280, height: 960, pageCount: 1, singletonImages: 5, quality: 1,
      pngBytes: 4_916_973, pngSha256: '6a6d554556d9f059f90b2cfe6048392d07bdbb66a729b39d8f89b509d3f1bd53', rgbCompressedBytes: 3_692_307 });
    expect(png.length).toBe(fixture.pngBytes); expect(sha256(png)).toBe(fixture.pngSha256);
    const rgba = pixelsFromPng(png, 4), originalRgb = pixelsFromPng(m5CapacityPng(), 3);
    const rgb = Buffer.alloc(fixture.width * fixture.height * 3), alpha = Buffer.alloc(fixture.width * fixture.height);
    for (let pixel = 0; pixel < alpha.length; pixel++) {
      rgb.set(rgba.subarray(pixel * 4, pixel * 4 + 3), pixel * 3); alpha[pixel] = rgba[pixel * 4 + 3]!;
    }
    expect([...rgb.subarray(0, 3)]).toEqual([0, 0, 0]);
    expect(rgb.subarray(3).equals(originalRgb.subarray(3))).toBe(true);
    expect(alpha[0]).toBe(128); expect(alpha.subarray(1).every(value => value === 255)).toBe(true);

    // Use the writer's actual streaming codec and row schedule, not raw RGB
    // size or native JPEG output. SMask and PDF overhead only add more bytes.
    const rows = Math.floor(64 * 1024 / (fixture.width * 3)); expect(rows).toBe(17);
    let compressedBytes = 0;
    const codec = new Zlib({ level: 6, mem: 4 }, bytes => { compressedBytes += bytes.length; });
    for (let row = 0; row < fixture.height; row += rows) {
      const end = Math.min(row + rows, fixture.height);
      codec.push(rgb.subarray(row * fixture.width * 3, end * fixture.width * 3), end === fixture.height);
    }
    expect(compressedBytes).toBe(fixture.rgbCompressedBytes);
    expect(DEFAULT_PDF_WRITER_LIMITS.maxFileBytes).toBe(16 * 1024 * 1024);
    expect(fixture.singletonImages * compressedBytes).toBeGreaterThan(DEFAULT_PDF_WRITER_LIMITS.maxFileBytes);
  });

  it('uses a distinct immutable asset identity while retaining all five photo placements', () => {
    const opaque = m5CapacityScene(true), lossless = m5LosslessCapacityScene();
    expect(lossless.assets).not.toHaveProperty('noise');
    expect(lossless.assets[M5_LOSSLESS_CAPACITY_FIXTURE.assetId]).toEqual({ mediaType: 'image/png', width: 1280, height: 960,
      byteLength: M5_LOSSLESS_CAPACITY_FIXTURE.pngBytes });
    expect(lossless.pageOrder).toHaveLength(M5_LOSSLESS_CAPACITY_FIXTURE.pageCount);
    expect(Object.keys(lossless.elements)).toHaveLength(M5_LOSSLESS_CAPACITY_FIXTURE.singletonImages);
    const normalized = structuredClone(lossless);
    for (const element of Object.values(normalized.elements)) {
      expect(element.type).toBe('image');
      if (element.type === 'image') {
        expect(element.assetId).toBe('noise-lossless'); element.assetId = 'noise';
      }
    }
    expect({ ...normalized, assets: opaque.assets }).toEqual(opaque);
    expect(m5CapacityScene(true)).toEqual(opaque);
  });
});
