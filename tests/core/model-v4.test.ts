import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeSValue, encodeSValue, isSBlob } from '@unidocs/svalue-codec';
import type { SValue } from '@unidocs/protocol';
import { initialPosterScene, initialPosterSnapshot, clonePoster, toDraftScene } from '../../packages/doctype-poster/src/model.js';
import { assertPosterScene, readPosterSnapshot } from '../../packages/doctype-poster/src/validation.js';
import { migratePosterScene, migratePosterSnapshot, migratePosterSnapshotToV4 } from '../../packages/doctype-poster/src/migrations.js';
import { posterSnapshotSchemaForVersion, posterOperationSchemaForVersion, posterLocationSchemaForVersion } from '../../packages/doctype-poster/src/contract.js';
import { POSTER_TEMPLATES, instantiateTemplate } from '../../packages/doctype-poster/src/template.js';
import { TEXT_COMPOSITIONS, BADGE_COMPONENTS, createTextComposition, createBadgeComponent } from '../../packages/doctype-poster/src/text-compositions.js';
import { VECTOR_ICONS, createVectorIcon } from '../../packages/doctype-poster/src/vector-icons.js';
import { richScene } from './v4-test-support.js';
const fixture = (version: number, path: string) => readFileSync(new URL(`../fixtures/v${version}/${path}`, import.meta.url));
describe('v4 model and explicit structural migration', () => {
  it.each([1, 2, 3] as const)('leaves v%i captured contracts and initial states exact', version => {
    expect(posterSnapshotSchemaForVersion(version)).toEqual(JSON.parse(fixture(version, 'contracts/snapshot.json').toString()));
    expect(posterOperationSchemaForVersion(version)).toEqual(JSON.parse(fixture(version, 'contracts/operations.json').toString()));
    expect(posterLocationSchemaForVersion(version)).toEqual(JSON.parse(fixture(version, 'contracts/location.json').toString()));
    expect(initialPosterSnapshot(version)).toEqual(decodeSValue(fixture(version, `initial-v${version}.svalue`)));
  });
  it('keeps the independently captured v3 fixture bytes immutable', () => {
    const manifest = JSON.parse(fixture(3, 'manifest.json').toString()) as { files: Array<{ path: string; byteLength: number; sha256: string }> };
    for (const entry of manifest.files) { const bytes = fixture(3, entry.path); expect(bytes.byteLength, entry.path).toBe(entry.byteLength); expect(createHash('sha256').update(bytes).digest('hex'), entry.path).toBe(entry.sha256); }
  });
  it.each([1, 2, 3] as const)('migrates formal v%i structurally while retaining IDs, raw text and real SBlobs', version => {
    const source = readPosterSnapshot(decodeSValue(fixture(version, `formal-v${version}.svalue`))), before = clonePoster(source), next = migratePosterSnapshotToV4(source);
    expect(next.schemaVersion).toBe(4); expect(next.pageOrder).toEqual(source.pageOrder); expect(next.fontSources).toEqual({}); expect(source).toEqual(before);
    for (const [id, old] of Object.entries(source.elements)) {
      const current = next.elements[id]!; expect(current.transform).toEqual(old.transform); expect(current.blendMode).toBe('normal');
      if (old.type === 'text' && current.type === 'text' && 'fontId' in old) { expect(current.text).toBe(old.text); expect(current.runs).toHaveLength(old.text ? 1 : 0); expect(current.defaultStyle.fontId).toBe(old.fontId); expect(current).not.toHaveProperty('fontId'); }
      if (old.type === 'path' && current.type === 'path' && 'points' in old) expect(current.geometry).toEqual({ kind: 'polyline', points: old.points, closed: old.closed });
    }
    for (const [id, asset] of Object.entries(next.assets)) { expect(isSBlob(asset.blob)).toBe(true); expect(asset.blob).toBe(source.assets[id]!.blob); }
    expect(decodeSValue(encodeSValue(next as unknown as SValue))).toEqual(next);
    expect(migratePosterSnapshot(next, 4)).toEqual(next);
    for (const target of [1, 2, 3] as const) { expect(() => migratePosterSnapshot(next, target)).toThrow(/新版/); expect(() => migratePosterScene(toDraftScene(next), target)).toThrow(/新版/); }
  });
  it('requires the closed v4 text shape and rejects future versions', () => {
    expect(initialPosterScene().schemaVersion).toBe(4); const scene = richScene();
    expect(() => assertPosterScene({ ...scene, schemaVersion: 5 })).toThrow();
    for (const field of ['fontId', 'fontSize', 'fill', 'lineHeight', 'letterSpacing', 'align']) { const bad = clonePoster(scene); Object.assign(bad.elements.text!, { [field]: 'legacy' }); expect(() => assertPosterScene(bad)).toThrow(); }
    const missing = clonePoster(scene); delete (missing.elements.text as unknown as { runs?: unknown }).runs; expect(() => assertPosterScene(missing)).toThrow();
    expect(() => migratePosterScene(scene, 5 as 4)).toThrow(/版本/);
  });
  it('constructs all catalog defaults as v4 while explicit legacy versions retain the exact geometry', () => {
    for (const entry of POSTER_TEMPLATES) {
      let a = 0, b = 0; const legacy = instantiateTemplate(entry.id, { targetVersion: 3, idFactory: prefix => `${prefix}-${++a}` }), before = clonePoster(legacy);
      const current = instantiateTemplate(entry.id, { idFactory: prefix => `${prefix}-${++b}` }), expected = migratePosterScene(legacy, 4);
      if (expected.schemaVersion !== 4) throw new Error('Expected structural v4 migration');
      const chinese = entry.id === 'atelier-editorial-set' ? '日常之间' : entry.id === 'slow-coffee-set' ? '慢慢风味' : undefined;
      if (chinese) {
        let authoredFooters = 0;
        for (const element of Object.values(expected.elements)) {
          if (element.type !== 'text' || element.slot?.key !== 'series') continue;
          expect(element.text.slice(0, 4), entry.id).toBe(chinese);
          expect(element.defaultStyle.fontId, entry.id).toBe('dm-regular');
          expect(element.runs, entry.id).toEqual([{ start: 0, end: element.text.length, style: element.defaultStyle }]);
          element.runs = [
            { start: 0, end: 4, style: { ...element.defaultStyle, fontId: 'noto-regular' } },
            { start: 4, end: element.text.length, style: { ...element.defaultStyle, fontId: 'dm-regular' } },
          ];
          authoredFooters++;
        }
        expect(authoredFooters, entry.id).toBe(5);
      }
      // Only those ten bilingual footers may have different runs; compare every other field,
      // including all element geometry, page trees, styles, resources and fonts.
      expect(current, entry.id).toEqual(expected); expect(legacy, entry.id).toEqual(before); assertPosterScene(current);
    }
    for (const [entries, factory] of [[TEXT_COMPOSITIONS, createTextComposition], [BADGE_COMPONENTS, createBadgeComponent], [VECTOR_ICONS, createVectorIcon]] as const) for (const entry of entries) {
      expect(factory(entry.id), entry.id).toEqual(migratePosterScene(factory(entry.id, 3), 4));
      for (const version of [1, 2, 3] as const) expect(factory(entry.id, version).schemaVersion).toBe(version);
    }
  });
});
