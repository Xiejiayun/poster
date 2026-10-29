export interface ImageDimensions { width: number; height: number }
export interface ImageImportInfo extends ImageDimensions { normalizationReasons: string[] }
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_DIMENSION = 4096;
const MAX_PIXELS = 16_000_000;
// Exact Skia sRGB matrix/TRC profile emitted by Chromium's sRGB canvas encoder.
// Matching a profile's display name is insufficient: arbitrary ICC transforms can
// claim that name. Unknown profiles keep the explicit normalization path.
let canvasSrgbProfile: Uint8Array | undefined;
function standardSrgbProfile(bytes: Uint8Array): boolean {
  // The shared doctype also serves font-only callers. Decode this fixed profile
  // only when an image supplies a candidate with its exact byte length.
  if (bytes.length !== 456) return false;
  const profile = canvasSrgbProfile ??= Uint8Array.from(atob('AAAByAAAAAAEMAAAbW50clJHQiBYWVogB+AAAQABAAAAAAAAYWNzcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAPbWAAEAAAAA0y0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJZGVzYwAAAPAAAAAkclhZWgAAARQAAAAUZ1hZWgAAASgAAAAUYlhZWgAAATwAAAAUd3RwdAAAAVAAAAAUclRSQwAAAWQAAAAoZ1RSQwAAAWQAAAAoYlRSQwAAAWQAAAAoY3BydAAAAYwAAAA8bWx1YwAAAAAAAAABAAAADGVuVVMAAAAIAAAAHABzAFIARwBCWFlaIAAAAAAAAG+iAAA49QAAA5BYWVogAAAAAAAAYpkAALeFAAAY2lhZWiAAAAAAAAAkoAAAD4QAALbPWFlaIAAAAAAAAPbWAAEAAAAA0y1wYXJhAAAAAAAEAAAAAmZmAADypwAADVkAABPQAAAKWwAAAAAAAAAAbWx1YwAAAAAAAAABAAAADGVuVVMAAAAgAAAAHABHAG8AbwBnAGwAZQAgAEkAbgBjAC4AIAAyADAAMQA2'), character => character.charCodeAt(0));
  return bytes.every((value, index) => value === profile[index]);
}
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) { let value = i; for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xEDB88320 ^ (value >>> 1) : value >>> 1; crcTable[i] = value >>> 0; }
function malformed(detail: string): never { throw new Error(`图片头格式无效：${detail}`); }
function ascii(bytes: Uint8Array, offset: number, length: number): string { return String.fromCharCode(...bytes.subarray(offset, offset + length)); }
function positive(width: number, height: number): ImageDimensions {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) malformed('宽高必须为正整数');
  return { width, height };
}
function crc32(bytes: Uint8Array, start: number, end: number): number {
  let value = 0xFFFFFFFF; for (let i = start; i < end; i++) value = crcTable[(value ^ bytes[i]!) & 255]! ^ (value >>> 8); return (value ^ 0xFFFFFFFF) >>> 0;
}
/** Only EXIF orientation affects decoded dimensions; other metadata stays with the decoder. */
function exifOrientation(bytes: Uint8Array): number | null {
  const start = ascii(bytes, 0, 6) === 'Exif\0\0' ? 6 : 0;
  if (bytes.length - start < 8) malformed('EXIF 头被截断');
  const order = ascii(bytes, start, 2), little = order === 'II';
  if (!little && order !== 'MM') malformed('EXIF 字节序无效');
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, bytes.byteLength - start);
  if (view.getUint16(2, little) !== 42) malformed('EXIF TIFF 标记无效');
  const offset = view.getUint32(4, little);
  if (offset === 0) return null;
  if (offset < 8 || offset > view.byteLength - 2) malformed('EXIF IFD 越界');
  const count = view.getUint16(offset, little);
  if (count > Math.floor((view.byteLength - offset - 2) / 12)) malformed('EXIF IFD 被截断');
  let orientation: number | null = null;
  for (let i = 0; i < count; i++) {
    const entry = offset + 2 + i * 12;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    if (view.getUint16(entry + 2, little) !== 3 || view.getUint32(entry + 4, little) !== 1) malformed('EXIF 方向字段无效');
    const value = view.getUint16(entry + 8, little);
    if (value < 1 || value > 8 || (orientation !== null && orientation !== value)) malformed('EXIF 方向有歧义');
    orientation = value;
  }
  return orientation;
}
function mergeOrientation(previous: number | null, next: number | null): number | null {
  if (previous !== null && next !== null && previous !== next) malformed('多个 EXIF 方向冲突'); return next ?? previous;
}
function oriented(size: ImageDimensions, orientation: number | null, reasons?: Set<string>): ImageDimensions {
  if (orientation && orientation !== 1) reasons?.add('图片含 EXIF 旋转或镜像方向，需要应用方向后保存');
  return orientation !== null && orientation >= 5 ? { width: size.height, height: size.width } : size;
}

