# Design Document

## Overview

本设计对应 `requirements.md` 的 21 条需求（第一阶段 1–11，第二阶段 12–21，第二阶段见 C15–C25），全部改动在 v1 业务后端 `xyuno-backend/services/xinyuzhou-api`（下文简写路径，均相对该目录）和运营管理前端 `xyuno-business-admin/src`。

目标：

1. 审计看板不再把整个周期的审计记录读进 JS，改为在窄表上用 SQL 统计和分页，结果与现在逐字段一致。
2. 护栏检测和管理端查询使用不同的连接池，管理端查询不能再让对话失败。
3. 审计数据可以按保留期平稳清理，历史小时统计不受影响。
4. 修复排查中发现的 R4 可见性不一致、检测记录卡在进行中、超时错误映射缺失。
5. 补齐接入链路的吞吐：案卷补投从约 4 条/秒提到按 Business 延迟可达数十至上百条/秒；指标批次从逐条往返改为一条语句；用户同步速率可配置。

### 关键决策

| # | 决策 | 理由 | 放弃的方案 |
| --- | --- | --- | --- |
| K1 | 投影列由 JS 计算，存进结构化表 `security_audit_dashboard_index`；SQL 只在这张表上筛选 | 证据解析逻辑（`auditResultEvidence`、`dashboardLabels`）只保留一份，不在 plpgsql 里重写 | 在 SQL 里重写解析（两份实现必然漂移）；改读 `moderation_metric_facts`（口径不同，见需求 1.8） |
| K2 | 用触发器写"待投影队列"，后台投影器从队列取 | 找出新增和修改的记录不需要扫全表；revision 变化天然入队 | 按 `first_synced_at` 水位扫描（更新不改水位，漏掉 revision 变化） |
| K3 | 查询时把未投影的记录用旧路径算出后合并；未投影集合取自待投影队列（`security_audit_dashboard_queue JOIN security_audit_records`），依赖队列不变量（见 C4） | 任何时刻结果都精确一致，投影器延迟只影响速度不影响正确性；求未投影集合的代价随队列长度增长，与审计表大小无关 | 只查投影表（最近几秒的记录会漏）；对审计记录做 `NOT EXISTS` 反连接（首版实现，每次请求全表扫描，50 万条时 289–459 ms、约 420 MB 临时文件，4 个读者并发时使护栏验收失败） |
| K4 | 未投影条数超过 10,000，或投影状态的版本不等于 `PROJECTOR_VERSION` 时，整个请求退回旧路径 | 首次回填、版本升级或投影器停摆时，合并逻辑的内存和耗时有上界；版本不一致时队列不变量不成立 | 无上界合并 |
| K5 | 护栏独立连接池放在同一进程里（需求 4），独立角色作为可选部署（需求 5） | 改动最小即可消除实测到的失败；独立角色涉及多实例规则，需要单独批准 | 直接拆进程 |
| K6 | 清理时通过会话变量让小时汇总触发器跳过扣减 | 保留历史统计，不需要改 metrics 读取逻辑 | 先归档小时表再删除（多一张表、多一套读取逻辑） |
| K7 | 卡住的检测用一条 `INSERT ... ON CONFLICT DO UPDATE ... WHERE` 原子重领 | 单条语句持行锁，并发下只有一个请求胜出 | 先查再改（有竞态） |
| K8 | 案卷补投按 Case_Key 分组：组内串行、组间并发；整批成功且满批时同一次触发内继续领取 | 现状每批内已按 `version` 串行，分组后同一案卷的顺序不变；Business 端按 `(domain, case_id)` 加咨询锁，不同案卷本来就独立 | 全部并发（同一案卷乱序，`exposure_observed` 先到会得到 503 并多一轮重试）；每案卷只领最早一条（`DISTINCT ON` 需改领取语义） |
| K9 | 指标批次用一条多行 upsert，键重复或语句失败时整批退回逐条写入 | 逐条写入是参照实现，退回后提交结果和错误与现状完全一致 | 整批放进一个事务（语句失败时前面已写入的会一起回滚，与现状不同） |
| K10 | 账号摘要接收不改，只测量 | 每条有独立事务和账号锁，合并会改变事务边界；按目标规模（约 100 条/秒）逐条处理够用 | 并发处理不同账号（失败时后面的条目也会被写入，与现状不同） |

### 第二阶段目标与关键决策

第二阶段处理第一阶段留下的待决策事项（见文末「待决策事项」的结论列）：

1. 保留期由超级管理员在接入设置页面修改，清理任务每次运行读取当前值。
2. `raw` 加 JSON 对象约束，投影器不再被异常记录卡住。
3. 回填提速：离线回填命令、从新到旧回填加覆盖水位、看板空闲时提速。
4. 汇总按小时预聚合，30 天汇总的耗时不再随审计记录总量增长。
5. 清理相关表的 autovacuum、client 多地址配置校验、部署说明、`entries.test.ts` 修复。

| # | 决策 | 理由 | 放弃的方案 |
| --- | --- | --- | --- |
| K11 | 保留期放在新的单行表 `security_audit_retention_settings`，独立 revision；每个 revision 另记一行修改记录 | 同步设置的 `change()` 要求同步租约空闲（`src/data/security-audit/repository.ts:45-48`），保留期修改不应被同步任务挡住；同步设置在本地演练模式下读 `auditDb`（`src/runtime/business-admin.ts:155`），而清理只在主库运行（`business-admin.ts:318`）；接入设置页面现有修改只在设置行记 `updated_by`（`backend/migrations/business/0017-security-audit.sql:8`），没有历史，无法查到谁在何时改小了保留期，所以按数据接入设置的做法（`0013-ingest-settings.sql` 的 `ingest_settings_revisions`）逐 revision 记录 | 在 `security_audit_settings` 上加列（与同步设置共用 revision 和租约检查，两个表单互相冲突） |
| K12 | 改小保留期时的确认是同一个 Dialog 的第二步，不弹第二层确认 | `docs/ADMIN_UI_GUIDELINES.md:206` 要求确认操作复用 GuardedDialog 及原关闭守卫，不叠加第二层确认 | 嵌套 AlertDialog |
| K13 | `raw` 约束迁移先查存量，有违例就 `RAISE EXCEPTION` 终止，不改数据 | 用户决定不静默修数据；五条写入路径都写对象（C17），存量违例只可能来自人工或测试数据，需要人看 | 迁移里把 `null` 改成 `{}` |
| K14 | 回填按 `(request_time DESC, id ASC)` 扫描，用覆盖水位判断"周期起点晚于水位的请求"可用新路径 | 运营最常看最近 30 天；水位以上的记录满足与 C4 相同的队列不变量，结果精确一致；扫描顺序与现有索引 `security_audit_records_time (request_time DESC, id)` 相同 | 按 id 扫描（第一阶段做法，回填完成前没有任何时间范围可用）；按小时分段混用新旧路径（合并逻辑复杂，收益只在跨水位的周期） |
| K15 | 离线回填命令直接循环调用投影器的 `backfill()`、`projectBatch()` 和 Rollup_Builder，不另写一套 | 结果与在线投影相同由构造保证；与在线投影器并行时靠现有的状态行锁和 `SKIP LOCKED` 互斥 | 离线命令用 `COPY` 批量写投影表（快，但要另写一套投影和 revision 校验） |
| K16 | 空闲提速只看本进程的看板请求活动 | 看板请求只在 Business_Admin 进程处理，投影器也只在这个进程运行（单调度器），不需要跨进程信号 | 看数据库负载（指标间接，阈值难定） |
| K17 | 汇总小时预聚合以"小时 × 筛选单元 × 记录分段"为行，各维度选择的部分统计放在同一行的 jsonb 里；用只追加的变更日志标记脏小时；去重用户另建"用户 × 小时"表 | 看板周期总是整北京日，等于整 UTC 小时，没有半小时边界；计数可相加，首次出现取各小时最早记录再统一排名，观察起止取最小/最大；去重用户不可相加，只能存到用户粒度；只追加的日志不需要行锁，护栏写入路径不受影响 | 每次写入时增量更新预聚合（首次出现和观察起止不可减，删除后无法回退）；按天预聚合（当天一直是脏的，重算一天的代价是一小时的 24 倍）；HyperLogLog 估算去重用户（结果不精确） |
| K18 | autovacuum 只在表级设置 `autovacuum_vacuum_scale_factor = 0.01` | 触发间隔约等于保留天数的 1%：审计记录保留 180 天时约 1.8 天的删除量触发一次，与日写入量无关（见 C22） | 改数据库级参数（影响全部表） |
| K19 | `entries.test.ts` 不带存档变量时的失败是 TS 移植的路径解析回归，修产品代码恢复旧行为；带存档变量时的失败是测试没传案卷对端，修测试 | 根因见 C25 | 改测试期望（会掩盖回归） |

### 待确认的数值（来自 requirements.md 的 D1–D7）

管理端读取超时 8 秒；护栏池 4 个连接；R4 以明细为准；去重表保留 7 天、审计记录保留 180 天；明细总数上限 10,000；独立护栏角色和 client 重试默认关闭；案卷补投每批 32 条、4 路并发；用户同步保持 20 个、3 路、5 秒。这些都是配置项或常量，确认后只改数值。第二阶段起 D4 的两个保留天数改为接入设置页面的持久化值（C15），默认值不变。第二阶段新增 D8（空闲判定 60 秒、空闲时每次触发最多 10,000 条）和 D9（30 天汇总的性能目标）。

## Architecture

```mermaid
flowchart LR
  subgraph Node[V4 client 节点]
    MC[Moderation_Client]
  end
  subgraph BA[Business_Admin 进程]
    GR[护栏内部接口<br/>/internal/v1/inference-moderation]
    ADM[管理端 API<br/>审计看板等]
    BG[后台任务<br/>投影器 / 清理 / 其余 7 个]
  end
  MOD[(可选 Moderation_Role<br/>只有护栏接口)]
  GP[[Guardrail_Pool 默认 4]]
  AP[[Admin_Pool 默认 4，建议 8<br/>只读事务 statement_timeout 8s]]
  DB[(business_archive)]
  MC -->|3 次/轮| GR
  MC -.可选 连接失败重试.-> MOD
  GR --> GP --> DB
  MOD --> GP
  ADM --> AP --> DB
  BG --> AP
```

审计数据流：

```mermaid
flowchart TD
  W[写入审计记录<br/>护栏保存 / 供应商同步 / 冻结作品] --> R[(security_audit_records)]
  R -->|AFTER INSERT / revision 变化 触发器| Q[(security_audit_dashboard_queue)]
  Q -->|投影器每秒最多 2,000 条| P[JS 计算投影列]
  P --> I[(security_audit_dashboard_index)]
  I --> S[看板 SQL 统计与分页]
  Q -->|队列中的记录 JOIN 审计记录| L[旧路径 JS 计算]
  S --> M[合并结果]
  L --> M
  M --> API[汇总 / 明细 / 导出]
```

## Components and Interfaces

### C1. 数据库迁移

新增四个业务迁移（0041 为实施中追加），追加到 `src/data/cases/migrations.ts` 的列表末尾（当前最后一个是 `0037`）。

- **`0038-audit-retention-indexes.sql`**（需求 2）

  ```sql
  CREATE INDEX security_audit_records_reconciled_to ON business_archive.security_audit_records (reconciled_to)
      WHERE reconciled_to IS NOT NULL;
  CREATE INDEX moderation_requests_created ON business_archive.moderation_requests (created_at);
  CREATE INDEX moderation_request_bindings_created ON business_archive.moderation_request_bindings (created_at);
  ```

  迁移在事务里执行，不能 `CONCURRENTLY`。当前数据量下锁表时间为秒级；如上线时表已经很大，改为维护窗口手动 `CREATE INDEX CONCURRENTLY`，迁移文件改成 `CREATE INDEX IF NOT EXISTS`（同名索引已存在时跳过）。

- **`0039-audit-dashboard-index.sql`**（需求 1）：建 `security_audit_dashboard_index`、`security_audit_dashboard_queue`、`security_audit_dashboard_state`，以及入队触发器。DDL 见 Data Models。

- **`0040-metric-rollup-retention.sql`**（需求 7.7、7.8）：重建 `moderation_metric_rollup()`，在函数开头加：

  ```sql
  IF current_setting('xyuno.retention', true) = 'on' THEN RETURN NULL; END IF;
  ```

  只有清理事务会设置这个会话变量（`SET LOCAL`），其余删除和更新照旧扣减。

- **`0041-risk-review-audit-record-index.sql`**（需求 7，实施中追加，commit `4cfa7b9d`）：`CREATE INDEX risk_reviews_audit_record ON business_archive.risk_reviews (audit_record_id)`。清理选批的 `NOT EXISTS` 按 `audit_record_id` 查 `risk_reviews`，原来只能走首列为 `tenant_id` 的唯一键，依赖 PG 18 的 skip scan，每条记录每个租户一次索引搜索；1,000 个租户、102 万条复核时选批 36.9 s，建索引后 36 ms（整改方案 4.9 节）。`audit_record_id` 为 `NOT NULL`，建完整索引。

迁移校验和不可修改旧文件，所以 0029 保持原样，0040 用 `CREATE OR REPLACE FUNCTION`。service-admin-server 复制了 xinyuzhou-api，迁移落地后要在 `services/service-admin-server` 执行 `bun install`。

### C2. 投影函数 `projectAuditRecord`（需求 1.1、1.2）

新文件 `src/data/security-audit/dashboard-index.ts`：

```ts
export const PROJECTOR_VERSION = 1;
export interface DashboardIndexRow {
  record_id: string; revision: string; projector_version: number;
  request_time: string; tenant_id: string | null; account_id: string | null;
  visible: boolean; r4: boolean; source: 'card' | 'realtime' | 'cloud';
  manual: boolean; work: boolean; stage: 'input' | 'output' | 'unknown' | null;
  modality: string | null; model_id: string | null; model_version: string | null;
  policy_ref: string | null; policy_version: string | null; service_code: string;
  risk: boolean; technical: 'confirmed' | 'failed' | 'unknown';
  dims_present: string[]; dims_risk: string[];
  labels: string[]; categories: string[];
  dim_labels: Record<string, string[]>; dim_categories: Record<string, string[]>;
  invalid_scan_result: boolean;
  linked: boolean; card_context: boolean; conversation: boolean; with_content: boolean;
}
export function projectAuditRecord(row: AuditRecord & { dashboard_revision: string }): DashboardIndexRow;
```

每一列的计算方式（全部调用现有函数，不改它们）：

| 列 | 计算 |
| --- | --- |
| `visible` | `reconciled_to IS NULL`、`raw.source` 不在 `case_moderation_routing`/`frozen_work_coverage`、`raw.excluded_test_data !== 'true'`（与 `detectionVisibility` 相同） |
| `r4` | `risk_level === 'R4'` |
| `source` | `dashboardSource(row)` |
| `manual` / `work` | `service_code === 'card_publication_review'` / `dashboardWorkDetection(row)` |
| `stage` | 卡片记录为 `null`；否则 `dashboardStage(row) ?? auditRequestStage(service_code)` |
| `modality`、`model_*`、`policy_*` | `raw` 中对应键；数字按 `String()` 转换，其他类型为 `null`。筛选比较沿用 `String(raw[k] ?? '')`，所以另存 `match_*` 文本（见下方说明） |
| `risk` | `dashboardRisk(row)` |
| `technical` | `dashboardTechnicalState(row)` |
| `dims_present` / `dims_risk` | `auditResultEvidence(row).dimensions` 中值不为 `undefined` 的维度 / 值为 `true` 的维度 |
| `labels` | `dashboardLabels(row, evidence.labels)` |
| `categories` | `dashboardCategories(labels)` |
| `dim_labels` / `dim_categories` | 每个维度的 `evidence.dimension_labels`，以及对其调用 `dashboardCategories` 的结果 |
| `linked` 等四个标志 | `account_id`、`card_id`、`conversation_id` 非空；`content` 非空且非空串 |

筛选比较说明：`dashboardMatches` 用 `String(raw[k] ?? '') === filter[k]`。对象或布尔值会被 `String()` 转成 `[object Object]` 或 `true`。为保证完全一致，额外存四列 `match_model_id`、`match_model_version`、`match_policy_ref`、`match_policy_version`，值就是 `String(raw[k] ?? '')`。SQL 筛选只用这四列，展示用上表的列。

### C3. 投影器 `DashboardProjector`（需求 1.3–1.6）

- 业务层 `src/business/security-audit/dashboard-projector.ts` 编排，依赖端口 `DashboardIndexStore`；数据层 `src/data/security-audit/dashboard-index-store.ts` 实现。符合三层约束。
- Business_Admin 增加一个定时器：每秒触发一次，不重入，`ensureReady()` 之后执行，`closed` 时停止，失败时用现有的 `backgroundFailure('dashboard_projection')` 记录。仍然只有这一个进程运行它（单调度器）。
- 每次触发（`src/business/security-audit/dashboard-projector.ts:15-26`）：
  1. **回填**（每次触发都调用，版本已是当前时立即返回；第二阶段改为按时间从新到旧扫描并维护覆盖水位，见 C18）：读 `security_audit_dashboard_state.projector_version`。小于 `PROJECTOR_VERSION` 时，在一个事务里锁住状态行，按 `id` 游标读一页（每页 5,000 条，`PROJECTOR_BACKFILL_CHUNK`），把其中"index 行缺失、版本落后或 revision 不等于 `dashboard_revision`"的记录入队；扫描不足一页时把状态置为当前版本并清空 `backfill_cursor`，否则只推进游标（`dashboard-index-store.ts:27-57`）。**队列深度达到一页（5,000）时本次不入队**，等投影器把队列消化下去，避免回填在队列里堆积百万条（`dashboard-index-store.ts:35-38`）。
  2. **领取**：`SELECT record_id FROM queue ORDER BY enqueued_at, record_id LIMIT 1000 FOR UPDATE SKIP LOCKED`，同一事务里完成领取、读取、计算、写入和出队；本次触发最多处理两批（2,000 条）。
  3. **读取**：按领取的 id 读 `security_audit_records`，使用 `FOR SHARE SKIP LOCKED`（`dashboard-index-store.ts:65-73`）。被其他事务锁住（正在更新）的记录本批跳过，保留在队列里；本批读取之后的更新要等本事务提交，其触发器在本次出队之后再把新 revision 入队。不加锁时存在竞态：更新事务在读取之后、出队之前提交，触发器的 `ON CONFLICT DO NOTHING` 因队列项还在而不入队，随后出队删掉该项，旧 revision 就永久留在 index 里。
  4. **计算**：调用 `projectAuditRecord`。旧函数对非法的 `scan_result`、`labels` 已经有确定的处理（记为无效扫描结果、忽略非法标签）。若仍抛错，按异常处理：整批回滚，错误上报，队列项保留到下次重试。不写入默认值。
  5. **写入**：

     ```sql
     INSERT INTO business_archive.security_audit_dashboard_index AS i (...)
     SELECT c.* FROM jsonb_populate_recordset(NULL::business_archive.security_audit_dashboard_index, $1) c
     JOIN business_archive.security_audit_records r ON r.id = c.record_id AND r.dashboard_revision = c.revision
     ON CONFLICT (record_id) DO UPDATE SET ... 
     WHERE (i.revision, i.projector_version) < (EXCLUDED.revision, EXCLUDED.projector_version)
     ```

     `JOIN ... r.dashboard_revision = c.revision` 实现需求 1.5：计算期间记录被更新，则该行不写入。
  6. **出队**（`dashboard-index-store.ts:76-86`）：只删除"记录已不存在"或"index 行已是记录当前 revision 且版本不低于当前版本"的项；第 3 步跳过的锁定记录、被第 5 步 revision JOIN 拦下的项都留在队列里，下一轮重新处理。这一步维持 C4 依赖的队列不变量。
- 已知限制：`raw` 为 JSON `null` 时 `projectAuditRecord` 访问 `row.raw.source` 抛 `TypeError`（`dashboard-index.ts:31-32`、`49`）。按第 4 步，整批 1,000 条回滚且队列项保留，下一轮按同样顺序领到同一批，再次失败，投影从此不再推进；队列增长到 10,000 条以上后看板整体退回旧路径。写入端目前没有阻止 `raw` 为 `null` 的约束。第二阶段由 C17 的 Raw_Object_Constraint 解决。
- 吞吐：解析约 10–20 µs/条，每批 1,000 条一次批量写入。每秒 2,000 条的上限防止回填时占满 Admin_Pool；设计流量下审计写入约 100–300 条/秒。

### C4. 看板查询 `DashboardQuery`（需求 1.7–1.14、8）

