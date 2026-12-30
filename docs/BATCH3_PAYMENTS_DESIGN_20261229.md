# 批 3 支付：实施设计（2026-12-29）

依据：[V4 功能差距清单](V4_FEATURES_ON_V1_GAP_20261229.md)第 6 节批 3（E1、E2、E5、E4）与第 7 节决定 5；批 2 遗留见[批 2 设计](BATCH2_WALLET_BILLING_DESIGN_20261229.md)第 13.5 节第 2、3 条。V4 取自 `8c08553`，只读（`git -C /Users/markqin/xb-project/xyuno-v2 show 8c08553:<path>`）；Apple 内购在 V4 本地 `mark` 的 `bc192cd`，本批只对接其"非名单订单进工单"的入口，渠道本身属批 7（E3）。本文先于代码提交，按第 14 节分步实施，每步一个 commit。实施记录与验收表在第 15 节追加。

路径约定：`api/` 指 `xyuno-backend/services/xinyuzhou-api/src/`；`ddl/` 指同服务 `backend/`（迁移文件在 `ddl/migrations/`）；`ba/` 指 `xyuno-business-admin/src/`；`pw/` 指 `xyuno-player-web/apps/player-web/src/`；`v4/` 指 V4 `apps/player-server/src/modules/`。

## 0. 边界声明

1. **不接真实商户，不发起任何真实网络请求。** 渠道适配器的传输层可注入，默认实现只在配置了商户文件时才创建；仓库、测试与默认部署都没有商户配置，因此没有任何路径会访问 `api.mch.weixin.qq.com`、`openapi.alipay.com` 或 Apple。全部验收使用离线签名样例与本地桩，密钥对在测试里用 `crypto.generateKeyPairSync` 临时生成，不落盘到仓库。
2. **商户配置与密钥只读环境变量与密钥文件，不写入仓库，不复制 V4 任何凭据**（第 5 节）。
3. **真实商户联调另行授权。** 联调前需用户提供商户号、应用、证书与回调域名，并单独批准一次沙箱或小额实单。本文与本批代码不构成该授权。
4. 不提供自动退款、扣回或补发，不调用任何渠道的退款接口。差异、退款信号、交易号争抢、Apple Sandbox 非名单订单只产生"待核"事实，经 Business 工单由人工结论记录（第 9 节）。
5. 不部署，不 push。

## 1. 范围

做：

| 编号 | 内容 |
| --- | --- |
| E1 | 微信 Native 下单、查单、关单，通知验签与解密，恢复任务，收款与发货分两事务 |
| E2 | 支付宝电脑网站支付（`alipay.trade.page.pay`），RSA2 验签，查单、关单，到期与"交易不存在"宽限规则 |
| E5 | 正式电量包与月卡：商品修订、首充一次（首赠取代普赠）、复购报价修订加 `2^52`、多笔普通待付、退出未付不续码；运营发布页 |
| E4 | 差异、退款信号、两单争抢同一交易号、Apple Sandbox 非名单订单：停发并转人工核对；注销在支付未结时暂停；Business 工单域「支付核对」 |
| 批 2 遗留 | 注册赠电与会员开通赠电的触发点；注册时绑定好友码；玩家端「邀请奖励」页打开；启用每日权益后下线沙箱签到入口 |
| 玩家端 | 充电中心（取码、扫码、轮询）、充电记录（订单页）、会员开通，对接 v1 Client |

不做，并在第 15 节如实列出：

| 项 | 原因 |
| --- | --- |
| 微信 JSAPI（本站收银页、网页授权、预支付） | 需要公众号 AppSecret 与网页授权域名，只能与真实商户一起联调。表里保留 `trade_type`、`payer_hash` 两列，加入时不再迁移表 |
| 支付宝手机网站、当面付 | 差距清单第 4.5 节写了三种产品，但 V4 `8c08553` 的支付宝模块只实现电脑网站支付（`v4/alipay/channel.mjs` 只有 `pagePayment`），按 V4 实现 |
| Android 原生支付动作（`wechat-app`、`alipay-app`）、Apple 内购（E3） | 随宿主，批 7 |
| 发货后的主动退款发现、退款发起与扣回 | V4 本身没有（`runtime.md` 微信第 3 点最后一句、支付宝第 3 点"没有售后结案入口"） |

## 2. 不变量

1. 现有账本函数 `billing.adjust`、`reserve`、`finish`、`reconcile`、`wallet_view` 与批 2 的全部函数、表、返回值不变；发货只经现有 `billing.credit`（即 `adjust`）与批 2 的 `issue_timed`，以确定性操作号入账。迁移只追加 product 组件 v22，不改已应用 SQL。
2. 沙箱订单流程（`/commerce/orders`、`pay-sandbox`、`refund`）语义不变；真实订单走新路径 `/points/*`。
3. 一笔真实订单至多入账一次：操作号 `order:<order_id>`；同一渠道交易号至多属于一张原单（唯一约束，不靠应用层检查）。
4. 任何渠道请求都在数据库事务之外发出；发出之前先提交"可能已发出"标记。结果未知（超时、断流、验签失败、响应与原单矛盾）时保留原单号，只按原号查证，不换号重发，不释放原号。
5. 恢复任务只在唯一 worker（持有 worker 租约且 `CLIENT_WORKER_MODE=full`）上运行；`client` 与 `legacy` 之外的 HTTP 进程只响应请求。
6. 未配置商户时，`/points/*` 的支付接口返回"支付未开放"，现有接口与测试输出不变。

## 3. 数据模型：product v22 `ddl/migrations/0022-payments.sql`

追加迁移，注册到 `data/migrations/manifest.ts` 的 `product` 增量表。对象名不带 schema 前缀（与 product 组件现有迁移一致）。

