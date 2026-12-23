# 监控设计：Prometheus 指标、Loki 日志与分布式 Tracing（2026-12-22）

本文给出 remake business 侧与 xyuno-v2（芯宇宙 V4）的统一监控方案。只做设计，不改代码。

路径约定：
- `api/` 指 `xyuno-backend/services/xinyuzhou-api/`。
- `comm/` 指 `xyuno-backend/services/communication-node/`。
- `sa/` 指 `xyuno-backend/services/service-admin-server/`。
- `v2/` 指 `/Users/markqin/xb-project/xyuno-v2/`。该仓库只读，本文中所有 `v2/` 的改动都是建议，实施需要该仓库另行授权。

数字分两类：带文件行号的是代码或已有记录中的事实；标"估算"的是推算，依据写在旁边。

修订记录：

- 2026-12-22：初版，采集端为 Grafana Alloy。
- 2026-12-23：组件定为 Prometheus + Alertmanager + Loki + Tempo + Grafana + Telegraf。采集端由 Alloy 改为 Telegraf；指标改为 Prometheus 直接拉取；应用 trace 直接发往 Tempo；取消 tail sampling。原因与影响见 2.2、2.6。夜莺（Nightingale）评估结论见 2.2。

---

## 1. 目标、非目标与范围

### 1.1 目标

1. 回答三类问题：现在哪里慢或在失败（指标），某个请求经过了哪些进程、每段花了多久（trace），出错时的上下文（日志）。
2. 让护栏 SLO（生成前检测 p95 ≤ 350 ms、失败 0，`docs/CAPACITY_REMEDIATION_PLAN_20261221.md:186`）可以在线上持续度量，并能定位类似那次 487 ms 的离群（同文件 `:384`，当时没有 `pg_stat_activity` 采样）。
3. 定时任务停滞、积压增长、连接池等待、供应商限流、结果未知增加时有告警。
4. 一个 trace_id 能串起 client → communication-node → business-admin/moderation → 阿里云，以及 V4 chat-server → gateway → bridge/供应商。

### 1.2 非目标

- 不替代 PG 中的审计、案件、计费、ModerationMonitor 节点快照等业务数据。Loki 不是审计存储。
- 不替换 business-admin 或 service-admin 中现有的节点监控、护栏监控页面。
- 不改变任何业务流程、校验与调用顺序、事务边界、幂等/revision、分页、异步任务、结果未知处理。
- 不因监控引入 cluster、PM2 多实例或第二个调度器。business-admin 唯一调度器约束不变。
- 不改 remake 侧的 C++ 网关和独立 Python 资源适配器。
- 本轮不外发告警（见 7.4）。

### 1.3 范围

| 系统 | 进程 | 端口（事实） | 依据 |
| --- | --- | --- | --- |
| remake | client-server（可多副本 client-a/b，共享 Client 库） | 公网经 nginx 18085；内部管理 listener 18089 | `api/src/runtime/server.ts:179,209` |
| remake | business-admin-server | 18087；case-archive 内部 listener 18090 | `server.ts:179,208` |
| remake | moderation（可选，默认不部署） | 18092 只回健康；护栏内部 listener 18091 | `server.ts:179,207`；`api/src/api/route-policy.ts:10` |
| remake | worker（`start:worker`） | 无 HTTP | `xyuno-backend/deploy/containers/compose.yaml:59-65` |
| remake | communication-node（每实例旁一个 mTLS 代理） | 业务方向 18091→18089、client→business→18090 | `comm/transport.mjs:45-52`，`comm/README.md` |
| remake | service-admin-server（Bun + Express） | 18086，`maxConnections=24` | `sa/src/runtime/main.ts:37`，`sa/src/runtime/server.ts:165` |
| V4 | player-web / player-server / admin-server / chat-server，pm2 每角色单 fork | 18084 / 18085 / 18086 / 18087 | `v2/deploy/pm2/ecosystem.config.cjs:4-14` |
| V4 | lingxin-gateway（C++，systemd，advisory lock 单实例） | 18082 | `v2/apps/gateway/src/main.cpp:35` |
| V4 | cpp_bridge（cpp-httplib） | 端口未确认 | `v2/libs/cpp_bridge/src/main.cpp:695` |
| V4 | Python webui 控制面 | 127.0.0.1:19090（绑定未直接确认） | 调研记录 |

外部依赖只做"调用方视角"的观测：PG（Client 库、Business 库、V4 的 PG17 5433）、阿里云内容安全、模型供应商、OSS、`WEBAPP2_UPSTREAM`、旧 Python 管理 `WEBAPP2_MANAGEMENT_URL`、V4 的 DashScope/Gemini/支付渠道。

---

## 2. 总体架构

### 2.1 选型

| 组件 | 作用 | 选择 |
| --- | --- | --- |
| 采集端 | 主机、容器、PG、nginx 指标；读 Docker 日志或 journald 写入 Loki；日志二次脱敏；抓 cpp_bridge `/health`；探测健康检查 | Telegraf，每台主机一个 |
| 指标存储 | 时序库 + 规则 + 告警 | Prometheus（直接拉取应用 `/metrics` 和 Telegraf 暴露的指标）+ Alertmanager |
| 日志存储 | 按少量 label 索引，正文压缩存储 | Loki，单二进制，文件系统存储 |
| Trace 存储 | 按 trace_id 查询 | Tempo，单二进制，本地存储；应用直接用 OTLP/HTTP 推送 |
| 展示 | 看板、Explore、log↔trace↔metric 跳转 | Grafana |
| 应用 SDK | 指标与 trace | `prom-client`（拉取）；`@opentelemetry/api` + `sdk-trace-base` + OTLP/HTTP exporter（手动插桩，见 6.1） |

数据流按类型分三条，互不依赖：

- **指标**：Prometheus 拉取。应用 `/metrics` 由 Prometheus 直接抓；主机、容器、PG、nginx、cpp_bridge 等由本机 Telegraf 采集后，经 `outputs.prometheus_client` 暴露一个端点，再由 Prometheus 抓。
- **日志**：应用写 stdout → Docker json-file 或 journald → 本机 Telegraf 读取、解析、脱敏 → `outputs.loki` 推到 Loki。
- **trace**：应用 SDK 批量发 OTLP/HTTP 到监控主机上的 Tempo，不经 Telegraf。

Telegraf 替代了原方案中 Alloy、node_exporter、postgres_exporter、sql_exporter、json_exporter、nginx-prometheus-exporter、blackbox_exporter、cAdvisor 的职责。每台主机只多一个进程。

### 2.2 备选与取舍

| 备选 | 优点 | 不选的原因 |
| --- | --- | --- |
| Jaeger 代替 Tempo | 搜索界面成熟，按 tag 查询方便 | 需要 Elasticsearch/Cassandra 或 Badger 存储，单机运维比 Tempo 重；与 Loki/Prometheus 的 exemplar、derived field 联动要额外配置。Tempo 只要对象存储或本地目录，且支持 TraceQL 和 metrics-generator |
| 不做 trace，只在日志里带 trace_id | 最轻，不需要 OTel SDK | 可以按 trace_id 在 Loki 里查出一轮对话经过的所有进程，但没有瀑布图，也看不到进程内各段（取连接、advisory 锁、供应商调用）的耗时。本方案 P0 就是这一档，P1 再加 Tempo，两档的 trace_id 通用 |
| Grafana Alloy 代替 Telegraf（初版选择） | 一个进程覆盖指标、日志、OTLP；原生读 journald；脱敏 pipeline 写法直观；支持 tail sampling | 用户指定 Telegraf。Telegraf 的代价见 2.6：journald 需经 `journalctl` 中转；写入 Loki 的行是 logfmt 而非原 JSON；收到的 span 会转成行协议，不能原样转给 Tempo，所以 trace 改为应用直发 |
| OTel Collector contrib | 社区组件多，tail sampling 成熟 | 本方案取消了 tail sampling（6.3），不再需要。将来若要按错误/慢保留 trace，可在监控主机上单独加一个 Collector，应用侧只改 OTLP 地址 |
| 夜莺（Nightingale） | 告警规则管理、业务组分权、事件流水线、国内通知渠道（飞书/钉钉/企业微信）、中文界面 | 它是告警引擎加看板，不存数据，不存 trace，后端仍需 Prometheus 与 Loki；还额外依赖 MySQL 与 Redis。本轮不外发告警（7.4），它的主要优势用不上。以后需要外发和告警分派时，可用它替换 Alertmanager，指标与日志后端不变 |
| Prometheus 经 remote write 接收（初版） | 业务主机无需开放入站端口 | 经 Telegraf 中转会丢失 `up`、staleness 标记和 exemplar，"实例 down"告警和 metrics→trace 跳转都要另想办法。改为 Prometheus 直接拉取，代价是业务主机对监控主机开放内网抓取端口（9.1） |
| 托管服务（Grafana Cloud、阿里云 SLS/ARMS） | 免运维 | 日志含 admin_id、tenant_id，出境或第三方存储需要合规决定；列为待决项 11.7 |

### 2.3 部署拓扑

```mermaid
flowchart LR
  subgraph HostClient["Client 主机（Docker compose）"]
    CA[client-a] -- stdout --> DJ[(json-file)]
    CB[client-b] -- stdout --> DJ
    CN1[communication-node] -- stdout --> DJ
    DJ -- "Docker API 读日志" --> TG1[Telegraf]
  end
  subgraph HostBiz["Business 主机（Docker compose）"]
    BA[business-admin] -- stdout --> DJ2[(json-file)]
    SA[service-admin] -- stdout --> DJ2
    CN2[communication-node] -- stdout --> DJ2
    DJ2 --> TG2[Telegraf]
    PGB[(Client/Business PG)] -. "只读角色" .-> TG2
  end
  subgraph HostV4["V4 ECS（systemd + journald）"]
    PM[pm2 四角色] -- journald --> TG3[Telegraf]
    GW[lingxin-gateway] -- journald --> TG3
    BR[cpp_bridge /health] -- "inputs.http" --> TG3
  end
  subgraph Mon["监控主机（内网）"]
    P[Prometheus + Alertmanager]
    L[Loki]
    T[Tempo]
    G[Grafana]
  end
  P -- "拉取 应用 /metrics :9464+、Telegraf :9273（内网，Bearer/Basic）" --> HostClient & HostBiz & HostV4
  TG1 & TG2 & TG3 -- "loki push（内网）" --> L
  CA & CB & BA & PM -- "OTLP/HTTP :4318（内网，P1 起）" --> T
```

要点：

- 指标是监控主机向业务主机拉取；日志和 trace 是业务主机向监控主机推送。全部走内网或 WireGuard，不经公网。
- 业务主机只对监控主机的源地址开放两类入站端口：应用 `/metrics`（9464 起，每个进程一个）和 Telegraf 的 `prometheus_client`（9273）。由安全组或主机防火墙按源 IP 限制，端点本身再要求凭据（5.3、9.1）。
- trace 推送跨主机。导出在后台批量进行，Tempo 不可用或网络中断时直接丢弃（6.2），不影响请求。
- 监控主机不与业务 PG 同机，避免 Prometheus 压缩和 Loki 写入抢磁盘 IO。

#### Docker compose 部署（remake）

现状：`xyuno-backend/deploy/containers/compose.yaml` 无 `logging`、无 `healthcheck`；`nginx.conf` 无 `log_format`、无 `$request_id`。`deploy/versions/compose.v1.yaml:117` 只给 service-admin 配了 healthcheck，`deploy/versions/web/nginx.conf:7` 把 access_log 写 stdout。

建议：

1. 每个服务加 `logging: {driver: json-file, options: {max-size: "50m", max-file: "5", tag: "{{.Name}}"}}`。单容器最多 250 MB，防止 Docker 默认不轮转写满磁盘。
2. 增加 `telegraf` 服务。`inputs.docker_log` 与 `inputs.docker` 经 Docker Engine API 读日志和容器指标，需要访问 Docker socket。socket 只读挂载仍等于完整 API 权限，建议前置一个只放行 `GET /containers/*` 与 `/containers/*/logs` 的 socket 代理（如 docker-socket-proxy），Telegraf 只连代理，见 9.3。
3. Telegraf 挂载一个可写卷保存 `statefile`（2.6），用于重启后从上次位置继续读日志。
4. 应用 `/metrics` 只发布到宿主机内网地址：`ports: ["${XYUNO_HOST_INTERNAL_IP}:9464:9464"]`。client-a/b 用不同宿主端口（9464、9465）。不发布到 `0.0.0.0`。
5. Telegraf `prometheus_client` 的 9273 同样只发布到内网地址。
6. 应用的 OTLP 导出地址指向监控主机 Tempo 的内网地址（P1 起），compose 内不需要监听 4318。

