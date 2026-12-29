# 容量整改部署说明

本文对应 `.kiro/specs/capacity-remediation` 两个阶段的改动，说明配置项、上线步骤、保留期、可选的独立护栏角色、client 护栏地址、监控和回滚。背景和实测见 [容量风险整改方案](CAPACITY_REMEDIATION_PLAN_20261221.md)。

文中源码路径相对 `xyuno-backend/services/xinyuzhou-api`。business-admin 发布包内同一份源码在 `vendor/xinyuzhou-api/` 下。部署脚本是仓库根目录的 `scripts/deploy/business-admin-server/deploy-business-admin-server.sh`，固定目录 `/opt/xyuno/business-admin-server`，单实例 unit `xyuno-business-admin-server.service`。

## 配置项

本次整改新增的全部环境变量。未设置或设为空字符串时取默认值。"启动报错"指进程在启动时抛错退出，不使用默认值继续运行。

| 变量 | 适用进程 | 取值 | 默认 | 非法值 | 来源 |
| --- | --- | --- | --- | --- | --- |
| `BUSINESS_ADMIN_READ_TIMEOUT_MS` | business-admin（moderation 也校验，不使用） | 1,000–60,000 的整数，管理端只读查询的语句超时 | 8,000 | 启动报错 `BUSINESS_ADMIN_READ_TIMEOUT_MS must be an integer from 1000 to 60000` | `src/runtime/config.ts:43-46` |
| `BUSINESS_ADMIN_GUARDRAIL_POOL_MAX` | business-admin、moderation | 1–32 的整数，护栏专用连接池大小 | 4 | 启动报错 `... must be an integer from 1 to 32` | `config.ts:48-51`；moderation 使用见 `src/runtime/server.ts:80` |
| `AUDIT_DASHBOARD_TOTAL_CAP` | business-admin（moderation 也校验） | `0`（不设上限）或 1,000–1,000,000 的整数，看板明细总数上限 | 10,000 | 启动报错 `AUDIT_DASHBOARD_TOTAL_CAP must be 0 or an integer from 1000 to 1000000` | `config.ts:14-21`、`69` |
| `AUDIT_RETENTION_DAYS` | business-admin（moderation 也校验） | 1–3,650 的整数。只在保留期设置首次初始化时写入，之后不生效（见「保留期」） | 180 | 启动报错 `... must be an integer from 1 to 3650`；初始化之后仍每次启动校验 | `config.ts:64-67` |
| `MODERATION_REQUEST_RETENTION_DAYS` | 同上 | 同上，检测去重与请求绑定记录 | 7 | 同上 | `config.ts:64-67` |
| `AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS` | business-admin（moderation 也校验） | 5–3,600 的整数。看板最后一次请求结束超过该秒数后，投影器进入空闲提速 | 60 | 启动报错 `... must be an integer from 5 to 3600` | `config.ts:71-74` |
| `AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX` | 同上 | 2,000–50,000 的整数，空闲时每次触发（1 秒）最多投影的条数。`2000` 等于关闭提速 | 10,000 | 启动报错 `... must be an integer from 2000 to 50000` | `config.ts:71-74` |
| `USER_SYNC_BATCH` | business-admin（moderation 也校验） | 1–200 的整数，每轮领取的账号数 | 20 | 启动报错 `USER_SYNC_BATCH must be an integer from 1 to 200` | `config.ts:58-62` |
| `USER_SYNC_CONCURRENCY` | 同上 | 1–16 的整数，同时读取的账号数 | 3 | 启动报错 | `config.ts:58-62` |
| `USER_SYNC_INTERVAL_MS` | 同上 | 1,000–60,000 的整数，同步定时器间隔 | 5,000 | 启动报错 | `config.ts:58-62` |
| `CASE_DELIVERY_BATCH` | 所有非 business-admin 进程校验，client 使用 | 1–100 的整数，案卷补投每次领取条数 | 32 | 启动报错 | `config.ts:53` |
| `CASE_DELIVERY_CONCURRENCY` | 同上 | 1–16 的整数，案卷补投并发 | 4 | 启动报错 | `config.ts:54` |
| `INFERENCE_MODERATION_ORIGINS` | 所有非 business-admin 进程校验，client、worker 使用 | 逗号分隔的地址，每个必须是 `https://` 或回环 `http://`（`localhost`、`127.0.0.1`、`[::1]`）。只取协议、主机和端口，路径和末尾斜杠被丢弃，去掉后不能重复。两个及以上时必须同时设置 `INFERENCE_MODERATION_CONNECT_RETRY=1` | 未设置，护栏请求发往 `CASE_ARCHIVE_BUSINESS_ORIGIN` | 启动报错：地址无效、非 HTTPS 且非回环、重复、多个地址未开重试，各有对应文案 | `src/runtime/inference-moderation.ts:19-40` |
| `INFERENCE_MODERATION_CONNECT_RETRY` | 同上 | `1` 开启连接失败重试一次；`0` 或空为关闭 | 关闭 | 其他值启动报错 `INFERENCE_MODERATION_CONNECT_RETRY must be 0 or 1` | `inference-moderation.ts:20-22`、`36` |
| `MODERATION_INTERNAL_PORT` / `MODERATION_INTERNAL_HOST` | moderation | 护栏内部监听的端口 / 地址 | 18091 / `127.0.0.1` | 不单独校验；端口不是 1–65535 的整数时监听失败，进程退出（`RangeError`）；`0` 视为未设置 | `server.ts:206` |
| `MODERATION_SERVER_PORT` / `MODERATION_SERVER_HOST` | moderation | 公共入口端口 / 地址，只提供 `/healthz`、`/readyz` | 18092 / `XINYUZHOU_API_HOST`，再缺省为 `127.0.0.1` | 端口非法时启动报错 `Invalid server port` | `server.ts:177-182`、`config.ts:99` |

