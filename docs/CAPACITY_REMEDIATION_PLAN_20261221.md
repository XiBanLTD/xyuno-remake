# 容量风险整改方案（2026-12-21）

接续 `docs/CAPACITY_RISK_ANALYSIS_20261221.md`，为其中六项给出可执行的方案。每项按以下结构写：现状和原理、约束、方案和步骤、验证方法、需要决策的点。

- v1 路径相对 `xyuno-backend/services/xinyuzhou-api/`，前端路径相对 `xyuno-business-admin/src/`。
- 第零节先列排查中新发现的问题。按规则，旧问题只记录，不在整改里顺手修。
- **完成状态（2026-12-22）**：第一到第四项、第五项的分批清理、N1–N5 已按 spec `capacity-remediation`（`.kiro/specs/capacity-remediation/`）实施，提交区间 `fc23d7ab..02b26b98`。第五项的分区和 `raw` 精简、第六项未做。逐项状态和待决策事项见第八节。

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
- **D**：两个实例并发处理同一个 `operation_id`，只调用一次检测接口。停掉一个实例后，对话继续成功。业务端不重复写入。**状态**：`moderation` 角色已实现（`978814b0`），多实例集成测试覆盖以上三点（`02b26b98`）。部署中未启用，启用两个实例需要单独批准。
- **F**：模拟业务端连接被拒绝，client 重试成功。模拟业务端超时，client 不重试。**状态**：已实现（`87abcea0`），默认关闭，示例测试见 `6949cbad`。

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

### 4.8 接入链路吞吐复测（任务 12.5、13.5）

**结论**：

- **指标接收（需求 10，设计 C13）**：500 条一批，每批的语句数、事务数和往返数从 500 降到 1（同版本重复的批次从 1,000 降到 2），p50 从 58–171 ms 降到 9–10 ms，每条带 7 个值（共 3,500 个值）时从 397–749 ms 降到 57–98 ms。逐值路径和合并路径的结果逐批一致。三个节点各发 500 条指标，总耗时从 80–95 ms 降到 19–24 ms，占用 Admin_Pool 的次数从 1,500 次降到 3 次。
- **账号摘要和账号统计（未改，需求 10.8）**：500 条一批仍是 500 个事务、2,000–2,500 条语句，p50 约 190–246 ms。
- **案卷补投（需求 9，设计 C12）**：Business 单条处理前有 20 ms 延迟时，批次 32、4 路并发把 600 条的积压 3.9 秒追平（155 条/秒），与设计的约 4 秒、约 150 条/秒一致；旧行为（每 2 秒一批 8 条、逐条发送）实测 148 秒、4.05 条/秒。三个节点各积压 600 条（共 1,800 条）时，4 路并发 3.8–4.4 秒追平，Admin_Pool 为 4 和 8 时都没有失败。
- 8 路并发在 20 ms 延迟下约 2 秒追平（287–300 条/秒），Business 端的 `receive` p95 为 6–11 ms；3 个节点叠加时 Business 同时有 24 个 `receive` 在途，Admin_Pool 为 4 时取连接等待 p95 6.9 ms、最大 93 ms，为 8 时 p95 3.8 ms、最大 55 ms。没有出现失败，也没有超过 5 秒的连接超时。

**机器和环境**：Apple M6，12 核，24 GiB，macOS，node v26.12.1，PostgreSQL 18.3（本机回环，`shared_buffers` 128 MB，`fsync` 和 `synchronous_commit` 开启）。机器同时在跑其他任务，开始和结束时负载平均为 5–10（指标基准 6.5–7.8，补投基准 7.3–10.4），所以绝对耗时偏高、抖动大；对比的两条路径在同一次运行里交替执行。PG、Business 和 Client 都在本机，没有网络往返，也没有 TLS 和通信节点。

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

#### 4.8.2 案卷补投吞吐（`tests/bench-case-relay.local.ts`）

**方法**：

- Business 端是真实的接收路径：`caseListener`（HTTP，`POST /internal/v1/case-events`）→ `CaseService.receive` → `PgCaseStore.receive`，在独立的 `Database` 上，连接池为 Admin_Pool（4 或 8）。每次运行新建一个池并先打开全部连接。
- 每个节点是一个独立的 Client 库：自己的 outbox、`PgCaseDelivery`、`CaseDelivery`（经 `caseHttp` 发给 Business），Client 连接池为默认的 4。节点之间的案卷 ID 和版本号区间不重叠，共用一个 PG 实例和一个 Business。每个节点积压 600 条：每个案卷 2 条（`pending`、`approved`，版本相邻），共 300 个案卷。3 个节点时总共 1,800 条。
- 触发：脚本调用 `CaseDelivery.resume()`，按 2 秒网格排触发、不重叠，第一个触发立即开始。"追平耗时"是第一个触发开始到全部 outbox 行确认为止，因此不含真实定时器到第一个 2 秒刻度的等待（平均再加约 1 秒）。每组重复 3 次，表中是中位数，括号是范围。每次运行结束后核对 Business 的 `received_events` 里有全部事件。
- 延迟：在 Business 处理器里、`receive` 之前加固定延迟（`sleep`，不占连接），模拟网络和网关。0 ms 是本机回环的实际成本，20 ms 是设计 C12 的假设值。
- 对照："旧 8/1"是修改前的行为：每次触发只领一次、每次 8 条、逐条发送（用只领一次的 repository 子类实现）。旧行为每次触发只处理 8 条，所以脚本默认只跑 5 个触发，按每触发 8 条外推到 600 条。另外完整跑了一次（20 ms，1 个节点，池 4）：75 个触发，148 秒，与外推值 148 秒相同。
- 新行为 `32/1`、`32/4`、`32/8` 分别是批次 32 配 1、4、8 路并发；`32/4` 是新默认值。

**延迟 20 ms**（设计 C12 的假设）：

| 节点 | Admin_Pool | 批次/并发 | 追平耗时 (s) | 总条/秒 | 触发数 | Business `receive` p95 (ms) | Business 同时 `receive` 峰值 | 取连接等待 p95 / 最大 (ms) |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 4 | 旧 8/1 | 148（外推，完整实测 148） | 4.05 | 75 | 7.1 | 1 | 0.1 / 0.1 |
| 1 | 4 | 32/1 | 16.8（16.7–17.6） | 35.7 | 2 | 4.5 | 1 | 0.0 / 6.7 |
| 1 | 4 | 32/4 | 3.9（3.9–4.1） | 155 | 1 | 5.5 | 4 | 0.0 / 14.6 |
| 1 | 4 | 32/8 | 2.1（2.1–2.1） | 287 | 1 | 8.4 | 8 | 4.1 / 57.3 |
| 1 | 8 | 旧 8/1 | 148（外推） | 4.05 | 75 | 6.4 | 1 | 0.0 / 0.1 |
| 1 | 8 | 32/1 | 16.6（16.6–16.6） | 36.1 | 2 | 3.4 | 1 | 0.0 / 1.1 |
| 1 | 8 | 32/4 | 3.8（3.8–3.8） | 158 | 1 | 4.0 | 4 | 0.0 / 1.0 |
| 1 | 8 | 32/8 | 2.0（2.0–2.0） | 300 | 1 | 6.5 | 8 | 0.0 / 0.1 |
| 3 | 4 | 旧 8/1 | 148（外推） | 12.1 | 75 | 17.7 | 3 | 0.0 / 0.1 |
| 3 | 4 | 32/1 | 16.7（16.5–17.7） | 108 | 2 | 4.6 | 3 | 0.0 / 0.3 |
| 3 | 4 | 32/4 | 4.4（4.2–4.5） | 408 | 1 | 11.4 | 12 | 4.1 / 253 |
| 3 | 4 | 32/8 | 2.2（2.0–2.2） | 828 | 1 | 10.6 | 24 | 6.9 / 93.0 |
| 3 | 8 | 旧 8/1 | 148（外推） | 12.1 | 75 | 3.7 | 3 | 0.0 / 0.1 |
| 3 | 8 | 32/1 | 16.5（16.5–16.7） | 109 | 2 | 3.9 | 3 | 0.0 / 0.4 |
| 3 | 8 | 32/4 | 3.8（3.8–4.0） | 475 | 1 | 6.2 | 12 | 2.6 / 50.9 |
| 3 | 8 | 32/8 | 2.0（1.9–2.1） | 916 | 1 | 7.4 | 24 | 3.8 / 55.2 |

3 个节点时"总条/秒"是 1,800 条除以追平耗时；每个节点自己的速率与 1 个节点时相同。"旧 8/1"每个节点每 2 秒 8 条，不随节点数增加。全部配置失败 0。32/1 在 20 ms 下需要 2 个触发：第一个触发在 10 秒上限处停止领取，余下的在下一个 2 秒刻度继续。

**延迟 0 ms**（本机回环的实际成本；Business 单条 `receive` p95 约 1–10 ms）：

| 节点 | Admin_Pool | 批次/并发 | 追平耗时 (s) | 总条/秒 | Business `receive` p95 (ms) | Business 同时 `receive` 峰值 | 取连接等待 p95 / 最大 (ms) |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 4 | 旧 8/1 | 148（外推） | 4.05 | 2.8 | 1 | 0.0 / 0.0 |
| 1 | 4 | 32/1 | 0.66 | 910 | 1.2 | 1 | 0.0 / 0.1 |
| 1 | 4 | 32/4 | 0.39 | 1,524 | 2.3 | 4 | 0.0 / 0.1 |
| 1 | 4 | 32/8 | 0.50 | 1,205 | 5.7 | 8 | 2.5 / 13.2 |
| 1 | 8 | 32/4 | 0.29 | 2,037 | 1.6 | 4 | 0.0 / 0.0 |
| 1 | 8 | 32/8 | 0.26 | 2,322 | 3.4 | 8 | 0.0 / 0.0 |
| 3 | 4 | 32/4 | 0.75 | 2,408 | 4.7 | 12 | 2.6 / 8.3 |
| 3 | 4 | 32/8 | 0.78 | 2,300 | 10.3 | 24 | 8.3 / 22.5 |
| 3 | 8 | 32/4 | 0.76 | 2,372 | 3.9 | 12 | 0.2 / 6.3 |
| 3 | 8 | 32/8 | 0.86 | 2,100 | 10.0 | 24 | 5.8 / 92.3 |

（0 ms 的其余行：`32/1` 1 节点池 8 为 0.54 秒，3 节点池 4、8 为 1.02、1.23 秒；旧 8/1 的追平耗时和条/秒与 20 ms 相同。）本机上 Business 每条只需 1–3 ms，8 路并发在 1 个节点、池为 4 时比 4 路慢（0.50 对 0.39 秒），原因是 8 个事务争 4 个连接，取连接等待 p95 2.5 ms；池为 8 时 8 路最快（0.26 秒）。

**与设计 C12 的对照**：

| 项 | 设计预估 | 实测 |
| --- | --- | --- |
| 32/4，Business 单条 20 ms，1 个节点 | 约 180 条/秒（4 ÷ 22 ms），受 10 秒上限约束后平均约 150 条/秒 | 155–158 条/秒 |
| Business 中断 5 分钟、积压 600 条 | 约 4 秒追平 | 3.8–3.9 秒（1 个节点），3 个节点各 600 条时 3.8–4.4 秒 |
| 旧行为 | 每 2 秒 8 条，约 4 条/秒；600 条约 2.5 分钟（P2） | 4.05 条/秒，148 秒（2.5 分钟） |
| 8 路并发 | 未估 | 287–300 条/秒，约 2 秒追平 |

实测比 180 条/秒的上界低：4 路 ÷ 155 条/秒，每条约 26 ms，比 22 ms 多约 4 ms，来自 `acknowledge`（一个带行锁的短事务）和更长的 HTTP 往返。

**对需求 9.5、9.8 和连接占用的观察**：

- 需求 9.8（满批连续领取）成立：32/4 的触发数为 1，600 条在一个触发里领完（按 600 ÷ 32 是 19 次领取，脚本没有单独记录领取次数），没有等下一个 2 秒刻度；32/1 在 20 ms 下被 10 秒上限截断，需要第二个触发。
- Business 端每个节点最多同时有 `concurrency` 个 `receive`，3 个节点 8 路时峰值正是 24。Admin_Pool 为 4 时多出的在途请求在池里排队，p95 等待 6.9 ms，最大 93 ms，没有请求失败，也没有触到 5 秒连接超时。32/4 的 3 节点池 4 出现过一次 253 ms 的最大值（3 轮中的 1 轮），其余轮次在 10 ms 以内；原因没有定位，机器当时负载为 7–10。
- Client 端不是瓶颈：发送期间不占连接，只有 `claim` 和 `acknowledge` 占连接，Client 连接池 4 时取连接等待 p95 ≤ 0.7 ms。

**近似和限制**：

- 节点是独立的 Client 库，不是同一个库上的多个进程；没有测多个 Client 进程共用一个 outbox 时 `FOR UPDATE SKIP LOCKED` 的竞争。
- 没有 TLS、没有通信节点（`x-xyuno-peer-node`），Business 与 Client 都在本机回环；延迟是固定的 `sleep`，真实网络延迟有抖动。
- Business 端用空的 `enrich` 和没有冻结审核策略的 `CaseService`；事件是 `review` 域的 `pending`、`approved` 两条，证据约 0.5 KB。真实证据含快照和素材清单，单条 `receive` 的耗时会更长；`receive` 越慢，并发带来的增益越大，Admin_Pool 压力也越大。
- 没有叠加 Admin_Pool 上的其他负载（运营读取、同步任务）。取连接等待只反映补投自己造成的排队。
- 旧行为是在新代码里用"每次触发只领一次"的子类模拟的，批次 8、单路；旧实现的发送顺序是 `retry_after, version`，新实现组内按 `version`，本基准的事件按版本顺序入库，两者没有差别。
- 旧 8/1 只有 40–120 条样本，它的 `receive` p95 不可靠（3 个节点、池 4 的 17.7 ms 是离群值，池 8 为 3.7 ms）。
- 机器负载 5–10，抖动明显，范围已在表中给出；绝对值只能用于同一次运行内的对比。

**复现**（在 `xyuno-backend/services/xinyuzhou-api` 下）：

```
# 指标和账号接收
env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" USER="$USER" LANG="$LANG" XYUNO_SPLIT_ENDPOINTS=1 XYUNO_TEST_CASE_ARCHIVE=1 XYUNO_CASE_TEST_LOOPBACK=1 XINYUZHOU_TEST_PG_BIN="$(pg_config --bindir)" \
  node --import tsx tests/bench-ingest.local.ts          # REPS=15 CREPS=25 VALUES=1,7 POOL=4,8 NODES=3,8
# 案卷补投
env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" USER="$USER" LANG="$LANG" XYUNO_SPLIT_ENDPOINTS=1 XYUNO_TEST_CASE_ARCHIVE=1 XYUNO_CASE_TEST_LOOPBACK=1 XINYUZHOU_TEST_PG_BIN="$(pg_config --bindir)" \
  node --import tsx tests/bench-case-relay.local.ts      # RUNS=3 LATENCY=0,20 NODES=1,3 POOL=4,8 CONFIGS=旧8/1,32/1,32/4,32/8，LEGACY_FULL=1 完整跑旧行为
```

