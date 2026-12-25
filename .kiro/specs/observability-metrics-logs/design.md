# Design Document

## Overview

本设计实现 [requirements.md](requirements.md) 的 22 项需求，方案依据为 `docs/OBSERVABILITY_PROMETHEUS_LOKI_DESIGN_20261222.md`（下称"方案文档"）。只做指标和日志，不做 tracing。

路径约定同方案文档：`api/` = `xyuno-backend/services/xinyuzhou-api/`，`comm/` = `xyuno-backend/services/communication-node/`，`sa/` = `xyuno-backend/services/service-admin-server/`，`obs/` = `xyuno-backend/deploy/observability/`（新建）。

### 关键决定

| 决定 | 内容 | 理由 |
| --- | --- | --- |
| K1 指标始终在内存中记录 | prom-client 的计数器、直方图在进程启动时创建并始终更新；`XYUNO_METRICS_LISTEN` 只决定是否开 `/metrics` 监听 | 不为"关闭监控"再写一套空实现。内存写入的开销由需求 20.3、20.4 的基准对比把关，基线是改动前的版本 |
| K2 observability 模块放在 infrastructure 层 | `api/src/infrastructure/observability/`。api 中间件、runtime 组合根、infrastructure 调用点使用它；business 层不引用；data 层不引用，`Database.observeAcquisition` 由组合根注入回调 | 遵守 `xyuno-backend/AGENTS.md` 的三层边界 |
| K3 可测的纯函数 | access log 记录、关联 ID 解析、失败原因分类、idempotency hash、comm 转发日志与指标文本都拆成无 IO 的纯函数，副作用留在薄包装里 | 属性测试只针对纯函数，不需要起 HTTP 服务 |
| K4 关联 ID 用 `AsyncLocalStorage` 传递 | 入站在 `accessLog` 中 `run()`，出站调用点 `getStore()`。Bun 下若验证不可靠（需求 20.6），改为调用点显式参数，接口只在 api/runtime/infrastructure 层 | 调用点只有 4 个，显式传参的退路成本有限 |
| K5 communication-node 保持零依赖 | 日志与 `/metrics` 手写；属性测试用内置的种子随机生成器，不引入 fast-check | 现有 README 约定只用 Node 内置模块 |
| K6 service-admin-server 不跨包引用 | 在 `sa/src/infrastructure/observability/` 放一份同接口的小模块（HTTP 指标与 access log），用同样的指标名和字段 | 两个包各自管理依赖和锁文件 |
| K7 Telegraf 配置按主机拆分 | `common.conf` + `client.conf` / `business.conf` / `v4.conf`，脱敏规则单独放 `redaction.conf`，同一份规则被运行配置和回归测试配置引用 | 规则只有一份，回归测的就是线上用的 |

## Architecture

```mermaid
flowchart TB
  subgraph Api["xinyuzhou-api 进程"]
    MW["api/middleware/access-log.ts\n(accessRecord + 直方图 + 关联 ID run)"]
    SF["api/middleware/http-request.ts sendFailure\n(结果未知/revision 计数)"]
    RT["runtime 组合根\n(createObservability, 注入 observeAcquisition, jobs.track)"]
    CS["出站调用点\nsendAdmin / 护栏 POST / case delivery / UserSync"]
    PT["infrastructure/inference/provider-transport.ts\n(供应商指标)"]
    OBS["infrastructure/observability/*\nmetrics registry · logEvent · correlation · metrics-server"]
    BIZ["business 层（不改，不引用 OBS）"]
    MW --> OBS
    SF --> OBS
    RT --> OBS
    CS --> OBS
    PT --> OBS
    RT --> BIZ
  end
  subgraph Comm["communication-node"]
    TR["transport.mjs → forwardRecord()"]
    CT["controller.mjs → controlErrorRecord()"]
    CM["metrics.mjs（手写文本格式）"]
  end
  subgraph Host["业务主机"]
    TG["Telegraf\n(docker_log/execd → redaction → parser → starlark → loki)\n(inputs.* → prometheus_client :9273)"]
    SP["socket proxy（只读 Docker API）"]
  end
  subgraph Mon["监控主机 obs/compose.yaml"]
    P[Prometheus] --> AM[Alertmanager null]
    L[Loki + ruler] --> AM
    G[Grafana]
  end
  P -- "抓取 /metrics、:9273" --> Api & Comm & TG
  Api & Comm -- stdout --> TG
  TG --> SP
  TG -- push --> L
  G --> P & L
```