"moderation 也校验"：moderation 角色按 business-admin 方式解析配置（`server.ts:64`、`176`），与 business-admin 共用环境文件时这些变量的非法值同样让它启动失败。

代码常量（不是配置项）：投影器每批 1,000 条、回填页 5,000 条；看板未投影条数超过 10,000 时退回旧路径；预聚合小时结束 2 分钟后才构建；预聚合每次触发 1 秒时间预算（空闲提速时 10 秒）；离线回填每 50,000 条输出一次进度；清理每批 5,000 条、批间 200 ms、单次最长 10 分钟；检测记录卡住 30 秒后可重新领取。

## 上线步骤

本次上线会执行业务迁移 0038–0046。`migrateCaseSchema` 在一个事务里依次执行全部待执行的迁移，任何一个失败都整批回滚，不登记版本（`src/data/cases/migrations.ts:18-30`）。

| 迁移 | 内容 | 对停机窗口的影响 |
| --- | --- | --- |
| 0038 | 清理用索引：`security_audit_records(reconciled_to)`、去重表和绑定表的 `created_at` | 建索引扫描对应表 |
| 0039 | 看板投影表、待投影队列、投影状态，审计记录写入时入队的触发器 | 不回填历史，历史由投影器或离线回填处理 |
| 0040 | 清理时小时汇总跳过扣减 | 只替换函数 |
| 0041 | `risk_reviews(audit_record_id)` 索引 | 建索引扫描 `risk_reviews` |
| 0042 | 保留期设置表和修改记录表 | 很小 |
| 0043 | `security_audit_records.raw` 必须是 JSON 对象的约束；先查存量，有违例时报错终止 | 1,000 万行上约 10–20 s，期间持有 `ACCESS EXCLUSIVE`（[整改方案 4.10](CAPACITY_REMEDIATION_PLAN_20261221.md)）。部署脚本迁移前已停服务，没有并发写入 |
| 0044 | 投影状态增加从新到旧的回填游标和覆盖水位 | 很小 |
| 0045 | 汇总小时预聚合的表和触发器；把现有投影行涉及的小时写入变更日志 | 扫描一次投影表 |
| 0046 | 11 张表的 `autovacuum_vacuum_scale_factor = 0.01` | 只改表参数，不扫描 |

### 1. 迁移前检查 `raw` 存量

迁移前在 Business 库上执行只读查询：

```sql
SELECT count(*) FROM business_archive.security_audit_records WHERE jsonb_typeof(raw) <> 'object';
```

结果为 0 才继续。非 0 时先停下，查出记录并核对来源，修正后再上线：

```sql
SELECT id, service_code, request_time, jsonb_typeof(raw) AS raw_type
FROM business_archive.security_audit_records
WHERE jsonb_typeof(raw) <> 'object'
ORDER BY id LIMIT 20;
```

部署脚本把迁移输出丢弃（`deploy-business-admin-server.sh:199`），失败时只显示"Business schema 迁移失败或结果未知"。此时在发布目录手动运行 `bun --env-file=<环境文件> run migrate` 查看原因。0043 的报错（错误码 `23514`）形如 `security_audit_records 中有 2 条记录的 raw 不是 JSON 对象（示例 id：bad-array, bad-null）。迁移未做任何修改。请核对这些记录的来源并修正后重新运行迁移。`，最多列 5 个 id；整批迁移回滚，`business_archive.migrations` 不变。

