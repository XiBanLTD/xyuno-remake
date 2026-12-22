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

- **C**：重跑 `tests/bench-guardrail.local.ts`（4 人查明细），失败率为 0，生成前检测 p95 在 350 ms 以内。**状态**：4.6 和 4.7 的首次复测未达标；4.7 末尾"修复 U 查询后复测"在 12 个配置里 11 个达标（失败均为 0），1 个配置 p95 为 487 ms，详见该小节。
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

1. （已修复，见"修复 U 查询后复测"）缺陷：`U` 的求法需要换成不读宽行、不做大哈希的方式。可选做法：以 `security_audit_dashboard_queue` 为未投影记录的来源（再加上版本落后的少量记录），或在 `security_audit_records(request_time, id, dashboard_revision)` 上建覆盖索引使反连接只读索引。这是设计 C4 的修改，需要决定后另开任务。
2. 在此之前，4.5 对 C 的验收仍然只能靠方案 D（护栏和管理端读取分进程）达成。4.6 已测得读者在另一个进程时 p95 306 ms、失败 0。
3. 修复 1 后重跑本节两个基准，目标不变。

**复现**：

```
# 基准一
env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" USER="$USER" LANG="$LANG" XYUNO_SPLIT_ENDPOINTS=1 XYUNO_TEST_CASE_ARCHIVE=1 XYUNO_CASE_TEST_LOOPBACK=1 XINYUZHOU_TEST_PG_BIN="$(pg_config --bindir)" \
  RECORDS=200000 node --import tsx tests/bench-audit-records.local.ts   # 再用 RECORDS=1000000
# 基准二：与 4.6 相同的命令（读者在同进程），脚本会先投影 AUDIT_ROWS 条历史
```

#### 修复 U 查询后复测（commit `29405d4f`）

**结论**：明细读取的 `U` 改为读待投影队列后，4 个读者与护栏同进程时，12 个配置里 11 个达标（失败 0、生成前检测 p95 ≤ 350 ms），1 个配置（第 3 轮 `POOL=8`）p95 为 487 ms、失败 0，未达标。4.5 对 C 的验收在这台机器上基本成立，但还不能称为稳定达标：失败 0 在全部 12 个配置里都成立，p95 的余量只有 20–45 ms（307–330 ms 对 350 ms），一次未达标的原因没有定位（见下）。汇总（`dashboard`）本身仍是 2.4–3.2 s（100 万条），不在护栏基准的读取路径里，没有优化。

**改动**：

- `U` 现在是 `security_audit_dashboard_queue JOIN security_audit_records` 加原有的可见性、周期、租户和 R4 条件，按 `(request_time, id)` 排序后取 `limit+1` 条，代价随队列长度增长，与审计表大小无关。
- 投影表部分保留原来的 revision 和 projector_version 匹配，另外排除在队列中的记录（`NOT EXISTS ... queue`，走队列主键）。同一条记录既在队列里又有当前 index 行时只算一次，由 `U` 计入。
- 读取在同一个只读快照里先读 `security_audit_dashboard_state`。`projector_version` 不等于当前版本（回填中、版本升级中，或代码回退到比 state 旧的版本）时整个请求走旧路径，日志 `{"event":"dashboard_index_fallback","reason":"projector_version","unprojected":N}`，`N` 是周期和权限范围内的队列条数，是下界。原来"未投影多于上限则退回"的规则不变，日志加了 `reason:"unprojected_limit"`。
- 不变量：state 为当前版本时，每条没有当前投影的记录（index 行缺失、revision 不等于 `dashboard_revision`、或 projector_version 不等于当前版本）都在队列里。依据是 0039 触发器在 INSERT 和 revision 变化时入队，回填在把 state 置为当前版本之前把所有缺失和旧版本记录入队，投影器对记录加 `FOR SHARE`，其他事务的更新要等批次提交，更新的触发器随后把新 revision 入队。
- 核对 `projectBatch` 时发现：它在同一事务里先 `FOR SHARE` 读记录再写 index，写入时的 revision JOIN 在生产并发下不会拦下任何项，但原来的出队语句无条件删除除"被锁住"之外的所有已领取项，一旦 JOIN 拦下某项（旧测试 `the revision join drops a row whose record changed between the read and the write` 用事务内注入模拟），该项会被一并删掉，不变量就被破坏。出队语句改为只删除"记录已不存在"或"index 行已是记录当前 revision 且版本不低于当前版本"的项，被拦下的项继续留在队列里。对应的旧测试改为断言保留，再由下一轮写入。
- `tests/split/helpers/dashboard-projection.ts` 以及 records-sql、summary-sql、boundaries 三个测试里人为制造的过期 index 行（`stale_revision`、`stale_version`、删除 index 行）现在同时入队，并把 state 置为当前版本，与真实系统的不变量一致。不放宽实现：读取端不再按 index 行自行判断"过期"。新建的测试库 state 为 0，不显式置位的测试现在走旧路径（例如 `risk-moderation-http`、`read-timeout-*`），它们验证的是接口行为，结果与之前相同。
- 基准脚本 `bench-audit-records.local.ts`、`bench-guardrail.local.ts` 在投影完成后把 state 置为当前版本；`bench-guardrail.local.ts` 在每个配置开始前先投影到队列为空，使每轮 `U = 0`（脚本不运行投影器，护栏写入会让队列增长）。

