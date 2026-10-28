import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertSourcesUnchanged, fingerprintSources } from '../../scripts/verify.ts';
import { assertBrowserProvenance, assertHostUnchanged, assertRuntimeUnchanged, captureRuntimeIdentity, fingerprintHost, type BrowserProvenance, type VerificationEnvironment } from '../../scripts/provenance.ts';

const fixtures: string[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await rm(fixture, { recursive: true, force: true });
  vi.unstubAllEnvs();
}, 15_000);

const execute = promisify(execFile);
const repository = 'https://github.com/Digital-Artifact-MoE/unidocs.git';
const uiAssets = [
  'packages/cloudflare-portal/src/ui-assets.generated.ts',
  'packages/cloudflare-portal/src/tenant-ui-assets.generated.ts',
  'unicas-packages/service-cloudflare/src/admin-bff/ui-assets.generated.ts',
];
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

async function hostFixture(hostDirectory = 'external-host') {
  const root = await checkoutFixture(), host = join(root, hostDirectory);
  await mkdir(host, { recursive: true });
  const git = async (...args: string[]) => (await execute('git', args, { cwd: host, windowsHide: true })).stdout;
  await git('init', '-b', 'main');
  await git('config', 'core.autocrlf', 'false');
  await git('remote', 'add', 'origin', repository);
  const source = 'packages/view-client/src/index.ts';
  const put = async (path: string, value: string) => { await mkdir(dirname(join(host, path)), { recursive: true }); await writeFile(join(host, path), value); };
  await put('.gitignore', `${uiAssets.map(path => `/${path}`).join('\n')}\n.env*\n.dev.vars*\n`);
  await put('package.json', '{"name":"unidocs"}\n');
  await put('stacks/unidocs-cloudflare/local/runtime.mjs', 'export function startLocalRuntime() {}\n');
  await put(source, 'export const original = true;\n');
  await git('add', '.');
  const commit = () => git('-c', 'user.name=Poster verification test', '-c', 'user.email=poster-test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'Fixture');
  await commit();
  for (const path of uiAssets) await put(path, 'export const assets = "built UI";\n');
  const patch = 'managed patch fixture\n';
  await writeFile(join(root, 'patches/host.patch'), patch);
  const manifest = { repository, baseCommit: (await git('rev-parse', 'HEAD')).trim(), patch: 'host.patch', patchSha256: sha(patch), files: {} as Record<string, string> };
  const saveManifest = () => writeFile(join(root, 'patches/unidocs-host.json'), JSON.stringify(manifest));
  await saveManifest();
  return { root, host, git, put, commit, source, manifest, saveManifest };
}

// Real Git subprocesses and file hashing need headroom on Windows CI workers.
describe('actual Host and execution provenance', { timeout: 15_000 }, () => {
  it('identifies an external prepared checkout without changing its files, index or generated assets', async () => {
    const fixture = await hostFixture();
    const before = await fixture.git('status', '--porcelain=v1');
    const index = await readFile(join(fixture.host, '.git/index'));
    const identity = await fingerprintHost(fixture.root, fixture.host);
    expect(identity.repository).toBe(repository.toLowerCase());
    expect(identity.head).toBe(fixture.manifest.baseCommit);
    expect(identity.generatedAssets.fileCount).toBe(3);
    expect(identity.managedPatchSha256).toBe(fixture.manifest.patchSha256);
    await expect(assertHostUnchanged(fixture.root, identity, fixture.host)).resolves.toBeUndefined();
    expect(await fixture.git('status', '--porcelain=v1')).toBe(before);
    expect(await readFile(join(fixture.host, '.git/index'))).toEqual(index);
    expect(await readFile(join(fixture.host, uiAssets[0]), 'utf8')).toBe('export const assets = "built UI";\n');
  });

  it.each(['edit', 'add', 'delete', 'generated-ui', 'generated-source', 'head'] as const)('invalidates evidence when Host %s changes', async mutation => {
    const fixture = await hostFixture();
    const before = await fingerprintHost(fixture.root, fixture.host);
    if (mutation === 'edit') await fixture.put(fixture.source, 'export const modified = true;\n');
    if (mutation === 'add') await fixture.put('packages/view-client/src/new-patch.ts', 'export const added = true;\n');
    if (mutation === 'delete') await rm(join(fixture.host, fixture.source));
    if (mutation === 'generated-ui') await fixture.put(uiAssets[0], 'export const assets = "new UI";\n');
    if (mutation === 'generated-source') await fixture.put('packages/view-client/src/runtime.generated.ts', 'export const generated = true;\n');
    if (mutation === 'head') await fixture.commit();
    await expect(assertHostUnchanged(fixture.root, before, fixture.host)).rejects.toThrow('Host repository, HEAD, source patch or generated UI assets changed');
    const after = await fingerprintHost(fixture.root, fixture.host);
    if (mutation === 'head') { expect(after.head).not.toBe(before.head); expect(after.source).toEqual(before.source); }
    else if (mutation === 'generated-ui') { expect(after.generatedAssets).not.toEqual(before.generatedAssets); expect(after.source).toEqual(before.source); }
    else { expect(after.source).not.toEqual(before.source); expect(after.changes).not.toEqual(before.changes); }
  });

  it('records an explicitly prepared fork without labeling it managed and keeps the default checkout pinned', async () => {
    const fixture = await hostFixture('.local/upstream/unidocs');
    vi.stubEnv('UNIDOCS_ROOT', undefined);
    const pinned = await fingerprintHost(fixture.root);
    await fixture.git('remote', 'set-url', 'origin', 'git@github.com:Compatible-Fork/unidocs.git');
    await expect(fingerprintHost(fixture.root)).rejects.toThrow('identity does not match');
    vi.stubEnv('UNIDOCS_ROOT', fixture.host);
    const fork = await fingerprintHost(fixture.root);
    expect(fork.repository).toBe('https://github.com/compatible-fork/unidocs.git');
    expect(fork.head).toBe(pinned.head);
    expect(fork.source).toEqual(pinned.source);
    expect(fork.managedPatchSha256).toBeNull();
    await expect(assertHostUnchanged(fixture.root, pinned)).rejects.toThrow('changed');
    await expect(assertHostUnchanged(fixture.root, fork)).resolves.toBeUndefined();
  });

  it('binds the contents of untracked patch sources and only labels an exactly matching managed patch', async () => {
    const fixture = await hostFixture(), patchPath = 'packages/view-client/src/new-patch.ts';
    await fixture.put(patchPath, 'export const patched = true;\n');
    fixture.manifest.files[patchPath] = sha('export const patched = true;\n');
    await fixture.saveManifest();
    const before = await fingerprintHost(fixture.root, fixture.host);
    expect(before.managedPatchSha256).toBe(fixture.manifest.patchSha256);
    expect(before.changes.fileCount).toBe(1);
    await fixture.put(patchPath, 'export const patched = false;\n');
    await expect(assertHostUnchanged(fixture.root, before, fixture.host)).rejects.toThrow('changed');
    expect((await fingerprintHost(fixture.root, fixture.host)).managedPatchSha256).toBeNull();
  });

  it('does not expose credentials or bind mutable private runtime configuration', async () => {
    const fixture = await hostFixture();
    await fixture.git('remote', 'set-url', 'origin', 'https://fixture-secret@github.com/Digital-Artifact-MoE/unidocs.git');
    const before = await fingerprintHost(fixture.root, fixture.host);
    await fixture.put('packages/view-client/.dev.vars', 'KEY=fixture-secret\n');
    await fixture.put('.env.local', 'KEY=another-fixture-secret\n');
    await expect(assertHostUnchanged(fixture.root, before, fixture.host)).resolves.toBeUndefined();
    expect(JSON.stringify(before)).not.toContain('fixture-secret');
    await fixture.git('remote', 'set-url', 'origin', 'https://fixture-secret@github.com/unknown/repository.git?token=fixture-secret');
    await expect(fingerprintHost(fixture.root, fixture.host)).rejects.toThrow('unsupported repository identity');
    await expect(fingerprintHost(fixture.root, fixture.host)).rejects.not.toThrow('fixture-secret');
  });

  it('rejects unknown repositories and missing generated UI before a runtime could build them', async () => {
    const fixture = await hostFixture();
    await expect(fingerprintHost(fixture.root, join(fixture.root, 'missing'))).rejects.toThrow('Host is missing');
    await expect(fingerprintHost(fixture.root, fixture.root)).rejects.toThrow('Cannot identify');
    await rm(join(fixture.host, uiAssets[1]));
    await expect(fingerprintHost(fixture.root, fixture.host)).rejects.toThrow('Prepared Host resource is missing');
  });

  it('requires the actual pnpm runtime and detects a changed runtime identity', async () => {
    const root = resolve(import.meta.dirname, '../..');
    const actual = await captureRuntimeIdentity(root);
    expect(actual.nodeVersion).toBe(process.version);
    expect(actual.playwrightVersion).toBe('1.63.0');
    await expect(assertRuntimeUnchanged(root, { ...actual, nodeVersion: 'v0.0.0' })).rejects.toThrow('runtime changed');
    vi.stubEnv('npm_config_user_agent', 'pnpm/0.0.0 npm/? node/v0.0.0');
    await expect(captureRuntimeIdentity(root)).rejects.toThrow('invoked pnpm runtime differs');
    vi.stubEnv('PATH', '');
    await expect(captureRuntimeIdentity(root)).rejects.toThrow('Cannot identify the pnpm runtime');
  });

  it('refuses browser evidence from another Host/runtime or an unidentified browser', async () => {
    const fixture = await hostFixture();
    const environment: VerificationEnvironment = { host: await fingerprintHost(fixture.root, fixture.host), runtime: {
      nodeVersion: process.version, pnpmVersion: '11.25.0', playwrightVersion: '1.63.0', platform: process.platform, arch: process.arch,
    } };
    const provenance: BrowserProvenance = { ...environment, browser: { name: 'chromium', version: '140.0.7339.0' } };
    expect(() => assertBrowserProvenance(environment, provenance)).not.toThrow();
    expect(() => assertBrowserProvenance(environment, undefined)).toThrow('provenance is missing');
    expect(() => assertBrowserProvenance(environment, { ...provenance, host: { ...provenance.host, head: '0'.repeat(40) } })).toThrow('does not match');
    expect(() => assertBrowserProvenance(environment, { ...provenance, runtime: { ...provenance.runtime, pnpmVersion: '0.0.0' } })).toThrow('does not match');
    expect(() => assertBrowserProvenance(environment, { ...provenance, browser: { name: 'chromium', version: '' } })).toThrow('provenance is missing');
  });
});

async function checkoutFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'poster-verification-'));
  fixtures.push(root);
  for (const name of ['packages', 'scripts', 'tests', 'patches']) await mkdir(join(root, name));
  await writeFile(join(root, 'package.json'), '{"name":"poster-verification-fixture"}\n');
  await writeFile(join(root, 'patches', 'sdk.patch'), 'original SDK compatibility patch\n');
  return root;
}

