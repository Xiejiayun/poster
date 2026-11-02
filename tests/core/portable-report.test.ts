import { describe, expect, it } from 'vitest';
import { CANONICAL_REPORT_IMAGES, exactCatalogueMatch } from '../../scripts/report-catalogue.ts';
import { assertOfflineEvidenceScope, inspectPortableHtml, type OfflineEvidence } from '../../scripts/check-report-offline.ts';
import { collectReportArtifacts, projectDeliveryMetadata, projectPublicReport, reportBytes, validateDownloadName } from '../../scripts/report-public.ts';
import { renderPortableReport, REPORT_BUDGETS } from '../../scripts/report-render.ts';
import { deliveryFixture, digest, identity, loadedReportFixture, projectionArtifact, publicReportFixture, sampleArtifact } from './report-fixtures.ts';

describe('portable report public boundary', () => {
  it('discloses diagnostic mode without projecting private network evidence', () => {
    const evidence = loadedReportFixture();
    evidence.slots[0].report.networkDiagnostics = { mode: 'chromium-netlog-default', file: { bytes: 42, sha256: digest, name: 'SECRET_PRIVATE_PATH' }, raw: 'SECRET_HEADERS' };
    const report = projectPublicReport(evidence), json = JSON.stringify(report);
    expect(report.slots[0].networkDiagnostics).toBe('chromium-netlog-default'); expect(json).not.toContain('SECRET_');
    expect(renderPortableReport(report, [projectionArtifact(report)]).html).toContain('网络日志已启用（仅 E2E，性能不启用）');
  });
  it.each(['missing', 'empty', 'hash', 'engine', 'mode'])('rejects invalid network evidence: %s', mutation => {
    const evidence = loadedReportFixture(), log = { mode: 'chromium-netlog-default', file: { bytes: 42, sha256: digest } };
    evidence.slots[mutation === 'engine' ? 1 : 0].report.networkDiagnostics = log;
    if (mutation === 'missing') Object.assign(log, { file: null });
    if (mutation === 'empty') log.file.bytes = 0;
    if (mutation === 'hash') log.file.sha256 = 'invalid';
    if (mutation === 'mode') log.mode = 'everything';
    expect(() => projectPublicReport(evidence)).toThrow();
  });
  it('reports exactly three desktop browsers and explicitly defers phone and tablet acceptance', () => {
    const report = publicReportFixture();
    expect(report.scope).toBe('desktop-web'); expect(report.version).toBe(2);
    expect(report.slots.map(slot => slot.id)).toEqual(['chromium-desktop', 'firefox-desktop', 'webkit-desktop']);
    expect(report.slots.every(slot => slot.profile === 'desktop')).toBe(true);
    expect(report.deferredProfiles).toEqual(['phone', 'tablet']);
    const { html } = renderPortableReport(report, [projectionArtifact(report)]);
    expect(html).toContain('桌面 Web · 三浏览器验收');
    expect(html).toContain('手机和平板适配延期，不计为通过，也不阻塞本轮交付');
    expect(html).not.toContain('三引擎 × 三种设备配置');
    expect(inspectPortableHtml(html).scope).toBe('desktop-web');
  });
  it.each(['legacy', 'scope', 'missing', 'mobile', 'duplicate', 'loaded-missing'] as const)('rejects incompatible evidence scope: %s', mutation => {
    const evidence = loadedReportFixture();
    if (mutation === 'legacy') Object.assign(evidence.matrix, { version: 1 });
    if (mutation === 'scope') Object.assign(evidence.matrix, { scope: 'all-devices' });
    if (mutation === 'missing') evidence.matrix.slots.pop();
    if (mutation === 'mobile') evidence.matrix.slots.push({ ...evidence.matrix.slots[0], id: 'chromium-phone', profile: 'phone' });
    if (mutation === 'duplicate') evidence.matrix.slots[1] = evidence.matrix.slots[0];
    if (mutation === 'loaded-missing') evidence.slots.pop();
    expect(() => projectPublicReport(evidence)).toThrow();
  });
  it('projects nested fields explicitly and retains distinct original and public identities', () => {
    const evidence = loadedReportFixture();
    const sentinel = { token: 'SECRET_SENTINEL', path: 'C:\\private\\credentials', endpoint: 'https://localhost/private' };
    Object.assign(evidence.record, { unknown: sentinel }); Object.assign(evidence.record.environment!.runtime, { credentials: sentinel });
    Object.assign(evidence.record.environment!.host, { configuration: sentinel });
    Object.assign(evidence.slots[0].report.provenance.browserProcess, { executablePath: sentinel.path, authentication: sentinel });
    Object.assign(evidence.performance, { rawDiagnostics: sentinel });
    const report = projectPublicReport(evidence), json = JSON.stringify(report);
    for (const value of ['SECRET_SENTINEL', 'private', 'PRIVATE-COMMAND', 'PRIVATE-ROOT', 'PRIVATE-ARCHIVE-PATH']) expect(json).not.toContain(value);
    expect(report.run.originalRecord.sha256).toBe(digest);
    expect(projectionArtifact(report).descriptor.sha256).not.toBe(digest);
    expect(report.mediaSources).toHaveLength(4);
  });
  it('refuses private locations even in a permitted public text field', () => {
    const evidence = loadedReportFixture(); evidence.slots[0].report.checks[0].name = 'C:\\private\\secret';
    expect(() => projectPublicReport(evidence)).toThrow('Internal location');
  });
  it('retains the measured CPU and memory fields without exposing unknown machine identity', () => {
    const evidence = loadedReportFixture();
    Object.assign(evidence.performance.machine, { hostname: 'SECRET_HOSTNAME', credential: 'SECRET_SENTINEL' });
    const report = projectPublicReport(evidence);
    expect(report.performance.machine).toEqual({ platform: 'test-platform', release: 'test-release', logicalCpuCount: 8,
      cpuModels: ['Fixture CPU'], totalMemoryBytes: 16 * 1024 ** 3, freeMemoryBytesAtStart: 8 * 1024 ** 3 });
    expect(JSON.stringify(report)).not.toContain('SECRET_');
    const { html } = renderPortableReport(report, [projectionArtifact(report)]);
    expect(html).toContain('Fixture CPU'); expect(html).toContain('16 GiB'); expect(html).toContain('8 个逻辑 CPU');
  });
  it('does not project unknown nested milestone fields or fabricate review hashes', () => {
    const { metadata } = deliveryFixture(); Object.assign(metadata.milestones[0].review, { credential: 'SECRET_SENTINEL' });
    const projected = projectDeliveryMetadata(metadata);
    expect(JSON.stringify(projected)).not.toContain('SECRET_SENTINEL');
    expect(projected.milestones[0].review.evidenceSha256).toBeUndefined();
  });
  it('selects exactly one bound semantic sample and never crosses a slot directory', () => {
    const a = { bytes: 1, sha256: digest };
    expect(exactCatalogueMatch({ 'm3-resize/1-mixed-png-design.zip': a }, 'm3-resize', 'mixed-png', '.zip')).toBe('m3-resize/1-mixed-png-design.zip');
    expect(() => exactCatalogueMatch({ 'other/m3-resize/1-mixed-png-design.zip': a }, 'm3-resize', 'mixed-png', '.zip')).toThrow();
    expect(() => exactCatalogueMatch({ 'm3-resize/1-mixed-png-design.zip': a, 'm3-resize/2-mixed-png-design.zip': a }, 'm3-resize', 'mixed-png', '.zip')).toThrow();
    expect(() => exactCatalogueMatch({}, 'm3-resize', 'mixed-png', '.zip')).toThrow();
  });
  it('never presents retained mobile diagnostics as current-run exports', async () => {
    const evidence = loadedReportFixture(), png = Buffer.from('89504e470d0a1a0a00010203', 'hex');
    // Schema-only attachment fixture: these bytes do not represent real Host output.
    const canonicalPaths = [...CANONICAL_REPORT_IMAGES.map(row => row.path), 'diagnostics-corrected.poster', 'capacity/01-standalone.svg',
      'm4-composition.poster', 'm4-design/m4-multi-page-svg.zip', 'm5-print-export/1-default.pdf', 'm5-print-export/2-print-210mm.pdf',
      'm6-merge/1-merged-reopened.poster', 'desktop-proof.png',
      ...[['mixed-png', 'zip'], ['mixed-jpeg', 'zip'], ['mixed-svg', 'zip'], ['mixed-pdf', 'pdf'], ['mixed-reimported', 'poster'],
        ['photography-1200x1200', 'png'], ['photography-1600x900', 'png']].map(([name, extension]) => `m3-resize/1-${name}-design.${extension}`)];
    for (const slot of evidence.slots) {
      const paths = ['m7-keyboard/keyboard-reopened.png', ...(slot.descriptor.id === 'chromium-desktop' ? canonicalPaths : [])];
      slot.descriptor.artifacts = Object.fromEntries(paths.map(path => [path, identity(png)])); slot.read = async () => png;
    }
    for (const path of ['docs/images/text-combinations.png', 'docs/images/vector-icons.png', 'docs/images/badges.png', 'packages/view-poster/type-card/sample.png']) {
      evidence.inputs.set(path, png); evidence.record.reportInputs![path] = { path, ...identity(png) };
    }
    evidence.performanceArtifacts = Object.fromEntries([100, 500, 2000].map(count => [`${count}-canvas.png`, identity(png)]));
    evidence.performanceRead = async () => png;
    const report = projectPublicReport(evidence), before = await collectReportArtifacts(evidence, report);
    expect(before.filter(item => item.descriptor.source.case === 'other-export')).toHaveLength(1);
    for (const path of ['host-mobile-entry.png', 'narrow-editor.png', 'diagnostics-narrow.png', 'template-set-narrow.png',
      'm7-mobile/portrait-editor.png', 'm7-canvas-gestures/before-navigation.poster']) evidence.slots[0].descriptor.artifacts[path] = identity(png);
    expect(await collectReportArtifacts(evidence, report)).toEqual(before);
  });
  it.each(['../x', 'a/b', 'a\\b', 'C:x', 'a\n.txt', '.hidden', 'trailing.', 'a?.txt', 'CON.txt', 'nul'])('rejects unsafe portable filename %j', name => {
    expect(() => validateDownloadName(name)).toThrow();
  });
});

