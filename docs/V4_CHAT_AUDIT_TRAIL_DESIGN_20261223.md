# V4 对话全链路留痕方案：API、可视化分析与数据存储（2026-12-23，2026-12-27 改版）

> **方向变更（2026-12-29）：方案的落点从 V4 改为 v1。** 用户决定只在 v1 上做，不改 `xyuno-v2`，最终由 v1 取代 V4（见 [差距清单](V4_FEATURES_ON_V1_GAP_20261229.md)）。第 1–10 节按 V4 链路（chat-server、SLS 归档、本机转发器）写成，保留作历史；实施时以下面"0. v1 落点"为准。需求本身（记录用户请求、请求参数、人工审核、机器审核、生成返回，并能可视化分析）不变。

## 0. v1 落点（2026-12-29）

**v1 链路现状**（路径相对 `xyuno-backend/services/xinyuzhou-api/`）：

| 需求环节 | v1 已有的记录 | 位置 |
| --- | --- | --- |
| 用户请求与会话 | Client 服务端持久会话、消息、任务（`conversations`、`messages`、`generation_jobs`、`generation_events`） | `backend/db/schema.sql` |
| 请求参数（实际发给模型的请求）与模型输出 | 每个生成步骤的 `request` 与 `result` JSON 存在 `generation_steps`（音频输入会被清除）；供应商执行回执在 `provider_executions.response` | `backend/db/schema.sql:244-251,371-383`；`src/business/jobs/service.ts:411-426`；`src/data/repositories/jobs.ts:98` |
| 机器审核 | Client 每轮三次调用 Business 护栏（输入、上下文、输出），通过后才交付；结果写 Business `security_audit_records` 等表，但护栏写入不带正文（`content` 列存在而未写） | `src/runtime/inference-moderation.ts:198-228`；`backend/migrations/business/0017-security-audit.sql:13`；[链路摸查](V4_CHAT_REQUEST_CHAIN_SURVEY_20261223.md)结论 5 |
| 人工审核 | Business 风险复核、审核工单与案卷，R4 专岗隔离 | `backend/migrations/business/0021-risk-reviews.sql`、`0037-restricted-review-index.sql`；[审核分流](V1_MODERATION_ROUTING_20261214.md) |
| 生成内容返回 | Client 消息即下发正文；生成的图片、音频经生成送审与内容溯源 | `backend/migrations/0012-content-output-assets.sql`、`0013-generation-audio.sql` |
| 保留期 | Business 审计保留设置 | `backend/migrations/business/0042-audit-retention-settings.sql` |
| 可视化入口 | Business Admin「安全审计」下的审计总览、用户内容审计、用户安全分析、生成内容台账、内容溯源核验、接入设置 | `xyuno-business-admin/src/app/navigation.ts:29-34` |

**各节按 v1 重写的要点：**

| 原章节 | v1 下的处理 |
| --- | --- |
| 1 现状 | 改写为上表。V4 的 SLS 归档、`V4_CHAT_ARCHIVE*` 开关、本机转发器不再涉及 |
| 2 缺口 | 按 v1 重新列：用户原始输入（替换前）与操作类型是否单独记录；护栏审计记录不带正文；`generation_steps` 的保留期与清理规则未与审计保留期对齐（待核实）；没有按轮串起各阶段的时间线与查询 API |
| 3 总体思路 | 第 1 条"沿用 SLS 归档"改为"正文以 Client 库现有记录为准"；留痕键改为 v1 的请求 ID 与护栏 `operation_id`；第 4 条"把审核挪到服务端"在 v1 已是现状，删除 |
| 4 数据存储 | 三层改为：正文层＝Client 库（已有）；元数据层＝Business 审计库，在 `security_audit_records` 基础上补阶段与关联键；工作流层＝Business 风险复核与工单（已有）。Business 不复制正文。是否另把正文长期归档到对象存储或 SLS，取决于第 9 节第 1、2 条 |
| 5.1 机器审核 | v1 已在服务端三次检测并缓冲交付（用户 2026-12-29 决定），"输入审核迁到服务端""浏览器并行过渡""下线浏览器检测"都删除 |
| 5.2 人工审核 | 直接复用 Business 风险复核、审核工单与 R4 隔离，不另起一套 |
| 6 API | 查询 API 挂在 Business 管理接口下；列表、时间线、统计读 Business 元数据；展开正文由 Business 经受托管理员命令向 Client 读取，保留"POST 带理由、每次访问留审计"的规则 |
| 7 可视化 | 放 Business Admin「安全审计」，与「生成内容台账」合并考虑；Grafana 只看技术指标 |
| 8 监控 | 指标按 v1 角色（client、business-admin、moderation、worker）埋点，名称沿用；删去 relay、SLS 上传相关指标 |
| 9 待决 | 第 1–3 条（法务：留存依据、原始层保留期 3650 天、被拒回复能否保留；存储资源；能否丢失）**保留，待用户与法务决定**；第 4 条首字延迟按缓冲交付已定，只需实测；第 5、6、8 条保留；第 7 条已定为 Business Admin；第 9 条改为"哪些租户启用留痕" |
| 10 分阶段 | 按 v1 重排：先补元数据与关联键、只读时间线与统计；再做正文展开与访问审计；最后接人工审核入口。不再有 V4 侧阶段 |

