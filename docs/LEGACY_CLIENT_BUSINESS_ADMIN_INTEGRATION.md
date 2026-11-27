# 旧用户前端接入新 Client 与 Business Admin 方案

日期：2026-11-26。状态：接入方案与业务补齐；API v0 入口和生产切换尚未实施；本地业务迁移与运行验证见补齐记录。

2026-11-27 追加：[Business Admin v0/v1 切换方案](API_VERSION_SWITCH_DESIGN.md)已明确登录页选择管理旧 xyuno 或 remake。管理目标切换与本文用户 `/api/v0/*` 兼容协议是两条独立任务；前者先接旧管理认证和运营 API，本文的旧用户登录、初始化、草稿接入计划继续保留，不作为管理登录接口。

本轮业务实现与验证结果见[业务能力补齐记录](BUSINESS_COMPLETION_20261126.md)。下文入口设计、迁移和回滚约束继续有效，已补齐能力按该记录区分测试与本地运行生效状态。

旧前端兼容协议命名为 **API v0**，入口规划为 `/api/v0/*`；保留现有新 Client API 的路径和契约，不重新命名或升级其版本。两个入口复用同一套新 Client 业务服务和业务数据库。Business Admin 通过既有内部管理协议接入新 Client，并使用独立 Business 数据库保存账号副本、案卷和流程。旧浏览器原请求路径通过明确的代理规则映射到 API v0，不要求旧前端立即修改地址。

本方案只整理检查结果和后续工作，不授权部署、提交、推送或生产数据操作。检查依据为本轮静态审查；仓库存在并行开发，记录时 HEAD 为 `03cd478daac1f046045da94cd2ee1ce6be7a18b3`，未提交改动不属于固定版本。实施前应固定待发布提交，重新核对涉及接口和迁移脚本。构建或历史受控验收不代表目标环境已经可切换。

## 1 核心问题与入口选择

“保留现有入口给新 client，同时让旧前端接入”需要分开处理浏览器入口和业务实现。入口分开，业务数据统一；兼容层只适配协议，不复制审核、计费、权限等业务规则。

这里的 **Client 后端** 指 `xyuno-backend/services/client-server` 及其复用的业务实现，**新 Client 前端** 指 `xyuno-client/`。后者当前 README 标明是暂停的 React 演示工程，不能把它作为已接通真实后端的用户入口，也不需要为本次兼容方案继续开发它。

### 1.1 目标结构

```text
旧用户浏览器
  → 原用户域名及 /webapp2/ 静态入口
  → 原请求路径经代理映射
  → API v0 旧前端兼容入口 /api/v0/*（拟新增）
      ├─ 原用户协议 → 新 Client 业务服务
      └─ 经确认的网关通道 → 原 C++ 网关

新 Client 前端及其他现有调用方
  → 现有 Client 公共 API 入口和契约（保留）
  → 同一套新 Client 业务服务
      → Client PostgreSQL 权威业务数据
      → 唯一 worker、业务事件及上游资源

Business Admin
  → Business Admin Server → Business PostgreSQL
      ├─ 内部管理调用 → 新 Client → 业务数据变更
      └─ 案卷接收与回执 ← 新 Client outbox
```

API v0 是旧前端兼容协议名称，`/api/v0/*` 是规划的入口命名空间，不表示路由已经实现。兼容服务暂称 `legacy-client-compat`，该名称也不表示已有目录或服务。首选为后端单独的入口组合与监听端口，由反向代理把旧用户域名下已确认的请求映射到 v0 路由；是否独立进程在容量和会话通知验证后确定，不为隔离 URL 直接增加未经验证的多实例。

### 1.2 入口与数据职责

