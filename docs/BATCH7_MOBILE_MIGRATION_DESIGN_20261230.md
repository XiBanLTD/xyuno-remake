# 批 7 移动宿主、迁移与切换：实施设计（2026-12-30）

依据：[V4 功能差距清单](V4_FEATURES_ON_V1_GAP_20261229.md)第 6 节批 7（A2、A3、E3、J1、J2、J3、K8）与第 7 节决定 3；[玩家端接 v1 设计](PLAYER_WEB_ON_V1_DESIGN_20261229.md)（宿主与原生支付留到批 7）；[批 3 支付设计](BATCH3_PAYMENTS_DESIGN_20261229.md)（Apple 渠道只留了入口 `PaymentReviews.open` 与 `apple_sandbox_unlisted`）；批 2–6 设计的不变量；[共享库方案](CLIENT_SHARED_DATABASE_DESIGN.md)第 2 节。V4 只读：Android 取 `8c08553`，iOS 与 Apple 内购取本地 `mark` 的 `bc192cd`（`git -C /Users/markqin/xb-project/xyuno-v2 show <提交>:<路径>`）。本文先于代码提交，按第 9 节分步实施，每步一个 commit。实施记录与验收表在实施后追加。

路径约定：`api/` 指 `xyuno-backend/services/xinyuzhou-api/src/`；`ddl/` 指同服务 `backend/`（迁移在 `ddl/migrations/`）；`pw/` 指 `xyuno-player-web/`；`v4/` 指 V4 仓库根。

## 0. 边界声明

1. **不接真实 Apple、不接真实商户、不联网。** Apple 的 JWS 样例与证书链在测试里用 `node:crypto` 临时生成（根、中间、叶三级，带 Apple 的两个策略 OID），不落盘，不含任何真实证书。App Store Server API 客户端的传输层可注入，默认实现只在配置了密钥文件时才创建；仓库与默认部署没有 Apple 配置，因此没有路径会访问 `api.storekit*.itunes.apple.com`。
2. **不连 V4 生产库、不复制真实数据。** 迁移演练使用本地**合成**的 V4 库：用 V4 `8c08553`（支付表加 `bc192cd` 的 `apple_*`）的 DDL 在一次性 PostgreSQL 里建库，数据由测试脚本生成。V4 的 DDL 作为测试夹具复制进仓库（与批 1 的 `tests/fixtures/v4/` 同做法），不含数据。
3. **不复制签名证书、描述文件、密钥、构建产物。** 宿主只复制源码；站点来源、Bundle ID、签名团队都由构建时参数提供，仓库里没有 V4 的生产与测试站地址。
4. **本机没有 JDK 与 Android SDK，没有 Gradle**（`java -version`、`gradle` 均不可用），Xcode 27.3 与 Swift 6.4 可用但没有 CocoaPods 依赖缓存、也不联网。因此 **Android、iOS 宿主都没有构建**，只做静态检查与 Node 下运行的桥接单元测试；Swift 中不依赖 Capacitor 的文件用 `swiftc -typecheck` 检查。所有"未构建"在验收表里如实标注。
5. **不部署、不 push、不改 V4。** V4 只读导出入口属于 V4 仓库，不改，只在运行手册写运维需要做什么。
6. **决定 3 的三个参数用户未定，本批不替用户定**（私聊是否必须迁、V4 只读保留多久、切换窗口能停多久）。做法见第 7 节：迁移工具的切换前检查拒绝带空位的配置；Client 的 `.xybackup` 导入由开关控制，默认关闭，代码同时支持开与关。

## 1. 范围与取舍

| 项 | 做什么 | 备注 |
| --- | --- | --- |
| E3 | Apple 内购：客户端提交 StoreKit 签名交易、服务端离线验签与订单核对、发货幂等、App Store 通知、环境判定与审核账号名单、Sandbox 非名单订单进「支付核对」工单、通知历史补单（恢复任务） | 第 2 节 |
| A3 | iOS 宿主：复制 `v4/apps/player-ios`（`bc192cd`）与构建脚本，改为只由构建参数提供站点；玩家端补 StoreKit 的几处网页改动 | 第 3 节 |
| A2 | Android 宿主：复制 `v4/apps/player-app`（`8c08553`）。原生 SQLite 聊天库与旧库迁移**不删**（本机没有编译条件，改 Java 无从验证），改为由 v1 会话接口不下发 `X-Player-Lease-Ms` 使其永不开启，并用测试固定；站内更新由 Client 提供接口 | 第 4 节，偏离见 4.3 |
| J1 | V4 库到 v1 Client 库的一次性迁移命令：只读源、目标空或可续跑、断点、按账号核对、报告、回退 | 第 5 节 |
| J2 | V4 账号备份密钥记录迁移；`.xybackup` 导入（只新增缺失会话，开关可关） | 第 6 节 |
| J3 | 切换前排空检查与在途事项处理 | 第 5.5 节、运行手册 |
| K8 | 双 Client 实例共库的会话吊销、任务取消、唯一 worker 隔离测试 | 第 8 节；不改部署默认，AGENTS.md 的"禁止未设计前启用多实例"仍有效 |
| 运行手册 | 切换步骤、停写、排空、核对、回退演练；三个待定参数留空位 | 第 7 节 |

不做，并在记录里如实列出：