describe('verification after independent SDK migration', () => {
  it.each(['edit', 'add', 'remove'] as const)('rejects previous evidence after a patch %s', async mutation => {
    const root = await checkoutFixture();
    const verified = await fingerprintSources(root);
    await expect(assertSourcesUnchanged(root, verified)).resolves.toBeUndefined();
    if (mutation === 'edit') await writeFile(join(root, 'patches', 'sdk.patch'), 'modified SDK compatibility patch\n');
    if (mutation === 'add') await writeFile(join(root, 'patches', 'host.patch'), 'new Host compatibility patch\n');
    if (mutation === 'remove') await rm(join(root, 'patches', 'sdk.patch'));
    await expect(assertSourcesUnchanged(root, verified)).rejects.toThrow('changed during or after verification');
  });

  it('keeps new local evidence and generated output out of the source fingerprint', async () => {
    const root = await checkoutFixture();
    const verified = await fingerprintSources(root);
    await mkdir(join(root, '.local'));
    await writeFile(join(root, '.local', 'verification.json'), '{"status":"running"}\n');
    await mkdir(join(root, 'packages', 'fixture', 'dist'), { recursive: true });
    await writeFile(join(root, 'packages', 'fixture', 'dist', 'index.js'), 'export const generated = true;\n');
    await expect(assertSourcesUnchanged(root, verified)).resolves.toBeUndefined();
  });
});
