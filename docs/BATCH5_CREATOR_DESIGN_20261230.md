# 批 5 创作者：实施设计（2026-12-30）

依据：[V4 功能差距清单](V4_FEATURES_ON_V1_GAP_20261229.md)第 6 节批 5（F1、F2、H7）、第 3 节创作者收益 5 张表、第 7 节决定 5（创作者日结由 worker 自动计算入电池包，补结与冲正走工单审批，做法同积分发放工单）；[批 2](BATCH2_WALLET_BILLING_DESIGN_20261229.md)的账本与回合原单、[批 3](BATCH3_PAYMENTS_DESIGN_20261229.md)的工单域做法、[批 4](BATCH4_SOCIAL_NOTIFY_DESIGN_20261230.md)的「通知发奖」工单域（本批的补结、冲正工单域照它做）。V4 取自 `8c08553`，只读（`git -C /Users/markqin/xb-project/xyuno-v2 show 8c08553:<path>`）。本文先于代码提交，按第 13 节分步实施，每步一个 commit。实施记录与验收表在第 14 节追加。

路径约定：`api/` 指 `xyuno-backend/services/xinyuzhou-api/src/`；`ddl/` 指同服务 `backend/`（迁移在 `backend/migrations/`，Business 案卷库迁移在 `backend/migrations/business/`）；`ba/` 指 `xyuno-business-admin/src/`；`pw/` 指 `xyuno-player-web/apps/player-web/src/`。V4 路径：`creator-revenue.sql`、`creator-revenue.mjs`、`creator-settlement.mjs`、`creator-center.mjs`、`work-analysis.mjs`、`AdminCreatorRevenue.vue`。

## 1. 范围与不变量

做：

| 编号 | 内容 |
| --- | --- |
| F1 | 创作者分成：读者聊天实扣的永久通用电量，按作者与北京时间自然日合并，扣冲正，乘分成比例与电池包系数，向下取整，入作者电池包；规则按版本，配置次日 0 点生效；每分钟补最早的漏结日；补结与冲正 |
| F2 | 创作者中心（收益、创作数据、作品排行、电池包明细）与单作品数据分析（近 7、30 天，自定义最多 366 天） |
| H7 | Business Admin 新页「创作者分成」：分成规则（revision）、日结批次与当日明细、补结与冲正申请；工单中心新来源「创作者结算」 |

不做，并在第 14 节如实列出：

| 项 | 原因 |
| --- | --- |
| 电池包的领取、兑换、提现 | V4 也没有开放（`docs/storage/ownership.md` 创作者分成一节：电池包独立记账，兑换参数预留，未开放领取、兑换或提现）。本批不新增任何从电池包转入电量或现金的路径 |
| 把电池包记入批 2 账本 | 同上。电池包是创作者自己的账（`creator_battery_*`），不是电量。批 2 账本函数只用于**读取**消费来源（第 4 节），本批没有调用任何账本写函数，也不新增账本函数 |
| 历史基线轮次（V4 `baseline_publication_turns`、`baseline_task_counts`） | v1 没有导入的历史基线；差距清单 I5 在迁移批（J1）折算。分析接口因此没有"基线 + 新增去重"这一步，只数 v1 服务端回合 |
| 订单分账收益（v1 现有「收益结算」页、`product_earnings`） | 另一条业务线（商品订单），保持原样不改（K2） |

不变量（测试逐条证明）：

1. 迁移只追加：product 组件新增 v28、v29，Business 案卷库新增 0052。不改已应用 SQL 与 `0001-catalog.json`；现有账本函数（`billing.adjust`、`reserve`、`finish`、`reconcile`、`wallet_view`）与批 2、3、4 的函数、表不动，迁移里没有对它们的 `CREATE OR REPLACE`。`capture_case_archive()` 例外，它被批 4 的 0026 重定义过，本批在 v29 以批 4 的定义为底只加一个案卷域（回归用例证明对原有案卷域输出不变）。
2. 日结只读账本。收入来源只取 `billing.entries` 里 `kind='settle'`、`reason='chat_turn'`、`amount<0` 且对应回合原单 `state='charged'` 的永久通用扣款（限时、免费部分不计）；排除作者本人；没有发布归属的记录只计入"未归属"数。
3. 同一自然日重复执行不重复入账：整日重算，与已入账的分录求和做差，只写差额（V4 同）；同一日同一事务锁串行。
4. 补结与冲正不直接执行：运营提交的是一张申请（`creator_adjustments`），案卷进 Business 工单，批准后才由工单命令在 Client 执行；执行以乐观条件（冲正的 `previous`）与申请状态双重去重，重放返回原结果。
5. 创作者中心与单作品分析只返回计数与金额，不返回读者账号、会话标识、消息正文、作品正文。
6. 没有发布规则、规则关闭时：不生成作者日账，不写电池包分录，创作者中心返回 `enabled:false` 的空汇总；v1 现有接口返回与批 4 一致。
7. 新增服务间 API 都登记在 `packages/xinyuzhou-service-rules/src/service-apis.ts`，部署时需在 Service Admin「服务间通信 → 授权」补勾（第 10 节）。

## 2. 迁移

### 2.1 product v28 `0028-creator-revenue.sql`（F1、F2）

文件在 `backend/migrations/`，在 `src/data/migrations/manifest.ts` 的 `increments.product` 注册。

