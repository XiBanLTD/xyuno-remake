# Requirements Document

## Introduction

本 spec 把 `docs/CAPACITY_REMEDIATION_PLAN_20261221.md` 中的整改方案落成可验收的需求，范围限定在 v1 业务后端（`xyuno-backend/services/xinyuzhou-api`）和运营管理前端（`xyuno-business-admin`）。

背景：V4 client 节点接入后，每轮对话会向 business-admin 发 3 次护栏检测，审计记录每天新增 100 万–300 万条。本地实测显示：运营打开审计看板时，看板查询会占满 business-admin 的连接池，使护栏检测超时，进而让对话失败；审计数据只写不删，相关外键缺索引，无法清理。

范围内：

1. 审计看板（汇总与明细）改为基于结构化投影在 SQL 中筛选、统计和分页，口径与现状一致。
2. 补齐清理所需的索引。
3. 管理端只读查询的语句超时，以及超时错误的映射。
4. 护栏检测使用独立连接池；可选地拆出独立的护栏服务角色，并在连接失败时由 client 重试一次。
5. 卡在"进行中"的检测记录可以重新领取。
6. 审计相关表的分批清理，清理时保留小时汇总。
7. 审计看板汇总和明细对 R4 记录的可见性保持一致。
8. 接入链路上的吞吐差距（见 `docs/V4_INTEGRATION_RESEARCH_20261221.md` 第五节 P2、P4、P5）：Client 案卷事件后台补投、Business 指标接收、Business 用户数据同步。

范围外：SN（License）采购、经销商额度和 V4 节点规划、V4 仓库内的压测和代码修改；审计表分区（先做分批清理，按实测结果再评估）；多个 Client 对端的用户数据同步、Business 订单与工单流程、V4 管理端去留等接入功能（另立接入 spec）。

已按建议默认值写入、待确认的决策点（确认后只需改对应数值或条款）：

- D1：管理端只读查询超时取 8 秒（需求 3）。
- D2：护栏独立连接池默认 4 个连接（需求 4）。
- D3：R4 可见性以明细为准，汇总同样隐藏 R4（需求 8）。
- D4：检测去重表保留 7 天；审计记录保留期可配置，默认 180 天，需合规确认（需求 7）。
- D5：页面明细总数最多精确统计到 10,000 条（需求 1.10）。
- D6：独立护栏角色和 client 连接失败重试为可选部署项，默认关闭（需求 5）。
- D7：案卷事件补投每批 32 条、4 路并发（需求 9）；用户数据同步保持现有默认值，只改为可配置（需求 11）。

## Glossary

