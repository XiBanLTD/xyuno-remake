# 管理 v0 剩余功能与下一批接入

2026-11-30 方向更新：[v0 复用 remake 功能与本地启动](V0_REMAKE_SHARED_FEATURES_20261130.md)。后续以共享 remake 页面和业务能力、在 v0 API / 数据层兼容旧 xyuno 为目标；下文有限适配及“该版本不支持”属于历史阶段，不作为永久功能上限。已有权限、权威数据、幂等与未知结果语义继续保留。

日期：2026-11-27。当前增量：用户已授权将创作者审核真实接入 remake 工单及旧端 attempt／receipt 最小契约，核心闭环已通过本地真实 HTTP 与当前浏览器验收。实际复用、其他需求复用评估、最终测试与本地限制见[创作者工单验收记录](ADMIN_V0_CREATOR_WORK_ORDER_ACCEPTANCE_20261127.md)。未部署。

同日举报增量：举报已接入共享工单引擎、队列／详情和流程配置，v0 仅开放旧 none/hide/suspend，使用独立旧执行器及 revision／receipt 契约；真实旧契约 21 项、HTTP／DB 24 项与前端定向 28 项通过。用户当前 5175 浏览器的领取、举报成立、hide 和回执读回核心闭环已通过，详细验证及未覆盖项见[举报工单验收记录](ADMIN_V0_REPORT_WORK_ORDER_ACCEPTANCE_20261127.md)。下文举报“只读”“resolve 未接”是此前盘点；P1-A 的举报部分已按独立 v0 工单路径实施，未开放浏览器直调旧 resolve，也未将旧举报送入 v1。P1-A 的下架、stats 和资源适配仍未完成。

同日客服增量：已补 v0／v1 共享会话 UI、普通文字回复、5 秒可见页轮询及精确路径适配，关联审核单保留独立入口。前端定向 75 项、时间收尾会话 8 项、两版真实管理 HTTP／业务事务及当前浏览器核心闭环通过，详见[客服会话验收记录](ADMIN_SUPPORT_CONVERSATION_ACCEPTANCE_20261127.md)。P1-B 已完成该范围；不含客服附件上传或 WebSocket，用户 HTTP 网关链尚未覆盖。

同日实时客服追加：管理端已增加独立 WebSocket 变更通知，v0／v1 各走原目标，消息写入仍走 HTTP。持久事件、tenant／权限撤销、游标重连与 30 秒断线同步见[实时客服验收记录](ADMIN_SUPPORT_REALTIME_ACCEPTANCE_20261127.md)，其中分别记录测试、真实连接及浏览器覆盖。上段“不含 WebSocket”保留为首次会话交付边界；客服上传、用户 HTTP 网关、云存储与旧管理关闭接口仍未因此补齐。

下文保留授权前盘点及批次建议，作为历史基线。P0-B 已改为工单接入，不再按直接 `creators/:id/decision` 表单路径实施；“creator 未接”“待确认”“旧仓只读”以及客服 GET 405／`assetStorage:null` 均须结合对应增量记录阅读，后者是此前联调入口状态。其他模块未因此新增写接入，邀请码依赖仍未解决。

本文的 v0 指 Business Admin 的旧 xyuno 管理目标：浏览器 `/business-targets/v0/product/*` 映射旧 `/admin/v1/product/*`。它不是旧 `/admin/v0`，也不是尚未实现的用户 `/api/v0/*`；用户兼容任务继续见 [独立路由清单](API_V0_ROUTE_INVENTORY.md)。

## 2026-11-29 本地客服 P0 增量

当前没有线上环境。本轮原旧前端 SDK 经实际 18084 用户 HTTP 完成附件上传、提问、客服回复与用户读回；用户／管理 WS、同租户不同用户及跨租户隔离、撤权、过期签名等 7 组场景通过。v0／v1 既有会话 HTTP 回归各 10 组及经 5175 的管理 WS 回归通过。请求／响应、证据路径、可重跑命令与配置回退见[本地 P0 验收](ADMIN_SUPPORT_LOCAL_P0_ACCEPTANCE_20261129.md)。

用户身份上游仅是显式进程内 fetch 契约替身，没有真实 19998 网关监听；原 IdentityService、HTTP 路由和业务事务真实执行。下文用户 HTTP 未覆的历史表述应结合此增量阅读，真实用户认证、旧用户浏览器 UI、云 OSS 与客服附件上传仍未覆盖。本轮无新浏览器验收、不部署，旧仓源码未改。v0 继续通过 remake 本地独立入口、隔离数据和共享 UI 复用原业务，不将其称为不依赖旧目录的完整发行物；其它 v0 模块的剩余工作不变。

