# Client 数据上报 API、SDK 与后台累计方案
> **已被替代** （2026-11-25 起已被[共享数据库方案](CLIENT_SHARED_DATABASE_DESIGN.md)替代：多个 Client server 共享一个库，不再需要跨来源去重与累计。§4 SDK 结构仍沿用，见该方案 §5.3。）
日期：2026-11-25。性质：设计，不含代码、迁移或部署。2026-11-25 用户已确认 §9 全部事项，与当前系统的差距见 §10。

本文把每个 Client 向 Business 上报数据的方式整理成一份对接规范：上报什么（数据流目录）、怎样上报（HTTP API）、Client 侧怎样接入（SDK），以及 Business 收到多个 Client 的数据后怎样累计相加。

依据与分工：
- 来源、身份分层、数据接入契约：[Client 数据接入、鉴权与整合设计](CLIENT_DATA_ACCESS_DESIGN.md)（下称“接入设计”）。
- 请求外层、逐条结果、水位：[Client → Admin 数据接入 API 设计](CLIENT_INGEST_API_DESIGN.md)（下称“接入 API”）。本文 §3 只汇总要点，冲突时以接入 API 为准。
- 看板字段的合并类型、作品事实表、热度归一化：[数据看板多来源方案](DASHBOARD_MULTI_SOURCE_DESIGN.md)（下称“多来源方案”）。
- 指标业务口径：[Dashboard 数据采集方案](DASHBOARD_DATA_COLLECTION_DESIGN.md)。

## 0. 前提与 P1

| 前提 | 内容 |
|---|---|
| 多个 Client | 同一份 `xinyuzhou-api` 代码部署多套，每套一个 Client 库，即一个来源（接入设计 Q1，已确认） |
| 来源标识 | 首版“一个 Client 部署 = 一个通信节点 = 一个来源”，`source_id` 直接使用通信节点的 `node_id`（2026-11-25 已确认，见 §10 X1） |
| 租户 | 平台经销商，全局唯一，由 Service Admin 分配（接入设计 §0.1） |
| 平台用户键 | `tenant_id + upstream_user_id`；没有上游身份的本地账号用 `source_id + account_id` |
| 作品 | 只存在于一个来源的库内，用（`source_id`、`work_id`）标识 |

**P1 已确认选 B（2026-11-25）**：同一用户可以在多个 Client 活跃，租户不独占绑定来源。人数一律按平台用户键跨来源去重。

## 1. 总体结构

```mermaid
flowchart LR
  subgraph C["每个 Client（来源）"]
    Biz["业务代码<br/>登录、对话、点赞…"] -->|"recordEvent / recordEntity<br/>与业务同事务"| OB[("ingest_outbox")]
    Job["指标任务<br/>按周期计算"] -->|"recordMetric / recordUserDaily"| OB
    OB --> D["投递器<br/>认领、发送、确认"]
    CC["契约缓存"] -.-> Biz
    CC -.-> Job
    CK["水位上报"] 
  end
  D -->|"本机出站节点 → mTLS → Business 节点"| R
  CK --> R
  subgraph B["Business"]
    R["接收层<br/>身份、契约、校验、去重"] --> L0[("L0 来源原值")]
    L0 --> M["累计任务<br/>标脏 → 重算"]
    M --> L1[("L1 跨来源合并值")]
    L1 --> Q["看板 / 工作台查询"]
  end
```

三条原则贯穿全文：
1. **Client 只报“本来源的事实”，不报“全局结论”**。热度、P95、比率、跨来源人数都由 Business 算。
2. **Business 收到数据时不做加法，只覆盖本来源的原值**。累计结果总是从各来源的当前原值重新计算，所以重试、迟到、更正都不会重复累加。
3. **缺失不等于零**。某来源某周期有没有数据，由它的水位决定。

## 2. 数据流目录

每个数据流在 `src/shared/ingest/streams/` 中定义一次，Client 和 Business 共用。下表是看板及工作台首批需要的全部数据流。

### 2.1 五种形态

| 形态 | 含义 | 唯一键 | 去重与覆盖 | 接口 |
|---|---|---|---|---|
| 事件 event | 已发生、不会再改的事实 | （来源、`event_id`） | 只追加，重复丢弃 | `ingest/events` |
| 实体 entity | 对象的当前状态 | （来源、`type`、`entity_id`） | `revision` 大者覆盖 | `ingest/entities` |
| 指标 metric | 来源内已聚合的计数或分项 | （来源、`type`、`metric_version`、`tenant_id`、`grain`、`period_start`、维度） | `revision` 大者覆盖 | `ingest/metrics` |
| 用户日活动 user_daily | 每个平台用户在一个自然日内的少量计数 | （来源、`date`、`user_key`） | 按（来源、`date`、分片）整片覆盖，见 §3.4 | `ingest/user-daily` |
| 水位 checkpoint | 每个数据流已送达到哪里 | （来源、数据流） | 单调前进 | `ingest/checkpoints` |

user_daily 是本文相对接入 API 新增的形态，替代接入设计 §4.3 的 `users.active_keys.daily`：除了用户键，还带当日活跃时长和对话计数，使 DAU、WAU、MAU、时长分布、留存、漏斗都能在 Business 跨来源精确去重。它只含平台 ID 与计数，不含资料、联系方式和正文。

### 2.2 事件流

| type | 记录位置 | 主要字段 | 用途 |
|---|---|---|---|
| `auth.login.succeeded` | 浏览器会话签发事务 | 账号、方式、会话 ID | 登录记录、登录用户数（接入 API §4.2） |
| `auth.login.denied` | 登录拒绝处 | 账号、原因 | 安全审计（接入 API §4.3.1） |
| `auth.logout`、`auth.session.revoked` | 登出、撤销事务 | 会话 ID、原因 | 登录记录 |
| `api.request.completed` | SK 直接调用结束时 | 接口、状态、耗时、模型 | API 调用记录（接入 API §4.7） |

