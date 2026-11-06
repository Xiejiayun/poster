import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, type Zippable } from 'fflate';
import identity from '../packages/view-poster/assets/food-dining-v1/identity.json' with { type: 'json' };
import { validateImageHeader } from '../packages/doctype-poster/src/image-header.ts';

export const FOOD_ASSET_PACK_LIMITS = Object.freeze({ bytes: 64 * 1024 * 1024, entries: 600, jsonBytes: 2 * 1024 * 1024 });
export interface FoodAssetImage {
  file: string; mediaType: 'image/webp'; width: number; height: number; byteLength: number; sha256: string;
}
export interface FoodAssetResource extends FoodAssetImage {
  id: string; name: string; category: string; tags: string[]; style: string;
  type: 'photography' | 'illustration_2d' | 'realistic_cutout' | 'render_3d';
  transparent: boolean; thumbnail: FoodAssetImage;
}
export interface FoodAssetPackManifest {
  version: 1; id: 'food-dining-v1'; name: string; assets: FoodAssetResource[];
  provenanceFile: 'provenance.json'; provenanceSha256: string;
  promptsFile: 'prompts.json'; promptsSha256: string;
}
export interface FoodAssetPackIdentity { id: string; assetCount: number; manifestSha256: string }
export interface FoodAssetPackBuild { path: string; byteLength: number; sha256: string; assetCount: number; entryCount: number }

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const shaPattern = /^[a-f0-9]{64}$/;
const decoder = new TextDecoder('utf-8', { fatal: true });
function fail(message: string): never { throw new Error(`Food asset pack: ${message}`); }
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, min: number, max: number): value is number => Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
function safeText(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
}
function json(bytes: Uint8Array | undefined, name: string): unknown {
  if (!bytes || bytes.length > FOOD_ASSET_PACK_LIMITS.jsonBytes) fail(`missing or oversized ${name}`);
  try { return JSON.parse(decoder.decode(bytes)); } catch { return fail(`invalid JSON in ${name}`); }
}
function imageMetadata(value: unknown, file: string): asserts value is FoodAssetImage {
  if (!record(value) || value.file !== file || value.mediaType !== 'image/webp' || !integer(value.width, 1, 4096)
    || !integer(value.height, 1, 4096) || value.width * value.height > 16_000_000
    || !integer(value.byteLength, 1, 5 * 1024 * 1024) || typeof value.sha256 !== 'string' || !shaPattern.test(value.sha256)) fail(`invalid image metadata for ${file}`);
}
function manifestFromBytes(bytes: Uint8Array, expected: FoodAssetPackIdentity): FoodAssetPackManifest {
  if (expected.id !== 'food-dining-v1' || expected.assetCount !== 243 || !shaPattern.test(expected.manifestSha256)
    || digest(bytes) !== expected.manifestSha256) fail('manifest does not match the pinned identity');
  const value = json(bytes, 'manifest.json');
  if (!record(value) || value.version !== 1 || value.id !== expected.id || !safeText(value.name, 200)
    || value.provenanceFile !== 'provenance.json' || value.promptsFile !== 'prompts.json'
    || typeof value.provenanceSha256 !== 'string' || !shaPattern.test(value.provenanceSha256)
    || typeof value.promptsSha256 !== 'string' || !shaPattern.test(value.promptsSha256)
    || !Array.isArray(value.assets) || value.assets.length !== expected.assetCount) fail('invalid manifest');
  const ids = new Set<string>();
  for (const asset of value.assets) {
    if (!record(asset) || typeof asset.id !== 'string' || !/^[a-z0-9-]{1,120}$/.test(asset.id) || ids.has(asset.id)
      || !safeText(asset.name, 200) || !safeText(asset.category, 100) || !safeText(asset.style, 600)
      || !Array.isArray(asset.tags) || asset.tags.length > 16 || asset.tags.some(tag => !safeText(tag, 600))
      || !['photography', 'illustration_2d', 'realistic_cutout', 'render_3d'].includes(String(asset.type))
      || typeof asset.transparent !== 'boolean') fail('invalid or duplicate asset');
    ids.add(asset.id);
    imageMetadata(asset, `images/${asset.id}.webp`);
    imageMetadata(asset.thumbnail, `thumbnails/${asset.id}.webp`);
    if (asset.thumbnail.width > 192 || asset.thumbnail.height > 192) fail(`oversized thumbnail: ${asset.id}`);
  }
  return value as unknown as FoodAssetPackManifest;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 255]! ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
function safePackPath(path: string): boolean {
  return /^(manifest|provenance|prompts)\.json$/.test(path) || /^(images|thumbnails)\/[a-z0-9-]{1,120}\.webp$/.test(path);
}

