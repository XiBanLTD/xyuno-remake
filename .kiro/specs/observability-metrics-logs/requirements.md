# Requirements Document

## Introduction

本 spec 把 `docs/OBSERVABILITY_PROMETHEUS_LOKI_DESIGN_20261222.md`（下称"设计文档"）中的监控方案落成可验收的需求。只做指标和日志，不做分布式 tracing。组件为 Prometheus、Alertmanager、Loki、Grafana 和每台主机一个 Telegraf。

背景：护栏 SLO 要求生成前检测 p95 ≤ 350 ms、失败 0（`docs/CAPACITY_REMEDIATION_PLAN_20261221.md:186`），线上目前无法持续度量。一次 487 ms 的离群发生时没有 `pg_stat_activity` 采样，无法定位。定时任务停滞、积压增长、连接池等待、供应商限流、结果未知增加也没有告警。一次护栏调用会经过 client、两个 communication-node、business-admin 四个进程，现在无法把这几个进程的日志对上。

范围内（设计文档 P0 全部，加 P1 中不改 xyuno-v2 代码的部分）：

1. xinyuzhou-api 各角色（client、business-admin、moderation、worker）的 `/metrics` 端点与指标：HTTP、连接池、定时任务、护栏、模型供应商、结果未知、revision 冲突、幂等重放。
2. 结构化日志：`logEvent()`、access log 的兼容扩展、跨进程关联 ID。
3. communication-node 的转发日志、错误日志收敛和手写 `/metrics`。
4. service-admin-server 的 access log 与 HTTP 指标。
5. remake 部署配置：Docker 日志轮转、Telegraf 与 Docker socket 代理、`/metrics` 内网端口发布、nginx JSON 日志与 `stub_status`、公网清除关联 ID 请求头。
6. Telegraf 配置：日志读取、脱敏、分类、写入 Loki；主机、容器、PG、nginx 指标；积压查询；`pg_stat_activity` 快照；健康探测；自监控。
7. 监控栈：Prometheus 抓取与规则、Alertmanager（只有 null receiver）、Loki 保留与 ruler、Grafana 数据源、看板与权限。
8. V4 主机侧采集（不改 xyuno-v2 代码）：journald 日志、cpp_bridge `/health`、gateway 健康探测、主机与 PG17 指标、journald 大小限制。

范围外：

- 分布式 tracing（OpenTelemetry SDK、Tempo、Beyla）。
- xyuno-v2 仓库内的任何代码改动，包括 V4 应用指标、V4 access log、IPC 信封关联 ID、`input_moderation.client_report` 字段收敛。
- 告警外发渠道（邮件、钉钉、企业微信、短信、电话）。
- 托管监控服务。
- outbox 表结构变更。
- 生产部署。本 spec 只交付代码、配置和隔离环境验收。

已按设计文档建议值写入、待确认的决策点（确认后只改对应数值）：

- D1：保留期：Prometheus 30 天；Loki access 14 天、业务事件与错误 30 天、审计相关运行事件 90 天、`pg_stat_activity` 快照 7 天（需求 17）。
- D2：线上护栏可用性 SLO 99.9%（需求 18）。
- D3：护栏生成前检测 p95 开销增量 < 5 ms，应用 CPU 增量 < 3%，RSS 增量 < 30 MB/进程（需求 20）。
- D4：PG 只读监控角色 `xyuno_monitor` 需由 DBA 或用户批准后在 Client 库、Business 库、V4 PG17 上创建（需求 15、16）。
- D5：V4 主机侧部署需主机运维授权（需求 21）。

## Glossary

