# 批 2 钱包与计费：实施设计（2026-12-29）

依据：[V4 功能差距清单](V4_FEATURES_ON_V1_GAP_20261229.md) 第 6 节批 2（D1、D2、D3、B3、H3、H4、H5）与第 7 节决定 4；[玩家端接 v1 设计](PLAYER_WEB_ON_V1_DESIGN_20261229.md) 4.2（网关账务 I4）与 3.5。V4 取自 `8c08553`（只读，`git -C /Users/markqin/xb-project/xyuno-v2 show 8c08553:<path>`）。本文先于代码提交，按步骤实施，每步一个 commit。实施记录与验收表在本文第 12 节追加。

路径约定：`api/` 指 `xyuno-backend/services/xinyuzhou-api/src/`；`ddl/` 指 `xyuno-backend/services/xinyuzhou-api/backend/`；`v4/` 指 V4 `packages/business-core/billing/`。

## 1. 范围与不变量

做：回合原单（报价、预留、结算、释放、结果未知到期释放）、四类余额、限时批次、FREE 每日次数、签到与会员每日权益、运营发布（用途单价与权益，按 revision）、钱包只读视图、电卡视图、玩家端积分中心与回合报价、好友邀请双向待领奖励。

不做：支付渠道与真实订单（批 3）；创作者日结（批 5）；记忆整理、状态栏生成等对话增强本身（批 6，本批只把它们的单价和执行用途登记进价格版本）。

不变量（回归测试逐条证明）：

1. 现有账本函数 `billing.adjust`、`reserve`、`finish`、`reconcile`、`wallet_view` 的定义、签名与返回值不改，迁移里没有对它们的 `CREATE OR REPLACE`。免费余额、限时电量用新函数与新列。
2. 迁移只追加：billing 组件新增 v6–v9，product 组件新增 v21；不改已应用 SQL 与 `migrations/0001-catalog.json`；新增列都有默认值，现有行与现有分录不被改写。空库与 v1 现有库（v5 已应用并有数据）上都可执行，重复执行不变。
3. 现有钱包在新列上为 0；现有 `held` 只来自网关的 `executions`。新的回合预留也写 `held`，所以 `billing.reserve` 看到的可用额同时扣除回合预留。
4. 一个功能未发布配置时不生效：没有用途价格版本、没有权益策略时，`/models`、回合接口、签到、`/commerce/*` 的返回与现在一致，不创建原单。
5. 外部副作用（扣款、发奖）只在账本函数的事务里完成，使用确定性幂等键；重放返回原结果，同键不同内容返回 409，不换键重发。

## 2. 表结构与迁移

所有迁移文件放 `ddl/migrations/`，在 `src/data/migrations/manifest.ts` 的 `increments` 注册。SQL 里对象一律写 `billing.` 前缀（运行时替换为实际 schema）。

### 2.1 billing v6 `0006-free-balance.sql`

| 对象 | 内容 |
| --- | --- |
| `billing.wallets` | 加 `free_balance`（永久免费，0–9e15）、`free_held`（0–`free_balance`），默认 0 |
| `billing.entries` | 加 `free_amount`、`free_held_change`、`timed_amount`、`timed_held_change`、`timed_general_amount`、`timed_general_held_change`，默认 0。附加触发器只拦 UPDATE/DELETE，加列不触发 |
| `billing.reward_day(at)`、`billing.next_reset(at)` | 北京时间 04:00 切日：`((at AT TIME ZONE 'Asia/Shanghai') - interval '4 hours')::date`；下次重置为次日 04:00 |
| `billing.adjust_free(t,u,op,delta,why,meta)` | 新函数，永久免费余额的入账与扣减；校验、幂等（`adjust:`||op，金额、原因、元数据任一不同返回 409）与 `adjust` 同规则；同一 `op` 已用于通用余额时返回 `idempotency_conflict`。V4 把 `adjust` 改写为调用 `adjust_bucket`，这里不改 `adjust` |

### 2.2 billing v7 `0007-timed-grants.sql`

| 对象 | 内容 |
| --- | --- |
| `billing.timed_grants` | 限时批次：`id`、`tenant_id`、`user_id`、`operation_id`（每用户唯一）、`bucket`（`free`／`general`）、`reason`、`metadata`、`requested`、`granted`、`remaining`、`held`、`issued_at`、`expires_at`、`policy_revision`。约束 `held ≤ remaining ≤ granted ≤ requested` |
| `billing.expire_timed(t,u)` | 在钱包行锁内把已到期且未被占用的剩余量过期，记一条金额为 0 的分录（`point_expiry`）；被回合占用的部分留到该回合决定后再过期 |
| `billing.issue_timed(t,u,op,amount,why,meta,bucket,limit_micro,partial,quantum,policy_rev)` | 发放一个批次：过期清理 → 持有上限（`limit_micro` 为上限，`partial` 为超额时是否部分发放，`quantum` 为取整单位）→ 写批次与分录 `adjust:`||op。到期时刻为下一个 04:00（`next_reset`）。同键同内容重放，不同内容 409；`adjust:`||op 已被通用或免费入账占用时 409 |
| `billing.timed_view(t,u,at,bucket)` | 某类限时电量的可用额、占用额与最近到期批次 |
| `billing.wallet_balances(t,u)` | 四类余额的统一视图，不改 `wallet_view` |
| `billing.sweep_timed(batch)` | 对有到期批次的钱包逐个加锁过期（`SKIP LOCKED`），供唯一 worker 周期调用 |

