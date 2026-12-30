# 批 6 对话增强：实施设计（2026-12-30）

依据：[V4 功能差距清单](V4_FEATURES_ON_V1_GAP_20261229.md)第 6 节批 6（C3、C4、C5、C6、C7、C10、C11、H6、H8、H9）与第 8 节未核实 1、3；[玩家端接 v1 设计](PLAYER_WEB_ON_V1_DESIGN_20261229.md)8.6.7、8.7、9.7（批 1 留到批 6 的项）与批 1 的 C14 回填；[批 2](BATCH2_WALLET_BILLING_DESIGN_20261229.md)的回合原单与用途价格、13.5 的 Platform `purposes` 遗留；[批 5](BATCH5_CREATOR_DESIGN_20261230.md)14.5 第 6 项（记忆类子单的创作者归属）。V4 取自 `8c08553`，只读（`git -C /Users/markqin/xb-project/xyuno-v2 show 8c08553:<path>`）。本文先于代码提交，按第 12 节分步实施，每项一个 commit，实施记录与验收表在第 13 节追加。

路径约定：`api/` 指 `xyuno-backend/services/xinyuzhou-api/src/`；`ddl/` 指同服务 `backend/`；`ba/` 指 `xyuno-business-admin/src/`；`pw/` 指 `xyuno-player-web/apps/player-web/src/`；`contracts/` 指 `xyuno-backend/packages/xinyuzhou-contracts/runtime/`。

## 1. 范围、不变量与取舍

| 项 | 做什么 | 备注 |
| --- | --- | --- |
| C14 | 角色卡导入（JSON、PNG、XML）：服务端解析与校验，结果以草稿返回，保存仍走 `POST /works` | 批 1 的 `importCard` 开关打开 |
| R1 遗留 | 推理侧使用 V4 作品字段：`postHistoryInstruction`、`protagonists` 名单、`stories` 故事线、`stageEnabled`、`promptTier`；字体素材、XML 面板、卡片导入显示兼容 | 见第 3 节；XML 面板与字体素材的范围单列 |
| C10、H9 | 提示词方案增加用途绑定：角色模板、记忆模板、灵芯精简模板、Agent 模板、客服模板；Client 读已发布版本并冻结进任务 | 第 4 节 |
| C6 | 客服小助手：`POST /support/assistant`，同键只登记一次，不扣玩家电量 | 第 5 节 |
| C11、H8 | 运营提示词测试：导入角色卡、准备、发送，用聊天执行资源，走护栏，计入专用用途，不进玩家账 | 第 6 节 |
| C5 | Agent 状态栏：每轮最多一次独立生成，缺字段补写，截断续写；后台修复 | 第 7 节 |
| C4 | 分块短期、长期记忆：按周期整理，失败段跳过，缺段补记；收费线与默认周期（H5 已存） | 第 8 节 |
| C3、H6 | 检测命中后按标签注入系统提示，替换文本、拦截开关、通用提示、标签提示可配 | 第 9 节 |
| C7 | 聊天内图片、视频生成与编辑，结果进生成送审 | 第 10 节 |

不做，并在第 13 节如实列出：

| 项 | 原因 |
| --- | --- |
| Platform 侧下发 `purposes` 的生产者 | 在 `service-admin-server/src/business/model-distribution.ts`，另一会话在改该服务。本批只让 Client 接受并使用该可选字段，字段不存在时用现有快照（第 2.1 节），在第 13 节记录待决 |
| 流式交付、浏览器端检测 | 差距清单第 5 节已定不迁 |
| 对 C++ 网关、Python 适配器、`service-admin-server`、`xyuno-service-admin` 的任何改动 | 仓库约定 |

不变量（测试逐条证明）：

1. 迁移只追加：product 组件新增 v30 起，Business 案卷库如需新增为 0053 起；不改已应用 SQL、`0001-catalog.json`，不重定义批 2 账本函数。批 1–5 与账本行为不变，`test:all`、`test:endpoints` 失败名与基线相同。
2. 凡展示给用户（或运营）的生成内容都经现有三次检测（输入、上下文、输出）、缓冲交付，第 2.3 节逐类列出。**所有新的模型步骤一律通过 `JobsService.step` 进入 `inference.generate`**，不另建旁路；不得为"省一次检测"绕开 `moderatedInference`。
3. 失败只影响本步：记忆整理、状态栏生成的失败（护栏拒绝、上游空回复、超时、校验失败）记录为 `maintenance_errors`，主答照常交付，已有记忆与状态不被改写；已交付的主答不因子步失败回滚。
4. 同键重放返回原结果；同键不同内容 409；客服小助手同键只登记一次。
5. 所有模型与执行用途的选择来自 Platform 下发的快照（第 2.1 节），Client 不维护本地模型配置。
6. 新增的服务间 API 登记在 `packages/xinyuzhou-service-rules/src/service-apis.ts`，写明需在 Service Admin「服务间通信 → 授权」补勾（第 11 节）。

