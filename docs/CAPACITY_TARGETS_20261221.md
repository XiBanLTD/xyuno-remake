# 容量目标估算（2026-12-21，按 V4 client 节点修订）

> **方向变更（2026-12-29）：** 不做 V4 节点接入，最终由 v1 取代 V4（[差距清单](V4_FEATURES_ON_V1_GAP_20261229.md)）。第零节"V4 节点自己承担全部用户流量"不再成立：心跳、WS、发现页、对话、钱包都回到 v1 Client 角色，按多个 Client 实例共用一个 Client 库、唯一 worker 部署。第一版估算（用户流量算在 v1 client 角色上）的口径重新适用；每轮 3 次护栏检测等 v1 侧数字不变。第三节第 4 条"用户侧容量由 V4 节点负责"改为由 v1 Client 多实例承担，需要按该部署重估。

目前唯一明确的数字是产品口径里的"峰值承载 30,000 DAU 封顶"（`~/Downloads/数据后台开发需求_20261217/芯宇宙_数据看板口径_开发说明_20261214.md:4`，看板第 20 项按 80% 黄、90% 红告警）。其余数字都是推算，每一项都标出依据。v1 路径相对 `xyuno-backend/services/xinyuzhou-api/`，V4 路径相对 `/Users/markqin/xb-project/xyuno-v2/`。

## 零、架构更正（2026-12-21）

第一版估算把心跳、对话 WS、发现页等用户流量都算在 v1 的 client 角色上。用户指出，v1 将来接入的 client 节点是 **V4（`xyuno-v2`）**，所以分工要重新划分：

- **V4 节点自己承担全部用户流量。**
  - 浏览器同源访问节点的 `player-web`（端口 18084），再转到节点内的 `player-server`、`chat-server`、`admin-server` 和 C++ 网关。
  - 心跳、WS、发现页、对话、钱包都在节点内完成，见 V4 的 `docs/architecture/runtime.md` 和 `packages/server-runtime/http.mjs:61-73, 240-257`。所有上游地址都强制要求是回环地址。
  - 每个节点有自己的 PostgreSQL：连接池默认 8 个，长任务池 16 个（`packages/server-runtime/db/database.mjs:26-44`）。PM2 为每个角色起一个进程（`deploy/pm2/ecosystem.config.cjs`）。
- **v1 业务侧只接收节点发上来的内部协议**（`xyuno-backend/packages/xinyuzhou-service-rules/src/service-apis.ts` 中 `client-to-business` 一组）：
  - **每轮对话的实时护栏检测**：`POST /internal/v1/inference-moderation`。
  - 案卷事件（作品送审、生成送审）。
  - 生成审核结果的查询和通知。
  - 用户摘要和统计上报：批量发送，水位每 60 秒一次。
  - 同步设置：每 60 秒一次。
  - 作品词库。
- **V4 现在还没有任何调用 v1 的代码**。我搜过 case-events、ingest、inference-moderation、mTLS 等关键词，都没有找到。所以下面 v1 侧的流量，是按 v1 已定义的协议推算的，等接入实现后需要复核。

## 一、推算过程

| 量 | 取值 | 依据 |
| --- | --- | --- |
| 峰值 DAU | 30,000（所有节点合计） | 产品口径，可信 |
| 人均每日在线时长 | 40 分钟 | **假设**，陪伴类产品常见 30–60 分钟 |
| 晚高峰一小时占全天的比例 | 12% | **假设** |
| 峰值同时在线（PCU） | 30,000 × 40 × 12% ÷ 60 ≈ 2,400；再乘 1.5 的尖峰系数约 3,600；**设计目标 5,000** | 推算 |
| 对话轮次 | 假设高峰时 30% 的在线用户在聊，平均 45 秒发一句：≈ 33 轮/秒。**取 35 轮/秒，尖峰 70 轮/秒** | 现行口径"人均每月 17.2 轮"（看板说明第 48 行）推出来只有约 6 轮/秒，这里按较高值设计 |
| 每日对话轮次 | 按现行口径约 17 万；按设计值约 105 万（35 × 3,600 ÷ 12%） | 推算 |
| **每轮发给 v1 的护栏检测** | **3 次**：当前用户输入 1 次，上下文 1 次，生成后的输出 1 次 | v1 client 端的现有实现（`src/runtime/inference-moderation.ts:198-226`）。V4 接入时如果沿用这个协议，次数相同 |
| v1 护栏检测速率 | 35 × 3 ≈ **105 次/秒，尖峰 210 次/秒** | 推算 |
| 每次检测写入的行数 | `security_audit_records`、`moderation_metric_facts`、`moderation_requests` 各 1 行；每轮另写 1 行 `moderation_request_bindings` | 本地实测：150 轮写入 450 / 450 / 451 / 150 行 |
| 审计记录每日增量 | 每天 **50 万–320 万行**（每日轮次 × 3） | 推算 |
| 作品送审、举报等案卷事件 | 远低于对话，按 **≤ 10 次/秒**设计 | **假设** |
| 用户摘要和统计上报 | 每个节点批量发送，水位和设置各每 60 秒一次 | 设计文档 `docs/CLIENT_INGEST_API_DESIGN.md:27-31` |
| 运营管理 | 50 人同时在线，约 25 次操作/秒 | 沿用原口径 |