## 1 当前完成范围与证据口径

- **已接入**：对应读取或限定写已有适配；不代表所有字段、预览、筛选及浏览器场景全验。
- **只读／部分读取**：有旧查询适配，写操作未放行。
- **缺详情**：区分“旧详情存在但未接”与“旧端没有独立详情”，不能用列表行弹窗冒充详情请求。
- **本地链路受阻**：前端已定义请求，但当前本地 harness／依赖不能支持完整调用。
- **未接入**：无可执行动作，或仅占位。

旧 ProductAdmin 的 17 个运营入口之外，当前 v0 另列“已发布作品”，共 18 个导航定义；导航数不能作为已完成业务数。[当前模块与 DTO](../xyuno-business-admin/src/live/v0/legacy-product.ts)、[页面分支](../xyuno-business-admin/src/live/v0/legacy-readonly.tsx)、[精确请求白名单](../xyuno-business-admin/src/live/v0/legacy-routes.ts)是本表的实现依据。

下表路径均省略旧 upstream 前缀 `/admin/v1/product/`。`POST†` 表示旧通用分发同时接受 `POST` 和 `PATCH`，表中采用 POST 描述动作；后续前端只放行实际采用且已验收的方法，不据此开放双方法通配。

| 模块 | 旧 API 与当前接入 | 剩余工作／真实边界 |
| --- | --- | --- |
| 概览 | `GET overview` 已接 | 按角色能力读取；不补 v1 工单指标 |
| 数据看板 | `GET dashboard` 已接六视图和六档时间范围、push 分页 | `POST† dashboard/push-weights` 未接；带租户参数的旧查询可能写审计，不把 GET 一概归为无副作用 |
| 账号 | `GET accounts`、`GET accounts/:id` 与 before 历史已接；`PATCH accounts/:id` 已接一次补录、启停 | `GET accounts/export`、`POST accounts/batch-suspend` 未接；没有通用新建、删除或任意资料编辑能力 |
| 作品审核 | `GET reviews`、`GET reviews/:id`、`POST† reviews/:id/decision` 已接（前端仅放 POST） | 当前为字段详情及直接决定；图片、签名资源和富预览未完整适配，不宣称内容预览完整 |
| 已发布作品 | `GET publications`、`GET publications/:id` 只读已接 | `GET publications/:id/stats`、`POST publications/:id/takedown` 未接 |
| 创作者 | `GET creators`、`GET creators/:id` 只读已接 | `POST† creators/:id/decision` 未接；作为下一批最小闭环 |
| 举报 | `GET reports`、`GET reports/:id` 只读已接 | `POST† reports/:id/resolve` 未接；须保留旧处置对象与结论语义 |
| 客服工单 | 本轮已接列表、标已读详情、用户附件授权读取、普通文字回复及只读回执核实；5 秒可见页轮询。此前 GET 405 与本地空存储限制已修复 | 前端 75 项与两版真实管理 HTTP／业务事务通过，浏览器证据见本轮验收记录；用户 HTTP 网关、云存储、客服上传不在已验范围；无旧管理关闭接口 |
| 商品与会员 | `GET catalog` 列表已接；“查看”为列表行展示 | `POST† catalog`、`POST† catalog/:id` 未接；旧端没有独立详情处理，不能把宽路由命中的列表当详情 |
| 推广活动 | `GET activities` 列表已接；“查看”为列表行展示 | `POST† activities`、`POST† activities/:id` 未接；旧端同样没有独立详情处理 |
| 参与审核 | `GET participations`、`GET participations/:id` 只读已接 | `POST† participations/:id/decision` 未接 |
| 收益结算 | `GET earnings`、`GET earnings/:id` 只读已接 | `POST† earnings/:id/settle` 未接；需真实本地账务依赖与退款／结算并发验证 |
| 沙箱提现 | `GET withdrawals`、`GET withdrawals/:id` 只读已接 | `POST† withdrawals/:id/decision` 未接；批准不是真实打款，拒绝涉及退款 |
| 模型计价 | `GET prices` 超管只读已接，导航 ID 为 system-models | `POST† prices` 未接；不能借 UI 权限判断替代旧超管校验 |
| 账单 | `GET billing` 已接，必填 account_id、流水与执行记录双游标 | 保留旧金额单位与分页；没有据此新增充值或 v1 账务命令 |
| 邀请规则 | `GET invite-policy` 已接，可带 tenant_id | `POST† invite-policy` 未接；旧端没有 v1 的 records 管理 API |
| 内测邀请码 | `GET registration-invites` 有前端列表适配，当前本地 `emailAuth:null` 且控制面 fetch 仅放 bootstrap | `POST registration-invites`、`PATCH registration-invites/:id`、`DELETE registration-invites/:id` 未接；ID 为数字。须先打通注册 APP 与 `/api/access`，无独立 GET 详情 |
| 兑换码 | 当前占位，未接入 | `POST† cdk` 旧端已存在；无旧历史查询／通用 CRUD，不虚构兑换码管理列表 |