### 2.3 billing v8 `0008-turn-orders.sql`

| 对象 | 内容 |
| --- | --- |
| `billing.purpose_prices` | 运营发布的用途价格版本，追加式：`revision`、`rules`（数组，每行 `purpose`、`model`、`price`、`free_price`、`allow_free`）、`settings`（`short_memory` 收费线与默认周期等）、`updated_by`、`effective_at` |
| `billing.chat_turns` | 回合原单。`action_id`（主键，由账号与幂等键派生）、`account_id`、`tenant_id`、`user_id`、`intent`（请求内容指纹）、`operation`（`turn`、`candidate`、`replace`、`rewrite` 及记忆类）、`model`、`model_revision`、`purpose_revision`、`price`（通用单价）、`free_price`（免费单价，0 表示不可用免费电量）、`general_share`（通用份额）、`free_share`、`timed_share`（限时免费）、`timed_general_share`（限时通用）、`state`（`reserved`、`charged`、`released`、`free`、`rejected`）、`reason`、`request_id`（对应任务的幂等键）、`free_quota_day`、`created_at`、`deadline`、`decided_at` |
| `billing.timed_allocations` | `(action_id, grant_id, amount)`：回合占用的批次明细，按批次到期顺序分配；结算与释放都按这张表回写，不重新分配 |
| `billing.turn_reserve(...)` | 建单并预留（5.2） |
| `billing.turn_settle(action_id)`、`billing.turn_release(action_id, why)` | 结算、释放，幂等 |
| `billing.turn_defer(action_id, seconds)` | 任务仍在运行时顺延到期时间，最长到创建后 24 小时 |
| `billing.turn_reconcile(batch)` | 释放已到期未决定的原单，不会虚构扣款 |
| `billing.turn_status(action_id)` | 读原单与钱包快照 |

### 2.4 billing v9 `0009-benefit-policies.sql`

`billing.benefit_policies`：`revision`（主键，追加）、`daily_plan`（是否启用每日权益）、`opening`（普通用户注册赠电）、`daily`（普通用户每日签到电量）、`free_rounds`（每日 FREE 次数，1–9999）、`tiers`（数组：`id` 为会员商品 id，`name`、`opening`、`daily`、`unlimited`）、`rewards`（每种发放来源的余额类别与限时持有上限）、`updated_by`、`created_at`。读取始终取最大 revision。

### 2.5 product v21 `0021-invite-payouts.sql`

只给 B3 用，见第 10 节：`product_invite_payouts`、`invite_turn_evidence`，`product_invites.reward_snapshot`、`conversation_claimed_at`（若已存在则跳过）。不改已有行。

## 3. 四类余额与混合扣款

| 类别 | 存放 | 可用额 |
| --- | --- | --- |
| 永久通用 | `wallets.balance` / `held` | `balance − held` |
| 永久免费 | `wallets.free_balance` / `free_held` | `free_balance − free_held` |
| 限时通用 | `timed_grants`（`bucket='general'`） | 未到期批次的 `remaining − held` 之和 |
| 限时免费 | `timed_grants`（`bucket='free'`） | 同上 |

一个回合有两个单价：`price` 为通用单价，`free_price` 为免费单价（`allow_free` 为真且两价都大于 0 时才有）。分配规则取 V4 `funding.mjs`，金额均为微积分整数：

1. 免费部分：`timed = min(限时免费可用, free_price)`，`free = timed + min(永久免费可用, free_price − timed)`。
2. 通用份额：`free_price > 0` 时 `general = ceil(price × (free_price − free) / free_price)`（用 BigInt/`numeric` 取整，只在最后一步进位），否则 `general = price`。
3. 通用份额里先用限时通用：`timedGeneral = min(限时通用可用, general)`，其余 `general − timedGeneral` 走永久通用。
4. 免费不足需要补通用时（`free_price > 0` 且 `general > general_limit`）拒绝，代码 `free_balance_insufficient`；`general_limit` 是玩家本次授权用通用电量补扣的上限，默认 0。通用不足拒绝，代码 `insufficient_balance`。
5. 限时批次在每一类里按 `(expires_at, id)` 升序依次占用，写进 `timed_allocations`。

预留把永久份额记到 `held`／`free_held`，限时份额记到批次的 `held`。结算时永久份额同时减 `balance`／`held`，限时份额减批次 `remaining`／`held`。释放只减 `held`。结算与释放按预留当时的份额与明细回写，不重新分配。批次在占用期间到期时，只过期没被占用的部分；被占用的部分随原单决定。

## 4. 回合报价与原单冻结（D1）

### 4.1 价格版本

