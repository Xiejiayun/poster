import { crc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { initialPosterSnapshot, toDraftScene } from '@unidocs/doctype-poster';
import { decodeDraft, encodeDraft, MAX_DRAFT_EXPANDED_BYTES, type DraftContent } from '../../packages/view-poster/src/draft-codec.js';

const state = (): DraftContent => {
  const scene = toDraftScene(initialPosterSnapshot(2));
  return { version: 2, scene, savedScene: scene, undo: [], redo: [], dirty: false };
};
const metadata = (): Uint8Array => strToU8(JSON.stringify({ ...state(), assets: [] }));
const archive = (value: Uint8Array = metadata()): Uint8Array => zipSync({ 'draft.json': value }, { level: 6 });
function directory(bytes: Uint8Array): { view: DataView; central: number; local: number; end: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), end = bytes.length - 22;
  const central = view.getUint32(end + 16, true), local = view.getUint32(central + 42, true);
  return { view, central, local, end };
}
function declaredContent(bytes: Uint8Array, size: number, crc: number): void {
  const { view, central, local } = directory(bytes);
  view.setUint32(local + 22, size, true); view.setUint32(central + 24, size, true);
  view.setUint32(local + 14, crc, true); view.setUint32(central + 16, crc, true);
}

describe('draft ZIP admission checks actual content before accepting metadata', () => {
  it('round-trips an ordinary writer archive', () => {
    expect(decodeDraft(encodeDraft(state(), {}))).toEqual({ state: state(), bytes: {}, missingSavedAssetIds: [] });
  });
  it('rejects DEFLATE output hidden beyond a valid declared JSON prefix and matching prefix CRC', () => {
    const prefix = metadata(), expanded = new Uint8Array(prefix.length + 100_000);
    expanded.set(prefix); expanded.fill(33, prefix.length);
    const bytes = archive(expanded);
    declaredContent(bytes, prefix.length, crc32(prefix));
    // A fixed declared-size unzip buffer truncates this stream into valid JSON.
    // The reader must count the full DEFLATE output instead of trusting that size.
    expect(() => decodeDraft(bytes)).toThrow(/实际解压大小/);
  });
  it('rejects a DEFLATE stream shorter than its declared length', () => {
    const value = metadata(), bytes = archive(value);
    declaredContent(bytes, value.length + 1, crc32(value));
    expect(() => decodeDraft(bytes)).toThrow(/实际解压长度/);
  });
  it('rejects matching local/central CRC fields when the content does not match', () => {
    const value = metadata(), bytes = archive(value);
    declaredContent(bytes, value.length, crc32(value) ^ 1);
    expect(() => decodeDraft(bytes)).toThrow(/校验失败/);
  });
  it('rejects disagreement between the local and central sizes', () => {
    const bytes = archive(), { view, local } = directory(bytes);
    view.setUint32(local + 22, view.getUint32(local + 22, true) + 1, true);
    expect(() => decodeDraft(bytes)).toThrow(/文件长度不一致/);
  });
  it('rejects oversized declared output before allocating a decoded entry', () => {
    const bytes = archive(); declaredContent(bytes, MAX_DRAFT_EXPANDED_BYTES + 1, 0);
    expect(() => decodeDraft(bytes)).toThrow(/解压后超过上限/);
  });
  it('rejects duplicate paths even when both local and central names agree', () => {
    const bytes = zipSync({ 'draft.json': metadata(), 'other.json': metadata() });
    const { view, central } = directory(bytes);
    const second = central + 46 + view.getUint16(central + 28, true) + view.getUint16(central + 30, true) + view.getUint16(central + 32, true);
    const local = view.getUint32(second + 42, true), name = strToU8('draft.json');
    bytes.set(name, second + 46); bytes.set(name, local + 30);
    expect(() => decodeDraft(bytes)).toThrow(/重复路径/);
  });
  it('rejects paths outside the explicit draft and asset layout', () => {
    const bytes = zipSync({ 'draft.json': metadata(), 'assets/../0.bin': new Uint8Array([1]) });
    expect(() => decodeDraft(bytes)).toThrow(/无效或重复路径/);
  });
  it('rejects a local entry range that overlaps another entry', () => {
    const bytes = zipSync({ 'draft.json': metadata(), 'assets/0.bin': new Uint8Array([1]) });
    const { view, central } = directory(bytes);
    view.setUint32(central + 20, view.getUint32(central + 20, true) + 1, true);
    view.setUint32(18, view.getUint32(18, true) + 1, true);
    expect(() => decodeDraft(bytes)).toThrow(/范围重叠/);
  });
  it('rejects an EOCD before the bounded ZIP comment search window', () => {
    const original = archive(), bytes = new Uint8Array(original.length + 65_536);
    bytes.set(original);
    expect(() => decodeDraft(bytes)).toThrow(/ZIP 目录无效/);
  });
  it('rejects undeclared files even if their names match the asset layout', () => {
    const bytes = zipSync({ 'draft.json': metadata(), 'assets/0.bin': new Uint8Array([1]) });
    expect(() => decodeDraft(bytes)).toThrow(/未声明文件/);
  });
  it('rejects malformed UTF-8 rather than replacing invalid bytes in JSON', () => {
    expect(() => decodeDraft(archive(new Uint8Array([0xff])))).toThrow();
  });
  it('rejects unknown metadata fields instead of silently ignoring them', () => {
    expect(() => decodeDraft(archive(strToU8(JSON.stringify({ ...state(), assets: [], futureFlag: true }))))).toThrow(/未知或缺失字段/);
  });
  it('rejects scene version mismatches even when the archive is valid', () => {
    expect(() => decodeDraft(archive(strToU8(JSON.stringify({ ...state(), version: 1, assets: [] }))))).toThrow(/场景版本不一致/);
  });
});