| 对象 | 内容 |
| --- | --- |
| `product_orders.payment_mode` | 放宽检查为 `IN ('sandbox','wechat','alipay')`（删除自动命名的 `product_orders_payment_mode_check`，新增 `product_orders_payment_mode_v22`）。已有行不动 |
| `payment_offers` | 运营发布的真实商品，按 revision 追加：`sku`、`revision`（联合主键）、`tenant_id`（`'*'` 为全局）、`kind`（`credits`／`membership`）、`name`、`amount_minor`（分）、`base_points`、`first_bonus_points`、`regular_bonus_points`、`days`（月卡）、`channels`（`['wechat','alipay']` 子集）、`enabled`、`updated_by`、`created_at`。触发器拒绝 UPDATE、DELETE（与批 2 的价格版本同做法）。当前版本取每个 `(tenant_id, sku)` 的最大 revision |
| `payment_attempts` | 每张真实订单一行（`order_id` 主键，外键 `product_orders`）：`channel`、`merchant`（微信 `mchid`／支付宝 `seller`）、`app_id`、`out_trade_no`、`total`（分，>0）、`currency`（`CNY`）、`trade_type`（`NATIVE`／`PAGE`，预留 `JSAPI`）、`source_digest`（订单快照摘要）、`expires_at`、`state`、`review`（待核原因，空为正常）、`code_url`、`token`、`due_at`、`failures`（0–8）、`last_result`、`checked_at`、`issued_at`、`closed_at`、`payer_hash`。唯一：`(channel, merchant, out_trade_no)` |
| `payment_receipts` | 已验签的收款事实：`order_id` 主键、`channel`、`merchant`、`transaction_id`、`total`、`payer_total`、`currency`、`received_at`、`delivered_at`。**唯一：`(channel, merchant, transaction_id)`**，两单争抢同一交易号时第二个插入被数据库拒绝。`delivered_at` 为空即发货队列 |
| `payment_notifications` | 通知号归属：`(channel, merchant, notification_id)` 主键、`order_id`、`transaction_id`、`status` |
| `payment_reviews` | 待核事实与人工结论（第 9 节）：`id`、`account_id`、`order_id`、`peer_order_id`、`kind`、`channel`、`evidence`（jsonb，只存白名单字段）、`status`（`pending`／`concluded`）、`conclusion`、`reason`（结论说明）、`reviewed_by`、`created_at`、`decided_at`。部分唯一索引：同一订单同一 `kind` 至多一条 `pending`。挂接现有 `capture_case_archive('payment_review')` 触发器 |
| 触发器 | `payment_attempts` 拒绝改动不可变列（`channel`、`merchant`、`app_id`、`out_trade_no`、`total`、`currency`、`source_digest`、`expires_at`）；`payment_receipts` 拒绝 DELETE，且只允许 `delivered_at`、`payer_total` 从空变为有值 |

`state` 取值：`ready`（只在本地建单，没有任何出站可能）、`issued`（已提交"可能出站"标记，结果未知或未取回）、`open`（渠道确认存在且未付，Native 已取得码）、`closing`（已发关单，结果未知）、`closed`（已确认未付并取消）、`received`（已存验签收款，待发货）、`delivered`（已入账）。`review` 非空时，除"允许查证与验签收款"外停止一切推进（出码、关单、发货）。

### 订单快照

`product_orders.snapshot` 冻结 `{id, kind, name, price:0, config:{v:'merchant', revision, amount_minor, currency:'CNY', base_points, bonus_points, first_recharge, days?, opening_points?, channels}}`。`source_digest = sha256(jsonb_build_array(o.id,o.product_id,o.snapshot,o.account_id,a.tenant_id,a.upstream_user_id)::text)`，建单时写入，收款、发货、读回都复核（V4 `sourceDigest` 同做法）。订单号 `order_<out_trade_no>`，`out_trade_no` 为 32 位十六进制（UUID 去掉连字符），与玩家端 `validAlipayPage` 的校验一致。

## 4. 渠道适配器（`infrastructure/payments/`）

业务层只依赖端口 `PaymentChannel`，适配器实现协议细节。三层边界不变：业务层不引入 `node:crypto` 之外的协议实现，不依赖 `pg`、Express。

```
interface PaymentChannel {
  readonly channel: 'wechat' | 'alipay';
  readonly merchant: string;              // mchid / seller
  readonly appId: string;
  checkout?(order): Promise<{ code_url } | { error }>;   // 微信：出站下单
  page?(order, subject): { url; expires_at };            // 支付宝：本地签名，不出站
  query(order): Promise<TradeFact>;                      // 出站，按原商户单号
  close(order): Promise<CloseFact>;                      // 出站，按原商户单号
}
TradeFact = { kind:'trade', state:'paid'|'unpaid'|'closed'|'refund'|'failed'|'unknown_state', transaction_id?, total?, payer_total?, paid_at?: boolean, ambiguous_close?: boolean, evidence }
          | { kind:'absent' }                                // 渠道明确回答"没有这张单"
```

出站错误统一抛 `PaymentResultUnknown`（超时、断流、非 2xx、验签失败、响应过大、重定向、体解析失败）；响应经验签但与原单矛盾时抛 `PaymentConflict`，附白名单证据，由业务层转待核。

### 4.1 微信（`wechat.ts`）

照 `v4/wechat-native/protocol.mjs`、`channel.mjs`、`notify.mjs`：

- 请求签名 `WECHATPAY2-SHA256-RSA2048`，`Wechatpay-Serial` 为公钥 ID；响应与通知都用商户配置的微信支付公钥验签（公钥 ID、`PUB_KEY_ID_` 前缀、时间戳 ±300 秒、签名为 342 位 Base64、对原始字节验签）。
- 通知体 AEAD_AES_256_GCM 解密（APIv3 密钥 32 字节，随机数 12 字节，附加数据 ≤16 字节，密文含 16 字节标签）。交易通知与退款通知互相不能冒充（`resource.original_type` 必须与 `event_type` 一致，交易资源不得带退款字段）。
- 下单 Native、查单、关单只用 `https://api.mch.weixin.qq.com` 固定主机；超时 5 秒，响应上限 256 KiB，`redirect: 'error'`，`Accept-Encoding: identity`；错误响应也先验签，只返回白名单业务码（`ORDERPAID`、`ORDERCLOSED`、`ORDER_NOT_EXIST`、`RESOURCE_NOT_EXISTS`、`PARAM_ERROR`），其余按结果未知。
- 查单结果必须与冻结的原单一致：商户号、应用、商户单号、总额、币种、交易类型，`SUCCESS`／`REFUND` 必须带交易号、金额与类型；`payer_total ≤ total`。矛盾时抛 `PaymentConflict`。
- Native 最短支付时限为下单后 1 分钟：剩余时间不超过 66 秒（60 秒 + 5 秒请求超时 + 1 秒时间精度）不再下单。`code_url` 必须匹配 `weixin://wxpay/bizpayurl` 格式。

### 4.2 支付宝（`alipay.ts`）

照 `v4/alipay/channel.mjs`、`notify.mjs`：

- 页面支付请求 `alipay.trade.page.pay`：`FAST_INSTANT_TRADE_PAY`、`qr_pay_mode=4`、`qrcode_width=200`、北京时间绝对 `time_expire`、`seller_id`、`notify_url`，RSA2 本地签名，**只组装并返回网关 URL，不由服务端访问**。URL 固定 `https://openapi.alipay.com/gateway.do`。
- 查单、关单：`alipay.trade.query`、`alipay.trade.close`，只按原商户单号；响应只认原始 `alipay_trade_<method>_response` 节点的签名，拒绝重名键、缺签、额外顶层键、跳转或超过 256 KiB 的响应。
- 通知：只接收 UTF-8 `application/x-www-form-urlencoded`，一次解码，拒绝压缩、坏编码、重复字段；除去 `sign` 与 `sign_type` 后按名排序拼接验签，固定 RSA2；`app_id`、`seller_id` 必须匹配商户。
- 金额按十进制字符串转整数分（`cents()`，≤8 位整数部分、≤2 位小数）；实付只认 `buyer_pay_amount`。

