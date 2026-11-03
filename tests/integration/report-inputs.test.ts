import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { GENERATED_REPORT_INPUT_PATHS, REPORT_INPUT_PATHS } from '../../scripts/report-catalogue.ts';
import { readReportInputs } from '../../scripts/report-loader.ts';
import { bindEvidenceFile } from '../../scripts/evidence-files.ts';
import { readM5BoundFile } from '../../scripts/m5-summary.ts';
import { readM6BoundFile } from '../../scripts/m6-summary.ts';
import type { EvidenceFile } from '../../scripts/verification-contract.ts';
import { identity } from '../core/report-fixtures.ts';

const directories: string[] = [];
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }); });
describe('report input identity recheck', () => {
  it('rejects a documentation change after the initial read, even when source code is unchanged', async () => {
    const root = await mkdtemp(join(tmpdir(), 'poster-report-inputs-')); directories.push(root);
    const descriptors: Record<string, EvidenceFile> = {};
    for (const path of [...REPORT_INPUT_PATHS, ...GENERATED_REPORT_INPUT_PATHS]) {
      await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), 'original');
      descriptors[path] = await bindEvidenceFile(root, path);
    }
    expect((await readReportInputs(root, descriptors)).size).toBe(Object.keys(descriptors).length);
    await writeFile(join(root, 'docs/optimization-plan.md'), 'modified');
    await expect(readReportInputs(root, descriptors)).rejects.toThrow();
  });
  it('rejects an incomplete inventory before trying to read files', async () => {
    await expect(readReportInputs('.', {})).rejects.toThrow('Report input inventory changed');
  });
  it.each(['M5', 'M6'] as const)('%s keeps its producer hash check when the slot callback supplies bytes', async milestone => {
    const path = milestone === 'M5' ? 'm5-print-export/evidence.json' : 'm6-merge/evidence.json';
    const bytes = Buffer.from('original'), changed = Buffer.from('modified'), manifest = { [path]: identity(bytes) };
    const read = milestone === 'M5' ? readM5BoundFile : readM6BoundFile;
    await expect(read('unread-root', path, manifest, async () => bytes)).resolves.toEqual(bytes);
    await expect(read('unread-root', path, manifest, async () => changed)).rejects.toThrow();
  });
});
