import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright';
import { evidenceHash, readBoundEvidence } from './evidence-files.ts';
import { reportBytes, validateDownloadName, type PublicArtifact } from './report-public.ts';
import { REPORT_DOWNLOAD_SCRIPT } from './report-render.ts';
import { MATRIX_SCOPE, MATRIX_SLOTS } from './m7-matrix-evidence.ts';
import type { DeliveryReceipt } from './package-report.ts';
import type { FileIdentity } from './verification-contract.ts';

export interface OfflineManifest {
  format: 'poster-offline-manifest'; version: 2; scope: typeof MATRIX_SCOPE; runId: string;
  publicIdentity: FileIdentity; originalRecordIdentity: FileIdentity;
  artifacts: PublicArtifact[];
  payloads: Record<string, { kind: 'image'; elementId: string } | { kind: 'json' }>;
}
interface OfflineSlot {
  engine: string; browserVersion: string; viewport: { width: number; height: number }; javaScript: boolean;
  fileNavigationIsolation: 'context-offline' | 'requests-blocked-then-context-offline';
  images: number; downloads: number; externalRequests: number; consoleErrors: number; pageErrors: number;
  screenshots: (FileIdentity & { path: string })[];
}
export interface OfflineEvidence {
  format: 'poster-offline-check'; version: 2; scope: typeof MATRIX_SCOPE; html: FileIdentity; runId: string;
  status: 'automated-passed'; finishedAt: string; slots: OfflineSlot[];
  visualReview: { status: 'not-run' };
}
const identify = (bytes: Buffer): FileIdentity => ({ bytes: bytes.length, sha256: evidenceHash(bytes) });
export const OFFLINE_CONFIGURATIONS = MATRIX_SLOTS.flatMap(({ engine }) => [false, true].map(javaScript => ({
  engine, viewport: { width: 1440, height: 1000 }, javaScript,
})));

/** Historical narrow-screen diagnostics cannot complete a current delivery receipt. */
export function assertOfflineEvidenceScope(evidence: OfflineEvidence): void {
  assert.equal(evidence.format, 'poster-offline-check'); assert.equal(evidence.version, 2);
  assert.equal(evidence.scope, MATRIX_SCOPE, 'Offline acceptance scope must be desktop-web');
  assert.deepEqual(evidence.slots.map(({ engine, viewport, javaScript }) => ({ engine, viewport, javaScript })), OFFLINE_CONFIGURATIONS,
    'Offline acceptance requires all six desktop browser/script configurations');
}

