import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { effectivePageSize, importNativePoster } from '@unidocs/doctype-poster';
import type { PdfInspection } from '../tests/pdf/runtime.ts';
import { vectorFixture } from '../tests/e2e/m5-print-export-e2e.ts';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const M7_VECTOR_FIXTURE = 'unchanged M5 vectorFixture: 320x240 background, rectangle, ellipse and outlined text';
export const M7_VECTOR_SAMPLES = [
  { label: 'background', x: 5, y: 5, rgba: [255, 242, 214, 255] },
  { label: 'red rectangle', x: 50, y: 60, rgba: [224, 64, 48, 255] },
  { label: 'blue ellipse', x: 230, y: 70, rgba: [32, 64, 208, 255] },
] as const;
export interface PhotoPdfSource {
  native: string; elementId: string; assetId: string; sourceSha256: string;
  normalizedJpeg: string; normalizedSha256: string;
  encoder: 'HTMLImageElement / sRGB Canvas.toBlob'; mimeType: 'image/jpeg'; quality: 0.9;
}
export interface WorkflowPdfEvidence {
  mode: 'strict-whole-page' | 'natural-photo-diagnostic';
  pdf: string; png: string; inspection: string; rendering: string; dpi: 96;
  width: number; height: number; meanRgbDelta: number;
  channelAbsoluteDeltaQuantiles: { p50: number; p90: number; p95: number; p99: number; p100: number };
  verticalThirdMeanRgbDelta: number[];
  samples: { label: string; x: number; y: number; rgba: number[] }[];
  photoSource?: PhotoPdfSource;
}
export function assertWorkflowPdfStatistics(evidence: WorkflowPdfEvidence, mode: WorkflowPdfEvidence['mode']): void {
  assert(evidence); assert.equal(evidence.mode, mode); assert.equal(evidence.dpi, 96);
  assert(Number.isSafeInteger(evidence.width) && evidence.width > 0 && Number.isSafeInteger(evidence.height) && evidence.height > 0);
  assert(Number.isFinite(evidence.meanRgbDelta) && evidence.meanRgbDelta >= 0 && evidence.meanRgbDelta <= 255);
  if (mode === 'strict-whole-page') { assert(evidence.meanRgbDelta < 1, 'Strict whole-page PDF oracle remains mean RGB delta < 1'); assert.equal(evidence.photoSource, undefined); }
  const quantiles = evidence.channelAbsoluteDeltaQuantiles;
  assert.deepEqual(Object.keys(quantiles), ['p50', 'p90', 'p95', 'p99', 'p100']);
  const values = Object.values(quantiles);
  values.forEach((value, i) => { assert(Number.isSafeInteger(value) && value >= 0 && value <= 255); if (i) assert(value >= values[i - 1]); });
  assert.equal(evidence.verticalThirdMeanRgbDelta.length, 3);
  assert(evidence.verticalThirdMeanRgbDelta.every(value => Number.isFinite(value) && value >= 0 && value <= 255));
}
export function assertMobilePdfPair(photo: WorkflowPdfEvidence, vector: { documentId: string; pdfOutput: WorkflowPdfEvidence } | undefined, documentId: string): void {
  assertWorkflowPdfStatistics(photo, 'natural-photo-diagnostic');
  assert(vector, 'Every mobile slot must retain the unchanged strict M5 vector oracle');
  assert.notEqual(vector.documentId, documentId, 'The fixture must use a separate actual Host document');
  assertWorkflowPdfStatistics(vector.pdfOutput, 'strict-whole-page');
}
/** This deliberately narrow natural-photo contract is derived from the native
 * source, never from PDF placement values or a diff-selected image region. */
