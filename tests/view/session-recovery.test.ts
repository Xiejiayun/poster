import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ViewDraft } from '@unidocs/protocol-platform';
import type { HostImplementation } from '@unidocs/view-client';
import { decodeSValue } from '@unidocs/svalue-codec';
import {
  BUILTIN_FONTS, clonePoster, elementBase, initialPosterScene, migratePosterSceneToV2, toDraftScene,
  type LocalAssetBytes, type PosterDraftScene, type PosterSnapshot,
} from '@unidocs/doctype-poster';
import { PosterSession } from '../../packages/view-poster/src/session.js';
import { canonicalScene, decodeDraft, decodeRecovery, encodeRecovery } from '../../packages/view-poster/src/draft-codec.js';
import manifest from '../fixtures/v1/manifest.json' with { type: 'json' };

const fixture = (path: string) => Uint8Array.from(readFileSync(new URL(`../fixtures/v1/${path}`, import.meta.url)));
const formal = toDraftScene(decodeSValue(fixture('formal-v1.svalue')) as unknown as PosterSnapshot);
const formalBytes = { 'fixture-photo-a': fixture(manifest.assets.A.path) };
const identity = { documentId: 'authorized-fixture-document', documentType: 'unidocs.poster/v1' };
const digest = (scene: PosterDraftScene) => createHash('sha256').update(canonicalScene(scene)).digest('hex');
const sessions: PosterSession[] = [];
// Let the runner deliver worker RPC updates between CPU-heavy fixture cases.
afterEach(async () => { sessions.splice(0).forEach(session => session.dispose()); await setImmediate(); });
function hostFor(original: ViewDraft | null = null, base = 0) {
  let draft = original, version = base;
  const unused = async (): Promise<never> => { throw new Error('Unused test transport'); };
  const host = {
    loadDraft: vi.fn(async () => draft),
    saveDraft: vi.fn<HostImplementation['saveDraft']>(async request => { draft = { ...request, bytes: request.bytes.slice(0), updatedAt: new Date().toISOString() }; return draft; }),
    commitVersion: vi.fn<HostImplementation['commitVersion']>(async request => { if (request.baseVersionIdx !== version) throw new Error('base conflict'); return { versionIdx: ++version }; }),
    storeBlob: vi.fn<HostImplementation['storeBlob']>(async ({ bytes, contentType }) => ({ blobHash: 'a'.repeat(64), size: bytes.byteLength, contentType })),
    readBlob: vi.fn(unused), download: unused, composeComment: unused, listDrafts: async () => [],
    selectThread: unused, listThreads: unused, getThread: unused, createThread: unused, appendComment: unused,
  } satisfies HostImplementation;
  return { host, draft: () => draft };
}
function frozenDraft(kind: 'complete' | 'savedOnlyMissing'): ViewDraft {
  const entry = manifest.expected.drafts[kind];
  return { ...entry.envelope, bytes: fixture(entry.path).buffer };
}
function session(options: ConstructorParameters<typeof PosterSession>[0]) { const value = new PosterSession(options); sessions.push(value); return value; }
function source(kind: 'complete' | 'savedOnlyMissing' = 'complete') {
  const transport = hostFor(frozenDraft(kind), 2);
  const value = session({ host: transport.host, scene: formal, bytes: formalBytes, baseVersionIdx: 2, sourceIdentity: identity });
  return { ...transport, session: value };
}
function target(base = 7) {
  const transport = hostFor(null, base), scene = initialPosterScene(2); scene.pages['page-1'].name = 'Target own formal page';
  const value = session({ host: transport.host, scene, baseVersionIdx: base, sourceIdentity: { documentId: 'new-target-document', documentType: 'unidocs.poster/v2' } });
  return { ...transport, scene, session: value };
}

