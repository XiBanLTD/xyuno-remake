# V4 功能在 v1 实现的差距清单与计划（2026-12-29）

## 0. 方向与依据

用户 2026-12-29 决定："我们只在 v1 的基础上做"。

- 不改 `xyuno-v2`（芯宇宙 V4），不做 V4 节点接入 v1。此前的方案甲、乙（[V4 接入调研](V4_INTEGRATION_RESEARCH_20261221.md)第四节）不再采用。
- V4 有而 v1 没有的功能，在 v1 上实现：xinyuzhou-api 的 Client、Business、worker 角色，Platform（service-admin-server），Business Admin 与 Service Admin 两个前端。最终由 v1 取代 V4。
- 运营与所有后台管理统一由 Business Admin 承担。
- 同时已定：Business Admin 用自己的库，对接多个 Client，多个 Client 共用一个 Client 库（[共享库方案](CLIENT_SHARED_DATABASE_DESIGN.md):5-8）；审核、举报、提现、客服走 Business Admin 工单；护栏按 v1 缓冲后交付；模型配置由 Platform 下发。

本文回答三件事：V4 比 v1 多了哪些数据和功能，每项在 v1 落到哪里、守哪些约束；哪些不迁；按什么顺序做。本文只做设计，不改代码。

**取证基线**

| 仓库 | 提交 | 说明 |
| --- | --- | --- |
| V4 `/Users/markqin/xb-project/xyuno-v2` | `origin/main` `8c08553`（2026-12-27）；本地 `mark` `bc192cd`（2026-12-29） | 只读，未运行。两者已分叉：`mark` 比 `origin/main` 多 8 个提交（Apple 内购与 iOS 宿主），`origin/main` 比 `mark` 多 10 个提交（开场白、作品标签等修复）。下文未注明分支的 V4 位置两边相同 |
| v1 `xyuno-remake` | `mark` `ae19452d` | 本仓库 |

路径约定：`v2/` 指 V4 仓库根；`api/` 指 `xyuno-backend/services/xinyuzhou-api/src/`；`ddl/` 指 `xyuno-backend/services/xinyuzhou-api/backend/`；`ba/` 指 `xyuno-business-admin/src/`。

工作量为粗估：小（3 人日以内）、中（1–2 周）、大（2 周以上），按一人全职、含隔离测试计。

## 1. 结论

1. **最大的差距是用户端。** v1 至今没有上线可用的玩家页面：React 用户端暂停（`xyuno-client/README.md:1-3`），固定 Docker 只有两个管理端和 Client API（[v1 技术文档](REMAKE_V1_CURRENT_REFERENCE.md):62），用户 Cookie 路径与公开 API 路径还没统一（同文 160 行）。V4 的玩家 Web、Android 宿主、iOS 宿主都在线上或接近上线。v1 取代 V4 之前，必须先有一个接 v1 服务端会话的玩家端。
2. **数据层差距集中在支付、钱包和创作者收益。** 按 DDL 静态解析，V4 比 v1 Client 多 53 张表（`mark` 52 张、`origin/main` 50 张，并集 53 张，见第 3 节）。其中 21 张属于支付与钱包、5 张属于创作者收益，这两块 v1 只有沙箱实现（`api/business/product/commerce.ts:47,53,214`）。V4 用户的余额分四类（永久通用、永久免费、限时通用、限时免费），v1 钱包不支持，不补就无法无损迁移余额。
3. **对话的存储和检测不迁，改用 v1 现有做法。** V4 聊天记录在浏览器 IndexedDB 或 Android SQLite，输入检测在浏览器直连阿里云完成。v1 服务端持久消息，护栏在 Client 服务端三次检测、通过后才交付（`api/runtime/inference-moderation.ts:198-228`）。V4 的设备会话协议、本轮交付暂存、设备备份、分享回执都不迁。
4. **V4 自带运营后台不迁，功能并入 Business Admin。** V4 admin-server 有、Business Admin 没有的运营功能是：徽章、系统通知（含发奖）、权益配置、用途定价与模型卡、短期记忆策略、输入风控标签提示、创作者分成与结算、提示词测试、客服小助手模板（第 4.8 节）。V4 节点自审（含一键文本自动审核）改走 Business 工单。
5. **对话能力有一批 v1 缺的功能**：分块短期/长期记忆及其周期与收费线、Agent 状态栏独立生成与修复、客服小助手、聊天内图片与视频生成、按命中标签注入系统提示（第 4.3 节）。它们都要接到 v1 的任务、护栏、生成送审和 Platform 模型下发上。
6. **还缺一条从 V4 到 v1 的迁移路径。** 账号、作品、社交、钱包、订单在 V4 PostgreSQL，可按同源表结构映射到 v1 Client 库；私聊只在用户浏览器里，只能靠用户导出 `.xybackup` 后在 v1 导入。这是切换的前提，见第 4.10 节。
7. 建议分 8 批实施（第 6 节）。第 7 节的 5 项已由用户 2026-12-29 决定；决定 3 的三个参数（私聊是否必须迁、V4 只读保留多久、切换窗口能停多久）在批 7 前再定。

## 2. 在 v1 实现时统一遵守的约束

每项功能都按下表约束实施。第 4 节各项的"必守约束"列只写编号。

| 编号 | 约束 | 依据 |
| --- | --- | --- |
| K1 | 三层：API 不查库；业务层依赖 Repository/UnitOfWork 接口，不依赖 Express、Drizzle、pg；数据层不编排业务和外部调用 | `xyuno-backend/AGENTS.md`"后端改造硬约束" |
| K2 | 不改 v1 现有业务流程、权限、租户隔离、幂等、revision、分页、异步任务和结果未知处理。新增功能按 V4 的规则实现，但凡与 v1 现有规则冲突的，以 v1 为准或列入待决 | 根 `AGENTS.md` |
| K3 | 审核、举报、提现、客服及新增的人工核对类事项走 Business 工单：Client 送案卷事件，Business 保存证据与决定，再经内部命令由 Client 执行；决定保存不等于执行生效 | [v1 技术文档](REMAKE_V1_CURRENT_REFERENCE.md):48；`ddl/migrations/business/0005-credit-grant-orders.sql:2` |
| K4 | 幂等与未知结果：写接口用 `Idempotency-Key`，超时按原键查任务或回执，不换键重发；支付、发奖、结算的外部结果未知时保留原单待核，不自动补发或扣回 | 同上 2.4 节 |
| K5 | 租户隔离：管理端 tenant 参数只能收窄授权范围；跨租户只限平台超级管理员 | 同上 |
| K6 | 护栏缓冲后交付：生成前检测输入和上下文，生成完检测输出，通过后才交付；不做流式边生成边检测 | `api/runtime/inference-moderation.ts:198-228`；用户 2026-12-29 决定 |
| K7 | 模型、路由、执行用途选型由 Platform 下发，Client 拉取并按租期使用；不在 Client 本地维护模型配置 | `api/infrastructure/http/model-sync.ts`；用户决定 |
| K8 | 多个 Client 实例共用一个 Client 库，完整 worker 全库唯一（租约）。未完成跨进程会话吊销、任务取消与通知、后台任务归属和总连接预算的验证前，不启用多实例 | [共享库方案](CLIENT_SHARED_DATABASE_DESIGN.md)；`xyuno-backend/AGENTS.md` |
| K9 | 迁移只追加，不改已应用 SQL；现有账本函数的语义不变，新余额类别用新增列与新函数实现 | [v1 技术文档](REMAKE_V1_CURRENT_REFERENCE.md) 4.3 节；`xyuno-backend/AGENTS.md` |
| K10 | 管理凭据与用户凭据分开；新增管理功能的权限在 Platform 管理身份下授予，不随"管理员"自动获得 | 根 `AGENTS.md` |
| K11 | 生成的图片、音频、视频交付前查询生成审核结果（生成送审），并登记内容溯源 | `ddl/migrations/0013-generation-audio.sql`；`api/business/content-provenance/` |
| K12 | 管理端页面按 `docs/ADMIN_UI_GUIDELINES.md` 选样板，Dialog 遵守统一关闭检查 | 根 `AGENTS.md` |

