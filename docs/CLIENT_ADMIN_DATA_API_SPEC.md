# Client 与 Admin 数据存储及 API 规格
日期：2026-11-25（第 2 版）。性质：实施规格，不含代码。实施由 Sol 6.1 承担（根 `AGENTS.md`）。

第 1 版按“Business 新建 `account_summaries` 等表”设计。另一会话已在工作区实现了用户摘要的 Business 侧（未提交），本版以该实现为基线，只描述需要补充和调整的部分。

依据：
- [共享数据库方案](CLIENT_SHARED_DATABASE_DESIGN.md)：多个 Client server 共享一个库，worker 全库唯一。
- [一期架构](CLIENT_ADMIN_PHASE1_ARCHITECTURE.md) §13：已实现的用户摘要接口、本地副本与后台同步。
- [接入 API 设计](CLIENT_INGEST_API_DESIGN.md)：外层协议、水位。

## 0. 已确认的决定（2026-11-25）

| 编号 | 决定 |
|---|---|
| K1 | 用户摘要只有账号 ID 必填，其余字段可选；出现的字段覆盖，未出现的保持不变（沿用已实现规则） |
| K2 | 邮箱、手机号可以存入 Business，作为可选字段，不是必填 |
| K3 | 数据由 Client 主动调用 Business 的接口推送；统计字段按 Business 后台设置的间隔推送 |
| K4 | 保留已实现的 Business 后台同步（`UserSync`，按需读取 Client 的账号详情存为本地副本） |
| K5 | 账号页只保留一个“客户”页签和“管理员”页签；去掉“实时账号”页签。“客户”表格补齐原列表的列、筛选、排序、导出，并保留停用、编辑、创建、批量停用等操作 |
| K6 | 迁移 0006（`case_client_nodes`）不删、不改编号；新增迁移删除该表 |
| K7 | 继续实施数据聚合与 Client 侧推送 |

## 1. 现状基线（工作区未提交，已核对）

| 部分 | 位置 | 状态 |
|---|---|---|
| 摘要协议与解析 | `src/shared/ingest.ts` | 7 个可选字段；未知字段拒绝（`invalid_field`） |
| 摘要接收 | `POST /internal/v1/ingest/entities`，`src/api/ingest/user-summaries.ts`，挂在案卷内部监听，复用案卷 Bearer | 已实现，支持 `dry_run` |
| 摘要存储 | `business_archive.client_accounts`（迁移 `0008-client-accounts.sql`、`0009-client-account-data.sql`） | 已实现，含 `detail` 本地副本与同步状态列 |
| 后台同步 | `src/business/ingest/user-sync.ts`、`src/api/ingest/user-data-reader.ts`，`runtime/business-admin.ts` 每 5 秒一轮 | 已实现；读取 `GET /admin/v1/product/accounts/:id` |
| 运营命令后同步 | `runtime/business-admin.ts` `requestAfterCommand` | 已实现；不含 `batch-suspend` 与 `export` |
| 管理端读取 | `GET /admin/v1/product/user-summaries`、`/:account_id` | 已实现；只有关键词、状态筛选，按首次收到时间游标分页 |
| 前端 | `xyuno-business-admin/src/live/user-summaries.tsx`、`accounts-page.tsx` | 三个页签：客户（本地）、实时账号（Client）、管理员 |
| 通信节点 | `communication-node/transport.mjs` | Client 节点轮询；白名单含 `case-events`、`ingest/entities` |
| 测试 | `tests/split/user-summaries.test.ts` 13 项 | 2026-11-25 本会话复跑通过；`tsc` 通过 |
| Client 侧推送、统计、指标 | — | 未实现 |

迁移实际编号：`0006-case-client-nodes.sql`、`0007-round-robin-assignment.sql`、`0008-client-accounts.sql`、`0009-client-account-data.sql`。一期架构 §13 中写的 0006／0007／0008 与此不符，实施时一并修正文档。

## 2. 数据放在哪里