function png(bytes: Uint8Array, reasons?: Set<string>): ImageDimensions {
  if (bytes.length < 45 || pngSignature.some((value, i) => bytes[i] !== value)) malformed('PNG 签名不匹配');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8, size: ImageDimensions | null = null, imageBytes = 0, sawImage = false, imageEnded = false, orientation: number | null = null;
  while (offset < bytes.length) {
    if (bytes.length - offset < 12) malformed('PNG 块被截断');
    const length = view.getUint32(offset), end = offset + 12 + length, kind = ascii(bytes, offset + 4, 4), data = offset + 8;
    if (end > bytes.length || length > 0x7FFFFFFF || !/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(kind)) malformed('PNG 块长度或类型无效');
    if (crc32(bytes, offset + 4, data + length) !== view.getUint32(data + length)) malformed(`PNG ${kind} CRC 校验失败`);
    if (kind === 'acTL' || kind === 'fcTL' || kind === 'fdAT') throw new Error('不支持动画 PNG，请上传静态图片');
    if (!size && kind !== 'IHDR') malformed('PNG 首块必须为 IHDR');
    if (kind === 'IHDR') {
      if (size || offset !== 8 || length !== 13) malformed('PNG IHDR 重复或无效');
      size = positive(view.getUint32(data), view.getUint32(data + 4));
      const depth = bytes[data + 8]!, color = bytes[data + 9]!, depths: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      if (!depths[color]?.includes(depth) || bytes[data + 10] !== 0 || bytes[data + 11] !== 0 || ![0, 1].includes(bytes[data + 12]!)) malformed('PNG 色彩或压缩参数不支持');
    } else if (kind === 'IDAT') {
      if (imageEnded) malformed('PNG IDAT 块不连续'); imageBytes += length; sawImage = true;
    } else {
      if (sawImage) imageEnded = true;
      if (['iCCP', 'gAMA', 'cHRM', 'cICP'].includes(kind)) reasons?.add('图片含自定义色彩描述，需要转换为 sRGB');
      if (kind === 'eXIf') orientation = mergeOrientation(orientation, exifOrientation(bytes.subarray(data, data + length)));
      if (kind === 'IEND') {
        if (length !== 0 || !sawImage || !imageBytes || end !== bytes.length) malformed('PNG 结束块或图像数据无效'); return oriented(size!, orientation, reasons);
      }
      if (/^[A-Z]/.test(kind) && !['PLTE'].includes(kind)) malformed(`不支持 PNG 关键块 ${kind}`);
    }
    offset = end;
  }
  return malformed('PNG 缺少 IEND');
}

