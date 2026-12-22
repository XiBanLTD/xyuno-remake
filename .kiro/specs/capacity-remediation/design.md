# Design Document

## Overview

本设计对应 `requirements.md` 的 11 条需求，全部改动在 v1 业务后端 `xyuno-backend/services/xinyuzhou-api`（下文简写路径，均相对该目录）和运营管理前端 `xyuno-business-admin/src`。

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

### 待确认的数值（来自 requirements.md 的 D1–D7）

管理端读取超时 8 秒；护栏池 4 个连接；R4 以明细为准；去重表保留 7 天、审计记录保留 180 天；明细总数上限 10,000；独立护栏角色和 client 重试默认关闭；案卷补投每批 32 条、4 路并发；用户同步保持 20 个、3 路、5 秒。这些都是配置项或常量，确认后只改数值。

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
  1. **回填**（每次触发都调用，版本已是当前时立即返回）：读 `security_audit_dashboard_state.projector_version`。小于 `PROJECTOR_VERSION` 时，在一个事务里锁住状态行，按 `id` 游标读一页（每页 5,000 条，`PROJECTOR_BACKFILL_CHUNK`），把其中"index 行缺失、版本落后或 revision 不等于 `dashboard_revision`"的记录入队；扫描不足一页时把状态置为当前版本并清空 `backfill_cursor`，否则只推进游标（`dashboard-index-store.ts:27-57`）。**队列深度达到一页（5,000）时本次不入队**，等投影器把队列消化下去，避免回填在队列里堆积百万条（`dashboard-index-store.ts:35-38`）。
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
- 已知限制：`raw` 为 JSON `null` 时 `projectAuditRecord` 访问 `row.raw.source` 抛 `TypeError`（`dashboard-index.ts:31-32`、`49`）。按第 4 步，整批 1,000 条回滚且队列项保留，下一轮按同样顺序领到同一批，再次失败，投影从此不再推进；队列增长到 10,000 条以上后看板整体退回旧路径。写入端目前没有阻止 `raw` 为 `null` 的约束。处理方式待决策（见「待决策事项」）。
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
- 实现（`src/runtime/inference-moderation.ts:19-37`、`89`、`178-184`）：第一次总是发往 `origins[0]`，重试发往 `origins[1]`，没有第二个地址时仍用 `origins[0]`。只设置 `INFERENCE_MODERATION_ORIGINS`、不开重试时，所有请求都发往 `origins[0]`，其余地址不会被使用，也没有轮转或负载分担。这一行为是否符合部署预期见「待决策事项」。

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
- 配置：`AUDIT_RETENTION_DAYS`（默认 180）、`MODERATION_REQUEST_RETENTION_DAYS`（默认 7），1–3,650 的整数，非法启动报错（需求 7.9，`src/runtime/config.ts:61-64`）。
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
     - `LIMIT 5000` 只限制选中的记录，一并删除的引用者不计入，单条 DELETE 可能略多于 5,000 行。这与需求 7.5"每批最多删除 5,000 行"有偏差，处理方式待决策（见「待决策事项」）。
     - 已知限制：`reconciled_to` 链深度 ≥ 2（C → B → A）且链尾 C 受保护（未过期或有未结复核）时，A 被选中、B 作为引用者一并删除，而 C 仍指向 B，整条语句因外键失败（`23503`）。这批按下文"失败批次"策略跳过。正常对账只产生一层引用。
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

### 新增配置项汇总

| 变量 | 角色 | 取值 | 默认 |
| --- | --- | --- | --- |
| `BUSINESS_ADMIN_READ_TIMEOUT_MS` | business-admin | 1,000–60,000 | 8,000 |
| `BUSINESS_ADMIN_GUARDRAIL_POOL_MAX` | business-admin、moderation | 1–32 | 4 |
| `AUDIT_DASHBOARD_TOTAL_CAP` | business-admin | `0`（关闭）或 1,000–1,000,000 | 10,000 |
| `AUDIT_RETENTION_DAYS` | business-admin | 1–3,650 | 180 |
| `MODERATION_REQUEST_RETENTION_DAYS` | business-admin | 1–3,650 | 7 |
| `MODERATION_INTERNAL_PORT` / `_HOST` | moderation | 端口 / 地址 | 18091 / 127.0.0.1 |
| `MODERATION_SERVER_PORT` / `_HOST` | moderation（公共入口无业务路由） | 端口 / 地址 | 18092 / 沿用 `serviceConfig` 的 host |
| `INFERENCE_MODERATION_ORIGINS` | client | 逗号分隔的地址 | 未设置 |
| `INFERENCE_MODERATION_CONNECT_RETRY` | client | `1` 开启 | 关闭 |
| `CASE_DELIVERY_BATCH` | 所有非 business-admin 进程校验，client 使用 | 1–100 | 32 |
| `CASE_DELIVERY_CONCURRENCY` | 所有非 business-admin 进程校验，client 使用 | 1–16 | 4 |
| `USER_SYNC_BATCH` | business-admin | 1–200 | 20 |
| `USER_SYNC_CONCURRENCY` | business-admin | 1–16 | 3 |
| `USER_SYNC_INTERVAL_MS` | business-admin | 1,000–60,000 | 5,000 |

