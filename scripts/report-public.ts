import assert from 'node:assert/strict';
import { extname } from 'node:path';
import { CANONICAL_REPORT_IMAGES, exactCatalogueMatch, MILESTONE_DESCRIPTIONS, REPORT_LIMITATIONS } from './report-catalogue.ts';
import { evidenceHash } from './evidence-files.ts';
import { DEFERRED_MOBILE_ARTIFACT_PATHS, MATRIX_SCOPE, MATRIX_SLOTS } from './m7-matrix-evidence.ts';
import type { LoadedReportEvidence, LoadedSlot } from './report-loader.ts';
import type { FileIdentity } from './verification-contract.ts';

export interface DeliveryMilestone {
  id: string; prNumber: number; prUrl: string; head: string; merge: string; mergedAt: string;
  review: { status: 'approved'; summary: string; evidenceSha256?: string };
  validation: { runId: string; sourceSha256: string; status: 'passed' };
}
export interface DeliveryMetadata {
  scope: typeof MATRIX_SCOPE;
  sampledAt: string;
  hostSample: { sha: string; at: string };
  hostDeliverySample: { sha: string; at: string; assessment: 'unchanged' | 'reviewed-no-runtime-impact'; impactReviewSha256?: string; summary?: string };
  milestones: DeliveryMilestone[];
}
export interface PublicArtifact extends FileIdentity {
  id: string; label: string; filename: string; mediaType: string; milestone: string;
  source: { kind: 'current-run' | 'static-documentation' | 'public-projection'; runId?: string; slot?: string; case: string; identity: FileIdentity };
  embedded: boolean; preview: boolean; omittedReason?: string;
}
export interface ReportArtifact { descriptor: PublicArtifact; bytes?: Buffer }
export interface PublicReport {
  format: 'poster-public-report'; version: 2; scope: typeof MATRIX_SCOPE; deferredProfiles: ['phone', 'tablet']; kind: 'candidate' | 'delivery';
  run: { id: string; startedAt: string; finishedAt: string; status: 'verified' | 'complete'; originalRecord: FileIdentity;
    unit: { total: number; passed: number; failed: number; skipped: number }; steps: { name: string; status: 'passed'; finishedAt: string }[] };
  poster: { commit: string; tree: string; source: { sha256: string; fileCount: number }; build: { view: string; card: string; worker: string; initialSnapshot: string } };
  host: { repository: string; commit: string; source: FileIdentity | { sha256: string; fileCount: number }; changes: { sha256: string; fileCount: number }; generatedAssets: { sha256: string; fileCount: number }; patchSha256: string | null };
  runtime: { node: string; pnpm: string; playwright: string; platform: string; arch: string };
  slots: { id: string; engine: string; profile: string; viewport: { width: number; height: number }; browserVersion: string;
    networkDiagnostics?: 'chromium-netlog-default';
    process: { platform: string; arch: string; transport: string; executableSha256?: string; receiptSha256?: string };
    checks: { name: string; status: 'passed'; milliseconds: number }[]; cleanup: { resource: string; status: 'closed' }[] }[];
  performance: {
    methodology: { id: string; version: number; description: string }; sampleCount: number; warmups: number; measured: number; browser: { name: string; version: string };
    machine: { platform: string; release: string; logicalCpuCount: number; cpuModels: string[]; totalMemoryBytes: number; freeMemoryBytesAtStart: number };
    scenarios: { count: number; limitMs: number | null; passed: true; coldBlankFontBytes: number;
      gestures: Record<'drag' | 'zoom' | 'undo', { samples: number; p50: number; p95: number; maximum: number }>;
      samples: { iteration: number; warmup: boolean; gesture: string; inputToCanvasMs: number; handlerToCanvasMs: number; dispatchDelayMs: number; animationFrames: number; eventType: string; mouseUpCommandToSettledMs?: number }[] }[];
  };
  planReviews: { round: string; focus: string; conclusion: string; changes: string }[];
  milestones: { id: string; title: string; description: string; delivery?: DeliveryMilestone }[];
  limitations: string[]; usage: string[];
  mediaSources: { id: string; name: string; width: number; height: number; sha256: string; originalSha256: string; sourceUrl: string; terms: string }[];
  reportInputs: { name: string; identity: FileIdentity }[];
  delivery?: DeliveryMetadata;
}

