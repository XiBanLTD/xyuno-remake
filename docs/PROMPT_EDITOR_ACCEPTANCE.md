# Prompt 编辑首期验收记录

更新：2026-11-27。设计入口：[提示词编排与发布方案](PROMPT_CONFIG_DESIGN.md)。下方历史编辑器验收发生于 2026-11-26。

当前状态：**本轮导出记录和发送记录读取入口已落地，后端定向 3/3、前端 24/24、后端检查／构建和前端构建通过；真实浏览器导出留档、详情和发送空态验证通过。** 没有真实服务器发送链路。下方编辑器 21/21 及较早类型检查失败等结果保留为历史证据；本轮下载文件实际落盘未另验，手机窄屏等未验项没有计为通过。未部署生产或接入模型服务器。

## 当前新增：导出记录与发送记录

- 「提示词管理」分组新增「导出记录」「发送记录」入口。
- 导出记录保存实际文件内容、文件元数据、操作人、时间和请求 IP；服务端生成留档不等于浏览器文件落盘。
- 发送记录保存文件内容、操作上下文和目标服务器的契约与读取能力；当前没有真实发送流程，空态如实说明，不生成已发送成功记录，不擅定 push/pull。
- 按用户明确要求，导出／发送内容快照可包含当次填值后的正文；普通模型调用日志仍不保存渲染正文。详情只读源码，认证凭据不进入快照，记录按操作租户隔离。

实现负责人已确认后端落盘，`business_prompt.prompt_file_records` 以独立 `content` TEXT 保存实际文件正文，JSONB metadata 保存文件、操作人、IP 和目标等元数据。scope 使用操作租户，平台 scope 为 null；导出公共模板不公开操作记录。校验值为实际文本 UTF-8 SHA-256，不另存原始 values 对象。

已确定接口为 `GET /admin/v1/product/prompts/records?kind=export|send&page&page_size`（列表不含正文）、`GET /admin/v1/product/prompts/records/:id`（同 scope 详情），以及原版本 render POST 在同事务中生成导出记录并返回 `record_id`。导出状态为 `generated`。发送结构预留 `target_server{id,name,address}`、`operation_id`、`verified_at` 等字段，但没有真实发送或记录写入入口。

操作人名称取认证身份，缺失时回退身份 ID。IP 本轮仅取 socket 直连对端，忽略 XFF，`ip_source` 为 `socket` 或 `unknown`；前端明确标为直连对端，不能称为终端用户 IP。前端页面为 `xyuno-business-admin/src/live/prompts/records.tsx`，导航与路由已接入导出／发送两个入口。

### 本轮自动化验证

| 工作目录 | 检查 | 结果 |
| --- | --- | --- |
| `xyuno-backend/services/xinyuzhou-api` | `bun run check`、`bun run build` | 均通过 |
| `xyuno-backend/services/xinyuzhou-api` | 隔离 PostgreSQL `tests/prompts.test.ts` | 3/3 通过：持久内容与 UTF-8 SHA-256、操作租户隔离／跨 scope 详情拒绝、重启保留、伪 XFF 忽略、发送为空且无伪写入口 |
| `xyuno-business-admin` | Prompt 定向测试 | 24/24 通过 |
| `xyuno-business-admin` | `bun run build` | 通过，含类型检查；保留既有 chunk 大小警告 |

以上为本轮实现负责人执行并确认，未重新运行完整前端全套。历史类型检查失败记录不代表本轮最终构建失败，也不从本轮定向结果推断其他模块全套测试通过。

### 本轮真实浏览器验证

主任务通过真实 Chrome Computer Use 在 5175 操作；18187 watch 已重载当前源码（当时 PID 59767）。从独立私有验收方案的已发布 v2 导出 Markdown 模板：

- 导出记录新增一条，时间为 2026-11-27 09:49:10（Asia/Shanghai），操作人为本地业务管理员，直连 IP 为 `127.0.0.1`，状态为「已生成」。
- 只读详情显示方案／版本、actor ID、时间、IP、文件名、格式、模式、SHA-256 和完整原文，内容与 v2 一致；Esc 可直接关闭详情。
- 发送记录真实为 0 条，显示「尚未接入发送流程」，没有伪造发送成功记录。
- 返回导出记录仍为 1 条，保留该审计记录供查看；没有更改草稿 revision 6，没有新发布或发送。

