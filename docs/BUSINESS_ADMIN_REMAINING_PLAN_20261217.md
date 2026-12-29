# 业务管理端剩余增强方案（需接口或决策）

2026-12-17 ｜ 方案稿，待确认后分项实施 ｜ 前置：组件提升 P1/P2 与列表状态写入地址已在本地 `mark` 提交（`c0c6b860`…`f1ecf79d`）。

## 实施状态（2026-12-18）

9 项均已按 §11 的建议值在本地 `mark` 实施，未部署、未做浏览器验收。部署前须执行 business 迁移 0034、0035；service-admin-server 依赖本地 `xinyuzhou-api` 副本，拉取后需在该目录 `bun install`。

| 项 | 结果 | 与方案的差异 |
| --- | --- | --- |
| 1 计数 | `work-orders/counts`、`announcements/summary` 及前端数量 | 无 |
| 2 编号查找 | 前端复用工单详情、账号摘要与售价读取 | 未新增 `lookup` 接口：服务端只会串联同样的读取；兑换码未纳入 |
| 3 悬停预览 | `accounts/:id/summary`、HoverCard | 无 |
| 4 已读持久化 | 迁移 0034、`notices`、`notices/read`，保留 180 天 | 消息列表另增 `event`、`q` 服务端筛选，避免本页筛选冒充全量 |
| 5 管理员操作 | 改用户名、签发密码设置凭据、撤销全部会话 | 停用/启用未新增接口：服务管理端「代理商与权益」已有原 `disable_dealer` 操作，且会影响代理商同步权限，业务端只显示状态并指向原入口 |
| 6 时间口径 | 选项 A，页面标注 | 无 |
| 7 处理时限 | `sla_hours`、`due_at`、`due_soon`/`overdue` 队列与计数 | 工作台“近期到期”未做，使用工单队列 |
| 8 定时发布 | `schedule`/`unschedule`，唯一调度器每分钟执行 | 无 |
| 9 告警订阅 | 迁移 0035、订阅与站内告警消息，默认全部类别 R4 | 以已读时间点记录告警已读，不逐条记录 |

本文覆盖前端单独无法完成的 9 项。每项给出现状（含源码位置）、接口与数据设计、前端改动、权限与异常处理、验证方式和需要确认的问题。路径中 `API` 指 `xyuno-backend/services/xinyuzhou-api`，`ADMIN` 指 `xyuno-backend/services/service-admin-server`，`FE` 指 `xyuno-business-admin/src/live`。

后端实施遵守 `xyuno-backend/AGENTS.md`：目标状态：路由只在 API 层匹配 `input.path`，业务层只依赖 Repository/UoW 端口，数据层不编排；旧接口的校验顺序、事务、幂等与权限不变，新能力以新增接口提供。接口约定沿用 `{code,data,message}`、请求编号与 Idempotency-Key，超时按结果未知处理。

### 现状差距（路由匹配）

2026-12-18 核对。路径前缀 `API/src`。当前路由匹配分散在 API 层的 if 链、各控制器、组合根（`runtime/`）和业务层；收回计划见 `docs/BACKEND_ARCHITECTURE_TODO.md` P4（T14–T17）。

