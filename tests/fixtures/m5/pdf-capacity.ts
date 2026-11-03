import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { M5_CAPACITY_FIXTURE, M5_LOSSLESS_CAPACITY_FIXTURE } from './pdf-capacity-scene.js';
export { M5_CAPACITY_FIXTURE, M5_LOSSLESS_CAPACITY_FIXTURE, m5CapacityScene, m5LosslessCapacityScene } from './pdf-capacity-scene.js';

function m5PngChunk(name: string, data: Buffer): Buffer {
  const kind = Buffer.from(name), size = Buffer.alloc(4), checksum = Buffer.alloc(4);
  size.writeUInt32BE(data.length); checksum.writeUInt32BE(crc32(Buffer.concat([kind, data])));
  return Buffer.concat([size, kind, data, checksum]);
}
/** PNG filter 0 + stored DEFLATE blocks preserve the original frozen bytes. */
export function m5CapacityPng(): Buffer {
  const { width, height } = M5_CAPACITY_FIXTURE, stride = 1 + width * 3, raw = Buffer.alloc(height * stride);
  let state = M5_CAPACITY_FIXTURE.seed;
  for (let y = 0; y < height; y++) for (let x = 0; x < width * 3; x++) {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    raw[y * stride + 1 + x] = state >>> 24;
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), m5PngChunk('IHDR', header),
    m5PngChunk('IDAT', deflateSync(raw, { level: 0 })), m5PngChunk('IEND', Buffer.alloc(0))]);
  if (png.length !== M5_CAPACITY_FIXTURE.pngBytes || createHash('sha256').update(png).digest('hex') !== M5_CAPACITY_FIXTURE.pngSha256)
    throw new Error('The frozen M5 capacity PNG bytes changed');
  return png;
}

/** Fixed RGBA PNG: native JPEG quality cannot change this RGB+SMask input. */
export function m5LosslessCapacityPng(): Buffer {
  const { width, height } = M5_LOSSLESS_CAPACITY_FIXTURE, stride = 1 + width * 4, raw = Buffer.alloc(height * stride);
  let state = M5_LOSSLESS_CAPACITY_FIXTURE.seed;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const first = x === 0 && y === 0, offset = y * stride + 1 + x * 4;
    for (let channel = 0; channel < 3; channel++) {
      // Advance the original RGB sequence even for the one overridden pixel.
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
      raw[offset + channel] = first ? 0 : state >>> 24;
    }
    // Black survives premultiplication exactly; every other RGB pixel is opaque.
    raw[offset + 3] = first ? 128 : 255;
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), m5PngChunk('IHDR', header),
    m5PngChunk('IDAT', deflateSync(raw, { level: 0 })), m5PngChunk('IEND', Buffer.alloc(0))]);
  if (png.length !== M5_LOSSLESS_CAPACITY_FIXTURE.pngBytes || createHash('sha256').update(png).digest('hex') !== M5_LOSSLESS_CAPACITY_FIXTURE.pngSha256)
    throw new Error('The frozen M5 lossless capacity PNG bytes changed');
  return png;
}
