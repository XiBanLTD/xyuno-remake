# Implementation Plan: 容量风险整改

## Overview

按设计文档实施，语言为 TypeScript（xinyuzhou-api 后端、business-admin 前端）。顺序：测试基础设施 → 补索引 → 只读查询超时 → 护栏独立连接池 → R4 一致 → 看板投影 → 卡住检测重领 → 数据清理 → 可选的独立护栏角色和 client 重试。接入链路的三项（案卷补投、指标合并写入、用户同步配置）只依赖测试基础设施，可与看板投影并行。

第二阶段（任务 16–26，需求 12–21，设计 C15–C25）顺序：保留期设置、`raw` 约束、覆盖水位、client 多地址校验和 entries 修复先行；空闲提速和汇总预聚合在覆盖水位之后；autovacuum 在预聚合建表之后；离线回填命令在覆盖水位和预聚合都完成后；部署说明最后。业务迁移编号预先分配：0042 保留期设置（16.1）、0043 `raw` 约束（17.1）、0044 回填水位（18.1）、0045 汇总预聚合（21.1）、0046 autovacuum（22.1），必须按编号顺序登记到 `src/data/cases/migrations.ts`。

每个功能单独提交，按工作区约定推送到 GitHub 和 GitLab 的 `mark` 分支。后端测试在 `xyuno-backend/services/xinyuzhou-api` 下用临时 PostgreSQL 运行（`XYUNO_CASE_TEST_LOOPBACK=1`）；新增业务迁移后在 `services/service-admin-server` 执行 `bun install`。

## Tasks

- [x] 1. 测试基础设施
  - [x] 1.1 在 xinyuzhou-api 新增 fast-check 测试依赖
    - 以 devDependency 加入 `fast-check`，更新 `package-lock.json`，不升级其他依赖（执行时的事实；2026-12-24 起该应用锁文件已迁到 `bun.lock`，见 `b4511165`）
    - 新增 `tests/split/helpers/property.ts`，导出默认 `numRuns: 100` 的运行参数和临时库复用、按表 `TRUNCATE` 的辅助函数
    - _Requirements: 1.8, 6.1, 7.2, 8.4_
  - [x] 1.2 编写审计记录与看板筛选生成器
    - 新建 `tests/split/generators/audit-records.ts`，覆盖设计"生成器"一节列出的全部 `raw.source`、`service_code`、`risk_level`、`scan_result`、`labels`、`raw` 键类型和关联字段组合
    - 生成看板筛选参数（维度、场景、指标、分类、来源、四个 match 字段、租户、分页）和权限范围
    - 生成投影状态（已投影、未投影、revision 过期、版本过期）的标记，供后续任务写入索引表
    - _Requirements: 1.8, 8.1_

- [x] 2. 补齐清理和对账索引
  - [x] 2.1 新增业务迁移 `0038-audit-retention-indexes.sql`
    - 建 `reconciled_to` 部分索引、`moderation_requests.created_at` 和 `moderation_request_bindings.created_at` 索引
    - 在 `src/data/cases/migrations.ts` 列表末尾登记，执行 `bun install` 刷新 service-admin-server 的副本
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 2.2 编写索引冒烟测试
    - 迁移后断言三个索引存在；运行 `tests/index-audit.local.ts`，确认不再列出 `security_audit_records(reconciled_to)`
    - 运行 `case-archive`、`frozen-work-audit-reconciliation` 回归测试
    - _Requirements: 2.4_

- [x] 3. 管理端只读查询超时
  - [x] 3.1 为 `Database.transaction` 增加 `statementTimeoutMs` 选项并解析配置
    - 在 `BEGIN` 后执行整数校验过的 `SET LOCAL statement_timeout`
    - 在 `src/runtime/config.ts` 解析 `BUSINESS_ADMIN_READ_TIMEOUT_MS`（1,000–60,000，默认 8,000，非法值抛错）
    - _Requirements: 3.1_
  - [x] 3.2 映射 `57014` 并设置事务空闲超时
    - 在 `src/data/database.ts` 的 `databaseError` 中把 `57014` 映射为 `503 query_timeout` 和规定文案
    - 在 `src/runtime/server.ts` 为 business-admin 的连接合并 `-c idle_in_transaction_session_timeout=30000`，保留已有 `options`
    - _Requirements: 3.3, 3.4_
  - [x] 3.3 把超时注入管理端只读存储
    - `PgAuditStore` 的 `dashboard`、`dashboardRecords`、`statistics`、`list`（改为只读事务）、`exportRecords`、`users`、`user`、`exportUsers`；`PgWorkflowStore.workload`、`workloadDetail`
    - 通过构造参数从组合根注入，护栏存储、案卷写入和后台任务不设置
    - _Requirements: 3.1, 3.2_
  - [x] 3.4 编写超时相关测试
    - 单元测试：`databaseError` 对 `57014` 的映射；配置的合法和非法值
    - 集成测试：100 万条数据上 30 天明细在超时后返回 `query_timeout`；护栏检测事务中 `SHOW statement_timeout` 为默认值
    - _Requirements: 3.1, 3.2, 3.3_
  - [x]* 3.5 编写前端 `query_timeout` 提示测试
    - 在 business-admin 用 vitest 验证错误文案显示且已加载的数据保留
    - _Requirements: 3.5_

