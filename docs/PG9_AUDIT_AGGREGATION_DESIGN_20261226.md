# PG9 审计聚合设计（2026-12-26）

对应 `BACKEND_ARCHITECTURE_TODO.md` 的 PG9。范围：security-audit 用户审计（`readAuditUsers`、`readAuditUserExport`，附带 `readAuditUser`）、content-provenance 内容留存列表、service-admin 审计区间。只写设计，不含代码。基线数据见 `PAGINATION_EXPLAIN_BASELINE_20261225.md` 5.7 节。

文中行号以当前 `mark`（`20eb8734`）为准。路径前缀：`api/` 指 `xyuno-backend/services/xinyuzhou-api/`，`sa/` 指 `xyuno-backend/services/service-admin-server/`。凡标"估算"的数字都没有实测。

## 0. 结论

| 部分 | 方案 | 迁移 | 代价变化 |
| --- | --- | --- | --- |
| 用户审计 | 新增一组用户审计小时预聚合，由看板现有的 Rollup_Builder 在同一事务里构建；可用小时读预聚合，其余小时直接读审计表。看板的投影表、变更日志、已构建标记、小时锁、日锁和规划函数复用；看板的 `rollup`、`rollup_users`、`user_days` 三张表口径不同，不能复用。 | 业务库 0048（revision 覆盖 `link_evidence`）、0049（新表） | 从"11 遍扫描整张审计表"变为"与区间内 (账号, 北京日) 对数成正比"。与审计记录条数脱钩，但不是常数：10 万账号、30 天时上限约 300 万对，估算 1–2 s。达不到 PG4 的 12–35 ms，见 3.10 与 D1。 |
| 内容留存 | 计数和取页合成一条语句，只投影一次；筛选集合改用"只含被引用列"的窄投影，未被筛选引用的 `LATERAL`、正则和五个 `LEFT JOIN` 只在当页 25 行上计算。不做预聚合。 | 无 | 仍随行数线性增长，常数下降。估算 580 ms → 100–200 ms，未验证。 |
| 审计区间 | 把 `NULLIF(created_at::text,'')::timestamptz` 范围谓词改写为"规范格式行按 `created_at COLLATE "C"` 文本区间 + 非规范格式行保留原谓词"，配部分索引；可选的按来源 top-N 下推。不做预聚合。只改 service-admin 一侧；审计区间不读 `gw_requests`。 | service-admin 010（归属待定，D6） | 代理商和短区间改为索引定位；超级管理员 366 天的聚合仍是 O(区间内行数)。 |

## 1. 用户审计现状

### 1.1 公共条件

`scopeQuery`（`api/src/data/security-audit/users.ts:15-17`）生成全部语句共用的 `where`：

```sql
WHERE r.reconciled_to IS NULL
  AND coalesce(r.raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage')
  AND r.raw->>'excluded_test_data' IS DISTINCT FROM 'true'
  AND r.request_time >= $1 AND r.request_time < $2            -- 周期
  AND ($3 OR (r.tenant_id=$4 AND r.account_id IS NOT NULL AND r.tenant_id IS NOT NULL))   -- 租户
  [AND r.risk_level IS DISTINCT FROM 'R4']                     -- 非超级管理员且无风险复核权限时
```

- 租户：超级管理员看全部记录，含未关联记录；其他角色只看本租户的已关联记录（`linked`，`users.ts:12`：`account_id` 与 `tenant_id` 都非空）。
- R4：超级管理员或 `include_risk_profile` 为真时不排除 R4。这与看板不同，看板只看 `include_risk_profile`（`dashboard-rollup-summary.ts` 的 `cellConditions`）。
- 风险档案：`include_risk_profile` 由 `riskScope` 设置（`api/src/business/security-audit/service.ts:18-24`），`risk='realtime'` 只在有该权限时允许；分组语句只在有该权限时多算 `realtime_hit_count`（`users.ts:70`）。
- 周期：`auditDashboardPeriod`（`service.ts:148-158`），起止都是北京时间 0 点，1–90 天。
- 口径常量：`publication` 为 `service_code='card_publication_review'`，`cloud` 为其否定，`risk` 为 `cloud AND risk_level IN ('high','medium','low')`（`users.ts:6-8`），输入/输出按 `service_code` 列表判断（`users.ts:13-14`）。

### 1.2 `readAuditUsers` 的 15 条语句

执行顺序按 `users.ts:69-82` 的求值顺序。"整表"指 30 天基线下对 `security_audit_records` 的顺序扫描，共 11 条；基线文档列的 15 条与此一致。

| # | 位置 | 计算 | 响应字段 | 排序 / 分页 | 额外过滤 | 30 天耗时 | 整表 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `users.ts:69` | 周期内计数：`cloud`、`publication`、`publication` 且 `raw->>'status'='rejected'`、已关联云检测、总数、已关联、未关联、去重已关联用户、已关联风险 | `summary.*`；`risk_rate = linked_risk_count / linked_cloud_record_count` | 无 | 无 | 3,286 ms | 是 |
| 2 | `users.ts:72` | 按 `(account_id,tenant_id)` 分组（语句 3 的子查询）后计数 | `total` | 无 | `linked`；`q`：`strpos(lower(account_id),lower(q))>0`；`HAVING` 按 `risk`：`all` / 风险数>0 / 实时可计数>0 | 325 ms | 是 |
| 3 | `users.ts:73` | 每个用户的 `stats`（`users.ts:18-21`）：`cloud_record_count`、`publication_review_count`、`publication_rejected_count`、`record_count`、`risk_count`、`active_days`（去重北京日）、`last_detected_at`（`max(request_time)::text`）、`input_count`、`output_count`、`unknown_count`；有风险档案权限时加 `realtime_hit_count`（`count(DISTINCT realtimeRiskUnit) FILTER(WHERE realtimeRiskEligibility)`，`user-risk-profile.ts:4-16`） | `items[*]` 除 `risk_rate`、`top_labels` | `ORDER BY record_count DESC, risk_count DESC, tenant_id, account_id LIMIT page_size OFFSET (page-1)*page_size` | 同语句 2 | 3,781 ms | 是 |
| 4 | `users.ts:28`（`labelsFor`，由 `:74-76` 调用） | 当页用户的风险记录，按 `(request_time,id)` 游标每批 1,000 条读出，在 JS 里对 `auditResultEvidence(record).labels` 逐项计数 | `items[*].top_labels`（`top`：按次数降序、`localeCompare` 升序取前 5，`users.ts:24`） | 游标 `(request_time,id)` | `linked`、当页 `(tenant,account)`、`risk` | 156 ms | 是 |
| 5 | `users.ts:78` | 未关联记录 | `unlinked_recent` | `ORDER BY request_time DESC, id LIMIT 8` | 仅超级管理员；`NOT linked` | 0 ms | 否（走 `security_audit_records_time`） |
| 6 | `users.ts:79` | 发布审核按 `COALESCE(raw->>'status','unknown')` 计数 | `publication_status` | `ORDER BY 1` | `publication` | 133 ms | 是 |
| 7 | `users.ts:35`（`activity`，全部） | 按北京日：总数、云检测数、风险数、去重已关联用户 | `overall_trend` | 无（JS 按周期逐日展开，`:40`） | 无 | 3,846 ms | 是 |
| 8 | `users.ts:38` | 读 `security_audit_settings` 的 `start_at`、`watermark` | `overall_trend[*].complete` | — | — | ≈0 | 否 |
| 9 | `users.ts:41` | 按 `service_code` 计总数与风险数，JS 按 `auditRequestStage` 归到四个阶段（`:42-43`） | `cloud_stages` | 无 | 无 | 907 ms | 是 |
| 10 | `users.ts:53`（`summaryActivity`） | 按北京日：总数、已关联、未关联、去重已关联用户 | `summary_trend` | 无 | 无 | 3,542 ms | 是 |
| 11 | `users.ts:55` | 同 8 | `summary_trend[*].complete/observed` | — | — | ≈0 | 否 |
| 12 | `users.ts:59-60` | 结束日前 14 个完整北京日分两个 7 天窗口：总数、已关联、未关联、去重已关联用户。参数把 `$1,$2` 替换为 `[end-14d, end)`，所以窗口**可以超出所选周期** | `summary_comparison` | 无 | 同 `where`，周期换成窗口 | 2,934 ms | 是 |
| 13 | `users.ts:35`（`activity`，`AND linked`） | 同 7，只算已关联 | `trend` | 无 | `linked` | 4,272 ms | 是 |
| 14 | `users.ts:38` | 同 8 | `trend[*].complete` | — | — | ≈0 | 否 |
| 15 | `users.ts:41` | 同 9，只算已关联 | `stages` | 无 | `linked` | 349 ms | 是 |

整表扫描的 11 条：1、2、3、4、6、7、9、10、12、13、15。规划器在 7 天和 30 天都没有选 `request_time` 索引。

### 1.3 `readAuditUserExport` 与 `readAuditUser`

- 导出（`users.ts:99-109`）：与语句 2、3 相同的分组；先计数，超过 `limit`（5,000，`service.ts:109`）时返回 `{items:[],total}`，否则不分页取全部，同样排序。不读标签。2 条整表扫描。
- 详情（`users.ts:85-97`）：单个 `(tenant,account)` 的 `stats`、标签、`by_risk`、最近 8 条、风险档案、`activity`。所有语句带 `tenant_id=$6 AND account_id=$5`，能走 `security_audit_records_tenant(tenant_id, request_time DESC)`，代价约等于该租户在周期内的记录数，与其他租户无关。基线没有测。

## 2. 看板结构能否复用

看板投影表 `security_audit_dashboard_index`（0039）及其预聚合 `rollup`、`rollup_users`（0045）、`user_days`（0047）。逐项对比口径：

| 口径 | 用户审计 | 看板 | 是否相同 |
| --- | --- | --- | --- |
| 可见性 | `users.ts:16` 的前三个条件 | `visible`（`dashboard-index.ts:32-34`）。`raw->>'source'` 与 JS `raw.source` 对字符串、非字符串都给出相同判断；`excluded_test_data` 的 JSON `true` 与字符串 `"true"` 两边都排除 | 相同 |
| R4 | `r4` 布尔值可表达；排除条件在查询时按 `superadmin OR include_risk_profile` | `r4` 列 | 列可复用，查询条件不同 |
| 周期与北京日界 | 北京 0 点对齐，日 = `to_char(request_time AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD')` | 同一 `auditDashboardPeriod`；一个 UTC 小时只属于一个北京日 | 相同 |
| 关联 | `account_id IS NOT NULL AND tenant_id IS NOT NULL` | `linked = Boolean(account_id)`（`dashboard-index.ts:66`）：空串算未关联，不看 `tenant_id`；`rollup_users` 另要求 `tenant_id<>''`（`dashboard-rollup-store.ts:85`） | 不同 |
| 风险 | 非发布审核且 `risk_level IN (high,medium,low)` | `dashboardRisk`（`dashboard-filter.ts:5`）：实时护栏和作品检测按 `R1–R4`，其余按 `high/medium/low` | 不同 |
| 阶段 | 按 `service_code` 列表（`users.ts:13-14`、`auditRequestStage`） | 实时护栏按 `raw.direction`（`dashboard-index.ts:52`） | 不同 |
| 发布驳回 | `raw->>'status'='rejected'` | 只有 `status_detected` | 看板没有 |
| 标签 | `auditResultEvidence(record).labels`，只取用户审计口径的风险记录，同一记录内重复标签计两次 | `dashboardLabels`（`dashboard-filter.ts:11`）另解析 `labels` 文本、去重、过滤 `none/normal` | 不同 |
| 去重用户 | 任一可见已关联记录（含发布审核） | `rollup_users.views` 只记"计入主统计"的记录，人工卡片审核不计 | 不同 |
| 每用户计数 | 需要 10 个计数和最晚时间 | `rollup_users` 只有位图，没有计数 | 看板没有 |
| 实时可计数单元 | `realtimeRiskEligibility`、`realtimeRiskUnit`，依赖 `link_evidence` | 不涉及；`dashboard_revision` 不覆盖 `link_evidence`（`0039-audit-dashboard-index.sql:41-52`） | 看板没有，且 revision 不覆盖 |

结论：

- **可复用**：投影表的行集合与版本状态（`queue`、`dashboard_revision`、`state.projector_version`、`covered_from`），变更日志 `rollup_dirty` 与三个语句级触发器，已构建标记 `rollup_hours`，Rollup_Builder 的调度、2 分钟沉降、小时锁与日锁，`planDashboardHours` 的划分逻辑（`dashboard-rollup-summary.ts:31-67`），`indexFromRanges` 的区间分支写法。
- **不可复用**：`rollup`、`rollup_users`、`user_days` 的内容。风险、关联、阶段、标签、去重用户五项口径都不同，强行映射会改变 `summary`、`items`、趋势和阶段的数值。
- **需要新增**：五张用户审计预聚合表、一张实时单元表、`rollup_hours` 的一个版本列（3.2），以及把 `link_evidence` 纳入 revision（0048）。

## 3. 用户审计方案

### 3.1 思路

1. 每个 UTC 小时 h 在构建看板预聚合时，同一事务里再构建用户审计预聚合。输入是该小时的投影行集合（与看板相同的 `pg_temp.dashboard_rollup_rows`，`dashboard-rollup-store.ts:145-150`），每列的值**按 id 和 revision 回读 `security_audit_records`，用 `users.ts` 现有的 SQL 片段计算**。不给投影表加列，`PROJECTOR_VERSION` 不变，看板不需要重新回填。
2. 查询时把区间切成小时：可用小时读预聚合；其余小时（当前小时、刚结束的小时、有变更日志或待投影记录的小时、未构建的小时）**直接用旧 `where` 读审计表**。每条记录只属于一个小时，两部分不重不漏，不需要像看板那样单独合并未投影集合 U。
3. 现有 JS 后处理（逐日展开趋势、阶段归类、`compareActivity`、`top`、`risk_rate`）不动；新 SQL 产出与旧语句结构相同的中间行，再交给同一段 JS。

