# xyuno 与 remake v1 功能差异盘点

核验日期为 2026-11-30。本次依据两个本地工作区的当前源码、v1 Docker 发行配置和既有验收记录整理，覆盖业务管理、普通用户端、服务资源管理、网关及计费。

业务管理的旧 18 个运营入口已有对应实现，本次按旧入口映射的静态核查未发现这 18 个入口整模块漏迁；不据此判断所有新增路由或子能力齐平。整体产品的主要差距集中在普通用户端，以及当前 v1 Docker 尚未装配的资源控制面。用户聊天、消息等页面缺失，登录、创作和发现页面仍使用本机演示数据。资源管理、模型管理已有重写代码，当前发行配置尚未启用完整能力。真实用户身份、推理执行和部分 SDK 协议继续依赖外部旧网关。

## 2026-11-30 用户确认的新版职责范围

本节作为下文历史差异表和修复矩阵的范围修订依据。先前将旧控制面的全量功能视为新版补齐目标，范围过宽。后续实施按本节重新判断必要功能。

- License/SN 在新版只承担下发与数据统计。具体用户使用、配置、同步等旧控制行为不再列为新版必补项。下发与统计本身的端到端完成程度需按此范围另行核验，原目录读取审查不足以证明它们已完成。
- APP/SK 属于旧平台围绕 Lingxin 的应用映射和访问授权。其完整管理能力原在服务管理端。Business Admin 的运营能力应按作品审核、账号、创作者、客服、商品、账务和工单等实际业务逐项核验。此前旧 18 个入口映射已有实现的结论只覆盖入口与已核实流程。
- 草稿及相关处理统一交给 Client Server，Business Admin 不承担这部分设计。截图中的草稿原指上游 APP 配置草稿，需与用户作品草稿区别说明；后续按用户确定的服务职责处理。
- 音色目录、上传、注册、试听、删除及绑定核实整组排除出本轮新版目标。
- 本文此前“审计”指服务控制台汇总的管理员资源操作记录，来源包括授权/SK 操作、同步任务、音色任务和上游执行日志。它与业务侧作品审核、工单处理记录分属不同流程。该旧聚合页是否继续保留，应按新版保留的下发、统计和配置动作确定。
- 供应商与模型查询、创建、修改已有页面和业务接口。当前 v1 Docker 仍缺 technical 装配及 Client 数据库、服务密钥接入，整体运行可用性尚未满足。现有实现可复用。

本次仅修订需求与结论。旧功能差异和修复矩阵保留为追溯资料，其中超出上述职责范围的条目不自动形成开发任务。

## 三个比较轴

本文主要回答“旧 xyuno 全产品迁入 remake v1 后还差哪些能力”，不直接回答“当前 v0 管理目标与 v1 管理目标差多少”。继续适配时需分开判断：

| 比较轴 | 用途 | 不应混入的结论 |
| --- | --- | --- |
| 旧 xyuno 全产品 → remake v1 源码 | 核对页面、协议及业务实现是否迁入 | 源码存在不代表当前发行已装配或真实上游已验收 |
| remake v1 源码 → 当前本地 v1 Docker | 核对装配、依赖和运行链 | 未装配不能直接写成源码缺失 |
| 同一 Business Admin 的 v0 ↔ v1 管理目标 | 核对共享页面、旧 API / DTO 适配和版本能力 | 普通用户端暂停、两版共用的外部依赖问题不是 v0 新增功能欠债 |

v0 的目标是复用 remake 页面与业务能力，旧数据由旧权威服务与独立 v0 扩展库承接，不能通过调用 v1 数据冒充齐平。[v0 共享功能与当前实施](V0_REMAKE_SHARED_FEATURES_20261130.md)记录本轮实际完成范围；下文的旧 18 个运营入口是旧业务迁移清单，不是当前两目标的完整路由分母，也不等于 18 个模块所有子能力已等价。

## 对照范围与证据边界