- [x] 4. 护栏检测独立连接池
  - [x] 4.1 解析 `BUSINESS_ADMIN_GUARDRAIL_POOL_MAX`
    - 1–32 的整数，默认 4，非法值启动报错；补充配置单元测试
    - _Requirements: 4.1, 4.2_
  - [x] 4.2 在组合根创建 Guardrail_Pool 并改接护栏存储
    - `src/runtime/business-admin.ts`：创建 `guardDb`；`PgModerationStore`、只读的 `PgGuardrailPolicies`、实时通道 `PgModerationQuota` 改用 `guardDb`
    - 构造两份 aliyun guard：实时检测用 `guardDb` 的配额，冻结作品继续用 Admin_Pool 的配额
    - 管理端修改策略的 `GuardrailPolicies` 和其余组件保持使用 Admin_Pool
    - _Requirements: 4.3, 4.4_
  - [x] 4.3 接入健康检查、关闭顺序和取连接监控
    - 健康检查增加 `guardDb.ping()`；`close()` 在内部监听排空后关闭 `guardDb`，再关闭 `db`
    - `ModerationMonitor` 以节点后缀记录护栏池的取连接等待
    - _Requirements: 4.6_
  - [x] 4.4 运行护栏负载测试并更新连接预算文档
    - 更新 `tests/bench-guardrail.local.ts` 使用新的组合方式；50 万条历史、每秒 35 轮、4 人查明细，断言失败 0、生成前检测 p95 ≤ 350 ms
    - 在 `docs/HIGH_CONCURRENCY_PLAN_20261221.md` 第三节更新 business-admin 的连接数
    - _Requirements: 4.5_

- [x] 5. 汇总与明细的 R4 可见性一致
  - [x] 5.1 在 `PgAuditStore.dashboard()` 中加入 R4 条件
    - WHERE 补 `($n OR risk_level IS DISTINCT FROM 'R4')`，与明细相同；在 `docs/CAPACITY_REMEDIATION_PLAN_20261221.md` 的 N3 记录口径变更
    - _Requirements: 8.1, 8.2, 8.3_
  - [x] 5.2 更新并补充回归测试
    - 调整 `security-audit-dashboard-drill`、`risk-moderation-http` 中与 R4 汇总相关的断言；补一个无风险档案权限、含 R4 数据的用例
    - _Requirements: 8.1, 8.4_
  - [x]* 5.3 编写 Property 4 的属性测试：R4 可见性
    - **Property 4: R4 可见性**
    - **Validates: Requirements 8.1, 8.2, 8.3**
  - [x] 5.4 编写 Property 5 的属性测试：汇总与明细一致
    - **Property 5: 汇总与明细一致**
    - **Validates: Requirements 8.4, 8.5**

- [x] 6. Checkpoint：基础项完成
  - 运行全部安全审计、护栏、工作流相关测试和生产配置类型检查，确保通过；如有疑问向用户确认

- [x] 7. 审计看板结构化投影
  - [x] 7.1 新增业务迁移 `0039-audit-dashboard-index.sql`
    - 建 `security_audit_dashboard_index`（含两个部分索引）、`security_audit_dashboard_queue`、`security_audit_dashboard_state`
    - 建入队触发器；`CREATE OR REPLACE` 扩展 `bump_audit_dashboard_revision`，覆盖 `reconciled_to`、`tenant_id`、`account_id`、`card_id`、`conversation_id`、`content`
    - 登记迁移并刷新 service-admin-server 副本
    - _Requirements: 1.1, 1.3_
  - [x] 7.2 实现 `projectAuditRecord`
    - 新建 `src/data/security-audit/dashboard-index.ts`，导出 `PROJECTOR_VERSION` 和 `DashboardIndexRow`；每一列只调用设计 C2 表中列出的现有函数，另算四个 `match_*` 列、`risk_level`、`status_detected`
    - _Requirements: 1.1, 1.2_
  - [x]* 7.3 编写 Property 1 的属性测试：投影与旧判断函数一致
    - **Property 1: 投影与旧判断函数一致**
    - **Validates: Requirements 1.1, 1.2**
  - [x] 7.4 实现投影存储和投影器业务逻辑
    - 端口 `DashboardIndexStore`；数据层 `dashboard-index-store.ts` 实现领取（`FOR UPDATE SKIP LOCKED`）、读取、带 revision 校验的批量写入、版本回填游标
    - 业务层 `src/business/security-audit/dashboard-projector.ts`：每次触发先做版本检查，再最多处理两批 1,000 条
    - _Requirements: 1.3, 1.4, 1.5, 1.6_
  - [x] 7.5 在 business-admin 接入投影器定时器
    - 每秒触发、不重入、`ensureReady()` 之后执行、关闭时等待；失败用 `backgroundFailure('dashboard_projection')`
    - _Requirements: 1.3_
  - [x] 7.6 编写投影器集成测试
    - 插入后一次触发内完成投影；`PROJECTOR_VERSION` 递增后全部重算；计算期间更新记录时该行不写入且重新入队；单次触发最多 2,000 条
    - _Requirements: 1.3, 1.4, 1.5, 1.6_
  - [x] 7.7 抽出逐条判断函数并保留旧路径
    - 把明细循环中的判断抽成 `matchesDashboardRecord`，汇总循环抽成可累加的 `DashboardAccumulator`
    - 旧实现重命名为 `legacyDashboard()`、`legacyDashboardRecords()`，行为不变，现有测试通过
    - _Requirements: 1.7, 1.8_
  - [x] 7.8 实现明细的 SQL 查询与未投影合并
    - 公共条件、场景、维度、风险、分类的 SQL；未投影集合查询（`LIMIT 10001`，超限退回旧路径并记录日志）
    - 计数、归并分页、展示列组装、risk review 关联、导出 `LIMIT 5001`；返回 `unprojected_count`，上限开启时返回 `total_capped`、`has_next`
    - 解析 `AUDIT_DASHBOARD_TOTAL_CAP`（`0` 或 1,000–1,000,000，默认 10,000）
    - _Requirements: 1.7, 1.9, 1.10, 1.11, 1.13, 1.14_
  - [x] 7.9 实现汇总的阶段化 SQL 与合并
    - 按设计 C4 的阶段表编写 CTE；标签返回全部计数、去重用户按用户对补查、观察起止取并；SQL 结果和未投影结果都转成 `DashboardAccumulator` 后合并输出
    - _Requirements: 1.7, 1.8, 1.13_
  - [x] 7.10 编写 Property 2 的属性测试：看板结果与参照模型一致
    - **Property 2: 看板结果与参照模型一致**
    - **Validates: Requirements 1.7, 1.8, 1.13**
  - [x]* 7.11 编写 Property 3 的属性测试：分页完整且不重复
    - **Property 3: 分页完整且不重复**
    - **Validates: Requirements 1.11**
  - [x] 7.12 编写边界测试并重跑基准
    - 导出 4,999 / 5,000 / 5,001 条；总数上限 9,999 / 10,000 / 10,001 条；未投影超过 10,000 条时退回旧路径
    - 重跑 `tests/bench-audit-records.local.ts`（20 万、100 万条）和 `tests/bench-guardrail.local.ts`，结果写入 `docs/CAPACITY_REMEDIATION_PLAN_20261221.md`
    - _Requirements: 1.9, 1.10_
  - [x] 7.13 前端明细分页支持总数上限
    - `live/security-audit.tsx`：`total_capped` 时显示"10,000+"；下一页按 `has_next ?? page*size < total` 判断；补 vitest 用例
    - _Requirements: 1.12_