替换 `PgAuditStore.dashboard()` 和 `dashboardRecords()` 的实现，接口签名和返回结构不变（只新增字段）。旧实现保留为 `legacyDashboard()`、`legacyDashboardRecords()`，作为合并时的计算路径、超限退回路径和一致性测试的参照。

**公共条件** `scopeWhere(scope, period, filter)` 生成 SQL：

```sql
i.visible AND i.request_time >= $start AND i.request_time < $end
AND ($superadmin OR i.tenant_id = $tenant)
AND ($include_r4 OR NOT i.r4)                 -- 需求 8：汇总和明细都加
AND ($f_tenant IS NULL OR i.tenant_id = $f_tenant)
AND ($f_source = 'all' OR i.source = $f_source)
AND ($f_model_id IS NULL OR i.match_model_id = $f_model_id) ...   -- 四个 match_* 列
AND i.revision = r.dashboard_revision AND i.projector_version = $current
AND NOT EXISTS (SELECT 1 FROM security_audit_dashboard_queue qd WHERE qd.record_id = i.record_id)
```

其中 `r` 是 `JOIN security_audit_records r ON r.id = i.record_id`（只取 `id, dashboard_revision` 两列，走主键）。最后一个条件排除在队列中的记录：同一条记录既在队列里又有当前 index 行时，只由 `U` 计入一次（`dashboard-records.ts:72-74`）。

**投影状态检查**：每个请求在同一个只读快照里先读 `security_audit_dashboard_state.projector_version`（`dashboard-records.ts:37-40`）。不等于 `PROJECTOR_VERSION`（回填中、版本升级中，或代码回退到比 state 旧的版本）时，整个请求走旧路径，日志 `{"event":"dashboard_index_fallback","reason":"projector_version","unprojected":N}`，`N` 是周期和权限范围内的队列条数（下界，作为 `unprojected_count` 返回）。因此首次部署和每次 `PROJECTOR_VERSION` 升级的回填期间，看板全部走旧路径，速度回到整改前，大范围查询可能触发 8 秒超时，需要安排回填窗口。回填速度受投影器每秒 2,000 条限制，100 万条约 8–9 分钟（估算，未实测带限速的回填）。

**队列不变量**：state 为当前版本时，每条没有当前投影的记录（index 行缺失、revision 不等于 `dashboard_revision`、或 `projector_version` 不等于当前版本）都在队列中。依据：

- 0039 的触发器在 INSERT 和 `dashboard_revision` 变化时入队；revision 覆盖全部投影输入（见 Data Models）。
- `projectBatch` 在同一事务里写 index 和出队，并且只删除"已写入当前 revision"或"记录已删除"的项（C3 第 6 步）。
- `projectBatch` 读取记录用 `FOR SHARE SKIP LOCKED`（C3 第 3 步），读取之后的更新在出队之后才提交，其触发器能重新入队。
- 回填在把 state 置为当前版本之前，把所有缺失、版本落后和 revision 不一致的记录入队（C3 第 1 步）；游标之后新插入或更新的记录由触发器入队。

**未投影集合 U**：state 为当前版本时，取队列中在周期和权限范围内的记录（`dashboard-records.ts:42-60`）：

```sql
SELECT <recordColumns> FROM business_archive.security_audit_dashboard_queue q
JOIN business_archive.security_audit_records ON security_audit_records.id = q.record_id
WHERE <detectionVisibility、excluded_test_data、周期、租户、R4 条件>
ORDER BY request_time <DESC|ASC>, id <DESC|ASC> LIMIT 10001
```

代价随队列长度增长，与审计表大小无关：50 万条、队列为空时 0.008 ms，队列 2,000 条时 5.4 ms（`docs/CAPACITY_REMEDIATION_PLAN_20261221.md` 4.7 节）。明细按 DESC、汇总按 ASC 读取，两者对"未投影"的判断相同。`|U| > 10,000` 时整体改用旧路径（K4），日志 `reason` 为 `unprojected_limit`。正常运行时 `|U|` 是最近几秒的写入量。

首版实现按"审计记录 `LEFT JOIN` index 后取 `i.record_id IS NULL`"求 `U`。该查询对 `security_audit_records` 做并行顺序扫描和哈希反连接，50 万条时 289–459 ms、临时文件约 420 MB，4 个读者并发时占满磁盘和 WAL，护栏提交排在后面，验收失败。commit `29405d4f` 改为读队列。

**明细（`dashboardRecords`）**：

1. 已投影部分的筛选：在公共条件上加
   - 场景：`scenario='card'` 时 `(i.manual OR i.work)`；否则 `NOT (i.manual OR i.work)`，且 `scenario='all' OR i.stage = $scenario`。
   - 维度（`dimension!='all'`）：卡片记录要求 `NOT i.manual AND i.modality = $dim`；非卡片记录要求 `$dim = ANY(i.dims_present)`。
   - 风险：`metric='risk'` 时 `NOT i.manual AND (CASE WHEN $dim='all' OR i.work THEN i.risk ELSE $dim = ANY(i.dims_risk) END)`。
   - 分类：`risk_category` 有值时 `$cat = ANY(CASE WHEN $dim='all' THEN i.categories ELSE coalesce(i.dim_categories->$dim,'[]') END)`，后者用 `jsonb ? $cat`。
2. `U` 用旧路径的逐条判断函数筛选（抽出为 `matchesDashboardRecord(record, filter, evidence)`，旧实现和合并都调用它）。
3. 计数：`n_sql = count(*)`；总数上限开启时用 `LIMIT cap+1` 的子查询计数。`total = n_sql + |U_filtered|`，开启上限时 `total_capped = total > cap`、`total = min(total, cap)`。
4. 分页：页偏移 `o = (page-1)*size`。从 SQL 按 `(request_time DESC, record_id DESC)` 取前 `o+size` 个键（索引只读），与 `U_filtered` 的键归并排序后取 `[o, o+size)`。深页时 SQL 扫描 `o+size` 个窄索引条目，代价可接受（窄表、无大字段）。`has_next = o + size < 真实总数`（上限开启时按"是否还存在第 `o+size+1` 条"判断，SQL 多取一条）。
5. 取出页内记录的展示列：已投影的从索引表取，未投影的用旧路径的结果；组装方式与旧实现完全相同（`metadata()` 的字符串和数字处理）。
6. risk review 关联：原样保留，只针对页内或导出的 id（需求 1.14）。
7. 导出：`limit=5000` 时，计数用 `LIMIT 5001`；超限时不再读取 5,000 行，直接返回空 `items` 和 `total = limit + 1`（`dashboard-records.ts:140`）。service 层只检查 `total`，超限的错误码和文案不变；不超限才取全部 5,000 以内的记录（需求 1.9）。
8. 返回结构新增 `unprojected_count`（需求 1.13）；总数上限开启（`AUDIT_DASHBOARD_TOTAL_CAP` 为正）时新增 `total_capped`、`has_next`，上限为 0 时不返回这两个字段，响应结构与旧实现相同。导出不使用总数上限。退回旧路径时，对旧路径的完整结果同样套用上限，响应结构不随路径变化（`dashboard-records.ts:188-201`）。

**汇总（`dashboard()`）**：旧实现是一个有阶段顺序的逐行循环。SQL 用阶段化的 CTE 复现同一顺序：

| 阶段 | 旧实现中的位置 | SQL |
| --- | --- | --- |
| `base` | 通过 `dashboardMatches` 的行 | 公共条件 |
| 人工卡片审核 | `isCardReview` 分支：`cardReviewCount` 总是计入；`scenario='card' AND dimension='all'` 时再计入 total、关联数、内容数、每日 | `base WHERE manual` 上的 `count(*)` 和条件聚合 |
| 作品检测计数 | `work` 分支：`work_check_count`、`work_detection_count`（`raw.status='detected'`，需要另存列 `status_detected`）、`work_risk_count` 在场景过滤前计入 | `base WHERE work` |
| 维度计数 | 非人工审核的行在维度和场景过滤前，逐个维度计 total 和 risk | `base WHERE NOT manual` 上 `unnest(dims_present)` 与 `unnest(dims_risk)` 分别计数 |
| 维度过滤 | 非作品行要求维度存在；`risk` 按 `dimension='all' OR work` 选择 | `filtered_dim` CTE |
| 阶段计数 | 非作品行在场景过滤前按 stage 计 total 和 risk | `filtered_dim WHERE NOT work GROUP BY stage` |
| 场景过滤后的主统计 | total、技术状态、去重用户、风险、关联、卡片上下文、会话、内容、观察起止、无效扫描、每日、服务、风险分布、分类、标签 | `main` CTE 上的 `count(*) FILTER`、`GROUP BY`、`unnest(labels)` |

细节：

- 实现中上表各阶段合并为 `f` 和 `base` 两个 CTE（`dashboard-summary.ts:40-74`）：`f` 对每个 index 行算出 `in_main`、`in_card`、`in_dim`、`in_stage` 和所选维度下的 `risk_eff`，后续的标量、维度、阶段、每日、服务、风险、分类、标签统计都是 `base` 上带 `FILTER` 或 `WHERE` 的聚合，一条语句返回一个 jsonb 文档。
- 风险分布的 `severity`：`dimension='all'` 时是 `coalesce(risk_level,'unknown')`，否则是 `risk ? 'risk' : 'none'`。索引表另存 `risk_level`。
- 分类统计只对 `risk` 行：有分类计 `categorized`，无分类计 `uncategorized`，多于一个计 `multi`；每个分类再按 severity 计 `by_risk`。
- 标签：所有 `main` 行的 `selectedLabels`（整体或所选维度）逐个计数，前 5 个按"计数降序、标签 `localeCompare` 升序"取，`localeCompare` 为 0 时保留首次出现顺序（稳定排序）。为了和未投影部分合并，SQL 返回全部标签计数，合并后再取前 5；只有在前 5 内比较结果为相等的标签才额外查询首次出现的记录和该记录内的位置（`labelFirstSql`，`dashboard-summary.ts:147-156`）。
- 首次出现顺序：旧实现按 `(request_time, id)` 顺序逐行累加，`by_risk` 的键序、服务和风险等级的并列顺序、观察起止都依赖"首次出现"。SQL 对每个键返回最早记录的 id（`firstOf`，按每键最小时间做哈希连接，不对记录集排序，`dashboard-summary.ts:76-85`）；所有这些 id 与 `U` 的 id 一起，由数据库按 `ORDER BY request_time, id` 统一排名（`dashboard-summary.ts:197-206`），使 id 的比较规则与旧实现的排序一致，不在 JS 里比较字符串。
- 去重用户：SQL 对已投影主统计行的 distinct `(tenant_id, account_id)` 用户对计数，同时与传入的 `U` 用户对数组做一次哈希连接得到重叠数，只返回两个数字（`dashboard-summary.ts:123-126`）。合并结果 = `U` 的用户数 + SQL 用户数 − 重叠数。
- 观察起止：SQL 的 `min/max(request_time)`（并列时取最小/最大 id）与 `U` 的起止按排名取并。
- 每日：按北京时间日期分组；趋势的 `complete` 判断仍读 `security_audit_settings`，逻辑不变。
- 合并：SQL 结果经 `DashboardAccumulator.fromAggregates` 转成累加器，`U` 的记录逐条加入另一个累加器，再用 `mergeOrdered` 按排名合并，最后按旧实现的规则输出（`dashboard-summary.ts:206-227`）。全部语句在同一个只读快照里执行。

**R4 一致（需求 8）**：`dashboard()` 的旧实现在 WHERE 中补上 `($7 OR risk_level IS DISTINCT FROM 'R4')`，新实现的公共条件也包含该条件。`legacyDashboard()` 同步修改，使参照模型与新口径一致。这是一次有意的口径变更，变更说明写入 `docs/CAPACITY_REMEDIATION_PLAN_20261221.md` 的 N3。

### C5. 前端明细分页（需求 1.12、3.5）

- `live/security-audit.tsx` 的明细面板：读取 `total_capped` 和 `has_next`。
  - `total_capped=true` 时，总数显示"10,000+"。
  - "下一页"按钮可用条件从 `page*size < total` 改为 `has_next ?? page*size < total`（兼容未返回 `has_next` 的旧后端）。
  - 直接跳页输入的最大页数在 `total_capped` 时不设上限，跳到空页时显示现有的空状态。
- `query_timeout` 错误：现有 `RequestNotification` 已经显示服务端 message，并在 GET 失败时保留已加载数据；只需补一个测试确认文案。

### C6. 管理端只读查询超时（需求 3）

- `Database.transaction` 增加选项 `statementTimeoutMs?: number`。设置时在 `BEGIN` 之后执行 `SET LOCAL statement_timeout = <n>ms`（整数校验后拼接，非参数化语句不接受用户输入）。
- 新增常量来源：`BUSINESS_ADMIN_READ_TIMEOUT_MS`，1,000–60,000 的整数，默认 8,000，非法值启动报错；通过组合根注入到下列存储（构造参数），而不是全局开关：
  - `PgAuditStore` 的 `dashboard`、`dashboardRecords`、`statistics`、`list`、`exportRecords`、`users`、`user`、`exportUsers`。其中 `list` 原来用 `db.query`，已改为一个只读事务（计数和取页在同一快照，`src/data/security-audit/repository.ts:63`）。
  - `PgWorkflowStore.workload`、`workloadDetail`。`workloadDetail` 原来在三个连接上并发执行三条查询，已改为一个只读事务里顺序执行（`src/data/cases/workflows.ts:328-335`）：三条语句读同一个快照，各自受语句超时约束，只占一个 Admin_Pool 连接。
- 不设置的地方：`PgModerationStore`、`PgGuardrailPolicies`、`PgModerationQuota`、案卷写入、所有后台任务（需求 3.2）。
- `databaseError`（`src/data/database.ts`）：在现有映射前加

  ```ts
  if (code === '57014') return new BusinessError(503, 'query_timeout', '查询范围过大，请缩小时间范围或增加筛选条件后重试。');
  ```

  `57014` 也会在关闭时被 `pg_cancel_backend` 触发，同样以 503 返回，可以接受。
- Admin_Pool 连接参数追加 `options: '-c idle_in_transaction_session_timeout=30000'`（需求 3.4）。在 `server.ts` 构造 business-admin 的 `postgres` 配置处合并，保留调用方已有的 `options`。
- 实施中的发现（任务 3.4）：旧明细路径按 1,000 行一批用游标读取审计记录，每批是一条独立的语句。`statement_timeout` 只限制单条语句，所以旧路径在 100 万条上的总耗时不受 8 秒限制，超时测试在旧路径上无法触发。新路径的主体是少量聚合和取页语句，单条语句承担主要耗时，超时可以生效。退回旧路径（K4）时这一限制仍然存在。

### C7. 护栏独立连接池（需求 4）

`src/runtime/business-admin.ts` 组合根改动：

```ts
const guardMax = guardrailPoolMax(process.env.BUSINESS_ADMIN_GUARDRAIL_POOL_MAX); // 1–32，默认 4，非法即抛错
const guardDb = new Database(withMax(postgres, guardMax), 'public', node + ':guardrail');
guardDb.observeAcquisition = ms => monitor.guardrailAcquisition(ms);
const guardrailStore = new PgGuardrailPolicies(guardDb);
const realtimeGuard = aliyunActiveGuardFromEnv(process.env, {quota: new PgModerationQuota(guardDb), observeProvider: monitor.provider});
const aliyunGuard  = aliyunActiveGuardFromEnv(process.env, {quota: new PgModerationQuota(db),      observeProvider: monitor.provider}); // 冻结作品仍走 Admin_Pool
const textDetector = realtimeGuard ? aliyunTextDetector(realtimeGuard, aliyunApprovedContextScopes()) : new GatewayTextDetector(...);
const moderation = new ModerationService(policies, textDetector, new PgModerationStore(guardDb), guardrailStore);
```

- 两个 guard 实例读同一份环境配置，配额都在数据库里协调，行为与现在一致。
- `GuardrailPolicies`（管理端修改策略）继续用 Admin_Pool 上的 `PgGuardrailPolicies(db)`，只读路径用 guardDb。
- 健康检查增加 `guardDb.ping()`；`close()` 顺序：停止定时器 → 等待在途任务 → 内部监听排空后 `guardDb.close()` → `db.close()`（需求 4.6）。
- `ModerationMonitor` 增加护栏池的取连接等待直方图，写入现有监控表的新字段（或复用 `pool_wait_p95_ms` 并以节点后缀区分，选后者，不改表结构）。
- 连接预算：business-admin 从 4（或 8）增加到 8（或 12），记入 `docs/HIGH_CONCURRENCY_PLAN_20261221.md` 第三节。

### C8. 可选的独立护栏角色（需求 5.1–5.4）

- 组合函数 `createGuardrailRuntime({postgres, poolMax, node, monitor?, onReclaimed?, env})`（`src/runtime/guardrail-runtime.ts:25-42`）自己创建 Guardrail_Pool，返回 `{moderation, guardDb, health, close}`；C7 和本节都调用它。实施与原设计的差别：策略的只读查询也走 Guardrail_Pool，不传 Admin_Pool；`monitor` 可省略。
- `src/runtime/server.ts` 新增 `role === 'moderation'`（`server.ts:77-80`，组合见 `src/runtime/moderation-role.ts:15-44`）：
  - 配置复用 business-admin（`BUSINESS_ADMIN_DATABASE_URL`、`BUSINESS_ADMIN_GUARDRAIL_POOL_MAX`、`GUARDRAIL_*`、阿里云配置、`CASE_ARCHIVE_TOKEN_FILE`）。
  - 只创建 Guardrail_Pool，没有 Admin_Pool，因此也没有 `ModerationMonitor`（它靠定时器写 Admin_Pool）；重领检测记录时只输出 `guardrail.claim_reclaimed` 日志，不计数。不创建任何定时器，不运行迁移，健康检查里做 `assertCaseSchema`。
  - 内部监听 `MODERATION_INTERNAL_PORT`（默认 18091）和 `MODERATION_INTERNAL_HOST`（默认 127.0.0.1）（`server.ts:206`）。
  - 公共 HTTP 入口沿用角色前缀规则 `MODERATION_SERVER_PORT` / `_HOST`，默认端口 18092（`server.ts:179`），只提供健康检查，业务路径返回 404。18092 是实现时选定的值，设计未规定，见「待决策事项」。
- 从 `api/cases/archive-listener.ts` 抽出令牌校验中间件为 `internalTokenAuth(token)`；新建 `moderationListener(token, service, ready, observe?)`（`src/api/security-audit/moderation-listener.ts:11-28`），只挂 `registerModeration` 的 4 个路由，不挂案卷接收和词库，其他路径 404。
- 连接数：每个实例 Guardrail_Pool 默认 4，加健康检查的 1 条临时连接（`Database.ping` 每次新建、用完即关，`src/data/database.ts:156-175`）。
- 多实例：护栏路由的状态都在数据库里（去重、绑定、咨询锁、配额票据、策略限流），所以同一 `operation_id` 只会有一次领取成功、只调用一次检测器（需求 5.4，依赖 C10 的原子领取）。**启用两个实例需要单独批准**（`xyuno-backend/AGENTS.md` 的多实例约束针对带后台任务和会话状态的角色，本角色两者都没有，但仍需记录决策）。

### C9. client 连接失败重试（需求 5.5–5.7）

`src/runtime/inference-moderation.ts`：

- 对端配置：新增可选的 `INFERENCE_MODERATION_ORIGINS`（逗号分隔，每个都按现有规则校验 https 或回环 http）。未设置时沿用 `CASE_ARCHIVE_BUSINESS_ORIGIN` 的单个地址。
- 开关 `INFERENCE_MODERATION_CONNECT_RETRY=1`，默认关闭。
- `check()` 内的 `fetch` 包装为 `postOnce(origin)`。失败时判断错误的 `cause.code`：
  - 只有 `ECONNREFUSED`、`UND_ERR_CONNECT_TIMEOUT`、`ENOTFOUND` 视为"请求肯定没有到达"，可重试一次。
  - `ECONNRESET`、`UND_ERR_SOCKET`、超时（`AbortError`）、非 2xx、返回格式不符都不重试（请求可能已在执行）。
- 重试使用同一个请求体（同一 `operation_id`）。配置了多个地址时用下一个地址，否则用同一个地址。
- 重试也失败时走原有的 `unavailable()` 和 `denied()`，记录一次 `guardrail.peer_unconfirmed`，日志带 `attempts: 2`。
- 实现（`src/runtime/inference-moderation.ts:19-37`、`89`、`178-184`）：第一次总是发往 `origins[0]`，重试发往 `origins[1]`，没有第二个地址时仍用 `origins[0]`。只设置 `INFERENCE_MODERATION_ORIGINS`、不开重试时，所有请求都发往 `origins[0]`，其余地址不会被使用，也没有轮转或负载分担。第二阶段决定：配置两个及以上地址时必须同时开启重试，否则启动报错（C23）。

