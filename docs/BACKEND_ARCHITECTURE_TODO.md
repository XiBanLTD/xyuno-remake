# 后端架构审查 TODO

整理日期：2026-12-21（12-24 按 capacity-remediation 更新）。范围为 `xyuno-backend/services/xinyuzhou-api` 与 `services/service-admin-server` 的架构审查、分页审计和 Business Admin 前端 API 写法统一。审查为静态读码，代价类判断未跑 EXPLAIN 或压测。

约束沿用 `xyuno-backend/AGENTS.md`：不改业务流程、接口协议、事务、幂等与权限；疑似旧问题只记录，不混入重构。每项单独提交并推送到两端 `mark`。

状态：✅ 已完成　⬜ 待做　❓ 待决策　📝 只记录　✖ 确定不做

## 已完成

| 项 | 提交 | 说明 |
| --- | --- | --- |
| ✅ 前端集中 API 基址 | `b5eb89e4` | 基址统一由 `xyuno-business-admin/src/live/infra/target.ts` 导出 |
| ✅ 前端统一路径与查询串构造 | `06314b3c` | 新增 `apiPath()`，替换 37 个文件的手工拼接 |
| ✅ v1 浏览器前缀 `/api/v1` | `f0c6234b`、`46ee5999`、`5790f25b`、`90a00c5e` | 开发代理、nginx 示例、前端切换与文档；后端路径、签名、幂等指纹不变；v0 不变；旧前缀保留回滚 |
| ✅ v1 接口清单 | `770be7a5` | [Business Admin 接口清单](BUSINESS_ADMIN_API_ENDPOINTS.md)，按方法+路径去重 216 个 |

前缀统一的遗留：
- ✅ nginx 示例 `nginx -t`（2026-12-28，nginx 1.31.11，Homebrew）：在临时目录拼最小 `nginx.conf`（http 块、片段 include、临时自签证书、本地端口），用 `nginx -t -p <tmp> -c <tmp>/nginx.conf` 校验，均通过且无告警，示例本身无需修改。覆盖 `deploy/nginx/` 的 `client-upstream`、`rate-limit-zones`+`rate-limit-server`（含 README 各 location 的 `limit_req`/`limit_conn`）、`business-admin-auth`、`service-admin-auth` 五个片段，`business-admin-server.nginx.conf.example`，`deploy/containers/nginx.conf`（`client-a/b` 换成 127.0.0.1 占位端口），`deploy/versions/web/nginx.conf` 分别搭配 `v0.conf`、`v1.conf`（容器内主机名换成 127.0.0.1 占位，`/etc/nginx/` 指向临时目录）。实跑测试：`nginx.test.ts` 用 `bun test` 2 项通过（需 `XYUNO_TEST_NGINX`、`XINYUZHOU_TEST_PG_BIN`、解包并冻结安装的 client 发布包 `XYUNO_RELEASE_CLIENT_DIR`）；`nginx-rate-limit.local.mjs` PASS（200 并发放行 102、限流 98，25 r/s 无拒绝，登录突发放行 11，慢请求放行 64）。`case-nginx.test.ts` 与 `nginx.test.ts` 已于 2026-12-28 修正并实跑通过（`549271d1`、`cf12550b`）：`case-nginx.test.ts` 改为先发布作品审核流程，断言旧决定路由返回 409 `workflow_decision_required`，再由 root 在审核工单上以同一幂等键提交两次结论，仍经 nginx 分流到两个 Client 监听（该用例 bun 与 node 方式均通过）；`nginx.test.ts` 的“不重试”用例读取访问日志前加有界等待（nginx 1.31 在 502 响应之后才写日志，`until` 最长 5 秒，断言不变），node 方式单独运行该用例通过。运行：`XYUNO_RELEASE_CLIENT_DIR=<解包并冻结安装的 client 包> XYUNO_TEST_NGINX=/opt/homebrew/bin/nginx XINYUZHOU_TEST_PG_BIN=/opt/homebrew/opt/postgresql/bin bun run test:deployment:nginx`（脚本带 `XYUNO_SPLIT_ENDPOINTS=1`，在 `xyuno-backend/services/xinyuzhou-api` 执行，三项通过；`case-nginx` 数据库由 `localCaseDatabase` 建在 `.runtime/dev-admin` 的本地 PG，需先运行）。仍只记录：`nginx.test.ts` 的第一项用 node 运行时发布包入口加载失败（发布包按 bun 运行），`test:deployment:node` 因此不能整体作为验收，应使用 `test:deployment:nginx`。
- ✅ `live-api.integration.ts`、`communication.integration.mjs`（2026-12-28 按当前工单流程与页面重写，实跑通过；提交 `8d776fa9`、`115ec37c`，`case-nginx`/`nginx` 见上）：在 `xyuno-business-admin` 执行 `bun run test:live-api`（先构建 `xinyuzhou-api` 的 `dist`，再 `bun test --preserve-symlinks --timeout 180000 ./scripts/live-api.integration.ts`，1 项通过）与 `bun run test:communication`（先 `bun run build`，再 `XYUNO_SPLIT_ENDPOINTS=1 bun test --timeout 180000 ./scripts/communication.integration.mjs`，1 项通过，Chromium 经 `bunx playwright-core install chromium` 安装；`playwright-core` 1.66.1 已作为开发依赖加入并核对锁文件只新增该包）。数据库由 `localCaseDatabase` 在 `.runtime/dev-admin` 的本地 PG 建 `xyuno_case_<uuid>` 库并随 fixture 清理。`admin-ui` 找不到 `react`：该包无 `node_modules`，bun 默认按真实路径解析；`--preserve-symlinks` 让 bun 按 `tsconfig.json` 已启用的 `preserveSymlinks` 同样按链接路径解析，不需要软链或给包加依赖，`bun run build` 不受影响。`live-api` 改动：创作者、作品发布、举报决定先发布三条工单流程，断言旧决定路由 409 `workflow_decision_required`，再以 root 在工单上提交结论（覆盖步骤不变，创作者结果另断言 `approved`）；启用案卷归档与 Client 上报并等三个账号上报确认后再读账号（账号读本地副本）；模型价格读写改用 root；客服回复改走 `tickets/:id/messages`；补录小红书号改用 v1 的“编辑客户账号”表单并断言写入。`communication` 改动：启用案卷归档，数据库改用 `localCaseDatabase`；v1 目标登录走 admin-auth，用例内静态服务用最小桩兑换会话，Token 有效性仍由真实 `product/overview` 决定（原 401 断言保留）；登录后落在工作台，改为展开“商品与活动”点“兑换码”进入页面（会话只在内存，不能刷新）；弹窗有多个输入框，禁用断言改为“每码兑换积分”。原有 502、504 两轮“重试原请求”、幂等键、父请求号与重放记录断言全部保留。未改业务代码。
- ✅ nginx 补 WebSocket 升级头：用户 2026-12-28 决定补上。`business-admin-server.nginx.conf.example` 的 `/admin/v1/` 与 `/api/v1/{product,capabilities,tasks,actions}` location 加 `proxy_http_version 1.1`、`Upgrade`、`Connection`，`http{}` 层新增 `map $http_upgrade $xyuno_admin_connection_upgrade`（变量名不与 client 示例的 `$xyuno_connection_upgrade` 重复）；`proxy_read_timeout 300s` 对每 5 秒 ping 的工单事件 WS 足够。`deploy/versions/web/*.conf`、`deploy/containers/nginx.conf` 与 client 示例已有升级头，认证类 location 对应的认证服务没有 WS 端点，均未改。新增 `tests/deployment/business-admin-nginx-ws.test.ts`（真实 nginx 经两个入口握手 101，普通 GET 无 Upgrade；去掉升级头后失败），并入 `test:deployment:nginx`，该脚本 5 项通过；与 `client-upstream.conf.example` 同载 `nginx -t` 通过。说明见 `xyuno-backend/deploy/nginx/README.md`（`f10af803`）。
- ✅ 旧 `/admin/v1/*`、`/api/*` 浏览器入口的下线时间：用户 2026-12-28 决定继续保留，与未来管理端口合并一起下线，届时单独评估；当前不删除（同步 `xyuno-business-admin/README.md`）。
- ✅ 前端第 3 步：合并 `adminRequest`、`authRequest`、`accountsRequest`、`AdminClient` 四套请求客户端，现有差异（结果未知判定、401、超时、redirect）保留为显式配置（特征测试 `8bed5b8b`、`ad3dc79e`、`2a078a28`、`3421bb3d`，101 例；共享核心与 AdminClient `b151ae7b`，accountsRequest `94219600`，字段改名 `6003fabd`，authRequest `375d06d5`，adminRequest `2d9a6e53`）。差异表、未合并部分与 10 条疑似旧问题见 [前端请求客户端合并](FRONTEND_REQUEST_CLIENTS.md)；四者仍各自结算响应体，两个 `ApiError` 类保持分离。