| 入口 | 对外契约 | 后端职责 | 禁止的耦合 |
| --- | --- | --- | --- |
| API v0 旧前端兼容入口 | 服务侧为 `/api/v0/*`；代理映射后保留旧浏览器使用的 host、`/webapp2/`、API 相对路径及 hash 深链接 | 旧请求和响应适配，使用新 Client 的同一业务用例 | 不修改新公共 API 来迁就旧字段；不自行查库实现业务；不继续写旧库 |
| 新 Client 公共入口 | 保留现有路由、DTO、鉴权、错误及流式协议 | 继续服务现有和未来新调用方 | 不混入按 User-Agent 猜测版本的分支 |
| Business 管理入口 | 管理员认证与 `/admin/v1/*` | 本地流程、案卷、账号副本；委托 Client 执行业务写入 | 不使用用户 SK 代替管理员身份 |
| Client 内部入口 | `/internal/v1/business-admin/*` 等已实现服务协议 | 验证服务身份与委托 actor，保持领域权限、幂等和回执 | 不由公网用户路由透传，不接受浏览器自行声明 actor |
| 原网关与资源控制面 | 保留已确认的网关、管理控制面和资源协议 | C++、独立 Python 资源适配器维持原职责 | 不因后台迁移替换这些服务 |

API v0 的服务侧路径与旧浏览器可见路径分开：不强迫旧页面把全部 URL 改为 `/api/v0/*`。独立域名或原域名的独立 upstream 配合明确映射，可保留旧 Cookie Path、WebSocket 和资源 URL。开发验证可使用独立端口；生产域名、端口和证书另列环境清单，不在此猜定。若确需同 host 共存，则由明确路径或固定部署配置分流，不使用用户身份、随机流量或浏览器特征决定数据源。

v0 仅覆盖经确认的旧用户接口。`/admin/v1/*` 与 `/internal/v1/*` 不映射或暴露到 v0；静态资源也不因命名而成为 v0 API。WebSocket、流式请求及上传分别核对路径、认证与传输契约，不能声称通过一次通配改写即可全部兼容。

兼容入口也不能无条件代理所有路径。逐接口确认相同协议后可透传；有字段、状态码、分页或流差异的接口使用明确适配器。遵守 API、业务、数据三层边界，统一调用业务服务。只有必须独立部署且内部调用契约已验证时，才采用额外 HTTP 转发；不能用管理员身份代理普通用户请求。

### 1.3 现有系统在准备阶段如何保持不动

准备和演练阶段，旧生产入口、旧后端和旧数据库继续运行，新兼容入口连接隔离的数据副本。现有新 Client 公共入口及契约不改。通过验收后，在切换窗口将旧用户域名的 API upstream 指向兼容入口；静态前端可保持原构建产物和 URL。

此处“暂不动”指准备阶段不改生产及保留新 API 契约。正式切换仍必须改变旧用户 API 的路由落点，并关闭旧系统相关写入口；否则旧用户写旧库、新后台写新库，会形成两套互不一致的数据。

## 2 已检查的旧新业务链路

### 2.1 旧 Admin

旧 `ProductAdmin.vue` 通过 `/admin/v1/*` 请求 Node ProductService，携带管理员 Bearer，写操作携带 `Idempotency-Key`。注册邀请码另由 EmailAuth 处理。旧业务主库使用 PostgreSQL；SQLite 是旧 workspace 兼容存储，不是全部业务数据。

| 操作 | 旧写入与下游结果 | 新系统承接点 |
| --- | --- | --- |
| 商品维护 | 写 `product_catalog`，用户商城读同表 | Client 商品领域及用户查询 |
| 作品审核 | 更新 `product_reviews`、写 `shared_works`、产生 `work_reviewed` 事件 | Business 工单决定，Client 执行业务写入和用户事件 |
| 停用账号 | 更新 `accounts`、吊销会话，用户请求重新检查状态 | Client 账户权威记录及会话吊销；Business 副本同步 |
| 客服、活动参与、结算、提现 | 对应业务服务更新状态及关联记录 | 已有 Client 业务领域与内部管理 API |
| 邀请码 | 注册邀请码走 EmailAuth 分支 | 保留该认证业务依赖，不能仅迁 ProductService |
| 用户通知 | 事务内写 `product_events`，WebSocket 通知重读 | 保留事件顺序、水位、权限和重连行为 |