## 3. 数据层：V4 独有的 53 张表

**方法**：分别提取两边 DDL 中的 `CREATE TABLE`。v1 取 `ddl/auth/email-schema.sql`、`ddl/product/schema.sql`、`ddl/db/schema.sql`、`ddl/billing/002_billing.sql` 与 `ddl/migrations/*.sql`（不含 `business/`）；V4 取 `v2/packages/business-core/{auth/email-schema.sql,billing/002_billing.sql}`、`v2/apps/player-server/src/modules/**/schema.sql`、`creator-revenue.sql`，以及在代码中建表的 `v2/apps/player-server/src/modules/wallet/orders.mjs:12`。差集去掉了 SQLite 本地表（`workspaces`、`migrated_workspaces`）、网关自带表（`gw_*`）和两边都有的 `browser_sessions`。设备请求工作表（每库一个 `*_requests` schema、`delivery_results`、`rows_*`，`v2/apps/player-server/src/modules/db/request-tables.mjs`）按设备会话单独处理，不计入。

[接入调研](V4_INTEGRATION_RESEARCH_20261221.md)结论第 2 点的"52 张"是 12-21 的读数。本次按当前两条分支重算：`mark` 52 张，`origin/main` 50 张，并集 53 张。差别是 `apple_*` 3 张只在 `mark`，`product_ticket_snapshots` 只在 `origin/main`。

处理方式：**新建**＝在 v1 Client 库按同名或同义新建；**并入**＝v1 已有同类结构，扩列或改由其他服务承担；**不迁**＝功能不迁；**折算**＝结构不建，迁移时把数据折算进 v1 现有结构。

| 功能 | 表 | V4 位置 | v1 处理 | 第 4 节 |
| --- | --- | --- | --- | --- |
| 微信支付 | `wechat_attempts`、`wechat_receipts`、`wechat_notifications`、`wechat_refunds`、`wechat_discrepancies` | `v2/apps/player-server/src/modules/wechat-native/schema.sql:14,33,41,46,53` | 新建；差异待核另送工单 | E1、E4 |
| 支付争议 | `payment_disputes` | 同上 `:60` | 新建 | E4 |
| 支付宝 | `alipay_orders`、`alipay_notifications` | `v2/apps/player-server/src/modules/alipay/schema.sql:30,84` | 新建 | E2 |
| Apple 内购（仅 `mark`） | `apple_orders`、`apple_notifications`、`apple_recovery` | `v2/apps/player-server/src/modules/apple-iap/schema.sql:30,58,67` | 新建 | E3 |
| 回合报价 | `billing.chat_prices`、`billing.chat_turns` | `v2/packages/business-core/billing/002_billing.sql:262,290` | 新建（Client billing schema） | D1 |
| 用途定价与模型卡 | `billing.purpose_prices`、`billing.execution_purposes`、`billing.model_cards` | 同上 `:354,385,345` | 价格版本新建于 Client；模型卡描述与标签并入 Platform 模型目录 | D1、H4 |
| 权益与限时电量 | `billing.benefit_policies`、`billing.daily_benefits`、`billing.timed_grants`、`billing.timed_allocations` | 同上 `:399,411,419,435` | 新建 | D2 |
| 奖励发放记录 | `device_reward_grants` | `v2/apps/player-server/src/modules/wallet/orders.mjs:12` | 新建（不再带 device 前缀，含会员开通、每日、对话奖励） | D2 |
| 创作者收益 | `creator_revenue_rules`、`creator_revenue_daily`、`creator_revenue_batches`、`creator_battery_wallets`、`creator_battery_entries` | `v2/apps/player-server/src/modules/product/creator-revenue.sql:1,15,33,22,25` | 新建 | F1 |
| 徽章 | `product_badges`、`product_badge_grants` | `v2/apps/player-server/src/modules/product/schema.sql:110,114` | 新建 | F3、H1 |
| 评论点赞 | `product_comment_likes` | 同上 `:41`（同处给 `product_comments` 加 `parent_id`，`:38-39`） | 新建，并给 v1 `product_comments` 追加回复列 | G1 |
| 互动逐条已读 | `product_event_reads` | 同上 `:18` | 新建 | G2 |
| 邀请发奖 | `product_invite_payouts` | 同上 `:245` | 新建 | B3 |
| 邀请对话资格 | `invite_turn_evidence` | `v2/apps/player-server/src/modules/db/schema.sql:211` | 新建；来源 `device_turn` 改为 v1 服务端回合 | B3 |
| 注册邮件 | `email_delivery_attempts`、`registration_invite_exclusions` | `v2/packages/business-core/auth/email-schema.sql:34,13` | 新建 | B2 |
| 客服附件 | `support_media`、`support_pending` | `v2/apps/player-server/src/modules/product/schema.sql:390`；`.../db/schema.sql:605` | 新建 | G4 |
| 工单页面快照（仅 `origin/main`） | `product_ticket_snapshots` | `origin/main:v2/apps/player-server/src/modules/product/schema.sql:277` | 新建，或并入工单消息附件，随 G4 定 | G4 |
| 聊天媒体 | `chat_media_assets`、`chat_media_jobs` | `.../db/schema.sql:136,154` | 新建，任务并入 v1 generation 流程 | C7 |
| 分块记忆 | `conversation_memory_blocks` | `.../db/schema.sql:281` | 新建（服务端持久） | C4 |
| 角色与记忆模板 | `role_prompt_templates`、`memory_prompt_templates` | `.../db/schema.sql:484,487` | 并入 Business 提示词方案，Client 不建表 | C10 |
| 生成音频队列 | `generation_media_queue`、`generation_media_backfill` | `.../db/schema.sql:369,372` | 并入：v1 已由生成送审带音频（`ddl/migrations/0013-generation-audio.sql:1`），队列不建 | I3 |
| 媒体存储运维 | `media_store`、`media_copy`、`presentation_changes`、`private_media_changes` | `.../db/schema.sql:562,568,596,610` | 不迁（V4 自身的存储切换工具）；迁移期按对象清单折算 v1 `assets` 位置 | I1、J1 |
| 统计基线 | `baseline_publication_turns`、`baseline_task_counts` | `.../db/schema.sql:198,204` | 折算进 v1 统计与 Business 指标 | I5、J1 |
| 设备分享回执 | `device_share_receipts` | `.../db/schema.sql:222` | 不迁，v1 `conversation_shares` 服务端持久并按幂等键防重 | C8 |
| 工作区备份对象 | `workspace_backup_objects`、`workspace_backup_receipts` | `.../db/schema.sql:542,547` | 不迁；V4→v1 的一次性导入另设临时结构 | C13、J2 |

合计：支付 11、钱包 10、创作者 5、社交内容 5、账号注册 3、客服 3、对话 5、媒体运维 6、统计基线 2、设备与备份 3，共 53。

V4 还在既有表上加了大量列，例如 `assets.storage_origin/purpose/media_*`（`.../db/schema.sql:554-590`）、`conversations.memory_settings/appearance/chat_options`（`:134-178`）、`billing.wallets.free_balance/free_held`（`002_billing.sql:14-15`）与 `billing.entries.timed_*`（`:395-397`）。这些列差异在 J1 迁移映射中逐表核对，本文不逐列列出。

## 4. 功能差距与落点

表列说明：**v1 现状**写"有 / 部分 / 无"及位置；**落点**写 Client 模块或表、Business Admin 页面或工单域、service-admin、Platform；**约束**引用第 2 节编号；**决定**标"是"的见第 7 节。

