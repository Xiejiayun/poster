import { migratePosterSceneToV4 } from './migrations.js';
import type { PosterDraftScene as AnyPosterDraftScene, PosterSchemaVersion as AnyPosterSchemaVersion, PosterDraftSceneV4 } from './model.js';
import { createPosterPage, builtinFontsForVersion, elementBase, fullCrop, initialPosterScene, type PosterSchemaVersion, type PosterDraftScene, type PosterElement, type TextElement } from './model-v3.js';
import { assertPosterScene } from './validation.js';

export const PHOTOGRAPHY_TEMPLATES = [
  { id: 'october-editorial', version: '1', name: '秋日生活志', category: '摄影海报', description: '酒红衬线标题与秋日静物摄影 · 文字、照片和陶土曲线独立编辑', width: 1200, height: 1600, background: '#EDE7DB', accent: '#591E1B' },
  { id: 'october-stillness', version: '1', name: '把日子放慢', category: '摄影海报', description: '留白分栏生活方式海报 · 独立摄影框、细衬线标题和简洁说明', width: 1200, height: 1600, background: '#F3EDE2', accent: '#4F5546' },
  { id: 'october-journal', version: '1', name: '日常里的好时光', category: '摄影海报', description: '杂志封面式秋日生活记录 · 可替换静物照片、刊头与编辑寄语', width: 1200, height: 1600, background: '#F6F0E6', accent: '#68332B' },
] as const;

