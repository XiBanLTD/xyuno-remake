# PG13 不分页的增长集合：调查与设计（2026-12-28）

用户 2026-12-28 决定“需要加上”，并授权为此改变响应结构。本文记录 7 个集合的现状、调用方、旧版对照、设计和实施结果。路径中 `xinyuzhou-api` 指 `xyuno-backend/services/xinyuzhou-api/src`，`service-admin` 指 `xyuno-backend/services/service-admin-server/src`。行号取自 2026-12-28 的 `mark` 分支。

增长量级是按代码约束推算的上界，不是生产实测：生产数据库不可访问，本地没有真实规模的数据。

## 1. 共同设计

- **兼容优先**：保留原字段名和元素结构；只新增可选参数和响应字段。没有参数时按默认上限返回，默认值取各集合的典型数量的数倍。
- **参数**：只返回一个集合的接口用 `limit` 和 `cursor`，响应里加 `next_cursor`（字符串或 `null`）和 `has_more`（布尔）。对象里嵌套子集合的接口（工单详情、`/profile`）用带前缀的 `message_limit`/`message_cursor`、`facts_limit`/`facts_cursor`，响应字段为 `messages_next_cursor`、`messages_has_more`、`facts_next_cursor`、`facts_has_more`。
- **游标**：一律是最后一条（或最早一条）记录的 `id`，不编码时间戳。`timestamptz` 在 PG 里是微秒精度，经 Node `Date` 会丢到毫秒，把时间戳放进游标会让翻页重复或遗漏。按 `(created_at, id)` 排序的集合，数据层用 `(created_at, id) <(>) (SELECT created_at, id FROM … WHERE id = $游标 AND <范围>)` 取得边界；游标记录不在范围内时业务层返回 400 `invalid_pagination`。
- **错误**：`limit` 不是 1 到上限的十进制整数（`1e1`、`0x10`、`1.5` 都拒绝）、`cursor` 超过 160 字符，或按 `(created_at, id)` 排序的集合里游标指向不存在的记录，一律 400 `invalid_pagination`，与 `business/product/values.ts` 的 `pagination()` 同码同风格；空字符串的 `limit=`、`cursor=` 按未传处理。按 `id` 排序的集合（记忆、画像）不查游标是否存在，未知游标只会得到空页。service-admin 沿用自己的错误风格（`/api/access` 为 400 `{error:{message}}`，service-connections 为 400 `INVALID_CONFIG`）。
- **方向**：按时间追加的日志类集合（工单消息、候选）取“最近 N 条”，元素在页内仍按时间升序，`next_cursor` 指向更早的一页；按 `id` 或最近创建倒序的目录类集合（记忆、分享、画像）沿原排序向后翻页。
- **默认上限与最大值**：工单消息 100/100，候选 100/100，记忆 200/200，分享 100/100，画像 200/200，service-connections 的 certificates/diagnostics 100/100，`/api/access` 仅传参时生效，默认 50，最大 100。
- **不改业务计算**：凡内部计算依赖全量的读取（`enabledMemories`、`recentMessages`、Job 里的 `memories`/`profiles`、案卷归档的 SQL 函数 `archive_support_review`），保持原查询，不走分页。
- **索引**：现有索引见各节。缺索引的集合在 product 迁移 v19 补（见 2.8）。
- **V4**：`xyuno-v2` 目前没有任何通往 v1 的链路（`V4_INTEGRATION_RESEARCH_20261221.md` 第一节结论 3），不是这些接口的调用方。2026-12-29 方向变更后也不会接入；将来 v1 玩家端（[差距清单](V4_FEATURES_ON_V1_GAP_20261229.md) A1）调用这些接口时按本文分页参数实现。

## 2. 逐集合

### 2.1 工单消息

