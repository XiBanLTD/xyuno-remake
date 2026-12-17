# xyuno-remake v1 架构 · 1212 基线

2026-12-14 · 目标设计与迁移边界 · [统一 TODO 和验收记录](BUSINESS_ADMIN_V1_REVIEW_CHECKLIST.md)

**开发统一使用本地 `mark`。** 1212 是原版 xyuno 的业务基准。remake 保留 v1 的独立服务和数据库，不合并两个仓库的 Git 历史。v0 冻结，旧用户端继续沿用，按需要适配接口。以下兼列目标设计和本地实现，已验收范围见统一 TODO 及下方 M 阶段记录。

当前进度（2026-12-17）阶段 A、M 已通过本地验收，阶段 B 的 C04–C08 已通过本地隔离验收，阶段 C、D 各十项已通过本地隔离验收，阶段 E 的 C09、C10、C11、V1-14 已通过本地隔离验收，C12 仅在本地隔离原 fd 模式两次 14/14 通过，总计 48/49。仅剩本轮明确排除的 V1-15 真实云联调，默认直连失败仍保留。以下历史章节保留当时口径，v0 和跨模块人工验收状态保持原记录。

## 2026-12-17 后续本地复核

主线现为 48/49（C12 仅按文末原 fd 模式验收），人工验收不代签。用户已正式确认固定送审快照、编辑草稿保留原待审、主动重送才替换、仅通过版本可交付；`workflow-review-release.integration.mjs` 已在隔离环境验证。此前编辑规则“待确认”及 88/91、10/12 属历史时点，当前结论见本节和[统一 TODO](BUSINESS_ADMIN_V1_REVIEW_CHECKLIST.md)。

架构边界与索引问题修复后通用后端 91/91，服务 API 目录 9/9；通用启动器修复唯一 Worker 的统计 peer 装配。Business 0033 的历史迟到关联依赖 `SECURITY_AUDIT_BAILIAN_ACCOUNT_BINDINGS_JSON` 显式绑定，专项 28/28，14 天前样例验证租户隔离。词库 mTLS 权限 8/8、统计词库 44/44、Prompt 溯源 39/39、受权拉取与轮换撤权 1/1、认证生命周期 1/1、权限 10/10；实际开发库与真实历史数据未据此验收。

