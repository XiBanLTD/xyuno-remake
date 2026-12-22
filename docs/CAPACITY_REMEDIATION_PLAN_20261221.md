# 容量风险整改方案（2026-12-21）

接续 `docs/CAPACITY_RISK_ANALYSIS_20261221.md`，为其中六项给出可执行的方案。每项按以下结构写：现状和原理、约束、方案和步骤、验证方法、需要决策的点。

- v1 路径相对 `xyuno-backend/services/xinyuzhou-api/`，前端路径相对 `xyuno-business-admin/src/`。
- 第零节先列排查中新发现的问题。按规则，旧问题只记录，不在整改里顺手修。

## 零、排查中新发现的问题

| # | 问题 | 位置 | 影响 | 处理 |
| --- | --- | --- | --- | --- |
| N1 | **审计看板的汇总也是全量扫描。** 前端汇总读的是 `/dashboard`（`live/security-audit.tsx:107`），对应 `PgAuditStore.dashboard()`。它和明细一样，把整个周期读进 JS 计算。100 万条时要 11 秒 | `src/data/security-audit/repository.ts:135-226` | 汇总和明细一起，把风险一的影响放大一倍 | 并入第一项 |
| N2 | **页面默认查看"今天"。** 默认周期是 `24h`，即当天（`live/security-audit.tsx:89-93`）。按设计流量，每天产生 100 万–300 万条审计记录，**光看当天就要 9–27 秒** | 前端 | 第一项必须在上线前完成 | 并入第一项 |
| N3 | **汇总和明细对 R4 的可见性不一致。** 明细在没有风险档案权限时隐藏 R4（`$7 OR risk_level IS DISTINCT FROM 'R4'`），汇总的 WHERE 没有这个条件。对这类账号，汇总数可能大于明细总数，而前端点击汇总数字跳转到明细时，默认两边相等。现有测试没有覆盖这种情况 | `repository.ts:62-76` 对比 `:143` | 数字对不上；R4 的条数可能通过汇总泄露给无权限的人 | **需要决定以哪边为准**。建议以明细为准，汇总也隐藏 R4 |
| N4 | **检测记录可能永久停在"进行中"。** `ModerationService.check` 先插入 `moderation_requests`（claim），在后面 `save` 时才写入完成状态。如果中途 `save` 失败（例如风险一里取连接超时），这条记录就永远是未完成。之后用同一个 `operation_id` 重试，都会得到 `pending`，被永久拒绝 | `src/business/moderation/service.ts:156-168`、`src/data/security-audit/moderation.ts` | 同一请求重试会一直失败；没有任何清理 | 需要决定，见第四项 4.4 |
| N5 | **PG 语句超时没有映射成业务错误。** PG 返回的 `57014`（语句被取消）不在 `databaseError` 的映射列表里，会变成普通的 500 错误 | `src/data/database.ts:8-34` | 第三项上线后，超时只会显示"服务异常" | 并入第三项 |

## 一、审计看板（汇总和明细）重构

### 1.1 现状和原理

- **明细 `dashboardRecords`**：
  - 在一个只读事务里，每批 1,000 条，把整个周期的记录读进 JS。
  - 逐条判断：来源、阶段、维度、风险、分类，同时计算 `total`，最后只返回一页。
  - 导出时最多 5,000 条，但为了判断是否超过 5,000，仍然要扫完整个周期。
- **汇总 `dashboard()`**：同样读完整个周期，在 JS 里算出 13 组统计。包括维度、阶段、服务、风险分布、分类、前 5 个标签、每日趋势、关联数。
- **哪些判断能放进 SQL**：
  - 能直接写成 SQL 的：可见性、周期、租户、R4，以及来源（`raw.source`/`service_code`）、模型和策略、阶段（实时检测的 `raw.direction`，或者服务代码映射）、`raw.modality`、整体风险（`dashboardRisk` 按 `risk_level` 判断）。
  - **只能用 JS 判断的**：维度是否存在、各维度的风险、整体标签和各维度标签，以及由标签得到的分类。这些都来自 `auditResultEvidence`（`src/shared/security-audit-results.ts`）和 `dashboardLabels`，需要解析 `scan_result` 和 `labels` 的多种格式。
- **已有缓存**：`security_audit_dashboard_projection` 是一张按 `dashboard_revision` 失效的投影缓存。投影是行数据的纯函数，结果确定。但目前只在读取时顺带写入，每次最多 1,000 条，而且存的是一个 jsonb 整块，SQL 无法按其中的字段过滤。
- **明细不能直接改用 `moderation_metric_facts`**：两者的时间轴、人工卡片审核是否计入、风险判断方式、分类映射、统计粒度都不同。逐项差异见 `docs/CAPACITY_RISK_ANALYSIS_20261221.md` 的子报告。改用 facts 会改变口径。

### 1.2 约束

- 口径不能变：现有测试 `tests/split/security-audit-dashboard-drill.integration.test.ts` 的断言必须全部继续成立，其中包括"汇总总数 = 明细总数""每个分类的明细数 = 矩阵计数""导出条数 = 明细总数"。
- 证据解析逻辑只保留一份，也就是 JS 函数，不在 SQL 里再实现一遍。