### 4.1 用户端宿主

| # | 功能 | V4 位置 | v1 现状 | v1 落点 | 约束 | 工作量 | 依赖 | 决定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A1 | 玩家 Web（发现、创作、会话、社群、钱包、充电中心、我的） | `v2/apps/player-web/src/views/*.vue`（12 个视图）、`v2/packages/web-shared/src/` | 无可用实现。`xyuno-client` React 暂停（`xyuno-client/README.md:1-3`）；`xyuno-client/legacy` 是原 webapp2 的 Vue 页面，与 V4 同源（两边都有 `catalog.ts`、`v1023.ts`、同名 10 个视图），只作联调 | 新的玩家前端目录（见决定 1），接 v1 Client 的 `/api/v1/**`、`/api/v1/ws` 任务订阅与原请求恢复；同源部署并统一 HTTPS、Cookie Path 与 `WEBAPP2_PUBLIC_ORIGIN`（[v1 技术文档](REMAKE_V1_CURRENT_REFERENCE.md):160） | K2、K4、K6 | 大 | 批 0 的会话路径统一 | 是（1） |
| A2 | Android 宿主（桥 3，入口 `android-v3.html`，原生选取、导出、SQLite 聊天库、站内同签 APK 更新） | `v2/apps/player-app/`；`v2/docs/ops/android.md:3-13`；更新规则 `v2/packages/server-runtime/android-update.mjs` | 无 | 宿主随 A1 放入 v1；去掉原生 SQLite 聊天库与本机通道，聊天走服务端；保留页面锁定、子资源白名单、文件导出、微信与支付宝扫码；站内更新接口由 Client 提供 | K2 | 中 | A1、E1、E2 | 是（1） |
| A3 | iOS 宿主与原生桥（`PlayerStoreKit`、`PlayerFiles`，导航与子资源规则，入口 `ios-v1.html`） | `v2/apps/player-ios/`（仅 `mark`）；`v2/docs/ops/ios.md:3-12,75-83`；`PlayerBridgeViewController.swift`、`Plugins/PlayerStoreKit.swift`、`StoreKit/StoreKitService.swift` | 无 | 宿主随 A1 放入 v1；StoreKit 交易交 Client `POST /points/apple-receipts/:id`（E3）；入口页安全头由 v1 站点发出 | K4 | 中 | A1、E3；Apple 开发者账号与审核账号 | 是（1） |
| A4 | 新手引导、页面缓存与骨架屏、反馈浮球 | `v2/docs/features/product.md:18-36`；`v2/apps/player-web/src/services/registration-guide.ts` | 无 | 纯前端，随 A1 | — | 小 | A1 | 否 |

### 4.2 账号与登录

| # | 功能 | V4 位置 | v1 现状 | v1 落点 | 约束 | 工作量 | 依赖 | 决定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| B1 | 单账号单浏览器登录：另一浏览器登录后旧会话立即失效，旧页收到 `session_expired` 后提示重登 | `v2/docs/features/product.md:7,56`；`v2/packages/business-core/auth/browser-sessions.mjs` | 部分。v1 只在同一浏览器换发时撤销旧令牌，不同浏览器会话并存（`api/business/auth/browser-sessions.ts:100-111`） | 若采用：Client `browser-sessions` 业务层加"同账号仅保留最新会话"，跨进程吊销沿用 `watch/revoke` | K2、K8 | 小 | — | 是（2） |
| B2 | QQ 邮箱注册、找回密码、注销后用原邮箱重注册、账号调试模式、发信尝试记录 | `v2/docs/features/product.md:76-102`；`v2/packages/business-core/auth/email-schema.sql:13,34` | 部分。v1 有邮箱账号与内测邀请码（`ddl/migrations/0002-local-email-accounts.sql`、`0003-registration-invite-content.sql`；Business Admin「内测邀请码」`ba/app/navigation.ts:19`） | Client `auth`/`email` 模块补找回密码、重注册与发信记录；Business Admin「账号」只读展示 | K2、K4 | 中 | — | 否 |
| B3 | 好友邀请双向奖励：注册即绑定、双方待领、一键领取入限时通用钱包、对话资格永久满足、按发放记录去重 | `v2/docs/features/product.md:104-113`；`.../product/schema.sql:245`；`.../db/schema.sql:211` | 部分。v1 有绑定、领取、规则（`api/api/product/commerce-routes.ts:15-17`；`api/business/product/commerce.ts:263-347`；Business Admin「邀请规则」`ba/app/navigation.ts:20`），只有单向会话奖励，旧客户端 `bind` 接口仍开放 | Client `commerce` 的邀请段按 V4 规则扩展；对话资格来源改为 v1 服务端回合完成；领取入 D2 的限时通用钱包 | K2、K4、K9 | 中 | D2 | 否 |

### 4.3 对话

