## 2026-12-07 固定基线入口

当前启动与本目录源码测试统一读取固定 `6b2807d962d1d7534dc5ed73b796aa715ab4e661`（完整 tree `98c16f7b6d32301d028e2289d0919c90bc4b2699`），不再 import 相邻旧工作区 HEAD。下文历史“原位加载”描述仅对应历史验收。

```sh
node --input-type=module -e "import { prepareWorkflowBaseline } from './tools/business-v0-local/prepare-baseline.mjs'; console.log(prepareWorkflowBaseline())"
node tools/business-v0-local/legacy-dependencies.mjs
python3 tools/business-v0-local/launch.py
node tools/business-v0-local/work-orders.mjs
```

第一步只从旧仓 Git 对象导出完整提交到 `.runtime/business-v0-local/baseline/<SHA>`；不建立嵌套 Git，不读取旧 runtime，不复制 node_modules 或凭据。导出记录 commit/tree、archive SHA256 和文件数；工单启动使用另一个由补丁及 SQL 摘要派生的 `-workflow-<digest>` 独立制品，保留此前制品和数据库证据；再把 remake 的 `xyuno-backend/legacy-v0/6b2807d-workflows.patch` 应用到该隔离制品，记录补丁及 SQL SHA256。补丁变化时创建不同摘要路径，不改写或删除已打补丁制品，不对旧仓打补丁。复用制品时逐文件校验 SHA256 与执行权限；SQL checksum 变化不能覆盖同一制品的记录。SQL 在固定旧 schema 初始化完成后执行：先 `Database.migrate()`、旧 product/billing/auth 等自身迁移，再执行 `xyuno-backend/legacy-v0/workflows.sql`，然后启动对外 HTTP。契约测试同样先旧 `ProductService.migrate()` 再执行该 SQL；历史 DROP 列后重迁移也执行同一幂等增量。注册邀请测试另执行真实 `EmailAuth.migrate()`。不把补丁 SQL 嵌入旧基线 schema 或对已运行的旧历史库自动补写。

新基线使用 `baseline-metadata.json` 与 `baseline-work-orders.json` 创建独立随机业务库和工单库；旧 `metadata.json`/`work-orders.json` 及其数据库保留，不将旧 HEAD 数据直接迁移或覆盖。随机本地管理凭据仍由本 harness 创建，不能放入生产凭据。

注册邀请配置已启用固定旧 `EmailAuth`，其自身 `migrate()` 初始化同一隔离业务 schema 的 `registration_invites` / actions 等表；创建、分页、revision、幂等与删除均保留旧事务实现。合成注册应用为 `pa_local_v0_registration`，使用真实本地 root 管理身份；不虚构 dealer 的应用所有权。`email-auth.mjs` 的邮件和平台分配 adapter 明确拒绝外部操作，不伪造投递成功或签发用户身份；注册邀请管理本身不调用二者。用户注册、实际邮件投递与平台身份分配不属于当前通过范围。

```sh
node tools/business-v0-local/verify-email-config.mjs
node tools/business-v0-local/verify-registration-invites.mjs
```

第一条验证纯配置与外发拒绝；第二条在已确认本地 PG 的随机 schema 调用固定旧 `EmailAuth.adminHandle`，验证创建、原请求重放、冲突、状态/revision、删除墓碑及应用权限，最后清理仅本测试 schema。2026-12-07第一条通过；第二条实际执行在 PG startup 返回 `EPERM`，未执行邀请码事务，不计通过；2026-12-09后续执行结果见本节末尾。

固定旧依赖另装在 `.runtime/business-v0-local/dependencies/<package+lock digest>`，保留旧源码和所有应用锁文件；`legacy-dependencies.mjs` 分别复制固定 contracts/API 的 package 与 lock，顺序执行 `npm ci --ignore-scripts --no-audit --no-fund --fetch-retries=0 --fetch-timeout=10000`。源码 resolver 根据导入者映射各自固定锁安装，不再把旧 contracts 的新依赖交给当前 remake API 依赖凑合解析。固定 contracts 要求 `saxes 6.0.0`、`re2js 2.10.0`、`@babel/parser 7.29.9`；缺安装 manifest 时明确报 `legacy_dependencies_unavailable`，不回落新 contracts。

