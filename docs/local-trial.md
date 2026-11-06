# 本地 UniDocs Host 与 Poster 试用

本仓库的构建和单元测试使用固定版本的公开 SDK 包及仓库内补丁，不依赖相邻的 UniDocs 工作副本。真实 Host/CAS 集成单独准备在忽略目录 `.local/upstream/unidocs`，使用固定的上游版本和兼容补丁。历史试用的服务、数据库、模型配置和验收报告没有迁入；本文中的命令从当前仓库创建新的本地环境。

## 安装和启动

需要 Git、Node.js 24（`>=24.14.0 <25`）和 pnpm 11.25.0。从仓库根执行：

```powershell
pnpm install --frozen-lockfile
pnpm exec playwright install chromium firefox webkit
pnpm build
pnpm prepare:host
pnpm dev:local
```

`prepare:host` 准备独立的固定版本 UniDocs Host；首次执行需要网络、依赖安装与 Portal/CAS 页面资源构建。SDK 包与 Host 分别固定版本，后续升级应同时验证 SBlob 保存、Agent 保存交接和恢复重开协议，不能仅更新其中一侧。已有受管 Host 与新补丁不符时，先保留旧目录，再重新准备；脚本不会重置已有修改。

已有目录对应旧版补丁时，使用新名称准备，并显式选择运行目录：

```powershell
pnpm prepare:host --name unidocs-m8-local
pnpm prepare:host --name unidocs-m8-local --check
$env:UNIDOCS_ROOT = (Resolve-Path -LiteralPath '.local/upstream/unidocs-m8-local').Path
```

名称必须以 `unidocs` 开头，目标只能位于 `.local/upstream/` 的直接子目录。准备器拒绝别名、暂存修改、不同基线及部分补丁，不会重置旧树，也不根据 `UNIDOCS_ROOT` 选择写入目标。`patches/unidocs-host.json` 的有序补丁依次应用，后项覆盖重叠路径的结果摘要；有序组合身份与旧版单补丁摘要分开记录。生成页面资源及最终源码核对完成后才原子写入对应名称的收据。

`dev:local` 使用本地真实 Platform、CAS、Portal 和 Poster Operator，经 Admin API 注册契约、Type Card 与 View，校验 ES256 Operator 身份后输出 `READY` 文档 URL。默认 Portal 为 `http://127.0.0.1:8895/portal/`。在运行终端按 Ctrl+C 停止服务。

WebKit 在本地 HTTP 下不会发送 Host 所需的 Secure 会话 Cookie。跨浏览器验收需显式启用本地 HTTPS，并按当前补丁清单重新准备 Host：

```powershell
$env:POSTER_LOCAL_HTTPS='1'
pnpm dev:local
```

此模式需要 OpenSSL；Windows 会依次查找 PATH 和 Git for Windows 的 `C:/Program Files/Git/usr/bin/openssl.exe`。Portal、Bundle 和 CAS 的 HTTPS 端口分别是其原端口加 20000，并叠加 `POSTER_PORT_OFFSET`；默认 Portal 为 `https://127.0.0.1:28895/portal/`，CAS 为 `https://127.0.0.1:51094`。浏览器获取的资源授权使用该 HTTPS CAS 地址，Operator 监听和 TLS 网关转发后的内部套接字仍为回环 HTTP。每次启动生成有效期两天的随机自签证书，证书和私钥仅写入 ignored 的 `.local/tls/acceptance-*`，正常清理时删除。程序接口可用 `startPosterStack({ https: true })` 显式选择此模式。

自动化浏览器只在验证注册收据中的模式、证书摘要和三个固定回环来源后，才为本轮专用上下文启用自签证书例外，并将该策略写入证据。Node/workerd 添加本轮证书信任且继续检查证书与主机名；不修改系统信任，不降低 Host 的 Secure/HttpOnly/SameSite Cookie 或 CSRF 规则。手动访问自签地址时浏览器可能显示证书提示。关闭此模式可删除 `POSTER_LOCAL_HTTPS` 或设置为 `0`。