旧端证据：[`ProductAdmin.vue`](../../xyuno/webapp2/src/views/ProductAdmin.vue)、[`product.ts`](../../xyuno/webapp2/src/services/product.ts)、[`api.mjs`](../../xyuno/services/xinyuzhou-api/backend/api.mjs)、[`database.mjs`](../../xyuno/services/xinyuzhou-api/backend/db/database.mjs)、[`operations.mjs`](../../xyuno/services/xinyuzhou-api/backend/product/operations.mjs)、[`accounts.mjs`](../../xyuno/services/xinyuzhou-api/backend/product/accounts.mjs)。旧仓链接供本地对照，不是本仓库部署依赖。

### 2.2 新 Business 与 Client

新 Business 本地处理账号副本、案卷和流程，其他运营操作转到 Client 内部接口。商品、发布作品、账号有效状态及财务领域仍以 Client 为权威。旧 Node 不支持新内部路径及服务 token／委托 actor 协议，不能直接当作新 Business 的 peer。

审批链路为：Client 提交并持久化 outbox → Business 接收案卷与工单 → 查询原幂等回执并预留审批意图 → Client 执行业务变更与用户事件 → Business 核对 applied、refused 或 unknown。开启案卷约束后，不能用旧直接审批接口绕过意图和回执。

实现依据：[`runtime/business-admin.ts`](../xyuno-backend/services/xinyuzhou-api/src/runtime/business-admin.ts)、[`api/review-http.ts`](../xyuno-backend/services/xinyuzhou-api/src/api/review-http.ts)、[`business/cases/service.ts`](../xyuno-backend/services/xinyuzhou-api/src/business/cases/service.ts)、[`api/cases/archive-listener.ts`](../xyuno-backend/services/xinyuzhou-api/src/api/cases/archive-listener.ts)。

## 3 API 与协议补齐清单

下表区分已确认缺口、兼容接入工作与待验证项。不能将待验证项直接称作缺少实现，也不能把已有接收 API 当作完整同步链。

| 编号 | 状态与任务 | 完成条件 |
| --- | --- | --- |
| A01 | 待新增 API v0 `/api/v0/*` 兼容入口与路由白名单 | 旧前端可保持原 URL，代理逐项映射到 v0；每个实际调用均有目标、认证和响应映射；未知路由明确拒绝；管理／内部接口不暴露；新公共 API 回归不变 |
| A02 | 待逐项确认旧用户 API 的兼容差异 | 生成方法、路径、参数、响应、错误、分页、revision、幂等及流式语义矩阵；相同者透传，不同者适配；不能只检查路径存在 |
| A03 | 已新增基于 Client 内部账号列表的持续发现轮询与持久 cursor，已知账号资料刷新保持 revision 保护 | 发现与重放定向测试通过；分页缺席不推断删除，tombstone 不复活。本地同步水位和目标环境验收见补齐记录 |
| A04 | 工单租户筛选已贯通 UI、API 和业务查询；旧 tickets 同样过滤 | 超管可筛选，租户操作员不可越界；定向测试通过，运行状态见补齐记录 |
| A05 | 已实现真实热门卡片浏览／使用双榜：`cards_top`、`cards_top_by_usage` | 定向后端与前端测试已通过；按补齐记录核对统计口径、历史未采集数据和本地运行版本 |
| A06 | 已恢复仅 `superadmin` 读写模型价格，并在 adminHandle 前置鉴权 | 定向测试通过；旧幂等回放也不得绕过权限 |
| A07 | 已补 `3d/15d`，自定义上限对齐 92 天 | 后端与前端定向测试已通过；首发仍须核对目标数据和当前运行版本 |
| A08 | 账号本地历史已恢复 `before/next_day` 分页，定向测试 3 项通过；深搜 422 为原设计预留 | 同步首次拉全历史、后续按缓存覆盖边界复用；异常保留副本。深搜不作为漏迁，未来启用独立立项 |
| A09 | Client 账号列表与导出已精简 `display.name` 投影 | 定向测试通过，详情保留所需头像等字段 |
| A10 | 内部管理协议已有，环境连通待验 | Business 到 Client 委托权限、独立 token、幂等回执及案卷监听连通；内部路由不暴露给旧浏览器 |

