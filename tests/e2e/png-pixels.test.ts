import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { zlibSync } from 'fflate';
import { chromium, firefox, webkit } from 'playwright';
import { assertSamePngPixels } from './png-pixels.ts';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function chunk(kind: string, data: Uint8Array): Buffer {
  const result = Buffer.alloc(data.length + 12); result.writeUInt32BE(data.length); result.write(kind, 4, 'ascii'); result.set(data, 8);
  let crc = 0xFFFFFFFF;
  for (const byte of result.subarray(4, -4)) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0); }
  result.writeUInt32BE((crc ^ 0xFFFFFFFF) >>> 0, result.length - 4); return result;
}
/** Independent unfiltered RGBA fixture; no product renderer creates expected pixels. */
function png(width: number, height: number, rgba: Uint8Array, metadata = 1): Buffer {
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const scanlines = Buffer.alloc((width * 4 + 1) * height);
  for (let row = 0; row < height; row++) scanlines.set(rgba.subarray(row * width * 4, (row + 1) * width * 4), row * (width * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('sRGB', new Uint8Array([0])),
    chunk('IDAT', zlibSync(scanlines)), chunk('deBG', new Uint8Array(16).fill(metadata)), chunk('IEND', new Uint8Array())]);
}

describe('exact PNG pixels across browser encoder metadata', () => {
  for (const type of [chromium, firefox, webkit]) {
    it(`${type.name()}: ignores metadata only and rejects channel, size and container damage`, async () => {
      const browser = await type.launch({ headless: true, ...(type === firefox && process.platform === 'win32' ? { executablePath: await realpath(type.executablePath()) } : {}) });
      try {
        const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
        try {
          const requests: string[] = [], errors: string[] = [];
          await context.route('**/*', route => { requests.push(route.request().url()); return route.abort(); });
          const page = await context.newPage();
          page.on('pageerror', error => errors.push(error.message));
          page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
          const rgba = Uint8Array.from([17, 34, 51, 255, 68, 85, 102, 255]);
          const baseline = png(2, 1, rgba), metadataChanged = png(2, 1, rgba, 2);
          expect(baseline.equals(metadataChanged)).toBe(false);
          const evidence = await assertSamePngPixels(page, baseline, metadataChanged, 'metadata fixture');
          expect(evidence).toEqual({ width: 2, height: 1, colorSpace: 'srgb', comparedChannels: 8, differingChannels: 0,
            expectedPngSha256: hash(baseline), actualPngSha256: hash(metadataChanged), expectedRgbaSha256: hash(rgba), actualRgbaSha256: hash(rgba) });
          for (let channel = 0; channel < 4; channel++) {
            const changed = Uint8Array.from(rgba); changed[channel] ^= 1;
            await expect(assertSamePngPixels(page, baseline, png(2, 1, changed), `one channel ${channel}`)).rejects.toThrow(/Every RGBA channel must match/);
          }
          // Equal channel count cannot hide transposed dimensions.
          await expect(assertSamePngPixels(page, baseline, png(1, 2, rgba), 'changed dimensions')).rejects.toThrow(/PNG dimensions must match/);
          const corrupt = Buffer.from(metadataChanged); corrupt[corrupt.length - 17] ^= 1;
          await expect(assertSamePngPixels(page, baseline, corrupt, 'corrupt metadata')).rejects.toThrow(/CRC/);
          await expect(assertSamePngPixels(page, baseline, metadataChanged.subarray(0, -1), 'truncated PNG')).rejects.toThrow();
          expect(requests).toEqual([]); expect(errors).toEqual([]);
        } finally { await context.close(); }
      } finally { await browser.close(); }
    }, 60_000);
  }
});