| 数据 | 权威位置 | Business 存放 | 怎么到 Business | 时效 |
|---|---|---|---|---|
| 账号资料与状态（含可选邮箱、手机号） | Client | `client_accounts` 摘要列 | Client 推送 `account.summary` | 秒级 |
| 账号完整详情 | Client | `client_accounts.detail` | Business 后台同步按需读取（K4） | 收到摘要或命令后 30 秒内；超过 24 小时自动重读 |
| 累计在线、最近活跃、已用数据量 | Client | `client_accounts` 统计列 | Client 按设置间隔推送 `account.stats` | 设置间隔，默认 15 分钟 |
| 当前在线人数 | Client `dashboard_presence` | `metric_values` | Client 每分钟推送 `accounts.online` | 1 分钟 |
| DAU、WAU、MAU、新增、登录用户数、登录次数 | Client 单库计算 | `metric_values` | Client worker 推送 `users.daily` | 15 分钟暂计，次日 00:10 定稿 |
| 看板六个视图、作品、对话、账本 | Client | 不存 | 转发 Client（现状） | 实时 |

字段来源的优先级：列表与搜索显示的列以 Client 推送的摘要和统计为准；`detail` 只用于详情抽屉。后台同步用 `detail` 补全摘要中为空的列（现有 `saveData` 的 `coalesce` 行为），不覆盖推送来的统计列。

## 3. Business 库迁移

### 3.1 `0010-drop-case-client-nodes.sql`（K6）

```sql
-- 0006 recorded which Client node sent each case, for per-database routing. Client servers now
-- share one database and are interchangeable, so the table is unused. 0006 stays unchanged
-- because environments that applied it verify its checksum.
DROP TABLE IF EXISTS business_archive.case_client_nodes;
```

在 `src/data/cases/migrations.ts` 的列表末尾追加。

### 3.2 `0011-client-account-fields.sql`：列表字段与统计

```sql
ALTER TABLE business_archive.client_accounts
    ADD COLUMN xiaohongshu_id    text,
    ADD COLUMN is_beta           boolean,
    ADD COLUMN suspension_reason text,
    ADD COLUMN account_revision  integer,
    ADD COLUMN email             text,
    ADD COLUMN phone             text,
    ADD COLUMN online_ms         bigint,
    ADD COLUMN last_active_at    timestamptz,
    ADD COLUMN used_data_bytes   bigint,
    ADD COLUMN stats_revision    bigint CHECK (stats_revision >= 0),
    ADD COLUMN stats_at          timestamptz;
CREATE INDEX client_accounts_tenant_created ON business_archive.client_accounts(tenant_id, created_at DESC, account_id DESC) WHERE NOT deleted;
CREATE INDEX client_accounts_tenant_active  ON business_archive.client_accounts(tenant_id, last_active_at DESC NULLS LAST, account_id DESC) WHERE NOT deleted;
```

- 删除账号（`deleted: true`）时，新增列与原有摘要列一样清空，只留 ID 和版本。
- `stats_revision` 与摘要的 `revision` 相互独立。

### 3.3 `0012-ingest-settings-metrics.sql`：设置、水位、指标

```sql
CREATE TABLE business_archive.ingest_settings (
    singleton   boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    stats_interval_minutes integer NOT NULL DEFAULT 15 CHECK (stats_interval_minutes BETWEEN 1 AND 1440),
    revision    integer NOT NULL DEFAULT 0,
    updated_by  text,
    updated_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO business_archive.ingest_settings DEFAULT VALUES;
CREATE TABLE business_archive.ingest_settings_revisions (
    revision    integer PRIMARY KEY,
    stats_interval_minutes integer NOT NULL,
    actor_id    text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE business_archive.ingest_checkpoints (
    stream                    text PRIMARY KEY,
    acked_through_seq         bigint NOT NULL,
    acked_through_occurred_at timestamptz,
    pending                   integer NOT NULL,
    blocked                   integer NOT NULL,
    oldest_pending_at         timestamptz,
    client_node               text,
    received_at               timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE business_archive.metric_values (
    metric         text NOT NULL,
    metric_version integer NOT NULL,
    tenant_id      text NOT NULL,              -- '*' 为全局
    grain          text NOT NULL CHECK (grain IN ('minute','day')),
    period_start   timestamptz NOT NULL,
    value          numeric,
    status         text NOT NULL CHECK (status IN ('provisional','final')),
    fact_watermark timestamptz NOT NULL,
    revision       bigint NOT NULL CHECK (revision >= 0),
    received_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (metric, metric_version, tenant_id, grain, period_start)
);
CREATE INDEX metric_values_recent ON business_archive.metric_values(metric, tenant_id, period_start DESC);
```

