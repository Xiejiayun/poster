import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTextEngine, type OutlineCommand, type ResolvedFontSet } from '../../packages/doctype-poster/src/text-layout/index.js';
import { BUILTIN_FONTS_V4, type TextElementV4 } from '../../packages/doctype-poster/src/model-v4.js';
import { initialPosterScene } from '../../packages/doctype-poster/src/model.js';
import { inspectSfnt } from '../../packages/doctype-poster/src/text-layout/font-inspection.js';
import { scalarEmbeddingLevels } from '../../packages/doctype-poster/src/text-layout/scalar-bidi.js';
import { outlineBounds } from '../../packages/doctype-poster/src/text-layout/geometry.js';
import { deterministicSinCos, MAX_DETERMINISTIC_ARC_ANGLE } from '../../packages/doctype-poster/src/text-layout/deterministic-trig.js';

const root = new URL('../../', import.meta.url);
const fontFiles: Record<string, string> = {
  'noto-regular': 'NotoSansSC-Regular.subset.otf', 'noto-bold': 'NotoSansSC-Bold.subset.otf',
  'noto-serif-regular': 'NotoSerifSC-Variable.subset.woff2', 'noto-serif-bold': 'NotoSerifSC-Variable.subset.woff2',
  'dm-regular': 'DMSans-Regular.ttf', 'dm-bold': 'DMSans-Bold.ttf',
  'bodoni-regular': 'BodoniModa-Regular.ttf', 'bodoni-bold': 'BodoniModa-Bold.ttf',
};
const source = async (id: string) => new Uint8Array(await readFile(new URL('packages/view-poster/assets/fonts/' + fontFiles[id], root)));
let engine: Awaited<ReturnType<typeof createTextEngine>>, fonts: ResolvedFontSet;
beforeAll(async () => {
  const directory = new URL('packages/doctype-poster/assets/text-runtime/', root);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8')) as { identity: string; modules: { id: string; file: string; sha256: string }[] };
  const modules = Object.fromEntries(await Promise.all(manifest.modules.map(async record => {
    const data = await readFile(new URL(record.file, directory));
    expect(createHash('sha256').update(data).digest('hex')).toBe(record.sha256);
    return [record.id, new WebAssembly.Module(data)];
  })));
  engine = await createTextEngine({ hb: modules.harfbuzz!, codec: modules.codec!, callbacks: modules, identity: manifest.identity });
  const scene = initialPosterScene(4); scene.fonts = { ...BUILTIN_FONTS_V4 };
  fonts = await engine.resolveFontInstances(scene, {}, source);
});
afterAll(() => { fonts?.release(); engine?.dispose(); });

