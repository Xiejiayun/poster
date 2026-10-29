# 模板与素材清理

2026-10-29，基于 main `7a15a43`，使用实际字体、照片和画布渲染器检查全部 38 个模板封面及 64 个 SVG 素材。此次按视觉质量做减法，未新增设计或改写已有作品。

![下架与保留模板的实际渲染示例](images/library-curation.jpg)

| 内容 | 清理前 | 保留 | 移除 |
| --- | ---: | ---: | ---: |
| 模板目录 | 38 | 18（12 个单页、6 套多页） | 20 个早期基础模板入口 |
| SVG 素材 | 64 | 32 | 32 个条目及对应文件 |

## 模板取舍

保留摄影、编辑排版、花园邀请、复古公告、手作拼贴与六套多页设计。这些设计有明确的字体层级、主视觉、留白和可独立编辑的内容。摄影单页与对应六页套装虽然封面相同，但用途不同，均保留；六页套装也支持单独插入选中页。

移除的早期版式主要依靠相同的标题/说明/底栏结构、简单几何拼贴或通用山景占位图。问题是主视觉与具体用途脱节、装饰缺乏细节、版式之间差异小；正常的日期、场地、价格占位不作为删除理由。保留模板中的事实字段仍明确待填写。

| 移除组 | 模板 ID |
| --- | --- |
| 通用图片占位主导画面 | `autumn-market`、`product-launch`、`weekend-sale`、`restaurant-special`、`editorial-resume` |
| 简单几何装饰和重复标题结构 | `summer-festival`、`studio-social`、`wellness-story`、`presentation-cover`、`gallery-exhibition`、`fitness-club`、`community-care` |
| 缺乏细节的主题插画或基础信息版式 | `cafe-menu`、`thank-you`、`team-hiring`、`creative-course`、`lantern-festival`、`new-year`、`wedding-invitation`、`travel-escape` |

`autumn-market` 只保留冻结的构造器及其原有默认调用行为，供已有代码调用与兼容回归使用；它不在模板面板、搜索、Agent `get_templates` 返回值或构建封面中。其余 19 个旧模板的元数据和生成代码直接删除，未知 ID 明确报错。文档类型展示图改用保留的「另一种视角」。

## 素材取舍

保留细线植物、手绘分隔/箭头、纸张、胶带、边框，以及轮廓较清楚且能与现有模板搭配的简洁植物和装饰。移除比例粗糙、装饰堆叠或偏通用办公剪贴画的素材：

- 植物/抽象：`potted-plant`、`tropical-leaf`、`flower-bloom`、`sunflower`、`cutout-collage`、`orbit-rings`、`memphis-shapes`、`sun-moon`。
- 徽章/生活：`sale-badge`、`award-ribbon`、`round-label`、`speech-bubble`、`open-book`、`camera`、`sparkle-confetti`、`caring-heart`、`mountain-camp`、`running-shoe`。
- 餐饮/活动：`croissant`、`fork-spoon`、`event-ticket`、`microphone`、`headphones`、`music-note`。
- 节日/商业/教育：`gift-box`、`party-balloons`、`megaphone`、`shopping-bag`、`storefront`、`graduation-cap`、`learning-rocket`、`world-globe`。

目录条目和 `assets/illustrations/<id>.svg` 同步删除，文件与目录双向一致性由测试检查。照片、字体、许可、来源记录、用户上传内容、文字组合、可编辑图标和标签组件保持原有内容。

## 已有作品与验证

正式快照、草稿及 `.poster` 保存完整元素和图片字节，不依赖模板库重建。已插入的 SVG 素材也是文档内图片，因此清理不会删除已有作品的内容，也不改变 v1/v2/v3/v4 契约。

回归检查覆盖公开目录、搜索和分类、下架 ID 拒绝、SVG 文件一致性、保留模板独立编辑与原生文件往返。真实 Host E2E 先应用保留的「另一种视角」，再导入下架的秋日模板作品，继续执行编辑、上传、保存、历史和导出验证。