启用此模式时，Host 运行时内部对配置中精确 CAS origin 的请求通过同实例的 CAS 服务绑定传输，保留 URL、请求头、正文流和 CAS capability 校验，减少本地网关的额外 TCP/TLS 回环。浏览器仍经 HTTPS 网关访问真实 CAS；其他来源及独立实例中的 Poster Operator 仍走网络。该路由不重试失败请求，也不改变默认 HTTP 或生产部署配置。

HTTPS 网关为每个固定上游保留最多 8 个空闲连接。复用期限从每次请求开始计算为 4 秒；响应处理延迟会减少剩余保留时间，下一次派发前还会检查过期连接。该期限只控制后续复用，不中断活动上传或 SSE，也不重放失败请求。最新验证状态见[优化台账](optimization-plan.md)。

本地开发身份来自 UniDocs 的 localhost 开发模式。文档、签名密钥和注册记录保存在 `.local/dev/`，停止进程不会删除它们。保留该目录可在下一次启动时继续使用既有本地状态；不要提交或共享私钥、数据库和原始服务日志。启动命令会新建一个验收文档，原有文档保留。

若默认端口占用，启动前设置偏移；所有配套端口一同平移：

```powershell
$env:POSTER_PORT_OFFSET='200'
pnpm dev:local
```

如需接入自己准备的兼容 Host，可以显式设置：

```powershell
$env:UNIDOCS_ROOT='C:\path\to\compatible-unidocs'
pnpm dev:local
```

`UNIDOCS_ROOT` 只选择本地平台运行时，不替换本仓库安装的 SDK。该 Host 必须具备配套 SBlob/CBOR 传输与 `prepareForAgent` 能力，并完成其依赖和页面资源构建。此配置不会自动修改外部工作副本。

## 编辑、保存和 Agent 交接

餐饮食品图库在「素材」面板自动显示 243 张已验收素材，可筛选、预览、点击或拖入。`pnpm build` 准备独立图片资源，`pnpm dev:local` 配置经过授权的 Host 目录读取通道；用户无需选择 ZIP。已保存的图片通过文档 SBlob 重开。构建、来源及兼容要求见 [餐饮图库说明](food-dining-assets.md)。

- 空格 + 拖动、中键拖动或 H 手形工具平移工作区；Ctrl/⌘ + 滚轮缩放，底部“适合页面”复位。
- 双击文字编辑；角点等比缩放字号，侧边手柄调整文本框换行。模板、组件和图片保持独立图层。
- 点击「设计检查」查看全篇问题，点击结果自动切到对应页面并选中元素。v4使用与画布、SVG相同的固定字形布局检查缺字和文字溢出；旧版继续区分浏览器实测与结构容量估计。没有告警不代表文案和视觉质量已验收。
- “保存版本”成功提交后才形成正式版本；本地草稿、未完成保存和正式版本在界面分别显示。
- 状态条列出当前草稿页数、正式版本及其页数。Agent 读取完整正式快照与有序页面目录，不直接读取浏览器草稿。
- “保存并批注本页”先提交整个设计，再以稳定页面 ID 和元素位置创建批注；整篇批注不隐含当前活动页。

支持保存交接的 Host 在运行 Agent 前等待旧保存、提交较新编辑并核对正式版本。文字输入未完成、草稿恢复未完成、保存失败、冲突或连接变化都会阻止启动并保留草稿。准备期间暂停编辑；交接完成后的新编辑仍是新草稿。旧 Host 需要先手动保存，本流程不提供跨客户端编辑锁或多人实时合并。

M6 增加 v4 的[三方合并与恢复审查](merge-recovery.md)：先保留完整源包，再由支持 `recoveryHandoffV1` 的 Host 受控打开正式最新版本、回读持久化选择并确认提交。未知结果会暂停重复保存和 Agent；当前正式内容核对必须明确确认，恢复记录仍保留在当前浏览器配置中。

