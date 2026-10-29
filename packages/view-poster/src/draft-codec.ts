import { Inflate, strToU8, zipSync } from 'fflate';
import {
  assertPosterScene, clonePoster, collectResourceEntries, measurePosterSnapshotBudget, posterLimitsForVersion, sameResourceMetadata, validateAssetBytes,
  type DraftResourceEntry, type LocalAssetBytes, type PosterDraftScene, type PosterSchemaVersion, type PosterSnapshotBudget,
} from '@unidocs/doctype-poster';
import { validateImageHeader } from './image-header.js';

export const MAX_DRAFT_BYTES = 8 * 1024 * 1024;
export const MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024;
export const MAX_DRAFT_EXPANDED_BYTES = 64 * 1024 * 1024;
export const MAX_HISTORY = 30;
export const MAX_MIGRATION_SOURCES = 8;
export const RECOVERY_CONTENT_TYPE = 'application/vnd.unidocs.poster-recovery+zip';
export interface SourceIdentity { documentId: string; documentType: string }
export interface HostMigrationSource {
  identity: SourceIdentity | null;
  baseVersionIdx: number;
  savedScene: PosterDraftScene;
}
export interface FileMigrationSource {
  kind: 'file';
  format: 'native' | 'clipboard' | 'component';
  digest: string;
  savedScene: PosterDraftScene;
}
export type MigrationSource = HostMigrationSource | FileMigrationSource;
export const sourceSavedScene = (source: MigrationSource): PosterDraftScene => source.savedScene;
export const sourceIdentity = (source: MigrationSource): SourceIdentity | null => 'kind' in source ? null : source.identity;
const MAX_RETAINED_RESOURCES_V4 = 2800;
const resourceCountLimit = (version: PosterSchemaVersion): number => version === 1 ? 32 * (MAX_HISTORY + 1) : version === 4 ? MAX_RETAINED_RESOURCES_V4 : 2240;
export interface DraftContent {
  version: PosterSchemaVersion;
  scene: PosterDraftScene;
  savedScene: PosterDraftScene;
  undo: PosterDraftScene[];
  redo: PosterDraftScene[];
  dirty: boolean;
  migrationSource?: MigrationSource[];
}
interface AssetEntry { id: string; path: string; byteLength: number }
export interface DecodedDraft { state: DraftContent; bytes: LocalAssetBytes; missingSavedAssetIds: string[] }
export interface RecoveryContent {
  source: MigrationSource;
  scene: PosterDraftScene;
  undo: PosterDraftScene[];
  redo: PosterDraftScene[];
  migrationSource: MigrationSource[];
}

