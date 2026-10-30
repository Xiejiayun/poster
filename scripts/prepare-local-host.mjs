/** Prepare only a named, owned, pinned local UniDocs Host. */
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadHostManifest, normalizedHash, repositoryIdentity } from './host-manifest.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const generatedPaths = [
  'packages/cloudflare-portal/src/ui-assets.generated.ts',
  'packages/cloudflare-portal/src/tenant-ui-assets.generated.ts',
  'unicas-packages/service-cloudflare/src/admin-bff/ui-assets.generated.ts',
];

/** @param {string[]} args */
export function preparationOptions(args) {
  let name = 'unidocs', checkOnly = false, named = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--check' && !checkOnly) checkOnly = true;
    else if (args[index] === '--name' && !named) { name = args[++index]; named = true; }
    else throw new Error('Usage: pnpm prepare:host [--check] [--name unidocs-<name>]');
  }
  if (typeof name !== 'string' || name.length > 80 || !/^unidocs(?:-[a-z0-9]+)*$/.test(name)) throw new Error('Host name must be an unidocs-prefixed lowercase name.');
  return { name, checkOnly };
}

/** @param {string} command @param {string[]} args
 * @param {{cwd?: string, capture?: boolean, allowFailure?: boolean, input?: string}} options
 * @returns {Promise<{code: number | null, output: string}>} */
function run(command, args, { cwd, capture = false, allowFailure = false, input } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, windowsHide: true,
      stdio: [input === undefined ? 'ignore' : 'pipe', capture ? 'pipe' : 'inherit', capture ? 'pipe' : 'inherit'] });
    let output = '', inputFailed = false;
    if (capture) {
      child.stdout?.setEncoding('utf8'); child.stdout?.on('data', chunk => { output += chunk; });
      // Do not surface credential-bearing Git remotes or configuration errors.
      child.stderr?.resume();
    }
    child.once('error', () => fail(new Error('Cannot start a required Host preparation command.')));
    child.once('close', (code, signal) => {
      if (inputFailed) fail(new Error('Cannot send the complete Host patch to Git. Existing files were preserved.'));
      else if (code === 0 || allowFailure) done({ code, output });
      else fail(new Error(`Host preparation command failed (${signal ?? code}). Existing files were preserved.`));
    });
    if (input !== undefined) {
      if (!child.stdin) fail(new Error('Host patch input is unavailable.'));
      else { child.stdin.on('error', () => { inputFailed = true; }); child.stdin.end(input); }
    }
  });
}

/** @param {string} parent @param {string} target */
const within = (parent, target) => { const path = relative(parent, target); return !!path && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path); };

/** @param {string} posterRoot @param {string} destination */
export async function assertManagedHostPath(posterRoot, destination) {
  const canonicalRoot = await realpath(posterRoot);
  const upstream = join(posterRoot, '.local', 'upstream');
  if (resolve(destination, '..') !== resolve(upstream)) throw new Error('Host destination must be directly under .local/upstream.');
  for (const path of [join(posterRoot, '.local'), upstream, destination]) {
    let info;
    try { info = await lstat(path); } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
      throw error;
    }
    if (!info.isDirectory() || info.isSymbolicLink() || !within(canonicalRoot, await realpath(path))) {
      throw new Error('Managed Host paths cannot be symlinks, junctions or aliases.');
    }
  }
}

/** @param {string} directory @param {string} path */
async function regularBytes(directory, path) {
  const file = join(directory, path), info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || !within(await realpath(directory), await realpath(file))) {
    throw new Error('Prepared Host files must be regular files inside the checkout.');
  }
  return readFile(file);
}

/** @param {string} path */
async function assertReceiptTarget(path) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error('Host preparation receipt cannot be a link or non-regular file.');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
    throw error;
  }
}

/** An explicit runtime UNIDOCS_ROOT never selects a preparation mutation target.
 * @param {string} posterRoot @param {string[]} args */
