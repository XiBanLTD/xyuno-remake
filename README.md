# xyuno remake

`xyuno-remake` 是芯宇宙（xyuno）的重写与迁移工作区，集中维护业务后端、业务运营管理端和服务资源管理端。项目围绕作品与内容、用户与创作者、会话与任务、交易结算及模型和语音资源等能力，在保留旧业务流程的基础上逐步重整实现与工程结构。

重写以现有系统为功能和协议基准：保留权限、租户隔离、幂等、revision、分页、异步任务以及请求结果未知时的处理语义。管理凭据与用户 SK 分离，前端交互不替代后端业务校验。各模块按接口与业务流程逐项迁移、验证，当前仍有未迁移和未验收范围，具体状态见下方目录与实施记录。

**v1 开发统一使用 `mark`。** [1212 架构](docs/V1_ARCHITECTURE_1212.md) · [统一 TODO 与验收](docs/BUSINESS_ADMIN_V1_REVIEW_CHECKLIST.md) · [历史管理后台测试导航](docs/BUSINESS_ADMIN_WORKFLOW_GUIDE.md)。业务基准为原版 xyuno `fddef8b`。保留审核和运营功能，新增底层模型、上下架及 Client 资源分发。旧用户页面沿用，v0 冻结。

## 项目组成

开发根目录：`/Users/markqin/xb-project/xyuno-remake`。原项目 `/Users/markqin/xb-project/xyuno` 保持不变，作为旧功能和流程对照。

| 目录 | 职责 | 当前状态 |
| --- | --- | --- |
| [xyuno-client](xyuno-client/README.md) | 用户端探索代码与历史迁入记录 | React 方向已暂停实施和验收；另保留 legacy Vue 本地启动入口，不能据此称用户端全链验收 |
| [xyuno-backend](xyuno-backend/README.md) | Express + TypeScript + Drizzle 业务后端、共享协议及迁移记录 | 已有实现整体迁入，保持内部目录关系 |
| [xyuno-business-admin](xyuno-business-admin/README.md) | 内容、用户、交易与运营管理前端 | 已有真实业务实现；使用实际认证与业务 API，本地演示入口已移除，见[当前流程](docs/BUSINESS_ADMIN_WORKFLOW_GUIDE.md) |
| [xyuno-service-admin](xyuno-service-admin/README.md) | 服务配置、APP/SK、设备、音色与技术控制前端 | 已有实际路由、页面与双后端适配；按模块与目标环境验收，未宣称全量替换 |