A03 已新增[账号发现轮询](../xyuno-backend/services/xinyuzhou-api/src/business/ingest/account-discovery.ts)，与[`user-sync.ts`](../xyuno-backend/services/xinyuzhou-api/src/business/ingest/user-sync.ts) 的已知账号刷新配合；迁移 0015 持久化分页 cursor，一次性导入不再作为唯一发现方式。发布前仍需验证实际同步水位。

A04 至 A09 依据：[`api/cases/workflows.ts`](../xyuno-backend/services/xinyuzhou-api/src/api/cases/workflows.ts)、[`business/product/dashboard.ts`](../xyuno-backend/services/xinyuzhou-api/src/business/product/dashboard.ts)、[`business/product/operations-admin.ts`](../xyuno-backend/services/xinyuzhou-api/src/business/product/operations-admin.ts)、[`business/ingest/user-summaries.ts`](../xyuno-backend/services/xinyuzhou-api/src/business/ingest/user-summaries.ts)、[`api/ingest/user-summaries.ts`](../xyuno-backend/services/xinyuzhou-api/src/api/ingest/user-summaries.ts)、[`data/repositories/product-accounts.ts`](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-accounts.ts)。

历史计划需按当前源码理解：`workbench/trend` 已有真实 API、业务校验和 SQL，不再列为缺失；看板自定义范围现已对齐 92 天，原 90 天差异已在本轮修复。参见 [`data/cases/workflows.ts`](../xyuno-backend/services/xinyuzhou-api/src/data/cases/workflows.ts)。本文件不覆盖其他文档中的历史验收事实。

### 3.1 旧前端兼容必须核对的边界

| 边界 | 核对内容及处理要求 |
| --- | --- |
| HTTP 路由 | 盘点实际旧浏览器请求，包括 `/webapp2/api/`、`/webapp2/v1/`、`/webapp2/app2-api/` 和网关路径的使用情况；这些是历史线索，不直接据此开放通配代理 |
| Cookie 与会话 | 固定 Cookie 名、Domain、Path、Secure、HttpOnly、SameSite、有效期和吊销行为；验证旧会话能否续用。若不能，明确一次重新登录，不伪造兼容、不降低安全属性 |
| 用户身份 | 保留 `(tenant_id, upstream_user_id)`、内部账号 ID、SK 映射；用户 SK、管理 token、服务 token 分开；适配层不能提升身份权限 |
| CSRF 与 Origin | 原用户域名与目标 public origin 对齐；核对 Host、Forwarded headers 信任边界；不靠开放任意 CORS 或关闭 CSRF 通过联调 |
| WebSocket | 核对升级路径、认证、Origin、事件格式、水位、心跳、重连和吊销；代理支持 Upgrade，并验证断线后增量恢复 |
| HTTP 流与 SSE | 逐通道确认旧端实际使用的流协议；保留内容类型、分帧、错误与断开取消语义。已知同步 `/v1/chat/completions` 不能改成 202 任务；不把所有流统称 SSE |
| 上传与素材 | 核对 prepare／上传／finish、对象键、签名过期、权限、请求大小和结果未知；不将外部 OSS 步骤并入一个数据库事务 |
| 静态与深链接 | 保留 `/webapp2/`、hash、字体／音频等资源；Business 的作品链接指向真实旧用户入口，携带公开作品 ID，不带管理员凭据 |
| 写操作 | 原幂等键和 revision 原样传递；超时不能换键重发或自动转向旧后端；409、429、未知结果保持原语义 |
| 长任务与 worker | 保留任务归属、租约、取消、重试和事件顺序；同一业务库只有允许的唯一 worker，不因新增入口再启动调度器 |

