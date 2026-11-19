# 运营前端与两端服务通信校验

2026-11-18 本地执行。Chrome 加载生产构建，在兑换码页面登录、提交、等待错误并点击重试。测试静态服务器将同源 /admin/v1 请求转到 Business Admin，Admin 通过独立内网 HTTP 监听向 Client 委托操作。各服务实例在同一测试进程中运行，实际经过回环 HTTP。管理身份服务使用本地测试实现。

## 数据隔离

脚本通过本机 /tmp Unix socket，以当前系统用户访问 PostgreSQL 5432，使用 template0 创建两个随机命名的数据库。Client 在自己的测试库运行迁移，Admin 单独连接另一个空库。夹具在运行前和结束时检查 Admin 用户表数均为零。重试时切换到共享 Client 业务测试库的第二个 Client 实例，结束后删除本次创建的两个数据库。本机首次尝试创建两个独立集群时达到共享内存段上限，本轮采用同实例双库。

## 校验矩阵

| 场景 | 操作与观测点 | 通过条件 |
|---|---|---|
| 身份边界 | 浏览器用错误管理凭据登录；直接访问无服务凭据的 Client 内网入口 | 两个入口各自返回 401 |
| 已提交但响应损坏 | Client 完成兑换码写入并准备返回 200 时，把内部响应体替换为损坏 JSON | 浏览器收到 502 / invalid_admin_response，库内兑换码已增加一条 |
| 已提交但响应超时 | Client 完成写入后挂起内部响应，等待 Admin 的实际超时 | 浏览器收到 504 / admin_result_unknown，库内兑换码已增加一条 |
| 两种故障后的恢复 | 检查输入锁定和 Esc 保护，再点击重试并路由至第二个 Client | 浏览器两次 POST 的请求体逐字相同，两跳的幂等键一致。重试返回 200 和兑换码，弹窗关闭 |
| 日志关联 | 分别比对失败与重试的 Admin 响应头 X-Request-Id 和对应 Client 收到的 X-Parent-Request-Id | 每次逐跳相等，两次尝试的请求编号不同 |
| 幂等冲突与落库 | 成功重放后使用原键提交不同金额，随后查询 Client 库 | 返回 409 / idempotency_conflict。每个场景最终只增加一条兑换码，原键仅有一条重放记录 |
| 缺少重放契约 | 前端组件测试构造未登记的写入口，分别返回 502 和 504，再让首次状态查询失败、第二次成功 | 只发送一次 POST；后续两次均为 GET。首次查询失败后保持弹窗，人工核对后关闭 |

最后一项使用前端组件和模拟 HTTP；当前兑换码接口具备重放能力。真实双库端到端覆盖表中的前六项。此次实测为本机回环 HTTP，生产 TLS、代理和跨主机网络需在对应环境单独验收。

## 复跑

在仓库根目录执行。需要 Bun、psql、可创建数据库的本机 PostgreSQL 用户、Chrome 和 Playwright Core。PLAYWRIGHT_CORE_MODULE 指向本机 playwright-core/index.mjs，也可在测试脚本可解析 playwright-core 时省略。CHROME_BIN 指向本机 Chrome 可执行文件。

```sh
npm --prefix xyuno-business-admin run build
(cd xyuno-business-admin && VITE_ADMIN_AUTH_MODE=legacy npm run build)
XYUNO_SPLIT_ENDPOINTS=1 bun test --timeout 120000 ./xyuno-business-admin/scripts/communication.integration.mjs
npm --prefix xyuno-business-admin test
```

本轮结果为生产构建成功，浏览器双库集成 1 项通过（含两个故障场景），前端测试 29 项通过。集成失败时按首次写入、Admin 错误映射、浏览器重试、Client 重放和最终数据库计数的顺序定位。
