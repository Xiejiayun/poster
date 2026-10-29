import { migratePosterSceneToV4 } from './migrations.js';
import type { PosterDraftScene as AnyPosterDraftScene, PosterSchemaVersion as AnyPosterSchemaVersion, PosterDraftSceneV4 } from './model.js';
import { createPosterPage, builtinFontsForVersion, elementBase, fullCrop, initialPosterScene, newPosterId, type PosterSchemaVersion, type PosterDraftScene, type PosterElement, type TextElement, type ShapeElement } from './model-v3.js';
import { assertPosterScene } from './validation.js';
import { PHOTOGRAPHY_TEMPLATES, instantiatePhotographyTemplate } from './photography-templates.js';
import { CURATED_TEMPLATES, instantiateCuratedTemplate } from './curated-templates.js';
import { POSTER_TEMPLATE_SETS, instantiateTemplateSet } from './template-sets.js';
import { PREMIUM_TEMPLATES, instantiatePremiumTemplate } from './premium-templates.js';
import { PREMIUM_TEMPLATE_SETS, instantiatePremiumTemplateSet } from './premium-template-sets.js';
export { PREMIUM_TEMPLATES } from './premium-templates.js';
export { PREMIUM_TEMPLATE_SETS } from './premium-template-sets.js';
export { POSTER_TEMPLATE_SETS } from './template-sets.js';

