# V4 client 节点接入 v1 调研（2026-12-21）

> **方向变更（2026-12-29）：本文的接入方案已不采用。** 用户决定"我们只在 v1 的基础上做"：不改 `xyuno-v2`，不做 V4 节点接入 v1；V4 有而 v1 没有的功能在 v1 上实现，最终由 v1 取代 V4，运营与所有后台管理由 Business Admin 承担。现行的差距清单与计划见 [V4 功能在 v1 实现的差距清单与计划](V4_FEATURES_ON_V1_GAP_20261229.md)。
>
> - 第一节结论 1 的**方案甲、乙都不再采用**，第四节的对比只作历史记录。
> - 第四节五个问题的决定在 v1 内的含义见第四节末尾的补充说明，其中多数就是 v1 现状。
> - 第五节 v1 侧已完成的性能整改（P1、P2、P4、P5、P7）仍然有效；P6 已按缓冲交付决定；P8（V4 单节点）不再适用，改为评估 v1 Client 多实例；P9（SN 与经销商额度）仍适用，因为 v1 同样经网关使用 SN。
> - **第六节"接入工作清单"作废**，其中需要在 V4 仓库内修改代码的各项都不再做。
> - 第二、三节对 V4 与 v1 差异的调研、结论 2 的同源表分析仍可作为参考；V4 独有表已在新文档第 3 节重算（`mark` 52 张、`origin/main` 50 张，并集 53 张）。

范围：`/Users/markqin/xb-project/xyuno-v2`（芯宇宙 V4，只读，未修改未运行）接入 v1（`xyuno-remake`）需要做什么，以及接入链路上的性能差距。v1 路径相对 `xyuno-backend/services/xinyuzhou-api/`，V4 路径相对 `xyuno-v2/`。

## 一、结论

1. **v1 的全部设计都以"Client = xinyuzhou-api 的 client 角色"为前提**，文档里没有任何一处提到 V4（`docs/` 与 `xyuno-backend/docs/` 中检索 `xyuno-v2`、`芯宇宙 V4`、`V4 节点` 均无结果）。V4 接入不是"配置一下地址"，而是一次架构选择：
   - **方案甲：V4 替代 xinyuzhou-api 的 Client 角色。** V4 补齐 v1 Client 侧的所有协议、迁移和后台任务。
   - **方案乙：V4 节点作为 xinyuzhou-api Client 的上游。** 用户流量仍在 V4，V4 只把需要 v1 管的事情转给 xinyuzhou-api Client。
   - 两者的代价差异见第四节。**这是接入前必须先定的决策。**
2. **V4 和 v1 Client 同源。** v1 Client 的 81 张表中，80 张在 V4 中同名存在（只有 `browser_sessions` 不在）；V4 另有 52 张 v1 没有的表（支付宝、微信、创作者收益、聊天媒体、徽章、备份等）。两者是从同一套原版 webapp2 分别演进来的，业务模型大体一致，这降低了方案甲的难度。
3. **V4 目前没有任何一条通往 v1 的链路。** V4 所有上游地址被强制限定为本机回环（`packages/server-runtime/http.mjs:61-73, 240-257`）。v1 Client 侧负责与 Business 通信的 16 个迁移、约 1,200 行运行代码，在 V4 中都不存在。
4. **v1 的多节点前提与 V4 不一致。** v1 已确认"多个 Client server 共享同一个 Client 数据库、全库唯一 worker"（`docs/CLIENT_SHARED_DATABASE_DESIGN.md`，2026-11-25）；Business 只配置一个 Client 对端（`src/runtime/business-admin.ts` 的 `peer`）。V4 是"每个节点一个独立数据库"。如果采用方案甲，要么 V4 多节点共用一个库，要么 Business 改为支持多个 Client 来源（旧的多来源方案已被替代，需要重新启用）。
5. **接入会改变 V4 的用户体验。** v1 的护栏是"生成前 2 次检测、生成完再检测输出、通过后才交付"（`src/runtime/inference-moderation.ts:198-226`），也就是不能边生成边显示。V4 现在是浏览器端检测输入、流式显示输出。按 v1 规则接入，首字延迟会变成"整段生成时间 + 3 次检测"。这需要产品决定。

## 二、v1 期望 Client 做的事（按通信方向）

