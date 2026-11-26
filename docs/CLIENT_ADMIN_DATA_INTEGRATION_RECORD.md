# Client 与 Admin 数据对接：工作记录与现状

日期：2026-11-25。本文记录本次工作的决定、实现、验证和未决事项，是各设计文档之上的总览。需要字段和接口细节时看文末列出的专项文档。代码和文档都还没有提交。

## 1. 现状一览

| 方面 | 状态 |
|---|---|
| Client 接入配置（添加 Client 服务、证书、测试与启用） | 已有，逻辑没有变化 |
| 通信节点进入业务路径 | 节点能力已完成并测试；本地开发脚本仍是两端直连，没有经过节点 |
| 多台 Client 服务器共享一个数据库（高可用） | 按此前提调整完成；Client 侧多实例的前置条件未验证 |
| 用户摘要与统计接收、存储、本地列表 | Admin 侧已实现；Client 侧还没有发送；本轮的改动没有运行测试 |
| 用户完整数据后台同步、本地读取 | Admin 侧已实现并测试；Client 专用接口未做，暂用现有账号详情接口 |
| 工单轮流分配 | 已实现并测试 |
| 客服工单自动建单 | 代码里已经有，无需改动 |
| 登录记录、API 调用记录、日指标、工作台卡片 | 只有设计，没有实现 |
| 与另一会话设计的差异 | 已按你的确认对齐，见第 7 节 |

## 2. 决定的演变

| 阶段 | 用户的决定或确认 |
|---|---|
| 范围 | 检查系统配置；梳理 Client 与 Admin 之间的鉴权、业务数据通信；给出完整设计 |
| 登录示例 | 登录成功与会话同事务记录；不采集 IP（都在内网）；记录保留 60 天；账号状态导致的登录拒绝要逐条记录；用 SK 直接调用 API 的请求由 Admin 接收并存储 |
| 工单分配 | 多名审核员时按顺序轮流分配，不设上限；不做暂停接单、停用退回、优先级、超时；Business 可以新增后台任务；客服工单提交即建单 |
| 多 Client | 先确认为"每套 Client 一个独立数据库"，据此做了按节点路由 |
| 租户 | 核实：租户是 AI 资源平台的经销商，全局唯一，不属于某一套 Client |
| 变更一 | 只有一个 Client 数据库，多台 Client 服务器共享它，用于高可用。按节点路由的实现全部撤销 |
| 变更二 | 用户登录鉴权在 Client 完成，Admin 拿到用户摘要；用户字段不强制要求（原话："不做强制要求，必填，左右字段都可以为空"，含义见第 7 节第 1 条） |
| 变更三 | 每新建一个用户，Client 就 POST 一次给 Admin；Admin 本地搜索；深度搜索预留 |
| 变更四 | 用户数据本地读取；后台用 Client 的单用户全部数据接口同步；每次查看都不主动访问 Client |

## 3. 已实现的内容

### 3.1 通信节点（`xyuno-backend/services/communication-node/transport.mjs`）

- 接收节点删除请求自带的 `X-Xyuno-Peer-Node`，按已验证的加密连接写入发送方节点 ID，只用于审计。
- Client → Business 方向的白名单增加 `POST /internal/v1/ingest/entities`，其余内部路径仍然关闭。
- 多台 Client 之间恢复轮询，任意一台都能处理。中间做过的"必须指定目标节点"已撤销。

### 3.2 工单轮流分配

- 流程草稿新增 `assignment`（`round_robin` 或 `claim`），新建的多审核员流程默认轮流分配；已发布的旧版本仍是候选人领取，只有一名审核员的流程不变。
- 候选人按 ID 排序围成一圈，每个流程记一个游标；流程改版后从原位置继续，转派不影响顺序。
- 在建单触发器里完成分配，同租户并发进入时不会重复分配；发布流程时，等待配置的工单按提交时间轮流分配。
- 迁移 `0007-round-robin-assignment.sql`。管理端流程编辑器增加分配方式，发布确认和摘要显示分配方式，工单时间线显示"系统轮流分配给某某"，演示数据同步。

