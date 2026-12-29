# Q13 错误码统一与一致性问题设计

日期：2026-12-29。依据：用户 2026-12-28 决定「Q13 统一错误码」（`BACKEND_ARCHITECTURE_TODO.md:172` 原记为「不建议统一」，以用户决定为准），同时处理 T13-4、5、9、11，T16 的 5 条，以及 PG15 中与错误码有关的项（`BUSINESS_ADMIN_REMAINING_PLAN_20261217.md:42-71`、`BACKEND_ARCHITECTURE_TODO.md:104`）。

范围是**错误码**：状态码、`code`、消息、`details` 与相关响应头，以及「非法值返回什么错误」。默认条数、分页参数名、分页方式（page/offset/cursor）、成功响应形状不在范围内。本文只做设计，不改代码；行号取自 `2a1d13a2`。

## 0. 结论

- 两个服务共三种错误出口、四种信封。xinyuzhou-api 静态扫描出约 1418 处错误构造、456 个不同 `code`；同一含义存在多个名字（分页 6 个、幂等 2 个、版本冲突 6 个、方法 2 个、权限 2 个），同一 `code` 有 19 个对应不止一个状态码。两个服务都没有发 `Allow` 头。
- 统一只改「名字不同、含义相同」和「状态与含义不符」的部分。已有、含义明确的专用码（`asset_not_found`、`tenant_required`、`session_expired` 等）保留。
- 硬约束有 5 条：信封形状不变；不把任何码移入或移出前端的「结果未知」状态集合 {408, 409, 429, ≥500}；不改已被前端、xyuno-client 或落库数据依赖的码；收据查询的 404 不变；service-admin 的 Python 对照响应不变（不补 `code`，`TODO:182`、`API_INVENTORY.md:21`）。
- 盘点结果：前端与 xyuno-client 分支所依赖的码都不在改名清单内，因此前端不需要先兼容新旧码。前端需要同步的是测试夹具，另外每批提交前重新 grep 一次。
- 分 14 个提交实施（§5）。需要用户确认的只有 1 点（§6.2）：客户端 `/api/v1` 的错误方法是否也改为 405，默认不改。

## 1. 现状盘点

### 1.1 统计方法

用一次性只读脚本扫描 `src`（不含测试、`dist`）：匹配 `new BusinessError|HttpError|RuleError|TransportError|ConnectionError|ManagementFailure|RequestFailure|MutationError|AccountError|PersonaError(...)` 与 `requireValue(...)`，按顶层逗号拆参数，取字面量的状态或 kind 与 `code`；kind 按 `api/failures.ts:5` 换算为状态码，`requireValue` 缺省为 400。脚本未提交。以下次数是**估算**，有三类漏计：
- 动态码（`?error.code`、三元表达式）约 40 处，未计入。
- 经辅助函数抛出的码未计入。例如提示词 `business/prompts/service.ts:14` 的 `invalid()` 调用 17 次，`code` 就是 kind 名。
- 前端 grep 只匹配字面量。

| 服务 | 错误构造 | 不同 code | 状态分布（次数/不同码数） |
| --- | --- | --- | --- |
| xinyuzhou-api | ≈1418 | ≈456 | 400：657/216；401：23/7；402：1/1；403：182/32；404：141/21；405：35/3；409：209/107；413：11/7；415：1/1；422：10/5；429：6/5；500：3/1；502：54/27；503：83/42；504：2/2 |
| service-admin-server | ≈253 | 14 个显式 code（其余无 code） | `ManagementFailure` 按 kind 映射（`api/app.ts:27`），`RequestFailure` 只带状态与消息，`ConnectionError` 用大写码 |

### 1.2 错误出口与信封

| 出口 | 位置 | 失败正文 | 附带头 |
| --- | --- | --- | --- |
| 公开入口，legacy/client/technical 角色 | `xinyuzhou-api/src/api/middleware/http-request.ts:38-56` | `{error:{code,message,...details}}`，details 平铺进 `error` | `Retry-After`（`details.retry_after`） |
| 公开入口，business-admin 角色 | 同上 `:51-54` | `{code,data:null,message}`，**不带 details** | `Retry-After`；`X-Current-Revision`（`details.revision`） |
| 内部监听器（adminListener、案卷监听器） | `api/internal-envelope.ts:12-16`；`api/review-http.ts:244-256` | `{code,data:null,message}` | `Retry-After`、`X-Current-Revision`、`no-store`、nosniff |
| business-admin → client 转发 | `api/review-http.ts:121-159` `sendAdmin` | 原样透传上游状态与 `code`；HEAD 失败一律 `request_failed` | 只读回 `Retry-After`、`X-Current-Revision` |
| service-admin Python 对照路径 | `service-admin-server/src/api/app.ts:145-152,338-360` | `{error:{message}}`，没有 code；GET/POST 以外的方法返回 501 HTML（Python `BaseHTTPRequestHandler` 原样）；未知路径返回 404「接口不存在。」/「页面不存在。」 | CSP、no-referrer 等 |
| service-admin Node 专有路径 | 同上 `:113-140,345,348,354` | admin-auth 是 `{error:{code,message}}`，小写 code；service-connections 是 `{error:{code,message,...context}}`，大写 code；只有 model-catalog 的 `ManagementFailure` 带 `code`（缺省为 kind 名）；上游失败 502 时带 `code`、`request_id` | admin-auth 繁忙时带 `Retry-After: 60` |

两个服务都没有设置 `Allow` 头（grep `'Allow'` 只命中 `infrastructure/moderation/legacy-token.ts:4` 的策略字符串）。

### 1.3 按类别的现状