| 项 | 原因 |
| --- | --- |
| V4 的 Apple 退款自动扣回（`reversal.mjs`） | 决定 5 与批 3 不变量：不提供自动退款或扣回。退款与撤销通知只置待核并开「支付核对」工单 |
| 真实 Apple 联调、App Store Connect 商品、TestFlight、签名归档 | 需要用户的开发者账号，另行授权 |
| Business Admin 的 Apple 商品映射页面 | 本批只提供 Client 的读写接口与服务间授权项；页面不做（见 2.7） |
| Android Java 侧去掉 ChatStore、旧库迁移与指南更新 | 见 4.3 |
| 迁移 V4 的 `wechat_*`、`alipay_*`、`apple_*` 渠道回执表与创作者日结以外的账 | 见 5.3，只迁已终结订单本身；在途订单必须先排空 |
| OSS 对象的存在性探测 | 报告里对象检查支持本地目录（演练用）；生产对象存储的探测由运维按运行手册执行 |

## 2. E3 Apple 内购

### 2.1 不变量

1. 现有批 3 的表、状态机、渠道适配器、恢复任务、微信与支付宝接口与测试输出不变。Apple 作为**并行模块**加入，不改 `PaymentService`；`product-payments.ts` 只在请求明确指定 Apple 时分流（见 2.5）。
2. 账本只经现有 `billing.credit`（操作号 `order:<order_id>`，原因 `apple_topup`）与批 3 的会员延期、赠电函数入账；一张订单至多入账一次，同一 Apple 交易号至多属于一张订单（唯一约束，不靠应用层检查）。
3. **交易只在服务端确认后才由网页 `finish`**：服务端的提交应答只有 `paid`（已发货）或 `refunded`（订单在发货前已被 Apple 撤销、永久关闭）时才允许玩家端结束交易，其余一律保持未结束（重启后 StoreKit 会再次交付）。
4. 离线验证：交易与通知的 JWS 按 Apple 的链式规则本地验签（ES256，`x5c` 三证书，根指纹固定，叶与中间证书带 Apple 的 OID，有效期，P-256 叶密钥），不联网取证书；任何字段在验签通过前不被使用；日志与错误不含 JWS 或解码后的字段。
5. 结果未知（App Store Server API 超时、断流、非 2xx）时保留原单，只按原交易号查证，不换号，不自动补发或扣回。
6. 恢复任务只在唯一 worker 上运行（与批 3 的 `PaymentRecovery` 同一启动点）。
7. 未配置 Apple 时，`/points/*` 的 Apple 请求返回 503 `payment_unavailable`，通知路径返回 503（Apple 会重试），其余接口与测试输出不变。

### 2.2 数据模型：product v34 `ddl/migrations/0034-apple-iap.sql`

追加迁移，注册到 `data/migrations/manifest.ts` 的 `product` 增量表。

| 对象 | 内容 |
| --- | --- |
| `product_orders.payment_mode` | 约束放宽为 `IN ('sandbox','wechat','alipay','apple')`（沿用 v22 的"删旧加新"写法，只认可识别的约束，已有行不动） |
| `apple_offers` | 运营发布的 Apple 商品映射，按 revision 追加、拒绝 UPDATE 与 DELETE（同 `payment_offers`）：`tenant_id`、`sku`、`revision`（联合主键）、`apple_product_id`、`enabled`、`updated_by`、`created_at`。价格、点数、首赠仍取 `payment_offers` 的当前修订；`apple_product_id` 在启用的当前版本中唯一 |
| `apple_orders` | 每张 Apple 订单一行（`order_id` 主键，外键 `product_orders`）：`token`（订单号转成的 UUID，唯一）、`bundle_id`、`environment`、`product_id`（订单冻结的 Apple 商品号）、`source_digest`、`expires_at`、`transaction_id`（唯一）、`original_transaction_id`、`storefront`、`currency`、`price`（千分之一货币单位）、`purchased_at`、`received_at`、`delivered_at`、`revoked_at`、`revocation_reason`、`tx_environment`、`review`（待核原因）、`checked_at`、`failures`。检查：收到才有交易号，发货必先收到，撤销必有交易号 |
| `apple_notifications` | 通知号（UUID）主键：`notification_type`、`subtype`、`transaction_id`、`order_id`、`signed_at`、`outcome`（`settled`、`replay`、`revoked`、`review`、`unmatched`、`ignored`） |
| `apple_recovery` | 每个环境的通知历史已核对到的时间 |
| 触发器 | `apple_orders` 拒绝改动不可变列（`token`、`bundle_id`、`environment`、`product_id`、`source_digest`、`expires_at`）；`apple_notifications` 拒绝 UPDATE 与 DELETE |

订单快照沿用批 3：`product_orders.snapshot` 冻结 `{id, kind, name, price:0, config:{v:'merchant', revision, amount_minor, currency:'CNY', base_points, bonus_points, first_recharge, days?, opening_points?, apple_product_id, channels:[]}}`；`source_digest` 与批 3 同公式。订单号 `order_<32 位十六进制>`，`appAccountToken` 是同一串十六进制重排成 UUID，所以未结束的交易能反查到订单。

### 2.3 离线验签与分类

