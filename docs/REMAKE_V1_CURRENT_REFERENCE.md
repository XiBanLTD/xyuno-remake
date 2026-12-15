# remake v1 技术文档

> 当前工作入口：[Business Admin 流程与文档导航](BUSINESS_ADMIN_WORKFLOW_GUIDE.md)。本文保留 2026-12-01 源码/固定 Docker 装配基线；不等于当前预览进程或所有启动器的状态。固定 Docker worker 未传 reporting peer 的说明仍需与具体装配一起阅读，不能因 runtime 存在就认定已启用。

> 2026-12-07 用户端范围澄清：暂停的是 `xyuno-client` React 方向，12 月 2 日已关闭其演示入口；`scripts/start-v1-client.sh` 另可启动 `xyuno-client/legacy` Vue 并代理至 Client。下文“用户端本地演示”是原基线描述，不能概括这两个入口，也不表示 legacy 全链路已验收。本次未重新执行运行验收。

当前 v1 由 **Client 用户业务服务、Business 运营服务、Platform 管理与资源服务**组成，分别使用独立数据库。固定 Docker 提供两个管理页面和 Client API；终端用户页面仍为暂停对接的本地演示工程。

整理日期：2026-12-01 · 源码基准：`403c37e`。本文描述当前源码与固定 Docker 配置，运行验收范围见 [Docker 记录](DOCKER_V0_V1_LOCAL_ACCEPTANCE_20261129.md)。

