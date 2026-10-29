import Konva from 'konva';
import { effectivePageSize, type LocalAssetBytes, type PosterDraftScene } from '@unidocs/doctype-poster';
import { applyLibraryTemplatePages, type TemplateApplication } from './editor-actions.js';
import { prepareTemplate } from './template-loader.js';
import type { ScenePreviewInput } from './preview-transaction.js';
import { acquirePageResources, reserveScratchPixels, throwIfAborted } from './page-resources.js';
import { schedulePagePreview } from './page-preview.js';
import { ownPreviewOutputs } from './page-preview-cache.js';
import { browserTextDiagnostics, renderScene } from './render.js';

export interface TemplateReplacementPreview {
  scene: PosterDraftScene;
  bytes: LocalAssetBytes;
  pageId: string;
  image: { url: string; width: number; height: number };
  release(): void;
}

/** Use the application path itself so preview and replacement share size, crop and asset rules. */
export async function prepareTemplateReplacementPreview(input: ScenePreviewInput, pageId: string, templateId: string,
  application: Extract<TemplateApplication, { mode: 'replace-page' }>, options: { signal: AbortSignal }): Promise<TemplateReplacementPreview> {
  const { signal } = options; throwIfAborted(signal);
  const source = await prepareTemplate(templateId, input.scene.schemaVersion); throwIfAborted(signal);
  const result = applyLibraryTemplatePages(input.scene, pageId, source.scene, source.assets, input.bytes, application, input.resources);
  if (result.needsTextLayoutReview) throw new Error('旧版模板迁入 v4 需要先审查文字布局预览。');
  const bytes = { ...input.bytes, ...result.bytes }, size = effectivePageSize(result.scene, result.pageId);
  const scale = Math.min(220 / size.width, 270 / size.height), width = size.width * scale, height = size.height * scale;
  let image: TemplateReplacementPreview['image'] | undefined;
  const outputs = ownPreviewOutputs(signal);
  try { await schedulePagePreview(signal, async () => {
    throwIfAborted(signal);
    const resources = await acquirePageResources(result.scene, bytes, result.pageId, { signal, priority: 'preview' });
    let stage: Konva.Stage | undefined, canvas: HTMLCanvasElement | undefined, releaseScratch: (() => void) | undefined;
    try {
      throwIfAborted(signal);
      const missing = browserTextDiagnostics(result.scene, result.pageId, resources.textLayouts).find(finding => finding.code === 'missing-glyph');
      if (missing) throw new Error(missing.message);
      releaseScratch = reserveScratchPixels(Math.ceil(width * 2) * Math.ceil(height * 2));
      stage = new Konva.Stage({ container: document.createElement('div'), width, height, scale: { x: scale, y: scale }, listening: false });
      renderScene(stage, result.scene, resources, result.pageId); canvas = stage.toCanvas({ pixelRatio: 2 });
      image = { url: canvas.toDataURL('image/webp', .82), width, height }; throwIfAborted(signal);
      outputs.retain(image.url, canvas.width * canvas.height);
    } finally { if (canvas) { canvas.width = 0; canvas.height = 0; } stage?.destroy(); releaseScratch?.(); resources.release(); }
  });
  throwIfAborted(signal);
  return { scene: result.scene, bytes, pageId: result.pageId, image: image!, release: outputs.release };
  } catch (error) { outputs.release(); throw error; }
}