- **Api_Process**：xinyuzhou-api 的一个运行进程，角色为 client、business-admin、moderation 或 worker 之一。
- **Public_Listener**：Api_Process 或 Service_Admin_Server 面向公网 nginx 的 HTTP 监听，包括 client 18085、business-admin 18087、moderation 18092、service-admin 18086。
- **Internal_Listener**：只能经 Communication_Node 或本机回环到达的 HTTP 监听，包括 client 18089、business-admin case-archive 18090、护栏 18091。
- **Metrics_Endpoint**：进程内独立于业务 Express app 的 `/metrics` HTTP 监听，由 `XYUNO_METRICS_LISTEN` 开启。
- **Access_Log**：现有 `access-log.ts` 中间件为每个 HTTP 请求写出的 `event=api_access` JSON 日志行。
- **Log_Event_Writer**：新增的 `logEvent(event, fields)` 函数，把一行结构化 JSON 写到 stdout。
- **Correlation_ID**：32 位小写 hex 的关联 ID，写在日志字段 `correlation_id`，经内部请求头 `X-Xyuno-Correlation-Id` 传递。
- **Internal_Call_Site**：设置 Correlation_ID 请求头的出站调用点，只包括 `review-http.ts` 的 `sendAdmin`、`inference-moderation.ts` 的护栏 POST、case delivery、UserSync。
- **External_Provider**：外部供应商与旧系统，包括阿里云内容安全、模型供应商、OSS、STS、DirectMail、支付渠道、旧 Python 管理端。
- **Job_Scheduler**：business-admin 中 `business-admin.ts:303-385` 的 9 个 `setInterval` 定时任务。
- **Guardrail_Checker**：client 中 `inference-moderation.ts` 发起护栏检测的组件。
- **Moderation_Monitor**：business-admin 中现有的护栏监控组件 `moderation-monitor.ts`。
- **Communication_Node**：`xyuno-backend/services/communication-node` 的 mTLS 转发代理进程（Node 22）。
- **Service_Admin_Server**：`xyuno-backend/services/service-admin-server` 的进程（Bun + Express）。
- **Public_Proxy**：公网入口反向代理，包括 remake `deploy/containers/nginx.conf`、`deploy/versions/web/*.conf` 中的 nginx。
- **Telegraf_Agent**：每台业务主机上运行的一个 Telegraf 进程。
- **Socket_Proxy**：Docker 主机上只放行只读 Docker API 的代理容器，Telegraf_Agent 经它读取容器日志与指标。
- **Redaction_Rules**：设计文档 4.5 列出的 5 条 RE2 替换规则，替换值都以 `[REDACTED` 开头。
- **Prometheus**：监控主机上的 Prometheus 实例，负责抓取、存储与告警规则评估。
- **Alertmanager**：监控主机上的 Alertmanager 实例。
- **Loki**：监控主机上的 Loki 实例，含 ruler。
- **Grafana**：监控主机上的 Grafana 实例。
- **Monitor_Role**：PG 只读监控角色 `xyuno_monitor`。
- **Event_Class**：Loki label，取值 `access`、`event`、`audit_related`、`pg_activity`、`plain`，用于按类型设置保留期。
- **PG_Activity_Snapshot**：每 5 秒一次的 `pg_stat_activity` 快照，不含 `query` 列，只写入 Loki。
- **V4_Host**：运行 xyuno-v2 的 ECS 主机（systemd + journald）。
- **Deploy_Config**：本 spec 交付的部署配置，包括 remake compose、nginx、`xyuno-backend/deploy/observability/` 下的配置，以及 V4_Host 上的 Telegraf 与 journald 配置。
- **Monitoring_Stack**：监控主机上的 Prometheus、Alertmanager、Loki、Grafana 整体。
- **Acceptance_Env**：隔离验收环境，使用独立凭据、隔离数据库和受控上游模拟器。

## Requirements

### Requirement 1: Metrics 端点的开启与访问控制

**User Story:** 作为运维人员，我希望每个进程有一个只在内网可访问、带凭据的 `/metrics` 端点，未配置时行为与现在完全一致，这样接入监控不会影响业务也不会暴露数据。

#### Acceptance Criteria

1. WHERE `XYUNO_METRICS_LISTEN` 未设置，THE Api_Process SHALL 不开启 Metrics_Endpoint。
2. WHERE `XYUNO_METRICS_LISTEN` 已设置，THE Api_Process SHALL 在该地址上开启独立于业务 Express app 的 Metrics_Endpoint。
3. THE Metrics_Endpoint SHALL 从 `XYUNO_METRICS_TOKEN_FILE` 读取 Bearer token。
4. IF `XYUNO_METRICS_LISTEN` 已设置而 token 文件缺失或 token 短于 32 字节，THEN THE Api_Process SHALL 启动失败并给出语义明确的错误。
5. IF 请求未携带与 token 一致的 `Authorization: Bearer` 头，THEN THE Metrics_Endpoint SHALL 返回 401 且不输出指标。
6. WHEN 收到合法抓取请求，THE Metrics_Endpoint SHALL 只读取内存中的计数器和 `pg.Pool` 的 `totalCount`、`idleCount`、`waitingCount` 属性，不查询数据库。
7. THE Metrics_Endpoint SHALL 不出现在 `access-log-paths.ts` 中，也不写 Access_Log。
8. WHEN 公网请求访问 `/metrics`，THE Public_Proxy SHALL 返回 404。

### Requirement 2: HTTP 请求指标

**User Story:** 作为开发人员，我希望按路由看到请求速率、错误比例和延迟分布，这样我能发现哪个接口在变慢或出错。

#### Acceptance Criteria

