/** Explicit native lifetimes; all modules are compiled by the owning runtime loader. */
export type NativeCommand = { type: 'M'|'L'|'Q'|'C'|'Z'; values: number[] };
export interface NativeGlyph { gid: number; cluster: number; xAdvance: number; yAdvance: number; xOffset: number; yOffset: number }
export interface NativeFont {
  readonly upem: number;
  readonly extents: { ascender: number; descender: number; lineGap: number };
  hasGlyph(codePoint: number): boolean;
  shape(text: string, direction?: 'ltr'|'rtl', script?: number, disableOptionalLigatures?: boolean): NativeGlyph[];
  outline(gid: number, maxCommands?: number): NativeCommand[];
  dispose(): void;
}
type C = (...args: number[]) => number;
interface NativeExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory; __indirect_function_table: WebAssembly.Table;
  __wasm_call_ctors: C; malloc: C; free: C;
  hb_blob_create: C; hb_blob_destroy: C; hb_face_create: C; hb_face_destroy: C; hb_face_get_upem: C;
  hb_font_create: C; hb_font_destroy: C; hb_font_set_scale: C; hb_font_set_variations: C;
  hb_font_get_h_extents: C; hb_font_get_nominal_glyph: C; hb_font_draw_glyph_or_fail: C;
  hb_buffer_create: C; hb_buffer_destroy: C; hb_buffer_add_utf16: C;
  hb_buffer_set_cluster_level: C; hb_buffer_set_direction: C; hb_buffer_guess_segment_properties: C;
  hb_buffer_set_script: C; hb_buffer_set_language: C; hb_language_from_string: C;
  hb_unicode_funcs_get_default: C; hb_unicode_script: C;
  hb_buffer_get_length: C; hb_buffer_get_glyph_infos: C; hb_buffer_get_glyph_positions: C;
  hb_shape_full: C; hb_buffer_allocation_successful: C;
  hb_draw_funcs_create: C; hb_draw_funcs_destroy: C;
  hb_draw_funcs_set_move_to_func: C; hb_draw_funcs_set_line_to_func: C;
  hb_draw_funcs_set_quadratic_to_func: C; hb_draw_funcs_set_cubic_to_func: C; hb_draw_funcs_set_close_path_func: C;
}
const MAX_MEMORY = 32 * 1024 * 1024;
const MAX_FONT_BYTES = 16 * 1024 * 1024;
const MAX_LIVE_FONT_BYTES = 24 * 1024 * 1024;
const REQUIRED = ['malloc','free','hb_blob_create','hb_blob_destroy','hb_face_create','hb_face_destroy','hb_face_get_upem','hb_font_create','hb_font_destroy','hb_font_set_scale','hb_font_set_variations','hb_font_get_h_extents','hb_font_get_nominal_glyph','hb_font_draw_glyph_or_fail','hb_buffer_create','hb_buffer_destroy','hb_buffer_add_utf16','hb_buffer_set_cluster_level','hb_buffer_set_direction','hb_buffer_guess_segment_properties','hb_buffer_get_length','hb_buffer_get_glyph_infos','hb_buffer_get_glyph_positions','hb_shape_full','hb_buffer_allocation_successful','hb_draw_funcs_create','hb_draw_funcs_destroy','hb_draw_funcs_set_move_to_func','hb_draw_funcs_set_line_to_func','hb_draw_funcs_set_quadratic_to_func','hb_draw_funcs_set_cubic_to_func','hb_draw_funcs_set_close_path_func'];

