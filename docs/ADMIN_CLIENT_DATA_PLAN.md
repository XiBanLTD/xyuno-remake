# Admin 与 Client 数据通信及监控计划

2026-11-23，技术方案待评审。本文中的 Client 指运行用户业务的 `client-server`，Business 指 `business-admin-server`。用户浏览器和生成服务分别是行为事件与生成材料的生产方。

## 交付顺序和职责

| 阶段 | 产物 | 权威来源与使用者 |
|---|---|---|
| 一，先评审 | Admin ↔ Client 通信契约、待补字段、隔离双库验收 | Client 保存用户业务事实和执行结果，Business 保存案卷、审核过程和决定。管理端通过受权接口读取 |
| 二 | 应用指标与 Exporter 抓取清单 | 各实例提供 HTTP、内部 RPC、WS、流、供应商和 Worker 指标；主机、数据库、入口探测由对应 Exporter 提供。Prometheus 保存聚合时序 |
| 三 | 告警规则、值班路由及恢复通知 | Prometheus 判断持续异常，Alertmanager 按环境、服务、级别分组与分发。运营审核提醒继续由业务处理 |

阶段一先复用已有接口、归档事件和工单回执。既有库归属、历史迁移和流程版本分别见[拆库计划](CLIENT_BUSINESS_DATABASE_SPLIT_PLAN.md)、[案卷切换说明](../xyuno-backend/docs/CASE_ARCHIVE_CUTOVER.md)和[工单方案](WORK_ORDER_WORKFLOW_PLAN.md)。本文按当前工作区源码核对，生产部署及历史投递水位需在相应环境另验。

## 一、已有通信契约

下表管理路径以 `/admin/v1/product` 为前缀。除特别说明，管理员浏览器调用 Business，内网请求由服务端发起。

| 用途、触发时机 | 请求方向与实际接口 | 返回、落库与时效 |
|---|---|---|
| 打开 Dashboard 或切换过滤条件 | Business → Client，`GET /dashboard?view=overview\|realtime\|features\|works\|users\|push` 经 `/internal/v1/business-admin/product/dashboard` 转发 | Client 按授权范围计算，保留期间、筛选和分页。前五视图读快照，已有 `refreshed_at`、`refresh_interval_minutes`；push 读当前值，`POST /dashboard/push-weights` 是独立的运营写入 |
| 查看用户、内容、模型用量和账本 | Business → Client，`GET /accounts/:id`、`/accounts/:id/data-statistics`、`/data-statistics/{overview,users,trends}`、`/model-usage`、`/model-usage/summary` 等经同一管理转发 | Client 按用户和日期查询权威事实，分页明细和全量汇总分别取数。已知 Token、部分覆盖和未知沿用[用量设计](USER_DATA_STATISTICS_DESIGN.md) |
| 用户提交、撤回、重新提审，或执行结果变化 | Client → Business，`POST /internal/v1/case-events` | Client 在业务事务内写 outbox；Business 持久接收后确认 event_id。事件包含 domain、case_id、attempt_id、version、tenant_id、account_id、status、submitted_at、recorded_at、evidence、outcome；operation 可关联具体命令。归档域有 review、creator、report、participation、withdrawal、support，生成审核使用 review 域 |
| 打开案卷与材料 | Business 本地读提交时 evidence，按需 Business → Client，`POST /internal/v1/case-display`，请求为 domain、ids | 按管理员范围补当前账号信息。review 可取该案卷允许的素材 ID、尺寸及短时签名；缺图显示不可用。客服附件通过 `GET /tickets/:id/assets/:assetId` 授权获取。历史材料与当前资料分栏 |
| 管理员处理工单及核实结果 | 浏览器 → Business，`POST /work-orders/:id/decide`、`POST /work-orders/:id/reconcile`；Business 以保存的命令调用 Client，对作品审核使用 `/internal/v1/publication-reviews/:id/decision`，其余按域映射至对应管理命令 | Business 先记决定意图；Client 校验轮次、版本、权限并执行。正常响应、原命令结果查询及后续归档事件共同用于确认。未确认保持待核实 |
| 查询审核与运营队列 | Business 本地 `GET /work-orders/summary` 取我的／团队审核待办；`GET /overview` 转给 Client 取客服、参与、提现和结算等业务队列 | 各队列按自己的业务单位计数。客服详情沿用标记已读语义，单独处理缓存及重放 |