**测试**：新增 `tests/split/dashboard-unprojected-queue.integration.test.ts`（7 个用例）：state 为 0 或高于当前版本时，明细、汇总和导出走旧路径，结果与旧实现一致，日志含 `reason:"projector_version"`，`unprojected_count` 等于范围内的队列条数；队列为空时结果一致、`unprojected_count` 为 0；投影后新插入的记录从队列合并，结果一致，投影后计数归零；既在队列又有当前 index 行的记录只计一次；队列不变量在插入、分批投影、更新、删除、被其他事务锁住的记录之后都成立；回填完成后队列不变量成立。回归：`security-audit*`、`dashboard-*`、`risk-moderation-http`、`read-timeout-*`、`audit-retention*`、`audit-dashboard-index-migration`、`security-audit-late-links.integration.test.mjs` 共 162 个用例，161 通过，1 个按环境变量 `XYUNO_TEST_LARGE` 跳过（100 万条的 `query_timeout` 用例，原有，未改动）；`dashboard-presence.integration.mjs` 通过；`tsc -p tsconfig.production.json --noEmit` 与 `tsc -p tsconfig.json --noEmit` 无错误。

**EXPLAIN（50 万条全部已投影，队列为空，30 天周期，`EXPLAIN (ANALYZE, BUFFERS)`）**：

| 查询 | 修复前 | 修复后 |
| --- | --- | --- |
| `U`（0 行） | `Parallel Seq Scan on security_audit_records` + `Parallel Hash Anti Join`，读 58,000 个块，临时文件读写各约 54,300 块（约 420 MB），289 ms（4.7 记录的另一次是 459 ms） | 队列空表 `Seq Scan` + 记录主键索引嵌套循环（`never executed`），0.008 ms |
| `U`，队列 2,000 条、未 ANALYZE | 不适用 | 5.4 ms（队列顺序扫描，2,000 次主键查找） |
| 投影表部分：计数上限 10,001 | 同左 | 27 ms：驱动表是 `security_audit_records` 顺序读，每行按 index 主键查找（10,001 次），无临时文件 |
| 投影表部分：取页 id（`LIMIT 20`） | 同左 | 0.06 ms：走 `security_audit_dashboard_index_time` 部分索引，再按记录主键核对 revision |
| 投影表部分：不限上限的计数（汇总用同样的 `indexFrom` 和条件） | 同左 | 83–202 ms：对 `security_audit_records` 做 `Parallel Seq Scan`（读约 58,000 块）并和 index 做 `Parallel Hash Join`，临时文件约 30 MB |
| 投影表部分，队列 2,000 条、未 ANALYZE | 不适用 | 计数上限 6.6 ms（`Merge Anti Join`），取页 0.08 ms，不限上限的计数 83 ms；队列过滤没有退化成嵌套循环 |

投影表部分的明细读取路径（计数上限、取页）走索引，没有全表扫描和临时文件。汇总路径里"不限上限的计数"仍要顺序读全部审计记录，目的只是核对 revision。这是汇总 2.4–3.2 s 的一部分原因，没有量化它的占比。可选方案（本次未做）：在 `security_audit_records` 上建 `(id) INCLUDE (dashboard_revision)` 的覆盖索引，让这个 JOIN 走仅索引扫描，不读宽行。这需要新迁移 0041，也会增加写入审计记录时的索引维护，应单独评估，所以没有放进本次修复。

