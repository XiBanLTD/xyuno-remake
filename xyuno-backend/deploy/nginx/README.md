# client Nginx 接入验收

当前为隔离验收模板，不是已上线配置。2026-11-16 已在临时目录编译真实 Nginx 1.30.6，执行配置语法检查及独立 Bun 发布包的 TLS/分流/会话/两条 WS/故障验证，见 [真实验收记录](../../docs/records/independent-release/NGINX_ACCEPTANCE.md)。后端多实例测试、传输探针及多机业务验收仍须分别记录。

依据官方[WebSocket代理](https://nginx.org/en/docs/http/websocket.html)和[HTTP代理模块](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)：显式传Upgrade/Connection、关闭流式响应缓冲，禁止代理自动重试本轮请求。模板不使用会话粘滞。

示例仅监听loopback HTTP，便于隔离验证；生产保留既有HTTPS域名、Cookie Path=/webapp2/、Origin/CSRF策略。示例外部/webapp2/api映射后端/api，实际前端代理路径须对照部署配置；不擅改Cookie path。同步/v1接口如需公开，应另加明确location并保持原认证，不能将整个/admin暴露。

验收清单：
1. nginx -t；两个client返回可区分的测试实例标识，连续请求确认分流，业务响应不得永久加入调试字段。
2. 登录A后读取B，跨实例CSRF、撤销与WS断开；使用真实TLS验证Secure cookie。
3. 两条WS升级、空闲心跳、换实例重连和持久事件补读；HTTP语音流首块实时到达。
4. 写请求成功但响应中断后不自动重发；同幂等键重试保持原结果。
5. 首跳覆盖伪造XFF；只将实际Nginx源IP列入email配置trustedProxyAddresses，多级代理需单独验证链路。
6. 摘除A后新连接到B，原长连接排空/重连；开源Nginx健康检查方式按实际部署确定，不能把backend /readyz存在等同主动探测已启用。
7. 将300秒代理超时与业务各通道上界核对；它是模板值，不是修改业务超时或吞吐承诺。

client访问控制面目前受原loopback限制。跨服务器部署需要明确的受控本地隧道/sidecar等内部链路并实测，不能直接放宽来源检查；同库与共享加密配置也须一致。数据库、worker、网关容量不会随client数量自动增加。

## 管理端认证

运营与服务管理端各自的 HTTPS 虚拟主机可分别引入 `business-admin-auth.conf.example`、`service-admin-auth.conf.example`。两个片段把各前端的登录、身份与会话路由转发到同一个 Node 管理服务。服务管理端另开放账号管理路由。保留既有业务、平台及控制路由。模板将代理上游设为本机 18086，按实际地址调整；不应把片段装入面向普通用户的 client 入口。

将业务入口的 `ADMIN_AUTH_ORIGIN` 和独立技术服务 JSON 的 `technical.config.adminAuthOrigin` 设为同一个 Node 管理服务地址。已有 `WEBAPP2_MANAGEMENT_URL` 继续服务资源接口。未配独立认证地址的后端沿用既有 management 设置，适用于旧环境。旧控制面仍参与管理鉴权时，两个前端均以 `VITE_ADMIN_AUTH_MODE=legacy` 构建。

## 运营管理端 WebSocket（工单事件）
工单事件 WebSocket 路径为 `/admin/v1/product/tickets/events/ws`，浏览器经 `/api/v1/` 前缀访问时由 `$request_uri` 改写到同一后端路径。`scripts/deploy/business-admin-server/business-admin-server.nginx.conf.example` 的 `/admin/v1/` 与 `/api/v1/{product,capabilities,tasks,actions}` 两个业务 location 已加入升级头：

```
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection $xyuno_admin_connection_upgrade;
```

- **map 定义。** 示例文件开头在 `http {}` 层定义 `map $http_upgrade $xyuno_admin_connection_upgrade { default upgrade; '' close; }`。变量名与 `client-upstream.conf.example` 的 `$xyuno_connection_upgrade` 不同，两个文件可同时加载到同一个 `http {}`。map 变量不能重复定义；若目标 `http {}` 已有等价 map，改用其变量名并删除示例中的定义。
- **普通请求。** 没有 `Upgrade` 头的请求映射为 `Connection: close`，nginx 不向上游保持连接，行为与改动前一致；上游收到的请求多出一个显式 `Connection: close` 头。
- **超时。** 该路径服务端每 5 秒发一次 ping，300 秒 `proxy_read_timeout` 只在上游完全静默时断开，对工单事件足够，不需要另设。`proxy_buffering off` 已设置。
- **认证 location 未加。** `/api/` 与 `/api/v1/` 的认证、服务连接 location 指向认证服务，该服务没有 WebSocket 端点（升级请求直接返回 404），不加升级头。
- **其他配置。** `deploy/versions/web/v1.conf` 与 `v0.conf` 已对工单事件 WS 与用户社交 WS 单独 `include websocket.conf`，`deploy/containers/nginx.conf` 与 `client-upstream.conf.example` 已有升级头，本次均未改动。`business-admin-auth.conf.example`、`service-admin-auth.conf.example` 只含认证路由，不需要。
- **本地验收。** `tests/deployment/business-admin-nginx-ws.test.ts` 用真实 nginx 加载该示例（只替换监听与上游端口），经 `/admin/v1/` 与 `/api/v1/` 两个入口完成 WebSocket 握手（101）并收发消息，断言上游收到 `Upgrade: websocket` 和改写后的 `/admin/v1/…` 路径；普通 GET 断言无 `Upgrade` 且 `Connection: close`。去掉升级头后该测试握手失败。已并入 `bun run test:deployment:nginx`。

## 入口限流（示例，未上线）

`rate-limit-zones.conf.example` 在 `http {}` 中引入一次，用来定义限流区；`rate-limit-server.conf.example` 在每个用到限流的 `server {}` 中引入，把 429 返回成和后端一致的 JSON：`{"error":{"code":"rate_limited","message":"请求过于频繁，请稍后重试。"}}`，并附带 `Retry-After: 1`。管理端前端会直接显示这条提示，GET 请求会保留已加载的数据。各 `location` 按需加上以下配置：

| 入口 | 写在哪个 location | 建议起点 |
| --- | --- | --- |
| 运营管理 API `/admin/v1/`、`/api/v1/product…` | 业务 API 的 location | `limit_req zone=xyuno_admin_api burst=100 nodelay;` `limit_conn xyuno_admin_conn 64;` |
| 管理登录 `/api/admin-auth/login/…`、`sms/challenges` | 认证 location | `limit_req zone=xyuno_admin_login burst=10 nodelay;` |
| 用户 API `/webapp2/api/` | client 入口 | `limit_req zone=xyuno_client_api burst=60 nodelay;` `limit_conn xyuno_client_conn 40;` |
| 用户登录、短信、邮件验证码 | 单独的认证 location | `limit_req zone=xyuno_client_auth burst=10 nodelay;` |

使用时注意：
- **限流键是首跳看到的客户端地址。** 办公室和运营商 NAT 会让很多人共用一个地址，所以这里只用来挡住异常流量，不能当成每个用户的配额。按账号的限制仍由应用负责，例如登录节流。
- **取值依据。** 运营管理的 50 r/s、突发 100，按 `docs/HIGH_CONCURRENCY_PLAN_20261221.md` 的实测设定：单进程 business-admin 在 8 个连接时吞吐约 46 次/秒，单次页面刷新会并发 2–3 个请求。用户侧的数值是保守起点，要等容量目标（D-2）确定后，再用实际访问日志调整。
- **连接上限也会限制长连接。** `limit_conn` 同时计入 WebSocket 和流式响应。用户侧 40 的上限要和单个地址下同时在线的长连接数核对。
- **不要用来掩盖后端排队。** 限流只拦掉超量请求。如果 429 在正常高峰也出现，应该回到容量目标重新评估，而不是只调大这里的数值。
- **本地验收。** `XYUNO_TEST_NGINX=<nginx 路径> node services/xinyuzhou-api/tests/deployment/nginx-rate-limit.local.mjs` 会原样引入这两个示例文件。用 Nginx 1.30.6 实测通过：
  - `nginx -t` 通过。
  - 200 个并发请求中，101 个放行，99 个收到 JSON 格式的 429。
  - 以 25 r/s 持续 4 秒，没有请求被拒绝。
  - 30 次并发登录放行 11 次。
  - 80 个并发慢请求中，放行 64 个。
