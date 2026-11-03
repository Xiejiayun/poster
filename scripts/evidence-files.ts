import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { EvidenceFile, EvidenceManifest, FileIdentity, ReadArtifact } from './verification-contract.ts';

export const evidenceHash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const privateEvidence = /(?:^|\/)(?:stack(?:-[^/]*)?|[^/]*private[^/]*|[^/]*trace[^/]*|failure[^/]*)(?:\/|$)/i;

async function ordinaryEvidence(directory: string, path: string): Promise<Buffer> {
  assert(typeof path === 'string' && !/[\\:\u0000-\u001f\u007f-\u009f]/u.test(path)
    && !path.split('/').some(part => !part || part === '.' || part === '..'), 'Invalid evidence path');
  assert(!privateEvidence.test(path), 'Private diagnostics cannot be bound as acceptance artifacts');
  const root = resolve(directory), rootStat = await lstat(root);
  assert(rootStat.isDirectory() && !rootStat.isSymbolicLink(), 'Evidence root must be an ordinary directory');
  const parts = path.split('/'); let file = root;
  for (const [index, part] of parts.entries()) {
    file = join(file, part); const stat = await lstat(file);
    assert(!stat.isSymbolicLink() && (index < parts.length - 1 ? stat.isDirectory() : stat.isFile()),
      'Evidence requires ordinary files and directories within its root');
  }
  const within = relative(await realpath(root), await realpath(file));
  assert(within && within !== '..' && !within.startsWith(`..${sep}`) && !isAbsolute(within));
  // Canonical names also catch ordinary NTFS 8.3 aliases for private segments.
  assert(!privateEvidence.test(within.split(sep).join('/')), 'Private diagnostics cannot be bound as acceptance artifacts');
  return readFile(file);
}

export async function readBoundEvidence(directory: string, path: string, expected: FileIdentity): Promise<Buffer> {
  assert(expected && Number.isSafeInteger(expected.bytes) && expected.bytes > 0 && /^[a-f0-9]{64}$/.test(expected.sha256),
    'Missing evidence identity');
  const bytes = await ordinaryEvidence(directory, path);
  assert.equal(bytes.length, expected.bytes, `Changed evidence length: ${path}`);
  assert.equal(evidenceHash(bytes), expected.sha256, `Changed evidence: ${path}`);
  return bytes;
}

/** Called by the owner after writing and closing an artifact, not by the packager. */
export async function bindEvidenceFile(directory: string, path: string): Promise<EvidenceFile> {
  const bytes = await ordinaryEvidence(directory, path);
  assert(bytes.length > 0, 'Acceptance evidence cannot be empty');
  return { path, bytes: bytes.length, sha256: evidenceHash(bytes) };
}
export function evidenceReader(directory: string, manifest: EvidenceManifest): ReadArtifact {
  // Copy identities so a caller cannot change the manifest after creating its reader.
  const identities = Object.fromEntries(Object.entries(manifest).map(([path, value]) => [path, { ...value }]));
  return path => readBoundEvidence(directory, path, identities[path]);
}
export const readEvidenceFile = (directory: string, file: EvidenceFile) => readBoundEvidence(directory, file.path, file);
