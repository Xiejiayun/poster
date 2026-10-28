import { TEXT_COMPOSITIONS, BADGE_COMPONENTS, createTextComposition, createBadgeComponent, type PosterSchemaVersion } from '@unidocs/doctype-poster';
import { VECTOR_ICONS, createVectorIcon } from '@unidocs/doctype-poster';

export type ComponentKind = 'text' | 'icon' | 'badge';
export const EDITABLE_COMPONENTS = [
  ...TEXT_COMPOSITIONS.map(item => ({ ...item, kind: 'text' as const })),
  ...VECTOR_ICONS.map(item => ({ ...item, kind: 'icon' as const })),
  ...BADGE_COMPONENTS.map(item => ({ ...item, kind: 'badge' as const })),
];
export function createLibraryComponent(kind: ComponentKind, id: string, version: PosterSchemaVersion = 3) {
  if (!EDITABLE_COMPONENTS.some(item => item.kind === kind && item.id === id)) throw new Error('组件不存在');
  return kind === 'text' ? createTextComposition(id, version) : kind === 'icon' ? createVectorIcon(id, version) : createBadgeComponent(id, version);
}
