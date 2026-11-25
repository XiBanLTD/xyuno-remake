# 多个 Client server 共享数据库与用户摘要方案
日期：2026-11-25。性质：设计，不含代码、迁移或部署。

## 0. 变更说明

2026-11-25 用户确认的逻辑变更：
1. 多个 Client server 共享同一个 Client 数据库。
2. 用户登录鉴权在 Client 完成；Admin（`business-admin-server`）获得每个用户的摘要信息。

这改变了此前“每套 Client 一个库、一个来源”的前提。受影响的文档：

| 文档 | 处理 |
|---|---|
| [数据看板多来源方案](DASHBOARD_MULTI_SOURCE_DESIGN.md) | 已被本文替代；仍有效的决定见 §6 |
| [上报 API、SDK 与后台累计方案](CLIENT_REPORTING_SDK_DESIGN.md) | 已被本文替代；SDK、outbox、接口外层仍可沿用，见 §5 |
| [Client 数据接入设计](CLIENT_DATA_ACCESS_DESIGN.md) | Q1、Q2 按本文改为副本模式 |
| [Client → Admin 一期架构](CLIENT_ADMIN_PHASE1_ARCHITECTURE.md) | §3.2、§3.3、§5.5、§7“当前 Client 选择”、§11 与本文冲突，实施前需按 §7 修订 |
| [接入 API 设计](CLIENT_INGEST_API_DESIGN.md) | 接口与外层规则不变；新增 `account.summary` 实体，见 §4 |

文中 Client 指 `xinyuzhou-api` 的 `client` 角色，worker 指 `worker` 角色，Business 指 `business-admin-server`。

## 1. 部署模型

```mermaid
flowchart LR
  subgraph ClientSide["Client 侧（一个来源）"]
    C1["client 实例 1<br/>HTTP"] --> DB[("共享 Client 库")]
    C2["client 实例 2<br/>HTTP"] --> DB
    CN1["节点 1"] --- C1
    CN2["节点 2"] --- C2
    W["worker（全库唯一）<br/>后台任务、上报投递"] --> DB
  end
  subgraph AdminSide["Admin 侧"]
    BN["Business 节点"] --> B["business-admin-server"]
    B --> BDB[("Business 库")]
  end
  CN1 <-->|"mTLS"| BN
  CN2 <-->|"mTLS"| BN
```

| 组成 | 数量 | 职责 |
|---|---|---|
| client 实例 | N 个 | 用户与 SK 请求、登录鉴权、管理查询；不运行后台任务 |
| worker | 全库 1 个 | 现有后台任务（任务执行、看板刷新、清理），以及新增的上报投递与用户摘要核对 |
| 通信节点 | 每个 client 实例所在主机 1 个 | mTLS；全部属于同一来源 |
| Client 库 | 1 个 | 所有业务数据只有一份 |

worker 的唯一性已有保证：`runtime/worker-lease.ts` 用 `pg_try_advisory_lock(<schema>:background-worker)` 加锁，第二个 worker 无法启动；`runtime/application.ts` 中看板刷新、任务执行、定时清理只在 `worker`（或 `legacy`）角色启动。

## 2. 多实例上线前的必备条件

`xyuno-backend/AGENTS.md` 第 20 行：未完成跨进程会话吊销、任务取消／通知、后台任务归属及总连接预算的设计和验证前，禁止启用多实例。核对结果：

