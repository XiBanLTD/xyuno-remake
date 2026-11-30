# 真实旧 Python 认证本地联调

2026-11-30：常用 Docker v0 入口改由根目录 `./start-v0.sh` 启动和检查，访问 `http://v0.localhost:22800`。该命令复用已初始化本地数据和镜像；参数、依赖、停止方式及共享 remake 功能进度见 [新运行说明](../../docs/V0_REMAKE_SHARED_FEATURES_20261130.md)。下文 `launch.py` 仍是旧 18084 / 19190 服务的底层启动入口，不单独启动 Docker 前端。

2026-11-29 增量：本地可显式开启旧用户 SDK／HTTP 客服验证，见本文末尾[试用步骤](#2026-11-29-旧用户-sdk-与本地-http-试用)与[验收记录](../../docs/ADMIN_SUPPORT_LOCAL_P0_ACCEPTANCE_20261129.md)。该模式仍使用真实旧管理认证，但用户 gateway identity 是进程内契约替身；下文 11 月 27 日脚本的用户侧业务事务边界继续成立。

在当前 remake 实际目录运行，不复制旧仓源码，不读取旧仓运行凭据，不部署。认证入口沿用旧仓原位源码；2026-11-27 经用户授权追加 creator attempt／receipt 最小契约及身份／名称返回字段，具体范围见[创作者工单验收](../../docs/ADMIN_V0_CREATOR_WORK_ORDER_ACCEPTANCE_20261127.md)。入口复用 `.runtime/business-v0-local/metadata.json` 指定的随机隔离 PostgreSQL 库；依赖已有 `.runtime/dev-admin/environment.json` 的本地 Unix socket PostgreSQL、remake 已安装 Node 依赖、支持 registerHooks 的 Node 和 Python cryptography。

```sh
python3 tools/business-v0-local/launch.py
node tools/business-v0-local/verify-auth.mjs
```

启动前检查18084与19190空闲；已运行时拒绝启动，先核对 PID 命令及 cwd 后停止该联调父进程。父 PID 记录在 `.runtime/business-v0-local/server.pid`，Python PID 记录在 `python-control-plane/server.pid`。向核对后的父进程发送 SIGTERM 会一并停止 Python，保留数据/密钥供重启。启动器等待两个服务真实认证就绪后才报告 ready。v1 18185/18187/18086 与前端5175不在启动或停止范围。

- 19190：原位导入旧 `apps/webui/server.py` Console/Handler 与 Tenancy。沿用原 root token 比较和 MK 摘要、角色、期限、吊销、账号启停认证。只暴露 bootstrap/access，access 只允许 create_dealer/rotate_login/disable_dealer；不冒充完整控制面或外部云验收。Python 全部出站 socket.connect 被拒绝。
- Python SQLite 状态与随机合成 keys/enterprise 参数全部在 remake runtime 的 `python-control-plane`，与旧仓状态隔离。`admin.token` 沿用已有本地随机材料，身份现在是真实 Python root；`dealer.token` 由真实 HTTP 生命周期接口签发。文件600权限，勿复制进文档或Git。
- 18084：旧 Node 原位源码、原 contracts 和同一隔离 PG 数据库。保留原限定写白名单；仅出站访问本地 `/api/bootstrap`。不会重建或修改认证业务。
- 5175：现有 Vite 的 v0 auth/API origin 继续指向19190/18084。认证测试实际请求该代理，覆盖缺失/非法、停用、恢复、轮换吊销、过期、设备SK拒绝和租户隔离。

测试每次创建独立标记dealer、合成业务账号及设备SK，保留结果，不重置浏览器旧种子。`issue-device-key.py` 仅作测试准备，调用原 Tenancy 创建应用/设备，以避免 Console 的云同步包装；核心认证通过真实HTTP执行。过期没有伪造新API，仅将本次测试key的SQLite期限设置为过去，再请求原认证链路。轮换由真实HTTP完成，旧key由旧业务标记 revoked。脱敏结果在 `auth-verification.json`。

旧 `.runtime/business-v0-local/start.mjs` / `launch.py` 已改为兼容入口，委托此目录。旧 `test-principals.json`、prepare-writes/verify-writes 等 fixture 身份脚本属于历史协议测试，当前入口不读取它们，不能再将其结果当作真实 Python 认证验收。旧 fixture 不再运行。

## v0 创作者与举报工单独立进程

2026-11-27 举报增量复用同一独立进程及数据库，来源限定 creator/report，旧举报仍由 18084 执行 none/hide/suspend；新增旧 report revision／receipt 契约与对应核实。实际验证及未覆盖项见[举报工单验收](../../docs/ADMIN_V0_REPORT_WORK_ORDER_ACCEPTANCE_20261127.md)。旧源码改动范围另含两份镜像的 `product/operations.mjs`、`product/schema.sql`，不改变 v1 来源或数据。

先启动上面的旧认证／业务服务，再从工作区根目录单独启动工单进程；`launch.py` 当前不自动启动 18188。需要 PATH 中有 Bun。

```sh
node tools/business-v0-local/work-orders.mjs > .runtime/business-v0-local/work-orders.log 2>&1
```

该命令以前台父进程运行，可在独立终端保留。启动器校验已有本地 Unix socket PostgreSQL，首次创建随机 `xyuno_v0_orders_*` 数据库，后续复用 `.runtime/business-v0-local/work-orders.json`。18188 仅服务此固定旧来源；数据库内 `source_identity` 拒绝换目标复用。它与旧业务数据及 v1 工单库分开，不修改 v1 启动／停止范围。不要删除数据库或 metadata 来“重试”未知结果。

停止前核对 `.runtime/business-v0-local/work-orders-parent.pid`（Node）与 `work-orders.pid`（Bun）的实际命令和 cwd，向已确认的 Node 父进程发送 SIGTERM，父进程会转发至 Bun，关闭 HTTP 与数据库连接。停止保留数据库、决定与回执证据。

本地回退入口：停用 18188 可停止新工单服务；旧 18084／19190 与 v1 服务各自独立。此时 v0 工单页面会不可用，不自动回落到 v1，也不将其描述为完整功能回退。旧管理入口仍可按原审核契约操作，但先核实待处理／未知工单，避免另发决定。旧端新增字段保持兼容，回退不要求删除 attempt 或审计／回执数据；代码回退应按本次差异处理，不能覆盖工作区其他改动。

同步发生在工单请求前、写后及受控 `POST creators/sync`／`POST reports/sync`，按旧身份权限处理，没有后台持续同步。测试、已覆盖及未覆盖范围以验收记录为准。

`work-orders.mjs` 与 runtime 中 `createV0Creators` 等入口保留历史命名，当前承接 creator/report 两域，不表示仅支持创作者。举报本地校验从工作区根目录执行：

```sh
node tools/business-v0-local/verify-report-contract.mjs
node tools/business-v0-local/verify-report-work-orders.mjs
```

前者在已确认本地 v0 PostgreSQL 的随机 schema 验证旧契约并清理 schema；后者需要上述实际服务与 5175 代理，创建本地合成数据并验证 HTTP／DB、隔离及回执。后者包含真实旧提交后丢响应的故障验证辅助 `verify-report-lost-response.ts`。结果写入 `.runtime/business-v0-local/report-contract-verification.json` 与 `report-work-orders-verification.json`；不要对生产目标运行，也不要将历史结果当作新一轮通过证据。

## v0／v1 客服普通会话隔离验证

客服详情、附件授权读取和普通文字回复仍使用 `/admin/v1/product/tickets/:id`、`/:id/assets/:asset_id`、`POST /:id/messages`，不走审核结论。普通回复只提交 `{text}`，携带原 `Idempotency-Key`；回复成功保持原有 answered、support_reply 事件及 v1 案卷行为。新增 `GET /:id/receipt?request_id=...&text_sha256=...` 携带64位小写十六进制SHA256，不将回复正文放入URL；只核对原操作者、租户、内容摘要和原 POST 指纹，返回 `{found:true,result:message}` 或 `{found:false}`。未找到回执只说明尚未证实，不授权自动重新发送；冲突返回409。受限 `review_tickets` 身份可查本域回执，不能越租户。

本地附件使用真正的私有磁盘对象存储，不连接 OSS：v0 在本进程18084提供300秒HMAC签名读取，目录 `.runtime/business-v0-local/private-assets`；v1 客户端用以下显式环境变量启用同一存储协议，由独立只读18194进程读取文件。先核对18194空闲，再运行：

```sh
node tools/business-v0-local/local-assets-server.mjs
```

该进程首次生成 `.runtime/dev-admin/local-assets/signing.key`（600权限），对象目录为 `local-assets/objects`，不会输出密钥。重启当前 **18185／18187／5175** 对应的 `scripts/run-business-admin.sh dev` 实例时传以下参数；先核对其 supervisor、进程 cwd 和端口，沿原 run/dev 模式启动。另一个18085／18087／5174实例不在本轮范围。

```sh
XINYUZHOU_LOCAL_ASSETS_DIRECTORY="$PWD/.runtime/dev-admin/local-assets/objects" \
XINYUZHOU_LOCAL_ASSETS_ORIGIN=http://127.0.0.1:18194 \
XINYUZHOU_LOCAL_ASSETS_SECRET_FILE="$PWD/.runtime/dev-admin/local-assets/signing.key" \
./scripts/run-business-admin.sh dev
```

脚本只将三个参数传给客户端进程；适配器要求现有隔离 PostgreSQL Unix socket，并不启用公网对象服务。v0 源码／启动白名单修改后也须按上文原 `launch.py` 流程重启18084／19190，不能只改文件就认定运行进程已加载。

重启就绪后从工作区根执行：

```sh
node tools/business-v0-local/verify-support-v0.mjs
bun tools/business-v0-local/verify-support-v1.ts
```

每次创建新标记账号、工单和图片，不清库、不覆盖旧会话。用户发送、上传prepare/put/finish、用户读回和追问调用真实 ProductService／AssetsService 与当前隔离业务数据库；客服详情、签名、回复和回执请求实际运行的管理HTTP。验证签名篡改、未引用附件、幂等回放／冲突、回执缺失／冲突、租户／操作者／不存在对象隔离、用户读回 answered、仅一次原回复事件、追问重开与清除已读。v0还验证真实受限运营口令路径。

结果与浏览器可定位的 `ticket_id` 分别保存到 `.runtime/business-v0-local/support-v0-verification.json` 和 `support-v1-verification.json`。管理登录继续使用既有 v0 `admin.token` 或 v1 `dev-admin/business-admin-username.txt`／`business-admin-password.txt`，不重置密码、不在文档输出凭据。v1登录由当前5175真实账号认证完成，服务调用使用所得会话。

此验证**不覆盖用户HTTP认证、用户客户端页面、真实OSS和外部网关**。当前19998／19999未配置 gateway identity，不能将业务层用户事务称为用户HTTP闭环；没有伪造gateway或用户登录。旧C++网关与独立Python资源适配器不修改。私有本地存储验证也不能称为云存储验收。

普通验证还发送4000个中文字符，并通过小于300字符的SHA256回执路径及真实业务用户读回验证上限；回复正文不进入URL。需要单独的短历史浏览器样本时执行下列命令（标题为`[本地浏览器验收] 客服会话 v0/v1`，追问后保留open未读、真实图片与短回复历史），不会覆盖长文本验收结果：

```sh
SUPPORT_FIXTURE_BROWSER=1 node tools/business-v0-local/verify-support-v0.mjs
SUPPORT_FIXTURE_BROWSER=1 bun tools/business-v0-local/verify-support-v1.ts
```

对应结果保存在 `.runtime/business-v0-local/support-v0-browser.json` 与 `support-v1-browser.json`。

## 管理客服 WebSocket 通知

2026-11-27 后续追加 `/admin/v1/product/tickets/events/ws`，由 5175 的 v0 精确代理连旧 18084、v1 代理连当前 18187。两版仍分别校验管理身份与 tenant；首帧传管理 token 和可选 `after_seq`，不在 URL 放凭据、不使用用户 SK。WebSocket 仅通知，正文与回复仍走原管理 HTTP；服务端每秒鉴权并读取持久事件，浏览器断线时指数重连并每 30 秒 HTTP 同步。完整恢复、权限与验证边界见[实时客服验收记录](../../docs/ADMIN_SUPPORT_REALTIME_ACCEPTANCE_20261127.md)。

完成该记录所列源码、代理修改并按原入口核对／重启当前服务后，可在工作区根目录运行：

```sh
node tools/business-v0-local/verify-support-ws.mjs
```

该验证经当前 5175 真实代理连接两版管理 WS，并在本地真实业务事务中追加追问，核对通知版本、游标和会话。它会修改隔离本地验收工单，不对生产运行。后端脱敏结果在 `.runtime/business-v0-local/support-realtime-backend-evidence.json`；文件保留的是当次证据，不能将旧结果当作新一轮执行成功。用户 HTTP gateway、真实 OSS 与生产部署仍不在此验证内。

## 2026-11-29 旧用户 SDK 与本地 HTTP 试用

当前没有线上环境，以下仅在 remake 的现有隔离本地 PostgreSQL 与 18084／19190 上运行。先核对父进程 PID、命令、cwd 与端口，再停止属于本套 v0 的进程；启动器拒绝占用端口，不自动接管。v1 与 18188 不在此启动／停止范围。

```sh
SUPPORT_USER_HTTP=1 python3 tools/business-v0-local/launch.py
bun tools/business-v0-local/verify-support-user-http.ts
```

开启后仅放行已列入启动器白名单的用户客服、附件与通知路径／方法及 social WS。脚本原位加载旧 `GatewayApi`／`BusinessWorkspace`，以同源挂载适配访问真实 18084；旧源码保持不变，依赖使用 remake 安装。真实用户 HTTP、管理 HTTP、双 WS、数据库与私有附件参与处理。用户身份由本地进程内 fetch 拦截 `19998/gateway/v1/identity` 提供契约替身，**没有真实 19998 网关监听，也不等于真实用户认证验收**；管理认证仍走原 Python。

脚本创建专用合成 SK、账号、工单与附件，身份 fixture 留在 `.runtime/business-v0-local/support-identity-fixtures.json` 私有文件，运行结束撤销本次 SK 并停用本次受限管理口令。不得复制真实凭据到此 fixture，不把测试身份作为日常登录入口。结果为 `support-user-http-verification.json`，本轮 7 组场景成功；既有 v0／v1 会话回归各 10 组及管理 WS 回归亦通过。WS 最新两版证据是 `support-p0-ws-regression.jsonl`，不是旧 `support-realtime-backend-evidence.json`。具体请求、断线与权限边界见[本轮验收](../../docs/ADMIN_SUPPORT_LOCAL_P0_ACCEPTANCE_20261129.md)。

回退试用配置时，核对并停止该 v0 父进程，取消 `SUPPORT_USER_HTTP=1`，再按原 `python3 tools/business-v0-local/launch.py` 启动；恢复默认管理联调范围。保留 metadata、数据库、附件与回执，不删库重试或换键补发未知操作。v0 数据和目标保持独立，不回落 v1；该本地入口仍依赖旧目录原位源码，不代表独立发行包已完成。无浏览器新验收，无真实 OSS、外部网关或部署验证。