管理 RPC 的入站服务凭据与操作者授权分别校验。Business 根据真实管理会话委托管理员 ID、角色、租户和限定授权；Client 按委托范围检查资源。浏览器提供的租户筛选只能收窄范围。管理命令与反向案卷投递使用各自的服务凭据。公开入口、内网监听与配置见[管理转发](../xyuno-backend/services/xinyuzhou-api/src/api/review-http.ts)、[案卷接收](../xyuno-backend/services/xinyuzhou-api/src/api/cases/archive-listener.ts)、[材料读取](../xyuno-backend/services/xinyuzhou-api/src/api/cases/enrichment.ts)和[工单命令](../xyuno-backend/services/xinyuzhou-api/src/api/cases/workflows.ts)。

同步查询保留现有筛选、排序、分页游标、HTTP 状态和业务错误码，版本冲突与限流继续传递当前 revision 和重试提示。跨服务动作先提交本地意图或 outbox，再发 HTTP，请求等待期间释放本地事务。客服详情 GET 会更新已读状态，按其业务语义处理，避免纯读缓存跳过更新。看板沿用现有 `refreshed_at` 和 `refresh_interval_minutes`；采样时间（例如 `sampled_at`）和陈旧标志是建议新增字段，先用现有管理端和旧响应验证兼容，再扩展返回契约。

### Dashboard 六个视图向 Client 取哪些数据

六个视图复用 `GET /admin/v1/product/dashboard`。Business 转发管理员的授权范围、视图和筛选条件，Client 在自己的库内聚合后返回结果。租户管理员只能查本租户，超级管理员可选择一个租户或全局。`range` 支持 `24h`、`7d`、`30d`、`90d` 和 `custom`，自定义范围用 `from`、`to` 指定起止时刻。用户活跃日和留存队列按上海自然日统计，窗口起止时间使用 ISO 时间。功能趋势等部分 SQL 按数据库会话时区分桶，跨日对账要核对会话时区。[原版接口](../../xyuno/services/xinyuzhou-api/backend/product/dashboard.mjs) · [当前视图与权限](../xyuno-backend/services/xinyuzhou-api/src/business/product/dashboard.ts) · [聚合查询](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-dashboard.ts)

| `view` | Admin 读取的 Client 字段 | Client 的数据来源与含义 |
|---|---|---|
| `overview` 总览 | `period`、`kpis`、`kpi_samples`、`online_series`、`duration_buckets`、`feature_top`、`works_top`、`authors_top`、`genres_top`、`funnel`、`alerts`，定时快照另含 `previous_period` | 账号注册与活跃、在线采样、功能使用事件、发布作品与互动。成功率分母是已记录的产品功能调用数；`alerts` 是业务失败原因摘要。作者榜和分类榜是新版扩展。 |
| `realtime` 实时 | `online` 和 `series` 每个有效样本含 `captured_at`、`logged_in_count`、`guest_count`、`active_sessions`、`running_tasks`、`voice_playing`。另有 `task_status`、`latency`、`errors` | 登录和游客心跳、生成任务及账号归属、功能事件。`running_tasks` 合计待处理及运行中任务；`latency` 提供各功能平均与 P95 耗时。采样点、聚合刷新时间和管理员打开页面的时间各有含义。 |
| `features` 功能 | `features` 含 `calls`、`users`、`successes`、`failures`、`cancelled`、`average_ms`、`success_rate`、`failure_reasons`，另有 `trends` 和 `heatmap` | 使用已映射的功能事件，按功能、结果、时间桶和小时聚合。 |
| `users` 用户 | `dau`、`wau`、`mau` 时间序列，`wau_latest`、`mau_latest`、`stickiness`、`sources`、`cohorts`、`segments` | 注册账号、注册来源、每日活跃、累计在线时长。留存队列提供注册人数和 D1／3／7／14／30，观察窗口未满的留存率为 `null`。 |
| `works` 作品 | `works[]` 含作品 ID、名称、类型、发布时间、`read_count`、`conversation_turns`、`likes`、`collections`、`heat`、`multiplier`、`interaction_sources`、`trend_7d` 和 `weight_audits` | 发布作品、对话消息、点赞、收藏、功能事件和推流权重。对话轮次按所选期间，点赞和收藏是累计值；当前热度榜在最多 500 个候选作品上计算。 |
| `push` 推流 | `works[]` 含有效倍率和 `weight_expires_at`，`push_page`、`push_page_size`、`push_total`、`push_has_more`、`can_write`、`audits` | 复用作品指标，并读取当前生效的权重、到期时间与调整记录。Client 返回排序后的当前页。 |

**本轮实施范围为租户与时效。** Admin 需要 Client 区分授权租户与全局汇总，按任务账号归属统计，即使租户当时无人在线也要计入其任务；无归属游客只纳入全局。时效上需要分别说明在线样本的采集时刻、报表刷新时刻和各自的新鲜度，区分实测为零、没有可信样本和已有样本过期。管理员查看历史自定义期间时，在线样本也应遵守所选范围。

