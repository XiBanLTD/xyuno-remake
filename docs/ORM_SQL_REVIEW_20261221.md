# business admin ORM/SQL 排查（2026-12-21）

范围：xinyuzhou-api 中服务 business admin 的工单、工作量、看板、审计查询。只做了测量和记录，没有改动业务代码。

## 测量方法

- 所有测量都在本地 loopback PG 的临时库上，数据为合成数据。脚本都只在本地运行：
  - `tests/bench-sql-audit.local.ts`：工单类查询。造数和上次工作台压测一样：50 名审核员，每张工单 5 条历史。可用 `ONLY=<名称>` 只跑一项，用 `PLAN_TEXT=1` 输出完整执行计划。
  - `tests/bench-dashboard.local.ts`：看板查询，用 `ACCOUNTS`、`MESSAGES`、`USAGE` 控制数据规模。
  - `tests/index-audit.local.ts`：迁移完整的 core、product、case schema 后，列出没有索引的外键和冗余索引。
- 公共环境变量：`env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" USER="$USER" LANG="$LANG" XYUNO_SPLIT_ENDPOINTS=1 XYUNO_CASE_TEST_LOOPBACK=1 XINYUZHOU_TEST_PG_BIN="$(pg_config --bindir)"`

## 一、耗时随数据量平方增长（最高优先级）

### 1. 人员工作量 `workload`（`src/data/cases/workload.ts`）

| 工单数 | 7 天（页面默认） | 30 天 |
| --- | --- | --- |
| 5,000 | 4.1 s | 未测 |
| 20,000 | 63.9 s | 94.6 s |

工单数增加 4 倍，耗时增加 15.6 倍。执行计划里有三处主要开销：

- `held` 对每张持有中的工单执行一次 `SELECT max(e.at) FROM entries e WHERE e.order_id=v.id ...`。`entries` 被引用了多次，所以会物化，物化后的 CTE 没有索引可用，每次都要扫描全部 10 万条历史。实测共执行 6,666 次，耗时 31.8 s。
- `dur` 对每条决定记录做同样的 LATERAL `max()`。实测共执行 9,203 次，耗时 41.8 s。
- `daily` 子查询对每名人员（50 次）重新计算 `hold_day`、`active_day` 和 `handled_day`。这几个 CTE 只被引用一次，PG 会把它们内联，结果窗口函数和排序要跑 50 遍。

**已完成（2026-12-21）**：
- 新增物化的 `handovers`（每个工单、每个接手人的接手时间）。`held` 改为按 `(order_id, recipient)` 先取 `max` 再 LEFT JOIN；`dur` 改为等值 JOIN 加 `GROUP BY` 取 `max`。
- `hold_day`、`active_day`、`handled_day` 标为 `MATERIALIZED`。
- 结果一致性：`tests/workload-equivalence.local.ts` 用 3,000 张工单造数，覆盖多次转派、无前任、他人决定、检查问题、非当前轮、证据不足和多租户。在 3 个租户范围 × 3 种来源 × 4 个日期窗口下，`workload` 和 `workloadDetail` 共输出 144 组结果，修改前后逐字节一致。
- 耗时（2 万张工单）：

  | 窗口 | 修改前 | 修改后 |
  | --- | --- | --- |
  | 7 天 | 63.9 s | 0.25 s |
  | 30 天 | 94.6 s | 0.41 s |

  `workloadDetail` 不受影响，仍为 18 ms。
- 测试：`tests/split/workload.test.ts`、`tests/split/workflows.integration.mjs` 通过；生产配置类型检查通过。

### 2. 数据看板作品与角色卡排行（`src/data/repositories/product-dashboard.ts`）

| 规模（账号 / 消息 / 作品） | kpiDaily | workRows | cardRows | activitySeries（MAU） |
| --- | --- | --- | --- | --- |
| 2,000 / 20 万 / 600 | 266 ms | 336 ms | 100 ms | 135 ms |
| 6,000 / 60 万 / 1,800 | 1,681 ms | 2,710 ms | 764 ms | 538 ms |

