# 服务间通信：检测步骤展示与 API 授权设计

日期：2026-11-26。性质：设计，待确认后实施，不含代码。涉及 `packages/admin-ui/src/communication/`（服务间通信页面）、`xyuno-backend/services/service-admin-server`（通信配置的保存与下发）、`xyuno-backend/services/communication-node/transport.mjs`（通信节点转发）。

## 1. 检测步骤展示

### 1.1 现状

“检测连通性”一次请求返回四层结果（`client-diagnostics.tsx`）：Ping、TCP 端口、TLS 连接、应用响应，页面用一张表展示。服务端按顺序执行四层，但结果一次性返回，页面拿不到实时进度。

### 1.2 改动

把表格换成与“接入配置”弹窗顶部相同的步骤条（复用 `OnboardingSteps` 的圆点、连线和流动动画，抽成通用的 `StepFlow` 组件），每一步下方显示一句说明和结果：

| 步骤 | 说明 | 失败时提示 |
|---|---|---|
| 1 Ping | 检查目标主机能否到达。部分网络禁止 ICMP，失败不影响后续步骤。 | 主机不可达或禁止 Ping |
| 2 TCP 端口 | 检查 Client 节点的数据端口是否开放。 | 端口未开放、被防火墙拦截或服务未启动 |
| 3 TLS 连接 | 用登记的证书和 TLS 名称建立加密连接，核对对端证书。 | 证书不匹配、TLS 名称错误或证书过期 |
| 4 应用响应 | 确认对端通信节点和应用凭据可用。 | 节点未部署、应用凭据错误或服务异常 |

动效规则：

- 请求进行中：第一步显示“检测中”，连线显示流动动画。
- 结果返回后：按顺序逐步揭示，每步约 300 ms，通过的步骤打勾、连线变绿并流向下一步；遇到失败的步骤停在该步并标红，之后的步骤显示“未执行”或服务端返回的实际状态。
- 尊重系统“减少动态效果”设置，此时直接显示最终结果，不播放动画。

需要说明：逐步揭示只是展示方式，不是真实的执行进度。若要显示真实进度，需要服务端改为逐层推送结果，本次不做。

## 2. API 授权

### 2.1 目标

运营在“服务间通信”的操作列点“授权”，在弹窗里勾选允许互相调用的 API。没有授权的 API 在通信节点被拒绝，无论请求来自 Admin（Business）还是 Client。

### 2.2 授权的粒度：按方向，而不是按单个 Client

同一个 Client 服务的多台服务器共享一个数据库、可以互相替代。Business 发往 Client 的请求在所有 Client 节点之间轮流转发（`transport.mjs` 第 131 行）。如果每台 Client 的授权不同，同一个请求会时而成功、时而被拒。

因此授权按“环境 + 方向”保存，每个方向一份 API 清单：

- **Admin → Client**：Business 可以调用 Client 的哪些 API。
- **Client → Admin**：Client 可以调用 Business 的哪些 API。

任一 Client 行的“授权”按钮打开的都是同一份设置，弹窗顶部说明“对本环境所有 Client 生效”。

### 2.3 API 目录

新建共享目录 `@xinyuzhou/contracts/service-apis`，通信节点、Service Admin 后端和前端都从这里读取，避免三处各写一份。每一项：

| 字段 | 含义 |
|---|---|
| `id` | 稳定编号，例如 `client.accounts.read`，保存授权时只存编号 |
| `direction` | `business-to-client` 或 `client-to-business` |
| `module` | 所属模块（弹窗里的分组），例如“账号”“作品审核”“计费”“数据接入” |
| `name` | 功能说明，例如“读取客户账号列表与详情” |
| `method`、`path` | 方法和路径模板，例如 `GET /internal/v1/business-admin/product/accounts/:id` |

初步分组：

- **Admin → Client**（约 70 个接口，来自 `/internal/v1/business-admin/*` 转发的管理接口，以及 `publication-reviews`、`case-display`、`credit-grant-orders`）：账号、作品审核与发布、创作者、举报、客服、商品与活动、财务、计费与模型、数据看板、数据统计、积分发放。
- **Client → Admin**：案卷事件、用户数据接收、同步设置读取、审核结果查询，以及第 23 项新增的指标和水位上报。

`/internal/v1/communication-check` 是联机测试用的探针，始终放行，不出现在授权清单里，否则一旦取消就无法再测试连通性。

### 2.4 弹窗交互

- 分两个标签页：“Admin → Client”和“Client → Admin”。
- 每个模块是一个可折叠分组。分组标题前有复选框，下面每行显示：复选框、功能说明、方法与 URL。
- 复选框三种状态：
  - 模块下全部勾选：☑；
  - 部分勾选：—（`indeterminate`，用 shadcn `Checkbox` 的 `checked="indeterminate"`）；
  - 都没勾选：空。