保存作品不会重放已经获得 Agent 回复的批注。如果 Agent 之前因缺少页面等原因作答，保存修改后应追加回复或新建批注；只有未被确认处理的失败请求才能直接重试。

## 旧版文档与 v4 迁移

新建 v4 文档最多 2,000 个元素、20 页，每页独立尺寸，并支持[富文本、字体及视觉编辑](v4-design-tools.md)。原有v1/v2/v3继续按冻结契约编辑和保存；v1限制200元素，v2/v3限制2,000元素，v1/v2仍使用统一页尺寸。重新启动本地栈会为变化后的契约注册独立类型，仅为经实际 Host 契约核对的旧类型安装兼容 View/Operator，不覆盖其契约，也不重新启用已停用的类型。未知旧类型保留注册和View，当前Operator明确拒绝未知类型，不能承诺其旧服务仍在同一端口运行。验证与合并状态见[实施台账](optimization-plan.md)。

打开「容量与迁移」可查看元素、页数、当前及历史图片与字体、草稿包及正式版本预算。当前内容与完整历史保留的图片、字体共用6 MiB原始字节预算；草稿 ZIP 上限仍为 8 MiB，Host 单次下载上限仍为 16 MiB。正式内容可读取但草稿无法生成时，会显示未压缩内容大小和具体原因；这时不能把该数字当成可保存 ZIP 的大小。

要保留完整历史，将旧文档中的「恢复包」下载到本地，在目录创建新版 Poster，打开「容量与迁移」导入 `.poster-recovery`。目标必须没有未保存编辑和撤销历史；导入保留源内容、图片/字体、撤销/重做及来源信息，继续使用目标自身的正式基版。向v4迁移须预览并确认，新字形排版可能改变换行或位置；取消保留目标内容。检查完成后点击「保存版本」，Host提交成功才成为正式版本。原生文件、跨项目粘贴和组件同样要求迁移审阅；降级和未知版本拒绝。v1/v2的统一尺寸迁入每页，旧来源和完整历史保留。当前恢复包封装版本3与场景版本4分开；旧封装1/2继续显式读取。

部分旧草稿可能遗漏仅被已保存场景引用的图片；只有来源文档当前授权的正式基版、场景和素材全部吻合，才能补齐这些字节。版本不符、未知格式或恢复失败时保留原始包，使用「下载原始草稿」获取逐字节备份，不把来源文件中的文档标识当成素材授权。

旧文档依赖浏览器自动回退字体的文字，迁入v4后可能缺字。可以取消并继续使用旧版，或确认后按「设计检查」定位文字，为相关分段选择覆盖字符的字体，再重新检查和导出。缺少字体源字节属于资源错误，不能靠系统字体补齐；具体范围与大型旧文档验收限制见[设计工具说明](v4-design-tools.md)。

## 多尺寸页面与调整预览

v3/v4 文档可同时包含方形、横版和竖版页面。在页面条选择目标页并取消元素选择，右侧“调整页面尺寸”可选择当前页、所选页或全部页，设置目标宽高及只改画板、等比适配、自适应三种模式。“新页面默认宽度/高度”仅控制之后添加的空白页，不改变已有页；复制页面保留源页尺寸。

自适应预览使用实际图片和字体，可设置标题/正文最小字号、元素角色、锚点与固定边距。先“生成预览”，检查前后图及可定位的问题，再“应用尺寸”；多个页面的修改作为一次撤销。一次检查全部所选页面，对比图每组显示最多 4 页，可翻组查看。新增或加重的重叠按元素汇总，显示实际重叠对数；提示每组最多 50 条，可逐组定位。取消不修改设计。锁定树保持原样，无法满足的约束会明确列出；文字不拉伸、不截断，真实溢出仍会阻止导出。修改设置、编辑内容、保存、连接变化或输入未完成会使旧预览失效，需要重新生成。

