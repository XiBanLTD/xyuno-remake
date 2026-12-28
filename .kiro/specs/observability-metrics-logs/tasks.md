# Implementation Plan: observability-metrics-logs

## Overview

按 design.md 实施。先做 Bun 运行时验证和 observability 基础模块，再改 xinyuzhou-api 各调用点，然后是 communication-node、service-admin-server，最后是部署配置、Telegraf、监控栈和验收。语言：xinyuzhou-api 与 service-admin-server 为 TypeScript（Bun），communication-node 为 Node 22 ESM JavaScript。

每个任务一个 commit，推送到 GitHub 与 GitLab 的 `mark` 分支。

## Tasks

- [ ] 1. Bun 运行时前置验证
  - [ ] 1.1 编写 `api/tests/observability/bun-runtime.local.ts`
    - 验证 Bun 1.4.4 下 `prom-client` `collectDefaultMetrics()` 各项是否输出（event loop lag、GC、heap）
    - 验证 `AsyncLocalStorage` 跨 `await`、Express 5 中间件链、`pg` 查询回调是否保持上下文
    - 结果写入 `docs/records/observability-bun-runtime-<日期>.md`；不可靠时记录采用显式传参的退路
    - _Requirements: 20.6, 20.7_

- [ ] 2. xinyuzhou-api observability 基础模块
  - [ ] 2.1 新增 `prom-client` 依赖并创建 `api/src/infrastructure/observability/metrics.ts` 与 `context.ts`
    - 按方案文档 5.4、5.5 一次性定义全部 `xyuno_*` 指标、固定 label 名和 bucket
    - `createObservability(config)` 读取 `XYUNO_ENV`、`XYUNO_INSTANCE`
    - _Requirements: 2.3, 2.6, 5.3_
  - [ ] 2.2 实现 `metrics-server.ts`
    - 独立 `node:http` 监听，只响应 `GET /metrics`，`timingSafeEqual` 比较 Bearer token
    - 启动时读取 token 文件，缺失或短于 32 字节抛 `metrics_token_invalid`
    - 抓取时读取各 pool 的 `totalCount`/`idleCount`/`waitingCount`，不查库
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 3.1, 3.2_
  - [ ]* 2.3 为 Metrics_Endpoint 鉴权编写属性测试
    - **Property 1: 未授权抓取一律拒绝**
    - **Validates: Requirements 1.5**
  - [ ] 2.4 实现 `correlation.ts` 与 `hash.ts`
    - `resolveCorrelationId`、`runWithCorrelation`、`currentCorrelationId`、`correlationHeaders`、`idempotencyKeyHash`
    - _Requirements: 8.7, 10.1, 10.2, 10.3_
  - [ ]* 2.5 为关联 ID 解析编写属性测试
    - **Property 5: 关联 ID 解析**
    - **Validates: Requirements 10.1, 10.2, 10.3**
  - [ ]* 2.6 为幂等键哈希编写属性测试
    - **Property 7: 幂等键哈希**
    - **Validates: Requirements 8.7**
  - [ ] 2.7 实现 `log-event.ts`
    - 公共字段覆盖调用方同名键；Error 替换为 `failureDiagnostic()`；序列化失败丢弃并计数
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5_
  - [ ]* 2.8 为 `logEvent` 编写属性测试
    - **Property 6: logEvent 只写一行合法 JSON 且不抛错**
    - **Validates: Requirements 8.1, 8.2, 8.3, 8.4, 8.5**
  - [ ] 2.9 实现 `jobs.ts` 与 `guardrail.ts`
    - `jobTracker().observe()` 返回原 Promise，旁路 `.then(ok, fail)` 记录结果
    - `guardrailDirection()`、`guardrailFailureReason()`
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.6, 4.7, 5.1, 5.4_
  - [ ]* 2.10 为定时任务计数编写属性测试
    - **Property 8: 定时任务计数与参考模型一致**
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.6, 4.7**
  - [ ]* 2.11 为护栏失败原因分类编写属性测试
    - **Property 9: 护栏失败原因分类有界且确定**
    - **Validates: Requirements 5.4**
  - [ ]* 2.12 编写源码边界检查测试
    - `src/business/**` 与 `src/data/**` 不 import `infrastructure/observability`；外部供应商调用目录不 import `correlation`
    - _Requirements: 10.7, 10.10_

- [ ] 3. Checkpoint：基础模块测试通过
  - 确认 `bun test` 中 observability 相关测试全部通过，现有测试不受影响；有问题先询问用户。

