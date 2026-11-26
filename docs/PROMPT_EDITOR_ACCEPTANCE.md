# Prompt 编辑首期验收记录

日期：2026-11-26。设计入口：[提示词编排与发布方案](PROMPT_CONFIG_DESIGN.md)。

当前状态：**业务管理端首期代码已落地，前端定向 18/18、后端定向 13/13 和最新构建通过，部分真实浏览器流程通过。** 浏览器发现的两项问题已修复并回归；下载实际落盘及部分视觉／交互仍未完成验证。本记录不代表所有设计验收项完成，不代表生产部署或模型服务器已接入。

## 1. 交付范围与入口

入口为 `xyuno-business-admin` 的「系统配置 → 提示词方案」。首期覆盖方案列表／编辑／归档恢复、段落编排、变量定义与示例值、Markdown/XML 预览与下载、JSON 配套配置、草稿 revision、库内不可变版本和历史差异。

“发布”仅在提示词库内生成只读版本。没有服务器目的地推送、真实用户运行时变量接入、旧应用提示词迁移或生产部署；现有模型调用和服务管理端应用配置保持原有边界。最初服务管理端方向的实现已撤回，不计入本次交付。

## 2. 工程路径

下表路径相对于工作区根目录 `/Users/markqin/xb-project/xyuno-remake`。

| 职责 | 路径 |
| --- | --- |
| 前端页面 | `xyuno-business-admin/src/live/prompts/page.tsx` |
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

操作审计写入 `business_prompt.prompt_audit`，记录操作身份、动作、revision 等元数据，不记录示例填值。前端布局预览不读取真实数据或执行写操作。

### 本地运行与初始化边界

沿用既有 `business-admin-server` 和业务数据库，无需新增功能开关或独立迁移命令。首次已认证的 Prompt 请求惰性初始化 `business_prompt` schema 及 `prompt_schemes`、`prompt_operations`、`prompt_audit` 三张表，数据库身份需要相应 CREATE 权限；初始化使用事务和 schema advisory 锁。失败在当前请求抛出，后续 Prompt 请求可重新初始化，无关业务 API 不等待此过程。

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