v3/v4 点击模板卡片进入详情，模板替换默认采用源尺寸，可显式选择保留当前页尺寸并居中等比适配。详情主图使用所选策略及当前目标页生成实际替换预览，预览就绪后可点击“替换当前页”；设计、设置或连接变化后旧预览失效。模板插入保留源页面各自的尺寸，替换受锁定或容量限制时仍可执行合法的添加操作。PNG/JPEG、SVG、PDF 和原生文件均按每页实际尺寸处理；2× 栅格输出仍受 16 MP 上限约束。

## 图片、字体与多页 SVG

上传 PNG/JPEG/WebP 时，方向及色彩校验通过的原图保留完整字节。EXIF 方向、未知色彩配置等需要处理时，会先显示转换选择；也可在「上传」勾选「上传前调整尺寸和压缩」，主动选择输出格式、质量和最大边长。转换统一为 sRGB，JPEG 透明区域填成白色，取消不会修改设计。处理期间如果切页、切换会话或修改设计，会拒绝把结果写入过时目标。

旧版浏览器渲染按需加载字体和回退字重；v4使用固定排版引擎与文档明确指定的字体实例，不依赖设备字体或浏览器自动回退。空白页无需载入整套字体。图片解码与调色结果共享并有界回收；切页保留稳定画布。资源未就绪时不能进行依赖这些资源的文字检查，失败时显示具体错误和重试入口。目录封面由构建时的真实渲染器生成，模板详情仍可逐页查看。

成功生成的页面缩略图按实际内容复用，撤销、重做可使用已有结果。缩略图缓存、尺寸调整对比图与模板替换预览共用32项、8 MiB名义UTF-16字符串和400万输出像素预算；活动操作输出先释放可回收缓存，仍超限则明确拒绝。超大缩略图单项仍正常渲染，只是不缓存。命中前核对页面实际内容、本页使用的图片和用户字体字节身份、字体就绪版本；未命中时完整准备资源，异步完成后再次核对内容。主动重试会重新生成，最后一个缩略图预览卸载时释放缓存，关闭或替换操作预览时释放对应输出。上述计数覆盖缓存及操作持有的字符串与图像所代表的像素，不包含已被React/DOM保留的缓存淘汰图或浏览器额外分配，不能当作浏览器总内存上限。

多页SVG先验证全部所选页面，固定发起导出时的内容；确认后逐包生成，并核对页面摘要与预检结果。包大小按实际ZIP字节核算，每份SVG均自包含：v1/v2/v3嵌入字体，v4保存共享排版产生的字形路径，图片始终内嵌。v4文字继续编辑须保留原生文件。超过Host单次16 MiB或需要按工作预算拆分时，先显示各包页码与大小，再确认顺序下载；部分失败会列出已完成数量。64 MiB生成预算覆盖文字/路径展开及调色图片编码后的字节读取，单页仍超限时需降低资源量。

PDF 保留支持的矢量图形及 v4 文字轮廓，旧版文字和不支持的效果按设置 DPI 栅格化。区域包括相交的完整图形，重叠链可能扩大到整页；预检显示覆盖率、源图有效 DPI、物理尺寸及每批页码。屏幕/印刷准备预设、出血、裁切标记、RGB 色彩限制及取消语义见[PDF 输出说明](pdf-export.md)。PDF 使用单独的64 MiB显式工作预算，包含其已计量的Konva画布 backing；单文件仍受Host的16 MiB限制。M5 当前验收和合并状态见[优化台账](optimization-plan.md)。

资源计数覆盖应用持有的解码原图、调整画布、预留像素、调整 ImageData、显式上传/导出/预览输出画布及压缩字节快照；不包含浏览器解码器、GPU 副本、字体内存和 Konva 内部 stage/layer/export 画布，因此不代表浏览器总内存或所有画布的硬上限。

