import { migratePosterSceneToV4 } from './migrations.js';
import type { PosterDraftScene as AnyPosterDraftScene, PosterSchemaVersion as AnyPosterSchemaVersion, PosterDraftSceneV4 } from './model.js';
import { builtinFontsForVersion, createPosterPage, elementBase, fullCrop, initialPosterScene, type PosterDraftScene, type PosterElement, type PosterSchemaVersion, type TextElement } from './model-v3.js';
import { assertPosterScene } from './validation.js';

export const AUTUMN_MARKET_ASSET_IDS = ['pumpkin', 'pear', 'apple', 'coffee-cup', 'croissant', 'ginkgo', 'wildflowers', 'gingham-bow', 'washi-tape', 'torn-paper'] as const;
export const AUTUMN_MARKET_TEMPLATES = [
  { id: 'autumn-market-collage', version: '1', name: '秋日市集 · 水粉拼贴', category: '手作拼贴', description: '10 件独立透明插画、可编辑文字与撕纸便笺 · 果实、咖啡、花叶均可自由移动', width: 1080, height: 1440, background: '#F6EEDA', accent: '#A94632' },
] as const;

/** Authored geometry stays independent of the bundled images' transport size and format. */
function instantiateAutumnMarketTemplateLegacy(templateId: string, makeId: (prefix: string) => string, version: PosterSchemaVersion): PosterDraftScene {
  const template = AUTUMN_MARKET_TEMPLATES.find(candidate => candidate.id === templateId);
  if (!template) throw new Error('未知秋日市集模板');
  const scene = initialPosterScene(version), pageId = makeId('page');
  scene.pageSize = { width: template.width, height: template.height }; scene.pageOrder = [pageId];
  scene.pages = { [pageId]: createPosterPage(version, { name: template.name, background: template.background, size: scene.pageSize }) };
  const append = (key: string, element: PosterElement) => { const id = makeId(key); scene.elements[id] = element; scene.pages[pageId].childIds.push(id); };
  const shape = (key: string, name: string, x: number, y: number, width: number, height: number, fill: string, kind: 'rect' | 'ellipse' = 'rect') => {
    append(key, { ...elementBase(name, width, height, x, y), type: 'shape', kind, fill, stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 });
  };
  const text = (key: string, name: string, content: string, x: number, y: number, width: number, height: number, fontSize: number, fontId: string, fill: string, letterSpacing = 0, state: 'filled' | 'placeholder' = 'filled') => {
    scene.fonts[fontId] = { ...builtinFontsForVersion(version)[fontId] };
    const element: TextElement = { ...elementBase(name, width, height, x, y), type: 'text', text: content, fontId, fontSize, fill, letterSpacing,
      align: 'center', verticalAlign: 'middle', lineHeight: 1.2, slot: { key, label: name, state } };
    append(key, element);
  };
  const image = (id: typeof AUTUMN_MARKET_ASSET_IDS[number], name: string, x: number, y: number, boxWidth: number, boxHeight: number, aspect: number, rotation = 0) => {
    // Ratios describe the approved composition, not a requirement on resource metadata.
    const width = Math.min(boxWidth, boxHeight * aspect), height = width / aspect;
    const left = x + (boxWidth - width) / 2, top = y + (boxHeight - height) / 2;
    const angle = rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
    append(`image-${id}`, { ...elementBase(name, width, height), type: 'image', assetId: null, fit: 'contain', crop: fullCrop(),
      transform: [c, s, s === 0 ? 0 : -s, c, left + width / 2 - c * width / 2 + s * height / 2, top + height / 2 - s * width / 2 - c * height / 2],
      slot: { key: `autumn-market-${id}`, label: name, state: 'placeholder' } });
  };
  const ink = '#294A3B', red = '#A94632';
  shape('header-rule', '页眉细线', 84, 76, 912, 2, ink);
  text('eyebrow', '英文眉题', 'A LITTLE SEASONAL GATHERING', 88, 94, 904, 36, 18, 'dm-regular', ink, 3.5);
  text('title', '中文主标题', '秋日市集', 110, 150, 860, 157, 118, 'noto-serif-bold', red, 8);
  text('english-title', '英文主标题', 'Autumn Market', 150, 304, 780, 102, 74, 'bodoni-regular', ink);
  text('subtitle', '活动副标题', '好物 / 咖啡 / 手作 / 秋日相遇', 160, 432, 760, 48, 25, 'noto-regular', ink, 2);
  shape('visual-halo', '暖色圆形底板', 274, 548, 532, 493, '#EBDAB7', 'ellipse');
  image('ginkgo', '金黄银杏枝', 46, 544, 244, 417, 630 / 800, -15);
  image('wildflowers', '秋日小花枝', 798, 519, 220, 421, 452 / 800, 12);
  image('coffee-cup', '绿釉咖啡杯', 617, 583, 258, 254, 672 / 553, 8);
  image('croissant', '黄油可颂', 223, 567, 275, 172, 672 / 554, -10);
  image('pear', '金黄秋梨', 207, 768, 180, 254, 422 / 608, -12);
  image('pumpkin', '橙色南瓜', 365, 758, 353, 287, 800 / 677, 3);
  image('apple', '砖红苹果', 704, 893, 172, 170, 515 / 544, 12);
  image('gingham-bow', '砖红格纹蝴蝶结', 838, 296, 146, 155, 528 / 544, 12);
  image('torn-paper', '奶油撕纸便笺', 170, 1080, 740, 298, 800 / 322);
  image('washi-tape', '赭黄纸胶带', 429, 1059, 222, 64, 672 / 208, -4);
  text('date', '示例活动时间 · 请修改', '11.14–11.15  /  10:00–18:00', 245, 1146, 590, 50, 28, 'dm-bold', ink, .6, 'placeholder');
  text('venue', '示例活动地点 · 请修改', '城市花园 · 秋日草坪', 245, 1207, 590, 43, 26, 'noto-regular', ink, 2, 'placeholder');
  text('sample-label', '示例说明', '示例时间与地点 · 请按实际活动修改', 245, 1266, 590, 33, 17, 'noto-regular', '#756851');
  text('footer', '英文页脚', 'SLOW DAYS, GOOD THINGS.', 160, 1393, 760, 28, 14, 'dm-regular', ink, 3);
  assertPosterScene(scene); return scene;
}

export function instantiateAutumnMarketTemplate(templateId: string, makeId: (prefix: string) => string, version: PosterSchemaVersion): PosterDraftScene;
export function instantiateAutumnMarketTemplate(templateId: string, makeId: (prefix: string) => string, version?: 4): PosterDraftSceneV4;
export function instantiateAutumnMarketTemplate(templateId: string, makeId: (prefix: string) => string, version: AnyPosterSchemaVersion): AnyPosterDraftScene;
export function instantiateAutumnMarketTemplate(templateId: string, makeId: (prefix: string) => string, version: AnyPosterSchemaVersion = 4): AnyPosterDraftScene {
  return version === 4 ? migratePosterSceneToV4(instantiateAutumnMarketTemplateLegacy(templateId, makeId, 3)) : instantiateAutumnMarketTemplateLegacy(templateId, makeId, version);
}
