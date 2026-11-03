import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { M5_CAPACITY_FIXTURE, M5_LOSSLESS_CAPACITY_FIXTURE } from '../tests/fixtures/m5/pdf-capacity-scene.js';
import type { ReadArtifact } from './verification-contract.ts';
import type { Engine } from '../tests/e2e/browser-profiles.js';

type Row = Record<string, any>;
export type M5EvidenceManifest = Record<string, { bytes: number; sha256: string }>;
export interface M5BatchPlan { total: number; pageGroups: number[][] }

/** Native JPEG encoders may partition the same frozen pages differently. The
 * canonical Chromium oracle remains fixed; every engine must retain all pages. */
export function assertM5BatchPlan(value: unknown, engine: Engine): asserts value is M5BatchPlan {
  assert(['chromium', 'firefox', 'webkit'].includes(engine), 'Unknown M5 evidence engine');
  const plan = value as M5BatchPlan;
  assert(plan && Number.isSafeInteger(plan.total) && plan.total >= 2 && plan.total <= M5_CAPACITY_FIXTURE.pageCount, 'Missing or invalid M5 batch plan');
  assert(Array.isArray(plan.pageGroups) && plan.pageGroups.length === plan.total, 'M5 plan total differs from its groups');
  for (const group of plan.pageGroups) assert(Array.isArray(group) && group.length > 0 && group.every(Number.isSafeInteger), 'Invalid M5 page group');
  assert.deepEqual(plan.pageGroups.flat(), Array.from({ length: M5_CAPACITY_FIXTURE.pageCount }, (_, index) => index + 1), 'M5 plan must contain every frozen page exactly once in order');
  if (engine === 'chromium') assert.deepEqual(plan.pageGroups, [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]], 'Canonical Chromium M5 plan must remain three groups of four');
}

export function m5BatchPlanFromUi(button: string, summary: string, groups: string[], engine: Engine): M5BatchPlan {
  const match = /^确认并下载全部 ([1-9]\d*) 个 PDF$/.exec(button.trim()); assert(match, 'Missing M5 ready button');
  const total = Number(match[1]);
  assert.equal(summary.trim(), `${total} 个 PDF · 每个不超过 16 MiB`, 'M5 summary and ready button disagree');
  const pageGroups = groups.map(text => {
    assert(text.trim().startsWith('页面 '), 'Missing M5 preflight page list');
    return text.trim().slice('页面 '.length).split('、').map(label => {
      const page = /^([1-9]\d*) · capacity-([1-9]\d*)$/.exec(label); assert(page && page[1] === page[2], 'Invalid M5 preflight page label');
      return Number(page[1]);
    });
  });
  const plan = { total, pageGroups }; assertM5BatchPlan(plan, engine); return plan;
}

/** The independent parser's dimensions identify pages, rather than trusting
 * the UI labels or the serialized originalPages declaration alone. */
