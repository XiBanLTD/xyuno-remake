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
