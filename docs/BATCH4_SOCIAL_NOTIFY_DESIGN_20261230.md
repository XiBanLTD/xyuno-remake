# 批 4 社交、通知、徽章、客服：实施设计（2026-12-30）

依据：[V4 功能差距清单](V4_FEATURES_ON_V1_GAP_20261229.md)第 6 节批 4（G1、G2、G3、G4、F3、H1、H2、B2）；[玩家端接 v1 设计](PLAYER_WEB_ON_V1_DESIGN_20261229.md)第 3.2、3.4 节与 8.8.2（评论）、9.2（互动消息与客服）；[批 2](BATCH2_WALLET_BILLING_DESIGN_20261229.md)的账本与限时批次、[批 3](BATCH3_PAYMENTS_DESIGN_20261229.md)的支付核对工单域（本批的"带奖励通知"工单域照它做）。V4 取自 `8c08553`，只读（`git -C /Users/markqin/xb-project/xyuno-v2 show 8c08553:<path>`）。本文先于代码提交，按第 12 节分步实施，每步一个 commit。实施记录与验收表在第 13 节追加。

路径约定：`api/` 指 `xyuno-backend/services/xinyuzhou-api/src/`；`ddl/` 指同服务 `backend/`（迁移在 `ddl/migrations/`，Business 案卷库迁移在 `ddl/migrations/business/`）；`ba/` 指 `xyuno-business-admin/src/`；`pw/` 指 `xyuno-player-web/apps/player-web/src/`。

## 1. 范围与不变量

做：

| 编号 | 内容 |
| --- | --- |
| G1 | 评论回复（`parent_id`）、评论点赞、删主评隐藏整楼（回复不擦除）、可见范围在分页前判断、作品评论数按可见范围计；评论读取按时间倒序（修正随机 UUID id 造成的顺序问题） |
| G2 | 互动消息逐条已读 `read-items`、收件箱 `view=summary`、事件行带 `read_at`、事件类别补齐（点赞、收藏、关注、评论、系统）；活跃上报附最新事件序号 |
| G3 | 系统通知：指定账号或全部正常账号；可附永久通用电量、限时通用电量、会员天数；领取截止时间；带奖励批次一个批次一张工单，批准后才写通知，领取在 Client 事务内入账一次 |
| G4 | 客服附件按消息核权读取；工单与回复可带页面、视口与诊断摘要 |
| F3 | 徽章：运营创建、编辑、删除、发放、收回；玩家最多佩戴 3 个；评论行带佩戴的徽章 |
| H1、H2 | Business Admin 新页「徽章」「系统通知」；「系统通知」批次进工单中心（来源「通知发奖」） |
| B2 | 邮箱找回密码（`reset-code`、`reset-password`）、发信尝试记录 |

不做，并在第 13 节如实列出：

| 项 | 原因 |
| --- | --- |
| 客服 MP4 视频附件、专用 WebP 上传与七天预览（`support_pending`） | v1 素材管线只收图片，标准化与引用、审计、清理都按图片实现（`api/business/assets/`）；视频要改共享素材类型，影响生成送审与溯源，超出本批。附件继续走通用 `POST /assets`，读取改为按消息核权 |
| 未登录反馈收件箱 | 未登录请求没有租户，K5 的租户隔离无法成立；待决 |
| 注销后用原邮箱重注册、账号调试模式、`registration_invite_exclusions` | 前者要改 `email_accounts` 的释放与注册身份规则，并影响批 2、3 的邀请去重；后者在 v1 没有对应的隔离测试进程约定。均不改注册与登录既有流程；待决 |
| 客服小助手 | 批 6（C6） |

不变量（测试逐条证明）：

1. 迁移只追加：product 组件新增 v23–v27，email 组件新增 v7，Business 案卷库新增 0051。不改已应用 SQL 与 `0001-catalog.json`；新增列带默认值或可空，已存评论、事件、工单行不被改写。现有账本函数与批 2、3 的函数、表不动；领取奖励复用批 2 的 `billing.credit` 与 `issue_timed`，以确定性操作号入账。
2. 现有接口的请求与响应只增不减：评论读取保留原字段（`id`、`account_id`、`text`、`author_name`、`created_at`、`mentions`、`status`），新增字段；没有回复与点赞时，主评论列表与原来相同，只是顺序按时间。
3. 评论、点赞、已读、徽章佩戴、领取都在一个事务里完成；写入口按账号加锁或唯一键去重，重放返回原结果，不重复计数、不重复入账。
4. 账号隔离：读写评论、已读、领取、附件只认当前账号；管理端读写按租户收窄，跨租户仅平台超级管理员。被停用或注销账号的评论、点赞、徽章不出现在他人可见范围，注销时清理本批新增的个人数据。
5. 带奖励的通知在工单批准前不写入任何收件人事件，因此领取不可能先于批准；工单结论未被 Client 确认时，Business 保持"结果未知"待核对，不显示已发送。
6. 新增服务间 API 都登记在 `packages/xinyuzhou-service-rules/src/service-apis.ts`，部署时需在 Service Admin「服务间通信 → 授权」补勾（第 9 节）。

