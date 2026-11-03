import { describe, expect, it } from 'vitest';
import { unzlibSync } from 'fflate';
import type { OutlineCommand } from '@unidocs/doctype-poster';
import { createPdfWorkBudget, PdfCapacityError, PDF_WORK_BYTES } from '../../packages/view-poster/src/pdf-budget.js';
import {
  createPdfWriter, DEFAULT_PDF_WRITER_LIMITS, type PdfPageSpec, type PdfPageWriter,
  type PdfGraphics, type PdfWriterLimits,
} from '../../packages/view-poster/src/pdf-writer.js';

const SPEC: PdfPageSpec = {
  mediaBoxPt: { x: 0, y: 0, width: 240, height: 160 },
  cropBoxPt: { x: 0, y: 0, width: 240, height: 160 },
  trimBoxPt: { x: 20, y: 20, width: 200, height: 120 },
  bleedBoxPt: { x: 10, y: 10, width: 220, height: 140 },
};
const RECT: OutlineCommand[] = [
  { type: 'M', values: [0, 0] }, { type: 'L', values: [100, 0] },
  { type: 'L', values: [100, 60] }, { type: 'L', values: [0, 60] }, { type: 'Z', values: [] },
];
const FILL = { kind: 'solid' as const, rgb: [0.2, 0.4, 0.8] as const, alpha: 1 };
const STROKE = { color: [1, 0, 0] as const, alpha: 0.5, width: 4, cap: 'round' as const, join: 'miter' as const, miterLimit: 2 };
const PATH = { fill: FILL, fillRule: 'nonzero' as const, order: 'fill-stroke' as const };
const setup = (overrides: Partial<PdfWriterLimits> = {}, yieldTask: () => Promise<void> = async () => {}) => {
  const budget = createPdfWorkBudget();
  return { budget, writer: createPdfWriter({ ...DEFAULT_PDF_WRITER_LIMITS, ...overrides }, budget, yieldTask) };
};

// Small independent structural reader: use the actual xref offsets and /Length,
// not regex-delimited binary streams. External pypdf/Poppler validation is separate.
function parse(bytes: Uint8Array) {
  const source = Buffer.from(bytes).toString('latin1');
  expect(source.startsWith('%PDF-1.4\n%')).toBe(true);
  const xrefOffset = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(source)?.[1]);
  expect(source.slice(xrefOffset, xrefOffset + 5)).toBe('xref\n');
  const lines = source.slice(xrefOffset).split('\n'), count = Number(lines[1].split(' ')[1]);
  expect(lines[2]).toBe('0000000000 65535 f ');
  const entries = Array.from({ length: count - 1 }, (_, index) => {
    expect(lines[index + 3]).toMatch(/^\d{10} 00000 n $/);
    const id = index + 1, start = Number(lines[index + 3].slice(0, 10));
    expect(source.slice(start).startsWith(`${id} 0 obj\n`)).toBe(true);
    return { id, start };
  }).sort((a, b) => a.start - b.start);
  const objects = entries.map((entry, index) => {
    const text = source.slice(entry.start, entries[index + 1]?.start ?? xrefOffset);
    const marker = text.indexOf('\nstream\n'), length = marker < 0 ? 0 : Number(/\/Length (\d+)/.exec(text)?.[1]);
    const dataStart = entry.start + marker + 8;
    const raw = marker < 0 ? undefined : bytes.slice(dataStart, dataStart + length);
    if (marker >= 0) expect(source.slice(dataStart + length, dataStart + length + 18)).toBe('\nendstream\nendobj\n');
    return { id: entry.id, text, dictionary: marker < 0 ? text : text.slice(0, marker), raw,
      decoded: raw && /\/FlateDecode/.test(text.slice(0, marker)) ? unzlibSync(raw) : undefined };
  });
  return { source, objects, contents: objects.filter(object => object.decoded && !/\/Subtype \/Image|\/Subtype \/Form/.test(object.dictionary)).map(object => Buffer.from(object.decoded!).toString()).join('') };
}
async function simplePage(page: PdfPageWriter) { await page.path(RECT, PATH); page.end(); }