describe('frozen M1 drafts and explicit recovery migration', () => {
  it.each(['complete', 'savedOnlyMissing'] as const)('validates every %s scene and retained image against frozen digests', kind => {
    const expected = manifest.expected.drafts[kind], raw = fixture(expected.path), before = Uint8Array.from(raw);
    const decoded = decodeDraft(raw);
    expect(digest(decoded.state.scene)).toBe(expected.nodes.scene.canonicalSha256);
    expect(digest(decoded.state.savedScene)).toBe(expected.nodes.savedScene.canonicalSha256);
    expect(decoded.state.undo.map(digest)).toEqual(expected.nodes.undo.map(node => node.canonicalSha256));
    expect(decoded.state.redo.map(digest)).toEqual(expected.nodes.redo.map(node => node.canonicalSha256));
    expect(decoded.missingSavedAssetIds).toEqual(expected.missingSavedAssets);
    for (const [id, bytes] of Object.entries(decoded.bytes)) {
      const asset = Object.values(manifest.assets).find(asset => asset.assetId === id)!;
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(asset.contentSha256);
    }
    expect(Buffer.compare(raw, before)).toBe(0);
  });

  it('restores complete v1 scene, undo and redo, and keeps the v1 document writable', async () => {
    const loaded = source(), decoded = decodeDraft(fixture('draft-v1-complete.zip'));
    await loaded.session.restoreDraft();
    expect(loaded.session.scene).toEqual(decoded.state.scene); expect(loaded.session.scene.schemaVersion).toBe(1);
    expect(loaded.session.canUndo).toBe(true); expect(loaded.session.canRedo).toBe(true);
    loaded.session.redo(); expect(loaded.session.scene).toEqual(decoded.state.redo[0]);
    loaded.session.undo(); expect(loaded.session.scene).toEqual(decoded.state.scene);
    loaded.session.apply([{ type: 'updateText', elementId: 'fixture-edit-text', text: '旧文档仍可编辑\n完整保留' }]);
    await loaded.session.save();
    expect(loaded.host.commitVersion.mock.calls[0][0].snapshot).toMatchObject({ schemaVersion: 1 });
    expect(loaded.session.baseVersionIdx).toBe(3);
    expect(loaded.draft()?.format).toBe('unidocs.poster.draft/v1');
  });

  it('supplements only saved-only A from the exact authorized formal base and retains the original broken ZIP', async () => {
    const loaded = source('savedOnlyMissing'), raw = fixture('draft-v1-saved-only-missing.zip');
    await loaded.session.restoreDraft();
    expect(Object.keys(loaded.session.bytes).sort()).toEqual(['fixture-photo-a', 'fixture-photo-b', 'fixture-photo-c', 'fixture-photo-d']);
    expect(Buffer.compare(loaded.session.bytes['fixture-photo-a'], formalBytes['fixture-photo-a'])).toBe(0);
    // Native comparison remains byte-for-byte, without enumerating every byte
    // as an object property in the assertion library for these large fixtures.
    expect(Buffer.compare((await loaded.session.exportOriginalDraft()).bytes, raw)).toBe(0);
    expect(decodeDraft(raw).missingSavedAssetIds).toEqual(['fixture-photo-a']);
    expect(loaded.host.readBlob).not.toHaveBeenCalled(); expect(loaded.host.saveDraft).not.toHaveBeenCalled();
    const recovery = decodeRecovery(await loaded.session.exportRecovery());
    expect(recovery.content.source).toEqual({ identity, baseVersionIdx: 2, savedScene: formal });
    expect(recovery.content.undo).toHaveLength(29); expect(recovery.content.redo).toHaveLength(1);
    expect(Buffer.compare(recovery.bytes['fixture-photo-a'], formalBytes['fixture-photo-a'])).toBe(0);
  });

  it.each(['wrong-base', 'wrong-scene', 'no-host-identity'] as const)('rejects saved-only supplementation with %s and offers exact raw backup', async scenario => {
    const transport = hostFor(frozenDraft('savedOnlyMissing'), 2), scene = clonePoster(formal);
    if (scenario === 'wrong-scene') scene.pages[scene.pageOrder[0]].name = 'Different formal content';
    const value = session({ host: transport.host, scene, bytes: formalBytes, baseVersionIdx: scenario === 'wrong-base' ? 3 : 2, ...(scenario === 'no-host-identity' ? {} : { sourceIdentity: identity }) });
    const before = clonePoster(value.scene);
    await expect(value.restoreDraft()).rejects.toThrow('授权基版不匹配');
    expect(value.scene).toEqual(before); expect(value.canExportRecovery).toBe(false); expect(value.originalDraftAvailable).toBe(true);
    expect(Buffer.compare((await value.exportOriginalDraft()).bytes, fixture('draft-v1-saved-only-missing.zip'))).toBe(0);
    expect(transport.host.saveDraft).not.toHaveBeenCalled(); expect(transport.host.commitVersion).not.toHaveBeenCalled();
    expect(() => value.apply([{ type: 'setBackground', pageId: value.scene.pageOrder[0], background: '#ffffff' }])).toThrow('草稿恢复未完成');
  });

  it('retains the original bytes even when metadata cannot be decoded', async () => {
    const raw = Uint8Array.of(1, 2, 255, 0), transport = hostFor({ ...frozenDraft('complete'), bytes: raw.buffer });
    const value = session({ host: transport.host, scene: formal, bytes: formalBytes, baseVersionIdx: 2, sourceIdentity: identity });
    await expect(value.restoreDraft()).rejects.toThrow();
    const backup = await value.exportOriginalDraft(); expect(Buffer.compare(backup.bytes, raw)).toBe(0);
    backup.bytes[0] = 9; expect(Buffer.compare((await value.exportOriginalDraft()).bytes, raw)).toBe(0);
    await expect(value.flushDraft()).rejects.toThrow('不能覆盖'); expect(transport.host.saveDraft).not.toHaveBeenCalled();
  });

  it('never loads a local draft in a historical/preview session and exports its formal content', async () => {
    const transport = hostFor(frozenDraft('savedOnlyMissing'));
    const value = session({ host: transport.host, scene: formal, bytes: formalBytes, baseVersionIdx: 2, sourceIdentity: identity, readOnly: true });
    await value.restoreDraft(); expect(transport.host.loadDraft).not.toHaveBeenCalled(); expect(value.originalDraftAvailable).toBe(false);
    const recovery = decodeRecovery(await value.exportRecovery());
    expect(recovery.content.scene).toEqual(formal); expect(recovery.content.undo).toEqual([]); expect(recovery.content.redo).toEqual([]);
    expect(() => value.replace(formal)).toThrow('只读');
  });

  it.each(['complete', 'savedOnlyMissing'] as const)('migrates %s to v2 without transplanting its Host identity/base or savedScene', async kind => {
    const loaded = source(kind); await loaded.session.restoreDraft();
    const recovery = await loaded.session.exportRecovery(), decoded = decodeRecovery(recovery), destination = target();
    await destination.session.importRecovery(recovery);
    expect(destination.session.scene).toEqual(migratePosterSceneToV2(decoded.content.scene));
    expect(destination.session.baseVersionIdx).toBe(7); expect(destination.session.sourceIdentity?.documentId).toBe('new-target-document');
    expect(destination.session.dirty).toBe(true); expect(destination.host.commitVersion).not.toHaveBeenCalled();
    await destination.session.flushDraft();
    const saved = decodeDraft(new Uint8Array(destination.draft()!.bytes));
    expect(saved.state.version).toBe(2); expect(saved.state.savedScene).toEqual(destination.scene);
    expect(saved.state.undo).toEqual(decoded.content.undo.map(migratePosterSceneToV2));
    expect(saved.state.redo).toEqual(decoded.content.redo.map(migratePosterSceneToV2));
    expect(saved.state.migrationSource).toEqual([decoded.content.source]);
    expect(destination.draft()?.baseVersionIdx).toBe(7); expect(destination.draft()?.format).toBe('unidocs.poster.draft/v2');
    const reopened = session({ host: destination.host, scene: destination.scene, baseVersionIdx: 7 });
    await reopened.restoreDraft(); expect(reopened.scene).toEqual(destination.session.scene);
    reopened.redo(); expect(reopened.scene).toEqual(migratePosterSceneToV2(decoded.content.redo[0]));
    reopened.undo(); expect(reopened.scene).toEqual(destination.session.scene);
    await reopened.save();
    expect(destination.host.commitVersion.mock.calls[0][0].baseVersionIdx).toBe(7);
    expect(destination.host.commitVersion.mock.calls[0][0].snapshot).toMatchObject({ schemaVersion: 2 });
    expect(loaded.session.scene.schemaVersion).toBe(1); expect(loaded.host.saveDraft).not.toHaveBeenCalled();
  });

  it.each(['v1', 'readonly', 'input', 'dirty', 'history', 'conflict'] as const)('blocks recovery import into a %s target without any mutation', async condition => {
    const loaded = source(); await loaded.session.restoreDraft(); const recovery = await loaded.session.exportRecovery();
    const destination = target();
    let value = destination.session;
    if (condition === 'v1') value = session({ host: destination.host, scene: initialPosterScene(1), baseVersionIdx: 7 });
    if (condition === 'readonly') value.readOnly = true;
    if (condition === 'input') value.pendingInput = true;
    if (condition === 'conflict') value.conflict = true;
    if (condition === 'dirty' || condition === 'history') value.apply([{ type: 'setBackground', pageId: 'page-1', background: '#123456' }]);
    if (condition === 'history') value.undo();
    const before = clonePoster(value.scene), bytes = value.bytes, budget = value.budgetUsage;
    expect(value.recoveryImportBlockedReason).toBeTruthy(); await expect(value.importRecovery(recovery)).rejects.toThrow();
    expect(value.scene).toEqual(before); expect(value.bytes).toBe(bytes); expect(value.baseVersionIdx).toBe(7); expect(value.budgetUsage).toBe(budget);
    expect(destination.host.commitVersion).not.toHaveBeenCalled();
  });

  it('rejects recovery when image validation races an edit, without replacing that edit', async () => {
    const loaded = source(); await loaded.session.restoreDraft(); const recovery = await loaded.session.exportRecovery();
    let resolve!: () => void; const gate = new Promise<void>(done => { resolve = done; });
    const transport = hostFor(), value = session({ host: transport.host, scene: initialPosterScene(2), baseVersionIdx: 0, validateAssets: async () => gate });
    const importing = value.importRecovery(recovery);
    value.apply([{ type: 'setBackground', pageId: 'page-1', background: '#123456' }]);
    resolve(); await expect(importing).rejects.toThrow('状态发生变化'); expect(value.scene.pages['page-1'].background).toBe('#123456');
  });

  it('preserves preceding migration sources on repeated exports and rejects an overlong provenance chain', async () => {
    const loaded = source(); await loaded.session.restoreDraft(); const one = target(); await one.session.importRecovery(await loaded.session.exportRecovery());
    const exported = decodeRecovery(await one.session.exportRecovery());
    expect(exported.content.source.savedScene).toEqual(one.scene); expect(exported.content.migrationSource).toHaveLength(1);
    const two = target(9); await two.session.importRecovery(encodeRecovery(exported.content, exported.bytes));
    const twice = decodeRecovery(await two.session.exportRecovery()); expect(twice.content.migrationSource).toHaveLength(2);
    const full = { ...exported.content, migrationSource: Array.from({ length: 8 }, () => clonePoster(exported.content.migrationSource[0])) };
    const untouched = target(11), before = untouched.session.scene;
    await expect(untouched.session.importRecovery(encodeRecovery(full, exported.bytes))).rejects.toThrow('来源历史超过上限');
    expect(untouched.session.scene).toBe(before); expect(untouched.host.saveDraft).not.toHaveBeenCalled();
  });
});

