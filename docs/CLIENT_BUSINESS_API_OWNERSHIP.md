# Client 与 Business 业务 API 归属清单

日期：2026-11-19。性质：当前源码静态盘点及目标设计，不是本轮执行测试报告。配套 [拆库和数据迁移计划](CLIENT_BUSINESS_DATABASE_SPLIT_PLAN.md)。

C 表示 Client，B 表示 Business，S 表示既有 Service Admin。下表保留盘点时确定的目标归属；当时 B 仍是纯转发入口。随后五类案卷已按该边界实施，本地隔离验证与当前覆盖见[实施验收记录](../xyuno-backend/docs/records/case-split-20261119/README.md)，不是现有运行环境已经切换的声明。一个实体可有“B 证据/决定”和“C 执行态”两种记录，不能据此允许双方修改同一个事实。

下列以业务族列出当前入口，保留参数化 ID。`GET/POST` 表示所列两个既有方法，不意味着自动支持其余方法；花括号仅在已确认共享方法时列举同级路径。非法方法样例另列，不计作新增业务能力。精确路由矩阵需要在实施阶段从这些入口和当前 dispatch 展开、与旧版测试逐项对照，不沿用历史接口数量冒充当前总数。

## 1. 服务边界与排除项

| 入口 | 本轮责任 |
|---|---|
| `/api/v1/**`、`/v1/models`、`/v1/chat/completions`，业务 `/api/v1/ws` 与 `/api/v1/social/ws` | C 用户/运行入口，按下表逐域归属；C 消费模型和语音服务的 HTTP 仍保留 |
| `/admin/v1/product/**`、`/admin/v1/capabilities`、`/admin/v1/tasks`、`/admin/v1/actions` | B 运营入口，案卷本地处理，其余明确经内部 HTTP 调 C |
| `/admin/v1/providers`、`/admin/v1/models`、`/admin/v1/procurement`、`/admin/v1/supplier-costs` 及各自子路径 | S 技术控制入口，不迁到 B。本轮不改其后台页面/API职责；当前采购成本与执行持久化依赖单独保留，不把供应商成本当客户账本 |
| Service Admin 的 `/api/*` 管理认证、账号/套餐、APP/SK、资源控制等 | 保留 S 及其 `platform` 身份边界；管理登录相关表不复制至 C/B。若前端同源代理这些路径，代理不改变数据归属 |
| C++ 网关、独立 Python 资源适配器、推理和媒体底层路径 | 只保留既有 HTTP 消费边界，不修改实现、数据库或部署 |
| `/healthz`、`/readyz` 等运行探活 | 各服务负责自身及声明的必要依赖，不计入业务数据迁移 |

历史 2026-11-18 的 75 个运营模板及更早矩阵是回归起点，不是当前完整总数。已发现必须补入的运营入口有 `POST /admin/v1/product/accounts/create`、`GET/POST /admin/v1/product/invite-policy/records`、`GET /admin/v1/product/model-usage`、`GET /admin/v1/product/billing/request`。技术采购入口属于上表明确排除项，不能漏认成 Business 业务。

## 2. 用户、认证和运营

本节用户路径前缀为 `/api/v1`，后台路径前缀为 `/admin/v1/product`；写明完整 `/admin/v1` 的条目不再添加 product。