export function createNativeHarfBuzz(module: WebAssembly.Module, callbacks: Readonly<Record<string, WebAssembly.Module>>) {
  let native: NativeExports;
  const fail = (): never => { throw new Error('字体原生运行时失败'); };
  const imports = {
    _abort_js: fail, proc_exit: fail, _emscripten_runtime_keepalive_clear: () => {},
    _setitimer_js: fail,
    emscripten_resize_heap(requested: number): number {
      if (!Number.isSafeInteger(requested) || requested <= 0 || requested > MAX_MEMORY) return 0;
      const current = native.memory.buffer.byteLength;
      try { native.memory.grow(Math.max(0, Math.ceil((requested - current) / 65536))); return 1; } catch { return 0; }
    },
  };
  const instance = new WebAssembly.Instance(module, { env: imports, wasi_snapshot_preview1: imports });
  for (const name of [...REQUIRED,'hb_buffer_set_script','hb_buffer_set_language','hb_language_from_string','hb_unicode_funcs_get_default','hb_unicode_script']) if (typeof instance.exports[name] !== 'function') throw new Error('字体引擎缺少必要导出：' + name);
  if (!(instance.exports.memory instanceof WebAssembly.Memory) || !(instance.exports.__indirect_function_table instanceof WebAssembly.Table)) throw new Error('字体引擎内存或回调表无效');
  native = instance.exports as NativeExports;
  native.__wasm_call_ctors();
  let alive = true, liveBytes = 0, liveFonts = 0, drawing: NativeCommand[] | null = null, drawLimit = 0, drawError: Error | null = null;
  const ensure = () => { if (!alive) throw new Error('字体引擎已经释放'); };
  function malloc(size: number): number {
    const pointer = native.malloc(size);
    if (!pointer) throw new RangeError('字体引擎内存预算不足');
    return pointer;
  }
  function push(type: NativeCommand['type'], values: number[]): void {
    // A JS throw through a C callback would bypass native cleanup and stack restoration.
    // Record failure and discard the rest of the bounded native draw before throwing.
    if (drawError) return;
    if (!drawing) { drawError = new Error('字体轮廓回调不在绘制事务内'); return; }
    if (drawing.length >= drawLimit) { drawError = new RangeError('字体轮廓命令超过预算'); return; }
    if (!values.every(Number.isFinite)) { drawError = new Error('字体轮廓坐标无效'); return; }
    drawing.push({ type, values });
  }
  const languagePointer = malloc(4);
  new Uint8Array(native.memory.buffer).set([117,110,100,0],languagePointer);
  const language = native.hb_language_from_string(languagePointer,3);
  native.free(languagePointer);
  function callback(signature: string, fn: (...args: number[]) => void): number {
    const target = callbacks[signature]; if (!target) throw new Error('字体回调模块缺失：' + signature);
    const wrapped = new WebAssembly.Instance(target, { e: { f: fn } }).exports.f;
    const index = native.__indirect_function_table.grow(1); native.__indirect_function_table.set(index, wrapped); return index;
  }
  const draw = native.hb_draw_funcs_create(); if (!draw) throw new Error('字体绘制器初始化失败');
  native.hb_draw_funcs_set_move_to_func(draw, callback('viiiffi', (_a,_b,_c,x,y) => push('M', [x,y])), 0, 0);
  native.hb_draw_funcs_set_line_to_func(draw, callback('viiiffi', (_a,_b,_c,x,y) => push('L', [x,y])), 0, 0);
  native.hb_draw_funcs_set_quadratic_to_func(draw, callback('viiiffffi', (_a,_b,_c,x1,y1,x,y) => push('Q', [x1,y1,x,y])), 0, 0);
  native.hb_draw_funcs_set_cubic_to_func(draw, callback('viiiffffffi', (_a,_b,_c,x1,y1,x2,y2,x,y) => push('C', [x1,y1,x2,y2,x,y])), 0, 0);
  native.hb_draw_funcs_set_close_path_func(draw, callback('viiii', () => push('Z', [])), 0, 0);

  function createFont(bytes: Uint8Array, axes: Readonly<Record<string, number>> = {}): NativeFont {
    ensure();
    if (!bytes.length || bytes.length > MAX_FONT_BYTES || liveBytes + bytes.length > MAX_LIVE_FONT_BYTES) throw new RangeError('解码字体或已加载字体超过预算');
    const data = malloc(bytes.length); new Uint8Array(native.memory.buffer).set(bytes, data);
    let blob = 0, face = 0, font = 0, disposed = false;
    const release = () => { if (font) native.hb_font_destroy(font); if (face) native.hb_face_destroy(face); if (blob) native.hb_blob_destroy(blob); native.free(data); };
    try {
      blob = native.hb_blob_create(data, bytes.length, 1, 0, 0); if (!blob) throw new Error('字体数据无法建立');
      face = native.hb_face_create(blob, 0); if (!face) throw new Error('字体face无法建立');
      const upem = native.hb_face_get_upem(face); if (!Number.isSafeInteger(upem) || upem < 16 || upem > 16384) throw new Error('字体unitsPerEm无效');
      font = native.hb_font_create(face); if (!font) throw new Error('字体实例无法建立'); native.hb_font_set_scale(font, upem, upem);
      const axisEntries = Object.entries(axes); if (axisEntries.length > 16) throw new Error('字体轴超过上限');
      if (axisEntries.length) {
        const pointer = malloc(axisEntries.length * 8);
        try {
          const view = new DataView(native.memory.buffer);
          axisEntries.forEach(([tag,value], index) => {
            if (!/^[\x20-\x7e]{4}$/.test(tag) || !Number.isFinite(value)) throw new Error('字体轴无效');
            const code = [...tag].reduce((number, c) => (number << 8) | c.charCodeAt(0), 0);
            view.setUint32(pointer + index * 8, code, true); view.setFloat32(pointer + index * 8 + 4, value, true);
          });
          native.hb_font_set_variations(font, pointer, axisEntries.length);
        } finally { native.free(pointer); }
      }
      // hb_font_extents_t includes nine reserved int32 fields after these metrics.
      const extentsPointer = malloc(48);
      let extents: NativeFont['extents'];
      try {
        if (!native.hb_font_get_h_extents(font, extentsPointer)) throw new Error('字体缺少可用横排度量');
        const values = new Int32Array(native.memory.buffer, extentsPointer, 3); extents = { ascender: values[0], descender: values[1], lineGap: values[2] };
      } finally { native.free(extentsPointer); }
      liveBytes += bytes.length; liveFonts++;
      const check = () => { ensure(); if (disposed) throw new Error('字体实例已经释放'); };
      return {
        upem, extents,
        hasGlyph(codePoint) {
          check(); const pointer = malloc(4);
          try { return native.hb_font_get_nominal_glyph(font, codePoint, pointer) !== 0 && new Uint32Array(native.memory.buffer, pointer, 1)[0] !== 0; } finally { native.free(pointer); }
        },
        shape(text, direction, script, disableOptionalLigatures = false) {
          check(); if (text.length > 10000) throw new RangeError('文字超过布局长度预算');
          const buffer = native.hb_buffer_create(); if (!buffer) throw new Error('字体排版缓冲区无法建立');
          let pointer = 0, features = 0;
          try {
            pointer = malloc(Math.max(2, text.length * 2));
            const utf16 = new Uint16Array(native.memory.buffer, pointer, text.length);
            for (let i = 0; i < text.length; i++) utf16[i] = text.charCodeAt(i);
            native.hb_buffer_add_utf16(buffer, pointer, text.length, 0, text.length);
            if (!native.hb_buffer_allocation_successful(buffer)) throw new RangeError('字体排版输入超过原生预算');
            native.hb_buffer_set_cluster_level(buffer, 0);
            if (direction) native.hb_buffer_set_direction(buffer, direction === 'ltr' ? 4 : 5);
            if (script !== undefined) native.hb_buffer_set_script(buffer,script);
            native.hb_buffer_set_language(buffer,language);
            native.hb_buffer_guess_segment_properties(buffer);
            if (disableOptionalLigatures) {
              features=malloc(32);const view=new DataView(native.memory.buffer);
              for (const [index,tag] of [0x6c696761,0x636c6967].entries()) {const at=features+index*16;view.setUint32(at,tag,true);view.setUint32(at+4,0,true);view.setUint32(at+8,0,true);view.setUint32(at+12,0xffffffff,true);}
            }
            const shaped = native.hb_shape_full(font, buffer, features, disableOptionalLigatures?2:0, 0);
            if (!shaped || !native.hb_buffer_allocation_successful(buffer)) throw new RangeError('字体排版达到原生复杂度或内存上限');
            const count = native.hb_buffer_get_length(buffer); if (count > 40000) throw new RangeError('排版字形数量超过预算');
            const infoPointer = native.hb_buffer_get_glyph_infos(buffer, 0), positionsPointer = native.hb_buffer_get_glyph_positions(buffer, 0);
            const infos = new Uint32Array(native.memory.buffer, infoPointer, count * 5), positions = new Int32Array(native.memory.buffer, positionsPointer, count * 5);
            return Array.from({ length: count }, (_, i) => ({ gid: infos[i*5], cluster: infos[i*5+2], xAdvance: positions[i*5], yAdvance: positions[i*5+1], xOffset: positions[i*5+2], yOffset: positions[i*5+3] }));
          } finally { if (features) native.free(features); if (pointer) native.free(pointer); native.hb_buffer_destroy(buffer); }
        },
        outline(gid, maxCommands = 250000) {
          check(); if (drawing) throw new Error('不允许递归字体轮廓调用');
          if (!Number.isSafeInteger(gid) || gid < 0 || gid > 65535 || !Number.isSafeInteger(maxCommands) || maxCommands < 1 || maxCommands > 250000) throw new Error('字体字形或预算无效');
          drawing = []; drawLimit = maxCommands; drawError = null;
          try { const success = native.hb_font_draw_glyph_or_fail(font, gid, draw, 0); if (drawError) throw drawError; if (!success) throw new Error('字体轮廓解析失败或超过原生预算'); return drawing; }
          finally { drawing = null; drawLimit = 0; drawError = null; }
        },
        dispose() { if (disposed) return; disposed = true; release(); liveBytes -= bytes.length; liveFonts--; },
      };
    } catch (error) { release(); throw error; }
  }
  return {
    createFont,
    scriptOf(codePoint: number) { ensure(); return native.hb_unicode_script(native.hb_unicode_funcs_get_default(),codePoint); },
    memoryBytes: () => native.memory.buffer.byteLength,
    dispose() { if (!alive) return; if (liveFonts) throw new Error('释放引擎前必须释放字体实例'); native.hb_draw_funcs_destroy(draw); alive = false; },
  };
}
