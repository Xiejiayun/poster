import { migratePosterSceneToV4 } from './migrations.js';
import type { PosterDraftScene as AnyPosterDraftScene, PosterSchemaVersion as AnyPosterSchemaVersion, PosterDraftSceneV4 } from './model.js';
import { createPosterPage, builtinFontsForVersion, elementBase, initialPosterScene, type PosterSchemaVersion, type PosterDraftScene, type PosterElement, type ShapeElement, type TextElement, type Transform } from './model-v3.js';
import { assertPosterScene } from './validation.js';

export interface PosterComponentDefinition { id: string; name: string; category: string; tags: string[]; width: number; height: number }

export const TEXT_COMPOSITIONS: readonly PosterComponentDefinition[] = [
  { id: 'editorial-masthead', name: '杂志刊头', category: '杂志', tags: ['衬线', '刊头', '生活方式'], width: 720, height: 320 },
  { id: 'editorial-chapter', name: '编号章节', category: '杂志', tags: ['编号', '章节', '不对称'], width: 720, height: 360 },
  { id: 'editorial-coverline', name: '封面标题', category: '杂志', tags: ['封面', '英文', '对齐'], width: 720, height: 360 },
  { id: 'editorial-byline', name: '编辑署名', category: '杂志', tags: ['署名', '落款', '分隔线'], width: 720, height: 320 },
  { id: 'modern-stack', name: '现代叠行', category: '现代', tags: ['中文', '大字', '几何'], width: 640, height: 440 },
  { id: 'modern-outline', name: '描边双行', category: '现代', tags: ['描边', '英文', '双行'], width: 720, height: 360 },
  { id: 'modern-shadow', name: '偏移投影', category: '现代', tags: ['投影', '撞色', '英文'], width: 720, height: 360 },
  { id: 'modern-sidebar', name: '侧栏标记', category: '现代', tags: ['竖排标记', '工作室', '留白'], width: 720, height: 360 },
  { id: 'promo-sale', name: '促销标题', category: '促销', tags: ['促销', '折扣', '醒目'], width: 720, height: 400 },
  { id: 'promo-price', name: '价格组合', category: '促销', tags: ['价格', '商品', '说明'], width: 720, height: 360 },
  { id: 'promo-ribbon', name: '横幅优惠', category: '促销', tags: ['横幅', '优惠', '标签'], width: 720, height: 320 },
  { id: 'promo-new', name: '新品发布', category: '促销', tags: ['新品', '发布', '星形'], width: 720, height: 360 },
  { id: 'invite-classic', name: '经典邀请', category: '邀请', tags: ['邀请', '衬线', '居中'], width: 720, height: 400 },
  { id: 'invite-botanical', name: '花间邀请', category: '邀请', tags: ['植物', '自然', '相聚'], width: 720, height: 440 },
  { id: 'invite-minimal', name: '极简邀请', category: '邀请', tags: ['简约', '邀请', '日期'], width: 720, height: 360 },
  { id: 'invite-celebration', name: '庆祝时刻', category: '邀请', tags: ['庆祝', '派对', '彩色'], width: 720, height: 400 },
  { id: 'quote-open', name: '开篇引语', category: '引用', tags: ['引号', '寄语', '衬线'], width: 680, height: 440 },
  { id: 'quote-rule', name: '侧线寄语', category: '引用', tags: ['寄语', '侧线', '中文'], width: 720, height: 360 },
  { id: 'quote-note', name: '手写便签', category: '引用', tags: ['便签', '纸张', '灵感'], width: 680, height: 440 },
  { id: 'quote-frame', name: '边框金句', category: '引用', tags: ['边框', '引语', '极简'], width: 720, height: 400 },
  { id: 'date-stacked', name: '日期叠排', category: '日期', tags: ['日期', '活动', '大字'], width: 600, height: 480 },
  { id: 'date-split', name: '日期分栏', category: '日期', tags: ['日期', '地点', '双栏'], width: 720, height: 320 },
  { id: 'date-agenda', name: '活动日程', category: '日期', tags: ['日程', '活动', '时间'], width: 720, height: 400 },
  { id: 'date-countdown', name: '倒计时组合', category: '日期', tags: ['倒计时', '数字', '时间'], width: 720, height: 360 },
];