本轮确认的是文件生成与留档，未另验浏览器下载文件实际落盘。新增导出审计记录是本轮明确的数据写入，不表述为只读验收。

## 当前小改：统一预览与版本栏折叠

- 移除每张段落卡片预览，左侧编辑列表底部仅保留一个完整 `PromptPreview`，复用统一 Markdown/XML 规则；独立预览页签保留。
- 最终实现：在 Header「返回列表」右侧以固定位置按钮切换「隐藏版本／显示版本」，隐藏时完全隐藏 aside、主内容占满，不保留 40 px 控制条。重新显示后保留当前草稿／版本选择和 dirty 输入。显隐只是布局操作，不是切换版本或放弃修改；原历史刷新能力保留。
- 主任务为避免热更新丢失用户输入，已通过真实 UI 保存用户新增第二个空段落的草稿，成功到 revision 6；未发布，用户空变量仍保留。

编码代理在显隐按钮最终位置调整前确认定向 21/21、类型检查和 `git diff --check` 通过；扩展既有测试验证唯一预览、段落顺序、禁用段落排除，以及折叠／展开保留正文、属性和 dirty。本轮没有重复完整构建。

最终按钮调整后定向测试再次 21/21 通过。最后一次整端类型检查失败于并行任务修改的 `xyuno-business-admin/src/live/dashboard-views.tsx:96`、`:97`，错误为 TS2339，涉及 `TableSort` 的 `onSort`／`onChange` 不匹配；不是 Prompt 文件报错，本任务未覆盖修改该并行任务。最终状态如实记为整端 typecheck 未通过，调整前的通过记录不替代此次结果。

主任务通过真实 Chrome Computer Use 在 5175 进入 revision 6、含两个段落的草稿：各段卡片已无独立预览，列表下只有一份提示词预览，源码按顺序包含两段标题和第一段正文。**调整前**的折叠实现曾保留 40 px 展开控制，并确认正文扩宽；该占位方案已被最新要求取消，不计为最终布局验收。

临时在原正文追加“验收”后展开版本栏，正文及 dirty 状态保留，v1/v2 仍灰色禁用；改回原文后 dirty 消失，最后停留在版本栏收起状态。临时验收没有保存或发布，最终仍为 revision 6；此前保护用户第二个空段落的保存是本轮唯一数据写入。历史卡片预览或不可折叠版本栏的描述仅作为前轮记录保留。

最后一次真实 Computer Use 已确认 Header「返回列表」右侧显示「隐藏版本」，点击后在同一位置变为「显示版本」，aside 完全消失。截图主内容从 x=224 开始占满可用区域，没有 40 px 残留；完整提示词预览仅一份，两段草稿仍为 revision 6、没有新增修改。该结果作为最终按钮位置与隐藏布局验收。

## 前轮小改：版本入口保护与正文高度

- 取消版本搜索，历史版本始终显示，不再出现容易误认为方案名称的输入框。
- 草稿有未保存修改或处于操作锁定时，历史项灰色禁用，版本历史刷新及新版本入口同步禁用；当前草稿入口保留可用，保存后恢复历史切换。未保存提示简化为“保存草稿后可切换版本”。
- 段落正文 textarea 使用 `rows=1`，默认及最小高度 2.25rem，`field-sizing: fixed` 防止自动长高；`resize: vertical` 支持手动放大并缩回一行，不横向拉伸。
- 为避免后续页面热更新丢失用户已输入内容，主任务已在真实 UI 保存用户现有含空变量的草稿，成功到 revision 5；没有发布版本。该保存是本次明确发生的数据写入，不与前轮“无写入”混淆。

编码代理确认定向 21/21、类型检查和 `git diff --check` 通过；扩展既有测试覆盖 dirty → 保存 → 历史可切换及历史复制 revision。本次没有重复构建。

