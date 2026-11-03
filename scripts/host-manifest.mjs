import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

/** @param {string} text */
export const normalizedHash = text => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');

/** Git remotes may carry userinfo. Return only a public repository identity.
 * @param {unknown} value */
export function repositoryIdentity(value) {
  if (typeof value !== 'string') throw new Error('UniDocs Host has an unsupported repository identity.');
  const scp = /^git@([^:]+):(.+)$/.exec(value.trim());
  let url;
  try { url = new URL(scp ? `ssh://${scp[1]}/${scp[2]}` : value.trim()); }
  catch { throw new Error('UniDocs Host has an unsupported repository identity.'); }
  if (!['https:', 'ssh:'].includes(url.protocol) || url.search || url.hash || url.port) throw new Error('UniDocs Host has an unsupported repository identity.');
  const path = url.pathname.replace(/\.git\/?$/, '').replace(/\/$/, '');
  if (!/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(path)) throw new Error('UniDocs Host has an unsupported repository identity.');
  return `https://${url.hostname.toLowerCase()}${path.toLowerCase()}.git`;
}

/** @param {unknown} value @returns {value is Record<string, any>} */
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
/** @param {unknown} value @returns {value is string} */
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
/** @param {unknown} path @returns {path is string} */
const safePath = path => typeof path === 'string' && path.length > 0 && !path.includes('\\')
  && !isAbsolute(path) && path.split('/').every(part => /^[A-Za-z0-9_.@+-]+$/.test(part)
    && !['.', '..', '.git'].includes(part.toLowerCase()) && !/[. ]$/.test(part)
    && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part));

/** @param {unknown} value @param {boolean} allowEmpty @returns {Record<string, string>} */
function fileMap(value, allowEmpty) {
  if (!object(value) || !allowEmpty && Object.keys(value).length === 0) throw new Error('Host patch requires result file hashes.');
  /** @type {Record<string, string>} */
  const files = {};
  const paths = new Set();
  for (const [path, digest] of Object.entries(value)) {
    if (!safePath(path) || !hash(digest) || ['__proto__', 'constructor', 'prototype'].includes(path)) {
      throw new Error('Host manifest contains an unsafe path or invalid file digest.');
    }
    if (paths.has(path.toLowerCase())) throw new Error('Host manifest contains case-colliding file paths.');
    paths.add(path.toLowerCase());
    files[path] = digest;
  }
  return files;
}

/** Read and verify an ordered patch contract without touching any Host tree.
 * @param {string} posterRoot
 * @returns {Promise<import('./host-manifest.d.mts').HostManifest>} */
export async function loadHostManifest(posterRoot) {
  const directory = join(posterRoot, 'patches');
  const canonicalRoot = await realpath(posterRoot), directoryInfo = await lstat(directory);
  const canonicalDirectory = await realpath(directory), directoryPath = relative(canonicalRoot, canonicalDirectory);
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink() || directoryPath !== 'patches') {
    throw new Error('Host patches directory must be a regular directory inside the project.');
  }
  const manifestPath = join(directory, 'unidocs-host.json'), manifestInfo = await lstat(manifestPath);
  if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()
    || relative(canonicalDirectory, await realpath(manifestPath)) !== 'unidocs-host.json') {
    throw new Error('Host manifest must be a regular file inside patches.');
  }
  const input = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!object(input) || !/^[a-f0-9]{40,64}$/.test(input.baseCommit ?? '')) throw new Error('Invalid Host base commit.');
  const repository = repositoryIdentity(input.repository);
  // Checked-in configuration must not contain credentials, even though Git
  // identity comparison deliberately redacts userinfo from actual remotes.
  if (!input.repository.startsWith('git@')) {
    const url = new URL(input.repository);
    if (url.username || url.password) throw new Error('Host manifest must use a public repository URL.');
  }
  const legacy = input.version === undefined || input.version === 1;
  if (!legacy && input.version !== 2) throw new Error('Unsupported Host manifest version.');
  if (legacy && input.patches !== undefined || !legacy && (input.patch !== undefined || input.patchSha256 !== undefined || input.files !== undefined)) {
    throw new Error('Host manifest mixes single and ordered patch contracts.');
  }
  const entries = legacy ? [{ patch: input.patch, patchSha256: input.patchSha256, files: input.files }] : input.patches;
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('Host manifest requires at least one patch.');
  const names = new Set(), canonicalPaths = new Map();
  /** @type {import('./host-manifest.d.mts').HostPatch[]} */
  const patches = [];
  /** @type {Record<string, string>} */
  const files = {};
  for (const entry of entries) {
    if (!object(entry) || typeof entry.patch !== 'string' || !/^[a-z0-9][a-z0-9._-]*\.patch$/.test(entry.patch)
      || !safePath(entry.patch) || names.has(entry.patch.toLowerCase()) || !hash(entry.patchSha256)) {
      throw new Error('Host manifest contains an invalid or duplicate patch.');
    }
    names.add(entry.patch.toLowerCase());
    const path = join(directory, entry.patch), info = await lstat(path);
    const canonical = relative(canonicalDirectory, await realpath(path));
    if (!info.isFile() || info.isSymbolicLink() || !canonical || canonical === '..'
      || canonical.startsWith(`..${sep}`) || isAbsolute(canonical)) throw new Error('Host patch must be a regular file inside patches.');
    if (normalizedHash(await readFile(path, 'utf8')) !== entry.patchSha256) throw new Error('Host patch bytes do not match the manifest.');
    const result = { patch: entry.patch, patchSha256: entry.patchSha256, files: fileMap(entry.files, legacy) };
    for (const path of Object.keys(result.files)) {
      const previous = canonicalPaths.get(path.toLowerCase());
      if (previous !== undefined && previous !== path) throw new Error('Host manifest contains case-colliding file paths.');
      canonicalPaths.set(path.toLowerCase(), path);
    }
    patches.push(result); Object.assign(files, result.files);
  }
  const identities = patches.map(({ patch, patchSha256 }) => ({ patch, patchSha256 }));
  /** @type {import('./host-manifest.d.mts').ManagedPatchIdentity} */
  const managedPatchIdentity = legacy ? { kind: 'single', sha256: patches[0].patchSha256 }
    : { kind: 'ordered', sha256: createHash('sha256').update(JSON.stringify({ format: 'poster-host-patches', version: 1, patches: identities })).digest('hex'), patches: identities };
  return { repository, baseCommit: input.baseCommit, patches, files, managedPatchIdentity,
    legacyPatchSha256: legacy ? patches[0].patchSha256 : null };
}