### 4.3 出站保护与限额

每个进程：通知并发 ≤8，令牌桶容量 32、每秒补 32，请求体 ≤128 KiB，总时限 4 秒（超时 503）。通知应答：微信 204／4xx／5xx，支付宝纯文本 `success`／`failure`，只在持久化并回读一致后确认；未配置、未开启处理或持久化失败返回 503。

## 5. 商户配置与密钥存放

只读环境变量与密钥文件，**配置与密钥不进仓库，不复制 V4 任何凭据**。仓库中没有任何商户号、应用号、密钥、证书、回调域名样例，测试在临时目录生成。

| 环境变量 | 含义 |
| --- | --- |
| `PAYMENT_WECHAT_CONFIG_FILE` | 绝对路径，JSON（≤16 KiB），字段 `appid`、`mchid`、`serial`、`publicKeyId`、`privateKeyFile`、`publicKeyFile`、`apiV3KeyFile`、`notifyUrl`（必填，`https://`，≤256 字符） |
| `PAYMENT_ALIPAY_CONFIG_FILE` | 绝对路径，JSON，字段 `appid`、`seller`（各 16 位数字）、`privateKeyFile`、`publicKeyFile`、`notifyUrl`、`desktopPage`（布尔） |
| `PAYMENT_PROCESSING` | `1` 时接受通知、启用恢复任务；其余为关 |
| `PAYMENT_NEW_ORDERS` | `1` 时开放新订单；与 `PAYMENT_PROCESSING` 分开，停新单时保留原单、通知和恢复 |

文件内的密钥项都是**文件路径**，不内联。加载规则（照 `loadMerchant`、`loadAlipay`）：路径必须绝对，文件须为普通文件且 ≤16 KiB，RSA 2048，私钥与公钥不得成对，微信 APIv3 密钥正好 32 字节；任何一项不合格即视为渠道未配置并打一条不含内容的告警（`wechat_config_invalid`、`alipay_config_invalid`），不抛出，不影响其他渠道与进程启动。日志与错误信息不含密钥、商户号以外的配置内容。配置在进程启动时读取一次。

启用真实订单（`PAYMENT_NEW_ORDERS=1` 且至少一个渠道已配置）时，组合根把沙箱支付关闭（`ProductService.sandboxPayments=false`），沿用 V4"真实支付与沙箱不并存"的规则；未启用时沙箱行为不变。

## 6. 订单状态机

```
创建(ready) ──checkout──▶ issued ──出码/查证──▶ open ──验签收款──▶ received ──发货──▶ delivered(订单 paid)
   │                        │                      │                    
   │本地到期(未出站)         │到期且确认未付          │到期且确认未付
   ▼                        ▼                      ▼
 closed(订单 cancelled)   closing ──关单确认──▶ closed(订单 cancelled)
任意一步遇矛盾证据 ──▶ review=原因（停发、停关、停出码）──▶ 工单「支付核对」
```

- **建单**（`POST /points/orders`、`/points/membership-orders`，走现有产品调度，带 `Idempotency-Key`，同键同体只缓存原单引用，换体 409）：账号锁内复查商品修订、首充资格与同档未结原单，写订单与 `payment_attempts`（`state=ready`，`expires_at = due_at = 建单时间 + 15 分钟`）。事务限时：`lock_timeout 750ms`、`statement_timeout 1s`。
- **取码**（`POST /points/orders/:id/checkout`）：只由本人点击触发。先在事务内领取原单并提交 `issued_at`（可能已出站标记），再在事务外调用渠道；剩余时间不超过 66 秒不出站。微信取码成功把 `code_url` 写回并置 `open`；同一有效期内重复取码返回已存的码，不再调用渠道。支付宝返回签名 URL，`issued_at` 同样先提交。
- **查证**（`POST /points/orders/:id/sync` 与恢复任务共用同一函数）：按原商户单号查单。`unpaid` 保持；`paid` 经核对后写收款事实并进入发货；`closed` 仅在本地已发关单且应答与原交易匹配、无其他矛盾时才确认未付关闭，否则按支付宝"孤立 `TRADE_CLOSED` 无法排除全退"转待核；`absent`（`ORDER_NOT_EXIST`、`ACQ.TRADE_NOT_EXIST`）在到期之前且无交易号时只退避重查，不释放原号。
- **到期**：从未出站（`issued_at` 空）的订单到期后本地取消；已出站且到期的订单先查，确认未付才关单；查询不存在、超时或关单结果不明均不释放原号。待付状态若同时带付款时间或正实付，停关、停发、停再购买并转待核。
- **多笔普通待付**：同档、商户与渠道匹配、未到期、无冲突、`failures=0`、无令牌的未付单不阻止再次购买；查关在途、结果未知、收款待发、待核、退款待核均保护原单并阻止同档新购（`pending_payment`）。
- **退出未付不续码**：订单过期后不再取码；`GET /points/orders/:id` 只读本地，不出站。

状态推进都在"账号 → 订单 → 渠道行"固定加锁顺序的短事务里，`lock_timeout 1200ms`、`statement_timeout 2500ms`；锁等待取得后再取数据库时钟，租约已过期的写入回滚。

## 7. 回调验签、重放与错单

通知处理链（微信与支付宝同构）：

1. 精确路径 `POST /api/v1/payments/wechat/notify`、`POST /api/v1/payments/alipay/notify`，在 JSON 解析与登录之前由 HTTP 层处理；含查询串、编码或额外路径不进入。HTTP 层为这两条路径新增"原始字节"入口，不影响其他路径的 JSON 预解析。
2. 限流、类型（`application/json`／表单）、`Content-Encoding`、长度、总时限；超限返回 429／415／413／503。
3. **验签失败返回 401（微信）或 `failure`（支付宝），不改订单、不写任何行。**
4. 解密／解码、校验字段形状；与商户配置的 `appid`、商户号不符返回 400。
5. 按商户单号找原单；**金额、币种、商户、应用、交易类型不符：保存待核事实（`discrepancy`），返回 409**，不收款。
6. 在原单锁内（账号 → 订单 → 渠道行）插入收款与通知：
   - 同一通知号对应不同订单或不同交易号：待核（`notification_reused`）。
   - **同一渠道交易号已属于另一张原单**：数据库唯一约束拒绝第二个收款；两张原单在同一事务内置 `review='trade_contested'`，各开一条工单，已发货的一方保留原账，不扣回。
   - 同一订单同一交易的**重放**：读回持久行，回读一致才确认，不重新发货、不重置发货次数。
7. 提交并回读一致后才返回确认；`received` 之后的重复通知也查持久记录。
8. 退款通知（`REFUND.SUCCESS`）只保存已验签、已匹配原单的退款信号并置待核（`refund`），返回 204 仅表示已保存事实，不表示账务已结。

## 8. 收款与发货