事件流只用于需要逐条查看的场景。看板统计一律使用指标与 user_daily，不在 Business 用事件现场计数。

### 2.3 实体流

| type | 触发 | 字段 | 用途 |
|---|---|---|---|
| `work.index` | 作品发布、修改、下架、权重变化、点赞或收藏变化后；另每日全量对账一次 | 多来源方案 §4.3 `work_index` 的字段 | 作品列表、筛选、当前点赞收藏、推流权重 |
| `account.index` | 契约开启时 | 账号 ID、租户、状态、注册时间、显示名 | 跨来源搜索账号（接入设计 §4.5，默认关闭） |

点赞、收藏这类高频变化不逐次上报：SDK 在事务内只标记“该作品需重报”，投递器每 60 秒合并同一作品的多次变化，读取最新状态后上报一次，`revision` 取作品行的更新序号。

### 2.4 用户日活动流 `users.daily`

| 字段 | 含义 |
|---|---|
| `date` | 上海自然日 |
| `user_key` | 平台用户键，见 §0 |
| `tenant_id` | 用户所属租户 |
| `active_ms` | 该来源当日有效活跃时长，来自 `account_activity_days.active_ms` |
| `turns_accepted`、`turns_succeeded` | 当日被接受、成功产出的对话轮次 |
| `registered` | 当日是否在该来源注册 |
| `features` | 当日使用过的功能编码列表（可选，用于功能使用人数跨来源去重） |

只上报当日有正活跃或有对话的用户。当天每 15 分钟上报暂计值，次日 00:10 上报定稿值。

### 2.5 指标流

按多来源方案 §4.2 的清单上报，下表补上 `type`、粒度和合并类型。人数类指标改由 `users.daily` 计算，这里不再列出跨来源用的人数指标；来源内的 `users.dau` 等保留，只用于与 Client 库对账。

| type | 粒度 | 维度 | 合并类型 | 看板字段 |
|---|---|---|---|---|
| `users.new` | day | 注册来源 | SUM | 新增用户、`sources` |
| `features.calls` | hour | 功能 | SUM | 调用次数、`trends`、`heatmap` |
| `features.result` | hour | 功能、结果（成功／失败／取消） | SUM，比率由 Business 算 | 成功率、取消率 |
| `features.failure` | hour | 功能、原因码 | SUM | `alerts`、`errors` |
| `features.duration` | hour | 功能、桶 | HISTOGRAM | P95 |
| `features.duration_sum` | hour | 功能 | MEAN 的合计部分 | 平均耗时 |
| `presence.sample` | minute | 类别（登录、游客、活跃会话） | ALIGNED_SERIES | `online`、`online_series`、`series`、`online_peak` |
| `tasks.inflight` | minute | 状态（pending、running） | ALIGNED_SERIES，取最新 | 在途任务 |
| `works.daily` | day | 作品 | ENTITY_FACTS | 多来源方案 §4.3 `work_daily_facts` |
| `auth.logins.daily` | day | 方式 | SUM | 登录次数 |

`presence.sample` 跨来源相加的含义是“各来源在线会话之和”，同一用户同时在两个 Client 在线计两次（已确认接受）。展示要求：
- 指标名称写“在线（各 Client 合计）”，不写“在线人数”。
- 指标说明（`MetricHelp`）写明：“按各 Client 分别采样后相加。同一用户同时在多个 Client 在线会重复计数，与去重后的 DAU 不可直接比较。”
- 超级管理员按来源展开时显示每个 Client 的分项与采样时间。
- 若以后需要去重在线人数，再增加 5 分钟粒度的在线用户键流，首批不做。

### 2.6 上报频率汇总

| 形态 | 节奏 | 定稿 |
|---|---|---|
| 事件 | 业务事务提交后，投递器每 5 秒拉取一次 | 不需要 |
| 实体 | 合并后每 60 秒；每日 03:00 全量对账 | 不需要 |
| minute 指标 | 每 60 秒 | 不需要 |
| hour 指标 | 当前小时每 5 分钟暂计；小时结束后 5 分钟定稿 | `final` |
| day 指标、`users.daily` | 当天每 15 分钟暂计；次日 00:10 定稿 | `final` |
| 水位 | 每 60 秒 | — |

## 3. HTTP API

全部接口在 Business 的内部监听上，只经通信节点访问。身份按接入设计 §2：mTLS 节点证书、接收节点注入的 `X-Xyuno-Peer-Source`、该来源 Bearer、数据接入契约。请求体不带来源字段。

### 3.1 接口清单

| 方法与路径 | 用途 |
|---|---|
| `GET /internal/v1/ingest/contract` | 读取本来源开放的数据流、`schema_version`、限额 |
| `POST /internal/v1/ingest/events` | 投递事件 |
| `POST /internal/v1/ingest/entities` | 投递实体 |
| `POST /internal/v1/ingest/metrics` | 投递指标 |
| `POST /internal/v1/ingest/user-daily` | 投递用户日活动分片（本文新增） |
| `POST /internal/v1/ingest/checkpoints` | 上报水位 |
| 投递接口加 `?dry_run=1` | 只校验不入库 |

通信节点 Client → Business 方向的白名单需加入 `user-daily`。

### 3.2 公共规则（摘自接入 API §3）

