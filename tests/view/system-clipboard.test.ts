import type { ImageElement, ShapeElement, TextElement } from '../../packages/doctype-poster/src/model-v3.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyOperations, assertPosterScene, BUILTIN_FONTS, centerCrop, clonePoster, elementBase, fullCrop,
  initialPosterScene, instantiateTemplate, pageElementIds, POSTER_LIMITS, PREMIUM_TEMPLATE_SETS,
  worldTransform, type LocalAssetBytes, type PosterDraftScene,
} from '../../packages/doctype-poster/src/index.js';
import { pasteSelection } from '../../packages/view-poster/src/editor-actions.js';
import { decodePosterClipboard, encodePosterClipboard, POSTER_CLIPBOARD_PREFIX_V2 as POSTER_CLIPBOARD_PREFIX } from '../../packages/view-poster/src/system-clipboard.js';
import photos from '../../packages/view-poster/assets/photos/manifest.json' with { type: 'json' };

const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'));
const shape = (name: string, x = 10, y = 20): ShapeElement => ({ ...elementBase(name, 100, 80, x, y), type: 'shape', kind: 'rect', fill: '#123456', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 });
const title = (): TextElement => ({ ...elementBase('中文标题', 300, 100, 160, 45), type: 'text', text: '独立可编辑的文字', fontId: 'noto-serif-bold', fontSize: 28, fill: '#344439', lineHeight: 1.3, letterSpacing: 2, align: 'left', verticalAlign: 'top', italic: true, underline: true,
  outline: { color: '#445566', width: 1 }, background: { color: '#EEEEDD', padding: 4, cornerRadius: 2 }, shadow: { color: '#22334480', blur: 5, offsetX: 3, offsetY: 4 } });

function mixed() {
  const scene: PosterDraftScene = initialPosterScene(2);
  scene.elements = {
    photo: { ...elementBase('真实照片', 100, 100, 25, 30), type: 'image', assetId: 'photo-asset', fit: 'cover', crop: fullCrop() },
    title: title(), outside: shape('不能泄露的未选图层', 400, 500),
  };
  scene.pages['page-1']!.name = '不能泄露的页面名称';
  scene.pages['page-1']!.childIds = ['photo', 'title', 'outside'];
  scene.fonts = { 'noto-serif-bold': { ...BUILTIN_FONTS['noto-serif-bold']! } };
  scene.assets = { 'photo-asset': { byteLength: png.length, mediaType: 'image/png', width: 1, height: 1 } };
  assertPosterScene(scene);
  return { scene, bytes: { 'photo-asset': png.slice() } as LocalAssetBytes };
}

function grouped() {
  const { scene, bytes } = mixed();
  return { scene: applyOperations(scene, [
    { type: 'groupElements', elementIds: ['photo', 'title'], groupId: 'inner', name: '内层组合' },
    { type: 'groupElements', elementIds: ['inner', 'outside'], groupId: 'outer', name: '外层组合' },
    { type: 'setTransform', elementId: 'outer', transform: [0, 1.5, -2, 0, 750, 90] },
    { type: 'setTransform', elementId: 'inner', transform: [1, .2, .3, 1, 25, 50] },
  ]), bytes };
}

type Payload = { format: string; version: number; scene: PosterDraftScene; assets: Record<string, unknown>; [key: string]: unknown };
function payload(): Payload {
  const { scene, bytes } = mixed();
  return JSON.parse(encodePosterClipboard(scene, bytes, ['photo', 'title']).slice(POSTER_CLIPBOARD_PREFIX.length)) as Payload;
}
const encodePayload = (value: unknown) => POSTER_CLIPBOARD_PREFIX + JSON.stringify(value);

