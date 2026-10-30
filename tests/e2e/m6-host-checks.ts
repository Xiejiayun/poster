import { browserProvenance } from './browser-profiles.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { build } from 'esbuild';
import type { Browser, BrowserContext } from 'playwright';
import {
  assertHostUnchanged, assertRuntimeUnchanged, captureRuntimeIdentity, fingerprintHost,
  type BrowserProvenance, type VerificationEnvironment,
} from '../../scripts/provenance.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const HARNESS = 'packages/tenant-portal-webui/tests/recovery-browser-harness.ts';
const CLIENT_ERRORS = 'packages/tenant-portal-client/src/errors.ts';
const ORIGIN = 'http://127.0.0.1';
const DOCUMENT_URL = `${ORIGIN}/__poster_m6_host_checks__/`;
const SCRIPT_URL = `${DOCUMENT_URL}harness.js`;
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 4000);

export interface M6HostChecksOptions {
  /** Existing browser instance; this helper does not launch or close it. */
  browser: Browser;
  /** Explicit, already prepared checkout. No default authoring path is used. */
  hostRoot: string;
  /** The normal E2E output directory; artifacts go into m6-host-checks/. */
  output: string;
  identity?: VerificationEnvironment;
  /** Maximum execution time for one case, default 60 seconds. */
  timeoutMs?: number;
}
export interface M6HostCheckResult {
  name: string;
  passed: boolean;
  milliseconds: number;
  errors: string[];
}
export interface M6HostChecksEvidence {
  schemaVersion: 1;
  status: 'running' | 'passed' | 'failed';
  passed: boolean;
  startedAt: string;
  durationMs: number;
  mechanism: string;
  fullHostE2e: false;
  provenance?: BrowserProvenance;
  harness?: { path: string; bytes: number; sha256: string };
  bundle?: { path: string; bytes: number; sha256: string };
  native?: { secureContext: boolean; indexedDB: boolean; webLocks: boolean; cryptoDigest: boolean };
  caseNames: string[];
  checks: M6HostCheckResult[];
  errors: string[];
}
type HarnessGlobal = typeof globalThis & { recoveryBrowserCases?: Record<string, () => Promise<void>> };

async function sourceFile(root: string, path: string): Promise<{ path: string; bytes: Buffer }> {
  const file = resolve(root, path), info = await lstat(file), actual = await realpath(file), within = relative(root, actual);
  assert(info.isFile() && !info.isSymbolicLink() && within && within !== '..' && !within.startsWith(`..${sep}`) && !isAbsolute(within), 'Host harness inputs must be regular files inside the prepared checkout');
  return { path: actual, bytes: await readFile(file) };
}

/** Execute the prepared Host's current fault cases against native browser
 * storage/locks. Platform methods are the harness's explicit fixtures, and the
 * CAS adapter below is a deterministic fixture with its existing pause hook.
 * No product endpoint, server, credentials or opaque-origin View is involved.
 * Case failures are returned and persisted; setup/provenance failures persist
 * a failed report and throw so callers cannot accidentally accept partial runs.
 */