- 外层 `{ "batch_id": UUID, "items": [...] }`；每批最多 500 条、1 MiB，单条最多 8 KiB；超限 413。
- 每条公共字段：`type`、`schema_version`、`tenant_id`、`seq`、`data`；事件另有 `event_id`、`occurred_at`；实体另有 `entity_id`、`revision`、可选 `deleted`；指标另有 `report_id`、`metric_version`、`period`、`dimensions`、`value`、`components`、`status`、`coverage`、`fact_watermark`、`computed_at`、`revision`。
- HTTP 200 表示整批已处理，`results` 逐条给 `accepted`／`duplicate`／`stale`／`conflict`／`rejected`。
- 整批失败只用于 401、403、413、429、503；超时和 5xx 用同一批记录重试。

### 3.3 指标记录示例

```json
{
  "type": "features.calls",
  "schema_version": 1,
  "tenant_id": "dealer-1024",
  "seq": 88123,
  "report_id": "3f8b6d0a-0d4e-4a51-9f0e-6b7e2c1a9d55",
  "metric_version": 1,
  "period": { "grain": "hour", "start": "2026-11-25T08:00:00+08:00" },
  "dimensions": { "feature": "conversation_turn" },
  "value": "412",
  "status": "final",
  "coverage": "complete",
  "fact_watermark": "2026-11-25T09:04:58+08:00",
  "computed_at": "2026-11-25T09:05:02+08:00",
  "revision": 3
}
```

`revision` 在同一个（type、版本、租户、周期、维度）下单调递增。Client 用业务库中的序列或“定稿次数 × 1000 + 暂计次数”生成，不能用时间戳，避免时钟回拨。

### 3.4 用户日活动分片 `ingest/user-daily`

一天的活跃用户可能有数万人，不能放进单条记录。按分片上报：

```json
{
  "batch_id": "2c1b…",
  "items": [
    {
      "type": "users.daily",
      "schema_version": 1,
      "date": "2026-11-25",
      "shard": 3,
      "shard_count": 16,
      "revision": 12,
      "status": "provisional",
      "fact_watermark": "2026-11-25T16:15:00+08:00",
      "rows": [
        { "user_key": "dealer-1024:dev-77812", "tenant_id": "dealer-1024", "active_ms": 1820000,
          "turns_accepted": 14, "turns_succeeded": 13, "registered": false, "features": ["conversation_turn", "work_like"] }
      ]
    }
  ]
}
```

- 分片规则：`shard = hash(user_key) mod shard_count`，`shard_count` 由契约下发，默认 16。哈希函数在 SDK 中固定，所有来源一致。
- 覆盖语义：Business 用这一片的 `rows` **整片替换**（来源、`date`、`shard`）下的旧数据，条件是 `revision` 更大。整片替换使“用户从名单中消失”（例如更正后不再算活跃）也能被正确反映。
- 一片超过 8 KiB 时，SDK 自动增大 `shard_count` 并在下一次上报中整天重报；Business 对同一（来源、`date`）发现 `shard_count` 变化时，以新 `shard_count` 的全部分片到齐为准，到齐前继续使用旧数据。
- 每条 `rows` 的 `tenant_id` 必须是平台租户并在该来源允许范围内；任一行不合格，整片 `rejected`，原因带行号。

### 3.5 契约返回的新增内容

```json
{
  "streams": {
    "users.daily": { "mode": "store", "schema_versions": [1], "shard_count": 16 },
    "features.calls": { "mode": "store", "schema_versions": [1], "metric_versions": [1] },
    "work.index": { "mode": "store", "schema_versions": [1] }
  },
  "definitions_hash": "sha256:9c1e…"
}
```

`definitions_hash` 是共享数据流定义（§4.1）的摘要。Client 启动时比对自身的定义摘要，不一致时记录告警并只上报双方都支持的 `schema_version`。这能发现“各来源代码版本不同”的情况。

## 4. Client SDK

SDK 是 `xinyuzhou-api` 内的模块，遵守三层边界：业务层只依赖端口接口，不依赖 HTTP 和数据库。多套 Client 部署同一份代码，SDK 随代码一起发布。

### 4.1 模块布局

| 层 | 路径 | 内容 |
|---|---|---|
| shared | `src/shared/ingest/streams/*.ts` | 每个数据流一个文件：`type`、形态、`schema_version`、字段校验、维度枚举、合并类型、直方图桶边界 |
| shared | `src/shared/ingest/index.ts` | 公共类型、原因码、`definitionsHash()`、`userKey()`、`shardOf()` |
| 业务层端口 | `src/business/ports/ingest.ts` | `IngestRecorder`、`MetricSource` 接口 |
| 数据层 | `src/data/ingest/outbox.ts` | `ingest_outbox`、`ingest_dirty_entities` 表与仓储 |
| 基础设施 | `src/infrastructure/ingest/http-client.ts` | 调用 §3 接口，经本机出站节点，带来源 Bearer |
| 运行时 | `src/runtime/ingest-delivery.ts` | 投递器、契约缓存、水位上报；并入现有后台 Worker，复用 `worker-lease.ts` 的租约 |
| 运行时 | `src/runtime/ingest-metrics.ts` | 指标调度：按 §2.6 节奏调用各 `MetricSource` |

现有 `runtime/case-delivery.ts` 是同类可靠投递的先例，投递器沿用它的“短事务认领、事务外发送、另开事务确认”结构。

### 4.2 数据流定义

```ts
// src/shared/ingest/streams/features-calls.ts
export const featuresCalls = defineMetricStream({
  type: 'features.calls',
  schemaVersion: 1,
  metricVersion: 1,
  grain: 'hour',
  dimensions: { feature: featureCodes },   // 有限枚举
  merge: 'SUM',
});

// src/shared/ingest/streams/users-daily.ts
export const usersDaily = defineUserDailyStream({
  type: 'users.daily',
  schemaVersion: 1,
  row: {
    active_ms: nonNegativeInt(16 * 3600_000),
    turns_accepted: nonNegativeInt(),
    turns_succeeded: nonNegativeInt(),
    registered: boolean(),
    features: setOf(featureCodes),
  },
});
```

