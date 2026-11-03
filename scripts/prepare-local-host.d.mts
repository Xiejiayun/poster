import type { HostManifest } from './host-manifest.mjs';
export function preparationOptions(args: string[]): { name: string; checkOnly: boolean };
export function assertManagedHostPath(posterRoot: string, destination: string): Promise<void>;
export function prepareHost(posterRoot: string, args: string[]): Promise<{
  destination: string; manifest: HostManifest; generatedAssets: Record<string, { bytes: number; sha256: string }>;
}>;
