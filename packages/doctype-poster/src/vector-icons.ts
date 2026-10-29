import { migratePosterSceneToV4 } from './migrations.js';
import type { PosterDraftScene as AnyPosterDraftScene, PosterSchemaVersion as AnyPosterSchemaVersion, PosterDraftSceneV4 } from './model.js';
import { createPosterPage, elementBase, initialPosterScene, multiplyTransform, type PosterSchemaVersion, type PosterDraftScene, type PosterElement } from './model-v3.js';
import { assertPosterScene } from './validation.js';

export interface VectorIcon { id: string; name: string; category: string; tags: string[]; width: number; height: number }
type Point = [number, number];
type Cubic = [number, number, number, number, number, number];
type Palette = { ink: string; main: string; soft: string; accent: string };
const PALETTES: Record<string, Palette> = {
  '基础箭头': { ink: '#24463A', main: '#75A18B', soft: '#E1ECE5', accent: '#D7B05F' },
  '交流社交': { ink: '#294C67', main: '#78A5B3', soft: '#E2EEF0', accent: '#DDB16C' },
  '商业活动': { ink: '#6B4436', main: '#C88968', soft: '#F2E1D0', accent: '#DDB667' },
  '生活自然': { ink: '#365643', main: '#8BA777', soft: '#E6EDDA', accent: '#E0B65F' },
  '创作工具': { ink: '#43486C', main: '#969DC1', soft: '#E8EAF4', accent: '#D8B26B' },
  '符号标记': { ink: '#28584D', main: '#78A894', soft: '#E3EFE7', accent: '#D9B268' },
  '旅行运动': { ink: '#2E5961', main: '#86B0B1', soft: '#E1EDEC', accent: '#D6AE6C' },
  '数据科技': { ink: '#35516D', main: '#8EABC5', soft: '#E4EDF5', accent: '#D4AE66' },
};
const catalog: [string, string, string, string[]][] = [
  ['arrow-right', '向右箭头', '基础箭头', ['右', '箭头', '方向', '前进']],
  ['arrow-left', '向左箭头', '基础箭头', ['左', '箭头', '方向', '返回']],
  ['arrow-up', '向上箭头', '基础箭头', ['上', '箭头', '方向', '提升']],
  ['arrow-down', '向下箭头', '基础箭头', ['下', '箭头', '方向', '展开']],
  ['arrow-turn', '转弯箭头', '基础箭头', ['转弯', '箭头', '方向', '引导']],
  ['arrow-refresh', '循环刷新', '基础箭头', ['循环', '刷新', '箭头', '同步']],
  ['arrow-upload', '上传文件', '基础箭头', ['上传', '箭头', '文件', '传输']],
  ['arrow-download', '下载文件', '基础箭头', ['下载', '箭头', '文件', '传输']],
  ['arrow-expand', '四向展开', '基础箭头', ['展开', '全屏', '放大', '箭头']],
  ['chat-bubble', '对话气泡', '交流社交', ['对话', '聊天', '消息', '交流']],
  ['chat-pair', '双向交流', '交流社交', ['沟通', '交流', '讨论', '气泡']],
  ['envelope', '邮件信封', '交流社交', ['邮件', '信封', '联系', '消息']],
  ['paper-plane', '纸飞机发送', '交流社交', ['发送', '纸飞机', '分享', '消息']],
  ['phone-call', '电话联系', '交流社交', ['电话', '手机', '联系', '通话']],
  ['notification-bell', '消息铃铛', '交流社交', ['通知', '提醒', '铃铛', '消息']],
  ['profile-person', '个人头像', '交流社交', ['用户', '头像', '个人', '账户']],
  ['people-group', '团队伙伴', '交流社交', ['团队', '伙伴', '社群', '合作']],
  ['link-chain', '连接链接', '交流社交', ['链接', '连接', '分享', '关联']],
  ['shopping-bag', '精品购物袋', '商业活动', ['购物', '袋子', '商品', '零售']],
  ['shopping-cart', '购物推车', '商业活动', ['购物车', '购物', '商场', '商品']],
  ['price-tag', '商品价格签', '商业活动', ['价格', '标签', '促销', '商品']],
  ['storefront', '街角店铺', '商业活动', ['商店', '店铺', '开业', '商业']],
  ['wallet', '随身钱包', '商业活动', ['钱包', '支付', '消费', '储蓄']],
  ['credit-card', '银行卡片', '商业活动', ['银行卡', '支付', '信用卡', '金融']],
  ['calendar-event', '活动日历', '商业活动', ['日历', '日期', '活动', '日程']],
  ['ticket-pass', '活动票券', '商业活动', ['门票', '票券', '活动', '入场']],
  ['gift-box', '节日礼盒', '商业活动', ['礼物', '礼盒', '庆祝', '节日']],
  ['leaf', '自然叶片', '生活自然', ['叶子', '自然', '环保', '植物']],
  ['flower', '绽放花朵', '生活自然', ['花朵', '春天', '自然', '花园']],
  ['sun', '晴日太阳', '生活自然', ['太阳', '晴天', '天气', '阳光']],
  ['moon-stars', '月夜星光', '生活自然', ['月亮', '星星', '夜晚', '安静']],
  ['cloud', '柔软云朵', '生活自然', ['云朵', '天空', '天气', '自然']],
  ['mountain', '远山日出', '生活自然', ['山峰', '户外', '日出', '自然']],
  ['house', '温暖小屋', '生活自然', ['房子', '家', '生活', '居住']],
  ['coffee-cup', '热饮咖啡杯', '生活自然', ['咖啡', '热饮', '茶', '杯子']],
  ['apple', '新鲜苹果', '生活自然', ['苹果', '水果', '健康', '食物']],
  ['pencil', '绘图铅笔', '创作工具', ['铅笔', '绘画', '创作', '书写']],
  ['paint-brush', '创作画笔', '创作工具', ['画笔', '绘画', '创作', '艺术']],
  ['palette', '画家调色盘', '创作工具', ['调色盘', '配色', '绘画', '艺术']],
  ['camera', '摄影相机', '创作工具', ['摄影', '相机', '照片', '创作']],
  ['scissors', '手作剪刀', '创作工具', ['剪刀', '裁剪', '手工', '创作']],
  ['ruler', '精密直尺', '创作工具', ['尺子', '测量', '设计', '尺寸']],
  ['pen-nib', '钢笔笔尖', '创作工具', ['钢笔', '笔尖', '书写', '设计']],
  ['monitor', '设计显示器', '创作工具', ['电脑', '显示器', '设计', '工作']],
  ['book-open', '翻开的书页', '创作工具', ['书', '阅读', '学习', '知识']],
  ['check-circle', '确认完成', '符号标记', ['确认', '完成', '勾选', '成功']],
  ['plus-circle', '添加新增', '符号标记', ['加号', '添加', '新增', '符号']],
  ['minus-circle', '减少移除', '符号标记', ['减号', '减少', '移除', '符号']],
  ['close-circle', '关闭取消', '符号标记', ['关闭', '取消', '叉号', '符号']],
  ['info-circle', '信息说明', '符号标记', ['信息', '说明', '提示', '符号']],
  ['question-circle', '帮助提问', '符号标记', ['问号', '帮助', '提问', '符号']],
  ['warning-triangle', '注意提醒', '符号标记', ['提醒', '警告', '注意', '符号']],
  ['star', '精选星星', '符号标记', ['星星', '收藏', '精选', '评分']],
  ['heart', '温柔爱心', '符号标记', ['爱心', '喜欢', '收藏', '关爱']],
  ['map-pin', '地图定位', '旅行运动', ['定位', '地图', '地点', '旅行']],
  ['compass', '探索指南针', '旅行运动', ['指南针', '探索', '方向', '旅行']],
  ['globe', '旅行地球', '旅行运动', ['地球', '世界', '旅行', '全球']],
  ['airplane', '启程飞机', '旅行运动', ['飞机', '旅行', '出发', '交通']],
  ['bicycle', '城市单车', '旅行运动', ['自行车', '骑行', '运动', '交通']],
  ['running-shoe', '轻盈跑鞋', '旅行运动', ['运动', '跑步', '鞋子', '健身']],
  ['backpack', '出行背包', '旅行运动', ['背包', '旅行', '书包', '户外']],
  ['tent', '山野帐篷', '旅行运动', ['帐篷', '露营', '户外', '旅行']],
  ['trophy', '冠军奖杯', '旅行运动', ['奖杯', '冠军', '荣誉', '比赛']],
  ['search', '搜索放大镜', '数据科技', ['搜索', '放大镜', '查找', '发现']],
  ['folder', '资料文件夹', '数据科技', ['文件夹', '资料', '整理', '存储']],
  ['document', '文档页面', '数据科技', ['文档', '文件', '资料', '页面']],
  ['chart-bars', '增长柱状图', '数据科技', ['柱状图', '数据', '增长', '统计']],
  ['chart-line', '趋势折线图', '数据科技', ['折线图', '数据', '趋势', '统计']],
  ['database', '数据存储', '数据科技', ['数据库', '存储', '数据', '服务']],
  ['shield-check', '安全守护', '数据科技', ['安全', '保护', '盾牌', '验证']],
  ['gear', '设置齿轮', '数据科技', ['设置', '齿轮', '工具', '系统']],
  ['lightbulb', '灵感灯泡', '数据科技', ['灯泡', '灵感', '创意', '想法']],
];

