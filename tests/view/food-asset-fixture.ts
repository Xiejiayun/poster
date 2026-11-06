import { createHash } from 'node:crypto';
import type { FoodAssetManifest } from '../../packages/view-poster/src/food-asset-pack.js';

/** Complete 1×1 WebP bytes isolate insertion transactions from the approved catalog. */
export const foodWebp = Uint8Array.from(Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64'));
export const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export function foodManifest(): FoodAssetManifest {
  const image = { mediaType: 'image/webp' as const, width: 1, height: 1, byteLength: foodWebp.length, sha256: sha(foodWebp) };
  return { version: 1, id: 'food-dining-v1', name: '食品测试目录', provenanceFile: 'provenance.json', promptsFile: 'prompts.json',
    provenanceSha256: sha(new TextEncoder().encode('{"fixture":true}')), promptsSha256: sha(new TextEncoder().encode('[]')),
    assets: [{ ...image, id: 'test-food', name: '餐桌食物', category: '餐饮', tags: ['食物'], style: '摄影', type: 'photography', transparent: false,
      file: 'images/test-food.webp', thumbnail: { ...image, file: 'thumbnails/test-food.webp' } }] };
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
