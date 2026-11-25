# Client → Admin 数据接入一期：前后端业务逻辑与架构
> **需修订**（2026-11-25）：用户确认多个 Client server 共享一个库。本文 §3.2、§3.3、§5.5、§7“当前 Client 选择”、§11 中“每套 Client 使用独立的 Client 库”与之冲突，实施前按[共享数据库方案](CLIENT_SHARED_DATABASE_DESIGN.md) §7 修订。

日期：2026-11-25。性质：实施前的架构整理，不含代码、迁移或部署。本文把以下设计中已确认的一期内容合并为一份可按批次实施的说明，具体字段与规则以各设计为准：

- [Client 数据接入、鉴权与整合设计](CLIENT_DATA_ACCESS_DESIGN.md)：来源、身份分层、数据接入契约、DAU 进工作台。
- [Client → Admin 数据接入 API 设计](CLIENT_INGEST_API_DESIGN.md)：接入接口、登录与 API 调用数据流。
- [工单进入后的分配设计](WORK_ORDER_ASSIGNMENT_DESIGN.md)：轮流分配、客服自动建单。

## 1. 一期范围

| 纳入 | 不纳入 |
|---|---|
| 通信节点进入实际业务路径 | 跨来源合并的实时列表（例如所有 Client 的账号混排分页） |
| 多套 Client 部署，每套为一个来源；管理查询与工单命令按来源路由 | |
| 来源身份：节点注入来源头、按来源的应用凭据、租户归属校验 | 换证、凭据热轮换、紧急吊销页面 |
| 数据接入契约与“系统配置 → 数据接入”页面 | 账号索引、日级业务指标、模型用量存储 |
| 接入框架：契约、事件、实体、指标、水位五个内部接口 | 曝光、点击、播放等浏览器行为采集 |
| 登录成功、账号状态导致的登录拒绝、登出、会话撤销，逐条存储 60 天 | IP 与网段（内网，不采集） |
| 登录失败分钟汇总、日登录指标、DAU／WAU／MAU 日指标与工作台卡片 | 浏览器会话发起的请求明细 |
| 以 SK 直接调用的 API 请求逐条存储 60 天，及小时指标 | |
| 工单轮流分配；客服工单用户提交即建单 | 暂停接单、停用退回、优先级、持有上限、超时 |

## 2. 总体结构

```mermaid
flowchart LR
  subgraph ClientHost["Client 服务器"]
    CU["用户浏览器 / SK 调用方"] --> CA["client-server<br/>xinyuzhou-api role=client"]
    CA --> CDB[("Client 库<br/>业务表 + case outbox + ingest outbox")]
    CA -->|"本机 HTTP"| CN["communication-node"]
  end
  subgraph AdminHost["Admin 服务器"]
    BN["communication-node"] -->|"回环 HTTP<br/>注入 X-Xyuno-Peer-Source"| BI["business-admin-server<br/>内部监听 18090"]
    BI --> BDB[("Business 库<br/>案卷、工单、接入数据")]
    BA["business-admin-server<br/>管理 API 18087"] --> BDB
    BF["xyuno-business-admin 前端 5175"] --> BA
    BF -->|"白名单转发"| SA["service-admin-server<br/>通信配置"]
    SA --> CTRL["控制监听 18446"]
  end
  CN <-->|"HTTPS + mTLS"| BN
  CN -.->|"控制 mTLS"| CTRL
  BN -.->|"控制 mTLS"| CTRL
  BA -->|"管理查询 / 命令，经 Business 出站节点"| BN
```

Client 与 Business 是同一代码库 `xyuno-backend/services/xinyuzhou-api` 的两个运行角色，共享协议放在 `src/shared/`。每个服务内部继续严格分层：

| 层 | 目录 | 约束 |
|---|---|---|
| API | `src/api/` | HTTP 解析、鉴权头、DTO、错误映射；不查库 |
| 业务 | `src/business/`，端口在 `src/business/ports/` | 校验、规则、编排；只依赖端口，不依赖 Express、Drizzle、pg |
| 数据 | `src/data/` | Repository、UnitOfWork、SQL；不编排业务、不调外部服务 |
| 基础设施 | `src/infrastructure/` | 出站 HTTP 等适配器 |
| 运行时 | `src/runtime/` | 组合根：创建实例、注入依赖、启动定时任务 |

## 3. 身份与通信（D1、D2）

### 3.1 节点进入业务路径

| 改动 | 位置 |
|---|---|
| Business 的 `ADMIN_CLIENT_ORIGIN` 指向本机出站节点 `http://127.0.0.1:18091`；Client 的 `CASE_ARCHIVE_BUSINESS_ORIGIN` 指向 Client 本机出站节点 | 部署配置；`scripts/run-business-admin.sh` 增加经节点运行的选项，保留现有直连方式用于不涉及通信的本地开发 |
| 启动 Admin 侧节点，配置实际应用凭据文件 | 部署通道 |

### 3.2 来源身份

同一份 Client 代码部署多套，每套有自己的 Client 库，在“服务间通信”中各添加为一个 Client 服务，即一个来源。现有单套部署升级时自动成为默认来源。

