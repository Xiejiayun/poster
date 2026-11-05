# 独立仓库迁移

来源：`C:\workspace\DigitalArtifactMoE\poster`。目标：当前 `poster` 仓库。迁移保留 Diagram、Scene 等独立文档类型项目的 doctype / View / Operator 三包边界，保留原编辑器功能和资源预算；没有修改源目录或迁移其运行中服务。

## 迁入内容

- `packages/doctype-poster`：模型、契约、校验、原子操作、模板、原生格式和 Agent 工具。
- `packages/view-poster`：编辑器、渲染与导出、草稿会话、Type Card、字体、照片和原创 SVG 素材。
- `packages/poster-operator`：独立 Operator 身份与官方 Agent Session 接入。
- `scripts`、`tests`、包管理和类型配置：构建、注册、本地平台启动及原有回归流程；E2E 位于 `tests/e2e`，单测配置位于 `tests/vitest.config.ts`。
- `docs`：功能、工作流、模板来源和设计取舍；初始设计方案迁至 `poster-document-design-plan.md`，其中跨仓引用注明原工作区路径。
- `docs/images`：原文字组合、矢量图标、标签徽章三张静态图库，供文档和报告展示素材目录；这些是保留的文档插图，不是本轮生成的验收截图。
- `packages/view-poster/assets/fonts/sources`：字体再现所需的 Bodoni Moda、DM Sans 变量源文件及 OFL 许可；`scripts/instantiate-fonts.py` 改为读取仓内路径。

## 独立运行边界

构建和单测通过固定版本的公开 SDK 包及版本化兼容补丁安装依赖，不再链接相邻工作副本。SDK 与 Host 仍需匹配 SBlob/CBOR 传输和 Agent 保存交接能力；兼容补丁是本项目的显式集成依赖，不代表相关能力已合入上游或部署生产。

View ZIP 继续遵守 8 MiB 总包、4 MiB 单文件与 32 MiB 展开上限。浏览器文字运行时使用 Brotli 无损传输；构建和 View 均核对 `packages/view-poster/src/builtin-text-runtime-transport.json` 的压缩字节身份，View 解压后再次校验原始 WASM 长度与摘要，失败可重试。原始 WASM、Worker sidecar、排版引擎身份、内置字体字节与字符覆盖保持不变；这项优化不依赖系统字体或远程字体服务。

真实 Host 集成由 `pnpm prepare:host` 准备到 `.local/upstream/unidocs`，也可使用 `UNIDOCS_ROOT` 指向显式准备的兼容工作副本。安装、启动及验收步骤见 [本地使用说明](local-trial.md)。本次迁移不注册生产类型、不部署服务，也不改变原目录中的本地数据。

M7在原有Host兼容补丁之后增加独立的移动端与无障碍、本地HTTPS验收、空闲SSE传输和主要导航链接键盘兼容补丁。HTTPS解决WebKit在HTTP下不发送Secure会话Cookie的问题，并将Portal、Bundle及浏览器直接访问的CAS资源地址统一为HTTPS，需设置 `POSTER_LOCAL_HTTPS=1`；默认HTTP不变，证书只用于本轮回环服务，原Cookie、CSRF与资源授权规则保留。清单按顺序记录各补丁和最终文件摘要，组合摘要不冒充单个补丁文件摘要。`prepare:host --name unidocs-<名称>` 可准备新的受管目录，不覆盖旧轮次；外部 `UNIDOCS_ROOT` 仍只读。M7 曾将 E2E 入口扩展为三引擎、桌面/手机/平板九槽矩阵。按 2026-10-30 用户明确范围，当前改为 version 2、`scope: desktop-web` 的三个完整桌面槽；手机和平板适配延期，历史九槽结果保留，不计为通过，也不阻塞本轮交付。整轮结果以 `browser-matrix.json` 为准，单槽通过不能代表矩阵通过。最新实施与验证状态见[优化台账](optimization-plan.md)；下方2026-10-27记录是原迁移验收，不能代替M7或M8的新验证。

本地 HTTPS 的 Host 内部 CAS 调用另有独立服务绑定补丁：仅将配置中精确 CAS origin 路由到同实例真实 CAS，保留授权和流式传输；浏览器 HTTPS 与独立 Operator 的网络路径保留。该补丁用于减少本地额外回环连接，具体故障修复效果仍以当前完整验收记录为准。

