# remake v1 API 参考

[返回主文档](REMAKE_V1_CURRENT_REFERENCE.md) · 整理日期：2026-12-01 · 源码基准：`403c37e`

本附录用于按模块查找接口；鉴权、响应、幂等及对接流程见主文档。路径存在不代表固定 Docker 已装配对应依赖。


以下按业务族列出主要入口，不声明穷举全部字段或全部子路径。`/:id` 是参数；同一行的方法只适用于注明的资源形态，不代表任意拼接都支持。详细 body 和行为以对应 API/业务校验为准。

<a id="client-api"></a>
## 1. 用户业务 API（Client）

下表路径默认以 `/api/v1` 为前缀。

| 模块 | 主要方法与路径 | 对接要点 |
|---|---|---|
| 认证 | GET `/auth/capabilities`、`/auth/session` | 先读能力；邮箱/注册依赖配置；SK 轮换有幂等与旧会话撤销 |
| ↳ | POST `/auth/email-code`、`/auth/register`、`/auth/login`、`/auth/appeal`、`/auth/exchange`、`/auth/logout`、`/auth/rotate-sk` |  |
| 当前用户与资料 | GET `/me`、`/me/export`、`/profile` | 导出是个人数据，不含后台内部案卷 |
| ↳ | PATCH `/me/preferences`、`/profile/settings` |  |
| ↳ | PATCH/DELETE `/profile/facts/:id` |  |
| 账号与平台 | POST `/account/activity`、`/account/deactivation`、`/presence` | `/presence` 有独立处理；不能据路径统一假定所有端点鉴权相同 |
| ↳ | GET `/capabilities`、`/platform/capabilities`、`/platform/configurations` |  |
| ↳ | GET/POST `/platform/webapp/consent` |  |
| 草稿与人设 | GET/POST `/works`、`/personas` | preview 为渲染读取，不是生成任务或正式送审 |
| ↳ | GET/PATCH/DELETE `/works/:id`、`/personas/:id` |  |
| ↳ | POST `/works/preview`、`/works/:id/preview` |  |
| 发布与审核 | GET/POST `/publications`、`/creator/reviews`、`/creator/applications` | 草稿与线上版本、送审快照分开 |
| ↳ | GET/PATCH/DELETE `/publications/:id` |  |
| 发现、目录、作者 | GET `/discovery/works`、`/discovery/works/:id`、`/catalog/works`、`/catalog/tags`、`/authors/:id` | 权限、年龄/可见性过滤仍由后端执行 |
| ↳ | POST `/discovery/works/:id/copies` |  |
| 收藏与历史 | GET/POST `/library/albums`、`/library/collections`、`/library/history` | 收藏副本与源作品生命周期分开 |
| ↳ | GET `/library/likes` |  |
| ↳ | PATCH/DELETE albums/collections 的 `/:id` |  |
| 会话 | GET/POST `/conversations` | 会话状态、消息、作品快照由 Client 保存 |
| ↳ | GET/PATCH/DELETE `/conversations/:id` |  |
| ↳ | GET 其 `/view`、`/messages`、`/context`、`/work-preview` |  |
| 会话动作 | POST `/conversations/:id/turns`、`/summaries`、`/close`、`/candidates`、`/inner-os`、`/rollback`、`/read` | 生成类动作接受任务；保存原 request key 与 revision |
| 辅助生成与任务 | POST `/assist/{polish,character-draft,reply-hints,status-preview}` | 结果未知先按 request ID 查任务，不创建第二次执行 |
| ↳ | GET `/tasks/:id`、`/requests/:requestId` |  |
| ↳ | POST `/tasks/:id/cancel` |  |
| 模型 | GET `/models` | 另有完整路径 GET `/v1/models`、POST `/v1/chat/completions` |
| 素材 | POST `/assets` | 上传与引用/权限不同；私有附件按授权签名读取 |
| ↳ | GET/DELETE `/assets/:id` |  |
| ↳ | GET `/assets/:id/content` |  |
| 语音 | GET `/voices`、`/voices/capabilities` | 绑定/准备/试听另有资源子接口；音频与 NDJSON 不按普通 JSON 解析 |
| ↳ | POST `/voices/registrations`、`/voices/tts` |  |
| ↳ | GET `/voices/jobs/:id`、`/audio`、`/stream` |  |
| ↳ | POST `/voices/jobs/:id/cancel` |  |
| 客服与举报 | GET/POST `/support/tickets`、`/reports` | 客服详情 GET 会更新已读；申诉会话的权限更窄 |
| ↳ | GET/PATCH `/support/tickets/:id` |  |
| ↳ | POST `/support/tickets/:id/messages` |  |
| 社交 | GET `/social/users`、`/social/inbox`、`/social/events` | 私信成员权限、事件游标与读回执不能省略 |
| ↳ | GET/POST `/social/relations`、`/social/posts`、`/social/threads`、`/social/threads/:id/messages` |  |
| 交易与增长 | `/commerce` 下 catalog/orders/wallet/ledger/checkins/cdk/inventory/earnings/withdrawals | 各动作保留原锁与事务；沙箱支付/提现不是实际收付款 |
| ↳ | `/growth` 下 invite/activities |  |
| 公告、词库、生成收件箱 | GET `/announcements`、`/announcements/:id`、`/taxonomy`、`/me/generated-results` | taxonomy 必须给 `scope=character\|story` 和 `surface=create\|discover`，可选 kind；`/me/generated-results` 按 `(decided_at, id)` 升序分页，`cursor` 是不透明字符串（`d.` 开头），`next_cursor` 在还有下一页时为页末项位置，`end_cursor` 为本页末项位置（最后一页也有，用于下次增量拉取，空页为 null）；旧的 `gen_…` id 游标返回 400 `invalid_pagination`，客户端需从头拉取 |
| 工作区迁入 | POST `/migration/workspace` | 显式导入与幂等；不能把缺失旧数据当作空数据成功 |