为什么 Live 小时读审计表而不读投影表：投影表没有用户审计口径的列，加列就要升 `PROJECTOR_VERSION`，触发全表回填（1,500 万条按每秒 2,000 条约 2 小时，估算），回填期间看板退回旧路径。读审计表的代价是 Live 小时内的记录数，正常时只有 1–2 个小时。取舍见 D2。

### 3.2 新结构

**0048-audit-revision-link-evidence.sql**：`CREATE OR REPLACE FUNCTION business_archive.bump_audit_dashboard_revision()`，在 0039 的条件上加 `OR NEW.link_evidence IS DISTINCT FROM OLD.link_evidence`。原因：`realtimeRiskEligibility` 与 `realtimeRiskUnit` 读 `link_evidence`，而它的变化目前不会递增 revision、不会入队、也不会写变更日志；预聚合会停留在旧值。写入路径中改 `link_evidence` 的有供应商同步的 `ON CONFLICT DO UPDATE`（`api/src/data/security-audit/repository.ts:56`）与迟到关联（`late-links.ts:20-30`）。副作用：这类更新会让看板多投影一次，投影结果不变。其余输入都已覆盖或不会被更新：`request_time`、`service_code` 在所有写入路径中不被 `UPDATE`（`repository.ts:56` 的更新列不含两者；`moderation.ts:65` 为 `DO NOTHING`）。

**0049-audit-user-rollup.sql**：

| 表 | 键 | 列 | 说明 |
| --- | --- | --- | --- |
| `rollup_hours` 加列 | — | `users_rollup_version int NOT NULL DEFAULT 0` | 用户审计部分的版本，与看板 `rollup_version` 分开（D3） |
| `security_audit_user_overview` | `(hour, level, tenant_id, r4, linked, service_code, pub_status)` | `n`、`risk_n` | `level='all'` 一份不分租户的全部可见记录，供超级管理员；`level='tenant'` 只存已关联记录，供租户角色。`pub_status` 仅发布审核记录为 `COALESCE(raw->>'status','unknown')`，其余为 `NULL`。`hour` 外键到 `rollup_hours`，`ON DELETE CASCADE` |
| `security_audit_user_hours` | `(hour, tenant_id, account_id, r4)` | `record_count`、`risk_count`、`cloud_count`、`publication_count`、`rejected_count`、`input_count`、`output_count`、`unknown_count`、`realtime_count`、`last_time timestamptz` | 只含已关联记录；索引 `(hour)`、`(tenant_id, hour)` |
| `security_audit_user_days` | `(day, tenant_id, account_id, r4)` | 同上 | 北京日；某日 24 个小时都有当前版本标记时由日重写生成，同 0047 |
| `security_audit_user_label_hours` | `(hour, tenant_id, account_id, r4, label)` | `n`、`first_time`、`first_id`、`first_ord` | 标签计数与首次出现；索引 `(tenant_id, account_id, hour)` |
| `security_audit_user_label_days` | `(day, tenant_id, account_id, r4, label)` | 同上 | 日重写生成；首次出现取 24 小时中按 `(first_time, first_id, first_ord)` 最小者 |
| `security_audit_user_unit_hours` | `(hour, tenant_id, account_id, r4, unit jsonb)` | — | 实时可计数单元，小时内去重；索引 `(tenant_id, account_id, hour)` |

不建单元的日表：单元多为消息级标识，日内去重几乎不减行数。

各列与旧 SQL 的对应（全部复用 `users.ts:6-21` 与 `user-risk-profile.ts:4-16` 的片段，构建时与查询 Live 小时时用同一份 SQL 文本；片段需从 `users.ts` 导出或移到同目录新模块，不改文本）：

| 新列 | 旧表达式 |
| --- | --- |
| `linked` | `linked` |
| `r4` | `risk_level = 'R4'`（与 `IS DISTINCT FROM 'R4'` 互补，`NULL` 归为非 R4） |
| `n` / `record_count` | `count(*)` |
| `risk_n` / `risk_count` | `count(*) FILTER(WHERE risk)` |
| `cloud_count`、`publication_count`、`rejected_count` | `sourceStats` 三项 |
| `input_count`、`output_count`、`unknown_count` | `stats` 三项 |
| `realtime_count` | `count(*) FILTER(WHERE realtimeRiskEligibility)`，供 `HAVING risk='realtime'` |
| `unit` | `realtimeRiskUnit`，仅符合 `realtimeRiskEligibility` 的记录 |
| `last_time` | `max(request_time)` |
| 标签 | `labelsFor` 读出的同一组列，JS 里 `auditResultEvidence(record).labels`，只对已关联且 `risk` 的记录；`first_*` 为该标签按 `(request_time, id, 在该记录标签数组中的下标)` 最早的一次 |

计数列查询时 `sum(...)::integer`。`sum` 返回 `bigint`，node-pg 会给字符串，必须转回 `integer` 才与旧路径类型一致。

### 3.3 构建

在 `PgDashboardRollupStore`（`api/src/data/security-audit/dashboard-rollup-store.ts`）中：

1. **候选**（`buildNext`，`:101-127`）：在现有"变更日志小时 ∪ 看板版本过期小时"上再并入 `users_rollup_version <> USER_ROLLUP_VERSION` 的小时。其余条件不变：结束 2 分钟以上、回填中只取晚于 `covered_from`、排除有待投影记录的小时、按小时从新到旧尝试小时锁。
2. **构建**（`build`，`:131-174`）：
   - 有变更日志或看板版本过期：照旧全量构建看板部分，再构建用户部分，最后删本次读到的 `D`（`:173`）。
   - 只有用户版本过期：只构建用户部分，不碰看板行和变更日志（此时 `D` 为空）。
   - 用户部分：`DELETE` 该小时的四张小时表行；用一条语句 `FROM pg_temp.dashboard_rollup_rows t JOIN security_audit_records r ON r.id=t.record_id AND r.dashboard_revision=t.revision` 计算并写入 overview、user_hours、unit_hours；标签另读该小时已关联风险记录，在 JS 里算出后批量写入 label_hours；更新标记的 `users_rollup_version`。
   - 回读时 revision 不等的记录被 `JOIN` 丢掉：它在两条语句之间被更新过，触发器已入队，投影后会写变更日志，该小时在那之前不可用（3.6 第 3 条）。
3. **日重写**（`rewriteDay`，`:185-200`）：在现有日锁内，若该日 24 个小时的 `users_rollup_version` 都是当前值，删除并重写 `user_days`、`user_label_days`。计数相加，`last_time` 取最大，标签首次出现取最小。
4. **代价**：用户部分与看板部分读同一批行，多一次按主键回读审计表和标签的 JS 解析。典型小时 1.4 万条估算增加 50–150 ms；高峰小时 38 万条看板已需 17 s，估算再增加 5–10 s。首次上线要为全部已有小时构建用户部分：1,000 万条时看板全量构建 512 s，用户部分估算同一量级。这段时间里看板不受影响（标记分列），用户审计的未构建小时读审计表。

### 3.4 查询

新函数替换 `readAuditUsers` 的实现，签名和返回结构不变；旧实现保留为 `legacyReadAuditUsers`，作为一致性测试参照和回退路径。全部在同一个只读快照里，`statementTimeoutMs` 不变。

区间 `R = [min(period.start_at, end_at − 15 天), period.end_at)`，覆盖周期与语句 12 的两个窗口（`end = end_at − 1 天`，窗口为 `[end − 14 天, end)`）。

1. **状态**：读 `security_audit_dashboard_state`，判断方法与 `dashboardIndexServes`（`dashboard-records.ts:64-71`）相同，但起点用 `R` 的起点。不满足时没有可用小时，全部按 Live 处理（3.7）。
2. **划分**：把 `planDashboardHours` 参数化为"区间 + 要检查的版本列"，用 `users_rollup_version` 与 `projector_version` 判断已构建。得到可用小时、整日（24 小时都可用）、零散可用小时、Live 区间四类。
3. **总览**：`cells(day, linked, service_code, pub_status, n, risk_n)` 由两部分 `UNION ALL`：
   - 可用小时：超级管理员读 `level='all'`，租户角色读 `level='tenant' AND tenant_id=$tenant`；R4 条件按 1.1。
   - Live 区间：审计表上的旧 `where`，周期换成每个 Live 区间一个分支（`indexFromRanges` 的写法，走 `security_audit_records_time`），按同样的列分组。

   由 `cells` 得到：语句 1 中除 `participant_count` 外的各项（只取周期内的日）、语句 6（`ORDER BY 1` 不变）、语句 7、9、10、13、15 中除去重用户外的各项，以及语句 12 两个窗口的三项计数。
4. **用户**：`ud(day, tenant_id, account_id, 计数…, last_time)` 由 `user_days`（整日）、`user_hours`（零散可用小时，换算到北京日）、Live 区间按 `(day, tenant, account)` 分组的审计表行三部分 `UNION ALL`，都先按 R4 与租户条件过滤。`ud` 物化一次，同一语句内得到：
   - 每日去重用户数：语句 7、13 的 `active_users` 与语句 10 的 `participant_count`（三者表达式相同）。
   - 周期去重用户数：语句 1 的 `participant_count`。
   - 两个窗口的去重用户数：语句 12 的 `participant_count`。
   - 分组：周期内的 `ud` 按 `(tenant_id, account_id)` 求和，`active_days = count(DISTINCT day)`，`last_detected_at = max(last_time)::text`；`q` 条件和 `HAVING` 照抄旧文本，`risk='realtime'` 改为 `sum(realtime_count)>0`。物化为 `grouped`，`total = count(*)`，当页 `ORDER BY record_count DESC, risk_count DESC, tenant_id, account_id LIMIT/OFFSET`。
5. **当页补充**（当页非空时一条语句）：
   - 标签：当页用户在 `user_label_days`、`user_label_hours`、Live 区间风险记录中的标签。Live 部分由 JS 计算。各部分按标签合并，计数相加，首次出现取最小；按首次出现排序后建 `Map`，再调用现有 `top`。这样 `localeCompare` 返回 0 时（如 NFC 与 NFD 写法），稳定排序保留旧路径的首次出现顺序。
   - `realtime_hit_count`（仅 `include_risk_profile`）：当页用户在 `user_unit_hours` 与 Live 区间符合条件记录中的单元并集，`count(DISTINCT unit)`。
6. **未关联最近 8 条**：语句 5 原样保留。
7. **`security_audit_settings`**：读一次，三处 `complete` 共用。同一快照内结果与读三次相同。

`items` 每行的键顺序与旧路径保持一致：`stats` 列顺序，`realtime_hit_count` 在最后，再由 JS 追加 `risk_rate`、`top_labels`。没有风险档案权限时不输出 `realtime_hit_count` 键。

新路径约 8 条语句：状态、划分、设置、总览、用户、当页补充、未关联最近 8 条，加上 Live 标签读取。

### 3.5 分页、排序与 `total`

- 排序键与旧路径相同，`tenant_id, account_id` 唯一，没有并列。两边在同一数据库、同一排序规则下比较同样的文本，所以顺序相同。
- 仍用页码 `LIMIT/OFFSET`，不改成游标：`AuditUserFilter` 是页码协议（`security-audit.ts:59`），改游标会改变接口。OFFSET 的代价落在已聚合的 `grouped` 上，与记录数无关。
- `total` 与当页出自同一个物化的 `grouped`。旧路径把分组算了两遍（语句 2、3），新路径一遍。
- 排序必须在全部用户聚合之后进行，所以代价下限是区间内的活跃账号数。这一点决定了 3.10 的上界。

### 3.6 一致性论证

查询在 REPEATABLE READ 只读快照 S 中进行。小时 h 对用户审计可用，当且仅当：h 整个落在 R 内；按 `now()` 已结束 2 分钟以上；h 的标记 `users_rollup_version` 与 `projector_version` 为当前值；S 中看不到 h 的变更日志行；S 中看不到 `request_time` 在 h 内的待投影记录；状态满足第 1 步。论断：h 的用户审计预聚合等于在 S 中对 h 内全部可见记录执行旧 SQL 的结果。

1. **行集合相同**。状态满足时，队列不变量成立（C4，覆盖水位模式下对晚于 `covered_from` 的记录成立）：没有当前投影的记录都在队列中。h 内没有待投影记录，所以 S 中 h 内每条记录都有当前 revision 的投影行；投影行随记录级联删除，没有多余的行。`visible` 与旧 `where` 的可见性判断相同（第 2 节）。所以 S 中 h 的投影行集合就是旧路径在 h 内看到的记录集合。
2. **构建之后投影行的变化都会留下变更日志**。设 B 是 S 之前最后一次构建 h 用户部分的事务，读 `pg_temp` 行的语句快照为 T。T 之后提交的投影行插入、更新、删除（含清理级联）都在同一事务里写了变更日志；B 只删除它读到的 `D`，这些日志行留在 S 中，h 不可用。论证与 C21 相同。
3. **记录值的变化都会经过 revision**。用户审计读取的列是 `id`、`request_time`、`service_code`、`tenant_id`、`account_id`、`risk_level`、`raw`、`labels`、`scan_result`、`conversation_id`、`link_evidence`、`reconciled_to`。0048 之后，可变的列都会递增 revision；`request_time`、`service_code` 不会被更新。revision 变化时触发器入队：S 中仍在队列，h 不可用；已出队，说明投影器已用新 revision 更新投影行，回到第 2 条。B 回读时 revision 不等被丢弃的记录也走这条路径。
4. **T 之后新插入、未投影就被删除的记录**：B 读的是 T 时的投影行，不含它；它入队后被删除，投影器因"记录已不存在"出队，不写日志；S 中也没有它。两边都不计，一致。若改为按时间直接扫审计表构建，这种记录会被 B 计入而永远不会被修正，所以构建必须以投影行集合为准。
5. **用户部分单独构建**：只在 `D` 为空时进行，不删变更日志；可用性另外检查自己的版本列。两部分各自满足上面四条。
6. **日表**：日重写在日锁内进行，读到同日所有已提交的小时行。查询只对 24 小时都可用的日读日表，这需要 24 个当前标记，而写入最后一个标记的事务就会重写该日。论证与 0047 相同（`dashboard-rollup-store.ts:176-184` 的注释）。
7. **Live 小时**直接在 S 中执行旧 `where`，按定义一致。
8. **划分不重不漏**：每条记录按 `request_time` 只属于一个 UTC 小时；划分把 R 内每个小时归入且只归入"整日、零散可用、Live"之一（`planDashboardHours` 的 `cat`）。
9. **非可加统计**：去重用户、去重日数、实时单元按完整键求并集后计数，与对全部记录 `count(DISTINCT …)` 相同；`max(last_time)` 可合并，`::text` 在同一会话里转换，文本相同；标签首次出现取最小值可合并。
10. **投影版本**：标记里存 `projector_version`，代码升级或回退后版本不等，相关小时不可用，按 Live 读取。

