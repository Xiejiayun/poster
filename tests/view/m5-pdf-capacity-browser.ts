import { M5_CAPACITY_FIXTURE, m5CapacityScene } from '../fixtures/m5/pdf-capacity-scene.js';
import { PdfCapacityError } from '../../packages/view-poster/src/pdf-budget.js';
import type { PdfBatchInfo, PdfDownloadPlan, PdfPageProof } from '../../packages/view-poster/src/pdf-download-plan.js';
import { createPdfExportJob, type PdfExportJob } from '../../packages/view-poster/src/pdf-export-job.js';
import { releaseUnusedPageResources, resourceUsage } from '../../packages/view-poster/src/page-resources.js';
import { normalizePdfSettings } from '../../packages/view-poster/src/print-settings.js';
import { DEFAULT_PDF_WRITER_LIMITS } from '../../packages/view-poster/src/pdf-writer.js';

export interface M5CapacityPrepared {
  sourceDigest: string;
  pages: readonly PdfPageProof[];
  batches: readonly PdfBatchInfo[];
  sourceBytes: number;
  used: number;
  peak: number;
  fileLimit: number;
}
export interface M5CapacityCleanup {
  used: number;
  peak: number;
  resources: ReturnType<typeof resourceUsage>;
}
export interface M5CapacityBrowser {
  prepare(): Promise<M5CapacityPrepared>;
  download(index: number): Promise<{ heldBytes: number; afterReleaseBytes: number; peak: number }>;
  release(): M5CapacityCleanup;
  rejectSingleton(): Promise<{
    unexpectedlySucceeded: boolean;
    error?: { name: string; kind?: string; message: string };
    sourceBytes: number;
    cleanup: M5CapacityCleanup;
  }>;
}
declare global { interface Window { m5Capacity: M5CapacityBrowser } }

let active: { job: PdfExportJob; plan?: PdfDownloadPlan } | undefined;

async function request(singleton: boolean) {
  const response = await fetch('/m5-source.png');
  if (!response.ok) throw new Error('Capacity fixture PNG is unavailable');
  const bytes = new Uint8Array(await response.arrayBuffer()), scene = m5CapacityScene(singleton);
  if (bytes.length !== M5_CAPACITY_FIXTURE.pngBytes) throw new Error('The capacity PNG size changed');
  return { scene, bytes: { noise: bytes }, pageIds: [...scene.pageOrder], title: singleton ? 'm5-capacity-singleton' : 'm5-capacity',
    settings: normalizePdfSettings({ photoQuality: M5_CAPACITY_FIXTURE.quality }) };
}

function release(): M5CapacityCleanup {
  const job = active?.job;
  active?.plan?.release(); job?.release(); active = undefined;
  releaseUnusedPageResources();
  return { used: job?.budget.usedBytes ?? 0, peak: job?.budget.peakBytes ?? 0, resources: resourceUsage() };
}

window.m5Capacity = {
  async prepare() {
    if (active) throw new Error('A capacity fixture is already active');
    const input = await request(false), job = createPdfExportJob(input);
    active = { job };
    try {
      const plan = await job.ready; active.plan = plan;
      return { sourceDigest: plan.sourceDigest, pages: plan.pages, batches: plan.batches, sourceBytes: input.bytes.noise.length,
        used: job.budget.usedBytes, peak: job.budget.peakBytes, fileLimit: DEFAULT_PDF_WRITER_LIMITS.maxFileBytes };
    } catch (error) { release(); throw error; }
  },
  async download(index) {
    const current = active;
    if (!current?.plan) throw new Error('Capacity plan is unavailable');
    const lease = await current.plan.acquireBatch(index);
    const heldBytes = current.job.budget.usedBytes;
    try {
      // This test sink only persists the actual lease. Production Host timing
      // and cancellation are covered by the dedicated Host download tests.
      const response = await fetch(`/m5-batch-${index}.pdf`, { method: 'PUT', body: lease.bytes });
      if (!response.ok) throw new Error('Could not retain the actual PDF batch');
    } finally { lease.release(); }
    return { heldBytes, afterReleaseBytes: current.job.budget.usedBytes, peak: current.job.budget.peakBytes };
  },
  release,
  async rejectSingleton() {
    if (active) throw new Error('A capacity fixture is already active');
    const input = await request(true), job = createPdfExportJob(input);
    active = { job };
    let unexpectedlySucceeded = false, error: { name: string; kind?: string; message: string } | undefined;
    try { active.plan = await job.ready; unexpectedlySucceeded = true; }
    catch (failure) {
      error = { name: failure instanceof Error ? failure.name : 'unknown', message: failure instanceof Error ? failure.message : String(failure),
        ...(failure instanceof PdfCapacityError ? { kind: failure.kind } : {}) };
    }
    return { unexpectedlySucceeded, error, sourceBytes: input.bytes.noise.length, cleanup: release() };
  },
};
