import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { parseArgs, registerPoster, rememberLocalDocumentType, selectLocalDocumentType, type LocalRegistrationState, type RegistrationArtifacts } from '../../scripts/register.ts';

describe('Poster registration boundaries', () => {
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
      if (path === '/admin/api/v1/document-types/poster-new/document-contracts/0' && method === 'GET') return Response.json({ snapshot: { schema: artifacts.snapshotSchema }, location: { schema: artifacts.locationSchema } });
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
});
