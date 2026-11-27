# 管理 v0 举报工单接入与复用验收

日期：2026-11-27。本记录对应旧举报接入 remake 工单的本地实施。举报核心闭环已通过真实旧业务链与用户当前浏览器验收，旧 xyuno 仍负责举报处置及其业务副作用。未部署、提交、push 或合并；实际通过及未覆盖范围如下。

## 实际复用与适配边界

结论：**旧举报可以复用 remake 工单，本轮已实现真实接入。**复用的是案卷、流程与审核界面；旧目标、权限和处置规则由 v0 适配保留。

| 层次 | 本轮实际复用 | v0 专属适配 |
| --- | --- | --- |
| 案卷与流程 | `CaseService`、`WorkflowService`、`PgCaseStore`、`PgWorkflowStore`；领取、分配、工单 revision、检查项、决定、执行和核实 | [v0 举报服务](../xyuno-backend/services/xinyuzhou-api/src/business/cases/v0-reports.ts)负责旧数据同步、证据快照、旧执行器及回执；没有为举报另建工单引擎 |
| 队列及详情 | [WorkOrdersPage](../xyuno-business-admin/src/live/workflows/orders.tsx)、Evidence、OrderChecklist、OrderAction | [v0 页面](../xyuno-business-admin/src/live/v0/workflows.tsx)将举报入口限定为 report，v0 工单入口允许 creator/report；旧只读举报入口转入共享工单 |
| 流程配置 | [WorkflowPage](../xyuno-business-admin/src/live/workflows/editor.tsx)、草稿／发布、人员选择及检查项 | 可选来源限定 creator/report，举报动作限定 none/hide/suspend；共享组件新增可选限制参数，v1 默认配置不变 |
| 旧业务请求 | 已有 v0 认证、目标 transport、独立 runtime 和来源绑定 | [旧目标 peer](../xyuno-backend/services/xinyuzhou-api/src/infrastructure/v0/creator-peer.ts)增加举报列表／详情／处置／receipt；Vite 精确放行工单与 `reports/sync`，仍拒绝浏览器直接旧 resolve |
| 权威执行 | 旧举报事务、行锁、幂等、审计及原处置 helper | 旧两份镜像的 `product/operations.mjs` 与 `product/schema.sql` 增加 revision、resolved_at、expectedRevision 和关联 GET receipt；不把工单完成状态当作旧端执行证明 |

## 旧规则、权限与结果核实

旧举报只有 open 可处置，支持 none/hide/suspend。hide 仅对 publication/post/comment 生效；suspend 保留账号注销保护和原状态／会话处理。v1 的 hide_suspend/reject_review 不在 v0 流程可选项中，服务端也拒绝这些动作。举报人、被举报目标及目标所属账号分开展示和处理，租户权限以**被举报目标的 tenant**为准，不按举报人的 tenant 归属案卷。

普通旧 admin 原有停用能力通过已验证的旧认证角色映射为 v0 `product.account.suspend` capability，供共享引擎与页面使用；这不是提升旧权限，也没有改变 v1 默认角色映射。旧服务继续执行权限与租户检查，受限 review-ticket 身份不能因此访问举报队列或核实回执。领取、分配不提升权限；unknown 只能由原执行身份按原命令核实。

本轮为旧 report 持久化 revision：open 的版本为 1，处置后推进为 2，并记录 resolved_at。工单执行使用原证据的 `expectedRevision`，在旧行锁内比较，过期请求不修改业务数据。旧举报没有重开功能；适配中的 `attempt_id` 使用举报 ID，不虚构创作者式申请轮次。案卷 ID 包含固定 target、report、目标 tenant 和举报 ID，原证据 `legacy_revision: 1` 表示提交版本。历史已处理记录可以推导 revision，但不编造历史处理时间。

旧入口直接处理后，待处理工单变为 superseded，不能把旧状态变化冒认为本工单执行成功。真实旧提交后响应丢失时保留 unknown；以原键、原 payload、原身份查询 receipt 后恢复，不能换键、换人、换目标重发。receipt 未找到只表示缺少成功证明。旧直接 resolve 不携带 expectedRevision 的既有调用保持兼容。

## 隔离、同步与本地运行

复用已有 v0 独立工单进程 18188 和 `xyuno_v0_orders_*` 数据库，旧业务与认证仍为 18084／19190。固定 `source_identity` 保持目标与来源绑定；v1 数据库、来源和默认业务链不变。没有部署，也未复制生产凭据或写生产数据。

同步仍由请求触发：按旧权限在工单读取前、写后同步，另有受控 `POST reports/sync`；没有后台持续同步或实时事件消费。重复读取不会重复创建同一举报提交。旧权威不可用时不能把缓存快照冒称最新数据。启动、PID/cwd 核对和停止方式见[本地联调说明](../tools/business-v0-local/README.md)；停止工单进程保留数据库、原决定和未知结果证据。

## 已取得的验证证据