### 3.3 用户摘要接收（Client → Admin）

接口：`POST /internal/v1/ingest/entities`，经通信节点，使用案卷内部监听的现有凭据；`?dry_run=1` 只校验不入库。

- 请求 `{ "items": [...] }`，每批 1 至 500 条，正文不超过 1 MiB。
- `account.summary`：必填 `entity_id`（账号 ID）和 `data` 里的 `tenant_id`、`status`、`created_at`（注册时间），每次发送都要带；删除账号（`deleted: true`）时只需要账号 ID。
- 可选字段：`upstream_user_id`、`display_name`、`registration_source`、`xiaohongshu_id`、`is_beta`、`suspension_reason`、`account_revision`、`email`、`phone`、`last_login_at`。其他字段被拒绝，不接收头像和简介。
- `account.stats`：必填 `entity_id` 和 `revision`；`data` 里 `online_ms`、`last_active_at`、`used_data_bytes` 都可选，`null` 表示未知，不当作 0。按自己的版本覆盖，统计先到时会建一行只有账号 ID 的记录，不触发后台同步。
- 合并规则：出现的可选字段覆盖旧值（`null` 清空），没出现的保持不变；必填字段不能为空。
- 版本：`revision` 可选；相同版本为重复，更旧的忽略，没有版本号则直接应用。`deleted: true` 清空该账号的摘要和完整数据，之后只有更新的版本才能让它复活。
- 响应逐条返回 `accepted`／`duplicate`／`stale`／`rejected`（带原因和字段名），一条出错不影响同批其他条。

### 3.4 本地读取与后台同步

- **读取：** Business 本地提供与原来一致的 `GET /admin/v1/product/accounts`（列表：状态、内测、注册来源、缺小红书号、关键词筛选，七种排序，空值始终在最后，页码或游标分页，总数，在线人数）、`/accounts/export`（上限 10 万条）和 `/accounts/:id`（本地完整数据）；另有 `GET /admin/v1/product/user-summaries`（同样的筛选、排序、分页，字段用摘要命名）及其 `/export`、`/:id`。超级管理员看全部，租户管理员只看自己租户，没有租户的用户只有超级管理员能看。`mode=deep` 预留，现在返回 422。账号的写操作（编辑、停用、重置 SK、创建、批量停用）仍然转发 Client。
- **同步：** Business 里每 5 秒一轮，一轮最多读 20 个账号、3 个并发，以 `system:user-sync` 身份调用 Client。
- **触发：** 摘要被接受；运营对单个账号的写操作成功（立即读取一次该账号，让随后的页面加载就是新数据）；批量停用中成功的账号逐个标记待同步；本地副本超过 24 小时没更新。摘要触发的读取同一账号 30 秒内最多一次。
- **失败处理：** 退避从 30 秒起翻倍、最长 1 小时；Client 不可达时本轮剩余账号不再读；账号不存在不重试并保留上次数据；读取期间又来的新请求保持待同步。
- **补全：** 同步成功后，只用完整数据补全摘要里为空的字段，不覆盖 Client 推送来的值。
- 迁移 `0008-client-accounts.sql`、`0009-client-account-data.sql`、`0010-drop-case-client-nodes.sql`（删除不再使用的表）、`0011-client-account-fields.sql`（列表字段与统计列），表 `business_archive.client_accounts`。

主要代码：`src/shared/ingest.ts`、`src/business/ingest/`（`user-summaries.ts`、`user-sync.ts`）、`src/data/ingest/user-summaries.ts`、`src/api/ingest/`（`user-summaries.ts`、`user-data-reader.ts`），在 `src/runtime/business-admin.ts` 挂载。

### 3.5 管理端

