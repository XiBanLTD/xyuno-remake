# Business Admin Server

业务运营服务的独立启动工程。这里文件少，是因为 [`src/main.ts`](src/main.ts) 只选择 `business-admin` 角色，实际实现复用兄弟工程 `xinyuzhou-api`；不表示后台只有几个业务模块，也不需要在这里复制一套业务代码。

本服务负责运营 API、案卷与工单、客户数据副本、提示词、词库和安全审计。管理员认证由 Platform 提供；用户权威数据与用户业务命令仍由 Client 处理。完整接口入口见[Business API 索引](../../../docs/REMAKE_V1_API_REFERENCE.md#business-api)，服务与数据归属见[当前 v1 架构](../../../docs/REMAKE_V1_CURRENT_REFERENCE.md#architecture)。

## 从哪里读代码

启动链为 `src/main.ts` → 共享包 `runtime/server.ts` 的 `main('business-admin')` → `runtime/business-admin.ts` 的 `createBusinessAdmin`。下表路径均相对 `../xinyuzhou-api/src/`。

| 要查什么 | 入口与职责 |
| --- | --- |
| 服务角色、监听与排空 | [`runtime/server.ts`](../xinyuzhou-api/src/runtime/server.ts) 选择角色、装配 HTTP／内部监听及关闭流程；[`api/route-policy.ts`](../xinyuzhou-api/src/api/route-policy.ts) 限定角色可接收的 HTTP／WS 路径 |
| Business 组合根 | [`runtime/business-admin.ts`](../xinyuzhou-api/src/runtime/business-admin.ts) 创建数据库、仓储与业务服务，连接授权、路由、客服 WS、本地同步和生命周期 |
| 委托 Client 执行 | [`api/review-http.ts`](../xinyuzhou-api/src/api/review-http.ts) 携带管理身份与请求信息，经内部 HTTP 转发 Client 所有权的操作；不是通过 Business 库直接修改 Client 数据 |
| 案卷、工单与审核 | [`api/cases/`](../xinyuzhou-api/src/api/cases/)、[`business/cases/`](../xinyuzhou-api/src/business/cases/)、[`data/cases/`](../xinyuzhou-api/src/data/cases/)：接收案卷、流程与决定、结果回执及持久化；决定保存与 Client 执行结果分开 |
| 客户副本与数据接入 | [`api/ingest/`](../xinyuzhou-api/src/api/ingest/)、[`business/ingest/`](../xinyuzhou-api/src/business/ingest/)、[`data/ingest/`](../xinyuzhou-api/src/data/ingest/)：本地客户读取、发现／同步、接入设置与指标；客户写命令继续委托 Client |
| 提示词 | [`api/prompts.ts`](../xinyuzhou-api/src/api/prompts.ts)、[`business/prompts/`](../xinyuzhou-api/src/business/prompts/)、[`data/prompts.ts`](../xinyuzhou-api/src/data/prompts.ts)：方案、投递与调用人；外部投递适配在 [`infrastructure/prompts-delivery.ts`](../xinyuzhou-api/src/infrastructure/prompts-delivery.ts) |
| 词库 | [`api/taxonomy.ts`](../xinyuzhou-api/src/api/taxonomy.ts)、[`business/taxonomy/`](../xinyuzhou-api/src/business/taxonomy/)、[`data/taxonomy/`](../xinyuzhou-api/src/data/taxonomy/)；表结构在 [`data/schema/taxonomy.ts`](../xinyuzhou-api/src/data/schema/taxonomy.ts) |
| 安全审计 | [`api/security-audit/`](../xinyuzhou-api/src/api/security-audit/)、[`business/security-audit/`](../xinyuzhou-api/src/business/security-audit/)、[`data/security-audit/`](../xinyuzhou-api/src/data/security-audit/)；供应商适配在 [`infrastructure/security-audit/`](../xinyuzhou-api/src/infrastructure/security-audit/) |
| 业务端口与数据契约 | [`business/ports/`](../xinyuzhou-api/src/business/ports/) 定义仓储等依赖契约；排序 DTO 在 `list-sort.ts`，账号发现存储／读取接口在 `account-discovery.ts`，数据实现依赖这些契约 |

商品、活动、钱包和计费等菜单存在于运营前端，不代表其权威业务都由 Business 本地持久化。查一个功能时，先从组合根定位本地处理或 Client 委托，再沿 API → 业务 → 数据实现追踪，不按前端菜单数推断后端目录数。

## 分层约定与运行边界

本项目采用“按层分目录、层内按业务领域组织”：API 处理协议、授权入口和响应映射；业务层编排规则并依赖端口；数据层实现查询与持久化；外部服务适配放在 infrastructure；runtime 连接依赖并管理生命周期。具体硬约束见[后端 AGENTS.md](../../AGENTS.md)。这是项目的架构选择，不是 TypeScript 语言规定的目录模板；[Express 官方 FAQ](https://expressjs.com/en/starter/faq/#how-should-i-structure-my-application)也明确不规定应用目录结构。

Business 进程有自己的客户发现／同步、指标过期清理与审计同步定时任务；它们由组合根启动和关闭，不等同于 Client 的生成等业务任务执行器。完整业务 worker 使用独立[启动入口](../xinyuzhou-api/src/runtime/worker-main.ts)，仍遵守唯一业务调度器约束。独立服务入口也不表示代码、数据库所有权或运行时依赖已经完全解耦。

本轮只把排序与账号发现的共享类型移到业务端口，避免数据层从具体业务实现导入类型；不改 HTTP、业务方法、事务或定时任务。其他已知架构检查问题仍须单独治理，不能据此称共享核心已全量符合三层约束。

## 启动与检查

从工作区根目录按[业务系统启动说明](../../../docs/BUSINESS_STARTUP.md)或[脚本索引](../../../scripts/README.md)使用现有隔离开发配置。Client 委托、独立数据库与凭据配置见[内部 HTTP 与独立数据库](../../docs/CLIENT_ADMIN_HTTP.md)。不要仅因本目录有 `start` 命令，就假定所需数据库、Platform 与 Client 已配置。

本工程命令以 [`package.json`](package.json) 为准：`bun run start` 启动，`bun run check` 做本工程类型检查，`bun run test` 执行共享核心的 split 测试；`migrate`、`import-accounts` 是显式数据操作，不属于普通启动步骤。共享核心的检查和构建见其 [README](../xinyuzhou-api/README.md)。测试依赖与历史验证边界见[三入口运行记录](../../docs/records/server-split/ENTRIES.md)，历史通过结果不代表本次重新验收。

本工程通过本地 `file:` 依赖使用 `xinyuzhou-api`。修改共享核心后须核对实际启动环境加载的安装包或源码，按现有安装流程刷新依赖；只修改兄弟源码不保证已有安装副本同步。本文是代码导航，不表示已部署或完成生产、多机、容量与全部浏览器验收。