**基准一：`tests/bench-audit-records.local.ts`**（单读者，无其他负载，明细上限 10,000，数据同 4.7；测试时机器负载 1.6–5.4；全部 8 项新旧结果逐项一致，`unprojected_count` 为 0）。

投影吞吐（不限速）：20 万条 6.7 s（29,806 条/秒），100 万条 43.8 s（22,814 条/秒，测试期间负载较高，比 4.7 的 30,745 条/秒慢）。

耗时（ms，旧实现 → 修复前的新实现 → 修复后的新实现，旧实现为本次重测）：

| 操作（30 天） | 20 万条 | 100 万条 |
| --- | --- | --- |
| 汇总，全部场景 | 1,372 → 649 → 585 | 9,759 → 3,879 → 3,182 |
| 汇总，卡片场景 | 1,264 → 482 → 426 | 9,526 → 2,863 → 2,427 |
| 明细第 1 页 | 1,186 → 48 → **8** | 11,093 → 692 → **12** |
| 明细第 50 页 | 1,125 → 60 → **10** | 19,847 → 924 → **14** |
| 明细，输入场景 | 1,156 → 52 → **19** | 12,978 → 719 → **35** |
| 明细，卡片场景 | 1,172 → 49 → **17** | 11,877 → 692 → **27** |
| 明细，只看风险 | 1,181 → 52 → **18** | 13,025 → 648 → **16** |
| 明细，模型 m1 | 1,015 → 51 → **18** | 9,440 → 968 → **26** |

明细在 100 万条上从 650–970 ms 降到 12–35 ms，达到 1.4 对明细的预期（< 100 ms）。汇总没有变化到预期水平：100 万条仍是 2.4–3.2 s，瓶颈在汇总聚合本身（对全部 index 行聚合并核对 revision），不是 `U`。

**基准二：`tests/bench-guardrail.local.ts`**，参数与 4.6、4.7 相同：`TURNS=35`、`SECONDS=20`、`DETECT_MS=150`、`AUDIT_ROWS=500000`、`HEAVY_READERS=4`、`GUARD_POOL=4`、`READ_TIMEOUT=8000`，读者与护栏同进程，读者开始前 `unprojected_count` 为 0，每个配置前队列已清空。共 7 次进程运行，`POOL=4` 5 次、`POOL=8` 7 次（第 6、7 次只跑 `POOL=8`）。机器为 Apple M6，12 核，负载平均 5–7.6（另有其他应用在运行），每次基准进程 CPU 在表中：

| 轮 | Admin_Pool | 失败轮次 | 生成前检测 p50 / p95 / p99 (ms) | 明细读取 p50 / p95 / max (ms) | `query_timeout` | Guardrail_Pool 等待 p95 (ms) | 基准进程 CPU | 结果 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 4 | 0 / 700 | 305 / 314 / 350 | 114 / 582 / 686 | 0 | 0.0 | 0.11 核 | PASS |
| 1 | 8 | 0 / 700 | 306 / 330 / 361 | 29 / 64 / 203 | 0 | 0.0 | 0.37 核 | PASS |
| 2 | 4 | 0 / 700 | 305 / 312 / 330 | 127 / 582 / 691 | 0 | 0.0 | 0.11 核 | PASS |
| 2 | 8 | 0 / 700 | 305 / 320 / 327 | 26 / 65 / 93 | 0 | 0.0 | 0.36 核 | PASS |
| 3 | 4 | 0 / 700 | 305 / 313 / 327 | 155 / 608 / 741 | 0 | 0.0 | 0.11 核 | PASS |
| 3 | 8 | 0 / 700 | 309 / **487** / 680 | 38 / 99 / 525 | 0 | 2.7 | 0.35 核 | **FAIL** |
| 4 | 4 | 0 / 700 | 304 / 307 / 328 | 98 / 536 / 695 | 0 | 0.0 | 0.11 核 | PASS |
| 4 | 8 | 0 / 700 | 306 / 323 / 366 | 26 / 64 / 160 | 0 | 0.0 | 0.34 核 | PASS |
| 5 | 4 | 0 / 700 | 304 / 308 / 311 | 125 / 564 / 657 | 0 | 0.0 | 0.11 核 | PASS |
| 5 | 8 | 0 / 700 | 305 / 318 / 326 | 25 / 63 / 84 | 0 | 0.0 | 0.35 核 | PASS |
| 6 | 8（单独） | 0 / 700 | 305 / 313 / 345 | 116 / 634 / 671 | 0 | 0.0 | 0.11 核 | PASS |
| 7 | 8（单独） | 0 / 700 | 305 / 308 / 314 | 136 / 596 / 654 | 0 | 0.0 | 0.11 核 | PASS |

