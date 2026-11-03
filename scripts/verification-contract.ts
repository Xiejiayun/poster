import type { VerificationEnvironment } from './provenance.ts';
import type { SourceFingerprint } from './verify.ts';

/** Shared data only: importing an evidence contract must never start a run. */
export interface FileIdentity { bytes: number; sha256: string }
export interface EvidenceFile extends FileIdentity { path: string }
export type EvidenceManifest = Record<string, FileIdentity>;
export type ReadArtifact = (path: string) => Promise<Buffer>;
export interface BuildIdentity { view: string; card: string; worker: string; initialSnapshot: string }
export interface GitState { head: string; tree: string; indexTree: string; trackedClean: boolean }
export interface RunIdentity {
  runId: string;
  source: SourceFingerprint;
  environment: VerificationEnvironment;
  build: BuildIdentity;
}
export interface VerificationIdentity extends RunIdentity { git: { start: GitState; end: GitState } }
export interface CleanupAttempt {
  resource: string;
  acquired: boolean;
  attempted: boolean;
  status: 'not-acquired' | 'closed' | 'failed';
  failure?: string;
}
export interface LifecycleEvidence {
  businessFinishedAt?: string;
  finalizedAt: string;
  primaryFailure?: string;
  diagnostics: { pageErrors: string[]; unexpectedConsole: string[] };
  cleanup: CleanupAttempt[];
  outcome: 'complete' | 'failed';
}
export interface VerificationEvidence {
  unit: EvidenceFile;
  e2e: EvidenceFile;
  viewGraph: EvidenceFile;
  browserMatrix: EvidenceFile;
  performance: EvidenceFile;
}