/** Original component-based artwork. IDs are local to a scene; insertion must remap them. */
export const VECTOR_ICONS: readonly VectorIcon[] = catalog.map(([id, name, category, tags]) => ({ id, name, category, tags: [...tags], width: 240, height: 240 }));

class Drawing {
  readonly scene: PosterDraftScene;
  readonly colors: Palette;
  readonly icon: VectorIcon;
  constructor(icon: VectorIcon, targetVersion: PosterSchemaVersion) {
    this.icon = icon;
    this.colors = PALETTES[icon.category]!;
    this.scene = initialPosterScene(targetVersion); this.scene.pageSize = { width: 240, height: 240 };
    this.scene.pageOrder = [`icon-${icon.id}`];
    this.scene.pages = { [this.scene.pageOrder[0]!]: createPosterPage(targetVersion, { name: icon.name, background: 'transparent', size: this.scene.pageSize }) };
  }
  add(element: PosterElement): void {
    const id = `${this.scene.pageOrder[0]}-part-${Object.keys(this.scene.elements).length + 1}`;
    this.scene.elements[id] = element; this.scene.pages[this.scene.pageOrder[0]!]!.childIds.push(id);
  }
  rect(name: string, x: number, y: number, w: number, h: number, fill: string, radius = 0, stroke = 'transparent', strokeWidth = 0): void {
    this.add({ ...elementBase(name, w, h, x, y), type: 'shape', kind: 'rect', fill, cornerRadius: radius, stroke, strokeWidth });
  }
  ellipse(name: string, cx: number, cy: number, rx: number, ry: number, fill: string, stroke = 'transparent', strokeWidth = 0): void {
    this.add({ ...elementBase(name, rx * 2, ry * 2, cx - rx, cy - ry), type: 'shape', kind: 'ellipse', fill, cornerRadius: 0, stroke, strokeWidth });
  }
  path(name: string, points: number[], fill = 'transparent', stroke = this.colors.ink, strokeWidth = 5, closed = false): void {
    const xs = points.filter((_, i) => i % 2 === 0), ys = points.filter((_, i) => i % 2 === 1), x = Math.min(...xs), y = Math.min(...ys);
    this.add({ ...elementBase(name, Math.max(.1, Math.max(...xs) - x), Math.max(.1, Math.max(...ys) - y), x, y), type: 'path',
      points: points.map((v, i) => Number((v - (i % 2 ? y : x)).toFixed(3))), fill, stroke, strokeWidth, closed });
  }
  polygon(name: string, points: number[], fill: string, stroke = 'transparent', width = 1): void { this.path(name, points, fill, stroke, width, true); }
  curve(name: string, start: Point, segments: Cubic[], fill = 'transparent', stroke = this.colors.ink, width = 5, closed = false): void {
    const points: number[] = [...start]; let [x, y] = start;
    for (const [a, b, c, d, ex, ey] of segments) {
      // Sample cubic curves into native editable polylines, with no SVG/image payload.
      const steps = Math.max(16, Math.ceil((Math.hypot(a - x, b - y) + Math.hypot(c - a, d - b) + Math.hypot(ex - c, ey - d)) / 6));
      for (let i = 1; i <= steps; i++) { const t = i / steps, s = 1 - t; points.push(s ** 3 * x + 3 * s ** 2 * t * a + 3 * s * t ** 2 * c + t ** 3 * ex, s ** 3 * y + 3 * s ** 2 * t * b + 3 * s * t ** 2 * d + t ** 3 * ey); }
      x = ex; y = ey;
    }
    this.path(name, points, fill, stroke, width, closed);
  }
  arc(name: string, cx: number, cy: number, rx: number, ry: number, start: number, end: number, stroke = this.colors.ink, width = 5): void {
    const steps = Math.max(16, Math.ceil(Math.abs(end - start) / 3)), points: number[] = [];
    for (let i = 0; i <= steps; i++) { const a = (start + (end - start) * i / steps) * Math.PI / 180; points.push(cx + rx * Math.cos(a), cy + ry * Math.sin(a)); }
    this.path(name, points, 'transparent', stroke, width);
  }
  rotate(degrees: number): void {
    const a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    for (const element of Object.values(this.scene.elements)) element.transform = multiplyTransform([c, s, -s, c, 120 - c * 120 + s * 120, 120 - s * 120 - c * 120], element.transform);
  }
  finish(): PosterDraftScene { assertPosterScene(this.scene); return this.scene; }
}

