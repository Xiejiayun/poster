import { describe, expect, it } from 'vitest';
import { unzipSync, zipSync } from 'fflate';
import { readFile } from 'node:fs/promises';
import { encodeSValue } from '@unidocs/svalue-codec';
import { documentSnapshotContentType, type SValue } from '@unidocs/protocol';
import { initialPosterSnapshot, posterSnapshotSchemaForVersion, posterLocationSchemaForVersion } from '@unidocs/doctype-poster';
import { localDocumentTypesForFingerprint, parseArgs, registrationFingerprint, registerPoster, rememberLocalDocumentType, selectLocalDocumentType, upgradeCompatibleLocalTypes, type LocalRegistrationState, type RegistrationArtifacts } from '../../scripts/register.ts';
import { createViewArchive } from '../../scripts/view-archive.ts';

const options = { phase: 'assets' as const, dryRun: false, internalName: 'Poster v1', admin: 'http://127.0.0.1:8895', session: 'local-test', csrf: 'local-test', documentType: 'poster-v1', requireExistingExactContract: true };
function artifacts(): RegistrationArtifacts { return { contractIdx: 0, snapshotSchema: { schemaVersion: 1 }, locationSchema: { version: 1 }, initialBytes: new Uint8Array([1]),
  card: zipSync({ 'unidocs-type-card.json': new TextEncoder().encode('{}') }), view: zipSync({ 'unidocs-view.json': new TextEncoder().encode('{}') }) }; }
function record(artifact: RegistrationArtifacts, documentType = 'poster-v1') { return { snapshot: { schema: artifact.snapshotSchema }, location: { schema: artifact.locationSchema },
  initialSnapshot: { bytes: Buffer.from(artifact.initialBytes).toString('base64'), contentType: documentSnapshotContentType(documentType) } }; }

