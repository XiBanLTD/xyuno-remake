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

第二阶段（需求 12–21）处理第一阶段完成后留下的待决策事项（`docs/CAPACITY_REMEDIATION_PLAN_20261221.md` 8.3 节、`design.md`「待决策事项」）：

9. 审计记录和检测去重记录的保留天数改为在「安全审计 › 接入设置」页面修改，持久化到业务库，环境变量只作首次初始化的默认值（需求 12）。
10. `security_audit_records.raw` 加 JSON 对象约束，消除投影器被 `raw = null` 卡住的问题（需求 13）。
11. 看板投影回填提速：离线回填命令、从新到旧回填并按覆盖水位分段使用新路径、看板空闲时提高投影速度（需求 14–16）。
12. 看板汇总改为按小时预聚合，30 天汇总的耗时与审计记录总量基本无关（需求 17）。
13. 清理会大量删除的表设置更积极的 autovacuum 参数（需求 18）。
14. client 配置多个护栏地址但未开启连接失败重试时启动报错（需求 19）。
15. 容量整改的部署说明（需求 20）。
16. 修复 `tests/split/entries.test.ts` 的既有失败（需求 21）。

需求 7.5 按决策改为"每批选出最多 5,000 条审计记录"，一并删除的对账引用者不计入。

范围外：SN（License）采购、经销商额度和 V4 节点规划、V4 仓库内的压测和代码修改；审计表分区（先做分批清理，按实测结果再评估）；多个 Client 对端的用户数据同步、Business 订单与工单流程、V4 管理端去留等接入功能（另立接入 spec）；启用独立护栏角色（第二阶段只写部署说明，不启用）；`reconciled_to` 链深度 ≥ 2 的清理批次（接受现状，只监控 `audit_retention_batch_failed`）；本地演练库（`SECURITY_AUDIT_LOCAL_DATABASE_URL`）下的清理（维持现状，不清理）。

已按建议默认值写入、待确认的决策点（确认后只需改对应数值或条款）：

- D1：管理端只读查询超时取 8 秒（需求 3）。
- D2：护栏独立连接池默认 4 个连接（需求 4）。
- D3：R4 可见性以明细为准，汇总同样隐藏 R4（需求 8）。
- D4：检测去重表保留 7 天、审计记录保留 180 天；180 天保留期已由用户确认采用（2026-12-24）。第二阶段起这两个值在接入设置页面由超级管理员修改，`AUDIT_RETENTION_DAYS`、`MODERATION_REQUEST_RETENTION_DAYS` 只作首次初始化的默认值（需求 7、12）。
- D5：页面明细总数最多精确统计到 10,000 条（需求 1.10）。
- D6：独立护栏角色和 client 连接失败重试为可选部署项，默认关闭；第二阶段确认独立护栏角色当前不启用，启用与回滚方式写入部署说明（需求 5、20）。
- D7：案卷事件补投每批 32 条、4 路并发（需求 9）；用户数据同步保持现有默认值，只改为可配置（需求 11）。

第二阶段已确认的决策（2026-12-22）：保留期在接入设置页面可配置；`raw` 加对象约束；回填三项都做；独立护栏角色暂不启用；汇总按小时预聚合；autovacuum `scale_factor` 取 0.01；需求 7.5 改原文；`reconciled_to` 链深度 ≥ 2 接受并监控；独立护栏角色端口 18091/18092 写入部署说明；多个护栏地址未开重试时启动报错；本地演练库维持现状；排查并修复 `entries.test.ts`。

第二阶段新增、待确认的数值（确认后只改默认值）：

