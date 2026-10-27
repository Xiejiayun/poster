import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSBlob, encodeSValue, isSBlob } from '@unidocs/svalue-codec';
import { connectView, createPortChannel, type HostImplementation, type ViewImplementation } from '@unidocs/view-client';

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