### 1.3 方案：投影改成结构化列，由后台提前算好；查询全部在 SQL 里完成

**第一步：新增结构化投影表**（新 migration）

```sql
CREATE TABLE business_archive.security_audit_dashboard_index (
  record_id text PRIMARY KEY REFERENCES business_archive.security_audit_records(id) ON DELETE CASCADE,
  revision bigint NOT NULL,              -- 对应 records.dashboard_revision
  projector_version int NOT NULL,        -- 解析代码版本；代码改动后整体重算
  request_time timestamptz NOT NULL, tenant_id text, account_id text,
  visible boolean NOT NULL,              -- detectionVisibility 加上排除测试数据
  r4 boolean NOT NULL,
  source text NOT NULL,                  -- card / realtime / cloud（与 dashboardSource 一致）
  manual boolean NOT NULL, work boolean NOT NULL,
  stage text,                            -- input / output / unknown；card 行为 null
  modality text, model_id text, model_version text, policy_ref text, policy_version text,
  service_code text NOT NULL,
  risk boolean NOT NULL,                 -- dashboardRisk
  technical text NOT NULL,               -- dashboardTechnicalState
  dims_present text[] NOT NULL, dims_risk text[] NOT NULL,
  labels text[] NOT NULL, categories text[] NOT NULL,
  dim_labels jsonb NOT NULL, dim_categories jsonb NOT NULL,
  invalid_scan_result boolean NOT NULL,
  linked boolean NOT NULL, card_context boolean NOT NULL, conversation boolean NOT NULL, with_content boolean NOT NULL
);
CREATE INDEX ON business_archive.security_audit_dashboard_index (request_time DESC, record_id DESC) WHERE visible;
CREATE INDEX ON business_archive.security_audit_dashboard_index (tenant_id, request_time DESC, record_id DESC) WHERE visible;
```

- 每一列都由现有的 JS 函数算出：`dashboardSource`、`dashboardStage`、`auditRequestStage`、`dashboardRisk`、`dashboardTechnicalState`、`auditResultEvidence`、`dashboardLabels`、`dashboardCategories`。算法不变，只是把结果存成可以在 SQL 里过滤的列。
- `projector_version` 解决原缓存的一个缺陷：解析代码改了，旧缓存不会失效。版本号一变，后台就逐批重算。

**第二步：后台投影器**

- 作为 business-admin 的定时任务运行，遵守单调度器规则。每秒最多处理 2,000 条。
- 处理对象是"没有索引行，或者 revision 或 `projector_version` 已经过期"的记录。
- 找这些记录要用一个高效的扫描方式：按 `first_synced_at` 和 `id` 维护水位，再加上一次性回填任务。
- 写入时附带 `WHERE` 条件，确认 revision 仍然等于当前值，这样并发更新也不会写进旧结果。
- 吞吐估算：解析单条约 10–20 µs，加上批量写入，单个进程每秒处理 5,000 条以上。设计流量下审计写入约 100–300 条/秒，余量足够。

**第三步：查询改写**

- **明细**：在 SQL 里过滤，按 `(request_time DESC, record_id DESC)` 用游标分页。
  - `total` 用 `count(*)` 在同一组条件下统计，扫描的是窄表加索引，不再把 `raw` 传到 JS。
  - 对 risk review 的关联保持现在的做法，仍然只针对当前页。
- **汇总**：13 组统计都改成 SQL 的 `GROUP BY`、`FILTER` 和 `unnest(labels)`。
- **投影器还没处理到的记录**：一般是最近几秒内写入的。对这部分沿用现在的 JS 路径，然后和 SQL 结果合并，保证**任何时候结果都和现在精确一致**。查询时会返回"未投影条数"，用于监控。

**第四步（大数据量时）：汇总预聚合，明细总数设上限**

- **汇总**：由投影器同时维护小时汇总表，例如 `security_audit_dashboard_hourly(hour, scope_key..., counters, label_counts jsonb)`。汇总改为"整小时读汇总表，两端不足一小时的部分实时算"，`moderation_metric_hourly` 已经是这个做法。
- **明细总数**：
  - **导出**只需要知道是否超过 5,000 条，`count` 加 `LIMIT 5001` 就够，口径和现在一样。
  - **页面**如果仍要精确总数，每次刷新都要计数，大数据量时会慢。改为最多统计到 10,000 条，超过就显示"10,000+"，下一页按多取一条判断。这需要前端配合，**需要你确认**。

### 1.4 性能预期

| 数据量 | 现在（明细或汇总） | 第一到第三步 | 加上第四步 |
| --- | --- | --- | --- |
| 100 万条 | 8.9 s / 11 s | 估计 0.3–1 s（只扫窄表，不读 `raw`） | 汇总 < 100 ms；明细 < 100 ms |
| 1,500 万条 | 约 130 s / 165 s | 估计 5–15 s | 同上 |

第一到第三步解决的是"每次都读大字段，在 JS 里逐条计算"。第四步解决的是"扫描量随数据量增长"。按设计流量，第四步在上线后一到两个月内就需要。

### 1.5 验证方法

