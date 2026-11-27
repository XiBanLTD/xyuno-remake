# v0／v1 管理客服实时通知验收

日期：2026-11-27。本文记录[普通会话接入](ADMIN_SUPPORT_CONVERSATION_ACCEPTANCE_20261127.md)之后追加的管理端 WebSocket 通知。两版真实管理 WS／HTTP、后端事务与权限验证、前端定向测试及当前 5175 浏览器核心会话更新通过；v0 另完成关闭会话后的列表未读与排序更新。具体覆盖与未覆盖范围如下，未部署、提交、push 或合并。

## 通知与消息写入

v0／v1 复用同一会话和列表界面，各自连接旧／新业务目标。WebSocket 只传会话变更通知和游标，客户端收到通知后重新读取所属目标的管理 HTTP；消息正文、附件与已读结果以 HTTP 为准。普通回复继续使用原 `POST tickets/:id/messages`、幂等键及未知结果回执核实，不通过 WebSocket 写消息，也不改变原业务状态流转。

实现入口：[共享订阅与连接状态](../xyuno-business-admin/src/live/ticket-events.tsx)、[会话界面](../xyuno-business-admin/src/live/ticket-conversation.tsx)、[管理 WebSocket 服务](../xyuno-backend/services/xinyuzhou-api/src/api/product/support-socket.ts)、[真实事务与连接集成验证](../xyuno-backend/services/xinyuzhou-api/tests/migration/support-events.integration.mjs)。

前端连接路径为 `target.productBase + product/tickets/events/ws`，两版 upstream 均为 `/admin/v1/product/tickets/events/ws`。v0 通过精确代理访问旧 18084；v1 使用 `/admin/v1/` 访问当前 18187。管理 token 放在连接首帧 `{type:"auth", token, after_seq?}`，不放 URL；不借用旧用户 social WebSocket 的 SK 认证。服务端首次及后续每次补读均重验管理身份与客服权限，事件带 `scope.tenant_id`／`scope.access`；账号身份或权限范围改变关闭为 4003，失效认证关闭为 4001，不沿用连接建立时的旧授权。

## 持久事件与服务端推送

后端从 `product_events` 读取 `support_ticket_changed`／`support_reply`，关联账号后按 tenant 过滤，复用既有事件全局事务锁至 commit；回滚事务的事件不可见。WebSocket 服务每秒重新鉴权并读取持久事件后推送浏览器：v1 经内部 HTTP，v0 旧端直接鉴权补读。浏览器正常连接时不定时拉消息；服务端采用每秒读取数据库的方式发现事件，并非 PostgreSQL 直接广播。

单页读取 100 条，满页后 50 ms 继续补读；积压超过 1000 条或客户端游标超过当前高水位时发 `reset`，由客户端重新读取当前 HTTP 状态。空闲时每秒发送 `checkpoint`。连接限额为每身份／权限范围 4 个、单进程总计 64 个。服务端每 5 秒执行 ping／pong 活性检查；没有收到上一轮 pong 或连接停留在 closing 时终止连接并释放名额。浏览器收不到通知达 15 秒则主动终止本次连接，进入重连及 HTTP 同步状态，避免半开连接一直显示已连接。

## 前端同步与恢复

每个 target／token 共用一个连接。`ready`、`ticket.updated`、`checkpoint`、`reset` 均携带目标版本；版本不匹配时拒绝该连接。`ready` 触发 HTTP 全刷新；`ticket.updated` 按序号去重并以 150 ms 合并刷新，`checkpoint` 更新游标；`reset` 采用新游标并全量刷新 HTTP。重连携带当前连接内存中的 `after_seq`，退出／切换目标后不复用另一身份或目标的游标。持久事件支持上述范围内补读，超出范围由 HTTP 当前快照恢复，不保证无限历史逐条重放。

列表订阅不依赖打开详情，通知可刷新未读、状态和排序；当前会话只对自身消息刷新，读取不清空草稿。HTTP 详情仍有标运营已读的既有副作用，打开会话后的已读更新不能与列表只读混称。

连接中断按 1 至 30 秒指数间隔重连。非 live、非 denied 且页面可见时，每 30 秒触发 HTTP 同步；用户仍可手动刷新。连接恢复或页面恢复可见时重新读取。鉴权／权限拒绝关闭码 4001／4003 停止自动重连及定时 fallback，并显示需要重新验证身份；不会切到另一业务版本或演示数据。正常连接时不再以原 5 秒会话轮询作为主要更新方式。