| 序 | 位置 | 匹配方式 | 所在层 | TODO |
| --- | --- | --- | --- | --- |
| 1 | `api/router.ts:202–383` `routeInner`；`:131–167` `createAdminIngress`；`:169–198` `createAdminDispatcher`；`:385–405` 用量记录 | 串行 if：`===`、`startsWith`、正则、`split('/').filter(Boolean)`；`:193` 按 `startsWith('/admin/v1/product')` 选 product 或 control；末尾依次交给 product、voices、conversationExtra、resources，各自返回 `undefined` 表示“不归我” | API 层，但不是有序表，405 与未匹配由各分支自行决定 | T14（`routeInner` 与 `createAdminDispatcher` 已改为有序表，`29599d6c`；`createAdminIngress` 前置检查与用量记录包装保持原样） |
| 2 | `api/voices/controller.ts:13–58`、`api/resources/controller.ts:5–81`、`api/admin/control.ts:14–31`、`api/auth/invitations.ts:16–26`、`api/announcements.ts:5` | 控制器内部再匹配一次：去 `/api/v1` 或 `/admin/v1` 前缀和一个末尾斜杠后用 `===`、正则或分段数组 | API 层，路由表在控制器里，router 看不到 | T15 ✅ 五个控制器已改为有序表（邀请码 `cce285f7`、公告 `b5025f8c`、control `5f299b51`、voices `852521a3`、resources `f7b5a1f1`；路由表仍在控制器内，`router` 经 `voices.handle` 等入口调用） |
| 3 | `runtime/application.ts:320–326` `executeAdmin`、`dispatchAdmin` | 组合根用 `announcementPath.test(input.path)` 截走公告，再按 `input.method !== 'GET'` 套案卷请求 | 组合根 | T15 ✅ 公告截走逻辑已收回 `api/announcements.ts`（`b5025f8c`）；`dispatchAdmin` 按 GET 套案卷请求仍在组合根 |
| 4 | `runtime/v0-creators.ts:37–99` `handle`；`api/cases/workflows.ts:23` `isWorkflowPath` | 去一个末尾斜杠后 `===`、`includes`、`startsWith` 和正则 | 组合根；`src` 内无调用方 | T15 ✅ 匹配表已移到 `api/cases/v0-creator-routes.ts`（`92db7880`）；`createV0Creators` 在 `src` 内无调用方，但 `deploy/versions/runtime/orders.ts` 与 `tools/business-v0-local` 在用，已核查保留（第 10 项） |
| 5 | `api/product/admin-operation-routes.ts` `adminRoute`/`adminReadOperation`/`adminWriteOperation`；入口表 `api/product/operations-admin.ts` `adminRequest`；业务层 `business/product/operations-admin.ts` `adminHandle`/`adminRead`/`adminWrite` | API 层按读写正则筛一次，再由 `adminRoute` 按原 if 链顺序的有序表解析出请求类别、读写操作名和路径参数（`parts` 取值、`/prices`、工单回执、统计账号、cdk claims/revoke）；业务层按操作名执行，原始 `method`/`path` 仍传入用于幂等指纹与审计标签 | API 层；业务层不再解析路径 | T16 ✅（端口 `f03bea33`，外层 `15b78e35`，直接读取 `0fec3383`，资源类 `5a2d6af2`，计费与价格 `22a7cf1b`，目录看板账号与未匹配 `dd2d8bfb`；特征测试 `d560a123`、`d571ccfe`、`4e54befd`）；`runtime/product-operations-admin.ts` 的 `contentProvenancePath` 截走仍在组合根 |
| 6 | `api/business-admin-routes.ts` `createBusinessAdminRoute`、`accountsChangedBy`、`createBusinessAdminEntry`（原 `runtime/business-admin.ts` 的 `route`、`requestAfterCommand`、`route()`） | 按原顺序的有序表：约 25 个前缀判断决定本地处理或转发，审批网关正则为 `approvalDecisionPath`；命令后刷新哪个账号由纯函数 `accountsChangedBy` 判定；入口先截走提示词集成再交给 ingress | API 层；组合根只构造服务并注入 | T17 ✅（`14b8c284`，特征测试 `f24c0433`） |
| 7 | `api/business-admin-routes.ts` `registerBusinessListenerRoutes`；`api/cases/archive-listener.ts:39–56` | Express 固定两条 `app.post`，其余路由由 `registerBusinessListenerRoutes` 按原调用顺序挂到同一个 app；`:54–55` 的 404 和错误处理覆盖全部挂载路由；Express 默认路由规则（大小写不敏感、容忍末尾斜杠）不变 | API 层 | T17 ✅（`4a706030`，特征测试 `d0640b46`；审核监控观测器 `monitor.request` 的接线没有测试覆盖） |
| 8 | `api/route-policy.ts:5–19` `ownsHttpPath`；`api/review-http.ts:168–256` `adminListener` | 归属按 `startsWith` 判断；adminListener 用 Express 默认路由（大小写不敏感、非严格）加手写 `externalPath` | API 层，但与 router 规则不同 | 无单列 TODO |

T13 已用特征测试锁住当前行为（`2ec17c9d`、`405f7311`、`c7302b06`、`926940e7`、`18e3fe95`，`API/tests/split/route-characterization-*.test.ts`）：第 1、2 行由 router 与 modules 测试覆盖，第 4 行由 v0-creators 测试覆盖，第 6 行由 business-admin 测试覆盖，第 8 行由 adminListener 与 business-admin 测试覆盖，`createAdminDispatcher` 由 dispatch-admin 测试单独覆盖。T16、T17 另补 `route-characterization-business-admin-paths`、`-business-admin-local-audit`、`-case-listener`、`-operations-admin` 四个测试文件（第 5 行入口表、第 6 行命令后刷新与前缀边界、第 7 行监听器挂载路由已覆盖）。以下仍未被直接覆盖：第 3 行 `executeAdmin` 的组合顺序（router 测试注入桩）、第 5 行业务层 `parts[0]` 分派（只锁了 `adminRequest` 入口表，T16 未迁移该部分）。

### T13 发现的疑似旧问题（1、2、3、4、5、6、7、8、9、11 已在 D3 修复，10 核查后确认不是死代码，保留）