/** Read the bounded STORE format before admitting any entry. No decompression or extraction occurs. */
function storedZipFiles(bytes: Uint8Array): Map<string, Uint8Array> {
  if (!bytes.length || bytes.length >= FOOD_ASSET_PACK_LIMITS.bytes) fail('ZIP must be smaller than 64 MiB');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset: number) => view.getUint16(offset, true), u32 = (offset: number) => view.getUint32(offset, true);
  const files = new Map<string, Uint8Array>();
  const entries: { name: string; offset: number; length: number; crc: number; flags: number }[] = [];
  let offset = 0;
  while (offset + 30 <= bytes.length && u32(offset) === 0x04034b50) {
    const flags = u16(offset + 6), method = u16(offset + 8), crc = u32(offset + 14), length = u32(offset + 18);
    const nameLength = u16(offset + 26), extraLength = u16(offset + 28), dataOffset = offset + 30 + nameLength + extraLength;
    if (flags & ~0x0800 || method !== 0 || u32(offset + 22) !== length || extraLength !== 0 || !nameLength || dataOffset + length > bytes.length) fail('invalid STORE entry');
    const name = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    if (!safePackPath(name) || files.has(name)) fail('unsafe or duplicate ZIP path');
    const content = bytes.subarray(dataOffset, dataOffset + length);
    if (crc32(content) !== crc) fail(`ZIP CRC mismatch: ${name}`);
    files.set(name, content); entries.push({ name, offset, length, crc, flags });
    if (entries.length >= FOOD_ASSET_PACK_LIMITS.entries) fail('too many ZIP entries');
    offset = dataOffset + length;
  }
  const centralStart = offset;
  for (const entry of entries) {
    if (offset + 46 > bytes.length || u32(offset) !== 0x02014b50) fail('missing ZIP central directory');
    const nameLength = u16(offset + 28), extraLength = u16(offset + 30), commentLength = u16(offset + 32);
    if (offset + 46 + nameLength + extraLength + commentLength > bytes.length || u16(offset + 8) !== entry.flags
      || u16(offset + 10) !== 0 || u32(offset + 16) !== entry.crc || u32(offset + 20) !== entry.length || u32(offset + 24) !== entry.length
      || extraLength !== 0 || commentLength !== 0 || u16(offset + 34) !== 0 || u32(offset + 38) !== 0 || u32(offset + 42) !== entry.offset
      || decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength)) !== entry.name) fail('inconsistent ZIP central directory');
    offset += 46 + nameLength;
  }
  if (!entries.length || offset + 22 !== bytes.length || u32(offset) !== 0x06054b50 || u16(offset + 4) !== 0 || u16(offset + 6) !== 0
    || u16(offset + 8) !== entries.length || u16(offset + 10) !== entries.length || u32(offset + 12) !== offset - centralStart
    || u32(offset + 16) !== centralStart || u16(offset + 20) !== 0) fail('invalid ZIP end record');
  return files;
}

function validateFiles(files: ReadonlyMap<string, Uint8Array>, expected: FoodAssetPackIdentity): FoodAssetPackManifest {
  const manifestBytes = files.get('manifest.json');
  if (!manifestBytes) fail('missing manifest');
  const manifest = manifestFromBytes(manifestBytes, expected);
  const allowed = new Set(['manifest.json', manifest.provenanceFile, manifest.promptsFile]);
  for (const asset of manifest.assets) {
    for (const metadata of [asset, asset.thumbnail]) {
      const bytes = files.get(metadata.file); allowed.add(metadata.file);
      if (!bytes || bytes.length !== metadata.byteLength || digest(bytes) !== metadata.sha256) fail(`image identity mismatch: ${metadata.file}`);
      validateImageHeader(bytes, metadata.mediaType, metadata);
    }
  }
  if (files.size !== allowed.size || [...files.keys()].some(path => !allowed.has(path))) fail('missing or undeclared ZIP entries');
  for (const [file, sha] of [[manifest.provenanceFile, manifest.provenanceSha256], [manifest.promptsFile, manifest.promptsSha256]]) {
    const bytes = files.get(file);
    if (!bytes || digest(bytes) !== sha) fail(`metadata identity mismatch: ${file}`);
    const document = json(bytes, file);
    if (!record(document) || document.version !== 1 || document.id !== manifest.id || !Array.isArray(document.assets)
      || document.assets.length !== manifest.assets.length || document.assets.some((asset, index) => !record(asset) || asset.id !== manifest.assets[index]!.id)) fail(`metadata asset set mismatch: ${file}`);
  }
  return manifest;
}

/** Validate the official pack without writing to disk or trusting file extensions. */
export function validateFoodAssetPack(bytes: Uint8Array, expected: FoodAssetPackIdentity = identity): FoodAssetPackManifest {
  return validateFiles(storedZipFiles(bytes), expected);
}

/** Rebuild from committed, pinned derivatives; no original workspace, encoder, or network is required. */
export async function buildFoodAssetPack(root: string, outputFile = join(root, 'artifacts/food-dining-v1.poster-assets.zip')): Promise<FoodAssetPackBuild> {
  const source = join(root, 'packages/view-poster/assets/food-dining-v1');
  const sourceIdentity = json(await readFile(join(source, 'identity.json')), 'identity.json');
  if (!record(sourceIdentity) || sourceIdentity.id !== identity.id || sourceIdentity.assetCount !== identity.assetCount
    || sourceIdentity.manifestSha256 !== identity.manifestSha256) fail('source identity differs from the checked-in identity');
  const manifestBytes = await readFile(join(source, 'manifest.json'));
  const manifest = manifestFromBytes(manifestBytes, identity), files = new Map<string, Uint8Array>([['manifest.json', manifestBytes]]);
  for (const path of [manifest.provenanceFile, manifest.promptsFile, ...manifest.assets.flatMap(asset => [asset.file, asset.thumbnail.file])]) {
    files.set(path, await readFile(join(source, path)));
  }
  validateFiles(files, identity);
  const entries: Zippable = {};
  for (const name of [...files.keys()].sort()) entries[name] = [files.get(name)!, { level: 0, mtime: new Date(2026, 0, 1) }];
  const bytes = zipSync(entries, { level: 0 });
  validateFoodAssetPack(bytes);
  await mkdir(dirname(outputFile), { recursive: true }); await writeFile(outputFile, bytes);
  return { path: resolve(outputFile), byteLength: bytes.length, sha256: digest(bytes), assetCount: manifest.assets.length, entryCount: files.size };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(import.meta.dirname, '..');
  console.log(JSON.stringify(await buildFoodAssetPack(root, process.argv[2] ? resolve(process.argv[2]) : undefined), null, 2));
}