#### systemd + journald 部署（V4）

现状：`v2/deploy/native/xyuno-v4.service` 通过 `pm2-runtime` 前台运行，输出进 journald；无 journald 大小限制配置。

建议（需 V4 仓库授权）：

1. `/etc/systemd/journald.conf.d/xyuno.conf`：`SystemMaxUse=4G`、`SystemMaxFileSize=256M`、`MaxRetentionSec=14day`。Loki 是长期副本，本机 journald 只做缓冲。
2. Telegraf 以 systemd 服务运行（用户 `telegraf`，加入 `systemd-journal` 组以读取 journal）。Telegraf 没有原生 journald 输入，用 `inputs.execd` 常驻运行 `journalctl -f -o json -u xyuno-v4.service -u xyuno-v4-lingxin.service --cursor-file=...`，配置见 2.6。pm2-runtime 默认给每行加进程名前缀，Telegraf 用 `processors.regex` 拆出 `role`。
3. 各角色 `/metrics` 监听本机内网网卡地址的 9464-9467（不监听 `0.0.0.0`），安全组只放行监控主机。
4. 应用 OTLP 导出地址指向监控主机 Tempo（P1 起）。

### 2.4 存储与保留期

| 数据 | 保留 | 理由 |
| --- | --- | --- |
| Prometheus 原始样本（15 s 抓取） | 30 天 | 覆盖月度 SLO 窗口 |
| Prometheus 降采样 | 不做（P2 再评估 Thanos/Mimir） | 当前规模不需要 |
| Loki：access（`event=api_access`、nginx） | 14 天 | 排障窗口 |
| Loki：业务事件与错误（`level>=warn`、`guardrail.*`、`background_failure`、`generation.*`） | 30 天 | 跨周回溯 |
| Loki：与审计相关的运行事件（`audit_retention*`、权限拒绝、communication-node 未授权调用） | 90 天 | 用于对照审计；正式审计仍在 PG |
| Tempo | 7 天 | trace 用于近期排障 |

Loki 按 stream 设置保留：`retention_stream` 以 `event_class` label 区分（见 4.4）。

### 2.5 资源估算（数量级，全部为估算）

依据：设计值每日对话轮次约 105 万、护栏 105 次/秒（`docs/CAPACITY_TARGETS_20261221.md:31,33`）。

- **日志量**：每轮 1 条 client access + 3 条护栏内部 listener access（`api/src/api/security-audit/moderation-listener.ts:20` 已挂 access log）+ 2 条 communication-node 转发日志（P0 新增）+ 若干业务事件，按 10 条/轮、每条 400 B 计，约 4 GB/天原始。Loki 压缩比按 8-10 倍，落盘约 0.5 GB/天，14-30 天约 10 GB。现行口径 17 万轮/天约为其 1/6。
- **指标序列**：HTTP 直方图 `api_id` 实际命中的路由按 150 条、`status_class` 3 个、bucket 14 个，单进程约 6,300 条；全部进程合计约 3-5 万条活跃序列。Prometheus 内存约 3 KB/序列，约 150 MB；落盘约 1.5 B/样本，5 万序列 15 s 抓取约 0.4 GB/天，30 天约 13 GB。
- **Trace**：每轮约 12-15 个 span，P1 头部采样 10%，约 1,500 万 span/天 × 10% × 300 B ≈ 0.5 GB/天，7 天约 3.5 GB。
- **监控主机**：4 vCPU、8 GB 内存、100 GB SSD 足够上述三者加 Grafana，留 2 倍余量。
- **Telegraf**：每台主机约 0.1-0.3 核、50-150 MB 内存，外加内存中的输出缓冲（`metric_buffer_limit`，见 2.6）。

### 2.6 Telegraf 配置要点

Telegraf 用 TOML 配置。下面是每类主机共用的骨架，部署时放在 `deploy/observability/telegraf/`，按主机拆成 `common.conf` 加 `client.conf`/`business.conf`/`v4.conf`。凭据一律从文件读取（`@{secretstore:...}` 或环境变量指向 `*_FILE`），不写进配置。

#### agent 与状态

```toml
[agent]
  interval = "15s"
  flush_interval = "5s"
  metric_batch_size = 1000
  metric_buffer_limit = 50000          # 约 50 MB 上限；Loki 不可用时超出部分丢弃最旧数据
  statefile = "/var/lib/telegraf/state.json"
  omit_hostname = false
```

