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

## 13. 实施记录（2026-12-30）

> 第二轮（13.7，`1e2036ce`、`ee5e17d9`）补做了 C4、C3、H6，C10 的记忆模板接入推理；第三轮（13.8，`bd64f5e6`、`af2c0e3a`、`b50bd069`）补做了 C11、H8 与 C7 的图片部分。下面 13.1–13.6 是第一轮的原始记录，其中“C3、H6、C4、C7、C11、H8 未做”等描述以 13.7、13.8 为准更新；批 6 的总验收表与仍未做的子项见 13.9。

**批 6 部分完成。** 10 项里 C14、C10（含 H9 页面）、C6、C5 做完，R1 遗留的推理侧字段只做了后置指令与多主角名单；C3、H6、C4、C7、C11、H8 没有做。没有做的部分原样列在 13.2，不称为完成。范围缩小的原因是这一批每一项都要穿过任务、护栏、计费和两个前端，剩余项里 C4（分块记忆）与 C7（媒体生成）各自的体量接近前一整批，C3 要改护栏应答的判定路径，C11 要为运营身份造一个受托的执行账号，都不适合在没有余量验证的情况下赶完。

### 13.1 提交

| 步 | commit | 内容 |
| --- | --- | --- |
| 6-0 | `20dc27d5` | 本设计 |
| 6-1 | `2ccf1fa9` | C14 角色卡导入：`POST /card/import`（JSON 体，base64 文件），契约包 `card-import` 解析 JSON、PNG、XML；玩家端打开 `importCard` |
| 6-2 | `79f57ef8` | R1 遗留：后置指令与多主角名单进角色卡文本 |
| 6-3 | `a7da47ab` | C10 提示词用途绑定：迁移 product v30，管理端 `GET/POST /admin/v1/product/prompt-bindings`，服务间授权 `b2c.prompt-bindings` |
| 6-4 | `3626152f` | C6 客服小助手；Client 接受快照的可选 `purposes` 并按用途选执行模型；玩家端接入 |
| 6-5 | `36738a61` | C5 Agent 状态栏：长卡的独立状态栏步骤 |
| 6-6 | `43bef2cb` | H9 Business Admin「用途绑定」页（提示词管理分组） |
| 6-7 | 本记录所在提交 | 验收记录与差距清单 |

### 13.2 各项结论

| 项 | 结论 | 做了什么、没做什么 |
| --- | --- | --- |
| C14 | **完成（文字字段）** | 解析 `chara_card_v2/v3` JSON、PNG（`tEXt`、`iTXt` 的 `chara`、`ccv3`，含压缩）、`mufy-character` XML；PNG 无卡数据返回 `PNG_WITHOUT_CARD_DATA`；Lumeow 多主角卡映射为 `protagonists`；备选开场白成为故事线（至多 5 条，其余记入 `dropped`）。试运行（`dry_run: true`）只解析与按创作规则校验，不建作品，也不要幂等键，校验失败时 `report.validation` 带原因（例如 `character_card_too_large`）；保存走与 `POST /works` 同一套校验，同键重放返回同一个作品。**不导入**：展示用 HTML、CSS、小剧场、状态栏面板、外链图片、世界书、正则脚本，都只记入报告警告。V4 的 XML 面板、`lumeow-import-rules` 的对白改写、字体素材、`card-resource` 的图片抓取、位置选择（`placementOptions` 恒为空）没有移植，因为 v1 没有对应的展示层 |
| R1 遗留 | **部分** | 做了：`postHistoryInstruction`（并入角色卡文本的「历史后置指令」，也是灵芯截取的最后一个字段）、`protagonists` 名单（`multiCastPrompt`，第一个角色为默认角色，配角并入名单）。`promptTier` 现在只决定是否启用 C5 的状态栏步骤。**没做**：`stories` 与 `storyIntro` 在会话里的选择（`POST /conversations` 仍不接受故事线，会话用第一条）；`stageEnabled`（V4 的舞台描写标签在 v1 的正文协议里不存在，字段保存、不影响推理）；XML 面板、字体素材、导入显示兼容 |
| C10 | **部分** | 绑定表、管理端读写、租户覆盖平台、任务冻结文本都做了；Client 目前只消费 `support`（C6）与 `agent`（C5）两个用途。`role`、`memory_short`、`memory_long`、`lingxin_lite` 可以绑定、保存和审计，但推理还不读它们（C4 与角色模板接入未做）。V4 的"重新生成提示词"没做 |
| H9 | **完成（页面）** | 新页「用途绑定」，不是设计里的页内区块。绑定需要已发布版本的模板文本，页面让运营粘贴文本并填方案编号与版本号，**没有做"选择方案与版本后自动取文本"**，原因见 13.3 第 3 项 |
| C6 | **完成** | 见 13.3；同键只登记一次、不建回合原单、钱包与账本分录数不变，已用真实 Client 与浏览器证明 |
| C5 | **部分** | 每轮最多一次独立生成，结果不是可用的 JSON 对象时补写一次；失败、被护栏拒绝、校验不过都不影响主答，状态不变并记入 `maintenance_errors`。**没做**：后台"修复状态栏"接口（`POST /conversations/:id/panel/repair`）与对应的不扣电用途；截断续写没有单独处理（上游回复不完整时按现有规则报错，步骤被跳过） |
| C11、H8 | **未做** | 运营提示词测试需要为运营身份造一个受托的玩家账号来执行任务，并且要在管理端新增测试对话框；没有做 |
| C4 | **未做** | 分块记忆（表、周期、收费线、失败段跳过、缺段补记、子单与批 5 的创作者归属）没有做。批 5 14.5 第 6 项（记忆类子单的创作者归属）随之仍然待办 |
| C3、H6 | **未做** | 按标签注入系统提示、替换文本与拦截开关没有做 |
| C7 | **未做** | 聊天内图片与视频生成没有做。即使做了，现有快照没有 `purposes`，图片与视频用途会返回 `purpose_unavailable`（2.1 节） |

