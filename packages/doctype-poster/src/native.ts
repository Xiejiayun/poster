import type { SBlob } from '@unidocs/protocol';
import { isSBlob } from '@unidocs/svalue-codec';
import { clonePoster, POSTER_LIMITS, posterLimitsForVersion, toDraftScene, type LocalAssetBytes, type PosterDraftScene, type PosterSnapshot, type PosterSchemaVersion } from './model.js';
import { assertPosterScene, assertPosterSnapshot } from './validation.js';
import { migratePosterScene } from './migrations.js';
import { assertPosterSnapshotFitsHost } from './snapshot-budget.js';
import { collectResourceEntries, type DraftResourceEntry } from './resources.js';

export const POSTER_NATIVE_CONTENT_TYPE = 'application/vnd.unidocs.poster+json';
export type FontSourcesValidator = (scene: PosterDraftScene, resources: LocalAssetBytes) => Promise<void>;
export interface ResourceAdmissionOptions { validateFontSources?: FontSourcesValidator }
export type ResourceReadDescriptor = DraftResourceEntry & { blob: SBlob };

/** Structure and byte ownership are synchronous; parsing font bytes is an explicit async boundary. */
export async function admitPosterFontSources(scene: PosterDraftScene, assets: LocalAssetBytes, options: ResourceAdmissionOptions = {}): Promise<void> {
  if (scene.schemaVersion !== 4 || Object.keys(scene.fontSources).length === 0) return;
  if (!options.validateFontSources) throw new Error('字体准入服务尚未就绪，不能采用此海报。');
  const owned = clonePoster(scene); assertPosterScene(owned);
  const resources = Object.fromEntries(collectResourceEntries(owned).map(entry => {
    const bytes = assets[entry.id];
    if (!(bytes instanceof Uint8Array)) throw new Error(`素材字节缺失：${entry.id}`);
    return [entry.id, Uint8Array.from(bytes)];
  }));
  validateAssetBytes(owned, resources);
  for (const [id, source] of Object.entries(owned.fontSources)) {
    const bytes = resources[id];
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== source.byteLength || await sha256Hex(bytes) !== source.digest) throw new Error(`字体源摘要或字节不一致：${id}`);
  }
  // A validator cannot mutate the bytes subsequently uploaded or adopted.
  await options.validateFontSources(owned, resources);
}

function ownedResources(scene: PosterDraftScene, assets: LocalAssetBytes): { scene: PosterDraftScene; assets: LocalAssetBytes } {
  validateAssetBytes(scene, assets);
  const owned = clonePoster(scene);
  assertPosterScene(owned);
  const bytes = Object.fromEntries(collectResourceEntries(owned).map(entry => [entry.id, Uint8Array.from(assets[entry.id])]));
  validateAssetBytes(owned, bytes);
  return { scene: owned, assets: bytes };
}

