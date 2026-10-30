import { Zlib, zlibSync } from 'fflate';
import type { BlendMode, OutlineCommand } from '@unidocs/doctype-poster';
import { PdfCapacityError, type PdfWorkBudget } from './pdf-budget.js';
import type { Matrix, Rect } from './print-settings.js';

export interface PdfWriterLimits {
  maxFileBytes: number; maxObjects: number; maxPagePathCommands: number;
  maxPageContentBytes: number; maxOpenStreamBytes: number; maxGraphicsDepth: number;
}
export const DEFAULT_PDF_WRITER_LIMITS: Readonly<PdfWriterLimits> = Object.freeze({
  maxFileBytes: 16 * 1024 * 1024, maxObjects: 65_535, maxPagePathCommands: 1_000_000,
  maxPageContentBytes: 32 * 1024 * 1024, maxOpenStreamBytes: 256 * 1024, maxGraphicsDepth: 32,
});
export interface PdfPageSpec { mediaBoxPt: Rect; cropBoxPt: Rect; trimBoxPt: Rect; bleedBoxPt: Rect }
export interface PdfStroke {
  color: readonly [number, number, number]; alpha: number; width: number;
  cap: 'butt' | 'round' | 'square'; join: 'miter' | 'round' | 'bevel'; miterLimit: number;
}
export type PdfFill = { kind: 'solid'; rgb: readonly [number, number, number]; alpha: number }
  | { kind: 'shading'; resource: PdfResource };
export interface PdfGradientStop { offset: number; rgb: readonly [number, number, number] }
export type PdfShading =
  | { kind: 'linear'; from: readonly [number, number]; to: readonly [number, number]; stops: readonly PdfGradientStop[] }
  | { kind: 'radial'; center: readonly [number, number]; radius: number; stops: readonly PdfGradientStop[] };
declare const resourceBrand: unique symbol;
declare const checkpointBrand: unique symbol;
export interface PdfResource { readonly [resourceBrand]: true }
export interface PdfCheckpoint { readonly [checkpointBrand]: true }
export interface OwnedPdfImageRows {
  readonly rgb: Uint8Array; readonly alpha?: Uint8Array;
  release(): void;
}
export const PDF_IMAGE_ROWS_MAX_SIDE = 16_384;
export const PDF_IMAGE_ROWS_MAX_PIXELS = 16_000_000;
export interface PdfImageRows {
  /** Streamed regions may be long and narrow; photo source limits stay separate. */
  width: number; height: number; alpha: boolean; interpolate?: boolean;
  /** One stable native-pixel read supplies both channels; RGB is at most 64 KiB. */
  readRows(row: number, count: number): Promise<OwnedPdfImageRows>;
}
export interface PdfGraphics {
  save(): void;
  restore(): void;
  transform(matrix: Matrix): void;
  clip(commands: readonly OutlineCommand[], rule: 'nonzero' | 'evenodd'): Promise<void>;
  path(commands: readonly OutlineCommand[], options: {
    fill?: PdfFill; stroke?: PdfStroke; fillRule: 'nonzero' | 'evenodd'; order: 'fill-stroke' | 'stroke-fill';
  }): Promise<void>;
  image(resource: PdfResource, matrix: Matrix): void;
  useState(state: { opacity: number; blend: BlendMode }): void;
}
export interface PdfPageWriter extends PdfGraphics {
  addRgbImage(input: { width: number; height: number; rgb: Uint8Array; alpha?: Uint8Array; interpolate?: boolean }): PdfResource;
  addRgbImageRows(input: PdfImageRows): Promise<PdfResource>;
  /** Only a decoded and re-encoded RGB JPEG; arbitrary uploaded JPEG bytes are not eligible. */
  addJpeg(input: { width: number; height: number; rgbJpeg: Uint8Array; interpolate?: boolean }): PdfResource;
  addShading(input: PdfShading): PdfResource;
  beginComposite(bounds: Rect): PdfGraphics;
  endComposite(graphics: PdfGraphics, options: { opacity: number; blend: BlendMode }): void;
  end(): void;
}
export interface OwnedPdfBytes { readonly bytes: Uint8Array<ArrayBuffer>; release(): void }
export interface PdfWriter {
  checkpoint(): PdfCheckpoint;
  beginPage(spec: PdfPageSpec): PdfPageWriter;
  rollback(checkpoint: PdfCheckpoint): void;
  finishedByteLength(): number;
  appendedPageSpan(checkpoint: PdfCheckpoint): { start: number; length: number };
  copySpan(start: number, length: number): OwnedPdfBytes;
  finish(): OwnedPdfBytes;
  dispose(): void;
}