主任务通过真实 Chrome Computer Use 在 5175 验证：热更新后会话经重试恢复，进入原验收方案的当前草稿，revision 5 和用户空变量仍保留。版本搜索消失，v1/v2 均显示。DOM 测得正文 textarea 初始高度 36 px，截图为单行；实际拖动右下角从 36 px 放大至 116 px，再拖回 36 px 成功。

临时在正文追加“验收”后，v1/v2 仍显示但禁用，历史刷新和新版本入口同步禁用，并出现保存后可切换提示；改回原文后 dirty 消失，入口全部恢复可用。本轮临时验证未保存、未发布，最终仍为 revision 5；此前为保护用户输入执行的保存是本次小改唯一数据写入。

## 前一轮：筛选、常驻版本栏与操作层级

按用户提供的 Langfuse 参考图调整：

- 列表搜索筛选横向紧凑排列，统一控件高度与间距，去掉重复解释性小字。
- 左侧窄版本栏常驻，包含当前草稿、历史版本和新建版本入口。
- 右侧主内容顶部细下划线页签：段落、变量、配置、预览；保留历史版本差异能力。
- 段落区继续自有两栏编辑：左画布、右属性，每段右上排序、下方预览，不增加独立段落顺序栏。
- 标题右侧“保存新版本”为主按钮，“保存草稿”为次按钮；方案信息、复制、归档／恢复收入更多菜单，返回列表为轻量链接。
- 删除重复说明，保留校验、dirty、冲突、未知结果和提交保护，不改变后端契约或权限。

实现代理确认 `bun run test -- src/tests/prompts.test.tsx` 为 21/21，`bun run build`（含类型检查和 Vite）通过，`git diff --check` 通过。本轮没有新增图标或修改后端。

主任务通过 Computer Use 在真实 Chrome、已登录的 `http://127.0.0.1:5175/prompts` 验证，桌面截图尺寸为 1352×645：

- 初次列表请求返回 502，点击刷新后恢复；未因界面调整改变服务配置或重启服务。
- 列表搜索、归属和状态筛选同一行，表格呈紧凑布局。
- 当时详情左侧版本搜索、当前草稿和历史列表常驻，右侧主内容为下划线页签。版本搜索已在最新需求中取消。
- 进入当前草稿后，标题右侧显示保存主次按钮和更多菜单；截图正文区域约 550 px、属性区域约 300 px，没有横向挤压。
- 更多菜单包含方案信息、复制、归档，Esc 可关闭；本轮只检查菜单，不执行这些写操作。
- 点击配置页签后，ArrowRight 键切到完整预览，页签键盘交互通过。
- 当时版本搜索输入“首次”仅保留 v1，清空后恢复历史列表；仅为历史验收记录，不表示当前保留该功能。
- 最后停留在段落编辑，草稿仍为 revision 4、已保存。本轮没有新数据写入或修改原记录。

以上为桌面已验证范围，不声称手机窄屏、全部菜单写操作或下载实际落盘已经人工验收。

## 上一轮迭代：版本流程与段落编辑布局

用户要求整体页面逻辑参照 Langfuse Prompt Management，中间编辑区保留自有段落编辑器。本次修改限于 `page.tsx`、`content-editor.tsx`、`prompts.css` 和前端定向测试，未新增组件文件或修改后端协议。

- 有版本：从列表打开默认进入最新已发布版本只读详情，左侧历史选版，右侧「提示词／配套配置／版本差异」三个页签，默认提示词；编辑当前草稿为显式入口。
- 无版本：直接进入草稿编辑。
- 基于旧版继续：未保存输入存在时禁用；先保存或通过离开检查放弃。显式确认后将历史内容复制到服务器当前草稿，再进入编辑；旧版本保持不变。
- 保存新版本：提交说明＋相对最新版本的差异预览；有未保存输入时先保存草稿，再用返回 revision 发布；成功后回最新只读详情。
- 编辑布局：取消独立顺序栏，左侧宽编辑画布、右侧段落属性；顶部添加段落，点击卡片编辑，每段右上角排序，卡片下方安全 Markdown 源码预览。
- 完整 Markdown/XML 和临时变量示例放「完整预览」，Config 保持独立。没有新增 Playground、接入代码或服务器推送。