### 2.1 Client → Business

| 协议 | v1 Client 实现 | 触发 | V4 现状 |
| --- | --- | --- | --- |
| 实时护栏 `POST /internal/v1/inference-moderation`（及 `/blocked`、`/unavailable`） | `src/runtime/inference-moderation.ts`、`moderation-unavailable.ts`、迁移 `0016-moderation-unavailable-outbox` | 每轮对话 3 次，同步 | 无。V4 用浏览器直连阿里云 Green 检测输入（`apps/player-web/src/services/input-moderation.ts`），结果报给节点自己 |
| 案卷事件 `POST /internal/v1/case-events` | 迁移 `0003-case-archive`（5 个业务表触发器 + outbox）、`0004-workflow-actions`、`0008-support-reviews`、`0012-case-outbox-lease`、`0013-generation-audio`、`0014-case-exposure-receipts`；`src/data/case-delivery/*`、`src/business/case-delivery/service.ts`、`src/runtime/case-delivery.ts` | 作品送审、创作者申请、举报、活动参与、提现、客服、生成送审的提交和状态变化；提交请求同步等待 Business 确认 | 无。V4 的审核、举报、提现在节点内完成（`apps/admin-server/src/modules/product/*`） |
| 生成审核结果 `generation-reviews/case-results`、`result-notifications` | `src/infrastructure/case-delivery/generation-results.ts`、`generation-notifications.ts` | 生成内容交付前查询、后台拉取通知 | 无 |
| 数据接入 `ingest/entities|metrics|checkpoints|settings` | 迁移 `0006-client-reporting-email`、`0008-client-reporting`；`src/data/ingest/client-reporting.ts`、`src/runtime/client-reporting.ts`（每 2 秒一次） | 后台批量 | 无 |
| 词库快照 `taxonomy/snapshot` | `src/business/taxonomy` 相关 | 启动和定期 | 无 |
| 模型分发 `/internal/v1/model-distribution/*`（对 Platform） | `src/infrastructure/http/model-sync.ts`、`MODEL_SYNC_*` | 每 5 秒轮询 | 无。V4 模型配置在节点内（`model_cards`、`AGENT_ROUTES_JSON`） |

### 2.2 Business → Client

| 协议 | v1 实现 | V4 现状 |
| --- | --- | --- |
| 运营命令转发 `/internal/v1/business-admin/*` | Business `forwardAdmin`（`src/api/review-http.ts:111-165`）：Bearer 服务令牌 + `X-Review-Actor` 受托管理员 + `Idempotency-Key`，5 秒超时；Client `adminListener`（同文件 167 行起）按受托身份执行 | V4 的 `admin-server` 有同名业务族（`/accounts`、`/publications`、`/reviews`、`/creators`、`/reports`、`/tickets`、`/earnings`、`/catalog`、`/cdk`、`/registration-invites`、`/dashboard` 等），但它直接面向浏览器，用管理平台 `/api/bootstrap` 鉴权（`packages/business-core/product/admin-auth.mjs`），没有服务对服务入口 |
| 作品审核决定 `/internal/v1/publication-reviews/:id/decision` | Client 原事务执行 | V4 节点内自审（含 `auto-review.mjs` 一键文本检测） |
| 用户数据同步 | Business `UserSync` 每 5 秒领 20 个账号、3 路并发，经转发分页读取每个用户的完整数据（`src/business/ingest/user-sync.ts:67-87`、`src/api/ingest/user-data-reader.ts`）；`AccountDiscovery` 分页发现账号 | 无服务入口 |
| 案卷补读 `/internal/v1/case-display` | Client 按授权返回 | 无 |

### 2.3 安全与连接

- v1 跨机通信设计为"本机出站节点 → mTLS → Business 节点"（`docs/ADMIN_CLIENT_TRANSPORT_SECURITY_DESIGN.md`、`SERVICE_COMMUNICATION_*`），节点证书、来源头 `X-Xyuno-Peer-Source`、服务令牌三层身份；service-admin 已有"服务连接"管理页。
- V4 无对应组件；且所有上游被强制回环，需要改为"回环到本机通信节点"或放开为受控 HTTPS。

## 三、两份代码的差异要点