### 3.7 回退

- **状态不满足**（首次部署前、`PROJECTOR_VERSION` 升级回填中且 `R` 的起点不晚于 `covered_from`、代码比状态旧）：没有可用小时，整个 `R` 按 Live 读审计表。结果仍与旧路径一致；代价是一遍扫描 `R` 内全部记录，而不是 11 遍。30 天、1,500 万条约 17 s（按 190 s ÷ 11 估算），可能触发读取超时，与旧路径相同。
- **周期没有对齐北京 0 点**：调用 `legacyReadAuditUsers`。业务层的 `auditDashboardPeriod` 总是对齐，只有测试和基准会传入非对齐周期（基线脚本 `bench-pagination.local.ts` 的 `periodOf` 就未对齐）。
- 是否另加环境变量强制走旧路径，见 D4。
- 不设 U 上限：新路径不合并 U，队列再长也只是让更多小时变成 Live。

### 3.8 导出

`readAuditUserExport` 用 3.4 第 1–4 步的 `grouped`，不加 `LIMIT`。`total > limit` 时照旧返回 `{items:[],total}`；否则按同一排序返回全部行，有风险档案权限时对这些用户（≤ 5,000）按第 5 步算 `realtime_hit_count`。不读标签。CSV 由业务层 `userAuditCsv` 生成，内容不变。

### 3.9 用户详情

`readAuditUser` 不改语句。它已按租户索引定位，代价是该租户在周期内的记录数。若要降到该用户自己的记录数，可加 `security_audit_records(tenant_id, account_id, request_time DESC, id)`，代价是审计写入多维护一个索引（D5）。基线没有测详情，先补测再定。

### 3.10 代价上界

- 状态、划分、设置：随 R 的小时数（≤ 2,496）和队列长度增长，与记录数无关。
- 总览：读取行数 = 可用小时数 × 每小时单元数（R4 × 关联 × 服务 × 发布状态，十几到几十），与记录数无关。90 天约 10 万行，估算 < 50 ms。
- 用户：读取行数 ≈ 区间内的 (账号, 北京日) 对数，加上零散小时的 (账号, 小时) 对数和 Live 记录数。它不随记录数线性增长，但随活跃账号数 × 天数增长：
  - 基线分布（10 万账号、150 万条 / 30 天，每账号每天约 0.5 条）：约 135 万对，与记录数接近，估算 0.7–1.5 s。
  - 1,500 万条、10 万账号（每账号每天约 5 条，几乎每天活跃）：上限 300 万对，估算 1.5–2.5 s。
  - 估算依据：C21 实测 `rollup_users` 约 90 万行、排序落盘时 560 ms，约 0.6 µs/行。
- Live：正常运行时 1–2 个小时的记录。设计流量每小时 2.1 万–13.3 万条，单遍扫描估算 50–600 ms。高峰时这一项会超过用户部分。
- 当页补充：当页 20 个用户的标签日行、单元行。头部用户的实时单元可能有数万条，代价随其单元数增长，只在有风险档案权限时发生。
- **与目标的差距**：PG4 的 12–35 ms 来自固定维度的汇总。用户列表要对全部活跃账号排序取页，下限是活跃账号数，不能做到常数。若实测仍超过可接受值，第二阶段可加按 2 的幂对齐的日区段表（1、2、4…64 天），任一 ≤ 104 天的区间拆成 ≤ 14 段，读取行数降到"活跃账号 × 段数"，稠密分布下约为日表的 1/4（估算）。它增加区段重写和清理时的维护代价，是否做见 D1。

## 4. 内容留存

### 4.1 现状

`PgProvenanceStore.list`（`api/src/data/content-provenance/repository.ts:102-131`），只读快照内：

| # | 位置 | 内容 | 代价 |
| --- | --- | --- | --- |
| 0 | `:107` | 有 `user_query` 时查 `email_accounts` 是否存在 | 常数 |
| 1 | `:124` | `projection()` 的完整投影（`:63-100`）：`records()`（`:11-62`）把留存记录、`ready` 图片（每张图片一个 `LATERAL … LIMIT 1` 找关联作品 / 会话 / 角色的摘要）、配置了历史来源时的历史答案三路 `UNION ALL`，再对每行做标题正则、输入摘要正则，并 `LEFT JOIN` 备案设置、输出附件、图片、素材登记、生成任务。在此之上套全部筛选条件后 `count(*)` | 基线 406 ms，全部行投影一遍 |
| 2 | `:128-131` | 同一完整投影，`selected_page` 在全部行上筛选、`ORDER BY created_at DESC, id LIMIT/OFFSET`，再只对当页 id 重新投影取完整字段 | 基线 529 ms，又投影全部行一遍 |

第 400 页（795 ms）不比第 1 页便宜，因为代价在于为排序和筛选投影全部行，与 OFFSET 无关。

### 4.2 方案：一次投影、窄投影

不做预聚合：筛选是任意子串匹配（`id`、账号、标题、任务、输入摘要、附件 id、ProduceID），行来自三张表和一个历史投影，计数器无法回答这类筛选。成本最低的做法是去掉重复投影，并且不为筛选集合计算用不到的列。

1. **计数与取页合成一条语句**：`filtered AS MATERIALIZED (SELECT id, job_id, step_name, created_at FROM records WHERE …)`，`total` 与 `selected_page` 都从 `filtered` 取。用 `(SELECT count(*) FROM filtered) t LEFT JOIN page_records ON true` 的写法，页码越界时仍返回一行 `total`，当页为空。返回前去掉辅助列，`items` 字段集合与顺序不变。
2. **窄投影**：`filtered` 所用的投影只包含排序键 `created_at`、`id`、租户范围列，以及**当前请求的筛选实际引用的列**：

   | 筛选 | 需要的列与连接 |
   | --- | --- |
   | `q`、`user_id`、`user_query`、`content_id`、`content_type`、`start_date`、`end_date` | 三路来源的基础列，不需要任何 `LEFT JOIN` 与 `LATERAL` |
   | `content_name` | 文本记录的 `content`；图片的关联摘要 `LATERAL` |
   | `input_summary` | `generation_jobs`（本地示例模式加示例表） |
   | `attachment_status`、`attachment_id` | `content_output_assets` |
   | `produce_id` | `content_output_assets`、`content_asset_registrations` |
   | `filing_status` | `content_provenance_filing_settings` |

   当页 25 行仍用现有 `selected_page` + 完整投影（`:127`），列值不变。
3. **行集合相同的依据**：投影里的每个 `LEFT JOIN` 都按唯一键最多匹配一行，不增减行。`content_output_assets` 为 `UNIQUE(record_id, tenant_id, account_id)`（`api/backend/migrations/0012-content-output-assets.sql:17`），备案设置主键 `(tenant_id, model)`（0015），`assets.id`、`generation_jobs.id`、`accounts.id` 为主键（`api/backend/db/schema.sql:2,83,223`），素材登记主键 `asset_id`（0014）。图片 `LATERAL` 带 `LIMIT 1`。行是否存在只由 `records()` 三路各自的 `WHERE` 决定（图片 `status='ready'` 加属主连接；历史答案的完成状态、非空文本、未留存），窄投影原样保留这些条件。唯一例外是本地示例模式：示例来自 `jsonb_to_recordset`，列表里有重复 id 时会产生重复行。配置了示例时，窄投影保留示例连接。
4. **索引**：暂不加。超级管理员无筛选时三路都要全部计数。若实测窄投影后仍以顺序扫描为主，可评估 `content_provenance_records(created_at DESC, id)`（core 组件 v17）与 `assets` 的 `ready` 部分索引，留待基准结果再定。
5. 估算：一次窄投影约为原来单次投影的 1/3–1/5（去掉 15 万次 `LATERAL`、两个正则和五个连接），整请求 580 ms → 100–200 ms，未验证。代价仍随行数线性增长（D8）。
6. `filingSettings`（`:134-140`）同样投影全部行，不在 PG9 范围内，记录待后续处理。

## 5. 审计区间（service-admin）

### 5.1 现状

`AuditRangeService.read`（`sa/src/business/audit-range.ts:54-198`）每次请求：

| # | 位置 | 语句 | 说明 |
| --- | --- | --- | --- |
| 1 | `:86` → `sa/src/data/audit-range-repository.ts:140-166` | `aggregate`：PG 五张来源表 `UNION ALL`，加 SQLite `operations` | `GROUPING SETS ((北京日, status), (target))`，供 `total`、日序列、状态、排名 |
| 2 | `:102`（仅 `mode=summary` 且对比开启） | `aggregate` 前一周期 | 对比期 |
| 3 | `:167` → `repository.ts:168-204` | `page`：同一 `UNION ALL` 加筛选，按 `coalesce(field,'') COLLATE "C"`、`sort_key COLLATE "C"` 游标取 `limit+1` | 列表模式。PG 与 SQLite 各取 `limit+1`，JS 里按字节合并排序（`audit-range.ts:170-174`） |
| 4 | `:181`（`with_filter_options=1` 且带状态筛选） | `aggregate`，去掉状态筛选 | 状态选项 |

每个来源的范围谓词是 `NULLIF(created_at::text,'')::timestamptz >= from AND … < to`（`repository.ts:90-91`）。`created_at` 是文本列，`text → timestamptz` 的转换依赖会话设置，不是 IMMUTABLE，既不能建表达式索引，也用不上普通 `created_at` 索引，所以五张表每次都全表扫描（基线 52.4 → 53.5 ms，加索引无效）。超级管理员 366 天 838 ms，代理商 31 ms。

**`gw_requests` 不在审计区间的数据里**。五个来源是 `platform.access_audit`、`sync_jobs`、`voice_registrations`、`voice_deletions`、`voice_previews`（`repository.ts:15-67`）。`gw_requests` 由 `/api/audit` 的默认列表（`sa/src/data/audit-repository.ts:35-37`）和预览（`sa/src/data/preview-repository.ts:17`）读取，表由 C++ 网关建（`xyuno/apps/gateway/migrations/001_initial.sql`）。按约定不改 C++，`gw_requests` 的索引只能由网关一侧迁移提供，service-admin 一侧只能改写查询；当前查询已是租户条件加 `ORDER BY … LIMIT`，没有可改之处。这部分归 PG3 第 7 项，不在本设计内。

### 5.2 方案：可用索引的范围谓词

写入方：Python 控制面的建表默认值都是 `strftime('%Y-%m-%dT%H:%M:%SZ','now')`（`xyuno/apps/webui/access.py:42`、`tenancy.py:62,79`、`voices.py:40`、`voice_preview.py:358`），`voice_previews` 旧行补列时默认 `''`（`voice_preview.py:164`）；TS 重写的写入都不带 `created_at`，取默认值（`sa/src/data/accounts-repository.ts:27`、`synchronization-store.ts:19`、`voices-repository.ts:42,50` 等）。PG 中的默认值由翻译层生成，同为 `YYYY-MM-DDTHH:MM:SSZ`（基线脚本按此建表）。规范格式记为 `C = '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'`。

每个来源拆成两个分支：

- **规范分支**：`created_at ~ C AND created_at COLLATE "C" >= $fromText AND created_at COLLATE "C" < $toText`。
  - 等价性：规范格式是定宽 UTC 文本，按字节比较的顺序就是时间顺序；带 `Z` 的 ISO 文本解析不受 `TimeZone`、`DateStyle` 影响。
  - 边界换算：值都是整秒。`$fromText`、`$toText` 取 `from`、`to` 向上取整到秒后的规范文本。对整数秒值 v 和实数 t，`v ≥ t ⇔ v ≥ ⌈t⌉`，`v < t ⇔ v < ⌈t⌉`。`from` 是北京 0 点，本来是整秒；`to = min(finish, as_of)` 可能带毫秒（`audit-range.ts:70-73`）。不能直接拿 `toISOString()` 的 `….mmmZ` 比较：`'Z'` 的字节值大于 `'.'`，同一秒内毫秒不为 0 的边界会判错。
- **剩余分支**：`created_at <> '' AND created_at !~ C AND 原谓词`。`''` 和 `NULL` 经 `NULLIF` 后为 `NULL`，原谓词本来就不会命中，可以排除。
- 输出列、筛选、`GROUPING SETS`、游标与排序全部不动。

索引（每张来源表，service-admin 迁移 `010-platform-audit-time-indexes.sql`）：

- `(created_at COLLATE "C") WHERE created_at ~ C`：超级管理员范围。
- `(owner_column, created_at COLLATE "C") WHERE created_at ~ C`：代理商范围。`owner_column` 为 `actor_id` 或 `creator_id`。
- `(id) WHERE created_at <> '' AND created_at !~ C`：剩余分支，预期接近空表。

已知差异：形如规范格式但日期非法的文本（如 `2026-13-45T00:00:00Z`），旧路径扫描到时转换报错、整个请求失败，新路径只在它落在区间内时才会报错。所有写入方都由数据库默认值生成时间，不会产生这种值。这一条只记录，不另做处理。