| 业务 | 用户入口 | 后台入口 | 数据责任与通信 |
|---|---|---|---|
| 认证和注册 | GET `/auth/capabilities`、`/auth/session`；POST `/auth/email-code`、`/auth/register`、`/auth/login`、`/auth/appeal`、`/auth/exchange`、`/auth/logout` | POST `/accounts/create` | C：accounts、auth_identities、account_tokens、browser_sessions、可选 email_accounts/challenges/auth_limits。B 创建客户经 HTTP 调 C，保留本地无 SK 身份分支、原能力白名单和专用幂等指纹；不复制凭据 |
| 资料、活动状态和导出 | GET `/me`、`/me/export`、`/profile`；PATCH `/me/preferences`、`/profile/settings`；PATCH/DELETE `/profile/facts/:id`；POST `/account/activity`、`/presence`、`/migration/workspace` | GET `/accounts`、`/accounts/export`、`/accounts/:id`；PATCH `/accounts/:id`；POST `/accounts/batch-suspend` | C：账号、contact phones、account_management、profiles、活跃和导入快照。B→C 保留过滤、排序、分页、租户、资料唯一性、内测标志、逐账号 savepoint 和会话撤销 |
| 安全、申诉和注销 | GET/PATCH `/safety`；POST `/account/deactivation` | 账号或举报既有命令，不新增注销 API | C：product_safety、失败次数/冷却、注销与跨域检查。B 只接收旧流程明确的作品待审取消，不新加其他案件批量撤销；案件存档按原隐私删除约束处理 |
| 能力和平台设置 | GET `/capabilities`、`/product/capabilities`、`/platform/capabilities`、`/platform/configurations`；GET/POST `/platform/webapp/consent` | GET/POST `/admin/v1/capabilities`；PATCH `/admin/v1/capabilities/:id`；GET `/admin/v1/tasks`、`/admin/v1/actions` | C：capability_policies、generation_jobs、business_action_ledger。B→C 原管理查询/命令，不把实际任务与策略运行搬进 B |
| 注册邀请 | POST `/auth/register` 消费邀请码 | GET/POST `/registration-invites`；PATCH/DELETE `/registration-invites/:id` | C：registration_invites、registration_invite_actions。B 先校验注册 APP 授权再调用，次数/预约/期限/revision 同旧事务。与增长邀请和 Product 幂等作用域分开 |
| 增长邀请 | GET `/growth/invite`；POST `/growth/invite/bind`、`/growth/invite/claim` | GET/POST/PATCH `/invite-policy`；GET/POST `/invite-policy/records` | C：product_invites/policies、绑定奖励快照、钱包和事件。B→C；图锁、防环、禁联、绑定后真实 AI 对话条件不改 |
| 活动与参与审核 | GET `/growth/activities`；POST `/growth/activities/:id/join`、`/growth/activities/:id/claim` | GET/POST/PATCH `/activities`、`/activities/:id`；GET `/participations`、`/participations/:id`；POST/PATCH `/participations/:id/decision` | C：活动执行配置、参与执行/领取、账务。B：申请 evidence、可证实规则版本、意见与执行回执。C→B 提交、B→C 决定；领取读当前有效配置，但已有参与者后原奖励修改拒绝规则仍保留 |
| 兑换码 | POST `/commerce/cdk/redeem` | POST/PATCH `/cdk` | C：product_cdk/claims、钱包和账本。B→C 创建；锁码、单人唯一、限额和入账原子，B 不存明文码/计数镜像 |
| 工单与附件 | GET/POST `/support/tickets`；GET/PATCH `/support/tickets/:id`；POST `/support/tickets/:id/messages` | GET `/tickets`、`/tickets/:id`、`/tickets/:id/assets/:assetId`；POST/PATCH `/tickets/:id/messages` | C：tickets/messages、asset references、events、幂等；B→C 读取/回复，不复制时间线。详情 GET 写已读；附件按归属签址，申诉会话权限不变 |
| 统计和推荐 | POST `/presence`、`/account/activity` 及原自动采集 | GET `/overview`、`/dashboard`、`/publications/:id/stats`；POST/PATCH `/dashboard/push-weights`；GET `/model-usage`、`/billing/request` | C：usage/activity、presence/online snapshots、push weights/audits、执行计费。B实时查询，审核待办按案卷与兼容态口径对齐不重复计数。推流权重冷却/权限保留；超管指定租户看板 GET 有审计副作用 |

不能为 HTTP 内部上下文把本地 `local/member` 账号强制补成有 SK 的上游账号。邮箱 schema 按当前配置可选；原业务资料手机号与管理员登录手机号是不同用途，不在迁移中合并。

## 3. 内容、审核、社交与素材

本节用户路径前缀为 `/api/v1`，后台路径前缀为 `/admin/v1/product`。

