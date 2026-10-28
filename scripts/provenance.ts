import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const normalizedDigest = (value: string) => digest(value.replace(/\r\n/g, '\n'));
const generatedPaths = [
  'packages/cloudflare-portal/src/ui-assets.generated.ts',
  'packages/cloudflare-portal/src/tenant-ui-assets.generated.ts',
  'unicas-packages/service-cloudflare/src/admin-bff/ui-assets.generated.ts',
] as const;
const excludedDirectories = new Set(['node_modules', 'dist', '.local', '.git', '.wrangler', '.cloudflare', 'coverage', 'artifacts']);

export interface ContentFingerprint { sha256: string; fileCount: number }
export interface HostFingerprint {
  repository: string;
  head: string;
  source: ContentFingerprint;
  changes: ContentFingerprint;
  generatedAssets: ContentFingerprint;
  /** Present only when the actual checkout matches every managed patch file. */
  managedPatchSha256: string | null;
}
export interface RuntimeIdentity {
  nodeVersion: string;
  pnpmVersion: string;
  playwrightVersion: string;
  platform: string;
  arch: string;
}
export interface BrowserIdentity { name: 'chromium' | 'firefox' | 'webkit'; version: string }
export interface VerificationEnvironment { host: HostFingerprint; runtime: RuntimeIdentity }
export interface BrowserProvenance extends VerificationEnvironment { browser: BrowserIdentity }

interface HostManifest {
  repository: string;
  baseCommit: string;
  patch: string;
  patchSha256: string;
  files: Record<string, string>;
}

/** Git output and errors can contain credential-bearing remotes. Never return
 * command output in errors, and never write/reset/build an external checkout. */
async function git(root: string, args: string[]): Promise<string> {
  try {
    return (await execute('git', args, { cwd: root, windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: 16 * 1024 * 1024 })).stdout;
  } catch { throw new Error('Cannot identify the prepared UniDocs Host repository; no passing report can be generated.'); }
}

function repositoryIdentity(value: string): string {
  const scp = /^git@([^:]+):(.+)$/.exec(value.trim());
  let url: URL;
  try { url = new URL(scp ? `ssh://${scp[1]}/${scp[2]}` : value.trim()); }
  catch { throw new Error('UniDocs Host has an unsupported repository identity.'); }
  if (!['https:', 'ssh:'].includes(url.protocol) || url.search || url.hash || url.port) throw new Error('UniDocs Host has an unsupported repository identity.');
  const path = url.pathname.replace(/\.git\/?$/, '').replace(/\/$/, '');
  if (!/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(path)) throw new Error('UniDocs Host has an unsupported repository identity.');
  // Userinfo is deliberately discarded; it must not enter records or errors.
  return `https://${url.hostname.toLowerCase()}${path.toLowerCase()}.git`;
}

function relevantSource(path: string): boolean {
  const parts = path.split('/'), name = parts.at(-1)!;
  if (parts.some(part => excludedDirectories.has(part)) || generatedPaths.includes(path as typeof generatedPaths[number])) return false;
  if (/^(?:\.env|\.dev\.vars)(?:\.|$)/.test(name) || name === '.npmrc' || /^(?:private-state|credentials)\.json$/.test(name) || /\.(?:pem|key|p12|pfx)$/.test(name)) return false;
  if (parts.length === 1) return /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig(?:\.[\w-]+)?\.json|\.gitattributes|\.gitignore)$/.test(name);
  return ['packages', 'unicas-packages', 'scripts', 'stacks', 'tests'].includes(parts[0]);
}

function fingerprint(entries: readonly [string, string | null][]): ContentFingerprint {
  return { sha256: digest(JSON.stringify(entries)), fileCount: entries.length };
}

async function fileDigest(root: string, path: string, allowMissing: boolean): Promise<string | null> {
  const target = resolve(root, path), within = relative(root, target);
  if (!within || within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) throw new Error('Host source path is outside its checkout.');
  try {
    const info = await lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Host source identity requires regular files inside its checkout.');
    const canonical = relative(root, await realpath(target));
    if (canonical === '..' || canonical.startsWith(`..${sep}`) || isAbsolute(canonical)) throw new Error('Host source path resolves outside its checkout.');
    return digest(await readFile(target));
  } catch (error) {
    if (allowMissing && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`Prepared Host resource is missing: ${path}. Prepare it explicitly before verification.`);
    throw error;
  }
}

/** Bind the code actually read by the local runtime, including untracked patch
 * sources and ignored generated UI modules. Only identities and hashes escape. */