生产库的 `platform.*.created_at` 类型需要核实。若某张表是 `timestamptz`，该表不需要拆分支，直接 `created_at >= from` 配普通索引即可（D6）。

### 5.3 可选：列表按来源 top-N

列表默认按 `created_at` 排序。规范分支内，输出列 `to_char(… 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')` 等于 `left(created_at,19)||'.000Z'`，与 `created_at COLLATE "C"` 同序。所以在没有 `status`、`target`、`q` 筛选且按 `created_at` 排序时，每个规范分支可以先 `ORDER BY created_at COLLATE "C" DESC, sort_key COLLATE "C" DESC LIMIT limit+1`；剩余分支全取；外层保留现有的精确游标条件、排序和 `LIMIT`。游标条件在规范分支上加一个宽松的文本上界 `created_at COLLATE "C" <= 规范(⌊cursor⌋秒)` 作为可走索引的超集，外层原条件复查，结果精确。这与现有 PG 和 SQLite 各取 `limit+1` 再合并的做法相同。估算超级管理员 366 天列表语句 627 ms → 个位数 ms；聚合语句不变，整请求约 720 ms。按其他字段排序或带筛选时不下推。

### 5.4 不做的事

- 不做预聚合：来源表由 Python 控制面和 TS 重写共同写入，没有变更日志；在 Python 建的表上加触发器会改动旧服务的写入路径。超级管理员 366 天的聚合仍需读区间内全部行，按基线约 0.7 s（D7）。
- SQLite `operations` 一侧不动。

## 6. 验证计划

### 6.1 一致性（属性测试）

沿用 `api/tests/split/dashboard-reference-equivalence.property.test.ts`、`dashboard-rollup-invariant.property.test.ts` 的方式（fast-check，临时库）。

- **用户审计**：随机生成审计记录与操作序列（插入、供应商同步更新、迟到关联写 `link_evidence`、`reconciled_to`、清理删除、构建若干小时、投影若干批）。每一步之后对随机 scope（超级管理员 / 租户 × 有无风险档案）、随机对齐周期（1–90 天，含今天和未来的结束日）、随机 `q`、`risk`、`page`、`page_size`，比较新路径与 `legacyReadAuditUsers` 的完整返回值，逐字段 `deepStrictEqual`，并比较 `JSON.stringify` 以覆盖键顺序和数值类型。导出同样与旧路径比较。生成器必须覆盖：
  - `account_id = ''`、`tenant_id IS NULL` 但 `account_id` 非空；
  - 实时护栏记录带 `high` 等级，作品检测带 `R1–R4`；
  - 发布审核的各种 `status`，含缺失和非字符串；
  - 同一单元跨小时、跨日的实时记录；
  - 同一记录内重复标签，`localeCompare` 为 0 的标签对；
  - 只有 R4 记录的用户日；
  - 窗口超出周期的 1 天、7 天周期；
  - 正在回填（`covered_from`）、版本回退、队列中有记录的小时；
  - 记录插入后、投影前被删除（3.6 第 4 条）。
- **构建不变量**：任意交错下，对每个可用小时，新表内容等于从快照内记录现算的结果（扩展 `dashboard-rollup-invariant`）。
- **内容留存**：随机三路数据与筛选组合（每个筛选单独和组合、页码越界、本地示例模式），新旧 `list` 结果逐字段相等。
- **审计区间**：随机 `created_at`（规范、`''`、`NULL`、带毫秒或偏移的非规范文本）、随机 `from/to/as_of`（含毫秒）、代理商与超级管理员、各排序字段与方向、游标翻页到底，新旧响应相等，翻页不重不漏。

### 6.2 回归

- 现有 `users` 相关 split 测试、看板预聚合全部测试（构建、触发器、日表迁移、Live 区间 SQL）必须继续通过，证明看板不受用户部分影响。
- 0048 迁移测试：更新 `link_evidence` 递增 revision 并入队；其余字段行为与 0039 相同。
- 0049 迁移测试：新表、版本列默认 0，看板标记不变。
- service-admin：现有审计区间、`connection-pagination` 等测试，加 010 迁移测试。

### 6.3 基准

- 扩展 `api/tests/bench-pagination.local.ts` 的 PG9：周期改为北京 0 点对齐；先跑完投影和全部小时构建，再测新旧路径；记录每条语句、读取行数、`user_days` 等新表行数和体积、构建耗时。
- 规模：150 万条（基线分布：10 万账号，稀疏）与 1,500 万条（10 万账号，稠密）。另加 1,500 万条、1 万账号一组，用来看账号数的影响。1,500 万条临时库按基线 150 万条 3.6 GB 线性估算约 36 GB，能否在本机跑见 D9。
- 内容留存：现有三个场景，加每类筛选各一个。
- 审计区间：`sa/tests/bench-pagination.local.ts` 现有五个场景，加带毫秒 `as_of`、带游标翻页、按 `action` 排序。

## 7. 任务清单

每项一个 commit。迁移编号：业务库 `api/src/data/cases/migrations.ts` 当前到 0047；core 组件到 v16，product 组件到 v17（`api/src/data/migrations/manifest.ts`）；service-admin 到 009。

| # | 组件 | 内容 | 迁移 | 依赖 |
| --- | --- | --- | --- | --- |
| U1 | xinyuzhou-api 测试 | 用户审计特征测试与属性测试生成器，固定旧路径输出；把 `readAuditUsers` 改名为 `legacyReadAuditUsers` 并保留原实现，导出 SQL 片段（文本不变） | — | — |
| U2 | 业务库 | revision 覆盖 `link_evidence`，带迁移测试 | 0048 | — |
| U3 | 业务库 | 用户审计预聚合表与 `users_rollup_version` 列，带迁移测试 | 0049 | U2 |
| U4 | xinyuzhou-api 数据层 | Rollup_Builder 构建用户部分、候选并入用户版本、日重写，带构建不变量属性测试 | — | U3 |
| U5 | xinyuzhou-api 数据层 + 配置 | 划分函数参数化，`readAuditUsers` 新路径与回退，与 U1 的属性测试对照；加运行时开关 `AUDIT_USERS_FORCE_LEGACY`（D4） | — | U1、U4 |
| U6 | xinyuzhou-api 数据层 | `readAuditUserExport` 新路径与属性测试；复用 U5 的 `AUDIT_USERS_FORCE_LEGACY`，不另设开关 | — | U5 |
| U7 | xinyuzhou-api 测试 | 基准扩展与结果记录（文档 commit 单独） | — | U6 |
| U8（可选） | 业务库 | 详情索引 `(tenant_id, account_id, request_time DESC, id)`，先补测详情基线 | 0050 | D5 |
| U9（可选） | 业务库 + 数据层 | 日区段表 | 0050 或 0051 | U7、D1 |
| P1 | xinyuzhou-api 测试 | 内容留存 `list` 特征测试与属性测试 | — | — |
| P2 | xinyuzhou-api 数据层 | 计数与取页合成一条语句 | — | P1 |
| P3 | xinyuzhou-api 数据层 | 窄投影 | — | P2 |
| P4 | xinyuzhou-api 测试 | 内容留存基准记录 | — | P3 |
| A1 | service-admin 测试 | 审计区间特征测试与属性测试（非规范时间、毫秒边界、游标） | — | — |
| A2 | service-admin | 来源表部分索引 | 010 | D6 |
| A3 | service-admin 数据层 | 范围谓词拆分支 | — | A1、A2 |
| A4（可选） | service-admin 数据层 | 列表按来源 top-N | — | A3 |
| A5 | service-admin 测试 | 审计区间基准记录 | — | A3 |
| Doc | docs | 每组完成后更新 `BACKEND_ARCHITECTURE_TODO.md` 的 PG9 | — | 各组 |

三组可以并行。U4 改动看板构建器，必须在看板全部测试通过后再合入。

## 8. 待决策事项

以下各项已由用户决定（2026-12-26）。每项先列原问题，再写结论。

- **D1 用户列表的代价目标**：第一阶段做到"与记录数脱钩、与活跃 (账号, 日) 对数成正比"，10 万账号 30 天估算 1–2 s，达不到 12–35 ms。可选：接受第一阶段；U7 实测后再做日区段表（U9）；或另议产品口径（例如限制可选区间或排序方式），后者会改变业务行为，需要你明确授权。
  - **结论（2026-12-26）**：接受第一阶段。用户审计的耗时与记录数无关，但仍随区间内 (账号, 北京日) 对数增长，估算 1–2 s。日区段表（U9）暂不做，U7 基准出来后再评估。不改产品口径。
- **D2 Live 小时读审计表还是投影表**：推荐读审计表。投影表加列要升 `PROJECTOR_VERSION` 并全表回填，回填期间看板退回旧路径，但 Live 读取更快。高峰小时 Live 估算可达 0.6 s。
  - **结论（2026-12-26）**：按推荐。Live 小时直接读审计表，不给投影表加列，不升 `PROJECTOR_VERSION`。
- **D3 用户部分的版本**：推荐 `rollup_hours` 加独立的 `users_rollup_version`，用户部分升级不会让看板全部小时失效。另一种是共用 `ROLLUP_VERSION`，结构更简单，但每次升级都要重建看板全部小时（1,000 万条约 512 s）。
  - **结论（2026-12-26）**：按推荐。`rollup_hours` 加独立的 `users_rollup_version`（U3，迁移 0049），用户部分升级不影响看板各小时。
- **D4 是否加运行时开关强制旧路径**：旧函数保留作测试参照；是否再加环境变量，用于上线初期出现差异时切回，需要你定。
  - **结论（2026-12-26）**：加运行时开关。变量名 `AUDIT_USERS_FORCE_LEGACY`，属于 U5，U6 导出共用同一个开关。
    - 命名依据：`xinyuzhou-api/src/runtime/config.ts` 中审计相关设置用 `AUDIT_` 前缀、不带服务名，如 `AUDIT_DASHBOARD_TOTAL_CAP`（`:15`）、`AUDIT_RETENTION_DAYS`（`:68`）、`AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS`（`:74`）；`readAuditUsers` 对应 `AUDIT_USERS`。
    - 取值：未设置或 `0` 走新路径；`1` 强制 `legacyReadAuditUsers` 与旧导出语句；其他值启动时报错，与该文件对其他设置的严格校验一致（如 `:33-34`、`:9-10`）。
    - 只由 business-admin 读取，与 `dashboardTotalCap`、`projectorIdle` 相同（`:70`、`:73`）。改值需重启进程，不做热切换。
    - 范围：只影响 `readAuditUsers` 与 `readAuditUserExport`。`readAuditUser` 不改语句，不受开关影响。开关打开时预聚合构建照常运行，切回新路径不需要重建。
- **D5 详情索引**：是否给 `security_audit_records` 加 `(tenant_id, account_id, request_time DESC, id)`。读详情更快，代价是审计写入多维护一个索引。建议先测详情基线。
  - **结论（2026-12-26）**：按推荐。先补测 `readAuditUser` 详情基线，再决定是否做 U8；现在不加索引。
- **D6 `platform.*` 索引归属与列类型**：索引由 service-admin 迁移 010 添加，还是交给 Python 控制面；同时核实生产库各来源表 `created_at` 的实际类型。与 PG3 第 7 项一起定。
  - **结论（2026-12-26）**：按推荐。索引由 service-admin 迁移 `010-platform-audit-time-indexes.sql` 添加（A2），不改 Python 控制面。010 先在本地实施。
  - **上线检查**：上线前核实生产库五张来源表 `created_at` 的实际列类型。是 `timestamptz` 的表不拆分支，改用普通索引（5.2 节末）；核实前不得在生产库执行 010。
- **D7 审计区间超级管理员长区间**：接受聚合仍随区间内行数增长（366 天约 0.7 s），不做预聚合。
  - **结论（2026-12-26）**：按推荐。接受聚合随区间内行数增长，366 天估算约 0.7 s，不做预聚合。
- **D8 内容留存计数**：接受计数仍随行数线性增长，不做计数缓存。
  - **结论（2026-12-26）**：按推荐。接受计数随行数线性增长，不做计数缓存。
- **D9 基准规模**：1,500 万条临时库估算约 36 GB，是否在本机跑；不行则在 150 万条上用 `SCALE` 和账号数调出稠密分布，再按读取行数外推。
  - **结论（2026-12-26）**：不跑 1,500 万条。在较小规模上把分布调到接近目标密度，再外推。方法：
    1. 目标密度：1,500 万条、10 万账号、30 天，即每账号每天约 5 条，几乎每天活跃。
    2. 缩小账号数、保持密度：用 150 万条、1 万账号、30 天（每账号每天约 5 条），每个 (账号, 北京日) 的记录数、标签与风险等级分布与目标相同。另跑 150 万条、10 万账号（基线稀疏分布）作对照。
    3. 记录每条语句的读取行数、`user_days` 等新表行数、耗时。用户部分的主要变量是 (账号, 北京日) 对数，稠密组约 30 万对，目标约 300 万对。
    4. 外推：再跑 0.25 万、0.5 万、2 万账号三组（同密度，记录数按比例为 37.5 万、75 万、300 万条），连同 1 万账号组得到"耗时—对数"的四个点（7.5 万–60 万对），按线性拟合外推到 300 万对。最大一组按基线 150 万条 3.6 GB 线性估算约 7.2 GB。Live 部分按每小时记录数单独外推，总览按可用小时数 × 单元数外推，三部分相加。
    5. 若拟合点明显偏离线性（如排序开始落盘），在报告中标出拐点，外推只用拐点之后的点，并注明误差范围。所有外推数字标为估算。
- **D10 0048 的副作用**：`link_evidence` 变化会让看板多投影一次，投影结果不变。确认可以接受。
  - **结论（2026-12-26）**：按推荐。接受 `link_evidence` 变化触发的额外投影，投影结果不变。

## 9. U7 实测（2026-12-26）

