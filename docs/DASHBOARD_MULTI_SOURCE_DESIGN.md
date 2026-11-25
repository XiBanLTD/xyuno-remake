# 数据看板多来源存储与叠加方案
> **已被替代** （2026-11-25 起已被[共享数据库方案](CLIENT_SHARED_DATABASE_DESIGN.md)替代：多个 Client server 共享一个库。本文保留作记录，仍有效的决定见该方案 §6。）
日期：2026-11-25。性质：设计，不含代码、迁移或部署。2026-11-25 用户已确认 H1 及分类字典、时间口径、P95 精度建议，见 §10。P1 已确认选 B（同一用户可在多个 Client 活跃），人数合并以 [上报与累计方案](CLIENT_REPORTING_SDK_DESIGN.md) §5.4 为准。

本文回答一件事：数据看板六个视图的数据来自多个 Client 来源时，Business 存什么、怎样把各来源的数据叠加成一个正确的数。

本文建立在两份已有设计之上，不重复其内容：
- [Client 数据接入、鉴权与整合设计](CLIENT_DATA_ACCESS_DESIGN.md)：Client 来源（`source_id`）、分层身份、租户绑定、数据接入契约、`metric_values` 表、通用整合规则。
- [Client → Admin 数据接入 API 设计](CLIENT_INGEST_API_DESIGN.md)：`ingest/events|entities|metrics|checkpoints` 接口、`revision` 覆盖、水位。

各指标的业务口径沿用[Dashboard 数据采集方案](DASHBOARD_DATA_COLLECTION_DESIGN.md)。本文只增加“跨来源怎样合并”这一层，不改变单个来源内的口径。

文中“来源”指一个独立部署、拥有自己数据库的 Client；同一来源的多个实例节点视为一个来源。

## 0. 前提

| 编号 | 前提 | 本文采用 | 不成立时的影响 |
|---|---|---|---|
| P1 | 一个租户同一时刻只绑定一个来源（[接入设计](CLIENT_DATA_ACCESS_DESIGN.md) Q2） | **已确认不成立（选 B）**：租户是平台经销商，同一平台用户可在多个 Client 活跃；TENANT_DISTINCT 改为按平台用户键去重 | 跨租户的去重人数不能相加，见 §3.2 备选方案 |
| P2 | 一个账号只属于一个租户 | 现有事实 | — |
| P3 | 一个作品、作者只存在于一个来源的数据库 | 由“独立部署、独立库”推出 | 若作品会跨来源复制，需要全局作品 ID 映射，本文不覆盖 |
| P4 | 租户 ID 由 Business 统一分配，全局唯一；账号、作品、作者 ID 只在来源内唯一 | 采用 | — |
| P5 | Business 只存聚合值和作品级聚合事实，不存用户行为原始事件和用户资料（接入设计 Q4） | 采用 | — |

P1 选 B。§3.2 中“跨租户相加”仍成立（用户键含租户），但同一租户内跨来源必须按用户键去重，实现见上报与累计方案 §5.4。

## 1. 现状与问题

### 1.1 现在的数据路径

1. 管理端请求 `GET /admin/v1/product/dashboard?view=…`。
2. Business 转发到唯一的 `ADMIN_CLIENT_ORIGIN`。
3. Client 的 `business/product/dashboard.ts` 在本库实时计算，或返回 `dashboard-snapshots.ts` 的快照（默认 15 分钟刷新）。
4. 前端原样展示。

只有一个来源时这条路径是正确的。登记第二个来源后，请求会被通信节点轮询到任一来源（接入设计 G2），看板只显示其中一个来源的数据。

### 1.2 不能简单相加的现有计算

逐字段核对后端计算，下列字段即使把各来源结果拿回来，也不能直接相加或拼接：