`define*Stream` 返回的对象同时被三处使用：Client 写 outbox 前校验、Business 接收时校验、Business 累计任务选择合并方法。新增数据流只需增加一个定义文件并注册。

### 4.3 业务代码调用的端口

```ts
export interface IngestRecorder {
  /** 与业务同事务写入事件；契约未开放该流时不写入，直接返回。 */
  recordEvent<T>(tx: Tx, stream: EventStream<T>, input: {
    tenantId: string; occurredAt: Date; data: T; eventId?: string;
  }): Promise<void>;

  /** 标记实体需要重报；投递器合并后读取最新状态上报。 */
  markEntityDirty(tx: Tx, stream: EntityStream, entityId: string): Promise<void>;
}
```

- 调用失败（例如 outbox 写入失败）会使业务事务回滚。只有确定“业务成功必须伴随记录”的流才放在同一事务内（如登录成功）；其他流在业务提交后调用，失败只记录日志，不影响业务结果。每个流在定义中声明 `transactional: true | false`。
- 契约未开放时 `recordEvent` 不写入，登录等业务行为与现在完全一致。

### 4.4 指标任务接口

```ts
export interface MetricSource<Row> {
  stream: MetricStream<Row> | UserDailyStream<Row>;
  /** 计算一个周期的来源内结果；只读查询，不写业务表。 */
  compute(period: Period, ctx: { db: ReadOnlyDb }): Promise<MetricRow[] | UserDailyRow[]>;
  /** 该周期的事实截至时间，用作 fact_watermark。 */
  watermark(period: Period, ctx: { db: ReadOnlyDb }): Promise<Date>;
}
```

调度器负责周期划分、暂计与定稿、`revision` 递增和写 outbox；`MetricSource` 只写 SQL。现有 `data/repositories/product-dashboard.ts` 中的查询按租户、周期改写后放进各 `MetricSource`，不再计算热度、P95、比率等终值。

迟到更正：调度器每次定稿后，在保留窗口（默认 7 天）内每天重算一次已定稿周期；结果与上次不同才递增 `revision` 重报。

### 4.5 outbox 与投递器

| 字段 | 说明 |
|---|---|
| `seq` | bigserial，按数据流单调递增，用于水位 |
| `stream`、`item_key` | `item_key` 为事件 ID、实体 ID 或指标键；同一指标键只保留最新一条待发记录 |
| `payload`、`revision` | 已校验的记录 |
| `state` | `pending`／`blocked`／`acked` |
| `attempts`、`next_attempt_at`、`last_result` | 重试与诊断 |

投递流程：
1. 短事务按 `next_attempt_at` 认领最多 500 条并加租约，提交后释放连接。
2. 按形态分组调用 §3 接口。
3. 另开事务写结果：`accepted`、`duplicate`、`stale` 标为 `acked`；`conflict`、`rejected` 标为 `blocked` 并保存原因；网络失败指数退避，最长 5 分钟。
4. 同一指标键在投递前又产生了更大 `revision` 的记录时，只发最新的，旧记录直接标为 `acked`（合并为最新值）。

`blocked` 不自动重试。契约或配置修正后，运维通过 Client 管理命令把指定原因的记录重置为 `pending`，记录内容和标识不变。

### 4.6 配置项

| 环境变量 | 含义 | 默认 |
|---|---|---|
| `INGEST_ENABLED` | 总开关；关闭时不读取契约、不写 outbox | `false` |
| `INGEST_BUSINESS_ORIGIN` | 本机出站节点地址 | 无，开启时必填 |
| `INGEST_SOURCE_TOKEN_FILE` | 来源 Bearer 文件，由部署通道写入 | 无，开启时必填 |
| `INGEST_BATCH_ITEMS` | 每批条数上限，不超过契约值 | 500 |
| `INGEST_CORRECTION_DAYS` | 已定稿周期的重算窗口 | 7 |

来源 ID 不在 Client 配置中，由 Business 根据节点证书与 Bearer 确定，契约接口返回给 Client 用于日志。

### 4.7 测试工具

- `src/shared/ingest/testing/fake-business.ts`：内存实现的接收端，返回可编排的逐条结果，用于 Client 单测。
- 每个数据流的合法与非法样例放在 `tests/fixtures/ingest/`，两端测试共用。
- `dry_run` 用于联调和发布前自检。
- 隔离联调用例见 §7。

## 5. Business 后台累计

### 5.1 三层存储

| 层 | 内容 | 写入时机 | 是否可重建 |
|---|---|---|---|
| L0 来源原值 | 每个来源最新的指标值、实体、`users.daily` 分片、水位 | 接收时，按 `revision` 覆盖 | 否，是唯一来源 |
| L1 跨来源合并值 | 每租户、每周期的合并结果；全局结果 | 累计任务重算 | 是，可由 L0 全量重建 |
| L2 看板快照 | 按视图、范围、筛选的结果 | 按看板刷新间隔 | 是 |

L0 表：
| 表 | 唯一键 | 说明 |
|---|---|---|
| `metric_values` | 接入设计 §4.3 | 当前值；旧值进 `metric_value_history` |
| `work_index`、`work_daily_facts` | 多来源方案 §4.3 | 作品事实 |
| `user_daily_shards` | （来源、`date`、`shard`） | 分片元数据：`revision`、`shard_count`、`status`、`fact_watermark` |
| `user_daily_rows` | （来源、`date`、`user_key`） | 分片行；按 `date` 分区 |
| `ingest_checkpoints` | （来源、数据流） | 水位 |