T13 各 commit 只有标题行，下表依据测试注释与代码整理，来源用 1212 对照点 `fddef8b7` 的 `services/xinyuzhou-api/backend` 核对。

| 序 | 问题 | 位置 | 来源 |
| --- | --- | --- | --- |
| 1 | `POST /v1/models`、`GET /v1/chat/completions` 不被拒绝：通用分支按 `'/api/v1'.length` 截掉 7 个字符，以 `els`、`t/completions` 进入 resources | `api/router.ts:298–302,383`；测试 `router.test.ts:308` | 继承（`api.mjs:258,293,365`） **✅ 已修**：`8cca666b`（D3，用户 2026-12-28 授权）；`POST /v1/models`、`GET /v1/chat/completions` 返回 404 |
| 2 | voices 路径含 `%ZZ` 时 `decodeURIComponent` 抛 URIError，无人映射，返回 500 | `api/voices/controller.ts:36,46,52,58`；`modules.test.ts:87` | 继承（`voices/service.mjs:163–181`） **✅ 已修**：`2e85086f`（D3）；返回 400 `invalid_voice_id` |
| 3 | `createAdminDispatcher` 的 product 前缀无分段边界，`/admin/v1/productivity` 进 product | `api/router.ts:193`；`dispatch-admin.test.ts:38` | 继承（`api.mjs:195`） **✅ 已修**：`4891e80a`（D3）；`/admin/v1/productivity` 交给 control |
| 4 | control 写操作先查 Idempotency-Key 再判方法，HEAD/PUT 无 key 返回 400 而非 405 | `api/admin/control.ts:23–24`；`modules.test.ts:184` | 继承（`admin/control.mjs:199,203`） **✅ 已修**：`26a67afc`（Q13 批 2，D3）；`/capabilities` 只接受 GET、POST，`/capabilities/{id}` 只接受 PATCH，其余方法不论是否带 key 一律 405 并带 `Allow`；方法正确但缺 key 仍是 400 |
| 5 | 运营路径表对 GET/POST/PATCH 以外的方法返回 `undefined`，最终 404 而非 405 | `api/product/operations-admin.ts:30–31`；`modules.test.ts:319` | 继承（`product/operations.mjs:591–596`） **✅ 已修**：`b1889090`（Q13 批 3，D3；依赖写方法表 `cd3abefe`）；路径命中读模式、写方法表或专用分支但方法不被接受时返回 405 并带 `Allow`，路径都不命中仍是 404 |
| 6 | business-admin 归属判断的 `/admin/v1/product` 无分段边界，`/admin/v1/productivity` 被转发到 `/internal/v1/business-admin/productivity` | `api/route-policy.ts:18`；`business-admin.test.ts:105` | remake 新引入（1212 无 business-admin 角色） **✅ 已修**：`92a68fee`（D3）；传输层 404 |
| 7 | `/integrations/v1/prompts` 归属无分段边界，而 `promptIntegrationPath` 有边界；`/integrations/v1/promptsx` 落入运营入口，要求运营凭据，并被转发为 `/internal/v1/business-adminions/v1/promptsx` | `api/route-policy.ts:7`、`api/prompt-integration.ts:5`、`api/review-http.ts:117`；`business-admin.test.ts:380` | remake 新引入 **✅ 已修**：`92a68fee`（D3）；传输层 404 |
| 8 | adminListener 的 `/internal/v1/model-prices/%ZZ` 返回通用 500，应为客户端错误 | `api/review-http.ts:195`；`admin-listener.test.ts:350` | remake 新引入 **✅ 已修**：`f58d1e0b`（D3）；返回 400 `invalid_model` |
| 9 | adminListener 内 Express 路由大小写不敏感、容忍末尾斜杠，而同一 listener 的手写前缀（model-prices 等）区分大小写 | `api/review-http.ts:186,194`；`admin-listener.test.ts:90,342` | remake 新引入 **✅ 已修**：adminListener `12548f1f`、案卷监听器 `639c877d`（Q13 批 8、9，D3）；两个监听器都区分大小写并容忍一个末尾斜杠，model-prices 去掉一个末尾斜杠后取模型名，空名返回 404；moderation-listener 未改 |
| 10 | `createV0Creators` 在 `src` 内无引用，只有特征测试调用 | `runtime/v0-creators.ts:20` | remake 新引入 **✅ 已核查，保留**（T13-10，本次文档回写）：它不是死代码，只是 `xinyuzhou-api/src` 之外的入口在用。`deploy/versions/runtime/orders.ts:2,6` 经发布包的 `vendor/xinyuzhou-api/src/runtime/v0-creators.ts` 创建 v0 工单运行时（`deploy/versions/runtime/Dockerfile` 的 `orders` 角色）；`tools/business-v0-local/work-orders-server.ts:3,6` 与 `verify-creator-lost-response.ts`、`verify-report-lost-response.ts` 本地运行与失败注入验证；`deploy/versions/record-release.mjs:12` 把该文件列为发布输入；`tools/business-v0-local/README.md:118` 说明入口名保留历史命名，现在承接 creator 与 report 两域。`api/cases/v0-creator-routes.ts` 只被它使用，随之保留。没有删除任何文件，也没有改动代码；原先「src 内无引用」的判断只看了 `xinyuzhou-api/src`，没有查部署目录与 tools。 |
| 11 | v0 工单前缀 `(?:\/|$)` 后不限制，`/work-orders//` 先同步旧部署（外部调用）再由工单服务返回 404 | `api/cases/workflows.ts:23`、`runtime/v0-creators.ts:84`；`v0-creators.test.ts:85` | remake 新引入 **✅ 已修（范围缩小）**：`960b5244`（Q13 批 10，D3）；`/work-orders//` 不再先同步旧部署，返回 404；Business 管理端运营路径与 adminListener 内部路径映射对含 `//` 的路径返回 404。control、technical 角色已有的 `/admin/v1//providers/`、`/admin/v1//capabilities` 冗余斜杠别名由 `entries.test.ts`、`route-characterization-modules.test.ts` 锁定，保留 |

