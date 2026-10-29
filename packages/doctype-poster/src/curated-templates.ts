import { migratePosterSceneToV4 } from './migrations.js';
import type { PosterDraftScene as AnyPosterDraftScene, PosterSchemaVersion as AnyPosterSchemaVersion, PosterDraftSceneV4 } from './model.js';
import { createPosterPage, builtinFontsForVersion, elementBase, initialPosterScene, type PosterSchemaVersion, type PosterDraftScene, type PosterElement, type ShapeElement, type TextElement, type Transform } from './model-v3.js';
import { assertPosterScene } from './validation.js';

/** Original compositions informed by public poster categories; no third-party artwork is embedded. */
export const CURATED_TEMPLATES = [
  { id: 'modern-art-exhibit', version: '1', name: '另一种视角', category: '活动海报', description: '不对称艺术展览海报 · 超大无衬线排版、雕塑曲线与展览信息独立编辑', width: 1080, height: 1440, background: '#F3F0E8', accent: '#E6492D' },
  { id: 'editorial-newspaper', version: '1', name: '创意每日刊', category: '编辑排版', description: '黑白报纸风海报 · 衬线刊头、醒目标题、原创插画和不对称三栏内容', width: 1080, height: 1440, background: '#F5F3EC', accent: '#20211F' },
  { id: 'garden-party', version: '1', name: '花园里的相聚', category: '邀请海报', description: '粉色条纹花园邀请 · 原创花瓣、细线枝叶和雅致衬线文字可独立编辑', width: 1080, height: 1440, background: '#EABDC6', accent: '#45624C' },
  { id: 'vintage-announcement', version: '1', name: '好事即将发生', category: '复古海报', description: '米色复古公告海报 · 对称卷草边饰、雕花标记与居中衬线文字独立编辑', width: 1080, height: 1440, background: '#E8DCC4', accent: '#573E2B' },
  { id: 'handmade-process', version: '1', name: '灵感正在发生', category: '手作拼贴', description: '手作涂鸦拼贴海报 · 撕纸边缘、胶带、铅笔与随手曲线均可独立编辑', width: 1080, height: 1440, background: '#F7ECCD', accent: '#344638' },
  { id: 'planet-tomorrow', version: '1', name: '让地球更好一点', category: '公益海报', description: '环境保护插画海报 · 原创抽象地球、植物、海浪和行动信息独立编辑', width: 1080, height: 1440, background: '#D7E7DE', accent: '#163F43' },
] as const;