## 可选模型配置

手动编辑不需要模型密钥。若要执行真实模型轮次，将 `packages/poster-operator/.dev.vars.example` 复制为同目录 `.dev.vars`，填写自己的 `LLM_PROVIDER`、`LLM_API_KEY`、`LLM_BASE_URL` 和 `LLM_MODEL`，然后重启本地服务。也可通过环境变量传入相应配置。文件及凭据均不得提交。

仓库没有预置 Aerial 服务、模型凭据或后台启动器。缺少模型配置时，Agent 调用会明确报错；自动化 E2E 的通过也不等于已验证某个外部模型。

## 验证

`test:e2e` 依次运行 Chromium、Firefox、WebKit 三个桌面槽，均执行完整桌面业务及键盘清单。`browser-matrix.json` 使用 version 2、`scope: desktop-web`；手机和平板适配延期，旧 390×844、820×1180 和九槽诊断保留为历史记录，不计为通过，也不阻塞本轮交付。根目录的 `.local/e2e/browser-matrix.json` 汇总三个桌面槽，Chromium 桌面报告仍为 `.local/e2e/report.json`，其余报告位于 `engines/`。任一必需桌面浏览器、槽位或证据缺失均使矩阵失败；不能只看单个 `report.json` 认定整轮通过。

非Chromium引擎也可使用匹配版本的 Playwright 远端运行器，配置 `POSTER_FIREFOX_ENDPOINT` / `POSTER_WEBKIT_ENDPOINT` 及相应的 `POSTER_FIREFOX_IDENTITY_FILE` / `POSTER_WEBKIT_IDENTITY_FILE`。身份文件必须记录实际引擎、版本、平台、架构、Playwright版本和可执行文件摘要。连接地址可能含秘密，只能保存在本机ignored目录或进程环境。Windows Chromium仍是固定像素基线；跨平台引擎独立记录浏览器进程身份和同引擎对照，不以不同操作系统的字形栅格差异替换原基线。使用远端运行器须先确认loopback、opaque沙箱、上传与下载可用，再执行真实Host流程；运输预检不代表业务通过。

桌面中文组合事件的自动化注明合成范围；物理中文输入法和屏幕阅读器尚未验收。系统软键盘、触摸与真机适配属于延期的移动端范围，旧浏览器尺寸模拟不能代表真机通过。原生存储故障组件明确保留 `fullHostE2e:false`，不计作完整Host流程。trace、失败截图、原始日志和服务状态属于本机诊断文件，不能直接作为公开报告附件。

定位跨上下文的 Chromium 网络失败时，可显式设置 `POSTER_E2E_NETWORK_DIAGNOSTICS=1`；默认关闭（也可设 `0`），其他值会被拒绝。该开关仅由 E2E 读取，使用 Chromium 默认捕获模式，不进入性能启动器。日志在浏览器关闭后检查并计算摘要，保存于本轮 `.local/` 私有目录的 `chromium-netlog.json`，已有文件不会覆盖；缺失、空文件或收集失败不能生成通过记录。原始 NetLog 仍可能包含敏感 URL 和请求信息，不得公开；HTML 仅标明已启用 E2E 网络诊断。该选项不改变业务断言、网络策略或错误门禁，也不代表网络根因已经修复。

PDF 回归还需要 Python 3、`tests/pdf/requirements.txt` 中固定版本的 pypdf/Pillow，以及 Poppler 的 `pdftoppm`。这些工具独立解析和渲染真实导出文件，不进入 View 产品包。将可执行文件加入 PATH，或配置 `POSTER_PYTHON` / `POSTER_PDFTOPPM`；Windows 的 WindowsApps 占位命令不能代替实际 Python。使用自己的实际安装路径，例如：

