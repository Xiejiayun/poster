import React, { useEffect, useRef, useState } from 'react';
import { pathCommands, type PathElementV4, type PathGeometry, type Point } from '@unidocs/doctype-poster';
import { commandsData } from './render-v4.js';
import { BezierEditSession } from './bezier-edit-session.js';

export function PathEditorDialog({ element, stale = false, onBackup, onApply, onClose }: { element: PathElementV4; stale?: boolean; onBackup?(geometry: PathGeometry): Promise<void>; onApply(geometry: PathGeometry): void; onClose(): void }) {
  const [session] = useState(() => new BezierEditSession(element.geometry)), [, refresh] = useState(0), [selected, setSelected] = useState({ subpath: 0, node: 0 }), [error, setError] = useState('');
  const [backingUp, setBackingUp] = useState(false), [backedUp, setBackedUp] = useState(false);
  const svg = useRef<SVGSVGElement>(null), dialog = useRef<HTMLDivElement>(null), drag = useRef<{ subpath: number; node: number; part: 'anchor' | 'in' | 'out' } | null>(null);
  useEffect(() => { const previous = document.activeElement as HTMLElement | null; dialog.current?.querySelector<HTMLButtonElement>('button')?.focus(); return () => { if (previous?.isConnected) previous.focus(); }; }, []);
  const [viewBox] = useState(() => { const points = session.geometry.subpaths.flatMap(s => s.nodes.flatMap(n => [n.anchor, ...(n.in ? [n.in] : []), ...(n.out ? [n.out] : [])])); const minX = Math.min(0, ...points.map(p => p[0])), minY = Math.min(0, ...points.map(p => p[1])), width = Math.max(element.width, ...points.map(p => p[0])) - minX, height = Math.max(element.height, ...points.map(p => p[1])) - minY, padding = Math.max(width, height) * .15 + 10; return [minX - padding, minY - padding, width + padding * 2, height + padding * 2]; });
  const radius = Math.max(viewBox[2], viewBox[3]) / 70;
  const run = (work: () => void) => { try { work(); setError(''); setBackedUp(false); refresh(value => value + 1); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } };
  const current = session.geometry.subpaths[selected.subpath].nodes[selected.node];
  return <div className="modal-backdrop m4-backdrop"><div className="m4-dialog" ref={dialog} role="dialog" aria-modal="true" aria-label="贝塞尔路径编辑" onKeyDown={event => {
    event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    if (event.key === 'Tab') { const controls = [...dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled)')]; const first = controls[0], last = controls.at(-1); if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } }
  }}>
    <header><h2>编辑路径节点</h2><button aria-label="取消路径编辑" onClick={onClose}>×</button></header>
    {stale && <p role="alert">编辑目标已变化，未完成路径仍保留在此窗口，不能应用到当前文档。请下载备份；关闭会放弃此处的编辑。</p>}
    <svg className="bezier-preview" ref={svg} viewBox={viewBox.join(' ')} aria-label="路径节点画布" onPointerMove={event => {
      const active = drag.current, matrix = svg.current?.getScreenCTM(); if (!active || !matrix) return;
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()); run(() => session.move(active.subpath, active.node, active.part, [point.x, point.y]));
    }} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
      <path d={commandsData(pathCommands(session.geometry))} fill="none" stroke="#6e34c3" strokeWidth={radius / 3}/>
      {session.geometry.subpaths.flatMap((subpath, si) => subpath.nodes.map((node, ni) => <g key={`${si}:${ni}`}>
        {(['in', 'out'] as const).map(part => node[part] && <g key={part}><line x1={node.anchor[0]} y1={node.anchor[1]} x2={node[part][0]} y2={node[part][1]} stroke="#9090a5" strokeWidth={radius / 6}/><circle cx={node[part][0]} cy={node[part][1]} r={radius * .65} fill="#fff" stroke="#6e34c3" strokeWidth={radius / 5} onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); drag.current = { subpath: si, node: ni, part }; setSelected({ subpath: si, node: ni }); }}/></g>)}
        <circle cx={node.anchor[0]} cy={node.anchor[1]} r={radius} fill={selected.subpath === si && selected.node === ni ? '#d53b79' : '#6e34c3'} onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); drag.current = { subpath: si, node: ni, part: 'anchor' }; setSelected({ subpath: si, node: ni }); }}/>
      </g>))}
    </svg>
    <label>节点<select aria-label="路径节点" value={`${selected.subpath}:${selected.node}`} onChange={event => { const [subpath, node] = event.target.value.split(':').map(Number); setSelected({ subpath, node }); }}>{session.geometry.subpaths.flatMap((subpath, si) => subpath.nodes.map((_, ni) => <option key={`${si}:${ni}`} value={`${si}:${ni}`}>子路径 {si + 1} · 节点 {ni + 1}</option>))}</select></label>
    <div className="two-col">{[0, 1].map(axis => <label key={axis}>锚点 {axis ? 'Y' : 'X'}<input aria-label={`路径锚点${axis ? 'Y' : 'X'}`} type="number" value={Math.round(current.anchor[axis] * 100) / 100} onChange={event => run(() => { const target: Point = [...current.anchor]; target[axis] = Number(event.target.value); session.move(selected.subpath, selected.node, 'anchor', target); })}/></label>)}</div>
    <label>节点模式<select aria-label="节点模式" value={current.mode} onChange={event => run(() => session.mode(selected.subpath, selected.node, event.target.value as typeof current.mode))}><option value="corner">角点</option><option value="smooth">平滑</option><option value="symmetric">对称</option></select></label>
    <label className="checkbox"><input aria-label="闭合子路径" type="checkbox" checked={session.geometry.subpaths[selected.subpath].closed} onChange={event => run(() => { session.geometry.subpaths[selected.subpath].closed = event.target.checked; })}/>闭合当前子路径</label>
    <button disabled={!session.geometry.subpaths[selected.subpath].closed && selected.node === session.geometry.subpaths[selected.subpath].nodes.length - 1} onClick={() => run(() => session.split(selected.subpath, selected.node))}>在后续线段中点插入节点</button>
    <p>拖动锚点或控制手柄；平滑节点保持方向，对称节点保持方向与长度。完成编辑后可一次撤销。</p>
    {error && <p role="alert">{error}</p>}{backedUp && <p role="status">未完成编辑备份已下载。</p>}<footer><button onClick={onClose}>取消</button>{stale && onBackup && <button disabled={backingUp} onClick={async () => { setBackingUp(true); try { await onBackup(session.finish()); setBackedUp(true); setError(''); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBackingUp(false); } }}>备份未完成编辑</button>}<button disabled={stale} onClick={() => run(() => onApply(session.finish()))}>完成路径编辑</button></footer>
  </div></div>;
}