- 与 4.7 对比（同参数）：失败轮次 0–181 / 700 降到 0 / 700（12 个配置全部为 0），`query_timeout` 8 次降到 0，p95 2.7–12.6 s 降到 307–330 ms（一次 487 ms），Guardrail_Pool 等待 p95 从 212–3,969 ms 降到 0（一次 2.7 ms），明细读取 p95 在 `POOL=8` 时从 5.9–10.2 s 降到 63–99 ms。基准进程 CPU 0.11（`POOL=4`）和 0.35 核（`POOL=8`，读者完成的次数多），4.6 是 1.1 核。
- 每个进程里第一个配置的读取更慢（p50 98–155 ms，完成 392–496 次），之后的配置 p50 约 25–38 ms，完成约 1,800–2,700 次，是缓存冷热的差别。第 6、7 次 `POOL=8` 单独跑时也是第一个配置，所以读取慢，护栏仍达标。
- 唯一未达标的是第 3 轮 `POOL=8`：p95 487 ms，p99 680 ms，失败 0，Guardrail_Pool 等待 p95 2.7 ms，同时在途轮次最多 32（其他配置 17–21），明细读取最大 525 ms。同一配置其余 4 次 p95 为 308–330 ms。该次运行时没有采样 `pg_stat_activity`，原因没有定位。负载平均当时为 6–7.1，与其他轮次相近，不能用负载解释。怀疑是同机其他进程对磁盘或 CPU 的瞬时占用，没有证据，需要在更安静的机器或线上同等配置上再测。
- 对比 `HEAVY_READERS=0` 的基线（4.7：p95 310 ms），修复后 4 个读者同进程的 p95（307–330 ms）与基线接近，增量在 0–20 ms。

**对 4.5 验收的结论**：

1. 失败 0：满足（12 个配置全部 0/700，`query_timeout` 0）。
2. 生成前检测 p95 ≤ 350 ms：12 个配置里 11 个满足（307–330 ms），1 个为 487 ms，未满足。余量窄，350 ms 与 300 ms 的检测模拟时间只差 50 ms。
3. 因此"4 个读者与护栏同进程"的方案 C 在本机上基本达标，不是稳定达标。是否仍需要方案 D（分进程），取决于对 p95 余量和偶发尖峰的要求。方案 D 的收益不变：4.6 测得读者在另一个进程时 p95 306 ms。

**限制**：基准在一台机器上，PG、基准、检测模拟器和读者都在本机，机器同时在跑其他任务。基准不运行投影器，每个配置前一次性清空队列；线上投影器每秒处理最多 2,000 条，队列通常很短，但写入突发时（例如保留清理后的回补）队列变长，`U` 的代价随之增长，超过 10,000 条仍按原规则退回旧路径。首次部署和版本升级期间，回填未完成前所有看板读取走旧路径（全量读入 JS），代价与 4.6 相同，需要在窗口期内安排回填完成。

**复现**：命令同上，基准二用 `POOL=4,8`，每轮一个进程。

### 4.8 接入链路吞吐复测（任务 13.5；案卷补投部分见任务 12.5）

**结论**：

- **指标接收（需求 10，设计 C13）**：500 条一批，每批的语句数、事务数和往返数从 500 降到 1（同版本重复的批次从 1,000 降到 2），p50 从 58–171 ms 降到 9–10 ms，每条带 7 个值（共 3,500 个值）时从 397–749 ms 降到 57–98 ms。逐值路径和合并路径的结果逐批一致。三个节点各发 500 条指标，总耗时从 80–95 ms 降到 19–24 ms，占用 Admin_Pool 的次数从 1,500 次降到 3 次。
- **账号摘要和账号统计（未改，需求 10.8）**：500 条一批仍是 500 个事务、2,000–2,500 条语句，p50 约 190–246 ms。