export const BADGE_COMPONENTS: readonly PosterComponentDefinition[] = [
  { id: 'badge-date-card', name: '日期卡片', category: '日期标签', tags: ['日期', '日历', '卡片'], width: 480, height: 400 },
  { id: 'badge-round-seal', name: '圆形印章', category: '圆章', tags: ['圆章', '印章', '标记'], width: 480, height: 480 },
  { id: 'badge-folded-label', name: '折角标签', category: '标签', tags: ['折角', '标签', '新品'], width: 640, height: 300 },
  { id: 'badge-price-tag', name: '商品价格牌', category: '价格牌', tags: ['价格', '商品', '吊牌'], width: 600, height: 360 },
  { id: 'badge-address', name: '地址标记', category: '信息标签', tags: ['地址', '地点', '定位'], width: 640, height: 320 },
  { id: 'badge-event-ticket', name: '活动票券', category: '活动信息', tags: ['活动', '票券', '入场'], width: 720, height: 360 },
  { id: 'badge-starburst', name: '放射促销章', category: '圆章', tags: ['放射', '促销', '优惠'], width: 480, height: 480 },
  { id: 'badge-pill', name: '圆角短标签', category: '标签', tags: ['圆角', '短标签', '状态'], width: 640, height: 260 },
  { id: 'badge-ribbon-medal', name: '缎带徽章', category: '圆章', tags: ['缎带', '徽章', '纪念'], width: 480, height: 480 },
  { id: 'badge-corner', name: '斜切角标', category: '标签', tags: ['斜切', '角标', '重点'], width: 600, height: 360 },
  { id: 'badge-outline-stamp', name: '细框印记', category: '标签', tags: ['细框', '印记', '复古'], width: 600, height: 340 },
  { id: 'badge-info-stack', name: '活动信息卡', category: '活动信息', tags: ['活动', '日期', '地点'], width: 600, height: 400 },
];

type TextOptions = Partial<Pick<TextElement, 'align' | 'lineHeight' | 'italic' | 'outline' | 'shadow' | 'background' | 'underline'>> & { spacing?: number; rotation?: number };

/** Local IDs deliberately repeat between calls; insertion must remap them into the destination scene. */
function componentBuilder(definition: PosterComponentDefinition, targetVersion: PosterSchemaVersion) {
  const scene = initialPosterScene(targetVersion), pageId = 'component-page'; let serial = 0;
  scene.pageSize = { width: definition.width, height: definition.height };
  scene.pageOrder = [pageId]; scene.pages = { [pageId]: createPosterPage(targetVersion, { name: definition.name, background: 'transparent', size: scene.pageSize }) };
  scene.fonts = Object.fromEntries(Object.entries(builtinFontsForVersion(targetVersion)).map(([id, font]) => [id, { ...font }]));
  const append = (element: PosterElement) => { const id = `part-${++serial}`; scene.elements[id] = element; scene.pages[pageId]!.childIds.push(id); return id; };
  const transform = (x: number, y: number, width: number, height: number, rotation: number): Transform => {
    if (!rotation) return [1, 0, 0, 1, x, y];
    const a = rotation * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return [c, s, -s, c, x + width / 2 - c * width / 2 + s * height / 2, y + height / 2 - s * width / 2 - c * height / 2];
  };
  const shape = (name: string, x: number, y: number, width: number, height: number, fill: string, kind: ShapeElement['kind'] = 'rect', stroke = 'transparent', strokeWidth = 0, radius = 0, rotation = 0) => append({
    ...elementBase(name, width, height), transform: transform(x, y, width, height, rotation), type: 'shape', kind, fill, stroke, strokeWidth, cornerRadius: radius,
  });
  const path = (name: string, x: number, y: number, width: number, height: number, points: number[], fill: string, stroke = 'transparent', strokeWidth = 1, closed = true) => append({
    ...elementBase(name, width, height, x, y), type: 'path', points, fill, stroke, strokeWidth, closed,
  });
  const text = (name: string, content: string, x: number, baseline: number, width: number, size: number, fontId = 'dm-regular', fill = '#253D35', options: TextOptions = {}) => {
    const { spacing = 0, rotation = 0, ...style } = options, lineHeight = options.lineHeight ?? 1.12;
    const [ascent, descent] = fontId.startsWith('bodoni-') ? [1.125, .4] : fontId.startsWith('noto-') ? [1.16, .288] : [.992, .31];
    // The coordinates denote alphabetic baselines, matching the same bundled-font metrics used by templates.
    const y = baseline - (size * lineHeight + Math.round(size * ascent) - Math.round(size * descent)) / 2;
    const height = size * (content.split('\n').length * lineHeight + .28);
    return append({ ...elementBase(name, width, height), transform: transform(x, y, width, height, rotation), type: 'text', text: content, fontId, fontSize: size, fill,
      lineHeight, letterSpacing: spacing, align: 'left', verticalAlign: 'top', ...style,
      slot: { key: `text-${serial + 1}`, label: name, state: 'placeholder' },
    });
  };
  const rule = (name: string, x: number, y: number, width: number, fill = '#253D35', thickness = 2) => shape(name, x, y, width, thickness, fill);
  const finish = () => { assertPosterScene(scene); return scene; };
  return { text, shape, path, rule, finish };
}

