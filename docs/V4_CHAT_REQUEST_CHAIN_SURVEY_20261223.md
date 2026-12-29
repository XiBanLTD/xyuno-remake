# V4 用户请求与 LLM 生成链路摸查（2026-12-23）

> **方向变更（2026-12-29）：** 用户决定只在 v1 上做，不改 `xyuno-v2`，最终由 v1 取代 V4（见 [差距清单](V4_FEATURES_ON_V1_GAP_20261229.md)）。本文的调研对象是 **V4 链路**，结论只说明 V4 现在记了什么，保留作历史对照。后续"完整记录请求与返回"的留痕在 **v1 链路**上做：v1 Client 服务端持久消息与生成步骤，护栏在服务端三次检测、缓冲后交付，审计在 Business 库。第 4 节问题 3、4 在 v1 已是现状，问题 6 的存储位置不再涉及方案甲、乙。v1 落点见 [对话留痕方案](V4_CHAT_AUDIT_TRAIL_DESIGN_20261223.md)开头一节。第 5 节"可接入的位置"都在 V4 仓库内，不再实施。

需求：完整记录用户的 API 请求和返回，覆盖用户请求、请求参数、人工审核及结果、LLM（机器）审核及结果、系统生成的返回内容。本文只摸查 xyuno-v2 现状，回答"每一环现在记了什么、缺什么"，不做方案、不改代码。

> **更正（2026-12-27）**：初稿漏看了 v2 已有的聊天归档：`54e5aeb`（2026-12-23）按开关把发给模型的请求异步归档到阿里云 SLS，`0f0cc8f`（2026-12-26，已在 `origin/main`、`origin/release`）又增加了模型回复与下发正文。初稿据此得出的"服务端不保存私聊正文"是错的，下文第 1、3、4、5 节已改正。结论 2–4 在 `origin/main` `8c08553` 上复核仍成立。完整说明见[对话全链路留痕方案](V4_CHAT_AUDIT_TRAIL_DESIGN_20261223.md)第 1 节。

xyuno-v2 只读，基于 `/Users/markqin/xb-project/xyuno-v2` 的 `mark` 分支 `1854573`；2026-12-27 的改正基于 `origin/main` `8c08553`。下文 `v2/` 指该仓库。

## 1. 结论

1. **会话本身只存在浏览器，但已有按开关启用的服务端归档。** 会话、记忆、存档在 IndexedDB；服务端请求期间的临时工作表在请求结束即删除，并关闭该连接的 PG 语句日志。另有一套默认关闭、只用于 COM 独立部署的聊天归档（`V4_CHAT_ARCHIVE`、`V4_CHAT_ARCHIVE_REPLIES`），经本机转发器写入阿里云 SLS `xyuno-com-production/chat-request-raw`：发给模型的完整 JSON、模型回复和最终下发正文，按 `parent_request_id` 关联。它不记录用户原始输入、审核结果、人工审核和被拒答的回复，且可能丢失。
2. **输入检测在浏览器里完成。** 服务端给浏览器签发 15 分钟的阿里云 STS 临时凭据，浏览器直接调用阿里云 `TextModerationPlus`。服务端只收到浏览器自报的检测结果（风险等级、标签、位置），收不到原文。代码注释明确写着"浏览器观测只作诊断，不作授权或处罚依据"。服务端没有校验"本轮输入已检测"，绕过页面直接调用接口即可跳过检测（推断，依据是服务端未找到任何检测校验点）。
3. **模型输出没有经过阿里云检测。** 生成内容只受供应商自身的拦截约束（OpenAI 兼容接口的 `finish_reason=content_filter`、灵芯的 `content_rejected`），命中时返回 422。没有服务端调用电子护栏检查输出。
4. **私聊没有人工审核。** 人工审核只覆盖作品发布、讨论和工单。工单中能看到的会话风控信息只是最近 10 次请求的"输入已替换的标签 / 内容拒绝"摘要，不含正文。
5. 对照：remake v1 链路中，三次护栏检测（输入、上下文、输出）都由 client 服务端发往 business-admin，审计记录在 `security_audit_records`，但同样不写正文（`content` 列存在，护栏写入语句未包含它）。

## 2. 调用链