| 对象 | 内容 |
| --- | --- |
| `creator_revenue_rules` | 与 V4 同形：`version serial`、`effective_day date`、`enabled`、`rate`（0–100，百分比）、`cost`（0–9999，元，只用于估值）、`factor`（0–100，电池包系数）、`exchange`（1–9999）、`minimum`（1–9999）、`settle_time time`、`actor_id`、`created_at`；`CHECK(rate*factor*exchange<100)`。**种子**：一行 `version=1`、`enabled=false`、`effective_day=迁移当日（北京时间）`、`rate=15`、`cost=0.02374`、`factor=0.1`、`exchange=10`、`minimum=1`、`settle_time='14:00'`、`actor_id='system'`。V4 的种子是启用的；v1 不让升级即开始发放（不变量 6），由运营按第 7 节发布。规则表追加式：触发器拒绝 UPDATE、DELETE |
| `creator_revenue_daily` | `(day, author_id → accounts, publication_id)` 主键；`title`、`version → rules`、`micros numeric(30,0) ≥ 0`、`reversed numeric(30,0)`，`CHECK(reversed BETWEEN 0 AND micros)`；索引 `(author_id, day)`。注意：`micros` 是微电量（1 点 = 1,000,000），**只有后台读，创作者接口不返回** |
| `creator_battery_wallets` | `author_id` 主键 → accounts，`packs numeric(30,0) ≥ 0` |
| `creator_battery_entries` | `id bigserial`、`author_id`、`day`、`version`、`delta numeric(30,0)`、`kind IN ('settle','supplement','reverse')`、`created_at`、`actor_id`、`reason`、`publication_id`、`reversal_delta`；索引 `(author_id, day, id)`、`(day, author_id)`；触发器拒绝 UPDATE、DELETE（分录只追加） |
| `creator_revenue_batches` | `day` 主键，`version`、`settled_at`、`unassigned integer`、`actor_id` |
| `creator_turn_sources` | 作者归属事实，第 3 节：`(account_id → accounts, request_id)` 主键、`kind IN ('turn','candidate')`、`conversation_id`（不设外键，会话删除后事实保留）、`publication_id`、`author_id → accounts`、`created_at`、`completed_at`。索引 `(author_id, created_at)`、`(publication_id, created_at)`；只含 `author_id <> account_id` 的行 |
| 触发器 | `creator_turn_source_insert`：`AFTER INSERT ON generation_jobs WHEN (NEW.kind IN ('turn','candidate') AND NEW.conversation_id IS NOT NULL)`；`creator_turn_source_done`：`AFTER UPDATE OF status ON generation_jobs WHEN (NEW.status='completed' AND OLD.status IS DISTINCT FROM 'completed')`，写 `completed_at` |
| 索引 | `product_usage_events` 已有 `(publication_id, created_at)`；本批不加。账本侧不加索引（`billing.entries` 已有按时间的索引，日结按北京时间区间读） |

### 2.2 product v29 `0029-creator-adjustments.sql`（H7）

| 对象 | 内容 |
| --- | --- |
| `creator_adjustments` | 补结与冲正申请。`id`、`tenant_id`（审核工单所属租户）、`account_id`（申请人，**运营身份编号，不是账号外键**；案卷表以此列保存申请人）、`kind IN ('retry','reverse')`、`day date`、`author_id`、`publication_id`、`evidence jsonb`（冻结：`previous`、`target`、`reason`、`author_name`、`title`、`micros`）、`status IN ('pending','approved','rejected')`、`conclusion`、`reason`、`reviewed_by`、`result jsonb`、`created_at`、`decided_at`。`CHECK`：`retry` 不带作者与作品，`reverse` 都带；`(status IN ('approved','rejected')) = (conclusion IS NOT NULL)` |
| 触发器 | 提交后 `evidence`、`kind`、`day`、`author_id`、`publication_id`、`tenant_id`、`account_id` 不可改，结案后的状态与结论不可改，不可删除 |
| 案卷挂接 | `CREATE OR REPLACE FUNCTION capture_case_archive()`：以 0026 的定义为底，租户取 `r->>'tenant_id'` 的案卷域由 `notice_grant` 扩为 `IN ('notice_grant','creator_settlement')`；再建 `AFTER INSERT`、`AFTER UPDATE` 两个触发器，参数 `'creator_settlement'` |

### 2.3 Business 案卷库 `business/0052-creator-settlement-orders.sql`

照 `0051-notice-grant-orders.sql`：`case_files_domain_check`、`workflows_check` 放宽到含 `creator_settlement`，重定义 `ensure_review_order`、`attach_work_order`（以 0051 为底，域列表加 `creator_settlement`）。`data/cases/migrations.ts` 追加文件名。

案卷域与来源均命名 `creator_settlement`（"creator"已被创作者申请占用）；流程动作 `apply_settlement`。

## 3. 作者归属（F1 的来源事实）

V4 在动作流水里记作者与发布 ID（`business_action_ledger.metadata`，创建动作时冻结）。v1 没有这张流水，回合原单（`billing.chat_turns`）也不带作品。归属的来源是：回合任务 `generation_jobs`（`kind='turn'|'candidate'`，有 `conversation_id`）→ 会话 `conversations.work_id` → 读者个人作品 `personal_works.source_publication_id` → 发布 `shared_works.account_id`（作者）。