| 对象 | 本次采用的范围 |
| --- | --- |
| 旧 xyuno | 相邻工作区 `../../xyuno/` 的当前源码，主要包含 `webapp2/`、`services/xinyuzhou-api/`、`apps/gateway/` 和 `apps/webui/` |
| remake v1 源码 | 本仓库的两个管理端、`xyuno-client/` 及 `xyuno-backend/` |
| remake v1 发行配置 | `deploy/versions/compose.v1.yaml`、运行入口与 Nginx 配置，对应本地 v1 管理入口和 Client API |
| v1 的含义 | 新业务目标 `v1 · remake`，使用 `/admin/v1/`；同一管理前端的 v0 目标访问旧业务 |
| 核验方式 | 原盘点为只读源码对照与既有记录；后续管理目标审计新增本地 GET 检查，单列于下文。继续实施的写操作 / 浏览器证据另见共享功能记录，不扩大为真实外部上游验收 |

文档反映核验日的本地工作区状态，其中包含已有未提交改动。现有结论按已发现的差异列出，完整功能等价性仍需逐流程验收。旧仓链接要求 `xyuno` 与 `xyuno-remake` 位于同一父目录。目标选择和发行范围可查对应实现与记录。[管理目标定义](../xyuno-business-admin/src/live/target.ts) · [Docker 双版本验收](DOCKER_V0_V1_LOCAL_ACCEPTANCE_20261129.md)

## 业务管理后台

以下 18 个入口已有对应页面与接口实现。既有验收覆盖真实隔离数据库和部分浏览器流程，各模块的完整失败分支与目标环境验收范围需继续按原记录核对。[业务管理功能对照](../xyuno-business-admin/docs/FUNCTIONAL_PARITY.md)

| 业务范围 | 已有对应入口 |
| --- | --- |
| 工作概览 | 工作台、数据看板 |
| 内容与审核 | 作品审核、已发布作品、创作者、举报处理 |
| 用户与服务 | 内测账号、客服工单 |
| 商品与推广 | 商品与会员、推广活动、参与审核 |
| 收益与账务 | 收益结算、沙箱提现、模型计价、账单查询 |
| 邀请与兑换 | 邀请规则、内测邀请码、兑换码 |

本次确认的界面操作差异是审核快捷键。旧审核页可用 `A` 聚焦通过按钮、用 `R` 聚焦驳回意见，当前 v1 审核列表保留 `J/K` 切换记录，审核决定通过工单流程执行。[旧审核组件](../../xyuno/webapp2/src/components/admin/AdminReviewWorkspace.vue) · [当前审核列表](../xyuno-business-admin/src/live/pages.tsx)

11 月 24 日审计记录中的看板 3 天／15 天、自定义 92 天边界、模型计价超级管理员权限、账号列表与 CSV 投影、热门卡片数据和工单租户筛选，当前源码已补齐。工作台趋势接口也已有实现。后续盘点应以当前源码为准。[看板业务实现](../xyuno-backend/services/xinyuzhou-api/src/business/product/dashboard.ts) · [运营权限](../xyuno-backend/services/xinyuzhou-api/src/business/product/operations-admin.ts) · [账号数据查询](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-accounts.ts) · [工单接口](../xyuno-backend/services/xinyuzhou-api/src/api/cases/workflows.ts)

客服管理端当前支持文字回复和查看用户附件。管理员发送附件仍待实现，旧管理页同样只提供文字回复及附件查看，该项属于后续功能扩展。[当前客服会话](../xyuno-business-admin/src/live/ticket-conversation.tsx) · [旧运营管理页](../../xyuno/webapp2/src/views/ProductAdmin.vue)

## v0 与 v1 管理目标的独立核验

2026-11-30 继续适配时另以当前 Business Admin 路由核对：**29 个规范功能入口 = 27 个菜单入口 + `system-info`、`messages` 两个非菜单入口**。`/` 与 `overview` 算同一入口；`prices`、`model-usage`、`business-capabilities` 是别名，不重复计数；`sign-out` 是认证动作，另计。受限身份不会看到全部入口。这个分母用于描述页面 / 路由适配，不能换算成功能完成百分比。