L1 表：
| 表 | 唯一键 | 说明 |
|---|---|---|
| `merged_metrics` | （`type`、`metric_version`、`tenant_id`、`grain`、`period_start`、维度） | SUM、HISTOGRAM、MEAN 合计部分、ALIGNED_SERIES 的合并值，带完整度 |
| `merged_user_days` | （`date`、`tenant_id`） | 当日去重人数、时长分桶、平台新用户数等，见 §5.4 |
| `merged_user_windows` | （截至 `date`、`tenant_id`、窗口 7／30／90） | WAU、MAU、90 日期间活跃 |
| 全局行 | 上述各表 `tenant_id = '*'` | 全部租户合计 |

### 5.2 接收：只覆盖，不累加

接收层对每条记录：
1. 校验身份、契约、字段（使用共享定义）。
2. 在 L0 按唯一键写入：新记录插入；`revision` 更大则覆盖并把旧值写入历史；否则 `stale`。
3. 同一事务内写一条“脏标记”：`dirty_cells(type, tenant_id, grain, period_start)`。`users.daily` 标记（`date`、受影响租户）；`work.index`、`works.daily` 标记（作品所属租户、日期）。

接收层不读写 L1。这样重试、乱序、更正都只影响 L0 中“本来源的当前值”。

### 5.3 累计任务：标脏后重算

累计任务在 Business 后台 Worker 中运行，持租约，每 30 秒处理一批脏标记：
1. 取出一批脏格子，按（type、租户、周期）去重。
2. 对每个格子，从 L0 读出**所有来源**在该格子的当前值，按合并类型重新计算，整行写入 L1。
3. 向上传播：小时格子变化时，标记所属日格子；日格子变化时，标记所属窗口（WAU、MAU、90 日）和全局行。
4. 删除已处理的脏标记。

因为每次都是“读所有来源的当前值重新算”，而不是“在旧合计上加增量”，所以：
- 同一记录重发不会多加。
- 来源更正一个旧值时，合计自动变为正确值。
- L1 损坏或合并规则修正后，可以清空 L1，把所有格子标脏后全量重建。

### 5.4 各合并类型的计算

| 合并类型 | 一个格子的计算 |
|---|---|
| SUM | Σ 各来源 `value` |
| RATIO | 分子、分母各自 SUM 后，在查询时相除；分母为 0 返回 `null` |
| MEAN | 合计 SUM、样本数 SUM，查询时相除 |
| HISTOGRAM | 逐桶 SUM；查询时累计到 95% 所在桶，返回上边界 |
| ALIGNED_SERIES | 同一 `minute_start` 各来源值 SUM；缺来源的分钟标为部分覆盖 |
| ENTITY_FACTS | 不在 L1 合并；查询时在 L0 作品表上按范围计算热度、排行、分页（多来源方案 §4.3） |
| USER_DISTINCT | 见下 |

**USER_DISTINCT（用户日活动）**：先把同一 `user_key` 在各来源的行合并成一行，再统计。

对（`date`、`tenant_id`）：
```sql
WITH per_user AS (
  SELECT user_key,
         sum(active_ms)        AS active_ms,
         sum(turns_accepted)   AS turns_accepted,
         sum(turns_succeeded)  AS turns_succeeded,
         bool_or(registered)   AS registered_here
  FROM user_daily_rows
  WHERE date = $1 AND tenant_id = $2
  GROUP BY user_key
)
SELECT count(*) FILTER (WHERE active_ms > 0)                       AS dau,
       sum(active_ms)                                                AS active_ms_total,
       count(*) FILTER (WHERE active_ms > 0)                         AS active_ms_users,
       count(*) FILTER (WHERE turns_succeeded > 0)                   AS conversation_users,
       width_bucket(LEAST(active_ms, 16 * 3600000), ARRAY[...])      -- 时长分桶，边界来自共享定义
FROM per_user;
```

- **DAU**：当日合并后 `active_ms > 0` 的用户数。同一用户在两个 Client 都活跃只算一次。
- **平均在线分钟、时长分布**：用合并后的每人时长计算，同一用户的两段时长先相加再分桶。每人每日上限 16 小时在合并后再应用一次。
- **WAU／MAU／90 日期间活跃**：`count(DISTINCT user_key)` over 截至日回溯 7／30／90 天、`active_ms > 0` 的行。在累计任务中按截至日物化到 `merged_user_windows`，不在查询时现场计算。
- **黏性**：同一截至日的 DAU ÷ MAU，两者都来自 L1。
- **平台新用户与留存**：`merged_user_days` 额外维护 `platform_first_seen(user_key, tenant_id, first_date)`。用户首次出现在任何来源的日期即平台 cohort 日；D1／D7／D30 留存 = cohort 中第 N 日 `active_ms > 0` 的人数 ÷ cohort 人数。“来源新注册账号数”（`users.new`，SUM）与“平台新用户数”分开命名，前者同一人在两个 Client 注册会计两次。
- **漏斗**：同一平台 cohort 内，观察窗口中合并后 `active_ms > 0`、`turns_accepted > 0`、`turns_succeeded > 0` 的逐层人数。
- **功能使用人数**：对 `features` 数组展开后按功能 `count(DISTINCT user_key)`。
- **全局**：用户键含租户，一个用户只属于一个租户，所以全局人数 = Σ 各租户人数。

### 5.5 时间上的累计

| 查询范围 | SUM 类 | 人数类 |
|---|---|---|
| 24h（已确认改为“今日”） | 今日各小时格子之和 | `merged_user_days` 今日行 |
| 7d／30d | 各日格子之和 | `merged_user_windows` 截至今日的 7／30 窗口 |
| 90d | 各日格子之和 | `merged_user_windows` 90 窗口 |
| 自定义 | 各日格子之和 | 在 `user_daily_rows` 上现场 `count(DISTINCT)` |

