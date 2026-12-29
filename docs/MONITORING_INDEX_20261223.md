# 监控相关设计汇总（2026-12-23）

本文把仓库里分散在各文档中的监控、告警和运行日志设计汇总到一处，说明哪些已经实现、哪些还在规划、彼此怎么分工、哪里有冲突。本文只做整理，不新增设计；各项细节以链接的原文为准。

"已实现"指代码已在仓库中且原文记录了隔离验收，不代表已生产部署。

## 文档清单

| 文件 | 内容 |
| --- | --- |
| [MONITORING_INDEX_20261223.md](MONITORING_INDEX_20261223.md)（本文） | 所有监控相关设计的汇总、现状、冲突与待决 |
| [MONITORING_PROMETHEUS_LOKI_DESIGN_20261222.md](MONITORING_PROMETHEUS_LOKI_DESIGN_20261222.md) | 技术运行监控方案：Prometheus、Alertmanager、Loki、Grafana、Telegraf，只做指标和日志 |
| [需求](../.kiro/specs/observability-metrics-logs/requirements.md)、[设计](../.kiro/specs/observability-metrics-logs/design.md)、[任务](../.kiro/specs/observability-metrics-logs/tasks.md) | 上述方案的实施 spec |
| [V4_CHAT_AUDIT_TRAIL_DESIGN_20261223.md](V4_CHAT_AUDIT_TRAIL_DESIGN_20261223.md) | V4 对话全链路留痕：查询 API、可视化分析、数据存储（沿用 v2 现有 SLS 归档）；第 8 节为与监控、日志的分工。2026-12-29 起落点改为 v1，见该文第 0 节 |

监控文档统一以 `MONITORING_` 开头放在 docs 根目录。业务内监控的设计分散在各业务文档中，没有移动，见第 2、4 节的链接。

## 1. 两类监控

| 类别 | 面向 | 数据在哪 | 告警方式 | 代表 |
| --- | --- | --- | --- | --- |
| 业务内监控 | 运营、审核、平台超级管理员 | 业务 PG（Business 库） | 站内告警与站内消息，可认领、关闭，不外发 | 审核运行监控、严重事件告警、服务商用量、余额告警 |
| 技术运行监控 | 开发、运维 | Prometheus（指标）、Loki（日志） | Alertmanager，本轮只有 null receiver，显示在 Grafana，不外发 | [Prometheus + Loki 方案](MONITORING_PROMETHEUS_LOKI_DESIGN_20261222.md) |

两类互不替代：业务告警不迁到 Prometheus，Prometheus 告警不写业务库（方案 7.4）。同一个采集点（如 ModerationMonitor 的回调）可以同时喂两边，数字以业务页面为业务口径（方案第 8 节）。

## 2. 已实现的业务内监控

| 功能 | 内容 | 权限 | 依据 |
| --- | --- | --- | --- |
| 审核运行监控（C11） | ModerationMonitor 每 5 s 把节点快照、实际出站调用观察写入 Business 0032：请求量、P95/P99、连接池等待、锁等待、队列深度、最老任务年龄、重试与失败。节点窗口最近 15 分钟；出站调用与已导入供应商账单可看 24 h / 7 天 / 30 天。接口 `GET /admin/v1/product/security-audit/monitor` | 仅平台超级管理员（`api/security-audit/monitor.ts:9`） | [V1 架构](V1_ARCHITECTURE_1212.md) 第 488 行；[TODO](BUSINESS_ADMIN_V1_REVIEW_CHECKLIST.md) C11 |
| 严重事件告警（C19） | 严重曝光、防护绕过、持续不可用可告警、合并、认领、关闭；消息不含敏感原文。持续不可用：5 分钟窗口内至少 3 个请求且首尾跨度 ≥ 60 s | 复核权限与租户范围 | [V1 架构](V1_ARCHITECTURE_1212.md) 第 470 行；[TODO](BUSINESS_ADMIN_V1_REVIEW_CHECKLIST.md) C19 |
| 告警订阅与站内消息 | 迁移 0035；按类别、等级订阅，新告警写站内消息；默认订阅全部类别的 R4；只站内，不外发 | 只读写本人 | [剩余计划](BUSINESS_ADMIN_REMAINING_PLAN_20261217.md) 第 9 节；[API 参考](REMAKE_V1_API_REFERENCE.md) 第 88 行 |
| 服务商用量监控 | business-admin 模型用量页中按渠道（deepseek、qwen、lingxin、kimi）展示用量 | 按页面权限 | `xyuno-business-admin/src/live/domains/billing/provider-monitor.tsx` |
| 平台余额与低余额告警 | 采购账户余额快照、超过 24 h 标过期、同步失败保留原值、低于阈值显示告警 | 按页面权限 | [模型分发计划](AI_MODEL_DISTRIBUTION_PLAN.md) 第 37、86、90 行 |