本轮继续实施并验证 accounts、workload、messages 后，29 个入口按页面复用分类为 **15 个共享组件入口、6 个旧适配页、1 个 CDK 占位、7 个未接入口**。账号仍有管理员生命周期等子能力缺口，工单来源仍有限制；这不是功能完成率。

v0 的完整分类及本轮继续实施见 [共享功能矩阵](V0_REMAKE_SHARED_FEATURES_20261130.md#29-个管理功能入口的差距口径)。工单来源另有独立分母：v1 引擎定义 6 类来源，v0 当前接入 creator / report 两类，其余 publication / generation / support / credit_grant 四类尚未接入；这不是“完成了 2/6 的全系统功能”。

本轮使用当前本地管理身份追加真实 GET 核验，没有输出凭据或业务数据，也没有据 GET 200 声称写流程通过：

| v1 当前 Docker 请求 | 实测结果 | 结论范围 |
| --- | --- | --- |
| `/admin/v1/product/work-orders/workbench`、`work-orders/workload` | 200 | 工单 / 工作量查询接口可读 |
| `/admin/v1/product/prompts` | 200 | 提示词读取入口可用，不代表所有版本 / 分发写链验收 |
| `/admin/v1/product/data-access/settings`、`data-access/status`、`data-statistics/overview` | 200 | 配置 / 状态 / 统计读取可用 |
| `/admin/v1/product/model-usage/summary`、`invite-policy/records`、`overview` | 200 | 对应读取可用 |
| `/admin/v1/product/registration-invites` | 422 `registration_invites_disabled` | 源码存在，当前 Docker 缺注册 APP 配置，不能称邀请码发行可用 |
| `/platform-api/bootstrap` | 200 | 基础平台装配可用 |
| `/platform-api/licenses`、`apps`、`audit` | 503 | 当前资源服务未完整装配 |
| `/control-api/providers`、`models` | 404 `not_found` | 当前 technical 能力未装配 |
| `/api/service-connections/capabilities` | 403 | 本次身份 / 当前目标未获该请求能力，不据此判源码不存在 |

以上是此轮新增只读运行证据；用户端、资源及网关章节原有源码核查继续有效。普通用户端暂停不是 v0 管理适配新增欠债；v1 发行未装配的资源能力也不能简单算成“v0 比 v1 少”。真实推理账本仍是待验证归属，不据静态差异断言已经错扣费。

## 普通用户端

`xyuno-client/` 当前是暂停实施的 React 演示工程，页面数据保存在浏览器本地。历史迁入的 Vue 代码留在 `legacy/`。v1 Docker 发行包含两个管理端与 Client API，终端用户页面仍需接入和发行。[用户端说明](../xyuno-client/README.md) · [用户端计划](CLIENT_MIGRATION_PLAN.md) · [v1 发行入口](DOCKER_V0_V1_LOCAL_ACCEPTANCE_20261129.md)

| 旧功能 | 当前 remake v1 差距 | 证据 |
| --- | --- | --- |
| 角色对话、重新回复、回溯、会话记忆、会话设置、音色选择 | 新用户端没有对应页面；后端已有部分会话能力 | [旧能力清单](../../xyuno/webapp2/src/v1023.ts) · [新用户端路由](../xyuno-client/src/main.tsx) |
| 消息列表、会话置顶与删除、点赞收藏通知、系统通知、用户查看客服回复 | 新用户端没有消息及客服页面；管理侧与部分消息后端已有实现 | [旧消息页验收](../../xyuno/webapp2/docs/MESSAGE_INBOX_ACCEPTANCE_20261029.md) · [新用户端路由](../xyuno-client/src/main.tsx) |
| 用户注册、登录、资料保存 | 现有页面仅操作本机演示账号和资料，注册不发送真实邮件；真实认证接入待完成 | [用户端运行说明](../xyuno-client/README.md) · [账户页面](../xyuno-client/src/account.tsx) |
| 创作、草稿、作品送审／撤回、发现、详情、收藏与复制 | 现有页面使用本机演示作品；真实后端读写与跨端审核闭环待接入 | [创作与发现页面](../xyuno-client/src/works.tsx) · [演示数据入口](../xyuno-client/src/demo.ts) |
| 管理后台打开真实公开作品 | 已有角色／故事深链接形式，当前只查询演示库；未知真实作品 ID 显示未找到 | [用户端管理联动说明](../xyuno-client/README.md) |
| 卡册建立分组、编辑分组、移动卡片、点击卡片续接上次聊天 | 新端目前提供基础收藏演示，上述整理与续聊能力没有对应入口 | [旧卡册验收](../../xyuno/webapp2/docs/bookshelf-20261110.md) · [当前卡册页面](../xyuno-client/src/works.tsx) |
| AI 辅助创建、创作者申请、图片素材库、音色库 | 新端没有对应的完整页面和真实操作链 | [旧创作能力](../../xyuno/webapp2/src/v1023.ts) · [新用户端路由](../xyuno-client/src/main.tsx) |

旧能力清单还将互动小说、真人社交、活动和部分商业用户入口标为 v2 或延后。对这些条目继续核验时，需要结合旧实现与验收范围确认其实际可用程度。[旧版本能力定义](../../xyuno/webapp2/src/v1023.ts)

## 服务资源与技术管理

当前 v1 Docker 的平台启动配置只提供 PostgreSQL、管理凭据和基础 bootstrap，资源设置与音色列表为空，配置 SN 数为 0。运行时根据 `catalog`、`inspection`、`control`、`technical` 等配置启用对应服务，因此下面功能属于当前发行配置尚未接通。[v1 平台启动配置](../deploy/versions/runtime/entry.ts) · [管理服务装配](../xyuno-backend/services/service-admin-server/src/runtime/server.ts)

| 旧功能 | 当前 v1 Docker 状态 | 旧实现与新实现证据 |
| --- | --- | --- |
| License/SN、上游应用列表和详情快照 | 未配置 catalog，相关资源读取不可用 | [旧管理服务](../../xyuno/apps/webui/server.py) · [新管理 API](../xyuno-backend/services/service-admin-server/src/api/app.ts) |
| APP 创建、配置、删除；SK 新建、配置、删除、查看密钥 | 完整 APP/SK 控制面未装配，默认账号模块只提供代理商相关操作 | [旧租户管理](../../xyuno/apps/webui/tenancy.py) · [新平台分流](../xyuno-backend/services/service-admin-server/src/runtime/platform.ts) · [默认账号服务](../xyuno-backend/services/service-admin-server/src/business/accounts.ts) |
| 上游同步、草稿保存、操作执行、结果未知时核实 | 同步与操作服务未装配 | [旧管理服务](../../xyuno/apps/webui/server.py) · [新控制面实现](../xyuno-backend/services/service-admin-server/src/runtime/control-plane.ts) |
| 音色目录、上传、注册、试听、删除、绑定核实 | 音色与上游资源服务未装配 | [旧管理服务](../../xyuno/apps/webui/server.py) · [新控制面实现](../xyuno-backend/services/service-admin-server/src/runtime/control-plane.ts) |
| 审计、APP/SK 详情、数据库检查、历史压测、接入指南 | 对应读取与检查模块未装配 | [新管理 API](../xyuno-backend/services/service-admin-server/src/api/app.ts) · [服务控制台验收](../xyuno-service-admin/docs/ACCEPTANCE.md) |
| 供应商和模型的查询、创建、修改 | Nginx 已转发到 service-admin，当前配置缺少 technical，相关接口返回 404 | [旧供应商管理页](../../xyuno/webapp2/src/views/ProviderAdmin.vue) · [v1 Nginx](../deploy/versions/web/v1.conf) · [服务路由分派](../xyuno-backend/services/service-admin-server/src/runtime/server.ts) |

完整控制面源码已经包含同步、APP/SK、音色、图片、试听、审计、数据库及恢复逻辑，已有部分隔离服务验收。当前 README 中早期“仅 6 个 GET”的描述落后于实现。代理商账号、权益和管理员认证有默认装配，能力、任务与动作则通过独立业务服务分流。[控制面源码](../xyuno-backend/services/service-admin-server/src/runtime/control-plane.ts) · [服务控制台验收](../xyuno-service-admin/docs/ACCEPTANCE.md) · [v1 分流配置](../deploy/versions/web/v1.conf)

## 网关与 SDK

旧 C++ 网关提供统一文本／语音 WebSocket、托管会话、SK 身份、配置选择和请求结果查询。remake 的 Client Server 已有业务 API、业务与社交 WebSocket，以及 `/v1/models`、`/v1/chat/completions`，旧网关专属协议继续由外部网关承担。[旧网关协议](../../xyuno/docs/GATEWAY_CLIENT_PROTOCOL.md) · [旧网关实现](../../xyuno/apps/gateway/src/server.cpp) · [新服务路由归属](../xyuno-backend/services/xinyuzhou-api/src/api/route-policy.ts)

v1 Compose 将 `WEBAPP2_UPSTREAM` 指向宿主机 `18081`，SK 身份查询仍调用该上游的 `/gateway/v1/identity`。设备或第三方 SDK 改连 v1 时，还需确认原网关协议的入口、身份和执行链。当前发行的用户认证与真实资源全链路仍待验收。[v1 Compose](../deploy/versions/compose.v1.yaml) · [身份上游调用](../xyuno-backend/services/xinyuzhou-api/src/infrastructure/auth/identity-gateway.ts) · [Docker 验收边界](DOCKER_V0_V1_LOCAL_ACCEPTANCE_20261129.md)

旧网关支持的 `X-Conversation-ID` 托管会话扩展，当前 Node 业务兼容接口不接受。旧 Node 业务服务也存在相同限制，这一差异来自网关与业务接口的职责边界。[旧协议说明](../../xyuno/docs/GATEWAY_CLIENT_PROTOCOL.md) · [新业务兼容接口](../xyuno-backend/services/xinyuzhou-api/src/business/application/service.ts)

## 计费与真实业务验收

钱包、账本、价格模式、余额调整和 reconcile 已有迁移实现。真实推理扣费仍需验证从 v1 钱包配置、上游预占、执行结束到 v1 账本结算的完整链路。旧 C++ 网关在自身连接的数据库调用 `billing.reserve` 和 `billing.finish`，v1 Client 使用独立数据库并继续连接外部网关，本次静态审查尚无法确认两者使用正确且一致的权威账本。[新计费服务](../xyuno-backend/services/xinyuzhou-api/src/business/billing/service.ts) · [计费 SQL](../xyuno-backend/services/xinyuzhou-api/backend/billing/002_billing.sql) · [旧网关扣费](../../xyuno/apps/gateway/src/billing.hpp) · [v1 数据库范围](DOCKER_V0_V1_LOCAL_ACCEPTANCE_20261129.md)

补充源码依据：Node 的 HTTP 供应商执行同样通过 gateway 的 `/internal/v1/external/reserve` 与 `/internal/v1/external/finish` 预占 / 结束，配置查询也访问 `/gateway/v1/configurations`；不能将 Node 直接调用供应商理解为账务与配置已完全独立于网关。[HTTP 供应商执行](../xyuno-backend/services/xinyuzhou-api/src/business/inference/http-provider.ts) · [推理配置查询](../xyuno-backend/services/xinyuzhou-api/src/business/inference/service.ts)

既有记录已覆盖部分真实隔离数据库、管理登录、客服写事务和附件授权。真实用户身份、真实邮件／短信、云端资源、设备客户端及真实推理扣费的验证范围仍需分别落实。单独配置过上游的开发环境可能启用了更多功能，本文对“v1 未接通”的判断以仓库内 Docker 发行配置为准。[管理端功能验收](../xyuno-business-admin/docs/FUNCTIONAL_PARITY.md) · [服务控制台验收](../xyuno-service-admin/docs/ACCEPTANCE.md) · [Docker 验收记录](DOCKER_V0_V1_LOCAL_ACCEPTANCE_20261129.md)

## 旧 xyuno 上线时间线

下表日期均为 2026 年北京时间，回答服务资源与技术管理六组功能何时出现在旧 xyuno。现存证据包含本地实现、运行核查、Git 快照和整包云端发布，能够确认的时间精度各有不同。9 月 28 日首个基线提交 `1c5f744` 保存了前五组的基础能力，9 月 30 日有云端管理台整包验收记录。每组中后续新增动作的首次上线日期仍需各自发布证据。[9 月控制面运行核查](../../xyuno/docs/records/ARCHITECTURE_BEFORE_DEPLOY_REVIEW_20260930.md) · [9 月 30 日云端部署](../../xyuno/docs/records/CLOUD_DEPLOYMENT_20260930.md)

| 功能组 | 已确认的本地实现或运行时间 | 已确认的云端发布范围 |
| --- | --- | --- |
| License/SN、上游应用列表与详情快照 | 9 月 20 日运行核查已记录资源与应用快照；应用详情读取快照及草稿覆盖 | 9 月 30 日管理台整包已部署并通过访问、认证验收；逐项首次公开日期缺少独立记录 |
| APP 与 SK 管理 | 9 月 15 日已接通应用配置同步，9 月 20 日核查已有 APP 模板、设备/SK 创建、配置、查看与删除设备等能力；当时记录明确应用模板删除入口尚未提供。9 月 28 日基线 `1c5f744` 的 `apps/webui/static/tenancy.js:55` 和 `apps/webui/tenancy.py:359` 已分别包含删除应用的页面动作与后端处理 | 基础 APP/SK 能力随 9 月 30 日管理台整包发布；后续补充动作需按对应版本核验 |
| 同步、草稿及操作核实 | 9 月 15 日应用配置同步已接通，9 月 20 日核查已有草稿保存、同步回读和结果待核实状态 | 基础流程随 9 月 30 日管理台整包发布；逐动作首发日期缺少独立记录 |
| 音色目录、上传、注册、试听与删除 | 9 月 16 日已有真实试听证据，9 月 20 日核查记录注册、上传、删除及异常状态保护 | 基础音色能力随 9 月 30 日管理台整包发布；音色绑定异常核实的后续记录见下文 |
| 审计、APP/SK 详情、数据库检查、历史压测与接入指南 | 9 月 20 日核查包含接入指南、审计和数据库检查等基础能力，9 月 28 日基线已保存这组实现 | 9 月 30 日管理台整包已部署；该次验收没有逐项首发日期 |
| 供应商与模型查询、创建、修改 | 10 月 10 日本地供应商管理已有隔离验证，其中包含供应商创建；完整查询、创建与修改实现最迟可在 10 月 12 日提交 `8b32e40` 确认 | 11 月 1 日 23:26:57 将本地 WebApp2 版本整包切换到云端公开入口；目前可确认该次整包上线时间 |

前五组的具体行为见 9 月架构存档，供应商管理见 10 月本地验收，11 月云端时间来自完整切换记录。[9 月控制面存档](../../xyuno/docs/records/ARCHITECTURE_BEFORE_DEPLOY_REVIEW_20260930.md) · [10 月 10 日供应商验收](../../xyuno/docs/records/WEBAPP2_PROVIDER_CAPACITY_20261010.md) · [11 月 1 日云端切换](../../xyuno/docs/records/cloud-app2-20261101/README.md)

音色绑定异常核实有单独的后续证据。记录日期为 10 月 20 日的 v45.2 台账包含“未知写结果由超级管理员严格回读核对后接管资源”的补充说明，补充段落没有独立日期。最迟 10 月 27 日快照 `d1d8d43` 已保存该阶段实现，11 月 1 日有整包云端发布记录；精确到该动作的首次上线日仍缺少独立证据。[v45.2 功能台账](../../xyuno/webapp2/docs/archive/v45/V45_FUNCTION_LEDGER.md) · [云端切换记录](../../xyuno/docs/records/cloud-app2-20261101/README.md)

11 月 10 日另有局域网变更，按用户要求关闭新增音色克隆，保留已有音色选择、试听和会话朗读。该记录的发布范围为源码与局域网，公网状态应以对应环境核查为准。[音色克隆关闭记录](../../xyuno/docs/records/voice-cloning-off-20261110/README.md)

## v1 Docker 修复范围

当前启动入口每次重建极简平台配置，接通能力需要修改配置生成与服务装配。现有平台基线缺少 `app_owners.code`、对应复合键及 `app_drafts` 等结构。补齐时应追加版本化 migration，保留已登记校验和的旧 baseline，并将建表变更放入迁移阶段，日常进程使用运行权限。[启动入口](../deploy/versions/runtime/entry.ts) · [平台基线](../deploy/versions/runtime/platform.sql)

| 功能组 | 本轮核实的修复范围 | 证据 |
| --- | --- | --- |
| License/SN 与应用快照 | 配置超管只读 SQLite 快照；其他列表、详情需同时补齐 PostgreSQL 租户归属与草稿结构 | [服务装配](../xyuno-backend/services/service-admin-server/src/runtime/server.ts) |
| APP/SK 管理 | 接通现有 CRUD、平台持久化和稳定 SK 密钥配置，重启后保持已有密钥可读及权限归属一致 | [平台服务](../xyuno-backend/services/service-admin-server/src/runtime/platform.ts) |
| 同步、草稿与操作核实 | 配置上游和持久状态；当前 AuditPage 提供详情查看，未知创建的核实动作仍需接回前端。审计展示 ID 为 `operation:<id>`，核实接口按原始 `operation_id` 查 journal，接线时需传正确编号 | [控制面](../xyuno-backend/services/service-admin-server/src/runtime/control-plane.ts) · [审计页面](../xyuno-service-admin/src/features/audit-page.tsx) · [审计 ID](../xyuno-backend/services/service-admin-server/src/data/audit-range-repository.ts) · [操作查询](../xyuno-backend/services/service-admin-server/src/business/synchronization/operations.ts) |
| 音色管理 | 接通已有动作，补齐状态 SQLite、上游、ffprobe/ffmpeg、克隆开关与共享 SN 锁；OSS 按文件上传链路配置 | [音色装配](../xyuno-backend/services/service-admin-server/src/runtime/business-voices.ts) · [控制面](../xyuno-backend/services/service-admin-server/src/runtime/control-plane.ts) |
| 审计、数据库、压测与指南 | 工作台读取已有压测报告；指南 HTML 可独立接入。审计与数据库检查需完整表结构及 PostgreSQL、SQLite 双库 | [检查服务](../xyuno-backend/services/service-admin-server/src/business/inspection.ts) · [指南](../xyuno-backend/services/service-admin-server/src/infrastructure/legacy-guide.ts) |
| 供应商与模型 | 配置 technical 连接 Client 权威库、同一 service token 及超级管理员认证，复用现有查询、创建、修改接口；按已有联调用例验证管理会话贯通 | [启动联调用例](../scripts/tests/start-business.integration.mjs) · [technical 装配](../xyuno-backend/services/service-admin-server/src/runtime/server.ts) |

本节记录待实施范围，修复完成状态以各组实际读写、重启恢复及权限验证结果更新。