- [x] 8. Checkpoint：看板投影完成
  - 运行全部安全审计测试、前端测试、两端类型检查和构建，确保通过；如有疑问向用户确认

- [x] 9. 卡住的检测记录重新领取
  - [x] 9.1 改写 `PgModerationStore.claim`
    - 使用设计 C10 的 `INSERT ... ON CONFLICT DO UPDATE ... WHERE ... RETURNING (xmax <> 0)`，阈值 30 秒由 `ModerationService` 传入
    - 重领时记录 `guardrail.request_reclaimed` 日志并计入监控 `retries`
    - _Requirements: 6.1, 6.2, 6.3_
  - [x]* 9.2 编写 Property 6 的属性测试：卡住检测的领取判定
    - **Property 6: 卡住检测的领取判定**
    - **Validates: Requirements 6.1, 6.2, 6.3**
  - [x] 9.3 编写并发重领集成测试
    - 两个请求同时重领同一条卡住记录，检测器只调用一次；已有审计记录保留；`inference-moderation` 回归测试通过
    - _Requirements: 6.4, 6.5_

- [x] 10. 审计数据分批清理
  - [x] 10.1 新增业务迁移 `0040-metric-rollup-retention.sql`
    - `CREATE OR REPLACE` `moderation_metric_rollup()`，在 `xyuno.retention='on'` 时跳过；登记迁移并刷新 service-admin-server 副本
    - _Requirements: 7.7, 7.8_
  - [x] 10.2 实现清理存储和清理任务
    - 解析 `AUDIT_RETENTION_DAYS`、`MODERATION_REQUEST_RETENTION_DAYS`（正整数，非法值抛错）
    - 数据层按设计 C11 的批次 SQL 实现；业务层控制批次、200 ms 暂停、10 分钟上限、失败批次的游标推进和 JSON 运行日志
    - _Requirements: 7.2, 7.3, 7.4, 7.5, 7.6, 7.9, 7.10_
  - [x] 10.3 在 business-admin 接入每小时清理定时器
    - 不重入、`ensureReady()` 之后执行、关闭时等待
    - _Requirements: 7.1_
  - [x] 10.4 编写 Property 7 的属性测试：清理只删过期且未被引用的记录
    - **Property 7: 清理只删过期且未被引用的记录，并级联子表**
    - **Validates: Requirements 7.2, 7.3, 7.4, 7.6**
  - [x] 10.5 编写 Property 8 的属性测试：清理不改变小时汇总
    - **Property 8: 清理不改变小时汇总**
    - **Validates: Requirements 7.7**
  - [x] 10.6 编写清理的示例测试
    - 批次大小和暂停（注入时钟）；非清理删除仍扣减小时汇总；配置校验；日志字段
    - _Requirements: 7.5, 7.8, 7.9, 7.10_
  - [x]* 10.7 运行清理容量测试
    - 1,000 万条数据上清理 1 天记录的耗时，以及清理期间护栏检测 p95；结果写入整改方案文档
    - _Requirements: 7.5_

- [x] 11. 可选的独立护栏角色与 client 连接失败重试
  - [x] 11.1 抽出 `createGuardrailRuntime`
    - 从 business-admin 组合根抽出护栏依赖的装配（Guardrail_Pool、检测器、配额、策略、监控），business-admin 改为调用它，行为不变
    - _Requirements: 5.3_
  - [x] 11.2 抽出内部令牌校验并新增 `moderationListener`
    - 从 `api/cases/archive-listener.ts` 抽出 `internalTokenAuth(token)`；新监听只挂 `registerModeration` 的 4 个路由
    - _Requirements: 5.1_
  - [x] 11.3 在 `server.ts` 新增 `moderation` 角色
    - 复用 business-admin 配置，只建 Guardrail_Pool，不启动定时器、不运行迁移；监听 `MODERATION_INTERNAL_PORT`/`_HOST`
    - _Requirements: 5.1, 5.2, 5.3_
  - [x] 11.4 编写独立角色集成测试
    - 只暴露 4 个护栏路由、没有定时器；两个实例并发同一 `operation_id` 只调用一次检测器；停掉一个实例后另一个继续处理
    - _Requirements: 5.1, 5.2, 5.4_
  - [x] 11.5 实现 client 连接失败重试
    - `src/runtime/inference-moderation.ts`：解析 `INFERENCE_MODERATION_ORIGINS` 和 `INFERENCE_MODERATION_CONNECT_RETRY`；仅对 `ECONNREFUSED`、`UND_ERR_CONNECT_TIMEOUT`、`ENOTFOUND` 用同一请求体重试一次，有多个地址时换地址
    - _Requirements: 5.5, 5.6, 5.7_
  - [x] 11.6 编写 client 重试示例测试
    - 连接被拒绝时重试并换地址；`ECONNRESET`、超时、500、格式不符不重试；开关关闭时不重试
    - _Requirements: 5.5, 5.6, 5.7_