完整的 v1 版方案在第 9 节第 1–3 条有结论后另写。

需求：完整记录用户的 API 请求和返回，覆盖用户请求、请求参数、人工审核及结果、LLM（机器）审核及结果、系统生成的返回内容，并能对整条流程做可视化分析。

本文是概要方案，只定方向、边界和分工，不展开字段与接口细节。现状核对基于 xyuno-v2 `origin/main` `8c08553`（2026-12-27），只读；下文 `v2/` 指该仓库。xyuno-v2 的改动全部需要该仓库另行授权。存储资源待向上申请，本方案不预设容量。

改版说明：初版按"服务端完全不留正文"设计，与事实不符。v2 已有一套聊天归档（见第 1 节），本版改为在其基础上补齐缺口，而不是另起一套。

## 1. 现状：v2 已有的聊天归档

| 项 | 内容 | 依据 |
| --- | --- | --- |
| 开关 | `V4_CHAT_ARCHIVE=1` 采集请求；`V4_CHAT_ARCHIVE_REPLIES=1` 另外采集回复与下发正文。默认关闭，只用于 COM 独立部署 | `v2/packages/business-core/inference/private-archive.mjs`；`v2/deploy/scripts/chat-archive/README.md` |
| 管道 | 聊天进程（含工作池子进程）→ 本机 Unix socket → 独立 Python 转发器 → 阿里云 SLS 北京内网 | `v2/deploy/scripts/chat-archive/relay.py`、`xyuno-com-chat-archive.service` |
| 存储 | SLS `xyuno-com-production/chat-request-raw`，服务端加密，TTL 3650 天；只给元数据字段建索引，关闭全文索引；写入角色只能写，读权限另行审批 | 同上 README |
| 关联键 | `parent_request_id` = 本轮对话请求 ID；每次派发一个 `event_id`；正文超长按 `part`/`parts` 分片 | `private-archive.mjs`、`relay.py` |
| 阶段 `stage` | 模型派发（内联 Agent 或直连 HTTP，按 `provider_model` 区分主线与回退）、网关入口 `gateway`、最终下发 `delivery` | 同上 |
| 正文 | `request_body` 为实际发给模型的 JSON（含系统提示、角色卡、历史与记忆）；`response_body` 为第一条助手正文；`delivery` 记录下发给设备的最终正文 | 同上 |
| 不记录 | 命中媒体、签名、已知凭据模式时只留元数据（`omitted`）；被拒答或过滤的回复；推理字段、工具参数、鉴权头、设备快照；回复模式下的独立摘要、画像、状态栏修复调用；独立远程 Agent、媒体调用 | README"验收与回查"第 4、5 条 |
| 可靠性 | 内存有界队列（32 条 / 16 MiB）、单条 4 MiB 上限、短重试；可能重复，也可能丢失；失败只在 stderr 打 `chat.archive.failure <code>` | `private-archive.mjs`、README"运行边界" |
| 查询 | 只有 SLS 控制台按字段手工查询，并按 `part` 手工拼接正文 | README"验收与回查"第 2、3 条 |