export async function runM6HostChecks(options: M6HostChecksOptions): Promise<M6HostChecksEvidence> {
  const started = Date.now(), directory = join(resolve(options.output), 'm6-host-checks');
  await mkdir(directory, { recursive: true });
  const evidence: M6HostChecksEvidence = {
    schemaVersion: 1, status: 'running', passed: false, startedAt: new Date(started).toISOString(), durationMs: 0,
    mechanism: 'Prepared Host recovery source and dynamically exported fault cases, bundled in memory and loaded by Playwright loopback route fulfillment. Each case uses a fresh cookie-free browser context with native IndexedDB, Web Locks and Web Crypto. Platform responses and CAS uploads are explicit deterministic fixtures; no real Platform/CAS service or full Host UI is exercised.',
    fullHostE2e: false, caseNames: [], checks: [], errors: [],
  };
  const report = async () => {
    evidence.durationMs = Date.now() - started;
    await writeFile(join(directory, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
  };
  await report();
  try {
    assert(isAbsolute(options.hostRoot), 'M6 Host checks require an explicit absolute prepared Host root');
    assert(['chromium', 'firefox', 'webkit'].includes(options.browser.browserType().name()), 'Unknown native browser engine');
    const timeoutMs = options.timeoutMs ?? 60_000;
    assert(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 60_000, 'M6 per-case timeout must be between 1 and 60000 ms');
    const hostRoot = await realpath(options.hostRoot);
    const host = await fingerprintHost(ROOT, hostRoot), runtime = await captureRuntimeIdentity(ROOT);
    if (options.identity) {
      assert.deepEqual(host, options.identity.host, 'M6 checks must use the same prepared Host as this E2E run');
      assert.deepEqual(runtime, options.identity.runtime, 'M6 checks must use the same runtime as this E2E run');
    }
    evidence.provenance = browserProvenance(options.browser, { host, runtime });
    const harness = await sourceFile(hostRoot, HARNESS), clientErrors = await sourceFile(hostRoot, CLIENT_ERRORS);
    evidence.harness = { path: HARNESS, bytes: harness.bytes.length, sha256: hash(harness.bytes) };
    const bundled = await build({
      absWorkingDir: hostRoot, entryPoints: [harness.path], bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent',
      plugins: [{ name: 'explicit-m6-cas-fixture', setup(builder) {
        builder.onResolve({ filter: /^@unidocs\/tenant-portal-client$/ }, () => ({ path: 'tenant-client', namespace: 'm6-fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'm6-fixture' }, () => ({ resolveDir: hostRoot, loader: 'ts', contents:
          `export { PlatformError } from ${JSON.stringify(clientErrors.path)};
export async function tenantBlobClient() {
  return { storeBlob: async blob => {
    await globalThis.recoveryCasBeforeStore?.();
    return { hash: 'a'.repeat(64), size: blob.size, contentType: blob.type };
  } };
}` }));
      } }],
    });
    assert.equal(bundled.outputFiles.length, 1, 'Expected one self-contained browser fault harness');
    const bundle = bundled.outputFiles[0].contents;
    await assertHostUnchanged(ROOT, host, hostRoot);
    assert.equal(hash((await sourceFile(hostRoot, HARNESS)).bytes), evidence.harness.sha256, 'Host harness changed during bundling');
    await writeFile(join(directory, 'harness.js'), bundle);
    evidence.bundle = { path: 'm6-host-checks/harness.js', bytes: bundle.length, sha256: hash(bundle) };
    await report();

    async function inContext<T>(errors: string[], work: (context: BrowserContext) => Promise<T>): Promise<T> {
      const context = await options.browser.newContext({ serviceWorkers: 'block' });
      try {
        assert.deepEqual(await context.cookies(), [], 'Fault harness must not receive product cookies');
        await context.route('**/*', async route => {
          const url = route.request().url();
          if (url === DOCUMENT_URL) await route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><title>M6 Host fault checks</title><script src="harness.js"></script>' });
          else if (url === SCRIPT_URL) await route.fulfill({ contentType: 'text/javascript', body: Buffer.from(bundle) });
          else { errors.push('Unexpected network request from isolated Host fault harness'); await route.abort('blockedbyclient'); }
        });
        context.on('page', page => {
          page.on('pageerror', error => errors.push(`Page: ${errorText(error)}`));
          page.on('console', message => { if (message.type() === 'error') errors.push(`Console: ${message.text().slice(0, 4000)}`); });
        });
        return await work(context);
      } finally { await context.close(); }
    }
    await inContext(evidence.errors, async context => {
      const page = await context.newPage();
      await page.goto(DOCUMENT_URL, { timeout: timeoutMs });
      const observed = await page.evaluate(() => {
        const cases = (globalThis as HarnessGlobal).recoveryBrowserCases;
        if (!cases || typeof cases !== 'object' || Object.values(cases).some(value => typeof value !== 'function')) throw new Error('Prepared Host does not export recoveryBrowserCases');
        return { caseNames: Object.keys(cases), native: { secureContext: isSecureContext, indexedDB: typeof indexedDB?.open === 'function', webLocks: typeof navigator.locks?.request === 'function', cryptoDigest: typeof crypto.subtle?.digest === 'function' } };
      });
      assert(observed.caseNames.length > 0 && observed.caseNames.every(name => name.length > 0), 'Prepared Host recovery case inventory is empty');
      assert(Object.values(observed.native).every(Boolean), 'Native secure-context IndexedDB/Web Locks/Web Crypto are unavailable');
      evidence.caseNames = observed.caseNames; evidence.native = observed.native;
    });
    assert.deepEqual(evidence.errors, [], 'Browser harness failed during discovery');
    await report();
    for (const name of evidence.caseNames) {
      const at = Date.now(), errors: string[] = [];
      try {
        await inContext(errors, async context => {
          const page = await context.newPage();
          await page.goto(DOCUMENT_URL, { timeout: timeoutMs });
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              page.evaluate(async caseName => {
                const cases = (globalThis as HarnessGlobal).recoveryBrowserCases;
                if (!cases || !Object.hasOwn(cases, caseName) || typeof cases[caseName] !== 'function') throw new Error('Host fault case disappeared');
                await cases[caseName]();
              }, name),
              new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Host fault case exceeded ${timeoutMs} ms`)), timeoutMs); }),
            ]);
          } finally { if (timer !== undefined) clearTimeout(timer); }
        });
      } catch (error) { errors.push(errorText(error)); }
      evidence.checks.push({ name, passed: errors.length === 0, milliseconds: Date.now() - at, errors });
      await report();
    }
    await assertHostUnchanged(ROOT, host, hostRoot);
    await assertRuntimeUnchanged(ROOT, runtime);
    assert.equal(hash((await sourceFile(hostRoot, HARNESS)).bytes), evidence.harness.sha256, 'Host fault harness changed during execution');
    evidence.passed = evidence.checks.length === evidence.caseNames.length && evidence.checks.every(check => check.passed) && evidence.errors.length === 0;
    evidence.status = evidence.passed ? 'passed' : 'failed';
    await report(); return evidence;
  } catch (error) {
    evidence.status = 'failed'; evidence.passed = false; evidence.errors.push(errorText(error));
    await report(); throw error;
  }
}