export const draftFormat = (version: PosterSchemaVersion): string => `unidocs.poster.draft/v${version}`;
export function canonicalScene(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalScene).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalScene((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
export const sameScene = (a: PosterDraftScene, b: PosterDraftScene): boolean => canonicalScene(a) === canonicalScene(b);
export const copyBytes = (bytes: LocalAssetBytes): LocalAssetBytes => Object.fromEntries(Object.entries(bytes).map(([id, data]) => [id, Uint8Array.from(data)]));
export const draftScenes = (state: DraftContent): PosterDraftScene[] => [state.scene, state.savedScene, ...state.undo, ...state.redo, ...(state.migrationSource ?? []).map(source => source.savedScene)];
type SceneValidator = (value: unknown) => asserts value is PosterDraftScene;
/** Expanded payload size is a conservative fallback display when a readable
 * formal document cannot fit the local draft contract. It is not a ZIP size. */
export function expandedDraftBytes(state: DraftContent, bytes: LocalAssetBytes): number {
  const assets = Object.entries(bytes).map(([id, data], index) => ({ id, path: `assets/${index}.bin`, byteLength: data.byteLength }));
  return strToU8(JSON.stringify({ ...state, assets })).byteLength + Object.values(bytes).reduce((sum, data) => sum + data.byteLength, 0);
}

/** IDs remain immutable while any current, saved, historical or provenance node retains them. */
export function collectRetainedBytes(scenes: readonly PosterDraftScene[], bytes: LocalAssetBytes, allowMissing: ReadonlySet<string> = new Set()): LocalAssetBytes {
  return retainedBytes(scenes, bytes, allowMissing, assertPosterScene);
}
function retainedBytes(scenes: readonly PosterDraftScene[], bytes: LocalAssetBytes, allowMissing: ReadonlySet<string>, validateScene: SceneValidator): LocalAssetBytes {
  const metadata = new Map<string, DraftResourceEntry>(), result: LocalAssetBytes = {};
  let size = 0;
  for (const scene of scenes) {
    validateScene(scene);
    for (const entry of collectResourceEntries(scene)) {
      const previous = metadata.get(entry.id);
      if (previous && !sameResourceMetadata(previous, entry)) throw new Error(`素材标识的类型或元数据不一致：${entry.id}`);
      metadata.set(entry.id, entry);
    }
  }
  for (const [id, entry] of metadata) {
    const data = Object.hasOwn(bytes, id) ? bytes[id] : undefined;
    if (!data && allowMissing.has(id)) continue;
    if (!(data instanceof Uint8Array) || data.byteLength !== entry.metadata.byteLength) throw new Error(`素材字节缺失或长度不符：${id}`);
    size += data.byteLength;
    if (size > posterLimitsForVersion(2).totalAssetBytes) throw new RangeError('图片、字体与保留历史超过本地草稿容量，请导出后减少素材。');
    Object.defineProperty(result, id, { value: data, enumerable: true, configurable: true, writable: true });
  }
  return result;
}
export function mergeBytes(current: LocalAssetBytes, incoming: LocalAssetBytes): LocalAssetBytes {
  const next = { ...current };
  for (const [id, bytes] of Object.entries(incoming)) {
    const previous = Object.hasOwn(next, id) ? next[id] : undefined;
    if (!(bytes instanceof Uint8Array)) throw new Error(`图片字节无效：${id}`);
    if (previous && (previous.length !== bytes.length || previous.some((byte, index) => byte !== bytes[index]))) throw new Error(`图片标识已被使用，请为替换图片分配新标识：${id}`);
    Object.defineProperty(next, id, { value: Uint8Array.from(bytes), enumerable: true, configurable: true, writable: true });
  }
  return next;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) throw new Error('草稿记录无效。');
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, expected: string[]): void {
  if (Object.keys(value).sort().join(',') !== expected.sort().join(',')) throw new Error('草稿包含未知或缺失字段。');
}
export function validateSourceIdentity(value: unknown): asserts value is SourceIdentity {
  const source = record(value); keys(source, ['documentId', 'documentType']);
  if (typeof source.documentId !== 'string' || typeof source.documentType !== 'string' || !source.documentId || !source.documentType || source.documentId.length > 512 || source.documentType.length > 512) throw new Error('恢复来源标识无效。');
}
function validateSource(value: unknown, validateScene: SceneValidator = assertPosterScene, allowFile = false): asserts value is MigrationSource {
  const source = record(value);
  if (Object.hasOwn(source, 'kind')) {
    keys(source, ['kind', 'format', 'digest', 'savedScene']);
    if (!allowFile || source.kind !== 'file' || !['native', 'clipboard', 'component'].includes(source.format as string)
      || typeof source.digest !== 'string' || !/^[0-9a-f]{64}$/.test(source.digest)) throw new Error('文件迁移来源无效。');
  } else {
    keys(source, ['identity', 'baseVersionIdx', 'savedScene']);
    if (source.identity !== null) validateSourceIdentity(source.identity);
    if (!Number.isSafeInteger(source.baseVersionIdx) || (source.baseVersionIdx as number) < 0) throw new Error('恢复来源基版无效。');
  }
  validateScene(source.savedScene);
}
function validateSources(value: unknown, validateScene: SceneValidator = assertPosterScene, allowFile = false): asserts value is MigrationSource[] {
  if (!Array.isArray(value) || value.length > MAX_MIGRATION_SOURCES) throw new Error('恢复来源记录超过上限。');
  value.forEach(source => validateSource(source, validateScene, allowFile));
}
function closedLegacyValidator(validateScene: SceneValidator): SceneValidator {
  return (value: unknown): asserts value is PosterDraftScene => {
    validateScene(value);
    if (value.schemaVersion !== 1 && value.schemaVersion !== 2 && value.schemaVersion !== 3) throw new Error('旧版封装不支持新版场景。');
  };
}
function validateHistory(scene: unknown, undo: unknown, redo: unknown, validateScene: SceneValidator = assertPosterScene): asserts scene is PosterDraftScene {
  validateScene(scene);
  if (!Array.isArray(undo) || !Array.isArray(redo) || undo.length > MAX_HISTORY || redo.length > MAX_HISTORY) throw new Error('草稿历史格式不支持。');
  for (const node of [...undo, ...redo]) { validateScene(node); if (node.schemaVersion !== scene.schemaVersion) throw new Error('草稿历史版本不一致。'); }
}
function validateDraft(value: unknown, validateScene: SceneValidator = assertPosterScene, equal = sameScene): asserts value is DraftContent & { assets: AssetEntry[] } {
  const state = record(value);
  keys(state, ['version', 'scene', 'savedScene', 'undo', 'redo', 'assets', 'dirty', ...(Object.hasOwn(state, 'migrationSource') ? ['migrationSource'] : [])]);
  if ((state.version !== 1 && state.version !== 2 && state.version !== 3 && state.version !== 4) || typeof state.dirty !== 'boolean') throw new Error('草稿格式不支持。');
  const versionValidator: SceneValidator = state.version === 4 ? validateScene : closedLegacyValidator(validateScene);
  validateHistory(state.scene, state.undo, state.redo, versionValidator); versionValidator(state.savedScene);
  if (state.scene.schemaVersion !== state.version || state.savedScene.schemaVersion !== state.version) throw new Error('草稿场景版本不一致。');
  if (state.dirty !== !equal(state.scene, state.savedScene)) throw new Error('草稿保存状态与内容不一致。');
  if (Object.hasOwn(state, 'migrationSource')) {
    if (state.version === 1) throw new Error('旧版草稿不支持恢复来源字段。');
    validateSources(state.migrationSource, versionValidator, state.version === 4);
  }
}

// Validate all declared expansion sizes and local ranges before fflate allocates.
// Our synchronous writer never emits encryption, ZIP64 or streaming descriptors.
interface ZipEntry { name: string; crc: number; size: number; method: number; dataStart: number; compressed: number }
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); return crc >>> 0;
});
function crc32(bytes: Uint8Array): number { let crc = 0xffffffff; for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; }
function unpack(bytes: Uint8Array, metadataName: string, transportLimit: number): { files: Record<string, Uint8Array>; expandedBytes: number } {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 22 || bytes.byteLength > transportLimit) throw new RangeError('草稿文件大小无效。');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22; const floor = Math.max(0, bytes.length - 65557);
  for (; end >= floor; end--) if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length) break;
  if (end < floor) throw new Error('草稿 ZIP 目录无效。');
  const count = view.getUint16(end + 10, true), centralSize = view.getUint32(end + 12, true), centralOffset = view.getUint32(end + 16, true);
  if (view.getUint16(end + 4, true) !== 0 || view.getUint16(end + 6, true) !== 0 || view.getUint16(end + 8, true) !== count || !count || count > MAX_RETAINED_RESOURCES_V4 + 1 || centralOffset + centralSize !== end) throw new Error('草稿 ZIP 目录或文件数无效。');
  const entries: ZipEntry[] = [], seen = new Set<string>(), ranges: [number, number][] = [];
  let position = centralOffset, expandedBytes = 0;
  for (let index = 0; index < count; index++) {
    if (position + 46 > end || view.getUint32(position, true) !== 0x02014b50) throw new Error('草稿 ZIP 文件头无效。');
    const flags = view.getUint16(position + 8, true), method = view.getUint16(position + 10, true), crc = view.getUint32(position + 16, true), compressed = view.getUint32(position + 20, true), size = view.getUint32(position + 24, true);
    const nameLength = view.getUint16(position + 28, true), extraLength = view.getUint16(position + 30, true), commentLength = view.getUint16(position + 32, true), local = view.getUint32(position + 42, true);
    if ((flags & ~0x800) !== 0 || (method !== 0 && method !== 8) || view.getUint16(position + 34, true) !== 0 || position + 46 + nameLength + extraLength + commentLength > end || size === 0xffffffff || compressed === 0xffffffff) throw new Error('草稿 ZIP 压缩方式不支持。');
    const nameBytes = bytes.subarray(position + 46, position + 46 + nameLength);
    if (nameBytes.some(byte => byte > 127)) throw new Error('草稿包含无效路径。');
    const name = new TextDecoder().decode(nameBytes);
    if (seen.has(name) || !(name === metadataName || /^assets\/[0-9]+\.bin$/.test(name))) throw new Error('草稿包含无效或重复路径。');
    seen.add(name); expandedBytes += size;
    if (!size || size > (name === metadataName ? MAX_DRAFT_EXPANDED_BYTES : posterLimitsForVersion(2).assetBytes) || expandedBytes > MAX_DRAFT_EXPANDED_BYTES || (method === 0 && compressed !== size)) throw new RangeError('草稿解压后超过上限。');
    if (local + 30 > centralOffset || view.getUint32(local, true) !== 0x04034b50) throw new Error('草稿 ZIP 本地文件头无效。');
    const localNameLength = view.getUint16(local + 26, true), localExtraLength = view.getUint16(local + 28, true), dataStart = local + 30 + localNameLength + localExtraLength;
    if (view.getUint16(local + 6, true) !== flags || view.getUint16(local + 8, true) !== method || view.getUint32(local + 14, true) !== crc || view.getUint32(local + 18, true) !== compressed || view.getUint32(local + 22, true) !== size || localNameLength !== nameLength || dataStart + compressed > centralOffset || nameBytes.some((byte, at) => byte !== bytes[local + 30 + at])) throw new Error('草稿 ZIP 文件长度不一致。');
    ranges.push([local, dataStart + compressed]); entries.push({ name, crc, size, method, dataStart, compressed });
    position += 46 + nameLength + extraLength + commentLength;
  }
  if (position !== end) throw new Error('草稿 ZIP 目录长度不一致。');
  ranges.sort((a, b) => a[0] - b[0]);
  let previousEnd = 0;
  for (const [start, finish] of ranges) { if (start !== previousEnd) throw new Error('草稿 ZIP 文件范围重叠或包含未声明文件。'); previousEnd = finish; }
  if (previousEnd !== centralOffset || !seen.has(metadataName)) throw new Error('草稿缺少内容。');
  const files: Record<string, Uint8Array> = {};
  for (const entry of entries) {
    const compressed = bytes.subarray(entry.dataStart, entry.dataStart + entry.compressed);
    let data: Uint8Array;
    if (entry.method === 0) data = Uint8Array.from(compressed);
    else {
      data = new Uint8Array(entry.size); let written = 0;
      // unzipSync trusts the declared size and silently truncates extra output.
      // Small streaming input chunks bound both actual expansion and temporary
      // allocation, and detect dishonest sizes before accepting any content.
      const inflater = new Inflate(chunk => {
        if (written + chunk.length > entry.size) throw new RangeError('草稿 ZIP 实际解压大小超过声明上限。');
        data.set(chunk, written); written += chunk.length;
      });
      for (let offset = 0; offset < compressed.length; offset += 1024) inflater.push(compressed.subarray(offset, Math.min(offset + 1024, compressed.length)), offset + 1024 >= compressed.length);
      if (written !== entry.size) throw new Error('草稿 ZIP 实际解压长度不一致。');
    }
    if (data.length !== entry.size || crc32(data) !== entry.crc) throw new Error('草稿 ZIP 校验失败。');
    files[entry.name] = data;
  }
  return { files, expandedBytes };
}
function pack(metadataName: string, state: object, bytes: LocalAssetBytes, transportLimit: number, version: PosterSchemaVersion, serialize?: (assets: AssetEntry[]) => string): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const assets = Object.entries(bytes).map(([id, data], index) => { const path = `assets/${index}.bin`; files[path] = data; return { id, path, byteLength: data.byteLength }; });
  const metadata = strToU8(serialize ? serialize(assets) : JSON.stringify({ ...state, assets }));
  const expanded = metadata.byteLength + Object.values(bytes).reduce((sum, data) => sum + data.byteLength, 0);
  if (metadata.byteLength > (version === 1 ? MAX_DRAFT_BYTES : MAX_DRAFT_EXPANDED_BYTES) || expanded > (version === 1 ? MAX_DRAFT_BYTES + posterLimitsForVersion(1).totalAssetBytes : MAX_DRAFT_EXPANDED_BYTES)) throw new RangeError('草稿编辑历史解压后超过本地保存上限。');
  files[metadataName] = metadata;
  const encoded = zipSync(files, { level: 6 });
  if (encoded.byteLength > transportLimit) throw new RangeError('草稿超过本地保存上限。');
  return encoded;
}
// Recovery merge archives share the same bounded ZIP parser, not the draft schema.
export { pack as packPosterArchive, unpack as unpackPosterArchive };
function readAssets(entries: unknown, scenes: PosterDraftScene[], files: Record<string, Uint8Array>, metadataName: string, allowMissingSaved: PosterDraftScene | null, maxAssets: number): { bytes: LocalAssetBytes; missingSavedAssetIds: string[] } {
  if (!Array.isArray(entries) || entries.length > maxAssets) throw new Error('草稿素材表无效。');
  const bytes: LocalAssetBytes = {}, paths = new Set([metadataName]);
  for (const entry of entries) {
    const asset = record(entry); keys(asset, ['id', 'path', 'byteLength']);
    if (typeof asset.id !== 'string' || !asset.id || Object.hasOwn(bytes, asset.id) || typeof asset.path !== 'string' || !/^assets\/[0-9]+\.bin$/.test(asset.path) || paths.has(asset.path) || !Number.isSafeInteger(asset.byteLength)) throw new Error('草稿图片索引无效。');
    const data = files[asset.path];
    if (!data || data.byteLength !== asset.byteLength) throw new Error('草稿图片损坏。');
    paths.add(asset.path); Object.defineProperty(bytes, asset.id, { value: data, enumerable: true, writable: true, configurable: true });
  }
  if (paths.size !== Object.keys(files).length) throw new Error('草稿含未声明文件。');
  const allIds = new Set(scenes.flatMap(scene => collectResourceEntries(scene).map(entry => entry.id)));
  if (Object.keys(bytes).some(id => !allIds.has(id))) throw new Error('草稿含未引用素材。');
  const missing = [...allIds].filter(id => !Object.hasOwn(bytes, id));
  if (missing.some(id => !allowMissingSaved || !Object.hasOwn(allowMissingSaved.assets, id) || scenes.some(scene => scene !== allowMissingSaved && Object.hasOwn(scene.assets, id)))) throw new Error('草稿图片字节缺失。');
  const retained = collectRetainedBytes(scenes, bytes, new Set(missing));
  const checked = new Set<string>();
  for (const scene of scenes) for (const entry of collectResourceEntries(scene)) if (!checked.has(entry.id) && retained[entry.id]) {
    if (entry.kind === 'image') validateImageHeader(retained[entry.id], entry.metadata.mediaType, entry.metadata);
    checked.add(entry.id);
  }
  return { bytes: retained, missingSavedAssetIds: missing };
}

