/** Prepare only this checkout's ignored, pinned local UniDocs Host. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const destination = join(root, '.local/upstream/unidocs');
const manifestPath = join(root, 'patches/unidocs-host.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const patchPath = join(root, 'patches', manifest.patch);
const normalizedHash = text => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
const checkOnly = process.argv.slice(2).includes('--check');
if (process.argv.slice(2).some(argument => argument !== '--check')) {
  throw new Error('Usage: pnpm prepare:host [--check]');
}
if (normalizedHash(await readFile(patchPath, 'utf8')) !== manifest.patchSha256) {
  throw new Error('Local Host patch does not match patches/unidocs-host.json');
}

function run(command, args, { cwd = destination, capture = false, allowFailure = false } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, windowsHide: true, stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    let output = '', errorOutput = '';
    if (capture) {
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { errorOutput += chunk; });
    }
    child.once('error', fail);
    child.once('exit', (code, signal) => {
      if (code === 0 || allowFailure) done({ code, output, errorOutput });
      else fail(new Error(`${command} ${args.join(' ')} failed (${signal ?? code})${errorOutput ? `\n${errorOutput}` : ''}`));
    });
  });
}

async function assertManagedPath() {
  const canonicalRoot = await realpath(root);
  let ancestor = destination;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const canonicalTarget = resolve(await realpath(ancestor), relative(ancestor, destination));
  const path = relative(canonicalRoot, canonicalTarget);
  if (!path || path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) {
    throw new Error('Local Host path resolves outside this Poster checkout');
  }
}

// Validate existing junctions/symlinks before creating or cloning anything.
await assertManagedPath();
if (!existsSync(destination)) {
  if (checkOnly) throw new Error('Local Host is missing; run pnpm prepare:host');
  await mkdir(join(root, '.local/upstream'), { recursive: true });
  // Clone has no checkout and therefore cannot overwrite another working tree.
  await run('git', ['-c', 'core.autocrlf=false', 'clone', '--filter=blob:none', '--no-checkout', '--single-branch', manifest.repository, destination], { cwd: root });
  await assertManagedPath();
  await run('git', ['-c', 'core.autocrlf=false', 'checkout', '--detach', manifest.baseCommit]);
}
await assertManagedPath();
const head = (await run('git', ['rev-parse', 'HEAD'], { capture: true })).output.trim();
if (head !== manifest.baseCommit) {
  throw new Error(`Existing local Host must be at ${manifest.baseCommit}; found ${head}. Preserve that checkout and prepare the pinned version separately.`);
}
if ((await run('git', ['diff', '--cached', '--quiet'], { capture: true, allowFailure: true })).code !== 0) {
  throw new Error('Local Host has staged changes; preserve them before preparing it');
}
const changed = (await run('git', ['ls-files', '--modified', '--others', '--exclude-standard', '-z'], { capture: true })).output.split('\0').filter(Boolean);
const unexpected = changed.filter(path => !Object.hasOwn(manifest.files, path));
if (unexpected.length) throw new Error(`Local Host has unrelated changes: ${unexpected.join(', ')}. No files were reset.`);
if (changed.length === 0) {
  if (checkOnly) throw new Error('Local Host compatibility patch is missing; run pnpm prepare:host');
  await run('git', ['apply', '--check', patchPath]);
  await run('git', ['apply', patchPath]);
}
for (const [path, expected] of Object.entries(manifest.files)) {
  if (normalizedHash(await readFile(join(destination, path), 'utf8')) !== expected) {
    throw new Error(`Local Host differs from the checked-in compatibility patch: ${path}. No files were reset.`);
  }
}

const requiredAssets = [
  'packages/cloudflare-portal/src/ui-assets.generated.ts',
  'packages/cloudflare-portal/src/tenant-ui-assets.generated.ts',
  'unicas-packages/service-cloudflare/src/admin-bff/ui-assets.generated.ts',
];
if (!checkOnly) {
  // pnpm supplies its JavaScript entrypoint, avoiding Windows shell quoting and
  // .cmd execution differences. Invoke this script through pnpm prepare:host.
  const pnpmEntrypoint = process.env.npm_execpath;
  if (!pnpmEntrypoint || !existsSync(pnpmEntrypoint)) throw new Error('Run this script with pnpm prepare:host');
  const pnpm = args => run(process.execPath, [pnpmEntrypoint, ...args]);
  await pnpm(['install', '--frozen-lockfile']);
  await pnpm(['--filter', '@unidocs/admin-portal-webui...', '--filter', '@unidocs/tenant-portal-webui...', '--filter', '@unidocs/view-client...', 'build']);
  await run(process.execPath, ['packages/cloudflare-portal/scripts/build-ui-assets.mjs']);
  await pnpm(['--filter', '@unicas/admin-webui...', 'build']);
  await run(process.execPath, ['unicas-packages/service-cloudflare/scripts/build-ui-assets.mjs']);
  await writeFile(join(root, '.local/upstream/host-preparation.json'), JSON.stringify({
    repository: manifest.repository, baseCommit: manifest.baseCommit,
    patchSha256: manifest.patchSha256, preparedAt: new Date().toISOString(),
  }, null, 2) + '\n');
}
for (const path of requiredAssets) {
  if (!existsSync(join(destination, path))) throw new Error(`Local Host asset is missing: ${path}; run pnpm prepare:host`);
}
console.log(`Pinned local Host ready: ${destination}`);
console.log('Start Poster with pnpm dev:local; this preparation does not deploy or register a remote environment.');
