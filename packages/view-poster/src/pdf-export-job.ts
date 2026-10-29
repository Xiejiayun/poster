import { createPdfWorkBudget, type PdfWorkBudget } from './pdf-budget.js';
import { capturePdfInput, type PdfExportRequest } from './pdf-export-input.js';
import type { PdfDownloadPlan } from './pdf-download-plan.js';
import type { PdfControl } from './pdf-render.js';
import type { PdfIssue } from './print-settings.js';

const owners = new WeakSet<object>();
/** UI and RPC share the same session claim, including a pending Host request. */
export function claimPdfExport(owner: object): () => void {
  if (owners.has(owner)) throw new Error('此海报已有 PDF 导出任务，请等待完成或取消');
  owners.add(owner); let released = false;
  return () => { if (!released) { released = true; owners.delete(owner); } };
}

export interface PdfExportJob {
  readonly budget: PdfWorkBudget;
  readonly ready: Promise<PdfDownloadPlan>;
  release(): void;
}
/** Small eager entry point: own the source before loading the PDF implementation. */
export function createPdfExportJob(request: PdfExportRequest, options: { signal?: AbortSignal; onProgress?: PdfControl['onProgress'] } = {}): PdfExportJob {
  const { signal, onProgress } = options;
  const budget = createPdfWorkBudget(), input = capturePdfInput(request, budget), controller = new AbortController();
  let transferred = false, released = false, plan: PdfDownloadPlan | undefined;
  const release = () => {
    if (released) return;
    released = true; signal?.removeEventListener('abort', abort);
    controller.abort(signal?.reason ?? new DOMException('PDF 导出已取消', 'AbortError'));
    if (!transferred) input.release(); plan?.release(); plan = undefined;
  };
  const abort = () => release();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) release();
  const active = () => { if (controller.signal.aborted) throw controller.signal.reason; };
  const ready = (async () => {
    try {
      active();
      const { preparePdfDownload } = await import('./pdf-download-plan.js'); active();
      transferred = true;
      plan = await preparePdfDownload(input, { budget, signal: controller.signal, onProgress,
        async yieldToEvents() { active(); await new Promise<void>(resolve => setTimeout(resolve, 0)); active(); },
      });
      active(); return plan;
    } catch (error) { plan?.release(); release(); throw error; }
  })();
  return Object.freeze({ budget, ready, release });
}
export class PdfBatchesRequiredError extends Error {
  override name = 'PdfBatchesRequiredError';
  constructor(readonly batchCount: number) { super(`PDF 需要分为 ${batchCount} 个文件，请在海报编辑器中确认分包下载`); }
}
export class PdfConfirmationRequiredError extends Error {
  override name = 'PdfConfirmationRequiredError';
  constructor(readonly issues: readonly PdfIssue[]) { super('PDF 包含需要确认的预检提示，请在海报编辑器中查看并确认导出'); }
}
/** Existing single-file callers cannot silently accept print risks/full-page fallback. */
export function assertSinglePdfDownload(plan: PdfDownloadPlan): void {
  if (plan.batches.length !== 1) throw new PdfBatchesRequiredError(plan.batches.length);
  const issues = plan.pages.flatMap(page => page.report.issues.filter(issue => issue.severity === 'warning'
    && issue.code !== 'raster-region' && issue.code !== 'placeholder'));
  if (issues.length) throw new PdfConfirmationRequiredError(Object.freeze(issues));
}