- [x] 12. 案卷事件后台补投并发与连续领取
  - [x] 12.1 解析补投配置并参数化领取条数
    - `src/runtime/config.ts` 为 client 角色解析 `CASE_DELIVERY_BATCH`（1–100，默认 32）、`CASE_DELIVERY_CONCURRENCY`（1–16，默认 4），非法值抛错
    - `PgCaseDelivery.claim(limit = 8)` 把 `LIMIT 8` 改为参数；端口 `CaseDeliveryRepository.claim` 同步修改，现有无参调用的测试不变
    - _Requirements: 9.1, 9.2, 9.3_
  - [x] 12.2 实现按 Case_Key 分组的并发补投
    - `CaseDelivery` 构造参数增加 `{batch, concurrency, now}`；`resume()` 按设计 C12 分组、组内串行、组间并发，满批且无失败时继续领取，10 秒触发上限、20 秒发送截止
    - `confirm()` 和 `send()` 不改；`ClientCaseDelivery` 透传配置，定时器和防重入不改
    - _Requirements: 9.4, 9.5, 9.6, 9.7, 9.8, 9.9, 9.10, 9.11, 9.12_
  - [x] 12.3 编写 Property 9 的属性测试：案卷补投的调度顺序
    - **Property 9: 案卷补投的调度顺序**
    - **Validates: Requirements 9.4, 9.5, 9.6, 9.7**
  - [x] 12.4 编写补投示例和集成测试
    - 配置边界；70 条待发时一次触发领取 3 批；某批有失败时不再领取；注入时钟验证 10 秒和 20 秒截止且跳过的事件不被确认或阻塞
    - 真实 outbox 上验证租约校验、阻塞和定时器防重入；现有 `case-delivery`、`case-archive` 测试通过
    - _Requirements: 9.1, 9.2, 9.3, 9.8, 9.9, 9.10, 9.11, 9.12_
  - [x]* 12.5 运行补投吞吐基准
    - 新增 `tests/bench-case-relay.local.ts`：积压 600 条、Business 端真实 `receive`，测追平耗时、Business Admin_Pool 取连接等待；分别用 1、4、8 路并发和 1、3 个模拟节点；结果写入整改方案文档
    - _Requirements: 9.5, 9.8_

- [x] 13. 指标批次合并写入
  - [x] 13.1 实现 `PgIngestMetricsStore.applyMany`
    - 端口 `IngestMetricsStore` 新增 `applyMany(values)`；按设计 C13 用 `unnest` 多行 upsert（按键排序，`value` 用 `numeric[]`）加至多一条查询区分 `duplicate`、`stale`
    - _Requirements: 10.1_
  - [x] 13.2 改写 `IngestMetrics.receive` 为解析与写入两段
    - 解析和 `dry_run` 不变；批内键不重复时调用 `applyMany`，键重复或 `applyMany` 抛错时整批走现有逐条 `apply`，抛错时记录 `ingest_metrics_batch_fallback`
    - 按原输入顺序归并每条结果；`receiveCheckpoints`、批次上限不变
    - _Requirements: 10.1, 10.2, 10.4, 10.5, 10.6_
  - [x] 13.3 编写 Property 10 的属性测试：指标合并写入与逐条写入等价
    - **Property 10: 指标合并写入与逐条写入等价**
    - **Validates: Requirements 10.2, 10.3, 10.4**
  - [x] 13.4 编写合并写入的示例和边界测试
    - 插桩 `Database` 断言 500 条一批只有 1 条写入和至多 1 条查询；注入抛错的 `applyMany`，断言退回逐条写入后提交行和错误与参照一致；现有 ingest-metrics、user-summaries 测试通过
    - _Requirements: 10.1, 10.5, 10.6, 10.8_
  - [x]* 13.5 编写接收基准脚本
    - 新增 `tests/bench-ingest.local.ts`：500 条指标、账号摘要、账号统计各一批的耗时和语句数，修改前后对比写入整改方案文档
    - _Requirements: 10.7_

- [x] 14. 用户数据同步速率可配置
  - [x] 14.1 解析同步配置并接入组合根
    - `src/runtime/config.ts` 为 business-admin 解析 `USER_SYNC_BATCH`、`USER_SYNC_CONCURRENCY`、`USER_SYNC_INTERVAL_MS`，非法值抛错
    - `business-admin.ts` 用前两项构造 `UserSync`，用第三项替换同步定时器的 `5000`
    - _Requirements: 11.1, 11.2, 11.3, 11.4_
  - [x] 14.2 为 `UserSync.tick` 增加 45 秒截止
    - `SyncOptions` 增加 `now`；worker 取下一个账号前检查截止，超过则停止，未读取账号不调用 `failSync`
    - _Requirements: 11.5, 11.6_
  - [x] 14.3 编写同步配置和截止测试
    - 配置边界；定时器使用配置的间隔；注入时钟验证 45 秒后不再读取新账号；现有 user-sync 测试通过
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6_

- [x] 15. Final checkpoint
  - 运行全部相关测试、两端类型检查和构建；更新 `docs/CAPACITY_REMEDIATION_PLAN_20261221.md`、`docs/HIGH_CONCURRENCY_PLAN_20261221.md` 与 `docs/V4_INTEGRATION_RESEARCH_20261221.md` 的完成状态；如有疑问向用户确认