**在任务创建的同一语句里冻结**：`creator_turn_source_insert` 触发器在 `generation_jobs` INSERT 后读取该链，作者不是读者时写一行 `creator_turn_sources`。理由：

- 日结在次日 14:00 才跑，期间读者可能删会话、删个人作品，现读会丢失归属；冻结后与 V4 一致。
- 任务创建路径（`JobsService.enqueue`）、任务端口与回合计费（批 2）不改一行，三层边界不动。
- 归属只取"服务端建立的任务"，不接受客户端自报。

链上任何一环缺失（个人作品没有来源发布、发布已不存在、作者 = 读者）都不写行。V4 同："缺失发布归属的记录不补算"；这类扣费不计入 `unassigned`（它在日结里没有行可对），`unassigned` 只统计有归属事实但发布已被删除、改归他人的扣费，与 V4 的"有作者但无合格发布"相同。

`creator_turn_source_done` 在任务到 `completed` 时写 `completed_at`，供分析区分完成与失败的回合。任务其他状态不写。

读者注销：`creator_turn_sources` 只含账号 ID、请求键、会话 ID、发布 ID，没有正文。读者账号行按现有做法保留（只改 `product_status`），事实随之保留，用于未结算日与已入账日的核对；它不出现在任何创作者接口与管理端明细里（第 9 节）。

## 4. 日结口径与时区

- **日界线**：北京时间自然日（`Asia/Shanghai`），按 `billing.entries.created_at`（`turn_end` 的结算时刻）归日。这与批 2 钱包的 04:00 奖励日不同；V4 的分成日就是自然日，不改。
- **事实**（`sources`）：

  ```
  entries e JOIN chat_turns t ON t.action_id = e.metadata->>'action_id' AND t.tenant_id=e.tenant_id AND t.user_id=e.user_id
  JOIN creator_turn_sources s ON s.account_id = t.account_id AND s.request_id = t.request_id
  WHERE e.kind='settle' AND e.reason='chat_turn' AND e.amount<0 AND t.state='charged'
    AND e.operation_id = 'chat:end:'||t.action_id
    AND e.created_at 落在该日 AND e.created_at >= min(rules.created_at)
  ```

  `micros = -e.amount`（永久通用部分；限时通用在 `timed_general_amount`、免费在 `free_amount`/`timed_amount`，不计）。`e.metadata->>'action_id'` 的解析与批 2 `turn_end` 的写入一致。记忆类子单（批 6）带 `parent_action` 的归属在批 6 随它们的入口补，本批 `chat_turns` 没有这类行。
- **合格**：`shared_works` 存在 `id=publication_id AND account_id=author_id`，且 `reader<>author`；其余为 `unassigned`。
- **每日作品账**：`creator_revenue_daily` 按 `(day, author, publication)` 累加，`ON CONFLICT DO UPDATE ... WHERE 旧 micros < 新 micros`（迟到流水只增不减，已冲正额保留）。
- **电池包**：同一 `(day, author)` 取 `sum(micros - reversed)`，`packs = div(sum * rate * factor, 100000000)`（向下取整）；与已入账 `sum(delta)` 做差，非零才写一条分录（`kind`：首次 `settle`，之后正差 `supplement`，负差或带冲正 `reverse`），再更新 `creator_battery_wallets`。数值运算用 `numeric`，不经 JS 数字。
- **规则版本**：按核销日取 `effective_day <= 日` 的最新版本；运营发布的新版本 `effective_day = 北京时间次日`。设置 `enabled=false` 的日只写批次（`unassigned=0`），不写作者账。
- **结算时间**：`(日 + 1) + settle_time <= 北京时间现在` 才可结算，否则 409 `settlement_not_ready`（补结同）。

## 5. 唯一 worker

`settleNext` 取"从第一个规则的生效日到昨天里，最早一个没有批次且到点的日子"，一次一天，事务内做第 4 节全部写入；放进现有每分钟批处理（`runtime/application.ts` 的 `assetSweep` 数组，与 `billing.wallets.sweep()` 并列），该数组只在 `role === 'legacy'` 或完整 `worker` 且持有租约的进程里运行（K8）。HTTP 角色不执行。进程内用 `creatorRevenue.settleNext()`，一次未完成时下一分钟的调用在事务锁上等待，不并发写。

同一事务取 `pg_advisory_xact_lock(hashtextextended('creator-revenue', 0))`（V4 用 `current_schema()` 前缀；v1 一个库一套产品表，固定键即可）。补结、冲正、自动日结共用这把锁。

失败只记日志并在下一分钟重试；批次写入与分录在同一事务，不会出现"分录有、批次无"。

## 6. 补结与冲正：工单域「创作者结算」

做法同批 4「通知发奖」：

1. **申请**：Business Admin 经受托命令 `POST /admin/v1/product/creator-revenue`，`action: 'retry' | 'reverse'`。权限为超级管理员，或身份带 `product.creator.settle`（K10）。Client 校验后只写一行 `creator_adjustments`（`status='pending'`），**不改任何作者账**。校验：
   - `retry`：`day` 为合法的北京时间日期，早于今天，该日的规则已到结算时间。
   - `reverse`：`day`、`author`、`publication`、`previous`（当前已冲正额）、`target`（新冲正额，0 到该行 `micros`）、`reason`（1–300 字）；该行存在，作者属于申请指定的租户（`tenant_id`，跨租户只限超级管理员指定），`previous` 等于当前 `reversed`，`target <> previous`。
   - 同一 `(kind, day, author, publication)` 已有待审批申请时返回 409 `adjustment_pending`（避免两张工单互相覆盖）。