| 组件 | 改动 | 文件 |
|---|---|---|
| Service Admin | Client 记录新增 `source_id`（默认来源）；控制快照的 `peers` 携带 `source_id`；凭据引用由共享的 `bootstrap-service-v1` 改为按来源 `source-<id>-v1` | `service-admin-server/src/business/connection-clients.ts`、`service-connections.ts`，迁移 `009-service-connection-sources.sql` |
| 通信节点 | 接收方向删除外来的 `X-Xyuno-Peer-Node`／`X-Xyuno-Peer-Source`，再按已验证对端写入；Client → Business 白名单增加第 4 节的 5 个固定路径 | `communication-node/transport.mjs` 的 `headers()`、`route()`、接收端 `secureServer` |
| Business 内部监听 | 由单一 Bearer 比较改为：读取来源头 → 在 `CLIENT_SOURCE_TOKENS_FILE` 中找该来源的密钥 → 常量时间比较；不一致返回 401 | `api/cases/archive-listener.ts` 拆出 `api/internal/source-auth.ts` 中间件，案卷与接入路由共用 |
| 案卷收件 | 校验 `tenant_id` 是平台租户且在该来源允许范围内，案卷记录 `source_id` | `business/cases/service.ts` `receive()`，`data/cases/repository.ts`，Business 迁移 `0006-client-sources.sql` |
| 运行时 | 读取 `CLIENT_SOURCE_TOKENS_FILE`（沿用 `GENERATION_SUBMISSION_TOKENS_FILE` 的读取与校验方式） | `runtime/server.ts` `main()` |

租户允许范围的校验需要平台租户列表。Service Admin 新增只读内部接口 `GET /api/internal/tenants`（与现有 `/api/internal/*` 同样只允许本机业务服务访问），Business 缓存 5 分钟；缓存不可用时案卷与上报按 503 处理，由 Client 原样重试，不放行未知租户。

`CLIENT_SOURCE_TOKENS_FILE` 未配置时，Business 沿用现有 `CASE_ARCHIVE_TOKEN_FILE` 单凭据行为并把来源视为默认来源，保证升级期间案卷投递不中断。

### 3.3 Business → Client 按来源路由

现在 Business 只有一个 `ADMIN_CLIENT_ORIGIN`，出站节点在全部已登记 Client 间轮询（`transport.mjs:125`）。多套 Client 各有自己的库，轮询会把请求发到错误的库，所以一期必须改为按来源发送。

| 请求 | 目标来源 | 改动位置 |
|---|---|---|
| 账号、看板、用量、配置等实时查询与管理命令 | 管理端页面选择的“当前 Client”，请求带 `source_id` 查询参数 | `api/review-http.ts` `forwardAdmin()` 读取并校验 `source_id`，转发时设置 `X-Xyuno-Target-Source`，并从转发参数中去掉 `source_id` |
| 工单决定、`reconcile`、`case-display` 补读、额度发放命令 | 案卷记录的 `source_id`，不由页面决定 | `business/cases/service.ts`、`business/cases/workflows.ts` 生成命令时带上案卷来源；`api/cases/enrichment.ts` 同样 |
| 出站节点 | 只在 `X-Xyuno-Target-Source` 指定来源的实例中选择；缺少该头或来源未准入返回 503，不退回其他来源 | `communication-node/transport.mjs` 出站 `createServer` 处理函数 |

同一租户可能在多套 Client 中都有用户，所以不能由租户推出来源。跨来源的数字（工作台、登录记录、API 调用记录）只来自 Business 已存储的数据。

另外把“测试需要全部已登记 Client 就绪”改为“只要求本次发布涉及的 Client 就绪”，新添加、尚未完成证书的 Client 不阻塞其他 Client 的配置发布（`service-admin-server/src/business/connection-clients.ts` 测试编排）。

## 4. 接入框架（I1）

### 4.1 共享协议

`src/shared/ingest.ts`：数据流 `type` 枚举、各 `schema_version` 的字段类型和校验函数、原因码、批量上限常量。Client 写 outbox 前、Business 收件时调用同一套校验。测试样例放 `tests/fixtures/ingest/`，两端测试共用。

### 4.2 Client 侧

```mermaid
flowchart LR
  BIZ["业务代码<br/>登录 / 登出 / 访问日志 / 指标任务"] -->|"IngestRecorder 端口"| REC["business/ingest/recorder.ts"]
  REC -->|"同事务或短事务"| OB[("ingest_outbox")]
  PUB["business/ingest/publisher.ts"] -->|"认领 / 确认"| OB
  PUB --> HTTP["infrastructure/ingest/http.ts"]
  HTTP --> NODE["本机出站节点"]
  CT["business/ingest/contract.ts<br/>契约缓存"] --> REC
  RT["runtime/ingest-delivery.ts<br/>2 秒投递、60 秒契约与水位"] --> PUB
  RT --> CT
```