## 3. 已有的运行日志

| 内容 | 依据 |
| --- | --- |
| 每个 HTTP 请求一行 `event=api_access` JSON（公网与内部 listener 都有） | `api/src/api/middleware/access-log.ts`；方案 4.3 |
| 错误只记 `Error.name`、受限 `code` 和源码位置，不记 message | `api/src/api/middleware/failure-diagnostic.ts` |
| 容量整改相关事件：`audit_retention`、`audit_retention_batch_failed`、`audit_retention_env_ignored`、`dashboard_index_fallback`、`background_failure`（各后台任务）、`guardrail.request_reclaimed` / `claim_reclaimed`，以及每条的处理方法 | [容量整改部署说明](CAPACITY_REMEDIATION_DEPLOYMENT_20261222.md)"监控"一节 |

目前这些日志只能 `journalctl ... | grep` 查看，没有集中存储，也没有告警。

## 4. 规划中、未实现

| 设计 | 状态 | 说明 |
| --- | --- | --- |
| [Prometheus + Loki 方案](MONITORING_PROMETHEUS_LOKI_DESIGN_20261222.md) | 方案定稿；spec `.kiro/specs/observability-metrics-logs` 已有需求与设计，任务清单见同目录 `tasks.md` | 当前唯一的技术运行监控方案。组件 Prometheus、Alertmanager、Loki、Grafana、Telegraf；不做 tracing |
| [Admin 与 Client 数据通信及监控计划](ADMIN_CLIENT_DATA_PLAN.md) 阶段二、三（2026-11-23） | 早期规划，已被上一行取代 | 采集器写的是 node_exporter、postgres_exporter、blackbox_exporter，新方案改为 Telegraf；Alertmanager"按负责人路由"在新方案中本轮不外发。其指标范围和告警类型（持续不可达、错误率与延迟、案卷超龄或 blocked、未决命令超龄、Worker 与统计刷新停滞）已在新方案 5.5、7.3 覆盖 |
| [统计保留与备份](STATISTICS_RETENTION_BACKUP_DESIGN.md) 容量告警 | 设计，未实施 | 数据库大小与增长率、备份存量、任务延迟、失败批次、剩余空间；容量达预算 70% 预警、85% 紧急。可由新方案的 Telegraf `postgresql` 与磁盘指标实现，阈值作为告警规则加入；备份任务的失败告警需备份任务先输出指标或日志事件（[备份计划](STATISTICS_RETENTION_BACKUP_PLAN.md) B8） |
| 峰值 DAU 告警 | 待决策 | 看板第 20 项按 80% 黄、90% 红（[容量目标](CAPACITY_TARGETS_20261221.md) 第 3 行）；推送渠道未定（[看板差距](DATA_DASHBOARD_GAP_20261218.md) B5、问题 4）。属业务内监控。新方案 7.1 的"在线容量"是技术侧的同类阈值 |
| 审核检测失败率、补检积压告警 | 设计 | [人机审核流程](MODERATION_HUMAN_AI_WORKFLOW_20261222.md) 第 214 行；临时失败率异常告警，不转为放行。技术侧对应新方案的护栏失败与积压指标 |
| R4 严重事件单起立即告警、风险命中率基线告警 | 设计，阈值待基线 | [V1 审核路由](V1_MODERATION_ROUTING_20261214.md)"可靠性与告警"；R4 专岗值班与渠道见人机审核流程 D9 |
| 若干"记录告警"的协议异常 | 只在原文中提到，未接入任何监控 | 同版异摘要（[V1 架构](V1_ARCHITECTURE_1212.md) 第 117 行、[TODO](BUSINESS_ADMIN_V1_REVIEW_CHECKLIST.md) M06）；同一 `report_id` 内容不同（[Client 数据访问](CLIENT_DATA_ACCESS_DESIGN.md) 第 384 行）；`definitions_hash` 不一致（[上报 SDK](CLIENT_REPORTING_SDK_DESIGN.md) 第 228 行）；首次读取设置失败（[反向 API 接入](CLIENT_REVERSE_API_INTEGRATION_PLAN.md) 第 64 行） |

## 5. 什么问题看哪里