## 2. 迁移

product 组件，文件在 `ddl/migrations/`，在 `data/migrations/manifest.ts` 的 `increments.product` 注册，文件名前缀与版本一致。

### 2.1 v23 `0023-comment-replies-likes.sql`（G1）

| 对象 | 内容 |
| --- | --- |
| `product_comments.parent_id` | `text REFERENCES product_comments(id)`，可空。已有行为空，即主评论 |
| `product_comment_parent` | `(parent_id) WHERE parent_id IS NOT NULL` |
| `product_comments_timeline` | `(target_type,target_id,created_at DESC,id DESC)`，评论时间倒序分页用 |
| `product_comment_likes` | `(comment_id → product_comments, account_id → accounts, created_at)`，主键 `(comment_id,account_id)`；同一账号对一条评论只算一次 |

### 2.2 v24 `0024-event-reads.sql`（G2）

`product_event_reads(account_id → accounts, seq → product_events ON DELETE CASCADE, read_at)`，主键 `(account_id,seq)`。已有的类别回执 `product_event_receipts` 不动：一条事件已读 = 落在某个回执水位之下，或有逐条已读行。

### 2.3 v25 `0025-badges.sql`（F3）

| 对象 | 内容 |
| --- | --- |
| `product_badges` | `id`、`tenant_id`（空为全局）、`name`、`icon`、`color`、`revision`、`created_by`、`created_at`。`UNIQUE NULLS NOT DISTINCT (tenant_id,name)`；`icon` 六选一，`color` 五选一（V4 同值） |
| `product_badge_grants` | `account_id`、`badge_id`、`slot`（1–3，空为未佩戴）、`granted_by`、`granted_at`。主键 `(account_id,badge_id)`，`UNIQUE (account_id,slot)` |
| `product_badges_holders` | `(badge_id)` |

保留徽章 `system_creator`（创作者标记）不属运营管理，沿用 V4 的 `managed_badge` 拒绝；v1 没有创作者标记发放，本批不自动写入。

### 2.4 v26 `0026-notice-batches.sql`（G3）

| 对象 | 内容 |
| --- | --- |
| `notice_batches` | 通知批次。`id`、`tenant_id`、`account_id`（申请人，运营身份编号，**不是**账号外键；案卷表以此列保存申请人）、`title`、`text`、`reward`（`none`／`general`／`timed_general`／`membership`）、`evidence`（jsonb：`points`、`plan`、`days`、`deadline`、`audience`、`expected`、`ids_digest`）、`status`（`sent`／`pending`／`approved`／`rejected`）、`conclusion`、`reason`、`reviewed_by`、`sent_count`、`created_at`、`decided_at` |
| 触发器 | 提交后的 `evidence`、`reward`、`title`、`text`、`tenant_id`、`account_id` 不可改，结案后的状态与结论不可改，不可删除 |
| `notice_claims` | `(event_seq → product_events, account_id, claimed_at, operation_id)`，主键 `event_seq`，`operation_id` 唯一：领取以事件序号为键，只入账一次 |
| 案卷挂接 | `CREATE OR REPLACE FUNCTION capture_case_archive()`：以 0003 的定义为底，只增加一处——案卷域 `notice_grant` 的租户取 `r->>'tenant_id'`（申请人是运营身份，不是账号，原 `SELECT … INTO STRICT` 会失败）。再建 `AFTER INSERT`、`AFTER UPDATE` 两个触发器，条件 `reward<>'none'`，参数 `'notice_grant'`；不带奖励的通知不进工单 |

事件 `system_notice`：`product_events(kind='system_notice', resource_id=批次号)`，沿用 V4 的部分唯一索引 `(resource_id,account_id) WHERE kind='system_notice'`（本迁移建，不存在则创建），同一批次对同一账号只有一条。

### 2.5 v27 `0027-ticket-context.sql`（G4）