function instantiateCuratedTemplateLegacy(templateId: string, makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion = 3): PosterDraftScene {
  const template = CURATED_TEMPLATES.find(value => value.id === templateId);
  if (!template) throw new Error('未知精选海报模板');
  const scene = initialPosterScene(targetVersion), pageId = makeId('page'), scale = template.width / 1200;
  scene.pageSize = { width: template.width, height: template.height };
  scene.pageOrder = [pageId]; scene.pages = { [pageId]: createPosterPage(targetVersion, { name: template.name, background: template.background, size: scene.pageSize }) };
  scene.fonts = Object.fromEntries(Object.entries(builtinFontsForVersion(targetVersion)).map(([id, value]) => [id, { ...value }]));
  const append = (prefix: string, element: PosterElement) => { const id = makeId(prefix); scene.elements[id] = element; scene.pages[pageId]!.childIds.push(id); return id; };
  const transform = (x: number, y: number, width: number, height: number, rotation: number): Transform => {
    if (!rotation) return [1, 0, 0, 1, x * scale, y * scale];
    const angle = rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
    return [c, s, -s, c, (x + width / 2 - c * width / 2 + s * height / 2) * scale, (y + height / 2 - s * width / 2 - c * height / 2) * scale];
  };
  const shape = (name: string, x: number, y: number, width: number, height: number, fill: string, kind: ShapeElement['kind'] = 'rect', rotation = 0, stroke = 'transparent', strokeWidth = 0, cornerRadius = 0) => append('shape', {
    ...elementBase(name, width * scale, height * scale), transform: transform(x, y, width, height, rotation), type: 'shape', kind, fill, stroke, strokeWidth: strokeWidth * scale, cornerRadius: cornerRadius * scale,
  });
  const path = (name: string, x: number, y: number, width: number, height: number, points: number[], fill: string, stroke = 'transparent', strokeWidth = 1, closed = true, rotation = 0) => append('path', {
    ...elementBase(name, width * scale, height * scale), transform: transform(x, y, width, height, rotation), type: 'path', points: points.map(value => value * scale), fill, stroke, strokeWidth: strokeWidth * scale, closed,
  });
  function text(name: string, content: string, x: number, baseline: number, width: number, size: number, fontId: string, fill: string, options: { slot?: string; spacing?: number; align?: TextElement['align']; rotation?: number; lineHeight?: number } = {}): string {
    const fontSize = size * scale, lineHeight = options.lineHeight ?? 1.08;
    const [ascent, descent] = fontId.startsWith('bodoni-') ? [1.125, .4] : fontId.startsWith('noto-') ? [1.16, .288] : [.992, .31];
    // Template coordinates use alphabetic baselines; the renderer uses centered line boxes.
    const y = baseline - (fontSize * lineHeight + Math.round(fontSize * ascent) - Math.round(fontSize * descent)) / (2 * scale);
    const height = size * (content.split('\n').length * lineHeight + .28);
    return append(options.slot ?? 'text', { ...elementBase(name, width * scale, height * scale), transform: transform(x, y, width, height, options.rotation ?? 0), type: 'text', text: content, fontId, fontSize,
      fill, lineHeight, letterSpacing: (options.spacing ?? 0) * scale, align: options.align ?? 'left', verticalAlign: 'top',
      ...(options.slot ? { slot: { key: options.slot, label: name, state: 'placeholder' as const } } : {}),
    });
  }
  const rule = (name: string, x: number, y: number, width: number, color: string, thickness = 1.5) => shape(name, x, y, width, thickness, color);
  function arc(name: string, x: number, y: number, width: number, height: number, start: number, end: number, color: string, thickness: number, rotation = 0): void {
    const points: number[] = [];
    for (let index = 0; index <= 60; index++) { const angle = (start + (end - start) * index / 60) * Math.PI / 180; points.push(width / 2 + width / 2 * Math.cos(angle), height / 2 + height / 2 * Math.sin(angle)); }
    path(name, x, y, width, height, points, 'transparent', color, thickness, false, rotation);
  }
  function leaf(name: string, x: number, y: number, width: number, height: number, fill: string, rotation = 0): void {
    const points: number[] = [];
    for (let index = 0; index <= 16; index++) { const t = index / 16; points.push(width * t * t, height * (1 - t) ** 2); }
    for (let index = 1; index <= 16; index++) { const t = index / 16; points.push(width * (1 - t * t), height * (2 * t - t * t)); }
    path(name, x, y, width, height, points, fill, 'transparent', 1, true, rotation);
  }
  const centered = (name: string, content: string, baseline: number, size: number, fontId: string, fill: string, slot?: string, spacing = 0) => text(name, content, 185, baseline, 830, size, fontId, fill, { align: 'center', slot, spacing });

  if (templateId === 'modern-art-exhibit') {
    const ink = '#202120', red = '#E6492D';
    text('展览眉题', 'INDEPENDENT ART EXHIBITION', 70, 100, 900, 23, 'dm-bold', ink, { spacing: 3.8 });
    text('主标题 · 形式', 'FORM', 58, 322, 1050, 260, 'dm-bold', ink, { slot: 'title', spacing: -8 });
    text('主标题 · 感受', '& FEELING', 72, 455, 960, 115, 'dm-regular', ink, { slot: 'subtitle', spacing: -3 });
    shape('朱红色垂直标记', 1070, 72, 54, 385, red);
    rule('标题分隔线', 72, 503, 1052, ink, 2);
    text('作品编号', '01 /', 72, 588, 210, 39, 'dm-bold', ink);
    text('展览主题', '另一种视角', 73, 641, 300, 26, 'noto-regular', ink, { slot: 'theme' });
    // An open sculptural loop, drawn as one editable polygon rather than an image slot.
    const loop: number[] = [];
    for (let index = 0; index <= 80; index++) { const a = (-38 + 306 * index / 80) * Math.PI / 180; loop.push(365 + 351 * Math.cos(a), 318 + 303 * Math.sin(a)); }
    for (let index = 80; index >= 0; index--) { const a = (-38 + 306 * index / 80) * Math.PI / 180; loop.push(365 + 214 * Math.cos(a), 318 + 173 * Math.sin(a)); }
    path('雕塑形环面', 346, 542, 730, 636, loop, ink, 'transparent', 1, true, -12);
    shape('朱红色斜柱', 211, 716, 105, 420, red, 'rect', -16);
    shape('朱红色圆形', 813, 927, 210, 210, red, 'ellipse');
    text('图形旁注', 'SHAPES OF EVERYDAY LIFE', 75, 1209, 800, 19, 'dm-bold', ink, { spacing: 3 });
    rule('页脚分隔线', 72, 1260, 1052, ink, 2);
    text('展览名称标签', 'THE EXHIBITION', 72, 1323, 470, 19, 'dm-bold', ink, { spacing: 2 });
    text('展览名称', '展览名称待填写', 72, 1392, 540, 38, 'noto-bold', ink, { slot: 'exhibition' });
    text('日期标签', 'WHEN', 692, 1323, 390, 19, 'dm-bold', ink, { spacing: 2 });
    text('展览日期', '日期待填写', 692, 1385, 400, 28, 'noto-regular', ink, { slot: 'date' });
    text('展览场地', '地点待填写', 692, 1438, 400, 28, 'noto-regular', ink, { slot: 'venue' });
    text('展览说明', '让熟悉的日常，有新的形状。', 72, 1516, 850, 23, 'noto-regular', ink, { slot: 'description' });
    shape('页脚朱红方块', 1081, 1482, 42, 42, red);
  } else if (templateId === 'editorial-newspaper') {
    const ink = '#20211F', paper = '#F5F3EC';
    text('报纸期号', 'VOL. 01  /  CREATIVE CULTURE', 66, 64, 760, 18, 'dm-bold', ink, { slot: 'edition', spacing: 1.6 });
    text('报纸日期', '日期待填写', 838, 64, 296, 18, 'noto-regular', ink, { slot: 'date', align: 'right' });
    rule('刊头上细线', 64, 86, 1072, ink); rule('刊头上双线', 64, 93, 1072, ink);
    text('衬线刊头', 'The Daily Edit', 62, 218, 1076, 117, 'bodoni-bold', ink, { slot: 'masthead', align: 'center', spacing: -2 });
    rule('刊头下粗线', 64, 256, 1072, ink, 3); rule('刊头下细线', 64, 264, 1072, ink);
    text('报纸副刊说明', 'IDEAS  /  PEOPLE  /  EVERYDAY INSPIRATION', 64, 307, 1072, 17, 'dm-bold', ink, { align: 'center', spacing: 3 });
    rule('副刊下细线', 64, 330, 1072, ink);
    text('新闻标题 · 1', 'MAKE ROOM', 63, 464, 1074, 126, 'dm-bold', ink, { slot: 'title', spacing: -4 });
    text('新闻标题 · 2', 'FOR IDEAS.', 63, 586, 1074, 126, 'dm-bold', ink, { slot: 'subtitle', spacing: -4 });
    text('头条摘要', 'The creative life begins\nwith a different way of seeing.', 66, 661, 553, 27, 'bodoni-regular', ink, { slot: 'summary', lineHeight: 1.3 });
    text('创意说明', '给每一个想法，留一点空间。', 66, 779, 530, 25, 'noto-regular', ink, { slot: 'description' });
    text('版面索引', 'INSIDE THIS EDITION', 66, 886, 530, 18, 'dm-bold', ink, { spacing: 2 });
    rule('版面索引细线', 66, 907, 507, ink);
    text('版面索引内容', '01  /  OBSERVE\n02  /  EXPERIMENT\n03  /  MAKE SOMETHING', 66, 950, 525, 20, 'dm-regular', ink, { lineHeight: 1.65 });
    shape('黑白作品画框', 627, 635, 509, 400, ink);
    shape('画中日光', 936, 679, 141, 141, paper, 'ellipse');
    path('画中远山', 653, 803, 459, 202, [0, 202, 69, 105, 160, 159, 270, 0, 459, 202], '#B7B7AC');
    path('画中近景', 653, 878, 459, 127, [0, 127, 128, 0, 218, 62, 345, 16, 459, 127], '#6C6E66');
    arc('画中视角曲线', 701, 700, 196, 196, 70, 330, paper, 10, -18);
    rule('内容区顶线', 64, 1080, 1072, ink, 2);
    shape('左栏分隔线', 379, 1106, 1.3, 340, ink); shape('右栏分隔线', 842, 1106, 1.3, 340, ink);
    text('第一栏标题', 'Notice more.', 65, 1150, 285, 35, 'bodoni-bold', ink, { slot: 'column-title-1' });
    text('第一栏正文', 'Look closer.\nCollect small details.\nFind a new perspective.\nMake room for wonder.', 66, 1205, 281, 20, 'dm-regular', ink, { slot: 'column-copy-1', lineHeight: 1.6 });
    text('第一栏注释', '从观察开始', 66, 1415, 280, 22, 'noto-bold', ink);
    text('第二栏标题', 'A place for new ideas', 407, 1149, 408, 32, 'bodoni-bold', ink, { slot: 'column-title-2' });
    text('第二栏正文', 'A blank page is an invitation.\nTry a mark, a word, a different angle.\nLet curiosity lead the way.\nThe next good idea starts here.', 408, 1204, 407, 20, 'dm-regular', ink, { slot: 'column-copy-2', lineHeight: 1.6 });
    rule('中栏短线', 409, 1363, 402, ink);
    text('活动地点', '地点待填写', 409, 1413, 402, 23, 'noto-regular', ink, { slot: 'venue' });
    text('第三栏标题', 'Join in.', 870, 1150, 266, 35, 'bodoni-bold', ink, { slot: 'column-title-3' });
    text('第三栏正文', 'Bring your questions.\nShare your process.\nCreate something new.', 870, 1205, 265, 20, 'dm-regular', ink, { slot: 'column-copy-3', lineHeight: 1.6 });
    text('参与方式', '参与方式待填写', 870, 1380, 265, 21, 'noto-regular', ink, { slot: 'contact' });
    rule('页脚上粗线', 64, 1480, 1072, ink, 2); rule('页脚上细线', 64, 1487, 1072, ink);
    text('报纸页脚', 'INDEPENDENT IDEAS. EVERYDAY CREATIVITY.', 66, 1532, 960, 17, 'dm-bold', ink, { spacing: 2 });
    text('报纸页码', '01', 1067, 1534, 69, 22, 'dm-bold', ink, { align: 'right' });
  } else if (templateId === 'garden-party') {
    const ink = '#45624C', blush = '#E7A9B8', cream = '#FCF8EA';
    for (let index = 0; index < 12; index++) shape(`粉色竖条纹 ${index + 1}`, 25 + index * 100, 0, 43, 1600, '#F5D7DD');
    shape('邀请函纸张', 110, 110, 980, 1380, cream);
    shape('细线内框', 137, 137, 926, 1326, 'transparent', 'rect', 0, '#879579', 1.6, 20);
    const sprig = (name: string, x: number, y: number, mirror: boolean) => {
      const points = mirror ? [200, 305, 152, 238, 132, 159, 79, 73, 40, 0] : [0, 305, 48, 238, 68, 159, 121, 73, 160, 0];
      path(`${name}枝干`, x, y, 200, 305, points, 'transparent', ink, 3.3, false);
      const positions = mirror ? [[28, 27, -37], [66, 79, 17], [84, 137, -39], [119, 186, 13]] : [[89, 27, 37], [39, 79, -17], [35, 137, 39], [0, 186, -13]];
      positions.forEach(([dx, dy, angle], index) => leaf(`${name}叶片 ${index + 1}`, x + dx!, y + dy!, 80, 116, index % 2 ? '#899A7D' : '#567252', angle));
    };
    const flower = (name: string, x: number, y: number, diameter: number, color: string) => {
      for (let index = 0; index < 5; index++) { const a = index * 72 * Math.PI / 180; shape(`${name}花瓣 ${index + 1}`, x + diameter * .24 * Math.cos(a), y + diameter * .24 * Math.sin(a), diameter * .55, diameter * .69, color, 'ellipse', index * 72); }
      shape(`${name}花心`, x + diameter * .11, y + diameter * .2, diameter * .29, diameter * .29, '#D7A74E', 'ellipse');
    };
    sprig('左上植物', 140, 165, false); sprig('右下植物', 850, 1089, true);
    leaf('左上垂叶', 140, 353, 93, 150, '#A4AD8E', -37);
    leaf('右下舒展叶', 920, 1034, 94, 158, '#A4AD8E', 28);
    flower('左上浅粉花', 247, 189, 125, '#ECC2C6'); flower('左上玫粉花', 158, 390, 93, blush);
    flower('右下浅粉花', 856, 1209, 128, '#ECC2C6'); flower('右下玫粉花', 964, 1085, 82, blush);
    centered('邀请眉题', 'YOU ARE INVITED', 403, 21, 'dm-regular', ink, undefined, 5);
    centered('主标题 · 花间', 'Among', 601, 128, 'bodoni-regular', ink, 'title');
    centered('主标题 · 花园', 'the flowers', 751, 115, 'bodoni-regular', ink, 'subtitle');
    centered('中文主题', '花园里的相聚', 847, 31, 'noto-regular', ink, 'theme', 3);
    rule('邀请短线', 497, 910, 206, '#879579', 1.5);
    centered('邀请说明', 'An afternoon of flowers, friends & little joys.', 972, 24, 'bodoni-regular', ink, 'description');
    centered('相聚日期', '日期待填写', 1089, 30, 'noto-regular', ink, 'date');
    centered('相聚地点', '地点待填写', 1153, 25, 'noto-regular', ink, 'venue');
    centered('邀请人', '邀请人待填写', 1321, 22, 'noto-regular', ink, 'host');
    centered('邀请页脚', 'COME AS YOU ARE', 1392, 17, 'dm-regular', ink, undefined, 3.3);
  } else if (templateId === 'vintage-announcement') {
    const ink = '#573E2B';
    shape('复古外边框', 52, 52, 1096, 1496, 'transparent', 'rect', 0, ink, 2.8);
    shape('复古内边框', 66, 66, 1068, 1468, 'transparent', 'rect', 0, ink, 1.2);
    const flourish = (name: string, x: number, y: number, rotation: number) => {
      const points: number[] = [];
      for (let index = 0; index <= 70; index++) { const t = index / 70, a = Math.PI * (1.1 + t * 3.8), r = 63 * (1 - t) + 6; points.push(83 + r * Math.cos(a), 79 + r * Math.sin(a)); }
      path(`${name}卷草`, x, y, 166, 160, points, 'transparent', ink, 2.5, false, rotation);
      leaf(`${name}叶纹`, x + 31, y + 24, 40, 86, ink, rotation + 15);
    };
    flourish('左上', 78, 83, 0); flourish('右上', 956, 83, 90); flourish('左下', 78, 1357, -90); flourish('右下', 956, 1357, 180);
    rule('上装饰横线左', 257, 183, 262, ink); rule('上装饰横线右', 681, 183, 262, ink);
    shape('上装饰菱形', 578, 159, 44, 48, ink, 'diamond');
    shape('上装饰左小菱形', 541, 176, 13, 14, ink, 'diamond'); shape('上装饰右小菱形', 646, 176, 13, 14, ink, 'diamond');
    centered('公告眉题', 'A SPECIAL ANNOUNCEMENT', 285, 21, 'dm-regular', ink, undefined, 3.7);
    centered('主标题 · 1', 'GOOD', 503, 143, 'bodoni-bold', ink, 'title', 3);
    centered('主标题 · 2', 'THINGS', 652, 143, 'bodoni-bold', ink, 'title-2', 3);
    centered('主标题 · 3', 'AHEAD', 801, 143, 'bodoni-bold', ink, 'title-3', 3);
    arc('中央装饰左卷草', 387, 869, 96, 61, -25, 292, ink, 2);
    arc('中央装饰右卷草', 717, 869, 96, 61, -112, 205, ink, 2);
    rule('中央装饰左线', 471, 899, 94, ink); rule('中央装饰右线', 635, 899, 94, ink);
    shape('中央装饰菱形', 584, 883, 32, 32, ink, 'diamond');
    centered('公告主题', '好事即将发生', 1010, 39, 'noto-regular', ink, 'theme', 3);
    centered('公告说明', '公告内容待填写', 1091, 28, 'noto-regular', ink, 'description');
    centered('公告日期', '日期待填写', 1205, 29, 'noto-regular', ink, 'date');
    centered('公告地点', '地点待填写', 1266, 26, 'noto-regular', ink, 'venue');
    rule('落款上方左线', 323, 1357, 196, ink); rule('落款上方右线', 681, 1357, 196, ink);
    shape('底部装饰菱形', 583, 1340, 34, 34, ink, 'diamond');
    centered('公告落款', '署名待填写', 1432, 22, 'noto-regular', ink, 'host');
  } else if (templateId === 'handmade-process') {
    const ink = '#344638', mustard = '#DFB94D', coral = '#CE7259', blue = '#8EAEB1';
    text('手作眉题', 'NOTES FROM THE CREATIVE PROCESS', 71, 106, 1055, 21, 'dm-bold', ink, { spacing: 2.3 });
    path('浅蓝撕纸', 672, 204, 382, 484, [0, 12, 90, 0, 173, 10, 267, 2, 382, 15, 373, 106, 381, 203, 369, 299, 377, 400, 365, 484, 268, 471, 178, 482, 81, 471, 0, 480, 11, 365, 2, 256, 12, 141], blue, 'transparent', 1, true, 8);
    shape('拼贴蓝纸胶带', 754, 184, 182, 52, '#EBD59B', 'rect', 8);
    path('芥末黄撕纸', 88, 240, 748, 590, [11, 0, 134, 8, 266, 1, 399, 9, 528, 0, 650, 10, 743, 3, 748, 105, 737, 229, 746, 366, 735, 480, 743, 590, 618, 579, 494, 587, 360, 579, 240, 589, 110, 578, 0, 587, 9, 460, 1, 343, 12, 214, 3, 101], mustard, 'transparent', 1, true, -5);
    shape('标题纸胶带', 356, 201, 195, 51, '#EDE0B8', 'rect', -7);
    text('拼贴主标题 · 1', 'MAKE', 128, 446, 691, 142, 'dm-bold', ink, { slot: 'title', rotation: -5, spacing: -4 });
    text('拼贴主标题 · 2', 'a little', 139, 590, 691, 138, 'bodoni-regular', ink, { slot: 'title-2', rotation: -5 });
    text('拼贴主标题 · 3', 'MESS.', 151, 741, 691, 142, 'dm-bold', ink, { slot: 'title-3', rotation: -5, spacing: -4 });
    // A loop and arrow remain independent paths, so their color and placement can change.
    arc('随手画椭圆', 808, 306, 239, 155, 7, 367, ink, 5.5, 13);
    path('随手画折线', 845, 498, 140, 83, [0, 24, 33, 1, 29, 71, 66, 22, 80, 83, 140, 48], 'transparent', ink, 5, false, 8);
    path('手绘箭头', 878, 683, 207, 235, [0, 0, 43, 2, 93, 27, 132, 80, 150, 150, 143, 216, 93, 171, 143, 216, 201, 174], 'transparent', ink, 5, false, -5);
    path('珊瑚色便签', 613, 937, 479, 398, [9, 0, 479, 9, 467, 398, 0, 385], coral, 'transparent', 1, true, 6);
    shape('便签胶带', 774, 900, 170, 52, '#E7D7AC', 'rect', 5);
    text('手作主题', '灵感正在发生', 97, 977, 490, 44, 'noto-bold', ink, { slot: 'theme', rotation: -3 });
    text('手作说明', '试试看，画一画。\n把想法变成作品。', 99, 1055, 490, 29, 'noto-regular', ink, { slot: 'description', lineHeight: 1.55, rotation: -3 });
    text('便签标签', 'LET’S MAKE SOMETHING', 652, 1026, 408, 21, 'dm-bold', ink, { rotation: 6, spacing: .4 });
    text('活动日期', '日期待填写', 656, 1115, 404, 31, 'noto-regular', ink, { slot: 'date', rotation: 6 });
    text('活动地点', '地点待填写', 649, 1180, 404, 31, 'noto-regular', ink, { slot: 'venue', rotation: 6 });
    text('参与方式', '参与方式待填写', 641, 1250, 419, 24, 'noto-regular', ink, { slot: 'contact', rotation: 6 });
    shape('铅笔木杆', 194, 1201, 36, 195, '#C89759', 'rect', 27);
    shape('铅笔色条', 197, 1201, 12, 190, ink, 'rect', 27);
    path('铅笔尖', 151, 1375, 42, 55, [0, 0, 42, 0, 21, 55], '#C89759', 'transparent', 1, true, 27);
    path('铅笔石墨', 148, 1408, 21, 24, [0, 0, 21, 0, 10.5, 24], ink, 'transparent', 1, true, 27);
    arc('底部随手圈', 288, 1247, 225, 126, 17, 361, ink, 4, -12);
    path('纸边波浪线', 341, 1423, 762, 57, [0, 26, 45, 3, 91, 43, 137, 7, 181, 46, 225, 5, 271, 42, 316, 6, 362, 47, 410, 5, 457, 44, 503, 4, 550, 47, 596, 9, 643, 44, 690, 3, 735, 43, 762, 22], 'transparent', ink, 4, false);
    text('手作页脚', 'SMALL STEPS. HAPPY ACCIDENTS. FRESH IDEAS.', 72, 1540, 1060, 18, 'dm-bold', ink, { spacing: 1.5 });
  } else {
    const ink = '#163F43', ocean = '#619AA3', land = '#AEC8A5', cream = '#F5F0D8';
    text('环保眉题', 'SMALL ACTIONS. SHARED FUTURE.', 72, 101, 1056, 22, 'dm-bold', ink, { spacing: 2.5 });
    text('环保主标题 · 1', 'A BETTER', 64, 284, 1068, 151, 'dm-bold', ink, { slot: 'title', spacing: -5 });
    text('环保主标题 · 2', 'TOMORROW.', 64, 428, 1068, 151, 'dm-bold', ink, { slot: 'subtitle', spacing: -5 });
    shape('地球浅色光环', 223, 526, 754, 754, cream, 'ellipse');
    arc('地球轨道', 126, 771, 948, 318, -167, 171, ink, 2.4, -21);
    shape('蓝色地球', 296, 594, 608, 608, ocean, 'ellipse');
    // Abstract landforms express an environmental theme without representing a geographic map.
    path('地球陆地 · 西部', 328, 644, 272, 388, [57, 0, 147, 10, 199, 62, 177, 109, 229, 124, 272, 181, 215, 208, 197, 278, 145, 309, 121, 388, 73, 365, 53, 283, 88, 242, 43, 189, 0, 141, 12, 76], land);
    path('地球陆地 · 东部', 642, 638, 229, 299, [0, 41, 69, 0, 136, 27, 184, 99, 208, 159, 229, 227, 203, 299, 142, 275, 117, 204, 56, 186, 31, 126, 68, 86], land);
    path('地球陆地 · 南部', 610, 1016, 210, 144, [3, 53, 59, 2, 111, 0, 147, 29, 210, 43, 168, 107, 91, 144, 34, 124, 0, 88], land);
    arc('地球经线', 443, 611, 309, 578, -87, 87, cream, 1.5);
    arc('地球纬线', 316, 823, 570, 146, 0, 180, cream, 1.5);
    path('左侧植物枝干', 144, 875, 118, 332, [118, 332, 77, 233, 66, 134, 0, 0], 'transparent', ink, 6, false);
    leaf('左侧植物叶片一', 104, 846, 100, 177, ink, -41);
    leaf('左侧植物叶片二', 178, 935, 104, 172, '#527B6C', 22);
    leaf('左侧植物叶片三', 127, 1012, 87, 155, ink, -49);
    path('右侧植物枝干', 937, 647, 107, 334, [0, 334, 42, 229, 53, 126, 107, 0], 'transparent', ink, 5, false);
    leaf('右侧植物叶片一', 973, 625, 88, 157, ink, 28);
    leaf('右侧植物叶片二', 903, 730, 90, 156, '#527B6C', -28);
    leaf('右侧植物叶片三', 964, 807, 87, 145, ink, 27);
    shape('轨道小星一', 205, 636, 32, 47, ink, 'diamond', 16);
    shape('轨道小星二', 999, 1089, 26, 41, ink, 'diamond', -11);
    shape('轨道圆点', 1039, 1015, 14, 14, ink, 'ellipse');
    // Low waves connect the illustration to the action panel while remaining separate editable paths.
    path('底部海浪浅色', 0, 1214, 1200, 386, [0, 20, 135, 2, 266, 23, 400, 59, 533, 44, 666, 6, 800, 0, 933, 30, 1066, 61, 1200, 40, 1200, 386, 0, 386], '#BDD5CC');
    centered('环保中文主题', '让地球更好一点', 1337, 40, 'noto-bold', ink, 'theme');
    centered('环保活动说明', '从身边的一件小事开始。', 1404, 25, 'noto-regular', ink, 'description');
    text('环保活动日期', '日期待填写', 95, 1518, 440, 24, 'noto-regular', ink, { slot: 'date' });
    text('环保活动地点', '地点待填写', 665, 1518, 440, 24, 'noto-regular', ink, { slot: 'venue', align: 'right' });
    shape('页脚环保标记', 584, 1487, 32, 32, ink, 'ellipse');
  }
  assertPosterScene(scene); return scene;
}

export function instantiateCuratedTemplate(templateId: string, makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion): PosterDraftScene;
export function instantiateCuratedTemplate(templateId: string, makeId: (prefix: string) => string, targetVersion?: 4): PosterDraftSceneV4;
export function instantiateCuratedTemplate(templateId: string, makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion): AnyPosterDraftScene;
export function instantiateCuratedTemplate(templateId: string, makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion = 4): AnyPosterDraftScene {
  return targetVersion === 4 ? migratePosterSceneToV4(instantiateCuratedTemplateLegacy(templateId, makeId, 3)) : instantiateCuratedTemplateLegacy(templateId, makeId, targetVersion);
}
