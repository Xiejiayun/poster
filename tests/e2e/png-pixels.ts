import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { Page } from 'playwright';
import { validateImageHeader } from '@unidocs/doctype-poster';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Compare decoded appearance, not encoder metadata (Firefox adds a per-context
 * deBG chunk). Keep both downloaded identities and require every sRGB RGBA byte
 * to match. The existing PNG validator retains container/CRC and size gates.
 */
export async function assertSamePngPixels(page: Page, expected: Uint8Array, actual: Uint8Array, label: string) {
  const expectedSize = validateImageHeader(expected, 'image/png');
  const actualSize = validateImageHeader(actual, 'image/png');
  assert.deepEqual(actualSize, expectedSize, `PNG dimensions must match: ${label}`);
  const decoded = await page.evaluate(async ({ files, width, height }) => {
    const results: string[] = [];
    for (const base64 of files) {
      const image = new Image(), canvas = document.createElement('canvas');
      try {
        // Inline bytes work under Host CSP and WebKit offline interception.
        image.src = `data:image/png;base64,${base64}`; await image.decode();
        if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error('Decoded PNG dimensions differ from its validated header');
        canvas.width = width; canvas.height = height;
        const drawing = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
        if (!drawing) throw new Error('Cannot decode PNG RGBA');
        drawing.drawImage(image, 0, 0);
        const rgba = drawing.getImageData(0, 0, width, height).data;
        let binary = '';
        for (let offset = 0; offset < rgba.length; offset += 32768) binary += String.fromCharCode(...rgba.subarray(offset, offset + 32768));
        results.push(btoa(binary));
      } finally { canvas.width = canvas.height = 0; image.removeAttribute('src'); }
    }
    return results;
  }, { files: [Buffer.from(expected).toString('base64'), Buffer.from(actual).toString('base64')], ...expectedSize });
  const expectedRgba = Buffer.from(decoded[0], 'base64'), actualRgba = Buffer.from(decoded[1], 'base64');
  const comparedChannels = expectedSize.width * expectedSize.height * 4;
  assert.equal(expectedRgba.length, comparedChannels); assert.equal(actualRgba.length, comparedChannels);
  assert(expectedRgba.equals(actualRgba), `Every RGBA channel must match: ${label}`);
  return { ...expectedSize, colorSpace: 'srgb' as const, comparedChannels, differingChannels: 0,
    expectedPngSha256: digest(expected), actualPngSha256: digest(actual),
    expectedRgbaSha256: digest(expectedRgba), actualRgbaSha256: digest(actualRgba) };
}