## 4 数据迁移与权威来源

目标是一个 Client 业务权威库加一个 Business 管理库，不做旧新业务库长期双写。准备阶段的隔离副本仅用于演练，不能与生产同时接受同一业务写入。

| 数据集合 | 目标及核对重点 |
| --- | --- |
| 账号与身份 | Client 保留稳定 ID、tenant、upstream 映射和 SK 摘要；Business 保存副本。比较记录数、重复键、孤儿关联、状态和版本 |
| 作品、草稿、发布和关系 | Client 承接；保持作品／发布 ID、revision、审核快照、收藏复制归属和可见性 |
| 商品、活动、客服 | Client 承接领域记录及关联，核对状态分布、引用和待处理项 |
| 钱包、账本、结算、提现、价格 | 保留精度、币种、账本关系和外部引用；按租户与币种核对金额、状态和幂等记录；不能仅比较总行数 |
| 案卷、流程和工单 | Business 持有；旧业务记录与案卷一一可追溯，配置流程和权限；历史缺失证据明确标注 |
| outbox、回执与事件 | 保留事件 ID、水位、送达状态、审批意图及 unknown；核对未完成任务和外部副作用，禁止简单清空队列 |
| workspace 兼容数据 | 先确认仍在使用的 SQLite 范围和对应账号；使用既有工作区转换能力，不把它当完整业务库迁移 |
| OSS 与上游身份 | 优先保持对象标识与访问规则；若迁对象需校验可读性、权限及必要校验和；不复制生产凭据进仓库 |

### 4.1 现有工具覆盖范围

- [`runtime/import-client-accounts.ts`](../xyuno-backend/services/xinyuzhou-api/src/runtime/import-client-accounts.ts)：从新 Client 内部账号列表初始化 Business 副本，不能直接导入全部旧业务数据。
- [`runtime/business-case-migration.ts`](../xyuno-backend/services/xinyuzhou-api/src/runtime/business-case-migration.ts)：Business 案卷及流程相关 schema，不是旧业务库完整搬迁。
- [`runtime/case-archive-maintenance.ts`](../xyuno-backend/services/xinyuzhou-api/src/runtime/case-archive-maintenance.ts) 与 [`data/case-delivery/backfill.ts`](../xyuno-backend/services/xinyuzhou-api/src/data/case-delivery/backfill.ts)：历史审核、创作者、举报、参与、提现五类案卷 stage、状态和回滚检查；依赖数据已在 Client 库。
- [`business/workspace/import.ts`](../xyuno-backend/services/xinyuzhou-api/src/business/workspace/import.ts)：工作区角色、故事、会话和消息转换。

历史回填不能补造原来未保存的年龄分级、举报原文、创作者历次申请或外部付款证据。缺失证据的状态及管理显示需要验收。

### 4.2 迁移阶段

1. **盘点和版本固定**：列出旧 PostgreSQL 的 schema、扩展、账本函数、迁移版本、所有写入者、SQLite 使用范围、对象存储和外部引用；确定新 Client schema 升级或导入路径。不可直接将新服务挂到旧生产库试运行。
2. **隔离恢复**：按获授权的数据处理方式创建测试副本，记录快照时间和事件／任务水位；关闭测试环境真实付款、通知等外部副作用，明确受控与真实验证边界。
3. **Client 数据承接演练**：执行版本化、可重复核对的迁移；验证身份、作品、账本、任务、事件和权限。选择“新库导入”还是“兼容 schema 升级”以演练证据决定，默认保留可恢复原快照。
4. **Business 初始化**：建独立库、导入账号、配置增量同步与 checkpoint；历史案卷 stage 后等待 outbox 确认，核对五类记录和执行状态，再配置流程版本及审核人员。
5. **演练联调和回滚**：运行下一节矩阵，记录差异；验证迁移中断恢复、重复执行和写入后回滚，而非只验空库启动。
6. **最终切换迁移**：未来经发布授权后，在全体相关写入者冻结的窗口建立最终一致水位。按已演练方式全量重迁或可靠增量追平；未实现增量捕获时不得自行假设可以在线补差。