### T16 发现的疑似旧问题（五条均已在 D3 修复）
迁移 operations-admin 业务层分派时，特征测试在改前代码上固定了下列行为，均继承自原 `operations.mjs` 的路径分派；Q13 已逐条修复，见各行。
| 序 | 问题 | 位置 | 来源 |
| --- | --- | --- | --- |
| 1 | 列表类读取只看第一段：`GET /catalog/{id}`、`/activities/{x}`、`/prices/{x}`、`/dashboard/{x}`、`/invite-policy/{x}` 忽略后续段，返回整张列表或总览，不是详情，也不报 404 | `business/product/operations-admin.ts` `adminRead`；`tests/migration/operations-admin-catalog-dashboard.integration.mjs`、`operations-admin-billing.integration.mjs` | 继承 **✅ 已修**：`ab8536b7`（Q13 批 5，D3）；多余路径段返回 404 `not_found`「运营接口不存在。」，`/billing/request`、`/dashboard/settings`、`/invite-policy/records` 保留 |
| 2 | 除下架、看板设置、账号外，写操作不检查方法：`PATCH /reviews/{id}/decision` 与 POST 等价，`PATCH /cdk` 等价于创建 | `adminWrite`、`cdk-admin.ts` `writeCdk`；`operations-admin-resources.integration.mjs` | 继承 **✅ 已修**：`cd3abefe`（Q13 批 4，D3）；入口表按路径限定写方法，错误方法返回 405 并带 `Allow`，不进业务层、不写幂等记录；决定类路径保留 POST、PATCH |
| 3 | 下架原因 `text(reason, …, true).trim()` 后的 `reason_required` 判空不可达（`text` 已拒绝纯空白，返回 `invalid_field`） | `adminWrite` 下架分支；`operations-admin-resources.integration.mjs` | 继承 **✅ 已修**：`2fb22eeb`（Q13 批 7，D3）；纯空白原因返回 400 `reason_required`「请填写下架原因。」，之后才做长度与类型校验 |
| 4 | 业务层对未知写路径抛 404，但准入表不会放行，只有直接调用服务才能到达；未知读路径回落目录列表而不是 404 | `adminRead` 末尾、`adminWrite` 末尾；`operations-admin-unmatched.test.ts` | 继承 **✅ 已修**：读路径 `ab8536b7`（Q13 批 5）已改为 404；写路径本来就是 404，入口表现在对错误方法返回 405（`cd3abefe`、`b1889090`） |
| 5 | 工单写操作的第三段只认 `ensure-review`、`decision`，其他段都按回复处理（准入表只放行 `messages`） | `adminWrite` 工单分支；`admin-operation-routes.test.ts` | 继承 **✅ 已修**：`8be60546`（Q13 批 6，D3）；第三段只认 `messages`、`ensure-review`、`decision`，其他值返回 404 |
## 0. 总览与建议顺序

