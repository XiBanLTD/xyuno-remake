# Business Admin v0 v1 登录与后端切换方案

2026-11-30 方向更新：[v0 复用 remake 功能与本地启动](V0_REMAKE_SHARED_FEATURES_20261130.md)。后续以共享 remake 页面和业务能力、在 v0 API / 数据层兼容旧 xyuno 为目标；下文有限适配及“该版本不支持”属于历史阶段，不作为永久功能上限。已有权限、权威数据、幂等与未知结果语义继续保留。

日期：2026-11-27。状态：管理 v0/v1 选择与旧业务只读适配已实现，关键本地只读链路已验收；账号一次补录／启停及作品审核已接入限定写，其他管理写操作和用户 API v0 未实现，未部署生产。

同日后续：创作者审核是否纳入现有工单已形成[待确认接入方案](ADMIN_V0_CREATOR_WORK_ORDER_PLAN.md)，推荐复用 remake 工单引擎并增加 v0 独立执行适配。本文“创作者直接决定／不生成新工单”保留为原路径与当前能力边界；新方案尚未实现，不能据此向 v0 开放现有 v1 执行链。

当前实现与验证边界见[只读接入验收记录](ADMIN_V0_READONLY_ACCEPTANCE_20261127.md)及[账号与作品审核写接入记录](ADMIN_V0_WRITES_ACCEPTANCE_20261127.md)。下文保留后续写入与完整切换要求，不能将设计条目全部视为本轮已实现。

同日剩余功能已按实际旧路由、当前 v0 适配与本地依赖重新盘点，见[剩余功能与下一批接入](ADMIN_V0_REMAINING_INTEGRATION_20261127.md)。下一批建议先完成创作者审核最小闭环；客服列表虽有前端适配，当前本地 harness 仍拒绝其 GET 分支，邀请码也缺 EmailAuth／注册 APP 与 access 链路，不能把它们写成完整可用。该盘点仅更新文档，未放行新写 API，也未重跑下述历史测试。

同日后续已停用本地控制面 fixture，完成[真实旧 Python 认证验收](ADMIN_V0_REAL_PYTHON_AUTH_ACCEPTANCE_20261127.md)：限定认证／权限矩阵 49/49、Business Admin 全套测试 298/298 通过。范围仅为隔离本地原认证处理器与旧业务链路，非完整控制面或生产验收。

再后续完成[Dialog 与 v1 真实认证、双版本隔离回归](ADMIN_V1_AUTH_DIALOG_ACCEPTANCE_20261127.md)：真实 HTTP 认证／隔离矩阵 32/32，Service Admin 全套 57/57、Business Admin 全套 300/300 通过；当前 5175 页面已验证真实 v1 密码登录、刷新恢复、退出及 v1 → v0 → v1 重新登录。未发送真实短信，不能将此表述为全部登录方式或完整浏览器矩阵均已验收。