M8 当前兼容基线为 2026-10-30 采样的 UniDocs main `0327f3b31f0e3add72fea5f0ddf1e7b6b44d4629`，固定在 `patches/unidocs-host.json`，七份有序补丁重基到该提交。上游已将业务路由、`SqlTenant*Repository`、快照校验和诊断、本地登录来源规则移到 `packages/portal-service`；`packages/cloudflare-portal` 保留 Cloudflare Worker、D1 适配、Durable Objects、生成的 UI 资源与真实 D1 测试。补丁随职责迁移，HTTP 请求标识由 portable router 传递；现有授权应用入口沿用新的账户菜单 → 设置页结构，移动端适配验收延期。

配套公开包固定为 `@unicas/codec@0.1.1`、`@unidocs/protocol-platform@0.6.2`、`@unidocs/view-client@0.4.1`，以及 `agent-operator-core`、`operator-cloudflare`、`service-auth` 的 `0.6.1`；`agent-runtime`、`protocol`、`protocol-doctype`、`svalue-codec` 保持 `0.4.0`。新版 SDK 已提供所有提交的 CBOR 传输和本地 structured clone，兼容补丁补充保存准备及恢复交接，并保留上游草稿列表、比较模式和批注标签。详细补丁边界见 [补丁说明](../patches/README.md)。完整 Host 准备、运行回归和桌面三浏览器验收仍需在这套基线上执行；源码重基及包版本核对不构成 M8 已通过或已合并的声明。冻结 v1/v2/v3 测试载荷继续保留各自的历史身份。

## 未迁入的运行状态与历史输出

`node_modules`、`artifacts`、各包 `dist` 和 `.local` 都由安装、构建或运行生成，不进入版本控制。原 `.local` 中的签名密钥、数据库、日志、模型设置和隔离工作区继续保留在源目录。

除三张静态文档插图及字体再现源文件外，原 `output` 下的 `.poster` 样稿、SVG/PNG 交付物、历史报告，以及原 `docs/summary.html` 保留于 `C:\workspace\DigitalArtifactMoE\poster`，未作为本仓库源码或当前验收证据迁入。编辑器所需的模板定义、内置照片、字体、来源元数据和许可已随 `packages` 迁入；变量字体的必要源文件单独保留在上述 `fonts/sources`。照片来源元数据中的原始 `output/...` 路径是历史归档位置，普通构建使用随包 JPEG。

不迁入原端口 9495 的试用启动器、示例文档 ID 或 Aerial 配置。本地服务需要按当前说明重新启动，真实模型需要自行配置；没有沿用旧环境的“正在运行”或“已通过”声明。

## 本次验证

2026-10-27 在当前独立仓库完成验收，使用 Node.js 24.22.1、pnpm 11.25.0 和仓内准备的固定 Host；没有使用相邻工作区的 SDK 或运行中服务。

| 检查 | 结果 |
| --- | --- |
| `pnpm install --frozen-lockfile` | 通过 |
| `pnpm prepare:host`、`pnpm prepare:host --check` | 通过，固定 Host 提交与补丁摘要匹配 |
| `pnpm verify`：类型检查、单测、构建、注册 dry-run | 全部通过；799 项测试通过 |
| `pnpm verify`：真实 Host E2E | 59 个阶段通过，浏览器异常 0；包含保存重开、冲突保留、跨项目粘贴、多页模板与导出 |
| Host 补丁专项 | View Client 14 项、Agent 交接 8 项测试通过；两包类型检查通过 |

验收轮次为 `aaa0d986-1891-467a-8511-e24b684564ea`。本轮使用 `POSTER_VERIFY_DIR=.local/migration-verify`、`POSTER_PORT_OFFSET=2400`；记录、截图、导出文件和 trace 位于该忽略目录。`docs/summary.html` 已由同轮通过的源码指纹、制品摘要和结果生成，作为本地报告保留，不进入版本控制。未执行外部模型轮次或生产部署。

仓库文本统一为 LF；字体、图片及 OFL 许可证保留原始字节。新增迁移测试通过真实 MessageChannel 检查 SBlob 保存和 Agent 交接，并验证 SDK/Host 补丁增删修改会使旧验收证据失效。