- **收款**与**发货**是两个事务。收款事务只写 `payment_receipts`、`payment_notifications` 与 `state='received'`，不动账本。
- **发货事务**（账号锁 → 订单锁 → 渠道行 → 收款行 `FOR UPDATE`，同一连接内）：复核 `source_digest`、金额、币种、账号未注销、`review` 为空、`state=received`、订单仍为 `pending`；之后调用现有 `billing.credit`（操作号 `order:<order_id>`，原因 `wechat_topup`／`alipay_topup`，元数据含赠电与是否首赠）；批 2 的限时赠电仅用于月卡开通赠电；同事务更新 `payment_receipts.delivered_at`、`product_orders.status='paid'`、渠道行 `state='delivered'`。任一步失败整体回滚，下次恢复重试。
- **幂等**：账本操作号 `order:<order_id>` 使重复发货返回同一分录；`delivered_at` 非空时拒绝再次发货；`order.status='paid'` 与 `delivered_at` 必须一致，不一致转待核（`delivery_mismatch`）。
- **首充**：发货事务内按账号与商品检查已付与已退订单，首笔成功入账取首赠，其余取普赠（首赠取代普赠）；元数据 `bonus` 记实发赠额，`first_recharge` 记本次是否发了首赠；订单快照与摘要不改写。
- **月卡**：发货事务内延长 `product_entitlements`（`kind='membership'`，`product_id=sku`，按同商品最晚到期顺延），并在同事务按快照冻结的 `opening_points` 发开通赠电（第 11 节）。
- **发货失败退避**：失败从 5 秒起倍增，连续 8 次停自动处理并置 `review='retry_limit'`；迟到的完整成功凭据只能恢复"查证耗尽"，不能清除实质冲突或重置发货失败次数。

## 9. 支付核对工单域（E4）

决定 5：支付差异、退款信号、交易号争抢、Apple Sandbox 非名单订单进 Business 新工单域「支付核对」，**只读证据加人工结论，不提供自动退款或扣回**。做法同积分发放工单与客服工单：Client 送案卷事件，Business 保存证据与决定，决定经内部命令回到 Client 记录。

### 9.1 Client：待核事实

- 渠道行置 `review` 的同一事务内写 `payment_reviews`（`status='pending'`），`kind` 分四类：

| `kind` | 触发 |
| --- | --- |
| `discrepancy` | 金额、身份、快照、通知、发货与原单不符；查证重试耗尽；无法识别的交易状态；关单应答与原交易不符 |
| `refund_signal` | 渠道退款通知；查单得到 `REFUND`；支付宝带退款字段；付款后出现 `TRADE_CLOSED` |
| `trade_contested` | 两张有效原单认领同一真实交易号；通知号被另一订单复用 |
| `apple_sandbox_unlisted` | Apple Sandbox 交易的账号不在审核名单。**本批只提供入口 `PaymentReviews.open(...)` 与证据校验，Apple 渠道在批 7 调用** |

- `evidence` 是白名单只读证据，不含买家身份、完整通知或签名：`{reason, channel, merchant, out_trade_no, transaction_id, expected_total, observed_total, payer_total, trade_state, notification_id, order_status, delivered, peer_order_id, observed_at}`。表行一旦写入，`evidence` 不可改（触发器），后续只改状态与结论。
- 同一订单同类 `pending` 至多一条；争抢的两张订单各一条并互记 `peer_order_id`。待核订单继续按第 6 节停发，原账不动。

### 9.2 案卷与 Business 域

- 挂接 `capture_case_archive('payment_review')`（迁移里 `CREATE TRIGGER`，函数不改）：首次提交保存不可变证据，之后的状态事件走 outbox，现有 `ClientCaseDelivery` 送往 Business。
- Business 迁移 `business/0050-payment-review-orders.sql`：`case_files.domain` 与 `workflows` 的检查放宽到包含 `payment_review`，重定义 `ensure_review_order` 与 `attach_work_order`（以 0028 与 0005 的最新定义为底，只在域列表里增加 `payment_review`）。新增域沿用同一套工单：流程版本、领取、分配、检查清单、`revision`、`Idempotency-Key`、结果未知核对。
- 流程来源 `payment_review`，动作只有 `record_conclusion`。人工结论（`conclusion`）四选一：`verified_paid`（核实已付，另行处理发货或补偿）、`verified_unpaid`（核实未付）、`refund_handled`（已在渠道侧处理退款）、`no_action`（无需处理）；`reason` 必填，≤2000 字。**这些结论只被记录，不触发任何资金或权益动作。**
- 决定命令：`POST /admin/v1/product/payment-reviews/:id/conclusion`，经受托管理命令由 Client 执行（`/internal/v1/business-admin/product/payment-reviews/:id/conclusion`）。Client 要求 `work_order_revision`、结论与说明，写 `payment_reviews.status='concluded'`、`conclusion`、`reason`、`reviewed_by`、`decided_at`，同键同内容重放返回原结果，同键不同内容 409，已结案再提交不同结论 409。**不改订单状态、不改渠道行 `review`（订单继续停发）、不动账本。** 决定保存不等于执行生效：Business 以 Client 回执为准，回执缺失按"结果未知"保留工单待核对。
- 权限：工单可读与可决由工作流的审核人列表与现有 `managesWorkflows` 决定；不新增全局权限，不随"管理员"自动获得（K10）。

### 9.3 Business Admin 页面「支付核对」

工单中心（现有 `live/domains/workflows`）新增来源「支付核对」：队列沿用工单列表与详情；详情页的证据区只读，列出 `kind`、渠道、订单、交易号、应付与实付金额、交易状态、是否已发货、关联争抢订单；决定区是一个 Dialog，字段为结论（单选）与说明（多行），遵守 `ADMIN_UI_GUIDELINES.md` 第 5 节双列表单与统一关闭守卫（有输入变化时提示「有未保存的修改，关闭后将放弃这些修改。」，「继续编辑」「放弃修改」；提交中与结果未确认期间不可关闭；保存成功直接关闭）。Tag 使用 `live/domains/workflows/badges.tsx` 的 tone 映射，状态不只靠颜色。未知枚举用中文显示并在 title 保留原码。

## 10. 注销在支付未结时暂停

账号注销（`POST /account/deactivation`，`business/product/operations.ts` 的 `deactivate`）在现有"待结算收益或提现""生成任务""模型调用"检查之后追加**支付未结**检查，命中返回 409 `payment_pending`（"请先等待支付结果确认后再注销。"）。未结判定：该账号存在 `payment_mode IN ('wechat','alipay')` 的订单，且满足其一——订单 `pending` 且渠道行 `issued_at` 非空且未 `closed`；`state IN ('received')`；`review` 非空；`payment_reviews` 有该账号 `pending` 的待核。从未出站的 `ready` 单不阻止注销，其订单由现有 `cancelOrders` 取消，同一事务里渠道行置 `closed`。已 `delivered` 与已 `closed` 的订单不阻止。

