import type { PdfDownloadPlan } from './pdf-download-plan.js';

export interface PdfDownloadOutcome {
  status: 'completed' | 'cancelled' | 'failed';
  completed: number;
  total: number;
  /** A rejected Host request might still have produced this file. Never auto-retry it. */
  uncertainFilename?: string;
  message?: string;
}
export interface PdfDownloadProgress {
  phase: 'generating' | 'downloading' | 'completed';
  batchIndex: number;
  completed: number;
  total: number;
}
/** Run only after the user confirms this frozen plan. No editor/save state changes. */
export async function downloadPdfBatches(plan: PdfDownloadPlan, options: {
  signal: AbortSignal;
  ensureConnection(): void;
  download(file: { bytes: ArrayBuffer; filename: string; contentType: string }): Promise<unknown>;
  onProgress?(progress: PdfDownloadProgress): void;
}): Promise<PdfDownloadOutcome> {
  let completed = 0, uncertainFilename: string | undefined;
  const total = plan.batches.length;
  const check = () => { if (options.signal.aborted) throw options.signal.reason ?? new DOMException('PDF 下载已取消', 'AbortError'); options.ensureConnection(); };
  try {
    check();
    for (const batch of plan.batches) {
      check(); options.onProgress?.({ phase: 'generating', batchIndex: batch.index, completed, total }); check();
      const file = await plan.acquireBatch(batch.index, options.signal);
      try {
        check();
        const bytes = file.bytes;
        if (!(bytes.buffer instanceof ArrayBuffer) || bytes.byteOffset !== 0 || bytes.byteLength !== bytes.buffer.byteLength || bytes.byteLength !== batch.byteLength) throw new Error('PDF 下载缓冲区大小无效');
        options.onProgress?.({ phase: 'downloading', batchIndex: batch.index, completed, total }); check();
        // Transfer the exact final buffer, with no second app-owned Host copy.
        // SDK/browser serialization may copy it; that is outside our byte ledger.
        // Cancellation cannot revoke this call. Keep the lease until it settles.
        uncertainFilename = batch.filename;
        await options.download({ filename: batch.filename, contentType: batch.contentType, bytes: bytes.buffer });
        completed++; uncertainFilename = undefined;
      } finally { file.release(); }
      check(); options.onProgress?.({ phase: 'completed', batchIndex: batch.index, completed, total }); check();
    }
    return { status: 'completed', completed, total };
  } catch (reason) {
    return { status: options.signal.aborted ? 'cancelled' : 'failed', completed, total,
      ...(uncertainFilename ? { uncertainFilename } : {}), message: reason instanceof Error ? reason.message : String(reason) };
  }
}