| 业务 | 用户入口 | 后台入口 | 数据责任与通信 |
|---|---|---|---|
| 草稿与人设 | GET/POST `/works`、`/personas`；GET/PATCH/DELETE `/works/:id`、`/personas/:id`；POST `/works/preview`、`/works/:id/preview` | 无通用后台草稿 CRUD | C：personal_works、personas、资产引用。B 只收原流程正式提交的清洗后快照，普通编辑不发送 |
| 发布、发现与复制 | GET/POST `/publications`；GET/PATCH/DELETE `/publications/:id`；GET `/discovery/works`、`/discovery/works/:id`；POST `/discovery/works/:id/copies`；GET/POST `/creator/reviews` | GET `/reviews`、`/reviews/:id`；POST/PATCH `/reviews/:id/decision`；GET `/publications`、`/publications/:id`、`/publications/:id/stats`；POST `/publications/:id/takedown` | C：shared_works 线上版本、有效 review、原执行记录、用户事件。B：不可变送审案卷/决定/回执。C→B 提交/取消，B→C 执行；后台实时线上数据仍查 C。仅编辑草稿不使有效审核失效 |
| 创作者资格 | GET/POST `/creator/applications` | GET `/creators`、`/creators/:id`；POST/PATCH `/creators/:id/decision` | C：product_creators 有效资格及旧ID；B：每轮材料/意见。C→B 申请，B→C 应用。驳回重申复用旧ID，需内部轮次，已覆盖历史不能伪造 |
| 举报 | GET/POST `/reports` | GET `/reports`、`/reports/:id`；POST/PATCH `/reports/:id/resolve` | C：提交可见性校验、处罚和用户结果；B：最小必要证据、案件及决定。按 target_account_id 的租户授权；hide/suspend 原限制、撤回/封禁/会话撤销保持 |
| 公共目录和作者 | GET `/catalog/works`、`/catalog/tags`、`/catalog/works/status`、`/catalog/works/:id/view`、`/catalog/works/:id/interaction`、`/authors/:id`；POST `/catalog/works/:id/like`；GET/POST `/catalog/works/:id/comments` | 原作品统计/处置接口 | C：shared_works、creators、safety、likes/comments、权重。B档案不能直接作为C公开版本；年龄/可见性/排序保持 |
| 收藏和历史 | GET/POST `/library/albums`、`/library/collections`、`/library/history`；PATCH/DELETE `/library/albums/:id`、`/library/collections/:id`；GET `/library/likes` | 无新增后台接口 | C：product_albums/collections/history/migrations、独立快照与资产引用，不迁 B |
| 社交关系和动态 | GET `/social/users`；GET/POST `/social/relations`、`/social/posts`；DELETE `/social/relations/:id`、`/social/posts/:id`、`/social/comments/:id`；POST `/social/friends/:id/accept`、`/social/posts/:id/like`；GET/POST `/social/posts/:id/comments` | 只通过既有举报处置 | C：关系、帖子、评论、赞、通知和禁联。B只保存具体案件证据，无社交图镜像 |
| 私信与社交事件 | GET `/social/inbox`、`/social/events`；GET/POST `/social/threads`、`/social/threads/:id/messages`；GET/PATCH `/social/threads/:id`；PATCH `/social/threads/:id/members`；POST `/social/threads/:id/read`、`/social/events/read`；WS `/social/ws` | 只通过既有举报处置 | C：threads/members/messages、read_receipts、events/event_receipts；成员、游标、全局提交顺序、会话撤销保持，不复制完整私聊 |
| 素材 | POST `/assets`；GET/DELETE `/assets/:id`；GET `/assets/:id/content` | 原审核/工单受权读取，不新增任意资产浏览接口 | C：assets、asset_references、legacy_assets、对象字节。B：案卷素材清单。新留存引用只防GC，不增加用户读/嵌入权限或配额；动态签址 |

公开快照必须使用原 submitPublication 的 publicSnapshot 结果，包括原服务端展开内容及原敏感字段清洗。不得把 configurationId、castIds、旧私有图片或带签名封面原样复制为新的公开材料。原审核媒体按真实协议保存，不凭空增加语音审核材料。

## 4. 对话、生成、语音和迁入迁出

这些数据保持 C；B 的任务/操作列表只是经 HTTP 查询运行事实，不代表所有后台可见数据都应迁到 B。

