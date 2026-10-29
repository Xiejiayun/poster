import type { HostImplementation } from '@unidocs/view-client';
import type { PosterSession } from './session.js';
import { resolvePageSelection } from './export-options.js';
import { claimPdfExport, createPdfExportJob, type PdfExportJob } from './pdf-export-job.js';
import type { PdfDownloadPlan } from './pdf-download-plan.js';
import type { PdfControl } from './pdf-render.js';
import { downloadPdfBatches, type PdfDownloadOutcome, type PdfDownloadProgress } from './pdf-host-download.js';
import { normalizePdfSettings, type PdfPrintSettings } from './print-settings.js';

export interface PdfEditorState {
  phase: 'preparing' | 'ready' | 'downloading' | 'finished';
  cancelling: boolean;
  settings: PdfPrintSettings;
  sourceLabel: string;
  pageLabels: Readonly<Record<string, string>>;
  plan?: PdfDownloadPlan;
  preparation?: Parameters<NonNullable<PdfControl['onProgress']>>[0];
  download?: PdfDownloadProgress;
  outcome?: PdfDownloadOutcome;
}
export interface PdfEditorTask {
  readonly state: PdfEditorState;
  subscribe(listener: () => void): () => void;
  download(): Promise<void>;
  cancel(): void;
}

/** Owns the session claim through preparation, confirmation, and Host settlement. */
export function createPdfEditorTask(options: {
  session: Pick<PosterSession, 'whenReady' | 'pendingInput' | 'scene' | 'bytes' | 'dirty' | 'baseVersionIdx'>;
  host: Pick<HostImplementation, 'download'>;
  title: string;
  currentPageId: string;
  scope: string;
  range: string;
  settings: PdfPrintSettings;
  signal?: AbortSignal;
  ensureConnection(): void;
}): PdfEditorTask {
  const { session, host, title, currentPageId, scope, range, signal, ensureConnection } = options;
  const settings = normalizePdfSettings(options.settings), releaseClaim = claimPdfExport(session), controller = new AbortController();
  let state: PdfEditorState = { phase: 'preparing', cancelling: false, settings, sourceLabel: '', pageLabels: {} };
  let job: PdfExportJob | undefined, plan: PdfDownloadPlan | undefined, finished = false;
  const listeners = new Set<() => void>();
  const publish = (next: PdfEditorState) => { state = next; for (const listener of listeners) listener(); };
  const check = () => {
    if (controller.signal.aborted) throw controller.signal.reason;
    ensureConnection();
  };
  const finish = (outcome: PdfDownloadOutcome) => {
    if (finished) return;
    finished = true; signal?.removeEventListener('abort', abort);
    try { job?.release(); } finally { releaseClaim(); }
    publish({ ...state, phase: 'finished', plan: undefined, outcome }); plan = undefined;
  };
  const cancel = () => {
    if (finished || controller.signal.aborted) return;
    controller.abort(signal?.reason ?? new DOMException('PDF 导出已取消', 'AbortError'));
    job?.release();
    publish({ ...state, cancelling: true });
    // Preparing/download work still owns bytes until its promise settles.
    if (state.phase === 'ready') finish({ status: 'cancelled', completed: 0, total: plan!.batches.length });
  };
  const abort = () => cancel();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) cancel();
  const prepare = async () => {
    try {
      check(); await session.whenReady(); check();
      if (session.pendingInput) throw new Error('请先完成文字编辑，再导出');
      const scene = session.scene, sourceLabel = session.dirty ? '当前草稿' : `正式版本 v${session.baseVersionIdx}`;
      const pageIds = resolvePageSelection(scene, currentPageId, scope === 'default' ? 'all' : scope, range);
      const pageLabels = Object.freeze(Object.fromEntries(pageIds.map(id => [id, `${scene.pageOrder.indexOf(id) + 1} · ${scene.pages[id].name}`])));
      // Capture scene/settings/resources synchronously before the lazy PDF import.
      job = createPdfExportJob({ scene, bytes: session.bytes, title, pageIds, settings }, { signal: controller.signal,
        onProgress: preparation => { if (!finished) publish({ ...state, preparation }); },
      });
      publish({ ...state, sourceLabel, pageLabels });
      plan = await job.ready; check();
      publish({ ...state, phase: 'ready', plan });
    } catch (reason) {
      finish({ status: controller.signal.aborted ? 'cancelled' : 'failed', completed: 0, total: plan?.batches.length ?? 0,
        message: reason instanceof Error ? reason.message : String(reason) });
    }
  };
  const task: PdfEditorTask = {
    get state() { return state; },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    cancel,
    async download() {
      if (state.phase !== 'ready' || !plan || finished) return;
      const confirmed = plan;
      publish({ ...state, phase: 'downloading' });
      const outcome = await downloadPdfBatches(confirmed, { signal: controller.signal, ensureConnection, download: file => host.download(file),
        onProgress: download => publish({ ...state, download }),
      });
      finish(outcome);
    },
  };
  void prepare();
  return task;
}
