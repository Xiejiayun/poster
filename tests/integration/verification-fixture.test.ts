import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { VerificationFixtures } from './verification-fixture.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function deadline(work: Promise<unknown>, message: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), 10); })]);
  } finally { clearTimeout(timer); }
}

it('drains a body after both outer deadlines before removing late fixtures or releasing the next test', async () => {
  const root = await mkdtemp(join(tmpdir(), 'poster-verification-lifecycle-'));
  const proceed = deferred(), started = deferred(), events: string[] = [];
  let environment = 'initial';
  const fixtures = new VerificationFixtures(async path => { events.push('remove'); await rm(path, { recursive: true }); }, () => {
    events.push('restore'); environment = 'initial';
  });
  const body = fixtures.run('timed-out', async register => {
    environment = 'owned'; started.resolve();
    await proceed.promise;
    // Setup can return after Vitest has already entered afterEach.
    const late = join(root, 'late');
    await mkdir(late); register(late);
    environment = 'late-owned';
    await writeFile(join(late, 'marker'), 'completed before cleanup');
    expect(await readFile(join(late, 'marker'), 'utf8')).toBe('completed before cleanup');
    events.push('body-complete');
  });
  try {
    await started.promise;
    await expect(deadline(body, 'test timeout')).rejects.toThrow('test timeout');
    const cleanup = fixtures.finish('timed-out');
    await expect(deadline(cleanup, 'afterEach timeout')).rejects.toThrow('afterEach timeout');
    expect(events).toEqual([]); expect(environment).toBe('owned');
    let nextBodyRan = false;
    expect(() => fixtures.run('blocked', async () => { nextBodyRan = true; })).toThrow('no new test work');
    await fixtures.finish('blocked');
    expect(nextBodyRan).toBe(false); expect(environment).toBe('owned');
    proceed.resolve(); await body; await cleanup;
    expect(events).toEqual(['body-complete', 'remove', 'restore']);
    expect(environment).toBe('initial');
    await expect(stat(join(root, 'late'))).rejects.toMatchObject({ code: 'ENOENT' });
    await fixtures.run('next', async () => { nextBodyRan = true; });
    await fixtures.finish('next'); await fixtures.finishAll();
    expect(nextBodyRan).toBe(true);
  } finally {
    proceed.resolve();
    await Promise.allSettled([body, fixtures.finishAll()]);
    await rm(root, { recursive: true, force: true });
  }
});

it('preserves a late body failure and multiple cleanup errors while still deleting other fixtures and restoring env', async () => {
  const root = await mkdtemp(join(tmpdir(), 'poster-verification-cleanup-'));
  const paths = ['first', 'second', 'third'].map(name => join(root, name));
  for (const path of paths) await mkdir(path);
  const primary = new Error('late body failure'), first = new Error('first removal failed'), third = new Error('third removal failed');
  const proceed = deferred(), attempts: string[] = [];
  let restores = 0;
  const fixtures = new VerificationFixtures(async path => {
    attempts.push(path);
    if (path === paths[0]) throw first;
    if (path === paths[2]) throw third;
    await rm(path, { recursive: true });
  }, () => { restores++; });
  const body = fixtures.run('failed', async register => {
    for (const path of paths) register(path);
    await proceed.promise;
    throw primary;
  });
  try {
    await expect(deadline(body, 'test timeout')).rejects.toThrow('test timeout');
    const cleanup = fixtures.finish('failed');
    const observed = cleanup.then(() => { throw new Error('Expected fixture cleanup to fail'); }, error => error as AggregateError);
    proceed.resolve();
    await expect(body).rejects.toBe(primary);
    expect((await observed).errors).toEqual([primary, first, third]);
    expect(attempts).toEqual(paths); expect(restores).toBe(1);
    await expect(stat(paths[1])).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await stat(paths[0])).isDirectory()).toBe(true);
    expect((await stat(paths[2])).isDirectory()).toBe(true);
    expect(fixtures.finish('failed')).toBe(cleanup);
    expect(() => fixtures.run('blocked', async () => {})).toThrow('no new test work');
    await fixtures.finish('blocked'); expect(restores).toBe(1);
    // A consumed afterEach error must still fail final file-level teardown.
    await expect(fixtures.finishAll()).rejects.toMatchObject({ errors: [primary, first, third] });
    expect(attempts).toEqual(paths); expect(restores).toBe(1);
  } finally {
    proceed.resolve();
    await Promise.allSettled([body, fixtures.finishAll()]);
    await rm(root, { recursive: true, force: true });
  }
});

it('retains failed environment restoration and does not let a blocked test restore another scope', async () => {
  const failure = new Error('environment restore failed');
  let restores = 0, nextBodyRan = false;
  const fixtures = new VerificationFixtures(async () => {}, () => { restores++; throw failure; });
  await fixtures.run('first', async () => {});
  await expect(fixtures.finish('first')).rejects.toMatchObject({ errors: [failure] });
  expect(() => fixtures.run('blocked', async () => { nextBodyRan = true; })).toThrow('no new test work');
  await fixtures.finish('blocked');
  expect(nextBodyRan).toBe(false); expect(restores).toBe(1);
  await expect(fixtures.finishAll()).rejects.toMatchObject({ errors: [failure] });
});
