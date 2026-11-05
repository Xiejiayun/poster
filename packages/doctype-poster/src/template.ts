import { migratePosterSceneToV4 } from './migrations.js';
import type { PosterDraftScene as AnyPosterDraftScene, PosterSchemaVersion as AnyPosterSchemaVersion, PosterDraftSceneV4 } from './model.js';
import { createPosterPage, builtinFontsForVersion, elementBase, fullCrop, initialPosterScene, newPosterId, type PosterSchemaVersion, type PosterDraftScene, type PosterElement, type TextElement, type ShapeElement } from './model-v3.js';
import { assertPosterScene } from './validation.js';
import { PHOTOGRAPHY_TEMPLATES, instantiatePhotographyTemplate } from './photography-templates.js';
import { CURATED_TEMPLATES, instantiateCuratedTemplate } from './curated-templates.js';
import { POSTER_TEMPLATE_SETS, instantiateTemplateSet } from './template-sets.js';
import { PREMIUM_TEMPLATES, instantiatePremiumTemplate } from './premium-templates.js';
import { PREMIUM_TEMPLATE_SETS, instantiatePremiumTemplateSet } from './premium-template-sets.js';
import { AUTUMN_MARKET_TEMPLATES, instantiateAutumnMarketTemplate } from './autumn-market-template.js';
export { PREMIUM_TEMPLATES } from './premium-templates.js';
export { PREMIUM_TEMPLATE_SETS } from './premium-template-sets.js';
export { POSTER_TEMPLATE_SETS } from './template-sets.js';