## P0：安全网

- ✅ **T1 补齐测试运行入口**（0.5–1 天）：`b83cb14d` 新增 `test:tsx`、`test:split-integration`、`test:split-capacity`、`test:full-data`、`test:deployment`、`test:bun`、`test:communication`；`ab88a07d` 为 bun 整目录运行的长用例设超时。孤儿测试 `packages.test.ts`、`full-data/admin-webapp`、`communication-node/full-stack` 未修；client-server 与 business-admin-server 的 `test` 仍各跑同一 165 个文件，拆分规则待定
  - xinyuzhou-api 增加 `test:bun`、`test:deployment`、`test:full-data`，覆盖约 35 个没有任何脚本运行的测试文件。
  - `tests/split` 下 8 个文件名不含 `.test.` 的文件补入口或改名。
  - client-server、business-admin-server 的 `test` 改用 `./` 路径并去重；communication-node 补入口。
  - 每个入口实际跑一次，记录通过、失败、跳过数；失效的孤儿测试单列，不在本项修。

## P1：纯格式化（无行为变化）

- ✅ **T2 迁移登记改为多行**（`995689d8`，checksum 清单改动前后逐项相同）（1 小时）：`src/data/migrations/manifest.ts:13` 与 `src/data/cases/migrations.ts:5` 改为每组件一段、每版本一行；新增「文件名前缀 = version」断言。不动 `admin-control-schema.ts`（control v1 checksum 依赖其源码文本）。验证：改动前后 checksum 清单逐项相等，`test:migration`。
- ✅ **T3 组合根格式化**（`f55787f4`，去掉空白后逐字符相同）（0.5 小时）：`runtime/application.ts:113` 单行解构与 `:341` 的 `createApiRouter` 依赖对象改为每行一个属性；`git diff -w` 只有空白变化。

## P2：组合根拆分（需 T1）

- ✅ **T4 `upstreamJson` 移到 `infrastructure/http/gateway-capabilities.ts`**（`b141d745`、`d2114a76`，特征测试覆盖请求头、重定向、body 取消、10 秒超时与空凭据）（0.5 天）：逐行照搬，不复用 `GatewayJson`（会多发服务 token 头）；保持空 credential 照发 Bearer、10 秒超时、`redirect:'error'`、非 2xx 先 `body.cancel()`。
- ✅ **T5 检测报告错误翻译移到 `api/moderation/report-errors.ts`**（`f7de7f38`）（0.5 天）：补报告无效、模板无效、仓储抛错三种用例，真实装配首次有覆盖。
- ✅ **T6 `conversations.inference` 改为构造注入**（`a44f7488`）（0.25 天）：只改这一处；凭据校验、建池、`ProductService` 构造位置不动。
- ✅ **T7 support 事件推送移到 `api/product/support-events.ts`**（`c142a3b5`，10 个特征测试，12 种变异均被检出）（1 天）：先补特征测试（`await ready` 先于鉴权、HTTP 二次鉴权比对 id/tenant_id、WS 只鉴权一次、`actor_id` 覆盖写入）；不与 business-admin 的同类代码合并。

## P3：按需做

- ✅ **T8 `mapRepository` 替换 4 处手写包装**（`5a8f62d1` 转换函数状态表、`1014808c` 实现；4 个文件 6 个仓储全部替换，无跳过；`RuleError` 保留 `BusinessError` 别名）（0.5–1 天）：显式端口键清单 `Record<keyof P, true>`，不遍历原型；保留各自转换函数；`rule-error.ts` 的类改名 `RuleError` 并保留 `BusinessError` 别名；先补转换函数状态表单测。
- ✅ **T9 统一内部信封写出函数**（`a3f32f29` 逐字节快照 98 例、`80e2ef7f` 实现，13 个文件约 35 处，Node 与 Bun 快照一致）（1–1.5 天）：新增 Express 版 `sendEnvelope`/`sendEnvelopeFailure`，保留 `res.json` 语义，不复用 `json()`（会改变 4 项响应头）；不碰 prompt-integration、connection-control、WS、NDJSON 流、moderation 无 `message` 的信封；先建逐字节快照基线，Node 与 Bun 各跑一遍。
- ✅ **T10 删除零引用的 `backend/*.mjs` 转发文件**（`aa106086`，实为 18 个：原 23 个中 8 个被 `context-algorithms.test.mjs` 动态引用，另有 3 个只有旧基线的字面命中）（0.5 小时）；`local-storage.mjs` 保留。
- ✅ **T11 被测试引用的转发文件**（`ce31f364`，删除 42 个，32 个测试改为直接导入实现模块，改名别名保留测试中的名字）：先改测试导入（注意改名别名）再删（0.5–1 天）。
- ✅ **T12 archive 路径正则移到 `api/cases/archive-paths.ts`**（`9d165cd1`，3 个客户端路径正则；`runtime/business-admin.ts:289` 的审批网关正则归 T17）（0.25 天，可选）。

## P4：路由收回 API 层（分模块单独排期）

- ✅ **T13 路由特征测试**（`2ec17c9d`、`405f7311`、`c7302b06`、`926940e7`、`18e3fe95`，55 例，约 70 个变异检出；疑似旧问题 11 条见 `BUSINESS_ADMIN_REMAINING_PLAN_20261217.md` 现状差距一节，含 `/integrations/v1/prompts` 无分段边界、voices `%ZZ` 返回 500、`createV0Creators` 无引用；其中 1、2、3、6、7、8 已在 D3 修复）（2–3 人日）：404、405、HEAD、OPTIONS、末尾斜杠、大小写、双斜杠、首个错误顺序；覆盖 router、dispatchAdmin、business-admin、adminListener 四个入口。
- ✅ **T14 `router.ts` 改为分段有序表**（`29599d6c`；新增 `api/route-table.ts` 的 `runSegments`/`when`/`declining`，T13 路由特征测试 55 例未改动全过，另有 `route-table.test.ts`）（2–3 人日，需 T13）：支持段间门槛、谓词匹配、未匹配继续；不做路径规整，`method`/`path` 继续传入业务层（幂等指纹与签名依赖）；不使用 Express Router（HEAD/OPTIONS/大小写/strict/解码行为不同）。`routeInner` 拆成未认证与已认证两张表，`createAdminDispatcher` 同改为表；`createAdminIngress` 的来源与权限检查是依次执行的前置检查而非分派，用量记录包装 `route()` 也不是路由，两者保持原样。
- ✅ **T15 按模块迁移，各一个 commit**（邀请码 `cce285f7`、公告 `b5025f8c`、control `5f299b51`、voices `852521a3`、resources `f7b5a1f1`、v0-creators `92db7880`，六个模块全部完成）：邀请码 → 公告 → control → voices → resources → v0-creators。公告把 `runtime/application.ts` 的 `announcementPath` 截走逻辑收回 `api/announcements.ts` 的 `createAnnouncementDispatcher`；resources 的操作名选择改为 `readTable`/`writeTable`，用同步的 `select`；v0-creators 的匹配表移到 `api/cases/v0-creator-routes.ts`，`createV0Creators` 仍无引用，不删不启用，只迁移了路由声明。
- ✅ **T16 operations-admin：API 入口表与业务层分派均已迁移**（入口表 `e2b612d1`，特征测试 `de8c53eb`、`5c0013bb`；端口与解析器 `f03bea33`；adminHandle 外层 测试 `d560a123`、迁移 `15b78e35`；直接读取（cdk、tickets/events、回执、统计）与列表校验输入 测试 `d571ccfe`、迁移 `0fec3383`；资源、计费价格邀请规则、目录活动看板账号 测试 `4e54befd`，迁移 资源类 `5a2d6af2`、计费与价格 `22a7cf1b`、目录与看板与账号及未匹配写路径 `dd2d8bfb`）：API 层新增 `api/product/admin-operation-routes.ts`，`adminRoute(method, path)` 解析出请求类别（审计关联、积分回执、积分订单、读、写）、读操作（直接读取 4 个、列表读 15 个）和写操作（16 个加未匹配），随原始 `method`/`path` 一起传入业务层；端口类型在 `business/ports/product-operations-admin.ts`（`AdminRoute`、`AdminReadOperation`、`AdminWriteOperation`、`adminResourceKinds`）。业务层 `adminHandle`/`adminRead`/`adminWrite`、`cdk-admin.ts`、`data-statistics.ts` 不再解析路径（`statisticsPath` 已删除）；原始 `method`/`path` 仍用于幂等指纹与审计标签，回执查询重建指纹用的 `/tickets/{id}/messages` 是业务自己构造的标签，保留。校验顺序保持：直接读取先于列表校验，列表读先做 filters/分页/排序（400 先于 404/403），再进入各操作；未匹配写操作由 API 层作为 `unmatched` 传下，业务层仍在所有前置检查之后抛 404；未知读路径原先回落目录列表，已改为 404（Q13 批 5，`ab8536b7`）。`readOnlySnapshot` 由 `route.action.snapshot` 与查询条件共同决定，与原谓词结果一致。调用点：经 `adminOperationMethods.adminHandle` 传原始 path 的 11 个 `tests/migration` 集成测试与 `runtime/` 的 `admin-control`、`legacy-auth`、`application` 不需改动（`adminRequest` 在入口补上 `route`）；直接调用服务的 `tests/split/model-distribution-view.test.ts`、`tests/migration/admin-scope-business.test.mjs` 只补了解析后的操作，断言未改。测试：`tests/split/admin-operation-routes.test.ts`（以旧 if 链为参照核对 4 万余条路径的操作名及参数）、`operations-admin-unmatched.test.ts`、`tests/migration/operations-admin-{envelope,read-order,direct-reads,resources,billing,catalog-dashboard}.integration.mjs`（共 28 个带 PG 的测试，夹具 `tests/helpers/admin-operations-fixture.mjs`），每组先在改前代码上通过再迁移；对业务层与解析器共做 150 余个变异，存活的均为等价或不可达：审计关联的方法判断被准入表遮蔽、操作员锁需并发才可观察、下架原因 `trim` 后判空是不可达的死检查、`readListSort` 的范围名恒等于资源名、`/publications//stats` 的 `parts[1]` 非空检查冗余。仍留在业务层之外的路径判断：`runtime/product-operations-admin.ts` 的 `contentProvenancePath` 截走（组合根，不属于 T16）。新增疑似旧问题见 `BUSINESS_ADMIN_REMAINING_PLAN_20261217.md` 现状差距一节后的「T16 发现的疑似旧问题」。（4–6 人日）
- ✅ **T17 `runtime/business-admin.ts` 路由匹配收回 API 层**（特征测试 `f24c0433`、`d0640b46`，路由表 `14b8c284`，监听器注册 `4a706030`）：新增 `api/business-admin-routes.ts`，`createBusinessAdminRoute` 把约 25 个前缀判断（含 T12 留下的审批网关正则 `approvalDecisionPath`）按原顺序改为 `route-table.ts` 的有序表，`createBusinessAdminEntry` 承担入口的提示词集成截走，`accountsChangedBy` 决定命令后刷新哪些账号，`registerBusinessListenerRoutes` 接管案卷监听器挂载的路由；组合根只构造服务并注入。补充特征测试 3 个文件（账号命令后刷新、前缀边界与重叠顺序、案卷归档开关、本地审计来源的只读与来源标记、监听器挂载路由），路由表变异 22 个检出 20 个，另 2 个为等价变异（积分申请路径与本地账号读不重叠；`contentProvenancePath` 转发与兜底转发结果相同）；监听器注册变异 8 个检出 7 个，未检出的是审核监控观测器 `monitor.request` 的接线（需等 5 秒刷新才能观察，没有覆盖）。（3–5 人日）
- ✅ **T18** `BUSINESS_ADMIN_REMAINING_PLAN_20261217.md:23`「路由只在 API 层匹配」改为目标状态并附差距清单（`2592a800`；差距 8 处见同文 `:25–40`「现状差距（路由匹配）」，T13 疑似旧问题 11 条见 `:42–58`，继承 5 条、remake 新引入 6 条，只记录未修）。