**机器和环境**：Apple M6，12 核，24 GiB，macOS，node v26.12.1，PostgreSQL 18.3（本机回环，`shared_buffers` 128 MB，`fsync` 和 `synchronous_commit` 开启）。机器同时在跑其他任务，开始和结束时负载平均为 6.5–7.8，所以绝对耗时偏高、抖动大；对比的两条路径在同一次运行里交替执行。PG 和基准进程都在本机，没有网络往返。

#### 4.8.1 指标和账号接收（`tests/bench-ingest.local.ts`）

**方法**：

- 每批 500 条。指标条目是 `users.daily`，每条 1 个值（500 个 `Metric_Value`）；另测每条 7 个值（3,500 个）。三种批次：`new`（键不存在）、`duplicate`（键已存储且 revision 相同）、`update`（键已存储且 revision 更低）。每种重复 15 次，另有 2 次预热不计入，表中是 p50 和 p95。
- "逐值"是修改前的路径：给 store 换上一个抛错的 `applyMany`，`IngestMetrics.receive` 退回逐条 `apply`，语句序列与旧循环相同（每个值 1 条 `INSERT … RETURNING`，没有写入的再加 1 条 `SELECT`）。"合并"是当前的 `IngestMetrics.receive`。脚本每批比较两条路径的结果，不一致就报错。
- 语句数在 `pg.Client.prototype.query` 上统计，只统计基准库；`BEGIN`、`COMMIT`、`ROLLBACK`、`SET LOCAL`、`set_config` 不算语句。事务数是 `Database.transaction` 调用数加 `Database.query` 调用数（单条自动提交各算一个事务）。往返数是发给服务器的全部查询数。
- 账号摘要和统计走 `UserSummaries.receive`（未改），只测一条路径：`new` 是账号不存在，`update` 是已存在且 revision 更低。

**500 条指标，每条 1 个值**：

| 批次 | 路径 | p50 (ms) | p95 (ms) | 语句数 | 事务数 | 往返数 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| new | 逐值 | 64.0 | 106.4 | 500 | 500 | 500 |
| new | 合并 | 9.1 | 11.0 | 1 | 1 | 1 |
| duplicate | 逐值 | 170.9 | 219.7 | 1,000 | 1,000 | 1,000 |
| duplicate | 合并 | 10.3 | 15.1 | 2 | 2 | 2 |
| update | 逐值 | 57.8 | 85.9 | 500 | 500 | 500 |
| update | 合并 | 8.6 | 11.3 | 1 | 1 | 1 |

**500 条指标，每条 7 个值（3,500 个值）**：

| 批次 | 路径 | p50 (ms) | p95 (ms) | 语句数 | 事务数 | 往返数 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| new | 逐值 | 513.8 | 857.1 | 3,500 | 3,500 | 3,500 |
| new | 合并 | 56.8 | 70.0 | 1 | 1 | 1 |
| duplicate | 逐值 | 748.9 | 1,016.2 | 7,000 | 7,000 | 7,000 |
| duplicate | 合并 | 98.2 | 136.0 | 2 | 2 | 2 |
| update | 逐值 | 396.7 | 607.8 | 3,500 | 3,500 | 3,500 |
| update | 合并 | 63.3 | 85.0 | 1 | 1 | 1 |

**500 条账号摘要和 500 条账号统计（`UserSummaries.receive`，未改）**：

| 批次 | p50 (ms) | p95 (ms) | 语句数 | 事务数 | 往返数 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 摘要 new | 228.1 | 329.9 | 2,500 | 500 | 4,000 |
| 摘要 update | 245.9 | 305.5 | 2,500 | 500 | 4,000 |
| 统计 new | 189.3 | 254.3 | 2,000 | 500 | 3,500 |
| 统计 update | 190.3 | 299.6 | 2,000 | 500 | 3,500 |

每个账号一个事务，事务里有账号级咨询锁、`SELECT … FOR UPDATE`、写入和同步请求更新等 4–5 条语句，这是需求 10.8 要求保留的，没有改。

**并发（每个节点同时发 1 批 500 条指标，每条 1 个值）**：N 个批次在同一个 `Database`（即 Admin_Pool）上同时调用 `receive`，各批租户和日期相同、`node_id` 不同。每组 25 轮（预热 2 轮不计），池里的连接先全部打开，"取连接等待"是 `Database.connect` 里 `pool.connect()` 的耗时（`observeAcquisition`），含事件循环排队。"每轮取连接次数"是一轮内取连接的总次数。

