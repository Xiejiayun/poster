# Canva 模板参考与 UniDocs 样式来源

核对日期：2026-10-26。通过浏览器查看 Canva 的公开海报目录和模板预览；以下是本轮采用的设计方向，不是 Canva 全部模板或独立素材库的清单。目录当时显示 20,118 个结果，数量会变化。

入口：[Canva Poster templates](https://www.canva.com/posters/templates/)。可见搜索及 Style、Theme、Color、Price、Feature、Format 筛选。

| 实际浏览到的参考 | 可借鉴的结构或素材语言 | Poster 原创模板 |
| --- | --- | --- |
| [Minimalist Typography Simple Personal Art Exhibition](https://www.canva.com/templates/EAF20274ikI-minimalist-typography-simple-personal-art-exhibition-poster/) | 非对称字级、留白、艺术展信息层次 | 另一种视角 · `modern-art-exhibit` |
| [Black and White Modern Creative Expression Newspaper](https://www.canva.com/templates/EAHAnxuvHnI-black-and-white-modern-creative-expression-newspaper-poster/) | 细双横线、衬线报头、粗体主标题、头图与下方多栏 | 创意每日刊 · `editorial-newspaper` |
| [Pink Striped Watercolor Illustrative Garden Party](https://www.canva.com/templates/EAHJp5YyvB0-pink-striped-watercolor-illustrative-garden-party-poster/) | 粉色条纹、居中邀请、植物与聚会插画环绕 | 花园里的相聚 · `garden-party` |
| [Beige Vintage Ornamental Announcement](https://www.canva.com/templates/EAHIOLPvraw-beige-vintage-ornamental-announcement-poster/) | 米色纸底、细线角花、装饰边框、大幅留白 | 好事即将发生 · `vintage-announcement` |
| [Brown and Yellow Doodle The artistic Process](https://www.canva.com/templates/EAF0LejOZJ8-brown-and-yellow-doodle-the-artistic-process-poster/) | 便签、撕纸、手绘线、错落排版与编号步骤 | 灵感正在发生 · `handmade-process` |
| [Blue Illustrative Environment Conservation](https://www.canva.com/templates/EAGF-FQFH-M-blue-illustrative-environment-conservation-poster/) | 自然主题插画、蓝绿配色、公益信息 | 让地球更好一点 · `planet-tomorrow` |
| [Green Watercolor Botanical](https://www.canva.com/templates/EAG1Z2CUAdM-green-watercolor-botanical-poster/) | 植物轮廓与边缘装饰 | 细线植物素材组 |

报纸、花园、复古公告与手作模板额外打开详情并查看了实际预览。其余方向在海报目录核对。本地原创实现采用现有字体及可编辑形状、路径和文字；没有下载、导入或提取这些 Canva 模板的原文件或素材，也没有编辑账户中的现有设计。

## 多页套装的设计修订

按用户反馈重新打开上表中的花园、复古公告、手作过程与报纸模板详情，直接核对实际画面。花园模板用细条纹和中央浅色留白组织草莓、酒杯与植物插画；复古公告以细小卷草、角花和断开的细线边框保留呼吸空间；手作过程把有撕口的横线纸、彩色便签、图钉和涂鸦按大小交错排布；报纸模板以衬线报头、双横线、主图与不同宽度的栏建立阅读顺序。

这些观察用于重做三套原创多页模板：秋日市集采用植物与果实线描、装饰边框和活动票券；工作室提案采用衬线与无衬线搭配、原创标记和编辑式版面；项目演示采用撕纸、胶带、笔记线和手绘路径。同一套保留共同的字体、色彩与图形语言，封面、说明页和行动页各自设计构图。套装出现在模板列表前部，可先逐页浏览，再选页或整套添加。

这些套装中的文字、形状和路径均为原生图层，可单独编辑；路径支持整体变形、填充和描边。它们借鉴公开预览的视觉组织方式，不是 Canva 模板原文件或付费素材的复制。

## 新增 SVG 资源

16 个自包含 SVG 均为原创图形，文件位于 `packages/view-poster/assets/illustrations/`。资源面板支持中文名称、分类及标签检索。

| 分类 | 资源 ID |
| --- | --- |
| 手绘装饰 | `handdrawn-underline`、`star-divider`、`curved-doodle-arrow`、`editorial-corners` |
| 手作拼贴 | `torn-paper-note`、`washi-tape`、`stitched-border`、`cutpaper-window` |
| 细线植物 | `ginkgo-line-art`、`fern-line-art`、`wildflower-line-art`、`eucalyptus-line-art` |
| 复古边框 | `postage-stamp-frame`、`scalloped-vintage-frame`、`ornamental-corners`、`postmark-lines` |

SVG 源文件保留为矢量。插入编辑器时沿现有流程转成 PNG 并由 Host 保存为 SBlob，可缩放、裁剪、调色、加蒙版；不将插入后的图片描述为可逐条编辑 SVG 路径。

## UniDocs 界面规范

原实现只读参考原工作区 `unidocs/packages/tenant-portal-webui/src/` 的 `mock-base.css`、`styles.css`、`home.css`，没有修改该 checkout。此处记录样式来源，当前独立仓库不依赖相邻项目的文件。

- 字体：Noto Sans SC、Microsoft YaHei，界面基准 13px。
- 背景 `#fafaf9`、纸面 `#fff`、边框 `#e6e7e2`。
- 主色 `#24463a`、悬停 `#1b3a2f`、浅色强调 `#e8eeea`。
- 文本层次 `#242522`、`#3d3c34`、`#55544c`、`#6c6b63`。
- 常规控件 34px、6px 圆角；导航选中使用浅灰绿。

Poster 在 opaque-origin View 内维护本地 CSS 变量，不跨域加载 Portal 样式。顶栏、按钮、搜索、侧栏、属性、对话框以及画布选框/吸附线遵循此主题；海报内容本身的配色不随界面主题改变。

验证入口为 `pnpm verify`。完整流程保留既有保存、冲突、图片和导出回归，并新增六模板逐一编辑/撤销/保存/重开/导出、十六素材插入与真实 CAS 保留及界面实际计算样式检查。具体通过数量与结果以本轮 `verification.json`、`e2e/report.json` 和生成的 `docs/summary.html` 为准。