`minute` 粒度只用于当前在线人数，保留 7 天；清理放进 Business 已有的后台循环。

## 4. Client → Business 内部接口

全部在 Business 案卷内部监听上，复用案卷 Bearer（`CASE_ARCHIVE_TOKEN_FILE`）；只有一个 Client 来源，不需要按来源的凭据。外层、逐条结果、`dry_run` 与已实现的 `ingest/entities` 一致。

通信节点 client-to-business 白名单追加：`GET /internal/v1/ingest/settings`、`POST /internal/v1/ingest/metrics`、`POST /internal/v1/ingest/checkpoints`。

### 4.1 `POST /internal/v1/ingest/entities`（已实现，扩展）

#### `account.summary` 字段扩展

`src/shared/ingest.ts` 的 `accountSummaryFields` 追加以下可选字段，规则与现有字段相同（`null` 或空串清空，未出现不变，类型不符整条 `invalid_field`）：

| 字段 | 类型与上限 | 来源 |
|---|---|---|
| `xiaohongshu_id` | 文本 ≤ 40 | `accounts.xiaohongshu_id` |
| `is_beta` | 布尔 | `account_management.is_beta` |
| `suspension_reason` | 文本 ≤ 500 | `accounts.suspension_reason` |
| `account_revision` | 非负整数 | `accounts.revision`，供列表上的写操作带版本 |
| `email` | 文本 ≤ 320 | `email_accounts.email`（K2，可选） |
| `phone` | 文本 ≤ 40 | `contact_phones`（K2，可选） |

`registration_source` 继续由 Client 按现有规则给出（管理员创建为 `admin`，未填为空）。

现有解析只接受字符串值；布尔与整数字段需要在 `parseAccountSummary` 中按字段类型分别校验。

#### 新类型 `account.stats`

```json
{ "type": "account.stats", "schema_version": 1, "entity_id": "acc_8f21", "revision": 10240,
  "data": { "online_ms": 18230000, "last_active_at": "2026-11-25T08:14:30Z", "used_data_bytes": 5242880 } }
```

| 规则 | 内容 |
|---|---|
| 必填 | `entity_id`、`revision` |
| `data` | 三个字段都可选，`null` 表示未知，不当作 0 |
| 覆盖 | `revision` 大于 `stats_revision` 才写入，否则 `stale`；相等为 `duplicate` |
| 账号不存在 | 新建只含 ID 的行并写入统计（与运营命令先于摘要时的处理一致），不拒绝 |
| 不触发后台同步 | 统计变化不调用 `requestSync`，避免每个间隔对全部活跃账号回读 Client |

`receive()` 按 `type` 分发到摘要或统计的处理；同一批可以混合两种类型。

### 4.2 `GET /internal/v1/ingest/settings`（新增）

```json
{ "code": "ok", "data": { "revision": 3, "stats_interval_minutes": 15, "batch_items": 500 }, "message": "成功" }
```

Client worker 启动时与每 60 秒读取一次。读取失败时沿用上次成功的值；从未成功时用默认 15 分钟。

### 4.3 `POST /internal/v1/ingest/metrics`（新增）

```json
{
  "items": [
    { "type": "users.daily", "schema_version": 1, "metric_version": 1, "tenant_id": "dealer-1024",
      "period": { "grain": "day", "date": "2026-11-25" }, "revision": 10301, "status": "provisional",
      "fact_watermark": "2026-11-25T16:15:00+08:00",
      "data": { "dau": 1284, "wau": 5120, "mau": 15402, "active_90d": 30110, "new": 87, "login_users": 960, "logins": 1530 } },
    { "type": "accounts.online", "schema_version": 1, "metric_version": 1, "tenant_id": "*",
      "period": { "grain": "minute", "start": "2026-11-25T08:15:00+08:00" }, "revision": 10302, "status": "final",
      "fact_watermark": "2026-11-25T08:15:00+08:00", "data": { "online": 213 } }
  ]
}
```