范围：`readAuditUsers` 新路径（方案 A：用户哈希分组、加权活跃天、事务内 `work_mem` 64MB，`af99cd99`）。脚本 `tests/bench-audit-users.local.ts`（`1a09258f`），本节没有改 `src`、脚本和迁移。原始数据在 `.runtime/audit-users-bench/`：本节五组用 `u7b-a2500`、`u7b-a5000`、`u7b-a10000`、`u7b-a20000`、`u7b-sparse-a100000`；首轮 `u7-dense-a2500/5000/10000` 另存，用来看重复测量的差别。以下外推和估算都标明是估算。

### 9.1 测试条件

- 机器：Apple M6，12 核，24 GiB；PostgreSQL 18.3（Homebrew，本机回环）；`shared_buffers` 128MB，服务端 `work_mem` 4MB，`hash_mem_multiplier` 2，`max_connections` 100。
- 本节（改写后）：每个临时库 `jit=off`、`max_parallel_workers_per_gather=0`（脚本用 `ALTER DATABASE` 设置，单连接串行），`SKIP_LEGACY=1`，每个读用例预热 1 次后取 3 次中位数。用 `env -i` 清空环境后运行。2 万与 10 万账号两组开始时本机 1 分钟负载平均 1.2、1.8，测量期间没有其他测试；0.25 万、0.5 万、1 万三组（`u7b-*`）开始时 1 分钟负载平均 7.3、5.5、3.8（5 分钟 11.3、10.0、7.9），当时机器上还有其他任务，所以前三组的绝对耗时可能略高。
- 改写前（设计 D9 的第一批数据，`dense-a*.json`、`sparse-a100000.json`）：`jit=on`、`max_parallel_workers_per_gather=2`，新路径是改写前的语句，旧路径是直接读审计表。
- **两批条件不同**：改写前后的耗时之比同时包含"语句改写"和"jit/并行度改变"两个因素，不能当作改写本身的收益。只有 1 万账号一组在改写后的条件下同时测了旧路径（`u7-dense-a10000`，1 次）：16.1 s，对应新路径 226 ms，约 71 倍；两条路径返回的 JSON 一致。
- JSON 里的 `postgres` 字段是集群默认值（`jit=on`、并行度 2），不反映各库的 `ALTER DATABASE` 设置；以本节条件为准。
- 数据分布同 D9：30 个北京日、每个 (账号, 日) 有 5 条记录（稠密），10 万账号一组为每账号每天 0.5 条（稀疏）；记录中约 1/3 是 realtime、1/10 未关联账号，所以有记录的关联账号数约为账号总数的 9/10。

### 9.2 改写前后对比（30 天、超级管理员、第 1 页）

| 组 | 账号 | 记录 | (账号, 日) 对 | 改写前新路径（jit 开、并行 2） | 改写后新路径（jit 关、并行 0） | 比值 | 旧路径（直读，jit 开、并行 2） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 稠密 | 0.25 万 | 37.5 万 | 6.75 万 | 182 ms | 58.4 ms（首轮 59.2） | 3.1 | 3.76 s |
| 稠密 | 0.5 万 | 75 万 | 13.5 万 | 402 ms | 116.5 ms（首轮 125.6） | 3.5 | 8.11 s |
| 稠密 | 1 万 | 150 万 | 27 万 | 883 ms | 229.8 ms（首轮 226.1） | 3.8 | 18.7 s（改写后条件 16.1 s） |
| 稠密 | 2 万 | 300 万 | 54 万 | 2.72 s | 447.8 ms | 6.1 | 37.9 s |
| 稀疏 | 10 万 | 150 万 | 135 万 | 7.02 s | 786.6 ms | 8.9 | 20.8 s |

- 改写后的语句数为 6（带风险档案 7，租户 5，导出 3），旧路径为 15–16 条。
- 同一组两轮测量相差 ≤ 8%（0.5 万组 116.5 与 125.6 ms）。拟合用 `u7b-*` 一轮。
- 改写前 2 万账号一组是 2.72 s，高于线性（1 万组的 2 倍为 1.77 s），改写后随 (账号, 日) 对数近似线性增长。差别的原因没有拆开（jit、并行度、哈希落盘都可能），不下结论。

### 9.3 五组数据（改写后新路径）

主语句是 `ud AS NOT MATERIALIZED` 那条（分组、总览、趋势一次算出）。落盘按 `EXPLAIN (ANALYZE, BUFFERS)` 判断，包括排序 `Disk`、哈希 `Disk Usage`、`Storage: Disk`、`temp read/written`。内存是计划里各节点读数的相加，CTE 被多处引用时重复计入，是上界。

| 项 | 0.25 万 | 0.5 万 | 1 万 | 2 万 | 10 万（稀疏） |
| --- | --- | --- | --- | --- | --- |
| 记录数 | 37.5 万 | 75 万 | 150 万 | 300 万 | 150 万 |
| (账号, 日) 对 | 67,500 | 135,000 | 270,000 | 540,000 | 1,350,000 |
| `user_days` 行 | 82,500 | 165,000 | 330,000 | 660,000 | 1,350,000 |
| 列表 30 天，中位数 | 58.4 ms | 116.5 ms | 229.8 ms | 447.8 ms | 786.6 ms |
| 其中主语句（64MB，3 次中位数） | 52.3 ms | 108.2 ms | 221.7 ms | 438.2 ms | 760.7 ms |
| 语句数 | 6 | 6 | 6 | 6 | 6 |
| 64MB 下主语句落盘 | 无 | 无 | 无 | 无 | 无 |
| 4MB（服务端默认）下主语句 | 55.2 ms，无落盘 | 108.0 ms，无落盘 | 596.5 ms，排序落盘 23.4MB | 1,345 ms，排序落盘 46.8MB | 2,951 ms，排序落盘 95.5MB，哈希、CTE 也落盘 |
| 32MB / 128MB 下主语句 | 52.9 / 52.6 ms | 108.7 / 108.5 ms | 221.8 / 221.3 ms | 439.6 / 440.1 ms | 759.9 / 777.6 ms |
| 内存节点（排序/哈希/元组存储） | 8/9/15 | 8/9/15 | 8/9/15 | 8/9/15 | 8/9/15 |
| 节点峰值相加（64MB） | 2.8 MB | 4.9 MB | 9.2 MB | 17.8 MB | 76.3 MB |
| 单个节点最大（64MB） | 0.8 MB | 1.5 MB | 3.0 MB | 6.0 MB | 24.0 MB（哈希） |
| 7 天 / 1 天 | 38.2 / 24.3 ms | 65.3 / 46.2 ms | 124.7 / 85.4 ms | 246.0 / 175.0 ms | 466.8 / 254.7 ms |
| 租户 t1，30 天 | 13.9 ms | 19.4 ms | 29.0 ms | 47.5 ms | 99.0 ms |
| 导出 30 天（limit 5000 / 10 万） | 48.7 / 48.2 ms | 79.9 / 76.9 ms | 93.4 / 153.9 ms | 174.7 / 303.9 ms | 422.0 / 949.8 ms |
| `user_days` 表加索引体积 | — | — | 44.9 MB | 83.2 MB | 182.0 MB |
| 离线回填（投影 + 预聚合） | 42.9 s | 75.4 s | 142.7 s | 359.2 s | 158.8 s |

要点：

- 64MB 下五组主语句都不落盘。4MB 下 1 万账号起排序落盘，耗时是 64MB 的 2.7 倍（1 万）、3.1 倍（2 万）、3.9 倍（10 万），这是保留 64MB 的依据。32MB 的耗时与 64MB 相同（五组差别在测量误差内）。
- 0.5 万组的落盘信息已补齐：64MB 和 4MB 都没有落盘，计划里没有 temp 读写。
- 带风险档案的 `risk=realtime` 列表比普通列表多 1 条语句，耗时差 −1 到 +12 ms（0.25 万 70.0 ms，2 万 450.3 ms，10 万 792.0 ms）。
- 每对成本不是常数：稠密四组 0.865、0.863、0.851、0.829 µs/对，稀疏组 0.583 µs/对。稠密组的 `user_days` 行比对数多 22%（同一天既有 R4 行又有非 R4 行的账号有两行，计划里每个 R4 行做一次相关子查询），稀疏组每对只有一行。按 `user_days` 行数算：0.708、0.706、0.696、0.678（稠密），0.583（稀疏）µs/行。
- 计划里的时间分布（2 万组，`EXPLAIN ANALYZE` 下总计 519 ms）：对 `user_days` 的 3 次读取分别用于用户汇总（约 200 ms，主要是把 66 万行哈希聚合成 1.8 万个用户）、每日活跃用户数（约 260 ms，其中相关子查询对 12 万个 R4 行逐行做索引探测）、窗口对比（约 48 ms）。

### 9.4 外推到 300 万对

目标：10 万账号、30 天、每账号每天约 5 条，即约 300 万个 (账号, 北京日) 对。目标的分布与稠密组相同，所以主外推用稠密四组；稀疏组用来检验账号数的影响。

**方法**：最小二乘 `t = a + b × 对数`（脚本 `.runtime/audit-users-bench/u7-fit4.py`、`u7-fit5.py`，内存节点统计为 `u7-mem.py`，都不入库），预测区间用 t 分布 95%（自由度 = 点数 − 2）。

| 拟合 | 系数 | R² | 300 万对 | 95% 预测区间 |
| --- | --- | --- | --- | --- |
| 线性，稠密四组 | 4.9 ms + 0.8225 µs/对 | 0.99984 | 2,472 ms | 2,385–2,559 ms |
| 线性，稠密后三组 | 7.5 ms + 0.8165 µs/对 | 0.99991 | 2,457 ms | 2,186–2,728 ms |
| 对数-对数，稠密四组 | `t = 0.00109 × 对数^0.980` | 0.99994 | 2,417 ms | 2,242–2,605 ms |
| 线性，五组全部 | 63.8 ms + 0.559 µs/对 | 0.97053 | 1,740 ms | 1,244–2,236 ms（不采用） |
| 对数-对数，五组全部 | 指数 0.882 | 0.99048 | 1,793 ms | 1,031–3,119 ms（不采用） |
| 两变量 `a + b×对 + c×账号`，五组 | b = 1.066 µs/对，c = −0.0066 ms/账号 | 五点 3 参数，只作参考 | 2,545 ms（10 万账号） | — |

**稠密四组线性拟合的残差**：

| 组 | 对数 | 实测 | 拟合 | 残差 |
| --- | --- | --- | --- | --- |
| 0.25 万 | 67,500 | 58.4 ms | 60.5 ms | −2.1 ms（−3.5%） |
| 0.5 万 | 135,000 | 116.5 ms | 116.0 ms | +0.5 ms（+0.5%） |
| 1 万 | 270,000 | 229.8 ms | 227.0 ms | +2.8 ms（+1.2%） |
| 2 万 | 540,000 | 447.8 ms | 449.1 ms | −1.3 ms（−0.3%） |

残差标准差 2.6 ms。稠密四组呈线性，没有拐点，也没有排序落盘（64MB 下）。

**结论与误差范围**：

- 估算 **2.4–2.5 s**。统计预测区间为 ±0.09 s（四点）到 ±0.27 s（后三点）。
- 统计区间没有包含的因素：最大测量点是 54 万对，外推到 300 万对是 5.6 倍；`user_days` 在 300 万对时约 3.7M 行、约 460 MB（按 2 万组 126 字节/行），超过本机 `shared_buffers` 128MB，读取走操作系统缓存（稀疏组的 182 MB 已有这种情况，没有出现拐点，每对成本还更低），没有测到真正读盘；每对成本在稠密组内随规模略降（0.865 → 0.829 µs），外推偏保守。
- 稀疏组检验：稠密线性在 135 万对处预测 1,115 ms，实测 787 ms（低 29%）。账号数从 2 万到 10 万没有额外代价（两变量拟合的账号系数为负），代价主要由 `user_days` 行数和 R4 行数决定。所以稠密线偏保守，而不是偏乐观。
- 按以上判断，把可信范围放宽到 **2.1–2.8 s**（±15%，判断值，没有统计依据）。
- 五组全部线性拟合的残差最大 −74%（0.25 万组），因为稀疏与稠密两种密度的每对成本不同，这个模型不成立，不采用。
- 这里只是用户部分的 6 条语句。总览读取行数 = 可用小时数 × 单元数，实测 2 万组总览 8,642 行，已包含在 6 条语句里。Live 见 9.7。

### 9.5 `work_mem` 64MB 对连接预算的影响

- **不改变连接数**。`SET LOCAL work_mem` 只在 `readAuditUsers`、`readAuditUserExport` 的只读事务内生效（`users-rollup.ts:28,270,301`），事务结束恢复服务端默认 4MB；`readAuditUser` 和其他读写不受影响。连接预算仍按 `HIGH_CONCURRENCY_PLAN_20261221.md` 第三节：单套部署约 55 个，Admin_Pool 8 个时约 59 个；生产 `max_connections` 未记录，需要运维确认（默认 100）。
- 主语句有 32 个会用 `work_mem` 的计划节点：8 个排序、9 个哈希（上限为 `work_mem × hash_mem_multiplier` = 128MB）、15 个元组存储（CTE 和 Materialize）。
- **理论上限**（每个节点都用满，不会发生）：每条语句 8 × 64 + 9 × 128 + 15 × 64 = 2,624 MB；Admin_Pool 8 个连接同时执行：20.5 GiB。
- **按数据量估算的最坏值**：节点大小取决于数据量，不取决于上限。10 万账号的计划里 26 个节点不足 100 KB（30 天内各日、各单元的小聚合和排序）。随账号数增长的只有 6 个读数：2 个哈希聚合（24.0 MB、12.0 MB）和 4 个 CTE 存储读数（各 9.9 MB，来自 `pu`、`grouped` 两个 CTE，多处引用时重复计入；若各 CTE 只存一份，相加约 56 MB）。节点峰值相加 76.3 MB。随账号数线性增长，约 0.8 KB/账号；目标分布与 10 万稀疏组的账号数相同，所以按同一个数。
  - 8 个连接同时执行用户列表：约 8 × 76 MB = 610 MB（估算，上界，因为同一语句里的节点不会全部同时活跃）。
  - 账号数增长到 50 万：约 380 MB/条，8 个连接约 3 GB。单个哈希节点要到约 53 万账号才会碰到 128MB 上限。
