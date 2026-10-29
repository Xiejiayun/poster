import Konva from 'konva';
import { initialPosterScene, assertPosterScene, BUILTIN_FONTS } from '@unidocs/doctype-poster';
import { acquirePageResources, releaseUnusedPageResources, resourceUsage } from '../../packages/view-poster/src/page-resources.js';
import { makeElement } from '../../packages/view-poster/src/render.js';
import { readBuiltinFontBytes } from '../../packages/view-poster/src/font-resources.js';
import { createPdfWorkBudget, PDF_WORK_BYTES, PdfCapacityError } from '../../packages/view-poster/src/pdf-budget.js';
import { buildPdfPrimitives } from '../../packages/view-poster/src/pdf-render.js';
import { normalizePdfSettings, pagePrintGeometry, type Rect } from '../../packages/view-poster/src/print-settings.js';
import { measurePdfShadowSupport, pdfPixelEnvelope, planPdfRasterTiles, renderFinalSceneTile, rasterTileSpec, type RasterSourceInk } from '../../packages/view-poster/src/pdf-raster-region.js';
function assert(ok: unknown, detail: string): asserts ok { if (!ok) throw new Error(detail); }
const sha = async (data: Uint8ClampedArray) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(data)))].map(x => x.toString(16).padStart(2, '0')).join('');
const pause = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const grow = (r: Rect, n: number): Rect => ({ x: r.x - n, y: r.y - n, width: r.width + n * 2, height: r.height + n * 2 });
const hull = (a: Rect, b: Rect): Rect => { const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y); return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y }; };
const b64 = (bytes: Uint8Array | Uint8ClampedArray) => { let value = ''; for (let at = 0; at < bytes.length; at += 32768) value += String.fromCharCode(...bytes.subarray(at, at + 32768)); return btoa(value); };
export async function coldStart(fault?: 'farbling-context' | 'farbling-readback') {
  // This is the first Konva Stage in a fresh page. Force auto-ratio detection
  // to exercise its additional temporary Canvas before a reference warms it.
  const scene = initialPosterScene(3); scene.pages['page-1'].childIds = []; scene.pages['page-1'].background = '#112233';
  const geometry = pagePrintGeometry(scene, 'page-1', normalizePdfSettings({ rasterDpi: 96 }));
  const resources = await acquirePageResources(scene, {}, 'page-1', { priority: 'export' });
  const budget = createPdfWorkBudget(), native: HTMLCanvasElement[] = [], origins: string[] = [], oldRatio = Konva.pixelRatio;
  const createCanvas = Konva.Util.createCanvasElement, autoDrawEnabled = Konva.autoDrawEnabled, stageCount = Konva.stages.length;
  const create = document.createElement.bind(document); let injected = false, errorText = '';
  document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    const element = create(tag, options);
    if (tag === 'canvas') {
      const canvas = element as HTMLCanvasElement, origin = new Error().stack ?? ''; native.push(canvas); origins.push(origin);
      if (fault && origin.includes('isCanvasFarblingActive')) {
        const getContext = canvas.getContext.bind(canvas);
        canvas.getContext = ((...args: Parameters<HTMLCanvasElement['getContext']>) => {
          if (fault === 'farbling-context') { injected = true; throw new Error('injected-' + fault); }
          const context = getContext(...args) as CanvasRenderingContext2D;
          const getImageData = context.getImageData.bind(context);
          context.getImageData = (...readArgs) => { getImageData(...readArgs); injected = true; throw new Error('injected-' + fault); };
          return context;
        }) as typeof canvas.getContext;
      }
    }
    return element;
  }) as typeof document.createElement;
  Konva.pixelRatio = 0;
  try {
    try {
      const tile = await renderFinalSceneTile({ scene, pageId: 'page-1', resources, geometry },
        rasterTileSpec('cold', { x: 0, y: 0, width: 40, height: 32 }, { x: 1, y: 1, width: 16, height: 16 }, geometry),
        { budget, signal: new AbortController().signal, yieldToEvents: pause });
      assert(tile.rgb.every((value, index) => value === [17, 34, 51][index % 3]), 'cold-start colors changed'); tile.release();
    } catch (error) { if (!fault) throw error; errorText = String(error); }
    if (fault) assert(injected && errorText.includes('injected-' + fault), 'cold-start native fault was not reached');
    const ratioProbeCount = origins.filter(origin => origin.includes('getDevicePixelRatio')).length;
    const farblingProbeCount = origins.filter(origin => origin.includes('isCanvasFarblingActive')).length;
    assert(native.length === 6 && ratioProbeCount === 1 && farblingProbeCount === 1 && native.every(canvas => !canvas.width && !canvas.height), 'cold-start temporary/backing canvas cleanup failed: ' + JSON.stringify(native.map(canvas => [canvas.width, canvas.height])));
    assert(budget.usedBytes === 0 && resourceUsage().scratchPixels === 0, 'cold-start ledger leaked');
    assert(Konva.Util.createCanvasElement === createCanvas && Konva.autoDrawEnabled === autoDrawEnabled && Konva.stages.length === stageCount, 'cold-start global state leaked');
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    return { status: 'passed', fault, injected, errorText, automaticRatio: true, ratioProbeCount, farblingProbeCount, canvasCount: native.length, origins, dimensions: native.map(canvas => [canvas.width, canvas.height]), usedBytes: budget.usedBytes, peakBytes: budget.peakBytes, scratch: resourceUsage().scratchPixels };
  } finally { Konva.pixelRatio = oldRatio; document.createElement = create; resources.release(); releaseUnusedPageResources(); }
}
async function faultChecks(source: Parameters<typeof renderFinalSceneTile>[0], spec: Parameters<typeof renderFinalSceneTile>[1]) {
  const results: unknown[] = [];
  for (const phase of ['stage-context', 'layer-context', 'native-size', 'draw', 'readback', 'cancel-after-draw'] as const) {
    const budget = createPdfWorkBudget(), controller = new AbortController(), native: HTMLCanvasElement[] = [];
    const create = document.createElement.bind(document), width = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width')!;
    const draw = CanvasRenderingContext2D.prototype.fillText, read = CanvasRenderingContext2D.prototype.getImageData;
    const createCanvas = Konva.Util.createCanvasElement, stageCount = Konva.stages.length, autoDrawEnabled = Konva.autoDrawEnabled;
    let injected = false, yields = 0, errorText = '';
    const inject = () => { injected = true; throw new Error('injected-' + phase); };
    document.createElement = ((tag: string, options?: ElementCreationOptions) => {
      const element = create(tag, options);
      if (tag === 'canvas') {
        const canvas = element as HTMLCanvasElement, index = native.length; native.push(canvas);
        if (phase === 'stage-context' && index === 0 || phase === 'layer-context' && index === 2) canvas.getContext = inject;
      }
      return element;
    }) as typeof document.createElement;
    if (phase === 'native-size') Object.defineProperty(HTMLCanvasElement.prototype, 'width', { ...width, set(value: number) { if (!injected && value === spec.paddedPixelSize.width) inject(); width.set!.call(this, value); } });
    if (phase === 'draw') CanvasRenderingContext2D.prototype.fillText = function(...args) { draw.apply(this, args); if (!injected) inject(); };
    if (phase === 'readback') CanvasRenderingContext2D.prototype.getImageData = function(...args) { const result = read.apply(this, args); if (!injected) inject(); return result; };
    try {
      const tile = await renderFinalSceneTile(source, spec, { budget, signal: controller.signal, async yieldToEvents() { if (phase === 'cancel-after-draw' && ++yields === 2) { injected = true; controller.abort(); } await pause(); } });
      tile.release();
    } catch (error) { errorText = String(error); }
    finally { document.createElement = create; Object.defineProperty(HTMLCanvasElement.prototype, 'width', width); CanvasRenderingContext2D.prototype.fillText = draw; CanvasRenderingContext2D.prototype.getImageData = read; }
    assert(injected && (phase === 'cancel-after-draw' ? /AbortError/.test(errorText) : errorText.includes('injected-' + phase)), 'fault was not observed: ' + phase + ' ' + errorText);
    assert(native.length > 0 && native.every(canvas => !canvas.width && !canvas.height), 'fault native backing leaked: ' + phase);
    assert(budget.usedBytes === 0 && resourceUsage().scratchPixels === 0, 'fault ledger leaked: ' + phase);
    assert(createCanvas === Konva.Util.createCanvasElement && stageCount === Konva.stages.length, 'fault left a Konva hook/stage: ' + phase);
    assert(Konva.autoDrawEnabled === autoDrawEnabled, 'fault left auto drawing disabled: ' + phase);
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    results.push({ phase, injected, errorText, canvasCount: native.length, dimensions: native.map(canvas => [canvas.width, canvas.height]), peakBytes: budget.peakBytes, usedBytes: budget.usedBytes, scratch: resourceUsage().scratchPixels, stages: Konva.stages.length });
  }
  return results;
}
export async function runM5LargeSource() {
  const cold = await coldStart(), cases: unknown[] = [];
  const scene = initialPosterScene(3); scene.pageSize = scene.pages['page-1'].size = { width: 1024, height: 512 }; scene.pages['page-1'].background = 'transparent';
  scene.fonts = { 'noto-regular': { ...BUILTIN_FONTS['noto-regular'] } };
  scene.elements.text = { type: 'text', name: 'wide ordinary text with shadow', transform: [1, 0, 0, 1, 90, 90], width: 760, height: 180,
    opacity: .8, hidden: false, locked: false, text: '海报 POSTER PRINT 海报', fontId: 'noto-regular', fontSize: 64, fill: '#ff722b',
    lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top', shadow: { color: '#112233bb', blur: 10, offsetX: 48, offsetY: 24 } };
  scene.pages['page-1'].childIds = ['text']; assertPosterScene(scene);
  const lease = await acquirePageResources(scene, {}, 'page-1', { priority: 'export' });
  const fontBytes = await readBuiltinFontBytes('noto-regular');
  const fontIdentity = { fontId: 'noto-regular', expectedSha256: BUILTIN_FONTS['noto-regular'].digest, actualSha256: await sha(new Uint8ClampedArray(fontBytes)), byteLength: fontBytes.length };
  assert(fontIdentity.expectedSha256 === fontIdentity.actualSha256, 'font digest mismatch');
  try {
    for (const dpi of [96, 150, 300]) {
      const base = createPdfWorkBudget(), control = { budget: base, signal: new AbortController().signal, yieldToEvents: pause };
      const geometry = pagePrintGeometry(scene, 'page-1', normalizePdfSettings({ rasterDpi: dpi })), scale = geometry.rasterPixelsPerLogicalPx;
      const graphics = buildPdfPrimitives(scene, 'page-1', lease, geometry, control);
      try {
        const sources: RasterSourceInk[] = [], halos: unknown[] = []; let output: Rect | undefined;
        for (const primitive of graphics.primitives) {
          const ink = primitive.inkPage, pixels = pdfPixelEnvelope({ x: ink.x * scale, y: ink.y * scale, width: ink.width * scale, height: ink.height * scale });
          const abs = primitive.node.getAbsoluteScale(), shadow = primitive.node.hasShadow() ? { dx: primitive.node.shadowOffsetX() * abs.x * scale, dy: primitive.node.shadowOffsetY() * abs.y * scale,
            halo: (await measurePdfShadowSupport(primitive.node.shadowBlur() * Math.min(Math.abs(abs.x * scale), Math.abs(abs.y * scale)), primitive.buffered, control)).haloPx } : undefined;
          sources.push({ elementId: primitive.elementId, pixels, fullSource: true, shadow }); halos.push(shadow);
          const reach = shadow ? hull(pixels, grow({ ...pixels, x: pixels.x + shadow.dx, y: pixels.y + shadow.dy }, shadow.halo)) : pixels;
          output = output ? hull(output, grow(reach, 2)) : grow(reach, 2);
        }
        output = pdfPixelEnvelope(output!); const referenceWork = grow(output, 32);
        const stage = new Konva.Stage({ container: document.createElement('div'), width: 0, height: 0 }); stage.bufferCanvas.setPixelRatio(1); stage.bufferHitCanvas.setPixelRatio(1);
        const layer = new Konva.Layer({ listening: false }); layer.getCanvas().setPixelRatio(1); layer.getHitCanvas().setPixelRatio(1); stage.add(layer); stage.size(referenceWork);
        const root = new Konva.Group({ x: -referenceWork.x, y: -referenceWork.y, scaleX: scale, scaleY: scale }); root.add(makeElement(scene, 'text', lease)); layer.add(root); layer.drawScene();
        const oracle = layer.getNativeCanvasElement().getContext('2d')!.getImageData(32, 32, output.width, output.height).data; stage.destroy();
        const referenceHash = await sha(oracle), baselineHashes: string[] = [];
        for (const grid of [0, 17]) {
          const tiles = [];
          for (let y = output.y - grid; y < output.y + output.height; y += 256) for (let x = output.x - grid; x < output.x + output.width; x += 256) {
            const left = Math.max(x, output.x), top = Math.max(y, output.y), right = Math.min(x + 256, output.x + output.width), bottom = Math.min(y + 256, output.y + output.height);
            tiles.push(...planPdfRasterTiles('large-source', { x: left, y: top, width: right - left, height: bottom - top }, sources, geometry, base));
          }
          assert(tiles.some(tile => tile.paddedPixelSize.width > 512), 'fixture did not exercise >512 canvas');
          const assembled = new Uint8ClampedArray(oracle.length), nativeCanvases: HTMLCanvasElement[] = [], original = document.createElement.bind(document);
          document.createElement = ((tag: string, options?: ElementCreationOptions) => { const element = original(tag, options); if (tag === 'canvas') nativeCanvases.push(element as HTMLCanvasElement); return element; }) as typeof document.createElement;
          try {
            for (const tileSpec of tiles) {
              const tile = await renderFinalSceneTile({ scene, pageId: 'page-1', resources: lease, geometry }, tileSpec, control);
              const left = Math.round(tileSpec.coreLogicalPx.x * scale) - output.x, top = Math.round(tileSpec.coreLogicalPx.y * scale) - output.y;
              for (let y = 0; y < tile.height; y++) for (let x = 0; x < tile.width; x++) { const from = y * tile.width + x, to = ((top + y) * output.width + left + x) * 4;
                assembled[to] = tile.rgb[from * 3]; assembled[to + 1] = tile.rgb[from * 3 + 1]; assembled[to + 2] = tile.rgb[from * 3 + 2]; assembled[to + 3] = tile.alpha?.[from] ?? 255; }
              tile.release(); tile.release(); assert(base.usedBytes === 0, 'tile bytes leaked');
              assert(nativeCanvases.every(canvas => canvas.width === 0 && canvas.height === 0), 'native canvas was not zeroed');
            }
          } finally { document.createElement = original; }
          let changed = 0, maxAlpha = 0, maxPremul = 0;
          for (let at = 0; at < oracle.length; at += 4) { if (assembled.subarray(at, at + 4).some((c, i) => c !== oracle[at + i])) changed++;
            maxAlpha = Math.max(maxAlpha, Math.abs(assembled[at + 3] - oracle[at + 3]));
            for (let c = 0; c < 3; c++) maxPremul = Math.max(maxPremul, Math.abs(assembled[at + c] * assembled[at + 3] - oracle[at + c] * oracle[at + 3]) / 255); }
          const assembledHash = await sha(assembled); baselineHashes.push(assembledHash);
          assert(changed === 0 && maxAlpha === 0 && maxPremul === 0 && referenceHash === assembledHash, 'large text/shadow differs from its full reference');
          await window.saveLargeArtifact({ name: `large-${dpi}-g${grid}`, width: output.width, height: output.height, actualRgbaBase64: b64(assembled), ...(grid ? {} : { expectedRgbaBase64: b64(oracle) }) });
          cases.push({ dpi, grid, output, source: sources, halos, tiles: tiles.length, maxWorkWidth: Math.max(...tiles.map(tile => tile.paddedPixelSize.width)), maxWorkHeight: Math.max(...tiles.map(tile => tile.paddedPixelSize.height)),
            peakBytes: base.peakBytes, changed, maxAlpha, maxPremul, referenceHash, assembledHash, zeroedCanvasCount: nativeCanvases.length, scratchPixels: resourceUsage().scratchPixels });
        }
        const tiles = planPdfRasterTiles('admission', { x: output.x, y: output.y, width: 64, height: 64 }, sources, geometry, base);
        assert(baselineHashes[0] === baselineHashes[1], 'large text/shadow depends on the tile grid');
        const held = base.reserve('writer-chunks', PDF_WORK_BYTES - 1024), original = document.createElement.bind(document); let domCalls = 0, rejection = '', capacityKind = '';
        document.createElement = ((tag: string) => { domCalls++; return original(tag); }) as typeof document.createElement;
        try { await renderFinalSceneTile({ scene, pageId: 'page-1', resources: lease, geometry }, tiles[0], control); }
        catch (error) { rejection = String(error); assert(error instanceof PdfCapacityError, 'budget rejection lost its capacity error type'); capacityKind = error.kind; } finally { document.createElement = original; held.release(); }
        assert(domCalls === 0 && capacityKind === 'batch-working-bytes' && base.usedBytes === 0, 'budget rejection did not precede DOM');
        const controller = new AbortController(); let yields = 0, cancelled = false;
        try { await renderFinalSceneTile({ scene, pageId: 'page-1', resources: lease, geometry }, tiles[0], { ...control, signal: controller.signal, async yieldToEvents() { if (++yields === 2) controller.abort(); await pause(); } }); }
        catch (error) { cancelled = error instanceof DOMException && error.name === 'AbortError'; }
        assert(cancelled && base.usedBytes === 0 && resourceUsage().scratchPixels === 0, 'cancel cleanup failed');
        cases.push({ dpi, gridInvariant: baselineHashes[0] === baselineHashes[1], admission: { domCalls, rejection, capacityKind }, cancelled, bytesAfterCancel: base.usedBytes,
          faults: await faultChecks({ scene, pageId: 'page-1', resources: lease, geometry }, planPdfRasterTiles('fault', sources[0].pixels, sources, geometry, base)[0]) });
      } finally { graphics.release(); }
    }
  } finally { lease.release(); releaseUnusedPageResources(); }
  return { status: 'passed', userAgent: navigator.userAgent, dpr: devicePixelRatio, cold, fontIdentity, fontLoaded: document.fonts.check('64px "Noto Sans SC"'), cases, resources: resourceUsage() };
}
window.runLargeSource = runM5LargeSource;
window.runM5ColdFault = coldStart;

export interface M5LargeArtifact { name: string; width: number; height: number; actualRgbaBase64: string; expectedRgbaBase64?: string }
declare global { interface Window { runLargeSource: typeof runM5LargeSource; runM5ColdFault: typeof coldStart; saveLargeArtifact(artifact: M5LargeArtifact): Promise<void> } }