## Error Handling

| 场景 | 处理 |
| --- | --- |
| 投影计算抛错 | 整批事务回滚，队列项保留，`backgroundFailure('dashboard_projection')` 记录；下次重试。不写默认值 |
| 未投影条数超过 10,000 | 本次查询整体使用旧路径，日志 `dashboard_index_fallback`，`reason:"unprojected_limit"` 和条数；结果正确但慢，可能触发 8 秒超时 |
| 投影状态版本不等于 `PROJECTOR_VERSION`（首次部署、版本升级回填中、代码回退） | 本次查询整体使用旧路径，日志 `dashboard_index_fallback`，`reason:"projector_version"` 和范围内的队列条数；回填完成前持续如此 |
| `raw` 为 JSON `null` 的记录进入投影批次 | `projectAuditRecord` 抛错，整批回滚，同一批反复失败，投影停止推进（C3 已知限制，待决策） |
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

## 待决策事项

| # | 事项 | 现状 | 可选做法 | 位置 |
| --- | --- | --- | --- | --- |
| P1 | `raw` 为 JSON `null` 的审计记录让投影停止推进 | `projectAuditRecord` 抛错，整批 1,000 条反复回滚；队列超过 10,000 后看板整体退回旧路径 | 写入端排除 `raw` 为 `null` 的记录；或在 `security_audit_records` 上加 `CHECK (jsonb_typeof(raw) = 'object')`（需新迁移，先核对存量数据） | C3 |
| P2 | 清理单条语句可能略多于 5,000 行 | `LIMIT 5000` 只限选中记录，一并删除的引用者不计入，与需求 7.5 有偏差 | 接受偏差并修改需求 7.5 的表述；或把引用者计入批次上限 | C11 |
| P3 | 回填期间看板走旧路径 | 首次部署和每次 `PROJECTOR_VERSION` 升级都要回填，100 万条约 8–9 分钟（估算），期间大范围查询可能超时 | 在低峰期安排回填窗口，上线说明里写明 | C4、C3 |
| P4 | 汇总聚合耗时 | 100 万条 2.4–3.2 s，未达 1.4 节的预期 | 评估覆盖索引 `(id) INCLUDE (dashboard_revision)`（新迁移，编号顺延到 0042 或之后，增加写入成本）或其他聚合优化 | C4、Testing Strategy |
| P5 | 护栏同进程验收余量 | 12 个配置中 11 个 p95 为 307–330 ms，余量 20–45 ms；1 个为 487 ms，原因未定位；失败全部为 0 | 在更安静的机器或线上同等配置复测；或采用 C8 独立护栏角色（代码已就绪，启用多实例需单独批准） | C7、C8 |
| P6 | D1–D7 默认值 | 全部按「待确认的数值」实现为配置项或常量；D4 的 180 天需合规确认 | 逐项确认；改值只改默认值或部署配置 | Overview |
| P7 | `reconciled_to` 链深度 ≥ 2 的清理批次 | 链尾受保护时整批外键失败（`23503`），按失败批次策略跳过，被跳过记录在游标清空后再试；正常对账只产生一层引用；容量测试未覆盖 | 接受现状并监控 `audit_retention_batch_failed`；或在选批条件里排除这类链 | C11 |
| P8 | autovacuum 参数 | 默认 `scale_factor 0.2`，1,000 万行要攒约 200 万死元组（约 37 天清理量）才触发；未实测 | 对 `security_audit_records`、`security_audit_dashboard_index`、`moderation_metric_facts` 设较小的 `autovacuum_vacuum_scale_factor`（例如 0.01），由运维按生产配置确定 | C11 |
| P9 | moderation 角色公共端口 | 默认 18092 由实现选定（`server.ts:179`），设计只规定了内部监听 18091 | 确认 18092 不与现有部署冲突，或改为其他默认值 | C8 |
| P10 | `INFERENCE_MODERATION_ORIGINS` 设置但未开重试 | 所有请求发往 `origins[0]`，其余地址不使用 | 接受（多地址只服务于重试），在部署说明中写明；或要求两项同时设置 | C9 |
| P11 | 本地演练库与清理 | 设置 `SECURITY_AUDIT_LOCAL_DATABASE_URL` 时不创建清理任务（`business-admin.ts:318`），该进程的主库也不清理 | 确认演练环境不需要清理主库 | C11 |
