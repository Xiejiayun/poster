import { BUILTIN_FONTS, fontFallbackId, type PosterDraftScene, type PosterElement, type TextElement } from '@unidocs/doctype-poster';
import { Inflate } from 'fflate';
import { BUILTIN_FONT_ASSETS } from './font-assets.js';

interface FontSource { bytes: Uint8Array<ArrayBuffer>; base64: string; characters: ReadonlySet<number> }
interface FontModule { base64: string; characters: number[]; encoding?: string; byteLength?: number }
const MAX_FONT_BYTES = 4 * 1024 * 1024;
export interface VisiblePageElement { id: string; pageId: string; element: PosterElement }
export interface PreparedPageFonts { fontIds: ReadonlySet<string>; readyVersion: number }

// The eight immutable identities share seven byte modules. Keep byte decoding,
// verification and character coverage shared while loading each explicit weight.
const sourceLoads = new Map<string, Promise<FontSource>>();
const sourceRetries = new Map<string, number>();
const fontLoads = new Map<string, Promise<void>>();
const loadedFonts = new Map<string, FontSource>();
const fontSources = new Map<string, string>();
let readyVersion = 0;

export function embeddedFontSources(): ReadonlyMap<string, string> { return fontSources; }
export function fontReadyVersion(): number { return readyVersion; }

function decodeFontModule(module: FontModule): { bytes: Uint8Array<ArrayBuffer>; base64: string } {
  if (typeof module.base64 !== 'string' || !module.base64.length || module.base64.length > Math.ceil(MAX_FONT_BYTES / 3) * 4) throw new RangeError('字体传输大小无效');
  if (module.encoding !== undefined && module.encoding !== 'deflate') throw new Error('字体传输编码无效');
  if (module.encoding === 'deflate' && (!Number.isSafeInteger(module.byteLength) || module.byteLength! <= 0 || module.byteLength! > MAX_FONT_BYTES)) throw new RangeError('字体解压大小无效');
  const transported = Uint8Array.from(atob(module.base64), character => character.charCodeAt(0));
  if (!transported.length || transported.length > MAX_FONT_BYTES) throw new RangeError('字体传输大小无效');
  // Old fixtures and bundles carry the original bytes directly.
  if (module.encoding === undefined) return { bytes: transported, base64: module.base64 };
  const bytes = new Uint8Array(module.byteLength!); let written = 0;
  // inflateSync with a fixed output silently truncates extra data. Small input
  // chunks bound temporary expansion, and the callback enforces the real size.
  const inflater = new Inflate(chunk => {
    if (written + chunk.length > bytes.length) throw new RangeError('字体实际解压大小超过声明上限');
    bytes.set(chunk, written); written += chunk.length;
  });
  for (let offset = 0; offset < transported.length; offset += 1024) inflater.push(transported.subarray(offset, Math.min(offset + 1024, transported.length)), offset + 1024 >= transported.length);
  if (written !== bytes.length) throw new Error('字体实际解压长度不一致');
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  return { bytes, base64: btoa(binary) };
}

/** Visit each visible descendant once, including groups and image placeholders. */
export function visiblePageElements(scene: PosterDraftScene, pageId?: string): VisiblePageElement[] {
  const result: VisiblePageElement[] = [];
  for (const id of pageId === undefined ? scene.pageOrder : [pageId]) {
    const page = scene.pages[id]; if (!page) throw new Error('页面不存在');
    const pending = [...page.childIds].reverse();
    while (pending.length) {
      const elementId = pending.pop()!, element = scene.elements[elementId];
      if (!element) throw new Error(`图层不存在：${elementId}`);
      if (element.hidden || element.opacity === 0) continue;
      result.push({ id: elementId, pageId: id, element });
      if (element.type === 'group') for (let index = element.childIds.length - 1; index >= 0; index--) pending.push(element.childIds[index]);
    }
  }
  return result;
}

