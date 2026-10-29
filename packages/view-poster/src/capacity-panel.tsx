import React, { useRef, useState } from 'react';
import { pageElementIds, posterLimitsForVersion } from '@unidocs/doctype-poster';
import type { HostImplementation } from '@unidocs/view-client';
import type { PosterSession } from './session.js';
import type { PreparedPosterImport } from './preview-transaction.js';
import { safeDownloadName } from './export-options.js';
import './capacity-panel.css';

const mib = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;

/** Recovery deliberately travels through a file and an explicitly chosen clean
 * destination. Opening this panel never upgrades an immutable Host type. */
export function CapacityPanel({ session, host, title, pageId, blocked, onImported, onPrepared }: {
  session: PosterSession; host: HostImplementation; title: string; pageId: string; blocked: boolean; onImported(): void; onPrepared(candidate: PreparedPosterImport): void;
}) {
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null), scene = session.scene, limits = posterLimitsForVersion(scene.schemaVersion);
  const budget = session.budgetUsage, recoveryReason = session.recoveryImportBlockedReason;
  const run = (action: () => Promise<void>) => { setBusy(true); setNotice(''); setError(''); void action().catch(reason => setError(reason instanceof Error ? reason.message : String(reason))).finally(() => setBusy(false)); };
  const download = (bytes: Uint8Array, filename: string, contentType: string) => host.download({ filename, contentType, bytes: Uint8Array.from(bytes).buffer });
  return <details className="capacity-panel" data-testid="capacity-panel">
    <summary>容量与迁移 <span>本页 {pageElementIds(scene, pageId).length} · 全篇 {Object.keys(scene.elements).length} / {limits.elements} 个元素 · {scene.pageOrder.length} / {limits.pages} 页</span></summary>
    <div className="capacity-content">
      <dl aria-label="文档容量">
        <div><dt>当前图片与字体</dt><dd>{mib(budget.currentAssetBytes)}</dd></div>
        <div><dt>资源与保留历史</dt><dd>{mib(budget.retainedAssetBytes)} / {mib(budget.maxRetainedAssetBytes)}</dd></div>
        <div><dt>{budget.draftBytesExact ? '本地草稿包' : '草稿解压后内容（ZIP 不可写）'}</dt><dd>{mib(budget.draftBytes)}{budget.draftBytesExact ? ` / ${mib(budget.maxDraftBytes)}` : ''}</dd></div>
        <div><dt>预计正式版本</dt><dd>{mib(budget.snapshotBytes)} / {mib(budget.maxSnapshotBytes)}</dd></div>
        <div><dt>单次下载上限</dt><dd>16 MiB</dd></div>
      </dl>
      {budget.draftBudgetError && <p className="field-warning">正式内容仍可读取；本地草稿超限：{budget.draftBudgetError}</p>}
      {scene.schemaVersion === 1 ? <p>此文档使用 v1 格式，上限为 200 个元素，所有页面尺寸统一。需要新功能时，先导出恢复包，再从目录新建 v4 Poster 文档并在此导入，检查迁移前后文字排版后确认。当前旧文档仍可编辑和保存。</p>
        : scene.schemaVersion === 2 ? <p>此文档使用 v2 格式，上限为 2,000 个元素，所有页面尺寸统一。需要新功能时，导出恢复包并迁入新建的 v4 Poster 文档，检查迁移前后文字排版后确认；当前文档仍可编辑和保存。</p>
          : <p>此文档使用 v{scene.schemaVersion} 格式，各页可使用不同尺寸。{scene.schemaVersion === 4 ? '支持富文本、字体资源、渐变和贝塞尔路径。' : ''}修改新页面的默认尺寸不会改变已有页面。</p>}
      <p>恢复包保留当前内容、图片、撤销／重做历史和迁移来源。请选择同版本或更新版本、没有未保存编辑和撤销历史的文档作为目标；迁入后仍需保存版本。</p>
      <div className="capacity-actions">
        <button className="plain-button" disabled={blocked || busy || !session.canExportRecovery} onClick={() => run(async () => {
          await download(await session.exportRecovery(), `${safeDownloadName(title)}.poster-recovery`, 'application/vnd.unidocs.poster-recovery+zip'); setNotice('恢复包已导出，源文档和草稿保留。');
        })}>导出恢复包</button>
        <button className="plain-button" disabled={blocked || busy || !!recoveryReason} title={recoveryReason ?? ''} onClick={() => input.current?.click()}>导入恢复包</button>
        {session.originalDraftAvailable && <button className="plain-button" disabled={busy || blocked} onClick={() => run(async () => {
          const file = await session.exportOriginalDraft(); await download(file.bytes, file.filename, file.contentType); setNotice('原始草稿包已按原字节导出。');
        })}>下载原始草稿</button>}
      </div>
      {recoveryReason && <p className="capacity-reason">导入要求：{recoveryReason}</p>}
      {notice && <p role="status">{notice}</p>}{error && <p className="field-warning" role="alert">{error}</p>}
      <input ref={input} hidden data-testid="recovery-upload" type="file" accept=".poster-recovery" onChange={event => {
        const file = event.target.files?.[0]; event.target.value = ''; if (!file) return;
        run(async () => {
          if (file.size > 16 * 1024 * 1024) throw new Error('恢复包不能超过 16 MiB');
          const preview = session.captureScenePreview();
          try {
            const payload = new Uint8Array(await file.arrayBuffer());
            if (!session.isScenePreviewCurrent(preview.basis)) throw new Error('恢复包读取期间文档已改变，请重新导入');
            session.releaseScenePreview(preview.basis);
            const candidate = await session.prepareRecoveryImport(payload);
            if (candidate.needsTextLayoutReview) { onPrepared(candidate); setNotice('恢复包已准备，请检查迁移前后文字排版。'); }
            else { session.applyPreparedImport(candidate); onImported(); setNotice('恢复包已迁入本地草稿，请检查后保存版本。'); }
          } finally { session.releaseScenePreview(preview.basis); }
        });
      }}/>
    </div>
  </details>;
}