1. **一致性校验脚本**：做法和工作量那次一样。造数要覆盖每一种 `scan_result` 和 `labels` 格式、各个维度、卡片记录、手工审核记录、R4、无效扫描结果、投影过期和未投影的记录。在全部筛选组合下，新旧两条路径的输出要逐字节一致。
2. 现有的 `security-audit-dashboard-drill`、`-labels`、`risk-moderation-http`、`frozen-work-audit-reconciliation` 测试全部通过。
3. 重跑 `tests/bench-audit-records.local.ts` 和 `tests/bench-guardrail.local.ts`，后者要验证 4 个人同时查明细时，对话失败率为 0。

### 1.6 需要决策

- 第四步里页面明细总数是否设上限（"10,000+"）。
- N3 中 R4 的可见性以哪边为准。

### N3 口径变更记录：汇总与明细的 R4 可见性（决策 D3，以明细为准）

- **变更前**：明细 `dashboardRecords` 对没有风险档案权限（`include_risk_profile` 为假）的请求者排除 R4；汇总 `PgAuditStore.dashboard()` 的 WHERE 没有这个条件，R4 仍计入 `total`、`risk_count`、`by_risk`、各分布和趋势。同一请求者看到的汇总数大于明细总数，R4 条数也能通过汇总被无权限者读出。
- **变更后**：`dashboard()` 的 WHERE 增加 `($7 OR risk_level IS DISTINCT FROM 'R4')`，`$7` 为 `scope.include_risk_profile===true`，与明细相同。无风险档案权限的请求者，汇总不再计入 R4，`total` 与明细总数相等；有权限者（含超级管理员）口径不变。
- **范围**：只改这一个条件。汇总所有指标都从该 WHERE 筛出的记录计算，所以一并排除 R4。其他口径没有改动。投影缓存 `security_audit_dashboard_projection` 按记录和 revision 存储，与请求者无关，汇总结果本身不缓存，不同权限的请求者不会读到彼此的结果。
- **影响**：依赖旧口径的断言要同步更新，例如 `risk-moderation-http.integration.test.ts` 中无权限账号的看板 `by_risk` 包含 R4 的断言。新增 `security-audit-dashboard-r4-visibility.test.ts` 覆盖汇总与明细相等。

## 二、`reconciled_to` 补索引

- **现状**：`security_audit_records.reconciled_to` 是指向本表的外键（0027），但没有索引。删除被引用的行时，PG 要为每一行扫描全表，确认有没有其他行指向它；对账时更新也同样要扫表。
- **方案**：新增一个 migration：

  ```sql
  CREATE INDEX security_audit_records_reconciled_to ON business_archive.security_audit_records (reconciled_to)
      WHERE reconciled_to IS NOT NULL;
  CREATE INDEX moderation_requests_created ON business_archive.moderation_requests (created_at);
  CREATE INDEX moderation_request_bindings_created ON business_archive.moderation_request_bindings (created_at);
  ```

  后两个索引是第五项清理时按时间删除的前提，放在同一个 migration 里。
- **锁表影响**：业务 migration 在一个事务里执行，不能用 `CONCURRENTLY`。建索引期间会阻塞对这几张表的写入。按现在的数据量只需要几秒，**数据量变大之前要先上**。如果到时表已经很大，就改为在维护窗口手动执行 `CREATE INDEX CONCURRENTLY`，再补一条只登记、不建索引的 migration。
- **验证**：`tests/index-audit.local.ts` 里"没有索引的外键"列表中不再出现 `reconciled_to`。对账相关测试全部通过。
- **决策**：不需要。

## 三、管理端慢查询超时

- **现状**：business-admin 的连接池没有 `statement_timeout`。一条慢查询可以一直占着连接，`57014` 也没有映射成业务错误（N5）。
- **方案**：
  1. **只对管理端的读取设上限**：在审计看板、明细、导出、列表、统计、用户聚合、工作量这些只读事务里，执行 `SET LOCAL statement_timeout = '8s'`。护栏检测、案卷写入、后台任务不受影响，因为它们本来就很短，加超时反而可能打断写入。
  2. 在 `databaseError` 中把 `57014` 映射成 `503 query_timeout`，提示"查询范围过大，请缩小时间范围或增加筛选条件后重试"。前端现有的错误提示会直接显示这句话，GET 请求会保留已经加载的数据。
  3. business-admin 的连接再加上 `idle_in_transaction_session_timeout = 30s`，防止事务异常挂起。
- **和第一项的关系**：这一项只是兜底。第一项上线前，大时间范围的查询会直接报超时，而不是让对话失败。
- **验证**：
  - 在 100 万条数据上，查 30 天明细，应该在 8 秒时返回 503 和提示文案。
  - 同时跑每秒 35 轮的护栏检测，失败率为 0。
  - 测试数据量下，现有测试全部通过。
- **决策**：超时取 8 秒是否合适。代价是第一项完成前，大范围查询看不到结果。

## 四、护栏检测与管理端隔离

### 4.1 现状

