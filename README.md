# Poster Studio

UniDocs 的独立海报文档类型。按 [海报设计方案](docs/poster-document-design-plan.md) 落地，与 Diagram 保持 doctype / View / Operator 三包边界。在原有 **秋日创意市集** MVP 上扩展了多页设计编辑器，包含 38 个可编辑模板条目（32 个单页模板及 6 套多页模板；含 3 个「质感精选」单页及对应的六页杂志、咖啡品牌册和展览手册）、24 套文字组合、72 个矢量图标、12 套标签徽章、64 个原创 SVG 插画、16 套配色、4 个字体家族的 8 个字面、文字与图片效果、布局操作及 SVG/PDF 导出。文字组合、图标和徽章均为原生可编辑图层，可导出所选组件后在其他设计复用。完整对应关系与未实现范围见 [Canva 功能对照表](docs/canva-feature-matrix.md)。

## 本地启动

需要 Git、Node.js 24（`>=24.14.0 <25`）和 pnpm 11.25.0。本仓库使用固定版本的公开 SDK 包及仓库内兼容补丁，构建和单元测试不需要相邻项目。真实 Host/CAS 集成单独准备在忽略目录 `.local/upstream/unidocs`。

从当前仓库根执行：

```powershell
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm build
pnpm prepare:host
pnpm dev:local
```

`prepare:host` 准备固定版本的 UniDocs 本地平台及配套兼容补丁。`dev:local` 启动真实 Platform/CAS/Portal 和 Operator，注册 Poster 契约与 View/Type Card、验证 Operator 签名，输出 `READY` 文档 URL。默认 Portal 为 `http://127.0.0.1:8895/portal/`；按 Ctrl+C 停止。本地文档、签名密钥和注册记录保存在 `.local/dev/`，不会注册生产环境。

若默认端口占用，启动前设置 `$env:POSTER_PORT_OFFSET='200'`。端口按该值平移；E2E 默认偏移 100，与交互式本地服务分离。`UNIDOCS_ROOT` 可选择显式准备的兼容 Host，但不会更换本仓库安装的 SDK。

SDK 与 Host 需要配套的 SBlob/CBOR 传输和 Agent 保存交接能力。旧环境的未提交补丁、服务状态和验收记录不能替代本仓库的实际验证。详细启动、模型配置和验证命令见 [本地使用说明](docs/local-trial.md)；迁移范围及原输出保留位置见 [迁移说明](docs/migration.md)。

## 编辑流程

1. 从 UniDocs 新建“海报”，从“设计”搜索并选择模板。模板只替换当前页，可撤销；空白单页初次应用采用模板尺寸。
2. 双击画布文字，或从“图层”选择文本后编辑右侧“文字内容”；完成输入后保存。单选文字拖角点等比缩放字号和效果，拖边缘手柄调整文本框及换行。中文组合输入期间不会提交半成品。
3. 选择“主视觉图片”并替换 PNG/JPEG/WebP，可设置填充/适配、裁剪缩放和位置。图片按 EXIF 显示方向规范化为 sRGB PNG。
4. 拖动、缩放和旋转元素；通过图层调整前后、锁定或组合相邻图层。Ctrl+Z 撤销，Ctrl+Shift+Z 重做，方向键微移，Shift+方向键移动 10 px，Delete 删除。
5. 本地草稿自动保存；点击“保存版本”才提交正式版本。关闭重开仍可编辑。提交期间的新编辑保留为新草稿。
6. 导出 PNG/JPEG（1×/2×）、自包含 SVG、PDF，或可重新导入的 `.poster`。顶部齿轮可选择当前页/全部页/页码范围、PNG/SVG 透明背景及 JPEG/PDF 质量；多页图片打包为 ZIP，原生文件仍包含全部页。PDF 为 1× JPEG 页面组成，适用于浏览，不是印刷格式。输出按页面边界裁切，并等待图片与内置字体就绪。未填写的日期、地点及未选图的图片槽保持明确占位；溢出和缺字阻止有缺陷的栅格导出。

摄影海报可通过“设计”→“摄影海报”→“秋日生活志”开始，也可选择“把日子放慢”或“日常里的好时光”。照片、标题各行、说明、装饰和页脚均为独立图层；双击文字即可修改，在“图层”中选择“秋日静物照片 · 可替换”可换成自己的图片。三版使用此前生成、随本地包提供的 AI 静物摄影，源图为 1088×1456 px，模板画布为 1200×1600 px；使用时无需远程热链，也不调用实时 AI 生成服务。画布尺寸及 2× 导出不代表源图增加细节，不能据此承诺印刷分辨率。