### C10. 卡住的检测重新领取（需求 6）

`PgModerationStore.claim(id, digest)` 改为一条语句：

```sql
INSERT INTO business_archive.moderation_requests AS m (id, content_digest) VALUES ($1, $2)
ON CONFLICT (id) DO UPDATE SET created_at = clock_timestamp()
  WHERE m.completed_at IS NULL AND m.created_at < clock_timestamp() - make_interval(secs => $3)
RETURNING id, (xmax <> 0) AS reclaimed
```

- 返回行：新插入（`reclaimed=false`）或重新领取（`reclaimed=true`），都视为 `fresh`，调用检测器。
- 不返回行：走原有的读取分支（`pending` 或 `completed`），不调用检测器（需求 6.3）。
- `$3` = 30（秒）。`ModerationService` 把阈值作为常量传入；测试通过把 `created_at` 改到过去来触发。
- 并发：`ON CONFLICT DO UPDATE ... WHERE` 对冲突行加锁，第二个请求在第一个提交后重新判断 `created_at` 已更新，条件不再成立，因此不返回行（需求 6.4）。
- `content_digest` 不更新：`operation_id` 已包含文本哈希，同一 id 的文本不会变。
- 审计记录：`save` 中审计插入是 `ON CONFLICT(id) DO NOTHING`，已有记录保留（需求 6.5）；`moderation_requests` 的完成状态照常更新。
- `reclaimed=true` 时以 warn 级别（`console.warn`）记录一条 `guardrail.request_reclaimed` 日志（含 id 前 12 位和 `operation_id`），并通过构造参数 `onReclaimed` 调用 `ModerationMonitor.retry`，计入监控的重试数（`src/business/moderation/service.ts:164-169`，`src/runtime/business-admin.ts:130`）。

### C11. 清理任务 `RetentionJob`（需求 7）

- 业务层 `src/business/security-audit/retention.ts`，端口 `RetentionStore`；数据层 `src/data/security-audit/retention-store.ts`。
- 配置：`AUDIT_RETENTION_DAYS`（默认 180）、`MODERATION_REQUEST_RETENTION_DAYS`（默认 7），1–3,650 的整数，非法启动报错（需求 7.9，`src/runtime/config.ts:61-64`）。第二阶段起这两个变量只作 Retention_Settings 首次初始化的默认值，每次运行读取持久化的设置（C15）。
- Business_Admin 定时器，每小时一次，不重入，只在 Business_Admin 运行（需求 7.1）。设置了 `SECURITY_AUDIT_LOCAL_DATABASE_URL`（本机只读演练库）时不创建 `RetentionJob`，也不启动清理定时器，避免删除演练数据（`src/runtime/business-admin.ts:318-324`）。
- 每次运行：
  1. **去重表**：循环 `DELETE FROM moderation_requests WHERE id IN (SELECT id ... WHERE created_at < cutoff ORDER BY created_at LIMIT 5000)`，直到某批不足 5,000；`moderation_request_bindings` 同理。批间 `await sleep(200)`。
  2. **审计记录**：每批一个事务：

     ```sql
     SET LOCAL xyuno.retention = 'on';
     -- open(x)：x 有 pending 的风险复核，或其风险复核有未关闭的告警
     WITH batch AS (
       SELECT r.id FROM business_archive.security_audit_records r
       WHERE r.request_time < $cutoff
         AND ($after_time IS NULL OR (r.request_time, r.id) > ($after_time, $after_id))
         AND NOT open(r)
         AND NOT EXISTS (SELECT 1 FROM business_archive.security_audit_records x
                         WHERE x.reconciled_to = r.id AND (x.request_time >= $cutoff OR open(x)))
       ORDER BY r.request_time, r.id LIMIT 5000
     )
     DELETE FROM business_archive.security_audit_records
     WHERE id IN (SELECT id FROM batch
                  UNION ALL
                  SELECT x.id FROM business_archive.security_audit_records x
                  WHERE x.reconciled_to IN (SELECT id FROM batch))
     ```

     实现见 `src/data/security-audit/retention-store.ts:3-14`、`34-53`。

     - 删除条件的写法（commit `c6b24ddd`）：首版是 `WHERE id IN (SELECT id FROM batch) OR reconciled_to IN (SELECT id FROM batch)`，语义相同，但 `OR` 让计划器对整张 `security_audit_records` 顺序扫描，1,000 万行时每批 4.9–6.0 s。改为先列出批次 id 和引用者 id（引用者经 0038 的部分索引 `security_audit_records_reconciled_to` 查找），再按主键删除，每批 0.33–0.47 s，与表行数无关（整改方案 4.9 节）。
     - 选批的 `NOT EXISTS`（风险复核）走 0041 的 `risk_reviews_audit_record`，见 C1。

     - 第三个条件保证所有引用者都已过期，且引用者自身没有未结复核或未关闭告警。后半部分比原设计更严格：原设计只要求引用者过期，引用者会作为 `reconciled_to` 的子行被一并删除，而它自己的未结复核或告警原本会让它单独保留；现在被引用者也一起保留。
     - 引用者和被引用者在同一条语句里删除，外键在语句结束时检查，通过。
     - `LIMIT 5000` 只限制选中的记录，一并删除的引用者不计入，单条 DELETE 可能略多于 5,000 行。第二阶段已把需求 7.5 改为"每批选出最多 5,000 条审计记录（一并删除的对账引用者不计入）"，实现与需求一致。
     - 已知限制：`reconciled_to` 链深度 ≥ 2（C → B → A）且链尾 C 受保护（未过期或有未结复核）时，A 被选中、B 作为引用者一并删除，而 C 仍指向 B，整条语句因外键失败（`23503`）。这批按下文"失败批次"策略跳过。正常对账只产生一层引用。第二阶段决定接受现状，通过 `audit_retention_batch_failed` 日志监控（部署说明见 C24）。
     - 被引用者若不在本批，引用者本身也可能被选入本批（它自己已过期）：引用者不被其他行引用即可单独删除，不违反外键。
     - 指标事实由 `moderation_metric_project` 触发器删除；小时汇总因会话变量跳过扣减（需求 7.7）；投影、看板索引、迟到关联由 `ON DELETE CASCADE` 删除（需求 7.6）。`risk_reviews` 没有外键，不受影响。
  3. 每批之间暂停 200 ms（需求 7.5）。
  4. 结束时输出一行 JSON 日志：`{event:'audit_retention', deleted:{moderation_requests, bindings, audit_records, linked_children}, duration_ms}`（需求 7.10）。
- 单次运行设时间上限 10 分钟，到时停止，剩余的下次继续。

### C12. 案卷补投并发 `CaseDelivery.resume`（需求 9）

现状（`src/business/case-delivery/service.ts`、`src/data/case-delivery/repository.ts`）：每 2 秒领取 8 条，逐条 `send`，单条超时 5 秒，Business 延迟 20 ms 时约 4 条/秒，且每次触发只领一批。

改动只在业务层和组合根，数据层的 `claim(limit = 8)` 只把 `LIMIT 8` 改为参数，默认值保持 8，现有 `tests/migration/case-outbox-lease.integration.ts`、`case-capture.integration.ts` 的无参调用不受影响：

```ts
interface RelayOptions { batch: number; concurrency: number; now?: () => number }
async resume() {
  const started = now(); const errors: unknown[] = [];
  for (;;) {
    const claimed = await repository.claim(batch);          // ORDER BY retry_after, version
    const claimedAt = now();
    const groups = groupByCaseKey(claimed);                  // Map 插入顺序 = 首条事件的领取顺序，组内保持 version 升序
    const failed = await runGroups(groups, concurrency, async event => {
      if (now() - claimedAt > 20_000) return 'skipped';      // 需求 9.10，留给租约过期
      await this.send(event);                                // 原有 send：冲突则 block，成功则 acknowledge
    });
    errors.push(...failed);
    if (failed.length || claimed.length < batch || now() - started > 10_000) break;   // 需求 9.8、9.9
  }
  if (errors.length) throw new AggregateError(errors, 'Case archive deliveries remain unresolved');
}
```

- `groupByCaseKey` 以 `domain + '\0' + case_id` 为键。`runGroups` 用固定数量的 worker 从组队列取组，组内 `for` 逐条 `await`；单条失败记入 `failed` 后继续该组下一条（与现状批内继续发送一致，需求 9.6）。
- 同一案卷的事件仍按 `version` 升序、前一条结束后再发（需求 9.4）。现状在前一条失败后也会继续发后一条，这一点不变。
- `confirm(operation)`（送审请求内同步确认）不改（需求 9.12）。`ClientCaseDelivery` 的 2 秒定时器、`active` 防重入不改（需求 9.11）。
- 20 秒发送截止：领取时租约 30 秒，最慢一条 5 秒超时，20 秒后开始的最后一条在 25 秒前结束，`acknowledge` 的租约校验仍能通过。跳过的事件不调用 `block`/`acknowledge`，租约过期后被重新领取。
- 配置：`CASE_DELIVERY_BATCH`（1–100，默认 32）、`CASE_DELIVERY_CONCURRENCY`（1–16，默认 4），在 `src/runtime/config.ts:52-53` 解析，非法值启动报错；经 `createBusinessApi` 和 `ClientCaseDelivery` 构造参数传给 `CaseDelivery`（`src/runtime/server.ts:85`）。
  - 解析发生在所有非 business-admin 进程（client、worker、legacy 等角色）的 `serviceConfig` 里，不只是 Client_Role；这些进程即使不做补投，变量非法也会启动失败。
  - 经 `serviceConfig` 启动的进程，变量未设置时得到 32/4。`CaseDelivery` 构造时未传配置（测试或直接构造）则默认 `{batch: 8, concurrency: 1}`，与旧实现的批次和逐条发送相同（`src/business/case-delivery/service.ts:30-36`）。
- 顺序：组内按 `version` 升序排序后发送（`service.ts:12-25`）。旧实现按领取语句的 `ORDER BY retry_after, version` 逐条发送；同一案卷内若较新的事件 `retry_after` 更早，旧实现会先发它，新实现先发 `version` 小的。不同案卷之间的先后由并发决定。
- 连接占用：每个 worker 发送成功后 `acknowledge` 开一个短事务，Client 端最多同时占用 `concurrency` 个连接；Business 端每个节点最多同时有 `concurrency` 个 `receive` 事务在 Admin_Pool 上。节点多时在基准中测 Admin_Pool 等待（任务 12.5）。
- 预期吞吐：Business 单条 20 ms 时约 4 路 ÷ 22 ms ≈ 180 条/秒，受每次触发 10 秒上限约束，平均约 150 条/秒。Business 中断 5 分钟、积压 600 条时约 4 秒追平。

### C13. 指标批次合并写入（需求 10）

`IngestMetrics.receive` 改为两段：

1. 逐条解析（不变），得到每条输入的 `rejected` 结果或若干 Metric_Value；`dry_run` 时照旧直接返回（需求 10.6）。
2. 收集全部 Metric_Value。如果有两个值的键相同，整批走现有的逐条 `store.apply`（需求 10.4）。否则调用新的 `store.applyMany(values)`；它抛错时整批走现有的逐条路径（需求 10.5）。逐条路径会从第一条重新写入：此前的合并语句已整体回滚，逐条写入与现状的提交结果和错误相同。

数据层 `PgIngestMetricsStore.applyMany`：

```sql
WITH input AS (
  SELECT * FROM unnest($1::text[], $2::int[], $3::text[], $4::text[], $5::timestamptz[], $6::text[],
                       $7::numeric[], $8::text[], $9::timestamptz[], $10::bigint[])
    AS t(metric, metric_version, tenant_id, grain, period_start, node_id, value, status, fact_watermark, revision)
  ORDER BY metric, metric_version, tenant_id, grain, period_start, node_id      -- 固定加锁顺序，避免同节点并发批次死锁
)
INSERT INTO business_archive.metric_values AS m
  (metric, metric_version, tenant_id, grain, period_start, node_id, value, status, fact_watermark, revision)
SELECT * FROM input
ON CONFLICT (metric, metric_version, tenant_id, grain, period_start, node_id) DO UPDATE SET
  value = EXCLUDED.value, status = EXCLUDED.status, fact_watermark = EXCLUDED.fact_watermark,
  revision = EXCLUDED.revision, received_at = clock_timestamp()
WHERE m.revision < EXCLUDED.revision
RETURNING metric, metric_version, tenant_id, grain, period_start, node_id
```

- 未出现在 `RETURNING` 中的键，用一条 `unnest` 联表查询读出当前 `revision`，相等为 `duplicate`，否则 `stale`，与 `apply` 的判断相同（需求 10.1、10.2）。
- 数组类型已按 `0014-ingest-metrics.sql` 核对：`value` 是 `numeric`（可空），不能用 `float8[]`，否则会丢精度；`revision` 以字符串传入 `bigint[]`，与 `apply` 一致。`metric_values` 上没有触发器，合并写入不引入额外副作用。
- 数据库约束（`grain`、`status`、`revision >= 0`）已由解析阶段保证，正常输入不会触发语句失败；退回逐条路径的测试用注入抛错的 `applyMany` 覆盖。
- 业务层按原输入顺序把每个值的结果归并回条目：任一值 `accepted` 则 `accepted`，否则任一 `duplicate` 则 `duplicate`，否则 `stale`。规则不变。
- 端口 `IngestMetricsStore` 新增 `applyMany`；`apply` 保留，作为逐条路径和参照实现。
- 账号摘要和统计接收不改（K10，需求 10.8）。基准脚本 `tests/bench-ingest.local.ts` 测三类 500 条批次的耗时和语句数（需求 10.7）。

### C14. 用户同步速率配置（需求 11）

- `src/runtime/config.ts` 为 business-admin 解析 `USER_SYNC_BATCH`（1–200，默认 20）、`USER_SYNC_CONCURRENCY`（1–16，默认 3）、`USER_SYNC_INTERVAL_MS`（1,000–60,000，默认 5,000），非法值启动报错（需求 11.4）。
- `business-admin.ts` 用前两个值构造 `UserSync`（已有 `SyncOptions`），用第三个值替换定时器的 `5000`。
- `UserSync.tick` 的 worker 在取下一个账号前检查 `now() - claimedAt > 45_000`，超过则停止取新账号（需求 11.5）。未读取的账号不调用 `failSync`，60 秒租约过期后由下一轮重新领取。`now` 通过 `SyncOptions` 注入，默认 `Date.now`。
- 其余行为（首次连接失败即停、`UserDataGone` 不重试、`refresh`、防重入）不改（需求 11.6）。
- 参考：默认值约 4 人/秒，约 35 万人次/天；单节点 3 万 DAU 每日刷新够用。多个 Client 对端的同步属于接入工作，不在本 spec。

### C15. 保留期设置的后端（需求 12.1–12.10、12.17–12.19）

第二阶段新增迁移编号预先分配：`0042` 保留期设置、`0043` `raw` 约束、`0044` 回填水位、`0045` 汇总预聚合、`0046` autovacuum，按编号顺序登记到 `src/data/cases/migrations.ts:5`。注意 `migrateCaseSchema` 在一个事务里依次执行全部待执行的迁移（`migrations.ts:18-30`），任何一个失败都整批回滚。

- **存储**（`0042-audit-retention-settings.sql`，DDL 见 Data Models）：单行表 `security_audit_retention_settings`，两项天数初始为 `NULL`（未初始化）；修改记录表 `security_audit_retention_revisions`。选择单独建表而不是给 `security_audit_settings` 加列，理由见 K11。
- **数据层** `src/data/security-audit/retention-settings.ts`，类 `PgRetentionSettingsStore(db)`，始终用主库 `db`（不用 `auditDb`）：
  - `initialize(defaults)`：一条语句 `UPDATE ... SET audit_days=$1, moderation_request_days=$2, updated_by='system:initial', updated_at=clock_timestamp() WHERE singleton AND audit_days IS NULL RETURNING ...`，返回行时同事务写入 revision 0 的修改记录（`actor_id='system:initial'`，修改前为空）。已初始化时不写。并发的两次初始化只有一次返回行。
  - `read()`：返回两项天数、revision、`updated_by`、`updated_at`。
  - `change(input, actor)`：一个事务内 `SELECT ... FOR UPDATE` 读当前行；revision 不符返回 `undefined`；否则 `UPDATE ... SET revision=revision+1, ...`，并插入修改记录（新 revision、前后两项天数、操作者）。
- **业务层**：`SecurityAudit` 的第 4 个构造参数是可选的 `retention?: {store: RetentionSettingsStore; ensure: () => Promise<unknown>}`，第 5 个是可选的 `activity`（C20）（`src/business/security-audit/service.ts:16`）。不传 `retention` 的构造方（测试、其他组合）行为不变：`settings()` 不返回 `retention`，`changeRetention()` 抛普通 `Error`。
  - `settings(actor)`（`service.ts:26-27`）与同步状态、统计并行读取，返回值增加 `retention: {audit_days, moderation_request_days, revision, updated_by, updated_at}`，读取前调用 `ensure()`。
  - `changeRetention(actor, body)`（`service.ts:28-40`）的校验顺序：`this.root(actor)`（非超级管理员 403 `permission_denied`）→ `fields(body, ['revision','audit_days','moderation_request_days'])`（字段白名单）→ `revision` 不是非负安全整数时 400 `revision_required`（"缺少设置版本。"，与同步设置的 `change()` 相同）→ 两项不是 1–3,650 的整数时 400 `invalid_retention_days` → `ensure()` → `store.change` 返回 `undefined` 时 409 `revision_conflict`（"保留期设置已变更，请刷新后重试。"）。成功后返回 `this.settings(actor)`。前三步失败时不访问数据库。
- **API**：`src/api/security-audit/admin.ts:11` 增加 `PATCH /settings/retention`。本地演练模式下现有规则已拦截非 GET（`business-admin.ts:265`，409 `local_audit_read_only`），不另加判断。
- **首次初始化**（需求 12.2–12.4）：组合根用 `serviceConfig` 解析出的 `retention` 作为默认值，构造惰性的 `ensureRetentionSettings`（`business-admin.ts:161-175`）：首次调用执行 `initialize(defaults)` 再 `read()`，读不到行时抛错；失败时清空缓存的 promise 以便重试。它在 Retention_Job 运行前、`GET/PATCH` 设置前调用。初始化之后若 `process.env.AUDIT_RETENTION_DAYS` 或 `MODERATION_REQUEST_RETENTION_DAYS` 已设置且与持久化值不同，输出一次 `{"event":"audit_retention_env_ignored","variable":..,"env":..,"stored":..}`。
- **本地演练模式**：`PgRetentionSettingsStore` 始终用主库 `db`（`business-admin.ts:162`）。设置了 `SECURITY_AUDIT_LOCAL_DATABASE_URL` 时清理任务不创建，但 `GET /settings` 仍调用 `ensure()`，所以第一次打开接入设置页面就会在主库写入初始化行和 revision 0 的修改记录。保留期设置只存在主库（`business-admin.ts:161` 的注释），切回真实来源后读到的是同一份设置。
- **清理任务**（需求 12.17–12.19）：`RetentionJob` 的构造参数改为 `settings: () => Promise<{auditDays, moderationRequestDays}>`（`business-admin.ts:344-350`）。`run()`（`src/business/security-audit/retention.ts:51-57`）开头读取一次并校验为正整数，运行中不再读取。读到的 `auditDays` 与上次运行不同时把 `this.cursor` 置空（游标是旧截止时间下失败批次的位置）。定时器不变，保存设置不触发运行。本地演练模式下仍不创建清理任务。
- 运行日志 `audit_retention`（`retention.ts:100-102`，在 `finally` 中输出）增加 `audit_days`、`moderation_request_days` 两个字段。设置读取在 `try` 之前：读取或校验失败时本次运行不写 `audit_retention`，只有 `backgroundFailure('audit_retention')` 的失败日志，因为没有可报告的天数，也没有开始删除。

### C16. 接入设置页面的保留期面板（需求 12.5、12.11–12.16）

样板：同页面的「同步调度」面板和 `SettingsDialog`（`xyuno-business-admin/src/live/security-audit.tsx:364-409`、`482-485`），双列表单与关闭保护参照 `docs/ADMIN_UI_GUIDELINES.md:128-130`、`202`。

