import { assertPosterScene, clonePoster, type LocalAssetBytes, type PosterDraftScene } from '@unidocs/doctype-poster';
import { normalizePdfSettings, type PdfPrintSettings } from './print-settings.js';
import type { PdfWorkBudget } from './pdf-budget.js';

export interface PdfExportRequest {
  scene: PosterDraftScene;
  bytes: LocalAssetBytes;
  pageIds: readonly string[];
  title: string;
  settings: PdfPrintSettings;
}
declare const ownedPdfInput: unique symbol;
export interface OwnedPdfInput { readonly [ownedPdfInput]: true; release(): void }
export interface PdfInputDescriptor {
  readonly scene: PosterDraftScene;
  readonly pageIds: readonly string[];
  readonly title: string;
  readonly settings: PdfPrintSettings;
}
/** Internal renderer/planner view. Never pass this or its byte arrays into the UI. */
export interface PdfInputSnapshot extends PdfInputDescriptor {
  readonly bytes: LocalAssetBytes;
  readonly budget: PdfWorkBudget;
  readonly descriptor: PdfInputDescriptor;
  /** Exact JSON.stringify(descriptor) UTF-8 bytes / UTF-16 storage bound. */
  readonly jsonByteLength: number;
  readonly jsonStringBytes: number;
  readonly sourceByteLength: number;
  readonly valueCount: number;
}
const snapshots = new WeakMap<OwnedPdfInput, PdfInputSnapshot>();
const MAX_JSON_BYTES = 8 * 1024 * 1024, MAX_VALUES = 1_000_000, MAX_DEPTH = 64;

/** Count JSON before cloning/stringifying; do not invoke getters or toJSON hooks. */
function measureJson(value: unknown): { bytes: number; stringBytes: number; values: number } {
  let bytes = 0, characters = 0, values = 0;
  const active = new Set<object>();
  function add(byteCount: number, characterCount = byteCount): void {
    bytes += byteCount; characters += characterCount;
    if (bytes > MAX_JSON_BYTES) throw new RangeError('PDF 输入 JSON 超过 8 MiB');
  }
  function string(text: string): void {
    add(2);
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13) add(2);
      else if (code < 32) add(6);
      else if (code < 128) add(1);
      else if (code < 2048) add(2, 1);
      else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) { add(4, 2); i++; }
      else if (code >= 0xd800 && code <= 0xdfff) add(6);
      else add(3, 1);
    }
  }
  function visit(item: unknown, depth: number): void {
    if (++values > MAX_VALUES || depth > MAX_DEPTH) throw new RangeError('PDF 输入对象数量或深度超限');
    if (item === null) { add(4); return; }
    if (typeof item === 'string') { string(item); return; }
    if (typeof item === 'boolean') { add(item ? 4 : 5); return; }
    if (typeof item === 'number' && Number.isFinite(item)) { add(String(item).length); return; }
    if (typeof item !== 'object') throw new TypeError('PDF 输入必须是有限 JSON 值');
    if (active.has(item)) throw new TypeError('PDF 输入不能循环引用');
    if (Object.hasOwn(item, 'toJSON') || Object.getOwnPropertySymbols(item).length) throw new TypeError('PDF 输入不能包含非 JSON 属性');
    const array = Array.isArray(item), prototype = Object.getPrototypeOf(item);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) throw new TypeError('PDF 输入必须使用普通 JSON 对象');
    active.add(item); add(2);
    if (array) {
      if (item.length > MAX_VALUES - values) throw new RangeError('PDF 输入对象数量超限');
      for (let i = 0; i < item.length; i++) {
        const property = Object.getOwnPropertyDescriptor(item, String(i));
        if (!property || !('value' in property)) throw new TypeError('PDF 输入不能包含空数组项或访问器');
        if (i) add(1); visit(property.value, depth + 1);
      }
    } else {
      let first = true;
      for (const key in item) {
        if (!Object.hasOwn(item, key)) continue;
        const property = Object.getOwnPropertyDescriptor(item, key)!;
        if (!('value' in property)) throw new TypeError('PDF 输入不能包含访问器');
        if (!first) add(1); first = false; string(key); add(1); visit(property.value, depth + 1);
      }
    }
    active.delete(item);
  }
  visit(value, 0); return { bytes, stringBytes: characters * 2, values };
}
function freezeJson<T>(value: T): T {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) freezeJson(child); Object.freeze(value); }
  return value;
}