| 类别 | 状态 | 主用码（次数） | 同义或异常 |
| --- | --- | --- | --- |
| 参数无效 | 400 | `invalid_field` 45、`invalid_request` 25、`unknown_field` 4，另有约 200 个 `invalid_<字段>` 专用码 | 提示词用 kind 名 `invalid` 作 code（≈18）；请求体解析失败时，入口返回 `invalid_json`（`http-request.ts:31`），adminListener 返回 `invalid_request`（`review-http.ts:257-260`） |
| 分页无效 | 400 | `invalid_pagination` 60（23 个文件） | 见 1.4、1.6 |
| 排序无效 | 400 | `invalid_sort` 6 | 一致 |
| 资源不存在 | 404 | `not_found` 109（另有提示词 10 处）、`<资源>_not_found` 约 15 个 | 404 却叫 `invalid_*`：`invalid_view`（`business/product/dashboard.ts:262,345`）、`invalid_message`（`business/conversations/product.ts:34`）、`invalid_messages`（同文件 `:48`；`:46` 为 400）；回执查不到却是 409 `lookup_not_found`（`business/cases/workflows.ts:427`） |
| 未知路径 | 404 | `not_found`，消息有「业务接口不存在。」「运营接口不存在。」「Prompt 对外接口不存在。」 | 见 1.5 |
| 方法不允许 | 405 | `method_not_allowed` 32、`read_only` 1（`runtime/technical-readonly.ts:32`） | `invalid_method`：`business/product/operations-admin.ts:408,415` 为 405，`api/product/accounts.ts:26,28` 为 **400** |
| 认证 | 401 | `session_expired` 10、`unauthorized` 6、`invalid_api_key` 2、`invalid_caller_credential` 2、`invalid_credentials`、`authorization_failed`、`authentication_required`（WS） | 各码含义不同，保留 |
| 权限 | 403 | `permission_denied` 106 | `forbidden`：`business/product/operations-admin.ts:22`、`business/product/social.ts:260,310`；`legacy_permission_denied`：`api/cases/v0-creator-routes.ts:30`、`infrastructure/v0/creator-peer.ts:24`；提示词 `forbidden`（4） |
| 版本冲突 | 409 | `revision_conflict` 13 | 大写 `REVISION_CONFLICT`：`business/prompts/callers.ts:42`、`service.ts:64`、`delivery.ts:89`；加前缀：`guardrail_revision_conflict`（`business/moderation/policies.ts:40`）、`filing_revision_conflict`（`data/content-provenance/repository.ts:174`）、`model_price_revision_conflict`（`business/billing/service.ts:75`）；提示词 kind 名 `conflict`（5） |
| 缺版本 | 400 | `revision_required` 12 | `invalid_revision`：`business/product/account-credit-grant.ts:38`、`business/security-audit/operations.ts:62`、`risk-reviews.ts:35,47`；`revision_required` 在 `operations-admin.ts:505` 是 409 |
| 幂等 | 400/409 | `idempotency_key_required` 12、`idempotency_conflict` 18 | `idempotency_required`：`business/auth/invitations.ts:48`、`business/voices/service.ts:8`；大写 `IDEMPOTENCY_CONFLICT`：`business/prompts/callers.ts:37,40`、`service.ts:149`、`delivery.ts:51,61,87` |
| 依赖不可用 | 503 | 42 个 `<依赖>_unavailable` 类码 | 含义各异，保留 |
| 上游 | 502/504 | `invalid_admin_response`、`*_result_unknown` 等 27+2 个 | 保留 |
| 限流 | 429 | `auth_rate_limited`、`activity_rate_limited`、`inference_capacity`、`provider_concurrency_exceeded`、`image_busy` | 保留 |
| 内部错误 | 500 | `internal_error` | 一致（`http-request.ts:52-53`、`review-http.ts:249`） |
| 体积、类型 | 413/415 | 入口 `request_too_large`、`invalid_content_type` | adminListener 超限返回 413 `invalid_request`（`review-http.ts:261`） |

service-admin 的大写码属于 service-connections 子系统：`REVISION_CONFLICT` 10、`OPERATION_IN_PROGRESS` 9、`MATERIAL_NOT_READY` 9、`OPERATION_UNKNOWN` 6、`FORBIDDEN` 6、`IDEMPOTENCY_CONFLICT` 3 等。这些码在子系统内部被比较（`business/connection-clients.ts:241`），并且会随幂等记录的 `response` 一起重放（`:390`）。

### 1.4 同码不同状态（xinyuzhou-api）

| code | 状态×次数 | 处理 |
| --- | --- | --- |
| `invalid_method` | 405×2、400×2 | 改为 405 `method_not_allowed`（§3） |
| `invalid_messages` | 400×1、404×1 | 404 那处改为 `not_found` |
| `revision_required` | 400×11、409×1 | 保留：409 那处若改码，工单页「结果待核实」的判断会变（`xyuno-business-admin/src/live/domains/workflows/shared.tsx:20-21,100`） |
| `account_unavailable` | 403×9、409×4、404×3 | 保留：这里故意不区分存在与否（租户隔离），前端也按此码分支（`customer-credit.tsx:69`） |
| `billing_unavailable`、`sk_rotation_pending`、`allocation_mismatch` | 409 与 503 | 保留：两种状态都在 adminRequest 的结果未知集合内，但 authRequest、accountsRequest 与 AdminClient 只把 503 算结果未知 |
| `model_not_available` | 403×5、409×3 | 保留：409 属于结果未知集合，403 不属于 |
| `invalid_state` | 400×6、409×1 | 保留：409 在 `finalConflicts` 中 |
| `tenant_required`、`invalid_app`、`invalid_reviewer`、`invalid_risk_source`、`invalid_source`、`billing_identity_required` | 400 与 403/404/409 混用 | 保留，只记录：状态反映所处阶段（参数阶段或授权阶段），改动会移动判定顺序 |
| `invalid_audio`、`invalid_image`、`animation_too_large`、`summary_too_large` | 400 与 413/422/502 | 保留，只记录：同一种对象在格式、体积、上游三个阶段失败 |

### 1.5 方法与未知路径

| 位置 | 现状 | 锁定测试 |
| --- | --- | --- |
| control 能力写（`api/admin/control.ts:35-38`） | 先查 Idempotency-Key 再判方法：HEAD/PUT/DELETE/OPTIONS 不带 key 返回 400 `idempotency_key_required`，带 key 返回 405（T13-4） | `tests/split/route-characterization-modules.test.ts:187-194` |
| 运营入口表（`api/product/operations-admin.ts:30-48`） | GET/POST/PATCH 以外的方法、以及方法与路径不匹配时返回 `undefined`，最终 404（T13-5） | 同上 `:322-349` |
| 运营业务层（`api/product/admin-operation-routes.ts:30-72`、`business/product/operations-admin.ts`） | 只有看板设置、下架（`:408,415`）和账号（`api/product/accounts.ts:26,28`）检查方法；`PATCH /cdk` 等同于创建（T16-2） | `tests/migration/operations-admin-resources.integration.mjs` |
| adminListener（`api/review-http.ts:168-262`） | Express 路由不区分大小写、容忍一个末尾斜杠；手写前缀 model-prices（`:194-198`）区分大小写，末尾斜杠会算进模型名（T13-9） | `route-characterization-admin-listener.test.ts:90-96,338-345` |
| v0 工单（`api/cases/workflows.ts:23`、`runtime/v0-creators.ts:84`） | `/work-orders//` 先同步旧部署，再返回 404（T13-11） | `route-characterization-v0-creators.test.ts:85-87` |
| 客户端 voices、resources（`api/voices/controller.ts`、`api/resources/controller.ts`） | 方法不匹配时作为 `unknown` 交给服务，没有 405 | `route-characterization-modules.test.ts:63-68,150-153` |
| service-admin Python 路径 | 非 GET/POST 返回 501 HTML；未知路径返回 404 `{error:{message}}` | `tests/control-http.test.ts`（Python 对照） |
| service-admin admin-auth | 方法不匹配也返回 404（`api/admin-auth.ts:117`） | — |

### 1.6 分页非法值与越界