- 点模块复选框：全选或部分勾选时变为全不选，空时变为全选；子项随之变化。勾选或取消单个 API 时，模块状态自动更新。
- 顶部提供“全选”复选框（同样三态）、搜索框（按功能说明或 URL 过滤）、已授权数量。
- 关闭检查按工作区 Dialog 规范：有实际改动时关闭提示“有未保存的修改，关闭后将放弃这些修改。”，按钮“继续编辑”“放弃修改”；改回初始状态不提示；保存中禁止关闭。
- 取消某个正在使用的 API 前，保存时二次确认：“取消授权后，该 API 的请求会被立即拒绝，可能影响相关页面”。
- 只有超级管理员可以修改；其他人只读查看。

### 2.5 保存与下发

- 保存在 Service Admin 库：每个方向一份授权集合，带 `revision` 做并发保护（409 冲突后重新读取），保存操作沿用现有通信操作的请求编号与幂等机制，写入执行记录。
- 下发：授权集合并入现有的连接配置快照。节点本来就会每 2 秒拉取控制命令并应用配置版本，授权变化等同一次配置变更，走现有的“部分生效／已启用”状态追踪。

### 2.6 节点拦截

通信节点的 `route()` 现在用硬编码白名单判断路径是否放行。改为：

1. 路径不在 API 目录里：404，与现在一样。
2. 在目录里，但所属方向的授权集合没有包含它：403 `api_not_authorized`，响应说明“该 API 未在服务间通信中授权”，并记入节点日志（只记 API 编号，不记请求内容）。
3. 已授权：转发。

两个方向在各自的发送端节点检查；接收端节点再检查一次，防止发送端节点版本落后。

**失败时默认拒绝**：节点拿不到有效的授权快照时，除联机探针外一律拒绝，不回退为全部放行。

### 2.7 不破坏现有功能

- 上线迁移时，现有连接的授权集合初始化为“当前硬编码白名单放行的全部 API”，上线后行为不变，之后由运营收紧。
- 新增的 API（例如第 23 项的指标上报）进入目录后默认不授权，需要运营在弹窗里勾选。是否改为“新 API 默认授权”需要你决定，见第 3 节。
- 本地开发脚本是两端直连、不经过节点，所以本地开发时授权不生效。如果需要本地也能验证，要为直连模式加一层相同的检查。

### 2.8 测试

- 目录与节点白名单一致性：目录里每个 API 都能被节点识别，现有白名单的每条路径都在目录里。
- 节点：未授权 403、已授权转发、未知路径 404、快照缺失时默认拒绝、探针始终放行、两端节点都检查。
- 前端：三态复选框（模块、全选）、搜索、关闭检查、保存冲突、结果未知时核实原请求。
- 整链路：取消一个 API 后，Business 页面调用该 API 收到明确的拒绝提示，重新授权后恢复。

## 3. 已确认的决定（2026-11-26）与实现说明

| 事项 | 决定 |
|---|---|
| 授权粒度 | 按“环境 + 方向”统一设置，对本环境所有 Client 生效；任一 Client 行的“授权”打开的是同一份设置 |
| 新增 API | 进入目录后默认不授权；从未授权过的方向保持现有行为（放行全部已登记 API），首次保存后才按清单拦截 |
| 生效方式 | 保存后自动测试并启用（弹窗内显示 保存授权 → 测试节点 → 启用 → 已生效）；任一步失败则授权保持“已保存、待生效”，并提示原因，可在“接入配置 → 测试与启用”中继续 |
| 本地直连 | 接收端使用 `XYUNO_DIRECT_API_AUTHORIZATION`，Service Admin 使用 `XYUNO_LOCAL_DIRECT_AUTHORIZATION_SYNC` 自动同步同一文件，见第 3.3 节 |
| 检测步骤 | 结果返回后逐步揭示，不做真实进度推送 |

### 3.1 实现位置

| 层 | 位置 |
|---|---|
| API 目录（编号、模块、功能说明、方法、路径） | `xyuno-backend/packages/xinyuzhou-service-rules/src/service-apis.ts`（2026-12-28 由 `xinyuzhou-api/src/shared/` 迁入 `@xinyuzhou/service-rules`；2026-11-30 核对为 Admin → Client 73 项，Client → Admin 6 项，完整清单见第 4 节） |
| 保存与读取 | Service Admin：迁移 `009-service-connection-authorizations.sql`，`GET /api/service-connections/authorization`、`POST /api/service-connections/authorization/{direction}`，仅超级管理员，`revision` 防并发覆盖 |
| 下发 | 测试 Client 配置时，把目录中每个 API 及是否允许写入连接配置的 `api_authorization`；配置校验要求规则与目录完全一致 |
| 拦截 | `communication-node`：调用端节点与接收端节点各检查一次，未授权返回 403 `api_not_authorized`；联机探针始终放行；授权格式非法时配置不会被加载 |
| 界面 | `packages/admin-ui/src/communication/authorization.tsx`，Client 列表操作列“授权”；Business 与 Service 两个管理端共用 |

