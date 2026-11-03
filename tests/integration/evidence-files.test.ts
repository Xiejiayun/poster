import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindEvidenceFile, evidenceReader, readBoundEvidence } from '../../scripts/evidence-files.ts';

const roots: string[] = [];
async function fixture() { const root = await mkdtemp(join(tmpdir(), 'poster-evidence-')); roots.push(root); return root; }
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
describe('Bound acceptance files', () => {
  it('retains a fixed identity when the caller later mutates its manifest', async () => {
    const root = await fixture(); await writeFile(join(root, '结果.json'), '{"ok":true}');
    const identity = await bindEvidenceFile(root, '结果.json'), manifest = { '结果.json': identity };
    const read = evidenceReader(root, manifest); identity.sha256 = 'f'.repeat(64);
    expect((await read('结果.json')).toString()).toBe('{"ok":true}');
    await expect(read('unbound.json')).rejects.toThrow('identity');
  });
  it('rejects a same-length substitution after binding', async () => {
    const root = await fixture(); await writeFile(join(root, 'a.json'), 'first');
    const identity = await bindEvidenceFile(root, 'a.json'); await writeFile(join(root, 'a.json'), 'other');
    await expect(readBoundEvidence(root, 'a.json', identity)).rejects.toThrow('Changed evidence');
  });
  it.each(['../outside.json', '/absolute.json', 'a\\b.json', 'a//b.json', './a.json', 'C:/a.json', 'a/../b.json', 'a\u0000.json', 'private/report.json', 'stack-firefox/report.json', 'trace.zip'])('rejects invalid or private path %s', async path => {
    const root = await fixture(); await expect(bindEvidenceFile(root, path)).rejects.toThrow();
  });
  it('rejects a directory junction even when the target is inside the evidence root', async () => {
    const root = await fixture(); await mkdir(join(root, 'real')); await writeFile(join(root, 'real', 'a.json'), '{}');
    await symlink(join(root, 'real'), join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(bindEvidenceFile(root, 'alias/a.json')).rejects.toThrow('ordinary');
  });
});
