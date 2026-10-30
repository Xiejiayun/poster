import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { pathCommands, type PathElementV4, type PathGeometry, type Point } from '@unidocs/doctype-poster';
import { commandsData } from './render-v4.js';
import { BezierEditSession, type BezierGeometry } from './bezier-edit-session.js';
import { useDialogFocus } from './dialog-focus.js';

type Part = 'anchor' | 'in' | 'out';
type PathDrag = { pointerId: number; target: SVGSVGElement; subpath: number; node: number; part: Part; before: BezierGeometry };
const partNames = { anchor: '锚点', in: '入控制柄', out: '出控制柄' };

export function PathEditorDialog({ element, stale = false, onBackup, onApply, onClose }: { element: PathElementV4; stale?: boolean; onBackup?(geometry: PathGeometry): Promise<void>; onApply(geometry: PathGeometry): void; onClose(): void }) {
  const [session] = useState(() => new BezierEditSession(element.geometry)), [, refresh] = useState(0), [selected, setSelected] = useState({ subpath: 0, node: 0 }), [part, setPart] = useState<Part>('anchor'), [error, setError] = useState('');
  const [backingUp, setBackingUp] = useState(false), [backedUp, setBackedUp] = useState(false);
  const svg = useRef<SVGSVGElement>(null), dialog = useRef<HTMLDivElement>(null), drag = useRef<PathDrag | null>(null), pointers = useRef(new Set<number>()), draining = useRef(false);
  const finishDrag = (cancel: boolean, render = true) => {
    const active = drag.current; drag.current = null;
    if (!active) return;
    if (cancel) { session.geometry = active.before; if (render) refresh(value => value + 1); }
    // Clear the owner before release; an automatic lostcapture after pointerup is harmless.
    if (active.target.hasPointerCapture(active.pointerId)) active.target.releasePointerCapture(active.pointerId);
  };
  const close = () => { finishDrag(true); onClose(); };
  const focus = useDialogFocus({ container: dialog, onRequestClose: close });
  useLayoutEffect(() => { if (stale) { finishDrag(true); draining.current = pointers.current.size > 0; } }, [stale]);
  useEffect(() => {
    const cancel = () => { finishDrag(true); pointers.current.clear(); draining.current = false; };
    const hidden = () => { if (document.hidden) cancel(); };
    const end = (event: PointerEvent) => {
      if (!pointers.current.has(event.pointerId)) return;
      if (drag.current?.pointerId === event.pointerId) finishDrag(event.type === 'pointercancel');
      pointers.current.delete(event.pointerId); if (!pointers.current.size) draining.current = false;
    };
    window.addEventListener('blur', cancel); document.addEventListener('visibilitychange', hidden); window.addEventListener('pointerup', end, true); window.addEventListener('pointercancel', end, true);
    return () => { window.removeEventListener('blur', cancel); document.removeEventListener('visibilitychange', hidden); window.removeEventListener('pointerup', end, true); window.removeEventListener('pointercancel', end, true); finishDrag(true, false); };
  }, []);
  const [viewBox] = useState(() => { const points = session.geometry.subpaths.flatMap(s => s.nodes.flatMap(n => [n.anchor, ...(n.in ? [n.in] : []), ...(n.out ? [n.out] : [])])); const minX = Math.min(0, ...points.map(p => p[0])), minY = Math.min(0, ...points.map(p => p[1])), width = Math.max(element.width, ...points.map(p => p[0])) - minX, height = Math.max(element.height, ...points.map(p => p[1])) - minY, padding = Math.max(width, height) * .15 + 10; return [minX - padding, minY - padding, width + padding * 2, height + padding * 2]; });
  const radius = Math.max(viewBox[2], viewBox[3]) / 70;
  const run = (work: () => void, pointer = false) => {
    if (!pointer) { finishDrag(true); draining.current = pointers.current.size > 0; }
    try { work(); setError(''); setBackedUp(false); refresh(value => value + 1); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };
  const current = session.geometry.subpaths[selected.subpath].nodes[selected.node], coordinate = current[part];
  return <div className="modal-backdrop m4-backdrop" onPointerDown={focus.onPointerDown}><div className="m4-dialog" ref={dialog} role="dialog" aria-modal="true" aria-label="贝塞尔路径编辑" tabIndex={-1} onKeyDown={focus.onKeyDown}>
    <header><h2>编辑路径节点</h2><button aria-label="取消路径编辑" onClick={close}>×</button></header>
    {stale && <p role="alert">编辑目标已变化，未完成路径仍保留在此窗口，不能应用到当前文档。请下载备份；关闭会放弃此处的编辑。</p>}
    <svg className="bezier-preview" ref={svg} viewBox={viewBox.join(' ')} aria-label="路径节点画布" style={{ touchAction: 'none' }} onPointerDown={event => {
      if (event.button !== 0 || stale) return;
      event.preventDefault(); pointers.current.add(event.pointerId);
      if (pointers.current.size > 1 || draining.current) { finishDrag(true); draining.current = true; return; }
      const matrix = svg.current?.getScreenCTM(); if (!matrix) return;
      // Measure in CSS pixels on every press, so zoom/rotation/resize cannot shrink
      // touch targets. One distance-based hit test avoids overlapping SVG circles
      // stealing all nearby nodes; the selected part wins a genuine overlap.
      const coarse = event.pointerType !== 'mouse';
      const candidates = session.geometry.subpaths.flatMap((subpath, si) => subpath.nodes.flatMap((node, ni) => (['anchor', 'in', 'out'] as const).flatMap(candidate => {
        const point = node[candidate]; if (!point) return [];
        const screen = new DOMPoint(...point).matrixTransform(matrix), distance = Math.hypot(screen.x - event.clientX, screen.y - event.clientY);
        const hitRadius = coarse ? 22 : Math.max(7, radius * Math.hypot(matrix.a, matrix.b) * (candidate === 'anchor' ? 1 : .65));
        return distance <= hitRadius ? [{ subpath: si, node: ni, part: candidate, distance, preferred: selected.subpath === si && selected.node === ni && part === candidate }] : [];
      })));
      candidates.sort((a, b) => Number(b.preferred) - Number(a.preferred) || a.distance - b.distance || a.subpath - b.subpath || a.node - b.node || a.part.localeCompare(b.part));
      const target = candidates[0]; if (!target) return;
      drag.current = { ...target, pointerId: event.pointerId, target: event.currentTarget, before: structuredClone(session.geometry) }; setSelected({ subpath: target.subpath, node: target.node }); setPart(target.part);
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch (reason) { if (!(reason instanceof DOMException && reason.name === 'NotFoundError')) throw reason; }
    }} onPointerMove={event => {
      const active = drag.current, matrix = svg.current?.getScreenCTM(); if (!active || active.pointerId !== event.pointerId || draining.current || !matrix) return;
      event.preventDefault(); const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()); run(() => session.move(active.subpath, active.node, active.part, [point.x, point.y]), true);
    }} onLostPointerCapture={event => { if (drag.current?.pointerId === event.pointerId) { finishDrag(true); draining.current = pointers.current.size > 0; } }}>
      <path d={commandsData(pathCommands(session.geometry))} fill="none" stroke="#6e34c3" strokeWidth={radius / 3} pointerEvents="none"/>
      {session.geometry.subpaths.flatMap((subpath, si) => subpath.nodes.map((node, ni) => <g key={`${si}:${ni}`} pointerEvents="none">
        {(['in', 'out'] as const).map(candidate => node[candidate] && <g key={candidate}><line x1={node.anchor[0]} y1={node.anchor[1]} x2={node[candidate][0]} y2={node[candidate][1]} stroke="#9090a5" strokeWidth={radius / 6}/><circle data-path-point={`${si}:${ni}:${candidate}`} cx={node[candidate][0]} cy={node[candidate][1]} r={radius * .65} fill="#fff" stroke="#6e34c3" strokeWidth={radius / 5}/></g>)}
        <circle data-path-point={`${si}:${ni}:anchor`} cx={node.anchor[0]} cy={node.anchor[1]} r={radius} fill={selected.subpath === si && selected.node === ni ? '#d53b79' : '#6e34c3'}/>
      </g>))}
    </svg>
    <label>节点<select aria-label="路径节点" value={`${selected.subpath}:${selected.node}`} onChange={event => { finishDrag(true); const [subpath, node] = event.target.value.split(':').map(Number); setSelected({ subpath, node }); }}>{session.geometry.subpaths.flatMap((subpath, si) => subpath.nodes.map((_, ni) => <option key={`${si}:${ni}`} value={`${si}:${ni}`}>子路径 {si + 1} · 节点 {ni + 1}</option>))}</select></label>
    <label>编辑部位<select aria-label="路径编辑部位" value={part} onChange={event => { finishDrag(true); setPart(event.target.value as Part); }}><option value="anchor">锚点</option><option value="in">入控制柄</option><option value="out">出控制柄</option></select></label>
    {!coordinate && <p role="status">此节点没有{partNames[part]}。坐标不可编辑；不会自动添加控制柄。</p>}
    <div className="two-col">{[0, 1].map(axis => <label key={axis}>{partNames[part]} {axis ? 'Y' : 'X'}<input aria-label={`路径${partNames[part]}${axis ? 'Y' : 'X'}`} type="number" disabled={!coordinate} value={coordinate ? Math.round(coordinate[axis] * 100) / 100 : ''} onChange={event => { const value = Number(event.target.value); run(() => { const existing = session.geometry.subpaths[selected.subpath].nodes[selected.node][part]; if (!existing) return; const target: Point = [...existing]; target[axis] = value; session.move(selected.subpath, selected.node, part, target); }); }}/></label>)}</div>
    <label>节点模式<select aria-label="节点模式" value={current.mode} onChange={event => run(() => session.mode(selected.subpath, selected.node, event.target.value as typeof current.mode))}><option value="corner">角点</option><option value="smooth">平滑</option><option value="symmetric">对称</option></select></label>
    <label className="checkbox"><input aria-label="闭合子路径" type="checkbox" checked={session.geometry.subpaths[selected.subpath].closed} onChange={event => run(() => { session.geometry.subpaths[selected.subpath].closed = event.target.checked; })}/>闭合当前子路径</label>
    <button disabled={!session.geometry.subpaths[selected.subpath].closed && selected.node === session.geometry.subpaths[selected.subpath].nodes.length - 1} onClick={() => run(() => session.split(selected.subpath, selected.node))}>在后续线段中点插入节点</button>
    <p>拖动锚点或控制手柄，或选择编辑部位后输入坐标；平滑节点保持方向，对称节点保持方向与长度。完成编辑后可一次撤销。</p>
    {error && <p role="alert">{error}</p>}{backedUp && <p role="status">未完成编辑备份已下载。</p>}<footer><button onClick={close}>取消</button>{stale && onBackup && <button disabled={backingUp} onClick={async () => { finishDrag(true); setBackingUp(true); try { await onBackup(session.finish()); setBackedUp(true); setError(''); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBackingUp(false); } }}>备份未完成编辑</button>}<button disabled={stale} onClick={() => run(() => onApply(session.finish()))}>完成路径编辑</button></footer>
  </div></div>;
}