- `statefile` 让 `docker_log` 重启后从上次处理的时间戳继续读（[docker_log 文档](https://docs.influxdata.com/telegraf/v1/input-plugins/docker_log/)）。
- 已知问题：state 文件读写失败时 Telegraf 会停止采集（[influxdata/telegraf#14681](https://github.com/influxdata/telegraf/issues/14681)）。state 目录必须是可写的持久卷，且"Telegraf 无数据"本身要有告警（7.3 监控自身）。

#### 日志：读取

```toml
# Docker 主机
[[inputs.docker_log]]
  endpoint = "tcp://docker-socket-proxy:2375"
  container_name_include = ["xyuno-*"]
  docker_label_include = ["com.docker.compose.service"]
  from_beginning = false
  source_tag = false                    # 不输出容器 ID，避免高基数
  name_override = "app_log"

# V4 主机
[[inputs.execd]]
  command = ["journalctl", "-f", "-o", "json",
             "--output-fields=MESSAGE,PRIORITY,_SYSTEMD_UNIT,_PID",
             "-u", "xyuno-v4.service", "-u", "xyuno-v4-lingxin.service",
             "--cursor-file=/var/lib/telegraf/journal.cursor"]
  signal = "none"
  restart_delay = "10s"
  data_format = "json_v2"
  name_override = "app_log"
  # json_v2 把 MESSAGE 取为 message 字段，_SYSTEMD_UNIT 取为 unit tag
```

`journalctl --cursor-file` 在进程正常退出时写回位置。Telegraf 被强杀时可能从旧位置重读，产生重复行。Loki 对同一 stream 内时间戳和内容都相同的行会去重，重复的影响有限。上线前要在 V4 主机实测重启前后的行数。

#### 日志：解析、脱敏、分类

处理顺序用 `order` 固定：

1. `processors.regex`（order=1）：在 `message` 字段上做 4.5 列出的替换规则。
2. `processors.starlark`（order=2）：`message` 超过 16 KB 的整行丢弃，同时输出一条 `xyuno_log_dropped` 计数指标。
   - 脱敏命中不在 Telegraf 内计数。第 1 步的替换值统一含 `[REDACTED`，应用自身不写这个标记（应用侧做法是不写敏感字段，而不是打码），所以在 Loki 中用 `count_over_time({env="prod"} |= "[REDACTED" [5m])` 统计命中，由 Loki ruler 告警（7.3）。
3. `processors.parser`（order=3）：`parse_fields = ["message"]`、`data_format = "json"`、`drop_original = false`、`merge = "override"`。JSON 行展开为字段；非 JSON 行保留原 `message`。
4. `processors.starlark`（order=4）：
   - 计算 `event_class`（`access`/`event`/`audit_related`/`plain`，规则见 4.4）和缺省 `level`（规则见 4.2）。
   - 把 `service`、`role`、`level`、`event_class` 从字段转为 tag，作为 Loki label。
5. 计数类指标用 `namepass = ["xyuno_log_*"]` 只发往 `prometheus_client`；`app_log` 只发往 Loki。

#### 日志：写入 Loki

```toml
[[outputs.loki]]
  namepass = ["app_log", "pg_activity"]
  domain = "http://<监控主机内网>:3100"
  gzip_request = true
  taginclude = ["env", "host", "service", "role", "container_name", "unit", "level", "event_class"]
  # 只有这些 tag 成为 Loki label，与 4.4 白名单一致
```

`outputs.loki` 把指标名和 tag 作为 label，把所有字段写成 `key="value"` 形式的 logfmt 行（[loki 输出文档](https://github.com/influxdata/telegraf/blob/master/plugins/outputs/loki/README.md)）。因此：

- Loki 中存的是 logfmt，不是应用写出的原始 JSON。LogQL 用 `| logfmt` 解析，不用 `| json`。
- 嵌套 JSON（如 `failure.name`）被 json 解析器展平成 `failure_name` 等字段。
- 原始 JSON 行不额外保留，避免日志量翻倍。需要原文时看本机 json-file 或 journald（保留期内）。
- 指标名会成为 `__name` label，取值只有 `app_log`、`pg_activity` 两个，不构成高基数。

#### 指标：主机、容器、PG、nginx、健康检查

| 原方案组件 | Telegraf 插件 | 说明 |
| --- | --- | --- |
| node_exporter | `cpu`、`mem`、`disk`、`diskio`、`net`、`netstat`、`system`、`processes`、`kernel` | 指标名为 `cpu_usage_idle`、`disk_used_percent` 等，告警按此命名 |
| cAdvisor | `docker` | 与 `docker_log` 共用 socket 代理 |
| postgres_exporter | `postgresql`（`pg_stat_database`、`pg_stat_bgwriter`） | 只读角色，单连接 |
| sql_exporter、`pg_stat_activity` 采样 | `postgresql_extensible` | 自定义查询见 5.5"积压"和"基础设施"；每条查询单独设 `interval` |
| nginx-prometheus-exporter | `nginx`（读 `stub_status`） | |
| json_exporter（cpp_bridge） | `http` + `data_format = "json_v2"` | 抓 `/health`，输出 `xyuno_bridge_*` |
| blackbox_exporter | `http_response` | 探测 `/healthz`、gateway `/health/live|ready`；`/readyz` 间隔 ≥ 60 s |

```toml
[[outputs.prometheus_client]]
  listen = "${HOST_INTERNAL_IP}:9273"
  metric_version = 2
  basic_username = "prometheus"
  basic_password = "@{secretstore:prom_scrape_password}"
  ip_range = ["<监控主机内网 IP>/32"]
  namedrop = ["app_log", "pg_activity"]
  expiration_interval = "60s"
```

`expiration_interval` 让停止上报的序列在 60 s 后消失，避免已删除容器的指标一直挂在端点上。

#### 自监控

开启 `inputs.internal`。关注 `internal_write_metrics_dropped`（输出缓冲满丢弃）、`internal_write_errors`（写 Loki 失败）、`internal_gather_errors`（采集失败），用于 7.3"监控自身"告警。

---

## 3. 统一关联模型

### 3.1 传播格式

- 使用 W3C `traceparent` / `tracestate`。不引入 B3 或自定义头。
- `trace_id` 32 hex，`span_id` 16 hex。日志字段用小写 hex 原样记录。
- `tracestate` 只透传，不写入业务信息。

### 3.2 可信边界

| 入口 | 处理 |
| --- | --- |
| 公网 nginx（V1 `deploy/versions/web/*.conf`、remake `deploy/containers/nginx.conf`、V4 Caddy/edge） | 清除 `traceparent`、`tracestate`（`proxy_set_header traceparent "";`）。应用对公网 listener 一律新建根 trace，不接受、也不 link 浏览器带来的 trace 头 |
| client 18085、business-admin 18087、service-admin 18086、V4 18084 | 配置为"不信任入站 trace"，忽略头部，新建根 span |
| 内部 listener 18089 / 18090 / 18091 | 只能经 communication-node（已验证 mTLS 对端）或本机回环到达，接受入站 `traceparent` 作为父 span |
| communication-node 接收端 | mTLS 验证通过后才转发；未通过的连接不产生下游请求，因此不需要额外校验 trace 头 |
| V4 gateway `/internal/v1/*` | 只接受回环来源，接受 `traceparent` |

内部 listener 上 access log 中间件先于 Bearer 校验执行（例如 `api/src/api/review-http.ts:174` 先 `accessLog`，`:175` 起才校验 Bearer）。这意味着一个带伪造 `traceparent` 的未授权请求也会生成一个挂在伪造父节点下的 span。影响只是污染一条 trace，且该请求本身会被 401 拒绝。设计上接受这一点，不为此调整中间件顺序。

### 3.3 request_id 与 trace_id

- 现有 `request_id`（每请求 `randomUUID()`，`api/src/api/middleware/access-log.ts:26`）保持不变，继续回写 `X-Request-Id`。不把它改成 trace_id，也不读取入站 `X-Request-Id`。
- 新增字段 `trace_id`、`span_id` 与 `request_id` 并列记录。一个 trace 内每一跳各有自己的 request_id。
- `request_id` 用于用户和运营报障时对号（响应头可见）；`trace_id` 用于跨进程拼接。

### 3.4 现有标识映射

| 现有标识 | 位置 | 含义 | 在监控中的处理 |
| --- | --- | --- | --- |
| `X-Request-Id`（响应头）/ `request_id` | `api/src/api/middleware/access-log.ts:26,31,43` | 本进程本次 HTTP 请求 ID | 日志字段原样保留；span attribute `xyuno.request_id` |
| `X-Parent-Request-Id` / `parent_request_id` | 发送 `api/src/api/review-http.ts:133`；接收 `:181-182`（只接受 36 位 UUID 形态） | business-admin → client 管理调用时上游的 request_id | 保留。有 trace 后它与父 span 的 `xyuno.request_id` 一致，可用于核对 |
| `Idempotency-Key` | `review-http.ts:134`；`router.ts` 中代码变量名 `requestId` | 业务幂等键，与日志 request_id 不同 | 不记原值。日志/span 只记 `idempotency_key_hash` = SHA-256 前 16 hex。用于找同一业务请求的多次重试 |
| `supplierRequestId` | `api/src/infrastructure/inference/provider-transport.ts:37` | 供应商响应头 `x-request-id` | 日志字段 `supplier_request_id`、span attribute `xyuno.supplier_request_id`。供应商工单时使用 |
| `X-Auth-Request-Id`（V4） | `v2/packages/server-runtime/auth/diagnostics.mjs:8-11` | 认证请求 16 hex，接受入站同格式值 | 保留，日志中与 trace_id 并列。它接受入站值，只做对号用，不作为信任依据 |
| gateway `X-Request-ID` | `v2/apps/gateway/src/server.cpp:413,443` | gateway 逻辑请求 ID（`logical_id_` 或 uuid） | gateway 日志里已有 `request=`（`service.cpp:869`）。P1 加 `trace_id=` |
| gateway WS 事件 `request_id`、`parent_request_id`、`billing_purpose` | gateway WS 协议 | 每次推理的逻辑 ID 和上级 ID | V4 chat-server 在 span 上记 `xyuno.gateway_request_id` |
| cpp_bridge `request_id=` | `v2/libs/cpp_bridge/src/main.cpp:1086-1093` | 取自响应头 `X-Request-ID` | 不改 C++，Telegraf `processors.regex` 解析为日志字段 |
| `X-Xyuno-Peer-Node` | `comm/transport.mjs:54`；接收端删除并按 mTLS 对端重写 | 发送方节点 ID | span attribute `xyuno.peer_node`；日志字段 `peer_node` |
| `reply.timing` 的 `ref` | `v2/apps/chat-server/src/modules/agent/reply-timing.mjs` | request_id 的 SHA-256 截断 | 保留现状；P1 后由 span 代替分阶段计时，开关仍默认关 |

### 3.5 communication-node

事实：`comm/transport.mjs:57-69` 的 `headers()` 透传所有非逐跳头，只去掉 `x-forwarded-*`、`forwarded`、`x-real-ip`、`x-ssl-*` 和节点头。因此 `traceparent` 今天就会原样过两跳代理。communication-node 无 `package.json`，不依赖第三方包。

设计：

- **P0**：不改头部。新增每次转发一行 JSON 日志 `event=comm.forward`，字段：`trace_id`（从入站 `traceparent` 解析，非法则为空）、`direction`、`method`、`path_label`（白名单路由名，参照 `transport.mjs:45-52` 的 `route()`，未命中记 `other`）、`peer_node`、`status`、`outcome`（`completed`/`upstream_error`/`timeout`/`aborted`/`forbidden`/`not_admitted`）、`duration_ms`。不读正文、不记查询串、不记任何头部值。此时 trace 树中 business 侧 span 的父节点直接是 client 侧的出站 span，代理耗时通过 `comm.forward` 日志按 trace_id 查到。
- **P1**：communication-node 为每次转发生成一个 span（发送端 `comm.forward.out`，接收端 `comm.forward.in`），用新 span_id 改写 `traceparent` 后再转发。导出用一个约 100 行的无依赖 OTLP/HTTP JSON 批量发送器：内存队列上限 1,024 个 span，满了丢弃并计数，5 s 一批，发送失败不重试。是否允许给 communication-node 加 OTel 依赖作为替代，列为待决项。
- 超时与结果未知：沿用现有行为，超时销毁连接、不重发（`comm/README.md` "运行顺序"第 5 步之后段落）。span 只记录 `outcome=timeout`，不改变状态码与重试。
- 现有纯文本 `console.error(... error.message)`（`comm/controller.mjs:134,162,170`、`comm/transport.mjs:187`）可能带出对端地址或 TLS 细节。P0 改为 JSON `event=comm.control_*`，只记 `error.code`（白名单正则 `^[A-Z0-9_]{1,64}$`）和 `error.name`，不记 message，与 `failure-diagnostic.ts` 的策略一致。

### 3.6 WebSocket 与每轮对话

- 不为 WS 连接建一个长 span。连接可能持续数小时，长 span 在 Tempo 中无法完整展示，也会占住内存。
- 每条入站消息或每轮对话一个根 trace（`ws.message` 或 `chat.turn`）。连接用 attribute `xyuno.ws.connection_id`（连接建立时生成的随机 16 hex，不是账号 ID）。
- 连接建立和关闭各一条日志：`event=ws.open` / `ws.close`，记 `connection_id`、`path_label`、`close_code`、持续时长。拒绝时 `event=ws.rejected`，记原因类别（例如 V4 `socket.mjs:410` 的 256 上限、`1013 Input too fast`、`1008 Authorization failed`）。
- 同一连接上的多轮对话通过 `connection_id` 在 Tempo 中检索，不做 span link，减少 SDK 用法。

### 3.7 进程内与异步边界

| 边界 | 方式 |
| --- | --- |
| V4 Node IPC worker pool | 主进程发给 worker 的任务消息信封增加可选字段 `tp`（traceparent 字符串）。worker 以其为父 span。heartbeat（每 1 s）不带 trace。需 V4 授权 |
| PG LISTEN/NOTIFY（V4） | 不改 payload 格式。消费方新建根 span，记录 `xyuno.notify.channel` 和业务对象 ID（若 payload 已有）。需要时按对象 ID 在日志中关联 |
| outbox（`case_archive_outbox`、`client_reporting_outbox`、`moderation_unavailable_outbox`） | P0/P1 不改表结构。入队处日志记 `outbox`、`outbox_id`、`trace_id`；投递任务按批次新建根 span，日志同样记 `outbox_id`。通过 Loki 按 `outbox_id` 拼接。P2 视需要再评估是否加 `trace_parent` 列，加列属于 schema 变更，需单独批准 |
| business-admin 定时任务 | 每次 tick 实际执行（未被 in-flight 跳过）时新建根 span `job.<name>`。空转 tick 只计指标不建 span，见 6.4 |
| UserSync 拉取（business 经 mTLS 拉 client） | 每批一个根 span，HTTP 出站注入 `traceparent` |

### 3.8 C++ gateway 与 cpp_bridge（V4，需授权）

- **P1**：gateway 在 `/internal/v1/inference`、`/internal/v1/external/*`、WS `/gateway/v1/ws` 升级请求上读取 `traceparent`，只做两件事：日志行追加 `trace_id=<32hex>`（`service.cpp:869-873` 现有 key=value 格式不变，只多一个字段），向 cpp_bridge 的内部调用原样附带该头。gateway 不生成 span。
- **P2**：评估 opentelemetry-cpp（OTLP/HTTP exporter，BatchSpanProcessor）。gateway 是 advisory lock 761489301 的单实例进程（`main.cpp:35`），任何改动都要验证不影响启动时把 running 的 `gw_requests` 标为 `request_state_unknown` 并结算的流程（`service.cpp:111`）。
- cpp_bridge 不改代码。指标由 Telegraf `inputs.http` 抓 `/health`（`main.cpp:695-741`），日志由 Telegraf 解析 `METHOD path -> status request_id=`。

### 3.9 不向外部发送 trace 头

所有对外部供应商（阿里云内容安全、DashScope/Qwen、Gemini、OSS、STS、DirectMail、微信支付、支付宝、旧 Python 管理端）的请求不注入 `traceparent`。手动插桩下只在内部调用点（`review-http.ts` 的 `sendAdmin`、`inference-moderation.ts` 的护栏 POST、case delivery、UserSync）显式注入，默认不注入。V4 若用自动插桩，用 `ignoreOutgoingRequestHook` / undici `ignoreRequestHook` 对白名单以外的主机不建 span、不注入。

---

## 4. 日志规范（Loki）

### 4.1 统一字段

所有新日志为单行 JSON，写 stdout（错误写 stderr 也可，Docker 与 journald 两路都会被 Telegraf 读到）。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `ts` | 是 | ISO 8601 UTC，日志写出时刻 |
| `level` | 是 | `debug`/`info`/`warn`/`error` |
| `service` | 是 | 例如 `client-server`、`business-admin-server`、`communication-node`、`v4-chat-server` |
| `role` | 是 | `client`/`business-admin`/`moderation`/`service-admin`/`worker`/V4 角色名 |
| `env` | 是 | `prod`/`staging`/`local`，来自部署变量 |
| `instance` | 是 | 容器名或 `hostname:pid`，不含 IP |
| `event` | 是 | 点分小写，`^[a-z][a-z0-9_.]{0,63}$` |
| `trace_id`、`span_id` | 有上下文时 | 小写 hex |
| `request_id` | HTTP 请求内 | 见 3.3 |
| `outcome` | 结果类事件 | 有限枚举 |
| `code` | 失败时 | 业务错误码或白名单 code |
| `failure` | 5xx 时 | `failureDiagnostic()` 输出，原样保留 |
| `duration_ms` | 计时事件 | 两位小数 |
| `admin_id`、`admin_role`、`tenant_id` | 管理请求 | 沿用现有 access log 字段 |

### 4.2 level 规则

- `error`：5xx、后台任务失败（`background_failure`）、结果未知（`*_result_unknown`）、导出器持续失败。
- `warn`：降级路径（`dashboard_index_fallback`、`ingest_metrics_batch_fallback`）、429、communication-node 未授权调用（`transport.mjs:78`）、重试。
- `info`：access、任务完成、状态变化。
- `debug`：默认不输出。

现有日志没有 level 字段。Telegraf（2.6 第 4 步）按规则补：`api_access` 按 `outcome` 映射（`server_error`→error，`client_error`/`aborted`→info，其余 info）；`background_failure`→error；`*_fallback`→warn；其余 info。应用侧补齐后，以应用值为准。

### 4.3 api_access 的兼容扩展

现有字段（`access-log.ts:40-47`）不改名、不删、不改含义：`event`、`service`、`timestamp`（请求开始时间）、`parent_request_id`、`request_id`、`api_id`、`method`、`status`、`outcome`、`admin_id`/`admin_role`/`tenant_id`、`failure`、`duration_ms`。

只追加：`level`、`ts`（写出时刻，与 `timestamp` 并存）、`role`、`env`、`instance`、`trace_id`、`span_id`、`idempotency_key_hash`（有则记）、`peer_node`（内部 listener 上由 `X-Xyuno-Peer-Node` 得到）。

已核实：access log 不只挂在公网 listener。`api/src/api/http-app.ts:18`（client、business-admin 公网）、`review-http.ts:174`（client 内部 18089）、`api/src/api/cases/archive-listener.ts:41`（business-admin 内部 18090）、`moderation-listener.ts:20`（护栏内部 listener）都已调用 `accessLog()`。其中后两者的 `service` 固定为 `business-admin-server`，即使运行在 moderation 角色。扩展后用 `role` 字段区分，不改 `service` 原值。

未覆盖：moderation 角色 18092 公网入口（只回健康）、service-admin-server、worker。service-admin-server 在 P0 补同格式 access log（`api_id` 用 service-admin 自己的路由白名单），worker 无 HTTP，只记任务事件。

健康检查（`/healthz`、`/readyz`、`/app2-api/health`，`api/src/api/middleware/http-request.ts:66-76`）在 `prepareHttpRequest` 中直接返回，是否进入 access log 取决于中间件顺序；不改顺序。抓取方不得高频访问 `/readyz`，因为它每次新建 PG 连接（见 5.3）。

### 4.4 Loki label

允许的 stream label（白名单，由 `outputs.loki` 的 `taginclude` 强制，其余一律进 logfmt 正文）：

| label | 取值数量 |
| --- | --- |
| `env` | 3 |
| `host` | 主机数 |
| `service` | 约 12 |
| `role` | 约 10 |
| `container_name`（Docker）或 `unit`（journald） | 每主机 < 15 |
| `level` | 4 |
| `event_class` | `access`/`event`/`audit_related`/`plain`，用于保留期 |
| `__name` | `app_log`、`pg_activity`（Telegraf 自动添加） |

`event_class` 的判定（2.6 第 4 步，按顺序取第一个命中）：

1. 行不是 JSON → `plain`。
2. `event` 以 `audit_retention` 开头，或 `comm.forward` 且 `outcome=forbidden`，或 `api_access` 且 `status` 为 401/403 → `audit_related`。
3. `event` 为 `api_access` 或 `comm.forward`，或来自 nginx access log → `access`。
4. 其余 → `event`。

禁止作为 label：`trace_id`、`request_id`、`tenant_id`、`admin_id`、`account_id`、`api_id`、`status`、`path`、`model`、`event`。这些用 LogQL `| logfmt | api_id="..."` 过滤（Telegraf 写入的是 logfmt，见 2.6）。Loki 的高基数 label 会让 stream 数爆炸，查询和写入都会变慢。

### 4.5 敏感字段

应用侧禁止写入：prompt、对话正文、作品正文、审核原文、SQL 文本与参数、`Authorization`、`Cookie`、`Set-Cookie`、SK、token、签名 URL（含 `Signature=`、`X-Amz-`、`OSSAccessKeyId`、`Expires=` 的查询串）、私钥/证书内容、手机号、邮箱、身份证号、支付账号、原始 Error.message、完整 stack。

错误一律走 `api/src/api/middleware/failure-diagnostic.ts:3-24` 的方式：只记 `Error.name`（`^[A-Za-z][A-Za-z0-9_]{0,63}$`）、受限 `code`（`^[A-Za-z0-9_]{1,64}$`）、最多 5 个源码位置，不记 message。原因写在该文件第 1-2 行：Drizzle 的 message 含 SQL 和绑定参数。新增日志点复用这个函数，不另写一套。

已发现的现存风险（只记录，修改需按各自仓库授权）：

- V4 `input_moderation.client_report`（`v2/apps/player-server/src/modules/auth/moderation-report.mjs:47`）记录 `account_id` 和整个 `segments`。`segments` 不含用户原文，但含 `labels[].description`（供应商返回的描述，截到 160 字符，`:26`）、命中位置 `positions` 和供应商 `requestId`。建议改为只记 `segments` 数量、`riskLevel` 汇总和 label 名称，`account_id` 改为不记或记哈希。
- communication-node `error.message`，见 3.5。

采集端兜底（Telegraf `processors.regex` 与 `processors.starlark`，应用侧规范之外的第二道，配置位置见 2.6）：

`processors.regex` 使用 Go 的 RE2 语法，不支持后行断言（`(?<!...)`），下列规则已按 RE2 写法给出，替换值引用分组用 `${1}`。所有替换值都以 `[REDACTED` 开头，便于在 Loki 中统计命中。

1. `(?i)(authorization|cookie|x-api-key)["']?\s*[:=]\s*["']?[^"',}\s]+` → `${1}=[REDACTED]`。
2. `(?i)bearer\s+[A-Za-z0-9._~+/=-]{8,}` → `Bearer [REDACTED]`。
3. `(?i)([?&](signature|x-amz-[a-z-]+|ossaccesskeyid|security-token|expires|token|sk)=)[^&\s"]*` → `${1}[REDACTED]`。
4. 中国大陆手机号 `(^|[^0-9])1[3-9][0-9]{9}([^0-9]|$)` → `${1}[REDACTED_PHONE]${2}`。
5. `-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----` → `[REDACTED_KEY]`。
6. 单行超过 16 KB 的直接丢弃并计数（`xyuno_log_dropped`，`processors.starlark`），超长行多半是误打印的正文。
7. 命中次数用 Loki ruler 统计 `[REDACTED` 出现次数，大于 0 时告警（见 7.3），说明应用侧有漏网，需要回到代码修。

规则 1-5 要用一组已知样本（含真实格式的 Bearer、签名 URL、手机号、PEM 头尾，以及不应命中的普通数字串和 trace_id）做回归：用一份只含 `inputs.file`、同一组 processors 和 `outputs.file` 的测试配置运行 `telegraf --once`，比对输出。样本放在 `deploy/observability/telegraf/testdata/`，不含任何真实凭据。

### 4.6 纯文本日志迁移优先级

| 优先级 | 日志 | 原因 |
| --- | --- | --- |
| 1 | communication-node `console.warn/error`（`comm/transport.mjs:78,187`，`comm/controller.mjs:134,162,170`） | 护栏链路必经；含 error.message |
| 2 | business-admin `background_failure` 等 JSON event | 已是 JSON，只补 `level`、`ts`、`trace_id` |
| 3 | `guardrail.*`、`generation.*` | 已是 JSON，补字段 |
| 4 | 启动/关闭纯文本（`server.ts:211-213` 的 `listening on`、`Server shutdown failed`） | 频率低，Telegraf 归入 `event_class=plain` 即可 |
| 5 | V4 裸字符串码、gateway key=value | 需 V4 授权；Telegraf 先用 `processors.regex` 或 `processors.parser`（`data_format = "logfmt"`）解析 |

### 4.7 写日志不阻塞业务

- 不引入新日志库。新增一个约 30 行的 `logEvent(event, fields)`，内部 `JSON.stringify` + `console.log`，与现有写法相同，序列化失败时丢弃该行并计数，不抛到业务。
- Node 在 Linux 上写管道是同步的。现有行为已如此，本设计不改变写出方式，只控制新增日志的条数（每请求最多 1 条 access + 少量事件，不在循环里打日志）。
- Loki 不可用时，Telegraf 在内存缓冲中保留最多 `metric_buffer_limit` 条，超出丢弃最旧的；Telegraf 自身停止时，日志仍写入 json-file/journald，重启后按 `statefile` 或 journal cursor 从上次位置补读（2.6）。应用不感知。

---

## 5. 指标规范（Prometheus）

### 5.1 命名

- 前缀 `xyuno_`。单位后缀 `_seconds`、`_bytes`、`_total`。直方图统一用秒。
- Telegraf 内置插件的指标保持 Telegraf 原名（`<插件>_<字段>`，如 `cpu_usage_idle`、`postgresql_xact_commit`、`nginx_active`、`http_response_result_code`）。`postgresql_extensible` 自定义查询与 `http`（cpp_bridge）用 `name_override` 命名为 `xyuno_*`。

### 5.2 label

允许：`service`、`role`、`instance`（Prometheus 自动）、`env`、`api_id`（复用 `access-log-paths.ts` 白名单，共 359 行定义，未命中为 `unmatched`）、`status_class`（`2xx`/`3xx`/`4xx`/`5xx`/`none`）、`outcome`、`direction`、`pool`、`job`、`provider`、`reason`（有限枚举）、`model_group`（配置中的模型组，若超过 30 个则只留供应商级别）。

禁止：`tenant_id`、`admin_id`、`account_id`、`user_id`、`request_id`、`trace_id`、`idempotency_key*`、原始 path、原始错误 message、IP、`operation_id`、`case_id`。按租户的分析走 Loki 查询或业务看板。

`api_id` 已含 method（`access-log.ts:30` 为 `METHOD + ' ' + routeLabel`），HTTP 指标不再单独加 `method`。

### 5.3 暴露方式

- 每个进程一个独立 `/metrics` listener，由 `XYUNO_METRICS_LISTEN` 开启：容器内为 `0.0.0.0:9464`，宿主端口只发布到内网地址（2.3）；原生部署为 `<内网网卡地址>:9465`。不设置则不监听，行为与现在一致。
- Prometheus 直接抓取，`scrape_configs` 用 `authorization.credentials_file` 提供 token。输出 OpenMetrics 格式以携带 exemplar（6.6）。
- 不挂在业务 Express app 上，不经过公网 nginx，不出现在 `access-log-paths.ts` 中。
- 要求 `Authorization: Bearer <token>`，token 从 `XYUNO_METRICS_TOKEN_FILE` 读取，长度 ≥ 32 字节，与业务 token、管理凭据、用户 SK 均不同。
- `/metrics` 只读内存中的计数器和 `pg.Pool` 的 `totalCount`/`idleCount`/`waitingCount` 属性，不查库、不调用 `business.health()`。
- 存活探测用 `/healthz`（不查库）。`/readyz` 每次新建 PG 连接（`http-request.ts:72-75` 调 `business.health()`），Telegraf `http_response` 对 `/readyz` 的探测间隔不低于 60 s，只在少数实例上配置。实例存活以 Prometheus 抓取 `/metrics` 产生的 `up` 为准，`/healthz` 探测作为补充。
- 抓取间隔 15 s，超时 5 s。

### 5.4 直方图 bucket

| 用途 | bucket（秒） |
| --- | --- |
| 护栏单次检测、生成前检测合计 | 0.025, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.75, 1, 2, 5, 15 |
| 通用 HTTP | 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.35, 0.5, 1, 2.5, 5, 10, 30 |
| PG 取连接 | 0.0005, 0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 5 |
| 供应商 TTFT/总时长 | 0.25, 0.5, 1, 2, 3, 5, 8, 13, 20, 30, 60, 120, 240 |
| 定时任务 | 0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60, 300, 1800 |

护栏 bucket 在 0.3-0.4 之间加密，使 350 ms 正好是边界，`histogram_quantile` 和 SLO 比值都不需要插值。15 s 对应默认超时（`api/src/runtime/inference-moderation.ts:167`）。

流式接口（SSE、WS 升级、`/v1/chat/completions` 流式）不进通用 HTTP 直方图的 duration，只计数，否则数分钟的流会扭曲分位数。用 `api_id` 白名单标记这些路由。

### 5.5 指标清单

#### remake xinyuzhou-api（所有角色）

| 指标 | 类型 | label | 采集点 |
| --- | --- | --- | --- |
| `xyuno_http_server_request_duration_seconds` | histogram | service, role, listener, api_id, status_class, outcome | `access-log.ts` 的 `record()`，与 access 日志同一时刻 |
| `xyuno_http_server_inflight_requests` | gauge | role, listener | 同上，进出各加减一次 |
| `xyuno_db_pool_connections` | gauge | pool, state（`total`/`idle`/`waiting`） | 抓取时读 `pg.Pool` 属性（`api/src/data/database.ts:42`） |
| `xyuno_db_pool_max` | gauge | pool | 启动时设置 |
| `xyuno_db_pool_acquire_duration_seconds` | histogram | pool | `database.ts:64-73` 的 `observeAcquisition` 回调 |
| `xyuno_db_query_failures_total` | counter | pool, code | `databaseError()` 映射后的 code |
| `xyuno_process_*`、`xyuno_nodejs_eventloop_lag_seconds`、GC、heap | 默认指标 | | `prom-client.collectDefaultMetrics()`；Bun 兼容性见 11.1 |
| `xyuno_telemetry_dropped_total` | counter | kind（`span`/`log`/`metric`） | 导出队列满或序列化失败 |
| `xyuno_idempotency_replay_total` | counter | api_id, result（`replayed`/`conflict`） | 现有幂等命中路径返回处 |
| `xyuno_revision_conflict_total` | counter | api_id | `sendFailure` 中 business-admin 写 `X-Current-Revision` 的分支（`http-request.ts:46-48`） |
| `xyuno_result_unknown_total` | counter | api_id, code | `sendFailure` 中 code 以 `_result_unknown` 结尾，如 `review_result_unknown`/`admin_result_unknown`（`review-http.ts:140`） |

pool 取值：`client`、`admin`（Admin_Pool，默认 4，`database.ts:52`；容量记录建议 8，`docs/CAPACITY_TARGETS_20261221.md:47`）、`guardrail`（默认 4，`api/src/runtime/config.ts:48-49`）、`audit_local`（仅本地演练）。

`observeAcquisition` 是单个可选属性，business-admin 中已被 ModerationMonitor 占用（`api/src/runtime/moderation-monitor.ts:47,54`）。做法：在 ModerationMonitor 现有回调里同时 `histogram.observe()`；client 角色没有 ModerationMonitor，在组合根直接设置。两种情况都不改变 `connect()` 的流程，只多一次内存写入。

#### business-admin 定时任务

9 个任务（`api/src/runtime/business-admin.ts:303-385`）：`user_data_sync`（5 s）、`metric_expiry`（1 h）、`security_audit_sync`（1 s）、`dashboard_projection`（1 s）、`audit_retention`（1 h）、`late_audit_association`（10 s）、`moderation_alert_scan`（10 s）、`moderation_monitor_publish`（5 s）、`frozen_moderation`（1 s）。

| 指标 | 类型 | label |
| --- | --- | --- |
| `xyuno_job_run_duration_seconds` | histogram | job |
| `xyuno_job_runs_total` | counter | job, result（`success`/`failure`） |
| `xyuno_job_last_success_timestamp_seconds` | gauge | job |
| `xyuno_job_last_run_timestamp_seconds` | gauge | job |
| `xyuno_job_skipped_total` | counter | job, reason（`inflight`/`closed`/`not_ready`） |
| `xyuno_job_interval_seconds` | gauge | job（启动时写配置值，告警用） |

采集方式：在每个 `setInterval` 回调已有的 `if(x||closed) return;` 处加一次计数；在 `.then()` 链尾和 `.catch(backgroundFailure(...))` 前后各加一次时间记录。`backgroundFailure(name)` 本身不改，Promise 链的顺序、`ensureReady()` 调用和 in-flight 复位不变。

#### 护栏（client 与 business-admin/moderation）

| 指标 | 类型 | label | 采集点 |
| --- | --- | --- | --- |
| `xyuno_guardrail_check_duration_seconds` | histogram | direction（`input`/`context`/`output`）, outcome（`pass`/`reject`/`failed`） | client `inference-moderation.ts` 的 `checker().check()` |
| `xyuno_guardrail_pregeneration_duration_seconds` | histogram | outcome | client，同一轮 input + context 两次检测的合计，对应 SLO |
| `xyuno_guardrail_check_failures_total` | counter | direction, reason（`timeout`/`connect`/`http_4xx`/`http_5xx`/`invalid_response`/`unavailable`） | 同上 |
| `xyuno_guardrail_output_buffer_bytes` | histogram | | 输出缓存到检测通过前的字节数（只记大小） |
| `xyuno_moderation_request_duration_seconds` | histogram | failed | 业务端 `api/src/api/security-audit/moderation.ts:34-37` 的 `observe`，与 ModerationMonitor.request 同一回调 |
| `xyuno_moderation_retries_total` | counter | | `ModerationMonitor.retry` |
| `xyuno_moderation_worker_failures_total` | counter | | `ModerationMonitor.workerFailure` |
| `xyuno_moderation_monitor_events_dropped_total` | counter | | `ModerationMonitor.provider` 的 `dropped++` |
| `xyuno_moderation_provider_duration_seconds` | histogram | provider（`aliyun`）, service, outcome | `ModerationMonitor.provider(event)` |
| `xyuno_moderation_provider_rate_limited_total` | counter | provider | 同上，按 event 中的 429/限流 code |
| `xyuno_moderation_quota_limit` | gauge | provider, kind（`rps`/`concurrency`） | 读取 `moderation_provider_quotas` 时设置；"余量"用 rate 与该值相除在 PromQL 中算，不新增查询 |
| `xyuno_moderation_lock_wait_seconds` | histogram | | P1：仅 span 中记录 `pg_advisory_xact_lock` 段时长；是否做成指标视 P1 数据决定 |

#### 模型供应商（remake client 与 V4 chat-server）

| 指标 | 类型 | label |
| --- | --- | --- |
| `xyuno_provider_request_duration_seconds` | histogram | provider, model_group, outcome |
| `xyuno_provider_ttft_seconds` | histogram | provider, model_group |
| `xyuno_provider_timeouts_total` | counter | provider, kind（`header`/`first_content`/`idle`/`total`/`queue`），对应 V4 `stream-diagnostics.mjs` 现有分类 |
| `xyuno_provider_rate_limited_total` | counter | provider（remake 取 `provider-transport.ts:39` 的 `rateLimited`） |
| `xyuno_provider_fallback_total` | counter | from, to（供应商级） |
| `xyuno_provider_tokens_total` | counter | provider, model_group, kind（`prompt`/`completion`） |
| `xyuno_provider_content_rejected_total` | counter | provider |

V4 目前不输出 token usage（调研事实），`xyuno_provider_tokens_total` 在 V4 上需从 gateway `finish` 的 `external_usage`（`service.cpp:327`）或 provider 响应中取，属于 P1 需授权项。

#### 积压（Telegraf `postgresql_extensible`，不占应用连接池）

用 Telegraf `postgresql_extensible` 以只读角色 `xyuno_monitor` 每 30 s 查询一次，连接串带 `options='-c statement_timeout=2000'`，`max_open = 1`。不在应用进程内查库，避免占用 Admin_Pool/Guardrail_Pool。

| 指标 | 查询对象 | 说明 |
| --- | --- | --- |
| `xyuno_outbox_pending` / `xyuno_outbox_oldest_age_seconds` | `case_archive_outbox`、`client_reporting_outbox`、`moderation_unavailable_outbox`（表名已在代码中出现） | 按 `outbox` label 区分 |
| `xyuno_dashboard_projection_pending` | `PgDashboardIndexStore` 的待投影队列 | 表名实施时按仓储代码确认 |
| `xyuno_frozen_moderation_pending` | frozen worker 的待送审集合 | 同上 |
| `xyuno_result_unknown_pending` | 结果未知待核实记录（V4 `gw_requests` 中 `provider_result_unknown`、remake 对应表） | 只计数 |

只读角色只授予这些表的 `SELECT`（或只授予一个返回计数的 `SECURITY DEFINER` 视图），不授予正文列。

#### communication-node

无依赖，`/metrics` 用约 60 行手写 Prometheus 文本格式（counter + 固定 bucket histogram）。

| 指标 | 类型 | label |
| --- | --- | --- |
| `xyuno_comm_forward_duration_seconds` | histogram | direction, path_label, outcome |
| `xyuno_comm_forward_total` | counter | direction, path_label, status_class, outcome |
| `xyuno_comm_forbidden_total` | counter | direction |
| `xyuno_comm_admitted` | gauge | direction（1/0） |
| `xyuno_comm_control_poll_failures_total` | counter | |
| `xyuno_comm_control_last_success_timestamp_seconds` | gauge | |
| `xyuno_comm_admission_probe_failures_total` | counter | direction |
| `xyuno_comm_active_streams` | gauge | direction |

#### service-admin-server

HTTP RED（同 remake 命名）、`xyuno_http_server_connections`（对照 `maxConnections=24`，`sa/src/runtime/server.ts:165`）、对旧 Python 控制面和 Node 技术 API 的出站调用分别计时（`xyuno_upstream_request_duration_seconds{upstream="python_control"|"node_technical"}`）。

#### V4（需授权）

| 指标 | 来源 |
| --- | --- |
| HTTP RED | `v2/packages/server-runtime/http.mjs` 的 `createAppServer` 请求入口 |
| `xyuno_ws_connections{path}`、`xyuno_ws_rejected_total{reason}` | `v2/apps/chat-server/src/modules/conversations/socket.mjs:410`（256 上限）及各 close 分支 |
| `xyuno_generation_inflight`、`xyuno_generation_queue_wait_seconds` | chat-server 并发控制（每进程 15、每模型 8） |
| `xyuno_worker_pool_workers{state}`、`xyuno_worker_heartbeat_age_seconds` | worker pool IPC heartbeat（每 1 s） |
| `xyuno_gateway_call_duration_seconds{op="reserve"|"heartbeat"|"finish"}`、失败计数 | `v2/apps/chat-server/src/modules/inference/provider-runner.mjs:82,168,262-291`（10 s 超时） |
| `xyuno_billing_unknown_settlements_total` | billing_finish 的 unknown 结算 |
| `xyuno_payment_recovery_failures_total{channel,kind}` | `wechat_recovery_*`、`alipay_recovery_exhausted` |
| `xyuno_backup_upload_bytes`、`xyuno_backup_upload_duration_seconds` | `POST /api/v1/local-chat/backup`（上限 171 MiB，`v2/deploy/native/production-config.md:31`） |
| `xyuno_job_*` | jobs 轮询、media-jobs 3 s、收益结算、模型信号刷新 |
| cpp_bridge 槽位 | Telegraf `inputs.http` + `json_v2` 抓 `/health`（不需授权，只读）：`accepting_requests`、`active_generation_leases`、`slot_count`、`active_slots`、`busy_slots`、`queued_requests`、`time_valid`、`bundle_active`、`activation_expires_at` → `xyuno_bridge_*` gauge |
| gateway | P1 只抓 `/health/live`、`/health/ready`（`server.cpp:545-553`），用 Telegraf `http_response`；P2 原生指标 |

#### 基础设施

| Telegraf 插件 | 关注点 |
| --- | --- |
| `postgresql` + `postgresql_extensible`（每个 PG 实例一组，只读角色） | `pg_stat_activity` 按 `state`、`wait_event_type`、`application_name` 计数（`database.ts` 已用 `set_config('application_name', ...)` 区分 Admin_Pool 与 Guardrail_Pool，`:80`）；`pg_locks` 中 advisory 锁等待数；`pg_stat_database` 的 `xact_commit`、`deadlocks`、`temp_bytes`；`pg_stat_statements` 只取 queryid 级耗时 top N，不导出 query 文本 |
| `pg_stat_activity` 采样（`postgresql_extensible`，`interval = "5s"`，`name_override = "pg_activity"`，只发往 Loki） | 额外每 5 s 一次写入 Loki 的快照（只含 `pid`、`application_name`、`state`、`wait_event_type`、`wait_event`、`backend_type`、`xact_age`、`query_age`，不含 `query` 列），回应 487 ms 离群当时无采样的问题 |
| `cpu`/`mem`/`disk`/`diskio`/`net`/`netstat`/`processes`/`kernel` | CPU、内存、磁盘 IO、磁盘占用、文件描述符、TCP 重传 |
| `nginx` | 开启 `stub_status` 由 Telegraf 读取（原生部署只监听 127.0.0.1；compose 部署放在单独的内部 `server` 块，只 `allow` compose 内部网段，不经公网 listener）；同时把 access log 改为 JSON `log_format`，含 `$request_id`、`$upstream_response_time`、`$status`，不含 `$http_authorization`、`$http_cookie`、`$args` |
| `docker`（可选） | 容器级 CPU/内存，Docker 部署时；经 socket 代理 |

---

## 6. Tracing

### 6.1 插桩方式

前提：xinyuzhou-api 运行在 Bun 1.4.4（`xyuno-backend/deploy/containers/Dockerfile:3,23,29`）或 Node。OTel Node SDK 的自动插桩依赖 `require-in-the-middle` / `import-in-the-middle` 钩子，在 Bun 上的可用性未验证。

决定：remake 侧采用手动插桩，不启用自动插桩。

- 只用 `@opentelemetry/api`、`@opentelemetry/sdk-trace-base`（`BasicTracerProvider`）、`@opentelemetry/exporter-trace-otlp-http`、`AsyncLocalStorageContextManager`。这几个包只依赖标准 `fetch`/`http` 和 `AsyncLocalStorage`。
- span 起点固定在已有的集中位置：`accessLog` 中间件（入站 HTTP）、`Database.connect()`（取连接，只记时长）、`review-http.ts` `sendAdmin`、护栏 checker、`HttpProviderTransport.send`、case delivery、UserSync、定时任务回调。
- 手动插桩不会自动产生 `db.statement`、`http.request.header.*`、`url.full`，从源头避免泄露。

V4 运行在 Node ≥ 22，可以用自动插桩，但必须：

- `@opentelemetry/instrumentation-pg`：`enhancedDatabaseReporting: false`，并通过 `requestHook` 删除 `db.statement` / `db.query.text`；或干脆不启用 pg 插桩，只在业务调用点手动建 span。
- `@opentelemetry/instrumentation-http` / `undici`：不配置 `headersToSpanAttributes`；`ignoreIncomingRequestHook` 排除健康检查和 `/metrics`；出站 URL 只保留 scheme+host+路由模板，删除 `url.full`、`url.query`、`http.url`、`http.target`。
- 不启用 `instrumentation-fs`、`dns`、`net`。

两边都加一个进程内 `AttributeAllowlistSpanProcessor`：在 `onEnd` 时删除不在白名单中的 attribute。

trace 不经 Telegraf，Tempo 本身也不做 attribute 过滤，所以没有采集端的第三道。防线只有两道：手动插桩不产生敏感 attribute，加上进程内白名单 processor。因此：

- 白名单 processor 是强制项，SDK 初始化时未注册它就不启用导出（初始化失败按"不初始化 SDK"处理，业务照常）。
- V4 若启用自动插桩，上面的 hook 配置和白名单 processor 都必须有单元测试：构造带 `db.statement`、`url.full`、请求头的 span，断言导出前已删除。
- P1 验收 5（Tempo 中搜索敏感 attribute 为空）是上线门槛。

### 6.2 不影响业务

- `BatchSpanProcessor`：`maxQueueSize=2048`、`maxExportBatchSize=512`、`scheduledDelayMillis=5000`、`exportTimeoutMillis=5000`。队列满时丢弃，计入 `xyuno_telemetry_dropped_total{kind="span"}`。
- 导出经内网直接发往监控主机 Tempo 的 OTLP/HTTP 端口（`/v1/traces`）。Tempo 不可用或网络中断时，该批导出在 5 s 超时后丢弃，不重试、不落盘。导出在 BatchSpanProcessor 的后台定时器中进行，不在请求路径上。
- span API 调用全部在 try 之外不抛错（OTel API 本身在无 provider 时为 no-op）。插桩代码不 `await` 导出，不在业务事务内做任何 IO。
- 关闭时 `forceFlush` 最多等 2 s，不延长现有 `stop_grace_period: 45s` 内的业务排空。
- `OTEL_SDK_DISABLED=true` 或不设置 `OTEL_EXPORTER_OTLP_ENDPOINT` 时不初始化 SDK，行为与现在一致。

### 6.3 采样

| 阶段 | 策略 |
| --- | --- |
| P0 | 只传播，不导出。生成 trace_id/span_id 写入日志和出站头（`ParentBased(AlwaysOff)` 也会产生有效 context） |
| P1 | 根 span 头部采样 10%（`ParentBased(TraceIdRatioBased(0.1))`），下游跟随父 span 的 sampled 位。未采样的请求日志里仍有 trace_id，可按 trace_id 查日志 |
| P2 | 维持头部采样，按 P1 实测的 Tempo 用量和 6.7 开销调整比例。不做 tail sampling |

不做 tail sampling 的原因：它需要一个能缓存整条 trace 的 OTel Collector（Telegraf 和 Tempo 都不提供），而且要求全量导出，应用 CPU 和网络开销会上升。代价是错误、慢、结果未知的请求只有约 10% 有完整 trace。这些请求一定有日志，可以按 trace_id 在 Loki 里还原各进程的耗时。

以后如果确实需要"错误 trace 100% 保留"，在监控主机上加一个 OTel Collector（`tail_sampling` processor，规则：任一 span `status=ERROR`；根 span > 2 s；护栏生成前检测 > 350 ms；`xyuno.outcome` 为 `failed`/`timeout`/`result_unknown`；其余 5%；`decision_wait=30s`），应用只需把 OTLP 地址改为该 Collector，并把采样改为全量。上线前按 6.7 复测开销。

### 6.4 span 命名与 attribute

命名：

- 入站 HTTP：`<METHOD> <route_label>`，直接用 `api_id`，如 `POST /internal/v1/inference-moderation`。
- 出站内部 HTTP：`call <peer> <route_label>`，如 `call business /internal/v1/inference-moderation`。
- 外部供应商：`provider <provider> <operation>`，如 `provider aliyun multimodal_guard`、`provider dashscope chat`。
- 数据库：`db.acquire <pool>`、`db.tx <use_case>`（`use_case` 为固定名，如 `moderation.bind`）。不按 SQL 命名。
- 任务：`job <name>`；WS：`ws.message <type>`、`chat.turn`。

允许的 attribute：

| 键 | 说明 |
| --- | --- |
| `service.name`、`service.instance.id`、`deployment.environment` | resource |
| `xyuno.role`、`xyuno.listener` | |
| `http.request.method`、`http.route`（= routeLabel）、`http.response.status_code` | |
| `server.address`（只记内部主机名或供应商域名，不记 IP 与端口外的部分） | |
| `xyuno.request_id`、`xyuno.parent_request_id`、`xyuno.idempotency_key_hash`、`xyuno.supplier_request_id`、`xyuno.gateway_request_id` | |
| `xyuno.outcome`、`xyuno.code`、`error.type`（= `Error.name`） | |
| `xyuno.guardrail.direction`、`xyuno.guardrail.outcome`、`xyuno.guardrail.policy_ref` | |
| `xyuno.provider`、`xyuno.model_group`、`xyuno.tokens.prompt`、`xyuno.tokens.completion`、`xyuno.ttft_ms` | |
| `xyuno.pool`、`xyuno.pool.wait_ms` | |
| `xyuno.job`、`xyuno.job.items` | |
| `xyuno.peer_node`、`xyuno.comm.direction` | |
| `xyuno.ws.connection_id`、`xyuno.ws.message_type` | |
| `xyuno.tenant_id`、`xyuno.admin_role` | 仅管理请求，与 access log 现状一致；不进指标 label |

禁止：正文与原文、SQL、请求/响应头、查询串、完整 URL、cookie、token、账号/手机号/邮箱、`Error.message`、stack。span event 只用 `exception` 事件记录 `exception.type` 和源码位置（复用 `failureDiagnostic()`），不记 `exception.message`、`exception.stacktrace`。

### 6.5 关键链路

#### v1 client 一轮对话（含 3 次护栏）

```
chat.turn                                             [client-server]
├─ guardrail.check direction=input                     [client]
│  └─ call business POST /internal/v1/inference-moderation
│     └─ comm.forward.out                              [communication-node@client]（P1）
│        └─ comm.forward.in                            [communication-node@business]（P1）
│           └─ POST /internal/v1/inference-moderation  [business-admin 或 moderation]
│              ├─ db.acquire guardrail
│              ├─ db.tx moderation.bind（含 pg_advisory_xact_lock + moderation_request_bindings）
│              └─ provider aliyun multimodal_guard
├─ guardrail.check direction=context                   （结构同上）
├─ provider <model> chat（流式，输出写入缓存）
│  └─ attribute xyuno.ttft_ms、tokens
└─ guardrail.check direction=output                    （结构同上；通过后释放缓存）
```

三次检测按现有代码串行执行，span 只是记录，不改变顺序、不并行化。任一检测失败即拒绝，span 记 `xyuno.guardrail.outcome=failed` 和 reason，根 span 记 `xyuno.outcome=rejected`。

#### business-admin → client 管理调用

```
PATCH /business-admin/...                              [business-admin-server 18087]
└─ call client <route_label>                           [review-http.ts sendAdmin]
   ├─ attribute xyuno.idempotency_key_hash
   └─ comm.forward.out → comm.forward.in（P1）
      └─ <METHOD> <route_label>                        [client 内部 18089]
         └─ attribute xyuno.parent_request_id = 上游 request_id
```

`sendAdmin` 的 `fetch` 失败时现有代码抛 `review_result_unknown`/`admin_result_unknown`（`review-http.ts:139-140`）。span 记 `xyuno.outcome=result_unknown`；access log 中同样记录，未被采样时按 trace_id 查日志。

#### V4 一轮对话（需授权）

```
ws.message chat.send                                   [v4-chat-server，经 18084 反代]
└─ chat.turn
   ├─ chat.prepare / chat.admission（对应 reply.timing 的 prepare/order/admission）
   ├─ worker.dispatch（IPC，信封带 tp）
   │  └─ chat.generate                                 [worker]
   │     ├─ call gateway POST /internal/v1/external/reserve
   │     ├─ provider dashscope chat（或 Gemini / Lingxin fallback）
   │     │  └─ attribute xyuno.ttft_ms, xyuno.provider_fallback
   │     ├─ call gateway /internal/v1/external/heartbeat（只计数，不逐次建 span）
   │     └─ call gateway POST /internal/v1/external/finish
   └─ chat.write（写回 WS，记 slow_consumer）
```

走 gateway WS `/gateway/v1/ws` 或 `/internal/v1/inference` 的路径，gateway P1 只在日志里记 trace_id，P2 才出现 gateway 与 cpp_bridge 的 span。

#### 定时任务

```
job security_audit_sync                                [business-admin]
├─ db.acquire admin
└─ db.tx security_audit.sync（attribute xyuno.job.items）
```

1 s 周期的任务只在处理了数据（items > 0）或失败时导出 span（P1 起在 `onEnd` 中判断后丢弃空 span）。

### 6.6 三类数据的关联

- **metrics → trace**：`prom-client` 支持 exemplar（需 OpenMetrics 格式输出）。在 HTTP 与护栏直方图 `observe` 时带上当前 `trace_id`（仅 sampled 时）。Prometheus 开 `--enable-feature=exemplar-storage`，Grafana 面板点击 exemplar 跳 Tempo。exemplar 依赖 Prometheus 直接抓取应用的 OpenMetrics 输出，经 Telegraf 中转的指标没有 exemplar（这是 2.2 改为直接拉取的原因之一）。Bun 下 exemplar 是否可用需随 prom-client 一并验证。
- **log → trace**：Loki 数据源配置 derived field。Telegraf 写入的是 logfmt（2.6），正则为 `trace_id="?([0-9a-f]{32})`，链接到 Tempo。
- **trace → log**：Tempo 数据源配置 `tracesToLogsV2`，自定义查询 `{service="${__span.tags["service.name"]}"} |= "${__trace.traceId}"`。用行过滤而不是 `| logfmt` 解析，查询更快。
- **trace → metrics**：Tempo metrics-generator 生成 span RED，P2 再开，避免与应用自身指标重复。

### 6.7 开销预算

| 项 | 预算 |
| --- | --- |
| 应用 CPU 增量 | < 3%（同负载下，开启与关闭监控对比） |
| 应用 RSS 增量 | < 50 MB/进程 |
| 护栏生成前检测 p95 增量 | < 5 ms（相对 350 ms 的 SLO 余量只有 20-45 ms，`docs/CAPACITY_REMEDIATION_PLAN_20261221.md:319`） |
| 每请求新增日志 | ≤ 1 条 access + ≤ 2 条事件 |

验证方法：用现有 `api/tests/bench-guardrail.local.ts` 和 `api/tests/bench-admin-mix.local.ts`，分别在 `XYUNO_METRICS_LISTEN`/`OTEL_EXPORTER_OTLP_ENDPOINT` 未设置与设置两种条件下各跑 5 轮，比较 p95 和进程 CPU。超出预算则降低采样或撤回该插桩点。

---

## 7. SLO 与告警

### 7.1 SLI / SLO

| 名称 | SLI | SLO | 依据 |
| --- | --- | --- | --- |
| 护栏生成前延迟 | `xyuno_guardrail_pregeneration_duration_seconds` 中 ≤ 0.35 s 的比例 | 28 天内 ≥ 95% | p95 ≤ 350 ms（`CAPACITY_REMEDIATION_PLAN_20261221.md:186`） |
| 护栏可用性 | 1 − `failed` / 全部检测 | 基准要求 0 失败；线上 SLO 建议 99.9%（待决） | 同上；线上 0 失败无法做燃烧率 |
| 运营管理延迟 | business-admin 公网 HTTP p95 | ≤ 300 ms（建议值，实测 98-168 ms） | `CAPACITY_TARGETS_20261221.md:47` |
| 在线容量 | WS 连接总数 / 设计 PCU 5,000 | 80% 黄、90% 红 | `CAPACITY_TARGETS_20261221.md:3,29` |
| V4 单进程连接 | chat-server 连接数 / 256 | 80%（205）黄、90%（230）红 | `socket.mjs:410` |
| 定时任务新鲜度 | `time() - xyuno_job_last_success_timestamp_seconds` | < max(10 × 周期, 60 s)；1 h 任务 < 3 h | `business-admin.ts:303-385` |

### 7.2 燃烧率告警

护栏延迟 SLO（目标 95%，预算 5%）：

```promql
# 慢比例，窗口 W
1 - (
  sum(rate(xyuno_guardrail_pregeneration_duration_seconds_bucket{le="0.35"}[W]))
  /
  sum(rate(xyuno_guardrail_pregeneration_duration_seconds_count[W]))
)
```

| 级别 | 条件 | 含义 |
| --- | --- | --- |
| page | 1h 与 5m 慢比例同时 > 14.4 × 5% = 72% | 约 2 天耗尽月预算 |
| page | 6h 与 30m 同时 > 6 × 5% = 30% | |
| ticket | 3d 与 6h 同时 > 1 × 5% | |

延迟 SLO 预算较宽，另加一条直接告警：`histogram_quantile(0.95, ...[15m]) > 0.35` 持续 15 分钟为 warn。

护栏可用性 SLO 若定为 99.9%（预算 0.1%）：1h/5m > 1.44%、6h/30m > 0.6% 为 page。另有一条不依赖 SLO 的规则：`increase(xyuno_guardrail_check_failures_total[5m]) >= 3` 为 warn，与站内持续不可用判定口径（5 分钟窗口至少 3 个请求，`docs/V1_ARCHITECTURE_1212.md:470`）对齐。

### 7.3 告警清单

| 告警 | 表达式要点 | 级别 |
| --- | --- | --- |
| 护栏超时 | `rate(xyuno_guardrail_check_failures_total{reason="timeout"}[5m]) > 0` 持续 5m | page |
| 阿里云限流 | `rate(xyuno_moderation_provider_rate_limited_total[5m]) > 0` | warn |
| 阿里云配额接近 | 检测速率 / `xyuno_moderation_quota_limit{kind="rps"}` > 0.8 | warn |
| Guardrail_Pool 等待 | `histogram_quantile(0.95, rate(xyuno_db_pool_acquire_duration_seconds_bucket{pool="guardrail"}[5m])) > 0.05` | warn；> 0.2 page |
| Admin_Pool 等待 | `xyuno_db_pool_connections{pool="admin",state="waiting"} > 0` 持续 5m | warn |
| 定时任务停滞 | `time() - xyuno_job_last_success_timestamp_seconds > 阈值`（按 7.1） | page（`frozen_moderation`、`security_audit_sync`、`user_data_sync`），其余 warn |
| 定时任务持续失败 | `increase(xyuno_job_runs_total{result="failure"}[10m]) > 5` | warn |
| 积压增长 | `deriv(xyuno_outbox_pending[15m]) > 0` 且 `xyuno_outbox_oldest_age_seconds > 600` | warn |
| 结果未知增加 | `increase(xyuno_result_unknown_total[15m]) > 0`；V4 `increase(xyuno_billing_unknown_settlements_total[1h]) > 0` | warn |
| 幂等冲突异常 | `rate(xyuno_idempotency_replay_total{result="conflict"}[15m])` 高于 7 天同期 3 倍 | ticket |
| WS 接近上限 | V4 chat-server 连接 > 205 / > 230；总连接 > 4,000 / > 4,500 | warn / page |
| 供应商 429 | `rate(xyuno_provider_rate_limited_total[5m]) > 0` 持续 10m | warn |
| 供应商超时比例 | 超时 / 请求 > 5%，10m | warn |
| 支付恢复失败 | `increase(xyuno_payment_recovery_failures_total[1h]) > 0` | warn |
| communication-node 未准入 | `xyuno_comm_admitted == 0` 持续 1m | page |
| 控制面轮询中断 | `time() - xyuno_comm_control_last_success_timestamp_seconds > 60` | warn（按 README，已准入节点继续服务） |
| 实例 down | `up == 0` 持续 1m；`http_response_result_code{url=~".*/healthz"} != 0` 持续 1m | page |
| gateway/bridge | `/health/ready` 失败；`xyuno_bridge_accepting_requests == 0`；`xyuno_bridge_queued_requests > 0` 持续 5m | page / warn |
| 磁盘 | `disk_used_percent > 85` warn，`> 92` page；Docker 日志目录与 journald 所在分区单独看 | |
| 日志量异常 | 某 `service` 日志速率 > 7 天同期 5 倍（Loki ruler）；`count_over_time({env="prod"} \|= "[REDACTED" [5m]) > 0`（Loki ruler）；`increase(xyuno_log_dropped[15m]) > 0` | warn |
| 监控自身 | Telegraf：`increase(internal_write_metrics_dropped[10m]) > 0`、`increase(internal_write_errors[10m]) > 0`、Telegraf 端点 `up == 0`；某主机 5 分钟无新日志（Loki ruler `absent_over_time`）；Prometheus 规则评估失败；`xyuno_telemetry_dropped_total` 增长 | ticket（Telegraf `up == 0` 为 warn） |

Loki ruler 的告警同样发往 Alertmanager，路由规则与 Prometheus 告警一致（7.4）。

### 7.4 告警路由

`docs/V1_ARCHITECTURE_1212.md:470` 写明：严重事件告警通过站内入口合并、认领和关闭，本轮不外发告警。

据此：

- Alertmanager 只配置 `null` receiver 和 Grafana 告警列表展示，不配置任何外发渠道。
- 业务内的护栏持续不可用告警仍由现有 `moderation_alert_scan` 任务和站内入口处理，Prometheus 告警不写入业务库，不替代站内告警。
- 外发渠道（邮件、钉钉、企业微信、短信、电话）、值班人和静默时段由用户决定，见待决项 11.5。

---

## 8. Grafana 看板

| 看板 | 主要面板 |
| --- | --- |
| 总览 | 各服务 `up`、请求速率、5xx 比例、p95；WS 在线数与 PCU 80%/90% 线；护栏 SLO 剩余预算；活跃告警 |
| 护栏 | 按 direction 的 p50/p95/p99 与 350 ms 线；生成前合计分布；失败按 reason；阿里云延迟、429、配额占用；Guardrail_Pool total/idle/waiting 与取连接 p95；advisory 锁等待（PG）；exemplar 跳 trace |
| 对话 / LLM | 按 provider/model_group 的 TTFT、总时长、超时分类、429、fallback、token 速率；V4 并发生成数、队列等待、worker heartbeat |
| 定时任务与积压 | 9 个任务的最近成功时间、耗时、失败、跳过；三个 outbox 的积压与最老年龄；看板投影与 frozen 待处理 |
| communication-node | 每方向转发速率、延迟、结果类别；未授权调用；准入状态；控制轮询 |
| PG | 每库连接按 `application_name`/`state`/`wait_event_type`；锁等待；事务速率；`pg_stat_activity` 快照日志面板（按时间对齐护栏 p95 面板） |
| V4 网关 | gateway live/ready；bridge 槽位（slot_count/active/busy/queued）、`bundle_active`、`activation_expires_at` 倒计时；unknown 结算；支付恢复 |

与现有页面的关系：

- business-admin 的护栏监控（ModerationMonitor 每 5 s 写 Business 0032 节点快照表，窗口 15 分钟，只有 superadmin 可见，`api/src/runtime/moderation-monitor.ts:37-80`）继续保留，面向运营。Grafana 面向技术排障，保留 30 天。
- 两边的数据来自同一个 observe 点，数字应一致。如有差异，以业务页面为业务口径。
- service-admin 的节点监控页面不改。
- Grafana 不向业务人员开放，不嵌入管理端。

---

## 9. 安全

### 9.1 网络

| 端口 | 所在 | 监听 | 允许来源 | 凭据 |
| --- | --- | --- | --- | --- |
| 应用 `/metrics` 9464 起 | 业务主机 | 内网地址（Docker 只发布到内网地址） | 监控主机 Prometheus | Bearer token（5.3） |
| Telegraf `prometheus_client` 9273 | 业务主机 | 内网地址 | 监控主机 Prometheus | Basic auth + `ip_range` |
| Loki 3100 | 监控主机 | 内网地址 | 各业务主机 Telegraf | 网络限制；可选前置 nginx Basic auth |
| Tempo OTLP/HTTP 4318 | 监控主机 | 内网地址 | 各业务主机上的应用进程 | 网络限制（Tempo 接收端不做鉴权） |
| Prometheus 9090、Alertmanager 9093、Tempo 3200 | 监控主机 | 127.0.0.1 或内网 | 仅 Grafana | |
| Grafana 3000 | 监控主机 | 内网 | 经 VPN 或 SSH 隧道的运维人员 | Grafana 账号（9.2） |

- 以上端口都不暴露公网，不经公网 nginx/Caddy。
- 安全组或主机防火墙按上表的"允许来源"设置，业务主机之间不互相开放这些端口。
- Loki 与 Tempo 接收端没有应用级鉴权，只靠网络限制。若监控主机所在网段还有其他系统，需前置一个带 Basic auth 的反向代理，Telegraf `outputs.loki` 的 `username`/`password` 与 OTLP exporter 的 `OTEL_EXPORTER_OTLP_HEADERS` 分别提供凭据。
- 公网 nginx/Caddy 增加对 `/metrics` 的拒绝规则（V4 `production-config.md:30` 现有"其余未登记入口拒绝"已覆盖；remake nginx `location / { return 404; }` 已覆盖），上线时验证。

### 9.2 凭据

- Grafana 使用独立本地账号或独立 OIDC 应用，不复用 business-admin、service-admin 的管理凭据，不使用用户 SK。
- `/metrics` 抓取 token、Telegraf `prometheus_client` 的 Basic auth 口令、Telegraf 到 Loki 的推送凭据（如启用）、Telegraf PG 只读角色口令，各自独立，以文件形式挂载（`*_FILE`），权限 0400，不进镜像、不进 compose 明文、不进日志（`docs/DOCKER_V0_V1_ISOLATION_DESIGN.md` 的 secrets 规定）。
- 不复制生产凭据到测试或本地监控栈。本地验证用独立生成的 token 和隔离库。
- PG 监控角色只读：`pg_monitor` 预置角色 + 指定表的 `SELECT` 或计数视图，不授正文列。

### 9.3 访问与数据

- Grafana 角色：Viewer（默认）、Editor（少数开发）、Admin（1-2 人）。Loki 中含 `admin_id`、`tenant_id`，Explore 权限只给 Editor 以上。
- Telegraf 的 `docker_log`/`docker` 需要 Docker Engine API。Docker socket 即使只读挂载，也能调用完整 API（包括创建特权容器），等于宿主 root。做法：Telegraf 不直接挂 socket，改连一个 socket 代理容器，代理只放行 `GET /containers/json`、`GET /containers/{id}/json`、`GET /containers/{id}/logs`、`GET /containers/{id}/stats`，拒绝所有 `POST`/`DELETE`。代理容器挂 socket，但不加入业务网络、不发布端口。
- Telegraf 的 V4 主机用户只加入 `systemd-journal` 组，不加入 `docker` 或 `sudo`。
- Loki、Tempo 关闭多租户（`auth_enabled: false`），由网络和 Grafana 控制访问；若与其他项目共用，再开启租户头。

---

## 10. 分阶段实施

remake 中 xinyuzhou-api、communication-node、service-admin-server、部署配置可按本文实施（仍需按 `xyuno-backend/AGENTS.md` 做针对性等价验证）。xyuno-v2 部分全部需要该仓库另行授权。

### P0：结构化日志、Loki、基础指标、传播骨架

| 改动 | 文件/模块 |
| --- | --- |
| 新增 telemetry 模块：`logEvent()`、metrics registry、`/metrics` listener（`XYUNO_METRICS_LISTEN`，默认关闭）、traceparent 解析与生成（不导出） | `api/src/infrastructure/telemetry/*`（新建）。业务层不依赖它，只在 api/runtime/data/infrastructure 层调用 |
| access log 追加字段（4.3）与 HTTP 直方图 | `api/src/api/middleware/access-log.ts` |
| 公网 listener 忽略入站 trace，内部 listener 接受 | `api/src/api/http-app.ts`、`review-http.ts`、`cases/archive-listener.ts`、`security-audit/moderation-listener.ts`（只传参数） |
| 出站注入 traceparent | `review-http.ts` `sendAdmin`、`api/src/runtime/inference-moderation.ts` 护栏 POST、case delivery、UserSync |
| 连接池 gauge 与取连接直方图 | `api/src/data/database.ts`（读属性）、`api/src/runtime/moderation-monitor.ts`（同一回调多一次 observe）、client 组合根 |
| 定时任务指标 | `api/src/runtime/business-admin.ts:303-385`，每个回调加计数与时间戳 |
| 护栏指标 | `inference-moderation.ts`、`moderation-monitor.ts` |
| 结果未知 / revision 冲突计数 | `api/src/api/middleware/http-request.ts` `sendFailure` |
| communication-node：`comm.forward` JSON 日志、错误日志改为 code、手写 `/metrics` | `comm/transport.mjs`、`comm/controller.mjs`、`comm/main.mjs` |
| service-admin-server：access log、HTTP 指标 | `sa/src/runtime/server.ts` |
| 部署：json-file 轮转、Telegraf 与 socket 代理服务、`/metrics` 内网端口发布、nginx JSON log_format 与清除 trace 头、stub_status | `xyuno-backend/deploy/containers/compose.yaml`、`nginx.conf`、`deploy/versions/compose.v1.yaml`、`deploy/versions/web/*.conf` |
| Telegraf 配置：`common.conf` 与按主机的 `client.conf`/`business.conf`（2.6）；脱敏规则样本与回归配置 | 新建 `xyuno-backend/deploy/observability/telegraf/` |
| 监控栈：Prometheus（抓取配置、规则）、Alertmanager（null receiver）、Loki（含 ruler 与 `retention_stream`）、Grafana（数据源与看板预置） | 新建 `xyuno-backend/deploy/observability/`（compose 与配置），不并入业务 compose |

验收：

1. 未设置任何监控变量时，`bun test` 与现有集成测试全部通过，access log 输出与改动前逐字段比较只多出新增字段。
2. `curl -s -H "Authorization: Bearer $(cat token)" http://<内网>:9464/metrics | grep xyuno_db_pool_connections` 能看到 `pool="admin"`、`pool="guardrail"`；无 token 返回 401；从公网 nginx 访问 `/metrics` 返回 404。
3. 发起一次带护栏的对话，在 Loki 中 `{env="staging"} |= "<trace_id>"` 能同时查到 client access、两个 `comm.forward`、business-admin 护栏内部 listener 的 3 条 access。
4. 停掉 business-admin 的 `security_audit_sync` 依赖（隔离环境），`xyuno_job_last_success_timestamp_seconds{job="security_audit_sync"}` 停止更新，告警在阈值后触发并显示在 Grafana。
5. 分两次验证，业务请求成功率和 p95 都不变：
   - 停 Loki 5 分钟后恢复：Telegraf 缓冲内的日志补齐，`internal_write_metrics_dropped` 为 0（5 分钟日志量小于 `metric_buffer_limit` 时）。
   - 停 Telegraf 5 分钟后恢复：按 `statefile` 从停止时的位置补读，期间日志在 Loki 中补齐。重复比较停机前后 json-file 行数与 Loki 行数。
6. 在 Loki 中搜索 `Bearer `、`Authorization`、`Signature=`、11 位手机号模式，结果为 0；`[REDACTED` 命中计数为 0。脱敏规则回归（4.5）通过。
7. Prometheus 中各应用和 Telegraf 目标 `up == 1`；停掉一个 client 容器，"实例 down"告警在 1 分钟后出现在 Grafana。
8. 6.7 开销预算达标（`bench-guardrail.local.ts` 对比）。

回滚：撤销环境变量（`XYUNO_METRICS_LISTEN`、`OTEL_*`）即恢复原行为；代码层面每项一个 commit，可单独 revert。监控栈独立 compose，停掉不影响业务。

### P1：Tempo、采样、V4 接入、PG 采样

| 改动 | 文件/模块 |
| --- | --- |
| 启用 OTLP 导出、头部采样 10%、属性白名单 processor | `api/src/infrastructure/telemetry/*` |
| 业务调用点 span（6.5 v1 链路与管理调用） | 同 P0 的调用点 |
| communication-node 生成 span、改写 traceparent、无依赖 OTLP 发送器 | `comm/transport.mjs` |
| Tempo 部署，Grafana 数据源关联（derived field、tracesToLogs、exemplar） | `deploy/observability/` |
| `pg_stat_activity` 5 s 快照 | Telegraf `postgresql_extensible`（5.5 基础设施），只发往 Loki |
| 前置验证：Bun 下 prom-client 默认指标、exemplar、OTel SDK、AsyncLocalStorage 传播 | 本地脚本，结果记录到 `docs/records/` |
| V4（需授权）：`createAppServer` 指标与 access log、chat-server WS/生成/worker 指标、IPC 信封 `tp`、gateway 日志加 `trace_id=`、V4 主机 Telegraf（journald、cpp_bridge `/health`、gateway 健康探测、主机与 PG17 指标）、journald 配置、`input_moderation.client_report` 字段收敛 | `v2/packages/server-runtime/http.mjs`、`v2/apps/chat-server/src/modules/*`、`v2/apps/gateway/src/server.cpp`/`service.cpp`、`v2/apps/player-server/src/modules/auth/moderation-report.mjs`、`v2/deploy/native/*` |

验收：

1. Tempo 中一条 v1 对话 trace 含 6.5 列出的所有层级，`comm.forward.in` 的父是 `comm.forward.out`。
2. 向阿里云模拟器注入 2 s 延迟，Grafana 护栏面板 p95 上升，点击 exemplar 跳到对应 trace，trace 中 `provider aliyun` span 约 2 s。
3. 关闭 Tempo，业务不受影响，`xyuno_telemetry_dropped_total{kind="span"}` 增长。
4. 护栏基准 p95 增量 < 5 ms。
5. 在 Tempo 中按 `db.statement`、`url.full`、`http.request.header` 搜索为空。

回滚：`OTEL_SDK_DISABLED=true`；communication-node 用环境变量关闭 span 生成，恢复为原样透传头部。

### P2：C++ 原生 trace、完善

| 改动 | 说明 |
| --- | --- |
| 采样比例调整 | 按 P1 实测调整头部采样（6.3）；tail sampling 不在本方案内，需要时另行评估 |
| gateway opentelemetry-cpp | 需 V4 授权；验证 advisory lock 单实例和启动结算流程不变 |
| Tempo metrics-generator、服务拓扑图 | |
| outbox `trace_parent` 列（可选） | schema 变更，需单独批准 |
| 看板与告警按 P0/P1 运行数据调整阈值 | |

验收：采样比例调整后 6.7 开销预算仍达标；gateway 改动后，在隔离环境中 kill 进程重启，`gw_requests` 的 `request_state_unknown` 结算结果与改动前一致。

回滚：采样比例改回 P1 值；gateway 编译开关关闭 OTel。

---

## 11. 风险与待决项

1. **Bun 兼容性**（未验证）。需验证：`prom-client` 的 `collectDefaultMetrics`（event loop lag 依赖 `perf_hooks.monitorEventLoopDelay`，GC 依赖 `PerformanceObserver` 的 gc 条目）、OpenMetrics exemplar、`@opentelemetry/sdk-trace-base` 与 `AsyncLocalStorageContextManager` 在 Bun 1.4.4 下跨 `await`、Express 5 中间件、`pg` 回调的 context 传播。备选：event loop lag 用 `setInterval` 漂移自测（1 行计时）；GC 指标放弃；context 传播失败时改为显式把 span 作为参数传给出站调用点（调用点数量有限，见 P0 表）。
2. **监控开销**：预算见 6.7。护栏 SLO 余量只有 20-45 ms，任何插桩先过基准。
3. **日志量**：设计值约 4 GB/天原始、0.5 GB/天落盘（估算，2.5 节）。上线一周后按实测调整保留期与 access 采样（如 2xx 健康请求不入 Loki）。
4. **方案甲/乙**（`docs/V4_INTEGRATION_RESEARCH_20261221.md`，未定）：本文的传播规则只依赖"内部调用经可信通道、公网入口新建根 trace"。无论 V4 经 communication-node 调 business（甲）还是另走通道（乙），只要该通道是已鉴权内部通道并透传 `traceparent`，trace 模型不变。若乙方案引入新的代理或消息队列，需在该节点补 3.5 同等处理。UserSync（20 账户/5 s，3 并发）属 business 主动拉取，按定时任务建模，与方案无关。
5. **告警外发渠道**：本轮不外发（7.4）。是否外发、用何渠道、谁值班，由用户决定。
6. **保留期**：14/30/90 天与 Tempo 7 天为建议。审计相关 90 天是否满足合规，或需要更长（正式审计仍在 PG），需用户确认。
7. **自建还是托管**：自建需一台监控主机与运维；托管（Grafana Cloud、阿里云 SLS/ARMS）涉及日志中 admin_id/tenant_id 存放在第三方，需合规判断。
8. **communication-node 是否允许新增依赖**：P1 默认手写无依赖 OTLP 发送器（约 100 行）；若允许引入 `@opentelemetry/*`，代码更少但打破现有零依赖。
9. **线上护栏可用性 SLO 数值**：基准为失败 0，线上燃烧率需要非零预算，建议 99.9%，需确认。
10. **Telegraf PG 只读角色**：需要 DBA/用户批准在 Client 库、Business 库、V4 PG17 上创建只读监控角色。
11. **xyuno-v2 授权**：所有 `v2/` 改动、journald 配置、Caddy 规则核对需该仓库授权。授权前 V4 侧只能做不改 v2 代码的部分，即在 V4 主机部署 Telegraf：读 journald、`inputs.http` 抓 cpp_bridge `/health`、`http_response` 探测 gateway `/health/live|ready`、主机指标、PG17 指标。这一步虽不改代码，仍是对 V4 主机的部署变更，需要主机运维授权。
12. **未确认的端口**：cpp_bridge 端口、Python webui 19090 绑定地址，接入前需在目标机上用 `ss -ltnp` 核实。
13. **Telegraf state 文件**：state 读写失败会让 Telegraf 停止采集（2.6）。缓解：state 放持久卷，"Telegraf 无数据"告警（7.3）。
14. **Loki 中是 logfmt 而非原 JSON**：`outputs.loki` 的行为（2.6）。查询写法与初版不同（`| logfmt`、derived field 正则），看板和 ruler 规则按 logfmt 编写。若以后需要保留原 JSON，可改用 Alloy 读日志，Telegraf 只负责指标。
15. **journald cursor**：`journalctl --cursor-file` 在 Telegraf 被强杀时可能回退，导致重复行（2.6）。上线前在 V4 主机实测；重复不可接受时，V4 主机改用 Alloy 读 journald。
16. **业务主机开放内网抓取端口**：改为 Prometheus 拉取后，业务主机需对监控主机开放 9464 起和 9273 端口（9.1）。若安全要求"业务主机零入站"，改回推送模式：Telegraf 抓应用 `/metrics` 后 remote write，代价是失去 `up`、staleness 与 exemplar（2.2）。
17. **trace 跨主机直发**：应用到 Tempo 的 OTLP 跨主机。网络抖动时只丢 span，不影响请求（6.2）；Tempo 接收端无鉴权，靠网络限制（9.1）。