旧接口依据：[运营分发与实现](../../xyuno/services/xinyuzhou-api/backend/product/operations.mjs)、[账号](../../xyuno/services/xinyuzhou-api/backend/product/accounts.mjs)、[邀请码分发](../../xyuno/services/xinyuzhou-api/backend/auth/invitations.mjs)。其中 catalog／activities 的宽 readPaths 不代表真实详情：处理器仍返回列表。运行依赖依据：[本地启动与限制](../tools/business-v0-local/start.mjs)。

查询覆盖也有边界：当前 q 仅接 accounts／reviews／publications；status 仅接 accounts／reviews／publications／creators／reports／participations／earnings／withdrawals。其他旧筛选项要逐项对照，不把通用列表等同旧页面所有操作已迁移。详情过滤 URL／asset 等字段的现有显示策略避免泄露，但不能因此称预览资源已接。

## 2 不应列为“给旧 API 加按钮”的能力

以下能力没有本次盘点确认的旧等价管理接口：通用账号创建／删除、SK 与充值单管理、v1 `ensure-review`／案卷工单决策、管理端客服关闭接口、邀请规则 records、v1 dashboard settings／data-access settings。若确有业务需要，另立后端契约或迁移任务；不能调用 v1 来填补旧目标能力。

catalog／activities／registration-invites 缺独立详情与 CDK 缺历史读取属于旧 API 边界。列表 DTO 若已足以编辑，就以明确的列表快照初始化并保留旧并发契约；若业务需要额外字段，应先确认可获得的权威数据，不能伪造详情响应。

## 3 分批任务与验收

| 批次 | 范围、依赖与实施顺序 | 完成判据 |
| --- | --- | --- |
| **P0-A：明确可用能力** | 校正客服／邀请码“前端已适配但本地未通”的状态；记录真实权限与依赖；为本批动作核对前端和本地 harness 精确白名单 | 页面与直接 URL 对不可用能力给出明确状态，不显示假成功或回落演示；未实现动作仍拒绝；不为盘点放宽所有旧路由 |
| **P0-B：创作者审核，下一批首选** | 已有列表、详情和 pending 筛选；新增 v0 专属决策表单及精确 `POST creators/:id/decision` 适配，配套本地允许路径 | 超管及 tenant 内 dealer/admin 对 pending 批准／驳回并读回；用户 SK／无管理身份、review_tickets 受限口令及跨租户拒绝；已处理冲突；同键重放不重复副作用；unknown 核实和关闭／切换保护；v1 请求仍走原链 |
| **P1-A：作品治理** | 接下架与举报处置，补 publication stats 与动作所需资源；在 P0-B 的验证方式上逐动作扩展 | 下架携带原 revision，冲突刷新；举报按旧目标与处置选项执行；详情、状态、审计和副作用读回一致，不创建 v1 工单 |
| **P1-B：客服闭环** | 先区分队列 GET 与标已读详情，修正本地一刀切拒绝；配置可验证的本地附件依赖，再接消息回复 | 队列→详情已读→附件授权读取→回复→刷新；租户和受限运营范围正确；回复同键不重复；附件无凭据泄露；GET 已读副作用单独记录 |
| **P1-C：商品／活动与参与** | 商品与活动创建／编辑保留旧行锁和字段约束，旧接口无客户端 revision 比较；随后参与决定；不新造不存在的详情接口 | 创建／编辑后列表读回，不宣称具备 revision 冲突保护；有参与者时活动奖励不可改；参与 pending 决策与通知只发生一次；金额、状态和活动生命周期不转成 v1 DTO |
| **P1-D：邀请业务** | 注册 APP、EmailAuth、真实本地 `/api/access` 先可用，再做邀请码生成／修改／删除与邀请规则写 | tenant 与注册 APP 授权正反例；数字 ID、分页、失效及删除语义正确；规则不调用 records；生成结果未知不换键重发 |
| **P2-A：资金及计价** | 收益结算、沙箱提现、模型价格分别交付，先准备隔离账务数据与依赖 | 结算成熟期／退款竞争／重放、提现拒绝退回、计价超管权限与金额精度均验；不声称沙箱已真实打款 |
| **P2-B：批量与配置** | 账号导出、批量停用、推送权重、CDK 分开实施；不与 P0 小闭环捆绑 | 导出权限与上限；批量目标与实际结果；权重冲突与审计；CDK 返回及下载按旧能力处理、不伪造历史记录。各项保留原幂等和 unknown 规则 |

