# 管理 v0 创作者工单接入与复用验收

日期：2026-11-27。本记录对应用户授权的 creator 工单接入及旧端轮次／回执最小契约修改。创作者工单核心闭环已在本地真实旧业务链与用户当前浏览器验证完成；完成范围及未覆盖项如下。未部署、提交、push 或合并。

## 实际复用与新增边界

结论：**创作者审核可以真实复用 remake 工单，且本轮已实际完成该接入。**本轮接入复用已有业务服务、存储和页面，旧 xyuno 仍是申请状态和创作者资格的权威。

| 层次 | 本轮实际复用 | 为 v0 新增或适配 |
| --- | --- | --- |
| 案卷与流程 | `CaseService`、`WorkflowService`、`PgCaseStore`、`PgWorkflowStore`、`workflowAdmin`，保留流程版本、分配、revision、决定及执行核实机制 | [v0 runtime](../xyuno-backend/services/xinyuzhou-api/src/runtime/v0-creators.ts)将服务组装到独立数据库；[v0 creator 服务](../xyuno-backend/services/xinyuzhou-api/src/business/cases/v0-creators.ts)负责旧来源、轮次快照、同步与执行适配 |
| 队列及详情 | [WorkOrdersPage](../xyuno-business-admin/src/live/workflows/orders.tsx)及 Evidence、OrderChecklist、OrderAction | [v0 页面适配](../xyuno-business-admin/src/live/v0/workflows.tsx)绑定旧目标，创作者入口与工单入口限定 creator 来源 |
| 流程配置 | [WorkflowPage](../xyuno-business-admin/src/live/workflows/editor.tsx)的草稿、发布／停用和 ReviewerPicker | v0 人员来自旧 `product/reviewers`；不使用 v1 账号目录；流程仅开放 creator |
| 表单与请求 | 共享 Dialog、关闭守卫、命令与列表状态、目标 transport | v0 精确代理将工单请求送往 18188，旧业务及认证分别保持 18084／19190；结果未知保留原目标和原命令 |
| 旧业务执行 | 旧 creator 决定、原认证、事务、行锁、幂等和审计机制 | 增加稳定申请 attempt、本轮固定 attempt_submitted_at、原子 expectedAttempt 校验及关联 receipt；session 追加稳定 id／tenant_id，creator detail 追加 account_name，保持原字段兼容 |

这不是复用按钮后直接批准旧申请，也没有将旧业务执行改送 v1 Client。旧客服 tickets 与本次审核 work-orders 是两种业务入口。

## 隔离与同步范围

本地 v0 工单使用独立 `xyuno_v0_orders_*` 数据库和 18188 进程，复用数据库结构及服务代码，不共用 v1 案卷数据。`source_identity` 将数据库绑定到固定 targetId、旧业务 origin 和认证 origin；案卷 ID 包含来源、租户及旧对象 ID，轮次独立记录。浏览器不提供任意 upstream 地址。

同步是**请求触发**：工单请求前读取旧申请，写操作后再次同步；另有受控 `POST creators/sync`。没有后台持续事件消费或实时同步 worker。重复同步通过确定性事件 ID 幂等；当前列表读取依赖旧权威可用，不能把上次快照冒充最新状态。

权限以旧认证返回的稳定人员、角色和租户为准，候选人员也由旧目标验证。`review_tickets` 受限身份不因此获得 creator 审核能力。领取或分配不提升旧业务权限。核实／执行必须保留原审核身份；停用、撤权或换身份后不能用另一人员身份补做原决定。

旧申请驳回重提仍可复用申请 ID，但 attempt 改变；本轮提交时间由 `attempt_submitted_at` 固定，审核更新不改变它，重提更新为新的提交时间。旧工单不可审批新轮次。旧入口先处理的结果作为外部状态处理，不能仅凭 approved／rejected 就认定本工单执行成功。网络断开或结果未确认时保留待核实，按原键及内容查询关联 receipt；不换键重发，不以超时推断失败。

## 其他需求的复用评估

以下是源码盘点与实施建议，**本轮没有新增这些模块的写接入或完成对应业务验收**。