## 2. 公共约定

### 2.1 执行用途与 Platform 下发

现状：Client 读取的模型快照 `validate()` 要求字段恰为 `tenant_id node_id sequence models`，没有 `purposes`；批 2 设计 8 节约定的可选字段 `purposes` 在 Client 一侧也未接受（批 2 13.5）。本批：

| 做法 | 说明 |
| --- | --- |
| Client 接受可选字段 | `business/model-sync.ts` 的 `validate()` 放宽为"可含 `purposes`"：数组，每项 `{purpose, model}`，`purpose` 取下表集合，`model` 必须在同一快照 `models[]` 内，用途不得重复。没有该字段的现有快照与测试不受影响 |
| 解析函数 | 新增 `resolveExecutionModel(snapshot, purpose, fallback)`：快照有该用途行且该模型在快照里 → 用它；否则用 `fallback`。`fallback` 为：记忆类与状态栏取当前会话模型；客服、提示词测试取灵芯路线 `qwen3.7-plus`；图片、视频没有 fallback，快照没有对应用途时接口返回 409 `purpose_unavailable` |
| 用途集合 | `summary`、`short`、`long`、`regenerate`（批 2 价格表已有）；新增 `agent_panel`、`agent_panel_repair`、`support`、`prompt_test`、`image`、`video` |
| 为什么还用 fallback | 生产者（Platform）本批不改，字段暂时不会出现，必须让功能在现有快照上可用（任务要求）。用 fallback 时，模型本身仍来自快照（会话模型已在快照内、已授权、已有价格），没有引入本地模型配置 |
| 授权 | 解析出的模型仍走 `model-admission` 的准入（模型在有效快照、租期内、授予 `chat:text` 权限），不绕过 |

待决（第 13 节）：Platform 生产者补 `purposes` 后，Service Admin 配置页与下发；那是 `service-admin-server` 与 `xyuno-service-admin` 的范围。

### 2.2 计费用途与子单

- 玩家侧消耗：记忆整理（`summary`、`short`、`long`、`regenerate`）按批 2 价格表的用途价格创建**子单**，`parent_action` 指向主回合原单；批 2 的 `billing.chat_turns.operation` 约束已含这四个值。**子单的作者归属**随主单：日结读到子单的账本行（`chat_turn`）时用 `parent_action` 取主单的 `creator_turn_sources`（第 8.4 节），补上批 5 14.5 第 6 项。
- 未发布价格版本时（批 2 不变量 4），所有用途不建单、不扣费，行为同现在。
- 不扣玩家电量的用途：客服小助手、运营提示词测试、状态栏修复（V4：后台选执行模型，不扣电）。这些走**执行用途账**，不进玩家账本：只写 `product_usage_events`（`feature` 为 `support_assistant`、`prompt_test`、`agent_panel_repair`）与网关侧的 `billingPurpose`（`support`、`operator_test`），没有 `billing.chat_turns` 行。
- 状态栏正常生成（`agent_panel`）：V4 按 `agent_panel` 用途单独计价；v1 随主答子单 `short` 以外的用途没有对应行，本批**不新增 `agent_panel` 价格行**，状态栏生成随主答原单一起结算（不额外扣费），原因：批 2 价格表的用途集合是 `purpose_prices` 的校验集合，增加用途要改已发布的发布校验与 Business Admin「用途价格」，不属于本批（记入第 13 节待决）。

### 2.3 护栏检测范围

