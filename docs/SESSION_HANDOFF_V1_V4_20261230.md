# 本 Session 文档索引与未完成工作（2026-12-30）

本文是本次长 Session 的交接入口。后续继续工作时先读本文，再按文中链接进入各专项设计。本文只整理事实，不替代专项设计和验收记录。

## 1. 当前方向

用户已于 2026-12-29 明确：**只在 v1（`xyuno-remake`）基础上开发，不修改 `xyuno-v2`。**

- V4 只作为只读功能与界面基线。
- V4 有而 v1 没有的功能，迁入 v1。
- 新玩家端在 `xyuno-player-web/`，以 V4 `apps/player-web` 与 `packages/web-shared` 为基线，改接 v1 Client。
- Business Admin 使用自己的数据库，对接多个 Client；多个 Client 实例共用一个 Client 数据库。
- 审核、举报、提现、客服统一走 Business Admin 工单。
- 护栏使用 v1 的三次检测和缓冲后交付，不采用流式边生成边检测。
- 模型与执行用途由 Platform 下发；运营单价、权益、工单和后台管理由 Business Admin 管理。
- V4 自带后台不迁，后续逐步下线。

## 2. 文档入口

### 2.1 总入口与当前状态

| 文档 | 用途 | 使用方式 |
| --- | --- | --- |
| [V4 功能在 v1 实现的差距清单](V4_FEATURES_ON_V1_GAP_20261229.md) | 功能总表、落点、批次状态、用户决定 | **V4 功能迁入的主入口** |
| [玩家端接 v1 设计](PLAYER_WEB_ON_V1_DESIGN_20261229.md) | 玩家端复制范围、接口映射、批 1 实施与验收 | 玩家端工作的主设计 |
| [后端架构 TODO](BACKEND_ARCHITECTURE_TODO.md) | 本 Session 前半段的后端、分页、错误码与路由整改 | 后端整改主状态表 |
| 本文 | Session 交接、剩余任务、仓库状态 | 每次恢复工作先读 |

### 2.2 V4 功能迁入 v1 的批次设计

| 批次 | 文档 | 当前状态 |
| --- | --- | --- |
| 批 1 玩家端接 v1 | [PLAYER_WEB_ON_V1_DESIGN_20261229.md](PLAYER_WEB_ON_V1_DESIGN_20261229.md) | 已完成；遗留见第 5 节 |
| 批 2 钱包与计费 | [BATCH2_WALLET_BILLING_DESIGN_20261229.md](BATCH2_WALLET_BILLING_DESIGN_20261229.md) | 主体完成；Platform `purposes` 生产者等未完成 |
| 批 3 支付 | [BATCH3_PAYMENTS_DESIGN_20261229.md](BATCH3_PAYMENTS_DESIGN_20261229.md) | 微信、支付宝离线实现完成；Apple 转入批 7；真实商户联调未做 |
| 批 4 社交、通知、徽章、客服 | [BATCH4_SOCIAL_NOTIFY_DESIGN_20261230.md](BATCH4_SOCIAL_NOTIFY_DESIGN_20261230.md) | 主体完成；G4、B2 子项未完成 |
| 批 5 创作者 | [BATCH5_CREATOR_DESIGN_20261230.md](BATCH5_CREATOR_DESIGN_20261230.md) | 主体完成；电池包兑现、历史补算与视觉验收未做 |
| 批 6 对话增强 | [BATCH6_CHAT_ENHANCE_DESIGN_20261230.md](BATCH6_CHAT_ENHANCE_DESIGN_20261230.md) | 多项完成，仍有明确子项未完成 |
| 批 7 移动宿主、迁移与切换 | [BATCH7_MOBILE_MIGRATION_DESIGN_20261230.md](BATCH7_MOBILE_MIGRATION_DESIGN_20261230.md) | **正在实施，未完成** |

### 2.3 本 Session 的后端整改设计与验收