## 分页

- ✅ **PG1 审计详情每页条数**：用户 2026-12-28 决定统一为 10 条，不恢复旧 Python 的 50（`09edca39` 引入）。service-admin `GET /api/access/detail` 后端 `business/audit.ts` 的 `detailPageSize = 10`，接口不接受 `page_size`/`limit`，只接受 `offset`；前端 `features/inspection.tsx` 用 `defaultTablePageSize`（10）。`tests/audit.test.ts` 与 Python 对照时只取 Python 页的前 10 条并断言每页 10 条，`tests/audit-pagination.test.ts` 覆盖 0–55 条的分页无缺漏重复；开发者指南（`infrastructure/legacy-guide.ts`）里「每页 50 条」改为 10。其他接口分页不变（`ae75af85`）。
- ✅ **PG2 dashboard 推送列表**：用户 2026-12-28 确认为有意变更（S10，`9d76569f`），保留；主查询随作品总数线性增长，规模增大时另行评估。remake 去掉了旧版 `LIMIT 500`、每页 20 条，改为全量读出后内存分页（`product-dashboard.ts:136-159`）。
- ✅（业务库部分）**PG3 补索引**：`49b0a226` 迁移 product v16 加 13 个索引，重度账号相册列表 1,198 → 0.13 ms、会话记忆 54.8 → 0.01 ms，之后无顺序扫描；`billing.entries(tenant_id,user_id,id)` 用户 2026-12-28 同意后已加（billing 迁移 v5 `entries_user_page`，`5e050a63`；“历史多近期无流水”用户 101 ms → 0.1 ms，57.6 MB，迁移测试 `billing-entries-index.integration.mjs`，建索引时 `SHARE` 锁阻塞写账本，上线说明见 `CAPACITY_REMEDIATION_DEPLOYMENT_20261222.md`）；service-admin 审计来源表与 `gw_requests`（属 C++ 网关）未做。原条目：（每个先跑 EXPLAIN ANALYZE）：`product_ticket_messages(ticket_id)`；personas、publications、memories、saves、albums、collections、orders、tickets、reports 的按账号复合索引；`thread_members(account_id)`、`product_invites(inviter_id)`、`billing.entries(tenant_id,user_id,id)`；service-admin 审计来源表 `created_at`、`gw_requests(tenant_id,created_at)`。
  - ✅ 外键补索引：`product_collections.album_id` 外键（`ON DELETE SET NULL`）原先没有以 `album_id` 为前导列的索引（v16 的 `product_collections_album` 以 `account_id` 开头，两个唯一索引是 `publication_id`/`work_id` 的部分索引），删除相册时对 `product_collections` 的外键查找要整表扫描。迁移 product v18（`0018-collection-album-fk-index.sql`）新增 `product_collections_album_id (album_id)`，不用 `CONCURRENTLY`（runner 在组件事务内执行，同 v16）；测试 `tests/migration/collection-album-index.integration.mjs`（`da89af48`）。@@SHA3@@
- ✅ **PG4** 安全审计看板 records 改为过滤与跳页下推 SQL、读够一页即停（`4bffb5c0`、`29405d4f`、`d02aeec9`）。明细读投影表 `security_audit_dashboard_index`，未投影集合基于投影队列，入口 `data/security-audit/dashboard-records.ts:149` 的 `readDashboardRecords`。100 万条明细 12–35 ms（`CAPACITY_REMEDIATION_PLAN_20261221.md` 4.7 末尾）。原逐行扫描保留为回退路径 `repository.ts:69` 的 `legacyDashboardRecords`，投影版本不符或未投影超过 10,000 条时使用。
- ✅ **PG5**（`bf56d73e` 特征测试、`48343cc4` 实现；5,000 个方案整请求 204 → 10 ms，读出 308 MB → 22 kB；文本搜索因 JS 与库内大小写折叠不同，只在候选上用 JS 判断） prompts 管理列表的租户过滤与分页下推 SQL（`data/prompts.ts:33`、`business/prompts/service.ts:91-94`）。
- ✅ **PG6**（`d086da2c` 特征测试、`6a6997f3` 实现与 product v17 部分索引；空闲轮询 42.5 → 0.75 ms，稀少租户 82.8 → 3.7 ms） 去掉工单事件轮询每秒一次的 `MAX(seq)` 聚合。
- ✅ **PG7**（`1f76ba7f`，clients/assets、admin 会话、voice_deletions 补 `id DESC`；`voice_registrations` 无兜底，未在范围内） service-admin clients、assets、admin 会话、voice_deletions 排序补 `id` 兜底列。
- ✅ **PG8**（`11b44f92` 特征测试、`5178851f` 实现；`/api/access` 2,932 → 11 条语句、654 → 11 ms，200 个客户端列表 3,696 → 18 ms；`syncRegistry` 每次请求调用一次） 消除 service-admin `/api/access`、`service-connections/clients` 的逐行补查。
- ✅ **PG9** 降低审计区间、content-provenance、security-audit users 每页重复聚合的代价。
  - 容量整改只覆盖 security-audit users 的读取超时：`readAuditUsers`、`readAuditUser`、`readAuditUserExport` 在只读快照里带 `statementTimeoutMs`（`34786a8b`，`data/security-audit/users.ts:66`）。
  - 已完成：`readAuditUsers` 每页对周期内全部记录聚合的问题由用户审计小时预聚合（U1–U7）与方案 A 解决；审计区间（A1–A5）、content-provenance 内容留存（P1–P4）已改。看板汇总已改为小时预聚合（0045、0047），不属于本条。
  - 设计：[PG9 审计聚合设计](PG9_AUDIT_AGGREGATION_DESIGN_20261226.md)（2026-12-26，用户审计小时预聚合、内容留存窄投影、审计区间可索引谓词；任务清单与待决策事项见第 7、8 节，U7 实测见第 9 节，查询调整与 Live 补测见第 10 节）。
  - 状态（2026-12-26）：U1–U7 完成；方案 A 查询调整（`8bb8c2db`）、多段区间整表物化的 Live 修复（`f0993308`）完成；Live 补测与默认 jit/并行度已测（设计文档第 10 节）。用户列表 30 天、10 万账号约 300 万对估算 `serial` 0.68 s、`prod` 0.3–0.4 s，达到 D1 的 1–2 s；按 2.1 万条/小时，两个 Live 小时再加约 0.03–0.05 s。内容留存 P1–P4 完成（`280cb208`、`79fa8362`、`c07760b2`、`3f7b31bf`）；审计区间 A1–A5 完成（`5b43261b`、`33a7fe33`、`7577c181`、`b20a6e17`、`8268839f`），超过 31 天的汇总改回原谓词（`6d64aea4`）。U9 因已达标不做；U8（可选，D5）未做。迁移 010 的生产列类型需上线前核实（D6）。`work_mem` 已由 64MB 降到 32MB（用户 2026-12-27 批准，设计文档 10.6 的 D，`875cfde5`）。
