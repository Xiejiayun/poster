import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSBlob, encodeSValue, isSBlob } from '@unidocs/svalue-codec';
import { connectView, createPortChannel, type HostImplementation, type ViewImplementation } from '@unidocs/view-client';
import { RECOVERY_EMPTY_DIGEST, assertRecoveryHandoff, type RecoveryHandoff, type RecoveryMergeReceipt } from '@unidocs/protocol-platform';
import { build } from 'esbuild';

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).reverse().forEach(cleanup => cleanup());
  vi.unstubAllGlobals();
});

const unavailable = async (): Promise<never> => { throw new Error('Unexpected method in SDK transport test'); };
const hostFixture = (commitVersion: HostImplementation['commitVersion']): HostImplementation => ({
  readBlob: unavailable, storeBlob: unavailable, commitVersion, listThreads: unavailable, getThread: unavailable,
  createThread: unavailable, appendComment: unavailable, composeComment: unavailable, selectThread: unavailable,
  loadDraft: unavailable, listDrafts: unavailable, saveDraft: unavailable, download: unavailable,
});
const legacyViewFixture = (): ViewImplementation => ({
  initialize: unavailable, loadSnapshot: unavailable, setViewport: unavailable, setMarkers: unavailable,
  focusLocation: unavailable, resolveLocations: unavailable, dispose: unavailable, export: unavailable,
});

/** Only the initial browser handshake is stubbed; both SDK peers communicate
 * over actual MessagePorts, including structured clone and transferable bytes. */
function connect(view: ViewImplementation, host: HostImplementation) {
  let listener: ((event: MessageEvent) => void) | undefined;
  const parent = { postMessage: vi.fn() };
  vi.stubGlobal('window', {
    parent,
    addEventListener(_type: string, next: (event: MessageEvent) => void) { listener = next; },
    removeEventListener: vi.fn(),
  });
  cleanups.push(connectView(view));
  const ports = new MessageChannel();
  const channel = createPortChannel(ports.port1, 'poster-sdk-test', host);
  cleanups.push(channel.dispose);
  listener!({
    source: parent,
    data: { kind: 'unidocs-view-connect', protocol: 'unidocs-view-host/v1', contextId: 'poster-sdk-test' },
    ports: [ports.port2],
  } as unknown as MessageEvent);
  return channel;
}