- [x] 16. 保留期在接入设置页面可配置
  - [x] 16.1 新增业务迁移 `0042-audit-retention-settings.sql`
    - 按设计 Data Models 建 `security_audit_retention_settings`（两项天数初始为 `NULL`）和 `security_audit_retention_revisions`；登记迁移并刷新 service-admin-server 副本
    - _Requirements: 12.1, 12.9_
  - [x] 16.2 实现 `PgRetentionSettingsStore` 和端口
    - 端口 `RetentionSettingsStore`：`initialize(defaults)`、`read()`、`change(input, actor)`；数据层始终用主库 `db`
    - `initialize` 只在两项为 `NULL` 时写入并记 revision 0（`system:initial`）；`change` 在一个事务内 `FOR UPDATE`、比较 revision、更新并写修改记录
    - _Requirements: 12.1, 12.2, 12.8, 12.9_
  - [x] 16.3 实现业务方法、API 和首次初始化
    - `SecurityAudit.settings()` 返回 `retention`；新增 `changeRetention()`：`root()` 权限、字段白名单、1–3,650 整数校验、`revision_conflict`
    - `src/api/security-audit/admin.ts` 增加 `PATCH /settings/retention`；本地演练模式沿用现有 409 拦截
    - 组合根构造惰性的 `ensureRetentionSettings`（写法同 `ensureTaxonomyReady`），初始化后比较环境变量并输出一次 `audit_retention_env_ignored`
    - _Requirements: 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 12.10_
  - [x] 16.4 清理任务改为每次运行读取设置
    - `RetentionJob` 构造参数改为 `settings()`；`run()` 开头读取并校验，运行中不再读取；`auditDays` 变化时清空失败批次游标；`audit_retention` 日志增加两项天数
    - 定时器和本地演练模式下不创建任务的规则不变；保存设置不触发运行
    - _Requirements: 12.17, 12.18, 12.19_
  - [x] 16.5 编写 Property 11 的属性测试：保留期设置的权限与并发
    - **Property 11: 保留期设置的权限与并发**
    - **Validates: Requirements 12.6, 12.7, 12.8, 12.9**
  - [x] 16.6 编写 Property 12 的属性测试：清理按运行开始时读到的设置执行
    - **Property 12: 清理按运行开始时读到的设置执行**
    - **Validates: Requirements 12.17, 12.19**
  - [x] 16.7 编写保留期集成测试
    - 首次初始化使用环境变量；已初始化后改环境变量不生效且输出 `audit_retention_env_ignored`；GET 返回 `retention`；本地演练模式 PATCH 返回 409；保存后不触发清理，下一次运行使用新值；现有 `audit-retention*` 测试通过
    - _Requirements: 12.2, 12.3, 12.4, 12.5, 12.10, 12.18_
  - [x] 16.8 前端新增「数据保留」面板和保留期 Dialog
    - 按设计 C16：`ListPanel` 显示两项天数和最近修改；`RetentionDialog` 用 `GuardedDialog`、`.admin-form` 双列；改小时同一 Dialog 内的确认步骤（「返回修改」「确认保存」），改大直接提交
    - 沿用 `SettingsDialog` 的提交锁、结果未知核实和 409 处理；中文文案；不新增图标
    - _Requirements: 12.5, 12.11, 12.12, 12.13, 12.14, 12.15, 12.16_
  - [x] 16.9 编写前端测试
    - vitest：确认步骤出现条件和文案、返回修改保留输入、改大直接提交；全部关闭路径（遮罩、关闭按钮、Esc、取消）在未修改、有修改、改回初始值、提交中、结果未确认时的行为；保存成功关闭不提示；重新打开按最新数据初始化；409 和结果未知；双列类名；键盘操作
    - _Requirements: 12.11, 12.12, 12.13, 12.14, 12.15, 12.16_
  - [x] 16.10 Checkpoint：保留期设置完成
    - 运行安全审计、清理、前端测试和两端类型检查与构建，确保通过；如有疑问向用户确认
    - _Requirements: 12.1, 12.17_

- [x] 17. 审计记录 `raw` 对象约束
  - [x] 17.1 新增业务迁移 `0043-audit-raw-object.sql`
    - 按设计 C17：`DO` 块统计违例，非 0 时 `RAISE EXCEPTION`（条数、最多 5 个 id、未修改说明）；否则 `ADD CONSTRAINT security_audit_records_raw_object`；登记并刷新副本
    - _Requirements: 13.1, 13.2, 13.3, 13.4_
  - [x] 17.2 调整依赖 `raw = null` 的测试并跑写入路径回归
    - `tests/split/dashboard-projector.integration.test.ts:209` 改为注入抛错的投影函数，仍断言整批回滚、队列项保留
    - 运行护栏保存、供应商同步、冻结作品、受限复核路由的现有测试，确认约束生效后全部通过
    - _Requirements: 13.5, 13.6_
  - [x] 17.3 编写 Property 13 的属性测试：`raw` 约束迁移只在无违例时生效
    - **Property 13: `raw` 约束迁移只在无违例时生效**
    - **Validates: Requirements 13.1, 13.2, 13.3, 13.4, 13.6**
  - [x] 17.4 实测 0043 在大表上的耗时
    - 用 `tests/bench-retention.local.ts` 的造数方式造 1,000 万条，测预检查和加约束的耗时及锁等待；结果写入整改方案文档，供待决策事项 P13 使用
    - _Requirements: 13.1, 13.4_
  - [x] 17.5 Checkpoint：`raw` 约束完成
    - 运行迁移、投影器和全部写入路径相关测试，确保通过；如有疑问向用户确认
    - _Requirements: 13.4, 13.5_