## Components and Interfaces

### 1. `api/src/infrastructure/observability/`

| 文件 | 内容 |
| --- | --- |
| `context.ts` | `ObservabilityContext` 类型与 `createObservability(config)` |
| `metrics.ts` | prom-client `Registry` 与全部 `xyuno_*` 指标定义（固定 label 名） |
| `metrics-server.ts` | `startMetricsServer(listen, tokenFile, registry)` |
| `log-event.ts` | `logEvent()` 与 `writeLine()` |
| `correlation.ts` | `resolveCorrelationId()`、`runWithCorrelation()`、`currentCorrelationId()`、`correlationHeaders()` |
| `hash.ts` | `idempotencyKeyHash()` |
| `jobs.ts` | `jobTracker()` |
| `guardrail.ts` | `guardrailDirection()`、`guardrailFailureReason()` |

```ts
// context.ts
export interface ObservabilityContext {
  service: string;                 // 如 'client-server'，与现有 access log 的 service 同值
  role: 'client'|'business-admin'|'moderation'|'worker'|'service-admin';
  env: 'prod'|'staging'|'local';   // XYUNO_ENV
  instance: string;                // XYUNO_INSTANCE，缺省 `${hostname()}:${process.pid}`
  metrics: Metrics;
}
export function createObservability(config: ObservabilityConfig): ObservabilityContext;

// metrics-server.ts —— 1.2–1.7
export async function startMetricsServer(
  listen: string, tokenFile: string, registry: Registry,
  pools: ReadonlyArray<{ name: PoolName; pool: pg.Pool; max: number }>,
): Promise<{ close(): Promise<void> }>;
// 启动时读 token；缺失或 < 32 字节抛 Error('metrics_token_invalid')（1.4）。
// 用 node:http 单独监听；只响应 GET /metrics；比较用 crypto.timingSafeEqual。
// collect 回调在抓取时读 pool.totalCount/idleCount/waitingCount（1.6、3.1）。

// log-event.ts —— 8.1–8.5
export function logEvent(ctx: ObservabilityContext, event: string,
  fields: Record<string, unknown>, level?: Level): void;
// event 不匹配 /^[a-z][a-z0-9_.]{0,63}$/ 时抛 Error('invalid_event_name')（编程错误，开发期暴露）。
// 公共字段 ts/level/service/role/env/instance/event 覆盖 fields 中同名键；
// 有 currentCorrelationId() 时写 correlation_id。
// fields.error 若为 Error，替换为 failureDiagnostic(error)，丢弃 message 与 stack。
// JSON.stringify 抛错时丢弃该行、metrics.logEventsDropped.inc()，不向调用方抛（8.3）。

// correlation.ts —— 10.1–10.3
export type ListenerKind = 'public'|'internal';
export function resolveCorrelationId(kind: ListenerKind, header: string|string[]|undefined,
  random: () => string = newCorrelationId): string;
export function runWithCorrelation<T>(id: string, fn: () => T): T;
export function currentCorrelationId(): string|undefined;
export function correlationHeaders(): Record<string,string>;   // 只在 4 个 Internal_Call_Site 使用
export const correlationHeader = 'x-xyuno-correlation-id';

// hash.ts —— 8.7
export function idempotencyKeyHash(key: string): string;      // sha256(key) 前 16 位 hex

// jobs.ts —— 4.1–4.8
export interface JobTracker {
  skipped(reason: 'inflight'|'closed'): void;
  observe<T>(run: () => Promise<T>): Promise<T>;   // 返回 run() 的同一个 Promise
}
export function jobTracker(ctx: ObservabilityContext, job: JobName, intervalMs: number,
  now: () => number = Date.now): JobTracker;

// guardrail.ts —— 5.1、5.4
export function guardrailDirection(direction: 'input'|'output', stage: string): 'input'|'context'|'output';
// output → output；input 且 stage === 'mixed_context' → context；其余 input。
export function guardrailFailureReason(error: unknown, status?: number): GuardrailFailureReason;
```

