import nativeCases from '../tests/e2e/required-native-cases.json' with { type: 'json' };
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserProvenance } from './provenance.ts';
import { verifyM6AgentHandoff, type M6HandoffRegistration } from './m6-agent-handoff-summary.ts';
import type { ReadArtifact } from './verification-contract.ts';
import { assertLifecycleEvidence, HANDOFF_RESOURCES, MERGE_BOUNDARY_RESOURCES, MERGE_RESOURCES } from './verification-lifecycle.ts';

export type M6EvidenceManifest = Record<string, { bytes: number; sha256: string }>;
type RecordValue = Record<string, any>;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

// Keep this acceptance inventory independent of executable browser modules.
// A passed status or row count cannot prove that every promised scenario ran.
export const m6MergeStages = [
  'M6 two isolated opaque Host Views load an actual SBlob fixture',
  'M6 stale CAS retains complete B/L before Host-controlled adoption',
  'M6 review persists both field choices and blocks ordinary save and Agent',
  'M6 explicit confirmation commits once and Undo restores only R with original photo bytes',
  'M6 actual Platform success with a lost response remains unknown and cannot blindly replay',
] as const;
export const m6BoundaryStages = [
  'M6 a second remote update rejects confirmation and repeated old-intent adoption without losing B/L',
  'M6 an adopted readBlob failure preserves the source and cannot expose confirmation',
  'M6 an aborted saveRecoveryMerge transaction preserves the last durable review and downloadable source',
  'M6 the actual View controller refuses a 21-page candidate while retaining both valid branches',
  'M6 a real photo deletion versus modification needs explicit structural review and keeps its SBlob reference',
  'M6 conflicting page reorders require an explicit choice and survive a formal save and reopen',
  'M6 competing cross-page photo moves preserve independent edits and original SBlob bytes after explicit review',
] as const;

/** Verify the exact artifacts bound by this run's E2E report before quoting or
 * embedding them. Archive paths may never escape the milestone directory. */
export async function readM6BoundFile(local: string, path: string, manifest: M6EvidenceManifest, readArtifact?: ReadArtifact): Promise<Buffer> {
  assert(/^m6-(?:merge(?:-boundaries)?|host-checks|agent-handoff)\/[A-Za-z0-9._/-]+$/.test(path) && !path.split('/').some(part => part === '.' || part === '..' || !part), 'Invalid M6 evidence path');
  const expected = manifest?.[path]; assert(expected, `Missing M6 evidence identity: ${path}`);
  const bytes = await (readArtifact ? readArtifact(path) : readFile(join(local, 'e2e', path)));
  assert.equal(bytes.length, expected.bytes, `Changed M6 evidence length: ${path}`);
  assert.equal(hash(bytes), expected.sha256, `Changed M6 evidence content: ${path}`);
  return bytes;
}