发货在账号已注销时转待核（`delivery_mismatch`），不入账。

## 11. E5 商品、首充、赠电与批 2 遗留

### 11.1 目录与报价

- `GET /points/packs?client=h5`：返回当前可售的电量包与各自报价；`GET /points/memberships?client=h5`：月卡目录。商品来自 `payment_offers` 当前 revision，渠道取与已配置、已开放渠道的交集，渠道为空的商品保留展示但不可买。
- 报价修订：首次购买用商品修订；有首赠的商品，**复购报价在商品修订上加 `2^52`**（商品修订必须 <2^52），玩家端原样回传；建单时在账号锁内重算，首充资格或价格变化返回 409 `quote_changed`（"商品已更新，请重新选择。"）。
- `pending_first_orders`、`pending_payment`（月卡）、`display` 卡片按 V4 返回，保护未结原单。

### 11.2 运营发布（H11）

Business Admin 新增页面「支付商品」（商品与活动分组），读写 `GET/POST /admin/v1/product/payment-offers`：提交 `expected_revision`、商品列表（`sku`、`kind`、`name`、`amount_minor`、`base_points`、`first_bonus_points`、`regular_bonus_points`、`days`、`channels`、`enabled`），校验取 V4 `saleable`／`validRates`：金额 1–2147483647 分；本金与赠电为整数，本金+赠电 ≤1,000,000 点；首赠≥0；月卡 `days` 1–3660；渠道取自 `wechat`／`alipay` 且无重复；名称非空且 ≤127 字节。按商品追加 revision，`expected_revision` 与该商品当前 revision 不符 409 `revision_conflict`，内容未变不追加；写 `product_admin_audit`；仅超级管理员。表单是每行一个商品的文本行（沿用批 2「用途价格」页的做法），客户端先校验。

**偏离**：差距清单把 H11 写成「商品与会员」页扩展。该页编辑的是沙箱目录（`product_catalog`，配置字段被 `fields(config,['credits'])` 严格限定），混入真实商户字段会改变沙箱语义，所以另设「支付商品」页，沙箱目录与其页面不变。

### 11.3 注册赠电与会员开通赠电（批 2 遗留 2）

- 来源键沿用批 2 的 `rewards.sources`：`registration`、`<tier.id>:opening`；策略取 `benefit_policies` 的最新版本（`opening` 点数与 `sources[...].bucket`）。
- **会员开通赠电**：建单时把当时策略里该会员档位的 `opening` 点数与 `bucket` 冻结进订单快照（`opening_points`、`opening_bucket`）；发货事务在延长权益之后、同一连接内按冻结值入账，操作号 `reward:membership-opening:<order_id>`，已有同号分录视为已发，不重复。`opening=0` 或无策略不入账。
- **注册赠电**：邮箱注册事务提交账号后，在同一连接内按 `registration` 来源入账，操作号 `reward:registration:<account_id>`；策略为空或 `opening=0` 不入账；入账失败使注册失败回滚（与账号创建同事务），不留"已注册未赠电"。
- 发放走一个窄端口 `RewardGrants.grant({account, source, operationId, points, reason})`，数据层实现按 `bucket` 调用 `billing.credit`（`general`）、批 2 `adjust_free`（`free`）、`issue_timed`（`timed`、`timed_general`）。同键同内容重放返回原结果，不同内容 409。

### 11.4 注册时绑定好友码（批 2 遗留 2）

邮箱注册请求接受可选 `friend_code`（V4 同名字段，≤64 字符）。在注册事务里、账号建好之后，按现有 `inviteBind` 的规则（不能自邀、不成环、租户一致、每个账号至多绑定一次）绑定；无效好友码返回 400 `invalid_friend_code` 且整个注册回滚（不创建账号，邀请码不消耗）；已有的 `POST /growth/invite/bind` 保持不变。绑定、奖励快照与一键领取沿用批 2 的 B3，只入账一次靠 `product_invite_payouts` 的唯一键。玩家端打开「邀请奖励」页与按钮（`v1Features.inviteReward=true`，`inviteReward` 页面不再 deferred）。

### 11.5 沙箱签到下线（批 2 遗留 6）

启用每日权益（`benefit_policies.daily_plan=true`）后，`POST /commerce/checkins` 返回 409 `checkin_moved`（"每日签到已升级，请使用每日签到。"），`GET /commerce/checkins` 读历史不变。未启用时行为不变。新的 `POST /growth/checkin` 是启用后的唯一入口。

## 12. API 清单

