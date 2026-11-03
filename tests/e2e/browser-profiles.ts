import assert from 'node:assert/strict';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { chromium, firefox, webkit, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { localTlsIdentity, type BrowserIdentity, type BrowserProvenance, type LocalTlsIdentity, type LocalTlsRegistration, type VerificationEnvironment } from '../../scripts/provenance.ts';

export const ENGINES = ['chromium', 'firefox', 'webkit'] as const;
export const PROFILE_NAMES = ['desktop', 'phone', 'tablet'] as const;
export type Engine = typeof ENGINES[number];
export type ProfileName = typeof PROFILE_NAMES[number];
export interface RunIdentity { runId: string; source: { sha256: string; fileCount: number } }
export interface BrowserProfile {
  engine: Engine; name: ProfileName; viewport: { width: number; height: number };
  locale: 'zh-CN'; hasTouch: boolean; isMobile: boolean;
  emulation: 'desktop' | 'mobile-context' | 'viewport-touch-context';
}
export interface BrowserProcessIdentity {
  transport: 'local-launch' | 'playwright-connect'; platform: string; arch: string;
  playwrightVersion: string; executableSha256?: string; receiptSha256?: string;
  version?: string; revision?: string; nodeVersion?: string; osRelease?: string;
}
const profiles = new WeakMap<Browser, BrowserProfile>();
const identities = new WeakMap<Browser, BrowserProcessIdentity>();
const localTls = new WeakMap<Browser, LocalTlsIdentity>();
export function browserProfile(engine: string = 'chromium', name: string = 'desktop'): BrowserProfile {
  assert(ENGINES.includes(engine as Engine), 'Unknown browser engine');
  assert(PROFILE_NAMES.includes(name as ProfileName), 'Unknown browser profile');
  const viewport = name === 'desktop' ? { width: 1800, height: 1200 } : name === 'phone' ? { width: 390, height: 844 } : { width: 820, height: 1180 };
  return { engine: engine as Engine, name: name as ProfileName, viewport, locale: 'zh-CN', hasTouch: name !== 'desktop',
    isMobile: name !== 'desktop' && engine !== 'firefox', emulation: name === 'desktop' ? 'desktop' : engine === 'firefox' ? 'viewport-touch-context' : 'mobile-context' };
}
export function profileFor(browser: Browser): BrowserProfile { return profiles.get(browser) ?? browserProfile(browser.browserType().name()); }
export function contextOptions(browser: Browser, extra: BrowserContextOptions = {}): BrowserContextOptions {
  const profile = profileFor(browser), tls = localTls.get(browser);
  assert(extra.ignoreHTTPSErrors === undefined || extra.ignoreHTTPSErrors === Boolean(tls), 'Browser TLS policy must come from the explicit local registration');
  return { viewport: profile.viewport, locale: profile.locale, hasTouch: profile.hasTouch, ...(profile.engine === 'firefox' ? {} : { isMobile: profile.isMobile }), acceptDownloads: true, ...extra,
    ...(tls ? { ignoreHTTPSErrors: true } : {}) };
}
export async function launchProfile(profile: BrowserProfile, environment: VerificationEnvironment, registration?: LocalTlsRegistration, diagnostics?: { netLogPath: string }): Promise<Browser> {
  const tls = localTlsIdentity(registration);
  const type = { chromium, firefox, webkit }[profile.engine];
  const endpoint = process.env[`POSTER_${profile.engine.toUpperCase()}_ENDPOINT`];
  if (diagnostics) assert(profile.engine === 'chromium' && !endpoint && isAbsolute(diagnostics.netLogPath), 'NetLog requires a local Chromium process and an absolute private file');
  let processIdentity: BrowserProcessIdentity;
  if (endpoint) {
    // The endpoint may contain a credential in its path. Never retain it in a
    // report or interpolate it into an error (including Playwright's errors).
    assert(profile.engine !== 'chromium', 'The canonical Windows Chromium oracle requires a local process');
    const identityFile = process.env[`POSTER_${profile.engine.toUpperCase()}_IDENTITY_FILE`];
    assert(identityFile, 'Remote browser requires its independently captured process identity receipt');
    const bytes = await readFile(identityFile);
    const receipt = JSON.parse(bytes.toString('utf8'));
    assert.equal(receipt.engine, profile.engine, 'Remote process receipt engine mismatch');
    assert.equal(receipt.playwrightVersion, environment.runtime.playwrightVersion, 'Controller/server Playwright versions must match exactly');
    assert(typeof receipt.version === 'string' && /^\d+(?:\.\d+){1,3}$/.test(receipt.version), 'Remote receipt needs the actual launched browser version');
    assert(typeof receipt.platform === 'string' && typeof receipt.arch === 'string' && /^[a-f0-9]{64}$/.test(receipt.executableSha256), 'Remote browser process receipt is incomplete');
    const { createHash } = await import('node:crypto');
    processIdentity = { transport: 'playwright-connect', platform: receipt.platform, arch: receipt.arch, playwrightVersion: receipt.playwrightVersion,
      executableSha256: receipt.executableSha256, receiptSha256: createHash('sha256').update(bytes).digest('hex'), version: receipt.version,
      ...(typeof receipt.revision === 'string' ? { revision: receipt.revision } : {}), ...(typeof receipt.nodeVersion === 'string' ? { nodeVersion: receipt.nodeVersion } : {}),
      ...(typeof receipt.osRelease === 'string' ? { osRelease: receipt.osRelease } : {}) };
  } else processIdentity = { transport: 'local-launch', platform: process.platform, arch: process.arch, playwrightVersion: environment.runtime.playwrightVersion };
  let browser: Browser;
  try {
    // Resolve the installed binary's real location for Windows packaged-app
    // caches, so Firefox's adjacent side-by-side assemblies remain discoverable.
    browser = endpoint ? await type.connect(endpoint, { exposeNetwork: '<loopback>', timeout: 60000 }) : await type.launch({ headless: true,
      ...(diagnostics ? { args: [`--log-net-log=${diagnostics.netLogPath}`] } : {}),
      ...(profile.engine === 'firefox' && process.platform === 'win32' ? { executablePath: await realpath(type.executablePath()) } : {}) });
  }
  catch { throw new Error(`Could not ${endpoint ? 'connect to' : 'launch'} the required ${profile.engine} browser; no fallback engine was used.`); }
  try { assert.equal(browser.browserType().name(), profile.engine); assert(/^\d+(?:\.\d+){1,3}$/.test(browser.version())); if (endpoint) assert.equal(browser.version(), processIdentity.version, 'Actual browser differs from the runner receipt'); }
  catch (error) { await browser.close(); throw error; }
  profiles.set(browser, profile); identities.set(browser, processIdentity); if (tls) localTls.set(browser, tls); return browser;
}
export function browserProvenance(browser: Browser, environment: VerificationEnvironment): BrowserProvenance {
  const tls = localTls.get(browser);
  return { ...environment, browser: { name: browser.browserType().name() as BrowserIdentity['name'], version: browser.version() },
    profile: profileFor(browser), browserProcess: identities.get(browser) ?? { transport: 'local-launch', platform: process.platform, arch: process.arch, playwrightVersion: environment.runtime.playwrightVersion },
    ...(tls ? { localTls: { ...tls, origins: { ...tls.origins }, browserContext: { ignoreHTTPSErrors: true as const } } } : {}) };
}
export async function disableLocalFonts(page: Page): Promise<boolean> {
  if (page.context().browser()!.browserType().name() !== 'chromium') return false;
  const cdp = await page.context().newCDPSession(page); await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
  await cdp.send('CSS.setLocalFontsEnabled', { enabled: false }); return true;
}
export function expectedHttpConsole(engine: Engine, text: string, status: 401 | 409 | 503): boolean {
  const phrase = { 401: 'Unauthorized', 409: 'Conflict', 503: 'Service Unavailable' }[status];
  if (engine === 'chromium') return text === `Failed to load resource: the server responded with a status of ${status} (${phrase})`;
  if (engine === 'webkit') return text === `Failed to load resource: the server responded with a status of ${status} (${phrase})` || text === `Failed to load resource: the server responded with a status of ${status} ()`;
  return false; // Firefox does not emit Chromium's resource console messages.
}
export function expectedHostCspConsole(engine: Engine, text: string, location: string, portal: string): boolean {
  const prefix = `${portal}/portal/assets/`;
  if (!location.startsWith(prefix) || !/^index-[A-Za-z0-9_-]+\.js$/.test(location.slice(prefix.length))) return false;
  if (engine === 'chromium') return text === " Note that 'script-src' was not explicitly set, so 'default-src' is used as a fallback.";
  // Observed in the prepared Host's bundled Zod 4.4.3 JIT-capability probe:
  // `const t=Function;return new t(""),!0}catch{return!1}` on bundle line 9.
  // Do not suppress another CSP directive, source, eval site or engine format.
  if (engine === 'firefox') return text === `[JavaScript Error: "Content-Security-Policy: The page’s settings blocked a JavaScript eval (script-src) from being executed because it violates the following directive: “default-src 'self'” (Missing 'unsafe-eval')" {file: "${location}" line: 9}]`;
  return false;
}