| 条件 | 当前实现 | 状态 | 需要的验证 |
|---|---|---|---|
| 后台任务归属 | worker 角色加库级 advisory lock；client 角色不启动后台任务 | 已具备 | 同时启动两个 worker，第二个退出；两个 client 实例运行时无重复定时任务 |
| 会话吊销 | 吊销写库并 `pg_notify`，每个连接另有 5 秒查库兜底（`business/auth/browser-sessions.ts:18–32`） | 设计上跨进程可用 | 实例 A 登出或管理员停用，实例 B 上同一会话的 WebSocket 与后续请求在 5 秒内失效 |
| 任务取消与通知 | 任务在 worker 执行；取消请求所在进程没有该任务时，转为调用推理服务取消并依赖租约心跳（`business/jobs/service.ts:300–327`）；事件通过 `LISTEN`／`NOTIFY` 读取已提交记录（`data/repositories/product-events.ts:69`） | 设计上跨进程可用 | 在实例 A 发起对话、实例 B 取消；实例 B 订阅实例 A 产生的任务事件 |
| 总连接预算 | 每个 `Database` 实例一个 `pg.Pool`，`max: 4` 写死（`data/database.ts:49–50`）；`runtime/application.ts` 每个进程创建 2 个 `Database`（第 87、116 行），另有 1 个任务事件 `LISTEN` 连接（`data/repositories/product-events.ts:46`）；worker 再加 1 个 advisory lock 连接 | **缺失**，数值未定 | 见 §2.1 |

### 2.1 连接预算（数值待定）

按当前代码，每个进程的连接上限约为：
- client 实例：2 个池 × 4 + 1 个 `LISTEN` = 9
- worker：2 个池 × 4 + 1 个 `LISTEN` + 1 个 advisory lock = 10

总数约为 `9 × N + 10`，另需给迁移、运维和监控留余量。例如 N = 3 时约 37 个连接。

部署规模与数据库 `max_connections` 暂未确定。本期只做两件事，不设定具体数值：
1. 把池上限改为配置项 `DATABASE_POOL_MAX`，默认保持 4，行为与现在一致。
2. 每个进程启动时在日志中输出本进程的连接上限；部署文档写明上述公式，确定规模后按公式核算。

在数值确定并通过双实例压测之前，不启用多实例（AGENTS.md 第 20 行）。

### 2.2 其他进程内状态

| 位置 | 内容 | 多实例影响 |
|---|---|---|
| `business/auth/browser-sessions.ts` `watchers` | 本进程的会话监听 | 只用于通知本进程连接，状态以库为准，无影响 |
| `business/jobs/service.ts` `running` | 正在执行的任务 | 只在 worker 中有内容，无影响 |
| `business/inference/http-provider.ts` `running` | 正在进行的推理请求 | 取消跨进程时走推理服务取消，需随“任务取消”一并验证 |
| 邮箱登录限流 | `consumeLimit` 写库（`business/auth/email.ts:75`） | 跨实例共享，无影响 |
| `business/product/` 下 `featured`、`library`、`content-size`、`dashboard` 等的 `Map` | 需逐个确认是请求内临时变量还是跨请求缓存 | 若是跨请求缓存，实例之间可能短时不一致；实施前逐个核对 |
| 案卷投递 | 每个 client 进程都启动投递器，认领用 `FOR UPDATE SKIP LOCKED`（`data/case-delivery/repository.ts:27`） | 多个进程同时投递安全；建议后续改为只在 worker 投递，减少连接 |

## 3. 所有实例必须一致的配置

同一份凭据同时用于邮箱注册身份、SK 加密、会话签名。实例之间不一致会导致在 A 注册、在 B 登录失败，或已加密的 SK 无法解密。

| 配置 | 用途 | 证据 |
|---|---|---|
| `credentialFile`（服务凭据） | `subject = 'xyr_' + HMAC(凭据, email)`；SK 加密；会话 | `business/auth/email.ts:41、190、206`；`runtime/application.ts:86` |
| `BUSINESS_ADMIN_REGISTRATION_APP_ID` | 注册时向平台分配设备的 APP；不一致时 Service Admin 拒绝（“注册应用与已有分配不一致”） | `runtime/config.ts:19`；`service-admin-server/src/business/internal-registration.ts:35` |
| 数据库 schema、`CASE_ARCHIVE_*`、接入凭据 | 共享库与上报 | `runtime/server.ts:141–159` |

建议加一项低成本的启动检查：每个实例启动时把上述配置的指纹（凭据取 HMAC，不存原文）写入 Client 库的 `client_instance_config`；与库中已有指纹不一致时拒绝启动并给出不一致的配置项名称。这能避免配置漂移后才在用户登录时暴露问题。