`JobTracker.observe` 的实现保证需求 4.6：

```ts
observe(run) {
  const started = now();
  const p = runWithCorrelation(newCorrelationId(), run);
  p.then(() => finish(started, 'success'), () => finish(started, 'failure'));  // 旁路，不改变 p
  return p;
}
```

旁路的 `.then(ok, fail)` 同时处理两种结果，不会产生未处理的 rejection；调用方拿到的仍是原 Promise，后面的 `.catch(backgroundFailure(...)).finally(...)` 顺序不变。

### 2. 调用点改动

**access log（需求 2、9、10.1–10.3）**：把记录拼装抽成纯函数，中间件只负责计时和写出。

```ts
// access-log.ts
export interface AccessInput {
  role: 'client'|'business-admin'; method: string; path: string; timestamp: string;
  requestId: string; status: number|null; finished: boolean; durationMs: number;
  parentRequestId?: string; actor?: {id:string;role:string;tenant_id?:string|null};
  failure?: unknown; idempotencyKey?: string; peerNode?: string; correlationId: string;
  ctx: Pick<ObservabilityContext,'role'|'env'|'instance'>; ts: string;
}
export function accessRecord(input: AccessInput): Record<string, unknown>;
// 先按现有顺序拼出旧字段（与改动前完全一致），再追加 level/ts/role/env/instance/
// correlation_id/idempotency_key_hash/peer_node。level = status>=500 ? 'error' : 'info'。

export function accessLog(role: 'client'|'business-admin',
  options: { listener: ListenerKind; ctx: ObservabilityContext }): RequestHandler;
// 中间件内：correlationId = resolveCorrelationId(options.listener, req.headers[correlationHeader])；
// metrics.httpInflight.inc()；runWithCorrelation(correlationId, next)；
// record() 中 console.log(JSON.stringify(accessRecord(...)))，同时
// metrics.httpDuration.observe({...}, seconds)（流式路由只 httpStreams.inc()）并 inflight.dec()。
```

现有的四个调用点只加 `options` 参数：`http-app.ts:18`（public）、`review-http.ts:174`（internal）、`cases/archive-listener.ts:41`（internal）、`security-audit/moderation-listener.ts:20`（internal）。`role` 参数保持原值，`service` 字段因此不变；进程实际角色写在新增的 `role` 字段（方案文档 4.3）。

**sendFailure（需求 7）**：在现有分支旁边各加一次计数，不改状态码、头和响应体。

```ts
if (error.code.endsWith('_result_unknown')) metrics.resultUnknown.inc({api_id, code: error.code});
if (/* 现有写 X-Current-Revision 的分支 */) metrics.revisionConflict.inc({api_id});
```

`sendFailure` 目前不持有 ctx，由 `accessLog` 把 `ctx.metrics` 和 `api_id` 放进 `res.locals.observability`，`sendFailure` 从那里读取；没有时（单元测试直接调用）跳过计数。

**连接池（需求 3）**：组合根在创建 `Database` 后设置回调。

```ts
// client 组合根
db.observeAcquisition = ms => metrics.poolAcquire.observe({pool:'client'}, ms/1000);
// business-admin：ModerationMonitor 已占用 guardrailDb.observeAcquisition，在其现有回调内追加一行
observeAcquisition: ms => { /* 现有逻辑 */; metrics.poolAcquire.observe({pool:'guardrail'}, ms/1000); }
```

