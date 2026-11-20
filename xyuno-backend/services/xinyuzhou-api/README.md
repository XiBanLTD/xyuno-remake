# 芯宇宙独立业务后端

本目录从 xyuno 工作区复制。当前使用 Express 5、TypeScript 5.9、Drizzle ORM、pg 和 ws，Node.js 要求保留 >=22.13。业务服务运行实现已迁入 src 下的 strict TS。生产检查使用 tsconfig.production.json，allowJs=false；原 backend/compat 的 .mjs 仅保留导出兼容，测试与这些导出文件仍由构建配置编译。共享协议包及第三方SDK保持原实现。

安装依赖：

```sh
npm --prefix packages/xinyuzhou-contracts ci
npm --prefix services/xinyuzhou-api ci
```

从仓库根目录检查：

```sh
npm --prefix services/xinyuzhou-api run check
npm --prefix services/xinyuzhou-api test
```

默认测试包含现有配置、旧工作区来源、账本、语音及 Express 传输契约。账本默认使用 Docker postgres:17-alpine；可显式提供本机 PostgreSQL bin 目录，改用仅监听私有临时目录 Unix socket 的一次性数据库。迁移集成测试必须提供此目录，缺失时报错而非跳过：

```sh
XINYUZHOU_TEST_PG_BIN=/opt/homebrew/opt/postgresql/bin npm --prefix services/xinyuzhou-api run test:all
```

`test:all` 包含默认测试和迁移领域的临时 PG、HTTP、WS、任务恢复与完整服务启动集成测试。已确认两条旧价格权限断言与原实现冲突；保留断言后命令仍返回非零，详情与实际计数见 [领域迁移记录](../../docs/records/remaining-ts-drizzle-20261116/README.md)，不得解释成全绿。本次实际验证环境为 Node 26.12.1 / PostgreSQL 18.3；Node 22 和 Docker PostgreSQL 17 尚未复验，不据此宣称目标环境已通过。依赖旧 webapp2 的 split-edge 测试仍为参考，没有计入通过。

`npm start` 的 prestart 会构建；生产制品可先 `npm run build`，再启动 `node dist/src/runtime/server.js`。根目录 server.mjs/config.mjs 保留构建后的兼容导出；旧 backend 兼容导出只在编译产物中运行，不直接执行源码测试。

已有 SQL 初始化、函数和触发器保持不变。Drizzle schema 当前是查询模型，部分表为投影；禁止据此直接执行 drizzle-kit push/generate 替换现有完整 DDL。

启动前显式配置 `WEBAPP2_DATABASE_URL`、`WEBAPP2_SERVICE_TOKEN_FILE`、`WEBAPP2_UPSTREAM`、`WEBAPP2_MANAGEMENT_URL`、`WEBAPP2_PUBLIC_ORIGIN` 及所需邮件/OSS 参数。现有数据必须沿用对应服务密钥；已有安装设置 `XINYUZHOU_LEGACY_DATABASE`，无旧数据的新测试安装显式设置 `XINYUZHOU_LEGACY_MODE=none`，不能同时设置。入口为 `npm --prefix services/xinyuzhou-api start`。

启动会初始化数据库并启动任务调度器。首次开发必须使用隔离数据库及受控上游，不能连接原生产库启动第二个调度器。本仓库不包含前端、独立管理平台、C++ 网关、真实凭据或运行数据。

开发决策见 [后端重写方案](../../docs/BACKEND_REWRITE.md)，旧说明仅作 [历史参考](../../docs/reference/legacy-api-readme.md)。
