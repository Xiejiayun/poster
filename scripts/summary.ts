import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { join, relative, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { registrationArtifacts } from './register.ts';
import { workerArtifactDigest } from './build-text-runtime.ts';
import { m4Summary } from './m4-summary.ts';
import { m5Summary } from './m5-summary.ts';
import { m6Summary } from './m6-summary.ts';
import { assertM3MigrationDocumentIdentity } from './m3-summary-identity.ts';
import { assertSourcesUnchanged, verificationDirectory, type VerificationRecord } from './verify.ts';
import { assertBrowserProvenance, assertHostUnchanged, assertRuntimeUnchanged } from './provenance.ts';

const root = resolve(import.meta.dirname, '..');
const local = verificationDirectory(root);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const reportBytes = await readFile(join(local, 'e2e/report.json'));
const unitBytes = await readFile(join(local, 'unit-results.json'));
const report = JSON.parse(reportBytes.toString('utf8'));
const unit = JSON.parse(unitBytes.toString('utf8'));
const checks = JSON.parse(await readFile(join(local, 'verification.json'), 'utf8')) as VerificationRecord;
await assertSourcesUnchanged(root, checks.source);
assertBrowserProvenance(checks.environment, report.provenance);
await assertHostUnchanged(root, checks.environment?.host);
await assertRuntimeUnchanged(root, checks.environment?.runtime);
const requiredSteps = ['typecheck', 'unit', 'build', 'registration', 'e2e'];
if (!['verified', 'complete'].includes(checks.status) || !report.passed || !unit.success || unit.numTotalTests < 1
  || requiredSteps.some(name => !checks.steps.some(step => step.name === name && step.exitCode === 0 && step.finishedAt))) {
  throw new Error('Cannot publish a passing summary from incomplete verification; run pnpm verify');
}
if (checks.evidence?.unit !== sha(unitBytes) || checks.evidence?.e2e !== sha(reportBytes)
  || unit.startTime < Date.parse(checks.startedAt) || Date.parse(report.startedAt) < Date.parse(checks.startedAt)) {
  throw new Error('Verification evidence belongs to another run; run pnpm verify');
}
const artifacts = await registrationArtifacts(root);
const graphBytes = await readFile(join(local, 'view-code-graph.json'));
if (checks.evidence?.viewGraph !== sha(graphBytes) || sha(await readFile(join(root, 'artifacts/view-code-graph.json'))) !== sha(graphBytes))
  throw new Error('View dependency graph belongs to another build; run pnpm verify');
const viewGraph = JSON.parse(graphBytes.toString('utf8')) as { format: string; version: number; outputs: { path: string; bytes: number; sha256: string }[] };
assert.equal(viewGraph.format, 'poster-view-code-graph'); assert.equal(viewGraph.version, 1);
assert(viewGraph.outputs.length > 0);
for (const item of viewGraph.outputs) {
  assert(/^artifacts\/view\/[^/\\]+\.(?:js|css)$/.test(item.path), 'Graph must refer to this View build');
  const bytes = await readFile(join(root, item.path));
  assert.equal(bytes.length, item.bytes); assert.equal(sha(bytes), item.sha256, 'Graph output must match the validated artifact');
}
const current = { view: sha(artifacts.view), card: sha(artifacts.card), worker: await workerArtifactDigest(root), initialSnapshot: sha(artifacts.initialBytes) };
for (const key of Object.keys(current) as (keyof typeof current)[]) if (current[key] !== report.registration.artifactHashes[key]) throw new Error(`E2E was run against a different ${key} artifact; rerun it before writing the summary`);
const escape = (text: unknown) => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const provenanceSection = `<details><summary>本轮 Host 与执行环境</summary><p>记录实际运行的上游仓库、提交、源码及未跟踪补丁内容、生成 UI 资源摘要和运行时版本。验证开始、结束及报告生成前均重新核对；只保存摘要，不保存私有配置或凭据。</p><pre class="code">${escape(JSON.stringify(report.provenance, null, 2))}</pre></details>`;
const dataImage = async (path: string) => `data:image/png;base64,${(await readFile(path)).toString('base64')}`;
const screenshot = await dataImage(join(local, 'e2e/editor.png')), conflict = await dataImage(join(local, 'e2e/conflict.png'));
const photoEditor = await dataImage(join(local, 'e2e/photo-editorial-editor.png'));
const [premiumEditorial, premiumCoffee, premiumCulture, premiumEditor] = await Promise.all([
  dataImage(join(local, 'e2e/atelier-editorial.png')),
  dataImage(join(local, 'e2e/slow-coffee-campaign.png')),
  dataImage(join(local, 'e2e/cyanotype-exhibition.png')),
  dataImage(join(local, 'e2e/premium-templates-editor.png')),
]);
const curatedEditor = await dataImage(join(local, 'e2e/curated-editor.png')), curatedGallery = await dataImage(join(local, 'e2e/curated-template-contact-sheet.png'));
const componentEditor = await dataImage(join(local, 'e2e/editable-components-editor.png'));
const componentPoster = await dataImage(join(local, 'e2e/editable-components.png'));
const workspaceEditor = await dataImage(join(local, 'e2e/viewport-camera-editor.png'));
const componentTextGallery = await dataImage(join(root, 'docs/images/text-combinations.png'));
const componentIconGallery = await dataImage(join(root, 'docs/images/vector-icons.png'));
const componentBadgeGallery = await dataImage(join(root, 'docs/images/badges.png'));
const pendingInputConflict = await dataImage(join(local, 'e2e/pending-input-conflict.png'));
const evidenceLink = (path: string) => escape(relative(join(root, 'docs'), join(local, path)).replaceAll('\\', '/').split('/').map(encodeURIComponent).join('/'));
const evidenceDirectory = escape(relative(root, local).replaceAll('\\', '/'));
const quotePowerShell = (value: string) => `'${value.replaceAll("'", "''")}'`;
const verificationCommands = escape([
  `$env:POSTER_VERIFY_DIR=${quotePowerShell(relative(root, local).replaceAll('\\', '/'))}`,
  `$env:POSTER_PORT_OFFSET=${quotePowerShell(process.env.POSTER_PORT_OFFSET ?? '100')}`,
  'pnpm verify',
  '# 检查 → 构建 → 注册校验 → E2E → HTML',
  '# 保留上面的环境变量，只重建本轮 HTML：',
  'pnpm summary',
].join('\n'));
const date = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
const stages: Record<string, string> = {
  'Native browser clipboard copies editable text and photos from all three premium sets into another Host project': '三个质感套装通过原生剪贴板跨项目复制文字和照片，撤销重做与保存重开保真',
  'Native text clipboard stays editable and unrelated or malformed clipboard contents never paste stale Poster layers': '文本框原生复制粘贴正常，无关或损坏内容不插入旧图层并保留原设计',
  'Premium template atelier-editorial previews, edits Chinese text, persists photos and exports through the real Host': '摄影杂志模板真实预览、中文编辑、图片保存重开与导出',
  'Premium template slow-coffee-campaign previews, edits Chinese text, persists photos and exports through the real Host': '产品广告模板真实预览、中文编辑、图片保存重开与导出',
  'Premium template cyanotype-exhibition previews, edits Chinese text, persists photos and exports through the real Host': '文化展览模板真实预览、中文编辑、图片保存重开与导出',
  'Three premium templates coexist as independent pages with distinct real photo assets': '三套质感模板并存于独立页面，分别保留真实图片素材',
  'Editing one premium page preserves the other pages and their exported pixels': '编辑一页保留其他页面内容及导出像素',
  'The premium collection round-trips native files with exact image bytes and Chinese font identities': '三页原生文件重导入，图片字节与中文字体身份完整保留',
  'Space-drag and middle-button drag pan the workspace without editing the poster': '空格与中键真实拖动平移工作区，保留海报内容',
  'Hand control, H shortcut and a background drag all move only the camera': '手形工具、H 快捷键及背景拖动只改变视角',
  'Wheel pans freely and Ctrl-wheel keeps the page point under the mouse fixed': '滚轮平移及 Ctrl 滚轮鼠标锚点缩放',
  'The zoom slider spans 5–400% with viewport-sized canvas buffers and a reliable Fit action': '5%–400% 缩放、视口大小的 Canvas 缓冲及画板复位',
  'Camera gestures preserve exact Undo history, native content and exported PNG pixels': '视角手势前后撤销历史、原生内容与 PNG 像素一致',
  'Resize and rotation handles outside the artboard remain editable instead of panning': '画板外缩放与旋转手柄保持可编辑，不误触平移',
  'Editable components drag from three searchable libraries into native model layers': '三类组件搜索、真实拖入、原生图层与插入撤销重做',
  'Grouped text opens by canvas double-click and each component part edits independently': '组合内文字双击改写与独立部件编辑',
  'Actual text corner handles scale font and effects; side handles only reflow the frame': '真实文字角点/侧点/旋转手柄与字号、字距、字效语义',
  'Actual vector handles preserve local path coordinates, stroke and ancestry': '真实路径缩放保留点坐标、线宽与组合层级',
  'A grouped composition moves as a unit and ungrouping preserves every world transform': '组合整体拖动及解组位置保真',
  'Selected component export imports alongside the existing design and survives Host reopen': '所选组件可编辑导出、增量插入及真实Host重开',
  'Editable component design exports clean PNG, SVG and native files after save and reload': '组件设计保存重开后导出PNG/SVG/原生文件',
  'Create Poster from the real tenant catalog': '从真实 UniDocs 类型目录创建海报',
  'Apply a retained catalog template and reopen retired template content through native import': '应用保留模板，原生导入下架模板作品并提交正式版本',
  'Chinese text, image upload, cropping and unsaved draft recovery': '中文文案、上传裁剪、未提交图片草稿刷新恢复',
  'CAS image retention, reload and exact PNG/JPEG dimensions': 'CAS 图片保留、重开、PNG/JPEG 尺寸与图片像素验证',
  'Portable editable .poster export and import': '可编辑 .poster 原生文件导出与导入',
  'Pointer drag is one undo step; locked layers cannot move and can unlock': '真实指针拖动、单步撤销/重做和图层锁定',
  'Canvas double-click Chinese composition keeps an editable text element': '画布双击与中文组合输入，保存后仍是文本元素',
  'Group, rotate and ungroup preserve independent elements and original image crop': '组合、旋转、解组，保持元素与图片裁剪',
  'Element comment persists its stable location and focuses the selected layer': 'Host 元素评论持久化与稳定 ID 定位',
  'Historical version is read only and unauthenticated reads are rejected': '历史版本只读，匿名读取被拒绝',
  'Historical image remains readable after deletion; persisted undo restores editable image bytes': '删除图片并保存后，新会话仍可读取历史图片；持久化撤销恢复可编辑素材',
  'Unfinished Chinese input survives a real Host version update and exports a conflict backup': '输入法组合期间遇到 Host 新版本，保留未完成文字并导出冲突备份',
  'Multipage editing, cross-page clipboard, text effects and original SVG assets survive Host save and reload': '保留能力回归：多页、跨页复制、文字效果与原创素材保存重开',
  'Host downloads current-page PNG and self-contained SVG plus confirmed all-page PDF': '保留能力回归：当前页 PNG/SVG 与确认后的全部页 PDF',
  'A second-page comment stores its page ID and its link focuses that page': '保留能力回归：第二页评论持久化与跨页定位',
  'Page duplication, ordering, deletion and undo preserve shared image assets and independent element IDs': '保留能力回归：页面复制、排序、删除和撤销保留资源与独立 ID',
  'Text outline and background, style clipboard and triangle/star masks survive Host save and reload': '保留能力回归：文字描边/底色、样式复制与三角/星形蒙版保存重开',
  'CSV upload and pasted data map to independent pages with retained Host images and one-step undo': '保留能力回归：CSV 上传/粘贴批量建页，保留图片与单步撤销',
  'Export settings download a selected transparent PNG and all-page PNG ZIP before restoring the fixture': '保留能力回归：指定页透明 PNG 与全部页 PNG ZIP 导出',
  'Desktop drag-and-drop and narrow embedded panels preserve the saved design': '保留能力回归：桌面拖放与窄容器面板操作保留正式设计',
  'Two real Views retain local edits when the base version conflicts': '两个真实 View 竞争保存，拒绝旧基版并保留草稿',
  'Photographic editorial template, family-preserving typography, real CAS reopen and exports': '摄影生活志模板、同家族字重切换、真实 CAS 保存重开与导出',
  'Six curated templates render, edit independently, save and export through the real Host': '六款保留模板逐一渲染、独立编辑/撤销、真实保存重开与导出',
  'UniDocs theme matches real controls and preserves artwork colors': 'UniDocs 界面实际计算样式与焦点状态，保留作品配色',
  'Sixteen new SVG resources search, decode, retain CAS bytes and export after reopen': '十六个新 SVG 搜索/解码/插入、真实 CAS 保留与重开导出',
};
const stageRows = report.checks.map((check: { name: string; milliseconds: number }, index: number) => `<tr><td>${String(index + 1).padStart(2, '0')}</td><td>${escape(stages[check.name] ?? check.name)}</td><td><span class="pass">通过</span></td><td>${(check.milliseconds / 1000).toFixed(2)} s</td></tr>`).join('');
type M3Record = Record<string, unknown>;
function m3Record(value: unknown, label: string): M3Record {
  assert(value && typeof value === 'object' && !Array.isArray(value), `Missing M3 ${label}`);
  return value as M3Record;
}
function m3Rows(value: unknown, label: string): M3Record[] {
  const rows = m3Record(value, label).checks;
  assert(Array.isArray(rows) && rows.length, `Missing M3 ${label}.checks`);
  return rows.map((row, index) => { const item = m3Record(row, `${label}[${index}]`); assert.equal(typeof item.name, 'string'); return item; });
}
function m3One(rows: M3Record[], name: string, key?: string, value?: unknown): M3Record {
  const found = rows.filter(row => row.name === name && (!key || row[key] === value));
  assert.equal(found.length, 1, `Expected one M3 record: ${name}${key ? ` / ${String(value)}` : ''}`);
  return found[0];
}
function m3True(row: M3Record, fields: string[]) { for (const field of fields) assert.equal(row[field], true, `M3 ${String(row.name)}.${field}`); }
function assertM3Resize(value: unknown, photoSha256: string): void {
  const rows = m3Rows(value, 'resize'); assert.equal(rows.length, 6, 'M3 resize must retain all six records');
  const defaults = m3One(rows, 'defaults-and-duplicates');
  assert.deepEqual(defaults.default, { width: 777, height: 888 });
  assert.deepEqual(defaults.pages, [{ width: 1200, height: 1600 }, { width: 777, height: 888 }, { width: 1200, height: 1200 }, { width: 1600, height: 900 }]);
  const scopes = m3One(rows, 'resize-scopes'); m3True(scopes, ['cancelUnchanged', 'settingsInvalidate', 'oneUndo', 'realSaveAndFreshReopen']);
  assert.deepEqual(scopes.sizes, [{ width: 1000, height: 1000 }, { width: 777, height: 888 }, { width: 1600, height: 900 }, { width: 1600, height: 900 }]);
  assert.deepEqual(m3One(rows, 'mixed-exports').formats, ['png-2x-zip', 'jpeg-2x-zip', 'svg-zip', 'pdf', 'poster']);
  for (const size of ['1200x1200', '1600x900']) {
    const photo = m3One(rows, `photography-${size}`);
    assert.equal(photo.titleMinimum, 48); assert.equal(photo.bodyMinimum, 16);
    assert.equal(photo.glyphTolerance, 1e-8); assert.equal(photo.cropTolerance, 1e-6); assert.equal(photo.anchorTolerancePixels, 1);
    assert.equal(photo.photoSha256, photoSha256);
    assert(Array.isArray(photo.findings) && photo.findings.every(text => typeof text === 'string'), `M3 ${size} findings must be explicit, including an empty array`);
  }
  const locked = m3One(rows, 'locked-unresolved'); m3True(locked, ['exactPreservation', 'locatable']);
  assert(typeof locked.elementId === 'string' && locked.elementId.length > 0);
}
interface M3PixelFixture { pageId: string; pageNumber: number; width: number; height: number; path: string; pixelSha256: string }
interface M3Manifest {
  fixtureSetSha256: string; files: { path: string; byteLength: number; sha256: string }[];
  provenance: { browser: { version: string } }; expected: { formal: { visual: M3PixelFixture[] }; large: { visual: M3PixelFixture[] } };
}
interface M3PackedMetadata {
  scene: { schemaVersion: number }; savedScene?: { schemaVersion: number }; undo?: unknown[]; redo?: unknown[];
  source?: { savedScene: { schemaVersion: number } }; migrationSource?: { savedScene: { schemaVersion: number } }[];
  assets: { id: string; path: string; byteLength: number }[];
}
async function assertM3Evidence(resizeValue: unknown, migrationValue: unknown): Promise<void> {
  const photos = JSON.parse(await readFile(join(root, 'packages/view-poster/assets/photos/manifest.json'), 'utf8')) as { id: string; sha256: string }[];
  const photo = photos.find(item => item.id === 'atelier-still-life'); assert(photo);
  assertM3Resize(resizeValue, photo.sha256);
  const migration = m3Record(migrationValue, 'migration'), rows = m3Rows(migrationValue, 'migration');
  assert(typeof migration.replay === 'string' && migration.replay.length > 0);
  assert(typeof migration.pixelComparison === 'string' && migration.pixelComparison.length > 0);
  const manifests = {
    1: JSON.parse(await readFile(join(root, 'tests/fixtures/v1/manifest.json'), 'utf8')) as M3Manifest,
    2: JSON.parse(await readFile(join(root, 'tests/fixtures/v2/manifest.json'), 'utf8')) as M3Manifest,
  };
  assert.deepEqual(migration.fixtureSets, { v1: manifests[1].fixtureSetSha256, v2: manifests[2].fixtureSetSha256 });
  const identity = m3One(rows, 'fixed-input-identity');
  assert.equal(identity.v1, manifests[1].fixtureSetSha256); assert.equal(identity.v2, manifests[2].fixtureSetSha256);
  assert.equal(identity.browser, manifests[2].provenance.browser.version); assert.equal(identity.browser, report.provenance.browser.version);
  async function fixed(version: 1 | 2, name: string): Promise<Buffer> {
    const file = manifests[version].files.find(item => item.path === name); assert(file, `Unlisted M3 fixture: v${version}/${name}`);
    const raw = await readFile(join(root, `tests/fixtures/v${version}`, name));
    assert.equal(raw.length, file.byteLength); assert.equal(sha(raw), file.sha256); return raw;
  }
  async function packed(version: 1 | 2, name: string, metadataName: string) {
    const raw = await fixed(version, name), files = unzipSync(raw), metadata = JSON.parse(new TextDecoder().decode(files[metadataName])) as M3PackedMetadata;
    const assets: Record<string, string> = {};
    for (const asset of metadata.assets) { assert.equal(files[asset.path]?.length, asset.byteLength); assets[asset.id] = sha(files[asset.path]); }
    return { raw, metadata, assets };
  }
  const graphInputs = [
    [1, 'v1-complete', 'draft-v1-complete.zip'], [1, 'v1-saved-only', 'draft-v1-saved-only-missing.zip'],
    [2, 'v2-complete', 'draft-v2-complete.zip'], [2, 'v2-saved-only', 'draft-v2-saved-only.zip'],
    [2, 'v2-provenance-only', 'draft-v2-provenance-only.zip'], [2, 'v2-from-v1', 'draft-v2-from-v1.zip'],
  ] as const;
  for (const [version, name, filename] of graphInputs) {
    const row = m3One(rows, name), source = await packed(version, filename, 'draft.json');
    if (version === 1 && !source.assets['fixture-photo-a']) source.assets['fixture-photo-a'] = sha(await fixed(1, 'assets/october-still-life.jpg'));
    assert.equal(row.sourceSchemaVersion, version); assert.equal(row.targetSchemaVersion, 3); assert.equal(row.fixtureSha256, sha(source.raw));
    assert.equal(row.undo, source.metadata.undo!.length); assert.equal(row.redo, source.metadata.redo!.length);
    assert.deepEqual(row.sourceVersions, [source.metadata.savedScene!.schemaVersion, ...(source.metadata.migrationSource ?? []).map(item => item.savedScene.schemaVersion)]);
    assert.deepEqual(row.retainedAssets, source.assets); m3True(row, ['freshCookieOnlyReopen']);
  }
  const recoveryInputs = ['recovery-v2.zip', 'recovery-v2-from-v1.zip', 'recovery-v1-source.zip'];
  for (const filename of recoveryInputs) {
    const row = m3One(rows, 'fixed-recovery-direct-import', 'fixture', filename), source = await packed(2, filename, 'recovery.json');
    assert.equal(row.sha256, sha(source.raw)); assert.equal(row.sourceVersion, source.metadata.scene.schemaVersion);
    assert.deepEqual(row.provenanceVersions, [source.metadata.source!.savedScene.schemaVersion, ...(source.metadata.migrationSource ?? []).map(item => item.savedScene.schemaVersion)]);
    m3True(row, ['exactRetainedAssets']);
  }
  const v2Pixels = [...manifests[2].expected.formal.visual, ...manifests[2].expected.large.visual]; assert.equal(v2Pixels.length, 20);
  assert.equal(rows.filter(row => row.name === 'v2-v3-pixel-identity').length, v2Pixels.length);
  for (const pixel of v2Pixels) {
    const row = m3One(rows, 'v2-v3-pixel-identity', 'fixture', pixel.path);
    for (const field of ['pageId', 'width', 'height'] as const) assert.equal(row[field], pixel[field]);
    assert.equal(row.rgbaSha256, pixel.pixelSha256);
  }
  const v1Raw = await fixed(1, 'native-v1.poster'), v1 = JSON.parse(v1Raw.toString('utf8')) as { scene: { pageOrder: string[]; pageSize: { width: number; height: number } } };
  assert.equal(v1.scene.pageOrder.length, 2); assert.equal(rows.filter(row => row.name === 'v1-v3-same-renderer-pixel-identity').length, 2);
  for (const [index, pageId] of v1.scene.pageOrder.entries()) {
    const row = m3One(rows, 'v1-v3-same-renderer-pixel-identity', 'pageId', pageId);
    assert.equal(row.fixture, 'v1/native-v1.poster'); assert.equal(row.fixtureSha256, sha(v1Raw)); assert.equal(row.pageNumber, index + 1);
    assert.equal(row.width, v1.scene.pageSize.width); assert.equal(row.height, v1.scene.pageSize.height); assert.equal(row.browser, identity.browser);
    assert.equal(row.baselineCapture, 'Current renderer, real immutable v1 Host document; not a historical M1 PNG capture');
    assert(typeof row.baselineRgbaSha256 === 'string' && /^[a-f0-9]{64}$/.test(row.baselineRgbaSha256)); assert.equal(row.targetRgbaSha256, row.baselineRgbaSha256);
    assertM3MigrationDocumentIdentity(report.registration, row.baselineDocument, row.targetDocument);
    for (const field of ['baselinePath', 'targetPath']) {
      assert(typeof row[field] === 'string');
      const path = resolve(row[field]), directory = resolve(local, 'e2e/m3-migration');
      assert.equal(resolve(path, '..'), directory, `M3 ${field} must belong to this evidence directory`);
      const png = await readFile(path); assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(png.readUInt32BE(16), v1.scene.pageSize.width); assert.equal(png.readUInt32BE(20), v1.scene.pageSize.height);
    }
  }
  m3True(m3One(rows, 'fixed-v2-transfers'), ['nativeSystemClipboard', 'exactResourceBytes', 'targetSizeUnchanged', 'independentEditableTrees']);
  for (const version of [1, 2]) assert.deepEqual(m3One(rows, `downgrade-v3-v${version}-atomic`).boundaries, ['native', 'recovery', 'component', 'clipboard']);
  m3True(m3One(rows, 'future-transfer-atomic'), ['subsequentValidImport']);
  const future = m3One(rows, 'future-draft-atomic'); m3True(future, ['authoritativeVersionUnchanged']);
  assert(typeof future.originalSha256 === 'string' && /^[a-f0-9]{64}$/.test(future.originalSha256));
  assert.equal(rows.length, 1 + graphInputs.length + recoveryInputs.length + v2Pixels.length + v1.scene.pageOrder.length + 5, 'M3 migration evidence has missing or duplicate records');
  const stages = [
    'M3 mixed page sizes preserve existing pages when changing defaults, adding and duplicating pages',
    'M3 current, selected and all page resize previews cancel, invalidate and apply as one Undo',
    'M3 mixed-size Host downloads retain each page size in PNG/JPEG ZIP, SVG, PDF and native roundtrip',
    ...['1200x1200', '1600x900'].map(size => `M3 real photography adaptive ${size} preserves glyph shape, photo crop, minimum font size and fixed anchors`),
    'M3 locked content stays exact and unresolved overflow remains locatable after adaptive preview',
    'M3 frozen producer fixtures, browser and font byte identities are unchanged',
    ...graphInputs.map(([, name]) => `M3 actual Host ${name} replay migrates the full graph and retained bytes to v3 and reopens after commit`),
    ...recoveryInputs.map(name => `M3 original fixed ${name} imports its current/history graph and original provenance into v3`),
    ...['formal-a', 'eighteen-pages'].map(name => `M3 fixed v2 ${name} native import keeps all editable content and exact page RGBA after v3 commit`),
    ...[1, 2].map(version => `M3 original fixed v${version} native file explicitly imports into v3 and survives a fresh Host reopen${version === 1 ? ' with exact same-renderer v1 page RGBA' : ''}`),
    'M3 fixed v2 system clipboard and editable component transfer retain independent trees, affine geometry and exact image bytes',
    ...[1, 2].map(version => `M3 v3 native, recovery, clipboard and component downgrade into v${version} reject atomically`),
    'M3 future native, component, recovery and clipboard versions reject without changing the target or its history',
    'M3 future draft restore preserves original bytes and the authoritative Host version',
  ];
  for (const name of stages) assert.equal(report.checks.filter((check: { name: string }) => check.name === name).length, 1, `Missing or duplicate current-run stage: ${name}`);
}

// Display only: the verification, provenance and artifact gates above remain unchanged.
interface M3ResizeCheck {
  name: string;
  titleMinimum?: number;
  bodyMinimum?: number;
  findings?: string[];
  [key: string]: unknown;
}
interface M3MigrationCheck { name: string; sourceSchemaVersion?: number; [key: string]: unknown }
const m3Resize = JSON.parse(await readFile(join(local, 'e2e/m3-resize/evidence.json'), 'utf8')) as { checks: M3ResizeCheck[] };
const m3Migration = JSON.parse(await readFile(join(local, 'e2e/m3-migration/evidence.json'), 'utf8')) as {
  fixtureSets: { v1: string; v2: string }; replay: string; pixelComparison: string; checks: M3MigrationCheck[];
};
await assertM3Evidence(m3Resize, m3Migration);
const m4Section = await m4Summary(root, local, report.checks, escape);
const m5Section = await m5Summary(local, report.checks, report.m5Evidence, escape, evidenceLink);
const m6Section = await m6Summary(local, report.checks, report.m6Evidence, report.provenance, escape, evidenceLink, report.registration);
const m3Files = await readdir(join(local, 'e2e/m3-resize'));
// Download filenames contain a serial and the Host's suggested filename. Match
// the semantic test name, never a serial or a file from a previous run.
function m3Output(name: string, extension: string): string {
  const found = m3Files.filter(file => /^\d+-/.test(file) && file.replace(/^\d+-/, '').startsWith(`${name}-`) && file.endsWith(extension));
  if (found.length !== 1) throw new Error(`Expected one current-run M3 output for ${name}${extension}, found ${found.length}`);
  return `e2e/m3-resize/${found[0]}`;
}
const m3SquarePath = m3Output('photography-1200x1200', '.png'), m3LandscapePath = m3Output('photography-1600x900', '.png');
const [m3Square, m3Landscape, m3SelectedPreview, m3SquarePreview, m3LandscapePreview] = await Promise.all([
  dataImage(join(local, m3SquarePath)), dataImage(join(local, m3LandscapePath)),
  dataImage(join(local, 'e2e/m3-resize/selected-preview.png')),
  dataImage(join(local, 'e2e/m3-resize/photography-1200x1200-preview.png')),
  dataImage(join(local, 'e2e/m3-resize/photography-1600x900-preview.png')),
]);
const m3PhotoRows = m3Resize.checks.filter(check => check.name.startsWith('photography-')).map(check => {
  const findings = check.findings!.filter(text => text.trim());
  return `<tr><td>${escape(check.name.replace('photography-', ''))}</td><td>${escape(check.titleMinimum)} / ${escape(check.bodyMinimum)} px</td><td>${findings.length ? '保留可定位提示' : '未报告布局提示'}</td><td style="white-space:normal;width:60%">${findings.length ? findings.map(text => `<p>${escape(text)}</p>`).join('') : '—'}</td></tr>`;
}).join('');
const m3MixedOutputs = [
  ['PNG 2× ZIP', m3Output('mixed-png', '.zip')], ['JPEG 2× ZIP', m3Output('mixed-jpeg', '.zip')],
  ['SVG ZIP', m3Output('mixed-svg', '.zip')], ['浏览用 PDF', m3Output('mixed-pdf', '.pdf')],
  ['可编辑 .poster', m3Output('mixed-reimported', '.poster')],
].map(([label, path]) => `<a href="${evidenceLink(path)}">${escape(label)}</a>`).join('');
const m3V2Pixels = m3Migration.checks.filter(check => check.name === 'v2-v3-pixel-identity');
const m3V1Pixels = m3Migration.checks.filter(check => check.name === 'v1-v3-same-renderer-pixel-identity');
const m3Graphs = m3Migration.checks.filter(check => check.sourceSchemaVersion === 1 || check.sourceSchemaVersion === 2);
const m3Section = `<section><div class="section-label">M3 / PAGE SIZES</div><h2>竖版、方图与横版，可以放在同一份设计里。</h2>
<p>v3 的每页 <code>page.size</code> 决定实际画板；文档 <code>pageSize</code> 仅作为以后添加空白页的默认值。当前页、所选页与全部页均可先预览，再一次应用或撤销；取消、参数变化和过期预览保留当前设计。模板替换提供“采用模板尺寸”和“保持当前页尺寸并等比适配”。</p>
<p>以下成图为本轮真实 Host 下载的摄影模板结果：源画板 1200 × 1600 px，分别调整为 1200 × 1200 和 1600 × 900。页面、照片和文字仍可编辑，并完成保存及独立会话重开。</p>
<div class="two"><figure><img class="wide-shot" src="${m3Square}" alt="本轮 Host 导出的摄影模板方图，画板 1200×1200"><figcaption>1200 × 1200 · <a href="${evidenceLink(m3SquarePath)}">原始 PNG</a></figcaption></figure><figure><img class="wide-shot" src="${m3Landscape}" alt="本轮 Host 导出的摄影模板横版，画板 1600×900"><figcaption>1600 × 900 · <a href="${evidenceLink(m3LandscapePath)}">原始 PNG</a></figcaption></figure></div>
<p>检查分别核对字形矩阵、图片裁剪与原始字节、字号下限、锚点和固定边距。布局提示按实际 evidence 展示；自适应不会以压扁字形、删除内容或隐藏提示来保证任意设计都无溢出。</p>
<table><thead><tr><th>目标画板</th><th>标题 / 正文下限</th><th>布局诊断</th><th>本轮实际提示</th></tr></thead><tbody>${m3PhotoRows}</tbody></table>
<details><summary>本轮调整前后预览与批量范围截图</summary><div class="two"><img class="wide-shot" src="${m3SquarePreview}" alt="摄影模板方图调整前后预览"><img class="wide-shot" src="${m3LandscapePreview}" alt="摄影模板横版调整前后预览及实际提示"></div><img class="wide-shot" src="${m3SelectedPreview}" alt="真实 Host 所选页面的尺寸调整预览"></details>
<p>混合尺寸导出逐页核对 PNG/JPEG 2× 像素尺寸、SVG viewBox、PDF MediaBox 和原生文件重导入。下列原始样本来自本轮测试使用的几何标记设计，用于尺寸验收。</p><div class="links">${m3MixedOutputs}<a href="${evidenceLink('e2e/m3-resize/evidence.json')}">尺寸检查 JSON</a></div></section>
<section><div class="section-label">M3 / VERSION MIGRATION</div><h2>旧页面保留原尺寸，历史和资源一起迁入。</h2>
<p>本轮通过真实旧类型的 Host 草稿回放验证 ${m3Graphs.length} 组完整状态图，包含当前场景、已保存基版、有序撤销/重做，以及 saved-only、provenance-only 等保留资源。固定原生文件、恢复包、系统剪贴板和可编辑组件均走真实 View 边界；v3 向旧版降级和未知未来版本整体拒绝，保留原始载荷与当前设计。</p>
<p>固定 M2 成图的 ${m3V2Pixels.length} 页逐通道 RGBA 与 v3 导出完全一致。固定 v1 原生文件的 ${m3V1Pixels.length} 页由本轮同一渲染器分别在真实 v1/v3 Host 类型中导出并逐通道比较；这项对照不代表 M1 当年的 PNG 基线。没有重新生成历史夹具，也没有放宽像素容差。</p>
<details><summary>迁移证据和冻结夹具身份</summary><p>v1：<code class="hash">${escape(m3Migration.fixtureSets.v1)}</code><br/>v2：<code class="hash">${escape(m3Migration.fixtureSets.v2)}</code></p><pre class="code">${escape(JSON.stringify(m3Migration, null, 2))}</pre></details>
<div class="links"><a href="${evidenceLink('e2e/m3-migration/evidence.json')}">迁移检查 JSON</a><a href="optimization-plan.md">实施与审查台账</a></div></section>`;
const m2PerformanceSection = `<section><div class="section-label">ARCHIVED / M2 PERFORMANCE</div><h2>M2 已测量的结果，单独标明来源。</h2>
<p>以下数据引用<a href="optimization-plan.md">已归档的 M2 实施台账</a>，来自 optimized-r4（<code>optimized-df5c5d06-cb44-4d97-9424-a1ab20c1be34</code>），不是本轮 M6 的性能复测。每个规模预热 5 轮、实测 30 轮；拖动、缩放、撤销合计 315 次手势，100 与 500 元素达到当时的 p95 目标。</p>
<table><thead><tr><th>元素数</th><th>拖动 p95</th><th>缩放 p95</th><th>撤销 p95</th></tr></thead><tbody><tr><td>100</td><td>31.1 ms</td><td>37.4 ms</td><td>15.4 ms</td></tr><tr><td>500</td><td>18.7 ms</td><td>58.7 ms</td><td>43.3 ms</td></tr><tr><td>2,000</td><td>52.8 ms</td><td>131.3 ms</td><td>164.2 ms</td></tr></tbody></table>
<p class="caption">M2 源码摘要：<code class="hash">34b39d592e891a5184625370e885dd106c509b6bd388ae10b692a7bc36ebb810</code>；Chromium 153.0.8010.12。测量是输入事件到 RAF 观察到画布变化，不是合成器呈现延迟或帧率。2,000 元素的编辑、历史、草稿、正式保存重开及 PNG/SVG 功能检查通过，没有为其声明 100/500 元素的延迟门槛。本轮 E2E 阶段耗时不作为这些性能数据的替代。</p></section>`;


const sourceDiagram = `<svg viewBox="0 0 1100 370" role="img" aria-label="Poster 三包架构与 UniDocs 集成数据流"><defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#8a9a84"/></marker></defs><g font-family="system-ui,sans-serif"><g fill="#f9f3e6" stroke="#e6d9c3"><rect x="20" y="20" width="310" height="110" rx="12"/><rect x="390" y="20" width="310" height="110" rx="12"/><rect x="760" y="20" width="310" height="110" rx="12"/></g><g fill="#304c3b" font-size="20" font-weight="600"><text x="42" y="58">doctype-poster</text><text x="412" y="58">view-poster</text><text x="782" y="58">poster-operator</text></g><g fill="#858370" font-size="15"><text x="42" y="89">契约 · 模型 · 模板 · 原子操作</text><text x="412" y="89">React / Konva · 编辑与导出</text><text x="782" y="89">ES256 身份 · 官方 Agent Session</text></g><g fill="none" stroke="#8a9a84" stroke-width="2" marker-end="url(#arrow)"><path d="M390 73H338"/><path d="M870 130V161H173V137"/><path d="M545 130V218"/><path d="M912 130V218"/></g><rect x="180" y="225" width="890" height="115" rx="12" fill="#edf3e9" stroke="#d6e2ce"/><text x="205" y="261" fill="#304c3b" font-size="21" font-weight="600">UniDocs Host → Platform → UniCAS</text><text x="205" y="292" fill="#78856e" font-size="15">storeBlob → commitVersion → CAS retain → 正式版本 / 历史 / 评论</text><text x="205" y="319" fill="#78856e" font-size="15">草稿与撤销保留图片/字体字节；View 使用沙箱 RPC，不持有平台或 CAS 凭据。</text><text x="556" y="189" fill="#858370" font-size="13">Host RPC</text><text x="924" y="189" fill="#858370" font-size="13">SDK / capability</text></g></svg>`;
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Poster Studio · M6 Agent 与合并恢复验收</title><style>
:root{--ink:#304638;--muted:#838572;--line:#e4e5d9;--cream:#f8f2e6;--accent:#b75236}*{box-sizing:border-box}body{margin:0;color:var(--ink);background:#fcfcf7;font:15px/1.8 system-ui,-apple-system,"Microsoft YaHei",sans-serif}main{max-width:1250px;margin:auto;padding:44px 48px 70px}a{color:#a34d33;text-decoration:none}a:hover{text-decoration:underline}.top{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid var(--line);padding-bottom:24px;font-size:12px}.brand{font:28px Georgia,serif}.tag{font-size:10px;letter-spacing:2px;color:#9c8b6b}.hero{display:grid;grid-template-columns:1fr 290px;gap:70px;align-items:center;padding:60px 0}.eyebrow{font-size:11px;letter-spacing:3px;color:#b07750}h1{font-size:51px;line-height:1.2;letter-spacing:-2px;font-weight:650;margin:20px 0}h1 em{font-family:Georgia,serif;font-weight:400;color:var(--accent)}.lede{font-size:16px;color:#858775;max-width:670px;line-height:2}.hero img{width:255px;transform:rotate(3deg);box-shadow:6px 12px 30px #40332320;border:7px solid white}.pills{display:flex;gap:9px;flex-wrap:wrap;margin-top:25px}.pill{background:#eef2e7;color:#687e55;padding:6px 11px;border-radius:5px;font-size:11px}.metrics{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid var(--line);border-radius:10px;overflow:hidden;margin:0 0 45px;background:#fff}.metric{padding:24px 28px;border-right:1px solid var(--line)}.metric:last-child{border:0}.metric strong{display:block;font:35px/1.25 Georgia,serif;color:#ac583a}.metric span{display:block;font-size:11px;color:#929581;margin-top:8px}section{padding:20px 0 35px;border-top:1px solid var(--line);margin-top:30px}.section-label{font-size:10px;letter-spacing:2px;color:#ac8a64;margin-top:10px}h2{font-size:27px;letter-spacing:-.6px;font-weight:550;margin:12px 0 14px}p{color:#858976}.wide-shot{width:100%;border:1px solid var(--line);border-radius:9px;box-shadow:0 12px 28px #3852350d;display:block}.caption{font-size:11px;color:#999d8c;margin-top:9px}.premium-gallery{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:22px;margin:24px 0 30px}.premium-gallery figure{margin:0}.premium-gallery img{width:100%;display:block;border:1px solid var(--line);box-shadow:0 8px 22px #40332312}.premium-gallery figcaption{margin-top:10px;font-size:12px;color:var(--ink)}.features{display:grid;grid-template-columns:repeat(3,1fr);gap:17px;margin-top:26px}.feature{background:#f4f5ec;border:1px solid #e8e9dc;border-radius:8px;padding:24px}.feature b{font-size:16px;font-weight:600}.feature p{font-size:12px;line-height:1.9;margin-bottom:0}.architecture{background:white;padding:18px;border:1px solid var(--line);border-radius:8px}.architecture svg{display:block;width:100%}table{border-collapse:collapse;width:100%;font-size:12px;background:#fff;border:1px solid var(--line)}th,td{text-align:left;padding:12px 15px;border-bottom:1px solid #ebede3}th{background:#f0f3e8;font-size:11px;font-weight:500;color:#778668}td:first-child{color:#a7ac9b;width:55px}td:last-child{font-family:monospace;color:#a1a590;white-space:nowrap}.pass{color:#608452;background:#edf5e6;padding:3px 8px;border-radius:4px;font-size:10px;white-space:nowrap}.checks{display:flex;gap:10px;flex-wrap:wrap;padding:20px 0}.checks span{font-size:11px;padding:7px 12px;background:#edf4e7;color:#60804e;border-radius:5px}.two{display:grid;grid-template-columns:1fr 1fr;gap:24px}.note{padding:22px 25px;background:#f8f1e4;border-left:3px solid #c69763;border-radius:0 7px 7px 0;font-size:12px;color:#94805f}.note strong{color:#866843}.note ul{padding-left:18px;margin-bottom:0}.note li{padding:5px 0}.code{background:#2d4233;color:#eef1e4;padding:25px;border-radius:8px;white-space:pre-wrap;font:13px/1.9 ui-monospace,Consolas,monospace;overflow:auto}details{border:1px solid var(--line);border-radius:7px;margin-top:15px;background:#fff;padding:15px 20px;font-size:12px}summary{cursor:pointer;color:#7f8a6e}code{font-family:ui-monospace,Consolas,monospace;font-size:.95em}.hash{word-break:break-all;font-size:10px;color:#9ca38d}.footer{border-top:1px solid var(--line);display:flex;justify-content:space-between;gap:30px;margin-top:50px;padding-top:22px;color:#a7aa9b;font-size:10px}.links{display:flex;gap:20px;flex-wrap:wrap;font-size:12px}.small{font-size:12px}@media(max-width:800px){main{padding:25px}.hero{grid-template-columns:1fr;gap:35px;padding:35px 0}.hero img{width:180px;justify-self:center}h1{font-size:40px}.metrics{grid-template-columns:1fr 1fr}.metric{border-bottom:1px solid var(--line)}.features,.two,.premium-gallery{grid-template-columns:1fr}td,th{padding:8px;font-size:10px}.architecture{padding:0}}@media print{main{max-width:none;padding:20px}section{break-inside:avoid}.hero{padding:20px 0}.hero img{width:170px}h1{font-size:35px}details{display:block}}
</style></head><body><main><div class="top"><span class="brand">Poster <span style="color:#bc653d">✳</span></span><span class="tag">M6 / AGENT & MERGE / LOCAL VALIDATION</span></div>
<div class="hero"><div><div class="eyebrow">UNIDOCS · M6 AGENT & MERGE RECOVERY</div><h1>保留双方修改，<br/>再确认正式版本。<br/><em>Preserve. Review. Commit.</em></h1><p class="lede">M6 增加基于共同正式版本的三方合并、持久恢复审查，以及 Agent 的内置模板与确定性文字检查。本报告绑定本轮真实 Host 的冲突、恢复、合并提交结果核对及既有能力回归；组件故障夹具、外部模型和历史性能数据分别说明。</p><div class="pills"><span class="pill">本轮完整门禁通过</span><span class="pill">真实本地 Host 验收</span><span class="pill">仅本地集成</span></div></div><img src="${m3Square}" alt="本轮 M3 摄影模板调整后的真实 Host PNG 导出"></div>
<div class="metrics"><div class="metric"><strong>20</strong><span>最多 20 页 · v3/v4 每页独立尺寸</span></div><div class="metric"><strong>2,000</strong><span>v2/v3/v4 元素上限 · v1 保持 200</span></div><div class="metric"><strong>${unit.numPassedTests}</strong><span>通过的自动化回归测试</span></div><div class="metric"><strong>${report.checks.length}</strong><span>真实浏览器端到端阶段</span></div></div>
${m6Section}${m5Section}${m4Section}${m3Section}<section><div class="section-label">RETAINED / PREMIUM TEMPLATES</div><h2>三张不同主视觉，三种可编辑版式。</h2><p>以下成图与编辑器截图来自本轮真实 Host E2E。每套的照片、标题、说明和装饰保持独立；验收覆盖中文编辑与撤销、图片保存重开、三页隔离、PNG/SVG 对照及 .poster 原生重导入。</p><div class="premium-gallery"><figure><img src="${premiumEditorial}" alt="日常之间摄影杂志：窗边静物、中文宋体与留白"><figcaption>日常之间 · 摄影杂志</figcaption></figure><figure><img src="${premiumCoffee}" alt="慢慢风味产品广告：陶器咖啡主视觉、暖黄色与独立标题"><figcaption>慢慢风味 · 产品广告</figcaption></figure><figure><img src="${premiumCulture}" alt="万物有形文化展览：Anna Atkins 蕨类蓝晒与中文宋体排版"><figcaption>万物有形 · 文化展览</figcaption></figure></div><img class="wide-shot" src="${premiumEditor}" alt="三套质感模板在真实 Host 中组成三页可编辑设计的同轮截图"><p class="caption">两张预先生成的 AI 静物图与一张 CC0 蓝晒作品随本地包加载，使用时无运行时 AI 或远程图库请求。素材面向屏幕展示；放大导出不增加源图细节。质感来自照片与原作已有的光影、纸面，以及独立字体和版式；v4 已加入渐变填充与叶元素混合模式。</p></section>
<section><div class="section-label">RETAINED / INFINITE WORKSPACE</div><h2>自由移动视角，保留准确的海报尺寸。</h2><p>空格 / 中键 / 手形工具平移，滚轮移动工作区，Ctrl / ⌘ 滚轮围绕鼠标缩放。5%–400% 和「适合页面」让细节编辑与整体检查快速切换。Canvas 缓冲尺寸跟随视口；导航不写入文档、撤销或正式版本。仍为单个活动画板，沿用现有分页。</p><img class="wide-shot" src="${workspaceEditor}" alt="无限工作区固定画板的真实Host验收截图"><p class="caption">本轮 E2E 检查真实指针和滚轮、缩放锚点、400% 画布缓冲尺寸、原生内容和撤销历史，以及导航前后 PNG 像素一致。未将此检查宣称为帧率或大量元素性能测试。方案取舍见 <a href="infinite-workspace-review.md">无限工作区评审</a>。</p></section><section><div class="section-label">RETAINED / EDITABLE COMPONENTS</div><h2>从组合开始，编辑到每个部件。</h2><p>文字、图标、标签可从面板点击或拖入。默认整体选择和移动，属性面板列出配色和各个部件；双击文字继续改写。文字角点等比缩放字号、字距及效果，侧边改变文本框，旋转保留字号。所有操作沿用撤销、Host 保存与重开链路。</p><img class="wide-shot" src="${componentEditor}" alt="真实Host中的可编辑组件工作台"><div class="two"><div><h2>本轮实际导出</h2><img class="wide-shot" src="${componentPoster}" alt="由真实浏览器插入文字图标标签后的PNG导出"></div><div><h2>可携带的自定义组件</h2><p>选中组合，点击「导出所选组件」保存 .poster 文件；从文字、图标或标签面板导入，可添加到已有设计。文件保留各层属性及引用的图片字节。它是本地文件复用功能，不是在线品牌或素材云库。</p><p>新增组件使用原生文字/形状/路径，SVG 导出仍为矢量。清理后保留的 32 个 SVG 插画沿用原行为：插入为 PNG 图片，可整体变换但不能逐路径改色。</p><p>v4 已支持单行圆弧文字和富文本分段样式；字形自由变形及共享云端组件库仍未实现。</p></div></div><h2>24 套文字组合</h2><img class="wide-shot" src="${componentTextGallery}" alt="24套文字组合真实渲染联系表"><h2>72 个分层矢量图标</h2><img class="wide-shot" src="${componentIconGallery}" alt="72个原生矢量图标真实渲染联系表"><h2>12 套标签</h2><img class="wide-shot" src="${componentBadgeGallery}" alt="12套日期标签徽章真实渲染联系表"><p class="caption">组件联系表是从原项目迁入 docs/images 的静态功能插图，不作为本轮验收证据。真实 Host 截图、PNG/SVG/.poster 导出及保存重开来自下面列出的同轮 E2E 阶段。</p></section><section><div class="section-label">01 / THE WORKSPACE</div><h2>更多可编辑版式，统一的 UniDocs 体验。</h2><p>从「设计」→「摄影海报」→「秋日生活志」进入。照片、标题各行、说明、陶土色角标与页脚均可单独编辑，替换照片不合并文字。文档名称、权限、历史、评论和 Agent 入口仍由 UniDocs 提供。</p><img class="wide-shot" src="${photoEditor}" alt="真实 UniDocs iframe 中的秋日生活志摄影海报编辑器，显示摄影模板库和独立图层"><div class="caption">原摄影流程在本轮回归中的真实 Chromium 截图，继续保留独立图片与文字编辑。预置 AI 静物摄影源图为 1088 × 1456 px，随本地包加载，无需远程热链；应用模板不调用实时 AI 生成，画布与导出尺寸不承诺印刷分辨率。</div><details><summary>原秋日创意市集的回归截图</summary><img class="wide-shot" src="${screenshot}" alt="原秋日创意市集在真实 UniDocs iframe 中的回归验收截图"><p class="caption">保留原有编辑、裁剪、CAS 图片保存及导出像素验证；日期与地点保持显式占位。</p></details><div class="features"><div class="feature"><b>模板 → 编辑</b><p>12 个单页模板、6 套多页模板、32 个原创 SVG、16 套配色。清理早期基础版式与通用剪贴画，保留摄影、编辑排版、手绘装饰、拼贴、植物和复古边框。Noto Sans SC、Noto Serif SC、Bodoni Moda、DM Sans 各提供常规与粗体；旧版缺字按相应字重回退至 Noto Sans SC；v4 按分段指定字体排版并报告缺字。文字、图片和装饰保持独立编辑。</p></div><div class="feature"><b>草稿 → 正式版本</b><p>草稿自动落盘并保留图片原字节；显式保存调用 Host。提交中的后续编辑仍为草稿，竞争保存不会静默覆盖。</p></div><div class="feature"><b>文档 → 输出</b><p>PNG / JPEG 1×、2×与可编辑 .poster；等待字体和图片就绪，按页面尺寸导出。支持自包含 SVG、选页矢量 PDF 及局部效果栅格化。溢出、缺字明确报错。</p></div></div></section>
<section><div class="section-label">RETAINED / CURATED COLLECTION</div><h2>六款既有模板，继续验证导出与保存重开。</h2><p>每款均经过搜索、真实缩略图、可编辑文字、独立撤销、Host 保存、刷新重开与 PNG/.poster 导出验证。原创图形由形状与路径组成；下图为同轮实际 PNG 导出拼图。</p><img class="wide-shot" src="${curatedGallery}" alt="六款原创模板的真实PNG导出联系表"><h2>与 UniDocs 对齐的工作台。</h2><img class="wide-shot" src="${curatedEditor}" alt="UniDocs暖白深绿工作台与原创环保模板"><p class="caption">实际检查白色顶栏、深绿主按钮、6px圆角、浅绿导航选中态及搜索焦点；原有窄容器面板回归继续运行。海报内容的颜色保持原设计。</p></section><section><div class="section-label">02 / ARCHITECTURE</div><h2>复用平台边界，保持文档语义独立。</h2><div class="architecture">${sourceDiagram}</div><p class="small">契约编号 <code>0</code>；位置 <code>unidocs.poster.elements/v1</code>；身份 <code>poster-primary</code>。空白初始快照不含租户素材。图片是 SDK 真 SBlob；模板复制重建元素 ID。View、缩略图和栅格导出共用场景构建入口，字体由受控字节模块在 opaque-origin 沙箱内加载。</p></section>
<section><div class="section-label">03 / VERIFIED</div><h2>验证经过真实 Platform、CAS 和沙箱。</h2><div class="checks"><span>typecheck ✓ 含测试</span><span>build ✓ 三包制品</span><span>unit ✓ ${unit.numPassedTests}/${unit.numTotalTests}</span><span>register dry-run ✓</span><span>E2E ✓ ${report.checks.length} 阶段</span><span>未捕获 JS 异常：${report.failures.length}</span></div><table><thead><tr><th>#</th><th>验收内容</th><th>结果</th><th>耗时</th></tr></thead><tbody>${stageRows}</tbody></table><p class="caption">本轮浏览器流程总耗时 ${(report.durationMs / 1000).toFixed(1)} s；各阶段耗时包含等待与测试操作，不是编辑器性能基准。注册额外验证了契约、Type Card/View ZIP、ES256 discovery/probe 和类型启用。</p><details><summary>查看冲突保留截图</summary><p>另一窗口已提交后，旧基版保存被拒绝；本地草稿仍可查看与导出。</p><img class="wide-shot" src="${conflict}" alt="两个真实 View 的版本冲突提示，草稿文字仍保留"><p>文字仍处于中文组合输入时，另一窗口提交触发真实 Host 新版本通知。编辑器保留未完成的文字，结束输入后仍可导出含原文案的冲突备份。</p><img class="wide-shot" src="${pendingInputConflict}" alt="未完成中文输入遇到真实 Host 新版本后仍保留文案的验收截图"></details><details><summary>实现中的关键保障与本轮回归范围</summary><ul><li>按内容语义比较快照，避免 CBOR 字段排序差异把正式版本误判为草稿。</li><li>保持 SBlob 的 CBOR 传输，真实 CAS 资源在关闭重开后可读取。</li><li>文字仍在输入时拒绝外部正式版本覆盖；输入完成后保留冲突草稿，可导出原生文件备份。</li><li>提交 A 期间的后续编辑 B 留在草稿；正式保存与草稿写入失败分开显示。</li><li>继承组合锁定；旋转已缩放元素时保留原矩阵尺度和图片裁剪。</li><li>外部版本先 ACK 再读取新的 Host 授权素材；读图失败阻止编辑与导出。</li><li>模板复制生成新 ID，原生导入先做引用、摘要、大小与实际图片解码校验。</li></ul></details></section>
<section><div class="section-label">04 / RUN IT LOCALLY</div><h2>一个命令进入集成工作台。</h2><div class="two"><div><pre class="code">cd &lt;your-checkout&gt;
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm prepare:host
pnpm build
pnpm dev:local</pre><p class="small">Node.js 24 + pnpm 11.25.0。默认 Portal 为 <code>127.0.0.1:8895</code>；启动会输出完整文档链接。开发持久化位于 <code>.local/dev/</code>，Ctrl+C 停止。</p></div><div><pre class="code">${verificationCommands}</pre><p class="small"><code>pnpm summary</code> 继承同一环境变量；新终端须先执行上面的变量设置。E2E 使用独立目录与端口。记录位于 <code>${evidenceDirectory}/e2e/</code>，包含 JSON、截图、导出文件与 trace；<code>${evidenceDirectory}/verification.json</code> 记录同一轮命令的时间和退出码。失败时不会生成通过报告。</p></div></div><div class="note"><strong>可复现的本地依赖</strong><p>本项目使用固定版本公共 SDK 和仓库内的兼容补丁。<code>pnpm prepare:host</code> 在 <code>.local/upstream/unidocs</code> 准备固定基线和补丁的真实 Host；也可显式设置 <code>UNIDOCS_ROOT</code> 使用兼容检出。本报告只证明此次本地组合的验收结果，不代表未打补丁的 SDK、其他 Host 或生产环境。</p></div></section>
${m2PerformanceSection}<section><div class="section-label">05 / SCOPE & LIMITS</div><h2>已交付的边界与尚未验收的部分。</h2><div class="two"><div class="note"><strong>M6 合并恢复与保留能力</strong><ul><li>已有基于共同正式版本的乐观三方合并，实时光标协作未实现。恢复记录按租户、身份和文档隔离，源包、打开意图和合并记录各最多 4 条；下载不释放名额，当前没有跨会话记录管理或清理界面。源恢复包可通过现有入口导入，合并审查包仅作存档，不能直接导入来重放选择或提交。</li><li>v3 每页独立尺寸，文档默认值仅影响新增空白页；v1/v2 继续使用冻结的统一页尺寸。自适应为有界规则布局，锁定内容原样保留，重叠、最小字号和溢出提示可定位；不保证任意设计自动达到最终排版。</li><li>三套质感模板检查中文编辑、独立图片、真实 Host 保存重开、三页隔离、PNG/SVG 对照与 .poster 重导入。原「秋日创意市集」及「秋日生活志」继续回归文字、图片、布局与保存导出。</li><li>保留 24 套可编辑文字组合、72 个分层图标和 12 套标签，支持搜索、拖入、配色与所选组件导入导出；按版本执行全设计元素上限：v1 为 200，v2/v3/v4 为 2,000；所有版本最多 20 页、8 层组合。</li><li>模板库共 18 个条目：12 个单页模板（含 3 个原摄影模板与 3 个质感精选模板）及 6 套多页模板；提供 32 个原创 SVG、16 套配色、多页、文字/图片效果、布局操作和 SVG/PDF。E2E 同时回归跨页与导出链路。</li><li>主要验收环境为桌面 Chromium；UniDocs Host 在 ≤760px 显示“移动端暂未开放”。本轮窄容器检查保留真实 Host iframe，不代表整栈手机入口可用。</li><li>内置 Noto Sans SC、Noto Serif SC、Bodoni Moda、DM Sans 四个家族，各提供 Regular/Bold，共八个字体 ID；旧版缺字按相应字重回退至 Noto Sans SC；v4 按分段指定字体排版并报告缺字，保留字体版本、摘要和 OFL 许可。</li><li>质感模板画布为 1200 × 1600 px，预置 AI 静物图与 CC0 蓝晒随包离线加载，没有运行时 AI 生成。素材面向屏幕展示，放大或 2× 导出不会增加源图细节；v4 另有渐变与六种叶元素混合模式。</li><li>单图 5 MiB、16 MP，图片、字体与完整历史字节共 6 MiB；草稿 8 MiB，下载 16 MiB。</li><li>相邻图层组合；组合透明度/可见性恢复默认后解组。</li><li>PDF 支持矢量、文字转曲和局部效果栅格化，保留明确的 RGB、文件和工作预算边界。CMYK/PDF-X、共享品牌库和在线模板市场未实现。</li></ul></div><div class="note"><strong>没有把未运行的检查写成通过</strong><ul><li>Operator 签名与注册由真实本地栈验证；类型化 Agent 工具有自动化回归。本轮未执行外部模型对话，不将工具测试等同于模型验收。</li><li>中文 composition 浏览器事件已通过；操作系统物理输入法未人工验收。</li><li>未进行跨设备逐像素一致性、复杂文种与 emoji 的全面覆盖测试；不支持字形会提示。</li><li>M2 已测量 100/500/2,000 元素性能，历史结果见上方台账引用。本验收流水线不包含独立性能基准，本页未载入本轮独立性能复测结果；后续结果见实施台账。不将 E2E 阶段耗时或历史数据称为本轮性能通过。</li><li>Host 既有 CSP 诊断和主动匿名读取产生的 401 单独归因；没有未知浏览器异常。</li></ul></div></div></section>
<section><div class="section-label">06 / DELIVERY</div><h2>代码、证据和文档均在 poster 中。</h2><div class="links"><a href="../README.md">运行与边界说明</a><a href="./poster-document-design-plan.md">原海报设计文档</a><a href="../docs/canva-feature-matrix.md">当前功能对照表</a><a href="../docs/canva-template-references.md">实际 Canva 参考与 UniDocs 样式来源</a><a href="${evidenceLink('verification.json')}">本轮验证记录</a><a href="${evidenceLink('e2e/report.json')}">E2E JSON 证据</a><a href="${evidenceLink('e2e/m3-resize/evidence.json')}">M3 尺寸证据</a><a href="${evidenceLink('e2e/m3-migration/evidence.json')}">M3 迁移证据</a><a href="optimization-plan.md">里程碑与历史性能台账</a><a href="${evidenceLink('e2e/trace.zip')}">Playwright trace</a><a href="../packages/view-poster/type-card/sample.png">模板预览</a></div><details><summary>已验收制品摘要（SHA-256）</summary>${Object.entries(current).map(([key, value]) => `<p><strong>${key}</strong><br/><code class="hash">${value}</code></p>`).join('')}</details><p class="small">报告绑定验收轮次 <code>${escape(checks.runId)}</code>。生成前检查单元/E2E 结果属于同一轮、必需命令成功，且当前制品摘要与 E2E 登记摘要一致。Poster 源码、配置、测试与素材在验收开始、结束和 HTML 发布前均核对 SHA-256，发生并行修改时明确停止。完整静态 HTML 内嵌截图与架构图，不依赖外部字体、脚本或 CDN。</p></section><div class="footer"><span>POSTER STUDIO · UNI DOCS</span><span>生成于 ${escape(date)}（Asia/Shanghai）</span></div></main></body></html>`;
await mkdir(join(root, 'docs'), { recursive: true });
await assertSourcesUnchanged(root, checks.source);
await assertHostUnchanged(root, checks.environment?.host);
await assertRuntimeUnchanged(root, checks.environment?.runtime);
const documented = html.replace('<section><div class="section-label">06 / DELIVERY</div>', `${provenanceSection}<section><div class="section-label">06 / DELIVERY</div>`);
await writeFile(join(root, 'docs/summary.html'), documented);
console.log(`Created docs/summary.html (${Buffer.byteLength(documented)} bytes), matching the verified artifacts and Host.`);