- `infrastructure/apple/jws.ts`：`verifyJws(compact, {rootFingerprint, at})`，规则取 V4 `apple-iap/jws.mjs`（上限 64 KiB、三段 base64url、`alg=ES256`、`x5c` 恰 3 项、根证书 SHA-256 指纹固定、中间与叶用 DER 解析核对 OID `1.2.840.113635.100.6.2.1` 与 `1.2.840.113635.100.6.11.1`、有效期、`prime256v1`、64 字节 IEEE-P1363 签名）。错误统一为静态消息的 `AppleSignatureInvalid`。
- `infrastructure/apple/config.ts`：环境变量 `APPLE_PROCESSING`（`1` 才处理）、`APPLE_NEW_ORDERS`（`1` 才开放新单）、`APPLE_BUNDLE_ID`、`APPLE_ENVIRONMENT`（`Sandbox`／`Production`）、`APPLE_ISSUER_ID`、`APPLE_KEY_ID`、`APPLE_PRIVATE_KEY_FILE`、`APPLE_ROOT_CERT_FILE`（绝对路径、普通文件、≤16 KiB）、`APPLE_ORDER_TTL_SECONDS`（默认 1800，≤86400）、`APPLE_REVIEW_ACCOUNTS`（逗号分隔的账号 ID，≤50，Sandbox 服务器忽略）。任一项不合格视为未配置并打一条不含内容的告警 `apple_config_invalid`，不抛出。账号 ID 格式取 v1 的实际格式，不照搬 V4 的 `acc_` 前缀（核对 `accounts.id` 的生成）。
- 业务层纯函数 `classify(tx, order, config, accountId?)`：按 V4 的顺序判定——账号不符 404；Bundle 不符 409；环境（Production 服务器收到 Sandbox 交易，仅当订单属于名单账号才继续，否则 `apple_sandbox_unlisted`；其他环境不符 409）；`appAccountToken` 与订单不符 404；交易类型（电量包 `Consumable`、月卡 `Non-Renewing Subscription`）与商品号不符转待核。

### 2.4 状态与发货

```
创建(order pending, apple_orders 无交易) ──客户端提交已验签交易──▶ 记录交易 ──分类通过──▶ 发货(order paid, delivered_at)
   │过期(本地到期，无交易)                         │分类转待核/交易号争抢/快照不符
   ▼                                              ▼
 order cancelled                       review=原因，订单与对手订单停发，开「支付核对」工单
Apple 撤销/退款通知: 已发货 → 记 revoked_at，review=refund，开 refund_signal 工单（不扣回）；未发货 → revoked，订单 cancelled，应答 refunded
```

发货事务（账号锁 → 订单锁 → `apple_orders` 行锁，同一连接）与批 3 同形：复核 `source_digest`、Bundle、环境、商品号一致且账号未注销、订单为 `pending`（或"已取消但从未发货"的迟到交易）；然后 `billing.credit`（电量包，首充按批 3 的 `paidBefore` 规则取首赠）或延长会员并发开通赠电；更新 `product_orders.status='paid'`、`apple_orders.delivered_at`。任一步失败整体回滚。同交易号的重放读回持久行，不重复发货。**交易号争抢**（同一 `transaction_id` 已属另一订单，或同一订单出现另一个交易号）：两张订单都置 `review='apple_transaction_conflict'`，各开一条 `trade_contested` 工单并互记对手订单，原账不动。

### 2.5 接口

