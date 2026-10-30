import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { clonePoster, importNativePoster, type PosterDraftScene } from '../packages/doctype-poster/src/index.ts';
import { inspectImageHeader } from '../packages/doctype-poster/src/image-header.ts';
import { PERFORMANCE_SEED, PERFORMANCE_TARGET, performanceScene } from '../tests/performance/scenes.ts';
import { assertBrowserProvenance, type BrowserProvenance, type LocalTlsRegistration } from './provenance.ts';
import { assertLifecycleEvidence } from './verification-lifecycle.ts';
import { evidenceHash } from './evidence-files.ts';
import type { EvidenceManifest, LifecycleEvidence, ReadArtifact, RunIdentity } from './verification-contract.ts';

export const PERFORMANCE_METHOD = { id: 'poster-input-to-canvas-bitmap', version: 1,
  description: '输入事件时间戳至 RAF 观察到画布位图变化，包含像素回读成本；不是帧率或合成器呈现延迟。' } as const;
export const PERFORMANCE_COUNTS = [100, 500, 2000] as const;
export const PERFORMANCE_GESTURES = ['drag', 'zoom', 'undo'] as const;
export type PerformanceCount = typeof PERFORMANCE_COUNTS[number];
export type PerformanceGesture = typeof PERFORMANCE_GESTURES[number];
export interface PerformanceSample {
  iteration: number; warmup: boolean; gesture: PerformanceGesture;
  inputToCanvasMs: number; handlerToCanvasMs: number; dispatchDelayMs: number;
  animationFrames: number; eventType: string; mouseUpCommandToSettledMs?: number;
}
export interface PerformanceDistribution { samples: number; p50: number; p95: number; maximum: number }
export interface PerformanceScenario {
  count: PerformanceCount; samples: PerformanceSample[];
  exports: Record<string, { milliseconds: number; byteLength: number; sha256: string }>;
  checks: string[]; failure?: string; lifecycle?: LifecycleEvidence;
  failures?: string[];
  distributions?: Record<PerformanceGesture, PerformanceDistribution>;
  sceneSha256?: string;
  coldBlankFonts?: { uniqueDecodedSourceBytes: number; deliveredModules: string[] };
  [key: string]: unknown;
}
export interface PerformanceReport extends RunIdentity {
  status: 'running' | 'complete' | 'failed'; startedAt: string; finishedAt?: string;
  methodology: { id: string; version: number; seed: number; warmups: number; samples: number; viewport: { width: number; height: number }; [key: string]: unknown };
  scenarios: PerformanceScenario[]; artifacts: EvidenceManifest; lifecycle?: LifecycleEvidence;
  provenance?: BrowserProvenance; registration?: LocalTlsRegistration;
  failure?: string; [key: string]: unknown;
}
export interface PerformancePublicResult {
  methodology: typeof PERFORMANCE_METHOD; sampleCount: number; warmups: number; measured: number;
  browser: { name: string; version: string };
  machine: { platform: string; release: string; logicalCpuCount: number; cpuModels: string[]; totalMemoryBytes: number; freeMemoryBytesAtStart: number };
  scenarios: { count: number; gestures: Record<PerformanceGesture, PerformanceDistribution>; limitMs: number | null;
    passed: true; coldBlankFontBytes: number; samples: PerformanceSample[] }[];
}
export function performanceDistribution(values: readonly number[]): PerformanceDistribution {
  assert.equal(values.length, 30, 'Exactly thirty measured samples are required');
  assert(values.every(value => Number.isFinite(value) && value >= 0));
  const sorted = [...values].sort((a, b) => a - b);
  return { samples: sorted.length, p50: sorted[Math.ceil(sorted.length * .5) - 1], p95: sorted[Math.ceil(sorted.length * .95) - 1], maximum: sorted.at(-1)! };
}
export function performanceArtifactPaths(count: number): string[] {
  return [`${count}-input.poster`, ...['before', 'moved', 'restored', 'undo', 'reopened'].map(role => `${count}-${role}.poster`),
    `${count}-output.png`, `${count}-vector.svg`, `${count}-canvas.png`];
}
export function validatePerformanceSamples(scenario: PerformanceScenario): Record<PerformanceGesture, PerformanceDistribution> {
  assert.equal(scenario.samples.length, 105);
  const keys = new Set<string>();
  for (const sample of scenario.samples) {
    assert(PERFORMANCE_GESTURES.includes(sample.gesture));
    assert(Number.isInteger(sample.iteration) && sample.iteration >= 0 && sample.iteration < 35);
    const key = `${sample.gesture}/${sample.iteration}`; assert(!keys.has(key), 'Duplicate performance sample'); keys.add(key);
    assert.equal(sample.warmup, sample.iteration < 5);
    assert.equal(sample.eventType, { drag: 'mousemove', zoom: 'wheel', undo: 'keydown' }[sample.gesture]);
    assert(Number.isSafeInteger(sample.animationFrames) && sample.animationFrames > 0);
    assert(Number.isFinite(sample.inputToCanvasMs) && sample.inputToCanvasMs >= 0);
    assert(Number.isFinite(sample.handlerToCanvasMs) && sample.handlerToCanvasMs >= 0);
    assert(Number.isFinite(sample.dispatchDelayMs) && sample.dispatchDelayMs >= -1);
    assert(Math.abs(sample.inputToCanvasMs - sample.handlerToCanvasMs - sample.dispatchDelayMs) < 1e-6, 'Performance timing components disagree');
    if (sample.gesture === 'drag') assert(Number.isFinite(sample.mouseUpCommandToSettledMs) && sample.mouseUpCommandToSettledMs! >= 0);
    else assert.equal(sample.mouseUpCommandToSettledMs, undefined);
  }
  return Object.fromEntries(PERFORMANCE_GESTURES.map(gesture => {
    for (let iteration = 0; iteration < 35; iteration++) assert(keys.has(`${gesture}/${iteration}`));
    return [gesture, performanceDistribution(scenario.samples.filter(sample => sample.gesture === gesture && !sample.warmup).map(sample => sample.inputToCanvasMs))];
  })) as Record<PerformanceGesture, PerformanceDistribution>;
}