| 文件 | 职责 |
|---|---|
| `business/ports/ingest.ts` | `IngestRecorder`：`recordEvent(uow, item)`、`recordEntity(uow, item)`、`recordMetric(uow, item)`、`countLoginFailure(...)`、`recordApiRequest(...)`；`IngestOutbox`：`claim(limit)`、`settle(results)`、`checkpoints()`；`IngestTransport`：`contract()`、`send(kind, batch)`、`checkpoint(items)` |
| `business/ingest/recorder.ts` | 查契约缓存，未开放的数据流直接返回；用共享校验生成记录；同事务写入用传入的 UoW；`countLoginFailure` 与 `recordApiRequest` 写进程内缓冲 |
| `business/ingest/buffers.ts` | 登录失败按分钟、API 请求按 1 秒或 200 条刷新；刷新用独立短事务写 outbox；401 超阈值合并计数 |
| `business/ingest/publisher.ts` | 仿照 `business/case-delivery/service.ts`：短事务认领一批 → 释放连接发 HTTP → 另开事务写逐条结果；`blocked` 不自动重试；指数退避最长 5 分钟 |
| `business/ingest/contract.ts` | 缓存最近一次成功读取的契约；响应中 `contract_revision` 更新时立即重读 |
| `data/schema/ingest.ts`、`data/ingest/repository.ts` | `ingest_outbox(seq bigserial, stream, item_id, kind, payload, state, attempts, next_attempt_at, last_result, created_at, acked_at)`；认领用 `FOR UPDATE SKIP LOCKED`；`acked` 7 天后清理 |
| `infrastructure/ingest/http.ts` | 仿照 `infrastructure/case-delivery/http.ts`；带来源 Bearer |
| `runtime/ingest-delivery.ts` | 仿照 `runtime/case-delivery.ts`：`setInterval` 投递；在 `runtime/application.ts` 创建 `ClientCaseDelivery` 的同一位置创建并启动 |
| Client 迁移 | `backend/migrations/0009-ingest-outbox.sql` |

未配置 Admin 接入（无 origin）时 `IngestRecorder` 为空实现，所有业务路径与现在完全一致。

### 4.3 Business 侧

| 文件 | 职责 |
|---|---|
| `api/internal/ingest.ts` | 挂在现有内部监听（`caseListener` 的同一 Express 应用，默认 18090）：`GET /internal/v1/ingest/contract`，`POST /internal/v1/ingest/{events,entities,metrics,checkpoints}`，`?dry_run=1`；批量上限与 413、429 |
| `business/ingest/service.ts` | 逐条：共享校验 → 契约是否开放 → 租户是否绑定该来源 → 交给对应数据流的存储；生成逐条结果；写 `ingest_log` |
| `business/ingest/streams.ts` | 每个 `type` 对应的存储处理：登录类事件、API 请求事件、指标 upsert（按 `revision`）、水位 |
| `business/ingest/contracts.ts` | 数据接入契约的读取、保存（CAS、幂等）、版本与审计；租户绑定 |
| `business/ports/ingest-store.ts`、`data/ingest/*.ts` | 存储端口与实现 |
| `runtime/business-maintenance.ts` | Business 后台循环（已获同意）：每小时用 `pg_try_advisory_lock` 选一个实例，删除超过 60 天的登录与 API 请求分区、提前创建下月／次日分区；结果写 `ingest_log` |
| Business 迁移 | `0007-ingest.sql`：`client_sources`、`client_source_tenant_scope`、`data_contracts`、`data_contract_revisions`、`ingest_receipts`、`auth_login_events`（按月分区）、`api_request_events`（按日分区）、`metric_values`、`metric_value_history`、`daily_active_keys`、`ingest_checkpoints`、`ingest_log` |

## 5. 业务流程

### 5.1 登录成功（I2）

1. 浏览器调用 `/api/v1/auth/login`（或 register、exchange、appeal），`email.ts` 校验通过后返回。
2. API 层调用 `browser-sessions.ts` `issue()`。在其现有事务中，插入 `browser_sessions` 之后调用 `recorder.recordEvent(repository, auth.login.succeeded)`。需要让 `BrowserSessionRepository` 的 UoW 能写 outbox：在 `business/ports/browser-sessions.ts` 增加 `ingest` 子仓储，由 `data/repositories/browser-sessions.ts` 在同一连接上实现。
3. 事务提交后，后台投递任务在 2 秒内把记录送到 Business。
4. Business 写 `auth_login_events`，管理端账号详情“登录记录”可见。

`issue()` 需要知道登录方式，由调用方传入 `method`；现有参数顺序不变，新增可选参数。

### 5.2 登录拒绝与失败（I2、I3）

| 情况 | 位置 | 写法 |
|---|---|---|
| 停用、注销、删除 | `email.ts` `login()` 事务中 `activeSession()` 返回错误时 | 同事务 `recordEvent(auth.login.denied)`；该事务本来就会提交（限流计数随之提交），行为不变 |
| 设备归属变化 | `login()` 事务提交后的 `verifyLoginDevice` 检查失败 | 抛错前用独立短事务写 outbox；写入失败只记日志 |
| 签发时状态已变 | `issue()` 事务回滚 | 回滚后独立短事务写 outbox |
| 密码错误、被限流、上述全部 | `login()` 确定返回错误后 | `countLoginFailure(reason, tenant, account)`，按分钟汇总 |

### 5.3 登出与会话撤销（I2）

| 触发 | 位置 |
|---|---|
| 用户登出 | `browser-sessions.ts` `logout()`：`repository.remove()` 改为在事务中执行并同事务写 `auth.logout` |
| 管理员停用、注销、批量停用 | `business/product/accounts.ts` 调用 `repository.revokeSessions` 的两处，同事务写 `auth.session.revoked` |

### 5.4 API 请求（I4）