## 4. 用户摘要 `account.summary`

### 4.1 字段

用户确认：必填项校验，其他字段不做强行校验。

| 字段 | 必填 | 来源 | Business 校验 |
|---|---|---|---|
| `account_id` | 是 | `accounts.id` | 非空字符串 |
| `tenant_id` | 是 | `accounts.tenant_id` | 非空，且是平台租户 |
| `status` | 是 | `accounts.product_status` | 非空字符串；不限定枚举 |
| `registered_at` | 是 | `accounts.created_at` | ISO 时间 |
| `upstream_user_id` | 否 | `accounts.upstream_user_id`；管理员直接创建的客户为空 | 不校验 |
| `display_name` | 否 | `accounts.display.name` | 不校验 |
| `registration_source` | 否 | `accounts.registration_source` | 不校验 |
| `last_login_at`、`last_login_method` | 否 | 登录成功时写入 | 不校验 |
| 其他字段 | 否 | Client 以后新增 | 原样存入 `extra`，不校验 |

- 必填项缺失或格式不对：该条 `rejected: invalid_field`，并给出字段名。
- 非必填项与 `extra` 不做格式校验，只受单条 8 KiB 的总长度限制（接入 API §3.2）。
- SDK 默认不发送邮箱、手机号、密码、SK、画像与对话内容。若以后要发送邮箱或手机号，作为非必填字段加入，需单独确认。

### 4.2 触发时机（已确认）

| 时机 | 位置 | 方式 |
|---|---|---|
| 注册成功 | `business/auth/email.ts` 注册事务；SK 首次登录建账号（`data/repositories/identity.ts:22`） | 同事务 `markEntityDirty(account.summary, account_id)` |
| 资料或状态变化 | `business/product/accounts.ts` 的编辑、启停、注销，以及用户自己改资料 | 同事务标脏 |
| 登录成功 | `browser-sessions.ts` `issue()` 事务 | 同事务标脏，并记录方式与时间 |
| 每日核对 | worker 每日 03:00 | 分批读取全部账号重报；在该批次范围内 Client 已不存在的账号，上报 `deleted: true` |

投递只在 worker 运行（与 §2 建议一致），这样同一数据流只有一个发送者，`seq` 水位按顺序前进，不会出现多个实例乱序确认。

`revision` 使用 outbox 的 `seq`：标脏后由 worker 读取账号最新状态生成记录，`seq` 单调递增，后发的一定覆盖先发的。`accounts.revision` 不随登录变化，不能用作摘要的 `revision`。

### 4.3 Business 存储

表 `account_summaries`（Business 库）：

| 列 | 说明 |
|---|---|
| `account_id` | 主键（只有一个来源，不需要复合键） |
| `tenant_id`、`status`、`registered_at` | 必填字段 |
| `upstream_user_id`、`display_name`、`registration_source`、`last_login_at`、`last_login_method` | 非必填字段，可为空 |
| `extra` | jsonb，未知字段原样保存 |
| `revision`、`received_at`、`deleted_at` | 覆盖与删除 |

索引：（`tenant_id`、`registered_at DESC`）、（`tenant_id`、`status`）、`display_name` 与 `account_id` 的前缀检索。

表 `account_list_stats`（Business 库，§4.5）：`account_id` 主键；`online_ms`、`last_active_at`、`used_data_bytes`、`revision`、`received_at`。与 `account_summaries` 按 `account_id` 关联；尚未收到统计的账号，这三列显示为“—”，不显示为 0。

### 4.4 Admin 怎样使用

| 用途 | 说明 |
|---|---|
| 工单、案卷、工作台中显示用户 | 直接读本地摘要，不再逐条向 Client 补读名称 |
| 登录记录、API 调用记录页 | 与本地事件表关联显示用户 |
| 跨功能搜索用户 | 按 ID、显示名前缀在本地搜索，结果链接到账号详情 |
| 客户账号列表、筛选、排序、导出 | 读本地 `account_summaries` 与 `account_list_stats`，见 §4.5 |
| 账号详情 | 仍实时查询 Client，保证编辑前读到最新数据和 `revision` |