| 文档 | 内容 |
| --- | --- |
| [PG9 审计聚合设计](PG9_AUDIT_AGGREGATION_DESIGN_20261226.md) | 用户审计、内容留存、审计区间优化与基准；D1 已达到 |
| [PG13 增长集合分页](PG13_GROWING_COLLECTIONS_20261228.md) | 工单消息、会话候选、记忆、分享、画像、`/api/access`、证书与诊断分页 |
| [错误码统一设计](ERROR_CODE_UNIFICATION_20261229.md) | Q13 错误码规范、405/404/分页一致性和实施记录 |
| [前端请求客户端差异](FRONTEND_REQUEST_CLIENTS.md) | 四套请求客户端合并后的显式差异配置 |
| [高并发计划](HIGH_CONCURRENCY_PLAN_20261221.md) | 连接池、总连接预算与并发基线 |
| [容量整改计划](CAPACITY_REMEDIATION_PLAN_20261221.md) | 容量风险、任务与基准总表 |
| [容量部署说明](CAPACITY_REMEDIATION_DEPLOYMENT_20261222.md) | 迁移、部署顺序、索引锁与上线检查 |
| [服务间授权设计](SERVICE_COMMUNICATION_AUTHORIZATION_DESIGN.md) | 服务 API 目录、新增授权项与上线补勾要求 |
| `.kiro/specs/capacity-remediation/{requirements,design,tasks}.md` | capacity-remediation spec 的需求、设计与任务状态 |

### 2.4 历史调研，只作来源引用

以下文档的“修改 V4 接入 v1”方向已经作废。保留它们是为了追溯 V4 现状和代码来源：

- [V4 接入调研](V4_INTEGRATION_RESEARCH_20261221.md)
- [V4 请求链路摸查](V4_CHAT_REQUEST_CHAIN_SURVEY_20261223.md)
- [V4 对话留痕原始设计](V4_CHAT_AUDIT_TRAIL_DESIGN_20261223.md)

后续实现以第 2.1、2.2 节的 v1 文档为准。

## 3. 已完成工作概览

### 3.1 后端架构与性能整改

- capacity-remediation 两个阶段已完成。
- 5 个应用完成 bun 锁文件迁移，后续统一使用 bun。
- 后端架构 TODO 的 T1–T18 已完成；T16 的 operations-admin 路由也已全部收回 API 层。
- PG3–PG10、PG15、PG16 已按文档完成；PG1、PG2、PG11–PG14 已作出决定并实施。
- PG9 用户审计从原始约 18.8 秒降到目标规模估算 `serial` 0.68 秒、`prod` 0.3–0.4 秒。
- Q13 错误码已统一，管理端方法错误统一为 405 并带 `Allow`，未知路径与多余路径段统一为 404。
- service-admin `/api/access` 前端已接分页，不再依赖全量读取。
- service-admin 数据库检查搜索已下推后端。
- D1 主池按用户决定调整到 8，D2 已新建 `@xinyuzhou/service-rules`，D3 的高优先级和一致性问题已处理。

### 3.2 V4 功能迁入 v1

- 批 1：新玩家端已复制到 `xyuno-player-web/`，去掉设备会话、浏览器输入检测和 SK 直连，完成登录、浏览、作品、会话、社群、客服、举报、钱包等 v1 接入。
- 批 2：四类余额、限时批次、FREE 次数、每日权益、用途价格、回合原单、邀请奖励完成。
- 批 3：微信、支付宝离线适配、订单、发货、支付核对、商品发布、玩家端充电中心完成。
- 批 4：评论回复与点赞、逐条已读、徽章、系统通知与领奖、客服附件、找回密码完成。
- 批 5：创作者分成、日结、补结与冲正工单、创作者中心和作品分析完成。
- 批 6：角色卡导入、提示词用途绑定、客服小助手、Agent 状态栏、分块记忆、风控提示、运营提示词测试、图片生成主体完成。
- 批 7：设计完成；Apple 离线验签与订单/发货主体已提交到本地，后续步骤未完成。

## 4. 仓库现场，继续前必须保留

### 4.1 分支与远端

整理本文前的现场：

- 本地分支：`mark`
- 本地 HEAD：`c1a784af`
- GitHub `origin/mark`：`e6ab62f5`
- GitLab `gitlab/mark`：`e6ab62f5`
- 本地比两个远端多 3 个已提交 commit：
  1. `2138cbae`：批 7 设计
  2. `33e75faf`：Apple 离线验证（7-1）
  3. `c1a784af`：Apple 订单与发货主体（7-2）

这三个 commit 尚未推送。继续时先完成相关验证，再按顺序分别推到 GitHub 和 GitLab `mark`。

### 4.2 工作区有未提交改动，禁止清理或重置

当前工作区混有两类改动。**不要执行 `git reset --hard`、`git clean`、全局 stash 或覆盖写。**

批 7 Apple/iOS 的在途改动主要包括：

