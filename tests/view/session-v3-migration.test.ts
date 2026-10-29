import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostImplementation } from '@unidocs/view-client';
import type { ViewDraft } from '@unidocs/protocol-platform';
import {
  clonePoster, exportNativePoster, initialPosterScene, type LocalAssetBytes, type PosterDraftScene,
} from '@unidocs/doctype-poster';
import { PosterSession } from '../../packages/view-poster/src/session.js';
import { canonicalScene, collectRetainedBytes, decodeDraft, decodeRecovery, encodeRecovery } from '../../packages/view-poster/src/draft-codec.js';

const fixture = (path: string) => Uint8Array.from(readFileSync(new URL(`../fixtures/v2/${path}`, import.meta.url)));
interface SceneDigest { canonicalSha256: string }
interface FrozenDraft {
  path: string; documentId: string; documentType: string; envelope: Omit<ViewDraft, 'bytes'>;
  nodes: { scene: SceneDigest; savedScene: SceneDigest; undo: SceneDigest[]; redo: SceneDigest[] };
}
const manifest = JSON.parse(new TextDecoder().decode(fixture('manifest.json'))) as {
  expected: { drafts: Record<'complete' | 'savedOnly' | 'provenanceOnly' | 'migratedFromV1', FrozenDraft> };
};
const digest = (scene: PosterDraftScene) => createHash('sha256').update(canonicalScene(scene)).digest('hex');
const byteHashes = (bytes: LocalAssetBytes) => Object.fromEntries(Object.entries(bytes).map(([id, data]) => [id, createHash('sha256').update(data).digest('hex')]));
// Test-side expected migration is intentionally independent of the production router.
function upgraded(scene: PosterDraftScene): PosterDraftScene {
  const copy = clonePoster(scene);
  if (copy.schemaVersion === 4) throw new Error('This fixed-source test only upgrades legacy scenes');
  return { ...copy, schemaVersion: 3, pages: Object.fromEntries(copy.pageOrder.map(id => [id, {
    ...copy.pages[id], size: copy.schemaVersion === 3 ? { ...copy.pages[id].size } : { ...copy.pageSize },
  }])) };
}
const sessions: PosterSession[] = [];
afterEach(async () => { sessions.splice(0).forEach(session => session.dispose()); await setImmediate(); });
function hostFor(original: ViewDraft | null = null, base = 7) {
  let draft = original, version = base;
  const unused = async (): Promise<never> => { throw new Error('Unused capability'); };
  const host = {
    loadDraft: vi.fn(async () => draft), saveDraft: vi.fn<HostImplementation['saveDraft']>(async request => {
      draft = { ...request, bytes: request.bytes.slice(0), updatedAt: new Date().toISOString() }; return draft;
    }), commitVersion: vi.fn<HostImplementation['commitVersion']>(async request => {
      if (request.baseVersionIdx !== version) throw new Error('base conflict'); return { versionIdx: ++version };
    }), storeBlob: vi.fn<HostImplementation['storeBlob']>(async ({ bytes, contentType }) => ({ blobHash: createHash('sha256').update(new Uint8Array(bytes)).digest('hex'), size: bytes.byteLength, contentType })),
    readBlob: vi.fn(unused), listDrafts: async () => [], download: unused, composeComment: unused,
    selectThread: unused, listThreads: unused, getThread: unused, createThread: unused, appendComment: unused,
  } satisfies HostImplementation;
  return { host, draft: () => draft };
}
function session(options: ConstructorParameters<typeof PosterSession>[0]) { const value = new PosterSession(options); sessions.push(value); return value; }
function target(validateAssets?: (scene: PosterDraftScene, bytes: LocalAssetBytes) => Promise<void>) {
  const transport = hostFor(), scene = initialPosterScene(3); scene.pages['page-1'].name = 'Target formal'; scene.pageSize = { width: 640, height: 640 };
  const value = session({ host: transport.host, scene, baseVersionIdx: 7, sourceIdentity: { documentId: 'target-v3', documentType: 'unidocs.poster/v3' }, validateAssets });
  return { ...transport, scene, session: value };
}