type Reservation = ReturnType<PdfWorkBudget['reserve']>;
type ResourceKind = 'XObject' | 'Shading' | 'ExtGState';
interface Resource { page: Page; id: number; name: string; kind: ResourceKind }
interface Block { bytes: Uint8Array; reservation: Reservation }
interface Checkpoint { owner: Writer; length: number; nextId: number; pageCount: number; generation: number }
interface Effects { opacity: number; blend: BlendMode }
const resources = new WeakMap<PdfResource, Resource>();
const checkpoints = new WeakMap<PdfCheckpoint, Checkpoint>();
const BLENDS = { normal: 'Normal', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay', darken: 'Darken', lighten: 'Lighten' } as const;
const GROUP = '/Group << /S /Transparency /I true /K false /CS /DeviceRGB >>';
const BUFFER_BYTES = 64 * 1024;
const MAX_PAGE_RESOURCES = 8192;
// fflate 0.8.2, level 6 / mem 4: a 98,304-byte streaming window, 65,536-byte
// predecessor and 131,072-byte hash tables, 100,000-byte symbol buffer, Huffman
// scratch, and both temporary and returned compressed blocks fit this bound.
const CODEC_BYTES = 768 * 1024;
const COMPRESSION = { level: 6 as const, mem: 4 as const };
const EMPTY = new Uint8Array(0);

function finite(value: number, min = -1e9, max = 1e9): number {
  if (!Number.isFinite(value) || value < min || value > max) throw new RangeError('PDF 数值超出范围');
  return value;
}
function number(value: number): string {
  finite(value);
  // Fixed precision, locale-independent, and no exponent or negative zero.
  const result = value.toFixed(6).replace(/\.?0+$/, '');
  return result === '-0' || result === '' ? '0' : result;
}
function tuple(values: readonly number[], length: number): string {
  if (values.length !== length) throw new TypeError('PDF 坐标数量无效');
  return values.map(number).join(' ');
}
function rgb(values: readonly number[]): string {
  if (values.length !== 3) throw new TypeError('PDF RGB 颜色无效');
  values.forEach(value => finite(value, 0, 1));
  return tuple(values, 3);
}
function box(rect: Rect): string {
  finite(rect.x); finite(rect.y); finite(rect.width, Number.MIN_VALUE); finite(rect.height, Number.MIN_VALUE);
  if (Number(number(rect.x + rect.width)) <= Number(number(rect.x)) || Number(number(rect.y + rect.height)) <= Number(number(rect.y))) throw new RangeError('PDF 页面框小于数值精度');
  return `[${tuple([rect.x, rect.y, rect.x + rect.width, rect.y + rect.height], 4)}]`;
}
function effects(value: Effects): Effects {
  finite(value.opacity, 0, 1);
  if (!Object.hasOwn(BLENDS, value.blend)) throw new TypeError('PDF 混合模式无效');
  return { opacity: value.opacity, blend: value.blend };
}
function fillRule(rule: string): void {
  if (rule !== 'nonzero' && rule !== 'evenodd') throw new TypeError('PDF 填充规则无效');
}
function owned(bytes: Uint8Array<ArrayBuffer>, reservation: Reservation): OwnedPdfBytes {
  let value: Uint8Array<ArrayBuffer> | undefined = bytes;
  return Object.freeze({
    get bytes() { if (!value) throw new Error('PDF 字节已释放'); return value; },
    release() { if (value) { value = undefined; reservation.release(); } },
  });
}

/** A bounded ASCII operator buffer. Pages split between complete operator lines. Forms
 * use one streaming zlib stream because splitting a transparency group changes
 * source-over semantics. No complete uncompressed page/path is retained. */
class Content {
  private buffer?: Uint8Array;
  private bufferReservation?: Reservation;
  private codec?: Zlib;
  private codecReservation?: Reservation;
  private pendingOutput?: Uint8Array[];
  private readonly compressed: Block[] = [];
  private compressedLength = 0;
  private used = 0;
  readonly ids: number[] = [];
  constructor(readonly page: Page, readonly form: boolean, writer: Writer) {
    const size = Math.min(BUFFER_BYTES, writer.limits.maxOpenStreamBytes);
    this.bufferReservation = writer.budget.reserve('content-buffer', size);
    try { this.buffer = new Uint8Array(size); } catch (error) { this.dispose(); throw error; }
  }
  append(text: string): void {
    if (!this.buffer) throw new Error('PDF 内容流已关闭');
    this.page.contentBytes += text.length;
    if (this.page.contentBytes > this.page.writer.limits.maxPageContentBytes) throw new RangeError('PDF 单页操作符超过上限');
    for (let cursor = 0; cursor < text.length;) {
      let count: number;
      if (this.form) count = Math.min(text.length - cursor, this.buffer.length - this.used);
      else {
        // A Contents array may insert whitespace between streams. Splitting a
        // number there changes the operand list, even if raw concatenation works.
        const end = text.indexOf('\n', cursor);
        if (end < 0) throw new Error('PDF 操作符行未结束');
        count = end + 1 - cursor;
        if (count > this.buffer.length) throw new RangeError('PDF 单个操作符超过内容缓冲区上限');
        if (this.used + count > this.buffer.length) this.flush(false);
      }
      for (let i = 0; i < count; i++) this.buffer[this.used + i] = text.charCodeAt(cursor + i);
      cursor += count; this.used += count;
      if (this.used === this.buffer.length) this.flush(false);
    }
  }
  private flush(final: boolean): void {
    if (!this.buffer) throw new Error('PDF 内容流已关闭');
    const writer = this.page.writer, data = this.buffer.subarray(0, this.used);
    if (!this.form) {
      if (data.length || !this.ids.length) this.ids.push(writer.compressedStream('', data));
    } else {
      if (!this.codec) {
        this.codecReservation = writer.budget.reserve('codec', CODEC_BYTES);
        this.codec = new Zlib(COMPRESSION, bytes => {
          if (!this.pendingOutput) throw new Error('PDF 压缩回调不在预算范围');
          this.pendingOutput.push(bytes);
        });
      }
      // fflate may emit two blocks for one push; reserve their worst-case output
      // before push allocates, then transfer the retained bytes to an exact lease.
      const bound = 2 * (BUFFER_BYTES + 32768 + 256);
      const allowance = writer.budget.reserve('writer-chunks', bound);
      this.pendingOutput = [];
      try {
        this.codec.push(data.length ? data : EMPTY, final);
        const output = this.pendingOutput, length = output.reduce((sum, item) => sum + item.length, 0);
        if (length > bound) throw new RangeError('PDF 压缩输出超出预留');
        if (this.compressedLength + length > writer.limits.maxFileBytes) throw new PdfCapacityError('file-bytes', 'PDF Form 超过文件上限');
        allowance.release();
        if (output.length) {
          const exact = writer.budget.reserve('writer-chunks', length);
          for (const bytes of output) this.compressed.push({ bytes, reservation: exact });
        }
        // All blocks from a push share one idempotent reservation.
        this.compressedLength += length;
      } finally { allowance.release(); this.pendingOutput = undefined; }
    }
    this.used = 0;
  }
  close(bounds?: Rect, graphics?: Graphics): number | undefined {
    try {
      this.flush(true);
      if (!this.form) return undefined;
      if (!bounds || !graphics) throw new Error('PDF Form 缺少资源和边界');
      return this.page.writer.stream(
        `/Type /XObject /Subtype /Form /FormType 1 /BBox ${box(bounds)} /Matrix [1 0 0 1 0 0] ${GROUP} `,
        this.compressed.map(block => block.bytes), this.compressedLength, '/FlateDecode', graphics,
      );
    } finally { this.dispose(); }
  }
  dispose(): void {
    this.buffer = undefined; this.bufferReservation?.release(); this.bufferReservation = undefined;
    this.codec = undefined; this.codecReservation?.release(); this.codecReservation = undefined;
    for (const block of this.compressed) block.reservation.release();
    this.compressed.length = 0; this.pendingOutput = undefined;
  }
}

/** A single image stream, fed in bounded chunks without a full raw image. */
class ImageContent {
  private codec?: Zlib;
  private readonly scratch: Reservation;
  private pending?: Uint8Array[];
  private readonly blocks: Block[] = [];
  private length = 0;
  constructor(private readonly writer: Writer) {
    this.scratch = writer.budget.reserve('codec', CODEC_BYTES);
    try { this.codec = new Zlib(COMPRESSION, bytes => {
      if (!this.pending) throw new Error('PDF 图像压缩未预留'); this.pending.push(bytes);
    }); } catch (error) { this.dispose(); throw error; }
  }
  push(data: Uint8Array, final: boolean): void {
    if (!this.codec || data.length > BUFFER_BYTES) throw new RangeError('PDF 图像输入块超出范围');
    const bound = 2 * (BUFFER_BYTES + 32768 + 256), allowance = this.writer.budget.reserve('writer-chunks', bound);
    this.pending = [];
    try {
      this.codec.push(data, final);
      const size = this.pending.reduce((sum, bytes) => sum + bytes.length, 0);
      if (size > bound) throw new RangeError('PDF 图像压缩超出预留');
      if (this.length + size > this.writer.limits.maxFileBytes) throw new PdfCapacityError('file-bytes', 'PDF 图像超过文件上限');
      allowance.release(); const exact = this.writer.budget.reserve('writer-chunks', size);
      for (const bytes of this.pending) this.blocks.push({ bytes, reservation: exact });
      this.length += size;
    } finally { this.pending = undefined; allowance.release(); }
  }
  close(width: number, height: number, gray: boolean, mask?: number, interpolate = false): number {
    try { return this.writer.stream(imageDictionary(width, height, gray, mask, interpolate), this.blocks.map(block => block.bytes), this.length, '/FlateDecode'); }
    finally { this.dispose(); }
  }
  dispose(): void {
    this.codec = undefined; this.pending = undefined; this.scratch.release();
    for (const block of this.blocks) block.reservation.release(); this.blocks.length = 0;
  }
}

class Graphics implements PdfGraphics {
  readonly content: Content;
  readonly usedResources = new Set<Resource>();
  readonly stack: Effects[] = [];
  state: Effects = { opacity: 1, blend: 'normal' };
  closed = false;
  // Only the Page subclass omits ownerPage. Content construction uses writer
  // directly so it never observes uninitialized Page fields during super().
  constructor(private readonly ownerPage: Page | undefined, writer: Writer, readonly parent?: Graphics, readonly bounds?: Rect) {
    this.content = new Content(this.page, Boolean(parent), writer);
  }
  get page(): Page { return this.ownerPage ?? this as unknown as Page; }
  save(): void { this.page.run(this, () => {
    this.page.checkGraphicsDepth();
    this.stack.push({ ...this.state }); this.content.append('q\n');
  }); }
  restore(): void { this.page.run(this, () => {
    const previous = this.stack.pop();
    if (!previous) throw new Error('PDF 图形栈未匹配');
    this.state = previous; this.content.append('Q\n');
  }); }
  transform(matrix: Matrix): void { this.page.run(this, () => this.content.append(`${tuple(matrix, 6)} cm\n`)); }
  useState(state: Effects): void { this.page.run(this, () => { this.state = effects(state); this.paintState(this.state.opacity, this.state.blend); }); }
  private paintState(opacity: number, blend = this.state.blend): void {
    const resource = this.page.stateResource(opacity, blend);
    this.usedResources.add(resource); this.content.append(`/${resource.name} gs\n`);
  }
  image(resource: PdfResource, matrix: Matrix): void { this.page.run(this, () => {
    const value = this.page.resource(resource, 'XObject');
    const transform = tuple(matrix, 6);
    this.page.checkGraphicsDepth(); this.usedResources.add(value);
    this.content.append('q\n'); this.paintState(this.state.opacity);
    this.content.append(`${transform} cm\n/${value.name} Do\nQ\n`);
  }); }
  async clip(commands: readonly OutlineCommand[], rule: 'nonzero' | 'evenodd'): Promise<void> {
    await this.page.runAsync(this, async () => {
      fillRule(rule); await this.geometry(commands); this.content.append(rule === 'evenodd' ? 'W* n\n' : 'W n\n');
    });
  }
  async path(commands: readonly OutlineCommand[], options: Parameters<PdfGraphics['path']>[1]): Promise<void> {
    await this.page.runAsync(this, async () => {
      fillRule(options.fillRule);
      if (options.order !== 'fill-stroke' && options.order !== 'stroke-fill') throw new TypeError('PDF 绘制顺序无效');
      const fill = options.fill, stroke = options.stroke;
      if (fill?.kind === 'solid') { rgb(fill.rgb); finite(fill.alpha, 0, 1); }
      else if (fill?.kind === 'shading') this.page.resource(fill.resource, 'Shading');
      else if (fill) throw new TypeError('PDF 填充无效');
      if (stroke) {
        rgb(stroke.color); finite(stroke.alpha, 0, 1); finite(stroke.width, 0); finite(stroke.miterLimit, 1, 1000);
        if (!['butt', 'round', 'square'].includes(stroke.cap) || !['miter', 'round', 'bevel'].includes(stroke.join)) throw new TypeError('PDF 线条样式无效');
      }
      const paintFill = async () => {
        if (!fill) return;
        if (fill.kind === 'solid') {
          this.paintState(this.state.opacity * fill.alpha); this.content.append(`${rgb(fill.rgb)} rg\n`);
          await this.geometry(commands); this.content.append(options.fillRule === 'evenodd' ? 'f*\n' : 'f\n');
        } else {
          const resource = this.page.resource(fill.resource, 'Shading'); this.usedResources.add(resource);
          this.page.checkGraphicsDepth();
          this.content.append('q\n'); this.paintState(this.state.opacity);
          await this.geometry(commands);
          this.content.append(`${options.fillRule === 'evenodd' ? 'W*' : 'W'} n\n/${resource.name} sh\nQ\n`);
        }
      };
      const paintStroke = async () => {
        if (!stroke) return;
        this.paintState(this.state.opacity * stroke.alpha);
        this.content.append(`${rgb(stroke.color)} RG\n${number(stroke.width)} w\n${['butt', 'round', 'square'].indexOf(stroke.cap)} J\n${['miter', 'round', 'bevel'].indexOf(stroke.join)} j\n${number(stroke.miterLimit)} M\n`);
        await this.geometry(commands); this.content.append('S\n');
      };
      // Separate Canvas paints must remain separate PDF graphics objects. B/B*
      // deliberately cannot represent this operation, even inside a Form.
      if (options.order === 'fill-stroke') { await paintFill(); await paintStroke(); }
      else { await paintStroke(); await paintFill(); }
    });
  }
  private async geometry(commands: readonly OutlineCommand[]): Promise<void> {
    if (!Array.isArray(commands)) throw new TypeError('PDF 路径必须为可重放的命令数组');
    if (this.page.pathCommands + commands.length > this.page.writer.limits.maxPagePathCommands) throw new RangeError('PDF 单页路径命令超过上限');
    this.page.pathCommands += commands.length;
    let x = 0, y = 0, sx = 0, sy = 0, started = false;
    for (let index = 0; index < commands.length; index++) {
      const command = commands[index];
      if (command.type === 'M') {
        this.content.append(`${tuple(command.values, 2)} m\n`);
        [x, y] = command.values; sx = x; sy = y; started = true;
      } else {
        if (!started) throw new TypeError('PDF 路径必须先移动到起点');
        switch (command.type) {
          case 'L': this.content.append(`${tuple(command.values, 2)} l\n`); [x, y] = command.values; break;
          case 'Q': {
            tuple(command.values, 4);
            const [qx, qy, ex, ey] = command.values;
            this.content.append(`${tuple([x + (qx - x) * 2 / 3, y + (qy - y) * 2 / 3, ex + (qx - ex) * 2 / 3, ey + (qy - ey) * 2 / 3, ex, ey], 6)} c\n`);
            x = ex; y = ey; break;
          }
          case 'C': this.content.append(`${tuple(command.values, 6)} c\n`); x = command.values[4]; y = command.values[5]; break;
          case 'Z': if (command.values.length) throw new TypeError('PDF 闭合路径无效'); this.content.append('h\n'); x = sx; y = sy; break;
          default: throw new TypeError('PDF 路径命令无效');
        }
      }
      if (++this.page.commandsSinceYield === 2048) {
        this.page.commandsSinceYield = 0;
        await this.page.writer.yieldToEvents();
      }
    }
  }
  *resourceDictionary(): Generator<string> {
    yield '/Resources << ';
    for (const kind of ['ExtGState', 'XObject', 'Shading'] as const) {
      yield `/${kind} << `;
      for (const resource of this.usedResources) if (resource.kind === kind) yield `/${resource.name} ${resource.id} 0 R `;
      yield '>> ';
    }
    yield '>> ';
  }
}

class Page extends Graphics implements PdfPageWriter {
  readonly writer: Writer;
  readonly spec: PdfPageSpec;
  active: Graphics;
  busy = false;
  failed = false;
  alive = true;
  formDepth = 0;
  contentBytes = 0;
  pathCommands = 0;
  commandsSinceYield = 0;
  private resourceCount = 0;
  private readonly states = new Map<string, Resource>();
  constructor(writer: Writer, spec: PdfPageSpec) {
    super(undefined, writer);
    this.writer = writer; this.spec = spec; this.active = this;
  }
  ensure(graphics?: Graphics): void {
    this.writer.ensure();
    if (!this.alive || this.failed || this.writer.page !== this || this.busy || graphics?.closed || (graphics && this.active !== graphics)) throw new Error('PDF 页面或图形作用域不可用');
  }
  checkGraphicsDepth(): void {
    let depth = this.formDepth, graphics: Graphics | undefined = this.active;
    while (graphics) { depth += graphics.stack.length; graphics = graphics.parent; }
    if (depth >= this.writer.limits.maxGraphicsDepth) throw new RangeError('PDF 图形栈超过上限');
  }
  run<T>(graphics: Graphics | undefined, callback: () => T): T {
    this.ensure(graphics);
    try { return callback(); } catch (error) { this.fail(); throw error; }
  }
  async runAsync<T>(graphics: Graphics | undefined, callback: () => Promise<T>): Promise<T> {
    this.ensure(graphics); this.busy = true;
    try { return await callback(); } catch (error) { this.fail(); throw error; }
    finally { this.busy = false; }
  }
  private register(id: number, kind: ResourceKind): PdfResource {
    if (++this.resourceCount > MAX_PAGE_RESOURCES) throw new RangeError('PDF 单页资源超过上限');
    const resource = Object.freeze({}) as PdfResource;
    resources.set(resource, { page: this, id, kind, name: `R${this.resourceCount}` });
    return resource;
  }
  resource(resource: PdfResource, kind: ResourceKind): Resource {
    const value = resources.get(resource);
    if (!value || value.page !== this || !this.alive || value.kind !== kind) throw new Error('PDF 资源不属于当前页面或类型无效');
    return value;
  }
  stateResource(opacity: number, blend: BlendMode): Resource {
    const alpha = number(finite(opacity, 0, 1)), key = `${blend}:${alpha}`;
    let state = this.states.get(key);
    if (!state) {
      const id = this.writer.object([`<< /Type /ExtGState /ca ${alpha} /CA ${alpha} /BM /${BLENDS[blend]} /SMask /None /AIS false >>\n`]);
      state = this.resource(this.register(id, 'ExtGState'), 'ExtGState'); this.states.set(key, state);
    }
    return state;
  }
  addRgbImage(input: Parameters<PdfPageWriter['addRgbImage']>[0]): PdfResource {
    return this.run(undefined, () => {
      const { width, height } = input, pixels = imageDimensions(width, height);
      if (input.rgb.length !== pixels * 3 || (input.alpha && input.alpha.length !== pixels)) throw new RangeError('PDF 图像通道尺寸不符');
      const mask = input.alpha ? this.writer.compressedImage(width, height, input.alpha, true, undefined, input.interpolate) : undefined;
      return this.register(this.writer.compressedImage(width, height, input.rgb, false, mask, input.interpolate), 'XObject');
    });
  }
  async addRgbImageRows(input: PdfImageRows): Promise<PdfResource> {
    return this.runAsync(undefined, async () => {
      const { width, height } = input;
      imageDimensions(width, height, PDF_IMAGE_ROWS_MAX_PIXELS, PDF_IMAGE_ROWS_MAX_SIDE);
      if (typeof input.alpha !== 'boolean' || typeof input.readRows !== 'function') throw new TypeError('PDF 图像行读取设置无效');
      imageDictionary(width, height, false, undefined, input.interpolate);
      const rows = Math.floor(BUFFER_BYTES / (width * 3));
      if (rows < 1) throw new RangeError('PDF 图像完整行超过输入上限');
      let color: ImageContent | undefined, alpha: ImageContent | undefined;
      try {
        color = new ImageContent(this.writer); if (input.alpha) alpha = new ImageContent(this.writer);
        for (let row = 0; row < height; row += rows) {
          await this.writer.yieldToEvents();
          const count = Math.min(rows, height - row), batch = await input.readRows(row, count);
          try {
            if (batch.rgb.length !== width * count * 3 || (input.alpha ? batch.alpha?.length !== width * count : batch.alpha !== undefined)) throw new RangeError('PDF 图像行通道尺寸不符');
            const final = row + count === height;
            color.push(batch.rgb, final); if (alpha) alpha.push(batch.alpha!, final);
          } finally { batch.release(); }
        }
        const mask = alpha?.close(width, height, true, undefined, input.interpolate);
        return this.register(color.close(width, height, false, mask, input.interpolate), 'XObject');
      } finally { color?.dispose(); alpha?.dispose(); }
    });
  }
  addJpeg(input: Parameters<PdfPageWriter['addJpeg']>[0]): PdfResource {
    return this.run(undefined, () => {
      imageDimensions(input.width, input.height, 16_000_000);
      validateRgbJpeg(input.rgbJpeg, input.width, input.height);
      const id = this.writer.stream(imageDictionary(input.width, input.height, false, undefined, input.interpolate), [input.rgbJpeg], input.rgbJpeg.length, '/DCTDecode');
      return this.register(id, 'XObject');
    });
  }
  addShading(input: PdfShading): PdfResource {
    return this.run(undefined, () => {
      if (input.stops.length < 2 || input.stops.length > 16) throw new RangeError('PDF 渐变需要 2–16 个色标');
      const stops = input.stops.map(stop => ({ offset: Number(number(finite(stop.offset, 0, 1))), color: rgb(stop.rgb) }));
      for (let index = 1; index < stops.length; index++) if (stops[index].offset <= stops[index - 1].offset) throw new RangeError('PDF 渐变色标必须严格递增');
      if (stops[0].offset > 0) stops.unshift({ offset: 0, color: stops[0].color });
      if (stops.at(-1)!.offset < 1) stops.push({ offset: 1, color: stops.at(-1)!.color });
      let coordinates: string, type: number;
      if (input.kind === 'linear') {
        coordinates = `${tuple(input.from, 2)} ${tuple(input.to, 2)}`; type = 2;
        if (tuple(input.from, 2) === tuple(input.to, 2)) throw new RangeError('PDF 线性渐变方向退化');
      } else if (input.kind === 'radial') {
        finite(input.radius, Number.MIN_VALUE);
        if (Number(number(input.radius)) === 0) throw new RangeError('PDF 径向渐变半径小于数值精度');
        coordinates = `${tuple(input.center, 2)} 0 ${tuple(input.center, 2)} ${number(input.radius)}`; type = 3;
      } else throw new TypeError('PDF 渐变类型无效');
      const functions: number[] = [];
      for (let index = 1; index < stops.length; index++) functions.push(this.writer.object([`<< /FunctionType 2 /Domain [0 1] /C0 [${stops[index - 1].color}] /C1 [${stops[index].color}] /N 1 >>\n`]));
      const fn = functions.length === 1 ? functions[0] : this.writer.object([
        `<< /FunctionType 3 /Domain [0 1] /Functions [${functions.map(id => `${id} 0 R`).join(' ')}] /Bounds [${stops.slice(1, -1).map(stop => number(stop.offset)).join(' ')}] /Encode [${functions.map(() => '0 1').join(' ')}] >>\n`,
      ]);
      return this.register(this.writer.object([`<< /ShadingType ${type} /ColorSpace /DeviceRGB /Coords [${coordinates}] /Function ${fn} 0 R /Extend [true true] >>\n`]), 'Shading');
    });
  }
  beginComposite(bounds: Rect): PdfGraphics {
    return this.run(undefined, () => {
      box(bounds);
      this.checkGraphicsDepth();
      const graphics = new Graphics(this, this.writer, this.active, { ...bounds });
      this.active = graphics; this.formDepth++; return graphics;
    });
  }
  endComposite(graphics: PdfGraphics, options: Effects): void {
    this.run(undefined, () => {
      if (!(graphics instanceof Graphics) || graphics !== this.active || graphics.page !== this || !graphics.parent || graphics.stack.length) throw new Error('PDF Form 作用域未匹配');
      const state = effects(options), id = graphics.content.close(graphics.bounds, graphics)!;
      graphics.closed = true; this.active = graphics.parent; this.formDepth--;
      this.checkGraphicsDepth();
      const resource = this.resource(this.register(id, 'XObject'), 'XObject');
      const effect = this.stateResource(state.opacity, state.blend);
      this.active.usedResources.add(resource); this.active.usedResources.add(effect);
      this.active.content.append(`q\n/${effect.name} gs\n/${resource.name} Do\nQ\n`);
    });
  }
  end(): void {
    this.run(this, () => {
      if (this.stack.length || this.formDepth) throw new Error('PDF 页面仍有未关闭的图形作用域');
      this.content.close();
      const spec = this.spec, self = this;
      const id = this.writer.object((function* () {
        yield `<< /Type /Page /Parent 2 0 R /MediaBox ${box(spec.mediaBoxPt)} /CropBox ${box(spec.cropBoxPt)} /TrimBox ${box(spec.trimBoxPt)} /BleedBox ${box(spec.bleedBoxPt)} ${GROUP} `;
        yield* self.resourceDictionary();
        yield '/Contents ['; for (const contentId of self.content.ids) yield `${contentId} 0 R `; yield '] >>\n';
      })());
      this.alive = false; this.closed = true; this.states.clear();
      this.writer.completePage(id);
    });
  }
  fail(): void { this.failed = true; this.release(); }
  release(): void {
    this.alive = false;
    let current: Graphics | undefined = this.active;
    while (current) { current.content.dispose(); current.closed = true; current.usedResources.clear(); current = current.parent; }
    this.states.clear();
  }
}

function imageDimensions(width: number, height: number, pixels = 4_194_304, maxSide = 4096): number {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > maxSide || height > maxSide || width * height > pixels) throw new RangeError('PDF 图像尺寸超出范围');
  return width * height;
}
function imageDictionary(width: number, height: number, gray: boolean, mask?: number, interpolate = false): string {
  if (typeof interpolate !== 'boolean') throw new TypeError('PDF 图像采样设置无效');
  return `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /BitsPerComponent 8 /ColorSpace /${gray ? 'DeviceGray' : 'DeviceRGB'} /Decode [${gray ? '0 1' : '0 1 0 1 0 1'}] /Interpolate ${interpolate} ${mask ? `/SMask ${mask} 0 R ` : ''}`;
}
/** Validate the normalized encoder boundary, without interpreting EXIF or
 * accepting grayscale/CMYK originals as DeviceRGB. Decoder eligibility belongs
 * to the renderer; the writer still checks dimensions and component count. */
