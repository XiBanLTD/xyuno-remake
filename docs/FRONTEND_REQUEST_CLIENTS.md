# 前端请求客户端合并（BACKEND_ARCHITECTURE_TODO 前端第 3 步）

日期：2026-12-28。范围：`adminRequest`、`authRequest`、`accountsRequest`（均在 `xyuno-business-admin`）与 `AdminClient`（`packages/admin-ui`，被 business-admin 与 service-admin 共用）。目标是共用一条发送流程，历史差异保留为各自的显式配置，每个调用方行为逐项不变。

## 现状（合并前）差异表

行号取自合并前的 `92c0d872`。

| 维度 | adminRequest | authRequest | accountsRequest | AdminClient |
| --- | --- | --- | --- | --- |
| 位置 | `business-admin/src/live/infra/api.ts:45-127` | `business-admin/src/live/auth/admin-auth.ts:4-49` | `business-admin/src/live/domains/accounts/admin-accounts-api.ts:5-36` | `packages/admin-ui/src/communication/client.ts:22-43` |
| 调用方（不含测试） | 70 处 / 44 个文件 | 13 处 / 7 个文件 | 14 处 / 6 个文件 | `new` 7 处（business-admin 2、service-admin 5）；`.request`/`readList` 约 66 处 / 20 个文件 |
| 签名要点 | `(token, path, method, body, operationKey, target, signal)` | `(path, "GET"\|"POST", token?, body?, target)`，无 signal | `(token, path, body?, signal?, method)`，有 body 才是写 | `(path, body?, signal?, {method, idempotency, format, invalidateOnUnauthorized})`，基址与 token 在构造时给定 |
| 目标前置检查 | 目标 id 已变 → `stale_target`；未配置 → 503；v0 且不在白名单 → `legacy_unsupported`（`:56-58`） | 非 v1 或目标 id 已变 → `target_auth_unsupported`（`:6`） | 只检查当前目标非 v1 → `target_directory_unsupported`（`:9`） | 无 |
| 读取快照失效 | 非 GET：发起前与传输后各一次（`:54`、`:90`） | 不失效 | 有 body：发起前与传输后各一次（`:6`、`:26`） | 非 GET：发起前与传输后各一次（`:25`、`:28-29`） |
| 幂等键 | `operationKey`，否则按「目标、epoch、去空白 token、路径、方法、body」指纹复用；结果未知时保留，已知结果清除；JSON 解析失败不清除（`:60-65`、`:111`） | 无 | 无 | 仅调用方传入 `idempotency` |
| 请求头 | `Authorization: Bearer` + **去空白** token；`Content-Type` 始终带；`Idempotency-Key`（`:70-75`） | token 原样；有 body 才带 `Content-Type`；POST 登录/me/logout/改密 profile 带 `X-XYUNO-Business-Session`（`:7`、`:14-18`） | token 原样；有 body 才带 `Content-Type`（`:17`） | token 非空才带；Blob 为 `octet-stream`，其余 JSON；可选 `Idempotency-Key`（`:27`） |
| 请求体 | `undefined` 不发送，`null` 也序列化 | 假值不发送（`body ? … : undefined`） | `body && JSON.stringify` | `undefined` 不发送，Blob 原样 |
| credentials | v0 `omit`，其余 `same-origin`（`:79`） | `same-origin`（`:13`） | 不设 | 不设 |
| redirect | `error`（`:80`） | 不设 | 不设 | 不设 |
| 超时与信号 | GET 用目标读取信号（自带 30 秒），其余 30 秒；外部 signal 用 `AbortSignal.any` 合并（`:78`） | GET 目标读取信号，其余 30 秒；不接受外部 signal（`:21`） | 同 adminRequest（`:11`、`:20`） | **无超时**，外部 signal 原样传入（`:27`） |
| 网络错误 / 取消 | `network_error`，status 0；GET 结果已知，写结果未知；外部取消同样归为此类（`:84-90`） | status 0、code 空串；写结果未知（`:24`） | status 0、code 空串；写结果未知；**响应体读取失败也归此类，含 5xx 非 JSON**（`:22-25`） | GET 且 signal 已中止 → **原样重抛**底层错误；否则 GET 报「无法连接」、写结果未知（`:28`） |
| 目标 / 会话过期 | 响应后检查 epoch 与目标 id（`:92`）；解析后再查 epoch（`:125`）→ `stale_target` | 响应后与解析后各查 epoch（`:27`、`:47`） | 仅响应后查 epoch，先于 `!ok`（`:27`） | 无 |
| 401 处理 | 窗口存在即派发 `business-admin-unauthorized`，带原始 token、目标 id、epoch（`:93-94`）；在过期检查之后 | 仅 `token && path==="profile"` 才派发（`:28-29`） | 非 legacy 认证模式才派发（`:28-30`） | 调用 `unauthorized()` 回调，`invalidateOnUnauthorized:false` 时跳过（`:30`） |
| 响应体 | 先读 JSON，失败 → `invalid_response`（5xx 与其他文案不同，保留状态码，写结果未知）（`:96-106`） | `!ok` 先处理，仅 profile 读错误体；204 返回 `{}`；成功再读 JSON，失败保留状态码（`:30-46`） | 传输阶段读 JSON（`:22`） | `ok` 且 `format` 为 blob/audio/html 时直接取 Blob/文本；否则读 JSON，失败保留状态码（`:31-34`） |
| 错误信封 | `{code,message,data}` 取 code/message，否则 `error` 对象；`X-Current-Revision` 数字写入 `details.revision`；`Retry-After` | 按状态固定文案（401/403/429/其他）；profile 读 `error.message`；`Retry-After` | `error.message`/`error.code`，details 恒空；`Retry-After` | `error.message` 其次 `message` 其次「请求失败（状态）」，无 code |
| 结果未知（uncertain） | 写且（≥500，或 408/409/429）；409、429 不追加「待核实」提示（`:111-115`、`ApiError` 构造） | 写且（≥500 或 408） | 写且（≥500 或 408） | 写且 ≥500；已确认的「尚未迁移」503 除外；408/429 不算 |
| 成功信封 | 字符串 `code`、`message` 且有 `data` 才解包 | 字符串 `code` 且有 `data` 就解包 | 不解包 | 仅 `/control-api`：有 `code`、`data` 键，`code` 非 `ok`/`0` 时抛已知失败 |
| 重试 | 无自动重试；结果未知后重发沿用同一幂等键 | 无 | 无 | 无 |
| 错误类 | `infra/api.ts` 的 `ApiError(message,status,code,details,uncertain,retryAfter)` | 同左 | 同左 | `admin-ui` 的 `ApiError(message,status,uncertain)` |

