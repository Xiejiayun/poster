import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { m5StagePdfFiles, m5Summary, readM5BoundFile } from '../../scripts/m5-summary.js';

const directories: string[] = [];
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }); });
describe('M5 report evidence binding', () => {
  it('accepts the exact file and rejects a same-length post-run substitution', async () => {
    const root = await mkdtemp(join(tmpdir(), 'poster-m5-report-')); directories.push(root);
    const path = 'm5-print-export/evidence.json', bytes = Buffer.from('{"passed":true}');
    await mkdir(join(root, 'e2e/m5-print-export'), { recursive: true }); await writeFile(join(root, 'e2e', path), bytes);
    const manifest = { [path]: { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } };
    expect(await readM5BoundFile(root, path, manifest)).toEqual(bytes);
    await writeFile(join(root, 'e2e', path), Buffer.from('{"passed":null}'));
    await expect(readM5BoundFile(root, path, manifest)).rejects.toThrow('M5 evidence changed');
  });
  it('requires an identity from the same run before reading a file', async () => {
    await expect(readM5BoundFile('.', 'm5-print-export/evidence.json', {})).rejects.toThrow('Missing M5 evidence identity');
  });
  it.each(['../evidence.json', 'm5-print-export/../report.json', 'm5-print-export/../../.env'])('rejects paths outside the named evidence suite: %s', async path => {
    await expect(readM5BoundFile('.', path, {})).rejects.toThrow('Invalid M5 evidence path');
  });
  it('refuses to describe M5 as passed when required Host stages are absent', async () => {
    await expect(m5Summary('.', [], {}, String, String)).rejects.toThrow('M5 stages incomplete or duplicated');
  });
  it.each([['m5-print-export', 0], ['m5-pdf-rpc', 0], ['m5-pdf-rpc', 2], ['m5-pdf-batches', 0]] as const)('rejects missing actual PDF records from successful %s stage %d', (suite, index) => {
    expect(() => m5StagePdfFiles(suite, index, { counts: { imageResources: 0 }, rendering: { meanRgbDelta: 0 }, response: { status: 'fulfilled' } })).toThrow('M5 stage PDF output records missing');
  });
  it('rejects an unexpected file in a zero-download stage', () => {
    expect(() => m5StagePdfFiles('m5-pdf-rpc', 1, { file: 'unexpected.pdf', sha256: 'a' })).toThrow('M5 stage PDF output records missing or unexpected');
  });
});