export function assertM5BatchFile(file: Row, inspection: Row, plan: M5BatchPlan, index: number): void {
  const pages = plan.pageGroups[index]; assert(pages, 'Unexpected M5 batch file');
  assert(Number.isSafeInteger(file.byteLength) && file.byteLength > 0 && file.byteLength <= 16 * 1024 * 1024, 'M5 PDF exceeds the file limit');
  assert.deepEqual(file.originalPages, pages, 'M5 PDF pages differ from the confirmed plan');
  assert.equal(inspection.pages.length, pages.length); assert.equal(inspection.images.length, pages.length);
  inspection.pages.forEach((page: Row, offset: number) => {
    assert.deepEqual(page.boxesPt.MediaBox, [0, 0, (319 + pages[offset]) * .75, 180], 'Independent PDF page dimensions prove exact order');
    assert.equal(page.imagePlacements.length, 1);
  });
  for (const image of inspection.images) {
    assert.deepEqual([image.width, image.height], [M5_CAPACITY_FIXTURE.width, M5_CAPACITY_FIXTURE.height]);
    assert.deepEqual(image.filters, ['/DCTDecode']); assert.equal(image.colorSpace, '/DeviceRGB');
    assert.equal(image.softMask, null); assert.equal(image.fullyDecoded, true);
  }
}
const stages = {
  'm5-print-export': [
    'M5 default Host PDF retains vector objects and outlined text with independent whole-page rendering',
    'M5 print-ready settings produce 210 mm physical width, 3 mm bleed and visible crop marks',
    'M5 low-resolution source warns before confirmation and remains a real source image in the PDF',
    'M5 cancelling ready preflight preserves settled Host draft, formal snapshot and both history branches',
    'M5 required 300 DPI shadow export paints the effect at measured raster density',
    'M5 print acceptance restores the incoming saved design',
  ],
  'm5-pdf-rpc': [
    'M5 real Host PDF RPC transfers a single vector PDF and downloads an independently verified file',
    'M5 low source DPI rejects the real Host PDF RPC, shows the Host notice and downloads nothing',
    'M5 ready UI PDF task rejects concurrent Host RPC; real cancellation releases the task for a successful RPC',
    'M5 RPC acceptance restores the incoming saved design and removes its protocol observer',
  ],
  'm5-pdf-batches': [
    'M5 real Host exports twelve frozen capacity pages as independently parsed PDF batches',
    'M5 cancellation while the first actual Host response is pending completes exactly one planned download without retry',
    'M5 connection replacement by version switch stops the old batch task and leaves the new current View usable',
    'M5 one legal page with five real photos fails the actual preflight with zero Host PDF requests or downloads',
    'M5 batch acceptance restores the incoming saved design',
  ],
};
const fileCounts: Record<string, readonly number[]> = { 'm5-print-export': [1, 1, 1, 0, 1, 0], 'm5-pdf-rpc': [1, 0, 1, 0], 'm5-pdf-batches': [3, 1, 1, 0, 0] };
export function m5StagePdfFiles(directory: string, index: number, row: Row, engine: Engine = 'chromium'): Row[] {
  let expected = fileCounts[directory]?.[index]; assert(expected !== undefined, 'Unknown M5 output stage');
  if (directory === 'm5-pdf-batches' && index < 3) {
    assertM5BatchPlan(row.plan, engine);
    if (index === 0) expected = row.plan.total;
  }
  const files: Row[] = row.files ?? (row.file ? [{ file: row.file, sha256: row.sha256 }] : []);
  assert(Array.isArray(files)); assert.equal(files.length, expected, 'M5 stage PDF output records missing or unexpected');
  return files;
}