function createTextCompositionLegacy(id: string, targetVersion: PosterSchemaVersion = 3): PosterDraftScene {
  const definition = TEXT_COMPOSITIONS.find(item => item.id === id);
  if (!definition) throw new Error(`未知文字组合：${id}`);
  const { text, shape, path, rule, finish } = componentBuilder(definition, targetVersion);
  const ink = '#253D35', red = '#B24D3C', plum = '#623E64';
  switch (id) {
    case 'editorial-masthead':
      text('刊头眉题', 'THE EVERYDAY JOURNAL', 36, 53, 648, 17, 'dm-bold', ink, { spacing: 3.4 });
      text('杂志主标题', 'Slow living', 31, 176, 658, 102, 'bodoni-regular', ink, { spacing: -2 });
      rule('刊头细线', 36, 213, 648, ink, 1.5);
      text('刊头副标题', '把日子过成喜欢的样子', 38, 268, 644, 27, 'noto-regular', ink);
      break;
    case 'editorial-chapter':
      text('章节编号', '01', 24, 241, 258, 205, 'bodoni-regular', red, { spacing: -8 });
      shape('章节竖线', 298, 52, 2, 244, ink);
      text('章节眉题', 'A NEW CHAPTER', 340, 88, 348, 17, 'dm-bold', ink, { spacing: 2.3 });
      text('章节标题', '从这里\n开始', 337, 161, 349, 53, 'noto-regular', ink, { lineHeight: 1.35 });
      text('章节说明', '章节说明待填写', 340, 302, 348, 20, 'noto-regular', ink);
      break;
    case 'editorial-coverline':
      text('封面眉题', 'COLLECT THE LITTLE THINGS', 34, 52, 652, 17, 'dm-bold', red, { spacing: 2.7 });
      text('封面标题第一行', 'Room for', 30, 157, 656, 90, 'bodoni-regular', red);
      text('封面标题第二行', 'wonder.', 216, 251, 470, 90, 'bodoni-regular', red, { align: 'right' });
      rule('封面短线', 35, 306, 104, red, 3);
      text('封面说明', '给灵感留一点空间', 182, 319, 504, 21, 'noto-regular', red, { align: 'right' });
      break;
    case 'editorial-byline':
      rule('署名顶线', 32, 42, 656, ink, 1.5);
      text('署名序言', 'WORDS & THOUGHTS', 34, 84, 652, 16, 'dm-bold', ink, { spacing: 3 });
      text('编辑寄语', 'The good edit.', 31, 191, 658, 87, 'bodoni-bold', ink, { spacing: -1 });
      text('作者署名', '作者待填写', 35, 266, 321, 25, 'noto-regular', ink);
      text('署名栏目', 'NOTES / STORIES / IDEAS', 343, 265, 343, 14, 'dm-regular', ink, { align: 'right', spacing: 1.1 });
      break;
    case 'modern-stack':
      shape('标题色块', 31, 39, 20, 324, '#DAA646');
      text('标题眉题', 'MAKE SOMETHING HAPPEN', 83, 65, 514, 18, 'dm-bold', ink, { spacing: 2 });
      text('现代标题第一行', '让想法', 78, 209, 520, 100, 'noto-bold', ink);
      text('现代标题第二行', '发生', 231, 329, 367, 100, 'noto-bold', ink, { align: 'right' });
      text('现代说明', '从一个小小的开始', 85, 395, 513, 24, 'noto-regular', ink);
      break;
    case 'modern-outline':
      text('实心标题', 'MAKE', 35, 139, 650, 122, 'dm-bold', '#3757A0', { spacing: -4 });
      text('描边标题', 'IT REAL', 35, 263, 650, 116, 'dm-bold', 'transparent', { spacing: -4, outline: { color: '#3757A0', width: 2.5 } });
      text('描边说明', '把想法变成作品', 40, 325, 620, 22, 'noto-regular', '#3757A0');
      shape('描边圆点', 660, 306, 17, 17, '#3757A0', 'ellipse');
      break;
    case 'modern-shadow':
      text('投影眉题', 'YOUR NEXT CHAPTER', 35, 51, 650, 17, 'dm-bold', plum, { spacing: 3 });
      text('投影标题', 'NEXT', 31, 193, 652, 145, 'dm-bold', plum, { spacing: -4, shadow: { color: '#DAB462', blur: 0, offsetX: 8, offsetY: 8 } });
      text('投影副标题', '从现在，向前一步', 38, 280, 548, 34, 'noto-bold', plum);
      path('前进箭头', 614, 244, 61, 63, [0, 31, 58, 31, 28, 1, 58, 31, 28, 61], 'transparent', plum, 5, false);
      break;
    case 'modern-sidebar':
      shape('侧栏背景', 32, 33, 102, 294, '#2B498A');
      text('侧栏英文', 'STUDIO', -22, 200, 210, 26, 'dm-bold', '#F5F0DF', { rotation: -90, align: 'center', spacing: 5 });
      text('侧栏主标题', '新视角', 169, 159, 518, 91, 'noto-bold', '#2B498A');
      text('侧栏英文说明', 'A DIFFERENT POINT OF VIEW', 174, 224, 512, 18, 'dm-bold', '#2B498A', { spacing: 1.4 });
      rule('侧栏说明细线', 174, 264, 510, '#2B498A');
      text('侧栏项目名', '项目名称待填写', 175, 313, 510, 24, 'noto-regular', '#2B498A');
      break;
    case 'promo-sale':
      text('促销眉题', 'GOOD FINDS. GOOD TIMES.', 32, 54, 657, 19, 'dm-bold', red, { spacing: 2.8 });
      text('促销主标题', 'SALE', 26, 220, 670, 174, 'dm-bold', red, { spacing: -7 });
      shape('促销说明底条', 34, 267, 651, 85, red);
      text('促销规则', '优惠说明待填写', 58, 325, 602, 31, 'noto-bold', '#FFF1D2', { align: 'center' });
      break;
    case 'promo-price':
      text('商品名称', '商品名称待填写', 37, 74, 647, 29, 'noto-bold', ink);
      text('价格符号', '¥', 32, 213, 89, 82, 'dm-regular', red);
      text('商品价格', '--', 130, 213, 548, 139, 'dm-bold', red, { spacing: 12 });
      rule('价格分隔线', 37, 252, 647, ink, 1.5);
      text('价格说明', '价格及适用条件待填写', 40, 311, 641, 23, 'noto-regular', ink);
      break;
    case 'promo-ribbon':
      path('优惠横幅', 24, 82, 671, 143, [0, 0, 671, 0, 634, 71, 671, 143, 0, 143, 37, 71], '#A14C42');
      text('横幅英文', 'SPECIAL OFFER', 89, 177, 542, 58, 'dm-bold', '#FFF0D2', { align: 'center', spacing: 1 });
      text('优惠说明', '优惠内容待填写', 91, 276, 540, 25, 'noto-regular', '#A14C42', { align: 'center' });
      break;
    case 'promo-new':
      shape('新品星形', 530, 51, 133, 133, '#DAB04C', 'star');
      text('新品英文', 'NEW', 30, 185, 518, 149, 'dm-bold', '#234D50', { spacing: -6 });
      text('新品标题', '好物上新', 38, 269, 465, 49, 'noto-bold', '#234D50');
      text('新品说明', '新品介绍待填写', 42, 322, 640, 23, 'noto-regular', '#234D50');
      break;
    case 'invite-classic':
      text('邀请眉题', 'YOU ARE CORDIALLY INVITED', 44, 66, 632, 16, 'dm-regular', plum, { align: 'center', spacing: 3.3 });
      text('邀请主标题', 'Together', 39, 188, 642, 111, 'bodoni-regular', plum, { align: 'center' });
      rule('邀请左线', 150, 235, 157, plum, 1.2); rule('邀请右线', 413, 235, 157, plum, 1.2);
      shape('邀请菱形', 349, 224, 22, 22, plum, 'diamond');
      text('邀请副标题', '期待与你相聚', 44, 302, 632, 31, 'noto-regular', plum, { align: 'center' });
      text('邀请日期', '日期待填写', 44, 358, 632, 21, 'noto-regular', plum, { align: 'center' });
      break;
    case 'invite-botanical':
      path('左侧植物枝干', 42, 82, 68, 242, [51, 242, 35, 166, 52, 92, 17, 0], 'transparent', '#557650', 2.5, false);
      path('左侧植物叶片', 39, 139, 69, 109, [34, 70, 0, 0, 17, 67, 34, 70, 69, 40, 47, 95, 34, 70, 14, 109], '#7E9670');
      text('花间眉题', 'A LITTLE GATHERING', 151, 89, 505, 17, 'dm-regular', '#45634C', { align: 'center', spacing: 3 });
      text('花间主标题', 'Bloom', 146, 221, 515, 117, 'bodoni-regular', '#45634C', { align: 'center' });
      text('花间副标题', '花间的一场相遇', 151, 302, 505, 32, 'noto-regular', '#45634C', { align: 'center' });
      text('花间地点', '地点待填写', 151, 365, 505, 23, 'noto-regular', '#45634C', { align: 'center' });
      break;
    case 'invite-minimal':
      text('极简英文', 'SAVE THE DATE', 39, 79, 643, 24, 'dm-bold', ink, { spacing: 6.4 });
      text('极简邀请标题', '留一段时间\n给美好的相聚', 34, 162, 650, 47, 'noto-regular', ink, { lineHeight: 1.28 });
      rule('极简日期短线', 40, 282, 100, ink, 2);
      text('极简邀请日期', '日期待填写', 171, 296, 510, 24, 'noto-regular', ink);
      break;
    case 'invite-celebration':
      shape('庆祝星标', 39, 54, 50, 50, '#D79A3B', 'star');
      text('庆祝英文第一行', 'Let’s', 113, 137, 550, 105, 'bodoni-regular', red);
      text('庆祝英文第二行', 'celebrate!', 37, 250, 646, 99, 'bodoni-bold', red, { spacing: -2 });
      text('庆祝中文', '一起庆祝这一刻', 42, 330, 581, 32, 'noto-regular', red);
      shape('庆祝圆点', 641, 308, 24, 24, '#D79A3B', 'ellipse');
      break;
    case 'quote-open':
      text('大引号', '“', 35, 153, 145, 191, 'bodoni-bold', '#AD7356');
      text('英文引语', 'Make room\nfor small joys.', 159, 154, 483, 55, 'bodoni-regular', ink, { lineHeight: 1.24 });
      text('引语中文', '给小小的快乐，留一点空间。', 163, 315, 478, 25, 'noto-regular', ink);
      text('引语署名', '署名待填写', 165, 389, 476, 20, 'noto-regular', ink);
      break;
    case 'quote-rule':
      shape('寄语侧线', 39, 50, 5, 246, '#A96548');
      text('寄语标题', '慢一点，\n也会走得很远。', 88, 123, 588, 50, 'noto-regular', ink, { lineHeight: 1.38 });
      text('寄语英文', 'THERE IS BEAUTY IN YOUR OWN PACE.', 92, 268, 580, 15, 'dm-regular', ink, { spacing: 1.8 });
      text('寄语署名', '署名待填写', 94, 317, 580, 21, 'noto-regular', ink);
      break;
    case 'quote-note':
      path('便签撕纸', 39, 35, 602, 367, [9, 0, 124, 6, 242, 0, 362, 7, 483, 0, 602, 5, 594, 117, 602, 244, 592, 367, 479, 359, 360, 367, 240, 359, 120, 367, 0, 359, 8, 241, 0, 117], '#F0DBA2');
      shape('便签胶带', 258, 24, 167, 41, '#D4BD80', 'rect', 'transparent', 0, 0, -4);
      text('便签眉题', 'A NOTE TO SELF', 83, 114, 515, 18, 'dm-bold', ink, { spacing: 2.8 });
      text('便签引语', 'Keep making\nlittle things.', 78, 202, 524, 56, 'bodoni-regular', ink, { lineHeight: 1.22 });
      text('便签署名', '署名待填写', 85, 350, 513, 22, 'noto-regular', ink);
      break;
    case 'quote-frame':
      shape('引语细边框', 35, 35, 650, 329, 'transparent', 'rect', '#5B6571', 1.5);
      text('边框引语', '在平凡里，\n发现一点不平凡。', 78, 138, 564, 47, 'noto-regular', '#455466', { align: 'center', lineHeight: 1.35 });
      rule('引语底部短线', 292, 269, 136, '#5B6571', 1.5);
      text('边框署名', '署名待填写', 84, 327, 552, 20, 'noto-regular', '#455466', { align: 'center' });
      break;
    case 'date-stacked':
      text('日期眉题', 'SAVE THE DATE', 38, 72, 524, 21, 'dm-bold', red, { spacing: 4.2 });
      text('日期数字占位', 'DD', 30, 271, 532, 181, 'bodoni-regular', red, { spacing: -6 });
      rule('日期底线', 39, 313, 522, red, 2);
      text('日期完整内容', '日期待填写', 40, 373, 520, 32, 'noto-regular', red);
      text('日期地点', '地点待填写', 41, 432, 519, 23, 'noto-regular', red);
      break;
    case 'date-split':
      text('日期标签', 'WHEN', 37, 75, 286, 18, 'dm-bold', ink, { spacing: 3.3 });
      text('日期内容', '日期待填写', 36, 155, 287, 35, 'noto-regular', ink);
      text('时间内容', '时间待填写', 38, 227, 285, 24, 'noto-regular', ink);
      shape('日期地点分隔线', 360, 42, 1.5, 225, ink);
      text('地点标签', 'WHERE', 407, 75, 276, 18, 'dm-bold', ink, { spacing: 3.3 });
      text('地点内容', '地点待填写', 405, 155, 278, 35, 'noto-regular', ink);
      text('地址内容', '地址待填写', 409, 227, 274, 24, 'noto-regular', ink);
      break;
    case 'date-agenda':
      text('日程标题', 'THE PLAN', 35, 84, 650, 53, 'dm-bold', '#304E68');
      rule('日程顶线', 39, 111, 641, '#304E68', 2);
      text('首项时间', '时间待填', 39, 185, 191, 22, 'noto-bold', '#304E68');
      text('首项内容', '活动内容待填写', 259, 185, 423, 30, 'noto-regular', '#304E68');
      rule('日程中线', 39, 221, 641, '#7A98AB', 1);
      text('次项时间', '时间待填', 39, 289, 191, 22, 'noto-bold', '#304E68');
      text('次项内容', '活动内容待填写', 259, 289, 423, 30, 'noto-regular', '#304E68');
      text('日程备注', '日程说明待填写', 41, 362, 638, 21, 'noto-regular', '#304E68');
      break;
    case 'date-countdown':
      text('倒计时眉题', 'COUNTING DOWN', 37, 56, 647, 19, 'dm-bold', plum, { spacing: 3.8 });
      text('倒计时数字', '--', 27, 221, 331, 152, 'dm-bold', plum, { spacing: 15 });
      text('倒计时单位', 'DAYS', 379, 171, 304, 57, 'dm-bold', plum, { spacing: 3 });
      text('倒计时说明', '天数待填写', 384, 229, 298, 25, 'noto-regular', plum);
      rule('倒计时底线', 40, 270, 640, plum, 1.5);
      text('倒计时活动', '活动名称待填写', 42, 325, 637, 25, 'noto-regular', plum);
      break;
  }
  return finish();
}