1. WHEN Access_Log 记录一个请求，THE Api_Process SHALL 在同一时刻向 `xyuno_http_server_request_duration_seconds` 记录一次观测，label 为 service、role、listener、api_id、status_class、outcome。
2. THE Api_Process SHALL 使用 `access-log-paths.ts` 的白名单得到 api_id，未命中时取 `unmatched`。
3. THE Api_Process SHALL 使用设计文档 5.4 的通用 HTTP bucket。
4. WHERE 路由属于流式接口白名单（SSE、WS 升级、流式 `/v1/chat/completions`），THE Api_Process SHALL 只计数，不向 duration 直方图记录观测。
5. THE Api_Process SHALL 维护 `xyuno_http_server_inflight_requests`，请求进入时加一，结束时减一。
6. THE Api_Process SHALL 不在任何指标 label 中使用 tenant_id、admin_id、account_id、user_id、request_id、correlation_id、幂等键、原始 path、错误 message 或 IP。

### Requirement 3: 数据库连接池指标

**User Story:** 作为开发人员，我希望看到每个连接池的占用、等待和取连接耗时，这样我能判断护栏超时是不是连接池造成的。

#### Acceptance Criteria

1. WHEN Metrics_Endpoint 被抓取，THE Api_Process SHALL 输出 `xyuno_db_pool_connections`，按 pool 与 state（`total`、`idle`、`waiting`）区分。
2. THE Api_Process SHALL 在启动时写入 `xyuno_db_pool_max`，值为各连接池配置的上限。
3. WHEN 一次取连接完成，THE Api_Process SHALL 向 `xyuno_db_pool_acquire_duration_seconds` 记录取连接耗时，使用设计文档 5.4 的 PG 取连接 bucket。
4. WHILE Moderation_Monitor 已占用 `observeAcquisition` 回调，THE Moderation_Monitor SHALL 在现有回调中同时记录取连接直方图，不新增第二个回调。
5. THE Api_Process SHALL 不改变 `Database.connect()` 的调用顺序与返回值。
6. WHEN `databaseError()` 映射出错误码，THE Api_Process SHALL 将 `xyuno_db_query_failures_total{pool,code}` 加一。

### Requirement 4: 定时任务指标

**User Story:** 作为运维人员，我希望知道每个后台任务最近一次成功是什么时候、耗时多少、失败或跳过多少次，这样任务停滞时能及时发现。

#### Acceptance Criteria

1. WHEN 一次定时任务执行成功，THE Job_Scheduler SHALL 更新 `xyuno_job_last_success_timestamp_seconds{job}` 并将 `xyuno_job_runs_total{job,result="success"}` 加一。
2. WHEN 一次定时任务执行失败，THE Job_Scheduler SHALL 将 `xyuno_job_runs_total{job,result="failure"}` 加一。
3. WHEN 一次定时任务执行结束，THE Job_Scheduler SHALL 向 `xyuno_job_run_duration_seconds{job}` 记录耗时，并更新 `xyuno_job_last_run_timestamp_seconds{job}`。
4. WHEN 一次 tick 因上一轮仍在执行或调度器已关闭而跳过，THE Job_Scheduler SHALL 将 `xyuno_job_skipped_total{job,reason}` 加一，reason 取 `inflight` 或 `closed`。
5. THE Job_Scheduler SHALL 在启动时为本部署中启用的每个任务写入 `xyuno_job_interval_seconds{job}`，值为配置的周期秒数。
6. THE Job_Scheduler SHALL 保持每个任务原有的 Promise 链顺序、`ensureReady()` 调用、in-flight 复位与 `backgroundFailure(name)` 行为不变。
7. WHILE 一次 tick 被跳过，THE Job_Scheduler SHALL 不为该 tick 写日志。
8. WHERE 某任务在本部署中未启用（例如配置了独立审计库时的 `security_audit_sync`），THE Job_Scheduler SHALL 不为该任务输出任何 `xyuno_job_*` 序列。

### Requirement 5: 护栏指标

**User Story:** 作为开发人员，我希望持续度量护栏单次检测和生成前检测的延迟与失败原因，这样能在线上验证 350 ms 的 SLO。

#### Acceptance Criteria

1. WHEN 一次护栏检测结束，THE Guardrail_Checker SHALL 向 `xyuno_guardrail_check_duration_seconds{direction,outcome}` 记录耗时，direction 取 `input`、`context`、`output`，outcome 取 `pass`、`reject`、`failed`。
2. WHEN 同一轮的 input 与 context 两次检测都结束，THE Guardrail_Checker SHALL 向 `xyuno_guardrail_pregeneration_duration_seconds{outcome}` 记录两次耗时之和。
3. THE Guardrail_Checker SHALL 使用设计文档 5.4 的护栏 bucket，其中包含 0.35 这一边界。
4. IF 一次护栏检测失败，THEN THE Guardrail_Checker SHALL 将 `xyuno_guardrail_check_failures_total{direction,reason}` 加一，reason 取 `timeout`、`connect`、`http_4xx`、`http_5xx`、`invalid_response`、`unavailable` 之一。
5. WHEN 输出检测通过，THE Guardrail_Checker SHALL 向 `xyuno_guardrail_output_buffer_bytes` 记录缓存的字节数，不记录内容。
6. WHEN Moderation_Monitor 收到请求、重试、worker 失败、供应商事件或丢弃事件的回调，THE Moderation_Monitor SHALL 在同一回调中更新设计文档 5.5 护栏表中对应的 `xyuno_moderation_*` 指标。
7. WHEN 读取 `moderation_provider_quotas`，THE Moderation_Monitor SHALL 更新 `xyuno_moderation_quota_limit{provider,kind}`，不为监控新增查询。
8. THE Guardrail_Checker SHALL 保持三次检测的串行顺序、超时、重试和拒绝逻辑不变。