- `data` 的每个键拆成 `metric_values` 的一行，`metric = type + '.' + 键`。
- 按主键与 `revision` 覆盖；更小为 `stale`，相等为 `duplicate`。
- 全局值由 Client 以 `tenant_id: "*"` 单独上报。单库计算是准确值，Business 不做跨租户相加。

### 4.4 `POST /internal/v1/ingest/checkpoints`（新增）

格式见接入 API §6。Business 用 `account.stats` 的 `acked_through_occurred_at` 作为列表上的“统计于”时间。

## 5. Admin 管理端接口

### 5.1 客户列表 `GET /admin/v1/product/user-summaries`（扩展，K5）

在现有接口上补齐原客户列表（`business/product/accounts.ts:13–27、116–121`）的参数，语义保持一致：

| 参数 | 规则 |
|---|---|
| `q` | 包含匹配，忽略大小写，范围：账号 ID、显示名、小红书号、平台用户 ID；≤ 200 字 |
| `status` | 逗号分隔，多选；取值同原列表 |
| `missing` | `true` 时只看未填小红书号 |
| `beta` | `true`、`false` 或两者 |
| `sources` | 逗号分隔，`admin` 为管理员创建，`unknown` 为未填写 |
| `sort` | `field:asc|desc`，`field` 取 `created_at`、`name`、`used_data_bytes`、`online_ms`、`last_active_at`、`is_beta`、`product_status`、`registration_source`；空值始终在最后，ID 并列排序。缺省按 `created_at:desc` |
| `limit` | 1–100，默认 30 |
| `cursor` 或 `page` | 二选一，同时提供返回 `invalid_pagination`；返回 `total` |
| `tenant_id` | 只能收窄管理员自身范围（现有规则） |
| `mode` | 现有，`deep` 仍返回 422 |

导出：`GET /admin/v1/product/user-summaries/export`，同样的筛选参数，从本地生成 CSV，列与原导出相同，上限 10 万条（`export_too_large`），沿用防公式注入处理。

返回在现有字段外增加：每行 `xiaohongshu_id`、`is_beta`、`suspension_reason`、`account_revision`、`online_ms`、`last_active_at`、`used_data_bytes`、`email`、`phone`；顶层 `total`、`page`（使用页码时）、`online`（最近一次全局或本租户 `accounts.online`，无数据为 `null`）、`stats_synced_at`、`stats_interval_minutes`。

现有按 `first_seen_at` 的游标格式不再使用；游标改为与 `sort` 相同的 `[排序值, account_id, sort]`，旧游标返回 `invalid_cursor`。

### 5.2 写操作（继续转发 Client）

| 操作 | 路径（不变） | 成功后 |
|---|---|---|
| 编辑、停用、恢复、注销、重置 SK | `/admin/v1/product/accounts/:id[/...]` | 现有 `requestAfterCommand` 标记待同步 |
| 创建 | `/admin/v1/product/accounts/create` | 同上（取返回的 ID） |
| 批量停用 | `/admin/v1/product/accounts/batch-suspend` | **补充**：对请求体中逐项成功的账号逐个 `requestSync` |

Client 执行写操作后在同一事务中把账号标为待推送摘要（§6.2），所以列表会在秒级收到新摘要；后台同步再补全 `detail`。

### 5.3 数据接入设置（新增）

| 方法与路径 | 权限 | 说明 |
|---|---|---|
| `GET /admin/v1/data-access/settings` | 超级管理员 | `stats_interval_minutes`、`revision`、更新人与时间 |
| `PATCH /admin/v1/data-access/settings` | 超级管理员 | 请求 `{ "stats_interval_minutes": 30, "revision": 3 }`；范围 1–1440（`invalid_interval`）；版本不符 409 `revision_conflict`；写修改历史 |
| `GET /admin/v1/data-access/status` | 超级管理员 | 各数据流水位、积压与状态（健康／滞后／无响应／阻塞） |

