# v0／v1 客服会话接入验收

日期：2026-11-27。本轮已补齐 Business Admin 的客服会话入口、普通文字回复及消息更新，直接修改当前本地工作区。定向测试、两版真实管理 HTTP／业务事务及用户当前浏览器核心会话闭环已通过；具体覆盖与未验范围如下。未部署、提交、push 或合并。

同日后续追加了独立管理 WebSocket 通知，实时连接、断线恢复与权限验证见[实时客服验收记录](ADMIN_SUPPORT_REALTIME_ACCEPTANCE_20261127.md)。本文保留普通会话首次交付的 5 秒轮询与浏览器事实；其中“不含 WebSocket”属于该次交付边界，不代表后续源码现状。普通回复 HTTP、幂等与结果未知保护继续适用。

## 复用与新增范围

原 v1 已有客服列表、详情历史、已读及用户附件查看，后端也已有普通回复接口；缺少前端回复输入和消息更新。原主链接优先进入审核，客服会话难以找到。v0 已有列表适配，但当前联调入口此前拒绝整个 tickets GET 分支，详情、回复及附件未打通。

本轮共用 [TicketConversation](../xyuno-business-admin/src/live/ticket-conversation.tsx) 会话 UI 和 [TicketMessages](../xyuno-business-admin/src/live/ticket-messages.tsx) 消息／用户附件展示。列表主链接打开对话，审核作为独立关联入口；普通客服回复不变成审核工单决定。

| 层次 | 本轮实现与边界 |
| --- | --- |
| 会话界面 | 历史消息、文字回复、发送反馈、手动刷新及定时更新；草稿与后台读取分开，更新不覆盖输入 |
| 目标适配 | [会话路径](../xyuno-business-admin/src/live/ticket-conversation-api.ts) 使用共同 DTO 路径，认证与请求仍由各自 v0／v1 target transport 分流；v0 精确放行详情、messages、assets 与 receipt，不向 v1 回落 |
| 回复命令 | [ticket-reply](../xyuno-business-admin/src/live/ticket-reply.ts) 保留原提交身份、正文与幂等键；结果未知时只读核实 receipt，不换键重发 |
| 已有附件 | 继续使用所属工单的授权签名读取；本轮没有客服附件上传控件，也不新增旧管理上传接口 |
| 审核关系 | 关联审核单保留独立入口及原业务规则；会话发送不代替领取、检查项或决定 |

## 消息更新、已读与状态

打开会话后，每 5 秒在页面可见时读取详情；也可手动刷新。离开会话停止定时器。这是 HTTP 轮询，不是 WebSocket 推送，也不承诺服务端事件实时到达。后台读取失败保留已有消息和草稿，并显示失败信息。

详情 GET 会更新运营已读时间，属于既有业务副作用，不能称作无副作用读取。两版普通回复均允许非 closed 会话，文字最长 4000 字；回复成功后置 answered，closed 会话禁止回复。v1 的 `review_pending` 没有被前端新增为禁回状态；既有 `answerTicket`、`archiveTicket` 和 `support_reply` 事件逻辑保留，v0 不引入 v1 的归档逻辑。本轮不新增任意手工状态修改或管理端关闭接口，各目标仍执行自己的授权、租户及业务规则。

确认发送成功后更新消息并重新读取详情；之后读取失败不能倒推发送失败。发送与轮询并发时，旧读取结果不得覆盖确认后的消息。

未收到明确发送结果时保留草稿及原请求，并限制关闭、导航及目标切换。核实使用原身份与原请求的只读回执；查询仅传 `request_id` 与 64 位十六进制 `text_sha256`，不把完整回复放进 URL。后端核对原回执正文哈希并重建原 POST 指纹。`found:false` 不证明未执行，仍保留未知状态，不自动重发。成功核实后才清空草稿并恢复正常操作。

## 当前测试证据

实现者同次运行 `npm test --prefix xyuno-business-admin -- src/tests/ticket-conversation.test.tsx src/tests/v0/legacy-product.test.ts src/tests/v0/legacy-readonly.test.tsx src/tests/ui.test.tsx`：4 文件、75 项通过，0 失败、0 跳过（会话 7、既有 UI 59、v0 product 5、v0 readonly 4）。会话测试覆盖确认成功后读回失败、未知结果仅 GET 核实、无回执仍锁定、轮询保留草稿、卸载清理、过期读取、发送／轮询竞态、每次新回复使用新操作键，以及 4000 中文回复的短回执 URL 不包含正文。`npm run build --prefix xyuno-business-admin` 再次通过，仅保留既有大 chunk 提示；后端类型检查、旧源码语法检查及双镜像比较通过。此后消息时间改用现有中文本地日期格式，会话定向 8 项及类型检查再次通过，新增 UTC 00:00 对应北京时间 08:00 的断言；不将分批结果相加为 83 项，也不声称时间收尾后再次完整构建。

