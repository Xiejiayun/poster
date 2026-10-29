import { migratePosterSceneToV4 } from './migrations.js';
import type { PosterDraftScene as AnyPosterDraftScene, PosterSchemaVersion as AnyPosterSchemaVersion, PosterDraftSceneV4 } from './model.js';
import { createPosterPage, builtinFontsForVersion, clonePoster, elementBase, initialPosterScene, type PosterSchemaVersion, type PosterDraftScene, type PosterElement, type ShapeElement, type TextElement, type Transform } from './model-v3.js';
import { assertPosterScene } from './validation.js';

/** Original multi-page compositions; illustration and lettering remain native editable elements. */
export const POSTER_TEMPLATE_SETS = [
  { id: 'autumn-event-kit', version: '1', name: '秋日市集活动套装', category: '多页套装', description: '三页秋日活动套装 · 植物与咖啡插画、衬线标题、日程和入场邀请', width: 1080, height: 1440, background: '#F3EAD8', accent: '#8E432E', pageCount: 3 },
  { id: 'studio-brand-kit', version: '1', name: '工作室品牌提案', category: '多页套装', description: '三页工作室品牌套装 · 编辑式排版、原创花形标记、字样与品牌应用', width: 1080, height: 1080, background: '#F4F0E7', accent: '#A44432', pageCount: 3 },
  { id: 'idea-presentation', version: '1', name: '让想法成形', category: '多页套装', description: '四页手作笔记演示套装 · 撕纸、胶带、手绘箭头和项目行动手册', width: 1920, height: 1080, background: '#D4C3A5', accent: '#273D43', pageCount: 4 },
] as const;

type Point = [number, number];
type Cubic = [number, number, number, number, number, number];
type TextOptions = { font?: 'noto' | 'dm' | 'bodoni'; bold?: boolean; italic?: boolean; slot?: string; align?: TextElement['align']; rotation?: number; spacing?: number; lineHeight?: number };

