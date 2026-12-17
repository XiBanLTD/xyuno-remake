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

## 主动 Aliyun 审核配额

Business 迁移 `0031-provider-quota.sql` 创建共享配额表。启用 `GUARDRAIL_ACTIVE_PROVIDER=aliyun` 时，使用同一 Green 账号和地域的 Business 实例必须连接同一个 Business PostgreSQL。配额身份从服务端配置的 `GUARDRAIL_ALIYUN_ACCOUNT_ID` 与 `GUARDRAIL_ALIYUN_REGION` 获取。使用同一云账号的 RAM 主体及轮换密钥沿用相同账号标识。

为每个账号和地域在 `business_archive.moderation_provider_quotas` 中配置 `service_code='*'` 的总预算，再按开通的服务码配置对应预算。实时文本使用 `realtime`，作品快照检测和音频提交、查结果使用 `async_work`。每条记录填写 `requests_per_second`、`concurrency` 和 `queue_capacity`，队列为零表示满载时直接拒绝。应以已核实的账号总额度、各地域各服务额度、以及可能共用额度的其他系统调用量为依据，使两条通道预算的合计不超过各级可分配额度。某通道缺少账号总预算或服务预算时，该通道调用返回未确认。

各通道独立计算一秒滑动窗口、并发、排队，排队上限为实时 1 秒和异步 2 秒，调用总时限 12 秒，且受业务策略更短时限约束。429 触发同账号、地域、服务的两通道共享退避，至少 2 秒，供应商 `Retry-After` 更长时采用更长时间。到期通过原配额恢复，应用不会立即重发原检测或音频提交。PostgreSQL 中断导致在途租约无法释放时，租约最多保留至获准后 15 秒。

模拟验证使用本机隔离数据库和合成供应商回包：

```sh
XINYUZHOU_TEST_PG_BIN="$(pg_config --bindir)" node --import tsx --test tests/split/moderation-provider-quota.integration.test.ts
```

### 生成审核批量结果

Client 经通信节点调用 Business 的 `POST /internal/v1/generation-reviews/case-results`。使用显式 API 授权的环境须在 Client → Business 的发布配置中授予 `c2b.case.generation-results`。旧通信节点或旧 Business 明确返回接口不存在时，在同一个请求期限内走既有逐条查询。接口撤权、业务错误、单项缺失和请求超时仍按原协议返回未确认或未找到。

## V1-15 本地离线预演

在本目录执行，需本机 Node、Bun 和 PostgreSQL 的 `initdb`、`pg_ctl`、`postgres`。

```sh
XINYUZHOU_TEST_PG_BIN="$(pg_config --bindir)" node scripts/check-v1-15-offline.mjs
```

检查使用私有临时 PostgreSQL Unix Socket 和环回模拟供应商，覆盖签名和异步音频、429 和共享配额、监控及合成账单对账、灰度回滚和租户隔离。子进程只继承白名单环境，Bun 关闭自动加载环境文件。输出一行 JSON。失败、错误、跳过或未执行均返回非零。

真实云标签、供应商时延、账号配额、真实账单及线上灰度另待授权验收。
