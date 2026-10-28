import {
  assertPosterScene, base64ToBytes, bytesToBase64, clonePoster, createPosterPage, effectivePageSize, initialPosterScene, pageElementIds, pageIdOf, POSTER_LIMITS, posterLimitsForVersion,
  validateAssetBytes, worldTransform, type LocalAssetBytes, type PosterDraftScene,
} from '@unidocs/doctype-poster';
import { selectionRoots, type EditorClipboard } from './editor-actions.js';

export const POSTER_CLIPBOARD_PREFIX = 'unidocs-poster-clipboard/v3\n';
export const POSTER_CLIPBOARD_PREFIX_V2 = 'unidocs-poster-clipboard/v2\n';
export const POSTER_CLIPBOARD_PREFIX_V1 = 'unidocs-poster-clipboard/v1\n';
const FORMAT = 'unidocs-poster-clipboard';

function checkSize(text: string): void {
  // Bound allocation before UTF-8 encoding, including pasted text from other applications.
  if (text.length > POSTER_LIMITS.nativeBytes || new TextEncoder().encode(text).byteLength > POSTER_LIMITS.nativeBytes) {
    throw new Error('海报剪贴板内容超过 16 MiB 上限');
  }
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(`${label}必须是普通对象`);
  }
  return value as Record<string, unknown>;
}

function sameKeys(value: object, expected: readonly string[]): boolean {
  return Object.keys(value).sort().join(',') === [...expected].sort().join(',');
}

/** ClipboardEvent data must be written synchronously; only the selected editable tree travels. */
export function encodePosterClipboard(scene: PosterDraftScene, bytes: LocalAssetBytes, ids: string[]): string {
  assertPosterScene(scene);
  if (!Array.isArray(ids) || !ids.length || ids.length > posterLimitsForVersion(scene.schemaVersion).elements
    || ids.some(id => typeof id !== 'string' || !Object.hasOwn(scene.elements, id))) {
    throw new Error('请选择有效的海报元素后复制');
  }
  const pageId = pageIdOf(scene, ids[0]);
  if (!pageId || ids.some(id => pageIdOf(scene, id) !== pageId)) throw new Error('只能复制同一页面中的元素');
  const selected = new Set(selectionRoots(scene, ids));
  // Preserve visual stacking even when Shift-click selected the foreground first.
  const roots = pageElementIds(scene, pageId).filter(id => selected.has(id));
  const selectedScene: PosterDraftScene = initialPosterScene(scene.schemaVersion), size = effectivePageSize(scene, pageId);
  selectedScene.pageSize = { ...size }; selectedScene.pageOrder = [pageId];
  const options = { name: '所选元素', background: 'transparent', childIds: roots, size };
  selectedScene.pages = selectedScene.schemaVersion === 3 ? { [pageId]: createPosterPage(3, options) }
    : { [pageId]: createPosterPage(selectedScene.schemaVersion, options) };
  function copy(id: string): void {
    const element = clonePoster(scene.elements[id]);
    selectedScene.elements[id] = element;
    if (element.type === 'group') element.childIds.forEach(copy);
    if (element.type === 'text') selectedScene.fonts[element.fontId] = clonePoster(scene.fonts[element.fontId]);
    if (element.type === 'image' && element.assetId) selectedScene.assets[element.assetId] = clonePoster(scene.assets[element.assetId]);
  }
  for (const id of roots) {
    copy(id);
    selectedScene.elements[id].transform = worldTransform(scene, id);
  }
  validateAssetBytes(selectedScene, bytes);
  const assets = Object.fromEntries(Object.keys(selectedScene.assets).map(id => [id, bytesToBase64(bytes[id])]));
  const prefix = scene.schemaVersion === 1 ? POSTER_CLIPBOARD_PREFIX_V1 : scene.schemaVersion === 2 ? POSTER_CLIPBOARD_PREFIX_V2 : POSTER_CLIPBOARD_PREFIX;
  const text = prefix + JSON.stringify({ format: FORMAT, version: scene.schemaVersion, scene: selectedScene, assets });
  checkSize(text);
  return text;
}

/** Ordinary text is left to the browser. A recognized but invalid design must fail visibly. */
export function decodePosterClipboard(text: string): EditorClipboard | null {
  // Windows may convert the header newline when a user copies the payload as text.
  // Match that header only; preserve the original body and byte count for validation.
  const header = /^unidocs-poster-clipboard\/v([123])\r?\n/.exec(text);
  const prefix = header?.[0];
  if (!prefix) {
    if (text.startsWith('unidocs-poster-clipboard/')) throw new Error('海报剪贴板版本不支持');
    return null;
  }
  try {
    checkSize(text);
    const payload = record(JSON.parse(text.slice(prefix.length)), '剪贴板数据');
    if (!sameKeys(payload, ['format', 'version', 'scene', 'assets']) || payload.format !== FORMAT || payload.version !== Number(header![1])) {
      throw new Error('剪贴板版本或字段不支持');
    }
    assertPosterScene(payload.scene);
    const scene = payload.scene;
    if (scene.schemaVersion !== payload.version) throw new Error('剪贴板版本或字段不一致');
    if (scene.pageOrder.length !== 1) throw new Error('剪贴板只能包含一个页面的所选元素');
    const ids = scene.pages[scene.pageOrder[0]].childIds;
    if (!ids.length) throw new Error('剪贴板中没有可粘贴的元素');
    const assetIds = new Set<string>(), fontIds = new Set<string>();
    for (const element of Object.values(scene.elements)) {
      if (element.type === 'image' && element.assetId) assetIds.add(element.assetId);
      if (element.type === 'text') fontIds.add(element.fontId);
    }
    if (!sameKeys(scene.assets, [...assetIds]) || !sameKeys(scene.fonts, [...fontIds])) {
      throw new Error('剪贴板包含未被所选元素引用的素材或字体');
    }
    const embedded = record(payload.assets, '剪贴板素材表');
    if (!sameKeys(embedded, [...assetIds])) throw new Error('剪贴板素材列表不匹配');
    const bytes: LocalAssetBytes = {};
    for (const id of assetIds) {
      const base64 = embedded[id];
      if (typeof base64 !== 'string' || base64.length !== Math.ceil(scene.assets[id].byteLength / 3) * 4) {
        throw new Error(`剪贴板素材长度不匹配：${id}`);
      }
      bytes[id] = base64ToBytes(base64);
    }
    validateAssetBytes(scene, bytes);
    return { scene, ids: [...ids], bytes };
  } catch (error) {
    throw new Error(`海报剪贴板内容无效：${error instanceof Error ? error.message : String(error)}`);
  }
}
