import { clonePoster, type LocalAssetBytes, type PosterDraftScene } from './model.js';
import { collectResourceEntries } from './resources.js';
import { validateAssetBytes } from './native.js';
import { canonical, digestBytes } from './text-layout/identity.js';

export const WORKING_COPY_IDENTITY_POLICY = 'poster-working-copy/1';
export interface ResourceDigest { kind: 'image' | 'font'; id: string; byteLength: number; sha256: string }
export interface WorkingCopyIdentity { policy: typeof WORKING_COPY_IDENTITY_POLICY; digest: string; resources: ResourceDigest[] }

/** SBlob-free scene metadata plus every declared resource's actual bytes, including hidden content. */
export function workingCopyIdentity(scene: PosterDraftScene, bytes: LocalAssetBytes): WorkingCopyIdentity {
  const owned = clonePoster(scene);
  validateAssetBytes(owned, bytes);
  const resources = collectResourceEntries(owned).map(entry => ({ kind: entry.kind, id: entry.id, byteLength: bytes[entry.id].byteLength, sha256: digestBytes(bytes[entry.id]) }))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (owned.schemaVersion === 4) for (const item of resources) {
    if (item.kind === 'font' && item.sha256 !== owned.fontSources[item.id].digest) throw new Error('字体来源摘要与实际字节不一致');
  }
  // Validated scenes may have explicitly undefined optional fields. Canonicalize
  // their persisted JSON projection, not JavaScript object insertion order.
  const value = JSON.parse(JSON.stringify({ policy: WORKING_COPY_IDENTITY_POLICY, scene: owned, resources }));
  return { policy: WORKING_COPY_IDENTITY_POLICY, digest: digestBytes(new TextEncoder().encode(canonical(value))), resources };
}