export function validateAssetBytes(scene: PosterDraftScene, assets: LocalAssetBytes): void {
  assertPosterScene(scene);
  const limits = posterLimitsForVersion(scene.schemaVersion);
  let total = 0;
  for (const entry of collectResourceEntries(scene)) {
    const bytes = assets[entry.id];
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== entry.metadata.byteLength) throw new Error(`素材字节缺失或长度不符：${entry.id}`);
    const maximum = entry.kind === 'font' && scene.schemaVersion === 4 ? posterLimitsForVersion(4).fontSourceBytes : limits.assetBytes;
    if (bytes.byteLength > maximum) throw new Error('单个素材超过字节预算');
    total += bytes.byteLength;
  }
  if (total > limits.totalAssetBytes) throw new Error('素材总字节预算超限');
}
export async function materializePosterSnapshot(scene: PosterDraftScene, assets: LocalAssetBytes, store: (bytes: Uint8Array, mediaType: string) => Promise<SBlob>, options: ResourceAdmissionOptions = {}): Promise<PosterSnapshot> {
  assertPosterSnapshotFitsHost(scene);
  const owned = ownedResources(scene, assets), frozen = owned.scene, frozenBytes = owned.assets;
  await admitPosterFontSources(frozen, frozenBytes, options);
  const result: PosterSnapshot = frozen.schemaVersion === 4 ? { ...frozen, assets: {}, fontSources: {} } : { ...frozen, assets: {} };
  for (const entry of collectResourceEntries(frozen)) {
    const blob = await store(Uint8Array.from(frozenBytes[entry.id]), entry.metadata.mediaType); if (!isSBlob(blob)) throw new Error('素材存储未返回 SDK SBlob');
    if (entry.kind === 'image') result.assets[entry.id] = { ...entry.metadata, blob };
    else {
      if (result.schemaVersion !== 4) throw new Error('旧版场景不能保存字体源。');
      result.fontSources[entry.id] = { ...entry.metadata, blob };
    }
  }
  assertPosterSnapshot(result); assertPosterSnapshotFitsHost(result); return result;
}
export async function hydratePosterSnapshot(snapshot: PosterSnapshot, read: (entry: ResourceReadDescriptor) => Promise<Uint8Array>, options: ResourceAdmissionOptions = {}): Promise<{ scene: PosterDraftScene; assets: LocalAssetBytes }> {
  assertPosterSnapshot(snapshot); const owned = clonePoster(snapshot); assertPosterSnapshot(owned);
  const scene = toDraftScene(owned), assets: LocalAssetBytes = {};
  const draftEntries = new Map(collectResourceEntries(scene).map(entry => [entry.id, entry]));
  for (const entry of collectResourceEntries(owned)) {
    const descriptor = { ...draftEntries.get(entry.id)!, blob: entry.metadata.blob };
    assets[entry.id] = Uint8Array.from(await read(descriptor));
  }
  validateAssetBytes(scene, assets); await admitPosterFontSources(scene, assets, options); return { scene, assets };
}
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''; for (let start = 0; start < bytes.length; start += 32768) binary += String.fromCharCode(...bytes.subarray(start, start + 32768)); return btoa(binary);
}
export function base64ToBytes(value: string): Uint8Array {
  if (value.length % 4 !== 0) throw new Error('素材 Base64 无效');
  const end = value.length - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
  // A repeated four-character regex group can exhaust the JS regexp stack on
  // valid multi-megabyte assets. Scan the same alphabet/padding with constant stack.
  for (let i = 0; i < end; i++) {
    const code = value.charCodeAt(i);
    if (!((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 43 || code === 47)) throw new Error('素材 Base64 无效');
  }
  const binary = atob(value), bytes = new Uint8Array(binary.length); for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i); return bytes;
}
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes.slice().buffer); return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function exportNativePoster(scene: PosterDraftScene, assets: LocalAssetBytes, options: ResourceAdmissionOptions = {}): Promise<Uint8Array> {
  const owned = ownedResources(scene, assets), frozenScene = owned.scene, frozenBytes = owned.assets, embedded: Record<string, { sha256: string; data: string }> = {};
  await admitPosterFontSources(frozenScene, frozenBytes, options);
  for (const { id } of collectResourceEntries(frozenScene)) embedded[id] = { sha256: await sha256Hex(frozenBytes[id]!), data: bytesToBase64(frozenBytes[id]!) };
  const bytes = new TextEncoder().encode(JSON.stringify({ format: 'unidocs-poster', version: frozenScene.schemaVersion, scene: frozenScene, assets: embedded }));
  if (bytes.byteLength > posterLimitsForVersion(frozenScene.schemaVersion).nativeBytes) throw new Error('海报文件超过字节预算'); return bytes;
}
export async function importNativePoster(bytes: Uint8Array, options: ResourceAdmissionOptions & { targetVersion?: PosterSchemaVersion } = {}): Promise<{ scene: PosterDraftScene; assets: LocalAssetBytes }> {
  if (!(bytes instanceof Uint8Array) || bytes.length > POSTER_LIMITS.nativeBytes) throw new Error('海报文件超过字节预算');
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('海报文件格式无效');
  const file = value as Record<string, unknown>;
  if (file.format !== 'unidocs-poster' || ![1, 2, 3, 4].includes(file.version as number) || Object.keys(file).sort().join(',') !== 'assets,format,scene,version') throw new Error('未知海报文件版本或字段');
  assertPosterScene(file.scene); const scene = file.scene;
  if (file.version !== scene.schemaVersion) throw new Error('海报文件与场景版本不一致');
  if (!file.assets || typeof file.assets !== 'object' || Array.isArray(file.assets)) throw new Error('素材表无效');
  const records = file.assets as Record<string, unknown>;
  const resources = collectResourceEntries(scene);
  if (Object.keys(records).sort().join(',') !== resources.map(entry => entry.id).sort().join(',')) throw new Error('素材文件列表不匹配');
  const assets: LocalAssetBytes = {};
  for (const { id, metadata } of resources) {
    const entry = records[id]; if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`素材记录无效：${id}`);
    const record = entry as Record<string, unknown>;
    if (Object.keys(record).sort().join(',') !== 'data,sha256' || typeof record.data !== 'string' || typeof record.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(record.sha256)) throw new Error(`素材记录无效：${id}`);
    if (record.data.length !== Math.ceil(metadata.byteLength / 3) * 4) throw new Error(`素材长度不匹配：${id}`);
    const content = base64ToBytes(record.data); if (await sha256Hex(content) !== record.sha256) throw new Error(`素材摘要校验失败：${id}`); assets[id] = content;
  }
  validateAssetBytes(scene, assets);
  await admitPosterFontSources(scene, assets, options);
  if (options.targetVersion !== undefined && options.targetVersion !== 1 && options.targetVersion !== 2 && options.targetVersion !== 3 && options.targetVersion !== 4) throw new Error('未知海报目标版本');
  return { scene: options.targetVersion === undefined ? scene : migratePosterScene(scene, options.targetVersion), assets };
}