自定义范围（已确认）：
- 前端用两个现有 `DatePicker`（`@xinyuzhou/admin-ui/date-picker`，不带时间）选择开始日期和结束日期，均为上海自然日，含首尾。去掉现在的 `withTime`，因为存储粒度是自然日。
- 选定开始日期后，结束日期的 `min` 为开始日期、`max` 为开始日期 + 89 天与今天中较早的一个；反向同理。超过 90 天的日期在日历中不可选，不靠提交后报错。
- 筛选区在日期下方显示“自定义范围最多 90 天，按自然日统计”。
- 后端仍校验 `to - from ≤ 90` 天，超出返回 400 `range_too_long`，防止绕过前端。

人数从来不由日值相加得到。

### 5.6 完整度

每个 L1 格子在重算时一并写入完整度：
- **应到来源**：契约中该数据流为 `store`、且在该周期处于启用状态的来源。租户不独占绑定（P1-b）时，所有启用来源都是应到来源。
- **某来源没有记录时**：该来源此数据流的水位 `acked_through_occurred_at` 已越过周期末尾，按 0 处理；否则记为缺失。
- `users.daily` 以分片为单位判断：某来源某日的分片未全部到齐，该来源当日记为缺失。
- 合并值的 `status`：任一来源为 `provisional` 则整体为 `provisional`。
- 各来源 `metric_version` 不同：不合并，写 `version_mismatch`。

返回给看板的结构沿用多来源方案 §5.2。

### 5.7 保留

| 数据 | 保留 | 原因 |
|---|---|---|
| `user_daily_rows` | 200 天 | 90 日窗口及其前一期对比需要 180 天，留 20 天余量 |
| `platform_first_seen` | 长期 | 判断平台新用户；只含用户键、租户、日期 |
| L1 日与窗口结果 | 长期 | 体积小 |
| minute、hour 粒度 | 多来源方案 §4.6 | — |

200 天超过接入设计中集合保留 60 天的设定，需同步修订接入设计并登记到[统计保留方案](STATISTICS_RETENTION_BACKUP_DESIGN.md)。

### 5.8 数据量估算

按每来源日活 5 万、3 个来源计：`user_daily_rows` 每天约 15 万行，200 天约 3,000 万行，每行约 120 字节，约 3.6 GB，按日分区。累计任务每次只重算脏的日期分区。WAU／MAU 物化每天每租户一次。若规模大一个数量级，再评估用 HyperLogLog 替代精确去重。

## 6. 示例：两个 Client 的 DAU 怎样累计

租户 T，2026-11-25：
- Client A 活跃用户：u1（30 分钟）、u2（10 分钟）。
- Client B 活跃用户：u1（20 分钟）、u3（5 分钟）。

| 步骤 | 发生了什么 | L0 | L1 `merged_user_days(T, 11-25)` |
|---|---|---|---|
| 1 | A 上报分片（暂计，revision 1） | A：u1 30、u2 10 | DAU 2，时长 40 分钟，B 缺失，`partial` |
| 2 | B 上报分片（暂计，revision 1） | B：u1 20、u3 5 | DAU 3（u1 只算一次），时长 65 分钟，人均 21.7 分钟；u1 合并后 50 分钟进 30–60 分钟桶 |
| 3 | A 网络超时，重发同一分片 | `stale`，不变 | 不变 |
| 4 | A 晚上 u2 又活跃 15 分钟，重报（revision 2） | A：u1 30、u2 25 | DAU 3，时长 80 分钟 |
| 5 | 次日 00:10，A、B 定稿（revision 3） | 状态 `final` | `final`、`complete` |
| 6 | 次日 B 迟到心跳更正 u3 为 0 分钟，重报（revision 4，u3 不再出现） | B：u1 20 | DAU 2，显示“已更正” |

如果直接把两个 Client 各自的 DAU 相加，步骤 2 会得到 4，而真实人数是 3。

## 7. 验收用例

| 用例 | 期望 |
|---|---|
| 同一指标记录重发 3 次 | L1 只计一次 |
| 来源以更大 revision 更正旧值 | L1 变为新值；历史表有旧值 |
| 乱序：revision 2 先到，revision 1 后到 | 1 返回 `stale`，L1 保持 2 的结果 |
| 同一用户在两个来源都活跃 | DAU、WAU、MAU、功能使用人数只计一次；时长相加后再分桶 |
| 用户在更正后从分片中消失 | 整片替换后不再计入 |
| 一个来源当日未上报 | 合并值标 `partial` 并列出缺失来源；不当作 0 |
| 一个来源水位已越过周期且无记录 | 视为 0，`complete` |
| 两个来源 `metric_version` 不同 | 返回 `version_mismatch`，不合并 |
| 来源 A 上报不在允许范围的租户 | 该条 `rejected: tenant_not_allowed`；其他条正常 |
| 清空 L1 后全量重建 | 结果与重建前一致 |
| 单来源对照 | 只有一个来源时，看板各字段与现有实时计算一致（已确认改口径的字段除外） |
| `shard_count` 由 16 改为 32 | 新分片未到齐前沿用旧数据；到齐后切换，结果不变 |

## 8. 实施批次

依赖接入设计 D2（来源与身份）、D3（契约）。每批一个功能、一个 commit。

| 批次 | 内容 |
|---|---|
| R1 SDK 骨架 | `src/shared/ingest/`、数据流定义机制、outbox、投递器、契约缓存、水位、fake Business、`dry_run` |
| R2 接收与 L0 | 六个内部接口、共享校验、L0 表、脏标记 |
| R3 累计引擎 | 累计任务、SUM／RATIO／MEAN／HISTOGRAM／ALIGNED_SERIES、完整度、全量重建命令 |
| R4 用户日活动 | `users.daily` 的 Client `MetricSource`、分片上报、USER_DISTINCT 合并、窗口物化、平台 cohort |
| R5 看板指标流 | §2.5 的指标流 Client 侧实现；看板总览、实时、功能、用户视图改读 L1 |
| R6 作品事实 | `work.index`、`works.daily`；作品、推流视图改读 Business（多来源方案 M4） |
| R7 单来源对照与切换 | 新旧路径并行 7 天并记录差异（多来源方案 M6） |