| 字段 | 现有计算 | 为什么不能直接合并 |
|---|---|---|
| `heat`、`works_top`、推流排序 | `dashboard.ts` `workRows`：在最多 500 个候选作品内按百分位归一化对话、点赞、收藏，再乘时间衰减和权重 | 归一化依赖候选集合。同一作品在来源 A 内排第 90 百分位，放进全局集合后可能只有第 40 百分位；各来源的热度值不可比较 |
| `authors_top`、`genres_top` | 候选作品热度按作者、分类相加 | 继承上一项问题；分类名在不同来源可能写法不同 |
| `online_peak` | 区间内登录在线样本的最大值 | 各来源峰值出现在不同时刻，峰值之和大于真实的总峰值 |
| `online_series` | 各来源独立采样，`captured_at` 不同 | 时间点不对齐，不能逐点相加 |
| `latency.p95_ms` | `percentile_cont(.95)` | 分位数不能由各来源分位数合成 |
| `average_online_minutes` | 平均值 | 各来源平均值不能再平均，需要总时长和人数 |
| `stickiness`、成功率、留存率 | 比率 | 比率不能相加或平均，需要分子和分母 |
| `wau`、`mau`、期间活跃、`duration_buckets` | 时间窗内去重，或按用户期间合计后分桶 | 不能由日值相加得到 |
| `push_total`、分页 | 各来源各自分页 | 全局分页需要全局排序 |
| 作品行 `id` | 来源内 ID | 跨来源可能重复，前端用它做 `rowKey`、选择和详情 |

## 2. 总体方案

### 2.1 分工

**Client 算可合并的中间量，Business 存储并做最后的合并与派生计算。**

- Client 在自己库内按租户算出“可合并中间量”：计数、分子分母、时长合计与人数、固定分桶直方图、作品级原始分项。不再上报不可合并的终值（百分位热度、P95、比率、峰值）。
- Client 通过 `POST /internal/v1/ingest/metrics` 和 `ingest/entities` 上报到 Business，沿用 `revision` 覆盖、迟到更正和水位。
- Business 把中间量存进 `metric_values` 和本文 §4 新增的作品事实表。看板请求时，Business 按管理员范围选出租户和来源，合并中间量，再算比率、分位数、热度、排行和分页。
- 实时状态（在线、在途任务）和单条明细（作品详情、加精写入）仍然实时访问对应来源，不落库。

### 2.2 为什么不采用“Business 扇出实时查询再合并”

| 方案 | 优点 | 问题 |
|---|---|---|
| A. 扇出实时查询，Business 合并各来源返回的终值 | 不需要新存储 | §1.2 的字段合并结果是错的；任一来源超时，全局数字就不完整；没有跨来源历史和前期对比 |
| B. 扇出实时查询，但各来源返回中间量 | 合并正确 | 每次打开看板都要等最慢的来源；Client 重复计算；来源故障时没有可用的旧值 |
| **C. Client 上报中间量，Business 存储后合并（采用）** | 合并正确；单个来源故障时其他来源照常显示，故障来源保留最后一次值并标注；前期对比和历史在一处 | 需要新表和上报任务；数据有分钟级延迟（与现有 15 分钟快照节奏相同） |

自定义时间范围中无法预聚合的字段（§3.2）使用方案 B 作为补充。

### 2.3 数据流

```mermaid
flowchart LR
  subgraph S1["来源 A（租户 T1、T2）"]
    A1["业务库事实"] --> A2["看板指标任务<br/>按租户算中间量"]
    A2 --> A3["ingest outbox"]
  end
  subgraph S2["来源 B（租户 T3）"]
    B1["业务库事实"] --> B2["看板指标任务"]
    B2 --> B3["ingest outbox"]
  end
  A3 -->|"mTLS 节点 · 来源 A Bearer"| R["Business 接收<br/>校验来源与租户绑定"]
  B3 -->|"mTLS 节点 · 来源 B Bearer"| R
  R --> M["metric_values<br/>work_facts"]
  M --> Q["看板查询<br/>按范围合并、派生计算"]
  Q --> UI["管理端数据看板"]
  UI -. "实时在线、详情、加精" .-> F["按来源路由的实时请求"]
  F -.-> S1
  F -.-> S2
```

