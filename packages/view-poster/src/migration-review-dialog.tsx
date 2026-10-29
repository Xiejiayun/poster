import React, { useEffect, useRef, useState } from 'react';
import type { PreparedPosterImport } from './preview-transaction.js';
import type { PosterSession } from './session.js';
import { PagePreview } from './page-preview.js';
import { acquirePageResources, browserTextDiagnostics } from './render.js';

export function MigrationReviewDialog({ candidate, session, onApplied, onClose }: { candidate: PreparedPosterImport; session: PosterSession; onApplied(): void; onClose(): void }) {
  const [result, setCheck] = useState<{ candidate: PreparedPosterImport; errors: string[]; failed: boolean } | null>(null), [confirmedCandidate, setConfirmed] = useState<PreparedPosterImport | null>(null), [error, setError] = useState('');
  const check = result?.candidate === candidate ? result : null, confirmed = confirmedCandidate === candidate;
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setCheck(null); setConfirmed(null); setError('');
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const abort = new AbortController();
    void (async () => {
      const errors: string[] = [];
      for (const [label, scene, bytes] of [['迁移前', candidate.sourceScene, candidate.sourceBytes], ['迁移后', candidate.scene, candidate.bytes]] as const) for (const pageId of scene.pageOrder) {
        const lease = await acquirePageResources(scene, bytes, pageId, { signal: abort.signal, priority: 'preview' });
        try { for (const finding of browserTextDiagnostics(scene, pageId, lease.textLayouts)) errors.push(`${label} · ${scene.pages[pageId].name} · ${scene.elements[finding.elementId].name}：${finding.message}`); }
        finally { lease.release(); }
      }
      if (!abort.signal.aborted) setCheck({ candidate, errors, failed: false });
    })().catch(reason => { if (!abort.signal.aborted) setCheck({ candidate, errors: [reason instanceof Error ? reason.message : String(reason)], failed: true }); });
    return () => abort.abort();
  }, [candidate]);
  return <div className="modal-backdrop m4-backdrop"><div className="m4-dialog migration-review" role="dialog" aria-modal="true" aria-label="文字排版迁移预览" ref={dialog} onKeyDown={event => {
    event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    if (event.key === 'Tab') { const controls = [...dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)')]; const first = controls[0], last = controls.at(-1); if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } }
  }}><header><h2>检查文字排版迁移</h2><button aria-label="取消迁移" onClick={onClose}>×</button></header>
    <p>来源 v{candidate.sourceVersion} → 目标 v{candidate.targetVersion}。新版使用固定字体轮廓排版，换行、字距及字形位置可能发生变化。确认应用后仍需保存版本。</p>
    <p>新版仅使用指定字体，旧版浏览器回退显示的字符可能缺失。可取消，或确认后通过设计检查定位并更换字体。</p>
    <div className="m4-columns">{[['迁移前', candidate.sourceScene, candidate.sourceBytes], ['迁移后', candidate.scene, candidate.bytes]].map(([label, scene, bytes]) => {
      const value = scene as typeof candidate.scene; return <section key={String(label)}><h3>{String(label)}</h3>{value.pageOrder.map(pageId => <figure key={pageId}><PagePreview scene={value} bytes={bytes as typeof candidate.bytes} pageId={pageId} width={280}/><figcaption>{value.pages[pageId].name}</figcaption></figure>)}</section>;
    })}</div>
    {!check ? <p role="status">正在检查两种排版…</p> : check.errors.length ? <ul>{check.errors.map((message, index) => <li key={index}>{message}</li>)}</ul> : <p>两侧文字检查均未报告缺字或溢出。</p>}
    <label className="checkbox"><input aria-label="已检查迁移前后排版" type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked ? candidate : null)}/>已查看迁移前后页面与检查结果</label>
    {error && <p role="alert">{error}</p>}<footer><button onClick={onClose}>取消</button><button disabled={!check || check.failed || !confirmed} onClick={() => { try { session.applyPreparedImport(candidate); onApplied(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } }}>确认应用迁移</button></footer>
  </div></div>;
}
