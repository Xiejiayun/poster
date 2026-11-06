import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildFoodAssetPack } from '../../scripts/build-food-asset-pack.ts';
import { startFoodCatalogService } from '../../scripts/food-catalog-service.ts';
import manifest from '../../packages/view-poster/assets/food-dining-v1/manifest.json' with { type: 'json' };
import identity from '../../packages/view-poster/assets/food-dining-v1/identity.json' with { type: 'json' };

const root = resolve(import.meta.dirname, '../..');
const approved = { documentType: 'poster-test', viewBundleId: `vb_${'a'.repeat(64)}` };
let directory: string, archive: string, service: Awaited<ReturnType<typeof startFoodCatalogService>>;
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const query = (fields: Record<string, string> = {}) => new URLSearchParams({ catalogId: identity.id, variant: 'manifest', ...approved, ...fields });
const request = (fields: Record<string, string> = {}) => fetch(`${service.origin}/v1/catalog-assets?${query(fields)}`, { headers: { authorization: `Bearer ${service.token}` } });

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'poster-food-service-'));
  archive = join(directory, 'food.zip'); await buildFoodAssetPack(root, archive);
  service = await startFoodCatalogService(archive);
}, 30_000);
afterAll(async () => { await service?.dispose(); if (directory) await rm(directory, { recursive: true, force: true }); });

describe('approved local food catalog delivery', () => {
  it('requires its session token and an exact registered View approval', async () => {
    expect((await fetch(`${service.origin}/v1/catalog-assets?${query()}`)).status).toBe(401);
    expect((await fetch(`${service.origin}/v1/catalog-assets?${query()}`, { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    expect((await request()).status).toBe(403);
    expect(() => service.approve({ ...approved, documentType: '../poster' })).toThrow();
    expect(() => service.approve({ ...approved, viewBundleId: 'vb_unknown' })).toThrow();
    service.approve(approved);
    expect((await request({ documentType: 'poster-other' })).status).toBe(403);
    expect((await request({ viewBundleId: `vb_${'b'.repeat(64)}` })).status).toBe(403);
  });

  it('serves pinned metadata and only the requested image variant', async () => {
    service.approve(approved);
    const response = await request(), bytes = new Uint8Array(await response.arrayBuffer());
    expect(response.status).toBe(200); expect(response.headers.get('content-type')).toBe('application/json');
    expect(sha256(bytes)).toBe(identity.manifestSha256);
    expect(response.headers.get('x-unidocs-catalog-manifest-sha256')).toBe(identity.manifestSha256);
    expect(response.headers.get('x-unidocs-content-sha256')).toBe(sha256(bytes));
    expect(JSON.parse(new TextDecoder().decode(bytes)).assets).toHaveLength(243);
    const asset = manifest.assets.find(value => value.transparent)!;
    for (const variant of ['thumbnail', 'original'] as const) {
      const image = await request({ variant, assetId: asset.id }), actual = new Uint8Array(await image.arrayBuffer());
      const metadata = variant === 'original' ? asset : asset.thumbnail;
      expect(image.status).toBe(200); expect(image.headers.get('content-type')).toBe('image/webp');
      expect(actual.length).toBe(metadata.byteLength); expect(sha256(actual)).toBe(metadata.sha256);
      expect(image.headers.get('x-unidocs-content-sha256')).toBe(metadata.sha256);
    }
  });

  it('does not expose source files, arbitrary URLs, paths, or undeclared assets', async () => {
    service.approve(approved);
    const invalidQueries: Record<string, string>[] = [{ catalogId: 'another-catalog' }, { variant: 'source' }, { file: 'prompts.json' }, { url: 'http://example.test' }, { variant: 'original' }];
    for (const fields of invalidQueries) {
      expect((await request(fields)).status).toBe(400);
    }
    for (const assetId of ['../prompts.json', 'tableware-glass-teapot-cutout', 'unknown']) {
      expect((await request({ variant: 'original', assetId })).status).toBe(404);
    }
    const duplicate = await fetch(`${service.origin}/v1/catalog-assets?${query()}&catalogId=food-dining-v1`, { headers: { authorization: `Bearer ${service.token}` } });
    expect(duplicate.status).toBe(400);
    const post = await fetch(`${service.origin}/v1/catalog-assets?${query()}`, { method: 'POST', headers: { authorization: `Bearer ${service.token}` } });
    expect(post.status).toBe(405);
  });

  it('refuses to start with damaged or stale release bytes', async () => {
    const bytes = await readFile(archive); bytes[200] ^= 1;
    const damaged = join(directory, 'damaged.zip'); await writeFile(damaged, bytes);
    await expect(startFoodCatalogService(damaged)).rejects.toThrow();
  });
});