- D8：看板空闲判定 60 秒，空闲时每次触发最多投影 10,000 条（需求 16）。
- D9：30 天汇总的性能目标：审计记录从 100 万条增至 1,000 万条时中位耗时增长不超过 50%，且不超过 1 秒（需求 17.11）。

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
- **Superadmin**：`role=superadmin` 的管理员，`SecurityAudit.root()` 只允许该身份管理审核接入。
- **Audit_Settings_Page**：运营管理前端「安全审计 › 接入设置」页面（导航 id `audit-settings`，`AuditSettingsPage`），后端为 `/admin/v1/product/security-audit/settings`。
- **Retention_Settings**：业务库中持久化的保留期设置：审计记录保留天数、检测去重记录保留天数、revision、最后修改人和时间。
- **Retention_Revision**：Retention_Settings 每个 revision 的一条修改记录，含修改人、修改前后的两项天数和时间。
- **Raw_Object_Constraint**：`security_audit_records` 上的约束 `CHECK (jsonb_typeof(raw) = 'object')`。
- **Projector_State**：`security_audit_dashboard_state` 单行，记录已完成回填的 Projector_Version、回填目标版本、回填游标和 Coverage_Watermark。
- **Time_Backfill**：按 `request_time` 从新到旧分页扫描审计记录，把没有当前投影的记录入队的回填方式。
- **Coverage_Watermark**：Time_Backfill 的覆盖起点。`request_time` 晚于它的审计记录都已扫描；其中没有当前投影的记录都在待投影队列中。
- **Offline_Backfill**：一次性运行的回填命令 `bun run audit-dashboard backfill`，不限速，可中断后续跑。
- **Dashboard_Activity**：Business_Admin 进程内记录的看板请求活动：进行中的请求数和最近一次请求结束时间。
- **Idle_Boost**：没有进行中的看板请求、且最近一次请求结束已超过空闲阈值时，Projector 提高每次触发的处理量。
- **Rollup_Hour**：一个 UTC 整点开始的一小时区间。北京时间与 UTC 相差整 8 小时，所以 Rollup_Hour 也落在北京时间整点上，看板周期（北京日历日）总是由整个 Rollup_Hour 组成。
- **Dashboard_Rollup**：看板汇总的小时预聚合：每个 Rollup_Hour、每个筛选单元、每个维度选择和记录分段一行部分统计，另有按小时的用户出现表。
- **Rollup_Cell**：Dashboard_Rollup 的筛选单元，由 `tenant_id`、是否 R4、来源和四个 `match_*` 列组成，覆盖汇总请求能使用的全部筛选和权限条件。
- **Rollup_Dirty_Log**：只追加的已变更小时记录。投影行在某小时内被写入、更新或删除时，该小时追加一行。
- **Live_Hour**：本次汇总请求中不能使用 Dashboard_Rollup、需要在投影表上现算的 Rollup_Hour：未构建、版本不符、在 Rollup_Dirty_Log 中，或含有待投影队列中的记录。
- **Rollup_Builder**：从投影表重算 Rollup_Hour 并写入 Dashboard_Rollup 的后台步骤，在 Projector 每次触发后和 Offline_Backfill 中运行。
- **Deployment_Guide**：容量整改的部署说明文档 `xyuno-backend/docs/CAPACITY_REMEDIATION_DEPLOYMENT.md`。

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
5. THE Retention_Job SHALL 每批选出最多 5,000 条审计记录（一并删除的对账引用者不计入），并在批与批之间暂停至少 200 毫秒。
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

### Requirement 12: 保留期在接入设置页面可配置

**User Story:** 作为超级管理员，我希望在接入设置页面直接修改审计记录和检测去重记录的保留天数，改小时有明确提示，这样调整保留期不需要改部署配置，也不会误删数据。

#### Acceptance Criteria