- **面板**：在「同步调度」`ListPanel` 之后新增 `ListPanel label="数据保留"`：两个只读块"审计记录保留"、"检测去重记录保留"（`N 天`），以及"最近修改"（修改人、北京时间）。右上角按钮「编辑保留期」，`disabled` 条件与「编辑同步设置」相同（未读到数据、本地演练、处理中）。本地演练时两个值仍显示，块下说明"本地演练来源不运行清理"。
- **文件**：`RetentionDialog` 和读取函数 `retentionOf()` 放在新文件 `xyuno-business-admin/src/live/security-audit-retention.tsx`，`live/security-audit.tsx` 只引入并在 `489-512` 行接入面板和 Dialog，没有继续加长原文件。测试在 `src/tests/security-audit-retention.test.tsx`。
- **`RetentionDialog`**：`GuardedDialog title="编辑保留期"`，内容用 `.admin-form-field` 双列，输入用现有 `UnitInput`（单位"天"）。打开时冻结初始值和 revision（`security-audit-retention.tsx:34-35`），后台刷新不改变 `dirty` 的基准和提交的 revision。两个字段：
  - "审计记录保留天数"：`Input type="number" min=1 max=3650 step=1`，说明"超过该天数的审计记录在每小时清理时删除。被未结复核或未关闭告警引用的记录保留。"
  - "检测去重记录保留天数"：同样的输入，说明"超过该天数的检测去重与请求绑定记录在每小时清理时删除。"
  - `dirty` 为两项输入与初始值不同（改回初始值不算修改）；`busy` 覆盖提交中和结果未确认，沿用 `SettingsDialog` 的 `lock`、`unknown`、`conflict` 状态。
- **两步提交**（K12）：确认是同一个 `GuardedDialog` 里的一步（`step: 'edit' | 'confirm'`，`security-audit-retention.tsx:37`、`69-75`），不弹第二层确认。点击「保存」时先在前端校验 1–3,650 的整数（文案同后端）。任一项小于初始值时，Dialog 内容切换到确认步骤，列出被改小的项，例如"审计记录将只保留最近 30 天。30 天前的审计记录将在下一次每小时清理时删除，删除后不可恢复。"，按钮「返回修改」「确认保存」。「返回修改」回到编辑步骤并保留输入；「确认保存」才发请求。两项都不小于初始值时直接提交。确认步骤中关闭 Dialog 走同一个关闭检查（仍有修改，提示放弃）。
- **结果处理**（`security-audit-retention.tsx:47-68`）：成功后 `saved()` 关闭 Dialog 并刷新页面数据，页面显示一行"保留期设置已保存"（`security-audit.tsx:512`），不弹放弃提示。409 显示"保留期设置已变更。请关闭后刷新页面，核对最新设置再编辑。"，保存按钮禁用。结果未知（`ApiError.uncertain`）时显示"保存结果待确认。请核实当前设置，勿重复提交。"，输入禁用，关闭受限，按钮变为「核实设置结果」：只读取 `GET /settings`，不再发送 PATCH；`retention` 两项与提交值相同则视为成功，否则提示"当前设置与提交内容不同……不会自动重试"。与 `SettingsDialog` 的做法相同。
- 中文文案、键盘操作（Tab 顺序、Enter 提交当前步骤、Esc 走关闭检查）、禁用和加载状态按 `docs/ADMIN_UI_GUIDELINES.md` 的验收清单检查。不新增图标。

### C17. `raw` 对象约束（需求 13）

- **写入路径核对**（需求 13.5）。五条写入路径的 `raw` 都是对象：
  - 护栏检测保存 `PgModerationStore.save`（`src/data/security-audit/moderation.ts:58-84`）：写入前先读 `r.raw.moderation_correlation`，`raw` 为 `null` 会在插入前抛错；`raw` 由 `ModerationService` 构造的元数据对象提供。
  - 供应商历史同步 `PgAuditStore.finish`（`src/data/security-audit/repository.ts:56`）：`raw` 来自 `normalizeAuditRecord`（`src/business/security-audit/service.ts:117-127`），它先读 `raw.RequestId` 等字段并要求为字符串，非对象无法通过；有供应商身份时写入展开后的新对象。
  - 冻结作品占位 `enqueueFrozenModeration`（`src/data/cases/frozen-moderation.ts:11-24`）：对象字面量 `evidence`。
  - 冻结作品检测（`frozen-moderation.ts:80-105`）：对象字面量 `metadata`。
  - 受限复核路由 `saveRestrictedCase`（`src/data/cases/moderation.ts:24-41`）：对象字面量 `metadata`。
  - 唯一会把 `raw` 改成非对象的是测试 `tests/split/dashboard-projector.integration.test.ts`（原来直接 `UPDATE ... SET raw='null'::jsonb` 来制造投影失败）。约束生效后这条语句会失败。实施时改为注入坏输入，不注入抛错函数（commit `62a66efe`）：包装 `db.transaction`，在批次的 `FOR SHARE SKIP LOCKED` 读取结果里把 `audit-1` 的 `raw` 换成 `null`，由真实的 `projectAuditRecord` 抛 `TypeError`。这样执行的 SQL 和投影函数都是生产代码，覆盖"整批回滚、队列项保留、反复失败、原因消除后恢复"。
- **迁移** `0043-audit-raw-object.sql`：

  ```sql
  DO $$
  DECLARE n bigint; sample text;
  BEGIN
    SELECT count(*), string_agg(id, ', ') FILTER (WHERE rn <= 5) INTO n, sample
    FROM (SELECT id, row_number() OVER (ORDER BY id) rn FROM business_archive.security_audit_records
          WHERE jsonb_typeof(raw) <> 'object') v;
    IF n > 0 THEN
      RAISE EXCEPTION 'security_audit_records 中有 % 条记录的 raw 不是 JSON 对象（示例 id：%）。迁移未做任何修改。请核对这些记录的来源并修正后重新运行迁移。', n, sample
        USING ERRCODE = 'check_violation';
    END IF;
  END $$;
  ALTER TABLE business_archive.security_audit_records
    ADD CONSTRAINT security_audit_records_raw_object CHECK (jsonb_typeof(raw) = 'object');
  ```

  `RAISE` 让整批迁移回滚（`migrations.ts:18-30`），不修改数据，也不登记版本（需求 13.2、13.3）。
- **代价**：预检查和加约束各顺序扫描一次审计表，加约束期间持有 `ACCESS EXCLUSIVE`。部署脚本在迁移前已停掉 business-admin（`scripts/deploy/business-admin-server/deploy-business-admin-server.sh:190-201`），所以这段时间算入停机窗口。
- **实测**（整改方案 4.10 节，`tests/bench-audit-raw-object.local.ts`，1,000 万行、表本体 9.54 GB、`raw` 约 0.6 KB 存在行内）：
  - 预检查 3.6–5.7 s（页缓存已热），造数后第一次 14.2 s；加约束 3.8 s；完整的 `migrateCaseSchema` 8.5 s。原估计每次扫描 30–100 s，实测低一个数量级。
  - 加约束期间写入全部阻塞：另一连接的一次单条插入等了 3,836 ms，阻塞时长等于扫描时长。预检查只读，期间写入最长 13 ms。
  - `ADD CONSTRAINT ... NOT VALID` 瞬时完成，`VALIDATE CONSTRAINT` 3.7 s，期间写入最长 11 ms。现有迁移器整批一个事务，`ACCESS EXCLUSIVE` 持有到提交，在同一批里接 `VALIDATE` 不缩短持锁时间。
  - 结论：部署时 business-admin 已停止，没有并发写入方，0043 给停机窗口增加约 10–20 s。接受，不拆成两步（P13）。未测冷缓存和超过约 2 KB、存到 TOAST 的大 `raw`。
- 部署脚本把迁移输出丢弃（`deploy-business-admin-server.sh:199`），失败时只显示"Business schema 迁移失败或结果未知"。部署说明（C24）因此要求迁移前先用只读查询检查存量，失败后手动运行 `bun run migrate` 查看提示。

### C18. 从新到旧回填与覆盖水位（需求 15）

- **状态**（`0044-audit-dashboard-time-backfill.sql`）：`security_audit_dashboard_state` 增加 `backfill_target`、`backfill_cursor_time`、`backfill_cursor_id`、`covered_from`；把旧的按 id 游标 `backfill_cursor` 置空并不再使用（首次部署时还没有回填进度，重新开始只会多入队已过期的项，结果不变）。
- **`PgDashboardIndexStore.backfillPage(limit)`**（`src/data/security-audit/dashboard-index-store.ts:38-95`）；`backfill(limit)`（`33-36`）调用它并去掉 `scanned`，在线投影器的端口不变：
  1. 已完成版本 `projector_version >= PROJECTOR_VERSION` 时立即返回（不变）。
  2. 锁住状态行。`backfill_target < PROJECTOR_VERSION` 时，置 `backfill_target = PROJECTOR_VERSION`，清空游标和 `covered_from`（需求 15.3）。`backfill_target > PROJECTOR_VERSION`（代码回退）时不做任何事，返回未完成。
  3. 队列深度达到 `limit` 时本次不入队（不变，需求 15.8）。
  4. 读一页：按 `(request_time DESC, id ASC)` 取游标之后的 `limit` 条，顺序与现有索引 `security_audit_records_time (request_time DESC, id)`（`0017-security-audit.sql:17`）一致。入队条件不变（index 行缺失、版本落后或 revision 不符）。游标条件的写法见下文。
  5. 同一事务更新游标为本页最后一条 `(request_time, id)`，`covered_from = 该 request_time`（需求 15.2）。本页不足 `limit` 条时置 `projector_version = PROJECTOR_VERSION`，清空游标和 `covered_from`（需求 15.7）。返回 `{enqueued, complete, scanned}`，`scanned` 是本页读到的审计记录数，供离线回填的进度使用（C19）。
- **游标条件的写法**：
  - 首版写成一个 `OR`：`WHERE $t IS NULL OR request_time < $t OR (request_time = $t AND id > $id)`。这个条件不是索引范围，计划从索引起点读到游标处再过滤，每页的代价随游标深度增长。离线回填基准的扫描页探测（整改方案 4.12 节）：1,000 万条上一页 5,000 条在深度 50% 处 20.9 s、90% 处 68.3 s（100 万条上 152 ms 和 229 ms），整段扫描按线性外推约 20 小时。
  - 已改为两个分支的 `UNION ALL`（commit `366aae23`，`dashboard-index-store.ts:68-75`）：分支一 `request_time = $t AND id > $id ORDER BY id LIMIT $limit`（游标时刻剩下的并列记录），分支二 `$t IS NULL OR request_time < $t ORDER BY request_time DESC, id LIMIT $limit`（更早的记录），外层再按 `(request_time DESC, id)` 取前 `limit` 条。每个分支都是 `security_audit_records_time` 上从游标开始的一段范围扫描。分页顺序、页大小和 `covered_from` 的语义不变。
  - 实测：30 万条、游标深度 80% 处读一页，Buffers 13,000 → 271，耗时 11.0 ms → 0.43 ms；两个分支的计划都是 `security_audit_records_time` 的 Index Scan。`tests/split/dashboard-backfill-watermark.integration.test.ts:110` 检查深页的计划，回退到单个 `OR` 的写法时失败；`:79` 检查任意游标位置（含并列时刻内的页边界）取到的都是下一页 `limit` 条。1,000 万条上含扫描的完整回填还没有重跑。
- **覆盖的含义**：游标为 `(t, x)` 时，`request_time > t` 的记录都已扫描；`request_time = t` 的记录只扫描了 `id <= x` 的部分。所以新路径的条件是周期起点**严格晚于** `covered_from`。看板周期起点总是北京时间 0 点（`auditDashboardPeriod`，`service.ts:128-138`）。
- **分段不变量**：state 的回填目标为当前版本 V、`covered_from = t` 时，每条 `request_time > t` 且没有版本 V、当前 revision 投影行的记录都在队列中。依据：
  - 这类记录在扫描到它的那一页事务里被入队（入队条件与"没有当前投影"相同）。
  - 扫描之后的插入和 revision 变化由 0039 的触发器入队（与 C4 相同）。
  - 已入队的项只在 index 行已是记录当前 revision 且版本 ≥ V 时才出队（C3 第 6 步）；投影器读取时加 `FOR SHARE SKIP LOCKED`，读取后的更新在出队之后提交，触发器重新入队。
  - 页与页之间入队和游标推进在同一事务里提交，`covered_from` 不会先于入队可见。
  - 与 C4 的队列不变量相比，只把"全部记录"换成"`request_time > t` 的记录"。C4 的查询只需要周期内记录满足不变量，所以周期起点 > t 时，C4 的全部推理不变，结果与 Legacy_Path 逐字段一致（需求 15.6）。
- **查询端**：`dashboardIndexCurrent(client)` 改为 `dashboardIndexServes(client, period)`（`src/data/security-audit/dashboard-records.ts:57-63`），在请求的只读快照里用一条语句读 state 的 `projector_version`、`backfill_target` 和 `coalesce(period.start_at > covered_from, false)`。返回真当且仅当满足下面两条之一：
  - `projector_version = PROJECTOR_VERSION`（回填已完成）；
  - `projector_version < PROJECTOR_VERSION`、`backfill_target = PROJECTOR_VERSION`，且 `period.start_at > covered_from`（`covered_from` 为空时比较结果为空，按假处理）。
  其余情况为假：没有开始本版本的回填、还没有水位、周期起点不晚于水位，或 state 版本高于代码（回退后已完成版本或回填目标大于 `PROJECTOR_VERSION`）。为假时整个请求走旧路径并记 `reason:"projector_version"`（不变，需求 15.5）。明细（`dashboard-records.ts:150`）和汇总（`dashboard-summary.ts:222`）都调用它；Rollup_Builder 选候选时用同一组条件判断 state（`dashboard-rollup-store.ts:105-109`）。

### C19. 离线回填命令（需求 14）

- 入口 `src/runtime/audit-dashboard-maintenance.ts`，business-admin-server 的 `package.json` 增加脚本 `"audit-dashboard": "bun run ../xinyuzhou-api/src/runtime/audit-dashboard-maintenance.ts"`（写法同现有 `migrate`）。子命令：
  - `backfill`：回填、投影和预聚合，直到完成。
  - `status`：只读输出 state（已完成版本、回填目标、游标、`covered_from`）、队列长度、未构建和脏的 Rollup_Hour 数。
- 连接：`BUSINESS_ADMIN_DATABASE_URL`，自建 `Database`，连接池 2。开始前 `assertCaseSchema(db)`（迁移版本和校验和必须与代码一致，需求 14.5）；state 的已完成版本或回填目标高于 `PROJECTOR_VERSION` 时报错退出（需求 14.6）。两种情况都不写入。
- 分层：业务层 `src/business/security-audit/dashboard-offline-backfill.ts` 的 `DashboardOfflineBackfill` 编排，依赖端口 `DashboardIndexPages`（`backfillPage`、`projectBatch`）、`DashboardMaintenanceStore`（`status`、`queueEmpty`）和 `DashboardRollup.buildNext`；入口 `src/runtime/audit-dashboard-maintenance.ts` 只做组合、信号和退出码。
- 主循环（K15，复用 C3、C18、C21 的同一组函数，需求 14.2；`dashboard-offline-backfill.ts:58-99`）：

  ```ts
  for (;;) {
    const page = await index.backfillPage(chunk);              // 队列 ≥ 5,000 时本次不入队；多返回 scanned
    totals.scanned += page.scanned; totals.enqueued += page.enqueued; checkStop();
    let wrote = 0;
    for (;;) {
      const batch = await index.projectBatch(batchSize);
      wrote += batch.written; totals.projected += batch.written; checkStop(); await progress();
      if (batch.claimed < batchSize || batch.written === 0) break;
    }
    const queueEmpty = page.complete && await maintenance.queueEmpty(); checkStop();
    if (queueEmpty) break;
    if (page.scanned === 0 && wrote === 0) { await delay(100); checkStop(); }   // 队列项被其他事务持有时的唯一等待
  }
  while (await rollup.buildNext()) { rollupHours++; checkStop(); }             // 需求 14.9
  ```

  - 不限速：除上面一处 100 ms 等待外没有 sleep，没有每次触发 2,000 条的上限。
  - 停止检查 `checkStop()` 在每次存储调用返回并计入结果之后进行：正在执行的调用已经提交，不再开始新的调用。
  - 预聚合阶段：`DashboardRollup.buildNext()` 只在结果为 `built` 时返回真（`dashboard-rollup.ts:30-32`）。结果为 `skipped`（候选小时在选中之后有了待投影记录）或 `none` 时循环结束。投影阶段已排空队列，`skipped` 只会由并行的在线写入造成，剩下的小时由在线 Rollup_Builder 处理。
  - 断点续跑（需求 14.4）：游标和 `covered_from` 每页随入队一起提交；已投影的记录不会再入队（入队条件要求没有当前投影）；预聚合以 Rollup_Hour 为单位提交。重跑从已提交的游标继续。
  - 与在线投影器并行（需求 14.7）：`backfillPage` 锁 state 行，两边串行推进游标；`projectBatch` 用 `FOR UPDATE SKIP LOCKED` 领取，不会处理同一个队列项；Rollup_Builder 用每小时的咨询锁（C21），同一小时只有一方重算。
  - 日志：每累计投影 50,000 条输出 `audit_dashboard_backfill_progress`（`scanned`、`enqueued`、`projected`、`covered_from`、`rate_per_s`）；结束时 `audit_dashboard_backfill_done`（`scanned`、`enqueued`、`projected`、`rollup_hours`、`duration_ms`）（需求 14.8）；`status` 子命令输出一行 `audit_dashboard_status`。
  - 退出码（`audit-dashboard-maintenance.ts:22-66`）：0 为完成或 `status` 成功；130 为收到 SIGINT 或 SIGTERM 后在事务边界停止，同时输出 `audit_dashboard_backfill_interrupted`（信号、累计数、版本、游标和 `covered_from`）（需求 14.10）；1 为其他错误（迁移版本不符、state 版本高于代码、数据库或投影失败），输出 `audit_dashboard_maintenance_failed` 到 stderr。参数不对或缺 `BUSINESS_ADMIN_DATABASE_URL` 时直接抛错退出。
- 发布包：business-admin-server 的 `package.json` 登记 `audit-dashboard` 脚本；发布包脚本 `xyuno-backend/scripts/package-server.ts` 在打包的 manifest 里写入 `bun run vendor/xinyuzhou-api/src/runtime/audit-dashboard-maintenance.ts`，并在发布包 `README.txt` 中加一行"Audit dashboard offline backfill (after the migration): bun run audit-dashboard backfill | status"（commit `15681039`）。
- 运行时机：命令在迁移之后运行。部署脚本把迁移和启动连在一起（`deploy-business-admin-server.sh:190-230`），所以部署说明给两种做法：手动执行迁移后、启动前运行（停机窗口内，看板上线即可用）；或启动新版本后立即运行（不延长停机，回填期间按覆盖水位分段，C18）。两种做法结果相同。
- 实测（整改方案 4.12 节，`tests/bench-audit-backfill.local.ts`）：
  - 投影：100 万条含扫描 12.8k 条/秒（78.3 s），不含扫描 27.5k 条/秒（36.4 s）；1,000 万条不含扫描 18.5k 条/秒（541.7 s）。
  - 预聚合构建 720 个小时：100 万条 47–71 s，1,000 万条 450–513 s。全程 100 万条约 84 s（不含扫描）、150 s（含扫描），1,000 万条 992 s（不含扫描）。
  - 中断续跑：投影阶段额外耗时在 1% 以内，收到信号到退出 11–112 ms，续跑没有重做已提交的批次。与在线投影器并行时，投影表、预聚合、用户出现表、队列和 state 的指纹与单独运行相同。
  - 1,000 万条含扫描没有跑完，原因是 C18 首版游标条件的深页退化；改为 `UNION ALL` 后待重跑。

### C20. 看板空闲时提速（需求 16）

- **活动记录**：业务层新文件 `src/business/security-audit/dashboard-activity.ts`：

  ```ts
  export class DashboardActivity {
    private active = 0; private lastEnd: number;
    constructor(private readonly now = Date.now) { this.lastEnd = now(); }   // 启动时刻视为最近一次请求结束（需求 16.8）
    async track<T>(run: () => Promise<T>) { this.active++; try { return await run(); } finally { this.active--; this.lastEnd = this.now(); } }
    idle(seconds: number) { return this.active === 0 && this.now() - this.lastEnd > seconds * 1000; }
  }
  ```

  `SecurityAudit` 构造参数增加可选的 `activity`，`dashboard()` 和 `dashboardRecords()`（含导出，`service.ts:51-78`）把对 `store` 的调用包在 `activity.track()` 里。业务层只依赖这个类，不依赖 Express 或 pg。