export async function fingerprintHost(posterRoot: string, hostRoot?: string): Promise<HostFingerprint> {
  const manifest = JSON.parse(await readFile(join(posterRoot, 'patches/unidocs-host.json'), 'utf8')) as HostManifest;
  const expectedRepository = repositoryIdentity(manifest.repository);
  const externalRoot = hostRoot ?? process.env.UNIDOCS_ROOT;
  const requested = resolve(externalRoot ?? join(posterRoot, '.local/upstream/unidocs'));
  let root: string;
  try { root = await realpath(requested); }
  catch { throw new Error('Prepared UniDocs Host is missing; run pnpm prepare:host or select a prepared UNIDOCS_ROOT.'); }
  const top = await realpath((await git(root, ['rev-parse', '--show-toplevel'])).trim());
  if (top !== root) throw new Error('Prepared UniDocs Host must be the root of its Git checkout.');
  const repository = repositoryIdentity(await git(root, ['remote', 'get-url', 'origin']));
  // An explicitly prepared compatible fork keeps its real identity. Only the
  // default managed checkout is required to match the pinned upstream.
  if (externalRoot === undefined && repository !== expectedRepository) throw new Error('UniDocs Host repository identity does not match the recorded upstream.');
  const head = (await git(root, ['rev-parse', 'HEAD'])).trim();
  if (!/^[a-f0-9]{40,64}$/.test(head)) throw new Error('UniDocs Host HEAD is unknown.');
  await fileDigest(root, 'stacks/unidocs-cloudflare/local/runtime.mjs', false);
  const tracked = (await git(root, ['ls-tree', '-r', '--name-only', '-z', 'HEAD'])).split('\0').filter(Boolean);
  const current = (await git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
  const changed = (await git(root, ['diff', '--name-only', '-z', 'HEAD', '--'])).split('\0').filter(Boolean);
  const untracked = (await git(root, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
  const sourcePaths = [...new Set([...tracked, ...current])].filter(relevantSource).sort();
  if (!sourcePaths.includes('package.json') || !sourcePaths.includes('stacks/unidocs-cloudflare/local/runtime.mjs')) throw new Error('UniDocs Host source identity is incomplete.');
  const entries: [string, string | null][] = [];
  for (const path of sourcePaths) entries.push([path, await fileDigest(root, path, true)]);
  const hashes = new Map(entries);
  const changedPaths = [...new Set([...changed, ...untracked])].filter(relevantSource).sort();
  const changes = fingerprint(changedPaths.map(path => [path, hashes.get(path) ?? null]));
  const generated: [string, string | null][] = [];
  for (const path of generatedPaths) generated.push([path, await fileDigest(root, path, false)]);
  let managedPatchSha256: string | null = null;
  if (repository === expectedRepository && head === manifest.baseCommit && basename(manifest.patch) === manifest.patch && Object.keys(manifest.files).sort().join('\0') === changedPaths.join('\0')) {
    const patch = normalizedDigest(await readFile(join(posterRoot, 'patches', manifest.patch), 'utf8'));
    if (patch === manifest.patchSha256) {
      let matches = true;
      for (const [path, expected] of Object.entries(manifest.files)) {
        if (hashes.get(path) === null || normalizedDigest(await readFile(join(root, path), 'utf8')) !== expected) { matches = false; break; }
      }
      if (matches) managedPatchSha256 = patch;
    }
  }
  if ((await git(root, ['rev-parse', 'HEAD'])).trim() !== head) throw new Error('UniDocs Host changed while its identity was being read.');
  return { repository, head, source: fingerprint(entries), changes, generatedAssets: fingerprint(generated), managedPatchSha256 };
}

export async function assertHostUnchanged(posterRoot: string, expected: HostFingerprint | undefined, hostRoot?: string): Promise<void> {
  if (!expected || JSON.stringify(await fingerprintHost(posterRoot, hostRoot)) !== JSON.stringify(expected)) {
    throw new Error('UniDocs Host repository, HEAD, source patch or generated UI assets changed or are unknown; rerun pnpm verify. No passing HTML was generated.');
  }
}

export async function captureRuntimeIdentity(posterRoot: string): Promise<RuntimeIdentity> {
  let pnpmVersion: string;
  try {
    // pnpm 11 and packaged launchers need not set npm_execpath. Ask the same
    // executable resolved by the user's command, including Windows .cmd shims.
    // The shell command is a fixed literal, never a path or argument from data.
    const command = process.platform === 'win32' ? process.env.ComSpec ?? 'cmd.exe' : 'pnpm';
    const args = process.platform === 'win32' ? ['/d', '/s', '/c', 'pnpm --version'] : ['--version'];
    pnpmVersion = (await execute(command, args, { cwd: posterRoot, windowsHide: true, timeout: 15000 })).stdout.trim();
  }
  catch { throw new Error('Cannot identify the pnpm runtime; no passing report can be generated.'); }
  const require = createRequire(join(posterRoot, 'package.json'));
  const playwrightVersion: unknown = JSON.parse(await readFile(require.resolve('playwright/package.json'), 'utf8')).version;
  if (!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(pnpmVersion) || typeof playwrightVersion !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(playwrightVersion)) throw new Error('The pnpm or Playwright runtime version is unknown.');
  const invokedVersion = /^pnpm\/([^\s]+)/.exec(process.env.npm_config_user_agent ?? '')?.[1];
  if (invokedVersion && invokedVersion !== pnpmVersion) throw new Error('The invoked pnpm runtime differs from the currently resolved pnpm command.');
  return { nodeVersion: process.version, pnpmVersion, playwrightVersion, platform: process.platform, arch: process.arch };
}

export async function assertRuntimeUnchanged(posterRoot: string, expected: RuntimeIdentity | undefined): Promise<void> {
  if (!expected || JSON.stringify(await captureRuntimeIdentity(posterRoot)) !== JSON.stringify(expected)) throw new Error('Verification runtime changed or is unknown; rerun pnpm verify.');
}

export function assertBrowserProvenance(environment: VerificationEnvironment | undefined, provenance: BrowserProvenance | undefined): asserts provenance is BrowserProvenance {
  if (!environment || !provenance || JSON.stringify(environment.host) !== JSON.stringify(provenance.host)
    || JSON.stringify(environment.runtime) !== JSON.stringify(provenance.runtime)
    || !['chromium', 'firefox', 'webkit'].includes(provenance.browser?.name) || !/^\d+(?:\.\d+){1,3}$/.test(provenance.browser?.version ?? '')) {
    throw new Error('E2E Host/runtime/browser provenance is missing or does not match this verification run.');
  }
}
