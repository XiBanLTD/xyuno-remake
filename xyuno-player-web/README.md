# xyuno-player-web

v1 玩家端。Vue 3 + Vite，界面沿用 V4 玩家端，数据接 v1 Client 的服务端会话。不适用管理端的 React + shadcn/ui 约定。

设计与分步见 [玩家端接 v1 设计](../docs/PLAYER_WEB_ON_V1_DESIGN_20261229.md)，来源与许可见 [SOURCE.md](SOURCE.md)。

## 来源

| 项 | 值 |
| --- | --- |
| 来源仓库 | V4（`XiBanLTD/xyuno-v2`），只读 |
| 分支与提交 | `origin/main` `8c085530de8b0e8af270418c22c89fd7e7b4c93f` |
| 复制日期 | 2026-12-29 |

改动原则：只复制源码，不带 `.git`、凭据、`.env*`、生产配置；保持 V4 的相对目录，原有 `../../packages/...` 引用不改；V4 的设备层、浏览器端输入检测、SK 直连、运营入口删除；不改 v1 接口协议与业务流程，v1 没有的功能隐藏或标"未开放"。此后改动以 remake 提交为准，不回合 V4。

## 目录

```text
apps/player-web/       玩家端入口、视图、组件、服务
packages/web-shared/   前端共用代码
packages/contracts/    前端专用 contracts 副本
tools/web/             角色卡挂件注入脚本（被 PreviewWidgetFrame 引用）
```

## 命令

全部用 bun，在 `xyuno-player-web/` 下执行。

| 命令 | 作用 |
| --- | --- |
| `bun install` | 安装依赖，版本为 V4 锁文件的精确解析值 |
| `PLAYER_WEB_CLIENT_ORIGIN=<Client 地址> bun run dev` | 开发服务器 `http://127.0.0.1:18083/webapp2/`，把 `/webapp2/api/v1/*`（含 WebSocket）、`/webapp2/app2-api/health`、`/local-private-assets/*` 去掉 `/webapp2` 前缀后转给本地 v1 Client |
| `bun run typecheck` | `vue-tsc` 类型检查 |
| `bun run build` | 类型检查后构建到 `apps/player-web/dist/`，`base` 为 `./`，`vendor/` 为 opus-recorder 的 worker |
| `bun run preview` | 预览构建产物（同样需要 `PLAYER_WEB_CLIENT_ORIGIN`） |
| `bun run test` | 单元测试（`tests/unit`），不需要外部服务 |
| `bun run test:integration` | 对隔离的真实 v1 Client 的集成测试（`tests/integration`） |
| `bun run test:e2e` | Chromium 打开真实页面的登录与会话测试（`tests/e2e`） |

`test:integration` 与 `test:e2e` 复用 `xyuno-backend/services/xinyuzhou-api/tests/helpers/endpoint-fixture.mjs`：在本进程内起 Client、临时 PostgreSQL（Unix socket，目录在系统临时目录，结束时删除）和受控上游桩，不连任何外部服务。需要本机 PostgreSQL，二进制目录默认 `/opt/homebrew/bin`，其他位置用 `XINYUZHOU_TEST_PG_BIN` 指定。`test:e2e` 另需 `playwright-core` 能找到的 Chromium，并占用端口 18083。

## 连接本地 v1 Client

页面挂在 `/webapp2/`，Cookie `__Secure-xyuno_session` 的 `Path=/webapp2/`，Client 要求写请求的 `Origin` 等于 `WEBAPP2_PUBLIC_ORIGIN`。本地联调时：

1. 起 Client，并把 `WEBAPP2_PUBLIC_ORIGIN` 设为玩家端源 `http://127.0.0.1:18083`（`scripts/run-business-admin.sh` 默认是 `http://127.0.0.1:5188`，需显式传值；该脚本不在本目录修改）。
2. `PLAYER_WEB_CLIENT_ORIGIN` 设为 Client 地址（该脚本下默认 `http://127.0.0.1:18185`）。
3. 开发服务器不设 `changeOrigin`，`Origin`、`Host` 原样转发。`http://127.0.0.1` 在 Chromium 中属安全上下文，`Secure` Cookie 可写入（`test:e2e` 已验证）。

登录规则按 v1 现状：邮箱验证码 + 密码，注册须填小红书号或内测邀请码（二选一），协议取 `GET /api/v1/legal`；不提供找回密码、未登录反馈和好友邀请码；同一浏览器再次登录会撤销旧令牌，不同浏览器的会话并存；持 SK 的用户经 `POST /api/v1/auth/exchange` 换取会话。