describe('portable report rendering and offline contract', () => {
  it('deduplicates PNG preview and repeated download bytes into one carrier', () => {
    const report = publicReportFixture(), publicItem = projectionArtifact(report);
    const bytes = Buffer.from('89504e470d0a1a0a00010203', 'hex'), sample = sampleArtifact(report, bytes);
    Object.assign(sample.descriptor, { filename: 'preview.png', mediaType: 'image/png', preview: true });
    const duplicate = { bytes, descriptor: { ...sample.descriptor, id: 'chromium-desktop/duplicate', filename: 'same-image.png' } };
    const rendered = renderPortableReport(report, [publicItem, sample, duplicate]);
    expect(rendered.payloadBytes).toBe(publicItem.bytes!.length + bytes.length);
    expect(rendered.html.split(bytes.toString('base64')).length - 1).toBe(1);
    const manifest = inspectPortableHtml(rendered.html);
    expect(manifest.artifacts).toHaveLength(3); expect(manifest.payloads[sample.descriptor.sha256].kind).toBe('image');
  });
  it('escapes hostile labels inside both markup and inert JSON', () => {
    const report = publicReportFixture(), item = sampleArtifact(report);
    item.descriptor.label = '</script><img src=x onerror=alert(1)>\u2028';
    const { html } = renderPortableReport(report, [projectionArtifact(report), item]);
    expect(html).not.toContain('<img src=x'); expect(html).toContain('\\u003c/script>');
    expect(inspectPortableHtml(html).artifacts[1].label).toBe(item.descriptor.label);
  });
  it('projects unknown nested attachment fields out of the portable manifest', () => {
    const report = publicReportFixture(), item = sampleArtifact(report);
    Object.assign(item.descriptor, { privatePath: 'SECRET_SENTINEL' }); Object.assign(item.descriptor.source, { credentials: 'SECRET_SENTINEL' });
    const { html } = renderPortableReport(report, [projectionArtifact(report), item]);
    expect(html).not.toContain('SECRET_SENTINEL');
  });
  it.each(['id', 'filename', 'filename-case', 'missing', 'changed', 'hash', 'run', 'slot', 'source'] as const)('rejects inconsistent attachment %s', mutation => {
    const report = publicReportFixture(), sample = sampleArtifact(report), artifacts = [projectionArtifact(report), sample];
    if (mutation === 'id') artifacts.push({ ...sample, descriptor: { ...sample.descriptor, filename: 'other.txt' } });
    if (mutation === 'filename' || mutation === 'filename-case') artifacts.push({ ...sample, descriptor: { ...sample.descriptor, id: 'other', filename: mutation === 'filename' ? 'sample.txt' : 'SAMPLE.TXT' } });
    if (mutation === 'missing') delete sample.bytes;
    if (mutation === 'changed') sample.bytes = Buffer.from('different xx');
    if (mutation === 'hash') sample.descriptor.sha256 = 'f'.repeat(64);
    if (mutation === 'run') sample.descriptor.source.runId = 'another-run';
    if (mutation === 'slot') sample.descriptor.source.slot = 'chromium-phone';
    if (mutation === 'source') sample.descriptor.source.identity = { bytes: 999, sha256: digest };
    expect(() => renderPortableReport(report, artifacts)).toThrow();
  });
  it('never creates a download for an explicitly omitted artifact', () => {
    const report = publicReportFixture(), sample = sampleArtifact(report); delete sample.bytes;
    Object.assign(sample.descriptor, { embedded: false, omittedReason: '测试明确省略' });
    const { html } = renderPortableReport(report, [projectionArtifact(report), sample]);
    expect(html).not.toContain('data-artifact="chromium-desktop/sample"');
    expect(html).toContain('测试明确省略');
  });
  it('enforces individual, unique payload and final HTML budgets and cannot raise defaults', () => {
    const report = publicReportFixture(), sample = sampleArtifact(report), publicItem = projectionArtifact(report);
    const artifacts = [publicItem, sample], total = publicItem.bytes!.length + sample.bytes!.length;
    expect(() => renderPortableReport(report, artifacts, { ...REPORT_BUDGETS, itemBytes: publicItem.bytes!.length - 1 })).toThrow('individual budget');
    expect(() => renderPortableReport(report, artifacts, { ...REPORT_BUDGETS, payloadBytes: total - 1 })).toThrow('total budget');
    expect(() => renderPortableReport(report, artifacts, { ...REPORT_BUDGETS, htmlBytes: 100 })).toThrow('final byte budget');
    expect(() => renderPortableReport(report, artifacts, { ...REPORT_BUDGETS, itemBytes: REPORT_BUDGETS.itemBytes + 1 })).toThrow('only be reduced');
  });
  it('requires the public JSON to exactly match the displayed projection', () => {
    const report = publicReportFixture(), artifact = projectionArtifact(report); report.limitations.push('New boundary');
    expect(() => renderPortableReport(report, [artifact])).toThrow('Public projection does not match');
    expect(reportBytes(report)).not.toEqual(artifact.bytes);
  });
  it('does not render a caller-supplied mobile pass or drop the deferred scope', () => {
    const report = publicReportFixture();
    Object.assign(report.slots[0], { id: 'chromium-phone', profile: 'phone' });
    expect(() => renderPortableReport(report, [projectionArtifact(report)])).toThrow('three desktop');
    const altered = publicReportFixture(); Object.assign(altered, { deferredProfiles: [] });
    expect(() => renderPortableReport(altered, [projectionArtifact(altered)])).toThrow('explicitly deferred');
  });
  it.each(['all-devices', ''])('rejects a portable manifest without the current scope (%s)', scope => {
    const report = publicReportFixture(), { html } = renderPortableReport(report, [projectionArtifact(report)]);
    expect(() => inspectPortableHtml(html.replace('"scope":"desktop-web"', `"scope":"${scope}"`))).toThrow('desktop-web');
  });
  it.each(['<script>alert(1)</script>', '<img src="file:///private/secret.png">', '<iframe src="https://example.com"></iframe>', '<div style="background:url(https://example.com)">x</div>', '<a href="../private.txt">x</a>'])('offline scanner rejects added active or external resource %s', extra => {
    const report = publicReportFixture(), { html } = renderPortableReport(report, [projectionArtifact(report)]);
    expect(() => inspectPortableHtml(html.replace('</body>', `${extra}</body>`))).toThrow();
  });
});

