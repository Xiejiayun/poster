import React, { useEffect, useRef, useState } from 'react';
import type { LocalAssetBytes, PosterDraftSceneV4, TextElementV4, TextFlow } from '@unidocs/doctype-poster';
import { RichTextEditSession, type NativeTextSelection } from './rich-text-edit-session.js';
import { PaintControls } from './paint-controls.js';
import { PagePreview } from './page-preview.js';

const selection = (node: HTMLTextAreaElement): NativeTextSelection => ({ start: node.selectionStart, end: node.selectionEnd, direction: node.selectionDirection });
export function RichTextDialog({ scene, bytes, pageId, elementId, stale = false, onBackup, onApply, onClose }: { scene: PosterDraftSceneV4; bytes: LocalAssetBytes; pageId: string; elementId: string; stale?: boolean; onBackup?(element: TextElementV4): Promise<void>; onApply(element: TextElementV4): void; onClose(): void }) {
  const [session] = useState(() => new RichTextEditSession(scene.elements[elementId] as TextElementV4));
  const [, refresh] = useState(0), [scope, setScope] = useState<'selection' | 'whole'>('selection'), [error, setError] = useState('');
  const [backingUp, setBackingUp] = useState(false), [backedUp, setBackedUp] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null), dialog = useRef<HTMLDivElement>(null);
  useEffect(() => { const previous = document.activeElement as HTMLElement | null; textarea.current?.focus(); return () => { if (previous?.isConnected) previous.focus(); }; }, []);
  const run = (work: () => void, restore = false) => { try { work(); setError(''); setBackedUp(false); refresh(value => value + 1); if (restore) requestAnimationFrame(() => { textarea.current?.setSelectionRange(session.selection.start, session.selection.end, session.selection.direction); }); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } };
  const element = session.element, currentStyle = scope === 'whole' ? element.defaultStyle : session.typingStyle;
  const style = (patch: Parameters<RichTextEditSession['style']>[0]) => run(() => session.style(patch, scope), true);
  const flow = (patch: Partial<Extract<TextFlow, { kind: 'arc' }>>) => run(() => { if (session.composing) throw new Error('请先完成输入法组词'); if (element.flow.kind === 'arc') session.element = { ...element, flow: { ...element.flow, ...patch } }; });
  return <div className="modal-backdrop m4-backdrop"><div className="m4-dialog rich-text-dialog" role="dialog" aria-modal="true" aria-label="富文本编辑" ref={dialog} onKeyDown={event => {
    event.stopPropagation(); if (event.nativeEvent.isComposing || session.composing) return;
    if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    if (event.key === 'Tab') { const controls = [...dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)')]; const first = controls[0], last = controls.at(-1); if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } }
  }}>
    <header><h2>富文本与弧形文字</h2><button aria-label="取消富文本编辑" onClick={onClose}>×</button></header>
    {stale && <p role="alert">编辑目标已变化，未完成内容仍保留在此窗口，不能应用到当前文档。请复制文字或下载备份；关闭会放弃此处的编辑。</p>}
    <div className="m4-columns"><section>
      <textarea ref={textarea} aria-label="富文本内容" value={session.value} onSelect={event => { session.select(selection(event.currentTarget)); refresh(value => value + 1); }} onChange={event => run(() => session.input(event.currentTarget.value, selection(event.currentTarget)))} onCompositionStart={() => run(() => session.startComposition())} onCompositionEnd={event => run(() => session.endComposition(event.currentTarget.value, selection(event.currentTarget)))}/>
      <p>选区 {session.selection.start}–{session.selection.end}。输入法组词完成前不提交；完成编辑后可一次撤销。</p>
      <fieldset disabled={session.composing}><legend>样式范围</legend><select aria-label="文字样式范围" value={scope} onChange={event => setScope(event.target.value as typeof scope)}><option value="selection">选中文字 / 光标后输入</option><option value="whole">整框文字与默认样式</option></select>
        {scope === 'selection' && session.selection.start === session.selection.end && <p>当前仅设置后续输入样式，已有文字保持原样。</p>}
        <label>字体实例<select aria-label="富文本字体" value={currentStyle.fontId} onChange={event => style({ fontId: event.target.value })}>{Object.entries(scene.fonts).map(([id, font]) => <option key={id} value={id}>{font.family} · {font.weight} · {font.style}{font.kind === 'user' ? ' · 上传字体' : ''}</option>)}</select></label>
        <div className="two-col"><label>字号<input aria-label="富文本字号" type="number" min="1" max="512" value={currentStyle.fontSize} onChange={event => style({ fontSize: Number(event.target.value) })}/></label><label>字距<input aria-label="富文本字距" type="number" min="-20" max="200" value={currentStyle.letterSpacing} onChange={event => style({ letterSpacing: Number(event.target.value) })}/></label></div>
        {(['italic', 'underline', 'strikethrough'] as const).map((field, index) => <label className="checkbox" key={field}><input type="checkbox" aria-label={['富文本斜体', '富文本下划线', '富文本删除线'][index]} checked={currentStyle[field]} onChange={event => style({ [field]: event.target.checked })}/>{['斜体', '下划线', '删除线'][index]}</label>)}
        <PaintControls label="文字填充" value={currentStyle.fill} onApply={fill => style({ fill })}/>
      </fieldset>
      <fieldset disabled={session.composing}><legend>整框排版</legend>
        <label>对齐<select aria-label="富文本对齐" value={element.paragraph.align} onChange={event => run(() => { session.element = { ...element, paragraph: { ...element.paragraph, align: event.target.value as typeof element.paragraph.align } }; })}><option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option></select></label>
        <label>垂直对齐<select aria-label="富文本垂直对齐" value={element.paragraph.verticalAlign} onChange={event => run(() => { session.element = { ...element, paragraph: { ...element.paragraph, verticalAlign: event.target.value as typeof element.paragraph.verticalAlign } }; })}><option value="top">顶部</option><option value="middle">居中</option><option value="bottom">底部</option></select></label>
        <label>行高<input aria-label="富文本行高" type="number" min=".5" max="5" step=".1" value={element.paragraph.lineHeight} onChange={event => run(() => { session.element = { ...element, paragraph: { ...element.paragraph, lineHeight: Number(event.target.value) } }; })}/></label>
        <label>文字路径<select aria-label="文字路径" value={element.flow.kind} onChange={event => run(() => { session.element = { ...element, flow: event.target.value === 'arc' ? { kind: 'arc', center: [element.width / 2, element.height / 2], radius: Math.max(1, Math.min(element.width, element.height) / 2), startAngle: -Math.PI, sweepAngle: Math.PI } : { kind: 'box' } }; })}><option value="box">文本框</option><option value="arc">圆弧</option></select></label>
        {element.flow.kind === 'arc' && <><div className="two-col">{[0, 1].map(axis => <label key={axis}>圆心 {axis ? 'Y' : 'X'}<input aria-label={`弧文圆心${axis ? 'Y' : 'X'}`} type="number" value={element.flow.kind === 'arc' ? element.flow.center[axis] : 0} onChange={event => { if (element.flow.kind === 'arc') { const center: [number, number] = [...element.flow.center]; center[axis] = Number(event.target.value); flow({ center }); } }}/></label>)}</div><label>半径<input aria-label="弧文半径" type="number" min="1" value={element.flow.radius} onChange={event => flow({ radius: Number(event.target.value) })}/></label><label>起始角度<input aria-label="弧文起始角度" type="number" min="-360" max="360" value={element.flow.startAngle * 180 / Math.PI} onChange={event => flow({ startAngle: Number(event.target.value) * Math.PI / 180 })}/></label><label>圆弧角度<input aria-label="弧文角度" type="number" min="-360" max="360" value={element.flow.sweepAngle * 180 / Math.PI} onChange={event => flow({ sweepAngle: Number(event.target.value) * Math.PI / 180 })}/></label><p>弧文只接受单行。换行或超出弧长会在设计检查中标出，并阻止导出。</p></>}
      </fieldset>
    </section><section aria-label="富文本页面预览"><PagePreview scene={{ ...scene, elements: { ...scene.elements, [elementId]: element } }} bytes={bytes} pageId={pageId} width={280}/></section></div>
    {error && <p role="alert">{error}</p>}{backedUp && <p role="status">未完成编辑备份已下载。</p>}<footer><button onClick={onClose}>取消</button>{stale && onBackup && <button disabled={session.composing || backingUp} onClick={async () => { setBackingUp(true); try { await onBackup(session.commit()); setBackedUp(true); setError(''); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBackingUp(false); } }}>备份未完成编辑</button>}<button disabled={session.composing || stale} onClick={() => run(() => onApply(session.commit()))}>完成编辑</button></footer>
  </div></div>;
}