1. `api/middleware/access-log.ts` 现有 `record()` 在响应结束时已有 `request_id`、`api_id`、状态、结果和耗时。
2. 对以 SK 作为 Bearer 鉴权的请求，鉴权中间件把 `account_id`、`key_id`、`tenant_id` 放入 `res.locals`；模型请求处理把 `model`、计费请求 ID 放入 `res.locals`。
3. `record()` 调用 `recorder.recordApiRequest(...)`，进入 1 秒缓冲，批量写 outbox。
4. Business 写 `api_request_events`；Client 另由指标任务每小时上报 `api.requests.hourly`。

`accessLog` 是 API 层，recorder 通过组合根注入（`createHttpApp` 增加可选参数），不在中间件里直接访问数据库。

### 5.5 日指标与工作台 DAU（I3）

| 步骤 | 位置 |
|---|---|
| 计算 `users.dau`、`users.wau`、`users.mau`、`users.new`、`auth.logins.daily`、`auth.login_users.daily`，以及跨来源去重用的 `users.active_keys.daily`（当日活跃用户键集合；用户键为 `tenant_id + upstream_user_id`，本地账号为 `source_id + account_id`） | Client `business/ingest/daily-metrics.ts`，查询放在 `data/repositories/ingest-metrics.ts`，复用 `account_activity_days`、`accounts` 与登录事件来源；口径与 Dashboard M1 一致 |
| 调度 | 并入现有 `runtime/dashboard-refresh.ts` 的刷新循环：每 15 分钟计算当日 `provisional`；上海时间 00:10 后首次运行时计算前一日 `final` |
| 存储 | Business `metric_values`，`revision` 大者为准 |
| 去重 | Business `daily_active_keys(date, tenant_id, user_key, source_id)`；跨来源 DAU 为当日 `COUNT(DISTINCT user_key)`，WAU、MAU 为 7、30 天的并集；保留 60 天 |
| 读取 | Business `GET /admin/v1/product/workbench/business-metrics`，按管理员范围汇总，返回值、完整度、来源上报情况和更新时间 |

### 5.6 工单轮流分配（W1）

| 改动 | 位置 |
|---|---|
| 流程草稿接受 `assignment: 'round_robin' \| 'claim'`；新建多审核员流程默认 `round_robin` | `business/cases/workflows.ts` 草稿校验（当前 `fields(value,['name','reviewers','actions','reasons','checks'])`） |
| 游标表 `workflow_assignment_cursors(workflow_id, last_assignee)` 与选人函数 `business_archive.next_round_robin(workflow_id, reviewers)` | Business 迁移 `0008-round-robin-assignment.sql` |
| `attach_work_order` 在 `available` 且 `round_robin` 时调用选人函数，直接插入 `assigned`，`received` 事件写 `assignee` 与 `strategy` | 同一迁移中以 `0005-credit-grant-orders.sql` 的最新定义为基础 `CREATE OR REPLACE FUNCTION`，其余分支不变 |
| `publish()` 对待配置工单按 `submitted_at` 逐行分配 | `data/cases/workflows.ts` `publish()` |
| 工作量与工作台 | 不改：`received`／`configured` 已计入交接 |

### 5.7 客服自动建单（W2）

`business/product/operations.ts` `tickets()` 在 `createTicket` 与首条 `createTicketMessage` 之后调用已有 `repository.archiveTicket(ticket.id)`，与 `ensure-review` 走同一归档路径；Client 返回前等待案卷投递确认（`ClientCaseDelivery.request()` 现有机制）。未启用案卷归档时跳过。

## 6. Business 管理端 API

### 6.1 路由归属

`runtime/business-admin.ts` 当前把未识别的 `/admin/v1/product/**` 交给 `caseAdmin` 或 `forwardAdmin` 转发 Client。一期新增的 Business 本地接口必须排在转发判断之前：

```text
isDataAccessPath   → dataAccessAdmin（新）
isIngestReadPath   → ingestReadAdmin（新）：sources、accounts/:id/logins、accounts/:id/api-requests、
                      api-requests、auth/overview、workbench/business-metrics
creditApplicationPath / supportReviewPath / isWorkflowPath → 现有
其余               → caseAdmin / forwardAdmin（现有）
```

`/admin/v1/product/accounts/:id` 的其他子路径仍转发 Client。

### 6.2 接口

| 方法与路径 | 权限 | 用途 |
|---|---|---|
| `GET /admin/v1/data-access/sources`、`GET /sources/:id` | 超级管理员 | 来源、通信状态、契约、各数据流状态 |
| `POST /admin/v1/data-access/sources/:id/tenant-scope` | 超级管理员 | 租户允许范围 |
| `POST /admin/v1/data-access/sources/:id/contract` | 超级管理员 | 保存契约新版本（CAS、幂等） |
| `GET /admin/v1/data-access/sources/:id/contract/revisions`、`/ingest-log` | 超级管理员 | 版本审计、接收记录 |
| `GET /admin/v1/product/sources` | 所有管理员 | 已启用来源的 ID 与名称，供“当前 Client”选择 |
| `GET /admin/v1/product/accounts/:id/logins` | 可查看该账号者 | 登录记录 |
| `GET /admin/v1/product/accounts/:id/api-requests` | 同上 | 该账号 API 调用 |
| `GET /admin/v1/product/api-requests` | 租户管理员限本租户 | API 调用列表与小时趋势 |
| `GET /admin/v1/product/auth/overview` | 同上 | 登录趋势、失败原因、被拒绝账号 |
| `GET /admin/v1/product/workbench/business-metrics` | 有 Dashboard 读取权限者 | 工作台卡片 |
| 现有流程草稿接口 | 流程管理者 | 草稿多一个 `assignment` 字段 |