| 序 | 项目 | 类型 | 后端改动 | 规模 | 需确认 |
| --- | --- | --- | --- | --- | --- |
| 1 | 工单与公告状态页签计数 | 接口 | 2 个只读接口，无表结构变更 | 中 | 计数口径（§1.4） |
| 2 | 命令面板按编号查找 | 接口 | 1 个只读接口 | 中 | 支持的对象（§2.4） |
| 3 | 账号悬停预览 | 接口 | 1 个只读接口 | 小 | 是否新增依赖 `@radix-ui/react-hover-card` |
| 4 | 消息已读持久化 | 接口 + 表 | 1 张表、2 个接口 | 中 | 保留期限（§4.4） |
| 5 | 管理员账号操作 | 接口 + 前端 | 第一步只用现有接口；第二步新增停用/启用 | 中 | 是否授权在 ADMIN 新增接口（§5.4） |
| 6 | 安全审计时间口径 | 决策 | 视决定，可能为 0 | 小 | 选项（§6.3） |
| 7 | 工单处理时限（SLA） | 决策 + 接口 | 流程配置增加字段、列表增加队列 | 大 | 计时规则（§7.3） |
| 8 | 公告定时发布 | 决策 + 接口 + 调度 | 文档字段、2 个接口、调度任务 | 大 | 范围（§8.4） |
| 9 | 告警订阅 | 决策 + 接口 + 表 | 订阅表、接入消息中心 | 中 | 渠道（§9.3） |

建议先做 1–5（不改业务流程，只读或独立写入），再按决策结果做 6–9。每项一个独立 commit，后端与前端分开提交；同一功能的前后端提交相邻。

---

## 1. 工单与公告状态页签计数

### 1.1 现状

- 工单列表 `GET product/work-orders` 为游标分页，不返回 `total`（`API/src/business/cases/workflows.ts` `orders()`，`API/src/business/list-sort.ts`）。
- 队列条件集中在 `API/src/data/cases/workflows.ts` 的 `queues` 映射（team、available、mine、unassigned、exception、completed、focused、priority、await_detection），`handled`／`reviewed` 由 `history` 事件按操作人与北京时间日期筛选。
- 已有 `GET product/work-orders/summary` 只按来源统计未结的 team/mine/available/unassigned/exception，不受当前筛选影响，不含 completed、focused 等。
- 公告列表 `GET product/announcements` 已返回所选状态的 `total`（`API/src/data/announcements/repository.ts`），没有各状态的计数。
- 举报列表由 Client 提供（`API/src/api/product/operations-admin.ts` 转发），本方案不涉及。

### 1.2 接口

**`GET /admin/v1/product/work-orders/counts`**

- 查询参数与列表相同，去掉 `queue`、`cursor`、`limit`、`sort`：`domain, source, tenant_id, states, conclusions, activity_date`。
- 返回：
  ```json
  { "counts": { "team": 12, "available": 3, "mine": 2, "exception": 1, "completed": 40,
                "unassigned": 0, "handled": 5, "reviewed": 4 },
    "as_of": "2026-12-17T08:00:00.000Z" }
  ```
  `unassigned` 仅流程管理者可见（与 `summary()` 一致）；`handled`／`reviewed` 只在提供 `activity_date` 时计算，否则为 `null`。
- 业务层：复用 `orders()` 的参数校验、`scope(actor)`、跨租户拒绝和 `viewer` 规则，抽出共用的校验函数，不改变 `orders()` 的行为与顺序。
- 数据层：一条 SQL，`count(*) FILTER (WHERE <queue 条件>)` 对每个队列求值，`WHERE` 部分与 `orders()` 的 `scopeFilter`、domain/source、facets 相同。`handled`／`reviewed` 使用同一 `activityFilter` 片段。

**`GET /admin/v1/product/announcements/summary`**

- 参数：`q, tenant_id`（与列表相同的租户规则）。
- 返回 `{ "counts": { "all": 9, "draft": 2, "published": 5, "offline": 1, "expired": 1 }, "as_of": "…" }`。
- 数据层复用列表中的状态 `CASE`，改为 `count(*) FILTER`。

### 1.3 前端

- 工单页：队列选择器旁显示数量；新增共享 `useListCounts(path)`，筛选变化时与列表同时读取。读取失败或进行中显示「—」，不显示 0。
- 公告页：状态 `Choice` 改为带数量的页签。
- 文案说明计数为读取时刻的快照（`as_of`），与列表可能有短暂差异；不写成「共 N 条」以外的推断。

### 1.4 需确认

1. 工单计数是否也要应用当前的 `states`／`conclusions` 列筛选（建议：要，和用户看到的列表一致）。
2. 是否需要 focused/priority/await_detection 三个专审队列的计数（当前队列选择器未展示，建议暂不加入）。

### 1.5 验证

- 后端：隔离库造多租户、多来源、多状态工单，断言每个计数与以同参数调用列表并翻完全部页的条数一致；跨租户 `tenant_id` 返回 `permission_denied`；非管理者看不到 `unassigned`。
- 前端：计数读取失败显示「—」；切换筛选后计数与列表同时刷新。

---

## 2. 命令面板按编号查找

### 2.1 现状