运营在 Business Admin 发布「用途价格」：一次提交整张规则表和设置，`expected_revision` 与当前 revision 一致才追加 `revision + 1`。规则行为 `(purpose, model)` 的 `price`、`free_price`、`allow_free`。用途集合：核心 `turn`（正常聊天）、`replace`（修改后发送）、`candidate`（重新生成）、`rewrite`（AI 改写）；记忆 `summary`、`short`、`long`、`regenerate`。规则校验取 V4：单价 0–9e15 整数；`allow_free` 为真时两个单价都须大于 0；免费模型 `qwen3.7-plus` 的行固定为 0。设置含 `short_memory`（`charge_below`、`default_interval`，均 5–20 的整数，初始 15，H5）。

没有任何版本（revision 0）时不报价、不建单。

### 4.2 报价

`GET /api/v1/chat-turns/quotes` 返回每个可用模型的报价，同样的对象并入 `GET /api/v1/models` 每行的 `chat_quote`（仅在已发布版本时）：

```
{model, revision, purpose_revision, rule_version: 2, available,
 prices: {turn, replace, candidate, rewrite, ...}, free_prices: {...}, charge_modes: {...},
 max_charge, wallet_available, wallet_free_available,
 daily_free?: {day, resets_at, limit, used, remaining, unlimited, signed_in}, short_memory}
```

`available` 由 Platform 下发的模型目录决定（第 8 节）：模型不在当前有效快照里，或没有价格行，则为假。启用每日权益时，免费模型的各单价按 V4 `dailyQuote` 归零并带 `daily_free`。

### 4.3 建单

玩家在 `POST /conversations/:id/turns` 与 `/candidates` 的请求体带 `chat_quote`：`{model, revision, purpose_revision, max_charge, rule_version: 2, general_limit?}`。`enqueue` 在入队前：

1. 读会话模型；与 `chat_quote.model` 不一致返回 400。
2. 计算 `action_id = 'turn:' + sha256(account_id + ':' + Idempotency-Key)` 与 `intent`（会话、操作、模型、锚点、输入、报价的指纹）。
3. 调 `billing.turn_reserve`。价格版本已更新或报价不符返回 409 `chat_price_changed`；其余拒绝码见 5.2。拒绝也落一条 `rejected` 原单作为墓碑，同键重放返回原拒绝，不会因延迟重试被复活。
4. 在任务入队的事务里核对会话模型仍与原单一致；入队失败则立即释放原单。

操作映射：`turn` 对应 `turn`，`candidate` 且带 `instruction` 对应 `rewrite`，否则 `candidate`（`replace` 与记忆类 v1 的回合体没有对应入口，不由此创建）。已冻结的价格版本在原单里：`price`、`free_price`、各份额、`model_revision`、`purpose_revision` 一经写入不可改，由 `billing.chat_turns` 的触发器强制。

### 4.4 结算与释放

- 任务成功（`completed`）→ `turn_settle`：状态 `reserved → charged`，按份额扣款。
- 任务失败、取消 → `turn_release('failed' | 'cancelled')`。
- 任务终态处理放在 `JobsService.execute` 的收尾处（读 `jobOutcome` 之后）与 `cancel` 里，调用失败只记录，由到期清扫兜底。
- 价格为 0 的回合（免费模型且未启用每日次数）状态为 `free`，不预留、不结算；仍写原单，用于每日 FREE 计数。

### 4.5 结果未知与到期

原单创建时 `deadline = now + 20 分钟`。唯一 worker 每 60 秒清扫：

1. 取到期的 `reserved` 原单；按 `request_id` 查任务：`completed` → 结算；`failed`、`cancelled` 或没有任务 → 释放，原因 `unconfirmed`；`pending`、`running` → `turn_defer` 顺延 10 分钟，最长到创建后 24 小时，之后按未确认释放。
2. 释放不产生扣款，只写 `held` 回退。已释放的原单收到晚到的成功结果时不再扣款（`turn_settle` 对 `released` 返回 `ok` 且 `state='released'`）。
3. 清扫并入现有每分钟批处理（`runtime/application.ts` 的 `assetSweep`），仅在完整 worker 上运行，保持单一调度器。

## 5. 账本函数细则

### 5.1 通用规则

所有写函数先锁钱包行（`INSERT ... ON CONFLICT DO NOTHING` 后 `SELECT ... FOR UPDATE`），再锁原单与批次，顺序固定：钱包 → 原单 → 批次。分录 `entries` 的 `operation_id` 为 `chat:hold:<action>`、`chat:end:<action>`、`adjust:<op>`，已有唯一约束保证幂等。错误统一返回 `jsonb`：`{ok:false, http, code}`，与现有函数同形。

### 5.2 `billing.turn_reserve`

入参：`t,u,account_id,action_id,intent,operation,model,model_revision,purpose_revision,price,free_price,general_limit,quota_day,quota_limit,ttl_seconds`（`quota_limit` 为空表示不限次）。流程：