- **投影器**：`DashboardProjector.tick(budget)`（`src/business/security-audit/dashboard-projector.ts:34-51`）的参数为 `{maxRecords, keepGoing: () => boolean}`，不传时为 `{2000, () => true}`：

  ```ts
  let queueShort = true, backfillComplete = false;
  while (run.claimed < budget.maxRecords && (run.batches === 0 || budget.keepGoing())) {
    if (queueShort) backfillComplete = (await this.store.backfill(PROJECTOR_BACKFILL_CHUNK)).complete;  // 队列 ≥ 5,000 时仍不入队（需求 16.7）
    const limit = Math.min(PROJECTOR_BATCH_SIZE, budget.maxRecords - run.claimed);                      // 末批按剩余量截断
    const batch = await this.store.projectBatch(limit);
    run.batches++; run.claimed += batch.claimed; run.written += batch.written;
    queueShort = batch.claimed < limit;
    if (batch.claimed === 0 || (queueShort && backfillComplete)) break;
  }
  ```

  - 每批最多 1,000 条；末批的 `limit` 是预算的剩余量，所以一次触发领取的条数恰好不超过 `maxRecords`（例如 `IDLE_MAX=2500` 时为 1,000、1,000、500）。
  - 提前结束：某批一条也没领到（队列空，或剩下的项都被其他事务锁住），本次触发结束；或某批没领满且回填已完成（队列已排空、没有要扫描的页），本次触发结束。回填只在上一批没领满时再调用，所以回填页不会堆在未排空的队列后面。
  - 队列上限：回填只在队列深度小于 5,000 时入队，一页最多 5,000 条。触发的第一次回填发生在队列可能有 4,999 条时，所以触发内队列最坏为 9,999 条加同期实时写入；之后的回填都在一批没领满（队列已排空）之后，此时不超过 5,000 加实时写入。回填造成的部分最多 9,999 条，低于 `U` 的合并上限 10,000；`U` 只计周期和权限范围内的队列项，加上实时写入后超过 10,000 时该请求退回旧路径（`unprojected_limit`，第一阶段已有的保护）。
- **组合根**（`business-admin.ts:330-342`）：`projectorBudget(activity, idleSeconds, idleMax)`（`dashboard-projector.ts:24-30`）在每次触发开始时计算 `idle = activity.idle(idleSeconds)`；`maxRecords = idle ? idleMax : 2000`；`keepGoing = () => !idle || activity.idle(idleSeconds)`。空闲触发中来了看板请求，下一个批次开始前 `keepGoing()` 为假，本次触发结束（需求 16.4），最多多跑一批（约 35 ms，整改方案 4.7 节每 1,000 条 33–35 ms）。触发间隔仍为 1 秒、不重入。`tick()` 之后运行 Rollup_Builder，预算由 `rollupBudgetMs` 在 `tick()` 结束后用同一个空闲条件重新判断：空闲 10 s，否则 1 s（`dashboard-rollup.ts:3-10`）。预算只限制是否开始下一个小时，已开始的小时做完为止。
- **配置**：`config.ts:72-73` 为 business-admin 解析 `AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS`（5–3,600，默认 60）和 `AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX`（2,000–50,000，默认 10,000），用现有 `integerSetting`，非法值启动报错（需求 16.5、16.6）。`AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX=2000` 等于关闭提速。
- **实测**（整改方案 4.13 节，`tests/bench-guardrail.local.ts` 的 `IDLE_BACKFILL=1`，投影器持续回填 100 万条更早的记录、强制用空闲上限 10,000，比生产的忙碌状态更重）：
  - 护栏达标：6 次运行失败轮次全部 0 / 700，生成前检测 p95 307–321 ms（限值 350 ms），不带投影器的对照 309 ms；Guardrail_Pool 等待 p95 全部 0.0 ms；4 个读者的明细读取失败 0。`IDLE_MAX=10000` 不需要降低。
  - 实际回填只有 1.1–1.9k 条/秒，不是每秒 10,000 条。每次触发 10,000 条用 0.9–1.5 s，之后 Rollup_Builder 用满 10 s 预算附近（每次 p50 4.4–8.2 s，最长 9.3 s），因为回填把越来越旧的小时标记为需要重算；一轮约 5–10 s，20 s 里只触发 3–4 次。需求 16.2 的"每次触发最多 10,000 条"成立，按"每秒"计不成立。按这个速度 100 万条积压约 9–15 分钟（外推）；大量积压用离线回填命令（C19）。
  - 未覆盖投影器持续回填几十分钟的情况，每次运行只有 20–27 s。

### C21. 汇总小时预聚合（需求 17）

#### 粒度

- **小时**：`date_trunc('hour', request_time, 'UTC')`。看板周期由 `auditDashboardPeriod` 生成，起止都是北京时间 0 点（`service.ts:128-138`），北京时间与 UTC 相差整 8 小时，所以周期正好由整个 Rollup_Hour 组成，两端没有不足一小时的部分。不完整的只有"还在写入的小时"：当前小时在结束 2 分钟内不构建，作为 Live_Hour 在投影表上现算。
- **两处"结束 2 分钟"的时钟**：Rollup_Builder 用进程时钟，`DashboardRollup` 把 `new Date()` 传给 `buildNext(now)`，候选小时要求 `hour <= now − 1 小时 − 2 分钟`（`dashboard-rollup-store.ts:110`）。查询端判断可用小时用数据库 `now()`（`dashboard-rollup-summary.ts:28`）。两个时钟有偏差时，只影响某个小时早一点或晚一点被当作可用；可用还要求已构建、无变更日志、无队列项，结果不受影响。
- **筛选单元 Rollup_Cell**：`(tenant_id, r4, source, match_model_id, match_model_version, match_policy_ref, match_policy_version)`。这正是 `indexScope`（`dashboard-records.ts:69-79`）里除时间、`visible`、版本和队列以外的全部条件：权限的租户和 R4、筛选的租户、来源和四个 `match_*`。只聚合 `visible` 的投影行。另存一层"不分租户"的行（`level='all'`，`tenant_id` 置空），供超级管理员不带租户筛选的请求读取，避免按租户数累加行数。
- **记录分段**：`input`、`output`、`unknown`（非人工、非作品检测记录按 `stage`）、`work`（作品检测）、`manual`（人工卡片审核）。
- **维度选择**：`all` 加 `auditDimensions` 的 5 个（`src/shared/security-audit-results.ts:2-8`）。每行的 `stats` 是 `{维度选择: 部分统计}`，不为每个维度单独建行。

#### 每个统计量如何预聚合

`DashboardAccumulator.add`（`src/data/security-audit/dashboard-accumulator.ts:92-148`）的每一项按"能否相加"分三类：

| 统计 | 做法 | 能否逐字段一致 |
| --- | --- | --- |
| `total`、`risk_count`、关联、卡片上下文、会话、有内容、无效扫描、技术状态三项、分类的 `categorized/uncategorized/multi`、维度计数、阶段计数、作品检测三项、`cardReviewCount` | 每行存计数，查询时按视图映射（下表）相加 | 能，计数可相加 |
| 每日趋势 | 一个小时只属于一个北京日历日（整 8 小时偏移），每行的计数加到 `to_char(hour AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD')`；`complete` 标志仍在查询时读 `security_audit_settings`，不预聚合 | 能 |
| `by_service`、`by_risk`、`top_labels` 的计数 | 每行存 `键 → 计数` | 能 |
| 并列时的顺序（`localeCompare` 为 0 的服务、风险等级和标签按首次出现排序）、每个分类 `by_risk` 的键顺序 | 每行对每个键另存该小时该单元内最早的记录 `(request_time, id)`；标签另存该记录内的位置 `ord`。查询时每个键取各行中 `ORDER BY first_time, first_id, ord` 最早的一个（数据库排序，规则与旧路径的 `ORDER BY request_time, id` 相同），再与 Live_Hour 和 `U` 的首次出现一起交给现有的排名语句（`dashboard-summary.ts:200-205`） | 能。最早出现的记录是各小时最早记录中的最早者，取最小值可相加 |
| 观察起止 | 每行存 `(最小 request_time, 该时刻最小 id)` 和 `(最大 request_time, 该时刻最大 id)`，取全局最小/最大（旧路径 `observeStart` 用 `<`、`observeEnd` 用 `>=`，即同一时刻取读取顺序中第一条和最后一条） | 能 |
| 去重用户 `unique_user_count` | 不能存成可相加的数：同一用户出现在多个小时，计数相加会重复。另建用户出现表 `security_audit_dashboard_rollup_users`：每个 `(小时, 单元, tenant_id, account_id)` 一行，`views` 位图记录该用户在 6 个维度选择 × 4 个场景（`input`、`output`、`unknown`、`card`）下是否计入主统计（条件与 `add()` 相同：`account_id` 和 `tenant_id` 非空，计入主统计；人工卡片审核不计）。查询时对可用小时的用户行、Live_Hour 的投影行用户和 `U` 的用户求并集计数 | 能，但代价不是常数（见下文"代价上界"） |

预聚合不能直接给出、需要额外结构的只有两类：去重用户（用户出现表）和首次出现顺序（每键最早记录 + 统一排名）。没有需要放弃逐字段一致的统计。

视图映射（请求的 `dimension=d`、`scenario=s`）：

| 统计 | 读取的行 |
| --- | --- |
| 主统计（total、风险、技术状态、服务、风险分布、分类、标签、观察、每日） | `s=all`：`d` 的 `input`+`output`+`unknown`；`s=input/output`：`d` 的对应分段；`s=card`：`d` 的 `work`（`d≠all` 时只含 `modality=d` 的作品检测，与 `baseCte` 的 `workPasses` 相同），`d=all` 时再加 `manual` 的卡片计入部分（只有 total、关联、内容、每日、观察） |
| 阶段计数 | `d` 的 `input`、`output`、`unknown` 三段的 total 和风险，与 `s` 无关（`in_stage`） |
| 维度计数 | `all` 的三个非作品分段的维度计数；`s=card` 时再加 `d` 的 `work` 分段 |
| 作品检测三项、`cardReviewCount` | `all` 的 `work`、`manual` 分段，与 `d`、`s` 无关 |

Rollup_Builder 复用 `baseCte` 的逐行分类（`dashboard-summary.ts:40-74`），把 `d` 展开为 6 个值、按单元和分段分组写入，分类代码只有一份。

#### 维护：变更日志与重算

- **变更日志** `security_audit_dashboard_rollup_dirty`：只追加，`(id bigserial, hour)`。0045 在 `security_audit_dashboard_index` 上建三个语句级触发器（INSERT、UPDATE、DELETE 各一个，PostgreSQL 不允许一个带转换表的触发器对应多个事件），用转换表把涉及的小时去重后追加。触发器不检查 `xyuno.retention`：清理删除记录会级联删除投影行（`0039-audit-dashboard-index.sql:4`），旧路径从此看不到这些记录，预聚合必须跟着变（需求 17.6）。这与 `moderation_metric_hourly` 相反，后者在清理时有意不扣减（0040）。
- **已验证的触发器行为**（`tests/split/dashboard-rollup-triggers.integration.test.ts`，commit `53c75fbd`）：
  - 外键 `ON DELETE CASCADE` 删除投影行时会触发 DELETE 的语句级触发器，转换表包含被级联删除的行，相关小时写入变更日志（含 `xyuno.retention='on'` 下的清理）。不需要改成行级触发器，也不需要追加 0047。
  - 投影器的 upsert（`INSERT ... ON CONFLICT DO UPDATE`）在同一条语句里同时触发 INSERT 和 UPDATE 两个语句级触发器，同一小时可能记两行。Rollup_Builder 按小时读取并删除第 2 步读到的全部 id，多一行只是多一个 id，不多重算，结果不变。
  - 从未投影的记录被级联删除时不追加日志；回滚的写入不留下日志。
- 投影行只由投影器写入、由级联删除删除，所以变更日志的写入全部发生在后台任务和清理事务里，护栏写入路径（只写审计记录和待投影队列）不受影响。日志只追加、不更新，没有行锁竞争。
- `request_time` 不会被更新：五条写入路径都是 `INSERT`，供应商同步的 `ON CONFLICT DO UPDATE` 不改 `request_time`（`repository.ts:56`）。触发器对 UPDATE 仍同时记录新旧两个小时。
- **已构建标记** `security_audit_dashboard_rollup_hours(hour, rollup_version, projector_version, built_at)`。`ROLLUP_VERSION` 是新常量，统计结构变化时递增。
- **0045 迁移的初始数据**：把投影表现有行涉及的全部小时写入变更日志（一次扫描窄表），使已有投影的小时进入待重算。
- **Rollup_Builder**（`src/business/security-audit/dashboard-rollup.ts` 编排，`src/data/security-audit/dashboard-rollup-store.ts` 实现）每次 `buildNext()` 处理一个小时，一个事务（READ COMMITTED）：
  1. 选候选（`dashboard-rollup-store.ts:101-127`）：变更日志中的小时，加上已构建标记版本不是当前 `(ROLLUP_VERSION, PROJECTOR_VERSION)` 的小时；只取已结束 2 分钟以上的小时；state 未完成时只取晚于 `covered_from` 的小时；排除当前有待投影队列项的小时；按小时从新到旧取若干个，依次尝试 `pg_try_advisory_xact_lock(hashtextextended('dashboard_rollup:'||小时的 epoch 秒,0))`，取第一个拿到锁的。没有候选或全部被占用时结果为 `none`。
  2. 读出该小时的变更日志 id 集合 `D`。
  3. 该小时在选中之后有了待投影队列中的记录时，结果为 `skipped`，不写入，保留日志（`dashboard-rollup-store.ts:133-138`）。`DashboardRollup.run()` 和离线回填遇到 `skipped` 都结束本次运行，下次触发再选。
  4. 删除该小时的预聚合行和用户行，按上文从投影表（`indexFrom` 加版本条件，排除队列中的记录，与 `indexScope` 相同）聚合写入，写入或更新已构建标记。
  5. `DELETE FROM ..._rollup_dirty WHERE id = ANY(D)`，只删第 2 步读到的（需求 17.8）。
- **组合根**：投影器定时器的回调在 `projector.tick()` 之后调用 `rollup.run(deadline)`：有候选就至少重算一个小时，已用时间超过 1 秒（空闲提速时 10 秒）后不再开始新的小时（需求 17.9）。失败用 `backgroundFailure('dashboard_rollup')`（需求 17.10）。本地演练模式下与投影器一样在 `auditDb` 上运行。
- 已构建、但其中的记录全部被清理删除的小时，重算后没有预聚合行，只留已构建标记（每年约 8,760 行）。

#### 一致性论证

查询在一个 REPEATABLE READ 只读快照 S 里进行。小时 h 在 S 中可用，当且仅当：h 的已构建标记版本为当前版本、S 中看不到 h 的变更日志行、S 中看不到 `request_time` 在 h 内的待投影队列项。论断：此时 h 的预聚合等于 S 中 h 内全部投影行（排除队列中的记录，h 内没有）按旧规则的聚合。

- 设 B 是 S 之前最后一次提交的、重算 h 的事务，它的聚合语句快照为 T。T 之前提交的投影行变化都已反映在 B 的结果里。
- T 之后、S 之前提交的任何 h 内投影行变化，都在同一事务里追加了变更日志行。B 只删除第 2 步读到的 `D`（在 T 之前已提交），所以这些日志行没有被 B 删除；B 是最后一次重算，也没有其他重算删除它们。于是 S 能看到它们，与"可用"矛盾。
- 投影行没变、但记录的 revision 变了的情况：触发器把记录入队。若 S 中仍在队列，h 不可用；若已出队，说明投影器已写入新的投影行，回到上一条。
- 记录被清理删除：级联删除投影行，回到第二条。
- 在第 2 步和聚合语句之间提交的变化，同时出现在聚合结果和未删除的日志里，只会多重算一次。

覆盖水位模式下，h 的构建只在整小时晚于 `covered_from` 时进行；查询只在周期起点晚于 `covered_from` 时走新路径，所以用到的小时都满足 C18 的分段不变量。

#### 查询

`readDashboardSummary`（`dashboard-summary.ts:212-262`）在同一快照内：

1. 读 state、判断路径（C18），读 `U`（不变）。
2. 划分小时（`planDashboardHours`，`dashboard-rollup-summary.ts:20-41`）：一个小时可用，当且仅当它**整个落在周期内**（`h >= start_at` 且 `h + 1 小时 <= end_at`）、按数据库 `now()` 已结束 2 分钟以上、已构建标记为当前 `(ROLLUP_VERSION, PROJECTOR_VERSION)`、没有变更日志行、没有待投影队列项（`queue JOIN records`，不加权限条件，代价随队列长度增长）。其余与周期重叠的小时都是 Live_Hour，包括从未构建（没有记录）的小时。结果按"是否可用"把相邻小时合并为连续区间 `[lo, hi)`（`row_number` 分组），可用和 Live 各一组区间，参数按区间数而不是小时数增长。没有任何可用小时时，后续语句像第一阶段一样读整个周期的投影表（`dashboard-summary.ts:231`）。
3. 预聚合部分（`readRollupSummary`）：对可用区间，按权限和筛选选单元（超级管理员且无租户筛选时读 `level='all'` 行，否则读 `level='tenant'` 且 `tenant_id` 匹配的行），按视图映射相加，输出与现有 `SqlSummary` 相同结构的结果（含每个键的最早记录 id）。标签返回全部标签的计数和首次出现（最早记录 id 与 `ord`），不只返回并列的标签。
4. Live_Hour 部分：现有 `summarySql`，投影表只在 Live_Hour 区间内读取（`indexFromRanges`，`dashboard-records.ts`）。写法见下文"Live_Hour 读取的写法"。
5. 去重用户：一条语句对三部分求并集计数：预聚合区间的用户行（`views & 掩码 <> 0`，`rollupUsersSql`）、Live_Hour 的投影行用户（现有 `pairs` CTE 的条件）、`U` 的用户数组。`externalUsers = 并集数 − U 的用户数`。
6. 标签并列：`tiedTopLabels` 的输入是三部分的标签计数；需要按首次出现排序的并列标签，Live_Hour 部分用现有 `labelFirstSql` 查首次出现，预聚合部分直接用第 3 步返回的首次出现。
7. 排名：预聚合部分、Live_Hour 部分和 `U` 的全部首次出现 id 一起交给现有排名语句。
8. 合并：预聚合结果和 Live_Hour 结果分别 `fromAggregates`，与 `U` 的累加器依次 `mergeOrdered`，按旧规则 `output`。

明细（`dashboardRecords`）不使用预聚合，保持 C4。

#### Live_Hour 读取的写法

- **原写法**（commit `dde23a24` 起）：`FROM unnest($lo, $hi) AS lv(lo, hi) JOIN security_audit_dashboard_index i ON i.request_time >= lv.lo AND i.request_time < lv.hi JOIN security_audit_records r ...`。区间边界是另一个关系的列，计划器按固定比例估计命中行数，不把 `security_audit_dashboard_index_time` 当作参数化范围扫描。
- **问题**（整改方案 4.11 节）：100 万条时计划并行顺序扫描整张投影表；1,000 万条时还对 `security_audit_records`（9.5 GB）做并行顺序扫描再哈希连接，读 1,534,904 块，这一条语句 `EXPLAIN ANALYZE` 下 7.4 s，单独计时 9.1 s，只为 2 个 Live_Hour 里约 7,500 行有效数据。30 天全部场景汇总因此从 100 万条的 698 ms 增到 1,000 万条的 7,385 ms，D9 不满足；预聚合部分在两个规模下都是 62–153 ms。`enable_seqscan=off` 下改为按主键读整张索引，同样不快。
- **新写法**（commit `d02aeec9`，`dashboard-records.ts:38-46`）：`indexFromRanges(ranges, param)` 为每个区间生成一个 `UNION ALL` 分支 `SELECT * FROM security_audit_dashboard_index WHERE request_time >= $lo_k AND request_time < $hi_k`，每个分支有自己的一对参数，计划器按参数值估计，走 `security_audit_dashboard_index_time` 的范围扫描，再按主键查 `security_audit_records`。`indexScope` 的条件（含 `i.visible`）下推到每个分支，与部分索引匹配。没有 Live_Hour 时生成一个 `WHERE false` 的分支。第 2 步把相邻小时合并为区间，正常运行时只有 1–2 个区间。
- **大区间数时的阈值处理**：区间数不超过 `MAX_LIVE_RANGE_BRANCHES = 512`（`dashboard-records.ts:38`）时每个区间一个 `UNION ALL` 分支；超过时退回两个 `timestamptz[]` 参数的 `unnest` 写法（`:40-41`），以限制语句长度和参数数（每分支 2 个参数，上限 65,535）。两种写法读到的行相同（`tests/split/dashboard-live-ranges-sql.test.ts:43`）。30 天 720 个小时，最坏是隔小时交替，360 个区间，仍走 `UNION ALL`：实测 293 ms，其中规划 10 ms。区间多的情形包括回填进行中、变更日志里有大量分散的小时。
- **实测**：100 万条上 Live_Hour 读取 600 ms → 15 ms，读盘块 27,721 → 423。
- **剩余瓶颈**：汇总去重用户（查询第 5 步）的 `users` 子查询读 `rollup_users` 并排序落盘，100 万条约 560 ms。这一项正在另行修复，结论以修复提交为准。

