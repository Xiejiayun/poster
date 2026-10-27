# UniDocs 海报文档类型规划

> 历史设计记录：保留 2026-10-23 的规划和当时核对的代码事实；它不代表当前功能或本次迁移的验收结果。当前实现见 [功能对照表](canva-feature-matrix.md)，独立仓库布局见 [迁移说明](migration.md)。下文跨仓引用以原工作区路径标明，未复制对应项目源码。

日期：2026-10-23<br>
状态：方案草案；本次只产出规划，未实现、注册或部署。<br>
已确认需求：在 UniDocs 中提供可编辑的海报文档类型，可以参考 Canva。

## 1. 建议与首版目标

新增独立的 **Poster 文档类型**，让用户从模板或空白页开始，编辑文字、图片和形状，借助 Agent 修改内容，并导出可用的海报。海报中的标题、说明、主视觉和装饰始终是独立元素，不能用一张生成图片替代可编辑文档。

建议采用 `doctype-poster`、`view-poster`、`poster-operator` 三包结构，使用独立契约、命名空间和 Operator 身份。可先在约定的开发仓库落地，仓库是否独立不影响文档边界。本次跨仓规划保存在 `output/`，不改变现有 Design 或 PSD。

首版默认：桌面浏览器、中文及中英混排、单页数字海报、sRGB。优先覆盖活动宣传、产品介绍和社交宣传三个场景。以下范围和技术选择是建议，除上述需求外尚非用户逐项确认的要求。

首版成功标准：用户能选一个模板，修改标题、替换并裁剪图片、调整排版、保存正式版本；关闭重开仍可编辑；导出尺寸正确、字体和图片完整的 PNG/JPEG。Agent 能修改指定元素，修改结果仍可继续手动编辑。

## 2. Canva 参考与取舍

参考流程：**选择用途和尺寸 → 模板或空白页 → 替换内容 → 调整布局 → 检查 → 导出**。