## 3. 合并规则

每个看板字段归入下面一种合并类型。合并类型写进 `src/shared/ingest.ts` 的指标定义，Client 和 Business 使用同一份定义，不允许各页面自行决定怎样相加。

### 3.1 七种合并类型

| 类型 | Client 上报 | Business 合并 | 适用字段 |
|---|---|---|---|
| **SUM 可加计数** | 每租户、每周期（小时或日）的计数 | 直接相加 | 新增用户、功能调用次数、成功／失败／取消次数、对话轮次、业务失败按原因计数、功能热力图格子、趋势桶 |
| **TENANT_DISTINCT 租户内去重人数** | 每租户、每个固定窗口内的去重人数 | 同租户跨来源按用户键去重后，跨租户相加（依赖 P2）；不能跨时间相加 | DAU、WAU、MAU、功能使用人数、功能 Top 用户数 |
| **RATIO 比率** | 分子、分母两个 SUM 或 TENANT_DISTINCT | 分别合并后相除；分母为 0 返回 `null` | 黏性、成功率、取消率、次日／N 日留存、转化率 |
| **MEAN 均值** | 合计值与样本数 | 合计除以样本数 | 平均在线分钟、平均耗时 |
| **HISTOGRAM 固定分桶** | 按共享桶边界计数 | 逐桶相加；分位数由合并后的直方图估算 | 时延 P95、在线时长分布 `duration_buckets` |
| **ALIGNED_SERIES 对齐时间序列** | 每分钟桶内的采样值，带实际 `captured_at` | 按分钟桶逐点相加；峰值、最新值从合并后序列取 | `online_series`、`series`、`online_peak`、`online` |
| **ENTITY_FACTS 作品级事实** | 每个作品的原始分项（见 §4.3） | Business 在全局集合上计算热度、排行、作者／分类聚合和分页 | `works`、`works_top`、`authors_top`、`genres_top`、推流列表、`trend_7d` |

### 3.2 去重人数与时间窗

TENANT_DISTINCT 只能在“同一时间窗”下跨租户相加，不能把 7 个 DAU 加成 WAU。

- **固定窗口**：Client 为每个租户、每个上海自然日上报 `users.dau`、`users.wau`（截至当日回溯 7 天）、`users.mau`（回溯 30 天）。看板的 24h、7d、30d、90d 都由这些固定窗口取值。
  - 24h 是滚动窗口，与自然日不同。已确认：用户类指标在 24h 下改为“今日”（上海自然日）口径，界面写明“今日”，不再增加滚动 24h 指标。
  - 90d 期间活跃用户没有对应固定窗口。已确认：Client 增加 `users.active_90d`（截至当日回溯 90 个自然日的正活跃账号并集），按 TENANT_DISTINCT 合并。
- **自定义时间范围**：期间活跃用户、按用户期间合计的时长分桶无法由固定窗口得到。采用 §2.2 方案 B：Business 向范围内每个来源实时请求该窗口的去重人数和分桶，再按 TENANT_DISTINCT 和 HISTOGRAM 规则合并。任一来源失败时，该字段显示“部分来源不可用”并列出来源，不显示合计。
- **P1 不成立时的备选**：接入设计 §4.3 已选用用户键集合精确去重，优先于下面的草图方案。草图方案：若一个租户可以跨来源，Client 改为上报每租户每日的 HyperLogLog 草图（例如 precision 14，约 0.8% 标准误差），Business 合并草图后估算去重人数，界面标注“估算值”。账号 ID 必须先映射到全局身份，否则同一人在两个来源仍算两人。这项会显著增加工作量，仅在 P1 被否决时实施。

### 3.3 比率与均值