#### 代价上界

- 预聚合部分读取的行数 = 可用小时数 × 每小时的单元数 × 每个视图的分段数（≤ 3）。30 天为 720 个小时。与审计记录条数无关。实测（4.11 节，4 个租户）：`rollup` 每小时 40 行，100 万和 1,000 万条都是 28,800 行；预聚合读取 62–153 ms。
- Live_Hour 部分代价随 Live_Hour 内的记录数增长（新写法，commit `d02aeec9`）；原写法随投影表和审计表的总量增长。正常运行时 Live_Hour 只有当前小时和刚结束的小时，按设计流量每小时 2.1 万–13.3 万条（整改方案 4.9 节的推算）。100 万条上 Live_Hour 读取已降到 15 ms，汇总整体是否满足 D9 取决于去重用户的修复。
- 去重用户：读取的用户行数是"用户 × 活跃小时 × 单元"。实测（4.11 节，500 个账号）`rollup_users` 100 万条 899,520 行、1,000 万条 1,619,742 行，随每小时的不同用户数增长，不随记录数线性增长。Live_Hour 修复后，汇总去重用户的 `users` 子查询读 `rollup_users` 并排序落盘，100 万条约 560 ms，是汇总的剩余瓶颈，正在另行修复，结论以修复提交为准。账号更多时的增长未测。
- 存储（4.11 节）：`rollup` 每行 `stats` 平均 639–644 字节、最大约 1 KB，低于原估计的 1–4 KB。预聚合与用户出现表合计 100 万条 98.6 MB、1,000 万条 163.1 MB，是投影表的 3.8%（P15）。
- Rollup_Builder 重算一个小时要聚合该小时的全部投影行，按 6 个维度选择展开。实测典型小时 1,388 / 13,889 条 54.5 / 426.7 ms；高峰小时约 38 万条 17 s，与总量无关；构建全部 720 个小时 100 万条 50.4 s、1,000 万条 512.3 s。原估计高峰小时 13.3 万条 1–5 s 偏低，按 38 万条 17 s 线性折算约 6 s（估算）。每个小时正常只在结束后重算一次，之后只有迟到写入或清理才会再次变脏。

### C22. autovacuum 参数（需求 18）

`0046-audit-autovacuum.sql`：

```sql
ALTER TABLE business_archive.security_audit_records SET (autovacuum_vacuum_scale_factor = 0.01);
-- 同样设置：moderation_metric_facts、security_audit_dashboard_index、security_audit_dashboard_projection、late_audit_links、
-- moderation_requests、moderation_request_bindings、security_audit_dashboard_queue、
-- security_audit_dashboard_rollup、security_audit_dashboard_rollup_users、security_audit_dashboard_rollup_dirty
```

表的选择按代码核对：

- 清理直接删除：`security_audit_records`、`moderation_requests`、`moderation_request_bindings`（`src/data/security-audit/retention-store.ts`）。
- 随审计记录级联或触发器删除：`moderation_metric_facts`（`0029-moderation-metrics.sql:170-179` 的 `moderation_metric_project` 触发器）、`security_audit_dashboard_projection`（`0029:186`）、`late_audit_links`（`0033:2`）、`security_audit_dashboard_index`（`0039:4`）。
- 高频插入后删除：`security_audit_dashboard_queue`（每条记录入队一次、出队一次；整改方案 4.9 节的表里队列为空但索引占 0.9 GB）、Rollup_Dirty_Log；重算时整小时删除再写入：Dashboard_Rollup 两张表。
- `moderation_metric_hourly` 不在清理时删除（0040 跳过扣减），不设置。

理由：默认 `autovacuum_vacuum_scale_factor = 0.2`，1,000 万行的审计表要攒约 200 万死元组才触发，约 37 天的清理量（整改方案 4.9 节）。清理稳定后表行数 ≈ 保留天数 × 日写入量，每天的删除量 ≈ 日写入量，所以 0.01 时触发间隔约为保留天数的 1%：审计记录保留 180 天时约 1.8 天、去重记录保留 7 天时约 1.7 小时，与日写入量无关。`autovacuum_vacuum_threshold` 沿用默认 50，大表上可以忽略。`ALTER TABLE ... SET` 只取 `SHARE UPDATE EXCLUSIVE` 锁，不扫描表。

### C23. client 多地址必须开启重试（需求 19）

`moderationConnectConfig`（`src/runtime/inference-moderation.ts:19-37`）在解析完地址、读出 `retry` 之后增加：

```ts
if (origins && origins.length > 1 && !retry)
  throw new Error("INFERENCE_MODERATION_ORIGINS with more than one origin requires INFERENCE_MODERATION_CONNECT_RETRY=1; extra origins are used only for the connect-failure retry");
```

它在 `serviceConfig` 中对所有非 business-admin 进程调用（`src/runtime/config.ts:41`），所以 client、worker、legacy 等进程都会在启动时报错；moderation 角色以 business-admin 方式解析配置（`server.ts:64`），不受影响。只有一个地址时不要求开启重试（需求 19.2）。现有测试中只设多个地址、不开重试的用例按新规则改为期望报错或补上重试开关。

### C24. 部署说明（需求 20）

最终文件是 `docs/CAPACITY_REMEDIATION_DEPLOYMENT_20261222.md`（commit `19a772e2`），从 `docs/CAPACITY_REMEDIATION_PLAN_20261221.md` 第八节末尾链接。原计划放在 `xyuno-backend/docs/CAPACITY_REMEDIATION_DEPLOYMENT.md`，与 `CASE_ARCHIVE_CUTOVER.md` 同目录；但根目录 `.gitignore:67` 的 `**/docs/` 规则使 `xyuno-backend/docs/` 只保留在本地、不进版本库（`CASE_ARCHIVE_CUTOVER.md` 也是本地文件），所以移到已版本化的根目录 `docs/`，文件名按该目录的惯例带日期。commit `3cc34d50` 只提交了整改方案里指向本地文件的链接，说明正文本身没有进版本库，`19a772e2` 补上正文并改了链接。写法仍参照 `CASE_ARCHIVE_CUTOVER.md`。章节：

1. **配置项**：本 spec 新增的全部配置（Data Models「新增配置项汇总」表），含角色、取值范围和默认值。
2. **上线步骤**：(a) 迁移前只读检查 `SELECT count(*) FROM business_archive.security_audit_records WHERE jsonb_typeof(raw) <> 'object'`，非 0 时先停下处理；(b) 迁移（部署脚本会丢弃迁移输出，失败时手动 `bun run migrate` 查看 0043 的提示）；(c) `bun run audit-dashboard backfill`，C19 的两种运行时机；(d) 用 `status` 子命令和进度日志查看；中断后重跑同一命令续跑；(e) 完成确认：`status` 显示已完成版本等于当前版本、队列为空、没有未构建的小时。
3. **保留期**：在「安全审计 › 接入设置 › 数据保留」修改，只有超级管理员可改；环境变量只在首次初始化时使用，之后改环境变量不生效（日志 `audit_retention_env_ignored`）；改小前确认、下一次每小时清理生效、删除不可恢复。
4. **独立护栏角色（可选，当前不启用）**：启动 `bun run start:moderation`（`xinyuzhou-api/package.json`）；内部监听 `MODERATION_INTERNAL_HOST:MODERATION_INTERNAL_PORT`，默认 `127.0.0.1:18091`；公共入口 `MODERATION_SERVER_PORT` 默认 18092，只有健康检查；配置复用 business-admin 的数据库、护栏池、策略、阿里云和 `CASE_ARCHIVE_TOKEN_FILE`；启用两个实例需要单独批准（`xyuno-backend/AGENTS.md` 的多实例约束）。启用：先启动角色并确认 `/readyz`，再把 client 的护栏地址指向它。回滚：把 client 护栏地址改回 business-admin 的案卷内部监听并重启 client，再停角色。
5. **client 护栏地址**：`CASE_ARCHIVE_BUSINESS_ORIGIN` 是默认的单个地址；`INFERENCE_MODERATION_ORIGINS` 设置两个及以上地址时必须同时设置 `INFERENCE_MODERATION_CONNECT_RETRY=1`，否则启动报错；第一次总是发往第一个地址，只有连接被拒绝、连接超时或域名解析失败时才换第二个地址重试一次，不做负载分担。
6. **监控**：
   - `audit_retention_batch_failed`（字段 `first_id`、`error`）：一批清理失败、已跳过。偶发且 `error` 为 `23503` 时是 `reconciled_to` 链深度 ≥ 2（接受现状）；持续出现或其他错误码时按 `first_id` 查记录和引用链。同时看 `audit_retention` 的 `duration_ms` 是否接近 10 分钟、`deleted.audit_records` 是否持续低于每小时新增量。
   - `dashboard_index_fallback`（字段 `reason`、`unprojected`）：`projector_version` 在回填完成前是预期的；回填完成后仍出现说明代码与 state 版本不一致。`unprojected_limit` 说明队列超过 10,000，查投影器是否停住（`background_failure` 的 `dashboard_projection`）。
   - `background_failure` 的 `dashboard_rollup`：预聚合重算失败，汇总仍正确但变慢。
7. **回滚**：代码回退到第二阶段之前的版本时，business-admin 的迁移版本检查会拒绝启动（`assertCaseSchema`，0042–0046 已登记）。数据库迁移不回退；按 `CASE_ARCHIVE_CUTOVER.md`「故障处理与回退门槛」的原则，先在当前版本修复。

实际文件另有「连接预算」「autovacuum」「核对记录（2026-12-23）」三节，以文件为准。

### C25. `entries.test.ts` 的根因与修复（需求 21）

复现（2026-12-22，本机，PG 18.3，在 `xyuno-backend/services/xinyuzhou-api` 下 `node --import tsx --test tests/split/entries.test.ts`）：

- **不带存档变量**：失败在 `tests/split/entries.test.ts:87`，`GET /admin/v1//providers/`（service-admin，两个斜杠）返回 404，响应体 `{"error":{"code":"not_found","message":"管理接口不存在。"}}`；同一测试第 86 行的 `GET /admin/v1/providers` 返回 200。
  - 根因：`ModelRegistryController.manage`（`src/api/inference/models.ts:12`）用 `new URL(path, 'http://localhost')` 解析去掉 `/admin/v1` 前缀后的路径。`//providers/` 以两个斜杠开头，被 URL 解析为协议相对地址：主机名是 `providers`，路径是 `/`，切分后 `parts` 为空，`ModelRegistry.manage` 返回 `管理接口不存在。`（`src/business/inference/models.ts:30`）。
  - 旧实现（`/Users/markqin/xb-project/xyuno/webapp2/backend/inference/models.mjs:122`）直接对路径 `path.split('/').filter(Boolean)`，`//providers/` 得到 `['providers']`，返回 200。`src/api/route-policy.ts:13-16` 的注释也要求保留冗余斜杠的别名。所以这是 TS 移植（`592dfc43`，2026-11-20）带来的回归，不是测试写错。
  - 修复：改为 `new URL('http://localhost' + path)`，路径中的 `//` 留在 `pathname` 里，再按原来的 `split('/').filter(Boolean)` 切分；查询串照旧从 `url.searchParams` 读。这只恢复旧行为。`technical-readonly.ts:33` 和 `router.ts:241` 都经过同一个方法，一并恢复。修复时同时检索 `new URL(path,` 一类相同写法，只记录、不顺带修改其他接口（`xyuno-backend/AGENTS.md`：疑似旧问题单独记录）。
- **带 `XYUNO_TEST_CASE_ARCHIVE=1`**（加 `XYUNO_CASE_TEST_LOOPBACK=1`）：失败为 `Client case archive peer does not match the migrated database setting`（`src/runtime/case-delivery.ts:24-26`）。
  - 根因：此模式下夹具以启用案卷归档的方式迁移数据库，并只给它自己创建的 Client 传案卷对端（`tests/helpers/endpoint-fixture.mjs:21-23`、`121`）。`entries.test.ts:55-56` 自己创建的两个 Client 没有传 `caseArchivePeer`，`ClientCaseDelivery.start` 按设计拒绝"库已启用归档、进程没有对端"的组合。这是测试环境配置问题，启动检查本身正确。
  - 修复：两个 Client 传入夹具返回的 `f.archivePeer`（`endpoint-fixture.mjs:181`），不带存档变量时它是 `undefined`，与现状相同。
- 设计阶段的验证：在临时副本中分别应用两处修改后，两种模式都通过。临时副本已删除。
- **实施结果**：两个根因都按上面的设计修复，测试第 87 行没有改。
  - 路径解析：`src/api/inference/models.ts:14` 改为 `new URL('http://localhost' + path)`，再对 `pathname` 做 `split('/').filter(Boolean)`（commit `d4d3b3cc`）；Property 20 属性测试 `f4618a93`。
  - 测试夹具：`entries.test.ts` 的两个 Client 传入 `f.archivePeer`（commit `3d7a204a`），`ClientCaseDelivery.start` 的启动检查未改。
  - 结果（整改方案 8.3 第 12 项）：不带存档变量通过；带 `XYUNO_SPLIT_ENDPOINTS=1 XYUNO_TEST_CASE_ARCHIVE=1 XYUNO_CASE_TEST_LOOPBACK=1` 通过；`case-archive`、`model-*` 通过；service-admin-server `bun run test` 为 103 通过 18 失败，与修复前相同（缺 Python 解释器、ffmpeg、docker 等环境）。
  - 其他接口里相同的 `new URL(path, base)` 写法只记录、不修改（`xyuno-backend/AGENTS.md`：疑似旧问题单独记录），清单归入整改方案 8.3 第 12 项。截至本次修改，该项只写了本接口的修复，还没有列出清单。

## Data Models

### security_audit_dashboard_index（0039）

```sql
CREATE TABLE business_archive.security_audit_dashboard_index (
  record_id text PRIMARY KEY REFERENCES business_archive.security_audit_records(id) ON DELETE CASCADE,
  revision bigint NOT NULL,
  projector_version int NOT NULL,
  request_time timestamptz NOT NULL,
  tenant_id text, account_id text,
  visible boolean NOT NULL, r4 boolean NOT NULL, risk_level text,
  source text NOT NULL, manual boolean NOT NULL, work boolean NOT NULL, status_detected boolean NOT NULL,
  stage text, modality text,
  model_id text, model_version text, policy_ref text, policy_version text,
  match_model_id text NOT NULL, match_model_version text NOT NULL, match_policy_ref text NOT NULL, match_policy_version text NOT NULL,
  service_code text NOT NULL,
  risk boolean NOT NULL, technical text NOT NULL,
  dims_present text[] NOT NULL, dims_risk text[] NOT NULL,
  labels text[] NOT NULL, categories text[] NOT NULL,
  dim_labels jsonb NOT NULL, dim_categories jsonb NOT NULL,
  invalid_scan_result boolean NOT NULL,
  linked boolean NOT NULL, card_context boolean NOT NULL, conversation boolean NOT NULL, with_content boolean NOT NULL
);
CREATE INDEX security_audit_dashboard_index_time ON business_archive.security_audit_dashboard_index
  (request_time DESC, record_id DESC) WHERE visible;
CREATE INDEX security_audit_dashboard_index_tenant ON business_archive.security_audit_dashboard_index
  (tenant_id, request_time DESC, record_id DESC) WHERE visible;
```

每行约 300–500 字节，约为审计记录的 1/5。

### security_audit_dashboard_queue 与触发器（0039）

```sql
CREATE TABLE business_archive.security_audit_dashboard_queue (
  record_id text PRIMARY KEY,
  enqueued_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX security_audit_dashboard_queue_order ON business_archive.security_audit_dashboard_queue (enqueued_at, record_id);
CREATE FUNCTION business_archive.enqueue_audit_dashboard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- revision covers every projection input once bump_audit_dashboard_revision is extended below.
  IF TG_OP = 'INSERT' OR NEW.dashboard_revision IS DISTINCT FROM OLD.dashboard_revision THEN
    INSERT INTO business_archive.security_audit_dashboard_queue(record_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER enqueue_audit_dashboard AFTER INSERT OR UPDATE ON business_archive.security_audit_records
  FOR EACH ROW EXECUTE FUNCTION business_archive.enqueue_audit_dashboard();
```

注意：现有 `bump_audit_dashboard_revision` 只在 `raw/labels/scan_result/risk_level` 变化时递增 revision，但 `reconciled_to`（决定 `visible`）、`tenant_id`、`account_id`、`card_id`、`conversation_id`、`content` 也是投影输入。0039 用 `CREATE OR REPLACE FUNCTION` 扩展该触发器，让这些列变化时也递增 revision。这样 revision 完整代表投影输入的版本，入队触发器和查询端只需比较 revision。旧的 `security_audit_dashboard_projection` 缓存会因此多失效几次，只影响速度，不影响正确性。

### security_audit_dashboard_state（0039）

```sql
CREATE TABLE business_archive.security_audit_dashboard_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  projector_version int NOT NULL DEFAULT 0,
  backfill_cursor text
);
INSERT INTO business_archive.security_audit_dashboard_state DEFAULT VALUES;
```

初始版本为 0，首次启动投影器会把全部历史记录入队回填。回填完成、版本置为 `PROJECTOR_VERSION` 之前，看板请求全部走旧路径（C4）。

### 不变的表

`security_audit_dashboard_projection`（旧缓存）在旧路径仍被使用，保持不变；全部切换完成并稳定后另行评估删除。

### 第二阶段：保留期设置（0042）

```sql
-- Retention periods changed by superadmins on the audit settings page; one row, revision CAS, one record per revision.
CREATE TABLE business_archive.security_audit_retention_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  audit_days integer CHECK (audit_days BETWEEN 1 AND 3650),
  moderation_request_days integer CHECK (moderation_request_days BETWEEN 1 AND 3650),
  revision integer NOT NULL DEFAULT 0,
  updated_by text,
  updated_at timestamptz,
  CHECK ((audit_days IS NULL) = (moderation_request_days IS NULL))
);
INSERT INTO business_archive.security_audit_retention_settings DEFAULT VALUES;
CREATE TABLE business_archive.security_audit_retention_revisions (
  revision integer PRIMARY KEY,
  audit_days integer NOT NULL,
  moderation_request_days integer NOT NULL,
  previous_audit_days integer,
  previous_moderation_request_days integer,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
```

两项天数为 `NULL` 表示尚未初始化（C15）。初始化写 revision 0 的记录，之后每次修改写新 revision 的记录。

### 第二阶段：`raw` 约束（0043）

见 C17：先统计违例，非 0 时 `RAISE EXCEPTION`；否则 `ADD CONSTRAINT security_audit_records_raw_object CHECK (jsonb_typeof(raw) = 'object')`。

### 第二阶段：回填水位（0044）

```sql
ALTER TABLE business_archive.security_audit_dashboard_state
  ADD COLUMN backfill_target integer NOT NULL DEFAULT 0,
  ADD COLUMN backfill_cursor_time timestamptz,
  ADD COLUMN backfill_cursor_id text,
  ADD COLUMN covered_from timestamptz,
  ADD CHECK ((backfill_cursor_time IS NULL) = (backfill_cursor_id IS NULL));
-- The id cursor of the first backfill is replaced by the (request_time, id) cursor.
UPDATE business_archive.security_audit_dashboard_state SET backfill_cursor = NULL;
```

`projector_version` 保持"已完成回填的版本"的含义；`backfill_target` 是正在回填的版本。

### 第二阶段：汇总预聚合（0045）

