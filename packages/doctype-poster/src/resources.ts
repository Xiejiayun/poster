import { clonePoster, sameAssetMetadata, type DraftAsset, type LocalAssetBytes, type PosterAsset, type PosterDraftScene, type PosterSnapshot } from './model.js';
import { POSTER_LIMITS_V4, type DraftFontSource, type PosterFontSource } from './model-v4.js';
import { assertPosterScene, assertPosterSnapshot, readPosterScene } from './validation.js';

export type ResourceKind = 'image' | 'font';
export type DraftResourceEntry = { kind: 'image'; id: string; metadata: DraftAsset } | { kind: 'font'; id: string; metadata: DraftFontSource };
export type SnapshotResourceEntry = { kind: 'image'; id: string; metadata: PosterAsset } | { kind: 'font'; id: string; metadata: PosterFontSource };
export function collectResourceEntries(scene: PosterSnapshot): SnapshotResourceEntry[];
export function collectResourceEntries(scene: PosterDraftScene): DraftResourceEntry[];
export function collectResourceEntries(scene: PosterDraftScene | PosterSnapshot): Array<DraftResourceEntry | SnapshotResourceEntry>;
export function collectResourceEntries(scene: PosterDraftScene | PosterSnapshot): Array<DraftResourceEntry | SnapshotResourceEntry> {
  if (![1, 2, 3, 4].includes(scene.schemaVersion)) throw new TypeError('不支持的海报版本');
  const entries: Array<DraftResourceEntry | SnapshotResourceEntry> = Object.keys(scene.assets).sort().map(id => ({ kind: 'image', id, metadata: clonePoster(scene.assets[id]!) }));
  if (scene.schemaVersion === 4) {
    for (const id of Object.keys(scene.fontSources).sort()) {
      if (Object.hasOwn(scene.assets, id)) throw new TypeError(`素材 ID 不能同时用于图片和字体：${id}`);
      entries.push({ kind: 'font', id, metadata: clonePoster(scene.fontSources[id]!) });
    }
  }
  return entries;
}
export function sameFontSourceMetadata(a: DraftFontSource, b: DraftFontSource): boolean {
  return a.byteLength === b.byteLength && a.digest === b.digest && a.mediaType === b.mediaType && a.embedding.fsType === b.embedding.fsType && a.embedding.policyVersion === b.embedding.policyVersion;
}
export function sameResourceMetadata(a: DraftResourceEntry, b: DraftResourceEntry): boolean {
  return a.kind === 'image' && b.kind === 'image' ? sameAssetMetadata(a.metadata, b.metadata)
    : a.kind === 'font' && b.kind === 'font' && sameFontSourceMetadata(a.metadata, b.metadata);
}
export interface ResourceClosure { imageIds: string[]; fontIds: string[]; fontSourceIds: string[] }
export function collectResourceReferences(scene: PosterDraftScene, elementIds?: readonly string[]): ResourceClosure {
  scene = readPosterScene(scene);
  const images = new Set<string>(), fonts = new Set<string>(), sources = new Set<string>(), visited = new Set<string>();
  function visit(id: string): void {
    if (!Object.hasOwn(scene.elements, id)) throw new TypeError(`元素不存在：${id}`);
    if (visited.has(id)) return; visited.add(id);
    const element = scene.elements[id]!;
    if (element.type === 'group') { element.childIds.forEach(visit); return; }
    if (element.type === 'image' && element.assetId) images.add(element.assetId);
    if (element.type === 'text') {
      if ('runs' in element) { fonts.add(element.defaultStyle.fontId); for (const run of element.runs) fonts.add(run.style.fontId); }
      else fonts.add(element.fontId);
    }
  }
  for (const id of elementIds ?? Object.keys(scene.elements)) visit(id);
  if (scene.schemaVersion === 4) for (const id of fonts) { const font = scene.fonts[id]!; if (font.kind === 'user') sources.add(font.sourceId); }
  return { imageIds: [...images].sort(), fontIds: [...fonts].sort(), fontSourceIds: [...sources].sort() };
}
export interface ResourceIdMaps {
  imageIds?: Readonly<Record<string, string>>; fontIds?: Readonly<Record<string, string>>; fontSourceIds?: Readonly<Record<string, string>>;
}
const validId = (id: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id) && !['__proto__', 'constructor', 'prototype'].includes(id);
function mappedTable<T>(table: Record<string, T>, mapping: Readonly<Record<string, string>> | undefined, kind: string): Record<string, T> {
  if (mapping !== undefined) {
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) || ![Object.prototype, null].includes(Object.getPrototypeOf(mapping))) throw new TypeError(`${kind} ID 映射无效`);
    for (const [from, to] of Object.entries(mapping)) if (!Object.hasOwn(table, from) || typeof to !== 'string' || !validId(to)) throw new TypeError(`${kind} ID 映射无效：${from}`);
  }
  const entries = Object.entries(table).map(([id, value]) => [mapping?.[id] ?? id, value] as const);
  if (new Set(entries.map(([id]) => id)).size !== entries.length) throw new TypeError(`${kind} ID 映射产生冲突`);
  return Object.fromEntries(entries);
}
export function remapResourceReferences<T extends PosterDraftScene>(scene: T, maps: ResourceIdMaps): T {
  assertPosterScene(scene);
  maps = clonePoster(maps);
  if (!maps || typeof maps !== 'object' || Array.isArray(maps) || Object.keys(maps).some(key => !['imageIds', 'fontIds', 'fontSourceIds'].includes(key))) throw new TypeError('资源 ID 映射无效');
  const next = clonePoster(scene); assertPosterScene(next);
  if (maps.fontIds) for (const [id, to] of Object.entries(maps.fontIds)) {
    const font = next.fonts[id];
    if (font && (!('kind' in font) || font.kind === 'builtin') && id !== to) throw new TypeError(`不能重命名内置字体：${id}`);
  }
  next.assets = mappedTable(next.assets, maps.imageIds, '图片');
  if (next.schemaVersion === 4) {
    next.fonts = mappedTable(next.fonts, maps.fontIds, '字体实例');
    next.fontSources = mappedTable(next.fontSources, maps.fontSourceIds, '字体源');
    for (const font of Object.values(next.fonts)) if (font.kind === 'user') font.sourceId = maps.fontSourceIds?.[font.sourceId] ?? font.sourceId;
  } else {
    next.fonts = mappedTable(next.fonts, maps.fontIds, '字体实例');
    if (maps.fontSourceIds && Object.keys(maps.fontSourceIds).length) throw new TypeError('旧版文档没有用户字体源');
  }
  for (const element of Object.values(next.elements)) {
    if (element.type === 'image' && element.assetId) element.assetId = maps.imageIds?.[element.assetId] ?? element.assetId;
    if (element.type === 'text') {
      if ('runs' in element) {
        element.defaultStyle.fontId = maps.fontIds?.[element.defaultStyle.fontId] ?? element.defaultStyle.fontId;
        for (const run of element.runs) run.style.fontId = maps.fontIds?.[run.style.fontId] ?? run.style.fontId;
      } else element.fontId = maps.fontIds?.[element.fontId] ?? element.fontId;
    }
  }
  assertPosterScene(next); return next;
}
export interface RetainedResourceRoot { scene: PosterDraftScene | PosterSnapshot; assets: LocalAssetBytes }
export interface RetainedResourceBudget {
  entries: DraftResourceEntry[]; totalBytes: number; imageBytes: number; fontBytes: number; imageCount: number; fontSourceCount: number;
}
function draftEntry(entry: DraftResourceEntry | SnapshotResourceEntry): DraftResourceEntry {
  const metadata = entry.metadata;
  return entry.kind === 'image' ? { kind: 'image', id: entry.id, metadata: { byteLength: metadata.byteLength, mediaType: entry.metadata.mediaType, width: entry.metadata.width, height: entry.metadata.height } }
    : { kind: 'font', id: entry.id, metadata: { byteLength: metadata.byteLength, digest: entry.metadata.digest, mediaType: entry.metadata.mediaType, embedding: { ...entry.metadata.embedding } } };
}
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}
/** Count all historical declarations and reject immutable-ID conflicts across roots. */
export function measureRetainedResourceBudget(roots: readonly RetainedResourceRoot[]): RetainedResourceBudget {
  const owned = new Map<string, { entry: DraftResourceEntry; bytes: Uint8Array }>();
  let totalBytes = 0, imageBytes = 0, fontBytes = 0, imageCount = 0, fontSourceCount = 0;
  for (const { scene: originalScene, assets } of roots) {
    const scene = clonePoster(originalScene);
    const entries = collectResourceEntries(scene);
    if (entries.some(entry => Object.hasOwn(entry.metadata, 'blob'))) assertPosterSnapshot(scene); else assertPosterScene(scene);
    for (const original of entries) {
      const entry = draftEntry(original), rawBytes = assets[entry.id];
      if (!(rawBytes instanceof Uint8Array) || rawBytes.byteLength !== entry.metadata.byteLength) throw new TypeError(`资源字节缺失或长度不符：${entry.id}`);
      const bytes = rawBytes.slice();
      const prior = owned.get(entry.id);
      if (prior) {
        if (!sameResourceMetadata(prior.entry, entry) || !sameBytes(prior.bytes, bytes)) throw new TypeError(`保留资源 ID 的类型、元数据或字节冲突：${entry.id}`);
        continue;
      }
      owned.set(entry.id, { entry, bytes }); totalBytes += bytes.byteLength;
      if (totalBytes > POSTER_LIMITS_V4.totalResourceBytes) throw new TypeError('保留图片与字体原始资源总字节超过 6 MiB');
      if (entry.kind === 'image') { imageBytes += bytes.byteLength; imageCount++; }
      else { fontBytes += bytes.byteLength; fontSourceCount++; }
    }
  }
  return { entries: [...owned.values()].map(({ entry }) => entry).sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'image' ? -1 : 1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), totalBytes, imageBytes, fontBytes, imageCount, fontSourceCount };
}