export const POSTER_TEMPLATES = [
  ...PREMIUM_TEMPLATES,
  ...PREMIUM_TEMPLATE_SETS,
  ...POSTER_TEMPLATE_SETS,
  ...PHOTOGRAPHY_TEMPLATES,
  ...CURATED_TEMPLATES,
  ...AUTUMN_MARKET_TEMPLATES,
] as const;
function instantiateTemplateLegacy(templateId = 'autumn-market', options: { idFactory?: (prefix: string) => string; targetVersion?: PosterSchemaVersion } | PosterSchemaVersion = {}): PosterDraftScene {
  if (typeof options === 'number') options = { targetVersion: options };
  const targetVersion = options.targetVersion ?? 3;
  if (PREMIUM_TEMPLATES.some(template => template.id === templateId)) return instantiatePremiumTemplate(templateId, options.idFactory ?? newPosterId, targetVersion);
  if (PREMIUM_TEMPLATE_SETS.some(template => template.id === templateId)) return instantiatePremiumTemplateSet(templateId, options.idFactory ?? newPosterId, targetVersion);
  if (POSTER_TEMPLATE_SETS.some(template => template.id === templateId)) return instantiateTemplateSet(templateId, options.idFactory ?? newPosterId, targetVersion);
  if (PHOTOGRAPHY_TEMPLATES.some(template => template.id === templateId)) return instantiatePhotographyTemplate(templateId, options.idFactory ?? newPosterId, targetVersion);
  if (CURATED_TEMPLATES.some(template => template.id === templateId)) return instantiateCuratedTemplate(templateId, options.idFactory ?? newPosterId, targetVersion);
  if (AUTUMN_MARKET_TEMPLATES.some(template => template.id === templateId)) return instantiateAutumnMarketTemplate(templateId, options.idFactory ?? newPosterId, targetVersion);
  if (templateId !== 'autumn-market') throw new Error('未知海报模板');
  // Frozen MVP constructor for existing integrations and regression fixtures.
  // It is intentionally absent from the selectable catalog and generated covers.
  const makeId = options.idFactory ?? newPosterId, scene = initialPosterScene(targetVersion);
  const pageId = makeId('page'); scene.pageOrder = [pageId]; scene.pages = { [pageId]: createPosterPage(targetVersion, { name: '秋日创意市集', background: '#F7EACB', size: scene.pageSize }) };
  scene.fonts = Object.fromEntries(Object.entries(builtinFontsForVersion(targetVersion)).map(([id, value]) => [id, { ...value }]));
  const append = (prefix: string, element: PosterElement) => { const id = makeId(prefix); scene.elements[id] = element; scene.pages[pageId]!.childIds.push(id); return id; };
  function shape(name: string, x: number, y: number, width: number, height: number, fill: string, kind: ShapeElement['kind'] = 'rect', rotation = 0): void {
    const e: ShapeElement = { ...elementBase(name, width, height, x, y), type: 'shape', kind, fill, stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
    if (rotation) { const r = rotation * Math.PI / 180; e.transform = [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), x, y]; }
    append('shape', e);
  }
  function text(name: string, content: string, x: number, y: number, width: number, height: number, fontSize: number, fill: string, bold = false, slot?: string): void {
    const e: TextElement = { ...elementBase(name, width, height, x, y), type: 'text', text: content, fontId: bold ? 'noto-bold' : 'noto-regular', fontSize, fill, lineHeight: 1.12, letterSpacing: 0, align: 'left', verticalAlign: 'top', ...(slot ? { slot: { key: slot, state: 'placeholder' as const, label: name } } : {}) };
    append(slot ?? 'text', e);
  }
  shape('顶部细线', 68, 64, 944, 3, '#293F35');
  text('英文眉题', 'THE AUTUMN EDIT / VOL. 01', 72, 89, 890, 44, 24, '#293F35');
  text('主标题', '秋日\n创意市集', 68, 165, 940, 278, 112, '#A53424', true, 'title');
  text('副标题', '把日常过成一场灵感的相遇', 75, 452, 920, 56, 34, '#293F35', false, 'subtitle');
  shape('主视觉底板', 68, 548, 944, 574, '#DE623B');
  // Entire illustration stays editable; the separate photo frame can be filled by the user.
  shape('秋日圆形', 657, 604, 255, 255, '#F2BD58', 'ellipse');
  shape('叶片一', 156, 645, 198, 355, '#293F35', 'ellipse', -21);
  shape('叶片二', 346, 773, 163, 280, '#F7EACB', 'ellipse', 34);
  shape('装饰果实', 716, 913, 145, 145, '#A53424', 'ellipse');
  const image = { ...elementBase('主视觉图片', 790, 432, 145, 614), type: 'image' as const, assetId: null, fit: 'cover' as const, crop: fullCrop(), slot: { key: 'hero', state: 'placeholder' as const, label: '上传你的活动照片' } };
  append('hero', image);
  shape('下部分隔线', 68, 1171, 944, 3, '#293F35');
  text('活动日期', '日期待填写', 72, 1207, 470, 70, 48, '#A53424', true, 'date');
  text('活动地点', '地点待填写', 72, 1290, 590, 56, 28, '#293F35', false, 'venue');
  text('活动说明', '手作 · 咖啡 · 灵感', 654, 1216, 357, 46, 27, '#293F35');
  text('底部文案', 'MEET YOU IN AUTUMN', 654, 1288, 357, 48, 21, '#293F35');
  assertPosterScene(scene); return scene;
}

export function instantiateTemplate(templateId: string | undefined, options: { idFactory?: (prefix: string) => string; targetVersion: PosterSchemaVersion } | PosterSchemaVersion): PosterDraftScene;
export function instantiateTemplate(templateId?: string, options?: { idFactory?: (prefix: string) => string; targetVersion?: 4 } | 4): PosterDraftSceneV4;
export function instantiateTemplate(templateId: string | undefined, options: { idFactory?: (prefix: string) => string; targetVersion?: AnyPosterSchemaVersion } | AnyPosterSchemaVersion): AnyPosterDraftScene;
export function instantiateTemplate(templateId = 'autumn-market', options: { idFactory?: (prefix: string) => string; targetVersion?: AnyPosterSchemaVersion } | AnyPosterSchemaVersion = {}): AnyPosterDraftScene {
  const normalized = typeof options === 'number' ? { targetVersion: options } : options;
  const targetVersion = normalized.targetVersion ?? 4;
  if (targetVersion === 4 && PREMIUM_TEMPLATE_SETS.some(template => template.id === templateId)) {
    return instantiatePremiumTemplateSet(templateId, normalized.idFactory ?? newPosterId, 4);
  }
  return targetVersion === 4 ? migratePosterSceneToV4(instantiateTemplateLegacy(templateId, { ...normalized, targetVersion: 3 }))
    : instantiateTemplateLegacy(templateId, { ...normalized, targetVersion });
}