- 存储时只存分子、分母或合计、样本数，不存比率终值。
- 合并顺序：先在范围内把分子、分母各自合并，再相除。禁止平均各租户或各来源的比率。
- 每个比率返回 `numerator`、`denominator`，前端在指标说明中显示样本量，沿用采集方案 §2.2 的空值规则。

### 3.4 固定分桶直方图

- 桶边界写在 `src/shared/ingest.ts`，所有来源共用。例如时延使用 0、50、100、200、300、500、800、1200、2000、3000、5000、8000、12000、20000、30000 毫秒以上；在线时长沿用现有 `duration_buckets` 的分档。
- P95 取“累计计数首次达到 95% 的桶”的上边界，界面显示为“≤ X 毫秒”，不显示伪精确的个位数。这比现有 `percentile_cont` 粗。若需要更细，增加桶边界并递增 `metric_version`。
- 改桶边界视为口径变化，新旧版本不合并。

### 3.5 对齐时间序列

- Client 采样仍按现有每 60 秒节奏。上报时把样本归入上海时间的分钟桶 `minute_start`，同时带实际 `captured_at`。
- Business 按分钟桶逐点相加。某个来源在某分钟没有样本时，这一分钟标为部分覆盖：
  - 曲线在该点显示已有来源之和，并以虚线或提示标出“缺少 1 个来源”。
  - 计算 `online_peak` 时跳过部分覆盖的分钟，避免低估后选错峰值；若整个区间都不完整，峰值标为 `null` 并给出原因。
- 当前在线 `online` 取每个来源最新一个样本相加，返回每个来源的 `sampled_at`。任一来源样本超过 3 分钟未更新，主数字旁标注“部分来源采样延迟”。
- 未归属租户的游客按来源统计，汇总时相加，并说明“不同来源的游客标识互不相通，同一访客可能被计多次”。

### 3.6 作品级事实与热度

这是需要产品确认的地方。现有热度在候选集内做百分位归一化，结果依赖“和谁比”。多来源后有两种选择：

| 选项 | 含义 | 结果 |
|---|---|---|
| **H1 全局归一化（已确认）** | Business 在当前筛选范围内的全部作品上做百分位归一化 | 不同来源的作品可以放进同一榜单比较；单来源时结果与现在一致（若不再受 500 候选限制） |
| H2 来源内归一化 | 每个来源内部归一化后再混排 | 小来源的作品容易排到前面；跨来源排行没有意义 |

采用 H1 时，Client 不再计算热度，只上报每个作品在每个上海自然日的原始分项，Business 按选定范围汇总后计算热度。这同时解决采集方案中“500 候选上限”和“全局排行、全局分页”的问题，因为 Business 拿到的是全部有活动的作品。

热度公式本身（0.45 / 0.3 / 0.25 权重、14 天半衰期、乘运营权重）保持现状，只是计算位置从 Client 移到 Business，并给公式一个版本号 `heat_version = 1`。公式调整另行评审。

### 3.7 分类、来源、原因码等维度

跨来源合并要求维度取值一致：

- 注册来源、功能分类、失败原因码、作品类型、审核状态：使用 `src/shared/ingest.ts` 中的枚举。Client 上报未知值时该条记录被拒绝（`rejected: unknown_dimension`），不静默归入“其他”。
- 题材分类：各来源的分类表可能不同。已确认由 Business 维护一份“分类字典”（`code`、显示名、别名），Client 上报 `category_code`。未进入字典的分类上报为 `uncategorized` 并附原名，在榜单上单列，不与同名分类合并，待运营确认后加入字典。

## 4. 存储设计

### 4.1 通用指标：沿用 `metric_values`

使用接入设计 §4.3 的 `metric_values` 与 `metric_value_history`，唯一键为（`source_id`、`metric`、`metric_version`、`tenant_id`、`grain`、`period_start`、`dimensions_hash`）。本文只补充看板需要的约定：

