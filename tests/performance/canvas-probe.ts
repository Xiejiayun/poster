import type { Locator } from 'playwright';
import { PERFORMANCE_TARGET } from './scenes.ts';

export interface CanvasLatency {
  inputToCanvasMs: number;
  handlerToCanvasMs: number;
  dispatchDelayMs: number;
  animationFrames: number;
  eventType: string;
}

/** Observe real input and resulting bitmap pixels, without reading Konva or app
 * state. The endpoint is a RAF-sampled canvas update, not compositor presentation. */
export async function armCanvasProbe(viewport: Locator, gesture: 'drag' | 'zoom' | 'undo', dragDistance = 32, startShift = 0): Promise<void> {
  await viewport.evaluate((element, config) => {
    type Probe = { result?: CanvasLatency; error?: string; cancel(): void };
    const state = window as typeof window & { __posterCanvasProbe?: Probe };
    state.__posterCanvasProbe?.cancel();
    const board = () => {
      const rect = element.querySelector<HTMLElement>('.page-wrap')!.getBoundingClientRect();
      const zoom = Number(element.getAttribute('data-camera-zoom'));
      return { x: rect.x, y: rect.y, zoom };
    };
    const before = board();
    const markerRect = (camera: ReturnType<typeof board>, shift = 0) => ({
      left: camera.x + (config.target.x + shift) * camera.zoom,
      right: camera.x + (config.target.x + shift + config.target.width) * camera.zoom,
      top: camera.y + config.target.y * camera.zoom,
      bottom: camera.y + (config.target.y + config.target.height) * camera.zoom,
    });
    const old = markerRect(before, config.startShift);
    const sample = (x: number, y: number): 'marker' | 'paper' | 'other' => {
      const canvas = element.querySelector<HTMLCanvasElement>('.poster-canvas canvas');
      if (!canvas) return 'other';
      const rect = canvas.getBoundingClientRect(), px = Math.floor((x - rect.x) * canvas.width / rect.width), py = Math.floor((y - rect.y) * canvas.height / rect.height);
      if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) throw new Error('Performance probe is outside the visible canvas');
      const pixel = canvas.getContext('2d')!.getImageData(px, py, 1, 1).data;
      if (Math.abs(pixel[0] - 228) < 4 && Math.abs(pixel[1] - 27) < 4 && Math.abs(pixel[2] - 148) < 4 && pixel[3] > 250) return 'marker';
      if (pixel[0] > 250 && pixel[1] > 250 && pixel[2] > 250 && pixel[3] > 250) return 'paper';
      return 'other';
    };
    if (sample((old.left + old.right) / 2, (old.top + old.bottom) / 2) !== 'marker') throw new Error('The performance target is not drawn before input');
    let raf = 0, timeout = 0, finished = false;
    const eventType = config.gesture === 'drag' ? 'mousemove' : config.gesture === 'undo' ? 'keydown' : 'wheel';
    const probe: Probe = { cancel() { finished = true; cancelAnimationFrame(raf); clearTimeout(timeout); window.removeEventListener(eventType, input, true); } };
    state.__posterCanvasProbe = probe;
    const fail = (error: unknown) => { probe.error = String(error); probe.cancel(); };
    function input(event: Event) {
      if (config.gesture === 'drag' && !(event as MouseEvent).buttons) return;
      if (config.gesture === 'zoom' && !(event as WheelEvent).ctrlKey) return;
      if (config.gesture === 'undo' && (!(event as KeyboardEvent).ctrlKey || (event as KeyboardEvent).key.toLowerCase() !== 'z' || (event as KeyboardEvent).shiftKey)) return;
      window.removeEventListener(eventType, input, true);
      const handling = performance.now(), started = event.timeStamp;
      if (!Number.isFinite(started) || started <= 0 || started > handling + 1 || handling - started > 60_000) { fail('Unexpected browser event timestamp'); return; }
      let frames = 0;
      const inspect = () => {
        if (finished) return;
        try {
          frames++;
          const current = board(), rect = markerRect(current, config.startShift + (config.gesture === 'zoom' ? 0 : config.dragDistance));
          if (config.gesture === 'zoom' && current.zoom === before.zoom) { raf = requestAnimationFrame(inspect); return; }
          // Use a pixel that must change: center-only probes would pass before
          // painting when the old and new rectangle overlap.
          const extending = rect.right > old.right;
          const gap = Math.abs(rect.right - old.right), x = (rect.right + old.right) / 2;
          // Avoid the selected element's middle transform handles. The larger
          // fixed target leaves this quarter-height strip clear at fit zoom.
          const top = Math.max(rect.top, old.top), bottom = Math.min(rect.bottom, old.bottom);
          const y = top + (bottom - top) / 4;
          if (gap < 3 || Math.min(rect.bottom, old.bottom) - Math.max(rect.top, old.top) < 4) throw new Error('Input did not create an observable probe region');
          const changed = sample(x, y) === (extending ? 'marker' : 'paper');
          const center = sample((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2) === 'marker';
          if (!changed || !center) { raf = requestAnimationFrame(inspect); return; }
          const observed = performance.now();
          probe.result = { inputToCanvasMs: observed - started, handlerToCanvasMs: observed - handling, dispatchDelayMs: handling - started, animationFrames: frames, eventType };
          probe.cancel();
        } catch (error) { fail(error); }
      };
      // Start RAF sampling after this observer returns. Browser listener/microtask
      // ordering may place it before the product's draw callback, adding a sampled
      // frame. Readback cost and RAF sampling are included equally in both runs.
      queueMicrotask(() => { if (!finished) raf = requestAnimationFrame(inspect); });
    }
    window.addEventListener(eventType, input, true);
    timeout = window.setTimeout(() => fail('No matching input-to-canvas update within 10 seconds'), 10_000);
  }, { gesture, dragDistance, startShift, target: PERFORMANCE_TARGET });
}