### 13.3 设计之外的发现与偏离

1. **内容安全检查对单段文字有 2000 字的硬上限。** `moderatedInference` 对任何一段文字（当前用户内容、全部上下文拼成的一段、输出）超过 2000 个字符直接按 `text_too_long` 拒绝，不分段。客服小助手因此把历史截到 2000 字以内（最旧的行先丢），客服模板最多 2000 字（绑定时就拒绝，`template_too_long`）。这条限制是 v1 现有的，对正式聊天同样成立（上下文超过 2000 字的回合同样会被拒），本批没有改，只记录；它也决定了 C4 的整理段、C5 的状态栏请求都不能超过 2000 字，超过时按"失败段跳过"处理。
2. **后置指令的位置。** 设计写"移到历史之后的独立 system 消息"。实际放在角色卡文本里的"历史后置指令"小节，没有改消息布局。原因：`assemble`、`requestFits` 与压缩计划都假设"一条系统消息加历史加本轮输入"，插入一条消息会改变预算与压缩的计量，风险大于收益；V4 灵芯路线也是把它并入角色提示词。
3. **绑定页的文本来自粘贴。** `product/prompts/:id/versions/:v/render` 能渲染模板文本，但管理端表单的 `body` 是同步函数，不能先发一次渲染请求再提交；服务端为此把校验值改成可选（带了就必须一致，库里存的始终是文本自己的 sha256）。若要做成选择方案与版本，需要扩展表单规格支持异步准备，属管理端共享组件的改动，没有顺带做。
4. **绑定权限。** 与提示词方案一致：超级管理员、租户代理商（`dealer`）或持 `product.prompt.manage` 的管理员；平台级绑定仅超级管理员，其他身份只能改本租户。设计 4.2 写的是"超级管理员或持权限"，把代理商加进来是为了与「提示词方案」页的可见规则一致。
5. **Platform `purposes`。** Client 接受并校验可选字段（用途集合、模型必须在同一快照内、不得重复），`executionModel(admission, purpose, fallback)` 取快照点名的模型，否则用 `fallback`。当前生产者没有这个字段，所以客服小助手用 `qwen3.7-plus`、状态栏用会话模型，二者都已在快照里。生产者（`service-admin-server/src/business/model-distribution.ts`）与 Service Admin 配置页属另一会话的范围，没有改。
6. **状态栏不单独计价。** 设计 2.2 已写明：不新增 `agent_panel` 价格行，状态栏的请求随主答原单，不额外扣费。
7. **客服小助手的输出检测有两次。** 生成时一次，读取已完成任务时按任务键再审一次结果（批 1 8.9.3 的口径），所以输出方向的检测是 2 次而不是 1 次。
8. **测试搭建。** `startClient({ business: true })` 的账号与模型快照的租户不一致，护栏按 `guardrail.configuration_unconfirmed` 拒绝；因此小助手的浏览器用例单独用聊天夹具，不与带 Business 的客服工单用例放一起。`tests/procurement-attribution.test.ts` 在与 E2E 并行时出现过一次 15 秒超时，单跑与整套重跑都通过。

### 13.4 验收表（差距清单第 6 节批 6）

| 要求 | 结论 | 证据 |
| --- | --- | --- |
| 每项生成都经护栏并缓冲交付 | **已做的项通过，C4、C7、C3 未做** | 客服小助手与状态栏都经 `JobsService.step`，输入（当前内容、上下文）与输出检测齐全，回复在任务完成前不可见；被拒的文本不进入响应或页面。`support-assistant.integration`（含被拒用例）、`support-assistant.e2e`、`agent-panel.integration`（被拒用例） |
| 媒体生成结果进生成送审，审核前不可见 | **未做** | C7 未做 |
| 记忆整理失败段跳过且不影响主答 | **未做（同类行为已在状态栏步骤上证明）** | C4 未做。状态栏步骤的失败、被拒、不可用结果都不影响主答、状态不变：`agent-panel.integration` |
| 客服小助手同键只登记一次、不扣玩家电量 | **通过** | 同键重放返回同一任务、模型一次、不同内容同键 409；任务前后钱包账本分录数与回合原单数不变：`support-assistant.integration`、端点用例、`support-assistant.e2e`（POST 一次） |
| 模型与执行用途来自 Platform 下发 | **部分** | Client 接受并使用快照里的 `purposes`，没有该字段时用现有快照里的模型；没有本地模型配置。生产者未改：`model-purposes.test.ts` |

