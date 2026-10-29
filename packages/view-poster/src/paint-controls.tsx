import React, { useEffect, useState } from 'react';
import { assertPaint, type Paint } from '@unidocs/doctype-poster';

const solid = (paint: Paint): string => typeof paint === 'string' ? paint === 'transparent' ? '#000000' : paint.slice(0, 7) : paint.stops[0].color.slice(0, 7);
export function PaintControls({ label, value, onApply }: { label: string; value: Paint; onApply(paint: Paint): void }) {
  const [draft, setDraft] = useState<Paint>(() => structuredClone(value)), [error, setError] = useState('');
  const key = JSON.stringify(value); useEffect(() => { setDraft(structuredClone(value)); setError(''); }, [key]);
  const kind = typeof draft === 'string' ? 'solid' : draft.kind;
  return <fieldset className="paint-controls"><legend>{label}</legend>
    <label>填充类型<select aria-label={`${label}类型`} value={kind} onChange={event => {
      const color = solid(draft), stops = [{ offset: 0, color }, { offset: 1, color: '#ffffff' }];
      setDraft(event.target.value === 'linear' ? { kind: 'linear', from: [0, 0], to: [1, 1], stops } : event.target.value === 'radial' ? { kind: 'radial', center: [.5, .5], radius: .5, stops } : color);
    }}><option value="solid">纯色</option><option value="linear">线性渐变</option><option value="radial">径向渐变</option></select></label>
    {typeof draft === 'string' ? <><input aria-label={`${label}颜色`} type="color" value={solid(draft)} onChange={event => setDraft(event.target.value)}/><label className="checkbox"><input type="checkbox" checked={draft === 'transparent'} onChange={event => setDraft(event.target.checked ? 'transparent' : '#000000')}/>透明</label></> : <>
      {(draft.kind === 'linear' ? ['from', 'to'] as const : ['center'] as const).map(field => <div className="two-col" key={field}>{[0, 1].map(axis => <label key={axis}>{field} {axis ? 'Y' : 'X'}<input aria-label={`${label} ${field} ${axis ? 'Y' : 'X'}`} type="number" min="-4" max="4" step=".05" value={draft.kind === 'linear' ? draft[field as 'from' | 'to'][axis] : draft.center[axis]} onChange={event => setDraft(previous => {
        if (typeof previous === 'string') return previous;
        const next = structuredClone(previous); if (next.kind === 'linear') next[field as 'from' | 'to'][axis] = Number(event.target.value); else next.center[axis] = Number(event.target.value); return next;
      })}/></label>)}</div>)}
      {draft.kind === 'radial' && <label>半径<input aria-label={`${label}半径`} type="number" min=".01" max="4" step=".05" value={draft.radius} onChange={event => setDraft({ ...draft, radius: Number(event.target.value) })}/></label>}
      {draft.stops.map((stop, index) => <div className="two-col" key={index}><label>色标 {index + 1}<input aria-label={`${label}色标${index + 1}`} type="color" value={stop.color === 'transparent' ? '#000000' : stop.color.slice(0, 7)} onChange={event => setDraft({ ...draft, stops: draft.stops.map((item, at) => at === index ? { ...item, color: event.target.value } : item) })}/></label><label>位置<input aria-label={`${label}色标位置${index + 1}`} type="number" min="0" max="1" step=".01" value={stop.offset} onChange={event => setDraft({ ...draft, stops: draft.stops.map((item, at) => at === index ? { ...item, offset: Number(event.target.value) } : item) })}/></label>{draft.stops.length > 2 && <button type="button" onClick={() => setDraft({ ...draft, stops: draft.stops.filter((_, at) => at !== index) })}>移除色标 {index + 1}</button>}</div>)}
      <button type="button" disabled={draft.stops.length >= 16} onClick={() => setDraft({ ...draft, stops: [...draft.stops, { offset: 1, color: '#ffffff' }] })}>添加色标</button>
      <p className="panel-tip">坐标以整个元素框为参照，0 到 1 对应两侧；径向半径以短边为参照。</p>
    </>}
    {error && <p role="alert">{error}</p>}<button type="button" onClick={() => { try { assertPaint(draft); onApply(structuredClone(draft)); setError(''); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } }}>应用{label}</button>
  </fieldset>;
}
