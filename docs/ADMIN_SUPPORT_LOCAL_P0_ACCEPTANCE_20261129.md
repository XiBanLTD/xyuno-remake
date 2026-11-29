# 客服本地 P0 接口对齐与权限验收

日期：2026-11-29。当前没有线上环境，本轮在实际 remake 工作区补齐旧用户 SDK 提问、管理客服回复、用户 HTTP 读回的本地验证，并补附件及权限反例。旧 `GatewayApi`／`BusinessWorkspace`、运行中的旧 HTTP／WebSocket、PostgreSQL 和私有磁盘存储参与真实处理；**gateway identity 上游由显式契约替身提供，真实用户认证链仍未验收**。没有部署，没有新增浏览器操作证据。

此前普通会话与管理实时通知的结果分别保留在[会话验收](ADMIN_SUPPORT_CONVERSATION_ACCEPTANCE_20261127.md)和[实时验收](ADMIN_SUPPORT_REALTIME_ACCEPTANCE_20261127.md)。本文不把 11 月 27 日的浏览器结果改记为本轮通过，也不据共享 UI 推定 v1 用户 HTTP 链已验证。

## 本轮链路及真实性边界

执行入口是 [verify-support-user-http.ts](../tools/business-v0-local/verify-support-user-http.ts)。Bun 原位加载旧仓 `webapp2/src/services/api.ts` 的 `GatewayApi` 与 `webapp2/src/services/business.ts` 的 `BusinessWorkspace`，只将 SDK 的 `/webapp2/` 同源挂载前缀改接本地 `http://127.0.0.1:18084`；请求方法、正文、Authorization、Idempotency-Key 与 SDK 错误处理沿用旧实现。用户 WS 客户端按旧 `services/product.ts` 的 `openProductEvents` 协议编写，未执行该函数或 Vue 组件。此验证没有打开旧用户页面，也未修改旧仓源码。

| 层次 | 本轮实际使用 | 不能据此宣称 |
| --- | --- | --- |
| 用户调用 | 原旧前端 SDK → 实际 18084 用户 HTTP → 原业务／隔离数据库 | 用户浏览器 UI、Cookie 登录或真实 SK 签发通过 |
| 用户身份 | 原 IdentityService 调用身份边界；本地 fetch 拦截返回受约束的合成 subject | 19998 有真实网关监听，或真实 gateway identity 已接通 |
| 管理调用 | 原管理 HTTP、管理 WS、真实旧 Python 管理认证；另以本地数据库创建受限 `review_tickets` 测试口令 | 受限口令签发页面或全部角色浏览器流程通过 |
| 消息与附件 | 原事务、事件、幂等记录、私有磁盘文件及 HMAC 签名读取 | 云 OSS、生产网络或多机能力通过 |
| 前端与版本 | 当前 5175 管理前端仍按 v0／v1 目标分流；v0 使用原旧业务 | 新建独立用户前端、所有 v0 写接口迁移完成，或用户 HTTP 测试同时覆盖 v1 |

`SUPPORT_USER_HTTP=1` 只在本地启动器中显式启用。它拦截对 `http://127.0.0.1:19998/gateway/v1/identity` 的进程内 fetch，**没有启动 19998 HTTP 服务**。只有私有 fixture 中未过期、未撤销且符合合成命名空间与固定 scopes 的 SK 可获得 subject；未知 SK、撤销／过期及畸形 subject 拒绝。该检查是替身的输入约束，不是外部认证验收。合成材料留在 `.runtime/business-v0-local/support-identity-fixtures.json`，不写入文档或 Git；脚本结束撤销本次 SK 并停用本次受限运营口令。

## 对齐的请求与读回

下表用户路径均为实际 upstream `/api/v1`，管理路径前缀为 `/admin/v1/product`。旧前端挂载 `/webapp2` 仅由测试适配器转换，不改业务契约。

| 动作 | 请求与身份 | 已核对结果 |
| --- | --- | --- |
| 用户上传 | 用户 SK，`POST /api/v1/assets`，`{data: base64}`，原上传幂等键 | ready 资源；原 prepare／finish 幂等记录与本地对象存在；原上传流程包含 put；`GET /api/v1/assets/:id/content` 由原 SDK 取得内容 |
| 用户提问 | 用户 SK，`POST /api/v1/support/tickets`，`{subject,text,attachments:[asset_id]}` | 返回工单；同键同内容返回同结果，异内容 `idempotency_conflict`；管理列表、详情与 WS 识别同一工单及附件 |
| 管理详情／附件 | 受限管理 Bearer，`GET tickets`、`GET tickets/:id`、`GET tickets/:id/assets/:asset_id` | 所属工单可读，签名 URL 可取文件；详情继续具有运营已读副作用 |
| 客服回复 | 受限管理 Bearer，`POST tickets/:id/messages`，`{text}` 与原 Idempotency-Key | 返回消息；同键重放一致；`GET tickets/:id/receipt?request_id=...&text_sha256=...` 返回 `found:true` |
| 用户读回 | 原 SDK `GET /api/v1/support/tickets/:id`、`GET /api/v1/social/events?category=system&limit=30` | 状态 answered、最后消息正文与客服回复一致；系统通知包含同工单 `support_reply` |
| 用户实时／恢复 | `/api/v1/social/ws`，子协议 `xinban.social.v1`；首帧 `authenticate` 携 SK 与 `after_seq` | 收到原 `support_reply`；以该事件前一游标重连可补读已提交事件 |
| 追问／关闭 | `POST /api/v1/support/tickets/:id/messages`，`{text,attachments:[]}`；`PATCH /api/v1/support/tickets/:id`，`{status:"closed"}` | 追问 author_role=user、状态 open、operator_read_at 清空；用户关闭后客服回复 409 |