### 4.9 清理容量测试（任务 10.7）

**结论**：
- **按现有代码，每批 DELETE 要顺序扫描整张 `security_audit_records`。** 1,000 万条上，每批 5,000 条的耗时 p50 为 4.9–6.0 s（选批本身只要 0.1–0.4 s），清理 1 天的记录（约 5.4 万条）共 11 批，耗时 62–78 s，约 930 条/秒。原因是 `DELETE ... WHERE id IN (SELECT id FROM batch) OR reconciled_to IN (SELECT id FROM batch)` 里的 `OR` 让计划器只能把两个条件当过滤条件，扫描整表（9.87M 行，读 125 万个块）。耗时随表行数线性增长（见下文推算），保留期 180 天、按设计流量（每天 50 万–320 万条）时，单批会到分钟级。
- **改成先列出要删的 id，再按主键删除后，每批降到 p50 0.33–0.37 s（最大 0.47 s），审计批次快 14–15 倍；1 天的清理整体 11–12 s，快约 5.5 倍，剩下的时间是批间 200 ms 暂停和去重、绑定批次。批次耗时与表大小无关。** WAL 量不变。这个写法先在临时库里用 `RetentionJob` 实测，随后已落地到 `src`（见下文“修复后复测”）。
- **清理期间护栏检测没有失败。** 两次测量，生成前 p95 为 307.6–335.2 ms，不超过 350 ms 的验收线（无清理对照为 311–315 ms）。第一次测量里清理拉高了 p95 约 16–21 ms、p99 约 130–170 ms（对照 p99 347–363 ms，清理期间 490–514 ms），最大值 0.8 s；第二次测量没有观察到差异（p95 307.9 / 307.6 ms，p99 321 / 329 ms）。两次之间机器上的其他任务不同，清理与护栏不共用连接池（护栏池取连接等待 p95 ≤ 0.04 ms），影响来自共享机器的 CPU 和磁盘读取。
- **`risk_reviews.audit_record_id` 没有单列索引，在 PG 18 上不慢，但依赖 skip scan 且随租户数线性变慢。** 选批的 `NOT EXISTS` 走 `risk_reviews_tenant_id_audit_record_id_account_id_direction_key`（首列是 `tenant_id`）。4 个租户时每次查找 0.007 ms，选批 0.1–0.4 s；100 万条复核、1,000 个租户时每条记录 940 次索引搜索，选批升到 23.7 s。建议见下文。

**机器和环境**：Apple M6，12 核，24 GiB，macOS，node v26.12.1，PostgreSQL 18.3（Homebrew，本机回环，`shared_buffers` 160 MB，`max_wal_size` 1 GB，`fsync` 和 `synchronous_commit` 开启，autovacuum 开启）。机器同时在跑其他任务，开始时负载平均为 4.2–5.1（1 分钟）。基准、PG 和检测模拟器都在这一台机器上，24 GiB 内存放不下 1,000 万条的 10 GB 表，所以表扫描有一部分走操作系统缓存、一部分读盘。

**方法**（`tests/bench-retention.local.ts`）：
- **造数**：1,000 万条审计记录（`ROWS=10000000`），按 181 天均匀分布，每天 55,248 条，每条约 1 KB（含 `raw`），触发器同时写入 900 万条 `moderation_metric_facts`。每次约 17 分钟（9.2–10.0 千条/秒，500,000 条一批）。再造 8 天的 `moderation_requests` 和 `moderation_request_bindings`（各 441,984 行，每天 55,248 行）、约 3 万条风险复核（含 pending）、约 7,600 条告警（含未关闭）、约 4,200 条带 `reconciled_to` 的记录。前 6 天的记录里，每 100 条有 1 条挂着 pending 复核、1 条挂着未关闭告警、约 1 条被后来的记录以 `reconciled_to` 引用，另有成对的 `reconciled_to`（父子都过期）。这些记录不会被删。
- **投影**：用真实的 `PgDashboardIndexStore.projectBatch(1000)` 把 1,000 万条全部投影到看板索引（11–12 分钟，1.4–1.5 万条/秒），所以级联删除要删索引行。投影表 `security_audit_dashboard_projection` 为空（它只由旧路径写入）。`VACUUM ANALYZE` 之后再开始测量。
- **清理**：真实的 `RetentionJob` 加 `PgRetentionStore`，批次 5,000，暂停 200 ms，管理池 4 个连接。清理用的时钟是"造数基准时刻 + 已过时间"，所以截止时间固定在造数的天边界，`auditDays=180` 恰好过期最老的 1 天（55,248 条），`moderationRequestDays=7` 恰好过期最老的 1 天。每次测量连续做 5 次清理，每次再往后推 1 天：先在无负载下跑，再带护栏负载，最后用替代 DELETE 各跑一次带负载和无负载。每批耗时不含暂停。
- **护栏负载**：同 `bench-guardrail.local.ts`，35 轮/秒（每轮生成前两次输入检测、生成后一次输出检测，共 105 次检测/秒），检测模拟 150 ms，护栏池 4 个连接，同进程运行。清理开始前 5 秒起加负载，指标只统计清理起止时间内开始的轮次（约 2,200–2,600 轮）。对照是无清理、同参数的 60 秒（清理前和清理后各一次，2,100 轮）。检测器本身的两次延迟占 300 ms，所以 p50 约 306 ms。
- **WAL**：清理前后 `pg_current_wal_lsn()` 之差，整个服务器的 WAL 都算进去，所以只有"无负载"那次干净。带负载那次包含护栏负载自己写的约 0.64 MB/s（对照测得）。

**规模和结果**（1,000 万条；一天 55,248 条）：

| 项 | 测量 1 | 测量 2 |
| --- | ---: | ---: |
| 造数耗时 | 1,084 s | 996 s |
| 投影耗时（1,000 万条，100%） | 708 s | 669 s |
| 清理前库大小 | 22.6 GB | 22.6 GB |

清理前各表大小（测量 2，含索引）：

| 表 | 行数 | 总大小 | 其中表本体 |
| --- | ---: | ---: | ---: |
| `security_audit_records` | 10,000,000 | 12.1 GB | 10.2 GB |
| `security_audit_dashboard_index` | 10,000,000 | 4.4 GB | 2.3 GB |
| `moderation_metric_facts` | 8,996,685 | 3.8 GB | 1.6 GB |
| `moderation_metric_hourly` | 86,601 | 1.1 GB | 0.27 GB |
| `security_audit_dashboard_queue` | 0 | 0.9 GB | 空 |
| `moderation_requests` / `moderation_request_bindings` | 各 441,984 | 74 MB / 75 MB | 41 MB / 41 MB |

`moderation_metric_hourly` 和 `security_audit_dashboard_queue` 的索引占用来自造数时的大批量更新和投影出队，不是清理造成的。

**清理 1 天**（审计批次是 11 批：10 批满 5,000 条，最后一批不足；删去的记录比 55,248 少约 1,100–1,700 条，是被挂住的记录）：

| 次序 | 路径 | 负载 | 总耗时 | 审计批次 p50 / p95 / 最大 | 删除（审计 / 去重 / 绑定） | WAL |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| 测量 1-1 | 现有 | 无 | 78.4 s | 5.66 / 9.91 / 9.91 s | 53,798 / 55,247 / 55,247 | 128 MB |
| 测量 1-2 | 现有 | 护栏 | 72.3 s | 5.86 / 6.35 / 6.35 s | 54,145 / 55,248 / 55,248 | 152 MB |
| 测量 1-3 | 现有 | 护栏 | 73.7 s | 5.97 / 6.31 / 6.31 s | 53,590 / 55,248 / 55,248 | 164 MB |
| 测量 2-1 | 现有 | 无 | 66.4 s | 5.05 / 6.82 / 6.82 s | 54,141 / 55,247 / 55,247 | 105 MB |
| 测量 2-2 | 现有 | 护栏 | 62.4 s | 4.88 / 5.52 / 5.52 s | 54,145 / 55,248 / 55,248 | 168 MB |
| 测量 2-3 | 现有 | 护栏 | 64.0 s | 5.02 / 5.56 / 5.56 s | 53,589 / 55,249 / 55,249 | 146 MB |
| 测量 2-4 | 替代 | 护栏 | 11.4 s | 0.33 / 0.41 / 0.41 s | 53,802 / 55,247 / 55,247 | 124 MB |
| 测量 2-5 | 替代 | 无 | 11.8 s | 0.37 / 0.47 / 0.47 s | 54,100 / 55,248 / 55,248 | 105 MB |

- 总耗时包含审计批次、去重和绑定批次（每类 12 批，每批 36–63 ms，合计约 0.5 s，个别批次 0.13–0.62 s）和批间的 200 ms 暂停（34 次，约 6.8 s）。
- 每删 1 条审计记录（含它的指标事实、看板索引行，以及去重、绑定行摊到的部分）WAL 约 1.9–2.4 KB。无负载的两次是 128 MB 和 105 MB；带负载的数字里含护栏自己的约 40 MB。替代 DELETE 的 WAL 与现有的相同。
- 本次没有核对小时汇总表（由性质 8 的测试覆盖）。`linked_children` 为 0–1：造数里的子记录自己也已过期，所以是作为被选中的记录删除的。

**清理前后和 VACUUM**（测量 2，5 次清理共约 27 万条）：

| 表 | 清理前总大小 | 清理后总大小 | 清理后死元组 | VACUUM 耗时 |
| --- | ---: | ---: | ---: | ---: |
| `security_audit_records` | 12.11 GB | 12.18 GB | 269,778 | 1.6 s |
| `security_audit_dashboard_index` | 4.45 GB | 4.45 GB | 269,778 | 1.3 s |
| `moderation_metric_facts` | 3.83 GB | 3.86 GB | 239,396 | 1.9 s |
| `moderation_requests` | 73.6 MB | 79.0 MB | 649 | < 0.1 s |

- 删除不缩小表。清理后的库比清理前还大 0.1 GB：护栏负载写入的新记录占了位置，`VACUUM` 只把空间标成可重用。保留期稳定后，表大小会稳定在保留窗口对应的水平。
- 默认 autovacuum 要死元组超过 `50 + 0.2 × 行数` 才触发，1,000 万行的表是 200 万条，约 37 天的清理量（每天 5.5 万条时）；行数更多时更久。这期间死元组留在原处，选批和删除都要跳过它们。此次没有测 autovacuum 触发后的表现。

**清理期间的护栏检测**（生成前两次输入检测的耗时，含检测器本身的 300 ms；失败 0；护栏池取连接等待 p95 ≤ 0.04 ms）：