**后续采集缺口。** 发现流真实曝光、推荐位点击归因和播放器播放／暂停／结束，需要用户浏览器产生事件并交给 Client。现有 `read_count` 只提供阅读数，旧推流页的点击率和对话转化仍是占位；游客心跳中的 `voice_playing` 固定为 `false`。`cards_top` 也要先定义卡片范围和排序口径。以上指标与 DAU、平均时长及榜单统计规则另批处理。[旧推流页](../../xyuno/webapp2/src/components/admin/AdminDashboard.vue) · [用户端心跳](../xyuno-client/legacy/src/services/account-activity.ts)

### A1 实施记录（2026-11-23）

Client 每 60 秒按同一采样时刻写各租户与全局数据。`pending`／`running` 任务按任务账号的租户计入，即使该租户无人在线也能查到任务。全局包含无租户游客，排除演示租户。对旧数据保留可核验的在线数，旧租户及全局任务数返回 `null`。同一时刻有多条无归属记录或能确认含演示租户活动的旧全局采样会被排除。含旧在线结构的 `overview`、`realtime` 缓存在读取时重建。

| Admin 读到的时效字段 | 本轮实际契约 |
|---|---|
| `online`、`previous_online`、`sampled_at` | `realtime` 每次读取所选范围内最新与前一个可信样本。`sampled_at` 是该次最新采样的 ISO 时间。无样本时为 `null`，`online` 各数值也为 `null`；没有上一条时 `previous_online` 为 `null`。采样实际为零返回 `0`。 |
| `sample_status` | `fresh`／`stale`／`missing`。样本距现在与选区终点中较早者超过 120 秒即为 `stale`，保留上次读数。历史查询只取本选区内的样本。 |
| `refreshed_at`、`refresh_interval_minutes`、`snapshot_stale` | 前五个定时视图独立说明报表刷新时刻、配置间隔和是否已过期。`realtime.series` 与任务分布、功能时延等仍来自报表快照。实时页每 60 秒重读在线卡片，曲线标明是报表快照内的近 60 分钟。`push` 保持即时读取。 |

隔离验收通过。真实 Business → Client 双库 HTTP 专项 1/1，覆盖两租户与全局任务及游客计数、403 越权、旧缓存、陈旧与空样本、自定义窗口。双库并发用例 1/1，含 18 个并发 GET。产品核心、Dashboard 与快照专项 3/3；前端指标展示用例 4/4，后端类型检查及前端生产构建通过。[采样与租户 SQL](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-core.ts) · [实时读取](../xyuno-backend/services/xinyuzhou-api/src/business/product/dashboard-snapshots.ts) · [双库专项](../xyuno-backend/services/xinyuzhou-api/tests/split/dashboard-presence.integration.mjs)

## 二、首批评审与实施任务

先评审 **A：Dashboard 双租户读数** 和 **B：一轮作品审核**。两条链路覆盖同步查询、主动投递、授权补读及写入结果核实，后续按缺口增量扩展。以下扩展字段和行为均为建议。