### 13.5 待决与遗留

1. **未做的项**：C3、H6、C4（含 H5 联动、批 5 的子单归属）、C7、C11、H8；C10 的角色与记忆模板接入推理；C5 的修复接口；R1 的故事线选择、XML 面板、字体素材。
2. **Platform 下发 `purposes`**：生产者与 Service Admin 配置页（另一会话的范围）。
3. **内容安全检查的 2000 字上限**是 v1 现有行为，是否需要分段检测由用户决定；它影响所有长上下文生成。
4. **部署补授权**：Service Admin「服务间通信 → 授权」为 Admin → Client 方向补勾 `b2c.prompt-bindings`；绑定需 `product.prompt.manage`。
5. **迁移顺序**：product v30 新增两张表与一个触发器函数，没有改已有表，先迁移 Client 库再启动新版。
6. **管理端绑定页**用粘贴文本，见 13.3 第 3 项。
7. **视觉验收**：「用途绑定」页没有做浅色、深色、窄屏的逐页截图；玩家端小助手页与角色卡导入对话框只有浏览器用例，没有逐页截图。

### 13.6 验证与基线

| 项 | 结果 |
| --- | --- |
| 契约包 `bun run test` | 147 通过（批 5 为 132 以上；新增 `card-import` 9、`support-assistant` 3、`agent-panel` 3） |
| xinyuzhou-api `bun run test`（指定环境前缀） | 133 通过；两份 `bunx tsc --noEmit` 通过 |
| xinyuzhou-api `node --import tsx --test tests/*.test.ts` | 100 通过（新增 `card-import` 3、`context-work-fields` 5、`model-purposes` 4；`procurement-attribution` 在并行负载下出现过一次超时，单跑与整套重跑通过） |
| `test:all` | 729 项，723 通过，失败 6 项，与基线同名（500 simultaneous business reads、business verification history、customer ordering、pilot tenant、procurement account、review facets）；批 5 为 725 项，新增 `prompt-bindings` 4 |
| `test:migration` | 698 项，692 通过，失败同上 6 项 |
| `test:endpoints` | 2939 个请求，2937 通过；失败 2 项与基线同名（`HTTP core works, personas, conversations and durable task lifecycle`、`authentication HTTP endpoints complete registration…`）；新增三条路由（`/card/import`、`/support/assistant`）在 `application-tasks.test.mjs` 有 HTTP 用例，清单检查通过；管理端 `prompt-bindings` 经 `adminHandle` 在迁移集成用例里覆盖 |
| `test:envelope` | node 与 bun 各 1 项通过 |
| `xinyuzhou-service-rules` | 6 项通过，类型检查通过 |
| xyuno-business-admin | `bun run test` 171 个文件、1178 项通过（批 5 为 170、1175）；`bun run build` 通过 |
| xyuno-player-web | `typecheck`、`build` 通过；单元 65、集成 150（19 个文件）、E2E 27（`PLAYER_WEB_E2E_PORT=18183`）全部通过 |
| 三个服务 `bun install --frozen-lockfile` | `xinyuzhou-api`、`business-admin-server`、`client-server` 均通过，锁文件无改动 |

新增用例：`card-import.integration`（6，真实 Client）、`support-assistant.integration`（4）、`agent-panel.integration`（7）、`support-assistant.e2e`（2）、`prompt-bindings.integration.mjs`（4）、Business Admin `prompt-bindings.test.tsx`（3）、玩家端 `support-assistant.test.ts`（5）。E2E 里原"客服页没有小助手"的用例按小助手开放改写。

测试环境备注：一次被 120 秒超时打断的 E2E 会留下占着 18183 端口的开发服务器与临时 PostgreSQL，之后的整套 E2E 因此全部超时；停掉遗留进程（`pg_ctl stop`、结束该 vite）并删除临时库后重跑全部通过。

### 13.7 第二轮实施（2026-12-30）

**C4、C3、H6 做完（各有未做的子项，见 13.7.3），C10 只接入记忆模板，C7、C11、H8 仍未做。**

#### 13.7.1 提交

| commit | 内容 |
| --- | --- |
| `1e2036ce` | C4 分块记忆：迁移 product v31（`conversation_memory_blocks`，放宽 `creator_turn_sources` 的类型与两个触发器到 `memory`）；契约 `memory-blocks`；任务类型 `memory`；上下文用块替代原文；`GET /conversations/:id/memory`；子单与创作者归属；用途价格里的收费线与默认周期（H5）开始生效 |
| `ee5e17d9` | C3 与 H6 合并为一个提交（配置、注入与界面互相依赖，分开提交会各留下一半不可用的功能）：迁移 product v32（`guardrail_label_prompts`）；检测回执带标签；`moderatedInference` 注入；管理接口 `GET/POST /admin/v1/product/guardrail-label-prompts`（`b2c.guardrail-label-prompts`）；Business Admin「安全审计 → 接入设置」新增「输入风控提示」面板 |

#### 13.7.2 C4 的做法

