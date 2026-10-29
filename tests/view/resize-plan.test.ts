import { describe, expect, it } from 'vitest';
import { applyOperations, assertPosterScene, centerCrop, clonePoster, elementBase, initialPosterScene, invertTransform, multiplyTransform, worldTransform } from '@unidocs/doctype-poster';
import type { PosterDraftScene, TextElement } from '../../packages/doctype-poster/src/model-v3.js';
import { minimumLinearScale, planPageResize, resizeElementBounds, resizeRequestKey, worldFontSize } from '../../packages/view-poster/src/resize-plan.js';

function fixture(): PosterDraftScene {
  return applyOperations(initialPosterScene(3), [
    { type: 'setDefaultPageSize', width: 800, height: 800 },
    { type: 'resizePages', pageIds: ['page-1'], width: 1200, height: 1600, fit: 'none' },
    { type: 'addPage', pageId: 'square', size: { width: 1000, height: 1000 } },
    { type: 'addPage', pageId: 'landscape', size: { width: 1600, height: 900 } },
    { type: 'addElement', pageId: 'page-1', elementId: 'title', element: { ...elementBase('Title', 400, 180, 90, 300), type: 'text', text: 'Readable title', fontId: 'noto-regular', fontSize: 100, fill: '#112233', lineHeight: 1, letterSpacing: 0, align: 'left', verticalAlign: 'top', slot: { key: 'title', label: 'Title', state: 'filled' } } },
    { type: 'addElement', pageId: 'square', elementId: 'shape', element: { ...elementBase('Shape', 100, 100, 100, 100), type: 'shape', kind: 'rect', fill: '#123456', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 } },
  ]);
}
const request = { pageIds: ['page-1'], width: 1600, height: 900, mode: 'adaptive' as const };

