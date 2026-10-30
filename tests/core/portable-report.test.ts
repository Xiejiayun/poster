import { describe, expect, it } from 'vitest';
import { exactCatalogueMatch } from '../../scripts/report-catalogue.ts';
import { inspectPortableHtml } from '../../scripts/check-report-offline.ts';
import { projectDeliveryMetadata, projectPublicReport, reportBytes, validateDownloadName } from '../../scripts/report-public.ts';
import { renderPortableReport, REPORT_BUDGETS } from '../../scripts/report-render.ts';
import { deliveryFixture, digest, loadedReportFixture, projectionArtifact, publicReportFixture, sampleArtifact } from './report-fixtures.ts';

describe('portable report public boundary', () => {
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
    if (mutation === 'slot') sample.descriptor.source.slot = 'firefox-desktop';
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
  it.each(['<script>alert(1)</script>', '<img src="file:///private/secret.png">', '<iframe src="https://example.com"></iframe>', '<div style="background:url(https://example.com)">x</div>', '<a href="../private.txt">x</a>'])('offline scanner rejects added active or external resource %s', extra => {
    const report = publicReportFixture(), { html } = renderPortableReport(report, [projectionArtifact(report)]);
    expect(() => inspectPortableHtml(html.replace('</body>', `${extra}</body>`))).toThrow();
  });
});