`database.ts` 不改。`xyuno_db_query_failures_total` 在 `databaseError()` 的调用方（组合根注入的 Repository 错误映射点）计数，`databaseError()` 本身保持纯函数。

**定时任务（需求 4）**：每个 `setInterval` 回调改两处，示例：

```ts
const syncJob = sync ? jobTracker(ctx, 'user_data_sync', userSyncOptions.intervalMs) : undefined;
const syncTimer = sync ? setInterval(() => {
  if (syncing || closed) { syncJob!.skipped(syncing ? 'inflight' : 'closed'); return; }
  syncing = syncJob!.observe(() => ensureReady().then(async()=>{ await discovery?.tick(); return sync.tick(); }))
    .catch(backgroundFailure('user_data_sync'))
    .finally(() => { syncing = undefined; });
}, userSyncOptions.intervalMs) : undefined;
```

未启用的任务（如 `sync` 为空、`auditDb` 已配置时的 `security_audit_sync`）不创建 tracker，因此没有序列（需求 4.8）。`auditDb` 这一类配置性早返回不计为 skipped。

**护栏（需求 5）**：在 `inference-moderation.ts` 的 `check()` 外包一层计时，按 `guardrailDirection()` 映射 label；同一轮中生成前的检测耗时累加后在生成开始前记一次 `pregeneration`。检测的调用顺序、超时（`AbortSignal.timeout(peer.timeoutMs ?? 15000)`）、重试和拒绝逻辑不变。Moderation_Monitor 的 request/retry/workerFailure/provider/dropped 回调各追加一行指标更新。

**供应商（需求 6）**：`HttpProviderTransport.send` 的结束、首个内容、超时和 `rateLimited` 分支处更新指标。`model_group` 取自配置；组数 > 30 时组合根传入 `modelGroupLabel = () => undefined`，指标只带 provider（需求 6.6）。

**关联 ID 出站（需求 10.6、10.7）**：只在四处合并 `correlationHeaders()`：`sendAdmin` 的 headers、护栏 `post()` 的 headers、case delivery 的请求、UserSync 的拉取请求。provider transport、OSS、阿里云 SDK 等外部调用点不引用 `correlation.ts`，由需求 10.7 的集成测试和一条源码检查（外部调用目录不 import `correlation`）保证。

**outbox 入队日志（需求 10.9）**：三个 outbox 的入队处各写一条 `logEvent(ctx, 'outbox.enqueued', {outbox, outbox_id})`，关联 ID 由 `logEvent` 自动带上。

### 3. communication-node

| 文件 | 改动 |
| --- | --- |
| `observability.mjs`（新） | `forwardRecord(input)`、`controlErrorRecord(event, error)`、`pathLabel(direction, request)`、`createMetrics()`、`renderMetrics(state)`、`startMetricsServer()` |
| `transport.mjs` | 每次转发结束时 `console.log(JSON.stringify(forwardRecord(...)))` 并更新 metrics；`console.warn/error` 改为 `controlErrorRecord`。`headers()`、超时、状态码逻辑不动 |
| `controller.mjs` | 控制轮询成功/失败、准入探针失败更新 metrics；错误日志改为 `controlErrorRecord` |
| `main.mjs` | 读 `XYUNO_METRICS_LISTEN`、`XYUNO_METRICS_TOKEN_FILE`，开启 metrics 监听 |

```js
// forwardRecord 只接受这些字段，调用方传入的其他属性一律不进入输出（11.5）
export function forwardRecord({ correlationHeader, direction, method, label, peerNode, status, outcome, durationMs, ts })
// correlation_id: /^[0-9a-f]{32}$/.test(h) ? h : ''      （11.2）
// outcome ∈ OUTCOMES，否则抛 Error('invalid_outcome')   （11.4，编程错误）
export function controlErrorRecord(event, error)
// { event, ts, level:'error', error: { name: /^[A-Za-z][A-Za-z0-9_]{0,63}$/ 校验后的 name,
//   ...( /^[A-Z0-9_]{1,64}$/.test(error.code) ? {code: error.code} : {}) } }
export function renderMetrics(state)   // Prometheus text exposition 0.0.4
```