规模扩大 3 倍，耗时增加 6 到 8 倍。

- **`workRows`**
  - 对每个作品做一次 LATERAL `sum(turns) FROM conversation_turns WHERE work_id=... OR publication_id=...`，扫描整个物化 CTE，共执行 1,800 次。
  - `product_collections` 只有以 `account_id` 开头的唯一索引。按 `publication_id` 统计收藏时，每个作品都要顺序扫描一次全表。
- **`cardRows`**：对物化 CTE 做同样的逐作品 LATERAL 扫描。
- **`kpiDaily` 的 `active`**：`daily_conversations` 连接 `shared_works` 的条件是 `ON v.work_id=p.source_work_id OR v.publication_id=p.id`。因为条件里有 OR，PG 只能用嵌套循环，实测循环 23,444 次乘以 1,800 行。
- **`messages`**：表上没有 `created_at` 索引。`kpiDaily`、`workRows`、`cardRows` 都按时间范围顺序扫描整张 `messages`，一次 overview 就要扫 3 遍。`messages` 是产品库里最大的表。
- **快照构建**：`buildSnapshot` 会算两遍，一遍当前周期，一遍上一周期。两遍都在同一个事务连接上串行执行，上面这些开销都要乘以 2。

**已完成（2026-12-21）**：
- `conversation_turns` 增加输出 `conversation_id`，这个 CTE 只在内部使用。
- `workRows`：会话轮次改成两个等值连接后 `UNION`，按（作品，会话）去重再求和，所以同时匹配两种条件的会话只计一次。收藏数改成先 `GROUP BY publication_id` 再连接。
- `cardRows`：带发布 id 的轮次和"没有发布 id、按来源归属"的轮次是两个不相交的集合，分别预聚合后相加。"没有其他作品共用同一来源"改成按来源计数等于 1。
- `kpiDaily` 的 `active`：两个等值连接 `UNION ALL` 后取 `count(DISTINCT id)`。
- 结果一致性：`tests/dashboard-equivalence.local.ts` 造数覆盖同时匹配、只匹配一种、发布 id 为空串或缺失、共用来源、无来源、私有、下架、待审、演示租户。在 3 个时间窗口 × 7 种筛选下，共 84 组结果（`workRows` 再分两种审核状态），修改前后逐字节一致。
- 耗时（6,000 账号、60 万消息、1,800 作品）：

  | 查询 | 修改前 | 修改后 |
  | --- | --- | --- |
  | `kpiDaily` | 1,681 ms | 105 ms |
  | `workRows` | 2,710 ms | 54 ms |
  | `cardRows` | 764 ms | 55 ms |

- 测试：看板相关的 9 个测试文件全部通过；生产配置类型检查通过。
- 未处理：`messages` 的时间范围索引并入第 4 项单独评估。

## 二、逐行重复执行的子查询（中优先级）

| 查询（2 万工单） | 耗时 | 说明 |
| --- | --- | --- |
| `counts` | 81 ms，审核员视角 100 ms | 共享缓存命中 45,302 个块，是 `orders` 的 9 倍。`currentRound` 是一个 `NOT EXISTS case_files` 子查询，在 6 个 FILTER 里各执行一次。 |
| `workbenchTrend`（30 天） | 148 ms | `ownership` 被内联，窗口函数和排序按天重复跑 30 遍。改成 `MATERIALIZED` 就只算一遍。 |
| `workbench` | 100 ms | 同一个问题，要跑 7 遍。 |
| `orders team` | 45 ms | 默认按 `o.id` 排序，需要顺序扫描全部工单再过滤。 |
| `notices` | 34 ms | 可以接受。 |

## 三、在 JS 里拉全量数据再过滤

- **审计看板记录列表 `dashboardRecords`**（`src/data/security-audit/repository.ts:58-110`）
  - 每次翻页都按 1,000 条一批，把所选周期内的全部审计记录（含 `raw` jsonb）读到 JS。
  - 在 JS 里过滤并计算 `total`，最后只返回一页。
  - 读取量和周期内的记录数成正比，和页码无关，整个过程占用一个事务连接。
  - 过滤逻辑依赖 JS 端的证据投影（`dashboardMatches`、`DashboardEvidenceProjection`），无法直接搬进 SQL。需要先确认哪些条件可以下推，属于中高风险改动。