| 约定 | 内容 |
|---|---|
| 粒度 | `minute`（在线采样）、`hour`（功能调用、热力图、24h 趋势）、`day`（其余） |
| 直方图 | 每个桶一条记录，维度 `bucket` 为桶下边界 |
| 比率 | 分子、分母各为一个指标，例如 `features.succeeded`、`features.terminal`；不存比率本身 |
| 留存 | `users.cohort_size`（维度：注册日）、`users.retained`（维度：注册日、`day_n`） |
| 漏斗 | `funnel.stage`（维度：注册日 cohort、`stage`），同一 cohort 内的逐层人数 |

### 4.2 首批看板指标清单

| 看板字段 | 指标 | 合并类型 | 粒度 |
|---|---|---|---|
| `kpis.new_users`、注册来源 `sources` | `users.new`（维度：注册来源） | SUM | day |
| `kpis.dau`、`dau` | `users.dau` | TENANT_DISTINCT | day |
| `wau`、`mau` | `users.wau`、`users.mau` | TENANT_DISTINCT | day |
| 90d 期间活跃用户 | `users.active_90d` | TENANT_DISTINCT | day |
| `stickiness` | `users.dau` ÷ `users.mau`（同一截至日） | RATIO | day |
| `kpis.average_online_minutes` | `users.active_ms`、`users.active_ms_users` | MEAN | day |
| `duration_buckets`、`segments` | `users.active_ms_bucket`（维度：桶，固定窗口 1／7／30 日） | HISTOGRAM | day |
| `kpis.d1_retention`、`cohorts` | `users.cohort_size`、`users.retained` | RATIO | day |
| `funnel` | `funnel.stage` | SUM（同 cohort 内） | day |
| `kpis.feature_calls`、`features.calls`、`trends`、`heatmap` | `features.calls`（维度：功能） | SUM | hour |
| `features.users` | `features.users`（维度：功能） | TENANT_DISTINCT（仅固定窗口） | day |
| 成功率、取消率 | `features.succeeded`、`features.failed`、`features.cancelled` | RATIO | hour |
| `latency` | `features.duration_bucket`（维度：功能、桶）、`features.duration_ms_sum` | HISTOGRAM、MEAN | hour |
| `alerts`、`errors` | `features.failure`（维度：功能、原因码） | SUM | hour |
| `online`、`online_series`、`series`、`online_peak` | `presence.logged_in`、`presence.guest`、`presence.active_sessions` | ALIGNED_SERIES | minute |
| `running_tasks` | `tasks.pending`、`tasks.running` | ALIGNED_SERIES（只取最新） | minute |

`kpis.active_works`、作品、作者、分类、卡片和推流相关字段见 §4.3。

### 4.3 作品事实：新增两张表

作品级数据量与“有活动的作品数 × 天数”成正比，不是用户行为流，符合 P5。

| 表 | 上报形态 | 主要字段 |
|---|---|---|
| `work_index` | 实体（`ingest/entities`，`type = work.index`），按 `revision` 覆盖 | 主键（`source_id`、`work_id`）；`tenant_id`（作品拥有者租户）、`publication_id`、名称、类型、`author_id`、作者显示名、`category_codes`、`published_at`、`moderation_status`、`multiplier_bps`、`multiplier_expires_at`、当前 `likes`、当前 `collections`、`revision`、`deleted` |
| `work_daily_facts` | 指标（`type = works.daily`），按 `revision` 覆盖 | 主键（`source_id`、`work_id`、`date`）；`conversation_turns`、`conversation_users`、`reads`、`likes_added`、`likes_removed`、`collections_added`、`collections_removed`、`coverage`、`revision` |

- 当前点赞、收藏是存量，放在 `work_index`；期间增减是流量，放在 `work_daily_facts`。两者不混用，沿用采集方案 §2.1。
- 期间增减依赖采集方案 B 批次的服务端事件。上线前这些列为 `null`，看板只显示当前存量。
- `work_daily_facts` 只上报当日有活动的作品；没有记录表示该作品当天无活动，前提是该来源当天的水位已完整（§5.2）。
- “热门卡片 Top10”待确认“卡片”的定义。若指角色作品，直接从 `work_index` 按 `kind = character` 过滤后排行，不需要新表。