2026-12-07 offline 安装失败 `ENOTCACHED`（re2js 2.10.0）；普通安装在有界重试/超时下失败 `ENOTFOUND registry.npmjs.org`，未扩大网络权限。当前依赖摘要目录为 `9057e84823d6fd7a`，日志在其 `npm-logs/`；因此最新源码真实事务脚本在固定依赖准备阶段受阻，尚不能认定已进入 PG。本节早先 PG `EPERM` 是独立连接探测及修复依赖映射前运行结果。网络恢复后先完成依赖安装，再执行业务契约脚本；不能用历史依赖或测试结果替代。

2026-12-07执行结果：固定完整 tree 的 3722 文件隔离导出成功；真实启动在端口探测时返回 `listen EPERM 127.0.0.1:18084`，隔离 PostgreSQL socket 连接也返回 `EPERM`。因此当前没有真实 HTTP/数据库事务验收通过证据，不将历史验收结果计入本轮。恢复允许运行本地服务的环境后，按上述命令继续；不自动部署。

### 2026-12-09 后续执行结果

当前loopback监听及本地PG `SELECT 1` 均成功。默认npm cache写入返回 `EPERM`，使用工作区独立 `npm_config_cache` 后固定锁依赖安装成功：contracts 12包、API 115包；`.runtime/business-v0-local/dependencies/9057e84823d6fd7a/dependency-manifest.json` 已记录installed。上述2026-12-07失败保留为历史事实，不再代表当前依赖或PG连接状态。

固定完整提交导出成功，本轮补丁制品为 `.runtime/business-v0-local/baseline/6b2807d962d1d7534dc5ed73b796aa715ab4e661-workflow-497af1c241631887`。`verify-email-config.mjs` 通过；`verify-registration-invites.mjs` 首次执行因PG Date与幂等回执ISO字符串的直接比较失败，现仅将测试比较改为HTTP JSON序列化表示，未修改业务API。重跑真实本地PG契约9组检查通过：创建、同键重放、异内容冲突、暂停、revision冲突、删除、墓碑、应用所有权及权威读回；随机测试schema已清理。此验证直接调用固定旧 `EmailAuth.adminHandle`，不包括实际HTTP、浏览器、邮件投递或平台身份分配。