describe('Poster registration boundaries', () => {
  it('uses the same lossless View encoder for upload and preserves capability and asset bytes', async () => {
    const artifact = artifacts(), manifest = { protocol: 'unidocs-view-bundle/v1', entrypoints: { interactive: 'interactive.html', thumbnail: 'thumbnail.html' }, supportedDocumentContractIdxs: [0],
      capabilities: { inPlaceVersionUpdates: true, prepareForAgent: true, recoveryHandoffV1: true } };
    const files = { 'unidocs-view.json': new TextEncoder().encode(JSON.stringify(manifest)), 'interactive.html': new TextEncoder().encode('<!doctype html>'),
      'thumbnail.html': new TextEncoder().encode('<!doctype html>'), 'font.mjs': new TextEncoder().encode('export const base64="AAECA/8=";\n'),
      'licenses.html': new TextEncoder().encode('<pre>Original notice\r\n</pre>') };
    artifact.view = createViewArchive(files);
    let uploaded: Uint8Array | undefined;
    await registerPoster(options, artifact, async (input, init) => {
      const path = new URL(String(input)).pathname, method = init?.method ?? 'GET';
      if (path === '/admin/api/v1/document-types/poster-v1' && method === 'GET') return Response.json({ etag: 'current', latestDocumentContract: { documentContractIdx: 0 } });
      if (path.endsWith('/document-contracts/0') && method === 'GET') return Response.json(record(artifact));
      if (path === '/admin/api/v1/type-card-bundles') return Response.json({ typeCardBundleId: 'card' }, { status: 201 });
      if (path === '/admin/api/v1/view-bundles') { uploaded = new Uint8Array(init!.body as ArrayBuffer); return Response.json({ viewBundleId: 'view' }, { status: 201 }); }
      if (path === '/admin/api/v1/document-types/poster-v1' && method === 'PATCH') return Response.json({});
      throw new Error(`Unexpected operation ${method} ${path}`);
    });
    expect(uploaded).toBeDefined();
    const expected = { ...files, 'unidocs-view.json': new TextEncoder().encode(JSON.stringify({ ...manifest, documentType: 'poster-v1' })) };
    expect(Buffer.from(uploaded!).equals(createViewArchive(expected))).toBe(true);
    const actual = unzipSync(uploaded!); expect(Object.keys(actual)).toEqual(Object.keys(files).sort());
    for (const [name, bytes] of Object.entries(expected)) expect(Buffer.from(actual[name]).equals(bytes)).toBe(true);
    expect(JSON.parse(new TextDecoder().decode(actual['unidocs-view.json'])).capabilities).toEqual(manifest.capabilities);
  });

  it('requires credentials and a known phase before an Admin mutation', () => {
    expect(() => parseArgs([], {})).toThrow('Missing admin');
    expect(() => parseArgs(['--phase', 'enable', '--dry-run'], {})).toThrow('phase');
    expect(() => parseArgs(['--phase', 'operator', '--admin', 'http://localhost:8895', '--session', 'test', '--csrf', 'test'], {})).toThrow('document-type');
  });
  it('accepts explicit loopback development origins and rejects insecure remote endpoints', () => {
    expect(parseArgs(['--dry-run', '--admin', 'http://127.0.0.1:8895'], {}).admin).toBe('http://127.0.0.1:8895');
    expect(() => parseArgs(['--dry-run', '--admin', 'http://example.com'], {})).toThrow('HTTPS');
    expect(() => parseArgs(['--dry-run', '--admin', 'https://user:password@example.com'], {})).toThrow('credentials');
  });
  it('never calls the Admin API from a dry run', async () => {
    let calls = 0;
    const artifacts: RegistrationArtifacts = { contractIdx: 0, snapshotSchema: {}, locationSchema: {}, initialBytes: new Uint8Array(), card: new Uint8Array(), view: new Uint8Array() };
    await expect(registerPoster({ phase: 'assets', dryRun: true, internalName: 'Poster' }, artifacts, async () => { calls++; return Response.json({}); })).rejects.toThrow('Dry run');
    expect(calls).toBe(0);
  });
  it('stops on failed authentication instead of binding partial registration', async () => {
    const paths: string[] = [];
    const artifacts: RegistrationArtifacts = { contractIdx: 0, snapshotSchema: {}, locationSchema: {}, initialBytes: new Uint8Array(), card: new Uint8Array(), view: new Uint8Array() };
    await expect(registerPoster({ phase: 'assets', dryRun: false, internalName: 'Poster', admin: 'http://127.0.0.1:8895', session: 'invalid', csrf: 'test' }, artifacts, async input => {
      paths.push(String(input)); return Response.json({ error: { code: 'unauthorized' } }, { status: 401 });
    })).rejects.toThrow('401');
    expect(paths).toEqual(['http://127.0.0.1:8895/admin/api/v1/document-types']);
  });

  it('preserves previous local type identities and reuses the matching generation on retries and rollback', () => {
    const oldFingerprint = 'a'.repeat(64), newFingerprint = 'b'.repeat(64);
    const previous: LocalRegistrationState = { fingerprint: oldFingerprint, documentType: 'poster-old' };
    expect(selectLocalDocumentType(previous, newFingerprint)).toBeUndefined();
    expect(selectLocalDocumentType(previous, oldFingerprint)).toBe('poster-old');
    const current = rememberLocalDocumentType(previous, newFingerprint, 'poster-new');
    expect(current.history).toEqual([{ fingerprint: oldFingerprint, documentType: 'poster-old' }]);
    expect(selectLocalDocumentType(current, newFingerprint)).toBe('poster-new');
    expect(selectLocalDocumentType(current, oldFingerprint)).toBe('poster-old');
    expect(rememberLocalDocumentType(current, newFingerprint, 'poster-new')).toEqual(current);
    const rolledBack = rememberLocalDocumentType(current, oldFingerprint, 'poster-old');
    expect(rolledBack.history).toEqual([{ fingerprint: newFingerprint, documentType: 'poster-new' }]);
    expect(previous).toEqual({ fingerprint: oldFingerprint, documentType: 'poster-old' });
  });

  it('fails visibly for corrupt local registration metadata without choosing another type silently', () => {
    expect(() => selectLocalDocumentType({ documentType: 'poster-old' }, 'b'.repeat(64))).toThrow(/Invalid local/);
    expect(() => selectLocalDocumentType({ fingerprint: 'a'.repeat(64), documentType: '../outside' }, 'b'.repeat(64))).toThrow(/Invalid local/);
    expect(() => selectLocalDocumentType({ history: [{}] } as LocalRegistrationState, 'b'.repeat(64))).toThrow(/Invalid local/);
  });

  it('selects only the exact frozen v1 identity for a compatibility View upgrade', () => {
    const known = registrationFingerprint({ snapshotSchema: { schemaVersion: 1, fonts: 8 }, locationSchema: { version: 1 }, initialBytes: new Uint8Array([1]) });
    const unknown = registrationFingerprint({ snapshotSchema: { schemaVersion: 1, fonts: 6 }, locationSchema: { version: 1 }, initialBytes: new Uint8Array([1]) });
    const state = { fingerprint: 'b'.repeat(64), documentType: 'poster-v2', history: [
      { fingerprint: known, documentType: 'poster-v1' }, { fingerprint: unknown, documentType: 'poster-older' }, { fingerprint: known, documentType: 'poster-v1' },
    ] };
    expect(known).not.toBe(unknown);
    expect(localDocumentTypesForFingerprint(state, known)).toEqual(['poster-v1']);
    expect(localDocumentTypesForFingerprint(state, 'c'.repeat(64))).toEqual([]);
    expect(parseArgs(['--dry-run', '--schema-version', '1'], {}).schemaVersion).toBe(1);
    expect(parseArgs(['--dry-run', '--schema-version', '2'], {}).schemaVersion).toBe(2);
    expect(parseArgs(['--dry-run', '--schema-version', '3'], {}).schemaVersion).toBe(3);
    expect(parseArgs(['--dry-run', '--schema-version', '4'], {}).schemaVersion).toBe(4);
    expect(parseArgs(['--dry-run'], {}).schemaVersion).toBe(4);
    for (const version of ['5', '0', '-1', 'NaN', '2.5', '']) expect(() => parseArgs(['--dry-run', '--schema-version', version], {})).toThrow('--schema-version');
  });

  it('updates the compatible v1 View without appending or rewriting its immutable contract', async () => {
    const calls: string[] = [];
    const artifacts: RegistrationArtifacts = { contractIdx: 0, snapshotSchema: { schemaVersion: 1 }, locationSchema: { version: 1 }, initialBytes: new Uint8Array([1]),
      card: zipSync({ 'unidocs-type-card.json': new TextEncoder().encode('{}') }), view: zipSync({ 'unidocs-view.json': new TextEncoder().encode('{}') }) };
    const fetcher: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname, method = init?.method ?? 'GET'; calls.push(`${method} ${path}`);
      if (path === '/admin/api/v1/document-types/poster-v1' && method === 'GET') return Response.json({ etag: 'old', enabled: true, latestDocumentContract: { documentContractIdx: 0 } });
      if (path.endsWith('/document-contracts/0') && method === 'GET') return Response.json(record(artifacts));
      if (path === '/admin/api/v1/type-card-bundles' && method === 'POST') return Response.json({ typeCardBundleId: 'compatible-card' }, { status: 201 });
      if (path === '/admin/api/v1/view-bundles' && method === 'POST') return Response.json({ viewBundleId: 'compatible-view' }, { status: 201 });
      if (path === '/admin/api/v1/document-types/poster-v1' && method === 'PATCH') { expect(JSON.parse(String(init?.body))).toEqual({ typeCardBundleId: 'compatible-card', viewBundleId: 'compatible-view', reason: 'Poster contract and View installed' }); return Response.json({}); }
      throw new Error(`Unexpected operation ${method} ${path}`);
    };
    await registerPoster(options, artifacts, fetcher);
    expect(calls.filter(call => call.includes('/document-contracts')).every(call => call.startsWith('GET '))).toBe(true);
    expect(calls.some(call => call === 'POST /admin/api/v1/document-types')).toBe(false);
  });

  it('registers a changed local generation as a separate type without mutating the previous type', async () => {
    const previous = { fingerprint: 'a'.repeat(64), documentType: 'poster-old' }, fingerprint = 'b'.repeat(64);
    let state: LocalRegistrationState = previous, hasContract = false;
    const paths: string[] = [];
    const artifacts: RegistrationArtifacts = {
      contractIdx: 0, snapshotSchema: { type: 'object' }, locationSchema: { type: 'object' }, initialBytes: new Uint8Array(),
      card: zipSync({ 'unidocs-type-card.json': new TextEncoder().encode('{}') }),
      view: zipSync({ 'unidocs-view.json': new TextEncoder().encode('{}') }),
    };
    const fetcher: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname, method = init?.method ?? 'GET'; paths.push(`${method} ${path}`);
      if (path === '/admin/api/v1/document-types' && method === 'POST') return Response.json({ documentType: 'poster-new' }, { status: 201 });
      if (path === '/admin/api/v1/document-types/poster-new' && method === 'GET') return Response.json({ etag: 'current', latestDocumentContract: hasContract ? { documentContractIdx: 0 } : null });
      if (path === '/admin/api/v1/document-types/poster-new/document-contracts' && method === 'POST') { hasContract = true; return Response.json({ documentContractIdx: 0 }, { status: 201 }); }
      if (path === '/admin/api/v1/document-types/poster-new/document-contracts/0' && method === 'GET') return Response.json(record(artifacts, 'poster-new'));
      if (path === '/admin/api/v1/type-card-bundles' && method === 'POST') return Response.json({ typeCardBundleId: 'card' }, { status: 201 });
      if (path === '/admin/api/v1/view-bundles' && method === 'POST') return Response.json({ viewBundleId: 'view' }, { status: 201 });
      if (path === '/admin/api/v1/document-types/poster-new' && method === 'PATCH') return Response.json({});
      throw new Error(`Unexpected mutation or read: ${method} ${path}`);
    };
    const result = await registerPoster({ phase: 'assets', dryRun: false, internalName: 'Poster', admin: 'http://127.0.0.1:8895', session: 'local-test', csrf: 'local-test', documentType: selectLocalDocumentType(previous, fingerprint) }, artifacts, fetcher, async id => { state = rememberLocalDocumentType(state, fingerprint, id); });
    expect(result.documentType).toBe('poster-new');
    expect(paths.some(path => path.includes('poster-old'))).toBe(false);
    expect(state.history).toEqual([{ fingerprint: previous.fingerprint, documentType: 'poster-old' }]);
    expect(selectLocalDocumentType(state, fingerprint)).toBe('poster-new');
  });

  it('refuses an explicit incompatible existing contract before any Admin writes', async () => {
    const calls: string[] = [];
    const artifacts: RegistrationArtifacts = { contractIdx: 0, snapshotSchema: { newSchema: true }, locationSchema: {}, initialBytes: new Uint8Array(), card: new Uint8Array(), view: new Uint8Array() };
    const fetcher: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname, method = init?.method ?? 'GET'; calls.push(`${method} ${path}`);
      if (path.endsWith('/document-contracts/0')) return Response.json({ snapshot: { schema: { oldSchema: true } }, location: { schema: {} } });
      return Response.json({ latestDocumentContract: { documentContractIdx: 0 } });
    };
    await expect(registerPoster({ phase: 'assets', dryRun: false, internalName: 'Poster', admin: 'http://127.0.0.1:8895', session: 'local-test', csrf: 'local-test', documentType: 'poster-old' }, artifacts, fetcher)).rejects.toThrow(/Existing Poster contract differs/);
    expect(calls).toEqual(['GET /admin/api/v1/document-types/poster-old', 'GET /admin/api/v1/document-types/poster-old/document-contracts/0']);
  });

  it.each([1, 2, 3] as const)('pins compatibility identity to the sealed real v%s contract and initial SValue', async version => {
    const root = new URL(`../fixtures/v${version}/`, import.meta.url);
    const frozen = { snapshotSchema: JSON.parse(await readFile(new URL('contracts/snapshot.json', root), 'utf8')), locationSchema: JSON.parse(await readFile(new URL('contracts/location.json', root), 'utf8')), initialBytes: await readFile(new URL(`initial-v${version}.svalue`, root)) };
    const builtFromSource = { snapshotSchema: posterSnapshotSchemaForVersion(version), locationSchema: posterLocationSchemaForVersion(version), initialBytes: encodeSValue(await initialPosterSnapshot(version) as unknown as SValue) };
    expect(registrationFingerprint(builtFromSource)).toBe(registrationFingerprint(frozen));
    expect(Buffer.from(builtFromSource.initialBytes)).toEqual(frozen.initialBytes);
  });

  it.each([null, { documentContractIdx: 1 }])('refuses absent or newer contracts before any compatibility write: %j', async latestDocumentContract => {
    const calls: string[] = [];
    await expect(registerPoster(options, artifacts(), async (_input, init) => { calls.push(init?.method ?? 'GET'); return Response.json({ etag: 'initial', latestDocumentContract }); })).rejects.toThrow(/existing immutable|Latest Poster/);
    expect(calls).toEqual(['GET']);
  });

  it.each([null, { bytes: 'Ag==', contentType: documentSnapshotContentType('poster-v1') }, { bytes: 'AQ==', contentType: 'application/octet-stream' }])('refuses changed or missing initial snapshots before any compatibility write: %j', async initialSnapshot => {
    const artifact = artifacts(), methods: string[] = [];
    await expect(registerPoster(options, artifact, async (input, init) => { methods.push(init?.method ?? 'GET'); return Response.json(String(input).endsWith('/document-contracts/0') ? { ...record(artifact), initialSnapshot } : { etag: 'initial', latestDocumentContract: { documentContractIdx: 0 } }); })).rejects.toThrow(/initial snapshot differs/);
    expect(methods).toEqual(['GET', 'GET']);
  });

  it('dispatches only frozen identities and preserves disabled types through both compatibility phases', async () => {
    const artifact = artifacts(), fingerprint = registrationFingerprint(artifact), calls: string[] = [], patches: Record<string, unknown>[] = [];
    let revision = 0;
    const state = { fingerprint: 'a'.repeat(64), documentType: 'poster-v2', history: [{ fingerprint, documentType: 'poster-v1' }, { fingerprint: 'b'.repeat(64), documentType: 'poster-unknown' }] };
    const fetcher: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname, method = init?.method ?? 'GET'; calls.push(`${method} ${path}`);
      if (path === '/admin/api/v1/document-types/poster-v1' && method === 'GET') return Response.json({ etag: `rev-${revision}`, enabled: false, latestDocumentContract: { documentContractIdx: 0 }, typeCardBundle: {}, viewBundle: {} });
      if (path.endsWith('/document-contracts/0') && method === 'GET') return Response.json(record(artifact));
      if (path === '/admin/api/v1/type-card-bundles') return Response.json({ typeCardBundleId: 'card' });
      if (path === '/admin/api/v1/view-bundles') return Response.json({ viewBundleId: 'view' });
      if (path === '/admin/api/v1/operator-validations') return Response.json({ validationId: 'validation' });
      if (path === '/admin/api/v1/operators') return Response.json({ operatorId: 'operator' });
      if (path === '/admin/api/v1/document-types/poster-v1' && method === 'PATCH') { expect(new Headers(init?.headers).get('if-match')).toBe(`rev-${revision++}`); patches.push(JSON.parse(String(init?.body))); return Response.json({}); }
      throw new Error(`Unexpected operation ${method} ${path}`);
    };
    expect(await upgradeCompatibleLocalTypes(state, artifact, { ...options, operatorUrl: 'http://127.0.0.1:8897' }, fetcher)).toEqual(['poster-v1']);
    expect(calls.some(call => call.includes('poster-unknown') || call.includes('poster-v2'))).toBe(false);
    expect(patches).toHaveLength(2); expect(patches[0]).not.toHaveProperty('enabled'); expect(patches[1].enabled).toBe(false);
  });

  it.each(['assets', 'operator'] as const)('does not refresh away a concurrent contract/config change during %s installation', async phase => {
    const artifact = artifacts(); let typeReads = 0, changed = false;
    const fetcher: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname, method = init?.method ?? 'GET';
      if (path.endsWith('/document-contracts/0')) return Response.json(record(artifact));
      if (path === '/admin/api/v1/document-types/poster-v1' && method === 'GET') { typeReads++; return Response.json({ etag: changed ? 'new' : 'old', enabled: !changed, latestDocumentContract: { documentContractIdx: changed ? 1 : 0 }, typeCardBundle: {}, viewBundle: {} }); }
      if (path === '/admin/api/v1/type-card-bundles') { changed = true; return Response.json({ typeCardBundleId: 'card' }); }
      if (path === '/admin/api/v1/view-bundles') return Response.json({ viewBundleId: 'view' });
      if (path === '/admin/api/v1/operator-validations') { changed = true; return Response.json({ validationId: 'validation' }); }
      if (path === '/admin/api/v1/operators') return Response.json({ operatorId: 'operator' });
      if (path === '/admin/api/v1/document-types/poster-v1' && method === 'PATCH') { expect(changed).toBe(true); expect(new Headers(init?.headers).get('if-match')).toBe('old'); return Response.json({ error: { code: 'precondition_failed' } }, { status: 412 }); }
      throw new Error(`Unexpected operation ${method} ${path}`);
    };
    await expect(registerPoster({ ...options, phase, operatorUrl: 'http://127.0.0.1:8897' }, artifact, fetcher)).rejects.toThrow('412');
    expect(typeReads).toBe(1);
  });
});