### 2. 迁移

按现有部署方式运行部署脚本：它停服务、执行 `bun run migrate`、切换版本、启动并等待 `/readyz`。

### 3. 离线回填看板投影

0039 不回填历史，首次上线后看板投影为空。已上线过第一阶段（0039）的库：投影回填已完成（`projector_version` 为 1）时不再扫描，命令只构建预聚合（0045 已把现有投影涉及的小时写入变更日志）；未完成时 0044 清空旧的按 id 游标，从最新记录重新扫描，已有当前投影的记录不会再入队。回填完成前，看板请求的周期起点不晚于覆盖水位时整个请求走旧路径（全量读入内存计算），大范围查询可能触发 8 秒只读超时（`503 query_timeout`）。离线回填命令不限速，把这段时间缩到最短。

命令在 business-admin 发布目录运行，`bun run audit-dashboard backfill` 或 `bun run audit-dashboard status`（发布包 `package.json` 的同名脚本，入口 `vendor/xinyuzhou-api/src/runtime/audit-dashboard-maintenance.ts`；源码树中在 `services/business-admin-server` 下运行）。只读取 `BUSINESS_ADMIN_DATABASE_URL`，自建连接池 2 个连接，没有其他参数。开始前检查迁移版本和校验和与代码一致（`assertCaseSchema`），投影状态的版本高于代码时报错退出；两种情况都不写入。

在目标服务器上以服务用户执行，写法与部署脚本相同：

```sh
cd /opt/xyuno/business-admin-server/current
runuser -u <服务用户> -- env -i PATH=/usr/bin:/bin NODE_ENV=production <bun> --env-file=<环境文件> run audit-dashboard status
runuser -u <服务用户> -- env -i PATH=/usr/bin:/bin NODE_ENV=production <bun> --env-file=<环境文件> run audit-dashboard backfill
```

运行时机二选一，结果相同：

- **启动前运行**（看板上线即可用，停机窗口变长）：部署脚本把迁移和启动连在一起，所以要手动拆开。先 `deploy-business-admin-server.sh stop` 停服务；把发布包解压到临时目录并 `bun install --production --frozen-lockfile --ignore-scripts`；在该目录运行 `migrate`，再运行 `audit-dashboard backfill` 直到完成；最后运行部署脚本，脚本里的迁移已无待执行项。
- **启动后运行**（不延长停机）：部署脚本完成后立即在 `current` 下运行 `backfill`。它与在线投影器并行，两边串行推进同一个游标、领取不同的队列项，预聚合按小时加锁，不会重复处理。回填期间看板按覆盖水位分段：周期起点晚于水位的请求走新路径。

耗时：第一阶段实测不限速投影约 2.3–3.1 万条/秒，1,000 万条约 6–8 分钟（估算）；预聚合构建耗时未实测（任务 19.4、21.10）。

### 4. 查看进度

每累计投影 50,000 条输出一行：

```json
{"event":"audit_dashboard_backfill_progress","scanned":..,"enqueued":..,"projected":..,"covered_from":"..","rate_per_s":..}
```

`covered_from` 是已覆盖的最早时间，从新到旧推进；`rate_per_s` 是两次进度之间的投影速度。另一个终端随时可运行 `status`，它只读，输出一行 `audit_dashboard_status`：

| 字段 | 含义 |
| --- | --- |
| `code_projector_version`、`code_rollup_version` | 代码中的投影和预聚合版本 |
| `projector_version` | 已完成回填的投影版本 |
| `backfill_target`、`cursor_time`、`cursor_id`、`covered_from` | 进行中的回填目标版本、游标和覆盖水位 |
| `queue_length` | 待投影队列长度 |
| `rollup_hours_built`、`rollup_hours_dirty`、`rollup_hours_stale` | 已构建的小时数、变更日志中待重算的小时数、版本过期的小时数 |

### 5. 中断与续跑

`Ctrl-C`（SIGINT）或 SIGTERM 后，命令在当前事务结束后退出，退出码 130，输出一行 `audit_dashboard_backfill_interrupted`，含信号、本次累计的 `scanned`/`enqueued`/`projected`、`projector_version`、`backfill_target`、游标和 `covered_from`。重新运行同一条 `backfill` 命令即从已提交的游标继续：游标随每页入队一起提交，已投影的记录不会再入队，预聚合以小时为单位提交。

收到信号后进程不会立即结束，等当前事务完成。被 SIGKILL 或断电打断时，未提交的事务由数据库回滚，同样可以重跑续跑。

