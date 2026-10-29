import React, { useEffect, useRef, useState } from 'react';
import { newPosterId, setRichTextWholeStyle } from '@unidocs/doctype-poster';
import type { PosterSession } from './session.js';
import type { ScenePreviewInput } from './preview-transaction.js';
import { prepareFontSource } from './v4-text-resources.js';
import { isEffectivelyLocked } from './geometry.js';

export function FontUploadPanel({ session, selectedId, blocked, onError }: { session: PosterSession; selectedId?: string; blocked: boolean; onError(message: string): void }) {
  const input = useRef<HTMLInputElement>(null), generation = useRef(0);
  const activeBasis = useRef<ScenePreviewInput | null>(null);
  useEffect(() => () => { generation.current++; if (activeBasis.current) session.releaseScenePreview(activeBasis.current.basis); }, [session]);
  const [busy, setBusy] = useState(false), [prepared, setPrepared] = useState<{ basis: ScenePreviewInput; font: Awaited<ReturnType<typeof prepareFontSource>>; filename: string; selectedId?: string } | null>(null);
  const run = (work: () => Promise<void>) => { setBusy(true); void work().catch(reason => onError(reason instanceof Error ? reason.message : String(reason))).finally(() => setBusy(false)); };
  if (session.scene.schemaVersion !== 4) return null;
  return <section className="font-upload-panel"><div className="section-label">本地字体</div><p className="panel-tip">支持可嵌入的单字体 TTF、OTF、WOFF2，单文件不超过 4 MiB。请确认你拥有该字体的使用和嵌入许可。</p>
    <button disabled={busy || blocked} onClick={() => input.current?.click()}>上传字体…</button>
    <input ref={input} hidden type="file" accept=".ttf,.otf,.woff2" aria-label="上传本地字体" onChange={event => {
      const file = event.target.files?.[0]; event.target.value = ''; if (!file) return;
      const current = ++generation.current; if (activeBasis.current) session.releaseScenePreview(activeBasis.current.basis); activeBasis.current = null; setPrepared(null);
      run(async () => { const basis = session.captureScenePreview(); activeBasis.current = basis; try {
        if (file.size > 4 * 1024 * 1024) throw new Error('字体文件不能超过 4 MiB');
        const font = await prepareFontSource(new Uint8Array(await file.arrayBuffer()));
        if (current !== generation.current || !session.isScenePreviewCurrent(basis.basis)) throw new Error('字体读取期间文档已改变，请重新选择');
        setPrepared({ basis, font, filename: file.name, selectedId });
      } catch (reason) { session.releaseScenePreview(basis.basis); if (activeBasis.current === basis) activeBasis.current = null; throw reason; } });
    }}/>
    {prepared && <><p>{prepared.font.instance.family} · {prepared.font.instance.weight} · {prepared.font.instance.style}<br/>{prepared.font.metadata.mediaType} · {(prepared.font.metadata.byteLength / 1024).toFixed(1)} KiB</p><p className="panel-tip">{prepared.filename} 已通过字节和嵌入限制检查；这不替代字体许可。</p>
      <button disabled={busy || blocked} onClick={() => run(async () => {
        const { basis, font, selectedId } = prepared; if (basis.scene.schemaVersion !== 4) throw new Error('目标文档不是 v4');
        if (selectedId && isEffectivelyLocked(session.scene, selectedId)) throw new Error('目标文字已锁定或不存在，请重新选择');
        const sourceId = newPosterId('fontsrc'), fontId = newPosterId('font');
        const scene = structuredClone(basis.scene); scene.fontSources[sourceId] = structuredClone(font.metadata); scene.fonts[fontId] = { ...font.instance, sourceId };
        const selected = selectedId ? scene.elements[selectedId] : undefined;
        if (selectedId && selected?.type === 'text') scene.elements[selectedId] = setRichTextWholeStyle(selected, { fontId });
        try { await session.applyResourceScenePreview(basis.basis, scene, { ...basis.bytes, [sourceId]: new Uint8Array(font.sourceBytes) }); }
        catch (reason) { session.releaseScenePreview(basis.basis); activeBasis.current = null; setPrepared(null); throw reason; }
        activeBasis.current = null; setPrepared(null); onError('字体已加入当前文档' + (selected?.type === 'text' ? '并应用到所选文字' : '') + '，保存版本后保留。');
      })}>加入文档{prepared.selectedId && prepared.basis.scene.elements[prepared.selectedId]?.type === 'text' ? `并应用到「${prepared.basis.scene.elements[prepared.selectedId].name}」整框` : ''}</button>
      <button disabled={busy} onClick={() => { session.releaseScenePreview(prepared.basis.basis); activeBasis.current = null; setPrepared(null); }}>取消字体导入</button></>}
  </section>;
}