### Requirement 6: 模型供应商指标

**User Story:** 作为开发人员，我希望看到每个供应商的延迟、首字时间、超时、限流和 token 用量，这样能判断对话变慢是不是供应商的问题。

#### Acceptance Criteria

1. WHEN 一次供应商调用结束，THE Api_Process SHALL 向 `xyuno_provider_request_duration_seconds{provider,model_group,outcome}` 记录耗时。
2. WHEN 收到流式响应的首个内容，THE Api_Process SHALL 向 `xyuno_provider_ttft_seconds{provider,model_group}` 记录首字时间。
3. IF 供应商调用超时，THEN THE Api_Process SHALL 将 `xyuno_provider_timeouts_total{provider,kind}` 加一。
4. IF `provider-transport.ts` 判定 `rateLimited`，THEN THE Api_Process SHALL 将 `xyuno_provider_rate_limited_total{provider}` 加一。
5. WHEN 供应商响应带有 token 用量，THE Api_Process SHALL 将 `xyuno_provider_tokens_total{provider,model_group,kind}` 增加对应数量。
6. WHERE 配置中的模型组超过 30 个，THE Api_Process SHALL 只用供应商级别的 label，不输出 model_group。

### Requirement 7: 结果未知、revision 冲突与幂等计数

**User Story:** 作为运维人员，我希望结果未知、revision 冲突和幂等冲突有计数，这样数量异常时能收到告警。

#### Acceptance Criteria

1. WHEN `sendFailure` 返回以 `_result_unknown` 结尾的错误码，THE Api_Process SHALL 将 `xyuno_result_unknown_total{api_id,code}` 加一。
2. WHEN `sendFailure` 写出 `X-Current-Revision` 响应头，THE Api_Process SHALL 将 `xyuno_revision_conflict_total{api_id}` 加一。
3. WHEN 幂等处理命中已有记录，THE Api_Process SHALL 将 `xyuno_idempotency_replay_total{api_id,result}` 加一，result 取 `replayed` 或 `conflict`。
4. THE Api_Process SHALL 保持 `sendFailure` 的状态码、响应头和响应体不变。

### Requirement 8: 结构化日志写出

**User Story:** 作为开发人员，我希望新增日志都是统一字段的单行 JSON，写日志失败也不影响业务，这样 Loki 中可以按字段查询。

#### Acceptance Criteria

1. THE Log_Event_Writer SHALL 把每条日志写成一行 JSON 到 stdout，包含 `ts`、`level`、`service`、`role`、`env`、`instance`、`event` 字段。
2. THE Log_Event_Writer SHALL 只接受匹配 `^[a-z][a-z0-9_.]{0,63}$` 的 event 名。
3. IF 序列化一条日志失败，THEN THE Log_Event_Writer SHALL 丢弃该行并将 `xyuno_log_events_dropped_total` 加一，不向调用方抛出异常。
4. WHILE 当前上下文中存在 Correlation_ID，THE Log_Event_Writer SHALL 在日志中写入 `correlation_id` 字段。
5. THE Log_Event_Writer SHALL 对错误只写 `failureDiagnostic()` 的输出，不写 `Error.message` 和完整 stack。
6. THE Api_Process SHALL 不在日志中写入 prompt、对话正文、作品正文、审核原文、SQL 文本与参数、`Authorization`、`Cookie`、`Set-Cookie`、SK、token、签名 URL、私钥或证书内容、手机号、邮箱、身份证号、支付账号。
7. THE Api_Process SHALL 对幂等键只记录 `idempotency_key_hash`，取值为 SHA-256 的前 16 位 hex。

### Requirement 9: Access Log 兼容扩展

**User Story:** 作为开发人员，我希望 access log 补上 level、角色、环境、关联 ID 等字段，同时现有字段完全不变，这样已有的查询和依赖它的代码不受影响。

#### Acceptance Criteria