### 3.2 判定规则

节点收到的规则列出目录里的每个 API 及 `allowed`。判定取**最具体**的匹配规则（字面路径段多者优先），所以只授权 `/accounts/:id` 不会放行 `/accounts/export`；不在目录里的路径一律拒绝；`HEAD` 按 `GET` 判定；查询串不参与匹配。

### 3.3 本地直连授权自动同步

本机通过文件把 Service Admin 保存的授权同步给接收端。两端均需配置同一个绝对 JSON 文件路径。

| 进程 | 环境变量 | 作用 |
| --- | --- | --- |
| Service Admin | `XYUNO_LOCAL_DIRECT_AUTHORIZATION_SYNC` | 从本环境的授权数据库读取当前选择并原子更新文件 |
| Client Server，或接收 Client 请求的 Business Server | `XYUNO_DIRECT_API_AUTHORIZATION` | 在内部请求入口读取文件并执行对应方向的放行规则 |

Service Admin 的本地同步开关要求管理监听地址为 loopback，并已配置 `serviceConnections`。服务启动、读取授权和保存授权后都会同步文件。数据库提交成功后才写入文件，写入过程中使用独立临时文件并原子替换，保存和同步共用数据库锁。文件保存已配置方向的 `allowed` 和 `revision`，示例采用同一环境的两个方向。

```json
{ "client-to-business": { "allowed": ["c2b.case.events", "c2b.ingest.settings"], "revision": 2 },
  "business-to-client": { "allowed": ["b2c.announcements.list"], "revision": 3 } }
```

- 接收端未设置 `XYUNO_DIRECT_API_AUTHORIZATION` 时，沿用原有直连行为。
- 数据库尚未配置的方向在文件中省略，该方向沿用默认行为。
- 接收端遇到文件不可读或编号无效时拒绝请求，联机探针始终应答。
- 接收端在后续请求中检测文件变化并自动重新读取，Client Server 可保持运行。
- 保存已提交到数据库但文件同步失败时，保存接口返回 `503 DIRECT_AUTHORIZATION_SYNC_FAILED`，数据库中的选择保留。
- 读取授权会再次尝试同步。同步失败时，GET 仍返回数据库中的当前选择，并标记 `local_direct_sync_status: "failed"`；同步成功时标记 `"synced"`。可重新读取授权恢复同步并核实状态，Service Admin 重启也会从数据库恢复文件。

Business Admin 打开「系统配置 → 服务间通信 → 授权」时，会从服务端得知当前启用了本地同步。按钮显示「保存并同步到本机直连」，保存后重新读取授权，核对清单及 `synced` 状态，再提示「本机直连授权快照已同步」。配置了同一文件的接收服务在后续请求中自动读取新规则。通信节点的配置状态独立记录，后续使用节点通信时按其测试、启用流程生效。

### 3.4 上线与使用

1. 在 Service Admin 库执行 `SERVICE_ADMIN_CONFIG=... bun run migrate:service-connections`（新增迁移 009，可重复执行）。
2. 节点升级到新版本后才能识别 `api_authorization`；旧节点遇到带该字段的配置会拒绝加载，所以先升级所有节点，再保存授权。
3. 授权界面里的“已授权 X / Y”按当前方向统计；模块和顶部“全选”的方框有三态：全部勾选为 ☑，部分勾选为 —，都没勾为空。
4. 取消某个正在使用的 API 会立即让相关请求返回 403，保存前请确认影响范围。

### 3.5 已知限制

- 目录中的 Admin → Client 路径是 Business 转发给 Client 的管理接口，其中个别接口由 Business 自己处理时不会经过节点，授权对它们没有影响。
- 目录与代码用自检测试保持一致：规则被节点接受、每项通过节点路径白名单、只授权自身、产品管理接口全部登记。新增接口时要同步更新目录，否则新接口在启用授权后会被拒绝。

## 4. 当前可配置 API 清单

核对日期为 2026-12-28。本节按实际授权目录列出 Admin → Client 的 87 个授权项，展开方法后为 110 个方法与路径组合。一个授权项可以同时包含多个方法，保存时以稳定编号为粒度。公告管理的九个操作各占一个授权项。源目录与节点转发入口分别见 [service-apis.ts](../xyuno-backend/packages/xinyuzhou-service-rules/src/service-apis.ts)和 [transport.mjs](../xyuno-backend/services/communication-node/transport.mjs)。