| # | 功能 | V4 位置 | v1 现状 | v1 落点 | 约束 | 工作量 | 依赖 | 决定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | 聊天记录、分支、候选、存档、记忆保存在浏览器；设备请求工作表；本轮交付暂存 120 秒；原键查询 | `v2/docs/storage/ownership.md:3-5,23-56`；`v2/apps/chat-server/src/modules/device/device-chat.mjs`；`v2/apps/player-server/src/modules/db/device-only.sql` | v1 服务端持久消息与任务，WS 断开不取消任务，按原 `request_id` 恢复（[v1 技术文档](REMAKE_V1_CURRENT_REFERENCE.md) 3.1、3.3 节） | **不迁**，见第 5 节 | — | — | — | 否 |
| C2 | 浏览器端输入检测（STS 签发、浏览器直连 `TextModerationPlus`、自报结果） | `v2/packages/business-core/auth/moderation-token.mjs:10`；`v2/apps/player-web/src/services/input-moderation.ts:33`；`v2/apps/player-server/src/modules/auth/moderation-report.mjs` | v1 Client 服务端三次检测（K6）；另保留 `/api/v1/moderation/token`、`/report` 供旧页兼容（`api/api/router.ts:333-337`） | **不迁**，新玩家端不调用 token/report | K6 | — | — | 否 |
| C3 | 检测命中替换时，按命中标签把运营配置的提示文本固定进本轮主答系统提示；替换文本、拦截开关、通用提示、单标签提示可配 | `v2/docs/features/chat.md:137-143`；`v2/packages/business-core/auth/moderation-templates.mjs` | 部分。v1 有护栏策略（`ddl/migrations/business/0026-guardrail-policies.sql`），判定在 Business；未检索到"按标签注入系统提示" | Business 护栏策略增加替换文本与标签提示（revision）；护栏回执带命中标签；Client 上下文组装按回执注入。标签只来自服务端检测结果，不接受客户端自报 | K2、K6 | 中 | — | 否 |
| C4 | 分块短期/长期记忆：按会话周期整理、上下文压力提前归档、失败段跳过、缺段补记；短记收费线与默认周期（5–20 轮，初始 15） | `v2/docs/features/chat.md:81-115`；`.../db/schema.sql:281`；`v2/apps/chat-server/src/modules/jobs/memory-archive.mjs` | 部分。v1 有滚动摘要与记忆（`api/business/context/summary.ts`、`automatic-summary.ts`），未检索到短期/长期分块记忆 | Client `context` 与 `jobs`：新增记忆块表与整理任务（worker 执行），按 D1 用途价结算；Business Admin 新增「记忆策略」配置（H5） | K1、K4、K6（整理结果是否需检测见未核实 3） | 大 | D1、K7 | 否 |
| C5 | Agent 状态栏：每轮最多一次独立生成、缺字段补写、截断续写；后台「修复状态栏」选执行模型，不扣电 | `v2/docs/features/chat.md:81-87,113`；`v2/packages/contracts/runtime/agent-panels.mjs` | 无（`api/business/` 未检索到 panel 实现） | Client `jobs` 增加 panel 步骤；执行模型按用途由 Platform 下发（K7）；配置项在 Business Admin 用途定价页（H4） | K6、K7 | 中 | D1 | 否 |
| C6 | 客服小助手：`POST /api/v1/support/assistant`，灵芯非流式、独立模板、12000 字符预算、原键查询结果、不扣玩家电量 | `v2/docs/features/product.md:38-45`；`v2/apps/chat-server/src/modules/inference/support-assistant.mjs` | 无 | Client 新增接口，走 v1 推理与护栏（输入、输出检测）；模板放 Business 提示词方案（C10）；人工工单仍走客服工单 | K4、K6、K7 | 中 | C10 | 否 |
| C7 | 聊天内图片与视频生成、编辑（`image.generate/edit`、`video.fromText/fromImages/fromVideo`），异步任务轮询供应商 | `v2/apps/chat-server/src/modules/conversations/media-jobs.mjs:5-10,35-49`；`.../db/schema.sql:136,154`；页面 `v2/apps/player-web/src/components/ConversationMediaTools.vue:26` | 部分。v1 有生成任务、生成送审和内容溯源（`ddl/migrations/0013-generation-audio.sql`、`0012-content-output-assets.sql`），没有聊天内图像、视频生成 | Client `jobs` 新增媒体任务类型（worker 轮询），提示词走输入检测；结果进生成送审与内容溯源，审核通过才交付；模型（`qwen-image-3.0`、`happyhorse-*`）由 Platform 下发 | K4、K6、K7、K11 | 大 | Platform 模型目录支持媒体模型 | 否 |
| C8 | 选段分享：同键重试返回原链接，撤回保留防重回执 | `v2/docs/features/chat.md:71-79` | 有（`conversation_shares`，`api/data/repositories/conversations-product.ts`） | 不迁回执表；核对 v1 分享的同键重放与撤回语义即可 | K4 | 小 | A1 | 否 |
| C9 | 模型卡失败率分档（最近 100 个合格回合） | `v2/docs/features/chat.md:145-149`；`v2/packages/business-core/inference/model-signals.mjs` | 有（`api/business/inference/model-signals.ts`） | 核对分档阈值与取样口径是否一致 | — | 小 | — | 否 |
| C10 | 角色模板、记忆模板、灵芯精简模板与"重新生成提示词"、客服模板 | `v2/docs/features/chat.md:19-23`；`.../db/schema.sql:484,487`；`v2/apps/admin-web/src/**/AdminAgentTemplate.vue`、`AdminSupportTemplate.vue` | 部分。v1 Business 有提示词方案（`ba/app/navigation.ts:48-50`；`docs/PROMPT_CONFIG_DESIGN.md`） | Business 提示词方案增加对应方案类型；Client 按已发布版本读取并冻结到任务 | K2、K7 | 中 | — | 否 |
| C11 | 运营提示词测试（导入角色卡、准备、发送，用聊天执行资源） | `v2/apps/chat-server/src/entrypoints/api.mjs:64-79`；`v2/apps/admin-web/src/**/AdminPromptTest.vue` | 无 | Business Admin「提示词方案」内增加测试；执行交 Client（受托管理员命令）并走护栏；计入专用用途，不进玩家账 | K3、K6、K10 | 中 | C10 | 否 |
| C12 | 回合报价确认、价格变化需玩家确认、停止生成前确认等会话页交互 | `v2/docs/features/chat.md:195-205` | 无（无玩家端） | 随 A1，接 D1 报价 | K2 | 小 | A1、D1 | 否 |
| C13 | 全部聊天备份导出与导入（`.xybackup`，AES-256-GCM，导入只新增缺失会话，校验图片） | `v2/docs/features/chat.md:46-69`；`v2/apps/chat-server/src/modules/device/backup.mjs`；`v2/packages/business-core/auth/backup-envelope.mjs` | 部分。v1 有 `GET /me/export`（`api/api/router.ts:362`）与工作区导入（`api/business/workspace/import.ts`） | 常规换机备份**不迁**（服务端持久已覆盖）；只做一次性"导入 V4 备份"，见 J2 | — | — | — | 否 |
| C14 | 角色卡导入（JSON、PNG、XML 的解析与校验） | `v2/apps/player-web/src/components/CardImport.vue:54,76`（`POST /api/v1/card/import`，解析在 V4 player-server） | 无（v1 没有 `/card/import`，玩家端 1-4 已隐藏入口，`v1Features.importCard`） | Client 新增导入接口，解析与校验放服务端，结果走作品保存与内容校验，不绕过 R1 已对齐的字段集与展示清洗 | K2、K6 | 中 | A1 | 否 |

### 4.4 计费与钱包

| # | 功能 | V4 位置 | v1 现状 | v1 落点 | 约束 | 工作量 | 依赖 | 决定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D1 | 回合报价：每个主答、候选、改写、记忆单独建单，`rule_version`、预留、派发、结算、释放、结果未知保留；按用途发布单价与执行模型（正常聊天、修改后发送、重新生成、AI 改写、滚动摘要、短记、长记、手动重建）；双价（通用价与免费价）与 `allow_free` | `v2/docs/features/chat.md:151-205`；`v2/packages/business-core/billing/chat-turns.mjs`、`purpose-prices.mjs`；`002_billing.sql:262-397` | 部分。v1 有按请求预留、成交价快照、幂等结算和到期释放（`ddl/billing/002_billing.sql`；`api/business/billing/service.ts`），价格由 Platform 绑定（`ddl/migrations/0002-managed-model-prices.sql`）；没有按用途定价、双价和回合原单 | Client `billing`：新增回合原单与用途价格版本（追加迁移）；执行模型选择由 Platform 下发，运营单价由 Business Admin「模型计价」发布（决定 4）；网关执行用 `execution_purposes` 关联，只存用途与版本 | K4、K7、K9 | 大 | 网关账务 schema 对齐（I4） | 是（4） |
| D2 | 四类余额（永久通用、永久免费、限时通用、限时免费）、限时批次与 04:00 到期、持有上限 9,999、FREE 每日次数、会员档位每日权益与签到、开通赠电、当天升级补差 | `v2/docs/features/product.md:159-176`；`v2/docs/storage/ownership.md:124-147`；`002_billing.sql:399-466`；`v2/packages/business-core/billing/daily-plan.mjs`、`reward-policy.mjs`；`v2/apps/player-server/src/modules/wallet/orders.mjs:12` | 部分。v1 有签到、会员、CDK、库存（`api/api/product/commerce-routes.ts:3-14`），钱包只有一类余额 | Client `billing` 新增免费余额列、限时批次与分配表、奖励记录；现有 `credit`/结算函数语义不变，新增函数承担混合扣款；Business Admin 新增「权益」页（H3） | K4、K9 | 大 | D1、I4 | 否 |
| D3 | 钱包视图：分类流水、消耗明细、电卡使用历史、充电记录只列成功订单、首充记录、限时奖励、每日任务 | `v2/apps/player-server/src/modules/wallet/index.mjs:13-20`；`v2/docs/features/product.md:178-185` | 部分。v1 有 `/commerce/wallet`、`/commerce/ledger`（`api/api/product/commerce-routes.ts:4-5`） | Client `commerce` 新增 `/wallet/*`、`/points/*` 读接口，分页沿用 v1 游标规则 | K2 | 中 | D1、D2 | 否 |

### 4.5 支付

