import { migratePosterSceneToV4 } from './migrations.js';
import type { PosterDraftScene as AnyPosterDraftScene, PosterSchemaVersion as AnyPosterSchemaVersion, PosterDraftSceneV4 } from './model.js';
import { createPosterPage, builtinFontsForVersion, elementBase, fullCrop, initialPosterScene, type PosterSchemaVersion, type PosterDraftScene, type PosterElement, type TextElement } from './model-v3.js';
import { assertPosterScene } from './validation.js';

/** Art-directed layouts use image slots; only the View loads their local media. */
export const PREMIUM_TEMPLATES = [
  { id: 'atelier-editorial', version: '1', name: '日常之间 · 摄影杂志', category: '质感精选', description: '窗边静物摄影、中文宋体与舒展留白 · 图片与文字分别编辑', width: 1200, height: 1600, background: '#E9E2D4', accent: '#344439' },
  { id: 'slow-coffee-campaign', version: '1', name: '慢慢风味 · 产品广告', category: '质感精选', description: '暖黄陶器摄影、深棕标题与简洁产品文案 · 可替换主视觉', width: 1200, height: 1600, background: '#F8CB64', accent: '#472719' },
  { id: 'cyanotype-exhibition', version: '1', name: '万物有形 · 文化展览', category: '质感精选', description: 'Anna Atkins 公版蓝晒、宋体标题与非对称展览排版 · 概念样稿', width: 1200, height: 1600, background: '#F2F0E7', accent: '#213F53' },
] as const;