`_unassigned` 租户的数据只对超级管理员返回。所有列表沿用现有分页协议与错误结构。

## 7. 前端（`xyuno-business-admin`）

| 功能 | 文件 | 说明 |
|---|---|---|
| 当前 Client 选择 | `src/app/shell.tsx` 顶栏，新建 `src/live/source-context.tsx` | 从 `GET /admin/v1/product/sources` 取已启用来源的 ID 与名称（所有管理员可读，不含配置细节）；只有一个来源时不显示。选择写入 URL 查询参数 `source`，`src/live/api.ts` 对转发给 Client 的请求自动附加 `source_id`；切换来源时清空页面缓存。商品、活动、价格等配置存在各套 Client 自己的库中，切换后显示的是该套的配置 |
| 导航 | `src/app/navigation.ts`、`src/app/router.tsx` | “系统配置”下新增“数据接入”；“用量与计费”下新增“API 调用” |
| 数据接入页 | 新建 `src/live/data-access/`：`page.tsx`（列表）、`source-editor.tsx`（宽版 `GuardedDialog`，双列布局，数据流分段选择“关闭／仅查询／接收并存储”，必需类别锁定）、`api.ts` | 复用 `@xinyuzhou/admin-ui` 的 `ListPage`、`DataTable`；仅超级管理员，沿用 `business-communication.tsx` 中 `canManageConnections` 的判断方式 |
| 账号详情 | `src/live/customer-account.tsx` | `Tabs` 增加“登录记录”“API 调用”两个只读页签，服务端分页 |
| API 调用页 | 新建 `src/live/api-requests.tsx` | 列表、筛选、小时趋势（复用 `dashboard-trend.tsx`） |
| 工作台 | `src/live/workbench.tsx` | “我的工单统计”之后新增“业务概览”卡片：DAU、登录用户数、7 日趋势、完整度与更新时间；无权限时不渲染 |
| 流程编辑器 | `src/live/workflows/editor.tsx` | 审核人员下方“分配方式”分段选择；替换第 63、70 行的提示与预览文字；`config` 与 `initial` 加入 `assignment`，参与未保存判断 |
| 工单时间线 | `src/live/workflows/labels.ts`、`orders.tsx` | `strategy: round_robin` 显示“系统轮流分配给 某某” |
| 演示数据 | `src/demo/` 新增 `ingest.ts`，扩展 `workflows.ts` | 演示模式下页面可打开，不虚构真实人员 |
| 通信配置 | `packages/admin-ui/src/communication/client-editor.tsx` | 显示 Client 所属来源（一期只读） |

所有新增 Dialog 遵守统一关闭规则；新增图标先用 IconMCP。

## 8. 数据表汇总

| 库 | 表 | 一期用途 |
|---|---|---|
| Client | `ingest_outbox` | 待发记录 |
| Business | `client_sources`、`client_source_tenant_scope` | 来源与租户允许范围（默认全部，可收窄） |
| Business | `data_contracts`、`data_contract_revisions` | 数据接入契约 |
| Business | `ingest_receipts`、`ingest_log`、`ingest_checkpoints` | 去重、接收日志、水位 |
| Business | `auth_login_events`（月分区，60 天） | 登录成功、拒绝、登出、撤销 |
| Business | `api_request_events`（日分区，60 天） | SK 直接调用的 API 请求 |
| Business | `metric_values`、`metric_value_history` | 日、小时、分钟指标 |
| Business | `daily_active_keys`（60 天） | 跨来源 DAU、WAU、MAU 去重 |
| Business | `case_files.source_id` | 案卷来源 |
| Business | `workflow_assignment_cursors` | 轮流分配游标 |
| Service Admin | Client 记录 `source_id` | 节点所属来源 |

## 9. 实施批次

按“一个功能一个 commit、同一 commit 双端推送到 `mark`”执行。

| 批次 | 内容 | 依赖 | 验收要点 |
|---|---|---|---|
| D1 | 节点进入业务路径 | 现有接入 | 跨机流量为 TLS；停节点后业务请求失败，不绕过 |
| D2 | 来源身份、租户校验、案卷记录来源、按来源路由 | D1 | 两套 Client：错误来源凭据 401；范围外租户被拒并在 Client 阻塞；工单决定发回原来源；“当前 Client”切换后查询落到对应库；新 Client 未就绪不阻塞已有 Client 发布；未配置来源凭据文件时兼容旧单凭据 |
| W1 | 工单轮流分配 | 无 | 设计 §7 第 1–7、9 项 |
| W2 | 客服自动建单 | 无 | 设计 §7 第 8 项；未启用归档时客服提交行为不变 |
| D3 | 数据接入契约表、API、页面 | D2 | CAS 冲突、幂等、非超级管理员 403、Dialog 全部关闭路径 |
| I1 | 接入框架与 Business 后台维护循环 | D3 | 重复投递、同 ID 异内容、未开放、未绑定、旧 schema、Admin 不可用后补送、水位落后；`dry_run` 不入库 |
| I2 | 登录成功、拒绝、登出、撤销；账号详情“登录记录” | I1 | 登录成功与会话同生同灭；拒绝逐条；登录响应与现在一致；60 天分区清理 |
| I3 | 登录失败分钟指标、日指标、活跃用户键集合、工作台卡片 | I1 | 指标与 Client 库直接计算一致；同一平台用户在两套 Client 都活跃时跨来源 DAU 只计一次；部分来源缺失、口径版本变化的展示 |
| I4 | API 请求记录、小时指标、API 调用页 | I1 | 不记录正文与查询串；401 洪泛被合并；响应延迟不受影响 |

