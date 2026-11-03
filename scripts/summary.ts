import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verificationDirectory } from './verify.ts';
import { loadReportEvidence } from './report-loader.ts';
import { collectReportArtifacts, projectPublicReport } from './report-public.ts';
import { renderPortableReport } from './report-render.ts';

/** Candidate rendering is reusable and performs no I/O when this module imports. */
export async function writeSummary(root: string, directory: string): Promise<string> {
  const evidence = await loadReportEvidence(root, directory);
  const report = projectPublicReport(evidence);
  const artifacts = await collectReportArtifacts(evidence, report);
  const rendered = renderPortableReport(report, artifacts);
  await evidence.assertUnchanged();
  const target = join(directory, 'summary.html');
  await writeFile(target, rendered.html, 'utf8');
  return target;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(import.meta.dirname, '..');
  console.log(await writeSummary(root, verificationDirectory(root)));
}