function textScene(count: number, text: (index: number) => string, version: 1 | 2 = 2): PosterDraftScene {
  const scene = initialPosterScene(version); scene.fonts['noto-regular'] = clonePoster(BUILTIN_FONTS['noto-regular']);
  for (let index = 0; index < count; index++) {
    const id = `text-${index}`; scene.pages['page-1'].childIds.push(id);
    scene.elements[id] = { ...elementBase(id, 100, 100), type: 'text', text: text(index), fontId: 'noto-regular', fontSize: 16, fill: '#112233', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' };
  }
  return scene;
}
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => { let crc = index; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); return crc >>> 0; });
function paddedPng(byteLength: number): Uint8Array {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/mXPo5QAAAABJRU5ErkJggg==', 'base64');
  // A valid private ancillary chunk carries low-entropy test data. These are
  // actual PNG bytes; padding isolates byte budgets from decoded-pixel budgets.
  const extra = new Uint8Array(byteLength - png.length), view = new DataView(extra.buffer);
  view.setUint32(0, extra.length - 12); extra.set(new TextEncoder().encode('paDd'), 4);
  let crc = 0xffffffff; for (const byte of extra.subarray(4, -4)) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  view.setUint32(extra.length - 4, (crc ^ 0xffffffff) >>> 0);
  const result = new Uint8Array(byteLength); result.set(png.subarray(0, 33)); result.set(extra, 33); result.set(png.subarray(33), 33 + extra.length); return result;
}
function assetScene(id: string, bytes: Uint8Array): PosterDraftScene {
  const scene: PosterDraftScene = initialPosterScene(2); scene.assets[id] = { byteLength: bytes.length, mediaType: 'image/png', width: 1, height: 1 }; return scene;
}