function text(value = 'gHb', fontId = 'noto-regular', decoration?: 'underline' | 'strikethrough'): TextElementV4 {
  const style = { fontId, fontSize: 160, fill: '#000000', letterSpacing: 0, italic: false, underline: decoration === 'underline', strikethrough: decoration === 'strikethrough' };
  return { type: 'text', name: '真实字体回归', transform: [1, 0, 0, 1, 0, 0], width: 1000, height: 500, opacity: 1, locked: false, hidden: false, blendMode: 'normal', text: value, defaultStyle: { ...style }, runs: value ? [{ start: 0, end: value.length, style }] : [], paragraph: { align: 'left', verticalAlign: 'top', lineHeight: 1.2 }, flow: { kind: 'box' } };
}
// Independent nonzero-fill oracle. The sample points are away from curve edges;
// flattening here avoids making core unit tests depend on an installed browser.
function contains(commands: readonly OutlineCommand[], px: number, py: number): boolean {
  let x = 0, y = 0, sx = 0, sy = 0, winding = 0;
  const line = (nx: number, ny: number) => {
    const cross = (nx - x) * (py - y) - (px - x) * (ny - y);
    if (y <= py && ny > py && cross > 0) winding++;
    else if (y > py && ny <= py && cross < 0) winding--;
    x = nx; y = ny;
  };
  for (const command of commands) {
    const p: readonly number[] = command.values;
    if (command.type === 'M') { x = p[0]; y = p[1]; sx = x; sy = y; }
    else if (command.type === 'L') line(p[0], p[1]);
    else if (command.type === 'Z') line(sx, sy);
    else {
      const ox = x, oy = y;
      for (let i = 1; i <= 32; i++) {
        const t = i / 32, u = 1 - t;
        if (command.type === 'Q') line(u * u * ox + 2 * u * t * p[0] + t * t * p[2], u * u * oy + 2 * u * t * p[1] + t * t * p[3]);
        else line(u * u * u * ox + 3 * u * u * t * p[0] + 3 * u * t * t * p[2] + t * t * t * p[4], u * u * u * oy + 3 * u * u * t * p[1] + 3 * u * t * t * p[3] + t * t * t * p[5]);
      }
    }
  }
  return winding !== 0;
}
type Table = { directory: number; offset: number; length: number };
function tables(data: Uint8Array): Map<string, Table> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength), result = new Map<string, Table>();
  for (let i = 0; i < view.getUint16(4); i++) { const at = 12 + i * 16; result.set(String.fromCharCode(...data.slice(at, at + 4)), { directory: at, offset: view.getUint32(at + 8), length: view.getUint32(at + 12) }); }
  return result;
}
function checksum(data: Uint8Array, tag: string): void {
  const table = tables(data).get(tag)!, view = new DataView(data.buffer, data.byteOffset, data.byteLength); let sum = 0;
  for (let i = 0; i < table.length; i += 4) { let word = 0; for (let j = 0; j < 4; j++) word = (word * 256 + (i + j < table.length ? data[table.offset + i + j]! : 0)) >>> 0; sum = (sum + word) >>> 0; }
  view.setUint32(table.directory + 4, sum);
}