export function assertM5BatchStages(batches: Row[], engine: Engine): void {
  assert.equal(batches.length, 5);
  for (const index of [0, 1, 2]) assertM5BatchPlan(batches[index].plan, engine);
  const plan = batches[0].plan as M5BatchPlan, total = plan.total;
  for (const index of [1, 2]) assert.deepEqual(batches[index].plan, plan, 'Unchanged M5 input/settings must retain the confirmed plan');
  assert.deepEqual(batches[0].outcome, { status: 'completed', completed: total, total });
  assert.match(batches[0].status, new RegExp(`^PDF 导出完成 · (?:当前草稿|正式版本 v\\d+)，已完成 ${total}/${total} 个文件的下载请求。$`));
  assert.deepEqual(batches[1].outcome, { status: 'cancelled', completed: 1, total });
  assert.equal(batches[1].status, `PDF 导出已取消，已完成 1/${total} 个文件的下载请求。`);
  assert.equal(batches[2].oldResponse.attemptedExactlyOnce, true); assert.equal(batches[2].oldResponse.actualPortCloseObserved, true);
  assert.equal(batches[2].oldHostPdfRequests, 1); assert(batches[2].newViewNativeExport);
  assert.deepEqual(batches[3].outcome, { status: 'failed', completed: 0, total: 0 }); assert.equal(batches[3].actualHostPdfRequests, 0);
  const singletonFixture = engine === 'webkit' ? M5_LOSSLESS_CAPACITY_FIXTURE : M5_CAPACITY_FIXTURE;
  assert.deepEqual(batches[3].singletonFixture, singletonFixture, 'M5 singleton fixture differs from the trusted engine contract');
  assert.equal(batches[3].native.sourcePngBytes, singletonFixture.pngBytes);
  assert.equal(batches[3].native.sourcePngSha256, singletonFixture.pngSha256);
  for (const message of [/PDF 导出未完成/, /尚未下载文件/, /PDF 超过文件上限/]) assert.match(batches[3].alert, message);
  assert.equal(batches[4].restoredSavedSnapshot, true);
  [total, 1, 1, 0].forEach((count, index) => {
    const row = batches[index], files = m5StagePdfFiles('m5-pdf-batches', index, row, engine);
    assert.equal(row.actualDownloads, count); assert.equal(row.unchangedDesignAndVersion, true);
    assert.equal(row.protocol.requests.length, count); assert.equal(row.protocol.duplicatePdfRequests, 0);
    files.forEach((file, fileIndex) => {
      assert.deepEqual(file.originalPages, plan.pageGroups[fileIndex], 'M5 file groups differ from the confirmed plan');
      assert(Number.isSafeInteger(file.byteLength) && file.byteLength > 0 && file.byteLength <= 16 * 1024 * 1024, 'M5 PDF exceeds the file limit');
      assert.deepEqual(row.protocol.requests[fileIndex], { filename: file.filename, contentType: 'application/pdf', byteLength: file.byteLength });
    });
    assert.equal(row.protocol.prototypeRestored, true); assert.equal(row.protocol.closeMethodRestored, true);
    assert.equal(typeof row.protocol.handlerClearedByNativeClose, 'boolean');
    assert.equal(row.protocol.handlerRestored, !row.protocol.handlerClearedByNativeClose, 'M5 handler cleanup must retain its actual restored or native-closed state');
    if (row.protocol.handlerClearedByNativeClose) {
      assert.equal(index, 2, 'Only connection replacement may clear the M5 handler by native close');
      assert(Number.isSafeInteger(row.protocol.portCloseCalls) && row.protocol.portCloseCalls > 0, 'M5 native handler clearing requires an observed port close');
    }
    assert.equal(row.protocol.observationError, null);
    assert.equal(row.protocol.listenerAttached, false); assert.equal(row.protocol.holding, false); assert.equal(row.protocol.armed, false);
  });
  assert.deepEqual(batches[0].files.flatMap((file: Row) => file.originalPages), Array.from({ length: M5_CAPACITY_FIXTURE.pageCount }, (_, index) => index + 1));
  for (const index of [1, 2]) {
    assert.equal(batches[index].protocol.holdObserved, true); assert.equal(batches[index].protocol.heldResponseWasSuccessful, true);
    assert.equal(batches[index].protocol.forwardAttempts, 1); assert.equal(batches[index].files[0].sha256, batches[0].files[0].sha256);
  }
}

/** Hashes come from the E2E report, which verify.ts binds to this exact run. */
export async function readM5BoundFile(local: string, path: string, manifest: M5EvidenceManifest, readArtifact?: ReadArtifact): Promise<Buffer> {
  assert(/^m5-(?:print-export|pdf-rpc|pdf-batches)\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(path)
    && !path.split('/').includes('..'), 'Invalid M5 evidence path');
  const expected = manifest?.[path]; assert(expected, `Missing M5 evidence identity: ${path}`);
  const bytes = await (readArtifact ? readArtifact(path) : readFile(join(local, 'e2e', path)));
  assert.equal(bytes.length, expected.bytes, `M5 evidence size changed: ${path}`);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected.sha256, `M5 evidence changed: ${path}`);
  return bytes;
}

