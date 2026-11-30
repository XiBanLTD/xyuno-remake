# v0 复用 remake 功能与本地启动

日期：2026-11-30。用户明确要求：v0 采用 remake / v1 的页面与功能，在 API、协议和数据访问层兼容旧 xyuno；v1 有的业务能力，v0 也应逐项补齐。另维护一套简化旧 UI 不是最终方向。**功能齐平是目标，下面按实际实现与证据区分进度，不能将本轮共享页面改造称为全量齐平。**

## 实施边界

- 共享页面、交互、表格、Dialog、会话与可复用业务引擎；版本差异集中在 v0 的 API / DTO / 数据适配层。
- 旧账号、作品、会话、商品、活动和账务等原业务数据继续由旧 xyuno 权威服务负责。写操作保留其权限、租户、行锁、revision、幂等与未知结果处理。
- remake 新增的流程配置、工单与执行记录放入独立 v0 扩展库，复用引擎但绑定旧目标；不借复用引擎把 v0 请求送入 v1，也不读写 v1 库来填补功能。
- 旧端缺 API 或字段时，列出适配 / 扩展任务并明确当前限制。不能返回假空列表或假成功，不搬一份空数据替代旧权威数据，也不将历史“该版本不支持”当作永久结论。

[11 月 27 日版本切换设计](API_VERSION_SWITCH_DESIGN.md)及[旧功能盘点](ADMIN_V0_REMAINING_INTEGRATION_20261127.md)记录了当时的有限适配策略，保留历史验证事实；今后的页面与功能演进以本页方向为准。旧业务执行语义仍需逐项适配，同一组件不代表 v1 的所有字段、筛选与写接口都能直接用于旧目标。

## 一条命令启动当前 v0

在实际工作区执行：

```sh
cd /Users/markqin/xb-project/xyuno-remake
./start-v0.sh
```

入口为 `http://v0.localhost:22800`。这是**已初始化本地环境**的启动器，复用现有数据库、镜像和私有凭据，不是全新机器的零配置安装。已有旧 18084 / 19190 时检查真实就绪与认证；未启动时调用本地旧服务启动器。缺少已初始化 PostgreSQL 容器或原 secrets 会明确失败，不用空库代替原数据。

依赖 Docker、Node；自动启动旧服务还需要 Python 3、已安装依赖、相邻旧仓 `../xyuno` 以及 `.runtime/dev-admin/environment.json` 所指的本地 PostgreSQL。首次准备见 [Docker 初始化记录](DOCKER_V0_V1_LOCAL_ACCEPTANCE_20261129.md)：该历史流程包含双版本初始化，`start-v0.sh` 不会自动执行；已有数据 / secrets 时不能当作重置步骤重跑。

| 命令 | 行为 |
| --- | --- |
| `./start-v0.sh` | 复用现有镜像与隔离数据，启动并检查 v0 链路 |
| `./start-v0.sh --status` | 只读检查，不启动或迁移 |
| `./start-v0.sh --build-web` | 重建 v0 Web 并更新本地镜像锁；前端源码变更后用此命令让 Docker 页面读取新产物 |
| `./start-v0.sh --build` | 重建 v0 orders、Web、relay；不构建 v1 |
| `./start-v0.sh --external-legacy` | 只连接已运行的旧 18084 / 19190，不自动启动旧服务 |

`SUPPORT_USER_HTTP=1` 是底层旧本地验证服务的显式开关，不是常规管理启动的必需项；自动启动时未传该变量则不启用测试用户 HTTP。已运行旧服务会复用其现有模式，不因再次执行启动脚本自动改变。该用户模式仍有 identity 契约替身限制，不能当作真实用户认证。

脚本只显示凭据文件位置，不打印 Token。重复启动复用既有服务，不启动 / 停止 v1，不删库或重建 secrets；失败时保留已启动的服务与日志，便于查明具体步骤。停止 v0 Docker 应用后可再次运行启动命令恢复：

```sh
docker compose -f deploy/versions/compose.v0.yaml stop
./start-v0.sh
```

