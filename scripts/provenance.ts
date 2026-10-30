import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { loadHostManifest, repositoryIdentity, type ManagedPatchIdentity } from './host-manifest.mjs';
import type { BrowserProfile, BrowserProcessIdentity } from '../tests/e2e/browser-profiles.ts';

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
  managedPatchIdentity?: ManagedPatchIdentity | null;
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
export interface LocalTlsIdentity { mode: 'self-signed-loopback'; certificateSha256: string; origins: { portal: string; bundles: string; cas: string } }
export interface LocalTlsRegistration { urls: { portal: string; bundles: string; cas: string }; localTls?: LocalTlsIdentity }
export interface BrowserProvenance extends VerificationEnvironment {
  browser: BrowserIdentity; profile?: BrowserProfile; browserProcess?: BrowserProcessIdentity;
  localTls?: LocalTlsIdentity & { browserContext: { ignoreHTTPSErrors: true } };
}

function exactKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join('|') === [...keys].sort().join('|');
}
function localTlsDescriptor(value: unknown): LocalTlsIdentity {
  if (!exactKeys(value, ['mode', 'certificateSha256', 'origins']) || value.mode !== 'self-signed-loopback'
    || typeof value.certificateSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.certificateSha256)
    || !exactKeys(value.origins, ['portal', 'bundles', 'cas'])) throw new Error('Local TLS provenance requires an explicit certificate and origin identity.');
  const origins: LocalTlsIdentity['origins'] = { portal: '', bundles: '', cas: '' };
  for (const name of ['portal', 'bundles', 'cas'] as const) {
    const origin = value.origins[name]; let parsed: URL;
    try { if (typeof origin !== 'string') throw new Error(); parsed = new URL(origin); }
    catch { throw new Error('Local TLS provenance requires canonical HTTPS numeric loopback origins.'); }
    if (parsed.protocol !== 'https:' || parsed.hostname !== '127.0.0.1' || parsed.origin !== origin
      || !Number.isSafeInteger(Number(parsed.port)) || Number(parsed.port) < 1024 || Number(parsed.port) > 65535) throw new Error('Local TLS provenance requires canonical HTTPS numeric loopback origins.');
    origins[name] = origin;
  }
  if (new Set(Object.values(origins)).size !== 3) throw new Error('Local TLS portal, bundle and CAS origins must be distinct.');
  return { mode: 'self-signed-loopback', certificateSha256: value.certificateSha256, origins };
}

/** Only the explicit local-stack receipt can opt a dedicated acceptance browser
 * into self-signed HTTPS. Ordinary HTTP runs retain normal browser validation. */
export function localTlsIdentity(registration?: LocalTlsRegistration): LocalTlsIdentity | undefined {
  if (!registration?.localTls) {
    if (registration && [registration.urls.portal, registration.urls.bundles, registration.urls.cas].some(origin => /^https:/i.test(origin))) throw new Error('HTTPS acceptance requires an explicit local TLS registration.');
    return undefined;
  }
  const identity = localTlsDescriptor(registration.localTls);
  if (identity.origins.portal !== registration.urls.portal || identity.origins.bundles !== registration.urls.bundles || identity.origins.cas !== registration.urls.cas) throw new Error('Local TLS provenance does not match the registered origins.');
  return identity;
}

/** Git output and errors can contain credential-bearing remotes. Never return
 * command output in errors, and never write/reset/build an external checkout. */