1. THE Business_Admin SHALL 在业务库中持久化 Retention_Settings，包括审计记录保留天数、检测去重记录保留天数、revision、最后修改人和最后修改时间。
2. WHEN Business_Admin 读取 Retention_Settings 时发现保留天数尚未初始化，THE Business_Admin SHALL 用 `AUDIT_RETENTION_DAYS`（未设置时 180）和 `MODERATION_REQUEST_RETENTION_DAYS`（未设置时 7）初始化这两项，并写入一条操作者为 `system:initial` 的 Retention_Revision。
3. WHILE Retention_Settings 已初始化，THE Business_Admin SHALL 以持久化的值为准，不再使用两个环境变量的值。
4. IF 已初始化后两个环境变量中任一项已设置且与持久化的值不同，THEN THE Business_Admin SHALL 在启动后记录一条 `audit_retention_env_ignored` 日志，内容含环境变量名、环境变量值和持久化的值。
5. WHEN Superadmin 打开 Audit_Settings_Page，THE 运营管理前端 SHALL 显示两项当前保留天数、最后修改人和最后修改时间。
6. IF 修改 Retention_Settings 的请求者不是 Superadmin，THEN THE Business_Admin SHALL 返回 403 `permission_denied` 且不修改任何数据。
7. IF 修改请求中的任一保留天数不是 1–3,650 的整数，THEN THE Business_Admin SHALL 返回 400 `invalid_retention_days` 和提示"保留天数须为 1 至 3650 的整数。"，且不修改任何数据。
8. IF 修改请求携带的 revision 与当前 revision 不同，THEN THE Business_Admin SHALL 返回 409 `revision_conflict` 且不修改任何数据。
9. WHEN 修改成功，THE Business_Admin SHALL 在同一事务内把 revision 加 1、记录修改人和修改时间，并写入一条 Retention_Revision（新 revision、修改人、修改前后的两项天数、时间）。
10. WHILE 当前安全审计来源是本地演练库，THE Business_Admin SHALL 对修改请求返回现有的 409 `local_audit_read_only`。
11. WHEN 用户在保留期 Dialog 中把任一保留天数改小后点击保存，THE 运营管理前端 SHALL 先在同一个 Dialog 中显示确认内容：被改小的项、新的天数、"N 天前的记录将在下一次每小时清理时删除，删除后不可恢复。"，用户确认后才提交。
12. WHILE 确认内容显示中，WHEN 用户选择返回修改，THE 运营管理前端 SHALL 回到编辑内容并保留已输入的值，不提交。
13. WHEN 用户只把保留天数改大或不变，THE 运营管理前端 SHALL 直接提交，不显示删除确认。
14. THE 保留期 Dialog SHALL 遵守 Dialog 统一交互规范：未修改时直接关闭；有修改时关闭提示「有未保存的修改，关闭后将放弃这些修改。」及「继续编辑」「放弃修改」；改回初始值不提示；提交中和结果未确认期间保留关闭限制；保存成功后关闭不提示。
15. THE 保留期 Dialog SHALL 采用双列表单：左列为左对齐的字段标题和说明，右列为输入控件，两项字段列宽一致。
16. IF 保存请求的结果未知，THEN THE 运营管理前端 SHALL 提示保存结果待确认，并在用户核实时重新读取设置、与提交内容比较，不自动重新提交。
17. WHEN Retention_Job 开始一次运行，THE Retention_Job SHALL 读取当前 Retention_Settings，并在本次运行中使用读到的两项天数。
18. THE Business_Admin SHALL 在保存 Retention_Settings 后不立即触发清理；新值从下一次每小时运行开始生效。
19. WHEN 本次运行读到的审计记录保留天数与上一次运行不同，THE Retention_Job SHALL 清空内存中的失败批次游标。

### Requirement 13: 审计记录 raw 必须是 JSON 对象

**User Story:** 作为运维人员，我希望审计记录的 `raw` 在数据库层面只能是 JSON 对象，这样投影器不会因为一条异常记录永久停住。

#### Acceptance Criteria

1. THE 业务数据库迁移 SHALL 在添加 Raw_Object_Constraint 之前统计 `raw` 不是 JSON 对象的审计记录条数。
2. IF 存在 `raw` 不是 JSON 对象的审计记录，THEN THE 业务数据库迁移 SHALL 报错终止，错误信息包含违例条数和最多 5 个记录 id，并说明迁移未做任何修改。
3. IF 迁移因存量违例报错，THEN THE 业务数据库迁移 SHALL 不修改任何审计记录，也不登记该迁移版本。
4. WHEN 不存在违例记录，THE 业务数据库迁移 SHALL 在 `security_audit_records` 上添加 Raw_Object_Constraint。
5. THE 护栏检测保存、供应商历史同步、冻结作品占位、冻结作品检测和受限复核路由五条写入路径 SHALL 只写入 JSON 对象的 `raw`。
6. IF 任何写入试图保存不是 JSON 对象的 `raw`，THEN THE 业务数据库 SHALL 拒绝该写入，错误按现有数据库错误处理返回。

### Requirement 14: 看板投影的离线回填命令

**User Story:** 作为运维人员，我希望在上线时用一条命令一次性把历史审计记录投影完，可以中断后接着跑，这样上线后看板不会长时间退回旧路径。

#### Acceptance Criteria

