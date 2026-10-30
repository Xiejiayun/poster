import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertM5BatchFile, assertM5BatchPlan, assertM5BatchStages, m5BatchPlanFromUi, m5StagePdfFiles, m5Summary, readM5BoundFile, type M5BatchPlan } from '../../scripts/m5-summary.js';
import { M5_CAPACITY_FIXTURE, M5_LOSSLESS_CAPACITY_FIXTURE } from '../fixtures/m5/pdf-capacity-scene.js';
import type { Engine } from '../e2e/browser-profiles.js';

const canonicalPlan: M5BatchPlan = { total: 3, pageGroups: [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]] };
const firefoxPlan: M5BatchPlan = { total: 4, pageGroups: [[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12]] };
type Row = Record<string, any>;
function batchStages(plan = firefoxPlan, engine: Engine = 'firefox'): Row[] {
  const singletonFixture = engine === 'webkit' ? M5_LOSSLESS_CAPACITY_FIXTURE : M5_CAPACITY_FIXTURE;
  const files = plan.pageGroups.map((originalPages, index) => ({ file: `completed-${index + 1}.pdf`, filename: `design-${index + 1}-of-${plan.total}.pdf`,
    byteLength: 1000 + index, sha256: String(index + 1).repeat(64), originalPages: [...originalPages] }));
  const stage = (index: number, count: number): Row => ({
    ...(index < 3 ? { plan: structuredClone(plan) } : {}), actualDownloads: count, unchangedDesignAndVersion: true,
    files: structuredClone(files.slice(0, count)), protocol: {
      requests: files.slice(0, count).map(file => ({ filename: file.filename, contentType: 'application/pdf', byteLength: file.byteLength })),
      duplicatePdfRequests: 0, prototypeRestored: true, closeMethodRestored: true, handlerRestored: true, handlerClearedByNativeClose: false,
      portCloseCalls: index === 2 ? 1 : 0, observationError: null,
      listenerAttached: false, holding: false, armed: false, holdObserved: index === 1 || index === 2,
      heldResponseWasSuccessful: index === 1 || index === 2, forwardAttempts: index === 1 || index === 2 ? 1 : 0,
    },
  });
  return [
    { ...stage(0, plan.total), outcome: { status: 'completed', completed: plan.total, total: plan.total },
      status: `PDF 导出完成 · 正式版本 v144，已完成 ${plan.total}/${plan.total} 个文件的下载请求。` },
    { ...stage(1, 1), outcome: { status: 'cancelled', completed: 1, total: plan.total }, status: `PDF 导出已取消，已完成 1/${plan.total} 个文件的下载请求。` },
    { ...stage(2, 1), oldHostPdfRequests: 1, newViewNativeExport: { file: 'reopened.poster' }, oldResponse: { attemptedExactlyOnce: true, actualPortCloseObserved: true } },
    { ...stage(3, 0), outcome: { status: 'failed', completed: 0, total: 0 }, actualHostPdfRequests: 0,
      singletonFixture: structuredClone(singletonFixture), alert: 'PDF 导出未完成，尚未下载文件。PDF 超过文件上限',
      native: { file: 'singleton.poster', sourcePngBytes: singletonFixture.pngBytes, sourcePngSha256: singletonFixture.pngSha256 } },
    { restoredSavedSnapshot: true },
  ];
}
function batchInspection(pages: number[]): Row {
  return {
    pages: pages.map(page => ({ boxesPt: { MediaBox: [0, 0, (319 + page) * .75, 180] }, imagePlacements: [{}] })),
    images: pages.map(() => ({ width: 1280, height: 960, filters: ['/DCTDecode'], colorSpace: '/DeviceRGB', softMask: null, fullyDecoded: true })),
  };
}

const directories: string[] = [];
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }); });
describe('M5 report evidence binding', () => {
  it('accepts the exact file and rejects a same-length post-run substitution', async () => {
    const root = await mkdtemp(join(tmpdir(), 'poster-m5-report-')); directories.push(root);
    const path = 'm5-print-export/evidence.json', bytes = Buffer.from('{"passed":true}');
    await mkdir(join(root, 'e2e/m5-print-export'), { recursive: true }); await writeFile(join(root, 'e2e', path), bytes);
    const manifest = { [path]: { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } };
    expect(await readM5BoundFile(root, path, manifest)).toEqual(bytes);
    await writeFile(join(root, 'e2e', path), Buffer.from('{"passed":null}'));
    await expect(readM5BoundFile(root, path, manifest)).rejects.toThrow('M5 evidence changed');
  });
  it('requires an identity from the same run before reading a file', async () => {
    await expect(readM5BoundFile('.', 'm5-print-export/evidence.json', {})).rejects.toThrow('Missing M5 evidence identity');
  });
  it.each(['../evidence.json', 'm5-print-export/../report.json', 'm5-print-export/../../.env'])('rejects paths outside the named evidence suite: %s', async path => {
    await expect(readM5BoundFile('.', path, {})).rejects.toThrow('Invalid M5 evidence path');
  });
  it('refuses to describe M5 as passed when required Host stages are absent', async () => {
    await expect(m5Summary('.', [], {}, String, String)).rejects.toThrow('M5 stages incomplete or duplicated');
  });
  it.each([['m5-print-export', 0], ['m5-pdf-rpc', 0], ['m5-pdf-rpc', 2], ['m5-pdf-batches', 0]] as const)('rejects missing actual PDF records from successful %s stage %d', (suite, index) => {
    expect(() => m5StagePdfFiles(suite, index, { plan: canonicalPlan, counts: { imageResources: 0 }, rendering: { meanRgbDelta: 0 }, response: { status: 'fulfilled' } })).toThrow('M5 stage PDF output records missing');
  });
  it('rejects an unexpected file in a zero-download stage', () => {
    expect(() => m5StagePdfFiles('m5-pdf-rpc', 1, { file: 'unexpected.pdf', sha256: 'a' })).toThrow('M5 stage PDF output records missing or unexpected');
  });
});