export async function canvasProbeResult(viewport: Locator): Promise<CanvasLatency> {
  return viewport.evaluate(async () => {
    const state = window as typeof window & { __posterCanvasProbe?: { result?: CanvasLatency; error?: string } };
    const deadline = performance.now() + 11_000;
    while (performance.now() < deadline) {
      const probe = state.__posterCanvasProbe;
      if (probe?.error) throw new Error(probe.error);
      if (probe?.result) return probe.result;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    throw new Error('Canvas measurement did not finish');
  });
}

export async function waitForMarker(viewport: Locator, x: number = PERFORMANCE_TARGET.x): Promise<void> {
  await viewport.evaluate(async (element, target) => {
    let consecutive = 0;
    const deadline = performance.now() + 30_000;
    while (performance.now() < deadline) {
      const board = element.querySelector<HTMLElement>('.page-wrap')?.getBoundingClientRect();
      const canvas = element.querySelector<HTMLCanvasElement>('.poster-canvas canvas');
      if (board && canvas) {
        const zoom = Number(element.getAttribute('data-camera-zoom')), rect = canvas.getBoundingClientRect();
        const sample = (x: number) => {
          const px = Math.floor((board.x + x * zoom - rect.x) * canvas.width / rect.width);
          const py = Math.floor((board.y + (target.y + target.height / 4) * zoom - rect.y) * canvas.height / rect.height);
          if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) return 'outside';
          const pixel = canvas.getContext('2d')!.getImageData(px, py, 1, 1).data;
          if (Math.abs(pixel[0] - 228) < 4 && Math.abs(pixel[1] - 27) < 4 && Math.abs(pixel[2] - 148) < 4 && pixel[3] > 250) return 'marker';
          if (pixel[0] > 250 && pixel[1] > 250 && pixel[2] > 250 && pixel[3] > 250) return 'paper';
          return 'other';
        };
        // Check both interior edges and the exterior. Checking only the center
        // could accept the old position after a 32px move of this 160px target.
        // Twenty world pixels clear the selection border at fit zoom while
        // remaining inside the 32px change needed to reject the old position.
        const match = [20, target.width / 2, target.width - 20].every(dx => sample(target.x + dx) === 'marker')
          && sample(target.x - 20) === 'paper' && sample(target.x + target.width + 20) === 'paper';
        consecutive = match ? consecutive + 1 : 0;
        if (consecutive >= 3) return;
      }
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    throw new Error('The performance target did not occupy the expected bounds for three frames');
  }, { ...PERFORMANCE_TARGET, x });
}
