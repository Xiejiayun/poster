import React, { useMemo, useRef, useState } from 'react';
import type { PosterDraftScene } from '@unidocs/doctype-poster';
import { isEffectivelyLocked } from './geometry.js';

export function navigateRovingButtons(event: React.KeyboardEvent<HTMLElement>, orientation: 'horizontal' | 'vertical') {
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-roving]:not(:disabled)')];
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  const previous = orientation === 'horizontal' ? 'ArrowLeft' : 'ArrowUp', next = orientation === 'horizontal' ? 'ArrowRight' : 'ArrowDown';
  const target = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : event.key === previous ? Math.max(0, index - 1) : event.key === next ? Math.min(buttons.length - 1, index + 1) : -1;
  if (target < 0) return;
  event.preventDefault(); event.stopPropagation(); buttons[target].focus(); buttons[target].scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
export function LayerList({ scene, ids, selected, onSelect }: { scene: PosterDraftScene; ids: string[]; selected: string[]; onSelect(ids: string[]): void }) {
  const [query, setQuery] = useState(''), [multiple, setMultiple] = useState(false), [focused, setFocused] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => {
    const result: { id: string; depth: number; hidden: boolean; parent: string }[] = [];
    const visit = (children: string[], depth: number, hidden: boolean, parent: string) => {
      for (const id of [...children].reverse()) {
        const element = scene.elements[id]; if (!element) continue;
        result.push({ id, depth, hidden: hidden || element.hidden, parent });
        if (element.type === 'group') visit(element.childIds, depth + 1, hidden || element.hidden, element.name);
      }
    };
    visit(ids, 0, false, ''); return result;
  }, [scene, ids]);
  const filtered = rows.filter(row => scene.elements[row.id].name.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const tabId = filtered.some(row => row.id === focused) ? focused : filtered.find(row => selected.includes(row.id))?.id ?? filtered[0]?.id;
  return <>
    <label className="layer-search">搜索图层<input aria-label="搜索图层" value={query} onChange={event => setQuery(event.target.value)}/></label>
    <button className="plain-button full" aria-pressed={multiple} onClick={() => setMultiple(value => !value)}>多选图层</button>
    <p className="panel-tip">上下键浏览，回车或空格选择。多选模式可逐项加入或移除选择。</p>
    <div ref={list} role="group" aria-label="图层列表" onKeyDown={event => navigateRovingButtons(event, 'vertical')}>
      {filtered.map(row => {
        const element = scene.elements[row.id], locked = isEffectivelyLocked(scene, row.id), description = [`第 ${row.depth + 1} 层`, row.parent && `属于 ${row.parent}`, locked && '已锁定（含组锁定）', row.hidden && '已隐藏（含组隐藏）'].filter(Boolean).join('，');
        return <button key={row.id} data-roving data-testid={`layer-${row.id}`} className={`layer ${selected.includes(row.id) ? 'active' : ''}`} aria-label={element.name} aria-description={description} aria-pressed={selected.includes(row.id)} tabIndex={row.id === tabId ? 0 : -1} onFocus={() => setFocused(row.id)} style={{ paddingLeft: 12 + row.depth * 12 }} onClick={event => onSelect(multiple || event.shiftKey ? selected.includes(row.id) ? selected.filter(value => value !== row.id) : [...selected, row.id] : [row.id])}>
          <span className="layer-symbol" aria-hidden="true">{element.type === 'text' ? 'T' : element.type === 'image' ? '▧' : element.type === 'group' ? '▱' : '◯'}</span><span>{element.name}</span><small>{locked ? '锁定' : row.hidden ? '隐藏' : ''}</small>
        </button>;
      })}
      {!filtered.length && <p>没有匹配的图层。</p>}
    </div>
  </>;
}