- [ ] 4. xinyuzhou-api 调用点接入
  - [ ] 4.1 改造 `access-log.ts`
    - 抽出纯函数 `accessRecord()`，旧字段顺序不变，追加新字段；`level` 按状态码
    - 中间件接收 `{listener, ctx}`，解析关联 ID 并 `runWithCorrelation(next)`，记录直方图与 inflight；流式路由只计数
    - 四个调用点（`http-app.ts`、`review-http.ts`、`cases/archive-listener.ts`、`security-audit/moderation-listener.ts`）只补参数
    - 测试中保留旧实现冻结副本作参考模型
    - _Requirements: 2.1, 2.2, 2.4, 2.5, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 10.1, 10.2, 10.3_
  - [ ]* 4.2 为 access log 兼容性编写属性测试
    - **Property 4: access log 向后兼容**
    - **Validates: Requirements 2.1, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6**
  - [ ]* 4.3 为 api_id 取值编写属性测试
    - **Property 2: api_id 取值有界**
    - **Validates: Requirements 2.2**
  - [ ]* 4.4 为 inflight gauge 编写属性测试
    - **Property 3: 并发中请求数与事件序列一致**
    - **Validates: Requirements 2.5**
  - [ ] 4.5 `sendFailure` 计数
    - 从 `res.locals.observability` 读取 metrics 与 api_id，计结果未知与 revision 冲突；幂等命中路径计 `xyuno_idempotency_replay_total`
    - _Requirements: 7.1, 7.2, 7.3, 7.4_
  - [ ]* 4.6 为 sendFailure 编写属性测试
    - **Property 10: sendFailure 输出不变且结果未知计数准确**
    - **Validates: Requirements 7.1, 7.4**
  - [ ] 4.7 连接池与数据库错误指标
    - client 组合根设置 `observeAcquisition`；business-admin 在 ModerationMonitor 现有回调中追加观测；`database.ts` 不改
    - 在 Repository 错误映射点计 `xyuno_db_query_failures_total`
    - _Requirements: 3.3, 3.4, 3.5, 3.6_
  - [ ] 4.8 定时任务接入 `jobTracker`
    - `business-admin.ts:303-385` 各回调加 `skipped()` 与 `observe()`；未启用的任务不创建 tracker
    - _Requirements: 4.5, 4.8, 10.4_
  - [ ] 4.9 护栏与 ModerationMonitor 指标
    - `inference-moderation.ts` 的 `check()` 外层计时、生成前合计、失败分类、输出缓存字节数
    - ModerationMonitor 各回调追加指标；读取配额时更新 `xyuno_moderation_quota_limit`
    - _Requirements: 5.1, 5.2, 5.4, 5.5, 5.6, 5.7, 5.8_
  - [ ] 4.10 模型供应商指标
    - `provider-transport.ts` 结束、首个内容、超时、`rateLimited` 分支；模型组 > 30 时省略 `model_group`
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6_
  - [ ] 4.11 关联 ID 出站与 outbox 入队日志
    - `sendAdmin`、护栏 POST、case delivery、UserSync 合并 `correlationHeaders()`；UserSync 与 outbox 投递批次各生成关联 ID
    - 三个 outbox 入队处 `logEvent('outbox.enqueued', {outbox, outbox_id})`
    - _Requirements: 10.5, 10.6, 10.7, 10.9_
  - [ ] 4.12 各角色启动 Metrics_Endpoint
    - client、business-admin、moderation、worker 组合根在设置 `XYUNO_METRICS_LISTEN` 时启动，关闭时一并关闭
    - _Requirements: 1.1, 1.2_
  - [ ]* 4.13 调用点示例测试
    - 连接池 gauge、任务 interval 与未启用任务无序列、护栏标签映射与 0.35 bucket、供应商指标、出站头只在 4 个调用点出现
    - _Requirements: 2.3, 2.4, 3.1, 3.3, 4.5, 4.8, 5.1, 5.2, 5.3, 6.1, 6.6, 10.6_

- [ ] 5. Checkpoint：xinyuzhou-api 回归
  - 未设置监控变量时运行现有全部测试（`bun test`、`bun run test`），护栏与连接池测试断言不改；有问题先询问用户。
  - _Requirements: 20.1, 20.2_