- ✅ **PG10**（`3c4e7ed7`，返回 400 `invalid_pagination`；`Infinity` 也返回 400） `api/admin/control.ts:31` 对 NaN、非整数 limit 返回 400；超过 200 静默截断的旧语义保留。
- ✅ **PG11**（`0fdc0d9d`，用户 2026-12-28 决定） `/me/generated-results` 改按 `(decided_at, id)` 升序分页（接口为 remake 新增，旧 id 游标会漏掉之后批准且 id 更小的结果）。
  - 游标是不透明字符串 `d.<base64url(JSON [UTC 微秒时间文本, id])>`（时间用 `to_char(... 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` 取出，不经 JS `Date`，保留微秒）；`next_cursor` 在还有下一页时为页末项位置，新增 `end_cursor`（本页末项位置，最后一页也有，空页为 null），供客户端下次增量拉取，否则最后一页之后无法续拉。
  - 旧 `gen_…` id 游标与任何格式错误的游标（含不存在的日期、微秒位数不对）返回 400 `invalid_pagination`，不当作位置解析，避免静默漏数据；客户端需从头拉取。
  - 已核实 approved 只有 `decideGeneration` 一处写入，同时设 `decided_at=now()`，所以 approved 行的 `decided_at` 必有值；列允许为 NULL 但没有写入路径。
  - product 迁移 v20（`0020-generation-inbox-cursor-index.sql`）新增部分索引 `generation_reviews_inbox_decided (account_id, decided_at, id) WHERE status='approved'`；旧索引 `generation_reviews_inbox (account_id, id)` 保留，现已无查询使用，可另行评估删除。
  - 测试：`tests/split/generated-results-cursor.integration.mjs`（先批准 id 大的再批准 id 小的、增量拉取不漏；同一毫秒内的微秒差异与同一 decided_at 的 id 兜底；分页不重不漏；非法与旧游标 400；账号隔离；EXPLAIN 走新索引），`tests/split/workflows.integration.mjs` 补 `end_cursor` 与旧游标 400。API 说明见 `REMAKE_V1_API_REFERENCE.md`。
- ✅ **PG12**（用户 2026-12-28 同意语义变化；`5ecad156`） `GET /admin/v1/product/reviews?q=` 的关键词搜索下推 SQL，不再在循环里逐批 `enrich` 后内存匹配。
  - 做法：有 `q` 时先向 Client 查“该租户内当前昵称包含 q 的账号 id”，再在案卷库用一条 SQL 取候选并带 `LIMIT`：`strpos(lower(concat_ws(' ', 快照名, case_id, work_id, publication_id, account_id)), lower(q))>0 OR account_id = ANY(账号 id)`，与原有状态、可见性、排序、游标、租户及可见工单过滤合并。候选再对当前昵称 `enrich`，用原来的 `toLowerCase().includes` 做最终判定，所以 SQL 多匹配的行会被剔除。`enrich` 查不到的行仍跳过，凑满 `limit+1` 才停，`next_cursor` 格式不变。`q` 为空时路径不变。
  - 账号查询复用已授权的 `POST /internal/v1/case-display`（API id `case-display`），请求体换成 `{domain:'review', account_name_contains, limit}`（不带 `ids`），返回 `{account_ids, truncated}`。没有新增 API id，`shared/service-apis.ts`、`communication-node/transport.mjs` 与 service-admin 授权测试不需要改，已保存的授权照常生效。租户范围沿用委托身份（超级管理员不限租户），只返回名下有审核记录的账号，`limit` 上限 1000，超出多取 1 个判定 `truncated`。Client 侧实现在 `data/cases/enrichment.ts` 的 `accountsByName`、`business/cases/enrichment.ts` 的 `searchAccounts`；Business 侧端口是 `SearchCaseAccounts`（`business/ports/case-archive.ts`），`CaseStore.list` 增加 `search`，`api/cases/enrichment.ts` 的 `caseAccountSearchPeer` 对应 `caseEnrichmentPeer`。
  - 回退到原逐批路径（`take=100`，结果不少于下推路径）的三种情况：匹配账号超过 1000 个（`truncated`）；`q` 含有大小写非 ASCII 字母（例如 `é`、`ß`、`Ω`，数据库 `lower()` 随库的 locale，C locale 不折叠，JS 会）；没有配置账号搜索。汉字、数字、符号和 ASCII 字母走下推。
  - 语义变化（用户已接受）：原逻辑把快照名、当前昵称、案卷号、作品号、发布号、账号号用空格拼成一串再子串匹配，q 可以跨两个字段的边界命中（例如快照名 `Zork`、昵称 `Nick`，`zork nick` 能命中）。下推后昵称与其他字段分别匹配，跨边界的子串不再命中。q 本身含空格、落在单个字段内的仍命中。
  - 残余风险：走下推路径的 q 只含 ASCII 或无大小写文字，但数据里的字段含 JS 会折叠成 ASCII 的字符时，数据库 `lower()` 可能不折叠，少匹配。已知只有开尔文符号 U+212A（`K`→`k`）和带点大写 I（U+0130），本机 PostgreSQL 18、`en_US.UTF-8` 下 `lower()` 已把两者折叠成 `k`、`i`，C locale 的库可能不会。
  - 部署顺序：先升级 Client，再升级 Business。旧 Client 对 `account_name_contains` 回 400 `invalid_request`，Business 的搜索会按该错误失败，不会静默回退。Client 不可用或未配置时，错误与原来相同（503 `admin_service_unavailable`，文案同 `enrich`）；差别只有“租户下没有任何案卷且 Client 不可用”时，原来不调用 Client 返回空列表，现在先查账号而返回 503。
  - 索引：不新增。案卷库候选来自 `case_files` 按 `(domain, tenant_id, case_id, source_version)` 的范围扫描（`case_files_latest`、`case_files_queue` 已有），`lower(concat_ws(...))` 不建表达式索引。Client 的账号查询对 `accounts` 顺序扫描，`product_reviews.account_id` 做哈希半连接。
  - 基准（`tests/bench-case-review-search.local.ts`，本机回环库，10 万个案卷、10 万个账号，首页 20 条，中位数；批量路径为旧实现）：账号名只命中 20 个账号 17.4 s → 0.60 s，向 Client 取的 id 从 10 万个（1000 次调用）降到 20 个（1 次）；快照名命中 20 个案卷、按案卷号命中 1 个、无命中均为 17.7 s 左右 → 0.60 s。候选筛选语句本身（`EXPLAIN ANALYZE`，不含列表既有的工单关联子查询）约 80 ms，其余时间应在 9.5 万个当前轮次行上的工单关联子查询和快照字节数计算，未单独测量。命中很多（`user-1` 命中 11% 的账号，超过 1000 个）时回退到逐批路径，多一次账号查询，5 ms → 28 ms；第一批就凑满一页时 3 ms → 12 ms。
  - 测试：`tests/split/case-review-search.integration.test.ts`，对同一份数据（90 个案卷、30 个账号、两个租户、部分案卷有两个轮次、部分在 Client 无记录）用真实 HTTP 的 Client 端点，比较下推与逐批路径的每一页和 `next_cursor`（45 个查询 × 6 种筛选/排序/页长 × 超级管理员与租户账号；含按字节排序的批量测量路径）；账号改名后只能按新昵称搜到；租户隔离；稀疏候选下分页不重不漏且向 Client 读取的 id 更少；跨快照名和昵称的边界（旧路径命中、新路径不命中的单独断言）；回退三种情况；Client 不可达与未配置的错误和原来一致，旧 Client 返回 400 时失败；Client 端点的作用域、`truncated`、非法请求。把 SQL 里的 `account_id = ANY` 去掉后其中 5 个测试失败。
