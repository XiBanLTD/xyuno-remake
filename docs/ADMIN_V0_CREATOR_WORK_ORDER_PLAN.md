# 管理 v0 创作者审核接入现有工单方案

日期：2026-11-27。当前状态：用户已授权真实复用工单与旧端 attempt／receipt 最小契约，核心闭环已通过本地真实 HTTP 与当前浏览器验收，实际范围与证据见[接入验收记录](ADMIN_V0_CREATOR_WORK_ORDER_ACCEPTANCE_20261127.md)。未部署。

下文保留授权前技术评估，文中的“未实现”“待确认”“旧仓只读”描述的是评估时状态，不是本轮当前边界；已获授权的旧端最小契约修改以验收记录为准。原[剩余任务单](ADMIN_V0_REMAINING_INTEGRATION_20261127.md)中的直接审核方案保留为历史路径，不据此重复开发。

## 1 结论与选择

**可以接入，推荐真实复用 remake 的工单引擎及页面，为旧业务增加独立的案卷接收、执行与回执适配。** 现有引擎已支持创作者案卷与审核，但执行端目前指向 v1 Client；切换 URL 或复用按钮不能完成接入。旧 xyuno 继续作为创作者资格、申请状态和业务事件的唯一权威，Business 仅保存 v0 对应的案卷、流程、决定及执行证据，不写入 v1 Client。

| 路径 | 实际效果 | 取舍 |
| --- | --- | --- |
| 仅复用工单外观 | v0 列表／详情套用共享组件，仍直接调用旧 creator decision | 改动较小，但没有真实建单、分配、流程版本和工单回执，不满足“纳入现有工单”的完整意图 |
| **真实接入现有工单** | 旧申请归档至 Business，复用工单流程、审核及执行状态，决定经 v0 适配器返回旧后端 | 推荐；需要补齐来源隔离、身份、轮次、执行及对账契约，不能作为“加一个按钮”交付 |

这里复用的是审核工单（work-orders）；旧客服 tickets 不是本任务入口。现有 creator 工单随案卷接收创建，不应虚构一个现成通用 `ensure-review` 接口。

## 2 已有基础与代码证据

| 可复用能力 | 当前证据与限制 |
| --- | --- |
| Business 案卷与工单服务 | [运行时组装](../xyuno-backend/services/xinyuzhou-api/src/runtime/business-admin.ts)创建 `CaseService/PgCaseStore`、`WorkflowService/PgWorkflowStore`；[工单存储](../xyuno-backend/services/xinyuzhou-api/src/data/cases/workflows.ts)关联 `business_archive.work_orders` 与 `case_files`。Business 管理记录与业务权威分离 |
| creator 自动建单 | [Business 迁移](../xyuno-backend/services/xinyuzhou-api/backend/migrations/business/0005-credit-grant-orders.sql)中的 `ensure_review_order` 支持 pending creator 案卷，当前唯一性基于 domain/case_id/attempt_id；v0 新来源还需隔离 |
| 审核与执行状态 | [WorkflowService](../xyuno-backend/services/xinyuzhou-api/src/business/cases/workflows.ts)已有 revision、领取／分配、待审和检查条件、unknown/completed；[CaseService](../xyuno-backend/services/xinyuzhou-api/src/business/cases/service.ts)已有查重、预留决定、执行及结果保存 |
| 管理页面 | [工单页](../xyuno-business-admin/src/live/workflows/orders.tsx)可作为共享页面基础，复用流程配置、队列、详情、决定和历史展示；接入时让数据源与操作具备明确 target 归属 |
| 待替换的执行接点 | [工单 API](../xyuno-backend/services/xinyuzhou-api/src/api/cases/workflows.ts)目前绑定 `forwardAdmin/lookupAdminReplay`；[内部执行协议](../xyuno-backend/services/xinyuzhou-api/src/api/review-http.ts)面向 v1 Client，不能直接拿旧 Token 使用 |
| 旧审核权威 | [旧 operations.mjs](../../xyuno/services/xinyuzhou-api/backend/product/operations.mjs)的 creator decision 支持 approved/rejected、reason、行锁与 pending 检查；旧通用管理写有 actor 级锁、请求 fingerprint、成功回执及同事务审计 |

这些是复用基础，不代表 v0 已获工单能力。当前 [v0 精确白名单](../xyuno-business-admin/src/live/v0/legacy-routes.ts)只开放账号及作品审核限定写，creator 与新工单动作尚未开放。历史流程说明见[工单流程方案](WORK_ORDER_WORKFLOW_PLAN.md)；实现范围仍以当前源码为准。

## 3 推荐执行链与隔离

```text
旧 creator 申请（旧业务权威）
  → v0 受控案卷接收／同步（来源、租户、稳定轮次、快照）
  → Business 案卷 + 现有工单引擎（流程、分配、决定）
  → v0 执行适配器（原目标、原操作者、原轮次、原幂等键）
  → 旧后端事务内校验并执行
  → 旧回执／事件 → Business 核实与完成 → 页面原目标读回
```