**客户账号列表改为读 Admin 本地（已确认），统计字段按后台设置的间隔同步。** 见 §4.5。

Admin 读本地摘要的页面显示“用户信息更新于 HH:MM”（取 `received_at`）。管理员通过 Admin 修改账号后，Client 在同一事务中标脏，worker 2 秒内上报；修改成功后详情页按现有方式重新读取 Client，不依赖摘要。

### 4.5 客户账号列表与间隔同步

现有列表（`business/product/accounts.ts:95–135`，`data/repositories/product-accounts.ts:40–98`）的字段分为两类，用两种方式同步：

| 类别 | 字段 | 变化频率 | 同步方式 |
|---|---|---|---|
| 摘要字段 | 账号 ID、租户、显示名、状态、停用原因、小红书号、注册来源（管理员创建记为 `admin`）、是否内测、注册时间、账号 `revision` | 低，只在注册、编辑、启停、登录时变化 | `account.summary` 实体，事件触发（§4.2） |
| 统计字段 | 累计在线时长 `online_ms`、最近活跃 `last_active_at`、已用数据量 `used_data_bytes`；列表顶部的当前在线人数 | 高，随每 30 秒心跳变化 | `account.stats` 批量实体，按后台设置的间隔同步 |

因此 §4.1 的非必填字段补充：`suspension_reason`、`xiaohongshu_id`、`is_beta`、`account_revision`（即 `accounts.revision`）。这些字段仍不做强行校验。

**同步间隔设置**

- 位置：Business 管理端“系统配置 → 数据接入”，字段“账号统计同步间隔”，单位分钟，范围 1–1440，默认 15。与现有看板刷新间隔（`dashboard-snapshots.ts`）的范围和保存方式一致：带 `revision` 做 CAS，保存写审计。
- 下发：写入数据接入契约，`GET /internal/v1/ingest/contract` 返回 `{"account.stats": {"mode": "store", "interval_minutes": 15}}`。worker 每 60 秒读取契约，间隔变化在下一轮生效。
- 权限：只有平台超级管理员可修改。

**同步内容**

worker 每个间隔执行一次：
1. 选出上次同步以来 `account_activity.last_active_at` 有变化的账号，以及内容量有变化的账号；首次开启或每日 03:00 核对时选全部账号。
2. 分批（每批 500 个账号）读取 `total_ms`、`last_active_at`、`used_data_bytes`，生成 `account.stats` 记录，`revision` 取 outbox `seq`。
3. 同时上报一条指标 `accounts.online`（按租户的当前在线人数），供列表顶部显示。
4. 本轮全部送达后上报水位，水位时间即“统计截至时间”。

**Business 列表接口**

`GET /admin/v1/product/accounts` 改为 Business 本地处理（按一期架构 §6.1 的路由顺序排在转发之前），请求参数、返回结构与现在完全一致，前端不需要改列表逻辑：

| 现有行为 | 本地实现要求 |
|---|---|
| 筛选：租户、状态、缺小红书号、关键词（小红书号／显示名／ID 包含，忽略大小写）、内测、注册来源 | 同样的条件与语义；已删除账号不出现 |
| 排序：注册时间、名称、已用数据量、在线时长、最近活跃、内测、状态、注册来源；空值始终排最后；ID 作并列排序 | 同样的排序键与空值规则 |
| 分页：`limit` 1–100、游标与页码二选一、返回总数 | 同样的参数与游标格式 |
| 导出 CSV：列与现在相同 | 从本地表生成 |
| 租户隔离：租户管理员只看本租户 | 按管理员范围过滤，浏览器传入的租户只能收窄 |

返回中增加两个字段，前端在列表上方显示：
- `summary_synced_at`：摘要的最新接收时间。
- `stats_synced_at`：统计水位时间，显示为“在线时长与数据量统计于 HH:MM，每 N 分钟同步”。

**写操作后的一致性**