describe('M5 bounded PDF writer', () => {
  it('writes vector paths, exact Q-to-C conversion, even-odd clipping, page boxes and a valid xref', async () => {
    const { writer, budget } = setup(), page = writer.beginPage(SPEC);
    page.save(); page.transform([1, 0, 0, -1, 20, 140]);
    await page.clip(RECT, 'evenodd');
    await page.path([
      { type: 'M', values: [0, 0] }, { type: 'Q', values: [3, 6, 9, 0] },
      { type: 'C', values: [10, -1, 11, -1, 12, 0] }, { type: 'Z', values: [] },
    ], { ...PATH, fillRule: 'evenodd' });
    page.restore(); page.end();
    const exact = writer.finishedByteLength(), file = writer.finish();
    expect(file.bytes.length).toBe(exact);
    const pdf = parse(file.bytes);
    expect(pdf.source).toContain('/MediaBox [0 0 240 160] /CropBox [0 0 240 160] /TrimBox [20 20 220 140] /BleedBox [10 10 230 150]');
    expect(pdf.source).toContain('/Group << /S /Transparency /I true /K false /CS /DeviceRGB >>');
    expect(pdf.contents).toContain('2 4 5 4 9 0 c\n10 -1 11 -1 12 0 c\nh\nf*\n');
    expect(pdf.contents).toContain('W* n\n');
    expect(pdf.source).not.toContain('/Subtype /Image');
    expect(budget.usedBytes).toBe(file.bytes.length);
    file.release(); file.release(); expect(budget.usedBytes).toBe(0);
    expect(() => file.bytes).toThrow(/释放/);
  });

  it('keeps fill/stroke as separate ordered paints and buffers only explicitly requested source graphics', async () => {
    const { writer, budget } = setup(), page = writer.beginPage(SPEC);
    page.useState({ opacity: 0.5, blend: 'normal' });
    await page.path(RECT, PATH); await page.path(RECT, PATH);
    const form = page.beginComposite({ x: -5, y: -5, width: 110, height: 70 });
    await form.path(RECT, { ...PATH, stroke: STROKE, order: 'stroke-fill' });
    page.endComposite(form, { opacity: 0.5, blend: 'multiply' });
    page.end(); const file = writer.finish(), pdf = parse(file.bytes);
    const forms = pdf.objects.filter(object => /\/Subtype \/Form/.test(object.dictionary));
    expect(forms).toHaveLength(1);
    expect(forms[0].dictionary).toContain('/BBox [-5 -5 105 65]');
    const operations = Buffer.from(forms[0].decoded!).toString();
    expect(operations.indexOf('\nS\n')).toBeLessThan(operations.indexOf('\nf\n'));
    expect(operations.match(/0 0 m/g)).toHaveLength(2);
    expect(operations).not.toMatch(/\nB\*?\n/);
    expect(pdf.contents.match(/ Do\n/g)).toHaveLength(1);
    expect(pdf.contents.match(/\nf\n/g)).toHaveLength(2);
    expect(pdf.source).toContain('/ca 0.5 /CA 0.5 /BM /Multiply /SMask /None /AIS false');
    file.release(); expect(budget.usedBytes).toBe(0);
  });

  it('preserves intrinsic alpha and resets state before later images', async () => {
    const { writer } = setup(), page = writer.beginPage(SPEC);
    page.useState({ opacity: 0.8, blend: 'screen' });
    await page.path(RECT, { ...PATH, fill: { ...FILL, alpha: 0.25 }, stroke: { ...STROKE, alpha: 0.5 } });
    const image = page.addRgbImage({ width: 1, height: 1, rgb: Uint8Array.of(255, 0, 0) });
    page.image(image, [1, 0, 0, 1, 0, 0]); page.end();
    const file = writer.finish(), pdf = parse(file.bytes);
    expect(pdf.source).toContain('/ca 0.2 /CA 0.2 /BM /Screen');
    expect(pdf.source).toContain('/ca 0.4 /CA 0.4 /BM /Screen');
    const state = pdf.objects.find(object => object.dictionary.includes('/ca 0.8 /CA 0.8 /BM /Screen'))!;
    const resource = new RegExp('/(R\\d+) ' + state.id + ' 0 R').exec(pdf.source)![1];
    expect(pdf.contents).toMatch(new RegExp(`q\\n/${resource} gs\\n1 0 0 1 0 0 cm`));
    file.release();
  });

  it('writes axial/radial shadings with equal-color endpoint extension and stitching functions', async () => {
    const { writer } = setup(), page = writer.beginPage(SPEC);
    const stops = [{ offset: 0.2, rgb: [1, 0, 0] as const }, { offset: 0.8, rgb: [0, 0, 1] as const }];
    const axial = page.addShading({ kind: 'linear', from: [0, 0], to: [100, 0], stops });
    const radial = page.addShading({ kind: 'radial', center: [50, 30], radius: 25, stops });
    await page.path(RECT, { ...PATH, fill: { kind: 'shading', resource: axial } });
    await page.path(RECT, { ...PATH, fill: { kind: 'shading', resource: radial }, fillRule: 'evenodd' });
    page.end(); const file = writer.finish(), pdf = parse(file.bytes);
    expect(pdf.source).toContain('/FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [1 0 0]');
    expect(pdf.source).toContain('/FunctionType 2 /Domain [0 1] /C0 [0 0 1] /C1 [0 0 1]');
    expect(pdf.source).toContain('/Bounds [0.2 0.8] /Encode [0 1 0 1 0 1]');
    expect(pdf.source).toContain('/ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0]');
    expect(pdf.source).toContain('/ShadingType 3 /ColorSpace /DeviceRGB /Coords [50 30 0 50 30 25]');
    expect(pdf.contents).toContain('W* n\n'); expect(pdf.contents.match(/ sh\n/g)).toHaveLength(2);
    file.release();
  });

  it('embeds exact unassociated RGB and Gray alpha channels without retaining caller arrays', () => {
    const { writer, budget } = setup(), page = writer.beginPage(SPEC);
    const pixels = Uint8Array.of(255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0), alpha = Uint8Array.of(255, 128, 0, 64);
    const image = page.addRgbImage({ width: 2, height: 2, rgb: pixels, alpha });
    pixels.fill(99); alpha.fill(99);
    page.image(image, [20, 0, 0, -20, 10, 30]); page.end(); const file = writer.finish(), pdf = parse(file.bytes);
    const images = pdf.objects.filter(object => /\/Subtype \/Image/.test(object.dictionary));
    expect(images).toHaveLength(2);
    const gray = images.find(object => /\/DeviceGray/.test(object.dictionary))!;
    const color = images.find(object => /\/DeviceRGB/.test(object.dictionary))!;
    expect([...gray.decoded!]).toEqual([255, 128, 0, 64]);
    expect([...color.decoded!]).toEqual([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]);
    expect(color.dictionary).toContain(`/SMask ${gray.id} 0 R`);
    expect(color.dictionary).toContain('/Interpolate false'); expect(color.dictionary).not.toContain('/Matte');
    expect(gray.dictionary).toContain('/Interpolate false');
    expect(gray.dictionary).not.toContain('/SMask');
    expect(pdf.contents).toContain('20 0 0 -20 10 30 cm');
    file.release(); expect(budget.usedBytes).toBe(0);
  });

  it('uses the same explicit interpolation for color and its alpha mask', () => {
    const { writer, budget } = setup(), page = writer.beginPage(SPEC);
    const image = page.addRgbImage({ width: 1, height: 1, rgb: Uint8Array.of(12, 34, 56), alpha: Uint8Array.of(123), interpolate: true });
    page.image(image, [2, 0, 0, 2, 0, 0]); page.end(); const file = writer.finish();
    const images = parse(file.bytes).objects.filter(object => /\/Subtype \/Image/.test(object.dictionary));
    expect(images).toHaveLength(2); expect(images.every(object => object.dictionary.includes('/Interpolate true'))).toBe(true);
    file.release(); expect(budget.usedBytes).toBe(0);
  });

  it('streams continuous RGB and alpha from the same bounded row batches', async () => {
    const { writer, budget } = setup(), page = writer.beginPage(SPEC);
    const width = 4096, height = 11, requested: number[][] = [], released: number[] = [];
    const resource = await page.addRgbImageRows({ width, height, alpha: true, interpolate: true, async readRows(row, count) {
      requested.push([row, count]);
      const rgb = new Uint8Array(width * count * 3), alpha = new Uint8Array(width * count);
      for (let pixel = 0; pixel < width * count; pixel++) { rgb[pixel * 3] = (row * width + pixel) % 251; alpha[pixel] = (row * width + pixel) % 253; }
      return { rgb, alpha, release() { released.push(row); rgb.fill(0); alpha.fill(0); } };
    } });
    page.image(resource, [100, 0, 0, -50, 0, 50]); page.end(); const file = writer.finish();
    const images = parse(file.bytes).objects.filter(object => /\/Subtype \/Image/.test(object.dictionary));
    expect(requested).toEqual([[0, 5], [5, 5], [10, 1]]); expect(released).toEqual([0, 5, 10]);
    expect(images).toHaveLength(2);
    const color = images.find(object => object.dictionary.includes('/DeviceRGB'))!.decoded!, alpha = images.find(object => object.dictionary.includes('/DeviceGray'))!.decoded!;
    expect(color.length).toBe(width * height * 3); expect(alpha.length).toBe(width * height);
    for (let pixel = 0; pixel < width * height; pixel++) { expect(color[pixel * 3]).toBe(pixel % 251); expect(alpha[pixel]).toBe(pixel % 253); }
    file.release(); expect(budget.usedBytes).toBe(0);
  });

  it.each(['dimensions', 'channels', 'read', 'cancel'] as const)('releases row compressors and input on %s failure', async failure => {
    let yields = 0, reads = 0, releases = 0;
    const { writer, budget } = setup({}, async () => { if (failure === 'cancel' && ++yields === 2) throw new Error('row cancelled'); });
    const start = writer.checkpoint(), page = writer.beginPage(SPEC);
    await expect(page.addRgbImageRows({ width: failure === 'dimensions' ? 16385 : 4096, height: 11, alpha: true, async readRows(_row, count) {
      reads++; if (failure === 'read') throw new Error('row read failed');
      return { rgb: new Uint8Array(4096 * count * 3), alpha: new Uint8Array(failure === 'channels' ? 1 : 4096 * count), release() { releases++; } };
    } })).rejects.toThrow();
    expect(reads).toBe(failure === 'dimensions' ? 0 : 1); expect(releases).toBe(failure === 'dimensions' || failure === 'read' ? 0 : 1);
    writer.rollback(start); writer.dispose(); expect(budget.usedBytes).toBe(0);
  });

  it.each([[16384, 2], [2, 16384]])('streams a %i by %i region in complete rows below 64 KiB', async (width, height) => {
    const { writer, budget } = setup(), page = writer.beginPage(SPEC);
    let reads = 0, releases = 0, nextRow = 0;
    const image = await page.addRgbImageRows({ width, height, alpha: false, async readRows(row, count) {
      expect(row).toBe(nextRow); nextRow += count; reads++;
      const rgb = new Uint8Array(width * count * 3); expect(rgb.length).toBeLessThanOrEqual(64 * 1024);
      for (let pixel = 0; pixel < width * count; pixel++) rgb[pixel * 3] = (row * width + pixel) % 251;
      return { rgb, release() { releases++; rgb.fill(0); } };
    } });
    page.image(image, [100, 0, 0, 100, 0, 0]); page.end(); const file = writer.finish();
    const output = parse(file.bytes).objects.find(object => object.dictionary.includes('/Subtype /Image'))!;
    expect(output.dictionary).toContain(`/Width ${width} /Height ${height}`);
    expect(output.decoded).toHaveLength(width * height * 3);
    expect(output.decoded![0]).toBe(0); expect(output.decoded![(width * height - 1) * 3]).toBe((width * height - 1) % 251);
    expect(nextRow).toBe(height); expect(reads).toBeGreaterThan(1); expect(releases).toBe(reads);
    file.release(); expect(budget.usedBytes).toBe(0);
  });

  it.each([[16385, 1], [1, 16385], [4000, 4001], [0, 1], [1.5, 1]])('rejects invalid streamed dimensions %i by %i before row or codec allocation', async (width, height) => {
    const { writer, budget } = setup(), page = writer.beginPage(SPEC), peak = budget.peakBytes;
    let reads = 0;
    await expect(page.addRgbImageRows({ width, height, alpha: false, async readRows() {
      reads++; throw new Error('row reader must not run');
    } })).rejects.toThrow('PDF 图像尺寸超出范围');
    expect(reads).toBe(0); expect(budget.peakBytes).toBe(peak);
    writer.dispose(); expect(budget.usedBytes).toBe(0);
  });

  it('admits exactly 16 million streamed pixels and keeps nonstreamed image limits at 4096', async () => {
    const { writer, budget } = setup(); let page = writer.beginPage(SPEC), reads = 0;
    await expect(page.addRgbImageRows({ width: 4000, height: 4000, alpha: false, async readRows(row, count) {
      reads++; expect([row, count]).toEqual([0, 5]); throw new Error('boundary accepted');
    } })).rejects.toThrow('boundary accepted');
    expect(reads).toBe(1); writer.dispose(); expect(budget.usedBytes).toBe(0);
    for (const kind of ['rgb', 'jpeg'] as const) {
      const next = setup(); page = next.writer.beginPage(SPEC);
      expect(() => kind === 'rgb'
        ? page.addRgbImage({ width: 4097, height: 1, rgb: new Uint8Array(0) })
        : page.addJpeg({ width: 4097, height: 1, rgbJpeg: new Uint8Array(0) })).toThrow('PDF 图像尺寸超出范围');
      next.writer.dispose(); expect(next.budget.usedBytes).toBe(0);
    }
  });

  it('allows row resources inside an active Form and rejects concurrent graphics mutations', async () => {
    const { writer, budget } = setup(), checkpoint = writer.checkpoint(), page = writer.beginPage(SPEC);
    const form = page.beginComposite({ x: 0, y: 0, width: 10, height: 10 });
    let provide: (() => void) | undefined, requested: (() => void) | undefined, releases = 0;
    const ready = new Promise<void>(resolve => { requested = resolve; });
    const resource = page.addRgbImageRows({ width: 1, height: 1, alpha: false, readRows: () => new Promise(resolve => {
      provide = () => resolve({ rgb: Uint8Array.of(10, 20, 30), release() { releases++; } }); requested!();
    }) });
    await ready; expect(() => form.save()).toThrow(/作用域/); expect(() => writer.rollback(checkpoint)).toThrow(/未结束/);
    provide!(); form.image(await resource, [10, 0, 0, 10, 0, 0]); page.endComposite(form, { opacity: .7, blend: 'normal' }); page.end();
    const file = writer.finish(), pdf = parse(file.bytes);
    expect(pdf.objects.filter(object => object.dictionary.includes('/Subtype /Image'))).toHaveLength(1);
    expect(pdf.objects.find(object => object.dictionary.includes('/Subtype /Form'))!.dictionary).toMatch(/\/XObject << \/R\d+ \d+ 0 R/);
    expect(releases).toBe(1); file.release(); expect(budget.usedBytes).toBe(0);
  });

  it('splits bounded page streams but keeps a large isolated Form in one valid zlib stream', async () => {
    const { writer, budget } = setup({ maxOpenStreamBytes: 127 }), page = writer.beginPage(SPEC);
    const commands: OutlineCommand[] = [{ type: 'M', values: [0, 0] }];
    for (let i = 1; i < 2500; i++) commands.push({ type: 'L', values: [i % 200, i % 100] });
    await page.path(commands, PATH);
    const form = page.beginComposite({ x: 0, y: 0, width: 200, height: 100 });
    await form.path(commands, PATH); page.endComposite(form, { opacity: 0.4, blend: 'overlay' });
    page.end(); const file = writer.finish(), pdf = parse(file.bytes);
    const formObject = pdf.objects.find(object => /\/Subtype \/Form/.test(object.dictionary))!;
    expect(Buffer.from(formObject.decoded!).toString().match(/ l\n/g)).toHaveLength(2499);
    const streams = pdf.objects.filter(object => object.decoded && !/\/Subtype \/Form/.test(object.dictionary));
    expect(streams.length).toBeGreaterThan(100);
    expect(streams.every(object => object.decoded!.length <= 127)).toBe(true);
    expect(streams.every(object => object.decoded!.at(-1) === 10)).toBe(true);
    expect(pdf.contents.match(/ l\n/g)).toHaveLength(2499);
    file.release(); expect(budget.usedBytes).toBe(0);
  });

  it('rejects an operator larger than the configured buffer without leaking or splitting its operands', () => {
    const { writer, budget } = setup({ maxOpenStreamBytes: 16 }), page = writer.beginPage(SPEC);
    expect(() => page.transform([1.123456, 2.123456, 3.123456, 4.123456, 5.123456, 6.123456])).toThrow('PDF 单个操作符超过内容缓冲区上限');
    expect(() => page.end()).toThrow(/作用域/);
    writer.dispose(); expect(budget.usedBytes).toBe(0);
  });

  it('serializes deterministically, measures the exact tail across object-number widths, and copies page spans', async () => {
    const create = async () => {
      const { writer, budget } = setup({ maxOpenStreamBytes: 64 });
      const checkpoint = writer.checkpoint();
      for (let p = 0; p < 3; p++) {
        const page = writer.beginPage(SPEC);
        for (let i = 0; i < 60; i++) await page.path(RECT, PATH);
        page.end();
      }
      const length = writer.finishedByteLength(); expect(writer.finishedByteLength()).toBe(length);
      const span = writer.appendedPageSpan(checkpoint), copy = writer.copySpan(span.start, span.length);
      const file = writer.finish(); expect(file.bytes.length).toBe(length);
      expect(file.bytes.slice(span.start, span.start + span.length)).toEqual(copy.bytes);
      expect(parse(file.bytes).objects.length).toBeGreaterThan(100);
      const result = file.bytes.slice(); copy.release(); file.release(); expect(budget.usedBytes).toBe(0); return result;
    };
    expect(await create()).toEqual(await create());
  });

  it('rolls back a partially written page, restores object IDs/accounting, and rejects stale resources/checkpoints', async () => {
    const { writer, budget } = setup({ maxPagePathCommands: 8 });
    await simplePage(writer.beginPage(SPEC)); const checkpoint = writer.checkpoint(), before = budget.usedBytes;
    const page = writer.beginPage(SPEC), stale = page.addRgbImage({ width: 1, height: 1, rgb: Uint8Array.of(1, 2, 3) });
    await expect(page.path(RECT, { ...PATH, stroke: STROKE })).rejects.toThrow(RangeError);
    writer.rollback(checkpoint); expect(budget.usedBytes).toBe(before);
    expect(() => writer.rollback(checkpoint)).toThrow(/失效/);
    const recovery = writer.checkpoint(), next = writer.beginPage(SPEC);
    expect(() => next.image(stale, [1, 0, 0, 1, 0, 0])).toThrow(/资源/);
    writer.rollback(recovery);
    await simplePage(writer.beginPage(SPEC)); const recovered = writer.finish();
    const clean = setup({ maxPagePathCommands: 8 });
    await simplePage(clean.writer.beginPage(SPEC)); await simplePage(clean.writer.beginPage(SPEC));
    const original = clean.writer.finish(); expect(recovered.bytes).toEqual(original.bytes);
    recovered.release(); original.release(); expect(budget.usedBytes).toBe(0); expect(clean.budget.usedBytes).toBe(0);
  });

  it('rejects foreign capabilities and incomplete graphics scopes without silently repairing them', async () => {
    const a = setup(), b = setup(), checkpoint = a.writer.checkpoint();
    expect(() => b.writer.rollback(checkpoint)).toThrow(/属于/);
    const first = a.writer.beginPage(SPEC), image = first.addRgbImage({ width: 1, height: 1, rgb: Uint8Array.of(0, 0, 0) });
    const second = b.writer.beginPage(SPEC);
    expect(() => second.image(image, [1, 0, 0, 1, 0, 0])).toThrow(/资源/);
    first.save(); expect(() => first.end()).toThrow(/未关闭/);
    expect(() => a.writer.finish()).toThrow(/边界/);
    a.writer.rollback(checkpoint); await simplePage(a.writer.beginPage(SPEC));
    const file = a.writer.finish(); file.release(); b.writer.dispose(); expect(a.budget.usedBytes + b.budget.usedBytes).toBe(0);
  });

  it('distinguishes retriable file/object/working capacities from intrinsic page/stack failures', async () => {
    const small = setup({ maxFileBytes: 500 }), checkpoint = small.writer.checkpoint();
    const page = small.writer.beginPage(SPEC);
    // A blank page fits before xref/Pages/Catalog are serialized.
    page.end(); expect(small.writer.finishedByteLength()).toBeGreaterThan(500);
    expect(() => small.writer.finish()).toThrow(PdfCapacityError);
    small.writer.rollback(checkpoint); small.writer.dispose(); expect(small.budget.usedBytes).toBe(0);
    const objects = setup({ maxObjects: 2 }), p = objects.writer.beginPage(SPEC);
    await expect(p.path(RECT, PATH)).rejects.toMatchObject({ kind: 'objects' });
    objects.writer.dispose(); expect(objects.budget.usedBytes).toBe(0);
    const stack = setup({ maxGraphicsDepth: 1 }), ps = stack.writer.beginPage(SPEC);
    ps.save(); expect(() => ps.save()).toThrow(RangeError); stack.writer.dispose(); expect(stack.budget.usedBytes).toBe(0);
    const budget = createPdfWorkBudget(), external = budget.reserve('source-copy', PDF_WORK_BYTES - 1);
    expect(() => createPdfWriter(DEFAULT_PDF_WRITER_LIMITS, budget, async () => {})).toThrow(PdfCapacityError);
    external.release(); expect(budget.usedBytes).toBe(0);
  });

  it('yields every 2048 commands, rejects concurrent mutation, and releases on cancellation', async () => {
    let resume: (() => void) | undefined, yields = 0;
    const { writer, budget } = setup({}, () => { yields++; return new Promise(resolve => { resume = resolve; }); });
    const checkpoint = writer.checkpoint(), page = writer.beginPage(SPEC);
    const commands: OutlineCommand[] = Array.from({ length: 2050 }, (_, i) => ({ type: i === 0 ? 'M' : 'L', values: [i, 0] }));
    const pending = page.path(commands, PATH);
    expect(yields).toBe(1); expect(() => page.save()).toThrow(/作用域/); expect(() => writer.rollback(checkpoint)).toThrow(/未结束/);
    resume!(); await pending; page.end(); const file = writer.finish(); file.release(); expect(budget.usedBytes).toBe(0);
    const abort = setup({}, async () => { throw new Error('cancelled'); });
    const start = abort.writer.checkpoint(), active = abort.writer.beginPage(SPEC);
    await expect(active.path(commands, PATH)).rejects.toThrow('cancelled');
    abort.writer.rollback(start); abort.writer.dispose(); expect(abort.budget.usedBytes).toBe(0);
  });

  it('counts parent q scopes across nested Forms and releases retained writer tables', () => {
    const { writer, budget } = setup({ maxGraphicsDepth: 3 }), page = writer.beginPage(SPEC);
    page.save(); page.save();
    const form = page.beginComposite({ x: 0, y: 0, width: 10, height: 10 });
    expect(() => form.save()).toThrow(RangeError);
    writer.dispose();
    // This verifies the actual typed allocation is dropped, rather than only
    // marking its reservation released while the writer still retains it.
    expect((writer as unknown as { offsets: Float64Array }).offsets.byteLength).toBe(0);
    expect(budget.usedBytes).toBe(0);
  });

  it('carries the cooperative command count across many short paths', async () => {
    let yields = 0;
    const { writer, budget } = setup({}, async () => { yields++; });
    const page = writer.beginPage(SPEC);
    for (let i = 0; i < 410; i++) await page.path(RECT, PATH);
    expect(yields).toBe(1);
    page.end(); const file = writer.finish(); file.release(); expect(budget.usedBytes).toBe(0);
  });

  it.each([
    ['nonfinite transform', (page: PdfPageWriter) => page.transform([1, 0, 0, 1, NaN, 0])],
    ['negative alpha', (page: PdfPageWriter) => page.useState({ opacity: -1, blend: 'normal' })],
    ['duplicate stops', (page: PdfPageWriter) => page.addShading({ kind: 'linear', from: [0, 0], to: [1, 0], stops: [{ offset: 0, rgb: [0, 0, 0] }, { offset: 0, rgb: [1, 1, 1] }] })],
    ['stops colliding at PDF precision', (page: PdfPageWriter) => page.addShading({ kind: 'linear', from: [0, 0], to: [1, 0], stops: [{ offset: 0.2, rgb: [0, 0, 0] }, { offset: 0.20000001, rgb: [1, 1, 1] }] })],
    ['mismatched alpha', (page: PdfPageWriter) => page.addRgbImage({ width: 2, height: 2, rgb: new Uint8Array(12), alpha: new Uint8Array(3) })],
    ['unclosed form', (page: PdfPageWriter) => { const form = page.beginComposite({ x: 0, y: 0, width: 2, height: 2 }); form.save(); page.endComposite(form, { opacity: 1, blend: 'normal' }); }],
    ['invalid JPEG', (page: PdfPageWriter) => page.addJpeg({ width: 1, height: 1, rgbJpeg: Uint8Array.of(255, 216, 255, 217) })],
  ])('rejects %s and frees all leases on dispose', (_name, run) => {
    const { writer, budget } = setup(), page = writer.beginPage(SPEC);
    expect(() => run(page)).toThrow(); writer.dispose(); writer.dispose(); expect(budget.usedBytes).toBe(0);
  });
});