上述停止命令不停止外部旧 18084 / 19190；旧服务生命周期另见 [本地旧服务说明](../tools/business-v0-local/README.md)。脚本没有 `--stop` / `--restart` 参数。

查看日志：

```sh
docker compose -f deploy/versions/compose.v0.yaml logs --tail 100
```

旧服务日志为 `.runtime/business-v0-local/server.log`。不要将私有凭据文件复制进文档、Git 或公开日志。

## 功能矩阵

共享页面入口使用 `OperationsPage`，v0 数据映射集中在 `src/live/v0/shared-operations.ts`。下表“已适配”指实现路径，不自动包含全部浏览器场景通过；最终实际验证单列于后文。

| 模块 | 本轮页面复用 | v0 API / 数据适配 | 当前功能边界 |
| --- | --- | --- | --- |
| 客服会话 tickets | 共享运营页面、Dialog 与 `TicketConversation` | 旧会话权威数据；既有回复、附件授权、receipt、WS | 继续保持权限与未知结果保护；不是用户端真实认证补齐 |
| 作品审核 reviews | 共享运营页面与 `WorkPreview` | 旧列表 / 详情；既有旧审核决定保留 `LegacyWriteActions` | 不把 v1 新工单链接直接发往旧接口 |
| 已发布 publications | 共享运营页面 | 旧列表 / 详情与 takedown，保留 revision / reason | 其他缺失能力仍需契约适配 |
| 商品 catalog | 共享运营页面 | 旧数据读取与 enabled 上下架写入 | 本轮未复用 v1 金额编辑 |
| 活动 activities | 共享运营页面 | 旧数据读取与 enabled 启停写入 | 本轮未复用 v1 金额编辑 |
| 参与审核 participations | 共享运营页面 | 旧 pending 决策接口 | 保留旧状态流转与权限 |
| 收益 earnings | 共享运营页面 | 旧收益读取与 settle | 显示 / 传输保留旧金额单位；财务验证只用本地合成数据 |
| 提现 withdrawals | 共享运营页面 | 旧提现读取与 decision | 保留旧状态与金额契约；不冒称真实资金链验收 |
| 创作者 `/creators` | `LegacyCreatorOrders` 适配共享 `WorkOrdersPage`，固定 creator 来源 | 独立 `xyuno_v0_orders`，执行回到旧创作者权威数据 | 延续既有闭环，本轮不是重新完整验收 |
| 举报 `/reports` | `LegacyReportOrders` 适配共享 `WorkOrdersPage`，固定 report 来源 | 独立 v0 工单，执行回到旧举报数据 | 旧处置仍为 none / hide / suspend |
| 工单 `/work-orders` | `LegacyWorkOrders` 复用 `WorkOrdersPage` | 仅允许 creator / report 来源 | 不共用 v1 Business 库 |
| 流程 `/workflows` | `LegacyCreatorWorkflows` 复用 `WorkflowPage` | v0 独立配置，仅 creator / report 来源 | 不推定其他 v1 来源已适配 |

旧接口没有正文大小 / 统计能力的审核、发布页面，本轮不再显示误导性的「待统计」或正文大小区域；这是缺少后端契约的当前呈现，统计补齐仍列入后续任务。

共享列表保留旧接口真正支持的单值 `status`、`q`、`limit`、`cursor`；排序、facet 与 v1 新工单链接在缺少旧契约时不能静默透传。游标仍是游标，不将页面外观复用解释为后端已支持任意页跳转。列设置与分页组件共用，列表数据仍来自旧权威目标。

## 29 个管理功能入口的差距口径

与用户新增的 [旧 xyuno → remake v1 全产品差异](XYUNO_V1_FUNCTION_GAPS_20261130.md)分开，本表只比较当前 Business Admin 的 v0 / v1 管理目标。分母是 27 个菜单入口，加 `system-info`、`messages` 两个非菜单入口，共 29 个规范功能入口。`/` 与 `overview` 合并，`prices` / `model-usage` / `business-capabilities` 别名不重复，`sign-out` 认证动作另计。菜单是否可见还受身份权限控制。