平台超级管理员可在 Business Admin 的「系统配置 → 服务间通信 → Client 行的授权 → Admin → Client」查看这些项。路径中的 `:id`、`:grant_id` 等为路径参数。`/internal/v1/business-admin/product` 前缀对应 Business 收到的 `/admin/v1/product` 管理请求，委托到 Client 时使用下表内部路径。实际执行还要通过原有管理员、租户、revision 和幂等校验。目录中的个别能力由 Business 本地处理时，调用不会经过 Client 通信授权。

| 模块 | 授权项数 | 方法与路径组合数 |
| --- | --- | --- |
| 账号管理 | 9 | 13 |
| 积分发放 | 4 | 5 |
| 数据看板与统计 | 9 | 10 |
| 计费与价格 | 3 | 5 |
| 作品审核与发布 | 14 | 14 |
| 举报与客服 | 10 | 10 |
| 商品与活动 | 11 | 18 |
| 收益与提现 | 6 | 6 |
| 邀请与注册 | 4 | 11 |
| 公告管理 | 9 | 9 |
| 安全审计 | 1 | 1 |
| 内容溯源 | 7 | 8 |
| 合计 | 87 | 110 |

### 4.1 账号管理

| 授权编号 | 方法 | 内部路径 | 用途 |
| --- | --- | --- | --- |
| `b2c.accounts.list` | GET | `/internal/v1/business-admin/product/accounts` | 读取客户账号列表 |
| `b2c.accounts.export` | GET | `/internal/v1/business-admin/product/accounts/export` | 导出客户账号 |
| `b2c.accounts.detail` | GET | `/internal/v1/business-admin/product/accounts/:id` | 读取客户账号详情 |
| `b2c.accounts.create` | POST | `/internal/v1/business-admin/product/accounts/create` | 创建客户账号 |
| `b2c.accounts.update` | PATCH / PUT / DELETE | `/internal/v1/business-admin/product/accounts/:id` | 修改资料或停用客户账号 |
| `b2c.accounts.batch-suspend` | POST | `/internal/v1/business-admin/product/accounts/batch-suspend` | 批量停用客户账号 |
| `b2c.accounts.sk` | GET / POST / DELETE | `/internal/v1/business-admin/product/accounts/:id/sk` | 查看与重置账号 SK |
| `b2c.accounts.statistics` | GET | `/internal/v1/business-admin/product/accounts/:id/data-statistics` | 读取账号数据统计 |
| `b2c.accounts.summary` | GET | `/internal/v1/business-admin/product/accounts/:id/summary` | 读取客户账号摘要（2026-12-28 新增） |

### 4.2 积分发放

| 授权编号 | 方法 | 内部路径 | 用途 |
| --- | --- | --- | --- |
| `b2c.credit.grants` | GET / POST | `/internal/v1/business-admin/product/accounts/:id/credit-grants` | 查询与发放账号积分 |
| `b2c.credit.grant-detail` | GET | `/internal/v1/business-admin/product/accounts/:id/credit-grants/:grant_id` | 读取积分发放详情 |
| `b2c.credit.execute` | POST | `/internal/v1/credit-grant-orders/execute` | 执行积分发放工单 |
| `b2c.credit.receipt` | POST | `/internal/v1/credit-grant-orders/receipt` | 核对积分发放回执 |

### 4.3 数据看板与统计

| 授权编号 | 方法 | 内部路径 | 用途 |
| --- | --- | --- | --- |
| `b2c.overview` | GET | `/internal/v1/business-admin/product/overview` | 读取运营概览 |
| `b2c.dashboard.read` | GET | `/internal/v1/business-admin/product/dashboard` | 读取数据看板 |
| `b2c.dashboard.settings` | GET / PATCH | `/internal/v1/business-admin/product/dashboard/settings` | 读取与修改看板更新间隔 |
| `b2c.dashboard.push-weights` | POST | `/internal/v1/business-admin/product/dashboard/push-weights` | 作品推流加精与撤销 |
| `b2c.statistics.overview` | GET | `/internal/v1/business-admin/product/data-statistics/overview` | 读取用户数据统计概览 |
| `b2c.statistics.users` | GET | `/internal/v1/business-admin/product/data-statistics/users` | 读取用户数据统计明细 |
| `b2c.statistics.trends` | GET | `/internal/v1/business-admin/product/data-statistics/trends` | 读取用户数据统计趋势 |
| `b2c.model-usage.list` | GET | `/internal/v1/business-admin/product/model-usage` | 读取模型用量明细 |
| `b2c.model-usage.summary` | GET | `/internal/v1/business-admin/product/model-usage/summary` | 读取模型用量汇总 |

### 4.4 计费与价格

