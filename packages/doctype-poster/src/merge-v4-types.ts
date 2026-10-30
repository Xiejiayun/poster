import type { LocalAssetBytes } from './model-v3.js';
import type { DraftResourceEntry, ResourceIdMaps } from './resources.js';
import type { PosterDraftSceneV4 } from './model-v4.js';

export type MergeSide = 'base' | 'local' | 'remote';
export type MergeChoice = MergeSide | 'keep-both';
export interface MergeBasis {
  documentId: string; documentType: string; contractId: string;
  sourceRecoveryId: string; sourceRecoveryDigest: string;
  baseVersionIdx: number; remoteVersionIdx: number; localRevision: number;
  /** Equality guard supplied by the adapter, never proof of Host authorization. */
  connectionEpoch: string;
}
export interface V4MergeInput {
  basis: MergeBasis;
  base: { scene: PosterDraftSceneV4; bytes: LocalAssetBytes };
  local: { scene: PosterDraftSceneV4; bytes: LocalAssetBytes };
  remote: { scene: PosterDraftSceneV4; bytes: LocalAssetBytes };
}
export interface SourceResourceRef { side: MergeSide; kind: 'image' | 'font'; id: string }
export interface ResourceCandidate {
  source: SourceResourceRef;
  metadata: DraftResourceEntry['metadata'];
  /** SHA-256 of actual bytes, 64 lowercase hex characters. */
  digest: string;
  byteLength: number;
  /** Deterministic collision-free identity in the retained union. */
  outputId: string;
}
export interface SideResourceRemap { side: MergeSide; maps: ResourceIdMaps }
export interface MergeRetentionRequirement {
  totalBytes: number; imageBytes: number; fontBytes: number;
  imageCount: number; fontSourceCount: number;
  /** Includes all declarations from every side, including unselected candidates. */
  resourceCandidates: readonly ResourceCandidate[];
}
export type MergeConflictKind = 'field' | 'text-content' | 'dependent-field' | 'delete-modify'
  | 'add-id' | 'type-change' | 'owner' | 'order' | 'structure' | 'resource-identity' | 'font-instance' | 'lock-policy';
export type MergeValue = { present: false } | { present: true; value: unknown };
export interface MergeConflict {
  id: string; kind: MergeConflictKind; target: string;
  fields: readonly string[];
  allowedChoices: readonly MergeChoice[];
  candidates: Readonly<Record<MergeSide, MergeValue>>;
}
export interface MergeIssue {
  code: 'invalid-input' | 'incompatible-schema' | 'capacity' | 'lock-policy' | 'structure' | 'stale-basis' | 'invalid-choice';
  target: string; message: string;
}
export interface MergeChange { target: string; before: MergeValue; after: MergeValue }
export interface V4MergePlan {
  format: 'poster.merge-plan/1'; algorithmVersion: string; policyVersion: string;
  /** All kernel digests use 64 lowercase hex characters. */
  planDigest: string; basisDigest: string;
  basis: Readonly<MergeBasis>;
  /** Owned, recursively frozen JSON. Restored descriptors must be replanned. */
  sources: Readonly<Record<MergeSide, PosterDraftSceneV4>>;
  conflicts: readonly MergeConflict[];
  issues: readonly MergeIssue[];
  resourceCandidates: readonly ResourceCandidate[];
  remaps: readonly SideResourceRemap[];
  retention: MergeRetentionRequirement;
}
export interface MergeChoiceSet {
  planDigest: string; basisDigest: string;
  /** Choice revision is independent of every Host record revision. */
  revision: number;
  choices: Readonly<Record<string, MergeChoice>>;
}
export interface MergeCurrent { basisDigest: string; choiceRevision: number }
export type MergeAdmissionCheck = 'resource-bytes' | 'image-decode' | 'font-admission'
  | 'retained-envelope-budget' | 'persistence-readback' | 'live-host-basis' | 'formal-snapshot-budget';
export interface MergeResourceBinding {
  outputId: string; source: SourceResourceRef; digest: string; byteLength: number;
}
export type V4MergeResolution =
  | { status: 'unresolved'; conflicts: readonly MergeConflict[]; reviewConflicts: readonly MergeConflict[] }
  | { status: 'blocked'; issues: readonly MergeIssue[] }
  | { status: 'candidate'; scene: PosterDraftSceneV4;
      /** All current conflicts, including decisions revealed by structural choices. */
      reviewConflicts: readonly MergeConflict[];
      resourceBindings: readonly MergeResourceBinding[];
      remaps: readonly SideResourceRemap[]; deltaFromRemote: readonly MergeChange[];
      candidateDigest: string; requiredChecks: readonly MergeAdmissionCheck[] };