```sql
CREATE TABLE business_archive.security_audit_dashboard_rollup_hours (
  hour timestamptz PRIMARY KEY,
  rollup_version integer NOT NULL,
  projector_version integer NOT NULL,
  built_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE business_archive.security_audit_dashboard_rollup (
  hour timestamptz NOT NULL REFERENCES business_archive.security_audit_dashboard_rollup_hours(hour) ON DELETE CASCADE,
  level text NOT NULL CHECK (level IN ('tenant','all')),
  tenant_id text,                      -- level='all' 时为 NULL；level='tenant' 时为记录的 tenant_id（可能为 NULL）
  r4 boolean NOT NULL, source text NOT NULL,
  match_model_id text NOT NULL, match_model_version text NOT NULL,
  match_policy_ref text NOT NULL, match_policy_version text NOT NULL,
  segment text NOT NULL CHECK (segment IN ('input','output','unknown','work','manual')),
  stats jsonb NOT NULL                 -- {"all": {...}, "contentModeration": {...}, ...}，每个维度选择的部分统计
);
CREATE INDEX security_audit_dashboard_rollup_hour ON business_archive.security_audit_dashboard_rollup (level, hour);
CREATE INDEX security_audit_dashboard_rollup_tenant ON business_archive.security_audit_dashboard_rollup (tenant_id, hour) WHERE level = 'tenant';
CREATE TABLE business_archive.security_audit_dashboard_rollup_users (
  hour timestamptz NOT NULL REFERENCES business_archive.security_audit_dashboard_rollup_hours(hour) ON DELETE CASCADE,
  tenant_id text NOT NULL, account_id text NOT NULL,
  r4 boolean NOT NULL, source text NOT NULL,
  match_model_id text NOT NULL, match_model_version text NOT NULL,
  match_policy_ref text NOT NULL, match_policy_version text NOT NULL,
  views integer NOT NULL              -- 位 (维度选择序号 × 4 + 场景序号)：维度选择 0–5，场景 input/output/unknown/card
);
CREATE INDEX security_audit_dashboard_rollup_users_hour ON business_archive.security_audit_dashboard_rollup_users (hour);
CREATE INDEX security_audit_dashboard_rollup_users_tenant ON business_archive.security_audit_dashboard_rollup_users (tenant_id, hour);
CREATE TABLE business_archive.security_audit_dashboard_rollup_dirty (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  hour timestamptz NOT NULL
);
CREATE INDEX security_audit_dashboard_rollup_dirty_hour ON business_archive.security_audit_dashboard_rollup_dirty (hour);
-- Append-only: no row lock, so a rebuild never loses a mark made by a concurrent writer. Retention deletes are marked too.
CREATE FUNCTION business_archive.mark_dashboard_rollup_dirty() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('INSERT','UPDATE') THEN
    INSERT INTO business_archive.security_audit_dashboard_rollup_dirty(hour)
    SELECT DISTINCT date_trunc('hour', request_time, 'UTC') FROM changed;
  END IF;
  IF TG_OP IN ('UPDATE','DELETE') THEN
    INSERT INTO business_archive.security_audit_dashboard_rollup_dirty(hour)
    SELECT DISTINCT date_trunc('hour', request_time, 'UTC') FROM before;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER rollup_dirty_insert AFTER INSERT ON business_archive.security_audit_dashboard_index
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION business_archive.mark_dashboard_rollup_dirty();
CREATE TRIGGER rollup_dirty_update AFTER UPDATE ON business_archive.security_audit_dashboard_index
  REFERENCING OLD TABLE AS before NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION business_archive.mark_dashboard_rollup_dirty();
CREATE TRIGGER rollup_dirty_delete AFTER DELETE ON business_archive.security_audit_dashboard_index
  REFERENCING OLD TABLE AS before FOR EACH STATEMENT EXECUTE FUNCTION business_archive.mark_dashboard_rollup_dirty();
-- Hours that already have index rows start out dirty.
INSERT INTO business_archive.security_audit_dashboard_rollup_dirty(hour)
SELECT DISTINCT date_trunc('hour', request_time, 'UTC') FROM business_archive.security_audit_dashboard_index;
```

`stats` 中每个维度选择的部分统计：计数（total、risk、关联、卡片上下文、会话、有内容、无效扫描、技术状态三项、分类三项、作品检测三项）、维度计数 `{维度: [total, risk]}`、`services {name: [count, risk, first_time, first_id]}`、`risks {severity: [count, first_time, first_id]}`、`categories {id: {severity: [count, first_time, first_id]}}`、`labels {label: [count, first_time, first_id, ord]}`、`observed [min_time, min_id, max_time, max_id]`。与维度选择无关的计数只写在 `"all"` 下，读取规则见 C21 的视图映射。

### 第二阶段：autovacuum（0046）

见 C22，只有 `ALTER TABLE ... SET (autovacuum_vacuum_scale_factor = 0.01)`。

### 新增配置项汇总

| 变量 | 角色 | 取值 | 默认 |
| --- | --- | --- | --- |
| `BUSINESS_ADMIN_READ_TIMEOUT_MS` | business-admin | 1,000–60,000 | 8,000 |
| `BUSINESS_ADMIN_GUARDRAIL_POOL_MAX` | business-admin、moderation | 1–32 | 4 |
| `AUDIT_DASHBOARD_TOTAL_CAP` | business-admin | `0`（关闭）或 1,000–1,000,000 | 10,000 |
| `AUDIT_RETENTION_DAYS` | business-admin | 1–3,650；第二阶段起只作 Retention_Settings 首次初始化的默认值 | 180 |
| `MODERATION_REQUEST_RETENTION_DAYS` | business-admin | 1–3,650；第二阶段起只作 Retention_Settings 首次初始化的默认值 | 7 |
| `AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS` | business-admin | 5–3,600（第二阶段） | 60 |
| `AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX` | business-admin | 2,000–50,000，每次触发的投影条数上限（第二阶段） | 10,000 |
| `MODERATION_INTERNAL_PORT` / `_HOST` | moderation | 端口 / 地址 | 18091 / 127.0.0.1 |
| `MODERATION_SERVER_PORT` / `_HOST` | moderation（公共入口无业务路由） | 端口 / 地址 | 18092 / 沿用 `serviceConfig` 的 host |
| `INFERENCE_MODERATION_ORIGINS` | client | 逗号分隔的地址；两个及以上时必须同时设置 `INFERENCE_MODERATION_CONNECT_RETRY=1`（第二阶段） | 未设置 |
| `INFERENCE_MODERATION_CONNECT_RETRY` | client | `1` 开启 | 关闭 |
| `CASE_DELIVERY_BATCH` | 所有非 business-admin 进程校验，client 使用 | 1–100 | 32 |
| `CASE_DELIVERY_CONCURRENCY` | 所有非 business-admin 进程校验，client 使用 | 1–16 | 4 |
| `USER_SYNC_BATCH` | business-admin | 1–200 | 20 |
| `USER_SYNC_CONCURRENCY` | business-admin | 1–16 | 3 |
| `USER_SYNC_INTERVAL_MS` | business-admin | 1,000–60,000 | 5,000 |

第二阶段新增的代码常量（不是配置项）：`ROLLUP_VERSION = 1`；Rollup_Hour 结束后 2 分钟才构建；Rollup_Builder 每次触发 1 秒（空闲提速时 10 秒）的时间预算；Offline_Backfill 每 50,000 条输出一次进度。离线回填命令 `bun run audit-dashboard backfill|status` 只读取 `BUSINESS_ADMIN_DATABASE_URL`，没有其他参数。

## Error Handling

| 场景 | 处理 |
| --- | --- |
| 投影计算抛错 | 整批事务回滚，队列项保留，`backgroundFailure('dashboard_projection')` 记录；下次重试。不写默认值 |
| 未投影条数超过 10,000 | 本次查询整体使用旧路径，日志 `dashboard_index_fallback`，`reason:"unprojected_limit"` 和条数；结果正确但慢，可能触发 8 秒超时 |
| 投影状态版本不等于 `PROJECTOR_VERSION`（首次部署、版本升级回填中、代码回退） | 本次查询整体使用旧路径，日志 `dashboard_index_fallback`，`reason:"projector_version"` 和范围内的队列条数；回填完成前持续如此 |
| `raw` 为 JSON `null` 的记录进入投影批次 | 第一阶段：`projectAuditRecord` 抛错，整批回滚，同一批反复失败，投影停止推进。第二阶段：0043 的约束使这类记录无法写入（C17） |
| 管理端只读查询超时 | `57014` → `503 query_timeout`，前端显示提示并保留已加载数据 |
| Guardrail_Pool 取连接超时 | 沿用 `database_unavailable` 503；client 按现有逻辑拒绝该轮 |
| 检测记录卡住 | 30 秒后可原子重领；30 秒内重试仍返回 `pending` |
| client 连接被拒绝 | 开启重试时换地址重试一次；否则或再次失败时按现有逻辑拒绝 |
| 清理批次违反外键（`reconciled_to` 链深度 ≥ 2 且链尾受保护，`23503`） | 该批回滚，记录 `audit_retention_batch_failed`、首个 id 和错误码；本次运行结束，下次运行从该批最早记录之后继续（内存中的 `(request_time, id)` 游标），避免反复卡在同一批。游标在某次运行扫到末尾或进程重启时清空，被跳过的记录届时再试（`src/business/security-audit/retention.ts:21-26`、`77-85`） |
| 配置非法 | 启动时抛错退出，与 `BUSINESS_ADMIN_DB_POOL_MAX` 的做法一致 |
| 案卷补投单条失败 | 同组继续下一条，本批其余组照常；本次触发不再领取新批次，结束时抛 `AggregateError`，由 `ClientCaseDelivery` 记录日志 |
| 案卷补投超过 20 秒发送截止 | 不再开始发送，事件保持已领取状态，30 秒租约过期后重新领取；不调用 `block`/`acknowledge` |
| 指标合并写入键重复或语句失败 | 整批改走逐条写入，结果和错误与现状一致；语句失败时记录 `ingest_metrics_batch_fallback` 日志 |
| 用户同步超过 45 秒截止 | 停止取新账号，未读取账号等租约过期后重新领取 |
| 修改保留期的不是超级管理员 | `SecurityAudit.root()` 返回 403 `permission_denied`，不改数据 |
| 修改保留期时 `revision` 缺失或不是非负整数 | 400 `revision_required`，"缺少设置版本。"；在天数校验之前（C15） |
| 保留天数不是 1–3,650 的整数 | 400 `invalid_retention_days`，"保留天数须为 1 至 3650 的整数。"；前端提交前同样校验 |
| 保留期 revision 冲突 | 409 `revision_conflict`，"保留期设置已变更，请刷新后重试。"；前端禁用保存并提示刷新 |
| 保留期保存结果未知 | 前端提示待确认，用户核实时重新读取并比较，不自动重试 |
| 本地演练来源下修改保留期 | 沿用 409 `local_audit_read_only` |
| 保留期初始化或读取失败 | 惰性 promise 清空以便下次重试；清理任务本次运行失败，由 `backgroundFailure('audit_retention')` 记录，不写 `audit_retention` 运行日志，不用默认值继续删除 |
| 环境变量与持久化的保留期不同 | 以持久化值为准，输出一次 `audit_retention_env_ignored` |
| 0043 迁移发现 `raw` 不是对象的存量记录 | `RAISE EXCEPTION`（`check_violation`），提示条数和最多 5 个 id；整批迁移回滚，不改数据、不登记版本 |
| 写入不是对象的 `raw` | 数据库拒绝（`23514`），按现有 `databaseError` 映射返回 |
| 离线回填时迁移版本不符，或 state 版本高于代码 | 输出 `audit_dashboard_maintenance_failed`，退出码 1，不写入 |
| 离线回填被中断 | 当前存储调用结束后退出（退出码 130），输出 `audit_dashboard_backfill_interrupted`，含游标和水位；重跑续跑 |
| 离线回填中数据库或投影失败 | 已提交的页和批次保留，输出 `audit_dashboard_maintenance_failed`，退出码 1；重跑续跑 |
| 回填期间请求周期起点不晚于覆盖水位 | 整个请求走旧路径，`dashboard_index_fallback` 的 `reason:"projector_version"` |
| 预聚合重算失败 | `backgroundFailure('dashboard_rollup')`，该小时的日志保留，查询把它当作 Live_Hour，结果正确但变慢 |
| 预聚合语句执行超过只读查询超时 | 与第一阶段相同，`57014` → `503 query_timeout` |
| 多个护栏地址未开重试 | 非 business-admin 进程启动报错退出（C23） |

## Testing Strategy

### 测试框架

- 后端沿用 `node:test` 和 `tsx`，集成测试使用 `tests/helpers/case-split-postgres.ts` 的临时 PostgreSQL（`XYUNO_CASE_TEST_LOOPBACK=1`）。
- 属性测试使用 **fast-check**，作为 xinyuzhou-api 的 devDependency 新增（按锁文件管理，只影响测试）。每个属性至少运行 100 次（`numRuns: 100`）。
- 数据库相关属性：每个属性共用一个临时库，每次运行前 `TRUNCATE` 相关表，生成数据规模控制在 200 行以内，保证 100 次运行在分钟级完成。
- 前端沿用 vitest 和 Testing Library。

### 生成器

`tests/split/generators/audit-records.ts`：生成 `security_audit_records` 行，覆盖：

- `raw.source`：`realtime_guardrail`、`frozen_work_moderation`、`frozen_work_coverage`、`case_moderation_routing`、云端同步、缺失。
- `service_code`：输入类、输出类、`card_publication_review`、未知。
- `risk_level`：`R0`–`R4`、`high/medium/low/none`、`S0`–`S4`、`null`。
- `scan_result`：新版 `Detail[]`、旧版 `Result+RiskLevel`、`Attack/Sensitive/MaliciousUrl` 字段、`Data` 包裹、非法 JSON、非对象、`null`。
- `labels`：逗号分隔、JSON 字符串数组、JSON 对象数组（含各种 level 键名）、非法 JSON、`null`。
- `raw` 中 `model_id` 等键取字符串、数字、布尔、对象、缺失。
- `reconciled_to`、`excluded_test_data`、租户、账号、卡片、会话、内容的各种组合。
- 投影状态：已投影、未投影、revision 过期、版本过期。

筛选生成器覆盖 `dimension`、`scenario`、`metric`、`risk_category`、`audit_source`、四个 match 字段、租户、分页参数和权限范围。

### 其他测试

| 类型 | 内容 | 对应需求 |
| --- | --- | --- |
| 集成 | 投影器：插入后一次触发内完成投影；版本递增后全部重算；计算期间更新记录时该行不写入；限速 2,000 条/次 | 1.3–1.6 |
| 边界 | 导出 4,999 / 5,000 / 5,001 条；总数上限 9,999 / 10,000 / 10,001 条 | 1.9、1.10 |
| 示例 | 前端"10,000+"显示、`has_next` 控制下一页、`query_timeout` 文案和保留数据 | 1.12、3.5 |
| 回归 | 现有 `security-audit-dashboard-drill`、`-labels`、`risk-moderation-http`、`frozen-work-audit-reconciliation`、`audit-metrics`、`inference-moderation` 测试全部通过；其中 R4 相关断言按需求 8 更新 | 1.8、1.14、8 |
| 冒烟 | 迁移后三个索引存在；`tests/index-audit.local.ts` 不再列出 `reconciled_to` | 2 |
| 集成 | 100 万条数据上 30 天明细在 8 秒时返回 `query_timeout`；护栏检测事务没有设置超时 | 3.1–3.3 |
| 示例 | 配置校验：读取超时、护栏池、总数上限、保留期的合法和非法值 | 3.1、4.2、7.9 |
| 负载 | `tests/bench-guardrail.local.ts`：50 万条历史、每秒 35 轮、4 人查明细，失败 0，生成前检测 p95 ≤ 350 ms | 4.5 |
| 集成 | moderation 角色只挂 4 个护栏路由、没有定时器；两个实例并发同一 `operation_id` 只调用一次检测器 | 5.1–5.4 |
| 示例 | client 重试：`ECONNREFUSED` 重试且换地址；`ECONNRESET`、超时、500 不重试 | 5.5–5.7 |
| 集成 | 两个请求同时重领同一条卡住记录，检测器只调用一次；已有审计记录保留 | 6.4、6.5 |
| 示例 | 清理批次大小和暂停（注入时钟）；非清理删除仍扣减小时汇总；日志字段 | 7.5、7.8、7.10 |
| 负载 | 1,000 万条数据上清理 1 天记录的耗时，以及清理期间护栏检测 p95 | 7（容量验证） |
| 示例 | 案卷补投配置边界 0 / 1 / 100 / 101、非整数；70 条待发时一次触发领取 3 批；某批有失败时不再领取；注入时钟验证 10 秒和 20 秒截止 | 9.1–9.3、9.8–9.10 |
| 集成 | 真实 outbox 上补投：租约校验、阻塞、2 秒定时器防重入；现有 `case-delivery`、`case-archive` 测试通过 | 9.11、9.12 |
| 示例 | 合并写入的语句数（插桩 `Database`）：一批 500 条只有 1 条写入和至多 1 条查询 | 10.1 |
| 边界 | 注入抛错的 `applyMany` 时整批退回逐条写入，提交行和抛出错误与逐条参照一致 | 10.5 |
| 回归 | 现有 ingest-metrics、user-summaries、user-sync 测试通过 | 10.6、10.8、11.6 |
| 基准 | `tests/bench-ingest.local.ts`：500 条指标、摘要、统计各一批的耗时和语句数 | 10.7 |
| 示例 | 用户同步配置边界；定时器使用配置的间隔；注入时钟验证 45 秒截止 | 11.1–11.5 |

**实测结果**（`docs/CAPACITY_REMEDIATION_PLAN_20261221.md` 4.6、4.7 节，`U` 改为读队列之后的复测）：100 万条、30 天，明细 12–35 ms（旧实现 9.4–19.8 s），汇总 2.4–3.2 s（旧实现 9.5–9.8 s）；护栏基准中 4 个重读者与护栏同进程，12 个配置失败轮次全部为 0，11 个配置生成前检测 p95 为 307–330 ms，1 个配置为 487 ms（原因未定位）。汇总聚合仍是后续优化点：不限上限的计数要顺序读全部审计记录以核对 revision，可选的覆盖索引 `security_audit_records (id) INCLUDE (dashboard_revision)` 需要新迁移（编号已不能用 0041，0041 已用于 `risk_reviews_audit_record`）并增加写入时的索引维护，待评估。

其余实测（整改方案 4.8、4.9 节）：案卷补投 32/4 在 Business 单条 20 ms 时约 155 条/秒，600 条积压 3.8–4.4 s 追平；指标 500 条一批 1 条语句（同版本重复批次 2 条）；清理在 1,000 万行上改写 DELETE 后每批 0.33–0.47 s，清理期间护栏生成前检测 p95 ≤ 335 ms，失败 0。

### 第二阶段测试

框架与第一阶段相同（node:test、fast-check `numRuns: 100`、临时 PostgreSQL、vitest）。等价性属性（Property 14、15、16、17）都是必做项。

生成器扩展（`tests/split/generators/audit-records.ts`）：

- 时间分布：记录落在多个 Rollup_Hour，包括同一时刻多条记录、整点边界前后 1 ms、北京日历日边界（UTC 16:00）。
- 操作序列：插入、更新（改 `raw`、`labels`、`reconciled_to`、关联字段）、清理删除（在 `xyuno.retention='on'` 下）、投影批次、Rollup_Builder 运行，以任意顺序交错。
- 预聚合状态：已构建、已构建后变脏、未构建、版本过期、含待投影队列中的记录。
- 回填中断点：在第 k 页之后中断，k 随机。
- 标签和服务：包含 `localeCompare` 为 0 的不同字符串（例如 Unicode 组合字符与预组合字符），用来覆盖并列排序。

| 类型 | 内容 | 对应需求 |
| --- | --- | --- |
| 集成 | 保留期：首次初始化用环境变量；已初始化后改环境变量不生效并输出 `audit_retention_env_ignored`；GET 返回 `retention` | 12.1–12.5 |
| 属性 | Property 11、12 | 12.6–12.9、12.17、12.19 |
| 集成 | 本地演练模式下 PATCH 返回 409；保存后不触发清理，下一次运行用新值 | 12.10、12.18 |
| 示例（vitest） | 保留期 Dialog：改小时出现确认步骤和文案，「返回修改」保留输入；改大直接提交；未修改直接关闭；有修改关闭时提示；改回初始值不提示；提交中和结果未确认时不可关闭；结果未知时核实；409 文案；双列布局类名；键盘 Tab/Enter/Esc；重新打开后按最新数据初始化 | 12.11–12.16 |
| 迁移 | 0043：有违例时报错、提示条数和 id、迁移版本未登记、数据未变；无违例时约束存在；违例写入被拒 | 13.1–13.4、13.6 |
| 回归 | 五条写入路径的现有测试在约束生效后通过；`dashboard-projector.integration.test.ts` 改为在批次读取结果里注入 `raw` 为 `null` 的坏输入（C17） | 13.5 |
| 属性 | Property 13 | 13.2–13.4 |
| 集成 | 时间降序回填：游标与水位逐页推进；版本递增时重置；队列 ≥ 5,000 时不入队；最后一页置位 | 15.1–15.3、15.7、15.8 |
| 属性 | Property 16 | 15.4–15.6 |
| 集成 | 离线回填：校验失败退出不写入；SIGINT 后退出码 130 并续跑；与在线投影器并行；进度日志字段 | 14.1、14.5–14.8、14.10 |
| 属性 | Property 17 | 14.2–14.4、14.9 |
| 示例 | 空闲提速：注入时钟和假存储，验证每次触发的上限、请求到来后停止、启动时刻视为最近请求；配置边界 | 16.1–16.8 |
| 属性 | Property 18 | 16.2–16.4 |
| 负载 | `tests/bench-guardrail.local.ts` 在投影器空闲提速（`AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX=10000`、队列持续有回填）下复测，目标同第一阶段：失败 0、生成前检测 p95 ≤ 350 ms | 16 |
| 属性 | Property 14、15 | 17.1–17.8 |
| 集成 | 清理在 `xyuno.retention='on'` 下删除记录后，相关小时出现在变更日志中；外键级联删除触发语句级触发器 | 17.5、17.6 |
| 示例 | Rollup_Builder 的时间预算和从新到旧顺序；失败时 `backgroundFailure('dashboard_rollup')` 且查询仍正确 | 17.9、17.10 |
| 基准 | `tests/bench-audit-records.local.ts` 增加预聚合：100 万、1,000 万条，30 天全部场景和卡片场景汇总耗时（全部小时已构建）、重算一个小时的耗时、预聚合与用户表的行数和大小 | 17.11 |
| 迁移 | 0046 后 `pg_class.reloptions` 含 `autovacuum_vacuum_scale_factor=0.01` 的表恰为需求 18.1 列出的表 | 18 |
| 属性 | Property 19 | 19 |
| 文档检查 | 部署说明覆盖需求 20 列出的各项；配置表与 `config.ts` 一致 | 20 |
| 属性 | Property 20 | 21.1、21.2、21.5 |
| 回归 | `entries.test.ts` 在两种模式下通过；`case-archive`、`model-*` 与 service-admin 现有测试通过 | 21.3–21.5 |