本轮继续实现后的页面分类如下。**“共享”表示页面 / 引擎复用，不能解释为所有子能力已齐平，也不据此计算功能完成百分比。**

| 分类 | 入口 | 数量 | 子能力边界 |
| --- | --- | --- | --- |
| 共享运营页面 | tickets、reviews、publications、catalog、activities、participations、earnings、withdrawals | 8 | 旧 DTO / 权限 / 游标与有限写动作仍按上表适配；未接的 v1 筛选 / 统计不可凭页面复用推定存在 |
| 共享工单 / 流程 | creators、reports、work-orders、workflows | 4 | 仅 creator / report 来源，独立 v0 扩展库 |
| 本轮继续共享 | accounts、workload、messages | 3 | 账号仅旧客户能力；工作量限 v0 两来源；消息为管理工单工作台消息，详见下文 |
| 保留旧适配页，待共享 | overview、dashboard、system-models、billing、invite-policy、registration-invites | 6 | 需补 DTO / 多 API / 装配，不代表永久停留旧 UI |
| 当前占位 | cdk | 1 | 旧生成 API 存在，仍待接共享操作；v1 也只有生成 / 下载，不造历史记录 |
| v0 未接入口 | data-statistics、service-connections、prompts、prompt-exports、prompt-sends、data-access、system-info | 7 | 逐项补旧 API 桥接或独立 v0 扩展引擎，不能调用 v1 数据顶替 |

其中 `system-info` 已有旧 `overview.capabilities` 数据来源，当前缺的是共享页面接入，不是缺 API，列为下一批 P1 优先项。

合计 15 个入口复用共享组件、6 个旧适配页、1 个占位、7 个未接，共 29 个。上一批对应 12 / 7 / 1 / 9；变化来自本轮 accounts、workload、messages 三个实际入口，不是重新定义分母。

业务子能力另计。例如工单引擎定义 6 类来源，v0 当前接入 creator / report 两类；publication、generation、support、credit_grant 四类未接。普通客服会话回复可用，不等于 support 工单来源已适配；不能把来源数等同页面数。

### 下一批优先级与完成判据

| 优先级 | 具体范围 | 完成判据 |
| --- | --- | --- |
| P0：直接支撑客服试用 | 针对已共享账号、会话、个人消息 / 工作量补齐真实受限角色浏览器矩阵、跨租户与未知结果回归；核对客服实际所需的账号详情字段、查询与工单关联缺口，补 v0 契约 | 当前 v0 入口可按实际角色完成查账号 → 查看会话 / 附件 → 回复 → 回执 / 任务定位；错误与权限不退回简化页，不伪造缺字段。新增权限和写操作均有本地真实接口 / 浏览器证据 |
| P1：旧 API 已有能力的共享接入 | 优先共享 system-info（已有 overview.capabilities 可读，属于低成本页面接入）；随后 overview / dashboard、system-models、billing、invite-policy、registration-invites、CDK；现有 catalog / activities 创建编辑等子能力逐项核对旧契约后接入 | 共享页面下用旧真实 API 读写并核对单位、游标、权限、revision / 幂等；缺运行依赖准确显示配置问题，不能把旧已有 API 写成不存在。统计与多 API DTO 分步补齐 |
| P2：新增扩展与完整 Client 依赖 | 提示词 / 导出 / 分发、数据接入 / 统计、服务连接、其余四类工单来源；另行处理用户端、网关资源及权威计费链 | 按数据归属选择旧 API 桥接或独立 v0 扩展库复用引擎，明确旧执行适配、回执和恢复。普通用户端暂停与真实上游依赖单列，不把本次管理路由齐平当作全产品齐平 |

该优先级是继续实施顺序，不把本页未验证项预记为完成。若某项 P2 能力成为客服明确必需，应按具体业务路径提前实施，而非以分类拒绝目标。

### 本轮账号继续适配

`accounts` 复用同一 `AccountsPage` / `OperationsPage` / `CustomerAccountDetails`，数据继续来自旧账号权威服务。已接旧 `q` / `status` / `missing` / `cursor` 查询及 total / online，历史日趋势、更早记录与操作史、一次补录、带 expected_status 的启停；CSV 使用旧真实列，批量停用使用旧事务与共享表单。