其他错误（迁移版本不符、版本高于代码、数据库失败）在标准错误输出一行 `audit_dashboard_maintenance_failed`（含 `command`、`message`），退出码 1。进度、完成、中断和 `status` 的输出在标准输出。子命令缺失或多余参数时报 `Usage: audit-dashboard <backfill|status>`。回填已完成时再次运行 `backfill` 立即结束，`projected` 为 0。

### 6. 完成确认

`backfill` 正常结束时输出 `audit_dashboard_backfill_done`（`scanned`、`enqueued`、`projected`、`rollup_hours`、`duration_ms`），退出码 0。随后运行 `status` 确认：

- `projector_version` 等于 `code_projector_version`；
- `backfill_target` 等于当前版本，`cursor_time`、`cursor_id`、`covered_from` 为 `null`；
- `queue_length` 为 0；
- `rollup_hours_stale` 为 0；`rollup_hours_dirty` 最多剩 2 个小时。预聚合只构建结束 2 分钟以上的小时，当前小时和刚结束不到 2 分钟的小时只要有记录就留在变更日志里，没有新写入时也一样；服务运行后由在线预聚合在小时结束 2 分钟后构建，查询期间这两个小时按投影表现算。

### 低峰上线

迁移需要停机（0043 在 1,000 万行上约 10–20 s，加上其他迁移），回填完成前看板大范围查询可能超时。上线安排在低峰期，选"启动后运行"时上线后立即开始回填。

## 账本索引（billing 迁移 v5）
billing 组件迁移 v5（`backend/migrations/0005-entries-user-index.sql`）新增 `entries_user_page`，即 `billing.entries (tenant_id, user_id, id)`，对应账本流水列表 `WHERE tenant_id AND user_id ORDER BY id DESC LIMIT n`（`data/repositories/billing.ts:49`）。它属于 client 库的 billing 组件，与上文案卷库迁移 0038–0046 不在同一条迁移链；由迁移命令（`services/client-server` 的 `bun run migrate`，即 `migration-main`）建立。
- **收益。** 只对“历史流水多、近期没有流水”的用户有效：101 ms、21,715 块降到 0.1 ms、24 块（[基线](PAGINATION_EXPLAIN_BASELINE_20261225.md)第 5.1 节）。其他用户本来走 `(tenant_id, user_id, operation_id)` 唯一索引，耗时 0.05–0.17 ms，不变。
- **大小与耗时。** 150 万行流水时索引 57.6 MB，开发机上建索引 2.2 s；两者随行数大致线性增长。上线前用 `SELECT pg_size_pretty(pg_total_relation_size('billing.entries'))` 看实际表大小，按 150 万行 2.2 s 估算建索引时间。之后每条新流水多维护一个索引项。
- **锁。** 迁移在组件事务里执行，不能用 `CONCURRENTLY`。`CREATE INDEX` 持有 `billing.entries` 的 `SHARE` 锁到建完：读不受影响，所有往 `billing.entries` 插入流水的操作（预留、结算、退款、调账）等锁释放，对应请求在这段时间排队，可能超时。其余 billing 表不受影响。
- **维护窗口。** 在迁移命令运行时让写账本的服务（client、worker、business-admin 的积分调整）停写，与其他迁移同一个停服窗口。表在百万行量级时锁约数秒，千万行以上建议放进窗口；窗口长度按上一条的估算再留余量。
- **回退。** 迁移不回退。库里登记了 billing v5 后，旧代码的迁移校验会因登记的版本多于代码已知版本而报错（`validateEntries`，`src/data/migrations/runner.ts`）。索引本身可由运维 `DROP INDEX billing.entries_user_page` 去掉，但不会改变登记版本。
- **验收。** `tests/migration/billing-entries-index.integration.mjs`：从 v4 升级后索引存在、定义为 `btree (tenant_id, user_id, id)`、已有流水不变、重复执行无变化；账本列表语句的计划使用该索引（含 `enable_seqscan=off`），返回与原查询一致。

## 保留期

保留期在「安全审计 › 接入设置 › 数据保留」修改，点击「编辑保留期」。只有超级管理员能打开该页面和修改（`src/business/security-audit/service.ts:25`、`28-40`）；本地演练来源下不能修改。两项都是 1–3,650 的整数天：

- 审计记录保留天数：超过该天数的审计记录在每小时清理时删除，被未结复核或未关闭告警引用的记录保留。
- 检测去重记录保留天数：超过该天数的检测去重与请求绑定记录在每小时清理时删除。