## 合并后的结构

- 共享核心：`packages/admin-ui/src/request-core.ts`，导出路径 `@xinyuzhou/admin-ui/request`。
  - `sendRequest(plan)` 固定顺序：写请求失效读取快照 → `prepare`（前置检查、指纹、读取登记）→ 传输（`request()` 与可选的 `readInTransport` 同在一个 try）→ `finally` 释放读取登记并再次失效 → `current`（过期检查）→ 401 → `settle`。
  - 辅助：`requestDeadline`、`withCallerSignal`、`uncertainStatus(atLeast, also)`、`readJson`、`requestTimeoutMs`。
- 四个预设仍在原位置，导出名与签名不变，不需要改任何调用方：
  - `adminRequest`：`infra/api.ts`；新增共用的 `assertSameEpoch`、`announceUnauthorized`。
  - `authRequest`：`auth/admin-auth.ts`。
  - `accountsRequest`：`domains/accounts/admin-accounts-api.ts`。
  - `AdminClient.request`：`packages/admin-ui/src/communication/client.ts`。
- 每个预设的文件头注释逐项列出本客户端的差异配置，上表即这些配置的汇总。

## 未合并的部分

- 响应结算（`settle`）仍各客户端自带：四者读取响应体与判断 `ok` 的先后顺序不同（auth 先 `!ok` 后读体，admin 与 AdminClient 先读体，accounts 在传输阶段读体），强行统一会改变非 JSON 错误响应的状态码与文案。
- 两个 `ApiError` 类保持分离：构造参数与 `instanceof` 判断方不同。
- `scripts/live-api.integration.ts` 与 `communication.integration.mjs` 依赖真实数据库与浏览器；2026-12-28 已按工单流程与当前页面重写并实跑通过（`bun run test:live-api`、`bun run test:communication`），运行条件见 [后端架构待办](BACKEND_ARCHITECTURE_TODO.md) 与 `xyuno-business-admin/README.md`。

## 验证

- 特征测试：`xyuno-business-admin/src/tests/request-clients.characterization.test.ts`，101 例，覆盖成功、业务错误、4xx/5xx、401、超时、网络错误与结果未知、redirect、非 JSON、AbortSignal、epoch 过期、读取快照失效、请求体序列化失败、读取登记释放。
- 变异检查：改前代码 34 个变异，初次有 3 个未检出（解析期间 epoch 变化、认证与账号请求的超时时长），补测试后全部检出。迁移后在新代码上再做 56 个变异：读取登记释放与 `null` 请求体各有 1 个初次未检出，补测试后检出；另有 1 个等价变异（adminRequest 响应后的目标 id 检查，见疑似旧问题 9）。
- 每个迁移提交均跑 business-admin `bun run test`、`bun run build`（含 `tsc --noEmit`）；涉及 `AdminClient` 与共享核心的提交同时跑 service-admin 的 `bun run test`、`bun run build`。两个应用没有 lint 脚本。
- 最终结果：business-admin 164 个文件、1142 例通过；service-admin 21 个文件、97 例通过；两端构建通过。合并前基线为 163 个文件、1041 例与 21 个文件、97 例。

## 疑似旧问题（只记录，未修）

1. `accountsRequest` 把响应体非 JSON 的 5xx（如网关错误页）报告为 status 0，丢失 HTTP 状态码；`adminRequest` 与 `authRequest` 会保留。
2. `authRequest`、`accountsRequest` 的 `Authorization` 不去空白，`adminRequest` 去空白。
3. 401 派发条件不一致：`adminRequest` 一律派发，`authRequest` 仅 profile，`accountsRequest` 在 legacy 认证模式下不派发。
4. `adminRequest` 请求体无法序列化时，无 `operationKey` 抛出原始 `TypeError`（指纹计算在 try 之外），有 `operationKey` 则报 `network_error`；其余三个客户端都报各自的网络错误。
5. 结果未知的状态集合不一致：`adminRequest` 含 408/409/429，`authRequest` 与 `accountsRequest` 只含 408，`AdminClient` 都不含。
6. `AdminClient` 没有内置超时，挂起的请求永不结束；其余三者 30 秒。
7. 外部 signal 中止在 `adminRequest`、`accountsRequest` 被报告为网络错误，写请求因此被标为结果未知；`AdminClient` 对 GET 重抛原错误。
8. `authRequest`、`accountsRequest`、`AdminClient` 没有设置 `redirect:"error"`，`adminRequest` 设置。
9. `adminRequest` 响应后的目标 id 检查是冗余的（`selectAdminTarget` 必然递增 epoch）。
10. `adminRequest` 响应体非 JSON 时不清除幂等指纹，重试沿用同一键；未确认这是有意行为。