| # | 功能 | V4 位置 | v1 现状 | v1 落点 | 约束 | 工作量 | 依赖 | 决定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| E1 | 微信 Native 与 JSAPI（本站收银页、网页授权、预支付），通知验签解密，查单、关单，恢复任务（每 2 秒 12 单、租约 20 秒、8 次失败转待核），收款与发货分两事务 | `v2/docs/architecture/runtime.md:72-123`；`v2/apps/player-server/src/modules/wechat-native/`（`payments.mjs`、`settlement.mjs`、`notify.mjs`、`cashier.mjs`、`channel.mjs`） | 无。v1 只有沙箱单（`api/business/product/commerce.ts:47,53`） | Client 新增 `payments/wechat` 模块：渠道适配放 `infrastructure`，原单、收款、发货放业务层与数据层；恢复任务归唯一 worker；通知精确路径进 Nginx 白名单 | K1、K4、K8 | 大 | D2；商户签约与密钥 | 否 |
| E2 | 支付宝电脑网站、手机网站、当面付三种产品，RSA2 验签，到期与"交易不存在"宽限规则 | `v2/docs/architecture/runtime.md:26-62`；`v2/apps/player-server/src/modules/alipay/` | 无 | 同 E1，模块 `payments/alipay` | K1、K4、K8 | 大 | E1 的公共部分 | 否 |
| E3 | Apple 内购：StoreKit 签名交易提交、App Store 通知、环境判定与审核账号名单、通知历史补单 | `v2/docs/architecture/runtime.md:64-70`；`v2/apps/player-server/src/modules/apple-iap/`（仅 `mark`）；`v2/docs/ops/ios.md:56-63` | 无 | 同 E1，模块 `payments/apple`；`client=ios` 只下发 Apple 渠道 | K1、K4、K8 | 中 | A3、D2 | 否 |
| E4 | 差异、退款信号、两单争抢同一交易号、Apple Sandbox 非名单订单：停发并转人工核对；注销在支付未结时暂停 | `v2/docs/architecture/runtime.md:57-62,118`；`v2/apps/player-server/src/modules/wechat-native/disputes.mjs`；`v2/docs/features/product.md:151` | 无 | Client 记录待核事实并送案卷；Business 新工单域「支付核对」，运营只读证据、填写人工结论；不提供自动退款或扣回 | K3、K4 | 中 | E1–E3 | 是（5） |
| E5 | 正式电量包与月卡：商品修订、首充一次（首赠取代普赠）、复购报价修订加 `2^52`、多笔普通待付、退出未付不续码 | `v2/docs/features/product.md:125-158`；`v2/docs/architecture/runtime.md:89-119` | 部分。v1 有商品与会员目录、沙箱购买（Business Admin「商品与会员」`ba/app/navigation.ts:37`） | Client `commerce` 订单按 V4 规则扩展；Business Admin「商品与会员」增加售价、充值电量、首赠与普赠、`expected_revision` 编辑 | K2、K4 | 中 | E1、E2 | 否 |

### 4.6 创作者

| # | 功能 | V4 位置 | v1 现状 | v1 落点 | 约束 | 工作量 | 依赖 | 决定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| F1 | 创作者分成：读者聊天实扣的永久通用电量按作者与自然日合并、扣冲正、乘比例与电池包系数入电池包；规则按版本次日生效；每分钟补最早漏结日；超级管理员补结与冲正 | `v2/docs/storage/ownership.md:63-69`；`v2/packages/business-core/product/creator-revenue.mjs`；`v2/apps/admin-server/src/modules/product/creator-settlement.mjs:8-30` | 部分。v1 只有订单分账收益与结算（`api/business/product/commerce.ts:231`；Business Admin「收益结算」`ba/app/navigation.ts:41`），没有按聊天消费的日结 | Client 新建 5 张表，日结由唯一 worker 计算；Business Admin「收益结算」增加分成规则（revision）与日结批次查看；补结与冲正走工单 | K3、K4、K8、K9 | 大 | D1 | 是（5） |
| F2 | 创作者中心（收益、创作数据、作品排行）与单作品数据分析（近 7/30 天、自定义 366 天） | `v2/apps/player-server/src/modules/product/service.mjs:50-51`；`work-analysis.mjs`；`v2/docs/features/product.md:50,58-66` | 无 | Client `product` 新增只读接口，数据来自 v1 统计（client-reporting）与 F1 | K2、K5 | 中 | F1、I5 | 否 |
| F3 | 徽章：运营创建、编辑、发放、收回，用户最多佩戴 3 个 | `v2/apps/admin-server/src/modules/product/badges.mjs:2-47`；`v2/apps/player-server/src/modules/product/operations.mjs:10`；`.../product/schema.sql:110-118` | 无 | Client 新建表与 `/badges` 接口；Business Admin 新增「徽章」页（H1），发放与收回经受托管理员命令执行 | K3（直接命令）、K4、K5 | 中 | — | 否 |

### 4.7 社交、通知与客服

| # | 功能 | V4 位置 | v1 现状 | v1 落点 | 约束 | 工作量 | 依赖 | 决定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| G1 | 评论回复（`parent_id`）、评论点赞、删主评隐藏整楼、可见范围在分页前判断 | `v2/docs/features/product.md:68-74`；`v2/apps/player-server/src/modules/social/discussion.mjs`；`.../product/schema.sql:38-44` | 部分。v1 有评论（`api/business/product/social.ts:111`），`product_comments` 无回复列（`ddl/product/schema.sql:29-34`） | Client `social` 追加迁移与接口；评论删除仍触发案卷擦除（`ddl/migrations/0003-case-archive.sql:138`） | K2、K9 | 中 | — | 否 |
| G2 | 互动消息分三类、逐条已读 `read-items`、`summary` 视图、活跃上报附最新事件序号 | `v2/docs/architecture/runtime.md:153-162`；`v2/apps/player-server/src/modules/product/social.mjs:36`；`.../product/schema.sql:18` | 部分。v1 有收件箱与事件 | Client `social` 追加；分页沿用 v1 游标 | K2 | 中 | A1 | 否 |
| G3 | 系统通知：超级管理员向指定账号或全部正常账号发送，可附永久或限时电量、会员天数，玩家领取后入账，领取截止时间 | `v2/apps/admin-server/src/modules/product/notices.mjs:12-108`；`v2/apps/player-server/src/modules/product/commerce.mjs:16`；`v2/docs/storage/ownership.md:148-154` | 部分。v1 有公告（`ddl/migrations/0010-announcements.sql`）和单账号发积分工单（[积分发放设计](ADMIN_CREDIT_GRANT_DESIGN.md):1-5） | 不带奖励的通知：Business Admin 新增「系统通知」，经受托管理员命令写 `product_events`；带奖励的通知：一个批次一张工单，审批通过后 Client 写通知并生成可领取凭证，领取在 Client 事务内入账 | K3、K4、K5 | 中 | D2 | 否 |
| G4 | 客服附件：专用上传（WebP，最多 6 张，七天预览）、按消息读图、MP4 视频（5 MB）、提交时附页面快照与诊断摘要、未登录反馈收件箱 | `v2/docs/features/product.md:30-36`；`v2/docs/architecture/runtime.md:147-151`；`.../product/schema.sql:390`；`.../db/schema.sql:605` | 部分。v1 工单支持图片引用（`api/business/product/operations.ts:174-175`）与管理端读附件（`api/api/product/admin-operation-routes.ts:51`），无视频、页面快照和未登录反馈 | Client 客服模块追加附件类型与快照；案卷证据增加附件引用；Business Admin「客服工单」显示附件数量并按需加载 | K3、K4 | 中 | — | 否 |

### 4.8 V4 运营后台有、Business Admin 没有的功能

V4 运营路由的读写白名单见 `v2/apps/admin-server/src/modules/product/operations.mjs:108-117`，运营页面见 `v2/apps/admin-web/src/` 的 26 个组件。Business Admin 现有页面见 `ba/app/navigation.ts:16-51`。