- 护栏接口只挂在 business-admin 的内部监听上（`CASE_ARCHIVE_INTERNAL_PORT`，默认 18090，见 `src/runtime/business-admin.ts:347-356`）。它和管理端共用同一个进程、同一个连接池。
- client 端只要遇到连接错误、超时（15 秒）或非 2xx，就拒绝这一轮，没有重试（`src/runtime/inference-moderation.ts:122-158`）。
- 业务端按 `operation_id` 幂等：已经完成的检测，重放时返回原结果；还在进行中的，返回 `pending`，按拒绝处理（`service.ts:156-168`）。
- 护栏路由需要的状态都在 PG 里：去重记录、请求绑定、按关联标识加的咨询锁、供应商配额票据、策略限流。进程内只有监控计数器。**所以这些路由本身可以由多个进程同时提供。** 不能多实例运行的是 business-admin 的 7 个后台任务。

### 4.2 方案对比

| 方案 | 做法 | 解决什么 | 代价 | 决策 |
| --- | --- | --- | --- | --- |
| C. 单独的连接池 | 在 business-admin 里新建一个 `guardDb`（`BUSINESS_ADMIN_GUARDRAIL_POOL_MAX`，默认 4）。`PgModerationStore`、`PgGuardrailPolicies`、实时通道的 `PgModerationQuota` 改用它 | 管理端查询再重，也抢不到护栏的连接 | 总连接数 +4；改动集中在组合根，业务代码不动 | 需要（连接预算） |
| D. 拆出独立的 `moderation` 角色 | 在 `server.ts` 新增一个角色：只挂护栏和案卷接收的内部路由，**不启动任何后台任务**。可以运行 2 个实例，由 Nginx 或者 client 的多个对端地址做故障切换 | 管理端发布不再中断对话；可以滚动发布；可以单独扩容 | 多一种部署形态；需要确认多实例规则对"无后台任务的角色"是否适用 | 需要（架构） |
| F. client 只在连接失败时重试一次 | 仅针对连接被拒绝或连接中断（请求肯定没有到达业务端）的情况，用同一个 `operation_id` 重试一次 | 发布瞬间的短暂中断 | 改了 client 行为。超时不重试，因为第一次请求可能还在执行，重试只会得到 `pending` | 需要（行为变更） |

**建议**：上线前至少做 C。如果对话可用性要求高于管理端，同时做 D 和 F：D 提供两个实例的滚动发布，F 吸收切换时的瞬时连接失败。

### 4.3 方案 D 的要点

- 新角色复用 `createBusinessAdmin` 里的护栏依赖装配：`ModerationService`、阿里云检测器、配额、监控。需要拆出一个只装配这部分的组合函数，**不包含** `cases` 的工作流、同步、审计拉取等后台任务。
- 案卷接收（`case-events`）是否一起迁过去，需要另外评估：它带有 outbox 和归档写入，同样是 DB 协调，但要核对是否依赖进程内状态。建议第一阶段只迁护栏接口。
- 两个实例都写 `ModerationMonitor`，节点标识要不同。`moderationNode()` 已经按节点区分。

### 4.4 N4"永久停在进行中"的处理（需要决策）

方案：在 `claim` 时，如果已有记录处于未完成状态，并且 `created_at` 早于"检测上限加余量"（阿里云 12 秒加配额等待最多 2 秒，取 30 秒），就允许重新领取，并再调用一次检测接口。

- 风险：会多调用一次检测接口，并留下第二条审计记录。审计记录 id 由 `id` 决定，`ON CONFLICT DO NOTHING` 会保留第一条。
- 好处：同一请求重试不再被永久拒绝。

### 4.5 验证

- **C**：重跑 `tests/bench-guardrail.local.ts`（4 人查明细），失败率为 0，生成前检测 p95 在 350 ms 以内。
- **D**：两个实例并发处理同一个 `operation_id`，只调用一次检测接口。停掉一个实例后，对话继续成功。业务端不重复写入。
- **F**：模拟业务端连接被拒绝，client 重试成功。模拟业务端超时，client 不重试。

### 4.6 方案 C 的实测（任务 4.4）：未达标

**结论**：护栏独立连接池已经隔离了连接，但同进程的 4 个读者仍然让护栏变慢。验收标准（失败 0、生成前检测 p95 ≤ 350 ms）在"读者和护栏在同一个 Node 进程"的条件下**不满足**。瓶颈是 Node 主线程，不是连接池。

**环境**：Apple M6，12 核，内存 24 GB，macOS；Node v26.12.1；PostgreSQL 18.3（Homebrew，本机回环，临时库）。基准、PG、检测模拟器和读者全在这一台机器上。测试期间机器上另有其他开发任务在跑，负载约 4–7，数字只用来比较同一次运行里的差异。

**参数**（`tests/bench-guardrail.local.ts`）：`TURNS=35`（每秒 35 轮，每轮 3 次检测，共 105 次/秒）、`SECONDS=20`（700 轮）、`DETECT_MS=150`（检测接口模拟，生成前两次检测本身占 300 ms）、`AUDIT_ROWS=500000`、`HEAVY_READERS=4`（反复调用 `dashboardRecords` 读 30 天明细）、`GUARD_POOL=4`、`READ_TIMEOUT=8000`。读者用 Admin_Pool（`POOL`），护栏用 Guardrail_Pool（`GUARD_POOL`），与 `createBusinessAdmin` 的组合一致。

**(a)(b) 读者与护栏在同一个进程（对应线上的 business-admin）**

