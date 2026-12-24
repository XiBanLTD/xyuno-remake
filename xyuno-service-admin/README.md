# xyuno-service-admin

React + TypeScript + Vite + shadcn/ui 服务控制台。外壳、UI、主题与样式复用工作区内已固定版本的 satnaing/shadcn-admin（e16c87f213a5ba5e45964e9b67c792105ec74d26），许可见 licenses/。不包含 C++、资源适配器或底层执行实现。

## 本地运行

```sh
cd /Users/markqin/xb-project/xyuno-remake/xyuno-service-admin
bun install --frozen-lockfile
bun run dev
```

地址 http://127.0.0.1:5175/ 。默认使用新版 Node 管理认证。用户名密码或原管理 Token 换取短期会话，保存在当前页面内存，刷新后重新登录。管理员账号入口提供登录资料、一次性密码设置凭据和会话管理。验证码暂未开放。若环境仍使用旧 Python 控制面，构建时设置 `VITE_ADMIN_AUTH_MODE=legacy`，只使用原管理口令。也可选择“预览页面布局”，不加载数据、不允许写入。

开发代理按接口归属独立配置。平台 API 默认使用 18086，可设置 `SERVICE_PLATFORM_ORIGIN`。供应商与模型默认使用 18086，可设置 `SERVICE_CONTROL_ORIGIN`。能力、任务与动作默认使用 18087，可设置 `SERVICE_POLICY_ORIGIN`。业务运营前端链接可通过 `VITE_BUSINESS_ADMIN_URL` 配置。代理只开放浏览器需要的管理路径。

SK 管理的「测试客户端」打开管理服务 bootstrap 配置中的 `clientUrl`（对外字段 `client_url`），由设备 SK 授权。旧网关默认在 18081 提供 `/client/`。要从 remake 运行本次迁入的[测试页静态资源](../apps/gateway/client/index.html)，在本目录执行 `bun run dev:sk-client`，将开发管理服务的 `bootstrap.clientUrl` 设为 `http://127.0.0.1:18082/client/`。此预览进程只监听本机，通过 `SK_TEST_GATEWAY_ORIGIN`（默认 `http://127.0.0.1:18081`）代理能力、配置、对话 WebSocket。测试页会在新窗口填入 SK，点击「连接」才向网关发起请求。用户产品前端使用独立的 `/webapp2/` 入口。

## 当前页面与验收

页面覆盖工作台、数据看板、代理商与权益、代理商应用、SK、授权设备、上游应用、音色与绑定、供应商与模型、能力、任务、动作、同步、审计、只读数据库和接入文档。代理商按租户范围使用已授权入口。

工作台提供资源指标、待核实记录、结果分布和常用操作。看板提供审计趋势和同期比较、应用设备排名、操作热力图、授权状态分布、历史压测和默认配置。数据来源、分母、缺数行为及旧页逐项核对见[验收记录](docs/ACCEPTANCE.md)。

## 验证与产物

```sh
bun run typecheck
bun run test
bun run build
```

构建产物位于本目录 `dist/`，部署为静态站点；服务端需配置SPA回退及两条明确的同源代理，不向浏览器下发服务器密钥。没有执行生产部署。

2026-11-17：17项测试通过（动作payload、缺省继承、版本/权限字段、未知结果、HTTP错误/撤销、敏感脱敏、弹窗关闭）。经真实本地同源代理验证 root/dealer 登录、创建测试代理商、设置权益、轮换撤销、停用撤销与未开放能力503。联调账号已停用，记录位于 `.runtime/dev-admin/service-admin-frontend-smoke.json`。浏览器检查了总览、导航、账号/授权页面及预览禁用状态；尚未全量双角色页面验收。