| 测量 | 窗口 | 轮数 | p50 (ms) | p95 (ms) | p99 (ms) | 最大 (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1，对照（清理前） | 60 s，无清理 | 2,100 | 307.6 | 313.8 | 347.0 | 399 |
| 1，清理 1 天（现有） | 72.3 s | 2,531 | 306.2 | 335.2 | 489.7 | 802 |
| 1，清理 1 天（现有） | 73.7 s | 2,579 | 306.2 | 330.0 | 513.8 | 839 |
| 1，对照（清理后） | 60 s，无清理 | 2,101 | 307.4 | 314.7 | 362.7 | 454 |
| 2，对照（清理前） | 60 s，无清理 | 2,100 | 307.7 | 311.0 | 324.7 | 437 |
| 2，清理 1 天（现有） | 62.4 s | 2,185 | 305.7 | 307.9 | 320.9 | 530 |
| 2，清理 1 天（现有） | 64.0 s | 2,242 | 305.6 | 307.6 | 328.7 | 500 |
| 2，清理 1 天（替代） | 11.4 s | 399 | 306.2 | 308.7 | 311.1 | 314 |
| 2，对照（清理后） | 60 s，无清理 | 2,099 | 307.9 | 312.0 | 325.0 | 353 |

- 全部不超过 350 ms 的验收线，没有失败。替代路径的窗口只有 11 秒，p99 样本少，只能说没有观察到影响。
- 两次测量里清理期间的差异不一致，测量 1 的 p99 比对照高 130–170 ms，测量 2 没有。没有定位原因（本机同时有其他任务，没有控制）。线上要在更安静的机器或同等配置上复测。

**EXPLAIN（`EXPLAIN (ANALYZE, BUFFERS)`，在回滚的事务里执行真实批次，第 6 天的数据）**：

| 场景 | 选批 `batch` | 整条语句 |
| --- | ---: | ---: |
| 现有 DELETE，约 3 万条复核、4 个租户 | 0.10–0.36 s | 5.8–8.7 s |
| 替代 DELETE，同上 | 0.10 s | 0.20 s |
| 现有 DELETE，103 万条复核、1,000 个租户，无 `audit_record_id` 索引 | 23.7 s | 28.6 s |
| 同上，加 `risk_reviews(audit_record_id)` 索引 | 0.045 s | 4.8 s |

- **现有 DELETE 的计划**：`Delete on security_audit_records` 下是 `Seq Scan`，`Filter: (id = ANY(hashed SubPlan 10)) OR (reconciled_to = ANY(hashed SubPlan 11))`，`Rows Removed by Filter: 9,864,559`，读 1,255,601 个块。只返回 5,000 行。
- **替代 DELETE 的计划**：`HashAggregate`（5,000 个 id 加 `reconciled_to` 引用者）加 `Nested Loop` 到 `security_audit_records_pkey`，5,000 次主键查找，`Merge Semi Join` 用 `security_audit_records_reconciled_to` 索引找引用者（51 行）。外键触发器耗时不变，五项合计约 77 ms。
- **选批**：`Index Only Scan Backward using security_audit_records_time`，过期的 11,572 行里选满 5,000 行，再 `Incremental Sort`。已过期但被挂住的记录每批都会重读，量小。
- **`risk_reviews` 的 `NOT EXISTS`**：PG 18 的 skip scan 让唯一索引 `(tenant_id, audit_record_id, account_id, direction)` 在没有 `tenant_id` 条件时也能用，每个租户一次索引搜索。4 个租户时 11,572 次查找共 80,461 次搜索（0.007 ms/次），1,000 个租户时 10,869,146 次搜索（2 ms/次，每条记录 940 次）。PG 17 及更早版本没有 skip scan，这条索引不能用，本次没有测。

**推算（线性，未实测）**：现有 DELETE 每批约 0.5 µs × 表行数。表有 1 亿行时每批约 50 秒，5.76 亿行时约 5 分钟（按每天 320 万条、保留 180 天算，且超出内存后读盘更慢）。单次运行的 10 分钟上限只够 2–12 批（1–6 万条/小时），低于每小时的新增量（每天 50 万–320 万条，即每小时 2.1 万–13.3 万条），在上限附近清理会赶不上写入。替代 DELETE 每批 0.3–0.5 s（含 200 ms 暂停约 0.5–0.7 s），10 分钟能做约 1,000 批，不受表大小影响。

**建议**（第 1、2 项已落地，见下文“修复后复测”；第 3、4 项没有做）：
1. **改 DELETE（必须，已落地）**：把 `deleteAuditBatch` 的删除条件改成 `WHERE id IN (SELECT id FROM batch UNION ALL SELECT x.id FROM business_archive.security_audit_records x WHERE x.reconciled_to IN (SELECT id FROM batch))`（语义与原来相同：批次本身加引用它的记录）。改后重跑 `tests/split/audit-retention*.test.ts`（性质 7、8 和集成测试），再用本脚本复测（`RUN_PLAN=alone,alt-alone`）。
2. **`risk_reviews(audit_record_id)` 建单列索引（建议，已落地为迁移 0041）**：现在依赖 PG 18 的 skip scan，租户数多时选批会慢到几十秒，PG 17 以下不能用。复核表很小，索引成本低。需要新迁移，另行安排。只在租户数少（如个位数到几十）、PG 18 的部署里可以暂时不建。
3. **autovacuum（建议，未做）**：给 `security_audit_records`、`security_audit_dashboard_index`、`moderation_metric_facts` 单独设较小的 `autovacuum_vacuum_scale_factor`（例如 0.01），否则死元组要攒到表的 20% 才清。未实测。
4. **监控**：`audit_retention` 日志里的 `duration_ms` 接近 10 分钟，或 `deleted.audit_records` 持续低于每小时新增量时，说明清理赶不上写入。

**修复后复测**（第 1、2 项已落地：`PgRetentionStore.deleteAuditBatch` 的 DELETE 改为 `WHERE id IN (SELECT id FROM batch UNION ALL SELECT x.id FROM ... x WHERE x.reconciled_to IN (SELECT id FROM batch))`，迁移 `0041-risk-review-audit-record-index.sql` 建 `risk_reviews_audit_record`）：
- **索引选择**：`risk_reviews.audit_record_id` 是 `NOT NULL`，所以建完整索引，不加 `WHERE audit_record_id IS NOT NULL`（部分索引没有可省的行）。索引名 `risk_reviews_audit_record` 在迁移和 `src` 里没有重名。`reconciled_to` 走 0038 的部分索引 `security_audit_records_reconciled_to`（下面 EXPLAIN 里的 `Merge Semi Join` 下面是该索引的 Index Scan；谓词 `reconciled_to IN (...)` 隐含 `IS NOT NULL`，部分索引可用）。事务内仍只有 `SET LOCAL xyuno.retention = 'on'` 和这一条语句，`RETURNING id` 与 `selected` / `records` / `linked` 的含义没有变。
- **环境**：同上一台机器和 PG 18.3，`ROWS=2000000`（一天 11,049 条，每批 5,000 条，每次清理 3 批），`TENANTS=1000`，`INFLATED_REVIEWS=1000000`，`CONTROL_SECONDS=5`，不加护栏负载。修复前用未改的代码跑 `RUN_PLAN=alone,alt-alone`，修复后跑 `RUN_PLAN=alone,alone,alone`（各次清理的截止时间依次后推 1 天）。只有 3 批，所以只报每次清理的 p50 和最大，不报 p95。第一批读冷缓存，通常最慢。
- 脚本 `tests/bench-retention.local.ts` 的 `alternative()` 现在遇到已经是新写法的语句时原样返回，所以修复后 `alt-` 与不带 `alt-` 的计划相同。修复后的“无 `audit_record_id` 索引”两行标签沿用旧名，实际 0041 的索引已经存在；“+ index”一行是脚本另建的 `risk_reviews_audit_record_bench`。

| 清理 1 天（2,000,000 行库） | 总耗时 | 审计批次 p50 / 最大 | 删除（审计 / 去重 / 绑定） |
| --- | ---: | ---: | ---: |
| 修复前，现有 DELETE | 4.3 s | 641 / 1,581 ms | 10,757 / 11,048 / 11,048 |
| 修复前，替代 DELETE（与修复后的写法相同） | 2.8 s | 432 / 520 ms | 10,830 / 11,049 / 11,049 |
| 修复后，第 1 次 | 3.2 s | 439 / 986 ms | 10,826 / 11,048 / 11,048 |
| 修复后，第 2 次 | 2.7 s | 415 / 485 ms | 10,830 / 11,049 / 11,049 |
| 修复后，第 3 次 | 2.3 s | 237 / 327 ms | 10,717 / 11,049 / 11,049 |

- 这个规模下顺序扫描只要约 0.3 s（1,000 万行时 5–10 s），批次耗时的差距因此没有 1,000 万行时那么大。判断依据是计划形状：批次耗时里剩下的部分是选批、级联删除指标事实和看板索引行的触发器，与表大小无关。线性关系的验证见 1,000 万行的数据（旧 5.1–9.9 s、新 0.33–0.47 s）和下面的 `Rows Removed by Filter`。
- 计划形状：修复前 `Delete` 下是 `Seq Scan on security_audit_records`，`Rows Removed by Filter: 1,975,519`，读约 24.7 万个块；修复后没有这个节点，`Delete` 下面是 `HashAggregate`（5,001 个 id）加 5,001 次主键 `Index Scan using security_audit_records_pkey`，`reconciled_to` 引用者由 `Index Scan using security_audit_records_reconciled_to` 找到（52 行）。
- **EXPLAIN 整条语句（毫秒）**：

| 场景 | 修复前 | 修复后 |
| --- | ---: | ---: |
| 约 2.1 万条复核、4 个租户 | 407 / 373（两次） | 198（第一次，冷）/ 113 / 109 |
| 其中 `Delete` 节点 | 325 / 305 | 92（冷）/ 35 / 32 |
| 102 万条复核、1,000 个租户 | 37,754（选批约 36.9 s） | 126（0041 的索引）/ 110（另建的同名列索引） |

- 1,000 个租户、102 万条复核时，选批（`CTE batch`）从 36.9 s 降到 36 ms（0041 的索引）/ 20 ms（另建的同列索引）：`Index Scan using risk_reviews_audit_record`，每条记录 1 次索引搜索，不再每个租户 1 次。整条语句 37.7 s 降到 0.13 s，其中 `Delete` 节点本身在 DELETE 改写前也占 0.8 s（顺序扫描）。
- 回归：`tests/split/audit-retention*.test.ts`（性质、小时汇总性质、示例、集成、定时器）、`metric-rollup-retention`、`audit-retention-indexes`（含新增的 0041 断言）共 39 条通过；`case-archive.test.mjs`、`risk-moderation-http`、`security-audit-risk-profile` 通过；`tsc -p tsconfig.production.json --noEmit` 无错误。
- 未重跑 1,000 万行，也没有叠加护栏负载；线上推算（1 亿行每批约 50 s）不再适用，新写法每批耗时与表行数无关，仍需在生产配置上复测。

**没有测的**：
- 一次 1 天的积压。稳态下每小时一次的运行只删约 2,300 条（1 批），耗时在单批的量级（0.3 s 到 5 s）。
- 清理期间叠加审计明细读取、看板投影器和其他管理端负载。投影器没有在清理期间运行，队列在清理期间只增不减。
- 分钟级以上的持续运行。单次窗口 11–78 秒。
- 物理机、生产配置（`shared_buffers`、磁盘）。本机 24 GiB 内存的缓存命中情况和生产不同。
- `reconciled_to` 链深度 ≥ 2 的失败批次。

**复现**（在 `xyuno-backend/services/xinyuzhou-api` 下，约 50 分钟，占用约 25 GB 临时磁盘，结束时自动删除临时库）：
```
env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" USER="$USER" LANG="$LANG" XYUNO_SPLIT_ENDPOINTS=1 XYUNO_TEST_CASE_ARCHIVE=1 XYUNO_CASE_TEST_LOOPBACK=1 XINYUZHOU_TEST_PG_BIN="$(pg_config --bindir)" \
  node --import tsx tests/bench-retention.local.ts      # ROWS=10000000 RUN_PLAN=alone,load,load,alt-load,alt-alone TURNS=35 DETECT_MS=150 GUARD_POOL=4 POOL=4 CONTROL_SECONDS=60 PROJECT_MINUTES=… TENANTS=1000 INFLATED_REVIEWS=1000000
```
结果 JSON 写到 `.runtime/retention-bench/`。`ROWS=362000 SEED_BATCH=200000 CONTROL_SECONDS=5` 约 1 分钟，用来检查脚本。空闲磁盘低于 `MIN_FREE_GB`（默认 5）时脚本报错退出。

### 4.10 0043 `raw` 对象约束在 1,000 万行上的耗时（任务 17.4）
**结论**：
- **1,000 万行上，预检查在页缓存已热时 3.6–5.7 s，造数后第一次 14.2 s；加约束 3.8 s；真实迁移（`migrateCaseSchema`，含咨询锁、预检查、加约束、版本行）8.5 s。** 设计 C17 估计每次扫描 30–100 s，实测低一个数量级。
- **加约束期间写入被完全阻塞，阻塞时长等于扫描时长。** 另一连接循环单条插入：加约束时它的一次插入等了 3,836 ms，其余插入中位数 0.7 ms。预检查（只读）期间同一写入最长 13 ms，不阻塞。
- **`NOT VALID` 加约束是瞬时的，随后 `VALIDATE CONSTRAINT` 扫描 3.7 s，期间写入最长 11 ms，不阻塞。** 这是待决策 P13 的第二种做法。现有迁移器整批在一个事务里，`ADD CONSTRAINT` 取得的 `ACCESS EXCLUSIVE` 持有到提交，在同一批里接 `VALIDATE` 不会缩短持锁时间，要受益必须让迁移器支持不在同一事务里执行。
- **对 P13 的结论**：部署时 business-admin 本来就已停止，没有并发写入方，0043 在 1,000 万行上给停机窗口增加的是约 10 s（页缓存热）到约 20 s（预检查第一次 14.2 s 加约束 3.8 s）。实测支持"接受"，不需要拆成两步。
**机器和环境**：同 4.9（Apple M6，12 核，24 GiB，PostgreSQL 18.3，Homebrew，本机回环，`shared_buffers` 128 MB，`max_wal_size` 1 GB，`synchronous_commit` 开启）。开始时 1 分钟负载平均 3.6，机器同时在跑其他任务。
**方法**（`tests/bench-audit-raw-object.local.ts`）：
- **造数**：沿用 `tests/bench-retention.local.ts` 的审计记录 `INSERT ... SELECT generate_series` 语句（181 天均匀分布，每条约 1 KB，`raw` 全部是对象，含 400 字节填充），1,000 万条，每批 500,000 条，188 s。差别：造数会话设置 `session_replication_role=replica`，触发器不运行，所以不写 `moderation_metric_facts`、看板队列和 revision；0043 只读 `security_audit_records`，这些表只会多占磁盘和时间。不含 `reconciled_to`。
- **规模**：`security_audit_records` 10,000,000 行，表本体 9.54 GB，含索引 11.28 GB（4.9 为 10.2 GB / 12.1 GB，差别未查明）。造数后 `VACUUM (ANALYZE)` 44 s 并 `CHECKPOINT`，再删除约束和 0043 版本行，回到 0042 的状态。
- **语句**：从 `0043-audit-raw-object.sql` 文件本身切出 `DO` 块和 `ALTER TABLE`，不另写一份。
- **写入方**：另一个连接循环插入单条记录（`raw` 为 `{}`，触发器照常运行），每次间隔 2 ms，语句开始前先跑 1 s 作基线，记录每次插入耗时；表中"阻塞"取最长一次插入耗时。
| 步骤 | 另一连接写入 | 耗时 | 写入方最长一次插入 |
| --- | --- | ---: | ---: |
| 预检查（`DO` 块），造数后第一次 | 无 | 14.2 s | — |
| 预检查，第二次 | 无 | 5.7 s | — |
| 加约束（`ADD CONSTRAINT`） | 无 | 3.8 s | — |
| 预检查 | 有（1,870 次插入） | 3.6 s | 13 ms |
| 加约束 | 有（499 次插入） | 3.8 s | **3,836 ms** |
| `ADD CONSTRAINT ... NOT VALID` | 无 | < 0.1 s | — |
| `VALIDATE CONSTRAINT` | 有（1,889 次插入） | 3.7 s | 11 ms |
| 真实迁移 `migrateCaseSchema` | 无 | 8.5 s | — |
**没有测的**：
- 冷缓存（从磁盘读整张表）：表 9.5 GB 小于 24 GiB 内存，造数后又刚被扫描过，没有权限清页缓存（`purge` 需要 sudo）。第一次预检查的 14.2 s 含部分磁盘读取，是本次测到的上界；生产磁盘和内存不同。
- 大 `raw`：本次 `raw` 约 0.6 KB 存在行内。超过约 2 KB 的 `raw` 会存到 TOAST，`jsonb_typeof(raw)` 要完整读出再判断，扫描会更慢。生产 `raw` 的大小分布未核对。
- 生产硬件、并发的其他读负载。
**复现**（在 `xyuno-backend/services/xinyuzhou-api` 下，约 4 分钟，占用约 12 GB 临时磁盘，结束时自动删除临时库）：
```
env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" USER="$USER" LANG="$LANG" XYUNO_CASE_TEST_LOOPBACK=1 ROWS=10000000 \
  node --import tsx tests/bench-audit-raw-object.local.ts
```
`ROWS=200000 SEED_BATCH=100000` 几秒，用来检查脚本。需要超级用户（`session_replication_role`）；空闲磁盘低于 `MIN_FREE_GB`（默认 8）时脚本报错退出。
### 4.11 汇总预聚合基准（任务 21.10）：需求 17.11 未达标
**结论**：
- **30 天全部场景汇总的中位耗时从 100 万条的 698 ms 增到 1,000 万条的 7,385 ms，增长 10.6 倍，D9（增长不超过 50% 且不超过 1 s）不满足。** 卡片场景 222 ms → 7,935 ms（35.8 倍）。小时全部已构建（`planDashboardHours` 只剩 2 个 Live_Hour）。
- **原因在 Live_Hour 那一条查询，不在预聚合部分。** 预聚合部分（读 `security_audit_dashboard_rollup`、`_rollup_users`）两个规模下都是 62–153 ms，行数、大小和读取块数基本不随总量增长。Live_Hour 部分只有 2 小时（1,000 万条上约 7,500 行有效数据），却读了整张 `security_audit_dashboard_index`，在 1,000 万条上还顺序扫描了整张 `security_audit_records`（9.5 GB），这一条查询 100 万条时 614 ms，1,000 万条时 9,134 ms，占一次汇总的 90%（100 万条）和 98%（1,000 万条）。
- 小时重算耗时只与该小时的记录数有关，与总量无关：高峰小时（约 38 万条）100 万和 1,000 万条的表上都是 17 s。预聚合与用户出现表的大小：1,000 万条上合计 163 MB，是投影表的 3.8%。
- 本节没有改 `src`。下面"瓶颈分析"给出可能的改法，没有验证。

**机器和环境**：Apple M6，12 核，24 GiB，macOS，node v26.12.1，PostgreSQL 18.3（Homebrew，本机回环，`shared_buffers` 128 MB，`work_mem` 4 MB，`max_wal_size` 1 GB，`max_parallel_workers_per_gather` 2，`synchronous_commit` 开启）。机器同时在跑其他任务，开始时 1 分钟负载平均 100 万条 7.3，1,000 万条 5.5。

**方法**（`tests/bench-audit-records.local.ts`，`ROLLUP=1`）：
- **造数**：审计记录每条约 1 KB，30 天均匀分布，500 个账号，4 个租户；记录**按时间顺序写入**（第 g 条的时间为 `T0 - (N-g)/N × 30 天`），这是线上表增长的方式。造数会话 `session_replication_role=replica`，触发器不运行，队列为空。旧的造数方式（`g*13 mod 30 天`，时间邻居在堆里相隔很远）仍保留给非 `ROLLUP` 场景，100 万条上同一查询只要 163 ms（全部）和 147 ms（卡片），计划不同，原因没有查；本节全部数字用按时间顺序的数据。
- **投影和构建**：由真实的离线回填命令（`audit-dashboard-maintenance.ts backfill`，子进程）完成，100 万条走完整扫描；1,000 万条 `PREQUEUE=1`：先把全部记录入队并把回填状态置为完成，命令只投影和构建（原因见 4.12 的扫描页探测：1,000 万条上扫描要几十小时）。1,000 万条的命令中途用 SIGINT 停在 500 万条后续跑（`INTERRUPT_AT=5000000`），与回填基准一致。
- **汇总计时**：`PgAuditStore.dashboard`，30 天周期，超级管理员，`dimension=all`，第一次（冷）加 9 次取中位数；`planDashboardHours` 单独计时 9 次；`unprojected_count` 断言为 0。
- **新旧一致**：100 万条上两个场景都与 `legacyDashboard` 逐字段相同（旧路径 8.5 s 和 8.2 s）。1,000 万条不跑旧路径（`LEGACY=0`）。
- **逐语句耗时**：把请求内每条 `SELECT/WITH` 单独计时，超过 30 ms 的再做 `EXPLAIN (ANALYZE, BUFFERS)`（`PROFILE`）。
- **小时重算**：典型小时是第 15 天前的一个小时，各重算 5 次；高峰小时往第 10 天前的一个小时写 380,000 条（每秒 105 条持续 1 小时的设计流量），经触发器入队、`projectBatch(1000)` 投影后重算，首次加 3 次。

**汇总耗时（30 天，ms）**：
| 项目 | 100 万条 | 1,000 万条 | 倍数 |
| --- | ---: | ---: | ---: |
| 全部场景，第一次 | 731.8 | 7,246.0 | 9.9 |
| 全部场景，中位数（最小–最大，9 次） | **698.2**（673.6–881.5） | **7,384.7**（7,247.4–20,952.4） | **10.6** |
| 卡片场景，第一次 | 220.8 | 8,235.4 | 37.3 |
| 卡片场景，中位数（最小–最大，9 次） | **221.5**（219.1–226.8） | **7,935.0**（7,022.7–23,170.6） | **35.8** |
| `planDashboardHours`，中位数 | 1.1 | 0.9 | 0.8 |
| 其中 Live_Hour 查询（全部场景，单独计时） | 614 | 9,134 | 14.9 |
| 其中预聚合读取（全部场景） | 61.6 | 152.7 | 2.5 |
| 其中 Live_Hour 查询（卡片场景） | 170.7 | 9,800 | 57.4 |
| 其中预聚合读取（卡片场景） | 62.5 | 64.9 | 1.0 |
- 1,000 万条两个场景 9 次里的最大值（21.0 s 和 23.2 s）远高于中位数，其余各次的分布没有保存；发生时没有采样，原因没有查。
- 逐语句的另外 5 条（设置、状态、看板配置、`hrs`、明细回读）合计 3–13 ms，不随规模变化。
- 1,000 万条的"第一次"与中位数接近（7.2 s 对 7.4 s）。Live_Hour 查询读盘 1,534,904 块（11.7 GiB：投影表 284,904 块，审计记录表 1,250,000 块），100 万条读盘 23,775 块。

**小时重算耗时和构建总耗时**：
| 项目 | 100 万条 | 1,000 万条 |
| --- | ---: | ---: |
| 构建全部 720 个小时（离线回填命令的预聚合阶段） | 50.4 s（70 ms/小时） | 512.3 s（712 ms/小时） |
| 典型小时（1,388 条 / 13,889 条）重算，中位数 | 54.5 ms | 426.7 ms |
| 高峰小时（381,389 条 / 393,889 条）重算，中位数（3 次） | 16,816.5 ms（16,784.5–16,864） | 16,995.2 ms（16,900.6–17,667.8） |
| 高峰小时首次重算 | 16,982 ms | 17,796 ms |
| 高峰小时造数 / 投影 380,000 条 | 9.2 s / 16.2 s | 11.1 s / 18.7 s |
- 构建耗时随每小时记录数线性增长（10 倍）。高峰小时重算 17 s 在两个规模下相同。

**预聚合表的行数和大小**（`pg_class.reltuples` 取行数，大小为 `pg_table_size` / `pg_indexes_size`，MB）：
| 表 | 100 万条 行数 | 表 | 索引 | 1,000 万条 行数 | 表 | 索引 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `security_audit_records` | 1,000,000 | 976.9 | 151.0 | 10,000,000 | 9,768.4 | 1,782.9 |
| `security_audit_dashboard_index`（投影表） | 1,000,000 | 216.9 | 156.4 | 10,000,574 | 2,226.5 | 2,013.6 |
| `security_audit_dashboard_rollup` | 28,800 | 20.2 | 0.8 | 28,800 | 20.6 | 0.8 |
| `security_audit_dashboard_rollup_users` | 899,520 | 60.6 | 17.0 | 1,619,742 | 107.8 | 34.0 |
| `security_audit_dashboard_rollup_hours` | 720 | 0.1 | 0.0 | 720 | 0.1 | 0.0 |
| `security_audit_dashboard_queue`（已空） | 0 | 0.0 | 63.1 | 0 | 0.0 | 881.5 |
- `rollup` 每小时 40 行（全部场景、卡片场景和各维度的分段），两个规模行数相同；每行 `stats` 平均 639–644 字节，最大 1,042–1,046 字节。
- `rollup_users` 行数随每小时的不同用户数增长（这批数据 500 个账号，每小时 1,249 → 2,250 行用户键），不随记录数线性增长。
- 队列表已空，索引仍占 63.1 MB 和 881.5 MB（1,000 万条入队后全部出队留下的索引页，没有查具体原因）。是否需要对队列表单独设 autovacuum 参数属于需求 18 的范围，本节没有处理。

**瓶颈分析（Live_Hour 查询）**：
- 语句：`WITH f AS (SELECT ... FROM unnest($lo,$hi) AS lv(lo,hi) JOIN security_audit_dashboard_index i ON i.request_time>=lv.lo AND i.request_time<lv.hi JOIN security_audit_records r ... )`（`indexFromRanges`，`src/data/security-audit/dashboard-records.ts:26`），Live_Hour 范围 2 段。
- 100 万条的计划：`Parallel Seq Scan on security_audit_dashboard_index`（3 个进程各读 305,538 行，`Rows Removed by Join Filter` 610,669，对每行做 2 次函数扫描比较），符合条件的 1,219 行再按主键去 `security_audit_records` 查 1,219 次。读盘 23,775 块。
- 1,000 万条的计划：同样先顺序扫描投影表（每进程 3,053,835 行，`Join Filter` 去掉 6,105,146 行），但估计命中行数大，改成 `Parallel Hash Join`，**对 `security_audit_records` 做 `Parallel Seq Scan`（1,250,000 块，每进程 3,333,333 行）**，哈希分 64 批，临时文件读写约 5.5 万块，最终只留下 7,569 行。读 1,534,904 块，耗时 6.7 s（`EXPLAIN ANALYZE` 下 7.4 s）。
- `enable_seqscan=off`（`PROFILE_SETTINGS`，100 万条，只对被计时的那次请求生效）：计划改成 `Parallel Index Scan using security_audit_dashboard_index_pkey` 整张索引按主键顺序读，Live_Hour 查询 737 ms，没有变快。`security_audit_dashboard_index_time`（`request_time DESC, record_id DESC` WHERE visible）没有被用作参数化范围扫描。
- 因此耗时随投影表（和在 1,000 万条上随审计表）总量线性增长。预聚合只把大部分小时移出了这条查询，没有改变这条查询读哪些行。
- **可行的改法（没有验证）**：Live_Hour 的范围最多 2–3 段，把范围写成 `i.request_time>=$lo AND i.request_time<$hi` 的字面范围（`UNION ALL` 每段一个分支，或 `LATERAL`），让 `security_audit_dashboard_index_time` 做范围扫描；记录表只按这些行的主键查。这要改 `src` 里的汇总查询，属于设计 C21 的修改，需要决定后另开任务；改后重跑本节基准，目标仍是 D9。

**对需求 17.11 的判断**：不满足。100 万条时的 698 ms 本身已用掉 1 s 目标的 70%。10 倍记录量下汇总慢 10.6 倍，说明"30 天汇总的耗时与审计记录总量基本无关"在当前查询上没有实现，要靠上面的改法再验证。

**没有测的**：
- 线上的小时分布（每小时记录数不均匀、有高峰）。造数是每天均匀的。
- Live_Hour 在 2 段以上的情形（例如回填中、多个小时刚被更新）。本次始终是 2 个小时、2 段。
- 100 万和 1,000 万之外的规模；`ACCOUNTS`（每小时用户数）更大时 `rollup_users` 的增长。
- 冷缓存：1,000 万条的表 9.5 GB 小于内存，造数和构建后已被读过。生产磁盘和内存不同。

**复现**（`xyuno-backend/services/xinyuzhou-api` 下，命令前缀同 4.9，`XYUNO_SPLIT_ENDPOINTS=1 XYUNO_TEST_CASE_ARCHIVE=1 XYUNO_CASE_TEST_LOOPBACK=1 XINYUZHOU_TEST_PG_BIN="$(pg_config --bindir)"`）：
```
# 100 万条：约 5 分钟，约 2 GB 临时磁盘
ROLLUP=1 RECORDS=1000000 node --import tsx tests/bench-audit-records.local.ts
# 1,000 万条：约 35 分钟，临时库约 16 GB，运行期间空闲磁盘一度比库大小多降约 10 GB（需要 30 GB 以上空闲），结束时自动删除临时库
ROLLUP=1 RECORDS=10000000 PREQUEUE=1 INTERRUPT_AT=5000000 LEGACY=0 node --import tsx tests/bench-audit-records.local.ts
# 看别的计划：PROFILE_SETTINGS="enable_seqscan=off" 只作用于逐语句计时的请求
```
`ROLLUP_REPEATS`（默认 9）、`PEAK_ROWS`（默认 380,000，0 跳过）、`PROFILE=0`、`SCAN_PROBE=0` 可缩短运行；结果同时写入 `.runtime/rollup-bench/rollup-<条数>.json`。需要超级用户（`session_replication_role`）。
#### 修复后复测（任务 21.10，commit `d02aeec9`、`4d0e0011`）：全部场景首轮 +40%，复测 +53–58%，卡片场景 +93–107%，不能判为达标

**结论**：
- **30 天汇总的中位耗时从 100 万条增到 1,000 万条：全部场景 176.8 → 247.8 ms（+40.2%），卡片场景 119.1 → 229.8 ms（+92.9%）。两个规模都低于 1 s，增长从修复前的 10.6 倍、35.8 倍降到这个量级。** 修复前的瓶颈（Live_Hour 全表读取）已经消除：两个 Live_Hour 的读取只用 28 ms，读 2,289 行，走 `security_audit_dashboard_index_time` 范围扫描，按主键查记录表。
- **需求 17.11 的增长条件（≤ 50%）没有稳定满足。** 首轮 5 次的全部场景中位数 +40.2%，满足，余量 17 ms（上限 265.2 ms）。随后连续三次各 9 次的复测是 279.2 / 275.7 / 270.7 ms，增长 +57.9% / +55.9% / +53.1%，不满足；卡片场景复测都是 246.7 ms（+107.1%）。机器同时在跑其他任务（负载平均 4.3–4.9），两次测量的差别在这个噪声范围内，但 40% 不是可以依赖的结论。需求 17.11 的文字只规定全部场景；若卡片场景也按增长不超过 50% 要求，则不满足。
- **剩余增长来自汇总去重用户的 `users` 子查询，行数随每小时的不同用户数增长。** 该子查询（全部场景）97 → 146 ms，卡片场景 49 → 136 ms，占 1,000 万条汇总的 59%（全部）和 59%（卡片，136/230）。它读 `rollup_users`：全部场景 729,938 → 880,775 行，卡片场景 85,595 → 647,100 行（卡片场景的有效行在 1,000 万条上多了 7.6 倍，原因没有单独查）。读取方式没有变（一次索引范围扫描加哈希聚合，不排序，不落盘），只是行数多了。
- 这一节的结论是"未稳定达标"，不是"不达标"：是否撤掉迁移 0047 的日表（`d50e06d4`），或把日表接进查询，由编排方决定。本次没有撤销 `d50e06d4`，也没有改 `src`。

**数据和环境**：库是任务 19.4 回填出来的（见下面 4.12 的"修复后复测"），1,000 万条，走了真实扫描，没有 `PREQUEUE`；`rollup_hours` 721 条（720 个小时加当前小时），队列 0；`security_audit_dashboard_user_days` 为空（迁移 0047 的表在库里，当前查询不读）。机器、PostgreSQL 参数同上。数据同 4.11：每条约 1 KB，30 天按时间顺序写入，500 个账号，4 个租户。100 万条的对照数字是同一份代码（`4d0e0011`）在 100 万条库上的测量，同样不带日表行。每个场景先跑 1 次预热，再取 5 次的中位数（`PgAuditStore.dashboard`，30 天，超级管理员，`dimension=all`）。

**汇总耗时（30 天，ms）**：
| 项目 | 100 万条 | 1,000 万条（首轮 5 次） | 增长 | 1,000 万条（复测 9 次，三轮） |
| --- | ---: | ---: | ---: | ---: |
| 全部场景中位数（最小–最大） | 176.8（165–230） | **247.8**（242–293） | +40.2% | 279.2 / 275.7 / 270.7 |
| 卡片场景中位数（最小–最大） | 119.1（119–128） | **229.8**（224–253） | +92.9% | 246.7 / 246.7 / 246.7 |
| `planDashboardHours` 中位数 | 0.7 | 1.1 | | 1.1–1.2 |
| `users` 子查询，全部场景（5 次中位数） | 97 | 145.8（143–171） | +50.3% | |
| `users` 子查询，卡片场景（5 次中位数） | 49.1 | 135.7（129–150） | +176% | |
| 汇总第 1 条语句（含 Live_Hour 和 `users`），`EXPLAIN ANALYZE`，全部场景 | 148.2 | 217.5 | +46.8% | |
| 汇总第 2 条语句（读 `rollup` 的统计），`EXPLAIN ANALYZE`，全部场景 | 65.2 | 98.3 | +50.8% | |
- 复测的卡片场景三轮中位数相同（246.7），各轮最大值 263 / 296 / 455 ms，其中一次 455 ms 是单次抖动。
- 1,000 万条首轮 5 次的原始值：全部 271 / 248 / 242 / 248 / 293，卡片 253 / 228 / 230 / 224 / 249。

**`users` 子查询（`rollupUsersSql`，`EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)`，1,000 万条）**：
```
-- 全部场景（执行 209.8 ms；首次读盘 14,665 块，其余 5 次是缓存命中，中位数 145.8 ms）
HashAggregate (actual time=209.717..209.733 rows=450.00 loops=1)
  Group Key: u.tenant_id, u.account_id
  Batches: 1  Memory Usage: 73kB
  Buffers: shared hit=1363 read=14665
  ->  Nested Loop (actual time=0.014..144.171 rows=880775.00 loops=1)
        ->  Function Scan on a (actual time=0.001..0.002 rows=1.00 loops=1)
        ->  Index Scan using security_audit_dashboard_rollup_users_hour on security_audit_dashboard_rollup_users u (actual time=0.012..115.614 rows=880775.00 loops=1)
              Index Cond: ((hour >= a.lo) AND (hour < a.hi))
              Filter: ((NOT r4) AND ((views & 7) <> 0))
              Rows Removed by Filter: 736975
              Index Searches: 1
Planning Time: 0.028 ms / Execution Time: 209.751 ms
-- 卡片场景（执行 154.5 ms，缓存命中 16,028 块，中位数 135.7 ms）
HashAggregate (actual time=154.476..154.494 rows=450.00 loops=1)
  ->  Nested Loop (actual time=0.012..108.474 rows=647100.00 loops=1)
        ->  Index Scan using security_audit_dashboard_rollup_users_hour on security_audit_dashboard_rollup_users u (actual time=0.008..87.690 rows=647100.00 loops=1)
              Filter: ((NOT r4) AND ((views & 8) <> 0))
              Rows Removed by Filter: 970650
              Buffers: shared hit=16028
Execution Time: 154.517 ms
```
对照 100 万条（同一语句）：全部场景 729,938 行、被过滤 168,812 行、9,212 块、执行 122.9 ms；卡片场景 85,595 行、被过滤 813,155 行、9,212 块、执行 51.1 ms。两个规模都是一次索引范围扫描，没有排序和落盘；1,000 万条上读的行更多，卡片场景的有效行多了 7.6 倍，扫描随之变长。

**`planDashboardHours`（`EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)`，1,000 万条，30 天，721 个小时）**：执行 2.1 ms，规划 3.4 ms，读 13 块缓存页。在 721 个小时上做 `generate_series` 加窗口函数分组，`rollup_hours` 全表读取 721 行（`Seq Scan`，0.1 ms），`rollup_dirty`（空表）每小时探测一次，队列为空时 `q` 为空。结果 3 段：1 段可用，2 段 Live_Hour。5 次中位数 1.1 ms，不随记录数增长。
```
Sort (actual time=2.053..2.055 rows=3.00 loops=1)
  ->  GroupAggregate (actual time=1.520..2.042 rows=3.00 loops=1)
        ->  Incremental Sort (actual time=1.512..1.948 rows=721.00 loops=1)
              ->  WindowAgg (actual time=1.437..1.718 rows=721.00 loops=1)
                    ->  Sort (actual time=1.427..1.463 rows=721.00 loops=1)
                          ->  Function Scan on generate_series g_1 (actual time=0.082..1.056 rows=721.00 loops=1)
                                SubPlan 3: Seq Scan on security_audit_dashboard_rollup_hours b (actual time=0.014..0.101 rows=721.00 loops=1)
                                SubPlan 4: Seq Scan on security_audit_dashboard_rollup_dirty d (actual time=0.000..0.000 rows=0.00 loops=719)
                                SubPlan 7: CTE Scan on q (actual time=0.009..0.009 rows=0.00 loops=1)
Planning Time: 3.399 ms / Execution Time: 2.147 ms
```

**Live_Hour 读取**（汇总第 1 条语句里的 `base`）：`Parallel Append` 两个分支，各走一次 `security_audit_dashboard_index_time` 的范围扫描，读到 2,289 行，再按主键查记录表 2,289 次（`Buffers: hit=7272 read=1978`），整段 27 ms。修复前同一部分在 1,000 万条上是 9,134 ms。

**小时重算耗时**：
| 项目 | 1,000 万条 |
| --- | ---: |
| 高峰小时的记录数 | 393,889（原有 13,889 加写入 380,000，写在第 10 天前的一个小时里） |
| 写 380,000 条 / 投影 | 11.0 s / 17.1 s |
| 首次重算 | 18,259 ms |
| 再重算 3 次 | 17,069 / 15,171 / 14,981 ms，中位数 **15,171 ms** |
| 离线回填里 720 个小时的构建 | 526.7 s，平均 731 ms/小时 |
- 高峰小时重算与 4.11 原测（17.0 s）同一量级，随该小时的记录数增长，与总量无关。写入的 380,000 条在测完后用不触发触发器的会话删除，该小时重算一次，库的指纹（投影表、预聚合、用户出现表的行数和 `hashtextextended` 总和、队列、变更日志）与测前完全相同。

**与旧路径逐字比较**：
- 卡片场景：`legacyDashboard` 在 1,000 万条上跑了 **1,140.5 s（19.0 分钟）**，结果与 `dashboard` 的 `deepStrictEqual` 通过，`JSON.stringify` 文本也相同（去掉 `unprojected_count`）。
- 全部场景：旧路径 3 分 09 秒仍未结束，按任务约定中止，没有比较。旧路径在 100 万条上是 8.5 s，在 1,000 万条上的耗时远超线性外推（卡片场景 1,140 s，是 100 万条 8.2 s 的 139 倍），原因没有查。全部场景的新旧一致由 100 万条的比较和属性测试 14、16 覆盖，1,000 万条上没有验证。

**表的行数和大小**（1,000 万条，`pg_class.reltuples` 和 `pg_table_size` / `pg_indexes_size`，MB）：
| 表 | 行数 | 表 | 索引 |
| --- | ---: | ---: | ---: |
| `security_audit_records` | 10,000,000 | 9,768.4 | 1,782.9 |
| `security_audit_dashboard_index`（投影表） | 10,000,034 | 2,226.4 | 1,960.7 |
| `security_audit_dashboard_rollup` | 28,840 | 20.6 | 0.8 |
| `security_audit_dashboard_rollup_users` | 1,620,939 | 107.9 | 34.0 |
| `security_audit_dashboard_rollup_hours` | 721 | 0.1 | 0.0 |
| `security_audit_dashboard_queue`（已空） | 0 | 0.0 | 110.2 |
| `security_audit_dashboard_user_days`（0047，未使用） | 0 | 0.0 | 0.0 |
- 预聚合加用户出现表合计 163.4 MB，是投影表（含索引 4,187.1 MB）的 3.9%，与 4.11 原测（163.1 MB，3.8%）一致，P15 的数字不变。`stats` 每行平均 644 字节，最大 1,046 字节。
- `rollup_users` 每小时 939–2,250 行（721 个小时），行数随每小时不同用户数增长，不随记录数线性增长。账号数大于 500 时的增长未测。
- 队列表索引 110.2 MB（原测 881.5 MB）：这次库经完整扫描入队 1,000 万条再出队，没有调查为什么比 4.11 小。

**对需求 17.11 和 P14 的判断**：
- 首轮全部场景 +40.2%、小于 1 s，满足；复测 +53–58%，不满足；卡片场景 +93–107%，按两个场景都要求则不满足。结论取"未稳定达标"。机器同时有其他任务，两次测量差 11–13%，没有在安静的机器上再测。
- 增长的来源已经清楚：`users` 子查询随 `rollup_users` 的行数增长，行数随每小时的不同用户数增长，这正是 P14 预见的"汇总去重用户的代价随用户活跃度增长"。日表（迁移 0047，`security_audit_dashboard_user_days`，按北京日合并用户行）是针对它的方案：30 天读 30 个日行而不是 720 个小时行。0047 的表已经建好并有迁移测试，但**查询没有读它**，重算 `rewriteDay` 的改动没有提交（备份在 `/tmp/capbench/rewriteDay.patch`）。日表对 1,000 万条的耗时没有测，这一节不给估计。
- **日表方案的去留：未决定，`d50e06d4` 保留，等待编排方在两个方向中选择**：（a）把日表接进查询（补完 `rewriteDay`，回填日行，在这个库上重测）；（b）接受 40–58% 的全部场景增长，`git revert d50e06d4`，并把 D9 的增长口径与卡片场景的处理在需求里写明。

##### 按北京日的用户表（`cae8c279`、`001a2960`）：全部场景 +48%，小于 1 s，达标

上面的"日表方案去留"选了（a）：`cae8c279` 让构建器重建小时时在同一事务里重写该北京日的日行，`001a2960` 让汇总对整天读 `security_audit_dashboard_user_days`，不整天的部分仍读 `rollup_users`。以下是代码在 `9354dd68` 时的复测，库和机器同上，`src` 没有再改。

**结论**：
- **30 天汇总中位耗时：全部场景 75 → 111 ms（+48%），卡片场景 70.5 → 109.7 ms（+56%）。** 需求 17.11 只约束全部场景：+48% 不超过 50%，绝对值小于 1 s，达标。卡片场景 +56% 略超 50%，但 1,000 万条上只有约 110 ms。
- 同一份数据不带日表时是 247.8–279.2 ms（全部场景）和 229.8–246.7 ms（卡片场景），带日表后降到不到一半。100 万条也降了，所以增长百分比的分母更小，增长的绝对值只有 36–39 ms。
- 逐字比较：1,000 万条上 `legacyDashboard` 与 `dashboard`（去掉 `unprojected_count`）在全部场景和卡片场景的 `deepStrictEqual` 都通过，`JSON.stringify` 文本都相同。这补上了上一节全部场景没有比较的缺口。

**数据和环境**：1,000 万条库与上一节是同一个，`rollup_hours` 721 行，`rollup_version` 和 `projector_version` 都与代码一致，不需要重建小时。100 万条基线库 `rollup_hours` 720 行，版本一致。两个库先把 29 个整天的日行重写一遍（见下表），再测。查询周期固定为 `now-30d` 到 `now+60s`，超级管理员，`dimension=all`，每个场景 5 次取中位数。`planDashboardHours` 在两个库上都是 `available` 1 段、`live` 2 段（周期首日不足整天的部分，以及构建水位之后的尾部）、`hourly` 1 段、`days` 1 段（2026-11-24 至 12-23，29 个整天）。

| 项目 | 100 万条 | 1,000 万条 | 增长 |
| --- | ---: | ---: | ---: |
| 30 天汇总，全部场景，中位数（ms） | 75 | 111 | +48% |
| 30 天汇总，卡片场景，中位数（ms） | 70.5 | 109.7 | +56% |
| `users` 子查询，全部场景，`EXPLAIN ANALYZE`（ms） | 11.76 | 12.77 | |
| `users` 子查询，卡片场景，`EXPLAIN ANALYZE`（ms） | 7.85 | 9.6 | |
| `planDashboardHours` 中位数（ms） | 1.5 | 1.8 | |
| 重写 29 个整天的日行（s） | 2.7 | 17.6 | |
| `user_days` 行数 / 表 / 索引 | 65,250 / 8,680 kB / 1,888 kB | 65,250 / 8,672 kB / 2,352 kB | |
- 5 次原始值（ms）：1,000 万条全部场景 111 / 121 / 110 / 106 / 119，卡片场景 117 / 119 / 110 / 105 / 105；100 万条全部场景 76 / 75 / 81 / 74 / 73，卡片场景 71 / 72 / 70 / 70 / 70。
- `users` 子查询：1,000 万条上 `shared hit=1013`，没有读盘（`read` 为 0）；100 万条 `shared hit=1050`。结构是两路 `Append`：`rollup_users` 的索引扫描读周期首日那 1 个部分日的小时（1,000 万条上 19,600 行，过滤掉 16,400 行），`user_days` 的索引扫描读 29 个整天（35,525 行，过滤掉 29,725 行）。`HashAggregate` 输出 450 行。5 次中位数 10.2 ms（全部）和 8.2 ms（卡片）。上一节同一子查询读 88 万行、145.8 ms，这里读约 5.5 万行。
- 重写 29 个整天用的是每天最早一小时置 dirty 再由构建器重建（同事务删除并重写日行），所以 17.6 s 和 2.7 s 含重建小时本身，约 0.6 s/小时（1,000 万条）。1,000 万条库里原来就有 65,250 行日行，重写后行数不变。100 万条库另外重建了 1 个原有 dirty 的小时（2026-12-23 22:00），共 30 个小时。

**逐字比较**：
- 命令：`PgAuditStore.dashboard`（新路径，读日表）和 `legacyDashboard`（旧路径，逐行读记录）在 1,000 万条库上各取 30 天、超级管理员、`dimension=all`，两个场景（全部、卡片）各比一次，`assert.deepStrictEqual` 加 `JSON.stringify` 文本相等。
- 全部场景和卡片场景都一致。旧路径耗时 1,878.8 s 和 1,876.9 s：两个比较同时跑，抢磁盘，比上一节单跑的 1,140.5 s 长，不用作耗时数据。

**测试修复 `9354dd68`**：属性 14 里随机覆盖的断言 `requests rarely read users from the day table` 阈值是 60，观测均值在 57–60，并行回归里 1 次失败（`dayUsers` 为 57 和 60）。把 `dayUsers` / `dayUsersMixed` / `noDayUsers` 的阈值降到 30 / 15 / 30（均值约 57 / 48 / 96）。这是随机覆盖的偶发不足，不影响等价断言：`deepStrictEqual`、序列化和 `unprojected_count` 的断言在失败的那轮也都通过。修复后属性 14 并行 6 次全部通过，`tsc -p tsconfig.production.json --noEmit` 退出码 0。
### 4.12 离线回填基准（任务 19.4）：投影和续跑达标，1,000 万条的扫描阶段不可用
**结论**：
- **投影吞吐**：100 万条含完整扫描 12.8k 条/秒（78.3 s），不含扫描 27.5k 条/秒（36.4 s）；1,000 万条不含扫描 18.5k 条/秒（541.7 s）。预聚合构建（720 个小时）100 万条 47–71 s，1,000 万条 450–513 s。全程（投影加构建）100 万条 84 s（不含扫描），1,000 万条 992 s。
- **中断后续跑几乎没有额外开销**：投影阶段的额外耗时是 +0.6 s（100 万条含扫描）、-0.4 s（100 万条不含扫描）、+4.4 s（1,000 万条），都在 1% 以内。含预聚合阶段的全程差别（-25.3 s、+1.5 s、+66.6 s）由预聚合阶段自身的波动决定：同一个 1,000 万条的预聚合阶段单独跑过两次是 450.3 s 和 512.3–512.5 s。收到 SIGINT 到进程退出 11–112 ms，续跑从 5 万条的第一条进度行开始，没有重做已提交的批次。
- **与在线投影器并行**：100 万条（含扫描和不含扫描）和 1,000 万条各一次，投影表、预聚合、用户出现表、已构建小时、队列和 state 的指纹与单独运行完全相同，命令与在线投影器处理的条数之和等于总条数（每条只投影一次），在线投影器 0 错误。符合需求 14.7。
- **缺陷（需求 14.2）：Time_Backfill 的扫描页在深处极慢，1,000 万条上命令实际跑不完。** 取页语句的游标条件 `request_time<$1 OR (request_time=$1 AND id>$2)` 不能作为索引范围条件，计划从索引起点读到游标处再过滤。1,000 万条上一页（5,000 条）在游标深度 50% 处 20.9 s，90% 处 68.3 s（100 万条上 152 ms 和 229 ms）。按线性外推，2,000 页合计约 20 小时的量级，没有跑完。同一页的游标条件写成纯范围，各深度都是 7.5–14.9 ms。没有改 `src`，改法见下。

**机器和环境**：同 4.11（Apple M6，12 核，24 GiB，PostgreSQL 18.3，`shared_buffers` 128 MB，`synchronous_commit` 开启，机器同时在跑其他任务）。开始时 1 分钟负载平均 100 万条 3.1–4.4，1,000 万条 3.6。数据同 4.11：每条约 1 KB，30 天按时间顺序写入，500 个账号，4 个租户，造数时 `session_replication_role=replica`。

**方法**（`tests/bench-audit-backfill.local.ts`，命令 `audit-dashboard-maintenance.ts backfill` 是子进程，由 `tests/helpers/audit-backfill-cli.ts` 计时）：
- 一个造数库，三次克隆（APFS 写时复制），每个克隆跑一种方式，指纹取完立刻删除克隆：
  - A：命令跑到结束。
  - B：命令在已投影条数达到 `INTERRUPT_AT`（总条数的一半）后收到 SIGINT，退出码必须是 130，再启动命令跑到结束。
  - C：命令运行期间同进程内按生产组合运行在线投影器（每秒一次 `DashboardProjector.tick`，上限 2,000 条，之后 `DashboardRollup.run`，预算 1 s）。
- 投影阶段结束的时刻由旁路连接每 250 ms 查询 state 和队列得到（已完成版本为当前版本且队列为空），之后是预聚合阶段。命令自己只输出每 5 万条的进度和一行总结。
- **指纹**：对投影表、预聚合表（小时早于造数时刻所在整点）和用户出现表各取行数和 `sum(hashtextextended(行::text))`，加上已构建小时数、队列行数和 state。B、C 的指纹必须与 A 逐项相同，脚本里 `deepStrictEqual`，通过才继续。
- `PREQUEUE=1`：造数库里先把全部记录入队并把回填状态置为完成，命令只投影和构建，不扫描。1,000 万条只能这样跑（见缺陷）。
- 1,000 万条的另一次运行（4.11 的预聚合基准，同样 `PREQUEUE=1`，B 方式）：中断前 5,001,000 条用 268.5 s，续跑投影 283.5 s，预聚合 512.3 s，全程 1,064.4 s，投影 18.1k 条/秒，与下表一致。

**100 万条，命令含完整扫描**（造数库的记录按时间顺序，命令扫描并入队 100 万条）：
| 方式 | 总耗时 | 投影阶段 | 预聚合阶段 | 说明 |
| --- | ---: | ---: | ---: | --- |
| A 跑到结束 | 149.6 s | 78.3 s（12,771 条/秒；进度行中位数 13,466，最小 9,351，最大 22,707） | 71.3 s | 720 个小时 |
| B 中断 | 35.0 s | 停在已投影 500,000 条 | — | 退出码 130，退出耗时 11 ms，水位 `covered_from` 已输出 |
| B 续跑 | 89.3 s | 43.9 s | 45.4 s | 扫描 500,000 条，第一条进度行 50,000 条 |
| B 合计 | 124.3 s | 78.9 s（A 的 +0.6 s） | 45.4 s | 全程比 A 少 25.3 s，因 A 的预聚合阶段 71.3 s 是异常高值（其他运行 45–50 s） |
| C 与在线投影器并行 | 126.7 s | 78.5 s | 48.2 s | 在线 72,000 条（7.2%，60 次触发），命令 928,000 条，在线构建 356 个小时，命令 366 个 |
- 另有两次 100 万条含扫描的运行：4.11 的基准（只有 A 方式）投影 77.1 s、预聚合 50.4 s；较早一次 A/B/C（造数时间打散）投影 82.1 s、预聚合 48.7 s，续跑全程 -5.3 s，并行 -36.8%，指纹相同。

**100 万条，`PREQUEUE=1`（不扫描）**：
| 方式 | 总耗时 | 投影阶段 | 预聚合阶段 | 说明 |
| --- | ---: | ---: | ---: | --- |
| A 跑到结束 | 83.8 s | 36.4 s（27,482 条/秒；进度行中位数 27,840，最小 25,471，最大 29,499） | 47.4 s | |
| B 中断 | 17.9 s | 停在已投影 501,000 条 | — | 退出耗时 59 ms |
| B 续跑 | 67.3 s | 18.1 s | 49.3 s | |
| B 合计 | 85.3 s | 36.0 s（A 的 -0.4 s） | 49.3 s | 全程 +1.5 s（+1.7%） |
| C 与在线投影器并行 | 71.3 s | 37.4 s | 33.9 s | 在线 38,000 条（3.8%，36 次触发），命令 962,000 条，在线构建 292 个小时，命令 438 个，全程 -15% |
- 与含扫描相比，扫描和入队多花约 42 s（78.3 s 对 36.4 s）。

**1,000 万条，`PREQUEUE=1`（不扫描）**：
| 方式 | 总耗时 | 投影阶段 | 预聚合阶段 | 说明 |
| --- | ---: | ---: | ---: | --- |
| A 跑到结束 | 992.0 s | 541.7 s（18,461 条/秒；200 条进度行，中位数 21,079，最小 4,910，最大 24,307） | 450.3 s | 721 个小时（720 个加刚结束的当前小时） |
| B 中断 | 283.6 s | 停在已投影 5,001,000 条 | — | 退出耗时 112 ms |
| B 续跑 | 775.0 s | 262.5 s | 512.5 s | 第一条进度行 50,000 条 |
| B 合计 | 1,058.6 s | 546.1 s（A 的 +4.4 s，+0.8%） | 512.5 s | 全程 +66.6 s（+6.7%），其中预聚合阶段 +62.2 s |
| C 与在线投影器并行 | 837.9 s | 593.0 s（A 的 +9.5%） | 244.9 s | 在线 331,000 条（3.3%，287 次触发），命令 9,669,000 条，在线构建 406 个小时，命令 325 个，全程 -15.5% |
- 并行时命令的投影阶段慢 9.5%（原因没有查），但在线预聚合在命令还在投影时已经构建了一部分小时，命令自己的预聚合阶段缩短，全程反而更快。
- 1,000 万条的投影速率最小值 4,910 条/秒出现在一条进度行里（200 条里的 1 条），发生时没有采样，原因没有查。
- 克隆库结束时的大小：100 万条 1,747 / 1,746 / 1,754 MB（A / B / C），1,000 万条 16,853 / 17,235 / 17,335 MB。

**扫描页探测**（4.11 的 `ROLLUP=1` 基准，`SCAN_PROBE`；取页语句同 `PgDashboardIndexStore.backfillPage`，5,000 条一页，游标在整张表的不同深度，ms）：
| 游标深度（占全表比例） | 100 万条表 | 1,000 万条表 |
| --- | ---: | ---: |
| 1% | 21.4 | 234.2 |
| 10% | 24.3 | 3,943.7 |
| 25% | 70.3 | 1,492.4 |
| 50% | 151.8 | 20,949.3 |
| 90% | 229.2 | 68,279.2 |
| 同一页，游标写成纯范围 `request_time<$1`（各深度） | 4.1–11.5 | 7.5–14.9 |
- 1,000 万条上 10% 比 25% 慢，是缓存冷热的差别（每个深度只测 1 次）；整体随深度近似线性增长，90% 时约 76 s × 深度。
- 1,000 万条上 2,000 页的合计没有跑完；按上面的线性外推约 20 小时，即使每页平均只算 10 s 也要 5.5 小时。同一页写成纯范围的合计约 25 s。
- 命令第一次在 1,000 万条上（造数时间打散）运行时以 `audit_dashboard_maintenance_failed`（"数据库暂时繁忙，请稍后查询原请求。"）退出，原因没有单独核对，与扫描页超时一致但未证实。
- **可行的改法（没有验证）**：取页游标改成 `(request_time, id)` 行比较，或拆成两个范围分支再 `UNION ALL`，让 `security_audit_records_time` 直接定位到游标。这是 `backfillPage` 里的一条语句，不改变分页顺序和水位语义。需要决定后另开任务；改后重跑 `PREQUEUE` 以外的 1,000 万条。

**没有测的**：
- 1,000 万条含扫描的完整运行（原因见上），所以 1,000 万条的吞吐是不含扫描的数字。
- 100 万条之外、生产形态的数据：真实记录的 `raw` 大小和账号分布未核对。
- 多个命令并行、命令与多个 business-admin 实例并行。
- 冷缓存和生产磁盘。

**复现**（`xyuno-backend/services/xinyuzhou-api` 下，命令前缀同 4.11，需要超级用户）：
```
# 100 万条含扫描：约 8 分钟，约 2 GB（造数库）加克隆
RECORDS=1000000 node --import tsx tests/bench-audit-backfill.local.ts
# 100 万条不含扫描：约 5 分钟
RECORDS=1000000 PREQUEUE=1 node --import tsx tests/bench-audit-backfill.local.ts
# 1,000 万条不含扫描：约 65 分钟，造数库约 13 GB，另有克隆约 17 GB（写时复制，克隆写入越多占用越多），需要 30 GB 以上空闲磁盘
RECORDS=10000000 PREQUEUE=1 node --import tsx tests/bench-audit-backfill.local.ts
```
`INTERRUPT_AT`（默认总条数的一半）、`SEED_BATCH` 可调；结果写入 `.runtime/backfill-bench/backfill-<条数>.json`。
#### 修复后复测（任务 19.4，commit `366aae23`）：1,000 万条含完整扫描跑完，全程 1,329 s

**结论**：
- **1,000 万条含真实扫描的离线回填跑完了，全程 1,329 s（22.2 分钟）：投影阶段 802.3 s，预聚合阶段 526.7 s。** 4.12 原测里的缺陷（扫描页游标不走索引范围，外推约 20 小时）已由 `366aae23`（取页改为两个范围分支）修复，扫描阶段不再是瓶颈。
- 投影吞吐 12,464 条/秒（10,000,000 / 802.3 s，含扫描和入队）；200 条进度行的速率中位数 14,854，最小 2,181，最大 22,862 条/秒。4.12 原测不含扫描是 18,461 条/秒（541.7 s），所以扫描和入队在 1,000 万条上多花约 260 s（+48%）；100 万条上同一差别是 78.3 s 对 36.4 s。两个数据集不是同一份，只能当量级对照。
- 命令扫描 10,000,000 条，入队 10,000,000 条，投影 10,000,000 条，构建 721 个小时，结束时队列 0，`state` 为 `1/1/`（投影版本 1，回填目标 1，游标已清空）。
- **这一轮没有做中断续跑和与在线投影器并行的核对**。这两项沿用本节上面 4.12 的数据：1,000 万条（`PREQUEUE=1`）中断续跑投影阶段 +4.4 s（+0.8%），并行时指纹与单独运行相同，在线投影器 0 错误。含扫描的续跑和并行只有 100 万条的数据（续跑 +0.6 s，并行指纹相同）。1,000 万条含扫描的续跑、并行没有测。

**指纹**（回填结束时，投影表、预聚合表和用户出现表取行数和 `sum(hashtextextended(行::text,0))`，预聚合和用户出现表只取早于造数时刻所在整点的小时）：
| 项目 | 值 |
| --- | --- |
| 投影表 | 10,000,000 行，`-6894138666396663812643` |
| 预聚合 | 28,800 行，`-444773156620386154132` |
| 用户出现表 | 1,618,689 行，`-2771664814704838563894` |
| 已构建小时（早于造数时刻） | 720 |
| 队列 / `state` | 0 / `1/1/` |
- 4.11 的高峰小时测试往这个库写过 380,000 条再删除、重算该小时，测完指纹与上表完全相同。
- 数据同 4.11：每条约 1 KB，30 天按时间顺序写入，500 个账号，4 个租户，造数时 `session_replication_role=replica`，PostgreSQL 18.3，机器同时在跑其他任务。`tests/bench-audit-backfill.local.ts` 的 `PREQUEUE=1` 没有设；本轮用的是对已有造数库运行命令的临时脚本（没有提交）。

**更新 4.12 的"没有测的"**：1,000 万条含扫描的完整运行现在有数据（上面）；含扫描的 1,000 万条中断续跑和并行仍没有测。
### 4.13 空闲提速下的护栏基准（任务 20.4）：达标，默认值不需要降低
**结论**：
- **6 次投影器持续回填的运行全部达标：失败轮次 0 / 700，生成前检测 p95 307–321 ms（限值 350 ms）**，p99 313–344 ms。不带投影器的对照运行 p95 309 ms，同一配置重复一次 311 ms，投影器带来的增量在运行间的波动之内（最大一次 +12 ms）。`HEAVY_READERS=4` 与 `0`、`POOL=4` 与 `8` 四种组合都满足。
- **`AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX=10000` 不需要降低。** 投影器每次触发 10,000 条（10 个批次）用 0.9–1.5 s，读者和护栏没有受到可见影响：4 个读者的明细读取失败 0、`query_timeout` 0，Guardrail_Pool 等待 p95 全部为 0.0 ms，管理端池等待 p95 在 `POOL=8` 为 0.0 ms、`POOL=4`（4 个读者占满）为 16.2 和 19.2 ms。
- **实际回填速度远低于每秒 10,000 条：1.1–1.9k 条/秒。** 每次触发后接着运行 Rollup_Builder（空闲预算 10 s），回填把越来越旧的小时标记为需要重算，每次预聚合运行 p50 4.4–8.2 s、最长 9.3 s（构建 19–27 个小时），一轮触发加构建约 5–10 s，20 s 的窗口里只触发 3–4 次，共 3–4 万条。这是设计 21.3 的顺序（`tick` 之后运行 `rollup.run`）带来的，需求 16.2 的"每次触发最多 10,000 条"成立，"每秒"不成立。按这个速度，100 万条积压要 9–15 分钟，1,000 万条约 1.4–2.5 小时（外推，没有跑完整段）；离线回填命令（4.12）同样 1,000 万条约 16 分钟（不含扫描）。

**机器和环境**：同 4.11（Apple M6，12 核，24 GiB，PostgreSQL 18.3，`shared_buffers` 128 MB，机器同时在跑其他任务）。护栏、读者、投影器和预聚合构建都在基准进程内，PG 和检测模拟器在本机。

**参数**（命令前缀同 4.11；每个配置一个进程）：`TURNS=35`（每秒 35 轮，每轮 3 次检测，共 105 次/秒）、`SECONDS=20`（700 轮）、`DETECT_MS=150`（生成前两次检测，检测模拟本身 300 ms）、`AUDIT_ROWS=500000`、`HEAVY_READERS=4` 与 `0`、`GUARD_POOL=4`、`POOL=4` 与 `8`、`READ_TIMEOUT=8000`、`TOTAL_CAP=10000`、`AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX=10000`、`IDLE_BACKFILL=1`。

**方法**（`tests/bench-guardrail.local.ts`，新增 `IDLE_BACKFILL=1` 模式）：
- **造数**：50 万条近期记录（30 天内，已投影，预聚合已构建，回填已扫过），再写 100 万条更早的记录（31–61 天前，`session_replication_role=replica`，队列为空，回填还没有扫过）。造数结束时的状态：回填目标为当前版本、已完成版本为旧版本、水位 `covered_from` 在 30 天周期起点之前，所以读者按水位走新路径（运行中没有出现 `dashboard_index_fallback` 日志，各配置 0 条）。
- **投影器**：和生产组合根相同的顺序，每秒一次触发，上一次没结束就跳过；`DashboardProjector.tick({maxRecords: 10000, keepGoing: () => true})` 之后 `DashboardRollup.run(10 s)`，用管理端池（`POOL`）。它真的在回填：每次触发扫描更旧的页、入队、投影，水位向更早推进。
- **读者**：`HEAVY_READERS` 个循环调用 `dashboardRecords`（30 天明细第 1 页，每页 20 条，`dimension=all`），与护栏同进程同管理端池。
- **与 4.7 的差别**：4.7 的基准每个配置前先投影到队列为空且不运行投影器；这里投影器一直运行。投影器没有按看板活动降到 2,000 条（读者一直在读，生产里这时每次触发只有 2,000 条），基准强制用空闲上限，比生产的 busy 状态更重。
- 通过条件：失败 0，生成前检测 p95 ≤ 350 ms（`P95_LIMIT`）。

**结果**（每行一次进程运行，每次 700 轮）：
| 运行 | 读者 | Admin_Pool | 失败轮次 | 生成前检测 p50 / p95 / p99 (ms) | 明细读取：完成次数，p50 / p95 / max (ms)，失败 | Guardrail_Pool / Admin_Pool 等待 p95 (ms) | 基准进程 CPU | 结果 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | 4 | 4 | 0 / 700 | 304 / **307** / 314 | 3,736，20 / 47 / 97，0 | 0.0 / 16.2 | 0.21 核 | PASS |
| b（重复） | 4 | 4 | 0 / 700 | 305 / **310** / 326 | 3,547，21 / 50 / 137，0 | 0.0 / 19.2 | 0.22 核 | PASS |
| a | 4 | 8 | 0 / 700 | 305 / **321** / 344 | 3,858，19 / 42 / 99，0 | 0.0 / 0.0 | 0.20 核 | PASS |
| b（重复） | 4 | 8 | 0 / 700 | 305 / **311** / 318 | 4,133，18 / 34 / 70，0 | 0.0 / 0.0 | 0.24 核 | PASS |
| a | 0 | 4 | 0 / 700 | 305 / **309** / 313 | — | 0.0 / 0.0 | 0.07 核 | PASS |
| a | 0 | 8 | 0 / 700 | 305 / **311** / 329 | — | 0.0 / 0.0 | 0.09 核 | PASS |
| 对照：不运行投影器 | 4 | 8 | 0 / 700 | 305 / **309** / 317 | 477，103 / 559 / 650，0 | 0.0 / 0.0 | 0.11 核 | PASS |
- 事件循环延迟 p95 11–12 ms，最大 13–18 ms，每次运行相同量级；同时在途轮次最多 17–20。
- 对照运行是 `IDLE_BACKFILL=0`：50 万条已投影、队列清空、没有投影器，其余参数相同。

**投影器在这 20 s 里做了什么**：
| 运行 | 触发次数 | 声明 / 写入条数 | 投影速度 | 触发耗时 p50 / p95 (ms) | 预聚合运行 p50 / p95 (ms) | 本次构建小时数 | 错误 | 队列 | 水位 `covered_from` 向前推进 |
| --- | ---: | ---: | ---: | --- | --- | ---: | ---: | ---: | --- |
| 读者 4，池 4，a | 3 | 30,000 / 30,000 | 1,442 条/秒 | 1,176 / 1,423 | 5,645 / 6,644 | 19 | 0 | 2,100 | 约 1.9 天 |
| 读者 4，池 4，b | 3 | 30,000 / 30,000 | 1,347 条/秒 | 1,141 / 1,259 | 7,014 / 7,031 | 19 | 0 | 2,100 | 约 1.9 天 |
| 读者 4，池 8，a | 3 | 30,000 / 30,000 | 1,121 条/秒 | 1,279 / 1,538 | 8,242 / 9,273 | 19 | 0 | 2,100 | 约 1.9 天 |
| 读者 4，池 8，b | 3 | 30,000 / 30,000 | 1,289 条/秒 | 1,131 / 1,487 | 6,788 / 7,657 | 19 | 0 | 2,100 | 约 1.9 天 |
| 读者 0，池 4，a | 4 | 40,000 / 40,000 | 1,739 条/秒 | 918 / 974 | 4,728 / 6,043 | 27 | 0 | 2,100 | 约 2.2 天 |
| 读者 0，池 8，a | 4 | 40,000 / 40,000 | 1,935 条/秒 | 974 / 980 | 4,393 / 4,718 | 26 | 0 | 2,100 | 约 2.2 天 |
- 速度是"运行期间投影表新增行数 / 整个运行时间"，运行时间含最后一轮触发结束的等待（20.7–26.8 s），所以略低于触发期间的速度。每次触发 1,000 条一批、10 批共 10,000 条，耗时 0.9–1.5 s，即触发内 7–11k 条/秒，与护栏并行时低于 4.12 的离线速度（18–27k 条/秒）。
- 读者开启时触发更慢（1.1–1.3 s 对 0.9–1.0 s）、预聚合更慢（5.6–8.2 s 对 4.4–4.7 s），触发次数少一次。
- 队列终值 2,100，远低于 5,000 的入队上限，没有积压；这个数字的构成没有查。

**需要说明的几点**：
- 对照运行里读者明显更慢（p50 103 ms，完成 477 次，对其余 3,500–4,100 次、p50 18–21 ms）。4.7 记录过"每个进程里第一个配置读取更慢"的缓存冷热现象。这里投影器模式的造数多做了一次全量扫描和 719 个小时的预聚合构建（约 57 s），读取用到的页大概已在缓存里，对照没有。这个解释没有验证，不能据此说投影器让读取变快。
- 6 次投影器运行中 `HEAVY_READERS=4`、`POOL=4` 的管理端池等待 p95 16.2 和 19.2 ms：投影器、预聚合构建和 4 个读者共用 4 个连接。护栏用独立的 `GUARD_POOL`，不受影响（等待 0.0 ms）。
- `pg_stat_activity` 采样没有取到数据（采样语句有语法错误，输出全是错误行）。所有运行都达标，没有补采。
- 运行时间只有 20–27 s，每次 3–4 次触发，没有覆盖投影器长时间（几十分钟）持续回填的情况；水位只推进了 2 天左右，100 万条积压远没有处理完。是否在持续回填的整个过程中都达标，本次没有证据。
- 本机负载下 p95 的余量只有 29–43 ms（307–321 ms 对 350 ms），检测模拟本身占 300 ms，与 4.7 相同。

**复现**（`xyuno-backend/services/xinyuzhou-api` 下，命令前缀同 4.11，每个配置一个进程，每次约 3 分钟，造数约 1 分钟）：
```
IDLE_BACKFILL=1 AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX=10000 TURNS=35 SECONDS=20 DETECT_MS=150 \
  AUDIT_ROWS=500000 BACKFILL_ROWS=1000000 HEAVY_READERS=4 GUARD_POOL=4 POOL=8 \
  node --import tsx tests/bench-guardrail.local.ts
```
`HEAVY_READERS=0` 去掉读者，`IDLE_BACKFILL=0`（默认）是不运行投影器的对照。`BACKFILL_ROWS`、`BACKFILL_DAYS`（默认 30）控制更早的记录。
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

> **方向变更（2026-12-29）：** 不做 V4 节点接入（[差距清单](V4_FEATURES_ON_V1_GAP_20261229.md)）。6.1 的 V4 单节点现状与 V4 压测不再需要；6.2 的 SN 规划公式仍适用，并发生成数改按 v1 Client 多实例与唯一 worker 计算。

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

| 顺序 | 事项 | 前置条件 | 估计工作量 | 状态（2026-12-22） |
| --- | --- | --- | --- | --- |
| 1 | 第二项：补索引 | 无 | 0.5 天 | ✅ 0038 |
| 2 | 第三项：慢查询超时，加上 N5 的错误映射 | 确认 8 秒 | 0.5–1 天 | ✅ 按默认 8 秒实现，数值待确认 |
| 3 | 第四项 C：护栏单独连接池 | 确认连接预算 | 0.5–1 天 | ✅ 默认 4 个连接 |
| 4 | 第一项第一到第三步：结构化投影和 SQL 查询 | 确认 N3 | 3–5 天，含一致性校验 | ✅ 0039，N3 按明细为准 |
| 5 | 第五项：清理任务和触发器调整 | 确认保留期 | 2–3 天 | ✅ 0040、0041，保留期默认 180 / 7 天，待合规确认 |
| 6 | 第一项第四步：汇总预聚合，明细总数设上限 | 确认"10,000+" | 2–3 天，含前端 | ✅ 明细总数上限和前端"10,000+"在第一阶段完成；汇总小时预聚合和按北京日的用户表在第二阶段完成（0045、0047），1,000 万条 30 天汇总 111 ms（2026-12-23，见 8.1） |
| 7 | 第四项 D 和 F，以及 N4 | 架构决策 | 3–5 天 | ✅ 代码完成，D、F 默认关闭 |
| 8 | 第六项：SN 和节点规划，V4 压测 | 商务信息，V4 授权 | 视情况 | 未开始，不在本 spec |

## 八、完成状态与待决策事项（spec 最终检查点）

### 8.1 已完成

spec 的 21 条需求全部实施。`tasks.md` 共 142 项，完成 141 项，余下的是第二阶段最终检查点（任务 26，本节）。第一阶段（任务 1–15，74 项）在 2026-12-22 完成；第二阶段（任务 16–26，68 项）在 2026-12-23 完成，范围是第一阶段 8.3 里已经决定的事项。

#### 第一阶段（需求 1–11）

| 事项 | 需求 | 主要 commit | 实测 |
| --- | --- | --- | --- |
| 0038 清理与对账索引（第二项） | 2 | `a4dd15f7`、`f3ba0432` | — |
| 只读查询超时、`57014` → `503 query_timeout`、事务空闲超时（第三项、N5） | 3 | `f99cefa9`、`37d51e5a`、`34786a8b`、`1553bb7f` | 集成测试 `read-timeout-http`；100 万条用例按 `XYUNO_TEST_LARGE` 运行，常规回归中跳过 |
| 护栏独立连接池，含健康检查、关闭顺序、取连接监控（第四项 C） | 4 | `eb2a37c8`、`b4e07ad3`、`65b56f09`、`3ce4c565` | 见 4.6、4.7 |
| 汇总与明细的 R4 可见性一致（N3） | 8 | `f3bc553a`、`9e23c09a` | — |
| 0039 投影表、入队触发器、投影器、定时器（第一项第一、二步） | 1 | `7ae83fbb`、`dd22bde4`、`ca15a979`、`576ff9c7` | 投影约 2.3–3.1 万条/秒（不限速） |
| 明细与汇总改为投影表 SQL，未投影集合基于队列（第一项第三步） | 1 | `4bffb5c0`、`c38e52ef`、`29405d4f` | 100 万条：明细 12–35 ms，汇总 2.4–3.2 s（4.7 末尾） |
| 明细总数上限 10,000、前端"10,000+"和下一页判断、超时提示保留已加载数据 | 1.10–1.12、3.5 | `a995f8a3`、`a0c7097a`、`bad0c07a`、`1553bb7f` | 边界 9,999 / 10,000 / 10,001 条通过 |
| 卡住检测 30 秒后原子重领（N4） | 6 | `3e198f41`、`0a649c71` | — |
| 0040 清理时小时汇总跳过扣减、`RetentionJob`、每小时定时器（第五项） | 7 | `bca7a4ff`、`a848e7e0`、`fb8e752c` | 见 4.9 |
| 清理 DELETE 改为按主键删除、0041 `risk_reviews(audit_record_id)` | 7 | `c6b24ddd`、`4cfa7b9d` | 1,000 万行每批 0.33–0.47 s；清理期间护栏 p95 ≤ 335 ms，失败 0 |
| 案卷补投按案卷分组并发、满批连续领取 | 9 | `593d5ffb`、`4f8364d1`、`a53270cb` | 32/4 约 155 条/秒，600 条积压 3.8–4.4 s 追平（4.8.2） |
| 指标批次合并写入，失败退回逐条 | 10 | `140ec28c`、`4e4a463e` | 500 条一批 1 条语句（4.8.1） |
| 用户同步速率可配置、45 秒截止 | 11 | `c96177b2`、`3c6bd29e` | — |
| 护栏运行时抽取、护栏专用监听、`moderation` 角色、client 连接失败重试（第四项 D、F） | 5 | `aaebf423`、`da651efb`、`978814b0`、`87abcea0`、`02b26b98` | — |

护栏同进程验收（4.5 对 C）：4 个重读者与护栏同进程，12 个配置失败全部为 0，11 个生成前检测 p95 为 307–330 ms，1 个为 487 ms（4.7 末尾）。

#### 第二阶段（需求 12–21）

路径相对 `xyuno-backend/services/xinyuzhou-api/`，迁移在 `backend/migrations/business/`。

| 事项 | 需求 | 主要 commit | 实测 |
| --- | --- | --- | --- |
| 保留期在接入设置页面修改：0042 设置表、`PATCH` 接口和首次初始化、清理任务每次运行读取设置；business-admin 接入设置页新增数据保留面板和保留期 Dialog（`xyuno-business-admin/src/live/security-audit-retention.tsx`） | 12 | `3639705a`、`acee7ddf`、`52e76768`、`df5fc38d`、`9775c22e`；测试 `81cadda0`、`3f930623`、`a44b174c`、`0be3382d` | Property 11、12 和集成测试通过；默认值仍为 180 / 7 天 |
| 0043 `raw` 必须是 JSON 对象：先查存量，有违例报错终止，不改数据 | 13 | `06829098`；测试 `2ba1714a`、`62a66efe`、`42793e8f` | 1,000 万行：加约束 3.8 s，预检查 3.6–14.2 s，真实迁移 8.5 s；加约束期间写入阻塞 3,836 ms（4.10） |
| 离线回填命令 `src/runtime/audit-dashboard-maintenance.ts`，登记到 business-admin-server 并纳入发布包 | 14 | `791b1c32`、`15681039`；测试 `74246658`、`972f0614`、`33c1241a` | 1,000 万条含真实扫描全程 1,329 s（投影 802.3 s、预聚合 526.7 s，4.12 修复后复测）；1,000 万条不含扫描中断续跑投影阶段 +0.8%，与在线投影器并行指纹相同（4.12） |
| 0044 从新到旧回填与覆盖水位，看板按水位分段走新路径；回填游标改为两个可走索引范围的分支 | 15 | `c3c1319d`、`6198a2ea`、`8697a666`、`366aae23`；测试 `79506dc0`、`98c070ea` | 游标修复后：30 万条、游标深度 80% 处读一页 11.0 → 0.43 ms，读取块 13,000 → 271（`.kiro/specs/capacity-remediation/design.md:565`）；修复前 1,000 万条深页 20.9–68.3 s/页（4.12） |
| 看板空闲时提速：`DashboardActivity` 记录看板请求，投影器按空闲预算运行，默认空闲 60 s 后每次触发最多 10,000 条 | 16 | `caab7bed`、`3f15c764`；测试 `d4f5585e`、`66384cbf` | 投影器持续回填时护栏 6 次运行失败 0 / 700，生成前检测 p95 307–321 ms（限值 350 ms）；`IDLE_MAX=10000` 不需要降低（4.13） |
| 汇总小时预聚合：0045 预聚合表、`Rollup_Builder`、投影器触发后运行（`src/runtime/business-admin.ts:330-339`）；Live_Hour 改为逐区间索引范围扫描；0047 按北京日的用户表，整天的去重用户读日表 | 17 | `06cbc127`、`bc444105`、`507ecbc0`、`dde23a24`、`d02aeec9`、`4d0e0011`、`d50e06d4`、`cae8c279`、`001a2960`；测试 `53c75fbd`、`ba19669b`、`9e1dac08`、`199dd128`、`ef58cdfa`、`4367325a`、`9354dd68` | 30 天汇总：1,000 万条全部场景 111 ms、卡片场景 109.7 ms；比 100 万条（75 / 70.5 ms）增长 +48% 和 +56%；1,000 万条上与旧路径逐字相同（4.11 末尾） |
| 0046 清理相关的 11 张表 `autovacuum_vacuum_scale_factor = 0.01` | 18 | `282d1fbf`；测试 `68f68004` | 迁移测试通过；生产效果未测 |
| 两个及以上 `INFERENCE_MODERATION_ORIGINS` 必须开 `INFERENCE_MODERATION_CONNECT_RETRY=1`，否则启动报错（`src/runtime/inference-moderation.ts:38`） | 19 | `63887caa`；测试 `bd6be23b` | — |
| 部署说明 [CAPACITY_REMEDIATION_DEPLOYMENT_20261222.md](CAPACITY_REMEDIATION_DEPLOYMENT_20261222.md) | 20 | `3cc34d50`、`19a772e2` | — |
| `entries.test.ts` 修复：管理模型接口恢复对 `//providers/` 的路径解析，测试给 Client 传案卷对端 | 21 | `d4d3b3cc`、`3d7a204a`；测试 `f4618a93`；记录 `e2ed7041` | 带与不带存档变量都通过（8.3 第 12 项） |

**最终检查点发现并修复的问题**：Bun 运行时下 client 连接失败重试不生效。Node 的 `fetch` 把系统错误码放在 `error.cause.code`，Bun 放在 `error.code`，`connectFailure` 只看 `cause`，所以 Bun 下 `ECONNREFUSED` 不触发重试。`27e0ef45` 改为同时检查错误自身的 `code`（`src/runtime/inference-moderation.ts:42-49`）。另有 `43ad884d` 把 xinyuzhou-api 的 `fast-check` 依赖补进 business-admin-server 锁文件。

**最终检查点回归**（2026-12-23，HEAD `7cbb72a1`）：

| 范围 | 结果 | 说明 |
| --- | --- | --- |
| xinyuzhou-api `npm test` | 104 通过 / 0 失败 | |
| xinyuzhou-api `test:all` | 330 / 6 | 6 项都是基线已有的失败 |
| xinyuzhou-api `test:endpoints` | 12 / 2 | 2 项都是基线已有的失败 |
| `tests/split/entries.test.ts` | 通过 | |
| service-admin-server | 103 / 18 | 失败项与基线逐条相同 |
| business-admin vitest | 1041 / 1041 | |
| service-admin vitest | 97 / 97 | |
| 两个管理端构建 | 通过 | |

### 8.2 未做

- 1,000 万条含真实扫描的离线回填中断续跑，以及与在线投影器并行的指纹核对。现有数据是 1,000 万条不含扫描和 100 万条含扫描（4.12）。
- 空闲提速下持续数十分钟回填期间护栏的表现。4.13 每次只运行 20–27 s，水位只推进约 2 天。
- 冷缓存下 0043 的耗时。4.10 的表小于内存，第一次预检查 14.2 s 是本机测到的上界。
- 分区、`raw` 精简（第五项 3、4）。
- V4 接入工作清单（`docs/V4_INTEGRATION_RESEARCH_20261221.md` 第六节），未开始。2026-12-29 方向变更后已作废。
- 第六项 SN、节点规划和 V4 压测，未开始。2026-12-29 起 V4 压测不再需要，SN 规划改按 v1 Client 计算。

### 8.3 待决策

与 `.kiro/specs/capacity-remediation/design.md`「待决策事项」一致，并补充实施中发现的事项。第 1–12 项是第一阶段的待决策事项，已全部决定，第二阶段落地；第 13–16 项是第二阶段新增并已决定的事项；第 17–20 项是最终检查点新增、需要用户确认的事项。

| # | 事项 | 状态 | 结论 |
| --- | --- | --- | --- |
| 1 | D1–D7 默认值 | 已确认 | D4 的两个保留天数改为在接入设置页面修改（需求 12），默认 180 / 7 天不变；180 天保留期由用户确认采用，仍可在「安全审计 › 接入设置 › 数据保留」修改；D6 独立角色确认不启用；其余数值不变，都是配置项或常量 |
| 2 | `raw` 为 JSON `null` 让投影器停住 | 已落地 | 0043 加 `CHECK (jsonb_typeof(raw) = 'object')`，先查存量，有违例报错终止、不改数据（需求 13，`06829098`）；1,000 万行加约束 3.8 s（4.10） |
| 3 | 清理单条语句可能略超 5,000 行 | 已接受 | 改需求 7.5 原文：每批选出最多 5,000 条审计记录，一并删除的对账引用者不计入；代码不变 |
| 4 | `reconciled_to` 链深度 ≥ 2 | 已接受 | 接受并监控 `audit_retention_batch_failed`，日志字段和处理方式写入部署说明 |
| 5 | 首次部署和版本升级的回填窗口 | 已落地 | 离线回填命令（需求 14）、从新到旧回填加覆盖水位（需求 15）、看板空闲提速（需求 16）都已实现；1,000 万条含扫描离线回填 1,329 s |
| 6 | 汇总 100 万条仍 2.4–3.2 s | 已落地 | 小时预聚合（需求 17）加按北京日的用户表（0047），不做覆盖索引；1,000 万条 30 天汇总全部场景 111 ms |
| 7 | 护栏 p95 余量，是否仍需方案 D | 已接受 | 独立护栏角色暂不启用，启用与回滚方式写入部署说明；空闲提速下复测 p95 307–321 ms，失败 0（4.13）；487 ms 的原因仍未定位 |
| 8 | autovacuum 参数 | 已落地 | 0046 对按代码核对的 11 张表设 `autovacuum_vacuum_scale_factor = 0.01`（需求 18，`282d1fbf`） |
| 9 | `moderation` 角色公共端口 18092 | 已接受 | 保留 18091 / 18092，写入部署说明 |
| 10 | `INFERENCE_MODERATION_ORIGINS` 设置但未开重试 | 已落地 | 两个及以上地址未开重试时启动报错（需求 19，`63887caa`，`src/runtime/inference-moderation.ts:38`）；Bun 下重试不生效已由 `27e0ef45` 修复 |
| 11 | 本地演练库下不清理 | 已接受 | 维持现状：设置 `SECURITY_AUDIT_LOCAL_DATABASE_URL` 时不创建清理任务（`src/runtime/business-admin.ts:318-324`） |
| 12 | `tests/split/entries.test.ts` 失败 | 已落地 | 已修复（2026-12-22）。两个独立原因：① TS 移植的路径解析回归，`ModelRegistryController.manage` 用 `new URL(path, 'http://localhost')`，`//providers/` 被当成主机名，返回 404，已改为 `new URL('http://localhost' + path)`，恢复旧 `models.mjs:122` 按原始路径切分的行为（`d4d3b3cc`）；② 带 `XYUNO_TEST_CASE_ARCHIVE=1` 时测试创建的两个 Client 没传案卷对端，已传 `f.archivePeer`（`3d7a204a`）；`ClientCaseDelivery.start` 未改。新增 Property 20 属性测试（`f4618a93`）。结果：不带存档变量通过；带 `XYUNO_SPLIT_ENDPOINTS=1 XYUNO_TEST_CASE_ARCHIVE=1 XYUNO_CASE_TEST_LOOPBACK=1` 通过；`case-archive`、`model-*` 通过（`model-version-upgrade` 用 `bun test` 通过）；`tsc -p tsconfig.production.json --noEmit` 通过；service-admin-server `bun run test` 为 103 通过 18 失败，与修复前相同（缺 Python 解释器、ffmpeg、docker，另有路由目录用例）。同类写法（任务 24.1 执行者记录，只记录、未修改；行号已按 `grep "new URL("` 核对）：以下位置用 `new URL(path, base)` 解析请求路径，路径以 `//` 开头时第一段会被当成主机名。xinyuzhou-api：`src/api/middleware/http-request.ts:65`、`:80`，`src/runtime/server.ts:151`，`src/api/taxonomy.ts:46`，`src/api/review-http.ts:192`，`src/infrastructure/assets/local-storage.ts:22`；service-admin-server：`src/runtime/server.ts:141`，`src/api/admin-auth.ts:13`。其中 `http-request.ts:65` 解析出的 `pathname` 直接用于 `/healthz`、`/readyz` 和 `ownsHttpPath` 归属判断（`:67-77`），`server.ts:151` 解析出的路径用于 WebSocket 升级的 `ownsWebSocketPath` 判断；单独的 `//` 路径在这之前是否另有处理未核实 |
| 13 | 0043 延长部署停机（design P13） | 已接受 | 部署时 business-admin 已停止，没有写入方；1,000 万行增加停机约 10–20 s，不拆成 `NOT VALID` 加 `VALIDATE` 两步，不改迁移器 |
| 14 | 汇总去重用户的代价随用户活跃度增长（design P14） | 已落地 | design 表中的结论是"不按天合并"；之后 1,000 万条复测增长来自 `users` 子查询（4.11 修复后复测），改为采用按北京日的用户表（0047，`d50e06d4`、`cae8c279`、`001a2960`），`users` 子查询 145.8 → 约 10 ms。design 表的 P14 结论没有随之更新 |
| 15 | 预聚合的存储量（design P15） | 已接受 | 不限制天数；预聚合加用户出现表在 1,000 万条上合计 163.4 MB，是投影表的 3.9%；0047 日表约 11 MB |
| 16 | 离线回填的运行时机（design P16） | 已接受 | 维持部署说明的两种做法（停机内运行或启动后运行），不改部署脚本；1,000 万条停机内运行约 22 分钟（含扫描 1,329 s） |
| 17 | 卡片场景汇总增长 +56% | 已接受 | 接受；需求 17.11 明确只约束全部场景。1,000 万条比 100 万条增长 +56%，绝对值约 110 ms（70.5 → 109.7 ms）；全部场景 +48%，达标 |
| 18 | Bun 下整目录运行 split 测试的超时 | 已处理 | `ab88a07d` 把第二阶段的长用例（造数、回填、预聚合）设为 600 秒超时。整目录运行剩下的 13 个失败都是原有问题，清单见 `docs/BACKEND_ARCHITECTURE_TODO.md` 的 T1 条目 |
| 19 | business-admin-server 的 `test` 脚本 | 进行中 | 用户决定 split 测试尽量归 business-admin-server 运行，拆分由另一个任务进行，以拆分提交为准 |
| 20 | 残留的 `xyuno_case_*` 临时库 | 已处理 | 2026-12-24 删除 34 个无连接的 `xyuno_case_*` 库 |

部署说明（配置项、上线回填步骤、保留期、独立护栏角色、监控与回滚）：[CAPACITY_REMEDIATION_DEPLOYMENT_20261222.md](CAPACITY_REMEDIATION_DEPLOYMENT_20261222.md)。