W1、W2 与数据接入无依赖，可以先做。

## 10. 测试位置

| 类型 | 位置 |
|---|---|
| 共享校验 | `xinyuzhou-api/tests/ingest/shared.test.ts`，使用 `tests/fixtures/ingest/` |
| Client outbox 与投递 | 仿照现有案卷投递测试，隔离 PostgreSQL |
| 双库端到端 | `tests/split/ingest.integration.mjs`：Client 登录 → Business 登录记录；扩展 `tests/split/workflows.integration.mjs` 覆盖轮流分配与客服自动建单 |
| 通信节点 | `communication-node/wire.test.mjs` 增加来源头注入、外来同名头被删除、新白名单路径 |
| 前端 | `xyuno-business-admin/src/tests/` 新增数据接入页、账号页签、工作台卡片、流程编辑器分配方式用例 |

## 11. 已确认与仍待确认

已确认（2026-11-25）：

- 同一份 Client 代码部署多套，每套通过“添加 Client 服务”接入，作为一个来源。
- 租户是 Service Admin 平台的经销商（`tenant_id = dealer_id`），全局唯一，一个租户可以在多套 Client 中都有用户；核实依据见[数据接入设计](CLIENT_DATA_ACCESS_DESIGN.md) §0.1。
- 60 天自动删除可以开启，实施时在[统计保留方案](STATISTICS_RETENTION_BACKUP_DESIGN.md)中登记。

- 每套 Client 使用独立的 Client 库，不直接访问 Admin（Business）库；Client 与 Admin 之间只通过经通信节点的内部 HTTP 接口交换数据。

一期设计前提已全部确认，无待确认项。

## 12. 实施记录（2026-11-25）

### 12.1 D1、D2：通信节点与按 Client 区分身份和路由（已撤销，见 §13）

**此小节的按节点路由已于 2026-11-26 撤销**，原因是多台 Client 服务器共享一个数据库。保留的只有“接收节点写入已验证的发送方节点 ID”，仅作审计。以下为撤销前的记录。

实现选择：一套 Client 部署就是“服务间通信”中登记的一个 Client 节点，节点 ID 即来源标识，不另建来源表。

| 项 | 实现 |
|---|---|
| 身份传递 | 接收节点丢弃外来的 `X-Xyuno-Peer-Node`，按已验证的 mTLS 对端写入；`communication-node/transport.mjs` |
| 出站路由 | Business 请求带 `X-Xyuno-Target-Node`；出站节点只发往该节点。登记多个 Client 而未指定、或指定未登记节点时返回 421，不再在多套 Client 间轮询。只有一个 Client 时不指定仍可用 |
| 案卷来源 | Business 迁移 `0006-case-client-nodes.sql` 新增 `case_client_nodes`；收件记录发送节点，同一案卷来自另一节点返回 `archive_source_conflict`；`src/data/cases/repository.ts` |
| 命令回到原 Client | 作品／创作者／举报决定、工单决定与核实、额度发放、案卷补读均按案卷来源设置目标；`api/cases/admin.ts`、`api/cases/workflows.ts`、`api/cases/enrichment.ts`、`api/review-http.ts` |
| 页面选择 Client | 管理端顶栏“当前 Client 服务”选择器（多于一个 Client 时显示），请求头 `X-Xyuno-Client`；Business 校验后转为节点路由头；`xyuno-business-admin/src/live/client-service.tsx`、`client-node.ts`、`api.ts`，`xinyuzhou-api/src/api/router.ts` |
| Client 列表 | Service Admin `GET /api/client-services`（已登录管理员，只返回节点 ID、名称、状态）；Business `GET /admin/v1/product/client-services` 转发 |
| 历史案卷 | `bun run migrate --assign-client-node <节点ID>`（business-admin-server）把路由上线前收到的案卷一次性归属到原 Client |

与本文 §3.2 设计的差异：一期未实现按来源的应用凭据文件（`CLIENT_SOURCE_TOKENS_FILE`）、租户允许范围与平台租户列表校验，案卷仍由各方向既有 Bearer 鉴权；来源身份由 mTLS 节点证书保证。

验证：通信节点 `wire.test.mjs`、`dynamic-profile.test.mjs` 3/3；真实全栈 `full-stack.test.mjs` 1/1（新增断言 Business 收到已验证的 Client 节点 ID）；`tests/split/case-client-nodes.test.ts` 2/2；Service Admin 通信相关测试通过、类型检查通过；前端 `client-service.test.ts` 2/2，全量 214 项通过。

部署启用（未在本机执行）：Business 设置 `ADMIN_CLIENT_ORIGIN` 指向本机出站节点（例如 `http://127.0.0.1:18091`），各 Client 设置 `CASE_ARCHIVE_BUSINESS_ORIGIN` 指向各自本机出站节点；执行 Business 迁移；如有路由前的案卷，运行一次 `--assign-client-node`。本地开发脚本 `scripts/run-business-admin.sh` 仍为回环直连。

### 12.2 W1、W2

