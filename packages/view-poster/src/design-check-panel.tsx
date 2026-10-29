import React, { useEffect, useRef, useState } from 'react';
import { checkPosterDocument, type LocalAssetBytes, type PosterDraftScene } from '@unidocs/doctype-poster';
import { acquirePageResources, browserTextDiagnostics } from './render.js';
import { preparePageFonts } from './font-resources.js';
import './design-check.css';

export interface DesignDiagnostic {
  code: string;
  elementId: string;
  pageId: string;
  message: string;
  source: 'browser' | 'layout' | 'structure' | 'estimate';
}

export async function inspectDesign(scene: PosterDraftScene, bytes: LocalAssetBytes = {}): Promise<DesignDiagnostic[]> {
  const structural: DesignDiagnostic[] = checkPosterDocument(scene).map(finding => ({
    ...finding, source: finding.estimate ? 'estimate' : 'structure',
  }));
  const browser: DesignDiagnostic[] = [];
  if (scene.schemaVersion === 4) {
    for (const pageId of scene.pageOrder) {
      const lease = await acquirePageResources(scene, bytes, pageId, { priority: 'preview' });
      try { browser.push(...browserTextDiagnostics(scene, pageId, lease.textLayouts).map(finding => ({ ...finding, source: 'layout' as const }))); }
      finally { lease.release(); }
    }
  } else {
    await preparePageFonts(scene); browser.push(...browserTextDiagnostics(scene).map(finding => ({ ...finding, source: 'browser' as const })));
  }
  return [...browser, ...structural];
}

const sourceNames = { browser: '浏览器实测', layout: '共享字体排版', structure: '结构提示', estimate: '排版估计' };
const EMPTY_BYTES: LocalAssetBytes = Object.freeze({});

export function DesignCheckPanel({ scene, bytes = EMPTY_BYTES, onClose, onLocate }: {
  scene: PosterDraftScene;
  bytes?: LocalAssetBytes;
  onClose(): void;
  onLocate(finding: DesignDiagnostic): void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [result, setResult] = useState<{ scene: PosterDraftScene; findings: DesignDiagnostic[]; error: string } | null>(null);
  const current = result?.scene === scene ? result : null;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  useEffect(() => {
    let cancelled = false;
    void inspectDesign(scene, bytes).then(findings => {
      if (!cancelled) setResult({ scene, findings, error: '' });
    }).catch(error => {
      if (!cancelled) setResult({ scene, findings: [], error: error instanceof Error ? error.message : String(error) });
    });
    return () => { cancelled = true; };
  }, [scene, bytes]);
  return <div className="modal-backdrop design-check-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="design-check-dialog" ref={panel} role="dialog" aria-modal="true" aria-label="设计检查" aria-describedby="design-check-scope" onKeyDown={event => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
      if (event.key === 'Tab') {
        const items = [...panel.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const first = items[0], last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }}>
      <header className="design-check-heading"><h2>设计检查</h2><button aria-label="关闭设计检查" onClick={onClose}>×</button></header>
      <p id="design-check-scope">检查当前设计的全部页面。{scene.schemaVersion === 4 ? '共享字体排版与画布、导出使用相同字形，检查文字溢出和缺字。' : '浏览器实测使用当前字体检查文字溢出和缺字；排版估计仅供参考。'}结构提示检查占位与几何边界。没有提示也不代表视觉验收通过。</p>
      <div className="design-check-results" aria-busy={!current}>
        {!current ? <p role="status">正在检查全部页面…</p> : current.error ? <p role="alert">检查未完成：{current.error}</p> : <>
          <p role="status">已检查 {scene.pageOrder.length} 页，共 {current.findings.length} 条提示</p>
          {scene.pageOrder.map((pageId, index) => {
            const findings = current.findings.filter(finding => finding.pageId === pageId);
            return <section className="design-check-page" key={pageId} aria-label={`第 ${index + 1} 页：${scene.pages[pageId].name}`}>
              <h3>第 {index + 1} 页 · {scene.pages[pageId].name}<span>{findings.length} 条</span></h3>
              {findings.length ? <ul>{findings.map(finding => <li key={`${finding.code}-${finding.elementId}`}>
                <button data-testid={`diagnostic-${finding.code}-${finding.elementId}`} aria-label={`查看第 ${index + 1} 页：${scene.elements[finding.elementId].name}：${finding.message}`} onClick={() => onLocate(finding)}>
                  <span className={`diagnostic-source diagnostic-${finding.source}`}>{sourceNames[finding.source]}</span>
                  <strong>{scene.elements[finding.elementId].name}</strong><span>{finding.message}</span><small>定位元素 →</small>
                </button>
              </li>)}</ul> : <p className="design-check-empty">未发现上述检查范围内的问题，请继续核对画面。</p>}
            </section>;
          })}
        </>}
      </div>
    </div>
  </div>;
}