function instantiatePremiumTemplateLegacy(templateId: string, makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion = 3): PosterDraftScene {
  const template = PREMIUM_TEMPLATES.find(value => value.id === templateId);
  if (!template) throw new Error('未知质感精选模板');
  const scene = initialPosterScene(targetVersion), pageId = makeId('page');
  scene.pageSize = { width: template.width, height: template.height };
  scene.pageOrder = [pageId]; scene.pages = { [pageId]: createPosterPage(targetVersion, { name: template.name, background: template.background, size: scene.pageSize }) };
  // Keep only used fonts. This also documents the intended CJK/Latin pairing.
  const append = (prefix: string, element: PosterElement) => {
    const id = makeId(prefix); scene.elements[id] = element; scene.pages[pageId]!.childIds.push(id);
    if (element.type === 'text') scene.fonts[element.fontId] = { ...builtinFontsForVersion(targetVersion)[element.fontId] };
  };
  function text(key: string, name: string, content: string, x: number, y: number, width: number, height: number, size: number,
    fontId: string, fill: string, tracking = 0, lineHeight = 1.2): void {
    const element: TextElement = { ...elementBase(name, width, height, x, y), type: 'text', text: content, fontId, fontSize: size,
      fill, lineHeight, letterSpacing: tracking, align: 'left', verticalAlign: 'top', slot: { key, label: name, state: 'filled' } };
    append(key, element);
  }
  const photo = (name: string, x: number, y: number, width: number, height: number) => append('photo', {
    ...elementBase(name, width, height, x, y), type: 'image', assetId: null, fit: 'cover', crop: fullCrop(),
    slot: { key: 'premium-photo', label: name, state: 'placeholder' },
  });
  const rect = (name: string, x: number, y: number, width: number, height: number, fill: string) => append('rule', {
    ...elementBase(name, width, height, x, y), type: 'shape', kind: 'rect', fill, stroke: 'transparent', strokeWidth: 0, cornerRadius: 0,
  });
  if (templateId === 'atelier-editorial') {
    photo('窗边静物 · 可替换摄影', 0, 0, 1200, 1600);
    text('masthead', '杂志刊头', '日常之间', 80, 64, 500, 58, 42, 'noto-serif-bold', '#344439', 8);
    text('issue', '英文刊头', 'THE QUIET ISSUE', 795, 81, 330, 35, 22, 'dm-regular', '#344439', 2.8);
    rect('刊头细线', 80, 144, 1040, 1.5, '#667264');
    text('title', '主标题', '慢一点，\n才看得见。', 76, 220, 860, 278, 104, 'noto-serif-regular', '#344439', 0, 1.22);
    text('subtitle', '生活寄语', '让光走进来，也让日子慢下来。', 84, 548, 810, 60, 28, 'noto-regular', '#475046', 1);
    text('edition', '主题索引', 'LIGHT / OBJECTS / EVERYDAY LIFE', 86, 644, 780, 40, 19, 'dm-regular', '#475046', 2);
    rect('底部纸色衬底', 0, 1476, 1200, 124, '#F2EEE4');
    text('footer', '页脚寄语', '关于光、器物，和生活里的小片刻。', 82, 1514, 830, 44, 26, 'noto-regular', '#344439');
    text('folio', '页码', '01', 1053, 1507, 80, 56, 36, 'bodoni-regular', '#344439');
  } else if (templateId === 'slow-coffee-campaign') {
    photo('陶器与手冲 · 可替换摄影', 0, 0, 1200, 1600);
    text('brand', '英文品牌栏', 'THE DAILY BREW', 80, 64, 820, 50, 28, 'dm-bold', '#472719', 5);
    text('collection', '产品系列', '器物与咖啡', 900, 72, 260, 36, 23, 'noto-regular', '#472719', 2);
    text('title', '主标题', '把日常，\n磨成风味。', 74, 179, 925, 281, 106, 'noto-serif-bold', '#472719', 0, 1.2);
    text('subtitle', '产品寄语', '一杯手冲，留一点时间给自己。', 83, 506, 950, 52, 29, 'noto-regular', '#593723', 1);
    rect('产品细线', 82, 588, 266, 2, '#75482D');
    text('details', '产品特点', '陶器温度   /   手冲日常', 83, 626, 900, 44, 22, 'noto-regular', '#593723', 2);
    rect('页脚衬底', 0, 1468, 1200, 132, '#472719');
    text('footer', '英文主题', 'GOOD THINGS TAKE THEIR TIME.', 81, 1509, 1070, 51, 29, 'dm-regular', '#FFF0C5', 2);
  } else {
    text('eyebrow', '展览眉题', '影像与自然   /   CYANOTYPE STUDIES', 74, 61, 1060, 41, 22, 'noto-regular', '#213F53', 1.3);
    rect('展览细线', 74, 120, 1052, 2, '#213F53');
    text('title', '主标题', '万物有形', 66, 160, 1070, 181, 138, 'noto-serif-regular', '#213F53', 8);
    text('subtitle', '展览副标题', '蓝晒植物影像展', 78, 341, 1030, 54, 31, 'noto-regular', '#213F53', 4);
    // The full historical print is shown without recoloring or clipping its inscription.
    photo('Anna Atkins 蓝晒 · 可替换公版作品', 296, 434, 830, 1071);
    text('english', '英文展览主题', 'Between\nlight\n& leaf.', 76, 526, 212, 255, 47, 'bodoni-regular', '#213F53', 0, 1.38);
    text('statement', '策展寄语', '光留下\n植物的形状，\n时间留下\n观看的痕迹。', 80, 910, 205, 246, 25, 'noto-serif-regular', '#213F53', 1, 1.75);
    text('artist', '艺术家署名', 'ANNA\nATKINS', 80, 1356, 210, 85, 23, 'dm-regular', '#213F53', 2, 1.4);
    text('credit', '作品说明', 'Ferns. Specimen of Cyanotype, 1840s · National Gallery of Art · CC0', 78, 1538, 1050, 36, 17, 'dm-regular', '#4D616C');
  }
  assertPosterScene(scene); return scene;
}

export function instantiatePremiumTemplate(templateId: string, makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion): PosterDraftScene;
export function instantiatePremiumTemplate(templateId: string, makeId: (prefix: string) => string, targetVersion?: 4): PosterDraftSceneV4;
export function instantiatePremiumTemplate(templateId: string, makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion): AnyPosterDraftScene;
export function instantiatePremiumTemplate(templateId: string, makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion = 4): AnyPosterDraftScene {
  return targetVersion === 4 ? migratePosterSceneToV4(instantiatePremiumTemplateLegacy(templateId, makeId, 3)) : instantiatePremiumTemplateLegacy(templateId, makeId, targetVersion);
}
