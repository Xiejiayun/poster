import React, { useEffect, useRef, useState } from 'react';
import { effectivePageSize, pageElementIds } from '@unidocs/doctype-poster';
import type { PosterSession } from './session.js';
import type { ScenePreviewInput } from './preview-transaction.js';
import { prepareResizePreview, RESIZE_PREVIEW_BATCH_PAGES, type ResizePreview } from './resize-preview.js';
import { resizeRequestKey, resizeRole, type ResizeAnchor, type ResizeElementSettings, type ResizeFinding, type ResizeMode, type ResizeRequest, type ResizeRole } from './resize-plan.js';
import './resize-panel.css';

const FINDINGS_PER_PAGE = 50;

export function ResizePanel({ session, pageId, onClose, onLocate }: {
  session: PosterSession; pageId: string; onClose(): void; onLocate(finding: ResizeFinding): void;
}) {
  const scene = session.scene, size = effectivePageSize(scene, pageId), panel = useRef<HTMLDivElement>(null);
  const [scope, setScope] = useState<'current' | 'selected' | 'all'>('current'), [selectedPages, setSelectedPages] = useState([pageId]);
  const [width, setWidth] = useState(size.width), [height, setHeight] = useState(size.height), [mode, setMode] = useState<ResizeMode>('adaptive');
  const [minimum, setMinimum] = useState({ title: 48, body: 16 }), [settings, setSettings] = useState<Record<string, ResizeElementSettings>>({}), [elementId, setElementId] = useState('');
  const [state, setState] = useState<'editing' | 'preparing' | 'ready' | 'failed'>('editing'), [result, setResult] = useState<ResizePreview | null>(null), [error, setError] = useState('');
  const [findingPage, setFindingPage] = useState(0);
  const [, refresh] = useState(0), controller = useRef<AbortController | null>(null), capture = useRef<ScenePreviewInput | null>(null), generation = useRef(0);
  const pageIds = scope === 'all' ? scene.pageOrder : scope === 'current' ? [pageId] : selectedPages;
  const ids = pageIds.filter(id => scene.pages[id]).flatMap(id => pageElementIds(scene, id));
  const request: ResizeRequest = { pageIds, width, height, mode, minimumWorldFontSize: minimum, elements: Object.fromEntries(Object.entries(settings).filter(([id]) => ids.includes(id))) };
  let requestKey = '', requestError = '';
  try { requestKey = resizeRequestKey(scene, request); } catch (reason) { requestError = reason instanceof Error ? reason.message : String(reason); }
  const currentKey = useRef(requestKey); currentKey.current = requestKey;
  const release = () => { generation.current++; controller.current?.abort(); controller.current = null; if (capture.current) session.releaseScenePreview(capture.current.basis); capture.current = null; };
  const invalidate = () => { release(); setState('editing'); setResult(null); setError(''); setFindingPage(0); };
  const close = () => { release(); onClose(); };
  useEffect(() => session.subscribe(() => refresh(value => value + 1)), [session]);
  useEffect(() => { setSelectedPages(old => { const next = old.filter(id => scene.pageOrder.includes(id)); return next.length === old.length ? old : next; }); }, [scene.pageOrder]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null; panel.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => { release(); if (previous?.isConnected) previous.focus(); };
  }, [session]);
  useEffect(() => {
    if (capture.current && (!session.isScenePreviewCurrent(capture.current.basis) || result && result.requestKey !== requestKey)) invalidate();
  }, [scene, requestKey, result, session, session.readOnly, session.pendingInput, session.preparing]);
  const preview = async (previewStart = 0) => {
    invalidate();
    if (requestError) { setError(requestError); setState('failed'); return; }
    const run = generation.current, abort = new AbortController(); controller.current = abort; setState('preparing');
    try {
      const input = session.captureScenePreview(); capture.current = input;
      const prepared = await prepareResizePreview(input, request, { signal: abort.signal, previewStart });
      if (run !== generation.current || abort.signal.aborted) { prepared.release(); return; }
      if (prepared.requestKey !== currentKey.current || !session.isScenePreviewCurrent(input.basis)) throw new Error('设计、素材或保存状态已变化，请重新生成预览');
      setResult(prepared); setState('ready');
    } catch (reason) {
      if (run !== generation.current || abort.signal.aborted) return;
      release(); setError(reason instanceof Error ? reason.message : String(reason)); setState('failed');
    }
  };
  const current = result && capture.current && result.requestKey === requestKey && session.isScenePreviewCurrent(capture.current.basis) ? result : null;
  const findings = current ? [...current.findings].sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error')) : [];
  const findingStart = findingPage * FINDINGS_PER_PAGE, collisionPairs = findings.reduce((sum, finding) => sum + (finding.collisionCount ?? 0), 0) / 2;
  const apply = () => {
    try {
      if (!current || !capture.current || current.requestKey !== currentKey.current) throw new Error('预览已过期，请重新生成');
      if (current.findings.some(finding => finding.severity === 'error')) throw new Error('请先解决预览中的错误');
      session.applyScenePreview(capture.current.basis, current.scene); close();
    } catch (reason) { release(); setResult(null); setState('failed'); setError(reason instanceof Error ? reason.message : String(reason)); }
  };
  const selectedElement = ids.includes(elementId) ? elementId : ids[0] ?? '', element = scene.elements[selectedElement], setting = settings[selectedElement] ?? {};
  const setElementSetting = (patch: ResizeElementSettings) => { invalidate(); setSettings(old => ({ ...old, [selectedElement]: { ...old[selectedElement], ...patch } })); };
  return <div className="modal-backdrop resize-backdrop" onClick={event => { if (event.currentTarget === event.target) close(); }}>
    <div className="resize-dialog" role="dialog" aria-modal="true" aria-label="调整页面尺寸" ref={panel} onKeyDown={event => {
      event.stopPropagation(); if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key === 'Tab') {
        const items = [...panel.current!.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),summary,[tabindex="0"]')].filter(item => item.getClientRects().length);
        const first = items[0], last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }}>
      <header><h2>调整页面尺寸</h2><button aria-label="关闭尺寸调整" onClick={close}>×</button></header>
      <p>选择页面并预览新布局。应用后可一次撤销；新页面默认尺寸单独设置。</p>
      <div className="resize-controls">
        <label>调整范围<select aria-label="尺寸调整范围" value={scope} onChange={event => { invalidate(); setScope(event.target.value as typeof scope); }}><option value="current">当前页</option><option value="selected">所选页面</option><option value="all">全部页面</option></select></label>
        {scope === 'selected' && <fieldset className="resize-page-selection"><legend>选择页面</legend>{scene.pageOrder.map((id, index) => {
          const value = effectivePageSize(scene, id); return <label key={id}><input type="checkbox" aria-label={`调整第 ${index + 1} 页 ${scene.pages[id].name}`} checked={selectedPages.includes(id)} onChange={event => { invalidate(); setSelectedPages(old => event.target.checked ? [...old, id] : old.filter(value => value !== id)); }}/><span>{index + 1}. {scene.pages[id].name}<small>{value.width} × {value.height}</small></span></label>;
        })}</fieldset>}
        <div className="resize-dimensions"><label>目标宽度<input aria-label="目标页面宽度" type="number" min="64" max="4096" value={width} onChange={event => { invalidate(); setWidth(Number(event.target.value)); }}/></label><span>×</span><label>目标高度<input aria-label="目标页面高度" type="number" min="64" max="4096" value={height} onChange={event => { invalidate(); setHeight(Number(event.target.value)); }}/></label></div>
        <label>内容处理<select aria-label="尺寸适配模式" value={mode} onChange={event => { invalidate(); setMode(event.target.value as ResizeMode); }}><option value="none">只改画板 · 内容保持原位</option><option value="contain">等比适配 · 整页居中</option><option value="adaptive">自适应 · 调整框与文字换行</option></select></label>
        {mode === 'adaptive' && <><p className="resize-help">默认按页面比例调整边距；文字保持等比字形。分组、路径及旋转内容整体等比适配，锁定内容保持原位。</p><div className="resize-dimensions"><label>标题最小字号<input aria-label="标题最小字号" type="number" min="1" max="512" value={minimum.title} onChange={event => { invalidate(); setMinimum(old => ({ ...old, title: Number(event.target.value) })); }}/></label><label>正文最小字号<input aria-label="正文最小字号" type="number" min="1" max="512" value={minimum.body} onChange={event => { invalidate(); setMinimum(old => ({ ...old, body: Number(event.target.value) })); }}/></label></div>
          {element && <details className="resize-element-settings"><summary>元素锚点与固定边距</summary><label>元素<select aria-label="调整布局的元素" value={selectedElement} onChange={event => setElementId(event.target.value)}>{ids.map(id => <option key={id} value={id}>{scene.elements[id].name}</option>)}</select></label><label>布局角色<select aria-label="元素布局角色" value={resizeRole(element, setting)} onChange={event => setElementSetting({ role: event.target.value as ResizeRole })}><option value="title">标题</option><option value="body">正文 / 普通元素</option><option value="image">图片</option><option value="background">背景</option></select></label>
            {(['x', 'y'] as const).map(axis => <fieldset key={axis}><legend>{axis === 'x' ? '水平' : '垂直'}布局</legend><label>锚点<select aria-label={`${axis} 轴锚点`} value={setting[axis]?.anchor ?? 'stretch'} onChange={event => setElementSetting({ [axis]: { ...setting[axis], anchor: event.target.value as ResizeAnchor } })}><option value="stretch">两侧边距</option><option value="start">起始边</option><option value="center">中心</option><option value="end">结束边</option></select></label><div className="resize-dimensions">{(['start', 'end', 'offset'] as const).map(key => <label key={key}>{key === 'start' ? '起始边距' : key === 'end' ? '结束边距' : '中心偏移'}<input type="number" aria-label={`${axis} ${key}`} placeholder="自动" value={setting[axis]?.[key] ?? ''} onChange={event => { const next = { ...setting[axis], anchor: setting[axis]?.anchor ?? 'stretch' }; if (event.target.value === '') delete next[key]; else next[key] = Number(event.target.value); setElementSetting({ [axis]: next }); }}/></label>)}</div></fieldset>)}
          </details>}
        </>}
      </div>
      {(requestError || error) && <p role="alert" className="resize-error">{error || requestError}</p>}
      <div className="resize-preview-results" aria-busy={state === 'preparing'}>
        {state === 'preparing' && <p role="status">正在准备图片、字体并检查实际文字布局…</p>}
        {current && <><p role="status">已检查 {current.pageIds.length} 页，{current.findings.length} 条提示{collisionPairs > 0 ? `；${collisionPairs} 对新增或加重重叠，按元素汇总` : ''}</p>
          {current.pageIds.length > RESIZE_PREVIEW_BATCH_PAGES && <nav className="resize-result-navigation" aria-label="页面预览分组"><button disabled={current.previewStart === 0} onClick={() => void preview(Math.max(0, current.previewStart - RESIZE_PREVIEW_BATCH_PAGES))}>上一组页面</button><span>显示第 {current.previewStart + 1}–{current.previewStart + current.previews.length} 页，共 {current.pageIds.length} 页</span><button disabled={current.previewStart + current.previews.length >= current.pageIds.length} onClick={() => void preview(current.previewStart + RESIZE_PREVIEW_BATCH_PAGES)}>下一组页面</button></nav>}
          {current.previews.map(value => <section key={value.pageId} className="resize-page-preview"><h3>{scene.pages[value.pageId].name}</h3><div className="resize-comparison">{(['before', 'after'] as const).map(side => <figure key={side}><figcaption>{side === 'before' ? '调整前' : '调整后'}</figcaption><img src={value[side].url} width={value[side].width} height={value[side].height} alt={`${scene.pages[value.pageId].name}${side === 'before' ? '调整前' : '调整后'}`}/></figure>)}</div></section>)}
          {findings.length > 0 && <><p data-testid="resize-findings-count">显示第 {findingStart + 1}–{Math.min(findings.length, findingStart + FINDINGS_PER_PAGE)} 条，共 {findings.length} 条提示</p><ul className="resize-findings">{findings.slice(findingStart, findingStart + FINDINGS_PER_PAGE).map((finding, index) => <li key={`${finding.code}-${finding.elementId}-${index}`} data-severity={finding.severity}><button onClick={() => { close(); onLocate(finding); }}><strong>{finding.severity === 'error' ? '错误' : '提示'} · {scene.pages[finding.pageId].name}</strong><span>{finding.message}</span><small>定位 →</small></button>
            {!!finding.relatedElementIds?.length && <div className="resize-related-elements"><span>重叠对象{finding.collisionCount! > finding.relatedElementIds.length ? `（可直接定位前 ${finding.relatedElementIds.length} 个，共 ${finding.collisionCount} 个）` : ''}：</span>{finding.relatedElementIds.map(id => <button key={id} onClick={() => { close(); onLocate({ ...finding, elementId: id }); }}>{scene.elements[id].name} →</button>)}</div>}
          </li>)}</ul>{findings.length > FINDINGS_PER_PAGE && <nav className="resize-result-navigation" aria-label="检查提示分页"><button disabled={findingPage === 0} onClick={() => setFindingPage(value => value - 1)}>上一组提示</button><span>{findingPage + 1} / {Math.ceil(findings.length / FINDINGS_PER_PAGE)}</span><button disabled={findingStart + FINDINGS_PER_PAGE >= findings.length} onClick={() => setFindingPage(value => value + 1)}>下一组提示</button></nav>}</>}
        </>}
      </div>
      <footer><button className="plain-button" onClick={close}>取消</button><button className="plain-button" disabled={!!requestError || state === 'preparing'} onClick={() => void preview()}>生成预览</button><button className="button primary" disabled={!current || current.findings.some(finding => finding.severity === 'error')} onClick={apply}>{current?.findings.length ? `应用（保留 ${current.findings.length} 条提示）` : '应用尺寸'}</button></footer>
    </div>
  </div>;
}