- [x] 18. 从新到旧回填与覆盖水位
  - [x] 18.1 新增业务迁移 `0044-audit-dashboard-time-backfill.sql`
    - `security_audit_dashboard_state` 增加 `backfill_target`、`backfill_cursor_time`、`backfill_cursor_id`、`covered_from`，旧 `backfill_cursor` 置空；登记并刷新副本
    - _Requirements: 15.1, 15.2_
  - [x] 18.2 改写 `PgDashboardIndexStore.backfill`
    - 按设计 C18：回填目标落后时重置；按 `(request_time DESC, id ASC)` 分页；同一事务推进游标和 `covered_from`；最后一页置位已完成版本；保留队列深度上限
    - _Requirements: 15.1, 15.2, 15.3, 15.7, 15.8_
  - [x] 18.3 查询端改用 `dashboardIndexServes(client, period)`
    - 明细和汇总在同一只读快照中按设计 C18 的条件判断；不满足时整体走旧路径，日志 `reason` 不变
    - _Requirements: 15.4, 15.5_
  - [x] 18.4 编写回填集成测试
    - 游标和水位逐页推进；`PROJECTOR_VERSION` 递增时重置；队列 ≥ 5,000 时不入队；最后一页置位后不再依赖水位；代码版本低于回填目标时不做任何事
    - _Requirements: 15.1, 15.2, 15.3, 15.7, 15.8_
  - [x] 18.5 编写 Property 16 的属性测试：水位分段查询与旧路径等价
    - **Property 16: 水位分段查询与旧路径等价**
    - **Validates: Requirements 15.2, 15.4, 15.5, 15.6**
  - [x] 18.6 Checkpoint：覆盖水位完成
    - 运行 `dashboard-*`、`security-audit*`、`dashboard-unprojected-queue` 测试和类型检查，确保通过；如有疑问向用户确认
    - _Requirements: 15.6_

- [x] 19. 看板投影的离线回填命令
  - [x] 19.1 实现 `src/runtime/audit-dashboard-maintenance.ts`
    - 子命令 `backfill`、`status`；`BUSINESS_ADMIN_DATABASE_URL`、连接池 2；`assertCaseSchema` 和版本检查失败时退出不写入
    - 主循环复用 `backfill()`、`projectBatch()` 和 Rollup_Builder，不限速；每 50,000 条输出进度，结束输出汇总；SIGINT/SIGTERM 在当前事务结束后以 130 退出并输出游标
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.8, 14.9, 14.10_
  - [x] 19.2 在 business-admin-server 登记命令
    - `package.json` 增加 `audit-dashboard` 脚本（写法同 `migrate`）；确认打包脚本把入口包含在发布包内
    - _Requirements: 14.1_
  - [x] 19.3 编写 Property 17 的属性测试：离线回填可断点续跑，结果与在线投影相同
    - **Property 17: 离线回填可断点续跑，结果与在线投影相同**
    - **Validates: Requirements 14.2, 14.3, 14.4, 14.7, 14.9**
  - [x] 19.4 运行离线回填基准
    - 100 万、1,000 万条：投影吞吐、预聚合构建总耗时、中断后续跑的额外开销；与在线投影器并行时的结果核对；结果写入整改方案文档
    - _Requirements: 14.2, 14.7_
  - [x] 19.5 编写离线回填示例和集成测试
    - 迁移版本不符、state 版本高于代码时退出且不写入；SIGINT 后退出码 130 且重跑续跑；进度和结束日志字段；`status` 输出
    - _Requirements: 14.5, 14.6, 14.8, 14.10_
  - [x] 19.6 Checkpoint：离线回填完成
    - 运行离线回填、投影器、预聚合相关测试和 business-admin-server 类型检查，确保通过；如有疑问向用户确认
    - _Requirements: 14.3, 14.9_

- [x] 20. 看板空闲时提高投影速度
  - [x] 20.1 实现 `DashboardActivity` 并接入 `SecurityAudit`
    - 业务层 `src/business/security-audit/dashboard-activity.ts`；`dashboard()`、`dashboardRecords()`（含导出）用 `track()` 包住存储调用；启动时刻视为最近一次请求结束
    - _Requirements: 16.1, 16.8_
  - [x] 20.2 投影器按预算运行并接入组合根
    - `DashboardProjector.tick({maxRecords, keepGoing})`：每批 1,000 条，队列短时才回填入队，保留队列深度上限
    - `config.ts` 解析 `AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS`、`AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX`，非法值启动报错；组合根每次触发计算预算和 `keepGoing`
    - _Requirements: 16.2, 16.3, 16.4, 16.5, 16.6, 16.7_
  - [x] 20.3 编写 Property 18 的属性测试与示例测试
    - **Property 18: 空闲提速的处理上限**
    - **Validates: Requirements 16.2, 16.3, 16.4, 16.7**
    - 示例：配置边界（4、5、3,600、3,601；1,999、2,000、50,000、50,001）；启动后第一次触发视为非空闲
  - [x] 20.4 在空闲提速下复测护栏基准
    - `tests/bench-guardrail.local.ts` 增加让投影器以 `AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX=10000` 持续回填的模式；目标失败 0、生成前检测 p95 ≤ 350 ms；结果写入整改方案文档，不达标时记录并向用户确认是否降低默认值
    - _Requirements: 16.2, 16.5_
  - [x] 20.5 Checkpoint：空闲提速完成
    - 运行投影器、看板和配置测试，确保通过；如有疑问向用户确认
    - _Requirements: 16.3_

