# Client → Admin 数据接入 API 设计（以登录为首例）

> **2026-11-26 更新：** 与 Client 团队确认后，只有一个 Client 数据库，多台 Client 服务器共享它，用于高可用。本文中的“来源”“按 Client 路由”“租户允许范围”“跨来源去重”均不再需要，按[一期架构 §13](CLIENT_ADMIN_PHASE1_ARCHITECTURE.md#13-共享数据库与用户摘要2026-11-26)执行。

日期：2026-11-25。性质：设计，不含代码、迁移或部署。2026-11-25 用户已确认：登录成功与会话同事务记录；不采集 IP 或网段（服务均在内网）；登录记录保留 60 天；停用、注销等账号的登录拒绝逐条记录；API 调用记录由 Admin 接收并存储（第 4.7 节）。本文是[Client 数据接入、鉴权与整合设计](CLIENT_DATA_ACCESS_DESIGN.md)的接口细化：那份文档定义来源、身份分层和数据接入契约；本文定义 Admin 提供给 Client 的接入 API，并以用户登录作为第一条数据流走通。

文中 Client 指 `client-server`，Admin 指 `business-admin-server`。两者是同一代码库 `xinyuzhou-api` 的两个运行角色，共享协议放在 `src/shared/`，与现有 `src/shared/case-archive.ts` 相同。

## 1. 为什么做成一组通用接口

后续会有很多 Client → Admin 的数据流：登录、注册、会话撤销、账号状态变化、日指标、用量汇总等。逐个流开接口会让通信节点白名单、鉴权、去重、限流和监控各写一遍。本文把它们归为三种数据形态，每种一个接口，具体数据流用 `type` 区分：

| 形态 | 含义 | 去重与覆盖 | 登录相关的例子 |
|---|---|---|---|
| 事件 event | 已经发生、不会再改的事实 | 按 `event_id` 去重，只追加 | 登录成功、登出、会话被撤销、注册完成 |
| 实体 entity | 某个对象的当前状态 | 按 `revision` 新值覆盖旧值 | 账号索引中的最近登录时间、状态 |
| 指标 metric | Client 算好的聚合值 | 按 `revision` 新值覆盖旧值，可更正 | 每日登录用户数、登录失败次数 |

案卷投递 `POST /internal/v1/case-events` 保持现状、单独存在。它带审核轮次、版本和材料冲突语义，不并入通用事件。

## 2. 接口清单

全部接口只在通信节点后的内部监听上提供（Admin 现有案卷内部监听，默认 18090），经 mTLS 节点到达，不对浏览器开放。通信节点 Client → Business 方向的白名单从一个路径扩为下表的固定路径。

| 方法与路径 | 用途 | 调用时机 |
|---|---|---|
| `GET /internal/v1/ingest/contract` | 读取本来源当前开放的数据流、各流 schema 版本、批量与频率限制 | Client 启动时；之后每 60 秒，或收到 `contract_changed` 时 |
| `POST /internal/v1/ingest/events` | 批量投递事件 | 后台投递任务，有待发事件时 |
| `POST /internal/v1/ingest/entities` | 批量投递实体最新状态 | 同上 |
| `POST /internal/v1/ingest/metrics` | 批量投递指标 | 同上；替代上一份设计 §4.2 中的 `/internal/v1/metric-reports` |
| `POST /internal/v1/ingest/checkpoints` | 报告每个数据流已全部送达的水位和积压量 | 每 60 秒 |
| 以上三个投递接口加 `?dry_run=1` | 只校验不入库，返回与正式请求相同的逐条结果 | Client 开发联调和发布前自检 |

`checkpoints` 让 Admin 能区分“确实没有登录”和“登录记录还没送到”，见第 6 节。

## 3. 公共规则

### 3.1 身份与来源

沿用上一份设计 §2：mTLS 节点证书、接收节点注入 `X-Xyuno-Peer-Source`、该来源的 Bearer、数据接入契约四项都满足才处理。**请求体里不出现来源字段**；每条记录的 `tenant_id` 必须是平台租户且在该来源的允许范围内（默认全部租户），否则该条记录被拒绝；保留值 `_unassigned` 始终允许。

### 3.2 请求外层

```json
{
  "batch_id": "6b1d0c1e-8a3f-4c55-9e0c-2f3a7a1d9b10",
  "items": [ ... ]
}
```

- `batch_id`：UUID，只用于日志关联，不用于去重。去重按每条记录自己的标识。
- 每批最多 500 条，正文不超过 1 MiB，单条不超过 8 KiB。超限整批返回 413，不做部分处理。
- 频率：默认每来源每接口每分钟 120 次，由契约下发；超限返回 429 和 `Retry-After`。

### 3.3 每条记录的公共字段

| 字段 | 事件 | 实体 | 指标 | 说明 |
|---|---|---|---|---|
| `type` | 必填 | 必填 | 必填 | 有限枚举，例如 `auth.login.succeeded`、`account.index`、`auth.logins.daily` |
| `schema_version` | 必填 | 必填 | 必填 | 正整数。Admin 同时支持当前版本和前一版本 |
| `tenant_id` | 必填 | 必填 | 必填 | 必须绑定在当前来源 |
| `event_id` | 必填 | — | — | UUID，同一事实重试时不变 |
| `occurred_at` | 必填 | — | — | 事实发生时间，ISO 8601，取 Client 服务器时间 |
| `entity_id` | — | 必填 | — | 例如账号 ID |
| `revision` | — | 必填 | 必填 | 同一实体或同一指标键下单调递增的整数 |
| `deleted` | — | 可选 | — | `true` 表示实体已删除，Admin 按原注销规则清除 |
| `seq` | 必填 | 必填 | 必填 | 该来源、该数据流的 outbox 序号，单调递增，用于水位 |
| `data` | 必填 | 必填 | 必填 | 该 `type` 和 `schema_version` 定义的内容 |

指标另有上一份设计 §4.2 定义的 `report_id`、`metric_version`、`period`、`dimensions`、`value`、`status`、`coverage`、`fact_watermark`、`computed_at`，本文不重复。

### 3.4 响应

HTTP 200 表示整批已处理，每条记录单独给结果，顺序与请求一致：

```json
{
  "code": "ok",
  "data": {
    "contract_revision": 7,
    "results": [
      { "index": 0, "result": "accepted" },
      { "index": 1, "result": "duplicate" },
      { "index": 2, "result": "rejected", "reason": "tenant_not_allowed" }
    ]
  },
  "message": "成功"
}
```

| 结果 | 条件 | Client 处理 |
|---|---|---|
| `accepted` | 新记录已入库 | 标记完成 |
| `duplicate` | 事件 `event_id` 已存在且内容相同 | 标记完成 |
| `stale` | 实体或指标的 `revision` 不大于已存值 | 标记完成 |
| `conflict` | 同一 `event_id` 内容不同 | 停止重试，进入阻塞 |
| `rejected` | 见下表原因码 | 进入阻塞；契约或配置修正后重新投递原记录 |

| `reason` | 含义 |
|---|---|
| `stream_not_granted` | 该 `type` 在契约中未开放 |
| `tenant_not_allowed` | `tenant_id` 不是平台租户，或不在该来源允许范围内 |
| `unsupported_schema` | `schema_version` 不在支持范围 |
| `invalid_field` | 字段缺失或格式错误，另给 `field` |
| `too_old` | `occurred_at` 早于该流的接收窗口（默认 7 天） |

整批失败只用于整批问题：401 身份无效、403 来源停用、413 超限、429 限流、503 Admin 暂不可用。网络超时或 5xx 时 Client 用同一批记录重试，靠每条记录的标识去重。

`contract_revision` 大于 Client 已缓存的版本时，Client 立即重新读取契约。

### 3.5 契约接口返回

```json
{
  "code": "ok",
  "data": {
    "source_id": "client-cn-main",
    "contract_revision": 7,
    "streams": {
      "auth.login.succeeded": { "mode": "store", "schema_versions": [1] },
      "auth.login.denied": { "mode": "store", "schema_versions": [1] },
      "auth.login.failed.minutely": { "mode": "store", "schema_versions": [1] },
      "auth.logout": { "mode": "store", "schema_versions": [1] },
      "api.request.completed": { "mode": "store", "schema_versions": [1] },
      "account.index": { "mode": "off" }
    },
    "limits": { "batch_items": 500, "batch_bytes": 1048576, "requests_per_minute": 120, "event_window_days": 7 }
  },
  "message": "成功"
}
```

Client 只为 `mode` 为 `store` 的数据流写 outbox。读取契约失败时沿用上次成功读取的版本；从未读取成功时不写 outbox，并在 Client 运维状态中显示“尚未取得数据接入契约”。

## 4. 登录数据流

### 4.1 Client 现有的登录入口

| 入口 | 现有行为 | 是否产生登录事实 |
|---|---|---|
| `POST /api/v1/auth/login` | 邮箱密码校验、失败限流、恢复设备密钥 | 校验通过后由浏览器会话签发完成登录 |
| `POST /api/v1/auth/register` | 注册并直接登录；丢失响应时重放返回原会话 | 是，方式记为 `register` |
| `POST /api/v1/auth/exchange` | 用 SK 换浏览器会话 | 是，方式记为 `sk_exchange` |
| `POST /api/v1/auth/appeal` | 停用账号只读申诉会话 | 是，`support_only: true` |
| `POST /api/v1/auth/logout` | 删除会话 | 产生登出事实 |
| 直接用 SK 调用 API | 每次请求鉴权，不建浏览器会话 | 不算登录；每次调用按第 4.7 节记录 |

上述入口最终都经过 `browser-sessions.ts` 的 `issue()`：它在一个事务里检查账号状态并插入 `browser_sessions` 行。这是“登录成功”的准确时刻。当前 Client 不保存登录历史，只有限流计数和会话行。

### 4.2 登录成功事件 `auth.login.succeeded`

**记录位置**：在 `issue()` 现有事务里，与插入 `browser_sessions` 同时写一条 outbox。会话和登录事实一起提交或一起回滚，不会出现“登录成功却没有记录”或“有记录但会话没建成”。

这会给登录事务增加一条 insert，但不改变校验顺序、返回内容和失败处理。用户已确认采用此方式。

`data` 字段（schema_version 1）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `account_id` | string | Client 账号 ID |
| `method` | enum | `password`／`register`／`sk_exchange`／`appeal` |
| `support_only` | boolean | 是否为申诉只读会话 |
| `session_ref` | string | `HMAC-SHA256(来源密钥, 会话 digest)` 的十六进制。用于把登录与之后的登出、撤销对上，Admin 无法由它还原会话 |
| `replaced_session_ref` | string 或 null | 本次登录替换掉的旧会话 |
| `session_expires_at` | ISO 时间 | 会话最长到期时间 |
| `user_agent` | object 或 null | Client 解析后的 `{ "browser": "Chrome", "os": "macOS", "device": "desktop" }`，不发原始 UA 字符串 |

不发送：IP 及网段、邮箱、密码、SK、会话令牌、CSRF 令牌、原始 UA、Referer。

示例：

```json
{
  "type": "auth.login.succeeded",
  "schema_version": 1,
  "tenant_id": "t_9f2c",
  "event_id": "0b8f6a52-6f0e-4a7e-9d6c-3f1a2b4c5d6e",
  "occurred_at": "2026-11-25T08:15:02.418Z",
  "seq": 18233,
  "data": {
    "account_id": "acc_51e0",
    "method": "password",
    "support_only": false,
    "session_ref": "4c1f…e9",
    "replaced_session_ref": null,
    "session_expires_at": "2026-12-25T08:15:02.418Z",
    "user_agent": { "browser": "Chrome", "os": "macOS", "device": "desktop" }
  }
}
```

注册重放（同邮箱、同密码再次提交注册）会再签发一次会话，按一次新登录记录，`method` 仍为 `register`。

### 4.3 登录失败：按分钟汇总的指标 `auth.login.failed.minutely`

登录失败不逐条上报。撞库时一分钟可能有上万次失败，逐条上报会把攻击流量原样放大到 Admin。Client 按分钟汇总后以指标形态上报：

| 字段 | 说明 |
|---|---|
| `period` | `{ "grain": "minute", "start": "2026-11-25T08:15:00Z" }` |
| `dimensions.reason` | `invalid_credentials`／`rate_limited`／`account_suspended`／`account_deactivated`／`sk_binding_changed` |
| `value` | 失败次数 |
| `components.accounts` | 涉及的已存在账号去重数；邮箱不存在的失败不计入 |

`tenant_id` 规则：能对应到账号时用账号的租户；邮箱不存在的失败无法归属租户，放在来源级保留租户 `_unassigned`，只有超级管理员可见。该保留值不需要绑定。

**记录位置**：`email.ts` 的 `login()` 在事务结束、确定返回错误之后，把失败计入 Client 进程内的分钟计数器；每分钟结束时用一个独立短事务写入指标 outbox。进程退出时丢失未落库的当前分钟，该分钟 `coverage` 记为 `partial`。这样不改变登录事务和限流计数的现有提交行为。

分钟汇总包含全部失败原因，用于看趋势；其中停用、注销等账号状态导致的拒绝另按第 4.3.1 节逐条记录，两者不相加。

#### 4.3.1 账号状态导致的登录拒绝 `auth.login.denied`

密码正确、但账号状态不允许登录时逐条记录。这类记录数量小，且对应到具体账号，管理员需要在账号详情里看到“停用后仍有人尝试登录”。

| `data.reason` | 触发位置 | 记录方式 |
|---|---|---|
| `account_suspended` | `email.ts` `activeSession()` 返回停用错误 | 该错误以返回值形式离开 `login()` 事务，事务正常提交（限流计数随之提交）；outbox 写在同一事务中 |
| `account_deactivated` | 同上，账号已注销 | 同上 |
| `account_deleted` | 同上，账号已删除 | 同上 |
| `sk_binding_changed` | `login()` 事务提交后的设备归属检查失败 | 原事务已提交，另开一个短事务写 outbox；写入失败只记 Client 日志，不改变返回给用户的错误 |
| `session_status_changed` | `browser-sessions.ts` `issue()` 中账号状态在签发时已变化，事务回滚 | 回滚后另开短事务写 outbox，规则同上 |

`data` 字段：`account_id`、`method`（同 4.2）、`reason`、`user_agent`（同 4.2）。`invalid_credentials` 和 `rate_limited` 不逐条记录，只进分钟汇总。

申诉入口 `POST /api/v1/auth/appeal` 对停用账号是正常的只读登录，按 4.2 记为成功，不记拒绝。

### 4.4 登出与撤销事件

| type | 触发 | `data` |
|---|---|---|
| `auth.logout` | `logout()` 删除会话成功 | `account_id`、`session_ref` |
| `auth.session.revoked` | 管理员停用账号、注销、批量停用导致会话被删除 | `account_id`、`session_ref` 或 `"all"`、`reason`（`suspended`／`deactivated`／`credential_rotated`） |
| `auth.session.expired` | 不上报 | Admin 用 `session_expires_at` 推算，避免定时清理产生大量事件 |

记录位置与登录成功相同：在删除会话的原事务中写 outbox。

### 4.5 账号索引中的登录字段（可选）

契约开启 `account.index` 时，登录成功会让该账号的索引实体 `revision` 加 1，`data.last_login_at` 更新为本次登录时间。索引其他字段见上一份设计 §4.5。不开启时，Admin 从登录事件推算最近登录时间。

### 4.6 日指标

Client 每日 00:10（上海时间）计算前一日 `final`，当天每 15 分钟计算 `provisional`：

| type | 定义 |
|---|---|
| `auth.logins.daily` | 当日登录成功次数，维度 `method` |
| `auth.login_users.daily` | 当日至少登录成功一次的账号去重数 |

“登录用户数”与 DAU 不同：DAU 来自活跃时长，长期保持会话的用户不需要重新登录也算活跃。工作台和看板中两者分开命名。

### 4.7 API 调用记录 `api.request.completed`

范围：用 SK 作为 `Authorization: Bearer` 直接调用 Client 的请求，包括 `/v1/chat/completions`、`/v1/models` 和以 SK 鉴权的 `/api/v1/**`。浏览器会话发起的请求不在此列，它们属于产品使用，走功能事件和活跃统计。

**记录位置**：Client 现有 `api/middleware/access-log.ts` 已在响应 `finish`／`close` 时得到路由标签、状态、结果和耗时。在同一位置调用业务层端口 `IngestRecorder.recordApiRequest()`，由它写 outbox。请求已经结束，无法与业务事务合并，所以这条记录在独立短事务中写入；写入失败只记 Client 日志，不影响已返回的响应，该小时的覆盖标为 `partial`。

为避免每个请求单独开事务，`recordApiRequest()` 先放入进程内缓冲，每秒或满 200 条时批量写一次 outbox。进程退出时最多丢失 1 秒的记录，同样标 `partial`。

`data` 字段（schema_version 1）：

| 字段 | 说明 |
|---|---|
| `request_id` | Client 生成的 `X-Request-Id`，与 Client 访问日志一致 |
| `account_id` | SK 对应的账号；鉴权失败时为 `null` |
| `key_id` | SK 的密钥 ID（不是密钥本身）；鉴权失败时为 `null` |
| `api_id` | 方法加路由模板，例如 `POST /v1/chat/completions`，与访问日志的 `api_id` 相同；不含实际 ID 和查询串 |
| `status` | HTTP 状态；连接中断时为 `null` |
| `outcome` | `completed`／`client_error`／`server_error`／`aborted` |
| `error_code` | 业务错误码，没有时为 `null` |
| `duration_ms` | 服务端处理耗时 |
| `stream` | 是否为流式响应 |
| `model` | 模型请求时的模型 ID，其他请求为 `null` |
| `billing_request_id` | 有计费执行时的请求 ID，用于跳转现有模型用量明细；Token 与费用不在此重复上报 |

不发送：请求和响应正文、提示词、查询串、请求头、SK。

鉴权失败（401）的请求没有账号，按 `tenant_id = "_unassigned"` 记录，只有超级管理员可见。同一来源 1 秒内超过 50 条 401 时，超出部分只计数，在下一条记录的 `data.suppressed_unauthorized` 中给出被合并的条数，避免无效密钥刷请求时放大到 Admin。

Admin 另由 Client 上报 `api.requests.hourly` 指标（维度 `api_id`、`outcome`），用于趋势图；明细保留 60 天。

## 5. Admin 侧的存储与使用

| 表 | 内容 |
|---|---|
| `ingest_receipts` | （来源、`event_id`）唯一，保存内容摘要，用于 `duplicate`／`conflict` 判断 |
| `auth_login_events` | 登录成功、登录拒绝、登出、撤销事件，按月分区；保留 60 天 |
| `api_request_events` | API 调用记录，按日分区；保留 60 天 |
| `metric_values`、`metric_value_history` | 指标当前值与历史，沿用上一份设计 §4.3 |
| `ingest_checkpoints` | 每个来源、每个数据流的水位与积压 |
| `ingest_log` | 每批的结果计数和原因码，不存正文 |

保留期到期的分区整体删除。本期新增自动删除仅限这两张表，删除任务的执行记录写入 `ingest_log`。

Admin 面向管理端的读取接口：

| 方法与路径 | 页面 |
|---|---|
| `GET /admin/v1/product/accounts/:id/logins` | 账号详情新增“登录记录”页签：时间、方式、设备、网段、会话结束原因；服务端分页 |
| `GET /admin/v1/product/auth/overview?range=…` | 看板或安全页：登录次数、登录用户数、失败次数按原因的趋势，被拒绝登录的账号列表 |
| `GET /admin/v1/product/accounts/:id/api-requests` | 账号详情新增“API 调用”页签：时间、接口、状态、耗时、模型，可跳转模型用量明细 |
| `GET /admin/v1/product/api-requests?range=…` | API 调用列表与按接口、结果的小时趋势，支持按租户、账号、`api_id`、`outcome` 筛选 |
| `GET /admin/v1/product/workbench/business-metrics?metrics=auth.login_users.daily` | 工作台卡片，规则同上一份设计 §5 |

租户管理员只能读本租户；`_unassigned` 只对超级管理员可见。

## 6. 完整度：水位上报

Client 每 60 秒调用 `POST /internal/v1/ingest/checkpoints`：

```json
{
  "items": [
    {
      "stream": "auth.login.succeeded",
      "acked_through_seq": 18233,
      "acked_through_occurred_at": "2026-11-25T08:15:02.418Z",
      "pending": 0,
      "blocked": 0,
      "oldest_pending_at": null
    }
  ]
}
```

- `acked_through_seq`：该数据流中序号不大于此值的记录都已得到 Admin 的结果。
- `pending` 包含 `blocked`，两者不相加。
- Admin 展示登录记录时附“截至 08:15 已完整”；水位落后超过 5 分钟显示“登录记录可能未送达完整”；连续 3 分钟未收到水位显示该来源“未上报”。
- 页面查询的时间范围晚于水位时，超出部分标为未完整，不显示为零。

## 7. Client 侧需要准备的组件

遵守三层边界，业务层不依赖 HTTP 和数据库实现：

| 层 | 组件 | 职责 |
|---|---|---|
| shared | `src/shared/ingest.ts` | 各 `type` 的字段类型、校验函数、原因码、版本常量；Client 写入前和 Admin 接收时用同一套校验 |
| 业务层端口 | `IngestRecorder` | `recordEvent(tx, item)`、`recordEntity(tx, item)`、`countFailure(reason, tenant, account)`；登录、登出、撤销调用它 |
| 数据层 | `ingest_outbox` 表与仓储 | 字段：`seq`（bigserial）、`stream`、`item_id`、`payload`、`state`（pending／blocked／acked）、`attempts`、`next_attempt_at`、`last_result`、`created_at`、`acked_at` |
| 基础设施 | `IngestHttpClient` | 调用第 2 节接口，经本机出站节点，带来源 Bearer |
| 运行时 | 投递任务 | 并入现有后台 Worker：短事务认领一批、释放连接后发 HTTP、另开事务写结果；失败按指数退避，最长间隔 5 分钟；`blocked` 不自动重试 |
| 运行时 | 契约缓存与水位任务 | 第 3.5 节和第 6 节 |

不开启契约时 `IngestRecorder` 不写任何数据，登录流程与现在完全一致。outbox 中 `acked` 记录保留 7 天后由现有清理任务删除。

## 8. 提供给 Client 开发的交付物

| 交付物 | 内容 |
|---|---|
| 接口说明 | 本文第 2–4 节，后续按 `type` 拆成单独的字段表，随 `schema_version` 维护变更记录 |
| 共享校验模块 | `src/shared/ingest.ts`，Client 写 outbox 前调用，避免到 Admin 才发现格式错误 |
| 样例文件 | 每个 `type` 一份合法样例和若干非法样例，放在测试 fixtures 中，两端测试共用 |
| `dry_run` | 联调时 Client 用真实身份投递，Admin 只校验不入库 |
| 隔离联调用例 | 两个来源、两个租户：重复投递、同 ID 异内容、未绑定租户、未开放数据流、旧 schema、Admin 不可用后补送、水位落后 |

## 9. 新增数据流的固定步骤

之后的注册、账号状态变化、日指标等都按同一步骤加入，不新开接口：

1. 选形态：事件、实体或指标。
2. 在 `src/shared/ingest.ts` 定义 `type`、`schema_version`、字段与校验，写样例。
3. 在 Client 业务中确定记录位置，以及是否与原业务同事务；不能改变原业务的校验、事务和返回。
4. 在 Admin 定义存储表和保留期。
5. 在数据接入契约中加入该数据流，默认 `off`，由超级管理员开启。
6. 用第 8 节的联调用例验收。

## 10. 实施批次

| 批次 | 内容 | 依赖 |
|---|---|---|
| I1 | 接入框架：shared 模块、Client outbox 与投递任务、Admin 四个接口与 `dry_run`、节点白名单、水位 | 上一份设计 D2（来源与身份）、D3（契约） |
| I2 | 登录成功、登录拒绝、登出、撤销事件；账号详情“登录记录”；60 天分区清理 | I1 |
| I3 | 登录失败分钟指标、日登录指标；登录概览与工作台卡片 | I1 |
| I4 | API 调用记录与小时指标；账号详情“API 调用”、API 调用列表 | I1 |
| I5 | 账号索引（若开启） | I1 |

## 11. 已确认的决定（2026-11-25）

| 事项 | 决定 |
|---|---|
| 登录成功记录的事务 | 与浏览器会话签发同一事务 |
| IP 与网段 | 不采集，服务均在内网 |
| 登录记录与 API 调用记录保留期 | 60 天，按分区自动删除 |
| 账号状态导致的登录拒绝 | 逐条记录（第 4.3.1 节） |
| API 调用 | Admin 接收并存储每次以 SK 直接调用的请求记录（第 4.7 节）；浏览器会话请求不在此列 |
| 指标接口路径 | `/internal/v1/ingest/metrics`，上一份设计已同步 |

## 12. 仍待确认

1. 60 天自动删除是本期首个开启的自动删除，需在[统计保留方案](STATISTICS_RETENTION_BACKUP_DESIGN.md)中登记。