| 接口 | 位置 | 非法值 | 越界 | code / 消息 |
| --- | --- | --- | --- | --- |
| 客户端列表 `limit`/`cursor` | `business/product/values.ts:14`、`library.ts:12`、`resources/service.ts:7` | 经 `Number()` 解析，`1e2` 可通过 | `limit>100` 返回 400；`cursor` 超过 160 字符返回 400 | `invalid_pagination`；消息为英文 `limit must be 1–100`、`Invalid cursor` |
| 增长型集合（PG13） | `business/pagination.ts:9-17` | 只接受 `^\d{1,6}$` | 400 | `invalid_pagination`；英文消息 |
| `library/history` 偏移游标 | `business/product/library.ts:228` → `values.ts:6` | `1e3`、`0x10`、纯空白都能通过（PG15） | `>100000` 返回 400 | **`invalid_amount`**；「cursor必须为0至100000的整数。」 |
| admin control `limit`/`offset` | `api/admin/control.ts:54-58` | 非整数返回 400；`≤0` 改为 1，纯空白改为 1，`1e2` 解析为 100 | `>200` 截为 200；offset 越界时返回空页但不带 `total` | `invalid_pagination`；offset 用 **`invalid_offset`** |
| 公告 page/page_size | `business/announcements/service.ts:64,177` | 400 | 越界返回空页并带 `total` | **`invalid_page`**「分页参数无效。」 |
| 提示词 page/page_size | `business/prompts/service.ts:81,85`（`integer` 在 `:22`） | 400 | page 最大 1000000 | **`invalid`**「整数参数超出范围。」 |
| 看板 `push_limit` | `business/product/dashboard.ts:273-276` | 400 | 400 | `invalid_pagination` |
| 看板 `push_page` | 同上 `:284,335` | **静默改为 1**（`0`、`-1`、`abc`、`1.5`） | **截为 100000** | 无错误 |
| 看板 `failure_page`/`failure_limit` | 同上 `:288-292` | 400 | 400 | `invalid_pagination` |
| 邀请码游标 | `business/auth/invitations.ts:28,30` | 400 | — | **`invalid_cursor`**「分页位置无效。」 |
| 风险复核 | `business/security-audit/risk-reviews.ts:26` | 400 | — | **`invalid_page`** |
| 运营工单消息游标 | `business/product/operations-admin.ts:193` | 400 | — | **`invalid_cursor`** |
| 社交 after/before 同时出现 | `business/product/social.ts:8` | 400 | — | **`invalid_cursor`** |
| service-admin clients、service-connections | `service-admin-server/src/business/connection-clients.ts:165-166`、`service-connections.ts:91-92` | 400（消息无 code） | `page_size>100` 返回 400；**page 无上限** | — |

`social.ts:304,361`（已读位置超出范围）、`conversations/live.ts:15`（事件游标）、`api/product/socket.ts:156`（WS）中的 `invalid_cursor` 指的是位置，与分页无关，不在改名范围内。

### 1.7 消费方依赖

**结果未知集合**（`FRONTEND_REQUEST_CLIENTS.md:27`）：
- adminRequest：写请求且状态 ≥500 或为 408/409/429（`xyuno-business-admin/src/live/infra/api.ts:53`）。
- accountsRequest、authRequest：写请求且状态 ≥500 或为 408（`admin-accounts-api.ts:5`、`auth/admin-auth.ts:5`）。
- AdminClient：写请求且状态 ≥500（`packages/admin-ui/src/communication/client.ts:9`）。
- xyuno-client：≥500，或客户端自己产生的 `connection_error`、`invalid_response`（`legacy/src/services/business.ts:50-53`）。

400、403、404、405 在四个客户端中都算「结果已知」。

**business-admin 前端按 code 分支的位置**（不含测试）：

| code | 位置 |
| --- | --- |
| `revision_conflict` | `security-audit-retention.tsx:62`、`domains/system/data-access.tsx:54`、`domains/analytics/dashboard-settings.tsx:54` |
| `case_archive_required`、`account_unavailable`、`billing_unavailable`、`idempotency_conflict` | `domains/accounts/customer-credit.tsx:69-72,149` |
| `admin_result_unknown`、`sk_operation_pending`、`sk_service_unavailable` | `domains/accounts/customer-sk.tsx:59,113` |
| `reauth_required` | `domains/accounts/admin-account-actions.tsx:65`、`auth/bind-phone.tsx:51,70` |
| `permission_denied` | `domains/billing/model-prices.tsx:74` |
| `unauthorized`、`permission_denied`、`management_unavailable` | `shared/action-dialog.tsx:108`（registration-invites） |
| `revision_conflict` 等 8 个 `finalConflicts` | `domains/workflows/shared.tsx:20-21,100` |
| `ticket_closed`、`idempotency_conflict` | `domains/support/ticket-reply.ts:61` |

**business-admin 前端按状态或消息分支的位置**：
- 收据 404：`prompts/page.tsx:199`、`admin-accounts-pane.tsx:83-84`、`customer-sk.tsx:62`。
- 按消息文本判断，消息来自 service-admin admin-auth：`admin-accounts-pane.tsx:56,65`、`auth/personal-profile.tsx:128-129`。

service-admin 前端经 AdminClient 请求，不读 code。v0 兼容层 `live/compat/v0` 不按 code 分支（grep 无命中）；它对 `push_page` 的处理在 `legacy-product.ts:115`、`legacy-readonly.tsx:90`。

**xyuno-client legacy** 依赖：
- code：`context_length_exceeded`、`save_limit_reached`（`SessionStatePanel.vue:422,426`），`chapter_mapping_required`（`ConversationWork.vue:114`），`task_submission_unknown`、`task_pending`、`cancelled`（`store.ts:1545,1551,1849,2157`），`style_placement`、`invalid_presentation`（`services/business.ts:507`），`invalid_presentation`、`work_unavailable`（`services/error-feedback.ts:7`）。
- 状态：`requests/{rid}` 返回 404 表示未受理（`store.ts:1930`）；409（`ProductHub.vue:483`）。

**V4**：调用链文档没有记录对 remake 错误码的依赖（`V4_CHAT_REQUEST_CHAIN_SURVEY_20261223.md:18-26,51`）。V4 仓库不在工作区，无法逐行核对。

**落库的码**：
- `/api/v1` 每次失败的 code 都写入 `product_usage_events.error_code`（`api/router.ts:471`、`api/product/service.ts:65` → `business/product/dashboard.ts:66-79`）。看板只展示 `businessFailureNames` 白名单里的码（`dashboard.ts:22-36,286`）。
- 推理失败写入 `provider_executions.error_code`（`data/repositories/inference-http-provider.ts:37`）。
- 任务失败的 code 存在任务记录里（Q2）。
- service-connections 的幂等重放会带出原 code。

## 2. 统一规范

### 2.1 适用范围

- **适用**：xinyuzhou-api 的 `/admin/v1/*`（含 product、control）、`/internal/v1/*`、`/integrations/v1/*` 和内部监听器；`/api/v1/*` 只做改名（§3），不改方法与路径规则（§6.2）。
- **不适用**：
  - service-admin-server 全部接口。Python 对照路径不能补 `code`，非 GET/POST 必须保持 501；Node 专有路径只给不读 code 的 AdminClient 用，并且 service-connections 的大写码会随幂等重放。
  - WS 协议里的错误码。
  - 已落库或在白名单里的业务失败码。
  - xyuno-client 依赖的码（§1.7）。

### 2.2 各类标准

