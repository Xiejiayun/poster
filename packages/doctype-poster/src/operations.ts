import type { PosterDraftScene, LegacyPosterDraftScene, PosterDraftSceneV1, PosterDraftSceneV2, PosterDraftSceneV3, PosterDraftSceneV4, PosterElement, Transform } from './model.js';
import * as legacy from './operations-v3.js';
import * as v4 from './operations-v4.js';
export type { PosterOperationV4, ElementStylePatchV4 } from './operations-v4.js';
export type LegacyPosterOperation = legacy.PosterOperation;
export type LegacyElementStylePatch = legacy.ElementStylePatch;
export type ElementStylePatch = legacy.ElementStylePatch | v4.ElementStylePatchV4;
export type PosterOperation = Exclude<legacy.PosterOperation | v4.PosterOperationV4, { type: 'addElement' | 'updateStyle' }>
  | { type: 'addElement'; pageId: string; parentId?: string; elementId: string; element: PosterElement }
  | { type: 'updateStyle'; elementId: string; patch: ElementStylePatch };

export function applyOperations(scene: PosterDraftSceneV4, operations: readonly v4.PosterOperationV4[]): PosterDraftSceneV4;
export function applyOperations(scene: PosterDraftSceneV3, operations: readonly legacy.PosterOperation[]): PosterDraftSceneV3;
export function applyOperations(scene: PosterDraftSceneV2, operations: readonly legacy.PosterOperation[]): PosterDraftSceneV2;
export function applyOperations(scene: PosterDraftSceneV1, operations: readonly legacy.PosterOperation[]): PosterDraftSceneV1;
export function applyOperations(scene: LegacyPosterDraftScene, operations: readonly legacy.PosterOperation[]): LegacyPosterDraftScene;
export function applyOperations(scene: PosterDraftScene, operations: readonly PosterOperation[]): PosterDraftScene;
export function applyOperations(scene: PosterDraftScene, operations: readonly PosterOperation[]): PosterDraftScene {
  return scene.schemaVersion === 4 ? v4.applyOperations(scene, operations as readonly v4.PosterOperationV4[])
    : legacy.applyOperations(scene, operations as readonly legacy.PosterOperation[]);
}
export function parentIdOf(scene: PosterDraftScene, id: string): string | null { return scene.schemaVersion === 4 ? v4.parentIdOf(scene, id) : legacy.parentIdOf(scene, id); }
export function pageIdOf(scene: PosterDraftScene, id: string): string | null { return scene.schemaVersion === 4 ? v4.pageIdOf(scene, id) : legacy.pageIdOf(scene, id); }
export function pageElementIds(scene: PosterDraftScene, id: string): string[] { return scene.schemaVersion === 4 ? v4.pageElementIds(scene, id) : legacy.pageElementIds(scene, id); }
export function worldTransform(scene: PosterDraftScene, id: string): Transform { return scene.schemaVersion === 4 ? v4.worldTransform(scene, id) : legacy.worldTransform(scene, id); }
export { translation } from './operations-v3.js';
