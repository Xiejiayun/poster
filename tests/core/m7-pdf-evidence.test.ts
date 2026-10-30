import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { elementBase, exportNativePoster } from '@unidocs/doctype-poster';
import { assertM7VectorFixture, assertMobilePdfPair, assertPhotoPdfSource, assertWorkflowPdfStatistics, M7_VECTOR_FIXTURE, M7_VECTOR_SAMPLES, type WorkflowPdfEvidence } from '../../scripts/m7-pdf-evidence.ts';
import { vectorFixture } from '../e2e/m5-print-export-e2e.ts';
import type { PdfInspection } from '../pdf/runtime.ts';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function statistics(mode: WorkflowPdfEvidence['mode'] = 'strict-whole-page'): WorkflowPdfEvidence {
  return { mode, pdf: 'fixture.pdf', png: 'fixture.png', inspection: 'fixture.inspection.json', rendering: 'render/page-1.png', dpi: 96, width: 320, height: 240,
    meanRgbDelta: mode === 'strict-whole-page' ? .4 : 1.66, channelAbsoluteDeltaQuantiles: { p50: 0, p90: 2, p95: 4, p99: 12, p100: 255 },
    verticalThirdMeanRgbDelta: [1, 2, 1.98], samples: [] };
}
function inspection(): PdfInspection {
  // Explicit validator data only, never a browser/Host acceptance artifact.
  return { status: 'passed', profile: 'poster-pdf-1.4', strictParse: true, allXrefObjectsResolved: true, allStreamsDecoded: true,
    input: { name: 'fixture.pdf', byteLength: 1, sha256: 'a'.repeat(64) }, tools: { python: '3.12.14', pypdf: '6.10.0', Pillow: '12.3.0' },
    counts: { imageResources: 0, fontResources: 0, pathPaints: 3 }, images: [],
    pages: [{ page: 1, object: '1 0 R', boxesPt: { MediaBox: [0, 0, 240, 180], CropBox: [0, 0, 240, 180], TrimBox: [0, 0, 240, 180], BleedBox: [0, 0, 240, 180] },
      userUnit: 1, rotate: 0, operatorCounts: {}, counts: {}, imagePlacements: [], formPlacements: [], shadingPlacements: [] }] };
}
async function photoFixture() {
  const scene = vectorFixture(), source = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6zHcAAAAASUVORK5CYII=', 'base64');
  scene.assets.photo = { width: 1, height: 1, byteLength: source.length, mediaType: 'image/png' };
  scene.elements.photo = { ...elementBase('Explicit validator photo', 320, 240, 0, 0), type: 'image', assetId: 'photo', fit: 'cover', mask: 'rect', blendMode: 'normal', crop: { x: 0, y: .125, width: 1, height: .75 } };
  scene.pages['page-1'].childIds.unshift('photo');
  const normalized = Buffer.from('explicit unit fixture JPEG identity; not exported PDF evidence'), evidence = statistics('natural-photo-diagnostic'), inspected = inspection();
  evidence.photoSource = { native: 'fixture.poster', elementId: 'photo', assetId: 'photo', sourceSha256: hash(source), normalizedJpeg: 'fixture.normalized.jpg', normalizedSha256: hash(normalized), encoder: 'HTMLImageElement / sRGB Canvas.toBlob', mimeType: 'image/jpeg', quality: .9 };
  inspected.counts.imageResources = 1;
  inspected.images = [{ object: '4 0 R', width: 1, height: 1, bitsPerComponent: 8, colorSpace: '/DeviceRGB', decode: [0, 1, 0, 1, 0, 1], filters: ['/DCTDecode'], interpolate: true, encodedStreamSha256: hash(normalized), decodedPixelBytes: 3, decodedPixelsSha256: 'b'.repeat(64), fullyDecoded: true, softMask: null }];
  inspected.pages[0].imagePlacements = [{ image: '4 0 R', ctm: [240, 0, 0, 240, 0, -30], pixelToPdfPt: [240, 0, 0, -240, 0, 210], minimumDpi: .3, fillAlpha: 1, blend: '/Normal', softMask: null }];
  return { scene, source, normalized, evidence, inspected, bytes: await exportNativePoster(scene, { photo: source }) };
}
describe('M7 PDF source and declared oracle evidence', () => {
  it('rejects a missing strict fixture, reuse of the photo document or relabelled photo statistics', () => {
    const photo = statistics('natural-photo-diagnostic'), vector = { documentId: 'vector-document', pdfOutput: statistics() };
    expect(() => assertMobilePdfPair(photo, vector, 'photo-document')).not.toThrow();
    expect(() => assertMobilePdfPair(photo, undefined, 'photo-document')).toThrow('strict M5 vector oracle');
    expect(() => assertMobilePdfPair(photo, vector, 'vector-document')).toThrow('separate actual Host document');
    expect(() => assertMobilePdfPair(photo, { ...vector, pdfOutput: photo }, 'photo-document')).toThrow();
  });
  it('keeps strict whole-page mean < 1 and labels all natural-photo pixel differences diagnostic', () => {
    expect(() => assertWorkflowPdfStatistics(statistics(), 'strict-whole-page')).not.toThrow();
    expect(() => assertWorkflowPdfStatistics({ ...statistics(), meanRgbDelta: 1 }, 'strict-whole-page')).toThrow();
    expect(() => assertWorkflowPdfStatistics(statistics('natural-photo-diagnostic'), 'natural-photo-diagnostic')).not.toThrow();
    expect(() => assertWorkflowPdfStatistics(statistics('natural-photo-diagnostic'), 'strict-whole-page')).toThrow();
    expect(() => assertWorkflowPdfStatistics({ ...statistics(), channelAbsoluteDeltaQuantiles: { p50: 0, p90: 10, p95: 2, p99: 12, p100: 255 } }, 'strict-whole-page')).toThrow();
  });
  it('independently binds actual photo placement and normalized JPEG identity to decoded native source', async () => {
    const f = await photoFixture(); await expect(assertPhotoPdfSource(f.evidence, f.inspected, f.bytes, f.normalized)).resolves.toBeUndefined();
  });
  it.each(['source', 'jpeg', 'stream', 'width', 'placement', 'pixels', 'dpi', 'alpha', 'image-count', 'mode', 'quality', 'decode', 'rotate', 'user-unit'] as const)('rejects altered photo %s even with otherwise valid diagnostics', async kind => {
    const f = await photoFixture();
    if (kind === 'source') f.evidence.photoSource!.sourceSha256 = 'f'.repeat(64);
    if (kind === 'jpeg') f.normalized = Buffer.from('another normalized input');
    if (kind === 'stream') f.inspected.images[0].encodedStreamSha256 = 'f'.repeat(64);
    if (kind === 'width') f.inspected.images[0].width++;
    if (kind === 'placement') f.inspected.pages[0].imagePlacements[0].ctm[5]++;
    if (kind === 'pixels') f.inspected.pages[0].imagePlacements[0].pixelToPdfPt[5]++;
    if (kind === 'dpi') f.inspected.pages[0].imagePlacements[0].minimumDpi++;
    if (kind === 'alpha') f.inspected.pages[0].imagePlacements[0].fillAlpha = .5;
    if (kind === 'image-count') f.inspected.images.push({ ...f.inspected.images[0] });
    if (kind === 'mode') f.evidence.mode = 'strict-whole-page';
    if (kind === 'quality') f.evidence.photoSource!.quality = .8 as .9;
    if (kind === 'decode') f.inspected.images[0].decode = [1, 0, 1, 0, 1, 0];
    if (kind === 'rotate') f.inspected.pages[0].rotate = 180;
    if (kind === 'user-unit') f.inspected.pages[0].userUnit = 2;
    await expect(assertPhotoPdfSource(f.evidence, f.inspected, f.bytes, f.normalized)).rejects.toThrow();
  });
  it('requires the original M5 native fixture, strict statistics and exact fixed solid-color samples', async () => {
    const bytes = await exportNativePoster(vectorFixture(), {}), output = { setupFixture: M7_VECTOR_FIXTURE, documentId: 'explicit-fixture-document', formalVersion: 1,
      pdfOutput: { ...statistics(), samples: structuredClone([...M7_VECTOR_SAMPLES]).map(row => ({ ...row, rgba: [...row.rgba] as number[] })) } };
    await expect(assertM7VectorFixture(output, inspection(), bytes, bytes)).resolves.toBeUndefined();
    for (const change of [
      (row: typeof output) => { row.setupFixture = 'replacement fixture'; },
      (row: typeof output) => { row.formalVersion = 0; },
      (row: typeof output) => { row.pdfOutput.meanRgbDelta = 1; },
      (row: typeof output) => { row.pdfOutput.samples[0].rgba[0] = 254; },
      (row: typeof output) => { row.pdfOutput.samples.pop(); },
    ]) { const altered = structuredClone(output); change(altered); await expect(assertM7VectorFixture(altered, inspection(), bytes, bytes)).rejects.toThrow(); }
    const changed = vectorFixture(); changed.pages['page-1'].background = '#ffffff';
    await expect(assertM7VectorFixture(output, inspection(), await exportNativePoster(changed, {}), bytes)).rejects.toThrow();
    await expect(assertM7VectorFixture(output, inspection(), bytes, await exportNativePoster(changed, {}))).rejects.toThrow();
  });
});
