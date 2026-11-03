import { afterEach, describe, expect, it, vi } from 'vitest';
import * as filesystem from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, firefox, type Browser } from 'playwright';
import { assertBrowserProvenance, localTlsIdentity, type BrowserProvenance, type LocalTlsRegistration, type VerificationEnvironment } from '../../scripts/provenance.ts';
import { browserProfile, browserProvenance, contextOptions, launchProfile } from '../e2e/browser-profiles.ts';

vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return { ...original, readFile: vi.fn(original.readFile), realpath: vi.fn(original.realpath) };
});

const fingerprint = { sha256: 'a'.repeat(64), fileCount: 1 };
const environment: VerificationEnvironment = {
  host: { repository: 'https://example.test/host.git', head: 'a'.repeat(40), source: fingerprint, changes: fingerprint, generatedAssets: fingerprint, managedPatchSha256: null },
  runtime: { nodeVersion: 'v24.19.0', pnpmVersion: '11.25.0', playwrightVersion: '1.63.0', platform: process.platform, arch: process.arch },
};
function registration(): LocalTlsRegistration {
  const origins = { portal: 'https://127.0.0.1:28895', bundles: 'https://127.0.0.1:28896', cas: 'https://127.0.0.1:51094' };
  return { urls: { ...origins }, localTls: { mode: 'self-signed-loopback', certificateSha256: 'b'.repeat(64), origins } };
}
function browserFixture(type = chromium): Browser {
  return { browserType: () => type, version: () => '142.0', close: vi.fn(async () => {}) } as unknown as Browser;
}
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
  vi.mocked(filesystem.readFile).mockReset(); vi.mocked(filesystem.realpath).mockReset();
});

describe('explicit E2E NetLog launch', () => {
  it('does not consume the E2E environment flag in ordinary or performance launches', async () => {
    vi.stubEnv('POSTER_CHROMIUM_ENDPOINT', ''); vi.stubEnv('POSTER_E2E_NETWORK_DIAGNOSTICS', '1');
    const launch = vi.spyOn(chromium, 'launch').mockResolvedValue(browserFixture());
    await launchProfile(browserProfile(), environment);
    expect(launch).toHaveBeenCalledWith({ headless: true });
  });
  it('adds only the explicit default-capture NetLog argument', async () => {
    vi.stubEnv('POSTER_CHROMIUM_ENDPOINT', '');
    const launch = vi.spyOn(chromium, 'launch').mockResolvedValue(browserFixture()), netLogPath = resolve('.local/run-private/chromium-netlog.json');
    await launchProfile(browserProfile(), environment, undefined, { netLogPath });
    expect(launch).toHaveBeenCalledWith({ headless: true, args: [`--log-net-log=${netLogPath}`] });
  });
  it('refuses other engines, remote endpoints and relative paths before launching', async () => {
    vi.stubEnv('POSTER_CHROMIUM_ENDPOINT', '');
    const launch = vi.spyOn(chromium, 'launch'), other = vi.spyOn(firefox, 'launch');
    await expect(launchProfile(browserProfile('firefox'), environment, undefined, { netLogPath: resolve('.local/log') })).rejects.toThrow('local Chromium');
    await expect(launchProfile(browserProfile(), environment, undefined, { netLogPath: '.local/log' })).rejects.toThrow('absolute private file');
    vi.stubEnv('POSTER_CHROMIUM_ENDPOINT', 'ws://fixture.invalid');
    await expect(launchProfile(browserProfile(), environment, undefined, { netLogPath: resolve('.local/log') })).rejects.toThrow('local Chromium');
    expect(launch).not.toHaveBeenCalled(); expect(other).not.toHaveBeenCalled();
  });
});

