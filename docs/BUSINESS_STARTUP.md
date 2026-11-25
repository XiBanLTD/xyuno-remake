# Business 开发环境一键启动

脚本：[`scripts/start-business.sh`](../scripts/start-business.sh)。启动 business-admin 前端、business-admin-server、client-server，另启动同库唯一 worker 处理后台任务。不会启动 service-admin、C++ 网关、Python 管理控制面或用户前端。

## 首次配置

需要 Node/npm（当前前端 Vite 8 要求兼容的 Node，建议使用现有 Node 22.12+ 或更高版本）、Bun（项目锁定 1.4.4）、Python 3，以及各自独立的业务与运营管理开发数据库。

```sh
cd /Users/markqin/xb-project/xyuno-remake
cp scripts/business.env.example .env.business.local
chmod 600 .env.business.local
```

编辑 `.env.business.local`：

- `WEBAPP2_DATABASE_URL`：已创建的开发库 PostgreSQL URL。迁移只建业务 schema/表，不创建 PostgreSQL 实例或数据库。
- `BUSINESS_ADMIN_DATABASE_URL`：已创建的独立运营管理数据库。内部管理请求通过回环端口 `ADMIN_INTERNAL_PORT`（默认 18089）转发到 client，脚本为本次进程生成专用凭据。
- `WEBAPP2_SERVICE_TOKEN_FILE`：现有开发服务签名密钥的绝对路径，与开发服务配置配套；不要填管理员令牌或用户 SK。
- `XINYUZHOU_SCHEMA`：默认 `webapp2`；同库 worker 唯一性由后端控制。
- `WEBAPP2_MANAGEMENT_URL`：现有开发管理控制面，默认 `http://127.0.0.1:19090`，供原有资源接口使用。
- `ADMIN_AUTH_ORIGIN`：Node 管理认证地址，默认本机 18086。运营前端和业务授权共用此地址，技术服务 JSON 的 `technical.config.adminAuthOrigin` 也须指向同一服务。脚本只启动业务侧进程，管理认证服务需单独启动。旧 Python 环境将该值指向旧控制面，两个管理端统一使用 `VITE_ADMIN_AUTH_MODE=legacy`。
- `WEBAPP2_UPSTREAM`：开发网关，默认 `http://127.0.0.1:18081`，客户端推理等功能依赖它。
- `WEBAPP2_PUBLIC_ORIGIN`：客户端浏览器同源入口，涉及 cookie 会话时按既有部署填写。
- `WEBAPP2_EMAIL_AUTH_CONFIG_FILE`：若使用后台创建客户账号、邮箱注册或注册邀请码，按现有服务要求提供私有 JSON 配置文件（含注册 APP/邮件/管理配置）。未配置时相关接口按后端既有规则拒绝，不由前端伪造结果。
- `WEBAPP2_OSS_ENV_FILE`：需要私有作品素材/工单附件时显式指向开发 OSS 配置；不自动复制旧项目配置。
- `VITE_CLIENT_APP_URL`：用户端入口，本地开发默认 `http://127.0.0.1:18083/webapp2/`，显式置空可隐藏链接。先启动 [xyuno-client](../xyuno-client/README.md)，运营后台的已发布作品或关联过发布记录的审核详情即可打开角色或小说公开页面。生产构建时填写对用户开放的 URL。跳转只携带公开作品 ID 和展示标签，访问权限由用户端自己的会话决定。

配置是当前用户的 shell 环境文件，只加载你自己维护的可信文件；密钥配置和运行目录已被 Git 忽略。脚本不创建管理员或改写已有业务数据；`--migrate` 是显式选择的开发库迁移。

## 使用

```sh
# 初次建表，启动全部进程
./scripts/start-business.sh --migrate

# 日常启动
./scripts/start-business.sh

# 重新按锁文件安装依赖后启动
./scripts/start-business.sh --install

# 指定另一份开发配置
./scripts/start-business.sh /absolute/path/development.env --migrate

# 只校验基本配置与端口，不连接数据库、不启动服务
./scripts/start-business.sh --check
```

缺少 node_modules 时自动安装。拆分服务使用本地 file 依赖，每次冻结安装刷新本地依赖副本，避免启动旧代码。脚本不会自动迁移，除非带 `--migrate`。

| 进程 | 默认地址/说明 | 日志 |
| --- | --- | --- |
| business-admin 前端 | http://127.0.0.1:5173 | `.runtime/business/frontend.log` |
| business-admin-server | http://127.0.0.1:18087/readyz | `.runtime/business/business-admin.log` |
| client-server | http://127.0.0.1:18085/readyz | `.runtime/business/client.log` |
| worker | 无 HTTP 端口；唯一后台任务执行器 | `.runtime/business/worker.log` |

端口通过 `BUSINESS_ADMIN_UI_PORT`、`BUSINESS_ADMIN_SERVER_PORT`、`CLIENT_SERVER_PORT` 配置。前端自动代理到该次管理 API。遇到端口占用直接失败，不杀已有服务；已有同库 worker 时后端会拒绝第二个 worker。

脚本等待服务就绪后打印地址；数据库 ready 不等于网关、管理控制面、邮件、OSS 已通过业务验收。会话模式先用用户名密码或管理 Token 换取短期会话，再查询身份和真实运营概览；显式 legacy 模式使用原管理令牌。

Ctrl-C 或 SIGTERM 只停止该次启动的进程组。一个子服务退出会停止本次其余进程。等待优雅退出 40 秒后仍未结束会输出 PID，保留它处理尚未确认的操作，不强制杀进程。不要立即启动第二份。

## 脚本验收

先在 `xyuno-backend/services/xinyuzhou-api` 执行 `npm run build`，回到工作区根目录：

```sh
XINYUZHOU_TEST_PG_BIN=/opt/homebrew/opt/postgresql/bin node --test scripts/start-business.integration.mjs
```

测试在独立临时库中启动四个业务进程及认证服务，验证真实会话通过运营概览、控制能力、模型与供应商接口，再检查退出后的拒绝、重复端口拒绝和 SIGTERM 清理。如果本机新建 PostgreSQL 实例受共享内存限制，设置 `XYUNO_TEST_LOCAL_PG=1` 可在本机 Unix socket 的现有 PostgreSQL 中创建三个随机测试库并于结束时清理。