- [ ] 6. communication-node
  - [ ] 6.1 新增 `comm/observability.mjs`
    - `forwardRecord`、`controlErrorRecord`、`pathLabel`、`createMetrics`、`renderMetrics`、`startMetricsServer`，只用 Node 内置模块
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.8_
  - [ ] 6.2 接入 `transport.mjs`、`controller.mjs`、`main.mjs`
    - 转发结束写 `comm.forward` 并更新指标；`console.warn/error` 改为 `controlErrorRecord`；`headers()`、超时与状态码逻辑不动
    - _Requirements: 11.1, 11.6, 11.7, 11.8_
  - [ ] 6.3 新增 `comm/test-random.mjs` 种子随机生成器
    - _Requirements: 11.5_
  - [ ]* 6.4 为 comm.forward 日志编写属性测试
    - **Property 11: comm.forward 日志不泄露请求内容**
    - **Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.5**
  - [ ]* 6.5 为控制错误日志编写属性测试
    - **Property 12: comm 控制错误日志只含 name 与受限 code**
    - **Validates: Requirements 11.6**
  - [ ]* 6.6 为指标文本编写属性测试
    - **Property 13: comm 指标文本可解析且与观测一致**
    - **Validates: Requirements 11.8**
  - [ ] 6.7 运行现有 `wire.test.mjs`、`dynamic-profile.test.mjs`、`full-stack.test.mjs` 回归
    - _Requirements: 11.7_

- [ ] 7. service-admin-server
  - [ ] 7.1 新增 `sa/src/infrastructure/observability/` 并接入 `server.ts`
    - 同格式 access log、HTTP 指标、`xyuno_http_server_connections`、两个上游的 `xyuno_upstream_request_duration_seconds`
    - _Requirements: 12.1, 12.2, 12.3, 12.4_
  - [ ]* 7.2 service-admin-server 示例测试
    - _Requirements: 12.1, 12.2, 12.3, 12.4_

- [ ] 8. remake 部署配置
  - [ ] 8.1 修改 `deploy/containers/compose.yaml` 与 `deploy/versions/compose.v1.yaml`
    - 每服务 json-file 轮转；`XYUNO_METRICS_LISTEN` 与 token secret；端口只发布到 `${XYUNO_HOST_INTERNAL_IP}`；`telegraf` 与 `docker-socket-proxy` 服务
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 22.2, 22.3, 22.4_
  - [ ] 8.2 修改 nginx 配置
    - JSON `log_format`；清除 `X-Xyuno-Correlation-Id`；内部 `server` 块 `stub_status`；确认 `/metrics` 404
    - _Requirements: 1.8, 10.8, 13.7, 13.8_

- [ ] 9. Telegraf 配置
  - [ ] 9.1 编写 `obs/telegraf/common.conf`、`client.conf`、`business.conf`
    - agent、statefile、`docker_log`、主机与容器指标、`prometheus_client`、`outputs.loki`、`internal`
    - _Requirements: 14.1, 14.2, 14.7, 14.8, 15.1, 15.8, 15.9_
  - [ ] 9.2 编写 `obs/telegraf/redaction.conf`
    - 5 条 RE2 规则、16 KB 丢弃、`event_class` 与缺省 `level` 的 starlark
    - _Requirements: 14.3, 14.4, 14.5, 14.6_
  - [ ] 9.3 编写脱敏回归 `obs/telegraf/test/`
    - `redaction-test.conf`、`samples.txt`、`expected.txt`、`run.sh`；样本不含真实凭据
    - _Requirements: 14.9_
  - [ ] 9.4 编写 PG 查询 `obs/telegraf/postgres/queries.conf` 与 `obs/postgres/monitor-role.sql`
    - 积压、advisory 锁、`pg_stat_activity` 计数与 5 s 快照（不含 `query`）、`pg_stat_statements` queryid 级；角色脚本不自动执行
    - _Requirements: 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 16.1, 16.2, 16.3, 16.4, 16.5_
  - [ ] 9.5 编写 V4 主机文件 `obs/telegraf/v4.conf`、`obs/v4/journald-xyuno.conf`、`obs/v4/telegraf.service`
    - `inputs.execd` + `journalctl --cursor-file`、pm2 前缀解析 role、cpp_bridge `/health`、gateway 探测、主机与 PG17；不修改 xyuno-v2 仓库
    - _Requirements: 21.1, 21.2, 21.3, 21.4, 21.5, 21.6, 21.7, 21.8_

