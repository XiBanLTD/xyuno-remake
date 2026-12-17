# 工作区脚本

以下命令均从仓库根目录执行。各应用自己的构建、迁移和测试脚本仍留在对应应用内。

## 常用启动入口

| 入口 | 用途 |
| --- | --- |
| `./scripts/start-business.sh [配置文件] [--check\|--migrate\|--install]` | 使用显式开发配置启动 Business、Client、worker 和运营前端；配置见 [Business 一键启动](../docs/BUSINESS_STARTUP.md) |
| `./scripts/run-business-admin.sh dev\|run\|stop` | 使用已有 `.runtime/dev-admin` 隔离本地环境；`dev` 热更新，`run` 构建并预览，`stop` 只停止本启动器管理的进程，保留独立服务 |
| `./scripts/start-v1-client.sh` | 启动 v1 用户端，默认 `http://127.0.0.1:5188/webapp2/`，默认 API 为 `http://127.0.0.1:18185` |
| `watch-local-service.mjs` | `run-business-admin.sh dev` 使用的 Node watch/Bun 运行入口，保留稳定路径供活动 supervisor 重启使用，无需手动运行 |

两个 Business 启动器对应不同配置方式；按实际使用的环境选择。启动时不会替换已占用端口上的服务。

`run-business-admin.sh` 的 `BUSINESS_ADMIN_PORT_BASE` 默认为 `18180`，Client 使用 `18185`、Business 使用 `18187`、内部接口使用 `18189`，启用案卷时使用 `18190`。若独立测试服务占用了默认端口，可将基数改为 `18380`。

```sh
BUSINESS_ADMIN_PORT_BASE=18380 ./scripts/run-business-admin.sh dev
```

管理前端仍使用 `5175`。用户端另开终端启动，并将 API 指向新的 Client 端口。

```sh
CLIENT_API_ORIGIN=http://127.0.0.1:18385 ./scripts/start-v1-client.sh
```

切换端口不会切换数据库，也不支持同时启动两套管理台。

## 按用途查找

| 目录 | 内容 |
| --- | --- |
| [`local/`](./local/) | `business.env.example` 开发配置示例和本地 managed_apps SQL |
| [`lib/`](./lib/) | 启动入口调用的 Python supervisor、带凭据脱敏的日志辅助程序 |
| [`tests/`](./tests/) | 启动集成验收和日志辅助程序测试 |
| [`deploy/business-admin-server/`](./deploy/business-admin-server/README.md) | Linux 部署、测试服务器依赖准备、环境及 Nginx 示例和操作说明 |

## 本地数据与检查

显式配置启动先复制示例，再按启动说明填写独立开发数据库和密钥路径：

```sh
cp scripts/local/business.env.example .env.business.local
./scripts/start-business.sh --check
```

看板演示数据生成脚本已移除，启动入口不生成演示业务数据。

`local/local-managed-apps.sql` 是本地平台库的独立建表片段，没有自动选库或迁移登记；执行前自行确认本地连接和既有 `platform.accounts`，不能代替服务正式迁移。

日志测试不需要数据库：

```sh
node --test scripts/tests/local-service-output.test.mjs
```

完整启动集成验收会创建并清理临时 PostgreSQL 数据库，使用空闲端口启动独立服务；先按 [启动说明](../docs/BUSINESS_STARTUP.md) 准备依赖和后端测试构建，再运行：

```sh
XINYUZHOU_TEST_PG_BIN=/opt/homebrew/opt/postgresql/bin node --test scripts/tests/start-business.integration.mjs
```