## 2. 对照需求的缺口

| 需求环节 | 已覆盖 | 缺口 |
| --- | --- | --- |
| 用户请求 | 有 `account_id`、`conversation_id`、`parent_request_id`、时间 | 没有请求入口这一阶段：操作类型（发送、重说、改写、候选）、租户、作品、客户端类型都未记录 |
| 请求参数 | 发给模型的完整 JSON | 用户原始输入（替换前）不在其中；模型请求里是替换后的文本，且混在整段 messages 中 |
| 机器审核 | 无 | 输入检测在浏览器完成，只有 journald 里的 `input_moderation.client_report`，未进入归档；输出没有电子护栏检测 |
| 人工审核 | 无 | 私聊没有人工审核流程 |
| 生成内容返回 | 模型原始回复、最终下发正文 | 被拒答的回复不记录（有意为之）；灵芯经网关后的桥接层请求无法证明 |
| 分析 | 无 | 没有查询 API，没有按轮还原的视图，没有汇总统计 |

## 3. 总体思路

1. **沿用现有归档作为正文存储**。不改它的分片、加密、权限和保留策略，只增加阶段。
2. **一轮对话一条留痕，以 `parent_request_id` 为留痕键**（下称 trail）。所有阶段事件都带它。
3. **补三个阶段**：请求入口 `ingress`、机器审核 `moderation`（输入、输出各一条）、人工审核 `human_review`。
4. **把审核挪到服务端**。输入审核从浏览器移到 chat-server，新增输出审核。这样审核对象就是实际发给模型、实际下发给用户的文本。
5. **正文与元数据分开**。正文只在 SLS 原始库；另建一份不含正文的元数据，供列表、统计和可视化使用，权限比正文宽。
6. **读取统一经过后端查询 API**，不让人直接进 SLS 控制台查正文。查看正文需要单独授权，每次查看都留痕。

## 4. 数据存储

### 4.1 三层

```mermaid
flowchart LR
  subgraph V4["xyuno-v2 COM 部署"]
    CS[chat-server / 工作池] -- "/archive（Unix socket）" --> RL[archive relay]
    RV[人工审核服务] -- 事件 --> RL
  end
  RL -- "正文 + 元数据" --> RAW[(SLS chat-request-raw\n正文，TTL 按合规)]
  RL -- "元数据，无正文" --> META[(SLS chat-trail-meta\n元数据，SQL 分析)]
  RV <--> PG[(PostgreSQL\n人工审核工作流状态)]
  API[留痕查询 API] --> RAW & META & PG
  UI[管理端可视化] --> API
```

| 层 | 存放 | 内容 | 保留与权限 |
| --- | --- | --- | --- |
| 原始层 | SLS `chat-request-raw`（已有） | 每个阶段事件的完整记录，含正文分片 | 保留期按合规（当前 TTL 3650 天）；只有查询 API 的只读身份可读 |
| 元数据层 | SLS 新库 `chat-trail-meta` | 同一事件去掉 `request_body`、`response_body`，另加审核结论、文本长度、正文摘要指纹 | 保留期独立配置，开启 SQL 分析与字段索引；供列表、统计与看板 |
| 工作流层 | PostgreSQL | 人工审核队列、领取、结论、revision、幂等键 | 业务库，走现有事务与权限；结论同时作为 `human_review` 事件写入前两层 |

- 元数据层由 relay 在写入原始层的同时派生，不让应用写两份，避免两边不一致。
- 选 SLS 而不是把元数据放进 PG 的理由：写入量与对话量同级，SLS 自带按时间分片、SQL 聚合和保留期，不占业务库连接和磁盘。工作流状态需要事务、领取与 revision，因此单独放 PG。
- 存储资源确定后，按"原始层正文量 / 天 × 保留天数"反推。资源不足时，先缩短原始层正文的保留期，元数据层与审核结论优先保留。

### 4.2 事件模型（概要）

沿用现有记录格式，只扩充 `stage` 取值和少量字段：