`pathLabel()` 复用 `route()` 的白名单：命中 `route()` 中列出的固定路径时返回该路径，命中正则分支时返回模板（如 `/internal/v1/case-results/:kind/:id`），其余返回 `other`。

### 4. service-admin-server

`sa/src/infrastructure/observability/` 放 `metrics.ts`、`metrics-server.ts`、`access-log.ts`，指标名、label、access log 字段与 api 一致。`server.ts` 在现有中间件链最前面挂 access log；`xyuno_http_server_connections` 在抓取时用 `server.getConnections()` 读取。对 Python 控制面和 Node 技术 API 的两个 HTTP 客户端在请求结束时记 `xyuno_upstream_request_duration_seconds{upstream}`。

### 5. 部署与监控栈（`obs/` 与现有 deploy 文件）

| 路径 | 内容 |
| --- | --- |
| `deploy/containers/compose.yaml`、`deploy/versions/compose.v1.yaml` | 每服务 `logging`；`XYUNO_METRICS_LISTEN`、token secret；`/metrics` 端口只发布到 `${XYUNO_HOST_INTERNAL_IP}`；`telegraf`、`docker-socket-proxy` 服务 |
| `deploy/containers/nginx.conf`、`deploy/versions/web/*.conf` | JSON `log_format`；`proxy_set_header X-Xyuno-Correlation-Id "";`；内部 `server` 块的 `stub_status` |
| `obs/compose.yaml` | Prometheus、Alertmanager、Loki、Grafana，各自数据卷 |
| `obs/prometheus/prometheus.yml` | `scrape_configs`（`credentials_file`、`basic_auth.password_file`），`--storage.tsdb.retention.time=30d` |
| `obs/prometheus/rules/*.yml` | 燃烧率、7.3 告警；附 `obs/prometheus/tests/*.yml`（`promtool test rules`） |
| `obs/alertmanager/alertmanager.yml` | 唯一 receiver `null` |
| `obs/loki/config.yaml` | `retention_stream` 按 `event_class`；ruler 指向 Alertmanager |
| `obs/loki/rules/xyuno.yaml` | 日志速率、`[REDACTED` 命中、主机无日志 |
| `obs/grafana/provisioning/` | 数据源、看板 provider、默认 Viewer、Explore 限制 |
| `obs/grafana/dashboards/*.json` | 方案文档第 8 节的 8 个看板 |
| `obs/telegraf/common.conf`、`client.conf`、`business.conf`、`v4.conf` | 方案文档 2.6 |
| `obs/telegraf/redaction.conf` | Redaction_Rules 与 16 KB 丢弃、`event_class`、`level` 的 starlark |
| `obs/telegraf/test/` | `redaction-test.conf`（`inputs.file` + `redaction.conf` + `outputs.file`）、`samples.txt`、`expected.txt`、`run.sh` |
| `obs/telegraf/postgres/queries.conf` | 积压、advisory 锁、`pg_stat_activity` 快照查询 |
| `obs/postgres/monitor-role.sql` | `xyuno_monitor` 建角色与授权脚本，不自动执行（D4） |
| `obs/v4/journald-xyuno.conf`、`obs/v4/telegraf.service` | V4 主机文件，不放进 xyuno-v2 仓库（需求 21.8） |
| `obs/README.md` | 部署、凭据文件生成、验收步骤 |

## Data Models

### 环境变量

| 变量 | 作用进程 | 缺省 | 未设置时 |
| --- | --- | --- | --- |
| `XYUNO_METRICS_LISTEN` | api 各角色、comm、sa | 无 | 不开 `/metrics`（1.1） |
| `XYUNO_METRICS_TOKEN_FILE` | 同上 | 无 | 设置了 LISTEN 而缺失时启动失败（1.4） |
| `XYUNO_ENV` | api、comm、sa | `local` | 写 `env=local` |
| `XYUNO_INSTANCE` | 同上 | `hostname:pid` | |
| `XYUNO_HOST_INTERNAL_IP` | compose | 无 | compose 校验失败，避免误发布到 `0.0.0.0` |