- `node tools/business-v0-local/verify-report-contract.mjs`：21 项通过，脱敏结果为 `.runtime/business-v0-local/report-contract-verification.json`。在已确认本地 v0 PG 的随机 schema 执行真实旧源码，测试后删除该 schema。覆盖目标租户、跨租户／非运营拒绝、旧 revision 冲突、同键重放／异内容冲突、关联 receipt、原身份限制、缺失回执、非法 hide 事务回滚、post/comment/publication 隐藏、账号停用与注销保护、并发仅一次、旧直接调用兼容及历史迁移。
- `node tools/business-v0-local/verify-report-work-orders.mjs`：24 项真实 HTTP／DB 验证通过，结果为 `.runtime/business-v0-local/report-work-orders-verification.json`。使用真实旧 18084、Python 19190、独立工单 18188 及 Vite 5175，本地合成数据覆盖 none/hide/suspend 和 dismissed、重复导入、工单 revision 冲突、账号目标不能 hide、拒绝 v1 专属动作、旧入口抢先处理、跨租户与受限身份、同源 sync／跨源拒绝及直接 resolve 仍被代理拦截。
- `tools/business-v0-local/verify-report-lost-response.ts` 的故障注入已纳入上述 HTTP 结果：实际旧提交后丢弃响应，工单保持 unknown；其他 actor 不能冒领，原 receipt 恢复且旧处置不重复。这是 HTTP 故障模拟，不代表已在浏览器中完成断线场景。
- Business Admin：`npm test --prefix xyuno-business-admin -- src/tests/v0/creator-workflows.test.tsx src/tests/v0/legacy-proxy.test.ts src/tests/workflow-orders.test.tsx` 最终 3 文件、28/28 通过，0 失败、0 跳过，包含 v1 默认编辑器仍保留 hide_suspend/reject_review、举报链接进入流程配置时保留 report/domain/tenant，以及同页从 creator 切换至 report 时刷新配置范围的回归。后端及 Business Admin 的 `npm run build` 均通过；前端仍有既有 bundle 大于 500 kB 的提示。构建早于收尾的流程链接与回执中文标签修改，后续以定向测试及 typecheck 验证，不声称再次完整构建。
- 后端 `bun test ./tests/migration/workflow-actions.integration.ts`：1 项真实隔离 PG 测试通过，覆盖 v1 hide_suspend/reject_review、普通 admin 无 grant 拒绝、原子冲突与隐私边界。`bun test ./tests/split/v0-authority.test.ts`：2 项通过，验证已认证旧 full admin 的 v0 capability、受限身份拒绝及 v1 admin 无默认 grant。本轮没有声称后端全套回归。
- 旧契约 21 项已补充重跑，将 suspend 用例明确设为普通 admin actor，验证真实 PG 业务权限与会话撤销。当前旧 Python Tenancy 会将旧 admin 迁为 dealer，签发 dealer/superadmin；Node 原生 admin 则限定 review_tickets，因此**普通 admin 完整认证 HTTP 链尚未覆盖**，证据限于真实旧业务 PG 和权限映射测试，未伪造认证来宣称通过。
- 合并 report runtime 后，既有 creator 真实 HTTP 验证本轮重跑 12/12 通过，结果为 `.runtime/business-v0-local/creator-work-orders-verification.json`（run `43935fc50e`），覆盖轮次、原身份、外部处理及真实丢响应；不是沿用上一轮结果。前端最终 `typecheck` 通过；旧 operations/schema 的双镜像逐文件比较一致。

本轮实现者核对的运行 PID 为旧业务 18084：1306，Python 19190：1310，独立工单 18188：1382，Vite 5175：95089。此处仅记录验收当时进程，不作后续停止命令的固定 PID；每次停止仍须重新核对命令及 cwd。

## 当前浏览器验收与交付界限

根 Agent 在用户当前 5175 的真实 v0 页面完成举报工单 `fe3c524b-69ba-4d64-b23c-a849ba681b35` 的核心闭环：列表进入工单 → 领取 → 选择举报成立 → 处置下拉仅有 none/hide/suspend → 选择 hide 并填写原因 → 取消触发丢弃确认 → 继续编辑后输入保留 → 提交。随后页面显示已完成／已处理，回执 revision 为 2、审核人 root，原因与原提交一致。这证明当前页面已使用本轮适配，不以构建结果代替浏览器操作。

浏览器操作后只读查询真实旧库及独立 v0 工单库，证据为 `.runtime/business-v0-local/report-browser-db-verification.json`：举报 resolved、revision 2、reviewed_by root，原原因“本地浏览器验收：确认举报成立并隐藏测试帖子。”完全一致；帖子状态 hidden，旧 `product_operations` 审计 1 条；工单 completed/upheld/hide。页面结果、旧副作用与独立工单记录一致。

收尾将回执 `resolved_at` 显示为“处理时间”，并修正举报页流程链接在 wrapper 中被硬编码为 creator 的问题，保留 query 指定的 report/domain/tenant；按 source/tenant 设置与 v1 一致的组件 key，避免同页切换来源后保留旧 creator 配置范围。对应静态链接与动态导航回归已包含在上述 28 项中。本轮相关 remake 差异及旧端 4 文件的 `git diff --check` 通过。

最终浏览器读回确认当前页面已加载收尾修改：从举报页进入“查看流程配置”后筛选为举报处理，列表显示 2 个 report 流程；新建弹窗默认举报处理且仅有 3 个旧处置动作，未修改时取消直接关闭。重新打开已完成举报工单，回执已显示“处理时间”，状态仍为已完成。

本轮完成旧举报工单核心闭环，不代表全部角色浏览器流程、普通 admin 完整认证 HTTP 链、浅深色／窄屏／键盘、所有 Dialog 关闭路径或生产环境已验收。浏览器验证了 hide 与取消后继续编辑；none/suspend/dismissed、外部处理与 unknown 的覆盖以此前真实 HTTP／DB 测试为准，不宣称均已在浏览器逐项操作。

本轮没有完成已发布作品下架／stats／富预览、客服回复及附件、参与审核、商品活动写入、邀请业务、结算提现或其他配置写接入。客服 GET 405／assetStorage:null 和邀请码 emailAuth／注册 APP／`/api/access` 仍是独立依赖。各模块可复用的组件及其旧业务约束继续见[剩余集成清单](ADMIN_V0_REMAINING_INTEGRATION_20261127.md)，不能从举报复用成功推导全部 v0 已迁移。
