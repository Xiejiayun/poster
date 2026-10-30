import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import type { ReadArtifact } from './verification-contract.ts';
import { assertLifecycleEvidence, M4_DESIGN_RESOURCES } from './verification-lifecycle.ts';

type Row = Record<string, unknown>;
/** Require this run's M4 evidence before presenting the new capabilities. */
export async function m4Summary(root: string, local: string, stages: { name: string }[], escape: (value: unknown) => string, engine: 'chromium' | 'firefox' | 'webkit' = 'chromium', readArtifact?: ReadArtifact): Promise<string> {
  const read = readArtifact ?? ((path: string) => readFile(join(local, 'e2e', path)));
  const design = JSON.parse((await read('m4-design/evidence.json')).toString('utf8')) as { restoredBaseline: boolean; checks: Row[]; lifecycle?: unknown; status?: string; failures?: unknown; finalizedAt?: string };
  if (readArtifact) {
    assertLifecycleEvidence(design.lifecycle, M4_DESIGN_RESOURCES, 'M4 design');
    assert.equal(design.status, 'passed'); assert.deepEqual(design.failures, []); assert.equal(design.finalizedAt, design.lifecycle.finalizedAt);
  }
  const migration = JSON.parse((await read('m4-migration/evidence.json')).toString('utf8')) as { fixtureSetSha256: string; checks: Row[] };
  const manifest = JSON.parse(await readFile(join(root, 'tests/fixtures/v3/manifest.json'), 'utf8')) as { fixtureSetSha256: string; files: unknown[] };
  const one = (rows: Row[], key: string, value: string): Row => { const matches = rows.filter(row => row[key] === value); assert.equal(matches.length, 1, `Missing/duplicate M4 evidence: ${value}`); return matches[0]; };
  const truth = (row: Row, fields: string[]) => { for (const field of fields) assert.equal(row[field], true, `M4 evidence: ${field}`); };
  assert.equal(stages.filter(stage => stage.name.startsWith('M4 ')).length, 19);
  assert.equal(design.restoredBaseline, true); assert.equal(design.checks.length, 5);
  const font = one(design.checks, 'feature', 'font-only'); truth(font, ['actualSBlob', 'restrictedEmbeddingRejected', 'exactNativeBytes']);
  const source = await readFile(join(root, 'packages/view-poster/assets/fonts/DMSans-Regular.ttf'));
  assert.equal(font.byteLength, source.length); assert.equal(font.sha256, createHash('sha256').update(source).digest('hex'));
  truth(one(design.checks, 'feature', 'rich-text-and-arc'), ['copiedTextPreserved']);
  const paints = one(design.checks, 'feature', 'paths-and-paint'); truth(paints, ['atomicUnsupportedSvg']);
  assert.deepEqual(paints.blendModes, ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten']);
  truth(one(design.checks, 'feature', 'group-and-clipboard'), ['nativeClipboardEvents']);
  const pixels = one(design.checks, 'feature', 'offline-exports'); truth(pixels, ['offline']); assert.equal(pixels.localFontsDisabled, engine === 'chromium', 'Local font disabling is a Chromium CDP capability, never a portable claim');
  assert.equal(pixels.textNodes, 0); assert.equal(pixels.fontFaces, false); assert.equal(pixels.deviceFonts, 0);
  assert(typeof pixels.meanDelta === 'number' && pixels.meanDelta < 1); assert(typeof pixels.textMeanDelta === 'number' && pixels.textMeanDelta < 4);
  assert(pixels.multiPageSvg && typeof pixels.multiPageSvg === 'object');
  const multiPageSvg = pixels.multiPageSvg as Row;
  truth(multiPageSvg, ['allOutlined', 'uploadedFontPathsMatch', 'afterRestoreMatches']); assert.equal(multiPageSvg.pageCount, 2);
  assert.equal(multiPageSvg.file, 'm4-design/m4-multi-page-svg.zip');
  const svgArchive = await read('m4-design/m4-multi-page-svg.zip');
  assert.equal(multiPageSvg.sha256, createHash('sha256').update(svgArchive).digest('hex'));
  const svgNames = Object.keys(unzipSync(svgArchive)); assert.equal(svgNames.length, 2);
  assert.deepEqual(multiPageSvg.filenames, svgNames);
  assert.equal(migration.fixtureSetSha256, manifest.fixtureSetSha256); assert.equal(migration.checks.length, 20);
  assert.equal(one(migration.checks, 'name', 'fixed-input-identity').files, manifest.files.length);
  for (const name of ['v3-complete', 'v3-saved-only', 'v3-provenance-only', 'v3-from-v1', 'recovery-v3', 'recovery-v3-from-v1']) truth(one(migration.checks, 'name', name), ['freshCookieOnlyReopen']);
  for (const name of ['v3-complete', 'v3-saved-only', 'v3-provenance-only', 'v3-from-v1', 'recovery-v3', 'recovery-v3-from-v1', 'native-v3', 'clipboard-v3', 'component-v3']) truth(one(migration.checks, 'name', `${name}-explicit-review`), ['cancelledWithoutMutation', 'explicitUncheckedConfirmation']);
  truth(one(migration.checks, 'name', 'native-file-provenance'), ['realFormalSBlobReopen']);
  assert.deepEqual(one(migration.checks, 'name', 'downgrade-v4-v3-atomic').boundaries, ['native', 'recovery', 'component', 'clipboard']);
  assert.deepEqual(one(migration.checks, 'name', 'unknown-v5-atomic').boundaries, ['native', 'component', 'recovery-envelope', 'recovery-scene', 'clipboard']);
  truth(one(migration.checks, 'name', 'unknown-draft-atomic'), ['authoritativeVersionUnchanged']);
  const image = `data:image/png;base64,${(await read('m4-design/m4-composition.png')).toString('base64')}`;
  return `<section><div class="section-label">M4 / TEXT, FONTS &amp; DRAWING</div><h2>分段文字、品牌字体和可编辑曲线。</h2><p>v4 提供中文与拉丁分段样式、单行圆弧文字、用户字体上传、贝塞尔节点、线性/径向渐变与六种叶元素混合模式。画布、文字检查和 SVG 共享固定引擎的字形轮廓；原生文件保留可编辑文字和字体源。</p><img class="wide-shot" src="${image}" alt="本轮真实 Host 的 M4 富文本、圆弧、路径与混合模式验收设计"><p>本轮实际上传字体经过权限拒绝、SBlob 保存、重开与原生文件逐字节回读；包含上传字体的双页 SVG ZIP 逐页核对真实引擎轮廓。中文范围、组合变换、样式复制和真实浏览器剪贴板继续保留编辑结构。${engine === 'chromium' ? '禁用网络和设备字体后' : '禁用网络后（此引擎没有 Chromium 的设备字体 CDP 开关）'}，Canvas/SVG 全图平均通道差为 ${escape(pixels.meanDelta)}，文字区域为 ${escape(pixels.textMeanDelta)}。</p><p>本轮核对全部 ${manifest.files.length} 个冻结 v3 文件的身份，包含载荷、字体、许可证及历史截图；另在独立旧类型中回放四类草稿，并迁入两个原始恢复包，核验完整历史、来源和资源。旧版迁入 v4 必须先预览并确认，因为新排版可能改变换行；取消、降级和未知版本拒绝均保留当前内容。</p><p>用户字体只支持单面单色 TTF/OTF/WOFF2，变量字体使用默认实例；原始字体 4 MiB、解码 16 MiB、8 个源及 64 个实例，图片与字体完整历史共用 6 MiB。组仅正常混合，SVG 导入限受支持路径子集。PDF 与印刷准备见本轮 M5 验收；三方合并见本轮 M6 验收。手机和平板入口的实测结果见本轮 M7 矩阵。</p><details><summary>本轮 M4 设计与迁移证据</summary><pre class="code">${escape(JSON.stringify({ design, migration }, null, 2))}</pre></details></section>`;
}
