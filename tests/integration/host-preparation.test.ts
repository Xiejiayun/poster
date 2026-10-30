import { execFileSync } from 'node:child_process';
import { link, mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { loadHostManifest, normalizedHash } from '../../scripts/host-manifest.mjs';
import { assertManagedHostPath, preparationOptions, prepareHost } from '../../scripts/prepare-local-host.mjs';
import { VerificationFixtures, type RegisterVerificationFixture } from './verification-fixture.ts';

const fixtures = new VerificationFixtures(async root => {
  if (!resolve(root).startsWith(resolve(tmpdir()) + sep) || !root.includes('poster-m7-host-')) throw new Error('Unsafe test cleanup');
  await rm(root, { recursive: true, force: true });
}, () => vi.unstubAllEnvs());
const repository = 'https://example.invalid/team/unidocs.git';
const git = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, windowsHide: true, encoding: 'utf8' }).trim();
const put = async (path: string, value: string) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, value); };
const patch = (from: string, to: string) => `diff --git a/src/value.ts b/src/value.ts\n--- a/src/value.ts\n+++ b/src/value.ts\n@@ -1 +1 @@\n-${from}\n+${to}\n`;
async function fixture(register: RegisterVerificationFixture) {
  const root = await mkdtemp(join(tmpdir(), 'poster-m7-host-')); register(root);
  const host = join(root, '.local/upstream/unidocs-test'); await mkdir(host, { recursive: true });
  git(host, 'init', '--quiet'); git(host, 'config', 'core.autocrlf', 'false');
  git(host, 'config', 'user.name', 'Local test'); git(host, 'config', 'user.email', 'test@example.invalid');
  git(host, 'remote', 'add', 'origin', repository);
  await put(join(host, 'src/value.ts'), 'base\n');
  await put(join(host, '.gitignore'), '*.generated.ts\n');
  const assets = ['packages/cloudflare-portal/src/ui-assets.generated.ts', 'packages/cloudflare-portal/src/tenant-ui-assets.generated.ts', 'unicas-packages/service-cloudflare/src/admin-bff/ui-assets.generated.ts'];
  const generator = (paths: string[]) => `import {mkdir,writeFile} from 'node:fs/promises'; import {dirname} from 'node:path'; for(const path of ${JSON.stringify(paths)}) { await mkdir(dirname(path),{recursive:true}); await writeFile(path,'export const fixture = true;\\n'); }\n`;
  await put(join(host, 'packages/cloudflare-portal/scripts/build-ui-assets.mjs'), generator(assets.slice(0, 2)));
  await put(join(host, 'unicas-packages/service-cloudflare/scripts/build-ui-assets.mjs'), generator(assets.slice(2)));
  git(host, 'add', '--all'); git(host, 'commit', '--quiet', '-m', 'fixture baseline');
  const baseCommit = git(host, 'rev-parse', 'HEAD');
  const patches = [{ patch: 'first.patch', patchSha256: normalizedHash(patch('base', 'one')), files: { 'src/value.ts': normalizedHash('one\n') } },
    { patch: 'second.patch', patchSha256: normalizedHash(patch('one', 'two')), files: { 'src/value.ts': normalizedHash('two\n') } }];
  await put(join(root, 'patches/first.patch'), patch('base', 'one').replaceAll('\n', '\r\n'));
  await put(join(root, 'patches/second.patch'), patch('one', 'two'));
  const manifest = { version: 2, repository, baseCommit, patches };
  const save = async (value: unknown = manifest) => put(join(root, 'patches/unidocs-host.json'), JSON.stringify(value));
  await save(); const fakePnpm = join(root, 'fixture-pnpm.mjs'), callsPath = join(root, 'fixture-pnpm-calls.jsonl');
  await put(fakePnpm, '// Explicit package-manager fixture; records commands and never fetches packages.\n'
    + `import { appendFile } from 'node:fs/promises'; await appendFile(new URL('./fixture-pnpm-calls.jsonl', import.meta.url), JSON.stringify(process.argv.slice(2)) + '\\n');\n`);
  return { root, host, manifest, save, assets, fakePnpm, callsPath };
}
afterEach(context => fixtures.finish(context.task.id), 90_000);
afterAll(() => fixtures.finishAll(), 90_000);

