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