export async function assertPhotoPdfSource(evidence: WorkflowPdfEvidence, inspection: PdfInspection, nativeBytes: Uint8Array, normalizedJpeg: Uint8Array): Promise<void> {
  assertWorkflowPdfStatistics(evidence, 'natural-photo-diagnostic');
  const proof = evidence.photoSource; assert(proof);
  assert.equal(proof.encoder, 'HTMLImageElement / sRGB Canvas.toBlob'); assert.equal(proof.mimeType, 'image/jpeg'); assert.equal(proof.quality, .9);
  const native = await importNativePoster(nativeBytes), scene = native.scene;
  assert.equal(scene.schemaVersion, 4); assert.equal(scene.pageOrder.length, 1);
  const pageId = scene.pageOrder[0], size = effectivePageSize(scene, pageId);
  assert.deepEqual(size, { width: evidence.width, height: evidence.height });
  const images = Object.entries(scene.elements).filter(([, element]) => element.type === 'image'); assert.equal(images.length, 1);
  const [id, element] = images[0]; assert(element.type === 'image'); assert.equal(proof.elementId, id); assert.equal(proof.assetId, element.assetId);
  assert(scene.pages[pageId].childIds.includes(id), 'Photo must be an ungrouped page child');
  assert.equal(element.hidden, false); assert.equal(element.opacity, 1); assert.equal(element.blendMode, 'normal');
  assert.equal(element.fit, 'cover'); assert.equal(element.mask ?? 'rect', 'rect'); assert.deepEqual(element.transform, [1, 0, 0, 1, 0, 0]);
  assert.equal(element.width, size.width); assert.equal(element.height, size.height);
  assert.equal(element.shadow, undefined); assert.equal(element.adjustments, undefined); assert(element.assetId);
  const asset = scene.assets[element.assetId], bytes = native.assets[element.assetId]; assert(asset && bytes);
  assert.equal(asset.byteLength, bytes.length); assert.equal(proof.sourceSha256, hash(bytes));
  assert.equal(proof.normalizedSha256, hash(normalizedJpeg));
  assert.equal(inspection.images.length, 1); assert.equal(inspection.pages.length, 1);
  assert.equal(inspection.pages[0].rotate, 0); assert.equal(inspection.pages[0].userUnit, 1);
  const image = inspection.images[0]; assert.equal(image.width, asset.width); assert.equal(image.height, asset.height);
  assert.deepEqual(image.filters, ['/DCTDecode']); assert.equal(image.colorSpace, '/DeviceRGB'); assert.equal(image.bitsPerComponent, 8);
  assert.deepEqual(image.decode, [0, 1, 0, 1, 0, 1]);
  assert.equal(image.interpolate, true); assert.equal(image.softMask, null); assert.equal(image.fullyDecoded, true);
  assert.equal(image.encodedStreamSha256, hash(normalizedJpeg), 'Actual PDF JPEG must equal independently normalized native source bytes');
  assert.equal(inspection.counts.fontResources, 0); assert(inspection.counts.pathPaints > 0);
  const placements = inspection.pages[0].imagePlacements; assert.equal(placements.length, 1);
  const placement = placements[0]; assert.equal(placement.image, image.object); assert.equal(placement.fillAlpha, 1); assert.equal(placement.blend, '/Normal'); assert.equal(placement.softMask, null);
  const crop = element.crop, sx = element.width / (crop.width * asset.width), sy = element.height / (crop.height * asset.height);
  const tx = -crop.x * asset.width * sx, ty = -crop.y * asset.height * sy;
  const expectedCtm = [sx * asset.width * .75, 0, 0, sy * asset.height * .75, tx * .75, (size.height - ty - sy * asset.height) * .75];
  const expectedPixels = [sx * .75, 0, 0, -sy * .75, tx * .75, (size.height - ty) * .75];
  const near = (actual: number[], expected: number[]) => { assert.equal(actual.length, expected.length); actual.forEach((value, i) => assert(Math.abs(value - expected[i]) <= 1e-4, `PDF photo geometry differs from native source at ${i}`)); };
  near(placement.ctm, expectedCtm); near(placement.pixelToPdfPt, expectedPixels);
  assert(Math.abs(placement.minimumDpi - 96 / Math.max(sx, sy)) <= 1e-4);
}
export async function assertM7VectorFixture(evidence: { setupFixture: string; documentId: string; formalVersion: number; pdfOutput: WorkflowPdfEvidence }, inspection: PdfInspection, inputBytes: Uint8Array, outputBytes: Uint8Array): Promise<void> {
  assert.equal(evidence.setupFixture, M7_VECTOR_FIXTURE); assert.equal(typeof evidence.documentId, 'string'); assert(evidence.documentId.length > 0); assert.equal(evidence.formalVersion, 1);
  assertWorkflowPdfStatistics(evidence.pdfOutput, 'strict-whole-page'); assert.equal(evidence.pdfOutput.width, 320); assert.equal(evidence.pdfOutput.height, 240);
  const input = await importNativePoster(inputBytes), output = await importNativePoster(outputBytes);
  assert.deepEqual(input.scene, vectorFixture(), 'M7 must use the unchanged M5 vector fixture'); assert.deepEqual(input.assets, {});
  assert.deepEqual(output, input, 'Real Host save/reopen/export must preserve the fixture');
  assert.equal(inspection.counts.imageResources, 0); assert.equal(inspection.counts.fontResources, 0); assert(inspection.counts.pathPaints >= 3);
  assert.deepEqual(inspection.pages[0].boxesPt.MediaBox, [0, 0, 240, 180]);
  assert.deepEqual(evidence.pdfOutput.samples, M7_VECTOR_SAMPLES);
}