export const reportBytes = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n', 'utf8');
const copyIdentity = (value: FileIdentity): FileIdentity => ({ bytes: value.bytes, sha256: value.sha256 });
const publicText = (value: unknown): string => {
  assert(typeof value === 'string' && value.length <= 8000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value), 'Invalid public text');
  assert(!/(?:[A-Za-z]:[\\/]|\/(?:Users|home|workspace)\/|(?:https?|wss?):\/\/(?:localhost|127\.0\.0\.1)|\bBearer\s|\.local[\\/])/i.test(value), 'Internal location or credential cannot enter the public report');
  return value;
};
const sha = (value: string, digits = 64) => { assert(new RegExp(`^[a-f0-9]{${digits}}$`).test(value), 'Invalid public digest'); return value; };
const timestamp = (value: string) => { assert(Number.isFinite(Date.parse(value)), 'Invalid report timestamp'); return value; };

/** Old mixed-device records must not be relabelled as current desktop acceptance. */
export function assertDesktopReportScope(value: { scope: unknown; slots: readonly { id: string; engine: string; profile: string }[] }): void {
  assert.equal(value.scope, MATRIX_SCOPE, 'Report acceptance scope must be desktop-web');
  assert.deepEqual(value.slots.map(({ id, engine, profile }) => ({ id, engine, profile })), MATRIX_SLOTS,
    'Report requires exactly the three desktop browser slots in order');
}

export function projectDeliveryMetadata(value: DeliveryMetadata): DeliveryMetadata {
  assert(value && Array.isArray(value.milestones));
  assert.equal(value.scope, MATRIX_SCOPE, 'Delivery acceptance scope must be desktop-web');
  assert.deepEqual(value.milestones.map(row => row.id), MILESTONE_DESCRIPTIONS.map(row => row[0]), 'Delivery requires all eight milestones in order');
  const milestones = value.milestones.map(row => {
    assert(Number.isSafeInteger(row.prNumber) && row.prNumber > 0);
    assert.equal(row.prUrl, `https://github.com/Xiejiayun/poster/pull/${row.prNumber}`);
    assert.equal(row.review.status, 'approved'); assert.equal(row.validation.status, 'passed');
    assert(/^[a-f0-9-]{36}$/.test(row.validation.runId), 'Missing actual milestone verification run');
    return { id: row.id, prNumber: row.prNumber, prUrl: row.prUrl, head: sha(row.head, 40), merge: sha(row.merge, 40), mergedAt: timestamp(row.mergedAt),
      review: { status: 'approved' as const, summary: publicText(row.review.summary), ...(row.review.evidenceSha256 ? { evidenceSha256: sha(row.review.evidenceSha256) } : {}) },
      validation: { runId: row.validation.runId, sourceSha256: sha(row.validation.sourceSha256), status: 'passed' as const } };
  });
  assert.equal(new Set(milestones.slice(0, 7).map(row => row.prNumber)).size, 7, 'Only M7 and M8 may share a delivery PR');
  const m7 = milestones[6], m8 = milestones[7];
  for (const field of ['prNumber', 'prUrl', 'head', 'merge', 'mergedAt', 'validation'] as const) {
    assert.deepEqual(m7[field], m8[field], `M7 and M8 must share the same PR and final validation: ${field}`);
  }
  const hostSample = { sha: sha(value.hostSample.sha, 40), at: timestamp(value.hostSample.at) };
  const latest = value.hostDeliverySample;
  const hostDeliverySample: DeliveryMetadata['hostDeliverySample'] = { sha: sha(latest.sha, 40), at: timestamp(latest.at), assessment: latest.assessment };
  assert(Date.parse(hostDeliverySample.at) >= Date.parse(hostSample.at));
  if (hostSample.sha === latest.sha) assert.equal(latest.assessment, 'unchanged');
  else {
    assert.equal(latest.assessment, 'reviewed-no-runtime-impact', 'Changed upstream requires revalidation or an explicit impact review');
    hostDeliverySample.impactReviewSha256 = sha(latest.impactReviewSha256!);
    hostDeliverySample.summary = publicText(latest.summary); assert(hostDeliverySample.summary.length > 0);
  }
  return { scope: MATRIX_SCOPE, sampledAt: timestamp(value.sampledAt), hostSample, hostDeliverySample, milestones };
}