- [x] 21. 看板汇总小时预聚合
  - [x] 21.1 新增业务迁移 `0045-audit-dashboard-rollup.sql`
    - 按设计 Data Models 建已构建标记、预聚合、用户出现表、变更日志及三个语句级触发器；用现有投影行的小时初始化变更日志；登记并刷新副本
    - _Requirements: 17.1, 17.2, 17.5, 17.6_
  - [x] 21.2 实现 Rollup_Builder 的存储和业务编排
    - 数据层 `dashboard-rollup-store.ts`：选候选（变更日志与版本过期，结束 2 分钟以上，水位模式下只取晚于 `covered_from` 的小时，从新到旧，咨询锁），读 `D`，有队列记录时跳过，删除重写，只删 `D`
    - 聚合复用 `baseCte` 的逐行分类，按 6 个维度选择展开、按单元与分段分组；同时写 `level='all'` 行和用户出现表
    - 业务层 `dashboard-rollup.ts`：`buildNext()` 与按时间预算运行的 `run(deadline)`
    - _Requirements: 17.1, 17.2, 17.8_
  - [x] 21.3 在 business-admin 接入 Rollup_Builder
    - 投影器定时器回调中 `projector.tick()` 之后运行；时间预算 1 秒、空闲提速时 10 秒；失败用 `backgroundFailure('dashboard_rollup')`；关闭时等待
    - _Requirements: 17.9, 17.10_
  - [x] 21.4 汇总查询合并预聚合
    - `readDashboardSummary` 按设计 C21「查询」一节：求 Live_Hour、读预聚合部分（按权限选 `level`）、Live_Hour 部分加小时条件、去重用户三部分并集、并列标签首次出现、统一排名、三方 `mergeOrdered`
    - 响应字段不变；明细不使用预聚合
    - _Requirements: 17.3, 17.4, 17.7, 17.12_
  - [x] 21.5 编写 Property 15 的属性测试：预聚合不变量
    - **Property 15: 预聚合不变量**
    - **Validates: Requirements 17.1, 17.2, 17.5, 17.6, 17.8**
  - [x] 21.6 编写变更日志触发器集成测试
    - 投影器写入、记录更新后重投影、清理在 `xyuno.retention='on'` 下的级联删除都追加对应小时；确认外键级联删除触发语句级触发器（不触发时改为行级触发器并更新设计）
    - _Requirements: 17.5, 17.6_
  - [x] 21.7 编写 Property 14 的属性测试：预聚合汇总与旧路径等价
    - **Property 14: 预聚合汇总与旧路径等价**
    - **Validates: Requirements 17.3, 17.4, 17.7**
  - [x] 21.8 编写 Rollup_Builder 示例测试
    - 时间预算与从新到旧顺序；结束不足 2 分钟的小时不构建；有队列记录的小时跳过且日志保留；注入失败时记录 `dashboard_rollup` 且汇总仍与旧路径一致
    - _Requirements: 17.1, 17.9, 17.10_
  - [x] 21.9 运行看板回归
    - 重跑 Property 2、4、5 及 `security-audit-dashboard-*`、`dashboard-*`、`risk-moderation-http`、`read-timeout-*` 测试，确保预聚合接入后全部通过
    - _Requirements: 17.4, 17.12_
  - [x] 21.10 运行汇总预聚合基准
    - `tests/bench-audit-records.local.ts` 增加预聚合场景：100 万、1,000 万条 30 天全部场景和卡片场景汇总耗时（小时全部已构建）、高峰小时重算耗时、预聚合与用户表的行数和大小；判断需求 17.11；结果写入整改方案文档，供 P14、P15 使用
    - _Requirements: 17.11_
  - [x] 21.11 Checkpoint：汇总预聚合完成
    - 运行全部安全审计测试、类型检查和构建，确保通过；如有疑问向用户确认
    - _Requirements: 17.4, 17.11_

- [x] 22. 清理相关表的 autovacuum 参数
  - [x] 22.1 新增业务迁移 `0046-audit-autovacuum.sql`
    - 按设计 C22 对 11 张表设置 `autovacuum_vacuum_scale_factor = 0.01`；登记并刷新副本
    - _Requirements: 18.1, 18.2_
  - [x] 22.2 编写迁移测试
    - 迁移后查询 `pg_class.reloptions`：含该参数的表恰为需求 18.1 列出的表，且没有其他存储参数变化
    - _Requirements: 18.1, 18.2_
  - [x] 22.3 Checkpoint：autovacuum 完成
    - 运行迁移相关测试，确保通过；如有疑问向用户确认
    - _Requirements: 18.1_

- [x] 23. 多个护栏地址必须开启连接失败重试
  - [x] 23.1 在 `moderationConnectConfig` 中增加校验
    - 地址数 ≥ 2 且 `retry` 为假时抛错，文案按设计 C23；单个地址不要求重试
    - _Requirements: 19.1, 19.2, 19.3_
  - [x] 23.2 编写 Property 19 的属性测试并更新现有用例
    - **Property 19: 护栏地址配置校验**
    - **Validates: Requirements 19.1, 19.2, 19.3**
    - 现有只设多个地址、不开重试的用例改为期望报错或补上重试开关
  - [x] 23.3 Checkpoint：配置校验完成
    - 运行 `inference-moderation`、配置相关测试，确保通过；如有疑问向用户确认
    - _Requirements: 19.1_