- **Business_Admin**：v1 运营管理后端进程（`role=business-admin`），承载管理端 API、护栏内部接口和后台任务。
- **Audit_Record**：`business_archive.security_audit_records` 中的一条审计记录。
- **Audit_Dashboard**：审计看板接口，包括汇总接口 `GET /admin/v1/product/security-audit/dashboard` 和明细接口 `GET .../dashboard/records`、`.../dashboard/records/export`。
- **Dashboard_Index**：新增的结构化投影表，每条 Audit_Record 对应一行，存放看板筛选和统计所需的列。
- **Projector**：Business_Admin 中维护 Dashboard_Index 的后台任务。
- **Projector_Version**：投影算法的版本号；算法变更时递增，使旧投影失效。
- **Legacy_Path**：现有的看板计算方式，即逐条读取 Audit_Record 并在 JS 中判断。
- **Unprojected_Record**：在查询周期内、没有当前 revision 和当前 Projector_Version 投影行的 Audit_Record。
- **Guardrail_Check**：client 节点调用 `POST /internal/v1/inference-moderation` 发起的一次护栏检测。
- **Guardrail_Service**：处理 Guardrail_Check 的业务逻辑（`ModerationService` 及其存储）。
- **Guardrail_Pool**：Guardrail_Service 专用的数据库连接池。
- **Admin_Pool**：Business_Admin 现有的主数据库连接池。
- **Moderation_Role**：可选的独立进程角色，只提供护栏内部接口，不运行后台任务。
- **Moderation_Client**：client 端发起 Guardrail_Check 的组件（`src/runtime/inference-moderation.ts`）。
- **Moderation_Request**：`business_archive.moderation_requests` 中按检测 id 去重的一条记录。
- **Stale_Pending_Request**：`completed_at` 为空且创建时间早于领取超时阈值的 Moderation_Request。
- **Retention_Job**：Business_Admin 中按保留期分批删除过期审计数据的后台任务。
- **Hourly_Metrics**：`business_archive.moderation_metric_hourly` 小时汇总表。
- **Admin_Read_Query**：管理端发起的只读查询，包括审计看板、审计列表、统计、用户聚合、工作量。
- **R4_Record**：`risk_level='R4'` 的 Audit_Record。
- **Risk_Profile_Scope**：允许查看 R4 记录的权限范围（`include_risk_profile=true`）。
- **Client_Role**：v1 的 client 进程角色（`role=client`），V4 节点替代 Client 时沿用同一套协议。
- **Case_Event**：Client 的 `case_archive_outbox` 中待发送给 Business 的一条案卷事件，以 `version` 排序。
- **Case_Relay**：Client_Role 中定时领取未确认 Case_Event 并发送给 Business 的后台任务（`CaseDelivery.resume`）。
- **Case_Key**：Case_Event 的 `(domain, case_id)`；Business 按它串行处理同一案卷的事件。
- **Relay_Lease**：Case_Relay 领取事件时设置的 30 秒租约，租约过期后事件可被重新领取。
- **Metrics_Ingest**：Business 接收 Client 指标批次的业务逻辑（`IngestMetrics.receive`）。
- **Metric_Value**：解析后写入 `business_archive.metric_values` 的一个值，以 `(metric, metric_version, tenant_id, grain, period_start, node_id)` 为键。
- **Summary_Ingest**：Business 接收 Client 账号摘要和统计批次的业务逻辑（`UserSummaries.receive`）。
- **User_Sync**：Business_Admin 中定时从 Client 读取用户完整数据的后台任务（`UserSync.tick`）。
- **Sync_Lease**：User_Sync 领取账号时设置的 60 秒租约。

## Requirements

### Requirement 1: 审计看板基于结构化投影查询

**User Story:** 作为运营人员，我希望在数据量很大时审计看板仍能在秒级内返回结果，并且数字和现在完全一致，这样我能正常查看审计情况，也不会拖慢对话。

#### Acceptance Criteria

1. THE Dashboard_Index SHALL 为每条 Audit_Record 保存记录 id、revision、Projector_Version、请求时间、租户、账号、可见性、是否 R4、来源、是否人工卡片审核、是否作品检测、阶段、模态、模型与策略标识、服务代码、整体风险、技术状态、出现的维度、有风险的维度、整体标签、整体分类、各维度标签、各维度分类、扫描结果是否无效，以及关联、卡片上下文、会话、有内容四个标志。
2. THE Projector SHALL 使用 Legacy_Path 现有的判断函数计算 Dashboard_Index 的每一列。
3. WHEN 一条 Audit_Record 被插入或其 revision 发生变化，THE Projector SHALL 在 60 秒内为其写入当前 revision 和当前 Projector_Version 的投影行。
4. WHEN Projector_Version 递增，THE Projector SHALL 分批重新计算所有旧版本的投影行。
5. IF 写入投影行时对应 Audit_Record 的 revision 已经变化，THEN THE Projector SHALL 放弃该行写入。
6. THE Projector SHALL 每秒最多处理 2,000 条 Audit_Record。
7. WHEN 收到汇总或明细请求，THE Audit_Dashboard SHALL 对已投影的记录在 SQL 中完成筛选、统计和分页，并对周期内的 Unprojected_Record 使用 Legacy_Path 计算后合并结果。
8. THE Audit_Dashboard SHALL 对同一组参数返回与 Legacy_Path 逐字段一致的汇总、明细、排序、`total` 和导出内容。
9. WHEN 收到导出请求，THE Audit_Dashboard SHALL 最多统计 5,001 条记录来判断是否超过导出上限 5,000 条。
10. WHERE 明细总数上限开启，THE Audit_Dashboard SHALL 最多精确统计到 10,000 条，超过时返回 `total_capped=true` 和 `total=10000`。
11. WHERE 明细总数上限开启，THE Audit_Dashboard SHALL 返回 `has_next` 表示是否存在下一页。
12. WHILE 明细返回 `total_capped=true`，THE 运营管理前端 SHALL 将总数显示为"10,000+"，并根据 `has_next` 决定下一页按钮是否可用。
13. THE Audit_Dashboard SHALL 在响应中返回本次合并的 Unprojected_Record 条数。
14. THE Audit_Dashboard SHALL 对 risk review 的关联只针对当前页或导出的记录执行，规则与现状一致。