**目录：** [一、架构](#architecture) · [二、API](#api) · [三、Client 对接](#client) · [四、数据库](#database)

按具体模块查接口，请使用 [API 参考与源码索引](REMAKE_V1_API_REFERENCE.md)。

<a id="architecture"></a>
## 一、架构

### 1.1 服务职责

| 组件 | 负责什么 | 代码目录 |
|---|---|---|
| Client Server | 用户身份、作品、会话、任务、客服、交易与账本 | `xyuno-backend/services/client-server` |
| Business Server | 运营 API、案卷、工作流、客户副本、提示词与词库 | [独立启动入口与模块导航](../xyuno-backend/services/business-admin-server/README.md)；实际实现位于共享 `xinyuzhou-api/src` |
| Platform Server | 管理员认证、租户与资源管理、可选技术 API | `xyuno-backend/services/service-admin-server` |
| worker | 生成、清理、统计等后台任务；完整业务 worker 保持唯一 | 共享 API 的 `src/runtime` |
| 两个管理端 | 运营管理和资源技术管理页面 | `xyuno-business-admin`、`xyuno-service-admin` |
| 用户端 | 当前为本地演示，未接真实业务数据 | `xyuno-client` |

两个管理端采用 React + TypeScript + Vite，共享 `packages/admin-ui`。后端采用 Express 5 + TypeScript + Drizzle，独立入口以 Bun 运行，共用 `xyuno-backend/services/xinyuzhou-api` 的实现：`api` 处理 HTTP/WS，`business` 编排规则与事务，`data` 访问数据库，`infrastructure` 适配外部服务，`runtime` 负责装配。

### 1.2 请求与数据流

```mermaid
flowchart LR
    U[用户 SDK] --> N1[Nginx 22801]
    A[业务管理页面] --> N1
    S[服务管理页面] --> N2[Nginx 22802]
    N1 --> C[Client 8187]
    N1 --> B[Business 8185]
    N1 --> P[Platform 8184]
    N2 --> P
    N2 --> B
    B -->|内部运营命令 8189| C
    C -->|案卷与内部查询 8190| B
    C --> CD[(Client 库)]
    B --> BD[(Business 库)]
    P --> PD[(Platform 库)]
    W[唯一 worker] --> CD
    C --> G[外部 gateway]
    W --> G
```

用户数据和最终执行结果由 Client 裁决。Business 保存送审证据、处理决定和回执，再通过内部 HTTP 请求 Client 执行；决定已保存不等于执行已生效。客户列表/详情读取 Business 副本，编辑、创建、停用等命令仍交 Client。提示词和平台词库由 Business 管理。

Client、worker、Business 与 `peers` 共用容器网络命名空间；内部 8189/8190 使用 loopback。管理身份校验经本地 relay 9190 到 Platform。固定发行没有因此具备跨机器 mTLS 部署能力。

### 1.3 当前可用范围

| 能力 | 当前源码与固定 Docker 的差别 |
|---|---|
| 管理页面与 Client API | 已有实现和固定入口；11 月 29 日验收覆盖管理认证、数据库隔离、客服回复、附件与重启保留 |
| 终端用户页面 | 仍是本地演示，真实后端对接及发行暂停 |
| 用户 Cookie 会话 | 已有实现，但 Cookie `/webapp2/` 与公开根 API 路径不一致；见 §3.2 |
| Platform 资源/技术功能 | 源码包含可选模块，固定入口只生成基础平台配置；technical 未装配时相关接口返回 404 |
| Client 主动统计上报 | 已有 runtime/outbox；固定 Docker worker 未传入 `caseArchivePeer`，不会创建 reporting runtime。Business 后台同步是另一条机制 |
| gateway 与真实推理 | 固定 upstream 为宿主 `18081`；真实用户身份、资源与完整扣费链路仍待验收 |

C++ gateway 和独立 Python 资源适配器保持外部边界。以上装配以 [Compose](../deploy/versions/compose.v1.yaml)、[发行入口](../deploy/versions/runtime/entry.ts) 为准；源码存在、配置启用、实际验收是三个不同状态。

<a id="api"></a>
## 二、API

### 2.1 从哪个地址调用

固定本地发行只绑定宿主 `127.0.0.1`。22801 首页是 Business Admin，22802 首页是 Service Admin；容器内部端口不作为公开接入地址。

| 调用用途 | 公开路径 | 后端路径 / 服务 |
|---|---|---|
| 用户业务 | 22801 `/api/v1/**` | 原路径 → Client |
| 模型兼容接口 | 22801 `/v1/models`、`/v1/chat/completions` | 原路径 → Client |
| 运营业务 | 22801 `/admin/v1/product/**` | 原路径 → Business |
| 能力、任务、动作 | 22801 `/admin/v1/{capabilities,tasks,actions}` | 原路径 → Business |
| 管理认证 | 22801 `/api/admin-auth/**` | 原路径 → Platform |
| 服务管理 | 22802 `/platform-api/<路径>` | `/api/<路径>` → Platform |
| 运行控制 | 22802 `/control-api/{capabilities,tasks,actions}` | `/admin/v1/...` → Business |
| 技术控制 | 22802 `/control-api/{providers,models,procurement,supplier-costs}` | `/admin/v1/...` → Platform 的可选 technical |
| 外部读取 Prompt | 22801 `/integrations/v1/prompts/**` | 原路径 → Business |

上述是路径族；实际代理采用 [Nginx 白名单](../deploy/versions/web/v1.conf)。`/platform-api` 和 `/control-api` 是代理前缀，API 错路径不会回落为 HTML。公开 `/healthz` 只验证 Web 响应。

### 2.2 接口导航

| 你要做什么 | 查阅位置 |
|---|---|
| 登录、资料、作品、会话、任务、客服、社交、交易 | [用户业务 API](REMAKE_V1_API_REFERENCE.md#client-api) |
| 管理客户、审核、工作单、运营统计、Prompt、词库 | [Business API](REMAKE_V1_API_REFERENCE.md#business-api) |
| 管理身份、资源技术控制、外部读取 Prompt | [Platform 与集成 API](REMAKE_V1_API_REFERENCE.md#platform-api) |
| 用户 SDK、浏览器与 WebSocket 接入 | [第三部分](#client) |
| Client Server 向 Business 上报数据 | 第三部分 §3.4 |

### 2.3 鉴权与响应

| 调用方 | 凭据与规则 |
|---|---|
| 用户 SDK | `Authorization: Bearer <用户SK>`；由 gateway 解析身份、租户及 grants |
| 用户浏览器 | 用户 Cookie；写请求带 `X-CSRF-Token` 并通过 Origin 校验；显式 Authorization 优先于 Cookie |
| 管理端 | 独立管理认证/会话，按角色、租户和功能权限校验；不能使用用户 SK |
| 服务间调用 | 内部服务凭据与业务上下文；仍需租户/权限检查，不向用户端下发内部 token |
| Model 调用方 | 独立 Prompt caller Bearer，仅用于获授权版本读取 |

用户资源通常要求 `history:read` / `history:write`。无 SK 的本地身份只允许明确白名单，申诉会话 `support_only` 仅允许客服工单。

Client 成功直接返回业务对象；Business 普通 JSON 成功包装如下：

```json
{"code":"ok","data":{"items":[]},"message":"成功"}
```

Client 失败为 `{"error":{"code":"…","message":"…"}}`；Business 失败为非成功 HTTP 状态和 `{"code":"…","data":null,"message":"…"}`。Platform、文件、音频/NDJSON、Prompt 集成按各自协议处理。

非 GET/HEAD 普通请求要求 JSON。Client/Business 通用认证 body 上限 8 KiB，其余通用 JSON 上限 15 MiB。含 `task_id` 且状态为 pending/running 的 POST 任务响应使用 202；`/v1/chat/completions` 保持同步。

常见状态：401 认证失效，403 权限/来源不符，404 不存在或不可见，409 版本/幂等/状态冲突，422 能力配置未开放，503 依赖不可用。应同时检查业务 `code`；仅在返回 `Retry-After` 时按其值等待。

### 2.4 写入、分页与未知结果

- **幂等**：按接口使用 `Idempotency-Key`。超时保留原键、body 和 revision，先查任务、receipt 或 reconcile；不换键重发。用户、运营、注册邀请与 Prompt 的幂等作用域各自独立。
- **版本**：对象 `revision` 和会话 `expected_revision` 不可互换。409 后刷新再判断，不自动覆盖；Business 可通过 `X-Current-Revision` 返回当前版本。
- **分页**：常见 `limit/cursor` → `next_cursor`；客户副本还支持 `page/total`。不要解析或拼接 cursor。客户列表默认 30、最多 100，page 与 cursor 二选一；tenant 参数只能收窄授权范围。
- **精度**：金额按微单位，1 点 = 1,000,000 微单位；大整数保留精度。未知统计 null 不当作 0。
- **读取副作用**：客服详情 GET 会更新已读，部分租户看板 GET 写审计，不能随意重复调用作影子比较。

<a id="client"></a>
## 三、Client 对接

### 3.1 用户 SDK：先验证 HTTP，再接任务

先确认 v1 地址、用户 SK 对应的 gateway 和资源配置。按顺序验证 `/api/v1/me`、`/api/v1/capabilities`、`/api/v1/platform/configurations`，再做可回读写入、同键重放和任务订阅。

```http
GET /api/v1/me HTTP/1.1
Host: v1.localhost:22801
Authorization: Bearer <用户SK>
```

任务提交后响应丢失，按原请求标识查询，不能直接创建第二次执行：

```http
GET /api/v1/requests/<原request-id> HTTP/1.1
Host: v1.localhost:22801
Authorization: Bearer <用户SK>
```

旧 gateway SDK 不能只换地址就接到 Client Server：统一文本/语音网关 WS、托管会话属于外部协议，Node `/v1/chat/completions` 不接受 `X-Conversation-ID` 托管会话扩展。供应商执行仍依赖 gateway 的 reserve/finish 与配置查询，真实扣费需验证 gateway 和 v1 Client 的权威账本归属。

### 3.2 用户浏览器：Cookie 路径尚需统一

`POST /api/v1/auth/exchange` 接收 `{"sk":"<用户SK>"}`，成功返回 `account_id`、`csrf_token` 并设置 Cookie；`GET /api/v1/auth/session` 恢复会话，写请求携带 CSRF。邮箱是否可用先查 `/auth/capabilities`。

当前 Cookie 为 `__Secure-xyuno_session`，带 `Secure; HttpOnly; SameSite=Lax; Path=/webapp2/`；固定 Docker 却公开 HTTP 22801 的根 `/api/v1/`，未提供 `/webapp2/` 代理。真实用户页面接入前必须统一 HTTPS、Cookie Path、API 路径与 `WEBAPP2_PUBLIC_ORIGIN`，再验证登录、写入、退出和 WS。管理端登录成功不代表用户会话已接通。

### 3.3 用户 WebSocket：认证、订阅、重连

连接 `/api/v1/ws`，子协议 `xinban.business.v1`；5 秒内发送认证帧：

```json
{"type":"authenticate","api_key":"<用户SK>"}
```

收到 `{"type":"session.ready","protocol":"xinban.business.v1"}` 后，订阅原请求：

```json
{"type":"task.subscribe","request_id":"<原request-id>","after_seq":0}
```

重连时使用最后已处理的事件序号。文本提交核心字段为 `type:"text.submit"`、`request_id`、`conversation_id`、`expected_revision`、`text`；音频使用独立的 audio.start/二进制分片协议。

业务 WS 断开不取消已持久化任务，应显式取消；语音 HTTP 流的断开取消语义不同。社交 `/api/v1/social/ws` 和管理客服 `/admin/v1/product/tickets/events/ws` 使用各自协议与身份，不混用，也不把 SK 放进 URL。

### 3.4 服务端对接：Client Server → Business

这组接口只供内部服务使用，Business 监听 8190，以案卷 Bearer 验证。通信节点场景的 `X-Xyuno-Peer-Node` 来自受信节点，不接受公开用户自报身份。

| 方法 | 内部路径 | 用途 |
|---|---|---|
| POST | `/internal/v1/case-events` | 案卷证据、状态与回执事件 |
| POST | `/internal/v1/ingest/entities` | account.summary / account.stats |
| GET | `/internal/v1/ingest/settings` | 上报间隔与配置版本 |
| POST | `/internal/v1/ingest/metrics` | 在线与日指标 |
| POST | `/internal/v1/ingest/checkpoints` | 水位、积压与节点状态 |
| GET | `/internal/v1/taxonomy/snapshot` | 包含停用项的内部词库快照 |
| GET | `/internal/v1/taxonomy` | 用户可见词库，需 scope/surface |

账号摘要示例：

```json
{
  "items": [{
    "type": "account.summary", "schema_version": 1,
    "entity_id": "acc_example", "revision": "101",
    "data": {
      "tenant_id": "tenant_example", "status": "active",
      "created_at": "2026-12-01T00:00:00Z", "display_name": "示例客户"
    }
  }]
}
```

非删除摘要必须有 tenant_id/status/created_at；可选字段缺省保留、null 可清空，未知字段拒绝。account.stats 使用独立 revision，数据为 online_ms/last_active_at/used_data_bytes；null 表示未知。

每批最多 500 条；entities/metrics body 上限 1 MiB，checkpoints 为 256 KiB。entities/metrics 支持 `?dry_run=1`。响应 `data.results` 必须逐条判断，HTTP 200 不代表全批成功。固定 Docker 主动上报尚未启用，见 §1.3；后台发现/同步不能证明推送流正常。

用户联调至少验证：跨账号/租户隔离、版本冲突、同键重放、未知结果核实、分页、撤销与 WS 重连、附件权限、真实推理账本。

<a id="database"></a>
## 四、数据库

### 4.1 分库与权威归属

固定 Docker 使用同一个 PostgreSQL 实例、三个 v1 数据库，共享物理卷但隔离数据库权限。v0 的 `xyuno_v0_orders` 独立，不作为 v1 的备用目标。

| 数据库 | 业务 schema | 保存什么 |
|---|---|---|
| `xyuno_v1_client` | `webapp2`、`billing` | 用户身份、内容、会话、执行态、客服、交易/账本、上报队列 |
| `xyuno_v1_business` | `business_archive`、`business_prompt`、`business_taxonomy` | 案卷/工作流、客户副本、指标/水位、提示词、词库 |
| `xyuno_v1_platform` | `platform` | 管理身份、租户与基础资源信息 |

每库另有 `release_guard`；入口核对发行、库名、角色和归属。每库区分 migrate/run 账号，运行角色不能建表或修改迁移记录，PUBLIC CONNECT 已撤销。管理凭据不复制进 Client/Business。

### 4.2 核心表与关系

| 所属库 / 领域 | 关键表 |
|---|---|
| Client 身份 | accounts、auth_identities、account_tokens、browser_sessions、可选 email_accounts |
| Client 内容 | personal_works、personas、shared_works、assets、asset_references |
| Client 会话与执行 | conversations、messages、generation_jobs、generation_steps、generation_events、provider_executions |
| Client 商务与账务 | product_* 订单/权益/收益/提现；billing.wallets、entries、executions、prices |
| Client 上报 | client_reporting_dirty、streams、versions、outbox、state（后四项同样带 client_reporting_ 前缀） |
| Business 案卷/工作流 | case_files、received_events、case_decisions；workflows、workflow_versions、work_orders、workflow_requests |
| Business 客户与指标 | client_accounts、account_discovery、ingest_settings、ingest_settings_revisions、metric_values、ingest_checkpoints |
| Business Prompt/词库 | prompt_schemes、prompt_operations、prompt_audit、prompt_file_records；product_taxonomy 及操作/审计表 |
| Platform | 平台 accounts、归属基线、管理员登录与会话表；当前 baseline 不含完整旧控制面结构 |

```mermaid
flowchart LR
    A[Client accounts] --> C[会话 / 消息 / 任务]
    A --> W[作品 / 订单 / 有效业务状态]
    W --> L[billing 钱包 / 分录]
    W -->|案卷事件| F[Business case files]
    F --> D[work orders / decisions]
    D -->|命令与回执| W
    A -->|推送或同步| S[Business 客户副本]
    A -.->|worker 上报需启用| M[Business 指标 / 水位]
```

图表示逻辑关系，不是物理外键图。跨库通过事件、幂等和回执协调，不依赖跨库原子事务；素材引用也不自动赋予读取权限。完整表、约束和账本函数见 [DDL 索引](REMAKE_V1_API_REFERENCE.md#database-ddl)。

### 4.3 迁移与运行

| 迁移体系 | 当前源码版本 |
|---|---|
| Client 组件 | core 8、email 6、billing 1、product 11、sessions 2、control 1；email 依配置执行 |
| Business 案卷 | 0001–0016，共 16 版 |
| Business 词库 / Prompt | 各自初始化与校验；固定发行在 migrate 阶段准备 |
| Platform | 本地 baseline 与管理员认证迁移独立登记 |

这些是源码登记版本，不是实时数据库读数。Business 的 case_client_nodes 已由 0010 删除；0013–0016 依次处理接入设置、指标/水位、账号发现、节点水位。

Client/worker 启动校验已有 schema，迁移单独执行并验证 checksum；新增结构追加 migration，不修改已应用 SQL。多个 Client 可共享一个库，完整 worker 由租约限制，不能与 legacy 后台同时执行。回退前检查 schema 兼容和未知结果，不删记录或切到另一版数据库。

迁移入口：[Client manifest](../xyuno-backend/services/xinyuzhou-api/src/data/migrations/manifest.ts) · [Business migrations](../xyuno-backend/services/xinyuzhou-api/src/data/cases/migrations.ts)。运行入口：[本机启动](BUSINESS_STARTUP.md) · [Docker 启停与验收](DOCKER_V0_V1_LOCAL_ACCEPTANCE_20261129.md)。