| 项 | 内容 |
| --- | --- |
| 方法与路径 | 用户端 `GET\|PATCH /api/v1/support/tickets/:id`；管理端 `GET /admin/v1/product/tickets/:id`（`/api/v1/support/tickets/:id/messages` 是 POST，只写入一条） |
| 读取代码 | 用户端 `business/product/operations.ts:137-153`（`ticketDetail`，`lockOwnedTicket` 在第 139 行带 `FOR UPDATE`，GET 与 PATCH 都执行），消息查询 `data/repositories/product-operations.ts:119-122`；管理端 `business/product/operations-admin.ts:361-372`，查询 `data/repositories/product-operations-admin.ts:326-328` |
| 当前响应 | 工单行字段加 `messages: [...]`，按 `created_at, id` 升序，全部返回；元素含 `id, ticket_id, author_id, author_role, text, attachments, created_at` |
| 调用方 | business-admin：`src/live/domains/support/ticket-conversation.tsx`（详情、实时事件后整页刷新）、`ticket-messages.tsx`（渲染）。xyuno-client（已暂停）：`SupportAssistant.vue`、`AccountAppeal.vue`、`ProductHub.vue` 读 `messages` 渲染会话。脚本与测试：`tools/business-v0-local/support-flow.mjs`、`verify-support-user-http.ts`、`deploy/versions/verify-support-write.mjs`、`xyuno-business-admin/scripts/live-api.integration.ts`，xinyuzhou-api 的 `support-workflow`、`support-attachment-isolation`、`operations-commerce` 等测试。案卷转发 `api/cases/support.ts:29-30` 取管理端详情再交给 `ensureSupport`，该方法只读 `status`、`id`、`review_attempt_id`，不读 `messages`。案卷归档在数据库函数 `archive_support_review` 里自己读消息，不经此接口 |
| 业务层依赖全量 | 否。消息只用于输出 |
| 旧版 | `fddef8b7` 同样不分页：`services/xinyuzhou-api/backend/product/operations.mjs:340,881`，`ORDER BY created_at,id` |
| 增长量级 | 每条 ≤4000 字，无条数上限；关闭后可重新打开，一张工单可累积数百条，每条另带最多 6 个附件 id。典型 <30 条 |
| 索引 | `product_ticket_messages_ticket (ticket_id)`（迁移 0016）可定位到单张工单，页内排序只涉及该工单的行；迁移 v19 补 `(ticket_id, created_at, id)` 使最近 N 条免排序 |
| 设计 | 最近 N 条，`message_limit`（默认 100，1–100）、`message_cursor`（更早一页的边界消息 id）；响应新增 `messages_has_more`、`messages_next_cursor`（该页最早一条的 id，没有更早则 `null`）。PATCH 返回的详情同样默认最近 100 条 |
| FOR UPDATE | 用户端 GET 的 `FOR UPDATE` 是旧行为（Q10），**本次不改锁**。分页后锁仍随每次详情读取（含翻页）取得 |
| 实施 | 见 4 |

### 2.2 会话候选

| 项 | 内容 |
| --- | --- |
| 方法与路径 | `GET /api/v1/conversations/:id/candidates`；同一读取还出现在 `GET /api/v1/conversations/:id/view`（`candidates` 字段，`candidates=all` 为默认，`latest` 走另一条只取最后一轮的查询） |
| 读取代码 | 路由 `api/resources/controller.ts:9,53`；`business/resources/service.ts:54`；`business/conversations/service.ts:576-584`（`candidates`、`#candidateList`），`view` 在第 104-117 行；查询 `data/repositories/conversations.ts:291-294`（`message_candidates` 联 `messages` 取 `active`，按 `created_at, id` 升序）；`runtime/resources.ts:60` |
| 当前响应 | `{ items: [...] }`，元素是 `message_candidates` 整行（含 `content`、`state_snapshot`）。`view` 里的 `candidates` 同形 |
| 调用方 | xyuno-client（已暂停）`services/business.ts:356` 只调用 `view?candidates=latest`（不受影响）；`store.ts:2264` 的 `/candidates` 是 POST 任务。无管理端调用。测试：`tests/endpoints/core-conversations.test.mjs`、`split/route-characterization-modules.test.ts` |
| 业务层依赖全量 | 否。`selectCandidate` 单条读取（`conversations.candidate`），不依赖列表 |
| 旧版 | 同样不分页（`conversations/service.mjs:985`） |
| 增长量级 | 每次重新生成追加一行，行里带完整回复文本和状态快照；候选只在会话级联删除，不会清理。长会话上千行 |
| 索引 | `message_candidates_anchor (conversation_id, anchor_message_id, created_at, id)` 可定位会话但不能按 `(created_at, id)` 排序；迁移 v19 补 `(conversation_id, created_at, id)` |
| 设计 | 最近 N 条，`limit`（默认 100，1–100）、`cursor`（更早一页的边界候选 id）；`items` 页内升序，响应新增 `has_more`、`next_cursor`。`view?candidates=all` 同样默认最近 100 条并带这两个字段，不新增参数；`candidates=latest` 不变 |