- ✅ **PG13**（2026-12-28 用户决定“需要加上”并授权改变响应结构；调查与设计 `25c4e287`，详见 [PG13 设计与结果](PG13_GROWING_COLLECTIONS_20261228.md)；索引 `a7c5257d`，product 迁移 v19） 不分页的增长集合加上限或分页，已有字段与元素结构不变，只新增 `has_more`/`next_cursor` 与可选参数。
  - 工单消息（`d501e5ad`，用户端与管理端详情默认最近 100 条，`message_limit`/`message_cursor`；business-admin 加“加载更早的消息” `dca5dd14`）、会话候选（`0e821b5b`，默认最近 100 条）、记忆（`2ae8500d`，默认 200 条，保存存档仍读全部）、分享（`08a486fc`，默认 100 条，补 `id DESC` 兜底）、画像（`173d7e36`、`4e5a8469`，`/profile` 的 `facts_limit`/`facts_cursor`，默认 200 条；`/profile/facts` 没有 GET）。
  - service-admin：`/api/access` 默认仍全量以保持与 Python 对照一致，传 `collection` 才按 id 分页（`9d84d6d9`）；`/service-connections/certificates` 与 `/diagnostics` 默认最近 100 条（`2d618c79`），Client 视图内嵌的 `certificates`/`diagnostics` 数组未改。
  - 未做：service-admin 前端没有改用 `/api/access` 分页（三页与结果对账依赖全量）；xyuno-client 未改（`/memories` 超过 200 条会少于全量）。
  - 疑似旧问题已记入设计文档第 5 节，包括 `/api/access` 默认无 `ORDER BY`。
- ✅ **PG14**（2026-12-28 用户决定加 `has_more`，只提示、不加翻页；原有字段与条数不变，查询多取 1 条判断）：
  - service-admin `GET /api/audit` 默认模式（`95ae8c1e`，各来源取 101 条，合并后超过 100 条为 `has_more: true`，返回 `{items, has_more}`）、`GET /api/voices/bindings`（`6eaaa4ab`，`has_more`）、`GET /api/voices`（`e3a52aaa`，删除记录最多 50 条，新增 `deletions_has_more`）、管理员会话列表 `/api/admin-auth/sessions` 与 `/api/admin-users/:id/sessions`（`07b7bf6b`，`has_more`）。Python 对照测试（`audit.test.ts`、`voices.test.ts`）忽略新增字段并注释原因，另行断言其值。
  - xinyuzhou-api `GET /admin/v1/product/security-audit/guardrail-policies`（`2ee4477d`，`has_more`；`GuardrailPolicies.history` 改为返回 `{items, has_more}`）、看板推流 `audits`（`bf61aed0`，新增 `audits_has_more`）。
  - 前端（`b4a1143a` service-admin、`86ce6d65` business-admin）：共享包新增 `ListTruncatedNotice`，音色绑定页、管理员会话、防护策略版本、推流权重变更在 `has_more` 为真时显示“仅显示最近 N 条…”；操作结果核实在审计列表被截断且未找到操作时给出明确提示。`/api/audit` 默认模式与 `/api/voices` 删除记录目前没有页面直接展示，未加提示。
- ✅ **PG15**（`8a179b0f`）补分页边界测试。疑似旧问题只记录：同类参数错误码不统一；看板 `push_page` 对非法值静默纠正；`catalog/works`、`library/history` 游标接受 `1e3`、`0x10`；control 的 limit≤0 改为 1；control offset 越界不返回 `total`；service-admin 的 page 无上限：客户端列表 `limit=101` 与完整翻页不重不漏；`catalog/works`、`library/history` 的 `cursor>100000`；admin control 的 `limit=abc/1.5/201`；公告、prompts、dashboard 页码越界；service-connections、clients 的 page 边界。
- ✅ **PG16** 对 PG3–PG9 跑 EXPLAIN ANALYZE 基线（`tests/bench-*.local.ts`），决定先后顺序。2026-12-25 完成：脚本为 `xinyuzhou-api/tests/bench-pagination.local.ts` 与 `service-admin-server/tests/bench-pagination.local.ts`，方法、规模依据和全部数据见 `PAGINATION_EXPLAIN_BASELINE_20261225.md`。
  - 已有：PG4 对应的看板明细与汇总。`tests/bench-audit-records.local.ts` 对超过阈值的语句输出 `EXPLAIN (ANALYZE, BUFFERS)`，结果记在 `CAPACITY_REMEDIATION_PLAN_20261221.md` 4.7、4.11。容量整改另加了护栏、清理、数据接入、案卷补投、离线回填基准（`bench-guardrail*`、`bench-retention`、`bench-ingest`、`bench-case-relay`、`bench-audit-backfill`），不在 PG3–PG9 范围内。
  - 基线结果（本机回环临时库，单连接，数据全部在缓存，耗时为 `EXPLAIN (ANALYZE, BUFFERS)` 中位数；账号 10 万的“中等规模”及依据见详细文档）：
    - PG3：业务库 14 个候选索引，13 个把整表顺序扫描换成索引定位。规模 `conversation_memories` 100 万、`product_collections` 60 万、`billing.entries` 150 万等；现状 1.6–55 ms，其中记忆查询 50 ms（每个生成任务一次，`business/jobs/service.ts:372`），重度账号相册列表 1,304 ms（每个相册对 `product_collections` 整表扫描一次，现有部分唯一索引用不上 `account_id=… AND album_id=…`）；加索引后均在 0.3 ms 内（记忆 0.01 ms，重度相册 0.18 ms）。`billing.entries(tenant_id,user_id,id)` 普通用户已走唯一索引（0.05 ms），仅“历史多近期无流水”的用户 101 ms → 0.1 ms，57.6 MB，已于 2026-12-28 加（`5e050a63`）。service-admin 审计来源表 `created_at` 索引：超级管理员 `/api/audit` 五条语句合计约 266 ms → 1 ms 内，`gw_requests(tenant_id,created_at)` 租户范围 25 ms → 0.02 ms（`gw_requests` 属 C++ 网关，索引放哪里待定）。
    - PG5：1,000 / 5,000 个方案；整个请求 39–44 ms / 193–252 ms，瓶颈是每次读出全部文档（约 63 MB / 315 MB，一条 `SELECT document … ORDER BY id`）再在 Node 里过滤分页；下推租户过滤与分页并加 `owner_id` 表达式索引、平台方案部分索引，估算该页 12 ms → 1.8 ms（1,000 个）、77 ms → 8.8 ms（5,000 个），只返回一页字段。
    - PG6：200 万条事件（支持类约 7,500 条）；每个连接每秒一次的 `MAX(seq)` 约 95 ms，整表顺序扫描，64 个连接同时在线约 6 个核；支持事件稀少的租户取页语句 169 ms。部分索引 `product_events(seq) WHERE kind IN (…)`（0.18 MB）后 `MAX` 5–23 ms、稀少租户取页 4.4 ms；去掉每次 `MAX` 后常态只剩取页。
    - PG7：补 `id` 兜底前后 0.03–1.1 ms，无可测差异，不是性能项。
    - PG8：`/api/access` 超级管理员（150 个应用、2,375 台设备）2,932 条语句、618 ms，批量 6 条语句 SQL 合计 1.1 ms；客户端列表 50 / 100 / 200 个：250 / 919 / 4,059 ms、1,104 / 2,204 / 4,404 条语句，一页 20 个也全部补查，且每次链路读取先 `syncRegistry()` 读出全部资产，耗时平方增长；无 `status` 筛选时只补查当页，推算 200 个约 0.4 s。
    - PG9：用户审计 150 万条、30 天区间 18.8 s（7 天 6.1 s），15 条语句中 11 条各整表顺序扫描一遍，按行数线性外推 1,500 万条约 190 s，需要预聚合设计（目标参照 PG4 的 12–35 ms）；内容留存 45 万行 580 ms/页，计数和取页各投影全部行；service-admin 审计区间超级管理员 366 天 53.4 万条 838 ms、代理商 31 ms，PG3 的 `created_at` 索引对 `NULLIF(created_at::text,'')::timestamptz` 范围谓词无效。后两项收益未估。
    - 建议顺序：① PG3 业务库索引（一次迁移，先 `conversation_memories(conversation_id,id)` 与 `product_collections` 的两个索引）；② PG6 部分索引并去掉每秒 `MAX`；③ PG9 用户审计预聚合设计（与前两项并行启动，工作量最大）；④ PG8；⑤ PG5；⑥ PG9 内容留存与审计区间；⑦ PG3 service-admin 索引（先定归属）；⑧ PG7 改到相关接口时顺手补。