复用服务及组件，不另建平行工单引擎。执行器按服务器可信来源选择，v0 不能回落至 v1；浏览器不能提交任意后端 origin 或借 v1 内部头部冒充旧管理员。

来源身份至少包含稳定部署 `targetId`、协议版本、旧业务对象 ID、租户及申请轮次。案卷唯一键、流程匹配、分配人员、队列查询、详情、统计、执行回执与幂等全部按来源隔离；仅给页面加 v0 标签不足以防止两个库出现相同 ID 时串写。可以共用 Business 存储及引擎，但必须有后端强制隔离；具体增加来源维度还是隔离存储实例，在技术设计中确定，不能默认现表已支持。

## 4 实施前必须补齐的契约

### 4.1 权限与人员

v0 管理员身份和 tenant 必须经旧权威验证，建立可审计的人员映射；不得按同名账号、裸 ID 或 Token 字符串视为 v1 人员。工单候选人、领取、转派与执行均受目标及租户限制；分配权限不能提升业务审核权限。旧超管及 tenant 内 dealer/admin 的有效范围需要保留；`review_tickets` 受限身份不能因此取得 creator 权限。旧权限在实际执行时再次核验，覆盖领取后被停用或撤权。

### 4.2 轮次与旧端原子校验

旧申请被驳回后重提会复用原申请 ID，且旧决定接口仅检查 pending，没有客户端 expectedAttempt。**旧工单不能凭“ID 相同且仍 pending”审批新一轮申请。** 读取后再校验也存在竞态；材料哈希不能代表轮次，因为相同材料可以重提。

推荐在旧业务事务内增加稳定申请轮次／版本（可采用受控附表）及事件 outbox，并在旧执行接口持有对象行锁时原子比较 expectedAttempt、状态、租户及业务权限，再执行决定。具体最小旧端改动需单独确认授权；当前只读对照旧仓，不在本轮修改。若不允许增加该契约，不能宣称真实工单接入具备轮次安全。

### 4.3 跨库断点、幂等与结果未知

Business 保存决定与旧后端执行之间不是一个数据库事务。复用现有先保存决定、执行、核实回执的机制，定义旧端受控 execute/receipt 契约；不能将“工单批准”立即显示为“旧资格已生效”。

- 每个决定绑定原来源、原轮次、原操作者、固定请求内容及稳定幂等键；重试沿用它们。同键异内容、不同来源或轮次的误用必须拒绝。
- 旧端现有 fingerprint 包含 method/path/body/tenant/role，回执受 actor 归属影响；人员转派或重试不能悄悄换执行身份生成第二次业务操作。
- 旧端执行成功但响应丢失、Business 结果保存失败、同步延迟时保持待核实。必须根据原请求回执或有明确关联的权威事件证明结果；仅看到 approved/rejected 不能证明由本工单执行。
- 幂等查重、结果核实和重试保持原目标。冲突不静默覆盖、不换键重发；拒绝与执行未知分别展示。

### 4.4 旧管理端继续审核与同步

旧管理入口可能先于工单完成直接审核。同步须区分“本工单已执行”与“外部已处理”：后者保存外部结果和证据，停止原工单执行，不能伪造本工单成功回执。历史状态不被新快照覆盖；重提建立新轮次并使旧轮次失效。

导入 pending 申请、重复投递、乱序事件、漏事件后的补查都要幂等，读回始终来自旧权威。首期可采用受控导入启动接入，但若要持续自动建单，需确定持续事件或补查机制，并保留上述事务轮次保护；不能把一次导入描述为持续同步完成。

## 5 实施与验收顺序

1. **确认契约与范围**：只接 creator，确定旧端允许的最小轮次／执行／回执改动、身份映射、来源隔离及持续同步方式；保留其他 v0 直接动作，不批量迁移。
2. **接收与建单**：导入旧申请，复用案卷与现有工单引擎；验证重复导入、跨来源同 ID、租户隔离及驳回重提轮次。
3. **执行与核实**：为现有执行边界接 v0 适配器；验证批准／驳回、旧端先处理、重提竞态、同键重放／异内容冲突、超时、成功后断线及回执恢复。
4. **共享页面接入**：v0 创作者入口展示对应工单，复用现有队列／详情／流程配置；状态明确显示待审核、执行中、待核实及外部已处理。精确放行所需接口，保留表单关闭与目标切换保护。
5. **本地验收**：验证用户实际运行目录与页面加载本次源码；验证权限正反例及 v1 工单链无回归。执行日志证明 v0 决定未调用 v1 Client、未改变其业务数据。仅通过构建不算完成。

完成标准是“旧申请进入现有工单、由有权人员处理、旧业务执行且结果可追溯”；本文件仅确定可行方向及必要条件，不代表上述任一步骤已经完成。