### 指标定义

全部指标、类型、label 与 bucket 以方案文档 5.4、5.5 为准，在 `metrics.ts` 中一次性定义，label 名写死。label 取值来自枚举或白名单函数：`api_id`（`routeLabel`）、`status_class`（`statusClass(status)`）、`outcome`、`direction`、`reason`、`pool`、`job`、`provider`、`model_group`。

### 日志记录

- access：需求 9 的字段集合；旧字段顺序与改动前一致，新增字段在后。
- 事件：`ts, level, service, role, env, instance, event, correlation_id?, ...fields`。
- `comm.forward`：`ts, level, service:'communication-node', event, correlation_id, direction, method, path_label, peer_node, status, outcome, duration_ms`。
- Loki 中为 Telegraf 输出的 logfmt（方案文档 2.6）。

## Error Handling

| 情况 | 处理 |
| --- | --- |
| token 文件缺失或过短 | 启动时抛 `metrics_token_invalid`，进程退出（1.4）。不降级为无鉴权 |
| `/metrics` 鉴权失败 | 401，无正文 |
| metrics 监听端口占用 | 启动失败，抛出原错误。只在设置了 LISTEN 时发生 |
| `logEvent` 序列化失败 | 丢弃该行、计数，不抛（8.3）。这是唯一吞掉的错误，因为日志行不能影响业务结果 |
| event 名不合法、outcome 不在枚举 | 抛错。这是代码写错，由单元测试在开发期发现，不在运行期兜底 |
| prom-client label 名不匹配 | 定义时固定，调用点用类型约束 label 对象，不在运行期 try/catch |
| `AsyncLocalStorage` 无上下文 | `currentCorrelationId()` 返回 undefined，日志不写该字段，出站不带头 |
| Telegraf 写 Loki 失败 | 内存缓冲 50,000 条，超出丢弃最旧，`internal_write_*` 指标告警 |
| Telegraf state 文件失败 | 停止采集（已知行为），由"Telegraf 无数据"告警发现 |
| Prometheus/Loki/Grafana 停止 | 应用不感知：应用不主动连接监控主机（17.6） |

## Testing Strategy

### 单元与属性测试

- api：`api/tests/observability/*.test.ts`，`bun test` 运行。属性测试用已有依赖 fast-check 5.0.1，每个属性 `numRuns: 100`。
- comm：`comm/observability.test.mjs`，`node --test` 运行。属性测试用 `comm/test-random.mjs`（种子随机生成器，固定 100 轮，失败时输出种子），不新增依赖。
- sa：`sa/tests/observability.test.ts`，`bun test tests` 运行，示例测试。
- 每个属性测试的注释标明 `Feature: observability-metrics-logs, Property N`。

### 示例测试

需求 1.1–1.4、1.6、1.7、2.3、2.4、2.6、3.x、4.5、4.8、5.1–5.3、5.5–5.7、6.x、7.2、7.3、10.4–10.6、10.9、10.10、12.x 各写一个或几个具体用例。10.10 用源码检查：`src/business/**` 不 import `infrastructure/observability`。

### 回归

- 未设置监控变量时跑现有全部测试：`bun test`、`node --test` 的 dist 用例、comm 的 `wire.test.mjs`、`dynamic-profile.test.mjs`、`full-stack.test.mjs`（需求 3.5、5.8、11.7、20.1、20.2）。
- 护栏与连接池现有测试不得修改断言。

### 配置校验（smoke）

`promtool check config` / `check rules` / `test rules`、`amtool check-config`、`loki -verify-config`、`telegraf --config ... --test`、`docker compose config`、`nginx -t`、Grafana 看板 JSON 用 `jq` 解析。需求 17.1–17.4、18.1–18.3、18.5、19.1。