| stage | 产生方 | 主要内容 | 新增 / 已有 |
| --- | --- | --- | --- |
| `ingress` | chat-server 收到本轮请求、解密材料后 | 租户、操作类型、作品、模型、客户端；`request_body` 为本轮用户原始输入 | 新增 |
| `moderation` | chat-server 输入审核、输出审核完成后 | `direction`（input/output）、审核服务、风险等级、标签、供应商请求号、决定（放行 / 替换 / 拒绝 / 失败）；输入的 `response_body` 为替换后文本 | 新增 |
| 模型派发（现有 stage 值） | 工作池 / HTTP 直连 | 实际发给模型的 JSON、模型回复、回退链 | 已有 |
| `gateway` | 网关入口 | 原生网关请求 | 已有 |
| `delivery` | chat-server 下发时 | 最终下发正文、sent / disconnected | 已有 |
| `human_review` | 人工审核服务 | 审核人、结论、处置、关联的审核来源 | 新增 |

被拒绝的内容：现有规则不记录被拒答的回复。需求要求完整留痕时，被输出审核拒绝的模型回复应当保留，以便人工复核。这需要法务确认，并只在原始层保存、只对专岗开放。见第 9 节。

## 5. 机器审核与人工审核

### 5.1 机器审核

- **输入审核**移到 chat-server，在 `ingress` 之后、派发之前执行。沿用 `TextModerationPlus`（`llm_response_moderation`）和运营配置的替换、拦截规则。浏览器端检测与 STS 签发保留一段过渡期，两边并行，以服务端结果为准；稳定后下线浏览器端。
- **输出审核**为新增。流式输出先缓冲，审核通过再下发，做法与 remake v1 护栏一致；首字延迟要单独测。延迟不可接受时，退路是边出边审、命中即撤回。
- 审核失败按保守策略拒绝；是否允许降级放行由运营配置，降级在 `moderation` 事件中标明。
- 需求中的"LLM 审核"本方案按电子护栏理解。若另需大模型二次审核，作为同一 `moderation` 阶段的另一种 `provider` 接入。

### 5.2 人工审核

- 进入队列的来源：机器审核高风险但未拒绝、输出被拒绝、用户举报、运营抽检。
- 审核员在可视化页面里看到该轮完整时间线，正文需单独授权展开（6.3）。
- 结论用 revision 与幂等键提交，提交后写 `human_review` 事件。
- 尽量复用 remake 已有的风险复核、审核案卷和 R4 专岗隔离，不在 V4 另起一套（取决于第 9 节存放位置的决定）。

## 6. API（概要）

### 6.1 写入（内部）

| 接口 | 调用方 | 说明 |
| --- | --- | --- |
| `POST /archive`（Unix socket，已有） | chat-server、工作池 | 扩充 `stage` 白名单与字段校验，接收 `ingress`、`moderation` |
| `POST /archive`（同一 relay） | 人工审核服务 | 接收 `human_review`。审核服务与 relay 不在同一主机时，改由审核服务用独立的只写身份直写 SLS，记录格式不变 |

写入仍是异步、不阻塞对话。是否要求零丢失见第 9 节；若要求，需在 relay 前加持久队列（现有 README 已指出）。

### 6.2 查询（管理端）

路径前缀暂定 `/admin/v1/audit-trails`，最终挂在哪个后端见第 9 节。

| 接口 | 用途 | 返回正文 |
| --- | --- | --- |
| `GET /audit-trails` | 按时间、租户、账号、会话、模型、操作类型、审核结论、终态、是否回退筛选，分页列出留痕 | 否 |
| `GET /audit-trails/{trail_id}` | 单轮时间线：各阶段事件、耗时、回退链、审核结论、人工结论 | 否 |
| `POST /audit-trails/{trail_id}/bodies` | 展开正文；请求体必须填写查看理由；按 `part` 拼接并校验长度后返回 | 是 |
| `GET /audit-trails/conversations/{conversation_id}` | 同一会话的各轮留痕，按时间排序 | 否 |
| `GET /audit-trails/analytics` | 汇总：漏斗、各阶段耗时分布、审核命中与拒绝、回退率、`omitted` 比例；按天、模型、租户分组 | 否 |
| `GET /audit-trails/reviews`、`POST /audit-trails/{trail_id}/reviews` | 人工审核队列与提交结论（revision、幂等键） | 队列不含正文 |
| `POST /audit-trails/exports` | 导出申请，审批通过后生成；导出含正文时同样记理由 | 视审批 |

