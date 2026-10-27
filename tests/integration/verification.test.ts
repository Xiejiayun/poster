import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSourcesUnchanged, fingerprintSources } from '../../scripts/verify.ts';

const fixtures: string[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await rm(fixture, { recursive: true, force: true });
});

async function checkoutFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'poster-verification-'));
  fixtures.push(root);
  for (const name of ['packages', 'scripts', 'tests', 'patches']) await mkdir(join(root, name));
  await writeFile(join(root, 'package.json'), '{"name":"poster-verification-fixture"}\n');
  await writeFile(join(root, 'patches', 'sdk.patch'), 'original SDK compatibility patch\n');
  return root;
}

describe('verification after independent SDK migration', () => {
  it.each(['edit', 'add', 'remove'] as const)('rejects previous evidence after a patch %s', async mutation => {
    const root = await checkoutFixture();
    const verified = await fingerprintSources(root);
    await expect(assertSourcesUnchanged(root, verified)).resolves.toBeUndefined();
    if (mutation === 'edit') await writeFile(join(root, 'patches', 'sdk.patch'), 'modified SDK compatibility patch\n');
    if (mutation === 'add') await writeFile(join(root, 'patches', 'host.patch'), 'new Host compatibility patch\n');
    if (mutation === 'remove') await rm(join(root, 'patches', 'sdk.patch'));
    await expect(assertSourcesUnchanged(root, verified)).rejects.toThrow('changed during or after verification');
  });

  it('keeps new local evidence and generated output out of the source fingerprint', async () => {
    const root = await checkoutFixture();
    const verified = await fingerprintSources(root);
    await mkdir(join(root, '.local'));
    await writeFile(join(root, '.local', 'verification.json'), '{"status":"running"}\n');
    await mkdir(join(root, 'packages', 'fixture', 'dist'), { recursive: true });
    await writeFile(join(root, 'packages', 'fixture', 'dist', 'index.js'), 'export const generated = true;\n');
    await expect(assertSourcesUnchanged(root, verified)).resolves.toBeUndefined();
  });
});
