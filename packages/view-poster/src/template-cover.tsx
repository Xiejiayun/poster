import React, { useEffect, useRef, useState } from 'react';
import { POSTER_TEMPLATES } from '@unidocs/doctype-poster';

const attempts = new Map<string, number>();
const covers = new Map<string, Promise<string>>();
async function loadCover(id: string): Promise<string> {
  if (!POSTER_TEMPLATES.some(template => template.id === id)) throw new Error('模板不存在');
  let pending = covers.get(id);
  if (!pending) {
    const attempt = attempts.get(id) ?? 0; attempts.set(id, attempt + 1);
    const path = `./cover-${id}.mjs${attempt ? `?retry=${attempt}` : ''}`;
    pending = import(/* @vite-ignore */ path).then(module => {
      const cover = module.default;
      if (!cover || typeof cover.dataUrl !== 'string' || !/^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/.test(cover.dataUrl) || cover.width !== 280 || !Number.isInteger(cover.height) || cover.height < 1) throw new Error('模板封面无效');
      return cover.dataUrl as string;
    });
    covers.set(id, pending);
  }
  try { return await pending; } catch (error) { if (covers.get(id) === pending) covers.delete(id); throw error; }
}

export function TemplateCover({ template, width, retryKey }: { template: typeof POSTER_TEMPLATES[number]; width: number; retryKey?: boolean }) {
  const container = useRef<HTMLSpanElement>(null), [visible, setVisible] = useState(false), [src, setSrc] = useState(''), [error, setError] = useState('');
  const height = width * template.height / template.width;
  useEffect(() => { const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)), { rootMargin: '100px' }); if (container.current) observer.observe(container.current); return () => observer.disconnect(); }, []);
  useEffect(() => {
    if (!visible) return;
    let active = true; setError('');
    void loadCover(template.id).then(value => { if (active) setSrc(value); }, reason => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { active = false; };
  }, [template.id, visible, retryKey]);
  return <span ref={container} style={{ display: 'inline-flex', maxWidth: '100%' }}>{src
    ? <img className="page-preview" src={src} width={width} height={height} alt={`${template.name}封面`} style={{ display: 'block', maxWidth: '100%', height: 'auto' }}/>
    : <span className={`page-preview ${error ? 'page-preview-error' : 'page-preview-loading'}`} title={error || undefined} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width, height, maxWidth: '100%', fontSize: 11, background: template.background }}>{error ? '封面加载失败' : '加载预览…'}</span>}</span>;
}