CSV 与 batch-suspend 是旧端已有 API，本轮补齐前端 / 代理 / 本地运行白名单，不再写为“旧 API 缺失”。未接的账号子能力仍包括管理员 tab 与认证生命周期、创建 / 删除、完整资料编辑 / 内测资格、SK / 积分、存储与数据用量，以及来源 / beta 多筛选、排序和编号页。管理员与用户凭据不得混用，旧游标不冒充任意页码。

### 本轮工作量与消息继续适配

`workload` 复用原 `WorkloadPage` 与 `PersonDrawer`，统计读取 `xyuno_v0_orders` 并使用原 WorkflowService 权限、租户与日期规则，只包含 creator / report。人员目录通过旧管理 authority 的 `reviewers/directory`，保留停用人员的历史姓名，不读取 v1 admin-users。v0 人员工作量仅 superadmin / dealer 可访问；非法 v1 来源 URL 仍带原 source 请求，由后端明确拒绝，不静默改成全量数据。

`messages` 复用原 `MessageCenter`、`WorkbenchProvider` 与铃铛，面向当前管理员自己的工单工作台消息；admin 可访问个人消息。消息 / 已读状态沿用当前会话语义，刷新会重置，不是全产品普通用户通知、持久消息系统或客服用户通知迁移。overview 工作台仍为旧适配页，本轮没有把它算入共享完成。

## 尚需补齐的能力

下列是齐平目标的后续工作，不以“旧版不支持”结束。实施前逐项核对现有旧 API 与原始数据，决定桥接或 v0 扩展存储，避免新造第二份旧权威数据。

| 能力 | 数据权威与建议适配位置 | 本轮状态 |
| --- | --- | --- |
| 账号剩余子能力 | 旧账号 / 身份继续旧库；管理身份生命周期与新增配置按独立契约适配，不冒用 v1 用户 | 客户页及旧读取 / 补录 / 启停 / CSV / 批量停用已接，其余见上方账号边界 |
| overview / dashboard 统计 | 以旧业务统计为来源补聚合与筛选桥接；remake 新流程指标只取 v0 扩展库 | 尚未改为完整共享统计页面 |
| billing / 计费 | 旧账务、余额、流水保持旧权威与单位；补多游标 / 金额 DTO，不向 v1 账务命令回落 | 尚未齐平 |
| invite-policy / registration-invites | 规则与邀请记录先核对旧控制面、注册 APP、EmailAuth 依赖；补写 API 桥接。新增独立记录能力需明确 v0 数据归属 | 尚未齐平，依赖缺口不能显示假成功 |
| 提示词等 remake 扩展能力 | 若属旧业务执行配置，通过旧读取 / 执行适配；若为新增编辑、版本、审批配置，可复用引擎并置于独立 v0 扩展库 | 待逐项核对接口 / 数据及能力矩阵 |
| system-models / 系统接入 | 桥接真实旧控制面与资源 API；remake 新配置如另存 v0，需明确执行目标与生效链 | 尚未纳入本轮共享改造 |
| CDK | 保留旧生成 / 下载与真实记录来源；缺历史 API 时补契约，不构造不存在的历史列表 | 尚未齐平 |

## 实际验证与交付状态

### 上一批八页验证

| 检查 | 实际结果 |
| --- | --- |
| 启动器 | 连续两次启动成功，第二次复用既有 v0 容器；`--status` 通过；缺 PG / 旧依赖明确失败。受控停止核实过的旧父进程后，自动启动路径也通过 |
| 该批页面产物 | v0 已重建 / 重载，该批静态入口为 `/assets/index-0ZC42qhk.js`；v1 Web 也已重建 / 重载。不是只修改源码未更新容器 |
| 单元与适配验证 | 定向 31 项、代理 7 项、广泛 UI 59 项通过；前端类型检查通过。sidebar 断言修正为实际 button / aria，不为测试另改产品组件 |
| 旧业务真实事务 | 19 项通过；随机隔离 product / billing schema 的本地合成数据，用后清理 schema。覆盖六类写、金额保持、原键重放、跨租户 / 非运营拒绝、revision 冲突 |
| 该批真实浏览器 | 13 项通过：8 个 v0 共享页面加载无 API / JS 错误；v0 商品上下架和审核驳回真实写入并读 DB；两版客服 Dialog 草稿关闭保护、实际回复及读回；v1 发布页面回归 |
| 共享 Dialog 后的恢复验证 | v0 四组场景通过：真实提交后超过 30 秒丢响应，GET receipt 核实不重发；同键两次 200 且 DB 1 条；WS 97 → 98 补消息 / 草稿保留；未到达 receipt false 继续锁定。发生于最终隐藏大小字段之前的构建，显示调整后未重复跑；本轮未重跑 v1 整套恢复矩阵 |