- `docs/SERVICE_COMMUNICATION_AUTHORIZATION_DESIGN.md`
- `xyuno-backend/packages/xinyuzhou-service-rules/src/service-apis.ts`
- `xyuno-backend/services/xinyuzhou-api/src/business/apple/*`
- `xyuno-backend/services/xinyuzhou-api/src/infrastructure/apple/server-api.ts`
- `xyuno-backend/services/xinyuzhou-api/src/data/repositories/apple.ts`
- `xyuno-backend/services/xinyuzhou-api/src/runtime/{apple,application,product-operations-admin}.ts`
- `xyuno-backend/services/xinyuzhou-api/src/api/product/{admin-operation-routes,operations-admin}.ts`
- Apple runtime/recovery 集成测试
- `xyuno-player-web/apps/player-ios/`
- `xyuno-player-web/tools/build-ios.mjs`

另一会话或其他任务的未提交改动包括：

- `scripts/lib/local-service-*`
- `scripts/watch-local-service.mjs`
- `scripts/tests/local-service-lifecycle.test.mjs`
- `xyuno-backend/services/service-admin-server/tests/*` 中的 control/postgres lifecycle 相关文件
- `xyuno-service-admin/tsconfig.tsbuildinfo`
- `.kiro/specs/capacity-remediation/tasks.meta.json`
- `generated_images/`

提交时必须使用具体路径，禁止 `git add .` 或 `git add -A`。

## 5. 未完成工作

### 5.1 最高优先级：收尾批 7 在途 Apple 改动

当前 7-3、7-4 已有未提交代码，先不要重做。

1. 审读并完成 Apple 恢复任务：
   - `AppleRecovery`
   - App Store Server API 可注入客户端
   - 唯一 worker 启停与关闭
   - 通知历史水位、退避、失败停止
2. 完成 Apple 商品映射管理入口：
   - `b2c.apple-offers` 授权目录
   - 管理读写入口与 revision
   - 运行手段或 Business Admin 页面
3. 补全并跑 Apple runtime/recovery 集成测试。
4. 完成 iOS 宿主复制与静态检查：
   - 当前 `xyuno-player-web/apps/player-ios/` 已存在未提交文件
   - `build-ios.mjs` 参数校验
   - StoreKit 网页桥接与服务端确认后 `finish`
   - Swift `typecheck` / `parse`，本机不做签名归档与真实 App Store 联调
5. Apple 完成后分功能提交，更新批 7 实施记录。

### 5.2 批 7 后续尚未开始

- 7-5 Android 宿主复制、v1 路由表、静态检查。当前机器无 JDK/Android SDK，不能声明 Android 构建完成。
- 7-6 V4 → v1 迁移工具：product v35、`plan/run/verify/rollback`、合成 V4 库、断点续跑、核对报告。
- 7-7 `.xybackup` 导入、备份密钥迁移、`drain-check`。
- 7-8 双 Client 共库验证：会话吊销、跨实例任务取消、唯一 worker、连接预算。
- 7-9 切换运行手册。
- 7-10 批 7 实施记录、验收表和差距清单状态回写。

### 5.3 批 6 明确未完成的子项

详见 [批 6 设计 13.9.2](BATCH6_CHAT_ENHANCE_DESIGN_20261230.md)。主要是：

- C7 视频生成与视频送审证据展示。
- C7 图片/视频计费、创作者归属、内容溯源登记。
- C7 玩家端入口和真实供应商适配器。
- Platform `purposes` 的生产者与 Service Admin 配置页。Client 已能消费，但生产端未完成。
- C4 手动重建、会话级周期、压力提前整理、玩家端记忆页。
- C5 状态栏修复接口与截断续写。
- C10 `role`、`lingxin_lite` 模板进入推理。
- R1 的故事线选择、`stageEnabled`、XML 面板、字体素材和卡片导入显示兼容。
- 长文本内容安全检查仍有 2000 字单次上限，是否改分段检测尚未决定。

### 5.4 批 2–5 的遗留

- 批 2：Platform `purposes` 生产者仍未完成；用途价格页仍是文本行编辑，未做结构化编辑。
- 批 3：微信 JSAPI、支付宝手机网站与当面付、真实商户联调未做；服务端 UA 判断未做。
- 批 4：MP4 客服附件、专用 WebP/七天预览、未登录反馈收件箱未做；注销后原邮箱重注册、账号调试模式、`registration_invite_exclusions` 未做。
- 批 5：电池包领取、兑换、提现规则未定；升级前历史消费不补算；读者注销后的来源 ID 保留策略待法务决定。

### 5.5 页面截图与 HTML，用户已明确要求

在功能实现完成后，必须执行一次完整视觉交付：