- `xyuno-business-admin/src/app/shell.tsx` 的 `CommandDialog` 只搜索可见页面。
- 可按编号读取：工单 `GET product/work-orders/:uuid`（`mayRead`），账号 `GET product/accounts/:id`（`findAccount` 带租户隔离）。兑换码只存 `code_hash`，没有按码读取的接口；公开模型没有单独的按 ID 接口。

### 2.2 接口

**`GET /admin/v1/product/lookup?q=<编号>`**

- 只做精确匹配，不做模糊或全文搜索；`q` 去除首尾空白，长度 1–160。
- 业务层按格式判断候选类型，逐类调用已有的权限判断，返回当前身份可见的结果：

  | 类型 | 识别 | 读取与权限 | 返回 |
  | --- | --- | --- | --- |
  | 工单 | UUID | 现有 `store.order(id, scope)` + `mayRead` | 标题、来源、进度 |
  | 账号 | 任意编号 | 现有 `findAccount(id, tenant)` | 显示名、状态、租户 |
  | 兑换码 | 兑换码格式 | 对 `q` 计算哈希后按 `code_hash` 与租户查找（新增 Repository 方法） | 批次、状态；不回显完整码 |
  | 公开模型 | 模型 ID | 仅平台超级管理员，读现有路由/售价数据 | 模型 ID、路由状态 |

- 返回 `{ "items": [{ "kind": "work_order", "id": "…", "label": "…", "module": "work-orders", "search": { "record": "…" } }] }`，最多每类 1 条。
- 无权限与不存在统一不返回该项，不区分提示，避免探测。
- 客服受限身份（`review_tickets`）只查工单。

### 2.3 前端

- 输入满足编号格式时，在页面结果上方出现「按编号查找」分组，停顿 300 ms 后请求；结果项跳转到对应页面并带 `back`。
- 固定快捷项：「我的待办」「结果待核实」（跳转到对应队列，纯前端）。

### 2.4 需确认

1. 兑换码是否纳入（涉及按码哈希查询；你曾说兑换码页由你处理，建议本项先不含兑换码）。
2. 公开模型是否纳入（建议纳入，仅超级管理员）。

### 2.5 验证

- 每类各测：存在且有权、存在但跨租户、不存在，后两者返回一致。
- 请求日志不记录完整兑换码。

---

## 3. 账号悬停预览

### 3.1 现状

- `FE/domains/accounts/user-reference.tsx` 只渲染跳转链接。
- 账号详情 `GET product/accounts/:id` 会同时读取 90 天活跃与操作记录，作为悬停数据过重（`API/src/business/product/accounts.ts`）。

### 3.2 接口

**`GET /admin/v1/product/accounts/:id/summary`**

- 与详情相同的 `findAccount(id, tenant)` 与权限；只返回账号行字段：`id, display_name, status, tenant_id, created_at, last_active_at, beta, sources`。不含联系方式与操作记录。

### 3.3 前端

- `UserReference` 在可打开时，悬停 500 ms 或键盘聚焦后显示预览卡；同一页面内按 `tenant:id` 缓存，失败显示「暂时无法读取」与重试，不影响链接跳转。
- 客服受限身份与 `canOpen=false` 不请求。
- 需要新增依赖 `@radix-ui/react-hover-card`；如不新增，可用现有 Popover 实现，但键盘与触屏行为需自行处理。

### 3.4 验证

- 跨租户返回 `not_found`；预览不出现手机号、邮箱。
- 列表中快速划过多行不产生重复请求（缓存与延迟生效）。

---

## 4. 消息已读持久化

### 4.1 现状

- 已读状态只存在 `WorkbenchProvider` 的内存 `Set`，刷新即丢失（`FE/domains/workbench/workbench-messages.tsx`）。
- 消息来自 `GET product/work-orders/workbench` 的 `messages`，只取最近 8 条，由 `work_orders.history` 事件生成（`API/src/data/cases/workflows.ts` `workbench()`）。

### 4.2 数据与接口

**表 `business_archive.work_order_notice_reads`**（新迁移）

| 列 | 类型 | 说明 |
| --- | --- | --- |
| actor_id | text | 管理员 ID |
| order_id | uuid | 工单 |
| event | text | assigned / transferred_in / transferred_out / failed / unknown |
| at | timestamptz | 事件时间，与消息键一致 |
| read_at | timestamptz | 标记时间 |

主键 `(actor_id, order_id, event, at)`。

**`GET /admin/v1/product/work-orders/notices?cursor&limit&unread=1`**：消息中心完整列表（游标分页），每项带 `read`。工作台 `messages` 同步增加 `read` 字段与 `unread_count`。

