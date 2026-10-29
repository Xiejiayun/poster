export const PDF_WORK_BYTES = 64 * 1024 * 1024;

export type PdfAllocationKind = 'source-copy' | 'writer-chunks' | 'content-buffer'
  | 'canvas-backing' | 'rgba-readback' | 'rgb' | 'alpha' | 'codec'
  | 'span-copy' | 'final-buffer' | 'hash-input-copy' | 'host-input-copy'
  | 'scene-json-string' | 'scene-json-bytes' | 'writer-tables';
export type PdfCapacityKind = 'file-bytes' | 'objects' | 'batch-working-bytes';

/** Only these capacities can be retried after rolling back a batch boundary. */
export class PdfCapacityError extends Error {
  constructor(readonly kind: PdfCapacityKind, message: string) { super(message); this.name = 'PdfCapacityError'; }
}
export interface PdfWorkBudget {
  reserve(kind: PdfAllocationKind, bytes: number): { release(): void };
  readonly usedBytes: number;
  readonly peakBytes: number;
}

/** App-owned allocation accounting, not a bound on browser heap/GPU/decoder caches. */
export function createPdfWorkBudget(): PdfWorkBudget {
  let used = 0, peak = 0;
  return Object.freeze({
    get usedBytes() { return used; },
    get peakBytes() { return peak; },
    reserve(kind: PdfAllocationKind, bytes: number) {
      if (!Number.isSafeInteger(bytes) || bytes < 0) throw new RangeError('PDF 预算字节数必须是非负安全整数');
      if (bytes > PDF_WORK_BYTES - used) throw new PdfCapacityError('batch-working-bytes', `PDF 应用工作预算超过 64 MiB：${kind}`);
      used += bytes; peak = Math.max(peak, used); let released = false;
      return Object.freeze({ release() { if (!released) { released = true; used -= bytes; } } });
    },
  });
}