/** Fail before launching scripts if the file no longer uses the fixed renderer contract. */
export function inspectPortableHtml(html: string): OfflineManifest {
  assert(/^<!doctype html>/i.test(html));
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 3, 'Unexpected executable or inert script');
  assert.equal(scripts[0][1].trim(), 'id="report-manifest" type="application/json"');
  assert.equal(scripts[1][1].trim(), 'id="report-payloads" type="application/json"');
  assert.equal(scripts[2][1].trim(), ''); assert.equal(scripts[2][2], REPORT_DOWNLOAD_SCRIPT);
  const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const allowedTags = new Set('html head meta title style body main header div h1 p nav a section h2 strong table thead tr th tbody td small br article h3 details summary dl dt dd figure img figcaption button noscript ol li ul footer code'.split(' '));
  for (const match of markup.matchAll(/<([a-z][a-z0-9]*)\b[^>]*>/gi)) {
    const tag = match[0]; assert(allowedTags.has(match[1].toLowerCase()), 'Unexpected active or external resource');
    const names = new Set<string>();
    for (const attribute of tag.matchAll(/\s([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
      const name = attribute[1].toLowerCase(), value = attribute[2] ?? attribute[3] ?? attribute[4] ?? '';
      assert(!names.has(name), 'Duplicate HTML attribute'); names.add(name);
      assert(!name.startsWith('on') && name !== 'srcset', 'Unexpected active or external attribute');
      if (name === 'style') assert(!/\burl\s*\(|@import/i.test(value), 'CSS cannot load external resources');
      if (name === 'src') assert(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(value), 'Only embedded PNG sources are permitted');
      if (name === 'href') assert(/^#[\w/-]+$/.test(value) || /^https:\/\/github\.com\/Xiejiayun\/poster\/pull\/\d+$/.test(value), 'Unexpected link destination');
      if (name === 'http-equiv') assert.equal(value, 'Content-Security-Policy');
    }
  }
  for (const style of markup.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) assert(!/\burl\s*\(|@import/i.test(style[1]), 'CSS cannot load external resources');
  const manifest = JSON.parse(scripts[0][2]) as OfflineManifest;
  assert.equal(manifest.format, 'poster-offline-manifest'); assert.equal(manifest.version, 2);
  assert.equal(manifest.scope, MATRIX_SCOPE, 'Offline report scope must be desktop-web');
  assert(Array.isArray(manifest.artifacts));
  const ids = new Set<string>(), names = new Set<string>();
  for (const item of manifest.artifacts) {
    assert(/^[A-Za-z0-9._/-]+$/.test(item.id) && !item.id.split('/').some(part => !part || part === '.' || part === '..'));
    assert(!ids.has(item.id)); ids.add(item.id); validateDownloadName(item.filename);
    const canonicalName = item.filename.normalize('NFC').toLowerCase(); assert(!names.has(canonicalName)); names.add(canonicalName);
    assert(Number.isSafeInteger(item.bytes) && item.bytes > 0 && /^[a-f0-9]{64}$/.test(item.sha256));
    if (item.embedded) assert(manifest.payloads[item.sha256], 'Embedded attachment has no carrier');
    else assert(!item.preview && item.omittedReason);
  }
  assert(ids.has('report/public-record'));
  return manifest;
}

async function withinHostDeadline<T>(operation: Promise<T>, description: string, milliseconds = 15000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([operation, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${description} exceeded the host deadline`)), milliseconds);
  })]); }
  finally { if (timer) clearTimeout(timer); }
}

async function assertReadable(page: Page, javaScript: boolean): Promise<number> {
  assert(await page.locator('h1').isVisible(), 'Report title is not readable');
  await page.evaluate(() => { for (const image of document.images) image.loading = 'eager'; });
  const imageDeadline = Date.now() + 10000;
  while (!await page.evaluate(() => [...document.images].every(image => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0))) {
    assert(Date.now() < imageDeadline, 'Embedded images did not finish loading');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  // Firefox does not settle page-created promises with JavaScript disabled,
  // even when an image is complete. Read static image state synchronously;
  // enabled-script contexts additionally exercise the explicit decode API.
  if (javaScript) await page.evaluate(async () => { await Promise.all([...document.images].map(image => image.decode())); });
  return page.evaluate(() => {
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
      if (!document.getElementById(anchor.hash.slice(1))) throw new Error('Unresolved internal anchor');
    }
    const images = [...document.images];
    if (images.some(image => !image.complete || image.naturalWidth <= 0 || image.naturalHeight <= 0)) throw new Error('Undecoded image');
    if (document.documentElement.scrollWidth > window.innerWidth + 1) throw new Error('Horizontal page overflow');
    const disclosures = [...document.querySelectorAll('details')].map(element => ({ element, open: element.open }));
    for (const { element } of disclosures) element.open = true;
    if (document.documentElement.scrollWidth > window.innerWidth + 1) throw new Error('Expanded report content overflows the page');
    for (const { element, open } of disclosures) element.open = open;
    for (const id of ['result', 'milestones', 'matrix', 'performance', 'gallery', 'coverage', 'boundaries', 'attachments', 'identity']) {
      if (!document.getElementById(id)?.textContent?.trim()) throw new Error('Missing readable section');
    }
    return images.length;
  });
}

async function verifyDownload(page: Page, item: PublicArtifact): Promise<void> {
  const target = page.locator(`button[data-artifact=${JSON.stringify(item.id)}]`);
  const [download] = await Promise.all([page.waitForEvent('download'), target.click()]);
  assert.equal(download.suggestedFilename(), item.filename, 'Downloaded filename differs');
  const path = await download.path(); assert(path, 'Browser produced no downloaded file');
  assert.deepEqual(identify(await readFile(path)), { bytes: item.bytes, sha256: item.sha256 }, 'Downloaded bytes differ');
  assert.equal(await download.failure(), null);
  await download.delete();
}

/** Runs only when explicitly invoked; copies just HTML and receipt to an empty directory. */
export async function checkReportOffline(directory: string): Promise<OfflineEvidence> {
  directory = resolve(directory);
  const receiptBytes = await readFile(join(directory, 'delivery-receipt.json'));
  const receipt = JSON.parse(receiptBytes.toString('utf8')) as DeliveryReceipt;
  assert.equal(receipt.format, 'poster-delivery-receipt'); assert.equal(receipt.version, 2);
  assert.equal(receipt.scope, MATRIX_SCOPE, 'Delivery receipt scope must be desktop-web');
  assert.equal(receipt.offline.status, 'not-run', 'Do not overwrite a completed offline evidence set');
  validateDownloadName(receipt.html.filename);
  const htmlBytes = await readBoundEvidence(directory, receipt.html.filename, receipt.html);
  const manifest = inspectPortableHtml(htmlBytes.toString('utf8'));
  assert.equal(manifest.runId, receipt.runId); assert.deepEqual(manifest.publicIdentity, receipt.publicRecord);
  assert.deepEqual(manifest.originalRecordIdentity, receipt.originalRecord);
  const isolated = await mkdtemp(join(tmpdir(), 'poster-report-offline-'));
  await writeFile(join(isolated, receipt.html.filename), htmlBytes, { flag: 'wx' });
  await writeFile(join(isolated, 'delivery-receipt.json'), receiptBytes, { flag: 'wx' });
  assert.deepEqual((await readdir(isolated)).sort(), [receipt.html.filename, 'delivery-receipt.json'].sort());
  const url = pathToFileURL(join(isolated, receipt.html.filename)).href;
  const output = join(directory, 'offline-evidence'); await mkdir(output, { recursive: true });
  const slots: OfflineSlot[] = [];
  for (const [engine, launcher] of Object.entries({ chromium, firefox, webkit })) {
    let browser: Browser | undefined;
    try {
      // Windows packaged-app path redirection can resolve Firefox but leave its
      // side-by-side mozglue lookup at the virtual path. Use the same installed
      // binary's canonical path so its adjacent assemblies remain discoverable.
      browser = await launcher.launch({ headless: true, ...(engine === 'firefox' && process.platform === 'win32'
        ? { executablePath: await realpath(launcher.executablePath()) } : {}) });
      for (const { viewport, javaScript } of OFFLINE_CONFIGURATIONS.filter(row => row.engine === engine)) {
        const context = await browser.newContext({ viewport, javaScriptEnabled: javaScript, acceptDownloads: true, serviceWorkers: 'block' });
        try {
          // Windows WebKit's emulated offline mode also rejects file:// navigation.
          // Block every other request/socket before loading this exact local file,
          // then enable context offline mode before any readability/download check.
          const fileNavigationIsolation = engine === 'webkit' && process.platform === 'win32'
            ? 'requests-blocked-then-context-offline' : 'context-offline';
          if (fileNavigationIsolation === 'context-offline') await context.setOffline(true);
          const externalRequests: string[] = [], consoleErrors: string[] = [], pageErrors: string[] = [];
          await context.route('**/*', route => {
            if (route.request().url() === url) return route.continue();
            externalRequests.push('blocked request'); return route.abort('blockedbyclient');
          });
          await context.routeWebSocket('**/*', route => { externalRequests.push('blocked socket'); route.close(); });
          context.on('request', request => {
            const requested = request.url();
            if (requested !== url && !requested.startsWith('data:image/png;base64,') && !requested.startsWith('blob:')) externalRequests.push('unexpected request');
          });
          if (javaScript) await context.addInitScript(() => {
            const state = { active: new Set<string>(), created: 0, revoked: 0 };
            (window as unknown as { reportUrls: typeof state }).reportUrls = state;
            const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
            URL.createObjectURL = blob => { const url = create(blob); state.active.add(url); state.created++; return url; };
            URL.revokeObjectURL = url => { if (!state.active.delete(url)) throw new Error('Unexpected URL revocation'); state.revoked++; revoke(url); };
          });
          const page = await context.newPage();
          page.on('console', message => { if (['error', 'warning'].includes(message.type())) consoleErrors.push(message.type()); });
          page.on('pageerror', () => pageErrors.push('pageerror'));
          await page.goto(url, { waitUntil: 'load' });
          if (fileNavigationIsolation === 'requests-blocked-then-context-offline') await context.setOffline(true);
          const images = await withinHostDeadline(assertReadable(page, javaScript), 'Offline readability'); let downloads = 0;
          const screenshots: OfflineSlot['screenshots'] = [];
          for (const section of ['result', 'milestones', 'gallery', 'boundaries', 'attachments', 'identity']) {
            await page.locator(`#${section}`).evaluate(element => element.scrollIntoView({ block: 'start', behavior: 'instant' }));
            const path = `${engine}-${viewport.width}-${javaScript ? 'js' : 'static'}-${section}.png`;
            const bytes = await page.screenshot({ path: join(output, path), animations: 'disabled' });
            screenshots.push({ path, ...identify(bytes) });
          }
          if (javaScript) {
            const embedded = manifest.artifacts.filter(item => item.embedded);
            for (const item of embedded) { await verifyDownload(page, item); downloads++; }
            const chinese = embedded.find(item => /[^\x00-\x7f]/.test(item.filename)); assert(chinese, 'Chinese download-name coverage is required');
            await verifyDownload(page, chinese); downloads++;
            await page.waitForFunction(() => {
              const state = (window as unknown as { reportUrls: { active: Set<string>; created: number; revoked: number } }).reportUrls;
              return state.active.size === 0 && state.created === state.revoked;
            }, undefined, { timeout: 5000 });
          } else assert(await page.locator('noscript').isVisible(), 'Disabled-JavaScript boundary must be visible');
          assert.deepEqual(externalRequests, [], 'Report attempted an external or sibling request');
          assert.deepEqual(consoleErrors, [], 'Report emitted console diagnostics'); assert.deepEqual(pageErrors, []);
          slots.push({ engine, browserVersion: browser.version(), viewport, javaScript, fileNavigationIsolation, images, downloads,
            externalRequests: 0, consoleErrors: 0, pageErrors: 0, screenshots });
          console.info(`[offline-report] ${engine} ${viewport.width}px JavaScript ${javaScript ? 'on' : 'off'} passed`);
        } finally { await context.close(); }
      }
    } finally { await browser?.close(); }
  }
  await readBoundEvidence(directory, receipt.html.filename, receipt.html);
  await readBoundEvidence(directory, 'delivery-receipt.json', identify(receiptBytes));
  const evidence: OfflineEvidence = { format: 'poster-offline-check', version: 2, scope: MATRIX_SCOPE, html: identify(htmlBytes), runId: receipt.runId,
    status: 'automated-passed', finishedAt: new Date().toISOString(), slots, visualReview: { status: 'not-run' } };
  assertOfflineEvidenceScope(evidence);
  const bytes = reportBytes(evidence);
  await writeFile(join(output, 'report.json'), bytes, { flag: 'wx' });
  receipt.offline = { status: 'automated-passed', evidence: identify(bytes) };
  await writeFile(join(directory, 'delivery-receipt.json'), reportBytes(receipt));
  return evidence;
}

/** Call only after a person/agent has actually inspected the recorded screenshots. */
export async function recordOfflineVisualReview(directory: string, summary: string): Promise<void> {
  assert(summary.trim().length >= 20, 'Describe the actual visual review');
  directory = resolve(directory);
  const receiptBytes = await readFile(join(directory, 'delivery-receipt.json'));
  const receipt = JSON.parse(receiptBytes.toString('utf8')) as DeliveryReceipt;
  assert.equal(receipt.format, 'poster-delivery-receipt'); assert.equal(receipt.version, 2);
  assert.equal(receipt.scope, MATRIX_SCOPE, 'Delivery receipt scope must be desktop-web');
  assert.equal(receipt.offline.status, 'automated-passed'); assert(receipt.offline.evidence);
  await readBoundEvidence(directory, receipt.html.filename, receipt.html);
  const bytes = await readBoundEvidence(join(directory, 'offline-evidence'), 'report.json', receipt.offline.evidence);
  const evidence = JSON.parse(bytes.toString('utf8')) as OfflineEvidence;
  assertOfflineEvidenceScope(evidence);
  assert.equal(evidence.status, 'automated-passed'); assert.equal(evidence.runId, receipt.runId);
  assert.deepEqual(evidence.html, { bytes: receipt.html.bytes, sha256: receipt.html.sha256 });
  const screenshots: FileIdentity[] = [];
  for (const slot of evidence.slots) for (const screenshot of slot.screenshots) {
    await readBoundEvidence(join(directory, 'offline-evidence'), screenshot.path, screenshot);
    screenshots.push({ bytes: screenshot.bytes, sha256: screenshot.sha256 });
  }
  receipt.offline = { status: 'complete', evidence: receipt.offline.evidence,
    visualReview: { at: new Date().toISOString(), summary: summary.trim(), screenshots } };
  await readBoundEvidence(directory, 'delivery-receipt.json', identify(receiptBytes));
  await writeFile(join(directory, 'delivery-receipt.json'), reportBytes(receipt));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const path = process.argv[2]; assert(path, 'Pass the final delivery directory');
  if (process.env.POSTER_REPORT_VISUAL_REVIEW) await recordOfflineVisualReview(path, process.env.POSTER_REPORT_VISUAL_REVIEW);
  else await checkReportOffline(path);
}
