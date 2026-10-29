import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  initialPosterScene, type LocalAssetBytes, type PosterDraftScene, type Transform,
} from '../../packages/doctype-poster/src/index.js';
import type { PosterDraftScene as LegacyPosterDraftScene, PosterSchemaVersion as LegacyPosterSchemaVersion } from '../../packages/doctype-poster/src/model-v3.js';
import { extractComponent, insertComponent } from '../../packages/view-poster/src/editable-components.js';
import { pasteSelection, type EditorClipboard } from '../../packages/view-poster/src/editor-actions.js';
import {
  decodePosterClipboard, encodePosterClipboard, POSTER_CLIPBOARD_PREFIX_V2, POSTER_CLIPBOARD_PREFIX_V1,
} from '../../packages/view-poster/src/system-clipboard.js';

const fixture = (path: string) => readFileSync(new URL(`../fixtures/v1/${path}`, import.meta.url));
const clipboardText = fixture('clipboard-v1.txt').toString('utf8');
const clipboardPayload = () => JSON.parse(clipboardText.slice(clipboardText.indexOf('\n') + 1)) as {
  format: string; version: number; scene: LegacyPosterDraftScene; assets: Record<string, string>;
};
const componentPayload = () => JSON.parse(fixture('component-v1.poster').toString('utf8')) as {
  scene: LegacyPosterDraftScene; assets: Record<string, { data: string }>;
};
const photo = () => Uint8Array.from(fixture('assets/coffee-still-life.jpg'));
const identity: Transform = [1, 0, 0, 1, 0, 0];

// Test-side composition keeps geometry expectations independent of the editor helpers.
function compose(a: Transform, b: Transform): Transform {
  return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
}
interface Tree { attributes: Record<string, unknown>; world: Transform; children: Tree[] }
function trees(scene: PosterDraftScene, ids: string[], bytes: LocalAssetBytes, parent: Transform = identity): Tree[] {
  return ids.map(id => {
    const element = scene.elements[id], attributes: Record<string, unknown> = { ...element };
    const world = compose(parent, element.transform);
    delete attributes.transform;
    if (element.type === 'group') delete attributes.childIds;
    if (element.type === 'image' && element.assetId) {
      delete attributes.assetId;
      attributes.asset = { metadata: scene.assets[element.assetId], bytes: bytes[element.assetId] };
    }
    return { attributes, world, children: element.type === 'group' ? trees(scene, element.childIds, bytes, world) : [] };
  });
}
function expectTrees(actual: Tree[], expected: Tree[]): void {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((tree, index) => {
    expect(actual[index].attributes).toEqual(tree.attributes);
    tree.world.forEach((value, coordinate) => expect(actual[index].world[coordinate]).toBeCloseTo(value, 10));
    expectTrees(actual[index].children, tree.children);
  });
}
function target(version: LegacyPosterSchemaVersion) {
  const scene: PosterDraftScene = initialPosterScene(version);
  scene.pages['page-1'].name = '已有目标页'; scene.pages['page-1'].background = '#FCFAF4';
  scene.elements.kept = structuredClone(clipboardPayload().scene.elements['fixture-hidden-shape']);
  scene.pages['page-1'].childIds = ['kept'];
  return scene;
}
function independentClipboard(version: 1 | 2 = 1): EditorClipboard {
  const scene = clipboardPayload().scene;
  return { scene: version === 1 ? { ...scene, schemaVersion: 1 } : { ...scene, schemaVersion: 2 },
    ids: [...scene.pages[scene.pageOrder[0]].childIds], bytes: { 'fixture-photo-c': photo() } };
}
function independentComponent(version: LegacyPosterSchemaVersion = 1) {
  const scene = componentPayload().scene;
  return { scene: { ...scene, schemaVersion: version } as PosterDraftScene,
    bytes: { [Object.keys(scene.assets)[0]]: photo() } };
}