### 集成（Acceptance_Env）

一套隔离 compose：业务服务、两个 communication-node、隔离 PG、阿里云与模型供应商的受控模拟器（记录请求头）、Telegraf、socket proxy、监控栈。覆盖：1.8、10.7、10.8、13.x、14.x（含脱敏样本回归 `obs/telegraf/test/run.sh`）、15.x、16.x、17.5、17.6、18.4、19.2、20.5、22.x，以及方案文档 P0 验收 1–8。

### 基准

`api/tests/bench-guardrail.local.ts`、`bench-admin-mix.local.ts`：改动前的提交与改动后（`XYUNO_METRICS_LISTEN` 已设置，Prometheus 每 15 s 抓取）各跑 5 轮，比较护栏生成前 p95、进程 CPU、RSS（需求 20.3、20.4）。

### Bun 与 V4

- 需求 20.6：`api/tests/observability/bun-runtime.local.ts` 验证 `collectDefaultMetrics()` 各项是否输出、`AsyncLocalStorage` 跨 `await`、Express 5 中间件、`pg` 回调是否保持，结果写 `docs/records/observability-bun-runtime-<日期>.md`。
- 需求 21：在 V4 主机（获授权后）部署 `obs/telegraf/v4.conf`，做强制重启前后行数对比，结果写 `docs/records/`。

## Correctness Properties

*属性是对系统所有合法执行都应成立的性质，用来连接需求与可机器验证的正确性保证。*

### Property 1: 未授权抓取一律拒绝

*For any* Authorization 头取值（缺失、空、非 Bearer 前缀、大小写变体、与 token 只差一个字符、前后多空格），只要它不等于 `"Bearer " + token`，Metrics_Endpoint 都返回 401 且响应体为空。

**Validates: Requirements 1.5**

### Property 2: api_id 取值有界

*For any* 请求路径字符串（含尾部斜杠、编码字符、超长段、随机 Unicode），`routeLabel()` 的返回值属于 `accessLogPaths` 白名单或等于 `unmatched`。

**Validates: Requirements 2.2**

### Property 3: 并发中请求数与事件序列一致

*For any* 一组请求的开始、`finish`、`close` 事件的任意交错（同一请求可能同时触发 finish 与 close），`xyuno_http_server_inflight_requests` 始终等于已开始且尚未记录结束的请求数，从不为负，全部结束后为 0。

**Validates: Requirements 2.5**

### Property 4: access log 向后兼容

*For any* 请求场景（方法、路径、状态码或 null、是否中断、有无 actor 与 tenant、有无 parent_request_id、有无 failure、有无幂等键与 peer node、listener 类型），`accessRecord()` 的输出删去需求 9.2–9.4 的新增字段后，与改动前的旧实现（测试中保留一份冻结副本）逐字段、逐键序相等；并且 `level` 为 `error` 当且仅当状态码 ≥ 500；`request_id` 等于中间件新生成的值，与任何入站 `X-Request-Id` 无关；同一次记录对应恰好一次直方图观测，其 `api_id`、`status_class`、`outcome` 与日志记录一致。

**Validates: Requirements 2.1, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6**

### Property 5: 关联 ID 解析

*For any* 入站头取值（缺失、数组、大写 hex、31/33 位、含非 hex 字符、合法 32 位小写 hex）和 listener 类型：结果总是匹配 `^[0-9a-f]{32}$`；public listener 的结果来自随机源，与入站值无关；internal listener 且入站值合法时结果等于入站值；internal listener 且入站值不合法时结果来自随机源。

**Validates: Requirements 10.1, 10.2, 10.3**

### Property 6: logEvent 只写一行合法 JSON 且不抛错