export async function prepareHost(posterRoot, args) {
  const { name, checkOnly } = preparationOptions(args);
  const destination = join(posterRoot, '.local', 'upstream', name);
  const receiptPath = join(posterRoot, '.local', 'upstream', name === 'unidocs' ? 'host-preparation.json' : `${name}-preparation.json`);
  const manifest = await loadHostManifest(posterRoot);
  /** @param {string[]} args @param {{allowFailure?: boolean, input?: string}} options */
  const git = (args, options = {}) => run('git', args, { cwd: destination, capture: true, ...options });
  await assertManagedHostPath(posterRoot, destination);
  if (!checkOnly) await assertReceiptTarget(receiptPath);
  if (!existsSync(destination)) {
    if (checkOnly) throw new Error('Local Host is missing; run pnpm prepare:host with this name.');
    await mkdir(join(posterRoot, '.local', 'upstream'), { recursive: true });
    await assertManagedHostPath(posterRoot, destination);
    await run('git', ['clone', '--config', 'core.autocrlf=false', '--filter=blob:none', '--no-checkout', '--single-branch', manifest.repository, destination], { cwd: posterRoot, capture: true });
    await assertManagedHostPath(posterRoot, destination);
    await git(['checkout', '--detach', manifest.baseCommit]);
  }
  await assertManagedHostPath(posterRoot, destination);
  const canonicalDestination = await realpath(destination);
  if (await realpath((await git(['rev-parse', '--show-toplevel'])).output.trim()) !== canonicalDestination) throw new Error('Host destination is not the Git checkout root.');
  if (repositoryIdentity((await git(['remote', 'get-url', 'origin'])).output) !== manifest.repository) throw new Error('Existing Host has a different repository identity.');
  const head = (await git(['rev-parse', 'HEAD'])).output.trim();
  if (head !== manifest.baseCommit) throw new Error('Existing Host has a different base commit. Prepare a new named directory; no files were reset.');
  if ((await git(['diff', '--cached', '--quiet'], { allowFailure: true })).code !== 0) throw new Error('Existing Host has staged changes; no files were reset.');
  const changedPaths = async () => [...new Set((await git(['ls-files', '--modified', '--others', '--exclude-standard', '-z'])).output.split('\0').filter(Boolean))].sort();
  const expectedPaths = Object.keys(manifest.files).sort();
  /** @param {Record<string, string>} files */
  const verifyFiles = async files => {
    for (const [path, expected] of Object.entries(files)) {
      if (normalizedHash((await regularBytes(destination, path)).toString('utf8')) !== expected) throw new Error(`Prepared Host file differs from its manifest: ${path}. No files were reset.`);
    }
  };
  const changed = await changedPaths();
  if (changed.length === 0) {
    if (checkOnly) throw new Error('Local Host compatibility patches are missing.');
    for (const patch of manifest.patches) {
      await assertManagedHostPath(posterRoot, destination);
      const input = (await readFile(join(posterRoot, 'patches', patch.patch), 'utf8')).replaceAll('\r\n', '\n');
      if (normalizedHash(input) !== patch.patchSha256) throw new Error('Host patch changed during preparation.');
      await git(['apply', '--check', '--whitespace=error-all', '-'], { input });
      await git(['apply', '--whitespace=error-all', '-'], { input });
      await verifyFiles(patch.files);
    }
  } else if (changed.join('\0') !== expectedPaths.join('\0')) {
    throw new Error('Existing Host contains partial or unrelated changes. Prepare a new named directory; no files were reset.');
  }
  const verifyFinal = async () => {
    await assertManagedHostPath(posterRoot, destination);
    if ((await git(['rev-parse', 'HEAD'])).output.trim() !== head || (await git(['diff', '--cached', '--quiet'], { allowFailure: true })).code !== 0) throw new Error('Host Git state changed during preparation.');
    if ((await changedPaths()).join('\0') !== expectedPaths.join('\0')) throw new Error('Host final net changes must equal the manifest file union; cancelling a prior patch is unsupported.');
    await verifyFiles(manifest.files);
  };
  await verifyFinal();
  if (!checkOnly) {
    const pnpmEntrypoint = process.env.npm_execpath;
    if (!pnpmEntrypoint || !existsSync(pnpmEntrypoint)) throw new Error('Run this script with pnpm prepare:host.');
    /** @param {string[]} args */
    const pnpm = args => run(process.execPath, [pnpmEntrypoint, '--config.workspace-concurrency=1', ...args], { cwd: destination });
    // The pinned Host also contains development tools outside the local Portal
    // graph. Run only the native install scripts required by its build/runtime.
    await pnpm(['install', '--frozen-lockfile', '--ignore-scripts']);
    await pnpm(['rebuild', 'esbuild', 'workerd']);
    // Recursive run needs the explicit CLI option to cap concurrent builds.
    await pnpm(['--workspace-concurrency=1', '--filter', '@unidocs/admin-portal-webui...', '--filter', '@unidocs/tenant-portal-webui...', '--filter', '@unidocs/view-client...', 'build']);
    await run(process.execPath, ['packages/cloudflare-portal/scripts/build-ui-assets.mjs'], { cwd: destination });
    await pnpm(['--workspace-concurrency=1', '--filter', '@unicas/admin-webui...', 'build']);
    await run(process.execPath, ['unicas-packages/service-cloudflare/scripts/build-ui-assets.mjs'], { cwd: destination });
  }
  /** @type {Record<string, {bytes: number, sha256: string}>} */
  const generatedAssets = {};
  for (const path of generatedPaths) {
    const bytes = await regularBytes(destination, path);
    generatedAssets[path] = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  await verifyFinal();
  const reloaded = await loadHostManifest(posterRoot);
  if (JSON.stringify(reloaded) !== JSON.stringify(manifest)) throw new Error('Host manifest changed during preparation.');
  if (!checkOnly) {
    await assertReceiptTarget(receiptPath);
    const temporary = `${receiptPath}.${randomUUID()}.tmp`;
    const receiptBytes = JSON.stringify({
      repository: manifest.repository, baseCommit: head, destination: `.local/upstream/${name}`,
      patchSha256: manifest.legacyPatchSha256, managedPatchIdentity: manifest.managedPatchIdentity,
      generatedAssets, generatedIdentity: 'captured-after-build', preparedAt: new Date().toISOString(),
    }, null, 2) + '\n';
    const receiptFile = await open(temporary, 'wx');
    try {
      try { await receiptFile.writeFile(receiptBytes); } finally { await receiptFile.close(); }
      // Replacing a directory entry cannot follow a link introduced after the
      // target check, and a failed write cannot truncate an earlier receipt.
      await rename(temporary, receiptPath);
    } finally {
      try { await unlink(temporary); } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }
    }
  }
  return { destination, manifest, generatedAssets };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await prepareHost(root, process.argv.slice(2));
  console.log(`Pinned local Host ready: ${result.destination}`);
  console.log('Preparation is local; it does not deploy or register a remote environment.');
}