**第二阶段实测**（整改方案 4.10–4.13 节）：0043 在 1,000 万行上增加停机约 10–20 s（C17）；预聚合基准 30 天全部场景汇总 100 万条 698 ms、1,000 万条 7,385 ms，17.11 未达标，原因是 Live_Hour 查询读整张表（C21，修复进行中）；离线回填投影 12.8–27.5k 条/秒，续跑和并行结果一致，1,000 万条含扫描受游标写法所限没有跑完（C18、C19）；空闲提速下护栏基准达标（C20）。

## Correctness Properties

### Property 1: 投影与旧判断函数一致

对任意生成的审计记录 `r`，`projectAuditRecord(r)` 的每一列都等于用旧路径函数（`dashboardSource`、`dashboardStage`、`auditRequestStage`、`dashboardRisk`、`dashboardTechnicalState`、`auditResultEvidence`、`dashboardLabels`、`dashboardCategories`、`String(raw[k] ?? '')`）直接计算出的值。

**Validates: Requirements 1.1, 1.2**

### Property 2: 看板结果与参照模型一致

对任意生成的数据集（任意比例的已投影、未投影、revision 过期、版本过期记录）、任意筛选参数和任意权限范围，新实现的 `dashboard()` 和 `dashboardRecords()`（总数上限关闭）返回的结构，与参照模型 `legacyDashboard()`、`legacyDashboardRecords()`（已加入需求 8 的 R4 条件）逐字段相等；并且 `unprojected_count` 等于周期和权限范围内未投影记录的条数。

**Validates: Requirements 1.7, 1.8, 1.13**

### Property 3: 分页完整且不重复

对任意数据集、筛选参数和页大小（总数上限开启），从第 1 页开始依次请求，直到 `has_next=false`，拼接得到的 id 序列与参照模型的完整筛选结果（按 `request_time DESC, id DESC`）完全相同，没有重复和遗漏；且每页的 `has_next` 等于"该页之后是否还有记录"。

**Validates: Requirements 1.11**

### Property 4: R4 可见性

对任意数据集和筛选参数：当请求者不在 Risk_Profile_Scope 内时，汇总的各项计数都等于在去掉全部 R4 记录的数据集上计算的结果，明细和导出中不出现任何 R4 记录的 id；当请求者在范围内时，明细和导出包含全部满足筛选的 R4 记录。

**Validates: Requirements 8.1, 8.2, 8.3**

### Property 5: 汇总与明细一致

对任意数据集、筛选参数和权限范围（`scenario≠card` 时含风险），`dashboard().total` 等于 `metric=total` 的 `dashboardRecords().total`，`dashboard().risk_count` 等于 `metric=risk` 的 `dashboardRecords().total`；对每个风险分类 `c`，`dashboard().risk_categories[c].count` 等于带 `risk_category=c` 的明细总数。

**Validates: Requirements 8.4, 8.5**

### Property 6: 卡住检测的领取判定

对任意生成的检测记录状态（是否存在、是否完成、距创建的秒数 `a`），一次 `claim` 是否调用检测器，当且仅当"记录不存在"或"记录未完成且 `a ≥ 30`"；调用后记录的 `created_at` 被刷新，紧接着的第二次 `claim` 不调用检测器。

**Validates: Requirements 6.1, 6.2, 6.3**

### Property 7: 清理只删过期且未被引用的记录，并级联子表

对任意生成的数据集（审计记录的时间、风险复核及其状态、告警及其状态、`reconciled_to` 引用、去重记录的时间），清理运行完成后：剩余审计记录集合恰好等于"未过期的记录"并上"已过期但被未结风险复核、未关闭告警引用，或被未过期记录、自身有未结复核或未关闭告警的记录以 `reconciled_to` 引用的记录"（`reconciled_to` 链深度 ≥ 2 的数据除外，见 C11）；剩余去重和绑定记录恰好是未过期的；指标事实、看板投影、看板索引、迟到关联中不存在指向已删除记录的行。

**Validates: Requirements 7.2, 7.3, 7.4, 7.6**

### Property 8: 清理不改变小时汇总

对任意生成的数据集，清理运行前后 `moderation_metric_hourly` 的全部行完全相同。

**Validates: Requirements 7.7**

### Property 9: 案卷补投的调度顺序

对任意生成的一批已领取事件（任意 Case_Key 分布、任意 `version`、每条事件任意的发送耗时和结果：成功、普通失败、案卷冲突）和任意并发数 `c`（1–16），在时钟不触发截止的条件下运行一次批处理后：每个 Case_Key 的发送记录按 `version` 升序且时间上互不重叠；任意时刻进行中的发送不超过 `c` 条；当 `c ≥ 2` 且存在至少两个 Case_Key 时出现不同 Case_Key 的重叠发送；每条事件恰好发送一次；成功的事件恰好调用一次 `acknowledge`，冲突的事件恰好调用一次 `block`，其余失败事件两者都不调用；抛出的 `AggregateError` 恰好包含全部失败。

**Validates: Requirements 9.4, 9.5, 9.6, 9.7**

### Property 10: 指标合并写入与逐条写入等价

对任意生成的 `metric_values` 初始状态和任意一批指标输入（含校验失败的条目、与已有行同键的值、revision 更高/相等/更低、批内重复键），在两个相同初始状态的库上分别运行新的 `receive` 和逐条参照实现后，两者返回的结果数组完全相同，两个库的 `metric_values`（不含 `received_at`）完全相同。

**Validates: Requirements 10.2, 10.3, 10.4**

### Property 11: 保留期设置的权限与并发

对任意生成的修改请求序列（请求者角色、携带的 revision、两项天数，天数取 0、1、3,650、3,651、非整数和随机合法值），按顺序执行后：只有请求者为 Superadmin、revision 等于当时的 revision、两项都是 1–3,650 整数的请求成功；每次成功使 revision 恰好加 1，并恰好新增一条修改记录，其操作者、修改前后的天数与请求一致；失败的请求返回对应错误码（403、400、409），Retention_Settings 和修改记录都不变。对任意两个携带相同 revision 的并发请求，恰好一个成功。

**Validates: Requirements 12.6, 12.7, 12.8, 12.9**

### Property 12: 清理按运行开始时读到的设置执行

对任意生成的设置修改与清理运行的交错序列，每次清理运行删除的记录恰好是"按该次运行开始时读到的两项天数计算截止时间"应删除的记录；运行进行中发生的修改不影响本次运行；审计记录保留天数变化后的第一次运行不使用旧的失败批次游标。

**Validates: Requirements 12.17, 12.19**

### Property 13: `raw` 约束迁移只在无违例时生效

对任意生成的存量数据集（`raw` 为对象、数组、字符串、数字、布尔或 JSON `null` 的任意组合），运行 0043 迁移：存在 k > 0 条违例时迁移失败，错误信息包含 k 和最多 5 个违例 id，`business_archive.migrations` 不含 0043，表数据与迁移前完全相同；k = 0 时迁移成功且约束存在，此后写入任一非对象 `raw` 都被拒绝。

**Validates: Requirements 13.1, 13.2, 13.3, 13.4, 13.6**

### Property 14: 预聚合汇总与旧路径等价

对任意生成的数据集和操作序列（插入、更新、`xyuno.retention='on'` 下的清理删除、投影批次、Rollup_Builder 运行任意交错，使各小时处于已构建、已构建后变脏、未构建、版本过期、含队列记录等任意状态），以及任意 `dimension`、`scenario`、筛选参数和权限范围，`dashboard()` 的结果与 `legacyDashboard()` 逐字段相等，比较方式为 `JSON.stringify` 相等（因此包含对象键顺序、`top_labels`/`by_service`/`by_risk` 的并列顺序、`risk_categories[].by_risk` 的键顺序、`unique_user_count`、`observed_start`/`observed_end` 和每日趋势）。

**Validates: Requirements 17.3, 17.4, 17.7**

### Property 15: 预聚合不变量

对任意上述操作序列，在任意时刻取一个快照：每个已构建、版本为当前版本、快照中没有变更日志行、也没有待投影队列项的 Rollup_Hour，其 Dashboard_Rollup 行和用户行与"在同一快照中删除该小时预聚合后立即重算"得到的结果完全相同。

**Validates: Requirements 17.1, 17.2, 17.5, 17.6, 17.8**

### Property 16: 水位分段查询与旧路径等价

对任意生成的数据集、任意 Projector_Version 升级时机和任意回填进度（第 k 页之后停住，期间穿插插入、更新和投影批次），对任意周期、筛选参数和权限范围：周期起点晚于 Coverage_Watermark 时，`dashboard()`、`dashboardRecords()` 和导出走新路径，结果与旧路径逐字段相等；周期起点不晚于 Coverage_Watermark 或没有水位时，请求走旧路径并记录 `reason:"projector_version"`。并且在任意时刻，`request_time` 晚于 Coverage_Watermark、没有当前投影的记录都在待投影队列中。

**Validates: Requirements 15.2, 15.4, 15.5, 15.6**

### Property 17: 离线回填可断点续跑，结果与在线投影相同

对任意生成的数据集和任意中断点序列（在第 k₁、k₂、… 页之后中断并重新运行），离线回填最终完成后，`security_audit_dashboard_index` 的全部行、state（已完成版本、游标、水位）、待投影队列（为空）、Dashboard_Rollup 的全部行和用户行，与在相同初始库上只运行在线投影器（按 1 秒触发、2,000 条上限）直到完成、再运行 Rollup_Builder 直到没有候选时的结果完全相同；离线回填与在线投影器并行运行时结果也相同。

**Validates: Requirements 14.2, 14.3, 14.4, 14.7, 14.9**

### Property 18: 空闲提速的处理上限

对任意生成的看板请求时间线（开始、结束时刻，可重叠）和投影器触发时刻，每次触发处理的记录数：触发开始时有进行中的请求或最近一次请求结束不超过 `AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS` 时不超过 2,000；否则不超过 `AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX`；空闲触发中出现请求后，最多再完成当前一批（1,000 条）即停止。回填只在入队前队列深度小于 5,000 时入队，每次最多 5,000 条；触发内除第一次以外的回填之后，队列长度不超过 5,000 加上本次触发内的实时写入（第一次回填之后最坏为 9,999 加实时写入，见 C20）。

**Validates: Requirements 16.2, 16.3, 16.4, 16.7**

### Property 19: 护栏地址配置校验

对任意生成的 `INFERENCE_MODERATION_ORIGINS`（0 到 4 个地址，合法或非法格式，可重复）和 `INFERENCE_MODERATION_CONNECT_RETRY`（未设置、空串、`0`、`1`、其他值），`moderationConnectConfig` 抛错当且仅当：现有格式规则不满足，或地址数 ≥ 2 且重试开关不是 `1`；不抛错时返回值与修改前的实现相同。

**Validates: Requirements 19.1, 19.2, 19.3**

### Property 20: 管理路径的冗余斜杠

对任意由 `providers`、`models`、`procurement`、`supplier-costs` 和任意标识组成的管理路径，在任意位置插入任意个多余的 `/`（包括开头的 `//`）并附加任意查询串，`ModelRegistryController.manage` 得到的路径段与旧实现 `path.split('/').filter(Boolean)` 相同，查询参数与 `new URL` 对原路径解析的结果相同。

**Validates: Requirements 21.1, 21.2, 21.5**

## 待决策事项

第一阶段列出的事项，第二阶段（2026-12-22）已有结论的在"结论"列注明并给出落实位置。

| # | 事项 | 现状 | 可选做法 | 位置 | 结论 |
| --- | --- | --- | --- | --- | --- |
| P1 | `raw` 为 JSON `null` 的审计记录让投影停止推进 | `projectAuditRecord` 抛错，整批 1,000 条反复回滚；队列超过 10,000 后看板整体退回旧路径 | 写入端排除 `raw` 为 `null` 的记录；或在 `security_audit_records` 上加 `CHECK (jsonb_typeof(raw) = 'object')`（需新迁移，先核对存量数据） | C3 | 已决定：加约束。0043 先查存量，有违例报错终止、不改数据；五条写入路径已核对只写对象（需求 13，C17） |
| P2 | 清理单条语句可能略多于 5,000 行 | `LIMIT 5000` 只限选中记录，一并删除的引用者不计入，与需求 7.5 有偏差 | 接受偏差并修改需求 7.5 的表述；或把引用者计入批次上限 | C11 | 已决定：改需求原文。需求 7.5 改为"每批选出最多 5,000 条审计记录（一并删除的对账引用者不计入）"，代码不变 |
| P3 | 回填期间看板走旧路径 | 首次部署和每次 `PROJECTOR_VERSION` 升级都要回填，100 万条约 8–9 分钟（估算），期间大范围查询可能超时 | 在低峰期安排回填窗口，上线说明里写明 | C4、C3 | 已决定：三项都做。离线回填命令（需求 14，C19）、从新到旧回填加覆盖水位（需求 15，C18）、看板空闲时提速（需求 16，C20） |
| P4 | 汇总聚合耗时 | 100 万条 2.4–3.2 s，未达 1.4 节的预期 | 评估覆盖索引 `(id) INCLUDE (dashboard_revision)`（新迁移，编号顺延到 0042 或之后，增加写入成本）或其他聚合优化 | C4、Testing Strategy | 已决定：小时预聚合（需求 17，C21）。不做覆盖索引 |
| P5 | 护栏同进程验收余量 | 12 个配置中 11 个 p95 为 307–330 ms，余量 20–45 ms；1 个为 487 ms，原因未定位；失败全部为 0 | 在更安静的机器或线上同等配置复测；或采用 C8 独立护栏角色（代码已就绪，启用多实例需单独批准） | C7、C8 | 已决定：独立护栏角色暂不启用；启用与回滚方式写入部署说明（需求 20，C24）。487 ms 的原因仍未定位。空闲提速下复测已完成（整改方案 4.13 节）：6 次运行失败 0，p95 307–321 ms（C20） |
| P6 | D1–D7 默认值 | 全部按「待确认的数值」实现为配置项或常量；D4 的 180 天需合规确认 | 逐项确认；改值只改默认值或部署配置 | Overview | 部分决定：D4 的两个保留天数改为接入设置页面可配置（需求 12，C15），默认值不变，180 天仍需合规确认；D6 的独立角色确认不启用；其余数值未变更 |
| P7 | `reconciled_to` 链深度 ≥ 2 的清理批次 | 链尾受保护时整批外键失败（`23503`），按失败批次策略跳过，被跳过记录在游标清空后再试；正常对账只产生一层引用；容量测试未覆盖 | 接受现状并监控 `audit_retention_batch_failed`；或在选批条件里排除这类链 | C11 | 已决定：接受并监控。部署说明写明日志字段和处理方式（C24） |
| P8 | autovacuum 参数 | 默认 `scale_factor 0.2`，1,000 万行要攒约 200 万死元组（约 37 天清理量）才触发；未实测 | 对 `security_audit_records`、`security_audit_dashboard_index`、`moderation_metric_facts` 设较小的 `autovacuum_vacuum_scale_factor`（例如 0.01），由运维按生产配置确定 | C11 | 已决定：0.01。0046 对按代码核对的 11 张表设置（需求 18，C22） |
| P9 | moderation 角色公共端口 | 默认 18092 由实现选定（`server.ts:179`），设计只规定了内部监听 18091 | 确认 18092 不与现有部署冲突，或改为其他默认值 | C8 | 已决定：保留 18091/18092，写入部署说明（C24） |
| P10 | `INFERENCE_MODERATION_ORIGINS` 设置但未开重试 | 所有请求发往 `origins[0]`，其余地址不使用 | 接受（多地址只服务于重试），在部署说明中写明；或要求两项同时设置 | C9 | 已决定：两个及以上地址未开重试时启动报错（需求 19，C23） |
| P11 | 本地演练库与清理 | 设置 `SECURITY_AUDIT_LOCAL_DATABASE_URL` 时不创建清理任务（`business-admin.ts:318`），该进程的主库也不清理 | 确认演练环境不需要清理主库 | C11 | 已决定：维持现状 |
| P12 | `tests/split/entries.test.ts` 既有失败 | spec 开始前已失败；带存档变量时报 `Client case archive peer does not match the migrated database setting`，不带时第 87 行 404 | 另行排查 | — | 已排查：不带存档变量是管理模型接口把 `//providers/` 解析成主机名（TS 移植回归，修代码恢复旧行为）；带存档变量是测试没给 Client 传案卷对端（修测试）。见需求 21、C25 |

第二阶段新出现的事项，按实测（2026-12-23，整改方案 4.10–4.13 节）给出结论：

| # | 事项 | 现状 | 可选做法 | 位置 | 结论 |
| --- | --- | --- | --- | --- | --- |
| P13 | 0043 延长部署停机 | 预检查和加约束各扫描一次审计表，加约束时持有 `ACCESS EXCLUSIVE`。1,000 万行实测：预检查 3.6–14.2 s，加约束 3.8 s，加约束期间写入全部阻塞（4.10 节） | 接受（部署时 business-admin 本来就已停止）；或拆成"加 `NOT VALID` 约束"和"单独执行 `VALIDATE CONSTRAINT`"两步，后者需要迁移器支持不在同一事务里执行（现有迁移器整批一个事务） | C17 | 接受，增加停机约 10–20 s。停机期间没有写入方，不拆成两步，不改迁移器 |
| P14 | 汇总去重用户的代价随用户活跃度增长 | 用户出现表按"用户 × 活跃小时 × 单元"存储。实测 `rollup_users` 100 万条 899,520 行、1,000 万条 1,619,742 行，随每小时不同用户数增长；预聚合读取（含用户行）62–153 ms（4.11 节） | 实测后若达不到需求 17.11，再评估按天合并已结束的小时 | C21 | 不按天合并。去重用户不是 17.11 未达标的原因，瓶颈在 Live_Hour 查询（C21 新写法）。账号数远大于 500 时的增长未测，届时再评估 |
| P15 | 预聚合的存储量 | 实测预聚合与用户出现表合计 100 万条 98.6 MB、1,000 万条 163.1 MB，是投影表的 3.8%；`stats` 每行平均约 640 字节（4.11 节） | 实测后若过大，只为最近 N 天维护预聚合，更早的小时按 Live_Hour 现算 | C21 | 接受，不限制天数。队列表空表时索引仍占 881.5 MB（1,000 万条入队出队后），另行观察 autovacuum 的效果（C22） |
| P16 | 离线回填的运行时机 | 部署脚本把迁移和启动连在一起，"启动前运行"需要手动执行迁移。实测 1,000 万条不含扫描全程 992 s（投影 541.7 s、预聚合 450.3 s），100 万条含扫描约 150 s；1,000 万条含扫描在游标修复前跑不完（4.12 节） | 部署说明给出两种做法（C19）；或给部署脚本加一个"迁移后暂停"的选项（改部署脚本，另行决定） | C19、C24 | 维持部署说明的两种做法，不改部署脚本。1,000 万条规模的停机窗口内运行约需 17 分钟加扫描，扫描耗时待 C18 游标修复后重测；不想延长停机时启动后运行，回填期间按覆盖水位分段 |