“设计”→“质感精选”新增“日常之间 · 摄影杂志”“慢慢风味 · 产品广告”“万物有形 · 文化展览”三个 1200×1600 单页模板。三套分别使用窗边静物、陶器与咖啡、Anna Atkins 蕨类蓝晒三张不同主视觉，搭配独立可编辑的中文宋体标题、说明和细线装饰；概念样稿中的品牌/展览文字可替换。通过底部“添加页面”后应用下一套，可以在同一设计内保留三种版式，保存和原生导出覆盖整份设计。

同一分类下还提供“日常之间 · 六页杂志”“慢慢风味 · 六页品牌册”“万物有形 · 六页展览手册”。“多页套装”按页数筛选，汇集全部 6 套多页模板，这三套也继续保留在“质感精选”中；搜索可与分类同时使用。点击卡片可逐页预览，选择“添加全部 6 页”使用整套，或只添加选中的一页。三套分别包含封面及五种不同内页；套装内照片共享一个素材，每个图片框仍可单独替换。菜单价格、日期、场地和联系方式保留待填写项。建议每套新建一个文档，保留现有全设计 20 页、200 元素限制。

杂志内页和封底统一采用封面纸色衬底的暖米色与深墨绿文字；文章引语使用暖米色块。咖啡菜单沿用系列暖黄底、深棕文字，让整套的色彩角色保持一致。

三套六页设计的原生文件、18 页成图与历史报告保留在原项目输出目录，详见 [迁移说明](docs/migration.md)。新仓库可从相同模板重新生成、编辑和导出；实际验收以本次运行结果为准。

两张新的静物图由 Canva AI 预先生成，随包 JPEG 为 1088×1456 px；蓝晒作品为 National Gallery of Art 提供的 CC0 作品，原图 3101×4000 px，随包 JPEG 缩至 1200×1548 px。素材来源与处理记录见 [摄影资源说明](packages/view-poster/assets/photos/README.md)。这些素材面向屏幕展示；模板应用不会调用运行时 AI 或远程图库，放大导出也不会增加源图细节。三套目前通过摄影光影、原作纸面、字体和留白组织画面，尚未引入渐变填充、程序化纹理或混合模式；后续按明确的设计需要再扩展这些能力。

版本冲突时不会覆盖另一窗口的正式版本。先导出 `.poster` 备份，点击“已备份，丢弃本地草稿”并确认，再刷新读取最新版本，重新应用需要保留的修改。原生文件导入替换全部页面，可撤销；它不承担多人合并。

## 目录与平台边界

| 路径 | 职责 |
| --- | --- |
| `packages/doctype-poster` | 契约 0、场景模型、语义校验、原子操作、自有模板、原生格式、Agent 工具 |
| `packages/view-poster` | React/Konva 编辑器、相同场景渲染与导出、草稿会话、内置字体、Type Card |
| `packages/poster-operator` | `poster-primary` 独立 ES256 身份、官方 Operator/Agent Session 与 CAS capability |
| `scripts` | 构建、Admin 注册、本地真实平台准备与启动、HTML 总结生成 |
| `tests` | 核心/几何/素材/保存会话/注册回归，`tests/e2e` 真实浏览器流程；全部纳入类型检查 |

正式图片引用是 SDK 的真实 `SBlob`，通过 Host `storeBlob(document_content)` → `commitVersion` 保留资源；View 无租户密钥、无独立数据库。草稿和撤销历史保留图片原字节，不依赖尚未 retain 的临时 CAS 租约。位置契约为 `unidocs.poster.elements/v1`，包含稳定 `pageId` 和 `elementIds`。评论、权限和版本历史由 UniDocs Host 管理。

View 在真实 `sandbox="allow-scripts"` 的 opaque origin 中执行。内置 Noto Sans SC、Noto Serif SC、Bodoni Moda、DM Sans 四个字体家族，各提供 Regular/Bold，共八个字体 ID，以校验摘要的 JS 字节模块加载。中文宋体使用 `noto-serif-regular` / `noto-serif-bold`，分别固定为 400/700 字重并共用一个可变 WOFF2 文件；原有六个字体 ID 与字节保持不变，主字体未覆盖的字符按相应字重回退至 Noto Sans SC。新字体扩展了契约字体目录，需使用新构建注册的文档类型；旧 `.poster` 可导入新类型，旧不可变契约不会被覆盖。预置摄影以本地字节模块加载；已保存的图片经 Host 获取后解码，下载经 Host，不依赖远程热链。未调色的 SVG 图片保留相应 PNG/JPEG 原始字节，已调色图片以处理后的 PNG 内嵌。字体版本、源文件和 SIL OFL 许可保存在 `packages/view-poster/assets/fonts/`，许可随 View bundle 以惰性 HTML 文档提供。缩略图也使用同一渲染实现。