1. 参数校验（长度、范围、`price ≥ free_price` 不要求，`free_price > 0` 时 `price > 0`）。
2. 锁钱包；`action_id` 已存在：账号、租户、用户与 `intent` 一致则返回原单（`replay:true`，含拒绝墓碑），否则 409 `idempotency_conflict`。
3. `expire_timed`。
4. FREE 计数（`quota_limit` 非空）：统计同账号 `free_quota_day = quota_day` 且 `operation` 为核心用途、状态为 `charged`／`free`，或 `reserved` 且未到期的原单；`≥ quota_limit` 则拒绝 `free_daily_limit`。
5. 按第 3 节分配；不足则拒绝。
6. 写原单与分录，更新 `held`、批次 `held`、`timed_allocations`。

### 5.3 `billing.turn_settle` 与 `turn_release`

锁钱包、锁原单；`reserved` 才改变状态；`charged`、`free` 重放返回原结果；`turn_settle` 遇 `released` 返回 `state='released'` 不扣款；`turn_release` 遇 `charged` 返回 `state='charged'` 不退款（退款走 `adjust`，不由释放承担）。结算后对钱包调用 `expire_timed`（释放时一并清理被占用后到期的批次）。

## 6. FREE 每日次数与签到（北京时间 04:00）

- 奖励日 `reward_day(at)`：北京时间 04:00 之前算前一天。`next_reset(at)` 为下一个 04:00。FREE 计数、签到、会员每日、限时批次到期用同一组函数，不在应用层各自算日期。
- FREE 次数只在启用每日权益（`daily_plan`）时生效：普通用户每日 `free_rounds` 次（默认 20），有效会员（`tiers` 里 `unlimited` 为真的商品有未过期、未撤销的权益）不限次。次数按原单计，失败释放的原单不计入。
- 签到 `POST /api/v1/growth/checkin`：当天（奖励日）一次；会员档位取该账号当前最高档的 `daily`，否则取普通用户 `daily`；入限时通用批次，操作号 `checkin:<day>`，到期为下一个 04:00。同日重放返回原结果。同时写 `product_checkins`（`day` 为奖励日），使原 `/commerce/checkins` 在同一天返回重放，不会双领。
- 其余每日奖励（会员每日领取 `/points/membership-daily-claims`）并入签到：启用每日权益后返回 `{items: [], daily_plan: true}` 的每日任务，与 V4 一致。

## 7. 每日权益与运营发布（H3、H4、H5）

### 7.1 权益策略（H3）

Business Admin 新增页面「权益」（商品与活动分组），读写 `GET/POST /admin/v1/product/benefits`。提交：`expected_revision`、`daily_plan`、普通用户 `opening`、`daily`、`free_rounds`、`tiers[]`、`rewards{sources, limits}`。校验：电量 0–1,000,000 整数点；`free_rounds` 1–9999；启用每日权益时来源受限（注册只发永久，签到与会员每日只发限时通用，会员开通只发永久通用），其余按 V4 `reward-policy.mjs`；限时通用持有上限 1–1,000,000 点，默认 9,999 点，`overflow` 为 `partial` 或 `reject`。`expected_revision` 不符 409 `revision_conflict`；内容未变化返回当前版本，不追加。

### 7.2 用途单价与双价（H4）

「模型计价」页新增「用途价格」页签，读写 `GET/POST /admin/v1/product/purpose-prices`，仅超级管理员（与现有 `prices` 同权限）。模型上下架与执行路由不在此页。

### 7.3 短期记忆设置（H5）

`settings.short_memory` 随用途价格版本发布，在同一页签里编辑。本批只存储与下发（报价里带 `short_memory`），不实现记忆整理。

### 7.4 审计与 revision

两条发布路径都走现有的管理写入口：要求 `Idempotency-Key`、`expected_revision`，同请求同键重放，写 `product_admin_audit`（`method path` 与结果标识），租户收窄规则与现有 `prices` 一致。发布后的版本只追加，不改。

### 7.5 服务间 API

新增到 `packages/xinyuzhou-service-rules/src/service-apis.ts`（`business-to-client`），模块「计费与价格」：`b2c.purpose-prices`（读取与发布用途价格）、`b2c.benefits`（读取与发布权益）。未在已保存授权里的接口保持拒绝：**部署时需要在 Service Admin「服务间通信 → 授权」里勾选这两项**，否则 Business Admin 的对应页面读写会被节点拒绝。写入 `xyuno-backend/docs/` 的部署说明（见第 11 节）。

## 8. Platform 下发字段

决定 4：模型上下架与执行路由由 Platform 下发。现状与本批做法：

