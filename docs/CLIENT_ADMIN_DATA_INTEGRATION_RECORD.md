# Client 与 Admin 数据对接：工作记录与现状

日期：2026-11-25。本文记录本次工作的决定、实现、验证和未决事项，是各设计文档之上的总览。需要字段和接口细节时看文末列出的专项文档。代码和文档都还没有提交。

## 2026-11-30 当前数据来源与接入清单

上面的日期及下文第 1–7 节保留当时记录。本节按当前源码和本轮隔离验收更新数据流现状。Business 页面读取的数据同时来自 Client 查询、Business 后台拉取的本地副本，以及 Client 可靠投递的案卷。服务间通信的六条反向接口覆盖案卷和数据接入协议，账号、看板、内容、模型和账务还有各自的查询路径。分库入口按请求选择本地服务或委托 Client，具体见[Business 运行入口](../xyuno-backend/services/xinyuzhou-api/src/runtime/business-admin.ts)和[完整授权目录](SERVICE_COMMUNICATION_AUTHORIZATION_DESIGN.md#4-当前可配置-api-清单)。

剩余五项反向接口的真实生产端接入、事务入口、稳定指标来源、重试和分段验收见[Client → Business 自动接入实施方案](CLIENT_REVERSE_API_INTEGRATION_PLAN.md)。该方案为待开发计划，不改变本节的已完成状态。

### 数据产生、传输与页面用途

表中 `/admin/v1/product/...` 是 Business 管理入口；委托 Client 时映射为 `/internal/v1/business-admin/product/...`。下面的“自动”表示当前运行代码已有调用或调度，还需满足对应 peer、数据库迁移和唯一后台任务配置。

| 数据 | 主要字段或事实 | 产生与触发 | 传输和存储 | Business 用途与当前状态 |
| --- | --- | --- | --- | --- |
| 用户自行注册及身份建立 | 账号 ID、租户、创建时间、邮箱、注册来源、资料及状态 | 用户完成 Client 注册/认证流程后写入 Client 账号数据 | 当前通过 Business 的 AccountDiscovery 分页发现账号，再交 UserSync 拉取详情；注册流程尚未自动 POST `account.summary` | 客户列表、搜索、导出和详情读取 Business 副本。已有自动发现和拉取，注册后发送摘要仍待接入。[注册业务](../xyuno-backend/services/xinyuzhou-api/src/business/auth/email.ts)、[账号发现](../xyuno-backend/services/xinyuzhou-api/src/business/ingest/account-discovery.ts) |
| 管理员创建、修改或停用账号 | 创建结果 ID、资料、状态、账号 revision、SK 管理结果 | 运营从 Business 发出账号命令，由 Client 执行业务写入 | 账号命令成功后 Business 标记待同步并立即尝试读取该账号；批量停用按成功账号排队 | 后台创建后可在客户列表看到新数据，后续同步失败会保留重试任务。与用户自行注册分别触发。[命令后同步](../xyuno-backend/services/xinyuzhou-api/src/runtime/business-admin.ts) |
| 用户摘要 `account.summary` | 账号与租户身份、展示资料、注册和账号状态，字段契约见下表 | 接收方支持新建、资料变化、状态变化和删除通知；当前 Client 尚无自动摘要发送器 | `POST /internal/v1/ingest/entities`，写 Business 的 `business_archive.client_accounts`，接受摘要后排队拉详情 | 客户列表、搜索、导出、本地详情。接收与落库已实现且本轮协议验收通过。[摘要契约](../xyuno-backend/services/xinyuzhou-api/src/shared/ingest.ts)、[摘要存储](../xyuno-backend/services/xinyuzhou-api/src/data/ingest/user-summaries.ts) |
| 账号完整详情与活跃历史 | 当前账号详情、资料和管理字段、累计活跃信息、按日 `days`、分页 `next_day` | AccountDiscovery 发现账号，摘要被接受，运营命令成功，或本地副本超过 24 小时 | Business 每 5 秒运行发现及同步；列表每页最多 100，详情一轮最多 20 个、3 并发，使用 `GET /accounts` 和 `GET /accounts/:id`，按需要继续拉历史页 | 客户列表和详情从 Business 本地副本读取。SK、积分及独立统计面板仍有实时 Client 查询。[运行调度](../xyuno-backend/services/xinyuzhou-api/src/runtime/business-admin.ts)、[读取适配器](../xyuno-backend/services/xinyuzhou-api/src/api/ingest/user-data-reader.ts)、[UserSync](../xyuno-backend/services/xinyuzhou-api/src/business/ingest/user-sync.ts) |
| 用户统计摘要 `account.stats` | `online_ms`、`last_active_at`、`used_data_bytes`，独立必填 `revision` | 接收协议允许按账号发送最新累计统计；当前 Client 尚无自动发送器 | 同一实体接收接口，按统计 revision 更新 Business 副本；统计先到可建只有账号 ID 的行 | 账号列表的累计在线时长、最近活跃及数据量。列表在线人数按本地 `last_active_at` 最近 5 分钟和账号状态计算，并携带统计同步时间。[统计契约](../xyuno-backend/services/xinyuzhou-api/src/shared/ingest.ts)、[本地在线统计](../xyuno-backend/services/xinyuzhou-api/src/data/ingest/user-summaries.ts) |
| 当前看板 DAU、WAU、MAU、新增和留存 | `account_activity_days` 的账号、自然日和活跃毫秒；`accounts.created_at`；次日等回访事实 | Client 用户 `POST /api/v1/account/activity` 记录活跃；注册产生账号创建时间；worker 刷新看板快照 | Business 查询 `/dashboard` 等现有管理接口，Client 从自身业务表和快照计算；用户活跃趋势按账号在窗口内去重 | 数据看板概览及用户增长页已有读取路径。该路径与接收 `users.daily` 的统计表各有实现。[活跃记录](../xyuno-backend/services/xinyuzhou-api/src/business/product/accounts.ts)、[看板查询](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-dashboard.ts)、[快照刷新](../xyuno-backend/services/xinyuzhou-api/src/runtime/dashboard-refresh.ts) |
| 当前在线与运行状态快照 | `logged_in_count`、`guest_count`、`active_sessions`、`voice_playing`、`running_tasks`、采样时间 | Client presence 心跳，90 秒内活跃 presence 和待执行/执行中任务参与采样 | Client 保存 `dashboard_online_snapshots`，看板查询读取采样序列和最近快照 | 在线曲线、在线峰值、实时任务和会话状态。接收协议 `accounts.online` 是另一路分钟指标。[采样 SQL](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-core.ts)、[实时看板](../xyuno-backend/services/xinyuzhou-api/src/business/product/dashboard.ts) |
| 可上报的日指标 `users.daily` | `dau`、`wau`、`mau`、`active_90d`、`new`、`login_users`、`logins` | 约定由 Client 统计发送；当前运行 Client 尚未自动调用指标接口 | `POST /internal/v1/ingest/metrics`，按租户、日、指标版本、节点和 revision 存入 Business 指标表 | 接收和序列查询能力已实现，本轮验证 `dau=1`、`new=1` 落库；现有看板继续查询 Client 的账号活跃日表、账号创建记录和看板快照。[指标契约](../xyuno-backend/services/xinyuzhou-api/src/shared/ingest-metrics.ts)、[指标服务](../xyuno-backend/services/xinyuzhou-api/src/business/ingest/ingest-metrics.ts) |
| 可上报的分钟指标 `accounts.online` | `online`、分钟起点、事实水位、节点、revision、临时/最终状态 | 约定由 Client 定期采样发送；当前尚无自动调用 | 同一指标接收接口，分钟数据保留 7 天，日指标保留 60 天 | 接收与存储已实现，独立于看板在线快照及账号列表最近活跃统计。[指标契约](../xyuno-backend/services/xinyuzhou-api/src/shared/ingest-metrics.ts)、[指标存储](../xyuno-backend/services/xinyuzhou-api/src/data/ingest/ingest-metrics.ts) |
| 内容和用户数据规模 | `structured_bytes`、`asset_bytes`、作品/私人作品/已发布作品数量，素材 ready/pending/deleting 数量及测量完整度 | Client 内容创建、编辑、生成和素材操作形成业务事实 | `/data-statistics/overview`、`/users`、`/trends`、`/accounts/:id/data-statistics` 等管理查询，Client 仓储聚合 | 用户数据统计和账号统计面板使用现有查询，`account.stats.used_data_bytes` 另作为摘要字段可接收。[统计业务](../xyuno-backend/services/xinyuzhou-api/src/business/product/data-statistics.ts)、[统计仓储](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/data-statistics.ts) |
| 功能使用、模型用量与运行错误 | 功能、来源、请求时间、成功/失败、耗时、错误码；模型请求数、输入/输出/总 token | Client 请求和推理执行记录 usage，按功能路径归类 | 看板和 `/model-usage`、`/model-usage/summary` 管理查询读取 Client 事实与聚合 | 功能排行、成功率、延迟、模型用量及用户用量。未并入 `users.daily` 上报类型。[功能归类](../xyuno-backend/services/xinyuzhou-api/src/api/product/usage.ts)、[用量统计业务](../xyuno-backend/services/xinyuzhou-api/src/business/product/data-statistics.ts)、[看板仓储](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-dashboard.ts) |
| 作品、作者、类型榜及推流权重 | 作品热度与热度版本、`works_top`、`authors_top`、`genres_top`、推流权重、权重变更原因与审计 | Client 作品及互动事实参与榜单计算，运营加精/撤销产生权重审计 | `/dashboard` 的 overview/works/push 视图及 `POST /dashboard/push-weights`，由 Client 查询或执行 | 总览排行榜、作品看板和推流管理已有链路，按租户和作品状态筛选。[榜单及权重业务](../xyuno-backend/services/xinyuzhou-api/src/business/product/dashboard.ts) |
| 商品、兑换码、活动与邀请注册 | 商品列表/详情、CDK、活动配置/参与记录、邀请策略/租户策略、注册邀请码及其状态 | Client 商业操作、活动参与和后台配置产生相应记录 | `/catalog`、`/cdk`、`/activities`、`/participations`、`/invite-policy`、`/invite-policy/records`、`/registration-invites` 等现有管理接口 | 商品与活动页面、活动参与审核及邀请注册配置按各自 API 读取和写入。[实际授权路由与方法](../xyuno-backend/services/xinyuzhou-api/src/shared/service-apis.ts)、[运营路由业务](../xyuno-backend/services/xinyuzhou-api/src/business/product/operations-admin.ts) |
| 钱包、账单、收益及提现 | 钱包和账单请求、积分发放记录及回执、收益结算、提现申请和执行状态 | Client 计费和商业事务形成权威记录；Business 发出查询或受控命令 | `/billing`、`/billing/request`、账号积分、`/earnings`、`/withdrawals` 等接口；积分执行与回执有专门内部路径 | 钱包账单、收益提现和积分工单。统计摘要不能替代账本与执行回执。[查询与命令目录](../xyuno-backend/services/xinyuzhou-api/src/shared/service-apis.ts)、[运营业务](../xyuno-backend/services/xinyuzhou-api/src/business/product/operations-admin.ts) |
| 送审、举报、客服等案卷 | `event_id`、`domain`、`case_id`、`attempt_id`、版本、租户、账号、状态、证据和结果 | Client 相关业务变更持久化案卷事件，配置归档后自动发送，未确认事件每 2 秒恢复投递 | `POST /internal/v1/case-events`，Business 接收并按事件确认；提交后确认原事件，冲突和结果未知保留保护 | 审核材料、客服审核和工作流。真实自动发送链路已存在，本轮实际客服建单到 Business 接收与回执验证通过。[发送运行器](../xyuno-backend/services/xinyuzhou-api/src/runtime/case-delivery.ts)、[发送协议](../xyuno-backend/services/xinyuzhou-api/src/infrastructure/case-delivery/http.ts)、[案卷 DTO](../xyuno-backend/services/xinyuzhou-api/src/shared/case-archive.ts) |
| 同步配置、送达水位与结果查询 | `stats_interval_minutes`、`batch_items`；`acked_through_seq`、`pending`、`blocked`、最老积压时间；工单结果确认 | Business 已提供协议；当前 Client 尚无这三类自动调用 | `GET /ingest/settings`、`POST /ingest/checkpoints`、`GET /case-results/:domain/:case_id`，均位于 `/internal/v1` | 数据接入页面使用水位显示正常、滞后、阻塞或无响应；审核结果查询用于主动核实。已完成接收端协议验收，自动发送/读取调度仍待接入。[接入注册](../xyuno-backend/services/xinyuzhou-api/src/runtime/business-admin.ts)、[水位与状态](../xyuno-backend/services/xinyuzhou-api/src/business/ingest/ingest-metrics.ts) |

### 用户摘要的身份、必填字段与可选字段

`account.summary` 每条以 `entity_id` 标识账号。正常写入的 `data.tenant_id`、`data.status`、`data.created_at` 必须存在且有效；`deleted=true` 可仅携带账号 ID 表达删除。`revision` 可选，有版本时用于识别重复和旧消息。可选字段包括 `upstream_user_id`、`display_name`、`registration_source`、`xiaohongshu_id`、`suspension_reason`、`email`、`phone`、`last_login_at`、`is_beta`、`account_revision`。出现的可选字段更新原值，`null` 清空，缺省字段保留原值。`account.stats` 的 `revision` 必填，三个统计字段均可选，`null` 表示未知。[实体字段校验](../xyuno-backend/services/xinyuzhou-api/src/shared/ingest.ts)

当前账号进入 Business 的自动过程是 AccountDiscovery 从 Client 管理列表发现账号，再由 UserSync 拉详情。摘要 POST 接收已具备，但用户注册、登录或修改资料后自动发送摘要仍需在 Client 接上事件生产与投递。管理员创建账号后会触发 Business 的即时拉取，因此两种创建来源在页面上最终都能形成副本，触发过程不同。[账号发现](../xyuno-backend/services/xinyuzhou-api/src/business/ingest/account-discovery.ts)、[同步调度与命令钩子](../xyuno-backend/services/xinyuzhou-api/src/runtime/business-admin.ts)

### DAU、在线和节点汇总口径

当前用户看板的 DAU/WAU/MAU 查询 Client 账号活跃日表，要求 `active_ms > 0`，按相应窗口内账号去重，时间窗口按上海自然日划分。总览的 `kpis.dau` 统计所选时间区间活动账号的并集，七日 KPI 的逐日 DAU 则计活动日记录数，该 SQL 没有额外限定 `active_ms > 0`。这三个输出应分别按上述口径展示和核对。`users.daily` 接收端保存的是各节点提供的数值，同节点以新 revision 覆盖旧值，跨节点读取时相加，任一节点值为 `null` 时合计未知。跨节点相加不提供用户身份级去重，共享数据库计算的全量 DAU 若由多节点重复上报会重复累计，应由唯一发送者上报。[看板活跃查询](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-dashboard.ts)、[节点指标合并](../xyuno-backend/services/xinyuzhou-api/src/data/ingest/ingest-metrics.ts)

在线数据也有明确的三个来源。看板以 presence 和任务采样生成快照，账号列表根据已同步 `last_active_at` 统计最近 5 分钟内的有效账号，`accounts.online` 则接受节点提供的分钟数值。三者的时间窗口、事实来源和刷新时点各异，展示与验收时应同时记录采样或同步时间。[看板采样](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-core.ts)、[账号列表在线计算](../xyuno-backend/services/xinyuzhou-api/src/data/ingest/user-summaries.ts)、[分钟指标契约](../xyuno-backend/services/xinyuzhou-api/src/shared/ingest-metrics.ts)

### 本轮验证与待接入项

2026-11-30 隔离验收已覆盖 Client 实际创建客服工单后自动发送案卷，Business 接收并确认原事件。其余五条反向接口验证了运行中的 Business 协议，其中注入 `account.summary` 和 `account.stats` 后从管理账号详情读回，`users.daily` 的 `dau=1`、`new=1` 和 checkpoint 已落库。该验证覆盖接收与查询行为；运行 Client 的摘要发送、统计发送、同步设置读取、水位上报和审核结果主动查询仍需补自动调用。当前六条反向接口及完整双向目录见[授权清单](SERVICE_COMMUNICATION_AUTHORIZATION_DESIGN.md#411-client--business-的六项授权)。

## 1. 现状一览

| 方面 | 状态 |
|---|---|
| Client 接入配置（添加 Client 服务、证书、测试与启用） | 已有，逻辑没有变化 |
| 通信节点进入业务路径 | 节点能力已完成并测试；本地开发脚本仍是两端直连，没有经过节点 |
| 多台 Client 服务器共享一个数据库（高可用） | 按此前提调整完成；Client 侧多实例的前置条件未验证 |
| 用户摘要与统计接收、存储、本地列表 | Admin 侧已实现；Client 侧还没有发送；本轮的改动没有运行测试 |
| 用户完整数据后台同步、本地读取 | Admin 侧已实现并测试；Client 专用接口未做，暂用现有账号详情接口 |
| 工单轮流分配 | 已实现并测试 |
| 客服工单自动建单 | 代码里已经有，无需改动 |
| 登录记录、API 调用记录、日指标、工作台卡片 | 只有设计，没有实现 |
| 与另一会话设计的差异 | 已按你的确认对齐，见第 7 节 |

## 2. 决定的演变

| 阶段 | 用户的决定或确认 |
|---|---|
| 范围 | 检查系统配置；梳理 Client 与 Admin 之间的鉴权、业务数据通信；给出完整设计 |
| 登录示例 | 登录成功与会话同事务记录；不采集 IP（都在内网）；记录保留 60 天；账号状态导致的登录拒绝要逐条记录；用 SK 直接调用 API 的请求由 Admin 接收并存储 |
| 工单分配 | 多名审核员时按顺序轮流分配，不设上限；不做暂停接单、停用退回、优先级、超时；Business 可以新增后台任务；客服工单提交即建单 |
| 多 Client | 先确认为"每套 Client 一个独立数据库"，据此做了按节点路由 |
| 租户 | 核实：租户是 AI 资源平台的经销商，全局唯一，不属于某一套 Client |
| 变更一 | 只有一个 Client 数据库，多台 Client 服务器共享它，用于高可用。按节点路由的实现全部撤销 |
| 变更二 | 用户登录鉴权在 Client 完成，Admin 拿到用户摘要；用户字段不强制要求（原话："不做强制要求，必填，左右字段都可以为空"，含义见第 7 节第 1 条） |
| 变更三 | 每新建一个用户，Client 就 POST 一次给 Admin；Admin 本地搜索；深度搜索预留 |
| 变更四 | 用户数据本地读取；后台用 Client 的单用户全部数据接口同步；每次查看都不主动访问 Client |

## 3. 已实现的内容

### 3.1 通信节点（`xyuno-backend/services/communication-node/transport.mjs`）

- 接收节点删除请求自带的 `X-Xyuno-Peer-Node`，按已验证的加密连接写入发送方节点 ID，只用于审计。
- Client → Business 方向的白名单增加 `POST /internal/v1/ingest/entities`，其余内部路径仍然关闭。
- 多台 Client 之间恢复轮询，任意一台都能处理。中间做过的"必须指定目标节点"已撤销。

### 3.2 工单轮流分配

- 流程草稿新增 `assignment`（`round_robin` 或 `claim`），新建的多审核员流程默认轮流分配；已发布的旧版本仍是候选人领取，只有一名审核员的流程不变。
- 候选人按 ID 排序围成一圈，每个流程记一个游标；流程改版后从原位置继续，转派不影响顺序。
- 在建单触发器里完成分配，同租户并发进入时不会重复分配；发布流程时，等待配置的工单按提交时间轮流分配。
- 迁移 `0007-round-robin-assignment.sql`。管理端流程编辑器增加分配方式，发布确认和摘要显示分配方式，工单时间线显示"系统轮流分配给某某"，演示数据同步。

### 3.3 用户摘要接收（Client → Admin）

接口：`POST /internal/v1/ingest/entities`，经通信节点，使用案卷内部监听的现有凭据；`?dry_run=1` 只校验不入库。

- 请求 `{ "items": [...] }`，每批 1 至 500 条，正文不超过 1 MiB。
- `account.summary`：必填 `entity_id`（账号 ID）和 `data` 里的 `tenant_id`、`status`、`created_at`（注册时间），每次发送都要带；删除账号（`deleted: true`）时只需要账号 ID。
- 可选字段：`upstream_user_id`、`display_name`、`registration_source`、`xiaohongshu_id`、`is_beta`、`suspension_reason`、`account_revision`、`email`、`phone`、`last_login_at`。其他字段被拒绝，不接收头像和简介。
- `account.stats`：必填 `entity_id` 和 `revision`；`data` 里 `online_ms`、`last_active_at`、`used_data_bytes` 都可选，`null` 表示未知，不当作 0。按自己的版本覆盖，统计先到时会建一行只有账号 ID 的记录，不触发后台同步。
- 合并规则：出现的可选字段覆盖旧值（`null` 清空），没出现的保持不变；必填字段不能为空。
- 版本：`revision` 可选；相同版本为重复，更旧的忽略，没有版本号则直接应用。`deleted: true` 清空该账号的摘要和完整数据，之后只有更新的版本才能让它复活。
- 响应逐条返回 `accepted`／`duplicate`／`stale`／`rejected`（带原因和字段名），一条出错不影响同批其他条。

### 3.4 本地读取与后台同步

- **读取：** Business 本地提供与原来一致的 `GET /admin/v1/product/accounts`（列表：状态、内测、注册来源、缺小红书号、关键词筛选，七种排序，空值始终在最后，页码或游标分页，总数，在线人数）、`/accounts/export`（上限 10 万条）和 `/accounts/:id`（本地完整数据）；另有 `GET /admin/v1/product/user-summaries`（同样的筛选、排序、分页，字段用摘要命名）及其 `/export`、`/:id`。超级管理员看全部，租户管理员只看自己租户，没有租户的用户只有超级管理员能看。`mode=deep` 预留，现在返回 422。账号的写操作（编辑、停用、重置 SK、创建、批量停用）仍然转发 Client。
- **同步：** Business 里每 5 秒一轮，一轮最多读 20 个账号、3 个并发，以 `system:user-sync` 身份调用 Client。
- **触发：** 摘要被接受；运营对单个账号的写操作成功（立即读取一次该账号，让随后的页面加载就是新数据）；批量停用中成功的账号逐个标记待同步；本地副本超过 24 小时没更新。摘要触发的读取同一账号 30 秒内最多一次。
- **失败处理：** 退避从 30 秒起翻倍、最长 1 小时；Client 不可达时本轮剩余账号不再读；账号不存在不重试并保留上次数据；读取期间又来的新请求保持待同步。
- **补全：** 同步成功后，只用完整数据补全摘要里为空的字段，不覆盖 Client 推送来的值。
- 迁移 `0008-client-accounts.sql`、`0009-client-account-data.sql`、`0010-drop-case-client-nodes.sql`（删除不再使用的表）、`0011-client-account-fields.sql`（列表字段与统计列），表 `business_archive.client_accounts`。

主要代码：`src/shared/ingest.ts`、`src/business/ingest/`（`user-summaries.ts`、`user-sync.ts`）、`src/data/ingest/user-summaries.ts`、`src/api/ingest/`（`user-summaries.ts`、`user-data-reader.ts`），在 `src/runtime/business-admin.ts` 挂载。

### 3.5 管理端

- "账号"页只有**客户**和**管理员**两个标签，没有"实时账号"。客户列表、导出、详情抽屉原样使用，只是数据来自本地接口，停用、编辑、创建、批量停用等操作也原样可用。
- 带 `record` 参数的旧链接（例如统计页跳转）打开客户列表中的该账号。
- 详情里的 SK、积分、数据统计面板在打开时仍然读取 Client，因为它们不在本地副本里。
- 这一轮没有改动前端业务代码；之前加的本地列表页和演示数据已经删除。

## 4. 给 Client 团队的对接要求

1. **发送用户摘要**：新用户创建后、登录、资料或状态变化、账号注销时，向 Admin 内部监听 POST，格式见 3.3。投递应放在 worker 或有唯一发送者的位置，避免多台服务器乱序确认。
2. **提供单用户全部数据接口**：目前 Admin 调用现有的 `GET /admin/v1/product/accounts/:id`（经内部路径 `/internal/v1/business-admin/product/accounts/{id}`），以超级管理员委托身份 `system:user-sync` 访问。要求：返回的 `id` 必须和请求一致，否则 Admin 拒绝；账号不存在返回 404。专用接口做好后，Admin 只需改 `api/ingest/user-data-reader.ts` 里的 `userDataPath`。
3. **多实例前置条件**：后端约定要求多实例上线前，完成会话吊销、任务取消通知、后台任务归属和连接数预算的设计和验证。其中会话撤销在多台服务器之间是否即时生效，尚未验证。
4. **后台任务唯一**：在线人数采样、看板刷新、日指标要放在 worker 角色里，同一个库只启动一个 worker。
5. **计数要带节点 ID**：各服务器内存里的分钟计数、请求缓冲，上报时必须带节点 ID，由 Admin 相加，不能按版本覆盖。
6. **查询审核结果（可选，2026-11-25 新增）**：审核决定仍由 Admin 通过工单命令推送给 Client，流程不变。Client 需要主动核对时（例如推送超时），可以经通信节点调用 `GET /internal/v1/case-results/{domain}/{case_id}`，可选 `?attempt_id=` 指定轮次，不带时返回最新一轮。鉴权与案卷事件相同。
   - `domain`：`review`、`creator`、`report`、`support`、`credit_grant`。
   - 返回 `data`：`domain`、`case_id`、`attempt_id`、`case_status`、`submitted_at`、`work_order`（尚未建单时为 `null`；否则含 `id`、`state`、`conclusion`、`action`、`reason`、`decided_at`）、`result_confirmed`。
   - 只有 `result_confirmed=true`（工单已完成且有结论）才代表结果已在 Client 生效；`unknown`、`failed`、`executing` 时即使有结论也不能当作最终结果展示。
   - 不返回审核人身份。案卷不存在 404 `case_not_found`，类型无效 400 `invalid_domain`。通信节点只放行该路径的 GET。
7. **读取同步设置（2026-11-26 新增，Admin 侧已实现）**：Client worker 启动时和之后每 60 秒调用 `GET /internal/v1/ingest/settings`，鉴权与案卷事件相同，返回 `{ revision, stats_interval_minutes, batch_items }`。读取失败沿用上次成功的值，从未成功时用默认 15 分钟。运营在 Business 管理端“系统配置 → 数据接入”修改间隔（仅超级管理员，1–1440 分钟，带 revision 防并发覆盖，每次修改记入 `ingest_settings_revisions`），对应管理接口 `GET`／`PATCH /admin/v1/product/data-access/settings`。迁移 `0013-ingest-settings.sql`。
8. **上报指标与水位（2026-11-26 新增，Admin 侧已实现）**：`POST /internal/v1/ingest/metrics` 与 `POST /internal/v1/ingest/checkpoints`，格式见[数据存储及 API 规格](CLIENT_ADMIN_DATA_API_SPEC.md) §4.3、§4.4，每批 1–500 条，逐条返回 `accepted`／`duplicate`／`stale`／`rejected`，`?dry_run=1` 只校验。
   - 只接收登记过的指标类型和键（`shared/ingest-metrics.ts`）：`users.daily`（日粒度，键 `dau`、`wau`、`mau`、`active_90d`、`new`、`login_users`、`logins`）、`accounts.online`（分钟粒度，键 `online`）。其他类型或键按 `unknown_metric` 拒绝。
   - 合并方式（2026-11-26 先做简单累积，后续再讨论）：每个节点的上报按节点分别保存，同一节点按 `revision` 只保留最新一份，读取时把各节点的值相加；任一份为 `null` 时合计为未知。由共享库计算的指标应只由一个 worker 上报，否则会重复累加。节点 ID 取自通信节点写入的 `x-xyuno-peer-node`，请求体里不能指定；本地直连时记为 `local`。
   - 保留：日粒度 60 天，分钟粒度 7 天，Business 每小时清理一次。
   - 水位只前进，旧的上报不会回退 `acked_through_seq`。“系统配置 → 数据接入”页显示各数据流状态：正常、滞后（积压超过 5 分钟）、阻塞（有阻塞记录）、无响应（3 分钟未上报），管理接口 `GET /admin/v1/product/data-access/status`（仅超级管理员）。
   - 迁移 `0014-ingest-metrics.sql`（`metric_values`、`ingest_checkpoints`）。通信节点只放行这两个路径的 POST。

## 5. 部署与启用

1. 升级通信节点到新版本，否则摘要被节点拒绝。
2. 执行 Business 迁移，会应用到 `0009`。
3. Business 配置 Client 地址（`ADMIN_CLIENT_ORIGIN`）指向本机出站节点，后台同步才会运行。
4. Client 配置 `CASE_ARCHIVE_BUSINESS_ORIGIN` 指向本机出站节点，并使用与 Business 一致的凭据。
5. "服务间通信"里两个方向的状态都为"已启用"。

本地开发脚本 `scripts/run-business-admin.sh` 仍是直连，需要经过节点时要单独配置。

## 6. 验证结果

| 范围 | 结果 |
|---|---|
| 用户摘要与同步（`tests/split/user-summaries.test.ts`） | 13 项通过：合并、重复与旧版本、逐条拒绝、dry run、删除与复活、租户范围、特殊字符匹配、翻页、12 个并发取最高版本、HTTP 鉴权、同步去抖、读取期间新请求、失败退避、账号不存在、过期重排队、并行认领不重叠、Client 读取层 |
| 轮流分配（`workflow-round-robin.test.ts`） | 3 项通过，含 30 张并发各 10 张 |
| 通信节点 | `wire.test.mjs`、`dynamic-profile.test.mjs` 2 项通过 |
| 真实加密链路全流程（`full-stack.test.mjs`） | 通过，但最近一次是在新增白名单路径之前运行的，之后没有重跑 |
| 前端 | 上一轮 217 项通过；本轮只做了类型检查，没有重跑测试 |
| 后端完整回归 | 与改动前一致：原有的 4 个失败（`case-archive`、`case-command-recovery`、`case-extra-endpoints`、`website-sk-lifecycle`）和 3 个需要先装发布包的用例不变 |

**本轮（对齐规格第 2 版）的改动只做了类型检查，没有运行任何测试。** 后端 `tests/split/user-summaries.test.ts` 已按新行为改写并新增了必填项、统计、列表筛选排序分页导出的用例，但没有运行过；前端删除了本地列表页和它的测试，把账号页恢复为原来的客户列表。没有对真实 Client 联调，也没有执行生产部署。

## 7. 与另一会话规格的对齐（2026-11-25 第二轮）

你的确认：

1. 用户摘要要做必填项校验，其他字段可以为空。
2. 用户在 Client 注册后，Client 把摘要 POST 给 Admin，Admin 存一部分，之后由后台任务轮询补全。
3. 不需要"实时账号"。

另一会话的规格 [数据存储及 API 规格](CLIENT_ADMIN_DATA_API_SPEC.md)（第 2 版）以我的实现为基线，方向一致。差异和处理：

| 项 | 规格第 2 版 | 本轮处理 |
|---|---|---|
| 必填字段 | K1 写的是只有账号 ID 必填 | 按你的确认改为：账号 ID、租户、状态、注册时间必填，删除账号时只需要账号 ID；规格 K1 已过时 |
| 摘要字段 | 增加小红书号、内测、停用原因、账号版本、邮箱、手机号 | 已加入，邮箱和手机号为可选 |
| 统计 | `account.stats` 单独的实体，按自己的版本覆盖，不触发后台同步 | 接收端已实现；Client 侧还没推送 |
| 账号列表 | 扩展 `user-summaries`，前端重写表格 | 另一种做法：Business 本地提供与原来完全一致的 `GET /accounts`、`/accounts/export`、`/accounts/:id`，现有账号页的筛选、排序、页码、导出、停用、编辑、创建、批量停用原样可用，不重写前端；`user-summaries` 接口也同步扩展 |
| 实时账号页签 | 去掉 | 已去掉，前端只剩"客户"和"管理员" |
| 迁移 | 0010 删除 `case_client_nodes`，0011 增加列 | 已做 |
| 运营命令后同步 | 标记待同步，批量停用补充 | 单个账号命令成功后立即读取一次该账号，批量停用逐项标记待同步 |

补全规则也按规格调整：后台同步只填摘要里为空的列，不覆盖 Client 推送来的值。

## 8. 未完成

- Client 侧发送摘要、专用的单用户接口。
- 规格 S3、S7：同步间隔设置（`ingest_settings`、`GET /internal/v1/ingest/settings`、数据接入配置页）、水位上报、`ingest/metrics`、`metric_values`、工作台卡片。节点白名单也还没加这三个路径。
- 登录事件、登录拒绝、登出、会话撤销、API 请求记录、60 天分区清理。
- Client 侧（规格 S6）：摘要和统计的推送、标脏调用点、worker 投递。
- 一次性导入历史用户：现在已有账号要等有新的摘要或写操作才会同步。
- 深度搜索（`mode=deep`）。
- 账号详情里的 SK、积分、数据统计面板仍然在打开时读取 Client，因为它们是操作和用量数据，不在本地副本里。
- Client 多实例的前置条件验证。

## 9. 文档与提交状态

- `.gitignore` 里 `**/docs/` 忽略了整个文档目录，所以这些设计文档不会随提交推送到 GitHub 或 GitLab。如果需要版本管理，要调整忽略规则或另行处理。
- 工作区有 145 个未提交文件，混有此前就存在的 Client 接入等改动。按"一个功能一个提交"提交前，需要先决定如何拆分。

## 10. 文档地图

| 文档 | 状态 |
|---|---|
| [Client 数据接入设计](CLIENT_DATA_ACCESS_DESIGN.md)、[接入 API 设计](CLIENT_INGEST_API_DESIGN.md) | 来源、按 Client 路由、租户允许范围、跨来源去重等部分已不适用；登录与 API 调用数据流的设计仍可参考 |
| [一期架构](CLIENT_ADMIN_PHASE1_ARCHITECTURE.md) | §13 是共享数据库后的现状，§12.1 已撤销；其中迁移编号需按本文第 3 节更正 |
| [工单分配设计](WORK_ORDER_ASSIGNMENT_DESIGN.md) | 有效；迁移编号按本文更正为 0007 |
| [共享数据库方案](CLIENT_SHARED_DATABASE_DESIGN.md)、[数据存储及 API 规格](CLIENT_ADMIN_DATA_API_SPEC.md) | 另一会话所写，与本文第 7 节有差异，待决定 |
| [上报 SDK 方案](CLIENT_REPORTING_SDK_DESIGN.md) | 已被共享数据库方案替代 |
| [通信配置规格](SERVICE_COMMUNICATION_CONFIGURATION_SPEC.md)、[架构](SERVICE_COMMUNICATION_CONFIGURATION_ARCHITECTURE.md) | 接入流程不变，仍然有效 |