function jpeg(bytes: Uint8Array, reasons?: Set<string>): ImageDimensions {
  if (bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) malformed('JPEG 签名不匹配');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2, size: ImageDimensions | null = null, inScan = false, sawScan = false, orientation: number | null = null;
  while (offset < bytes.length) {
    if (inScan) { while (offset < bytes.length && bytes[offset] !== 0xFF) offset++; }
    if (offset >= bytes.length || bytes[offset++] !== 0xFF) malformed('JPEG 标记无效');
    while (offset < bytes.length && bytes[offset] === 0xFF) offset++;
    if (offset >= bytes.length) malformed('JPEG 标记被截断');
    const marker = bytes[offset++]!;
    if (inScan && (marker === 0 || (marker >= 0xD0 && marker <= 0xD7))) continue;
    inScan = false;
    if (marker === 0xD9) { if (!size || !sawScan || offset !== bytes.length) malformed('JPEG 结束标记无效或包含多个图像'); return oriented(size, orientation, reasons); }
    if (marker === 0xD8 || marker === 0 || (marker >= 0xD0 && marker <= 0xD7) || marker === 1) malformed('JPEG 有歧义或非静态图像');
    if (offset + 2 > bytes.length) malformed('JPEG 段长度被截断');
    const length = view.getUint16(offset), end = offset + length, data = offset + 2;
    if (length < 2 || end > bytes.length) malformed('JPEG 段越界');
    const frame = marker >= 0xC0 && marker <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(marker);
    if (frame) {
      if (![0xC0, 0xC1, 0xC2].includes(marker)) malformed('仅支持基线、扩展顺序或渐进 JPEG');
      if (size || length < 8 || bytes[data] !== 8) malformed('JPEG 帧重复或位深不支持');
      const components = bytes[data + 5]!;
      if (![1, 3, 4].includes(components) || length !== 8 + components * 3) malformed('JPEG 颜色分量无效');
      if (components === 4) reasons?.add('CMYK JPEG 需要转换为 sRGB');
      size = positive(view.getUint16(data + 3), view.getUint16(data + 1));
    } else if (marker === 0xDA) {
      if (!size || length < 6 || bytes[data]! < 1 || bytes[data]! > 4 || length !== 6 + bytes[data]! * 2) malformed('JPEG 扫描头无效');
      sawScan = true; inScan = true;
    } else if (marker === 0xDC) malformed('不支持延后声明尺寸的 JPEG');
    else if (marker === 0xE2 && ascii(bytes, data, 12) === 'ICC_PROFILE\0') {
      if (bytes[data + 12] !== 1 || bytes[data + 13] !== 1 || !standardSrgbProfile(bytes.subarray(data + 14, end))) reasons?.add('图片含自定义 ICC 色彩描述，需要转换为 sRGB');
    }
    else if (marker === 0xE1 && ascii(bytes, data, 6) === 'Exif\0\0') orientation = mergeOrientation(orientation, exifOrientation(bytes.subarray(data, end)));
    else if (![0xC4, 0xDB, 0xDD, 0xFE].includes(marker) && (marker < 0xE0 || marker > 0xEF)) malformed(`不支持 JPEG 标记 ${marker.toString(16)}`);
    offset = end;
  }
  return malformed('JPEG 缺少结束标记');
}