2. **工单**：触发器 `archive_creator_adjustments_*` 把申请作为案卷域 `creator_settlement` 送 Business，Business 按已发布流程建工单（流程来源 `creator_settlement`，动作 `apply_settlement`，流程未配置时为 `unconfigured`，不绕过）。工单详情只读展示申请：类型、日期、作者、作品、冲正前后金额（**只显示金额与点数，不显示读者**）、原因、申请人。
3. **决定**：批准或驳回由工单命令执行 `POST /admin/v1/product/creator-adjustments/:id/decision`（`{conclusion:'approved'|'rejected', reason, work_order_revision}`）：
   - `rejected`：申请置 `rejected`，原因必填；不动账。
   - `approved`：锁申请行；事务内调用第 4 节的整日结算（`retry` 无冲正，`reverse` 带 `{author, publication, target, previous, reason}`），把结果（`postings`、`unassigned`）写进申请的 `result`；冲正的乐观条件（`reversed = previous AND previous <> target`）不满足返回 409 `invalid_reversal`，申请保持待定，工单显示失败，运营驳回后重新申请（与「通知发奖」的 `audience_changed` 一致）。
   - 重放：申请已结案时，同结论同原因同审批人返回原结果（`replay:true`），不同结论 409 `idempotency_conflict`。
   - 工单批准但执行结果未收到时，Business 保持"结果未知"待核对（沿用工作流 `reconcile`），不显示已执行。
4. **审计**：申请与决定都写 `product_admin_audit`（`auditDetailed`：日期、作者、作品、金额、原因、操作人）。

决定不是自动执行的：只有案卷决定通道的受托命令（`caseDecisionPath`）可以调用决定路由，直接 POST 返回 409 `workflow_decision_required`（与批 4 同）。

## 7. 管理端接口与 Business Admin 页面

Client `/admin/v1/product`（Business 转发为 `/internal/v1/business-admin/product`）：

| 路径 | 方法 | 说明 | 服务间 API id |
| --- | --- | --- | --- |
| `/creator-revenue` | GET | 读取：`day`（默认昨天）、`page`、`q`；返回规则最近 20 版、日结批次最近 30 个、当日明细（作者、作者名、作品、核销、已冲正，`micros` 以字符串）、汇总（净额、预估电池包、估值、已发放）、待审批与最近申请；按租户收窄（跨租户仅超级管理员） | `b2c.creator-revenue` |
| `/creator-revenue` | POST | `action:'rules'`（超级管理员）发布规则：`version`（当前最大版本）、`enabled`、`rate`、`cost`、`factor`、`exchange`、`minimum`、`settle_time`，校验同 V4，`version` 不符 409 `revision_conflict`，新版本次日生效；`action:'retry'`、`'reverse'`：提交申请（第 6 节） | 同上 |
| `/creator-adjustments/:id/decision` | POST | 工单命令：批准或驳回申请 | `b2c.creator-adjustments.decision` |

规则发布与申请都走现有管理写入口：要求 `Idempotency-Key`，写 `product_admin_audit`，同键同内容重放、异内容 409。

Business Admin 新页「创作者分成」（财务管理分组，菜单在「收益结算」之后）：

- **偏离**：差距清单写"「收益结算」扩展"。「收益结算」是订单分账页（`product_earnings`，只读代理页），与本批的聊天分成没有共同的数据与操作；为不改原页（K2），新增独立页面，菜单紧随其后。
- 页面：顶部"当前规则"（比例、系数、结算时间、是否启用、生效日）、"发布新规则"按钮（超级管理员）；日期选择（默认昨天）与日结状态（已结算、批次时间、未归属数、已发放电池包）；当日明细表（作者、作品、核销电量、已冲正、预估电池包）与搜索、分页；最近 30 个批次；最近申请（状态：待审批、已批准、已驳回）。每行"申请冲正"，页头"申请补结"，两者都先弹确认 Dialog，提交后提示"已提交审批，批准后才会执行"，并指向工单中心「创作者结算」。
- 菜单可见性：规则发布仅超级管理员；申请补结、冲正需 `product.creator.settle`；页面读取对所有可进「财务管理」的身份开放，由服务端按租户收窄（与「收益结算」同）。
- UI 样板、Dialog 关闭守卫、结果未知、重放键沿用批 4 的「系统通知」「徽章」页（`ActionDialog`、`useResourceRead`、`ListPage`）。
- 工单中心：来源「创作者结算」，详情只读展示申请，决定区「批准执行」「驳回」，驳回必填原因，预览写明"批准后按日整日重算并写入差额，不退款不扣回读者电量"。

## 8. 玩家端接口（F2）

Client `/api/v1`，登录后，仅 `GET`：