| 项 | 来源 | 做法 |
| --- | --- | --- |
| 模型是否上架、路由、窗口、权限 | 现有模型快照 `models[]`（`business/model-sync.ts` 校验，`validate()`） | 不改格式。报价的 `available` 取自当前有效快照：模型在快照里且授予了对话权限，且存在价格行 |
| 按用途选执行模型 | 现有快照没有这个字段 | 快照增加**可选**字段 `purposes`：`[{purpose, model}]`，只允许记忆类与状态栏用途，`model` 必须在同一快照 `models[]` 里。校验放宽为"没有该字段也合法"，现有快照与测试不受影响。Client 只读，核心用途（`turn`、`replace`、`candidate`、`rewrite`）的模型由玩家选择 |
| 单价、双价、`allow_free` | Business Admin 发布，不进快照 | 价格行按 `(purpose, model)` 存放，不含 `selected` |
| 写入快照的 Platform 侧生产者 | `service-admin-server/src/business/model-distribution.ts` | **本批不改**：服务管理后端的重写与其测试由另一会话维护。`purposes` 字段由 Client 接受并在 `/chat-turns/quotes` 里体现，生产者与 Service Admin 配置页作为待决事项（第 12 节） |

## 9. 钱包视图（D3）与玩家端接口

均为 Client `GET`/`POST`，前缀 `/api/v1`，游标分页沿用 v1 规则（`limit` 1–100，`cursor` 不透明，服务端游标）：

| 路径 | 内容 |
| --- | --- |
| `GET /wallet/sources` | 四类余额（点数十进制字符串）、`available`、`free_available`、限时批次最近到期、每日 FREE 状态；`view=turn_cards`、`view=turn_card_history`、`view=reward_progress` 三个子视图 |
| `GET /wallet/entries` | 分类流水（`view=timeline` 与分类过滤：消耗、充入、奖励、过期），含消耗明细（模型、操作、原单号） |
| `GET /wallet/profile` | 等级与邀请摘要 |
| `GET /points/timed-rewards` | 限时电量状态与策略（持有上限、重置时间 `04:00`、时区） |
| `GET /points/daily-tasks`、`GET/POST /points/membership-daily-claims` | 启用每日权益后为合并后的空任务与已并入签到的说明；未启用时 409 `reward_unavailable` |
| `GET /points/order-history`、`GET /points/first-recharge-record` | 只列状态为已支付的订单（v1 沙箱订单），首充记录取最早一笔 |
| `GET /points/checkin-cards` | 活动电卡 |
| `GET/POST /growth/checkin` | 签到状态与签到 |
| `GET /chat-turn-cards`、`GET /chat-turn-cards/:id/uses` | 电卡列表与使用记录 |
| `GET /chat-turns/quotes`、`GET /chat-turns/:action_id` | 报价、原单状态 |

电卡（`turn card`）= 带 `config.card` 的 `product_entitlements`：绑定作品与模型路线的有限轮次。本批只读：发放来源是活动与后续批次，持有、使用记录由原单（`request_id` 与电卡关联）回写的部分属于电卡消耗，**本批不发电卡、不按电卡扣款**，视图读已有权益并在没有电卡时返回空列表；消耗记录字段按 V4 形状返回。

支付相关的 `/points/packs`、`/points/memberships`、`/points/orders*`、`/points/membership-orders*`、`/points/apple-receipts/*`、`/wallet/...` 的充值入口仍为批 3 的 deferred，不在本批打开。

## 10. B3 好友邀请双向奖励

- 绑定时快照奖励（保存在 `product_invites.reward_snapshot`）：`bind_reward`、`conversation_reward`、`invitee_reward`、`delivery: 'claim_timed'`。
- 注册即绑定：邮箱注册请求接受可选 `friend_code`（V4 同名字段），注册事务里按现有 `inviteBind` 的校验（不能自邀、不成环、租户一致）绑定。已有 `POST /growth/invite/bind` 保持不变。
- 对话资格：被邀请人在绑定后完成一次服务端回合即满足；证据表 `invite_turn_evidence`（来源 `main_turn`）由 `JobsService` 回合成功后幂等写入，同时仍接受现有 `business_action_ledger` 的 `conversation.turn` 完成记录。
- 领取：`POST /growth/invite/claim` 增加 `{all: true}`，一次领取全部待领取金额，合并成一个限时通用批次，同事务写 `product_invite_payouts`（`(beneficiary, invited, stage, operation_id)` 去重，部分领取按 `remaining` 计）。持有上限已满返回 409 `timed_balance_limit`，待领取保留。旧的单人领取 `{account_id}` 保持原行为。
- 只有 `reward_snapshot.delivery = 'claim_timed'` 的新绑定走新规则；旧绑定保持原行为（立即发放）。

## 11. 测试计划

