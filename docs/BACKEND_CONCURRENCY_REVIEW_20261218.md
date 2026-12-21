# 后端高并发能力核对（2026-12-18）

只读核对，未改代码、未做新压测。依据为源码与已有记录；路径相对 `xyuno-backend/`。目标参考数据看板口径中的「峰值 30,000 DAU」，但后端文档本身没有确定的容量目标（`docs/BACKEND_REWRITE_STAGES.md:103`、`docs/CLIENT_SCALE_OUT_PLAN.md:64`）。

## 1. 结论

**目前不能证明支持高并发，也不能证明支持 30,000 DAU。** 已有实测只覆盖生成审核一条链路，且在本机、关闭 fsync 的临时数据库上完成；聊天、对话 WS、心跳、计费、看板和管理端均没有任何负载数据。架构上还有几处硬上限，必须先做决策才能扩容。

## 2. 已实测的部分（仅本机、仅审核链路）

`docs/records/moderation-capacity-20261217/README.md`：单 Client 入口、默认 4 连接池、模拟检测固定 15 ms。

| 场景 | 成功 QPS | P95 |
| --- | ---: | ---: |
| 审核提交 | 约 200 | 4–7 ms |
| 单条查询 | 约 1,000 | 2 ms |
| 批量查询（20 个 ID） | 约 100 | 4–5 ms |
| 1,000 个新连接同时到达 | 87%–13% 成功（`ECONNRESET`，本机 `somaxconn=128`） | 75–108 ms |
| 1,000 个已建立连接同时到达 | 全部成功 | 56 ms |

这些数字说明该链路在单进程下可用，但不能外推到其他接口或生产机器；冷连接突发在默认入口下未通过，C12 仍未勾选。`docs/records/pg-concurrency-20261116` 是并发正确性测试（幂等、revision 竞争），没有吞吐数据。

## 3. 硬上限与已知风险

| # | 问题 | 位置 | 影响 |
| --- | --- | --- | --- |
| H1 | 每个数据库对象连接池写死 `max: 4`，配置无法覆盖 | `services/xinyuzhou-api/src/data/database.ts:49-51` | 单进程同时最多 4 条查询；看板一次请求在同一事务里跑约 25 条统计，会占住一条连接 |
| H2 | 每个角色只能单进程运行；约定禁止 cluster/PM2 多实例 | `AGENTS.md`；`docs/records/server-split/DISTRIBUTED.md` | 无法靠加机器扩容。多实例测试矩阵 D01–D10 全部待执行 |
| H3 | 全局事件锁 `product:event-order`，所有社交/产品事件写入串行，且不区分 schema | `src/data/repositories/product-core.ts:30` | 点赞、关注、收藏等写入量上来后排队；文档要求实测，禁止缩小锁范围 |
| H4 | 入口没有全局限流、连接上限或请求并发上限 | xinyuzhou-api HTTP 服务 | 突发流量直接压到 4 连接池，表现为 503 `database_unavailable` |
| H5 | 连接池饥饿会拖累任务租约续期（10 秒心跳、45 秒租约共用同一池） | `docs/BACKEND_REWRITE_REVIEW.md` 高并发风险表 | 高负载下后台任务可能丢租约 |
| H6 | 每次心跳 `POST /account/activity` 都写库，每个产品与推理请求都写一行用量 | `src/runtime/product.ts:75,82`，`application.ts:364` | 写放大与活跃用户数成正比；客户端心跳间隔尚未核实 |
| H7 | 单请求最大 15 MiB，内存随并发叠加 | `src/api/review-http.ts:188` | 并发上传时 RSS 无整体上限 |
| H8 | 本机 `somaxconn=128`，冷连接突发会被重置 | 容量记录 | 生产机内核参数与前置代理需单独确认 |

## 4. 本轮新增接口的影响（管理端）

本轮为管理端新增的消息、计数接口复用了工作台查询：

- `work-orders/workbench`、`notices`、`notices/read` 都基于 `workbenchCte`（`src/data/cases/workflows.ts:148`）：每次请求把范围内**全部工单的 history** 用 `jsonb_array_elements` 展开，再做窗口函数和逐日趋势。成本随历史总量增长，与页大小无关，没有缓存。
- 管理端每次登录后都会读工作台；铃铛的未读数也来自它。
- `work-orders/counts` 每次对范围内全部工单做一次带 11 个 FILTER 的扫描，`handled`/`reviewed` 还要展开 history。

管理员人数少，当前数据量下问题不大；但工单与历史增长后会变慢，并占用 4 连接池中的连接，间接影响同进程的其他请求。

## 5. 建议（按顺序；涉及架构的需你确认）

| 优先 | 事项 | 说明 |
| --- | --- | --- |
| 1 | 先定容量目标 | 把 30,000 DAU 换算成峰值在线、每秒请求数（聊天、WS、心跳、看板分开），写入文档；没有目标就无法验收 |
| 2 | 在接近生产的环境做基线压测 | 按 `BACKEND_REWRITE_STAGES.md` P6：聊天、对话 WS、心跳、计费、事件写入、看板各一组，记录 QPS、P95、池等待、锁等待；不在生产库进行 |
| 3 | 连接池大小改为可配置并给出总连接预算 | 需架构决策（审查文档明确禁止“直接调大池掩盖问题”），先按 `CLIENT_SCALE_OUT_PLAN.md:62` 的预算公式算 |
| 4 | 多实例 | 完成 D01–D10 后才能开放多个 Client 实例，保持唯一 worker |
| 5 | 入口保护 | 前置 Nginx 限流与连接上限；生产机 `somaxconn` 调整 |
| 6 | 管理端工作台查询 | **已处理（2026-12-18）**：只展开本人相关工单的 history，20,000 张工单下工作台约 9 倍提速，20 人并发 p95 由 4.9 s 降至 0.66 s，见 `xyuno-backend/docs/records/business-admin-workbench-20261218` |
| 7 | 心跳与用量写入 | 测出实际频率后评估合并写入；属于行为变更，需单独评审 |

## 6. 未核实项

C++ 网关与旧 Python 服务的内部限流和缓存；客户端心跳间隔；`/v1/chat/completions` 与计费账本函数的锁；`work_orders` 的索引（未在 `src/data` 找到定义）；安全告警消息查询的成本。