| 项 | 实现 |
| --- | --- |
| 周期与区间 | 默认周期取用途价格设置里的 `short_memory.default_interval`（未发布价格时 15）。区间按消息序号：在没有被任何块（成功或已跳过）占用的消息里，取第一段连续、不少于一个周期的玩家—角色成对消息，取其中前一个周期。开场白等不成对的消息不入块。只整理滚动摘要尚未覆盖的消息 |
| 排队 | 回合提交并交付后，**另开一个事务**登记任务（`memory`，自动任务，最低优先级），失败只记日志，下一轮再排；块写入后立即检查是否还有到期的块（积压按序一块一块补），块被跳过则停止，由下一轮继续 |
| 长期块 | 序号上相邻、都已成功、还没有被长期块覆盖的三个短期块合并为一个长期块（取块文本为材料） |
| 模板 | 绑定了 `memory_short`、`memory_long` 的用该文本（接在摘要系统提示之后），没有绑定用内置的分段说明（取 V4）。**这就是 C10 里记忆模板接入推理的部分** |
| 模型与用途 | `executionModel('short'｜'long', 会话模型)`：快照有该用途就用快照点名的模型，否则用会话模型（与批 6 一贯的做法相同） |
| 护栏 | 每个分片都走 `JobsService.step`，输入（当前内容、上下文）与输出三次检测，缓冲后写块；护栏拒绝、上游空回复、输出两次无效（含一次修正）都记为 `skipped`，不留文本，不再自动重试，原文留在历史里 |
| 计费 | 周期**低于**收费线时，定价模型的块按 `short`（长期块按 `long`）用途价格建子单，块写入且任务完成后随任务结算；失败的段在任务完成之前先释放子单，不收费。余额不足、模型没有这个用途的价格等拒绝：不写块、不调模型，任务按 `unbilled` 完成，下一轮重新排队。FREE 模型与未发布价格时不建单 |
| 创作者归属 | 迁移把 `creator_turn_sources` 的类型约束与两个触发器扩到 `memory`，块的任务与回合用同一条链（会话 → 个人作品 → 发布 → 作者）在建任务的同一条语句里冻结；日结读 `chat_turns` 与 `creator_turn_sources` 的连接没有按类型过滤，所以已结算的块与回合一起分成，已释放的不计。**批 5 14.5 第 6 项在这里补上** |
| 上下文 | 只在历史完整（没有更早的未摘要分页）时使用；只取成功且范围内的消息没有变化的块（回滚、改写后即失效，`stale`）；候选重写只用整段在锚点之前的块；块放进系统提示的资料里（`memory_blocks`），按从新到旧装到窗口的 20% 为止，再检查装上之后留给历史的空间不低于 1200，放不下就从最旧的开始丢。被采用的块覆盖的原文不再作为历史送出 |
| 读取 | `GET /conversations/:id/memory`：按序号列出块（类型、范围、文本、状态、跳过原因、是否失效），不含内部指纹 |

#### 13.7.3 没做、偏离与待决

没做：

1. **手动重建**（`POST /conversations/:id/memory/rebuild`，`regenerate` 用途）。块写入与读取已具备，重建需要选定一块、复用同一任务并带幂等键，没有赶上。
2. **会话级周期覆盖**（`memory_settings.interval`）与 **上下文压力提前整理**：周期只取运营发布的默认值。压力情形现在由已有的滚动摘要承担。
3. 玩家端「记忆」页展示块（接口已有，页面没改）。
4. V4 旧协议备份的缺段补记：v1 没有设备备份，不适用。
5. C10 的 `role`（角色模板）与 `lingxin_lite`（灵芯精简模板）仍只能绑定、不被推理读取。V4 的角色模板是带 `intro`、`outro`、`layers` 的结构化对象，由 `renderLingxinRole` 组装整份灵芯角色提示；v1 的角色提示由 `setting()` 与 `lingxinSnapshot()` 组装，二者没有对应关系。接入需要先定模板的结构（绑定的文本现在是自由文本），再改角色提示的组装，属于单独一项设计。
6. C3 的**替换文本**：V4 把命中的文字按检测给的字符位置替换成替换文本再送模型。v1 的检测结果没有字符位置，被拒绝的输入也不会送到模型，没有可替换的东西，所以 H6 页面只有通用提示、标签提示与处理开关，没有替换文本，也没有为它保存任何配置。

偏离设计文档：