*For any* 合法 event 名和字段对象（嵌套对象、含换行与 Unicode 的字符串、与公共字段同名的键、Error 实例带任意 message、BigInt、循环引用、抛错的 `toJSON`）：`logEvent()` 不抛出；要么写出恰好一行可被 `JSON.parse` 解析、含全部公共字段且公共字段未被覆盖的 JSON，要么什么也不写并使 `xyuno_log_events_dropped_total` 加一；输出中不包含任何 Error 的 message；当前上下文有关联 ID 时输出含相同的 `correlation_id`，没有时不含该字段。*For any* 字符串，`logEvent()` 接受它作为 event 名当且仅当它匹配 `^[a-z][a-z0-9_.]{0,63}$`。

**Validates: Requirements 8.1, 8.2, 8.3, 8.4, 8.5**

### Property 7: 幂等键哈希

*For any* 幂等键字符串，`idempotencyKeyHash()` 返回 16 位小写 hex，等于该键 SHA-256 摘要的前 16 位，对同一输入结果相同，且在键长度 ≥ 16 时结果不包含原键。

**Validates: Requirements 8.7**

### Property 8: 定时任务计数与参考模型一致

*For any* 一串 tick 事件（成功、以任意错误失败、因 inflight 跳过、因 closed 跳过）及其时间戳：`xyuno_job_runs_total` 的 success/failure 计数、`xyuno_job_skipped_total` 各 reason 计数等于事件序列中的对应数量；`xyuno_job_last_success_timestamp_seconds` 等于最后一次成功的时间；`observe(run)` 返回的 Promise 与 `run()` 返回的是同一个对象，其 resolve 值或 rejection 原因不变，失败时调用方的 `.catch` 收到的错误与未加监控时相同；跳过事件不产生任何日志行。

**Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.6, 4.7**

### Property 9: 护栏失败原因分类有界且确定

*For any* 错误对象（AbortError/TimeoutError、带任意 `code` 的系统错误、普通 Error、非 Error 值）与可选 HTTP 状态码，`guardrailFailureReason()` 返回 `timeout`、`connect`、`http_4xx`、`http_5xx`、`invalid_response`、`unavailable` 之一，且对相同输入结果相同。

**Validates: Requirements 5.4**

### Property 10: sendFailure 输出不变且结果未知计数准确

*For any* BusinessError（任意状态码、错误码、details，是否带 revision），加入计数后 `sendFailure` 写出的状态码、响应头和响应体与改动前一致；`xyuno_result_unknown_total` 增加 1 当且仅当错误码以 `_result_unknown` 结尾，否则不变。

**Validates: Requirements 7.1, 7.4**

### Property 11: comm.forward 日志不泄露请求内容

*For any* 转发请求（任意请求头名与值，包括 Authorization、Cookie 和随机密钥；任意查询串；任意正文；任意路径；任意 direction 与 outcome 枚举值）：`forwardRecord()` 的输出键集合恰好是需求 11.1 列出的字段加公共字段；`path_label` 属于白名单模板或等于 `other`；`outcome` 属于枚举；序列化后的日志行不包含任何请求头的值、查询串或正文片段（长度 ≥ 8 的生成值）。

**Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.5**

### Property 12: comm 控制错误日志只含 name 与受限 code

*For any* 错误对象（任意 message，含 IP、证书主题与路径；任意 code，含小写、超长、特殊字符；任意 name），`controlErrorRecord()` 的输出不包含 message；当且仅当 code 匹配 `^[A-Z0-9_]{1,64}$` 时输出 code。

**Validates: Requirements 11.6**

### Property 13: comm 指标文本可解析且与观测一致

*For any* 一串转发观测（direction、path_label、status_class、outcome、耗时）和 gauge 更新，`renderMetrics()` 的输出能被 Prometheus 文本格式解析（测试内置严格解析器，并在 Acceptance_Env 用 `promtool check metrics` 复核）；解析得到的每个 counter 等于对应组合的观测次数；每个直方图的 bucket 计数单调不减，`+Inf` bucket 等于 `_count`，`_sum` 等于耗时之和；gauge 等于最后一次写入的值。

**Validates: Requirements 11.8**