1. THE Access_Log SHALL 保留现有字段 `event`、`service`、`timestamp`、`parent_request_id`、`request_id`、`api_id`、`method`、`status`、`outcome`、`admin_id`、`admin_role`、`tenant_id`、`failure`、`duration_ms`，名称、取值和含义不变。
2. THE Access_Log SHALL 追加 `level`、`ts`、`role`、`env`、`instance`、`correlation_id` 字段。
3. WHERE 请求带有 `Idempotency-Key`，THE Access_Log SHALL 追加 `idempotency_key_hash` 字段。
4. WHERE 请求到达 Internal_Listener 且带有 `X-Xyuno-Peer-Node`，THE Access_Log SHALL 追加 `peer_node` 字段。
5. THE Access_Log SHALL 在 HTTP 状态码为 5xx 时写 `level=error`，其余写 `level=info`。
6. THE Access_Log SHALL 继续使用每请求新生成的 `request_id` 并回写 `X-Request-Id`，不读取入站 `X-Request-Id`。

### Requirement 10: 跨进程关联 ID

**User Story:** 作为开发人员，我希望一次护栏调用或管理操作经过的各个进程的日志都带同一个 ID，这样在 Loki 里搜这个 ID 就能查出整条链路和每段耗时。

#### Acceptance Criteria

1. WHEN 请求到达 Public_Listener，THE Api_Process SHALL 忽略入站 `X-Xyuno-Correlation-Id`，新生成一个 Correlation_ID。
2. WHEN 请求到达 Internal_Listener 且 `X-Xyuno-Correlation-Id` 匹配 `^[0-9a-f]{32}$`，THE Api_Process SHALL 沿用该值作为本请求的 Correlation_ID。
3. IF 请求到达 Internal_Listener 时 `X-Xyuno-Correlation-Id` 缺失或不合法，THEN THE Api_Process SHALL 新生成一个 Correlation_ID。
4. WHEN Job_Scheduler 的一次任务实际执行，THE Job_Scheduler SHALL 为该次执行新生成一个 Correlation_ID。
5. WHEN 一次 UserSync 批次或 outbox 投递批次开始，THE Api_Process SHALL 为该批次新生成一个 Correlation_ID。
6. WHEN Internal_Call_Site 发起出站请求，THE Api_Process SHALL 设置 `X-Xyuno-Correlation-Id` 为当前 Correlation_ID。
7. THE Api_Process SHALL 不在发往 External_Provider 的请求中设置 `X-Xyuno-Correlation-Id`。
8. THE Public_Proxy SHALL 在转发前清除 `X-Xyuno-Correlation-Id` 请求头。
9. WHEN outbox 记录入队，THE Api_Process SHALL 在入队日志中同时写入 `outbox`、`outbox_id` 和 `correlation_id`。
10. THE Api_Process SHALL 不为 Correlation_ID 修改业务层接口、表结构或业务流程。

### Requirement 11: Communication_Node 日志与指标

**User Story:** 作为运维人员，我希望看到每次跨节点转发的方向、结果和耗时，且错误日志不泄露对端地址或 TLS 细节，这样能定位护栏链路在代理环节的问题。

#### Acceptance Criteria

1. WHEN 一次转发结束，THE Communication_Node SHALL 写一行 JSON 日志 `event=comm.forward`，包含 `correlation_id`、`direction`、`method`、`path_label`、`peer_node`、`status`、`outcome`、`duration_ms`。
2. THE Communication_Node SHALL 从入站 `X-Xyuno-Correlation-Id` 读取 `correlation_id`，不合法时留空，不生成新值。
3. THE Communication_Node SHALL 按 `route()` 的白名单得到 `path_label`，未命中时取 `other`。
4. THE Communication_Node SHALL 把 outcome 限定为 `completed`、`upstream_error`、`timeout`、`aborted`、`forbidden`、`not_admitted` 之一。
5. THE Communication_Node SHALL 不在日志中记录请求正文、查询串或任何请求头的值。
6. WHEN 控制通道或转发出错，THE Communication_Node SHALL 写 JSON 日志 `event=comm.control_*`，只包含 `error.name` 和匹配 `^[A-Z0-9_]{1,64}$` 的 `error.code`，不包含 `error.message`。
7. THE Communication_Node SHALL 保持现有的头部过滤、超时销毁连接、不重发和状态码行为不变。
8. WHERE `XYUNO_METRICS_LISTEN` 已设置，THE Communication_Node SHALL 以 Prometheus 文本格式输出设计文档 5.5 communication-node 表中的 8 个指标，且不新增第三方依赖。

### Requirement 12: Service_Admin_Server 日志与指标

**User Story:** 作为运维人员，我希望 service-admin-server 也有与业务后端同格式的 access log 和 HTTP 指标，这样两边可以用同一套看板和告警。

#### Acceptance Criteria