规则：

- 列表、时间线、统计只读元数据层；只有 `bodies` 和审批后的导出读原始层。
- 展开正文用 `POST` 而不是 `GET`，以便携带理由，也避免正文出现在 URL、代理日志或浏览器历史中。
- 每次展开、导出都写访问审计（谁、何时、哪条、理由），审计本身不含正文。
- 租户隔离：租户管理员只能查本租户；跨租户只限平台超级管理员。

### 6.3 权限

| 权限 | 能做什么 |
| --- | --- |
| 留痕元数据查看 | 列表、时间线、统计 |
| 留痕正文查看 | 展开正文（逐条授权或按岗位授权） |
| 人工审核 | 领取、提交结论 |
| 留痕导出 | 发起导出；审批另需审批人 |
| 严重内容专岗 | 查看 R4 等严重内容的正文 |

这些权限与现有管理凭据分开授予，不随"管理员"角色自动获得。

## 7. 全流程可视化分析

### 7.1 单轮时间线（泳道图）

以 `trail_id` 打开一轮对话，横轴为时间，每个阶段一条泳道：

```text
ingress ─▶ moderation(input) ─▶ 模型派发 #1 ✗(429) ─▶ 模型派发 #2 ✓ ─▶ moderation(output) ─▶ delivery(sent) ─▶ human_review
  12:00:01.020     +180 ms            +40 ms            +2.3 s             +210 ms            +5 ms         次日 10:12
```

- 每个节点显示状态、耗时、模型、审核结论；正文默认折叠，点"查看正文"需填理由。
- 回退链逐次展开，标出主线与回退线路。
- `omitted`、`partial`、`disconnected` 等状态用明显标记，说明为什么某段正文缺失。

### 7.2 会话视图

同一会话的各轮按时间列出，每轮一行显示审核结论和终态，便于看一个用户在一段对话中的风险变化。

### 7.3 汇总分析

| 视图 | 内容 |
| --- | --- |
| 流程漏斗 | 请求 → 输入审核通过 → 模型成功 → 输出审核通过 → 下发完成，按天、模型、租户分组，显示每一步的流失数量与原因 |
| 阶段耗时 | 各阶段 p50 / p95；输入、输出审核的耗时与超时 |
| 审核分析 | 风险等级与标签分布、拒绝与替换比例、人工改判率（机审结论与人工结论不一致的比例） |
| 模型与线路 | 回退率、各线路失败原因、首字与总耗时 |
| 留痕完整度 | 缺阶段的留痕比例（例如有 `ingress` 无 `delivery`）、`omitted` 比例、重复事件比例 |

汇总在元数据层上用 SLS SQL 计算，由查询 API 返回，不在浏览器里聚合原始事件。

### 7.4 放在哪里

- 业务视图（时间线、会话、审核、业务口径的漏斗）放在管理端，面向审核和运营，走 6.3 的权限。具体放 remake business-admin 的"安全审计"下，还是 v2 admin-web，见第 9 节。
- 技术视图（管道健康、写入失败、延迟）放 Grafana，见第 8 节。Grafana 不读正文，也不链接到正文。

## 8. 与监控和日志的关系

监控方案见 [MONITORING_PROMETHEUS_LOKI_DESIGN_20261222.md](MONITORING_PROMETHEUS_LOKI_DESIGN_20261222.md)。

| | 留痕 | 日志（Loki） | 指标（Prometheus） |
| --- | --- | --- | --- |
| 回答的问题 | 这一轮说了什么、回了什么、审核怎么判的 | 这一轮经过了哪些进程、每段多久、哪里出错 | 整体快不快、错多少、积压多少 |
| 正文 | 含（原始层） | 不含 | 不含 |
| 谁能看 | 授权的审核员与专岗 | 开发与运维 | 开发与运维 |