describe('portable Poster clipboard', () => {
  it('carries only the selected content, required fonts and image bytes in original stacking order', () => {
    const { scene, bytes } = mixed();
    scene.pageOrder.push('private-page');
    scene.pages['private-page'] = { name: '另一份未选内容', background: '#FFFFFF', childIds: ['private-image'] };
    scene.elements['private-image'] = { ...clonePoster(scene.elements.photo as ImageElement), assetId: 'private-asset' };
    scene.assets['private-asset'] = clonePoster(scene.assets['photo-asset']);
    scene.fonts['dm-bold'] = { ...BUILTIN_FONTS['dm-bold']! };
    bytes['private-asset'] = png.slice(); bytes['undo-only-asset'] = png.slice();
    const before = clonePoster(scene), beforeBytes = structuredClone(bytes);
    const text = encodePosterClipboard(scene, bytes, ['title', 'photo']);
    const copied = decodePosterClipboard(text)!;
    expect(text.startsWith(POSTER_CLIPBOARD_PREFIX)).toBe(true);
    for (const omitted of ['不能泄露', 'private-page', 'private-image', 'private-asset', 'undo-only-asset', 'dm-bold']) expect(text).not.toContain(omitted);
    expect(copied.ids).toEqual(['photo', 'title']);
    expect(copied.scene.pageOrder).toEqual(['page-1']);
    expect(copied.scene.pages['page-1']).toEqual({ name: '所选元素', background: 'transparent', childIds: ['photo', 'title'] });
    expect(copied.scene.pageSize).toEqual(scene.pageSize);
    expect(copied.scene.elements).toEqual({ photo: scene.elements.photo, title: scene.elements.title });
    expect(copied.scene.fonts).toEqual({ 'noto-serif-bold': scene.fonts['noto-serif-bold'] });
    expect(copied.bytes).toEqual({ 'photo-asset': png });
    expect(scene).toEqual(before); expect(bytes).toEqual(beforeBytes);
  });

  it('retains shared photos once, names and lock flags without grouping or rescaling the roots', () => {
    const { scene, bytes } = mixed();
    scene.elements['photo-2'] = { ...clonePoster(scene.elements.photo as ImageElement), name: '第二张照片', transform: [1, 0, 0, 1, 470, 160], locked: true };
    scene.pages['page-1'].childIds.push('photo-2');
    scene.elements.title.locked = true;
    const copied = decodePosterClipboard(encodePosterClipboard(scene, bytes, ['photo', 'photo-2', 'title']))!;
    expect(copied.ids).toEqual(['photo', 'title', 'photo-2']);
    expect(Object.keys(copied.bytes)).toEqual(['photo-asset']);
    expect(Object.keys(copied.scene.assets)).toEqual(['photo-asset']);
    for (const id of copied.ids) expect(copied.scene.elements[id]).toEqual(scene.elements[id]);
    const target = initialPosterScene(2), before = clonePoster(target);
    const pasted = pasteSelection(target, 'page-1', copied, 0);
    expect(pasted.scene.elements[pasted.ids[1]]).toMatchObject({ name: '中文标题 副本', locked: true, type: 'text' });
    expect(Object.values(pasted.scene.elements).some(element => element.type === 'group')).toBe(false);
    expect(Object.keys(pasted.scene.assets)).toHaveLength(1);
    expect(pasted.bytes[Object.keys(pasted.bytes)[0]]).toEqual(png);
    expect(target).toEqual(before);
  });

  it('deduplicates ancestors and preserves descendant transforms, names and explicit protection', () => {
    const source = grouped();
    source.scene.elements.inner.locked = true; source.scene.elements.title.hidden = true;
    const before = clonePoster(source.scene);
    const copied = decodePosterClipboard(encodePosterClipboard(source.scene, source.bytes, ['title', 'inner', 'outer', 'photo', 'outer']))!;
    expect(copied.ids).toEqual(['outer']);
    expect(Object.keys(copied.scene.elements)).toHaveLength(5);
    for (const id of Object.keys(copied.scene.elements)) {
      expect(copied.scene.elements[id]).toEqual(source.scene.elements[id]);
      expect(worldTransform(copied.scene, id)).toEqual(worldTransform(source.scene, id));
    }
    expect(source.scene).toEqual(before);
  });

  it('lifts selected nested children into one page at their original world coordinates', () => {
    const { scene, bytes } = grouped();
    const copied = decodePosterClipboard(encodePosterClipboard(scene, bytes, ['title', 'photo']))!;
    expect(copied.ids).toEqual(['photo', 'title']);
    expect(Object.keys(copied.scene.elements)).toEqual(['photo', 'title']);
    for (const id of copied.ids) expect(copied.scene.elements[id]).toEqual({ ...scene.elements[id], transform: worldTransform(scene, id) });
    const target = initialPosterScene(2), pasted = pasteSelection(target, 'page-1', copied, 0);
    copied.ids.forEach((id, index) => expect(worldTransform(pasted.scene, pasted.ids[index])).toEqual(worldTransform(scene, id)));
    expect(pasted.scene.fonts).toEqual(copied.scene.fonts);
  });

  it('keeps source, each decoded clipboard, and a different target independently editable', () => {
    const { scene, bytes } = mixed(), sourceBefore = clonePoster(scene);
    const text = encodePosterClipboard(scene, bytes, ['photo', 'title']);
    const first = decodePosterClipboard(text)!, second = decodePosterClipboard(text)!;
    const pasted = pasteSelection(initialPosterScene(2), 'page-1', first, 24);
    const textId = pasted.ids.find(id => pasted.scene.elements[id].type === 'text')!;
    const edited = applyOperations(pasted.scene, [{ type: 'updateText', elementId: textId, text: '只修改目标项目' }]);
    expect(edited.elements[textId]).toMatchObject({ text: '只修改目标项目' });
    expect(scene).toEqual(sourceBefore); expect(first.scene.elements.title).toEqual(scene.elements.title);
    first.bytes['photo-asset'][0] = 0; first.scene.elements.title.name = '只修改剪贴板副本'; first.ids.length = 0;
    expect(second.bytes['photo-asset']).toEqual(png); expect(bytes['photo-asset']).toEqual(png);
    expect(second.scene.elements.title.name).toBe('中文标题');
    expect(first.scene.pages['page-1'].childIds).toEqual(['photo', 'title']);
  });

  const photoIds = ['atelier-still-life', 'coffee-still-life', 'anna-atkins-ferns'];
  for (const [index, template] of PREMIUM_TEMPLATE_SETS.entries()) {
    const resource = photos.find(photo => photo.id === photoIds[index])!;
    const photoBytes = Uint8Array.from(readFileSync(new URL(`../../packages/view-poster/assets/photos/${resource.file}`, import.meta.url)));
    const scene = instantiateTemplate(template.id, 2), assetId = `photo-${resource.sha256}`;
    scene.assets[assetId] = { byteLength: photoBytes.length, mediaType: 'image/jpeg', width: resource.width, height: resource.height };
    for (const element of Object.values(scene.elements)) if (element.type === 'image') {
      element.assetId = assetId; element.crop = element.fit === 'contain' ? fullCrop() : centerCrop(resource.width, resource.height, element.width, element.height); element.slot!.state = 'filled';
    }
    for (const [pageIndex, pageId] of scene.pageOrder.entries()) {
      it(`${template.name} page ${pageIndex + 1} transfers its complete editable layout and exact photograph bytes`, () => {
        const before = clonePoster(scene);
        const copied = decodePosterClipboard(encodePosterClipboard(scene, { [assetId]: photoBytes }, [...scene.pages[pageId].childIds].reverse()))!;
        const sourceIds = pageElementIds(scene, pageId);
        expect(copied.ids).toEqual(scene.pages[pageId].childIds);
        expect(Object.keys(copied.scene.elements)).toEqual(sourceIds);
        for (const id of sourceIds) expect(copied.scene.elements[id]).toEqual(scene.elements[id]);
        const pasted = pasteSelection(initialPosterScene(2), 'page-1', copied, 0);
        assertPosterScene(pasted.scene);
        expect(pasted.ids).toHaveLength(sourceIds.length);
        expect(pasted.scene.fonts).toEqual(copied.scene.fonts);
        copied.ids.forEach((id, i) => expect(pasted.scene.elements[pasted.ids[i]].transform).toEqual(scene.elements[id].transform));
        if (Object.keys(copied.bytes).length) {
          expect(copied.bytes).toEqual({ [assetId]: photoBytes });
          expect(Object.values(pasted.bytes)).toEqual([photoBytes]);
        } else expect(sourceIds.every(id => scene.elements[id].type !== 'image')).toBe(true);
        expect(scene).toEqual(before);
      });
    }
  }

  it('rejects invalid or mixed-page selections and missing selected image bytes', () => {
    const { scene, bytes } = mixed();
    const multiple = applyOperations(scene, [{ type: 'addPage', pageId: 'page-2' }, { type: 'addElement', pageId: 'page-2', elementId: 'other', element: shape('另一页') }]);
    for (const ids of [[], ['missing'], ['photo', 'missing'], ['page-1']]) expect(() => encodePosterClipboard(scene, bytes, ids)).toThrow(/有效/);
    expect(() => encodePosterClipboard(multiple, bytes, ['title', 'other'])).toThrow(/同一页面/);
    expect(() => encodePosterClipboard(scene, {}, ['photo'])).toThrow(/素材字节缺失/);
    expect(() => encodePosterClipboard(scene, { 'photo-asset': png.subarray(1) }, ['photo'])).toThrow(/长度不符/);
    expect(() => encodePosterClipboard(scene, {}, ['title'])).not.toThrow();
  });

  it('leaves ordinary text untouched and reports malformed or unsupported design text', () => {
    for (const text of ['', '普通文字', '{"scene":{}}', 'https://example.test/image.png']) expect(decodePosterClipboard(text)).toBeNull();
    expect(() => decodePosterClipboard(POSTER_CLIPBOARD_PREFIX + '{')).toThrow(/海报剪贴板内容无效/);
    expect(() => decodePosterClipboard(POSTER_CLIPBOARD_PREFIX + 'null')).toThrow(/普通对象/);
    for (const ending of ['\n', '\r\n']) expect(() => decodePosterClipboard(`unidocs-poster-clipboard/v2${ending}{}`)).toThrow(/版本/);
  });

  it('accepts a Windows CRLF header without changing the editable content or image bytes', () => {
    const { scene, bytes } = mixed();
    (scene.elements.title as TextElement).text = '第一行\n第二行\r\n第三行';
    const original = encodePosterClipboard(scene, bytes, ['photo', 'title']);
    const windows = original.replace(POSTER_CLIPBOARD_PREFIX, POSTER_CLIPBOARD_PREFIX.slice(0, -1) + '\r\n');
    const copied = decodePosterClipboard(windows)!;
    expect(copied).toEqual(decodePosterClipboard(original));
    expect(copied.scene.elements.title).toEqual(scene.elements.title);
    expect(copied.bytes['photo-asset']).toEqual(png);
  });

  it('reports malformed Windows v1 clipboard data as invalid content rather than an unknown version', () => {
    const windowsPrefix = POSTER_CLIPBOARD_PREFIX.slice(0, -1) + '\r\n';
    expect(() => decodePosterClipboard(windowsPrefix + '{broken')).toThrow(/^海报剪贴板内容无效：/);
    const value = payload(); value.extra = true;
    expect(() => decodePosterClipboard(windowsPrefix + JSON.stringify(value))).toThrow(/海报剪贴板内容无效：剪贴板版本或字段不支持/);
  });

  const invalid: { name: string; change: (value: Payload) => void; error: RegExp }[] = [
    { name: 'unknown format', change: value => { value.format = 'unidocs-poster'; }, error: /版本或字段/ },
    { name: 'unknown version', change: value => { value.version = 4; }, error: /版本或字段/ },
    { name: 'additional fields', change: value => { value.extra = true; }, error: /版本或字段/ },
    { name: 'multiple pages', change: value => { value.scene.pageOrder.push('other'); value.scene.pages.other = { name: '另一页', childIds: [], background: 'transparent' }; }, error: /一个页面/ },
    { name: 'empty selection', change: value => { value.scene.pages['page-1'].childIds = []; value.scene.elements = {}; }, error: /没有可粘贴/ },
    { name: 'missing image bytes', change: value => { delete value.assets['photo-asset']; }, error: /素材列表/ },
    { name: 'unlisted image bytes', change: value => { value.assets.extra = ''; }, error: /素材列表/ },
    { name: 'non-string image data', change: value => { value.assets['photo-asset'] = { blob: { hash: 'untrusted' } }; }, error: /素材长度/ },
    { name: 'short image data', change: value => { value.assets['photo-asset'] = ''; }, error: /素材长度/ },
    { name: 'invalid base64', change: value => { const data = value.assets['photo-asset'] as string; value.assets['photo-asset'] = '?' + data.slice(1); }, error: /Base64/ },
    { name: 'external image URL', change: value => { value.assets['photo-asset'] = 'https://example.test/photo.png'; }, error: /素材长度/ },
    { name: 'external element URL', change: value => { Object.assign(value.scene.elements.photo, { url: 'https://example.test/photo.png' }); }, error: /未知字段/ },
    { name: 'opaque blob references', change: value => { Object.assign(value.scene.assets['photo-asset'], { blob: { hash: 'untrusted' } }); }, error: /未知字段/ },
    { name: 'unreferenced assets', change: value => { value.scene.assets.unused = clonePoster(value.scene.assets['photo-asset']); value.assets.unused = value.assets['photo-asset']; }, error: /未被所选元素引用/ },
    { name: 'unreferenced fonts', change: value => { value.scene.fonts['dm-bold'] = { ...BUILTIN_FONTS['dm-bold']! }; }, error: /未被所选元素引用/ },
    { name: 'changed font identity', change: value => { const font = value.scene.fonts['noto-serif-bold']; if (!('digest' in font)) throw new Error('Expected builtin font'); font.digest = 'changed'; }, error: /字体版本或摘要/ },
    { name: 'missing image reference', change: value => { (value.scene.elements.photo as ImageElement).assetId = 'missing'; }, error: /图片引用不存在/ },
    { name: 'duplicate roots', change: value => { value.scene.pages['page-1'].childIds.push('photo'); }, error: /ID 列表/ },
    { name: 'oversized asset metadata', change: value => { value.scene.assets['photo-asset'].byteLength = POSTER_LIMITS.assetBytes + 1; }, error: /数字超出/ },
  ];
  it.each(invalid)('rejects $name before a target scene can be changed', ({ change, error }) => {
    const value = payload(); change(value);
    expect(() => decodePosterClipboard(encodePayload(value))).toThrow(error);
  });

  it('enforces both the cheap character bound and the UTF-8 byte limit before parsing pasted data', () => {
    expect(() => decodePosterClipboard(POSTER_CLIPBOARD_PREFIX + 'x'.repeat(POSTER_LIMITS.nativeBytes))).toThrow(/16 MiB/);
    const windows = POSTER_CLIPBOARD_PREFIX.slice(0, -1) + '\r\n' + ' '.repeat(POSTER_LIMITS.nativeBytes - POSTER_CLIPBOARD_PREFIX.length);
    expect(windows.length).toBe(POSTER_LIMITS.nativeBytes + 1);
    expect(() => decodePosterClipboard(windows)).toThrow(/16 MiB/);
    const unicode = POSTER_CLIPBOARD_PREFIX + '汉'.repeat(Math.ceil(POSTER_LIMITS.nativeBytes / 3));
    expect(unicode.length).toBeLessThan(POSTER_LIMITS.nativeBytes);
    expect(() => decodePosterClipboard(unicode)).toThrow(/16 MiB/);
  });

  it('rejects a valid but oversized encoded selection without changing its source', () => {
    const scene = initialPosterScene(2);
    for (let index = 0; index < POSTER_LIMITS.elements; index++) {
      const id = `path-${index}`;
      scene.elements[id] = { ...elementBase('复杂路径', 100, 100), type: 'path', points: Array(POSTER_LIMITS.pathPoints).fill(-0.12345678901234568), stroke: '#123456', strokeWidth: 1, closed: false, fill: 'transparent' };
      scene.pages['page-1'].childIds.push(id);
    }
    assertPosterScene(scene);
    expect(() => encodePosterClipboard(scene, {}, scene.pages['page-1'].childIds)).toThrow(/16 MiB/);
    expect(Object.keys(scene.elements)).toHaveLength(POSTER_LIMITS.elements);
    expect(scene.elements['path-0']).toMatchObject({ name: '复杂路径', transform: [1, 0, 0, 1, 0, 0] });
  });

  it('retains the target unchanged when pasting would exceed its existing element budget', () => {
    const { scene, bytes } = mixed();
    const copied = decodePosterClipboard(encodePosterClipboard(scene, bytes, ['title']))!;
    const target = initialPosterScene(2);
    for (let index = 0; index < POSTER_LIMITS.elements; index++) {
      const id = `existing-${index}`; target.elements[id] = shape('已有元素'); target.pages['page-1'].childIds.push(id);
    }
    const before = clonePoster(target);
    expect(() => pasteSelection(target, 'page-1', copied)).toThrow(/元素预算/);
    expect(target).toEqual(before);
  });
});