1. THE business-admin-server SHALL 提供命令 `bun run audit-dashboard backfill`，连接 `BUSINESS_ADMIN_DATABASE_URL` 指向的业务库。
2. THE Offline_Backfill SHALL 不限速，并使用与 Projector 相同的 Time_Backfill、投影写入和出队逻辑。
3. WHEN Offline_Backfill 完成全部扫描且待投影队列为空，THE Offline_Backfill SHALL 把 Projector_State 的已完成版本置为当前 Projector_Version，并清空回填游标。
4. WHEN Offline_Backfill 被中断后再次运行，THE Offline_Backfill SHALL 从最近一次已提交的回填游标继续扫描。
5. IF 业务库的迁移版本或校验和与代码不一致，THEN THE Offline_Backfill SHALL 报错退出且不写入任何数据。
6. IF Projector_State 的已完成版本或回填目标版本高于代码的 Projector_Version，THEN THE Offline_Backfill SHALL 报错退出且不写入任何数据。
7. WHILE Offline_Backfill 与 Business_Admin 的 Projector 同时运行，THE Offline_Backfill SHALL 与 Projector 不重复处理同一个队列项，二者完成后的投影行与只运行其中一个时相同。
8. THE Offline_Backfill SHALL 每处理 50,000 条审计记录输出一行 JSON 进度（已扫描、已入队、已投影、Coverage_Watermark、本段速率），并在结束时输出总条数和总耗时。
9. WHEN 投影完成，THE Offline_Backfill SHALL 运行 Rollup_Builder，直到不存在可构建的 Rollup_Hour。
10. WHEN 收到 SIGINT 或 SIGTERM，THE Offline_Backfill SHALL 在当前事务结束后退出，退出码非 0，并输出当前游标和 Coverage_Watermark。

### Requirement 15: 从新到旧回填与覆盖水位

**User Story:** 作为运营人员，我希望回填期间查看最近一段时间的看板时就能用上新路径，而不是等全部历史回填完成。

#### Acceptance Criteria

1. WHILE Projector_State 的已完成版本低于 Projector_Version，THE Projector SHALL 按 `request_time` 从新到旧分页扫描审计记录，把没有当前版本、当前 revision 投影行的记录入队。
2. WHEN 一页扫描提交，THE Projector SHALL 在同一事务内保存回填游标，并把 Coverage_Watermark 更新为本页最后一条记录的 `request_time`。
3. WHEN Projector_State 的回填目标版本低于 Projector_Version，THE Projector SHALL 把回填目标置为 Projector_Version，清空回填游标和 Coverage_Watermark，并从最新的记录开始扫描。
4. WHILE Projector_State 的已完成版本不等于 Projector_Version，WHEN 汇总或明细请求的周期起点晚于 Coverage_Watermark 且回填目标等于 Projector_Version，THE Audit_Dashboard SHALL 对该请求使用新路径。
5. WHILE Projector_State 的已完成版本不等于 Projector_Version，WHEN 请求的周期起点不晚于 Coverage_Watermark、尚无 Coverage_Watermark，或回填目标不等于 Projector_Version，THE Audit_Dashboard SHALL 对整个请求使用 Legacy_Path，并记录 `dashboard_index_fallback` 日志，`reason` 为 `projector_version`。
6. THE Audit_Dashboard SHALL 在按 Coverage_Watermark 使用新路径时，返回与 Legacy_Path 逐字段一致的汇总、明细、`total` 和导出内容。
7. WHEN 扫描到最早的一条审计记录且本页不足一页，THE Projector SHALL 把已完成版本置为 Projector_Version，此后不再依赖 Coverage_Watermark。
8. THE Projector SHALL 保持现有规则：待投影队列达到 5,000 条时本次触发不入队新的回填项。

### Requirement 16: 看板空闲时提高投影速度

**User Story:** 作为运维人员，我希望没有人看看板时投影器跑得更快，有人看时恢复限速，这样回填尽快完成，又不拖慢查询。

#### Acceptance Criteria

