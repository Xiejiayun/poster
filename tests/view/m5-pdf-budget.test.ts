import { describe, expect, it } from 'vitest';
import { createPdfWorkBudget, PDF_WORK_BYTES, PdfCapacityError } from '../../packages/view-poster/src/pdf-budget.js';

describe('M5 shared PDF allocation budget', () => {
  it('reserves the exact fixed 64 MiB boundary and releases each owner once', () => {
    const budget = createPdfWorkBudget(), first = budget.reserve('source-copy', 4), rest = budget.reserve('writer-chunks', PDF_WORK_BYTES - 4);
    expect(PDF_WORK_BYTES).toBe(67_108_864); expect(budget.usedBytes).toBe(PDF_WORK_BYTES); expect(budget.peakBytes).toBe(PDF_WORK_BYTES);
    first.release(); first.release(); expect(budget.usedBytes).toBe(PDF_WORK_BYTES - 4);
    const replacement = budget.reserve('rgba-readback', 4); rest.release(); replacement.release();
    expect(budget.usedBytes).toBe(0); expect(budget.peakBytes).toBe(PDF_WORK_BYTES);
  });
  it('rejects before allocation without changing current or peak usage', () => {
    const budget = createPdfWorkBudget(), held = budget.reserve('canvas-backing', 10);
    try { budget.reserve('final-buffer', PDF_WORK_BYTES - 9); expect.fail('Expected capacity failure'); }
    catch (error) { expect(error).toBeInstanceOf(PdfCapacityError); expect((error as PdfCapacityError).kind).toBe('batch-working-bytes'); }
    expect(budget.usedBytes).toBe(10); expect(budget.peakBytes).toBe(10); held.release();
  });
  it.each([-1, .5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid reservation %s as intrinsic input failure', bytes => {
    const budget = createPdfWorkBudget();
    expect(() => budget.reserve('codec', bytes)).toThrow(RangeError); expect(budget.usedBytes).toBe(0); expect(budget.peakBytes).toBe(0);
  });
  it('allows zero-byte ownership and distinguishes all retryable capacity kinds', () => {
    const budget = createPdfWorkBudget(), empty = budget.reserve('alpha', 0); empty.release(); empty.release();
    expect(budget.usedBytes).toBe(0);
    for (const kind of ['file-bytes', 'objects', 'batch-working-bytes'] as const) {
      const error = new PdfCapacityError(kind, 'capacity'); expect(error.kind).toBe(kind); expect(error.message).toBe('capacity'); expect(error.name).toBe('PdfCapacityError');
    }
  });
});