P0-B 是可独立交付的一项功能；P1/P2 是后续顺序建议，不代表本轮获准执行全部写接入。P0-A 中邀请码完整依赖可在 P1-D 完成，下一批只需明确其不可用状态，不能让无关依赖阻塞创作者闭环。

### 下一批创作者审核的具体任务单

以下为原直接审核路径，现待上述工单方案确认后再调整，不作为当前立即执行清单。

1. 从旧 `creators` 分支确认请求字段、pending 判定、角色／tenant 范围、锁和幂等回执，不从 v1 表单推导协议。
2. 在 `src/live/v0/` 增加专属动作，复用现有列表详情、`Field`、`ActionDialog` 与关闭守卫；只增加批准／驳回需要的字段，不扩成新工单流程。
3. 更新 `legacy-routes.ts` 的精确方法／路径，Vite 继续复用该判断；同步本地 harness 对应允许范围。拒绝其它动作、编码路径和非预期方法。
4. 成功刷新原目标；409 要求刷新后重新开始。网络结果未知保留原目标、原请求和幂等键，核实成功或确认失败前不允许换目标重试。
5. 在隔离本地旧后端验证上表正反例，再验证用户当前运行页面确实加载该源码；补一份本批记录，列实际通过、未覆盖与依赖。只完成此项时不称“旧写功能全部接通”。

## 4 必须保留的业务与共享边界

所有待接动作继续由旧服务执行角色与 tenant 校验；受限 `review_tickets` 不能因可访问审核和客服而自动获得创作者、举报或账号写权限。菜单隐藏不是服务端授权。表单只发送旧契约字段，不向无 revision 的动作强加通用 revision，也不删掉已有并发保护。

已接账号启停使用 expected_status 与锁，作品审核使用 pending 和相关出版物锁；其 unknown／409／权限保护已有验证，不是下一批重新开发项，新动作必须保留并定向验证。后续下架使用 revision。遇到旧动作只返回 revision、却不接收预期 revision 时，应如实记录并发边界，不宣称有 CAS。幂等同键同 payload 只属于原目标；超时不是失败证明，不更换键、不自动双写、不因 409 静默覆盖。资金／批量操作尤其要先定义可核实结果，再开放动作。

下列契约决定表单与验收，不能统一成一份 v1 表单：