| 类别 | 状态 | 标准 code | 说明 |
| --- | --- | --- | --- |
| 请求体无法解析 | 400 | `invalid_json` | 入口与监听器一致 |
| 请求体不是对象或结构不符 | 400 | `invalid_request` | — |
| 未知字段 | 400 | `unknown_field` | — |
| 字段值无效 | 400 | `invalid_field`，或已有的 `invalid_<字段>` | 已有专用码不改名；新代码优先 `invalid_field`，消息里写清字段 |
| 分页参数无效或越界 | 400 | `invalid_pagination` | 包括 `limit`、`cursor`、`page`、`page_size`、`offset`、`push_page`、`failure_page` 及其互斥组合 |
| 排序无效 | 400 | `invalid_sort` | — |
| 缺少版本 | 400 | `revision_required` | — |
| 缺少或格式错误的 Idempotency-Key / 请求 ID | 400 | `idempotency_key_required` | — |
| 未认证、凭据无效 | 401 | `unauthorized`；已有 `session_expired`、`invalid_api_key`、`invalid_credentials`、`invalid_caller_credential` 保留 | — |
| 无权限 | 403 | `permission_denied`；已有语义专用码保留（`tenant_required`、`csrf_required`、`reauth_required`、`youth_restricted` 等） | — |
| 资源不存在 | 404 | `not_found`；已有 `<资源>_not_found` 保留；`account_unavailable` 保留 | 不用 `invalid_*` 表示不存在 |
| 未知路径 | 404 | `not_found` | 消息沿用各域现有文案（「业务接口不存在。」「运营接口不存在。」） |
| 方法不允许 | 405 | `method_not_allowed` | 必须带 `Allow` 头；`read_only` 保留（技术只读数据源，含义更具体） |
| 版本冲突 | 409 | `revision_conflict` | 带 `details.revision`（business-admin 角色和监听器用 `X-Current-Revision`） |
| 幂等冲突 | 409 | `idempotency_conflict` | — |
| 其他状态冲突 | 409 | 已有语义码保留 | — |
| 体积超限 | 413 | `request_too_large`，或已有专用码 | — |
| 媒体类型不符 | 415 | `invalid_content_type` | — |
| 限流 | 429 | 已有专用码保留 | 必须带 `retry_after` / `Retry-After`。本轮不补缺失的 `Retry-After`，只记录 |
| 上游无效 / 结果未知 | 502/504 | 已有码保留 | — |
| 依赖不可用 | 503 | 已有 `<依赖>_unavailable` 保留 | — |
| 内部错误 | 500 | `internal_error`，「操作未完成，请稍后重试。」 | — |

所有 code 都用小写蛇形。service-admin 的大写码不在适用范围（§6.1）。

### 2.3 消息风格

- 用中文完整句，以「。」结尾，说明用户能做什么，例如「每页条数应为 1 至 100。」「请刷新后重试。」。不暴露内部字段名以外的实现细节，不出现英文句子。
- 校验消息写明合法范围；方法消息写「此接口不支持 {METHOD} 请求。」；已有更具体的消息（如「任务和台账只读。」）保留。
- 不改前端按文本匹配的消息：service-admin admin-auth 的「用户名已被使用。」「重新认证」「资料已更新」（`admin-accounts-pane.tsx:56,65`、`personal-profile.tsx:128-129`）。

### 2.4 details 与响应头

- 信封形状不变（§1.2）。`details` 只出现在 `{error:{...}}` 信封中，平铺进 `error`。
- 标准键：`retry_after`（正整数秒，同时发 `Retry-After`）、`revision`（当前版本，business-admin 角色和监听器发 `X-Current-Revision`）。本轮不新增 `field` 等键。
- `Allow`：由 `BusinessError` 的 `details.allow`（方法数组）生成响应头，**不写进正文**，因此四种信封都不变。`sendFailure`（`http-request.ts:38-56`）、adminListener 的失败分支（`review-http.ts:244-256`）、`sendEnvelopeFailure` 的调用方都读这个键。`sendAdmin`（`review-http.ts:143-147`）把上游的 `Allow` 读回 `details.allow`，这样 business-admin 转发后头不会丢；HEAD 收到 405 时，code 用 `method_not_allowed`，不再是 `request_failed`。

### 2.5 判定顺序

标准顺序（新代码与本轮修改点）：**所有权（前缀不属于本角色时返回 404）→ 认证（401）→ 路由与方法（404/405）→ 权限与租户（403）→ 参数（400）→ 业务（404/409 等）**。认证放在路由之前，未认证的调用方无法探测路由形状。现有门槛的顺序与标准有出入的地方，按下表处理：

| 现有顺序 | 位置与锁定测试 | 处理 |
| --- | --- | --- |
| 前缀所有权在认证之前 | `http-request.ts:77-78` | 已符合 |
| invitations：先做运营授权，再路由；未知路径在授权之后返回 404 | `route-characterization-modules.test.ts:226-256` | 已符合 |
| control：先迁移并解析租户（可能 403），再判方法；能力写先查 key，再判方法 | 同上 `:160-202` | 租户先于方法：**保留**，方法要靠租户门槛之后的路由表才能判定，前移会改变迁移的触发。key 先于方法：**改**为方法优先（T13-4） |
| 运营列表读：filters、分页、排序（400）先于 404/403 | T16 说明（`TODO:58`）；`operations-admin-read-order.integration.mjs` | **保留**：调换顺序只改变用户先看到哪个错误，不属于错误码统一，且会改动 T16 锁定的顺序 |
| 运营入口表（405/404）先于业务层的运营权限（403） | `operations-admin.ts:22`；`route-characterization-modules.test.ts:322` | 405 沿用入口表原来返回 404 的位置。调用方已通过内部令牌和代理身份，暴露的信息与现在的 404 相同 |
| announcements：GET 之外的方法交给服务判定 | 同上 `:258-295` | 保留（服务内的 405 已存在，只补 `Allow`） |

### 2.6 不变式（每批验收都要核对）

1. 不把任何状态码移入或移出 {408, 409, 429, ≥500}。本轮所有改动都在 400/403/404/405 之间，或在 409 内部只改 code（§3 表的「集合」列）。
2. 不改 §1.7 列出的被前端或 xyuno-client 分支的 code，不改收据查询的 404。
3. 不改幂等指纹的输入。指纹由原始 `method`、`path` 和 body 计算（`TODO:58`），本轮不改路径和请求体。新的 405 发生在幂等查找之前，不写幂等记录。
4. 不改落库的业务失败码和白名单码（`dashboard.ts:22-36`）。
5. 不改 service-admin 的任何响应。

## 3. 映射表

「集合」列：「不变」表示状态码变化前后都不在结果未知集合内，或都在集合内。