/** An explicit projection; unknown nested fields are never serialized. */
export function projectPublicReport(evidence: LoadedReportEvidence, delivery?: DeliveryMetadata): PublicReport {
  assert.equal(evidence.matrix.version, 2, 'Report requires the current scoped browser matrix');
  assertDesktopReportScope(evidence.matrix);
  assertDesktopReportScope({ scope: evidence.matrix.scope, slots: evidence.slots.map(slot => slot.descriptor) });
  const { record, unit, build } = evidence, environment = record.environment!, performance = evidence.performance;
  const copyFingerprint = (value: { sha256: string; fileCount: number }) => ({ sha256: value.sha256, fileCount: value.fileCount });
  const projectedDelivery = delivery ? projectDeliveryMetadata(delivery) : undefined;
  const plan = evidence.inputs.get('docs/optimization-plan.md')!.toString('utf8');
  const planReviews = ['第一轮', '第二轮', '第三轮'].map(round => {
    const lines = plan.split(/\r?\n/).filter(line => line.startsWith(`| ${round} |`)); assert.equal(lines.length, 1);
    const fields = lines[0].split('|').slice(1, -1).map(text => text.trim()); assert.equal(fields.length, 4);
    return { round, focus: publicText(fields[1]), conclusion: publicText(fields[2]), changes: publicText(fields[3]) };
  });
  const distribution = (value: { samples: number; p50: number; p95: number; maximum: number }) => ({ samples: value.samples, p50: value.p50, p95: value.p95, maximum: value.maximum });
  const result: PublicReport = {
    format: 'poster-public-report', version: 2, scope: MATRIX_SCOPE, deferredProfiles: ['phone', 'tablet'], kind: delivery ? 'delivery' : 'candidate',
    run: { id: record.runId, startedAt: record.startedAt, finishedAt: record.finishedAt ?? record.steps.find(step => step.name === 'performance')!.finishedAt!,
      status: record.status === 'complete' ? 'complete' : 'verified', originalRecord: copyIdentity(evidence.recordIdentity),
      unit: { total: unit.numTotalTests, passed: unit.numPassedTests, failed: unit.numFailedTests, skipped: unit.numPendingTests },
      steps: record.steps.filter(step => step.exitCode === 0 && step.finishedAt).map(step => ({ name: step.name, status: 'passed', finishedAt: step.finishedAt! })) },
    poster: { commit: record.git!.start.head, tree: record.git!.start.tree, source: copyFingerprint(record.source!),
      build: { view: build.view, card: build.card, worker: build.worker, initialSnapshot: build.initialSnapshot } },
    host: { repository: 'Digital-Artifact-MoE/unidocs', commit: environment.host.head, source: copyFingerprint(environment.host.source), changes: copyFingerprint(environment.host.changes), generatedAssets: copyFingerprint(environment.host.generatedAssets), patchSha256: environment.host.managedPatchIdentity?.sha256 ?? environment.host.managedPatchSha256 },
    runtime: { node: environment.runtime.nodeVersion, pnpm: environment.runtime.pnpmVersion, playwright: environment.runtime.playwrightVersion, platform: environment.runtime.platform, arch: environment.runtime.arch },
    slots: evidence.slots.map(({ descriptor, report }) => {
      const actual = report.provenance, process = actual.browserProcess;
      if (report.networkDiagnostics) {
        assert.equal(descriptor.engine, 'chromium'); assert.equal(report.networkDiagnostics.mode, 'chromium-netlog-default');
        assert(report.networkDiagnostics.file?.bytes > 0); sha(report.networkDiagnostics.file.sha256);
      }
      return { id: descriptor.id, engine: descriptor.engine, profile: descriptor.profile, viewport: { width: actual.profile.viewport.width, height: actual.profile.viewport.height },
        ...(report.networkDiagnostics ? { networkDiagnostics: 'chromium-netlog-default' as const } : {}),
        browserVersion: actual.browser.version, process: { platform: process.platform, arch: process.arch, transport: process.transport,
          ...(process.executableSha256 ? { executableSha256: process.executableSha256 } : {}), ...(process.receiptSha256 ? { receiptSha256: process.receiptSha256 } : {}) },
        checks: report.checks.map((row: { name?: string; id?: string; milliseconds: number }) => ({ name: publicText(row.name ?? row.id), status: 'passed' as const, milliseconds: row.milliseconds })),
        cleanup: report.lifecycle.cleanup.map((row: { resource: string }) => ({ resource: publicText(row.resource), status: 'closed' as const })) };
    }),
    performance: { methodology: { id: performance.methodology.id, version: performance.methodology.version, description: publicText(performance.methodology.description) },
      sampleCount: performance.sampleCount, warmups: performance.warmups, measured: performance.measured, browser: { name: performance.browser.name, version: performance.browser.version },
      machine: { platform: publicText(performance.machine.platform), release: publicText(performance.machine.release), logicalCpuCount: performance.machine.logicalCpuCount,
        cpuModels: performance.machine.cpuModels.map(publicText), totalMemoryBytes: performance.machine.totalMemoryBytes, freeMemoryBytesAtStart: performance.machine.freeMemoryBytesAtStart },
      scenarios: performance.scenarios.map(row => ({ count: row.count, limitMs: row.limitMs, passed: true, coldBlankFontBytes: row.coldBlankFontBytes,
        gestures: { drag: distribution(row.gestures.drag), zoom: distribution(row.gestures.zoom), undo: distribution(row.gestures.undo) },
        samples: row.samples.map(sample => ({ iteration: sample.iteration, warmup: sample.warmup, gesture: sample.gesture,
          inputToCanvasMs: sample.inputToCanvasMs, handlerToCanvasMs: sample.handlerToCanvasMs, dispatchDelayMs: sample.dispatchDelayMs, animationFrames: sample.animationFrames, eventType: sample.eventType,
          ...(sample.mouseUpCommandToSettledMs === undefined ? {} : { mouseUpCommandToSettledMs: sample.mouseUpCommandToSettledMs }) })) })) },
    planReviews,
    milestones: MILESTONE_DESCRIPTIONS.map(([id, title, description]) => ({ id, title, description, ...(projectedDelivery ? { delivery: projectedDelivery.milestones.find(row => row.id === id)! } : {}) })),
    limitations: [...REPORT_LIMITATIONS],
    usage: ['从 UniDocs 类型目录新建 Poster，选择模板或导入可编辑 .poster 文件。', '使用页面、图层和属性面板编辑；设计检查中的结果可以跳转到相应元素。', '只有 Host 正式提交成功才显示已保存；提交失败、冲突或输入未完成时保留草稿和备份出口。', '导出 PNG、JPEG、SVG、PDF 或可编辑原生文件；先处理字体、溢出、容量和分辨率提示。', '遇到并发冲突时先保留源恢复包，重开正式最新版本，审查字段选择后明确确认。'],
    mediaSources: projectMediaSources(evidence.inputs),
    reportInputs: Object.entries(record.reportInputs!).map(([name, value]) => ({ name, identity: copyIdentity(value) })),
    ...(projectedDelivery ? { delivery: projectedDelivery } : {}),
  };
  return result;
}