- **对照 `shared_buffers`**：`work_mem` 是各后端自己的私有内存，不占 `shared_buffers`。本机 `shared_buffers` 128MB、内存 24 GiB：610 MB 相当于 `shared_buffers` 的 4.8 倍，占内存 2.5%。一般生产配置把 `shared_buffers` 设为内存的 25% 左右：8 GiB 的数据库主机约 2 GiB，610 MB 占内存的 7.4%；4 GiB 主机占 15%。生产的内存、`shared_buffers`、`max_connections` 没有记录，上线前需要运维确认。
- **结论**：按实测数据量，64MB 对 8 个连接的内存影响在 1 GiB 以内，可以接受，不需要为此改连接数。32MB 在五组上与 64MB 一样快，节点上限减半（理论上限 10.2 GiB）；10 万账号的最大节点 24MB 低于 32MB × 2 = 64MB，所以降到 32MB 在目标账号数下不会落盘。是否降到 32MB 见 9.8。
- 没有测到的：后端进程 RSS（PostgreSQL 释放内存后进程内存不一定立刻归还系统）、8 个连接同时执行时的 CPU 争用（本节全部是单连接串行）。8 s 读超时对应 2.5 s 的单次耗时有 3.2 倍余量，同时执行时的余量没有测。

### 9.6 是否达到 D1 的估算（1–2 s）

**没有达到。** 300 万对估算 2.4–2.5 s（可信范围 2.1–2.8 s），超出 D1 的上限 2 s 约 0.4–0.5 s。3.10 对同一场景估算的是 1.5–2.5 s，实测落在这个区间的上沿。仍在 8 s 读超时之内（余量约 3.2 倍）。

实测比 3.10 的依据（C21 的 0.6 µs/行）略高：每对 0.83 µs，每 `user_days` 行 0.68 µs，差别主要来自 R4 行的相关子查询和三次读取 `ud`。

### 9.7 其他实测发现

- **Live 小时的耗时没有被这次数据确认，也不能说明它落在 3.10 的 50–600 ms 估算内。** 基准里的 6 条语句都是 `live_hours=0`（全部小时已构建）。脚本另测了"整个区间都当 Live"（投影状态设为旧版本，一遍扫描审计表）：0.25 万 / 0.5 万 / 1 万 / 2 万 / 10 万稀疏五组，1 天为 0.40 / 0.80 / 1.67 / 3.64 / 3.07 s，7 天为 0.47 / 1.01 / 2.12 / 4.57 / 4.01 s，30 天为 1.07 / 2.06 / 4.52 / 9.50 / 8.52 s。1 天和 7 天的耗时接近，不随区间内记录数线性增长（2 万组 1 天 10 万条、7 天 70 万条，3.64 s 对 4.57 s）；同样 150 万条，1 万账号 1 天 1.67 s，10 万账号 3.07 s。说明有一部分与区间内记录数无关的成本，来源没有查（没有看这几条语句的计划）。按 1,500 万条/30 天（约 2.1 万条/小时）的流量，Live 只有 1–2 小时、不超过约 4.2 万条；若上面那部分成本在小范围内依然存在，Live 可能在 6 条语句之外再加 1–3 s，使总耗时超过 9.4 的 2.4–2.5 s。这是没有验证的风险，见 9.8 的 F。
- 离线回填（投影加预聚合）约 8.4–9.4k 条/s：2 万组 300 万条用 359 s，10 万稀疏组 150 万条用 159 s。

### 9.8 待用户决定

D1 在 2026-12-26 的结论是"接受第一阶段，U9 暂不做，U7 出来后再评估"。U7 的结果是估算 2.4–2.5 s，超出 D1 的 1–2 s，所以需要用户在以下几项里决定。**以下全部没有实施，收益是估算，没有验证。**

| 选项 | 内容 | 收益估算（300 万对） | 代价 | 状态 |
| --- | --- | --- | --- | --- |
| 接受现状 | 不再改动 | 0；2.4–2.5 s，低于 8 s 读超时 3.2 倍 | 无 | 待用户决定 |
| A. 调整查询 | 去掉"每日活跃用户数"和"窗口对比"对 `user_days` 的重复读取与相关子查询：权重 `d` 改为一次反连接或窗口计算，或把 `ud` 物化一次。2 万组计划里每日活跃用户数一项约 260 ms，占 519 ms 的一半 | 约 −30%–40%，2.4–2.5 s → 1.5–1.7 s | 只改语句，不改表、迁移；已有的 U1/U5 属性测试覆盖结果一致性，但要重跑基准。把 `ud` 物化会让约 370 万行（按每行约 100 字节估算约 370 MB）超过 64MB 落盘，所以倾向于改权重算法，不倾向物化 | 待用户决定 |
| B. U9 日区段表 | 设计 3.10 的按 2 的幂对齐区段表，读取行数降为约 1/4 | 约 −60%–75%，2.4–2.5 s → 0.6–1.0 s（按读取行数比例，没有考虑区段合并成本） | 新表、迁移 0050 或 0051、区段重写与清理、Rollup_Builder 每个日多写最多 7 个区段，回填时间增加；工作量最大 | 待用户决定 |
| C. 调整产品口径 | 限制用户列表可选区间（例如最长 7 天）或排序方式 | 7 天约为 30 天的 55%：1.3 s 左右；1 天约 39%：0.95 s 左右（按 2 万组 246 / 175 ms 对 448 ms 的比例） | 改变业务行为，需要用户明确授权；收益不如 A，没有 A、B 的工程风险 | 待用户决定 |
| D. `work_mem` 降到 32MB | `READ_WORK_MEM` 改为 32MB | 不改耗时；理论内存上限减半，10 万账号下仍不落盘 | 账号数超过约 27 万（哈希聚合）到 32 万（CTE 存储）时开始落盘 | 待用户决定 |
| E. 用默认设置再测一次 | 本节是 `jit=off`、并行度 0。生产默认是 `jit=on`、并行度 2，改写后的路径没有在这个条件下测过 | 未知，可能更快也可能因 jit 编译更慢 | 约 7 分钟（2 万组）| 待测，不需要用户决定，下一轮 U7 补测 |
| F. 补测 Live 小时 | 在"最后 1–2 小时未构建"的真实状态下测用户列表（`live_hours` 为 1–2），并看 Live 那条语句的 `EXPLAIN (ANALYZE, BUFFERS)`，查明 9.7 里与记录数无关的成本 | 未知；若固定成本存在，可能占 1–3 s，比 A 的收益还大 | 需要给基准脚本加一个"保留最近 N 小时不构建"的开关，约半天 | 待测，不需要用户决定，下一轮 U7 补测 |

我的倾向（不是决定）：先做 F，确认 Live 的实际成本；再做 A，因为只改语句，不增加维护代价；A 之后仍超出再考虑 B。C 需要业务口径授权，D 收益小。

## 10. 查询调整与 Live 补测（2026-12-26）

### 10.1 范围与条件

- 本节两项：Live 补测（9.8 的 F，同时覆盖 E 的"生产默认的 jit、并行度"）和方案 A（9.8 的 A）。改动在两个提交里：`f0993308`（Live 补测中发现的问题的修复，`users-rollup.ts` 的区间读取）和 `8bb8c2db`（查询调整，同一文件的主语句，加测试里的标记与新增的 130 天测试）。基准脚本 `tests/bench-audit-users.local.ts` 的改动在 `64bc9e73`（LIVE 场景、两套 planner 设置、同一次运行里对比多个版本的语句）。
- 机器、PostgreSQL 版本与参数同 9.1（Apple M6、12 核、24 GiB，PostgreSQL 18.3，`shared_buffers` 128MB，服务端 `work_mem` 4MB）。本节开始时本机只有这一项基准在跑（`ps` 无其他 bench、测试进程）。各组 JSON 里的 `loadavgAtStart` 是启动时的 1 分钟负载，含上一组刚结束的余量：复测五组 1.5–3.1，Live 补测 1.9（`serial`）和 1.7（`prod`）。
- **两套 planner 条件**：`serial` 是 `ALTER DATABASE … SET jit=off, max_parallel_workers_per_gather=0`（同 9.1）；`prod` 是不做这两个设置，即服务端默认 `jit=on`、`max_parallel_workers_per_gather=2`（本机 `max_parallel_workers=8`）。复测五组是同一个库、同一批数据先后在两套条件下读（读之间换连接池，让新连接带上库级设置）；Live 补测的两套条件是两次运行，数据按同一规则生成、各自构建，表行数相同。
- **语句的三个版本在同一次运行里对比**（基准的 `READERS`，依次读同一个库、同一个条件）：
  - `before`：U7 的语句（`af99cd99` 的 `users-rollup.ts`，即 `f0993308` 之前）；
  - `mid`：`f0993308` 的 Live 修复之后、`8bb8c2db` 查询调整之前；
  - `new`：当前（`8bb8c2db`）。
  
  `before`、`mid` 是未入库的临时副本，内容与对应提交的文件逐字相同，只供基准读取，不提交。没有拿本节的数字和 9.2 的数字直接相比（那一次的机器负载不同）。
- **重复次数**：每个用例预热 1 次后取中位数。复测五组（10.4）取 5 次（JSON 里 `runs: 5`）；Live 补测（10.2）取 3 次（`runs: 3`）。语句明细是最后一次的。每组数据跑完立即由基准删库。
- 复测五组的数据分布同 9.1：30 个北京日，稠密组每 (账号, 日) 5 条，10 万账号一组每账号每天 0.5 条。**Live 补测的数据**不同：1 万账号、150 万条、30 天，记录结束于当前 UTC 小时之前 1 小时，周期是生产的周期（到次日北京 0 点结束），所以当前小时和当天余下的小时（本次共 9 个）都是 Live。

### 10.2 Live 补测（9.8 的 F）

原始数据：`.runtime/audit-users-bench/u10-live-a10000-final.json`（`serial`，每个读与直读比较）和 `u10-live-a10000-prod.json`（`prod`，`SKIP_LEGACY=1`，没有与直读比较），不入库。

**状态**（`bench-audit-users.local.ts:108-114` 的注释，`:162-170` 依次造出，每个状态在前一个之上累加）：

| 状态 | 内容 | Live 小时 | Live 区间内记录（2,083 / 21,000 / 133,000 条每小时） |
| --- | --- | --- | --- |
| 0 | 当前小时和当天余下的小时都没有记录 | 9 | 0 / 0 / 0 |
| 1 | 当前小时有 `size` 条记录，已投影 | 9 | 2,083 / 21,000 / 133,000 |
| 2 | 再加刚结束的一个小时有 `size` 条记录，还没有构建（Rollup_Builder 下一次运行前的状态） | 9 | 4,166 / 42,000 / 266,000 |
| 3 | 再加一个已构建小时有变更日志行（记录被更新并投影，没有重建），另一个已构建小时有待投影记录（被更新，没有投影），各改 50 条（`:168-169`） | 11 | 8,333 / 46,167 / 270,167 |

`size` 取三个规模：2,083 条每 Live 小时（本组数据 150 万条/30 天的均摊值）、21,000 条（1,500 万条/30 天，9.7 用的流量）、133,000 条（峰值）。状态 3 的 Live 区间是三段（`03:00–04:00`、`05:00–06:00`、`07:00–16:00` UTC），可用小时从 711 个降到 709 个。

正确性：`serial` 下 3 个规模 × 4 个状态 × 8 个用例共 96 个读，其中 60 个与直读逐字比较（JSON 文本相等），全部相等；其余 36 个（7 天、租户 30 天和 7 天）只计时（脚本 `:154` 的条件）。`prod` 没有比较。

**发现并修复的问题（`f0993308`）**。预聚合表（小时、日、总览、标签、实时单元）原来与 `unnest(lo, hi)` 做范围连接。区间只有一段时计划正常；有两段以上（周期中间有脏小时或待投影小时，即状态 3）时，计划把整张 `user_hours` 顺序读出并物化（96 MB，落盘），每段再扫一遍。修复后每段是一个带自己参数的 `UNION ALL` 分支，与 Live 记录的 `liveFrom` 同一做法，超过 `MAX_LIVE_RANGE_BRANCHES`（512）段仍用数组连接（`users-rollup.ts:60-75` 的 `liveFrom`、`rangeFrom`）。读取的行集合不变。下表是状态 3 下 `before` 与 `mid` 的差，也就是这个修复的效果（30 天超级管理员列表，ms）：

| 规模 | `serial` before | `serial` mid | `serial` new | `prod` before | `prod` mid | `prod` new |
| --- | --- | --- | --- | --- | --- | --- |
| 2,083 | 879.5 | 264.0 | 87.4 | 431.7 | 268.4 | 158.7 |
| 21,000 | 955.1 | 342.5 | 124.9 | 556.9 | 398.3 | 176.9 |
| 133,000 | 1,406.5 | 780.7 | 374.2 | 1,028.2 | 866.2 | 438.7 |

状态 0–2 只有一段 Live 区间，`before` 与 `mid` 相差不超过 4 ms（例如 2,083 规模 `serial` 状态 0：248.4 与 252.1 ms）。状态 3 下 `before` 的主语句 867 ms，`mid` 254.7 ms（2,083 规模 `serial`）。其他用例同样受影响：2,083 规模状态 3 的导出 775.1 → 155.2 ms，租户 30 天 133.5 → 45.1 ms。生产的 `user_hours` 比本组大，`before` 的这部分成本按表大小增长。

**当前语句（`new`）在各状态下的耗时**（30 天超级管理员列表，第 1 页，中位数，ms；括号内是相对状态 0 的增量）：