describe('offline delivery scope regression', () => {
  const fixture = (): OfflineEvidence => ({ format: 'poster-offline-check', version: 2, scope: 'desktop-web',
    html: { bytes: 42, sha256: digest }, runId: 'synthetic-only', status: 'automated-passed', finishedAt: '2026-10-30T00:00:00Z', visualReview: { status: 'not-run' },
    slots: ['chromium', 'firefox', 'webkit'].flatMap(engine => [false, true].map(javaScript => ({
      engine, browserVersion: 'synthetic-only', viewport: { width: 1440, height: 1000 }, javaScript,
      fileNavigationIsolation: 'context-offline', images: 0, downloads: 0, externalRequests: 0, consoleErrors: 0, pageErrors: 0, screenshots: [],
    }))),
  });
  it('accepts the six desktop configurations without requiring 390px coverage', () => {
    expect(() => assertOfflineEvidenceScope(fixture())).not.toThrow();
  });
  it.each(['legacy', 'scope', 'narrow', 'missing', 'duplicate', 'historical-twelve'] as const)('rejects incompatible offline evidence: %s', mutation => {
    const evidence = fixture();
    if (mutation === 'legacy') Object.assign(evidence, { version: 1 });
    if (mutation === 'scope') Object.assign(evidence, { scope: 'all-devices' });
    if (mutation === 'narrow') evidence.slots[0].viewport = { width: 390, height: 844 };
    if (mutation === 'missing') evidence.slots.pop();
    if (mutation === 'duplicate') evidence.slots[1] = evidence.slots[0];
    if (mutation === 'historical-twelve') evidence.slots.push(...evidence.slots.map(slot => ({ ...slot, viewport: { width: 390, height: 844 } })));
    expect(() => assertOfflineEvidenceScope(evidence)).toThrow();
  });
});