export function encodeDraft(state: DraftContent, bytes: LocalAssetBytes): Uint8Array {
  validateDraft({ ...state, assets: [] });
  const retained = collectRetainedBytes(draftScenes(state), bytes);
  if (Object.keys(retained).length > resourceCountLimit(state.version)) throw new Error('草稿保留素材数量超过上限。');
  return pack('draft.json', state, retained, MAX_DRAFT_BYTES, state.version);
}
export function decodeDraft(bytes: Uint8Array): DecodedDraft {
  const { files, expandedBytes } = unpack(bytes, 'draft.json', MAX_DRAFT_BYTES);
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files['draft.json']));
  validateDraft(value);
  const { assets, ...state } = value;
  if (state.version === 1 && (files['draft.json'].length > MAX_DRAFT_BYTES || expandedBytes > MAX_DRAFT_BYTES + posterLimitsForVersion(1).totalAssetBytes)) throw new RangeError('旧版草稿解压后超过上限。');
  return { state, ...readAssets(assets, draftScenes(state), files, 'draft.json', state.version === 1 ? state.savedScene : null, resourceCountLimit(state.version)) };
}
export function encodeRecovery(content: RecoveryContent, bytes: LocalAssetBytes): Uint8Array {
  const version = content.scene.schemaVersion === 4 ? 3 : 2;
  const validateScene: SceneValidator = version === 3 ? assertPosterScene : closedLegacyValidator(assertPosterScene);
  validateSource(content.source, validateScene, version === 3); validateSources(content.migrationSource, validateScene, version === 3); validateHistory(content.scene, content.undo, content.redo, validateScene);
  if (content.source.savedScene.schemaVersion !== content.scene.schemaVersion) throw new Error('恢复来源与场景版本不一致。');
  const retained = collectRetainedBytes([content.scene, content.source.savedScene, ...content.undo, ...content.redo, ...content.migrationSource.map(source => source.savedScene)], bytes);
  return pack('recovery.json', { format: 'unidocs.poster.recovery', version, ...content }, retained, MAX_DOWNLOAD_BYTES, content.scene.schemaVersion === 4 ? 4 : 2);
}
export function decodeRecovery(bytes: Uint8Array): { content: RecoveryContent; bytes: LocalAssetBytes } {
  const { files } = unpack(bytes, 'recovery.json', MAX_DOWNLOAD_BYTES);
  const value = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files['recovery.json'])));
  keys(value, ['format', 'version', 'source', 'scene', 'undo', 'redo', 'migrationSource', 'assets']);
  if (value.format !== 'unidocs.poster.recovery' || (value.version !== 2 && value.version !== 3)) throw new Error('恢复包格式或版本不支持。');
  const validateScene: SceneValidator = value.version === 3 ? assertPosterScene : closedLegacyValidator(assertPosterScene);
  validateSource(value.source, validateScene, value.version === 3); validateSources(value.migrationSource, validateScene, value.version === 3); validateHistory(value.scene, value.undo, value.redo, validateScene);
  if (value.version === 3 && value.scene.schemaVersion !== 4) throw new Error('新版恢复包必须包含 v4 当前场景。');
  if (value.source.savedScene.schemaVersion !== value.scene.schemaVersion) throw new Error('恢复包场景版本不一致。');
  const content = clonePoster({ source: value.source, scene: value.scene, undo: value.undo as PosterDraftScene[], redo: value.redo as PosterDraftScene[], migrationSource: value.migrationSource });
  const retained = readAssets(value.assets, [content.scene, content.source.savedScene, ...content.undo, ...content.redo, ...content.migrationSource.map(source => source.savedScene)], files, 'recovery.json', null, value.version === 3 ? MAX_RETAINED_RESOURCES_V4 : 2240);
  for (const scene of [content.scene, content.source.savedScene, ...content.undo, ...content.redo]) validateAssetBytes(scene, retained.bytes);
  return { content, bytes: retained.bytes };
}