function arrow(d: Drawing): void {
  const { main, soft, ink } = d.colors;
  d.rect('箭身', 34, 101, 118, 38, main, 9);
  d.polygon('箭头', [139, 60, 209, 120, 139, 180], ink);
  d.rect('箭身高光', 47, 108, 77, 7, soft, 3);
}
function sparkle(d: Drawing, name: string, cx: number, cy: number, r: number, color: string): void {
  d.polygon(name, [cx, cy - r, cx + r * .25, cy - r * .25, cx + r, cy, cx + r * .25, cy + r * .25, cx, cy + r, cx - r * .25, cy + r * .25, cx - r, cy, cx - r * .25, cy - r * .25], color);
}
function drawIcon(d: Drawing): void {
  const { ink, main, soft, accent } = d.colors;
  switch (d.icon.id) {
    case 'arrow-right': arrow(d); break;
    case 'arrow-left': arrow(d); d.rotate(180); break;
    case 'arrow-up': arrow(d); d.rotate(-90); break;
    case 'arrow-down': arrow(d); d.rotate(90); break;
    case 'arrow-turn':
      d.curve('转弯箭身', [62, 202], [[61, 178, 61, 151, 63, 132], [65, 97, 89, 79, 126, 79], [145, 79, 159, 79, 174, 79]], 'transparent', main, 29);
      d.polygon('转弯箭头', [159, 35, 206, 79, 159, 123], ink); d.path('高光', [54, 189, 54, 156], 'transparent', soft, 5); break;
    case 'arrow-refresh':
      d.arc('上方循环', 120, 120, 69, 69, 207, 358, main, 19); d.polygon('顺时针箭头', [190, 82, 215, 123, 168, 130], ink);
      d.arc('下方循环', 120, 120, 69, 69, 27, 178, accent, 19); d.polygon('回转箭头', [50, 158, 25, 117, 72, 110], ink); break;
    case 'arrow-upload': case 'arrow-download': {
      const upload = d.icon.id === 'arrow-upload';
      d.path('文件托盘', [41, 160, 41, 192, 199, 192, 199, 160], 'transparent', main, 16);
      d.rect('传输箭身', 109, upload ? 72 : 42, 22, 89, ink, 6);
      d.polygon('传输箭头', upload ? [74, 83, 120, 35, 166, 83] : [74, 117, 120, 165, 166, 117], ink);
      d.rect('托盘高光', 82, 184, 76, 6, soft, 3); break;
    }
    case 'arrow-expand':
      d.path('左上展开', [88, 42, 42, 42, 42, 88], 'transparent', ink, 13); d.path('右上展开', [152, 42, 198, 42, 198, 88], 'transparent', ink, 13);
      d.path('左下展开', [42, 152, 42, 198, 88, 198], 'transparent', ink, 13); d.path('右下展开', [198, 152, 198, 198, 152, 198], 'transparent', ink, 13);
      d.path('向左上', [49, 49, 92, 92], 'transparent', main, 11); d.path('向右上', [191, 49, 148, 92], 'transparent', main, 11);
      d.path('向左下', [49, 191, 92, 148], 'transparent', main, 11); d.path('向右下', [191, 191, 148, 148], 'transparent', main, 11); break;
    case 'chat-bubble':
      d.rect('气泡主体', 30, 44, 180, 130, main, 29); d.polygon('气泡尾角', [64, 161, 60, 207, 111, 164], main);
      d.ellipse('消息圆点一', 76, 110, 10, 10, ink); d.ellipse('消息圆点二', 120, 110, 10, 10, ink); d.ellipse('消息圆点三', 164, 110, 10, 10, ink);
      d.path('顶部高光', [63, 63, 141, 63], 'transparent', soft, 5); break;
    case 'chat-pair':
      d.rect('回复气泡', 89, 98, 125, 84, accent, 20); d.polygon('回复尾角', [182, 168, 192, 211, 149, 173], accent);
      d.rect('提问气泡', 27, 39, 150, 108, main, 24); d.polygon('提问尾角', [57, 133, 53, 177, 99, 137], main);
      d.path('提问文字一', [57, 76, 142, 76], 'transparent', ink, 7); d.path('提问文字二', [57, 105, 115, 105], 'transparent', ink, 7);
      d.path('回复文字', [113, 158, 178, 158], 'transparent', ink, 6); break;
    case 'envelope':
      d.rect('信封', 28, 58, 184, 127, main, 13); d.polygon('信封内页', [36, 64, 120, 132, 204, 64], soft);
      d.path('左折边', [34, 178, 87, 126], 'transparent', ink, 4); d.path('右折边', [206, 178, 153, 126], 'transparent', ink, 4);
      d.path('封口', [36, 64, 120, 132, 204, 64], 'transparent', ink, 5); break;
    case 'paper-plane':
      d.polygon('机身上翼', [25, 100, 215, 32, 152, 210, 117, 139], main);
      d.polygon('机身下翼', [25, 100, 117, 139, 215, 32, 84, 119], soft);
      d.polygon('折叠尾角', [84, 119, 83, 179, 117, 139], ink); d.path('飞行轨迹', [34, 162, 28, 181, 44, 199, 64, 202], 'transparent', accent, 5); break;
    case 'phone-call':
      d.curve('电话听筒', [49, 35], [[23, 51, 36, 114, 79, 158], [122, 201, 180, 218, 204, 189], [209, 182, 205, 174, 197, 168], [188, 161, 177, 155, 169, 152], [161, 149, 155, 154, 147, 164], [119, 153, 86, 120, 76, 91], [91, 80, 97, 76, 90, 64], [83, 52, 73, 37, 66, 33], [60, 30, 54, 32, 49, 35]], main, 'transparent', 1, true);
      d.arc('通话声波内', 125, 112, 37, 37, -90, 0, ink, 7); d.arc('通话声波外', 125, 112, 67, 67, -90, 0, accent, 7); break;
    case 'notification-bell':
      d.ellipse('铃铛挂环', 120, 42, 14, 14, ink); d.ellipse('铃舌', 120, 193, 22, 21, accent);
      d.curve('铃铛轮廓', [45, 176], [[54, 158, 63, 149, 65, 117], [65, 32, 175, 32, 175, 117], [177, 149, 186, 158, 195, 176]], main, ink, 5, true);
      d.path('铃口边线', [51, 176, 189, 176], 'transparent', ink, 7); d.arc('铃身高光', 119, 111, 33, 36, 192, 253, soft, 6); break;
    case 'profile-person':
      d.ellipse('头像背景', 120, 120, 94, 94, soft); d.ellipse('头部', 120, 86, 37, 40, main);
      d.curve('肩部轮廓', [53, 191], [[54, 150, 78, 138, 120, 138], [163, 138, 187, 150, 187, 191]], ink, 'transparent', 1, true); break;
    case 'people-group':
      d.ellipse('左侧伙伴头像', 56, 94, 24, 26, accent); d.ellipse('右侧伙伴头像', 184, 94, 24, 26, accent);
      d.curve('左侧伙伴肩部', [22, 182], [[24, 145, 31, 132, 56, 132], [84, 132, 93, 150, 95, 182]], main, 'transparent', 1, true);
      d.curve('右侧伙伴肩部', [145, 182], [[147, 146, 160, 132, 184, 132], [210, 132, 217, 149, 218, 182]], main, 'transparent', 1, true);
      d.ellipse('中央伙伴头像', 120, 76, 30, 33, ink); d.curve('中央伙伴肩部', [71, 205], [[71, 152, 85, 125, 120, 125], [154, 125, 169, 152, 169, 205]], ink, 'transparent', 1, true); break;
    case 'link-chain':
      d.curve('左侧链环', [112, 154], [[84, 190, 53, 189, 36, 171], [18, 151, 21, 127, 43, 106], [63, 85, 84, 64, 108, 76]], 'transparent', main, 21);
      d.curve('右侧链环', [128, 86], [[155, 50, 187, 51, 204, 69], [222, 89, 219, 113, 197, 134], [177, 155, 156, 176, 132, 164]], 'transparent', ink, 21);
      d.path('中间连接', [88, 152, 152, 88], 'transparent', accent, 13); break;
    // Remaining categories are kept below in the same module to keep icon geometry auditable.
    default: drawOtherIcon(d);
  }
}