| 生成内容 | 展示给谁 | 检测 | 失败时 |
| --- | --- | --- | --- |
| 主答、候选、改写 | 玩家 | 已有：输入、上下文、输出三次，缓冲交付 | 任务失败，被拒文本不落库 |
| 记忆块（短期、长期、重建） | 玩家（记忆页展示与编辑） | `step` → `moderatedInference` 三次；输出通过才写块 | 该块跳过，记 `maintenance_errors`，主答照常（V4 同） |
| 状态栏（Agent 面板） | 玩家（随主答展示） | 同上 | 本轮不更新面板，主答照常 |
| 客服小助手回复 | 玩家 | 同上，渠道 `direct`；同键重放读取已通过检测的结果 | 任务失败，不展示 |
| 提示词测试回复 | 运营 | 同上 | 同上，测试失败 |
| 图片、视频提示词 | 不展示 | 提示词文本送 `/internal/v1/inference-moderation` 做输入检测（`input:current_user`） | 拒绝创建任务 |
| 图片、视频生成结果 | 玩家 | 进生成送审（`generation_reviews`，K11）；审核通过前**对读者不可见**，通过后才返回媒体 | 审核未过则保持不可见并可重试 |
| 角色卡导入（解析文本） | 作者本人 | 不调模型，不检测；保存与送审沿用 `POST /works` 的内容校验与冻结作品检测 | 解析失败 400 |

V4 对"只进上下文不展示"的内容按其判断：记忆块虽然送入后续上下文，但在 v1 由玩家可见，因此同样三次检测，不另设宽松路径（回答差距清单未核实 3）。

### 2.4 租户、权限、幂等

沿用 v1：管理端接口走 `/admin/v1/product/*` 现有写入口（要求 `Idempotency-Key`，写 `product_admin_audit`，租户收窄）；玩家侧接口走 `/api/v1/*`，按账号隔离，写接口要 `Idempotency-Key`。

## 3. R1 遗留：推理侧使用 V4 作品字段（commit 3）

范围只改上下文组装（`business/context/planner.ts`、`lingxin-role.ts` 与 contracts），不改任务、计费、权限。

| 字段 | V4 行为 | v1 实现 |
| --- | --- | --- |
| `postHistoryInstruction` | 历史之后、本轮输入之前注入一条后置指令 | v1 `characterExtensionsPrompt` 已把它放在固定设定里；本批把它**移到历史之后**（一条独立的 system 消息，紧邻本轮输入），固定设定里去掉，保持计量一致；作为灵芯截取的最后一个字段 |
| `protagonists` | 多人卡：名单第一个为默认角色，对白需带 `speaker`，取自名单 | 补 `multiCastPrompt`（V4 `character-contract.mjs`），在 `characterExtensionsPrompt` 里用 `protagonistFields` 折叠两种形状 |
| `stories`、`storyIntro` | 多世界线：会话选中一条故事线，与根字段合并 | 会话创建时已有 `storyId`？v1 `POST /conversations` 不认 `storyId`（批 1 9.8），本批**不开放新的会话入口字段**，只在推理侧提供 `applyStoryLine(content, storyId)` 并由会话快照的 `story_id`（若有）选择；没有时用第一条（根字段，已回填）。接口开放另议 |
| `stageEnabled` | 舞台开关：开启时状态栏与旁白按舞台规则 | 只读该字段：为真时在系统提示里追加 V4 的舞台规则一句；为假与现状一致 |
| `promptTier` | `extended` 走 Agent 路线（长卡） | v1 灵芯路线已有大卡截取（`ca0a11a7`）；`extended` 与 `standard` 的差别只在 Agent 面板（第 7 节）：`extended` 才启用独立状态栏生成，`standard` 沿用主答内的状态栏。不改窗口与截取 |
| XML 面板、字体素材、导入显示兼容 | V4 的 `xml-panels`、`agent-panels`、`opening-panels`、`status-filler`、`display-compat`、字体素材映射 | **不引入**。依赖 `saxes`、`re2js` 与字体素材存储，卡片 CSP 为 `font-src 'none'`；含这些字段的 V4 作品仍报 `presentation_field`。需要时单独立项（第 13 节）。**Agent 状态栏**（第 7 节）只用 v1 已有的 `before/after` 状态栏 HTML 与变量声明，不依赖 XML 面板 |

测试：契约包与 `tests/lingxin-role.test.ts`、新增 `tests/context-work-fields.test.ts`（后置指令位置、多人卡名单、舞台规则、故事线合并、现有卡的提示词逐字节不变）。

## 4. C10、H9：提示词方案的用途绑定（commit 4）