### 2.3 记忆

| 项 | 内容 |
| --- | --- |
| 方法与路径 | `GET /api/v1/conversations/:id/memories` |
| 读取代码 | `business/resources/service.ts:52`；`business/conversations/service.ts:382-388`；查询 `data/repositories/conversations.ts:163-166`（`ORDER BY id`） |
| 当前响应 | `{ items: [...] }`，`conversation_memories` 整行 |
| 调用方 | xyuno-client `store.ts:1385` 读取 `items` 并**整体覆盖**本地该会话的记忆（`services/business.ts:610,625` 是写入）；测试 `core-conversations.test.mjs`、`migration/server.integration.mjs`、`inference-media.integration.mjs` |
| 业务层依赖全量 | 否（本接口）。但**保存存档**（`business/conversations/service.ts` 的 `save`）把全部记忆写进快照，仍走保留的全量查询 `memories`，不受分页影响。写入前的上下文预算用 `enabledMemories`（只取启用的，第 136-139 行），Job 用 `jobs.ts:127-128`，导出用 `workspace.ts:38`，均不走本接口 |
| 旧版 | 同样不分页（`conversations/service.mjs:635`） |
| 增长量级 | 启用的记忆受上下文预算（`validateFixedContext`）约束，但停用的、Job 自动写入的没有上限 |
| 索引 | `conversation_memories_conversation (conversation_id, id)`（迁移 0016）已覆盖 |
| 设计 | 沿 `id` 升序向后翻页：`limit`（默认 200，1–200）、`cursor`（上一页最后一条的 id）。默认 200 高于预算约束下的启用数量，客户端整体覆盖的行为在实际规模内不变；超过 200 条时客户端会只看到前 200 条，这一点在 4 的“已知影响”里列出 |

### 2.4 分享

| 项 | 内容 |
| --- | --- |
| 方法与路径 | `GET /api/v1/conversations/:id/shares`（`GET /api/v1/shares/:id` 是单个分享详情，不是集合） |
| 读取代码 | `api/conversations/product.ts:11-16`；`business/conversations/product.ts:36`；`data/repositories/conversations-product.ts:14` |
| 当前响应 | `{ items: [{ id, title, created_at }] }`，`created_at DESC`，无 `id` 兜底；只含当前账号、有效分享 |
| 调用方 | xyuno-client `ConversationPanel.vue:561` 只 POST；`ProductHub.vue` 只读单个分享。测试 `core-conversations.test.mjs`、`migration/conversations.integration.mjs` |
| 业务层依赖全量 | 否 |
| 旧版 | 同样不分页，也无 `id` 兜底（`conversations/product.mjs:28`） |
| 增长量级 | 每次分享一行，无条数上限；列表只返回三个小字段，单行很小，上千条也只有几十 KB。真正的增长压力是缺索引（见下） |
| 索引 | `conversation_shares` 只有主键，列表对全表顺序扫描；迁移 v19 补 `(account_id, conversation_id, created_at DESC, id DESC)` |
| 设计 | `created_at DESC, id DESC` 向后翻页：`limit`（默认 100，1–100）、`cursor`（上一页最后一条的 id，数据层查其 `(created_at, id)` 作边界，边界记录不限 `active`，分享在翻页期间被撤回不会让游标失效）。补 `id DESC` 只影响同一时间戳的相对顺序 |

### 2.5 画像（profile facts）

| 项 | 内容 |
| --- | --- |
| 方法与路径 | `GET /api/v1/profile`，返回里的 `facts`。**`/api/v1/profile/facts` 没有 GET**：`api/resources/controller.ts:32` 只对 `profile/facts/:id` 的 POST/PATCH/DELETE 路由，`readLists` 里也只有 `/profile`，因此没有单独的列表接口可分页 |
| 读取代码 | `business/resources/service.ts:44`；`business/accounts/service.ts:24-26`；`data/repositories/accounts.ts:19-21`（`status <> 'deleted'`，`ORDER BY id`） |
| 当前响应 | `{ settings, revision, facts: [...] }`，`facts` 为 `id, account_id, category, fact, source_message_ids, status, revision, updated_at` |
| 调用方 | xyuno-client 的个人资料页读取；测试 `tests/endpoints/core-conversations.test.mjs`、`application-tasks.test.mjs`。Job 与推理读取 `account_profiles` 用 `jobs.ts:130` 和 `resources.ts:30`（只取 `confirmed`），不经本接口 |
| 业务层依赖全量 | 否 |
| 旧版 | 同样不分页（`backend/api.mjs:714`） |
| 增长量级 | Job 在会话总结时自动推断新增事实（`data/repositories/jobs.ts:304` 写入 `account_profiles`，旧版 `jobs/service.mjs:1774`），用户可停用但不能清除已推断的记录；每条 ≤1000 字，随使用时长持续增长 |
| 索引 | `account_profiles` 只有主键，按 `account_id` 对全表顺序扫描；迁移 v19 补 `(account_id, id)` |
| 设计 | 沿 `id` 升序向后翻页：`facts_limit`（默认 200，1–200）、`facts_cursor`（上一页最后一条的 id）；响应新增 `facts_has_more`、`facts_next_cursor`。`settings`、`revision` 不变 |