| 授权编号 | 方法 | 内部路径 | 用途 |
| --- | --- | --- | --- |
| `b2c.billing.list` | GET | `/internal/v1/business-admin/product/billing` | 读取账单与钱包 |
| `b2c.billing.request` | GET | `/internal/v1/business-admin/product/billing/request` | 读取账单请求详情 |
| `b2c.prices` | GET / POST / PATCH | `/internal/v1/business-admin/product/prices` | 读取与配置模型价格 |
| `b2c.purpose-prices` | GET / POST | `/internal/v1/business-admin/product/purpose-prices` | 读取与发布用途价格（批 2 新增，需补授权） |
| `b2c.benefits` | GET / POST | `/internal/v1/business-admin/product/benefits` | 读取与发布权益策略（批 2 新增，需补授权） |

### 4.4a 支付（批 3 新增，需补授权）

| id | 方法 | 路径 | 说明 |
| --- | --- | --- | --- |
| `b2c.payment-offers` | GET / POST | `/internal/v1/business-admin/product/payment-offers` | 读取与发布支付商品（电量包、月卡） |
| `b2c.payment-reviews.conclusion` | POST | `/internal/v1/business-admin/product/payment-reviews/:id/conclusion` | 记录支付核对结论（只记录，不退款、不扣回、不改订单） |

部署时需要在 Service Admin「服务间通信 → 授权」里为 Admin → Client 方向补勾这两项，否则「支付商品」页的读写与「支付核对」工单的决定会被节点拒绝。

### 4.4b 徽章（批 4 新增，需补授权）
| id | 方法 | 路径 | 说明 |
| --- | --- | --- | --- |
| `b2c.badges` | GET / POST | `/internal/v1/business-admin/product/badges` | 读取徽章、创建、编辑、删除、发放与收回 |
部署时需要在 Service Admin「服务间通信 → 授权」里为 Admin → Client 方向补勾此项，否则「徽章」页的读写会被节点拒绝。另需为管理徽章的运营身份授予 `product.badge.manage`（超级管理员默认拥有），与积分发放权限的授予方式相同。
### 4.4c 系统通知（批 4 新增，需补授权）
| id | 方法 | 路径 | 说明 |
| --- | --- | --- | --- |
| `b2c.notices` | GET / POST | `/internal/v1/business-admin/product/notices` | 读取发送页（受众、会员档位、历史）、发送系统通知；带奖励的通知只登记批次并进工单 |
| `b2c.notice-batches.decision` | POST | `/internal/v1/business-admin/product/notice-batches/:id/decision` | 工单批准或驳回带奖励的通知批次（批准才写入收件人通知） |
部署时需要在 Service Admin「服务间通信 → 授权」里为 Admin → Client 方向补勾这两项，否则「系统通知」页与「通知发奖」工单的决定会被节点拒绝。另需为发送通知的运营身份授予 `product.notice.send`（超级管理员默认拥有）；工单流程需在「通知发奖」来源下发布后才会进入审批。
### 4.4d 创作者分成（批 5 新增，需补授权）
| id | 方法 | 路径 | 说明 |
| --- | --- | --- | --- |
| `b2c.creator-revenue` | GET / POST | `/internal/v1/business-admin/product/creator-revenue` | 读取日结、规则与批次；发布分成规则（超级管理员）；提交补结与冲正申请（进工单） |
| `b2c.creator-adjustments.decision` | POST | `/internal/v1/business-admin/product/creator-adjustments/:id/decision` | 工单批准或驳回补结与冲正申请（批准才结算该日并写入差额） |
部署时需要在 Service Admin「服务间通信 → 授权」里为 Admin → Client 方向补勾这两项，否则「创作者分成」页的读写与「创作者结算」工单的决定会被节点拒绝。工单流程需在「创作者结算」来源下发布后才会进入审批。另需为提交补结与冲正申请的运营身份授予 `product.creator.settle`（超级管理员默认拥有）。
### 4.4e 提示词用途绑定（批 6 新增，需补授权）
| id | 方法 | 路径 | 说明 |
| --- | --- | --- | --- |
| `b2c.prompt-bindings` | GET / POST | `/internal/v1/business-admin/product/prompt-bindings` | 读取用途绑定与最近变更；把用途（角色、记忆、灵芯精简、Agent、客服模板）绑定到已发布提示词版本的文本，或解绑 |
部署时需要在 Service Admin「服务间通信 → 授权」里为 Admin → Client 方向补勾这一项，否则「提示词方案」页的用途绑定会被节点拒绝。绑定需 `product.prompt.manage`（超级管理员默认拥有）；平台级绑定仅超级管理员。
### 4.4f 输入风控提示（批 6 新增，需补授权）
| id | 方法 | 路径 | 说明 |
| --- | --- | --- | --- |
| `b2c.guardrail-label-prompts` | GET / POST | `/internal/v1/business-admin/product/guardrail-label-prompts` | 读取输入风控提示（通用提示、各标签的提示与处理开关）；保存新的一版（带 `revision`，旧版本不改动） |
部署时需要在 Service Admin「服务间通信 → 授权」里为 Admin → Client 方向补勾这一项，否则「安全审计 → 接入设置」里的输入风控提示会被节点拒绝。只有超级管理员可以读写。
### 4.4g 提示词测试（批 6 新增，需补授权）
| id | 方法 | 路径 | 说明 |
| --- | --- | --- | --- |
| `b2c.prompt-tests` | GET / POST | `/internal/v1/business-admin/product/prompt-tests` | GET 按任务号读取测试状态与回复；POST 的 `action` 为 `prepare`（解析测试用角色卡，不保存）或 `send`（带 `Idempotency-Key`，登记一次测试，由 Client 的测试账号执行） |
部署时需要在 Service Admin「服务间通信 → 授权」里为 Admin → Client 方向补勾这一项，否则「提示词方案」里的测试会被节点拒绝。测试需 `product.prompt.manage`（超级管理员、租户代理商默认可用）。Client 需配置 `PROMPT_TEST_SK_FILE`（测试账号 SK 所在文件），未配置时 `send` 返回 503 `prompt_test_account_unconfigured`。
### 4.5 作品审核与发布