describe('fixed v2 drafts and v3 session migration', () => {
  // These compound workflows perform multiple real ZIP decode/restore passes with up to 30 retained history nodes.
  // Their execution budget is separate from the product performance gates.
  it.each(['complete', 'savedOnly', 'provenanceOnly', 'migratedFromV1'] as const)('reads and restores fixed %s as v2, then migrates every ordered history node into v3', async kind => {
    const expected = manifest.expected.drafts[kind], raw = fixture(expected.path), decoded = decodeDraft(raw);
    expect(digest(decoded.state.scene)).toBe(expected.nodes.scene.canonicalSha256);
    expect(digest(decoded.state.savedScene)).toBe(expected.nodes.savedScene.canonicalSha256);
    expect(decoded.state.undo.map(digest)).toEqual(expected.nodes.undo.map(node => node.canonicalSha256));
    expect(decoded.state.redo.map(digest)).toEqual(expected.nodes.redo.map(node => node.canonicalSha256));
    expect(decoded.state.version).toBe(2); expect(decoded.missingSavedAssetIds).toEqual([]);
    const transport = hostFor({ ...expected.envelope, bytes: Uint8Array.from(raw).buffer }, expected.envelope.baseVersionIdx);
    const old = session({ host: transport.host, scene: decoded.state.savedScene,
      bytes: collectRetainedBytes([decoded.state.savedScene], decoded.bytes), baseVersionIdx: expected.envelope.baseVersionIdx,
      sourceIdentity: { documentId: expected.documentId, documentType: expected.documentType } });
    await old.restoreDraft(); expect(old.scene).toEqual(decoded.state.scene); expect(old.scene.schemaVersion).toBe(2);
    expect(Buffer.compare((await old.exportOriginalDraft()).bytes, raw)).toBe(0);
    const destination = target(), recovery = await old.exportRecovery(), source = decodeRecovery(recovery);
    await destination.session.importRecovery(recovery); await destination.session.flushDraft();
    const migrated = decodeDraft(new Uint8Array(destination.draft()!.bytes));
    expect(migrated.state.version).toBe(3); expect(migrated.state.scene).toEqual(upgraded(decoded.state.scene));
    expect(migrated.state.savedScene).toEqual(destination.scene); expect(destination.session.baseVersionIdx).toBe(7);
    expect(migrated.state.undo).toEqual(decoded.state.undo.map(upgraded));
    expect(migrated.state.redo).toEqual(decoded.state.redo.map(upgraded));
    expect(migrated.state.migrationSource).toEqual([source.content.source, ...source.content.migrationSource]);
    expect(byteHashes(migrated.bytes)).toEqual(byteHashes(decoded.bytes));
    expect(destination.draft()!.format).toBe('unidocs.poster.draft/v3');
    expect(destination.host.commitVersion).not.toHaveBeenCalled(); expect(transport.host.saveDraft).not.toHaveBeenCalled();
    const reopened = session({ host: destination.host, scene: destination.scene, baseVersionIdx: 7 });
    await reopened.restoreDraft(); expect(reopened.scene).toEqual(migrated.state.scene);
    if (migrated.state.redo.length) { reopened.redo(); expect(reopened.scene).toEqual(migrated.state.redo.at(-1)); reopened.undo(); expect(reopened.scene).toEqual(migrated.state.scene); }
    expect(reopened.dirty).toBe(true);
  }, 10_000);

  it.each(['recovery-v2.zip', 'recovery-v2-from-v1.zip'])('imports original %s while preserving v1/v2 provenance and the envelope v2', async path => {
    const original = decodeRecovery(fixture(path)), destination = target();
    await destination.session.importRecovery(fixture(path));
    const exported = await destination.session.exportRecovery(), after = decodeRecovery(exported);
    const envelope = JSON.parse(new TextDecoder().decode(unzipSync(exported)['recovery.json']));
    expect(envelope.version).toBe(2); expect(after.content.scene).toEqual(upgraded(original.content.scene));
    expect(after.content.source.savedScene).toEqual(destination.scene);
    expect('kind' in after.content.source).toBe(false);
    if ('kind' in after.content.source) throw new Error('Expected Host source');
    expect(after.content.source.baseVersionIdx).toBe(7);
    expect(after.content.migrationSource).toEqual([original.content.source, ...original.content.migrationSource]);
    expect(byteHashes(after.bytes)).toEqual(byteHashes(original.bytes));
    if (path.includes('from-v1')) expect(after.content.migrationSource.map(source => source.savedScene.schemaVersion)).toEqual([2, 1]);
    await destination.session.save();
    expect(destination.session.dirty).toBe(false); expect(destination.session.baseVersionIdx).toBe(8);
    expect(destination.host.commitVersion.mock.calls[0][0].snapshot).toMatchObject({ schemaVersion: 3 });
  });

  it('imports the original 18-page native with more than 200 elements and all real images into v3', async () => {
    const bytes = fixture('eighteen-pages-v2.poster'), raw = JSON.parse(new TextDecoder().decode(bytes)) as { scene: PosterDraftScene; assets: Record<string, { data: string }> };
    const destination = target(); await destination.session.importNative(bytes);
    expect(destination.session.scene).toEqual(upgraded(raw.scene));
    expect(destination.session.scene.pageOrder).toHaveLength(18); expect(Object.keys(destination.session.scene.elements).length).toBeGreaterThan(200);
    const expectedBytes = Object.fromEntries(Object.entries(raw.assets).map(([id, value]) => [id, Uint8Array.from(Buffer.from(value.data, 'base64'))]));
    expect(byteHashes(destination.session.bytes)).toEqual(byteHashes(expectedBytes));
    destination.session.undo(); expect(destination.session.scene).toEqual(destination.scene);
    destination.session.redo(); expect(destination.session.scene).toEqual(upgraded(raw.scene));
  });

  it.each(['in-place', 'input-cycle', 'base-cycle', 'save', 'dispose'] as const)('rejects native imports after an awaited %s change', async condition => {
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), arrived = new Promise<void>(resolve => { entered = resolve; });
    const destination = target(async () => { entered(); await gate; });
    const importing = destination.session.importNative(fixture('native-v2.poster')); await arrived;
    if (condition === 'in-place') destination.session.scene.pages['page-1'].name = 'later edit';
    if (condition === 'input-cycle') { destination.session.pendingInput = true; destination.session.pendingInput = false; }
    if (condition === 'base-cycle') { destination.session.baseVersionIdx = 8; destination.session.baseVersionIdx = 7; }
    if (condition === 'save') await destination.session.save();
    if (condition === 'dispose') destination.session.dispose();
    release(); await expect(importing).rejects.toThrow(/状态发生变化|已关闭/);
    expect(destination.session.scene.pageOrder).toEqual(['page-1']); expect(destination.session.canUndo).toBe(false);
    expect(destination.host.commitVersion).not.toHaveBeenCalled();
  });

  it('rejects missing saved-only image bytes in v2 instead of applying the v1 omission exception, and retains the exact raw archive', async () => {
    const entry = manifest.expected.drafts.savedOnly, files = unzipSync(fixture(entry.path));
    const state = JSON.parse(new TextDecoder().decode(files['draft.json'])) as { assets: { id: string; path: string }[] };
    const omitted = state.assets.find(asset => asset.id === 'fixture-photo-a')!;
    state.assets = state.assets.filter(asset => asset !== omitted); delete files[omitted.path];
    files['draft.json'] = new TextEncoder().encode(JSON.stringify(state)); const broken = zipSync(files, { level: 6 });
    const decoded = decodeDraft(fixture(entry.path)), transport = hostFor({ ...entry.envelope, bytes: Uint8Array.from(broken).buffer });
    const value = session({ host: transport.host, scene: decoded.state.savedScene, bytes: collectRetainedBytes([decoded.state.savedScene], decoded.bytes), baseVersionIdx: entry.envelope.baseVersionIdx });
    await expect(value.restoreDraft()).rejects.toThrow(/图片字节缺失|素材/);
    expect(Buffer.compare((await value.exportOriginalDraft()).bytes, broken)).toBe(0);
    expect(transport.host.saveDraft).not.toHaveBeenCalled(); expect(value.scene).toEqual(decoded.state.savedScene);
  });

  it.each([1, 2] as const)('rejects native/recovery downgrade from v3 to v%s without losing the target', async version => {
    const source = initialPosterScene(3), transport = hostFor(), value = session({ host: transport.host, scene: initialPosterScene(version), baseVersionIdx: 7 });
    const before = clonePoster(value.scene), raw = await exportNativePoster(source, {});
    await expect(value.importNative(raw)).rejects.toThrow(/新版|降级/);
    const recovery = encodeRecovery({ source: { identity: null, baseVersionIdx: 0, savedScene: source }, scene: source, undo: [], redo: [], migrationSource: [] }, {});
    await expect(value.importRecovery(recovery)).rejects.toThrow(/新版|降级|新建/);
    expect(value.scene).toEqual(before); expect(value.canUndo).toBe(false); expect(transport.host.saveDraft).not.toHaveBeenCalled();
  });
});