// These integration cases create real repositories and launch Git/Node child
// processes. Their budget covers process startup, not product response latency.
describe('owned Host preparation', { timeout: 30_000 }, () => {
  it('preserves legacy SHA identity and computes order-sensitive identities with overlap', context => fixtures.run(context.task.id, async register => {
    const f = await fixture(register), initial = await loadHostManifest(f.root);
    expect(initial.legacyPatchSha256).toBeNull(); expect(initial.files['src/value.ts']).toBe(normalizedHash('two\n'));
    await f.save({ ...f.manifest, patches: [...f.manifest.patches].reverse() });
    expect((await loadHostManifest(f.root)).managedPatchIdentity.sha256).not.toBe(initial.managedPatchIdentity.sha256);
    await f.save({ repository, baseCommit: f.manifest.baseCommit, ...f.manifest.patches[0] });
    const legacy = await loadHostManifest(f.root);
    expect(legacy.legacyPatchSha256).toBe(f.manifest.patches[0].patchSha256);
    expect(legacy.managedPatchIdentity).toEqual({ kind: 'single', sha256: legacy.legacyPatchSha256 });
    await f.save({ repository, baseCommit: f.manifest.baseCommit, ...f.manifest.patches[0], files: {} });
    expect((await loadHostManifest(f.root)).files).toEqual({});
  }));
  // This case prepares once and verifies twice. Its many sequential Git/Node
  // startups need extra Windows process headroom, not a product latency budget.
  it('applies both patches with LF bytes, captures assets, preserves default receipt and ignores runtime root', context => fixtures.run(context.task.id, async register => {
    const f = await fixture(register); vi.stubEnv('npm_execpath', f.fakePnpm); vi.stubEnv('UNIDOCS_ROOT', join(f.root, 'external'));
    await put(join(f.root, '.local/upstream/host-preparation.json'), 'preserve-default');
    await put(join(f.root, 'external/marker'), 'preserve-external');
    const result = await prepareHost(f.root, ['--name', 'unidocs-test']);
    const commands = (await readFile(f.callsPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(commands).toEqual([
      ['--config.workspace-concurrency=1', 'install', '--frozen-lockfile', '--ignore-scripts'],
      ['--config.workspace-concurrency=1', 'rebuild', 'esbuild', 'workerd'],
      ['--config.workspace-concurrency=1', '--workspace-concurrency=1', '--filter', '@unidocs/admin-portal-webui...', '--filter', '@unidocs/tenant-portal-webui...', '--filter', '@unidocs/view-client...', 'build'],
      ['--config.workspace-concurrency=1', '--workspace-concurrency=1', '--filter', '@unicas/admin-webui...', 'build'],
    ]);
    expect(await readFile(join(f.host, 'src/value.ts'), 'utf8')).toBe('two\n');
    expect(Object.keys(result.generatedAssets)).toEqual(f.assets);
    const receipt = JSON.parse(await readFile(join(f.root, '.local/upstream/unidocs-test-preparation.json'), 'utf8'));
    expect(receipt.managedPatchIdentity.kind).toBe('ordered'); expect(receipt.patchSha256).toBeNull();
    expect(await readFile(join(f.root, '.local/upstream/host-preparation.json'), 'utf8')).toBe('preserve-default');
    expect(await readFile(join(f.root, 'external/marker'), 'utf8')).toBe('preserve-external');
    await expect(prepareHost(f.root, ['--name', 'unidocs-test', '--check'])).resolves.toMatchObject({ destination: f.host });
    await writeFile(join(f.host, 'src/value.ts'), 'modified\n');
    await expect(prepareHost(f.root, ['--name', 'unidocs-test', '--check'])).rejects.toThrow('differs');
    expect(await readFile(join(f.host, 'src/value.ts'), 'utf8')).toBe('modified\n');
  }), 90_000);
  it('refuses partial, unrelated, staged and wrong repository states without rewriting them', context => fixtures.run(context.task.id, async register => {
    const f = await fixture(register); await put(join(f.host, 'unrelated.txt'), 'keep');
    await expect(prepareHost(f.root, ['--name', 'unidocs-test'])).rejects.toThrow('partial or unrelated');
    expect(await readFile(join(f.host, 'unrelated.txt'), 'utf8')).toBe('keep');
    git(f.host, 'add', 'unrelated.txt');
    await expect(prepareHost(f.root, ['--name', 'unidocs-test'])).rejects.toThrow('staged');
    git(f.host, 'remote', 'set-url', 'origin', 'https://example.invalid/another/repo.git');
    await expect(prepareHost(f.root, ['--name', 'unidocs-test'])).rejects.toThrow('repository');
  }));
  it('rejects wrong patch order and retains the original tree on failed first application', context => fixtures.run(context.task.id, async register => {
    const f = await fixture(register); await f.save({ ...f.manifest, patches: [...f.manifest.patches].reverse() });
    await expect(prepareHost(f.root, ['--name', 'unidocs-test'])).rejects.toThrow('command failed');
    expect(await readFile(join(f.host, 'src/value.ts'), 'utf8')).toBe('base\n');
  }));
  // Applying both real patches also needs the sequential subprocess budget.
  it('rejects touched-path cancellation and never writes a successful receipt', context => fixtures.run(context.task.id, async register => {
    const f = await fixture(register); await put(join(f.root, 'patches/second.patch'), patch('one', 'base'));
    f.manifest.patches[1] = { patch: 'second.patch', patchSha256: normalizedHash(patch('one', 'base')), files: { 'src/value.ts': normalizedHash('base\n') } };
    await f.save();
    await expect(prepareHost(f.root, ['--name', 'unidocs-test'])).rejects.toThrow('final net changes');
    expect(await readdir(join(f.root, '.local/upstream'))).toEqual(['unidocs-test']);
  }), 90_000);
  it('requires all generated assets before the first success receipt', context => fixtures.run(context.task.id, async register => {
    const f = await fixture(register); vi.stubEnv('npm_execpath', f.fakePnpm);
    await put(join(f.host, 'unicas-packages/service-cloudflare/scripts/build-ui-assets.mjs'), '// missing asset fixture\n');
    git(f.host, 'add', '--all'); git(f.host, 'commit', '--quiet', '-m', 'missing generator fixture');
    f.manifest.baseCommit = git(f.host, 'rev-parse', 'HEAD'); await f.save();
    await expect(prepareHost(f.root, ['--name', 'unidocs-test'])).rejects.toThrow();
    await expect(readFile(join(f.root, '.local/upstream/unidocs-test-preparation.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  }));
  it('rejects junction escapes and aliases to an existing prepared tree', context => fixtures.run(context.task.id, async register => {
    const f = await fixture(register), alias = join(f.root, '.local/upstream/unidocs-alias');
    await symlink(f.host, alias, 'junction');
    await expect(assertManagedHostPath(f.root, alias)).rejects.toThrow('aliases');
    await expect(prepareHost(f.root, ['--name', 'unidocs-alias'])).rejects.toThrow('aliases');
    expect(await readFile(join(f.host, 'src/value.ts'), 'utf8')).toBe('base\n');
    await expect(assertManagedHostPath(f.root, join(f.root, 'external'))).rejects.toThrow('directly under');
  }));
  it.each(['../escape', 'C:/outside', 'unidocs/child', 'unidocs-alias/..', 'Unidocs', 'unidocs-'])('rejects unsafe target %s', name => {
    expect(() => preparationOptions(['--name', name])).toThrow();
  });
  it('rejects bad hashes, unsafe paths and duplicate patch names', context => fixtures.run(context.task.id, async register => {
    const f = await fixture(register); await put(join(f.root, 'patches/first.patch'), 'changed');
    await expect(loadHostManifest(f.root)).rejects.toThrow('bytes');
    await put(join(f.root, 'patches/first.patch'), patch('base', 'one'));
    await f.save({ ...f.manifest, patches: [f.manifest.patches[0], f.manifest.patches[0]] });
    await expect(loadHostManifest(f.root)).rejects.toThrow('duplicate');
    await f.save({ ...f.manifest, patches: [{ ...f.manifest.patches[0], files: { '../outside': '0'.repeat(64) } }] });
    await expect(loadHostManifest(f.root)).rejects.toThrow('unsafe');
  }));
  it('rejects manifest-directory junctions before reading their configuration', context => fixtures.run(context.task.id, async register => {
    const f = await fixture(register), directory = join(f.root, 'patches'), original = join(f.root, 'original-patches');
    await rename(directory, original);
    await symlink(original, directory, 'junction');
    await expect(loadHostManifest(f.root)).rejects.toThrow('regular directory');
    expect(await readFile(join(f.host, 'src/value.ts'), 'utf8')).toBe('base\n');
  }));
  it('refuses receipt aliases before changing the Host or an existing file', context => fixtures.run(context.task.id, async register => {
    const f = await fixture(register), external = join(f.root, 'external-receipt.json');
    await put(external, 'preserve-other-file');
    await link(external, join(f.root, '.local/upstream/unidocs-test-preparation.json'));
    await expect(prepareHost(f.root, ['--name', 'unidocs-test'])).rejects.toThrow('receipt cannot be a link');
    expect(await readFile(external, 'utf8')).toBe('preserve-other-file');
    expect(await readFile(join(f.host, 'src/value.ts'), 'utf8')).toBe('base\n');
  }));
  it('rejects Windows path aliases inside and across ordered patch results', context => fixtures.run(context.task.id, async register => {
    const f = await fixture(register), first = f.manifest.patches[0], digest = normalizedHash('one\n');
    await f.save({ ...f.manifest, patches: [{ ...first, files: { 'src/value.ts': digest, 'SRC/VALUE.ts': digest } }] });
    await expect(loadHostManifest(f.root)).rejects.toThrow('case-colliding');
    await f.save({ ...f.manifest, patches: [first, { ...f.manifest.patches[1], files: { 'SRC/value.ts': digest } }] });
    await expect(loadHostManifest(f.root)).rejects.toThrow('case-colliding');
    await f.save({ ...f.manifest, patches: [{ ...first, files: { '.GIT/config': digest } }] });
    await expect(loadHostManifest(f.root)).rejects.toThrow('unsafe');
  }));
});