### Requirement 2: 补齐清理和对账所需的索引

**User Story:** 作为运维人员，我希望审计相关表的引用列和时间列有索引，这样清理和对账不会逐行扫描全表。

#### Acceptance Criteria

1. THE 业务数据库迁移 SHALL 为 `security_audit_records.reconciled_to` 建立仅包含非空值的部分索引。
2. THE 业务数据库迁移 SHALL 为 `moderation_requests.created_at` 建立索引。
3. THE 业务数据库迁移 SHALL 为 `moderation_request_bindings.created_at` 建立索引。
4. WHEN 迁移完成，THE 本地索引审计脚本 SHALL 不再把 `security_audit_records(reconciled_to)` 列为没有索引的外键。

### Requirement 3: 管理端只读查询超时

**User Story:** 作为运营人员，我希望查询范围过大时尽快得到明确提示，而不是一直等待；同时这类查询不能长时间占用连接、影响对话。

#### Acceptance Criteria

1. WHEN Business_Admin 执行 Admin_Read_Query，THE Business_Admin SHALL 将该事务的语句超时设为可配置值，默认 8 秒。
2. THE Business_Admin SHALL 不对 Guardrail_Check、案卷写入和后台任务的事务设置该语句超时。
3. IF 数据库返回语句被取消的错误（SQLSTATE `57014`），THEN THE Business_Admin SHALL 返回 HTTP 503、错误码 `query_timeout`，以及提示"查询范围过大，请缩小时间范围或增加筛选条件后重试。"。
4. THE Business_Admin SHALL 为 Admin_Pool 的连接设置 30 秒的事务空闲超时。
5. WHEN 前端收到 `query_timeout` 错误，THE 运营管理前端 SHALL 显示该提示并保留已经加载的数据。

### Requirement 4: 护栏检测使用独立连接池

**User Story:** 作为产品负责人，我希望运营查询再重也不会让对话的护栏检测抢不到连接，这样对话不会因为管理端操作而失败。

#### Acceptance Criteria

1. THE Business_Admin SHALL 为 Guardrail_Service 创建独立的 Guardrail_Pool，大小由 `BUSINESS_ADMIN_GUARDRAIL_POOL_MAX` 配置，取值 1–32，默认 4。
2. IF `BUSINESS_ADMIN_GUARDRAIL_POOL_MAX` 不是 1–32 的整数，THEN THE Business_Admin SHALL 在启动时报错退出。
3. THE Guardrail_Service SHALL 通过 Guardrail_Pool 执行检测去重、请求绑定、策略读取、策略限流、实时通道供应商配额和审计记录保存。
4. THE Business_Admin SHALL 继续通过 Admin_Pool 执行管理端请求和后台任务。
5. WHILE 4 名运营同时反复读取 30 天审计明细，且 Guardrail_Check 以每秒 105 次的速率到达，THE Guardrail_Service SHALL 不出现取连接超时导致的失败。
6. THE Business_Admin SHALL 在关闭时等待 Guardrail_Pool 上进行中的请求结束后再关闭该连接池。

### Requirement 5: 可选的独立护栏角色与连接失败重试

**User Story:** 作为运维人员，我希望在需要时把护栏检测拆成可单独发布、可运行多个实例的服务，这样发布 Business_Admin 时对话不会中断。

#### Acceptance Criteria

1. WHERE 启用 Moderation_Role，THE Moderation_Role SHALL 只提供护栏内部接口 `/internal/v1/inference-moderation`、`/internal/v1/inference-moderation/blocked`、`/internal/v1/inference-moderation/unavailable` 和 `/internal/v1/guardrail-policies/:ref`。
2. WHERE 启用 Moderation_Role，THE Moderation_Role SHALL 不启动任何后台定时任务。
3. WHERE 启用 Moderation_Role，THE Moderation_Role SHALL 使用与 Business_Admin 相同的凭据校验、策略配置、检测器和配额配置。
4. WHERE 同时运行两个 Moderation_Role 实例，THE Guardrail_Service SHALL 对同一个 `operation_id` 只调用一次检测器。
5. WHERE 启用连接失败重试，WHEN Moderation_Client 的请求因连接被拒绝或连接在发送请求体前中断而失败，THE Moderation_Client SHALL 使用同一个 `operation_id` 重试一次。
6. WHERE 启用连接失败重试，IF Moderation_Client 的请求超时或收到非 2xx 响应，THEN THE Moderation_Client SHALL 不重试并按现有逻辑拒绝该轮。
7. WHERE 配置了多个护栏对端地址，WHEN 重试，THE Moderation_Client SHALL 使用与首次请求不同的对端地址。