**`POST /admin/v1/product/work-orders/notices/read`**：请求体 `{ "items": [{ "order_id", "event", "at" }] }` 或 `{ "all_before": "<at>" }`。按主键 `ON CONFLICT DO NOTHING` 写入，重复提交结果相同；仍按项目约定携带 Idempotency-Key。只能标记本人可见的消息（服务端用与 `activity` 相同的条件校验）。

### 4.3 前端

- 未读以服务端为准；点击消息后先跳转，标记请求在后台发送。标记失败时该条保持未读并提示，不在本地伪装成功。
- 「全部标为已读」使用 `all_before`，以当前列表最新一条的时间为界，避免把读取后新到的消息一并标记。
- 消息中心改用新列表接口分页，不再局限于 8 条。

### 4.4 需确认

1. 已读记录保留期限（建议 180 天，由现有唯一调度器定期清理）。

### 4.5 验证

- 刷新、换浏览器后未读一致；多次标记无重复行；不能标记他人或跨租户消息。
- `all_before` 之后到达的消息仍为未读。

---

## 5. 管理员账号操作

### 5.1 现状

- ADMIN 已有：创建、列表、详情、`PATCH /:id` 改用户名、`sessions` 与 `sessions/revoke-all`、`password-setup`、手机号绑定（`ADMIN/src/api/admin-auth.ts`）。
- 缺少：停用/启用（有 `disabled` 字段，但没有接口写入）、管理范围或租户调整。
- 业务端 `AdminAccountsPane` 只用了创建与绑定手机号；`FE/domains/accounts/admin-accounts-api.ts` 只支持 GET/POST，无法调用 PATCH。

### 5.2 第一步：接入现有接口（只改前端）

- `admin-accounts-api.ts` 增加 PATCH。
- 详情对话框增加：修改用户名（带 revision）、查看会话并「全部下线」、发起「设置／重置密码」并显示链接状态。
- 均沿用后端已有的近期登录复核、超级管理员只能改自己等规则；按钮禁用与原因说明以接口返回的权限为准。
- 写操作结果未知时保留原请求核实，不换请求重试。

### 5.3 第二步：新增停用/启用（需授权）

- `POST /api/admin-users/:id/disable`、`/enable`，请求体 `{ revision, reason }`，仅平台超级管理员。
- 规则：不能停用自己；不能停用最后一个启用的超级管理员；停用与吊销该账号全部会话在同一事务内完成；写审计记录。
- 管理范围与租户调整涉及权限模型，本方案不做，单独评审。

### 5.4 需确认

1. ADMIN 是旧 Python 管理后端的重写，约束为「保持旧 API」。第二步属于新增接口，需要你明确授权。

### 5.5 验证

- 第一步：每个操作的成功、revision 冲突、需要重新验证身份、结果未知四种路径。
- 第二步：停用后旧会话立即失效；最后一个超级管理员不可停用。

---

## 6. 安全审计时间口径（决策）

### 6.1 现状

- 检测记录、明细、导出与告警按 `request_time`（请求发生时间）筛选（`API/src/data/security-audit/repository.ts`、`operations.ts`）。
- 风险指标（moderation metrics）按 `occurred_at`（事件发生时间）筛选（`API/src/data/security-audit/metrics.ts`）。
- 页面只写「按北京时间自然日统计」，没有说明两者不同。检查清单 L271 要求「页面时间范围与采样口径一致」，仍未验收。

### 6.2 影响

同一日期范围下，指标页和明细页可能因为两种时间不同而对不上数，例如跨零点导入的历史检测。

### 6.3 选项

| 选项 | 做法 | 改动 | 风险 |
| --- | --- | --- | --- |
| A（建议） | 保持两种口径，页面明确标注「指标按事件时间」「明细按请求时间」，从指标跳明细时提示可能差异 | 只改文案与说明 | 无 |
| B | 指标改为按 `request_time` | 改指标 SQL 与索引 | 改变已有统计结果，需对照验证 |
| C | 页面提供口径切换 | 两套查询 | 复杂度高 |

---

## 7. 工单处理时限（SLA，决策 + 接口）

### 7.1 现状

工单与流程表都没有时限字段（`API/backend/migrations/business/0002-workflows.sql`），流程配置存于 `workflows.draft/published` jsonb 并随版本冻结。

### 7.2 建议设计

- 流程配置增加 `sla_hours`（可空，1–720），随流程版本发布冻结，已创建工单沿用创建时绑定的版本配置。
- 不新增工单列：到期时间在查询时由 `created_at + config.sla_hours` 计算。
- 列表增加两个队列 `due_soon`（剩余不足 20%）与 `overdue`，加入 `queues` 映射与 `orders()` 的枚举；工作台增加「近期到期」。
- 流程编辑页增加时限字段；工单详情显示「剩余 / 已超时」。

