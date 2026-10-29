import Konva from 'konva';
import { stringToArray } from 'konva/lib/shapes/Text.js';
import { assertPosterScene, BUILTIN_FONTS, clonePoster, effectivePageSize, fontFamilyFor, type LocalAssetBytes, type PosterDraftScene, pathCommands } from '@unidocs/doctype-poster';
import { embeddedFontSources, imageMaskRadius, missingGlyphs, pageFontIds, pageResourceKey, polygonPoints, PosterText, acquirePageResources, textConfig, textOverflows } from './render.js';
import { BUILTIN_FONT_ASSETS } from './font-assets.js';
import type { LegacyText as TextElement } from './legacy-types.js';
import { commandsData } from './render-v4.js';
import { svgPaint } from './paint-render.js';
import { visiblePageElements } from './font-resources.js';
import { createPdfExportJob, assertSinglePdfDownload } from './pdf-export-job.js';
import { normalizePdfSettings } from './print-settings.js';

const encoder = new TextEncoder(), MAX_BYTES = 16 * 1024 * 1024;
export const SVG_WORK_MEMORY_BYTES = 64 * 1024 * 1024;
const xml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
const color = (value: string) => value === 'transparent' ? 'none' : value;
const number = (value: number) => String(Math.round(value * 1e6) / 1e6);
const dataUrl = (bytes: Uint8Array, type: string) => {
  let value = ''; for (let at = 0; at < bytes.length; at += 32768) value += String.fromCharCode(...bytes.subarray(at, at + 32768));
  return `data:${type};base64,${btoa(value)}`;
};

/** Snapshot only the selected pages' image sources before loading fonts or decoding. */
function ownExportBytes(scene: PosterDraftScene, bytes: LocalAssetBytes, pageIds: readonly string[]): LocalAssetBytes {
  const owned: LocalAssetBytes = Object.create(null);
  for (const pageId of pageIds) for (const { element } of visiblePageElements(scene, pageId)) {
    if (element.type !== 'image' || !element.assetId || owned[element.assetId]) continue;
    const source = bytes[element.assetId];
    if (!(source instanceof Uint8Array) || source.byteLength !== scene.assets[element.assetId].byteLength) throw new Error(`素材字节缺失或长度不符：${element.assetId}`);
    owned[element.assetId] = new Uint8Array(source);
  }
  if (scene.schemaVersion === 4) for (const [id, source] of Object.entries(scene.fontSources)) {
    if (!bytes[id] || bytes[id].byteLength !== source.byteLength) throw new Error('字体原始字节缺失：' + id);
    owned[id] = new Uint8Array(bytes[id]);
  }
  return owned;
}

/** Only verified variable assets can serve multiple weights from one CSS source. */
const variableFontRanges: Readonly<Record<string, readonly [number, number]>> = {
  'NotoSerifSC-Variable.subset.woff2': [400, 700],
};
function svgFontFaces(fontIds: Iterable<string>, append: (...parts: string[]) => void): void {
  const sources = embeddedFontSources(), faces: { fontId: string; source: string; minWeight: number; maxWeight: number }[] = [];
  for (const fontId of fontIds) {
    const font = BUILTIN_FONTS[fontId], asset = BUILTIN_FONT_ASSETS[fontId], source = sources.get(fontId);
    if (!source) throw new Error(`内置字体字节缺失：${fontId}`);
    const range = variableFontRanges[asset.file];
    const shared = range && font.weight >= range[0] && font.weight <= range[1] ? faces.find(face => {
      const otherFont = BUILTIN_FONTS[face.fontId], otherAsset = BUILTIN_FONT_ASSETS[face.fontId];
      return font.family === otherFont.family && font.style === otherFont.style && font.digest === otherFont.digest && source === face.source
        && asset.file === otherAsset.file && asset.module === otherAsset.module && asset.mediaType === otherAsset.mediaType && asset.format === otherAsset.format;
    }) : undefined;
    if (shared) { shared.minWeight = Math.min(shared.minWeight, font.weight); shared.maxWeight = Math.max(shared.maxWeight, font.weight); }
    else faces.push({ fontId, source, minWeight: font.weight, maxWeight: font.weight });
  }
  for (const { fontId, source, minWeight, maxWeight } of faces) {
    const font = BUILTIN_FONTS[fontId], asset = BUILTIN_FONT_ASSETS[fontId];
    const weight = minWeight === maxWeight ? String(minWeight) : `${minWeight} ${maxWeight}`;
    append(`@font-face{font-family:'${font.family}';font-style:${font.style};font-weight:${weight};src:url(data:${asset.mediaType};base64,`, source, `) format('${asset.format}');}`);
  }
}