| 项 | 设计 | 实际 | 原因 |
| --- | --- | --- | --- |
| 收费线方向 | 8.2 写“低于收费线的短期整理不收费” | 周期**低于**收费线才收费，达到或超过不收费 | 照 V4 `chat.md`（会话周期低于收费线时每份成功保存的短记收一次单价）。默认 15/15 时短期块不收费 |
| 子单归属 | 8.4：`chat_turns` 加 `parent_action` 列，日结按它取主单的来源 | 不加列；块的任务本身在创建时按同一条链冻结归属 | `chat_turns` 是批 2 的账本表，改它要碰账本函数（不变量 1）。结果相同：同一会话同一作品，同一作者 |
| 整理材料分片 | 沿用滚动摘要的 5000 字分片 | 每片最多 1000 字 | 内容安全检查对任何一段超过 2000 字的文本直接拒绝（13.3 第 1 项）；用户消息里还有任务说明与上一片摘要。一个 15 轮的块因此要几次连续的模型调用 |
| 排队的事务 | 8.3：回合的同一事务内登记 | 回合提交后另开事务 | 排队里要读绑定模板、做一次查询，任何一步出错都会让整个回合回滚；块是维护项，不应拖累主答 |
| 注入方式 | 9：追加一条 system 消息 | 并入第一条系统消息的末尾 | 部分上游要求系统消息只在开头；消息数不变，窗口计量不变 |
| H6 页面位置 | “护栏策略页” | 「接入设置」页里实时防护策略下方的独立面板 | 该页就是护栏策略所在；独立面板避免改动已有面板的状态 |
| 回执标签 | 回执带标签 | 只在首次判定的通过结果里带；同一操作的重放不带 | 重放走缓存，保存的评估没有标签；重放只发生在崩溃恢复，此时那一步的上游请求本来就以原键为准 |

待决：

1. 内容安全检查的 2000 字上限（13.3 第 1 项）现在直接决定记忆块要几次调用，建议由用户决定是否分段检测。
2. Platform 下发 `purposes`（批 6 一贯待决），块目前用会话模型。
3. 部署：先迁移 Client 库到 product v32 再启动新版（v31 会改 `creator_turn_sources` 的约束并重建两个触发器，短暂持表锁）；Service Admin「服务间通信 → 授权」为 Admin → Client 方向补勾 `b2c.guardrail-label-prompts`，只有超级管理员可读写。
4. 已有大量历史的会话在升级后会从滚动摘要之后的第一段开始，一轮补一块（块写入后立即接着补），期间每块几次模型调用；运营如要限速需另定。
5. 视觉验收：「输入风控提示」面板没有做浅色、深色、窄屏的逐页截图。

#### 13.7.4 验证

| 项 | 结果 |
| --- | --- |
| 契约包 `bun run test` | 158 通过（第一轮 147；新增 `memory-blocks` 6、`guardrail-prompts` 5） |
| xinyuzhou-api `bun run test`（指定环境前缀） | 133 通过；两份 `bunx tsc --noEmit` 通过 |
| xinyuzhou-api `bun run test:tsx` | 123 通过（新增 `memory-context` 4） |
| `test:all` | 732 项，726 通过，失败 6 项，与基线同名（500 simultaneous business reads、business verification history、customer ordering、pilot tenant、procurement account、review facets）；新增 `creator-revenue` 的记忆块归属 1 项、`guardrail-label-prompts` 2 项。机器负载高（其他会话同时在跑）时，`wallet-jobs` 的两项（“an order whose settlement was lost…”、“turn orders follow their tasks…”）曾超时失败，单独重跑与低负载下整套重跑都通过 |
| `test:migration` | 701 项，695 通过，失败同上 6 项 |
| `test:endpoints` | 65 项，63 通过；失败 2 项与基线同名（`HTTP core works…`、`authentication HTTP endpoints…`）。`HTTP core works…` 在审核决定一步就失败（基线原因），排在它后面的新读取用例 `GET /conversations/:id/memory` 没有机会执行，这条路由改由玩家端集成用例经真实 HTTP 读取证明 |
| `test:envelope` | node 与 bun 各 1 项通过 |
| `xinyuzhou-service-rules` | 6 项通过 |
| xyuno-business-admin | `bun run test` 172 个文件、1182 项通过（第一轮 171、1178；新增 `label-prompts` 4）；`bun run build` 通过 |
| xyuno-player-web | `typecheck`、`build` 通过；单元 65、集成 158（第一轮 150；新增 `memory-blocks` 5、`guardrail-label-prompts` 3）、E2E 27（`PLAYER_WEB_E2E_PORT=18183`）全部通过；E2E 结束后没有遗留 18183 的进程与临时库 |
| 三个服务 `bun install --frozen-lockfile` | `xinyuzhou-api`、`business-admin-server`、`client-server` 均通过，锁文件无改动 |

新增用例：集成（真实 Client）`memory-blocks`——整理成块并经检测、块替代原文、回滚后失效、护栏拒绝的段跳过且不重试、三个短期块合并为长期块、定价模型的子单结算与失败释放、余额不足不写块且补足后接续；`guardrail-label-prompts`——无配置请求不变、自带提示或通用提示、去重、关闭与未知标签不追加、保存的步骤请求不含提示。迁移集成：`creator-revenue` 增一项（块任务冻结归属、已结算块与回合一起分成、已释放不计）；`guardrail-label-prompts`（权限、版本、重放、追加式、审计不含原文）。

### 13.8 第三轮实施（2026-12-30）

**C11、H8 做完；C7 做完图片部分，视频与计费没有做（原因在 13.8.4）。** 批 6 的十一项里没有整项未动的了，仍未做的子项集中列在 13.9.2。

#### 13.8.1 提交

