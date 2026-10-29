import { clonePoster, effectivePageSize, identityTransform, multiplyTransform, type PosterDraftScene, type PosterSnapshot, type PosterDraftSceneV3, type PosterSnapshotV3, type Transform } from './model.js';
import * as legacy from './validation-v3.js';
import { assertPosterSceneV4, assertPosterSnapshotV4 } from './validation-v4.js';
import { pathBounds } from './path-geometry.js';
export { assertPosterSceneV4, assertPosterSnapshotV4 } from './validation-v4.js';
export { assertPosterSceneV1, assertPosterSnapshotV1, assertPosterSceneV2, assertPosterSnapshotV2 } from './validation-v3.js';
export function assertPosterSceneV3(value: unknown): asserts value is PosterDraftSceneV3 { legacy.assertPosterScene(value); if (value.schemaVersion !== 3) throw new TypeError('必须使用 v3 海报'); }
export function assertPosterSnapshotV3(value: unknown): asserts value is PosterSnapshotV3 { legacy.assertPosterSnapshot(value); if (value.schemaVersion !== 3) throw new TypeError('必须使用 v3 海报'); }
export function assertPosterScene(value: unknown): asserts value is PosterDraftScene {
  if (value && typeof value === 'object' && 'schemaVersion' in value && value.schemaVersion === 4) assertPosterSceneV4(value); else legacy.assertPosterScene(value);
}
export function assertPosterSnapshot(value: unknown): asserts value is PosterSnapshot {
  if (value && typeof value === 'object' && 'schemaVersion' in value && value.schemaVersion === 4) assertPosterSnapshotV4(value); else legacy.assertPosterSnapshot(value);
}
export function readPosterScene(value: unknown): PosterDraftScene { assertPosterScene(value); const result = clonePoster(value); assertPosterScene(result); return result; }
export function readPosterSnapshot(value: unknown): PosterSnapshot { assertPosterSnapshot(value); const result = clonePoster(value); assertPosterSnapshot(result); return result; }
export function validatePosterScene(value: unknown): string[] { try { assertPosterScene(value); return []; } catch (error) { return [error instanceof Error ? error.message : String(error)]; } }
export function validatePosterSnapshot(value: unknown): string[] { try { assertPosterSnapshot(value); return []; } catch (error) { return [error instanceof Error ? error.message : String(error)]; } }
export type PosterDiagnostic = legacy.PosterDiagnostic;
/** V4 never reports the legacy text-capacity heuristic as font measurement. */
export function checkPosterDocument(scene: PosterDraftScene): PosterDiagnostic[] {
  if (scene.schemaVersion !== 4) return legacy.checkPosterDocument(scene);
  assertPosterSceneV4(scene); const findings: PosterDiagnostic[] = [];
  function visit(elementId: string, pageId: string, parent: Transform): void {
    const element = scene.schemaVersion === 4 ? scene.elements[elementId]! : undefined;
    if (!element || element.hidden || element.opacity === 0) return;
    const transform = multiplyTransform(parent, element.transform);
    if (element.slot?.state === 'placeholder') findings.push({ code: 'placeholder', elementId, pageId, message: `待替换：${element.slot.label}`, estimate: false });
    if (element.type === 'group') { element.childIds.forEach(child => visit(child, pageId, transform)); return; }
    const bounds = element.type === 'path' ? pathBounds(element.geometry, transform) : pathBounds({ kind: 'polyline', points: [0, 0, element.width, 0, element.width, element.height, 0, element.height], closed: true }, transform);
    const page = effectivePageSize(scene, pageId);
    if (bounds.x < -1e-6 || bounds.y < -1e-6 || bounds.x + bounds.width > page.width + 1e-6 || bounds.y + bounds.height > page.height + 1e-6) findings.push({ code: 'outside-page', elementId, pageId, message: `${element.name} 的几何边界超出画板，请确认是否有意裁切（不含描边、阴影与实际字形边界）`, estimate: false });
  }
  for (const pageId of scene.pageOrder) for (const elementId of scene.pages[pageId]!.childIds) visit(elementId, pageId, identityTransform());
  return findings;
}