| 授权编号 | 方法 | 内部路径 | 用途 |
| --- | --- | --- | --- |
| `b2c.reviews.list` | GET | `/internal/v1/business-admin/product/reviews` | 读取作品审核列表 |
| `b2c.reviews.detail` | GET | `/internal/v1/business-admin/product/reviews/:id` | 读取作品审核详情 |
| `b2c.reviews.decision` | POST | `/internal/v1/business-admin/product/reviews/:id/decision` | 提交作品审核决定 |
| `b2c.publications.list` | GET | `/internal/v1/business-admin/product/publications` | 读取已发布作品列表 |
| `b2c.publications.detail` | GET | `/internal/v1/business-admin/product/publications/:id` | 读取已发布作品详情 |
| `b2c.publications.stats` | GET | `/internal/v1/business-admin/product/publications/:id/stats` | 读取已发布作品统计 |
| `b2c.publications.takedown` | POST | `/internal/v1/business-admin/product/publications/:id/takedown` | 下架已发布作品 |
| `b2c.creators.list` | GET | `/internal/v1/business-admin/product/creators` | 读取创作者申请列表 |
| `b2c.creators.detail` | GET | `/internal/v1/business-admin/product/creators/:id` | 读取创作者申请详情 |
| `b2c.creators.decision` | POST | `/internal/v1/business-admin/product/creators/:id/decision` | 提交创作者申请决定 |
| `b2c.publication-reviews.list` | GET | `/internal/v1/publication-reviews` | 读取待审作品案卷 |
| `b2c.publication-reviews.detail` | GET | `/internal/v1/publication-reviews/:id` | 读取待审作品案卷详情 |
| `b2c.publication-reviews.decision` | POST | `/internal/v1/publication-reviews/:id/decision` | 推送作品审核决定 |
| `b2c.case-display` | POST | `/internal/v1/case-display` | 读取案卷展示数据 |

### 4.6 举报与客服

| 授权编号 | 方法 | 内部路径 | 用途 |
| --- | --- | --- | --- |
| `b2c.reports.list` | GET | `/internal/v1/business-admin/product/reports` | 读取举报列表 |
| `b2c.reports.detail` | GET | `/internal/v1/business-admin/product/reports/:id` | 读取举报详情 |
| `b2c.reports.resolve` | POST | `/internal/v1/business-admin/product/reports/:id/resolve` | 处理举报 |
| `b2c.tickets.list` | GET | `/internal/v1/business-admin/product/tickets` | 读取客服工单列表 |
| `b2c.tickets.detail` | GET | `/internal/v1/business-admin/product/tickets/:id` | 读取客服工单详情 |
| `b2c.tickets.messages` | POST | `/internal/v1/business-admin/product/tickets/:id/messages` | 回复客服工单 |
| `b2c.tickets.receipt` | GET | `/internal/v1/business-admin/product/tickets/:id/receipt` | 核实客服普通回复回执 |
| `b2c.tickets.asset` | GET | `/internal/v1/business-admin/product/tickets/:id/assets/:asset_id` | 读取客服工单附件 |
| `b2c.tickets.ensure-review` | POST | `/internal/v1/business-admin/product/tickets/:id/ensure-review` | 为客服工单建立审核工单 |
| `b2c.tickets.decision` | POST | `/internal/v1/business-admin/product/tickets/:id/decision` | 提交客服工单决定 |

### 4.7 商品与活动