| commit | 内容 |
| --- | --- |
| `bd64f5e6` | C11 运营提示词测试：`POST /admin/v1/product/prompt-tests`（`prepare`、`send`）与 `GET ?task=`；服务间授权补 `b2c.prompt-tests` |
| `af2c0e3a` | H8 Business Admin「提示词方案」已发布版本的「测试此版本」对话框 |
| `b50bd069` | C7 会话内生成图片：迁移 product v33，`POST/GET /conversations/:id/media`、独立工作器、送生成送审 |
| 本记录所在提交 | 第三轮记录、批 6 总验收表、差距清单批 6 标完成 |

#### 13.8.2 C11、H8 的做法

| 项 | 实现 |
| --- | --- |
| 接口 | `prepare`：上传测试角色卡（JSON、PNG、XML，base64），复用 C14 的解析与创作规则校验，返回角色名、内容与导入报告，不保存。`send`（必带 `Idempotency-Key`）：带 `prompt_id`、`version`、模板文本、角色卡、对话记录（至多 40 行）与本轮输入，登记一次测试并返回任务号。`GET /prompt-tests?task=` 读取状态与回复 |
| 执行身份 | 由 Client 的测试账号执行：账号 SK 放在 `PROMPT_TEST_SK_FILE` 指向的文件里（V4 的 `WEBAPP2_PROMPT_TEST_SK` 同义），每次登记时读取，可轮换。没有配置时 `send` 返回 503 `prompt_test_account_unconfigured`，不登记任务。任务属于测试账号，不属于任何玩家，也不属于发起的运营 |
| 请求 | 系统消息第一条是模板文本，其后是 `assemble` 组出的角色卡与对话记录（开场白作为第一句助手消息），最后是被测的一句。登记前与执行时用同一个函数 `promptTestMessages`，登记时接受的就是执行时发出的 |
| 护栏与记账 | 走 `JobsService.step`，输入（被测的一句、其余上下文）与输出三次检测，缓冲交付，被拒的回复不出现在读取结果里。网关记账用途 `system_preview`，没有回合原单、没有钱包分录。登记前先量：模板、角色卡与对话记录合计超过 2000 字时直接返回 400 `text_too_long` 并写明字数 |
| 权限、租户与审计 | 超级管理员、租户代理商或持 `product.prompt.manage` 的管理员；一个测试只有发起人与超级管理员读得到（别人 404）。审计 `prompt_test.send` 记方案、版本、字数、对话行数，不记模板、角色卡与回复的正文 |
| H8 页面 | 提示词方案的已发布版本里「测试此版本」：先用方案自己的 `render`（模板模式）取模板文本，再上传角色卡、写本轮输入、发送，每 1.5 秒读取直到结束。解析与发送各带固定请求编号，结果未知（超时、断网）时沿用原编号重试，服务端同编号只登记一次。角色卡不符合创作规则时不能发送并说明原因。关闭保护沿用 `GuardedDialog`：选了文件或写了输入后关闭要确认 |

#### 13.8.3 C7 的做法

| 项 | 实现 |
| --- | --- |
| 接口 | `POST /api/v1/conversations/:id/media`（`Idempotency-Key`，`operation` 为 `image.generate` 或 `image.edit`，`prompt` 至多 2000 字，`image.edit` 另带 1 至 3 个自己的素材编号）；`GET /conversations/:id/media` 与 `/media/:jobId`。同键同内容返回原任务，同键不同内容或不同会话 409 |
| 任务 | 追加迁移 product v33 的表 `conversation_media_jobs`，由独立的小工作器领取（租约 120 秒，并发 4）。没有用 `generation_jobs`：它每个账号同时只运行一个任务，一张慢图会挡住玩家的聊天回合。工作器跟随 worker 与 legacy 角色的生命周期启动、停止，`client` 角色只收请求 |
| 阶段 | `queued`（提示词过内容安全检查，取参考图地址）→ `generating`（问供应商一次，请求键固定为任务号）→ `saving`（取回成品、私有暂存）→ `submitting`（送生成送审）→ `in_review`。每一步先记录再做下一步，后两步可安全重试（暂存与送审各有固定键，同键返回原结果）；存储或送审暂时不可用时每 30 秒重试，满一天放弃 |
| 结果未知 | 工作器在 `generating` 期间死掉，任务记为 `unknown`，**不会再次提交**；供应商只在明确回报“未受理”或“已拒绝”时才记为 `failed`，其他异常一律 `unknown`。提示词被护栏拒绝时记为 `failed`，供应商不会被问到。令牌失效时记为 `failed`（`permission_denied`） |
| 审核前不可见 | 成品用 `AssetService` 的生成暂存上传（与外部生成方同一条路径：账号私有、没有引用授权），再 `GenerationReviews.submit`（来源 `media:<任务号>`、版本 1）。`GET` 任务的返回在审核通过前只有任务号、操作、提示词、状态和时间，没有素材编号、地址与审核编号；`/assets/:id` 读不到该素材，`/me/generated-results` 为空。审核通过后任务显示 `succeeded` 并给出图片编号和短期有效的地址，被驳回显示 `rejected`（`review_rejected`），被取代显示 `cancelled` |
| 模型 | `executionModel('image', null)`：快照没有 `purposes` 里的 `image`，返回 409 `purpose_unavailable`，所以**在现有快照上图片不可用**；有的话还要求该模型对该配置授予 `image` 能力（`model-admission` 的准入，不绕过）。下发给图片的模型必须是已绑定本地供应商的外部模型，快照准入只留下网关内置路线与已绑定的供应商模型 |
| 供应商 | 以端口 `VisualProvider`（`generate`、`download`）注入，**默认没有接**：未接时 `POST` 返回 503 `media_generation_unavailable`。网关的图像协议不在本仓库，不照猜测实现；测试用本地桩 |
| 限制 | 每个账号同时最多 3 个未结束的图片任务（429 `media_busy`），在没有计费的前提下限制花销 |

