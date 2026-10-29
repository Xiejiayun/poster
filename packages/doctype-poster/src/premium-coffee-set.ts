import type { PosterDraftScene as AnyPosterDraftScene, PosterSchemaVersion as AnyPosterSchemaVersion, PosterDraftSceneV4 } from './model.js';
import type { PosterDraftScene, PosterSchemaVersion } from './model-v3.js';
import { createPremiumSet, finishPremiumSetV4 } from './premium-set-layout.js';
import { assertPosterScene } from './validation.js';

/** Six editable campaign pages, beginning with the original photographic cover. */
function instantiateCoffeeSetLegacy(makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion = 3): PosterDraftScene {
  const b = createPremiumSet('slow-coffee-campaign', makeId, targetVersion);
  const cream = '#FFF2D5', yellow = '#F8CB64', brown = '#472719', muted = '#775440';

  b.page('品牌故事', cream);
  b.text('story-label', '品牌故事眉题', '慢慢风味  /  品牌故事', 80, 64, 700, 48, 28, 'noto-regular', brown, { tracking: 2 });
  b.text('story-edition', '品牌故事英文索引', 'OUR DAILY RITUAL', 755, 72, 365, 40, 22, 'dm-regular', brown, { tracking: 1.8, align: 'right' });
  b.rect('品牌故事页眉细线', 80, 136, 1040, 2, brown);
  b.text('story-title', '品牌故事标题', '一杯咖啡，\n一种日常。', 76, 211, 1010, 260, 98, 'noto-serif-regular', brown, { lineHeight: 1.22 });
  b.text('story-body-a', '品牌故事正文之一', '我们喜欢咖啡，也喜欢\n水烧开的片刻、杯子握在\n手里的重量。', 82, 530, 475, 168, 30, 'noto-regular', muted, { lineHeight: 1.65 });
  b.text('story-body-b', '品牌故事正文之二', '不急着定义好生活。\n先坐下来，给今天\n留一段自在的时间。', 650, 530, 470, 168, 30, 'noto-regular', muted, { lineHeight: 1.65 });
  // A wide detail crop changes the rhythm from the full-height cover photograph.
  b.photo('手冲的片刻 · 可替换摄影', 80, 790, 1040, 490);
  b.text('story-caption', '品牌故事图片寄语', '在熟悉的动作里，找到自己的节奏。', 82, 1324, 1010, 55, 32, 'noto-serif-regular', brown);
  b.footer('慢慢风味  /  THE DAILY BREW', 2, brown);

  b.page('器物介绍', yellow);
  b.text('objects-label', '器物介绍眉题', '器物与咖啡  /  OBJECT NOTES', 80, 64, 1010, 48, 28, 'noto-regular', brown, { tracking: 1.6 });
  b.text('objects-title', '器物介绍标题', '握住一段温度。', 76, 167, 1035, 142, 94, 'noto-serif-bold', brown);
  b.rect('器物介绍图片纸框', 62, 366, 654, 934, cream);
  b.photo('陶器与分享壶 · 可替换摄影', 80, 384, 618, 898);
  b.text('objects-number-a', '滤杯索引', '01', 770, 391, 120, 81, 58, 'bodoni-regular', brown);
  b.text('objects-heading-a', '滤杯标题', '滤杯', 772, 496, 320, 59, 40, 'noto-serif-bold', brown);
  b.text('objects-body-a', '滤杯说明', '从注水到滴落，\n把注意力还给\n眼前这一杯。', 772, 574, 342, 153, 29, 'noto-regular', brown, { lineHeight: 1.6 });
  b.rect('器物注释分隔线', 772, 774, 340, 2, muted);
  b.text('objects-number-b', '杯壶索引', '02', 770, 825, 120, 81, 58, 'bodoni-regular', brown);
  b.text('objects-heading-b', '杯壶标题', '杯与分享壶', 772, 930, 345, 59, 40, 'noto-serif-bold', brown);
  b.text('objects-body-b', '杯壶说明', '一人慢饮，\n也可以分给朋友。\n器物让日常有了\n相聚的理由。', 772, 1008, 342, 202, 29, 'noto-regular', brown, { lineHeight: 1.6 });
  b.text('objects-caption', '器物介绍寄语', '杯沿、弧线、握感。喜欢的器物，让人愿意多停留一会儿。', 80, 1350, 1040, 86, 29, 'noto-serif-regular', brown, { lineHeight: 1.5 });
  b.footer('慢慢风味  /  OBJECTS FOR EVERYDAY', 3, brown);

  b.page('手冲指南', cream);
  b.text('brew-label', '手冲指南眉题', '手冲指南  /  A MOMENT TO BREW', 80, 64, 1040, 48, 28, 'noto-regular', brown, { tracking: 1.5 });
  b.text('brew-title', '手冲指南标题', '从一壶水开始。', 76, 167, 1040, 135, 91, 'noto-serif-regular', brown);
  b.text('brew-intro', '手冲指南引言', '用四个小动作，给今天一个缓慢的开场。', 82, 314, 1040, 52, 30, 'noto-regular', muted);
  b.rect('示例配方色块', 80, 425, 1040, 216, yellow);
  b.text('brew-dose', '示例咖啡粉量', '15 g', 112, 446, 270, 96, 76, 'bodoni-regular', brown, { lineHeight: 1.1 });
  b.text('brew-dose-label', '咖啡粉量标签', '咖啡粉', 117, 559, 270, 48, 28, 'noto-regular', brown);
  b.rect('示例配方分隔线之一', 420, 465, 1.5, 128, muted);
  b.text('brew-water', '示例总水量', '240 g', 466, 446, 290, 96, 76, 'bodoni-regular', brown, { lineHeight: 1.1 });
  b.text('brew-water-label', '总水量标签', '总水量', 471, 559, 270, 48, 28, 'noto-regular', brown);
  b.rect('示例配方分隔线之二', 786, 465, 1.5, 128, muted);
  b.text('brew-temperature', '示例水温', '92°C', 825, 446, 275, 96, 76, 'bodoni-regular', brown, { lineHeight: 1.1 });
  b.text('brew-temperature-label', '水温标签', '参考水温', 830, 559, 270, 48, 28, 'noto-regular', brown);
  b.text('brew-example-note', '示例配方说明', '示例配方 · 以下数值可按豆种、器具与个人口味调整。', 82, 674, 1035, 51, 27, 'noto-regular', muted);
  const steps = [
    { key: 'prepare', number: '01', title: '准备', body: '润湿滤纸，温热分享壶。\n倒掉润纸水，放入咖啡粉。', x: 80, y: 798 },
    { key: 'bloom', number: '02', title: '闷蒸', body: '注入 30 g 水，润湿粉层。\n等待约 30 秒，让香气展开。', x: 650, y: 798 },
    { key: 'pour', number: '03', title: '注水', body: '分两次缓缓绕圈注水，\n总水量达到 240 g。', x: 80, y: 1121 },
    { key: 'enjoy', number: '04', title: '品尝', body: '参考总时长 2–3 分钟。\n依豆种与口味微调研磨度。', x: 650, y: 1121 },
  ];
  for (const step of steps) {
    b.rect(`${step.title}步骤细线`, step.x, step.y, 470, 2, brown);
    b.text(`brew-${step.key}-number`, `${step.title}步骤编号`, step.number, step.x, step.y + 25, 120, 86, 59, 'bodoni-regular', brown);
    b.text(`brew-${step.key}-title`, `${step.title}步骤标题`, step.title, step.x + 138, step.y + 43, 330, 63, 42, 'noto-serif-bold', brown);
    b.text(`brew-${step.key}-body`, `${step.title}步骤说明`, step.body, step.x, step.y + 135, 470, 119, 29, 'noto-regular', muted, { lineHeight: 1.65 });
  }
  b.footer('慢慢风味  /  POUR, PAUSE, ENJOY', 4, brown);

  b.page('今日菜单', yellow);
  b.text('menu-label', '菜单英文眉题', 'TODAY AT THE COUNTER', 80, 65, 1040, 45, 26, 'dm-regular', brown, { tracking: 3 });
  b.text('menu-title', '菜单标题', '今日菜单', 76, 164, 1040, 145, 108, 'noto-serif-regular', brown, { tracking: 4 });
  b.text('menu-intro', '菜单寄语', '随今天的心情，选一杯。', 82, 335, 1030, 52, 31, 'noto-regular', muted);
  b.rect('菜单标题细线', 80, 424, 1040, 2, brown);
  const drinks = [
    { key: 'filter', title: '今日手冲', description: '留一点耐心，慢慢喝开这一杯。' },
    { key: 'latte', title: '热拿铁', description: '把忙碌放下，让心情柔软一些。' },
    { key: 'americano', title: '冰美式', description: '想要清爽的时候，就选简单一点。' },
    { key: 'oat', title: '燕麦拿铁', description: '熟悉的日常，也可以换一种心情。' },
  ];
  drinks.forEach((drink, index) => {
    const y = 468 + index * 220;
    b.text(`menu-${drink.key}`, `${drink.title}品名`, drink.title, 80, y, 735, 69, 46, 'noto-serif-bold', brown);
    b.text(`menu-${drink.key}-description`, `${drink.title}寄语`, drink.description, 82, y + 85, 770, 52, 28, 'noto-regular', muted);
    b.text(`menu-${drink.key}-price`, `${drink.title}价格`, '[填写价格]', 850, y + 17, 270, 57, 30, 'noto-regular', brown, { align: 'right', placeholder: true });
    b.rect(`${drink.title}菜单分隔线`, 80, y + 170, 1040, 1.5, muted);
  });
  b.text('menu-beans', '今日豆单占位', '今日豆单 / [填写产区或风味信息]', 82, 1360, 1030, 54, 27, 'noto-regular', brown, { placeholder: true });
  b.footer('慢慢风味  /  FIND YOUR DAILY CUP', 5, brown);

  b.page('相聚邀请', yellow);
  b.text('invite-label', '相聚邀请眉题', '慢慢风味  /  相聚邀请', 80, 64, 700, 48, 28, 'noto-regular', brown, { tracking: 2 });
  b.text('invite-eyebrow', '相聚邀请英文眉题', "YOU'RE INVITED", 770, 73, 350, 39, 23, 'dm-regular', brown, { tracking: 2, align: 'right' });
  b.text('invite-title', '相聚邀请标题', '留一点时间，', 76, 169, 1040, 128, 88, 'noto-serif-regular', brown);
  b.rect('相聚邀请纸卡', 80, 359, 1040, 1061, cream);
  b.text('invite-card-title', '相聚邀请卡标题', '一起喝杯咖啡。', 145, 431, 910, 110, 74, 'noto-serif-bold', brown, { align: 'center' });
  b.text('invite-english', '相聚邀请英文寄语', 'MAKE TIME\nFOR COFFEE.', 150, 614, 900, 173, 67, 'bodoni-regular', brown, { lineHeight: 1.18, tracking: 1, align: 'center' });
  b.text('invite-message', '相聚邀请正文', '把未说完的话，留在热气里。\n这一杯，想和你一起慢慢喝。', 160, 845, 880, 115, 32, 'noto-regular', muted, { lineHeight: 1.6, align: 'center' });
  const invitationFields = [
    { key: 'date', label: '时间', value: '[填写日期与时间]', y: 1040 },
    { key: 'location', label: '地点', value: '[填写店名与地址]', y: 1150 },
    { key: 'contact', label: '联系', value: '[填写预约或联系方式]', y: 1260 },
  ];
  for (const field of invitationFields) {
    b.rect(`${field.label}信息细线`, 150, field.y - 18, 900, 1.5, muted);
    b.text(`invite-${field.key}-label`, `${field.label}标签`, field.label, 150, field.y + 9, 155, 57, 32, 'noto-serif-bold', brown);
    b.text(`invite-${field.key}`, `${field.label}占位`, field.value, 355, field.y + 11, 695, 62, 30, 'noto-regular', brown, { placeholder: true });
  }
  b.footer('慢慢风味  /  GOOD COMPANY, GOOD COFFEE', 6, brown);

  assertPosterScene(b.scene);
  return b.scene;
}

export function instantiateCoffeeSet(makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion): PosterDraftScene;
export function instantiateCoffeeSet(makeId: (prefix: string) => string, targetVersion?: 4): PosterDraftSceneV4;
export function instantiateCoffeeSet(makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion): AnyPosterDraftScene;
export function instantiateCoffeeSet(makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion = 4): AnyPosterDraftScene {
  return targetVersion === 4 ? finishPremiumSetV4(instantiateCoffeeSetLegacy(makeId, 3)) : instantiateCoffeeSetLegacy(makeId, targetVersion);
}