```text
浏览器 player-web（会话、记忆、存档在 IndexedDB）
 │ ① GET  /api/v1/moderation/token        → player-server 签发 STS（15 分钟）
 │ ② 浏览器 → 阿里云 green-cip TextModerationPlus（service=llm_response_moderation，每段 5000 字）
 │ ③ POST /api/v1/moderation/report       → player-server：按报告决定 allowed / replaced / rejected，写一行日志
 │ ④ 浏览器按决定替换原文后发送
 │ ⑤ POST /api/v1/local-chat              → chat-server deviceChat
 │      body：method、path、加密快照 snapshot（v3）、分片 parts、profile、value（本轮输入）、delivery 等
 │      chat-server 解密快照，装入 chat_work_* 临时工作表（受限角色 + 行级安全）
 │      jobs.service → agent 执行（主答 answer，可选 panel_update、摘要、画像）
 │      provider-runner：gateway /internal/v1/external/reserve → 外部供应商 /chat/completions
 │                        → heartbeat → finish
 │      或 灵芯：经 gateway（C++）→ cpp_bridge
 │      （开启归档时）每次模型派发与最终下发 → 本机转发器 → 阿里云 SLS
│      结果冻结、重新加密为设备包，request 与 metadata 置空
 │ ⑥ 在线：HTTP NDJSON 流回浏览器；断线：结果暂存 delivery_results，最多 120 秒内按原键取回
 │ ⑦ 浏览器写入 IndexedDB 并签收；服务端删除工作行
```

| 环节 | 位置 |
| --- | --- |
| STS 签发 | `v2/packages/business-core/auth/moderation-token.mjs` |
| 浏览器检测 | `v2/apps/player-web/src/services/input-moderation.ts`；调用点 `v2/apps/player-web/src/components/ConversationPanel.vue:894-935`（发送）、`:1108`（AI 改写）、`:1144`（编辑） |
| 报告与决定 | `v2/apps/player-server/src/modules/auth/moderation-report.mjs`；路由 `v2/apps/player-server/src/entrypoints/api.mjs:218-222` |
| 聊天入口 | `v2/apps/chat-server/src/entrypoints/api.mjs:144-148` → `v2/apps/chat-server/src/modules/device/device-chat.mjs:195` |
| 临时工作表 | `v2/apps/chat-server/src/modules/device/request.mjs`；说明见 `v2/docs/storage/ownership.md`"设备请求工作表" |
| 执行 | `v2/apps/chat-server/src/modules/jobs/service.mjs`、`agent/execute-turn.mjs` |
| 供应商调用 | `v2/apps/chat-server/src/modules/inference/provider-runner.mjs:79-267`、`http-provider.mjs:177` |
| 供应商拦截 | `inference/service.mjs:185`、`agent-turn-channel.mjs:58`、`v2/libs/cpp_bridge/src/lingxin_client.cpp:1196` |
| 冻结去正文 | `device-chat.mjs:113-145`（`freeze`） |
| 暂存交付 | `v2/apps/chat-server/src/modules/device/result-store.mjs` |

其他会调用 LLM 的入口：`/api/v1/support/assistant`（客服小助手）、`/admin/v1/prompt-test/*`（运营提示词测试）、`/api/v1/assist/*`（润色、角色草稿、回复提示、状态预览）。`/v1/chat/completions` 已禁用，固定返回 403。

## 3. 每一环现在记了什么

| 需求环节 | 现在保存的 | 保存位置与时长 | 缺什么 |
| --- | --- | --- | --- |
| 用户请求 | 账号、操作键、动作类型、终态、模型 ID、时间 | `business_action_ledger`、`billing.chat_turns`、`billing.execution_purposes`（只存用途与版本，不存消息） | 没有统一的请求日志；chat-server 没有 access log |
| 请求参数（用户输入、上下文、最终提示词） | 工作表只在请求期间存在。开启归档时，发给模型的完整 JSON（含系统提示、角色卡、历史与记忆）写入 SLS | SLS，TTL 3650 天；未开启则不持久 | 用户原始输入（替换前）与操作类型未记录；归档默认关闭 |
| LLM（机器）审核及结果 | 输入：浏览器自报的分段风险等级、标签、描述（≤160 字）、位置、阿里云 `requestId`，写成一行 `input_moderation.client_report` 日志；命中替换的标签写入动作 `metadata.input_replacements`。输出：无检测，只有供应商拒绝的错误码 `content_rejected` | 日志随 journald 保留；动作行按其保留期 | 服务端看不到被检测的原文，无法证明检测针对的就是实际发送的内容；输出没有检测结果 |
| 人工审核及结果 | 私聊无。作品发布、讨论、工单有人工审核；工单显示最近 10 次请求的风控摘要（`ticket-moderation.mjs`） | 业务库 | 私聊回合没有人工审核环节 |
| 系统生成内容返回 | 开启 `V4_CHAT_ARCHIVE_REPLIES` 时记录模型回复与下发正文（`stage=delivery`）；断线暂存仍为 120 秒 | SLS，TTL 3650 天 | 被拒答或过滤的回复不记录；可能丢失 |