2026-10-23 已读取 [Canva Poster Maker](https://www.canva.com/create/posters/) 与 [Poster Sizes](https://www.canva.com/sizes/poster/) 官方公开正文。前者支持模板、拖拽、上传图片、文字与品牌样式、协作、JPEG/PNG 和印刷等方向；后者支持按用途选择固定尺寸。下表中的具体交互、数据结构和分期是 UniDocs 的方案，不是对 Canva 全部功能或套餐的核验。

| 能力 | P0：首版 | P1：后续增强 | 暂不纳入 |
| --- | --- | --- | --- |
| 页面 | 单页、预设尺寸、自定义宽高、背景色、缩放、页面边界 | 多页、系列海报、物理尺寸 | 无限画布作为海报主模型 |
| 模板 | 活动/产品/社交三类，每类至少 2 个自有模板；文字和图片槽位可替换 | 模板搜索、品牌模板、批量填充 | 模板交易市场 |
| 文字 | 独立文本框、中文输入、整框字体/字号/字重/颜色、行距、字距、对齐、换行与溢出提示 | 局部富文本、渐变/描边等文字效果 | 曲线文字、竖排、完整桌面出版排版 |
| 图片 | PNG/JPEG/WebP 上传、替换、矩形裁剪、等比适配/填充、透明度 | 形状蒙版、调色、背景移除、生成图片 | PSD 的复杂修图/混合模式 |
| 元素 | 矩形、圆角矩形、椭圆、线条；填充/描边；图层、组合、锁定、对齐和吸附 | 安全矢量导入、更多图形 | 任意代码组件、交互网页 |
| AI | 基于模板生成可编辑初稿；修改选中文案、样式、位置、图片槽位 | 多方案、视觉闭环检查、多尺寸自动重排 | 首版承诺任意简报都能从零生成高质量版式 |
| 保存与协作 | 本地草稿、正式版本、元素评论、版本冲突保留、历史查看 | 合并辅助、跨设备草稿 | 多人同时拖拽、光标同步、CRDT 编辑 |
| 导出 | 当前页 PNG/JPEG；可重新导入的 `.poster` 文件 | 多页批量导出、PDF、受控 SVG | CMYK、专色、专业印刷交付承诺 |
| 品牌 | 模板配色和内置字体样式 | 租户品牌资产、受控模板和品牌校验 | 首版建设完整品牌管理系统 |

模板和素材使用自有或已授权内容。Canva 的实时协作、AI、品牌库和印刷能力不自动成为 UniDocs 首版承诺；本次未核验 Canva 的套餐、免费额度或当前编辑器全部细节。

## 3. 用户流程与编辑界面

### 3.1 创建与模板

1. 在 UniDocs 创建“海报”，打开可直接编辑的空白页；默认尺寸建议为 1080 × 1440 px。
2. 在 View 中选择预设：方形 1080 × 1080、竖版 1080 × 1440、全屏竖版 1080 × 1920、横版 1920 × 1080，或自定义尺寸。预设是项目建议，不声明为各社交平台的最新规范。
3. 选择模板，或继续使用空白页。模板以确定的版本实例化为普通元素，并分配新 ID；之后编辑不会修改模板。
4. 对非空页面应用模板时预览替换结果，并提供一次撤销。占位图与占位文案在未替换时有明确标记，导出前提醒。

尺寸选择在 View 内完成，不预设平台创建弹窗已经支持海报专属参数。改变页面尺寸默认只改变边界；“按比例缩放内容”是显式动作；智能重排留给 P1。

### 3.2 编辑工作台

| 区域 | 内容与职责 |
| --- | --- |
| UniDocs Host | 文档名称、权限、历史、评论和 Agent 面板；保持平台入口一致 |
| View 顶部 | 撤销/重做、尺寸、草稿与提交状态、“保存版本”、导出；不重复平台分享/权限管理 |
| 左侧资源区 | 模板、文字、形状、上传素材、图层；一个标签激活一种面板 |
| 中央页面 | 明确页面边界、框选、拖动、缩放、旋转、参考线；页面外元素在编辑时可发现，导出按页面裁切 |
| 右侧属性区 | 根据选择显示文本/图片/形状属性；空选显示页面属性，避免与 Host 的评论/Agent 面板同时挤占空间 |
| 底部状态区 | 缩放、适合页面、当前选择；多页导航在 P1 引入 |

核心交互：双击文本进入编辑；中文输入法组合期间不提交半成品；拖拽结束形成一个撤销步骤；替换图片保留框位置和尺寸，重新计算裁剪；组合变换保留子元素。锁定元素仍能在图层面板选中并解锁，不能被拖动或 Agent 普通编辑意外改变。

文本框横向调整触发换行；普通文本框缩放不偷偷改变字号。组合的整体缩放才改变整体视觉比例。超长文字以溢出提示暴露，用户可扩大框、缩小字号或改文案，默认不静默截断。

支持键盘选择、微移、删除、复制、撤销和可见焦点。Canvas 元素通过图层列表及可访问名称提供可操作入口。首版桌面完整编辑；窄屏至少支持查看和导出，不承诺完整触屏编辑。

### 3.3 保存、冲突与 AI

采用“自动保存本地草稿 + 显式保存正式版本”。界面区分“未保存”“本地草稿已保存”“正在提交”“已保存为 vN”“提交失败/版本冲突”，只有收到平台成功响应才显示正式保存成功。

手动操作通过 `host.commitVersion` 提交完整快照，不经过 Agent。提交中仍可继续本地编辑：本次提交冻结快照 A，新增编辑保留为草稿 B；成功后更新基版，不把 B 误标为已经提交。失败保留草稿，不自动覆盖当前版本。

Agent 处理正式版本与评论中的选择位置。若当前有未提交草稿，先让用户保存版本或保留草稿并回到正式版本，再发起编辑请求；不能假定 Agent 看得到本地草稿。首版复用平台现有执行与版本提交方式，执行后展示实际变更摘要和新版本，不额外构造一套审批协议。

并发出现新正式版本时：无本地修改则采用新快照；有修改则保留草稿并标识冲突。P0 提供查看新版本、导出草稿和重新应用修改，不做整页静默覆盖，也不承诺自动合并。

## 4. 当前代码基础与复用边界

| 已核对事实 | 对方案的影响 |
| --- | --- |
| Design 的 `DiagramKind` 只有 architecture/flowchart/wireframe，主体为 Node/Frame/Edge，参见 model.ts（原工作区：`design/packages/doctype-design/src/core/model.ts`） | 海报需要页面、文本框、图片、裁剪等独立语义；不能仅新增一个枚举就视为支持 |
| Design 快照严格为 `source: SBlob + sourceBytes`，契约编号 0，参见 contract.ts（原工作区：`design/packages/doctype-design/src/contract.ts`） | 新海报使用独立契约；保留 `.canvas`、旧 API 与 `unidocs.canvas.*` 的原义 |
| Design 已有拖拽、组合、对齐、草稿及评论位置，参见 Canvas.tsx（原工作区：`design/packages/view-design/src/components/Canvas.tsx`）、document-controller.ts（原工作区：`design/packages/view-design/src/document-controller.ts`） | 可借鉴交互和几何处理；旧的“评论 proposal → Agent”保存路径不用于新手动编辑 |
| Design 的 SVG 导出按元素外接框加边距，并包含 HTML `foreignObject`，参见 export.ts（原工作区：`design/packages/view-design/src/lib/export.ts`） | 不等同于固定页面海报导出；不能直接作为印刷或跨渲染器保证 |
| PSD 字体和文字引擎有可复用经验，但目前排版明确不支持框文字自动换行和复杂文种塑形，参见 layout.ts（原工作区：`psd/packages/doctype-psd/src/text/layout.ts`）、psd-fonts（原工作区：`psd/packages/psd-fonts/package.json`） | 字体资源、许可、覆盖检查可评估复用；不能把现有 PSD 文字引擎当作完整海报排版引擎 |
| 当前 UniDocs 已实现完整快照提交、素材存储、草稿、评论定位，参见 View 协议（原工作区：`unidocs/packages/protocol-platform/src/view.ts`）、Host 实现（原工作区：`unidocs/packages/tenant-portal-webui/src/view/document-host.ts`） | 复用平台的权限、版本、CAS、评论，不另建存储和协作系统 |

本地 Design 依赖 `^0.2.0`，PSD 依赖 `^0.1.0`；UniDocs 源码中若干 Operator 相关 SDK 为 `0.6.0`，`view-client` 为 `0.4.0`。版本并非全包一致。实现前按目标环境核对已发布版本、锁文件和能力，不能机械复制旧脚手架，也不能把本地源码能力视为目标生产环境已部署。

`unidocs/packages/protocol-doctype` 的 README 明确标注部分内容为 draft；本方案以已实现的 document contract、View Host RPC 和 Operator SDK 为接入依据。

## 5. 文档模型与操作契约

### 5.1 快照模型

持久化采用结构化 SValue 场景模型。以下是概念结构，字段细则需要在 M0/M1 中形成可执行 schema；不是已存在的 API。

```text
PosterSnapshot
  schemaVersion: 1
  colorSpace: "srgb"
  pageSize: { width, height }               // 文档坐标单位 px
  pageOrder: PageId[]                       // P0 恰好 1 项；后续多页需新契约验收
  pages: Record<PageId, {
    name, background, childIds: ElementId[] // childIds 顺序从底到顶
  }>
  elements: Record<ElementId, Text | Image | Shape | Group>
  assets: Record<AssetId, {
    blob: SBlob, byteLength, mediaType, width, height
  }>
  fonts: Record<FontId, { family, weight, style, builtinVersion, digest }>

Element 共性
  name, transform: [a,b,c,d,e,f], width, height, opacity, locked, hidden
  slot?: { key, state: "placeholder" | "filled", label }

Text
  text, fontId, fontSize, fill, lineHeight, letterSpacing,
  align, verticalAlign                     // P0 使用固定宽高文本框
Image
  assetId: AssetId | null, fit: "contain" | "cover",
  crop: { x, y, width, height }             // 相对于源图的归一化区域
Shape
  kind: rect | ellipse | line, fill, stroke, strokeWidth, cornerRadius
Group
  childIds: ElementId[]
```

模型约定：

- ID 为稳定、不依赖数组下标的标识。复制模板、元素或后续页面时统一重建引用；移动与改名不改变 ID。父子关系只由 `childIds` 表达，每个元素恰有一个父级，不另存冲突的 `parentId/zIndex`。
- `transform` 是唯一持久化几何变换，映射局部坐标到父级；UI 的位置和旋转由它推导。组合/解组按矩阵组合保持视觉位置，禁止非有限数和不可逆变换；缩放后的宽高仍保持明确的局部含义。
- 图片裁剪不覆盖源资产。`contain` 使用完整源图、居中等比适配并允许框内留白，此时 crop 固定为完整区域；`cover` 使用框内填充，crop 必须位于原图内，且 `(crop.width × asset.width) / (crop.height × asset.height)` 等于目标框宽高比。切换为填充或替换图片时计算新的中心裁剪，用户可继续调整；不另外持久化一套矛盾的图像偏移/缩放字段。
- P0 文本框宽高是明确的固定几何，不提供自动高度；一个框使用一套样式，多个文字层可组合形成不同字号/颜色的标题。内容溢出时提示，不能由 Agent 的估计值悄悄改变选择框和布局。自动高度与局部富文本在后续确定度量权威和契约后引入。
- `slot` 只保留模板槽位和占位状态，不绑定远程模板。`assetId: null` 仅允许用于显式图片占位；普通图片必须引用已存在的资产。修改文案/替换图片时，相关操作明确把槽位标为 filled；重新打开后仍能识别未填项。占位状态不能靠匹配“请填标题”等字符串猜测。
- 内置字体使用稳定版本和摘要。字体字节由受控资源供给；旧文档需要的字体版本必须保留。自定义字体及其 SBlob 生命周期属于 P1。
- 选择框、当前页、缩放、吸附辅助线、加载状态、撤销栈属于 View 会话/草稿状态，不进入正式快照。版本号和访问权限归平台管理。
- 正式资产引用必须是 SDK 的真实 `SBlob`；普通 JSON 的 `"hash"` 字符串不能冒充 SBlob。Schema 应描述 blob 类型、大小及其配对字段，确保平台能遍历并保留资源。

工作草稿采用独立的 `PosterDraft` 编码：场景引用稳定 AssetId，本地待提交资产表保存字节与元数据，不伪造 SBlob。保存正式版本时先物化资产，再构造符合 `PosterSnapshot` schema 的完整快照；图片尚未上传并不妨碍本地编辑和草稿恢复。

空白 `initialSnapshot` 只含一个空页，`assets/fonts/elements` 为空，不携带租户 CAS 引用，也不含用户身份。这解决全局注册初始快照不能引用某租户素材的问题。

模板素材来自受控的版本化文件和摘要。手动实例化先把字节放入本地资产表，再按保存链路写入当前租户；Agent 实例化使用当前租户的 `makeSBlob` 写入素材，随后提交完整快照。两端都不得复制模板提供方的租户 SBlob。P0 不要求建立在线模板服务，可随产品制品提供首批模板。

### 5.2 操作与验证

View 和 Agent 共享纯 TypeScript 操作核心及验证器：`addElement`、`updateText`、`updateStyle`、`setTransform`、`replaceImage`、`setCrop`、`reorderElements`、`groupElements`、`ungroupElements`、`deleteElements`、`setPageSize`、`instantiateTemplate`。这些是建议内部操作，不另造平台 HTTP 编辑协议。

每批操作先校验所有引用、类型、锁定状态、页面归属和容量，再原子应用；一项失败不部分提交。未知元素类型/契约版本明确报错。装饰性重叠允许存在，排版检查只报告文字溢出、缺字、素材缺失、非法裁剪等确定问题，不直接套用图表的“元素重叠即错误”。

建议位置契约：`unidocs.poster.elements/v1`，payload 包含 `pageId` 与 `elementIds`；配合平台的 `documentContractIdx` 和评论 `baseVersionIdx`。View 实现 `focusLocation`、`resolveLocations`、markers 和可读标签。元素已删除时返回未找到，不能把评论漂移到碰巧处于同一坐标的其他元素。

平台 schema 校验负责持久化形状与资源约束；语义验证器负责场景引用、变换和编辑规则。导入、View 加载与 Operator 输入都执行验证，不能把前端禁用按钮当成可信验证。

## 6. 工程方案与平台接入

### 6.1 包职责与渲染选择

| 包 | 内容 |
| --- | --- |
| `@unidocs/doctype-poster` | snapshot/location schema、空白初始快照、场景模型、操作、验证、模板实例化、原生格式与 Agent 工具 |
| `@unidocs/view-poster` | React 编辑器、字体与图片加载、交互/缩略图入口、Host 适配、浏览器渲染和导出、Type Card |
| `@unidocs/poster-operator` | Operator discovery、认证、Agent session、平台与 CAS 接入；不维护另一份文档数据库 |

建议首版使用 **React + Konva** 编辑与浏览器导出，独立场景模型作为唯一数据源；工作区 `canvas/web` 已使用此技术，可参考交互实现。不能直接持久化 Konva 节点 JSON，也不因采用同一渲染库而依赖旧 Canvas 服务。

编辑画布、缩略图、PNG/JPEG 导出共用同一场景构建入口；导出使用离屏渲染，移除选择框和辅助线，等待图片解码及指定字体加载完成，再按页面边界裁切。文本编辑使用 HTML 输入层，退出编辑后回到相同的画布排版结果。

必须在真实 UniDocs View 沙箱中验证：目前 iframe 使用 `sandbox="allow-scripts"`，具有 opaque origin。字体通过 bundle 中受控资源或字节加载；文档素材经 Host 获取字节后解码，验证字体/CORS 加载与 Canvas 可导出性；下载走 Host。独立开发页面正常不代表沙箱中也正常。

M0 先验证中文输入、换行、字距、旋转、裁剪及字体加载后的屏幕/导出一致性，再锁定此选择。首版不承诺不同操作系统逐像素一致；不提供 Worker 端图片渲染。若后续需要服务器预览、矢量 PDF 或更强排版，再单独评估共享排版/字形渲染方案，避免首版同时维护两套结果不同的渲染器。

### 6.2 保存链路与资源恢复

```mermaid
flowchart LR
  A[模板或上传素材] --> B[View 可编辑场景]
  B --> C[本地草稿与未提交素材字节]
  B --> D[Host storeBlob]
  D --> E[Host commitVersion 完整快照与基版]
  E --> F[Platform 校验并保留 CAS 引用]
  F --> G[正式版本与历史]
  G --> B
  G --> H[Operator Agent 类型化操作]
  H --> F
```

1. 上传图片时先检查格式、解码尺寸和资源预算，统一 EXIF 显示方向并确定 sRGB 处理规则；记录规范化后素材的尺寸、字节和摘要，裁剪坐标以该图像为准，预览与导出不得重复应用方向。使用本地字节预览，并将场景与素材字节保存进草稿。P0 不从任意 URL 热链素材，不接受活动 SVG/HTML。
2. 保存版本时先用 `host.storeBlob({ purpose: "document_content", ... })` 写入必要素材，通过 SDK 转成快照中的 SBlob；再调用 `host.commitVersion({ snapshot, baseVersionIdx })`。CAS 返回的元数据要与素材记录一致。
3. 素材上传目前只有租约，正式版本接受后才 retain。草稿不得只保存新素材的 CAS hash；恢复时使用本地原字节，必要时重新上传。上传但尚未提交的资源也不假定已经加入 `host.readBlob` 的读取白名单。
4. 已提交素材由当前快照经 Host 读取。草稿以及承诺恢复的撤销/重做记录依赖的全部素材都要有本地字节，包括曾经提交、后来被当前快照移除的图片；清理内存前完成落盘。Host 的素材白名单只在当前会话累积，刷新后恢复旧草稿不会自动放行旧 hash。资源占用计算涵盖这些字节；遇到预算限制先提示，不静默删撤销记录或图片。
5. `baseVersionIdx` 是相等锁。409 或响应丢失时保留草稿并读取当前版本核对结果，禁止只更新基版数字后盲目重提。Host 当前方法未暴露可跨重试复用的提交幂等键，不能假定每次重调都会去重。
6. 原位更新先协商 Host/View 双方的 `inPlaceVersionUpdates` 能力；有未提交修改时报告仍显示的旧版本，不宣称已渲染新快照。能力不可用时按 Host 重载流程恢复草稿。正式版本回退可能使当前版本号下降，不能只处理递增更新；历史与缩略图只读，Host 和服务端均执行权限边界。

现有平台量化边界：draft-store.ts（原工作区：`unidocs/packages/tenant-portal-webui/src/view/draft-store.ts`） 中草稿 `bytes` 上限为 8 MiB；`state` 按 `JSON.stringify(state).length ≤ 8 × 1024 × 1024` 检查，是 JavaScript 字符串长度而非 UTF-8 字节。两者保存于浏览器 IndexedDB；document-host.ts（原工作区：`unidocs/packages/tenant-portal-webui/src/view/document-host.ts`） 下载上限 16 MiB。清理浏览器数据或更换设备不能依赖本地草稿恢复，必须在产品状态和错误提示中如实表达。

### 6.3 初始资源预算

以下是与现有 Host 边界配合的**建议起始限制**，不是已测得的性能；M0 测量后才能确定上线配置。

| 项目 | P0 起始预算 | 超限处理 |
| --- | --- | --- |
| 页面与元素 | 单页；每边 64–4096 px；最多 200 个元素，组合深度 ≤8 | 创建/导入前说明限制，不截断内容 |
| 图片 | 单图 ≤5 MiB、解码后 ≤16 MP；文档与本地撤销涉及的独立素材合计 ≤6 MiB | 提供用户选择的压缩/缩小或取消，不静默改变素材 |
| 草稿 | 场景、元数据与本地素材合并后必须小于 8 MiB；`state` 只存轻量 UI 状态 | 停止新增会超限的内容，保留当前工作并提供保存版本/导出路径 |
| 栅格导出 | 1×/2×；最终图像 ≤16 MP，编码文件 ≤16 MiB | 提示调整倍率或选择 JPEG；不偷偷降低清晰度 |
| 原生文件 | `.poster` 文件 ≤16 MiB，并限制解包后的素材总量、文件数和结构大小 | 在应用到当前文档前拒绝，现有文档不变 |

预算要按真实编码后草稿字节检查，不能以 JSON 字符数估算。图片解码内存另设总预算，并按需释放非活跃位图；6 MiB 的压缩文件不意味着只占 6 MiB 内存。若业务需要更大文档，先规划 Host 草稿/下载协议及资源生命周期扩展，不绕过现有检查。

### 6.4 导入、导出与注册

`.poster` 建议为 ZIP 容器，含 `manifest.json`、场景、素材文件及校验摘要。便携格式中的资产路径由 manifest 描述，导入当前租户后重新存储并构造 SBlob；文件不能携带凭据，也不能依赖原租户 CAS 地址。字体记录固定版本，导入时不可用则明确报错或让用户选择替换，不静默换字体。

导入先完成版本、引用、路径、大小和解码校验，再一次应用到本地场景；拒绝路径穿越、重复路径与解压后超限。导出原生文件时可写入本地草稿内容，并在交付界面标明来源是“当前草稿”还是“正式版本 vN”。

PNG 支持透明背景；JPEG 必须使用明确的背景色。输出像素尺寸与当前页面、倍率一致，等待字体和素材后才产生文件。缺字、未完成输入、解码失败、超限分别给出可操作错误。A4/出血/DPI/PDF 留在 P1：A4 是 210 × 297 mm；300 DPI 对应约 2480 × 3508 px，不能只加 DPI 标签就宣称提高分辨率或达到印刷标准。

注册产物为 contract（snapshot/location schema + initialSnapshot）、Type Card bundle、View bundle 和 Operator URL。使用独立 `unidocs.poster.*` 命名空间及 Operator 身份，契约编号与平台注册结果一致。按当前 Operator 接入指南（原工作区：`unidocs/docs/operator-onboarding.md`） 和 0.6 升级说明（原工作区：`unidocs/docs/operator-0.6-upgrade.md`） 验收；新 Operator 使用自身身份签名密钥和平台短期 CAS capability，不复制旧 `OPERATOR_CAS_*`/共享 Agent token 配置。

首版登记、绑定和部署属于后续实施工作；这份规划不触发生产变更。

## 7. Agent 能力设计

| 工具组（建议名称） | 可执行范围 |
| --- | --- |
| `inspect_document / inspect_selection` | 读取页面、元素、文本、素材元数据和精确 ID；返回能力及资源限制 |
| `list_templates / instantiate_template` | 按场景取模板、填充文案/图片槽位，生成可编辑场景 |
| `apply_operations` | 批量应用第 5 节操作；锁定、资源预算与引用校验同手动编辑 |
| `check_document` | 缺字、文本容量/溢出、素材缺失、裁剪和页面边界检查；标明哪些只是估计 |

首版 Agent 是模板驱动和结构化编辑，素材来自模板或用户已提供的资源。日期、价格、地址等未给定内容使用可识别占位，不编造；缺图时保留显式占位并说明。用户要求“只改标题”时只修改对应元素，不顺便重排整页或解除锁定。

Operator 没有浏览器排版环境，不能伪称已经看过最终像素；文字精确溢出与导出检查以 View 的实际字体度量为准。P0 的 Agent 可给出结构检查和预估，最终视觉预览由 View 展示。将来增加截图反馈或服务端渲染时，再设计平台媒介通路与能力声明。

Agent 每次尝试读取最新正式版本，以该版本作为提交基线。当前 SDK 对提交竞争支持有界重读、重新计算和重提；沿用此行为，不把旧快照换一个基版数字后直接重提。目标元素已删除或用户意图不再成立时停止本次修改并报告，超过重试上限则报告失败。变更摘要来自实际操作结果，不能报告未生成的图、未执行的导出或未完成的保存。

## 8. 实施阶段与验收

按依赖拆分里程碑，不在缺少人力和性能测量时给出固定日历工期。M0 通过后，核心模型、View 交互和接入脚手架可以并行；集成验收必须针对同一契约和实际运行环境。

| 阶段 | 交付 | 退出标准 |
| --- | --- | --- |
| M0：技术与接入验证 | 最小页面、中文文本、图片裁剪、字体加载、PNG；核对目标 SDK/Host | 在真实 iframe 沙箱完成字体/素材加载、Canvas 导出及 Host storeBlob → commitVersion → 重开；中文输入可用；记录资源/渲染测量及选型结论 |
| M1：模型与素材 | 三包骨架、schema、原子操作、初始快照、素材/草稿恢复、原生格式 | 非法引用/超限被拒；同一内容导出导入后语义等价；新租户空白创建不依赖别的租户 |
| M2：编辑闭环 | 文本、图片、形状、图层、组合、撤销、至少 6 个模板、PNG/JPEG | 从模板到保存重开再到导出完整可用；输入法、裁剪、字体和错误恢复验收通过 |
| M3：平台与 Agent | 评论定位、历史只读、冲突处理、模板与局部编辑工具、物料注册 | 手动与 Agent 编辑可交替；旧基版写入被拒且草稿保留；真实测试环境注册、权限和引用保留通过 |
| P1：扩展 | 多页/品牌/智能尺寸/更丰富文字；按需求选择 PDF 或 AI 图像能力 | 各项独立契约与导出/协作验收，不凭首版架构推定已经支持 |

首版必须通过的验收案例：

1. **编辑与重新打开**：用模板制作包含中文标题、段落、裁剪图片、透明形状和旋转组合的海报；保存、关闭、重开后内容和层级一致且可编辑。
2. **输入与文本边界**：中文输入法、粘贴、多行、长英文、标点换行、缺字；无丢字、半次输入提交和未提示截断。对复杂文种/emoji 的支持范围记录实测结果，不能默认为覆盖。
3. **几何与撤销**：移动、缩放、旋转、组合/解组、层序、锁定及图片裁剪；一轮交互可撤销并正确重做，源图片不因裁剪被改写。
4. **草稿恢复**：新增图片但未提交，关闭重开；模拟 CAS 上传租约失效，仍能由本地字节恢复并重新上传。另测“保存含图版本 → 删除图片再保存 → 刷新 → 恢复旧草稿/撤销”，不依赖新会话未放行的旧 hash。IndexedDB 失败、存储配额不足和草稿超限时不显示保存成功。
5. **并发**：两个 View 从同一基版编辑，先提交成功，后提交收到冲突且保留草稿；原位更新不覆盖脏状态。另测提交响应丢失和提交中继续编辑。
6. **正式资源保留**：通过真实 Platform/CAS 检查提交后图片可读、历史版本可读；未提交上传按平台租约回收，不用 mock 代替这项集成验证。
7. **权限与位置**：只读/历史/缩略图不能保存；越权资源读取被拒；元素评论能定位，删除元素后明确失效；模板跨租户实例化不引用原租户资源。
8. **输出**：PNG/JPEG 的像素尺寸、背景、透明度、裁剪与页面正确；字体/图片未就绪不会导出空缺；原生文件往返保持可编辑语义；超限/损坏文件失败时原文档不变。
9. **Agent**：“只改标题”只变更目标；长文案和缺图产生提示；锁定元素不变；并发基版冲突不覆盖他人版本；结果为可编辑元素而非整页位图。
10. **交付与兼容**：contract/Type Card/View/Operator 注册闭环通过；现有 Design 的 `.canvas` 文档、身份和契约未变；普通用户完整创作路径通过人工验收。

性能建议目标：固定参考设备与浏览器，在 1080 × 1440、100 元素、10 张已解码图片的场景下，持续拖动的帧耗时 p95 ≤33 ms；资源已缓存的打开时间 ≤2 s，1× 导出 ≤5 s。分别记录冷启动、网络、字体和图片解码时间。这些只是 M0 起始验收目标，尚未测量，也不是对现有实现的性能结论。

实现阶段运行所属包的 build、类型检查、单元和必要集成测试；显式覆盖测试文件的类型检查。增加真实浏览器流程和渲染基准样本，避免仅凭编译或 mock 判定图片/字体/CAS 链路通过。本文档本身只做资料、链接和一致性检查。

## 9. 实施前需要定下的事项

本稿给出可继续推进的默认方向，以下事项在对应阶段冻结，不阻止本次规划交付：

- **落地仓库与产品名称**：默认独立 Poster 文档类型和三包；是否放入新的 `poster` 仓库由项目组织决定，不改动旧 Design 的含义。
- **目标环境**：核实目标 Platform 已部署 `commitVersion`、`document_content` 和 0.6 CAS capability；核对 SDK 实际发布/解析版本及 View 协议。发现缺失时单列平台适配依赖。
- **渲染与字体**：M0 验证 React/Konva 路径；选择并记录中文/拉丁字体覆盖、字重、许可、资源版本和缺字策略。复用 PSD 字体须先确认发布方式，不直接耦合旧 PSD SDK。
- **模板与容量**：首批 6 个模板的具体内容、图片来源和内置字体名单需确定；根据真实素材测量校准资源预算，不能未经测量放大上限。
- **后续优先级**：根据用户需求在多页、品牌、AI 图像和打印 PDF 中排序。若首发必须支持印刷或多人实时编辑，需要重新评估首版范围与平台依赖。

## 10. 依据与核验范围

- Canva 官方公开资料：[Poster Maker](https://www.canva.com/create/posters/)、[Poster Sizes](https://www.canva.com/sizes/poster/)，核验日期 2026-10-23。未访问用户设计；未进行 Canva 编辑器逐项实操。
- 本地代码：`design`、`psd`、`unidocs` 当前工作副本。Design 工作树审查时干净；本次未修改任何应用代码。
- 平台参考：operator-onboarding.md（原工作区：`unidocs/docs/operator-onboarding.md`）、operator-0.6-upgrade.md（原工作区：`unidocs/docs/operator-0.6-upgrade.md`）、View RPC（原工作区：`unidocs/packages/protocol-platform/src/view.ts`）、Host 实现（原工作区：`unidocs/packages/tenant-portal-webui/src/view/document-host.ts`）、草稿实现（原工作区：`unidocs/packages/tenant-portal-webui/src/view/draft-store.ts`）。
- 复用参考：Design README（原工作区：`design/README.md`）、Design contract（原工作区：`design/packages/doctype-design/src/contract.ts`）、PSD 文字排版（原工作区：`psd/packages/doctype-psd/src/text/layout.ts`）、Canvas Web 依赖（原工作区：`canvas/web/package.json`）。

本文区分已有能力与建议方案；没有运行应用测试、制作 UI 原型、注册新类型或部署服务，也不声明目标生产平台已经满足所有接入条件。