### Requirement 6: 卡在进行中的检测记录可以重新领取

**User Story:** 作为用户，我希望一次检测因为服务端异常没写完时，重试能重新检测，而不是一直被拒绝。

#### Acceptance Criteria

1. WHEN 领取检测记录时发现同一 id 的 Moderation_Request 是 Stale_Pending_Request，THE Guardrail_Service SHALL 原子地重新领取该记录并调用检测器。
2. THE Guardrail_Service SHALL 将领取超时阈值设为 30 秒。
3. WHILE 同一 id 的 Moderation_Request 未完成且创建时间在 30 秒以内，THE Guardrail_Service SHALL 继续返回 `pending` 且不调用检测器。
4. WHEN 两个请求同时重新领取同一个 Stale_Pending_Request，THE Guardrail_Service SHALL 只允许其中一个调用检测器。
5. THE Guardrail_Service SHALL 在重新领取后保存审计记录时，保留同一 id 已有的审计记录不被覆盖。

### Requirement 7: 审计数据分批清理

**User Story:** 作为运维人员，我希望过期的审计数据能自动、平稳地清理掉，同时历史统计不受影响，这样存储不会无限增长。

#### Acceptance Criteria

1. THE Retention_Job SHALL 每小时运行一次，并遵守 Business_Admin 唯一调度器约束。
2. THE Retention_Job SHALL 删除 `created_at` 早于保留期的 Moderation_Request 和请求绑定记录，保留期可配置，默认 7 天。
3. THE Retention_Job SHALL 删除 `request_time` 早于保留期的 Audit_Record，保留期可配置，默认 180 天。
4. THE Retention_Job SHALL 不删除被未结风险复核、未关闭告警或其他 Audit_Record 的 `reconciled_to` 引用的 Audit_Record。
5. THE Retention_Job SHALL 每批最多删除 5,000 行，并在批与批之间暂停至少 200 毫秒。
6. WHEN Retention_Job 删除 Audit_Record，THE 业务数据库 SHALL 级联删除对应的指标事实、看板投影和迟到关联记录。
7. WHILE Retention_Job 在执行删除，THE 业务数据库 SHALL 不扣减 Hourly_Metrics 的计数。
8. WHEN 非 Retention_Job 的操作删除或更新指标事实，THE 业务数据库 SHALL 按现有逻辑调整 Hourly_Metrics。
9. IF 保留期配置不是正整数天，THEN THE Business_Admin SHALL 在启动时报错退出。
10. THE Retention_Job SHALL 记录每次运行删除的各表行数和耗时。

### Requirement 8: 汇总与明细的 R4 可见性一致

**User Story:** 作为合规负责人，我希望没有风险档案权限的人在审计看板的汇总和明细里都看不到 R4 记录，这样数字一致，R4 的数量也不会泄露。

#### Acceptance Criteria

1. WHILE 请求者不在 Risk_Profile_Scope 内，THE Audit_Dashboard SHALL 在汇总的所有统计中排除 R4_Record。
2. WHILE 请求者不在 Risk_Profile_Scope 内，THE Audit_Dashboard SHALL 在明细和导出中排除 R4_Record。
3. WHILE 请求者在 Risk_Profile_Scope 内，THE Audit_Dashboard SHALL 在汇总、明细和导出中包含 R4_Record。
4. THE Audit_Dashboard SHALL 对同一组参数和同一请求者，返回相等的汇总总数与明细总数。
5. THE Audit_Dashboard SHALL 对同一组参数和同一请求者，返回相等的汇总风险数与风险明细总数。

### Requirement 9: 案卷事件后台补投并发与连续领取

**User Story:** 作为运维人员，我希望 Business 短暂中断恢复后，各 client 节点积压的案卷事件能在一分钟内追平，这样审核和工单不会长时间滞后。

#### Acceptance Criteria