- **作品推流列表**（`calculateDashboard` 的 push 视图）
  - 每页都调用 `workRows` 计算全部作品，再在 JS 里排序和分页。
  - 热度的百分位依赖全量作品，这一点是口径要求。只要第 2 项修好，这里会随之变快。

## 四、连接占用

- 看板 overview 走的是 `readDashboardSnapshot`，它在一个事务的 `PoolClient` 上执行（`src/runtime/product-operations-admin.ts:88`）。
  - 所以 `Promise.all` 里的 11 条查询会在同一个连接上串行执行，并不会同时占满 4 个连接。
  - 冷启动或快照过期需要重建时，一次请求会占住 1 个连接，持续时间等于两个周期全部查询的耗时之和。
- 工作量详情 `workloadDetail` 用 `Promise.all` 在连接池上并发执行 3 条查询，会同时占用 3 个连接。前端先请求 `workload`，再请求详情，叠加第 1 项的耗时，一次详情查看可能长时间占住大部分连接池。

## 五、索引

在迁移后的完整 schema 上实测，有 41 个外键的列上没有索引。和 business admin 相关的有：

- `business_archive.work_order_notice_reads(order_id)`：ON DELETE CASCADE，但工单不会被删除，影响小。
- `business_archive.work_orders(workflow_id, version)`。
- `business_archive.security_audit_records(reconciled_to)`：每条审计查询都带 `reconciled_to IS NULL`。
- `product_tickets`、`product_withdrawals`、`product_earnings`、`product_orders`、`product_reports(account_id / target_account_id)`：运营待办计数和资源计数都通过 `account_id` 连接 `accounts`。目前是"先扫资源表，再按主键查账号"，在资源表不大时可以接受。

其余（`conversation_*`、`message_candidates` 等）属于用户端删除路径，不在这次范围内。

没有发现被更长索引覆盖的冗余非唯一索引。

其他缺失的访问路径：
- `work_orders` 只有 `(tenant_id, state, id)` 一个索引，缺少 `(tenant_id, created_at, id)`，按创建时间排序的工单列表用不上索引。
- `account_activity_days` 只有 `(account_id, day)` 主键，按 `day` 范围统计的 DAU、MAU、cohort 查询只能顺序扫描全表。
- `frozen_moderation_jobs` 缺少 `(case_id, attempt_id)` 部分索引，相关查询发生在持有工单 `FOR UPDATE` 行锁期间。

## 建议顺序

1. ~~`workload`：去掉相关子查询，加 `MATERIALIZED`。~~ 已完成。
2. ~~看板 `workRows`、`cardRows`、`kpiDaily`：改成预聚合加等值连接。~~ 已完成。
3. `workbench` / `workbenchTrend` 的 `ownership` 加 `MATERIALIZED`；`counts` 里的 `currentRound` 改为每行只算一次。
4. 索引：每个候选索引都先在本地实测（压测脚本支持 `EXTRA_SQL`），只保留确实有收益的。
   - **已加**：`frozen_moderation_jobs(case_id, attempt_id) WHERE state IN ('pending','claimed','recorded')`，业务 migration `0036`。造 5 万个未完成任务后，持锁读取工单的平均耗时从 9.41 ms 降到 0.54 ms。
   - **不加**：`work_orders(created_at, id)` 或 `(tenant_id, created_at, id)`。2 万张工单按创建时间排序时，耗时都在 19–20 ms，和不加一样，因为列表的翻页条件写成了 OR，用不上索引。
   - **不加**：`account_activity_days(day)`。规划器会改走索引嵌套循环，`activitySeries`（MAU）从 456 ms 变成 1,489 ms，`kpiDaily` 也变慢。
   - **暂不加**：`messages(created_at) WHERE active AND role='user'`。6,000 账号时 `workRows` 和 `cardRows` 各快约 15 ms（55→38、46→32），`kpiDaily` 反而慢约 15 ms（98→113）。看板读的是快照，这点收益抵不上用户消息表每次写入都要多维护一个索引的成本，等有真实写入量数据再定。