玩家端（`/api/v1`，登录后，写操作要求 `Idempotency-Key`；路径沿用 V4 玩家端已有的调用，网页不用改路径）：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /points/packs?client=ios`、`GET /points/memberships?client=ios` | `client=ios` 时只列带 Apple 映射且启用的商品，渠道为 `['apple']`；其他 `client` 取值时批 3 行为不变 |
| `POST /points/orders`、`/points/membership-orders`，`payment:{channel:'apple', client:'ios'}` | 建单，返回 `{apple_order: id}`；同商品未结、未到期、无交易的原单复用；其他 `channel` 走批 3 原逻辑 |
| `GET /points/orders/:id` | 订单属 Apple 时返回 `{kind:'storekit', product, order, amount}`（待付）或终态；其余订单走批 3 |
| `POST /points/apple-receipts/:id` | 提交 `{receipt: <JWS>}`；应答 `{status:'paid'|'refunded', kind}`；待核返回 409 `payment_review_pending`；他人订单 404 |
| `POST /points/orders/:id/sync` | Apple 订单返回 409（没有商户侧查询，提交交易即核对），与 V4 一致 |

公共入口：`POST /api/v1/payments/apple/notify`（无登录；App Store Server Notifications V2，体为 `{signedPayload}`）。HTTP 层沿用批 3 的原始字节入口（限流、类型、长度、总时限），验签后用 `data.signedTransactionInfo` 再验一次。通知类型处理：`ONE_TIME_CHARGE`（以及月卡对应的购买类通知）按交易号与 `appAccountToken` 找订单并发货；`REFUND`、`REVOKE` 记 `revoked_at` 与待核；`CONSUMPTION_REQUEST`、`TEST` 及未知类型只记 `ignored`。找不到订单记 `unmatched` 并返回 200（Apple 不应无限重试一个不属于本站的号）。已持久化并回读一致才确认。

管理（Business → Client）：`GET/POST /internal/v1/business-admin/product/apple-offers`（读取与发布 Apple 商品映射，仅超级管理员，`expected_revision` 防覆盖）。**服务间授权**：新增 `b2c.apple-offers` 到 `packages/xinyuzhou-service-rules/src/service-apis.ts`，**部署时需要在 Service Admin「服务间通信 → 授权」为 Admin → Client 方向补勾**，否则 Business 代发布会被拒；Business Admin 页面本批不做，运行手册写明在页面落地前由运维用该授权通道之外的方式（迁移脚本 `apple-offers` 子命令）写入。

> 说明：为避免出现"接口存在却无法被任何人调用"，同时提供命令行 `bun run apple-offers -- <sku> <apple_product_id>`（只写本机配置的 Client 库，走同一仓储与校验，作为页面落地前的运维手段）。

### 2.6 恢复任务与「支付核对」

`AppleRecovery`（业务层，端口 `AppleServerApi`）：启动立即扫描一次，此后每 2 秒按到期索引取至多 12 单，每进程在途 ≤8，领取后保留 20 秒租约；扫描两类：(a) 已记录交易号但未发货的订单（重试发货）；(b) 每个环境按 `apple_recovery.history_checked_until` 向前取通知历史（`POST /inApps/v1/notifications/history`，分页），对每条已验签通知走与实时通知相同的处理，全部成功后推进水位。查询失败（超时、断流、429）按 `Retry-After` 或 5 秒起倍增退避，连续 8 次停自动处理并打一条告警，**不置待核**（运维告警，不是订单事实）。传输层 `AppleServerApi` 由组合根注入，默认不创建；测试用桩实现，不联网。

- Sandbox 非名单订单：`classify` 返回 `apple_sandbox_unlisted` 时，在同一事务内调用批 3 已有的 `PaymentReviews.open`（`kind='apple_sandbox_unlisted'`、`channel='apple'`、白名单证据：`reason`、`environment`、`transaction_id`、`order_status`、`observed_at`），`apple_orders.review` 置同值，订单停发；不提供自动处理。人工结论走批 3 的 `POST /admin/v1/product/payment-reviews/:id/conclusion`，不改。
- 注销在支付未结时暂停：批 3 的 `unsettled` 检查扩展为也读 `apple_orders`（订单已记录交易但未发货、`review` 非空、或 `payment_reviews` 有待核）。从未收到交易的 Apple 订单不阻止注销，由现有 `cancelOrders` 取消。

### 2.7 取舍

| 取舍 | 选择 | 理由 |
| --- | --- | --- |
| 并入 `PaymentService` 还是并行模块 | 并行模块 `business/apple/` | Apple 没有"出站下单、查单、关单"，状态机不同；并入会改 `PaymentChannel` 的契约和批 3 的测试输出（K2、批 3 不变量 1） |
| 商品映射放 `payment_offers` 还是新表 | 新表 `apple_offers` | `payment_offers.channels` 与 `ChannelName` 类型贯穿批 3；加 `apple` 会波及渠道映射与 Business Admin 页面的校验 |
| 退款处理 | 只置待核与工单 | 决定 5 |
| 通知体与 App Store Server API | 通知离线验签；Server API 只用于恢复，传输可注入 | 不联网 |

## 3. A3 iOS 宿主

复制 `v4/apps/player-ios`（`bc192cd`）到 `pw/apps/player-ios/`，与 `v4/tools/build-ios.mjs`（改名保持）到 `pw/tools/build-ios.mjs`，保留相对目录以使 `../player-web/...` 引用不变。

- **不复制**：`ios/App/AppTests/token-vectors.json` 之外的任何生成物；`Pods`、`DerivedData`、`Variant.xcconfig`、`release.json`、团队字段；V4 的站点地址。`build-ios.mjs` 里的 `channels`（取自 V4 `android-update.mjs`）改为从环境变量 `PLAYER_SITE_DEBUG`、`PLAYER_SITE_RELEASE`（站点完整来源与挂载前缀）读取，缺失时退出码 1 且不写任何文件。
- **Swift 侧改动只限常量**：`Policy`／`Build`／`ReleaseManifest` 里的站点来源来自构建写入的 `release.json`，原本就不硬编码；子资源规则里的"文本审核与备份上传地址"放行项删去（v1 玩家端不在浏览器做文本审核，也没有设备备份上传），其余白名单（同源非脚本请求、`<站点前缀>api/v1/ws`、入口分块、外站 `https` 图片与音视频）不变。
- **网页侧**：入口 `ios-v1.html` 由 `pw/apps/player-ios/vite.config.mjs` 构建，输出前缀 `assets/ios-v1-`；`pw/apps/player-web/vite.config.ts` 在批 1 删掉了 Android、iOS 构建插件，本批用独立构建脚本 `bun run build:ios-entry` 产出，不改玩家端主构建的默认输出。移植 `bc192cd` 对玩家端的 6 个文件改动（`GuideNotice.vue`、`MembershipCenter.vue`、`PointsPurchase.vue`、`turn-cards.ts`、`player-platform.ts` 与 `product.ts` 的两行）：`recoverReceipts` 提交未结束的 StoreKit 交易、`turnCardAvailable` 对 iOS 放行、指南文案。`PointsPurchase.vue` 的 Apple 分支只在 `client=ios` 且原生桥存在时出现，浏览器与 Android 不显示。
- **检查**：`swiftc -typecheck` 检查不依赖 Capacitor 的文件（`NavigationPolicy`、`SubresourcePolicy`、`EntryDocument`、`ReleaseManifest`、`OrderToken`）；`swiftc -parse` 解析其余文件；V4 在 `AppTests/token-vectors.json` 里的订单 Token 向量由 Node 单元测试对 `orderToken` 做同一批向量的对照（Node 版 `orderFromToken` 与服务端 `token.ts` 同源）；`build-ios.mjs` 的参数校验与 `release.json` 生成用 Node 测试覆盖（不执行 `cap sync`）。**未构建、未跑 XCTest、未跑模拟器。**

## 4. A2 Android 宿主

### 4.1 复制范围

复制 `v4/apps/player-app`（`8c08553`）到 `pw/apps/player-app/`，与 `v4/tools/build-android.mjs`、`check-android-routes.mjs`、`android-build-number.mjs` 到 `pw/tools/`。不复制：`androidTest`、`bridge2Test` 的仪器测试（依赖 V4 样本站与 V4 站点上的设备聊天，v1 没有）、`gradle-wrapper.jar`（二进制，构建时由 Gradle 生成）、品牌 `webp`（由构建脚本从玩家端产物提取，沿用 V4 的 `android-brand.mjs` 逻辑时复制）、`tools/publish-android*.mjs`、`android-guide.mjs`、`android-legacy-preview.mjs`、`serve-android-guide.mjs`（指南更新属 V4 的发布流程，v1 不带）。

### 4.2 站点与更新

- `build.gradle` 的四个 `API_ORIGIN`（V4 的测试站、正式站）、`Policy.java` 的 `SITE`、`MOUNT`、`BACKUP_URL`、文本审核地址、`routes.json` 的 `origin`、`updates.ts` 的站点判断，全部改为构建参数：Gradle `-PplayerSite`、`-PplayerMount`，TS 侧由构建脚本生成的 `release.json` 注入；仓库里没有任何 V4 站点地址。`local`、`dev` 两个回环变体的端口（18095、18096）保留为本机联调约定。
- **站内更新接口**：V4 的 `AppUpdate.java` 向站点取同签 APK 的清单（`packages/server-runtime/android-update.mjs`）。v1 Client 不提供该清单，本批**不新增更新接口**（差距清单写"由 Client 提供"，需要先有发布通道与签名策略的决定，且会向 Client 增加公共路径），宿主默认关闭站内更新：`release.json` 无 `update` 字段时 `AppUpdate` 不发请求。该项列入待决（第 10 节）。
- **路由表**：`routes.json`（原生按方法、路径、查询参数名、正文类型校验的请求表）重写为 v1 的路径集合，并用测试逐项断言每条路由在 v1 Client 的路由表里存在。去掉 `local-chat*`、`backups*`、`moderation*`、`/gateway/v1/*`。

### 4.3 偏离：不删 ChatStore

差距清单要求"去掉原生 SQLite 聊天库与本机通道"。本机无 JDK，无法编译，`PlayerHost`、`MainActivity`、`GuideUpdates` 与 `ChatStore` 通过 `WebMessageListener` 相互牵连，手改 Java 无法验证。因此：

- Java 侧保持复制原样（只改站点常量与应用常量）。
- **让它永不开启**：`ChatStore` 只在 `Session` 拿到站点会话接口对带 `X-Player-Bridge: 3` 的已登录请求返回的 `X-Player-Lease-Ms` 后才开库；v1 的会话接口不返回该头。测试固定：v1 `GET /auth/session` 的响应头集合不含 `X-Player-Lease-Ms`（对真实 Client）；`routes.json` 不含任何设备聊天路由。
- 玩家端入口 `main.ts` 重写为只做四件事：校验在宿主内且为顶层、安装 `PlayerPlatform`（文件导出、选取）、挂载玩家端、返回键处理；不引用 `storage.ts`、`upgrade.ts`、`stage.ts`、`legacy-*`（这些 TS 文件不复制）。
- 列入"需在有 JDK 与 Android SDK 的机器上完成"的后续：删除 `ChatStore`、`LegacyReader`、`GuideUpdates` 与相关 `PlayerHost` 分支，编译，跑 `PlayerTest`。

### 4.4 检查

Node 下：`transport` 的请求帧编解码与路由表校验（V4 `tests/android-transport.test.mjs` 与 `android-routes.test.mjs` 的同类用例改接 v1 路由表）；`release.json` 生成；"无硬编码 V4 站点"的源码检索断言；"无签名文件、描述文件、密钥"的文件名检索断言。Java 只做文本级检查（无 V4 站点地址、无 `v4test` 之外的凭据字样）。**未编译、未装机。**

## 5. J1 迁移工具

### 5.1 现状核对（2026-12-30 实测）

用 V4 `8c08553` 的 DDL（`db`、`email`、`product`、`alipay`、`wechat-native`、`creator-revenue`、`billing`）与 `bc192cd` 的 `apple-iap` 建一个一次性库，与 v1 Client 库（`product` v33、billing 全迁移）逐列比对。结论：**两边同源，共有表大多只差少数列**。

| 类别 | 内容 |
| --- | --- |
| 共有表且列相同或仅 v1 多审计列 | `accounts`（V4 多 `workspace_backup_key`、`profile_avatar_asset_id`）、`personal_works`、`shared_works`、`personas`、`assets`（V4 多存储来源与媒体列）、`asset_references`、`product_*` 大部分、`billing.wallets`、`billing.entries`、`billing.timed_*` |
| V4 独有，不迁 | `wechat_*`、`alipay_*`、`apple_*`、`payment_disputes`、`device_share_receipts`、`media_store`、`media_copy`、`presentation_changes`、`workspace_backup_*`、`chat_media_*`、`generation_media_*`、`baseline_*`、`model_*`、`role/memory_prompt_templates`、`support_media`、`support_pending`、`product_ticket_snapshots`、`email_*`（v1 另有邮箱认证表，见 5.3 的映射）、`registration_invite*` |
| v1 独有 | 案卷、客户上报、内容溯源、采购、公告、提示词绑定等，迁移不触及，由 v1 机制生成 |
| 同名不同形 | `conversation_memory_blocks`（两边结构不同，V4 在设备模式下为空，不迁）、`billing.chat_turns`（形状不同，在途回合必须先排空，不迁） |

### 5.2 命令与阶段

CLI：`bun run v4-migrate -- <子命令> [--config migration.config.json]`，入口 `api/runtime/v4-migration-main.ts`，逻辑在 `api/migration-v4/`（表清单与映射、批读写、核对、报告）；它是运维工具，直接用 `pg`，不进入 Client 的 API／业务／数据三层，也不在 Client 进程内运行。

| 子命令 | 作用 |
| --- | --- |
| `plan` | 只读源库，输出表清单、行数、与目标库的列映射、每个表的处理方式（迁移、不迁、折算）和估计耗时；不写任何东西 |
| `drain-check` | J3：列出在途事项（5.5），全部为 0 才退出码 0 |
| `run` | 迁移。要求配置里三个待定参数已显式填写（第 7 节）。目标必须为"空"（`accounts` 无行且无迁移运行记录）或"续跑"（存在同一源指纹的 `running` 运行记录） |
| `verify` | 按账号与按表核对，写报告（JSON 与 Markdown），退出码 0 才算通过 |
| `rollback` | 回退（5.6）：只删除本工具写入的行（按运行号标记），目标回到空状态 |
| `apple-offers` | 2.5 的商品映射写入 |

源只读：连接后立即 `SET default_transaction_read_only=on`，整个读取在一个 `REPEATABLE READ` 只读事务里（停写后源不再变化，快照仅作双保险）；源库连接串只从环境变量 `V4_SOURCE_DATABASE_URL` 读取，不接受命令行参数以免进入进程列表。目标库连接取 Client 现有配置（`DATABASE_*`），目标的 `product` 组件必须已迁移到 v35 以上。

### 5.3 映射与写入

通用引擎：每张表按主键键集分页（每批 500 行）读取，目标只写**两边都有的列**；目标独有列取默认值；源独有列被丢弃并在 `plan` 与报告里列出；`INSERT ... ON CONFLICT DO NOTHING`，所以同一批重放不重复；每批提交后在 `v4_migration_progress`（v35 新表：`run_id`、`table_name`、`last_key`、`rows_read`、`rows_written`、`status`）更新断点，崩溃后 `run` 从断点继续。迁入的每一行都记在 `v4_migration_rows`（只记表名与主键，用于回退；大表以主键区间压缩存储）。

| 顺序 | 表 | 处理 |
| --- | --- | --- |
| 1 | `accounts` | 保留原 `id`、`tenant_id`、`upstream_user_id`、`display`、`preferences`、`profile_settings`、`revision`、`created_at`、`xiaohongshu_id`、`registration_source`、`suspension_reason`、`freeze_publication_author`、`product_status`；V4 的 `workspace_backup_key` 不进 `accounts`，进 `v4_backup_keys`（第 6 节）。账号 ID 不变，所以 `.xybackup` 头里的 `owner` 仍然有效 |
| 2 | 邮箱认证 | V4 `email_accounts` → v1 邮箱账号表。口令哈希、盐与参数原样搬（两边来自同一实现，实施时用测试核对 v1 能验证 V4 的哈希；不能则列入偏离并要求用户重置密码） |
| 3 | `assets`、`asset_references` | 保留 ID、字节数、哈希与引用；`storage_origin`、`purpose`、`media_*` 等 V4 存储列折算为 v1 `assets` 的位置字段；对象不复制，**位置指向原对象存储桶**，对象核对见 5.4 |
| 4 | `personal_works`、`shared_works`、`personas` | 原样（内容已在批 1 的 R1 对齐规则内） |
| 5 | `billing.wallets`、`billing.entries`、`billing.timed_grants`、`billing.timed_allocations`、`billing.daily_benefits` | 分录按原序号、原 `operation_id`、原时间写入，不经 `adjust` 函数；钱包余额直接取源值，随后核对"分录之和等于余额"。限时批次按原到期时间迁移 |
| 6 | `product_orders`、`product_entitlements` | 只迁**已终结**订单（`paid`、`cancelled`、`refunded`）与全部权益；`payment_mode` 保留（四值均被 v35 之后的约束接受）；在途订单不迁，必须先排空（5.5） |
| 7 | 社交与内容 | `product_relations`、`product_posts`、`product_comments`、`product_comment_likes`、`product_likes`、`product_threads`、`product_thread_members`、`product_thread_messages`、`product_events`、`product_collections`、`product_albums`、`product_history`、`product_creators`、`product_reviews`、`product_reports`、`product_tickets`、`product_ticket_messages`、徽章与发放、签到、CDK 与领取、邀请与发放、活动与参与：通用引擎 |
| 8 | 创作者 | `creator_revenue_rules`、`creator_revenue_daily`、`creator_revenue_batches`、`creator_battery_wallets`、`creator_battery_entries` 通用引擎；漏结日在排空检查里为 0 |

V4 节点内已决的审核、举报、提现保留为 Client 状态，不补建工单；Business 的客户副本与案卷由 v1 正常同步机制在启动后生成，工具不写 Business 库。

### 5.4 核对与报告

`verify` 逐账号核对并写报告 `reports/v4-migration-<运行号>.{json,md}`（不含邮箱、口令哈希、正文，只有账号 ID 与计数）：

| 项 | 核对 |
| --- | --- |
| 余额 | 每个账号：钱包 `balance`、`free_balance`、`held`、`free_held` 与源相等；目标分录之和等于钱包余额；限时批次未到期合计相等 |
| 订单 | 每个账号：按状态与 `payment_mode` 的订单数相等；已终结订单的快照摘要相等 |
| 权益 | 每个账号：权益条数、最晚到期时间相等 |
| 作品 | 每个账号：作品数与内容摘要的聚合相等 |
| 对象可读 | 每个账号的 `assets`：行数与字节合计相等；`--object-check fs:<目录>` 时逐个核对对象文件存在、大小相等；`--object-check none` 时在报告标"未探测"（生产对象存储由运维探测，见运行手册） |
| 表级 | 每张迁移表：源行数、目标新增行数、跳过行数（冲突）与丢弃列清单 |
| 不迁表 | 报告列出每张不迁表的源行数，使"没有迁"可见 |

报告顶部给出结论（通过、不通过）与不通过的账号清单（可读文字），不通过时 `verify` 退出码非 0，运行手册禁止进入切换步骤。

### 5.5 J3 排空检查

`drain-check` 读源库，计数并列出（只输出计数与订单号，不输出买家信息）：微信、支付宝、Apple 订单中非终态的；`wechat_discrepancies`、`payment_disputes` 未结的；`billing` 未结预留（`held>0` 的钱包）；`billing.chat_turns` 非终态；`creator_revenue_daily` 未结日；`product_withdrawals`、`product_reports`、`product_reviews` 中待处理的**只提示不阻止**（它们作为 Client 状态原样迁移）。限时电量未到期批次不阻止，按原批次迁移。结果写入报告。非零项阻止 `run`。

### 5.6 回退

切换前（v1 尚未接管域名）：`rollback` 删除本工具写入的行（`v4_migration_rows`），目标回到空；V4 此前只被只读使用，直接恢复写入即可。切换后（v1 已开始产生新数据）：**不提供自动回退**；运行手册要求先停 v1 写入，导出 v1 在切换窗口之后新增的数据（订单、账本分录、会话）以人工核对，再决定是否回到 V4，回到 V4 将丢失这段数据，除非另行迁回。这一点写入运行手册的决策表。

## 6. J2 密钥记录与 `.xybackup` 导入

- **密钥记录**：v35 新表 `v4_backup_keys(account_id 主键, sealed_key text, source_run, created_at)`，存 V4 `accounts.workspace_backup_key` 的原文（V4 用服务端备份凭据封装的密文）；J1 迁移时写入。解封需要 V4 的备份凭据文件（`WEBAPP2_BACKUP_KEY_FILE` 指向的 `...workspace-backup-v1`，64 位十六进制），v1 通过环境变量 `V4_BACKUP_CREDENTIAL_FILE` 读取（绝对路径、权限 0600、不进仓库）；未配置时导入接口返回 503。
- **导入接口**：`POST /api/v1/backups/import`（`Idempotency-Key`，请求体 `{file: <base64 的 .xybackup>}`，≤128 MiB 受 V4 的 `maxBackupBytes` 约束，API 层先按字节上限拒绝）。**开关**：环境变量 `BACKUP_IMPORT`（`1` 开，其余为关；默认关）。关闭时返回 404 `not_found`，不泄露存在性；开启但无密钥记录返回 409 `backup_key_missing`。
- **解封与归属**：按 V4 `backup-envelope.mjs` 的格式（魔数 `XYBACK01`，头 JSON 的 `owner`，`keyVersion=3` 用账号密钥 AES-256-GCM，头部作为附加数据）解封，实现取自 V4 并随测试用 V4 的参考实现生成的样例核对；`owner` 必须等于当前账号，否则 403。
- **导入内容**：只读快照的 `conversations[]` 里**明文**部分：会话行、`recent_messages`（仅 V4 保存的当前分支活动消息）、`memories`、`summary`、`state`。每个会话 ID 在 v1 已存在则**跳过并计入 `skipped`**，不覆盖（"只新增缺失会话"）；不存在则在一个事务内写入 `conversations`、`messages`、记忆、摘要、状态，历史消息**不重放模型、不扣电、不排队任务**，不产生护栏检测请求（它们是已存在的历史文本；是否需要对导入文本做内容安全检查列入待决）。V4 设备加密的候选、分支、存档（`device.entries`）无法在没有设备密钥的情况下读取，不导入，应答里给出 `unsupported` 计数。
- **图片**：快照 `files` 里的图片数据按大小（≤V4 上限）与魔数校验；v1 `assets` 中已存在同 ID 的资产（J1 已迁）只做引用核对，不存在的计入 `missing_assets` 并返回，不拒绝整个导入。
- **应答**：`{imported, skipped, unsupported, missing_assets, conversation_ids}`；同键同体重放返回原结果，同键不同体 409。

## 7. 运行手册与三个待定参数

运行手册 `docs/V4_CUTOVER_RUNBOOK_20261230.md`：前置条件与核对表；阶段 0 演练（用合成库）；阶段 1 通告与 V4 停新单；阶段 2 排空（`drain-check`）；阶段 3 停写与 `run`；阶段 4 `verify` 与对象探测；阶段 5 v1 接管（配置 `WEBAPP2_PUBLIC_ORIGIN`、通知地址、Apple 通知地址）与烟测；阶段 6 私聊导入窗口；阶段 7 V4 只读与下线；回退决策表与回退演练；运维需要对 V4 做的事（只读导出入口属于 V4 仓库，不由本仓库改动）。

三个待定参数，**都不是代码默认值替用户做的决定**：

| 参数 | 配置位置 | 值 | 代码行为 |
| --- | --- | --- | --- |
| 私聊是否必须迁 | `migration.config.json` 的 `privateChatImport`（`true`／`false`／`null`）；Client 环境变量 `BACKUP_IMPORT` | **待用户决定** | `run` 与切换前检查在其为 `null` 时拒绝并提示"待用户决定"；Client 导入接口默认关，`1` 打开，开与关都有测试 |
| V4 只读保留多久 | `migration.config.json` 的 `v4ReadonlyRetentionDays`（整数或 `null`） | **待用户决定** | 同上，`null` 时拒绝；该值只进报告与运行手册的下线日期计算，工具不对 V4 做任何操作 |
| 切换窗口能停多久 | `migration.config.json` 的 `cutoverWindowMinutes`（整数或 `null`） | **待用户决定** | 同上；`plan` 用各表行数与批速率给出估计耗时，估计超过窗口时在 `plan` 与 `run` 前检查中报警并退出码非 0，不自动缩小范围 |

## 8. K8 多 Client 实例验证

只做隔离测试与设计记录，**不改部署默认**。`tests/split/multi-client.integration.test.ts` 起两个完整的 `client` 角色服务（同一一次性 PostgreSQL、同一 schema）与最多一个 `worker`：

| 条件 | 用例 |
| --- | --- |
| 会话吊销 | 实例 A 登出（或管理员停用账号），实例 B 上同一会话的 WebSocket 在 5 秒内以 1008 关闭，后续 HTTP 请求 401；同账号的另一个会话不受影响 |
| 任务取消与通知 | 在实例 A 发起对话回合（上游桩扣住），在实例 B 对该任务 `POST /tasks/:id/cancel`；任务落为取消，worker 的推理被取消，A 与 B 上订阅该任务的 WebSocket 都收到终态；非所有者取消 404 |
| 唯一 worker | 两个 `client` 加两个 `worker`：第二个 worker 启动被拒；两个 `client` 都不启动恢复任务、不抢任务（对一个排队任务，只有一次上游调用）；worker 退出后另一个可接管 |
| 总连接预算 | 两个实例各自的连接数上限（`Database` 每实例两个池、每池 `max: 4`，加任务事件的 `LISTEN` 连接）的实测，把 PostgreSQL `pg_stat_activity` 的最大值写进验收表；数值的决定权仍在[共享库方案](CLIENT_SHARED_DATABASE_DESIGN.md) 2.1，生产 `max_connections` 未定前**不启用多实例** |

## 9. 分步

| 步 | 内容 | 验收 |
| --- | --- | --- |
| 7-0 | 本文 | 单独 docs commit |
| 7-1 | E3：离线 JWS、配置、分类（基础设施与纯函数）与测试 | 临时证书链：合法、篡改、错根、过期、缺 OID、错曲线、超长 |
| 7-2 | E3：迁移 v34、仓储、业务层、路由、玩家端分流、通知入口 | 隔离库集成：建单、提交、发货幂等、`finish` 条件、交易号争抢、环境与名单、通知重放、退款只置待核 |
| 7-3 | E3：恢复任务、`apple-offers` 接口与命令、服务间授权、注销暂停 | 桩 Server API：补单、退避、水位；授权目录测试 |
| 7-4 | A3：iOS 宿主与玩家端 StoreKit 网页改动 | Node 测试与 `swiftc` 静态检查 |
| 7-5 | A2：Android 宿主 | 路由表对 v1 的断言、静态检索 |
| 7-6 | J1：迁移 v35、引擎、`plan`／`run`／`verify`／`rollback`、合成 V4 库夹具与全量演练 | 见 5.4，含断点续跑、回退演练 |
| 7-7 | J2、J3：备份密钥与导入、`drain-check` | V4 参考实现生成的 `.xybackup` 样例；开关开与关 |
| 7-8 | K8：双实例测试 | 第 8 节四项 |
| 7-9 | 运行手册 | 评审通过 |
| 7-10 | 实施记录与验收表，差距清单批 7 标完成与未做子项 | — |

测试位置：Client 集成测试放 `tests/migration/*.integration.mjs`（进入 `test:migration`、`test:all`）与 `tests/split/*.test.ts`；玩家端宿主测试放 `pw/tests/unit` 与 `pw/tests/hosts`；每个 commit 前跑 `bun run test`、两份 `bunx tsc --noEmit` 与相关测试，最后跑全量。

## 10. 待决与风险

| # | 项 | 处理 |
| --- | --- | --- |
| 1 | 决定 3 的三个参数 | 第 7 节，待用户决定 |
| 2 | Android 站内更新接口与发布通道、签名策略 | 本批默认关闭站内更新；需要用户决定是否由 Client 提供清单与 APK 下载 |
| 3 | Android Java 侧 ChatStore 的删除 | 需要有 JDK 与 Android SDK 的机器 |
| 4 | Apple：App Store Connect 商品、审核账号、真实联调 | 需用户的开发者账号，另行授权 |
| 5 | V4 口令哈希能否被 v1 直接验证 | 5.3 第 2 步实施时核对，不能则要求用户决定是否强制重置 |
| 6 | 导入的历史文本是否需要内容安全检查 | 默认不检查（已是玩家自己的历史文本，不进入任何展示给他人的渠道）；待用户与法务确认 |
| 7 | V4 设备加密的候选、分支、存档无法导入 | 如实写进导入应答与手册 |
| 8 | 切换后回退 | 5.6：不自动回退 |