### 2.6 service-admin `GET /api/access`

| 项 | 内容 |
| --- | --- |
| 读取代码 | `service-admin/api/app.ts:223-230`；`business/application-access-read.ts:7-32`；`data/application-sk-repository.ts:30-36`（`listApps`、`listDevices`、`listAccounts` **没有 ORDER BY**，顺序取决于堆物理顺序） |
| 当前响应 | `{ accounts: [...], applications: [...], devices: [...] }`，三个集合都是全量；PG8 之后每个集合一次批量补查（11 条语句） |
| 调用方 | xyuno-service-admin：`features/module-page.tsx:133` 用同一次读取渲染“代理商”“应用”“SK”三个页面，在浏览器里过滤分页；`features/access-dialog.tsx:64,84` 读取全量作选择项，并在写入结果未知时用 `confirmedByRead` 靠重新读取证明结果；`client-launch.tsx:34` 是 POST。business-admin 经代理 `/platform-api/access`（测试 `request-clients.characterization.test.ts:663`）。Python 旧控制面对照：`tools/business-v0-local/legacy-control-plane.py`、`tests/helpers/http-contract-oracle.py`，用 `http-contract`、`access-read-characterization` 测试固定 |
| 业务层依赖全量 | 是。上述两个前端用法都要全量；写入结果未知时的对账只能靠完整列表 |
| 旧版 | Python 控制面同样返回全量 |
| 增长量级 | SK 数量“不限”（`PLAN.md`），设备与 key 随客户增长到万级，响应同时带每台设备的 key 列表 |
| 设计 | **默认行为不变，与 Python 对照一致**。仅在传参时分页：`GET /api/access?collection=accounts\|applications\|devices&limit=N&cursor=ID`，响应只含该集合，`{ <collection>: [...], has_more, next_cursor }`，按 `id` 升序（`ORDER BY id`，键集游标 `id > $cursor`），`limit` 默认 50、1–100；`limit` 或 `cursor` 缺 `collection`、`collection` 非法均 400。每页只对该页的 id 做批量补查。`application_id` 查询（`/api/access?application_id=`）不变 |
| 前端 | 初版不改；2026-12-28 用户要求后已接入，见第 6 节 |

### 2.7 service-connections certificates / diagnostics

| 项 | 内容 |
| --- | --- |
| 先定位 | 有两处：一是 `GET /service-connections/certificates` 与 `/diagnostics` 列表接口；二是每个 Client 视图内嵌的 `certificates`、`diagnostics` 数组 |
| 读取代码 | 列表：`service-admin/business/service-connections.ts:319-322` → `business/connection-onboarding.ts:9-11` → `data/service-connections.ts:24-26`（`SELECT … FROM platform.service_connection_assets WHERE kind=$1 ORDER BY created_at DESC, id DESC`）。内嵌：`business/connection-clients.ts:93,96,223,452,472`（`unshift` 追加） |
| 当前响应 | 列表 `{ items: [...] }`，所有环境的该类全部资产；内嵌数组随 Client 的 `state` 存放 |
| 调用方 | 列表接口：只出现在 business-admin 的代理白名单 `live/infra/proxy-routes.ts:10`，两个前端页面都不调用，测试 `communication-onboarding.test.ts`、`certificate-delivery.test.ts`。内嵌数组：`packages/admin-ui/src/communication/clients.tsx:31-50,280` 用 `find(cert => cert.id === currentId)` 找当前数据/控制证书，依赖整个数组 |
| 业务层依赖全量 | 列表接口：否。内嵌数组：是（`connection-clients.ts:93,96` 用 `some` 去重，UI 靠 id 查找当前证书） |
| 旧版 | 列表接口为 remake 新增（Node 技术 API），无 Python 对照；内嵌数组同 |
| 增长量级 | 每次诊断/证书操作追加一条，由操作员手动触发并受幂等键约束，量小；列表跨所有环境和 Client，随时间单调增长 |
| 索引 | `service_connection_assets` 当前没有 `(kind, created_at DESC, id DESC)` 索引；资产总量是人工操作量级，不在本项补 |
| 设计 | 列表接口：`limit`（默认 100，1–100）、`cursor`（上一页最后一条的 id，数据层取其 `(created_at, id)` 作边界），响应新增 `has_more`、`next_cursor`。内嵌数组**不改**：UI 逻辑依赖整个数组，量级受人工操作限制，列为跳过项 |