1. 枚举三个前端的所有可达页面：
   - `xyuno-player-web`
   - `xyuno-business-admin`
   - `xyuno-service-admin`
2. 每个页面至少截一张桌面图。新增或修改过的管理页再补：
   - 浅色
   - 深色或 charcoal
   - 窄屏
3. 玩家端补桌面与移动窄屏截图。
4. 对需要身份、数据或工单状态的页面，用隔离库和确定性 fixture 造数据，不使用生产数据。
5. 生成一个独立 HTML 图册，建议位置：
   - `docs/records/v1-pages-20261230/index.html`
   - 图片放 `docs/records/v1-pages-20261230/images/`
6. HTML 至少包含：应用筛选、页面名称、路由、身份、主题、视口、截图、验收备注、失败或未开放状态。
7. 截图图册完成后再做一次人工检查：中文、布局、Dialog 双列规则、关闭保护、加载/禁用/空状态、键盘操作。

此项目前**尚未开始**。`generated_images/` 不是该交付的目标目录，也不要直接提交其中的既有文件。

## 6. 仍需用户、法务或运维决定的事项

### 6.1 批 7 切换参数

- 私聊是否必须迁。
- V4 只读保留多少天。
- 切换窗口最多能停多少分钟。

迁移配置允许这三项为 `null`，但 `run` 必须拒绝未决定的值。

### 6.2 产品与合规

- 已发布作品、作者页和发现页是否按租户隔离。v1 与 V4 当前都没有租户条件。
- 导入的历史私聊是否需要重新做内容安全检查。
- 对话留痕的法律依据、保留期（原方案为 3650 天）、被拒回复能否保存。
- 电池包如何兑换为电量或现金，以及审批规则。
- 未登录反馈如何建立租户归属。
- 注销后原邮箱重注册是否允许，以及如何防止邀请奖励重复领取。

### 6.3 支付、移动端与运维

- Apple/App Store Connect 商品、真实审核账号、TestFlight、签名与真实联调。
- 微信、支付宝真实商户联调和回调域名。
- Android 站内更新接口、APK 发布通道与签名策略。
- 在有 JDK/Android SDK 的机器上删除旧 ChatStore 并完成 Android 构建和装机测试。
- 生产 PostgreSQL 的 `max_connections`，以及多 Client 实例总连接预算。
- 各批新增服务间 API 的授权补勾。以 [服务间授权设计](SERVICE_COMMUNICATION_AUTHORIZATION_DESIGN.md) 为准。

## 7. 当前测试基线

批 6 完成时的最后完整基线：

| 套件 | 结果 |
| --- | --- |
| xinyuzhou-api `bun run test` | 133 通过 |
| xinyuzhou-api `test:all` | 745 项，失败 6 项，与既有基线同名 |
| xinyuzhou-api `test:migration` | 714 项，失败 6 项，与既有基线同名 |
| xinyuzhou-api `test:endpoints` | 65 项，失败 2 项，与既有基线同名 |
| contracts | 158 通过 |
| service-rules | 6 通过 |
| Business Admin | 173 个文件、1188 项通过，build 通过 |
| Player Web | typecheck、build 通过；单元 65、集成 167、E2E 27 通过 |

批 7 的 `33e75faf`、`c1a784af` 只代表 Apple 7-1、7-2 已提交，**尚未完成批 7 全量回归**。继续时先跑相关测试，再在批 7 全部完成后跑完整基线。

长期已知基线失败名称：

- `500 simultaneous business reads`
- `business verification history`
- `customer ordering`
- `pilot tenant`
- `procurement account`
- `review facets`
- endpoint：`HTTP core`、`authentication HTTP`

出现其他失败不得直接称为基线，必须单独重跑并定位。

## 8. 建议恢复顺序

1. 保留现场，完成批 7 的 Apple recovery、Apple 商品映射与 iOS 在途改动。
2. 跑 Apple 相关测试，分功能提交；推送本地积压 commit 到两个远端 `mark`。
3. 完成 Android 宿主静态迁移。
4. 完成 J1/J2/J3 迁移工具与 K8 双实例验证。
5. 补齐批 6 明确未完成的产品子项，优先 Platform `purposes`、图片入口与计费、视频送审链路。
6. 处理批 2–5 遗留中已获决定且不依赖真实凭据的项。
7. 跑三个前端和后端全量回归。
8. 生成每个页面的截图和 HTML 图册。
9. 回写差距清单、批次设计、本文与部署手册，确认两端远程 `mark` 和本地 HEAD 一致。