| 方面 | v1 Client | V4 节点 |
| --- | --- | --- |
| 进程 | client（HTTP）+ 全库唯一 worker | player-web、player-server、admin-server、chat-server、C++ 网关，各单进程 |
| 数据库 | 多个 client 共享一个库，每个 `Database` 4 连接 | 每节点独立库；主池 8、设备长任务池 16（`packages/server-runtime/db/database.mjs:26-46`） |
| 对话 | 服务端持久消息，WS + 任务 | 聊天记录在浏览器，服务端按"设备请求"处理（`apps/chat-server/src/modules/device/*`） |
| 审核 | 交 Business 工单，Client 执行决定 | 节点内自审 |
| 护栏 | 服务端经 Business，三次检测，缓冲后交付 | 浏览器端输入检测，流式输出 |
| 模型配置 | Platform 发布、节点拉取、租期 | 节点本地配置 |
| 运营后台 | Business 前端 + Business 后端 | 节点自带 admin-web/admin-server |
| 支付 | 沙箱 | 支付宝、微信 Native/JSAPI 已实现 |

## 四、两种接入方案对比

| | 方案甲：V4 替代 v1 Client | 方案乙：V4 作为 v1 Client 的上游 |
| --- | --- | --- |
| 做法 | 在 V4 中实现第二节全部 Client 侧协议：16 个迁移、案卷触发器与 outbox、护栏调用、生成审核、数据接入、模型分发、服务入口（受托管理员）、mTLS 出站 | V4 用户和数据仍在 V4；只有"要 v1 管的事"转给 xinyuzhou-api Client，或 V4 直接调用 Business 的少数接口（护栏、案卷） |
| 优点 | 一套用户侧系统；v1 Business 设计可直接用 | V4 改动小 |
| 缺点 | V4 改动大；V4 节内自审、自带运营后台要和 Business 工单分工；多节点要么共库、要么 Business 支持多来源 | 两套用户库，账号、作品、钱包归属不清；v1 Client 的审核执行、用户数据同步都读不到 V4 数据 |
| 判断 | **推荐方向**，因为两边表结构同源，协议可以按 v1 Client 的实现逐个移植 | 只适合只接护栏一项的短期过渡 |

无论哪种方案，以下问题都要先定：

1. V4 多节点用共享库，还是 Business 支持多来源（每节点一个来源）。
2. 审核由 Business 工单做，还是保留 V4 节点自审；V4 的 `auto-review`、支付、创作者收益是否纳入 v1 管理。
3. 护栏交付方式：按 v1 缓冲后交付，还是允许流式（需要新设计"边生成边检测"）。
4. V4 自带的运营后台（admin-web）保留还是下线。
5. 模型配置是否改为 Platform 下发。

用户 2026-12-29 决定：
- 问题 3：按 v1 缓冲后交付（选项 A），不做流式边生成边检测。
- 问题 4：V4 自带运营后台以后逐步下线，运营后台与所有后台管理统一由 Business Admin 承担；本阶段不处理。
- 问题 5：模型配置改为 Platform 下发。
- 问题 1：Business Admin 用自己的库，对接多个 Client；多个 Client（含 V4 节点）共用一个 Client 库。与 `docs/CLIENT_SHARED_DATABASE_DESIGN.md` 一致：多个 Client 实例经入口分流、读写同一个 Client 库，Business 看到的是同一份 Client 数据，不需要按节点区分数据来源；V4 节点不再各自独立建库。
- 问题 2：按问题 4 的决定，V4 的审核、举报、提现、客服改为送 Business Admin 工单，不保留节点自审；V4 独有的支付与创作者收益是否纳入 Business Admin 另行决定。

**方向变更后（2026-12-29）这五个决定在 v1 内的含义：**

