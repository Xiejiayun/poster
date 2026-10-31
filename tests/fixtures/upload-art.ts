import { crc32, deflateSync } from 'node:zlib';

/** Ordinary sRGB upload/crop fixture, independent of browser PNG metadata. */
export function uploadArtPng(): Buffer {
  const width = 600, height = 400, stride = width * 4 + 1;
  const raw = Buffer.alloc(height * stride), header = Buffer.alloc(13);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const color = (x + .5 - 300) ** 2 + (y + .5 - 200) ** 2 <= 100 ** 2
      ? [255, 245, 223] : x < 200 ? [226, 167, 71] : x >= 400 ? [219, 107, 67] : [45, 102, 82];
    const offset = y * stride + 1 + x * 4;
    raw[offset] = color[0]; raw[offset + 1] = color[1]; raw[offset + 2] = color[2]; raw[offset + 3] = 255;
  }
  const chunk = (name: string, data: Buffer) => {
    const kind = Buffer.from(name), size = Buffer.alloc(4), checksum = Buffer.alloc(4);
    size.writeUInt32BE(data.length); checksum.writeUInt32BE(crc32(Buffer.concat([kind, data])));
    return Buffer.concat([size, kind, data, checksum]);
  };
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('sRGB', Buffer.from([0])), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