| 规模 | 状态 | Live 区间记录 | `serial` | `prod` |
| --- | --- | --- | --- | --- |
| 2,083 | 0 | 0 | 90.5 | 87.0 |
| 2,083 | 1 | 2,083 | 86.2（−4.3） | 84.8（−2.2） |
| 2,083 | 2 | 4,166 | 88.2（−2.3） | 88.1（+1.1） |
| 2,083 | 3 | 8,333 | 87.4（−3.1） | 158.7（+71.7） |
| 21,000 | 0 | 0 | 78.6 | 88.8 |
| 21,000 | 1 | 21,000 | 98.5（+19.9） | 104.2（+15.4） |
| 21,000 | 2 | 42,000 | 120.1（+41.5） | 122.7（+33.9） |
| 21,000 | 3 | 46,167 | 124.9（+46.3） | 176.9（+88.1） |
| 133,000 | 0 | 0 | 78.6 | 78.1 |
| 133,000 | 1 | 133,000 | 214.5（+135.9） | 214.6（+136.5） |
| 133,000 | 2 | 266,000 | 381.4（+302.8） | 379.3（+301.2） |
| 133,000 | 3 | 270,167 | 374.2（+295.6） | 438.7（+360.6） |

2,083 规模的状态 0 比另两个规模高约 12 ms，其中第 2 条语句 13 ms（另两个规模 1.7–1.8 ms），见下文第 2 条语句的说明。`prod` 状态 3 的增量里有 55–70 ms 来自第 2 条语句，也见下文。

其他用例（`serial`，`new`，ms，状态 0 → 1 → 2 → 3）：

| 用例 | 2,083 | 21,000 | 133,000 |
| --- | --- | --- | --- |
| 列表 7 天 | 59.7 → 61.5 → 55.7 → 60.3 | 51.6 → 73.3 → 96.6 → 100.3 | 51.0 → 190.6 → 358.1 → 352.9 |
| 列表 1 天 | 57.2 → 59.5 → 53.8 → 58.1 | 49.2 → 70.9 → 94.4 → 97.8 | 49.0 → 194.4 → 359.8 → 350.5 |
| 租户 t1 30 天 | 33.1 → 32.5 → 24.2 → 26.3 | 24.5 → 27.4 → 31.7 → 32.5 | 24.2 → 48.0 → 80.7 → 83.0 |
| 风险档案 realtime 30 天 | 88.6 → 90.8 → 86.1 → 120.4 | 80.2 → 109.4 → 138.9 → 173.1 | 80.1 → 266.2 → 498.7 → 518.0 |
| 导出 30 天（上限 5000） | 77.9 → 77.1 → 71.7 → 74.7 | 68.5 → 84.9 → 102.4 → 105.7 | 68.6 → 175.3 → 306.7 → 299.9 |

**语句明细**。Live 场景下用户列表是 7 条语句（10.4 的非 Live 数据是 6 条，因为那里没有 Live 区间，第 6 条不发）。顺序见 `users-rollup.ts:285-299`：

1. 投影状态（`dashboardIndexServes`）；
2. 小时划分（`planDashboardHours`，`WITH hrs AS …`，返回区间段数）；
3. 审计设置（`start_at`、`watermark`）；
4. 主语句（`WITH live AS MATERIALIZED …`）：读 Live 区间的审计记录并与日表、小时表一起聚合，算汇总、分组、趋势和取页；
5. 当页用户的标签，读标签日表、标签小时表（`labelsOf` 的表部分）；
6. 当页用户在 Live 区间的记录，取原文在 Node 里算标签（`labelsOf` 的 Live 部分，`users-rollup.ts:251-272`，每次 1000 行分页）；
7. 未关联账号的最近 8 条记录（超级管理员）。

Live 的成本落在第 4 条和第 6 条（`serial`，`(ms, 行数)`，最后一次的读数）：

| 规模 | 状态 | 第 4 条 | 第 6 条 |
| --- | --- | --- | --- |
| 21,000 | 0 | (72.0, 1) | (0.3, 0) |
| 21,000 | 1 | (94.6, 1) | (2.5, 20) |
| 21,000 | 2 | (109.7, 1) | (4.6, 28) |
| 21,000 | 3 | (113.1, 1) | (5.6, 28) |
| 133,000 | 0 | (72.5, 1) | (0.3, 0) |
| 133,000 | 1 | (192.0, 1) | (14.8, 89) |
| 133,000 | 2 | (326.2, 1) | (46.3, 180) |
| 133,000 | 3 | (327.5, 1) | (35.8, 186) |

133,000 规模状态 2 的增量 302.8 ms 里，第 4 条占 253.7 ms（84%），第 6 条占 46.0 ms（15%）。第 6 条只读当页 20 个用户的 Live 记录，行数是这些记录数，不是 Live 区间的全部记录。

**Live 成本随 Live 记录数近似线性**。`serial` 下状态 1、2 相对状态 0 的增量除以 Live 区间记录数：21,000 规模 0.95、0.99 µs/条，133,000 规模 1.02、1.14 µs/条。2,083 规模的增量在测量误差内（−4.3 到 −2.3 ms）。状态 0（Live 区间 9 个小时、0 条记录）的第 4 条与没有 Live 的情况相同（72 ms 左右），第 6 条 0.3 ms，没有看到与记录数无关的大额固定成本。

**整个范围按 Live 读**（投影状态设为旧版本，`all-Live`，当前语句，ms）：

| 规模 | 周期 | 周期内记录 | R 起点 | R 内记录 | `serial` | `prod` | `serial` µs/条（按 R 内记录） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2,083 | 1 天 | 35,416 | 12-11 | 735,416 | 693.3 | 692.6 | 0.94 |
| 2,083 | 7 天 | 335,416 | 12-11 | 735,416 | 743.7 | 739.0 | 1.01 |
| 2,083 | 30 天 | 1,485,416 | 11-26 | 1,485,416 | 1,542.1 | 1,467.6 | 1.04 |
| 21,000 | 1 天 | 73,250 | 12-11 | 773,250 | 782.4 | 782.2 | 1.01 |
| 21,000 | 7 天 | 373,250 | 12-11 | 773,250 | 835.3 | 820.1 | 1.08 |
| 21,000 | 30 天 | 1,523,250 | 11-26 | 1,523,250 | 1,578.1 | 1,516.3 | 1.04 |
| 133,000 | 1 天 | 297,250 | 12-11 | 997,250 | 1,021.2 | 1,044.2 | 1.02 |
| 133,000 | 7 天 | 597,250 | 12-11 | 997,250 | 1,068.9 | 1,057.4 | 1.07 |
| 133,000 | 30 天 | 1,747,250 | 11-26 | 1,747,250 | 1,812.0 | 1,722.8 | 1.04 |

9.7 里"1 天和 7 天差不多"的原因：读取的范围 R 不是周期，而是 `rangeStart` 给出的 `min(周期起点, 周期终点 − 15 天)`（`users-rollup.ts:35`，15 天是两个对比窗口要的天数）。周期不足 15 天时 R 都是 15 天，1 天和 7 天的 R 起点都是 12-11，读取的记录相同（同一规模下 R 内记录相等）。按 R 内记录算，三个规模的每条成本都在 0.94–1.08 µs，与上面 Live 小时的增量（0.95–1.14 µs/条）一致。9.7 的 all-Live 数字是 U7 的语句、另一批数据，与本表不直接比较。

**`prod` 下第 2 条语句的耗时**（观察到的现象）：`prod` 状态 3 的第 2 条语句（小时划分，返回 10 行）在 21,000 和 133,000 规模的全部 8 个用例里是 55.1–66.8 ms，在 2,083 规模只有 30 天列表一个用例是 70.6 ms，其余 1.0–4.8 ms；`serial` 状态 3 同一条语句 1.0–2.2 ms。状态 0–2 下两套条件都有 6–14 ms 的读数（`serial` 2,083 规模状态 0–2 为 0.9–13 ms，`prod` 2,083 和 21,000 规模状态 0–1 为 6.0–14.3 ms）。只记录了每个用例最后一次的语句耗时，不知道 3 次里是否每次都这样。推测（未验证）：状态 3 下区间段变多，这条语句的估算代价超过 `jit_above_cost`，`prod` 下触发 jit 编译；没有看这条语句的计划，也没有在 `prod` 下关掉 jit 对照。

**与 9.7 对照的结论**：

- Live 没有与记录数无关的大额固定成本。9.7 看到的"1 天和 7 天差不多"是 R 都是 15 天造成的，不是固定成本。
- Live 部分约 1.0–1.1 µs/条（`serial`，1 万账号本组实测）。
- 按 2.1 万条/小时，Live 是当前小时和刚结束的一个小时（状态 2，4.2 万条）时，30 天列表增加 41.5 ms（`serial`）、33.9 ms（`prod`）；再有一个脏小时和一个待投影小时（状态 3）时 `serial` 增加 46.3 ms。即约 **0.03–0.05 s**。`prod` 状态 3 的 +88.1 ms 中 55.1 ms 是上面第 2 条语句的现象。
- 峰值 13.3 万条/小时，两个 Live 小时（26.6 万条）时增加 302.8 ms（`serial`）、301.2 ms（`prod`），状态 3 为 295.6 ms（`serial`）、360.6 ms（`prod`，含第 2 条语句 65.3 ms）。即约 **0.30–0.36 s**。
- 9.7 担心的"Live 再加 1–3 s"不成立。
- 这些增量是 1 万账号、27 万对的本组实测。Live 记录进的是与日表、小时表同一个按用户的哈希聚合，300 万对时这个聚合更大，每条 Live 记录的成本可能略高；按同一个每条成本加到 300 万对的估算上是估算，没有在 300 万对上测 Live。

### 10.3 方案 A：查询调整

提交 `8bb8c2db`，只改 `api/src/data/security-audit/users-rollup.ts` 里的查询（外加两个测试里识别主语句的标记和一个新增测试），不改表、迁移和构建器，用户列表和导出的语句数不变（列表 6 条，带风险档案 7 条，租户 5 条，导出 3 条）。

**U7 的主语句**：`ud`（日表、小时表、Live 记录三路 `UNION ALL`，`NOT MATERIALIZED`）被三处读取：用户汇总 `pu`、每日活跃用户数 `dayusers`、两个窗口的参与用户数，所以每次执行读三遍。日表那一路还带一个权重子查询 `CASE WHEN r4 THEN NOT EXISTS(SELECT … FROM user_days o WHERE o.day=… AND NOT o.r4) ELSE 1 END`，计划里它是对**整张** `user_days`（不限日期）的顺序扫描加哈希，三次读取各做一遍（2 万组：`user_days` 66 万行，权重子查询扫 26.1 万个非 R4 行）。

**现在**：

1. `users` 一次按 `(tenant_id, account_id)` 哈希聚合。三路行（日表行、小时表行、Live 记录）直接进聚合，不再先求 (日, 用户) 的和。各项求和不变，另加用户有记录的北京日位图：`bit_or` 把日相对 R 起点的偏移量置为一个比特，每 62 个偏移一个 `bigint`（`bigint` 有 63 个正数位，用 62 位，不碰符号位；`days` 天的区间用 `ceil(days/62)` 个字）。`bit_or` 幂等，同一天的 R4 行与非 R4 行、一天内多个小时的行置的是同一位，所以去重不需要权重、`DISTINCT` 或排序。
2. 由位图得到原来要再读表的统计：
   - 活跃天数 = 位图与周期掩码相与后的 `bit_count`（`w::bit(64)`）；
   - 每日活跃用户数 = 每一天的比特位在全部用户位图上的和，R 内所有天在同一遍 `sum(((w>>i)&1)::integer)` 里算出，打成数组后用 `unnest … WITH ORDINALITY` 还原成 (日, 数) 行；
   - 两个窗口的参与用户数 = 位图与窗口掩码相与不为 0 的用户数；
   - `participant_count` 仍是 `pu` 的行数。
3. 周期不足 15 天时 R 比周期长（多读窗口要的天数）：汇总列带 `FILTER (WHERE off >= 周期起点偏移)`，只统计周期内的行，周期外的行只置位图位；`pu` 只含周期内有位的用户。周期 ≥ 15 天时 R 就是周期，不加 `FILTER`。
4. 导出与列表共用同一个 `users`；导出不算每日活跃用户数和窗口。

**为什么与直读逐字段一致**（逐项对照 U7 的定义）：

| 统计 | U7 / 直读的定义 | 现在 |
| --- | --- | --- |
| 各计数列 | 周期内记录的各项求和 | 同一批行（表与区间不变）的同一组 `sum`；Live 记录逐条以 0/1 进聚合，和之前先按 (日, 用户) 求和再求和相同 |
| `active_days` | 周期内有记录的不同北京日数 | 位图在周期内的置位数，同一个集合 |
| `last_detected_at` | 周期内 `max(request_time)::text` | 同一表达式；R 比周期长时带 `FILTER` |
| 每日活跃用户数 | 该日有记录的不同用户数 | 该日比特位的和，每个用户至多一位 |
| 窗口参与用户数 | 窗口内有记录的不同用户数 | 窗口掩码相与非 0 的用户数 |
| 总数、页、排序 | `grouped` 的行数与排序 | 不变，`grouped` 的列与过滤条件没动 |

测试：用户审计 15 项（属性测试 `audit-users-read.property`、`audit-users-legacy.property`、`audit-user-rollup-build.property` 与示例测试 `audit-users-read`、`audit-users-export`、开关接线、特征测试）全部通过，比较是 `deepStrictEqual` 加 JSON 文本逐字比较，没有放宽。属性测试的区间都不超过 62 天，不覆盖多个位图字，所以新增一个示例测试：区间 130 天（三个字），位图字边界两侧的天都有记录，并让中间一个整日被拆成脏小时与已构建小时，4 个权限范围 × 7 个周期 × 5 个筛选与导出逐一和直读比较；把每日活跃用户数里的位偏移故意改错一位，这个测试会失败（已验证）。

### 10.4 复测：五组、两套条件（方案 A 之后）

