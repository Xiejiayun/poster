import type { PosterDraftScene, TextElement } from '@unidocs/doctype-poster';

/** Frozen flat text exists only in documents 1–3. Never synthesize it for v4. */
export type LegacyScene = Exclude<PosterDraftScene, { schemaVersion: 4 }>;
export type LegacyText = Exclude<TextElement, { defaultStyle: unknown }>;