describe('installed Poster SDK compatibility', () => {
  it('bundles published browser transport with only recovery and catalog asset runtime contracts', async () => {
    const result = await build({ stdin: { contents: "export { connectView } from '@unidocs/view-client';", resolveDir: process.cwd(), sourcefile: 'installed-sdk-entry.ts' }, bundle: true, write: false, metafile: true, platform: 'browser', format: 'esm' });
    const inputs = Object.keys(result.metafile!.inputs).map(path => path.replaceAll('\\', '/'));
    expect(inputs.some(path => path.endsWith('protocol-platform/dist/recovery.js'))).toBe(true);
    expect(inputs.some(path => path.endsWith('protocol-platform/dist/catalog-assets.js'))).toBe(true);
    expect(inputs.filter(path => /(?:^|\/)(?:zod|@orpc)(?:\/|@)/.test(path))).toEqual([]);
    expect(inputs.some(path => path.endsWith('protocol-platform/dist/index.js'))).toBe(false);
  });
  it('loads published recovery ESM exports and carries an attested handoff plus SBlob receipt over MessagePort', async () => {
    const ref = { recordId: 'fixture-record', revision: 1, digest: RECOVERY_EMPTY_DIGEST };
    const handoff: RecoveryHandoff = { intentRef: ref, sourceRef: ref, mergeRef: ref, adopted: { documentId: 'doc', documentType: 'poster', documentContractIdx: 0, versionIdx: 3, snapshotDigest: RECOVERY_EMPTY_DIGEST, snapshotByteLength: 0 } };
    assertRecoveryHandoff(handoff);
    const receipt: RecoveryMergeReceipt = { mergeId: ref.recordId, revision: 1, payloadDigest: ref.digest };
    const snapshot = { image: createSBlob('c'.repeat(64)) };
    const commit = vi.fn<HostImplementation['commitVersion']>(async request => {
      expect(request.recoveryMergeReceipt).toEqual(receipt); expect(encodeSValue(request.snapshot)).toEqual(encodeSValue(snapshot));
      return { versionIdx: 4, recoveryCommit: { mergeId: ref.recordId, attemptId: 'actual-host-attempt', journal: 'recorded' } };
    });
    const channel = connect({ ...legacyViewFixture(), async loadSnapshot(request, host) {
      expect(request.recoveryHandoff).toEqual(handoff); expect(isSBlob((request.snapshot as typeof snapshot).image)).toBe(true);
      const saved = await host.commitVersion({ snapshot, baseVersionIdx: 3, recoveryMergeReceipt: receipt }); expect(saved.recoveryCommit?.attemptId).toBe('actual-host-attempt');
      return { renderedVersionIdx: saved.versionIdx };
    } }, hostFixture(commit));
    await expect(channel.callView('loadSnapshot', { context: { contextId: 'ctx' } as never, snapshot, recoveryHandoff: handoff })).resolves.toEqual({ renderedVersionIdx: 4 });
    expect(commit).toHaveBeenCalledOnce();
  });

  it('routes source pin bytes through the installed recovery RPC while retaining the caller backup', async () => {
    const backup = new Uint8Array([1, 2, 3]), payload = backup.slice().buffer;
    const retain: NonNullable<HostImplementation['retainRecovery']> = async request => {
      expect([...new Uint8Array(request.payload)]).toEqual([1, 2, 3]);
      return { ok: false, code: 'storage_failed', message: 'explicit fixture abort' };
    };
    const channel = connect({ ...legacyViewFixture(), async prepareForAgent(_request, host) {
      const result = await host.retainRecovery!({ operationId: crypto.randomUUID(), format: 'fixture/v1', payload, declaredBaseVersionIdx: 3 });
      expect(result).toEqual({ ok: false, code: 'storage_failed', message: 'explicit fixture abort' }); return { versionIdx: 3 };
    } }, { ...hostFixture(unavailable), retainRecovery: retain });
    await channel.callView('prepareForAgent', {}); expect(payload.byteLength).toBe(0); expect([...backup]).toEqual([1, 2, 3]);
  });

  it('routes prepareForAgent and preserves a real SBlob when the View saves over MessagePort', async () => {
    const snapshot = { title: 'Poster', pages: [{ image: createSBlob('a'.repeat(64)) }] };
    const commit = vi.fn<HostImplementation['commitVersion']>(async request => {
      expect(request.baseVersionIdx).toBe(3);
      expect(request.snapshot).not.toBe(snapshot);
      expect(isSBlob((request.snapshot as typeof snapshot).pages[0]!.image)).toBe(true);
      expect(encodeSValue(request.snapshot)).toEqual(encodeSValue(snapshot));
      return { versionIdx: 4 };
    });
    const prepare = vi.fn<NonNullable<ViewImplementation['prepareForAgent']>>(async (_request, host) => {
      return host.commitVersion({ baseVersionIdx: 3, snapshot });
    });
    const channel = connect({ ...legacyViewFixture(), prepareForAgent: prepare }, hostFixture(commit));
    await expect(channel.callView('prepareForAgent', {})).resolves.toEqual({ versionIdx: 4 });
    expect(prepare).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledOnce();
    expect(isSBlob(snapshot.pages[0]!.image)).toBe(true);
  });

  it('reports an unsupported capability for legacy Views without prepareForAgent', async () => {
    const channel = connect(legacyViewFixture(), hostFixture(unavailable));
    await expect(channel.callView('prepareForAgent', {})).rejects.toThrow('Unsupported View capability');
  });

  it('propagates a failed Host save through preparation without retrying the commit', async () => {
    const commit = vi.fn<HostImplementation['commitVersion']>(async () => { throw new Error('Version conflict'); });
    const channel = connect({
      ...legacyViewFixture(),
      async prepareForAgent(_request, host) {
        return host.commitVersion({ baseVersionIdx: 3, snapshot: { image: createSBlob('b'.repeat(64)) } });
      },
    }, hostFixture(commit));
    await expect(channel.callView('prepareForAgent', {})).rejects.toThrow('Version conflict');
    expect(commit).toHaveBeenCalledOnce();
  });
});