interface RetainedScene {
  id: number;
  scene: PosterDraftScene;
  canonical: string;
  json: string;
  budget?: PosterSnapshotBudget;
}
interface CachedArchive { key: string; assets: LocalAssetBytes; encoded: Uint8Array }
function freezeScene(value: unknown): void {
  if (value !== null && typeof value === 'object') { Object.values(value).forEach(freezeScene); Object.freeze(value); }
}
function equalBytes(a: LocalAssetBytes, b: LocalAssetBytes): boolean {
  const ids = Object.keys(a);
  return ids.length === Object.keys(b).length && ids.every(id => Object.hasOwn(b, id) && a[id].length === b[id].length && a[id].every((byte, index) => byte === b[id][index]));
}

/** Session-private snapshots only. Public scene/byte objects are never identity
 * cached. A fork stages work so a rejected edit cannot evict the admitted plan. */
export class RetainedDraftCache {
  #owned = new WeakMap<PosterDraftScene, RetainedScene>();
  #scenes = new Map<string, RetainedScene>();
  #archives: CachedArchive[] = [];
  #sequence = { next: 0 };

  fork(): RetainedDraftCache {
    const next = new RetainedDraftCache();
    next.#owned = this.#owned; next.#sequence = this.#sequence;
    next.#scenes = new Map(this.#scenes); next.#archives = [...this.#archives];
    return next;
  }
  own(scene: PosterDraftScene): PosterDraftScene {
    const owned = this.#owned.get(scene);
    if (owned) { this.#scenes.set(owned.canonical, owned); return owned.scene; }
    // Even an equal-looking public object must pass the full structural check.
    assertPosterScene(scene);
    // Accessors can change while a public object is read. Validate the owned
    // copy too, and derive every cached representation from that same copy.
    const copy = clonePoster(scene); assertPosterScene(copy);
    const canonical = canonicalScene(copy), existing = this.#scenes.get(canonical);
    if (existing) return existing.scene;
    freezeScene(copy);
    const node: RetainedScene = { id: this.#sequence.next++, scene: copy, canonical, json: JSON.stringify(copy) };
    this.#owned.set(copy, node); this.#scenes.set(canonical, node);
    return copy;
  }
  equal(a: PosterDraftScene, b: PosterDraftScene): boolean {
    return (this.#owned.get(a)?.canonical ?? canonicalScene(a)) === (this.#owned.get(b)?.canonical ?? canonicalScene(b));
  }
  #node(scene: PosterDraftScene): RetainedScene {
    const node = this.#owned.get(scene);
    if (!node) throw new Error('草稿缓存只能读取私有场景。');
    return node;
  }
  #validate: SceneValidator = (value: unknown): asserts value is PosterDraftScene => { this.#node(value as PosterDraftScene); };
  budget(scene: PosterDraftScene): PosterSnapshotBudget {
    const node = this.#node(scene);
    return node.budget ??= Object.freeze(measurePosterSnapshotBudget(node.scene));
  }
  collect(scenes: readonly PosterDraftScene[], bytes: LocalAssetBytes): LocalAssetBytes {
    return retainedBytes(scenes, bytes, new Set(), this.#validate);
  }
  encode(state: DraftContent, bytes: LocalAssetBytes): Uint8Array {
    validateDraft({ ...state, assets: [] }, this.#validate, (a, b) => this.equal(a, b));
    const retained = this.collect(draftScenes(state), bytes);
    if (Object.keys(retained).length > resourceCountLimit(state.version)) throw new Error('草稿保留素材数量超过上限。');
    const ids = (scenes: PosterDraftScene[]) => scenes.map(scene => this.#node(scene).id);
    const key = JSON.stringify([state.version, this.#node(state.scene).id, this.#node(state.savedScene).id, ids(state.undo), ids(state.redo), state.dirty,
      state.migrationSource?.map(source => { const { savedScene, ...metadata } = source; return [metadata, this.#node(savedScene).id]; })]);
    const cached = this.#archives.find(archive => archive.key === key && equalBytes(archive.assets, retained));
    if (cached) return cached.encoded;
    const json = (scene: PosterDraftScene) => this.#node(scene).json;
    const array = (scenes: PosterDraftScene[]) => `[${scenes.map(json).join(',')}]`;
    const encoded = pack('draft.json', state, retained, MAX_DRAFT_BYTES, state.version, assets =>
      `{"version":${state.version},"scene":${json(state.scene)},"savedScene":${json(state.savedScene)},"undo":${array(state.undo)},"redo":${array(state.redo)},"dirty":${state.dirty}`
      + (state.migrationSource ? `,"migrationSource":[${state.migrationSource.map(source => { const { savedScene, ...metadata } = source; return `${JSON.stringify(metadata).slice(0, -1)},"savedScene":${json(savedScene)}}`; }).join(',')}]` : '')
      + `,"assets":${JSON.stringify(assets)}}`);
    // Both the old and prospective saved base can be live during a commit. Byte
    // copies make same-ID, same-length public mutations invalidate the archive.
    this.#archives = [...this.#archives.filter(archive => archive.key !== key), { key, assets: copyBytes(retained), encoded }].slice(-2);
    return encoded;
  }
  retain(scenes: readonly PosterDraftScene[]): void {
    const nodes = new Set(scenes.map(scene => this.#node(scene)));
    this.#scenes = new Map([...nodes].map(node => [node.canonical, node]));
  }
  clear(): void { this.#scenes.clear(); this.#archives = []; this.#owned = new WeakMap(); }
}