主要源码：[主路由](../xyuno-backend/services/xinyuzhou-api/src/api/router.ts)、[资源控制器](../xyuno-backend/services/xinyuzhou-api/src/api/resources/controller.ts)、[运营用户路由](../xyuno-backend/services/xinyuzhou-api/src/api/product/operation-routes.ts)、[商业路由](../xyuno-backend/services/xinyuzhou-api/src/api/product/commerce-routes.ts)、[社交路由](../xyuno-backend/services/xinyuzhou-api/src/api/product/social-routes.ts)、[语音控制器](../xyuno-backend/services/xinyuzhou-api/src/api/voices/controller.ts)。会话保存、记忆、候选、分享等附属接口的更细清单见 [API 归属清单 §4](CLIENT_BUSINESS_API_OWNERSHIP.md#4-对话生成语音和迁入迁出)，实施时仍以当前路由为准。

<a id="business-api"></a>
## 2. Business 管理 API

下表路径默认以 `/admin/v1/product` 为前缀。

| 模块 | 主要方法与路径 | 当前归属 |
|---|---|---|
| 会话与客户 | GET `/session`、`/accounts`、`/accounts/:id`、`/accounts/:id/summary`（悬停预览：同详情租户范围，只含名称、状态、内测、来源与时间，不含联系方式和记录）、`/accounts/export`、`/user-summaries` 及详情/导出 | 读取由 Business 副本承接；命令转 Client |
| ↳ | POST `/accounts/create`、`/accounts/batch-suspend` |  |
| ↳ | PATCH `/accounts/:id` |  |
| 看板与统计 | GET `/overview`、`/dashboard`、`/data-statistics/overview`、`/model-usage`、`/model-usage/summary`、`/billing`、`/billing/request` | 运行事实按具体接口查询，不能一概视为本地指标副本 |
| 审核/创作者/举报 | GET `/reviews`、`/creators`、`/reports` 及 `/:id` | 相关决定受工作流约束；不要绕过 work-order 直接审批 |
| ↳ | 决定/resolve 保留既有路径 |  |
| 作品 | GET `/publications`、`/publications/:id`、`/publications/:id/stats` | 线上执行事实由 Client 裁决 |
| ↳ | POST `/publications/:id/takedown` |  |
| 客服 | GET `/tickets`、`/tickets/:id`、`/tickets/:id/assets/:assetId` | 工单时间线在 Client，Business 转发；详情读取有已读副作用 |
| ↳ | POST/PATCH `/tickets/:id/messages` |  |
| ↳ | WS `/tickets/events/ws` |  |
| 工作流 | GET/POST `/workflows` | Business 保存定义与版本 |
| ↳ | POST `/workflows/:id/{draft,publish,disable}` | 流程配置可选 `sla_hours`（1–720 整数小时，自提交时起算，随版本冻结）；工单返回 `due_at`，列表与计数增加 `due_soon`（剩余不足 20%）与 `overdue` 队列，超时只提示、不改变工单状态 |
| 工作单 | GET `/work-orders`、`/work-orders/:id`、`/work-orders/summary`、`/work-orders/counts`（按列表同一范围与筛选返回各队列数量及 `as_of`；`unassigned` 仅流程管理者）、`/work-orders/notices`（本人工单消息，游标分页；`unread=1` 只看未读，`event` 按提醒类型，`q` 按标题或工单编号；每项带 `read`）、`/work-orders/workbench`、`/work-orders/workbench/trend`、`/work-orders/workload`、`/work-orders/workload/:id` | 工作单状态不等于 Client 执行结果；unknown 要 reconcile |
| ↳ | POST `/work-orders/:id/{claim,assign,check,decide,reconcile}` |  |
| ↳ | POST `/work-orders/notices/read` | 请求体 `items`（order_id、event、at，至多 100 条）或 `before`（时间）二选一；只记录本人当前可见的消息，重复提交不变；工作台 `messages` 同步带 `read`，并返回 `unread_count`。需先执行 business 迁移 0034 |
| 增长与商务 | `/activities`、`/participations`、`/invite-policy`、`/invite-policy/records`、`/registration-invites`、`/catalog`、`/prices`、`/cdk`、`/earnings`、`/withdrawals` | 邀请码需要注册 APP 配置；钱包仍在 Client |
| 提示词 | GET/POST `/prompts` 及方案、版本、调用方子路径 | Business 本地；旧出站发送写操作返回 `delivery_direction_changed`，当前方向为调用方读取 |
| 公告 | GET `/announcements`、`/announcements/summary`（按租户与搜索返回各状态数量）、`/announcements/:id`，及草稿/发布/下线变更入口；POST `/:id/schedule`（`revision`、`publish_at`，至少晚 5 分钟且早于截止时间）与 `/:id/unschedule` | 经原业务分流；按 announcement API 校验方法和状态。定时发布由唯一业务调度器每分钟执行，与手动发布相同校验并记审计 `scheduled_publish`；排期后修改草稿、手动发布或下线均取消原排期 |
| 安全告警订阅 | GET/POST `/security-audit/alert-subscription`（`kinds`、`levels`，只读写本人；未保存时默认订阅全部类别的 R4）；GET `/security-audit/alert-notices`，POST `/security-audit/alert-notices/read`（`before`） | 仅站内消息，不外发、不含原文；与告警列表同一复核权限与租户范围；未关闭告警按 `last_at` 晚于已读时间计未读。需先执行 business 迁移 0035 |
| 词库 | GET `/taxonomy`、`/taxonomy/:id` | Business 的平台词库 |
| ↳ | POST `/taxonomy` |  |
| ↳ | PATCH `/taxonomy/:id` |  |
| 数据接入 | GET/PATCH `/data-access/settings` | 当前路径包含 `/product`，旧设计中的无 product 路径不能直接使用 |
| ↳ | GET `/data-access/status` |  |
| 能力/任务/动作 | 完整路径 GET/POST `/admin/v1/capabilities`，PATCH `/admin/v1/capabilities/:id`，GET `/admin/v1/tasks`、`/admin/v1/actions` | Business 入口代理到 Client 的运行控制 |

源码入口：[Business 分流](../xyuno-backend/services/xinyuzhou-api/src/runtime/business-admin.ts)、[工作流 API](../xyuno-backend/services/xinyuzhou-api/src/api/cases/workflows.ts)、[运营 API](../xyuno-backend/services/xinyuzhou-api/src/api/product/operations-admin.ts)、[Prompt API](../xyuno-backend/services/xinyuzhou-api/src/api/prompts.ts)、[数据接入设置](../xyuno-backend/services/xinyuzhou-api/src/api/ingest/ingest-settings.ts)。

<a id="platform-api"></a>
## 3. Platform 与外部 Prompt API

Platform 原生管理入口为 `/api/*`：`admin-auth`、`admin-users`、`bootstrap`、`licenses`、`apps` / `app`、`access`、`audit`、`drafts`、`sync`、`operations`、`voices`、`developer`、`service-connections` 等。各路径的方法、鉴权和可选依赖由 [Platform API](../xyuno-backend/services/service-admin-server/src/api/app.ts) 与 [运行装配](../xyuno-backend/services/service-admin-server/src/runtime/server.ts) 决定。

技术入口为 `/admin/v1/providers`、`/models`、`/procurement`、`/supplier-costs` 及其定义的子路径，必须显式配置 technical；当前固定 Docker baseline 未装配，代理存在也会得到 404。

外部 Model 拉取提示词：

```text
GET /integrations/v1/prompts/:id/versions/:version
GET /integrations/v1/prompts/:id/versions/:version/file
Authorization: Bearer <Model caller 凭据>
可选查询：format=markdown 或 format=xml
```

version 必须为正整数；接口只支持 GET，不能借它发送生成请求。普通读取返回 Prompt 结果对象；`/file` 返回文件，并带 `X-Prompt-SHA256`。该接口自己写响应，不套 Business 的 `code/data/message` 包装。证据：[Prompt integration](../xyuno-backend/services/xinyuzhou-api/src/api/prompt-integration.ts)。


## 4. 源码与运行资料索引

### 服务与装配

证据：[v1 Compose](../deploy/versions/compose.v1.yaml)、[Nginx 精确路由](../deploy/versions/web/v1.conf)、[发行启动入口](../deploy/versions/runtime/entry.ts)、[路由归属](../xyuno-backend/services/xinyuzhou-api/src/api/route-policy.ts)。

### 认证与错误

证据：[用户认证优先级](../xyuno-backend/services/xinyuzhou-api/src/api/auth/identity.ts)、[主路由权限](../xyuno-backend/services/xinyuzhou-api/src/api/router.ts)、[gateway 身份](../xyuno-backend/services/xinyuzhou-api/src/infrastructure/auth/identity-gateway.ts)、[内部监听认证](../xyuno-backend/services/xinyuzhou-api/src/api/cases/archive-listener.ts)。

### 上报协议

源码：[实体合同与校验](../xyuno-backend/services/xinyuzhou-api/src/shared/ingest.ts)、[接收接口](../xyuno-backend/services/xinyuzhou-api/src/api/ingest/user-summaries.ts)、[指标/水位接口](../xyuno-backend/services/xinyuzhou-api/src/api/ingest/ingest-metrics.ts)、[内部认证](../xyuno-backend/services/xinyuzhou-api/src/api/cases/archive-listener.ts)、[Client 上报装配](../xyuno-backend/services/xinyuzhou-api/src/runtime/client-reporting.ts)。

<a id="database-ddl"></a>
### 数据库 DDL

DDL 入口：[Client 核心](../xyuno-backend/services/xinyuzhou-api/backend/db/schema.sql)、[产品](../xyuno-backend/services/xinyuzhou-api/backend/product/schema.sql)、[账本](../xyuno-backend/services/xinyuzhou-api/backend/billing/002_billing.sql)、[上报表](../xyuno-backend/services/xinyuzhou-api/backend/migrations/0008-client-reporting.sql)、[Business 案卷](../xyuno-backend/services/xinyuzhou-api/backend/migrations/business/0001-case-files.sql)、[Business 工作流](../xyuno-backend/services/xinyuzhou-api/backend/migrations/business/0002-workflows.sql)、[Prompt 存储](../xyuno-backend/services/xinyuzhou-api/src/data/prompts.ts)、[词库迁移](../xyuno-backend/services/xinyuzhou-api/backend/migrations/0001-business-taxonomy.sql)、[Platform baseline](../deploy/versions/runtime/platform.sql)。

启动与验收：[Docker 本地运行](DOCKER_V0_V1_LOCAL_ACCEPTANCE_20261129.md) · [本机业务启动](BUSINESS_STARTUP.md) · [脚本说明](../scripts/README.md) · [功能差异](XYUNO_V1_FUNCTION_GAPS_20261130.md)。