- "账号"页只有**客户**和**管理员**两个标签，没有"实时账号"。客户列表、导出、详情抽屉原样使用，只是数据来自本地接口，停用、编辑、创建、批量停用等操作也原样可用。
- 带 `record` 参数的旧链接（例如统计页跳转）打开客户列表中的该账号。
- 详情里的 SK、积分、数据统计面板在打开时仍然读取 Client，因为它们不在本地副本里。
- 这一轮没有改动前端业务代码；之前加的本地列表页和演示数据已经删除。

## 4. 给 Client 团队的对接要求

1. **发送用户摘要**：新用户创建后、登录、资料或状态变化、账号注销时，向 Admin 内部监听 POST，格式见 3.3。投递应放在 worker 或有唯一发送者的位置，避免多台服务器乱序确认。
2. **提供单用户全部数据接口**：目前 Admin 调用现有的 `GET /admin/v1/product/accounts/:id`（经内部路径 `/internal/v1/business-admin/product/accounts/{id}`），以超级管理员委托身份 `system:user-sync` 访问。要求：返回的 `id` 必须和请求一致，否则 Admin 拒绝；账号不存在返回 404。专用接口做好后，Admin 只需改 `api/ingest/user-data-reader.ts` 里的 `userDataPath`。
3. **多实例前置条件**：后端约定要求多实例上线前，完成会话吊销、任务取消通知、后台任务归属和连接数预算的设计和验证。其中会话撤销在多台服务器之间是否即时生效，尚未验证。
4. **后台任务唯一**：在线人数采样、看板刷新、日指标要放在 worker 角色里，同一个库只启动一个 worker。
5. **计数要带节点 ID**：各服务器内存里的分钟计数、请求缓冲，上报时必须带节点 ID，由 Admin 相加，不能按版本覆盖。
6. **查询审核结果（可选，2026-11-25 新增）**：审核决定仍由 Admin 通过工单命令推送给 Client，流程不变。Client 需要主动核对时（例如推送超时），可以经通信节点调用 `GET /internal/v1/case-results/{domain}/{case_id}`，可选 `?attempt_id=` 指定轮次，不带时返回最新一轮。鉴权与案卷事件相同。
   - `domain`：`review`、`creator`、`report`、`support`、`credit_grant`。
   - 返回 `data`：`domain`、`case_id`、`attempt_id`、`case_status`、`submitted_at`、`work_order`（尚未建单时为 `null`；否则含 `id`、`state`、`conclusion`、`action`、`reason`、`decided_at`）、`result_confirmed`。
   - 只有 `result_confirmed=true`（工单已完成且有结论）才代表结果已在 Client 生效；`unknown`、`failed`、`executing` 时即使有结论也不能当作最终结果展示。
   - 不返回审核人身份。案卷不存在 404 `case_not_found`，类型无效 400 `invalid_domain`。通信节点只放行该路径的 GET。
7. **读取同步设置（2026-11-26 新增，Admin 侧已实现）**：Client worker 启动时和之后每 60 秒调用 `GET /internal/v1/ingest/settings`，鉴权与案卷事件相同，返回 `{ revision, stats_interval_minutes, batch_items }`。读取失败沿用上次成功的值，从未成功时用默认 15 分钟。运营在 Business 管理端“系统配置 → 数据接入”修改间隔（仅超级管理员，1–1440 分钟，带 revision 防并发覆盖，每次修改记入 `ingest_settings_revisions`），对应管理接口 `GET`／`PATCH /admin/v1/product/data-access/settings`。迁移 `0013-ingest-settings.sql`。
8. **上报指标与水位（2026-11-26 新增，Admin 侧已实现）**：`POST /internal/v1/ingest/metrics` 与 `POST /internal/v1/ingest/checkpoints`，格式见[数据存储及 API 规格](CLIENT_ADMIN_DATA_API_SPEC.md) §4.3、§4.4，每批 1–500 条，逐条返回 `accepted`／`duplicate`／`stale`／`rejected`，`?dry_run=1` 只校验。
   - 只接收登记过的指标类型和键（`shared/ingest-metrics.ts`）：`users.daily`（日粒度，键 `dau`、`wau`、`mau`、`active_90d`、`new`、`login_users`、`logins`）、`accounts.online`（分钟粒度，键 `online`）。其他类型或键按 `unknown_metric` 拒绝。
   - 合并方式：从共享库计算的指标（`users.daily`）由 worker 上报一次，按 `revision` 覆盖，不跨节点相加；各服务器内存里的计数（`accounts.online`）每台服务器上报自己的份额，Admin 按节点分别保存、读取时相加，其中任一份为 `null` 时合计为未知。节点 ID 取自通信节点写入的 `x-xyuno-peer-node`，请求体里不能指定；本地直连时记为 `local`。
   - 保留：日粒度 60 天，分钟粒度 7 天，Business 每小时清理一次。
   - 水位只前进，旧的上报不会回退 `acked_through_seq`。“系统配置 → 数据接入”页显示各数据流状态：正常、滞后（积压超过 5 分钟）、阻塞（有阻塞记录）、无响应（3 分钟未上报），管理接口 `GET /admin/v1/product/data-access/status`（仅超级管理员）。
   - 迁移 `0014-ingest-metrics.sql`（`metric_values`、`ingest_checkpoints`）。通信节点只放行这两个路径的 POST。

