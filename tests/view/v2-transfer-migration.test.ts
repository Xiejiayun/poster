import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  applyOperations, clonePoster, effectivePageSize, importNativePoster, initialPosterScene, migratePosterSceneToV3,
  worldTransform, type LocalAssetBytes, type PosterDraftScene, type Transform,
} from '@unidocs/doctype-poster';
import { captureSelection, pasteSelection } from '../../packages/view-poster/src/editor-actions.js';
import { extractComponent, insertComponent } from '../../packages/view-poster/src/editable-components.js';
import { decodePosterClipboard, encodePosterClipboard, POSTER_CLIPBOARD_PREFIX_V3, POSTER_CLIPBOARD_PREFIX_V2 } from '../../packages/view-poster/src/system-clipboard.js';

const fixture = (path: string) => Uint8Array.from(readFileSync(new URL(`../fixtures/v2/${path}`, import.meta.url)));
const rawClipboard = new TextDecoder().decode(fixture('clipboard-v2.txt'));
const original = () => JSON.parse(rawClipboard.slice(rawClipboard.indexOf('\n') + 1)) as { scene: PosterDraftScene; assets: Record<string, string> };
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function tree(scene: PosterDraftScene, ids: string[], bytes: LocalAssetBytes): unknown[] {
  return ids.map(id => {
    const element = scene.elements[id], attributes: Record<string, unknown> = { ...element };
    delete attributes.transform; delete attributes.childIds;
    if (element.type === 'image' && element.assetId) {
      delete attributes.assetId; attributes.asset = { ...scene.assets[element.assetId], hash: hash(bytes[element.assetId]) };
    }
    return { attributes, world: worldTransform(scene, id), children: element.type === 'group' ? tree(scene, element.childIds, bytes) : [] };
  });
}
function sourceBytes() { return Object.fromEntries(Object.entries(original().assets).map(([id, data]) => [id, Uint8Array.from(Buffer.from(data, 'base64'))])); }
function mixedTarget() {
  return applyOperations(initialPosterScene(3), [
    { type: 'setDefaultPageSize', width: 640, height: 640 },
    { type: 'resizePages', pageIds: ['page-1'], width: 1000, height: 800, fit: 'none' },
    { type: 'addPage', pageId: 'untouched', name: '保留页', size: { width: 900, height: 1600 } },
  ]);
}

