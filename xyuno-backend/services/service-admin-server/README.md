# service-admin-server

Python 管理后端的 Bun + Express + TypeScript + Drizzle 重写。当前为**只读迁移批次，尚不能替换旧管理服务**；没有 Python 转发或假成功接口。原 C++ 与独立 `upstream_adapter.py` 未改，两个 admin 前端也未在本批实现。

通信配置、独立控制进程和隔离验证见[Service Admin 通信配置接入](SERVICE_CONNECTIONS.md)。

## 已实现

原管理服务清单共 31 个 API 方法/路径，本批实现其中 6 个 GET：

| 路径 | 实现与保持的行为 |
| --- | --- |
| `/api/bootstrap` | root 优先、管理凭据即时查询、设备 SK 拒绝、root/dealer 数据范围、递归脱敏 |
| `/api/benchmark` | 仅 root，固定报告路径，字段白名单、缺失 null、坏 JSON 400、文件不存在 available:false |
| `/api/sync` | 任务隔离、指定任务不可见 404、PG 按原 id 倒序、target 保持 TEXT |
| `/api/licenses` | 原 SQLite 快照、配置范围与归属交集、完整性及时间统计，不联网 |
| `/api/apps` | 原目录分组/覆盖、草稿合并、统计；sn 参数仅校验、不筛选 |
| `/api/app` | 归属检查、默认 APP 占位、快照与草稿覆盖、不确定草稿照旧显示 |

保持鉴权先于 Origin 检查、查询参数忽略空值/重复取首个非空、原中文错误和安全响应头。原管理 HTTP 限额保留为 24 连接、30 秒 socket 超时；响应关闭连接。PostgreSQL revision 与 JSON TEXT 中的大整数保留 JSON 数值精度。

## 三层与数据

- `src/api`：Express、路径、query、HTTP 错误及响应序列化，不查数据库。
- `src/business`：鉴权、权限范围、目录合并和用例；只依赖 `src/ports`，不依赖 Express/pg/Drizzle。
- `src/data`：Drizzle 查询 `platform` 原表；Bun SQLite 读取原 `cloud_snapshots`。不代理 Python、不创建影子数据。
- `src/infrastructure`：凭据摘要/比较、脱敏、固定报告文件、兼容大整数解析。
- `src/runtime`：依赖装配、只读 SQLite 连接、PG pool（最多 4 连接）与 HTTP 生命周期。

SQLite 与 PostgreSQL 的分工保持原实现。namespace 必须传入旧值；不能用 JS JSON.stringify 重新计算。此批没有表初始化、数据迁移、业务写事务、后台恢复或调度器，不能据此推导多实例写入安全。

## 安装与验证

本服务独立 `bun.lock`，没有借用兄弟项目的 node_modules。固定 Bun 1.4.4、Express 5.3.0、Drizzle 0.45.4、pg 8.23.1；未升级既有业务后端。

```sh
cd /Users/markqin/xb-project/xyuno-remake/xyuno-backend/services/service-admin-server
bun install --frozen-lockfile
bun run check
bun run build
XINYUZHOU_TEST_PG_BIN=/opt/homebrew/opt/postgresql/bin bun test tests
```

2026-11-16：最终目录独立依赖下类型检查、构建通过；Bun **8 个测试组、0 失败**，见 [测试输出](docs/BUN_TEST.txt)。测试使用临时 PostgreSQL、Bun SQLite 和本机 HTTP/TCP，不连接生产：

- 真实 HTTP 验证 6 个接口、权限、撤销、Origin、查询及错误映射。
- bootstrap 和 sync 分别 4 轮×12 并发请求；撤销后另 12 并发请求均被拒绝。这是功能并发验证，不是吞吐量基准。
- 24 个 TCP 连接占满后第 25 个关闭，释放后重新准入。30 秒超时值及销毁 handler 已验证，未等待真实 30 秒计时。
- `9007199254740993` 的 revision/draft_revision 原始响应数值、快照命名空间、草稿覆盖、损坏数据和脱敏。

旧 Python 的 42 项局部基线日志也已保留；日志没有原执行命令，不宣称全平台回归通过，范围见 [审查记录](docs/REVIEW.md)。

## 隔离运行入口

`bun run start` 默认拒绝启动。隔离验收需显式提供：

- `SERVICE_ADMIN_READONLY_SLICE=1`
- `SERVICE_ADMIN_CONFIG=/absolute/path/to/isolated-config.json`
- 可选 `PORT`，默认仅监听 `127.0.0.1:18086`

配置结构见 `src/runtime/server.ts` 的 `ManagementServerOptions`：`postgres`、`rootToken`、`bootstrap`、`secrets` 必填；`inspection.benchmarkReportPath` 启用报告/同步读取；`catalog.{sqlitePath,namespace,configuredSns,defaultAppCode}` 启用目录。secrets 需要保持原脱敏秘密集合及顺序；configuredSnCount 是旧 pairs 数量，不能用去重 SN 数量代替。禁止填写生产连接做隔离验收。旧 keys/keyready 自动装配尚未迁移。

安全审计原文和导出分别由 `bootstrap.securityAuditContentOperators` 与 `bootstrap.securityAuditExportOperators` 签发。两项均为可选的 `{ "tenantId": "...", "accountId": "..." }` 数组，默认不给代理商授予对应权限。运行入口也接受 `SECURITY_AUDIT_CONTENT_OPERATORS_JSON` 和 `SECURITY_AUDIT_EXPORT_OPERATORS_JSON`，各自覆盖对应配置项的列表。当前代理商的平台账号 ID 同时是租户 ID，两个值均须与该账号匹配。受限专审继续由 `bootstrap.securityRiskReviewOperators` 单独控制。

撤回时从对应列表删除条目，或配置空数组，再重启 Platform 载入新配置。Business 每次请求都向 Platform 核验当前身份与权限，并记录成功的原文读取和导出。

## 未完成与下一批

未迁接口或未配置模块目前明确返回 503，**这不是原全路径协议已兼容**。原非 GET/POST 的 501、未知路径 404、静态资源和 guide 等完整传输行为还需补齐。

下一批是账号/套餐、APP/SK 与内部身份解析、平台注册：保留原 PG 写锁、事务边界、密钥密文、版本与幂等。之后继续同步执行/草稿写入/operations 核实、语音/OSS/图片、审计/数据库查看、共享 SN 锁与计数、任务恢复等；不能让本批只读实现被误认为全部替换。

- [完整阶段和验收](docs/REWRITE_PLAN.md)
- [原接口与动作清单](docs/API_INVENTORY.md)
- [数据、事务和锁审计](docs/DATA_AUDIT.md)
- [只读接口兼容细节](docs/READONLY_AUDIT.md)
- [复核及处理记录](docs/REVIEW.md)
