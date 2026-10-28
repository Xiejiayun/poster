import type { SBlob } from '@unidocs/protocol';
import { isSBlob } from '@unidocs/svalue-codec';
import { clonePoster, POSTER_LIMITS, posterLimitsForVersion, toDraftScene, type LocalAssetBytes, type PosterDraftScene, type PosterSnapshot, type PosterSchemaVersion } from './model.js';
import { assertPosterScene, assertPosterSnapshot } from './validation.js';
import { migratePosterSceneToV2 } from './migrations.js';
import { assertPosterSnapshotFitsHost } from './snapshot-budget.js';

export const POSTER_NATIVE_CONTENT_TYPE = 'application/vnd.unidocs.poster+json';
export function validateAssetBytes(scene: PosterDraftScene, assets: LocalAssetBytes): void {
  assertPosterScene(scene);
  const limits = posterLimitsForVersion(scene.schemaVersion);
  let total = 0;
  for (const [id, asset] of Object.entries(scene.assets)) {
    const bytes = assets[id];
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== asset.byteLength) throw new Error(`素材字节缺失或长度不符：${id}`);
    if (bytes.byteLength > limits.assetBytes) throw new Error('单个素材超过字节预算');
    total += bytes.byteLength;
  }
  if (total > limits.totalAssetBytes) throw new Error('素材总字节预算超限');
}
export async function materializePosterSnapshot(scene: PosterDraftScene, assets: LocalAssetBytes, store: (bytes: Uint8Array, mediaType: string) => Promise<SBlob>): Promise<PosterSnapshot> {
  assertPosterSnapshotFitsHost(scene);
  validateAssetBytes(scene, assets); const frozen = clonePoster(scene), frozenBytes = Object.fromEntries(Object.keys(scene.assets).map(id => [id, assets[id]!.slice()])), result: PosterSnapshot = { ...frozen, assets: {} };
  for (const [id, metadata] of Object.entries(frozen.assets)) {
    const blob = await store(frozenBytes[id]!, metadata.mediaType); if (!isSBlob(blob)) throw new Error('素材存储未返回 SDK SBlob');
    result.assets[id] = { ...metadata, blob };
  }
  assertPosterSnapshot(result); assertPosterSnapshotFitsHost(result); return result;
}
export async function hydratePosterSnapshot(snapshot: PosterSnapshot, read: (blob: SBlob) => Promise<Uint8Array>): Promise<{ scene: PosterDraftScene; assets: LocalAssetBytes }> {
  assertPosterSnapshot(snapshot); const scene = toDraftScene(snapshot), assets: LocalAssetBytes = {};
  for (const [id, asset] of Object.entries(snapshot.assets)) assets[id] = await read(asset.blob);
  validateAssetBytes(scene, assets); return { scene, assets };
}
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''; for (let start = 0; start < bytes.length; start += 32768) binary += String.fromCharCode(...bytes.subarray(start, start + 32768)); return btoa(binary);
}
export function base64ToBytes(value: string): Uint8Array {
  if (value.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw new Error('素材 Base64 无效');
  const binary = atob(value), bytes = new Uint8Array(binary.length); for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i); return bytes;
}
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes.slice().buffer); return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function exportNativePoster(scene: PosterDraftScene, assets: LocalAssetBytes): Promise<Uint8Array> {
  validateAssetBytes(scene, assets); const frozenScene = clonePoster(scene), frozenBytes = Object.fromEntries(Object.keys(scene.assets).map(id => [id, assets[id]!.slice()])), embedded: Record<string, { sha256: string; data: string }> = {};
  for (const id of Object.keys(frozenScene.assets)) embedded[id] = { sha256: await sha256Hex(frozenBytes[id]!), data: bytesToBase64(frozenBytes[id]!) };
  const bytes = new TextEncoder().encode(JSON.stringify({ format: 'unidocs-poster', version: frozenScene.schemaVersion, scene: frozenScene, assets: embedded }));
  if (bytes.byteLength > posterLimitsForVersion(frozenScene.schemaVersion).nativeBytes) throw new Error('海报文件超过字节预算'); return bytes;
}
export async function importNativePoster(bytes: Uint8Array, options: { targetVersion?: PosterSchemaVersion } = {}): Promise<{ scene: PosterDraftScene; assets: LocalAssetBytes }> {
  if (!(bytes instanceof Uint8Array) || bytes.length > POSTER_LIMITS.nativeBytes) throw new Error('海报文件超过字节预算');
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('海报文件格式无效');
  const file = value as Record<string, unknown>;
  if (file.format !== 'unidocs-poster' || ![1, 2].includes(file.version as number) || Object.keys(file).sort().join(',') !== 'assets,format,scene,version') throw new Error('未知海报文件版本或字段');
  assertPosterScene(file.scene); const scene = file.scene;
  if (file.version !== scene.schemaVersion) throw new Error('海报文件与场景版本不一致');
  if (!file.assets || typeof file.assets !== 'object' || Array.isArray(file.assets)) throw new Error('素材表无效');
  const records = file.assets as Record<string, unknown>;
  if (Object.keys(records).sort().join(',') !== Object.keys(scene.assets).sort().join(',')) throw new Error('素材文件列表不匹配');
  const assets: LocalAssetBytes = {};
  for (const [id, metadata] of Object.entries(scene.assets)) {
    const entry = records[id]; if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`素材记录无效：${id}`);
    const record = entry as Record<string, unknown>;
    if (Object.keys(record).sort().join(',') !== 'data,sha256' || typeof record.data !== 'string' || typeof record.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(record.sha256)) throw new Error(`素材记录无效：${id}`);
    if (record.data.length !== Math.ceil(metadata.byteLength / 3) * 4) throw new Error(`素材长度不匹配：${id}`);
    const content = base64ToBytes(record.data); if (await sha256Hex(content) !== record.sha256) throw new Error(`素材摘要校验失败：${id}`); assets[id] = content;
  }
  validateAssetBytes(scene, assets);
  if (options.targetVersion === 1 && scene.schemaVersion !== 1) throw new Error('新版海报不能导入旧版文档，请新建 v2 海报。');
  if (options.targetVersion !== undefined && options.targetVersion !== 1 && options.targetVersion !== 2) throw new Error('未知海报目标版本');
  return { scene: options.targetVersion === 2 ? migratePosterSceneToV2(scene) : scene, assets };
}