两版最终运行 `node tools/business-v0-local/verify-support-v0.mjs` 与 `bun tools/business-v0-local/verify-support-v1.ts` 均成功退出；脱敏结果为 `.runtime/business-v0-local/support-v0-verification.json` 与 `support-v1-verification.json`，各记录 10 组检查。覆盖真实附件 prepare／put／finish 与引用、授权签名及私有磁盘读取、签名篡改和未引用附件拒绝、普通回复 answered 与用户业务读回、同键重放／异内容冲突、回执存在／缺失／冲突及租户／操作者／不存在对象授权、仅一次 `support_reply` 事件、用户追问重开并清除已读。4000 中文正文完整读回，SHA256 回执 URL 小于 300 字符且不含正文。

管理侧使用正在运行的真实 HTTP。用户发送、附件上传与读回使用真实 `ProductService`／`AssetsService` 和隔离本地数据库；当前缺少 gateway identity，**未覆盖用户 HTTP 认证、用户客户端或完整用户 HTTP 到管理端闭环**。没有用假网关身份替代。短历史浏览器样本另外保存在 `support-v0-browser.json`／`support-v1-browser.json`，不覆盖上述长文本证据。

本地 v0 已开放精确 tickets 路径并配置私有磁盘存储，18084 提供 300 秒签名读取；v1 通过显式本地存储环境变量和独立只读 18194 服务读取。此前 tickets GET 全部 405／`assetStorage:null` 已不再是本轮联调环境状态。当前 18185／18187／5175 按原 `run-business-admin.sh dev` 模式重启加载改动，旧 18085／18087／5174 实例不在本轮修改范围。启动、停止前仍须重新核对端口、实际进程和 cwd，详见[联调说明](../tools/business-v0-local/README.md)。没有验收真实 OSS 或生产外部服务。

## 交付界限与剩余范围

根 Agent 在用户当前 5175 浏览器完成两版主标题进入普通会话、真实附件显示（图片 `naturalWidth: 320`）、普通回复发送、状态变为 answered、清空输入及显示新消息；查看了 v1 深色会话的附件与输入区布局。v1 使用现有本地服务 Token 登录，退出后切换 v0 Token，目标与会话未串用；这是本次浏览器登录证据，不冒称浏览器密码登录。脚本中的密码认证 HTTP 与浏览器操作分开记录。

两条浏览器回复随后通过真实用户业务事务读回，各精确匹配 1 条，证据为 `.runtime/business-v0-local/support-v0-browser-readback.json` 与 `support-v1-browser-readback.json`。首次 v0 追问发生在热更新后重新登录之前，只作为读回证据。第二次在会话保持打开时追加“轮询验收：页面保持打开时收到的新消息。”，记录为 `support-v0-browser-poll-open.json`；根 Agent 没有点击刷新，消息自动进入页面，同时“轮询验收草稿，暂不发送。”完整保留。页面显示北京时间 `2026/11/27 16:26:43`，证实当前运行页面已读取收尾源码。

关闭保护实际覆盖：v1 取消触发丢弃确认后选择“继续编辑”，输入保留；v0 在上述轮询草稿上关闭、确认“放弃修改”后返回列表，该会话显示待回复／已读。用户追问先将业务状态置 open、清除已读，随后会话详情轮询恢复运营已读，符合既有副作用。两仓本轮差异的 `git diff --check` 通过。

本轮完成已有工单的文字会话核心闭环及用户已有附件读取，不包含客服附件上传、WebSocket、新建旧客服关闭接口或其余 v0 模块写接入。未逐项浏览器验证浅深色、窄屏、全部键盘路径、所有角色、全部 Dialog 关闭路径及未知结果故障；结果未知的证据来自组件测试和真实回执契约，不冒称实际浏览器断网后已核实恢复。v1 新追问自动更新未单独做浏览器操作，其共用轮询以组件测试及本次 v0 打开期间的真实新增消息为证据。用户 HTTP、外部网关与云存储限制仍如上，不从构建或核心浏览器通过推导全量迁移完成。

其他模块与历史盘点见[剩余集成清单](ADMIN_V0_REMAINING_INTEGRATION_20261127.md)；本地服务启动与依赖见[联调说明](../tools/business-v0-local/README.md)。