| 旧 → 新 | 位置 | 影响接口 | 前端/外部调用点 | 集合 | 兼容策略 |
| --- | --- | --- | --- | --- | --- |
| `invalid_page` → `invalid_pagination` | `business/announcements/service.ts:64,177`、`business/security-audit/risk-reviews.ts:26` | 公告管理与客户端列表、风险复核列表 | 无分支 | 400 不变 | 直接切换 |
| `invalid_offset` → `invalid_pagination` | `api/admin/control.ts:58` | `/admin/v1/tasks`、`/actions` | service-admin `features/module-page.tsx:87-90` 只发合法 offset | 400 不变 | 直接切换 |
| `invalid_cursor` → `invalid_pagination`（仅分页） | `business/auth/invitations.ts:28,30`、`business/product/operations-admin.ts:193`、`business/product/social.ts:8` | 邀请码列表、运营工单消息、社交消息 | 无分支；xyuno-client 不读 | 400 不变 | 直接切换；`social.ts:304,361`、`conversations/live.ts:15`、`socket.ts:156` 不改 |
| `invalid_amount` → `invalid_pagination`（history 游标） | `business/product/library.ts:228`（改为分页专用校验，`values.ts:6` 不动） | `/api/v1/library/history` | xyuno-client 只回传服务端游标 | 400 不变 | 直接切换；历史用量事件里的旧码保留 |
| `invalid` → `invalid_pagination`（提示词 page/page_size） | `business/prompts/service.ts:81,85` | 提示词列表与记录 | AdminClient 不读 code | 400 不变 | 只改这两处调用，`integer` 的其他用途不变 |
| `idempotency_required` → `idempotency_key_required` | `business/auth/invitations.ts:48`、`business/voices/service.ts:8` | 邀请码写、`/api/v1/voices` 写 | 无分支 | 400 不变 | 直接切换。`voices/service.ts:92` 的 `uuid(id)` 校验的是流 ID，实施时确认；若不是请求 ID，改用 `invalid_id` 单独校验，不跟随改名 |
| `IDEMPOTENCY_CONFLICT` → `idempotency_conflict` | `business/prompts/callers.ts:37,40`、`service.ts:149`、`delivery.ts:51,61,87` | 提示词调用方、发布、发送 | AdminClient 不读 code | 409 不变 | 直接切换 |
| `REVISION_CONFLICT` → `revision_conflict` | `business/prompts/callers.ts:42`、`service.ts:64`、`delivery.ts:89` | 同上 | 同上 | 409 不变 | 直接切换 |
| `guardrail_revision_conflict`、`filing_revision_conflict`、`model_price_revision_conflict` → `revision_conflict` | `business/moderation/policies.ts:40`、`data/content-provenance/repository.ts:174`、`business/billing/service.ts:75` | 防护策略、备案设置、模型价格 | 前端按 409 处理（`filing-settings.tsx:25`、`action-dialog.tsx:101,113`），不读这三个码 | 409 不变 | 直接切换；同时补上 `details.revision`（若当前未带，只在能取到当前版本时补） |
| `invalid_revision` → `revision_required` | `business/product/account-credit-grant.ts:38`、`business/security-audit/operations.ts:62`、`risk-reviews.ts:35,47` | 积分申请、安全审计运维、风险复核 | 无分支 | 400 不变 | 直接切换 |
| `invalid_method`（400）→ `method_not_allowed`（405） | `api/product/accounts.ts:26,28` | `/admin/v1/product/accounts/*` | 前端只发 POST/PATCH（`domains/accounts/forms.ts:46-88`） | 400→405，都不在集合内 | 直接切换，带 `Allow` |
| `invalid_method`（405）→ `method_not_allowed` | `business/product/operations-admin.ts:408,415` | 看板设置、下架 | 无分支 | 405 不变 | 直接切换，带 `Allow` |
| `forbidden` → `permission_denied` | `business/product/operations-admin.ts:22`、`business/product/social.ts:260,310`；提示词 kind 码 `forbidden`（`prompts/service.ts`，4 处） | 运营入口、群管理、提示词 | `action-dialog.tsx:108` 只对 registration-invites 判断，与这些接口无关；xyuno-client 不读 | 403 不变 | 直接切换 |
| 提示词 kind 码 `invalid`/`not_found`/`conflict`/`unprocessable` | `business/prompts/service.ts:6-14` | 提示词管理 | AdminClient 不读 | 不变 | `not_found` 已是标准码；`invalid` → `invalid_request`/`invalid_field`（按调用含义）；`conflict` 按含义改为 `revision_conflict` 或保留语义码。逐处在提交说明里列出 |
| `invalid_view`（404）→ `not_found` | `business/product/dashboard.ts:262,345` | 看板 | 无分支 | 404 不变 | 直接切换 |
| `invalid_message`、`invalid_messages`（404）→ `not_found` | `business/conversations/product.ts:34,48` | `/api/v1` 会话已读、批量消息 | xyuno-client 不读 | 404 不变 | 直接切换；`:46` 的 400 不变 |
| adminListener 解析失败 `invalid_request`（400/413）→ `invalid_json`（400）/ `request_too_large`（413） | `api/review-http.ts:257-260` | 全部内部监听器路由 | business-admin 转发后透传 code，前端不读 | 不变 | 直接切换；更新 T9 信封快照 |
| 英文消息 → 中文 | `business/rules.ts:8-19`、`api/errors.ts`（同名辅助函数）、`business/pagination.ts:13,15`、`values.ts:14`、`library.ts:12`、`resources/service.ts:7`、`http-request.ts:23,31`、`personas/service.ts:10,47` 等 | 大量接口 | 前端直接显示 `message`，不按英文匹配 | 不变 | 直接切换；只改通用辅助函数与分页消息，单处业务英文消息另行登记 |

不改名并说明原因的码：
- `lookup_not_found`（409）：改成 404 会让工单回执从「结果未知」变为「已知失败」（`workflows/shared.tsx:100`）。
- `revision_required`（409，`operations-admin.ts:505`）：见 §1.4。
- `legacy_permission_denied`：标识旧部署来源，与 `legacy_unavailable` 等同族。
- `session_expired` 等认证码：含义不同。
- 所有 `<资源>_not_found`。
- service-admin 全部码。

## 4. 一致性问题的目标行为