**取舍**：差距清单写"提示词方案增加方案类型"。v1 的方案内容是 `PromptContent`（sections、variables）的通用结构，没有"类型"概念，改它会影响已发布版本与导出。本批不改方案结构，新增**绑定**：一张表把"用途"绑定到一个已发布方案版本。

### 4.1 迁移 product v30 `0030-prompt-bindings.sql`

| 对象 | 内容 |
| --- | --- |
| `prompt_bindings` | `purpose`（`role`、`memory_short`、`memory_long`、`lingxin_lite`、`agent`、`support`）、`tenant_id`（空为平台级）、`prompt_id`、`version`、`revision`、`updated_by`、`updated_at`；主键 `(purpose, coalesce(tenant_id,''))`；`prompt_id`、`version` 引用 `prompts`、`prompt_versions` 中已发布版本 |
| `prompt_binding_history` | 追加式：每次绑定写一行（含解绑），触发器拒绝 UPDATE、DELETE |

### 4.2 行为

- 绑定只接受**平台未归档且已发布**的版本，且其 `visibility` 为 `public` 时租户可绑；租户级绑定覆盖平台级。`revision` 乐观并发（409 `revision_conflict`）。
- Client 读取：`resolveTemplate(purpose, tenant)` → 渲染该版本的 template 文本（沿用 `renderVersionFile(…, mode:'template')`），返回 `{text, prompt_id, version, checksum}`。**任务创建时冻结**：把 `{prompt_id, version, checksum, text}` 写进任务输入快照（`generation_jobs.input.template`），重放、恢复、候选都用冻结值，之后改绑定不影响在途任务。
- 没有绑定时用内置默认模板（V4 的 `defaultSupportPrompt`、记忆与 Agent 默认提示词，放 `contracts/`），所以未配置时功能照常。
- 管理端 `GET/POST /admin/v1/product/prompt-bindings`（`b2c.prompt-bindings`）；写要求 `product.prompt.manage` 或超级管理员（与提示词方案同权限）。审计 `product_admin_audit`。

### 4.3 Business Admin（H9）

「提示词方案」页加"用途绑定"面板（页内区块，不新增菜单）：每个用途一行，选择已发布方案与版本、保存（`expected_revision`）、解绑，显示当前版本与最近变更。样板沿用该页现有的 Dialog 与关闭守卫。V4 的"重新生成提示词"（灵芯精简模板）不实现，记入第 13 节。

## 5. C6：客服小助手（commit 5）

- 接口：`POST /api/v1/support/assistant`（`Idempotency-Key`，body `{history: string[]}`，1–100 行，总长 ≤ 10000，V4 校验），返回任务（与 `assist` 同形）；结果经 `/tasks/:id`、`/requests/:key` 读取。V4 的 `GET` 查询由 v1 已有的 `/requests/:key` 替代。
- 实现：`JobsService.assist` 的新 kind `support`，沿用 `unit.mutation` 的幂等与指纹：**同键只登记一次**（同键同内容返回原任务，不同内容 409）。提示词取 `resolveTemplate('support')`（冻结），预算按 V4：`12000 − 应用字符数 − 提示词长度`，超出时从最旧一行起丢弃，仍超出返回 400 `input_limit_exceeded`。模型 `resolveExecutionModel('support', 'qwen3.7-plus')`，非流式。
- 回复文本经 V4 `supportReplyText` 清洗，经三次检测（第 2.3 节）。
- **不扣玩家电量**：不调用 `turnBilling.admit`，不建 `billing.chat_turns`；`billingPurpose` 为 `support`。测试断言任务前后钱包与账本分录数不变。
- 权限：`chat:text`；玩家端客服页恢复"小助手"入口（`v1Features.assistant`）。

## 6. C11、H8：运营提示词测试（commit 6）

- 管理端 `POST /admin/v1/product/prompt-tests`（`b2c.prompt-tests`，超级管理员或 `product.prompt.manage`，租户收窄）：`action` 为 `prepare`（导入角色卡内容，复用 C14 解析与 `validateContent`，返回测试会话快照摘要）、`send`（`Idempotency-Key`，body 含 `prompt_id`、`version`、`character`、`history`、`text`）。
- 实现：不建玩家会话，不写 `conversations`；用 `assist` 类任务（kind `prompt_test`）以**运营的受托账号**执行，渲染所选方案版本作为系统提示，走 `step` → 三次检测；`billingPurpose='operator_test'`，不建回合原单，不进玩家账；写 `product_admin_audit`（方案、版本、字符数，不存正文）。
- Business Admin（H8）：「提示词方案」页每个已发布版本加"测试"入口：导入角色卡（粘贴或上传 JSON/PNG）、准备、发送、显示回复与护栏结果。