看板查询时，Business 的计算顺序：
1. 按管理员范围和筛选条件（租户、类型、审核状态、标签、作者）从 `work_index` 选出作品集合。
2. 从 `work_daily_facts` 汇总所选时间范围的分项。
3. 在整个集合上按 H1 做百分位归一化，算热度。
4. 排序、分页、取 Top10；作者、分类榜按 `author_id`、`category_code` 在全局集合上汇总。
5. `kpis.active_works` = 集合中期间成功对话轮次大于 0 的作品数。
6. `trend_7d` 直接取该作品最近 7 个自然日的 `work_daily_facts`。

### 4.4 看板快照：从 Client 移到 Business

- 现有快照在 Client 计算和保存（`dashboard-snapshots.ts`），刷新间隔可在看板设置中配置。多来源后，快照改在 Business 生成，键为（范围、视图、时间范围、筛选条件哈希、各来源水位）。
- 生成快照的计算都在 Business 本地库，不访问 Client。刷新间隔设置 `GET`／`PATCH /dashboard/settings` 改为 Business 本地设置，接口不变。
- 只有一个来源的过渡期，两种快照并行，见 §8 的切换步骤。

### 4.5 全局标识

所有作品、作者、账号在 Business 内用（`source_id`、来源内 ID）作为复合键。返回前端时增加 `source_id` 字段，并提供 `key = source_id + ":" + id` 供 `rowKey`、多选和详情使用。前端不拆解 `key`，只原样回传。

### 4.6 保留期

| 数据 | 建议保留 | 说明 |
|---|---|---|
| `minute` 粒度在线采样 | 30 天 | 之后由同一指标按小时取最大和平均值压缩保存 |
| `hour` 粒度 | 180 天 | 之后只保留日粒度 |
| `day` 粒度与 `work_daily_facts` | 长期 | 体积小，前期对比和年度趋势需要 |
| `work_index` | 与作品存续一致 | 作品删除时上报 `deleted`，按原规则清除展示字段，保留 ID 以保证历史行可解释 |

具体数值需登记到[统计保留方案](STATISTICS_RETENTION_BACKUP_DESIGN.md)；本期不开启新的自动删除。

## 5. 完整度与一致性

### 5.1 应到来源

看板每个数字都要知道“应该有哪些来源参与”：

- 应到来源 = 管理员范围内的租户在所选时间范围内绑定过的来源，按 `client_source_tenants.effective_from`／`effective_to` 计算。
- 租户在范围内改绑时，改绑前的周期取原来源的值，改绑后取新来源的值。两段各自计算，不会重复。
- 来源被停用后，停用前的数据仍参与历史统计，停用后的周期不再计入应到来源。

### 5.2 每个数字的完整度

Business 在每个指标块上返回：

```json
{
  "sources": { "expected": 3, "reported": 2, "missing": ["client-eu"], "stale": [] },
  "status": "provisional",
  "coverage": "partial",
  "fact_watermark": "2026-11-25T08:15:00Z",
  "metric_version": 1
}
```

判定规则：
- 某来源某周期没有记录，并且该来源对应数据流的水位（`ingest_checkpoints`）已越过周期末尾：视为确定为 0。
- 水位未越过周期末尾：视为缺失，不当作 0。
- 合并值的 `status` 取所有参与来源中最弱的一个：任一为 `provisional` 则整体为 `provisional`。
- 参与来源的 `metric_version` 不一致时，不合并，返回 `null` 和原因 `version_mismatch`，并列出各来源的版本。这通常发生在各来源分批升级期间。

### 5.3 前期对比

`previous_period` 由 Business 用同一组应到来源、同一 `metric_version` 计算。前期中有来源缺失或版本不同时，对比标为“不可比”，不显示涨跌百分比。