#### 13.8.4 没做、偏离与待决

没做：

1. **视频**（`video.fromText`、`video.fromImages`、`video.fromVideo`）。生成送审只能让审核员看到图片与音频（`generated_images`、`generated_audio`，Business Admin 的审核证据页只渲染这两类），视频即便生成了也没法合规地展示，也没法让审核员看到再放行。三种操作现在返回 409 `video_unavailable`，不生成也不暂存。要做需要同时改：Client 的 `generation_reviews`（新增视频列与取证触发器）、案卷归档的送审与“有无产出”判断（`business/cases/workflows.ts`、`data/cases/workflows.ts`、Business 库 `0028` 起的函数）、Business Admin 审核证据页的视频播放、MP4 解析（V4 的 `mp4.mjs`）与玩家端播放，是单独一项设计。
2. **计费**。设计 2.2 与任务约定要求按批 2 用途价格建子单。批 2 的账本只认 `turn`、`replace`、`candidate`、`rewrite`、`summary`、`short`、`long`、`regenerate`（`billing.chat_turns.operation` 的 CHECK 与 `turn_reserve` 的校验），给 `image`、`video` 加用途要重定义账本函数并改 CHECK，设计 1 的不变量明确不做。V4 的媒体任务本身也不计费（`media-jobs.mjs` 没有计费调用）。因此图片任务不建回合原单、不扣玩家电量，创作者归属也随之没有对象。前提保护是：快照不点名 `image` 用途时功能不可用，点名由 Platform 决定；每个账号同时最多 3 个未结束任务。**要在 Platform 开放图片之前决定计费方式。**
3. **内容溯源登记**（差距清单 C7 写“结果进生成送审与内容溯源”）。现有溯源只登记文本输出（`content_output_assets` 的 `mime_type` 约束为文本），图片没有对应的登记与标识嵌入；没有做。
4. **玩家端入口**。玩家端没有 V4 的 `ConversationMediaTools` 对应组件（复制基线里没有），本轮没有写 Vue 页面；接口与 `v1Features` 都没有为它开关。
5. **供应商适配器**（见 13.8.3）与 Platform 的 `purposes` 生产者（`service-admin-server`，另一会话的范围）。
6. **用量事件**。设计 2.2 写“只写 `product_usage_events`”，客服小助手（C6）实际也没有写，C11 同样没有写；提示词测试由 `product_admin_audit` 记录，客服小助手没有单独记录。

偏离设计文档：

| 项 | 设计 | 实际 | 原因 |
| --- | --- | --- | --- |
| C11 记账用途 | 6 节 `operator_test` | 网关用途 `system_preview` | 托管价格函数只接受 `user`、`summary`、`profile`、`system_preview`，V4 的运营测试也用 `system_preview`；`operator_test` 会被账本拒绝 |
| C11 执行身份 | 运营的受托账号 | 配置的测试账号（`PROMPT_TEST_SK_FILE`） | 任务需要一个真实账号与可重新认证的凭据；运营不是玩家账号。与 V4 做法一致 |
| C11 `prepare` | 返回测试会话快照摘要 | 返回解析后的角色卡内容，`send` 时带回并再次校验 | 服务端不保存中间状态，登记仍是唯一的写入点 |
| C7 任务类型 | 10 节：`jobs` 新增 `media_image`、`media_video` | 独立表与工作器，只有图片 | 见 13.8.3 的“任务”一行 |
| C7 供应商查询 | 提交后每个周期轮询 | 图片是一次同步调用，没有轮询 | 图片只有一次调用；视频的轮询随视频一起没做 |
| C7 提示词长度 | V4 12000 字 | 2000 字 | 内容安全检查对单段文字的上限（13.3 第 1 项） |

待决：

1. 开放图片前：计费方式（给账本增加用途，或定为免费并另设额度）、供应商适配器与网关协议、Platform 的 `purposes` 与模型 `image` 能力、是否登记内容溯源。
2. 视频是否做、怎么让审核员看到（见 13.8.4 第 1 项）。
3. 部署：先迁移 Client 库到 product v33，再启动新版；为 Admin → Client 方向补勾 `b2c.prompt-tests`；Client 配置 `PROMPT_TEST_SK_FILE`（测试账号需在本节点租户内，有聊天权限）。
4. 提示词测试的 2000 字上限（13.3 第 1 项）让大角色卡几乎都测不了，仍待决定是否分段检测。
5. 视觉验收：提示词测试对话框没有做浅色、深色、窄屏的逐页截图。
6. 发现并记录、没有改：C6 客服小助手的网关记账用途目前仍是 `user`（设计 5 节写 `support`），因为托管价格函数不认 `support`，该用途也不扣费，没有实际影响。