当前代码按版本归属整理：旧协议业务适配与身份校验集中在 `xyuno-business-admin/src/live/compat/v0/`，对应测试位于 `src/tests/v0/`；v1 保留现有 `src/live/` 实现。共享 UI、关闭 guard、目标选择和 transport 继续共用。新增版本专属逻辑沿此边界放置，不再混入共享状态层；2026-12-01 目录整理后的入口见[业务端代码结构](../xyuno-business-admin/README.md#代码入口)；上述验收记录保留当时路径和执行结果。

Business Admin 登录页增加 `v0 · xyuno` 与 `v1 · remake` 选择。**v0 管理旧 xyuno 的实际业务，v1 保留当前 remake 管理链路**。选择必须同时决定认证、业务 API、能力范围和会话归属，不能只改变界面标签，也不能把新管理会话发送给旧控制面。

用户已明确选择 Business Admin 登录页。本方案优先完成管理端双目标；此前“旧用户前端登录、初始化、草稿”的用户 API v0 工作保留为另一条独立任务，不混入管理员登录。

## 1 两种 v0 的含义

| 名称 | 调用者和目的 | 目标 | 当前状态 |
| --- | --- | --- | --- |
| 管理模式 v0 | 新 Business Admin 管理旧 xyuno | 旧管理认证与旧运营 API，旧业务数据 | 只读及账号／作品审核限定写已接，其他写待接 |
| 管理模式 v1 | 新 Business Admin 管理 remake | 现有管理认证、Business Server 与 Client 内部协议，新业务数据 | 保留既有实现 |
| 用户 API v0 | 旧用户前端接入新 Client | `/api/v0/*` 兼容协议，复用新 Client 业务用例 | [路由盘点](API_V0_ROUTE_INVENTORY.md)已完成，入口未实现 |
| 新 Client API | 新用户调用方 | 现有 `/api/v1/*` 等公共契约 | 路径、默认返回及鉴权保持不变 |

管理模式 v0 不使用用户的 `/api/v0/me`、`auth/login` 或草稿接口，也不将 `/admin/v1/*` 包装成用户 API。管理端能操作旧库不代表用户 API v0 已完成；用户兼容接口完成也不代表管理端能直连旧后台。

原[接入方案](LEGACY_CLIENT_BUSINESS_ADMIN_INTEGRATION.md)的“两个用户入口共用新 Client 权威库”仍适用于用户 API 迁移目标。本方案增加的是迁移期间的管理双目标：v0 以旧业务后端为权威，v1 以新 Client 为业务权威、Business 库为管理副本。二者不自动同步，不复制写请求，不按名称匹配账号或作品。

## 2 目标拓扑与路由边界

```text
Business Admin 登录页
  ├─ v0 · xyuno
  │    ├─ 旧管理认证适配 → 旧控制面
  │    └─ 旧运营适配 → 旧 /admin/v1/* → 旧业务 PostgreSQL
  └─ v1 · remake
       ├─ 当前管理认证服务
       └─ 当前 Business Server → Business 库
                                → Client 内部管理协议 → Client 库

旧用户前端 → 用户 API v0 → 新 Client   （独立后续任务）
新 Client 调用方 → 当前公共 API        （保持原样）
```

首选保留 v1 当前同源代理路径，新增明确的 v0 管理代理命名空间。可采用 `/business-targets/v0/auth/*` 和 `/business-targets/v0/product/*`，这是拟定的前端代理约定，不是旧服务新增的业务 API。实施时按实际旧路由逐项映射；邀请码虽然由 EmailAuth 分支处理，旧路径仍为 `product/registration-invites`；逐条核对，不按处理模块猜路径。

后端 origin 由本地启动配置固定，不接受浏览器传入任意 URL。前端只选择 `v0` 或 `v1`，不能通过 query/header 自选内部服务或数据库。代理只开放盘点过的方法和路径；不透传 `/internal/v1/*`，也不借管理员权限调用用户 API。

每个目标需有稳定 `targetId`，包含配置的部署身份。`v0/v1` 是协议模式，不是唯一环境标识；同为 v0 的测试与生产仍是不同目标。本轮只注册已确认的本地隔离目标，未配置 v0 时显示“未配置”，保持 v1 可用，不猜测生产地址。

### 2.1 当前代码边界与实施接点

| 当前事实 | 接入要求 |
| --- | --- |
| `VITE_ADMIN_AUTH_MODE=legacy` 是构建期认证选择 | 不把它当运行时 v0/v1；新增 target context，v0 为 legacy Token，v1 保留现有目标的认证配置（默认 session，既有显式 legacy 兼容不强改） |
| `live/infra/api.ts` 使用 `/admin/v1`，认证使用 `/api/admin-auth`，管理员目录使用 `/api/admin-users` | 三个边界都必须 target-aware，不能只改运营 API |
| Vite 当前固定两个代理 target | 保留 v1，新增独立 v0 认证／运营映射；禁止浏览器自选 origin |
| 旧 `product/session` 支持受限运营能力 | v0 先以 session 准入；普通 Token 的 bootstrap、邀请码的 `/api/access` 仍由旧权威校验 |
| 新内容页已使用 `work-orders/ensure-review` | v0 使用独立旧决策动作，不能让新工单调用落入旧后端 |
| pending 写请求、401 事件和退出未确认标记目前关联 Token | 增加 target 归属，不能仅凭相同 Token 字符串处理另一环境的401或未完成操作 |

建议 target context 在一次登录生命周期内固定 `{targetId, version, authMode, authBase, productBase, capabilities}`。切换完成后创建新的会话代次；读取结果必须同时匹配 target 和代次才可写入状态。退出未确认标记、pending fingerprint、列表缓存、下载和演示状态也按目标分区；演示模式是独立开关，不等同 v0。

证据：[旧登录与入口](../../xyuno/webapp2/src/views/ProductAdmin.vue)、[旧管理鉴权](../../xyuno/services/xinyuzhou-api/backend/product/admin-auth.mjs)、[当前业务请求](../xyuno-business-admin/src/live/infra/api.ts)、[会话](../xyuno-business-admin/src/live/auth/session.tsx)、[认证状态](../xyuno-business-admin/src/live/auth/auth-store.ts)、[代理](../xyuno-business-admin/vite.config.ts)。

## 3 登录页与切换交互

### 3.1 登录前

登录卡右上角显示双选控件：`v0 · xyuno`、`v1 · remake`。复用现有共享按钮或分段选择组件，支持键盘、焦点、窄屏与浅深色；不新增无意义图标。

- 首次进入默认 v1，保持现有使用者的行为；可记住上次选择的目标 ID，但只存非敏感偏好，不存 Token、密码、验证码或用户数据。
- 当前目标名称在表单附近可见。选择 v0 后只展示旧环境确实支持的登录方式；不将 v1 的短信、密码重置或会话恢复入口照搬过去。
- 切换目标先取消当前能力查询，清空密码、Token、验证码、挑战 ID 与认证错误，再加载新目标能力。旧响应晚到时按请求所属 target 丢弃，不覆盖新表单。
- 登录请求发出后锁定目标；登录结果未知时先在原目标核实或明确结束该操作，不把同一凭据重试到另一目标。
- 认证成功后，继续读取该目标的准入及能力；v0 的 product/session 仅返回 role/access，普通 Token 需要完整身份信息时经已验证的 bootstrap 读取，受限 Token 只使用返回的能力范围且由旧服务执行 scope，不伪造 id/tenant；准入通过后才进入管理页面，不能以 Token 非空认定登录成功。

### 3.2 登录后

顶部持续显示当前目标标签。切换入口执行“退出当前目标并切换”，不做原地热换 base URL。

1. 有未保存业务修改时使用统一确认：“有未保存的修改，关闭后将放弃这些修改。”按钮为“继续编辑”“放弃修改”。只读、筛选及字段改回原值不提示。
2. 上传、提交和请求结果未确认时保持切换限制；不能利用版本切换绕过 unknown 保护。
3. 按当前目标的真实能力退出：v1 撤销当前会话；v0 首期为长期管理 Token，仅清理浏览器持有副本，不声称服务端 Token 已撤销。
4. 关闭当前目标 WS、流、轮询，取消可取消的读取，清除数据缓存、选中项、详情、导出对象 URL 和敏感表单，回到目标已选定的登录页。
5. 新目标必须重新认证。不得自动携带原目标 Token、角色或租户；不得因两个目标中用户名相同就复用身份。

刷新恢复仅针对当前目标。返回地址只允许本应用内部路径，并带目标归属；跨目标时落回首页或目标支持的默认页，不在新环境自动重放旧编辑操作。

## 4 认证与状态隔离

| 状态 | 隔离要求 |
| --- | --- |
| 内存 Bearer | 按 target 绑定；每次请求显式核对 target，不能用全局最后一次 Token |
| 恢复 Cookie | 保留 v1 当前契约；旧长期 Token 不新增持久化。若未来 v0 有 Cookie，必须独立名称和受控 Path，且分别校验 CSRF/Origin |
| 浏览器端口 | 不作为 Cookie 隔离边界；不同信任域使用不同主机。不能仅因 localhost 端口不同认定不会串会话 |
| 数据缓存 | 键至少包含 targetId、管理员身份、租户 scope、资源及查询参数；不以版本号代替身份 |
| 幂等与 revision | 一次操作只属于一个目标；重试原键只发原目标。不得把旧库 revision 发到新库 |
| unknown 记录 | 保留目标、请求 ID 与核实入口；切换后也不能在另一个目标查询同名 ID 并判成功 |
| 上传和作品链接 | 目标决定签名、对象权限及用户端 origin；不跨目标拼 URL，不携带管理凭据 |
| 日志 | 记录目标和请求关联信息，不记录 Token、密码、短信码或签名 URL |

v1 当前恢复机制使用 HttpOnly Cookie、`Path=/api/admin-auth` 与 `X-XYUNO-Business-Session`，详见[管理认证指南](ADMIN_AUTH_STARTUP.md)。新增 v0 代理不能扩大 v1 Cookie Path，也不能仅重写 URL 后忽略 Cookie 与 Origin 的真实浏览器行为。

## 5 v0 功能保真与菜单能力

同一套管理 UI 根据目标能力加载页面和动作。能力来自明确的适配契约及身份权限，不通过接口失败后猜测，也不自动回落另一个目标或演示数据。

| 模块 | v0 对接方向 | v1 行为 |
| --- | --- | --- |
| 登录、身份与概览 | 旧 product/session 准入及后端控制面鉴权、旧运营概览；不强制浏览器直接 bootstrap | 当前会话、运营准入和工作台保持不变 |
| 账号、邀请码、邀请规则 | 对接旧运营路径、分页及权限；管理员目录与客户目录区分 | 当前本地账号副本、同步与管理认证目录 |
| 作品、创作者、举报 | 保留旧列表、详情和原直接决策协议；适配专用动作 | 继续案卷、流程、工单、执行回执，不绕开审批意图 |
| 客服、商品、活动、参与 | 按旧方法、字段、状态、幂等与 revision 对接 | 保留新后端行为 |
| 收益、提现、计价、账单 | 保留金额精度、旧权限和沙箱边界 | 当前权限及账本语义保持 |
| 新工单流程、通信和其他 remake 独有模块 | 未找到旧等价能力时明确“该版本不支持”，不调用 v1 替代 | 按现有功能及权限显示 |
| 统计扩展 | 旧端有对应指标才显示；缺数据不显示伪零 | 保留已实现的双 Top 10 等指标 |

“尽可能对接”以旧端实际可用的功能为准。旧路由开关关闭的功能不因新页面存在自动开放。能力差异必须体现在菜单、直接 URL、按钮和服务端调用四处，不能只隐藏菜单。

旧审核与新案卷流程属于不同业务执行链，不能用一个模糊的 `approve()` 静默切换含义。适配器返回界面所需的明确状态与动作能力，写操作仍走目标原规则；迁移到 v1 是单独切换，不由登录版本开关搬迁案卷或回执。

### 5.1 旧 17 个入口逐项承接

以下接口是旧业务路径，v0 代理目标仍使用原 `/admin/v1/` 前缀。表内不等于全部请求已经通过联调；写动作与权限以旧服务为准。

| 旧入口 | 旧运营路径或动作 | 新管理界面的 v0 处理 |
| --- | --- | --- |
| 概览 | `product/overview` | 旧概览适配，不展示新工单趋势；受限运营无权时不作为首页 |
| 数据看板 | `product/dashboard`、`dashboard/push-weights` | 对齐旧六视图与时间口径，缺字段显示不支持，不填零 |
| 作品审核 | `product/reviews`、`:id/decision` | 保留旧快照与直接决定；不执行 ensure-review |
| 创作者 | `product/creators`、`:id/decision` | 旧申请及决定，不生成新工单 |
| 举报 | `product/reports`、`:id/resolve` | 保留成立／不成立和处置对象，不转新流程 |
| 客服工单 | `product/tickets`、`:id/messages` | 旧队列与回复，不误用审核工单动作 |
| 商品与会员 | `product/catalog` | 字段、上架状态及 revision 对照适配 |
| 推广活动 | `product/activities` | 保留旧活动字段和生命周期 |
| 参与审核 | `product/participations`、`:id/decision` | 旧参与材料与决定，保留幂等 |
| 收益结算 | `product/earnings`、`:id/settle` | 金额原精度、结算状态与回执 |
| 沙箱提现 | `product/withdrawals`、`:id/decision` | 始终标沙箱，不称真实付款 |
| 模型计价 | `product/prices` | 系统模型页仅开放旧计价能力，旧超管边界保留 |
| 账单查询 | `product/billing` | 旧账单、流水及详情字段，不拼新统计 |
| 邀请规则 | `product/invite-policy` | 保留规则字段、启停及旧权限 |
| 内测邀请码 | `product/registration-invites` | 保留 product 前缀；校验注册 APP 与 `/api/access` 权限 |
| 兑换码 | `product/cdk` | 旧生成及下载能力；无依据不加历史 CRUD |
| 内测账号管理 | `product/accounts` | 旧 cursor 分页、字段及操作；不默认支持新账号创建／删除／批量能力 |

旧账号字段包括 `display.name`、`product_status`、`online_ms`、`xiaohongshu_id` 等，与新 Business 本地摘要不是相同 DTO。v0 列表须显式映射；有 cursor 时保留前后游标，不能将新页码 UI 显示成可任意跳页。客户详情、历史和导出也各自按旧协议，缺字段不伪造。管理员账号页签、短信绑定和本人资料编辑首期不在 v0 开放，除非旧服务另有已验证支持。

上述旧入口来源：[ProductAdmin sections](../../xyuno/webapp2/src/views/ProductAdmin.vue)、[旧运营分派](../../xyuno/services/xinyuzhou-api/backend/product/operations.mjs)、[旧账号业务](../../xyuno/services/xinyuzhou-api/backend/product/accounts.mjs)。

## 6 首批管理接入与独立用户接入

### 6.1 首批管理接入

先形成旧 Token → `GET product/session` → 身份／能力准入 → 对应可访问首页 → 列表／详情的只读链。普通管理 Token 的身份核验由旧后端调用 `/api/bootstrap`；受限 `mk-ops` Token 可能只有 `review_tickets` 能力，必须直接进入其可用审核或客服页，不能用 overview 作为所有身份的登录门槛。再按模块接旧写操作，第一批写操作选可在隔离数据验证的账号状态或商品编辑，并同时验证幂等、revision、权限拒绝和未知结果核实。

首批建议路由映射如下。v0 新前端代理名是本方案约定；旧 upstream 路径不改，v1 保持目前客户端路径。

| 请求 | v0 前端代理 | 旧 upstream | 验收 |
| --- | --- | --- | --- |
| GET 登录准入 | `/business-targets/v0/product/session` | `/admin/v1/product/session` | Bearer 原样归属 v0；支持普通与受限运营身份，返回能力决定首页 |
| GET 概览 | `/business-targets/v0/product/overview` | `/admin/v1/product/overview` | 有权限才读取，失败不切到 v1 |
| GET 客户列表 | `/business-targets/v0/product/accounts` | `/admin/v1/product/accounts` | 保留旧 filters/cursor，响应按旧 DTO 显式转换 |
| GET 客户详情 | `/business-targets/v0/product/accounts/:id` | `/admin/v1/product/accounts/:id` | 身份与租户拒绝、详情字段、旧历史游标分别验证 |
| GET 内容列表／详情 | `/business-targets/v0/product/reviews[/:id]` | `/admin/v1/product/reviews[/:id]` | 普通身份及 review_tickets 范围各验；不调用新案卷 API |
| GET 邀请码列表 | `/business-targets/v0/product/registration-invites` | `/admin/v1/product/registration-invites` | 保留 product；注册 APP 归属通过旧权限链校验 |

`[/:id]` 仅表示两条白名单路由，不是运行时 URL。旧后端本身会调用控制面 bootstrap/access；前端不为完成登录额外模拟 root 权限。只有经确认的界面功能需要直接读取控制面时，才开放 `/business-targets/v0/auth/*` 对应精确路径，首批不通配暴露旧 `/api/*`。

首批必须完成：固定两组 origin、可追溯 targetId、登录方式能力、认证适配、运营适配、会话隔离、目标标签、退出切换和错误状态。v0 首期仅支持 Token；v1 保留现有密码、短信、Token 三种入口。旧 Token 不具备 v1 会话能力，界面如实保留该边界。

### 6.2 用户 API v0 独立任务

此前已补的草稿、目录和法律文本属于 Client 用户业务，见[业务补齐记录](BUSINESS_COMPLETION_20261126.md)。用户 API v0 的首批仍如下，但不进入管理登录开关的请求链：

| 方法与旧路径尾部 | 用户 v0 规划 | 新业务承接 |
| --- | --- | --- |
| GET `auth/capabilities` | `/api/v0/auth/capabilities` | 现有用户认证能力 |
| POST `auth/login`、`auth/exchange` | 对应 `/api/v0/auth/*` | 用户密码／SK 会话，非管理认证 |
| GET `auth/session`、POST `auth/logout` | 对应 `/api/v0/auth/*` | 用户恢复与吊销 |
| GET `/webapp2/app2-api/legal` | `/api/v0/legacy/legal` | 已补 `/api/v1/legal` |
| GET `me?view=directory` | `/api/v0/me?view=directory` | 已补目录投影 |
| GET `me/drafts?key=…` | `/api/v0/me/drafts?key=…` | 已补按键读取，保留重复 key |
| PATCH `me/preferences` | `/api/v0/me/preferences` | 已补 draft_changes 原子增删与 revision |
| GET `works/conversations/publications` | 对应目录查询 | 已补可选目录投影，默认新协议不变 |

完整方法、路由及特殊通道以[用户 API v0 清单](API_V0_ROUTE_INVENTORY.md)为准，不能由本表生成通配路由。

## 7 实施任务与本地验收

| 顺序 | 任务 | 验收门槛 |
| --- | --- | --- |
| M0 | 固定本地两目标及旧管理调用矩阵 | 认证／运营 origin、进程 cwd、数据库身份和可用能力核实；不猜地址，不复制生产凭据 |
| M1 | 目标上下文及登录选择 | 目标影响所有认证和业务请求；刷新偏好正确；旧响应不污染新目标 |
| M2 | v0 认证与准入适配 | 正确／错误 Token、权限不足、停用、超时和退出行为符合旧协议；v1 全部登录方式无回归 |
| M3 | v0 只读运营适配 | 概览、账号、作品列表详情的字段、分页、租户、加载和错误态逐项对照 |
| M4 | 双目标切换与隔离 | Cookie、Bearer、缓存、轮询、直接 URL、返回路径和多标签页无串数据；unknown 不跨目标重试 |
| M5 | v0 写操作逐模块 | 旧业务规则、权限、金额、幂等、revision和回执验证；不双写、不回落 |
| M6 | 本地浏览器验收与记录 | 用户实际运行目录/端口加载新代码，浅深色、窄屏、键盘、切换及失败分支通过；不以构建代替 |
| U0 | 用户 API v0 首批 | 与管理任务独立，按原路由清单完成旧用户登录、初始化和草稿联调 |

M0 至 M4 是首批必做，M5 按旧模块分批交付。每批记录支持与未支持的模块，不能把版本按钮可点击称为旧功能接入完成。

本地使用隔离旧环境或获明确授权的开发目标；开发过程不得把 v0 默认指向生产。旧仓保持只读，新适配代码放 remake 工作区。部署、生产数据迁移、双库追平和合并不在本轮执行范围。

## 8 状态与交付边界

管理 v0/v1 选择、目标隔离、Token 准入与旧业务只读适配已落在当前 Business Admin，复用既有 Shell、导航、共享表格和只读详情。早期本地 v0 使用旧 Node、隔离数据库及控制面 fixture，执行时事实保留于[只读验收记录](ADMIN_V0_READONLY_ACCEPTANCE_20261127.md)。当前 fixture 已由原位导入的旧 Python Console／Handler／Tenancy 替换，原认证、权限及生命周期限定矩阵已通过；完整控制面与生产环境仍未验收，具体范围见[真实 Python 认证验收](ADMIN_V0_REAL_PYTHON_AUTH_ACCEPTANCE_20261127.md)。

M5 已开始分批实施：账号一次补录／启停及作品审核仅按两条精确写白名单开放，旧状态锁、pending 检查和幂等语义保持，不虚造通用 revision。上述账号补录／启停及审核已在 5175 当前本地页面完成关键写入和结果读回，详见[写接入验收记录](ADMIN_V0_WRITES_ACCEPTANCE_20261127.md)。其余写操作未开放；用户 API v0 也未实现。后续按原任务门槛推进，不能把局部写接通称作全部旧业务接管。

下一批执行范围以[剩余功能任务单](ADMIN_V0_REMAINING_INTEGRATION_20261127.md)为准：先明确能力与本地依赖状态，再完成创作者旧直接决策；作品治理、客服、商品活动、邀请和资金等分批推进。历史只读表格中的“已接”表示适配存在，不保证当前本地依赖全部可用；新盘点明确了独立详情缺失、附件未接及旧端不存在的能力。