1. THE Business_Admin SHALL 在进程内维护 Dashboard_Activity：进行中的看板汇总、明细和导出请求数，以及最近一次此类请求结束的时间。
2. WHILE 没有进行中的看板请求，且距最近一次看板请求结束已超过 `AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS` 秒，THE Projector SHALL 每次触发最多处理 `AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX` 条审计记录。
3. WHILE 有进行中的看板请求，或距最近一次看板请求结束不超过 `AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS` 秒，THE Projector SHALL 每次触发最多处理 2,000 条审计记录。
4. WHEN 空闲触发进行中收到新的看板请求，THE Projector SHALL 在当前批次结束后停止本次触发，不再开始新的批次。
5. THE Business_Admin SHALL 从 `AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS`（5–3,600 的整数，默认 60）和 `AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX`（2,000–50,000 的整数，默认 10,000）读取配置。
6. IF 两个配置中任一项不在取值范围内，THEN THE Business_Admin SHALL 在启动时报错退出。
7. WHILE Idle_Boost 生效，THE Projector SHALL 保持每批最多 1,000 条和待投影队列达到 5,000 条时不入队新回填项的规则。
8. WHILE Business_Admin 刚启动且尚未收到看板请求，THE Projector SHALL 把启动时刻视为最近一次看板请求结束的时间。

### Requirement 17: 看板汇总小时预聚合

**User Story:** 作为运营人员，我希望 30 天汇总在审计记录增长十倍后仍在一秒内返回，数字与现在完全一致。

#### Acceptance Criteria

1. THE Rollup_Builder SHALL 为每个已结束 2 分钟以上、且其中记录都有当前投影的 Rollup_Hour，按 Rollup_Cell、维度选择和记录分段从投影表计算部分统计，写入 Dashboard_Rollup，并记录该小时的构建版本。
2. THE Rollup_Builder SHALL 为每个 Rollup_Hour 记录每个用户（`tenant_id`、`account_id`）在每个维度选择和场景下是否计入主统计，供去重用户数使用。
3. WHEN 收到汇总请求，THE Audit_Dashboard SHALL 对周期内可用的 Rollup_Hour 读取 Dashboard_Rollup，对 Live_Hour 在投影表上计算，对 Unprojected_Record 使用 Legacy_Path 计算，三部分合并输出。
4. THE Audit_Dashboard SHALL 返回与 `legacyDashboard` 逐字段一致的汇总，包括对象键顺序、并列项的排序、去重用户数、观察起止和北京日历日趋势。
5. WHEN 投影表中某条记录的投影行被写入、更新或删除，THE 业务数据库 SHALL 在同一事务内向 Rollup_Dirty_Log 追加该记录 `request_time` 所在的 Rollup_Hour。
6. WHILE 清理事务设置了 `xyuno.retention = 'on'`，THE 业务数据库 SHALL 照常为级联删除的投影行追加 Rollup_Dirty_Log。
7. WHILE 某个 Rollup_Hour 在 Rollup_Dirty_Log 中、含有待投影队列中的记录、尚未构建或构建版本不是当前版本，THE Audit_Dashboard SHALL 把它作为 Live_Hour，不使用它的 Dashboard_Rollup。
8. WHEN Rollup_Builder 重算一个 Rollup_Hour，THE Rollup_Builder SHALL 只删除它在重算前读到的 Rollup_Dirty_Log 行。
9. THE Rollup_Builder SHALL 在 Business_Admin 中每次 Projector 触发之后运行，从最新的小时开始重算；有可重算的小时时每次至少重算 1 个，本次已用时间超过 1 秒（Idle_Boost 生效时 10 秒）后不再开始新的小时。
10. IF Rollup_Builder 失败，THEN THE Business_Admin SHALL 用 `backgroundFailure('dashboard_rollup')` 记录，受影响的小时保持为 Live_Hour。
11. WHEN 审计记录从 100 万条增至 1,000 万条（同样按 30 天均匀分布），THE Audit_Dashboard SHALL 使 30 天全部场景汇总的中位耗时增长不超过 50%，且不超过 1 秒（本地基准，Rollup_Hour 已全部构建）；本条只约束全部场景，卡片等单一场景的汇总不受此约束。
12. THE Audit_Dashboard SHALL 在汇总响应中保留现有字段和 `unprojected_count`，不新增响应字段。

### Requirement 18: 清理相关表的 autovacuum 参数

**User Story:** 作为运维人员，我希望清理删除的行能及时被 autovacuum 回收，这样表和索引不会因为死元组堆积而变慢。