### 5.4 与实时数据的关系

存储值有分钟级延迟。看板上的实时在线、作品详情弹窗仍实时访问来源，所以可能出现“卡片显示 1,284，详情实时显示 1,290”的情况。界面在存储值旁显示更新时间，口径相同，差异只来自时间点不同。

## 6. 接口变化

### 6.1 看板读取 `GET /admin/v1/product/dashboard`

保持现有路径、参数和主体字段，前端主要逻辑不变。增加：

| 变化 | 内容 |
|---|---|
| 新参数 `source_id` | 只对超级管理员开放，只能收窄范围；租户管理员传入时忽略并按其租户确定 |
| 新字段 `scope` | 实际生效的范围：全局、指定来源或指定租户 |
| 每个指标块的 `completeness` | §5.2 的结构 |
| 作品、作者行的 `source_id`、`key` | §4.5 |
| `latency` 的 P95 | 改为 `{ "le_ms": 800, "approx": true }` |
| 比率字段 | 增加 `numerator`、`denominator` |

### 6.2 实时数据

- `view = realtime` 中当前在线、近 60 分钟曲线来自存储的 `minute` 粒度数据（延迟约 1 至 2 分钟）。如果运营需要比这更快，Business 对范围内各来源并发发起实时请求，每个来源超时 3 秒，超时来源标为缺失。
- 作品详情：按行的 `source_id` 路由到对应来源，使用接入设计 §2.4 的 `X-Xyuno-Target-Source`。

### 6.3 推流加精写入 `POST /dashboard/push-weights`

批量加精可能同时选中多个来源的作品：

1. Business 按 `source_id` 把所选作品分组，每组单独请求对应来源。
2. 每组的幂等键由原请求的 `Idempotency-Key` 与 `source_id` 派生，重放时每个来源得到同一个键。
3. 响应按作品逐条返回结果。某个来源失败或结果未知时，该来源的作品显示失败或“结果待核实”，其他来源的结果照常显示；不把部分成功显示为全部成功。
4. 来源写入成功后，`work_index` 的 `multiplier_bps` 由该来源在下一次实体上报时更新。在此之前，看板列表在该行显示“已提交，等待同步”。
5. 单次最多 200 个作品的上限保持不变，按总数计算，不按来源分别计算。

### 6.4 来源上报

使用 `ingest/metrics`、`ingest/entities`、`ingest/checkpoints`，不新增接口。新增的 `type`：`works.daily`、`work.index`，以及 §4.2 中的指标。按接入设计 §9 的固定步骤加入契约，默认关闭，由超级管理员在“数据接入”页面开启。

## 7. 前端调整

在现有组件内完成，不重做页面：

- **筛选**：超级管理员的筛选区增加“来源”选择，使用现有 `Choice`。租户管理员不显示该项。
- **完整度提示**：`Panel` 和 `board-section` 标题右侧增加一个小标记，有缺失来源、暂计或版本不一致时显示，点击展开具体来源和原因。完整时不显示。
- **行标识**：`ReportTable` 的 `rowKey`、推流多选、`setDetail` 改用 `key`。
- **推流批量结果**：`ActionDialog` 的结果列表按作品显示成功、失败、待核实，沿用现有结果展示方式。
- **P95**：时延表显示“≤ 800 ms”。
- **作品行来源**：超级管理员视图在作品名下方显示来源名；租户管理员视图不显示。

## 8. 实施批次

依赖：接入设计的 D2（来源与身份）、D3（数据接入契约），接入 API 设计的 I1（接入框架）。每批一个功能、一个 commit，按规则推送到两个远端的 `mark` 分支。