| 编号 | 目标行为 | 状态与集合 |
| --- | --- | --- |
| T13-4 | 能力写的方法判断移到 key 检查之前：`/capabilities` 只接受 GET、POST，`/capabilities/{id}` 只接受 PATCH，其余方法返回 405，`Allow` 分别为 `GET, POST` 和 `PATCH`；迁移与租户解析仍在最前（调用顺序仍是 `['migrate']`）。方法正确但缺 key 仍返回 400 | 400→405，都已知 |
| T13-5 | 入口表区分两种情况：路径命中读或写模式（含 cdk、邀请策略记录、账号删除、积分回执等专用分支）但方法不在允许集合内，返回 405 加 `Allow`；路径都不命中，仍返回 404。允许集合由同一张表求出：读模式 → GET；写模式 → 该路径在 T16-2 表中的方法；cdk、`/invite-policy/records`、账号 DELETE 按现有分支 | 404→405，都已知 |
| T16-2 | 每个写操作只接受下表中的方法，其余方法在入口表返回 405（不进业务层，不写幂等记录）：`/catalog`、`/activities` POST；`/catalog/{id}`、`/activities/{id}` PATCH；`/cdk` POST（GET 为读）；`/cdk/{id}/revoke` POST；`/prices` POST；`/invite-policy` POST；`/invite-policy/records` GET、POST；`/dashboard/push-weights` POST；`/dashboard/settings` PATCH；`/publications/{id}/takedown` POST；`/earnings/{id}/settle` POST；`/tickets/{id}/messages`、`/tickets/{id}/ensure-review` POST；`/accounts/batch-suspend` POST；`/accounts/{id}` PATCH、DELETE。**决定类路径**（`/reviews|creators|participations|withdrawals|tickets/{id}/decision`、`/reports/{id}/resolve`）保留 POST 和 PATCH：adminListener 的 `caseDecisionPath` 明确接受两者（`review-http.ts:78,231`），已归档的案卷命令可能带原方法重放。表中方法依据 v1 前端（`shared/forms/model.ts:67` 缺省 POST、`domains/commerce/forms.ts:8,101`、`domains/accounts/forms.ts:46-88`、`analytics/dashboard-settings.tsx:48`、`billing/price-form.ts:18`）和 v0 白名单（`live/compat/v0/legacy-routes.ts:38-46`）。实施前再到 1212 对照点 `fddef8b7` 的旧前端核对一次，发现表外用法就把该方法加入表中 | 200→405，都已知。风险：部署时恰好有用 PATCH 重试同一 key 的请求，会收到 405 而拿不到已存结果。前端不发 PATCH，评估为可忽略 |
| T16-1、T16-4 | 列表类读取不再忽略多余段：`/catalog/{x}`、`/activities/{x}`、`/prices/{x}`、`/overview/{x}`、`/billing/{x}`（`/billing/request` 除外）、`/dashboard/{x}`（`/dashboard/settings` 除外）、`/invite-policy/{x}`（`/invite-policy/records` 除外）及更深的路径都返回 404「运营接口不存在。」；`adminReadOperation` 末尾的兜底（`admin-operation-routes.ts:51`）由回落目录列表改为 `unmatched`，业务层对 `unmatched` 读返回 404，与写操作一致（`operations-admin.ts:617`）。404 的位置仍在列表校验之后，与未匹配写操作一样。前端只读 `billing/request`、`dashboard/settings`、`invite-policy/records` 这三个子路径（grep 确认） | GET，200→404，读请求不涉及结果未知 |
| T16-3 | 下架原因先判空：纯空白返回 400 `reason_required`「请填写下架原因。」，然后再做长度校验（`invalid_field`）。现有的不可达检查（`operations-admin.ts:419`）变为可达 | 400 不变，code 变化 |
| T16-5 | 工单写操作的第三段只认 `messages`、`ensure-review`、`decision`，其他值为 `unmatched`，返回 404（`admin-operation-routes.ts:65-66`）。通过 HTTP 进不来，影响的是直接调用服务的路径 | 200→404，都已知 |
| T13-9 | adminListener 启用 `case sensitive routing`，保留非严格模式（容忍一个末尾斜杠），与 router 的规则一致（区分大小写，去掉一个末尾斜杠）。model-prices 去掉一个末尾斜杠后再取模型名，模型名为空时返回 404 `not_found`，模型名中间的 `%2F` 解码规则不变。案卷监听器（`api/cases/archive-listener.ts:39-56`）在单独提交里做同样设置，以免两个监听器规则不同 | 大小写不符的路径 200→404；调用方都是本仓库的常量路径 |
| T13-11 | `/admin/v1/*` 与 `/internal/v1/*` 下含空段（`//`）的路径在路由阶段返回 404，先于任何外部调用；只容忍一个末尾斜杠。v0 工单的 `/work-orders//` 不再同步旧部署（调用序列只剩会话校验或为空）。`isWorkflowPath`（`workflows.ts:23`）不再把空段路径当作工单路径。`/api/v1/*` 不改（§6.2） | 404 不变，去掉外部副作用 |
| PG15：同类码不统一 | §3 的分页改名 | — |
| PG15：`push_page` 静默纠正 | 与同一接口的 `failure_page` 一致：空串取 1；否则必须是 1 至 100000 的十进制整数，不符合返回 400 `invalid_pagination`「分页参数无效。」。v1 前端只发正整数页码，v0 兼容层按自身规则换算后发送（`legacy-product.ts:115`、`legacy-readonly.tsx:90`），不会超出范围 | GET，200→400 |
| PG15：游标接受 `1e3`、`0x10` | `library/history` 偏移游标只接受 `^\d{1,6}$`，空串或纯空白按 0 处理（保持现有「空等同首页」），超过 100000 返回 400 `invalid_pagination` | GET，200→400 |
| PG15：control `limit≤0` 改为 1 | control 的 `limit` 与其他列表一致：空串取 50；否则必须是 1 至 200 的十进制整数，`0`、负数、`1e2`、`2.0`、纯空白、`201` 都返回 400 `invalid_pagination`。依据：其余 limit 校验在超过上限时都返回 400（`values.ts:14`、`pagination.ts:13`、`dashboard.ts:275,290`）；唯一前端调用方发送的是表格页大小或 200（`xyuno-service-admin/src/features/module-page.tsx:72,89`、`command-dialog.tsx:195`） | GET，200→400 |
| PG15：offset 越界不返回 `total` | 不改：属于成功响应形状，不是错误码 | — |
| PG15：service-admin page 无上限 | 不改：属于 service-admin（§6.1） | — |

## 5. 分批实施

每批一个提交，只纳入该批相关文件。流程相同：
1. 先补在改前代码上失败的测试。
2. 改代码。
3. T13、T16、PG15 特征测试中被改的期望值逐条加注释「Q13/D3 用户 2026-12-28 授权」。
4. 跑 xinyuzhou-api 的 `bun run test`、`test:endpoints`、`test:envelope`、`tsc --noEmit`，对照 `TODO:146-150`（2026-12-28 全量回归）记录的基线失败名单。
5. 涉及管理端或 business-admin 转发时，再跑 xyuno-business-admin、xyuno-service-admin 的测试与 `bun run build`。
6. 提交前 grep 两个前端、`packages/admin-ui` 与 `xyuno-client` 中的旧 code，命中则在同一提交同步夹具或分支。

| 批 | 内容 | 主要测试 | 风险 / 回滚 |
| --- | --- | --- | --- |
| 1 | `details.allow` → `Allow` 头（入口、监听器、`sendAdmin` 读回、HEAD 405 的 code）；给现有 32 处 `method_not_allowed` 补允许方法 | 新增 `Allow` 头断言；T9 快照只在 405 用例上多出 `Allow` | 只加头，`git revert` 即可 |
| 2 | T13-4 | `route-characterization-modules.test.ts:187-194` 改期望 | 低 |
| 3 | T13-5（入口表 405） | 同上 `:322-349`；新增 405 与 `Allow` 用例 | 依赖批 1、4 的方法表；先合入批 4 的表，再接 405 |
| 4 | T16-2（写操作方法表） | `operations-admin-resources.integration.mjs` 改期望；`admin-operation-routes.test.ts` 补方法维度 | 有中途重试的风险（§4），回滚用 revert |
| 5 | T16-1、T16-4（读路径 404） | `operations-admin-catalog-dashboard`、`-billing`、`operations-admin-unmatched.test.ts` 改期望 | 低 |
| 6 | T16-5 | `admin-operation-routes.test.ts` | 低 |
| 7 | T16-3 | `operations-admin-resources.integration.mjs` | 低 |
| 8 | T13-9 adminListener | `route-characterization-admin-listener.test.ts:90-96,338-345` | 内部调用方若有大小写不符会得到 404；提交前 grep 全仓库对 `/internal/v1/` 的调用 |
| 9 | 案卷监听器大小写 | `route-characterization-case-listener` | 同上 |
| 10 | T13-11 空段 404 | `route-characterization-v0-creators.test.ts:85-87,123`；`route-characterization-router.test.ts` 补空段用例 | 低 |
| 11 | 分页码改名（§3 前 5 行）与 PG15 的三处严格化 | `pagination-boundaries.test.mjs:81,95-105,137,161,178-180` 改期望 | GET 返回 400，不涉及结果未知 |
| 12 | 幂等、版本、方法、权限、404、解析失败的同义码改名（§3 其余行，不含消息） | 各模块单测与 `tests/prompts.test.ts`；T9 快照 | 只改 code，revert 即可 |
| 13 | 通用辅助函数与分页的英文消息改中文 | 断言英文消息的测试（如 `pagination-boundaries.test.mjs:27`） | 只改文案 |
| 14 | 文档回写：`BACKEND_ARCHITECTURE_TODO.md` Q13 改为已处理并列出提交；`BUSINESS_ADMIN_REMAINING_PLAN_20261217.md` T13、T16 表标注修复；`BUSINESS_ADMIN_API_ENDPOINTS.md` 补错误码规范链接 | — | — |

批 11 至 13 改的码会写入 `product_usage_events`：
- 改名后，同一种失败在历史数据里是旧码，新数据里是新码。看板只按白名单展示，这些码都不在白名单内，所以展示不受影响。
- 数据迁移不做。回滚也不需要处理数据。

## 6. 不做的事与待确认

### 6.1 不做