| 问题 | 在 v1 内的含义 |
| --- | --- |
| 1 共库 | 就是 v1 现状：多个 v1 Client 实例共用一个 Client 库，Business Admin 用自己的库（[共享库方案](CLIENT_SHARED_DATABASE_DESIGN.md)）。不再有"V4 节点"这一类 Client。多实例上线前仍需按 `xyuno-backend/AGENTS.md` 验证跨进程会话吊销、任务取消、唯一 worker 和连接预算 |
| 2 工单 | 就是 v1 现状：审核、举报、提现、客服走 Business 工单。V4 的支付与创作者收益要在 v1 实现，其中支付核对、创作者补结与冲正是否走工单，见新文档第 7 节决定 5 |
| 3 护栏 | 就是 v1 现状：Client 服务端三次检测，缓冲后交付（`src/runtime/inference-moderation.ts:198-228`）。V4 的浏览器端检测不迁 |
| 4 运营后台 | V4 admin-web/admin-server 随 V4 整体下线，不再需要"逐步分工"；V4 有、Business Admin 没有的运营功能列在新文档 4.8 节 |
| 5 模型配置 | 就是 v1 现状：Platform 下发、Client 拉取。V4 "模型计价"页里的执行模型与运营单价在 v1 要分开归属，见新文档决定 4 |

## 五、接入链路上的性能差距

按方案甲（V4 会移植 v1 Client 的实现）评估。**v1 侧可以在本阶段补齐的已并入 `capacity-remediation` spec**；V4 侧的只记录，接入时处理。2026-12-22 状态：P1、P2、P4、P5、P7 的 v1 侧已完成；P3 已验证保持；P6、P8、P9 不在 v1 侧，保持原状。2026-12-23 第二阶段补充：P1 的 client 护栏地址配置改为两个及以上 `INFERENCE_MODERATION_ORIGINS` 必须开 `INFERENCE_MODERATION_CONNECT_RETRY=1`，否则启动报错（`63887caa`）；Bun 运行时下连接失败重试不生效已修复（`27e0ef45`），V4 移植 client 时沿用这两处。其余各项状态不变。

| # | 链路 | 问题 | 量化 | 归属 |
| --- | --- | --- | --- | --- |
| P1 | 护栏检测 | 与管理端共用连接池，查审计会让对话失败 | 见 `docs/CAPACITY_RISK_ANALYSIS_20261221.md` | v1，spec 需求 4。**✅ 已完成**：护栏独立连接池（`b4e07ad3`）；4 个重读者同进程时 12 个配置失败 0，11 个生成前检测 p95 307–330 ms，1 个 487 ms；可选的 `moderation` 角色已实现，默认不部署 |
| P2 | 案卷事件后台补投 | Client 后台每 2 秒只领 8 条、逐条串行发送（`src/data/case-delivery/repository.ts:42-52`、`src/business/case-delivery/service.ts:24-29`），即最多 **4 条/秒** | Business 中断 5 分钟后，若期间每秒 2 条提交，积压 600 条需约 2.5 分钟追平；生成送审量大时更久 | v1 Client 代码（V4 移植时沿用），spec 需求 9：每批 32 条、按案卷分组 4 路并发、满批连续领取，预计约 150 条/秒。**✅ 已完成**（`4f8364d1`）：实测 32/4 约 155 条/秒，600 条积压 3.8–4.4 s 追平 |
| P3 | 案卷提交同步等待 | 每次送审在请求内等待 Business 确认（`src/runtime/case-delivery.ts:37-45`），Business 慢则用户提交慢 | C12 实测提交 200 QPS、P95 4–7 ms（本机） | 已验证，保持 |
| P4 | 数据接入接收 | Business 对每条指标、每条用户摘要单独执行语句或事务（`src/business/ingest/ingest-metrics.ts:13-18`、`src/data/ingest/user-summaries.ts:63-`），500 条一批即 500 次往返，占用 Admin_Pool | 估计每批 0.5–1 秒 | v1，spec 需求 10：指标改为一条多行写入（键重复或失败时退回逐条）；账号摘要保留逐条事务和账号锁，只做基准测量。**✅ 已完成**（`4e4a463e`）：500 条一批 1 条语句，p50 9–10 ms |
| P5 | 用户数据同步 | Business 每 5 秒最多同步 20 个账号、3 路并发、每人分页读完整数据；只支持一个对端 | 约 4 人/秒，单节点 30,000 DAU 每日刷新够用；多节点不支持 | spec 需求 11：批量、并发、间隔可配置，加 45 秒截止；多对端属接入工作。**✅ 已完成**（`c96177b2`、`3c6bd29e`），默认值不变；多对端仍未做 |
| P6 | 护栏首字延迟 | 缓冲后交付，首字 = 整段生成 + 3 次检测 | 每次检测约 150 ms（阿里云）+ 业务端 4–30 ms | 产品决策，见第四节问题 3 |
| P7 | 护栏写入放大 | 每次检测写 4 张表约 3.6 KB，触发指标汇总、迟到关联；spec 新增的看板入队触发器再多一次插入 | 每轮约 11 KB | 已在 spec 需求 7 清理中处理；新触发器的写入成本在需求 1 验证。**✅ 已完成**：清理任务和 0040、0041 已实现（`a848e7e0`、`c6b24ddd`、`4cfa7b9d`），1,000 万行每批 0.33–0.47 s，清理期间护栏 p95 ≤ 335 ms；投影后的写入没有拖慢护栏（无读者基线 p95 310 ms） |
| P8 | V4 单节点 | 每 chat 进程同时 15 路生成（同模型 8 路）、任务 WS 256 条、生成期间占用设备连接；历史压测 2 核机器 250 活跃用户出现 Nginx 文件描述符耗尽 | 见 `docs/CAPACITY_RISK_ANALYSIS_20261221.md` 风险四 | V4，接入时压测 |
| P9 | SN 与经销商额度 | 每个 SN 同时 1 路；设计目标需 ≥ 280 个 SN | 现有记录 30 个 | 商务 |