上一批八页共享完成时的 Web 镜像 ID（后续账号 / 工作量 / 消息继续适配的新构建另记于下文）：

- v0：`sha256:edf42200c939017d48b833d0976bead76681ea29f62e06167f3a6a6aeef09cf9`。
- v1：`sha256:a787330c5e4ce815ac392b1b8d50f9932d8eb6fadbe4f3c9e591d9247cdabd3e`。

上一批 `.runtime/docker-versions/release-manifest.json` 已重录共享源文件哈希；该文件会随后续构建更新，历史镜像 ID 以本页各批记录为准，11 月 29 日镜像表也保留为当时记录。启动器自身只处理 v0，本轮为共享代码回归另由明确命令重建 / 启动 v1 Web，不据此声称脚本会管理 v1。

证据：

- `.runtime/docker-versions/v0-launcher-verification.json`：新共享产物加载及六个新写入口未认证 401。401 仅证明代理放行到真实后端认证，不能替代业务写成功证据。
- `.runtime/business-v0-local/shared-operations-contract-verification.json`：19 项旧业务真实事务。
- `.runtime/docker-versions/shared-operations/browser-results.json`：最终 13 项真实浏览器检查，无 HTTP 响应 mock。
- `.runtime/docker-versions/shared-operations/`：`v0-tickets.png`、`v0-reviews.png`、`v0-publications.png`、`v0-catalog-write.png`、`v0-review-preview.png`、`v0-review-write.png`、`v0-ticket-dialog-reply.png`、`v1-ticket-dialog-reply.png`、`v1-publications.png`。
- `.runtime/docker-versions/recovery-shared-20261130/summary-v0.json` 与四张截图：新共享 Dialog 的 v0 恢复验证，不覆盖 11 月 29 日历史证据。

财务验收范围须单列：成熟收益使用实际隔离旧 billing ledger，原 key 重放不重复入账；观察期收益及已退款订单拒绝结算；沙箱提现批准只完成状态、不触发真实转账，拒绝通过旧账务退回一次。以上都是本地合成验收，不是生产资金动作或外部支付验收。浏览器真实写覆盖商品 enabled 与审核驳回，不将 19 项后端检查扩写为六类写都逐一点击过浏览器。

### 继续实施：账号、工作量与消息

本轮在上述八页改造之后继续实施三个入口，不覆盖前批记录。账号 14 项真实隔离事务通过，含服务端真实搜索 / CSV 过滤、一次补录、expected_status 冲突、单次 / 批量停用原键重放、改正文同 key 冲突、批量超过 200 项拒绝、跨租户 / 非运营拒绝，以及 93 天日活按 90 + 3 的 `before` 游标分页。随机 product / billing schema 已清理。

账号真实 Chromium 7 项通过：共享列表、补录及脏表单 Esc 继续 / 放弃 / 重开、实际停用提交后丢响应的未知状态保护、原 key 重放后 DB 仅一条审计、启用、选中账号批量停用、真实旧列 CSV 下载；v1 保留客户 / 管理员 tab 与创建入口回归。这里账号核实沿用其原 key 重放契约，不将客服的只读 receipt 机制套到账号。后续仅将 `online_ms` 缺失展示限定为 v0，保留 v1 原行为，定向 14 项及类型检查通过。