/** Core templates contain an explicit photo slot; the View supplies verified local photograph bytes. */
function instantiatePhotographyTemplateLegacy(templateId: string, makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion = 3): PosterDraftScene {
  const template = PHOTOGRAPHY_TEMPLATES.find(value => value.id === templateId);
  if (!template) throw new Error('未知摄影海报模板');
  const scene = initialPosterScene(targetVersion), pageId = makeId('page');
  scene.pageSize = { width: template.width, height: template.height };
  scene.pageOrder = [pageId]; scene.pages = { [pageId]: createPosterPage(targetVersion, { name: template.name, background: template.background, size: scene.pageSize }) };
  scene.fonts = Object.fromEntries(Object.entries(builtinFontsForVersion(targetVersion)).map(([id, value]) => [id, { ...value }]));
  const append = (prefix: string, element: PosterElement) => { const id = makeId(prefix); scene.elements[id] = element; scene.pages[pageId]!.childIds.push(id); return id; };
  const photo = (x: number, y: number, width: number, height: number) => append('photo', {
    ...elementBase('秋日静物照片 · 可替换', width, height, x, y), type: 'image', assetId: null, fit: 'cover', crop: fullCrop(),
    slot: { key: 'editorial-photo', label: '替换秋日静物照片', state: 'placeholder' },
  });
  const rect = (name: string, x: number, y: number, width: number, height: number, fill: string) => append('shape', {
    ...elementBase(name, width, height, x, y), type: 'shape', kind: 'rect', fill, stroke: 'transparent', strokeWidth: 0, cornerRadius: 0,
  });
  function text(name: string, content: string, x: number, baseline: number, width: number, fontSize: number, fontId: string, fill: string, slot: string, letterSpacing = 0): void {
    // Convert the reference's alphabetic baseline to Konva's centered line box.
    // Chromium rounds the bundled fixed optical-size fonts' ascent/descent to pixels.
    const [ascent, descent] = fontId.startsWith('bodoni-') ? [1.125, .4] : [.992, .31];
    const y = baseline - (fontSize + Math.round(fontSize * ascent) - Math.round(fontSize * descent)) / 2;
    const element: TextElement = { ...elementBase(name, width, fontSize * 1.25, x, y), type: 'text', text: content, fontId, fontSize,
      fill, lineHeight: 1, letterSpacing, align: 'left', verticalAlign: 'top', slot: { key: slot, label: name, state: 'placeholder' } };
    append(slot, element);
  }
  if (templateId === 'october-editorial') {
    photo(0, 0, 1200, 1600);
    text('刊头', 'OCTOBER NOTES', 92, 118, 440, 26, 'dm-bold', '#81866C', 'eyebrow', 5);
    rect('刊头细线', 94, 150.2, 328, 1.6, '#92917B');
    ['Make', 'room for', 'the good', 'things.'].forEach((line, index) => {
      text(`主标题 · ${index + 1}`, line, 87, 337 + index * 153, 690, 158, 'bodoni-regular', '#591E1B', index === 0 ? 'title' : `title-${index + 1}`);
    });
    ['A little warmth.', 'A fresh perspective.', 'A moment for you.'].forEach((line, index) => {
      text(`生活寄语 · ${index + 1}`, line, 92, 922 + index * 53, 490, 34, 'dm-regular', '#5F584F', `description-${index + 1}`);
    });
    // Sample the reference cubic into an editable closed path without changing the scene schema.
    const points: number[] = [];
    for (let step = 0; step <= 48; step++) {
      const t = step / 48, u = 1 - t;
      points.push(3 * u * u * t * 276 + 3 * u * t * t * 394 + t * t * t * 540,
        3 * u * u * t * 48 + 3 * u * t * t * 279 + t * t * t * 518);
    }
    points.push(0, 518);
    append('terracotta', { ...elementBase('陶土色弧形角标', 540, 518, 0, 1082), type: 'path', points, closed: true, fill: '#B34E27', stroke: 'transparent', strokeWidth: 1 });
    rect('页脚竖线', 96.9, 1277, 2.2, 115, '#F5E8D3');
    text('页脚寄语 · 1', 'Your October', 94, 1452, 330, 37, 'dm-regular', '#F5E8D3', 'footer-1');
    text('页脚寄语 · 2', 'starts here.', 94, 1501, 330, 37, 'dm-regular', '#F5E8D3', 'footer-2');
  } else if (templateId === 'october-stillness') {
    rect('摄影衬底', 602, 0, 598, 1600, '#E7DFD1');
    photo(632, 58, 510, 1484);
    text('刊头', 'THE SLOW EDIT', 78, 122, 470, 22, 'dm-bold', '#7D806B', 'eyebrow', 4);
    rect('刊头细线', 79, 157, 418, 1.5, '#9D9D88');
    ['A slower', 'kind of', 'beautiful.'].forEach((line, index) => {
      text(`主标题 · ${index + 1}`, line, 74, 433 + index * 117, 510, 100, 'bodoni-regular', '#4F5546', index === 0 ? 'title' : `title-${index + 1}`);
    });
    ['Less hurry.', 'More everyday wonder.'].forEach((line, index) => {
      text(`生活寄语 · ${index + 1}`, line, 80, 825 + index * 45, 470, 27, 'dm-regular', '#777466', `description-${index + 1}`);
    });
    rect('生活寄语竖线', 81, 1156, 2, 97, '#A45B3F');
    text('页脚寄语', 'Make time for what matters.', 80, 1323, 470, 27, 'dm-regular', '#4F5546', 'footer');
    text('期号', 'OCTOBER  /  VOL. 01', 80, 1480, 480, 19, 'dm-bold', '#7D806B', 'edition', 2.5);
  } else {
    text('刊头', 'The everyday', 74, 179, 1000, 117, 'bodoni-regular', '#68332B', 'title');
    text('封面说明', 'A JOURNAL OF SIMPLE PLEASURES', 80, 242, 930, 22, 'dm-bold', '#85816D', 'eyebrow', 4);
    rect('刊头细线', 80, 282, 1040, 1.5, '#A7A18B');
    photo(80, 330, 1040, 940);
    rect('摄影底部色条', 80, 1270, 1040, 9, '#AD583D');
    text('编辑寄语', 'Good things, close to home.', 80, 1407, 1040, 58, 'bodoni-regular', '#68332B', 'subtitle');
    text('生活寄语', 'A warm cup. A quiet page. A fresh start.', 82, 1472, 1000, 25, 'dm-regular', '#6E685E', 'description');
    text('期号', 'OCTOBER NOTES', 82, 1545, 600, 19, 'dm-bold', '#85816D', 'edition', 3);
    text('页码', '01', 1064, 1545, 56, 23, 'dm-regular', '#85816D', 'page-number');
  }
  assertPosterScene(scene); return scene;
}

export function instantiatePhotographyTemplate(templateId: string, makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion): PosterDraftScene;
export function instantiatePhotographyTemplate(templateId: string, makeId: (prefix: string) => string, targetVersion?: 4): PosterDraftSceneV4;
export function instantiatePhotographyTemplate(templateId: string, makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion): AnyPosterDraftScene;
export function instantiatePhotographyTemplate(templateId: string, makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion = 4): AnyPosterDraftScene {
  return targetVersion === 4 ? migratePosterSceneToV4(instantiatePhotographyTemplateLegacy(templateId, makeId, 3)) : instantiatePhotographyTemplateLegacy(templateId, makeId, targetVersion);
}