编辑、启停、批量操作仍转发到 Client，按现有 `revision`、幂等与逐项结果处理。成功后：
- Client 在同一事务中标脏，worker 约 2 秒内上报新摘要。
- 写操作响应里有新的账号 `revision`。前端刷新列表时，若某行本地 `account_revision` 小于该值，该行显示“同步中”，2 秒后再取一次；超过 10 秒仍未更新，显示“列表数据尚未同步，详情为最新”。
- 列表中的 `revision` 若已过时，Client 返回现有的 409 冲突，前端按现有方式提示刷新，不会写错数据。

**不变的部分**

账号详情、登录资料、会话等仍实时查询 Client。

## 5. 数据看板与上报：简化后的方案

### 5.1 不再需要的部分

| 原设计 | 原因 |
|---|---|
| 跨来源去重、用户日活动流、分片上报 | 账号与活跃记录只有一份 |
| Business 三层存储与累计任务 | 看板可以继续在 Client 共享库上计算 |
| 来源完整度、口径版本不一致 | 只有一个来源、一份代码版本 |
| P95 分桶估算 | 单库 `percentile_cont` 是准确值 |
| 在线人数“各 Client 合计”说明 | 在线记录在共享表 `dashboard_presence`：登录用户每个账号一行，游客每个访客标识一行（`data/repositories/product-core.ts:78`、`application.ts:23`），用户连到哪个实例都写同一行，不会重复 |
| 接入设计 §4.3、一期架构 §5.5 的 `users.active_keys.daily` / `daily_active_keys` | 同上 |
| 一期架构 §7 顶栏“当前 Client 选择” | 所有实例数据相同 |

### 5.2 看板数据路径

1. 管理端请求 `GET /admin/v1/product/dashboard?view=…`。
2. Business 转发到任一健康的 Client 节点（同一来源内轮询）。
3. Client 实例读取共享库中的看板快照；快照由唯一的 worker 按现有刷新间隔生成（`runtime/dashboard-refresh.ts`）。
4. 任何一个实例返回的结果都相同，不需要合并。

### 5.3 仍要上报到 Business 的数据

沿用接入 API 的 `ingest/*` 接口和[上报方案](CLIENT_REPORTING_SDK_DESIGN.md) §4 的 SDK 结构（数据流定义、`IngestRecorder`、outbox、投递器、契约缓存、测试工具），去掉 user_daily 形态：

| 数据流 | 形态 | 用途 |
|---|---|---|
| `account.summary` | 实体 | §4 |
| `account.stats` | 实体（批量，按设置间隔） | 客户账号列表的在线时长、最近活跃、已用数据量（§4.5） |
| `accounts.online` | 指标 | 客户账号列表顶部的当前在线人数 |
| 登录成功、拒绝、登出、撤销 | 事件 | 登录记录（一期架构 I2） |
| SK 直接调用 | 事件 | API 调用记录（一期架构 I4） |
| `users.dau`、`users.wau`、`users.mau`、`users.new`、登录日指标 | 指标 | 工作台卡片；Client 单库直接算出准确值，Business 只存储和展示 |

## 6. 仍然有效的决定

以下决定与是否多库无关，继续执行：

| 决定 | 原出处 |
|---|---|
| 热度在当前筛选范围的全部作品上统一归一化，去掉 500 候选上限，公式记为 `heat_version = 1` | 多来源方案 §3.6、§10 |
| 题材分类字典由 Business 维护 | 多来源方案 §3.7 |
| 用户类指标在 24h 下改为“今日”（上海自然日） | 多来源方案 §10 |
| 新增 90 日期间活跃用户（Client 单库直接计算，不再需要上报集合） | 多来源方案 §10 |
| 自定义范围按自然日、最多 90 天；`DatePicker` 去掉 `withTime`，用 `min`／`max` 联动限制可选日期，并显示说明；后端同样校验 | 上报方案 §5.5、§10 X20 |

不再有效：P95 分桶估算；在线人数“各 Client 合计”的命名与说明。

## 7. 与当前系统的差距