export async function m6Summary(local: string, checks: { name: string }[], manifest: M6EvidenceManifest,
  provenance: BrowserProvenance, escape: (value: unknown) => string, link: (path: string) => string,
  registration: M6HandoffRegistration, readArtifact?: ReadArtifact): Promise<string> {
  assert(manifest && Object.keys(manifest).length > 0, 'M6 evidence manifest is required');
  for (const path of Object.keys(manifest)) await readM6BoundFile(local, path, manifest, readArtifact);
  const read = async (path: string): Promise<RecordValue> => JSON.parse((await readM6BoundFile(local, path, manifest, readArtifact)).toString('utf8'));
  const merge = await read('m6-merge/evidence.json'), boundaries = await read('m6-merge-boundaries/evidence.json'), host = await read('m6-host-checks/evidence.json');
  assert.equal(merge.status, 'passed'); assert(Array.isArray(merge.checks));
  if (readArtifact) {
    assertLifecycleEvidence(merge.lifecycle, MERGE_RESOURCES, 'M6 merge');
    assertLifecycleEvidence(boundaries.lifecycle, MERGE_BOUNDARY_RESOURCES, 'M6 merge boundaries');
    assert.deepEqual(merge.failures, []); assert.deepEqual(boundaries.failures, []);
    assert.equal(boundaries.finalizedAt, boundaries.lifecycle.finalizedAt);
  }
  assert.equal(boundaries.status, 'passed'); assert(Array.isArray(boundaries.checks));
  assert.deepEqual(merge.checks.map((row: RecordValue) => row.name), [...m6MergeStages], 'M6 merge stages incomplete, duplicated or out of order');
  assert.deepEqual(boundaries.checks.map((row: RecordValue) => row.name), [...m6BoundaryStages], 'M6 boundary stages incomplete, duplicated or out of order');
  const expectedUiStages: readonly string[] = [...m6MergeStages, ...m6BoundaryStages];
  assert.deepEqual(checks.filter(check => expectedUiStages.includes(check.name)).map(check => check.name), expectedUiStages,
    'M6 UI evidence must match every completed E2E stage once and in order');
  assert.equal(host.status, 'passed'); assert.equal(host.passed, true); assert.equal(host.fullHostE2e, false);
  assert.deepEqual(host.provenance, provenance, 'M6 fault tests must identify the same Host, runtime and browser');
  assert(Array.isArray(host.checks)); assert.deepEqual(host.caseNames, nativeCases, 'M6 native case inventory incomplete, duplicated or out of order');
  assert.deepEqual(host.caseNames, host.checks.map((row: RecordValue) => row.name));
  assert.equal(new Set(host.caseNames).size, host.caseNames.length);
  for (const row of host.checks) { assert.equal(row.passed, true); assert.deepEqual(row.errors, []); }
  assert.deepEqual(host.errors, []);
  assert.equal(host.bundle.sha256, manifest['m6-host-checks/harness.js']?.sha256);
  assert.equal(host.bundle.bytes, manifest['m6-host-checks/harness.js']?.bytes);
  const unknown = merge.checks.find((row: RecordValue) => row.explicitReconciliation === true);
  assert(unknown && unknown.preservedUnknown === true && unknown.noDuplicateVersion === true);
  assert.deepEqual(unknown.responseLoss, { lost: 1, actualSuccess: true });
  const handoff = await verifyM6AgentHandoff(path => readM6BoundFile(local, path, manifest, readArtifact), checks, provenance, registration);
  if (readArtifact) {
    assertLifecycleEvidence(handoff.lifecycle, HANDOFF_RESOURCES, 'M6 Agent handoff');
    for (const field of ['failures', 'unexpected', 'cleanupErrors', 'fixtureErrors']) assert.deepEqual(handoff[field], []);
    assert.equal(handoff.finalizedAt, handoff.lifecycle.finalizedAt);
  }
  const image = async (path: string) => `data:image/png;base64,${(await readM6BoundFile(local, path, manifest, readArtifact)).toString('base64')}`;
  const [review, reconciled] = await Promise.all([image('m6-merge/two-field-review.png'), image('m6-merge/unknown-explicit-reconciliation.png')]);
  return `<section><div class="section-label">M6 / MERGE AND AGENT</div><h2>保留两份修改，再确认要保存的合并结果。</h2>
<p>本轮真实 Host 验收通过 ${merge.checks.length + boundaries.checks.length} 项双窗口检查：旧基版与本地内容先持久保留，受控打开正式最新版本，再审查字段选择、完整页面预览和图片资源。明确确认后由 Host CAS 提交；合并撤销只回到本次远端版本。</p>
<img class="wide-shot" src="${review}" alt="真实 Host 的两字段合并审查与完整候选页面预览">
<p>另一次验收在 Platform 已真实保存后丢弃成功响应。旧窗口保持未知状态、备份及 Agent 限制；重新打开并明确核对相同正式内容后恢复编辑，没有新增重复正式版本。旧未知记录继续保留，不把内容相同当作该次尝试成功的证明。</p>
<img class="wide-shot" src="${reconciled}" alt="未知提交经过明确正式内容核对后的真实编辑器">
<p>边界验收覆盖第二次远端更新、过期重开、采用后图片读取失败、真实合并记录写事务中止、合并后超过20页、照片删除/修改冲突、双边页序重排及同一照片的跨页归属冲突。失败时保留原始恢复包并限制提交；初载图片读取失败须先由 Host 重试，恢复界面载入后再验证备份下载。故障注入只拒绝读取或中止事务，不替换成功结果。</p>
<p>独立组件故障测试通过 ${host.checks.length} 项，使用同一份 Host 源码、真实 ${escape(provenance.browser.name)} IndexedDB、Web Locks 与 Web Crypto；Platform 响应及 CAS 上传为明确测试夹具，未计作真实 Host UI 检查。覆盖存储回滚、作用域与容量、修订竞争、取消和重复请求、提交锁、未知结果及连接更换。</p>
<p>另通过 ${handoff.cases.length} 项实际 Host/Operator 检查：完整新草稿与在途保存后的新编辑先正式保存；输入未完成、保存失败、旧基版冲突和连接替换阻止不完整交接。两条模板操作经过实际 SDK 工具调度、CAS 提交和正式快照／照片读回。摘要重新核对原始文件、文档与线程、正式版本、工具工作副本计数、检查摘要和照片字节。</p>
<p>这些 Agent 轮次使用明确的 localhost 确定性模型 fixture；实际 Host、Operator、工具结果与 CAS 提交没有被替换。检查只证明对应工作副本的结构与确定性文字排版，不代表视觉批准或外部模型输出验收；外部模型配置仍是独立依赖。当前功能是乐观并发合并，不含实时光标协作。</p>
<details><summary>本轮恢复与 Agent 验收记录</summary><div class="links"><a href="${link('e2e/m6-merge/evidence.json')}">真实 Host 合并记录</a><a href="${link('e2e/m6-merge-boundaries/evidence.json')}">真实 Host 故障边界</a><a href="${link('e2e/m6-host-checks/evidence.json')}">组件故障记录</a><a href="${link('e2e/m6-agent-handoff/evidence.json')}">实际 Agent 交接与模板记录</a></div><pre class="code">${escape(JSON.stringify({ merge, boundaries, host, handoff }, null, 2))}</pre></details></section>`;
}
