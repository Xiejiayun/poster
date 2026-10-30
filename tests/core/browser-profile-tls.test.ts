import { afterEach, describe, expect, it, vi } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { assertBrowserProvenance, localTlsIdentity, type BrowserProvenance, type LocalTlsRegistration, type VerificationEnvironment } from '../../scripts/provenance.ts';
import { browserProfile, browserProvenance, contextOptions, launchProfile } from '../e2e/browser-profiles.ts';

const fingerprint = { sha256: 'a'.repeat(64), fileCount: 1 };
const environment: VerificationEnvironment = {
  host: { repository: 'https://example.test/host.git', head: 'a'.repeat(40), source: fingerprint, changes: fingerprint, generatedAssets: fingerprint, managedPatchSha256: null },
  runtime: { nodeVersion: 'v24.19.0', pnpmVersion: '11.25.0', playwrightVersion: '1.63.0', platform: process.platform, arch: process.arch },
};
function registration(): LocalTlsRegistration {
  const origins = { portal: 'https://127.0.0.1:28895', bundles: 'https://127.0.0.1:28896', cas: 'https://127.0.0.1:51094' };
  return { urls: { ...origins }, localTls: { mode: 'self-signed-loopback', certificateSha256: 'b'.repeat(64), origins } };
}
function browserFixture(): Browser {
  return { browserType: () => chromium, version: () => '142.0', close: vi.fn(async () => {}) } as unknown as Browser;
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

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
