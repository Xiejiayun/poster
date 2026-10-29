import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** Include the independent parser's rejection/geometry tests in pnpm verify. */
describe('independent PDF inspector', () => {
  it('passes its Python structural, decoding and geometry regression suite', async () => {
    const { stderr } = await promisify(execFile)(process.env.POSTER_PYTHON || 'python', [
      '-B', '-m', 'unittest', 'discover', '-s', fileURLToPath(new URL('.', import.meta.url)), '-p', 'test_*.py',
    ], { windowsHide: true, encoding: 'utf8', timeout: 60_000, maxBuffer: 1024 * 1024 });
    expect(stderr).toMatch(/Ran [1-9]\d* tests? in [\d.]+s/);
    expect(stderr.trimEnd()).toMatch(/\nOK$/);
  }, 65_000);
});