## 待决策

- ✅ **D1 连接池**（用户 2026-12-28 选项 C：对齐 1212 对照点）：client、worker 的主库连接池由 4 改为 8，邮件池保持 4，均固定值、不读环境变量（`3535b4b6`）。
  - 1212 出处（`fddef8b7`）：`webapp2/backend/db/database.mjs:27` 的 `Database` 构造参数 `max = 8`（主池，`webapp2/backend/api.mjs:67` 未传参，覆盖该进程所有业务服务）；`webapp2/backend/api.mjs:83` 邮件池 `new Database(postgres, schema, 4)`。1212 是单进程，没有 client/worker 角色拆分。
  - remake：`runtime/application.ts` 的 `mainPoolMax = 8`、`emailPoolMax = 4`，`createBusinessApi` 的所有角色（legacy、client、worker、migration）主库为 8；`pg.Pool` 惰性建连，migration 角色启动即关闭，不实际占用。`WorkerLease`、内容留存等直接用原始连接配置的路径不变。
  - 连接预算：client 12 → 16，worker 13 → 17，单套部署默认约 55 → 63、建议配置约 59 → 67（见 `HIGH_CONCURRENCY_PLAN_20261221.md` 第三节、`CAPACITY_REMEDIATION_DEPLOYMENT_20261222.md` 连接预算）。上线前须确认生产 `max_connections`（默认 100）并为迁移、运维预留。
  - 测试：`tests/endpoints/pg-concurrency.test.mjs` 对主池断言由 4 改为 8。
  - 副作用（`35fd0fd1`）：`test:endpoints` 每个文件各起一个 PostgreSQL 集群，主池 8 后 12 核机器上全并行运行时 `database_unavailable`（SQLSTATE 53300）明显增多（同一机器 A/B：主池 4 失败 4、4，主池 8 失败 9、5，其中 2 个是对主池大小的断言本身；各文件单独运行只有既有 2 个失败）。把集群的 `max_connections` 提到 200 没有改善，所以不是单集群的连接上限，更像整机资源；脚本改为 `--test-concurrency=4` 后 56 例失败 2、无 53300，与改前基线一致。根因（整机哪项资源耗尽）未查明。
  - 已完成（早先）：business-admin 的 Admin_Pool 由 `BUSINESS_ADMIN_DB_POOL_MAX` 配置（`596a6cf7`，`runtime/config.ts:38-41`，1–32，未设置为 4）；Guardrail_Pool 由 `BUSINESS_ADMIN_GUARDRAIL_POOL_MAX` 配置（`eb2a37c8`、`b4e07ad3`，默认 4）。
  - 未动：service-admin-server 写死 `max: 4`（`runtime/server.ts:80`、`runtime/connection-control-main.ts:10`），1212 无对应实现（该服务由 Python 重写），保持不变。
- ✅ **D2 共享规则搬迁**（用户 2026-12-28 决定：新建后端共享 TS 包）：新建 `xyuno-backend/packages/xinyuzhou-service-rules`（`@xinyuzhou/service-rules`，`58b61c71`），各服务改引用（`e84a5bbf`）。
  - 包内容：`./service-apis`（目录全文、`validateServiceApiIds`、`serviceApiRules`，原样迁入）与 `./rules`（`compileRules`、`authorizedByRules`、类型 `CompiledRule`）。无运行时依赖；导出直接指向 `.ts`，`rules.ts` 对目录只用 `import type`，所以 node 类型剥离（22.18+）与 bun 都能直接加载。包内 6 个测试（目录 id 唯一与稳定、`validateServiceApiIds`、`serviceApiRules`、规则匹配）与 `tsc --noEmit`。
  - 引用：xinyuzhou-api 删除 `src/shared/service-apis.ts` 与 `./shared/service-apis`、`./api/direct-authorization` 两个导出（后者只为 service-admin 测试取纯函数而开）；`direct-authorization.ts` 保留 express、fs、环境变量部分并从新包取规则函数。选择一次改完而不留兼容再导出：引用点都在本仓库（service-admin-server 5 处源码与 2 个测试、communication-node 的 1 个测试、xinyuzhou-api 的 1 个测试），留一份再导出只会让两条路径并存；回滚用 `git revert e84a5bbf` 即可。communication-node 没有 package.json，测试改用相对路径 `../../packages/xinyuzhou-service-rules/src/service-apis.ts`。
  - 依赖与锁文件：xinyuzhou-api 与三个 services 加 `link:../../packages/xinyuzhou-service-rules`。四个 bun.lock 只新增该包的 workspace 声明与 link 条目（及 xinyuzhou-api 本地条目里新增的依赖字段），注册表条目逐项与改前一致。三个 services `bun install --frozen-lockfile` 通过。
  - 生产打包：服务在容器内用 `bun run start` 直接加载 `.ts`，镜像按 `package-server.ts` 产出的发布包构建，所以 `package-server.ts` 把包放进 `vendor/xinyuzhou-service-rules`（只含 `src/*.ts` 与去掉脚本和 devDependencies 的 package.json），改写 manifest 与 lock 中的本地路径；`deploy/containers/Dockerfile` 补 COPY 并在依赖阶段加载检查。service-admin-server 的 `connection-control.mjs` 由 `bun build --packages=bundle` 打入。已实际打出三个发布包，解压后 `bun install --production --frozen-lockfile --ignore-scripts` 通过，`@xinyuzhou/service-rules/*` 与 `xinyuzhou-api/runtime/server` 可加载，bundle 内含目录。未执行 Docker 镜像构建（`containers.test.ts` 需要 Docker）。
  - 测试（与基线对照）：xinyuzhou-api `bun run test` 106 通过；两份 `tsc --noEmit` 干净；`test:endpoints` 54 通过 2 失败（基线 2）；`test:all` 410 通过 6 失败（基线 6，同名）；`test:envelope` 通过；communication-node 10/10；xinyuzhou-api `taxonomy-api` 与 `direct-authorization` 8/8。service-admin-server `bun run test` 144 通过 8 失败（基线 9 个环境失败；其中 7 个是 Linux ffmpeg/flock 与 Docker 卷、Pillow、ffprobe、Python 对照和管理 HTTP 的环境用例，1 个是下一条的目录用例；比基线少 1 个，没有逐个对照是哪一个），`tsc -p tsconfig.build.json` 通过，`bun run check` 只剩一条迁移前就存在的 TS6059（测试用相对路径引用 `../../xinyuzhou-api/.../access-log-paths.js` 超出 `rootDir`）；business-admin-server `bun run test` 686 通过 11 失败（基线约 12–13，失败用例是 PG 超时与负载类、bun 下没有 `req.socket.getPeerCertificate` 等，没有一个涉及 service-rules）；client-server 的 `bun run test`（`packages.test.ts`）在启动 business-admin-server 一步失败，原因是测试没有提供 `BUSINESS_ADMIN_DATABASE_URL`（business-admin 自己的脚本因此忽略该文件），client-server 一步已通过，与本次搬迁无关。
  - 当时未修的旧问题（已于 2026-12-28 处理，`a59176ff`）：service-admin-server `service-api-catalog.test.ts`「every product admin route that Business forwards to the Client is in the catalog」失败。原因分两类：Business 本地处理的路由（`security-audit/*`、工单流程、提示词、词库、用户摘要等）被误报，测试改用 Business 路由所用的路径谓词判定；真实缺口是 14 个 Business 转发给 Client 但目录缺条目的接口（账号摘要、兑换码导出/领取/作废、公告定时发布与取消、`security-audit-links`、内容溯源 7 项），已补入目录。`announcements/summary` 由 `b2c.announcements.detail` 覆盖，作为测试的显式例外，不单列授权项以保持现有授权行为。上线后运营需要在「服务间通信 → 授权」勾选这些新项并重新下发，见 `SERVICE_COMMUNICATION_AUTHORIZATION_DESIGN.md` 4.10.2。TS6059 同日修复（`90b4a1da`）：`tsconfig.json` 去掉 `rootDir`，只在 `tsconfig.build.json` 设 `rootDir: "."`，构建产物文件列表与改前逐项相同（254 个）。