| Admin_Pool | Guardrail_Pool | 失败的轮次 | 生成前检测 p50 / p95 / p99 | 明细读取耗时 p50 / p95 / max | `query_timeout` | Guardrail_Pool 等待 p95 | 基准进程 CPU |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 4 | 4 | 0 / 700 | 14,300 / 17,100 / 17,206 ms | 6,726 / 7,386 / 8,285 ms | 0 | 2,439 ms | 1.16 核 |
| 8 | 4 | 0 / 700 | 4,847 / 6,808 / 7,098 ms | 6,359 / 7,711 / 7,711 ms | 0 | 1,919 ms | 1.13 核 |

- 两组都不达标：p95 分别是 17.1 s 和 6.8 s，限值是 350 ms。
- 同一配置重复运行时，失败数不稳定。Admin_Pool 4 的另外几次运行：p95 11.5 s 和 13.1 s 时失败 0，p95 约 13 s 和 9.9 s 时分别失败 23 和 80 轮（共 700 轮）。失败发生在护栏取连接等待超过 5 秒上限时。明细读取没有触发 `query_timeout`：最慢一次 8.3 s，已经贴近 8 s 的上限。
- 对照：共用同一个池时 pool 4、4 个读者失败 263/700（38%），见风险分析。独立连接池后失败数降到 0–80/700，延迟没有回到可接受范围。

**为什么独立连接池不够**

| 场景 | 失败 | 生成前检测 p95 | 基准进程 CPU |
| --- | --- | --- | --- |
| 无读者（基线） | 0 | 308 ms | — |
| 同进程 1 个读者 | 0 | 307 ms | — |
| 同进程 4 个读者，Guardrail_Pool 16 | 0 | 1,183 ms（池等待 p95 44 ms） | — |
| 同进程 4 个读者，Guardrail_Pool 4 | 0–80 | 6.8–17.1 s | **1.1 核，主线程满载** |
| **4 个读者放在另一个进程**，Admin_Pool 4 | **0** | **306 ms**（p99 308 ms） | 0.04 核 |
| **4 个读者放在另一个进程**，Admin_Pool 8 | **0** | **306 ms**（p99 309 ms） | 0.03 核 |

- `dashboardRecords` 把 30 天的记录整体读进 JS 再计算（第零节 N1，第一项要改的部分）。4 个读者让 Node 主线程跑满 1 个核。护栏每次检测要在同一个线程上完成多次数据库往返，每次回包都排在读者的数据解析后面，连接被占得更久，池等待上升，最终超过 5 秒。
- 事件循环延迟没有变大（p95 19 ms，max 26 ms）。主线程不是被某一次长任务堵住，而是被持续的小任务排满。
- 读者移到另一个进程后（`HEAVY_PROCESS=1`），读者仍然完成 16 次明细读取，护栏 p95 306 ms，失败 0，Guardrail_Pool 无等待。PG 本身扛得住：Admin_Pool 4 和 8 结果相同。
- 因此达标需要先把读者的 JS 计算量降下来（第一项：结构化投影和 SQL 聚合），或者把护栏放到没有管理端读取的进程（方案 D）。仅靠方案 C 不够，Admin_Pool 调到 8 也不能解决。

**需要决策**：4.5 对 C 的验收在当前代码上不成立。可选：
1. 第一项完成后重跑本基准（`HEAVY_PROCESS` 不设置），目标不变。已在 4.7 重跑：主线程占用已降到 0.05–0.09 核，但验收仍不达标，原因换成了数据库侧的未投影集合查询。
2. 先做方案 D，让护栏所在进程不运行管理端读取。

**复现**：

```
env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" USER="$USER" LANG="$LANG" XYUNO_SPLIT_ENDPOINTS=1 XYUNO_TEST_CASE_ARCHIVE=1 XYUNO_CASE_TEST_LOOPBACK=1 XINYUZHOU_TEST_PG_BIN="$(pg_config --bindir)" \
  TURNS=35 SECONDS=20 DETECT_MS=150 AUDIT_ROWS=500000 HEAVY_READERS=4 POOL=4,8 GUARD_POOL=4 READ_TIMEOUT=8000 \
  node --import tsx tests/bench-guardrail.local.ts   # 加 HEAVY_PROCESS=1 把读者放到子进程
```

每个配置输出 `PASS` 或 `FAIL`（失败轮次非 0 或 p95 超过 `P95_LIMIT`，默认 350 ms），有失败时进程退出码为 1。

### 4.7 看板投影后复测（任务 7.12）：4.5 验收仍未达标

**结论**：看板读取已经改成读投影表，结果与旧实现逐字段一致，明细比旧实现快 9–33 倍，汇总快 2.7–4.5 倍。但 4 个读者与护栏同进程时，验收（失败 0、生成前检测 p95 ≤ 350 ms）仍然不满足。Node 主线程不再是瓶颈（基准进程 0.05–0.09 核，4.6 是 1.1 核），瓶颈换成了 PostgreSQL 里的"未投影集合"查询（设计 C4 的 `U`）：它对 `security_audit_records` 做全表顺序扫描，并且排序和哈希反连接写临时文件，4 个读者同时跑时占满磁盘和 WAL，护栏提交排在后面。

