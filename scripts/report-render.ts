import assert from 'node:assert/strict';
import { evidenceHash } from './evidence-files.ts';
import { assertDesktopReportScope, projectPublicArtifact, reportBytes, validateDownloadName, type PublicReport, type ReportArtifact } from './report-public.ts';

export const REPORT_BUDGETS = { itemBytes: 16 * 1024 * 1024, payloadBytes: 64 * 1024 * 1024, htmlBytes: 96 * 1024 * 1024 } as const;
export interface ReportBudgets { itemBytes: number; payloadBytes: number; htmlBytes: number }
export const escapeReportHtml = (value: unknown) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const inertJson = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
const short = (value: string) => value.slice(0, 12);
const fmt = (value: number) => value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });

/** Fixed click-only code: no fetch, dynamic HTML, script evaluation or file API. */
export const REPORT_DOWNLOAD_SCRIPT = `(() => {
  'use strict';
  const manifest = JSON.parse(document.getElementById('report-manifest').textContent);
  const payloads = JSON.parse(document.getElementById('report-payloads').textContent);
  const status = document.getElementById('download-status');
  document.addEventListener('click', event => {
    const button = event.target.closest('button[data-artifact]');
    if (!button) return;
    const item = manifest.artifacts.find(item => item.id === button.dataset.artifact && item.embedded);
    if (!item) { status.textContent = '找不到已验证的附件。'; return; }
    let url;
    try {
      const source = manifest.payloads[item.sha256];
      const image = source.kind === 'image' ? document.getElementById(source.elementId) : null;
      const encoded = image ? image.getAttribute('src').slice('data:image/png;base64,'.length) : payloads[item.sha256];
      if (typeof encoded !== 'string') throw new Error('Missing payload');
      const decoded = atob(encoded), bytes = new Uint8Array(decoded.length);
      for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
      if (bytes.length !== item.bytes) throw new Error('Payload length');
      url = URL.createObjectURL(new Blob([bytes], { type: item.mediaType }));
      const link = document.createElement('a'); link.href = url; link.download = item.filename;
      document.body.append(link); link.click(); link.remove();
      status.textContent = '已下载：' + item.filename;
    } catch { status.textContent = '附件解码失败，请使用完整的原始报告文件。'; }
    finally { if (url) setTimeout(() => URL.revokeObjectURL(url), 1000); }
  });
})();`;