describe('M4 independent engine regressions with bundled font bytes', () => {
  it('keeps bounded arc trigonometry within floating-point accuracy at quadrant boundaries and across its domain', () => {
    const values = [0, -0, Number.MIN_VALUE, -Number.MIN_VALUE, MAX_DETERMINISTIC_ARC_ANGLE, -MAX_DETERMINISTIC_ARC_ANGLE];
    for (let i = 0; i <= 4096; i++) values.push(-16 + i / 128, -MAX_DETERMINISTIC_ARC_ANGLE + i * MAX_DETERMINISTIC_ARC_ANGLE / 2048);
    for (let i = -10; i <= 10; i++) for (const delta of [0, -1e-12, 1e-12]) values.push(i * Math.PI / 2 + delta, i * Math.PI / 2 + Math.PI / 4 + delta);
    for (const angle of values) {
      const [sin, cos] = deterministicSinCos(angle);
      expect(Math.abs(sin - Math.sin(angle))).toBeLessThanOrEqual(5e-16);
      expect(Math.abs(cos - Math.cos(angle))).toBeLessThanOrEqual(5e-16);
      expect(Math.abs(sin * sin + cos * cos - 1)).toBeLessThanOrEqual(5e-16);
    }
    expect(Object.is(deterministicSinCos(-0)[0], -0)).toBe(true);
    for (const angle of [NaN, Infinity, -Infinity, 1e300, -1e300, MAX_DETERMINISTIC_ARC_ANGLE + 1]) expect(() => deterministicSinCos(angle)).toThrow(RangeError);
  });
  it('rejects uncomputable arc angles even when the characters have no visible outline', () => {
    for (const value of ['  ', 'AA', '\t\t']) {
      const element = text(value, 'dm-regular'); element.flow = { kind: 'arc', center: [300, 300], radius: Number.MIN_VALUE, startAngle: 0, sweepAngle: 1 };
      expect(() => engine.layoutText({ element, fonts })).toThrow(/弧线计算角度超出范围/);
    }
  });
  it('routes clockwise and counterclockwise glyph placement through the shared deterministic arc policy', () => {
    // These exact vectors were independently identical in Node, Chromium and
    // workerd. Native Math.sin/cos produced different values in this layout.
    const cases = [
      { sweep: 1.7, glyph: 0, expected: [0.01968540470971586, -0.013728978163530477, -0.009544716223350413, -0.022603589103398714, 213.37873968244656, 189.72649327694958] },
      { sweep: -1.7, glyph: 1, expected: [0.003956715862495278, 0.023671594783273017, 0.02451262070251025, 0.0010748369338832667, 161.22129346370613, 318.926477646758] },
    ];
    for (const sample of cases) {
      const element = text('Arc office', 'dm-regular'); element.width = 600; element.height = 600;
      Object.assign(element.defaultStyle, { fontSize: 24, italic: true, underline: true, strikethrough: true });
      element.runs[0]!.style = { ...element.defaultStyle }; element.paragraph.align = 'center';
      element.flow = { kind: 'arc', center: [300, 300], radius: 140, startAngle: -2.7, sweepAngle: sample.sweep };
      const layout = engine.layoutText({ element, fonts }); expect(layout.diagnostics).toEqual([]);
      expect(layout.glyphs[sample.glyph]!.transform).toEqual(sample.expected);
    }
  });
  it('keeps BMP controls, paired brackets, isolates and paragraph results unchanged', () => {
    const fixtures = [
      { text: '', levels: [], paragraphs: [] },
      { text: 'abc', levels: [0, 0, 0], paragraphs: [{ start: 0, end: 2, level: 0 }] },
      { text: 'אב (abc) 123', levels: [1, 1, 1, 1, 2, 2, 2, 1, 1, 2, 2, 2], paragraphs: [{ start: 0, end: 11, level: 1 }] },
      { text: 'ab\u2067אב\u2069 12\nאב (xy)', levels: [0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 1], paragraphs: [{ start: 0, end: 9, level: 0 }, { start: 10, end: 16, level: 1 }] },
      { text: 'ab\u202eDEF\u202c xy', levels: [0, 0, 0, 1, 1, 1, 1, 0, 0, 0], paragraphs: [{ start: 0, end: 9, level: 0 }] },
    ];
    for (const fixture of fixtures) expect(scalarEmbeddingLevels(fixture.text)).toEqual({ levels: new Uint8Array(fixture.levels), paragraphs: fixture.paragraphs });
  });
  it('expands scalar levels and paragraph boundaries to complete UTF-16 ranges', () => {
    const value = String.fromCodePoint(0x1e900, 0x1e901) + '\nabc', embedding = scalarEmbeddingLevels(value);
    expect([...embedding.levels]).toEqual([1, 1, 1, 1, 1, 0, 0, 0]);
    expect(embedding.paragraphs).toEqual([{ start: 0, end: 4, level: 1 }, { start: 5, end: 7, level: 0 }]);
    const emoji = scalarEmbeddingLevels('אב 😄😁 אב'); expect([...emoji.levels]).toEqual(Array(10).fill(1));
  });
  it('admits and renders every frozen builtin', () => {
    for (const id of Object.keys(fontFiles)) {
      const layout = engine.layoutText({ element: text('Ab', id), fonts });
      expect(layout.diagnostics).toEqual([]); expect(layout.paths.some(path => path.commands.length)).toBe(true);
    }
  });
  it('admits a valid static CFF2 and draws its real Latin/CJK charstrings', async () => {
    const directory = new URL('tests/fixtures/m4-fonts/', root);
    const manifest = JSON.parse(await readFile(new URL('cff2-manifest.json', directory), 'utf8')) as {
      file: string; sha256: string; byteLength: number; upem: number; sample: string;
      glyphs: { text: string; gid: number; advance: number; bounds: [number, number, number, number] | null }[];
    };
    const data = new Uint8Array(await readFile(new URL(manifest.file, directory)));
    expect(data.length).toBe(manifest.byteLength);
    expect(createHash('sha256').update(data).digest('hex')).toBe(manifest.sha256);
    expect(tables(data).has('CFF2')).toBe(true); expect(tables(data).has('CFF ')).toBe(false);
    const prepared = await engine.prepareFontSource(data), scene = initialPosterScene(4);
    expect(prepared.instance.family).toBe('Poster CFF2 Fixture'); expect(prepared.axes).toEqual({});
    scene.fontSources.cff2 = prepared.metadata; scene.fonts.cff2 = { ...prepared.instance, sourceId: 'cff2' };
    const set = await engine.resolveFontInstances(scene, { cff2: data }, source);
    try {
      const access = engine.access(set, 'cff2'); expect(access.upem).toBe(manifest.upem);
      for (const expected of manifest.glyphs) {
        const shaped = access.shape(expected.text); expect(shaped).toHaveLength(1);
        expect(shaped[0]).toMatchObject({ gid: expected.gid, xAdvance: expected.advance });
        const commands = access.outline(expected.gid) as OutlineCommand[];
        if (!expected.bounds) expect(commands).toEqual([]);
        else {
          const [left, bottom, right, top] = expected.bounds, bounds = outlineBounds(commands);
          expect(bounds.x).toBeCloseTo(left, 6); expect(bounds.y).toBeCloseTo(bottom, 6);
          expect(bounds.width).toBeCloseTo(right - left, 6); expect(bounds.height).toBeCloseTo(top - bottom, 6);
        }
      }
      const element = text(manifest.sample, 'cff2'); element.height = 600;
      const layout = engine.layoutText({ element, fonts: set }); expect(layout.diagnostics).toEqual([]);
      expect(layout.glyphs.map(glyph => glyph.gid)).toEqual(manifest.glyphs.map(glyph => glyph.gid));
      expect(layout.paths.some(path => path.commands.some(command => command.type === 'C'))).toBe(true);
    } finally { set.release(); }
  });
  it.each([
    ['underline', 10.25, 183.25], ['strikethrough', 16.25, 119.25],
  ] as const)('keeps Noto glyph ink when %s crosses the outline', (decoration, x, y) => {
    const plain = engine.layoutText({ element: text(), fonts }), decorated = engine.layoutText({ element: text('gHb', 'noto-regular', decoration), fonts });
    expect(plain.paths.some(path => contains(path.commands, x, y))).toBe(true);
    expect(decorated.paths.some(path => contains(path.commands, x, y))).toBe(true);
  });
  it('resets the direction of trailing whitespace before itemizing a wrapped RTL run', () => {
    const make = (value: string) => { const element = text(value, 'dm-regular'); element.defaultStyle.fontSize = 24; element.runs[0]!.style.fontSize = 24; return element; };
    const prefix = 'abc \u202eDEF ', value = prefix + 'GHI\u202c';
    const standalone = engine.layoutText({ element: make(prefix), fonts }), wrapped = make(value);
    wrapped.width = standalone.lines[0]!.logicalBounds.width + 1;
    const layout = engine.layoutText({ element: wrapped, fonts });
    expect(layout.diagnostics).toEqual([]); expect(layout.lines[0]!.end).toBe(prefix.length);
    expect(layout.groups.filter(group => group.end <= prefix.length).map(group => group.start)).toEqual(standalone.groups.map(group => group.start));
  });
  it('revokes both saved access closures when their resolved font set is released', async () => {
    const scene = initialPosterScene(4); scene.fonts = { 'dm-regular': BUILTIN_FONTS_V4['dm-regular']! };
    const set = await engine.resolveFontInstances(scene, {}, source), access = engine.access(set, 'dm-regular'), gid = access.shape('A')[0]!.gid;
    set.release(); expect(() => access.shape('A')).toThrow(); expect(() => access.outline(gid)).toThrow();
  });
  it('owns caller font declarations and bytes before its first asynchronous boundary', async () => {
    const data = await source('dm-regular'), prepared = await engine.prepareFontSource(data), scene = initialPosterScene(4);
    scene.fontSources.upload = prepared.metadata; scene.fonts.user = { ...prepared.instance, sourceId: 'upload' };
    const expectedDigest = prepared.metadata.digest, resolving = engine.resolveFontInstances(scene, { upload: data }, source);
    data.fill(0); scene.fontSources.upload.digest = '0'.repeat(64); scene.fonts.user.family = 'Mutated after resolve started';
    const set = await resolving;
    try { expect(engine.access(set, 'user').sourceDigest).toBe(expectedDigest); expect(engine.access(set, 'user').shape('A')[0]!.gid).not.toBe(0); }
    finally { set.release(); }
  });
  it('uses scalar bidi classes for non-BMP RTL letters while retaining UTF-16 ranges', async () => {
    // Generate a legal user-font cmap from the bundled bytes. Its two Adlam
    // letters deliberately use A/B outlines so no additional font is required.
    const original = await source('dm-regular'), old = tables(original).get('cmap')!, offset = (original.length + 3) & ~3;
    const data = new Uint8Array(offset + 52); data.set(original); const view = new DataView(data.buffer);
    view.setUint32(old.directory + 8, offset); view.setUint32(old.directory + 12, 52);
    view.setUint16(offset + 2, 1); view.setUint16(offset + 4, 3); view.setUint16(offset + 6, 10); view.setUint32(offset + 8, 12);
    const subtable = offset + 12; view.setUint16(subtable, 12); view.setUint32(subtable + 4, 40); view.setUint32(subtable + 12, 2);
    const originalAccess = engine.access(fonts, 'dm-regular');
    for (let i = 0; i < 2; i++) { const at = subtable + 16 + i * 12; view.setUint32(at, 0x1e900 + i); view.setUint32(at + 4, 0x1e900 + i); view.setUint32(at + 8, originalAccess.shape(i ? 'B' : 'A')[0]!.gid); }
    checksum(data, 'cmap'); const prepared = await engine.prepareFontSource(data), scene = initialPosterScene(4);
    scene.fontSources.upload = prepared.metadata; scene.fonts.user = { ...prepared.instance, sourceId: 'upload' };
    const set = await engine.resolveFontInstances(scene, { upload: data }, source), value = String.fromCodePoint(0x1e900, 0x1e901);
    try {
      const expected = engine.access(set, 'user').shape(value, 'rtl', engine.scriptOf(0x1e900)), layout = engine.layoutText({ element: text(value, 'user'), fonts: set });
      expect(layout.diagnostics).toEqual([]); expect(layout.glyphs.map(glyph => glyph.gid)).toEqual(expected.map(glyph => glyph.gid));
      expect(layout.groups.map(group => [group.start, group.end])).toEqual([[2, 4], [0, 2]]);
    } finally { set.release(); }
  });
  it('lays out all 10,000 characters in a narrow box without repeated-paragraph budget rejection', () => {
    const element = text('i'.repeat(10000), 'dm-regular'); element.defaultStyle.fontSize = 16; element.runs[0]!.style.fontSize = 16; element.width = 120; element.height = 4096;
    const layout = engine.layoutText({ element, fonts }), access = engine.access(fonts, 'dm-regular'), commands = access.outline(access.shape('i')[0]!.gid).length;
    expect(layout.lines.length).toBeGreaterThan(100); expect(layout.glyphs).toHaveLength(10000);
    expect(layout.lines[0]!.start).toBe(0); expect(layout.lines.at(-1)!.end).toBe(10000);
    expect(layout.groups.map(group => group.start)).toEqual(Array.from({ length: 10000 }, (_, i) => i));
    expect(layout.paths.reduce((sum, path) => sum + path.commands.length, 0)).toBe(commands * 10000);
    expect(layout.diagnostics.every(diagnostic => diagnostic.code === 'overflow-vertical')).toBe(true);
  });
  it('still rejects a valid-length string whose real outline output exceeds the command budget', () => {
    const element = text('@'.repeat(10000), 'dm-regular'); element.defaultStyle.fontSize = 16; element.runs[0]!.style.fontSize = 16; element.width = 120; element.height = 4096;
    expect(() => engine.layoutText({ element, fonts })).toThrow(/文字.*(?:轮廓|路径).*预算/);
  });
  it('rejects a corrupt CFF header despite a matching table checksum', async () => {
    const data = await source('noto-regular'); data[tables(data).get('CFF ')!.offset] = 0; checksum(data, 'CFF ');
    await expect(engine.prepareFontSource(data)).rejects.toThrow(/CFF版本/);
  });
  it('rejects CFF INDEX data extending outside its table', async () => {
    const data = await source('noto-regular'), table = tables(data).get('CFF ')!, view = new DataView(data.buffer);
    const index = table.offset + view.getUint8(table.offset + 2); view.setUint16(index, 0xffff); view.setUint8(index + 2, 4); checksum(data, 'CFF ');
    await expect(engine.prepareFontSource(data)).rejects.toThrow(/CFF INDEX/);
  });
  it('rejects truncated CFF2 dictionaries before native admission', async () => {
    const data = await source('noto-regular'), table = tables(data).get('CFF ')!, view = new DataView(data.buffer);
    data.set([67, 70, 70, 50], table.directory); view.setUint32(table.directory + 12, 5); data.set([2, 0, 5, 0xff, 0xff], table.offset); checksum(data, 'CFF2');
    await expect(engine.prepareFontSource(data)).rejects.toThrow(/CFF2顶层字典/);
  });
  it('rejects zero-length Unicode cmap subtables rather than admitting an unusable font', async () => {
    const data = await source('dm-regular'), table = tables(data).get('cmap')!, view = new DataView(data.buffer);
    for (let i = 0; i < view.getUint16(table.offset + 2); i++) {
      const at = table.offset + view.getUint32(table.offset + 8 + i * 8), format = view.getUint16(at);
      if (format === 4) view.setUint16(at + 2, 0); else if (format === 12 || format === 13) view.setUint32(at + 4, 0);
    }
    checksum(data, 'cmap'); await expect(engine.prepareFontSource(data)).rejects.toThrow(/cmap子表头部/);
  });
  it('rejects a real composite glyph made self-referential', async () => {
    const data = await source('dm-regular'), all = tables(data), view = new DataView(data.buffer), head = all.get('head')!, loca = all.get('loca')!, glyf = all.get('glyf')!;
    const count = view.getUint16(all.get('maxp')!.offset + 4), short = view.getInt16(head.offset + 50) === 0;
    let changed = false;
    for (let gid = 0; gid < count; gid++) {
      const start = short ? view.getUint16(loca.offset + gid * 2) * 2 : view.getUint32(loca.offset + gid * 4), end = short ? view.getUint16(loca.offset + (gid + 1) * 2) * 2 : view.getUint32(loca.offset + (gid + 1) * 4);
      if (end > start && view.getInt16(glyf.offset + start) === -1) { view.setUint16(glyf.offset + start + 12, gid); changed = true; break; }
    }
    expect(changed).toBe(true); checksum(data, 'glyf'); await expect(engine.prepareFontSource(data)).rejects.toThrow(/复合字形存在循环/);
  });
  it.each([2, 4, 0x200, 0x10])('rejects disallowed embedding flag %i from the actual bytes', async flag => {
    const data = await source('dm-regular'); new DataView(data.buffer).setUint16(tables(data).get('OS/2')!.offset + 8, flag); checksum(data, 'OS/2');
    await expect(engine.prepareFontSource(data)).rejects.toThrow(/嵌入权限/);
  });
  it.each([0, 8, 0x100, 0x108])('retains accepted full-font embedding flag %i', async flag => {
    const data = await source('dm-regular'); new DataView(data.buffer).setUint16(tables(data).get('OS/2')!.offset + 8, flag); checksum(data, 'OS/2');
    expect((await engine.prepareFontSource(data)).metadata.embedding.fsType).toBe(flag);
  });
  it('skips repeated oversized name strings while retaining usable names', async () => {
    const original = await source('dm-regular'), old = tables(original).get('name')!, offset = (original.length + 3) & ~3, count = 4096, strings = 6 + count * 12, large = 65534;
    const data = new Uint8Array(offset + strings + large + 6); data.set(original); const view = new DataView(data.buffer);
    view.setUint32(old.directory + 8, offset); view.setUint32(old.directory + 12, strings + large + 6); view.setUint16(offset + 2, count); view.setUint16(offset + 4, strings);
    for (let i = 0; i < count; i++) { const at = offset + 6 + i * 12; view.setUint16(at, 3); view.setUint16(at + 2, 1); view.setUint16(at + 4, 0x409); view.setUint16(at + 6, i === count - 1 ? 6 : 1); view.setUint16(at + 8, i < count - 2 ? large : 6); view.setUint16(at + 10, i < count - 2 ? 0 : large); }
    for (let i = 0; i < large + 6; i += 2) view.setUint16(offset + strings + i, 65);
    checksum(data, 'name'); expect(inspectSfnt(data)).toMatchObject({ family: 'AAA', postscriptName: 'AAA' });
  });
});