| 路径 | 说明 |
| --- | --- |
| `GET /creator/center?range=today\|30d\|year&page=` | 要求本人为已通过审核的创作者（`product_creators.status='approved'`），否则 403 `permission_denied`。返回：`packs`（电池包余额）、`works`（作品排行，至多 20，只含 `publication_id`、`title`、`packs`，按区间累计，当日取实时估算）、`turns`、`rooms`（区间内他人与本人作品的聊天消息数与新开会话数，只是计数）、`fans`、`collections`（区间内新增，仅计数）、`yesterday`、`settled`（昨天是否已结算）、`earned`（区间内已入账）、`estimate`（今日预估）、`rate`、`factor`、`enabled`、`settle_time`、`today`、`start`、`page`、`more`、`entries`（电池包分录，每页 10 条：`id`、`day`、`kind`、`delta`、`created_at`） |
| `GET /creator/works/:id/analysis?days=7\|30` 或 `?from=&to=` | 要求作品为本人已通过审核且公开或链接可见；周期 7、30 天或自定义（截至今天、最多 366 天，`days` 与 `from/to` 不能同时给），否则 400 `invalid_range`。返回：`name`、`read_count`、`today`、`start`、`end`、`visitors`、`senders`、`traced`、`starters`、`daily[]`（每天 `d`、`visits`、`turns`、`rooms`） |

数据来源：

- 收益：`creator_revenue_daily`、`creator_battery_*`、规则（第 4 节）；当日实时估算用与日结相同的事实查询。
- `turns`、`rooms`、`senders`、`starters`：`creator_turn_sources`（`kind='turn'` 且 `completed_at` 不空，排除作者本人已在写入时过滤；候选 `kind='candidate'` 不算发送）。会话按 `(account_id, conversation_id)` 首次完成回合的北京时间日期归日（V4 同）。
- `visits`、`visitors`：`product_usage_events` 中 `feature='work_view' AND result='success'`；任一事件没有账号时 `visitors` 为 `null`（V4 同：无法去重时不给人数）。
- `fans`：`product_relations`（`kind='follow'`、`status='active'`、`target_id=本人`、区间内新建）；`collections`：`product_collections` 区间内他人收藏本人作品的 `(账号, 发布)` 去重数，发布取 `publication_id` 或个人作品的 `source_publication_id`。
- 北京时间自然日与 V4 一致。

响应是纯计数与金额，不含读者账号、会话 ID、消息或作品正文；`rooms`/`starters` 只有数量。

## 9. 隐私边界

- 创作者接口与分析接口的响应字段是固定白名单，集成测试对整个 JSON 做递归扫描：不得出现读者账号 ID、会话 ID、请求键、消息文本、作品 `content`。
- 管理端日结明细只含作者、作品、金额，不含读者。`creator_turn_sources` 没有对外读取路径（无路由、无管理端接口）。
- 他人不可读：中心与分析按当前账号的 `account_id`；他人作品的分析 404（与"作品不存在"同一响应），未审核或私有作品同 404。
- 租户隔离：管理端读写按租户收窄；申请的 `tenant_id` 必须与作者账号租户一致；非超级管理员只能操作本租户。

## 10. 服务间授权

新增到 `packages/xinyuzhou-service-rules/src/service-apis.ts`（`business-to-client`，模块「创作者分成」）：`b2c.creator-revenue`（GET、POST）、`b2c.creator-adjustments.decision`（POST）。**部署时需要在 Service Admin「服务间通信 → 授权」为 Admin → Client 方向补勾这两项**，否则「创作者分成」页读写与补结、冲正工单的决定被节点拒绝。同时需要为提交补结与冲正申请的运营身份授予 `product.creator.settle`（超级管理员默认拥有）。两项授权都在 Platform 管理身份侧，本批不改 service-admin-server。同步更新 `docs/SERVICE_COMMUNICATION_AUTHORIZATION_DESIGN.md` 的目录表。

## 11. 玩家端

打开批 1 记为 deferred 的入口（`pw/` 下 `v1Features`）：

| 入口 | 变化 |
| --- | --- |
| 创作者收益（钱包内可折叠） | `creatorRevenue` 开关去掉，读 `GET /creator/center` |
| 创作者中心（我的创作 → 创作者中心） | 同上接口；本人为已通过审核的创作者时显示入口（`creator_approved` 沿用现有返回） |
| 作品数据分析（我的作品 → 已发布 → 数据分析） | `workAnalysis` 开关去掉，读 `GET /creator/works/:id/analysis` |

服务层改读 v1 字段（形状与 V4 一致，字段已按 V4 返回，不加转换层）。不新增页面设计，沿用 V4 页面。

## 12. 测试计划