资源边界：最多 20 页，各页共用尺寸，每边 64–4096 px，全文 200 元素，8 层组合；单图 5 MiB，16 MP，场景与撤销图像字节合计 6 MiB；草稿 8 MiB；原生文件与导出下载 16 MiB。动画和复杂富文本排版尚未实现。

## 验证与制品

本仓库保留原有类型检查、单元测试、构建、注册 dry-run 和真实 Host E2E。历史报告没有迁入；当前检查结果见 [迁移说明](docs/migration.md)，可按以下命令重建本轮证据。运行 Host E2E 或完整验收前，先执行 `pnpm prepare:host`。

原有 MVP 验收流程以 **秋日创意市集** 为例，从模板编辑、图片裁剪和布局调整，走到正式保存、关闭重开与导出。新增功能的验收状态以当前执行报告为准；下列命令用于检查当前源码及制品。

完整验收及 HTML 总结可一次运行：

```powershell
pnpm verify
```

该命令依次执行类型检查、单元测试（JSON 结果）、构建、注册材料校验、真实本地 E2E，再生成 `docs/summary.html`。每次开始会失效上一轮的验证状态；任一步失败均停止，不能从旧结果生成“通过”报告。默认的 `.local/verification.json` 保存本轮命令、开始/结束时间与退出码，并绑定单元/E2E 报告摘要。Poster 源码、配置、测试及素材在验收开始、结束和 HTML 生成前核对 SHA-256；期间发生修改会拒绝生成通过报告。`pnpm summary` 仅在这些证据完整且当前制品摘要与 E2E 一致时重新生成 HTML。它使用已安装工具的 Node 入口，避免 Windows 的 `.cmd` 执行差异。

需要与另一个本地验收隔离时，可选择独立证据目录和端口：

```powershell
$env:POSTER_VERIFY_DIR='.local/mvp-verify'
$env:POSTER_PORT_OFFSET='200'
pnpm verify
# 在同一环境重建这轮 HTML：
pnpm summary
```

`POSTER_VERIFY_DIR` 默认是 `.local`，必须位于 `poster/.local` 内。上例将验证记录、单测 JSON、E2E 报告、截图和 trace 写入 `.local/mvp-verify/`，避免与默认 `.local/e2e/` 混用。`pnpm summary` 继承同一环境变量；在新终端重建时需要先重新设置它们。HTML 中的证据路径和复现命令反映实际使用的目录与端口。源码和构建制品仍然共用，运行完整验收前应停止并行编辑和构建。