| 批次 | 内容 | 验收 |
|---|---|---|
| M0 评审 | H1、分类字典、24h 口径、90d 期间活跃、P95 精度已于 2026-11-25 确认、P1（选 B）已确认；§11 其余项待确认 | 评审记录 |
| M1 共享定义 | `src/shared/ingest.ts` 增加看板指标、合并类型、直方图桶边界、维度枚举；样例文件 | 两端共用校验；非法维度被拒 |
| M2 日／小时指标 | Client 看板指标任务改为计算中间量并上报；Business 存储与合并；总览、用户、功能视图改读 Business | 单来源下与现有实时结果逐字段对照一致（P95 等改了口径的字段除外）；两来源、两租户合并正确 |
| M3 在线序列 | `minute` 粒度上报、对齐合并、峰值与最新值、采样延迟标注 | 两来源采样错开 30 秒时逐分钟合并正确；一个来源停止上报时标为部分覆盖 |
| M4 作品事实 | `work_index`、`work_daily_facts`、Business 计算热度、排行、作者／分类榜、全局分页；取消 500 候选上限 | 单来源下 Top10 与现有结果一致（候选数小于 500 时）；超过 500 个作品时总数与排序正确；两来源同名作品不混淆 |
| M5 推流写入路由 | 按来源分组写入、派生幂等键、逐条结果、等待同步状态 | 跨来源批量加精部分失败时结果逐条正确；重放不重复写入 |
| M6 快照迁移与切换 | Business 侧快照；单来源时新旧路径并行运行 7 天，每次刷新比对差异并记录 | 差异只出现在已知的口径变化字段；之后看板只读 Business，Client 快照停用但保留代码一个版本 |
| M7 前端 | 来源筛选、完整度标记、复合行标识、推流逐条结果 | 浏览器检查各视图的完整、部分缺失、版本不一致三种状态；桌面与 390px |

只有一个来源时，M1 至 M6 仍然适用，并且单来源结果必须与现有结果一致。这条对照是整个改造的回归基线。

## 9. 失败与边界情况

| 场景 | 处理 |
|---|---|
| 一个来源长时间不可用 | 其余来源照常合并；该来源的周期标为缺失，主数字标“部分来源”；不把缺失当作 0 |
| 来源恢复后补送积压 | 按 `revision` 覆盖，快照下次刷新时更新；前期对比随之更新 |
| 迟到数据更正已 `final` 的日值 | 用更大的 `revision` 覆盖，旧值进历史表；界面显示“已更正” |
| 各来源分批升级，口径版本不同 | 对应字段返回 `version_mismatch`，不合并；升级完成后自动恢复 |
| 租户在月中改绑来源 | 按生效时间切分；改绑当日由两个来源各报自己负责的时段，Business 不重复计算 |
| 同一作品 ID 在两个来源都存在 | 复合键区分，互不影响 |
| 分类名不同但含义相同 | 未进入字典前分开显示；加入字典后按 `code` 合并，历史数据随之合并 |
| 超级管理员查看全局，某来源的看板类别未开放 | 该来源不在应到来源中，界面提示“1 个来源未开放看板数据” |
| 推流写入发往的来源结果未知 | 该作品显示“结果待核实”，按原业务的核实流程处理，不自动重试 |

## 10. 已确认的决定（2026-11-25）

| 事项 | 决定 |
|---|---|
| H1 热度归一化 | 由 Business 在当前筛选范围内的全部作品上统一做百分位归一化；公式不变，记为 `heat_version = 1` |
| 题材分类 | Business 维护统一分类字典，Client 上报 `category_code`；未入字典的分类单列 |
| 24h 口径 | 用户类指标在 24h 下改为“今日”（上海自然日），不增加滚动 24h 指标 |
| 90d 期间活跃 | Client 增加 `users.active_90d` |
| P95 精度 | 采用固定分桶估算，界面显示“≤ X ms” |

## 11. 仍待确认


1. 分类字典的具体维护人与新增分类的审批方式（Business 运营角色还是平台超级管理员）。
2. 热门卡片：“卡片”是否指角色作品。
3. 保留期：§4.6 的建议数值，并登记到[统计保留方案](STATISTICS_RETENTION_BACKUP_DESIGN.md)。