| 动作 | 源码确认的约束 |
| --- | --- |
| 通用旧 product 写 | 同事务；actor 级 advisory 锁；`Idempotency-Key` 为 `[a-zA-Z0-9_.:-]{8,160}`；fingerprint 包含 method/path/body/tenant/role；不同内容重用键为 409，成功结果和审计留存。邀请码另走专属协议 |
| 创作者／参与 | `status: approved/rejected` 与 reason；所属对象行锁；仅 pending 可决定。创作者发事件，参与更新 review_status 并发事件 |
| 下架／举报 | 下架必填 revision 与 reason，publication → review 锁序，取消 pending 审核、删除引用、更新私有及下架状态。举报仅 open，可选 none/hide/suspend；hide 仅 publication/post/comment，suspend 保留账号注销保护和会话吊销 |
| 客服 | 非 closed 工单才可回复，text 最长 4000，写消息并置 answered；详情 GET 写 operator_read_at，不要求幂等键。附件校验所属工单、引用和 ready 状态，签名 300 秒；无旧管理附件上传／关闭写 API |
| 商品／活动 | 更新行锁，但无 revision 比较。商品 kind 创建后不可改，分成受受益人资格、租户与 share_bps 约束；credits 禁分成。活动已有参与者不能改奖励，结束时间晚于开始时间 |
| 邀请规则／邀请码 | 规则只接 tenant_id/bind_reward/conversation_reward/enabled，服务端自行加 revision，传客户端 revision 会被拒绝。邀请码需注册 APP 授权，POST count 为 1–100；PATCH state 为 active/paused，PATCH 与 DELETE 都须 revision；幂等键为 `[a-zA-Z0-9_-]{8,128}`，不沿用通用键字符集；deleted 不可恢复，used 不可改状态但可删除并保留审计 |
| 收益／提现 | 收益按 order → earning 锁序，与退款一致；需 pending、available_at 已到且订单 paid；credit operationId 为 earning:id，settled 可重放。提现仅 pending；批准存 completed，拒绝按 withdrawal-refund:id 退回；mode=sandbox，transferred_real_money=false |
| 计价／推送 | 计价仅超管，模型级锁及 revision 比较，付费必须单次上限。推送按 dealer/superadmin 或旧 product.push_weight.write 能力授权，1–200 作品、boost/revoke、原因、固定倍率／期限及 24 小时 boost 冷却；行锁和审计，无 revision 比较 |
| 批量停用／兑换码 | 批停 1–200 个账号、去重排序加锁、逐账号 savepoint，分别返回 succeeded/skipped。CDK amount 为正、max_uses ≤10000、可选未来到期时间，只在生成结果返回代码，mode=sandbox；没有历史查询或作废 API |

约束依据：[运营写分发／锁／幂等](../../xyuno/services/xinyuzhou-api/backend/product/operations.mjs)、[商品活动](../../xyuno/services/xinyuzhou-api/backend/product/commerce.mjs)、[推送](../../xyuno/services/xinyuzhou-api/backend/product/dashboard.mjs)、[计价](../../xyuno/services/xinyuzhou-api/backend/billing/service.mjs)、[邀请码](../../xyuno/services/xinyuzhou-api/backend/auth/invitations.mjs)。

版本专属路径、DTO、权限、表单和动作放 `xyuno-business-admin/src/live/v0/`，测试放 `src/tests/v0/`。共享 Shell、导航外观、表格、Field、Dialog／Drawer、关闭 guard、目标选择和 transport 继续复用；不要复制一套后台，也不要把旧业务分支塞回共享状态层。

不能直接照搬 v1 `pages.tsx` 的 LinkedWorkOrder／ensure-review；邀请码规则页的 records、默认用户 origin 的 WorkPreview、使用新附件路径的 TicketMessages，也都需要先做旧目标／DTO 专项适配。复用 UI 结构不等于复用 v1 业务流程。页面样板与视觉检查遵循 [管理端 UI 规范](ADMIN_UI_GUIDELINES.md)。

弹窗使用实际 payload 比较 dirty；遮罩、关闭、Esc、取消共享检查，未改／改回原值直接关闭；修改后提示“有未保存的修改，关闭后将放弃这些修改。”，按钮为“继续编辑”“放弃修改”。提交与 unknown 保持关闭和版本切换限制。每批验证重开、窄屏、浅深色、键盘、加载、禁用和失败输入保留。

## 5 验证基线与本轮交付界限

此前记录的真实旧 Python 限定认证 49/49、双版本真实 HTTP 认证隔离 32/32、Business Admin 300/300、Service Admin 57/57 是**上轮结果，本轮没有重跑**。见 [真实旧 Python 认证](ADMIN_V0_REAL_PYTHON_AUTH_ACCEPTANCE_20261127.md)及 [Dialog／v1 认证与隔离](ADMIN_V1_AUTH_DIALOG_ACCEPTANCE_20261127.md)。早期 table-columns 测试冲突、fixture 替换、Service 焦点失败和 v1 密码浏览器登录已由后续记录闭合，不再作为待开发任务重复安排。

仍不能据此宣称真实短信、全部业务／附件／外部依赖、所有浅深色与键盘场景或生产环境已验收。客服／邀请码的当前运行限制以本次源码盘点为准，已有全套测试通过不能替代其业务链路证明。

后续实现直接在 `/Users/markqin/xb-project/xyuno-remake` 操作，开工和交付时核对用户当前端口、进程 cwd 与源码目录。旧 `/Users/markqin/xb-project/xyuno` 保持对照只读；不另建副本、不部署、不迁移生产数据、不合并。此次文档整理没有修改页面、后端或任何 API 白名单。
