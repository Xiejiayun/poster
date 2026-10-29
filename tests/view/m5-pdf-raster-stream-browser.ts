import Konva from 'konva';
import { assertPosterScene } from '@unidocs/doctype-poster';
import { fixture, reference, intersection, union, expand, integer, sha } from '../fixtures/m5/pdf-raster-scene.js';
import { acquirePageResources, releaseUnusedPageResources, resourceUsage } from '../../packages/view-poster/src/page-resources.js';
import { createPdfWorkBudget, PDF_WORK_BYTES, type PdfAllocationKind, type PdfWorkBudget } from '../../packages/view-poster/src/pdf-budget.js';
import { appendPdfVectorPrimitive, buildPdfPrimitives, planPdfReplacements, pdfOpaqueSolidBackground, pdfRectPath, preparePdfPage, type PdfControl, type PdfReplacementInk } from '../../packages/view-poster/src/pdf-render.js';
import { capturePdfInput, type OwnedPdfInput } from '../../packages/view-poster/src/pdf-export-input.js';
import { appendPdfRasterRegion, measurePdfShadowSupport, pdfPixelEnvelope, planPdfRasterTiles, type RasterSourceInk, type RasterTileSpec } from '../../packages/view-poster/src/pdf-raster-region.js';
import { createPdfWriter, DEFAULT_PDF_WRITER_LIMITS, type PdfImageRows, type PdfPageWriter, type PdfWriter } from '../../packages/view-poster/src/pdf-writer.js';
import { normalizePdfSettings, pagePrintGeometry, type PdfPageGeometry, type Rect } from '../../packages/view-poster/src/print-settings.js';

const pause = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function check(value: unknown, detail: string): asserts value { if (!value) throw new Error(detail); }
async function save(name: string, value: Uint8Array | Uint8ClampedArray | string) {
  const response = await fetch(`/artifact/${name}`, { method: 'PUT', body: typeof value === 'string' ? value : new Blob([value as Uint8Array<ArrayBuffer>]) });
  if (!response.ok) throw new Error(`Artifact sink failed: ${name}/${response.status}`);
}
function trackedBudget() {
  const base = createPdfWorkBudget(), live: Record<string, number> = {}, peak: Record<string, number> = {}, events: { kind: string; bytes: number; used: number }[] = [];
  const budget: PdfWorkBudget = {
    get usedBytes() { return base.usedBytes; }, get peakBytes() { return base.peakBytes; },
    reserve(kind: PdfAllocationKind, bytes: number) {
      const reservation = base.reserve(kind, bytes); live[kind] = (live[kind] ?? 0) + bytes; peak[kind] = Math.max(peak[kind] ?? 0, live[kind]);
      events.push({ kind, bytes, used: base.usedBytes }); let released = false;
      return { release() { if (released) return; released = true; live[kind] -= bytes; reservation.release(); } };
    },
  };
  return { budget, peak, events, live };
}
function tilePlan(region: Rect, grid: number, sources: RasterSourceInk[], geometry: PdfPageGeometry, budget: PdfWorkBudget) {
  const tiles: RasterTileSpec[] = [];
  for (let y = region.y - grid; y < region.y + region.height; y += 256) for (let x = region.x - grid; x < region.x + region.width; x += 256) {
    const core = intersection({ x, y, width: 256, height: 256 }, region);
    if (core) tiles.push(...planPdfRasterTiles('fixture', core, sources, geometry, budget));
  }
  return tiles;
}
function difference(actual: Uint8ClampedArray, expected: Uint8ClampedArray) {
  let changedPixels = 0, maxAlpha = 0, maxPremultiplied = 0;
  for (let at = 0; at < actual.length; at += 4) {
    if (actual.subarray(at, at + 4).some((value, channel) => value !== expected[at + channel])) changedPixels++;
    maxAlpha = Math.max(maxAlpha, Math.abs(actual[at + 3] - expected[at + 3]));
    for (let c = 0; c < 3; c++) maxPremultiplied = Math.max(maxPremultiplied, Math.abs(actual[at + c] * actual[at + 3] - expected[at + c] * expected[at + 3]) / 255);
  }
  return { changedPixels, maxAlpha, maxPremultiplied, acceptance: 'diagnostic only; the independently calibrated C native model owns sampling acceptance' };
}
async function sourcePng() {
  const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 100; const context = canvas.getContext('2d')!;
  for (const [color, x, y] of [['#fc3316', 0, 0], ['#00aacc80', 80, 0], ['#47cb22', 0, 50], ['#ffd800', 80, 50]] as const) { context.fillStyle = color; context.fillRect(x, y, 80, 50); }
  context.clearRect(62, 35, 36, 30);
  const blob = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!), 'image/png'));
  const bytes = new Uint8Array(await blob.arrayBuffer()); canvas.width = canvas.height = 0; return bytes;
}