### 2.8 迁移 v19

product 迁移 v19（`0019-growing-collection-indexes.sql`）新增四个索引：`product_ticket_messages (ticket_id, created_at, id)`、`message_candidates (conversation_id, created_at, id)`、`conversation_shares (account_id, conversation_id, created_at DESC, id DESC)`、`account_profiles (account_id, id)`。沿用 0016/0017 的做法：迁移 SQL、`manifest.ts`、`schema/tables.ts`、`scripts/migrated-table.mjs`。`CREATE INDEX` 在组件事务里执行，会短暂阻塞对应表写入，上线前先跑迁移（与 0016 相同）。

## 3. 提交

| 集合 | 提交 | 内容 |
| --- | --- | --- |
| 调查与设计 | `25c4e287` | 本文 |
| 索引 | `a7c5257d` | product 迁移 v19，四个索引与迁移测试 |
| 工单消息 | `d501e5ad` | 用户端与管理端详情；`tests/endpoints/growing-ticket-messages.test.mjs` |
| 会话候选 | `0e821b5b` | `/candidates` 与 `view?candidates=all`；`growing-conversation-candidates.test.mjs` |
| 记忆 | `2ae8500d` | `/memories`；`growing-conversation-memories.test.mjs` |
| 分享 | `08a486fc` | `/shares`，补 `id DESC` 兜底；`growing-conversation-shares.test.mjs` |
| 画像 | `173d7e36`、`4e5a8469` | `/profile` 的 facts；后者补 `profile()` 默认参数并更新直连仓储的测试 |
| `/api/access` | `9d84d6d9` | 可选分页；`service-admin-server/tests/access-pagination.test.ts` |
| certificates/diagnostics | `2d618c79` | `tests/connection-assets-pagination.test.ts` |
| 工单前端 | `dca5dd14` | business-admin 对话“加载更早的消息” |
| 端点用例合并 | `7309eb44` | 五个端点用例合并为 `growing-collections.test.mjs` 顺序执行 |

## 4. 实施结果与已知影响

- 默认行为的变化只有两类：一是 `candidates`、`shares`、`memories`、`facts`、工单 `messages`、证书和诊断列表超过各自默认值时不再返回全部（见第 1 节的默认值）；二是响应多了 `has_more`/`next_cursor`（或带前缀的同义字段）。字段名、元素结构、排序（除分享补了 `id DESC` 兜底）不变。
- 工单详情的 `FOR UPDATE` 未改，翻页读取同样会取锁。
- xyuno-client（已暂停）：`/memories` 读取后会整体覆盖本地该会话的记忆，超过 200 条时只会看到前 200 条；其余调用点（`view?candidates=latest`、`/shares` 只 POST、工单详情读 `messages`）在默认值内不受影响。本次没有修改 xyuno-client。
- `/api/access` 的前端：初版未改，2026-12-28 用户要求后已改用分页，见第 6 节。
- service-connections 的 Client 视图里内嵌的 `certificates`、`diagnostics` 数组未分页：UI 用 id 在整个数组里找当前数据/控制证书，量级受人工操作限制。
- 工单消息的前端有“加载更早的消息”；候选、记忆、分享、画像在管理端没有调用方，无前端改动。
- 没有补 `service_connection_assets (kind, created_at DESC, id DESC)` 索引：资产总量是人工操作量级，`LIMIT` 下的排序可以忽略。

### 验证

测试在本机回环库上运行，命令前缀见任务记录。基线失败来自 `BACKEND_ARCHITECTURE_TODO.md` 的记录。

