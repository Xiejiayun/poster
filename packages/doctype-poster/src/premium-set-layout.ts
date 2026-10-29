import { createPosterPage, builtinFontsForVersion, elementBase, fullCrop, type PosterSchemaVersion, type PosterDraftScene, type PosterElement, type TextElement } from './model-v3.js';
import { instantiatePremiumTemplate } from './premium-templates.js';
import { migratePosterSceneToV4 } from './migrations.js';
import { BUILTIN_FONTS_V4, type PosterDraftSceneV4 } from './model-v4.js';
import { assertPosterScene } from './validation.js';
import { assertPosterSnapshotFitsHost } from './snapshot-budget.js';

/** Author the bilingual series footer explicitly for newly created v4 sets.
 * Legacy factories and general document migrations retain their original fonts;
 * these fixed v4 layouts cannot rely on the browser's implicit CJK fallback. */
export function finishPremiumSetV4(source: PosterDraftScene): PosterDraftSceneV4 {
  const scene = migratePosterSceneToV4(source);
  for (const element of Object.values(scene.elements)) {
    if (element.type !== 'text' || element.slot?.key !== 'series' || element.defaultStyle.fontId !== 'dm-regular' || !/\p{Script=Han}/u.test(element.text)) continue;
    element.runs = [...element.text.matchAll(/(\p{Script=Han}+)|([^\p{Script=Han}]+)/gu)].map(match => ({
      start: match.index!, end: match.index! + match[0].length,
      style: { ...element.defaultStyle, fontId: match[1] ? 'noto-regular' : 'dm-regular' },
    }));
    scene.fonts['noto-regular'] = { ...BUILTIN_FONTS_V4['noto-regular'] };
  }
  assertPosterScene(scene); assertPosterSnapshotFitsHost(scene); return scene;
}

/** Shared native primitives for the three editorial sets; media stays in the View. */
export function createPremiumSet(coverId: string, makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion = 3) {
  const scene = instantiatePremiumTemplate(coverId, makeId, targetVersion);
  let pageId = scene.pageOrder[0]!;
  const append = (prefix: string, element: PosterElement) => {
    const id = makeId(prefix);
    scene.elements[id] = element;
    scene.pages[pageId]!.childIds.push(id);
    if (element.type === 'text') scene.fonts[element.fontId] = { ...builtinFontsForVersion(targetVersion)[element.fontId] };
  };
  const page = (name: string, background: string) => {
    pageId = makeId('page');
    scene.pageOrder.push(pageId);
    scene.pages[pageId] = createPosterPage(targetVersion, { name, background, size: scene.pageSize });
  };
  const text = (key: string, name: string, content: string, x: number, y: number, width: number, height: number,
    fontSize: number, fontId: string, fill: string,
    options: { tracking?: number; lineHeight?: number; align?: TextElement['align']; placeholder?: boolean } = {}) => {
    append(key, {
      ...elementBase(name, width, height, x, y), type: 'text', text: content, fontId, fontSize, fill,
      letterSpacing: options.tracking ?? 0, lineHeight: options.lineHeight ?? 1.3,
      align: options.align ?? 'left', verticalAlign: 'top',
      slot: { key, label: name, state: options.placeholder ? 'placeholder' : 'filled' },
    });
  };
  const photo = (name: string, x: number, y: number, width: number, height: number, fit: 'cover' | 'contain' = 'cover') => append('photo', {
    ...elementBase(name, width, height, x, y), type: 'image', assetId: null, fit, crop: fullCrop(),
    slot: { key: 'premium-photo', label: name, state: 'placeholder' },
  });
  const rect = (name: string, x: number, y: number, width: number, height: number, fill: string) => append('shape', {
    ...elementBase(name, width, height, x, y), type: 'shape', kind: 'rect', fill,
    stroke: 'transparent', strokeWidth: 0, cornerRadius: 0,
  });
  const footer = (series: string, pageNumber: number, ink: string) => {
    rect('页脚细线', 80, 1490, 1040, 1.5, ink);
    text('series', '系列页脚', series, 80, 1515, 880, 40, 19, 'dm-regular', ink, { tracking: 1.6 });
    text('folio', '页码', String(pageNumber).padStart(2, '0'), 1040, 1507, 80, 56, 34, 'bodoni-regular', ink, { align: 'right' });
  };
  return { scene, page, text, photo, rect, footer };
}