上述字段限定调整后，两版只读列表 / 详情 smoke 已完成，无 JS 异常和业务写请求；但 v1 详情自动读取 `/accounts/.../sk` 返回 503，单列为当前发行控制面依赖未装配，不记成账号所有 HTTP 都成功。该只读 smoke 在后续人员统计修复重建之前执行，资产版本以对应结果文件为准。

人员工作量正向验收发现并修复一个实际共享问题：详情只返回 daily、未返回聚合字段时，原转换把 headline 记为 0，造成列表 handled=1、详情 headline=0。现缺失 `handled` / `decided` / `active_seconds` 时从 daily 聚合，接口显式返回 0 时保留 0；13 项工作量定向测试通过。修复同时影响两版共享组件，不以页面空态验证代替数字一致性验证。

最终运行与正向数字验收已完成：

| 检查 | 本轮继续实施结果 |
| --- | --- |
| v0 工作量 / 消息真实 API | 16 项检查；合成人员 1、处理量 1、消息 1、详情 200；四类未接来源 403，dealer 跨租户 403，越界对象 404 |
| 最终 v0 浏览器 | 4 项通过；只显示 creator / report 两来源，详情 headline=1 与 daily=1 一致，铃铛进入真实工单消息，无 v1 目录请求 / JS 错误 |
| 最终 v1 浏览器 | 4 项通过；保留六来源，详情 headline=1 与 daily=1 一致，原消息中心正常，无旧目标请求 / JS 错误 |
| 单元 / 代理 / 类型 | 账号相关 14 项；工作量 13 项；代理 7 项；前后端类型检查通过。不同批次有重合，不累加成全套唯一测试数 |
| 合成数据清理 | 两版各自 `syntheticRowsRemaining=0`；无旧业务写、无新建 / 恢复身份 |

工作量正向数据分别写入独立 `v0_orders` 与 `v1_business` 的可清理合成流程 / 案卷，经正常 API 发布与 check；没有执行 decide 或写入旧业务 / Client。不能声称本轮 v1 数据库完全没有写入，应说明未迁移、重置或改动原业务数据。当前可用 reviewer 身份实际为 dealer，既有 restricted 身份已 401；没有为验证恢复其权限，故未覆盖有效 admin 角色的人员工作量 403 动态分支。

最终当前运行镜像（已重载并更新 release manifest）：

- v0 Web：`sha256:ea2ffe7ffeca80c8143994329ef3eea8da5ca1022a1fe622407cb4e10e38a718`，资产 `/assets/index-C-12TUsS.js`。
- v0 orders：`sha256:09434c92d2d31ab546df966d90eadc1342139e1d0012938fb934d73667013321`。
- v1 Web：`sha256:13d7da5fb066e7ee60e90718b913fb654acc480e5ed97e048e792384484e4f77`，资产 `/assets/index-BPeEq_Fw.js`。

本轮 `./start-v0.sh --build` 完成 v0 重建及全链路检查，旧进程经归属核对后重启以加载 CSV / batch 路由；v1 仅重建 / 重载共享 Web，未迁移或重置其后端库。最终浏览器证据直接匹配上述静态资产。

证据目录与文件：

- `.runtime/business-v0-local/shared-accounts-contract-verification.json`：14 项真实旧账号事务。
- `.runtime/docker-versions/shared-accounts/browser-results.json`：7 项账号浏览器结果；`v0-accounts.png` / `v1-accounts.png`。
- `.runtime/docker-versions/shared-accounts/final-readonly-smoke.json`：字段限定调整后的只读详情 smoke，含 v1 SK 503 的依赖边界；不是最终人员统计修复后的全套复跑。
- `.runtime/docker-versions/shared-workload/`：`api-results.json`、`browser-results.json` / `browser-results-v1.json`、`positive-fixture.json` / `positive-fixture-v1.json`、`fixture-cleanup.json` / `fixture-cleanup-v1.json`；截图为两版 `workload-person.png` / `messages.png`，均有版本前缀。

本轮仅本地实施，不部署、不 commit / push。真实用户认证、外部 gateway / 云资源与完整两版功能齐平不能由本轮页面复用或构建成功推定完成。
