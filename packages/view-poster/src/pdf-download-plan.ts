import { sha256Hex } from '@unidocs/doctype-poster';
import { safeDownloadName } from './download-name.js';
import { PdfCapacityError } from './pdf-budget.js';
import { readPdfInputInternal, type OwnedPdfInput, type PdfInputSnapshot } from './pdf-export-input.js';
import { preparePdfPage, type PdfControl } from './pdf-render.js';
import { createPdfWriter, DEFAULT_PDF_WRITER_LIMITS, type OwnedPdfBytes, type PdfWriter } from './pdf-writer.js';
import type { PdfPagePreflight } from './print-settings.js';
import { validateFontSources } from './v4-text-resources.js';

export interface PdfPageProof {
  readonly pageId: string;
  readonly batchIndex: number;
  readonly spanStart: number;
  readonly spanByteLength: number;
  readonly spanSha256: string;
  readonly layoutDigest: string;
  readonly report: PdfPagePreflight;
}
export interface PdfBatchInfo {
  readonly index: number;
  readonly filename: string;
  readonly contentType: 'application/pdf';
  readonly pageIds: readonly string[];
  readonly byteLength: number;
  readonly sha256: string;
}
export interface PdfBatchLease {
  readonly info: PdfBatchInfo;
  readonly bytes: Uint8Array<ArrayBuffer>;
  release(): void;
}
export interface PdfDownloadPlan {
  readonly sourceDigest: string;
  readonly pages: readonly PdfPageProof[];
  readonly batches: readonly PdfBatchInfo[];
  acquireBatch(index: number, signal?: AbortSignal): Promise<PdfBatchLease>;
  release(): void;
}
export class PdfPreflightError extends Error {
  override name = 'PdfPreflightError';
  constructor(readonly report: PdfPagePreflight) {
    super(report.issues.filter(issue => issue.severity === 'error').map(issue => issue.message).join('；'));
  }
}
const encoder = new TextEncoder();
const releasedError = () => new DOMException('PDF 导出已取消或释放，请重新导出', 'AbortError');
function check(signal: AbortSignal): void { if (signal.aborted) throw signal.reason ?? releasedError(); }
function freezeJson<T>(value: T): T {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) freezeJson(child); Object.freeze(value); }
  return value;
}
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>, keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && sameJson(left[key], right[key]));
}
async function hash(bytes: Uint8Array, control: PdfControl): Promise<string> {
  check(control.signal);
  // sha256Hex explicitly slices its input. Reserve before that extra allocation.
  const reservation = control.budget.reserve('hash-input-copy', bytes.byteLength);
  try { const digest = await sha256Hex(bytes); check(control.signal); return digest; }
  finally { reservation.release(); }
}
async function hashDescriptor(snapshot: PdfInputSnapshot, control: PdfControl): Promise<string> {
  const stringReservation = control.budget.reserve('scene-json-string', snapshot.jsonStringBytes);
  try {
    const text = JSON.stringify(snapshot.descriptor);
    if (text.length * 2 !== snapshot.jsonStringBytes) throw new Error('PDF 输入序列化大小发生变化');
    const byteReservation = control.budget.reserve('scene-json-bytes', snapshot.jsonByteLength);
    try {
      const bytes = encoder.encode(text);
      if (bytes.length !== snapshot.jsonByteLength) throw new Error('PDF 输入编码大小发生变化');
      return await hash(bytes, control);
    } finally { byteReservation.release(); }
  } finally { stringReservation.release(); }
}
async function sourceDigest(snapshot: PdfInputSnapshot, control: PdfControl): Promise<string> {
  let digest = await hashDescriptor(snapshot, control);
  for (const id of Object.keys(snapshot.bytes).sort()) {
    await control.yieldToEvents(); check(control.signal);
    const bytes = snapshot.bytes[id], resourceDigest = await hash(bytes, control);
    // Chaining bounded JSON tuples avoids retaining a second unbounded source
    // manifest. IDs are model-validated; reserve their escaped upper bound first.
    const bound = (id.length * 6 + 256) * 2;
    const textReservation = control.budget.reserve('scene-json-string', bound);
    try {
      const text = JSON.stringify([digest, id, bytes.byteLength, resourceDigest]);
      const byteReservation = control.budget.reserve('scene-json-bytes', bound);
      try { digest = await hash(encoder.encode(text), control); }
      finally { byteReservation.release(); }
    } finally { textReservation.release(); }
  }
  check(control.signal);
  // This includes unused declarations on text-free selected pages. The shared
  // admission service owns its own bounded font/decoded caches; the reservation
  // here covers its known transient source copies, not total browser/WASM memory.
  const fontBytes = snapshot.scene.schemaVersion === 4 ? Object.values(snapshot.scene.fontSources).reduce((sum, source) => sum + source.byteLength, 0) : 0;
  const admissionReservation = control.budget.reserve('source-copy', fontBytes * 3);
  try { await validateFontSources(snapshot.scene, snapshot.bytes); check(control.signal); }
  finally { admissionReservation.release(); }
  return digest;
}
function exactLength(writer: PdfWriter): number {
  const length = writer.finishedByteLength();
  if (length > DEFAULT_PDF_WRITER_LIMITS.maxFileBytes) throw new PdfCapacityError('file-bytes', '单个 PDF 超过 16 MiB');
  return length;
}
function verifyBuffer(file: OwnedPdfBytes, length: number): void {
  if (file.bytes.byteLength !== length || file.bytes.byteOffset !== 0 || file.bytes.buffer.byteLength !== length) throw new Error('PDF 实际连续文件大小与预检不一致');
}