容量发压端改用 worker 线程独立事件循环，服务保持相同单入口。本机 `capacity-isolated-burst.json` 历史为 11/12：预热 1,000 请求全成功，P95 56.05 ms；冷连接成功 867、重置 133，当时 C12 未通过，后续验收见文末。此前预热 281.92 ms 保留为旧发压方式记录。原 12 模块及 R01–R16 的逐项证据与未覆盖见[后续登记](BUSINESS_CROSS_MODULE_REVIEW_20261215.md#六2026-12-17-后续本地复核登记)。组合间不累加，云联调排除，未提交、推送或部署。

## 1. 1212 带来的变化

以北京时间 2026-12-12 日终为截点，原仓库 `origin/main` 第一父链最后一个提交为 `fddef8b7ccbcc423822d7b795380c144cbaa9fc8`。相对原核对点 `6b2807d` 共 5 个提交、37 个文件。12/13 的备份和作品导出改动不在范围内。复核以该提交的完整目录树为准，不依赖旧仓库当前检出的分支。

| 原版证据 | 需要保留的行为 | v1 落点 |
| --- | --- | --- |
| 962331c · webapp2/shared/model-thinking.mjs | 各模型支持的思考档位不同，按上游模型校验并传参 | Platform 发布能力，Client 和 Worker 再校验，未配置的模型不发送额外参数 |
| 8d29748 · webapp2/backend/auth/moderation-token.mjs | 聊天输入前检查、STS 临时授权 | 保留旧端兼容，服务端核验输入与检测结果，客户端报告不能单独决定放行 |
| 177b93d、598e205 至 fddef8b · moderation-report.mjs、moderation-templates.mjs | 最终版本默认 39 项替换词、21 个默认拦截标签，按命中位置替换，合并重叠范围 | 保留分段偏移、模板开关和失败处理，审计关联原判定、替换动作与实际发送版本 |
| fddef8b · agent/config/lan-text-models.json、webapp2/backend/inference/model-signals.mjs | 9 条局域网文本模型配置、纯文本入口和可用性信号 | 逐项核对公开 ID、上游、授权及能力。导入默认待发布，不能把 9 条配置当成线上已开通的模型 |

现有 [模型管理逻辑](../xyuno-backend/services/xinyuzhou-api/src/business/inference/models.ts) 有供应商、路由、授权范围和 revision。[用户模型列表](../xyuno-backend/services/xinyuzhou-api/src/business/application/service.ts) 特殊加入了灵芯保留 ID `qwen3.7-plus`。迁移时保留旧 ID、历史会话和计价关联，显式下架后列表和直接调用都要拒绝。固定发行环境还需验证 Platform 技术接口装配，详见[现状说明](REMAKE_V1_CURRENT_REFERENCE.md)。

### 1.1 九条文本路由对照

原版 `agent/deploy/lan/register-text-models.sql` 决定公开 ID 与供应商 ID，`agent/config/lan-text-models.json` 决定 Agent 的下一跳。表中“启用”只描述注册 SQL 中的路由开关。思考档位以 `webapp2/shared/model-thinking.mjs` 按实际上游名匹配。

| 公开 ID | 旧显示名 | 上游 model | 供应商 ID | 启用 | 档位 |
| --- | --- | --- | --- | --- | --- |
| qwen4max | 蓝色猫猫4 | qwen4-max | agent-real-qwen | 是 | 标准 |
| qwen38-flash | 蓝色猫猫3.8 | qwen3.8-flash | agent-real-qwen | 是 | 标准 |
| deepseek-flash | 大肥鱼 4.1 Flash | deepseek-v4.1-flash-1017 | agent-real-qwen | 是 | 标准加 ultra |
| minimax-m4 | 粉色猫猫4 | MiniMax/MiniMax-M4 | agent-real-qwen | 是 | low 至 max |
| ling-3.2-air | 蓝色小鸟3.2a | antdigital/ling-3.2-air | agent-real-qwen | 否 | 无 |
| kimi-k3.1-pro-centos | 黑色猫猫3.1p | [次]kimi-k3.1-pro | agent-centos | 是 | 无 |
| gemini-3.1-pro-preview-c-ep | 哈基米3.1pro | gemini-3.1-pro-preview-c-p | agent-centos | 是 | 无 |
| gemini-3.8-flash-c-pg | 哈基米3.8F | gemini-3.8-flash-c-pg | agent-centos | 是 | 无 |
| gemini-4-argon-c-ep | 哈基米4A | gemini-4-argon-c-ep | agent-centos | 是 | 无 |

- 标准档位为 none、minimal、low、medium、high、xhigh、max。MiniMax 只允许最后五档。Kimi 的旧档位表项使用另一上游 ID，不能直接继承。qwen4max 的 Agent 路由名为 llm。Gemini 3.1 与 4 分别有 2 和 1 个备用模型，切换前应再次验证授权和价格。
- 95 本地副本只读核对得到 22 条路由、8 条开启，3 个供应商全部停用。上表九个公开 ID、上游名和供应商匹配，均有一个允许租户，配置列表为空。按原版双开关条件，这九条路由当前可见数为 0。灵芯内置项另计。v1 性能 Client 库路由、供应商均为 0。上述数据不能推断线上可用状态。
- 原注册 SQL 从 deepseek-flash 继承限额、授权与 Agent 配置，新库缺此行时交叉连接输出为空；还会停用 13 个旧 ID。迁移应独立准备每条授权，列出仍有会话引用的旧 ID，保留历史读取，禁止照搬 SQL。

### 1.2 旧端兼容契约

| 请求或行为 | fddef8b 返回和判断 | v1 验收点 |
| --- | --- | --- |
| GET /models?configuration_id=demo | 需要 chat:text，以执行策略返回的配置 ID 筛选。items 包含 id、display_name、provider、text、audio、audio_input、audio_output、stream、unit、context、pricing、signal，外部模型另有 output | 当前 v1 列表缺 display_name、signal、stream，unit 为 utf16 或 estimated_tokens。旧端要求 chars，应单独做版本适配，不能改动账本单位 |
| GET /v1/models 和已有会话 | 兼容模型列表和工作区列表分别处理。qwen3.7-plus 显示为蓝色猫猫Free，context 为 12000，旧会话压缩策略从灵芯模板读取，其他模型按 Agent 预算读取 | 联测两套列表、旧 ID 和直接调用。纯文本入口禁用音频。只有规划器、推理服务与目标路由均已配置时声明流式，能力查询失败回到非流式 |
| PATCH /models/{id} | 修改带 revision，支持 display_name、agent_config.thinkingLevel。租户列表必须命中，空配置列表表示该租户的所有配置 | 管理端不能静默丢弃未知旧字段。旧版可用性不含节点范围，新增范围需明确授权 |
| 信号 | 近 10 分钟文本 turn，排除非上游故障和音频。总量 ≤100 为普通；其余失败率 <10% 流畅、<30% 普通、<50% 缓慢、≤80% 堵塞、其余故障。缓存 60 秒 | 缺样本默认普通，读取失败显示暂无数据。信号不替代授权或上下架 |
| GET /moderation/token | 需角色配置、签发文件及 chat:text。按账号缓存 13 分钟，签发期 900 秒，失败短缓存 5 秒，限定 TextModerationPlus | 不复制旧密钥。该路径为原版协议，不能当作 v1 已有的 15 个 Green 文本服务码之一 |
| POST /moderation/report | 新版 llm_response_moderation 每段最多 5000 个码点，省略 service 时按 chat_detection_pro 每段 600。最多 32 段。响应 outcome 为 allowed、replaced、rejected 或 error | 兼容旧端索引；失败不得当成功。浏览器上报只作线索，不独立决定发布或处罚 |
| GET、PUT /moderation-templates | revision、rules、intercept、moderationPrompt。默认词条 39，默认拦截集合 21，支持自定义标签 | 以实际配置为准。高风险命中按分段偏移合并重叠区间。缺少必要命中位置时不能推算替换，保留拒绝或报错语义 |

### 1.3 兼容联调样例

12/14 用合成数据调用原版 `modelSignal`、`thinkingLevels`、`thinkingParameters`、`replacementPlan` 和 `recordModerationReport`，33 个断言通过。数据库读取替换词使用测试替身，没有调用阿里云。下例展示旧端的相对路径和关键字段。

当配置允许 qwen4max 且供应商已启用时，`GET /models?configuration_id=demo` 的列表项应包含 `id=qwen4max`、`display_name=蓝色猫猫4`、`unit=chars`、`audio=false`。即使配置项已启用，未装配成对 Agent 服务时也应返回 `stream=false`。价格快照与信号独立，旧版缺价会显示免费，v1 发布前必须校验明确的免费或收费选择。

合成 `POST /moderation/report` 请求，测试规则为 customized 开启拦截，替换词为“替”。

```json
{
  "mode": "short-words",
  "id": "12345678-1234-1234-1234-123456789012",
  "service": "llm_response_moderation",
  "segments": [
    {"start":0,"length":10,"riskLevel":"high","labels":[{"label":"customized","positions":[[0,2]]}]}
  ]
}
```

预期返回 `{"ok":true,"outcome":"replaced","replacements":[{"start":0,"end":2,"text":"替"}]}`。相同请求去掉 mode 返回 rejected，发生供应商错误返回 error，低风险且无失败返回 allowed。仅前两码点被替换。检查原始输入与实际送入模型的版本时，应保留摘要和判定依据，不在普通日志输出原文。

## 2. 服务与数据归属

```mermaid
flowchart TD
    SA["服务管理端"] --> P["Platform · 模型发布与资源授权"]
    P -->|"按节点发布配置"| C["Client Server · 用户与推理准入"]
    C -->|"回执与版本对账"| P
    U["原版用户端"] --> C
    C -->|"异步任务"| W["完整 Worker"]
    C --> G["共用输入与输出审核逻辑"]
    W --> G
    G -->|"检测"| A["阿里云安全护栏"]
    G -->|"输入通过后调用"| L["模型供应商或灵芯网关"]
    C -->|"审核案卷、检测事件、用量"| B["Business · 工单与审计"]
    B -->|"人工决定与执行请求"| C
    BA["业务管理端"] --> B
```

图中的审核逻辑是 Client 与 Worker 共享的代码。输出在交给用户、流式推送、语音播放或写入可见历史前完成适用检查。Worker 的结果通过 Client 持久化路径上报。模型配置、审核结果、用量分别按独立事件处理。

| 唯一写入方 | 权威数据 | 其他服务可获得的内容 |
| --- | --- | --- |
| Platform | 供应商连接、公开模型、上游路由、能力、凭据引用、租户与节点授权、发布版本 | Client 获取授权范围内的运行配置。Business 获取公开 ID、版本和运营展示字段 |
| Client | 账号、作品、会话、生成任务、执行状态、积分账本、已应用配置 | Worker 共享同一 Client 库和准入逻辑。Business 收到必要的审核证据、执行回执和用量 |
| Business | 审核案卷、人工结论、分流规则、安全审计、运营报表 | 通过授权接口让 Client 执行决定。业务管理端维护用户价格，沿用现有计价写入与结算路径 |

服务间沿用版本化内部接口及独立凭据，禁止跨服务直接写库。控制面管理身份、分发节点凭据、用户 SK 和供应商凭据分开。服务管理端的“下架”和业务端的“价格停用”必须独立，停价不能意外让模型免费开放。

## 3. 上下架与资源转发

**采用发布通知、按需拉取、应用回执和定期对账。** 平台只向授权 Client 转发所需资源。请求热路径读取本地生效版本，模型列表与实际执行使用相同的可用性规则。

1. **保存草稿。** 按现有 revision 乐观锁校验供应商启用状态、路由唯一性、上下文与输出上限、思考档位、租户和配置范围。上架前明确计价或显式免费，验证审核策略及凭据引用可解析。
2. **发布。** 同一事务写不可变版本、变更人和 Outbox。按目标节点的授权集合生成完整快照，撤权也产生新版本。发给节点的通知只含事件 ID、授权范围标识、递增版本和摘要。
3. **拉取并应用。** Client 以自身身份取快照，校验归属、版本、摘要和依赖。完整写入暂存区，再原子切换生效指针。旧版本忽略，同版同摘要幂等，同版异摘要拒绝并告警。多进程按同一版本刷新，Worker 执行前复核。
4. **回执。** 每个节点上报目标版本、已应用版本、摘要、时间、失败码。服务管理端区分已保存、发布中、部分生效、全部生效和失败；未回执节点不可计为成功。离线重连和启动先取最新完整快照。
5. **下架。** 用高优先级禁用事件撤销新调用资格，覆盖旧 ID、别名、默认模型、直接调用、排队任务和自动重试。普通下架建议允许已发往供应商的调用按原快照完成审核和结算；紧急停用阻止后续交付，未知扣费进入核对，不能盲重试。
6. **断连与回滚。** 离线节点无法保证即时下架。授权设置有效期，过期拒绝新调用。若要求立即全局禁用，须在统一执行网关同步校验并阻断失联路由。正常回滚重新发布更高版本，重新核验当前撤权和凭据，禁止回退版本号恢复旧授权。

| 数据 | 可分发到 Client 的字段 | 不能透传给普通用户端的内容 |
| --- | --- | --- |
| 模型 | 公开 ID、显示名、能力、上下文限制、文本或语音标志、默认项、可选思考档位 | 内部供应商映射及系统提示配置 |
| 执行资源 | 路由 ID、上游模型、内部 binding_digest、并发与速率预算、超时 | 上游地址、密钥、资源账户、其他节点与租户的权限 |
| 策略 | 授权范围、价格版本、护栏策略版本、有效期、禁用项 | 管理凭据、内部审计证据与完整策略详情 |

供应商明文密钥不写入通知、业务快照、日志或导出。由执行服务通过批准的凭据设施解析，无法取到时拒绝调用。多节点共享供应商额度时统一计量，不能给每个节点重复分配全额配额。

## 4. 推理、审核和统计如何衔接

| 节点 | 成功路径 | 失败或重试 |
| --- | --- | --- |
| 选模和执行 | 校验用户授权、租户、应用配置、模型上架、供应商、能力和策略，固定请求 ID 与版本快照 | 已下架、未授权或策略过期时拒绝，不自动切到其他付费模型。历史会话可读 |
| 输入审核 | 将分段结果关联到同一输入版本，按 1212 兼容规则替换或拒绝。真正送入模型的材料可追溯 | 未检测、报告不匹配、超时均不计通过。复用已核验的检测请求，避免端侧和服务端重复扣费 |
| 生成与输出 | 同步和异步共用策略，输出审核通过才可见。普通对话无需逐条人工审核，作品公开或交付仍需人工终审 | 高风险先阻断，疑难转复核。模型输出风险与用户输入分开归因。旧版本迟到只留证据 |
| 审计与结算 | 业务请求关联模型版本、策略版本、审核 ID、检测 ID、用量和执行回执。AI 和人工结果都进入现有安全审计 | Outbox 重投按事件 ID 去重。业务量、检测次数、供应商费用分列；响应未知先查证，禁止重复结算 |

沿用[分级与统计设计](V1_MODERATION_ROUTING_20261214.md)和[护栏接入复核](V1_GUARDRAILS_REVIEW_20261214.md)。审计分析按模型、版本、租户与方向下钻色情、淫秽、政治敏感、暴力、恐怖等分类。多标签命中按分类分别计数，总量按业务对象去重。下架、故障、限流、人工驳回和 AI 拦截分别统计。

## 5. 迁移与放量

- **先对照。** 盘点现存目录、价格、授权、旧灵芯会话和 9 个文本模型。只做映射和新旧结果比对，记录缺失、重复和权限差异。不得直接重放原版注册 SQL 到 v1。
- **再验证。** 两租户、两 Client 节点、一个完整 Worker 及模拟供应商。演练上架、跨租户隐藏、旧会话直调、排队后下架、掉线追版、乱序重放和高版本回滚，核对每次供应商调用与账本。
- **最后切换。** 按租户切换单一配置写入方，保留旧路径只读对照。若新路径异常，冻结发布、保持禁用清单，回退至最近核验配置并对账。真实云、生产切换和计费联调另行授权。
- **上线前确定** 授权最长有效期、紧急下架时限和在途请求处置规则。这三项影响最坏失效窗口，须在 M07 和 C12 记录实测结果。

## M04 上下架与回滚（12/14，本地验收）

M04 已通过本地验收。阶段 M 为 8/12，总计 14/49，剩余 35 项。M03 已通过本地目录迁移及历史关联验收，v0 保持冻结。

- 平台 `/api/model-catalog/providers/list` 与 `/api/model-catalog/providers/{id}/changes` 仅允许 superadmin。独立 PostgreSQL 保存权威供应商状态、版本、供应商与草稿审计；Service Admin 支持登记、启停、停用影响清单核对、冲突刷新及版本核查。
- 停用精确匹配已发布版本的供应商，不使用未发布草稿判断影响范围；受影响版本与去重节点的全量快照/Outbox 同事务保存，失败整体回滚。停用不覆盖草稿，恢复供应商不会自动重新上架。发布及恢复发布要求权威供应商已启用且凭据引用一致，忽略旧草稿 `provider_enabled`。
- `/draft` 顶层 `reason` 必填，read 返回 `draft_history`。`MODEL_SYNC_NODES_FILE` 在鉴权及授权操作读取，核对真实租户、节点、模型、配置和能力。M03 本地供应商绑定、隔离目录迁移及历史关联已验收。M05 本地验收见下文。
- Service Admin 浏览器使用隔离数据核验影响清单、切换后取消或放弃编辑、版本和详情，未实际提交表单。409 与提交由组件及 HTTP 测试覆盖。业务端 5175 `/system-models` 点击公开模型 ID 打开详情抽屉，并提供带模型筛选的账单链接；现有本地 dev 密码/Token API 均 200，1 条已启用路由、0 售价。

平台执行 `cd xyuno-backend/services/service-admin-server && bun run check && node --import tsx --test tests/model-*.test.ts tests/model-*.test.mjs`，检查通过，测试 11/11，覆盖本地 PostgreSQL、root 与数据库 dealer、文件热更、回滚和竞态。

前端本轮验证：在 `xyuno-service-admin` 执行 `bun run test && bun run build`，19 文件、81/81；在 `xyuno-business-admin` 执行 `node_modules/.bin/vitest run src/tests/*model*.test.* src/tests/ui.test.tsx && bun run build`，10 文件、69/69。两端构建成功，Vite 均有大包提示。下方 M06–M08 数量保留各轮历史结果。

本地 dev 保持只读，未启用目录写入或新分发。本轮不代表线上实接、生产供应商可调用或真实迁移完成；未提交或部署。

## M06 本地实现与联调（12/14）

平台以 PostgreSQL Outbox 保存完整版本。Client 主动拉取最新通知，离线期间跳过中间版本。该方式无需平台反向连接 Client。首次启动和每次轮询均按节点身份查询当前目标；节点无事件时保留本地状态。撤权必须发布移除该模型的新快照，直接删除通信凭据只会阻止通信。离线授权期限与紧急停用时限属于 M07。

- 平台在隔离的模型目录模式下设置 `MODEL_SYNC_NODES_FILE`，指向 JSON 数组。每项包含 `tenant_id`、`node_id` 和独立随机令牌的 SHA-256 小写十六进制值 `token_sha256`。鉴权及授权操作重新读取，替换文件可轮转。重复摘要或配置损坏时拒绝服务。
- Client 单独设置 `MODEL_SYNC_CONFIG_FILE`，指向只允许服务账号读取的 JSON 对象。字段为 `origin`、`tenant_id`、`node_id`、`token`、可选 `interval_ms`。每个进程绑定一个租户节点，独立令牌为 32–512 个可见 ASCII 字符。默认间隔 5000 ms，允许 1000–300000 ms。非回环地址必须使用 HTTPS。两个配置均不进仓库。
- 内部接口前缀为 `/internal/v1/model-distribution/`。GET latest 返回通知，GET snapshot/{event_id} 只允许读取当前目标。POST ack 校验事件 ID、十进制字符串版本和 SHA-256 摘要。回执证明 Client 的 client_model_snapshots 表已原子更新，未确认时下轮补报。推理和 Worker 本地准入验收见 M08。
- 联调时在 service-admin-server 运行 `node --import tsx --test tests/model-catalog-pg.test.ts tests/model-delivery-http.test.mjs`，在 xinyuzhou-api 运行 `node --import tsx --test tests/split/model-sync.test.ts`。仅用于本地 PostgreSQL，分别创建并清理临时数据库及 schema。


## M07 节点一致性与故障恢复（12/14，本地验收）

本项在 M06 的 Client 主动轮询基础上补齐节点状态和确认租期。已核对平台、Client 和管理页面实现，并完成本地 HTTP 与 PostgreSQL 验收。

- 平台超级管理员通过 `GET /api/model-catalog/delivery/status` 查询每个租户、节点的目标版本、最近确认版本、首回执时间、确认租期和状态。同名节点按租户隔离；确认记录不能代替当前目标的确认。节点状态为“等待确认”“已确认”“租期已过期”“异常”；汇总为“全部确认”“部分确认”“等待确认”或“异常”，加载失败显示“状态未知”。新目标未确认时仍显示等待确认，旧租期到期另行提示。
- 内部 `POST /internal/v1/model-distribution/ack` 在每轮成功确认时续租 30 秒，这是本地测试值。首次回执时间保留，续租单独反映最近确认及租期。失败回报区分 `digest_conflict`、`invalid_snapshot`、`apply_failed`，失败不续租，不计成功。
- Client 默认每 5 秒轮询；`interval_ms` 仍允许 1000–300000 ms，实际每轮结束后的等待取配置值与 10000 ms 的较小值。可用快照必须同时满足当前目标和有效确认租期；发现新目标、目标失效或租期失效时拒绝继续使用旧版。重启及离线重连先确认当前目标，再恢复快照可用性；回滚必须发布更高版本。
- 离线节点不能即时接收撤权或紧急下架。按本地测试租期，断连后仅可在最后一次有效确认的剩余租期内保留快照可用性，最多 30 秒，且不得超过快照自身有效期。在线收敛还受轮询间隔、请求耗时和调度影响，不能把 5 秒轮询当成严格下架时限。凭据撤销阻止后续续租，不能直接清除离线内存。
- M07 验证快照可用性和管理状态；真实模型列表、直接调用、别名、默认模型、排队任务、重试与完整 Worker 的准入接入在 M08。此处的租期约束不能提前表述为真实推理调用已经受控。生产租期、在途交付处置及全局即时停用仍需后续验证。

本地验收：Platform/HTTP PostgreSQL 6 项、Client 5 项、服务管理端 76 项测试通过；三个后端及服务管理端 TypeScript 检查通过，前端构建通过但有超过 500 kB 的产物警告。管理端以模拟超级管理员和合成节点数据复核 1280 px 桌面及 390 px 窄屏。架构检查 1/2 通过：本专项范围内违例清零，仍有 15 条既有非模型分发违例，涉及内容溯源、账户投影、客服、存储及 v0，未作为全仓检查通过。覆盖租户节点隔离、失败回报、旧版拒绝、重启、高版本回滚及确认租期。

两轮自然时间双节点 HTTP+PostgreSQL 演练：A、B 先确认版本 1，立即紧急下架发布版本 2。A 按 5 秒间隔轮询，在 5029 / 5099 ms 读到空模型快照；B 停止轮询，其本地有效快照查询在 30035 / 30042 ms 返回 `null`。计时从紧急下架发起开始，以 100 ms 采样，数值包含采样和调度误差，不能当作生产时限。此时平台 A 为 confirmed 2，B 为 pending、目标 2 / 最近确认 1；B 恢复一次同步后确认 2 / 2，快照为空。该轮确认仅证明快照状态；调用准入另见 M08，未验证物理多机部署。


## M08 选模与调用（12/14，本地验收）

M08 已完成隔离库、回环模拟上游的本地验收。当前阶段 M 为 8/12，总计 14/49，剩余 35 项。下一项为 M09 思考档位与纯文本能力。5175 的 `/system-models` 已加入“模型接入”“用量分析”和状态筛选；仅在分发启用时返回并展示只读公开分发字段，不透传凭据。当前本地 dev 未启用分发，实际密码登录与 Token 登录下两个模型接口均为 200，路由 1 条、售价 0 条，不能据此认定真实模型可调用。

- Client 与完整 Worker 使用同一 `MODEL_SYNC_CONFIG_FILE` 绑定租户、节点，并共享快照数据库/schema；仅 Client 发起轮询，Worker 读共享有效快照。未配置时保留旧环境行为。启用后，新任务保存 `model_target`；历史无节点标记的排队任务拒绝执行，不自动补为当前节点。带标记任务也须匹配 Worker 绑定与账户租户，重试保留标记并重新准入。
- 两个模型列表及直接 ID、默认模型、别名、旧会话、异步执行和重试使用当前有效快照。公开 ID、供应商 ID、上游模型精确匹配；别名作为独立公开 ID 授权。配置与请求所需的 `text`、`audio_input`、`audio_output` 必须在同一条权限中同时满足，不拼接多条授权。供应商启用只是路由条件，不代表已授权或可调用。
- 真实 `/api/v1/models`、`/v1/models`、`/v1/chat/completions` 已验收。同公开 ID 与幂等键重放仅一次上游调用、一次真实 PostgreSQL 沙箱账本 settled；撤回后新旧请求、同上游别名和内置模型均 403，账本执行记录逐字段不变。
- 完整 Worker 经真实 `createBusinessApi`（`role=worker`、`workerMode=full`）、`WorkerLease`、`LingxinInference` 消费任务。旧会话及排队任务撤权后返回 `model_not_available`，上游请求为 0，已有消息和 revision 保留；重新发布后新请求调用上游 1 次。另覆盖 PG 快照租约及 JobsFacade 排队路径；早期计数器用例不替代本轮沙箱账本证据。

在 `xyuno-backend/services/xinyuzhou-api` 执行 `node --import tsx --test tests/split/model-*.test.ts tests/split/model-admission-ledger.test.mjs`，共 30/30（29+1）；平台另 6/6、兼容另 7/7、业务前端 69/69。5175 验证实服 API，隔离组件浏览器验证页签、筛选和窄屏。架构检查 1/2，原有 15 项无关违规未增；前端构建通过，仍有大包提醒。

本项仅为本地验收，不包含生产供应商、生产账本、部署、线上模型迁移、AI 接入及 M11 全面计费核对。


## M05 节点授权与外部供应商绑定（12/14，本地验收）

M05 本地验收完成。阶段 M 为 8/12，总计 14/49，剩余 35 项。M03 已通过本地验收，v0 冻结。

`MODEL_SYNC_NODES_FILE` 为 JSON 数组。下例使用脱敏标识，令牌摘要占位值须替换为独立随机令牌的 SHA-256 小写十六进制值。

```json
[
  {
    "tenant_id": "demo-tenant",
    "node_id": "demo-node",
    "token_sha256": "<64位小写十六进制摘要>",
    "model_grants": [
      {"model_id": "demo-model", "configuration_ids": ["demo-config"], "capabilities": ["text"]}
    ]
  }
]
```

缺少 `model_grants` 或为空数组时零权限。授权按同租户节点及模型匹配，`configuration_ids: []` 表示全部配置。每个配置所需的全部能力须由单条授权覆盖。发布、恢复上架、快照读取及成功 ACK 续租均核验当前授权。文件在这些相关操作读取。

授权缩减后，含越权模型的存量完整快照下载返回 404，成功 ACK 续租返回 409。必须重发或撤销模型生成新快照，空撤权包仍可获取。撤权覆盖配置、能力及模型范围，离线节点最迟在现有租约到期后拒绝新调用。文件修改不能即时清除离线状态，也未验证已发往供应商的请求中断或生产撤权时限。

外部模型仅分发内部 `binding_digest = sha256(JSON.stringify([provider_id, credential_ref]))`，编码为小写十六进制。Client 与完整 Worker 的分发模式使用本地 `MODEL_PROVIDER_BINDINGS_FILE`，下例的 revision 是本地供应商非负整数版本，允许 0。

```json
[
  {
    "provider_id": "demo-provider",
    "credential_ref": "local/demo-key",
    "provider_revision": 0,
    "base_url": "https://provider.example/v1"
  }
]
```

绑定要求本地供应商启用，ID、revision、base_url 匹配且本地密文可解密。密钥及凭据引用均不进入分发包，摘要不向普通用户端透传。精确内置灵芯 `qwen3.7-plus` 保留独立路径。旧外部快照缺少绑定时须重新发布。未启用同步的环境保持原行为。

升级先备齐节点授权及本地供应商绑定，核对本地密文和版本。随后升级 Client 与完整 Worker，使其能解析新字段，再升级 Platform 并重新发布外部模型。核对节点确认、租约和模拟调用后再启用目标环境。旧端能否接收新字段未经兼容承诺，升级期间应暂停发布。

5175 新增待核对筛选及详情设置售价入口。接入检查经隔离浏览器核验一条免费、四条中待核对三条、480 px 窄屏与 Esc 关闭。密码与 Token 登录、两个模型接口均 200。临时恢复仅使用隔离副本，未启用分发、实际业务或外部模型。

Platform 在 `xyuno-backend/services/service-admin-server` 执行 `node --import tsx --test tests/model-*.test.ts tests/model-*.test.mjs`，14/14 通过。补测执行 `XINYUZHOU_TEST_PG_BIN="$(pg_config --bindir)" XINYUZHOU_TEST_PG_LOOPBACK=1 bun test ./tests/catalog-http.test.ts ./tests/catalog.test.ts ./tests/readonly-http.test.ts`，3/3 通过。M04、M06–M08 的既有测试数字保留为各轮历史证据。


本轮 Client 在 `xyuno-backend/services/xinyuzhou-api` 执行 `npm run check && npm run build && node --import tsx --test tests/split/model-*.test.ts tests/split/model-admission-ledger.test.mjs`，检查、构建通过，33/33 测试通过。绑定失败时两个模型列表均隐藏目标模型，直接提交新旧 key 均 403，账本无新增、模拟供应商零新增请求，修复绑定后恢复。

业务前端执行 `node_modules/.bin/vitest run src/tests/*model*.test.* src/tests/ui.test.tsx && bun run build`，70/70 通过，构建保留 Vite 大包提示。Platform 执行前以 `bun install --offline --frozen-lockfile --ignore-scripts --force` 刷新已缓存的 `file:` 依赖，确保新增文件可用。临时 5175 无历史完整库，未启用后台 Worker 与分发。


## M03 只读迁移预检（12/14）

[预检脚本](../scripts/diagnostics/model-catalog-preflight.sql) 仅对本地 95 副本 `xyuno_95_20261214_1148` 只读执行。9 条公开 ID、供应商、上游和路由开关均对齐，其中 8 条路由开启。副本的 3 个供应商全部停用，无法据此推断线上可用性。目录共 22 条路由，额外 13 条，内置模型无单独路由。

| 预检对象 | 结果 |
| --- | --- |
| 695 个会话 | 9 项基线模型 389、内置 222、其它 84，当前未知 0 |
| 4571 笔供应商执行 | 全部匹配现存 route ID |
| 7767 笔计费执行 | 9 项基线模型 3133、内置 2983、其它现存 707、当前目录未命中 944 |
| 历史价格快照 | SQL null、JSON null、空对象缺口均为 0，当前 prices 表 0 行 |
| 未命中目录的 944 笔 | 全为历史 `qwen-real`，settled 852、released 92，charged 大于 0 的记录为 0 |

基线 `fddef8b:agent/MODEL_ROUTING_INTEGRATION.md` 第 9、77 行记载 `qwen-real` 的上游为 `qwen3.8-flash`。按租户与 `upstream_user_id` 关联账户，再以 `account_id`、`request_id` 匹配供应商执行，仅 845 笔命中，99 笔无匹配。命中记录中 `route_id=qwen38-flash` 为 0，现有证据不足以自动合并模型或重写历史记录。保留历史 ID 与原价格快照。

后续隔离目录迁移及历史关联验收见下文。生产未实施。


## M03 隔离目录迁移与历史关联（12/14，本地验收）

M03 本地验收完成。阶段 M 为 8/12，总计 14/49，剩余 35 项。下一项 M09，v0 冻结，阶段 B 暂停。

在 `xyuno-backend/services/service-admin-server` 执行 `XYUNO_MODEL_HISTORY_REHEARSAL=1 node --import tsx --test tests/model-history.test.ts tests/model-migration.test.ts`，本轮通过。本机只读 95 副本与合成临时库验证了 22 个外部模型草稿及内置 `qwen3.7-plus` 的目录导入、重复导入、冲突保留和失败清库。供应商保持停用，凭据引用为合成值，不加入节点授权、不分发。迁移仅涉及目录，历史关联沿用原模型 ID，未复制用户及历史账本，生产未实施。

695 个会话、4571 笔供应商执行全部按现有 ID 关联。7767 笔计费执行中 6823 笔关联当前目录，944 笔历史 `qwen-real` 保留旧 ID。其中供应商执行关联为 845 笔唯一、99 笔无匹配、0 笔歧义，不合并到 Flash。7767 笔各有唯一 reserve，旧 944 笔同样全部关联 reserve。价格快照无空缺仅证明材料保留，不能推断价格正确。实际现售价表为 0 行，有价关联使用合成数据单独验证。

账单到供应商执行采用另一口径。按 `tenant_id`、`upstream_user_id`、`account_id` 和 `request_id` 关联，7767 笔中 4459 笔唯一命中、3308 笔无命中。无命中包含走灵芯独立路径的 2983 笔内置模型、226 笔当前外部模型（211 settled、15 released）和 99 笔 `qwen-real`，这 3308 笔 charged 大于 0 的记录为 0。未命中记录保持原状，原因及供应商成本留到 M11 核对。reserve 完整性与执行到目录的 ID 关联均不能证明全部账单已对齐供应商执行。

[src/runtime/main.ts](../xyuno-backend/services/service-admin-server/src/runtime/main.ts) 要求显式选择只读或目录模式，并提供隔离配置。`SERVICE_ADMIN_READONLY_SLICE=1` 与目录写入互斥。`SERVICE_ADMIN_MODEL_CATALOG_MODE=1` 显式启用目录，[src/runtime/server.ts](../xyuno-backend/services/service-admin-server/src/runtime/server.ts) 随之初始化目录表并装配模型目录服务，配置节点文件后才装配分发服务。常用入口及固定部署保持只读，不能由目录测试推断其已开启写入。此次为本地验收。

5175 的隔离副本没有 95 历史数据。新增“仅历史用量”快捷筛选支持按原模型 ID 查看调用账单。独立浏览器用四种合成状态验证“仅历史用量”筛选出一条、与待核对切换、按原 ID 及日期跳转账单链接和 Esc 关闭。


真实 `main.ts` 的 Bun 子进程验证了只读模式 `GET /api/model-catalog` 返回 503 且不建目录表。目录模式通过 HTTP 创建并读回灵芯草稿，替换内置路由被拒绝。两个模式开关同时启用时拒绝启动，目录模式启动文案已修正。

拆分 Business HTTP 与 PostgreSQL 测试使用跨租户同 user/request 的 6 条合成记录，dealer 仅能看到本租户 3 条。已结算及释放记录在改价、删价后保留原价格快照。5175 当前隔离副本登录及两个模型接口均 200。Vite 仍有旧缓存，保留原进程后通过同源临时 build 入口 `/dist/v1-m03/index.html` 看到 v1 登录页。该入口可能被下一次常规构建清除，不作为固定访问链接或部署证据。

本轮相关测试共 129 项通过，Platform 20、Bun 兼容 3、Client/Worker 34、业务前端 72，类型检查与构建通过。前文各专项数字保留为历史验证记录。

## 本轮 v1 链路实现与配置核对（12/15，待整链验收）

本节补充当前实现入口，不覆盖前文历史验收记录，也不增加 49 项统计。逐条操作见[跨模块 Review](BUSINESS_CROSS_MODULE_REVIEW_20261215.md)，本轮研发验证结果见本节末尾；用户整链 review 独立记录。

| 环节 | 实现与配置 | 边界 |
| --- | --- | --- |
| 受管模型发布 | Platform 的 `model-catalog`、`model-delivery`；显式 `SERVICE_ADMIN_MODEL_CATALOG_MODE=1`，配合 `MODEL_SYNC_NODES_FILE`；Client/Worker 使用 `MODEL_SYNC_CONFIG_FILE` 与 `MODEL_PROVIDER_BINDINGS_FILE` | 目录写入与只读模式互斥；节点租约、授权、绑定、价格和策略引用均需核对，草稿不等于节点采用 |
| 实际报价 | `runtime/billing.ts`、`data/repositories/billing.ts` 与 `model-release-references.ts` 连接发布引用与计价；业务端模型详情、价格页提供关联入口 | 当前售价与历史价格快照分开；改价不得重写历史。拒绝调用无新增账本需由账本测试证明 |
| AI 策略 | Business 启动读取 `GUARDRAIL_POLICIES_JSON`，数组项为 `ref`、`mode` 和可选独立 `version`；mode 支持 `enforce`、`observe`、`off`。发布版引用深链到业务模型防护只读摘要 | `/product/prices` 仅为超级管理员解析有效授权分发模型的策略；`available` 仅表示配置就绪，不是探活。off、缺失策略或网关未配置不自动免检放行；引用须与发布版本一致 |
| 审核网关 | `GUARDRAIL_GATEWAY_URL`、`GUARDRAIL_GATEWAY_TOKEN` 由 Business 的 `GatewayTextDetector` 使用；输入服务码 `query_security_check_pro`，输出 `response_security_check_pro` | 内部网关负责云凭据与签名；本实现不能证明已接真实阿里云。返回需校验 Code、RequestId、Suggestion |
| Client/Worker 审核 | `runtime/inference-moderation.ts` 调用 Business `/internal/v1/inference-moderation`；对端配置复用 `CASE_ARCHIVE_BUSINESS_ORIGIN`、`CASE_ARCHIVE_TOKEN_FILE` | 非回环对端要求 HTTPS；受管文本先输入检测、再生成、再输出检测后交付。缓存读回亦有审核入口；音频、超限和事件结构边界需独立验证 |
| R4 人工复核 | `business/security-audit/risk-reviews.ts` 与 `data/security-audit/risk-reviews.ts`；独立风险复核页支持证据、revision 和结论 | 正式管理入口仅 superadmin 可读写；业务层支持带 `product.security-risk.review` 的模拟 reviewer，不能据此认定正式签发已打通；租户隔离。R4 不等于已执行账号处罚；observe 对有效 R4 记录并转复核，enforce 拦截，技术未知两种模式均拒绝 |
| 用户风险画像 | `data/security-audit/users.ts` 与业务前端 `security-audit-users.tsx` | 已确认且明确归因当前用户输入才计用户违规；模型输出、混合上下文与未确认检测须分开，审计关联账号不等于处罚依据 |
| Dashboard 异常 | `business/product/dashboard.ts`、`data/repositories/product-dashboard.ts` 与前端 `domains/analytics/failure-events.tsx` | 明细延续时间、租户及来源范围；来源间标识与处置入口按真实关联展示，异常数量不能代替已处理结果 |

2026-12-16 第 8 项补充：受管文本输入与输出绑定同一发布防护引用，独立策略版本由 Business 配置提供，审计以 `policy_version` 记录，模型版本另存；未配置策略版本时不推断或回填。独立 PostgreSQL 与模拟检测服务已验证策略版本 8、模型版本 1 及输入／输出引用，不能据此认定真实云端、生产调用、完整场景覆盖或部署已完成；只读摘要也不提供策略编辑。发布入口浏览器跳转及最终链接已确认；v1 登录深链与模型查询编码已修复并经真实回调、路由及合成登录边界测试。独立静态组件交互通过，5185 真实登录后全链路仍待浏览器复核和用户确认，详见[第 8 项专项复核](BUSINESS_CROSS_MODULE_REVIEW_20261215.md#第-8-项专项复核2026-12-16)。

2026-12-16 第 9 项补充：审计记录与既有 R4 风险复核工单按原始审计 ID、方向关联，以 `operation_id`／`request_id` 及模型、策略版本定位证据；`revision` 仅作工单并发控制，不代表业务轮次，缺失内容版本与轮次不补造。AI 建议保留于原检测记录，人工结论、理由、操作人和时间仍在风险工单，未新增独立人工事件表。正式管理 ingress 及认证 controller、service、handler 的五类身份测试仅 superadmin 可读写风险工单，admin、dealer、reviewer、mk-ops 均 403；未发现专岗正式签发流程，业务层模拟 reviewer 测试不代表正式授权。后端 `tsc`、Node 36/36（含隔离 PostgreSQL、HTTP 与并发裁决）、Bun 11/11 均通过。Chrome 隔离预览通过真实页面组件、路由参数白名单、业务及 HTTP handler 和临时 PostgreSQL 验证审计与工单双向返回、结论刷新及 390×844 布局；使用模拟含权限 reviewer 与合成检测，非正式账号登录或真实云检测。4 条检测产生 3 张 R4 工单，读回待复核 1、确认 1、驳回 1、用户违规 0。业务前端构建及 136 文件 866/866 通过，构建仍有大于 500 kB 提示。本地技术复核完成，待用户验收；多节点及派单阈值未改，人工未勾选、14/49 不变，详见[第 9 项专项复核](BUSINESS_CROSS_MODULE_REVIEW_20261215.md#第-9-项专项复核2026-12-16)。

第 10 项补充（本地技术验证完成，待用户验收）：用户审计详情新增 `risk_profile`，列表支持 `realtime` 筛选，保留原云检测 high／medium／low 口径及 CSV 列。按检测北京时间日期、账号、租户与可靠归因统计实时 R1–R4，分别展示待复核、驳回、已确认用户输入、首次之外的重复确认及已确认模型输出；模型输出、混合上下文、单纯 AI 提示和举报不计用户违规。风险画像详情限 superadmin 或业务层受限专岗，正式签发仍受第 9 项边界限制；仅 superadmin 可从已确认用户违规进入人工账号处置，不自动执行或改变处罚阈值。关联手动停用由 Business 重核证据，独立案卷密钥作专用域签名，Client 验签并在锁内复核租户；缺独立密钥、模拟库或无权限不放行。关联仅存 `product_operations.details.risk_source`，不进入用户可见原因，普通读取隐藏，普通独立账号流程不变。Chrome 真实组件与审计 handler、隔离 PostgreSQL 及合成身份样例验证画像、筛选、返回和表单，未在浏览器提交停用。签名 HTTP 使用模拟账号仓储，另以独立临时 PostgreSQL 真实仓储验证停用、会话撤销和读回，未验证真实账号或真实分布式完整链路。后端类型检查、Node 61/61、Bun 11/11 无跳过；前端构建与 137 文件 909/909 通过，一次并发登录用例 5 秒超时后原样单跑及降低并发全跑通过，Vite 仍有大包提示。独立原文授权及全量同轮分母等未覆盖，不代表 C16／C22 完整完成。人工未勾选、14/49 不变，详见[第 10 项专项复核](BUSINESS_CROSS_MODULE_REVIEW_20261215.md#第-10-项专项复核)。

2026-12-16（上海时间）第 11 项补充：运营 `/dashboard` 下钻冻结原时间区间，保留分页特征和租户，展示事件来源；仅在权限及账号、租户关联可靠时提供业务入口并按需查询当前档案状态。独立 PostgreSQL 验证 SQL 聚合、精确时间及同毫秒翻页。安全 `/audit-dashboard` 总检测、检出风险按日期、租户、来源、场景、维度、模型策略及版本同条件下钻和 CSV 导出（5000 条）；风险口径包含实时 R1–R4 与历史高／中／低，分维统计依证据，命中不等于自动拦截或处罚，人工复核关联要求授权且唯一。真实 Chrome 隔离临时页面以合成数据连接真实安全 API 和临时 PostgreSQL，读到实时 7 条、风险 6 条，抽检第 3 行的检测记录与对应已确认工单链接，返回及刷新保留全部 12 项原参数；运营浏览器使用合成接口，与独立 PostgreSQL 证据分开。浏览器未提交真实决定，告警等级、自动策略与真实用户验收留待 review，未部署；前 10 项历史有效，人工勾选、14/49、V1-10 和 C19 状态不变，不提前推进 R01–R16。详见[第 11 项专项复核](BUSINESS_CROSS_MODULE_REVIEW_20261215.md#第-11-项专项复核2026-12-16)。

Business 内部监听由 `CASE_ARCHIVE_INTERNAL_HOST`、`CASE_ARCHIVE_INTERNAL_PORT` 控制；默认回环地址、18090。`BUSINESS_ADMIN_DATABASE_URL` 指向 Business 自有库。凭据只通过各服务受控环境或配置文件提供，不在文档、仓库、快照或普通日志中填入真实值。

### 正式迁移注册与执行入口

- Client 计费增量 `backend/migrations/0002-managed-model-prices.sql` 已在 `src/data/migrations/manifest.ts` 的 billing version 2 注册；沿版本与 checksum 管理，不能修改已应用的旧 DDL。
- Business 增量 `backend/migrations/business/0021-risk-reviews.sql`、`0022-moderation-requests.sql` 已在 `src/data/cases/migrations.ts` 顺序注册；分别承载复核与检测请求持久化。不能仅凭测试建表认定目标库已迁移。
- Client 迁移命令入口为 `cd xyuno-backend/services/xinyuzhou-api` 后执行 `bun run migrate`，实际角色、数据库配置与当前迁移计划须先核对。Business 按自己的 case 迁移链执行；`BUSINESS_ADMIN_PREPROVISIONED_SCHEMA=1` 表示核验预置结构，不能用它替代迁移。

### 本轮可复查命令

以下在各项目目录执行；汇总验证结果见下文。临时 PostgreSQL 测试应使用隔离库，不连接生产库。

```sh
# xyuno-backend/services/service-admin-server
node --import tsx --test tests/model-release-references.test.ts

# xyuno-backend/services/xinyuzhou-api
npm run check
node --import tsx --test tests/split/model-release-price.test.ts tests/split/managed-price-ledger.test.ts tests/split/risk-reviews.test.ts tests/split/risk-reviews.integration.test.ts tests/split/risk-moderation-http.integration.test.ts
bun test --timeout 60000 ./tests/split/inference-moderation.test.ts ./tests/split/business-moderation.test.ts ./tests/split/model-admission-ledger.test.mjs ./tests/migration/product-dashboard-failures*.mjs ./tests/migration/product-dashboard-window.test.mjs
XYUNO_CASE_TEST_LOOPBACK=1 bun test --timeout 60000 ./tests/migration/versioned-migrations.integration.mjs
npm run build

# xyuno-business-admin
node_modules/.bin/vitest run src/tests/managed-model-price.test.ts src/tests/security-audit-risk-reviews.test.tsx src/tests/security-audit-users.test.tsx src/tests/dashboard-failures.test.tsx
```

本轮技术实现仍在迭代。上述入口不证明实时云检测、多节点生产传播、全量旧端兼容、费用承担规则或整个第一节均已通过；按实际命令输出补证据后，再逐行核验用户操作与读回。


### 发布核验服务的连接与凭据

Platform 的 `src/infrastructure/model-release-references.ts` 分别读取以下四个变量。价格和策略来自不同权威服务，不共享用户 SK 或节点分发令牌。

| Platform 变量 | 对端 listener 与鉴权来源 | 请求 |
| --- | --- | --- |
| `MODEL_PRICE_AUTHORITY_URL`、`MODEL_PRICE_AUTHORITY_TOKEN` | Client 内部 listener，`ADMIN_INTERNAL_HOST/PORT`（兼容 `REVIEW_INTERNAL_HOST/PORT`），默认回环 18089；Bearer 对应 Client 的 `ADMIN_SERVICE_TOKEN_FILE`（兼容 `REVIEW_SERVICE_TOKEN_FILE`） | `GET /internal/v1/model-prices/{model}?pricing_ref=…` |
| `MODEL_GUARDRAIL_AUTHORITY_URL`、`MODEL_GUARDRAIL_AUTHORITY_TOKEN` | Business 内部 listener，`CASE_ARCHIVE_INTERNAL_HOST/PORT`，默认回环 18090；Bearer 对应 Business 的 `CASE_ARCHIVE_TOKEN_FILE` | `GET /internal/v1/guardrail-policies/{ref}` |

这两类 URL 必须为 HTTPS 或回环 HTTP，禁止 URL 内嵌凭据，调用禁止重定向、5 秒超时；listener 自身并不意味着已配置公网 TLS，非回环部署需由受控 HTTPS 入口承接。任一核验缺配置、响应无效或版本不匹配，发布和恢复均拒绝。Business 到检测网关的 `GUARDRAIL_GATEWAY_URL/TOKEN` 是另一路连接，不能将其当作 Platform 策略查询凭据。

`pricing_ref` 格式为 `price:<model>:<revision>`。发布版本顶层 `verification` 只记录当时核验得到的计价模式和护栏模式；历史版本缺少该字段时不能补推“已核验”。运行阶段仍检查实际价格版本。`runtime/inference-pricing.ts` 与 `data/model-price-tickets.ts` 将价格凭据绑定精确节点、账号及请求，凭据有效期 5 分钟并支持过期回收，随后沿实际计费预留路径消费。审核材料按段限制 2000 个 Unicode 码点；这是当前文本链路范围，不代表已连接外部云。

### 12/15 研发验证结果

- 后端生产 TypeScript 检查与构建通过，16 项 Bun、92 项 Node 测试通过；另有双端独立包安装验证 1 项通过。
- Platform 22 项 Node、3 项 Bun 通过；服务管理前端 19 文件、82 项通过。业务前端 105 文件、729/729 通过，类型检查与独立输出目录构建通过。
- 旧节点价格版本验证：n1 使用版本 1、n2 使用版本 2、当前售价版本 2；n1 被拒绝且账本无新增。精确绑定、5 分钟凭据及过期回收由本轮隔离测试覆盖。
- 当前用户输入、混合上下文、模型输出分别建立三张复核单，全部确认后仅当前用户输入计违规 1 次。有效 R4 在 observe 下记录并转复核，在 enforce 下拦截；技术未知两者均拒绝。
- Dashboard 使用合成数据完成窄屏预览，核对余额不足 8、超时 3 及返回路径；此证据不代替真实账号处置或真实环境回执。

上述为本地研发验证，不勾选跨模块人工 review，不增加原 49 项的通过数。未连接外部云、未实施生产切换。

最终后端验证中的第 16 项 Bun 覆盖当前用户、混合上下文及模型输出来源校验。风险复核浏览器预览验证混合上下文必须填写理由、确认后可读回以及刷新还原；该预览为匿名合成数据，仅内存操作，没有执行账号动作，不替代逐项人工验收。


## M09–M11：本地核验（2026-12-17）

M09、M10 已通过本地验收。M09 以 `packages/xinyuzhou-contracts/runtime/model-thinking.mjs` 的上游模型能力为依据：授权档位进入配置与发布快照，调用按选定档位发送 `enable_thinking` 和 `reasoning_effort`；无能力模型不发送思考字段，无效档位拒绝，纯文本模型不开放音频。Chrome 5197 使用独立合成草稿，将 medium 改为 high 后保存、刷新读回修订 2，未发布；390px 窄屏核验通过。这不是生产配置变更。

M10 的 `services/xinyuzhou-api/src/business/inference/model-signals.ts` 与对应仓储按租户统计近 10 分钟请求，60 秒缓存并复用进行中的查询。样本不超过 100 为普通；超过 100 后失败率小于 10% 为流畅，10% 至不足 30% 为普通，30% 至不足 50% 为缓慢，50% 至 80% 为堵塞，超过 80% 为故障。审核拦截不计模型故障。分发状态与可用性独立展示，故障、延迟及限流分别提供信息；鉴权失败返回 403，信号读取失败为未知，不伪装健康。

真实回环 PostgreSQL HTTP 验证 `services/xinyuzhou-api/tests/split/model-signals.test.mjs` 3/3，另 model-admission-ledger 1/1、model-history-billing 1/1；前一轮服务前端 97、平台 22 通过。5175 启动 PostgreSQL 的共享内存申请被系统拒绝，本轮未走真实业务库、未部署；上述证据仅覆盖本地合成环境与回环上游，不代表线上运行。

M11 已通过本地验收。billing v3→4 正式迁移在隔离 PostgreSQL 通过 17 项断言，空旧记录不回填、迁移幂等、迁移后可续结算。执行版本与 ticket 绑定，提交前校验版本漂移，v1/v2 跨版本重放不新增上游调用或扣款；覆盖预留、结算、释放、unknown 与退款对账。

采购归因验证上游名与公开名不同的路径，未来费率不提前生效，内置调用无匹配不分摊，CNY/USD 分列；缓存用量为 0、正值、缺失与冲突，以及零费率、仅部分用量有价均有覆盖，部分有价时总额保持未知。采购预估与用户积分分列，预估不等于供应商实付。历史未匹配记录继续保留原边界，不据此宣称全部历史账单已关联或云支付已验收。

本轮后端 70 项通过：`tests/split/{model-admission-ledger,model-signals,model-history-billing}.test.mjs` 共 5，TypeScript 测试 49（含 `tests/procurement-attribution`），Bun `tests/split/{model-version-upgrade,billing-failure-reconcile,inference-moderation*,business-moderation}.test.ts` 共 16；路径相对 `services/xinyuzhou-api/`。平台 22、服务前端 97、业务前端 942 通过，构建仍有大包提醒。Chrome 5196 隔离样例核对用量 200=170+20+6+4、版本用量→账单→返回当前模型，390px 窄屏仅表内横滚。M09 的 Chrome 5197 证据保持上述独立草稿边界。

本轮未迁移实际用户库、未部署，5175 因 PostgreSQL 共享内存申请被系统拒绝仍无法启动。M12 后续本地模拟证据见下节；v0 与跨模块人工验收状态不变。

## M12：本地模拟验收（2026-12-17）

按原清单完成同链路模拟：`/api/v1/moderation/token`、`/api/v1/moderation/report` 及 `/api/v1/capabilities`、`/api/v1/platform/capabilities`。STS 仅验证合成授权，期限 900 秒，账号与租户隔离；缓存最长 13 分钟且提前于实际过期 2 分钟失效，失败短缓存 5 秒。兼容旧端每段 600、新端 5000 码点，最多 32 段；保留默认 39 项词规则、21 项拦截，核对重叠范围合并与偏移。浏览器报告只作线索，不能据此放行，也不能推断实际发送了原文。

受管调用按租户、账号和 request 固定策略版本与模型，使用正式 Business 0023 迁移持久化，覆盖输入、上下文与输出。跨进程重复不新增检测，6 个并发请求仅检测一次；实际 HTTP 和隔离 PostgreSQL 账本证明输入拒绝不调用上游、输出拒绝不泄露内容、批准后的重放仅扣费一次。事件保留方向、版本、耗时、是否执行及处置字段，供 C13 后续消费。

超过 2000 码点按设计拒绝，流式响应缓冲全文、审核后交付；崩溃遗留 pending 不自动重试，补偿归 C13。本项仅完成本地模拟，未做真实云验证、部署或线上迁移，不提前确认 C13、人工项及历史未确认事项。阶段 M 为 12/12，总计 18/49，剩余 31；下一项为阶段 B 的 C04 按审核 ID 精确查询。

## 本轮最终回归（2026-12-17）

模型／审核专项 120/120 通过（API build 后 PostgreSQL 5、tsx 49、Bun 19、旧端／安全审计 Node 34、Bun 13），平台 22/22；业务前端 942、服务前端 97，共 1039 项通过，均无跳过，构建仍有既有大包提示。

其它后端通用回归以 `XYUNO_CASE_TEST_LOOPBACK=1 XYUNO_PILOT_LOCAL_PG=1` 运行，88/91 通过：`architecture.test.mjs` 两项仍涉及 account-history、risk-reviews 的传输类型及旧 data、assets、v0 等分层；`schema-catalog.test.mjs` 一项仍为 `product_likes_target_cover` 索引映射。新增 signal、模板仓储和 ModerationStore 的依赖已移出失败清单，但通用回归尚未清零。本轮不代表真实云验证或整体发布验收。


## 阶段 B 接续验收（2026-12-17）

C04–C08 已通过本地隔离验收，阶段 B 为 5/5，总计 23/49。下一项为阶段 C 的 C14。结果查询沿用审核 ID 和节点凭据，从 Client 已执行记录及 Business 工单决定分别读取权威状态，响应明确区分决定、执行、失效和逐项查询失败。未决项的 Business 读取限定租户及轮次，共享单批超时并限制为 8 个并发。单批 1–100 个 ID，重复 ID 去重，缺失和越权统一返回 `not_found`。

C06 在 product v12 增加 `lease_generation`，数据库时钟和租约代次共同约束 ACK、冲突写入。C08 在 Business 0024 为既有案卷事件入口追加 AI 证据，按事件幂等且固定身份与轮次。迟到证据保持人工决定、案卷水位、快照及公开版本。第 7 节送审后编辑规则未实施。生成送审的可信模型及策略关联、阶段 C 的供应商生产者和真实云联调仍待完成。

在 `xyuno-backend/services/xinyuzhou-api` 执行以下命令复跑相应证据。

```sh
npm run check
XYUNO_SPLIT_ENDPOINTS=1 XYUNO_TEST_CASE_ARCHIVE=1 XYUNO_CASE_TEST_LOOPBACK=1 GENERATION_IDENTITY_PG=1 node --import tsx --test tests/split/workflows.integration.mjs tests/split/case-command-recovery.test.mjs tests/split/generation-tenant-ingress.test.ts tests/full-data/generation-identity-postgres.test.mjs
XYUNO_CASE_TEST_LOOPBACK=1 node --import tsx --test tests/migration/case-outbox-lease.integration.ts tests/migration/case-capture.integration.ts
XYUNO_CASE_TEST_LOOPBACK=1 XYUNO_SPLIT_ENDPOINTS=1 node --import tsx --test tests/split/case-archive.test.mjs tests/migration/workflow-actions.integration.ts tests/split/case-late-version.integration.test.ts
```

上述三组分别为 8/8、2/2、3/3，通过时无跳过，部分场景有重叠，不合计为独立功能数。C04/C05 的跨节点验证使用同一测试进程内独立 HTTP 监听器。官方 `scripts/package-server.ts` 生成的 Client、Business 两包另经安装，在隔离数据库和独立进程完成迁移、投递、持久 ACK 及回滚检查。首次打包与编辑同时进行，混合数据结构曾使上报返回 400；完整改动后重新打包通过。

本机 5175 未启动，实际开发库迁移和页面读回尚未验证。既有 `architecture.test.mjs` 两项及 `schema-catalog.test.mjs` 一项仍失败。改动保留本地工作区，未提交、推送、部署或接入真实云服务。

本轮版本迁移回归 13/13 通过，旧预约回放严格核对 `model_version:null`，实际 PostgreSQL catalog 精确比对通过。Drizzle 的 `schema-catalog` 仍缺索引 INCLUDE 映射，对应既有失败继续保留。

C07 的 `POST /internal/v1/generation-reviews/result-notifications` 接收 `{ids, acknowledge?}`，返回 `event_id`、`case_id`、`attempt_id`、`order_revision`。节点以稳定事件身份消费信号，通过 lookup 查询权威结果，再调用同一路由 ACK。Business 0025 的独立 Outbox 与工单更新同事务持久化，节点回执在随后 ACK 时单独持久化。双 Client、Business HTTP 及隔离 PostgreSQL 验证强制通知写入失败时工单回滚、通知及 ACK 响应丢失、重复通知与 ACK、同租户 A/B 独立确认、跨租户不可读或确认、实际执行仅一次。生产节点消费者尚未接入，本轮使用模拟节点，部署需放行 `c2b.case.result-notifications`。包含前述 13 项的最终迁移组合回归为 17/17。

最终合并复跑为 12/12，在前述 8 项基础上加入 `case-archive`、`case-extra-endpoints`、`case-late-version` 和 `business-case-store`。两端重新打包后的验收为 1/1，`npm run check` 通过，`npm test` 为 88/91，三项既有失败如上保留。

通信节点在 `xyuno-backend/services/communication-node` 执行 `node --test wire.test.mjs`，真实 mTLS 验证通知 POST 转发及拒绝 GET，1/1 通过。服务目录测试为 4/6，另两项失败涉及 taxonomy 方向和 Business 自有管理路由，通知相关验证通过。

发布时先排空旧 Client relay，再升级 product v12 并启动新版，避免旧版 ACK SQL 绕过租约代次校验。Business 0025 仅采集后续工单更新，历史工单继续通过 lookup 查询，不补发历史通知。


## 阶段 C 接续记录（2026-12-17）

本节保留 C14、V1-04 首批验收时点。当前进度为 48/49，C12 仅本地隔离原 fd 模式通过，剩余 V1-15，见下方阶段 E 本地隔离验收记录。

当时 C14 与 V1-04 通过本地验收，总计 25/49，剩余 24 项，随后推进 V1-05。共享文本分流位于 `business/moderation/routing.ts`，内部 R0–R4、风险类别与检测覆盖分别记录。Client 直接生成和完整 Worker 沿用同一执行器，普通私聊不常规派人工单。明确 R4 在仅记录模式也阻断，未知建议或未确认结果不能凭低风险值放行。供应商原始建议、原始风险、内部分流版本、覆盖与实际动作分别留存。

历史仅记录模式下已放行的 R4 重放，使用持久化检测证据重新判断，无需再次调用供应商。Worker 恢复空文本兜底结果时不重复检测或生成，带模型文本的缓存结果继续检查后才可交付。定向单测 22 项、隔离集成 4 项通过，覆盖 Client HTTP 与账本、完整 Worker、输入阻断、输出不泄露、故障兜底、PostgreSQL 跨进程重放。公开及对外交付的冻结版本保留人工终审，已接入检测但缺项时暂缓补检。专岗权限按租户与管理账号双绑定，普通审计列表、详情、导出及用户明细隔离 R4。R4 工单驳回不会自动解除隔离，人工终审后的迟到证据不会自动下架。

本轮本机 5173 和 8000 属于 latest-xbtt，remake 历史业务端口未监听。测试采用工作区源码、模拟上游、隔离 PostgreSQL 与临时监听端口。实际开发库迁移、运行页面读回、真实云接口和生产消费者仍未验证。第 7 节编辑规则保持待确认。改动保留本地 `mark`，未提交、推送或部署。

最终合并验收中，Bun 的 `moderation-routing`、`business-moderation`、`inference-moderation`、`inference-moderation-policy-runtime`、`legacy-moderation-report` 与 `legacy-moderation-token` 为 35/35。Node 的 `legacy-moderation-http`、`model-admission*.test.ts`、`risk-*.test.ts`、`case-archive` 与 `workflows.integration` 为 38/38，`security-audit*.test.ts` 为 31/31。双库 5/5 与路由矩阵 3/3 包含重叠场景。Platform bootstrap 2/2、独立包安装投递和回滚 1/1，三组件类型检查通过。

前端默认初跑为 939/943，失败涉及超时、焦点与客服存储。在 Node 26 使用 `NODE_OPTIONS=--no-experimental-webstorage node_modules/.bin/vitest run --maxWorkers=4` 后为 943/943。后端通用回归保持 88/91，既有两项分层检查与一项索引 INCLUDE 映射失败未消除。

本轮合成审核证据经正式入口验证。主动扫描、完整应检项生成及告警仍由后续任务实现，不能据本轮验收认定供应商生产接入或全模态覆盖完成。


## 阶段 C 十项本地隔离验收（2026-12-17）

阶段 C 为 10/10，总计 33/49，剩余 16 项。V1-05 接入主动文本、图片及异步音频适配，历史 GetScanResult 继续使用独立读取路径。V1-08 提供按租户、渠道、场景与方向发布的策略和版本记录。V1-06、V1-07 覆盖模型调用前输入检查、可见输出与重放检查。C13 将检测及未确认事件纳入审计，补投保持幂等并按供应商身份对账。V1-11、V1-12 按冻结版本生成应检项并保留素材覆盖。V1-13 复用受限专审及客服申诉关联，按 revision 和同一用户校验，人工结论独立留存。

启用主动阿里云适配须配置 `GUARDRAIL_ACTIVE_PROVIDER=aliyun`、`GUARDRAIL_BAILIAN_NATIVE_ENABLED=0`，同时不能配置 Gateway URL 或 Token。地域、账号和凭据分别使用 `GUARDRAIL_ALIYUN_REGION`、`GUARDRAIL_ALIYUN_ACCOUNT_ID`、`GUARDRAIL_ALIYUN_ACCESS_KEY_ID`、`GUARDRAIL_ALIYUN_ACCESS_KEY_SECRET` 及可选 `GUARDRAIL_ALIYUN_SECURITY_TOKEN`，凭据支持对应 `_FILE`。历史读取沿用 `ALIBABA_CLOUD_*`，主动与历史 AccessKey ID 必须分开。混合上下文仅在 `GUARDRAIL_ALIYUN_CONTEXT_SCOPES_JSON` 明确配置 `[tenant_id,model_id,policy_ref]` 后送检。Gateway 与 `GUARDRAIL_POLICIES_JSON` 保留兼容路径。

冻结作品检测还需 `GUARDRAIL_WORK_POLICY_REF`，以及对应租户、公开或交付场景、publication 或 delivery 渠道的已发布 output 策略。关闭或缺失策略不启动该检测。公开版本仍须人工终审，缺项和未确认不能计通过。授权素材中的图片支持 JPEG、PNG、WebP、GIF，最大 10 MiB；音频暂存限 16 位单声道 PCM WAV、最长 120 秒、最大 5 MiB；送检使用 HTTPS 授权地址，文件须大于 44 字节。异步音频任务持久化后补查，超过 10 分钟仍未确认保持未确认。R4 专审驳回不自动解除隔离，迟到检测不自动下架已终审作品。

Client 迁移包含 core 0016 未确认事件 Outbox、product 0013 生成音频字段。Business 0026、0027、0028 分别支持策略、供应商对账与冻结作品检测。通信须授权 `c2b.guardrails.check`、`c2b.guardrails.policy`、`c2b.guardrails.unavailable`，并通过实际 mTLS 验证。未将这些迁移应用到业务开发库。

初轮联合测试 85/85、Bun 37/37、迁移 17/17、独立包安装验收 1/1，三条 mTLS 授权测试通过。Chromium 在 `/audit-settings` 使用模拟登录验证权限、关闭检查和响应丢失保护。后端通用回归为 88/91，既有两项分层及一项索引映射失败保留。本轮采用合成 HTTP、模拟供应商及隔离数据库，实际管理服务和 5175 未启动，未验证真实云调用、线上数据或部署。

适配参考阿里云官方接口文档 [2937221](https://help.aliyun.com/zh/document_detail/2937221.html) 和 [3041783](https://help.aliyun.com/zh/document_detail/3041783.html)。前述 C14、V1-04 及阶段 B 记录保留当时状态。

最终重复合并回归为 Node 85/85、Bun 37/37、迁移 17/17、独立包 1/1、mTLS 3/3，后端通用保持 88/91。前端在 Node 26 使用 `NODE_OPTIONS=--no-experimental-webstorage node_modules/.bin/vitest run --maxWorkers=4`，144 个文件 952/952。初跑 951/952 的失败源于测试缺失 profile，补齐后全量通过。申诉关联保留历史记录，浏览器本轮未验证实际音频解码。


## 阶段 D 本地隔离验收（2026-12-17）

阶段 D 十项已通过本地隔离验收，总计 43/49，剩余阶段 E 的 6 项。Business 0029 建立审核统计投影，0030 增加告警、人工质量及访问记录。记录对账沿用可靠供应商身份与业务轮次，统计统一时间、租户、来源、版本和策略筛选，多标签总数按对象并集。输入输出仅在同轮两侧有检测证据时进入关联分母，模型输出不计用户违规。

模型及角色卡分析区分样本量与每万次命中，分组明细的最低样本量为 10，导出仍受 5000 条上限和独立权限约束。抽检仅适用于可访问且已公开的低风险作品轮次，漏检估计的分母为实际记录的公开作品抽检样本。普通、重点、专审队列分别记录质量指标，人工确认、改判、申诉与 AI 命中分别保留。原文读取和导出独立授权并留痕，正式配置使用 `bootstrap.securityAuditContentOperators` 和 `bootstrap.securityAuditExportOperators`，分别按 `tenantId` 与 `accountId` 双绑定签发。风险复核权限独立，普通账号默认无原文和导出权限，超级管理员沿用现有权限。

严重事件告警通过站内入口合并、认领和关闭，消息不包含敏感原文。持续不可用默认在 5 分钟窗口内至少 3 个请求且首尾跨度达到 60 秒才触发。HTTP 响应成功可作为送达证据，不能据此判定用户已阅读。本轮不外发告警。聚合回补、跨小时用户去重与明细对账已纳入隔离验收。

测试采用工作区源码、合成样本和隔离数据库。实际业务开发库及 5175 未启动或迁移，真实云、外部通知与生产容量未验证。

阶段 D 最终回归为 Node 组合 86/86（包含新增正式签发权限测试）、Bun 37/37、独立 `audit-metrics.integration.test.ts` 4/4、Platform bootstrap 2/2、迁移 17/17、独立包 1/1、Chromium 6/6。业务前端 145 个文件 957/957。正式通用回归保持 88/91，三项既有失败和其他历史未覆盖项仍保留。浏览器合成样例为应检 100、完整 90、超时 6、未送检 4、风险 12、严重 2、阻断 7。

性能在隔离 PostgreSQL 的 1 万条合成记录上，以四个并发执行方各发起 20 个请求测量。初轮 P95 为 11882 ms，未通过 2 秒测试门槛。优化关联查询、事务局部计划和旧维度按修订复用后，冷表 P95 为 105 ms，ANALYZE 后为 181 ms，旧看板缓存为 138 ms。保留首轮失败及后续各轮条件，不将本地合成结果作为生产容量承诺。

阶段 D 的正式 Platform → Business 授权、迟到 R4 抽检等针对性测试为 3/3，与主体组合有重叠。C21 将普通审批与 AI 一致性分别统计，只有专审确认计入确认风险。C22 的运行环境配置为 `SECURITY_AUDIT_CONTENT_OPERATORS_JSON` 和 `SECURITY_AUDIT_EXPORT_OPERATORS_JSON`，默认均为 `[]`。

## 阶段 E 本地隔离验收（2026-12-17）

本轮从阶段 D 的 43/49 推进至 47/49，C09、C10、C11、V1-14 通过本地隔离验收。C12 两个突发场景未通过，V1-15 尚未获真实云联调授权。容量关键数字和回归计数统一保存在[阶段 E 验收记录](BUSINESS_ADMIN_V1_REVIEW_CHECKLIST.md#阶段-e-本地隔离验收2026-12-17)，原始 README 与 capacity.json 位于本机被忽略的 `xyuno-backend/docs/records/moderation-capacity-20261217/`，不作为仓库中可访问的证据附件。

Business 0031 通过共享 PostgreSQL 按服务端配置的账号、地域、服务码管理预算。同一云账号的多个 RAM 主体和轮换密钥共用账号身份；所有相关 Business 实例必须连接同一 Business 库。实时 `realtime` 与异步 `async_work` 分别配置账号总预算（`service_code='*'`）和服务预算，合计不得超过实际可分配额度，缺少任一级预算即返回未确认。真实额度需要结合账号开通额度及其他系统调用量配置，本地合成测试不证明线上配额已具备。

配额以一秒滑动窗口、并发和队列共同约束，实时最多排队 1 秒，异步 2 秒，总调用期限 12 秒并服从更短业务期限。429 在同账号、地域和服务的两个通道间共享退避，至少 2 秒或供应商更长的 Retry-After，到期重新经过配额，不立即重发原检测。配置入口及模拟验证命令见[服务 README](../xyuno-backend/services/xinyuzhou-api/README.md#主动-aliyun-审核配额)。

Business 0032 保存节点快照、实际出站调用观察及请求级供应商账单。监控仅向平台超级管理员开放，节点窗口为最近 15 个自然分钟，出站调用与已导入账单支持 24 小时、7 天和 30 天。连接获取耗时包含建连及池等待，锁等待为读取时快照；调用观察每 5 秒从有界缓冲写入，进程异常可能丢失未落库样本，满缓冲丢弃量可核查。账单按供应商请求号关联，重复导入幂等、同源行冲突整批拒绝；本轮仅验证合成账单对账及权限，不证明实际账单、真实计费或云检测效果。导入格式见[数据库迁移说明](../xyuno-backend/docs/DATABASE_MIGRATIONS.md#business-案卷数据库-0032)。

0031、0032 已在本地隔离 PostgreSQL 验证；实际开发库及运行页面读取本次改动未在本轮证明。容量测试四组稳态全部通过、26,000 个计划请求全部成功，但冷连接 1,000 并发突发失败 871 个，预热突发查询 P95 为 281.92 ms，故 C12 保持未勾选。负载主进程共置、临时库关闭 fsync、检测为本地模拟，这些条件保留在验收记录中。末轮回归为新增后端 9/9、Node 组合 90/90、Bun 37/37、迁移 17/17、独立包 1/1、业务前端 145 文件 959/959；通用后端仍为 88/91，三项既有失败未清零。未部署或调用真实云。

C12 加入 SIGKILL 断言后的短测仍为 10/12，两个突发场景未通过，未替代正式 10 秒容量记录。

2026-12-17 后续末轮补充：`npm run check`、通用后端 91/91、阶段 E 与迟到补关联专项 11/11 通过。0033 仅临时 PostgreSQL，真实账号绑定默认空。通用启动器隔离 E2E 1/1 验证四进程、迁移、Vite 代理、令牌交换、授权、退出拒绝及端口冲突保护；前端认证 store／数据 24/24。词库真实 mTLS 8/8 已纠正为 Client→Business，两 GET 经实际 adapter 使用受控样例；Prompt 外部采用未验。

2026-12-17 最新启动器检查合计 **4/4**：隔离 E2E 1/1、Worker 装配 1/1、认证与端口 2/2；前文 E2E 1/1 是其中子集，不另行累加。本机监听 backlog 使用默认值、1024、4096 时，实际均为 128；本轮未修改全局系统参数，默认直连冷连接突发仍未通过；后续仅原 fd 模式验收见文末。

## C12 本地隔离原 fd 模式验收（2026-12-17）

C12 仅按显式启用 `XYUNO_CAPACITY_NATIVE_ACCEPT=1` 的本地隔离模式通过，主线更新为 **48/49**；剩余 V1-15 真实云联调，本轮明确排除。原 12 模块及 R01–R16 人工验收不代签。

两次完整正式运行分别保存为本机 `xyuno-backend/docs/records/moderation-capacity-20261217/capacity-native-fd.json` 和 `capacity-native-fd-repeat.json`，均 **14/14**，失败、执行错误和跳过均为零。原 12 项中的单次冷连接场景扩大为连续三轮，因此检查项为 14，主线仍只增加 C12 一项。

| 完整运行 | 三轮冷连接成功数 | 三轮冷连接 P95（ms） | 预热 1,000 请求 P95（ms） |
| --- | --- | --- | --- |
| 首次 | 每轮 1,000/1,000 | 93.97 / 65.88 / 78.66 | 41.14 |
| 重复 | 每轮 1,000/1,000 | 91.48 / 64.06 / 70.78 | 38.49 |

每轮冷请求使用新连接，没有预热、重试或降低目标；重复请求和出站非环回请求均为零。发压端使用独立 worker 线程事件循环，接收端本机专职线程直接接受 TCP，将原 fd 交给原 Node HTTP Client 处理器，保持原单入口，不经过代理。稳态、故障注入、隔离和恢复检查保留在两份完整 JSON 中。原始证据目录被 Git 忽略，关键数字在根文档留档。

默认直连失败保留：最初 10/12，独立发压线程后 11/12（冷连接 867 成功、133 重置；预热 P95 56.05 ms）。本机 backlog 默认、1024、4096 实际均为 128，未修改全局系统参数。上述验收没有修复或证明默认直连模式，也没有修改生产监听；Bun、线上和真实云容量不由此证明。临时 PostgreSQL 关闭 fsync、检测为本地模拟，其余环境边界继续保留。

从工作区根目录复制以下命令复跑完整本地模式（默认 10 秒稳态）：

```sh
cd /Users/markqin/xb-project/xyuno-remake/xyuno-backend/services/xinyuzhou-api
env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" USER="$USER" LOGNAME="$LOGNAME" SHELL="$SHELL" LANG="$LANG" XYUNO_SPLIT_ENDPOINTS=1 XYUNO_CAPACITY_NATIVE_ACCEPT=1 XINYUZHOU_TEST_PG_BIN="$(pg_config --bindir)" node --import tsx --test tests/split/moderation-capacity.local.mjs
```

未提交、推送、部署或调用真实云。

## V1-15 离线预演入口（2026-12-17）

主线保持 **48/49**，V1-15 真实云联调仍未勾选且本轮排除。统一脚本 [check-v1-15-offline.mjs](../xyuno-backend/services/xinyuzhou-api/scripts/check-v1-15-offline.mjs) 已在本地复跑，输出固定 JSON：**5 组 pass，fail/error/skip 均为 0**，退出码 0；具体测试断言数随用例补充，以当次输出为准。

五组分别覆盖签名与多模态适配、共享配额及 429 退避、运行监控与计费对账、租户局部策略变更与回退、主动检测／历史补录／合成账单核对。[局部变更测试](../xyuno-backend/services/xinyuzhou-api/tests/split/guardrail-local-rollout.integration.test.ts) 核对租户、渠道和方向范围、超时与上游失败、回退后新请求及在途判定；[离线预演测试](../xyuno-backend/services/xinyuzhou-api/tests/split/v1-15-offline-rehearsal.integration.test.mjs) 串联签名检测、跨节点共享配额、审计幂等、历史关联及供应商请求号账单核对。

```sh
cd /Users/markqin/xb-project/xyuno-remake/xyuno-backend/services/xinyuzhou-api
XINYUZHOU_TEST_PG_BIN="$(pg_config --bindir)" node scripts/check-v1-15-offline.mjs
```

入口需本机 Node、Bun 和 PostgreSQL 工具，使用清理后的子进程环境、本地模拟传输与临时 Unix Socket PostgreSQL，并限制 HTTP 出站为环回地址；不需要真实账号或凭据，不应用到实际开发库。此结果只证明离线流程：真实云标签、时延、历史可见性、真实账单及线上灰度仍未验证，须另行授权后验收。未提交、推送或部署。

同轮本地反例另验证监控关联歧义修复：两个租户在相同供应商账号、地域及服务下出现同一供应商请求号时，不再任选一条检测归属；样例由修复前 2 条关联降为修复后 1 条确定关联。该证据不扩大为真实云账单验收。