两个管理端以 [shadcn-admin](https://github.com/satnaing/shadcn-admin) 为UI和工程结构参考，采用 React + TypeScript + Vite + shadcn/ui。复用主题、布局、表格、表单与路由组织方式；保持各自菜单和业务职责。参考项目包含演示认证，不能直接充当现有系统的权限实现。

业务后端采用 Express + TypeScript + Drizzle，按 API、业务层和数据层组织，共享协议位于 `xyuno-backend/packages/xinyuzhou-contracts`。拆分后的服务使用独立 Bun 入口，分别承接用户业务、业务运营和技术管理；服务拆分与 Python 控制面迁移的边界见下文。

## 从哪里开始

- **梳理当前替换流程**：先读[统一流程与导航](docs/BUSINESS_ADMIN_WORKFLOW_GUIDE.md)，再按问题进入周计划、固定版本审核或 v1 审查清单。
- **了解当前 remake v1**：阅读[架构、API、Client 对接与数据库参考](docs/REMAKE_V1_CURRENT_REFERENCE.md)，区分当前源码、固定 Docker 装配和已验收范围。
- **了解业务管理页面**：阅读[业务管理端说明](xyuno-business-admin/README.md)，按其中的一键启动配置连接实际服务。
- **修改业务管理端代码**：从[当前代码入口](xyuno-business-admin/README.md#代码入口)和[管理端 UI 规范](docs/ADMIN_UI_GUIDELINES.md)定位路由、领域与共享组件。`src/live/` 已按 `auth/infra/shared/domains/compat` 收拢；历史记录中的旧路径与行号保留为当时证据。
- **启动 v0 旧业务兼容管理端**：在已初始化本地环境的工作区根运行 `./start-v0.sh`，访问 `http://v0.localhost:22800`；源码变更后用 `./start-v0.sh --build-web` 更新前端。依赖、停止与功能适配进度见 [v0 共享 remake 功能](docs/V0_REMAKE_SHARED_FEATURES_20261130.md)。
- **本地联调真实服务**：从[业务系统启动说明](docs/BUSINESS_STARTUP.md)开始，准备开发数据库与配置；首次启用管理认证时查看[管理认证首用指南](docs/ADMIN_AUTH_STARTUP.md)。
- **开发后端或核对迁移范围**：阅读[后端说明](xyuno-backend/README.md)及[三服务运行与验收入口](xyuno-backend/docs/records/server-split/ENTRIES.md)。
- **了解服务管理端实现与边界**：查看[服务管理端计划](xyuno-service-admin/PLAN.md)，结合 [Python 管理后端重写进度](#python-管理后端重写进度)、实际路由与页面核对验收范围。

- **查找启动、测试和部署脚本**：查看[工作区脚本索引](scripts/README.md)，按用途选择入口；本地开发数据与服务器部署文件分别存放。

各应用依赖与命令以对应目录的 `package.json`、锁文件和 README 为准。

## 工作区脚本

根 `scripts/` 保留常用启动入口；辅助实现、开发配置与数据、测试、部署文件已按用途分类。命令从本仓库根目录执行，完整说明见 [scripts/README.md](scripts/README.md)。

| 位置 | 用途 |
| --- | --- |
| `scripts/start-business.sh` | 按显式开发配置启动 Business、Client、worker 和运营前端 |
| `scripts/run-business-admin.sh` | 使用已有 `.runtime/dev-admin` 隔离环境，以 `dev`、`run` 或 `stop` 管理本地服务 |
| `scripts/start-v1-client.sh` | 启动保留的 legacy Vue 用户端并代理到 Client；不代表 React 用户端恢复开发，默认访问 `http://127.0.0.1:5188/webapp2/` |
| `scripts/watch-local-service.mjs` | Node watch/Bun 稳定运行入口，供本地启动器使用 |
| `scripts/lib/` | supervisor 与日志辅助实现 |
| `scripts/local/` | 开发环境示例及独立 SQL 片段 |
| `scripts/tests/` | 启动集成与日志辅助程序测试 |
| [scripts/deploy/business-admin-server/](scripts/deploy/business-admin-server/README.md) | Linux 部署与预部署脚本、环境及 Nginx 示例、部署说明 |

显式配置启动先复制示例，按[业务系统启动说明](docs/BUSINESS_STARTUP.md)填写开发数据库及密钥路径，再检查配置：

```sh
cp scripts/local/business.env.example .env.business.local
./scripts/start-business.sh --check
# 首次迁移并启动指定开发数据库
./scripts/start-business.sh --migrate
```

已有隔离本地环境可使用 `./scripts/run-business-admin.sh dev` 开启热更新，或使用 `run` 构建并预览；`stop` 只停止该启动器管理的进程。两个 Business 启动器使用不同配置，按现有环境选择。用户端另开终端执行 `./scripts/start-v1-client.sh`。

不依赖数据库的日志测试与部署用法检查：

```sh
node --test scripts/tests/local-service-output.test.mjs
bash scripts/deploy/business-admin-server/deploy-business-admin-server.sh --help
```

完整启动集成测试的依赖与命令见[脚本索引](scripts/README.md#本地数据与检查)。看板演示数据生成脚本已移除；部署按目标环境说明单独执行。

## 当前工作与验证入口

**当前流程入口：[webapp2 承接流程与文档导航](docs/BUSINESS_ADMIN_WORKFLOW_GUIDE.md)。** 本周替换安排见其周计划入口；[业务管理端前端完善计划](xyuno-business-admin/PLAN.md)保留前期阶段与验收记录，不再用假数据优先或后端接入后置概括当前目标。

[两个管理端的共同实施方向](docs/ADMIN_REWRITE.md) · [已暂停的用户端历史方案](docs/CLIENT_MIGRATION_PLAN.md)

2026-11-30 方向与实施：[v0 复用 remake / v1 页面和功能](docs/V0_REMAKE_SHARED_FEATURES_20261130.md)，旧 xyuno 差异收敛到 API / 数据适配，保留旧权威数据与独立 v0 扩展库。这是该日期的目标与盘点范围，不能作为当前全部完成声明；本周按固定旧提交的实际动作矩阵核对，不用历史 29 入口数量代替。[旧 xyuno 与 remake v1 全产品差异](docs/XYUNO_V1_FUNCTION_GAPS_20261130.md)另行区分源码、当前 Docker 装配及普通用户端范围。

2026-11-29 客服本地 P0：[旧用户 SDK → 客服回复 → 用户 HTTP 读回、附件与权限验收](docs/ADMIN_SUPPORT_LOCAL_P0_ACCEPTANCE_20261129.md)。原业务 HTTP／数据库／私有磁盘真实执行，用户 identity 上游为显式契约替身；当前没有线上环境，未部署或新增浏览器验收。[本地试用与回退](tools/business-v0-local/README.md#2026-11-29-旧用户-sdk-与本地-http-试用)保留 v0 独立目标与 v1 隔离。

2026-11-29 Docker 本地双版本：[构建、独立入口与数据库隔离验收](docs/DOCKER_V0_V1_LOCAL_ACCEPTANCE_20261129.md) · [发行隔离设计](docs/DOCKER_V0_V1_ISOLATION_DESIGN.md)。v0 接显式外部旧服务，v1 使用独立 Client／Business／平台库；仅本地运行，真实用户认证及外部资源全链路尚未验收。

统计运维规划：[数据保留、压缩归档与备份恢复方案](docs/STATISTICS_RETENTION_BACKUP_DESIGN.md)及[实施计划](docs/STATISTICS_RETENTION_BACKUP_PLAN.md)。先验证备份与恢复，再做统计汇总和归档；新增自动删除保持关闭，不引入 Redis。该广义保留、压缩归档与备份恢复任务仍按计划核实；已有统计测量、数据上报与过期清理不能被概括为全部尚无实现，当前区别见[接入审核](docs/XYUNO_6B2807D_INTEGRATION_AUDIT_20261207.md)。

后端常用入口：

```sh
cd xyuno-backend/services/xinyuzhou-api
bun run check
bun run build
XINYUZHOU_TEST_PG_BIN=/opt/homebrew/opt/postgresql/bin bun run test:concurrency
```

Git仓库仍位于本根目录，不建立嵌套Git仓库。本次目录整理不修改后端业务逻辑；历史测试记录中的旧绝对路径作为执行时证据保留，新命令使用上述路径。

## Python 管理后端重写进度

已按追加授权启动 [service-admin-server](xyuno-backend/services/service-admin-server/README.md)：Bun + Express + TypeScript + Drizzle，保留旧控制面接口和数据归属。原阶段记录仅完成部分只读接口；本次文档整理未重新审计 Python 管理面的完整迁移范围，不能据此替换旧服务或宣称全量完成。完整任务、验收及未迁范围见服务目录记录；C++ 和独立资源适配器未改。现有业务后端整体切换 Bun 仍需单独验证，不能把新服务验证当作所有后端已切换。

## 三服务拆分

现有业务实现由独立 Bun 入口复用：`xyuno-backend/services/client-server`、`business-admin-server`，以及组合技术API的`service-admin-server`。迁移/后台执行已分离，不能将旧legacy入口与worker同时接入同库。详见 [运行与验收](xyuno-backend/docs/records/server-split/ENTRIES.md) 和 [测试记录及未完成边界](xyuno-backend/docs/records/server-split/README.md)。client隔离多实例功能验证已通过，真实Nginx、多机器与容量验收尚未完成；Python管理面仍部分迁移。
