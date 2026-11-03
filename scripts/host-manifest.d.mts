export interface HostPatch { patch: string; patchSha256: string; files: Record<string, string> }
export type ManagedPatchIdentity = { kind: 'single'; sha256: string }
  | { kind: 'ordered'; sha256: string; patches: Array<{ patch: string; patchSha256: string }> };
export interface HostManifest {
  repository: string; baseCommit: string; patches: HostPatch[]; files: Record<string, string>;
  managedPatchIdentity: ManagedPatchIdentity; legacyPatchSha256: string | null;
}
export function normalizedHash(text: string): string;
export function repositoryIdentity(value: string): string;
export function loadHostManifest(posterRoot: string): Promise<HostManifest>;
