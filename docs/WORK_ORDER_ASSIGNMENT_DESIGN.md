# 工单进入后的分配设计（一期）

日期：2026-11-25。性质：设计，不含代码、迁移或部署。本文在[审核与举报工单流程方案](WORK_ORDER_WORKFLOW_PLAN.md)和[人员工作量面板设计](CREW_WORKLOAD_PANEL_DESIGN.md)的基础上，回答“Client 送来的工单怎样分给各个管理员”。代码落点见[一期前后端架构](CLIENT_ADMIN_PHASE1_ARCHITECTURE.md) §5。

2026-11-25 用户确认的一期范围：

- 多名审核员时按环形顺序轮流分配，保证平均，不设持有上限。
- 不做暂停接单（现有系统没有此功能）、审核员停用自动退回、优先级、超时提醒与退回。
- 客服工单改为用户提交即建单，并进入同一套分配。

## 1. 现状

Business 收到案卷事件、写入 `business_archive.case_files` 后，触发器 `attach_work_order`（`backend/migrations/business/0002-workflows.sql`，后续迁移扩展 support、credit_grant）在同一事务里建单：

| 条件 | 结果 |
|---|---|
| 没有匹配的已发布流程 | `unconfigured`，不默认放行 |
| 生成内容四类材料全空 | `insufficient` |
| 流程只有一名审核员 | 直接 `assigned` 给此人 |
| 流程有多名审核员 | `available`，候选人自己领取（`claim`） |

之后发布流程时，待配置工单按同样规则绑定（`data/cases/workflows.ts` `publish()`）。管理者可以随时转派（`assign`）。触发器在执行前已持有 `workflow-scope:<tenant>` 咨询锁，同一租户的建单与发布互相串行。

核对代码后确认：启用案卷归档时，Client 在用户新建、追加和重新打开客服工单时已调用 `archiveTicket`，Business 收件即建 support 工单（`tests/split/support-workflow.integration.mjs`“support enters review directly”）。`ensure-review` 只用于补接历史客服工单。

## 2. 分配方式

流程配置的审核节点新增“分配方式”，保存在流程版本 `config.assignment`：

| 值 | 行为 |
|---|---|
| `round_robin`（新建流程且多名审核员时的默认值） | 按环形顺序轮流分给候选人，新单创建即为 `assigned` |
| `claim` | 现有领取制 |
| 未设置 | 等同 `claim`；所有已发布的旧版本保持现有行为 |

只有一名审核员时两种方式都直接分给此人，与现在相同。转派保持不变，转派不移动环形游标。

## 3. 环形轮询规则

- 候选人列表按管理员 ID 排序后首尾相连成环。前端保存时虽已排序（`canonicalSet`），选人函数仍自行排序，不依赖调用方。
- 每个流程（`workflow_id`，不区分版本）保存一个游标 `last_assignee`。新单分给环上游标之后的第一个人，然后游标移到此人。
- 游标指向的人已不在新版本候选人中时，按 ID 顺序找到环上第一个大于它的人；没有则回到开头。这样流程改版后仍从原位置继续，不会把同一个人连续分两次。
- 没有游标时从环上第一个人开始。

“平均”的范围是同一流程内。每个流程独立轮询，同一个人在多个流程中各自按顺序分到。被转派、失效（`superseded`）或材料不足的工单不回补，也不调整游标。

一致性哈希环会把同一个键固定分给同一个人，适合“同一用户的单总给同一个人”，但各人数量只是大致相等。这里要的是数量平均，所以采用轮询环。

## 4. 执行位置

分配在现有建单路径中同步完成，不新增后台任务：

1. **案卷触发器**：`attach_work_order` 在算出 `next_state='available'` 且流程 `assignment='round_robin'` 时，读取并更新游标表，选出审核员，直接以 `assigned` 插入工单。触发器已持有租户咨询锁，同租户并发收件也只会一个接一个地推进游标。
2. **发布流程**：`publish()` 把原 `unconfigured` 工单按 `submitted_at` 从早到晚逐张分配。现在是一条批量 `UPDATE`，需要改为按顺序逐行更新并推进游标，仍在同一事务和同一咨询锁内。

两处都在工单 `history` 的 `received` 或 `configured` 事件中写入 `assignee`，并增加 `"strategy": "round_robin"`。这两个事件已经被工作台和人员工作量当作“交到本人手上”（`data/cases/workload.ts` 的 `handoverKinds`），统计口径无需修改。

## 5. 客服工单自动建单

**已有实现，无需改动**（见第 1 节）。以下为现有行为说明。Client 在用户新建客服工单的原事务中（`business/product/operations.ts` `tickets()`，`createTicket` 与首条消息之后）调用现有 `repository.archiveTicket(ticket.id)`，写入 support 案卷 outbox。Business 收件后按第 1 节建单、按第 3 节分配。

- 只在 Client 启用案卷归档时生效；未启用时与现在相同。
- 用户追加消息沿用现有 support 案卷版本机制进入同一轮次，不产生新工单。
- 用户或客服关闭客服工单时，按现有失效规则结束对应工单。
- 手动 `ensure-review` 保留，用于补接历史客服工单。
- 管理端“客服待回复”数量与 support 工单数量继续分开统计（[工单流程方案](WORK_ORDER_WORKFLOW_PLAN.md) §13.3）。

support 工单与其他来源一样按第 3 节轮流分配。

## 6. 页面

| 位置 | 变更 |
|---|---|
| 流程配置编辑器 | 审核人员下方新增“分配方式”分段选择：“轮流分配”“候选人领取”；只有一名审核员时隐藏并显示“新工单将直接分配给此人。”；预览中的流程文字随之变化 |
| 工单详情时间线 | `received`／`configured` 带 `strategy: round_robin` 时显示“系统轮流分配给 某某” |

## 7. 验收

1. 候选人 A、B、C，连续 7 张新单依次分给 A、B、C、A、B、C、A。
2. 流程改版去掉 B、加入 D（环为 A、C、D），游标在 A 时下一张给 C。
3. 同租户并发送达 30 张案卷，每人恰好 10 张，没有重复分配。
4. 发布流程时 5 张待配置工单按提交时间轮流分配。
5. 已发布的旧版本（无 `assignment`）仍进入领取池。
6. 单名审核员的流程行为不变。
7. 转派后游标不动，下一张新单仍按原顺序分配。
8. 用户新建客服工单后自动出现 support 工单并分配；追加消息不新建工单；关闭后工单失效。
9. 人员工作量与工作台中，轮流分配的单计入持有和处理用时起点。

## 8. 实施记录（2026-11-25）

| 项 | 位置 |
|---|---|
| 流程草稿 `assignment` 字段与校验 | `xinyuzhou-api/src/business/cases/workflows.ts`、`business/ports/workflows.ts` |
| 游标表、`next_round_robin`、建单函数 | Business 迁移 `backend/migrations/business/0007-round-robin-assignment.sql`（以 0005 的 `ensure_review_order` 为基础） |
| 发布时待配置工单按提交时间轮流分配 | `xinyuzhou-api/src/data/cases/workflows.ts` `publish()` |
| 编辑器分配方式、发布确认与摘要、时间线文案 | `xyuno-business-admin/src/live/workflows/editor.tsx`、`orders.tsx`；演示数据 `src/demo/workflows.ts` |

验证：`tests/split/workflow-round-robin.test.ts` 3/3 通过，覆盖第 7 节第 1–7 项（含 30 张并发各 10 张）；前端 `workflow-orders.test.tsx` 增加分配方式用例，全量 40 个文件 214 项通过，生产构建通过。