function validateRgbJpeg(bytes: Uint8Array, width: number, height: number): void {
  if (bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216 || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) throw new TypeError('PDF 图片必须是规范化 RGB JPEG');
  let found = false;
  for (let cursor = 2; cursor + 3 < bytes.length;) {
    if (bytes[cursor++] !== 255) throw new TypeError('PDF JPEG 标记无效');
    while (bytes[cursor] === 255) cursor++;
    const marker = bytes[cursor++];
    if (marker === 0xda || marker === 0xd9) break;
    const length = bytes[cursor] * 256 + bytes[cursor + 1];
    if (length < 2 || cursor + length > bytes.length) throw new TypeError('PDF JPEG 长度无效');
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (length < 17 || bytes[cursor + 2] !== 8 || bytes[cursor + 3] * 256 + bytes[cursor + 4] !== height || bytes[cursor + 5] * 256 + bytes[cursor + 6] !== width || bytes[cursor + 7] !== 3) throw new TypeError('PDF JPEG 必须是尺寸匹配的 8 位 RGB');
      found = true;
    }
    cursor += length;
  }
  if (!found) throw new TypeError('PDF JPEG 缺少 RGB 帧');
}

class Writer implements PdfWriter {
  private readonly blocks: Block[] = [];
  private offsets = new Float64Array(0);
  private readonly tables: Reservation;
  private readonly pages: number[] = [];
  private length = 0;
  private nextId = 3;
  private generation = 0;
  private status: 'open' | 'finished' | 'disposed' = 'open';
  page?: Page;
  constructor(readonly limits: Readonly<PdfWriterLimits>, readonly budget: PdfWorkBudget, readonly yieldToEvents: () => Promise<void>) {
    // Covers typed offsets plus bounded object/chunk/resource metadata. This is
    // an application allocation account, not a claim about total JS heap use.
    this.tables = budget.reserve('writer-tables', (limits.maxObjects + 1) * 32 + MAX_PAGE_RESOURCES * 96);
    try {
      this.offsets = new Float64Array(limits.maxObjects + 1);
      this.writeText('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
    } catch (error) { this.dispose(); throw error; }
  }
  ensure(): void { if (this.status !== 'open') throw new Error('PDF writer 已关闭'); }
  private boundary(): void { this.ensure(); if (this.page) throw new Error('PDF 操作要求完整页面边界'); }
  private grow(): Uint8Array {
    const size = Math.min(BUFFER_BYTES, this.limits.maxFileBytes - this.blocks.length * BUFFER_BYTES);
    if (size <= 0) throw new PdfCapacityError('file-bytes', 'PDF 超过文件上限');
    const reservation = this.budget.reserve('writer-chunks', size);
    try { const bytes = new Uint8Array(size); this.blocks.push({ bytes, reservation }); return bytes; }
    catch (error) { reservation.release(); throw error; }
  }
  private capacity(length: number): void {
    if (this.length + length > this.limits.maxFileBytes) throw new PdfCapacityError('file-bytes', 'PDF 超过文件上限');
  }
  private writeText(text: string): void {
    this.capacity(text.length);
    for (let cursor = 0; cursor < text.length;) {
      const index = Math.floor(this.length / BUFFER_BYTES), offset = this.length % BUFFER_BYTES;
      const buffer = this.blocks[index]?.bytes ?? this.grow(), count = Math.min(buffer.length - offset, text.length - cursor);
      for (let i = 0; i < count; i++) buffer[offset + i] = text.charCodeAt(cursor + i);
      cursor += count; this.length += count;
    }
  }
  private writeBytes(bytes: Uint8Array): void {
    this.capacity(bytes.length);
    for (let cursor = 0; cursor < bytes.length;) {
      const index = Math.floor(this.length / BUFFER_BYTES), offset = this.length % BUFFER_BYTES;
      const buffer = this.blocks[index]?.bytes ?? this.grow(), count = Math.min(buffer.length - offset, bytes.length - cursor);
      buffer.set(bytes.subarray(cursor, cursor + count), offset); cursor += count; this.length += count;
    }
  }
  private allocateObject(): number {
    if (this.nextId > this.limits.maxObjects) throw new PdfCapacityError('objects', 'PDF 对象数量超过上限');
    const id = this.nextId++; this.offsets[id] = this.length; return id;
  }
  object(parts: Iterable<string>): number {
    const id = this.allocateObject(); this.writeText(`${id} 0 obj\n`);
    for (const part of parts) this.writeText(part);
    this.writeText('endobj\n'); return id;
  }
  stream(dictionary: string, chunks: readonly Uint8Array[], length: number, filter: string, graphics?: Graphics): number {
    const id = this.allocateObject(); this.writeText(`${id} 0 obj\n<< ${dictionary}`);
    if (graphics) for (const part of graphics.resourceDictionary()) this.writeText(part);
    this.writeText(`/Length ${length} /Filter ${filter} >>\nstream\n`);
    for (const chunk of chunks) this.writeBytes(chunk);
    this.writeText('\nendstream\nendobj\n'); return id;
  }
  compressedStream(dictionary: string, data: Uint8Array): number {
    if (data.length > BUFFER_BYTES) throw new RangeError('PDF 压缩块超出范围');
    const reservation = this.budget.reserve('codec', CODEC_BYTES);
    try { const output = zlibSync(data, COMPRESSION); return this.stream(dictionary, [output], output.length, '/FlateDecode'); }
    finally { reservation.release(); }
  }
  compressedImage(width: number, height: number, data: Uint8Array, gray: boolean, mask?: number, interpolate = false): number {
    const content = new ImageContent(this);
    try {
      for (let start = 0; start < data.length; start += BUFFER_BYTES) {
        content.push(data.subarray(start, start + BUFFER_BYTES), start + BUFFER_BYTES >= data.length);
      }
      return content.close(width, height, gray, mask, interpolate);
    } finally { content.dispose(); }
  }
  checkpoint(): PdfCheckpoint {
    this.boundary(); const checkpoint = Object.freeze({}) as PdfCheckpoint;
    checkpoints.set(checkpoint, { owner: this, length: this.length, nextId: this.nextId, pageCount: this.pages.length, generation: this.generation });
    return checkpoint;
  }
  private readCheckpoint(checkpoint: PdfCheckpoint): Checkpoint {
    const value = checkpoints.get(checkpoint);
    if (!value || value.owner !== this || value.generation !== this.generation || value.length > this.length || value.pageCount > this.pages.length) throw new Error('PDF checkpoint 已失效或不属于此 writer');
    return value;
  }
  beginPage(spec: PdfPageSpec): PdfPageWriter {
    this.boundary();
    if (this.pages.length >= 20) throw new RangeError('PDF 最多 20 页');
    for (const rect of [spec.mediaBoxPt, spec.cropBoxPt, spec.trimBoxPt, spec.bleedBoxPt]) { box(rect); finite(rect.width, Number.MIN_VALUE, 14400); finite(rect.height, Number.MIN_VALUE, 14400); }
    const inside = (a: Rect, b: Rect) => a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width + 1e-8 && a.y + a.height <= b.y + b.height + 1e-8;
    if (!inside(spec.cropBoxPt, spec.mediaBoxPt) || !inside(spec.bleedBoxPt, spec.mediaBoxPt) || !inside(spec.trimBoxPt, spec.bleedBoxPt)) throw new RangeError('PDF 页面框范围不一致');
    const copy = { mediaBoxPt: { ...spec.mediaBoxPt }, cropBoxPt: { ...spec.cropBoxPt }, trimBoxPt: { ...spec.trimBoxPt }, bleedBoxPt: { ...spec.bleedBoxPt } };
    this.page = new Page(this, copy); return this.page;
  }
  completePage(id: number): void { this.pages.push(id); this.page = undefined; }
  rollback(checkpoint: PdfCheckpoint): void {
    this.ensure(); const value = this.readCheckpoint(checkpoint);
    if (this.page?.busy) throw new Error('PDF 路径任务未结束');
    this.page?.release(); this.page = undefined;
    const retain = Math.ceil(value.length / BUFFER_BYTES);
    while (this.blocks.length > retain) this.blocks.pop()!.reservation.release();
    this.offsets.fill(0, value.nextId, this.nextId);
    this.length = value.length; this.nextId = value.nextId; this.pages.length = value.pageCount;
    // A rollback invalidates every prior checkpoint, including the one consumed.
    this.generation++;
  }
  appendedPageSpan(checkpoint: PdfCheckpoint): { start: number; length: number } {
    this.boundary(); const value = this.readCheckpoint(checkpoint);
    return { start: value.length, length: this.length - value.length };
  }
  private tail(emit: (text: string) => void): number {
    let cursor = this.length;
    const push = (text: string) => { emit(text); cursor += text.length; };
    const catalogOffset = cursor; push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    const pagesOffset = cursor; push(`2 0 obj\n<< /Type /Pages /Count ${this.pages.length} /Kids [`);
    for (const id of this.pages) push(`${id} 0 R `);
    push('] >>\nendobj\n');
    const xref = cursor; push(`xref\n0 ${this.nextId}\n0000000000 65535 f \n`);
    for (let id = 1; id < this.nextId; id++) {
      const offset = id === 1 ? catalogOffset : id === 2 ? pagesOffset : this.offsets[id];
      if (!offset) throw new Error('PDF 对象引用未完成');
      push(`${String(offset).padStart(10, '0')} 00000 n \n`);
    }
    push(`trailer\n<< /Size ${this.nextId} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return cursor;
  }
  finishedByteLength(): number { this.boundary(); return this.tail(() => {}); }
  copySpan(start: number, length: number): OwnedPdfBytes {
    this.boundary();
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 0 || start + length > this.length) throw new RangeError('PDF 字节区间无效');
    const reservation = this.budget.reserve('span-copy', length);
    try { const output = new Uint8Array(length); this.copyInto(output, start, length); return owned(output, reservation); }
    catch (error) { reservation.release(); throw error; }
  }
  private copyInto(output: Uint8Array, start: number, length: number): void {
    for (let cursor = 0; cursor < length;) {
      const position = start + cursor, block = this.blocks[Math.floor(position / BUFFER_BYTES)].bytes;
      const offset = position % BUFFER_BYTES, count = Math.min(length - cursor, block.length - offset);
      output.set(block.subarray(offset, offset + count), cursor); cursor += count;
    }
  }
  finish(): OwnedPdfBytes {
    this.boundary();
    if (!this.pages.length) throw new Error('PDF 至少需要一页');
    const length = this.finishedByteLength();
    if (length > this.limits.maxFileBytes) throw new PdfCapacityError('file-bytes', 'PDF 最终文件超过上限');
    const reservation = this.budget.reserve('final-buffer', length);
    try {
      const output = new Uint8Array(length); this.copyInto(output, 0, this.length);
      let cursor = this.length;
      this.tail(text => { for (let i = 0; i < text.length; i++) output[cursor++] = text.charCodeAt(i); });
      this.dispose(); this.status = 'finished'; return owned(output, reservation);
    } catch (error) { reservation.release(); throw error; }
  }
  dispose(): void {
    this.page?.release(); this.page = undefined;
    for (const block of this.blocks) block.reservation.release(); this.blocks.length = 0;
    this.offsets = new Float64Array(0);
    this.tables.release(); this.pages.length = 0; this.status = 'disposed';
  }
}

export function createPdfWriter(limits: PdfWriterLimits, budget: PdfWorkBudget, yieldToEvents: () => Promise<void>): PdfWriter {
  for (const key of Object.keys(DEFAULT_PDF_WRITER_LIMITS) as (keyof PdfWriterLimits)[]) {
    const value = limits[key];
    if (!Number.isSafeInteger(value) || value <= 0 || value > DEFAULT_PDF_WRITER_LIMITS[key]) throw new RangeError(`PDF writer 上限无效: ${key}`);
  }
  if (limits.maxObjects < 2 || limits.maxFileBytes < 15) throw new RangeError('PDF writer 最小容量不足');
  return new Writer(Object.freeze({ ...limits }), budget, yieldToEvents);
}