本轮管理回复仍只含文字，没有新增客服上传接口或控件。未知回复结果仍按原请求、原身份、原键查只读 receipt；`found:false` 不能证明未执行，不应换键重发。该未知结果保护的完整证据沿用 11 月 27 日记录，本轮新增 HTTP 脚本验证的是成功回执与重放，不冒称新做了浏览器断网注入。

## 附件与权限反例

- 同租户另一用户及另一租户用户均不能读取、追加消息或关闭本用户工单；同租户另一用户也不能读取附件内容。
- 受限管理身份可访问 session、reviews、tickets；accounts、reports、creators、dashboard 返回 403。跨租户详情、回复和附件授权请求返回 404。
- 工单未引用的 ready 附件不能经该工单取得签名；篡改签名及以正确密钥签署但已过期的 URL 均返回 403。过期检查不是以错误签名冒充。
- 停用受限运营口令后管理 HTTP 返回 401，管理 WS 关闭。撤销用户合成 SK 后用户 HTTP 拒绝，原用户 WS 与重连 WS 均以 1008 关闭，且未收到撤权后的客服回复。
- 精确路由／方法白名单拒绝错误工单方法及附件删除，不以开启客服试用为由放开全部用户写接口。

脱敏结果位于 `.runtime/business-v0-local/support-user-http-verification.json`，最终 run 为 `20997d61846948c4`，工单 `ticket_0bbd63f1-f746-4b42-aa7e-45df7567ece9`，记录 7 组场景成功；这不是 7 个独立测试文件或全量套件。管理事件序号 64、用户回复事件序号 66；本次两条用户 WS 撤权关闭码均为 1008，不能把该关闭码用于描述管理 WS。重跑会生成新标记及覆盖该结果文件，不可拿历史文件当作新一轮执行成功。

本轮同时重新执行以下既有会话回归，均 exit 0，各记录 10 组检查，结果分别更新到 `support-v0-verification.json` 和 `support-v1-verification.json`。包含附件、4000 中文回复、同键重放／冲突、SHA256 短回执与权限、仅一次回复事件及追问重开；这两份脚本的用户侧仍是业务层事务，不是用户 HTTP。

```sh
node tools/business-v0-local/verify-support-v0.mjs
bun tools/business-v0-local/verify-support-v1.ts
```

管理 WS 回归最终 exit 0，经当前 5175 代理验证 v0 游标 71→72、v1 295→296，完整两行结果保存到 `.runtime/business-v0-local/support-p0-ws-regression.jsonl`：

```sh
node tools/business-v0-local/verify-support-ws.mjs > .runtime/business-v0-local/support-p0-ws-regression.jsonl
```

此前一次为落盘而重跑时，v1 因开发 watcher 重启以 1001 中断；核对服务就绪后仅复跑该项并通过。旧 `support-realtime-backend-evidence.json` 仍是 11 月 27 日记录，不作为本轮双版 WS 新证据。

## 复跑、独立复用与回退

先按[本地联调说明](../tools/business-v0-local/README.md)检查依赖、端口、PID 实际命令和 cwd。仅在确认属于本地 v0 的 18084／19190 父进程后停止并重启；不要停另一组 v1 或 5174 实例。在 remake 根目录执行：

```sh
SUPPORT_USER_HTTP=1 python3 tools/business-v0-local/launch.py
bun tools/business-v0-local/verify-support-user-http.ts
```

启动器不自动替换已占用端口。脚本创建新的本地合成账号、工单、图片与测试身份，保留业务和回执证据；本次主验收工单末尾含撤权验证产生的回复，不能将它的最终状态当作适合手动操作的全新样本。

v0 在 remake 中保留独立本地入口，原旧 Node／Python 在旧目录原位导入，依赖复用 remake 安装；没有复制或修改旧源码。管理会话复用 remake 共享 UI，creator/report 仍复用独立 18188 工单进程，不将 v0 数据写入 v1。这里的独立是本地启动、数据与目标隔离，不是已经打包成不依赖旧目录的发行物。当前 5175、18185、18187、18194 已恢复运行并核对工作目录；本轮新增用户 HTTP 场景命中的是 18084，未声称浏览器重新验收上述页面。

需要关闭试用时，核对并停止 v0 父进程，移除 `SUPPORT_USER_HTTP=1` 后按原 `python3 tools/business-v0-local/launch.py` 启动，恢复只开放既有管理路径的模式。保留隔离数据库、私有附件、metadata、工单及回执，不删库重试，不换幂等键补发。18188 与 v1 进程不在该停止／启动范围；停止某个进程会使对应功能不可用，不自动回落到另一版本。代码回退只处理本轮差异，保留工作区无关改动。

## 尚未覆盖

真实用户 SK 签发与 gateway identity、旧用户浏览器提问／通知交互、真实 OSS、客服附件上传、生产配置与线上部署均未验证。当前没有线上环境，外部网关与云存储留为未来环境验收，不阻塞本地接口证据整理。旧 C++ 网关、独立 Python 资源适配器及用户端重写不在本轮修改范围。UI 浅深色、窄屏、键盘及完整 Dialog 关闭矩阵没有本轮新浏览器证据。
