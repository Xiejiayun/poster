import type { PosterDraftScene as AnyPosterDraftScene, PosterSchemaVersion as AnyPosterSchemaVersion, PosterDraftSceneV4 } from './model.js';
import type { PosterDraftScene, PosterSchemaVersion } from './model-v3.js';
import { createPremiumSet, finishPremiumSetV4 } from './premium-set-layout.js';
import { assertPosterScene } from './validation.js';

/** A complete reading sequence: letter, photo essay, article, column, and closing page. */
function instantiateEditorialSetLegacy(makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion = 3): PosterDraftScene {
  const b = createPremiumSet('atelier-editorial', makeId, targetVersion);
  // Repeat the cover's warm paper and dark ink throughout the reading sequence.
  const paper = '#F2EEE4', ink = '#344439', muted = '#475046', rule = '#B3AB9B', inset = '#E9E2D4';

  b.page('卷首语', paper);
  b.text('letter-eyebrow', '卷首语眉题', 'EDITOR’S NOTE', 80, 80, 690, 40, 22, 'dm-regular', ink, { tracking: 2.8 });
  b.text('letter-issue', '杂志期号', '期号待填写', 820, 77, 300, 45, 26, 'noto-regular', muted, { align: 'right', placeholder: true });
  b.rect('卷首语刊头线', 80, 145, 1040, 1.5, rule);
  b.text('letter-title', '卷首语标题', '给日常，\n留一段空白。', 76, 218, 1040, 236, 84, 'noto-serif-regular', ink, { lineHeight: 1.3 });
  b.text('letter-english', '卷首语英文寄语', 'Room for the ordinary.', 82, 500, 960, 75, 46, 'bodoni-regular', muted);
  b.rect('卷首语侧栏短线', 82, 683, 126, 2, muted);
  b.text('letter-side', '卷首语侧栏', '一封写给\n日常的信', 80, 721, 250, 154, 38, 'noto-serif-regular', ink, { lineHeight: 1.65 });
  b.text('letter-body-1', '卷首语第一段', '我们总想把一天安排得更满，\n却常常忘记，生活也需要留白。\n一只用旧的杯子，一面有光的墙，\n都值得我们重新停下来看看。', 365, 677, 755, 226, 29, 'noto-serif-regular', ink, { lineHeight: 1.75 });
  b.text('letter-body-2', '卷首语第二段', '这一期，从窗边的一组静物开始。\n我们看光怎样移过桌面，\n也看器物如何在反复使用中，\n慢慢有了属于自己的温度。', 365, 933, 755, 226, 29, 'noto-serif-regular', ink, { lineHeight: 1.75 });
  b.text('letter-body-3', '卷首语第三段', '不必急着找到答案。\n把注意力交还给眼前的一刻，\n平常的日子，也会长出新的细节。', 365, 1190, 755, 171, 29, 'noto-serif-regular', ink, { lineHeight: 1.75 });
  b.text('letter-author', '编辑署名', '编辑署名待填写', 365, 1400, 755, 45, 26, 'noto-regular', muted, { placeholder: true });
  b.footer('日常之间 / THE QUIET ISSUE', 2, ink);

  b.page('光与器物 · 摄影专题', paper);
  b.text('photo-eyebrow', '摄影专题眉题', 'PHOTOGRAPHIC STUDY / 01', 80, 80, 1040, 40, 22, 'dm-regular', ink, { tracking: 2.4 });
  b.text('photo-title', '摄影专题标题', '光与器物', 76, 154, 1040, 130, 84, 'noto-serif-regular', ink, { tracking: 2 });
  b.text('photo-subtitle', '摄影专题引言', '静物的美，藏在变化里。', 82, 299, 1038, 55, 28, 'noto-regular', muted);
  // This near-full portrait preserves the vase and pear; the later landscape frame studies the branch.
  b.photo('光与器物 · 窗边静物摄影', 80, 390, 700, 936);
  b.text('photo-english', '摄影专题英文标题', 'Light,\nheld still.', 836, 389, 284, 154, 52, 'bodoni-regular', ink, { lineHeight: 1.2 });
  b.rect('摄影专题旁注细线', 838, 572, 282, 1.5, rule);
  b.text('photo-pullquote', '摄影专题引语', '看见一件器物，\n也看见围绕它\n流动的时间。', 838, 610, 282, 211, 34, 'noto-serif-regular', ink, { lineHeight: 1.65 });
  b.text('photo-observation', '摄影专题观察', '瓶身的弧线接住亮光，\n枝叶把影子留在墙上。\n一枚梨不声不响，\n让这个角落多了温度。', 838, 904, 282, 234, 26, 'noto-serif-regular', ink, { lineHeight: 1.75 });
  b.text('photo-note-label', '观看提示标签', 'VIEWING NOTE', 838, 1212, 282, 40, 20, 'dm-regular', muted, { tracking: 1.5 });
  b.text('photo-note', '观看提示', '试着在同一位置，\n看一次清晨，\n再看一次傍晚。', 838, 1260, 282, 155, 26, 'noto-regular', muted, { lineHeight: 1.65 });
  b.text('photo-caption', '静物摄影图注', '静物习作 / 枝叶、陶瓶与一枚梨', 80, 1362, 700, 60, 26, 'noto-regular', muted);
  b.footer('日常之间 / LIGHT & OBJECTS', 3, ink);

  b.page('日常观察 · 双栏文章', paper);
  b.text('article-eyebrow', '观察文章眉题', 'EVERYDAY OBSERVATIONS', 80, 80, 1040, 40, 22, 'dm-regular', ink, { tracking: 2.5 });
  b.text('article-title', '观察文章标题', '日常观察', 76, 162, 1040, 130, 84, 'noto-serif-regular', ink, { tracking: 2 });
  b.text('article-deck', '观察文章导语', '把注意力，留在眼前。', 82, 315, 1038, 60, 30, 'noto-regular', muted);
  b.rect('观察文章顶线', 80, 415, 1040, 1.5, rule);
  b.text('article-heading-1', '文章左栏小标题', '01 / 重新看一眼', 80, 452, 480, 56, 30, 'noto-serif-bold', ink);
  b.text('article-column-1', '观察文章左栏', '早晨，窗帘被拉开一半。\n光先落在墙上，再慢慢移到桌边。\n那只每天使用的陶杯，\n忽然多了一道柔软的亮边。\n\n我们习惯用用途理解物品：\n杯子盛水，桌子放书，\n椅子供人停留。\n当目光多停一会儿，\n熟悉的东西便有了另一种表情。', 80, 542, 480, 560, 28, 'noto-serif-regular', ink, { lineHeight: 1.8 });
  b.text('article-heading-2', '文章右栏小标题', '02 / 让使用留下痕迹', 640, 452, 480, 56, 30, 'noto-serif-bold', ink);
  b.text('article-column-2', '观察文章右栏', '一块布，洗得柔软了；\n一本书，页角有了折痕；\n一只杯子，握起来越来越顺手。\n物品在被使用时，\n才真正进入我们的生活。\n\n所谓珍惜，也许不用郑重其事。\n擦净桌面，把器物放回原处，\n给一枝叶子换水，\n让细小的照料成为日子的次序。', 640, 542, 480, 560, 28, 'noto-serif-regular', ink, { lineHeight: 1.8 });
  b.rect('观察文章引语底色', 80, 1188, 1040, 216, inset);
  b.text('article-quote', '观察文章结语', '生活不总在别处。\n它也在我们愿意停留的目光里。', 120, 1228, 960, 138, 36, 'noto-serif-regular', ink, { lineHeight: 1.55 });
  b.text('article-signoff', '观察文章英文结语', 'A PRACTICE OF ATTENTION', 80, 1433, 1040, 38, 20, 'dm-regular', muted, { tracking: 2 });
  b.footer('日常之间 / EVERYDAY OBSERVATIONS', 4, ink);

  b.page('生活清单 · 栏目', paper);
  b.text('list-eyebrow', '生活清单眉题', 'THE EVERYDAY LIST', 80, 80, 1040, 40, 22, 'dm-regular', ink, { tracking: 2.5 });
  b.text('list-title', '生活清单标题', '生活清单', 76, 155, 1040, 130, 84, 'noto-serif-regular', ink, { tracking: 2 });
  b.text('list-subtitle', '生活清单导语', '把五件小事，放进今天。', 82, 304, 1038, 60, 30, 'noto-regular', muted);
  b.photo('生活清单 · 窗边枝影局部', 80, 418, 440, 315);
  b.text('list-quote', '生活清单引语', '不必做得更多，\n只需感受得更清楚。', 630, 437, 490, 150, 42, 'noto-serif-regular', ink, { lineHeight: 1.5 });
  b.text('list-english', '生活清单英文寄语', 'A SMALL DAILY PRACTICE', 634, 658, 486, 43, 21, 'dm-regular', muted, { tracking: 1.2 });
  b.text('list-caption', '生活清单摄影图注', '窗边的一小片光', 80, 758, 1040, 44, 26, 'noto-regular', muted);
  const dailyList = [
    ['开一扇窗', '让新鲜空气进来，\n听一会儿窗外的声音。'],
    ['好好喝一杯水', '放下手里的事，\n留意杯壁的温度与水的味道。'],
    ['整理一个角落', '不求一次整理所有，\n只把眼前的一小块地方收好。'],
    ['散一次短步', '暂时收起屏幕，\n看看树影、屋檐和经过的云。'],
    ['记下一件小事', '为今天留下一行字，\n写下那个让你放慢脚步的片刻。'],
  ] as const;
  dailyList.forEach(([title, copy], index) => {
    const y = 840 + index * 118;
    b.rect(`生活清单分隔线 ${index + 1}`, 80, y - 12, 1040, 1.2, rule);
    b.text(`list-number-${index + 1}`, `生活清单序号 ${index + 1}`, String(index + 1).padStart(2, '0'), 80, y + 4, 86, 68, 44, 'bodoni-regular', ink);
    b.text(`list-item-${index + 1}`, `生活清单事项 ${index + 1}`, title, 208, y + 10, 300, 80, 30, 'noto-serif-regular', ink);
    b.text(`list-copy-${index + 1}`, `生活清单说明 ${index + 1}`, copy, 558, y + 4, 562, 89, 26, 'noto-regular', muted, { lineHeight: 1.5 });
  });
  b.footer('日常之间 / THE EVERYDAY LIST', 5, ink);

  b.page('封底', paper);
  b.text('back-masthead', '封底刊头', '日常之间', 80, 73, 650, 60, 34, 'noto-serif-bold', ink, { tracking: 6 });
  b.text('back-issue', '封底期号', '期号待填写', 820, 81, 300, 45, 26, 'noto-regular', muted, { align: 'right', placeholder: true });
  b.rect('封底刊头线', 80, 158, 1040, 1.5, rule);
  b.text('back-title', '封底寄语', '把日子，\n慢慢读完。', 140, 489, 920, 280, 90, 'noto-serif-regular', ink, { lineHeight: 1.4, align: 'center' });
  b.text('back-english', '封底英文寄语', 'A little room for everyday wonder.', 140, 829, 920, 76, 42, 'bodoni-regular', muted, { align: 'center' });
  b.text('back-closing', '封底结束语', '谢谢你，在这里停留。\n下一次翻页，仍从身边开始。', 200, 1080, 800, 135, 30, 'noto-serif-regular', muted, { lineHeight: 1.75, align: 'center' });
  b.text('back-publisher', '出版信息', '出版信息待填写', 80, 1335, 500, 47, 26, 'noto-regular', muted, { placeholder: true });
  b.text('back-contact', '联系方式', '联系方式待填写', 620, 1335, 500, 47, 26, 'noto-regular', muted, { align: 'right', placeholder: true });
  b.text('back-date', '发行日期', '发行日期待填写', 80, 1400, 500, 47, 26, 'noto-regular', muted, { placeholder: true });
  b.text('back-website', '杂志网址', '网址待填写', 620, 1400, 500, 47, 26, 'noto-regular', muted, { align: 'right', placeholder: true });
  b.footer('日常之间 / THE QUIET ISSUE', 6, ink);

  assertPosterScene(b.scene); return b.scene;
}

export function instantiateEditorialSet(makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion): PosterDraftScene;
export function instantiateEditorialSet(makeId: (prefix: string) => string, targetVersion?: 4): PosterDraftSceneV4;
export function instantiateEditorialSet(makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion): AnyPosterDraftScene;
export function instantiateEditorialSet(makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion = 4): AnyPosterDraftScene {
  return targetVersion === 4 ? finishPremiumSetV4(instantiateEditorialSetLegacy(makeId, 3)) : instantiateEditorialSetLegacy(makeId, targetVersion);
}