| 授权编号 | 方法 | 内部路径 | 用途 |
| --- | --- | --- | --- |
| `b2c.catalog.list` | GET / POST | `/internal/v1/business-admin/product/catalog` | 读取与创建商品 |
| `b2c.catalog.detail` | GET / PATCH / DELETE | `/internal/v1/business-admin/product/catalog/:id` | 读取、修改与删除商品 |
| `b2c.cdk` | GET / POST | `/internal/v1/business-admin/product/cdk` | 读取与生成兑换码 |
| `b2c.cdk.export` | GET | `/internal/v1/business-admin/product/cdk/export` | 导出兑换码（2026-12-28 新增） |
| `b2c.cdk.claims` | GET | `/internal/v1/business-admin/product/cdk/:id/claims` | 读取兑换码领取记录（2026-12-28 新增） |
| `b2c.cdk.revoke` | POST | `/internal/v1/business-admin/product/cdk/:id/revoke` | 作废兑换码（2026-12-28 新增） |
| `b2c.activities.list` | GET / POST | `/internal/v1/business-admin/product/activities` | 读取与创建推广活动 |
| `b2c.activities.detail` | GET / PATCH / DELETE | `/internal/v1/business-admin/product/activities/:id` | 读取、修改与删除推广活动 |
| `b2c.participations.list` | GET | `/internal/v1/business-admin/product/participations` | 读取活动参与列表 |
| `b2c.participations.detail` | GET | `/internal/v1/business-admin/product/participations/:id` | 读取活动参与详情 |
| `b2c.participations.decision` | POST | `/internal/v1/business-admin/product/participations/:id/decision` | 提交活动参与审核 |

### 4.8 收益与提现

| 授权编号 | 方法 | 内部路径 | 用途 |
| --- | --- | --- | --- |
| `b2c.earnings.list` | GET | `/internal/v1/business-admin/product/earnings` | 读取收益列表 |
| `b2c.earnings.detail` | GET | `/internal/v1/business-admin/product/earnings/:id` | 读取收益详情 |
| `b2c.earnings.settle` | POST | `/internal/v1/business-admin/product/earnings/:id/settle` | 结算收益 |
| `b2c.withdrawals.list` | GET | `/internal/v1/business-admin/product/withdrawals` | 读取提现列表 |
| `b2c.withdrawals.detail` | GET | `/internal/v1/business-admin/product/withdrawals/:id` | 读取提现详情 |
| `b2c.withdrawals.decision` | POST | `/internal/v1/business-admin/product/withdrawals/:id/decision` | 提交提现审核 |

### 4.9 邀请与注册

| 授权编号 | 方法 | 内部路径 | 用途 |
| --- | --- | --- | --- |
| `b2c.invite-policy` | GET / POST / PATCH | `/internal/v1/business-admin/product/invite-policy` | 读取与配置邀请规则 |
| `b2c.invite-policy.records` | GET / POST / PATCH | `/internal/v1/business-admin/product/invite-policy/records` | 读取与配置租户邀请规则 |
| `b2c.registration-invites.list` | GET / POST | `/internal/v1/business-admin/product/registration-invites` | 读取与生成内测邀请码 |
| `b2c.registration-invites.detail` | GET / PATCH / DELETE | `/internal/v1/business-admin/product/registration-invites/:id` | 读取、修改与作废内测邀请码 |

### 4.10 公告管理

| 授权编号 | 方法 | 内部路径 | 用途 |
| --- | --- | --- | --- |
| `b2c.announcements.list` | GET | `/internal/v1/business-admin/product/announcements` | 读取公告列表 |
| `b2c.announcements.detail` | GET | `/internal/v1/business-admin/product/announcements/:id` | 读取公告详情 |
| `b2c.announcements.create` | POST | `/internal/v1/business-admin/product/announcements` | 创建公告 |
| `b2c.announcements.update` | PATCH | `/internal/v1/business-admin/product/announcements/:id` | 修改公告 |
| `b2c.announcements.delete` | DELETE | `/internal/v1/business-admin/product/announcements/:id` | 删除公告草稿 |
| `b2c.announcements.publish` | POST | `/internal/v1/business-admin/product/announcements/:id/publish` | 发布公告 |
| `b2c.announcements.offline` | POST | `/internal/v1/business-admin/product/announcements/:id/offline` | 下线公告 |
| `b2c.announcements.schedule` | POST | `/internal/v1/business-admin/product/announcements/:id/schedule` | 设置公告定时发布（2026-12-28 新增） |
| `b2c.announcements.unschedule` | POST | `/internal/v1/business-admin/product/announcements/:id/unschedule` | 取消公告定时发布（2026-12-28 新增） |