玩家端（Client `/api/v1`，登录后，写操作要求 `Idempotency-Key`；`checkout`、`sync` 按原订单号天然幂等，缺键不拒绝）：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /points/packs`、`GET /points/memberships` | 目录与报价（11.1） |
| `POST /points/orders`、`POST /points/membership-orders` | 建单，`{sku, expected_revision, payment:{channel, client:'qr'}}` |
| `GET /points/orders/:id` | 只读本地，返回订单、渠道、状态、待核标记、到期 |
| `POST /points/orders/:id/checkout` | 取码或页面地址：`{kind:'qr', url, expires_at}`／`{kind:'alipay_page', url, expires_at, ...}`／`{status:'paid'}` |
| `POST /points/orders/:id/sync` | 按原号查证，与恢复任务共用函数 |
| `GET /points/order-history?status=paid` | 批 2 已有，改为同时读真实订单 |

公共入口（无登录）：`POST /api/v1/payments/wechat/notify`、`POST /api/v1/payments/alipay/notify`。

管理（Business → Client，`/internal/v1/business-admin/product/...`）：`GET/POST /payment-offers`、`POST /payment-reviews/:id/conclusion`。Business 侧路径：`/admin/v1/product/payment-offers`、`/admin/v1/product/work-orders/:id/decide`（域 `payment_review`）。

### 服务间授权

新增到 `packages/xinyuzhou-service-rules/src/service-apis.ts` 的 `business-to-client`，模块「支付」：

| id | 方法 | 路径 | 说明 |
| --- | --- | --- | --- |
| `b2c.payment-offers` | GET／POST | `/internal/v1/business-admin/product/payment-offers` | 读取与发布支付商品 |
| `b2c.payment-reviews.conclusion` | POST | `/internal/v1/business-admin/product/payment-reviews/:id/conclusion` | 记录支付核对结论 |

**部署时需要在 Service Admin「服务间通信 → 授权」里为 Admin → Client 方向补勾这两项**，否则「支付商品」页读写与支付核对决定会被节点拒绝。已写入 [服务间通信授权设计](SERVICE_COMMUNICATION_AUTHORIZATION_DESIGN.md) 的目录表。案卷事件（`payment_review` 域）沿用现有 Client → Business 案卷通道，不新增授权项。

公共路径与精确匹配：通知路径需要进 Nginx 白名单，且不得被代理归一化（含查询串、编码、额外路径一律不转发）；`deploy/` 下的站点配置另行修改，本批不改部署文件，只在运行手册记录。

## 13. 恢复任务

`PaymentRecovery`（业务层）：启动立即扫描一次，此后每 2 秒按到期索引取至多 12 单，两路并行，每进程含手动请求合计在途 ≤8；领取后保留 20 秒租约（令牌＋数据库时钟）；渠道时限 5 秒；重启按原身份接管，停机时中止出站并等在途任务收尾。扫描范围：到期的未付单、`received` 未发货单（发货队列）、持有过期租约的单。普通待付每 15 秒复查；断流、发货失败从 5 秒起倍增，连续 8 次停自动处理并告警。

**只在唯一 worker 运行**：定时器在 `runtime/application.ts` 的完整 worker 分支（`role='worker'`、`workerMode='full'`、已取得 `WorkerLease`）与单进程 `legacy` 角色里启动，`client`、`ingest-only` 与 `business-admin` 不启动。租约丢失时随 `jobs` 一起停止（现有 `WorkerLease` 回调增加 `payments.stop()`）。HTTP 角色只处理通知、取码与查证，三者都只改自己锁住的那一行。

## 14. 玩家端

对接 `pw/`，沿用 V4 玩家端的界面与服务层（`services/payment.ts`、`payment-qr.ts`、`commerce-contract.ts` 已随基线复制）：

- 打开充电中心与充电记录（`v1DeferredPages` 去掉 `charging`、`chargingOrders`），订单页展示渠道、状态、待核标记、实付；支付宝页面支付地址按 `validAlipayPage` 校验后跳转，微信扫码用 `PaymentQr`；`payment_review_pending=true` 与 `status` 非 `paid` 时不认定成功。
- 玩家端按 `GET /points/packs?client=h5` 声明能力；iOS 与 Android 动作不在本批。
- 打开邀请奖励（`v1Features.inviteReward=true`、去掉 `inviteReward` deferred 页），注册表单带 `friend_code`。
- 未配置商户时 `/points/packs` 返回空目录，页面显示"支付暂未开放"，不发取码请求。

## 15. 测试计划

全部在隔离 PostgreSQL（`temporaryPostgres`）与本地桩上，不出网；渠道传输用注入的桩，签名密钥在测试里生成。

| 层 | 用例（文件，`tests/migration/`） |
| --- | --- |
| 迁移 | `payment-migrations.integration.mjs`：v21 库灌数据升级到 v22，行与 id 不变；重复执行不变；空库安装；不可变列与删除被触发器拒绝；订单模式检查放宽后沙箱订单照常；批 2 账本函数定义哈希与升级前相同 |
| 适配器（离线） | `payment-channels.test.mjs`：微信请求签名、响应验签（错误签名、过期时间戳、错误公钥 ID、篡改体）、通知解密（错标签、错密钥、类型冒充）、查单与原单矛盾；支付宝 canonical、签名、`signedNode`（重名键、缺签、额外顶层键）、表单通知（重复字段、坏编码、`sign_type` 非 RSA2）、金额转分 |
| 业务（集成） | `payments-wechat.integration.mjs`、`payments-alipay.integration.mjs`：建单幂等（同键同体、换体 409）、取码先提交标记再出站、验签失败不改订单、**重放通知只入账一次**、**错额转待核**、**超时与断流保留原号、不换号**、**进程中断**（出站后丢弃进程，新实例按原号查证并发货）、**两单争抢同一交易号**（并发各一单，第二单被唯一约束拒绝，双方待核、已发货方原账不动）、收款与发货分事务（发货前后中断）、发货幂等（并发 12 次只一条分录）、首充只一次、复购修订加 `2^52`、月卡延长与开通赠电、到期关单与"交易不存在"宽限、退款通知转待核 |
| 并发与未知结果 | 同上：同订单并发取码只出站一次；两个恢复任务并发只一个领取到；租约过期的写入回滚 |
| 注销 | `payments-deactivation.integration.mjs`：有未结支付时 409 `payment_pending`，从未出站的单随注销取消，已完成的不阻止 |
| 恢复任务 | `payments-recovery.integration.mjs`：`client` 角色运行时不启动定时器，`worker` 完整模式持租约才启动，租约丢失即停；扫描 12 单上限；退避与第 8 次转待核 |
| 支付核对 | `payment-reviews.integration.mjs`：四类 `kind` 的事实与证据白名单、同单同类只一条、证据不可改、结论重放与冲突、**结论不改订单、渠道行与账本**；Business 侧 `workflow-payment-review.test.ts`：案卷进入工单、决定命令、回执缺失时保留未知；证据只读 |
| 批 2 遗留 | `registration-rewards.integration.mjs`：注册赠电只入账一次、策略为空不入账、无效好友码回滚整个注册、好友码绑定后双方各领一次；`commerce` 回归：启用每日权益后沙箱签到 409，未启用不变 |
| HTTP | `payments-http.integration.mjs`：通知精确路径、415／413／429／503 与应答体；登录接口鉴权；缺配置时 `/points/packs` 空目录 |
| Business Admin | 「支付商品」与「支付核对」页面的状态、校验、关闭守卫与结果未知测试；`bun run test`、`bun run build` |
| 玩家端 | typecheck、build、单元、集成（对真实本地 Client 与支付桩）、E2E（充电中心取码与轮询、订单页、邀请奖励页） |

回归基线沿用批 2：`test:all` 失败 6、`test:endpoints` 失败 2。

## 16. 分步

| 步 | 内容 |
| --- | --- |
| 3-0 | 本文 |
| 3-1 | product v22 迁移与迁移测试 |
| 3-2 | 渠道适配器（微信、支付宝）、配置加载与离线测试 |
| 3-3 | 业务层与数据层：订单、收款、发货、查证、待核事实；集成测试 |
| 3-4 | 通知入口、玩家端接口、恢复任务、注销暂停、运行时装配 |
| 3-5 | 支付核对：Client 事实与结论命令、Business 域迁移与工单、服务间目录 |
| 3-6 | Business Admin「支付核对」与「支付商品」页，商品发布接口 |
| 3-7 | 批 2 遗留：注册赠电、会员开通赠电、好友码、沙箱签到下线 |
| 3-8 | 玩家端：充电中心、订单页、邀请奖励页 |
| 3-9 | 验收记录与差距清单 |

实施记录、验收表、偏离与待决在本文后续章节追加。

## 17. 实施记录（2026-12-30）

### 17.1 提交

| 步 | commit | 内容 |
| --- | --- | --- |
| 3-0 | `aaf1680a` | 本设计 |
| 3-1 | `c467b2b2`、`feff3ea3` | product v22 迁移与迁移测试；ORM 表映射对齐 |
| 3-2 | `378249ef` | 微信与支付宝渠道适配器、商户文件加载、离线平台桩 |
| 3-3 | `61f6be7e` | 订单、收款、发货、查证、待核事实与结论业务层；发货事务内含**会员开通赠电**（冻结值、操作号 `reward:membership-opening:<order_id>`） |
| 3-4 | `2a026d68` | 通知入口、玩家端订单与收银接口、唯一 worker 的恢复任务、注销在支付未结时暂停 |
| 3-5 | `2c392c3e` | Business 工单域「支付核对」（`business/0050`）、结论命令、服务间授权 `b2c.payment-reviews.conclusion` |
| 3-6 | `f7954777`、`a06ea2e1`、`c0fb3e0f` | 支付商品发布接口与授权 `b2c.payment-offers`；Business Admin「支付核对」展示与「支付商品」页 |
| 3-7 | `0541274b` | 注册赠电、注册时绑定好友码、启用每日权益后下线沙箱签到 |
| 3-7b | `3aa7a3ef`、`164fe11e` | 修复 3-7 引入的回归：邮箱认证配置被复制，服务启动后补写的公开来源不再生效（玩家端集成测试首次暴露），改为按引用传入、注册副作用另作参数；同步改注册赠电用例 |
| 3-8a | `6bc8bac9` | 目录与历史对齐玩家页：支付宝只给电脑网页、未结原单整单返回（`pending_first_orders`、`display`）、月卡状态（`active_tiers`、`current_sku`、`reward_policy`）、六个月窗口历史 `GET /points/order-history`、首充记录 `GET /points/first-recharge-record` |
| 3-8b | `75330f26` | 玩家端读取的字段：`/wallet/sources` 带 `recharge_shortfall`、`/growth/invite` 的 `pending` 带 `registration_pending`、`/capabilities` 不再把 `inviteReward` 列为未开放 |
| 3-8c | `a03857ef` | 玩家端：充电中心、充电记录、月卡、邀请奖励页打开；注册页选填好友码；邀请页适配 v1 的字段；集成 20 项、E2E 5 项 |
| 3-8d | `963a1814` | 玩家端两条旧断言（注册不发 `friend_code`、活动页无邀请入口）改为批 3 的行为 |
| 3-9 | 本记录所在提交 | 验收记录与差距清单 |

### 17.2 与设计的偏离与说明

| 项 | 设计 | 实际 | 原因 |
| --- | --- | --- | --- |
| Apple 内购（E3） | 渠道在批 7，本批只提供入口 | **未做渠道**：没有 StoreKit 交易验证、Apple 订单与发货。入口 `PaymentReviews.open` 与证据白名单已有测试（`payments-offers.integration.mjs` 的 `apple_sandbox_unlisted`）；玩家端不请求 `/points/apple-receipts` | 设计第 1 节与差距清单批 7（A3、E3）一致，随 iOS 宿主；离线 JWS 样例与临时证书链留到批 7 |
| 会员开通赠电的触发点 | 3-7 | 实际在 3-3 的发货事务里完成，3-7 只做注册赠电与好友码 | 与发货同事务，保证只入账一次 |
| 支付宝的电脑页判断 | 沿用 V4 | 服务端只认显式请求（`client=h5` 且 `alipay_page=1` 各出现一次）；**没有** V4 的 `sec-ch-ua-mobile` 与 User-Agent 判断，玩家端自己按桌面条件发该参数 | 产品请求上下文没有请求头；手机页拿不到支付宝渠道，因而不会下出手机无法完成的单。是否补服务端 UA 判断见待决 |
| 同档普通待付单 | 多笔普通待付，不挡再次购买 | 同设计。玩家端「首充原单待支付」卡片只在过期但可能已付、待核、查证重试中的单出现，刚下单的普通待付单不占位 | 设计第 6 节 |
| 沙箱的积分与会员整页 | 未规定 | 商户支付开放（`mode=merchant`）后 `routeAvailable('points'|'membership')` 为否，购买入口只剩充电中心；沙箱模式下充电中心提示「支付暂未开放」，沙箱页照旧 | 真实支付与沙箱不并存（设计第 5 节） |
| 历史接口 | 批 2 的 `order-history` 读真实订单 | 有支付运行时的宿主（线上与全部玩家端集成）返回 V4 的窗口形状（`window`、`earlier_window`、`from`、`through`、`total`），只含真实支付订单；没有支付运行时的宿主保留批 2 的沙箱形状；`first-recharge-record` 在批 2 的 `item` 之外加 `order` | 批 2 的服务函数与它们的测试不动 |
| 月卡目录 | 按 V4 返回 | `reward_policy` 由权益策略生成：开通赠电取 `<sku>:opening` 来源的桶，日领固定 `timed_general`（每日签到），`daily_limit = 天数 + 1`；没有 V4 的 `benefits`（会员标识）与 `daily_claim` | v1 的权益策略没有这些字段 |
| 邀请页 | 打开 | 页面按 V4 字段读；v1 的 `/growth/invite` 把待领合计放在 `pending`，被邀请行没有 `status`，由 `services/v1-invite.ts` 转成页面的形状；`pending.registration_pending` 是服务端新增字段 | 不改 B3 的既有字段，只加字段 |
| 好友码的浏览器提交路径 | 注册页带好友码 | E2E 只验证邀请链接把好友码预填进选填栏；带好友码的注册由集成测试（`registrationBody` 加真实 Client）覆盖，没有用浏览器走完注册表单 | 注册表单要求逐份阅读协议，E2E 只在登录路径上做了这一步 |
| 视觉验收 | 浏览器检查 | 玩家端 E2E 在浏览器中走完整流程，失败时看过截图；没有逐页的浅色、深色与窄屏截图；管理端两个页面同批 2，只有 jsdom 测试与构建 | 本轮不做视觉评审 |
| 真实商户联调 | 另行授权 | **未做**。全程离线平台桩，密钥临时生成，测试里除本机与两个桩外的主机一律拒绝并断言为空 | 设计第 0 节 |

### 17.3 验收表（差距清单第 6 节批 3）

| # | 要求 | 结论 | 证据 |
| --- | --- | --- | --- |
| 1 | 验签失败 | 通过：微信错签名、过期时间戳、陌生公钥 ID、篡改体、错标签、错密钥；支付宝错密钥、非 RSA2、重复字段、坏编码都在读订单之前拒绝，不写任何行；HTTP 层 401／400／`failure`；玩家端伪造签名的通知 401 且订单不变 | `payment-channels.test.mjs`、`payments-http.integration.mjs`、`payments-alipay.integration.mjs`（不同签名类型与密钥）、玩家端 `payments.integration` |
| 2 | 重放 | 通过：同一通知再来仍应答成功，不重发货、不重置发货次数（通知号复用于另一订单转待核的分支有实现，没有单独用例） | `payments-wechat`（首单）、`payments-alipay`、玩家端 `payments.integration`（微信、月卡、支付宝） |
| 3 | 错额 | 通过：金额、币种、商户、应用不符转待核 `discrepancy`，不收款不发货，返回 409；订单对玩家仍是待支付且 `payment_review_pending=true`，同档不能再下单 | `payments-wechat`、`payments-alipay`、玩家端 `payments.integration`、E2E 微信 |
| 4 | 超时 | 通过：出站超时保留原单与原号，按原号查证，到期前"交易不存在"只退避，不释放原号 | `payments-wechat`（超时）、`payments-alipay`（超时与交易不存在） |
| 5 | 断流 | 通过：被切断的应答按退避重试，不转待核；伪造、被扩展、重复键的应答不被采信 | `payments-wechat`、`payments-alipay`、`payment-channels.test.mjs`；玩家端渠道不可达时同步返回待支付、失败计数增加、付款码与原单保留（集成与 E2E） |
| 6 | 进程中断 | 通过：出站后丢弃进程，新实例在持租约者失效后按原号查证并发货一次；收款已提交而发货失败时，之后的恢复完成发货且账本只一条 | `payments-wechat`（丢失应答与死进程、发货与收款分事务） |
| 7 | 两单争抢同一交易号 | 通过：第二个收款被唯一约束拒绝，双方转待核并互记，已发货一方的原账不动；支付宝同 | `payments-wechat`、`payments-alipay`、`payment-migrations.integration.mjs`（唯一约束） |
| 8 | 收款与发货幂等 | 通过：收款与发货两个事务；发货 12 个并发只一个成功、账本一条；通知重放 6 次仍一条；首充赠电只一次，复购修订加 `2^52` 且只送普赠；月卡延长与开通赠电只一次 | `payments-wechat`（发货）、`payments-offers.integration.mjs`、玩家端 `payments.integration` |
| 9 | 注销在支付未结时暂停 | 通过：未结时 409 `payment_pending`；从未出站的单随注销取消并关闭渠道行；已完成的不阻止；经真实 HTTP 运行时验证 | `payments-wechat`（`unsettled payments`）、`payments-runtime.integration.mjs` |
| 10 | 恢复任务只在唯一 worker | 通过：单飞扫描、启动即扫、停机后不再启动；只有持租约的完整 worker 运行，HTTP 角色与被拒的第二个 worker 不运行；没有商户文件时没有渠道、没有新订单且沙箱保持开放 | `payments-recovery.integration.mjs` |
| 11 | 支付核对只读证据加人工结论 | 通过：四类待核事实，证据白名单且不可改，同单同类只一条；结论四选一、说明必填、重放与冲突、他人不能代签；结论不改订单、渠道行与账本；Business 案卷进入工单、决定回到 Client；页面只读展示证据 | `payments-offers.integration.mjs`（`review facts`）、`payment-migrations`、`split/payment-review-workflow.integration.mjs`、Business Admin `payment-review-orders.test.tsx` |
| 12 | 赠电与好友码只入账一次 | 通过：注册赠电与账号同一事务、重放不重发、失败整体回滚；好友码无效整个注册失败；会员开通赠电随发货只一次，重复发货不重发；邀请奖励一键领取双方各一次，重复领取不再入账（玩家端经真实 Client 与注册、领取全流程） | `registration-rewards.integration.mjs`、`payments-offers.integration.mjs`、`invite-rewards.integration.mjs`、玩家端 `payments.integration`（邀请与领取）、E2E 邀请与月卡 |
| 13 | 玩家端充电中心与订单页 | 通过：选档、立即充电、微信扫码（付款码、倒计时、我已支付）、支付宝电脑网页（付款码地址通过 `validAlipayPage`）、轮询与手动查询、结果未知时保留原单、支付成功回执、充电记录（窗口、已到账）、月卡购买；目录随页面不同；沙箱与真实支付不并存 | E2E `payments.e2e.test.ts` 5 项、集成 `payments.integration.test.ts` 20 项 |
| 14 | 没有真实网络 | 通过：测试里除本机与微信、支付宝两个桩之外的主机一律拒绝，断言为空；玩家端 E2E 中浏览器对支付宝页面的请求被拦截，其余外部请求记录为空 | `payments-runtime`、`payments-pages`、玩家端集成与 E2E 的"没有外部请求" |
| 15 | 现有账本函数与批 2 行为不变 | 通过：未改任何账本 SQL 与批 2 服务函数；批 2 的 `wallet-service`、`wallet-routes`、`invite-rewards`、`wallet-migrations` 用例不改而通过；只新增 `recharge_shortfall`、`pending.registration_pending` 两个字段 | 见 17.4 |

### 17.4 验证与基线

| 项 | 结果 |
| --- | --- |
| xinyuzhou-api `bun run test`（指定环境前缀） | 133 通过 |
| 两份 `bunx tsc --noEmit` | 通过 |
| `test:all` | 614 项，608 通过，失败 6 项，与基线同名（500 simultaneous business reads、business verification history、customer ordering、pilot tenant、procurement account、review facets） |
| `test:migration` | 583 项，577 通过，失败 6 项，同上 |
| `test:endpoints` | 2895 个请求，2893 通过；失败 2 项（`HTTP core works, personas, conversations and durable task lifecycle`、`authentication HTTP endpoints complete registration…`），与基线同 |
| `test:envelope` | node 与 bun 各 1 项通过 |
| xyuno-business-admin | `bun run test` 167 个文件、1161 项通过；`bun run build` 通过 |
| xyuno-player-web | `typecheck`、`build` 通过；单元 62、集成 122（含本批新增 20）、E2E 24（含本批新增 5）全部通过 |
| 三个服务 `bun install --frozen-lockfile` | `xinyuzhou-api`、`business-admin-server`、`client-server` 均通过，锁文件无改动 |

### 17.5 待决与已知事项

1. **真实商户联调**：需要用户提供商户号、应用、证书与回调域名并批准一次沙箱或小额实单；通知路径 `POST /api/v1/payments/{wechat,alipay}/notify` 要进 Nginx 白名单并精确匹配（`deploy/` 未改，只在运行手册记录）。
2. **服务间授权**：部署时在 Service Admin「服务间通信 → 授权」为 Admin → Client 方向补勾 `b2c.payment-offers` 与 `b2c.payment-reviews.conclusion`，否则「支付商品」页与支付核对决定被节点拒绝（已写入授权设计的目录表）。
3. **Apple 内购与 iOS、Android 宿主**：批 7。
4. **支付宝电脑页的服务端 User-Agent 判断**：是否补做待用户决定（见 17.2）。
5. **新通知号对已发货交易**：同一通知（相同通知号）重放返回 204；若渠道以**新通知号**为同一已发货交易再发，当前返回 409，渠道会按自己的节奏重试。微信的重发沿用同一通知号，因此不影响现状；联调时留意，不在本批改动。
6. **微信 JSAPI、支付宝手机网站与当面付、发货后的主动退款发现与扣回**：设计第 1 节已列为不做。
7. **视觉验收**：玩家端与管理端新页面未做浅色、深色、窄屏的逐页截图。