| 层 | 用例（文件） |
| --- | --- |
| 迁移 | `tests/migration/creator-migrations.integration.mjs`：从 v27 库灌回合、会话、发布后升级到 v29，已有行数与 `max(id)` 不变；`generation_jobs` 已有任务不被补写事实；重复执行不变；空库安装全部版本；`capture_case_archive` 对原案卷域输出不变；规则种子为关闭；分录、规则表拒绝改与删 |
| 归属 | 触发器：读者用他人发布的个人作品发起回合写事实；用自己的作品、无来源发布、发布不存在不写；候选写；其他任务种类不写；会话删除后事实保留；`completed_at` 只在完成时写 |
| 日结 | `creator-revenue.integration.mjs`：只计 `chat_turn` 永久通用实扣（限时通用、免费、释放、失败不计）；排除作者本人；按北京时间日界线（前一日 23:59:59 与当日 00:00:00 归不同日）；取整向下；规则次日生效；规则关闭只写批次；没到结算时间 409；迟到流水补结后差额入账；同日重复执行分录不增、电池包不变；并发 10 个同日结只写一次；未归属计数；`settleNext` 补最早漏结日、一次一天 |
| 冲正 | 冲正额超界、未改变、`previous` 过期被拒；批准后差额为负的 `reverse` 分录；再批准重放不重复；冲正与补结顺序交换结果一致 |
| 工单 | `creator-settlement-workflow.integration.mjs`：非授权运营被拒；申请只写 `pending` 不动账；案卷进 Business 建工单；直接调决定路由 409；批准后执行并回写结果；驳回不动账；决定重放与冲突；跨租户申请拒绝；同对象重复申请 409；执行失败（`previous` 过期）工单为失败、申请保持待定 |
| 接口 | 创作者中心与分析：未审核创作者 403；他人作品 404；范围校验；`days` 与自定义互斥；分页；响应递归不含读者标识与正文；`enabled:false` 的空汇总 |
| 服务间 | `service-apis` 目录含两项，路径与路由一致 |
| 回归 | 批 2 `wallet-migrations`、`turn-orders`、`wallet-jobs`，批 4 `notices`、`notice-grant-workflow` 原样通过；`test:all`、`test:endpoints` 失败名与基线相同 |
| Business Admin | 「创作者分成」页测试（规则发布、申请冲正的关闭守卫、提交中、结果未知、权限显隐）、工单域「创作者结算」展示与决定；`bun run test`、`bun run build` |
| 玩家端 | typecheck、build、单元；集成对真实本地 Client：中心、分析、权限、隐私扫描；E2E：创作者中心与数据分析入口可见 |

回归基线沿用批 4：`test:all` 失败 6、`test:endpoints` 失败 2。

## 13. 分步

| 步 | 内容 |
| --- | --- |
| 5-0 | 本文 |
| 5-1 | v28：表、种子、触发器、归属事实；日结核心（业务层、仓储、`settleDay`、`settleNext`）与集成测试 |
| 5-2 | 唯一 worker 接入、规则发布与管理端读取接口、服务间目录（`b2c.creator-revenue`） |
| 5-3 | v29、Business 0052、补结与冲正申请、工单域、决定路由、服务间目录（`b2c.creator-adjustments.decision`） |
| 5-4 | 创作者中心与单作品分析接口、隐私扫描、端点用例 |
| 5-5 | Business Admin「创作者分成」页与工单域「创作者结算」 |
| 5-6 | 玩家端打开入口 |
| 5-7 | 验收记录与差距清单 |

实施记录、验收表、偏离与待决在本文后续章节追加。

## 14. 实施记录（2026-12-30）

### 14.1 提交

| 步 | commit | 内容 |
| --- | --- | --- |
| 5-0 | `550d2604` | 本设计 |
| 5-1 | `9e8e5cc2` | product v28、billing v10；作者归属触发器、日结（业务层、仓储）与 `creator-revenue.integration.mjs`（F1） |
| 5-2 | `8a8bfbc9` | 日结接入唯一 worker 的每分钟批处理；管理端读取日结与规则、超级管理员发布规则；服务间授权 `b2c.creator-revenue`（F1、H7） |
| 5-3 | `a1554420` | product v29、Business 0052；补结与冲正申请、工单域「创作者结算」、决定路由；服务间授权 `b2c.creator-adjustments.decision`（H7） |
| 5-4 | `fb359444` | 创作者中心与单作品分析接口、隐私扫描、端点用例（F2） |
| 5-5 | `3d32dbcd` | Business Admin「创作者分成」页与工单域「创作者结算」；读取补 `tenants` 与每项作者所在租户（H7） |
| 5-6a | `08249161` | `/creator/reviews?view=directory` 补 `creator_approved`，玩家端据此显示创作者中心入口（F2） |
| 5-6b | `05c4be92` | 玩家端打开创作者收益、创作者中心、作品数据分析入口（F2） |
| 5-7 | 本记录所在提交 | 验收记录与差距清单 |

### 14.2 与设计的偏离与说明