### 13.9 批 6 总验收表（2026-12-30）

#### 13.9.1 差距清单第 6 节的验收要求

| 要求 | 结论 | 证据 |
| --- | --- | --- |
| 每项生成都经护栏并缓冲交付 | **通过**（图片的成品不经文字检测，而是进生成送审） | 客服小助手、状态栏、记忆块、提示词测试的回复都经 `JobsService.step` 三次检测，被拒文本不出现在响应或页面：`support-assistant`、`agent-panel`、`memory-blocks`、`prompt-tests` 的集成用例。图片的提示词先过输入检测，被拒时不调用供应商：`conversation-media` |
| 媒体生成结果进生成送审，审核前不可见 | **图片通过，视频没做** | 审核前任务读取没有任何成品信息、素材读取 404、收件箱为空，通过后才有地址，驳回不展示：`conversation-media.integration` 与 `media-jobs.integration` |
| 记忆整理失败段跳过且不影响主答 | **通过** | `memory-blocks.integration`（第二轮） |
| 客服小助手同键只登记一次、不扣玩家电量 | **通过** | `support-assistant.integration`、端点用例 |
| 模型与执行用途全部来自 Platform 下发 | **Client 侧通过，生产者没做** | Client 接受并使用快照的 `purposes`（含 `image`、`prompt_test`），没有本地模型配置；没有该字段时记忆、状态栏、客服、提示词测试用快照里已有的模型，图片不可用。生产者在 `service-admin-server`，另一会话的范围 |

#### 13.9.2 各项最终状态

| 项 | 状态 | 仍未做的子项 |
| --- | --- | --- |
| C3、H6 | 完成 | 替换文本（检测结果没有字符位置，13.7.3 第 6 项） |
| C4 | 部分 | 手动重建、会话级周期覆盖、压力提前整理、玩家端记忆页 |
| C5 | 部分 | 后台“修复状态栏”接口、截断续写 |
| C6 | 完成 | — |
| C7 | 部分 | 视频、计费与创作者归属、内容溯源登记、玩家端入口、供应商适配器 |
| C10、H9 | 部分 | `role`、`lingxin_lite` 绑定不被推理读取，“重新生成提示词” |
| C11、H8 | 完成 | 测试对话框的视觉验收 |
| C14 | 完成（文字字段） | 展示标记、样式、小剧场、外链图片、位置选择 |
| R1 遗留 | 部分 | 故事线选择、舞台开关、XML 面板、字体素材 |
| Platform `purposes` 生产者 | 未做 | `service-admin-server` 与 Service Admin 配置页（另一会话） |

#### 13.9.3 第三轮验证与基线

| 项 | 结果 |
| --- | --- |
| xinyuzhou-api `bun run test`（指定环境前缀） | 133 通过；`bunx tsc --noEmit` 与 `bunx tsc -p tsconfig.production.json --noEmit` 通过 |
| xinyuzhou-api `bun run test:tsx` | 123 通过 |
| `test:all` | 745 项，739 通过，失败 6 项，与基线同名（500 simultaneous business reads、business verification history、customer ordering、pilot tenant、procurement account、review facets）；第二轮为 732 项，新增 `prompt-tests` 6、`media-jobs` 7 |
| `test:migration` | 714 项，708 通过，失败 6 项，与 `test:all` 的 6 项同名 |
| `test:endpoints` | 65 项，63 通过；失败 2 项与基线同名（`HTTP core works…`、`authentication HTTP endpoints…`）。新增三条路由（`POST/GET /conversations/:id/media`、`GET /conversations/:id/media/:id`）在 `application-tasks.test.mjs` 有 HTTP 用例（校验、归属、无供应商时 503），清单检查通过；管理端 `prompt-tests` 经 `adminHandle` 在迁移集成用例覆盖 |
| `test:envelope` | node 与 bun 各 1 项通过 |
| 契约包 | 158 通过（本轮没有改动契约包） |
| `xinyuzhou-service-rules` | 6 项通过，类型检查通过 |
| xyuno-business-admin | `bun run test` 173 个文件、1188 项通过（第二轮 172、1182；新增 `prompt-tests` 6）；`bun run build` 通过 |
| xyuno-player-web | `typecheck`、`build` 通过；单元 65、集成 167（23 个文件，第二轮 158；新增 `prompt-tests` 4、`conversation-media` 5）、E2E 27（`PLAYER_WEB_E2E_PORT=18183`）全部通过。结束后 18183 没有遗留进程；一次被 120 秒超时打断的前台集成运行留下 9 个临时 PostgreSQL，已逐个核对库内是 `endpoint_player_*` 后停止并删除目录 |
| 三个服务 `bun install --frozen-lockfile` | `xinyuzhou-api`、`business-admin-server`、`client-server` 均通过，锁文件无改动 |

新增用例：迁移集成 `prompt-tests`（6）、`media-jobs`（7）；真实 Client 集成 `prompt-tests`（4）、`conversation-media`（5）；Business Admin `prompt-tests`（6）；端点用例在 `application-tasks` 内补会话媒体的校验与归属。