## 5 上下游联调验收矩阵

所有写入场景均验证数据库结果、旧用户端显示与 Business 状态。正式请求失败不得回退演示数据。

| 场景 | 上游输入与操作 | 必须核对的下游结果 |
| --- | --- | --- |
| 用户登录与退出 | 旧页面登录、刷新、过期、退出、账号切换 | Cookie／CSRF 正常，身份和缓存隔离；退出及停用吊销真实生效 |
| 新注册与资料修改 | 旧用户端注册、自改昵称／头像 | Client 保存成功，Business 自动发现并收敛；重复同步不重复建账号 |
| 创作与素材 | 旧页面保存、上传、重开、并发修改 | 内容与对象一致，revision 冲突不覆盖，未知结果可核实 |
| 发布审批 | 旧端送审，Business 领取、检查、决定 | 案卷版本及冻结快照正确，Client 发布且产生用户事件，旧端可见；重放不重复副作用 |
| 创作者与举报 | 旧端申请／举报，Business 处理 | 正确主体和处置结果，流程权限、案卷及用户状态一致 |
| 下架与账号停用 | Business 操作 | 旧端立即或按约定刷新失去访问，已有会话／WS 也受约束 |
| 商品和活动 | Business 新增／修改，旧用户查看及参与 | 同一记录、价格、资格与状态；参与审核和收益结果一致 |
| 客服 | 旧端提问，Business 回复 | 消息、附件、顺序、状态和未读语义一致 |
| 财务 | 结算、沙箱提现、计价与账单查询 | 金额精确、权限正确、账本不重复；沙箱不宣称真实付款 |
| 流式与任务 | 聊天／语音及实际使用的生成流程 | 首帧、结束、错误、断开取消、任务恢复符合各通道旧语义 |
| 异常与隔离 | 401／403／409／429、服务断连、跨租户、回执丢失 | 错误不变成功；unknown 可对账；同键重放；不可绕过租户或案卷 |
| 新 Client 契约回归 | 直接调用保留的公共入口 | 路由、响应、鉴权及错误语义不受旧兼容适配影响 |

上线门槛包括真实环境的认证、邮件／短信（按启用范围）、OSS、网关和控制面。受控依赖测试与真实外部投递分别记录。新 React 前端暂未接入，不要求用其演示页面证明新 API 契约通过。

## 6 按优先级拆分任务

P0 是接入基础和切换阻断项；P1 是完整保留旧功能及当前管理界面的联调项；P2 是可独立安排的扩展和优化。优先级不代表部署授权。