| # | V4 运营功能 | V4 位置 | Business Admin 现状 | 落点 | 工作量 | 关联 |
| --- | --- | --- | --- | --- | --- | --- |
| H1 | 徽章管理 | `badges.mjs`；`AdminBadges.vue` | 无 | 新页「徽章」（内容管理） | 小 | F3 |
| H2 | 系统通知与发奖 | `notices.mjs`；`AdminNotices.vue` | 有「公告管理」，无通知发奖 | 新页「系统通知」（内容管理）；带奖励批次走工单 | 中 | G3 |
| H3 | 权益（四档开通赠电与每日领取、FREE 次数、限时上限） | `operations.mjs:449,732`；`AdminBenefits.vue` | 无 | 新页「权益」（商品与活动），按 revision 发布 | 中 | D2 |
| H4 | 用途定价、模型卡、模型上下架与上游计量、状态栏修复模型 | `operations.mjs:450-456,733-734`；`AdminPurposePrices.vue` | 部分，「模型计价」「系统模型」（`ba/app/navigation.ts:43`） | 「模型计价」扩展为按用途；执行模型和上下架在 Service Admin 模型目录，经 Platform 下发 | 中 | D1、决定 4 |
| H5 | 短期记忆收费线与默认周期 | `AdminCompressionPolicy.vue` | 无 | 「模型计价」内的用途规则 | 小 | C4 |
| H6 | 输入风控替换文本、拦截开关、标签提示 | `AdminModerationTemplates.vue`；`v2/packages/business-core/auth/moderation-templates.mjs` | 部分，护栏策略在「接入设置」 | 「安全审计 → 接入设置」增加替换文本与标签提示 | 中 | C3 |
| H7 | 创作者分成规则、日结、补结、冲正 | `creator-settlement.mjs`；`AdminCreatorRevenue.vue` | 部分，「收益结算」 | 「收益结算」扩展 | 中 | F1 |
| H8 | 提示词测试 | `AdminPromptTest.vue` | 无 | 「提示词方案」内 | 中 | C11 |
| H9 | 客服小助手模板、灵芯与 Agent 模板 | `AdminSupportTemplate.vue`、`AdminAgentTemplate.vue` | 部分，「提示词方案」 | 增加方案类型 | 小 | C10 |
| H10 | 作品一键自动审核（运营点按钮调阿里云文本检测后批量通过） | `v2/apps/admin-server/src/modules/product/auto-review.mjs:7-30,204-211`；`v2/apps/admin-server/src/entrypoints/api.mjs:24` | 有 AI 审核证据（`ddl/migrations/business/0024-review-ai-evidence.sql:2`） | **不迁**，见第 5 节 | — | — |
| H11 | 商品售价与充值包电量编辑（`expected_revision`、计价代理授权） | `commerce.mjs:106`；`AdminOfferPrices.vue`；`v2/docs/features/product.md:155-157,180` | 部分，「商品与会员」 | 「商品与会员」扩展 | 小 | E5 |

V4 运营已有、Business Admin 也有的：账号（含导出、批量停用）、内测邀请码、邀请规则、作品审核、已发布作品下架、创作者申请、举报、客服工单、提现、推广活动与参与审核、商品目录、兑换码、账单、数据看板与推荐权重（v1 `api/api/product/admin-operation-routes.ts:61`）、能力与任务控制。这些只核对字段差异，不另立项。V4 的模型供应商与路由管理（`v2/apps/admin-server/src/modules/inference/models.mjs`、`ProviderAdmin.vue`）对应 Service Admin 的模型目录与供应商页面。

### 4.9 运维与存储

| # | 功能 | V4 位置 | v1 现状 | v1 落点 | 工作量 | 决定 |
| --- | --- | --- | --- | --- | --- | --- |
| I1 | 媒体目录按环境与用途绑定、原件复制与对账、头像和工单专用对象 | `v2/docs/ops/media-storage.md`；`.../db/schema.sql:556-616` | 部分。v1 有资产存储与引用（`api/runtime/asset-storage.ts`） | 不迁工具；J1 迁移时按 V4 对象清单把位置写进 v1 `assets` | 中（含在 J1） | 否 |
| I2 | 展示图片外置与兼容读取（作品正文中的大图分段存储） | `v2/docs/architecture/runtime.md:137-145` | 无 | 若迁移数据中存在外置展示图，J1 需还原为 v1 可读的格式或在 Client 增加读取兼容；规模待盘点 | 中 | 否 |
| I3 | 生成音频补队列 | `.../db/schema.sql:369-380` | 有同类（`ddl/migrations/0013-generation-audio.sql:1-8`） | 不迁 | — | 否 |
| I4 | 网关版本与网关自带账务 schema：V4 网关内置钱包迁移，与业务端双价、免费余额同步变更 | `v2/apps/gateway/migrations/002_billing.sql`；`v2/docs/storage/ownership.md:140` | v1 使用工作区 `apps/gateway`，C++ 网关与 Python 适配器保持不动 | 批 0 核对：v1 Client 与哪一版网关二进制、账务 schema 配合；D1、D2 的钱包变更若触及网关公共部分，先列出差异再定（不改 C++） | 小（核对） | 否 |
| I5 | 统计基线（迁入时的历史发布轮次、任务计数） | `.../db/schema.sql:198-209` | v1 统计来自 client-reporting 与 Business 指标 | J1 折算进 v1 统计 | 小 | 否 |

### 4.10 V4 到 v1 的迁移与切换

| # | 事项 | 说明 | v1 落点 | 约束 | 工作量 | 决定 |
| --- | --- | --- | --- | --- | --- | --- |
| J1 | 服务端数据迁移 | V4 PostgreSQL 的账号、身份、作品、发布、社交、客服、商品、订单、渠道回执、钱包与分录、创作者账、对象清单，按同源表与第 3 节映射写入 v1 Client 库；Business 客户副本与案卷由 v1 正常同步机制生成，不直接写 Business 库。V4 节点内已决的审核、举报、提现保留为 Client 状态，不补建工单 | 独立迁移工具（只读 V4 库，写 v1 隔离库后校验再切换）；按账号核对余额、订单、权益与对象可读 | K2、K4、K9 | 大 | 是（3） |
| J2 | 浏览器私聊迁移 | V4 服务端没有私聊（`v2/apps/player-server/src/modules/db/device-only.sql`）。只能由用户在 V4 导出 `.xybackup`，在 v1 导入为服务端会话。解封需要 V4 账号密钥记录，J1 需迁移该记录 | Client 新增一次性导入接口（只新增缺失会话，校验归属与图片），导入的历史消息不重放模型、不扣电 | K4、K5 | 中 | 是（3） |
| J3 | 切换期在途事项 | 支付待付与待核、限时电量未到期批次、本轮结果未签收、创作者漏结日 | 切换前 V4 停新单并排空恢复任务；v1 接管通知地址前完成 J1 增量；未结事项按原单迁移 | K4 | 中 | 是（3） |

## 5. 不迁或以 v1 现有做法替代