## 7. C5：Agent 状态栏（commit 7）

- 触发：作品 `promptTier === 'extended'` 或 `stageEnabled` 且卡含状态栏变量（`variableDefinitions` 非空）时，主答完成后在**同一任务内**追加 `agent_panel` 步骤（每轮最多一次，`step` 名固定 `panel`，持久化可重放）。
- 缺字段补写：`panel` 结果按变量定义校验，缺字段时同任务内追加一次 `panel-repair`（最多一次）；截断（`finish_reason≠stop` 或 JSON 不闭合）时续写一次。仍不完整则本轮不更新状态（保留上一状态），记 `maintenance_errors: {part:'panel', code}`，主答照常。
- 后台"修复状态栏"：`POST /api/v1/conversations/:id/panel/repair`（`Idempotency-Key`），作为独立任务（kind `panel_repair`），用 `resolveExecutionModel('agent_panel_repair', 会话模型)`，不扣电（第 2.2 节）。
- 模板：`resolveTemplate('agent')`，无绑定用内置默认。
- 状态写入沿用 `saveState`（只在修订未变且任务租约有效时写），候选（`candidate`）不写状态。

## 8. C4：分块记忆（commit 8）

### 8.1 迁移 product v31 `0031-memory-blocks.sql`

`conversation_memory_blocks`：`id`、`conversation_id`、`account_id`、`kind IN ('short','long')`、`from_seq`、`through_seq`、`text`、`source_revision`、`status IN ('ok','skipped')`、`skip_reason`、`task_id`、`action_id`（子单）、`created_at`；`(conversation_id, kind, from_seq)` 唯一；索引 `(conversation_id, kind, through_seq)`；不改 `conversation_summaries`（现有滚动摘要继续存在，行为不变）。

### 8.2 规则（取 V4 `memory-archive.mjs`）

| 项 | 规则 |
| --- | --- |
| 周期 | 默认每 15 轮（`settings.short_memory.default_interval`，5–20）整理一个短期块；会话可覆盖（`memory_settings.interval`）；上下文压力（`compressionPlan.required`）时提前整理 |
| 长期 | 累积 N 个短期块后合并为一个长期块 |
| 收费线 | 低于 `charge_below`（默认 15）的短期整理不收费；高于时按 `short` 用途价格建子单 |
| 失败段 | 一段整理失败（护栏拒绝、空回复、超时）→ 该段记 `status='skipped'`，不重试成新键、不阻塞后续段，主答照常 |
| 缺段补记 | 下一次整理时先查 `skipped` 与缺口，按 `from_seq` 顺序补一段（每任务最多一段） |
| 入上下文 | 上下文组装读 `ok` 块代替对应区间的历史；`skipped` 区间的原文保留在历史里直到成功 |

### 8.3 任务

整理放在回合任务收尾（同一事务内只登记**后台任务**，现有 `scheduleClose` 机制），由 worker 执行；步骤名 `memory:<kind>:<from_seq>` 持久化可重放；每步经三次检测。手动重建：`POST /api/v1/conversations/:id/memory/rebuild`（用途 `regenerate`，同键幂等）。

### 8.4 子单与创作者归属

子单 `action_id = 'turn:' + sha256(账号 + ':' + 主键 + ':memory:' + kind + ':' + from_seq)`，`billing.chat_turns.parent_action` 若不存在则在 v31 加列（可空，默认空，不改旧行）。批 5 日结：读 `parent_action` 非空的行时，用主单的 `request_id` 查 `creator_turn_sources`。**不新增账本函数**，子单用批 2 的 `turn_reserve` 与 `turn_settle`。

### 8.5 玩家端

会话记忆页读 `GET /conversations/:id/memory`（块列表，含 `skipped` 标记）；编辑块走现有记忆接口。

## 9. C3、H6：标签提示注入（commit 9）

