# Client 数据接入、鉴权与整合设计

> **2026-11-26 更新：** 与 Client 团队确认后，只有一个 Client 数据库，多台 Client 服务器共享它，用于高可用。本文中的“来源”“按 Client 路由”“租户允许范围”“跨来源去重”均不再需要，按[一期架构 §13](CLIENT_ADMIN_PHASE1_ARCHITECTURE.md#13-共享数据库与用户摘要2026-11-26)执行。

日期：2026-11-25。性质：设计待评审，不含代码、迁移或部署。本文承接[通信配置规格](SERVICE_COMMUNICATION_CONFIGURATION_SPEC.md)、[通信安全选型](ADMIN_CLIENT_TRANSPORT_SECURITY_DESIGN.md)和[数据通信主计划](ADMIN_CLIENT_COMMUNICATION_MASTER_PLAN.md)，回答三件事：系统配置现在能否承载真实数据流；两个 Server 之间的身份怎样落到应用层；Client 的用户数据与业务数据怎样按配置进入 Admin 并在工作台展示。

文中 Client 指 `client-server`，Business 指 `business-admin-server`，Service Admin 指保存通信配置的 `service-admin-server`。

## 0. 需要先确认的前提

本文按下表的“建议”展开。若评审选择另一项，第 2–6 节对应部分需要调整。

| 编号 | 问题 | 建议 | 不选建议时的影响 |
|---|---|---|---|
| Q1 | “多个 Client”是同一套 Client 的多个副本，还是各自独立部署、各有数据库的多个 Client | **2026-11-25 变更为副本模式**：多个 Client server 共享一个 Client 库，同属一个来源，见[共享数据库方案](CLIENT_SHARED_DATABASE_DESIGN.md)。此前“每套有自己的 Client 库”的结论作废 | 第 2.4 节按来源路由、第 4.3 节跨来源去重不再需要 |
| Q2 | 一个租户能否同时属于多个 Client 来源 | **随 Q1 变更不再适用**：只有一个来源。租户仍是平台经销商（§0.1 事实不变） | 跨来源去重（`users.active_keys.daily`）不再需要 |
| Q3 | 统计数据由 Admin 实时查询还是由 Client 上报后存储 | 日级和小时级指标由 Client 上报聚合值，Admin 存储；实时在线和明细继续实时查询 | 全部实时查询时，多来源工作台需要扇出请求，任一来源不可用就无法给出完整值，也没有跨来源历史 |
| Q4 | Admin 是否存储原始用户行为或用户资料全量 | 不存储。只存聚合指标、案卷（已有）和可选的账号索引 | 存原始数据会改变主计划“B 不保存用户库镜像”的边界，需另行评审隐私与保留期 |

### 0.1 租户与用户身份的来源（2026-11-25 核实）

| 账号来源 | 租户怎么确定 | 用户键 | 代码 |
|---|---|---|---|
| 邮箱注册 | Client 调 Service Admin `POST /api/internal/web-registration`，按本套 Client 配置的注册 APP（`BUSINESS_ADMIN_REGISTRATION_APP_ID`）分配设备与 SK，租户为该 APP 的 `dealer_id` | `(tenant_id, upstream_user_id)`，`upstream_user_id` 是平台设备 ID | `service-admin-server/src/business/internal-registration.ts`，`xinyuzhou-api/src/business/auth/email.ts` `register()` |
| 用 SK 登录或调用 | Client 调网关 `GET /gateway/v1/identity`，按 SK 返回平台的 `tenant_id`、`user_id` | 同上 | `xinyuzhou-api/src/business/auth/identity.ts`、`infrastructure/auth/identity-gateway.ts` |
| 管理员直接创建客户 | 操作者的租户；超级管理员创建时为 `root` | 无上游身份，只有本套 Client 的 `account_id` | `email.ts` `createCustomer()` |

结论：

- 租户来自 AI 资源平台（Service Admin 与网关）的经销商，全局一份，不随 Client 部署划分。
- 同一个平台用户（同一 `tenant_id + upstream_user_id`）用 SK 登录两套 Client，会在两个 Client 库里各有一个 `account_id`。
- 因此跨来源统计用户数时，用户键取 `tenant_id + upstream_user_id`；没有上游身份的本地账号取 `source_id + account_id`。
- 来源的租户校验改为：租户必须是平台中存在的租户，且在该来源的允许范围内；允许范围默认“全部租户”，超级管理员可以收窄。

Q3 与主计划 §1.1、§2 中“B 只查统计，不接收整条用户行为流”的约定部分冲突：本文只让 Admin 保存 Client 已算好的聚合值，不接收行为流。若评审通过，需同步修订主计划对应段落。

## 1. 系统配置检查结论

### 1.1 本次实际执行的检查

| 检查 | 结果 |
|---|---|
| Business 前端通信相关测试（`business-communication`、`client-onboarding`、`communication-list`） | 3 个文件 22 项通过 |
| communication-node `wire.test.mjs`、`dynamic-profile.test.mjs` | 2/2 通过，覆盖双方向真实 mTLS、候选隔离、epoch 防护和磁盘恢复 |
| service-admin-server `tsc --noEmit` | 通过 |
| service-admin-server 通信相关 7 个测试文件 | 不依赖数据库的 4 项通过；依赖临时 PostgreSQL 的 4 项未能运行：本机 `initdb` 报 `shmget` 共享内存不足，属于本机环境问题，不能据此判断代码通过或失败 |

未重跑 `full-stack.test.mjs`。工作区当前有 110 个未提交的改动或新文件，包含 Client 接入相关实现，尚未按规则提交和双端推送。

### 1.2 已经可用的部分

- 单个 Client 的四步接入：服务配置、证书生成或上传、控制节点联机、双方向测试与启用。
- 传输层：跨机 HTTPS＋mTLS，证书指纹固定，节点只转发白名单路径，不跟随重定向，不重试业务写入。
- 配置版本：不可变 revision、10 分钟测试有效期、prepare／activate／正式检查、未知结果核实。

### 1.3 还不能承载真实业务数据流的缺口

| 编号 | 缺口 | 证据 | 影响 |
|---|---|---|---|
| G1 | 通信节点还不在实际数据路径上 | 规格 §6：Admin 通信节点因未配置应用 Bearer 与目标而未启动；`scripts/run-business-admin.sh` 第 173–174 行让 Business 与 Client 直接走回环 HTTP | 页面上的“已启用”目前不代表业务请求经过 mTLS 节点 |
| G2 | 多个 Client 被当作同一服务的副本 | `communication-node/transport.mjs:125` 对已登记的全部 Client 轮询选一个；Business 只有一个 `ADMIN_CLIENT_ORIGIN` | 登记两个独立 Client 后，Dashboard、账号查询和审核决定会随机落到其中一个 |
| G3 | 应用层不知道请求来自哪个 Client | `service-admin-server/src/business/connection-clients.ts:24` 所有 Client 共用凭据引用 `bootstrap-service-v1`；接收节点不向应用传递已验证的对端身份 | Business 无法区分来源；限流、审计和数据权限都只能按“某个 Client” |
| G4 | 案卷事件的租户来自请求体 | `xinyuzhou-api/src/api/cases/archive-listener.ts` 只校验 Bearer 和字段格式，`tenant_id` 直接取自正文 | 一个 Client 可以为不属于它的租户投递案卷 |
| G5 | 案卷不记录来源，决定无法回到原 Client | 案卷表与工单命令没有来源字段，命令发往唯一的 `ADMIN_CLIENT_ORIGIN` | 多来源时，工单决定可能发到错误的 Client |
| G6 | Client → Business 只放行一个路径 | `transport.mjs:45` 只允许 `POST /internal/v1/case-events` | 任何新的数据上报都要先改节点白名单并发布新版本 |
| G7 | 一个 Client 未就绪会阻塞全部 Client 的测试 | 规格 §3.4：测试要求“所有已登记 Client 均具备独立数据及控制证书” | 新增或故障的一个 Client 会让其他 Client 无法发布新配置 |
| G8 | 换证、Bearer 轮换、恢复和紧急吊销没有页面入口 | 规格 §4、§6 | 运维只能走部署通道，已在规格中如实标注 |

G1 是部署前置条件；G2–G6 是本文第 2、3 节要解决的设计问题；G7 在第 2.5 节给出调整建议；G8 保持现状，另行排期。

## 2. A：两个 Server 之间的鉴权与身份

### 2.1 新增概念：Client 来源

| 概念 | 含义 | 由谁保存 |
|---|---|---|
| Client 来源（source） | 一个独立部署的 Client，拥有一个 Client 库；稳定 `source_id`，例如 `client-cn-main` | Service Admin（网络与身份事实） |
| 实例节点（node） | 系统配置中登记的一个 Client 服务器，属于且只属于一个来源 | Service Admin，现有 Client 记录增加 `source_id` |
| 租户允许范围 | 该来源可以上报哪些租户的数据；默认全部，可收窄；一个租户可出现在多个来源 | Business，见第 3 节 |
| 数据接入契约 | 该来源允许向 Business 发送哪些数据、Business 是否存储 | Business，见第 3 节 |

只有一个 Client 时，系统自动建立一个默认来源，现有接入流程不变。同一来源的多个实例继续轮询，这与 `transport.mjs:125` 的当前行为一致。

### 2.2 分层身份

每层只证明一件事，上层不能替代下层，下层也不能替代上层。

| 层 | 证明什么 | 机制 | 现状 |
|---|---|---|---|
| L1 传输身份 | 对端是已登记的某个节点 | mTLS＋证书指纹固定 | 已有 |
| L2 节点到应用的身份传递 | 本次请求来自哪个节点、哪个来源 | 接收节点删除外来的同名头，再写入 `X-Xyuno-Peer-Node`、`X-Xyuno-Peer-Source`；应用内部监听只绑回环 | 新增 |
| L3 来源应用凭据 | 调用进程持有该来源的应用密钥 | 每个来源、每个方向一个 Bearer，至少 32 字节；应用按 L2 的来源查对应密钥并做常量时间比较 | 新增，替代全局共享的 `bootstrap-service-v1` |
| L4 数据契约 | 该来源被允许发送这类数据、涉及的租户在该来源的允许范围内 | Business 查数据接入契约与租户允许范围 | 新增 |
| L5 受托管理员 | B → C 时代表哪位管理员、什么角色和租户 | 现有 `X-Review-Actor`，Client 按资源再校验 | 已有，保持 |
| L6 业务规则 | 轮次、revision、幂等、资源归属 | 各用例原有校验 | 已有，保持 |

L2 与 L3 必须同时满足：头里的来源与 Bearer 对应的来源不一致时返回 401。这样即使某个节点的进程被替换，也不能冒用其他来源的密钥；即使某个来源的密钥泄露，没有对应节点证书也进不来。

来源凭据沿用现有 `GENERATION_SUBMISSION_TOKENS_FILE` 的做法：部署通道写入一个受保护的 JSON 文件，例如 `CLIENT_SOURCE_TOKENS_FILE`，键为 `source_id`，值为密钥。页面只显示凭据引用名、版本和是否就绪，不显示或下载密钥。这与规格“部署包不含应用 Bearer”的约定一致。

### 2.3 两个方向分别校验什么

| 方向 | 接收方依次检查 | 失败结果 |
|---|---|---|
| Client → Business（案卷、指标上报） | ① L1 节点证书 ② L2 来源头存在且来自本机节点 ③ L3 该来源的 Bearer ④ L4 数据类别已开放、正文中每个 `tenant_id` 都是平台租户且在该来源允许范围内 ⑤ 字段与幂等校验 | ①② 断连或 403；③ 401 `unauthorized`；④ 403 `category_not_granted` 或 `tenant_not_allowed`；⑤ 400 或 409 |
| Business → Client（查询、命令） | ① L1 Business 节点证书 ② L3 该来源接收的 Bearer ③ L5 受托管理员格式与角色 ④ L6 资源、租户与业务状态 | 沿用现有错误码与 `X-Current-Revision`、`Retry-After` |

④ 的租户检查修复 G4。被拒绝的案卷留在 Client outbox，显示为阻塞，不丢弃；契约或绑定修正后由原投递流程补送，不换 `event_id`。

### 2.4 Business → Client 的来源路由

修复 G2 与 G5：

1. 同一租户可能在多个来源都有数据，不能由租户推出来源。实时查询类页面（账号、看板、用量等）在页面顶部选择“当前 Client”，请求带上该来源；跨来源的数字只来自 Business 已存储的数据（工作台、登录记录、API 调用记录）。账号详情的链接带 `source_id`。
2. Business 调本机出站节点时带 `X-Xyuno-Target-Source`。出站节点只在该来源的实例中轮询；来源不存在或未准入返回 503，不退回其他来源。
3. 案卷入库时记录 L2 给出的 `source_id`。工单决定、`reconcile` 和 `case-display` 补读都发往该案卷的来源，不按当前租户绑定重新解析，以免租户迁移后命令落到新来源。

### 2.5 配置发布与来源隔离

- 控制快照的 `peers` 增加 `source_id`；节点据此注入 L2 头和执行 2.4 的路由。
- 建议将“测试需要全部已登记 Client 就绪”改为“测试需要本次发布涉及的来源全部就绪”。尚未完成证书的新来源不进入候选版本，也就不阻塞已有来源（修复 G7）。被排除的来源在页面上明确显示“未纳入本次发布”。
- Client → Business 白名单在 `case-events` 之外增加 `POST /internal/v1/ingest/metrics`（第 4 节）。白名单仍是固定列表，不提供页面配置。

### 2.6 凭据轮换

首版沿用维护窗口：在 `CLIENT_SOURCE_TOKENS_FILE` 中为一个来源写入新密钥版本，Business 在窗口内同时接受新旧两个版本，Client 切换后移除旧版本。每次只轮换一个来源，其他来源不受影响。页面只显示每个来源当前接受的凭据版本和最近一次成功使用的版本。

## 3. 数据接入配置（前台 API 配置）

### 3.1 页面位置与权限

在 Business 管理端“系统配置”下，现有“服务间通信”之后新增“数据接入”。只有平台超级管理员能读写；租户管理员和审核员看不到该页面，后端独立校验。

“服务间通信”回答“能不能连上”；“数据接入”回答“连上后允许传什么、存什么”。一个来源在“服务间通信”双方向为 `converged` 之后，才能在“数据接入”启用契约；之前只能编辑草稿。

### 3.2 每个来源的配置项

| 区块 | 字段 | 规则 |
|---|---|---|
| 基本信息 | 来源 ID、名称、实例节点、通信状态 | 来源与节点只读，来自 Service Admin；通信状态显示双方向是否 `converged` |
| 租户允许范围 | “全部租户”或租户列表 | 默认全部；收窄后，范围外租户的上报返回 `tenant_not_allowed`，已存数据不删除 |
| 数据类别 | 每个类别的接入方式（见 3.3） | 必需类别不能关闭；改为“关闭”时提示已有数据如何处理 |
| 保留期 | 存储类别的保留天数 | 默认沿用[统计保留方案](STATISTICS_RETENTION_BACKUP_DESIGN.md)；本期不开启自动删除，只记录配置 |
| 限制 | 每批条数、每分钟请求数 | 有上下限，默认值见第 4.2 节 |
| 状态 | 每个类别最近接收时间、数据水位、近 24 小时接受／重复／过期／拒绝数 | 只读，来自接收日志 |

### 3.3 数据类别与接入方式

每个类别取三种接入方式之一：

- **关闭**：Business 不接收也不查询；上报返回 403 `category_not_granted`。
- **仅查询**：Business 在管理员打开页面时实时向 Client 查询，不落库。现有 Dashboard、账号、用量都属于这种方式。
- **接收并存储**：Client 主动上报，Business 校验后落库，供工作台和跨来源统计使用。

| 类别 | 内容 | 允许的方式 | 默认 | 说明 |
|---|---|---|---|---|
| 案卷事件 | 送审、撤回、执行结果（现有 6 个域） | 接收并存储 | 接收并存储，必需 | 审核流程依赖它；不能在页面关闭，只能整体停用来源 |
| 日级用户指标 | DAU、WAU、MAU、新增注册、有效活跃时长 | 仅查询／接收并存储 | 接收并存储 | 工作台 DAU 使用该类别 |
| 日级业务指标 | 成功对话轮次、活跃作品、功能动作分项、订单与收益汇总 | 关闭／仅查询／接收并存储 | 仅查询 | 按指标逐项开放，指标清单见 4.4 |
| 实时状态 | 在线人数、在途任务 | 关闭／仅查询 | 仅查询 | 每分钟变化，存储价值低；保持 A1 的实时读取 |
| 账号资料与明细 | 账号、资料、作品、对话、账本明细 | 关闭／仅查询 | 仅查询 | 不存储，避免用户库镜像（Q4） |
| 账号索引 | 账号 ID、租户、状态、注册时间、显示名 | 关闭／仅查询／接收并存储 | 关闭 | 只有需要跨来源搜索账号时才开启；不含联系方式、凭据和画像正文 |
| 模型用量与内容量 | 按日、模型、用途的 Token 与请求数 | 仅查询／接收并存储 | 仅查询 | 口径沿用[用户数据与用量设计](USER_DATA_STATISTICS_DESIGN.md)，完整度字段必须随值上报 |

“接收并存储”只存 Client 已经算好的聚合值或最小索引，不存行为原始事件。曝光、点击、播放等浏览器事件仍按主计划先进入 Client，由 Client 聚合后才可能作为指标上报。

### 3.4 契约版本与生效

- 契约整体有 `revision`。保存时带上次读取的 `revision` 做 CAS，冲突要求重新读取。
- 每次保存生成一条不可变的契约版本和审计记录：操作者、时间、变更前后差异。
- 新版本保存后立即作用于 Business 接收端；Client 通过 `GET /internal/v1/data-contract` 读取当前契约，只上报已开放的类别。Client 读取失败时按上次成功读取的契约继续，并照常处理 Business 的 403。
- 从“接收并存储”改为“关闭”或“仅查询”：已存数据保留并标注“已停止接收”，不自动删除；工作台对该类别显示“该来源未开放”。

### 3.5 页面交互

- 列表：来源、绑定租户数、通信状态、契约状态（草稿／生效／停用）、最近接收时间、近 24 小时拒绝数；复用 `ListPage`／`DataTable`。
- 编辑：宽版 `GuardedDialog`，左侧标签和说明、右侧控件的双列布局。数据类别用分段选择（关闭／仅查询／接收并存储），必需类别显示锁定状态和原因。
- 关闭检查遵循统一 Dialog 规范：实际待提交内容有变化时提示“有未保存的修改，关闭后将放弃这些修改。”；保存进行中或结果未确认期间限制关闭。
- 保存成功后显示新版本号；Client 读取到新版本前，状态列显示“等待 Client 读取”。

### 3.6 配置 API

前缀 `/admin/v1/data-access`，所有写入带 `Idempotency-Key`，沿用现有错误结构。

| 方法与路径 | 用途 |
|---|---|
| `GET /sources` | 来源列表，合并 Service Admin 的来源与节点状态及 Business 的契约状态 |
| `GET /sources/:id` | 单来源详情：租户绑定、契约当前版本、各类别接收状态 |
| `POST /sources/:id/tenant-scope` | 设置租户允许范围，带 `revision` |
| `POST /sources/:id/contract` | 保存契约新版本，带 `revision` |
| `POST /sources/:id/suspend`、`/resume` | 整体停用或恢复来源；停用后所有类别返回 403，案卷留在 Client outbox |
| `GET /sources/:id/contract/revisions` | 契约版本与审计 |
| `GET /sources/:id/ingest-log` | 按类别、结果、时间分页查看接收记录 |

Client 使用的内部接口经通信节点访问，不在管理端暴露：

| 方法与路径 | 用途 |
|---|---|
| `GET /internal/v1/data-contract` | 返回本来源（由 L2/L3 确定）的当前契约版本、开放类别、批量与频率限制 |
| `POST /internal/v1/ingest/metrics` | 批量上报指标，见第 4 节 |

`GET /internal/v1/data-contract` 是 Client → Business 方向的第二个白名单路径。

## 4. B：业务数据通信

### 4.1 三种通道

| 通道 | 方向 | 适用 | 可靠性 |
|---|---|---|---|
| 实时查询 | B → C | 仅查询类别：Dashboard 六视图、账号明细、用量明细、实时在线 | 失败即返回错误或带时间的旧快照，不当作零 |
| 案卷投递 | C → B | 案卷事件（已有） | 事务 outbox、确认后才完成；本文只增加来源绑定与租户校验 |
| 指标上报 | C → B | 接收并存储类别 | Client 侧 outbox、按版本覆盖、迟到可更正；新增 |

### 4.2 指标上报协议

请求：`POST /internal/v1/ingest/metrics`。外层格式、批量与频率限制、逐条响应以[接入 API 设计](CLIENT_INGEST_API_DESIGN.md) §3 为准。

每条记录的字段：

| 字段 | 含义与约束 |
|---|---|
| `report_id` | Client 生成的 UUID；同一条记录重试时不变 |
| `metric` | 有限枚举，例如 `users.dau` |
| `metric_version` | 口径版本，整数；改口径时递增，不覆盖旧版本数据 |
| `tenant_id` | 必填；必须是平台租户且在该来源允许范围内。无归属游客不进入按租户的指标 |
| `period` | `{ "grain": "day", "date": "2026-11-24" }`，按 `Asia/Shanghai` 自然日；小时粒度为 `{ "grain": "hour", "start": ISO }` |
| `dimensions` | 可选，键值都来自该指标的枚举，例如注册来源；默认空对象 |
| `value` | 十进制整数字符串；无法测量时为 `null` 并给 `reason` |
| `components` | 可选，比率类指标的分子与分母，例如 `{ "numerator": "40", "denominator": "100" }` |
| `status` | `provisional`（当天未结束或数据未齐）或 `final` |
| `coverage` | `complete`／`partial`／`missing`，以及可选说明 |
| `fact_watermark` | Client 事实截至时间，例如活跃表最后一次写入时间 |
| `computed_at` | Client 计算时间 |
| `revision` | 同一个（来源、指标、口径版本、租户、周期、维度）下单调递增的整数 |

来源不在正文中出现，由 L2/L3 确定，避免冒充。

Business 对每条记录分别返回结果，一条失败不影响同批其他记录：

| 结果 | 条件 | Client 处理 |
|---|---|---|
| `accepted` | 新记录，或 `revision` 大于已存值 | 标记完成 |
| `duplicate` | 同一 `report_id` 且内容相同 | 标记完成 |
| `stale` | `revision` 小于或等于已存值 | 标记完成，不重试 |
| `conflict` | 同一 `report_id` 但内容不同 | 停止重试，进入阻塞，等待人工排查 |
| `rejected` | 类别未开放、租户未绑定、字段不合法 | 进入阻塞并显示原因；契约修正后重新投递原记录 |

同一个键只保留 `revision` 最大的一条作为当前值，旧值写入历史表，便于核对更正过程。`final` 之后仍可以用更大的 `revision` 更正（例如迟到心跳），工作台显示“已更正”和更正时间。

Client 侧沿用案卷 outbox 的处理方式：短事务认领、事务外发 HTTP、另开事务确认；不引入消息总线。指标上报不进入用户请求的事务，失败不影响用户业务。

### 4.3 Business 侧存储与整合

新增表（Business 库）：

| 表 | 主要字段 |
|---|---|
| `client_sources` | `source_id`、名称、状态（启用／停用）、创建与更新时间；节点信息不复制，按需从 Service Admin 读取 |
| `client_source_tenants` | `tenant_id`、`source_id`、`effective_from`、`effective_to`；同一租户的有效区间不重叠 |
| `data_contracts`、`data_contract_revisions` | 当前契约与不可变版本、操作者、差异 |
| `metric_values` | 唯一键（`source_id`、`metric`、`metric_version`、`tenant_id`、`grain`、`period_start`、`dimensions_hash`）；`value`、`components`、`status`、`coverage`、`fact_watermark`、`computed_at`、`revision`、`report_id`、`received_at` |
| `metric_value_history` | 被覆盖的旧值 |
| `ingest_log` | 来源、类别、结果、原因码、条数、时间；不存正文 |
| 现有案卷表 | 增加 `source_id` |

整合规则：

- 次数类指标（注册数、登录次数、对话轮次）跨来源、跨租户直接相加。
- 人数类指标（DAU、WAU、MAU、登录用户数）不能跨来源相加，因为同一平台用户可能在多套 Client 中都活跃。Client 每天上报当日活跃用户键集合（数据流 `users.active_keys.daily`，用户键见 §0.1），Business 按需要的范围去重计数：DAU 取当日集合，WAU、MAU 取 7、30 天集合的并集。集合保留 60 天，满足 MAU 的 30 天窗口。
- 单来源内的 `users.dau` 等人数指标仍由 Client 上报，用于按来源查看和与 Client 库对账；跨来源只用集合去重的结果。
- 跨租户汇总时，同一平台用户只属于一个租户（用户键含租户），租户之间可以相加。
- 比率先汇总分子与分母，再相除；不平均各来源的比率。
- 汇总结果附带完整度：例如“4 个来源中 3 个已上报 final，1 个为 provisional”。缺失来源不当作 0。

### 4.4 首批指标

| 指标 | 定义 | Client 数据来源 | 可加 |
|---|---|---|---|
| `users.dau` | 上海自然日内有正有效活跃时长的登录账号去重数 | `account_activity_days`（`active_ms > 0`） | 是 |
| `users.wau`、`users.mau` | 截至该日、含当天回溯 7／30 个自然日的正活跃账号并集 | 同上 | 单来源内使用；跨来源由集合并集计算 |
| `users.active_keys.daily` | 当日正活跃用户键集合，每个键一条，`status` 为 `provisional` 或 `final` | 同上，关联 `accounts` 的 `tenant_id`、`upstream_user_id` | 不适用，Business 用于去重 |
| `users.new` | 当日注册账号数，可按注册来源分维度 | `accounts` | 是 |
| `users.active_ms` | 当日有效活跃时长合计，单位毫秒 | `account_activity_days` | 是 |
| `conversation.turns_succeeded` | 当日成功产出的逻辑对话轮次 | 任务完成事实 | 是 |
| `works.active` | 当日至少有一轮成功对话的发布作品数 | 同上 | 按作品拥有者租户上报，跨租户可加；跨日不可加 |

DAU 与 WAU、MAU 的判据与[Dashboard 逐指标方案](DASHBOARD_DATA_COLLECTION_DESIGN.md) §3.4 一致，并以 M1 批次的口径校准结果为准，上报的 `metric_version` 与 Dashboard 的口径版本相同。

### 4.5 用户数据

用户资料默认“仅查询”：管理员打开账号详情时，Business 按账号所在租户找到来源，经第 2.4 节路由实时查询，Client 按受托管理员范围返回。

只有开启“账号索引”时，Client 才上报最小索引（账号 ID、租户、状态、注册时间、显示名），用于跨来源搜索和工作台跳转。索引采用与指标相同的 `revision` 覆盖规则，账号注销时上报删除标记，Business 按原注销规则删除索引。联系方式、凭据、画像、对话正文和钱包余额不进入索引。

## 5. 全流程示例：工作台展示 DAU

### 5.1 链路

```mermaid
sequenceDiagram
  participant U as 用户浏览器
  participant C as Client（来源 S，租户 T）
  participant CN as Client 通信节点
  participant BN as Business 通信节点
  participant B as Business
  participant W as 管理员工作台
  U->>C: 每 30 秒 POST /api/v1/account/activity
  C->>C: 去重并写 account_activity_days（上海自然日）
  Note over C: 指标任务：当天每 15 分钟算 provisional；次日 00:10 算前一日 final
  C->>C: 写指标 outbox（users.dau, T, 2026-11-24, revision n）
  C->>CN: 本机 HTTP POST /internal/v1/ingest/metrics（来源 S 的 Bearer）
  CN->>BN: HTTPS + mTLS
  BN->>B: 回环 HTTP，注入 X-Xyuno-Peer-Source: S
  B->>B: 校验 Bearer 属于 S；users 类别已开放；T 在 S 的允许范围内
  B->>B: 按 revision 覆盖 metric_values
  B-->>C: 逐条结果 accepted
  W->>B: GET /admin/v1/product/workbench/business-metrics
  B->>B: 按管理员范围读取 metric_values 并汇总
  B-->>W: DAU 值、完整度、更新时间、7 日序列
```

### 5.2 各环节要点

1. **采集**：沿用现有活跃心跳与服务端去重规则（30 秒心跳、5 分钟空闲窗口、跨标签去重、每日 16 小时上限），不新增浏览器埋点。
2. **计算**：Client 指标任务复用现有 Worker 和 15 分钟刷新节奏。今天的值为 `provisional`；次日 00:10（上海时间）计算前一日 `final`。迟到心跳在保留窗口内更正原日期，`revision` 加 1 后重报。
3. **投递**：outbox 重试使用原 `report_id`；Business 不可用时 Client 积压，恢复后按顺序补送；积压数量与最老未确认时间在 Client 运维视图可见。
4. **接收**：按第 2.3 节顺序校验；任一项失败，该条记录进入 Client 阻塞并在“数据接入”页面的拒绝数中体现。
5. **展示**：工作台新增“业务概览”卡片，放在现有“我的工单统计”之后，只对拥有 Dashboard 读取权限的角色显示。

### 5.3 工作台读取接口

`GET /admin/v1/product/workbench/business-metrics?metrics=users.dau,users.new&days=7`

- 范围：租户管理员只读本租户；超级管理员默认全局，可选 `tenant_id` 或 `source_id`。浏览器传入的范围只能收窄。
- 返回：

```json
{
  "scope": { "kind": "global", "tenant_id": null, "source_id": null },
  "metric_version": { "users.dau": 1 },
  "days": [
    {
      "date": "2026-11-24",
      "users.dau": { "value": "1284", "status": "final", "coverage": "complete",
                     "sources": { "reported": 3, "expected": 3 } }
    },
    {
      "date": "2026-11-25",
      "users.dau": { "value": "702", "status": "provisional", "coverage": "partial",
                     "sources": { "reported": 2, "expected": 3, "missing": ["client-eu"] } }
    }
  ],
  "fact_watermark": "2026-11-25T08:15:00Z",
  "received_at": "2026-11-25T08:16:03Z"
}
```

- 跨来源 DAU 由 `users.active_keys.daily` 去重计数，同一平台用户在两套 Client 中都活跃只算一次。若某个来源当天的集合尚未上报，结果标为部分完整。

### 5.4 卡片展示状态

| 状态 | 显示 |
|---|---|
| 今天、部分来源未报 | 主数字为已报来源之和，下方显示“暂计 · 3 个来源中 2 个已上报 · 08:16 更新”，可展开看缺失来源 |
| 昨天、全部 final | 主数字，与前一日比较的变化 |
| 某来源的用户指标类别未开放 | 不计入，提示“1 个来源未开放用户指标” |
| 无任何上报 | “暂无数据”，不显示 0 |
| 最近一次接收超过 30 分钟 | 显示更新时间并标“数据可能已过期” |
| 口径版本变化的日期 | 序列在该日断开并标注口径变化，不与旧版本连线 |

点击卡片跳转现有“数据看板 → 用户”视图并带上相同范围。看板仍走实时查询；看板与工作台的数字差异只能来自更新时间不同，两者使用同一口径版本。

## 6. 失败与边界情况

| 场景 | 处理 |
|---|---|
| Client 来源不可用 | 工作台显示该来源缺失与最后接收时间；看板对该来源的实时查询返回明确错误 |
| Business 不可用 | Client outbox 积压，不影响用户业务；恢复后补送，`revision` 规则防止旧值覆盖新值 |
| 契约关闭某类别后又打开 | 关闭期间的记录在 Client 阻塞；重新打开后原记录补送，不重新计算 |
| 收窄来源的租户允许范围 | 范围外租户的新上报被拒并在 Client 阻塞；已存数据保留；案卷命令仍按案卷原来源路由 |
| 来源停用 | 所有上报返回 403；已存数据保留；案卷工单的决定仍需发往原来源，原来源不可用时工单保持待核实 |
| 节点证书或 Bearer 不匹配 | 401／403，并在“数据接入”拒绝数和“服务间通信”诊断中分别显示 |
| Client 时钟偏差 | `period` 由 Client 按其业务库时间确定，Business 记录 `received_at`；`computed_at` 与 `received_at` 相差超过 10 分钟时在接收日志中标记 |
| 同一 `report_id` 内容不同 | `conflict`，不覆盖，Client 停止重试并告警到运维视图 |

## 7. 实施批次

每批一个功能、一个 commit，按规则双端推送到 `mark`。

| 批次 | 内容 | 依赖 | 验收 |
|---|---|---|---|
| D0 评审 | Q1、Q2 已确认；修订主计划相关段落 | 无 | 评审记录 |
| D1 节点上线 | 本地与目标环境让业务请求经过通信节点（G1）；`ADMIN_CLIENT_ORIGIN`、`CASE_ARCHIVE_BUSINESS_ORIGIN` 指向本机节点 | 现有接入 | 抓包确认跨机流量为 TLS；停节点后业务请求失败而不是绕过 |
| D2 来源与身份 | Service Admin 节点增加 `source_id`；控制快照带来源；节点注入 L2 头、按来源路由；Business 按来源校验 Bearer；案卷记录来源，命令按案卷来源发送；测试只要求涉及来源就绪 | D1 | 两来源隔离测试：A 的密钥加 B 的头被拒；A 为 B 的租户投递案卷被拒；工单决定发往原来源；新增未就绪来源不阻塞已有来源发布 |
| D3 数据接入配置 | Business 表、`/admin/v1/data-access` API、`data-contract` 内部接口、页面 | D2 | CAS 冲突、幂等重放、非超级管理员 403、Dialog 全部关闭路径、必需类别不能关闭 |
| D4 指标上报 | Client 指标任务与 outbox、`ingest/metrics` 接收、节点白名单、首批 4.4 指标 | D3，Dashboard M1 口径 | 同 `report_id` 重送一次生效；旧 `revision` 不覆盖；迟到更正；类别关闭时阻塞而不丢失；Client 结果与 Client 库直接计算一致 |
| D5 工作台卡片 | `workbench/business-metrics` 接口与卡片 | D4 | 两来源、两租户、跨日、部分来源缺失、口径版本变化、租户管理员越权查询 |
| D6 多来源实时查询 | 看板、账号、用量按来源路由；超级管理员全局视图逐来源请求并标出失败来源 | D2 | 一个来源超时时其他来源照常显示，结果不把失败来源计为 0 |
| D7 扩展类别 | 日级业务指标、账号索引、模型用量存储 | D4 | 按类别逐项验收 |

只有一个 Client 时，D2–D5 仍然适用；D6 可以后置。

## 8. 待用户决定的事项

1. Q1、Q2 已确认（§0、§0.1）；Q3、Q4 按建议执行。
2. 工作台“业务概览”卡片对哪些角色可见；建议与 Dashboard 读取权限一致。
3. 首批上报指标是否就是 4.4 的六项。
4. 指标的保留期，以及是否需要账号索引。
5. 本文是否作为主计划的补充；通过后在主计划 §9 关联本文，并修订 §1.1、§2 中关于 B 不存统计的描述。