环境变量 `AUDIT_RETENTION_DAYS`、`MODERATION_REQUEST_RETENTION_DAYS` 只在首次初始化时使用。首次初始化发生在本版本第一次读取保留期设置时（打开接入设置页面，或启动 1 小时后第一次清理），把当时的环境变量值（未设置时 180 和 7）写入数据库。所以**首次启动本版本前就要把这两个变量设成确认过的值**。之后再改环境变量不生效，进程第一次读取设置时输出一次 `audit_retention_env_ignored`（`src/runtime/business-admin.ts:165-173`）；变量仍在每次启动时校验取值。

改小保留期时页面会再确认一次。保存后不立即删除，下一次每小时清理（定时器从进程启动起每 3,600 秒一次，`business-admin.ts:351-355`）按新值删除，删除后不可恢复。清理每次运行开始时读取一次设置，运行中不再读取；日志 `audit_retention` 的 `audit_days`、`moderation_request_days` 是本次生效的值。

默认 180 天需要合规确认（[整改方案 5.3](CAPACITY_REMEDIATION_PLAN_20261221.md)）。

## 独立护栏角色 moderation（可选，当前不启用）

**用途**：把护栏检测（client 生成前后的内容检测）从 business-admin 进程中分出来，单独一个进程处理，避免管理端负载影响护栏延迟。第一阶段同进程验收 12 个配置中 11 个 p95 为 307–330 ms，1 个为 487 ms，原因未定位；分进程测得 p95 306 ms（整改方案 4.6、4.7）。

**内容**（`src/runtime/moderation-role.ts:15-44`）：只有一个护栏连接池（`BUSINESS_ADMIN_GUARDRAIL_POOL_MAX`，默认 4），只挂护栏的 4 个路由，不运行定时器、不运行迁移；`/readyz` 检查护栏池连通且迁移版本与代码一致。没有管理端连接池，所以不写护栏监控计数，检测记录被重新领取时只输出 `guardrail.claim_reclaimed` 日志。

**当前决定**：不启用。启用一个实例属于部署变更；启用两个及以上实例需要单独批准（`xyuno-backend/AGENTS.md` 的多实例约束）。部署脚本和 systemd unit 都不包含这个角色。

### 启用

1. 准备环境：复用 business-admin 的配置，至少包括 `BUSINESS_ADMIN_DATABASE_URL`、`CASE_ARCHIVE_TOKEN_FILE`（与 business-admin、client 是同一把案卷密钥，至少 32 字节；缺少时启动报错 `Moderation role requires the case archive token`）、`BUSINESS_ADMIN_GUARDRAIL_POOL_MAX`、`GUARDRAIL_*` 和阿里云护栏配置。端口用 `MODERATION_INTERNAL_PORT`/`_HOST`（默认 `127.0.0.1:18091`）和 `MODERATION_SERVER_PORT`/`_HOST`（默认 18092），先确认不与现有端口冲突。不能设置 `XINYUZHOU_LEGACY_DATABASE`。
2. 启动：源码树中在 `services/xinyuzhou-api` 下运行 `bun --env-file=<环境文件> run start:moderation`；发布包中没有这个脚本，在 business-admin 发布目录运行 `bun --env-file=<环境文件> run vendor/xinyuzhou-api/src/runtime/moderation-main.ts`。
3. 确认就绪：`curl http://127.0.0.1:18092/readyz` 返回 200 和 `{"status":"ok","service":"moderation-server"}`。
4. 切 client：在 client 和 worker 的环境中设置

   ```sh
   INFERENCE_MODERATION_ORIGINS=http://127.0.0.1:18091,<business-admin 案卷内部监听，即现有 CASE_ARCHIVE_BUSINESS_ORIGIN>
   INFERENCE_MODERATION_CONNECT_RETRY=1
   ```

   然后重启 client 和 worker。business-admin 的案卷内部监听同样提供护栏路由，作为第二个地址时 moderation 进程连不上就回到 business-admin。只写一个地址也可以，此时不要求开重试。
5. 观察：moderation 进程的访问日志出现 `"api_id":"POST /internal/v1/inference-moderation"`（这条日志的 `service` 字段写的是 `business-admin-server`，护栏监听沿用了 business-admin 的访问日志名，`src/api/security-audit/moderation-listener.ts:20`）；client 没有新增 `guardrail.peer_unconfirmed`。

连接：每个实例护栏池 4 个加就绪检查 1 个临时连接。business-admin 自己的护栏池仍在，流量切走后空闲但连接数不变。

### 回滚

1. 删除 client 和 worker 环境中的 `INFERENCE_MODERATION_ORIGINS`（`INFERENCE_MODERATION_CONNECT_RETRY` 可一并删除），重启 client 和 worker。护栏请求回到 `CASE_ARCHIVE_BUSINESS_ORIGIN`。
2. 确认 moderation 进程不再有护栏请求后，发送 SIGTERM 停止它；进程在途请求结束后退出。

