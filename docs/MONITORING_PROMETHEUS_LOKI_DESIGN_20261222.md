# 监控设计：Prometheus 指标与 Loki 日志（2026-12-22）

> **方向变更（2026-12-29）：** 不改 `xyuno-v2`，不做 V4 节点接入，最终由 v1 取代 V4（[差距清单](V4_FEATURES_ON_V1_GAP_20261229.md)）。本文中需要改 `v2/` 代码的建议都不再实施；V4 下线前如需观测，只做不改代码的主机侧采集（journald、健康探测、主机与 PG 指标）。用户流量回到 v1 Client，文中标为 V4 的对话、WS、worker、支付恢复类指标改在 v1 Client 与 worker 上埋点。第 11 节第 4 条（方案甲/乙）作废，第 11 条（xyuno-v2 授权）只剩主机侧部分。

本文给出 remake business 侧与 xyuno-v2（芯宇宙 V4）的统一监控方案，只覆盖指标和日志。只做设计，不改代码。

路径约定：
- `api/` 指 `xyuno-backend/services/xinyuzhou-api/`。
- `comm/` 指 `xyuno-backend/services/communication-node/`。
- `sa/` 指 `xyuno-backend/services/service-admin-server/`。
- `v2/` 指 `/Users/markqin/xb-project/xyuno-v2/`。该仓库只读，本文中所有 `v2/` 的改动都是建议，实施需要该仓库另行授权。

数字分两类：带文件行号的是代码或已有记录中的事实；标"估算"的是推算，依据写在旁边。

修订记录：

- 2026-12-22：初版，含 Prometheus、Loki、分布式 tracing（OpenTelemetry SDK + Tempo），采集端为 Grafana Alloy。
- 2026-12-23：采集端改为 Telegraf；指标改为 Prometheus 直接拉取。夜莺（Nightingale）评估结论见 2.2。
- 2026-12-23：用户决定本轮不做 tracing。删除 OpenTelemetry SDK、Tempo、span、采样、exemplar 相关内容；文件名去掉 `TRACING`。跨进程查日志改用只写日志的关联 ID（第 3 节），不引入任何 SDK。tracing 的评估结论保留在 2.2，供以后参考。

---

## 1. 目标、非目标与范围

### 1.1 目标

1. 回答两类问题：现在哪里慢或在失败（指标），出错时的上下文和经过了哪些进程（日志）。
2. 让护栏 SLO（生成前检测 p95 ≤ 350 ms、失败 0，`docs/CAPACITY_REMEDIATION_PLAN_20261221.md:186`）可以在线上持续度量，并能定位类似那次 487 ms 的离群（同文件 `:384`，当时没有 `pg_stat_activity` 采样）。
3. 定时任务停滞、积压增长、连接池等待、供应商限流、结果未知增加时有告警。
4. 一轮对话的护栏调用会经过 client → communication-node → communication-node → business-admin/moderation 四个进程。用一个关联 ID 能在 Loki 里一次查出这几个进程的日志。

### 1.2 非目标

- 本轮不做分布式 tracing：不引入 OpenTelemetry SDK，不部署 Tempo，不生成 span，没有瀑布图。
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
| remake | communication-node（每实例旁一个 mTLS 代理，Node 22） | 业务方向 18091→18089、client→business→18090 | `comm/transport.mjs:45-52`，`comm/README.md:3` |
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
| 展示 | 看板、Explore、从指标面板跳到同时段日志 | Grafana |
| 应用库 | 指标 | `prom-client`（拉取）。日志沿用现有 `console.log` JSON 写法，不引入日志库 |

数据流按类型分两条，互不依赖：

- **指标**：Prometheus 拉取。应用 `/metrics` 由 Prometheus 直接抓；主机、容器、PG、nginx、cpp_bridge 等由本机 Telegraf 采集后，经 `outputs.prometheus_client` 暴露一个端点，再由 Prometheus 抓。
- **日志**：应用写 stdout → Docker json-file 或 journald → 本机 Telegraf 读取、解析、脱敏 → `outputs.loki` 推到 Loki。

Telegraf 承担了 node_exporter、postgres_exporter、sql_exporter、json_exporter、nginx-prometheus-exporter、blackbox_exporter、cAdvisor 和日志采集器的职责。每台主机只多一个进程。

### 2.2 备选与取舍

