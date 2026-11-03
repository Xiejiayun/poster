import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserProfile, contextOptions, launchProfile } from '../e2e/browser-profiles.ts';
import { networkLogEnabled, prepareNetworkLog } from '../e2e/network-log.ts';
import type { VerificationEnvironment } from '../../scripts/provenance.ts';

const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'poster-netlog-')); roots.push(root);
  const directory = join(root, '.local', 'run-private'); await mkdir(directory, { recursive: true });
  return { root, directory };
}
afterEach(async () => { vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

describe('private E2E network diagnostics', () => {
  it('is disabled by default and enables only Chromium with an explicit valid flag', () => {
    for (const engine of ['chromium', 'firefox', 'webkit'] as const) {
      expect(networkLogEnabled(engine, undefined)).toBe(false); expect(networkLogEnabled(engine, '0')).toBe(false);
      expect(networkLogEnabled(engine, '1')).toBe(engine === 'chromium');
      expect(() => networkLogEnabled(engine, 'true')).toThrow('must be 0 or 1');
    }
  });
  it('reserves evidence without overwriting and refuses empty or missing output', async () => {
    const { root, directory } = await fixture(), log = await prepareNetworkLog(root, directory);
    await expect(prepareNetworkLog(root, directory)).rejects.toThrow();
    await expect(log.finish()).rejects.toThrow('empty or changed');
    const bytes = Buffer.from('{"constants":{},"events":[{"type":1}]}'); await writeFile(log.path, bytes);
    expect(await log.finish()).toEqual({ mode: 'chromium-netlog-default', file: { name: 'chromium-netlog.json', bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex') } });
    await rm(log.path); await expect(log.finish()).rejects.toThrow();
  });
  it.each(['{', 'private request text', '{"constants":{},"events":[', '{}', '{"constants":{},"events":[]}'])('refuses truncated or invalid nonempty evidence %j', async value => {
    const { root, directory } = await fixture(), log = await prepareNetworkLog(root, directory); await writeFile(log.path, value);
    await expect(log.finish()).rejects.toThrow(/Network log (is not complete JSON|is missing constants or events)/);
  });
  it('rejects an outside directory and a junction escaping the private root', async () => {
    const { root, directory } = await fixture(), outside = join(root, 'outside'); await mkdir(outside);
    await expect(prepareNetworkLog(root, outside)).rejects.toThrow('inside .local');
    const alias = join(root, '.local', 'escape'); await symlink(outside, alias, 'junction');
    await expect(prepareNetworkLog(root, alias)).rejects.toThrow('inside .local');
    const log = await prepareNetworkLog(root, directory); await rm(log.path); await symlink(outside, log.path, 'junction');
    await expect(log.finish()).rejects.toThrow('ordinary file');
  });
  it('captures real requests from two contexts and finalizes only after local Chromium closes', async () => {
    vi.stubEnv('POSTER_CHROMIUM_ENDPOINT', '');
    const { root, directory } = await fixture(), log = await prepareNetworkLog(root, directory);
    const server = createServer((_request, response) => { response.setHeader('content-type', 'text/html'); response.end('<title>NetLog fixture</title>'); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    const fingerprint = { sha256: 'a'.repeat(64), fileCount: 1 };
    const environment: VerificationEnvironment = {
      host: { repository: 'https://example.test/host.git', head: 'a'.repeat(40), source: fingerprint, changes: fingerprint, generatedAssets: fingerprint, managedPatchSha256: null },
      runtime: { nodeVersion: process.version, pnpmVersion: '11.25.0', playwrightVersion: '1.63.0', platform: process.platform, arch: process.arch },
    };
    try {
      const browser = await launchProfile(browserProfile(), environment, undefined, { netLogPath: log.path });
      try {
        for (const name of ['first-context', 'fresh-context']) {
          const context = await browser.newContext(contextOptions(browser));
          try { const page = await context.newPage(); await page.goto(`http://127.0.0.1:${address.port}/${name}`); expect(await page.title()).toBe('NetLog fixture'); }
          finally { await context.close(); }
        }
      } finally { await browser.close(); }
      const evidence = await log.finish(), bytes = await readFile(log.path), parsed = JSON.parse(bytes.toString('utf8'));
      expect(evidence.file.bytes).toBe(bytes.length); expect(parsed.events.length).toBeGreaterThan(0);
      const urls = parsed.events.flatMap((event: { params?: { url?: string } }) => event.params?.url ?? []);
      for (const name of ['first-context', 'fresh-context']) expect(urls).toContain(`http://127.0.0.1:${address.port}/${name}`);
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  }, 30000);
});