## 5. 部署与启用

1. 升级通信节点到新版本，否则摘要被节点拒绝。
2. 执行 Business 迁移，会应用到 `0009`。
3. Business 配置 Client 地址（`ADMIN_CLIENT_ORIGIN`）指向本机出站节点，后台同步才会运行。
4. Client 配置 `CASE_ARCHIVE_BUSINESS_ORIGIN` 指向本机出站节点，并使用与 Business 一致的凭据。
5. "服务间通信"里两个方向的状态都为"已启用"。

本地开发脚本 `scripts/run-business-admin.sh` 仍是直连，需要经过节点时要单独配置。

## 6. 验证结果

| 范围 | 结果 |
|---|---|
| 用户摘要与同步（`tests/split/user-summaries.test.ts`） | 13 项通过：合并、重复与旧版本、逐条拒绝、dry run、删除与复活、租户范围、特殊字符匹配、翻页、12 个并发取最高版本、HTTP 鉴权、同步去抖、读取期间新请求、失败退避、账号不存在、过期重排队、并行认领不重叠、Client 读取层 |
| 轮流分配（`workflow-round-robin.test.ts`） | 3 项通过，含 30 张并发各 10 张 |
| 通信节点 | `wire.test.mjs`、`dynamic-profile.test.mjs` 2 项通过 |
| 真实加密链路全流程（`full-stack.test.mjs`） | 通过，但最近一次是在新增白名单路径之前运行的，之后没有重跑 |
| 前端 | 上一轮 217 项通过；本轮只做了类型检查，没有重跑测试 |
| 后端完整回归 | 与改动前一致：原有的 4 个失败（`case-archive`、`case-command-recovery`、`case-extra-endpoints`、`website-sk-lifecycle`）和 3 个需要先装发布包的用例不变 |

**本轮（对齐规格第 2 版）的改动只做了类型检查，没有运行任何测试。** 后端 `tests/split/user-summaries.test.ts` 已按新行为改写并新增了必填项、统计、列表筛选排序分页导出的用例，但没有运行过；前端删除了本地列表页和它的测试，把账号页恢复为原来的客户列表。没有对真实 Client 联调，也没有执行生产部署。

## 7. 与另一会话规格的对齐（2026-11-25 第二轮）

你的确认：

1. 用户摘要要做必填项校验，其他字段可以为空。
2. 用户在 Client 注册后，Client 把摘要 POST 给 Admin，Admin 存一部分，之后由后台任务轮询补全。
3. 不需要"实时账号"。

另一会话的规格 [数据存储及 API 规格](CLIENT_ADMIN_DATA_API_SPEC.md)（第 2 版）以我的实现为基线，方向一致。差异和处理：