- [x] 24. 修复 `entries.test.ts` 的既有失败
  - [x] 24.1 恢复管理模型接口的路径解析
    - `src/api/inference/models.ts:12` 改为 `new URL('http://localhost' + path)` 后按 `split('/').filter(Boolean)` 切分；检索同类写法，只记录不顺带修改
    - _Requirements: 21.1, 21.2, 21.5_
  - [x] 24.2 测试给 Client 传入夹具的案卷对端
    - `tests/split/entries.test.ts` 创建的两个 Client 传 `caseArchivePeer: f.archivePeer`；不改 `ClientCaseDelivery.start`
    - _Requirements: 21.4, 21.5_
  - [x] 24.3 编写 Property 20 的属性测试：管理路径的冗余斜杠
    - **Property 20: 管理路径的冗余斜杠**
    - **Validates: Requirements 21.1, 21.2, 21.5**
  - [x] 24.4 在两种模式下运行 entries 和相关回归
    - 不带存档变量、带 `XYUNO_TEST_CASE_ARCHIVE=1 XYUNO_CASE_TEST_LOOPBACK=1` 各运行一次 `entries.test.ts`；运行 `case-archive`、`model-*` 和 service-admin-server 现有测试
    - _Requirements: 21.3, 21.4, 21.5_
  - [x] 24.5 Checkpoint：entries 修复完成
    - 两端类型检查通过，测试结果记录到整改方案文档 8.3 节；如有疑问向用户确认
    - _Requirements: 21.3, 21.4_

- [x] 25. 容量整改部署说明
  - [x] 25.1 编写 `xyuno-backend/docs/CAPACITY_REMEDIATION_DEPLOYMENT.md`
    - 按设计 C24 的章节：配置项、上线步骤（存量检查、迁移、离线回填、进度、续跑、完成确认）、保留期、独立护栏角色（不启用，启用与回滚，18091/18092）、client 护栏地址、监控、回滚；从整改方案文档第八节链接
    - _Requirements: 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7_
  - [x] 25.2 核对部署说明
    - 配置表逐项对照 `src/runtime/config.ts`、`inference-moderation.ts` 和 `server.ts`；命令在本地隔离库上按文档执行一遍
    - _Requirements: 20.5, 20.7_
  - [x] 25.3 Checkpoint：部署说明完成
    - 文档单独提交；如有疑问向用户确认
    - _Requirements: 20.1_

- [x] 26. Final checkpoint：第二阶段
  - 运行全部相关测试、两端类型检查和构建；更新 `docs/CAPACITY_REMEDIATION_PLAN_20261221.md` 第八节的完成状态和待决策事项；如有疑问向用户确认
  - _Requirements: 12.1, 13.4, 14.3, 15.6, 16.2, 17.4, 18.1, 19.1, 20.1, 21.3_

## Notes

- 标 `*` 的任务为可选，可以先跳过以更快完成主线。
- 每个属性测试对应设计文档中的一个 Correctness Property，至少运行 100 次。
- 第 11 组默认关闭；启用两个 moderation 实例前需要单独批准。
- 待确认的数值（D1–D6）都是配置项或常量，确认后只改默认值。
- 第二阶段的等价性属性测试（Property 14、15、16、17）和其余属性测试都不是可选项。第二阶段的 D8、D9 同样只改默认值或目标值。
- 第二阶段新增迁移后在 `services/service-admin-server` 执行 `bun install` 刷新副本。

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1", "3.1", "4.1"] },
    { "id": 1, "tasks": ["1.2", "2.2", "3.2", "4.2"] },
    { "id": 2, "tasks": ["3.3", "4.3", "5.1"] },
    { "id": 3, "tasks": ["3.4", "3.5", "4.4", "5.2"] },
    { "id": 4, "tasks": ["5.3", "5.4"] },
    { "id": 5, "tasks": ["6"] },
    { "id": 6, "tasks": ["7.1", "7.7", "9.1", "10.1", "12.1", "13.1", "14.1"] },
    { "id": 7, "tasks": ["7.2", "9.2", "9.3", "10.2", "12.2", "13.2", "14.2"] },
    { "id": 8, "tasks": ["7.3", "7.4", "10.3", "12.3", "13.3", "14.3"] },
    { "id": 9, "tasks": ["7.5", "7.8", "10.4", "10.5", "10.6", "12.4", "13.4"] },
    { "id": 10, "tasks": ["7.6", "7.9", "10.7", "12.5", "13.5"] },
    { "id": 11, "tasks": ["7.10", "7.11", "7.12", "7.13"] },
    { "id": 12, "tasks": ["8"] },
    { "id": 13, "tasks": ["11.1"] },
    { "id": 14, "tasks": ["11.2", "11.5"] },
    { "id": 15, "tasks": ["11.3", "11.6"] },
    { "id": 16, "tasks": ["11.4"] },
    { "id": 17, "tasks": ["15"] },
    { "id": 18, "tasks": ["16.1", "17.1", "18.1", "23.1", "24.1", "24.2"] },
    { "id": 19, "tasks": ["16.2", "17.2", "18.2", "23.2", "24.3"] },
    { "id": 20, "tasks": ["16.3", "17.3", "18.3", "24.4"] },
    { "id": 21, "tasks": ["16.4", "17.4", "18.4", "23.3", "24.5"] },
    { "id": 22, "tasks": ["16.5", "16.6", "16.7", "16.8", "17.5", "18.5"] },
    { "id": 23, "tasks": ["16.9", "18.6", "20.1", "21.1"] },
    { "id": 24, "tasks": ["16.10", "20.2", "21.2"] },
    { "id": 25, "tasks": ["20.3", "21.3", "21.4"] },
    { "id": 26, "tasks": ["20.4", "21.5", "21.6", "21.7", "21.8"] },
    { "id": 27, "tasks": ["20.5", "21.9", "21.10"] },
    { "id": 28, "tasks": ["21.11", "22.1"] },
    { "id": 29, "tasks": ["22.2", "19.1"] },
    { "id": 30, "tasks": ["22.3", "19.2"] },
    { "id": 31, "tasks": ["19.3"] },
    { "id": 32, "tasks": ["19.4", "19.5"] },
    { "id": 33, "tasks": ["19.6", "25.1"] },
    { "id": 34, "tasks": ["25.2"] },
    { "id": 35, "tasks": ["25.3"] },
    { "id": 36, "tasks": ["26"] }
  ]
}
```
