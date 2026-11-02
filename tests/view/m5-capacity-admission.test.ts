import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import type { HostImplementation } from '@unidocs/view-client';
import type { ViewDraft } from '@unidocs/protocol-platform';
import { exportNativePoster, initialPosterScene, type LocalAssetBytes, type PosterDraftScene } from '@unidocs/doctype-poster';
import { PosterSession } from '../../packages/view-poster/src/session.js';
import { decodeDraft, MAX_DRAFT_BYTES } from '../../packages/view-poster/src/draft-codec.js';
import { m5CapacityPng, m5CapacityScene, m5LosslessCapacityPng, m5LosslessCapacityScene } from '../fixtures/m5/pdf-capacity.js';

/** In-memory Host transport only; E2E verifies the actual Host/CAS boundary. */
function fixture() {
  let draft: ViewDraft | null = null, version = 0;
  const blobs = new Map<string, { bytes: ArrayBuffer; contentType: string }>();
  const unsupported = async (): Promise<never> => { throw new Error('Unsupported local draft fixture capability'); };
  const host = {
    saveDraft: async request => {
      draft = { ...request, bytes: request.bytes.slice(0), updatedAt: new Date().toISOString() }; return draft;
    }, loadDraft: async () => draft, listDrafts: async () => [],
    storeBlob: async ({ bytes, contentType }) => {
      const blobHash = createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
      blobs.set(blobHash, { bytes: bytes.slice(0), contentType }); return { blobHash, size: bytes.byteLength, contentType };
    }, readBlob: async ({ blob }) => {
      const stored = blobs.get(blob.blobHash); if (!stored) throw new Error('Unknown fixture blob');
      return { bytes: stored.bytes.slice(0), contentType: stored.contentType, complete: true };
    }, commitVersion: async ({ baseVersionIdx }) => {
      if (baseVersionIdx !== version) throw new Error('Fixture version conflict'); return { versionIdx: ++version };
    }, download: unsupported, composeComment: unsupported,
    selectThread: unsupported, listThreads: unsupported, getThread: unsupported, createThread: unsupported, appendComment: unsupported,
  } satisfies HostImplementation;
  const sessions: PosterSession[] = [];
  return { host, open(scene: PosterDraftScene, bytes: LocalAssetBytes = {}, baseVersionIdx = 0) {
    const session = new PosterSession({ host, scene, bytes, baseVersionIdx }); sessions.push(session); return session;
  }, close() { sessions.forEach(session => session.dispose()); } };
}

it('rejects combining the two capacity fixtures without changing saved content, history or draft bytes', async () => {
  const local = fixture(), opaque = m5CapacityScene(), png = m5CapacityPng();
  try {
    const session = local.open(opaque, { noise: png }), edited = structuredClone(opaque);
    edited.pages[edited.pageOrder[0]].name = 'Retained history';
    session.replace(edited); session.undo(); await session.flushDraft();
    const before = await local.host.loadDraft();
    expect(decodeDraft(new Uint8Array(before!.bytes)).state.redo).toEqual([edited]);
    const candidate = await exportNativePoster(m5LosslessCapacityScene(), { 'noise-lossless': m5LosslessCapacityPng() });
    expect(session.budgetUsage.maxRetainedAssetBytes).toBe(6 * 1024 * 1024);
    await expect(session.importNative(candidate)).rejects.toThrow('图片、字体与保留历史超过本地草稿容量');
    expect(session.scene).toEqual(opaque); expect(session.baseVersionIdx).toBe(0); expect(session.dirty).toBe(false);
    expect(session.canUndo).toBe(false); expect(session.canRedo).toBe(true);
    expect(Object.keys(session.bytes)).toEqual(['noise']); expect(Buffer.from(session.bytes.noise).equals(png)).toBe(true);
    expect(await local.host.loadDraft()).toBe(before);
    session.redo(); expect(session.scene).toEqual(edited);
  } finally { local.close(); }
});

it('admits, saves and reopens the unchanged lossless singleton in an independent document with Undo/Redo intact', async () => {
  const local = fixture(), empty = initialPosterScene(4), scene = m5LosslessCapacityScene(), png = m5LosslessCapacityPng();
  try {
    const session = local.open(empty);
    await session.importNative(await exportNativePoster(scene, { 'noise-lossless': png }));
    expect(session.scene).toEqual(scene); expect(session.canUndo).toBe(true);
    expect(session.budgetUsage.retainedAssetBytes).toBe(png.length);
    await session.save(); expect(session.baseVersionIdx).toBe(1); expect(session.dirty).toBe(false);
    const saved = await local.host.loadDraft(); expect(saved).not.toBeNull();
    expect(saved!.bytes.byteLength).toBeLessThanOrEqual(MAX_DRAFT_BYTES);
    const decoded = decodeDraft(new Uint8Array(saved!.bytes));
    expect(decoded.state.savedScene).toEqual(scene); expect(decoded.state.scene).toEqual(scene); expect(decoded.state.undo).toEqual([empty]);
    expect(Buffer.from(decoded.bytes['noise-lossless']).equals(png)).toBe(true);
    const reopened = local.open(scene, { 'noise-lossless': png }, 1); await reopened.restoreDraft();
    expect(reopened.scene).toEqual(scene); expect(reopened.baseVersionIdx).toBe(1); expect(reopened.dirty).toBe(false);
    reopened.undo(); expect(reopened.scene).toEqual(empty); expect(reopened.dirty).toBe(true);
    reopened.redo(); expect(reopened.scene).toEqual(scene); expect(reopened.dirty).toBe(false);
    expect(Buffer.from(reopened.bytes['noise-lossless']).equals(png)).toBe(true);
  } finally { local.close(); }
}, 15_000);