也可分别运行检查（单独运行不会自动更新 HTML）：

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
# 注册材料本地校验，不访问 Admin：
pnpm register --dry-run
```

`pnpm test:e2e` 启动独立真实 Platform/CAS/Portal 与 Poster Operator，经 Admin API 注册，再在 Chromium 中执行用户流程。它不是 mock Host；仅本地测试管理员身份由官方种子工具准备。验证记录在 `.local/e2e/report.json`，同时输出截图、PNG/JPEG/`.poster` 和 Playwright trace。报告标明对应 View/Card/Worker 摘要。测试文件也受 `pnpm typecheck` 检查。

新增 `tests/e2e/premium-templates-e2e.ts` 纳入完整 E2E，检查三套质感模板的实际预览、中文编辑与撤销/重做、真实图片保存重开、三页隔离、PNG/SVG/.poster 导出及原生重导入。它输出三套成图、`premium-collection.poster` 和 `premium-templates.json`，并比较 Canvas/SVG 像素及内嵌资源字节。脚本存在不代表验收已通过；结果以本轮 `report.json` 和 `verification.json` 为准，原环境的历史制品不代表当前仓库已验证或部署。

构建输出：`packages/doctype-poster/dist`、`packages/poster-operator/dist/worker`、`artifacts/view` 和 `packages/view-poster/type-card/sample.png`。`pnpm dev:local` 会根据当前制品重新安装 View；已有本地文档保留。

本地集成验收覆盖 Operator discovery、ES256 probe、注册与启用。真正的模型轮次需要在 `packages/poster-operator/.dev.vars` 配置自己的模型（字段见 `.dev.vars.example`）；没有模型配置时，手动编辑完整可用，Agent 调用会明确报错。自动化测试覆盖 Agent 类型化工具的标题局部编辑、锁定、资产与冲突约束，不宣称已执行外部模型。Worker compatibility date 为已安装 workerd 支持的 `2026-08-18`，未为了使用更新日期升级工作区运行时。

当前为桌面多页设计编辑器。尚未验收操作系统级真实输入法、不同设备像素一致性、100 元素性能指标与外部模型轮次；浏览器测试覆盖中文 composition 事件。多页与浏览用 PDF 已实现；印刷、多人数据信息实时合并、共享品牌库和模板市场尚未实现。非相邻图层需先调整为相邻再组合；修改了组合透明度/隐藏状态后须恢复为默认再解组，以保留视觉结果。

完整验收成功后会生成 `docs/summary.html`，显示本轮日期、验收 ID、测试数量和制品摘要。当前范围见 [功能对照表](docs/canva-feature-matrix.md)，验证状态以所选 `POSTER_VERIFY_DIR` 下的 `verification.json` 和 `e2e/report.json` 为准，未设置时使用 `.local`。报告保留的三张组件图库是文档插图；本轮截图由当前 E2E 生成。

## 新增编辑操作

工作区支持无限平移与 5%–400% 缩放，海报保留固定尺寸。按住空格拖动、鼠标中键拖动或开启底部手形工具（H）平移；滚轮平移，Ctrl/⌘ + 滚轮围绕鼠标缩放，“适合页面”复位。画板外拖动平移，画板内空白处拖动框选。导航不会增加撤销记录或改变导出；当前仍按页面条显示单个活动画板。技术取舍见 [无限工作区评审](docs/infinite-workspace-review.md)。

底部页面条可切换和新增页面，取消元素选择后可在右侧复制、重命名、排序、删除页面。当前页与其他页共用尺寸。Ctrl+C/X/V 支持元素复制剪切、跨页及跨项目粘贴，包含独立文字、图片字节和组合。选中元素后复制，打开目标项目并点击画布再粘贴；文字输入框仍使用普通文本剪贴板。Ctrl+D 创建副本，Ctrl+A 选择当前页，Ctrl+G 组合。点击左下角问号可查看全部快捷键。

上下文工具支持翻转、对齐和等距分布；单选相对页面，多选相对选择范围。画布空白处拖动可以框选；吸附提供页面与其他元素的边缘/中心参考线，按住 Alt 暂时关闭。网格只用于编辑，不出现在导出中。图片可调整亮度、对比度、饱和度和黑白；文字可设置斜体、下划线，元素可添加阴影。

SVG 插画原文件位于 `packages/view-poster/assets/illustrations/`。素材源为自包含 SVG，插入设计时转换为 PNG 以沿用已验证的图片/草稿/SBlob 保存链；SVG 插画路径不能在画布中逐点编辑。基础形状与文字保持独立可编辑。

“文字”提供 24 套排版组合，“图标”提供 72 个分层矢量图标，“标签”提供 12 套日期卡、圆章、价格牌、地址和活动信息组件。可搜索、分类、点击添加或拖入画布。组件插入后默认选中整个组合；属性中的“文字与部件”可选中单层，双击文字可改写。组合配色只替换当前组合中匹配的颜色，并保留各层原有透明度；包含锁定图层时须先解锁。

选中需要复用的图层后，点击“导出所选组件”保存为单页 `.poster`，其中包含所选图层及其引用的本地图片字节。通过文字、图标或标签面板的“导入 .poster 组件”，或把文件拖到画布，可将其追加到当前页；原有页面和内容保留。组件文件须为单页，仍受 200 元素、图片字节与 16 MiB 文件预算限制。完整设计的原生导入用于恢复全部页面。保存正式版本仍以 Host 提交成功为准。

“演示”隐藏编辑工具并支持左右方向键换页、Esc退出。View 顶部齿轮支持选页导出，默认当前页（PDF/.poster 默认全部页；.poster 始终全部页）；Host统一导出接口未提供当前页参数，因此PNG/JPEG/SVG默认首页，PDF/.poster仍导出全部页。

新增文字效果、样式复制、蒙版、绘图、数据组件、批量创建、拖放和导出选项的具体用法见 [海报工作流](docs/poster-workflows.md)。
