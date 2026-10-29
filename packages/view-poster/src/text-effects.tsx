import React from 'react';
import type { TextElement } from '@unidocs/doctype-poster';

export function TextEffects({ element: e, onStyle }: { element: TextElement; onStyle(patch: Record<string, unknown>): void }) {
  const fill = 'defaultStyle' in e ? e.defaultStyle.fill : e.fill;
  const strikethrough = 'defaultStyle' in e ? e.defaultStyle.strikethrough : e.strikethrough;
  const verticalAlign = 'defaultStyle' in e ? e.paragraph.verticalAlign : e.verticalAlign;
  return <><div className="section-label">文字效果</div><div className="effect-presets">
    <button type="button" onClick={() => onStyle({ outline: null, background: null, shadow: null, ...(fill === "transparent" ? { fill: "#252234" } : {}) })}>无效果</button>
    <button type="button" onClick={() => onStyle({ outline: { color: '#7136bc', width: 2 }, background: null, shadow: null })}>描边</button>
    <button type="button" onClick={() => onStyle({ background: { color: '#f5dd78', padding: 12, cornerRadius: 10 }, outline: null, shadow: null })}>底色</button>
    <button type="button" onClick={() => onStyle({ shadow: { color: '#b157ff', blur: 24, offsetX: 0, offsetY: 0 }, outline: null, background: null })}>发光</button>
  </div><label className="checkbox"><input aria-label="文字描边" type="checkbox" checked={!!e.outline} onChange={event => onStyle({ outline: event.target.checked ? { color: '#7136bc', width: 2 } : null })}/>文字描边</label>{e.outline && <div className="two-col"><label>描边色<input aria-label="文字描边颜色" type="color" value={e.outline.color.slice(0, 7)} onChange={event => onStyle({ outline: { ...e.outline, color: event.target.value } })}/></label><label>描边粗细<input aria-label="文字描边粗细" type="number" min="0" max="64" value={e.outline.width} onChange={event => onStyle({ outline: { ...e.outline, width: Number(event.target.value) } })}/></label></div>}
    <label className="checkbox"><input aria-label="文字底色" type="checkbox" checked={!!e.background} onChange={event => onStyle({ background: event.target.checked ? { color: '#f5dd78', padding: 12, cornerRadius: 10 } : null })}/>文字底色</label>{e.background && <><label>底色<input aria-label="文字底色颜色" type="color" value={e.background.color.slice(0, 7)} onChange={event => onStyle({ background: { ...e.background, color: event.target.value } })}/></label><div className="two-col"><label>留白<input aria-label="文字底色留白" type="number" min="0" max="128" value={e.background.padding} onChange={event => onStyle({ background: { ...e.background, padding: Number(event.target.value) } })}/></label><label>圆角<input aria-label="文字底色圆角" type="number" min="0" max="512" value={e.background.cornerRadius} onChange={event => onStyle({ background: { ...e.background, cornerRadius: Number(event.target.value) } })}/></label></div></>}
    <label className="checkbox"><input aria-label="空心文字" type="checkbox" checked={fill === "transparent"} onChange={event => onStyle({ fill: event.target.checked ? "transparent" : "#252234", ...(event.target.checked ? { outline: e.outline ?? { color: "#7136bc", width: 2 } } : {}) })}/>空心文字</label>
    <label className="checkbox"><input aria-label="删除线" type="checkbox" checked={!!strikethrough} onChange={event => onStyle({ strikethrough: event.target.checked })}/>删除线</label>
    <label>垂直对齐<select aria-label="文字垂直对齐" value={verticalAlign} onChange={event => onStyle({ verticalAlign: event.target.value })}><option value="top">顶部</option><option value="middle">居中</option><option value="bottom">底部</option></select></label>
  </>;
}