describe('M5 native-encoder batch evidence', () => {
  it('reads the actual four-batch UI without changing the frozen twelve-page contract', () => {
    const groups = firefoxPlan.pageGroups.map(pages => `页面 ${pages.map(page => `${page} · capacity-${page}`).join('、')}`);
    expect(m5BatchPlanFromUi('确认并下载全部 4 个 PDF', '4 个 PDF · 每个不超过 16 MiB', groups, 'firefox')).toEqual(firefoxPlan);
    expect(() => m5BatchPlanFromUi('确认并下载全部 3 个 PDF', '4 个 PDF · 每个不超过 16 MiB', groups, 'firefox')).toThrow('disagree');
    expect(() => m5BatchPlanFromUi('确认并下载全部 4 个 PDF', '4 个 PDF · 每个不超过 16 MiB', groups.map((group, index) => index ? group : group.replace('capacity-1', 'capacity-2')), 'firefox')).toThrow('page label');
  });
  it.each(['firefox', 'webkit'] as const)('accepts independently valid native partitions for %s but keeps Chromium canonical', engine => {
    expect(() => assertM5BatchStages(batchStages(firefoxPlan, engine), engine)).not.toThrow();
    expect(() => assertM5BatchStages(batchStages(), 'chromium')).toThrow('Canonical Chromium');
    expect(() => assertM5BatchStages(batchStages(canonicalPlan), 'chromium')).not.toThrow();
    expect(() => m5StagePdfFiles('m5-pdf-batches', 0, batchStages()[0])).toThrow('Canonical Chromium');
  });
  it('accepts WebKit clearing the old handler during the observed native connection close', () => {
    const rows = batchStages({ total: 2, pageGroups: [Array.from({ length: 9 }, (_, index) => index + 1), [10, 11, 12]] }, 'webkit');
    Object.assign(rows[2].protocol, { handlerRestored: false, handlerClearedByNativeClose: true });
    expect(() => assertM5BatchStages(rows, 'webkit')).not.toThrow();
  });
  it.each([0, 1, 3])('rejects native-close handler clearing outside connection replacement: stage %d', index => {
    const rows = batchStages(firefoxPlan, 'webkit');
    Object.assign(rows[index].protocol, { handlerRestored: false, handlerClearedByNativeClose: true, portCloseCalls: 1 });
    expect(() => assertM5BatchStages(rows, 'webkit')).toThrow('Only connection replacement');
  });
  it.each<[string, (protocol: Row) => void]>([
    ['no observed close', protocol => { protocol.portCloseCalls = 0; }],
    ['missing close count', protocol => { delete protocol.portCloseCalls; }],
    ['neither restored nor cleared', protocol => { protocol.handlerClearedByNativeClose = false; }],
    ['both restored and cleared', protocol => { protocol.handlerRestored = true; }],
  ])('rejects invalid connection handler cleanup: %s', (_name, change) => {
    const rows = batchStages(firefoxPlan, 'webkit');
    Object.assign(rows[2].protocol, { handlerRestored: false, handlerClearedByNativeClose: true }); change(rows[2].protocol);
    expect(() => assertM5BatchStages(rows, 'webkit')).toThrow();
  });
  it.each(['chromium', 'firefox', 'webkit'] as const)('requires the singleton fixture selected by the trusted %s engine', engine => {
    const rows = batchStages(engine === 'chromium' ? canonicalPlan : firefoxPlan, engine);
    expect(() => assertM5BatchStages(rows, engine)).not.toThrow();
    rows[3].singletonFixture = engine === 'webkit' ? M5_CAPACITY_FIXTURE : M5_LOSSLESS_CAPACITY_FIXTURE;
    expect(() => assertM5BatchStages(rows, engine)).toThrow('trusted engine contract');
  });
  it.each<[string, (row: Row) => void]>([
    ['missing fixture', row => { delete row.singletonFixture; }],
    ['changed image count', row => { row.singletonFixture.singletonImages++; }],
    ['changed PNG identity', row => { row.singletonFixture.pngSha256 = 'f'.repeat(64); }],
    ['wrong native PNG bytes', row => { row.native.sourcePngBytes--; }],
    ['wrong native PNG digest', row => { row.native.sourcePngSha256 = M5_CAPACITY_FIXTURE.pngSha256; }],
    ['different failure cause', row => { row.alert = 'PDF 导出未完成，尚未下载文件。连接已关闭'; }],
  ])('rejects invalid singleton evidence: %s', (_name, change) => {
    const rows = batchStages(firefoxPlan, 'webkit'); change(rows[3]);
    expect(() => assertM5BatchStages(rows, 'webkit')).toThrow();
  });
  it.each([
    ['missing plan', undefined],
    ['wrong total', { ...firefoxPlan, total: 3 }],
    ['single batch', { total: 1, pageGroups: [Array.from({ length: 12 }, (_, index) => index + 1)] }],
    ['empty group', { total: 5, pageGroups: [...firefoxPlan.pageGroups, []] }],
    ['missing page', { total: 4, pageGroups: [[1, 2], [4, 5, 6], [7, 8, 9], [10, 11, 12]] }],
    ['duplicate page', { total: 4, pageGroups: [[1, 2, 2], [4, 5, 6], [7, 8, 9], [10, 11, 12]] }],
    ['reordered pages', { total: 4, pageGroups: [[1, 3, 2], [4, 5, 6], [7, 8, 9], [10, 11, 12]] }],
    ['noninteger page', { total: 4, pageGroups: [[1, 2, 3.1], [4, 5, 6], [7, 8, 9], [10, 11, 12]] }],
  ])('rejects %s before trusting output counts', (_name, plan) => {
    expect(() => assertM5BatchPlan(plan, 'firefox')).toThrow();
  });
  it.each<[string, (rows: Row[]) => void]>([
    ['missing PDF', rows => { rows[0].files.pop(); }],
    ['extra PDF', rows => { rows[0].files.push(rows[0].files[0]); }],
    ['wrong file group', rows => { rows[0].files[0].originalPages = [1, 2, 4]; }],
    ['oversized PDF', rows => { rows[0].files[0].byteLength = 16 * 1024 * 1024 + 1; }],
    ['extra Host request', rows => { rows[0].protocol.requests.push(rows[0].protocol.requests[0]); }],
    ['mismatched Host bytes', rows => { rows[0].protocol.requests[0].byteLength++; }],
    ['wrong completion denominator', rows => { rows[0].outcome.total = 3; }],
    ['false completion message', rows => { rows[0].status = 'PDF 导出完成 · 正式版本 v144，已完成 3/3 个文件的下载请求。'; }],
    ['false cancellation message', rows => { rows[1].status = 'PDF 导出已取消，已完成 1/3 个文件的下载请求。'; }],
    ['second cancellation download', rows => { rows[1].actualDownloads = 2; }],
    ['changed cancellation plan', rows => { rows[1].plan.pageGroups = [[1, 2], [3, 4, 5, 6], [7, 8, 9], [10, 11, 12]]; }],
    ['changed connection plan', rows => { rows[2].plan = canonicalPlan; }],
    ['extra connection download', rows => { rows[2].files.push(rows[2].files[0]); }],
    ['different cancelled file', rows => { rows[1].files[0].sha256 = 'f'.repeat(64); }],
    ['unrestored handler', rows => { rows[1].protocol.handlerRestored = false; }],
    ['duplicate protocol request', rows => { rows[2].protocol.duplicatePdfRequests = 1; }],
  ])('rejects %s in bound batch evidence', (_name, change) => {
    const rows = batchStages(); change(rows);
    expect(() => assertM5BatchStages(rows, 'firefox')).toThrow();
  });
  it('binds original page declarations to independently parsed PDF dimensions and image objects', () => {
    const file = batchStages()[0].files[0], inspection = batchInspection([1, 2, 3]);
    expect(() => assertM5BatchFile(file, inspection, firefoxPlan, 0)).not.toThrow();
    for (const bad of [batchInspection([1, 3, 2]), batchInspection([1, 2]), batchInspection([1, 2, 3, 4])]) {
      expect(() => assertM5BatchFile(file, bad, firefoxPlan, 0)).toThrow();
    }
    const wrongImage = structuredClone(inspection); wrongImage.images[0].width = 640;
    expect(() => assertM5BatchFile(file, wrongImage, firefoxPlan, 0)).toThrow();
    const missingImage = structuredClone(inspection); missingImage.images.pop();
    expect(() => assertM5BatchFile(file, missingImage, firefoxPlan, 0)).toThrow();
  });
});