| 任务 | 优先级 | 交付物 | 依赖与验收 |
| --- | --- | --- | --- |
| T01 固定版本并盘点旧调用 | P0 | 旧前端 API／WS／流／资源契约矩阵、原路径到 API v0 的映射清单 | 覆盖实际旧页面调用及所有写入者；区分用户、管理和网关接口；逐项确认 v0 目标，不使用通配改写代替验证 |
| T02 建立 API v0 兼容入口 | P0 | `/api/v0/*` 路由白名单、兼容适配器、隔离启动与代理配置 | 依赖 T01；新公共路径与契约不变，旧静态构建可保持原请求地址；管理／内部路由不暴露到 v0 |
| T03 身份与长连接兼容 | P0 | Cookie／CSRF／Origin／SK／WS／流验收及必要适配 | 依赖 T01、T02；真实登录、吊销、重连与断开语义通过 |
| T04 迁移及核对工具 | P0 | 版本化 Client 数据承接脚本、核对报告、恢复方案 | 依赖 T01；旧库副本完整演练，账本／ID／任务水位一致 |
| T05 账号增量闭环 | P0 | A03 生产链、checkpoint、重放与补偿 | 依赖 Client 数据及 Business schema；新注册可自动发现，资料状态可收敛 |
| T06 案卷与内部调用闭环 | P0 | 五类案卷回填、流程配置、独立凭据和回执联调 | 依赖 T04；outbox 对账、unknown 核实、重复决定及权限通过 |
| T07 恢复计价权限 | P0 | A06 服务端和页面权限一致 | `admin/dealer` 读写均拒绝，超管及幂等／revision 无回归 |
| T08 切换和写后回滚演练 | P0 | 可执行 runbook、最终水位和恢复报告 | 依赖 T02 至 T07；旧写入口冻结、唯一 worker、写后回滚或前向恢复证明 |
| T09 账号历史查询能力 | P1 | A08 历史翻页及验证 | 深搜保持原设计预留 422，不作为漏迁补齐；历史分页结果见本轮记录 |
| T10 看板旧协议对齐 | P1 | A07 的周期和 92 天限制 | 真实／演示、缓存、环比和租户语义一致 |
| T11 工单租户筛选 | P1 | A04 贯通查询 | 组合分页及越租户拒绝；保留界面功能时必须完成 |
| T12 全业务联调 | P1 | 第 5 节逐项报告与真实外部服务记录 | P0 基础完成后执行；纳入首发的功能全部通过后才能切换 |
| T13 热门卡片统计 | P2 | A05 真实聚合和下钻 | 若首发保留该功能则提升为首发必做；否则明确标为未开放 |
| T14 账号投影优化 | P2 | A09 精简查询 | 含大头像测试数据验证，详情不退化 |
| T15 文档与观测整理 | P2 | 旧待办纠正、入口标签、链路和同步延迟观测 | 不输出凭据；只观测一次业务操作，不重复执行；新事实替代过时缺口记录 |

建议实施顺序：T01 → T02／T04 → T03／T05／T06，T07 可独立完成；随后 T09 至 T12 和 T08 联合演练。P1 不等于可在旧功能未验收时上线，首发范围必须逐项有结果。

## 7 切换步骤

以下为未来发布 runbook 的步骤框架，必须先填入实际环境、命令、责任人、耗时和停止条件；本轮不执行。

1. 固定旧前端产物、新后端／Business 版本、配置摘要及数据库迁移版本。备份数据库和所需对象引用，验证可恢复；记录旧路由及旧服务启动方式。
2. 检查 P0 和首发功能验收，确认凭据、网络、public origin、OSS、网关与控制面连通。准备维护态和已验证的回滚决策表。
3. 进入维护窗口，冻结旧用户写入、旧 Admin 写入、外部回调及定时任务等已盘点写入者。等待或明确处理在途写入和外部未知结果；停止旧 worker 后记录最终任务／事件水位。
4. 执行最终 Client 迁移并对账，再初始化／追平 Business 账号和案卷。只启动被授权的唯一 worker，核对 outbox、回执与同步 checkpoint。内部迁移过程不开放用户写入。
5. 配置 Business 连接新 Client。确认旧直接审批和旧 Admin 写入口不能绕过新案卷链；仅隐藏旧页面不算关闭写入口。
6. 将旧用户 API upstream 切至兼容入口，保持原静态路径与深链接；现有新 Client 公共 API 路由不改。先执行只读及认证探测，仍保持维护写保护。
7. 按预先定义的受控账号执行写入探针并核对用户端、Business、数据库和事件。记录第一笔新系统业务写入时间及 ID，此后回滚适用“已写入”流程。
8. 放开用户与管理写入，持续核对失败率、unknown、同步延迟、案卷 outbox、事件和账本异常。达到停止条件立即冻结新增写入并执行回滚决策，不自动把失败请求转向旧后端。