见[工单分配设计](WORK_ORDER_ASSIGNMENT_DESIGN.md) §8。客服自动建单已有实现。

## 13. 共享数据库与用户摘要（2026-11-26）

### 13.1 确认的前提

- 只有一个 Client 数据库，多台 Client 服务器共享它，用于高可用，彼此可以互换。
- 用户登录鉴权在 Client 完成。Admin 没有终端用户登录，只接收用户摘要。
- 用户摘要里除用来识别账号的 ID 外，其余字段都可以为空。
- Admin 本地搜索摘要。用户的完整数据由后台任务调用 Client 的单用户接口同步到本地，页面读取和搜索都只读本地，每次查看都不主动访问 Client（见 §13.5）。深度搜索（`mode=deep`）仍预留。
- Client 每创建一个新用户，就向 Admin POST 一次摘要。

### 13.2 对已有设计的影响

| 内容 | 处理 |
|---|---|
| 来源（source）概念、按 Client 路由、`X-Xyuno-Target-Node`、421、当前 Client 选择器、案卷来源表、租户允许范围 | 全部不要。已从代码撤销：通信节点、Business 案卷、工单、Service Admin、管理端共约 24 个文件，案卷来源表 `case_client_nodes`（迁移 `0006`）已没有代码使用，但迁移文件被保留（本地库可能已执行），轮流分配迁移为 `0007` |
| Business 对 Client 的请求 | 出站节点在已登记的 Client 服务器之间轮询，任意一台都能处理 |
| 跨来源 DAU 去重（`users.active_keys.daily`、`daily_active_keys`） | 不需要。账号在共享库里唯一，直接按库计算 |
| 接收节点写入发送方节点 ID（`X-Xyuno-Peer-Node`） | 保留，仅用于审计和给分钟计数器按节点分桶，不作归属判断 |
| 进程内计数器（登录失败分钟汇总、API 请求缓冲，后续实现） | 多台服务器各自汇总同一分钟，上报必须带节点 ID，由 Admin 相加，不能按版本覆盖 |
| 后台任务（在线人数采样、看板刷新、日指标） | Client 已有 worker 角色，靠数据库锁保证同一个库只有一个 worker；日指标放在 worker 内，不放在各 HTTP 服务器里 |
| 案卷和接入记录的投递 | 各 HTTP 服务器都可投递，认领用行锁加租约，多台并行安全；乱序到达由版本号处理 |

仍需 Client 团队确认：后端约定要求多实例前先完成会话吊销、任务取消通知、后台任务归属和连接数预算的设计与验证。其中会话撤销在多台服务器之间是否即时生效尚未验证。

### 13.3 用户摘要接口（已实现）

**Client → Admin**：`POST /internal/v1/ingest/entities`，经通信节点的 client-to-business 方向（白名单已加入该路径），使用现有案卷内部监听的 Bearer。`?dry_run=1` 只校验不入库。

请求：`{ "items": [ ... ] }`，每批 1 至 500 条，正文不超过 1 MiB。每条：

| 字段 | 说明 |
|---|---|
| `type` | 必填，固定 `account.summary` |
| `schema_version` | 可选，当前为 1 |
| `entity_id` | 必填，Client 账号 ID，最长 160 |
| `revision` | 可选，非负整数（数字或字符串）。有则按版本防旧覆盖新；无则直接应用 |
| `deleted` | 可选，`true` 表示账号已删除；Admin 清空该账号全部摘要字段，只留 ID 和版本 |
| `data` | 可选，对象，只允许下表字段，每个都可为 `null` 或空串 |

`data` 字段：`tenant_id`、`upstream_user_id`、`display_name`（≤200）、`status`（≤40）、`registration_source`（≤40）、`created_at`、`last_login_at`（ISO 时间）。不在此列的字段被拒绝，不接收邮箱、手机号、头像、简介等。

合并规则：出现的字段覆盖已存值（`null` 表示清空），没出现的字段保持不变。所以“创建用户”的 POST 可以只带几个字段，之后“登录”的 POST 只带 `last_login_at` 即可。

响应：HTTP 200，`data.results` 按请求顺序逐条返回：

| `result` | 含义 | Client 处理 |
|---|---|---|
| `accepted` | 已保存 | 完成 |
| `duplicate` | 版本与已存相同 | 完成 |
| `stale` | 版本更旧，或账号已删除而本次不是更新的版本 | 完成，不重试 |
| `rejected` | 带 `reason` 和 `field`：`invalid_item`、`unsupported_type`、`unsupported_schema`、`invalid_field` | 修正后重发，不要原样重试 |

整批问题才返回 HTTP 错误：401 凭据无效、400 请求内容无效或条数超限。一条出错不影响同批其他条。

**Admin 搜索**：`GET /admin/v1/product/user-summaries`，参数 `q`（匹配账号 ID、显示名称、平台用户 ID，字面匹配，最长 100）、`tenant_id`、`status`、`limit`（1–100，默认 25）、`cursor`、`mode`。按首次收到的时间倒序，游标分页。

- 超级管理员可看全部，包括没有租户的账号；租户管理员和审核员只能看自己租户，`tenant_id` 只能收窄。
- `mode=deep` 预留，现在返回 422 `deep_search_unavailable`。
- 返回字段：账号 ID、租户、平台用户 ID、显示名称、状态、注册来源、创建时间、最近登录时间、首次收到时间、更新时间、版本。

