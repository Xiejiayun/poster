import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import type { PosterRegistration } from '../../scripts/dev-local.ts';
import { runM6MergeChecks, M7_MERGE_CHECK_NAMES } from './m6-merge-e2e.ts';
import type { M7Input } from './m7-workflow.ts';
import { profileFor } from './browser-profiles.ts';

/** These additional checks have their own inventory. They do not add, replace,
 * or count toward any of the original 159 desktop business stages. */
export async function runM7MergeWorkflow(page: Page, registration: PosterRegistration, output: string, input: M7Input) {
  const completed: string[] = [];
  const profile = profileFor(page.context().browser()!);
  await runM6MergeChecks({ page, registration, output, m7Input: input,
    check: async (name, work) => { console.log(`[m7-merge] ${profile.engine}-${profile.name} ${name}`); await work(); completed.push(name); } });
  assert.deepEqual(completed, [...M7_MERGE_CHECK_NAMES]);
  const bytes = await readFile(join(output, 'm7-merge/evidence.json'));
  const evidence = JSON.parse(bytes.toString('utf8'));
  assert.equal(evidence.status, 'passed'); assert.equal(evidence.input, input);
  assert.deepEqual(evidence.checks.map((row: { name: string }) => row.name), completed);
  return { input, completed, evidence: { path: 'm7-merge/evidence.json', bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex') } };
}