## 二、v1 业务侧：目标与本地实测对照

都是本机单进程测试，Node 和 PG 在同一台机器，只能说明代码和 SQL 本身的上限。

| 链路 | 设计目标 | 本地实测 | 判断 |
| --- | --- | --- | --- |
| 护栏检测（`tests/bench-guardrail.local.ts`，使用真实的 `ModerationService` 和存储，只把检测接口换成固定 150 ms） | 105 次/秒，尖峰 210 次/秒 | 4 个连接：**480 次/秒**（160 轮/秒）时连接等待 p95 0.3 ms。开始生成前，在两次检测的 300 ms 之外只多出 4–32 ms | 本地约 4.5 倍余量。上限取决于阿里云检测的配额（`moderation_provider_quotas` 里的每秒请求数和并发数）和策略里的 `requests_per_minute` |
| 运营管理（`tests/bench-admin-mix.local.ts`） | 50 人 | 8 个连接、30 人时 p95 98–168 ms | 够用，前提是 `BUSINESS_ADMIN_DB_POOL_MAX=8` |
| 生成送审提交和查询（既有记录 `docs/records/moderation-capacity-20261217`） | ≤ 10 次/秒 | 提交 200 QPS，单条查询 1,000 QPS | 够用 |
| 冻结作品送审和管理端共用连接 | — | 8 个连接时两边都还可以 | 见 `docs/HIGH_CONCURRENCY_PLAN_20261221.md` 第五节 |

## 三、新发现的风险（修订后）

1. **business-admin 在每一轮对话的关键路径上，而且只有一个进程。**
   - 现在：生成前的护栏检测是同步调用。v1 不可用时，这一轮按"检测未确认"处理，按现有逻辑会被拒绝。
   - 风险：business-admin 一重启或发生故障，所有节点的对话都会受影响。
   - 建议：上线前评审 business-admin 的可用性要求。可选方向：护栏服务单独部署，或者提供多实例部署，这需要 D01–D10 里的会话和任务归属设计。这是架构决策。
2. **审计数据量会比现在测过的规模大两个数量级。**
   - 规模：每天 50 万–320 万条审计记录，30 天就是 1,500 万–9,500 万条。
   - 已经不会出问题的部分：审计看板的汇总数据来自 `moderation_metric_facts` 聚合，按时间建了索引。
   - 会出问题的部分：**审计看板明细（`dashboardRecords`）每翻一页都要把整个周期的记录读进 JS 再过滤。** 20 万条时要 1.1 秒，按线性推算，1,500 万条约 80 秒，9,500 万条约 8 分钟。审计列表每页的 `count(*)`、用户聚合也会随之变慢。
   - 建议：上线前改造审计明细，把过滤条件放进 SQL，或者基于已有的投影缓存做分页。这在 v1 侧可以直接做。
3. **审计相关的四张表需要容量规划。**
   - 涉及：`security_audit_records`、`moderation_metric_facts`、`moderation_requests`、`moderation_request_bindings`，每轮都会写入。
   - 需要确定：保留期、按月分区或归档、各表索引的写入成本。
   - 建议：这四张表的保留策略要由产品或合规给出。
4. **用户侧容量现在由 V4 节点自己负责。**
   - 节点数量（每个经销商或租户几个）还没有任何文档说明。
   - 单个节点的上限需要在 V4 仓库里压测，我没有修改也没有运行 V4。
   - 原估算里心跳 170 次/秒、其他接口 500 次/秒、对话长连接 10,000 条，是**所有节点加起来**的量，要按节点数分摊。

## 四、上线后用真实数据校准

对话量在 V4 节点上，DAU 和在线人数也由节点统计。到时需要按实际的数据位置，改写下面的查询。v1 侧可以直接统计护栏检测和审计的速率：

```sql
-- v1 business_archive：每小时护栏检测量（≈ 对话轮次 × 3）与峰值每秒速率
SELECT date_trunc('hour', request_time AT TIME ZONE 'Asia/Shanghai') AS hour,
       count(*) AS checks, round(count(*) / 3600.0, 2) AS per_second
FROM business_archive.security_audit_records
WHERE raw->>'source' = 'realtime_guardrail' AND request_time >= now() - interval '7 days'
GROUP BY 1 ORDER BY checks DESC LIMIT 24;

-- 审计记录每日增量
SELECT (request_time AT TIME ZONE 'Asia/Shanghai')::date AS day, count(*) AS rows
FROM business_archive.security_audit_records
WHERE request_time >= now() - interval '14 days' GROUP BY 1 ORDER BY 1;
```

用 7–14 天的数据替换第一节的"假设"。每小时护栏检测量除以 3，就是 v1 实际承接的对话轮次。