用户列表 30 天、超级管理员、第 1 页，中位数（每个读 1 次预热后 5 次）。"修改前"是 U7 的语句（同一次运行里先后读同一个库），"修改后"是 `8bb8c2db` 的语句。每组数据跑完由基准删库。语句数前后都是 6。

jit=off、并行度 0（`serial`）：

| 组 | 记录 | (账号, 日) 对 | 修改前 | 修改后 | 倍数 |
| --- | --- | --- | --- | --- | --- |
| 0.25 万 | 37.5 万 | 67,500 | 55.5 ms | 21.4 ms | 2.6 |
| 0.5 万 | 75 万 | 135,000 | 113.4 ms | 40.7 ms | 2.8 |
| 1 万 | 150 万 | 270,000 | 226.0 ms | 76.3 ms | 3.0 |
| 2 万（稠密） | 300 万 | 540,000 | 453.2 ms | 127.7 ms | 3.5 |
| 10 万（稀疏） | 150 万 | 1,350,000 | 783.4 ms | 322.7 ms | 2.4 |

jit=on、并行度 2（服务端默认，生产设置）：

| 组 | 修改前 | 修改后 | 倍数 | 说明 |
| --- | --- | --- | --- | --- |
| 0.25 万 | 54.6 ms | 20.1 ms | 2.7 | 串行计划 |
| 0.5 万 | 112.9 ms | 38.5 ms | 2.9 | 串行计划 |
| 1 万 | 227.2 ms | 46.7 ms | 4.9 | 新语句的 `user_days` 聚合从这一组起走并行（`Gather`，2 个 worker，`Partial/Finalize HashAggregate`） |
| 2 万（稠密） | 452.2 ms | 74.0 ms | 6.1 | 并行 |
| 10 万（稀疏） | 788.5 ms | 242.7 ms | 3.2 | 并行 |

- 修改前的语句不能并行：它对 `user_days` 的读取是 `Nested Loop` 里的 `Bitmap Heap Scan`，所以两套条件下耗时相同（2 万组 453.2 与 452.2 ms）。新语句是普通的 `Seq Scan` 加哈希聚合，并行度 2 时能拆给 worker，1 万账号起开始并行。
- 其余用例（页 2、搜索、带风险档案的 `risk=realtime`、7 天、1 天、租户、导出）见下表，每格是"修改前 / 修改后"（ms），`serial` 条件：

| 用例 | 0.25 万 | 0.5 万 | 1 万 | 2 万 | 10 万稀疏 |
| --- | --- | --- | --- | --- | --- |
| 列表 30 天 第 2 页 | 54.8 / 21.1 | 112.9 / 41.5 | 226.1 / 75.4 | 451.5 / 125.9 | 781.8 / 322.1 |
| 列表 30 天 搜索 a1 | 60.4 / 20.7 | 113.1 / 39.7 | 225.1 / 73.9 | 455.3 / 125.5 | 769.4 / 312.3 |
| 列表 30 天 风险档案 realtime | 63.0 / 22.7 | 116.9 / 42.3 | 231.6 / 78.2 | 455.7 / 127.4 | 779.5 / 325.5 |
| 列表 30 天 租户 t1 | 10.7 / 8.2 | 19.6 / 15.8 | 33.7 / 27.6 | 47.7 / 28.7 | 90.6 / 71.4 |
| 列表 7 天 | 31.2 / 13.8 | 63.7 / 27.0 | 128.0 / 49.3 | 250.2 / 82.7 | 461.4 / 219.5 |
| 列表 1 天 | 22.5 / 13.5 | 45.3 / 26.0 | 91.1 / 47.1 | 173.0 / 77.4 | 247.7 / 196.7 |
| 导出 30 天（上限 5000） | 43.8 / 35.5 | 85.6 / 73.0 | 93.6 / 63.8 | 178.4 / 114.3 | 408.4 / 273.5 |
| 导出 30 天（上限 10 万） | 42.3 / 35.2 | 81.8 / 71.7 | 167.2 / 133.9 | 304.8 / 235.4 | 941.7 / 807.7 |
| 导出租户 t1（上限 5000） | 8.8 / 8.6 | 18.4 / 21.4 | 35.5 / 38.9 | 56.3 / 57.8 | 42.8 / 57.7 |

  租户导出是唯一没有变快的用例：租户角色的日表行没有 R4 行，原来的权重是常数 1，没有子查询可省，新语句反而多算了位图（每行一次日偏移和位移），2 万组持平，10 万稀疏组慢 15 ms。绝对值很小，没有处理。导出（上限 10 万）两端都由 1.8 万到 9 万个用户的 JSON 构建主导，所以提升有限。

**主语句的时间去向**（2 万稠密，`EXPLAIN (ANALYZE, BUFFERS)`，开了逐节点计时，总计略高于不计时的墙钟）：

| | 修改前（515 ms） | 修改后（135 ms） |
| --- | --- | --- |
| 用户汇总 | `pu` 哈希聚合 200 ms，其中含权重子查询的哈希子计划 29 ms（对 `user_days` 全表 `Seq Scan`，54 万个非 R4 行） | `users` 哈希聚合 117 ms（`Seq Scan` 66 万行 18 ms） |
| 每日活跃用户数 | `dayusers` 258 ms（`Index Only Scan` 66 万行 18 ms，加 12 万次逐行探测） | 位图求和与展开 4 ms |
| 窗口参与用户数 | 45 ms（又读一遍 30.8 万行） | 约 1 ms |
| 其余（总览、趋势、阶段、分页） | 约 12 ms | 约 13 ms |

剩下的主要开销是一次 66 万行、14 个聚合的哈希聚合，随 (账号, 日) 对数线性增长。

**拟合与外推到 300 万对**（方法同 9.4：最小二乘 `t = a + b × 对数`，预测区间用 t 分布 95%；脚本 `.runtime/audit-users-bench/u10-fit.py`，不入库）：

| 条件 | 拟合 | R² | 300 万对 | 95% 预测区间 |
| --- | --- | --- | --- | --- |
| `serial`，修改前，稠密四组 | 0.84 µs/对 | 0.99999 | 2,521 ms | 2,501–2,541 ms |
| `serial`，修改后，稠密四组 | 10.2 ms + 0.2225 µs/对 | 0.9911 | 678 ms | 500–856 ms |
| `serial`，修改后，后三组 | 15.0 ms + 0.2113 µs/对 | 0.9927 | 649 ms | 区间过宽（3 点，±624 ms） |
| `serial`，修改后，对数-对数 | `t = 0.00148 × 对数^0.864` | | 583 ms | |
| `prod`，修改前，稠密四组 | 0.84 µs/对 | 0.99996 | 2,520 ms | 2,476–2,564 ms |
| `prod`，修改后，稠密四组 | 18.3 ms + 0.1049 µs/对 | 0.9567 | 333 ms | 144–521 ms |
| `prod`，修改后，后三组 | 24.8 ms + 0.0896 µs/对 | 0.9877 | 294 ms | 区间过宽（±343 ms） |

- 修改前的外推（2.52 s）与 9.4 的 2.4–2.5 s 一致，说明本节与 U7 的测量可比。
- **`serial`**：估算 **0.68 s**（统计区间 0.50–0.86 s）。稀疏组实测 322.7 ms，稠密线在 135 万对处预测 311 ms（差 4%）；修改前稀疏组比稠密线低 31%，现在落在线上，稠密线不再偏保守。
- **`prod`**：拟合受并行计划的拐点影响（0.5 万以下串行，1 万起并行，每对成本从 0.285 降到 0.173、0.137 µs），线性拟合不可靠。稀疏组实测 242.7 ms，比稠密线预测的 160 ms 高 52%，说明并行计划下用户数（10 万个）的代价更明显。目标分布有约 9 万个用户，所以用"稀疏组实测值加稠密斜率乘多出的对数"估：243 + (300 万 − 135 万) × 0.09–0.105 µs ≈ **0.39–0.42 s**；上面的线性拟合给 0.29–0.33 s。取 **0.3–0.4 s**，可信范围放宽到 0.15–0.65 s（判断值）。
- 并行是否生效取决于运行时有没有空闲的 worker（本机 `max_parallel_workers=8`，被所有连接共用）；并发读取拿不到 worker 时回到 `serial` 的数字，规划按 0.68 s 算更稳。
- 统计区间没有包含的因素同 9.4：最大测量点 54 万对，外推 5.6 倍；300 万对时 `user_days` 约 460 MB，超过本机 `shared_buffers`，读取走操作系统缓存，没有测到真正读盘。

**`work_mem` 与内存**（主语句单独在 4、32、64、128MB 下的耗时，中位数，ms）：

| 条件 | 组 | 4MB | 32MB | 64MB | 128MB |
| --- | --- | --- | --- | --- | --- |
| `serial` 修改后 | 2 万 | 121.7 | 121.5 | 121.3 | 121.5 |
| `serial` 修改后 | 10 万稀疏 | 529.0 | 304.5 | 304.9 | 304.8 |
| `serial` 修改前 | 2 万 | 1,368.9 | 443.1 | 445.3 | 444.0 |
| `serial` 修改前 | 10 万稀疏 | 2,951 | 761 | 762 | 761 |
| `prod` 修改后 | 2 万 | 351.7 | 70.7 | 67.8 | 68.8 |
| `prod` 修改后 | 10 万稀疏 | 1,013.5 | 238.6 | 243.5 | 239.9 |

- 新语句在 `serial` 下，4MB 到 2 万账号都不落盘（修改前 1 万账号起排序落盘），10 万账号 4MB 下哈希聚合落盘，慢 1.7 倍；`prod` 下 4MB 慢得多（2 万组 5.2 倍，10 万组 4.2 倍）。事务内 `SET LOCAL work_mem='64MB'` 仍然有依据；32MB 与 64MB 的耗时相同。
- 内存（计划里各节点读数相加，CTE 被多处读取时重复计入，是上界）：10 万稀疏组 64MB 下，`serial` 修改前 76.3 MB，修改后 106.7 MB（`users` 被 `pu`、`dayusers`、窗口读取，元组存储节点由 15 个增到 19 个）；`prod` 并行时领导进程和 2 个 worker 各有一份 24.6 MB 的哈希表，节点读数相加 178.7 MB。9.5 里"8 个连接同时执行，约 610 MB"对应改为：`serial` 约 850 MB，`prod` 全部连接都并行时约 1.4 GB（上界）；并行 worker 受 `max_parallel_workers` 限制，实际低于后者。连接数不变。是否降到 32MB 仍待用户决定，见 10.6。

### 10.5 是否达到 D1 的 1–2 s

**达到。** 目标场景（10 万账号、30 天、约 300 万个 (账号, 日) 对）的用户列表，用户部分估算：`serial` **0.68 s**（0.50–0.86 s），`prod` **0.3–0.4 s**（可信范围 0.15–0.65 s），低于 D1 的下限 1 s，U7 的 2.4–2.5 s 降到约 0.27 倍（`serial`）到 0.14 倍（`prod`）。仍在 8 s 读超时之内，`serial` 余量约 11 倍。

加上 Live 小时（10.2 的实测增量，按每条 Live 记录成本不随规模变化估算）：

| 流量 | Live 状态 | 增量（`serial` / `prod`） | 总计 `serial` | 总计 `prod` |
| --- | --- | --- | --- | --- |
| 2.1 万条/小时（1,500 万条/30 天） | 当前小时 + 刚结束的小时 | 41.5 / 33.9 ms | 约 0.72 s | 约 0.33–0.43 s |
| 2.1 万条/小时 | 再加脏小时与待投影小时 | 46.3 / 88.1 ms | 约 0.73 s | 约 0.39–0.49 s |
| 13.3 万条/小时（峰值） | 当前小时 + 刚结束的小时 | 302.8 / 301.2 ms | 约 0.98 s | 约 0.60–0.70 s |
| 13.3 万条/小时 | 再加脏小时与待投影小时 | 295.6 / 360.6 ms | 约 0.98 s | 约 0.66–0.76 s |

峰值时 `serial` 约 1.0 s，取统计区间上沿是 0.86 + 0.30 ≈ 1.2 s，仍低于 D1 的上限 2 s。这些都是估算，不是在 300 万对上实测的。

### 10.6 9.8 各项的最终状态与后续

| 选项 | 最终状态 |
| --- | --- |
| A. 调整查询 | 已做，`8bb8c2db`（10.3）。300 万对估算 `serial` 0.68 s、`prod` 0.3–0.4 s（10.4） |
| B. U9 日区段表 | 不做。A 之后已达到 D1（10.5） |
| C. 调整产品口径 | 不需要 |
| D. `work_mem` 降到 32MB | **已采用（用户 2026-12-27 批准），提交 `875cfde5`**。10.4 的六组对比里 32MB 与 64MB 的耗时相差不超过 5 ms（`prod` 10 万稀疏 238.6 与 243.5 ms，`prod` 2 万 70.7 与 67.8 ms）；10 万稀疏组单个哈希表 24.6 MB，低于 32MB × `hash_mem_multiplier` 2 = 64 MB。64MB 下 10 万稀疏组每条语句的节点读数相加为 `serial` 106.7 MB、`prod` 并行 178.7 MB（10.4，上界）；降到 32MB 时每个节点的上限减半，按这组数据实际占用不变 |
| E. 用默认设置再测 | 已测，`prod` 条件（10.2、10.4） |
| F. 补测 Live 小时 | 已测（10.2）。发现并修复多段区间时的整表物化（`f0993308`） |

后续：

- `dashboard-rollup-summary.ts` 的 `rollupUsersSql`（`:86`，hourly 分支 `:93`、days 分支 `:101`）和 `readRollupSummary`（`:140`，`:148` 的 `unnest` 范围连接）有与 `f0993308` 修复前相同的形态：预聚合表与 `unnest(lo, hi)` 做范围连接，区间多于一段时可能同样整表物化。已只读确认代码形态，没有测；待单独提交修复与基准。
- `prod` 下第 2 条语句（小时划分）在区间段多时 55–70 ms 的现象（10.2），原因没有查。