| 项 | 设计 | 实际 | 原因与影响 |
| --- | --- | --- | --- |
| 电池包入账 | 第 1 节写"入电池包"，任务要求"入账复用批 2 账本函数" | 电池包是创作者自己的账（`creator_battery_*`），**没有调用任何账本写函数，也没有新增账本函数**；批 2 账本只被读取（`billing.entries`、`billing.chat_turns`） | V4 的电池包"独立记账，未开放领取、兑换或提现"。把电池包记进电量账本等于新增一条凭空造电量的路径，与"批 1–4 账本行为不变"冲突。电池包的用途见 14.5 第 1 项 |
| billing v10 | 2.1 写"账本侧不加索引" | 加了 `0010-creator-charge-day.sql`：`entries (created_at) WHERE kind='settle' AND reason='chat_turn' AND amount<0`，只是索引，没有函数、列、行的变化 | 日结与创作者中心按北京时间读一天的聊天扣费，没有该索引是全表扫描。建索引持 SHARE 锁（阻塞写入、不阻塞读取），与 `entries_user_page` 同样须在无流量或维护窗口迁移 |
| `generation_jobs` 触发器 | 设计 3 | 触发器建在核心表 `generation_jobs` 上，`scripts/migrated-table.mjs` 的期望目录同步列入两个触发器（否则 `versioned-migrations` 的目录比对失败） | 任务创建与回合计费代码一行未改，归属在同一条 INSERT 里冻结 |
| 种子规则 | 关闭 | 同；效果是升级后不发放，运营发布第一版规则后**次日**才开始分成 | V4 种子是启用的；v1 遵守"未发布配置时不生效" |
| 「收益结算」页 | 差距清单写"「收益结算」扩展" | 新增独立页「创作者分成」，菜单紧随「收益结算」 | 「收益结算」是订单分账的只读代理页，与聊天分成没有共同的数据与操作，不改旧页 |
| 补结的权限 | 第 6 节"超级管理员或持 `product.creator.settle`" | 冲正：超级管理员，或持该权限的租户运营（只能处理本租户作者）；**补结整日只限超级管理员** | 补结重算所有作者的当日账，不属于任何一个租户 |
| `creator_approved` | 第 11 节写"沿用现有返回" | v1 的 `/creator/reviews` 没有这个字段（批 1 起「申请创作者」按钮对已通过的创作者也显示），5-6a 在目录视图补了它，只增不减 | 没有它玩家端看不到创作者中心入口 |
| 管理端读取 | 第 7 节 | 额外返回 `tenants`（超级管理员）与每项 `tenant_id`、最近 20 条申请 `adjustments` | 申请要指定审批工单所属租户，冲正的租户必须是作者所在租户 |
| 未归属数 | 第 3 节 | 只统计"有作者归属但发布已删除或改归他人"的扣费；与作者本人或没有发布来源的扣费都不进日结，也不计入未归属 | V4 用左连接，把所有没有归属的扣费都算作未归属，在 v1 里（绝大多数会话不是从发布作品来的）这个数没有意义 |
| 历史消费 | 未写 | 升级前创建的任务没有归属事实，不补算；日结只计规则创建之后的账本行 | 归属在任务创建时才冻结，升级前的作者无法可靠还原 |
| 玩家端整页清单 | `v1DeferredPages` | 清单现在为空数组；单元测试、E2E 深链断言相应改为"作品数据分析已开放" | 批 5 打开了最后一个整页入口 |
| 视觉验收 | 浏览器检查 | **未做**。「创作者分成」页与工单详情只有 jsdom 测试和构建；玩家端创作者中心与数据分析有一条浏览器用例，没有浅色、深色、窄屏的逐页截图 | 本轮不做视觉评审 |

### 14.3 验收表（差距清单第 6 节批 5）

| # | 要求 | 结论 | 证据 |
| --- | --- | --- | --- |
| 1 | 日结只计已结读者实扣 | 通过：只读 `kind='settle'`、`reason='chat_turn'`、`amount<0` 且原单 `state='charged'` 的永久通用扣款；限时通用、免费、释放、退款类分录都不计；北京时间 23:59:59 与次日 00:00:00 归不同日；真实走批 2 的 `turn_reserve`、`turn_settle` 产生的分录能被读到，`turn_release` 的不计 | `creator-revenue.integration.mjs`（日结、真实账本两项） |
| 2 | 排除作者本人 | 通过：归属在任务创建时冻结，作者读自己作品的副本、副本无来源发布、来源已不存在都不写事实；结算时再按 `reader<>author` 过滤；候选算扣费、不算"发送" | 同上（归属一项）、`creator-center.integration.mjs` |
| 3 | 同日重复执行不重复入账 | 通过：整日重算、与已入账求和做差；同一天再跑分录不增、电池包不变；10 个并发结算同一天只写一条；两个调度器同时跑只有一个有事可做；迟到流水补入为 `supplement` 差额；规则关闭的日只写批次 | 同上（重复一项）、`creator-admin.integration.mjs`（调度器一项） |
| 4 | 补结与冲正经工单 | 通过：申请只写 `creator_adjustments`（`pending`）不动任何账；案卷进入 Business 建工单；直接调决定路由返回 409；批准在工单自己的事务里整日重算并入差额，驳回只记录；决定重放返回原结果、换结论被拒；`previous` 过期时整步失败、申请保持待定；同一对象只允许一张待审批申请；跨租户、无权限被拒 | `creator-settlement.integration.mjs`、`creator-settlement-workflow.integration.mjs`、Business Admin `creator-revenue.test.tsx` |
| 5 | 创作者中心与单作品分析不返回读者身份或正文 | 通过：响应字段是固定集合，用例对整个 JSON 递归扫描读者账号、会话标识、请求键与作品简介；他人作品、私有作品、未审核作品的分析都是同一个 404；未通过审核的账号读不到中心；玩家端集成与浏览器用例同样扫描 | `creator-center.integration.mjs`、玩家端 `creator.integration.test.ts`、`creator.e2e.test.ts` |
| 6 | 迁移只追加 | 通过：product v28、v29、billing v10、Business 0052 只追加；v27 灌数据后升级，行、任务、案卷域输出不变，旧任务不补写事实，重复执行不变；规则与分录表拒绝改与删 | `creator-revenue.integration.mjs` 末项、`creator-settlement.integration.mjs` 末项；批 2 的 `wallet-migrations` 定义哈希与批 4 的 `notices` 回归通过 |
| 7 | 批 1–4 与现有账本行为不变 | 通过：账本函数定义哈希不变（`wallet-migrations`），`test:all`、`test:endpoints` 的失败名与基线相同；`capture_case_archive` 对原有案卷域输出不变，通知发奖工单用例通过 | 见 14.4 |
| 8 | 服务间授权目录 | 通过：`b2c.creator-revenue`、`b2c.creator-adjustments.decision` 登记在 `packages/xinyuzhou-service-rules/src/service-apis.ts`，授权设计文档 4.4d 有目录行与补授权说明；管理页读写与工单决定经 Business 转发的路径由 `creator-admin`、`creator-settlement-workflow` 走通 | `service-apis.ts`、`SERVICE_COMMUNICATION_AUTHORIZATION_DESIGN.md` |
| 9 | 唯一 worker | 通过：日结放在每分钟批处理里，该批处理只在 `legacy` 或持租约的完整 `worker` 进程运行；失败只记录异常名，下一分钟重试，批次与分录同事务 | `creator-admin.integration.mjs`（调度器一项）、`runtime/application.ts` |
| 10 | 玩家端入口 | 通过：创作者收益、创作者中心、作品数据分析三处入口打开，`creatorCenter`、`workAnalysis` 开关去掉，整页路由开放 | 玩家端单元 60、集成 133、E2E 25 |

