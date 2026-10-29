import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { createSBlob, decodeSValue, encodeSValue, isSBlob } from '@unidocs/svalue-codec';
import type { SValue } from '@unidocs/protocol';
import {
  assertPosterScene, assertPosterSnapshot, BUILTIN_FONTS_V4, clonePoster, collectResourceEntries, elementBaseV4, exportNativePoster, hydratePosterSnapshot, importNativePoster,
  initialPosterScene, materializePosterSnapshot, measurePosterSnapshotBudget, sha256Hex,
  type FontSourcesValidator, type PosterDraftSceneV4, type ResourceReadDescriptor,
} from '@unidocs/doctype-poster';
import { collectRetainedBytes, decodeDraft, decodeRecovery, encodeDraft, encodeRecovery, type DraftContent } from '../../packages/view-poster/src/draft-codec.js';
import { captureSelection, pasteSelection } from '../../packages/view-poster/src/editor-actions.js';
import { decodePosterClipboard, encodePosterClipboard } from '../../packages/view-poster/src/system-clipboard.js';

const fontBytes = Uint8Array.from(readFileSync(resolve('packages/view-poster/assets/fonts/DMSans-Regular.ttf')));
const digest = createHash('sha256').update(fontBytes).digest('hex');
function fontScene(): PosterDraftSceneV4 {
  const scene = initialPosterScene(4);
  scene.fontSources.source = { byteLength: fontBytes.length, digest, mediaType: 'font/ttf', embedding: { fsType: 0, policyVersion: 'poster-font-embedding/1' } };
  scene.fonts.face = { kind: 'user', sourceId: 'source', family: 'DM Sans', postscriptName: 'DMSans-Regular', weight: 400, style: 'normal' };
  const style = { fontId: 'face', fontSize: 24, fill: '#112233', letterSpacing: 0, italic: false, underline: false, strikethrough: false };
  scene.elements.text = { ...elementBaseV4('User font', 300, 80), type: 'text', text: 'Hello', defaultStyle: clonePoster(style), runs: [{ start: 0, end: 5, style }], paragraph: { align: 'left', verticalAlign: 'top', lineHeight: 1.2 }, flow: { kind: 'box' } };
  scene.pages['page-1'].childIds = ['text']; return scene;
}
// Persistence tests use real font bytes. This hook verifies transport/metadata
// arguments only; actual font parsing and embedding admission have engine tests.
const validator: FontSourcesValidator = async (scene, bytes) => {
  if (scene.schemaVersion !== 4) throw new Error('Expected v4');
  for (const [id, source] of Object.entries(scene.fontSources)) expect(await sha256Hex(bytes[id])).toBe(source.digest);
};
const options = { validateFontSources: validator };