| 项 | 结果 |
| --- | --- |
| xinyuzhou-api `bun run test` | 106/106 通过 |
| `bun run test:endpoints` | 56 个测试，54 通过，2 失败，正是基线的 HTTP core 与 authentication HTTP。新增的 34 个分页用例在内 |
| `bun run test:all` | 387 个测试，381 通过，失败的是基线 6 项中的 5 项（500 simultaneous business reads、business verification history、customer ordering、procurement account、review facets），pilot tenant 这次通过 |
| xinyuzhou-api `bunx tsc --noEmit` | 无错误 |
| service-admin-server `bunx tsc --noEmit` | 只有 `tests/service-api-catalog.test.ts` 的 `rootDir` 错误，与本次无关 |
| service-admin-server `bun run test` | 147 个测试，138 通过，9 失败，全部是环境项：Linux ffmpeg 与 flock 容器、预览与上传依赖的 ffprobe、Pillow、Node 26 不支持对 `node_modules` 做类型剥离导致的 control 独立监听（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`）、`app_drafts` 表缺失的完整控制面用例，以及 `service-api-catalog`（在 `a582de3a` 的干净工作区里同样失败） |
| 与本次直接相关的 service-admin 用例 | `access-pagination`、`access-read-characterization`、`access-clients-statement-count`（PG8 的 11 条语句）、`connection-assets-pagination`、`connection-pagination`、`connection-clients`、`http-contract`、`application-sk` 全部通过 |
| business-admin `bun run test`、`bun run build` | 164 个文件、1,147 个测试通过；构建通过 |

`test:endpoints` 在本机会随机出现 `too many clients`（`53300`，每次不同的无关用例）：`XYUNO_TEST_CASE_ARCHIVE=1` 时端点 fixture 共用本机 5432 的 PostgreSQL。五个分页用例最初是五个并行的 `.test.mjs`，加重了这种随机失败，已合并为 `growing-collections.test.mjs` 顺序执行（提交 `7309eb44`）。

## 5. 疑似旧问题（只记录，未改）

- `GET /api/access` 的 `listApps`、`listDevices`、`listAccounts` 默认没有 `ORDER BY`，顺序取决于物理存放；Python 控制面对照依赖这个顺序，所以默认路径保持原样。
- 用户端工单详情的 GET 也取 `FOR UPDATE` 行锁（Q10），每次翻页同样加锁。
- `message_candidates` 只在会话删除时级联清理，回溯后被隐藏的候选仍占行，长会话的行数只增不减。
- 记忆的停用与自动写入没有条数上限，只有启用的记忆受上下文预算约束。
## 6. service-admin 前端接入 `/api/access` 分页（2026-12-28 用户要求）
默认无 `collection` 的响应不变（Python 对照与 business-admin 代理不受影响）。前端改用分页后不再读取全量。
### 6.1 后端补充（`b38e0d71`）
仍只在带 `collection` 时生效，新增的可选参数与响应字段：
| 项 | 内容 |
| --- | --- |
| `q` | 名称、编号的子串搜索，不区分大小写，`strpos(lower(列), lower($q))`，不是 `LIKE`，`%`、`_`、引号按字面处理。账号搜 `name`、`id`；应用搜 `name`、`id`、`dealer_id`；设备搜 `name`、`id`、`app_id`。去首尾空白，最长 80 个字符 |
| 筛选 | `disabled=0\|1`（所有集合）、`role=dealer\|superadmin`（只用于 accounts）、`dealer_id`（applications、devices）、`app_id`（只用于 devices）。用于不适用的集合、值非法或超过 256 个字符时 400 `invalid_field` |
| `ids` | 逗号分隔，最多 100 个，每个 1–256 个字符，空段 400 `invalid_field`。按编号取记录，已删除或不可见的不返回，用于写后核实和名称映射 |
| `total` | 分页响应新增，是同一代理商范围与同一 `q`、筛选、`ids` 条件下的行数，不受 `cursor` 影响；与页面行来自同一组 `WHERE`（`countAccess` 与 `listApps`、`listDevices`、`listAccounts` 共用条件片段） |
| 权限 | 代理商范围仍先于筛选：`dealer_id`、`ids` 指向别人的记录只会得到空结果，不是 403 |
| 错误码 | 仅 `GET /api/access`：`collection`、`limit`、`cursor` 错误返回 400 `invalid_pagination`，筛选错误返回 `invalid_field`，响应为 `{error:{code,message}}`；其余 `/api` 错误仍只有 `message`（Python 对照）。没有 `collection` 时 `q`、`disabled`、`role`、`dealer_id`、`app_id`、`ids` 与其他未知参数一样被忽略（旧行为，例如 `?dealer_id=b` 仍返回全量，`readonly-views-http` 固定了这一点）；`limit`、`cursor` 缺 `collection` 仍是 400 |
测试 `tests/access-pagination.test.ts`：翻页不重不漏（每页 1、7、13、37、100 与默认 50）、搜索与 total 逐页一致（含 `%`、`_`、引号）、精确筛选与组合、`ids`、代理商隔离、非法参数与错误码、缺 `collection` 时忽略。
### 6.2 前端（`1567e3b4`、`b9a9636d`）
| 位置 | 做法 |
| --- | --- |
| 代理商、应用、SK 三页 | `module-page.tsx` 的 `cursorPaged`。按 id 游标翻页，每页条数是项目默认 `defaultTablePageSize`（10），可选 10–50，不用后端默认 50。游标链随 `q`、已停用、角色、所属应用和每页条数变化重置；页码选择只列已取得游标的页，总页数来自 `total` |
| 搜索、筛选 | 搜索框停顿 350 ms 后进服务端，搜索范围收窄为名称与编号（原先是整行 JSON 文本）；列筛选「已停用」「角色」是两值多选，选满等于不筛；所属应用筛选传 `app_id`。改变条件回到第 1 页，总数对应同一条件。排序只对本页（排序按钮的名称标注「本页」），不再冒充全量排序 |
| 空页回退 | 删除末页最后一行后刷新得到空页时自动回到上一页 |
| 状态 | 加载、读取失败（保留错误提示，不显示为空）、无匹配与暂无记录分开 |
| 选择控件 | `access-picker.tsx`：搜索框加下拉，每次最多 50 项，提示总数；当前值不在结果里时按 `ids` 单独读取名称。用于「所属应用」筛选、创建应用的所属账号、创建与编辑 SK 的绑定 APP（仅启用的，并限同一代理商） |
| 写后核实 | `access-dialog.tsx` 的 `verificationTarget`：权益、停用、配置应用、删除应用、配置 SK、删除 SK 只读被写记录（`ids=<id>&limit=1`）。删除按「响应里有该集合列表且没有此 id」判断，其余按原比较。创建与轮换口令没有可证明的目标，原来也无法证明，现在直接给出原提示，不再请求。结果未知时仍禁止重复提交、禁止关闭，处理见 `FRONTEND_REQUEST_CLIENTS.md` |
| 工作台 | `workspace.tsx`：代理商、应用、设备的数量与启用数量取 `limit=1` 的 `total`，共 6 次请求；排行对象的名称按编号批量读取（应用、设备各一次，100 个一批，最多前 500 个，其余显示原编号） |
测试：`src/tests/access-pagination.test.tsx`（翻页带游标、搜索回到第 1 页并按条件计数、条数改变丢弃游标、列筛选在服务端、末页删空回退、无匹配、读取失败、按应用筛选与 id 读取、对话框只读一页、选项失败不能提交、写后核实只读一条）；`workspace-source.test.tsx` 改为分页读取。
### 6.3 验证
| 项 | 结果 |
| --- | --- |
| service-admin-server `bun run test` | 147 通过 7 失败，与基线同名（Linux flock 两例、ffprobe、Pillow、预览真实 PG、管理 HTTP 上传、`control-http` 的 Python 对照），Python 对照的 `access-read-characterization`、`http-contract`、`access-clients-statement-count`、`readonly-views-http`、`application-sk` 通过 |
| service-admin-server `bun run check`、`bun run build` | 通过 |
| xyuno-service-admin `bun run test`、`bun run build` | 24 个文件 113 个测试通过；构建通过 |
### 6.4 已知影响
- 页面搜索不再匹配整行的任意字段（例如应用配置里的文字、权益数值），只匹配名称、编号和归属编号。
- 总数每次翻页都会重新计数（一条 `count(*)`）。
- 工作台排行名称最多查前 500 个对象，更多时显示编号。
- 没有做浏览器视觉与键盘验收：只有 jsdom 测试覆盖，页面外观（搜索框与下拉的并排排版）未在真实浏览器检查。