### 14.4 验证与基线

| 项 | 结果 |
| --- | --- |
| xinyuzhou-api `bun run test`（指定环境前缀） | 133 通过 |
| 两份 `bunx tsc --noEmit`（`tsconfig.json`、`tsconfig.production.json`） | 通过 |
| `test:all` | 725 项，719 通过，失败 6 项，与基线同名（500 simultaneous business reads、business verification history、customer ordering、pilot tenant、procurement account、review facets） |
| `test:migration` | 694 项，688 通过，失败 6 项，同上（批 4 为 637 项） |
| `test:endpoints` | 2926 个请求，2924 通过；失败 2 项（`HTTP core works, personas, conversations and durable task lifecycle`、`authentication HTTP endpoints complete registration…`），与基线同名；新增两条创作者路由在 `operations-commerce.test.mjs` 有 HTTP 用例，路由清单检查通过 |
| `test:envelope` | node 与 bun 各 1 项通过 |
| service-rules 包 `bun run test`、`check` | 6 项通过，类型检查通过 |
| xyuno-business-admin | `bun run test` 170 个文件、1175 项通过（批 4 为 169、1168）；`bun run build` 通过 |
| xyuno-player-web | `typecheck`、`build` 通过；单元 60、集成 133（16 个文件）、E2E 25（12 个文件，`PLAYER_WEB_E2E_PORT=18183`）全部通过 |
| 三个服务 `bun install --frozen-lockfile` | `xinyuzhou-api`、`business-admin-server`、`client-server` 均通过，锁文件无改动 |

新增的后端用例：`creator-revenue`（10 项）、`creator-admin`（3 项）、`creator-settlement`（4 项）、`creator-center`（3 项）与 `split/creator-settlement-workflow`（1 项，含 6 个子项）。测试数据全部用北京时间的相对日期，只有创作者中心的年范围一项在年初 40 天内跳过比较，其余不依赖运行日期。

### 14.5 待决与已知事项

1. **电池包的用途**：V4 与本批都没有领取、兑换或提现。要把电池包换成电量或现金，需要用户决定换算与审批，再单独设计（会写账本，须走批 2 的函数并带幂等键）。
2. **上线规则**：种子规则关闭。何时启用、比例与系数（V4 默认 15%、0.1、次日 14:00）由超级管理员在「创作者分成」页发布，次日生效。
3. **运维补授权**：在 Service Admin「服务间通信 → 授权」为 Admin → Client 方向补勾 `b2c.creator-revenue`、`b2c.creator-adjustments.decision`；提交冲正申请的运营身份需 `product.creator.settle`；工单流程需在「创作者结算」来源下发布后申请才会进入审批。
4. **迁移顺序**：先迁移 Client 库（product v28、v29，billing v10），再启动新版 worker，HTTP 角色只检查版本；billing v10 在 `entries` 上建索引持 SHARE 锁，须在无流量或维护窗口执行；Business 案卷库 0052 随 Business 库迁移。
5. **读者注销**：`creator_turn_sources` 只含账号 ID、请求键、会话 ID、发布 ID，注销后保留（用于未结算日与已入账日的核对），没有任何读取路径。是否需要在注销时清理已结算日的事实，待用户或法务决定。
6. **记忆类子单**：批 6 的记忆整理会产生带 `parent_action` 的子单，V4 让它们跟随主操作归属；本批 `chat_turns` 里没有这类单，批 6 随入口补归属。**已补**：批 6 第二轮（`1e2036ce`）让记忆任务在创建时按同一条链冻结归属，已结算的块与回合一起分成，见[批 6 设计](BATCH6_CHAT_ENHANCE_DESIGN_20261230.md) 13.7.2。
7. **历史消费**：升级前的聊天消费不分成（没有归属事实）。需要追补时，要先确定可靠的还原来源。
8. **视觉验收**：「创作者分成」页、工单详情、玩家端创作者中心与数据分析未做浅色、深色、窄屏的逐页截图。