## 9. 已确认的决定（2026-11-25）

| 事项 | 决定 |
|---|---|
| P1 | 选 B：同一用户可以在多个 Client 活跃，人数按平台用户键跨来源去重 |
| 用户日活动存储 | 接受 Business 保存平台用户键与每日计数，保留 200 天 |
| 在线人数 | 按各 Client 合计，名称与说明按 §2.5 写明可能重复计数 |
| 自定义范围 | 最多 90 天，用 `DatePicker` 的 `min`／`max` 限制可选日期，见 §5.5 |


## 10. 与当前系统的差距（2026-11-25 核对）

核对范围：`xyuno-backend/services/xinyuzhou-api`、`communication-node`、`service-admin-server`、`xyuno-business-admin`。工作区中 `communication-node` 与 `service-admin-server` 有他人未提交的改动，下表按工作区当前内容核对，并标明哪些来自未提交改动。

### 10.1 来源身份与路由

| 编号 | 方案要求 | 当前系统 | 证据 | 差距 |
|---|---|---|---|---|
| X1 | 来源（`source_id`）下可有多个实例节点 | 未提交改动把“一个 Client 部署”等同于“一个节点”：`selectPeers` 在登记多个 Client 时要求请求带 `x-xyuno-target-node`，否则拒绝 | `communication-node/transport.mjs:69–75`（未提交） | 概念不一致。建议首版直接用 `node_id` 作为 `source_id`，与该改动保持一致；同一 Client 部署多实例时再引入来源层。需要改本文和接入设计的术语 |
| X2 | 接收节点向应用注入已验证的对端身份 | 节点已注入 `x-xyuno-peer-node` 并删除外来同名头 | `transport.mjs:52–54、213`（未提交）；`wire.test.mjs:103–118` | 节点侧已具备；**应用侧没有读取**，`xinyuzhou-api/src` 中没有任何对该头的使用 |
| X3 | 每个来源独立的应用 Bearer | 所有 Client 共用凭据引用 `bootstrap-service-v1`；Business 只读一个 `ADMIN_SERVICE_TOKEN_FILE`、一个 `CASE_ARCHIVE_TOKEN_FILE` | `service-admin-server/src/business/connection-clients.ts:24`；`xinyuzhou-api/src/runtime/server.ts:141–152` | 需要 `CLIENT_SOURCE_TOKENS_FILE` 与按来源校验 |
| X4 | Business → Client 按来源路由 | Business 只有一个 `ADMIN_CLIENT_ORIGIN`，看板等管理请求经 `forwardAdmin` 发往这一个地址，不带目标节点 | `runtime/server.ts:143`；`runtime/business-admin.ts:55` | 需要按目标来源带 `x-xyuno-target-node`；全局看板改读 Business 存储后，只剩详情和写入需要路由 |
| X5 | 案卷记录来源，决定发回原来源 | 案卷投递只校验共享 Bearer，`tenant_id` 取自正文；案卷没有来源字段 | `api/cases/archive-listener.ts:13–28` | 接入设计 G4、G5 仍未修复 |

### 10.2 上报通道

| 编号 | 方案要求 | 当前系统 | 证据 | 差距 |
|---|---|---|---|---|
| X6 | Client → Business 开放 `ingest/*` 六个路径 | 节点只放行 `POST /internal/v1/case-events` | `transport.mjs:45` | 需要扩白名单并发布新配置版本 |
| X7 | Business 内部监听提供 `ingest/*` | 内部监听只有 `communication-check` 与 `case-events` | `api/cases/archive-listener.ts:34–35` | 全部新增 |
| X8 | `src/shared/ingest/` 共享定义 | `src/shared/` 只有 `case-archive.ts`、`errors.ts` | 目录列表 | 全部新增 |
| X9 | Client `ingest_outbox` 与投递器 | 只有案卷 outbox（`case_archive_outbox`）和 `runtime/case-delivery.ts` | `data/schema/case-delivery.ts:14` | 新增；可复用案卷投递的结构和 `worker-lease.ts` |
| X10 | 数据接入契约与“数据接入”配置页 | 不存在 | — | 接入设计 D3 未开始 |

### 10.3 Client 侧计算

| 编号 | 方案要求 | 当前系统 | 证据 | 差距 |
|---|---|---|---|---|
| X11 | Client 只算可合并中间量 | Client 在 `business/product/dashboard.ts` 直接算终值：热度（500 候选内百分位归一化）、P95（`percentile_cont`）、比率、峰值 | `dashboard.ts:133–147`；`data/repositories/product-dashboard.ts:99、170` | 把查询拆进各 `MetricSource`，去掉终值计算 |
| X12 | 用户日活动按平台用户键上报 | 已有 `account_activity_days`（每账号每日 `active_ms`）和 `accounts.upstream_user_id`，`(tenant_id, upstream_user_id)` 唯一 | `data/schema/tables.ts:115、163、177` | 数据基础已有，可直接实现 `users.daily`。注意：管理员直接创建的客户 `upstream_user_id` 为空，用 `source_id:account_id`，这类账号跨来源不会去重 |
| X13 | 邮箱注册用户的跨来源去重 | 每套 Client 邮箱注册时各自向平台分配设备，`upstream_user_id` 是该设备 ID | `business/auth/email.ts:199` | 同一个人在两套 Client 分别用邮箱注册会得到两个设备、两个用户键，算两人。只有用同一 SK 登录时才会合并。需要确认这是否符合预期；若要合并，需要平台层的“同一自然人”标识，不在本方案范围 |
| X14 | 看板快照在 Business | 快照与刷新任务在 Client（`dashboard-snapshots.ts`、`runtime/dashboard-refresh.ts`） | 文件列表 | 迁移到 Business；切换期并行 |
| X15 | 在线采样按分钟桶上报 | Client 每分钟写 `dashboard_online_snapshots`，含登录、游客、活跃会话、语音、在途任务 | `data/repositories/product-core.ts:59–72` | 采样已有，增加按分钟上报即可 |
| X16 | 功能分项按小时、结果、原因码上报 | 已有 `product_usage_events`，含功能、结果、耗时 | `product-dashboard.ts:169–171` | 已有事实可聚合；失败原因码需对齐共享枚举 |
| X17 | 作品日事实与实体 | 作品、互动、权重在 Client 库；没有按日的作品分项表，期间点赞收藏增减无历史 | 采集方案 §3.5 | `works.daily` 的对话、阅读可从现有事实算；点赞收藏增减需采集方案 B 批次的服务端事件，上线前为 `null` |