/** Preserve the exact line breaks and baseline metrics used by the canvas renderer. */
function svgText(scene: PosterDraftScene, element: TextElement, reserve: (characters: number) => void, unboundedHeight = false): string {
  const config = textConfig(scene, element); if (unboundedHeight) delete config.height;
  const measure = new PosterText(config);
  try {
    const lines = measure.textArr, lineHeight = element.fontSize * element.lineHeight, metrics = measure.measureSize('M');
    const top = element.verticalAlign === 'middle' ? (element.height - lines.length * lineHeight) / 2 : element.verticalAlign === 'bottom' ? element.height - lines.length * lineHeight : 0;
    const baseline = Konva.legacyTextRendering ? lineHeight / 2 : (metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2 + lineHeight / 2;
    const fragments: string[] = [];
    const append = (value: string) => { reserve(value.length); fragments.push(value); };
    lines.forEach((line, index) => {
      let x = element.align === 'center' ? (element.width - line.width) / 2 : element.align === 'right' ? element.width - line.width : 0;
      const start = x, y = top + baseline + index * lineHeight;
      const attrs = `y="${number(y)}" fill="${color(element.fill)}"${element.outline ? ` stroke="${color(element.outline.color)}" stroke-width="${element.outline.width}" stroke-miterlimit="2" paint-order="stroke fill"` : ''} font-family="${xml(fontFamilyFor(element.fontId))}" font-size="${element.fontSize}" font-weight="${scene.fonts[element.fontId]?.weight ?? 400}" font-style="${element.italic ? 'italic' : 'normal'}"${Konva.legacyTextRendering ? ' dominant-baseline="central"' : ''}`;
      if (element.letterSpacing) {
        for (const character of stringToArray(line.text)) {
          append(`<text x="${number(x)}" ${attrs} xml:space="preserve">${xml(character)}</text>`);
          x += measure.measureSize(character).width + element.letterSpacing;
        }
      } else append(`<text x="${number(x)}" ${attrs} xml:space="preserve">${xml(line.text)}</text>`);
      for (const offset of [element.underline ? (Konva.legacyTextRendering ? Math.round(element.fontSize / 2) : Math.round(element.fontSize / 4)) : null, element.strikethrough ? (Konva.legacyTextRendering ? 0 : -Math.round(element.fontSize / 4)) : null]) {
        if (offset !== null) append(`<line x1="${number(start)}" y1="${number(y + offset)}" x2="${number(start + Math.round(line.width))}" y2="${number(y + offset)}" stroke="${color(element.fill)}" stroke-width="${number(element.fontSize / 15)}"/>`);
      }
    });
    return fragments.join('');
  } finally { measure.destroy(); }
}

/** Self-contained SVG: vector shapes/text, embedded fonts and full-resolution image bytes. */
export async function exportSvg(scene: PosterDraftScene, bytes: LocalAssetBytes, pageId = scene.pageOrder[0], options: { archive?: boolean; workMemoryBytes?: number; signal?: AbortSignal; onWorkBytes?(bytes: number): void } = {}): Promise<Uint8Array<ArrayBuffer>> {
  assertPosterScene(scene);
  // Async image preparation must not combine old geometry with a newly resized page.
  scene = clonePoster(scene);
  const page = scene.pages[pageId]; if (!page) throw new Error('页面不存在');
  bytes = ownExportBytes(scene, bytes, [pageId]);
  const ownedByteLength = Object.values(bytes).reduce((sum, value) => sum + value.byteLength, 0);
  // Archive callers reserve their source snapshots and earlier compressed pages first.
  // This accounts for explicit SVG strings/encoding buffers, not total browser heap.
  const workMemoryBytes = options.workMemoryBytes ?? SVG_WORK_MEMORY_BYTES;
  if (!Number.isSafeInteger(workMemoryBytes) || workMemoryBytes <= 0 || workMemoryBytes > SVG_WORK_MEMORY_BYTES) throw new Error('SVG 生成工作内存预算无效');
  const resources = await acquirePageResources(scene, bytes, pageId, { priority: 'export', signal: options.signal });
  try {
    options.signal?.throwIfAborted();
    if (pageResourceKey(scene, bytes, pageId) !== resources.key) throw new Error('导出期间素材发生变化，请重试');
    const missing = missingGlyphs(scene, pageId, resources.textLayouts);
    if (missing.length) throw new Error(`所选字体不支持这些字符：${missing.slice(0, 12).join(' ')}。请打开设计检查，定位并更换字体或字符后导出。`);
    if (textOverflows(scene, pageId, resources.textLayouts).length) throw new Error('存在溢出的文字，请扩大文本框或减小字号再导出');
    const defs: string[] = [], imageIds = new Map<string, string>(); let definitionCharacters = 0, contentCharacters = 0;
    const checkWork = (characters = 0, bytes = 0) => {
      const needed = ownedByteLength + (definitionCharacters + contentCharacters + characters) * 6 + bytes;
      if (needed > workMemoryBytes) throw new Error('SVG 生成超过 64 MiB 工作内存预算，请减少图片或改用 PNG');
      options.onWorkBytes?.(needed);
    };
    const reserveContent = (characters: number) => { checkWork(characters); contentCharacters += characters; };
    const appendDef = (...parts: string[]) => {
      const characters = parts.reduce((sum, part) => sum + part.length, 0); checkWork(characters);
      definitionCharacters += characters; defs.push(parts.join(''));
    };
    if (scene.schemaVersion !== 4) { appendDef('<style>'); svgFontFaces(pageFontIds(scene, pageId), appendDef); appendDef('</style>'); }
    const visit = async (id: string): Promise<string> => {
      options.signal?.throwIfAborted();
      const element = scene.elements[id]; if (element.hidden || element.opacity === 0) return '';
      const { width, height } = element, contentBefore = contentCharacters;
      let content = '';
      if (element.type === 'group') { const children: string[] = []; for (const child of element.childIds) children.push(await visit(child)); content = children.join(''); }
      else if (element.type === 'text' && 'defaultStyle' in element) {
        const layout = resources.textLayouts.get(id); if (!layout) throw new Error('文字排版资源尚未就绪：' + id);
        content = layout.paths.map((path, index) => {
          const fill = svgPaint(element.runs[path.runIndex].style.fill, element, 'poster:paint:' + id + ':' + index, appendDef);
          return '<path d="' + commandsData(path.commands) + '" fill="' + fill + '"' + (element.outline ? ' stroke="' + color(element.outline.color) + '" stroke-width="' + element.outline.width + '" stroke-miterlimit="2" paint-order="stroke fill"' : '') + '/>';
        }).join('');
      } else if (element.type === 'text') content = svgText(scene, element, reserveContent);
      else if (element.type === 'shape') {
        const attrs = `fill="${svgPaint(element.fill, element, `poster:fill:${id}`, appendDef)}" stroke="${svgPaint(element.stroke, element, `poster:stroke:${id}`, appendDef)}" stroke-width="${element.strokeWidth}"`;
        if (element.kind === 'rect') content = `<rect width="${width}" height="${height}" rx="${Math.min(element.cornerRadius, width / 2, height / 2)}" ${attrs}/>`;
        else if (element.kind === 'ellipse') content = `<ellipse cx="${width / 2}" cy="${height / 2}" rx="${width / 2}" ry="${height / 2}" ${attrs}/>`;
        else if (element.kind === 'line') content = `<line x1="0" y1="0" x2="${width}" y2="${height}" ${attrs}/>`;
        else content = `<polygon points="${polygonPoints(element.kind, width, height).map(number).join(' ')}" ${attrs}/>`;
      } else if (element.type === 'path' && 'geometry' in element) {
        content = '<path d="' + commandsData(pathCommands(element.geometry)) + '" fill="' + svgPaint(element.fill, element, 'poster:fill:' + id, appendDef) + '" stroke="' + svgPaint(element.stroke, element, 'poster:stroke:' + id, appendDef) + '" stroke-width="' + element.strokeWidth + '" stroke-linecap="' + element.lineCap + '" stroke-linejoin="' + element.lineJoin + '" stroke-miterlimit="' + element.miterLimit + '" fill-rule="' + element.fillRule + '"/>';
      } else if (element.type === 'path') {
        content = `<${element.closed ? 'polygon' : 'polyline'} points="${element.points.map(number).join(' ')}" fill="${element.closed ? color(element.fill) : 'none'}" stroke="${color(element.stroke)}" stroke-width="${element.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`;
      } else if (element.assetId) {
        const asset = scene.assets[element.assetId], prepared = resources.imageSources.get(id); if (!prepared) throw new Error('图片素材缺失');
        const key = prepared.variantKey;
        let imageId = imageIds.get(key);
        if (!imageId) {
          imageId = `poster:image:${imageIds.size}`; imageIds.set(key, imageId);
          const source = prepared.source;
          const prefix = `<image id="${imageId}" width="${asset.width}" height="${asset.height}" href="`, suffix = '"/>';
          let href: string;
          if (source instanceof HTMLCanvasElement) {
            // The browser's encoder returns a Blob first; inspect its real size before
            // allocating our PNG bytes, binary string and embedded base64 string.
            const blob = await new Promise<Blob>((resolve, reject) => source.toBlob(value => value ? resolve(value) : reject(new Error('SVG 图片编码失败')), 'image/png'));
            options.signal?.throwIfAborted();
            checkWork(prefix.length + 'data:image/png;base64,'.length + Math.ceil(blob.size / 3) * 4 + suffix.length, blob.size * 2);
            const encoded = new Uint8Array(await blob.arrayBuffer()); options.signal?.throwIfAborted(); href = dataUrl(encoded, 'image/png');
          } else {
            const raw = bytes[element.assetId];
            checkWork(prefix.length + `data:${asset.mediaType};base64,`.length + Math.ceil(raw.length / 3) * 4 + suffix.length);
            href = dataUrl(raw, asset.mediaType);
          }
          appendDef(prefix, href, suffix);
        }
        if (element.fit === 'contain') {
          const scale = Math.min(width / asset.width, height / asset.height);
          content = `<use href="#${imageId}" transform="translate(${number((width - asset.width * scale) / 2)} ${number((height - asset.height * scale) / 2)}) scale(${number(scale)})"/>`;
        } else {
          const crop = element.crop;
          content = `<svg width="${width}" height="${height}" viewBox="${number(crop.x * asset.width)} ${number(crop.y * asset.height)} ${number(crop.width * asset.width)} ${number(crop.height * asset.height)}" preserveAspectRatio="none" overflow="hidden"><use href="#${imageId}"/></svg>`;
        }
      } else {
        const label: TextElement = { ...element, type: 'text', width: width - 36, height: 24, transform: [1, 0, 0, 1, 0, 0], text: '双击替换主视觉 · 图片占位', fontId: 'noto-regular', fontSize: 18, fill: '#fff7e7', lineHeight: 1, letterSpacing: 0, align: 'center', verticalAlign: 'top' };
        appendDef(`<clipPath id="poster:placeholder:${id}"><rect width="${width}" height="${height}"/></clipPath>`);
        content = `<g clip-path="url(#poster:placeholder:${id})"><rect width="${width}" height="${height}" fill="#e8aa70"/><circle cx="${width * .7}" cy="${height * .34}" r="${Math.min(width, height) * .23}" fill="#f8de8c"/><ellipse cx="${width * .32}" cy="${height * .76}" rx="${width * .42}" ry="${height * .45}" transform="rotate(-25 ${width * .32} ${height * .76})" fill="#6b7554"/><ellipse cx="${width * .72}" cy="${height * .87}" rx="${width * .32}" ry="${height * .44}" transform="rotate(25 ${width * .72} ${height * .87})" fill="#bb573c"/><g transform="translate(18 ${height - 48})">${scene.schemaVersion === 4 ? '' : svgText(scene, label, reserveContent, true)}</g></g>`;
      }
      if (element.type === 'image' && element.mask && element.mask !== 'rect') {
        const mask = element.mask === 'ellipse' ? `<ellipse cx="${width / 2}" cy="${height / 2}" rx="${width / 2}" ry="${height / 2}"/>` : element.mask === 'rounded' ? `<rect width="${width}" height="${height}" rx="${imageMaskRadius(width, height)}"/>` : `<polygon points="${polygonPoints(element.mask, width, height).map(number).join(' ')}"/>`;
        appendDef(`<clipPath id="poster:mask:${id}">${mask}</clipPath>`);
        content = `<g clip-path="url(#poster:mask:${id})">${content}</g>`;
      }
      if (element.shadow) {
        const shadow = element.shadow;
        if (element.type === 'text') {
          // Canvas composites a translucent shadow and its glyphs separately.
          // A single feDropShadow followed by group opacity loses the shadow under glyphs.
          appendDef(`<g id="poster:glyphs:${id}">`, content, `</g><filter id="poster:shadow:${id}" x="-400%" y="-400%" width="900%" height="900%" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceAlpha" stdDeviation="${shadow.blur / 2}"/><feOffset dx="${shadow.offsetX}" dy="${shadow.offsetY}" result="offset"/><feFlood flood-color="${shadow.color}"/><feComposite in2="offset" operator="in"/></filter>`);
          content = `<use href="#poster:glyphs:${id}" opacity="${element.opacity}" filter="url(#poster:shadow:${id})"/><use href="#poster:glyphs:${id}" opacity="${element.opacity}"/>`;
        } else {
          appendDef(`<filter id="poster:shadow:${id}" x="-400%" y="-400%" width="900%" height="900%" color-interpolation-filters="sRGB"><feDropShadow dx="${shadow.offsetX}" dy="${shadow.offsetY}" stdDeviation="${shadow.blur / 2}" flood-color="${shadow.color}"/></filter>`);
          content = `<g filter="url(#poster:shadow:${id})">${content}</g>`;
        }
      }
      if (element.type === 'text' && element.background) {
        const { color: fill, padding, cornerRadius } = element.background;
        // Konva applies the element opacity to its background and text independently.
        content = `<rect opacity="${element.opacity}" x="${-padding}" y="${-padding}" width="${width + padding * 2}" height="${height + padding * 2}" rx="${Math.min(cornerRadius, (width + padding * 2) / 2, (height + padding * 2) / 2)}" fill="${color(fill)}"/>${element.shadow ? content : `<g opacity="${element.opacity}">${content}</g>`}`;
      }
      const value = `<g id="${id}"${'blendMode' in element && element.blendMode !== 'normal' ? ` style="mix-blend-mode:${element.blendMode}"` : ''} transform="matrix(${element.transform.map(number).join(' ')})" opacity="${element.type === 'text' && (element.background || element.shadow) ? 1 : element.opacity}"><title>${xml(element.name)}</title>${content}</g>`;
      // Descendants/text fragments are already reserved. Account for wrappers here,
      // or release glyphs moved into defs after their temporary overlap was checked.
      reserveContent(value.length - (contentCharacters - contentBefore)); return value;
    };
    const fragments: string[] = []; for (const id of page.childIds) fragments.push(await visit(id));
    const content = fragments.join('');
    const families = scene.schemaVersion === 4 ? '' : [...new Set([...pageFontIds(scene, pageId)].map(id => BUILTIN_FONTS[id].family))].join(', ');
    const metadata = scene.schemaVersion === 4 ? 'Poster SVG export. Text is preserved as paths from the shared layout engine; editable text remains in the .poster document.' : `Poster SVG export. Embedded fonts (${xml(families)}) are licensed under SIL Open Font License 1.1.`;
    const size = effectivePageSize(scene, pageId);
    const pageFill = svgPaint(page.background, size, 'poster:page-fill', appendDef);
    const prefix = `<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}" viewBox="0 0 ${size.width} ${size.height}" overflow="hidden"><title>${xml(page.name)}</title><metadata>${metadata}</metadata><defs>`;
    const middle = `<clipPath id="poster:page-clip"><rect width="${size.width}" height="${size.height}"/></clipPath></defs><g clip-path="url(#poster:page-clip)"><rect width="100%" height="100%" fill="${pageFill}"/>`, suffix = '</g></svg>';
    reserveContent(prefix.length + middle.length + suffix.length);
    const result = encoder.encode(`${prefix}${defs.join('')}${middle}${content}${suffix}`);
    if (!options.archive && result.length > MAX_BYTES) throw new Error('SVG 导出超过 16 MiB，请减少图片或改用 PNG');
    return result;
  } finally { resources.release(); }
}

export interface RasterPdfPage { width: number; height: number; jpeg: Uint8Array }
/** Minimal PDF 1.4 writer. Each page contains one opaque sRGB JPEG at 96 pixels/inch. */
export function createRasterPdf(pages: readonly RasterPdfPage[]): Uint8Array {
  if (!pages.length || pages.length > 20) throw new Error('PDF 需要 1–20 页');
  const chunks: Uint8Array[] = [], offsets = [0]; let length = 0;
  const append = (value: string | Uint8Array) => {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    length += bytes.length; if (length > MAX_BYTES) throw new Error('PDF 导出超过 16 MiB，请减少页数或图片'); chunks.push(bytes);
  };
  const object = (id: number, body: string, stream?: Uint8Array) => {
    offsets[id] = length; append(`${id} 0 obj\n${body}`);
    if (stream) { append('\nstream\n'); append(stream); append('\nendstream'); }
    append('\nendobj\n');
  };
  append('%PDF-1.4\n%'); append(Uint8Array.from([0xe2, 0xe3, 0xcf, 0xd3, 10]));
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${3 + index * 3} 0 R`).join(' ')}] >>`);
  pages.forEach((page, index) => {
    if (!Number.isInteger(page.width) || !Number.isInteger(page.height) || page.width < 64 || page.height < 64 || page.width > 4096 || page.height > 4096 || page.width * page.height > 16_000_000) throw new Error('PDF 页面尺寸无效');
    if (page.jpeg[0] !== 0xff || page.jpeg[1] !== 0xd8 || page.jpeg.at(-2) !== 0xff || page.jpeg.at(-1) !== 0xd9) throw new Error('PDF 图片必须是 JPEG');
    const id = 3 + index * 3, width = number(page.width * .75), height = number(page.height * .75);
    object(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Image ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R >>`);
    object(id + 1, `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>`, page.jpeg);
    const content = encoder.encode(`q\n${width} 0 0 ${height} 0 0 cm\n/Image Do\nQ\n`);
    object(id + 2, `<< /Length ${content.length} >>`, content);
  });
  const xref = length;
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const result = new Uint8Array(length); let at = 0;
  for (const chunk of chunks) { result.set(chunk, at); at += chunk.length; }
  return result;
}

export async function exportPdf(scene: PosterDraftScene, bytes: LocalAssetBytes, pageIds: readonly string[] = scene.pageOrder, options: { quality?: number; signal?: AbortSignal } = {}): Promise<Uint8Array<ArrayBuffer>> {
  const job = createPdfExportJob({ scene, bytes, pageIds, title: 'Poster', settings: normalizePdfSettings({ photoQuality: options.quality ?? .9 }) }, { signal: options.signal });
  try {
    const plan = await job.ready; assertSinglePdfDownload(plan);
    const file = await plan.acquireBatch(0, options.signal);
    // The compatibility API transfers its final buffer to its caller. UI Host
    // downloads use the plan lease directly and retain it until Host settles.
    try { return file.bytes; } finally { file.release(); }
  } finally { job.release(); }
}