**环境**：Apple M6，12 核，内存 24 GB，macOS 27.0；Node v26.12.1；PostgreSQL 18.3（Homebrew，本机回环，临时库）。基准、PG、检测模拟器和读者全在这一台机器上。测试期间机器上另有其他开发任务，负载平均 3–7，数字用于比较同一次运行里的新旧差异，护栏的几次运行之间波动很大（见下表）。

**边界测试**（`tests/split/security-audit-dashboard-boundaries.test.ts`，默认值规模，经 `securityAuditAdmin` 处理函数，3 个用例全过，约 24 s）：

| 场景 | 数据 | 结果 |
| --- | --- | --- |
| 导出 4,999 / 5,000 条 | 全部已投影；每 50 条缺 1 条投影 | 成功，`record_count` 等于条数，CSV 与旧实现逐字符相同 |
| 导出 5,001 条 | 同上 | 422 `export_limit_exceeded`，文案"导出最多支持 5000 条，请缩小筛选范围。"，与旧实现一致 |
| 明细 9,999 / 10,000 / 10,001 条（默认上限 10,000） | 同上 | `total` 为 9,999 / 10,000 / 10,000；`total_capped` 为 假 / 假 / 真；`has_next` 在第 1、99、100、101、102 页（每页 100 条）与条数一致；页内记录与旧实现相同；`unprojected_count` 为 0 或 n/50 |
| 未投影 10,000 条 | 全部未投影 | 合并，不写 `dashboard_index_fallback` 日志，结果与旧实现一致 |
| 未投影 10,001 条 | 全部未投影 | 退回旧路径，每个请求一条 `dashboard_index_fallback`（`unprojected=10001`），结果与旧实现一致；导出同样退回，仍返回 422 |

造数是一条 `INSERT ... SELECT generate_series`，再用 `projectBatch(1000)` 投影：9,999–10,001 条约 1.0–1.7 s（其中 10,001 条的全部投影那一次为 6.7 s，与其他次不同，原因未查），4,999–5,001 条约 0.5 s。

**基准一：`tests/bench-audit-records.local.ts`**。脚本现在依次测旧实现（`legacyDashboard`、`legacyDashboardRecords`，预热一次后测一次）、投影全部记录（`projectBatch(1000)` 循环到队列空，计时）、新实现（预热一次后取 3 次中位数），最后逐项断言新旧结果一致（明细总数只差上限）。数据为 30 天内的合成记录，明细上限 10,000，单个读者，无其他负载。

投影吞吐（不限速的批处理循环；定时任务按设计限速 2,000 条/秒）：

| 数据量 | 投影耗时 | 吞吐 | 每 1,000 条一批 |
| --- | --- | --- | --- |
| 20 万 | 7.0 s | 28,585 条/秒 | 35 ms |
| 100 万 | 32.5 s | 30,745 条/秒 | 33 ms |

耗时（ms，旧 → 新）：

| 操作（30 天） | 20 万条 | 100 万条 |
| --- | --- | --- |
| 汇总，全部场景 | 1,773 → 649（2.7×） | 10,822 → 3,879（2.8×） |
| 汇总，卡片场景 | 2,174 → 482（4.5×） | 11,839 → 2,863（4.1×） |
| 明细第 1 页 | 1,604 → 48（33×） | 9,338 → 692（13×） |
| 明细第 50 页 | 1,569 → 60（26×） | 12,023 → 924（13×） |
| 明细，输入场景 | 1,606 → 52（31×） | 9,817 → 719（14×） |
| 明细，卡片场景 | 1,211 → 49（25×） | 9,398 → 692（14×） |
| 明细，只看风险 | 1,428 → 52（27×） | 9,206 → 648（14×） |
| 明细，模型 m1 | 1,508 → 51（30×） | 8,666 → 968（9×） |

新实现没有达到 1.4 的预期（100 万条汇总和明细均 < 100 ms）。20 万条明细约 50 ms，100 万条 650–970 ms，汇总 2.9–3.9 s。

**基准二：`tests/bench-guardrail.local.ts`**，参数同 4.6：`TURNS=35`、`SECONDS=20`、`DETECT_MS=150`、`AUDIT_ROWS=500000`、`HEAVY_READERS=4`、`GUARD_POOL=4`、`READ_TIMEOUT=8000`，`POOL=4` 和 `8` 各一次，读者与护栏同进程。脚本现在在加压前把 50 万条历史投影完（14–17 s，约 34,000 条/秒），读者的明细上限为 10,000，开始前先读一次确认 `unprojected_count`。共跑 3 轮：