6. ~~安全告警消息~~ 已完成，原因和第 5 项相同：
   - **原因**：输出列里有 `last_at::text`，所以 `alertNotices` 和 `alerts` 的 `ORDER BY last_at` 实际按文本排序，用不上 `(tenant_id, status, last_at DESC)` 索引；同一秒内的告警顺序也是乱的，例如 `19` 排在 `19.52` 前面。分页用的是 OFFSET，而文本排序本身是确定的，所以不会重复或遗漏，只是同一秒内的先后不对。
   - **修改**：两处 `ORDER BY` 改为 `moderation_alerts.last_at`。
   - **评估后不做的**：把列表和未读数合成一条语句。要经过 jsonb 聚合，会改变返回对象的字段顺序，而省下的只是一次本地往返。
   - **评估后不加的**：新索引。改完排序后现有索引已经够用，最慢的是超级管理员查看全部已关闭告警，约 13.6 ms。
   - **结果**：用 5 万条告警（约 90% 已关闭，同一秒内有 4 种不同位数的小数）在 16 种组合下对比。租户范围内的结果完全一致；全局（`tenant=null`）按状态查询时，只有同一秒内的先后变成按时间排列。
   - **耗时**：

     | 查询 | 修改前 | 修改后 |
     | --- | --- | --- |
     | 全局告警列表 | 52–84 ms | 8–14 ms |
     | 未读消息（全局默认订阅） | 10.2 ms | 7.4 ms |
     | 租户内已关闭告警 | 11–14 ms | 0.2–0.3 ms |

   - 测试：case-archive 测试通过，生产配置类型检查通过；本地脚本为 `tests/bench-alerts.local.ts`。

5. ~~审计看板记录 `dashboardRecords`~~ 已完成，实际原因和最初的判断不一样：
   - **原因**：查询把 `request_time::text` 作为输出列，`ORDER BY request_time` 实际按这个**文本**排序，于是用不上 `(request_time DESC, id)` 索引，每取一批 1,000 条都要扫描全周期再排序。审计看板统计 `dashboard()` 的批量读取也有同样的问题。JS 端的过滤只占约 1 秒，拉取全周期数据本身只要 0.3 秒。
   - **同时是一个正确性问题**：文本顺序和时间顺序不一致，例如 `55.123 < 55.5 < 55.52 < 55`（整秒的值排在后面）。游标翻页时，同一秒内的记录会被重复读或漏读。用 6,000 条同秒密集、小数位数不同的记录实测：旧写法列表合计 6,003 条，实际去重后只有 5,984 条，有重复也有遗漏；新写法 6,000 条，每条一次，并且和统计合计一致。这个问题本应只记录，但它与性能修复是同一行代码，按时间排序是这段代码原本的意图，所以一并修正并在此说明。
   - **修改**：两处 `ORDER BY` 改为 `security_audit_records.request_time`，即按表里的时间列排序。
   - **耗时**（20 万条记录，30 天）：

     | 接口 | 修改前 | 修改后 |
     | --- | --- | --- |
     | 明细列表（默认） | 8.9 s | 1.1 s |
     | 明细列表（其他筛选） | 8–32 s | 1.1–1.2 s |
     | 看板统计（全部或角色卡） | 36 s | 1.2–1.3 s |

   - 测试：安全审计相关的 8 个测试文件全部通过。本地脚本为 `tests/bench-audit-records.local.ts` 和 `tests/audit-records-order.local.ts`。
   - 剩下约 1 秒用于在 JS 里逐条判断过滤条件并计算 `total`。要把这部分放进 SQL，需要先把证据投影搬到 SQL 里，暂不做。

每一项单独提交。改动前后都要用同一份数据核对结果完全一致，并跑对应的集成测试。