写法与现有 `PATCH /dashboard/settings`（`business/product/dashboard-snapshots.ts` `changeDashboardSettings`）一致。

### 5.4 工作台指标 `GET /admin/v1/product/workbench/business-metrics`（新增）

参数：`metrics`（逗号分隔，如 `dau,new,login_users`）、`days`（1–90，默认 7）。租户管理员只读本租户，超级管理员读 `*` 或指定租户。返回每日值、`status`、`fact_watermark`；没有记录的日期返回 `null`，不返回 0。

## 6. Client 侧

### 6.1 Client 库迁移 `0009-ingest-outbox.sql`

登记到 `src/data/migrations/manifest.ts` 的增量列表。

```sql
CREATE TABLE ingest_outbox (
  seq             bigserial PRIMARY KEY,
  stream          text NOT NULL,             -- 'account.summary'
  item_key        text NOT NULL,             -- account_id
  state           text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','blocked','acked')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_result     jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  acked_at        timestamptz
);
CREATE UNIQUE INDEX ingest_outbox_pending ON ingest_outbox(stream, item_key) WHERE state = 'pending';
CREATE TABLE ingest_state (
  stream       text PRIMARY KEY,
  revision_seq bigint NOT NULL DEFAULT 0,
  cursor       jsonb,
  last_run_at  timestamptz
);
```

- 摘要只“标脏”：`INSERT … ON CONFLICT DO NOTHING`。投递时读取账号最新状态，多次修改只发一次。
- `revision` 由 worker 在发送前从 `ingest_state.revision_seq` 取号，单调递增。
- 统计与指标不进 outbox：由 worker 按间隔现算现发，失败下一轮重算。

### 6.2 标脏调用点

| 业务动作 | 位置 |
|---|---|
| 邮箱注册 | `business/auth/email.ts` 注册事务 |
| SK 首次登录建账号 | `data/repositories/identity.ts:22` 所在事务 |
| 登录成功（更新 `last_login_at`） | `business/auth/browser-sessions.ts` `issue()` 事务 |
| 管理员编辑、停用、恢复、注销、批量、内测切换、创建 | `business/product/accounts.ts` 各写入事务 |
| 用户修改昵称、绑定手机号等资料 | 对应写入事务 |

业务层通过端口 `IngestRecorder.markAccountDirty(uow, accountId)` 调用；未配置 Business 接入时为空实现，业务行为不变。

### 6.3 worker 任务（`runtime/ingest-delivery.ts`，只在 worker 角色启动）

| 任务 | 频率 | 内容 |
|---|---|---|
| 摘要投递 | 每 2 秒 | 认领待发（`FOR UPDATE SKIP LOCKED`，每批 ≤ 500）→ 读取最新账号字段 → 取号 → `POST ingest/entities` → 按逐条结果写 `acked`／`blocked`；网络失败指数退避，最长 5 分钟 |
| 读取设置 | 每 60 秒 | `GET ingest/settings`，更新本地间隔 |
| 账号统计 | 按设置间隔 | 选出 `account_activity.last_active_at` 或内容量自上次以来有变化的账号，分批推送 `account.stats`；每日 03:00 全量一次 |
| 当前在线 | 每 60 秒 | 按租户与全局计算 `dashboard_presence` 近 90 秒在线，推送 `accounts.online` |
| 日指标 | 每 15 分钟；上海时间 00:10 后首次运行时定稿前一日 | 按租户与全局计算 `users.daily`，推送 |
| 水位 | 每 60 秒 | `POST ingest/checkpoints` |
| 每日核对 | 03:00 | 全部账号重新标脏一次；Business 有而 Client 已不存在的账号由 Business 后台同步的 404 处理（现有） |

日指标口径：DAU 为当日 `account_activity_days.active_ms > 0` 的账号数；WAU、MAU、90 日为截至当日回溯 7、30、90 个自然日的去重账号数；`new` 为当日注册数；`login_users`、`logins` 为当日登录成功的去重账号数与次数（来源为 `browser_sessions` 签发记录）。均按上海自然日。

## 7. 前端（K5）