冻结范围、探针数据与清理方式、观察窗口及阈值由演练结果填写，不能在正式切换时临时猜定。旧生产数据保留为恢复点，不允许两套后端同时对它和新库分别写入。

## 8 回滚步骤与边界

### 8.1 新系统尚无业务写入

1. 保持维护态，停止新入口写入和 worker，确认没有在途请求或未确认外部副作用。
2. 核对新库没有切换后的业务写入；仅 schema、导入或维护数据不能与用户／财务写入混淆。
3. 恢复旧 API upstream 和旧服务配置；确认旧库仍为最终冻结点，再恢复旧唯一 worker 与写入。
4. 验证旧登录、查询和一个受控操作，保留失败环境、日志及迁移报告用于定位，不覆盖恢复点。

### 8.2 新系统已经产生业务写入

不能直接切回旧快照：这会丢失新用户、作品、账本和审批结果，且可能重复外部副作用。

1. 冻结兼容入口、新公共入口、Business、worker 及其他相关写入者，等待在途请求确认；对 unknown 先查回执和外部状态，禁止盲目重放。
2. 保存当前 Client、Business、outbox、回执和事件水位，列出切换后新增及修改记录、对象引用和外部副作用。
3. 优先选择保持当前权威数据的前向修复，或回退到经证明兼容当前 schema／协议的上一新后端版本。代码可回退不代表 schema 可降级，须以演练结果为准。
4. 必须回旧后端时，仅使用已经验证的逆向转换／增量回灌流程。回灌覆盖领域数据、稳定 ID、幂等和必要状态，并对账金额、事件、案卷执行结果及外部副作用；无法表达的新状态必须先处置，不能丢弃后恢复服务。
5. 回灌通过后再切流并启动旧唯一 worker；旧直接审批是否可恢复须由案卷状态检查决定，避免对已执行决定再次审批。
6. 若尚无已验证的写后逆迁能力，则保持维护态并前向修复，不承诺“一键回旧库”。该限制必须在发布决策前明确。

前端静态资源回退、兼容入口代码回退、业务后端回退和数据回退是四个不同动作。旧静态页面本次本就保留，通常不需要回退页面；真正风险在新系统写入后的数据及外部副作用。

## 9 本轮交付与下一步

API v0 已完成命名和静态路由盘点，本轮继续补齐共享业务能力，详见[业务能力补齐记录](BUSINESS_COMPLETION_20261126.md)。尚未实现 `/api/v0/*` 入口；本地管理库已迁移至 schema 15 并刷新运行服务，未执行生产数据迁移、部署或更改旧项目。业务补齐不等于旧用户入口已接通。

已完成 **T01 的静态调用盘点和 API v0 路由初稿**，见 [API v0 路由盘点与实施顺序](API_V0_ROUTE_INVENTORY.md)：逐方法列出旧浏览器路径、v0 映射、新承接位置、复用候选和明确适配项，并区分现用与受版本限制的调用。T01 的实际网络契约验证尚未完成，T02 入口仍未实现。

legal、目录投影、草稿分片和 draft_changes 等共享业务能力已在本轮补齐，详见验证记录。下一步固定目标环境契约并实施 API v0 独立白名单入口，验证这些业务能力的旧前端协议映射，再推进会话任务、素材和发布审批联调；新 Client 原有路径与完整读写协议保持兼容。

相关资料：[业务启动](BUSINESS_STARTUP.md)、[管理认证配置](ADMIN_AUTH_STARTUP.md)、[管理端现状](ADMIN_REWRITE.md)、[新 Client 当前状态](../xyuno-client/README.md)、[历史 Vue 迁入记录](CLIENT_MIGRATION_VUE_20261120.md)。历史 Vue 构建与受控测试不作为本次兼容入口验收。
