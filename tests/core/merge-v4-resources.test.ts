import { describe, expect, it } from 'vitest';
import { planV4Merge, type MergeChoice, type V4MergeInput } from '../../packages/doctype-poster/src/merge-v4.js';
import { digestBytes } from '../../packages/doctype-poster/src/text-layout/identity.js';
import { FONT_EMBEDDING_POLICY_VERSION } from '../../packages/doctype-poster/src/model-v4.js';
import { richScene } from './v4-test-support.js';
import { add, candidate, chosen, copy, input, merged, remove, resolve, scene, shape } from './merge-v4-test-support.js';

type Side = V4MergeInput['local'];
function image(side: Side, id = 'photo', bytes = new Uint8Array([1, 2, 3])): void {
  side.scene.assets[id] = { byteLength: bytes.length, mediaType: 'image/png', width: 1, height: 1 }; side.bytes[id] = bytes;
}
function imageElement(side: Side, id = 'picture', resourceId = 'photo'): void {
  const { kind: _kind, fill: _fill, stroke: _stroke, strokeWidth: _strokeWidth, cornerRadius: _cornerRadius, ...base } = shape(id);
  add(side.scene, id, 'page-1', { ...base, type: 'image', assetId: resourceId, fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 } });
}
function font(side: Side, id = 'source', fontId = 'user', bytes = new Uint8Array([5, 6, 7])): void {
  side.scene.fontSources[id] = { byteLength: bytes.length, digest: digestBytes(bytes), mediaType: 'font/ttf', embedding: { fsType: 0, policyVersion: FONT_EMBEDDING_POLICY_VERSION } };
  side.scene.fonts[fontId] = { kind: 'user', sourceId: id, family: 'Example', postscriptName: 'Example-Regular', weight: 400, style: 'normal' }; side.bytes[id] = bytes;
}
function photos(): V4MergeInput {
  const data = input(scene([])); for (const side of ['base', 'local', 'remote'] as const) { image(data[side]); imageElement(data[side]); } return data;
}
describe('v4 merge resource identity', () => {
  it('shares only equal IDs, metadata and actual bytes across the sides', () => {
    const data = photos(), plan = planV4Merge(data), result = candidate(resolve(plan));
    expect(plan.conflicts).toEqual([]); expect(plan.retention).toMatchObject({ totalBytes: 3, imageCount: 1 }); expect(result.resourceBindings).toHaveLength(1);
    image(data.local, 'other', new Uint8Array([1, 2, 3])); expect(planV4Merge(data).retention).toMatchObject({ totalBytes: 6, imageCount: 2 });
  });
  it('detects equal-metadata equal-length byte changes and requires a dependent image choice', () => {
    const data = photos(); data.local.bytes.photo = new Uint8Array([1, 2, 4]); const before = copy(data), plan = planV4Merge(data);
    expect(plan.conflicts.map(row => row.kind)).toEqual(['resource-identity', 'dependent-field']); expect(plan.retention.totalBytes).toBe(6);
    const choices = Object.fromEntries(plan.conflicts.map(conflict => [conflict.id, conflict.kind === 'resource-identity' ? 'keep-both' : 'local'])) as Record<string, MergeChoice>;
    const result = candidate(resolve(plan, choices)); const element = result.scene.elements.picture!; if (element.type !== 'image') throw new Error('fixture');
    expect(element.assetId).not.toBe('photo'); expect(result.scene.assets.photo).toEqual(data.remote.scene.assets.photo);
    expect(result.resourceBindings.find(binding => binding.outputId === element.assetId)!.digest).toBe(digestBytes(data.local.bytes.photo)); expect(data).toEqual(before);
  });
  it('never remaps the remote original resource into a different content identity', () => {
    const data = photos(); data.local.bytes.photo = new Uint8Array([9, 8, 7]); const plan = planV4Merge(data), result = candidate(resolve(plan, chosen(plan, 'local')));
    const binding = result.resourceBindings[0]!; expect(binding.outputId).not.toBe('photo'); expect(binding.source.side).toBe('local');
    expect(plan.resourceCandidates.find(row => row.source.side === 'remote')!.outputId).toBe('photo');
  });
  it('rejects inconsistent resource and entity choices instead of substituting content', () => {
    const data = photos(); data.local.bytes.photo = new Uint8Array([9, 8, 7]); const plan = planV4Merge(data);
    const choices = Object.fromEntries(plan.conflicts.map(row => [row.id, row.kind === 'resource-identity' ? 'local' : 'remote'])) as Record<string, MergeChoice>;
    expect(resolve(plan, choices).status).toBe('blocked');
  });
  it('retains the original image when a delete/modify choice keeps a dependent element', () => {
    const data = photos(); remove(data.local.scene, 'picture'); delete data.local.scene.assets.photo; delete data.local.bytes.photo; data.remote.scene.elements.picture!.name = 'remote edit';
    const plan = planV4Merge(data), result = candidate(resolve(plan, chosen(plan, 'remote')));
    expect(result.scene.assets.photo).toEqual(data.remote.scene.assets.photo); expect(result.resourceBindings).toHaveLength(1);
  });
  it('separates cross-side image/font source namespace collisions', () => {
    const data = input(scene([])); image(data.remote, 'shared'); font(data.local, 'shared');
    const plan = planV4Merge(data), result = candidate(resolve(plan, chosen(plan, 'keep-both')));
    expect(result.scene.assets.shared).toBeDefined(); expect(result.scene.fontSources.shared).toBeUndefined();
    const fontEntry = result.scene.fonts.user!; if (fontEntry.kind !== 'user') throw new Error('fixture'); expect(fontEntry.sourceId).not.toBe('shared'); expect(result.scene.fontSources[fontEntry.sourceId]).toBeDefined();
    expect(new Set(result.resourceBindings.map(row => row.outputId)).size).toBe(2);
  });
  it('rewrites user source and instance references in default style, runs and hidden text', () => {
    const data = input(richScene());
    for (const side of ['base', 'local', 'remote'] as const) {
      font(data[side]); const text = data[side].scene.elements.text!; if (text.type !== 'text') throw new Error('fixture');
      text.hidden = true; text.defaultStyle.fontId = 'user'; text.runs[0]!.style.fontId = 'user';
    }
    font(data.local, 'source', 'user', new Uint8Array([7, 8, 9])); const plan = planV4Merge(data);
    expect(plan.conflicts.map(row => row.kind)).toEqual(['resource-identity', 'font-instance', 'text-content']);
    const choices = Object.fromEntries(plan.conflicts.map(row => [row.id, row.kind === 'text-content' ? 'local' : 'keep-both'])) as Record<string, MergeChoice>;
    const result = candidate(resolve(plan, choices)), text = result.scene.elements.text!; if (text.type !== 'text') throw new Error('fixture');
    expect(text.defaultStyle.fontId).not.toBe('user'); expect(text.runs[0]!.style.fontId).toBe(text.defaultStyle.fontId); expect(text.hidden).toBe(true);
    const selected = result.scene.fonts[text.defaultStyle.fontId]!; if (selected.kind !== 'user') throw new Error('fixture'); expect(selected.sourceId).not.toBe('source');
    expect(result.scene.fontSources.source!.digest).toBe(digestBytes(data.remote.bytes.source)); expect(result.scene.fontSources[selected.sourceId]!.digest).toBe(digestBytes(data.local.bytes.source));
  });
  it('keeps an empty text default user-font dependency', () => {
    const data = input(richScene(''));
    for (const side of ['base', 'local', 'remote'] as const) { font(data[side]); const text = data[side].scene.elements.text!; if (text.type !== 'text') throw new Error('fixture'); text.defaultStyle.fontId = 'user'; }
    const result = merged(data); expect(result.scene.fonts.user).toBeDefined(); expect(result.resourceBindings.some(row => row.source.id === 'source')).toBe(true);
  });
  it('rejects false font digests, missing bytes, shared buffers and builtin rebindings', () => {
    const data = input(scene([])); font(data.local); data.local.bytes.source![0] = 100; expect(() => planV4Merge(data)).toThrow(/摘要/);
    const missing = photos(); delete missing.local.bytes.photo; expect(() => planV4Merge(missing)).toThrow(/字节/);
    const shared = photos(); shared.local.bytes.photo = new Uint8Array(new SharedArrayBuffer(3)); expect(() => planV4Merge(shared)).toThrow(/共享/);
    const builtin = input(richScene()); builtin.local.scene.fonts['noto-regular']!.weight = 200; expect(() => planV4Merge(builtin)).toThrow(/字体/);
  });
  it('captures byte identity synchronously without retaining public mutable bytes', () => {
    const data = photos(), plan = planV4Merge(data), digest = plan.resourceCandidates[0]!.digest; data.base.bytes.photo![0] = 100;
    expect(plan.resourceCandidates[0]!.digest).toBe(digest); expect(JSON.stringify(plan)).not.toContain('Uint8Array'); expect(candidate(resolve(plan)).resourceBindings[0]!.digest).toBe(digest);
  });
  it('reserves generated IDs against every original declaration', () => {
    const data = photos(); data.local.bytes.photo = new Uint8Array([1, 2, 4]); const initial = planV4Merge(data), generated = initial.resourceCandidates.find(row => row.source.side === 'local')!.outputId;
    image(data.remote, generated); const plan = planV4Merge(data), renamed = plan.resourceCandidates.find(row => row.source.side === 'local')!.outputId;
    expect(renamed).toBe(`${generated}-1`); expect(new Set(plan.resourceCandidates.map(row => row.outputId)).size).toBe(3);
  });
  it('retains unreferenced and unselected base resources in the plan budget', () => {
    const data = input(scene([])); image(data.base, 'historical'); image(data.local, 'candidate'); image(data.remote, 'candidate', new Uint8Array([4, 5, 6]));
    const plan = planV4Merge(data); expect(plan.retention.totalBytes).toBe(9); const result = candidate(resolve(plan, chosen(plan, 'remote')));
    expect(result.scene.assets.historical).toBeUndefined(); expect(plan.resourceCandidates.some(row => row.source.id === 'historical')).toBe(true); expect(plan.retention.totalBytes).toBe(9);
  });
  it('protects locked images against resource rebinding while allowing keep-both plus remote content', () => {
    const data = photos(); data.remote.scene.elements.picture!.locked = true; data.local.bytes.photo = new Uint8Array([4, 5, 6]); const plan = planV4Merge(data);
    expect(resolve(plan, chosen(plan, 'local')).status).toBe('blocked');
    const choices = Object.fromEntries(plan.conflicts.map(row => [row.id, row.kind === 'resource-identity' ? 'keep-both' : 'remote'])) as Record<string, MergeChoice>;
    const result = candidate(resolve(plan, choices)); expect(result.scene.elements.picture).toEqual(data.remote.scene.elements.picture); expect(result.scene.assets).toHaveProperty('photo'); expect(Object.keys(result.scene.assets)).toHaveLength(2);
  });
  it('protects locked text against user-font source and instance rebinding', () => {
    const data = input(richScene()); for (const side of ['base', 'local', 'remote'] as const) { font(data[side]); const text = data[side].scene.elements.text!; if (text.type !== 'text') throw new Error('fixture'); text.defaultStyle.fontId = 'user'; text.runs[0]!.style.fontId = 'user'; }
    data.remote.scene.elements.text!.locked = true; font(data.local, 'source', 'user', new Uint8Array([9, 9, 9])); const plan = planV4Merge(data);
    expect(resolve(plan, chosen(plan, 'local')).status).toBe('blocked');
    const choices = Object.fromEntries(plan.conflicts.map(row => [row.id, row.kind === 'text-content' ? 'remote' : 'keep-both'])) as Record<string, MergeChoice>;
    expect(candidate(resolve(plan, choices)).scene.elements.text).toEqual(data.remote.scene.elements.text);
  });
  it('rejects an over-budget retained union even when one side is selected', () => {
    const data = input(scene([])), half = 3 * 1024 * 1024; image(data.local, 'same', new Uint8Array(half)); image(data.remote, 'same', new Uint8Array(half + 1));
    const plan = planV4Merge(data); expect(plan.retention.totalBytes).toBe(6 * 1024 * 1024 + 1); expect(resolve(plan, chosen(plan, 'local')).status).toBe('blocked');
    const boundary = input(scene([])); image(boundary.local, 'left', new Uint8Array(half)); image(boundary.remote, 'right', new Uint8Array(half));
    expect(merged(boundary).resourceBindings).toHaveLength(2);
  });
  it.each([['image', 32], ['source', 8], ['font', 64]] as const)('checks the final %s count at %i and one over', (kind, maximum) => {
    for (const total of [maximum, maximum + 1]) {
      const data = input(scene([]));
      for (let i = 0; i < total; i++) {
        const side = i % 2 ? data.local : data.remote;
        if (kind === 'image') image(side, `image-${i}`);
        else if (kind === 'source') font(side, `source-${i}`, `font-${i}`);
        else { if (!side.scene.fontSources.source) font(side, 'source', 'font-0'); side.scene.fonts[`font-${i}`] = { ...side.scene.fonts['font-0']! }; }
      }
      if (kind === 'font') { delete data.local.scene.fonts['font-0']; if (total % 2 === 0) delete data.remote.scene.fonts[`font-${total}`]; }
      const plan = planV4Merge(data), result = resolve(plan); expect(result.status).toBe(total === maximum ? 'candidate' : 'blocked');
    }
  });
  it('enforces decoded-image pixel limits and single-resource source bounds', () => {
    const data = input(scene([])); image(data.local, 'l'); image(data.remote, 'r'); data.local.scene.assets.l!.width = 4000; data.local.scene.assets.l!.height = 4000; data.remote.scene.assets.r!.width = 4000; data.remote.scene.assets.r!.height = 4000;
    expect(merged(data).resourceBindings).toHaveLength(2); image(data.local, 'extra'); expect(resolve(planV4Merge(data)).status).toBe('blocked');
    const invalid = input(scene([])); image(invalid.local, 'huge', new Uint8Array(5 * 1024 * 1024 + 1)); expect(() => planV4Merge(invalid)).toThrow();
  });
});