| V4 做法 | 处理 | 理由 |
| --- | --- | --- |
| 私聊、分支、候选、存档、记忆存在浏览器 IndexedDB 或 Android SQLite；设备请求工作表、加密快照协议 1/2/3、`/api/v1/local-chat*`、本轮交付暂存 120 秒、设备记忆凭证（`v2/docs/storage/ownership.md:3-5`；`v2/docs/features/chat.md:9-44`） | 不迁，v1 服务端持久 | v1 消息、任务、生成步骤都在 Client 库（`ddl/db/schema.sql:244-251`），WS 断开不取消任务、按原请求恢复，已覆盖刷新找回。迁设备协议会引入第二套会话权威来源 |
| 浏览器端输入检测、STS 临时凭据、`moderation/report` 自报结果 | 不迁，v1 服务端护栏 | V4 自己的注释写明浏览器结果"只作诊断，不作授权依据"，服务端未校验本轮是否已检测（[V4 链路摸查](V4_CHAT_REQUEST_CHAIN_SURVEY_20261223.md) 结论 2）。v1 在服务端对输入、上下文、输出三次检测（K6）。v1 的 token/report 兼容入口只留给旧页 |
| 流式显示输出 | 不迁，按 v1 缓冲后交付 | 用户 2026-12-29 决定（K6）。首字延迟变为整段生成加检测时间，见 [接入调研](V4_INTEGRATION_RESEARCH_20261221.md) P6 |
| V4 节点自审与一键自动审核（`auto-review.mjs`） | 不迁，作品审核走 Business 工单，AI 检测结果作为工单证据 | 用户决定（K3）；v1 已有 AI 审核证据（`ddl/migrations/business/0024-review-ai-evidence.sql`）和冻结作品检测（`0028-frozen-work-moderation.sql`） |
| V4 自带运营后台 admin-server、admin-web | 不迁，功能并入 Business Admin（4.8 节） | 用户决定 |
| 节点本地模型配置（`model_providers`、`model_routes`、`AGENT_ROUTES_JSON`、运营端供应商管理） | 不迁，Platform 下发，Service Admin 管理 | 用户决定（K7） |
| V4 SLS 聊天归档（`private-archive.mjs`、本机转发器） | 不迁，在 v1 链路上做留痕 | v1 正文已在 Client 库，审计在 Business 库，见 [对话留痕方案](V4_CHAT_AUDIT_TRAIL_DESIGN_20261223.md) 开头的 v1 落点 |
| 设备分享回执 `device_share_receipts` | 不迁 | v1 分享在服务端持久，按幂等键防重 |
| 常规换机备份 `.xybackup`、`workspace_backup_*`、`/backups/*` | 不迁，只做一次性导入（J2） | 服务端持久后无需换机备份；v1 已有 `/me/export` |
| 每节点独立数据库、单节点四进程部署 | 不迁，多 Client 实例共库、唯一 worker | 用户决定（K8） |
| 媒体存储切换工具与展示图迁移批次表 | 不迁，迁移期一次性折算 | 属 V4 自身的存储演进 |
| 用户端关闭 `/v1/chat/completions` 与 `/v1/models` | 不跟随，v1 保持同步 `/v1/chat/completions` | `xyuno-backend/AGENTS.md` 要求不改成任务接口，也不改其协议；是否对玩家关闭另议 |
| V4 Python webui 网关控制面 | 不迁，由 Service Admin 与 service-admin-server 承担 | 已在逐接口重写 |

## 6. 分批计划

顺序按依赖排：玩家端是所有用户功能的载体，钱包是支付、通知发奖、创作者收益的前提，迁移最后做。每批独立提交、独立验收，验收全部在隔离库和本机完成，不部署。

| 批 | 内容 | 验收标准 |
| --- | --- | --- |
| 0 准备 | 第 7 节决定 1–5（已于 2026-12-29 决定，决定 3 的参数除外）；统一用户 HTTPS、Cookie Path、API 路径与 `WEBAPP2_PUBLIC_ORIGIN`；网关版本与账务 schema 核对（I4）；只读盘点 V4 数据规模（表行数、外置展示图、对象数量），盘点在 V4 主机由运维执行 | 决定写入本文；v1 用户在 HTTPS 下登录、写入、退出、WS 订阅与重连通过；网关差异清单；盘点结果 |
| 1 玩家端接 v1（**已完成 2026-12-30**，实施与验收见[设计文档](PLAYER_WEB_ON_V1_DESIGN_20261229.md)第 8、9 节；1-1 `f8d22e79`、1-2 `21a52c15`、1-3 `a929c033`、1-4 `dd601e53`、1-5 `ce446b89`、1-6 `90c87a05`、1-7 `6f60c8cc`、1-8 `902a44e6`、1-9 `0658a114` `723a9521` `a7abef54`；R1 的 v1 改动 `0efc806a` `0bc812a5` `620ae298` `e285c189` `03a629f9`，大卡 `ca0a11a7`；跨租户一项见设计 9.7 第 1 项） | A1、A4、C8、C9、C12；新玩家端覆盖 v1 现有的浏览、创作、会话、社群、客服、举报、沙箱钱包 | 用户流程全部走 v1 Client：每轮护栏三次检测、缓冲交付；断网刷新按原请求恢复；送审、举报、客服形成 Business 工单并执行回执；跨账号与跨租户访问被拒 |
| 2 钱包与计费（**已完成 2026-12-30**，实施与验收见[设计文档](BATCH2_WALLET_BILLING_DESIGN_20261229.md)第 13 节；设计 `084d3b25`，迁移 v6、v7 `a89ffe3e`，v8 `77880917`，业务层与发布接口 `73976dbd`，任务集成 `1ba5b908`，Business Admin 页面 `8d64cea7`，钱包视图对齐 `c9b3ec71`，价格冲突保护 `0a27309c`，玩家端 `fcdc3c08`，测试竞态 `317c8c2c`，B3 `991e4b0e`；未做：Platform 下发 `purposes`、注册与会员开通赠电的触发点、注册时绑定好友码、玩家端邀请页，见该文 13.5） | D1、D2、D3、B3、H3、H4、H5 | 追加迁移在空库与 v1 现有库上均可执行；回合原单的重放、并发、结果未知到期释放测试通过；四类余额混合扣款按批次到期顺序；FREE 次数与签到按北京时间 04:00；现有账本函数回归不变 |
| 3 支付（**已完成 2026-12-30**，实施与验收见[设计文档](BATCH3_PAYMENTS_DESIGN_20261229.md)第 17 节；设计 `aaf1680a`，迁移 v22 `c467b2b2` `feff3ea3`，渠道适配器 `378249ef`，业务层 `61f6be7e`，通知入口与恢复任务 `2a026d68`，支付核对工单域 `2c392c3e`，支付商品发布 `f7954777`，管理端「支付核对」`a06ea2e1`、「支付商品」`c0fb3e0f`，注册赠电与好友码 `0541274b`（回归修复 `3aa7a3ef` `164fe11e`），目录与历史 `6bc8bac9`，玩家端字段 `75330f26`，玩家端充电中心与邀请页 `a03857ef` `963a1814`；未做：Apple 内购（E3，批 7）、微信 JSAPI、支付宝手机网站与当面付、真实商户联调，见该文 17.2、17.5） | E1、E2、E5、E4（支付核对工单） | 离线签名与应答用例：验签失败、重放、错额、超时、断流、进程中断、两单争抢同一交易号；收款与发货幂等；注销在支付未结时暂停；恢复任务只在唯一 worker 运行。真实商户联调另行授权 |
| 4 社交、通知、徽章、客服（**已完成 2026-12-30**，实施与验收见[设计文档](BATCH4_SOCIAL_NOTIFY_DESIGN_20261230.md)第 13 节；设计 `fcfe0148`，评论 `725504b9`，逐条已读 `285b5d53`，徽章 `5390fda5`，系统通知 `c6e7f48f`，客服附件 `7c95e833` `dd1c6a83`，找回密码 `b62081dc`，管理端「徽章」`054ec3ba`、「系统通知」`b0ce589e`，玩家端 `cca1668f`，端点用例 `a5ca92c2`；未做：G4 的 MP4 视频、七天预览与未登录反馈收件箱，B2 的注销后原邮箱重注册、调试模式与 `registration_invite_exclusions`（影响批 2、3 邀请去重，待决），见该文 13.2、13.5） | G1、G2、G3、G4、F3、H1、H2、B2 | 评论回复与删除计数正确；逐条已读不重复计数；系统通知不带奖励直接发送，带奖励经工单审批后才可领取、领取只入账一次；徽章发放走受托命令并有审计；附件按消息核权读取 |
| 5 创作者（**已完成 2026-12-30**，实施与验收见[设计文档](BATCH5_CREATOR_DESIGN_20261230.md)第 14 节；设计 `550d2604`，日结与归属 `9e8e5cc2`，worker 与规则发布 `8a8bfbc9`，补结与冲正工单 `a1554420`，创作者中心与分析 `fb359444`，管理端「创作者分成」`3d32dbcd`，`creator_approved` `08249161`，玩家端 `05c4be92`；未做：电池包的领取、兑换与提现（V4 也没有）、升级前历史消费的补算、记忆类子单归属（批 6）、视觉验收，见该文 14.2、14.5） | F1、F2、H7 | 日结只计已结读者实扣、排除作者本人；同日重复执行不重复入账；补结与冲正经工单；创作者中心与单作品分析不返回读者身份或正文 |
| 6 对话增强（**已完成 2026-12-30**，十一项都已动工，仍未做的子项逐项列在下面与该文 13.9.2；实施与验收见[设计文档](BATCH6_CHAT_ENHANCE_DESIGN_20261230.md)第 13 节；设计 `20dc27d5`，C14 `2ccf1fa9`，推理侧作品字段 `79f57ef8`，C10 用途绑定 `a7da47ab`，C6 `3626152f`，C5 `36738a61`，H9 `43bef2cb`，第二轮 C4 `1e2036ce`、C3 与 H6 `ee5e17d9`，第三轮 C11 `bd64f5e6`、H8 `af2c0e3a`、C7 图片 `b50bd069`；**做完**：C3 与 H6（通用提示、标签提示、处理开关）、C6、C11 与 H8、C14（文字字段）、C10 的绑定与 H9 页面；**部分**：C7（只做图片：生成与编辑、独立工作器、送生成送审、审核通过前不可见；**视频未做**——送审只能让审核员看到图片与音频；**未计费**——账本的操作集合不含 image；未登记内容溯源、没有玩家端入口、供应商以端口注入且默认没接）、C4（手动重建、会话级周期、压力提前整理、玩家端记忆页未做）、C5（无修复接口、无截断续写）、C10（`role`、`lingxin_lite` 只能绑定、推理不读）、R1 的推理侧字段（只有后置指令与多主角名单）；**未做**：Platform 下发 `purposes` 的生产者（`service-admin-server`，另一会话的服务），所以图片在现有快照上返回 409 `purpose_unavailable`） | C3、C4、C5、C6、C7、C10、C11、C14、H6、H8、H9 | 每项生成都经护栏并缓冲交付；媒体生成结果进生成送审，审核前不可见；记忆整理失败段跳过且不影响主答；客服小助手同键只登记一次、不扣玩家电量；模型与执行用途全部来自 Platform 下发 |
| 7 移动宿主、迁移与切换 | A2、A3、E3、J1、J2、J3；多 Client 实例验证（K8） | Android 与 iOS 宿主只打开入口文档、子资源白名单生效、Apple 交易在服务端确认后才 `finish`；迁移工具在 V4 库副本上全量演练，按账号核对余额、订单、权益、作品、对象可读；`.xybackup` 导入只新增缺失会话；双 Client 实例下会话吊销、任务取消、唯一 worker 验证通过；回退步骤演练通过 |

