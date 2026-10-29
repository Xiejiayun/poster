import { afterEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditViewGraph } from '../../scripts/audit-view-graph.ts';

const directories: string[] = [];
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }); });
async function graph(mode: 'lazy' | 'shared-leak' | 'missing') {
  const directory = await mkdtemp(join(tmpdir(), 'poster-view-graph-')); directories.push(directory);
  const source = join(directory, 'packages/view-poster/src'); await mkdir(source, { recursive: true });
  const parts = ['pdf-render', 'pdf-raster-region', 'pdf-photo', 'pdf-writer'];
  for (const [index, name] of parts.entries()) await writeFile(join(source, `${name}.ts`), `export const value = ${index + 10};`);
  await writeFile(join(source, 'pdf-download-plan.ts'), (mode === 'missing' ? parts.slice(0, -1) : parts)
    .map((name, index) => `import { value as v${index} } from './${name}.ts'; console.log(v${index});`).join('\n'));
  await writeFile(join(source, 'interactive.ts'), `document.onclick = () => import('./pdf-download-plan.ts');`);
  await writeFile(join(source, 'thumbnail.ts'), mode === 'shared-leak'
    ? `import { value } from './pdf-writer.ts'; console.log(value);` : `console.log('thumbnail');`);
  const result = await build({ absWorkingDir: directory, entryPoints: ['interactive', 'thumbnail'].map(name => `packages/view-poster/src/${name}.ts`),
    outdir: 'artifacts/view', platform: 'browser', format: 'esm', splitting: true, bundle: true, write: false, metafile: true });
  return result.metafile;
}
describe('actual emitted View dependency graph', () => {
  it('records reachable lazy PDF code without putting it into startup', async () => {
    const report = auditViewGraph(await graph('lazy'));
    expect(report.pdf.files).toHaveLength(1);
    expect(report.pdf.sources).toHaveLength(5);
    expect(report.initial.interactive.files).not.toContain(report.pdf.files[0]);
    expect(report.outputs.some(output => output.imports.some(edge => edge.kind === 'dynamic-import'))).toBe(true);
  });
  it('rejects a PDF module that leaks through a shared chunk into thumbnail startup', async () => {
    const metadata = await graph('shared-leak');
    expect(() => auditViewGraph(metadata)).toThrow(/PDF implementation leaked.*pdf-writer/);
  });
  it('rejects an implementation absent from the actual reachable export closure', async () => {
    const metadata = await graph('missing');
    expect(() => auditViewGraph(metadata)).toThrow(/not reachable.*pdf-writer/);
  });
});