实现代理已确认最终再次执行 `bun run test -- src/tests/prompts.test.tsx`，21/21 通过；`bun run build`（类型检查＋Vite）通过，保留既有 chunk 大小警告。本次未修改后端，因此第 3 节后端结果是上一轮证据，没有重复执行。

### 本次真实浏览器结果

主任务通过 Computer Use 操作真实 Chrome 中已登录的 `http://127.0.0.1:5175/prompts`，进入已有的「测试」方案（尚无发布版本）。已验证添加两个段落、输入正文、编辑标题属性、点击上移后顺序及段落预览同步更新；截图确认左侧宽编辑区与右侧属性栏的两栏布局。上述编辑未保存、未实际发布，没有改写用户已有记录。

首次点击“保存新版本”时管理会话发生连接中断，点击重试连接后恢复。实际 5175 前端代理后端为 18187（由 `run-business-admin.sh` 配置覆盖），观察到短时 `ECONNREFUSED` 后恢复；本次没有更改配置或重启服务，不能将默认端口 18087 写作此次运行事实。

连接恢复后，以独立私有方案「Prompt界面验收-20261126」完成真实版本流程；原用户「测试」方案未改动：

1. 填写提交说明“验收：首次版本”并保存 v1；流程先保存草稿至 revision 2，再发布并进入只读详情。
2. 选择基于 v1 创建新版本，确认后历史内容复制到服务器当前草稿，进入段落编辑，revision 为 3。
3. 修改正文并打开“保存新版本”，差异预览显示段落正文变化。
4. 填写提交说明后取消，出现统一未保存提示；点击“继续编辑”，说明保留。
5. 确认保存 v2 成功，草稿 revision 为 4，页面自动选中 v2 只读详情。
6. 选回 v1，原正文不含新增句；切换“版本差异”页签可见正文变更。

独立验收方案及两个版本保留，供用户查看，没有删除。该记录确认了本次版本主流程，未将下载落盘、窄屏等未执行项目计为通过。实现代理随后补充提交中说明输入禁用，并将历史复制确认按钮从“确认恢复”改为“确认并编辑”；最终再次运行定向测试 21/21、类型检查及 `git diff --check` 均通过。最后这两项小修后未重复完整构建，较早的本轮构建已通过。

## 1. 交付范围与入口

入口为 `xyuno-business-admin` 的「系统配置 → 提示词方案」。首期覆盖方案列表／编辑／归档恢复、段落编排、变量定义与示例值、Markdown/XML 预览与下载、JSON 配套配置、草稿 revision、库内不可变版本和历史差异。

“发布”仅在提示词库内生成只读版本。没有服务器目的地推送、真实用户运行时变量接入、旧应用提示词迁移或生产部署；现有模型调用和服务管理端应用配置保持原有边界。最初服务管理端方向的实现已撤回，不计入本次交付。

## 2. 工程路径

下表路径相对于工作区根目录 `/Users/markqin/xb-project/xyuno-remake`。

| 职责 | 路径 |
| --- | --- |
| 前端页面 | `xyuno-business-admin/src/live/prompts/page.tsx` |
| 导出／发送记录页面 | `xyuno-business-admin/src/live/prompts/records.tsx` |
| 内容编辑器／模型 | `xyuno-business-admin/src/live/prompts/content-editor.tsx`、`editor-model.ts` |
| 前端 API／局部样式 | `xyuno-business-admin/src/live/prompts/api.ts`、`prompts.css` |
| 导航与路由 | `xyuno-business-admin/src/app/navigation.ts`、`router.tsx` |
| 后端启动入口 | `xyuno-backend/services/business-admin-server/src/main.ts` |
| 业务管理运行时装配 | `xyuno-backend/services/xinyuzhou-api/src/runtime/business-admin.ts` |
| 管理 API | `xyuno-backend/services/xinyuzhou-api/src/api/prompts.ts`；路由 `/admin/v1/product/prompts` |
| 业务服务／存储端口 | `xyuno-backend/services/xinyuzhou-api/src/business/prompts/service.ts`、`src/business/ports/prompts.ts` |
| 数据层 | `xyuno-backend/services/xinyuzhou-api/src/data/prompts.ts`；`business_prompt` schema |
| 共享校验／渲染 | `xyuno-backend/packages/xinyuzhou-contracts/runtime/prompt-config.mjs`、`prompt-config.d.mts`；导出 `@xinyuzhou/contracts/prompt-config` |

