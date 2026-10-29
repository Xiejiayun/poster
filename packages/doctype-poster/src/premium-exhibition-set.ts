import { migratePosterSceneToV4 } from './migrations.js';
import type { PosterDraftScene as AnyPosterDraftScene, PosterSchemaVersion as AnyPosterSchemaVersion, PosterDraftSceneV4 } from './model.js';
import type { PosterDraftScene, PosterSchemaVersion } from './model-v3.js';
import { createPremiumSet } from './premium-set-layout.js';
import { assertPosterScene } from './validation.js';

/** A concept exhibition booklet, using only the existing public-domain Atkins plate. */
function instantiateExhibitionSetLegacy(makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion = 3): PosterDraftScene {
  const b = createPremiumSet('cyanotype-exhibition', makeId, targetVersion);
  const paper = '#F2F0E7', blue = '#213F53', muted = '#536974', lightBlue = '#DCE3E3';
  const series = 'FORM / LIGHT / NATURE';

  b.page('展览前言', paper);
  b.text('intro-section', '前言章节', '01 / A WAY OF SEEING', 80, 66, 950, 42, 25, 'dm-regular', blue, { tracking: 3 });
  b.rect('前言页眉线', 80, 126, 1040, 1.5, blue);
  b.text('intro-title', '前言主标题', '让形状\n从蓝色里显现。', 74, 204, 746, 258, 82, 'noto-serif-regular', blue, { lineHeight: 1.36 });
  b.text('intro-label', '展览前言标题', '展览前言', 80, 534, 700, 58, 34, 'noto-serif-bold', blue, { tracking: 4 });
  b.text('intro-opening', '前言正文', '蓝晒让光成为记录的工具。\n植物、纸张与时间相遇，\n留下介于标本与影像之间的形态。', 80, 620, 692, 170, 31, 'noto-serif-regular', blue, { lineHeight: 1.72 });
  b.rect('前言段落线', 80, 842, 112, 2, blue);
  b.text('intro-invitation-label', '阅读邀请标题', '从一片叶子开始', 80, 898, 690, 62, 38, 'noto-serif-regular', blue);
  b.text('intro-invitation', '阅读邀请正文', '这本手册从一张蕨类图版出发，\n邀请你观察枝序、留白与手写题记，\n感受自然形态如何被转译为影像。', 80, 990, 694, 172, 30, 'noto-serif-regular', muted, { lineHeight: 1.72 });
  b.rect('前言蓝色侧栏', 846, 222, 280, 938, blue);
  b.text('intro-side-title', '前言英文侧题', 'A way\nof seeing.', 880, 272, 224, 176, 45, 'bodoni-regular', paper, { lineHeight: 1.45 });
  b.rect('前言侧栏细线', 881, 490, 208, 1.5, '#A4B6BC');
  b.text('intro-light', '光的主题', '光', 885, 536, 190, 94, 60, 'noto-serif-regular', paper);
  b.text('intro-light-en', '光的英文', 'LIGHT', 889, 631, 190, 38, 24, 'dm-regular', paper, { tracking: 3 });
  b.text('intro-form', '形的主题', '形', 885, 728, 190, 94, 60, 'noto-serif-regular', paper);
  b.text('intro-form-en', '形的英文', 'FORM', 889, 823, 190, 38, 24, 'dm-regular', paper, { tracking: 3 });
  b.text('intro-trace', '痕的主题', '痕', 885, 920, 190, 94, 60, 'noto-serif-regular', paper);
  b.text('intro-trace-en', '痕的英文', 'TRACE', 889, 1015, 190, 38, 24, 'dm-regular', paper, { tracking: 3 });
  b.text('intro-closing', '前言结语', '在蓝与白之间，重新学习观看。', 80, 1300, 1050, 82, 44, 'noto-serif-regular', blue);
  b.footer(series, 2, blue);

  b.page('作品赏析', paper);
  b.text('plate-section', '作品章节', '02 / LOOK CLOSELY', 80, 66, 980, 42, 25, 'dm-regular', blue, { tracking: 3 });
  b.rect('作品页眉线', 80, 126, 1040, 1.5, blue);
  b.text('plate-title', '作品赏析标题', '作品赏析', 76, 176, 720, 116, 82, 'noto-serif-regular', blue, { tracking: 3 });
  b.text('plate-english', '作品英文标题', 'Ferns.', 818, 192, 310, 92, 60, 'bodoni-regular', blue);
  // A complete plate keeps the original edge and handwritten inscription visible.
  b.photo('Anna Atkins · 蕨类完整图版', 80, 350, 674, 870, 'contain');
  b.text('plate-observe-label', '图版阅读侧题', '三个观看切口', 818, 352, 308, 52, 28, 'noto-serif-bold', blue);
  b.rect('作品侧栏细线', 818, 425, 302, 1.5, blue);
  b.text('plate-branch-heading', '枝序观察标题', '01 / 枝序', 818, 468, 308, 50, 30, 'noto-serif-bold', blue);
  b.text('plate-branch', '枝序观察', '让视线沿着枝干\n移动，观察叶片\n如何展开与重复。', 818, 542, 308, 154, 28, 'noto-serif-regular', muted, { lineHeight: 1.62 });
  b.text('plate-outline-heading', '轮廓观察标题', '02 / 轮廓', 818, 758, 308, 50, 30, 'noto-serif-bold', blue);
  b.text('plate-outline', '轮廓观察', '留意浅色形态与\n蓝色背景的交界，\n以及叶片间的空隙。', 818, 832, 308, 154, 28, 'noto-serif-regular', muted, { lineHeight: 1.62 });
  b.text('plate-inscription-heading', '题记观察标题', '03 / 题记', 818, 1048, 308, 50, 30, 'noto-serif-bold', blue);
  b.text('plate-inscription', '题记观察', '再看图版下方的\n手写文字：记录也\n成为画面的一部分。', 818, 1122, 308, 160, 28, 'noto-serif-regular', muted, { lineHeight: 1.62 });
  b.text('plate-artist', '作品艺术家', 'Anna Atkins', 80, 1258, 678, 54, 36, 'bodoni-regular', blue);
  b.text('plate-catalogue', '作品目录信息', 'Ferns. Specimen of Cyanotype, 1840s', 80, 1324, 1000, 44, 26, 'dm-regular', blue);
  b.text('plate-credit', '公版图像来源', 'National Gallery of Art / CC0 / Full plate', 80, 1380, 1010, 42, 22, 'dm-regular', muted, { tracking: 0.5 });
  b.footer(series, 3, blue);

  b.page('蓝晒笔记', blue);
  b.text('process-section', '蓝晒笔记章节', '03 / MATERIAL NOTES', 80, 66, 970, 42, 25, 'dm-regular', paper, { tracking: 3 });
  b.rect('笔记页眉线', 80, 126, 1040, 1.5, '#A4B6BC');
  b.text('process-title', '蓝晒笔记标题', '蓝晒笔记', 76, 179, 1050, 118, 82, 'noto-serif-regular', paper, { tracking: 3 });
  b.text('process-year', '蓝晒发明年份', '1842', 72, 340, 570, 204, 146, 'bodoni-regular', paper);
  b.text('process-history', '蓝晒历史事实', '约翰·赫歇尔于这一年\n提出蓝晒工艺。', 80, 558, 550, 124, 32, 'noto-serif-regular', paper, { lineHeight: 1.7 });
  b.text('process-context', '蓝晒基本特征', '以光记录形态，\n以普鲁士蓝留下影像。', 80, 711, 552, 108, 28, 'noto-serif-regular', '#D5E0E3', { lineHeight: 1.62 });
  b.photo('Anna Atkins · 蕨类图版局部', 680, 350, 440, 396, 'cover');
  b.text('process-detail-credit', '局部图像说明', 'Ferns. 图版局部 / Anna Atkins', 680, 766, 444, 72, 26, 'noto-serif-regular', paper, { lineHeight: 1.35 });
  b.rect('蓝晒工艺纸色底板', 80, 890, 1040, 530, paper);
  b.text('process-principle', '蓝晒原理栏目', '光、接触与水洗', 112, 927, 940, 63, 34, 'noto-serif-bold', blue, { tracking: 3 });
  b.rect('蓝晒原理标题线', 112, 1011, 976, 1.5, '#A4B6BC');
  b.rect('工艺第一分栏线', 432, 1050, 1.5, 322, '#B7C4C7');
  b.rect('工艺第二分栏线', 776, 1050, 1.5, 322, '#B7C4C7');
  b.text('process-step-one-number', '感光编号', '01', 112, 1045, 278, 71, 47, 'bodoni-regular', blue);
  b.text('process-step-one-title', '感光标题', '感光', 112, 1137, 278, 52, 31, 'noto-serif-bold', blue);
  b.text('process-step-one', '感光说明', '含铁的感光材料\n对紫外线发生反应，\n构成蓝晒的基础。', 112, 1213, 284, 154, 26, 'noto-serif-regular', muted, { lineHeight: 1.62 });
  b.text('process-step-two-number', '接触编号', '02', 464, 1045, 278, 71, 47, 'bodoni-regular', blue);
  b.text('process-step-two-title', '接触标题', '接触', 464, 1137, 278, 52, 31, 'noto-serif-bold', blue);
  b.text('process-step-two', '接触说明', '物体遮挡部分光线，\n在接触印相中留下\n明暗不同的形态。', 464, 1213, 278, 154, 26, 'noto-serif-regular', muted, { lineHeight: 1.62 });
  b.text('process-step-three-number', '显影编号', '03', 808, 1045, 278, 71, 47, 'bodoni-regular', blue);
  b.text('process-step-three-title', '水洗标题', '水洗', 808, 1137, 278, 52, 31, 'noto-serif-bold', blue);
  b.text('process-step-three', '水洗说明', '水洗去除未反应的\n感光成分，留下\n普鲁士蓝色的影像。', 808, 1213, 278, 154, 26, 'noto-serif-regular', muted, { lineHeight: 1.62 });
  b.footer(series, 4, paper);

  b.page('观看路线', paper);
  b.text('route-section', '观看路线章节', '04 / TAKE YOUR TIME', 80, 66, 980, 42, 25, 'dm-regular', blue, { tracking: 3 });
  b.rect('路线页眉线', 80, 126, 1040, 1.5, blue);
  b.text('route-title', '观看路线标题', '从一片叶子出发。', 76, 180, 1050, 120, 76, 'noto-serif-regular', blue);
  b.text('route-subtitle', '路线用途说明', '观看路线 / 阅读顺序示意，非场馆平面图', 80, 322, 1040, 52, 28, 'noto-serif-regular', muted);
  b.rect('观看路径竖线', 278, 444, 2, 869, '#9CAEB4');
  const stops = [
    { number: '01', y: 430, title: '先看整体', english: 'THE WHOLE', content: '让目光停在整张图版上，\n感受蓝色与浅色形态的比例。' },
    { number: '02', y: 652, title: '循着枝序', english: 'THE STRUCTURE', content: '沿枝干寻找重复与变化，\n留意叶片之间保留下来的空隙。' },
    { number: '03', y: 874, title: '读到边缘', english: 'THE MARGINS', content: '观察图版的边界与手写题记，\n把记录的信息也纳入观看。' },
    { number: '04', y: 1096, title: '再回到整体', english: 'RETURN', content: '退后一点，重新看完整图版。\n你第一次注意到的，还是同一处吗？' },
  ];
  for (const stop of stops) {
    b.text(`route-${stop.number}-number`, `观看步骤${stop.number}`, stop.number, 80, stop.y - 8, 165, 119, 80, 'bodoni-regular', blue);
    b.rect(`观看步骤${stop.number}节点`, 271, stop.y + 29, 16, 16, blue);
    b.rect(`观看步骤${stop.number}连线`, 287, stop.y + 36, 39, 2, '#9CAEB4');
    b.text(`route-${stop.number}-title`, `观看步骤${stop.number}标题`, stop.title, 352, stop.y, 480, 69, 40, 'noto-serif-bold', blue);
    b.text(`route-${stop.number}-english`, `观看步骤${stop.number}英文`, stop.english, 860, stop.y + 17, 264, 44, 20, 'dm-regular', muted, { align: 'right', tracking: 1.5 });
    b.text(`route-${stop.number}-body`, `观看步骤${stop.number}说明`, stop.content, 352, stop.y + 88, 770, 112, 30, 'noto-serif-regular', muted, { lineHeight: 1.62 });
  }
  b.text('route-closing', '观看路线结语', '不必赶路，让观看有自己的节奏。', 352, 1360, 770, 58, 30, 'noto-serif-regular', blue);
  b.footer(series, 5, blue);

  b.page('参观指南', paper);
  b.text('visit-section', '参观指南章节', '05 / PLAN YOUR VISIT', 80, 66, 980, 42, 25, 'dm-regular', blue, { tracking: 3 });
  b.rect('指南页眉线', 80, 126, 1040, 1.5, blue);
  b.text('visit-title', '参观指南标题', '把观看，\n留给现场。', 76, 185, 772, 244, 84, 'noto-serif-regular', blue, { lineHeight: 1.32 });
  b.text('visit-english', '指南英文题字', 'See you\namong\nthe blue.', 850, 206, 277, 231, 43, 'bodoni-regular', blue, { lineHeight: 1.48 });
  b.text('visit-concept-label', '概念模板说明', '参观指南 · 概念展览模板', 80, 486, 1030, 55, 30, 'noto-serif-bold', blue, { tracking: 2 });
  b.rect('指南日期衬底', 80, 582, 1040, 144, lightBlue);
  b.text('visit-date-label', '日期标签', '展览日期', 108, 610, 296, 50, 28, 'noto-serif-bold', blue);
  b.text('visit-date', '展览日期待填写', '[填写展览起止日期]', 434, 610, 650, 61, 32, 'noto-serif-regular', blue, { placeholder: true });
  b.text('visit-time-label', '时间标签', '开放时间', 108, 770, 296, 50, 28, 'noto-serif-bold', blue);
  b.text('visit-time', '开放时间待填写', '[填写开放时段及闭馆日]', 434, 770, 650, 60, 29, 'noto-serif-regular', blue, { placeholder: true });
  b.rect('指南时间分隔线', 80, 854, 1040, 1.5, '#A4B6BC');
  b.text('visit-venue-label', '展览地点标签', '展览地点', 108, 888, 296, 50, 28, 'noto-serif-bold', blue);
  b.text('visit-venue', '展览场地待填写', '[填写场馆名称与详细地址]', 434, 888, 650, 62, 29, 'noto-serif-regular', blue, { placeholder: true });
  b.rect('指南场地分隔线', 80, 972, 1040, 1.5, '#A4B6BC');
  b.text('visit-ticket-label', '票务标签', '票务与预约', 108, 1006, 296, 50, 28, 'noto-serif-bold', blue);
  b.text('visit-ticket', '票务信息待填写', '[填写票价及预约方式]', 434, 1006, 650, 60, 29, 'noto-serif-regular', blue, { placeholder: true });
  b.rect('指南票务分隔线', 80, 1090, 1040, 1.5, '#A4B6BC');
  b.text('visit-contact-label', '联系标签', '咨询与联系', 108, 1124, 296, 50, 28, 'noto-serif-bold', blue);
  b.text('visit-contact', '联系信息待填写', '[填写电话或官方联系方式]', 434, 1124, 650, 62, 29, 'noto-serif-regular', blue, { placeholder: true });
  b.rect('出行提示蓝色底板', 80, 1252, 1040, 184, blue);
  b.text('visit-note-title', '出行提示标题', '出发前，请确认开放安排。', 112, 1279, 976, 57, 32, 'noto-serif-bold', paper);
  b.text('visit-note', '出行提示正文', '无障碍服务、团体预约与摄影规则，\n请以主办方发布的信息为准。', 112, 1346, 976, 80, 26, 'noto-serif-regular', paper, { lineHeight: 1.45 });
  b.footer(series, 6, blue);

  assertPosterScene(b.scene);
  return b.scene;
}

export function instantiateExhibitionSet(makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion): PosterDraftScene;
export function instantiateExhibitionSet(makeId: (prefix: string) => string, targetVersion?: 4): PosterDraftSceneV4;
export function instantiateExhibitionSet(makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion): AnyPosterDraftScene;
export function instantiateExhibitionSet(makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion = 4): AnyPosterDraftScene {
  return targetVersion === 4 ? migratePosterSceneToV4(instantiateExhibitionSetLegacy(makeId, 3)) : instantiateExhibitionSetLegacy(makeId, targetVersion);
}
