import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { Engine } from './browser-profiles.ts';

export interface NetworkLogEvidence {
  mode: 'chromium-netlog-default';
  file: { name: 'chromium-netlog.json'; bytes: number; sha256: string };
}

/** Only the E2E owner reads this opt-in. Performance and ordinary launchers do not. */
export function networkLogEnabled(engine: Engine, flag: string | undefined): boolean {
  assert(flag === undefined || flag === '0' || flag === '1', 'POSTER_E2E_NETWORK_DIAGNOSTICS must be 0 or 1');
  return engine === 'chromium' && flag === '1';
}

/** NetLog covers every browser context. Raw URLs and headers remain private;
 * only the mode and file identity may enter the ordinary E2E record. */
export async function prepareNetworkLog(root: string, privateDirectory: string) {
  const canonicalRoot = await realpath(root), canonicalLocal = await realpath(join(root, '.local'));
  assert.equal(relative(canonicalRoot, canonicalLocal), '.local', 'Network diagnostics require a real ignored local directory');
  const directory = resolve(privateDirectory), canonicalDirectory = await realpath(directory);
  const child = relative(canonicalLocal, canonicalDirectory);
  assert(child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child), 'Network diagnostics must remain inside .local');
  const path = join(directory, 'chromium-netlog.json');
  // Reserve a new file without overwriting an earlier run's evidence.
  await (await open(path, 'wx', 0o600)).close();
  return {
    path,
    async finish(): Promise<NetworkLogEvidence> {
      assert.equal(await realpath(directory), canonicalDirectory, 'Network diagnostics directory changed');
      const entry = await lstat(path);
      assert(entry.isFile() && !entry.isSymbolicLink(), 'Network diagnostics must be an ordinary file');
      const file = await open(path, 'r');
      try {
        const before = await file.stat(), hash = createHash('sha256'), decoder = new StringDecoder('utf8'); let bytes = 0, json = '';
        for await (const chunk of file.createReadStream({ autoClose: false })) { bytes += chunk.length; hash.update(chunk); json += decoder.write(chunk); }
        json += decoder.end();
        const after = await file.stat();
        assert(bytes > 0 && bytes === before.size && bytes === after.size && before.mtimeMs === after.mtimeMs, 'Network log is empty or changed after browser shutdown');
        // A crashed browser can leave stable, nonempty but truncated output.
        // Do not leak JSON parse excerpts, which may contain private requests.
        let parsed: unknown;
        try { parsed = JSON.parse(json); } catch { throw new Error('Network log is not complete JSON'); }
        assert(parsed && typeof parsed === 'object' && 'constants' in parsed && parsed.constants && typeof parsed.constants === 'object'
          && !Array.isArray(parsed.constants) && 'events' in parsed && Array.isArray(parsed.events) && parsed.events.length > 0,
        'Network log is missing constants or events');
        assert.equal(await realpath(directory), canonicalDirectory, 'Network diagnostics directory changed');
        return { mode: 'chromium-netlog-default', file: { name: 'chromium-netlog.json', bytes, sha256: hash.digest('hex') } };
      } finally { await file.close(); }
    },
  };
}