describe('local Windows Firefox executable identity', () => {
  it('uses the canonical installed binary only for local Windows Firefox', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' }); vi.stubEnv('POSTER_FIREFOX_ENDPOINT', '');
    vi.spyOn(firefox, 'executablePath').mockReturnValue('C:/virtual-cache/firefox.exe');
    const resolve = vi.mocked(filesystem.realpath).mockResolvedValue('C:/actual-cache/firefox.exe');
    const browser = browserFixture(firefox), launch = vi.spyOn(firefox, 'launch').mockResolvedValue(browser);
    await launchProfile(browserProfile('firefox'), environment);
    expect(resolve).toHaveBeenCalledWith('C:/virtual-cache/firefox.exe');
    expect(launch).toHaveBeenCalledWith({ headless: true, executablePath: 'C:/actual-cache/firefox.exe' });
    expect(browserProvenance(browser, environment).browserProcess).toMatchObject({ transport: 'local-launch', platform: 'win32' });
  });
  it('keeps the ordinary Firefox launcher on other platforms', async () => {
    vi.stubGlobal('process', { ...process, platform: 'linux' }); vi.stubEnv('POSTER_FIREFOX_ENDPOINT', '');
    const resolve = vi.mocked(filesystem.realpath);
    const launch = vi.spyOn(firefox, 'launch').mockResolvedValue(browserFixture(firefox));
    await launchProfile(browserProfile('firefox'), environment);
    expect(resolve).not.toHaveBeenCalled(); expect(launch).toHaveBeenCalledWith({ headless: true });
  });
  it('does not inspect or launch a local binary when using an explicit remote Firefox receipt', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    vi.stubEnv('POSTER_FIREFOX_ENDPOINT', 'ws://fixture.invalid'); vi.stubEnv('POSTER_FIREFOX_IDENTITY_FILE', 'fixture-receipt.json');
    vi.mocked(filesystem.readFile).mockResolvedValue(Buffer.from(JSON.stringify({ engine: 'firefox', version: '142.0',
      platform: 'linux', arch: 'x64', playwrightVersion: environment.runtime.playwrightVersion, executableSha256: 'c'.repeat(64) })));
    const resolve = vi.mocked(filesystem.realpath), launch = vi.spyOn(firefox, 'launch');
    const connect = vi.spyOn(firefox, 'connect').mockResolvedValue(browserFixture(firefox));
    await launchProfile(browserProfile('firefox'), environment);
    expect(resolve).not.toHaveBeenCalled(); expect(launch).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledWith('ws://fixture.invalid', { exposeNetwork: '<loopback>', timeout: 60000 });
  });
  it('refuses launch when the pinned local binary cannot be resolved', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' }); vi.stubEnv('POSTER_FIREFOX_ENDPOINT', '');
    vi.mocked(filesystem.realpath).mockRejectedValue(new Error('missing fixture binary'));
    const launch = vi.spyOn(firefox, 'launch');
    await expect(launchProfile(browserProfile('firefox'), environment)).rejects.toThrow('required firefox browser');
    expect(launch).not.toHaveBeenCalled();
  });
});