```powershell
$env:POSTER_PYTHON='C:\path\to\python.exe'
$env:POSTER_PDFTOPPM='C:\path\to\pdftoppm.exe'
& $env:POSTER_PYTHON -m pip install -r tests/pdf/requirements.txt
```

缺少工具、解析器修复警告或渲染错误会使验证失败。解析器的结构、解码和几何回归也由 `pnpm test` 执行。完成上述依赖安装和 `prepare:host` 后执行：

```powershell
$env:POSTER_LOCAL_HTTPS='1'
pnpm typecheck
pnpm test
pnpm build
pnpm register --dry-run
pnpm test:e2e
```

`test:e2e` 使用独立本地 Host，默认端口偏移为100，按上述矩阵保存逐槽报告、截图、导出文件和私有Playwright trace。桌面流程额外登记冻结的v1/v2/v3测试类型，在测试文档中回放对应旧版载荷，通过真实View/Host API验证兼容、显式迁移、完整历史及资源保留。它还覆盖真实 opaque-origin View、保存重开、SBlob、导出、评论及失败恢复。Agent交接和模板工具使用明确的本地脚本模型驱动实际Operator、Host与CAS；此模式下Poster Operator不采用开发者的模型环境变量，也不读取自身的 `.dev.vars`，这些Agent用例不调用外部模型，不代表外部模型已验收。Host自身仍按本地运行器加载配置。E2E脚本位于 `tests/e2e/`，单测配置位于 `tests/vitest.config.ts`。实际覆盖范围以当轮逐项证据为准，冻结载荷的身份核对不代表每个大型输入都已完成迁移工作流。

如需生成同轮完整验收记录和 HTML 报告，先提交本轮源码、测试和文档，确认 `git status --short` 为空。正式验证要求开始和结束的 HEAD、提交树及索引一致，未提交修改和未忽略的新文件都会阻止运行；`.local/` 中的本机证据不受此限制。

```powershell
$env:POSTER_LOCAL_HTTPS='1'
$env:POSTER_VERIFY_DIR='.local/m8-candidate-verify'
$env:POSTER_PORT_OFFSET='400'
pnpm verify
```

`verify` 依次运行两组类型检查、单测、构建、注册 dry-run、真实 Host 桌面三浏览器 E2E 和同轮性能测量，再生成所选证据目录内的 `summary.html`，上例为 `.local/m8-candidate-verify/summary.html`。`POSTER_VERIFY_DIR` 默认 `.local`，必须位于本仓库的 `.local/` 内。`verification.json`、单测结果、`e2e/browser-matrix.json`、逐槽证据与 `performance/report.json` 使用同一轮身份；完整步骤和清理全部成功后，验证记录才成为 `complete`。单个桌面报告中的 `passed` 不能代表整轮通过。

性能阶段复用本轮冻结构建，在 Chromium 的 100、500、2,000 元素场景分别采集拖动、缩放和撤销：每项 5 次预热、30 次正式样本，共 315 次。100/500 元素的每项 p95 须分别低于 50/100 ms；2,000 元素保留测量和功能检查，不设置相同延迟门槛。测量为输入事件到 RAF 观察到画布变化，包含读取像素开销；记录实际 CPU、内存、浏览器和运行环境，不代表所有设备表现。

记录同时绑定 Poster commit/tree、源码和构建、报告使用的文档/素材，以及实际 Host 提交、源码/差异和页面资源、Node/pnpm/Playwright 与浏览器进程身份。验证前后及报告生成时重新核对；身份无法确认、资源清理失败或证据变化都会拒绝生成通过报告。公开 HTML 仅投影必要字段和经摘要绑定的附件，原始 trace、日志、服务端点及凭据留在本机。