权限经过业务管理端真实 `AdminAuthorization`，没有采用服务管理端凭据或单独演示登录。`superadmin` 管理平台方案，并区分私有／公开发布范围；`dealer` 使用有效租户；`admin` 需要有效租户，且 `permissions` 或 `capabilities` 含 `product.prompt.manage`。方案归属按授权后的 `tenant_id` 判断，同一租户的不同管理员可按权限管理，不能以管理员 actor ID 代替租户。私有平台方案即使已发布，其他租户仍不能通过列表、详情、历史或下载访问。

原有编辑操作审计写入 `business_prompt.prompt_audit`，记录操作身份、动作、revision 等元数据，不记录示例填值。本轮新增导出／发送记录按用户要求另存实际文件内容，不能将原审计约束误表述为所有记录均不保存正文。前端布局预览不读取真实数据或执行写操作。

### 本地运行与初始化边界

沿用既有 `business-admin-server` 和业务数据库，无需新增功能开关或独立迁移命令。首次已认证的 Prompt 请求惰性初始化 `business_prompt` schema；原有 `prompt_schemes`、`prompt_operations`、`prompt_audit` 三张表，本轮增加 `prompt_file_records` 保存文件操作记录。数据库身份需要相应 CREATE 权限；初始化使用事务和 schema advisory 锁。失败在当前请求抛出，后续 Prompt 请求可重新初始化，无关业务 API 不等待此过程。

本次验收使用的 5186／18081／18082 测试进程已关闭清理，不保留可用试用链接；使用入口需按项目既有方式启动业务管理端和后端。此初始化说明不是生产执行记录。

## 3. 已执行的自动化验证

以下结果由实现代理执行并确认；文档整理阶段未重复运行。各路径和命令以实际工作目录为准。

| 工作目录 | 命令 | 结果 |
| --- | --- | --- |
| `xyuno-backend/services/xinyuzhou-api` | `bun run check` | 最终源码检查通过 |
| `xyuno-backend/services/xinyuzhou-api` | `bun run build` | 最终源码构建通过 |
| `xyuno-backend/services/xinyuzhou-api` | `XINYUZHOU_TEST_PG_BIN=/opt/homebrew/opt/postgresql@18/bin bun test tests/prompt-renderer.test.ts tests/prompts.test.ts` | 最终 13/13 通过：渲染 10 项、隔离 PostgreSQL 业务 1 项、真实 business runtime HTTP 1 项、启动恢复与路由隔离 1 项 |
| `xyuno-business-admin` | `bun run build` | 最终源码构建通过，含类型检查；存在已有 chunk 大小警告 |
| `xyuno-business-admin` | `bun run test` | 较早一轮为 235/236；唯一失败为既有登录通知测试 5000 ms 超时，该测试随后独立复验 1/1 通过 |
| `xyuno-business-admin` | `bun run test -- src/tests/prompts.test.tsx` | 最终定向结果 18/18 通过，包含下载 Blob 与 anchor 派发链路 |
| `xyuno-business-admin` | `bun run typecheck` | 浏览器问题修复后检查通过；最终构建再次包含类型检查 |

后端 `tests/prompts.test.ts` 包含私有平台方案发布后仍拒绝其他租户读取／下载的断言。下载 HTTP 检查覆盖 Markdown/XML × 模板/填值四种组合，逐项确认返回文本与统一渲染器一致，文件名、MIME 和 UTF-8 正确。

没有在最终定向测试后重新执行全部前端测试，因此不能将“235/236＋单项复验”表述为一次完整全套通过；也不以构建成功代替浏览器验收。

### 验证覆盖

后端测试位于：