describe('frozen v1 clipboard and component transfers', () => {
  it('reads the original clipboard without upgrading its IDs, styles, hierarchy, fonts or photo bytes', () => {
    const source = clipboardPayload(), decoded = decodePosterClipboard(clipboardText)!;
    expect(clipboardText.startsWith(POSTER_CLIPBOARD_PREFIX_V1)).toBe(true);
    expect(decoded.scene).toEqual(source.scene);
    expect(decoded.scene.schemaVersion).toBe(1);
    expect(decoded.ids).toEqual(['fixture-photo-2', 'fixture-edit-text', 'fixture-group']);
    expect(decoded.bytes).toEqual({ 'fixture-photo-c': photo() });
    expect(decodePosterClipboard(clipboardText.replace(POSTER_CLIPBOARD_PREFIX_V1, 'unidocs-poster-clipboard/v1\r\n'))).toEqual(decoded);
    decoded.scene.elements['fixture-edit-text'].name = 'only this decoded copy';
    decoded.bytes['fixture-photo-c'][0] ^= 0xff;
    expect(decodePosterClipboard(clipboardText)).toEqual(independentClipboard());
  });

  it('keeps the v1 envelope when copying an existing v1 document', () => {
    const source = independentClipboard(), before = structuredClone(source);
    const encoded = encodePosterClipboard(source.scene, source.bytes, source.ids);
    expect(encoded.startsWith(POSTER_CLIPBOARD_PREFIX_V1)).toBe(true);
    expect(JSON.parse(encoded.slice(POSTER_CLIPBOARD_PREFIX_V1.length))).toEqual(clipboardPayload());
    expect(source).toEqual(before);
  });

  it('reads an independently relabeled v2 clipboard as v2 without changing its content', () => {
    const payload = clipboardPayload(); payload.version = 2; payload.scene = { ...payload.scene, schemaVersion: 2 };
    const decoded = decodePosterClipboard(POSTER_CLIPBOARD_PREFIX_V2 + JSON.stringify(payload));
    expect(decoded).toEqual(independentClipboard(2));
  });

  it.each([1, 2] as const)('pastes frozen v1 content into v%s with exact editable content and immutable inputs', version => {
    const source = decodePosterClipboard(clipboardText)!, destination = target(version);
    const retainedBytes = { 'history-only-photo': photo() }, before = structuredClone({ source, destination, retainedBytes });
    const result = pasteSelection(destination, 'page-1', source, 0, retainedBytes);
    expect(result.scene.schemaVersion).toBe(version);
    expect(result.scene.pages['page-1']).toEqual({ ...destination.pages['page-1'], childIds: ['kept', ...result.ids] });
    expect(result.scene.elements.kept).toEqual(destination.elements.kept);
    expect(result.scene.fonts).toEqual(clipboardPayload().scene.fonts);
    expect(Object.keys(result.scene.elements)).toHaveLength(9);
    expect(Object.keys(result.scene.assets)).toHaveLength(1);
    expect(Object.values(result.bytes)).toEqual([photo()]);
    expect(Object.keys(result.scene.elements).filter(id => id !== 'kept').every(id => !Object.hasOwn(source.scene.elements, id))).toBe(true);
    const expected = trees(clipboardPayload().scene, source.ids, { 'fixture-photo-c': photo() });
    expected.forEach(tree => { tree.attributes.name = `${tree.attributes.name} 副本`; });
    expectTrees(trees(result.scene, result.ids, result.bytes), expected);
    expect({ source, destination, retainedBytes }).toEqual(before);
    Object.values(result.bytes)[0][0] ^= 0xff;
    expect(source.bytes['fixture-photo-c']).toEqual(photo());
  });

  it.each([1, 2] as const)('inserts the frozen component into v%s while retaining its nested artwork and bytes', version => {
    const source = independentComponent(), destination = target(version);
    destination.pageSize = { width: 612, height: 812 };
    const before = structuredClone({ source, destination });
    const result = insertComponent(destination, 'page-1', source.scene, source.bytes, {}, { x: 0, y: 0 }, '历史组件');
    expect(result.scene.schemaVersion).toBe(version);
    expect(result.scene.pageOrder).toEqual(destination.pageOrder);
    expect(result.scene.pageSize).toEqual(destination.pageSize);
    expect(result.scene.pages['page-1']).toEqual({ ...destination.pages['page-1'], childIds: ['kept', ...result.ids] });
    expect(result.scene.elements.kept).toEqual(destination.elements.kept);
    expect(result.scene.fonts).toEqual(source.scene.fonts);
    expect(Object.keys(result.scene.elements)).toHaveLength(10);
    expect(Object.values(result.bytes)).toEqual([photo()]);
    const wrapper = trees(result.scene, result.ids, result.bytes)[0];
    expect(wrapper.attributes).toMatchObject({ type: 'group', name: '历史组件' });
    // The frozen artboard is 1224 x 1624; this target places it at the origin at 32.5%.
    const expected = trees(source.scene, source.scene.pages['page-1'].childIds, source.bytes, [.325, 0, 0, .325, 0, 0]);
    expected.forEach(tree => { tree.attributes.name = `${tree.attributes.name} 副本`; });
    expectTrees(wrapper.children, expected);
    expect({ source, destination }).toEqual(before);
  });

  it.each([1, 2] as const)('extracts v%s artwork with the frozen component geometry, preserving its source version', version => {
    const source = independentClipboard(version), before = structuredClone(source), baseline = independentComponent();
    const result = extractComponent(source.scene, source.bytes, source.ids);
    expect(result.scene.schemaVersion).toBe(version);
    expect(result.scene.pageSize).toEqual(baseline.scene.pageSize);
    expect(result.scene.pageOrder).toEqual(['page-1']);
    expect(result.scene.pages['page-1'].name).toBe('自定义组件');
    expect(result.scene.pages['page-1'].background).toBe('transparent');
    expect(result.scene.fonts).toEqual(baseline.scene.fonts);
    expect(Object.keys(result.scene.elements)).toHaveLength(8);
    expect(Object.values(result.bytes)).toEqual([photo()]);
    expectTrees(trees(result.scene, result.scene.pages['page-1'].childIds, result.bytes),
      trees(baseline.scene, baseline.scene.pages['page-1'].childIds, baseline.bytes));
    expect(source).toEqual(before);
  });

  const transfer = {
    clipboard: (destination: PosterDraftScene, source: EditorClipboard, bytes: LocalAssetBytes) => pasteSelection(destination, 'page-1', source, 0, bytes),
    component: (destination: PosterDraftScene, source: EditorClipboard, bytes: LocalAssetBytes) => insertComponent(destination, 'page-1', source.scene, source.bytes, bytes),
  };
  it.each(Object.keys(transfer) as (keyof typeof transfer)[])('rejects v2 to v1 %s transfer atomically', action => {
    const source = independentClipboard(2), destination = target(1), bytes = { 'history-only-photo': photo() };
    const before = structuredClone({ source, destination, bytes });
    expect(() => transfer[action](destination, source, bytes)).toThrow(/新版.*旧版文档/);
    expect({ source, destination, bytes }).toEqual(before);
  });

  for (const action of Object.keys(transfer) as (keyof typeof transfer)[]) {
    it.each(['source', 'target'] as const)(`rejects an unknown %s version during ${action} transfer without partial mutation`, invalid => {
      const source = independentClipboard(), destination = target(2), bytes = { 'history-only-photo': photo() };
      Object.assign(invalid === 'source' ? source.scene : destination, { schemaVersion: 5 });
      const before = structuredClone({ source, destination, bytes });
      expect(() => transfer[action](destination, source, bytes)).toThrow(/schemaVersion/);
      expect({ source, destination, bytes }).toEqual(before);
    });
  }

  it('rejects extraction from an unknown source version without changing the source or its assets', () => {
    const source = independentClipboard(); Object.assign(source.scene, { schemaVersion: 5 });
    const before = structuredClone(source);
    expect(() => extractComponent(source.scene, source.bytes, source.ids)).toThrow(/schemaVersion/);
    expect(source).toEqual(before);
  });

  it.each([
    { name: 'unknown header', header: 'unidocs-poster-clipboard/v5\n', version: 1, sceneVersion: 1 },
    { name: 'unknown payload', header: POSTER_CLIPBOARD_PREFIX_V1, version: 5, sceneVersion: 1 },
    { name: 'unknown scene', header: POSTER_CLIPBOARD_PREFIX_V1, version: 1, sceneVersion: 5 },
    { name: 'v2 header with v1 payload', header: POSTER_CLIPBOARD_PREFIX_V2, version: 1, sceneVersion: 1 },
    { name: 'v2 payload with v1 scene', header: POSTER_CLIPBOARD_PREFIX_V2, version: 2, sceneVersion: 1 },
  ])('rejects $name before any target transfer', ({ header, version, sceneVersion }) => {
    const payload = clipboardPayload(); payload.version = version; Object.assign(payload.scene, { schemaVersion: sceneVersion });
    const destination = target(2), bytes = { 'history-only-photo': photo() }, before = structuredClone({ destination, bytes });
    expect(() => {
      const decoded = decodePosterClipboard(header + JSON.stringify(payload));
      if (decoded) pasteSelection(destination, 'page-1', decoded, 0, bytes);
    }).toThrow(/版本|schemaVersion/);
    expect({ destination, bytes }).toEqual(before);
  });
});