## 4. 需要先决定的事

1. **归档的启用范围与留存依据**。现有归档要求"明确处理依据、告知范围、必要留存期限及删除流程后启用"（`v2/deploy/scripts/chat-archive/README.md`），只限 COM 独立部署。是否扩大范围、保留期是否仍为 3650 天、被拒绝的回复能否保留，需要合规确认。
2. **记录范围**：只记私聊主答，还是也包括候选、AI 改写、摘要与画像整理、状态栏补写、客服小助手、提示词测试、润色等辅助生成。
3. **输入检测是否移到服务端**。只有服务端拿到原文并亲自调用阿里云，"请求参数 + 审核结果"才能对应得上。代价是检测流量经过服务端，护栏延迟预算要重新评估。
4. **是否增加输出检测**。需求要求"LLM 审核和结果"覆盖生成内容时，需要在 chat-server 返回前对输出调用电子护栏。流式输出要决定是先缓冲再检测（同 remake v1 的做法），还是边出边检测。
5. **"LLM 审核"指什么**：是指阿里云电子护栏这类机器审核，还是另用大模型做审核。目前 v2 只有前者，且只覆盖输入。
6. **存储位置**：写入 v2 自己的 PG17，还是送到 remake 的 Business 审计库（与 `security_audit_records` 合并）。后者涉及 V4 接入方案甲/乙（`docs/V4_INTEGRATION_RESEARCH_20261221.md`）。
7. **数据量**：按设计值每日约 105 万轮（`docs/CAPACITY_TARGETS_20261221.md:31`），每轮输入、提示词、输出合计按 10–50 KB 估算，约 10–50 GB/天原始。这是估算，提示词长度要按实际模板和上下文预算核对。

## 5. 若要记录，可接入的位置

只列位置，不是方案。

| 要记录的内容 | 最接近的位置 |
| --- | --- |
| 请求参数（本轮输入、会话 ID、模型、操作类型） | `device-chat.mjs` 解密快照之后、进入 jobs 之前 |
| 实际发给模型的 messages 与参数 | 已有：`private-archive.mjs` 的 `archiveAttempt`，接在 `http-provider.mjs` 与工作池 `llm-http.mjs` |
| 模型原始输出与供应商拦截结果 | 已有回复；拦截只留 `error_code`、`finish_reason`，不留被拒内容 |
| 服务端输入检测（若迁移） | chat-server 收到本轮输入之后、派发之前 |
| 服务端输出检测（若新增） | 主答完成后、写回设备包之前 |
| 最终返回给用户的内容 | 已有：`archiveDownlink`（`device-chat.mjs`） |
| 人工审核（若私聊需要） | 需新建工作流；可参考 remake 的 `risk_reviews` 与审核案卷 |

这些位置都在 v2 仓库内，实施需要该仓库授权。

## 6. 未核实

- 灵芯经 gateway 的路径中，chat-server 是否能拿到完整 messages（gateway 是 C++，本次未细读请求体组装）。
- 浏览器检测失败（token 不可用、阿里云超时）时页面的放行行为：代码在任一段失败时抛"检测服务暂时不可用"，看起来是拒绝发送；未在浏览器中实测。
- `app.capabilities.input_moderation` 关闭时完全不检测，各租户的实际开关状态未核对。
- Android 宿主（`v2/apps/player-app`）的检测路径与网页是否一致，只看到其白名单放行 `TextModerationPlus`。