/** Takes input ownership immediately. No Host operation occurs in either pass. */
export async function preparePdfDownload(input: OwnedPdfInput, original: PdfControl): Promise<PdfDownloadPlan> {
  const controller = new AbortController();
  let released = false, operations = 1, locked = false;
  const cleanInput = () => { if (released && operations === 0) input.release(); };
  const release = () => {
    if (released) return;
    released = true; original.signal.removeEventListener('abort', abort);
    controller.abort(original.signal.reason ?? releasedError()); cleanInput();
  };
  const abort = () => release();
  original.signal.addEventListener('abort', abort, { once: true });
  if (original.signal.aborted) release();
  const controlFor = (signal: AbortSignal, completedPages: number, totalPages: number): PdfControl => ({
    signal, budget: original.budget,
    async yieldToEvents() { check(signal); await original.yieldToEvents(); check(signal); },
    onProgress(event) { check(signal); original.onProgress?.({ ...event, completedPages, totalPages }); check(signal); },
  });
  let writer: PdfWriter | undefined;
  try {
    check(controller.signal);
    let snapshot: PdfInputSnapshot | undefined = readPdfInputInternal(input);
    if (snapshot.budget !== original.budget) throw new Error('PDF 输入、渲染和输出必须共用同一预算');
    const total = snapshot.pageIds.length, control = controlFor(controller.signal, 0, total);
    const digest = await sourceDigest(snapshot, control); check(controller.signal);
    const proofs: PdfPageProof[] = [], rawBatches: Omit<PdfBatchInfo, 'filename' | 'contentType'>[] = [];
    let batchPages: string[] = [];
    const newWriter = () => createPdfWriter(DEFAULT_PDF_WRITER_LIMITS, original.budget, control.yieldToEvents);
    const finishBatch = async () => {
      check(controller.signal);
      if (!writer || !batchPages.length) throw new Error('PDF 分包不允许为空');
      const length = exactLength(writer), file = writer.finish();
      try {
        verifyBuffer(file, length);
        const sha256 = await hash(file.bytes, control); check(controller.signal);
        rawBatches.push({ index: rawBatches.length, pageIds: [...batchPages], byteLength: length, sha256 });
      } finally { file.release(); writer.dispose(); writer = undefined; }
      batchPages = [];
    };
    writer = newWriter();
    for (let at = 0; at < total;) {
      const pageId = snapshot.pageIds[at], pageControl = controlFor(controller.signal, at, total);
      await pageControl.yieldToEvents(); check(controller.signal);
      const checkpoint = writer.checkpoint();
      try {
        pageControl.onProgress?.({ phase: 'preflight', pageId, completedPages: at, totalPages: total });
        const page = await preparePdfPage(input, pageId, pageControl);
        let report: PdfPagePreflight, layoutDigest: string;
        try {
          check(controller.signal);
          report = freezeJson(structuredClone(page.report)); layoutDigest = page.layoutDigest;
          if (report.pageId !== pageId) throw new Error('PDF 预检页面标识不一致');
          if (report.issues.some(issue => issue.severity === 'error')) throw new PdfPreflightError(report);
          await page.appendTo(writer, pageControl); check(controller.signal);
        } finally { page.release(); }
        exactLength(writer);
        const span = writer.appendedPageSpan(checkpoint), copy = writer.copySpan(span.start, span.length);
        try {
          pageControl.onProgress?.({ phase: 'hash', pageId, completedPages: at, totalPages: total });
          const spanSha256 = await hash(copy.bytes, pageControl);
          proofs.push(freezeJson({ pageId, batchIndex: rawBatches.length, spanStart: span.start, spanByteLength: span.length, spanSha256, layoutDigest, report }));
        } finally { copy.release(); }
        batchPages.push(pageId); at++;
      } catch (error) {
        check(controller.signal);
        writer.rollback(checkpoint);
        // Only a retained batch can free capacity by ending here. An empty-batch
        // retry that still fails rejects the page without changing DPI/effects.
        if (!(error instanceof PdfCapacityError) || !batchPages.length) throw error;
        await finishBatch(); check(controller.signal); writer = newWriter();
      }
    }
    await finishBatch(); check(controller.signal);
    const name = safeDownloadName(snapshot.title);
    const batches = freezeJson(rawBatches.map(batch => ({ ...batch, filename: rawBatches.length === 1 ? `${name}.pdf` : `${name}-${batch.index + 1}-of-${rawBatches.length}.pdf`, contentType: 'application/pdf' as const })));
    const pages = Object.freeze(proofs);
    const plan: PdfDownloadPlan = Object.freeze({
      sourceDigest: digest, pages, batches, release,
      async acquireBatch(index: number, signal?: AbortSignal): Promise<PdfBatchLease> {
        check(controller.signal); if (signal) check(signal);
        if (!Number.isInteger(index) || index < 0 || index >= batches.length) throw new RangeError('PDF 分包索引无效');
        if (locked) throw new Error('PDF 分包正在生成或等待 Host 下载，请先释放当前文件');
        locked = true; operations++;
        const scope = new AbortController(), stop = () => scope.abort(signal?.aborted ? signal.reason : controller.signal.reason);
        controller.signal.addEventListener('abort', stop, { once: true }); signal?.addEventListener('abort', stop, { once: true });
        const info = batches[index];
        const batchControl = controlFor(scope.signal, 0, info.pageIds.length);
        let rebuilding: PdfWriter | undefined, file: OwnedPdfBytes | undefined, handedOff = false;
        try {
          check(scope.signal);
          rebuilding = createPdfWriter(DEFAULT_PDF_WRITER_LIMITS, original.budget, batchControl.yieldToEvents);
          for (let at = 0; at < info.pageIds.length; at++) {
            const pageId = info.pageIds[at], expected = pages.find(proof => proof.batchIndex === index && proof.pageId === pageId)!;
            const pageControl = controlFor(scope.signal, at, info.pageIds.length);
            await pageControl.yieldToEvents();
            const checkpoint = rebuilding.checkpoint(), page = await preparePdfPage(input, pageId, pageControl);
            try {
              check(scope.signal);
              if (page.layoutDigest !== expected.layoutDigest || !sameJson(page.report, expected.report)) throw new Error(`PDF 页面 ${pageId} 的排版或预检与已确认快照不一致，请重新预检`);
              await page.appendTo(rebuilding, pageControl); check(scope.signal);
            } finally { page.release(); }
            exactLength(rebuilding);
            const span = rebuilding.appendedPageSpan(checkpoint);
            if (span.start !== expected.spanStart || span.length !== expected.spanByteLength) throw new Error(`PDF 页面 ${pageId} 的对象范围发生变化，请重新预检`);
            const copy = rebuilding.copySpan(span.start, span.length);
            try {
              pageControl.onProgress?.({ phase: 'hash', pageId, completedPages: at, totalPages: info.pageIds.length });
              if (await hash(copy.bytes, pageControl) !== expected.spanSha256) throw new Error(`PDF 页面 ${pageId} 的字节与预检不一致，请重新预检`);
            } finally { copy.release(); }
          }
          const length = exactLength(rebuilding);
          if (length !== info.byteLength) throw new Error('PDF 分包大小与预检不一致，请重新预检');
          file = rebuilding.finish(); verifyBuffer(file, length);
          rebuilding.dispose(); rebuilding = undefined;
          if (await hash(file.bytes, batchControl) !== info.sha256) throw new Error('PDF 分包摘要与预检不一致，请重新预检');
          check(scope.signal);
          // Plan cancellation must not clear/detach bytes already leased to Host.
          // The caller releases this file only after Host's promise has settled.
          handedOff = true;
          return Object.freeze({ info,
            get bytes() { if (!file) throw new Error('PDF 文件租约已释放'); return file.bytes; },
            release() { if (!file) return; file.release(); file = undefined; locked = false; operations--; cleanInput(); },
          });
        } finally {
          controller.signal.removeEventListener('abort', stop); signal?.removeEventListener('abort', stop);
          rebuilding?.dispose();
          if (!handedOff) { file?.release(); file = undefined; locked = false; operations--; cleanInput(); }
        }
      },
    });
    // Keep source ownership solely in input's capability, so release also drops
    // references rather than merely decrementing the allocation counter.
    snapshot = undefined;
    return plan;
  } catch (error) { release(); throw error; }
  finally { writer?.dispose(); operations--; cleanInput(); }
}