async function one(specification: M5RasterStreamCase, bytes: Uint8Array, cancel = false) {
  const { variant, dpi, shift, grid, prepare = false } = specification;
  const name = `${variant}-${dpi}-s${shift}-g${grid}${prepare ? '-prepared' : ''}${cancel ? '-cancel' : ''}`, scale = dpi / 96;
  const edge = variant === 'edge' || variant === 'edge-opaque';
  check(!prepare || edge && shift === 0 && grid === 0 && !cancel, 'Production preparation uses the unmodified origin-zero page');
  const scene = fixture(shift), selected = edge ? ['backing', 'gradient', 'marker'] : [variant];
  if (variant !== 'all') { scene.elements = Object.fromEntries(Object.entries(scene.elements).filter(([id]) => selected.includes(id))); scene.pages['page-1'].childIds = selected; }
  if (variant === 'edge-opaque') {
    scene.pages['page-1'].background = '#3779c0';
    const backing = scene.elements.backing; check(backing.type === 'shape', 'Backing fixture must remain a shape'); backing.fill = '#3779c0';
  }
  scene.assets.photo = { mediaType: 'image/png', width: 160, height: 100, byteLength: bytes.length }; assertPosterScene(scene);
  const tracking = trackedBudget(), { budget } = tracking, controller = new AbortController();
  const control: PdfControl = { budget, signal: controller.signal, async yieldToEvents() { controller.signal.throwIfAborted(); await pause(); controller.signal.throwIfAborted(); } };
  const settings = normalizePdfSettings({ rasterDpi: dpi }), geometry = pagePrintGeometry(scene, 'page-1', settings);
  const output = prepare ? integer({ x: 0, y: 0, width: 384 * scale, height: 256 * scale })
    : integer({ x: (shift - 16) * scale, y: (shift - 16) * scale, width: 416 * scale, height: 288 * scale });
  const work = integer({ x: (shift - 100) * scale, y: (shift - 100) * scale, width: 584 * scale, height: 456 * scale });
  if (!prepare) {
    // Helper cases map the global lattice to a zero-origin diagnostic PDF;
    // prepared cases retain every geometry and admission decision unchanged.
    geometry.contentClipLogicalPx = { x: shift - 16, y: shift - 16, width: 416, height: 288 };
    const pointPerPixel = 72 / dpi, box = { x: 0, y: 0, width: output.width * pointPerPixel, height: output.height * pointPerPixel };
    geometry.logicalToPdfPt = [.75, 0, 0, -.75, -output.x * pointPerPixel, (output.y + output.height) * pointPerPixel];
    geometry.mediaBoxPt = geometry.cropBoxPt = geometry.trimBoxPt = geometry.bleedBoxPt = box;
  }
  let lease: Awaited<ReturnType<typeof acquirePageResources>> | undefined, input: OwnedPdfInput | undefined;
  let preparedPage: Awaited<ReturnType<typeof preparePdfPage>> | undefined;
  let graphics: ReturnType<typeof buildPdfPrimitives> | undefined, writer: ReturnType<typeof createPdfWriter> | undefined;
  let cancelledAt: { row: number; count: number; boundary: number; liveBytes: number } | undefined;
  let metadata: Record<string, any> = { name, variant, dpi, scale, shift, grid, output, work, prepare,
    mode: prepare ? 'actual capturePdfInput → preparePdfPage → appendTo with unchanged production geometry and admission' : 'direct real append helper with diagnostic global geometry' };
  try {
    if (prepare) input = capturePdfInput({ scene, bytes: { photo: bytes }, pageIds: ['page-1'], title: name, settings }, budget);
    lease = await acquirePageResources(scene, { photo: bytes }, 'page-1', { priority: 'export' });
    const oracle = reference(scene, lease, work, scale, output, shift).data;
    const sources: RasterSourceInk[] = [], primitiveInk: PdfReplacementInk[] = [];
    if (prepare) {
      preparedPage = await preparePdfPage(input!, 'page-1', control);
      check(!preparedPage.report.issues.some(issue => issue.severity === 'error'), 'Actual production preflight must admit the closure fixture');
      check(JSON.stringify(preparedPage.report.geometry) === JSON.stringify(geometry), 'Prepared page must retain the actual page geometry');
    } else {
      graphics = buildPdfPrimitives(scene, 'page-1', lease, geometry, control);
      for (const p of graphics.primitives) {
        const ink = expand(p.inkPage, 2 / scale), pixels = pdfPixelEnvelope({ x: ink.x * scale, y: ink.y * scale, width: ink.width * scale, height: ink.height * scale });
        const abs = p.node.getAbsoluteScale(), shadow = p.node.hasShadow() ? { dx: p.node.shadowOffsetX() * abs.x * scale, dy: p.node.shadowOffsetY() * abs.y * scale,
          halo: (await measurePdfShadowSupport(p.node.shadowBlur() * Math.min(Math.abs(abs.x * scale), Math.abs(abs.y * scale)), p.buffered, control)).haloPx } : undefined;
        const fullInk = shadow ? union(ink, expand({ ...p.inkPage, x: p.inkPage.x + shadow.dx / scale, y: p.inkPage.y + shadow.dy / scale }, (shadow.halo + 2) / scale)) : ink;
        const fullSource = p.elementId !== '$background' && (p.buffered || !!p.photo || !(p.node instanceof Konva.Rect) || p.transform[1] !== 0 || p.transform[2] !== 0 || p.reasons.includes('unsupported-gradient'));
        sources.push({ elementId: p.elementId, pixels, fullSource, shadow });
        primitiveInk.push({ elementId: p.elementId, rectLogicalPx: fullInk, reasons: p.reasons });
      }
    }
    const replacements = preparedPage?.report.replacements ?? (edge ? planPdfReplacements(primitiveInk, geometry, scene.pages['page-1'].background) : []);
    check(!edge || replacements.length === 1 && replacements[0].sourceElementIds.includes('backing') && replacements[0].sourceElementIds.includes('gradient') && !replacements[0].sourceElementIds.includes('marker'), 'Replacement must close over the whole overlapping backing and preserve the separate vector marker');
    const replacement = replacements[0];
    const region = replacement ? { x: Math.round(replacement.rectLogicalPx.x * scale), y: Math.round(replacement.rectLogicalPx.y * scale), width: Math.round(replacement.rectLogicalPx.width * scale), height: Math.round(replacement.rectLogicalPx.height * scale) } : output;
    const tiles = prepare ? [] : tilePlan(region, grid, sources, geometry, budget), captured = new Uint8ClampedArray(region.width * region.height * 4);
    const tileCores = tiles.map(spec => ({ x: Math.round(spec.coreLogicalPx.x * scale), y: Math.round(spec.coreLogicalPx.y * scale), width: spec.corePixelRect.width, height: spec.corePixelRect.height }));
    const yBoundaries = [...new Set(tileCores.flatMap(core => [core.y, core.y + core.height]))].filter(y => y > region.y && y < region.y + region.height).sort((a, b) => a - b);
    check(!cancel || yBoundaries.length, 'Cancellation fixture must cross a real core band');
    writer = createPdfWriter(DEFAULT_PDF_WRITER_LIMITS, budget, control.yieldToEvents);
    const rows: { row: number; count: number; rgbBytes: number; liveBefore: number; liveAfter: number }[] = [];
    let imageCalls = 0;
    const observePage = (page: PdfPageWriter) => new Proxy(page, { get(target, property) {
      if (property === 'addRgbImageRows') return async (input: PdfImageRows) => {
        imageCalls++; check(input.width === region.width && input.height === region.height && input.alpha && input.interpolate === false, 'Unexpected image streaming contract');
        return target.addRgbImageRows({ ...input, async readRows(row, count) {
          const liveBefore = budget.usedBytes, owned = await input.readRows(row, count);
          for (let pixel = 0; pixel < region.width * count; pixel++) { const to = (row * region.width + pixel) * 4;
            captured[to] = owned.rgb[pixel * 3]; captured[to + 1] = owned.rgb[pixel * 3 + 1]; captured[to + 2] = owned.rgb[pixel * 3 + 2]; captured[to + 3] = owned.alpha![pixel]; }
          rows.push({ row, count, rgbBytes: owned.rgb.length, liveBefore, liveAfter: budget.usedBytes });
          if (cancel) {
            const boundary = yBoundaries[0] - region.y;
            if (!cancelledAt && row + count > boundary) { cancelledAt = { row, count, boundary, liveBytes: budget.usedBytes }; controller.abort(new DOMException('Probe cancellation after real cross-band row read', 'AbortError')); }
          }
          return owned;
        } });
      };
      const value = Reflect.get(target, property, target); return typeof value === 'function' ? value.bind(target) : value;
    } }) as PdfPageWriter;
    const observedWriter = new Proxy(writer, { get(target, property) {
      if (property === 'beginPage') return (page: Parameters<PdfWriter['beginPage']>[0]) => observePage(target.beginPage(page));
      const value = Reflect.get(target, property, target); return typeof value === 'function' ? value.bind(target) : value;
    } }) as PdfWriter;
    try {
      if (preparedPage) await preparedPage.appendTo(observedWriter, control);
      else {
        const page = observedWriter.beginPage(geometry);
        page.save(); await page.clip(pdfRectPath(geometry.bleedBoxPt), 'nonzero');
        if (replacement) {
          page.save(); page.transform(geometry.logicalToPdfPt);
          const underlay = pdfOpaqueSolidBackground(scene.pages['page-1'].background) ? graphics!.primitives.find(p => p.elementId === '$background') : undefined;
          if (underlay) await appendPdfVectorPrimitive(underlay, page, page, control);
          await page.clip([...pdfRectPath(geometry.contentClipLogicalPx), ...pdfRectPath(replacement.rectLogicalPx)], 'evenodd');
          for (const p of graphics!.primitives) if (!p.reasons.length && p !== underlay) { check(!p.photo, 'Edge fixture must contain only vectors and one fallback gradient'); await appendPdfVectorPrimitive(p, page, page, control); }
          page.restore();
        }
        await appendPdfRasterRegion({ scene, pageId: 'page-1', resources: lease, geometry }, region, tiles, page, control);
        page.restore(); page.end();
      }
      check(!cancel, 'Cancellation should reject the actual row stream'); check(imageCalls === 1, 'Expected one actual streamed replacement image');
      const owned = writer.finish();
      try { await save(`${name}.pdf`, owned.bytes); metadata.pdf = { file: `${name}.pdf`, byteLength: owned.bytes.length, sha256: await sha(owned.bytes) }; }
      finally { owned.release(); }
      await save(`${name}-rows.rgba`, captured); await save(`${name}-reference.rgba`, oracle);
      const regionOracle = new Uint8ClampedArray(captured.length);
      for (let y = 0; y < region.height; y++) { const from = ((region.y - output.y + y) * output.width + region.x - output.x) * 4; regionOracle.set(oracle.subarray(from, from + region.width * 4), y * region.width * 4); }
      const rgb = new Uint8Array(region.width * region.height * 3), alpha = new Uint8Array(region.width * region.height);
      for (let at = 0; at < alpha.length; at++) { rgb.set(captured.subarray(at * 4, at * 4 + 3), at * 3); alpha[at] = captured[at * 4 + 3]; }
      if (variant === 'edge-opaque') check(alpha.every(value => value === 255), 'Opaque page backdrop must remain opaque in the replacement');
      let rawGuard: { pixels: number; invalidPixels: number; expected: string } | undefined;
      if (edge) {
        rawGuard = { pixels: 0, invalidPixels: 0, expected: variant === 'edge-opaque' ? 'RGBA 55,121,192,255' : 'alpha 0' };
        for (let y = 0; y < region.height; y++) for (let x = 0; x < region.width; x++) {
          if (x !== 0 && x !== region.width - 1 && y !== 0 && y !== region.height - 1) continue;
          rawGuard.pixels++; const at = (y * region.width + x) * 4;
          if (variant === 'edge-opaque' ? [55, 121, 192, 255].some((value, channel) => captured[at + channel] !== value) : captured[at + 3] !== 0) rawGuard.invalidPixels++;
        }
        check(rawGuard.invalidPixels === 0, 'Closed replacement outermost row/column must contain only transparent or opaque page guard');
      }
      metadata = { ...metadata, status: 'written-pending-independent-inspection', region, replacement, tileCores, imageCalls, rows,
        rgbSha256: await sha(rgb), alphaSha256: await sha(alpha), rowsSha256: await sha(captured), referenceSha256: await sha(oracle),
        nativeReferenceDiagnostic: difference(captured, regionOracle), rawGuard, preflight: preparedPage?.report,
        formerSeamBand: edge ? { x: Math.ceil((shift + 175) * scale + 2) - 1, y: Math.ceil((shift + 50) * scale), width: 3, height: Math.floor((shift + 110) * scale) - Math.ceil((shift + 50) * scale) } : undefined,
        naturalBackingRect: edge ? { x: (shift + 25) * scale, y: (shift + 30) * scale, width: 180 * scale, height: 95 * scale } : undefined };
    } catch (error) {
      if (!cancel || !cancelledAt || !(error instanceof DOMException) || error.name !== 'AbortError') throw error;
      metadata = { ...metadata, status: 'cancelled-as-requested', cancelledAt, error: { name: error.name, message: error.message }, region, tileCores, rows, imageCalls, actualPdfFiles: 0 };
    }
  } finally {
    writer?.dispose(); preparedPage?.release(); input?.release(); graphics?.release(); lease?.release(); releaseUnusedPageResources();
    metadata.ledger = { peakBytes: budget.peakBytes, finalBytes: budget.usedBytes, peakByKind: tracking.peak, liveByKind: tracking.live, reservations: tracking.events.length, limit: PDF_WORK_BYTES,
      scope: 'production explicit allocations only; independent test oracle, captured row copy and transport copies are excluded' };
    metadata.resourceUsage = resourceUsage();
  }
  check(metadata.ledger.finalBytes === 0 && Object.values(tracking.live).every(value => value === 0), 'Explicit production allocation leak');
  for (const [key, value] of Object.entries(metadata.resourceUsage)) check(value === 0, `Resource leak: ${key}=${value}`);
  check(metadata.rows.every((row: any) => row.rgbBytes <= 65536), 'RGB input band exceeds 64 KiB');
  await save(`${name}.json`, JSON.stringify(metadata, null, 2) + '\n'); return metadata;
}

export interface M5RasterStreamCase { variant: 'gradient' | 'photo-1' | 'all' | 'edge' | 'edge-opaque'; dpi: number; shift: number; grid: number; prepare?: boolean }
async function run(specifications: readonly M5RasterStreamCase[]) {
  const bytes = await sourcePng(), cases: any[] = [];
  for (const specification of specifications) {
    const result = await one(specification, bytes); cases.push(result); console.info(`PDF probe wrote ${result.name}`);
  }
  cases.push(await one({ variant: 'all', dpi: 300, shift: 10000, grid: 17 }, bytes, true));
  return { status: 'written-pending-independent-inspection', scope: 'actual appendPdfRasterRegion and streaming writer; actual capturePdfInput → preparePdfPage → appendTo for unmodified origin-zero pages; primitive closure, vector hole, and cleanup', userAgent: navigator.userAgent, dpr: devicePixelRatio, sourcePngSha256: await sha(bytes), cases };
}
declare global { interface Window { m5RasterStream: { run: typeof run } } }
window.m5RasterStream = { run };