| 业务 | 当前入口 | 主要数据及不可改变的行为 |
|---|---|---|
| 对话主体和视图 | GET/POST `/api/v1/conversations`；GET/PATCH/DELETE `/api/v1/conversations/:id`；GET `/api/v1/conversations/:id/view`、`/work-preview`、`/messages`、`/context`（后3项为同一会话前缀下的后缀） | conversations、messages、原作品快照和资产引用；作者删原作品不删除他人已有副本/会话 |
| 会话附属内容 | GET/POST `/api/v1/conversations/:id/memories`、`/api/v1/conversations/:id/saves`、`/api/v1/conversations/:id/candidates`、`/api/v1/conversations/:id/summaries`、`/api/v1/conversations/:id/shares`；PATCH/DELETE `memories/:memoryId`；GET/PATCH `state`；PATCH `appearance`；DELETE `saves/:saveId`；POST `saves/:saveId/restore`、`candidates/:candidateId/select`；GET/DELETE `/api/v1/shares/:id` | memories/reads/saves/shares/states/summaries、message_candidates、profile_watermarks；仅支持列明的既有方法，不能把所有后缀当作通用CRUD |
| 会话动作 | POST `/api/v1/conversations/:id/read`、`/rollback`、`/turns`、`/close`、`/inner-os`（同一会话前缀）；WS `/api/v1/ws` | 原消息/快照/状态和任务事务，回溯、摘要失效、流式事件顺序、取消和重连 |
| 辅助生成、任务和请求 | POST `/api/v1/assist/polish`、`/character-draft`、`/reply-hints`、`/status-preview`（同一assist前缀）；GET `/api/v1/tasks/:id`、`/api/v1/requests/:requestId`；POST `/api/v1/tasks/:id/cancel` | generation_jobs/steps/events、provider_executions/leases、业务幂等和账本，唯一执行/租约/取消语义 |
| 模型消费 | GET `/api/v1/models`、`/v1/models`；POST `/v1/chat/completions` | 同步chat仍同步，原无键行为和审计容忍保持；不新增后台审批或挪底层执行 |
| 语音目录与注册 | GET `/api/v1/voices`、`/api/v1/voices/capabilities`；POST `/api/v1/voices/registrations`；GET `/api/v1/voices/registrations/:id` | C通过现有HTTP消费，资源技术权威仍是原控制/底层服务 |
| 语音使用 | GET/POST/DELETE `/api/v1/voices/:id/binding`；POST `/api/v1/voices/:id/prepare`、`/api/v1/voices/:id/preview`、`/api/v1/voices/tts`；DELETE `/api/v1/voices/:id` | 原绑定/准备/试听/删除协议，未知结果不能重发替代核实 |
| 语音任务 | GET `/api/v1/voices/jobs/:id`、`/api/v1/voices/jobs/:id/audio`、`/api/v1/voices/jobs/:id/stream`；POST `/api/v1/voices/jobs/:id/cancel` | NDJSON/音频协议、背压、流断开取消与超时保持，不能与持久会话WS统一取消 |
| 导入导出 | POST `/api/v1/migration/workspace`；GET `/api/v1/me/export` | migration_imports/snapshots、legacy_assets、个人数据。保留tokenHash来源和原快照，用户导出不夹带后台内部案卷或管理员凭据 |

## 5. 交易、账本和提现

用户路径默认前缀 `/api/v1/commerce`，后台路径默认前缀 `/admin/v1/product`。

| 业务 | 用户入口 | 后台入口 | 数据责任、存档与通信 |
|---|---|---|---|
| 商品和订单 | GET `/catalog`；GET/POST `/orders`；POST `/orders/:id/pay-sandbox`、`/orders/:id/refund` | GET/POST/PATCH `/catalog`、`/catalog/:id` | C：product_catalog/orders/entitlements/earnings、钱包/分录。订单保存下单快照，支付/权益/分账/状态原事务，退款要求未结算。B→C 商品配置；无后台订单CRUD或新订单审批 |
| 钱包、账单和权益 | GET `/wallet`、`/ledger`、`/memberships`、`/inventory`；POST `/inventory/:id/equip` | GET `/billing`、`/model-usage`、`/billing/request` | C：billing wallets/entries/executions、entitlements。B→C按租户即时查询；微单位/游标/上游未绑定冲突保持，不复制完整财务库 |
| 签到和CDK | GET/POST `/checkins`；POST `/cdk/redeem` | POST/PATCH `/cdk` | C：checkins、cdk/claims、钱包。上海日期签到、最后一次兑换并发、同槽装扮互斥和幂等不改 |
| 零售价 | 用户执行读取原有效价及执行快照，无新增接口 | GET/POST/PATCH `/prices` | C：billing.prices，按模型锁和revision更新当前价格；历史执行保留价格快照，不新增按生效时间排程或价格审批 |
| 收益结算 | GET `/earnings` | GET `/earnings`、`/earnings/:id`；POST/PATCH `/earnings/:id/settle` | C：订单→收益锁顺序，pending到达原7日available_at且订单paid后入账settled；与退款争锁。B→C直接执行，没有审批案卷 |
| 提现申请和决定 | GET/POST `/withdrawals` | GET `/withdrawals`、`/withdrawals/:id`；POST/PATCH `/withdrawals/:id/decision` | C：申请当次扣款、有效状态和钱；B：申请ID/租户/金额单位/时间/必要证据、意见和执行回执。C→B申请，B→C决定。approved→completed仅沙箱，无真实转账；rejected→原唯一refund入账及事件，全部仍C原事务 |

金额保持原微单位，1点为1,000,000微单位；历史汇总用精确整数或十进制字符串，按原分账比例向下取整。提现可用额度、停用/注销的待收益/待提现/钱包检查必须在 C 完成，不远程读取 B 再决定余额。