## 验证记录

实施者运行以下前端定向命令，分别 35 项、7 项通过，合计 42 项；这是限定文件覆盖，不是前端全量套件。

```sh
npm test --prefix xyuno-business-admin -- src/tests/auth-store.test.ts src/tests/ticket-events.test.ts src/tests/ticket-conversation.test.tsx src/tests/v0/legacy-readonly.test.tsx src/tests/v0/legacy-product.test.ts
npm test --prefix xyuno-business-admin -- src/tests/v0/legacy-proxy.test.ts
npm run build --prefix xyuno-business-admin
```

正式前端 build 通过。测试含共享连接、事件去重、断线重连、失活超时、草稿保留、target 隔离，以及普通管理员和 v1 受限 `mk-ops` 的最小登录／恢复／退出／切换；没有由 WS 可鉴权直接推定其 HTTP 详情可读。

后端 `tests/migration/support-events.integration.mjs` 的真实 DB／HTTP／WS 集成 1 项通过、0 失败、0 跳过，覆盖事务提交锁／回滚、tenant 过滤、恢复／reset、同租户详情 200、跨租户 404、受限身份账号接口 403，以及撤权后 HTTP 401／WS 4001。既有 `product-operations.integration.mjs` 回归 5 项通过。构建后在 `xyuno-backend/services/xinyuzhou-api` 执行：

```sh
XINYUZHOU_TEST_PG_BIN=/opt/homebrew/bin node --test dist/tests/migration/support-events.integration.mjs
XINYUZHOU_TEST_PG_BIN=/opt/homebrew/bin node --test dist/tests/migration/product-operations.integration.mjs
```

两项 PostgreSQL 测试串行执行，避免本机并发临时集群的共享内存资源冲突。旧仓 `npm run check:mirror --prefix /Users/markqin/xb-project/xyuno/services/xinyuzhou-api` 的 113 项镜像检查通过；这不是 113 项业务测试。`npm run build --prefix xyuno-backend/services/xinyuzhou-api` 最终通过。

真实 `node tools/business-v0-local/verify-support-ws.mjs` 经 5175 代理握手与业务追加事件已验证 v0 序号 43→44、v1 287→288。两版真实受限 `review_tickets` 管理身份均得到 session／reviews／所属 ticket 详情 200，overview／accounts 403，WS 返回正确版本、tenant／access 的 ready 与 checkpoint。脱敏证据为 `.runtime/business-v0-local/support-realtime-backend-evidence.json`，不含管理凭据。

根 Agent 在当前 5175 浏览器打开 `[本地浏览器验收] 客服会话 v1`，观察到“实时消息已连接”；保持输入草稿时，新增“WebSocket 浏览器验收 v1”追问自动进入会话且草稿完整保留。随后点击发送，页面显示已回复／回复已发送，输入清空。

v0 使用旧管理 Token 登录，客服页显示“实时消息已连接”。保持会话打开和草稿“v0 WebSocket 草稿保持验收”，追加序号 46 的追问后，新消息自动出现且草稿完整保留；UI 发送成功后显示已回复／回复已发送、输入清空。关闭会话时列表第 8 行显示已回复／已读；随后追加序号 48 的追问，不点击刷新即自动移至第 7 行并显示待回复／未读。这分别证明打开会话与只看列表时读取和已读行为一致，当前运行页面已加载本轮改动。

列表证据使用序号 48 的完整观察，不计此前受 HMR 中断的尝试。两版受限管理身份的验收来自真实 HTTP／WS 脚本及前端测试，未做受限身份浏览器操作，不将普通管理员浏览器结果外推为所有角色通过。

## 未覆盖范围

用户侧仍缺真实 HTTP gateway identity。本轮沿用隔离本地数据库与真实用户业务事务准备／读回数据，不能将其称为用户 HTTP 认证或完整用户 HTTP→管理端闭环。客服附件上传、真实 OSS、生产发布、旧 C++ 网关和独立 Python 资源适配器不在本轮范围。

未在浏览器逐项注入断网、半开、撤权或未知发送结果，也未重验全部主题、窄屏、键盘及 Dialog 关闭矩阵；这些边界按本轮定向测试、真实连接／回执及上一轮具体记录分别判断。v1 关闭会话后的列表未读变化未单独做浏览器验证，不能由共用实现或 v0 观察直接称 v1 该场景已实测。