1. WHEN Service_Admin_Server 完成一个 HTTP 请求，THE Service_Admin_Server SHALL 写一行与需求 9 同字段的 Access_Log，api_id 取 service-admin 自己的路由白名单。
2. WHERE `XYUNO_METRICS_LISTEN` 已设置，THE Service_Admin_Server SHALL 输出与需求 2 同名同 label 的 HTTP 指标。
3. THE Service_Admin_Server SHALL 输出 `xyuno_http_server_connections`，用于对照 `maxConnections=24`。
4. WHEN Service_Admin_Server 调用旧 Python 控制面或 Node 技术 API，THE Service_Admin_Server SHALL 向 `xyuno_upstream_request_duration_seconds{upstream}` 记录耗时，upstream 取 `python_control` 或 `node_technical`。

### Requirement 13: remake 部署配置

**User Story:** 作为运维人员，我希望 Docker 部署有日志轮转、Telegraf 采集和只在内网暴露的指标端口，这样日志不会写满磁盘，监控端口也不会暴露到公网。

#### Acceptance Criteria

1. THE Deploy_Config SHALL 在 remake compose 中为每个服务设置 json-file 日志驱动，`max-size` 为 50m、`max-file` 为 5。
2. THE Deploy_Config SHALL 在 remake compose 中只把 Metrics_Endpoint 与 Telegraf `prometheus_client` 端口发布到宿主机内网地址，不发布到 `0.0.0.0`。
3. THE Deploy_Config SHALL 在 remake compose 中包含 Telegraf_Agent 与 Socket_Proxy 服务，Telegraf_Agent 不直接挂载 Docker socket。
4. THE Socket_Proxy SHALL 只放行 `GET /containers/json`、`GET /containers/{id}/json`、`GET /containers/{id}/logs`、`GET /containers/{id}/stats`，拒绝其余请求。
5. THE Socket_Proxy SHALL 不加入业务网络，不发布端口。
6. THE Telegraf_Agent SHALL 把 `statefile` 保存在可写的持久卷上。
7. THE Public_Proxy SHALL 输出 JSON 格式 access log，包含 `$request_id`、`$upstream_response_time`、`$status`，不包含 `$http_authorization`、`$http_cookie`、`$args`。
8. THE Public_Proxy SHALL 只在内部 server 块中开放 `stub_status`，不经公网 listener。

### Requirement 14: 日志采集、脱敏与写入 Loki

**User Story:** 作为运维人员，我希望各主机日志统一进入 Loki，经过二次脱敏并按类型分级保留，这样既能排障又不会把敏感数据存进日志库。

#### Acceptance Criteria

1. THE Telegraf_Agent SHALL 在 Docker 主机上经 Socket_Proxy 读取名称匹配 `xyuno-*` 的容器日志。
2. WHEN Telegraf_Agent 重启，THE Telegraf_Agent SHALL 从 `statefile` 记录的位置继续读取日志。
3. THE Telegraf_Agent SHALL 在解析 JSON 之前对每行日志依次执行 Redaction_Rules。
4. IF 一行日志超过 16 KB，THEN THE Telegraf_Agent SHALL 丢弃该行并将 `xyuno_log_dropped` 加一。
5. THE Telegraf_Agent SHALL 按设计文档 4.4 的顺序规则为每行计算 Event_Class。
6. WHERE 日志行缺少 `level`，THE Telegraf_Agent SHALL 按设计文档 4.2 的规则补齐 level。
7. THE Telegraf_Agent SHALL 只把 `env`、`host`、`service`、`role`、`container_name`、`unit`、`level`、`event_class` 作为 Loki label，其余字段写入正文。
8. IF Loki 不可用，THEN THE Telegraf_Agent SHALL 在内存中缓冲最多 50,000 条，超出时丢弃最旧的数据，不影响应用进程。
9. THE Redaction_Rules SHALL 有一组不含真实凭据的样本回归：应命中的 Bearer、签名 URL、手机号、PEM 被替换；普通数字串和 32 位 hex Correlation_ID 不被替换。

### Requirement 15: 主机、容器、PG 与积压指标

**User Story:** 作为运维人员，我希望主机资源、PG 状态和各类积压都有指标，且采集不占用应用的连接池，这样能看到瓶颈在哪一层。

#### Acceptance Criteria