18084/19190仍为旧源码及旧metadata进程，不能计为上述固定制品验收。经lsof的cwd、日志及pid文件确认本套Node PID 68649、Python PID 68661；`kill -TERM 68649` 返回 `operation not permitted`，未停止服务，未完成固定新基线真实HTTP/浏览器验收。第1项仍未完成，不推进第2—13项；未提交、推送或部署。完整本轮记录见[逐项核对报告第1.2节](../../docs/BUSINESS_ADMIN_V0_V1_CODE_CHECKLIST_20261209.md#12-本轮验证记录与未完成项)。

### 2026-12-09 停旧服务后的固定基线重启

前述 `kill` 权限失败为前轮事实；用户手动停止旧服务后阻碍解除。本轮固定基线已启动：Node PID 28292、Python PID 28313，端口仍为18084/19190。新制品为 `.runtime/business-v0-local/baseline/6b2807d962d1d7534dc5ed73b796aa715ab4e661-workflow-b1c67b0ce90c7952`，独立业务库为 `xyuno_v0_readonly_88d3b8a18a91`，未使用旧可变HEAD或旧metadata数据库。

固定 `6b2807d` 启动暴露源码内部导出不一致：历史提交 `58341cfb55d0f37b662b93fd8acf3ec999d6d2d1` 删除 `memoryLayout`、`memoryText`、`shortMemoryEntries`，backend却仍导入，导致 `SyntaxError`。`xyuno-backend/legacy-v0/6b2807d-workflows.patch` 本轮原样恢复 `51f0f63` 的三个导出及parse5 `serialize` 导入，保留固定 `expandMemoryRows`；独立Sol代码审查无阻断，未改旧仓或先前制品。证据为 `.runtime/business-v0-local/server.log`、`baseline-metadata.json` 及新制品的 `baseline-manifest.json`。

18084 `/admin/v1/product/session`、`/admin/v1/product/prices` 和5175 `/business-targets/v0` 代理对应两接口均返回200，初始价格 `items: []`。随后经5175代理在该随机隔离库创建唯一合成model `local_price_http_baa9526f7c97`：`per_success` 的 `unit_price=1250000`、`max_charge=100000000`，revision由0升至1；同key重放结果一致且revision不变，代理GET读回一致；携revision1切free后四个金额字段全0、revision为2，free同key重放一致，代理GET及直接18084旧权威GET一致。7项真实HTTP检查全部通过，每请求10秒超时；合成记录留库，未修改已有记录。证据为 `.runtime/business-v0-local/price-http-verification.json`。未操作前端表单，不计浏览器端到端通过。

浏览器尚未验收：Playwright因macOS `MachPortRendezvousServer bootstrap_check_in Permission denied (1100)` 无法启动；CUA打开Chrome等待约335秒后由主代理中断，未发生页面交互。第1项仍未全通过，未扩展第2—13项，未提交、推送或部署。


### 2026-12-09 入口HTTP与价格浏览器增量

本轮继续第1项，未新增业务代码。完成59次有界真实HTTP请求，证据分别为 `.runtime/business-v0-local/entry-http-reads.json`、`entry-commerce-http-verification.json`、`entry-config-http-verification.json`：

- 入口读取18次：17次返回200；账单入口未提供 `account_id` 时返回400，随后在账号/商品组使用合成账号有效查询返回200。此处验证请求可达，不代表17个旧入口的页面、权限及全部动作均已验收。
- 账号/商品/活动28次请求通过：账号搜索、详情与账单；积分包、会员、装扮三类商品及活动的创建、编辑、上下架、幂等与PG读回；三类缺凭据请求均返回401。合成商品与活动最终均下架。
- 配置13次请求通过：注册邀请生成、暂停、恢复、删除墓碑、幂等及revision冲突409；独立tenant邀请奖励保存、停用与读回；sandbox CDK生成及原请求重放，未执行领取。奖励最终停用，注册邀请保留删除墓碑。

前轮浏览器失败仍保留为历史。本轮CUA不能绑定属于其他会话的原标签，iab也无可用路由；随后通过受支持的原生Chrome界面新建标签访问5175，切换v0并使用本套已有合成管理凭据登录，已看到工作台概览及价格配置记录；未记录凭据，并拒绝Chrome保存密码。

价格表单已实际操作合成model `local_price_http_baa9526f7c97`：free仅显示model、mode、enabled；切per_success后显示单价及上限。按Esc出现「有未保存的修改，关闭后将放弃这些修改。」，点击「继续编辑」后保留per_success；输入1.25/100提交成功，弹窗关闭，重新打开读回1.250000/100.000000。再次切free，金额字段隐藏，提交成功并重新打开确认为free；未修改时按Esc直接关闭，焦点返回编辑按钮。最终只读旧权威GET确认mode为free、revision为4、四个金额字段均为0，证据为 `.runtime/business-v0-local/price-browser-authority-readback.json`。

以上仅覆盖部分浏览器交互；遮罩、关闭按钮、取消、放弃修改、其他入口、窄屏及其余必要状态尚未完整验收，不能据此标记全部关闭路径或第1项通过。第1项仍未完成，不推进第2—13项。未提交、推送或部署；本地服务保留。

### 2026-12-09 页面巡检、工单依赖与客服WS修复

本轮继续第1项。5175四个运行TS模块source map与磁盘一致（`frontend-source-match.json`）；creator/report页面暴露18188未启动的502，启动父50870/Bun 50896后，creator/report/publication/workflows代理均200（`workflow-page-dependencies.json`）。工单库为独立 `xyuno_v0_orders_92e5a11712ac`，仍连接固定旧18084/19190。

已实际浏览商品/活动合成记录、账号详情/搜索空态/重置、邀请墓碑及生成表单打开取消、邀请规则、CDK结果空态、有效账号账单、参与/收益/提现与creator/report空队列、作品审核及published入口，并在六类看板实际点击查询；未计统计对账或非空审核/财务动作通过。商品Dialog已验证改动后取消/关闭按钮提示、放弃并重开恢复及改回初值不提示；遮罩操作失败不计通过，390 CSS px下首测documentWidth 564未复现，复查为397且页头退出按钮超界，不能记作Dialog已确认缺陷；页头修复后最终打开商品新建Dialog，innerWidth/documentWidth均为390，已消除本次397页头溢出。

客服真实WS触发Node缺少 `upgradeSupport` 崩溃后，启动器与固定旧补丁接入共享 `support-socket.ts` 及旧鉴权/租户/持久事件，用户创建、追问、状态变更同事务追加事件。独立静态review及6组真实WS检查通过，浏览器显示「实时消息已连接」及合成closed工单，证据 `support-ws-fixed-baseline-verification.json`。当前Node 66931/Python 67308运行制品 `6b2807d962d1d7534dc5ed73b796aa715ab4e661-workflow-a17614bd6c68319d`，业务库不变；最后追加的 `support.close()` → `server.close()` 顺序因SIGTERM返回 `EPERM` 尚未加载，不能称最终全部源码重启通过。

看板补充接口成功率、采样时间、运行任务数三项中文标签，未改统计公式；定向4测试及typecheck通过。页头退出按钮小屏缩为「切换版本」，sm以上及aria-label保留完整原文，动作不变，未修改Dialog/select/全局overflow；最终浏览器已确认390px宽度，三项标签文案未重新做UI确认。随后填名称时页面自动回到空登录页，原因未确认，遮罩仍未验收。最终23项合跑有2个旧交互超时，随后该2项单worker复核通过，不把首次合跑记全通过。

v0到共享页导航按已提交match.pathname分支，修复CDK跳转竞态；19项定向测试及typecheck通过，浏览器CDK→账号/审核成功。全角色、非空动作、完整关闭路径及异常等仍待，第1项未完成，未推进第2—13项，未提交、推送或部署。详细边界见[逐项核对报告第1.2节](../../docs/BUSINESS_ADMIN_V0_V1_CODE_CHECKLIST_20261209.md#12-本轮验证记录与未完成项)。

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

### TODO 03 作品直审入口收口

作品决定只从工单提交；浏览器 Vite 和发行 Nginx 不再放行 `POST /business-targets/v0/product/reviews/:id/decision`。`start.mjs` 的回环旧上游仍保留 `POST /admin/v1/product/reviews/:id/decision` 和 `GET /admin/v1/product/reviews/:id/receipt`，供工单服务按原身份、轮次及幂等键执行和核对，不能一并删除。Docker `legacy-api` 不发布宿主端口，只接内部 app 网络。

Vite 配置变化需确认运行实例完成自动重启并实测拒绝；没有重载时只刷新对应前端代理实例，不重启 18084／19190／18188。Nginx 配置打包在 web 镜像内，宿主文件修改不会自动加载；发行环境应构建新的 web 镜像并仅替换 web 服务。单纯 `nginx -s reload` 不会把宿主配置装入已有镜像。本轮不执行构建、替换或主服务重启。

`verify-auth.mjs` 现在要求自租户及外租户直审均为 403，并读库确认该测试作品仍 pending；这是入口阻断回归，工单执行与回执闭环仍需单独验证。
