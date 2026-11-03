import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { assertCleanGit, assertGitUnchanged, captureGitState } from '../../scripts/verification-git.ts';
import { VerificationFixtures, type RegisterVerificationFixture } from './verification-fixture.ts';

const exec = promisify(execFile);
const fixtures = new VerificationFixtures(path => rm(path, { recursive: true, force: true }), () => {});
async function fixture(register: RegisterVerificationFixture) {
  const root = await mkdtemp(join(tmpdir(), 'poster-git-identity-')); register(root);
  const git = async (...args: string[]) => (await exec('git', [
    '-c', 'user.name=Poster verification test', '-c', 'user.email=poster-test@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${join(root, '.git', 'test-no-hooks')}`, ...args,
  ], { cwd: root, windowsHide: true })).stdout.trim();
  await git('init', '--quiet');
  await git('config', 'core.autocrlf', 'false');
  await writeFile(join(root, 'source.txt'), 'original\n');
  await writeFile(join(root, '.gitignore'), '.local/\n');
  await git('add', '.'); await git('commit', '--quiet', '-m', 'Initial fixture');
  return { root, git };
}
afterEach(context => fixtures.finish(context.task.id), 15_000);
afterAll(() => fixtures.finishAll(), 15_000);

// Match the existing real-Git integration suite's Windows subprocess budget.
describe('Formal verification Git identity', { timeout: 15_000 }, () => {
  it('accepts a committed checkout and leaves the index and source unchanged', context => fixtures.run(context.task.id, async register => {
    const { root } = await fixture(register), index = await readFile(join(root, '.git', 'index'));
    const start = await captureGitState(root); assertCleanGit(start);
    await expect(assertGitUnchanged(root, start)).resolves.toEqual(start);
    expect(await readFile(join(root, '.git', 'index'))).toEqual(index);
    expect(await readFile(join(root, 'source.txt'), 'utf8')).toBe('original\n');
  }));
  for (const kind of ['worktree', 'index', 'untracked'] as const) it(`rejects ${kind} source outside the committed snapshot`, context => fixtures.run(context.task.id, async register => {
    const { root, git } = await fixture(register);
    await writeFile(join(root, kind === 'untracked' ? 'new-source.ts' : 'source.txt'), 'changed\n');
    if (kind === 'index') await git('add', 'source.txt');
    const state = await captureGitState(root);
    expect(() => assertCleanGit(state)).toThrow('committed, clean');
  }));
  it('allows ignored local verification outputs', context => fixtures.run(context.task.id, async register => {
    const { root } = await fixture(register), start = await captureGitState(root);
    await mkdir(join(root, '.local')); await writeFile(join(root, '.local', 'result.json'), '{}');
    await expect(assertGitUnchanged(root, start)).resolves.toEqual(start);
  }));
  it('rejects a different commit even when its tree is identical', context => fixtures.run(context.task.id, async register => {
    const { root, git } = await fixture(register), start = await captureGitState(root);
    await git('commit', '--quiet', '--allow-empty', '-m', 'Same tree, different commit');
    const end = await captureGitState(root); expect(end.tree).toBe(start.tree); expect(end.head).not.toBe(start.head);
    await expect(assertGitUnchanged(root, start)).rejects.toThrow('Git state changed');
  }));
});