1. THE Telegraf_Agent SHALL 采集 CPU、内存、磁盘、磁盘 IO、网络、TCP 状态、进程数与内核指标。
2. THE Telegraf_Agent SHALL 以 Monitor_Role 连接每个 PG 实例，单连接，`statement_timeout` 为 2 秒。
3. THE Telegraf_Agent SHALL 每 30 秒查询三个 outbox 的待处理数与最老记录年龄，输出 `xyuno_outbox_pending` 与 `xyuno_outbox_oldest_age_seconds`，以 `outbox` label 区分。
4. THE Telegraf_Agent SHALL 输出 `xyuno_dashboard_projection_pending`、`xyuno_frozen_moderation_pending`、`xyuno_result_unknown_pending`。
5. THE Telegraf_Agent SHALL 输出 `pg_stat_activity` 按 `state`、`wait_event_type`、`application_name` 的计数，以及 `pg_locks` 中 advisory 锁的等待数。
6. THE Telegraf_Agent SHALL 从 `pg_stat_statements` 只导出 queryid 级的耗时，不导出查询文本。
7. THE Monitor_Role SHALL 只拥有 `pg_monitor` 预置角色和指定表的 `SELECT`（或计数视图）权限，不能读取正文列。
8. THE Telegraf_Agent SHALL 经 `outputs.prometheus_client` 在内网地址 9273 端口暴露指标，要求 Basic auth，并只允许监控主机 IP 访问。
9. WHEN 某序列 60 秒未更新，THE Telegraf_Agent SHALL 从 `prometheus_client` 输出中移除该序列。

### Requirement 16: PG 活动快照

**User Story:** 作为开发人员，我希望每 5 秒有一份 PG 会话快照存进 Loki，这样再出现延迟离群时能看到当时数据库在等什么。

#### Acceptance Criteria

1. THE Telegraf_Agent SHALL 每 5 秒采集一次 PG_Activity_Snapshot。
2. THE PG_Activity_Snapshot SHALL 只包含 `pid`、`application_name`、`state`、`wait_event_type`、`wait_event`、`backend_type`、`xact_age`、`query_age` 字段。
3. THE PG_Activity_Snapshot SHALL 不包含 `query` 列。
4. THE Telegraf_Agent SHALL 只把 PG_Activity_Snapshot 写入 Loki，不输出为 Prometheus 指标。
5. THE Telegraf_Agent SHALL 为 PG_Activity_Snapshot 设置 `event_class=pg_activity`。

### Requirement 17: 监控栈与保留期

**User Story:** 作为运维人员，我希望监控栈独立部署、按数据类型设置保留期，停掉它不影响业务，这样监控可以单独升级或回滚。

#### Acceptance Criteria

1. THE Monitoring_Stack SHALL 以独立于业务 compose 的 compose 部署，包含 Prometheus、Alertmanager、Loki、Grafana。
2. THE Prometheus SHALL 每 15 秒抓取各 Metrics_Endpoint 与 Telegraf `prometheus_client`，超时 5 秒，凭据从文件读取。
3. THE Prometheus SHALL 保留原始样本 30 天。
4. THE Loki SHALL 按 Event_Class 设置保留期：`access` 14 天，`event` 30 天，`audit_related` 90 天，`pg_activity` 7 天，`plain` 14 天。
5. WHILE 监控栈全部停止，THE Api_Process SHALL 处理业务请求的成功率与 p95 与监控栈运行时一致。
6. THE Api_Process SHALL 不向监控主机主动发起任何连接。

### Requirement 18: 告警规则与路由

**User Story:** 作为运维人员，我希望关键故障有告警并集中显示在 Grafana，且本轮不外发，这样不会与现有站内告警流程冲突。

#### Acceptance Criteria

1. THE Prometheus SHALL 按设计文档 7.2 评估护栏延迟 SLO 的多窗口燃烧率告警，以 0.35 秒为边界、95% 为目标。
2. THE Prometheus SHALL 按设计文档 7.2 评估护栏可用性 SLO 的燃烧率告警，目标为 99.9%。
3. THE Prometheus SHALL 评估设计文档 7.3 中不依赖 V4 应用指标的全部告警规则。
4. THE Loki SHALL 通过 ruler 评估日志速率异常、`[REDACTED` 命中大于 0、主机 5 分钟无新日志三条告警。
5. THE Alertmanager SHALL 只配置 `null` receiver，不配置任何外发渠道。
6. THE Prometheus SHALL 不把告警写入业务库。
7. THE Moderation_Monitor SHALL 继续通过现有 `moderation_alert_scan` 任务与站内入口处理护栏持续不可用告警。

### Requirement 19: Grafana 看板与权限

**User Story:** 作为开发人员，我希望有预置的看板，能从指标尖峰找到同时段日志，再按关联 ID 查出整条链路，这样排障不用手写查询。

#### Acceptance Criteria