| 问题 | 看哪里 |
| --- | --- |
| 护栏现在快不快、哪个节点慢、供应商账单对不对 | 审核运行监控页（业务口径，15 分钟窗口） |
| 护栏 p95 在 30 天内是否满足 350 ms，哪天开始变慢 | Grafana 护栏看板（技术口径，30 天） |
| 出现了严重内容事件、需要谁处理 | 站内严重事件告警与订阅消息 |
| 某次请求为什么 5xx、经过了哪些进程 | Loki，按 `request_id` 或 `correlation_id` 查 |
| 后台任务是否停了、积压是否在涨 | Grafana 定时任务与积压看板；告警在 Grafana 告警列表 |
| 数据库连接、锁、磁盘、主机资源 | Grafana PG 与总览看板 |
| 模型渠道用量、余额 | 业务管理端模型用量与余额页 |

## 6. 冲突与需要统一的地方

1. **旧计划与新方案的采集器和路由不同**。[数据通信及监控计划](ADMIN_CLIENT_DATA_PLAN.md)阶段二、三写的是三个 exporter 和按负责人外发。建议在原文"四、后续运行监控与通知"开头加一句"已由 MONITORING_PROMETHEUS_LOKI_DESIGN_20261222.md 取代"，避免两份文档并存时按旧版实施。本文未修改原文。
2. **"Prometheus 不在本期范围"的旧表述**。[数据合并设计](ADMIN_CLIENT_BUSINESS_DATA_CONSOLIDATED_DESIGN.md)、[通信总计划](ADMIN_CLIENT_COMMUNICATION_MASTER_PLAN.md)、[看板数据采集](DASHBOARD_DATA_COLLECTION_DESIGN.md)写于 2026-11-23，指当时那一期。这不构成冲突，新方案是后续的一期。
3. **告警外发渠道在五处分别待决**：新方案 11.5、[剩余计划](BUSINESS_ADMIN_REMAINING_PLAN_20261217.md) 9.3、[看板差距](DATA_DASHBOARD_GAP_20261218.md)问题 4、[人机审核流程](MODERATION_HUMAN_AI_WORKFLOW_20261222.md) D9、[备份计划](STATISTICS_RETENTION_BACKUP_PLAN.md)第 84 行。建议一次决定：是否外发、哪些级别外发、用什么渠道、谁值班。若决定外发，技术告警可由 Alertmanager 或夜莺发送，业务告警由业务服务发送，两者分开。
4. **业务日志的查看方式**。[容量整改部署说明](CAPACITY_REMEDIATION_DEPLOYMENT_20261222.md)写 `journalctl | grep`，compose 部署则是 Docker json-file。新方案的 Telegraf 两种都读，上线后该文档"监控"一节可补一句 Loki 查询写法（`{service="business-admin-server"} |= "\"event\":\"audit_retention\""`，注意 Loki 中为 logfmt，见方案 2.6）。
5. **出站请求 URL 不能进日志**。[管理认证启动](ADMIN_AUTH_STARTUP.md)第 77 行要求阿里云 SendSms 请求的查询串（含号码与模板变量）不被出站代理或监控记录。新方案不记录任何出站 URL（方案 4.5），采集端脱敏规则另有手机号兜底。两者一致，实施时不要为供应商调用加 URL 级日志。
6. **协议异常"记录告警"没有落点**（第 4 节最后一行）。建议这几处改为 `logEvent` 输出固定事件名，并在新方案的 Loki ruler 中各加一条"出现即告警"规则。这需要改对应代码，不在当前 observability spec 范围内，需另行确认。

## 7. 待决事项汇总

| 事项 | 出处 |
| --- | --- |
| 告警是否外发、渠道、值班人 | 第 6 节第 3 条 |
| Loki 与 Prometheus 保留期，审计相关 90 天是否满足合规 | 新方案 11.6；spec D1 |
| 线上护栏可用性 SLO 数值（建议 99.9%） | 新方案 11.9；spec D2 |
| PG 只读监控角色的创建批准 | 新方案 11.10；spec D4 |
| V4 主机部署与 xyuno-v2 代码授权（2026-12-29 方向变更后不改 v2 代码，只剩主机侧采集，见 [差距清单](V4_FEATURES_ON_V1_GAP_20261229.md)） | 新方案 11.11；spec D5 |
| 自建还是托管 | 新方案 11.7 |
| 峰值 DAU 告警的推送方式 | [看板差距](DATA_DASHBOARD_GAP_20261218.md)问题 4 |
| R4 专岗名单、值班与告警渠道 | [人机审核流程](MODERATION_HUMAN_AI_WORKFLOW_20261222.md) D9 |
| 容量告警阈值实测后调整 | [统计保留与备份](STATISTICS_RETENTION_BACKUP_DESIGN.md)第 104 行 |
| 旧计划是否标注为已取代 | 第 6 节第 1 条 |
| 协议异常是否接入告警 | 第 6 节第 6 条 |