| 轮 | Admin_Pool | 失败轮次 | 生成前检测 p50 / p95 / p99 (ms) | 明细读取 p50 / p95 / max (ms) | `query_timeout` | Guardrail_Pool 等待 p95 (ms) | 基准进程 CPU |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 4 | 149 / 700 | 996 / 11,820 / 13,750 | 1,935 / 10,044 / 10,139 | 3 | 3,675 | 0.05 核 |
| 1 | 8 | 149 / 700 | 1,532 / 6,425 / 8,264 | 1,862 / 7,950 / 8,089 | 1 | 1,356 | 0.07 核 |
| 2 | 4 | 0 / 700 | 311 / 6,025 / 6,693 | 1,297 / 4,459 / 7,109 | 0 | 907 | 0.09 核 |
| 2 | 8 | 134 / 700 | 3,505 / 12,641 / 13,560 | 2,112 / 5,879 / 6,060 | 0 | 3,969 | 0.05 核 |
| 3 | 4 | 0 / 700 | 311 / 2,700 / 5,541 | 1,335 / 5,938 / 6,806 | 0 | 212 | 0.07 核 |
| 3 | 8 | 181 / 700 | 1,235 / 9,699 / 12,146 | 1,985 / 10,179 / 10,858 | 4 | 3,056 | 0.05 核 |

- 6 个配置全部 `FAIL`：p95 为 2.7–12.6 s（限值 350 ms），失败 0–181 轮。与 4.6 的同进程结果（失败 0–80，p95 6.8–17 s）相比没有实质改善。
- 同一轮里 `POOL=8` 排在 `POOL=4` 之后，此时库里已有上一个配置写入的约 2,100 条未投影审计记录，读者每次还要把它们读进 JS 合并（探针 `unprojected 2100`）。这是基准里没有运行投影器造成的，线上投影器会在 60 s 内清掉它们，但不影响结论：`POOL=4` 的 `unprojected 0` 也不达标。
- 对照：同一参数、`HEAVY_READERS=0`、`POOL=4`，失败 0，生成前检测 p50 307 / p95 310 / p99 322 ms。投影后的写入没有拖慢护栏。

**瓶颈定位**：

- 在 `POOL=4` 的一次运行里每 100 ms 采样 `pg_stat_activity`，活动后端约 2,870 个样本（前 14 类），其中读者的"未投影集合"查询（`queryUnprojected`，带 `dashboardProjectionColumns` 的 `SELECT id,request_time::text,...`）占约 2,350 个，其中 1,788 个在等 `IO:BuffileWrite`（临时文件写入）。护栏的 `COMMIT` 和 `moderation_requests` 写入有约 290 个样本在等 `WALWrite`。
- 同一条查询在 50 万条、全部已投影（结果 0 行）的库上单独 `EXPLAIN (ANALYZE,BUFFERS)`：`Parallel Seq Scan on security_audit_records`（读 58,332 个块，含大字段 `raw`）加 `Parallel Hash Anti Join`，临时文件读写各约 54,000 个块（约 420 MB），耗时 459 ms，返回 0 行。设计 C4 假设走时间索引，实际上周期覆盖全部记录，优化器选了全表扫描。保留期 180 天时，30 天只占约 1/6，但仍要顺序读这 30 天的全部宽行。
- 它每次明细和汇总请求都会执行，与命中多少条无关，所以单个读者在 100 万条上也要 650 ms 以上，4 个读者并发时临时文件写入和 WAL 竞争把护栏拖到秒级。

**已知差距和建议（未修改 `src`）**：

1. 缺陷：`U` 的求法需要换成不读宽行、不做大哈希的方式。可选做法：以 `security_audit_dashboard_queue` 为未投影记录的来源（再加上版本落后的少量记录），或在 `security_audit_records(request_time, id, dashboard_revision)` 上建覆盖索引使反连接只读索引。这是设计 C4 的修改，需要决定后另开任务。
2. 在此之前，4.5 对 C 的验收仍然只能靠方案 D（护栏和管理端读取分进程）达成。4.6 已测得读者在另一个进程时 p95 306 ms、失败 0。
3. 修复 1 后重跑本节两个基准，目标不变。

**复现**：

```
# 基准一
env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" USER="$USER" LANG="$LANG" XYUNO_SPLIT_ENDPOINTS=1 XYUNO_TEST_CASE_ARCHIVE=1 XYUNO_CASE_TEST_LOOPBACK=1 XINYUZHOU_TEST_PG_BIN="$(pg_config --bindir)" \
  RECORDS=200000 node --import tsx tests/bench-audit-records.local.ts   # 再用 RECORDS=1000000
# 基准二：与 4.6 相同的命令（读者在同进程），脚本会先投影 AUDIT_ROWS 条历史
```

## 五、审计相关表的保留和分区

### 5.1 依赖关系（决定了哪些数据能删）

| 数据 | 谁会读旧数据 | 删了会怎样 |
| --- | --- | --- |
| `moderation_requests` 和 `moderation_request_bindings` | 只在同一个请求 ID 重放时用到（`operation_id` 包含请求 ID） | 超过重放窗口后删除，没有影响。建议保留 **7 天** |
| `security_audit_records` | 审计看板和明细（周期最长 90 天）、用户风险档案（**看起来没有时间下限**）、风险复核和告警的关联、供应商对账 | 用户风险档案会只反映保留期内的数据；还挂着风险复核或告警的记录不能删 |
| `moderation_metric_facts` | metrics 看板（最长 90 天） | **删除 facts 会通过触发器扣减小时汇总表**（0029 的 `moderation_metric_rollup`），历史统计会被一起抹掉 |
| 投影、迟到关联 | 随审计记录级联删除 | 自动跟随 |

### 5.2 方案