| 层 | 用例（文件） |
| --- | --- |
| 迁移 | `tests/migration/wallet-migrations.integration.mjs`：v1 现有库（只应用到 v5 并灌数据）与空库各升级到最新；重复执行不变；现有行与分录的行数、`max(id)`、余额与摘要不变 |
| 现有函数回归 | 同文件：升级前后对 `adjust`、`reserve`、`finish`、`reconcile`、`wallet_view` 用同一脚本，返回 JSON 与钱包终态逐字段相同；`pg_get_functiondef` 摘要与升级前一致 |
| 免费余额 | `adjust_free` 入账、扣减、重放、冲突、与通用余额同键冲突、余额上限 |
| 限时批次 | 04:00 边界：北京时间 03:59:59 与 04:00:00 的奖励日不同；批次到期时刻；`issue_timed` 的上限、部分发放、拒绝、同键重放与冲突；到期过期与被占用部分的处理 |
| 混合扣款 | 四类余额同时存在时的预留、结算、释放；批次按到期时间升序占用；份额取整只在最后进位；结算后各列的值逐项断言；释放后全部回到预留前 |
| 回合原单 | 同键同内容重放不重复预留；同键不同内容 409；并发 20 个同键只有一单；并发不同键在余额只够一单时恰好一单成功；拒绝墓碑重放；结果未知到期释放（`turn_reconcile`）；晚到成功不扣款；`turn_defer` 上限 |
| FREE 次数 | 第 `limit` 次通过、第 `limit + 1` 次 `free_daily_limit`；失败释放的回合不占次数；跨 04:00 重置；会员不限次 |
| 业务层与接口 | 报价、`/models` 的 `chat_quote`、拒绝码与消息、`chat_price_changed`；`/growth/checkin` 与 `/commerce/checkins` 同日互斥；钱包视图的分页；未发布配置时现有接口返回不变 |
| 任务集成 | 玩家回合成功结算、失败释放、取消释放、响应丢失按原键取回只结算一次；清扫对运行中任务顺延 |
| 发布 | 用途价格与权益：revision 冲突、重放、校验失败、审计记录、非超级管理员拒绝、租户收窄 |
| Business Admin | `bun run test`、`bun run build`；页面状态与关闭守卫的定向测试 |
| 玩家端 | typecheck、build、单元；集成对真实本地 Client：报价、扣费、拒绝、签到、钱包视图；E2E：积分中心、电卡、回合报价确认 |

回归基线沿用批 1：`test:all` 失败 6、`test:endpoints` 失败 2、business-admin-server 8 个失败名。

## 12. 分步与记录

| 步 | 内容 |
| --- | --- |
| 2-0 | 本文档 |
| 2-1 | billing v6、v7：免费余额、限时批次、04:00 日期函数及 SQL 测试，现有函数回归 |
| 2-2 | billing v8：用途价格、回合原单、混合扣款、到期释放及并发测试 |
| 2-3 | billing v9 与业务层：权益策略、用途价格发布、报价、签到、FREE 计数、钱包视图接口、服务间目录与部署说明 |
| 2-4 | 任务集成：`chat_quote` 建单、终态结算与释放、清扫 |
| 2-5 | Business Admin：「权益」页与「用途价格」页签 |
| 2-6 | B3：邀请双向奖励 |
| 2-7 | 玩家端：积分中心、电卡、回合报价打开 |
| 2-8 | 验收记录与差距清单 |

实施记录、验收表、偏离与待决在本文后续章节追加。

## 13. 实施记录（2026-12-30）

### 13.1 提交

| 步 | commit | 内容 |
| --- | --- | --- |
| 2-0 | `084d3b25` | 本设计 |
| 2-1 | `a89ffe3e` | billing v6、v7：永久免费余额、分录新列、`reward_day`／`next_reset`、`adjust_free`、限时批次、`expire_timed`、`issue_timed`、`timed_view`、`wallet_balances`、`sweep_timed`；`wallet-migrations.integration.mjs` |
| 2-2 | `77880917` | billing v8：`purpose_prices`、`chat_turns`、`timed_allocations`、`timed_hold`、`turn_reserve`、`turn_end`（`turn_settle`、`turn_release`）、`turn_defer`、`turn_reconcile`；`turn-orders.integration.mjs` |
| 2-3 | `73976dbd` | billing v9 与业务层 `WalletUseCase`、仓储、`WalletBilling` 门面；钱包只读路由；运营发布 `GET/POST /admin/v1/product/purpose-prices`、`/benefits`；服务间目录两项；`wallet-service`、`wallet-routes`、`wallet-admin-publication` 三个集成测试 |
| 2-4 | `1ba5b908` | 任务集成：`chat_quote` 建单、任务终态结算与释放、取消释放、每分钟清扫；`wallet-jobs.integration.mjs` |
| 2-5 | `8d64cea7` | Business Admin「权益」页与「用途价格」页 |
| 2-3b | `c9b3ec71` | 钱包视图对齐玩家端形状：电量明细窗口、余额卡、签到状态 |
| 2-3c | `0a27309c` | 同时配有模型售价的模型不建回合原单；余额卡的 `timed` 对象只在有到期批次时给 |
| 2-7 | `fcdc3c08` | 玩家端：积分中心、电量明细、电卡、回合报价；`wallet-plan.ts` |
| 2-7b | `317c8c2c` | 测试：等原单被决定后再核对余额 |
| 2-6 | `991e4b0e` | product v21 与 B3 邀请双向奖励 |

### 13.2 与设计的偏离