function loadSource(fontId: string): Promise<FontSource> {
  const font = BUILTIN_FONTS[fontId], asset = BUILTIN_FONT_ASSETS[fontId];
  if (!font || !asset) throw new Error(`未知内置字体：${fontId}`);
  const key = `${asset.module}:${font.digest}`;
  let load = sourceLoads.get(key);
  if (!load) {
    const retry = sourceRetries.get(key) ?? 0;
    const pending = (async (): Promise<FontSource> => {
      // The Host serves bundle modules over HTTP(S). A new URL avoids the
      // browser's cached rejection after an earlier failed module delivery.
      const path = `./${asset.module}${retry ? `?retry=${retry}` : ''}`;
      let module: FontModule;
      try { module = await import(/* @vite-ignore */ path); }
      catch (cause) {
        throw new Error(`内置字体模块加载失败：${font.family}，请重试。`, { cause });
      }
      let decoded: ReturnType<typeof decodeFontModule>;
      try { decoded = decodeFontModule(module); }
      catch (cause) { throw new Error(`内置字体解码失败：${font.family}，请重试。`, { cause }); }
      const { bytes, base64 } = decoded;
      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
      if (digest !== font.digest) throw new Error(`内置字体校验失败：${font.family}，请重新构建 View`);
      return { bytes, base64, characters: new Set<number>(module.characters) };
    })();
    const tracked = pending.catch(error => {
      if (sourceLoads.get(key) === tracked) { sourceLoads.delete(key); sourceRetries.set(key, retry + 1); }
      throw error;
    });
    sourceLoads.set(key, tracked); load = tracked;
  }
  return load;
}

function loadFont(fontId: string): Promise<void> {
  let load = fontLoads.get(fontId);
  if (!load) {
    const pending = (async () => {
      const source = await loadSource(fontId), font = BUILTIN_FONTS[fontId];
      const face = await new FontFace(font.family, source.bytes.buffer, { weight: String(font.weight), style: font.style }).load();
      document.fonts.add(face);
      loadedFonts.set(fontId, source); fontSources.set(fontId, source.base64); readyVersion++;
    })();
    const tracked = pending.catch(error => { if (fontLoads.get(fontId) === tracked) fontLoads.delete(fontId); throw error; });
    fontLoads.set(fontId, tracked); load = tracked;
  }
  return load;
}

function needsFallback(element: TextElement, covered: ReadonlySet<number>): boolean {
  return [...element.text].some(character => !/\s/u.test(character) && !covered.has(character.codePointAt(0)!));
}

/** The primary must be ready before its character coverage can select a fallback. */
export function textFontIds(element: TextElement): string[] {
  const fallbackId = fontFallbackId(element.fontId), source = loadedFonts.get(element.fontId);
  if (!source) throw new Error('请先等待内置字体加载完成');
  return fallbackId !== element.fontId && needsFallback(element, source.characters) ? [element.fontId, fallbackId] : [element.fontId];
}

export function textFontsReady(element: TextElement): boolean {
  return loadedFonts.has(element.fontId) && textFontIds(element).every(id => loadedFonts.has(id));
}

export function missingTextGlyphs(element: TextElement): string[] {
  if (!textFontsReady(element)) throw new Error('字体尚未就绪，暂时无法完成浏览器文字检查');
  const sources = textFontIds(element).map(id => loadedFonts.get(id)!);
  return [...new Set([...element.text].filter(character => !/\s/u.test(character) && !sources.some(source => source.characters.has(character.codePointAt(0)!))))];
}

function usedFontIds(elements: readonly VisiblePageElement[]): Set<string> {
  const result = new Set<string>();
  for (const { element } of elements) {
    if (element.type === 'text') textFontIds(element).forEach(id => result.add(id));
    if (element.type === 'image' && !element.assetId) result.add('noto-regular');
  }
  return result;
}

export function pageFontIds(scene: PosterDraftScene, pageId: string): Set<string> { return usedFontIds(visiblePageElements(scene, pageId)); }

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('字体加载已取消', 'AbortError');
}

/** Cancellation belongs to the waiter; other pages can still use the shared load. */
async function waitForFonts(fontIds: Iterable<string>, signal?: AbortSignal): Promise<void> {
  checkAborted(signal);
  const loading = Promise.all([...fontIds].map(loadFont));
  if (!signal) { await loading; return; }
  await new Promise<void>((resolve, reject) => {
    const abort = () => reject(new DOMException('字体加载已取消', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    void loading.then(() => { signal.removeEventListener('abort', abort); resolve(); }, error => { signal.removeEventListener('abort', abort); reject(error); });
    if (signal.aborted) abort();
  });
  checkAborted(signal);
}

export async function preparePageFonts(scene: PosterDraftScene, pageId?: string, options: { signal?: AbortSignal } = {}): Promise<PreparedPageFonts> {
  checkAborted(options.signal);
  const elements = visiblePageElements(scene, pageId), primary = new Set<string>();
  for (const { element } of elements) {
    if (element.type === 'text') primary.add(element.fontId);
    if (element.type === 'image' && !element.assetId) primary.add('noto-regular');
  }
  await waitForFonts(primary, options.signal);
  const fontIds = usedFontIds(elements);
  await waitForFonts(fontIds, options.signal);
  return { fontIds, readyVersion };
}

/** Explicit all-font preparation remains available for full-catalog verification. */
export async function prepareFonts(): Promise<void> { await waitForFonts(Object.keys(BUILTIN_FONTS)); }