存储：Business 迁移 `0008-client-accounts.sql`，表 `business_archive.client_accounts`。

代码：`src/shared/ingest.ts`（校验）、`src/business/ingest/user-summaries.ts`、`src/data/ingest/user-summaries.ts`、`src/api/ingest/user-summaries.ts`，`runtime/business-admin.ts` 挂载。

验证：`tests/split/user-summaries.test.ts` 7 项，覆盖仅 ID 创建、合并、重放与旧版本、逐条拒绝、dry run、删除与复活、租户范围与字面匹配和翻页、12 个并发取最高版本、HTTP 鉴权与批量响应；通信节点 `wire.test.mjs` 增加白名单断言。完整回归与改动前基线一致。

### 13.4 尚未做

- Client 侧发送摘要的代码（创建用户、登录、资料或状态变化、注销时 POST），由 Client 团队实现。
- Client 专用的“单用户全部数据”接口，由 Client 团队实现；之前先用现有账号详情接口（见 §13.5）。
- 登录事件、登录拒绝、API 请求记录等其他数据流，按[接入 API 设计](CLIENT_INGEST_API_DESIGN.md)后续实现，不再需要来源和跨来源相关部分。

### 13.5 完整用户数据本地读取与后台同步（已实现）

**原则**：页面读取和搜索只读 Business 本地库，不访问 Client。数据由后台任务从 Client 复制过来。

**同步请求的来源**

| 来源 | 说明 |
|---|---|
| Client 发来的摘要被接受（创建、登录、资料或状态变化） | 标记该账号待同步；同一账号 30 秒内只读一次，防止连续多次 POST 重复读取 |
| 运营对单个账号的写操作成功（修改、停用、重置 SK、创建账号） | 命令由 Client 执行后，标记该账号待同步 |
| 本地副本超过 24 小时未更新 | 自动重新排队（每轮最多 100 个），避免在线时长等活跃数据长期不更新 |

**同步任务**（`runtime/business-admin.ts`，每 5 秒一轮，配置了 Client 地址才运行）

- 每轮最多认领 20 个到期账号，3 个并发读取；认领带 60 秒租约，多个 Admin 实例互不重复。
- 以平台身份（`system:user-sync`，超级管理员）调用 Client，路径由 `api/ingest/user-data-reader.ts` 的 `userDataPath` 一处定义。**目前用的是现有的账号详情接口** `GET /admin/v1/product/accounts/:id`；Client 做好专用的“单用户全部数据”接口后，只需改这一个常量。返回的 `id` 必须与请求一致。
- 失败按 30 秒起、翻倍、最长 1 小时退避；一旦遇到 Client 不可达，本轮剩余账号不再读取。Client 返回 404（账号不存在）不重试，保留上次副本，直到再有新的摘要或命令。
- 读取开始的时刻记为“已同步到”的时刻，所以读取期间又来的新请求仍保持待同步。

**本地存储**：Business 迁移 `0009-client-account-data.sql` 给 `client_accounts` 增加 `detail`（完整数据 JSON）、`synced_at`、同步请求和重试字段。同步成功后，用完整数据补全摘要里为空的字段（租户、平台用户 ID、显示名称、状态、注册来源、创建时间），所以即使 Client 只 POST 了账号 ID，搜索也能命中。账号被删除时同时清空完整数据。

**读取接口**

- `GET /admin/v1/product/user-summaries`：列表，新增 `synced_at`、`sync_state`（`synced` 已同步、`pending` 同步中、`failed` 同步失败、`never` 未同步）、`sync_error`。
- `GET /admin/v1/product/user-summaries/:account_id`：单个用户的摘要加完整数据 `detail`，范围规则与列表一致。尚未同步时 `detail` 为 `null`。

**管理端**

- “账号”页默认显示“客户”（本地用户列表）：搜索、状态筛选、游标分页、同步状态；点“查看详情”打开本地资料抽屉，显示同步时间，同步失败时说明原因并展示上次的数据。本地资料不含 SK 和积分面板，因为它们打开时会访问 Client。
- 新增“实时账号”标签：保留原来的实时列表和停用、编辑、创建、导出、批量停用等操作，读取 Client。只有主动打开该标签或带 `record` 的链接才会访问 Client；抽屉里的“前往实时账号”也进入这里。
- 演示模式同样有本地用户列表和详情。

**数据说明**：完整数据里含登录邮箱、手机号等联系方式，现在也保存在 Business 库中，读取范围和之前一样：租户管理员只能看自己租户，没有租户的用户只有超级管理员能看。

**验证**：`tests/split/user-summaries.test.ts` 13 项，新增覆盖同步写入与补全、去抖、同步期间新请求保持待同步、失败退避并中止本轮、账号不存在不重试、过期重排队、删除清空副本、并行认领不重叠、详情租户范围、Client 读取层的身份和 404 与错误账号拒绝；前端 `user-summaries.test.tsx` 3 项（列表、搜索、分页和详情只调用本地接口）和演示数据测试 1 项。全量前端 217 项通过，生产构建通过；后端回归与改动前基线一致。

**尚未做**

- Client 专用的单用户全部数据接口（先用现有账号详情接口）。
- “实时账号”标签仍然在打开时读取 Client；如果要完全去掉，需要先把停用、编辑、创建、批量停用、导出等操作迁到本地列表。
- 深度搜索（`mode=deep`）仍预留，没有接入。