期间停止同一工作树的编辑、构建和竞争测试；失败时保留本轮错误，不以历史结果补写通过状态。`pnpm summary` 须使用同一环境变量与完整证据，重新核对后写回该轮 `summary.html`；候选报告不表示已经合并交付。外部 `UNIDOCS_ROOT` 只读核对，由使用者提前准备，不会自动 reset、打补丁或构建。完整 E2E 必须拥有本轮本地栈及测试模型控制器；直接运行 `test:e2e` 时若设置 `POSTER_REGISTRATION` 会拒绝，`verify` 会在 E2E 子进程中清除该变量。已有服务可继续用于手动调试，但不能替代本轮验收。

## 最终打包与离线检查

M7/M8 统一 PR 合并后，在该准确合并提交上以干净工作树重新运行 `pnpm verify`，例如使用 `POSTER_VERIFY_DIR=.local/m8-final-main`。本地 `main`、刷新后的 `origin/main`、当前 HEAD 和这轮起止提交必须相同。按 `scripts/report-public.ts` 的 `DeliveryMetadata` 结构准备本机独立元数据文件，显式填写 `scope: desktop-web` 及 M1–M8 的真实 PR/head/merge、审查和验证记录。八个里程碑分别列出，但仅 M7/M8 共用同一 PR、head、merge、mergedAt 和最终验证 runId/sourceSha256；M1–M6 不得共享 PR。打包器查询七个唯一真实 PR，M7/M8 同时绑定这次合并后完整复验；Host 基线须在验证前采样，交付时须在验证结束后重新采样最新 Host，并记录有变化时的影响审查。历史审查没有证据摘要时不要补造。

使用已登录且有仓库读取权限的 GitHub CLI，从仓库根执行：

```powershell
$env:POSTER_VERIFY_DIR='.local/m8-final-main'
$env:POSTER_DELIVERY_METADATA='.local/m8-final-main/delivery-metadata.json'
node --import ./scripts/source-loader.mjs scripts/package-report.ts
$env:POSTER_REPORT_VISUAL_REVIEW=$null
node --import ./scripts/source-loader.mjs scripts/check-report-offline.ts .local/m8-final-main/delivery
```

打包器实时核对 PR、远端 main 和最新 Host，生成 `delivery/poster-final-<完整提交>.html` 与 `delivery-receipt.json`；不修改原验证记录、不覆盖已有交付。离线检查仅把 HTML 和收据复制到新的空目录，使用本机 Chromium/Firefox/WebKit，各在 1440×1000 桌面视口、启用/禁用 JavaScript 下检查阅读、图片、溢出和网络请求，共六个配置；启用脚本时逐个核对附件下载及 Blob URL 回收。它不使用 Host 矩阵的远端浏览器桥接配置，三种本机引擎都须可启动。公开报告、离线清单、收据和离线证据均使用 version 2 与 `scope: desktop-web`；旧 390px/十二配置诊断保持原样，不能转为本轮通过证据。

Windows WebKit 的离线模拟会拒绝本地 `file://` 导航，因此该引擎先安装请求和 WebSocket 拦截，仅允许当前 HTML；文件加载后立即启用离线模式，再执行全部阅读和下载检查。其他配置在导航前启用离线模式。每个槽位都记录 `fileNavigationIsolation`，任何外部请求尝试仍使检查失败。

自动检查成功后，实际查看 `delivery/offline-evidence/` 中各桌面引擎和脚本模式的截图，检查文字、图片、布局及附件区域；将真实审阅结论写入 `POSTER_REPORT_VISUAL_REVIEW`，再运行同一条 `check-report-offline.ts` 命令。脚本会复核 HTML、自动检查和截图摘要，才把收据从 `automated-passed` 更新为 `complete`。仅设置环境变量不构成截图审阅；过程记录见[实施台账](optimization-plan.md)，最终状态以对应完整 run、最终 HTML 和 `delivery-receipt.json` 为准，离线验收须为 `offline.status: complete`。

当前迁移的实际验证结果见 [迁移说明](migration.md)。原项目的历史报告、示例文档和本机试用数据只保留在原目录，不能作为本仓库本轮验收证据。
