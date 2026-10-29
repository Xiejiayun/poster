import { describe, expect, it } from 'vitest';
import { base64ToBytes, bytesToBase64, exportNativePoster, importNativePoster, sha256Hex } from '@unidocs/doctype-poster';
import { m5CapacityPng, m5CapacityScene, M5_CAPACITY_FIXTURE } from '../fixtures/m5/pdf-capacity.js';

describe('native asset Base64 admission', () => {
  it.each(['', 'Zg==', 'Zm8=', 'Zm9v', '+///', 'AB==', 'AAB='])('retains the existing accepted syntax: %s', value => {
    expect(base64ToBytes(value)).toEqual(Uint8Array.from(Buffer.from(value, 'base64')));
  });
  it.each(['A', 'AA', 'AAA', 'A===', '====', '=AAA', 'AA=A', 'AA==AAAA', 'AA-=', 'AA_=', 'AA\n=', 'AA =', 'AAé='])('rejects malformed padding or alphabet: %s', value => {
    expect(() => base64ToBytes(value)).toThrow('素材 Base64 无效');
  });
  it('round-trips an actual legal 3.69 MB PNG through the complete native format', async () => {
    const png = m5CapacityPng(), scene = m5CapacityScene();
    const file = await exportNativePoster(scene, { noise: png });
    const imported = await importNativePoster(file);
    expect(imported.scene).toEqual(scene);
    expect(imported.assets.noise.length).toBe(M5_CAPACITY_FIXTURE.pngBytes);
    expect(await sha256Hex(imported.assets.noise)).toBe(M5_CAPACITY_FIXTURE.pngSha256);
  });
  it('rejects invalid characters at either end of a large payload without a stack overflow', () => {
    const encoded = bytesToBase64(m5CapacityPng());
    expect(() => base64ToBytes('?' + encoded.slice(1))).toThrow('素材 Base64 无效');
    expect(() => base64ToBytes(encoded.slice(0, -1) + '?')).toThrow('素材 Base64 无效');
  });
});