| 备选 | 优点 | 不选的原因 |
| --- | --- | --- |
| Grafana Alloy 代替 Telegraf（初版选择） | 原生读 journald；写入 Loki 时保留原 JSON；脱敏 pipeline 写法直观 | 用户指定 Telegraf。Telegraf 的代价见 2.6：journald 需经 `journalctl` 中转；写入 Loki 的行是 logfmt 而非原 JSON |
| 夜莺（Nightingale） | 告警规则管理、业务组分权、事件流水线、国内通知渠道（飞书/钉钉/企业微信）、中文界面 | 它是告警引擎加看板，不存数据，后端仍需 Prometheus 与 Loki；还额外依赖 MySQL 与 Redis。本轮不外发告警（7.4），它的主要优势用不上。以后需要外发和告警分派时，可用它替换 Alertmanager，指标与日志后端不变 |
| Prometheus 经 remote write 接收 | 业务主机无需开放入站端口 | 经 Telegraf 中转会丢失 `up` 和 staleness 标记，"实例 down"告警要另想办法。改为 Prometheus 直接拉取，代价是业务主机对监控主机开放内网抓取端口（9.1） |
| 托管服务（Grafana Cloud、阿里云 SLS/ARMS） | 免运维 | 日志含 admin_id、tenant_id，出境或第三方存储需要合规决定；列为待决项 11.7 |
| 分布式 tracing（OpenTelemetry SDK + Tempo） | Grafana 中有跨进程瀑布图，能看到进程内各段耗时 | 本轮不做（用户决定）。需要在应用代码里加 OpenTelemetry SDK 插桩，remake 主进程运行在 Bun 上，SDK 兼容性未验证 |
| 分布式 tracing（Grafana Beyla / OBI，eBPF 零代码） | 应用不改代码 | [OBI 支持矩阵](https://github.com/open-telemetry/opentelemetry-ebpf-instrumentation/blob/main/SUPPORT_MATRIX.md)不含 Bun；Node.js 的跨请求关联依赖经 Node inspector 注入的 agent，Bun 上大概率无效（推断，未实测）。加密流量只能用 TCP 选项传递上下文，经终止连接的代理（即 communication-node）会丢失。需要接近 root 的权限和内核 5.17+。V4（Node ≥ 22）以后可以单独评估 |

以后若要做 tracing，第 3 节的关联 ID 可以换成 W3C `traceparent` 的 trace_id，日志字段和传递路径不变。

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
    G[Grafana]
  end
  P -- "拉取 应用 /metrics :9464+、Telegraf :9273（内网，Bearer/Basic）" --> HostClient & HostBiz & HostV4
  TG1 & TG2 & TG3 -- "loki push（内网）" --> L
```

要点：

- 指标是监控主机向业务主机拉取；日志是业务主机向监控主机推送。全部走内网或 WireGuard，不经公网。
- 业务主机只对监控主机的源地址开放两类入站端口：应用 `/metrics`（9464 起，每个进程一个）和 Telegraf 的 `prometheus_client`（9273）。由安全组或主机防火墙按源 IP 限制，端点本身再要求凭据（5.3、9.1）。
- 应用进程不向监控主机发起任何连接。监控栈全部停掉时，应用行为不变。
- 监控主机不与业务 PG 同机，避免 Prometheus 压缩和 Loki 写入抢磁盘 IO。

#### Docker compose 部署（remake）

现状：`xyuno-backend/deploy/containers/compose.yaml` 无 `logging`、无 `healthcheck`；`nginx.conf` 无 `log_format`、无 `$request_id`。`deploy/versions/compose.v1.yaml:117` 只给 service-admin 配了 healthcheck，`deploy/versions/web/nginx.conf:7` 把 access_log 写 stdout。

建议：

1. 每个服务加 `logging: {driver: json-file, options: {max-size: "50m", max-file: "5", tag: "{{.Name}}"}}`。单容器最多 250 MB，防止 Docker 默认不轮转写满磁盘。
2. 增加 `telegraf` 服务。`inputs.docker_log` 与 `inputs.docker` 经 Docker Engine API 读日志和容器指标，需要访问 Docker socket。socket 只读挂载仍等于完整 API 权限，前置一个只放行读接口的 socket 代理（如 docker-socket-proxy），Telegraf 只连代理，见 9.3。
3. Telegraf 挂载一个可写卷保存 `statefile`（2.6），用于重启后从上次位置继续读日志。
4. 应用 `/metrics` 只发布到宿主机内网地址：`ports: ["${XYUNO_HOST_INTERNAL_IP}:9464:9464"]`。client-a/b 用不同宿主端口（9464、9465）。不发布到 `0.0.0.0`。
5. Telegraf `prometheus_client` 的 9273 同样只发布到内网地址。

#### systemd + journald 部署（V4）

现状：`v2/deploy/native/xyuno-v4.service` 通过 `pm2-runtime` 前台运行，输出进 journald；无 journald 大小限制配置。

建议（需 V4 仓库与主机授权）：

1. `/etc/systemd/journald.conf.d/xyuno.conf`：`SystemMaxUse=4G`、`SystemMaxFileSize=256M`、`MaxRetentionSec=14day`。Loki 是长期副本，本机 journald 只做缓冲。
2. Telegraf 以 systemd 服务运行（用户 `telegraf`，加入 `systemd-journal` 组以读取 journal）。Telegraf 没有原生 journald 输入，用 `inputs.execd` 常驻运行 `journalctl -f -o json -u xyuno-v4.service -u xyuno-v4-lingxin.service --cursor-file=...`，配置见 2.6。pm2-runtime 默认给每行加进程名前缀，Telegraf 用 `processors.regex` 拆出 `role`。
3. 各角色 `/metrics` 监听本机内网网卡地址的 9464-9467（不监听 `0.0.0.0`），安全组只放行监控主机。

### 2.4 存储与保留期

| 数据 | 保留 | 理由 |
| --- | --- | --- |
| Prometheus 原始样本（15 s 抓取） | 30 天 | 覆盖月度 SLO 窗口 |
| Prometheus 降采样 | 不做 | 当前规模不需要 |
| Loki：access（`event=api_access`、`comm.forward`、nginx） | 14 天 | 排障窗口 |
| Loki：业务事件与错误（`level>=warn`、`guardrail.*`、`background_failure`、`generation.*`） | 30 天 | 跨周回溯 |
| Loki：与审计相关的运行事件（`audit_retention*`、权限拒绝、communication-node 未授权调用） | 90 天 | 用于对照审计；正式审计仍在 PG |
| Loki：`pg_stat_activity` 快照 | 7 天 | 只用于近期延迟离群排查 |

Loki 按 stream 设置保留：`retention_stream` 以 `event_class` label 区分（见 4.4）。

### 2.5 资源估算（数量级，全部为估算）

依据：设计值每日对话轮次约 105 万、护栏 105 次/秒（`docs/CAPACITY_TARGETS_20261221.md:31,33`）。

- **日志量**：每轮 1 条 client access + 3 条护栏内部 listener access（`api/src/api/security-audit/moderation-listener.ts:20` 已挂 access log）+ 6 条 communication-node 转发日志（3 次护栏 × 2 个节点，P0 新增）+ 若干业务事件，按 12 条/轮、每条 400 B 计，约 5 GB/天原始。Loki 压缩比按 8-10 倍，落盘约 0.6 GB/天，14-30 天约 12 GB。`pg_stat_activity` 快照每 5 s 一批、每批约 50 行，约 0.4 GB/天原始。现行口径 17 万轮/天约为设计值的 1/6。
- **指标序列**：HTTP 直方图 `api_id` 实际命中的路由按 150 条、`status_class` 3 个、bucket 14 个，单进程约 6,300 条；全部进程合计约 3-5 万条活跃序列。Prometheus 内存约 3 KB/序列，约 150 MB；落盘约 1.5 B/样本，5 万序列 15 s 抓取约 0.4 GB/天，30 天约 13 GB。
- **监控主机**：4 vCPU、8 GB 内存、100 GB SSD 足够 Prometheus、Loki、Grafana，留 2 倍余量。
- **Telegraf**：每台主机约 0.1-0.3 核、50-150 MB 内存，外加内存中的输出缓冲（`metric_buffer_limit`，见 2.6）。

### 2.6 Telegraf 配置要点

Telegraf 用 TOML 配置。下面是每类主机共用的骨架，部署时放在 `xyuno-backend/deploy/observability/telegraf/`，按主机拆成 `common.conf` 加 `client.conf`/`business.conf`/`v4.conf`。凭据一律从文件读取（`@{secretstore:...}` 或环境变量指向 `*_FILE`），不写进配置。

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
   - 计算 `event_class`（`access`/`event`/`audit_related`/`pg_activity`/`plain`，规则见 4.4）和缺省 `level`（规则见 4.2）。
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

| 用途 | Telegraf 插件 | 说明 |
| --- | --- | --- |
| 主机 | `cpu`、`mem`、`disk`、`diskio`、`net`、`netstat`、`system`、`processes`、`kernel` | 指标名为 `cpu_usage_idle`、`disk_used_percent` 等，告警按此命名 |
| 容器 | `docker` | 与 `docker_log` 共用 socket 代理 |
| PG 内置统计 | `postgresql`（`pg_stat_database`、`pg_stat_bgwriter`） | 只读角色，单连接 |
| PG 自定义查询、`pg_stat_activity` 采样 | `postgresql_extensible` | 查询见 5.5"积压"和"基础设施"；每条查询单独设 `interval` |
| nginx | `nginx`（读 `stub_status`） | |
| cpp_bridge | `http` + `data_format = "json_v2"` | 抓 `/health`，输出 `xyuno_bridge_*` |
| 健康探测 | `http_response` | 探测 `/healthz`、gateway `/health/live|ready`；`/readyz` 间隔 ≥ 60 s |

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

## 3. 跨进程日志关联

不做 tracing 后，跨进程排障靠日志里的关联 ID：一轮对话或一次管理操作在入口处生成一个 ID，随内部 HTTP 调用传给下游，每个进程的日志都记录它。在 Loki 里按这个 ID 搜索，就能查出这次操作经过的所有进程及各自的 `duration_ms`。

这只是一个日志字段和一个请求头，不需要任何 SDK，不产生额外的网络连接。

### 3.1 格式与请求头

- 字段名 `correlation_id`，值为 32 位小写 hex（16 字节随机数）。
- 请求头 `X-Xyuno-Correlation-Id`，只在内部调用中出现。
- 合法性检查：`^[0-9a-f]{32}$`。不合法时视为没有，按 3.2 新生成。

### 3.2 生成与接受规则

| 入口 | 处理 |
| --- | --- |
| 公网 nginx（V1 `deploy/versions/web/*.conf`、remake `deploy/containers/nginx.conf`、V4 Caddy/edge） | 清除该请求头（`proxy_set_header X-Xyuno-Correlation-Id "";`） |
| 公网 listener：client 18085、business-admin 18087、service-admin 18086、V4 18084 | 忽略入站值，每个请求新生成 |
| 内部 listener 18089 / 18090 / 18091 | 只能经 communication-node（已验证 mTLS 对端）或本机回环到达。入站值合法则沿用，否则新生成 |
| 定时任务、UserSync 批次、outbox 投递批次 | 每次实际执行新生成一个 |
| WS 每轮对话（V4 chat-server） | 每轮新生成一个，不按连接复用 |

内部 listener 上 access log 中间件先于 Bearer 校验执行（例如 `api/src/api/review-http.ts:174` 先 `accessLog`，`:175` 起才校验 Bearer）。一个带伪造关联 ID 的未授权请求也会在日志里留下这个 ID。影响只是日志里多一条无关记录，且该请求本身会被 401 拒绝。设计上接受这一点，不调整中间件顺序。

### 3.3 进程内传递

- 入站时由 `accessLog` 中间件确定关联 ID，放进 `AsyncLocalStorage`。同一请求中的 `logEvent()` 和出站调用点从中读取。
- 需要传递的出站调用点只有这几处：`review-http.ts` 的 `sendAdmin`、`api/src/runtime/inference-moderation.ts` 的护栏 POST、case delivery、UserSync。
- `AsyncLocalStorage` 在 Bun 1.4.4 下跨 `await`、Express 5 中间件、`pg` 回调是否可靠未验证（11.1）。不可靠时改为显式把关联 ID 作为参数传给上面这几个调用点；它们都在 api/runtime/infrastructure 层，不进入业务层接口。
- 业务层不感知关联 ID，不新增参数。

### 3.4 不向外部发送

对外部供应商（阿里云内容安全、DashScope/Qwen、Gemini、OSS、STS、DirectMail、微信支付、支付宝、旧 Python 管理端）的请求一律不带该请求头。只在 3.3 列出的内部调用点显式设置，默认不设置。

### 3.5 现有标识映射

| 现有标识 | 位置 | 含义 | 在监控中的处理 |
| --- | --- | --- | --- |
| `X-Request-Id`（响应头）/ `request_id` | `api/src/api/middleware/access-log.ts:26,31,43` | 本进程本次 HTTP 请求 ID，每请求 `randomUUID()` | 保持不变，不读取入站值，不改成关联 ID。一次操作经过的每个进程各有自己的 request_id |
| `X-Parent-Request-Id` / `parent_request_id` | 发送 `api/src/api/review-http.ts:133`；接收 `:181-182`（只接受 36 位 UUID 形态） | business-admin → client 管理调用时上游的 request_id | 保留，与 correlation_id 并列记录 |
| `Idempotency-Key` | `review-http.ts:134`；`router.ts` 中代码变量名 `requestId` | 业务幂等键，与日志 request_id 不同 | 不记原值，只记 `idempotency_key_hash` = SHA-256 前 16 hex。用于找同一业务请求的多次重试 |
| `supplierRequestId` | `api/src/infrastructure/inference/provider-transport.ts:37` | 供应商响应头 `x-request-id` | 日志字段 `supplier_request_id`，供应商工单时使用 |
| `X-Auth-Request-Id`（V4） | `v2/packages/server-runtime/auth/diagnostics.mjs:8-11` | 认证请求 16 hex，接受入站同格式值 | 保留，只做对号用，不作为信任依据 |
| gateway `X-Request-ID` | `v2/apps/gateway/src/server.cpp:413,443` | gateway 逻辑请求 ID（`logical_id_` 或 uuid） | gateway 日志里已有 `request=`（`service.cpp:869`）。V4 chat-server 记录它，即可把 chat-server 日志与 gateway 日志对上，不需要改 C++ |
| cpp_bridge `request_id=` | `v2/libs/cpp_bridge/src/main.cpp:1086-1093` | 取自响应头 `X-Request-ID` | 不改 C++，Telegraf `processors.regex` 解析为日志字段 |
| `X-Xyuno-Peer-Node` | `comm/transport.mjs:54`；接收端删除并按 mTLS 对端重写 | 发送方节点 ID | 日志字段 `peer_node` |
| `reply.timing` 的 `ref` | `v2/apps/chat-server/src/modules/agent/reply-timing.mjs` | request_id 的 SHA-256 截断 | 保留现状，开关仍默认关 |

### 3.6 communication-node

事实：`comm/transport.mjs:57-69` 的 `headers()` 透传所有非逐跳头，只去掉 `x-forwarded-*`、`forwarded`、`x-real-ip`、`x-ssl-*` 和 `x-xyuno-peer-node`。因此 `X-Xyuno-Correlation-Id` 不需要改代码就能原样过两跳代理。communication-node 无 `package.json`，不依赖第三方包。

P0 改动：

- 不改头部处理。
- 每次转发写一行 JSON 日志 `event=comm.forward`，字段：
  - `correlation_id`：从入站请求头读取，不合法则为空。communication-node 不生成新值。
  - `direction`、`method`、`path_label`（白名单路由名，参照 `transport.mjs:45-52` 的 `route()`，未命中记 `other`）、`peer_node`、`status`、`duration_ms`。
  - `outcome`：`completed`/`upstream_error`/`timeout`/`aborted`/`forbidden`/`not_admitted`。
  - 不读正文、不记查询串、不记任何头部值。
- 超时与结果未知沿用现有行为：超时销毁连接、不重发（`comm/README.md` "运行顺序"第 5 步之后段落）。日志只记录 `outcome=timeout`，不改变状态码与重试。
- 现有纯文本 `console.error(... error.message)`（`comm/controller.mjs:134,162,170`、`comm/transport.mjs:187`）可能带出对端地址或 TLS 细节。改为 JSON `event=comm.control_*`，只记 `error.code`（白名单正则 `^[A-Z0-9_]{1,64}$`）和 `error.name`，不记 message，与 `failure-diagnostic.ts` 的策略一致。

### 3.7 WebSocket 与异步边界

| 边界 | 方式 |
| --- | --- |
| WS 连接（V4 chat-server） | 连接建立和关闭各一条日志：`event=ws.open` / `ws.close`，记 `connection_id`（连接建立时生成的随机 16 hex，不是账号 ID）、`path_label`、`close_code`、持续时长。拒绝时 `event=ws.rejected`，记原因类别（例如 `socket.mjs:410` 的 256 上限、`1013 Input too fast`、`1008 Authorization failed`）。每轮对话的日志同时带 `connection_id` 和 `correlation_id` |
| V4 Node IPC worker pool | 主进程发给 worker 的任务消息信封增加可选字段 `cid`（correlation_id）。heartbeat 不带。需 V4 授权 |
| PG LISTEN/NOTIFY（V4） | 不改 payload 格式。消费方新生成关联 ID，日志记 `notify_channel` 和业务对象 ID（若 payload 已有），按对象 ID 关联 |
| outbox（`case_archive_outbox`、`client_reporting_outbox`、`moderation_unavailable_outbox`） | 不改表结构。入队处日志记 `outbox`、`outbox_id`、`correlation_id`；投递批次日志记 `outbox_id` 和自己的 `correlation_id`。按 `outbox_id` 在 Loki 中把两段对上 |
| business-admin 定时任务 | 每次实际执行（未被 in-flight 跳过）生成一个关联 ID，用于该次执行的日志。空转 tick 只计指标不写日志 |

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
| `correlation_id` | 有上下文时 | 见第 3 节 |
| `request_id` | HTTP 请求内 | 见 3.5 |
| `outcome` | 结果类事件 | 有限枚举 |
| `code` | 失败时 | 业务错误码或白名单 code |
| `failure` | 5xx 时 | `failureDiagnostic()` 输出，原样保留 |
| `duration_ms` | 计时事件 | 两位小数 |
| `admin_id`、`admin_role`、`tenant_id` | 管理请求 | 沿用现有 access log 字段 |

### 4.2 level 规则

- `error`：5xx、后台任务失败（`background_failure`）、结果未知（`*_result_unknown`）。
- `warn`：降级路径（`dashboard_index_fallback`、`ingest_metrics_batch_fallback`）、429、communication-node 未授权调用（`transport.mjs:78`）、重试。
- `info`：access、任务完成、状态变化。
- `debug`：默认不输出。

现有日志没有 level 字段。Telegraf（2.6 第 4 步）按规则补：`api_access` 按 `outcome` 映射（`server_error`→error，其余 info）；`background_failure`→error；`*_fallback`→warn；其余 info。应用侧补齐后，以应用值为准。

### 4.3 api_access 的兼容扩展

现有字段（`access-log.ts:40-47`）不改名、不删、不改含义：`event`、`service`、`timestamp`（请求开始时间）、`parent_request_id`、`request_id`、`api_id`、`method`、`status`、`outcome`、`admin_id`/`admin_role`/`tenant_id`、`failure`、`duration_ms`。

只追加：`level`、`ts`（写出时刻，与 `timestamp` 并存）、`role`、`env`、`instance`、`correlation_id`、`idempotency_key_hash`（有则记）、`peer_node`（内部 listener 上由 `X-Xyuno-Peer-Node` 得到）。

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
| `event_class` | `access`/`event`/`audit_related`/`pg_activity`/`plain`，用于保留期 |
| `__name` | `app_log`、`pg_activity`（Telegraf 自动添加） |

`event_class` 的判定（2.6 第 4 步，按顺序取第一个命中）：

1. 来自 `pg_activity` 查询 → `pg_activity`。
2. 行不是 JSON → `plain`。
3. `event` 以 `audit_retention` 开头，或 `comm.forward` 且 `outcome=forbidden`，或 `api_access` 且 `status` 为 401/403 → `audit_related`。
4. `event` 为 `api_access` 或 `comm.forward`，或来自 nginx access log → `access`。
5. 其余 → `event`。

禁止作为 label：`correlation_id`、`request_id`、`tenant_id`、`admin_id`、`account_id`、`api_id`、`status`、`path`、`model`、`event`。这些用 LogQL 过滤，例如 `{env="prod"} |= "<correlation_id>"` 或 `{service="client-server"} | logfmt | api_id="..."`。Loki 的高基数 label 会让 stream 数爆炸，查询和写入都会变慢。

### 4.5 敏感字段

应用侧禁止写入：prompt、对话正文、作品正文、审核原文、SQL 文本与参数、`Authorization`、`Cookie`、`Set-Cookie`、SK、token、签名 URL（含 `Signature=`、`X-Amz-`、`OSSAccessKeyId`、`Expires=` 的查询串）、私钥/证书内容、手机号、邮箱、身份证号、支付账号、原始 Error.message、完整 stack。

错误一律走 `api/src/api/middleware/failure-diagnostic.ts:3-24` 的方式：只记 `Error.name`（`^[A-Za-z][A-Za-z0-9_]{0,63}$`）、受限 `code`（`^[A-Za-z0-9_]{1,64}$`）、最多 5 个源码位置，不记 message。原因写在该文件第 1-2 行：Drizzle 的 message 含 SQL 和绑定参数。新增日志点复用这个函数，不另写一套。

已发现的现存风险（只记录，修改需按各自仓库授权）：

- V4 `input_moderation.client_report`（`v2/apps/player-server/src/modules/auth/moderation-report.mjs:47`）记录 `account_id` 和整个 `segments`。`segments` 不含用户原文，但含 `labels[].description`（供应商返回的描述，截到 160 字符，`:26`）、命中位置 `positions` 和供应商 `requestId`。建议改为只记 `segments` 数量、`riskLevel` 汇总和 label 名称，`account_id` 改为不记或记哈希。
- communication-node `error.message`，见 3.6。

采集端兜底（Telegraf `processors.regex` 与 `processors.starlark`，应用侧规范之外的第二道，配置位置见 2.6）：

`processors.regex` 使用 Go 的 RE2 语法，不支持后行断言（`(?<!...)`），下列规则已按 RE2 写法给出，替换值引用分组用 `${1}`。所有替换值都以 `[REDACTED` 开头，便于在 Loki 中统计命中。

1. `(?i)(authorization|cookie|x-api-key)["']?\s*[:=]\s*["']?[^"',}\s]+` → `${1}=[REDACTED]`。
2. `(?i)bearer\s+[A-Za-z0-9._~+/=-]{8,}` → `Bearer [REDACTED]`。
3. `(?i)([?&](signature|x-amz-[a-z-]+|ossaccesskeyid|security-token|expires|token|sk)=)[^&\s"]*` → `${1}[REDACTED]`。
4. 中国大陆手机号 `(^|[^0-9])1[3-9][0-9]{9}([^0-9]|$)` → `${1}[REDACTED_PHONE]${2}`。
5. `-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----` → `[REDACTED_KEY]`。
6. 单行超过 16 KB 的直接丢弃并计数（`xyuno_log_dropped`，`processors.starlark`），超长行多半是误打印的正文。
7. 命中次数用 Loki ruler 统计 `[REDACTED` 出现次数，大于 0 时告警（见 7.3），说明应用侧有漏网，需要回到代码修。

规则 1-5 要用一组已知样本做回归。样本包含真实格式的 Bearer、签名 URL、手机号、PEM 头尾，以及不应命中的普通数字串和 32 位 hex 关联 ID。回归方法：用一份只含 `inputs.file`、同一组 processors 和 `outputs.file` 的测试配置运行 `telegraf --once`，比对输出。样本放在 `xyuno-backend/deploy/observability/telegraf/testdata/`，不含任何真实凭据。

### 4.6 纯文本日志迁移优先级

| 优先级 | 日志 | 原因 |
| --- | --- | --- |
| 1 | communication-node `console.warn/error`（`comm/transport.mjs:78,187`，`comm/controller.mjs:134,162,170`） | 护栏链路必经；含 error.message |
| 2 | business-admin `background_failure` 等 JSON event | 已是 JSON，只补 `level`、`ts`、`correlation_id` |
| 3 | `guardrail.*`、`generation.*` | 已是 JSON，补字段 |
| 4 | 启动/关闭纯文本（`server.ts:211-213` 的 `listening on`、`Server shutdown failed`） | 频率低，Telegraf 归入 `event_class=plain` 即可 |
| 5 | V4 裸字符串码、gateway key=value | 需 V4 授权；Telegraf 先用 `processors.regex` 或 `processors.parser`（`data_format = "logfmt"`）解析 |

### 4.7 写日志不阻塞业务

- 不引入新日志库。新增一个约 30 行的 `logEvent(event, fields)`，内部 `JSON.stringify` + `console.log`，与现有写法相同。序列化失败时丢弃该行并计入 `xyuno_log_events_dropped_total`，不抛到业务。
- Node 在 Linux 上写管道是同步的。现有行为已如此，本设计不改变写出方式，只控制新增日志的条数（每请求最多 1 条 access + 少量事件，不在循环里打日志）。
- Loki 不可用时，Telegraf 在内存缓冲中保留最多 `metric_buffer_limit` 条，超出丢弃最旧的；Telegraf 自身停止时，日志仍写入 json-file/journald，重启后按 `statefile` 或 journal cursor 从上次位置补读（2.6）。应用不感知。

---

## 5. 指标规范（Prometheus）

### 5.1 命名

- 前缀 `xyuno_`。单位后缀 `_seconds`、`_bytes`、`_total`。直方图统一用秒。
- Telegraf 内置插件的指标保持 Telegraf 原名（`<插件>_<字段>`，如 `cpu_usage_idle`、`postgresql_xact_commit`、`nginx_active`、`http_response_result_code`）。`postgresql_extensible` 自定义查询与 `http`（cpp_bridge）用 `name_override` 命名为 `xyuno_*`。

### 5.2 label

允许：`service`、`role`、`instance`（Prometheus 自动）、`env`、`api_id`（复用 `access-log-paths.ts` 白名单，共 359 行定义，未命中为 `unmatched`）、`status_class`（`2xx`/`3xx`/`4xx`/`5xx`/`none`）、`outcome`、`direction`、`pool`、`job`、`provider`、`reason`（有限枚举）、`model_group`（配置中的模型组，若超过 30 个则只留供应商级别）。

禁止：`tenant_id`、`admin_id`、`account_id`、`user_id`、`request_id`、`correlation_id`、`idempotency_key*`、原始 path、原始错误 message、IP、`operation_id`、`case_id`。按租户的分析走 Loki 查询或业务看板。

`api_id` 已含 method（`access-log.ts:30` 为 `METHOD + ' ' + routeLabel`），HTTP 指标不再单独加 `method`。

### 5.3 暴露方式

- 每个进程一个独立 `/metrics` listener，由 `XYUNO_METRICS_LISTEN` 开启：容器内为 `0.0.0.0:9464`，宿主端口只发布到内网地址（2.3）；原生部署为 `<内网网卡地址>:9465`。不设置则不监听，行为与现在一致。
- Prometheus 直接抓取，`scrape_configs` 用 `authorization.credentials_file` 提供 token。输出 Prometheus 文本格式。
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
| `xyuno_log_events_dropped_total` | counter | | `logEvent()` 序列化失败 |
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
| `xyuno_job_skipped_total` | counter | job, reason（`inflight`/`closed`）；本部署未启用的任务不输出序列 |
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

护栏绑定事务中 `pg_advisory_xact_lock` 的等待不在应用内计时（计时点在事务内部，不为监控改事务代码）。改由 PG 侧观察：`pg_locks` 中 advisory 锁等待数（5.5 基础设施）和 `pg_stat_activity` 快照中 `wait_event=advisory` 的会话。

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

V4 目前不输出 token usage（调研事实），`xyuno_provider_tokens_total` 在 V4 上需从 gateway `finish` 的 `external_usage`（`service.cpp:327`）或 provider 响应中取，属于需授权项。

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
| cpp_bridge 槽位 | Telegraf `inputs.http` + `json_v2` 抓 `/health`（只读，不改 v2 代码）：`accepting_requests`、`active_generation_leases`、`slot_count`、`active_slots`、`busy_slots`、`queued_requests`、`time_valid`、`bundle_active`、`activation_expires_at` → `xyuno_bridge_*` gauge |
| gateway | 只抓 `/health/live`、`/health/ready`（`server.cpp:545-553`），用 Telegraf `http_response`；原生指标以后另行评估 |

#### 基础设施

| Telegraf 插件 | 关注点 |
| --- | --- |
| `postgresql` + `postgresql_extensible`（每个 PG 实例一组，只读角色） | `pg_stat_activity` 按 `state`、`wait_event_type`、`application_name` 计数（`database.ts` 已用 `set_config('application_name', ...)` 区分 Admin_Pool 与 Guardrail_Pool，`:80`）；`pg_locks` 中 advisory 锁等待数；`pg_stat_database` 的 `xact_commit`、`deadlocks`、`temp_bytes`；`pg_stat_statements` 只取 queryid 级耗时 top N，不导出 query 文本 |
| `pg_stat_activity` 采样（`postgresql_extensible`，`interval = "5s"`，`name_override = "pg_activity"`，只发往 Loki） | 每 5 s 一次写入 Loki 的快照，只含 `pid`、`application_name`、`state`、`wait_event_type`、`wait_event`、`backend_type`、`xact_age`、`query_age`，不含 `query` 列。回应 487 ms 离群当时无采样的问题 |
| `cpu`/`mem`/`disk`/`diskio`/`net`/`netstat`/`processes`/`kernel` | CPU、内存、磁盘 IO、磁盘占用、文件描述符、TCP 重传 |
| `nginx` | 开启 `stub_status` 由 Telegraf 读取（原生部署只监听 127.0.0.1；compose 部署放在单独的内部 `server` 块，只 `allow` compose 内部网段，不经公网 listener）；同时把 access log 改为 JSON `log_format`，含 `$request_id`、`$upstream_response_time`、`$status`，不含 `$http_authorization`、`$http_cookie`、`$args` |
| `docker`（可选） | 容器级 CPU/内存，Docker 部署时；经 socket 代理 |

---

## 6. 开销预算

| 项 | 预算 |
| --- | --- |
| 应用 CPU 增量 | < 3%（同负载下，开启与关闭监控对比） |
| 应用 RSS 增量 | < 30 MB/进程 |
| 护栏生成前检测 p95 增量 | < 5 ms（相对 350 ms 的 SLO 余量只有 20-45 ms，`docs/CAPACITY_REMEDIATION_PLAN_20261221.md:319`） |
| 每请求新增日志 | ≤ 1 条 access + ≤ 2 条事件（communication-node 每次转发 1 条） |

验证方法：用现有 `api/tests/bench-guardrail.local.ts` 和 `api/tests/bench-admin-mix.local.ts`，分别在 `XYUNO_METRICS_LISTEN` 未设置与设置两种条件下各跑 5 轮，比较 p95 和进程 CPU。超出预算则撤回对应的采集点。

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
| 监控自身 | Telegraf：`increase(internal_write_metrics_dropped[10m]) > 0`、`increase(internal_write_errors[10m]) > 0`、Telegraf 端点 `up == 0`；某主机 5 分钟无新日志（Loki ruler `absent_over_time`）；Prometheus 规则评估失败；`xyuno_log_events_dropped_total` 增长 | ticket（Telegraf `up == 0` 为 warn） |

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
| 护栏 | 按 direction 的 p50/p95/p99 与 350 ms 线；生成前合计分布；失败按 reason；阿里云延迟、429、配额占用；Guardrail_Pool total/idle/waiting 与取连接 p95；advisory 锁等待（PG）；同时段 `level=error` 的护栏日志面板 |
| 对话 / LLM | 按 provider/model_group 的 TTFT、总时长、超时分类、429、fallback、token 速率；V4 并发生成数、队列等待、worker heartbeat |
| 定时任务与积压 | 9 个任务的最近成功时间、耗时、失败、跳过；三个 outbox 的积压与最老年龄；看板投影与 frozen 待处理 |
| communication-node | 每方向转发速率、延迟、结果类别；未授权调用；准入状态；控制轮询 |
| PG | 每库连接按 `application_name`/`state`/`wait_event_type`；锁等待；事务速率；`pg_stat_activity` 快照日志面板（按时间对齐护栏 p95 面板） |
| V4 网关 | gateway live/ready；bridge 槽位（slot_count/active/busy/queued）、`bundle_active`、`activation_expires_at` 倒计时；unknown 结算；支付恢复 |
| 日志查询 | 输入 `correlation_id`，按时间列出各进程的 access 与事件日志及 `duration_ms`（Grafana 变量 + LogQL `{env="$env"} |= "$correlation_id"`） |

从指标到日志：指标面板与日志面板使用同一时间范围和 `service`/`role` 变量。发现 p95 尖峰后，在同一看板的日志面板里按 `duration_ms` 排序找出慢请求，取其 `correlation_id` 到"日志查询"看板查全链路。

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
| Prometheus 9090、Alertmanager 9093 | 监控主机 | 127.0.0.1 或内网 | 仅 Grafana | |
| Grafana 3000 | 监控主机 | 内网 | 经 VPN 或 SSH 隧道的运维人员 | Grafana 账号（9.2） |

- 以上端口都不暴露公网，不经公网 nginx/Caddy。
- 安全组或主机防火墙按上表的"允许来源"设置，业务主机之间不互相开放这些端口。
- Loki 接收端没有应用级鉴权，只靠网络限制。若监控主机所在网段还有其他系统，需前置一个带 Basic auth 的反向代理，Telegraf `outputs.loki` 的 `username`/`password` 提供凭据。
- 公网 nginx/Caddy 增加对 `/metrics` 的拒绝规则（V4 `production-config.md:30` 现有"其余未登记入口拒绝"已覆盖；remake nginx `location / { return 404; }` 已覆盖），上线时验证。
- 公网 nginx/Caddy 清除 `X-Xyuno-Correlation-Id`（3.2）。

### 9.2 凭据

- Grafana 使用独立本地账号或独立 OIDC 应用，不复用 business-admin、service-admin 的管理凭据，不使用用户 SK。
- `/metrics` 抓取 token、Telegraf `prometheus_client` 的 Basic auth 口令、Telegraf 到 Loki 的推送凭据（如启用）、Telegraf PG 只读角色口令，各自独立，以文件形式挂载（`*_FILE`），权限 0400，不进镜像、不进 compose 明文、不进日志（`docs/DOCKER_V0_V1_ISOLATION_DESIGN.md` 的 secrets 规定）。
- 不复制生产凭据到测试或本地监控栈。本地验证用独立生成的 token 和隔离库。
- PG 监控角色只读：`pg_monitor` 预置角色 + 指定表的 `SELECT` 或计数视图，不授正文列。

### 9.3 访问与数据

- Grafana 角色：Viewer（默认）、Editor（少数开发）、Admin（1-2 人）。Loki 中含 `admin_id`、`tenant_id`，Explore 权限只给 Editor 以上。
- Telegraf 的 `docker_log`/`docker` 需要 Docker Engine API。Docker socket 即使只读挂载，也能调用完整 API（包括创建特权容器），等于宿主 root。做法：Telegraf 不直接挂 socket，改连一个 socket 代理容器，代理只放行 `GET /containers/json`、`GET /containers/{id}/json`、`GET /containers/{id}/logs`、`GET /containers/{id}/stats`，拒绝所有 `POST`/`DELETE`。代理容器挂 socket，但不加入业务网络、不发布端口。
- Telegraf 的 V4 主机用户只加入 `systemd-journal` 组，不加入 `docker` 或 `sudo`。
- Loki 关闭多租户（`auth_enabled: false`），由网络和 Grafana 控制访问；若与其他项目共用，再开启租户头。

---

## 10. 分阶段实施

remake 中 xinyuzhou-api、communication-node、service-admin-server、部署配置可按本文实施（仍需按 `xyuno-backend/AGENTS.md` 做针对性等价验证）。xyuno-v2 部分全部需要该仓库另行授权。

### P0：remake 结构化日志、Loki、指标

| 改动 | 文件/模块 |
| --- | --- |
| 新增 observability 模块：`logEvent()`、prom-client registry、`/metrics` listener（`XYUNO_METRICS_LISTEN`，默认关闭）、关联 ID 的生成、校验与 `AsyncLocalStorage` 存取 | `api/src/infrastructure/observability/*`（新建）。业务层不依赖它，只在 api/runtime/data/infrastructure 层调用 |
| access log 追加字段（4.3）与 HTTP 直方图 | `api/src/api/middleware/access-log.ts` |
| 公网 listener 忽略入站关联 ID，内部 listener 接受合法值 | `api/src/api/http-app.ts`、`review-http.ts`、`cases/archive-listener.ts`、`security-audit/moderation-listener.ts`（只传参数） |
| 内部出站调用设置 `X-Xyuno-Correlation-Id` | `review-http.ts` `sendAdmin`、`api/src/runtime/inference-moderation.ts` 护栏 POST、case delivery、UserSync |
| 连接池 gauge 与取连接直方图 | `api/src/data/database.ts`（读属性）、`api/src/runtime/moderation-monitor.ts`（同一回调多一次 observe）、client 组合根 |
| 定时任务指标 | `api/src/runtime/business-admin.ts:303-385`，每个回调加计数与时间戳 |
| 护栏指标 | `inference-moderation.ts`、`moderation-monitor.ts` |
| 供应商指标 | `api/src/infrastructure/inference/provider-transport.ts` |
| 结果未知 / revision 冲突计数 | `api/src/api/middleware/http-request.ts` `sendFailure` |
| communication-node：`comm.forward` JSON 日志、错误日志改为 code、手写 `/metrics` | `comm/transport.mjs`、`comm/controller.mjs`、`comm/main.mjs` |
| service-admin-server：access log、HTTP 指标 | `sa/src/runtime/server.ts` |
| 部署：json-file 轮转、Telegraf 与 socket 代理服务、`/metrics` 内网端口发布、nginx JSON log_format、清除关联 ID 请求头、stub_status | `xyuno-backend/deploy/containers/compose.yaml`、`nginx.conf`、`deploy/versions/compose.v1.yaml`、`deploy/versions/web/*.conf` |
| Telegraf 配置：`common.conf` 与按主机的 `client.conf`/`business.conf`（2.6）；脱敏规则样本与回归配置 | 新建 `xyuno-backend/deploy/observability/telegraf/` |
| 监控栈：Prometheus（抓取配置、规则）、Alertmanager（null receiver）、Loki（含 ruler 与 `retention_stream`）、Grafana（数据源与看板预置） | 新建 `xyuno-backend/deploy/observability/`（compose 与配置），不并入业务 compose |
| 前置验证：Bun 1.4.4 下 prom-client 默认指标、`AsyncLocalStorage` 跨 `await`/Express 5/`pg` 回调 | 本地脚本，结果记录到 `docs/records/` |

验收：

1. 未设置任何监控变量时，`bun test` 与现有集成测试全部通过，access log 输出与改动前逐字段比较只多出新增字段。
2. `curl -s -H "Authorization: Bearer $(cat token)" http://<内网>:9464/metrics | grep xyuno_db_pool_connections` 能看到 `pool="admin"`、`pool="guardrail"`；无 token 返回 401；从公网 nginx 访问 `/metrics` 返回 404。
3. 发起一次带护栏的对话，在 Loki 中 `{env="staging"} |= "<correlation_id>"` 能同时查到 client access、6 条 `comm.forward`、business-admin 护栏内部 listener 的 3 条 access。从公网带入一个伪造的 `X-Xyuno-Correlation-Id`，查不到它。
4. 停掉 business-admin 的 `security_audit_sync` 依赖（隔离环境），`xyuno_job_last_success_timestamp_seconds{job="security_audit_sync"}` 停止更新，告警在阈值后触发并显示在 Grafana。
5. 分两次验证，业务请求成功率和 p95 都不变：
   - 停 Loki 5 分钟后恢复：Telegraf 缓冲内的日志补齐，`internal_write_metrics_dropped` 为 0（5 分钟日志量小于 `metric_buffer_limit` 时）。
   - 停 Telegraf 5 分钟后恢复：按 `statefile` 从停止时的位置补读，期间日志在 Loki 中补齐。比较停机前后 json-file 行数与 Loki 行数。
6. 在 Loki 中搜索 `Bearer `、`Authorization`、`Signature=`、11 位手机号模式，结果为 0；`[REDACTED` 命中计数为 0。脱敏规则回归（4.5）通过。
7. Prometheus 中各应用和 Telegraf 目标 `up == 1`；停掉一个 client 容器，"实例 down"告警在 1 分钟后出现在 Grafana。
8. 对外部供应商的出站请求中没有 `X-Xyuno-Correlation-Id`（用受控上游模拟器记录请求头核对）。
9. 第 6 节开销预算达标（`bench-guardrail.local.ts` 对比）。

回滚：撤销 `XYUNO_METRICS_LISTEN` 即关闭 `/metrics`；代码层面每项一个 commit，可单独 revert。监控栈独立 compose，停掉不影响业务。

### P1：PG 采样、V4 接入

| 改动 | 文件/模块 |
| --- | --- |
| `pg_stat_activity` 5 s 快照、advisory 锁等待计数 | Telegraf `postgresql_extensible`（5.5 基础设施），快照只发往 Loki |
| V4 主机 Telegraf（不改 v2 代码）：journald、cpp_bridge `/health`、gateway 健康探测、主机与 PG17 指标；journald 大小限制 | V4 主机部署配置，需主机运维授权 |
| V4 代码（需仓库授权）：`createAppServer` 指标与 access log、chat-server WS/生成/worker 指标、每轮关联 ID 与 IPC 信封 `cid`、记录 gateway `X-Request-ID`、`input_moderation.client_report` 字段收敛 | `v2/packages/server-runtime/http.mjs`、`v2/apps/chat-server/src/modules/*`、`v2/apps/player-server/src/modules/auth/moderation-report.mjs`、`v2/deploy/native/*` |

验收：

1. 在隔离环境制造一次 advisory 锁等待，PG 看板的锁等待数上升，同时段 `pg_activity` 快照中能看到 `wait_event_type=Lock` 的会话，且快照中没有 `query` 字段。
2. V4 一轮对话按 `correlation_id` 能查到 chat-server 与 worker 的日志，按 gateway `request_id` 能对上 gateway 日志。
3. Telegraf 重启前后 V4 journald 日志在 Loki 中的行数差异在可接受范围内（11.15）。

回滚：停用对应 Telegraf 输入；V4 代码改动按 commit revert。

### P2：调整与评估

| 改动 | 说明 |
| --- | --- |
| 看板与告警阈值 | 按 P0/P1 运行数据调整 |
| access 日志采样 | 若日志量超预算，2xx 且 `duration_ms` 低于阈值的 access 在 Telegraf 侧按比例丢弃；错误、慢请求和带 `correlation_id` 的护栏 access 全保留 |
| 告警外发 | 用户决定渠道后，配置 Alertmanager receiver，或改用夜莺（2.2） |
| tracing | 不在本方案内。若以后需要，按 2.2 评估 OpenTelemetry SDK 或 Beyla，日志中的 `correlation_id` 可改为 W3C trace_id |

---

## 11. 风险与待决项

1. **Bun 兼容性**（未验证）。需验证：`prom-client` 的 `collectDefaultMetrics`（event loop lag 依赖 `perf_hooks.monitorEventLoopDelay`，GC 依赖 `PerformanceObserver` 的 gc 条目）；`AsyncLocalStorage` 在 Bun 1.4.4 下跨 `await`、Express 5 中间件、`pg` 回调的传递。备选：event loop lag 用 `setInterval` 漂移自测；GC 指标放弃；`AsyncLocalStorage` 不可靠时显式把关联 ID 传给出站调用点（3.3）。
2. **监控开销**：预算见第 6 节。护栏 SLO 余量只有 20-45 ms，任何采集点先过基准。
3. **日志量**：设计值约 5 GB/天原始、0.6 GB/天落盘（估算，2.5 节）。上线一周后按实测调整保留期与 access 采样（P2）。
4. **方案甲/乙**（`docs/V4_INTEGRATION_RESEARCH_20261221.md`，未定）：关联 ID 只依赖"内部调用经可信通道、公网入口新生成"。无论 V4 经 communication-node 调 business（甲）还是另走通道（乙），只要该通道是已鉴权内部通道并透传 `X-Xyuno-Correlation-Id`，规则不变。若乙方案引入新的代理或消息队列，需在该节点补 3.6 同等处理。UserSync（20 账户/5 s，3 并发）属 business 主动拉取，按定时任务处理，与方案无关。
5. **告警外发渠道**：本轮不外发（7.4）。是否外发、用何渠道、谁值班，由用户决定。
6. **保留期**：14/30/90 天为建议。审计相关 90 天是否满足合规，或需要更长（正式审计仍在 PG），需用户确认。
7. **自建还是托管**：自建需一台监控主机与运维；托管（Grafana Cloud、阿里云 SLS/ARMS）涉及日志中 admin_id/tenant_id 存放在第三方，需合规判断。
8. **跨进程关联的精度**：没有 tracing，只能看到每个进程各自的 `duration_ms`，看不到进程内各段（取连接、advisory 锁、供应商调用）的分解。取连接和供应商调用由指标补充，advisory 锁由 PG 采样补充；更细的分解要等以后做 tracing。
9. **线上护栏可用性 SLO 数值**：基准为失败 0，线上燃烧率需要非零预算，建议 99.9%，需确认。
10. **Telegraf PG 只读角色**：需要 DBA/用户批准在 Client 库、Business 库、V4 PG17 上创建只读监控角色。
11. **xyuno-v2 授权**：所有 `v2/` 代码改动、journald 配置、Caddy 规则核对需该仓库授权。授权前 V4 侧只能做不改 v2 代码的部分，即在 V4 主机部署 Telegraf：读 journald、`inputs.http` 抓 cpp_bridge `/health`、`http_response` 探测 gateway `/health/live|ready`、主机指标、PG17 指标。这一步虽不改代码，仍是对 V4 主机的部署变更，需要主机运维授权。
12. **未确认的端口**：cpp_bridge 端口、Python webui 19090 绑定地址，接入前需在目标机上用 `ss -ltnp` 核实。
13. **Telegraf state 文件**：state 读写失败会让 Telegraf 停止采集（2.6）。缓解：state 放持久卷，"Telegraf 无数据"告警（7.3）。
14. **Loki 中是 logfmt 而非原 JSON**：`outputs.loki` 的行为（2.6）。看板和 ruler 规则按 logfmt 编写。若以后需要保留原 JSON，可改用 Alloy 读日志，Telegraf 只负责指标。
15. **journald cursor**：`journalctl --cursor-file` 在 Telegraf 被强杀时可能回退，导致重复行（2.6）。上线前在 V4 主机实测；重复不可接受时，V4 主机改用 Alloy 读 journald。
16. **业务主机开放内网抓取端口**：业务主机需对监控主机开放 9464 起和 9273 端口（9.1）。若安全要求"业务主机零入站"，改回推送模式：Telegraf 抓应用 `/metrics` 后 remote write，代价是失去 `up` 与 staleness（2.2）。