1. THE Case_Relay SHALL 每次领取的事件数由 `CASE_DELIVERY_BATCH` 配置，取值 1–100，默认 32。
2. THE Case_Relay SHALL 同时发送的事件数由 `CASE_DELIVERY_CONCURRENCY` 配置，取值 1–16，默认 4。
3. IF `CASE_DELIVERY_BATCH` 或 `CASE_DELIVERY_CONCURRENCY` 不在取值范围内，THEN THE Client_Role SHALL 在启动时报错退出。
4. THE Case_Relay SHALL 对同一 Case_Key 的事件按 `version` 升序逐条发送，前一条结束（成功或失败）后才发送下一条。
5. THE Case_Relay SHALL 并发发送不同 Case_Key 的事件。
6. WHEN 一条事件发送失败，THE Case_Relay SHALL 继续发送本批其余事件，并在本批结束后汇总抛出全部失败。
7. WHEN Business 返回案卷冲突，THE Case_Relay SHALL 按现有逻辑将该事件标记为阻塞。
8. WHEN 一批事件全部发送成功且本批领取数等于 `CASE_DELIVERY_BATCH`，THE Case_Relay SHALL 在同一次触发内立即领取下一批。
9. THE Case_Relay SHALL 在一次触发开始 10 秒后不再领取新批次。
10. WHEN 领取某批事件已超过 20 秒，THE Case_Relay SHALL 不再开始发送该批中尚未发送的事件，留待 Relay_Lease 过期后重新领取。
11. THE Case_Relay SHALL 保持现有的单次触发不重入、2 秒触发间隔、Relay_Lease 时长、确认与阻塞的租约校验。
12. THE Case_Relay SHALL 不改变送审请求内同步确认（`CaseDelivery.confirm`）的逐条顺序。

### Requirement 10: 指标批次合并写入

**User Story:** 作为运维人员，我希望 Business 接收一批指标时不再逐条往返数据库，这样多个节点同时上报时接收耗时和连接占用都可控。

#### Acceptance Criteria

1. WHEN Metrics_Ingest 收到一批通过校验的指标且其中 Metric_Value 的键互不相同，THE Metrics_Ingest SHALL 用一条写入语句保存全部 Metric_Value，并用至多一条查询判断未写入值是重复还是过期。
2. THE Metrics_Ingest SHALL 对每条输入返回与逐条写入相同的 `accepted`、`duplicate`、`stale`、`rejected` 结果、原因和字段。
3. THE Metrics_Ingest SHALL 在合并写入后使 `metric_values` 的内容与逐条写入的结果相同。
4. IF 一批指标中有两个 Metric_Value 的键相同，THEN THE Metrics_Ingest SHALL 对该批使用现有的逐条写入。
5. IF 合并写入语句执行失败，THEN THE Metrics_Ingest SHALL 对该批使用现有的逐条写入，使提交结果和抛出的错误与现状一致。
6. THE Metrics_Ingest SHALL 保持 `dry_run`、批次大小上限 500 条和检查点接收的现有行为。
7. THE 本地基准脚本 SHALL 测量 500 条指标、500 条账号摘要和 500 条账号统计各一批的接收耗时和数据库往返次数，并将结果写入整改方案文档。
8. THE Summary_Ingest SHALL 保持逐条事务、账号级锁和现有返回结果不变。

### Requirement 11: 用户数据同步速率可配置

**User Story:** 作为运维人员，我希望按用户规模调整用户数据同步的速率，这样单节点用户增多后完整数据仍能按天刷新。

#### Acceptance Criteria

1. THE User_Sync SHALL 每轮领取的账号数由 `USER_SYNC_BATCH` 配置，取值 1–200，默认 20。
2. THE User_Sync SHALL 同时读取的账号数由 `USER_SYNC_CONCURRENCY` 配置，取值 1–16，默认 3。
3. THE Business_Admin SHALL 以 `USER_SYNC_INTERVAL_MS` 配置的间隔触发 User_Sync，取值 1,000–60,000，默认 5,000。
4. IF `USER_SYNC_BATCH`、`USER_SYNC_CONCURRENCY` 或 `USER_SYNC_INTERVAL_MS` 不在取值范围内，THEN THE Business_Admin SHALL 在启动时报错退出。
5. WHEN 领取一轮账号已超过 45 秒，THE User_Sync SHALL 不再开始读取该轮中尚未读取的账号，留待 Sync_Lease 过期后重新领取。
6. THE User_Sync SHALL 保持首次连接失败即结束本轮、账号不存在不重试、单次触发不重入和操作后立即刷新的现有行为。