- 配置：Business 护栏策略页（"安全审计 → 接入设置"）加"输入风控提示"：`general_prompt`、每个标签的 `prompt`（≤400 字）、`intercept[label]`、`replacements[label]`（替换文本，≤400 字）。存 Client 库 `guardrail_label_prompts`（追加式，`revision`），超级管理员写，`expected_revision`。
- 回执带标签：`/internal/v1/inference-moderation` 的应答在 `direction='input'` 且 `current_user` 时多返回 `labels`（只来自服务端检测结果，不接受客户端自报）。
- 注入：`moderatedInference.generate` 在输入检测通过后，对命中且 `intercept` 为真的标签取 `prompt`（无则 `general_prompt`），去重后作为一条 system 消息追加到本轮请求（不改库里的消息）。V4 的"命中后把文本替换为替换文本"在 v1 **不做字符区间替换**：v1 的检测结果没有字符位置，且被拒绝的输入在 v1 本来就不会送到模型；因此"替换文本"只用于**观察模式与低风险命中**，记入第 13 节偏离。
- 约束：不改护栏判定本身（`allowed` 的含义、三次检测次数、缓存与幂等）。没有配置时应答与现在逐字节一致。

## 10. C7：聊天内图片与视频生成（commit 10）

- 任务：`jobs` 新增 kind `media_image`、`media_video`（V4 的 `image.generate/edit`、`video.fromText/fromImages/fromVideo` 合并为 `operation` 参数）。接口 `POST /api/v1/conversations/:id/media`（`Idempotency-Key`）。
- 执行：worker 提交供应商任务后落库 `provider_task_id`，每个轮询周期（现有 scan）查询；提交与轮询都带固定的供应商请求键，崩溃恢复不重复提交；结果未知保留原任务。
- 护栏：提示词先过输入检测（第 2.3 节）；结果媒体先写入**未发布**状态，登记生成送审并等待结果，通过后才可读；未通过保持不可见。登记内容溯源（K11）。
- 模型：`resolveExecutionModel('image' | 'video', 无 fallback)`，快照没有对应用途时 409 `purpose_unavailable`——**在现有快照上图片与视频不可用**，这是第 2.1 节待决的直接后果。
- 测试用本地供应商桩，不接真实外部服务。

## 11. 服务间授权

新增到 `packages/xinyuzhou-service-rules/src/service-apis.ts`（`business-to-client`）：`b2c.prompt-bindings`（GET、POST）、`b2c.prompt-tests`（POST）、`b2c.guardrail-label-prompts`（GET、POST）。**部署时需要在 Service Admin「服务间通信 → 授权」为 Admin → Client 方向补勾这三项**；提示词绑定与测试需 `product.prompt.manage`，输入风控提示需超级管理员。玩家侧接口（`/support/assistant`、`/conversations/:id/media`、`/memory`）不经服务间授权。同步更新 `docs/SERVICE_COMMUNICATION_AUTHORIZATION_DESIGN.md` 目录表。

## 12. 分步与测试计划

| 步 | 内容 |
| --- | --- |
| 6-0 | 本文 |
| 6-1 | C14 角色卡导入（接口、解析、玩家端入口） |
| 6-2 | R1 遗留：推理侧使用作品字段 |
| 6-3 | C10 用途绑定（迁移、读取与冻结、管理端接口）与 H9 页面 |
| 6-4 | C6 客服小助手 |
| 6-5 | C11、H8 提示词测试 |
| 6-6 | C5 Agent 状态栏 |
| 6-7 | C4 分块记忆与 H5 联动 |
| 6-8 | C3、H6 标签提示 |
| 6-9 | C7 媒体生成 |
| 6-10 | 验收记录与差距清单 |

每步的验证：xinyuzhou-api `bun run test`（带指定环境前缀）、两份 `bunx tsc --noEmit`、本步的 `tests/*.test.ts` 与 `tests/endpoints` 新路由用例；涉及合约的步骤跑契约包 `bun run test`；涉及管理端的步骤跑 `xyuno-business-admin` 的 `bun run test`、`bun run build`；涉及玩家端的步骤跑 typecheck、build、单元、集成、E2E（`PLAYER_WEB_E2E_PORT=18183`）。最后 `test:all`（基线失败 6）、`test:migration`、`test:endpoints`（基线失败 2）、`test:envelope`，三个服务 `bun install --frozen-lockfile`。

规模说明：本批 10 项的体量超过前几批，若某项在实施中被证明范围过大，先完成其余项，在第 13 节记录剩余部分与已完成部分的边界，不把未做的称为完成。