describe('frozen merged-M2 transfers into v3', () => {
  it('reads fixed v2 clipboard bytes without upgrading and keeps v2 on copy and CRLF headers', () => {
    const decoded = decodePosterClipboard(rawClipboard)!, payload = original();
    expect(decoded.scene).toEqual(payload.scene); expect(decoded.scene.schemaVersion).toBe(2);
    expect(Object.keys(decoded.bytes)).toEqual(Object.keys(payload.assets));
    for (const id of Object.keys(decoded.bytes)) expect(hash(decoded.bytes[id])).toBe(hash(sourceBytes()[id]));
    expect(decodePosterClipboard(rawClipboard.replace(POSTER_CLIPBOARD_PREFIX_V2, 'unidocs-poster-clipboard/v2\r\n'))!.scene).toEqual(payload.scene);
    const copied = encodePosterClipboard(decoded.scene, decoded.bytes, decoded.ids);
    expect(copied.startsWith(POSTER_CLIPBOARD_PREFIX_V2)).toBe(true);
    expect(decodePosterClipboard(copied)!.scene).toEqual(payload.scene);
  });

  it('pastes fixed v2 content into v3 with exact editable geometry, fonts, locks and photo bytes', () => {
    const source = decodePosterClipboard(rawClipboard)!, target = mixedTarget(), before = clonePoster(target);
    const result = pasteSelection(target, 'page-1', source, 0);
    const expected = clonePoster(source.scene);
    source.ids.forEach(id => { expected.elements[id].name += ' 副本'; });
    expect(tree(result.scene, result.ids, result.bytes)).toEqual(tree(expected, source.ids, source.bytes));
    expect(result.scene.schemaVersion).toBe(3); expect(result.scene.pageSize).toEqual(target.pageSize);
    expect(effectivePageSize(result.scene, 'page-1')).toEqual({ width: 1000, height: 800 });
    expect(result.scene.pages.untouched).toEqual(target.pages.untouched);
    expect(result.scene.fonts).toEqual(source.scene.fonts); expect(target).toEqual(before);
    expect(source.scene).toEqual(original().scene);
  });

  it('reads the actual component file and uses both actual page sizes during uniform insertion', async () => {
    const raw = JSON.parse(new TextDecoder().decode(fixture('component-v2.poster'))) as { scene: PosterDraftScene };
    const imported = await importNativePoster(fixture('component-v2.poster'), { targetVersion: 3 });
    expect(imported.scene).toEqual(migratePosterSceneToV3(raw.scene));
    const source = imported.scene; source.pageSize = { width: 64, height: 64 };
    const target = mixedTarget(), before = clonePoster({ source, target });
    const result = insertComponent(target, 'page-1', source, imported.assets, {}, { x: 0, y: 0 });
    const sourceSize = effectivePageSize(source, source.pageOrder[0]), ratio = Math.min(1, 800 / sourceSize.width, 520 / sourceSize.height);
    const wrapper = result.scene.elements[result.ids[0]];
    expect(wrapper.type).toBe('group'); if (wrapper.type !== 'group') throw new Error('Expected grouped component');
    for (const [index, root] of source.pages[source.pageOrder[0]].childIds.entries()) {
      const sourceWorld = worldTransform(source, root), actual = worldTransform(result.scene, wrapper.childIds[index]);
      const expected: Transform = sourceWorld.map(value => value * ratio) as Transform;
      expected.forEach((value, coordinate) => expect(actual[coordinate]).toBeCloseTo(value, 10));
    }
    expect(result.scene.pageSize).toEqual(target.pageSize); expect(result.scene.pages.untouched).toEqual(target.pages.untouched);
    expect({ source, target }).toEqual(before);
  });

  it('encodes a v3 clipboard with the selected actual page size and extracts an independently sized component', () => {
    const source = migratePosterSceneToV3(original().scene), pageId = source.pageOrder[0], ids = source.pages[pageId].childIds;
    source.pageSize = { width: 640, height: 640 }; source.pages[pageId].size = { width: 900, height: 1600 };
    const encoded = encodePosterClipboard(source, sourceBytes(), ids), decoded = decodePosterClipboard(encoded)!;
    expect(encoded.startsWith(POSTER_CLIPBOARD_PREFIX_V3)).toBe(true);
    expect(decoded.scene.pageSize).toEqual({ width: 900, height: 1600 });
    expect(effectivePageSize(decoded.scene, pageId)).toEqual(decoded.scene.pageSize);
    expect(tree(decoded.scene, decoded.ids, decoded.bytes)).toEqual(tree(source, ids, sourceBytes()));
    const extracted = extractComponent(source, sourceBytes(), ids);
    expect(extracted.scene.schemaVersion).toBe(3);
    expect(effectivePageSize(extracted.scene, 'page-1')).toEqual(extracted.scene.pageSize);
    expect(source.pageSize).toEqual({ width: 640, height: 640 });
    expect(decodePosterClipboard('ordinary\r\ntext')).toBeNull();
    expect(() => decodePosterClipboard(encoded.replace('/v3\n', '/v5\n'))).toThrow('版本不支持');
  });

  it.each([1, 2] as const)('rejects v3 to v%s clipboard and component downgrades without partial mutation', version => {
    const source = migratePosterSceneToV3(original().scene), target = initialPosterScene(version), before = clonePoster(target);
    const copied = captureSelection(source, sourceBytes(), source.pages[source.pageOrder[0]].childIds);
    expect(() => pasteSelection(target, 'page-1', copied, 0)).toThrow('新版组件不能导入旧版');
    expect(() => insertComponent(target, 'page-1', source, sourceBytes())).toThrow('新版组件不能导入旧版');
    expect(target).toEqual(before);
  });

  it('rejects cross-page extraction instead of assigning the first page size to mixed roots', () => {
    const source = migratePosterSceneToV3(original().scene), firstId = source.pages[source.pageOrder[0]].childIds[0];
    const element = clonePoster(source.elements[firstId]);
    if (element.type === 'group') throw new Error('Fixture first root must be a non-group');
    const extended = applyOperations(source, [{ type: 'addPage', pageId: 'another', size: { width: 800, height: 800 } },
      { type: 'addElement', pageId: 'another', elementId: 'new-root', element }]);
    expect(() => extractComponent(extended, sourceBytes(), [firstId, 'new-root'])).toThrow('同一页面');
  });
});