1. **先补索引**：完成第二项。
2. **按天分批清理**：由 business-admin 每小时运行一次清理任务，单调度器。每批最多 5,000 行，批与批之间稍作停顿，避免长时间持锁。
   - `moderation_requests` 和 `bindings`：按 `created_at` 清理，超过 7 天的删除。
   - `security_audit_records`：按 `request_time` 清理，超过保留期的删除，**但排除**被未结风险复核、未关闭告警或 `reconciled_to` 引用的记录。
   - `moderation_metric_facts`：随审计记录级联删除。**这时必须让小时汇总表不被扣减**：可以在清理事务里设一个会话变量，例如 `xyuno.retention=on`，让 `moderation_metric_rollup` 识别后跳过；也可以在清理前先把要删除的小时段标记为"已归档"。这需要改触发器，属于 migration。
3. **分区（按需再做）**：
   - 按月分区的前提是主键包含时间列。但现在 `ON CONFLICT(id)` 的写入、`reconciled_to` 自引用外键，以及投影和迟到关联两张表的外键，都依赖单列 `id`，改动范围很大。
   - **建议**：先做分批清理，并实测清理速度，例如在 1,000 万条数据上删除 1 天的记录要多久。如果清理赶不上写入，或者 VACUUM 压力过大，再评估分区。
4. **精简 `raw`（可选）**：去掉审核和统计都用不到的字段。这会影响证据完整性，需要合规同意。

### 5.3 需要决策

- 审计明细的保留期。可以参考《网络安全法》第二十一条"留存相关的网络日志不少于六个月"，**需要合规确认是否适用、按多久执行**。按设计流量，保留 6 个月约需 2 TB。
- 用户风险档案只看保留期内的数据，这个口径变化是否接受。
- 清理时小时汇总表"保留不扣减"的做法，需要改 0029 的触发器。

### 5.4 验证

- 造 30 天数据，清理 7 天前的记录。确认被引用的记录保留、小时汇总表不变、metrics 看板在 90 天范围内的统计不变。
- 测量清理速度，并观察清理期间护栏检测的 p95。

## 六、SN、经销商额度和 V4 节点规划

### 6.1 现状（V4 代码，只读）

- 单节点默认同时运行 15 路生成，同一模型最多 8 路，每个账号 1 路。
- 网关上每个 SN 同时只能跑 1 路。经销商额度另外限制总并发，历史记录里是 10。
- 任务 WS 每个 chat 进程最多 256 条。
- 单节点四个角色都是单进程，节点数据库独立。V4 文档没有给出多实例方案。

### 6.2 规划公式

```
需要的并发生成数 C = 峰值轮次/秒 × 平均每轮时长（秒）
需要的 SN 数     ≥ C（每个 SN 同时 1 路）
各经销商额度之和  ≥ C
节点数 N        ≥ C ÷ 每节点主模型并发上限（默认 8，可调到 63）
                 且 ≥ 峰值同时在线 ÷ 单节点实测可承载的在线人数
```

按设计值（每秒 35 轮，每轮 8 秒），C = 280。要达到这个规模：

- **至少 280 个 SN**。现在记录里是 30 个。
- 各经销商额度合计至少 280。
- 节点数取决于参数配置：调到上限时约 5 个，默认配置下 35 个。

真实的每轮时长需要从 V4 的网关记录里统计。V4 记录中上游执行时间 p50 约 2 秒、p95 约 3 秒；但端到端的等待主要花在排队上，所以每轮时长应以线上实测为准。

### 6.3 下一步

1. **商务确认**：计划采购多少个 SN；按经销商怎么分配；每个经销商部署几个节点；节点硬件规格。
2. **V4 单节点压测**（需要你同意在 V4 仓库里运行）：
   - 在目标硬件上，用模拟模型上游（固定延迟加流式输出）逐级加压。
   - 记录指标：每节点能承载的同时在线人数、心跳、发现页、对话轮次每秒、WS 条数，以及节点 PG 的连接数和 CPU。
   - 历史记录显示，2 核机器上 250 个活跃用户就出现了文件描述符耗尽。
3. **v1 侧**：节点数不影响 v1 的护栏负载，因为它只取决于总轮次。但每个节点都要有一份接入凭据，需要在连接管理里规划凭据数量和轮换。

## 七、执行顺序和工作量

| 顺序 | 事项 | 前置条件 | 估计工作量 |
| --- | --- | --- | --- |
| 1 | 第二项：补索引 | 无 | 0.5 天 |
| 2 | 第三项：慢查询超时，加上 N5 的错误映射 | 确认 8 秒 | 0.5–1 天 |
| 3 | 第四项 C：护栏单独连接池 | 确认连接预算 | 0.5–1 天 |
| 4 | 第一项第一到第三步：结构化投影和 SQL 查询 | 确认 N3 | 3–5 天，含一致性校验 |
| 5 | 第五项：清理任务和触发器调整 | 确认保留期 | 2–3 天 |
| 6 | 第一项第四步：汇总预聚合，明细总数设上限 | 确认"10,000+" | 2–3 天，含前端 |
| 7 | 第四项 D 和 F，以及 N4 | 架构决策 | 3–5 天 |
| 8 | 第六项：SN 和节点规划，V4 压测 | 商务信息，V4 授权 | 视情况 |