| 池 | 并发批次 | 批次 | 路径 | 总耗时 p50 / p95 (ms) | 每轮取连接次数 | 取连接等待 p95 / 最大 (ms) |
| --- | ---: | --- | --- | ---: | ---: | ---: |
| 4 | 3 | new | 逐值 | 92.9 / 103.9 | 1,500 | 0.0 / 0.3 |
| 4 | 3 | new | 合并 | 19.2 / 20.8 | 3 | 2.0 / 2.2 |
| 4 | 3 | update | 逐值 | 94.9 / 135.6 | 1,500 | 0.0 / 0.2 |
| 4 | 3 | update | 合并 | 21.4 / 28.8 | 3 | 2.2 / 3.0 |
| 4 | 8 | new | 逐值 | 206.2 / 262.7 | 4,000 | 0.4 / 28.8 |
| 4 | 8 | new | 合并 | 41.5 / 46.1 | 8 | 23.0 / 23.5 |
| 4 | 8 | update | 逐值 | 181.1 / 207.2 | 4,000 | 0.3 / 11.0 |
| 4 | 8 | update | 合并 | 43.7 / 52.3 | 8 | 24.2 / 28.1 |
| 8 | 3 | new | 逐值 | 87.1 / 106.2 | 1,500 | 0.0 / 0.1 |
| 8 | 3 | new | 合并 | 24.3 / 27.4 | 3 | 2.4 / 2.7 |
| 8 | 3 | update | 逐值 | 79.7 / 88.0 | 1,500 | 0.0 / 0.1 |
| 8 | 3 | update | 合并 | 21.1 / 23.1 | 3 | 1.8 / 1.9 |
| 8 | 8 | new | 逐值 | 134.6 / 212.0 | 4,000 | 0.0 / 0.3 |
| 8 | 8 | new | 合并 | 34.7 / 38.8 | 8 | 5.3 / 5.9 |
| 8 | 8 | update | 逐值 | 119.5 / 163.6 | 4,000 | 0.0 / 0.1 |
| 8 | 8 | update | 合并 | 39.7 / 54.9 | 8 | 6.2 / 8.2 |

读表：

- 逐值路径每条语句只占一次连接，几乎没有等待，但一轮要取 1,500–4,000 次连接，总耗时 80–260 ms。合并路径一轮只取 3 或 8 次，总耗时 19–55 ms。
- 合并路径的取连接等待（2–24 ms）高于逐值路径，原因是一个批次占一个连接 20 ms 左右：3 个批次在 4 或 8 个连接上不排队，剩下的约 2 ms 是同时构造 3 个 500 行数组的事件循环排队；8 个批次在 4 个连接上，后 4 个要等前 4 个，等待约等于一条语句的执行时间。池为 8 时 8 个批次不再排队，等待降到 5–6 ms。等待换来了更短的总耗时，没有出现失败。
- 这一项抖动大：三次运行里池 4、8 个批次的合并路径取连接等待 p95 分别为 21–31 ms、84–169 ms 和 23–24 ms（后者即上表，25 轮）。机器同时有其他任务时，批次执行变慢，排在后面的批次等待更久。

**与设计的对照**：P4 估计"每批 0.5–1 秒"，本机实测逐值路径 58–171 ms。差别来自本机没有网络往返：逐值路径每次往返约 0.11–0.17 ms（500 次共 58–64 ms）。若 PG 与 Business 之间有 0.5–1 ms 的往返，逐值路径要再加 0.25–1 秒，与估计相符（这是按往返数推算，不是实测）。合并路径只有 1–2 次往返，不随网络往返增长。C13 预期的"500 条一批 1 条写入、至多 1 条查询"成立（`new`、`update` 为 1 条，`duplicate` 为 2 条）。

**复现**（在 `xyuno-backend/services/xinyuzhou-api` 下）：

```
# 指标和账号接收
env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" USER="$USER" LANG="$LANG" XYUNO_SPLIT_ENDPOINTS=1 XYUNO_TEST_CASE_ARCHIVE=1 XYUNO_CASE_TEST_LOOPBACK=1 XINYUZHOU_TEST_PG_BIN="$(pg_config --bindir)" \
  node --import tsx tests/bench-ingest.local.ts          # REPS=15 CREPS=25 VALUES=1,7 POOL=4,8 NODES=3,8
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