#### Acceptance Criteria

1. THE 业务数据库迁移 SHALL 为 `security_audit_records`、`moderation_metric_facts`、`security_audit_dashboard_index`、`security_audit_dashboard_projection`、`late_audit_links`、`moderation_requests`、`moderation_request_bindings`、`security_audit_dashboard_queue`、Dashboard_Rollup 的两张表和 Rollup_Dirty_Log 设置 `autovacuum_vacuum_scale_factor = 0.01`。
2. THE 业务数据库迁移 SHALL 不修改上述表的其他存储参数，也不修改数据库级 autovacuum 配置。

### Requirement 19: 多个护栏地址必须开启连接失败重试

**User Story:** 作为运维人员，我希望配置了多个护栏地址却没开重试时进程直接报错，这样不会误以为多个地址在分担流量。

#### Acceptance Criteria

1. IF `INFERENCE_MODERATION_ORIGINS` 含两个或以上地址且 `INFERENCE_MODERATION_CONNECT_RETRY` 不是 `1`，THEN THE 非 business-admin 进程 SHALL 在启动时报错退出，提示多个地址只用于连接失败重试，需要同时设置 `INFERENCE_MODERATION_CONNECT_RETRY=1`。
2. WHERE `INFERENCE_MODERATION_ORIGINS` 只含一个地址，THE 非 business-admin 进程 SHALL 不要求开启连接失败重试。
3. THE 非 business-admin 进程 SHALL 保持现有的地址格式、重复地址和重试开关取值校验。

### Requirement 20: 容量整改部署说明

**User Story:** 作为运维人员，我希望有一份部署说明列出本次整改的配置、上线步骤和监控项，这样上线和回滚有据可依。

#### Acceptance Criteria

1. THE Deployment_Guide SHALL 放在现有部署文档目录 `xyuno-backend/docs/`，并从 `docs/CAPACITY_REMEDIATION_PLAN_20261221.md` 链接。
2. THE Deployment_Guide SHALL 说明独立护栏角色是可选部署、当前不启用，并给出启用步骤、回滚步骤、内部监听端口 18091 和公共健康检查端口 18092。
3. THE Deployment_Guide SHALL 说明 client 的护栏地址配置：`CASE_ARCHIVE_BUSINESS_ORIGIN`、`INFERENCE_MODERATION_ORIGINS`、`INFERENCE_MODERATION_CONNECT_RETRY`，以及多个地址必须同时开启重试。
4. THE Deployment_Guide SHALL 说明如何监控 `audit_retention_batch_failed` 和 `dashboard_index_fallback` 日志，以及出现时的处理方式。
5. THE Deployment_Guide SHALL 给出上线回填步骤：迁移前的 `raw` 存量检查、迁移、`bun run audit-dashboard backfill`、进度查看、中断后续跑和完成确认。
6. THE Deployment_Guide SHALL 说明保留期在 Audit_Settings_Page 修改、环境变量只作首次初始化默认值、修改后从下一次每小时清理生效。
7. THE Deployment_Guide SHALL 列出本 spec 新增的全部配置项及取值范围和默认值。

### Requirement 21: 修复 entries 测试的既有失败

**User Story:** 作为开发人员，我希望 `tests/split/entries.test.ts` 在两种测试环境下都通过，失败只来自真实的回归。

#### Acceptance Criteria

1. THE 管理模型接口 SHALL 按旧实现解析管理路径：按 `/` 切分并去掉空段，不把以 `//` 开头的路径解释为主机名。
2. WHEN service-admin 收到 `GET /admin/v1//providers/`，THE service-admin SHALL 返回与 `GET /admin/v1/providers` 相同的状态和内容。
3. WHEN 不带 `XYUNO_TEST_CASE_ARCHIVE` 运行 `tests/split/entries.test.ts`，THE 测试 SHALL 通过。
4. WHEN 带 `XYUNO_TEST_CASE_ARCHIVE=1` 运行 `tests/split/entries.test.ts`，THE 测试 SHALL 把夹具提供的案卷对端传给它创建的两个 Client，并通过。
5. THE 修复 SHALL 不改变 `ClientCaseDelivery.start` 的启动一致性检查，以及管理模型接口对其他路径的处理结果。