function instantiateTemplateSetLegacy(templateId: string, makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion = 3): PosterDraftScene {
  const template = POSTER_TEMPLATE_SETS.find(value => value.id === templateId);
  if (!template) throw new Error('未知多页模板');
  const scene = initialPosterScene(targetVersion);
  scene.pageSize = { width: template.width, height: template.height };
  scene.pageOrder = []; scene.pages = {}; scene.fonts = clonePoster(builtinFontsForVersion(targetVersion));
  let pageId = '';
  const page = (name: string, background: string = template.background) => {
    pageId = makeId('page'); scene.pageOrder.push(pageId); scene.pages[pageId] = createPosterPage(targetVersion, { name, background, size: scene.pageSize });
  };
  const transform = (x: number, y: number, width: number, height: number, degrees = 0): Transform => {
    if (!degrees) return [1, 0, 0, 1, x, y];
    const a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return [c, s, -s, c, x + width / 2 - c * width / 2 + s * height / 2, y + height / 2 - s * width / 2 - c * height / 2];
  };
  const append = (element: PosterElement) => {
    const id = makeId(element.type); scene.elements[id] = element; scene.pages[pageId].childIds.push(id);
  };
  const shape = (name: string, x: number, y: number, width: number, height: number, fill: string, options: { kind?: ShapeElement['kind']; stroke?: string; strokeWidth?: number; radius?: number; rotation?: number } = {}) => append({
    ...elementBase(name, width, height), transform: transform(x, y, width, height, options.rotation), type: 'shape', kind: options.kind ?? 'rect', fill,
    stroke: options.stroke ?? 'transparent', strokeWidth: options.strokeWidth ?? 0, cornerRadius: options.radius ?? 0,
  });
  const text = (name: string, content: string, x: number, y: number, width: number, height: number, fontSize: number, fill: string, options: TextOptions = {}) => append({
    ...elementBase(name, width, height), transform: transform(x, y, width, height, options.rotation), type: 'text', text: content,
    fontId: `${options.font ?? 'noto'}-${options.bold ? 'bold' : 'regular'}`, fontSize, fill,
    lineHeight: options.lineHeight ?? 1.12, letterSpacing: options.spacing ?? 0, align: options.align ?? 'left', verticalAlign: 'top',
    ...(options.italic ? { italic: true } : {}), ...(options.slot ? { slot: { key: options.slot, label: name, state: 'placeholder' as const } } : {}),
  });
  const path = (name: string, points: number[], fill = 'transparent', stroke = 'transparent', strokeWidth = 1, closed = false) => {
    const xs = points.filter((_, index) => index % 2 === 0), ys = points.filter((_, index) => index % 2 === 1);
    const x = Math.min(...xs), y = Math.min(...ys), width = Math.max(1, Math.max(...xs) - x), height = Math.max(1, Math.max(...ys) - y);
    append({ ...elementBase(name, width, height, x, y), type: 'path', points: points.map((value, index) => value - (index % 2 ? y : x)), fill, stroke, strokeWidth, closed });
  };
  const curve = (name: string, start: Point, segments: Cubic[], fill: string, stroke: string, width = 2, closed = false) => {
    const points: number[] = [...start]; let [x, y] = start;
    for (const [a, b, c, d, ex, ey] of segments) {
      for (let index = 1; index <= 28; index++) { const t = index / 28, u = 1 - t; points.push(u ** 3 * x + 3 * u ** 2 * t * a + 3 * u * t ** 2 * c + t ** 3 * ex, u ** 3 * y + 3 * u ** 2 * t * b + 3 * u * t ** 2 * d + t ** 3 * ey); }
      x = ex; y = ey;
    }
    path(name, points, fill, stroke, width, closed);
  };
  const rule = (name: string, x: number, y: number, width: number, color: string, thickness = 1.5) => path(name, [x, y, x + width, y], 'transparent', color, thickness);

  // Sampled curves keep silhouettes and fine line details as editable native paths.
  const botanical = (name: string, x: number, y: number, scale: number, ink: string, leafFill: string, mirror = false) => {
    const p = (px: number, py: number): Point => [x + (mirror ? 180 - px : px) * scale, y + py * scale];
    const c = (v: Cubic): Cubic => [...p(v[0], v[1]), ...p(v[2], v[3]), ...p(v[4], v[5])];
    curve(`${name}枝干`, p(80, 342), [c([116, 257, 52, 132, 105, 5])], 'transparent', ink, 2.2 * scale);
    const leaves = [[93, 264, 12, 205, 1], [85, 210, 159, 148, -1], [83, 157, 16, 99, 1], [89, 101, 166, 51, -1], [100, 45, 71, 0, 1]];
    const veins: number[] = [];
    leaves.forEach(([sx, sy, tx, ty, side], index) => {
      curve(`${name}叶片 ${index + 1}`, p(sx, sy), [c([sx - 39 * side, sy + 3, tx - 17 * side, ty + 31, tx, ty]), c([tx + 48 * side, ty - 8, sx + 13 * side, sy - 38, sx, sy])], leafFill, ink, 1.5 * scale, true);
      const a = p(sx, sy), b = p(tx, ty), mid = p((sx + tx) / 2, (sy + ty) / 2);
      veins.push(...a, ...b, ...mid, ...p((sx + tx) / 2 - 14 * side, (sy + ty) / 2 + 12), ...mid, ...b, ...a);
    });
    path(`${name}细叶脉`, veins, 'transparent', ink, .9 * scale);
  };
  const pear = (name: string, x: number, y: number, scale: number, ink: string, fill: string) => {
    const p = (px: number, py: number): Point => [x + px * scale, y + py * scale];
    const c = (v: Cubic): Cubic => [...p(v[0], v[1]), ...p(v[2], v[3]), ...p(v[4], v[5])];
    curve(`${name}果实`, p(88, 32), [c([114, 20, 128, 56, 133, 88]), c([138, 116, 182, 148, 172, 197]), c([164, 242, 91, 263, 48, 231]), c([2, 203, 16, 154, 44, 120]), c([68, 93, 56, 44, 88, 32])], fill, ink, 2.3 * scale, true);
    curve(`${name}果梗`, p(91, 42), [c([96, 19, 101, 8, 112, 0])], 'transparent', ink, 4 * scale);
    curve(`${name}叶片`, p(101, 23), [c([122, 1, 155, 3, 166, 17]), c([143, 36, 121, 42, 101, 23])], ink, ink, 1, true);
    curve(`${name}果实刻线`, p(70, 70), [c([78, 115, 42, 134, 43, 179]), c([42, 207, 59, 223, 81, 229])], 'transparent', ink, 1.25 * scale);
  };
  const coffee = (name: string, x: number, y: number, scale: number, ink: string, fill: string, paper: string) => {
    const p = (px: number, py: number): Point => [x + px * scale, y + py * scale];
    const c = (v: Cubic): Cubic => [...p(v[0], v[1]), ...p(v[2], v[3]), ...p(v[4], v[5])];
    shape(`${name}杯碟`, x - 8 * scale, y + 188 * scale, 226 * scale, 32 * scale, paper, { kind: 'ellipse', stroke: ink, strokeWidth: 2 * scale });
    curve(`${name}杯柄`, p(175, 66), [c([253, 42, 245, 152, 175, 148])], 'transparent', ink, 5 * scale);
    curve(`${name}杯身`, p(25, 57), [c([53, 72, 145, 77, 181, 57]), c([183, 114, 174, 166, 153, 181]), c([129, 203, 71, 202, 48, 179]), c([32, 151, 24, 106, 25, 57])], fill, ink, 2.4 * scale, true);
    shape(`${name}杯口`, x + 25 * scale, y + 40 * scale, 156 * scale, 36 * scale, ink, { kind: 'ellipse', stroke: ink, strokeWidth: 2 * scale });
    curve(`${name}杯身花纹`, p(57, 96), [c([48, 135, 69, 176, 88, 181]), c([76, 138, 82, 111, 88, 87]), c([91, 136, 111, 174, 128, 182])], 'transparent', paper, 2 * scale);
    curve(`${name}热气`, p(93, 25), [c([65, -8, 124, -16, 98, -45])], 'transparent', ink, 2 * scale);
  };
  const rosette = (name: string, cx: number, cy: number, size: number, ink: string, paper: string) => {
    const petals: number[] = [], inner: number[] = [], ribs: number[] = [];
    for (let index = 0; index <= 240; index++) { const a = index / 240 * Math.PI * 2, r = size * (.76 + .22 * Math.cos(8 * a)); petals.push(cx + r * Math.cos(a), cy + r * Math.sin(a)); const ir = size * (.6 + .22 * Math.cos(8 * a + .55)); inner.push(cx + ir * Math.cos(a), cy + ir * Math.sin(a)); }
    path(`${name}花形轮廓`, petals, ink, ink, 1, true);
    path(`${name}花形内线`, inner, 'transparent', paper, Math.max(1, size / 90), true);
    for (let index = 0; index < 16; index++) { const a = index * Math.PI / 8; ribs.push(cx + size * .08 * Math.cos(a), cy + size * .08 * Math.sin(a), cx + size * (.48 + (index % 2 ? .03 : .32)) * Math.cos(a + .03), cy + size * (.48 + (index % 2 ? .03 : .32)) * Math.sin(a + .03), cx, cy); }
    path(`${name}刻线`, ribs, 'transparent', paper, Math.max(1, size / 125));
    shape(`${name}花心`, cx - size * .085, cy - size * .085, size * .17, size * .17, paper, { kind: 'ellipse' });
  };
  const paper = (name: string, x: number, y: number, width: number, height: number, fill: string, rotation = 0) => {
    const points = [0, 8, width * .12, 0, width * .27, 9, width * .43, 2, width * .61, 10, width * .78, 1, width, 7, width - 6, height * .23, width, height * .48, width - 9, height * .73, width - 2, height, width * .83, height - 6, width * .69, height + 3, width * .51, height - 8, width * .32, height + 2, width * .17, height - 5, 0, height + 4, 7, height * .76, 1, height * .51, 8, height * .26];
    const t = transform(x, y, width, height, rotation), moved: number[] = [];
    for (let index = 0; index < points.length; index += 2) moved.push(t[0] * points[index] + t[2] * points[index + 1] + t[4], t[1] * points[index] + t[3] * points[index + 1] + t[5]);
    path(`${name}纸张投影`, moved.map((value, index) => value + (index % 2 ? 9 : 5)), '#5B4D3228', 'transparent', 1, true);
    path(name, moved, fill, 'transparent', 1, true);
  };
  const ruled = (name: string, x: number, y: number, width: number, rows: number, gap: number, color: string) => {
    // Separate paths avoid visible connectors between notebook rules.
    for (let index = 0; index < rows; index++) rule(`${name} ${index + 1}`, x, y + index * gap, width, color, 1);
  };
  const pencil = (name: string, x: number, y: number, width: number, rotation: number, ink: string, fill: string) => {
    const t = transform(x, y, width, 29, rotation), poly = (label: string, points: number[], color: string) => {
      const output: number[] = []; for (let index = 0; index < points.length; index += 2) output.push(t[0] * points[index] + t[2] * points[index + 1] + t[4], t[1] * points[index] + t[3] * points[index + 1] + t[5]); path(`${name}${label}`, output, color, ink, 1, true);
    };
    poly('笔杆', [0, 0, width - 58, 0, width - 58, 29, 0, 29], fill);
    poly('木芯', [width - 58, 0, width, 14.5, width - 58, 29], '#C79C64');
    poly('笔芯', [width - 17, 10, width, 14.5, width - 17, 19], ink);
    poly('刻面', [0, 8, width - 58, 8, width - 58, 14, 0, 14], ink);
    poly('尾帽', [0, 0, 35, 0, 35, 29, 0, 29], '#C18372');
  };

  if (templateId === 'autumn-event-kit') {
    const cream = '#F3EAD8', ink = '#455D47', rust = '#8E432E', light = '#BAC3A2', gold = '#D4AA69';
    page(template.name);
    shape('市集外框', 37, 37, 1006, 1366, 'transparent', { stroke: ink, strokeWidth: 1.3 });
    rule('眉题下细线', 72, 137, 936, ink, 1);
    text('套装眉题', 'A GATHERING OF LITTLE JOYS', 85, 73, 910, 40, 19, ink, { font: 'dm', align: 'center', spacing: 4 });
    text('活动主标题', 'Harvest', 82, 177, 916, 212, 159, ink, { font: 'bodoni', slot: 'title', align: 'center', spacing: -3 });
    text('活动副标题', 'market', 348, 337, 650, 148, 113, rust, { font: 'bodoni', italic: true, slot: 'subtitle', align: 'center' });
    text('市集中文主题', '秋日，慢慢相聚', 112, 505, 856, 65, 36, ink, { align: 'center', spacing: 5 });
    shape('插画细线椭圆', 181, 612, 720, 452, 'transparent', { kind: 'ellipse', stroke: '#9CA98A', strokeWidth: 1.2 });
    botanical('左侧植物', 70, 684, 1.02, ink, light);
    botanical('右侧植物', 816, 598, 1.03, ink, cream, true);
    pear('秋梨', 282, 727, 1.12, rust, gold);
    coffee('手作咖啡', 490, 782, 1.15, ink, '#A8B292', cream);
    rule('活动信息顶线', 95, 1128, 890, ink, 1);
    text('活动内容', 'HANDMADE / COFFEE / GOOD COMPANY', 95, 1161, 890, 40, 19, ink, { font: 'dm', align: 'center', spacing: 1.5, slot: 'highlights' });
    text('活动日期', '日期待填写', 115, 1231, 405, 54, 28, rust, { slot: 'date', align: 'center' });
    text('活动地点', '地点待填写', 558, 1231, 405, 54, 28, ink, { slot: 'venue', align: 'center' });
    path('日期地点分隔线', [540, 1234, 540, 1276], 'transparent', ink, 1);
    text('套装页码', 'THE AUTUMN SOCIAL                         No. 01', 95, 1340, 890, 36, 16, ink, { font: 'dm', spacing: 1.2 });

    page('活动日程');
    shape('日程细框', 37, 37, 1006, 1366, 'transparent', { stroke: ink, strokeWidth: 1.3 });
    text('日程眉题', 'THE AUTUMN SOCIAL', 82, 76, 650, 38, 19, ink, { font: 'dm', spacing: 3 });
    text('日程序号', '02', 854, 67, 150, 70, 42, rust, { font: 'bodoni', align: 'right' });
    rule('日程刊头线', 81, 139, 922, ink);
    text('日程标题', 'A day to\nslow down.', 77, 191, 925, 256, 94, ink, { font: 'bodoni', slot: 'schedule-title', lineHeight: 1.02 });
    text('日程说明', '留一点时间，给喜欢的事。', 83, 463, 820, 61, 30, rust, { slot: 'schedule-intro' });
    botanical('日程页植物', 111, 646, 1.28, ink, light);
    text('左栏引语', 'Take your time.\nStay a little longer.', 88, 1165, 320, 98, 28, ink, { font: 'bodoni', italic: true, lineHeight: 1.35 });
    ['相聚', '体验', '分享'].forEach((label, index) => {
      const y = 596 + index * 209;
      rule(`日程横线 ${index + 1}`, 423, y, 579, ink, 1);
      text(`日程时间 ${index + 1}`, '时间待填写', 429, y + 24, 550, 40, 22, rust, { slot: `time-${index + 1}` });
      text(`日程名称 ${index + 1}`, label, 426, y + 78, 550, 69, 45, ink, { slot: `event-${index + 1}` });
      text(`日程说明 ${index + 1}`, '活动内容待填写', 429, y + 151, 550, 45, 23, ink, { slot: `detail-${index + 1}` });
    });
    rule('日程页脚线', 81, 1303, 922, ink);
    text('日程备注', '活动说明待填写', 83, 1330, 850, 42, 20, ink, { slot: 'schedule-note' });

    page('参与指南', '#E4E7D6');
    shape('指南外框', 37, 37, 1006, 1366, 'transparent', { stroke: ink, strokeWidth: 1.3 });
    text('指南眉题', 'AN INVITATION TO SLOW DOWN', 82, 77, 916, 41, 19, ink, { font: 'dm', align: 'center', spacing: 3 });
    text('指南标题', 'You’re\ninvited.', 84, 180, 706, 320, 124, ink, { font: 'bodoni', slot: 'guide-title', lineHeight: 1.03 });
    botanical('邀请页植物', 807, 202, .82, ink, cream, true);
    text('指南中文引语', '带上好心情，我们在这里。', 92, 532, 896, 55, 29, rust);
    path('邀请票券', [90, 665, 990, 665, 990, 806, 972, 812, 961, 828, 958, 847, 964, 864, 977, 879, 990, 884, 990, 1138, 90, 1138, 90, 884, 108, 877, 120, 862, 123, 846, 119, 829, 106, 812, 90, 806], cream, ink, 1.4, true);
    rule('票券内框顶线', 122, 696, 836, ink, 1);
    rule('票券内框底线', 122, 1106, 836, ink, 1);
    path('票券分栏线', [756, 698, 756, 1107], 'transparent', ink, 1);
    text('到场信息标签', 'THE DETAILS', 125, 724, 600, 46, 24, rust, { font: 'dm', spacing: 2.8 });
    text('详细地址', '详细地址待填写', 128, 801, 590, 55, 29, ink, { slot: 'address' });
    text('交通说明', '交通方式待填写', 128, 870, 590, 55, 26, ink, { slot: 'transport' });
    text('参与方式', '报名方式待填写\n参与说明待填写', 128, 954, 590, 108, 25, ink, { slot: 'registration', lineHeight: 1.5 });
    text('票券标记', 'FOR\nYOU', 785, 770, 178, 148, 50, rust, { font: 'bodoni', align: 'center', lineHeight: 1.1 });
    coffee('票券咖啡插画', 800, 958, .56, ink, '#A8B292', cream);
    text('联系信息', '联系方式待填写', 90, 1216, 900, 58, 27, ink, { slot: 'contact', align: 'center' });
    text('指南页脚', 'COME AS YOU ARE. STAY FOR A WHILE. / 03', 83, 1340, 915, 37, 17, ink, { font: 'dm', align: 'center', spacing: 1.4 });
  } else if (templateId === 'studio-brand-kit') {
    const cream = '#F4F0E7', ink = '#292A26', red = '#A44432', faint = '#C5B7A2';
    page(template.name);
    text('工作室名称', '工作室名称待填写', 61, 42, 690, 39, 20, ink, { slot: 'brand' });
    text('封面刊号', 'STUDIO NOTES / 01', 707, 42, 311, 39, 16, ink, { font: 'dm', align: 'right', spacing: 1.4 });
    rule('刊头上双线', 60, 101, 960, ink, 2); rule('刊头下双线', 60, 109, 960, ink, .9);
    text('品牌主张', 'Studio', 48, 136, 980, 217, 170, ink, { font: 'bodoni', slot: 'title', spacing: -5 });
    text('封面英文副题', 'with purpose.', 385, 325, 639, 109, 71, red, { font: 'bodoni', italic: true, align: 'right' });
    rule('主标题下线', 61, 455, 960, ink, 1.1);
    text('编辑眉题', 'IDEAS, FORM\n& EVERYDAY LIFE', 64, 500, 381, 87, 23, ink, { font: 'dm', bold: true, spacing: 1.3, lineHeight: 1.4 });
    text('品牌介绍', '品牌介绍待填写', 64, 640, 340, 68, 25, ink, { slot: 'intro' });
    text('品牌中文寄语', '让想法有形，\n让细节有意义。', 64, 743, 340, 116, 28, ink, { lineHeight: 1.5 });
    rosette('工作室花形标记', 739, 708, 235, red, cream);
    text('标记图注', 'FIG. 01 — A MARK FOR NEW IDEAS', 478, 966, 540, 36, 15, red, { font: 'dm', align: 'center', spacing: 1 });
    rule('封面页脚线', 60, 1021, 960, ink, 1);
    text('封面页脚', 'INDEPENDENT DESIGN PRACTICE', 62, 1036, 958, 27, 14, ink, { font: 'dm', spacing: 2 });

    page('服务介绍');
    text('服务眉题', 'STUDIO NOTES / THE PRACTICE', 61, 43, 770, 40, 17, ink, { font: 'dm', spacing: 1.5 });
    text('服务页码', '02', 920, 34, 100, 55, 34, red, { font: 'bodoni', align: 'right' });
    rule('服务刊头线', 61, 104, 960, ink, 1.1);
    text('服务主标题', 'Identity,\nin practice.', 57, 150, 966, 244, 94, ink, { font: 'bodoni', slot: 'services-title', lineHeight: 1.05, spacing: -2 });
    shape('字样试印底纸', 61, 452, 454, 436, '#E8DDC8', { rotation: -2.8 });
    shape('试印边框', 78, 469, 420, 403, 'transparent', { stroke: ink, strokeWidth: 1, rotation: -2.8 });
    text('字样试印标签', 'TYPE & FORM / SPECIMEN', 101, 495, 368, 43, 16, red, { font: 'dm', rotation: -2.8, spacing: 1.1 });
    text('字样试印', 'Aa', 89, 552, 390, 210, 172, ink, { font: 'bodoni', rotation: -2.8, spacing: -5 });
    text('字样试印注释', 'Good ideas deserve\na considered form.', 103, 768, 361, 83, 27, red, { font: 'bodoni', italic: true, rotation: -2.8, lineHeight: 1.2 });
    ['品牌设计', '视觉表达', '创意合作'].forEach((label, index) => {
      const y = 455 + index * 154;
      rule(`服务分隔线 ${index + 1}`, 576, y, 444, ink, 1);
      text(`服务序号 ${index + 1}`, `0${index + 1}`, 580, y + 20, 84, 61, 34, red, { font: 'bodoni' });
      text(`服务名称 ${index + 1}`, label, 686, y + 23, 330, 55, 30, ink, { slot: `service-${index + 1}` });
      text(`服务说明 ${index + 1}`, '服务说明待填写', 687, y + 89, 329, 45, 20, ink, { slot: `service-detail-${index + 1}` });
    });
    shape('品牌色样墨色', 65, 942, 47, 30, ink); shape('品牌色样陶红', 121, 942, 47, 30, red); shape('品牌色样纸色', 177, 942, 47, 30, '#E8DDC8', { stroke: faint, strokeWidth: 1 });
    text('品牌色样标签', 'INK / CLAY / PAPER', 244, 940, 440, 38, 16, ink, { font: 'dm', spacing: 1.6 });
    rule('服务页脚线', 61, 1021, 960, ink);
    text('服务页脚', 'SMALL DETAILS. A DISTINCT POINT OF VIEW.', 61, 1036, 960, 28, 14, ink, { font: 'dm', spacing: 1.6 });

    page('开始合作', '#572E2A');
    text('联系眉题', 'A GOOD CONVERSATION IS A BEGINNING.', 61, 48, 960, 40, 16, cream, { font: 'dm', spacing: 1.6 });
    rule('联系刊头线', 61, 110, 960, '#A88371', 1);
    text('合作邀请', 'Let’s make\nsomething.', 54, 167, 980, 278, 103, cream, { font: 'bodoni', slot: 'contact-title', lineHeight: 1.05, spacing: -2 });
    text('合作中文寄语', '下一个好想法，从一次对话开始。', 63, 474, 950, 57, 28, cream);
    rosette('联系页花形标记', 229, 742, 154, '#C99F83', '#572E2A');
    shape('合作信笺', 440, 609, 574, 323, cream, { rotation: -3 });
    rule('信笺上细线', 483, 663, 488, red, 1);
    text('合作说明', '合作需求待填写', 482, 693, 473, 57, 26, ink, { slot: 'brief', rotation: -3 });
    text('联系方式标签', 'GET IN TOUCH', 485, 786, 472, 42, 18, red, { font: 'dm', spacing: 2, rotation: -3 });
    text('联系方式', '联系方式待填写 / 网址待填写', 485, 842, 477, 48, 22, ink, { slot: 'contact', rotation: -3 });
    curve('联系页手绘箭头', [315, 591], [[434, 524, 491, 558, 459, 620], [443, 658, 400, 628, 413, 597]], 'transparent', '#C99F83', 2.4);
    path('箭头末端', [398, 606, 413, 597, 415, 615], 'transparent', '#C99F83', 2.4);
    rule('联系页脚线', 61, 1021, 960, '#A88371', 1);
    text('联系页码', 'STUDIO NOTES                                                03 / UNTIL NEXT TIME', 61, 1036, 960, 28, 14, cream, { font: 'dm', spacing: 1 });
  } else {
    const ink = '#273D43', cream = '#F6F0E1', yellow = '#E3C460', blue = '#A8CDD1', lilac = '#C5BBD9';
    page(template.name);
    ruled('牛皮纸细纹', 30, 44, 1860, 15, 70, '#C4B393');
    paper('封面笔记纸', 87, 135, 1110, 804, cream, -2.8);
    shape('左上纸胶带', 137, 110, 237, 63, '#C8AA6AC4', { rotation: -9 });
    shape('右上纸胶带', 938, 118, 214, 61, '#C8AA6AC4', { rotation: 7 });
    text('提案眉题', 'NOTES FROM THE CREATIVE PROCESS', 159, 219, 949, 51, 24, ink, { font: 'dm', bold: true, spacing: 2, rotation: -2.8 });
    text('演示标题', 'GOOD IDEAS\nSTART HERE.', 147, 340, 985, 310, 110, ink, { font: 'dm', bold: true, slot: 'title', lineHeight: 1.03, spacing: -3, rotation: -2.8 });
    text('封面手写副题', 'a work in progress', 167, 662, 926, 110, 58, '#A75A40', { font: 'bodoni', italic: true, rotation: -2.8 });
    text('演示副标题', '项目主题待填写', 174, 806, 915, 65, 33, ink, { slot: 'subtitle', rotation: -2.8 });
    paper('蓝色便签', 1334, 126, 442, 337, blue, 6);
    shape('蓝色便签图钉', 1535, 112, 26, 26, '#A75A40', { kind: 'ellipse' });
    text('蓝色便签编号', '01', 1387, 179, 340, 99, 65, ink, { font: 'bodoni', rotation: 6 });
    text('蓝色便签文字', 'PROJECT\nNOTEBOOK', 1387, 292, 340, 107, 33, ink, { font: 'dm', bold: true, rotation: 6, lineHeight: 1.3 });
    paper('紫色想法便签', 1279, 605, 499, 314, lilac, -5);
    ruled('紫色便签横线', 1320, 694, 411, 5, 39, '#A398B8');
    text('紫色便签文字', '先记下来，\n再慢慢打磨。', 1327, 680, 406, 140, 36, ink, { rotation: -5, lineHeight: 1.5 });
    curve('封面手绘箭头', [1184, 428], [[1340, 422, 1385, 511, 1297, 561], [1240, 596, 1190, 556, 1234, 532], [1285, 503, 1322, 577, 1350, 624]], 'transparent', ink, 4);
    path('封面箭头末端', [1315, 611, 1350, 624, 1349, 590], 'transparent', ink, 4);
    pencil('封面铅笔', 1084, 978, 526, -12, ink, yellow);
    text('提案署名', '团队名称待填写', 124, 990, 720, 44, 23, ink, { slot: 'team' });
    text('提案日期', '日期待填写', 1567, 996, 238, 42, 22, ink, { slot: 'date', align: 'right' });

    page('议程与目标');
    paper('议程笔记纸', 82, 64, 1758, 949, cream, -.6);
    ruled('议程笔记横线', 192, 343, 1563, 13, 46, '#C9CABA');
    path('议程页红色边线', [252, 116, 252, 961], 'transparent', '#BE8B79', 1.5);
    for (let index = 0; index < 7; index++) shape(`笔记装订孔 ${index + 1}`, 118, 171 + index * 116, 22, 22, '#B1A38A', { kind: 'ellipse' });
    text('议程眉题', 'OPEN THE NOTEBOOK / 02', 310, 132, 1410, 51, 24, ink, { font: 'dm', bold: true, spacing: 2 });
    text('议程标题', 'First, the big picture.', 300, 213, 1437, 122, 79, ink, { font: 'bodoni', slot: 'agenda-title', spacing: -1.5 });
    ['理解问题', '探索方案', '开始行动'].forEach((label, index) => {
      const y = 411 + index * 156;
      text(`议程序号 ${index + 1}`, `0${index + 1}`, 310, y - 6, 106, 86, 51, '#A75A40', { font: 'bodoni' });
      text(`议程名称 ${index + 1}`, label, 453, y, 610, 73, 40, ink, { slot: `agenda-${index + 1}` });
      text(`议程说明 ${index + 1}`, '重点内容待填写', 458, y + 79, 605, 52, 25, ink, { slot: `agenda-detail-${index + 1}` });
    });
    paper('目标黄色便签', 1151, 434, 534, 369, yellow, 4);
    shape('目标便签胶带', 1311, 405, 213, 58, '#C1AA6BC9', { rotation: -6 });
    text('目标便签眉题', 'WHAT WE WANT', 1200, 488, 440, 48, 22, ink, { font: 'dm', bold: true, spacing: 1.6, rotation: 4 });
    text('共同目标', '本次目标待填写', 1195, 578, 451, 98, 34, ink, { slot: 'goal', rotation: 4 });
    curve('目标便签下划线', [1205, 710], [[1330, 695, 1490, 731, 1625, 709]], 'transparent', '#A75A40', 3);
    curve('目标页手绘箭头', [1001, 841], [[1176, 950, 1290, 934, 1319, 819]], 'transparent', ink, 3);
    path('目标页箭头末端', [1295, 841, 1319, 819, 1335, 850], 'transparent', ink, 3);
    text('议程页脚', 'ASK BETTER QUESTIONS. KEEP YOUR NOTES.', 309, 943, 1440, 40, 18, ink, { font: 'dm', spacing: 1.5 });

    page('方案说明');
    paper('方案黄色底纸', 86, 105, 622, 834, yellow, -3);
    shape('方案左胶带', 161, 89, 237, 57, '#BCA16DC4', { rotation: 6 });
    text('方案眉题', 'TRY / TEST / REFINE', 139, 207, 511, 47, 21, ink, { font: 'dm', bold: true, spacing: 1.4, rotation: -3 });
    text('方案主张', 'One thought.\nMany ways.', 126, 350, 539, 272, 74, ink, { font: 'bodoni', slot: 'approach-title', lineHeight: 1.25, rotation: -3 });
    text('方案手写注释', '先试试看。', 149, 733, 476, 82, 43, '#A75A40', { rotation: -3 });
    paper('方案说明纸', 772, 177, 1031, 686, cream, 2);
    shape('方案右胶带', 1514, 145, 238, 59, '#C8AA6AC4', { rotation: 9 });
    ruled('方案细横线', 831, 367, 910, 8, 49, '#CDD0C5');
    text('方案名称', '方案名称待填写', 827, 244, 911, 98, 48, ink, { bold: true, slot: 'solution', rotation: 2 });
    text('方案说明', '在这里填写方案的核心思路。\n说明它如何回应当前的问题。', 830, 389, 905, 143, 32, ink, { slot: 'solution-detail', lineHeight: 1.5, rotation: 2 });
    text('预期成果标签', 'THE CHANGE WE HOPE TO MAKE', 835, 600, 897, 53, 21, '#A75A40', { font: 'dm', bold: true, spacing: 1.1, rotation: 2 });
    text('预期成果', '预期成果待填写', 837, 687, 889, 82, 34, ink, { slot: 'outcome', rotation: 2 });
    curve('方案思路圈', [175, 812], [[121, 760, 278, 732, 358, 767], [462, 810, 382, 868, 270, 851], [213, 846, 186, 838, 175, 812]], 'transparent', '#A75A40', 3);
    curve('方案连接箭头', [663, 611], [[735, 665, 703, 797, 775, 828]], 'transparent', ink, 3.5);
    path('方案箭头末端', [755, 801, 775, 828, 741, 831], 'transparent', ink, 3.5);
    pencil('方案铅笔', 1138, 954, 619, -10, ink, '#A9BCC4');
    text('方案页脚', '03 / LEAVE ROOM FOR A DIFFERENT ANSWER.', 88, 1003, 1015, 37, 19, ink, { font: 'dm', spacing: 1.2 });

    page('行动计划');
    text('行动眉题', 'THE NEXT CHAPTER / 04', 101, 53, 1721, 45, 23, ink, { font: 'dm', bold: true, spacing: 2 });
    text('行动标题', 'Make it happen.', 92, 126, 1738, 169, 121, ink, { font: 'bodoni', slot: 'action-title', spacing: -2 });
    const notes = [{ x: 105, y: 376, w: 529, h: 483, color: yellow, angle: -3 }, { x: 695, y: 417, w: 527, h: 455, color: blue, angle: 2.5 }, { x: 1286, y: 361, w: 527, h: 485, color: lilac, angle: -2 }];
    notes.forEach((note, index) => {
      paper(`行动便签 ${index + 1}`, note.x, note.y, note.w, note.h, note.color, note.angle);
      shape(`行动便签胶带 ${index + 1}`, note.x + 151, note.y - 24, 216, 58, '#C0A86BBD', { rotation: -note.angle });
      text(`行动步骤 ${index + 1}`, `0${index + 1}`, note.x + 40, note.y + 41, 438, 119, 81, ink, { font: 'bodoni', rotation: note.angle });
      rule(`行动便签横线 ${index + 1}`, note.x + 41, note.y + 189, note.w - 82, '#7F8F89', 1);
      text(`行动内容 ${index + 1}`, '行动内容待填写', note.x + 42, note.y + 236, note.w - 84, 91, 34, ink, { slot: `action-${index + 1}`, rotation: note.angle });
      text(`行动时间 ${index + 1}`, '负责人和时间待填写', note.x + 42, note.y + 365, note.w - 84, 64, 24, ink, { slot: `owner-${index + 1}`, rotation: note.angle });
    });
    curve('第一步连接箭头', [591, 335], [[633, 273, 734, 284, 767, 360]], 'transparent', ink, 3.5);
    path('第一步箭头末端', [738, 346, 767, 360, 771, 327], 'transparent', ink, 3.5);
    curve('第二步连接箭头', [1194, 928], [[1280, 1016, 1373, 959, 1363, 886]], 'transparent', ink, 3.5);
    path('第二步箭头末端', [1346, 909, 1363, 886, 1385, 907], 'transparent', ink, 3.5);
    text('行动页脚', 'SMALL STEPS. REAL PROGRESS.', 106, 972, 1065, 49, 27, ink, { font: 'dm', bold: true, spacing: 1.5 });
    text('行动手写落款', 'let’s begin.', 1479, 952, 335, 82, 48, '#A75A40', { font: 'bodoni', italic: true, rotation: -4, align: 'right' });
  }
  assertPosterScene(scene);
  return scene;
}

export function instantiateTemplateSet(templateId: string, makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion): PosterDraftScene;
export function instantiateTemplateSet(templateId: string, makeId: (prefix: string) => string, targetVersion?: 4): PosterDraftSceneV4;
export function instantiateTemplateSet(templateId: string, makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion): AnyPosterDraftScene;
export function instantiateTemplateSet(templateId: string, makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion = 4): AnyPosterDraftScene {
  return targetVersion === 4 ? migratePosterSceneToV4(instantiateTemplateSetLegacy(templateId, makeId, 3)) : instantiateTemplateSetLegacy(templateId, makeId, targetVersion);
}