| 改动 | 文件 |
|---|---|
| 去掉“实时账号”页签；`accountKind` 只区分客户与管理员；原带 `record` 的链接打开客户页签并定位到该账号 | `src/live/accounts-page.tsx` |
| 客户表格补齐列：账号（昵称与 ID）、小红书号、内测、状态、注册来源、已用数据量、累计在线、最近活跃、注册时间、数据同步状态；列标题与说明沿用 `metric-descriptions.ts` 中现有文案 | `src/live/user-summaries.tsx` |
| 补齐筛选（状态多选、内测、注册来源、缺小红书号）、列排序、页码分页与总数、导出 | 同上；复用 `@xinyuzhou/admin-ui` 的 `ListPage`、`DataTable`、列筛选与排序组件，与原列表一致 |
| 保留原列表的行操作与批量操作：编辑、停用／恢复、注销、重置 SK、创建、批量停用；调用原有转发接口，带 `account_revision` | 复用 `pages.tsx` 中账号模块现有的操作表单与 `ActionDialog`，不另写一套 |
| 列表上方显示“在线 N”与“在线时长与数据量统计于 HH:MM，每 N 分钟同步”；统计为空显示“—” | 同上 |
| 详情抽屉：本地 `detail`；写操作入口与原详情一致 | `src/live/customer-account.tsx` |
| 系统配置“数据接入”页：统计同步间隔（1–1440 分钟），双列布局、未保存关闭检查、409 冲突提示；同步状态表 | 新建 `src/live/data-access.tsx`，导航挂在“系统配置” |
| 工作台“业务概览”卡片 | `src/live/workbench.tsx` |
| 演示数据与测试同步更新 | `src/demo/accounts.ts`、`src/tests/` |

## 8. 实施批次

每批一个功能、一个 commit，双端推送到 `mark`。工作区中另一会话的未提交改动需先由其作者提交，后续批次在其基础上进行。

| 批次 | 内容 |
|---|---|
| S1 | 迁移 0010 删除 `case_client_nodes`；修正一期架构 §13 的迁移编号 |
| S2 | 摘要字段扩展、`account.stats`、迁移 0011、批量停用后同步 |
| S3 | 设置表与接口、`ingest/settings`、`ingest/checkpoints`、迁移 0012 的设置与水位部分、节点白名单 |
| S4 | 客户列表接口补齐筛选、排序、页码、导出 |
| S5 | 前端：单一客户页签、表格列、筛选排序、操作、数据接入页 |
| S6 | Client 侧：outbox 迁移、标脏端口与调用点、worker 摘要投递与统计推送 |
| S7 | 数据聚合：Client 日指标与在线人数、`ingest/metrics`、`metric_values`、工作台接口与卡片 |

## 9. 验收要点

| 用例 | 期望 |
|---|---|
| 摘要只带 ID、或带邮箱手机号 | 都接受；不带的字段保持原值 |
| 布尔、整数字段类型错误 | 该条 `invalid_field`，同批其他条正常 |
| 统计先于摘要到达 | 建只含 ID 的行并写入统计 |
| 统计旧版本 | `stale`，不覆盖 |
| 修改同步间隔 | Client 60 秒内读到，下一轮按新间隔；旧版本提交 409 |
| 客户列表筛选、排序、分页、导出 | 与原 Client 列表对同一数据的结果一致（统计列允许同步间隔内的差异） |
| 列表上的停用、编辑 | 转发 Client 成功；秒级收到新摘要，行状态更新 |
| 批量停用 | 逐项成功的账号都进入待同步 |
| 0010 在已执行 0006 的库与全新库上 | 都能顺利迁移 |
| 日指标 | 与在 Client 库直接计算的结果一致；未上报的日期显示“—” |
| 只有一个 worker | 两个 worker 同时启动，第二个退出，指标不重复推送 |
| 租户管理员 | 列表、导出、工作台只含本租户 |

## 10. 待确认

1. 另一会话的未提交改动何时提交；本规格各批次以它为基线。
2. Business 库是否需要为 `q` 的包含匹配建 `pg_trgm` 索引（数据量大时）。