顺序不能反：先停 moderation 而 client 仍指向它时，只配一个地址的 client 会拒绝该轮生成（`inference_moderation_unconfirmed`）。

## client 护栏地址

- `CASE_ARCHIVE_BUSINESS_ORIGIN`：案卷投递和护栏检测的默认对端，单个地址，与 `CASE_ARCHIVE_TOKEN_FILE` 必须同时设置（`server.ts:191-194`）。设置 `INFERENCE_MODERATION_ORIGINS` 后，护栏检测改发往新地址，案卷投递仍用这个地址，所以它不能删除。
- `INFERENCE_MODERATION_ORIGINS`：只用于护栏检测。两个及以上地址时必须同时设置 `INFERENCE_MODERATION_CONNECT_RETRY=1`，否则 client、worker 等非 business-admin 进程启动报错 `INFERENCE_MODERATION_ORIGINS with more than one origin requires INFERENCE_MODERATION_CONNECT_RETRY=1; ...`（`inference-moderation.ts:37-38`）。
- 行为：第一次总是发往第一个地址。只有连接被拒绝（`ECONNREFUSED`）、连接超时（`UND_ERR_CONNECT_TIMEOUT`）或域名解析失败（`ENOTFOUND`）时，用同一请求体（同一 `operation_id`）重试一次：有第二个地址时发往第二个地址，没有时发往同一地址（`inference-moderation.ts:43-47`、`181-186`）。连接重置、请求超时、非 2xx 都不重试，因为请求可能已在执行。不做轮转或负载分担，第三个及以后的地址不会被使用。重试也失败时记录 `guardrail.peer_unconfirmed`（带 `attempts: 2`），拒绝该轮。

## 监控

日志都是一行 JSON，business-admin 写入 journal：`journalctl -u xyuno-business-admin-server.service | grep '"event":"<事件名>"'`。

| 事件 | 字段 | 含义与处理 |
| --- | --- | --- |
| `audit_retention` | `audit_days`、`moderation_request_days`、`deleted`（`moderation_requests`、`bindings`、`audit_records`、`linked_children`）、`duration_ms` | 每小时一次，清理结束（含失败）时输出。`duration_ms` 接近 600,000（10 分钟上限）或 `deleted.audit_records` 持续低于每小时新增量时，清理跟不上写入，查数据库负载和清理批次耗时 |
| `audit_retention_batch_failed` | `first_id`、`error`（数据库错误码或错误名） | 一批清理失败，该批回滚并跳过，下次运行从该批之后继续；游标在某次运行扫到末尾或进程重启时清空，被跳过的记录届时再试（`src/business/security-audit/retention.ts:85-95`）。偶发且 `error` 为 `23503` 时是 `reconciled_to` 链深度 ≥ 2 且链尾受保护，已决定接受。持续出现、同一 `first_id` 反复出现或其他错误码时，按 `first_id` 查该记录和引用它的 `reconciled_to` 链 |
| `audit_retention_env_ignored` | `variable`、`env`、`stored` | 环境变量与已保存的保留期不同，以保存值为准。核对页面上的值；需要改时在页面修改，并把环境变量改成相同值或删除 |
| `dashboard_index_fallback` | `reason`、`unprojected` | 看板请求整体走旧路径，结果正确但慢。`reason:"projector_version"`：回填未完成且周期起点不晚于覆盖水位，回填期间属预期；回填完成后仍出现，说明代码与投影状态版本不一致（例如代码回退），用 `status` 核对。`reason:"unprojected_limit"`：周期内未投影记录超过 10,000，查投影器是否停住（`dashboard_projection` 的 `background_failure`）和 `status` 的 `queue_length`。`unprojected` 最多计到 10,001（`src/data/security-audit/dashboard-records.ts:137-139`、`dashboard-summary.ts:222-224`） |
| `background_failure`，`task:"dashboard_projection"` | `task`、`failure`、`timestamp` | 投影失败，整批回滚、队列项保留，下次重试。反复出现时队列会增长，最终触发 `unprojected_limit` |
| `background_failure`，`task:"dashboard_rollup"` | 同上 | 预聚合重算失败，该小时留在变更日志里，汇总按投影表现算，结果正确但变慢 |
| `background_failure`，`task:"audit_retention"` | 同上 | 清理整次失败，例如保留期设置读取失败；不会用默认值继续删除 |
| `guardrail.request_reclaimed` | `id`（前 12 位）、`operation_id` | warn 级别。一条检测卡住超过 30 秒后被重新领取并重新检测（`src/business/moderation/service.ts:164-168`）。偶发对应进程中断或检测器超时；频繁出现时查检测器延迟和护栏池等待。moderation 角色另外输出 `guardrail.claim_reclaimed` |