function webp(bytes: Uint8Array, reasons?: Set<string>): ImageDimensions {
  if (bytes.length < 20 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') malformed('WebP 签名不匹配');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) + 8 !== bytes.length) malformed('WebP RIFF 长度不匹配');
  let offset = 12, size: ImageDimensions | null = null, extended: ImageDimensions | null = null, orientation: number | null = null;
  const chunks = new Set<string>();
  while (offset < bytes.length) {
    if (bytes.length - offset < 8) malformed('WebP 块被截断');
    const kind = ascii(bytes, offset, 4), length = view.getUint32(offset + 4, true), data = offset + 8, end = data + length + (length & 1);
    if (end > bytes.length || !/^[\x20-\x7e]{4}$/.test(kind)) malformed('WebP 块越界或类型无效');
    if (kind === 'ANIM' || kind === 'ANMF') throw new Error('不支持动画 WebP，请上传静态图片');
    if (chunks.has(kind)) malformed(`WebP 块 ${kind} 重复`); chunks.add(kind);
    if (kind === 'VP8X') {
      if (offset !== 12 || length !== 10 || bytes[data]! & 0xC1 || bytes[data + 1] || bytes[data + 2] || bytes[data + 3]) malformed('WebP 扩展头无效');
      if (bytes[data]! & 0x02) throw new Error('不支持动画 WebP，请上传静态图片');
      const uint24 = (at: number) => bytes[at]! + bytes[at + 1]! * 256 + bytes[at + 2]! * 65536;
      extended = positive(uint24(data + 4) + 1, uint24(data + 7) + 1);
    } else if (kind === 'VP8 ') {
      if (size || length < 10 || bytes[data]! & 1 || !(bytes[data]! & 0x10) || ascii(bytes, data + 3, 3) !== '\x9d\x01\x2a') malformed('WebP VP8 关键帧头无效');
      const width = view.getUint16(data + 6, true), height = view.getUint16(data + 8, true);
      if (width & 0xC000 || height & 0xC000) malformed('不支持 WebP VP8 缩放头'); size = positive(width, height);
    } else if (kind === 'VP8L') {
      if (size || length < 5 || bytes[data] !== 0x2F) malformed('WebP 无损头无效');
      const bits = view.getUint32(data + 1, true); if (bits >>> 29) malformed('WebP 无损版本不支持');
      size = positive((bits & 0x3FFF) + 1, ((bits >>> 14) & 0x3FFF) + 1);
    } else if (kind === 'ICCP') { if (!standardSrgbProfile(bytes.subarray(data, data + length))) reasons?.add('图片含自定义 ICC 色彩描述，需要转换为 sRGB'); }
    else if (kind === 'EXIF') orientation = mergeOrientation(orientation, exifOrientation(bytes.subarray(data, data + length)));
    else if (!['ICCP', 'ALPH', 'XMP '].includes(kind)) malformed(`不支持 WebP 块 ${kind}`);
    if (kind !== 'VP8 ' && kind !== 'VP8L' && kind !== 'VP8X' && !extended) malformed('WebP 元数据缺少扩展头');
    offset = end;
  }
  if (!size || (extended && (extended.width !== size.width || extended.height !== size.height))) malformed('WebP 图像尺寸与画布不一致');
  return oriented(size, orientation, reasons);
}

/** Parse bounded container metadata, before allocating decoded pixel buffers. Actual decoding still follows. */
export function inspectImageHeader(bytes: Uint8Array, expectedMediaType: string): ImageDimensions {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) malformed('没有图片字节');
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error('单张图片不能超过 5 MiB');
  if (expectedMediaType === 'image/png') return png(bytes);
  if (expectedMediaType === 'image/jpeg') return jpeg(bytes);
  if (expectedMediaType === 'image/webp') return webp(bytes);
  throw new Error('仅支持静态 PNG、JPEG 或 WebP 图片');
}
export function validateImageHeader(bytes: Uint8Array, expectedMediaType: string, expectedDimensions?: ImageDimensions): ImageDimensions {
  const size = inspectImageHeader(bytes, expectedMediaType);
  if (size.width > MAX_DIMENSION || size.height > MAX_DIMENSION) throw new Error('图片单边不能超过 4096 像素');
  if (size.width * size.height > MAX_PIXELS) throw new Error('图片不能超过 1600 万像素');
  if (expectedDimensions && (size.width !== expectedDimensions.width || size.height !== expectedDimensions.height)) throw new Error('图片头尺寸与素材记录不匹配');
  return size;
}

/** Validated container facts used to offer an explicit normalization choice on upload. */
export function inspectImageImport(bytes: Uint8Array, mediaType: string): ImageImportInfo {
  validateImageHeader(bytes, mediaType);
  const reasons = new Set<string>();
  const size = mediaType === 'image/png' ? png(bytes, reasons) : mediaType === 'image/jpeg' ? jpeg(bytes, reasons) : webp(bytes, reasons);
  return { ...size, normalizationReasons: [...reasons] };
}