| 需求 | 可以复用 | 仍须专项实施／验证 |
| --- | --- | --- |
| 作品审核 | 现有 v0 直接决定及共享表单；已有接入不重复开发 | 图片、签名资源及富预览仍须旧目标适配；若日后改走工单，需独立迁移授权与契约 |
| 举报 | 工单引擎、证据展示、检查项及决定表单结构 | v1 含 `hide_suspend/reject_review`，旧 resolve 仅 `none/hide/suspend`；须旧 executor、轮次与权威回执，不能直接照搬选项 |
| 客服 | support 工单呈现、TicketMessages 布局及状态组件 | 旧客服是对话，详情 GET 会标已读；先处理本地 GET 405、`assetStorage:null`，再适配旧附件路径及授权，不自动转为审核工单 |
| 参与审核 | 创作者式检查项和批准／驳回 UI | 当前无 participation 工单 domain／executor；需旧活动与参与规则，不能伪装成 creator |
| 商品与活动 | ListPage、DataTable、配置表单与关闭守卫 | 旧端只有列表快照而无独立详情；保留旧字段约束、已有参与者后奖励不可改及无客户端 revision 比较的事实 |
| 邀请业务 | 生成结果表格、表单及关闭保护 | 旧数字 ID、revision、注册 APP 与 `/api/access` 依赖；不复用 v1 records 语义 |
| 收益、提现与账单 | 金额展示、列表、ActionDialog | 保留旧金额单位、成熟期、退款竞争与沙箱提现；不能复用 v1 `credit_grant` 执行，也不声称真实打款 |
| 其他配置及批量操作 | Shell、共享表格、Field、Dialog、目标 transport | 账号导出／批停、计价、推送和 CDK 仍按各自旧权限、幂等与结果核实契约逐项交付 |

组件复用证据来自 `src/live/workflows/{decision,evidence,checklist}.tsx`、`src/live/forms.ts`、`src/live/billing-display.tsx`、`src/live/invite-policy-page.tsx` 及 v0 专属目录。复用 UI 不等于旧业务链路已经接通。

## 验证与本地操作

已取得的本轮证据：

- Business Admin：`npm run build` 通过，包含 TypeScript 检查；完整 Vitest 53 文件、304 测试通过（14:39:18 起，32.47 秒）。随后只追加流程来源／旧 tenant_id 测试，`creator-workflows.test.tsx` 定向 4/4 及 `npm run typecheck` 再次通过；未声称重跑全套 305 项。该组覆盖 v0 批准丢响应后原键核实、驳回失败保留输入、切目标阻止重试、创建流程固定来源与显式旧租户。
- 旧 creator 契约：`node tools/business-v0-local/verify-creator-contract.mjs` 的脱敏结果位于 `.runtime/business-v0-local/creator-contract-verification.json`，最终记录 19 项通过。实际原位旧源码、已确认本地 v0 PG 内随机 schema，测试后删除该 schema；覆盖首次申请、相同材料重提轮次、跨租户／非运营拒绝、同键重放／异内容冲突、丢响应后 receipt、其他 actor 不可冒领、旧轮次不能审新轮次、旧直接决定兼容、审计与事件仅一次，以及历史提交时间回填、本轮提交时间固定和重提时间更新。旧仓根执行 `node tools/check-xinyuzhou-mirror.mjs`，112 项镜像检查通过。
- Vite 5175 的 PID 95089 及 cwd 已由前端实施者核对，并通过 HTTP 读取 `src/live/v0/workflows.tsx` 证明新适配文件已被当前服务加载；这不替代浏览器业务验收。

引擎真实 HTTP 集成 12 项通过，结果见 `.runtime/business-v0-local/creator-work-orders-verification.json`：真实旧申请导入、重复同步单工单、领取 revision、必要检查项阻止批准、旧权威批准／驳回、同 ID 同材料重提新工单、Business 结果丢失后回执恢复、外部直接处理使旧单 `superseded` 且 conclusion 为 null、账号更名不冲突、旧执行成功后实际丢弃 HTTP 响应保持 unknown 并核实完成、受限审核身份拒绝。使用本地合成账号及申请、独立 v0 Business 数据库；unknown 恢复后旧审计仍仅一条。5175 真实代理及安全补充验证 7 项通过，结果见 `.runtime/business-v0-local/creator-security-verification.json`：代理读取独立 runtime、同源同步写、跨源写拒绝、旧 dealer 仅见本租户、不可配置外租户流程、creator 直接写仍被代理拒绝、旧身份停用后下次请求生效。浏览器核心闭环已通过，见下文。既有历史测试不作为本轮新增实现的通过证据。


