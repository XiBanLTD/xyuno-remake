# xyuno remake 后端重写

后续后端开发目录为 `/Users/markqin/xb-project/xyuno-remake/xyuno-backend`。Git仓库根目录仍为其上层 `xyuno-remake`。原 `/Users/markqin/xb-project/xyuno` 保留为现有实现和对照基线。本仓库使用原有独立 Git 历史。

当前 Client 与 Business Admin 的数据归属、凭据和部署配置见[内部 HTTP 与独立数据库](docs/CLIENT_ADMIN_HTTP.md)，本地双库结果见[逐接口矩阵](docs/records/operations-dual-db-20261118/MATRIX.md)。

2026-11-16 先复制 Node 业务后端及其共享协议，不复制前端、独立管理平台或 C++ 网关。业务服务内部已有管理 API 保留，避免删除现有业务功能；管理平台和网关通过原接口作为外部依赖。

- `services/xinyuzhou-api/`：独立 API、WebSocket、任务、数据库、认证、素材、语音和运营业务。
- [services/business-admin-server/](services/business-admin-server/README.md)：业务运营服务的独立启动入口，实际 API／业务／数据实现复用 `xinyuzhou-api`；模块导航、Client 委托与本地同步边界见该服务说明。
- `packages/xinyuzhou-contracts/`：后端使用的共享协议包，整体保留其导出与依赖。
- `packages/xinyuzhou-service-rules/`：后端共享的服务间 API 目录与授权规则匹配（`@xinyuzhou/service-rules`，TypeScript 源码，仅后端使用）。各服务以 `link:` 依赖，发布包由 `scripts/package-server.ts` 放入 `vendor/`，镜像构建见 `deploy/containers/Dockerfile`；说明见包内 README。
- `releases/`：本机打包输出目录，已被 Git 忽略，不入库；其中旧目录（如 `case-split-20261119/`）与当前打包脚本不一致，只作历史对照。需要发布包时执行 `bun run scripts/package-server.ts <client-server|business-admin-server|service-admin-server> [输出目录]`（Bun 1.4.4）重新生成；容器镜像由 `deploy/containers/Dockerfile` 在构建阶段调用同一脚本，不依赖该目录。
- [重写决策与阶段安排](docs/BACKEND_REWRITE.md)：Express 5 + Drizzle ORM + TypeScript 已确定；严格三层，旧有业务流程和逻辑不变，高并发纳入专项设计与验收。
- [第二轮审查](docs/BACKEND_REWRITE_REVIEW.md)：旧流程遗漏、三层边界与高并发风险。
- [细化阶段任务](docs/BACKEND_REWRITE_STAGES.md)：任务编号、前置条件、交付物与验收门槛，结合实施记录查看状态。
- [复制基线](docs/records/backend-copy-20261116/manifest.json)：源文件哈希、来源提交与适配范围。

作品、会话、任务、认证、运营及素材、模型供应商、语音、账本、上下文算法、导入导出的运行实现均已迁入 TypeScript，按 API、业务层、数据层拆分，外部服务适配和装配分别归 infrastructure/runtime。生产检查禁用 allowJs；backend/compat 的旧 `.mjs` 路径只做导出兼容，不再承载旧业务实现。P0 完整摸排仍后置。

[最新迁移与验证记录](docs/records/remaining-ts-drizzle-20261116/README.md)包含222项回归、旧价格权限断言冲突、三层检查和未验收范围。[上轮领域记录](docs/records/domains-ts-drizzle-20261116/README.md)与[第一批记录](docs/records/express-ts-drizzle-20261116/README.md)保留历史对照。构建启动见[服务说明](services/xinyuzhou-api/README.md)。没有部署或连接生产库。

2026-11-16 目录整理：本目录承接原remake内容；两个管理端规划位于上层兄弟目录。历史records中的旧绝对路径保留。最新并发修复和698次接口回归见[pg修复记录](docs/records/pg-concurrency-20261116/README.md)。