export function renderPortableReport(report: PublicReport, inputArtifacts: readonly ReportArtifact[], budgets: ReportBudgets = REPORT_BUDGETS): { html: string; bytes: number; sha256: string; payloadBytes: number; publicIdentity: { bytes: number; sha256: string } } {
  assert.equal(report.version, 2); assertDesktopReportScope(report);
  assert.deepEqual(report.deferredProfiles, ['phone', 'tablet'], 'Mobile adaptation must remain explicitly deferred');
  const artifacts = inputArtifacts.map(item => ({ descriptor: projectPublicArtifact(item.descriptor), bytes: item.bytes }));
  for (const key of Object.keys(REPORT_BUDGETS) as (keyof ReportBudgets)[]) assert(Number.isSafeInteger(budgets[key]) && budgets[key] > 0 && budgets[key] <= REPORT_BUDGETS[key], 'Report budgets may only be reduced');
  const ids = new Set<string>(), names = new Set<string>(), payloads = new Map<string, Buffer>();
  const imagePayloads = new Set<string>(); let payloadBytes = 0;
  for (const { descriptor: item, bytes } of artifacts) {
    assert(/^[A-Za-z0-9._/-]+$/.test(item.id) && !item.id.split('/').some(part => !part || part === '.' || part === '..'), 'Invalid attachment ID');
    assert(!ids.has(item.id), 'Duplicate attachment ID'); ids.add(item.id); validateDownloadName(item.filename);
    const canonicalName = item.filename.normalize('NFC').toLowerCase();
    assert(!names.has(canonicalName), 'Duplicate attachment filename'); names.add(canonicalName);
    assert(Number.isSafeInteger(item.bytes) && item.bytes > 0 && /^[a-f0-9]{64}$/.test(item.sha256));
    if (item.source.kind !== 'static-documentation') assert.equal(item.source.runId, report.run.id, 'Attachment belongs to another run');
    if (item.source.slot) assert(report.slots.some(slot => slot.id === item.source.slot), 'Unknown attachment slot');
    if (item.source.kind !== 'public-projection') assert.deepEqual({ bytes: item.bytes, sha256: item.sha256 }, item.source.identity, 'Source and attachment identities differ');
    if (!item.embedded) { assert(!bytes && !item.preview && item.omittedReason, 'Omitted attachment must be explicit and non-downloadable'); continue; }
    assert(bytes && !item.omittedReason, 'Required embedded payload is missing');
    assert.equal(bytes.length, item.bytes); assert.equal(evidenceHash(bytes), item.sha256, 'Attachment payload changed');
    assert(bytes.length <= budgets.itemBytes, 'Report attachment exceeds the individual budget');
    const previous = payloads.get(item.sha256);
    if (previous) assert(previous.equals(bytes), 'Attachment digest collision');
    else {
      payloadBytes += bytes.length; assert(payloadBytes <= budgets.payloadBytes, 'Report attachments exceed the total budget');
      payloads.set(item.sha256, bytes);
    }
    if (item.preview) {
      assert.equal(item.mediaType, 'image/png'); assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      imagePayloads.add(item.sha256);
    }
  }
  assert(ids.has('report/public-record'), 'Public verification attachment is required');
  const publicBytes = reportBytes(report), publicIdentity = { bytes: publicBytes.length, sha256: evidenceHash(publicBytes) };
  const publicAttachment = artifacts.find(item => item.descriptor.id === 'report/public-record')!;
  assert(publicAttachment.bytes?.equals(publicBytes), 'Public projection does not match its download');
  // Budget checks precede any base64 expansion. Repeated previews and downloads
  // share exactly one carrier for the same verified bytes.
  const encoded: Record<string, string> = {}, carriers: Record<string, { kind: 'image'; elementId: string } | { kind: 'json' }> = {};
  for (const [hash, bytes] of payloads) {
    if (imagePayloads.has(hash)) carriers[hash] = { kind: 'image', elementId: `payload-${hash}` };
    else { carriers[hash] = { kind: 'json' }; encoded[hash] = bytes.toString('base64'); }
  }
  const manifest = { format: 'poster-offline-manifest', version: 2, scope: report.scope, runId: report.run.id, publicIdentity, originalRecordIdentity: report.run.originalRecord,
    artifacts: artifacts.map(item => item.descriptor), payloads: carriers };
  const e = escapeReportHtml;
  const emittedImages = new Set<string>();
  const gallery = artifacts.filter(item => item.descriptor.preview).map(({ descriptor: item, bytes }) => {
    if (emittedImages.has(item.sha256)) return `<p><a href="#payload-${item.sha256}">${e(item.label)}：同一已验证图像</a></p>`;
    emittedImages.add(item.sha256);
    return `<figure id="figure-${e(item.id.replaceAll('/', '-'))}"><img id="payload-${item.sha256}" src="data:image/png;base64,${bytes!.toString('base64')}" alt="${e(item.label)}" loading="lazy"><figcaption>${e(item.label)} · ${e(item.source.kind === 'static-documentation' ? '静态说明' : item.source.slot ?? '本轮性能场景')}</figcaption></figure>`;
  }).join('');
  const slotRows = report.slots.map(slot => `<tr><td>${e(slot.id)}</td><td>${e(slot.browserVersion)}<br><small>${e(slot.process.platform)} / ${e(slot.process.arch)}${slot.networkDiagnostics ? '<br>网络日志已启用（仅 E2E，性能不启用）' : ''}</small></td><td>${slot.viewport.width} × ${slot.viewport.height}</td><td>${slot.checks.length}</td><td class="passed">通过</td></tr>`).join('');
  const performanceRows = report.performance.scenarios.flatMap(scenario => (['drag', 'zoom', 'undo'] as const).map(gesture => {
    const values = scenario.gestures[gesture];
    return `<tr><td>${scenario.count}</td><td>${{ drag: '拖动', zoom: '缩放', undo: '撤销' }[gesture]}</td><td>${values.samples}</td><td>${fmt(values.p50)}</td><td>${fmt(values.p95)}</td><td>${fmt(values.maximum)}</td><td>${scenario.limitMs === null ? '功能完整性' : `p95 &lt; ${scenario.limitMs} ms`}</td></tr>`;
  })).join('');
  const milestones = report.milestones.map(row => `<article id="${row.id}" class="milestone"><div class="eyebrow">${row.id}</div><h3>${e(row.title)}</h3><p>${e(row.description)}</p>${row.delivery ? `<p><a href="${e(row.delivery.prUrl)}" rel="noreferrer">PR #${row.delivery.prNumber}</a> · merge <code>${e(short(row.delivery.merge))}</code></p><p>${e(row.delivery.review.summary)}</p><details><summary>${['M7', 'M8'].includes(row.id) ? '统一收尾身份（同一 PR 与本轮复验）' : '历史里程碑身份（不替代本轮验收）'}</summary><dl><dt>验证 run</dt><dd>${e(row.delivery.validation.runId)}</dd><dt>PR head</dt><dd>${e(row.delivery.head)}</dd><dt>合并提交</dt><dd>${e(row.delivery.merge)}</dd></dl></details>` : '<p class="muted">候选报告；最终 PR 与合并身份由交付步骤核实。</p>'}</article>`).join('');
  const coverage = report.slots.map(slot => `<details><summary>${e(slot.id)}：${slot.checks.length} 项完成</summary><div class="scroll"><table><thead><tr><th>阶段</th><th>结果</th><th>耗时（秒）</th></tr></thead><tbody>${slot.checks.map(check => `<tr><td>${e(check.name)}</td><td class="passed">通过</td><td>${fmt(check.milliseconds / 1000)}</td></tr>`).join('')}</tbody></table></div><p>资源清理：${slot.cleanup.map(row => e(row.resource)).join('、')}，均已结束。</p></details>`).join('');
  const attachments = artifacts.map(({ descriptor: item }) => `<tr><td>${e(item.label)}<br><small>${e(item.filename)}</small></td><td>${fmt(item.bytes / 1024)} KiB</td><td><code title="${item.sha256}">${short(item.sha256)}</code></td><td>${item.embedded ? `<button type="button" data-artifact="${e(item.id)}">下载</button>` : `<small>${e(item.omittedReason)}</small>`}</td></tr>`).join('');
  const hostSample = report.delivery ? `<p>验收取样 ${e(report.delivery.hostSample.at)}：<code>${e(report.delivery.hostSample.sha)}</code>。交付复查 ${e(report.delivery.hostDeliverySample.at)}：<code>${e(report.delivery.hostDeliverySample.sha)}</code>；${report.delivery.hostDeliverySample.assessment === 'unchanged' ? '上游 main 未变化。' : e(report.delivery.hostDeliverySample.summary)}</p>` : '<p>候选验收使用下列固定 Host；最终交付另核验最新 main 取样与准确合并提交。</p>';
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><title>Poster · ${report.kind === 'delivery' ? '优化交付报告' : '候选验证报告'}</title>
<style>*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:#f4f2ec;color:#222d2a;font:16px/1.65 system-ui,-apple-system,'Segoe UI',sans-serif}main{max-width:1220px;margin:auto;padding:48px 26px 90px}header{padding:42px 0 32px;border-bottom:1px solid #c9cfc5}h1{font-size:clamp(34px,6vw,68px);line-height:1.12;margin:12px 0 24px;letter-spacing:-.04em}h2{font-size:28px;margin:0 0 24px}h3{margin:6px 0;font-size:23px}p{max-width:86ch;overflow-wrap:anywhere}a{color:#17624c;text-underline-offset:3px}nav{display:flex;flex-wrap:wrap;gap:12px 24px;margin:24px 0}section{padding:38px 0;border-bottom:1px solid #c9cfc5;scroll-margin-top:16px}.eyebrow{font-size:12px;font-weight:700;letter-spacing:.16em;color:#3e6e5c}.muted,small{color:#5d6e65}.cards,.milestones{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:16px}.card,.milestone{background:#fffef9;padding:24px;border:1px solid #d5dacd;border-radius:12px;min-width:0}.card strong{display:block;font-size:30px}.scroll{overflow-x:auto;max-width:100%}table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;padding:12px 10px;border-bottom:1px solid #d8ddcf;vertical-align:top}th{background:#e8ecdf}td:first-child{max-width:680px;overflow-wrap:anywhere}.passed{color:#126140;font-weight:700}code,dd{overflow-wrap:anywhere}code{font:13px/1.5 ui-monospace,monospace}dl{display:grid;grid-template-columns:130px 1fr;gap:8px}dt{font-weight:600}dd{margin:0;font:13px/1.6 ui-monospace,monospace}details{margin:14px 0;padding:14px 16px;border:1px solid #cdd7c5;border-radius:8px;background:#fafbf5}summary{cursor:pointer;font-weight:600}figure{margin:0 0 26px;padding:12px;background:#fffef9;border:1px solid #d6dacd;border-radius:12px}figure img{display:block;width:100%;height:auto;max-height:900px;object-fit:contain;background:#e6eadf}figcaption{padding:12px 4px 2px;color:#4e6759;font-size:14px}button{border:1px solid #17624c;border-radius:6px;padding:8px 14px;background:#17624c;color:white;font:inherit;cursor:pointer;min-height:44px}button:focus-visible,a:focus-visible,summary:focus-visible{outline:3px solid #bc6e20;outline-offset:3px}.notice{padding:16px 20px;background:#e5edde;border-left:4px solid #4b745b}.gallery{display:grid;gap:20px;grid-template-columns:repeat(auto-fit,minmax(min(100%,440px),1fr))}footer{margin-top:32px;color:#5d6e65}@media(max-width:600px){main{padding:24px 14px 50px}header{padding-top:20px}dl{grid-template-columns:1fr;gap:4px}dd{margin-bottom:10px}th,td{padding:9px 7px}.card,.milestone{padding:18px}h2{font-size:25px}}</style></head>
<body><main><header><div class="eyebrow">POSTER / UNIDOCS · ${report.kind === 'delivery' ? 'DELIVERY' : 'CANDIDATE'}</div><h1>从可编辑海报<br>到完整设计工作流。</h1><p>${report.kind === 'delivery' ? 'M1–M8 在桌面 Web 范围内的实现、审查、合并与准确 main 复验汇总。' : 'M8 候选代码的桌面 Web 验证汇总；此文件不表示最终合并交付完成。'} 证据来自同一轮真实本地 Host 验证；本文件可离线阅读并下载内嵌附件。</p><p>Run <code>${e(report.run.id)}</code> · ${e(report.run.finishedAt)}</p><nav><a href="#result">结果</a><a href="#milestones">里程碑</a><a href="#matrix">浏览器</a><a href="#performance">性能</a><a href="#gallery">截图</a><a href="#coverage">覆盖</a><a href="#boundaries">边界</a><a href="#attachments">附件</a><a href="#identity">版本身份</a></nav></header>
<section id="result"><h2>本轮结果</h2><div class="cards"><div class="card"><strong>${report.run.unit.passed}</strong>单元断言通过；失败 ${report.run.unit.failed}，跳过 ${report.run.unit.skipped}</div><div class="card"><strong>${report.slots.length}</strong>桌面浏览器配置完成</div><div class="card"><strong>${report.performance.sampleCount}</strong>性能样本（${report.performance.warmups} 预热、${report.performance.measured} 正式）</div></div><p class="notice">正式保存、草稿、并发恢复、下载、原生导入导出和旧版本迁移都使用实际 Host 边界。外部模型、真机输入法和读屏器的未验收范围见下方边界。</p></section>
<section id="milestones"><h2>八个里程碑</h2><p>M7 和 M8 合并为一个 PR 统一验收与交付；分别展示能力，共用真实合并与最终验证身份。</p><div class="milestones">${milestones}</div><h3>三轮方案审查</h3>${report.planReviews.map(row => `<details><summary>${e(row.round)} · ${e(row.focus)}</summary><p>${e(row.conclusion)}</p><p>${e(row.changes)}</p></details>`).join('')}</section>
<section id="matrix"><h2>桌面 Web · 三浏览器验收</h2><div class="scroll"><table><thead><tr><th>配置</th><th>实际浏览器 / 平台</th><th>视口</th><th>业务阶段</th><th>结果</th></tr></thead><tbody>${slotRows}</tbody></table></div><p>Chromium、Firefox、WebKit 执行完整桌面业务与键盘流程。手机和平板适配延期，不计为通过，也不阻塞本轮交付；旧窄屏诊断仅作历史记录。</p></section>
<section id="performance"><h2>同轮性能测量</h2><p>${e(report.performance.methodology.description)}</p><p>测量环境：${e(report.performance.machine.platform)} ${e(report.performance.machine.release)}；${report.performance.machine.logicalCpuCount} 个逻辑 CPU，${report.performance.machine.cpuModels.map(e).join('、')}；总内存 ${fmt(report.performance.machine.totalMemoryBytes / 1024 ** 3)} GiB，开始时可用 ${fmt(report.performance.machine.freeMemoryBytesAtStart / 1024 ** 3)} GiB。浏览器 ${e(report.performance.browser.name)} ${e(report.performance.browser.version)}；Node ${e(report.runtime.node)}。</p><div class="scroll"><table><thead><tr><th>元素</th><th>操作</th><th>正式样本</th><th>p50 ms</th><th>p95 ms</th><th>最大 ms</th><th>门槛</th></tr></thead><tbody>${performanceRows}</tbody></table></div><p>冷空白字体字节：${report.performance.scenarios.map(row => `${row.count} 元素场景 ${row.coldBlankFontBytes} B`).join('；')}。原始 ${report.performance.sampleCount} 份采样包含在公开验证附件中。</p></section>
<section id="gallery"><h2>本轮结果与内置素材说明</h2><div class="gallery">${gallery}</div><details><summary>摄影来源与使用条款</summary>${report.mediaSources.map(item => `<p><strong>${e(item.name)}</strong> · ${item.width} × ${item.height}<br>${e(item.terms)}<br><small>${e(item.sourceUrl)}</small><br><code>${e(item.sha256)}</code></p>`).join('')}</details></section>
<section id="coverage"><h2>逐项覆盖</h2><p>以下阶段耗时仅供诊断，不作为交互性能指标。</p>${coverage}</section>
<section id="boundaries"><h2>使用方式与剩余边界</h2><ol>${report.usage.map(item => `<li>${e(item)}</li>`).join('')}</ol><ul>${report.limitations.map(item => `<li>${e(item)}</li>`).join('')}</ul></section>
<section id="attachments"><h2>可携带证据与样本</h2><p>下载从本 HTML 内已验证的字节生成。原始 SVG、PDF 和可编辑设计仅作下载，不在页面内执行；字体许可证随报告保留。未内嵌的重复导出只显示摘要。</p><noscript><p class="notice">正文和图片可在禁用 JavaScript 时阅读。内嵌附件下载需要启用此文件中的固定下载脚本。</p></noscript><p id="download-status" role="status" aria-live="polite"></p><div class="scroll"><table><thead><tr><th>附件</th><th>大小</th><th>SHA-256</th><th>操作 / 省略原因</th></tr></thead><tbody>${attachments}</tbody></table></div></section>
<section id="identity"><h2>版本与验证身份</h2>${hostSample}<dl><dt>Poster commit</dt><dd>${e(report.poster.commit)}</dd><dt>Poster tree</dt><dd>${e(report.poster.tree)}</dd><dt>Poster source</dt><dd>${e(report.poster.source.sha256)}</dd><dt>Host commit</dt><dd>${e(report.host.commit)}</dd><dt>Host source</dt><dd>${e(report.host.source.sha256)}</dd><dt>Host patch</dt><dd>${e(report.host.patchSha256 ?? 'unmanaged')}</dd><dt>Node / pnpm</dt><dd>${e(report.runtime.node)} / ${e(report.runtime.pnpm)}</dd><dt>Playwright</dt><dd>${e(report.runtime.playwright)}</dd><dt>公开记录 SHA</dt><dd>${publicIdentity.sha256}</dd></dl><p>公开记录是白名单投影，摘要与原始内部完成记录分别标识。报告不包含凭据、服务端点、trace/HAR、数据库或原始诊断。</p></section><footer>Poster · 本地验收与离线交付。公共 PR 链接是可选参考，阅读结论和附件不依赖网络。</footer></main>
<script id="report-manifest" type="application/json">${inertJson(manifest)}</script><script id="report-payloads" type="application/json">${inertJson(encoded)}</script><script>${REPORT_DOWNLOAD_SCRIPT}</script></body></html>`;
  const bytes = Buffer.byteLength(html, 'utf8'); assert(bytes <= budgets.htmlBytes, 'Report HTML exceeds its final byte budget');
  return { html, bytes, sha256: evidenceHash(Buffer.from(html)), payloadBytes, publicIdentity };
}
