# 本地 UniDocs Host 与 Poster 试用

本仓库的构建和单元测试使用固定版本的公开 SDK 包及仓库内补丁，不依赖相邻的 UniDocs 工作副本。真实 Host/CAS 集成单独准备在忽略目录 `.local/upstream/unidocs`，使用固定的上游版本和兼容补丁。历史试用的服务、数据库、模型配置和验收报告没有迁入；本文中的命令从当前仓库创建新的本地环境。

## 安装和启动

需要 Git、Node.js 24（`>=24.14.0 <25`）和 pnpm 11.25.0。从仓库根执行：

```powershell
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm build
pnpm prepare:host
pnpm dev:local
```

`prepare:host` 准备独立的固定版本 UniDocs Host；首次执行需要网络、依赖安装与 Portal/CAS 页面资源构建。SDK 包与 Host 分别固定版本，后续升级应同时验证 SBlob 保存和 Agent 保存交接，不能仅更新其中一侧。

`dev:local` 使用本地真实 Platform、CAS、Portal 和 Poster Operator，经 Admin API 注册契约、Type Card 与 View，校验 ES256 Operator 身份后输出 `READY` 文档 URL。默认 Portal 为 `http://127.0.0.1:8895/portal/`。在运行终端按 Ctrl+C 停止服务。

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

- 空格 + 拖动、中键拖动或 H 手形工具平移工作区；Ctrl/⌘ + 滚轮缩放，底部“适合页面”复位。
- 双击文字编辑；角点等比缩放字号，侧边手柄调整文本框换行。模板、组件和图片保持独立图层。
- 点击「设计检查」查看全篇问题，点击结果自动切到对应页面并选中元素。浏览器实测溢出/缺字与结构容量估计分别标明；没有告警不代表文案和视觉质量已验收。
- “保存版本”成功提交后才形成正式版本；本地草稿、未完成保存和正式版本在界面分别显示。
- 状态条列出当前草稿页数、正式版本及其页数。Agent 读取完整正式快照与有序页面目录，不直接读取浏览器草稿。
- “保存并批注本页”先提交整个设计，再以稳定页面 ID 和元素位置创建批注；整篇批注不隐含当前活动页。

支持保存交接的 Host 在运行 Agent 前等待旧保存、提交较新编辑并核对正式版本。文字输入未完成、草稿恢复未完成、保存失败、冲突或连接变化都会阻止启动并保留草稿。准备期间暂停编辑；交接完成后的新编辑仍是新草稿。旧 Host 需要先手动保存，本流程不提供跨客户端编辑锁或多人实时合并。

保存作品不会重放已经获得 Agent 回复的批注。如果 Agent 之前因缺少页面等原因作答，保存修改后应追加回复或新建批注；只有未被确认处理的失败请求才能直接重试。

## v1 文档与 v2 容量迁移

M2 的迁移基础正在验收，当前分支的定向测试通过不代表整个里程碑完成。新建 v2 文档最多 2,000 个元素、20 页；原有 v1 文档继续按 200 个元素的冻结契约编辑和保存。重新启动本地栈会为变化后的契约注册独立类型，仅为登记指纹与冻结 v1 完全相同的旧类型安装兼容 View/Operator，不覆盖其契约，也不重新启用已停用的类型。未知旧类型保留注册和 View；当前 Operator 明确拒绝未知类型，不能承诺其旧服务仍在同一端口运行。

打开「容量与迁移」可查看元素、页数、当前图片、历史图片、草稿包及正式版本预算。草稿 ZIP 上限仍为 8 MiB，Host 单次下载上限仍为 16 MiB。正式内容可读取但草稿无法生成时，会显示未压缩内容大小和具体原因；这时不能把该数字当成可保存 ZIP 的大小。

要保留完整历史，将旧文档中的「恢复包」下载到本地，在目录创建新版 Poster，打开「容量与迁移」导入 `.poster-recovery`。目标必须没有未保存编辑和撤销历史；导入保留源内容、图片、撤销/重做及来源信息，继续使用目标自身的正式基版。检查完成后点击「保存版本」，Host 提交成功才成为正式版本。`.poster`、跨项目粘贴和组件导入也按目标版本显式升级；v2→v1 降级不支持。

部分旧草稿可能遗漏仅被已保存场景引用的图片；只有来源文档当前授权的正式基版、场景和素材全部吻合，才能补齐这些字节。版本不符、未知格式或恢复失败时保留原始包，使用「下载原始草稿」获取逐字节备份，不把来源文件中的文档标识当成素材授权。

## 可选模型配置

手动编辑不需要模型密钥。若要执行真实模型轮次，将 `packages/poster-operator/.dev.vars.example` 复制为同目录 `.dev.vars`，填写自己的 `LLM_PROVIDER`、`LLM_API_KEY`、`LLM_BASE_URL` 和 `LLM_MODEL`，然后重启本地服务。也可通过环境变量传入相应配置。文件及凭据均不得提交。

仓库没有预置 Aerial 服务、模型凭据或后台启动器。缺少模型配置时，Agent 调用会明确报错；自动化 E2E 的通过也不等于已验证某个外部模型。

## 验证

完成依赖安装和 `prepare:host` 后执行：

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm register --dry-run
pnpm test:e2e
```

`test:e2e` 使用独立本地 Host 和 Chromium，默认端口偏移为 100，输出 `.local/e2e/report.json`、截图、导出文件和 Playwright trace。它额外注册冻结 v1 测试类型，在测试新建文档的 Host 草稿存储中回放固定 M1 原始 ZIP，随后通过真实 View/Host API 验证迁移。它覆盖真实 opaque-origin View、保存重开、SBlob 保留、导出、评论及失败恢复；不会调用外部模型。E2E 脚本位于 `tests/e2e/`，单测配置位于 `tests/vitest.config.ts`。

如需生成同轮完整验收记录和 HTML 报告：

```powershell
$env:POSTER_VERIFY_DIR='.local/migration-verify'
$env:POSTER_PORT_OFFSET='400'
pnpm verify
```

`verify` 依次运行类型检查、单测、构建、注册 dry-run 和真实 E2E，核对源码及制品摘要后才生成 `docs/summary.html`。记录同时绑定实际 Host 仓库/HEAD、源码及差异摘要、已生成的页面资源，以及 Node/pnpm/Playwright 和实际浏览器版本。验证前后 Host 必须保持一致；Host 身份无法确认或证据过期时不会生成通过报告。只记录摘要，不把密钥或原始私有配置写入报告。

期间避免并行修改 Poster 或 Host 源码、重建制品或升级运行环境；失败时保留本轮错误，不以历史结果补写通过状态。`pnpm summary` 重建报告时须使用同一环境变量与完整证据。外部 `UNIDOCS_ROOT` 只读核对，由使用者提前准备，不会自动 reset、打补丁或构建。用 `POSTER_REGISTRATION` 复用未知外部服务的 E2E 可用于调试，但不被当作本轮已确认 Host 来源的完整验收。

当前迁移的实际验证结果见 [迁移说明](migration.md)。原项目的历史报告、示例文档和本机试用数据只保留在原目录，不能作为本仓库本轮验收证据。