| 项 | 规格第 2 版 | 本轮处理 |
|---|---|---|
| 必填字段 | K1 写的是只有账号 ID 必填 | 按你的确认改为：账号 ID、租户、状态、注册时间必填，删除账号时只需要账号 ID；规格 K1 已过时 |
| 摘要字段 | 增加小红书号、内测、停用原因、账号版本、邮箱、手机号 | 已加入，邮箱和手机号为可选 |
| 统计 | `account.stats` 单独的实体，按自己的版本覆盖，不触发后台同步 | 接收端已实现；Client 侧还没推送 |
| 账号列表 | 扩展 `user-summaries`，前端重写表格 | 另一种做法：Business 本地提供与原来完全一致的 `GET /accounts`、`/accounts/export`、`/accounts/:id`，现有账号页的筛选、排序、页码、导出、停用、编辑、创建、批量停用原样可用，不重写前端；`user-summaries` 接口也同步扩展 |
| 实时账号页签 | 去掉 | 已去掉，前端只剩"客户"和"管理员" |
| 迁移 | 0010 删除 `case_client_nodes`，0011 增加列 | 已做 |
| 运营命令后同步 | 标记待同步，批量停用补充 | 单个账号命令成功后立即读取一次该账号，批量停用逐项标记待同步 |

补全规则也按规格调整：后台同步只填摘要里为空的列，不覆盖 Client 推送来的值。

## 8. 未完成

- Client 侧发送摘要、专用的单用户接口。
- 规格 S3、S7：同步间隔设置（`ingest_settings`、`GET /internal/v1/ingest/settings`、数据接入配置页）、水位上报、`ingest/metrics`、`metric_values`、工作台卡片。节点白名单也还没加这三个路径。
- 登录事件、登录拒绝、登出、会话撤销、API 请求记录、60 天分区清理。
- Client 侧（规格 S6）：摘要和统计的推送、标脏调用点、worker 投递。
- 一次性导入历史用户：现在已有账号要等有新的摘要或写操作才会同步。
- 深度搜索（`mode=deep`）。
- 账号详情里的 SK、积分、数据统计面板仍然在打开时读取 Client，因为它们是操作和用量数据，不在本地副本里。
- Client 多实例的前置条件验证。

## 9. 文档与提交状态

- `.gitignore` 里 `**/docs/` 忽略了整个文档目录，所以这些设计文档不会随提交推送到 GitHub 或 GitLab。如果需要版本管理，要调整忽略规则或另行处理。
- 工作区有 145 个未提交文件，混有此前就存在的 Client 接入等改动。按"一个功能一个提交"提交前，需要先决定如何拆分。

## 10. 文档地图

| 文档 | 状态 |
|---|---|
| [Client 数据接入设计](CLIENT_DATA_ACCESS_DESIGN.md)、[接入 API 设计](CLIENT_INGEST_API_DESIGN.md) | 来源、按 Client 路由、租户允许范围、跨来源去重等部分已不适用；登录与 API 调用数据流的设计仍可参考 |
| [一期架构](CLIENT_ADMIN_PHASE1_ARCHITECTURE.md) | §13 是共享数据库后的现状，§12.1 已撤销；其中迁移编号需按本文第 3 节更正 |
| [工单分配设计](WORK_ORDER_ASSIGNMENT_DESIGN.md) | 有效；迁移编号按本文更正为 0007 |
| [共享数据库方案](CLIENT_SHARED_DATABASE_DESIGN.md)、[数据存储及 API 规格](CLIENT_ADMIN_DATA_API_SPEC.md) | 另一会话所写，与本文第 7 节有差异，待决定 |
| [上报 SDK 方案](CLIENT_REPORTING_SDK_DESIGN.md) | 已被共享数据库方案替代 |
| [通信配置规格](SERVICE_COMMUNICATION_CONFIGURATION_SPEC.md)、[架构](SERVICE_COMMUNICATION_CONFIGURATION_ARCHITECTURE.md) | 接入流程不变，仍然有效 |