const mediaTypes: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.poster': 'application/json', '.zip': 'application/zip', '.json': 'application/json', '.txt': 'text/plain' };
export function projectPublicArtifact(value: PublicArtifact): PublicArtifact {
  assert(['current-run', 'static-documentation', 'public-projection'].includes(value.source.kind));
  assert.equal(mediaTypes[extname(value.filename)], value.mediaType, 'Unsupported public attachment type');
  return { id: value.id, label: publicText(value.label), filename: value.filename, mediaType: value.mediaType, milestone: publicText(value.milestone),
    ...copyIdentity(value), source: { kind: value.source.kind, case: publicText(value.source.case), identity: copyIdentity(value.source.identity),
      ...(value.source.runId ? { runId: value.source.runId } : {}), ...(value.source.slot ? { slot: value.source.slot } : {}) },
    embedded: value.embedded, preview: value.preview, ...(value.omittedReason ? { omittedReason: publicText(value.omittedReason) } : {}) };
}
export function validateDownloadName(name: string): void {
  assert(name.length > 0 && name.length <= 180 && !/[\\/:<>"|?*\u0000-\u001f\u007f-\u009f]/u.test(name) && !/[. ]$/.test(name) && !/^\./.test(name)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name), 'Unsafe attachment filename');
}

/** Image provenance is projected without original archive paths or tool internals. */
function projectMediaSources(inputs: Map<string, Buffer>): PublicReport['mediaSources'] {
  const base = 'packages/view-poster/assets/photos/';
  const manifest = JSON.parse(inputs.get(`${base}manifest.json`)!.toString('utf8'));
  const october = JSON.parse(inputs.get(`${base}october-provenance.json`)!.toString('utf8'));
  const premium = JSON.parse(inputs.get(`${base}premium-provenance.json`)!.toString('utf8'));
  const sources = [
    ['october-still-life', 'https://www.canva.com/M/MAHZExcEyCY', '用户授权用于本地模板的 Canva AI 生成图；服务适用条款仍有效，不声明独占版权。'],
    ['atelier-still-life', 'https://www.canva.com/M/MAHZHtUyT-8', 'Canva AI 生成图；适用生成服务条款，不是实拍或图库授权声明。'],
    ['coffee-still-life', 'https://www.canva.com/M/MAHZHsdQAgw', 'Canva AI 生成图；适用生成服务条款。模板为概念作品。'],
    ['anna-atkins-ferns', 'https://commons.wikimedia.org/wiki/File:Anna_Atkins,_Ferns._Specimen_of_Cyanotype,_1840s,_NGA_136477.jpg', 'Anna Atkins，Ferns. Specimen of Cyanotype，1840 年代；National Gallery of Art，2007.15.1；CC0 1.0。'],
  ];
  return sources.map(([id, sourceUrl, terms]) => {
    const item = manifest.find((row: { id: string }) => row.id === id); assert(item);
    const provenance = id === 'october-still-life' ? october : premium.find((row: { id: string }) => row.id === id); assert(provenance);
    assert.equal(item.sha256, provenance.derivative.sha256);
    return { id, name: publicText(item.name), width: item.width, height: item.height, sha256: sha(item.sha256), originalSha256: sha(provenance.source.sha256), sourceUrl, terms };
  });
}
function artifact(id: string, label: string, filename: string, milestone: string, bytes: Buffer, source: PublicArtifact['source'], preview = false): ReportArtifact {
  validateDownloadName(filename);
  const mediaType = mediaTypes[extname(filename)]; assert(mediaType, 'Unsupported public attachment type');
  if (preview) { assert.equal(mediaType, 'image/png'); assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a'); }
  return { descriptor: { id, label, filename, mediaType, milestone, bytes: bytes.length, sha256: evidenceHash(bytes), source, embedded: true, preview }, bytes };
}

export async function collectReportArtifacts(evidence: LoadedReportEvidence, report: PublicReport): Promise<ReportArtifact[]> {
  assertDesktopReportScope({ scope: report.scope, slots: evidence.slots.map(slot => slot.descriptor) });
  const items: ReportArtifact[] = [], selected = new Set<string>();
  const canonical = evidence.slots.find(slot => slot.descriptor.id === 'chromium-desktop'); assert(canonical);
  async function add(slot: LoadedSlot, path: string, id: string, label: string, milestone: string, preview = false) {
    const bytes = await slot.read(path), identity = slot.descriptor.artifacts[path]; assert(identity);
    selected.add(`${slot.descriptor.id}/${path}`);
    items.push(artifact(`${slot.descriptor.id}/${id}`, label, `${slot.descriptor.id}-${id.replaceAll('/', '-')}${extname(path)}`,
      milestone, bytes, { kind: 'current-run', runId: report.run.id, slot: slot.descriptor.id, case: id, identity: copyIdentity(identity) }, preview));
  }
  for (const row of CANONICAL_REPORT_IMAGES) await add(canonical, row.path, row.id, row.label, row.milestone, row.preview);
  for (const [path, id, label, milestone] of [
    ['diagnostics-corrected.poster', 'diagnostics/native', 'M1 修正后的可编辑设计', 'M1'],
    ['capacity/01-standalone.svg', 'capacity/svg', 'M2 独立自包含 SVG 页', 'M2'],
    ['m4-composition.poster', 'composition/native', 'M4 可编辑文字与字体设计', 'M4'],
    ['m4-design/m4-multi-page-svg.zip', 'composition/svg', 'M4 字形轮廓多页 SVG', 'M4'],
  ]) await add(canonical, path, id, label, milestone);
  for (const [name, extension, label] of [
    ['mixed-png', '.zip', '多尺寸 PNG'], ['mixed-jpeg', '.zip', '多尺寸 JPEG'], ['mixed-svg', '.zip', '多尺寸 SVG'],
    ['mixed-pdf', '.pdf', '多尺寸 PDF'], ['mixed-reimported', '.poster', '多尺寸可编辑设计'],
    ['photography-1200x1200', '.png', '方形摄影模板'], ['photography-1600x900', '.png', '横版摄影模板'],
  ]) await add(canonical, exactCatalogueMatch(canonical.descriptor.artifacts, 'm3-resize', name, extension), `resize/${name}`, `M3 ${label}`, 'M3', extension === '.png');
  function one(slot: LoadedSlot, pattern: RegExp): string {
    const matches = Object.keys(slot.descriptor.artifacts).filter(path => pattern.test(path)); assert.equal(matches.length, 1, 'Required public sample missing or ambiguous'); return matches[0];
  }
  await add(canonical, one(canonical, /^m5-print-export\/\d+-default\.pdf$/), 'pdf/default', 'M5 矢量 PDF', 'M5');
  await add(canonical, one(canonical, /^m5-print-export\/\d+-print-210mm\.pdf$/), 'pdf/print', 'M5 210 毫米 PDF', 'M5');
  await add(canonical, one(canonical, /^m6-merge\/\d+-merged-reopened\.poster$/), 'merge/native', 'M6 合并后正式重开的设计', 'M6');
  for (const slot of evidence.slots) {
    await add(slot, 'm7-keyboard/keyboard-reopened.png', 'interaction/reopened', `${slot.descriptor.id} 保存重开`, 'M7', true);
  }
  for (const path of ['docs/images/text-combinations.png', 'docs/images/vector-icons.png', 'docs/images/badges.png', 'packages/view-poster/type-card/sample.png']) {
    const bytes = evidence.inputs.get(path)!;
    const id = `documentation/${path.split('/').at(-1)!.replace(/\.png$/, '')}`;
    items.push(artifact(id, '内置设计素材说明图', `${id.replace('/', '-')}.png`, 'documentation', bytes,
      { kind: 'static-documentation', case: id, identity: copyIdentity(evidence.record.reportInputs![path]) }, true));
  }
  for (const [path, bytes] of evidence.inputs) if (path.endsWith('-OFL.txt')) {
    const name = path.split('/').at(-1)!;
    items.push(artifact(`documentation/license/${name}`, '内置字体许可证', name, 'documentation', bytes,
      { kind: 'static-documentation', case: 'font-license', identity: copyIdentity(evidence.record.reportInputs![path]) }));
  }
  for (const count of [100, 500, 2000]) {
    const path = `${count}-canvas.png`, bytes = await evidence.performanceRead(path);
    items.push(artifact(`performance/${count}/canvas`, `M8 ${count} 元素性能场景`, `performance-${count}-canvas.png`, 'M8', bytes,
      { kind: 'current-run', runId: report.run.id, case: `performance-${count}`, identity: copyIdentity(evidence.performanceArtifacts[path]) }, true));
  }
  // Every remaining export is explicitly identified as omitted, without exposing
  // producer paths or making dead download controls for non-embedded files.
  for (const slot of evidence.slots) for (const [path, bound] of Object.entries(slot.descriptor.artifacts)) {
    if (DEFERRED_MOBILE_ARTIFACT_PATHS.some(name => name === path) || /^(?:m7-mobile|m7-canvas-gestures)\//.test(path)) continue;
    const extension = extname(path);
    if (selected.has(`${slot.descriptor.id}/${path}`) || !['.png', '.jpg', '.svg', '.pdf', '.poster', '.zip'].includes(extension)) continue;
    const id = `${slot.descriptor.id}/other-export/${evidenceHash(Buffer.from(path))}`;
    items.push({ descriptor: { id, label: '其他已验证导出', filename: `${slot.descriptor.id}-${id.split('/').at(-1)!.slice(0, 20)}${extension}`,
      mediaType: mediaTypes[extension], milestone: 'coverage', ...copyIdentity(bound), source: { kind: 'current-run', runId: report.run.id, slot: slot.descriptor.id, case: 'other-export', identity: copyIdentity(bound) },
      embedded: false, preview: false, omittedReason: '完整功能已验证；报告仅内嵌每种能力的代表样本，避免重复大文件。' } });
  }
  const publicBytes = reportBytes(report);
  items.push(artifact('report/public-record', '完整公开验证与覆盖记录', 'Poster-验证与覆盖.json', 'M8', publicBytes,
    { kind: 'public-projection', runId: report.run.id, case: 'verification-coverage-performance', identity: copyIdentity(evidence.recordIdentity) }));
  return items;
}