| 编号 | 差距 | 证据 | 处理 |
|---|---|---|---|
| S1 | 通信节点在登记多个 Client 时要求指定目标节点，否则拒绝 | `communication-node/transport.mjs:69–75` `selectPeers`（工作区未提交改动，非本次会话所写） | 用户确认：多个 Client 共享一个库是 Client 内部的事，Admin 把它们当作一个 Client 服务。所以 Business 出站节点应在已登记的 Client 节点间轮询，不要求目标节点。这段代码在 Admin 侧的出站节点里，登记第二个 Client 后会拒绝看板、账号等请求，必须改；本方案不直接修改他人未提交的代码 |
| S2 | 一期架构按“每套 Client 一个库”设计来源路由、`X-Xyuno-Target-Source`、当前 Client 选择、跨来源 DAU | 一期架构 §3.2、§3.3、§5.5、§7、§11 | 修订：所有 Client 节点同属默认来源；去掉按来源路由与当前 Client 选择；DAU 改为 Client 直接上报 |
| S3 | 连接池上限写死为 4，没有总量设计 | `data/database.ts:49–50` | 改为 `DATABASE_POOL_MAX` 配置项并输出公式，数值待定，见 §2.1 |
| S4 | 多实例的会话吊销与任务取消未做跨进程实测 | §2 | 增加双实例集成测试 |
| S5 | 实例配置一致性无检查 | §3 | 新增启动检查 |
| S6 | Business 没有用户数据；工单、案卷显示用户名需向 Client 补读；客户列表实时转发 Client | `data/cases/enrichment.ts:16–20`；`business/product/accounts.ts:95–135` | 新增 `account_summaries`、`account_list_stats`，`account.summary` 与 `account.stats` 上报，列表本地实现 |
| S7 | 上报投递位置 | 一期架构 §4.2 把投递器放在 client 角色 | 改为只在 worker 运行 |
| S8 | 应用层身份 | 所有 Client 共用凭据 `bootstrap-service-v1`；Business 未读取对端节点头 | 一个来源只需一份应用凭据，保持现状即可；对端节点头用于审计与诊断，不用于数据权限 |
| S9 | 案卷 `tenant_id` 取自请求正文 | `api/cases/archive-listener.ts:13` | 仍需校验租户是平台租户；不再涉及来源之间冒充 |
| S10 | 看板 24h 口径、90 天上限、热度归一化 | `business/product/dashboard.ts:88–91、133–147`；前端 `dashboard.tsx:82–91、249` | 按 §6 实施，与多实例无关，可以先做 |

## 8. 已确认与待确认

已确认（2026-11-25）：
- 用户摘要：必填项校验，其他字段不做强行校验。
- 摘要触发时机：注册、资料或状态变化、登录成功、每日核对。
- 客户账号列表读 Admin 本地；统计字段按后台设置的间隔同步（§4.5）。
- 多个 Client 共享一个库是 Client 内部的事，Admin 把所有 Client 节点当作一个 Client 服务。

待确认：
1. **S1 的修改人**：`communication-node/transport.mjs` 的未提交改动需要原作者按“同一 Client 服务内轮询”调整，或授权由我修改。
2. **连接预算的数值**：生产 `max_connections` 与 client 实例数，确定前不启用多实例（§2.1）。

## 9. 实施顺序

| 批次 | 内容 | 依赖 |
|---|---|---|
| P0 | 看板 24h、90 天上限与日期选择、热度全量归一化（S10） | 无 |
| P1 | 多实例准备：`DATABASE_POOL_MAX` 配置项、启动配置检查、双实例会话吊销与任务取消测试（S3–S5） | 无；连接数值确定并压测前不启用多实例 |
| P2 | 通信节点同来源轮询（S1）；一期架构修订（S2） | 第 8 项第 2 点 |
| P3 | 接入框架，投递在 worker（S7） | P2 |
| P4 | `account.summary` 与 `account_summaries`，工单与工作台改读本地摘要（S6） | P3 |
| P4b | `account.stats` 间隔同步、同步间隔设置、客户账号列表本地实现（§4.5） | P4 |
| P5 | 登录记录、API 调用记录、工作台日指标 | P3 |
