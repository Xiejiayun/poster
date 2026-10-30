import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { GitState } from './verification-contract.ts';

const exec = promisify(execFile);
export async function captureGitState(root: string): Promise<GitState> {
  const git = async (...args: string[]) => (await exec('git', ['--no-optional-locks', ...args], { cwd: root, windowsHide: true })).stdout.trim();
  const head = await git('rev-parse', 'HEAD');
  // write-tree takes the index lock; finish it before starting other Git reads.
  const indexTree = await git('write-tree');
  const results = await Promise.allSettled([
    git('rev-parse', 'HEAD^{tree}'), git('status', '--porcelain=v1', '--untracked-files=normal'),
  ]);
  const failed = results.find(result => result.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
  const [tree, status] = results.map(result => (result as PromiseFulfilledResult<string>).value);
  assert.equal(await git('rev-parse', 'HEAD'), head, 'Git HEAD changed while recording verification identity');
  return { head, tree, indexTree, trackedClean: status === '' };
}
export function assertCleanGit(state: GitState): void {
  assert(state.trackedClean && /^[a-f0-9]{40,64}$/.test(state.head) && /^[a-f0-9]{40,64}$/.test(state.tree),
    'Formal verification requires a committed, clean working tree');
  assert.equal(state.indexTree, state.tree, 'Verification index differs from the committed tree');
}
export async function assertGitUnchanged(root: string, start: GitState): Promise<GitState> {
  assertCleanGit(start);
  const end = await captureGitState(root); assertCleanGit(end);
  assert.deepEqual(end, start, 'Git state changed during verification'); return end;
}