### 10.4 Business 侧存储与累计

| 编号 | 方案要求 | 当前系统 | 差距 |
|---|---|---|---|
| X18 | L0 表（`metric_values`、`user_daily_rows`、`work_index` 等）、L1 表、脏标记、累计任务 | 都不存在；Business 不存统计，看板请求直接转发到 Client | 全部新增 |
| X19 | 用户日活动保留 200 天 | 接入设计 §4.3 写的是集合保留 60 天 | 修订接入设计，并登记到统计保留方案 |

### 10.5 管理端前端

| 编号 | 方案要求 | 当前系统 | 证据 | 差距 |
|---|---|---|---|---|
| X20 | 自定义范围按自然日，最多 90 天，日期选择器限制可选范围 | 用两个 `DatePicker withTime`（带时间），只校验结束晚于开始，没有长度上限 | `xyuno-business-admin/src/live/dashboard.tsx:82–91、249` | 去掉 `withTime`；用 `DatePicker` 已有的 `min`／`max` 联动限制 90 天；加说明文字。后端 `dashboard.ts:88–91` 同样只校验先后，需加 90 天上限 |
| X21 | 在线指标名称与说明写明“各 Client 合计” | 名称为“实时在线”“登录在线”等 | `dashboard-parts.tsx` `labels` | 改名称，补 `MetricHelp` 说明 |
| X22 | 来源筛选、完整度标记、复合行键 | 无来源筛选；作品行 `rowKey` 用来源内 `id`；没有完整度展示 | `dashboard-works.tsx`、`dashboard-views.tsx` | 多来源方案 §7 全部未做 |
| X23 | P95 显示“≤ X ms” | 后端返回 `latency`（平均、P95），前端看板目前没有展示时延 | `xyuno-business-admin/src/live/` 中无 `p95` 引用 | 若要展示，新增时按分桶口径显示；不展示则只需改后端口径 |
| X24 | 平台新用户与来源新注册分开命名 | 只有“新增用户” | `labels.new_users` | 增加“平台新用户”，原指标改名“新注册账号” |

### 10.6 已有、可直接复用的部分

- 节点之间的 mTLS、证书固定、配置版本与准入（接入设计 §1.2）。
- 节点侧的对端节点头和目标节点选择（X2、X1，未提交改动）。
- `account_activity_days` 的活跃去重规则、`upstream_user_id` 平台身份（X12）。
- 在线采样、`product_usage_events` 功能事实（X15、X16）。
- 案卷 outbox 的投递结构和后台 Worker 租约（X9）。
- `DatePicker` 的 `min`／`max` 能力（X20）。

### 10.7 建议的处理顺序

1. **先对齐 X1 的术语**：确认“一个 Client 部署 = 一个节点 = 一个来源”，本文与接入设计改用 `node_id`。这决定后面所有表的键。
2. **补应用侧身份（X2–X5）**：读取对端节点头、按节点校验 Bearer、案卷记录来源。这是接入设计 D2，也是所有上报的前提。
3. **X20、X21 可以先做**：只改前端和后端范围校验，与多来源无关，也能单独交付。
4. 其余按 §8 的 R1–R7 推进。

### 10.8 已确认（2026-11-25）

| 事项 | 决定 |
|---|---|
| X1 | 首版一个 Client 部署 = 一个节点 = 一个来源，`source_id` 使用 `node_id`。本文中的 `source_id` 均取节点 ID；接入设计中“来源下有多个实例节点”的部分后置 |
| X13 | 接受：同一个人在两套 Client 分别邮箱注册时，按平台设备 ID 计为两个用户 |

X13 的核对事实（用户确认时的理由是“用户鉴权在 admin server”，与代码不完全一致，记录如下以免误解）：
- 邮箱注册、密码登录在 **Client** 完成：`email_accounts` 表在 Client 库，校验逻辑在 `business/auth/email.ts`。
- Service Admin 只负责按注册 APP 分配设备与 SK（`service-admin-server/src/business/internal-registration.ts`），SK 登录时由网关 `/gateway/v1/identity` 返回平台 `tenant_id`、`user_id`。
- 分配身份 `subject = 'xyr_' + HMAC(本套 Client 凭据, email)`（`email.ts:190`）。凭据来自每套部署自己的 `credentialFile`，所以同一邮箱在两套 Client 的 `subject` 不同，平台会分配两个设备，计为两人。
- 部署约束：若两套 Client 共用同一凭据文件但配置了不同的 `BUSINESS_ADMIN_REGISTRATION_APP_ID`，第二套注册同一邮箱时，Service Admin 会因“注册应用与已有分配不一致”拒绝（`internal-registration.ts:35`）。部署时每套 Client 应使用独立凭据文件。
- 同一个 SK 在多套 Client 登录时，网关返回同一 `user_id`，计为一人。