describe('complete candidate admission before session publication', () => {
  it('keeps a valid large v1 formal snapshot readable even when its local draft cannot fit', async () => {
    const transport = hostFor(), scene = textScene(100, () => '\0'.repeat(10000), 1);
    const value = session({ host: transport.host, scene, baseVersionIdx: 0, readOnly: true });
    expect(value.scene).toEqual(scene); expect(value.budgetUsage.snapshotBytes).toBeLessThan(8 * 1024 * 1024);
    expect(value.budgetUsage.draftBytesExact).toBe(false); expect(value.budgetUsage.draftBudgetError).toContain('上限');
    expect(value.budgetUsage.draftBytes).toBeGreaterThan(8 * 1024 * 1024);
    expect(decodeRecovery(await value.exportRecovery()).content.scene).toEqual(scene);
    expect(transport.host.loadDraft).not.toHaveBeenCalled();
  }, 20000);

  it('counts saved-only image bytes after they leave the entire undo window and rejects the candidate atomically', async () => {
    const png = paddedPng(Math.floor(3.2 * 1024 * 1024)), transport = hostFor();
    const value = session({ host: transport.host, scene: assetScene('saved', png), bytes: { saved: png }, baseVersionIdx: 0 });
    for (let index = 0; index < 32; index++) { const next = initialPosterScene(2); next.pages['page-1'].name = `Changed ${index}`; value.replace(next); await setImmediate(); }
    expect(value.scene.assets).toEqual({}); expect(Buffer.compare(value.bytes.saved, png)).toBe(0);
    const before = value.scene, budget = value.budgetUsage, bytes = value.bytes;
    await value.flushDraft(); const raw = Uint8Array.from(new Uint8Array(transport.draft()!.bytes));
    expect(() => value.replace(assetScene('new', png), { new: png })).toThrow('保留历史');
    expect(value.scene).toBe(before); expect(value.bytes).toBe(bytes); expect(value.budgetUsage).toEqual(budget); expect(value.baseVersionIdx).toBe(0);
    expect(Buffer.compare(new Uint8Array(transport.draft()!.bytes), raw)).toBe(0);
    value.undo(); expect(value.scene.pages['page-1'].name).toBe('Changed 30');
  }, 30000);

  it('rejects reusing a retained asset ID with different bytes or metadata', () => {
    const png = paddedPng(1024), transport = hostFor(), value = session({ host: transport.host, scene: assetScene('photo', png), bytes: { photo: png }, baseVersionIdx: 0 });
    value.replace(initialPosterScene(2)); const before = value.scene, bytes = value.bytes;
    const changed = Uint8Array.from(png); changed[50] = 4;
    expect(() => value.replace(assetScene('photo', changed), { photo: changed })).toThrow('标识已被使用');
    const differentMetadata = assetScene('photo', png); differentMetadata.assets.photo.width = 2;
    expect(() => value.replace(differentMetadata)).toThrow('元数据不一致');
    expect(value.scene).toBe(before); expect(value.bytes).toBe(bytes);
  });

  it('counts source savedScene assets in the migration provenance budget', async () => {
    const png = paddedPng(Math.floor(3.2 * 1024 * 1024)), transport = hostFor(), value = session({ host: transport.host, scene: initialPosterScene(2), baseVersionIdx: 0 });
    const sourceSaved = assetScene('source-saved', png), recovery = encodeRecovery({ source: { identity: null, baseVersionIdx: 19, savedScene: sourceSaved }, scene: initialPosterScene(2), undo: [], redo: [], migrationSource: [] }, { 'source-saved': png });
    await value.importRecovery(recovery); expect(value.budgetUsage.currentAssetBytes).toBe(0); expect(value.budgetUsage.retainedAssetBytes).toBe(png.length);
    const before = value.scene, budget = value.budgetUsage;
    expect(() => value.replace(assetScene('another', png), { another: png })).toThrow('保留历史');
    expect(value.scene).toBe(before); expect(value.budgetUsage).toBe(budget); expect(value.baseVersionIdx).toBe(0);
  }, 20000);

  it('retains the in-flight save snapshot after 30 edits and budgets its bytes before that snapshot becomes saved', async () => {
    const transport = hostFor(), value = session({ host: transport.host, scene: initialPosterScene(2), baseVersionIdx: 0 });
    const png = paddedPng(256 * 1024); value.replace(assetScene('saving', png), { saving: png });
    let resolve!: (value: { versionIdx: number }) => void;
    const committed = new Promise<{ versionIdx: number }>(done => { resolve = done; }); transport.host.commitVersion.mockImplementationOnce(async () => committed);
    const saving = value.save(); await vi.waitFor(() => expect(transport.host.commitVersion).toHaveBeenCalledOnce());
    for (let index = 0; index < 32; index++) { const next = initialPosterScene(2); next.pages['page-1'].name = `During save ${index}`; value.replace(next); await setImmediate(); }
    expect(Buffer.compare(value.bytes.saving, png)).toBe(0); expect(value.budgetUsage.retainedAssetBytes).toBe(png.length);
    const large = paddedPng(3 * 1024 * 1024 - 64), next = assetScene('one', large); next.assets.two = clonePoster(next.assets.one);
    const before = value.scene;
    expect(() => value.replace(next, { one: large, two: large })).toThrow('保留历史'); expect(value.scene).toBe(before);
    resolve({ versionIdx: 1 }); await saving;
    expect(value.baseVersionIdx).toBe(1); expect(value.dirty).toBe(true); expect(Buffer.compare(value.bytes.saving, png)).toBe(0);
    const stored = decodeDraft(new Uint8Array(transport.draft()!.bytes));
    expect(stored.state.savedScene.assets.saving).toBeDefined(); expect(Buffer.compare(stored.bytes.saving, png)).toBe(0);
  }, 30000);

  it('rejects a Host-oversized current scene before changing draft or calling storage', async () => {
    const destination = target(), before = destination.session.scene, bytes = destination.session.bytes, budget = destination.session.budgetUsage;
    await destination.session.flushDraft(); const original = Uint8Array.from(new Uint8Array(destination.draft()!.bytes));
    const tooBig = textScene(300, () => '海'.repeat(10000));
    expect(() => destination.session.replace(tooBig)).toThrow('正式快照字节预算');
    expect(destination.session.scene).toBe(before); expect(destination.session.bytes).toBe(bytes); expect(destination.session.budgetUsage).toEqual(budget);
    expect(Buffer.compare(new Uint8Array(destination.draft()!.bytes), original)).toBe(0); expect(destination.host.storeBlob).not.toHaveBeenCalled();
  });

  it('rejects an actually compressed draft over 8 MiB while each snapshot and expanded history still fit', async () => {
    const destination = target(); let seed = 0x12345678;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const randomText = () => {
      const bytes = new Uint8Array(10000);
      for (let index = 0; index < bytes.length; index++) { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; bytes[index] = alphabet.charCodeAt(seed >>> 26); }
      return new TextDecoder().decode(bytes);
    };
    const first = textScene(400, randomText), second = textScene(400, randomText), third = textScene(400, randomText);
    destination.session.replace(first); destination.session.replace(second);
    await destination.session.flushDraft();
    const before = destination.session.scene, bytes = destination.session.bytes, budget = destination.session.budgetUsage, stored = Uint8Array.from(new Uint8Array(destination.draft()!.bytes));
    expect(budget.draftBytesExact).toBe(true); expect(budget.draftBytes).toBeLessThan(8 * 1024 * 1024);
    expect(() => destination.session.replace(third)).toThrow('草稿超过本地保存上限');
    expect(destination.session.scene).toBe(before); expect(destination.session.bytes).toBe(bytes); expect(destination.session.budgetUsage).toBe(budget);
    expect(Buffer.compare(new Uint8Array(destination.draft()!.bytes), stored)).toBe(0); expect(destination.session.baseVersionIdx).toBe(7);
    destination.session.undo(); expect(destination.session.scene).toEqual(first);
  }, 60000);

  it('rejects the full expanded history at 64 MiB without dropping any undo entries to make it fit', async () => {
    const transport = hostFor(), scene = textScene(100, () => '\0'.repeat(10000)), value = session({ host: transport.host, scene, baseVersionIdx: 0 });
    let accepted = 0, rejected = false;
    for (let index = 0; index < 15; index++) {
      const next = clonePoster(value.scene); next.pages['page-1'].name = `Expanded ${index}`;
      const before = value.scene, budget = value.budgetUsage;
      try { value.replace(next); accepted++; }
      catch (error) { expect(String(error)).toContain('解压后'); expect(value.scene).toBe(before); expect(value.budgetUsage).toBe(budget); rejected = true; break; }
      await setImmediate();
    }
    expect(rejected).toBe(true); expect(accepted).toBeGreaterThan(0); expect(accepted).toBeLessThan(30);
    for (let index = 0; index < accepted; index++) { value.undo(); await setImmediate(); }
    expect(value.scene).toEqual(scene); expect(value.canUndo).toBe(false); expect(value.canRedo).toBe(true);
  }, 60000);
});
