import React, { useEffect, useMemo, useState } from 'react';
import type { HostImplementation } from '@unidocs/view-client';
import type { MergeChoice } from '../../doctype-poster/src/merge-v4-types.js';
import type { PosterSession } from './session.js';
import { PagePreview } from './page-preview.js';
import './merge-panel.css';

const labels: Record<MergeChoice, string> = { base: '共同基版', local: '我的修改', remote: '最新版本', 'keep-both': '保留双方' };
export default function MergePanel({ session, host }: { session: PosterSession; host: HostImplementation }) {
  const [, refresh] = useState(0), [error, setError] = useState('');
  const controller = session.recoveryController;
  const preview = useMemo(() => controller?.reviewPreview() ?? null, [controller, controller?.reviewRevision]);
  useEffect(() => controller?.subscribe(() => refresh(value => value + 1)), [controller]);
  const act = (fn: () => Promise<unknown>) => { setError(''); void fn().catch(error => setError(error instanceof Error ? error.message : String(error))); };
  const backup = async (kind: 'source' | 'merge', recovery = controller) => {
    if (!recovery) throw new Error('恢复记录尚未准备。');
    const bytes = kind === 'source' ? recovery.backupSource() : recovery.backupMerge();
    await host.download({ filename: kind === 'source' ? 'poster-source-recovery.zip' : 'poster-merge-review.zip', contentType: 'application/zip', bytes: Uint8Array.from(bytes).buffer });
  };
  return <section className="merge-review" aria-label="版本合并审查" data-testid="merge-review">
    <div className="merge-heading"><strong>版本合并审查</strong><span>{session.status}</span></div>
    {(!controller || (controller.phase === 'complete' && session.conflict)) && (session.recoveryBlocked ? <p role="alert">恢复初始化未完成，请重新载入文档继续核对。当前正式版本保持只读，恢复记录仍由 Host 保留。</p> : <><p>先保留完整草稿，再从 Host 打开最新正式版本，逐项审查双方修改。</p><button className="button primary" disabled={!session.canExportRecovery} onClick={() => act(() => session.beginRecoveryMerge())}>保留草稿并准备合并</button></>)}
    {controller && <>
      {controller.phase === 'complete' && <p>上次恢复已完成，备份继续保留。</p>}
      {controller.phase === 'prepared' && <p>恢复源已持久保存。请使用文档页上的“打开最新版本”按钮建立新连接。</p>}
      {controller.phase === 'unknown' && <p role="alert">提交结果尚未确认。重复保存与 Agent 已暂停；请保留备份并打开最新版本核对。</p>}
      {controller.formalMatch && <p>该内容已在正式版本中。完成审查后可确认使用当前版本；原提交来源仍未确认。</p>}
      {controller.issues.length > 0 && <ul>{controller.issues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>}
      {controller.phase !== 'complete' && controller.conflicts.length > 0 && <div className="merge-conflicts">{controller.conflicts.map(conflict => <fieldset key={conflict.id} disabled={controller.busy || controller.phase !== 'review'}>
        <legend>{conflict.target} · {conflict.fields.join('、') || conflict.kind}</legend>
        <div className="merge-options">{conflict.allowedChoices.map(choice => <button key={choice} type="button" className="plain-button" aria-pressed={controller.choices[conflict.id] === choice} onClick={() => act(() => controller.choose(conflict.id, choice))}>{labels[choice]}</button>)}</div>
        <details><summary>查看三方内容</summary><div className="merge-values">{(['base', 'local', 'remote'] as const).map(side => <div key={side}><strong>{labels[side]}</strong><pre>{conflict.candidates[side].present ? JSON.stringify(conflict.candidates[side].value, null, 2) : '此版本中不存在'}</pre></div>)}</div></details>
      </fieldset>)}</div>}
      {controller.phase === 'review' && controller.conflicts.length === 0 && <p>双方修改可自动组合。请确认后保存为新的正式版本。</p>}
      {preview && controller.phase !== 'complete' && <details open><summary>完整合并结果 · {preview.scene.pageOrder.length} 页</summary><div className="merge-pages">{preview.scene.pageOrder.map(pageId => <figure key={pageId}><PagePreview scene={preview.scene} bytes={preview.bytes} pageId={pageId} width={180}/><figcaption>{preview.scene.pages[pageId].name}</figcaption></figure>)}</div></details>}
      <div className="merge-actions">
        {controller.hasSource && <button className="plain-button" onClick={() => act(() => backup('source'))}>下载源恢复包</button>}
        {controller.hasMerge && <button className="plain-button" onClick={() => act(() => backup('merge'))}>下载合并审查包</button>}
        {controller.canCancel && <button className="plain-button" disabled={controller.busy} onClick={() => act(() => controller.cancelPrepared())}>取消打开，保留源包</button>}
        {['failed', 'unknown'].includes(controller.phase) && !controller.canCancel && <button className="button secondary" disabled={controller.busy} onClick={() => act(() => controller.reopen())}>重新核对并准备打开</button>}
        {controller.phase === 'review' && <button className="button primary" disabled={!controller.canConfirm} onClick={() => act(() => controller.confirm())}>{controller.formalMatch ? '确认使用正式版本' : '确认并保存合并版本'}</button>}
      </div>
    </>}
    {session.completedRecoveries.length > 0 && <details><summary>此前恢复包 · {session.completedRecoveries.length} 次</summary>{session.completedRecoveries.map((recovery, index) => <div className="merge-actions" key={index}>
      {recovery.hasSource && <button className="plain-button" onClick={() => act(() => backup('source', recovery))}>下载第 {index + 1} 次源恢复包</button>}
      {recovery.hasMerge && <button className="plain-button" onClick={() => act(() => backup('merge', recovery))}>下载第 {index + 1} 次合并审查包</button>}
    </div>)}</details>}
    {(error || controller?.error) && <p role="alert">{error || controller?.error}</p>}
  </section>;
}