/** Never publish new PDF capabilities from a partial suite or stale PDF samples. */
export async function m5Summary(local: string, checks: { name: string }[], manifest: M5EvidenceManifest,
  escape: (value: unknown) => string, link: (path: string) => string, readArtifact?: ReadArtifact, engine: Engine = 'chromium'): Promise<string> {
  const names = Object.values(stages).flat();
  assert.deepEqual(checks.filter(row => row.name.startsWith('M5 ')).map(row => row.name).sort(), [...names].sort(), 'M5 stages incomplete or duplicated');
  const bound = (path: string) => readM5BoundFile(local, path, manifest, readArtifact);
  const suites: Record<string, Row> = {}, pdfLinks: string[] = [];
  for (const [directory, required] of Object.entries(stages)) {
    const suite = JSON.parse((await bound(`${directory}/evidence.json`)).toString('utf8')) as Row;
    assert.equal(suite.status, 'passed'); assert.deepEqual(suite.checks.map((row: Row) => row.name), required);
    if (directory === 'm5-pdf-batches') assertM5BatchStages(suite.checks, engine);
    suites[directory] = suite;
    for (const [index, row] of (suite.checks as Row[]).entries()) {
      const files = m5StagePdfFiles(directory, index, row, engine);
      for (const [fileIndex, file] of files.entries()) {
        assert.equal(file.file, basename(file.file)); assert(/^[A-Za-z0-9_.-]+\.pdf$/.test(file.file));
        const path = `${directory}/${file.file}`, bytes = await bound(path);
        assert(bytes.length <= 16 * 1024 * 1024); assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256);
        if (file.byteLength !== undefined) assert.equal(bytes.length, file.byteLength);
        if (directory === 'm5-pdf-batches') assert.deepEqual(row.protocol.requests[fileIndex],
          { filename: file.filename, contentType: 'application/pdf', byteLength: bytes.length });
        const inspection = JSON.parse((await bound(path.replace(/\.pdf$/, '.inspection.json'))).toString('utf8')) as Row;
        for (const field of ['strictParse', 'allXrefObjectsResolved', 'allStreamsDecoded']) assert.equal(inspection[field], true);
        assert.equal(inspection.status, 'passed'); assert.equal(inspection.profile, 'poster-pdf-1.4');
        assert.deepEqual(inspection.input, { name: file.file, byteLength: bytes.length, sha256: file.sha256 });
        assert.equal(inspection.tools.pypdf, '6.10.0'); assert.equal(inspection.tools.Pillow, '12.3.0');
        if (directory === 'm5-pdf-batches') assertM5BatchFile(file, inspection, row.plan, fileIndex);
        assert.equal(inspection.pages.length, file.originalPages?.length ?? 1);
        if (file.originalPages) {
          inspection.pages.forEach((page: Row, index: number) => assert.deepEqual(page.boxesPt.MediaBox,
            [0, 0, (319 + file.originalPages[index]) * .75, 180]));
        }
        pdfLinks.push(`<a href="${link(`e2e/${path}`)}">${escape(file.file)} · ${(bytes.length / 1024 / 1024).toFixed(2)} MiB</a>`);
      }
    }
  }
  const print = suites['m5-print-export'].checks as Row[], rpc = suites['m5-pdf-rpc'].checks as Row[], batches = suites['m5-pdf-batches'].checks as Row[];
  assert.equal(print[0].counts.imageResources, 0); assert.equal(print[0].counts.fontResources, 0); assert(print[0].counts.pathPaints >= 3);
  assert(print[0].rendering.meanRgbDelta < 1); assert.equal(print[0].confirmationWithheldDownloads, 0);
  assert.equal(print[1].rendering.marks.length, 8); assert(print[1].rendering.marks.every((mark: Row) => mark.darkPixels > 0));
  assert(Math.abs(print[2].independentMinimumDpi - 12) < .05);
  assert(print[3].undoDepth > 0 && print[3].redoDepth > 0); assert.equal(print[3].downloadsDuringPreflightAndCancel, 0);
  assert(print[4].minimumDpi.length > 0 && print[4].minimumDpi.every((value: number) => Math.abs(value - 300) < .05));
  assert.equal(print[5].restoredSavedSnapshot, true);
  assert.equal(rpc[0].response.status, 'fulfilled'); assert.equal(rpc[0].actualDownloads, 1);
  assert.equal(rpc[1].response.status, 'rejected'); assert.equal(rpc[1].actualDownloads, 0);
  assert.equal(rpc[1].response.expectedReasonMatched, true);
  assert.equal(rpc[1].expectedRpcRejectionReason, 'PDF 包含需要确认的预检提示，请在海报编辑器中查看并确认导出');
  assert.equal(rpc[2].busyResponse.status, 'rejected'); assert.equal(rpc[2].responseAfterCancellation.status, 'fulfilled');
  assert.equal(rpc[2].busyResponse.expectedReasonMatched, true);
  assert.equal(rpc[2].expectedRpcRejectionReason, '此海报已有 PDF 导出任务，请等待完成或取消');
  for (const index of [1, 2]) assert.equal(rpc[index].actualHostNotice, '操作没有成功，请稍后再试。');
  assert.equal(rpc[2].downloadsWhileReadyOrCancelling, 0); assert.equal(rpc[2].actualDownloadsAfterCancellation, 1);
  assert.equal(rpc[3].restoredSavedSnapshot, true); assert.equal(rpc[3].protocolObserverRemoved, true);
  assert.deepEqual(suites['m5-pdf-batches'].fixture, M5_CAPACITY_FIXTURE);
  const total = (batches[0].plan as M5BatchPlan).total;
  const image = async (path: string) => `data:image/png;base64,${(await bound(path)).toString('base64')}`;
  const [printImage, batchesImage] = await Promise.all([image('m5-print-export/print-210mm-preflight.png'), image('m5-pdf-batches/three-batches-preflight.png')]);
  return `<section><div class="section-label">M5 / PDF &amp; PRINT PREPARATION</div><h2>保留矢量，按实际尺寸输出。</h2>
<p>支持的图形保留矢量，v4 文字转换为共享排版引擎的字形轮廓。旧版文字、阴影、模糊和不支持的效果采用局部栅格替换；与区域相交的完整图形及阴影也纳入其中，链式重叠可能扩大到整页。半透明或渐变页面背景遇到此类效果时采用整页替换，预检列出实际覆盖率和原因。导出使用固定快照；两遍实际序列化核对每页和整文件摘要，单个文件不超过 16 MiB。</p>
<div class="two"><figure><img class="wide-shot" src="${printImage}" alt="本轮真实 Host 的210毫米、300 DPI、出血和裁切标记预检"><figcaption>真实物理尺寸与印刷预设</figcaption></figure><figure><img class="wide-shot" src="${batchesImage}" alt="本轮真实 Host 的12页${total}文件PDF预检"><figcaption>按原页面顺序分为${total}个文件</figcaption></figure></div>
<p>本轮全部 PDF 样本经独立 pypdf 严格解析，矢量与印刷样本另经 Poppler 渲染：纯矢量页与 Host PNG 整图平均 RGB 通道差为 ${escape(print[0].rendering.meanRgbDelta)}；核对 210 mm 成品宽、3 mm 出血、八处裁切标记，阴影图像实测约 300 DPI。16 px 源图在放大使用时报告 12 DPI，确认前没有下载。</p>
<p>固定 12 页图片夹具产生${total}个真实下载，页码连续且无遗漏。首个 Host 下载请求等待返回时取消，真实结果为已完成 1/${total}，后${total - 1}份未发起。版本历史切换关闭旧连接，新 View 可继续导出；已发起的文件不会被取消撤回。单页超限明确失败并保留设计。取消还核对实际持久草稿、正式快照、资源与撤销/重做分支。</p>
<p>RPC 验收通过一次请求参数驱动调用真实 Host 通道，保留其响应、通知和下载处理；Host 的“下载源码”界面本身没有 PDF 格式选择器。无警告的单文件可返回，低分辨率提示和并发 UI 任务在协议中返回明确拒绝原因。当前 Host 将这类错误显示为“操作没有成功，请稍后再试。”；具体 PDF 预检提示需在编辑器查看。</p>
<div class="note"><strong>输出边界</strong><p>RGB PDF 1.4，不提供 CMYK、ICC 转换或 PDF/X。文字转曲后需用原生文件继续编辑。照片质量只影响不透明照片；提高 DPI 不会补足源图细节。64 MiB 账本约束应用显式持有的工作分配，不代表浏览器、GPU、原生编码器、解码器或 WASM 的总内存。单页超过文件或工作预算时拒绝，不自动删除效果或降低 DPI。</p></div>
<details><summary>本轮 PDF 样本与完整验收记录</summary><div class="links">${pdfLinks.join('')}</div><pre class="code">${escape(JSON.stringify(suites, null, 2))}</pre></details></section>`;
}