describe('owned per-page resize planner', () => {
  it('changes only selected page sizes in none mode without touching any element or default', () => {
    const source = fixture(), before = clonePoster(source), plan = planPageResize(source, { ...request, pageIds: ['square', 'page-1'], mode: 'none' });
    expect(plan.pageIds).toEqual(['page-1', 'square']); expect(plan.scene.pageSize).toEqual(before.pageSize);
    expect(plan.scene.elements).toEqual(before.elements); expect(plan.scene.pages.landscape).toEqual(before.pages.landscape);
    expect(source).toEqual(before); expect(plan.scene).not.toBe(source); assertPosterScene(plan.scene);
  });
  it('uses each actual old page size for contain and leaves group child transforms untouched', () => {
    let source = fixture(); source = applyOperations(source, [{ type: 'groupElements', elementIds: ['title'], groupId: 'group' }]);
    const plan = planPageResize(source, { ...request, pageIds: ['page-1', 'square'], mode: 'contain' });
    expect(plan.scene.elements.group.transform).toEqual(multiplyTransform([.5625, 0, 0, .5625, 462.5, 0], source.elements.group.transform));
    expect(plan.scene.elements.title.transform).toEqual(source.elements.title.transform);
    expect(plan.scene.elements.shape.transform).toEqual(multiplyTransform([.9, 0, 0, .9, 350, 0], source.elements.shape.transform));
  });
  it('rejects duplicate, missing, empty and legacy targets and keys all explicit settings', () => {
    const source = fixture();
    for (const pageIds of [[], ['page-1', 'page-1'], ['gone']]) expect(() => planPageResize(source, { ...request, pageIds })).toThrow();
    expect(() => planPageResize(initialPosterScene(2), request)).toThrow(/迁入/);
    const key = resizeRequestKey(source, request);
    expect(resizeRequestKey(source, { ...request, minimumWorldFontSize: { title: 48, body: 16 }, elements: {} })).toBe(key);
    expect(resizeRequestKey(source, { ...request, elements: { title: { x: { anchor: 'start', start: 45 } } } })).not.toBe(key);
    expect(resizeRequestKey(source, { ...request, minimumWorldFontSize: { title: 50, body: 16 } })).not.toBe(key);
  });
  it('preserves independent text glyph proportions and meets the conservative world minimum', () => {
    const source = fixture(); source.elements.title.transform = [-.4, 0, 0, .8, 320, 300];
    const plan = planPageResize(source, request), before = worldTransform(source, 'title'), after = worldTransform(plan.scene, 'title');
    const relative = multiplyTransform(after, invertTransform(before));
    expect(relative[0]).toBeCloseTo(relative[3], 12); expect(relative[1]).toBe(0); expect(relative[2]).toBe(0);
    expect(worldFontSize(plan.scene, 'title')).toBeCloseTo(48, 10);
    expect((plan.scene.elements.title as TextElement).fontSize).toBe(100);
    expect(plan.scene.pages.landscape).toEqual(source.pages.landscape);
  });
  it('honors fixed edges, centered offsets and stretch margins without persisting operation settings', () => {
    const source = fixture(), plan = planPageResize(source, { ...request, elements: { title: { x: { anchor: 'stretch', start: 50, end: 70 }, y: { anchor: 'end', end: 30 } } } });
    const box = resizeElementBounds(plan.scene, 'title'); expect(box.x).toBe(50); expect(box.width).toBeCloseTo(1480); expect(box.y + box.height).toBeCloseTo(870);
    expect(Object.keys(plan.scene.elements.title).sort()).toEqual(Object.keys(source.elements.title).sort());
    const centered = planPageResize(source, { ...request, elements: { title: { x: { anchor: 'center', offset: -50 }, y: { anchor: 'start', start: 40 } } } });
    const center = resizeElementBounds(centered.scene, 'title'); expect(center.x + center.width / 2).toBeCloseTo(750); expect(center.y).toBe(40);
  });
  it('keeps an entire locked tree unchanged and refuses contain atomically', () => {
    const source = applyOperations(fixture(), [{ type: 'groupElements', elementIds: ['title'], groupId: 'group' }, { type: 'setLocked', elementId: 'title', locked: true }]);
    const before = clonePoster(source), plan = planPageResize(source, request);
    expect(plan.scene.elements).toEqual(source.elements); expect(plan.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'locked-tree', elementId: 'group' })]));
    expect(() => planPageResize(source, { ...request, pageIds: ['square', 'page-1'], mode: 'contain' })).toThrow(/锁定/); expect(source).toEqual(before);
  });
  it('keeps skew, groups and paths as whole uniform transforms and diagnoses small grouped glyphs', () => {
    const source = applyOperations(fixture(), [{ type: 'groupElements', elementIds: ['title'], groupId: 'group' }, { type: 'setTransform', elementId: 'group', transform: [1, .2, .4, .6, 90, 100] }]);
    const plan = planPageResize(source, request), relative = multiplyTransform(worldTransform(plan.scene, 'title'), invertTransform(worldTransform(source, 'title')));
    expect(relative[0]).toBeCloseTo(relative[3], 12); expect(relative[1]).toBeCloseTo(0, 12); expect(relative[2]).toBeCloseTo(0, 12);
    expect(plan.scene.elements.title.transform).toEqual(source.elements.title.transform);
    expect(plan.findings.some(finding => finding.code === 'minimum-font')).toBe(true);
    expect(minimumLinearScale([1, 0, 1000, 1, 0, 0])).toBeCloseTo(.000999999, 9);
  });
  it('preserves image bytes metadata, mask, focal point and relative cover zoom across aspect ratios', () => {
    const source = fixture(); source.assets.photo = { width: 1800, height: 1200, byteLength: 10, mediaType: 'image/jpeg' };
    const base = centerCrop(1800, 1200, 400, 800), crop = { x: .5 - base.width / 4, y: .5 - base.height / 4, width: base.width / 2, height: base.height / 2 };
    source.elements.photo = { ...elementBase('Photo', 400, 800, 700, 100), type: 'image', assetId: 'photo', fit: 'cover', crop, mask: 'ellipse', adjustments: { brightness: .2, contrast: .1, saturation: .3, grayscale: false } }; source.pages['page-1'].childIds.push('photo');
    const plan = planPageResize(source, request), after = plan.scene.elements.photo;
    if (after.type !== 'image') throw new Error('Expected image');
    expect(after.assetId).toBe('photo'); expect(after.mask).toBe('ellipse'); expect(after.adjustments).toEqual(source.elements.photo.adjustments); expect(plan.scene.assets).toEqual(source.assets);
    expect(after.crop.x + after.crop.width / 2).toBeCloseTo(.5, 12); expect(after.crop.y + after.crop.height / 2).toBeCloseTo(.5, 12);
    expect(centerCrop(1800, 1200, after.width, after.height).width / after.crop.width).toBeCloseTo(2, 12);
    expect(after.crop.width * 1800 / (after.crop.height * 1200)).toBeCloseTo(after.width / after.height, 10);
  });
  it('reports an unsatisfiable fixed frame rather than squeezing or deleting content', () => {
    const source = fixture(), plan = planPageResize(source, { ...request, elements: { title: { x: { anchor: 'stretch', start: 900, end: 900 } } } });
    expect(plan.findings.some(finding => finding.code === 'unsatisfiable-frame' && finding.severity === 'error')).toBe(true); expect(plan.scene.elements.title).toEqual(source.elements.title);
  });
  it('retains even a tiny skew instead of introducing relative glyph distortion', () => {
    const source = fixture(); source.elements.title.transform = [1e-3, 5e-9, 0, 1, 200, 200];
    const plan = planPageResize(source, request), relative = multiplyTransform(worldTransform(plan.scene, 'title'), invertTransform(worldTransform(source, 'title')));
    expect(relative[0]).toBeCloseTo(relative[3], 12); expect(relative[1]).toBeCloseTo(0, 12); expect(relative[2]).toBeCloseTo(0, 12);
    expect(plan.scene.elements.title.transform[1]).not.toBe(0);
  });
  it('reports that grouped children cannot use independent frame anchors', () => {
    const source = applyOperations(fixture(), [{ type: 'groupElements', elementIds: ['title'], groupId: 'group' }]);
    const plan = planPageResize(source, { ...request, elements: { title: { x: { anchor: 'start', start: 100 } } } });
    expect(plan.scene.elements.title).toEqual(source.elements.title);
    expect(plan.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'grouped-anchor', elementId: 'title', severity: 'warning' })]));
  });
  it('aggregates dense collisions by element with exact total pairs and bounded navigation samples', () => {
    const source = initialPosterScene(3); source.pages['page-1'].size = { width: 4000, height: 4000 };
    const elements: NonNullable<Parameters<typeof planPageResize>[1]['elements']> = Object.fromEntries(Array.from({ length: 200 }, (_, index) => {
      const id = `shape-${index}`; source.elements[id] = { ...elementBase(id, 10, 10, (index % 20) * 20, Math.floor(index / 20) * 20), type: 'shape', kind: 'rect', fill: '#123456', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
      source.pages['page-1'].childIds.push(id); return [id, { x: { anchor: 'start', start: 0 }, y: { anchor: 'start', start: 0 } }];
    }));
    const plan = planPageResize(source, { pageIds: ['page-1'], width: 4000, height: 4000, mode: 'adaptive', elements });
    const collisions = plan.findings.filter(finding => finding.code === 'collision');
    expect(collisions).toHaveLength(200); expect(collisions.reduce((sum, finding) => sum + finding.collisionCount!, 0) / 2).toBe(19_900);
    for (const finding of collisions) {
      expect(finding.collisionCount).toBe(199); expect(finding.relatedElementIds).toHaveLength(5);
      expect(finding.relatedElementIds).not.toContain(finding.elementId); expect(finding.relatedElementIds!.every(id => !!plan.scene.elements[id])).toBe(true);
    }
  });
});