- ✅ **D3 疑似旧问题**：用户 2026-12-28 同意修复优先批次，每条单独提交，先补在改前代码上失败的测试再修；T13 特征测试里锁定旧行为的断言改为新期望并注明「D3 用户 2026-12-28 授权修复」。其余条目（中等、低）见下，第三批已处理其中的 T13-4、5、9、11 与 T16 五条。
  - 优先批次已修：
    - 路由前缀分段边界：`/admin/v1/productivity`、`/integrations/v1/promptsx` 在传输层返回 404（`92a68fee`，T13-6、7）；`createAdminDispatcher` 的 product 前缀（`4891e80a`，T13-3）；`POST /v1/models`、`GET /v1/chat/completions` 返回 404「业务接口不存在。」，不再截 7 字符进 resources，权限门槛顺序不变（`8cca666b`，T13-1）。
    - 非法路径编码返回 400：账号命令 `PATCH /accounts/%ZZ`（含 `/sk`）在转发前返回 400 `invalid_account`，命令不执行（`d2f5e76f`）；voices 返回 400 `invalid_voice_id`，解码仍在原位置，校验顺序不变（`2e85086f`，T13-2）；`/internal/v1/model-prices/%ZZ` 返回 400 `invalid_model`（`f58d1e0b`，T13-8）。
    - Q2 `jobFailure` 保留真实 code/message（`a04b33e5`）：1212 的 `failJob` 对任何 `BusinessError` 都保留 code/message、details，remake 因状态表缺项而丢失，按旧版语义补齐。
    - Q8 安全响应头：内部信封失败响应补 `Cache-Control: no-store` 与 `X-Content-Type-Options: nosniff`（`9e1c05fe`）；service-admin `runtime/server.ts` 补 nosniff（`e16eb5aa`）。
  - 第二批已修（2026-12-28，同样先补在改前代码上失败的测试）：
    - Q11 `catalog/works` 改用排序值加 id 的不透明游标（`c.` 开头），只对返回页计算 heat、点赞数等卡片列；空游标与 `0` 仍是第一页，其他数字游标返回 400 `invalid_pagination`（`77964589`）。客户端 `xyuno-client/legacy/src/views/ExploreView.vue` 只回传服务端给出的 `next_cursor`，不拼偏移量，无需同步；管理端不调用该接口。
    - Q12 管理端工单列表游标带首页读取时刻，已读分组与已读筛选按该时刻判断；旧三元素游标继续按当前状态（`de73e1ed`）。business-admin 前端（`live/compat/v0/legacy-product.ts`）把 `next_cursor` 当不透明字符串回传，无需同步。
    - Q3 内部监听器与案卷展示接口的规则错误经 `asHttpFailure` 映射为对应 4xx（`953be828`）。Q4 「案卷事件尚未确认。」只用于案卷事件路由，其余监听器路由用通用 500 文案，失败带 `retry_after` 时发 `Retry-After`，503 缺省 5 秒；信封快照里 7 个非案卷事件路由的 500 正文随之更新（`dea467d6`）。Q5 检测模板损坏返回 500 与准确文案，报告本身无效仍为 400（`f3504cbb`）。
    - Q10 工单详情 GET 不再对工单行加 `FOR UPDATE`：用户端 GET 为普通读，PATCH 仍先锁行；管理端详情读取不加锁，标记已读改为只更新未读行的条件 UPDATE（`a9f9b896`）。
    - 非法路径编码返回 400：账号历史、账号详情 `invalid_account`，提示词 `invalid_prompt_id`，工作量详情 `invalid_workload`（`52b38f67`）；service-admin 的 admin-users 与 model-catalog 路径返回 400「请求路径编码无效。」（`985fd872`）。
    - Q14 service-admin 数据库检查接口新增参数 `q`（最长 200 个字符、不含 NUL）：在该表可筛选且名称不含敏感词的列上做不区分大小写的字面匹配，与 `field`/`value` 筛选取交集，总数与分页用同一条件，SQL 全部参数化，JSON 与长文本列不参与（后端 `e8472db7`）；前端搜索框停顿 350 ms 后带 `q` 请求、重置页码，「查询共 N 条」即搜索结果总数，其他页面的当前页搜索不变（前端 `3798cf2a`）。Python 对照测试 `control-http.test.ts` 只比较不带 `q` 的请求，`q` 是 Node 端新增参数，专用测试为 `tests/database-inspection-search.test.ts`。
  - 第二批与 Q14 之后的全量回归（2026-12-28，HEAD `a59176ff`，对照 `1aef333e`；基线在临时 worktree 里同命令重跑，用完已移除）：
    - xinyuzhou-api：`bun run test` 106 通过；`test:endpoints` 62 通过 2 失败（HTTP core、authentication HTTP，与基线同名；53300 没有出现）；`test:all` 413 通过 6 失败（500 simultaneous business reads、business verification history、customer ordering、pilot tenant、procurement account、review facets，与基线同名）；`test:envelope` 通过；`tsc --noEmit` 与 `tsc -p tsconfig.production.json --noEmit` 干净。
    - service-admin-server：`bun run test` 基线 142 通过 8 失败，现 147 通过 7 失败。失败名单逐名比较，现在的 7 个都在基线里（Linux 命名卷 flock、Linux ffmpeg/flock、预览真实 PG 与 Python 对照、管理 HTTP 上传、role image Pillow、ffprobe、`control-http` 的 Python 对照，原因是本机缺 ffmpeg/Docker，且 Python 对照的库缺 `platform.app_drafts`，基线同样失败）；基线多出的一个失败是目录用例，已由 `a59176ff` 修复。通过数多出的 5 个：目录用例 1、Q14 搜索 1、`985fd872` 的路径编码 1，另 2 个是另一会话尚未提交的 `postgres-lifecycle` 测试。`bun run check`、`bun run build` 通过，构建产物文件列表与改前相同。
    - business-admin-server：`bun run test` 基线 687 通过 1 跳过 10 失败，现 691 通过 1 跳过 10 失败，两边失败名单相同（moderation 并发 PG、M10 三例、rollup close、managed mTLS、moderation role 两例、pre-aggregation 等价、installed release 目录）；跳过的 1 例是 100 万行账号列表的 30 天查询超时用例，为原有跳过。
    - 其他：communication-node `test:communication` 10/10；`@xinyuzhou/service-rules` `bun test` 6/6 与 `tsc --noEmit` 干净；xinyuzhou-api 的 `direct-authorization` 2/2。xyuno-business-admin 164 个文件 1149 个测试通过，`bun run build` 通过；xyuno-service-admin 23 个文件 102 个测试通过，`bun run build` 与 `tsc --noEmit` 通过。没有新增失败。
    - 环境：service-admin-server 的 Python 对照需要 `/private/tmp/xyuno-python-control-acceptance`（指向 `/tmp/xyuno-pg1-venv`）。该目录已被系统清理，本次按 `xyuno/apps/webui/requirements.txt` 重建了 venv 并重建软链。
  - 第三批（Q13 错误码统一，2026-12-29，用户 2026-12-28 决定；每批一个提交，先补在改前代码上失败的测试，被改的特征测试期望逐条注明「Q13/D3 用户 2026-12-28 授权」）：
    - 响应头：405 带 `Allow`（批 1 `6ff2fc5f`）；`details.allow` 生成响应头，不写入正文，四种信封形状不变。
    - T13-4（批 2 `26a67afc`）、T13-5（批 3 `b1889090`）、T16-2（批 4 `cd3abefe`）：能力写与运营入口表按路径限定方法，错误方法返回 405。T16-1、T16-4（批 5 `ab8536b7`）：列表读取多余路径段返回 404。T16-5（批 6 `8be60546`）、T16-3（批 7 `2fb22eeb`）。
    - T13-9（批 8 `12548f1f` adminListener，批 9 `639c877d` 案卷监听器）：监听器路由区分大小写。T13-11（批 10 `960b5244`）：含 `//` 的管理路径在路由阶段返回 404，范围比设计缩小，见 `ERROR_CODE_UNIFICATION_20261229.md` 实施记录。
    - 分页码统一为 `invalid_pagination`，`library/history` 游标、看板 `push_page`、control `limit` 三处宽松解析改为严格（批 11 `bf32669d`，PG15）；幂等、版本、方法、权限、不存在、解析失败的同义码统一（批 12 `cd925fcf`）；通用校验与分页的英文消息改中文（批 13 `6a539360`）。
    - 对外可见的行为变化（状态码、code、响应头、信封快照）与部署注意事项见 `ERROR_CODE_UNIFICATION_20261229.md` 末尾「对外可见的行为变化」。
  - 第三批之后的回归（2026-12-29，HEAD `18898fe8` 加测试修复 `035966fa`，对照 `2a1d13a2`；基线在临时 worktree 同命令重跑，用完已移除）：
    - business-admin-server：`bun run test` 需 `XINYUZHOU_TEST_PG_BIN`、`XINYUZHOU_TEST_PG_LOOPBACK=1`、`XYUNO_SPLIT_ENDPOINTS=1`、`XYUNO_CASE_TEST_LOOPBACK=1`，PG 用本机 127.0.0.1:5432。基线 687 通过 1 跳过，9 个失败名（另有同名重复计数，bun 报 13）；改前的 HEAD 为 707 通过 1 跳过 9 失败，失败名单与基线逐名比较，只有两处不同：基线多出 1 个并发清理用例（5 秒超时，现已通过），HEAD 多出 `model-distribution-view.test.ts` 的价格事务用例。后者由 Q13 批 5 引起：该用例断言 `/prices/anything` 与价格列表同一读取，批 5 起该路径返回 404。已改为断言 404 `not_found` 并注明「Q13/D3 用户 2026-12-28 授权」（`035966fa`），该文件 3/3 通过。其余 8 个失败（moderation 并发 PG、rollup close、managed mTLS、moderation role 两例、review 关键词搜索、pre-aggregation 等价、installed release 目录）与基线同名同因，未改。
    - service-admin-server：`bun run test` 147 通过 7 失败，与基线一致（7 个环境失败：Linux flock 两例、ffprobe、Pillow、预览真实 PG、管理 HTTP 上传、`control-http` 的 Python 对照）；Q13 没有改动该目录与共享包。只设 `XINYUZHOU_TEST_PG_BIN`（不设 `XINYUZHOU_TEST_PG_LOOPBACK`，让测试自起私有 PG）；若同时设了 LOOPBACK，审计范围等测试会因共用 PG 多出 4 至 6 个失败，属环境差异。Python 对照 venv 再次被系统清理，按 `requirements.txt` 用 python3.12 重建并重建软链。
    - xyuno-business-admin `bun run build`、xyuno-service-admin `bun run test`（23 个文件 102 个测试）与 `bun run build` 通过。
  - 其余待排期：T13-10、Q6、Q7、Q9。
  - 同类未修（本次只改清单内的条目）：`decodeURIComponent` 无保护的其他位置 `api/ingest/account-history.ts:8`、`api/ingest/user-summaries.ts:39,72`、`api/cases/workflows.ts:53`、`api/prompts.ts:10`；T17 路由表中 `/admin/v1/product/prompts` 等前缀判断是否都有分段边界未逐条核对（特征测试 `route-characterization-business-admin.test.ts` 里的 `/promptsx` 仍转发）。