`background_failure` 由 `backgroundFailure(task)` 输出（`business-admin.ts:99-104`），各任务的接入位置见 `business-admin.ts:337-340`（投影、预聚合）和 `353`（清理）。

## 连接预算

各角色连接数见 [高并发推进计划第三节](HIGH_CONCURRENCY_PLAN_20261221.md)：单套部署默认约 63 个，business-admin 管理池按建议配置 8 时约 67 个；每个 moderation 实例约 5 个。client、worker 主库连接池由 4 改为 8（对齐 1212 对照点，邮件池仍为 4，不可配置），client 约 16、worker 约 17 个连接，升级后总连接数比此前增加 8。**上线前必须确认生产 PG 的 `max_connections`**（默认 100），并为迁移、运维和监控连接预留余量；多套 client/worker 或启用 moderation 时按实际实例数重新累加。本次上线额外的临时连接：`migrate` 1 个（一个事务）；离线回填命令 2 个，"启动后运行"时与 business-admin 同时存在。生产 `max_connections` 由运维确认。

## autovacuum

0046 对以下 11 张表设置 `autovacuum_vacuum_scale_factor = 0.01`，不改数据库级参数和其他存储参数：`security_audit_records`、`moderation_metric_facts`、`security_audit_dashboard_index`、`security_audit_dashboard_projection`、`late_audit_links`、`moderation_requests`、`moderation_request_bindings`、`security_audit_dashboard_queue`、`security_audit_dashboard_rollup`、`security_audit_dashboard_rollup_users`、`security_audit_dashboard_rollup_dirty`（均在 `business_archive`）。保留 180 天时审计记录表约每 1.8 天触发一次（估算，整改方案 C22 的推算）。核对：

```sql
SELECT relname, reloptions FROM pg_class
WHERE relnamespace = 'business_archive'::regnamespace AND reloptions IS NOT NULL ORDER BY relname;
```

## 错误码统一（Q13）的部署注意
本次与 Q13 错误码统一（`6ff2fc5f` 至 `6a539360`）使用同一版 xinyuzhou-api 时，部署前阅读 [`ERROR_CODE_UNIFICATION_20261229.md`](ERROR_CODE_UNIFICATION_20261229.md) 7.3「对外可见的行为变化」：部分运营接口的状态码（405、404、400）、code 名称、`Allow` 与 `X-Current-Revision` 响应头、英文消息会变化。Q13 没有迁移和新增配置项，回滚不涉及数据。
## 回滚

**迁移不回退。** 0038–0046 都是新增索引、表、触发器、约束、列和表参数，不改已有数据。代码回退到本次之前的版本不可行：`assertCaseSchema` 要求数据库登记的迁移条数和校验和与代码完全一致（`src/data/cases/migrations.ts:11-17`），business-admin 的健康检查调用它（`src/runtime/business-admin.ts:188-191`），已登记 0038–0046 的库上旧代码一直不就绪，部署脚本等不到 `/readyz`；旧版的迁移命令也会因条数不符报错。按 [案件库切换说明「故障处理与回退门槛」](../xyuno-backend/docs/CASE_ARCHIVE_CUTOVER.md) 的原则，在当前版本上修复。

可以安全保留的迁移和需要注意的点：

- 0038、0041：只是索引，增加少量写入成本。
- 0039、0045：审计记录写入时入队、投影表变化时追加变更日志，写入路径多一次插入。投影器和预聚合失败不影响写入，看板退回旧路径。
- 0040、0042、0044：只影响清理、保留期设置和回填，不影响其他流程。
- 0043：拒绝写入 `raw` 不是对象的记录（`23514`）。五条写入路径都写对象，正常不会触发。
- 0046：如需恢复默认，运维可执行 `ALTER TABLE ... RESET (autovacuum_vacuum_scale_factor)`；表参数不在迁移校验和内，不影响启动。

用配置恢复旧行为：

| 改动 | 恢复方式 |
| --- | --- |
| 看板明细总数上限 | `AUDIT_DASHBOARD_TOTAL_CAP=0` 不设上限 |
| 空闲提速 | `AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX=2000` |
| 管理端只读查询超时 | 最大只能设到 `BUSINESS_ADMIN_READ_TIMEOUT_MS=60000`，不能关闭 |
| 保留期清理 | 不能关闭；在页面把两项调到 3,650 天 |
| 独立护栏角色 | 当前未启用；已启用时按上文「回滚」 |
| client 多地址与重试 | 删除 `INFERENCE_MODERATION_ORIGINS` 和 `INFERENCE_MODERATION_CONNECT_RETRY`，回到单地址、不重试 |
| 案卷补投、用户同步速率 | 调整 `CASE_DELIVERY_*`、`USER_SYNC_*`；分组并发和 45 秒截止本身不能用配置关闭 |
| 护栏独立连接池 | 不能合并回管理池；可调 `BUSINESS_ADMIN_GUARDRAIL_POOL_MAX` |