- `xyuno-backend/services/xinyuzhou-api/tests/prompt-renderer.test.ts`：未完成草稿、禁用段落引用、变量类型／来源、必填空值、`0`／`false`、单次替换、Markdown/XML 转义、非法 XML 字符、列表规则、稳定 ID 差异。
- `xyuno-backend/services/xinyuzhou-api/tests/prompts.test.ts`：持久化、租户隔离、原子发布、历史恢复、四种下载组合，以及真实业务管理入口的认证、scope、Origin 检查和响应契约；同时验证初始数据库失败后 overview 恢复、Prompt 初始化失败不阻断 overview，以及后续 Prompt 请求恢复。
- 隔离数据夹具：`tests/helpers/prompt-fixture.ts`；浏览器夹具：`tests/helpers/prompt-browser-fixture.ts`。夹具不等同于生产迁移。

前端测试位于 `xyuno-business-admin/src/tests/prompts.test.tsx`，覆盖段落移动稳定 ID、布局预览不请求真实数据、revision 冲突保留输入、未知发布沿用操作 ID 并核实、重挂载恢复未知操作、预览不执行 HTML、未保存关闭保护、归档恢复、租户／权限边界、JSON 语义差异和下载按钮到 Blob／anchor 的派发链路。

后端保留既有 `ensureReady` 的失败恢复语义，Prompt schema 仅在对应路由首次访问时初始化。失败原样抛出并清除失败的初始化 promise，使下一请求可恢复；无关 API 不等待该 schema。恢复测试通过不表示生产数据库已迁移。

## 4. 真实浏览器验收

主任务通过 Computer Use 操作本地业务管理端，使用真实业务管理密码登录及后端持久化流程。已确认：

- 从「系统配置 → 提示词方案」进入并新建私有方案。
- 存在未声明变量时可以保存草稿，发布按钮禁用；定义文本变量及默认值后校验问题归零。
- XML 填值预览中的 `&`、`<`、`>` 正确转义。
- 成功发布 v1，可见版本和下载入口；重新打开后内容持久化保留。
- 修改标题后离开触发“继续编辑／放弃修改”提示，点击“继续编辑”后输入保留。
- 改回原值后可继续发布；成功发布 v2 后显示已保存，v2 与草稿比较为内容相同。
- 修复后平台归属与私有发布范围准确展示。

### 发现、修复及回归

| 问题 | 修复 | 已完成的回归 |
| --- | --- | --- |
| 平台私有方案被文案混称公共 | 区分“平台方案”归属与“私有／公开”发布范围 | 浏览器确认私有范围显示正确；后端追加跨租户拒绝断言并通过 |
| 发布后误判未保存，变量差异误报 | JSON 数据采用语义比较，忽略对象键顺序，保留数组顺序及实际文本差异 | 浏览器发布 v2 后显示已保存，版本对草稿内容相同；前端新增回归测试通过 |

### 未完成的浏览器检查

- 下载按钮已点击，但 Computer Use 等待下载事件约 237 秒后超时，未取得下载结果；**不能计为浏览器下载通过，也不能据此断言产品下载失败**。HTTP 四种下载组合及前端 Blob／anchor 派发测试均通过，但没有证实真实浏览器文件落盘。
- 未点击“放弃修改”；未完整执行遮罩／关闭／Esc／取消、操作中保护的全部组合。
- 未完成窄屏、浅色主题、长内容布局、拖拽和键盘排序等人工检查。
- 未完成历史版本建立草稿、归档／恢复及全部身份的人工界面回归。

自动化测试覆盖不替代上述未执行的浏览器检查。

## 5. 明确未验证或未实施

- 没有模型服务器接收端联调、推送、生效核实或服务器回滚。
- 没有真实用户资料接入、真实调用时变量替换或模型试运行。
- 没有旧应用批量迁移、C++／独立 Python 资源适配器修改。
- 没有生产部署或生产数据库迁移；隔离 PostgreSQL 测试不代表生产环境完成迁移。
- 完整导入导出、公共片段、条件／循环、多模型评测仍按设计文档后续阶段处理。