### 7.3 需确认

1. 从什么时间开始计时：提交时间（建议）、进入待领取，还是领取时间。
2. 是否只计工作时间（建议先按自然时间）。
3. 「材料不足」「结果待核实」期间是否暂停计时（建议不暂停，但在详情说明）。
4. 超时是否只是提示（建议只提示，不自动转派或升级）。

---

## 8. 公告定时发布（决策 + 接口 + 调度）

### 8.1 现状

公告存于 `product_announcements.document` jsonb；发布与下线即时生效；「已过期」在读取时判断，没有调度任务（`API/src/business/announcements/service.ts`）。后端已有单实例任务基础（`API/src/runtime/worker-lease.ts`）与 `due_at … FOR UPDATE SKIP LOCKED` 的轮询写法（`API/src/data/repositories/product-social.ts`）。

### 8.2 建议设计

- 文档增加 `schedule: { publish_at, revision, actor_id, state: "pending"|"done"|"failed", error }`。
- `POST /:id/schedule` `{ revision, publish_at }`：`publish_at` 至少晚于当前 5 分钟、早于 `expires_at`；`POST /:id/unschedule` `{ revision }`。均需 Idempotency-Key，写审计。
- 调度：在现有唯一业务调度器中注册任务，每分钟取到期的 pending 项，逐条调用与手动发布相同的业务方法（相同校验、锁与审计，操作人记为排期人），成功置 done，校验失败置 failed 并写明原因。
- 排期之后又修改草稿时，按排期时的 revision 判断：revision 变化则排期失效并提示重新排期，避免发布未审阅的内容。
- 前端：编辑对话框增加「定时发布」；列表增加「待发布」状态与排期时间；失败显示原因与重新排期入口。

### 8.3 风险

调度器宕机期间到期的排期会延后发布；需在页面显示「计划时间」与「实际发布时间」。

### 8.4 需确认

1. 是否允许对已发布公告排期「发布更新」（建议允许，同样按 revision 冻结）。
2. 是否需要定时下线（`expires_at` 已覆盖到期隐藏，建议不另做）。

---

## 9. 告警订阅（决策 + 接口 + 表）

### 9.1 现状

告警由 SQL 汇总生成并可认领、关闭（`API/src/data/security-audit/operations.ts`）；后端没有邮件、短信以外的外部通知或 webhook 基础设施。

### 9.2 建议设计（站内）

- 表 `business_archive.moderation_alert_subscriptions(admin_id, tenant_id, kinds text[], levels text[], updated_at)`，每人每租户一行。
- `GET/PUT /admin/v1/product/security-audit/alert-subscription`，只能读写本人；租户范围受 `scope(actor)` 限制。
- 新告警或合并次数增加时，向订阅人写入站内消息，进入第 4 项的消息中心（新增事件类型 `alert_opened`），点击跳到告警。
- 不发送外部通知，不包含原文。

### 9.3 需确认

1. 是否只做站内（建议）；如需短信/邮件/企业微信，需要另行确定渠道、凭据管理与发送频率限制。
2. 订阅默认值：R4 默认订阅、R3 默认不订阅（建议）。
3. 本项依赖第 4 项的消息表结构，需在第 4 项之后实施。

---

## 10. 交付与验收

- 每项实施前在 `xyuno-backend/docs/` 或 `docs/designs/` 补接口说明，沿用现有 `*_DESIGN.md` 格式。
- 后端：隔离数据库的定向测试，覆盖权限、租户隔离、幂等与结果未知；不连接生产业务库，不新增调度器实例。
- 前端：`tsc`、定向测试与全量 vitest；视觉由你在 5175 登录确认。
- 每项单独 commit，推送 GitHub 与 GitLab 的 `mark`；不合并到 `dev`。

## 11. 需要你确认的事项汇总

| 编号 | 问题 | 建议 |
| --- | --- | --- |
| 1.4 | 工单计数是否应用列筛选；是否含专审队列 | 应用；不含 |
| 2.4 | 兑换码、公开模型是否纳入编号查找 | 兑换码暂不含；模型纳入 |
| 3 | 是否新增 `@radix-ui/react-hover-card` | 新增 |
| 4.4 | 已读记录保留期限 | 180 天 |
| 5.4 | 是否授权在 service-admin-server 新增停用/启用接口 | 先做第一步，第二步待授权 |
| 6.3 | 审计时间口径 | 选项 A |
| 7.3 | SLA 计时起点、工作时间、暂停、超时处理 | 提交时间；自然时间；不暂停；只提示 |
| 8.4 | 是否允许排期发布更新；是否定时下线 | 允许；不做 |
| 9.3 | 订阅渠道与默认值 | 站内；R4 默认订阅 |