## 6. 方法、权限、幂等和历史资料的特殊项

| 项目 | 必须保持 |
|---|---|
| 原非法方法 | `POST /admin/v1/product/accounts/:id`、`PATCH /admin/v1/product/accounts/batch-suspend`、`PATCH /admin/v1/product/publications/:id/takedown` 继续按旧拒绝；不能因通用路由接收所有方法 |
| Product管理幂等 | 原product_admin_requests作用域保留C最终裁决；不同路径同actor+key不能各成功。客户创建有专用指纹，不替换成通用请求清洗 |
| 其他幂等 | 注册邀请actor+key且指纹含APP、能力admin:actor:key、C用户account+key分别保留，不合并成新全局键 |
| 读接口副作用 | 工单详情GET更新已读，指定租户看板GET写审计；影子比较不能多执行一次导致副作用翻倍 |
| 实际生效检查 | B意图未等于已生效；C按有效review/轮次、原状态和租户裁决。失败/未知尝试可留存但不是批准记录 |
| 作品材料 | 原review快照优先；原表未保存评级不得补当前评级，已GC对象标缺失，保留原行为/缺口 |
| 创作者历史 | 被覆盖的申请不能恢复为虚构历史；新轮次保内部ID，外部旧ID不变 |
| 举报历史 | 原表未存当时正文、明确action/处理时间时，只补可确定关联审计，不能猜 |
| 活动历史 | 缺历史规则时保留缺失标记；已领取件迁档不重放奖励 |
| 提现历史 | 保原ID/金额/状态/处理人/时间/原因，不能迁移成新申请重新扣款、退款或假造真实出款 |

## 7. 表与数据库对象盘点口径

上述主要表名不是当前所有DDL对象的数量声明。实施时以当前冻结源码/迁移版本和本地 catalog 对照：

- 用户与运行域：身份、邮箱可选组件、会话、account_management/contact phones、作品/人设、素材、对话/消息、生成、provider执行和租约、导入/旧素材、能力策略。
- 产品域：审核/创作者/举报/参与的C执行兼容记录、账户安全、商品/订单/权益、收益/提现、活动/邀请/CDK/签到、社交/收藏/工单/事件、看板/权重、原操作和幂等。
- billing域：wallets、entries、executions、prices及函数、约束和序列。供应商采购成本另属技术范围，不复制到B。
- Business目标域：五类案卷/申请轮次、必要尝试/回执、持久投递、存档素材清单；不建用户、钱包、工单镜像。
- 迁移版本、sequence、CHECK/UNIQUE、部分索引、函数和账号权限必须一起核验。新增 account-beta、provider observed usage、procurement 等增量已使历史“85张表”口径失效，不能据旧数量跳过新结构。

## 8. 盘点来源与验收衔接

源码根为 `xyuno-backend/services/xinyuzhou-api/`。本清单由worker按实际路由、业务和数据层盘点，采用以下依据：

| 范围 | 主要定位 |
|---|---|
| 路由边界 | `src/api/router.ts`、`src/api/route-policy.ts`、`src/api/resources/controller.ts`、`src/api/product/*-routes.ts`、`src/api/product/operations-admin.ts`、`src/api/admin/control.ts`、`src/api/voices/controller.ts` |
| 内容与审批 | `src/business/product/operations.ts`、`operations-admin.ts`、`src/business/works/service.ts`；`src/data/repositories/product-operations*.ts`、`assets.ts`；`src/data/schema/tables.ts` |
| 账号和运营 | `src/business/auth/{email,invitations}.ts`、`src/business/product/{accounts,core,operations,operations-admin,commerce,dashboard,dispatch,social}.ts`；认证API及runtime组合根 |
| 财务 | `src/business/product/commerce.ts`、`operations-admin.ts`、`operations.ts`；`src/data/repositories/product-operations-admin.ts`；`backend/billing/002_billing.sql` |
| 最新结构 | `src/data/schema`及`backend/migrations`，包含account-beta、provider-observed-usage、procurement增量，逐schema迁移清单 |
| 旧对照和历史测试 | 原`xyuno`对应backend/product/auth代码；`docs/records/server-split/ROUTES.md`、`operations-dual-db-20261118/MATRIX.md`、`full-data-endpoints-20261117/final-endpoints` |

后续每个接口必须落到原输出、DB结果、审计/事件、权限/租户、幂等、事务和HTTP故障用例。列表中的“保留C”也要回归，不因不搬表而免测；清单未覆盖的新增路由应先归属再切换，不允许用旧75条通过替代全量验收。