export const POSTER_TEMPLATES = [
  ...PREMIUM_TEMPLATES,
  ...PREMIUM_TEMPLATE_SETS,
  ...POSTER_TEMPLATE_SETS,
  ...PHOTOGRAPHY_TEMPLATES,
  ...CURATED_TEMPLATES,
  { id: 'autumn-market', version: '1', name: '秋日创意市集', category: '活动海报', description: '暖调秋日活动海报 · 可编辑文字、主视觉与装饰', width: 1080, height: 1440, background: '#F7EACB', accent: '#A53424' },
  { id: 'summer-festival', version: '1', name: '夏日音乐现场', category: '活动海报', description: '撞色音乐活动 · 独立文字与几何装饰', width: 1080, height: 1440, background: '#E8FF6A', accent: '#5638D5' },
  { id: 'studio-social', version: '1', name: '灵感设计工作室', category: '社交媒体', description: '方形作品发布 · 极简设计与原创图形', width: 1080, height: 1080, background: '#F2F0EB', accent: '#254AE5' },
  { id: 'wellness-story', version: '1', name: '给生活留白', category: '社交媒体', description: '全屏故事 · 自然色彩与舒展空间', width: 1080, height: 1920, background: '#E8EDE1', accent: '#31584B' },
  { id: 'product-launch', version: '1', name: '新品发布', category: '营销推广', description: '产品主视觉 · 标题、卖点和图片框可编辑', width: 1080, height: 1440, background: '#F9E3D7', accent: '#B34035' },
  { id: 'presentation-cover', version: '1', name: '让想法发生', category: '演示文稿', description: '宽屏演示封面 · 主题、说明与署名占位', width: 1920, height: 1080, background: '#21242D', accent: '#C9D6FF' },
  { id: 'cafe-menu', version: '1', name: '今日咖啡菜单', category: '商业物料', description: '咖啡店菜单 · 品项与价格明确待填写', width: 1080, height: 1440, background: '#FFF5DF', accent: '#433A2D' },
  { id: 'editorial-resume', version: '1', name: '简约个人简历', category: '文档', description: '个人简历 · 联系方式、经历与技能待填写', width: 1080, height: 1440, background: '#FFFFFF', accent: '#23514C' },
  { id: 'thank-you', version: '1', name: '感谢与你相遇', category: '卡片', description: '方形感谢卡 · 柔和花朵与个性化寄语', width: 1080, height: 1080, background: '#EFDFF1', accent: '#74458B' },
  { id: 'weekend-sale', version: '1', name: '周末好物限时购', category: '营销推广', description: '零售促销 · 醒目价格、商品照片与优惠规则待填写', width: 1080, height: 1440, background: '#FAF3E4', accent: '#DC4432' },
  { id: 'team-hiring', version: '1', name: '寻找新的伙伴', category: '招聘海报', description: '公司招聘 · 招聘岗位、福利和联系信息独立编辑', width: 1080, height: 1440, background: '#EAF0FF', accent: '#254AE5' },
  { id: 'creative-course', version: '1', name: '创意课堂开课了', category: '教育培训', description: '课程招生 · 课程主题、讲师、时间和报名信息待填写', width: 1080, height: 1440, background: '#FFF2CE', accent: '#294B45' },
  { id: 'lantern-festival', version: '1', name: '灯火里的团圆', category: '节日海报', description: '元宵灯会 · 原创可编辑灯笼、节日祝福与活动地点', width: 1080, height: 1440, background: '#812F2C', accent: '#F6DEA1' },
  { id: 'new-year', version: '1', name: '新年新的开始', category: '节日海报', description: '新年祝福 · 几何礼物装饰、年份和品牌署名待填写', width: 1080, height: 1440, background: '#F3DFBF', accent: '#BA3E32' },
  { id: 'restaurant-special', version: '1', name: '每一口都值得', category: '餐饮美食', description: '餐厅推荐 · 美食照片、菜名、价格及营业信息待填写', width: 1080, height: 1440, background: '#273F36', accent: '#F6E6B4' },
  { id: 'gallery-exhibition', version: '1', name: '看见另一种可能', category: '活动海报', description: '艺术展览 · 现代主义几何构图、展览标题与场地信息', width: 1080, height: 1440, background: '#F0ECE2', accent: '#252525' },
  { id: 'wedding-invitation', version: '1', name: '我们的美好时刻', category: '卡片', description: '婚礼邀请 · 雅致拱门、双方姓名、日期和场地待填写', width: 1080, height: 1440, background: '#F6F1E8', accent: '#627561' },
  { id: 'travel-escape', version: '1', name: '去远方走走', category: '旅行户外', description: '旅行招募 · 山景几何插画、目的地、日期和行程待填写', width: 1080, height: 1440, background: '#DBECED', accent: '#284F63' },
  { id: 'fitness-club', version: '1', name: '动起来就是现在', category: '运动健康', description: '健身课程 · 高对比运动版式、课程与报名信息待填写', width: 1080, height: 1440, background: '#202623', accent: '#DBF475' },
  { id: 'community-care', version: '1', name: '让善意继续发生', category: '公益海报', description: '公益招募 · 志愿活动、参与方式与联系方式待填写', width: 1080, height: 1440, background: '#F7E4D9', accent: '#A95040' },
] as const;
function instantiateTemplateLegacy(templateId = 'autumn-market', options: { idFactory?: (prefix: string) => string; targetVersion?: PosterSchemaVersion } | PosterSchemaVersion = {}): PosterDraftScene {
  if (typeof options === 'number') options = { targetVersion: options };
  const targetVersion = options.targetVersion ?? 3;
  if (PREMIUM_TEMPLATES.some(template => template.id === templateId)) return instantiatePremiumTemplate(templateId, options.idFactory ?? newPosterId, targetVersion);
  if (PREMIUM_TEMPLATE_SETS.some(template => template.id === templateId)) return instantiatePremiumTemplateSet(templateId, options.idFactory ?? newPosterId, targetVersion);
  if (POSTER_TEMPLATE_SETS.some(template => template.id === templateId)) return instantiateTemplateSet(templateId, options.idFactory ?? newPosterId, targetVersion);
  if (PHOTOGRAPHY_TEMPLATES.some(template => template.id === templateId)) return instantiatePhotographyTemplate(templateId, options.idFactory ?? newPosterId, targetVersion);
  if (CURATED_TEMPLATES.some(template => template.id === templateId)) return instantiateCuratedTemplate(templateId, options.idFactory ?? newPosterId, targetVersion);
  if (templateId !== 'autumn-market') return instantiateLibraryTemplate(templateId, options.idFactory ?? newPosterId, targetVersion);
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

/** Library layouts use independent editable primitives; every factual field is a marked placeholder. */
function instantiateLibraryTemplate(templateId: string, makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion): PosterDraftScene {
  const template = POSTER_TEMPLATES.find(value => value.id === templateId);
  if (!template) throw new Error('未知海报模板');
  const scene = initialPosterScene(targetVersion), pageId = makeId('page');
  scene.pageSize = { width: template.width, height: template.height };
  scene.pageOrder = [pageId]; scene.pages = { [pageId]: createPosterPage(targetVersion, { name: template.name, background: template.background, size: scene.pageSize }) };
  scene.fonts = Object.fromEntries(Object.entries(builtinFontsForVersion(targetVersion)).map(([id, value]) => [id, { ...value }]));
  const sx = template.width / 1000, sy = template.height / 1000, accent = template.accent;
  const append = (prefix: string, element: PosterElement) => { const id = makeId(prefix); scene.elements[id] = element; scene.pages[pageId]!.childIds.push(id); return id; };
  const shape = (name: string, x: number, y: number, w: number, h: number, fill: string, kind: ShapeElement['kind'] = 'rect', radius = 0) => append('shape', {
    ...elementBase(name, w * sx, h * sy, x * sx, y * sy), type: 'shape', kind, fill, stroke: 'transparent', strokeWidth: 0, cornerRadius: radius * sx,
  });
  const text = (name: string, content: string, x: number, y: number, w: number, h: number, size: number, fill: string = accent, bold = false, slot?: string) => append(slot ?? 'text', {
    ...elementBase(name, w * sx, h * sy, x * sx, y * sy), type: 'text', text: content, fontId: bold ? 'noto-bold' : 'noto-regular',
    fontSize: size * sx, fill, lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top',
    ...(slot ? { slot: { key: slot, state: 'placeholder' as const, label: name } } : {}),
  });
  const photo = (x: number, y: number, w: number, h: number, label: string) => append('hero', {
    ...elementBase(label, w * sx, h * sy, x * sx, y * sy), type: 'image', assetId: null, fit: 'cover', crop: fullCrop(), slot: { key: 'hero', label, state: 'placeholder' },
  });
  switch (templateId) {
    case 'summer-festival':
      text('活动类型', 'LIVE / MUSIC / SUMMER', 66, 52, 865, 45, 25);
      shape('紫色舞台', 530, 243, 410, 470, accent, 'rect', 205);
      shape('粉色舞台', 660, 383, 220, 174, '#FFA6CF', 'ellipse');
      shape('舞台中心', 725, 435, 90, 72, '#E8FF6A', 'ellipse');
      text('活动标题', '夏日\n音乐现场', 64, 157, 820, 245, 102, accent, true, 'title');
      text('活动主题', '让每一个瞬间\n都有自己的节奏', 68, 546, 500, 108, 35, accent, false, 'subtitle');
      shape('日期底板', 65, 765, 870, 114, accent, 'rect', 14);
      text('活动日期', '日期待填写', 94, 789, 780, 60, 44, '#E8FF6A', true, 'date');
      text('活动地点', '地点待填写', 68, 911, 750, 52, 26, accent, false, 'venue');
      break;
    case 'studio-social':
      text('工作室名称', '工作室名称待填写', 66, 62, 840, 60, 30, '#24272A', false, 'brand');
      shape('蓝色方块', 573, 276, 340, 340, accent);
      shape('奶白圆形', 673, 376, 140, 140, '#F2F0EB', 'ellipse');
      shape('橙色圆形', 413, 530, 168, 168, '#E78756', 'ellipse');
      text('作品标题', '把灵感\n变成作品', 66, 217, 850, 280, 88, '#24272A', true, 'title');
      shape('底部细线', 66, 824, 868, 2, '#24272A');
      text('作品说明', '作品说明待填写', 66, 857, 680, 74, 29, '#24272A', false, 'description');
      text('页码装饰', '01', 840, 852, 90, 70, 42, accent, true);
      break;
    case 'wellness-story':
      text('英文眉题', 'A LITTLE SPACE FOR YOU', 76, 75, 845, 40, 27);
      shape('自然拱形', 145, 336, 710, 410, '#AABC9D', 'rect', 355);
      shape('阳光', 520, 369, 220, 124, '#F6D8A5', 'ellipse');
      shape('叶片一', 206, 513, 170, 183, accent, 'ellipse');
      shape('叶片二', 376, 550, 145, 140, '#E8EDE1', 'ellipse');
      text('故事标题', '给生活\n留一点白', 76, 171, 855, 150, 81, accent, true, 'title');
      text('故事寄语', '这里填写你的生活寄语', 77, 817, 845, 70, 32, accent, false, 'message');
      text('作者署名', '署名待填写', 77, 923, 780, 40, 25, accent, false, 'author');
      break;
    case 'product-launch':
      text('品牌名称', '品牌名称待填写', 70, 51, 860, 48, 25, accent, false, 'brand');
      text('发布标题', '值得期待\n全新登场', 70, 135, 860, 209, 89, accent, true, 'title');
      shape('图片底板', 70, 380, 860, 363, '#ECC4B1', 'rect', 24);
      shape('产品背板', 543, 411, 270, 270, '#FFF5EE', 'ellipse');
      photo(107, 405, 786, 315, '上传产品图片');
      text('产品卖点', '在这里填写产品名称与特点', 72, 782, 853, 70, 32, accent, false, 'description');
      shape('行动按钮', 70, 882, 390, 65, accent, 'rect', 12);
      text('行动文案', '了解更多', 117, 894, 303, 45, 28, '#FFF5EE', false, 'action');
      break;
    case 'presentation-cover':
      shape('右侧圆形', 651, 211, 293, 520, accent, 'ellipse');
      shape('圆形留白', 719, 332, 157, 278, '#21242D', 'ellipse');
      shape('左侧强调', 68, 197, 61, 10, '#E4EE92');
      text('项目名称', '项目名称待填写', 68, 76, 780, 78, 17, accent, false, 'project');
      text('演示标题', '让想法\n真正发生', 67, 284, 615, 378, 66, '#FFFFFF', true, 'title');
      text('演示副标题', '演示主题与说明待填写', 71, 715, 760, 97, 20, accent, false, 'subtitle');
      text('作者与日期', '作者 · 日期待填写', 71, 887, 760, 61, 15, accent, false, 'author');
      break;
    case 'cafe-menu':
      text('店铺名称', '店铺名称待填写', 74, 49, 850, 50, 27, accent, false, 'brand');
      text('菜单标题', '今日咖啡', 72, 134, 850, 100, 92, accent, true, 'title');
      text('英文标题', 'A GOOD DAY STARTS HERE', 78, 254, 835, 47, 23);
      shape('杯把', 773, 125, 103, 82, accent, 'ellipse');
      shape('杯把留白', 792, 140, 63, 51, '#FFF5DF', 'ellipse');
      shape('咖啡杯', 660, 111, 144, 124, accent, 'rect', 24);
      shape('杯口', 672, 104, 120, 24, '#A58162', 'ellipse');
      for (let row = 0; row < 4; row++) {
        const y = 372 + row * 120;
        text(`品项 ${row + 1}`, '品项名称待填写', 77, y, 590, 53, 35, accent, false, `item-${row + 1}`);
        text(`价格 ${row + 1}`, '价格待填', 714, y + 3, 215, 48, 25, accent, false, `price-${row + 1}`);
        shape(`分隔线 ${row + 1}`, 77, y + 73, 844, 1, '#B6A991');
      }
      text('店铺地址', '营业时间与地址待填写', 77, 914, 845, 50, 23, accent, false, 'address');
      break;
    case 'editorial-resume':
      shape('简历侧栏', 0, 0, 300, 1000, '#EAF0ED');
      shape('头像底板', 55, 75, 190, 143, '#C1D1CA', 'ellipse');
      photo(67, 84, 166, 125, '上传个人照片');
      text('姓名', '姓名待填写', 349, 79, 580, 88, 60, accent, true, 'name');
      text('职业方向', '职业方向待填写', 352, 184, 575, 50, 28, accent, false, 'role');
      shape('姓名分隔线', 352, 263, 577, 2, accent);
      text('联系标题', '联系方式', 40, 326, 220, 42, 26, accent, true);
      text('联系信息', '邮箱待填写\n电话待填写', 40, 389, 230, 120, 21, accent, false, 'contact');
      text('技能标题', '个人技能', 40, 570, 220, 42, 26, accent, true);
      text('技能内容', '技能待填写', 40, 635, 230, 115, 22, accent, false, 'skills');
      text('介绍标题', '关于我', 350, 313, 575, 45, 31, accent, true);
      text('个人介绍', '在这里介绍你的背景、\n目标与擅长的领域。', 350, 380, 575, 132, 26, '#46524C', false, 'summary');
      text('经历标题', '工作与项目经历', 350, 584, 575, 47, 31, accent, true);
      text('经历内容', '经历名称待填写\n\n时间与职责待填写\n\n成果待填写', 350, 654, 575, 269, 25, '#46524C', false, 'experience');
      break;
    case 'thank-you':
      for (const [x, y] of [[83, 76], [737, 711]]) {
        const fills = ['#BF9BCF', '#D7BCE0', '#CDA9DA', '#B78BC9'];
        for (let i = 0; i < 4; i++) shape(`花瓣 ${x}-${i}`, x! + (i % 2) * 68, y! + Math.floor(i / 2) * 68, 108, 108, fills[i]!, 'ellipse');
        shape('花心', x! + 55, y! + 55, 64, 64, '#F4E19B', 'ellipse');
      }
      text('英文标题', 'THANK YOU', 88, 353, 833, 83, 61, accent, true);
      text('感谢标题', '感谢与你相遇', 92, 460, 816, 80, 58, accent, true, 'title');
      text('感谢寄语', '在这里写下你想说的话', 93, 590, 811, 85, 29, accent, false, 'message');
      text('感谢署名', '署名待填写', 94, 794, 570, 69, 26, accent, false, 'author');
      break;
    case 'weekend-sale':
      shape('促销顶带', 0, 0, 1000, 89, accent);
      text('促销眉题', 'THE WEEKEND EDIT', 65, 25, 870, 47, 27, '#FAF3E4', true);
      text('促销标题', '周末好物\n限时相遇', 61, 122, 875, 219, 92, accent, true, 'title');
      shape('商品衬底', 64, 381, 872, 337, '#E9D8BC', 'rect', 24);
      photo(87, 398, 826, 303, '上传促销商品图片');
      shape('价格底板', 509, 653, 427, 137, accent, 'rect', 20);
      text('促销价格', '价格待填写', 543, 690, 361, 68, 47, '#FFFFFF', true, 'price');
      text('商品名称', '商品名称待填写', 67, 762, 407, 88, 31, accent, true, 'product');
      text('优惠规则', '优惠规则与活动时间待填写', 67, 870, 865, 51, 26, accent, false, 'terms');
      text('店铺信息', '店铺与联系信息待填写', 67, 932, 865, 44, 22, '#645B4C', false, 'contact');
      break;
    case 'team-hiring':
      text('企业名称', '企业名称待填写', 72, 55, 850, 54, 28, accent, false, 'brand');
      shape('招聘装饰方块', 708, 129, 224, 168, '#B9CDFB', 'rect', 20);
      shape('招聘装饰圆', 768, 174, 104, 78, accent, 'ellipse');
      text('招聘标题', '寻找\n新的伙伴', 67, 137, 870, 230, 97, accent, true, 'title');
      text('招聘寄语', '一起把好想法变成现实', 72, 408, 848, 64, 33, accent, false, 'subtitle');
      for (let row = 0; row < 3; row++) {
        const y = 514 + row * 104;
        shape(`岗位卡片 ${row + 1}`, 71, y, 858, 83, '#FFFFFF', 'rect', 12);
        text(`岗位编号 ${row + 1}`, `0${row + 1}`, 93, y + 19, 100, 47, 31, accent, true);
        text(`招聘岗位 ${row + 1}`, '岗位名称待填写', 217, y + 20, 665, 46, 29, accent, false, `role-${row + 1}`);
      }
      text('申请方式', '投递方式与截止日期待填写', 74, 879, 850, 54, 27, accent, false, 'application');
      text('招聘说明', '工作地点与福利待填写', 74, 943, 850, 39, 21, accent, false, 'details');
      break;
    case 'creative-course':
      shape('课程左栏', 0, 0, 36, 1000, accent);
      text('课程眉题', 'LEARN / MAKE / CREATE', 82, 54, 830, 47, 25);
      text('课程标题', '创意课堂\n开课了', 76, 138, 855, 216, 94, accent, true, 'title');
      shape('书本底板', 83, 413, 514, 251, '#EAA66C', 'rect', 16);
      shape('左页', 111, 434, 215, 207, '#FFF8E8', 'rect', 9);
      shape('右页', 338, 434, 231, 207, '#F8E4BF', 'rect', 9);
      for (let line = 0; line < 4; line++) shape(`书页横线 ${line + 1}`, 138, 467 + line * 38, 158, 5, '#C29E6F');
      shape('创意圆形', 686, 407, 207, 155, '#D77A52', 'ellipse');
      shape('创意三角', 652, 548, 238, 132, accent, 'triangle');
      text('课程主题', '课程主题待填写', 85, 711, 822, 69, 39, accent, true, 'course');
      text('讲师与时间', '讲师与上课时间待填写', 85, 802, 822, 57, 28, accent, false, 'schedule');
      shape('报名底带', 80, 887, 842, 75, accent, 'rect', 10);
      text('报名方式', '报名方式待填写', 109, 906, 779, 46, 28, '#FFF2CE', false, 'registration');
      break;
    case 'lantern-festival':
      text('节日眉题', 'LIGHTS / REUNION / JOY', 76, 51, 850, 44, 24);
      shape('灯笼细线一', 751, 107, 4, 190, accent);
      shape('灯笼细线二', 869, 107, 4, 392, accent);
      shape('灯笼一', 654, 246, 200, 173, '#D9523A', 'ellipse');
      shape('灯笼二', 794, 447, 155, 140, '#D9523A', 'ellipse');
      shape('灯笼一内纹', 716, 246, 76, 173, '#E77545', 'ellipse');
      shape('灯笼二内纹', 842, 447, 58, 140, '#E77545', 'ellipse');
      shape('灯笼一提梁', 722, 237, 65, 12, accent);
      shape('灯笼二提梁', 845, 438, 52, 12, accent);
      shape('灯笼一流苏', 749, 419, 12, 77, accent);
      shape('灯笼二流苏', 867, 587, 10, 57, accent);
      text('节日标题', '灯火里的\n团圆', 71, 174, 815, 232, 95, accent, true, 'title');
      text('节日祝福', '愿灯火温暖每一次相聚', 76, 580, 627, 109, 33, accent, false, 'message');
      shape('信息分隔线', 76, 771, 848, 2, accent);
      text('活动时间', '活动日期待填写', 76, 811, 845, 66, 37, accent, true, 'date');
      text('活动地点', '活动地点待填写', 76, 917, 845, 52, 27, accent, false, 'venue');
      break;
    case 'new-year':
      text('新年眉题', 'A FRESH START', 69, 55, 858, 50, 28);
      text('新年标题', '新年\n新的开始', 65, 133, 861, 230, 100, accent, true, 'title');
      shape('礼物一', 74, 530, 365, 229, accent, 'rect', 15);
      shape('礼物一缎带', 227, 530, 53, 229, '#F3DFBF');
      shape('礼物一盒盖', 56, 505, 401, 48, '#D36847', 'rect', 9);
      shape('礼物二', 514, 618, 394, 141, '#DDA858', 'rect', 13);
      shape('礼物二缎带', 683, 618, 47, 141, accent);
      shape('礼物二盒盖', 499, 593, 424, 44, '#C99240', 'rect', 8);
      shape('礼物蝴蝶结一', 135, 435, 139, 80, accent, 'ellipse');
      shape('礼物蝴蝶结二', 254, 435, 139, 80, '#D36847', 'ellipse');
      shape('新年星星', 719, 366, 132, 99, accent, 'star');
      text('新年年份', '年份待填写', 535, 500, 370, 72, 41, accent, true, 'year');
      text('新年祝福', '把美好带入每一个新日常', 72, 817, 859, 76, 34, accent, false, 'message');
      text('新年署名', '品牌或署名待填写', 74, 936, 854, 43, 23, accent, false, 'author');
      break;
    case 'restaurant-special':
      text('餐厅名称', '餐厅名称待填写', 69, 48, 856, 46, 26, accent, false, 'brand');
      text('餐厅标题', '每一口\n都值得', 63, 133, 872, 218, 96, accent, true, 'title');
      shape('餐盘外圈', 92, 392, 816, 355, '#75917A', 'rect', 38);
      photo(112, 407, 776, 325, '上传招牌美食图片');
      text('招牌菜名', '招牌菜名待填写', 74, 785, 600, 59, 37, accent, true, 'dish');
      text('菜品价格', '价格待填', 743, 793, 190, 47, 26, accent, false, 'price');
      shape('餐厅分隔线', 73, 877, 855, 2, '#75917A');
      text('营业信息', '营业时间与地址待填写', 74, 916, 854, 56, 27, accent, false, 'address');
      break;
    case 'gallery-exhibition':
      text('展览眉题', 'ANOTHER PERSPECTIVE', 66, 44, 871, 48, 23);
      shape('展览红色块', 64, 137, 468, 363, '#D96243');
      shape('展览蓝色块', 532, 137, 404, 363, '#6282A4');
      shape('展览圆形', 341, 206, 299, 224, '#F0ECE2', 'ellipse');
      shape('展览方块', 410, 258, 161, 121, accent);
      text('展览标题', '看见另一种\n可能', 62, 539, 873, 192, 77, accent, true, 'title');
      text('展览主题', '展览主题与艺术家待填写', 67, 759, 866, 57, 29, accent, false, 'subtitle');
      shape('展览分隔线', 65, 854, 870, 3, accent);
      text('展览日期', '日期待填写', 67, 885, 405, 66, 36, accent, true, 'date');
      text('展览场地', '场地待填写', 568, 892, 365, 51, 28, accent, false, 'venue');
      break;
    case 'wedding-invitation':
      shape('邀请拱门', 87, 61, 826, 875, '#DCE3D5', 'rect', 410);
      shape('邀请内框', 111, 79, 778, 839, '#F6F1E8', 'rect', 389);
      text('邀请眉题', 'TOGETHER WITH YOU', 203, 221, 627, 48, 25);
      text('邀请标题', '我们的\n美好时刻', 189, 332, 651, 187, 72, accent, true, 'title');
      shape('姓名分隔装饰', 409, 548, 182, 2, accent);
      text('双方姓名', '双方姓名待填写', 209, 590, 610, 68, 37, accent, false, 'names');
      text('婚礼日期', '日期待填写', 276, 701, 479, 57, 29, accent, false, 'date');
      text('婚礼场地', '场地待填写', 281, 788, 475, 48, 25, accent, false, 'venue');
      text('邀请寄语', '期待与你分享这份喜悦', 205, 948, 629, 39, 21, accent, false, 'message');
      break;
    case 'travel-escape':
      text('旅行眉题', 'FIND YOUR NEXT HORIZON', 67, 54, 867, 52, 25);
      text('旅行标题', '去远方\n走走', 63, 149, 872, 220, 102, accent, true, 'title');
      shape('旅行太阳', 698, 359, 158, 118, '#ECC271', 'ellipse');
      shape('远山', 368, 428, 567, 290, '#A8C8C8', 'triangle');
      shape('近山', 64, 397, 623, 321, '#6B9A9C', 'triangle');
      shape('雪峰', 295, 397, 162, 85, '#F5F7EF', 'triangle');
      shape('旅行地平线', 66, 716, 868, 4, accent);
      text('旅行目的地', '目的地待填写', 69, 764, 861, 68, 43, accent, true, 'destination');
      text('旅行行程', '出发日期与行程待填写', 71, 857, 858, 54, 28, accent, false, 'schedule');
      text('旅行报名', '报名与联系信息待填写', 71, 932, 858, 46, 23, accent, false, 'contact');
      break;
    case 'fitness-club':
      shape('运动竖条', 857, 0, 143, 1000, '#354234');
      text('健身品牌', '健身品牌待填写', 64, 56, 869, 49, 27, accent, false, 'brand');
      text('健身标题', '动起来\n就是现在', 57, 174, 879, 220, 100, accent, true, 'title');
      shape('运动箭头一', 68, 491, 864, 94, accent, 'arrow');
      shape('运动箭头二', 68, 615, 864, 94, '#849454', 'arrow');
      text('训练课程', '课程名称待填写', 67, 768, 863, 71, 41, '#FFFFFF', true, 'course');
      text('训练时间', '时间与地点待填写', 70, 862, 859, 55, 28, accent, false, 'schedule');
      text('训练报名', '报名方式待填写', 70, 938, 859, 43, 23, accent, false, 'registration');
      break;
    case 'community-care':
      text('公益组织', '组织名称待填写', 73, 53, 851, 51, 27, accent, false, 'organization');
      text('公益标题', '让善意\n继续发生', 68, 151, 862, 224, 94, accent, true, 'title');
      shape('善意圆形一', 161, 436, 320, 240, '#DA9579', 'ellipse');
      shape('善意圆形二', 504, 436, 320, 240, '#E8BB9A', 'ellipse');
      shape('连结横线', 322, 532, 344, 48, accent, 'rect', 24);
      shape('连结圆心', 434, 497, 120, 90, '#F7E4D9', 'ellipse');
      text('志愿活动', '志愿活动名称待填写', 74, 730, 850, 70, 38, accent, true, 'event');
      text('参与方式', '活动日期与参与方式待填写', 76, 830, 848, 60, 27, accent, false, 'participation');
      text('公益联系方式', '联系信息待填写', 76, 927, 848, 49, 25, accent, false, 'contact');
      break;
  }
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