`GET /internal/v1/business-admin/product/announcements/summary` 由 Client 在公告详情路由内应答，已由 `b2c.announcements.detail` 授权覆盖。它不单列授权项，使已保存的授权行为保持不变；目录自检测试把它列为“由其他条目覆盖”的显式例外。
### 4.10.1 安全审计与内容溯源（2026-12-28 新增）
| 授权编号 | 方法 | 内部路径 | 用途 |
| --- | --- | --- | --- |
| `b2c.security-audit-links` | POST | `/internal/v1/business-admin/product/security-audit-links` | 核对安全审计请求的关联账号（系统调用） |
| `b2c.content-provenance.filing-settings` | GET / PUT | `/internal/v1/business-admin/product/content-provenance/filing-settings` | 读取与保存备案设置 |
| `b2c.content-provenance.settings` | GET | `/internal/v1/business-admin/product/content-provenance/settings` | 读取内容溯源设置 |
| `b2c.content-provenance.records` | GET | `/internal/v1/business-admin/product/content-provenance/records` | 读取内容溯源记录列表 |
| `b2c.content-provenance.record` | GET | `/internal/v1/business-admin/product/content-provenance/records/:id` | 读取内容溯源记录详情 |
| `b2c.content-provenance.artifact` | GET | `/internal/v1/business-admin/product/content-provenance/records/:id/artifact` | 下载溯源文件包 |
| `b2c.content-provenance.original` | GET | `/internal/v1/business-admin/product/content-provenance/records/:id/original` | 下载未标识文本原文 |
| `b2c.content-provenance.attachment` | GET | `/internal/v1/business-admin/product/content-provenance/records/:id/attachment` | 下载带标识成品附件 |

`security-audit-links` 由 Business 的安全审计同步以系统身份（`system:security-audit`）经 `forwardAdmin` 发往 Client，走的是 Admin → Client 方向的通信节点，因此在该方向授权。内容溯源中的 `inspect` 与 `verifications*` 由 Business 本地处理，不在目录中。

### 4.10.2 上线后需要补授权（2026-12-28）
这 14 个授权项（账号摘要 1、兑换码 3、公告定时 2、安全审计关联 1、内容溯源 7）此前不在目录里。已经保存过 Admin → Client 授权的部署，保存的选择不含这些编号，节点会继续对它们返回 403。新增编号不会扩大已保存的授权，这是预期行为。上线后运营需在 Business Admin「系统配置 → 服务间通信 → 授权 → Admin → Client」勾选需要的项，保存并重新下发配置：

- 使用安全审计同步的部署必须勾选 `b2c.security-audit-links`，否则 Business 取不到审计请求的关联账号，同步失败且不推进水位。
- 使用兑换码导出、领取记录、作废的部署勾选 `b2c.cdk.export`、`b2c.cdk.claims`、`b2c.cdk.revoke`。
- 使用定时发布公告的部署勾选 `b2c.announcements.schedule`、`b2c.announcements.unschedule`。
- 使用内容溯源页面的部署勾选 `b2c.content-provenance.*` 的 7 项；需要读取账号摘要时勾选 `b2c.accounts.summary`。
- 从未保存过授权的方向仍按原样放行全部已登记 API，不需要操作。

### 4.11 Client → Business 的六项授权

反向调用用于 Client 上报数据和读取同步、审核结果，配置入口的方向为「Client → Admin」。

| 授权编号 | 方法 | 内部路径 | 用途 |
| --- | --- | --- | --- |
| `c2b.case.events` | POST | `/internal/v1/case-events` | 上报案卷事件 |
| `c2b.case.results` | GET | `/internal/v1/case-results/:domain/:case_id` | 查询案卷审核结果 |
| `c2b.ingest.entities` | POST | `/internal/v1/ingest/entities` | 上报用户摘要与统计 |
| `c2b.ingest.settings` | GET | `/internal/v1/ingest/settings` | 读取同步设置 |
| `c2b.ingest.metrics` | POST | `/internal/v1/ingest/metrics` | 上报统计指标 |
| `c2b.ingest.checkpoints` | POST | `/internal/v1/ingest/checkpoints` | 上报送达水位 |

### 4.12 用户读取公告的入口

用户请求由 Client Server 从已认证账号取得租户范围，并返回当前有效的发布快照。公告保存、发布等管理操作使用前述 Admin → Client 授权。用户读取使用以下两个独立的用户 API。

| 方法 | 用户路径 | 用途 |
| --- | --- | --- |
| GET | `/api/v1/announcements` | 按当前用户租户分页读取有效公告列表 |
| GET | `/api/v1/announcements/:id` | 读取本租户有效公告详情 |

这两个用户 API 不出现在服务间通信授权目录中。Client Server 按用户登录状态、账号访问权限、租户、发布状态和截止时间校验请求。`/internal/v1/communication-check` 是始终应答的通信探针，也独立于上述可勾选清单。公告字段与分页规则见[业务后台对接说明](../xyuno-business-admin/README.md#公告管理与-client-server-对接)。