describe('explicit local TLS browser provenance', () => {
  it('keeps ordinary HTTP contexts on browser validation and rejects an unregistered override', async () => {
    vi.stubEnv('POSTER_CHROMIUM_ENDPOINT', '');
    const browser = browserFixture(), launch = vi.spyOn(chromium, 'launch').mockResolvedValue(browser);
    await launchProfile(browserProfile(), environment, { urls: { portal: 'http://127.0.0.1:8895', bundles: 'http://127.0.0.1:8896', cas: 'http://127.0.0.1:31094' } });
    expect(launch).toHaveBeenCalledWith({ headless: true });
    expect(contextOptions(browser)).not.toHaveProperty('ignoreHTTPSErrors');
    expect(() => contextOptions(browser, { ignoreHTTPSErrors: true })).toThrow('explicit local registration');
    expect(browserProvenance(browser, environment)).not.toHaveProperty('localTls');
  });
  it('binds only the dedicated browser to the copied local certificate receipt and records its context policy', async () => {
    vi.stubEnv('POSTER_CHROMIUM_ENDPOINT', '');
    const tlsBrowser = browserFixture(), ordinaryBrowser = browserFixture(), receipt = registration();
    vi.spyOn(chromium, 'launch').mockResolvedValueOnce(tlsBrowser).mockResolvedValueOnce(ordinaryBrowser);
    await launchProfile(browserProfile(), environment, receipt);
    await launchProfile(browserProfile(), environment);
    receipt.localTls!.origins.portal = 'https://example.test:28895';
    receipt.localTls!.origins.cas = 'https://example.test:51094';
    receipt.urls.cas = 'https://example.test:51095';
    expect(contextOptions(tlsBrowser, { storageState: { cookies: [], origins: [] } })).toMatchObject({ ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
    expect(() => contextOptions(tlsBrowser, { ignoreHTTPSErrors: false })).toThrow('explicit local registration');
    expect(contextOptions(ordinaryBrowser)).not.toHaveProperty('ignoreHTTPSErrors');
    const proof = browserProvenance(tlsBrowser, environment);
    expect(proof.localTls).toEqual({ ...registration().localTls, browserContext: { ignoreHTTPSErrors: true } });
    expect(() => assertBrowserProvenance(environment, proof, undefined, registration())).not.toThrow();
    proof.localTls!.origins.portal = 'https://example.test:28895';
    proof.localTls!.origins.cas = 'https://example.test:51094';
    expect(browserProvenance(tlsBrowser, environment).localTls!.origins.portal).toBe(registration().urls.portal);
    expect(browserProvenance(tlsBrowser, environment).localTls!.origins.cas).toBe(registration().urls.cas);
  });
  it.each([
    'https://example.test:28895', 'https://localhost:28895', 'https://[::1]:28895',
    'https://127.1:28895', 'https://2130706433:28895', 'https://127.0.0.1',
    'https://127.0.0.1:443', 'https://user:pass@127.0.0.1:28895',
    'https://127.0.0.1:28895/', 'https://127.0.0.1:28895/path',
    'https://127.0.0.1:28895?target=remote', 'https://127.0.0.1:28895#fragment',
    'http://127.0.0.1:28895',
  ])('refuses a TLS opt-in for noncanonical or nonloopback origin %s', origin => {
    const receipt = registration(); receipt.urls.portal = origin; receipt.localTls!.origins.portal = origin;
    expect(() => localTlsIdentity(receipt)).toThrow('canonical HTTPS numeric loopback');
  });
  it('requires an explicit hash, distinct origins, and exact registration binding before launch', async () => {
    const launch = vi.spyOn(chromium, 'launch').mockResolvedValue(browserFixture());
    const noReceipt = registration(); delete noReceipt.localTls;
    await expect(launchProfile(browserProfile(), environment, noReceipt)).rejects.toThrow('explicit local TLS registration');
    const wrongOrigin = registration(); wrongOrigin.urls.bundles = 'https://127.0.0.1:28897';
    expect(() => localTlsIdentity(wrongOrigin)).toThrow('registered origins');
    const sameOrigin = registration(); sameOrigin.urls.bundles = sameOrigin.urls.portal; sameOrigin.localTls!.origins.bundles = sameOrigin.urls.portal;
    expect(() => localTlsIdentity(sameOrigin)).toThrow('distinct');
    const missingHash = registration(); missingHash.localTls!.certificateSha256 = '';
    expect(() => localTlsIdentity(missingHash)).toThrow('explicit certificate');
    expect(launch).not.toHaveBeenCalled();
  });
  it('requires the exact third CAS origin and refuses missing, extra, duplicate or unbound origins', async () => {
    const launch = vi.spyOn(chromium, 'launch').mockResolvedValue(browserFixture());
    const onlyCasHttps: LocalTlsRegistration = { urls: { portal: 'http://127.0.0.1:8895', bundles: 'http://127.0.0.1:8896', cas: 'https://127.0.0.1:51094' } };
    await expect(launchProfile(browserProfile(), environment, onlyCasHttps)).rejects.toThrow('explicit local TLS registration');
    const missingCas = registration(); Reflect.deleteProperty(missingCas.localTls!.origins, 'cas');
    expect(() => localTlsIdentity(missingCas)).toThrow('explicit certificate');
    const missingRegisteredCas = registration(); Reflect.deleteProperty(missingRegisteredCas.urls, 'cas');
    expect(() => localTlsIdentity(missingRegisteredCas)).toThrow('registered origins');
    const extraOrigin = registration(); Object.assign(extraOrigin.localTls!.origins, { operator: 'https://127.0.0.1:51095' });
    expect(() => localTlsIdentity(extraOrigin)).toThrow('explicit certificate');
    const unboundCas = registration(); unboundCas.urls.cas = 'https://127.0.0.1:51095';
    expect(() => localTlsIdentity(unboundCas)).toThrow('registered origins');
    for (const duplicate of ['portal', 'bundles'] as const) {
      const sameOrigin = registration(); sameOrigin.localTls!.origins.cas = sameOrigin.urls.cas = sameOrigin.urls[duplicate];
      expect(() => localTlsIdentity(sameOrigin)).toThrow('distinct');
    }
    expect(launch).not.toHaveBeenCalled();
  });
  it.each([
    'https://example.test:51094', 'https://localhost:51094', 'https://[::1]:51094',
    'https://127.1:51094', 'https://2130706433:51094', 'https://127.0.0.1',
    'https://127.0.0.1:443', 'https://127.0.0.1:1023', 'https://user:pass@127.0.0.1:51094',
    'https://127.0.0.1:51094/', 'https://127.0.0.1:51094/path',
    'https://127.0.0.1:51094?target=remote', 'https://127.0.0.1:51094#fragment',
    'http://127.0.0.1:51094',
  ])('refuses a TLS opt-in with an unsupported CAS origin %s', origin => {
    const receipt = registration(); receipt.urls.cas = origin; receipt.localTls!.origins.cas = origin;
    expect(() => localTlsIdentity(receipt)).toThrow('canonical HTTPS numeric loopback');
  });
  it('rejects missing, changed, or silently broadened TLS report evidence', () => {
    const receipt = registration(), proof: BrowserProvenance = { ...environment, browser: { name: 'chromium', version: '142.0' },
      localTls: { ...receipt.localTls!, browserContext: { ignoreHTTPSErrors: true } } };
    expect(() => assertBrowserProvenance(environment, proof, undefined, receipt)).not.toThrow();
    const missing = { ...proof }; delete missing.localTls;
    expect(() => assertBrowserProvenance(environment, missing, undefined, receipt)).toThrow('does not match');
    const wrongHash = structuredClone(proof); wrongHash.localTls!.certificateSha256 = 'c'.repeat(64);
    expect(() => assertBrowserProvenance(environment, wrongHash, undefined, receipt)).toThrow('does not match');
    const wrongCas = structuredClone(proof); wrongCas.localTls!.origins.cas = 'https://127.0.0.1:51095';
    expect(() => assertBrowserProvenance(environment, wrongCas, undefined, receipt)).toThrow('does not match');
    const omittedCas = structuredClone(proof); Reflect.deleteProperty(omittedCas.localTls!.origins, 'cas');
    expect(() => assertBrowserProvenance(environment, omittedCas, undefined, receipt)).toThrow('explicit certificate');
    const broadened = structuredClone(proof); Object.assign(broadened.localTls!.origins, { additional: 'https://127.0.0.1:51095' });
    expect(() => assertBrowserProvenance(environment, broadened, undefined, receipt)).toThrow('explicit certificate');
    const wrongPolicy = structuredClone(proof); (wrongPolicy.localTls!.browserContext as { ignoreHTTPSErrors: boolean }).ignoreHTTPSErrors = false;
    expect(() => assertBrowserProvenance(environment, wrongPolicy, undefined, receipt)).toThrow('context policy');
    const extraPolicy = structuredClone(proof); Object.assign(extraPolicy.localTls!.browserContext, { globalDisable: true });
    expect(() => assertBrowserProvenance(environment, extraPolicy, undefined, receipt)).toThrow('context policy');
    expect(() => assertBrowserProvenance(environment, proof, undefined, { urls: { portal: 'http://127.0.0.1:8895', bundles: 'http://127.0.0.1:8896', cas: 'http://127.0.0.1:31094' } })).toThrow('does not match');
  });
});