- service-admin-server：
  - 不补 `code`，不改 501/404 形态（`TODO:182`、`API_INVENTORY.md:21`）。
  - service-connections 的大写码不改：子系统内部按 code 比较，幂等重放会返回原 code，前端也不读。
  - admin-auth 的方法不匹配返回 404（`api/admin-auth.ts:117`）不改。
  - page 无上限不改。
- 认证、依赖不可用、上游、限流、业务冲突这几类的专用码不改名。缺少 `Retry-After` 的 429 只记录。
- 不改默认条数、分页参数名、分页方式、成功响应形状；control 越界页不补 `total`。
- 不调整 §2.5 中标为「保留」的门槛顺序。
- §1.4 中标为「保留」的同码不同状态不改。
- WS 错误码、业务失败白名单码、落库的推理与任务失败码不改。
- 不做数据迁移，不重写历史用量事件。

### 6.2 待用户确认

1. **客户端 `/api/v1` 的方法与空段规则是否纳入。** 现状：voices、resources 等把方法不匹配作为 `unknown` 交给服务（`route-characterization-modules.test.ts:63-68,150-153`），`split('/').filter(Boolean)` 会吞掉空段。
   - 默认**不改**：这是 xyuno-client 与外部客户端的协议面，T13 也没有列入。
   - 若纳入：另加一批，404→405 与空段→404 都在「结果已知」范围内，但要对照 xyuno-client 的全部调用路径再执行。