| 工作项 | 复用的事实与当前缺口 | 变更与通过条件 |
|---|---|---|
| A1 看板租户与时效 | 在线按最近 90 秒心跳认定，约每分钟采样。realtime 又读默认 15 分钟周期的快照；Worker 延迟时已有快照继续返回。`runningTasks()` 全库计数可进入租户样本，未归属游客与全局样本也需区分 | Client 按任务账号归属统计，覆盖有任务而无在线用户的租户。建议 realtime 热点数字读取最新授权采样，趋势继续使用快照；返回或展示采样时间、快照更新时间及过期状态。双租户相同时间、不同任务数，核对租户与全局值；停 Worker 验证陈旧与无样本展示 |
| A2 看板业务口径 | `api_success_rate` 来源于已映射产品功能事件，零样本另有 `kpi_samples`；区间去重、累计时长、候选 500 个作品的混合热度与名称可能不符 | 先记录每项的分子、分母、范围、时间窗、时区、更新时间。零样本显示「暂无数据」，已记录功能成功率与实际 HTTP 成功率分别命名。对账跨日与超过 500 件作品的样例，再评审排行、DAU、时长及卡片榜是否改口径 |
| B 正式送审到回执 | 作品提交快照、轮次、归档与工单均有链路；目前 React 演示端提交／撤回只改浏览器本地状态 | 首批用正式用户接口建立测试案卷。核对源版本、素材、轮次和 Client 实际生效对象。待用户端迁移恢复时接同一正式入口，演示数据继续单列 |
| C 生成材料来源 | Client 已收 `POST /internal/v1/generation-assets`、`POST /internal/v1/generation-reviews`；本仓尚缺日常生成生产方向该接口自动提交的证据 | 确定实际生产服务、需送审的业务动作和触发时刻。由该服务持独立租户凭据，生成图先私有暂存，再发 tenant_id、account_id、source_id、source_version 及可选输入／生成文字和素材 ID。相同来源版本同材料重送返回原记录，改变材料冲突，跨租户提交拒绝 |
| D 举报和活动审核证据 | 举报已有目标与原因、按对象类型保存有限现场；活动有报名说明，缺当时规则。历史材料受原数据保留限制 | 建议 Client 提报时冻结本案所需的目标版本、可见原图引用和最小上下文；需要举报人截图时由浏览器主动上传。活动报名时附规则版本及当时规则摘要，仅作审核证据，发奖仍按原领取规则。改变目标或活动后核验旧案证据，历史缺失显示「无法还原」 |
| E 曝光、点击和播放 | 真实列表曝光、入口来源、播放／暂停／结束只能由用户端观察。阅读计数和语音取流只是服务端事实 | 后续用户端接入时先定义触发条件、去重窗口和授权归属。建议带 event_id、发生时间、作品／展示位、曝光关联号及动作；Client 从身份确定租户与账号，关联成功对话后按租户汇总。重发同事件不重复计数，未采集期间不补造转化率 |

实现依据：[在线采样](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-core.ts)、[看板快照](../xyuno-backend/services/xinyuzhou-api/src/business/product/dashboard-snapshots.ts)、[作品与用户聚合](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-dashboard.ts)、[生成送审](../xyuno-backend/services/xinyuzhou-api/src/business/product/generation-reviews.ts)、[历史材料限制](../xyuno-backend/services/xinyuzhou-api/src/data/case-delivery/backfill.ts)、[用户端迁移范围](../xyuno-client/README.md)。

## 三、首批双库验收

1. 两个隔离 PostgreSQL 库，各建两租户数据。分别以租户管理员和超级管理员访问同一看板过滤条件、页游标和账号明细。将结果与 Client 库内授权范围的统计、Business 库内审核队列分别核对；上游不可用时断言具体错误或已有快照时间。
2. 送审、撤回、再送审，按 `domain + case_id + attempt_id` 核对两库。重复投递同事件只产生一次效果，旧版本晚到后仍保留较新轮次。素材只允许本租户本案引用，签名失效可重新授权读取，同一提交的历史材料保持可辨认。
3. 决定时保留原 `Idempotency-Key`、命令参数、操作者和预期轮次／revision。模拟 Client 已提交而回包丢失；Business 保留 unknown，用原命令查账或 reconcile，迟到回执匹配原动作后才完成。检查同键异参冲突、过期版本拒绝、权益或发布只生效一次。
4. 沿用隔离用例记录每次运行环境和观察值。看板优先扩展 [快照用例](../xyuno-backend/services/xinyuzhou-api/tests/migration/dashboard-snapshots.integration.mjs)与[看板统计用例](../xyuno-backend/services/xinyuzhou-api/tests/migration/product-dashboard.integration.mjs)，工单复用[双库流程用例](../xyuno-backend/services/xinyuzhou-api/tests/split/workflows.integration.mjs)及[命令恢复用例](../xyuno-backend/services/xinyuzhou-api/tests/split/case-command-recovery.test.mjs)。当前交付为计划及源码核对，验收结果由各实施批次记录。

## 四、后续运行监控与通知

阶段二按实例采集 HTTP 请求数、状态与耗时，单列内部 RPC 及业务结果。流式请求区分首个有效输出和完整结束，模型实际尝试在可观察的发送位置计数。用户与请求级明细、用量账本由 Admin 的授权查询承接。节点、PostgreSQL 与入口分别接 node_exporter、postgres_exporter 和 blackbox_exporter。共享库积压只由一个采集者上报，pending 已包含 blocked，最老未确认时间与最后成功刷新时间单独提供。

阶段三在 Prometheus 定义持续不可达、API 错误率／延迟、案卷超龄或 blocked、未决命令超龄、Worker／统计刷新停滞等规则，阈值按基线和最小样本确定。Alertmanager 发送环境、服务、级别、影响、持续时间、看板及排查入口，按负责人路由，演练触发与恢复。监控接口和接收渠道在相应批次准备；生产部署另行安排，网关与独立 Python 适配器沿用其现有观测边界。
