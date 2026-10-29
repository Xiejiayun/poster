import Konva from 'konva';
import { assertPosterScene, effectivePageSize, parentIdOf, type PosterDraftScene } from '@unidocs/doctype-poster';
import type { ScenePreviewInput } from './preview-transaction.js';
import { acquirePageResources, reserveScratchPixels, throwIfAborted, type PageResourceLease } from './page-resources.js';
import { missingTextGlyphs, visiblePageElements } from './font-resources.js';
import { browserTextDiagnostics, measurePreparedText, renderScene } from './render.js';
import { schedulePagePreview } from './page-preview.js';
import { ownPreviewOutputs } from './page-preview-cache.js';
import { planPageResize, resizeElementBounds, resizeGeometryFindings, type ResizeFinding, type ResizePlan, type ResizeRequest } from './resize-plan.js';

export interface ResizePreviewImage { url: string; width: number; height: number }
export interface ResizePagePreview { pageId: string; before: ResizePreviewImage; after: ResizePreviewImage }
export const RESIZE_PREVIEW_BATCH_PAGES = 4;
export interface ResizePreview extends ResizePlan { previews: ResizePagePreview[]; previewStart: number; release(): void }

function renderPreview(scene: PosterDraftScene, pageId: string, resources: PageResourceLease): ResizePreviewImage {
  const size = effectivePageSize(scene, pageId), scale = Math.min(300 / size.width, 300 / size.height), width = size.width * scale, height = size.height * scale;
  const release = reserveScratchPixels(Math.ceil(width * 2) * Math.ceil(height * 2));
  let stage: Konva.Stage | undefined, canvas: HTMLCanvasElement | undefined;
  try {
    stage = new Konva.Stage({ container: document.createElement('div'), width, height, scale: { x: scale, y: scale }, listening: false });
    renderScene(stage, scene, resources, pageId); canvas = stage.toCanvas({ pixelRatio: 2 });
    return { url: canvas.toDataURL('image/webp', .9), width, height };
  } finally { if (canvas) { canvas.width = 0; canvas.height = 0; } stage?.destroy(); release(); }
}

/** One bounded reflow pass using the renderer's actual font metrics. */
function refineText(plan: ResizePlan, pageId: string, resources: PageResourceLease): boolean {
  if (plan.request.mode !== 'adaptive') return false;
  let changed = false;
  const size = effectivePageSize(plan.scene, pageId);
  for (const { id, element } of visiblePageElements(plan.scene, pageId)) {
    if (element.type !== 'text' || element.locked || parentIdOf(plan.scene, id) !== pageId || element.transform[1] !== 0 || element.transform[2] !== 0) continue;
    if ('defaultStyle' in element ? element.flow.kind === 'arc' || resources.textLayouts.get(id)?.diagnostics.some(item => item.code === 'missing-glyph') : missingTextGlyphs(element).length) continue;
    const measured = measurePreparedText(plan.scene, element, resources.textLayouts.get(id));
    if (!measured.vertical || measured.horizontal) continue;
    const box = resizeElementBounds(plan.scene, id), axis = plan.request.elements[id]?.y, anchor = axis?.anchor ?? 'stretch';
    const topLimit = Math.max(0, axis?.start ?? 0), bottomLimit = size.height - Math.max(0, axis?.end ?? 0);
    const available = anchor === 'end' ? box.y + box.height - topLimit : anchor === 'center'
      ? 2 * Math.min(box.y + box.height / 2 - topLimit, bottomLimit - box.y - box.height / 2) : bottomLimit - box.y;
    const required = measured.requiredHeight * Math.abs(element.transform[3]);
    // Never truncate, shrink glyphs or violate a fixed margin to suppress overflow.
    if (required > available + .1 || measured.requiredHeight > 65536) continue;
    const y = anchor === 'end' ? box.y + box.height - required : anchor === 'center' ? box.y + (box.height - required) / 2 : box.y;
    element.height = measured.requiredHeight;
    element.transform[5] = y - Math.min(0, element.transform[3] * element.height);
    changed = true;
  }
  return changed;
}

/** Preparation owns no session mutation: the caller holds/rechecks/releases the captured basis. */
export async function prepareResizePreview(input: ScenePreviewInput, request: ResizeRequest, options: { signal: AbortSignal; previewStart?: number }): Promise<ResizePreview> {
  const { signal } = options; throwIfAborted(signal);
  const plan = planPageResize(input.scene, request), previews: ResizePagePreview[] = [], browserFindings: ResizeFinding[] = [];
  const previewStart = options.previewStart ?? 0;
  if (!Number.isSafeInteger(previewStart) || previewStart < 0 || previewStart >= plan.pageIds.length) throw new Error('预览页面范围无效');
  const displayed = new Set(plan.pageIds.slice(previewStart, previewStart + RESIZE_PREVIEW_BATCH_PAGES)), outputs = ownPreviewOutputs(signal);
  try { for (const pageId of plan.pageIds) {
    throwIfAborted(signal);
    // Do not schedule another preview inside this job: the shared queue has one worker.
    await schedulePagePreview(signal, async () => {
      throwIfAborted(signal);
      let before: PageResourceLease | undefined, after: PageResourceLease | undefined;
      try {
        throwIfAborted(signal);
        after = await acquirePageResources(plan.scene, input.bytes, pageId, { signal, priority: 'preview' });
        throwIfAborted(signal);
        if (refineText(plan, pageId, after) && plan.scene.schemaVersion === 4) {
          // Height changes affect paragraph positioning and the layout identity.
          // Release the pre-reflow layout before rendering the final candidate.
          after.release(); after = undefined;
          after = await acquirePageResources(plan.scene, input.bytes, pageId, { signal, priority: 'preview' });
          throwIfAborted(signal);
        }
        for (const finding of browserTextDiagnostics(plan.scene, pageId, after.textLayouts)) browserFindings.push({ ...finding, severity: finding.code === 'missing-glyph' ? 'error' : 'warning' });
        if (displayed.has(pageId)) {
          before = await acquirePageResources(input.scene, input.bytes, pageId, { signal, priority: 'preview' }); throwIfAborted(signal);
          const beforeImage = renderPreview(input.scene, pageId, before);
          outputs.retain(beforeImage.url, Math.ceil(beforeImage.width * 2) * Math.ceil(beforeImage.height * 2));
          const afterImage = renderPreview(plan.scene, pageId, after);
          outputs.retain(afterImage.url, Math.ceil(afterImage.width * 2) * Math.ceil(afterImage.height * 2));
          throwIfAborted(signal); previews.push({ pageId, before: beforeImage, after: afterImage });
        }
      } finally { after?.release(); before?.release(); }
    });
  }
  throwIfAborted(signal); assertPosterScene(plan.scene);
  const geometricCodes = new Set(['outside-page', 'collision', 'minimum-font']);
  plan.findings = [...plan.findings.filter(finding => !geometricCodes.has(finding.code)), ...resizeGeometryFindings(input.scene, plan.scene, plan.request), ...browserFindings];
  return { ...plan, previews, previewStart, release: outputs.release };
  } catch (error) { outputs.release(); throw error; }
}