function drawOtherIcon(d: Drawing): void {
  const { ink, main, soft, accent } = d.colors;
  switch (d.icon.id) {
    case 'shopping-bag':
      d.polygon('袋身', [49, 74, 191, 74, 207, 211, 33, 211], main); d.rect('袋口', 49, 74, 142, 15, ink, 3);
      d.curve('提手', [82, 88], [[82, 15, 158, 15, 158, 88]], 'transparent', ink, 11); d.rect('品牌卡片', 84, 119, 72, 49, soft, 4);
      sparkle(d, '卡片标记', 120, 144, 16, accent); break;
    case 'shopping-cart':
      d.path('推车骨架', [24, 40, 47, 40, 72, 174, 192, 174], 'transparent', ink, 10);
      d.polygon('购物篮', [55, 70, 214, 70, 190, 147, 69, 147], main); d.path('篮筐横线', [75, 105, 195, 105], 'transparent', soft, 6);
      d.path('篮筐竖线一', [102, 77, 106, 139], 'transparent', soft, 6); d.path('篮筐竖线二', [158, 77, 151, 139], 'transparent', soft, 6);
      d.ellipse('前轮', 84, 201, 14, 14, ink); d.ellipse('后轮', 180, 201, 14, 14, ink); break;
    case 'price-tag':
      d.polygon('标签纸', [39, 45, 133, 42, 214, 124, 124, 214, 40, 131], main); d.ellipse('穿绳孔', 80, 84, 16, 16, soft);
      d.curve('标签绳', [78, 81], [[62, 54, 38, 21, 27, 39], [16, 58, 49, 70, 78, 81]], 'transparent', ink, 5);
      d.path('标签装饰一', [121, 106, 164, 149], 'transparent', ink, 7); d.path('标签装饰二', [104, 130, 140, 166], 'transparent', accent, 7); break;
    case 'storefront':
      d.rect('店面', 38, 93, 164, 118, soft, 5, ink, 4); d.polygon('遮阳棚', [39, 36, 201, 36, 216, 91, 24, 91], main);
      d.polygon('左侧棚纹', [62, 36, 84, 36, 77, 91, 49, 91], soft); d.polygon('中央棚纹', [108, 36, 132, 36, 134, 91, 106, 91], soft); d.polygon('右侧棚纹', [156, 36, 178, 36, 191, 91, 163, 91], soft);
      d.rect('棚檐', 24, 88, 192, 17, ink, 6); d.rect('展示窗', 55, 128, 76, 51, main, 3); d.rect('店门', 148, 124, 39, 87, ink, 3);
      d.path('窗格', [92, 131, 92, 176], 'transparent', soft, 5); d.ellipse('门把手', 177, 168, 4, 4, accent); break;
    case 'wallet':
      d.polygon('后侧口袋', [34, 72, 174, 34, 202, 162, 55, 197], ink); d.polygon('纸币', [64, 70, 171, 49, 181, 103, 76, 121], accent);
      d.rect('钱包主体', 30, 78, 180, 125, main, 15); d.rect('搭扣', 147, 115, 69, 55, soft, 10, ink, 4); d.ellipse('搭扣铆钉', 167, 142, 7, 7, ink);
      d.path('钱包针线', [47, 107, 47, 179, 124, 179], 'transparent', ink, 3); break;
    case 'credit-card':
      d.rect('银行卡主体', 25, 57, 190, 129, main, 17); d.rect('磁条', 25, 80, 190, 28, ink);
      d.rect('支付芯片', 45, 127, 38, 28, accent, 5); d.path('芯片线路', [63, 130, 63, 152], 'transparent', ink, 3);
      d.rect('卡号短线', 99, 142, 33, 6, soft, 3); d.rect('卡号长线', 145, 142, 46, 6, soft, 3); break;
    case 'calendar-event':
      d.rect('日历底板', 34, 48, 172, 165, soft, 15, ink, 4); d.rect('日历顶栏', 34, 48, 172, 47, main, 12);
      d.path('左装订环', [75, 29, 75, 64], 'transparent', ink, 10); d.path('右装订环', [165, 29, 165, 64], 'transparent', ink, 10);
      d.rect('日期一', 56, 118, 23, 19, main, 3); d.rect('日期二', 94, 118, 23, 19, main, 3); d.rect('日期三', 56, 160, 23, 19, main, 3);
      d.ellipse('选中日期', 153, 153, 32, 32, accent); d.path('日期勾选', [138, 151, 149, 163, 171, 140], 'transparent', ink, 6); break;
    case 'ticket-pass':
      d.curve('票券主体', [29, 65], [[29, 65, 211, 65, 211, 65], [211, 65, 211, 96, 211, 96], [179, 96, 179, 145, 211, 145], [211, 145, 211, 176, 211, 176], [211, 176, 29, 176, 29, 176], [29, 176, 29, 145, 29, 145], [61, 145, 61, 96, 29, 96]], main, ink, 4, true);
      sparkle(d, '票券徽记', 99, 120, 32, accent); d.path('撕口线一', [160, 79, 160, 96], 'transparent', soft, 4); d.path('撕口线二', [160, 111, 160, 127], 'transparent', soft, 4); d.path('撕口线三', [160, 142, 160, 163], 'transparent', soft, 4); break;
    case 'gift-box':
      d.rect('礼盒主体', 44, 102, 152, 109, main, 6); d.rect('礼盒盖', 32, 77, 176, 39, ink, 6); d.rect('礼盒丝带', 107, 77, 26, 134, accent, 0);
      d.curve('左侧蝴蝶结', [118, 77], [[40, 80, 55, 14, 83, 29], [105, 37, 111, 64, 118, 77]], soft, ink, 4, true);
      d.curve('右侧蝴蝶结', [122, 77], [[200, 80, 185, 14, 157, 29], [135, 37, 129, 64, 122, 77]], soft, ink, 4, true); break;
    case 'leaf':
      d.curve('叶片', [55, 193], [[25, 112, 59, 49, 194, 30], [202, 149, 154, 204, 55, 193]], main, ink, 4, true);
      d.curve('叶脉', [39, 213], [[83, 147, 132, 116, 176, 54]], 'transparent', ink, 6);
      d.path('左侧叶脉', [80, 155, 72, 109], 'transparent', soft, 5); d.path('上方叶脉', [119, 111, 113, 79], 'transparent', soft, 5);
      d.path('右侧叶脉', [104, 128, 155, 132], 'transparent', soft, 5); break;
    case 'flower':
      d.path('花茎', [120, 132, 120, 215], 'transparent', ink, 7);
      d.curve('左侧叶子', [118, 196], [[78, 193, 65, 168, 67, 151], [100, 156, 114, 175, 118, 196]], main, 'transparent', 1, true);
      for (let i = 0; i < 5; i++) { const a = (-90 + i * 72) * Math.PI / 180; d.ellipse(`花瓣${i + 1}`, 120 + 40 * Math.cos(a), 101 + 40 * Math.sin(a), 33, 33, accent); }
      d.ellipse('花心', 120, 101, 25, 25, ink); d.ellipse('花心高光', 113, 94, 8, 8, soft); break;
    case 'sun':
      for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; d.path(`光芒${i + 1}`, [120 + 78 * Math.cos(a), 120 + 78 * Math.sin(a), 120 + 101 * Math.cos(a), 120 + 101 * Math.sin(a)], 'transparent', ink, 8); }
      d.ellipse('太阳', 120, 120, 57, 57, accent); d.arc('太阳高光', 120, 120, 39, 39, 202, 265, soft, 6); break;
    case 'moon-stars':
      d.curve('弯月', [137, 31], [[44, 21, 16, 133, 68, 184], [108, 228, 183, 211, 207, 151], [144, 175, 89, 115, 137, 31]], accent, ink, 4, true);
      sparkle(d, '右上星光', 184, 55, 26, main); sparkle(d, '中间星光', 173, 111, 15, ink); d.ellipse('小星点', 147, 66, 5, 5, ink); break;
    case 'cloud':
      d.curve('云朵主体', [57, 183], [[-1, 171, 17, 103, 67, 113], [63, 50, 145, 25, 170, 87], [210, 74, 234, 116, 207, 144], [228, 166, 205, 186, 185, 183]], soft, ink, 5, true);
      d.curve('云层阴影', [64, 162], [[89, 171, 102, 159, 119, 160], [143, 162, 161, 170, 188, 162]], 'transparent', main, 7); d.arc('顶部高光', 115, 106, 32, 33, 208, 286, accent, 6); break;
    case 'mountain':
      d.ellipse('初升太阳', 174, 65, 34, 34, accent); d.polygon('远山', [92, 198, 165, 80, 223, 198], main);
      d.polygon('主峰', [19, 198, 100, 47, 194, 198], ink); d.polygon('积雪', [66, 109, 100, 47, 140, 110, 115, 97, 96, 114, 84, 99], soft);
      d.path('地平线', [20, 211, 218, 211], 'transparent', main, 5); break;
    case 'house':
      d.rect('烟囱', 157, 42, 29, 58, main, 3); d.rect('房屋墙面', 45, 101, 150, 109, soft, 3, ink, 4);
      d.polygon('房顶', [22, 112, 120, 28, 218, 112, 202, 128, 120, 58, 38, 128], ink); d.rect('房门', 105, 145, 40, 65, main, 5);
      d.rect('窗户', 61, 134, 28, 30, accent, 3); d.path('窗格', [75, 136, 75, 162], 'transparent', ink, 3); d.ellipse('门把手', 134, 177, 3, 3, ink); break;
    case 'coffee-cup':
      d.curve('杯子把手', [168, 102], [[239, 77, 226, 172, 171, 165]], 'transparent', ink, 12);
      d.curve('杯身', [48, 91], [[48, 91, 179, 91, 179, 91], [179, 91, 179, 151, 179, 151], [177, 213, 47, 213, 48, 151]], main, 'transparent', 1, true);
      d.ellipse('杯口', 113, 91, 65, 16, soft); d.ellipse('咖啡', 113, 92, 52, 10, ink); d.ellipse('杯碟', 115, 211, 88, 8, accent);
      d.curve('热气一', [93, 65], [[72, 48, 108, 38, 91, 20]], 'transparent', ink, 5); d.curve('热气二', [135, 64], [[114, 47, 150, 37, 133, 19]], 'transparent', ink, 5); break;
    case 'apple':
      d.curve('苹果', [119, 78], [[38, 39, 12, 115, 50, 181], [69, 216, 92, 215, 120, 204], [149, 216, 175, 214, 191, 183], [231, 114, 202, 40, 119, 78]], accent, ink, 4, true);
      d.curve('果梗', [120, 79], [[120, 56, 119, 36, 108, 24]], 'transparent', ink, 8); d.curve('绿叶', [124, 57], [[129, 18, 164, 20, 181, 26], [174, 56, 153, 66, 124, 57]], main, 'transparent', 1, true);
      d.curve('果实高光', [72, 97], [[51, 111, 52, 142, 62, 156]], 'transparent', soft, 7); break;
    case 'pencil':
      d.polygon('铅笔笔杆', [64, 169, 160, 32, 204, 64, 108, 202], main); d.polygon('铅笔木芯', [64, 169, 108, 202, 44, 216], accent);
      d.polygon('铅笔笔芯', [49, 194, 67, 209, 44, 216], ink); d.polygon('橡皮', [160, 32, 172, 17, 217, 49, 204, 64], soft, ink, 3);
      d.path('笔杆高光', [80, 168, 169, 43], 'transparent', soft, 6); d.path('橡皮箍', [155, 42, 198, 74], 'transparent', ink, 5); break;
    case 'paint-brush':
      d.curve('木质笔柄', [102, 139], [[117, 95, 172, 23, 193, 23], [217, 24, 144, 127, 125, 151]], main, ink, 3, true);
      d.polygon('金属箍', [94, 130, 135, 161, 115, 186, 75, 155], accent, ink, 3);
      d.curve('柔软笔头', [77, 156], [[104, 157, 120, 184, 96, 202], [81, 216, 57, 216, 26, 207], [56, 195, 36, 165, 77, 156]], ink, 'transparent', 1, true);
      d.curve('颜料高光', [50, 202], [[76, 201, 91, 189, 83, 176]], 'transparent', soft, 5); break;
    case 'palette':
      d.curve('调色盘', [123, 26], [[45, 25, 12, 82, 25, 150], [40, 209, 98, 223, 138, 204], [160, 193, 142, 173, 148, 158], [156, 139, 209, 167, 216, 122], [222, 72, 180, 27, 123, 26]], soft, ink, 4, true);
      d.ellipse('拇指孔', 149, 123, 17, 20, 'transparent', ink, 5); d.ellipse('颜料一', 75, 80, 16, 16, main); d.ellipse('颜料二', 126, 59, 15, 15, accent);
      d.ellipse('颜料三', 181, 82, 14, 14, ink); d.ellipse('颜料四', 57, 132, 15, 15, accent); d.ellipse('颜料五', 84, 177, 15, 15, main); break;
    case 'camera':
      d.polygon('取景器', [72, 76, 87, 42, 153, 42, 169, 76], ink); d.rect('相机主体', 26, 72, 188, 131, main, 18);
      d.rect('快门按钮', 42, 56, 30, 17, accent, 4); d.ellipse('镜头外圈', 122, 136, 49, 49, ink); d.ellipse('镜头玻璃', 122, 136, 34, 34, soft);
      d.ellipse('镜头内圈', 122, 136, 21, 21, main); d.ellipse('闪光灯', 186, 95, 8, 8, accent); d.ellipse('镜头高光', 112, 126, 8, 8, soft); break;
    case 'scissors':
      d.polygon('左刀刃', [95, 136, 164, 28, 178, 30, 125, 157], main); d.polygon('右刀刃', [144, 136, 76, 28, 62, 30, 113, 157], soft, ink, 3);
      d.ellipse('左把手', 73, 178, 33, 33, 'transparent', ink, 12); d.ellipse('右把手', 166, 178, 33, 33, 'transparent', ink, 12); d.ellipse('转轴', 120, 135, 11, 11, accent); break;
    case 'ruler':
      d.rect('直尺主体', 27, 80, 186, 80, main, 7, ink, 4); d.ellipse('悬挂孔', 47, 140, 7, 7, soft);
      for (let i = 0; i < 8; i++) d.path(`刻度${i + 1}`, [49 + i * 21, 83, 49 + i * 21, i % 2 ? 101 : 115], 'transparent', ink, 4);
      d.rotate(-30); break;
    case 'pen-nib':
      d.polygon('笔尖轮廓', [119, 26, 193, 145, 153, 194, 87, 194, 47, 145], main, ink, 4);
      d.polygon('笔尖亮面', [119, 26, 119, 194, 87, 194, 47, 145], soft); d.path('导墨槽', [120, 37, 120, 130], 'transparent', ink, 5);
      d.ellipse('气孔', 120, 136, 13, 13, ink); d.rect('笔握', 82, 188, 76, 30, accent, 5, ink, 4); break;
    case 'monitor':
      d.rect('支架', 108, 164, 24, 40, main, 3); d.rect('底座', 68, 201, 104, 13, ink, 6); d.rect('显示器外壳', 25, 35, 190, 139, ink, 12);
      d.rect('屏幕', 37, 47, 166, 106, soft, 4); d.ellipse('电源指示灯', 120, 163, 4, 4, accent);
      d.polygon('屏幕图形', [51, 136, 94, 75, 137, 130, 164, 94, 190, 136], main); d.ellipse('屏幕圆点', 159, 74, 12, 12, accent); break;
    case 'book-open':
      d.curve('书本封面', [25, 48], [[53, 40, 88, 44, 120, 63], [152, 44, 186, 40, 215, 48], [215, 48, 215, 196, 215, 196], [186, 190, 150, 193, 120, 213], [89, 193, 54, 190, 25, 196]], main, ink, 4, true);
      d.curve('左书页', [38, 36], [[63, 33, 92, 42, 120, 63], [120, 63, 120, 200, 120, 200], [88, 182, 67, 174, 38, 181]], soft, 'transparent', 1, true);
      d.curve('右书页', [202, 36], [[177, 33, 148, 42, 120, 63], [120, 63, 120, 200, 120, 200], [152, 182, 173, 174, 202, 181]], soft, 'transparent', 1, true);
      d.path('书脊', [120, 63, 120, 202], 'transparent', ink, 3); d.path('左页文字一', [54, 85, 101, 101], 'transparent', main, 4);
      d.path('左页文字二', [54, 117, 101, 133], 'transparent', main, 4); d.path('右页文字一', [139, 101, 186, 85], 'transparent', main, 4); d.path('右页文字二', [139, 133, 186, 117], 'transparent', main, 4); break;
    default: drawFinalIcon(d);
  }
}