| 项 | 设计 | 实际 | 原因 |
| --- | --- | --- | --- |
| 迁移目录 | `ddl/migrations/` | `backend/migrations/`（`ddl/` 是文档里的简写，实际目录名为 `backend/`） | 与已有迁移同目录 |
| 迁移文件名 | v9 `0009-benefit-policies.sql` | 同；另加 product v21 `0021-invite-payouts.sql` | 一致 |
| 报价入口 | 报价同时并入 `GET /models` 每行的 `chat_quote` | 只提供 `GET /api/v1/chat-turns/quotes?model=…`，`/models` 不改 | v1 的 `/models` 不列平台默认的灵芯路线（批 1 记录 8.9.2），免费模型的 FREE 次数必须单独读；玩家端在读 `/models` 后再读一次报价 |
| 用途价格页 | 「模型计价」页新增页签 | 用量与计费分组下独立菜单「用途价格」 | 「系统模型」页是单一的模型用量页，加页签要动它的 URL 状态与测试，不属本批 |
| 发布表单 | 结构化编辑 | 每行一条规则（用途,模型,单价,免费单价,允许免费）与每行一档会员的文本区，客户端先校验再提交 | 复用 `ActionDialog` 的关闭守卫、结果未知与重放逻辑；结构化表格编辑器留待有需要时做 |
| Platform 下发 `purposes` | Client 的快照校验接受可选字段 `purposes` | **未实现**。快照校验、生产者（`service-admin-server`）与 Service Admin 配置页都没有改 | 另一会话正在维护 `service-admin-server` 的测试与重写；记忆类用途（C4）在批 6 才有消费方。本批的回合只使用玩家选择的模型，上下架与执行路由沿用现有快照 |
| 报价 `available` | 取自 Platform 快照 | 只看价格行是否存在；模型是否上架由推理侧准入（`model_not_available`）把关 | 报价读取不依赖 Business 的节点快照 |
| 注册赠电、会员开通赠电 | 注册与开通时发放 | 策略与校验已存，**没有挂到注册与沙箱订单支付**；`opening` 字段保存并展示，发放留给批 3（E5） | 不改注册与订单流程（K2） |
| 注册时绑定好友码 | 邮箱注册接受 `friend_code` | **未实现**；绑定沿用 `POST /growth/invite/bind` | 不改注册协议；玩家端「邀请奖励」页仍为 deferred |
| 用途与操作 | 8 个用途 | 价格表可发布 8 个用途；回合只对 `turn`、`candidate`、`rewrite` 建单；`replace` 与记忆类 v1 没有入口 | 与差距清单一致，记忆类在批 6 |
| 电卡 | 只读视图 | 同；v1 没有电卡发放，列表恒为空，使用记录按 V4 形状返回 | 发放来源不在本批 |
| `/commerce/checkins` | 同日互斥 | 新签到写 `product_checkins`，沙箱签到同日返回重放；但沙箱签到先领时，新签到同日也返回重放（该日不发限时奖励）。两者的日界线不同（沙箱 00:00，奖励日 04:00），00:00 到 04:00 之间两种签到都能领一次 | 不改沙箱签到；建议启用每日权益后在 Business 下线沙箱签到入口 |
| 价格冲突保护 | 未设计 | `admit` 在模型同时有启用的非免费模型售价（`billing.prices`）时拒绝（`price_conflict`） | 网关账本会按模型售价再收一次；先由运营把模型售价改为免费，或先停用 |
| 视觉验收 | 浏览器检查 | **未做**：两个管理页只有 jsdom 测试与构建，没有浅色／深色／charcoal 与窄屏截图 | 本轮不启动浏览器会话 |

### 13.3 验收表（差距清单第 6 节批 2）