async function git(root: string, args: string[]): Promise<string> {
  try {
    return (await execute('git', args, { cwd: root, windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: 16 * 1024 * 1024 })).stdout;
  } catch { throw new Error('Cannot identify the prepared UniDocs Host repository; no passing report can be generated.'); }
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
  const manifest = await loadHostManifest(posterRoot);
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
  // These read-only queries are independent. Drain all four before propagating
  // a sanitized Git error so a failed fingerprint leaves no query running.
  const listings = await Promise.allSettled([
    git(root, ['ls-tree', '-r', '--name-only', '-z', 'HEAD']),
    git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']),
    git(root, ['diff', '--name-only', '-z', 'HEAD', '--']),
    git(root, ['ls-files', '--others', '--exclude-standard', '-z']),
  ] as const);
  const [tracked, current, changed, untracked] = listings.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value.split('\0').filter(Boolean);
  });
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
  let managedPatchIdentity: ManagedPatchIdentity | null = null;
  if (repository === expectedRepository && head === manifest.baseCommit && Object.keys(manifest.files).sort().join('\0') === changedPaths.join('\0')) {
      let matches = true;
      for (const [path, expected] of Object.entries(manifest.files)) {
        if (hashes.get(path) === null || normalizedDigest(await readFile(join(root, path), 'utf8')) !== expected) { matches = false; break; }
      }
      if (matches) { managedPatchSha256 = manifest.legacyPatchSha256; managedPatchIdentity = manifest.managedPatchIdentity; }
  }
  if ((await git(root, ['rev-parse', 'HEAD'])).trim() !== head) throw new Error('UniDocs Host changed while its identity was being read.');
  return { repository, head, source: fingerprint(entries), changes, generatedAssets: fingerprint(generated), managedPatchSha256, managedPatchIdentity };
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

export function assertBrowserProvenance(environment: VerificationEnvironment | undefined, provenance: BrowserProvenance | undefined, expectedProfile?: BrowserProfile, registration?: LocalTlsRegistration): asserts provenance is BrowserProvenance {
  if (!environment || !provenance || JSON.stringify(environment.host) !== JSON.stringify(provenance.host)
    || JSON.stringify(environment.runtime) !== JSON.stringify(provenance.runtime)
    || !['chromium', 'firefox', 'webkit'].includes(provenance.browser?.name) || !/^\d+(?:\.\d+){1,3}$/.test(provenance.browser?.version ?? '')) {
    throw new Error('E2E Host/runtime/browser provenance is missing or does not match this verification run.');
  }
  if (expectedProfile && (JSON.stringify(provenance.profile) !== JSON.stringify(expectedProfile) || provenance.browser.name !== expectedProfile.engine
    || !provenance.browserProcess || provenance.browserProcess.playwrightVersion !== environment.runtime.playwrightVersion
    || !['local-launch', 'playwright-connect'].includes(provenance.browserProcess.transport)
    || !provenance.browserProcess.platform || !provenance.browserProcess.arch)) throw new Error('Browser provenance does not match the required matrix slot/profile/process.');
  if (expectedProfile?.engine === 'chromium' && (provenance.browserProcess?.transport !== 'local-launch' || provenance.browserProcess.platform !== 'win32')) throw new Error('Canonical Chromium evidence requires its fixed Windows browser process.');
  if (provenance.browserProcess?.transport === 'playwright-connect' && (!/^[a-f0-9]{64}$/.test(provenance.browserProcess.executableSha256 ?? '') || !/^[a-f0-9]{64}$/.test(provenance.browserProcess.receiptSha256 ?? '') || provenance.browserProcess.version !== provenance.browser.version)) throw new Error('Remote browser provenance is missing or differs from its process receipt.');
  let observedTls: LocalTlsIdentity | undefined;
  if (provenance.localTls !== undefined) {
    if (!exactKeys(provenance.localTls, ['mode', 'certificateSha256', 'origins', 'browserContext'])
      || !exactKeys(provenance.localTls.browserContext, ['ignoreHTTPSErrors']) || provenance.localTls.browserContext.ignoreHTTPSErrors !== true) throw new Error('Local TLS browser context policy is missing or invalid.');
    const { browserContext: _browserContext, ...descriptor } = provenance.localTls;
    observedTls = localTlsDescriptor(descriptor);
  }
  if (registration && JSON.stringify(localTlsIdentity(registration)) !== JSON.stringify(observedTls)) throw new Error('Local TLS browser provenance does not match this registration.');
}