- ✅ **D4** `tsx` 已显式加入 xinyuzhou-api 的 devDependencies（`4.23.15`，`88afea38`）。
  - 背景：根目录 `AGENTS.md:10` 已规定包管理与脚本统一用 bun（`2c2cf51b`）。`tsx` 原先只是 drizzle-kit 的传递依赖，而 `xinyuzhou-api/package.json` 的 `test:tsx`、`test:split-integration` 等脚本直接用 `node --import tsx`。
  - 做法：`bun add -d tsx@4.23.15 --exact`（与 `bun.lock` 原先解析的版本相同）。`bun.lock` 只多了 workspace 声明里的一行 `"tsx": "4.23.15"`，`tsx`、`esbuild@0.28.2` 等解析版本不变；`service-admin-server`、`business-admin-server`、`client-server` 的 `bun install --frozen-lockfile` 通过，它们的锁文件没有变化。`service-admin-server/tests/model-delivery*.test.mjs` 只在注释里提到 `node --import tsx`，该包 `scripts` 不使用，未加。

## 疑似旧问题（只记录）

- ✅ **Q1** 主池 `max:4` 来自 11-16 快照，1212 对照点为主池 8、email 池 4；已按 D1 处理（`3535b4b6`）。
- ✅ **Q2** `jobFailure` 状态表缺 402/413/504 与非标准状态码，failJob 记为 `generation_failed`，丢失真实 code/message（`a04b33e5`，D3）。402/413/504 加入状态表；其余错误状态按 `upstream` 转为业务错误并记住原状态码，请求路径经 `jobHttpAsync` 仍按原状态码应答。1212 `jobs/service.mjs:2135、2202` 对任何 `BusinessError` 保留 code。失败记录里的 message 不再是固定的「生成未完成，原对话已保留。」，而是上游原文。
- ✅ **Q3** `review-http.ts:244`、`api/cases/enrichment.ts:24` 未调用 `asHttpFailure`，规则错误报成 500。已修（D3，`953be828`）。
- ✅ **Q4** `api/cases/archive-listener.ts:36` 的 500 文案「案卷事件尚未确认。」覆盖其上挂载的全部路由，且失败不发 `Retry-After`。已修（D3，`dea467d6`）。
- ✅ **Q5** 数据库检测模板损坏时返回 400「检测报告无效。」。已修（D3，`f3504cbb`）：模板损坏返回 500，报告本身无效仍为 400。
- 📝 **Q6** `taxonomySnapshotReader` 可能在建池后同步抛错，`createBusinessApi` 无清理，legacy 角色下 product 定时器可能已启动。
- 📝 **Q7** service-admin 内嵌 technical 运行时的链路无任何测试。
- ✅ **Q8**（D3）内部信封失败响应补 `no-store`、nosniff（`9e1c05fe`，T9 逐字节快照 98 例中 67 个失败例只多这两个响应头，4 个已有 `private, no-store` 的只多 nosniff，正文与其余响应头不变，成功例不变，Node 与 Bun 均通过）；service-admin `runtime/server.ts` 补 nosniff（`e16eb5aa`）。**CSP 未加**：该服务只返回 JSON 与下载，不提供页面（仅 Python 对照的 501 错误页除外），仓库里也没有托管前端静态文件的配置，页面需要的 script/style/connect/img 来源无从确认，页面 CSP 应由托管静态文件的一侧设置。
- 📝 **Q9** `releases/` 产物为旧版，与当前打包脚本不一致；compose 中无 connection-control。
- ✅ **Q10** 工单详情返回全部消息，GET 请求还加 `FOR UPDATE` 行锁（旧行为）。2026-12-28：消息已分页（PG13）；`FOR UPDATE` 已去掉（D3，`a9f9b896`）。
- ✅ **Q11** `catalog/works` 用 OFFSET 翻页而排序列会变，翻页可能重复或遗漏；每页对全部匹配作品计算 heat（旧行为）。已修（D3，`77964589`）。
- ✅ **Q12** 管理端工单列表游标含 `is_read`，打开工单后换组，翻页可能重复或遗漏（旧行为）。已修（D3，`de73e1ed`）。
- ✅ **Q13** 错误码统一（用户 2026-12-28 决定统一，原记为「不建议统一」；设计 `ERROR_CODE_UNIFICATION_20261229.md`，`dc14a8aa`；实施记录与部署清单见该文末）：批 1 `6ff2fc5f`、批 2 `26a67afc`、批 3 `b1889090`、批 4 `cd3abefe`、批 5 `ab8536b7`、批 6 `8be60546`、批 7 `2fb22eeb`、批 8 `12548f1f`、批 9 `639c877d`、批 10 `960b5244`、批 11 `bf32669d`、批 12 `cd925fcf`、批 13 `6a539360`，批 14 为本次文档回写。默认条数、分页参数名、分页方式与成功响应形状不在范围内，仍按各接口的旧协议。
- ✅ **Q14** service-admin 数据库检查页只在当前页搜索，却显示「查询共 N 条」，与 `ADMIN_UI_GUIDELINES.md:151,153` 冲突。已修（D3，后端 `e8472db7`，前端 `3798cf2a`）。

## 确定不做

- ✖ 错误模型完整版（数据层改抛语义错误）：6 个以上入口只认 HTTP 版错误，改动会让 503 变 500。
- ✖ 组合根生命周期整体抽取：ready、close、sockets 存在初始化环。
- ✖ 拆分 `data/schema/tables.ts`：生成文件（`generate-orm-schema.py`）。
- ✖ 统一 data 目录风格：两种风格对应旧版移植与 remake 新增，来源清楚。
- ✖ 统一运行时：`BUILD_DEPENDENCIES.md:32` 已决定使用 Bun，且 `bun:sqlite`/`bun:ffi` 与 connection-control 分别依赖 Bun 和 Node。
- ✖ service-admin 失败响应统一补 `code`：`API_INVENTORY.md:21` 禁止，Python 对照测试会失败，前端不读取。
- ✖ 改后端 URL 路径：v0 依赖新旧后端同路径，签名与已入库幂等指纹绑定路径；浏览器侧统一已由代理完成。