批 2 与批 1 可并行开发后端部分，但批 2 的页面依赖批 1。批 6 内各项相互独立，可按产品优先级拆开。

## 7. 用户决定

用户 2026-12-29 对本节原稿回复"是的 继续"，即按倾向采纳决定 1、2、4、5 和决定 3 的方式。决定 3 的三个参数仍待定，批 7 开始前再问。

1. **玩家端基线：复制 V4 Vue 代码。已决定（用户 2026-12-29）。** 复制 V4 `apps/player-web` 与 `packages/web-shared` 进 remake 新目录 `xyuno-player-web/`，去掉 `local-chat` 设备层，改接 v1 服务端会话；Android、iOS 宿主在批 7 同样复制。`xyuno-client` 的 React 用户端与 `legacy/` 保持暂停，只作追溯（`xyuno-client/README.md` 顶部、根 `AGENTS.md` 目录说明已同步更新）。未选的方案：（b）以 `xyuno-client/legacy` 为基线补 V4 功能；（c）恢复 `xyuno-client` React。理由：现有用户用的就是 V4 界面；V4 与 legacy 同源，接口形状接近 v1；React 重写工作量最大。复制不改 V4 仓库，也不带 V4 的 `.git`。批 0、批 1 的实施设计见 [玩家端接 v1 设计](PLAYER_WEB_ON_V1_DESIGN_20261229.md)。
2. **登录会话规则：保留 v1 现规则。已决定（用户 2026-12-29）。** 不采用 V4 的"另一浏览器登录后旧会话立即失效"。v1 同浏览器换发时撤销旧令牌，跨浏览器会话并存（`api/business/auth/browser-sessions.ts:100-111`）。理由：V4 这条规则与聊天存在本机有关，v1 服务端持久后没有这个约束；改动属于登录业务流程变更。B1 不实施。
3. **迁移方式：一次性停写迁移。方式已决定（用户 2026-12-29），三个参数待定。**
   - 服务端数据一次性停写迁移，不做双写；切换窗口内 V4 停新单、排空恢复任务。
   - 私聊由用户从 V4 导出 `.xybackup`，再导入 v1（J2）。
   - 迁移 V4 账号密钥记录，供导入时解封备份。
   - V4 下线前保留只读导出入口。
   - **待定**（批 7 开始前问用户）：私聊是否必须迁；V4 只读保留多久；切换窗口能停多久。
4. **定价归属：模型归 Platform，单价与权益归 Business。已决定（用户 2026-12-29）。** 模型上下架、执行路由、按用途选执行模型由 Platform 下发（与已定的"模型配置由 Platform 下发"一致）；运营单价、双价、`allow_free`、FREE 次数和权益由 Business Admin 按 revision 发布，Client 按原单冻结的版本结算。V4 把两者放在同一个"模型计价"页，v1 分开。
5. **支付核对与创作者结算走工单。已决定（用户 2026-12-29）。** 支付差异、退款信号、交易号争抢、Apple Sandbox 非名单订单进 Business 新工单域「支付核对」，只读证据加人工结论，不提供自动退款或扣回。创作者日结由 worker 自动计算入电池包，补结与冲正走工单审批，做法同积分发放工单。

对话留痕方案第 9 节的法务事项（留存依据、保留期 3650 天、被拒回复能否保留）仍待用户和法务决定，不在本文重复。

## 8. 未核实

1. V4 聊天媒体（C7）的表外键指向 `conversations`，而设备模式下 `conversations` 禁止写入（`v2/apps/player-server/src/modules/db/device-only.sql`）。媒体生成在 V4 线上是否实际可用、用于哪个部署，未核实。
2. V4 网关（`v2/apps/gateway`）与 v1 工作区 `apps/gateway` 的版本差异未比对，I4 在批 0 处理。
3. C4 记忆整理、C5 状态栏的生成结果是否需要输出护栏检测：v1 现有摘要任务的检测范围未逐项核对。按 K6，凡展示给用户的生成内容都应检测；只进上下文不展示的内容待定。
4. 第 3 节表数来自 DDL 静态解析，未在运行库上核对；V4 在既有表上新增的列未逐列比对。
5. V4 外置展示图（I2）、对象存储中的历史对象规模未盘点，影响 J1 工作量。
6. V4 各租户的能力开关（例如 `app.capabilities.input_moderation`、`V4_CHAT_BILLING`、`V4_DAILY_BENEFITS`、`V4_TEST_COMMERCE`）的线上取值未核对，影响哪些规则必须在 v1 首批上线。
