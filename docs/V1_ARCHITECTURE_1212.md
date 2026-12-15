# xyuno-remake v1 架构 · 1212 基线

2026-12-14 · 目标设计与迁移边界 · [统一 TODO 和验收记录](BUSINESS_ADMIN_V1_REVIEW_CHECKLIST.md)

**开发统一使用本地 `mark`。** 1212 是原版 xyuno 的业务基准。remake 保留 v1 的独立服务和数据库，不合并两个仓库的 Git 历史。v0 冻结，旧用户端继续沿用，按需要适配接口。以下兼列目标设计和本地实现，已验收范围见统一 TODO 及下方 M 阶段记录。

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
| AI 策略 | Business 启动读取 `GUARDRAIL_POLICIES_JSON`，数组项为 `ref` 和 `mode`；mode 支持 `enforce`、`observe`、`off` | 当前 policy 查询不接受 off 作为有效受管策略；不把 off 当作自动免检放行。策略引用须与发布版本一致 |
| 审核网关 | `GUARDRAIL_GATEWAY_URL`、`GUARDRAIL_GATEWAY_TOKEN` 由 Business 的 `GatewayTextDetector` 使用；输入服务码 `query_security_check_pro`，输出 `response_security_check_pro` | 内部网关负责云凭据与签名；本实现不能证明已接真实阿里云。返回需校验 Code、RequestId、Suggestion |
| Client/Worker 审核 | `runtime/inference-moderation.ts` 调用 Business `/internal/v1/inference-moderation`；对端配置复用 `CASE_ARCHIVE_BUSINESS_ORIGIN`、`CASE_ARCHIVE_TOKEN_FILE` | 非回环对端要求 HTTPS；受管文本先输入检测、再生成、再输出检测后交付。缓存读回亦有审核入口；音频、超限和事件结构边界需独立验证 |
| R4 人工复核 | `business/security-audit/risk-reviews.ts` 与 `data/security-audit/risk-reviews.ts`；独立风险复核页支持证据、revision 和结论 | superadmin 或有 `product.security-risk.review` 的 reviewer 可处理；租户隔离。R4 不等于已执行账号处罚；observe 对有效 R4 记录并转复核，enforce 拦截，技术未知两种模式均拒绝 |
| 用户风险画像 | `data/security-audit/users.ts` 与业务前端 `security-audit-users.tsx` | 已确认且明确归因当前用户输入才计用户违规；模型输出、混合上下文与未确认检测须分开，审计关联账号不等于处罚依据 |
| Dashboard 异常 | `business/product/dashboard.ts`、`data/repositories/product-dashboard.ts` 与前端 `domains/analytics/failure-events.tsx` | 明细延续时间、租户及来源范围；来源间标识与处置入口按真实关联展示，异常数量不能代替已处理结果 |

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