function drawFinalIcon(d: Drawing): void {
  const { ink, main, soft, accent } = d.colors;
  switch (d.icon.id) {
    case 'check-circle': case 'plus-circle': case 'minus-circle': case 'close-circle': case 'info-circle': case 'question-circle':
      d.ellipse('圆形底板', 120, 120, 91, 91, soft); d.arc('强调圆弧', 120, 120, 91, 91, -86, 110, main, 7);
      if (d.icon.id === 'check-circle') d.path('确认勾号', [75, 122, 107, 154, 169, 88], 'transparent', ink, 14);
      if (d.icon.id === 'plus-circle') { d.rect('加号横线', 74, 113, 92, 14, ink, 6); d.rect('加号竖线', 113, 74, 14, 92, ink, 6); }
      if (d.icon.id === 'minus-circle') d.rect('减号横线', 74, 113, 92, 14, ink, 6);
      if (d.icon.id === 'close-circle') { d.path('叉号第一笔', [86, 86, 154, 154], 'transparent', ink, 13); d.path('叉号第二笔', [86, 154, 154, 86], 'transparent', ink, 13); }
      if (d.icon.id === 'info-circle') { d.ellipse('信息圆点', 120, 78, 9, 9, ink); d.rect('信息竖线', 113, 106, 14, 65, ink, 6); }
      if (d.icon.id === 'question-circle') {
        d.curve('问号曲线', [89, 91], [[88, 58, 147, 51, 155, 85], [162, 111, 121, 114, 121, 143]], 'transparent', ink, 11);
        d.ellipse('问号圆点', 121, 170, 8, 8, ink);
      }
      break;
    case 'warning-triangle':
      d.curve('三角提示牌', [109, 32], [[114, 24, 126, 24, 131, 32], [131, 32, 215, 183, 215, 183], [221, 193, 214, 204, 202, 204], [202, 204, 38, 204, 38, 204], [26, 204, 19, 193, 25, 183]], accent, ink, 4, true);
      d.rect('叹号竖线', 113, 82, 14, 65, ink, 6); d.ellipse('叹号圆点', 120, 173, 8, 8, ink); d.path('提示牌高光', [59, 177, 86, 128], 'transparent', soft, 5); break;
    case 'star': {
      const points: number[] = []; for (let i = 0; i < 10; i++) { const a = (-90 + i * 36) * Math.PI / 180, r = i % 2 ? 44 : 99; points.push(120 + r * Math.cos(a), 122 + r * Math.sin(a)); }
      d.polygon('五角星', points, accent, ink, 4); d.polygon('星芒亮面', [120, 23, 120, 122, 78, 108, 26, 91, 94, 86], soft);
      d.path('星芒轮廓细节', [120, 122, 178, 202], 'transparent', main, 4); break;
    }
    case 'heart':
      d.curve('爱心', [120, 206], [[72, 178, 23, 136, 27, 88], [32, 30, 94, 22, 120, 69], [146, 22, 208, 30, 213, 88], [217, 136, 168, 178, 120, 206]], main, ink, 4, true);
      d.curve('爱心高光', [57, 112], [[48, 84, 65, 57, 87, 66]], 'transparent', soft, 8); break;
    case 'map-pin':
      d.ellipse('位置投影', 120, 216, 55, 9, soft);
      d.curve('定位标记', [120, 214], [[91, 177, 43, 133, 49, 87], [55, 3, 185, 3, 191, 87], [197, 133, 149, 177, 120, 214]], main, ink, 4, true);
      d.ellipse('定位中心', 120, 95, 33, 33, soft); d.ellipse('定位内点', 120, 95, 13, 13, accent); break;
    case 'compass':
      d.ellipse('指南针挂环', 120, 25, 14, 14, 'transparent', ink, 6); d.ellipse('指南针外壳', 120, 129, 91, 91, main, ink, 4);
      d.ellipse('指南针盘面', 120, 129, 77, 77, soft); d.polygon('北向指针', [120, 129, 99, 108, 164, 64], ink); d.polygon('南向指针', [120, 129, 142, 150, 76, 194], accent);
      d.ellipse('指针转轴', 120, 129, 8, 8, main); d.path('左刻度', [49, 129, 59, 129], 'transparent', ink, 4); d.path('右刻度', [181, 129, 191, 129], 'transparent', ink, 4); break;
    case 'globe':
      d.ellipse('地球底色', 120, 120, 93, 93, soft, ink, 5); d.ellipse('经线', 120, 120, 37, 92, 'transparent', main, 5);
      d.ellipse('纬线', 120, 120, 92, 35, 'transparent', main, 5); d.path('赤道', [29, 120, 211, 120], 'transparent', ink, 4);
      d.path('中央经线', [120, 29, 120, 211], 'transparent', ink, 4); break;
    case 'airplane':
      d.curve('飞机机身', [106, 48], [[106, 9, 134, 9, 134, 48], [134, 48, 134, 170, 134, 170], [134, 170, 160, 201, 160, 201], [160, 201, 157, 214, 157, 214], [157, 214, 120, 201, 120, 201], [120, 201, 83, 214, 83, 214], [83, 214, 80, 201, 80, 201], [80, 201, 106, 170, 106, 170]], main, ink, 3, true);
      d.polygon('左侧机翼', [106, 77, 22, 136, 22, 157, 106, 131], ink); d.polygon('右侧机翼', [134, 77, 218, 136, 218, 157, 134, 131], ink);
      d.path('驾驶舱高光', [120, 45, 120, 66], 'transparent', soft, 6); break;
    case 'bicycle':
      d.ellipse('后轮', 61, 165, 39, 39, 'transparent', ink, 8); d.ellipse('前轮', 181, 165, 39, 39, 'transparent', ink, 8);
      d.path('车架三角', [61, 165, 96, 102, 132, 165, 61, 165], 'transparent', main, 8); d.path('车架前管', [96, 102, 159, 102, 132, 165], 'transparent', main, 8);
      d.path('前叉', [151, 73, 181, 165], 'transparent', main, 8); d.path('车把', [149, 72, 179, 72, 190, 88], 'transparent', ink, 8);
      d.path('车座立管', [96, 102, 89, 79], 'transparent', ink, 7); d.rect('车座', 72, 72, 42, 11, accent, 5);
      d.ellipse('脚踏转轴', 132, 165, 11, 11, accent); d.path('脚踏', [132, 165, 145, 181, 158, 181], 'transparent', ink, 5); break;
    case 'running-shoe':
      d.curve('跑鞋鞋面', [32, 85], [[32, 85, 79, 70, 79, 70], [94, 114, 121, 132, 164, 140], [197, 144, 216, 150, 216, 179], [216, 179, 25, 179, 25, 179], [25, 179, 25, 127, 32, 85]], main, ink, 3, true);
      d.rect('减震鞋底', 24, 179, 192, 27, soft, 7, ink, 3); d.polygon('后跟护片', [35, 87, 61, 79, 71, 134, 28, 142], ink);
      d.path('鞋带一', [98, 115, 121, 110], 'transparent', soft, 6); d.path('鞋带二', [115, 131, 139, 127], 'transparent', soft, 6);
      d.path('鞋带三', [137, 142, 158, 141], 'transparent', soft, 6); d.polygon('鞋侧标记', [69, 153, 94, 151, 125, 137, 105, 165, 68, 167], accent); break;
    case 'backpack':
      d.curve('背包提手', [94, 57], [[87, 12, 153, 12, 146, 57]], 'transparent', ink, 9); d.rect('左肩带', 36, 80, 24, 112, ink, 10); d.rect('右肩带', 180, 80, 24, 112, ink, 10);
      d.rect('背包主体', 49, 48, 142, 165, main, 36); d.rect('背包前袋', 68, 130, 104, 66, soft, 14); d.path('前袋拉链', [83, 149, 157, 149], 'transparent', ink, 4);
      d.path('主袋拉链', [76, 109, 164, 109], 'transparent', ink, 4); d.rect('背包标牌', 104, 70, 32, 20, accent, 3); d.path('拉链挂绳', [155, 150, 155, 163], 'transparent', accent, 5); break;
    case 'tent':
      d.polygon('帐篷侧面', [113, 41, 163, 56, 221, 204, 176, 204], main); d.polygon('帐篷正面', [113, 41, 176, 204, 21, 204], accent, ink, 3);
      d.polygon('帐篷入口', [112, 93, 149, 204, 70, 204], ink); d.polygon('卷起门帘', [112, 93, 119, 195, 149, 204], soft);
      d.path('帐篷地钉左', [22, 192, 22, 217], 'transparent', ink, 6); d.path('帐篷地钉右', [217, 192, 217, 217], 'transparent', ink, 6); d.path('地面', [16, 217, 224, 217], 'transparent', main, 4); break;
    case 'trophy':
      d.curve('奖杯左把手', [69, 59], [[8, 39, 16, 120, 74, 129]], 'transparent', ink, 10); d.curve('奖杯右把手', [171, 59], [[232, 39, 224, 120, 166, 129]], 'transparent', ink, 10);
      d.curve('奖杯杯身', [61, 37], [[61, 37, 179, 37, 179, 37], [177, 106, 161, 149, 120, 153], [79, 149, 63, 106, 61, 37]], main, ink, 3, true);
      d.rect('奖杯支柱', 110, 150, 20, 41, ink, 4); d.rect('奖杯底座', 77, 189, 86, 25, ink, 5); sparkle(d, '荣誉徽记', 120, 89, 27, accent);
      d.path('杯口高光', [77, 48, 163, 48], 'transparent', soft, 5); break;
    case 'search':
      d.path('放大镜把手', [160, 161, 212, 213], 'transparent', ink, 23); d.ellipse('镜片', 100, 101, 73, 73, soft, main, 14);
      d.arc('镜片高光', 100, 101, 50, 50, 192, 268, accent, 7); d.path('握柄高光', [180, 174, 206, 200], 'transparent', main, 5); break;
    case 'folder':
      d.polygon('文件夹后板', [26, 54, 99, 54, 120, 76, 207, 76, 207, 196, 26, 196], ink); d.rect('文件页', 47, 77, 141, 110, soft, 5);
      d.polygon('文件夹前板', [23, 108, 218, 108, 201, 207, 39, 207], main); d.path('文件夹标签', [65, 153, 112, 153], 'transparent', accent, 9); break;
    case 'document':
      d.polygon('文档纸张', [49, 25, 142, 25, 191, 74, 191, 216, 49, 216], soft, ink, 4); d.polygon('文档折角', [142, 25, 142, 74, 191, 74], main);
      d.rect('标题条', 73, 99, 94, 12, ink, 4); d.path('正文第一行', [73, 135, 166, 135], 'transparent', main, 6);
      d.path('正文第二行', [73, 159, 166, 159], 'transparent', main, 6); d.path('正文第三行', [73, 183, 137, 183], 'transparent', main, 6); break;
    case 'chart-bars':
      d.path('图表坐标轴', [31, 29, 31, 207, 213, 207], 'transparent', ink, 6); d.rect('第一根柱', 54, 134, 35, 70, main, 5);
      d.rect('第二根柱', 111, 95, 35, 109, accent, 5); d.rect('第三根柱', 168, 47, 35, 157, ink, 5);
      d.path('增长趋势', [64, 100, 125, 63, 173, 28], 'transparent', main, 5); break;
    case 'chart-line':
      d.polygon('趋势填充', [47, 159, 92, 110, 132, 133, 198, 56, 198, 204, 47, 204], soft); d.path('图表坐标轴', [30, 29, 30, 208, 214, 208], 'transparent', ink, 6);
      d.path('趋势折线', [47, 159, 92, 110, 132, 133, 198, 56], 'transparent', main, 8);
      d.ellipse('数据点一', 47, 159, 7, 7, ink); d.ellipse('数据点二', 92, 110, 7, 7, ink); d.ellipse('数据点三', 132, 133, 7, 7, ink); d.ellipse('数据点四', 198, 56, 9, 9, accent); break;
    case 'database':
      d.curve('数据库主体', [40, 58], [[40, 58, 200, 58, 200, 58], [200, 58, 200, 185, 200, 185], [200, 224, 40, 224, 40, 185]], main, ink, 4, true);
      d.ellipse('数据库顶面', 120, 58, 80, 29, soft, ink, 4); d.arc('第一层分隔', 120, 103, 80, 27, 0, 180, ink, 4); d.arc('第二层分隔', 120, 147, 80, 27, 0, 180, ink, 4);
      d.path('存储指示灯一', [64, 102, 80, 108], 'transparent', accent, 6); d.path('存储指示灯二', [64, 146, 80, 151], 'transparent', accent, 6); d.path('存储指示灯三', [64, 186, 80, 192], 'transparent', accent, 6); break;
    case 'shield-check':
      d.curve('盾牌', [120, 23], [[144, 45, 176, 50, 200, 53], [201, 134, 184, 181, 120, 217], [56, 181, 39, 134, 40, 53], [64, 50, 96, 45, 120, 23]], main, ink, 4, true);
      d.curve('盾牌亮面', [120, 40], [[98, 56, 77, 61, 57, 66], [58, 128, 70, 165, 120, 197]], soft, 'transparent', 1, true);
      d.path('安全勾选', [80, 119, 109, 148, 166, 87], 'transparent', ink, 12); break;
    case 'gear': {
      const points: number[] = [];
      for (let tooth = 0; tooth < 9; tooth++) for (const [offset, radius] of [[-18, 77], [-12, 77], [-10, 100], [10, 100], [12, 77], [18, 77]]) {
        const a = (tooth * 40 + offset) * Math.PI / 180; points.push(120 + radius * Math.cos(a), 120 + radius * Math.sin(a));
      }
      d.polygon('齿轮轮廓', points, main, ink, 4); d.ellipse('齿轮中心', 120, 120, 43, 43, soft, ink, 5); d.ellipse('中心轴孔', 120, 120, 16, 16, accent); break;
    }
    case 'lightbulb':
      d.curve('灯泡玻璃', [88, 162], [[86, 148, 53, 134, 53, 94], [53, 14, 187, 14, 187, 94], [187, 134, 154, 148, 152, 162]], soft, ink, 4, true);
      d.path('灯丝', [105, 161, 99, 114, 120, 130, 141, 114, 135, 161], 'transparent', accent, 6); d.rect('灯头', 86, 159, 68, 32, main, 5);
      d.path('灯头螺纹', [93, 171, 147, 171], 'transparent', ink, 4); d.path('灯头下缘', [93, 186, 147, 186], 'transparent', ink, 4); d.rect('灯头触点', 101, 191, 38, 18, ink, 6);
      d.path('左侧光线', [33, 78, 20, 71], 'transparent', accent, 6); d.path('右侧光线', [207, 78, 220, 71], 'transparent', accent, 6); d.path('上方光线', [120, 22, 120, 11], 'transparent', accent, 6); break;
    default: throw new Error(`未知矢量图标：${d.icon.id}`);
  }
}

function createVectorIconLegacy(id: string, targetVersion: PosterSchemaVersion = 3): PosterDraftScene {
  const icon = VECTOR_ICONS.find(value => value.id === id); if (!icon) throw new Error(`未知矢量图标：${id}`);
  const drawing = new Drawing(icon, targetVersion); drawIcon(drawing); return drawing.finish();
}

export function createVectorIcon(id: string, targetVersion: PosterSchemaVersion): PosterDraftScene;
export function createVectorIcon(id: string, targetVersion?: 4): PosterDraftSceneV4;
export function createVectorIcon(id: string, targetVersion: AnyPosterSchemaVersion): AnyPosterDraftScene;
export function createVectorIcon(id: string, targetVersion: AnyPosterSchemaVersion = 4): AnyPosterDraftScene {
  return targetVersion === 4 ? migratePosterSceneToV4(createVectorIconLegacy(id, 3)) : createVectorIconLegacy(id, targetVersion);
}