本地启动、PID 核对、停止及回退见[联调入口说明](../tools/business-v0-local/README.md)。`launch.py` 负责旧 18084／19190；`node tools/business-v0-local/work-orders.mjs` 单独启动 18188，日志为 `.runtime/business-v0-local/work-orders.log`。停止工单进程保留独立数据库及未知结果证据，不删除数据、不切到 v1 代审。


旧端实际修改限于 `/Users/markqin/xb-project/xyuno` 下两份镜像的 `backend/api.mjs`、`backend/product/operations.mjs`、`backend/product/schema.sql`，分别位于 `services/xinyuzhou-api/` 与 `webapp2/`，共 6 文件。`attempt` 默认 1，重提递增；`attempt_submitted_at` 对历史记录按 created_at 回填。receipt 使用 `GET` 查询参数 `request_id/expected_attempt/status/reason` 核实原 POST 的固定 payload 与原 actor／tenant／role fingerprint；`found:false` 只表示未取得证明，不表示可以安全换键重发。


v1 定向回归：现有 Workflow credit 与 PgCase store 2 项通过；`XYUNO_SPLIT_ENDPOINTS=1 bun test ./tests/split/case-command-recovery.test.mjs ./tests/split/case-archive.test.mjs` 4 项通过；后端 `npm run check` 通过。该回归曾因测试 fixture 的空 `peer.origin` 与已有 AccountDiscovery 不兼容失败，经授权仅修测试 fixture 为有效本地 URL，listener 启动后仍替换为实际地址；未以业务代码降级绕过检查。本轮不是后端全部测试或生产回归。


## 当前浏览器验收与交付界限

根 Agent 在用户当前 5175 页面选择 v0 Creators，确认展示的是共享工单页面。合成本地申请的两条工单均完成“领取 → 检查项 1/1 → 共享审核 Dialog → 提交 → 已完成”：

- 批准工单 `2e067696-c0be-4664-a178-d5816cb72bbc`，回执为已通过。
- 驳回工单 `10cd3319-c9b9-4ab0-90eb-74f47ff77723`，回执为已驳回。

两条回执的旧 creator ID、attempt 1、reviewer root 与原因均正确。页面与本地实际运行源码一致，未以构建结果替代浏览器操作。unknown 恢复由前述真实 HTTP 故障模拟覆盖，**没有宣称浏览器中也完成断线恢复验收**。

本轮完成 creator 工单接入与最小旧端契约，不代表全部 v0 模块、全部角色浏览器流程、浅深色／窄屏／键盘组合、所有 Dialog 关闭路径、生产环境或持续实时同步全量验收。其他需求的复用结论是“共享组件可复用、业务契约须逐项适配”；上表所列其他模块本轮未新增写操作。旧权威不可用、原审核身份失效和执行结果未知时，保留失败／待核实状态，不能用换目标或换人员重发绕过。


浏览器验收后补充两处文案：回执 `attempt/attempt_submitted_at` 显示为“申请轮次／本轮提交时间”，工单的“v1”改为“流程版本 1”，避免与管理目标版本混淆。此后 `typecheck` 通过，workflows 与 creator 组件定向 2 文件、16/16 测试通过（14:57:14）；未再次执行全量 build，构建证据仍是前述结果。

最终读回确认：浏览器重新登录后打开上述已完成驳回工单，当前 5175 页面已加载“申请轮次”“本轮提交时间”“流程版本 1”新文案。引擎实施者以 `BEGIN READ ONLY` 查询旧 PostgreSQL，核实上述批准／驳回申请真实状态分别为 `approved/rejected`，均为 attempt 1、审核人 root，审计各 1 条，驳回原因与页面提交内容一致。