- **日志不承载正文**。这与 v2 README"普通应用日志仍禁止输出正文"一致，也与监控方案 4.5 一致。
- **用 ID 串起来**。每个阶段在写留痕时，日志里同时写一行不含正文的 `chat.trail.stage` 事件，带 `trail_id`（即 `parent_request_id`）、阶段和结果，并带监控方案的 `correlation_id`。排障路径：Grafana 发现异常 → Loki 找到 `trail_id` → 有权限的人在管理端打开时间线。
- **现有的 `chat.archive.failure`** 已是 JSON 或固定前缀的 stderr 行，由 Telegraf 采进 Loki 后，用 Loki ruler 按 `code` 计数告警，不需要改代码。

要加的指标与告警（V4 侧需 v2 授权）：

| 指标 | 说明 |
| --- | --- |
| `xyuno_guardrail_check_duration_seconds`、`xyuno_guardrail_check_failures_total` | V4 服务端输入、输出审核，与 remake 护栏同名同 label |
| `xyuno_guardrail_output_buffer_seconds` | 输出缓冲带来的首字延迟增量 |
| `xyuno_trail_events_total{stage,result}` | 各阶段入队、送达 relay、被丢弃（`queue_limit`、`record_too_large` 等）的次数 |
| `xyuno_trail_relay_queue_depth`、`xyuno_trail_relay_upload_failures_total` | relay 内存队列深度、上传 SLS 失败次数 |
| `xyuno_trail_body_bytes_total{part}` | 正文写入量，用于核对存储资源 |
| `xyuno_trail_review_pending`、`xyuno_trail_review_oldest_age_seconds` | 人工审核积压 |
| `xyuno_trail_body_views_total{role}` | 正文查看次数 |

| 告警 | 级别 |
| --- | --- |
| 留痕丢失（`chat.archive.failure` 出现、`dropped` 增长） | 不可丢时为 page，否则 warn |
| relay 上传持续失败、队列接近上限 | warn |
| 输入或输出审核失败 | 复用监控方案 7.3 护栏告警 |
| 输出缓冲延迟超预算 | warn |
| 人工审核积压 | warn，同时进站内告警 |
| 正文查看异常 | warn |
| 存储用量达到申请额度的 70% / 85% | warn / page |

## 9. 待决事项

1. **法务**：留存依据、告知范围、原始层保留期（当前 TTL 3650 天）、删除流程；被拒绝的回复能否保留。
2. **存储资源**（待向上申请）：原始层正文量、元数据层保留期。
3. **留痕能否丢失**：不能丢则需在 relay 前加持久队列。
4. **输出审核**的首字延迟预算。
5. **范围**：是否纳入独立摘要、画像、状态栏修复、客服小助手、提示词测试、润色等辅助生成（现有回复模式排除了前三项）。
6. **"LLM 审核"**是否另需大模型二次审核。
7. **查询 API 与可视化放在哪里**：remake business-admin（复用风险复核、审核案卷、R4 隔离，取决于 V4 接入方案甲/乙）或 v2 admin-server / admin-web。
8. **人工审核**的触发规则、人员与处置方式。
9. **部署范围**：现有归档只允许 COM 独立部署；混合租户站点是否也要留痕。

## 10. 分阶段

| 阶段 | 内容 |
| --- | --- |
| 一 | 确认第 9 节 1–3、7；申请存储资源 |
| 二 | relay 派生元数据层；查询 API 的列表、时间线、汇总（只读元数据）；管理端时间线与漏斗页面 |
| 三 | chat-server 增加 `ingress` 阶段与 `chat.trail.stage` 日志；补齐指标与告警 |
| 四 | 输入审核移到服务端，写 `moderation(input)`；浏览器端并行 |
| 五 | 输出审核与 `moderation(output)`；测首字延迟 |
| 六 | 正文展开接口与访问审计；人工审核队列与 `human_review` |
| 七 | 下线浏览器端检测与 STS 签发 |

每一阶段都可用开关单独回滚。阶段二只改 relay（派生元数据层）并新增只读查询，不改 chat-server 的写入路径，可以最先落地；relay 位于 v2 仓库，同样需要授权。