修改环境变量后重启对应进程生效。

## 核对记录（2026-12-23）

配置表逐项对照 `src/runtime/config.ts:5-101`、`src/runtime/inference-moderation.ts:19-47`、`src/runtime/server.ts:62-80`、`173-209`、`src/runtime/moderation-role.ts:15-44`，并用 `serviceConfig` 对每个变量的边界值和非法值各调用一次，报错文案与表中一致。

命令在本机临时 PostgreSQL 18.3 集群上执行（`initdb` 到临时目录、仅 Unix socket、端口 55471，结束后 `pg_ctl stop` 并删除目录），Bun 1.4.4，源码树 `services/business-admin-server`：

1. 按 `migrateCaseSchema` 的方式逐个执行 0001–0042 并登记版本，模拟上线前的库；写入 300,000 条审计记录（30 天均匀分布），另写 2 条 `raw` 为 `null` 和 `[]` 的记录。
2. 存量检查第一条查询返回 2，第二条列出 `bad-array`（`array`）和 `bad-null`（`null`）。
3. `bun run migrate` 退出码 1，报错即上文 0043 的文案，迁移版本仍为 42。把两条 `raw` 改为对象后检查返回 0，再次 `migrate` 退出码 0，版本 46，约束 `security_audit_records_raw_object` 存在。
4. `audit-dashboard status`：`projector_version` 0、`backfill_target` 0、游标为空、`queue_length` 300,002（造数时 0039 的入队触发器已存在）。随后清空待投影队列，模拟 0039 之前已存在、需要回填扫描入队的历史记录。
5. `audit-dashboard backfill` 运行 3 秒后发送 SIGINT：输出两行进度（`rate_per_s` 39,841、35,971），随后 `audit_dashboard_backfill_interrupted`（`projected` 110,000，`backfill_target` 1，游标和 `covered_from` 为 2026-12-11T14:43Z），退出码 130。此时 `status` 的 `queue_length` 为 5,000（已入队未投影），`rollup_hours_dirty` 265。
6. 重跑 `backfill`：三行进度（31,949–36,284 条/秒），`audit_dashboard_backfill_done` 的 `projected` 190,002（两次合计 300,002，与记录数相同）、`rollup_hours` 720、`duration_ms` 26,291，退出码 0。其中投影约 5 秒，720 个小时的预聚合约 21 秒（每小时约 420 条）。生产规模的耗时由任务 19.4 实测。
7. 完成后 `status`：`projector_version` 1、游标和 `covered_from` 为 `null`、`queue_length` 0、`rollup_hours_built` 720、`rollup_hours_stale` 0、`rollup_hours_dirty` 1（当前小时，尚未结束）。再次 `backfill` 立即结束，`projected` 0。
8. 未迁移的空库上 `status` 输出 `audit_dashboard_maintenance_failed`，退出码 1。autovacuum 核对查询返回 11 张表，均为 `{autovacuum_vacuum_scale_factor=0.01}`。
9. moderation 角色：`bun run start:moderation`（临时案卷密钥）监听 `127.0.0.1:18091` 和 `127.0.0.1:18092`；`/readyz`、`/healthz` 返回 200 `{"status":"ok","service":"moderation-server"}`，公共入口业务路径 404，内部监听无令牌请求 401；SIGTERM 后退出。不设 `CASE_ARCHIVE_TOKEN_FILE` 时报 `Moderation role requires the case archive token`；`MODERATION_SERVER_PORT=abc` 报 `Invalid server port`；`MODERATION_INTERNAL_PORT=abc` 时进程以 `RangeError` 退出，退出码 1。

核对中按实现修正的内容：完成确认中 `rollup_hours_dirty` 在没有新写入时也会留下当前小时；`audit_dashboard_maintenance_failed` 写在标准错误；`INFERENCE_MODERATION_ORIGINS` 只保留协议、主机和端口；moderation 进程访问日志的 `service` 字段为 `business-admin-server`；0043 报错文案与错误码。

没有在本机执行的：部署脚本本身（需要 Linux 和 systemd）、保留期页面修改与每小时清理、client 经 moderation 角色的真实护栏请求。