| # | 要求 | 结论 | 证据 |
| --- | --- | --- | --- |
| 1 | 追加迁移在空库与 v1 现有库上均可执行 | 通过。v5 库灌数据后升级到 v9，行、分录 id 与数、现有函数定义哈希都不变；重复执行不变；空库安装全部版本；product v21 随 `versioned-migrations` 与 `test:migration` 通过 | `wallet-migrations.integration.mjs`、`turn-orders.integration.mjs`（v8）、`versioned-migrations.integration.mjs` |
| 2 | 回合原单的重放 | 通过：同键同内容不重复预留，同键异内容、异账号 409，拒绝墓碑可重放，结算后重放不再扣款 | `turn-orders`、`wallet-service`、`wallet-jobs`、玩家端 `wallet-billing.integration` |
| 3 | 并发 | 通过：12 个同键并发只建 1 单；10 个异键并发在余额只够一单时恰 1 单成功；结算与释放并发恰一个生效 | `turn-orders.integration.mjs` |
| 4 | 结果未知到期释放 | 通过：到期且无任务结果的原单释放，不产生扣款；晚到成功不扣款；清扫按任务终态结算、顺延运行中的任务、超 24 小时释放 | `turn-orders`、`wallet-service`（sweep）、`wallet-jobs`（结算回执丢失由清扫补） |
| 5 | 四类余额混合扣款按批次到期顺序 | 通过：限时免费、限时通用各按 `(expires_at, id)` 占用，永久免费与永久通用补足，份额只在最后一步向上取整，分录逐列核对 | `turn-orders.integration.mjs` |
| 6 | FREE 次数与签到按北京时间 04:00 | 通过：03:59:59 与 04:00:00 的奖励日不同，批次到期为下一个 04:00，FREE 次数按奖励日计、失败回合退回、会员不限次，签到同日重放 | `wallet-migrations`（日界线）、`turn-orders`（FREE）、`wallet-service`、`wallet-billing.integration` |
| 7 | 现有账本函数回归不变 | 通过：`adjust`、`reserve`、`finish`、`reconcile`、`wallet_view` 定义哈希升级前后相同；同一脚本在 v5 与最新 schema 上输出逐字段相同；`wallet_view` 键集不变；`test:all`、`test:endpoints` 的失败名与批 1 基线相同 | `wallet-migrations.integration.mjs`、见 13.4 |
| 8 | 运营发布有 revision 与审计 | 通过：超级管理员专用，`expected_revision` 冲突 409，内容未变不追加，同键重放返回原结果、同键异内容 409，审计行 `POST /purpose-prices`、`POST /benefits` 带版本号，历史版本只追加（触发器拒绝更新与删除） | `wallet-admin-publication.integration.mjs`、Business Admin `wallet-publication.test.tsx` |
| 9 | 玩家端积分中心、电卡、回合报价走 v1 | 通过：个人页钱包在运营发布后是四类电量、每日奖励、电量明细与电卡区，未发布时仍是沙箱钱包；电量明细页开放；回合带 `chat_quote`，价格变化、余额不足、FREE 用尽都有明确提示；充电中心与充电记录仍 deferred（批 3） | 玩家端单元 60、集成 `wallet-billing`（8）、E2E `wallet-billing`（2） |
| 10 | B3 邀请双向奖励 | 后端通过，玩家端页面未开：日计划下绑定不立即发放，双方各自 `{all:true}` 一键领取，合并为一个限时通用批次，按发放记录去重，持有上限满则保留待领 | `invite-rewards.integration.mjs` |

### 13.4 验证与基线

| 项 | 结果 |
| --- | --- |
| xinyuzhou-api `bun run test`（指定环境前缀） | 106 通过 |
| 两份 `bunx tsc --noEmit` | 通过 |
| `test:all`（B3 提交之后重跑） | 476 项，470 通过，失败 6 项，与批 1 基线同名（500 simultaneous business reads、business verification history、customer ordering、pilot tenant、procurement account、review facets） |
| `test:migration` | 441 项，6 项基线失败 + 本批 `wallet-jobs` 的一处竞态（任务到终态与结算之间读余额），已在 `317c8c2c` 修为等待原单被决定，重复 3 次通过 |
| `test:endpoints`（B3 提交之后重跑） | 2896 个请求，2894 通过，失败 2 项与基线同名（auth 账号详情 404、core-conversations 审核决定 409） |
| `test:envelope` | 通过 |
| Business Admin `bun run test`、`bun run build` | 165 个文件 1154 项通过（批 1 为 164 个文件 1149 项）；构建通过 |
| 玩家端 | typecheck、build 通过；单元 60、集成 102、E2E 19 通过 |
| 三个 services `bun install --frozen-lockfile` | xinyuzhou-api、business-admin-server、client-server 通过，锁文件无变化；service-admin-server 由另一会话维护，未执行 |
| business-admin-server `bun run test` | 721 项，704 通过，16 失败（14 个名字），1 跳过。其中 `audit-users-read`、`dashboard-rollup-timer` 单独运行通过（负载引起）；`model-signals`（3）、`security-audit`、`website-sk-lifecycle`、`case-release`、`client-reporting-managed`、`moderation-role.smoke` 在批 1 之前的提交副本上同样失败；`case-review-search`、`risk-moderation-http`、`moderation-role.integration` 未做批 1 之前的对照，失败原因是 5 秒超时与本机环境，不涉及账务 |

### 13.5 待决与后续

1. Platform 下发 `purposes`（8 的第 2 行）：快照校验、生产者与 Service Admin 配置页，批 6 之前定。
2. 注册赠电与会员开通赠电的触发点，以及注册时绑定好友码（玩家端「邀请奖励」页因此仍 deferred）：批 3 随订单与注册一并做。
3. 启用每日权益后，`/commerce/checkins`（沙箱签到）是否下线；日界线不同会在 00:00 到 04:00 之间多领一次。
4. 发布表单目前是文本行，需要时做结构化编辑；两页的浅色、深色、charcoal 与窄屏视觉检查未做。
5. 电卡的发放来源与按电卡扣款不在本批。
6. 部署：Service Admin「服务间通信 → 授权」里为 Admin → Client 方向补勾 `b2c.purpose-prices`、`b2c.benefits`（已在 [服务间通信授权设计](SERVICE_COMMUNICATION_AUTHORIZATION_DESIGN.md) 的目录表登记）；按迁移手册先迁移 Client 库（billing v6–v9、product v21）再启动新版 worker，HTTP 角色只检查版本；v8 的 `chat_turns` 与 v7 的 `timed_grants` 只被唯一 worker 的每分钟清扫处理。