**P2、P4 实测**（`docs/CAPACITY_REMEDIATION_PLAN_20261221.md` 4.8，本机回环，机器同时有其他任务，负载平均 5–10）：

- P2：Business 单条处理前加 20 ms 延迟、一个节点积压 600 条时，批次 32、4 路并发 3.9 秒追平（155 条/秒），与预计的约 150 条/秒、约 4 秒一致；旧行为（每 2 秒 8 条）完整跑完用了 148 秒（4.05 条/秒）。三个节点各积压 600 条（共 1,800 条）时，4 路并发 3.8–4.4 秒追平；8 路并发约 2 秒。三个节点 8 路并发时 Business 同时有 24 个 `receive`，Admin_Pool 为 4 时取连接等待 p95 6.9 ms、最大 93 ms，没有失败。
- P4：500 条指标一批，语句数和事务数从 500 降到 1（重复批次 1,000 降到 2），p50 从 58–171 ms 降到 9–10 ms。本机没有网络往返，所以逐条路径比估计的 0.5–1 秒快；按 PG 往返 0.5–1 ms 推算，逐条路径是 0.3–1.2 秒，合并路径仍是 1–2 次往返。账号摘要和统计保持逐条事务：500 条一批 500 个事务、2,000–2,500 条语句，p50 约 190–246 ms。
- V4 移植 Client 时沿用同一套补投配置和接收实现；这些数字是 v1 代码在本机的结果，V4 节点的实际延迟和并发要在接入时重测。

## 六、接入工作清单（建议另立 spec）

> **已作废（2026-12-29）。** 方向变更后不做 V4 接入，本节清单不再执行，"在 V4 仓库内修改代码"的各项都取消。v1 上的实施批次见 [差距清单](V4_FEATURES_ON_V1_GAP_20261229.md)第 6 节。以下保留原文作历史记录。

状态：未开始（2026-12-23 `capacity-remediation` 第二阶段完成时仍未开始）。`capacity-remediation` 只处理了第五节 v1 侧的性能差距，本节仍作为后续接入 spec 的输入。

按方案甲，建议的批次：

1. **决策**：第四节五个问题。
2. **连接**：V4 出站通信节点、mTLS 证书、服务连接登记、放开回环限制的受控配置。
3. **护栏**：V4 chat-server 在设备对话路径上调用 Business 护栏，含不可用回执 outbox；按第四节问题 3 的结论处理流式。
4. **案卷**：移植 `case_archive_*` 迁移、触发器、outbox、补投任务；把 V4 的送审、举报、提现、客服接到 Business 工单；决定执行入口（受托管理员）。
5. **生成审核**：生成交付前查询结果、通知拉取。
6. **数据接入与用户同步**：移植 client-reporting；V4 提供用户数据读取入口；Business 支持多来源（若不共库）。
7. **模型分发**：V4 改为接收 Platform 下发。
8. **运营后台分工**：V4 admin-server 的哪些接口保留、哪些改由 Business 转发。
9. **验收**：双节点、Business 中断、凭据撤销、重复与乱序、跨租户。

这一部分需要在 V4 仓库内修改代码，开始前需要你确认。
