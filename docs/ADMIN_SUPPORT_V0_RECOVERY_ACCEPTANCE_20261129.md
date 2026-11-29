# 客服回复异常恢复与 WebSocket 重连验收

日期：2026-11-29。真实 Chromium 访问当前 Docker v0 `http://v0.localhost:22800`、v1 `http://v1.localhost:22801`，两版均通过回复超时后的未知结果保护、只读回执核实、同键幂等重放、WS 重连补消息与草稿保留检查。请求未到达且 receipt 未找到的场景保持锁定待核实，**不把这笔请求记为已恢复发送成功**。

未发现需要修复的产品故障，本轮只新增 [浏览器故障验收脚本](../deploy/versions/verify-support-recovery-browser.mjs) 与本地证据 / 文档，没有修改产品源码、重建镜像、提交、push 或部署。其他并行 UI 改动保留。数据库读回针对实际服务数据：v0 外部旧本地隔离库，v1 Docker PostgreSQL 的 `xyuno_v1_client`，未把宿主开发 v1 库当成容器验收对象。

## 故障注入与真实性

| 场景 | 测试做法 | 真实性与限制 |
| --- | --- | --- |
| 后端已提交，浏览器超时 | Playwright `route.fetch()` 将原 POST 实际转发；取得真实后端 200 后扣留响应 31.5 秒，再中止浏览器侧交付 | 触发产品真实 30 秒超时，数据库确有原回复；未伪造成功响应或 receipt |
| 原键重放 | 使用捕获的原 URL、正文、身份与 `Idempotency-Key`，独立向真实后端再发两次 | 验证服务端幂等，不是页面未知结果后的自动重试 |
| WS 断线补消息 | 浏览器 context 离线，并对原生 WebSocket 调用 `close(4000)`；离线期间提交合成用户消息与持久事件，再恢复网络 | 实际新连接携 `after_seq`，收到真实 `ticket.updated`；用户侧为受控本地 DB 事务，不是用户 HTTP / 身份链 |
| POST 未到达 | 在转发前中止原 POST，再解除拦截并查询真实 receipt | 数据库 0 条、receipt 未找到；页面仍不能据此认定未执行并盲重发 |

WS 的 4000 是测试主动断连码，不是权限撤销关闭码。测试只在专用 Playwright 上下文施加路由 / 离线状态；结束关闭 context 与 browser 后移除注入。未创建新身份，未修改产品超时、签名期限或运行服务的网络配置。

## 两版结果

| 检查 | v0 | v1 |
| --- | --- | --- |
| 真实提交后响应超时 | 后端 200，原回复 1 条，页面显示结果待核实 | 同左 |
| 未知结果期间 | 原草稿保留，输入 / 发送及对应关闭按钮禁用；Esc 不关闭 | 同左 |
| 点击「核实发送结果」 | GET receipt 确认 found；显示「回复已发送。」并清草稿；核实阶段 POST 次数为 0 | 同左 |
| 独立再发两次原 key | 两次均 200，与原返回一致；最终消息 / 回复事件 / 回执各 1 条 | 同左 |
| 断线恢复 | 连接数 1 → 2，游标 94 → 补收事件 95；会话更新且草稿保留 | 连接数 1 → 2，游标 11 → 补收事件 12；会话更新且草稿保留 |
| 请求未到达 + receipt 未找到 | 拦截 POST 1 次、数据库 0 条；显示仍待核实，原草稿和锁定保留 | 同左 |
| 浏览器 pageerror | 0 | 0 |

关闭限制是结果未知时的既有保护，不能通过关闭重开、清空草稿或换新 key 绕过。本轮确认了对应关闭按钮与 Esc，未据此宣称完整 Dialog 所有路径均重新验收。

最终原回复标识可用于对应数据库证据：

| 版本 | 原 Idempotency-Key | 原 message_id |
| --- | --- | --- |
| v0 | `3a9096eb-2714-486e-8ae1-e23134438475` | `support_msg_45e8c499-a8d6-47e0-ba61-862fa80193da` |
| v1 | `a3b76e3e-acde-467f-9227-6a8a150f51ba` | `support_msg_f0b2b06d-dab0-47df-8ce4-753374a093d9` |

`durableAudit` 在两次原键重放后分别核对 `messages=1`、`events=1`、`receipts=1`。WS 补消息证明来自实际发送的 `after_seq` 与接收的事件序号，不仅依据页面出现文字推定为 WS 恢复。

## 证据与复跑

最终汇总为 `.runtime/docker-versions/recovery/summary.json`；分版结果为 `summary-v0.json`、`summary-v1.json`。汇总保留检查、原 key / message_id、持久记录计数及脱敏 WS 帧，不含 Token。

两版各有以下视口截图，文件前缀分别为 `v0-`、`v1-`，位于同一目录：

- `timeout-unknown.png`：结果待核实、原草稿、禁用状态与核实入口。
- `receipt-confirmed.png`：回执确认后的页面。
- `reconnected-draft.png`：断线补消息与保留草稿。
- `not-arrived-negative-receipt.png`：未找到回执后的继续锁定状态。

复跑脚本依赖已安装的 Playwright / Chromium、当前 Docker 服务、私有本地凭据及既有合成工单。仅在核实这些固定样本与实际数据库仍属于本地隔离环境后运行；脚本会新增合成回复 / 用户消息 / 持久事件，不是只读检查。若 Playwright 和 Chromium 已在默认位置：

```sh
node deploy/versions/verify-support-recovery-browser.mjs
```

可用 `RECOVERY_VERSIONS=v0` 或 `v1` 选择单版；`PLAYWRIGHT_MODULE`、`CHROMIUM_EXECUTABLE` 指定本机实际已安装模块 / 引擎路径。保留前次证据后再复跑，脚本输出不能自动充当上一次验收结果。本轮测试过程修正了选择器与样本定位，最终结果以汇总为准，这些测试修正不算产品修复。

## 范围边界

这是管理页面与真实后端的定向恢复验收，包含测试工具故障注入；没有真实用户 SK / gateway identity、旧用户浏览器发消息、生产弱网、进程崩溃恢复、跨机器重连、游标过期 reset 或完整所有角色矩阵的新证据。未到达样本继续显示待核实是保护结果，不承诺系统自动解除未知状态；本轮未增加补发按钮或解除机制。

普通浏览器流程见 [客服浏览器验收](ADMIN_SUPPORT_V0_BROWSER_ACCEPTANCE_20261129.md)，租户 / 撤权及已签附件链接边界见 [权限验收](ADMIN_SUPPORT_V0_PERMISSIONS_ACCEPTANCE_20261129.md)，镜像、数据库与启动停止命令见 [Docker 本地记录](DOCKER_V0_V1_LOCAL_ACCEPTANCE_20261129.md)。