describe('M4 immutable font persistence', () => {
  it('stores one original source for multiple instances and budgets a font-only real SBlob exactly', async () => {
    const scene = fontScene(); scene.fonts.second = clonePoster(scene.fonts.face);
    const store = vi.fn(async () => createSBlob('1'.repeat(64)));
    const snapshot = await materializePosterSnapshot(scene, { source: fontBytes }, store, options);
    expect(store).toHaveBeenCalledTimes(1); expect(store.mock.calls[0]).toEqual([fontBytes, 'font/ttf']);
    expect(snapshot.schemaVersion).toBe(4);
    if (snapshot.schemaVersion !== 4) throw new Error('Expected v4');
    expect(isSBlob(snapshot.fontSources.source.blob)).toBe(true);
    const actual = encodeSValue(snapshot as unknown as SValue).byteLength;
    expect(measurePosterSnapshotBudget(scene).byteLength).toBe(actual);
    expect(measurePosterSnapshotBudget(snapshot).byteLength).toBe(actual);
    expect(measurePosterSnapshotBudget(scene).valueCount).toBe(measurePosterSnapshotBudget(snapshot).valueCount);
    const read = vi.fn(async (descriptor: ResourceReadDescriptor) => { expect(descriptor.kind).toBe('font'); if (descriptor.kind !== 'font') throw new Error('Expected font'); expect(descriptor.id).toBe('source'); expect(descriptor.metadata.digest).toBe(digest); expect(isSBlob(descriptor.blob)).toBe(true); return fontBytes; });
    expect(await hydratePosterSnapshot(snapshot, read, options)).toEqual({ scene, assets: { source: fontBytes } });
  });

  it('round-trips native v4 but rejects missing admission and mutated content before any store', async () => {
    const scene = fontScene(), store = vi.fn(async () => createSBlob('2'.repeat(64)));
    await expect(materializePosterSnapshot(scene, { source: fontBytes }, store)).rejects.toThrow('准入');
    const changed = fontBytes.slice(); changed[100] ^= 1;
    await expect(materializePosterSnapshot(scene, { source: changed }, store, options)).rejects.toThrow('摘要');
    expect(store).not.toHaveBeenCalled();
    const raw = await exportNativePoster(scene, { source: fontBytes }, options);
    await expect(importNativePoster(raw)).rejects.toThrow('准入');
    expect(await importNativePoster(raw, options)).toEqual({ scene, assets: { source: fontBytes } });
  });

  it('validator-owned mutation cannot change uploaded or exported originals', async () => {
    const scene = fontScene(), store = vi.fn(async (data: Uint8Array) => { expect(data).toEqual(fontBytes); return createSBlob('3'.repeat(64)); });
    const mutate: FontSourcesValidator = async (candidate, bytes) => { bytes.source.fill(0); candidate.pageSize.width = 100; };
    const snapshot = await materializePosterSnapshot(scene, { source: fontBytes }, store, { validateFontSources: mutate });
    expect(snapshot.pageSize).toEqual(scene.pageSize); expect(fontBytes[0]).not.toBe(255);
  });

  it('retains font-only saved, undo, redo and file provenance in a v4 draft and envelope 3', () => {
    const current = initialPosterScene(4), saved = fontScene();
    const state: DraftContent = { version: 4, scene: current, savedScene: saved, undo: [saved], redo: [saved], dirty: true,
      migrationSource: [{ kind: 'file', format: 'native', digest: '4'.repeat(64), savedScene: saved }] };
    const decoded = decodeDraft(encodeDraft(state, { source: fontBytes }));
    expect(decoded.state).toEqual(state); expect(decoded.bytes).toEqual({ source: fontBytes });
    const content = { source: { identity: null, baseVersionIdx: 7, savedScene: saved }, scene: current, undo: [saved], redo: [saved], migrationSource: state.migrationSource! };
    const recovery = encodeRecovery(content, { source: fontBytes }), unpacked = unzipSync(recovery);
    expect(JSON.parse(new TextDecoder().decode(unpacked['recovery.json'])).version).toBe(3);
    expect(decodeRecovery(recovery).content).toEqual(content);
    const envelope = JSON.parse(new TextDecoder().decode(unpacked['recovery.json'])); envelope.version = 2;
    unpacked['recovery.json'] = new TextEncoder().encode(JSON.stringify(envelope));
    expect(() => decodeRecovery(zipSync(unpacked))).toThrow();
  });

  it('rejects same-ID image/font conflicts across retained roots', () => {
    const source = fontScene(), image = initialPosterScene(4);
    image.assets.source = { byteLength: fontBytes.length, width: 1, height: 1, mediaType: 'image/png' };
    expect(() => collectRetainedBytes([source, image], { source: fontBytes })).toThrow('类型或元数据');
  });

  it('copies rich run and empty default fonts with only the selected source closure', () => {
    const scene = fontScene();
    scene.fontSources.unused = clonePoster(scene.fontSources.source);
    scene.elements.empty = { ...clonePoster(scene.elements.text), type: 'text', text: '', runs: [] } as typeof scene.elements.text;
    scene.pages['page-1'].childIds.push('empty');
    const clipboard = captureSelection(scene, { source: fontBytes, unused: fontBytes }, ['empty']);
    expect(Object.keys(clipboard.scene.elements)).toEqual(['empty']);
    expect(collectResourceEntries(clipboard.scene).map(entry => entry.id)).toEqual(['source']);
    const encoded = encodePosterClipboard(scene, { source: fontBytes, unused: fontBytes }, ['empty']);
    const decoded = decodePosterClipboard(encoded)!;
    expect(Object.keys(decoded.bytes)).toEqual(['source']);
    expect(decoded.scene.fonts).toEqual({ face: scene.fonts.face });
  });

  it('conservatively remaps unknown Undo-only IDs and safely reuses known resource descriptors', () => {
    const source = fontScene(), target = initialPosterScene(4), clipboard = captureSelection(source, { source: fontBytes }, ['text']);
    const unknown = pasteSelection(target, 'page-1', clipboard, 0, { source: fontBytes });
    if (unknown.scene.schemaVersion !== 4) throw new Error('Expected v4');
    const unknownId = Object.keys(unknown.scene.fontSources)[0]; expect(unknownId).not.toBe('source');
    expect(Object.keys(unknown.bytes)).toEqual([unknownId]);
    const known = new Map(collectResourceEntries(source).map(entry => [entry.id, entry]));
    const reused = pasteSelection(target, 'page-1', clipboard, 0, { source: fontBytes }, known);
    expect(Object.keys(reused.bytes)).toEqual([]);
    if (reused.scene.schemaVersion !== 4) throw new Error('Expected v4');
    expect(Object.keys(reused.scene.fontSources)).toEqual(['source']);
  });

  it.each(['reversed record', 'reversed null-prototype record', 'real SDK SValue round trip'])('reuses an identical builtin after %s without depending on key order', representation => {
    const source = fontScene(); source.fontSources = {}; source.fonts = { 'noto-regular': clonePoster(BUILTIN_FONTS_V4['noto-regular']) };
    const text = source.elements.text; if (text.type !== 'text') throw new Error('Expected text');
    text.defaultStyle.fontId = 'noto-regular'; text.runs[0].style.fontId = 'noto-regular';
    let target = initialPosterScene(4); target.fonts = clonePoster(source.fonts);
    if (representation === 'real SDK SValue round trip') {
      const decoded = decodeSValue(encodeSValue(target as unknown as SValue)); assertPosterScene(decoded);
      if (decoded.schemaVersion !== 4) throw new Error('Expected v4'); target = decoded;
    } else {
      const reversed = Object.fromEntries(Object.entries(target.fonts['noto-regular']).reverse());
      target.fonts['noto-regular'] = Object.assign(representation.includes('null-prototype') ? Object.create(null) : {}, reversed);
    }
    expect(Object.keys(target.fonts['noto-regular'])).not.toEqual(Object.keys(source.fonts['noto-regular']));
    const before = clonePoster(target), clipboard = decodePosterClipboard(encodePosterClipboard(source, {}, ['text']))!;
    const pasted = pasteSelection(target, 'page-1', clipboard, 0);
    expect(pasted.scene.fonts).toEqual(source.fonts); expect(pasted.bytes).toEqual({});
    expect(pasted.scene.elements[pasted.ids[0]]).toMatchObject({ defaultStyle: { fontId: 'noto-regular' }, runs: [{ style: { fontId: 'noto-regular' } }] });
    expect(target).toEqual(before);
  });

  it('still rejects changed builtin identity fields without modifying the target', () => {
    const source = initialPosterScene(4); source.fonts['noto-regular'] = clonePoster(BUILTIN_FONTS_V4['noto-regular']);
    const target = clonePoster(source), before = clonePoster(target);
    for (const [field, value] of Object.entries({ family: 'Another family', weight: 700, style: 'italic', builtinVersion: 'other-version', digest: '0'.repeat(64), kind: 'user' })) {
      const changed = clonePoster(source); Object.assign(changed.fonts['noto-regular'], { [field]: value });
      expect(() => pasteSelection(target, 'page-1', { scene: changed, ids: [], bytes: {} })).toThrow();
      expect(target).toEqual(before);
    }
  });

  it('reuses user font instances and original source bytes after actual SBlob/CBOR hydration', async () => {
    const source = fontScene(), snapshot = await materializePosterSnapshot(source, { source: fontBytes }, async () => createSBlob(digest), options);
    const formal = decodeSValue(encodeSValue(snapshot as unknown as SValue)); assertPosterSnapshot(formal);
    const hydrated = await hydratePosterSnapshot(formal, async () => fontBytes.slice(), options);
    if (hydrated.scene.schemaVersion !== 4 || formal.schemaVersion !== 4) throw new Error('Expected v4');
    expect(Object.getPrototypeOf(formal.fontSources.source)).toBeNull();
    expect(Object.keys(hydrated.scene.fontSources.source)).not.toEqual(Object.keys(source.fontSources.source));
    const before = clonePoster(hydrated.scene), known = new Map(collectResourceEntries(hydrated.scene).map(entry => [entry.id, entry]));
    const pasted = pasteSelection(hydrated.scene, 'page-1', captureSelection(source, { source: fontBytes }, ['text']), 0, hydrated.assets, known);
    if (pasted.scene.schemaVersion !== 4) throw new Error('Expected v4');
    expect(pasted.scene.fontSources).toEqual(source.fontSources); expect(pasted.scene.fonts).toEqual(source.fonts); expect(pasted.bytes).toEqual({});
    expect(pasted.scene.elements[pasted.ids[0]]).toMatchObject({ defaultStyle: { fontId: 'face' } }); expect(hydrated.scene).toEqual(before);
  });

  it('rejects mismatched retained source metadata and never reuses a different user instance', () => {
    const source = fontScene(), target = clonePoster(source), clipboard = captureSelection(source, { source: fontBytes }, ['text']), before = clonePoster(target);
    const known = new Map(collectResourceEntries(source).map(entry => [entry.id, entry]));
    const entry = known.get('source')!; if (entry.kind !== 'font') throw new Error('Expected font source');
    entry.metadata.embedding.fsType = 16;
    expect(() => pasteSelection(target, 'page-1', clipboard, 0, { source: fontBytes }, known)).toThrow('目标保留素材的类型或元数据不一致');
    expect(target).toEqual(before);
    target.fonts.face = { ...target.fonts.face, weight: 700 };
    const pasted = pasteSelection(target, 'page-1', clipboard, 0, { source: fontBytes });
    expect(pasted.scene.fonts.face).toEqual(target.fonts.face);
    const text = pasted.scene.elements[pasted.ids[0]]; if (text.type !== 'text' || !('defaultStyle' in text)) throw new Error('Expected rich text');
    expect(text.defaultStyle.fontId).not.toBe('face'); expect(pasted.scene.fonts[text.defaultStyle.fontId]).toEqual(source.fonts.face);
  });
});