- [ ] 10. 监控栈
  - [ ] 10.1 编写 `obs/compose.yaml`、`obs/prometheus/prometheus.yml`、`obs/alertmanager/alertmanager.yml`
    - 15 s 抓取、凭据文件、30 天保留；Alertmanager 只有 `null` receiver；只监听内网
    - _Requirements: 17.1, 17.2, 17.3, 18.5, 18.6, 22.1_
  - [ ] 10.2 编写告警规则 `obs/prometheus/rules/*.yml` 与 `promtool` 规则测试
    - 护栏延迟与可用性燃烧率、方案文档 7.3 中不依赖 V4 应用指标的规则
    - _Requirements: 18.1, 18.2, 18.3_
  - [ ] 10.3 编写 `obs/loki/config.yaml` 与 `obs/loki/rules/xyuno.yaml`
    - 按 `event_class` 的 `retention_stream`；ruler 三条规则指向 Alertmanager
    - _Requirements: 17.4, 18.4_
  - [ ] 10.4 编写 Grafana provisioning 与 8 个看板
    - 数据源、默认 Viewer、Explore 限 Editor 以上、共享时间与 `service`/`role` 变量、日志查询看板
    - _Requirements: 19.1, 19.2, 19.3, 19.4, 19.5, 19.6_
  - [ ] 10.5 编写 `obs/README.md`
    - 部署步骤、凭据文件生成（0400）、验收步骤；不包含真实凭据
    - _Requirements: 22.3, 22.4, 22.5_
  - [ ] 10.6 配置校验脚本
    - `promtool check`/`test rules`、`amtool check-config`、`loki -verify-config`、`telegraf --test`、`docker compose config`、`nginx -t`、看板 JSON 解析
    - _Requirements: 17.1, 17.2, 17.3, 17.4, 18.1, 18.2, 18.3, 18.5, 19.1_

- [ ] 11. Checkpoint：配置校验通过
  - 确认 10.6 全部通过、9.3 脱敏回归通过；有问题先询问用户。

- [ ] 12. 验收集成测试
  - [ ] 12.1 编写 Acceptance_Env 的 compose 与集成测试脚本 `obs/acceptance/`
    - compose：业务服务、两个 communication-node、隔离 PG、阿里云与模型供应商模拟器（记录请求头）、Telegraf、socket proxy、监控栈；凭据由脚本现场生成
    - 测试脚本覆盖方案文档 P0 验收 1–8：外部请求不带关联 ID、公网伪造关联 ID 查不到、socket proxy 拒绝写接口、停 Loki/Telegraf/监控栈时业务成功率与 p95 不变、应用无到监控主机的出站连接、每请求日志条数
    - 运行结果写入 `docs/records/`
    - _Requirements: 1.8, 10.7, 10.8, 13.4, 14.1, 14.2, 14.8, 15.3, 16.3, 17.5, 17.6, 18.4, 19.2, 20.5, 22.1, 22.2, 22.5_
  - [ ] 12.2 编写开销对比脚本 `api/tests/bench-observability.local.ts`
    - 对改动前提交与改动后各跑 5 轮 `bench-guardrail.local.ts`、`bench-admin-mix.local.ts`，输出护栏生成前 p95、CPU、RSS 差值并按需求 20.3、20.4 判定
    - _Requirements: 20.3, 20.4_
  - [ ] 12.3 编写 V4 主机 journald 行数核对脚本 `obs/v4/verify-journal-lines.sh`
    - 强制重启 Telegraf 前后比较 journald 与 Loki 的行数并输出差值；脚本只读，执行需主机运维授权
    - _Requirements: 21.9_

- [ ] 13. 最终 Checkpoint
  - 确认全部测试、配置校验与验收记录完成；有问题先询问用户。

## Notes

- 标 `*` 的任务为可选测试任务，可跳过以先交付功能，但属性测试覆盖了需求 4.6、7.4、9.1 等"行为不变"条款，建议保留。
- 任务 9.4 的 `monitor-role.sql` 只交付脚本，创建角色需 DBA 或用户批准（D4）。
- 任务 9.5、12.3 涉及 V4 主机，需主机运维授权（D5）；不修改 xyuno-v2 仓库。
- 不做生产部署。

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1", "2.4", "6.1", "6.3", "7.1", "8.2", "9.2", "9.4", "10.5"] },
    { "id": 1, "tasks": ["2.2", "2.7", "2.9", "6.2", "6.4", "6.5", "6.6", "7.2", "9.1", "9.3", "9.5", "10.1"] },
    { "id": 2, "tasks": ["2.3", "2.5", "2.6", "2.8", "2.10", "2.11", "2.12", "6.7", "10.2", "10.3", "10.4"] },
    { "id": 3, "tasks": ["3"] },
    { "id": 4, "tasks": ["4.1", "4.7", "4.8", "4.9", "4.10", "4.12"] },
    { "id": 5, "tasks": ["4.2", "4.3", "4.4", "4.5", "4.11"] },
    { "id": 6, "tasks": ["4.6", "4.13", "8.1"] },
    { "id": 7, "tasks": ["5", "10.6"] },
    { "id": 8, "tasks": ["11"] },
    { "id": 9, "tasks": ["12.1", "12.2", "12.3"] },
    { "id": 10, "tasks": ["13"] }
  ]
}
```