/** Probe every layer in the fixed scene; this is not whole-image pixel equivalence. */
export function assertPerformancePng(bytes: Buffer, moved: PosterDraftScene): void {
  assert.equal(moved.schemaVersion, 4);
  assert.deepEqual(inspectImageHeader(bytes, 'image/png'), { width: 1200, height: 1600 });
  assert.equal(bytes[24], 8); assert([2, 6].includes(bytes[25])); assert.equal(bytes[28], 0);
  const channels = bytes[25] === 6 ? 4 : 3, stride = 1200 * channels, chunks: Buffer[] = [];
  for (let at = 8; at < bytes.length;) { const length = bytes.readUInt32BE(at); if (bytes.toString('ascii', at + 4, at + 8) === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + length)); at += length + 12; }
  const raw = inflateSync(Buffer.concat(chunks), { maxOutputLength: (stride + 1) * 1600 });
  assert.equal(raw.length, (stride + 1) * 1600);
  const pixels = Buffer.alloc(stride * 1600);
  const paeth = (a: number, b: number, c: number) => { const p = a + b - c, x = Math.abs(p - a), y = Math.abs(p - b), z = Math.abs(p - c); return x <= y && x <= z ? a : y <= z ? b : c; };
  for (let y = 0; y < 1600; y++) {
    const filter = raw[y * (stride + 1)]; assert(filter <= 4);
    for (let x = 0; x < stride; x++) {
      const offset = y * stride + x, left = x >= channels ? pixels[offset - channels] : 0,
        above = y ? pixels[offset - stride] : 0, upperLeft = y && x >= channels ? pixels[offset - stride - channels] : 0;
      const predictor = [0, left, above, Math.floor((left + above) / 2), paeth(left, above, upperLeft)][filter];
      pixels[offset] = (raw[y * (stride + 1) + x + 1] + predictor) & 255;
    }
  }
  const pixel = (x: number, y: number) => {
    assert(Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < 1200 && y >= 0 && y < 1600);
    const offset = (y * 1200 + x) * channels;
    if (channels === 4) assert.equal(pixels[offset + 3], 255, `Performance PNG transparency at ${x},${y}`);
    return [...pixels.subarray(offset, offset + 3)];
  };
  const rgb = (fill: unknown) => {
    assert(typeof fill === 'string' && /^#[0-9a-f]{6}$/.test(fill));
    return [1, 3, 5].map(at => parseInt(fill.slice(at, at + 2), 16));
  };
  assert.deepEqual(pixel(10, 10), [255, 255, 255]);
  for (const [id, element] of Object.entries(moved.elements)) {
    assert.deepEqual(element.transform.slice(0, 4), [1, 0, 0, 1]);
    const x = element.transform[4], y = element.transform[5];
    if (element.type === 'shape') {
      assert(element.kind === 'rect' || element.kind === 'ellipse');
      const expected = rgb(element.fill), cx = Math.floor(x + element.width / 2), cy = Math.floor(y + element.height / 2);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        assert.deepEqual(pixel(cx + dx, cy + dy), expected, `Performance PNG shape content: ${id}`);
      }
    } else {
      assert(element.type === 'text' && 'defaultStyle' in element);
      assert.equal(element.text, '节点'); assert.equal(element.defaultStyle.fontSize, 8);
      const expected = rgb(element.defaultStyle.fill);
      // Each 8px glyph has ink within y=1.568..8.92. Check both advances
      // separately so losing either glyph cannot be hidden by its neighbour.
      for (let glyph = 0; glyph < 2; glyph++) {
        let ink = 0; const rows = new Set<number>(), columns = new Set<number>();
        for (let py = Math.floor(y); py < Math.ceil(y + 10); py++) {
          for (let px = Math.floor(x + glyph * 8); px < Math.ceil(x + (glyph + 1) * 8); px++) {
            const actual = pixel(px, py), coverage = (255 - actual[0]) / (255 - expected[0]);
            assert(coverage >= 0 && coverage <= 1 && actual.every((value, channel) => Math.abs(value - (255 + (expected[channel] - 255) * coverage)) <= 3), `Performance PNG text color: ${id}`);
            if (coverage >= .12) { ink++; rows.add(py); columns.add(px); }
          }
        }
        assert(ink >= 8 && rows.size >= 3 && columns.size >= 3, `Performance PNG missing text glyph ${glyph}: ${id}`);
      }
      // The fixed 16px frame has blank space below the 9.6px line. A filled
      // rectangle in the text color is not evidence that the glyphs rendered.
      for (let py = Math.ceil(y + 11); py < Math.floor(y + element.height); py++) {
        for (let px = Math.ceil(x); px < Math.floor(x + 16); px++) {
          assert.deepEqual(pixel(px, py), [255, 255, 255], `Performance PNG text overflow: ${id}`);
        }
      }
    }
  }
}
// Fixed "节点", 8px Noto Sans SC, left/top, lineHeight 1.2. Source:
// packages/view-poster/assets/fonts/NotoSansSC-Regular.subset.otf
// SHA-256 bf470d7c4e60bfa7a68116576d0800261a58a4593e7f2dee7160cf7d85f7fca8.
// The golden content was derived from the bundled text engine, then checked
// against exportSvg in the pure regression. Review layout/serialization changes
// before updating this digest; it deliberately pins this fixture, not all SVGs.
const PERFORMANCE_TEXT_SVG_SHA256 = '61a354a7d530cbf5a6a0e9998979f22494b4dd8bbd83260fdea2cacaec719ccf';
export function assertPerformanceSvg(bytes: Buffer, moved: PosterDraftScene): void {
  const svg = bytes.toString('utf8');
  const xml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
  // This deliberately accepts only the flat deterministic fixture's envelope.
  // Groups hidden in defs or extra clipping/opacity/covering layers must fail.
  const envelope = svg.match(/^<\?xml version="1.0" encoding="UTF-8"\?><svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="1200" height="1600" viewBox="0 0 1200 1600" overflow="hidden"><title>([^<]*)<\/title><metadata>[^<]*<\/metadata><defs><clipPath id="poster:page-clip"><rect width="1200" height="1600"\/><\/clipPath><\/defs><g clip-path="url\(#poster:page-clip\)"><rect width="100%" height="100%" fill="#ffffff"\/>([\s\S]*)<\/g><\/svg>$/);
  assert(envelope, 'Performance SVG page envelope');
  assert.equal(envelope[1], xml(moved.pages[moved.pageOrder[0]].name));
  const groups = [...envelope[2].matchAll(/<g id="([^"]+)" transform="matrix\(([^)]+)\)" opacity="1"><title>([^<]*)<\/title>([\s\S]*?)<\/g>/g)];
  assert.equal(groups.map(match => match[0]).join(''), envelope[2], 'Performance SVG unexpected group content');
  assert.deepEqual(groups.map(match => match[1]), moved.pages[moved.pageOrder[0]].childIds, 'Performance SVG missing or reordered layers');
  assert.equal(groups.length, Object.keys(moved.elements).length);
  for (const match of groups) {
    const id = match[1], element = moved.elements[id], matrix = match[2].split(' ').map(Number), expected = element.transform;
    assert.equal(matrix.length, 6); matrix.forEach((value, index) => assert(Number.isFinite(value) && Math.abs(value - expected[index]) <= 0.000001));
    assert.equal(match[3], xml(element.name));
    const content = match[4]; assert(content.length > 0, `Performance SVG empty layer: ${id}`);
    if (element.type === 'shape') {
      const { width, height } = element;
      assert(element.kind === 'rect' || element.kind === 'ellipse');
      assert.equal(element.stroke, 'transparent'); assert.equal(element.strokeWidth, 0); assert.equal(element.cornerRadius, 0);
      const attrs = `fill="${element.fill}" stroke="none" stroke-width="0"`;
      const expectedContent = element.kind === 'rect'
        ? `<rect width="${width}" height="${height}" rx="0" ${attrs}/>`
        : `<ellipse cx="${width / 2}" cy="${height / 2}" rx="${width / 2}" ry="${height / 2}" ${attrs}/>`;
      assert.equal(content, expectedContent, `Performance SVG shape content: ${id}`);
    } else {
      assert(element.type === 'text' && 'defaultStyle' in element);
      assert.equal(element.text, '节点'); assert.equal(element.defaultStyle.fontSize, 8);
      assert.equal(evidenceHash(Buffer.from(content)), PERFORMANCE_TEXT_SVG_SHA256, `Performance SVG text outlines: ${id} (fixed 节点 / Noto Sans SC 8px; review layout or serialization changes)`);
    }
  }
}
export async function validatePerformanceEvidence(report: PerformanceReport, expected: RunIdentity, read: ReadArtifact): Promise<PerformancePublicResult> {
  assert.equal(report.status, 'complete'); assert.equal(report.failure, undefined);
  assert.deepEqual(report.failures, []);
  for (const key of ['runId', 'source', 'environment', 'build'] as const) assert.deepEqual(report[key], expected[key]);
  assert(Date.parse(report.finishedAt ?? '') >= Date.parse(report.startedAt));
  assert.equal(report.methodology.id, PERFORMANCE_METHOD.id); assert.equal(report.methodology.version, PERFORMANCE_METHOD.version);
  assert.equal(report.methodology.seed, PERFORMANCE_SEED); assert.equal(report.methodology.warmups, 5); assert.equal(report.methodology.samples, 30);
  assert.deepEqual(report.methodology.viewport, { width: 1800, height: 1200 });
  assertLifecycleEvidence(report.lifecycle, ['performance-stack', 'performance-browser']);
  assert(report.provenance && report.registration); assertBrowserProvenance(expected.environment, report.provenance, undefined, report.registration);
  assert.equal(report.provenance.browser.name, 'chromium');
  const machine = report.machine as { platform: string; release: string; cpus: { model: string; nominalMHz: number }[]; totalMemoryBytes: number; freeMemoryBytesAtStart: number };
  assert(machine && typeof machine.platform === 'string' && typeof machine.release === 'string');
  assert.equal(machine.platform, expected.environment.runtime.platform);
  assert(Array.isArray(machine.cpus) && machine.cpus.length > 0);
  assert(machine.cpus.every(cpu => typeof cpu.model === 'string' && cpu.model.length > 0 && Number.isFinite(cpu.nominalMHz) && cpu.nominalMHz >= 0));
  assert(Number.isSafeInteger(machine.totalMemoryBytes) && machine.totalMemoryBytes > 0);
  assert(Number.isSafeInteger(machine.freeMemoryBytesAtStart) && machine.freeMemoryBytesAtStart >= 0 && machine.freeMemoryBytesAtStart <= machine.totalMemoryBytes);
  assert.deepEqual(report.scenarios.map(scenario => scenario.count), [...PERFORMANCE_COUNTS]);
  const expectedPaths = PERFORMANCE_COUNTS.flatMap(performanceArtifactPaths);
  assert.deepEqual(Object.keys(report.artifacts).sort(), expectedPaths.sort());
  const bound = async (path: string) => {
    const bytes = await read(path), identity = report.artifacts[path];
    assert(identity); assert.equal(bytes.length, identity.bytes); assert.equal(evidenceHash(bytes), identity.sha256); return bytes;
  };
  const scenarios: PerformancePublicResult['scenarios'] = [];
  for (const scenario of report.scenarios) {
    assert.equal(scenario.failure, undefined); assert.deepEqual(scenario.failures, []); assertLifecycleEvidence(scenario.lifecycle, ['performance-context']);
    const gestures = validatePerformanceSamples(scenario); assert.deepEqual(scenario.distributions, gestures);
    const limitMs = scenario.count === 2000 ? null : scenario.count === 100 ? 50 : 100;
    if (limitMs !== null) for (const gesture of PERFORMANCE_GESTURES) assert(gestures[gesture].p95 < limitMs, `${scenario.count} ${gesture} exceeded its p95 target`);
    assert.equal(scenario.coldBlankFonts?.uniqueDecodedSourceBytes, 0); assert.deepEqual(scenario.coldBlankFonts?.deliveredModules, []);
    const inputBytes = await bound(`${scenario.count}-input.poster`), input = await importNativePoster(inputBytes);
    assert.equal(scenario.sceneSha256, evidenceHash(inputBytes)); assert.deepEqual(input.scene, performanceScene(scenario.count));
    const expectedMoved = clonePoster(input.scene); expectedMoved.elements[PERFORMANCE_TARGET.id].transform[4] += 32;
    let moved: Awaited<ReturnType<typeof importNativePoster>> | undefined;
    assert.deepEqual(Object.keys(scenario.exports).sort(), ['before', 'moved', 'restored', 'undo', 'reopened', 'output', 'vector'].sort());
    for (const role of ['before', 'moved', 'restored', 'undo', 'reopened', 'output', 'vector']) {
      const extension = role === 'output' ? 'png' : role === 'vector' ? 'svg' : 'poster';
      const bytes = await bound(`${scenario.count}-${role}.${extension}`), record = scenario.exports[role];
      assert(Number.isFinite(record.milliseconds) && record.milliseconds >= 0); assert.equal(record.byteLength, bytes.length); assert.equal(record.sha256, evidenceHash(bytes));
      if (extension === 'poster') {
        const native = await importNativePoster(bytes); assert.deepEqual(native.assets, input.assets);
        if (role === 'before' || role === 'undo') assert.deepEqual(native.scene, input.scene);
        else if (role === 'moved') {
          moved = native; const normalized = clonePoster(native.scene), transform = normalized.elements[PERFORMANCE_TARGET.id].transform;
          transform.forEach((value, index) => assert(Math.abs(value - expectedMoved.elements[PERFORMANCE_TARGET.id].transform[index]) < 1e-7));
          normalized.elements[PERFORMANCE_TARGET.id].transform = expectedMoved.elements[PERFORMANCE_TARGET.id].transform;
          assert.deepEqual(normalized, expectedMoved);
        } else { assert(moved); assert.deepEqual(native.scene, moved.scene); }
      } else if (extension === 'png') { assert(moved); assertPerformancePng(bytes, moved.scene); }
      else { assert(moved); assertPerformanceSvg(bytes, moved.scene); }
    }
    inspectImageHeader(await bound(`${scenario.count}-canvas.png`), 'image/png');
    scenarios.push({ count: scenario.count, gestures, limitMs, passed: true, coldBlankFontBytes: 0,
      samples: scenario.samples.map(({ iteration, warmup, gesture, inputToCanvasMs, handlerToCanvasMs, dispatchDelayMs, animationFrames, eventType, mouseUpCommandToSettledMs }) =>
        ({ iteration, warmup, gesture, inputToCanvasMs, handlerToCanvasMs, dispatchDelayMs, animationFrames, eventType, ...(mouseUpCommandToSettledMs === undefined ? {} : { mouseUpCommandToSettledMs }) })) });
  }
  return { methodology: PERFORMANCE_METHOD, sampleCount: 315, warmups: 45, measured: 270, browser: { ...report.provenance.browser },
    machine: { platform: machine.platform, release: machine.release, logicalCpuCount: machine.cpus.length,
      cpuModels: [...new Set(machine.cpus.map(cpu => cpu.model))], totalMemoryBytes: machine.totalMemoryBytes, freeMemoryBytesAtStart: machine.freeMemoryBytesAtStart }, scenarios };
}