/** Capture is synchronous: callers must run it before their first await/import. */
export function capturePdfInput(request: PdfExportRequest, budget: PdfWorkBudget): OwnedPdfInput {
  // Bound the caller's original values before either normalization or clonePoster.
  const raw = { scene: request.scene, pageIds: request.pageIds, title: request.title, settings: request.settings };
  measureJson(raw);
  assertPosterScene(request.scene);
  if (typeof request.title !== 'string') throw new TypeError('PDF 标题无效');
  if (!Array.isArray(request.pageIds) || !request.pageIds.length || request.pageIds.length > 20 || new Set(request.pageIds).size !== request.pageIds.length) throw new TypeError('PDF 页面选择无效');
  for (const id of request.pageIds) if (typeof id !== 'string' || !Object.hasOwn(request.scene.pages, id) || !request.scene.pageOrder.includes(id)) throw new TypeError('PDF 页面不存在：' + id);
  const settings = normalizePdfSettings(request.settings);
  for (const id of Object.keys(settings.perPage)) if (!Object.hasOwn(request.scene.pages, id)) throw new TypeError('PDF 分页尺寸引用不存在：' + id);
  const descriptor = { scene: request.scene, pageIds: request.pageIds, title: request.title, settings }, measured = measureJson(descriptor);
  const required = new Map<string, number>();
  // Same visibility rule as visiblePageElements, without statically importing its
  // font transport/decoder dependencies into the synchronous capture entry point.
  for (const pageId of request.pageIds) {
    const pending = [...request.scene.pages[pageId]!.childIds];
    while (pending.length) {
      const element = request.scene.elements[pending.pop()!]!;
      if (element.hidden || element.opacity === 0) continue;
      if (element.type === 'group') pending.push(...element.childIds);
      else if (element.type === 'image' && element.assetId) required.set(element.assetId, request.scene.assets[element.assetId]!.byteLength);
    }
  }
  if (request.scene.schemaVersion === 4) for (const [id, source] of Object.entries(request.scene.fontSources)) required.set(id, source.byteLength);
  let sourceByteLength = 0;
  for (const [id, length] of required) {
    const source = request.bytes[id];
    if (!Object.hasOwn(request.bytes, id) || !(source instanceof Uint8Array) || source.byteLength !== length || (typeof SharedArrayBuffer !== 'undefined' && source.buffer instanceof SharedArrayBuffer)) throw new TypeError('PDF 素材字节缺失、长度不符或不独占：' + id);
    sourceByteLength += length;
  }
  // Every retained source is counted before the first byte copy. No reservation
  // for JSON strings/encoding is needed here: capture allocates neither.
  const reservation = budget.reserve('source-copy', sourceByteLength);
  try {
    const ownedDescriptor = freezeJson(clonePoster(descriptor)), bytes: LocalAssetBytes = {};
    for (const id of required.keys()) bytes[id] = new Uint8Array(request.bytes[id]!);
    Object.freeze(bytes);
    const input = Object.freeze({ release() { snapshots.delete(input); reservation.release(); } }) as OwnedPdfInput;
    snapshots.set(input, Object.freeze({ ...ownedDescriptor, descriptor: ownedDescriptor, bytes, budget,
      jsonByteLength: measured.bytes, jsonStringBytes: measured.stringBytes, sourceByteLength, valueCount: measured.values }));
    return input;
  } catch (error) { reservation.release(); throw error; }
}

/** Sole trusted internal read capability; released/forged handles cannot reopen. */
export function readPdfInputInternal(input: OwnedPdfInput): PdfInputSnapshot {
  const snapshot = snapshots.get(input);
  if (!snapshot) throw new Error('PDF 输入已释放或无效');
  return snapshot;
}