function createBadgeComponentLegacy(id: string, targetVersion: PosterSchemaVersion = 3): PosterDraftScene {
  const definition = BADGE_COMPONENTS.find(item => item.id === id);
  if (!definition) throw new Error(`未知标签徽章：${id}`);
  const { text, shape, path, rule, finish } = componentBuilder(definition, targetVersion);
  const ink = '#29483E', cream = '#FCF4DF', red = '#AA4C3E';
  switch (id) {
    case 'badge-date-card':
      shape('日期卡片纸张', 39, 33, 402, 335, cream, 'rect', ink, 2, 18);
      shape('日期卡片页眉', 39, 33, 402, 77, ink, 'rect', 'transparent', 0, 18);
      text('日期卡片眉题', 'SAVE THE DATE', 66, 85, 348, 24, 'dm-bold', cream, { align: 'center', spacing: 2 });
      text('日期卡片数字', 'DD', 65, 250, 350, 137, 'bodoni-regular', ink, { align: 'center', spacing: -4 });
      text('日期卡片内容', '日期待填写', 67, 323, 346, 29, 'noto-regular', ink, { align: 'center' });
      break;
    case 'badge-round-seal':
      shape('圆章外圈', 29, 29, 422, 422, cream, 'ellipse', red, 3);
      shape('圆章内圈', 48, 48, 384, 384, 'transparent', 'ellipse', red, 1.3);
      text('圆章上题', 'A LITTLE', 90, 151, 300, 24, 'dm-bold', red, { align: 'center', spacing: 4 });
      text('圆章中心', 'JOY', 83, 278, 314, 117, 'bodoni-bold', red, { align: 'center', spacing: 3 });
      text('圆章说明', '标记内容待填写', 90, 345, 300, 21, 'noto-regular', red, { align: 'center' });
      break;
    case 'badge-folded-label':
      path('折角标签底板', 32, 37, 573, 224, [0, 0, 526, 0, 573, 48, 573, 224, 0, 224], '#E9BA56');
      path('标签折角', 558, 37, 47, 48, [0, 0, 47, 48, 0, 48], '#A7792C');
      text('标签标题', 'NEW ARRIVAL', 70, 140, 489, 56, 'dm-bold', ink, { align: 'center', spacing: -.5 });
      text('标签说明', '标签内容待填写', 74, 210, 482, 25, 'noto-regular', ink, { align: 'center' });
      break;
    case 'badge-price-tag':
      path('吊牌轮廓', 28, 42, 544, 277, [0, 75, 74, 0, 544, 0, 544, 277, 74, 277, 0, 202], '#E5C7B4', red, 2);
      shape('吊牌穿孔', 62, 160, 34, 34, 'transparent', 'ellipse', red, 3);
      text('吊牌价格', '¥ --', 137, 182, 390, 88, 'dm-bold', red, { align: 'center', spacing: 3 });
      text('吊牌说明', '价格待填写', 139, 256, 384, 26, 'noto-regular', red, { align: 'center' });
      break;
    case 'badge-address':
      shape('地址背景', 31, 39, 578, 239, '#E2ECE5', 'rect', ink, 1.5, 20);
      path('定位图标', 63, 88, 82, 112, [41, 112, 10, 63, 0, 39, 5, 18, 21, 3, 41, 0, 61, 3, 77, 18, 82, 39, 72, 63], ink);
      shape('定位图标中心', 88, 111, 32, 32, '#E2ECE5', 'ellipse');
      text('地址标题', 'FIND US HERE', 182, 124, 388, 27, 'dm-bold', ink, { spacing: 1.2 });
      text('地址地点', '地点待填写', 180, 189, 390, 33, 'noto-bold', ink);
      text('详细地址', '详细地址待填写', 183, 242, 386, 21, 'noto-regular', ink);
      break;
    case 'badge-event-ticket':
      path('票券背景', 29, 43, 662, 277, [0, 0, 662, 0, 662, 102, 646, 113, 640, 139, 646, 164, 662, 176, 662, 277, 0, 277, 0, 176, 16, 164, 22, 139, 16, 113, 0, 102], '#E9DFC5', '#584A34', 2);
      shape('票券侧条', 518, 63, 2, 237, '#584A34');
      text('票券眉题', 'ADMIT ONE', 68, 106, 414, 20, 'dm-bold', '#584A34', { spacing: 4 });
      text('票券活动名称', '活动名称待填', 65, 182, 419, 40, 'noto-bold', '#584A34');
      text('票券日期', '日期待填写', 70, 256, 410, 24, 'noto-regular', '#584A34');
      text('票券侧面字', 'ENTRY', 492, 192, 189, 23, 'dm-bold', '#584A34', { rotation: -90, align: 'center', spacing: 5 });
      break;
    case 'badge-starburst': {
      const points: number[] = [];
      for (let index = 0; index < 40; index++) { const a = index * Math.PI / 20, r = index % 2 ? 186 : 215; points.push(216 + r * Math.cos(a), 216 + r * Math.sin(a)); }
      path('放射章轮廓', 24, 24, 432, 432, points, '#EABF4A');
      shape('放射章内圈', 74, 74, 332, 332, 'transparent', 'ellipse', '#753E28', 1.4);
      text('促销章上题', 'SPECIAL', 92, 167, 296, 30, 'dm-bold', '#753E28', { align: 'center', spacing: 3 });
      text('促销章标题', 'OFFER', 73, 267, 334, 74, 'dm-bold', '#753E28', { align: 'center', spacing: -1 });
      text('促销章说明', '优惠内容待填', 100, 327, 280, 23, 'noto-regular', '#753E28', { align: 'center' });
      break;
    }
    case 'badge-pill':
      shape('短标签胶囊', 33, 39, 575, 182, ink, 'rect', 'transparent', 0, 91);
      shape('短标签圆点', 76, 110, 38, 38, '#E6B454', 'ellipse');
      text('短标签主文字', '值得期待', 148, 131, 408, 43, 'noto-bold', cream);
      text('短标签英文', 'SOMETHING GOOD IS COMING', 153, 178, 403, 16, 'dm-regular', cream, { spacing: .8 });
      break;
    case 'badge-ribbon-medal':
      path('徽章左缎带', 107, 266, 123, 175, [0, 0, 123, 0, 94, 175, 53, 141, 0, 157], '#AF6553');
      path('徽章右缎带', 250, 266, 123, 175, [0, 0, 123, 0, 123, 157, 70, 141, 29, 175], '#AF6553');
      shape('徽章圆面', 83, 35, 314, 314, '#E7CC8D', 'ellipse', '#694D37', 2);
      shape('徽章细圈', 101, 53, 278, 278, 'transparent', 'ellipse', '#694D37', 1.2);
      text('徽章眉题', 'MADE WITH', 128, 125, 224, 18, 'dm-bold', '#694D37', { align: 'center', spacing: 1.6 });
      text('徽章主标题', 'care', 110, 219, 260, 83, 'bodoni-bold', '#694D37', { align: 'center' });
      text('徽章说明', '署名待填写', 130, 276, 220, 20, 'noto-regular', '#694D37', { align: 'center' });
      break;
    case 'badge-corner':
      path('斜切角标底板', 32, 39, 535, 277, [0, 0, 454, 0, 535, 82, 535, 277, 0, 277], '#416F77');
      path('斜切角标折页', 486, 39, 81, 82, [0, 0, 81, 82, 0, 82], '#274B55');
      text('角标英文', 'DON’T MISS', 77, 145, 406, 43, 'dm-bold', '#F3EDD6', { spacing: 1.4 });
      text('角标主题', '重点内容待填', 78, 227, 403, 37, 'noto-bold', '#F3EDD6');
      text('角标说明', '说明待填写', 82, 277, 398, 21, 'noto-regular', '#F3EDD6');
      break;
    case 'badge-outline-stamp':
      shape('印记外框', 33, 34, 534, 273, 'transparent', 'rect', '#8E4E42', 3);
      shape('印记内框', 44, 45, 512, 251, 'transparent', 'rect', '#8E4E42', 1.2);
      text('印记眉题', 'THE ORIGINAL', 72, 106, 456, 23, 'dm-bold', '#8E4E42', { align: 'center', spacing: 3 });
      text('印记中心', 'GOOD THINGS', 65, 187, 470, 53, 'bodoni-bold', '#8E4E42', { align: 'center', spacing: -.4 });
      text('印记说明', '标记内容待填写', 75, 256, 450, 22, 'noto-regular', '#8E4E42', { align: 'center' });
      break;
    case 'badge-info-stack':
      shape('信息卡背景', 32, 31, 536, 338, '#EBE5F0', 'rect', '#645478', 1.5, 12);
      text('信息卡标题', '活动信息', 66, 99, 468, 36, 'noto-bold', '#645478');
      rule('信息卡分隔线', 68, 125, 465, '#645478', 1.2);
      text('信息卡日期标签', 'WHEN', 69, 186, 139, 18, 'dm-bold', '#645478', { spacing: 2 });
      text('信息卡日期', '日期待填写', 232, 189, 301, 27, 'noto-regular', '#645478');
      text('信息卡地点标签', 'WHERE', 69, 252, 139, 18, 'dm-bold', '#645478', { spacing: 2 });
      text('信息卡地点', '地点待填写', 232, 255, 301, 27, 'noto-regular', '#645478');
      text('信息卡备注', '参与方式待填写', 70, 327, 462, 21, 'noto-regular', '#645478');
      break;
  }
  return finish();
}

export function createTextComposition(id: string, targetVersion: PosterSchemaVersion): PosterDraftScene;
export function createTextComposition(id: string, targetVersion?: 4): PosterDraftSceneV4;
export function createTextComposition(id: string, targetVersion: AnyPosterSchemaVersion): AnyPosterDraftScene;
export function createTextComposition(id: string, targetVersion: AnyPosterSchemaVersion = 4): AnyPosterDraftScene {
  return targetVersion === 4 ? migratePosterSceneToV4(createTextCompositionLegacy(id, 3)) : createTextCompositionLegacy(id, targetVersion);
}
export function createBadgeComponent(id: string, targetVersion: PosterSchemaVersion): PosterDraftScene;
export function createBadgeComponent(id: string, targetVersion?: 4): PosterDraftSceneV4;
export function createBadgeComponent(id: string, targetVersion: AnyPosterSchemaVersion): AnyPosterDraftScene;
export function createBadgeComponent(id: string, targetVersion: AnyPosterSchemaVersion = 4): AnyPosterDraftScene {
  return targetVersion === 4 ? migratePosterSceneToV4(createBadgeComponentLegacy(id, 3)) : createBadgeComponentLegacy(id, targetVersion);
}