1. THE Grafana SHALL 预置 Prometheus 与 Loki 数据源和设计文档第 8 节的看板：总览、护栏、对话与 LLM、定时任务与积压、communication-node、PG、V4 网关、日志查询。
2. WHEN 用户在"日志查询"看板输入 Correlation_ID，THE Grafana SHALL 按时间列出所有进程中包含该 ID 的日志。
3. THE Grafana SHALL 让同一看板中的指标面板与日志面板共享时间范围和 `service`、`role` 变量。
4. THE Grafana SHALL 使用独立账号或独立 OIDC 应用，不复用业务管理凭据或用户 SK。
5. THE Grafana SHALL 默认给新用户 Viewer 角色，只允许 Editor 及以上角色使用 Explore。
6. THE Grafana SHALL 只在内网监听，经 VPN 或 SSH 隧道访问。

### Requirement 20: 业务行为不变与开销预算

**User Story:** 作为产品负责人，我希望加入监控后业务行为完全不变、护栏延迟几乎不受影响，这样不会为了监控牺牲 SLO。

#### Acceptance Criteria

1. WHILE 未设置任何监控环境变量，THE Api_Process SHALL 让现有测试全部通过，且 Access_Log 与改动前相比只多出需求 9 新增的字段。
2. THE Api_Process SHALL 保持所有业务流程、校验与调用顺序、事务边界、幂等、revision、分页、异步任务和结果未知处理不变。
3. WHILE Metrics_Endpoint 开启，THE Api_Process SHALL 使护栏生成前检测 p95 相对改动前的版本增加少于 5 ms。
4. WHILE Metrics_Endpoint 开启，THE Api_Process SHALL 使进程 CPU 相对改动前的版本增加少于 3%、RSS 增加少于 30 MB。
5. THE Api_Process SHALL 每个请求最多新增 1 条 Access_Log 和 2 条事件日志，不在循环中写日志。
6. THE Api_Process SHALL 在 Bun 1.4.4 下验证 `prom-client` 默认指标与 `AsyncLocalStorage` 跨 `await`、Express 5 中间件、`pg` 回调的传递，并把结果记录到 `docs/records/`。
7. IF `AsyncLocalStorage` 在 Bun 1.4.4 下不能可靠传递，THEN THE Api_Process SHALL 改为把 Correlation_ID 作为参数显式传给 Internal_Call_Site，不修改业务层接口。

### Requirement 21: V4 主机侧采集

**User Story:** 作为运维人员，我希望在不改 xyuno-v2 代码的前提下采集 V4 的日志、bridge 槽位和健康状态，这样 V4 在获得代码授权前也能被监控。

#### Acceptance Criteria

1. THE Telegraf_Agent SHALL 在 V4_Host 上以 `inputs.execd` 运行 `journalctl -f -o json`，读取 `xyuno-v4.service` 与 `xyuno-v4-lingxin.service` 的日志，并用 `--cursor-file` 记录位置。
2. THE Telegraf_Agent SHALL 在 V4_Host 上以只加入 `systemd-journal` 组的用户运行，不加入 `docker` 或 `sudo` 组。
3. THE Telegraf_Agent SHALL 从 pm2-runtime 的行前缀中解析出 `role` label。
4. THE Telegraf_Agent SHALL 抓取 cpp_bridge `/health`，输出设计文档 5.5 中列出的 `xyuno_bridge_*` gauge。
5. THE Telegraf_Agent SHALL 探测 gateway `/health/live` 与 `/health/ready`。
6. THE Telegraf_Agent SHALL 采集 V4_Host 的主机指标与 PG17 指标。
7. THE Deploy_Config SHALL 在 V4_Host 的 journald 中设置 `SystemMaxUse=4G`、`SystemMaxFileSize=256M`、`MaxRetentionSec=14day`。
8. THE Telegraf_Agent SHALL 不修改 xyuno-v2 仓库中的任何文件。
9. WHEN Telegraf_Agent 在 V4_Host 上被强制重启，THE Telegraf_Agent SHALL 使 Loki 中重启前后的日志行数与 journald 中的行数差异可度量，结果记录到 `docs/records/`。

### Requirement 22: 网络与凭据

**User Story:** 作为安全负责人，我希望所有监控端口只在内网按来源开放，凭据彼此独立且不进镜像和日志，这样监控不会成为新的攻击面。

#### Acceptance Criteria

1. THE Metrics_Endpoint、Telegraf `prometheus_client`、Loki、Prometheus、Alertmanager、Grafana SHALL 只监听回环或内网地址，不暴露公网。
2. THE Deploy_Config SHALL 让业务主机只对监控主机源地址开放 Metrics_Endpoint 端口与 9273 端口。
3. THE Deploy_Config SHALL 让 `/metrics` token、Telegraf Basic auth 口令、Loki 推送凭据、Monitor_Role 口令各自独立，以权限 0400 的文件挂载。
4. THE Deploy_Config SHALL 不把任何监控凭据写入镜像、compose 明文或日志。
5. THE Acceptance_Env SHALL 使用独立生成的凭据和隔离数据库，不复制生产凭据。