## 7. 实施记录
实施日期 2026-12-29，用户 2026-12-28 授权（D3）。设计提交 `dc14a8aa`，实施 13 批加本文档回写。每批先补在改前代码上失败的测试，被改的特征测试期望注明「Q13/D3 用户 2026-12-28 授权」。
### 7.1 提交
| 批 | 提交 | 内容 |
| --- | --- | --- |
| 1 | `6ff2fc5f` | 405 响应带 `Allow` 头 |
| 2 | `26a67afc` | T13-4 能力写先判方法再查 Idempotency-Key |
| 3 | `b1889090` | T13-5 运营入口表对读路径与专用分支的错误方法返回 405 |
| 4 | `cd3abefe` | T16-2 运营写操作按路径限定方法 |
| 5 | `ab8536b7` | T16-1、T16-4 运营列表读取多余路径段返回 404 |
| 6 | `8be60546` | T16-5 工单写操作第三段只认 `messages`、`ensure-review`、`decision` |
| 7 | `2fb22eeb` | T16-3 下架原因先判空再校验长度 |
| 8 | `12548f1f` | T13-9 adminListener 区分大小写，model-prices 去掉一个末尾斜杠 |
| 9 | `639c877d` | T13-9 案卷监听器区分大小写 |
| 10 | `960b5244` | T13-11 管理路径含空段（`//`）返回 404 |
| 11 | `bf32669d` | 分页错误码统一与 PG15 三处严格化 |
| 12 | `cd925fcf` | 幂等、版本、方法、权限、不存在、解析失败的同义码统一 |
| 13 | `6a539360` | 通用校验与分页的英文消息改中文 |
| 14 | 本文档回写提交 | `BACKEND_ARCHITECTURE_TODO.md`、`BUSINESS_ADMIN_REMAINING_PLAN_20261217.md`、`BUSINESS_ADMIN_API_ENDPOINTS.md`、本文、`CAPACITY_REMEDIATION_DEPLOYMENT_20261222.md` |
### 7.2 与设计的偏离
- **T13-11 范围缩小。** 只处理 Business 管理端运营路径表（含 `//` 返回 404，先于本地读取与对 Client 的转发）、adminListener 的内部路径映射、v0 工单（`isWorkflowPath` 与 `/work-orders//` 按原始路径判断）。control、technical 角色已有的 `/admin/v1//providers/`、`/admin/v1//capabilities` 等冗余斜杠别名保留，因为 `entries.test.ts` 与 `route-characterization-modules.test.ts` 锁定了它们，service-admin 前端按 base 加 path 拼接，不产生空段。
- **`/accounts/{id}/credit-grants` 没有操作号时保持 404。** 该路径由 router 先行处理，批 3 的 405 只用于带操作号的回执路径。
- **案卷与审核监听器（`internalListenerErrors`）的解析失败仍是 `invalid_request`。** 批 12 只改 adminListener 的 `invalid_json`、`request_too_large`；设计 §3 只列了 adminListener，另两个监听器未列入，未改。
- **moderation-listener 的大小写规则未动。** 批 9 只改案卷监听器，与 adminListener 对齐；moderation-listener 不在设计范围。
- **`details.revision` 只给模型价格补。** 防护策略与备案设置在冲突点取不到当前版本，不补。模型价格的 409 `revision_conflict` 经 adminListener 发 `X-Current-Revision`。
- **提示词新增三个自拟 code**（设计 §3 只写「按含义改」）：`prompt_archived`（方案已归档）、`prompt_draft_invalid`（草稿无法发布，原 `unprocessable`）、`prompt_renderer_unsupported`（渲染器不支持历史版本）。草稿版本冲突用 `revision_conflict`，发布幂等冲突用 `idempotency_conflict`。
- **音色流路径使用 `invalid_id`。** `/voices/jobs/{id}/stream` 校验的是任务编号，不是请求标识，消息为「音色任务编号无效。」，不随 `idempotency_required` 改名。
- **单处英文消息未改。** `accounts/service.ts`（`Invalid fact status`、preferences）、`works/service.ts`（`Invalid visibility`）等只在一处出现的英文消息不在批 13 内。
- **429 缺 `Retry-After` 只记录，未补。**
- **§6.2 客户端 `/api/v1` 的方法与空段规则未改**，按设计默认值处理，等待用户另行确认。
### 7.3 对外可见的行为变化（部署清单）
本轮没有数据迁移，没有新增配置项。回滚用 `git revert` 对应批次即可；改名后写入 `product_usage_events.error_code` 的新码与历史旧码并存，看板只按白名单展示，不受影响。以下变化都不会把状态码移入或移出 {408, 409, 429, ≥500}。
#### 状态码变化
| 变化 | 接口与条件 | 批 |
| --- | --- | --- |
| 400→405 | `/admin/v1/capabilities`（只接受 GET、POST）与 `/admin/v1/capabilities/{id}`（只接受 PATCH）收到其他方法，不带 Idempotency-Key 时原为 400 `idempotency_key_required` | 2 |
| 400→405 | `/admin/v1/product/accounts/*` 错误方法，原为 400 `invalid_method` | 4 |
| 200→405 | 运营写路径收到方法表之外的方法，原先与允许的方法等价：`PATCH /cdk`、`PATCH /prices`、`PATCH /invite-policy`、`POST /catalog/{id}`、`POST /activities/{id}`，以及 `/invite-policy/records`、`/dashboard/push-weights`、`/dashboard/settings`、`/publications/{id}/takedown`、`/earnings/{id}/settle`、`/tickets/{id}/messages`、`/tickets/{id}/ensure-review`、`/accounts/batch-suspend`、`/accounts/{id}` 上方法表之外的方法。决定类路径（`reviews`、`creators`、`participations`、`withdrawals`、`tickets` 的 `decision`，`reports` 的 `resolve`）仍接受 POST、PATCH。405 在入口表返回，不进业务层，不写幂等记录 | 4 |
| 404→405 | 运营读路径（如 `/catalog`、`/overview`、`/tickets/{id}`）上的非 GET 方法，包括 HEAD、OPTIONS、PUT、DELETE | 3 |
| 404→405 | GET 落在只写路径，如 `/cdk/{id}/revoke`、`/dashboard/push-weights` | 3 |
| 404→405 | 专用分支的错误方法：CDK 读写路径、`/invite-policy/records`、`/security-audit-links`、带操作号的 `/accounts/{id}/credit-grants/{operation}` 回执、账号保留名（`create`、`export`）的 DELETE | 3、4 |
| 200→404 | 运营列表读取带多余路径段：`/catalog/{x}`、`/activities/{x}`、`/prices/{x}`、`/overview/{x}`、`/billing/{x}`（`/billing/request` 除外）、`/dashboard/{x}`（`/dashboard/settings` 除外）、`/invite-policy/{x}`（`/invite-policy/records` 除外）及更深路径，原回落为列表，现为 404 `not_found`「运营接口不存在。」 | 5 |
| 200→404 | adminListener 与案卷监听器路由大小写不符（通信探针、案卷展示、案卷事件、护栏策略、ingest 等），原先应答；部分走凭据映射后为 401。案卷事件的「案卷事件尚未确认。」只用于小写路由。调用方核对：全仓库 `/internal/v1/` 调用均为小写常量 | 8、9 |
| 200→404 | adminListener `/internal/v1/model-prices/` 去掉一个末尾斜杠后模型名为空，原把空名交给读取方；带一个末尾斜杠的 `/internal/v1/model-prices/{model}/` 现在按去斜杠后的名称读取 | 8 |
| 200/404→404 | 含 `//` 的 Business 管理端运营路径与 adminListener 内部路径，原转发后由 Client 返回 404/200，或 503 `case_archive_required`，现在本地 404 `not_found`「运营接口不存在。」；`/work-orders//` 不再先同步旧部署，返回 404「旧工单入口不存在。」 | 10 |
| 200→400 | `GET /admin/v1/tasks`、`/actions` 的 `limit`：`0`、负数、`1e2`、`2.0`、纯空白、超过 200 原为取 1、取 200 或按数值解析，现为 400 `invalid_pagination`；空串仍取 50 | 11 |
| 200→400 | 看板 `push_page`：`0`、`-1`、`abc`、`1.5`、超过 100000 原为取 1 或截为 100000，现为 400 `invalid_pagination`；空串仍取 1 | 11 |
| 200→400 | `GET /api/v1/library/history` 偏移游标：`1e3`、`0x10` 等不再按数值通过，只接受 1 至 6 位十进制数字且不超过 100000；空串或纯空白仍是首页 | 11 |
| 400 内部 code 变化 | 纯空白下架原因原为 `invalid_field`，现为 `reason_required`「请填写下架原因。」 | 7 |
#### code 改名
均为同一状态下的改名，除标注外状态不变。
| 旧 code | 新 code | 位置 | 批 |
| --- | --- | --- | --- |
| `invalid_page`（公告管理与客户端列表、风险复核列表） | `invalid_pagination` | 400 | 11 |
| `invalid_offset`（`/admin/v1/tasks`、`actions`） | `invalid_pagination` | 400 | 11 |
| `invalid_cursor`（邀请码列表、运营工单事件 `after_seq`、社交 after/before 同时出现） | `invalid_pagination` | 400；已读位置、会话事件游标、WS 的 `invalid_cursor` 不变 | 11 |
| `invalid_amount`（`library/history` 游标） | `invalid_pagination` | 400 | 11 |
| 提示词 page/page_size 的 `invalid` | `invalid_pagination` | 400 | 11 |
| `idempotency_required`（邀请码写、`/api/v1/voices` 写） | `idempotency_key_required` | 400 | 12 |
| `/voices/jobs/{id}/stream` 的任务编号校验 | `invalid_id` | 400 | 12 |
| `IDEMPOTENCY_CONFLICT`（提示词调用方、发布、发送） | `idempotency_conflict` | 409 | 12 |
| `REVISION_CONFLICT`（提示词调用方、发布、发送） | `revision_conflict` | 409 | 12 |
| `guardrail_revision_conflict`、`filing_revision_conflict`、`model_price_revision_conflict` | `revision_conflict` | 409 | 12 |
| `invalid_revision`（积分申请、安全审计运维、风险复核） | `revision_required` | 400 | 12 |
| `invalid_method`（账号写入业务层、看板设置、下架） | `method_not_allowed` | 账号业务层 400→405；HTTP 路径已在入口表返回 405 | 12 |
| `forbidden`（运营入口、群名称与成员管理、提示词） | `permission_denied` | 403 | 12 |
| `invalid_view`、`invalid_message`、`invalid_messages`（404 那处） | `not_found` | 404；`invalid_messages` 的 400 保留 | 12 |
| adminListener 请求体解析失败 `invalid_request` | `invalid_json`（400）、`request_too_large`（413，消息「请求内容超过大小限制。」） | 400/413 | 12 |
| 提示词 kind 码 `invalid` | `invalid_request`（请求体不是对象或字段不符）、`invalid_field`（值无效）、`idempotency_key_required`（操作 ID 格式） | 400 | 12 |
| 提示词 kind 码 `conflict` | `revision_conflict`（草稿版本）、`idempotency_conflict`（发布幂等）、`prompt_archived`（方案已归档）、`prompt_renderer_unsupported`（渲染器不支持历史版本） | 409 | 12 |
| 提示词 kind 码 `unprocessable` | `prompt_draft_invalid` | 422 | 12 |
| `request_failed`（HEAD 经 business-admin 转发后收到上游 405） | `method_not_allowed` | 405 | 1 |
#### 响应头与信封
- **`Allow`**：所有 405（公开入口、adminListener、案卷监听器、business-admin 转发后）都带 `Allow` 响应头，值为该路径接受的方法；不写入响应正文，四种信封的形状不变。
- **`X-Current-Revision`**：模型价格的 409 `revision_conflict` 带当前版本（business-admin 角色与 adminListener 用此头，`{error:{...}}` 信封用 `details.revision`）。防护策略与备案设置不带。
- **信封快照（T9）变化**：批 12 只有 adminListener 的三个解析失败探针（malformed-json 与超限）的 code、消息和 `Content-Length`；批 13 只有 `unknown_field` 两个探针的消息和 `Content-Length`；`prompts-list` golden 只有错误项变化。成功响应与其他失败例不变。
- **消息中文化（批 13）**：`fields`、`text`、`revision`、分页、`415`（「请求内容类型须为 application/json。」）、`invalid_json`（「请求内容不是有效的 JSON。」）的英文消息改为中文完整句；code 与状态不变。前端不按英文消息匹配（grep 确认）。
#### 部署注意
1. 前端与 xyuno-client 不读被改名的 code，没有先后顺序要求；business-admin 测试夹具中 4 处 mock 的 `forbidden` 已同步为 `permission_denied`。
2. 运维脚本、告警与日志检索若按旧 code（上表左列）、旧状态码或英文消息过滤，部署前改为新值。
3. 若有外部调用方以大小写不符的路径访问 `/internal/v1/*`，部署后会得到 404。仓库内调用均为小写常量。
4. 部署瞬间用 PATCH 重试同一 Idempotency-Key 的运营写请求会收到 405，拿不到已存结果；v1 前端不发 PATCH 到这些路径，评估为可忽略。
5. 回滚：`git revert` 对应批次，不涉及数据。批 12 回滚后，新旧 code 在 `product_usage_events.error_code` 中并存的情况不需要处理。