`product_ticket_messages.context jsonb`，可空，只存 `{page,viewport,diagnostics}`（总长 ≤4000 字符）。已有行为空。

### 2.6 email v7 `0007-email-delivery-attempts.sql`（B2）

`email_delivery_attempts(id, email_key, purpose, generation, issued_at, attempted_at, state, provider_*)`，与 V4 同形，加 `purpose`（`register`／`reset`）。`email_challenges` 不改：找回密码用另一把键（`key('reset-email', email)`），与注册验证码分开，互不能冒用。

### 2.7 Business 案卷库 `business/0051-notice-grant-orders.sql`（G3）

照 `0050-payment-review-orders.sql`：`case_files_domain_check` 与 `workflows_check` 放宽到包含 `notice_grant`；重定义 `ensure_review_order` 与 `attach_work_order`（以 0050 为底，域列表加 `notice_grant`）。`data/cases/migrations.ts` 追加文件名。

## 3. G1 评论

接口（Client `/api/v1`，写操作要求 `Idempotency-Key`，原有路由保持）：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /catalog/works/:id/comments?parent=&focus=&cursor=&limit=` | `limit` 默认 20、最大 100；无 `parent` 列主评论，有 `parent` 列该主评论下的回复；`focus` 定位一条评论（不可见返回 404）。返回 `{total, items, next_cursor}` |
| `POST /catalog/works/:id/comments` | 原 `{text, mentions}` 保持，新增 `parent_id`、`mentioned_account_id`。回复只能回复主评论（`invalid_parent`），主评论与回复属于同一作品、状态正常、作者可用且未被读者屏蔽 |
| `DELETE /catalog/works/:id/comments/:comment_id` | 只能删本人评论，置 `deleted`；原 `DELETE /social/comments/:id` 保持 |
| `POST、DELETE /catalog/works/:id/comments/:comment_id/like` | 点赞与取消；对他人评论的新点赞写事件 `comment_like` 给评论作者；重放不重复写事件、不重复计数。返回 `{liked, like_count}` |

可见范围（取 V4 `visibleWorkComments`）：评论 `status='active'`、作者账号 `active`、读者与作者无屏蔽；回复还要求其主评论同样可见。删除或隐藏主评论使整楼退出列表与计数，回复行本身不擦除（回退可恢复）。同一表达式用于列表、总数、回复数、点赞与删除前的锁定，保证"分页前判断"。

排序：V4 按 `created_at DESC, id DESC`。v1 原先按 `id` 升序，id 是 `comment_<随机 UUID>`，所以页内与页间顺序不是时间。改为同样的时间倒序，游标是 `created_at` 与 `id` 的键集游标（`base64url(JSON)`，≤160 字符），不是 V4 的偏移量，因此翻页期间有新评论插入或删除不会重复或遗漏。**只改读取排序与游标，不改已存数据**；旧格式游标（单个 id）返回 400 `invalid_pagination`，页面重新从第一页读。帖子评论（`/social/posts/:id/comments`）V4 没有改，保持原排序。

作品评论数：目录卡片的 `comment_count` 与互动接口的 `comments` 改用同一可见表达式，不含已删主评论下的回复、已注销作者、已屏蔽作者。带读者视角（卡片读取已有读者账号）。

评论行字段：原字段加 `comment_id`、`nickname`、`avatar`、`parent_id`、`replies`、`like_count`、`liked`、`can_delete`、`is_author`（作品作者）、`is_creator`、`badges`（佩戴中的徽章，最多 3 个）、`mentioned_nickname`、`parent_excerpt`。

提及：`mentioned_account_id` 必须是同作品可见评论的作者（V4 同），经原 `allowContact` 校验；事件仍是 `mention`／`comment`，payload 加 `parent_id`。

注销：`eraseComments` 之外，同事务删除该账号的评论点赞与徽章佩戴。

## 4. G2 互动消息

- 类别（V4 同集合）：`all`、`likes`（点赞、收藏、评论点赞）、`like`、`collection`、`collection_follow`、`follows`、`comments`、`system`。现有 `likes`、`follows`、`comments`、`system` 的成员不变，新增的事件类型 `comment_like` 归入 `likes`；没有历史事件受影响。
- `POST /social/events/read-items {seqs, category}`：1–100 个序号，只写属于本账号且属于该类别的事件，`INSERT … ON CONFLICT DO NOTHING`；返回 `{read_count}`（本次新写入行数）。重放返回 0，未读数不重复递减。
- 事件行 `read_at`（布尔）与未读计数都把逐条已读与类别水位合并判断：水位以下或有逐条行即已读。
- `GET /social/inbox?view=summary`：不读线程，返回 `{unread:{类别:数}, event_cursor}`；不带 `view` 的返回不变（`threads` 加类别未读）。
- 活跃上报：`POST /account/activity` 与 `/presence` 的响应附 `event_cursor`（账号最新事件序号），玩家端据此判断是否要读未读。
- 逐条已读行随事件级联删除；账号注销的 `events` 擦除已涵盖。

## 5. F3 徽章

玩家：`GET /badges` 返回已持有徽章（`id,name,icon,color,slot`，按佩戴位再名称排序）；`POST /badges {ids}` 设置佩戴（≤3 个不同，须均已持有，否则 409 `badge_missing`），账号行加锁，一次清空再按序写位。

运营（经 Business 受托转发，Client 路径 `/admin/v1/product/badges`）：

| 动作 | 说明 |
| --- | --- |
| `GET ?account_id=` | 列徽章与持有人数；带账号时标注该账号是否已持有。运营按租户收窄：非超级管理员只见全局与本租户徽章 |
| `POST {action:'create'｜'edit'｜'delete'｜'grant'｜'revoke', …}` | 校验同 V4：名称 1–12 字且无控制字符，`icon`、`color` 取枚举，`edit`、`delete`、`grant`、`revoke` 带 `id` 与 `revision`，`revision` 不符 409 `revision_conflict`；`grant`、`revoke` 带 `account_id`，目标账号须在运营租户内；`system_creator` 拒绝 |

权限：`product.badge.manage`（`actor.permissions` 或 `capabilities` 含此串），超级管理员默认拥有；与积分发放相同的授权方式，不随"管理员"自动获得（K10）。发放与收回要求 `Idempotency-Key` 并写 `product_admin_audit`，**详情**（徽章、账号、动作、操作人）写入审计的详细记录（`auditDetailed`），收回不删历史。同一发放重复提交只留一行。

## 6. G3 系统通知

**不带奖励**（`reward:'none'`）：超级管理员（或持 `product.notice.send` 的运营）直接发。Business Admin 经受托命令 `POST /admin/v1/product/notices`，Client 在一个事务里：校验受众、取事件排序锁（与 `ProductService.event` 相同的 `product:event-order`）、一次插入收件人事件、核对 `expected` 与实际人数一致（V4 `audience_changed`，不一致整体回滚）、写批次行（`status='sent'`，不进工单）与审计。

**带奖励**：同一请求带 `reward`（`general`／`timed_general`／`membership`）与对应参数。Client 只写批次行（`status='pending'`），**不写任何事件**；触发器把它作为案卷域 `notice_grant` 送 Business，Business 按已发布流程建工单（流程来源 `notice_grant`，动作 `send_notice`，流程未配置为 `unconfigured`，不绕过）。工单批准后 Business 经现有案卷决定通道执行 `POST /admin/v1/product/notice-batches/:id/decision`（`{conclusion:'approved'｜'rejected', reason, work_order_revision}`）：

- `approved`：在一个事务里重新校验受众人数（`expected` 与现在不符则 409 `audience_changed`，批次保持待定，工单显示失败，运营重新申请）、写收件人事件、批次置 `approved`，`sent_count` 记人数。
- `rejected`：批次置 `rejected`，不写事件。
- 同一决定重放返回原结果，不同结论 409；决定缺回执时 Business 按"结果未知"待核对（沿用工作流 `reconcile`）。

受众、奖励与参数校验取 V4（`notices.mjs`）：标题 ≤80、正文 ≤1500；`all:true` 且 `ids` 为空，或 `all:false` 且 `ids` 为 1–500 个不重复账号；电量 1–1,000,000 点，限时电量不超过批 2 权益策略里 `timed_general` 的持有上限；会员档位取批 2 权益策略的 `tiers`，天数 1–3660；`deadline` 须晚于当前且奖励非 `none`。受众只含运营租户内 `product_status='active'` 的账号（`all` 即该租户全部正常账号；跨租户只限超级管理员指定 `tenant_id`，一个批次只含一个租户，因为案卷与工单按租户归属）。

**领取** `POST /commerce/notices/claim {id}`（`id` 为批次号）：账号行加锁，取本账号该批次的 `system_notice` 事件行加锁。批次须为 `sent` 或 `approved`（待定与被驳回的批次没有事件，天然领不到）；已领取返回原结果；超过 `deadline` 返回 409 `notice_expired`。入账用操作号 `notice:<事件序号>`：`general` 走 `billing.credit`，`timed_general` 走批 2 `issue_timed`（`full` 语义同 V4：超过持有上限整体拒绝，`partial` 不用），`membership` 走批 3 已有的会员权益写入（冻结值，操作号相同前缀）；成功后同一事务写 `notice_claims`。账本以操作号去重，`notice_claims` 以事件序号去重，双保险；账本成功而回执丢失的重试按同一操作号读回，不再入账。

事件行 `payload` 不改写（V4 把 `claimed_at` 写进 payload；这里不改事件，领取状态读 `notice_claims`），`GET /social/events` 的 `system_notice` 行返回时补 `claimed_at`。

Business Admin：
- 页面「系统通知」（内容管理分组）：受众（账号 ID／昵称搜索与"全部正常账号"）、标题、正文、奖励、截止时间；提交前显示可发送人数，二次确认（`expected`）；下面是发送历史（批次、时间、受众、奖励、状态、已领取人数）。无奖励的提交即发送，带奖励的提交后提示"已提交审批"，在工单中心「通知发奖」来源里审批。
- 工单中心：来源「通知发奖」，详情只读展示标题、正文、奖励、受众人数、截止；决定区「批准发送」「驳回」，驳回必填原因。

## 7. G4 客服附件

- `GET /support/attachments/:id?ticket_id=&message_id=[&content=1]`：同时要求 `ticket_id` 与 `message_id`，核对（一条 SQL 内）：工单属于当前账号；消息属于该工单；消息 `attachments` 含该素材；`asset_references(kind='support', resource_id=message, account_id)` 存在；素材 `ready`。任何一项不符一律 404 `not_found`，不区分原因。默认返回签名 URL，`content=1` 返回字节。现有 `/assets/:id/content` 保持。
- 工单与回复的请求体新增可选 `page`（≤300 字符）、`viewport`（≤40）、`diagnostics`（对象，序列化后 ≤3000 字符，只含标量与短数组），存入 `product_ticket_messages.context`。管理端读工单消息时一并返回；案卷证据沿用消息行，不另建结构。`conversation_id`、`charge_entry_id`、`card_snapshot` 仍不接受（批 2、6）。
- Business Admin「客服工单」：消息显示附件数量与"页面信息"折叠区，附件按需加载（读 `tickets/:id/assets/:asset`，原接口）。

## 8. B2 找回密码

- `GET /auth/capabilities` 的 `password_reset` 改为在非仅登录模式下为 `true`，并带 `reset_code_digits: 6`。
- `POST /auth/reset-code {email}`：按 V4——只给 `active` 账号发码；应答不披露邮箱是否已注册（总是同一句话）；6 位码，5 分钟有效，60 秒后可重发（重发使旧码失效），连续输错 3 次须重新获取；沿用注册的限流桶（邮箱、IP、全局）。验证码键与注册验证码分开。发信结果写 `email_delivery_attempts`。
- `POST /auth/reset-password {email, code, password}`：码正确且账号 `active` 时更新密码哈希，**撤销该账号全部浏览器会话**，账号与数据保留；码错、过期、已用同一错误信息。`loginOnly` 环境两个入口都拒绝。重放返回同一错误（码已使用）。
- 注册验证码的发送也记录尝试，`purpose='register'`；注册与登录的行为不变。

## 9. 接口与授权汇总

玩家端（登录后）新增：评论回复、点赞、删除（第 3 节）、`read-items`、`inbox?view=summary`、`GET|POST /badges`、`POST /commerce/notices/claim`、`GET /support/attachments/:id`；认证：`reset-code`、`reset-password`。

管理端（Client `/admin/v1/product`，Business 转发为 `/internal/v1/business-admin/product`）：

| 路径 | 方法 | 说明 | 服务间 API id（新增） |
| --- | --- | --- | --- |
| `/badges` | GET、POST | 徽章读取与管理 | `b2c.badges` |
| `/notices` | GET、POST | 通知受众查询、历史、发送 | `b2c.notices` |
| `/notice-batches/:id/decision` | POST | 工单批准或驳回带奖励批次 | `b2c.notice-batches.decision` |

**部署需补授权**：在 Service Admin「服务间通信 → 授权」为 Admin → Client 方向勾选上面三项，否则「徽章」「系统通知」页与通知发奖工单的决定被节点拒绝。同时需要为发送通知、管理徽章的运营身份授予 `product.notice.send`、`product.badge.manage`（超级管理员默认拥有）。两项授权都在 Platform 管理身份侧，本批不改 service-admin-server。

## 10. 玩家端

按批 1 记录里"deferred"的入口打开：

| 入口 | 变化 |
| --- | --- |
| 评论 | 回复、点赞、@ 提及、"回复 @昵称"摘要、总数、按时间倒序、通知里点评论定位（`focus`）、删除；`services/v1-comments.ts` 改为读 V4 字段 |
| 互动消息 | 逐条已读（`read-items`）、摘要视图、类别恢复为 V4 的集合；`services/v1-unread.ts` 去掉按类别各读一条的探测 |
| 徽章 | `GET|POST /badges`，个人页佩戴；评论行显示 |
| 系统通知 | 通知列表显示奖励与"领取"，截止时间与已领取状态；领取成功刷新钱包 |
| 客服 | 附件按消息读取；页面、视口、诊断摘要随工单提交 |
| 找回密码 | 登录页「忘记密码？」，6 位码；`capabilities.password_reset` 为真时显示 |
| 不开放 | 客服小助手（批 6）、未登录反馈（待决）、视频附件（待决） |

`v1Features.badges`、`noticeClaim` 改为 `true`，并补测试断言。

## 11. 测试计划

| 层 | 用例 |
| --- | --- |
| 迁移 | `tests/migration/social-migrations.integration.mjs`：从 v22 库灌评论、事件后升级到 v27，行数、`max(id)`、已存评论与事件内容不变；重复执行不变；空库安装全部版本；`capture_case_archive` 对原五个案卷域输出与升级前相同 |
| 评论 | 回复只能回主评论；删主评论整楼退出列表与计数而回复行保留；被屏蔽或已注销作者不可见；点赞重放不重复计数与事件；并发 20 个同账号点赞只一行；时间倒序、键集游标逐页读完不重复不遗漏；旧格式游标 400；`focus` 不可见 404；评论数与列表一致 |
| 互动消息 | 逐条已读写入一次、重放 `read_count=0`；跨类别、他人事件序号不写；未读数 = 类别水位以上且无逐条行；`view=summary` 不读线程；`event_cursor` |
| 徽章 | 权限、`revision` 冲突、重复名称、租户收窄、发放重放一行、收回、佩戴 ≤3 与 `badge_missing`、审计详情；注销清理 |
| 通知 | 无奖励发送与人数不符回滚；带奖励只写批次不写事件；案卷进入 Business、工单批准后写事件、驳回不写；领取并发 12 次账本一条、`notice_claims` 一条；过期；永久、限时、会员三种；待定与被驳回批次领取 404；决定重放与冲突；跨账号、跨租户领取 404；注销后不可领取 |
| 客服 | 附件按消息读取：他人工单、别的消息、未引用素材、未绑定引用全部 404；`context` 长度限制；旧工单读取不变 |
| 找回密码 | 只给 active 账号发码但应答一致；码有效期、重发、3 次输错；重置后旧会话失效、新密码可登录；`loginOnly` 拒绝；发信尝试记录 |
| 服务间 | `service-apis` 目录含三项且路径与路由一致 |
| Business Admin | 「徽章」「系统通知」页测试（关闭守卫、提交中、结果未知）、工单域「通知发奖」展示与决定；`bun run test`、`bun run build` |
| 玩家端 | typecheck、build、单元；集成对真实本地 Client（回复、点赞、逐条已读、徽章、领取、附件、找回密码）；E2E 评论、通知领取 |

回归基线沿用批 3：`test:all` 失败 6、`test:endpoints` 失败 2。

## 12. 分步

| 步 | 内容 |
| --- | --- |
| 4-0 | 本文 |
| 4-1 | v23 与评论回复、点赞、删除计数、时间排序（G1） |
| 4-2 | v24 与逐条已读、摘要、类别（G2） |
| 4-3 | v25 与徽章、受托命令、审计、服务间目录（F3） |
| 4-4 | v26、Business 0051、通知批次、工单域、领取、服务间目录（G3） |
| 4-5 | v27 与按消息读取附件、工单上下文（G4） |
| 4-6 | email v7 与找回密码、发信记录（B2） |
| 4-7 | Business Admin「徽章」页（H1） |
| 4-8 | Business Admin「系统通知」页与工单域「通知发奖」（H2） |
| 4-9 | 玩家端打开入口 |
| 4-10 | 验收记录与差距清单 |

实施记录、验收表、偏离与待决在本文后续章节追加。
