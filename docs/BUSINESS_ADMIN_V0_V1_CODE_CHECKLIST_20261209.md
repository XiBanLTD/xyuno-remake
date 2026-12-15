# Business Admin v0 / v1 逐项代码核对报告

核对日期：2026-12-09。本文是 [现有接入 TODO](BUSINESS_ADMIN_REPLACEMENT_PLAN_20261207.md) 的证据报告，不另建执行计划；[流程导航](BUSINESS_ADMIN_WORKFLOW_GUIDE.md) 保持原职责。

本次读取实际前端路由、页面、适配、后端业务/数据层、固定旧 Git 对象及测试/发行脚本。核对对象为 `base-1130` **当前工作区，包含未提交改动**；HEAD 为 `263b333ce58e6470cb823b82d04926b30ba68c1f`，不能把本文结论仅归于该提交。旧业务对照固定完整提交 `6b2807d962d1d7534dc5ed73b796aa715ab4e661`，tree `98c16f7b6d32301d028e2289d0919c90bc4b2699`，提交时间 `2026-12-06T21:56:01+08:00`，不使用旧工作区可变 HEAD 代替。

初次核对为静态代码审查；2026-12-09后续开始第1项实施，新增入口枚举与定向测试结果见第1节。未将组件测试当作浏览器联调或真实数据库测试。代码包含、运行通过及业务数据准确是三个不同结论。2026-12-07 的测试/环境失败保留为历史，不推定 2026-12-09 仍失败。未提交、推送、部署，未修改旧仓库或 v1 审查清单。

交付仍统一使用新 v0 管理页面与功能，缺失在新 v0 补齐；不回跳旧管理页面作为完成。旧普通用户页面继续沿用，只做跨端兼容联调。模型/供应商配置改造暂缓，业务价格必须接入；已有图表统计只补不删。表内 v1 对应仅用于比较，不扩大本轮迁移范围。

## 逐项总表

“有”仅表示找到相应实现；“部分”表示覆盖或机制有边界，不能记整项完成。代码证据和动态待验项见同编号详情。

| # | 要过事项 | 核对内容 | 当前状态 | v1 是否对应 | v0 是否包含 |
| --- | --- | --- | --- | --- | --- |
| 1 | 新 v0 页面功能覆盖 | 页面、按钮、表单、权限、真实 API、状态异常逐项可达 | 旧17入口及外部导航已枚举；价格、导航竞态及本地客服WS缺口已修，部分真实HTTP/浏览器验证通过；全角色、非空动作及完整状态/关闭路径待验，尚未完成 | 有独立且更广的页面集合 | 有 legacy 模块及共享页面；以固定旧管理功能为覆盖基线 |
| 2 | 认证与权限 | 真实管理身份、租户、受限角色、撤权与凭据边界 | 旧 Token 登录与服务端权限已在；动态待验 | 有密码/Token及可配置SMS登录和会话实现；运行全链待验 | 有；不能称 v0 已具备 v1 密码/SMS登录 |
| 3 | 三类审核闭环 | publication / creator / report 归档、轮次、决定、旧执行、回执 | 代码已接通，依赖固定旧基线补丁；真实 E2E 待验 | 有共享工单服务及独立案卷接收链 | 有三类适配，不是未打补丁旧服务天然能力 |
| 4 | 异常与并发 | revision、请求锁、幂等、原身份/来源/key、unknown恢复 | 核心保护及手动核实已有；自动扫描恢复待补/验 | 有共享保护与核实机制 | 有，不能把全部恢复写为待开发 |
| 5 | 账号与业务运营 | 账号、商品、活动、客服、财务、价格、邀请、CDK等逐动作 | 部分，业务子项详见下表 | 有对应运营域，动作/筛选并不完全相同 | 多数旧动作已有；CDK生成与列表边界、具体子项另核 |
| 6 | 图表与统计 | 视图、字段、单位、时间窗、排序、详情、真实数据口径 | 主要视图已有；发现口径及交互差异，不能称准确无误 | 有对应看板，部分范围与单位处理不同 | 有旧 dashboard 适配及主要视图 |
| 7 | 后台自动取单 | 无管理员访问也能同步三类申请、归档/分派 | v0独立后台同步缺失 | 有 Client 案卷投递后台机制，不等于 v0 同步 | 仅请求前/写后及显式同步，非无人访问定时同步 |
| 8 | 通知与审核刷新 | 客服实时、工作台消息、跨审核员队列/已开详情分别核对 | 客服实时已有；审核与工作台主动刷新待补 | 客服共享WS已有；审核/工作台同类缺口 | 部分，不能写所有通知刷新均待开发 |
| 9 | 统计 10 秒刷新 | 实时入口自动刷新、筛选/卸载不串请求 | v0未实现10秒轮询 | 有可配置轮询，非固定10秒 | 有实时视图和手动刷新，无10秒自动刷新 |
| 10 | 已读与消息历史 | 持久已读、跨会话、服务端超过8条历史分页 | 当前页操作已有；持久化和完整历史缺失 | 共用同一工作台消息机制 | 内存已读、当前返回集本地分页；非完整历史 |
| 11 | 旧用户兼容 | creator、财务、已开内容与各类WS半开场景 | 基础能力存在，具体跨端兼容未验 | 有对应用户业务；会话快照/WS类型须区分 | 沿用旧页面与旧权威；不是新用户端交付 |
| 12 | 测试与环境 | 固定基线/增量、实际发行路径、HTTP/PG、同版本证据 | 隔离/验证脚本已有；本次未执行环境验收 | 有独立制品及真实服务测试代码 | 有固定基线准备与relay装配；非完整自含旧权威制品 |
| 13 | 上线与回退 | 冻结旧写、存量追平、unknown清单、切换/回退及核验 | 部分工具已有；统一生产演练未证实 | 有五域归档、增量投递及pending检查 | 有固定基线/补丁及回执验证脚本；不能套用v1归档即称完成 |

## 证据路径说明

下文行号为本次当前工作区读取得到；后续编辑可能移动行号。为缩短重复路径，采用以下前缀，均可从链接进入目录定位文件：

- **F**：[xyuno-business-admin/src](../xyuno-business-admin/src/)。
- **B**：[xyuno-backend/services/xinyuzhou-api/src](../xyuno-backend/services/xinyuzhou-api/src/)。
- **R**：当前仓库根目录；写完整相对路径。
- **OLD**：旧仓库固定提交 `6b2807d962d1d7534dc5ed73b796aa715ab4e661` 的 Git 对象。除显式写出的 `webapp2/src/` 页面路径外，证据路径均为该提交内 `services/xinyuzhou-api/backend/` 下文件，不指向新工作区同名文件，也不读取旧 HEAD 作结论。

## 1. 新 v0 页面与功能覆盖

**实际路径及比较。** `F/app/router.tsx:98` 的根页面包裹 `LegacyReadonlyApp`；`F/live/compat/v0/legacy-readonly.tsx:34–60` 根据目标与模块选择共享新页面或 v0 适配页面。`F/live/compat/v0/legacy-product.ts:3–22` 定义 v0 模块与访问规则；`F/live/compat/v0/shared-operations.ts:5–8` 只允许指定领域走共享页。名称含 `legacy` 不等于跳回旧管理 UI，这些仍是新管理端中的适配实现。

`F/live/shared/operations/controller.ts:29,97,120–122,169` 分流旧列表、详情和账号动作；`F/live/infra/api.ts:46–57` 校验旧路由白名单并请求目标 `productBase`。v1 使用其他页面及独立后端路径；路由文件里有 `data-statistics`、security 等页面不代表 v0 可达。

**原内容修正。** 覆盖验收以固定旧webapp2管理功能为基线，v1增量页面不作为本次合格必要条件。“统一使用新 v0”是确定交付方向，不是全部功能已覆盖的证明。不得以 `router.tsx` 中存在页面或共享组件认定 v0 已包含；必须经过 v0 模块权限及真实请求分支。缺失仍在新 v0 补齐。

**动态待验。** 用实际角色逐入口导航、直接 URL、刷新，覆盖按钮/表单与真实 API；检查加载、空态、错误、冲突、未知结果、窄屏与键盘交互。未逐页面运行，不能标全量通过。

### 1.1 本轮旧入口映射（2026-12-09，第1项实施）

固定旧 `webapp2/src/views/ProductAdmin.vue:131–149` 定义以下17个tab；旧外部管理导航另列。当前v0的24个模块不能直接称为旧24项能力：`publications`拆自旧reviews的published/withdrawn，工单/流程/工作量/消息/分类标签等是新组织或增量。下表“已有”指找到可达实现，仍须按实际角色和后端验证。

| 旧tab | 当前新v0入口/组件 | 本轮核对边界 |
| --- | --- | --- |
| overview | `/overview` → LegacyReadonlyPage | 概览请求及展示已有；真实数据准确性留第6项 |
| dashboard | `/dashboard` → LegacyDashboard | 主要视图/筛选已有；10秒刷新与统计口径留第9/6项 |
| reviews | `/reviews`；published/withdrawn映射`/publications` | 原四状态入口已有；待审/驳回及已发布/下架分支分别核验，未新增重复页面 |
| creators | `/creators` → LegacyCreatorOrders | 接三类统一工单，事务/E2E留第3/4项 |
| reports | `/reports` → LegacyReportOrders | 接三类统一工单，事务/E2E留第3/4项 |
| tickets | `/tickets` → 共享运营/客服会话 | 普通回复与实时机制已有，审核动作另核，不缩减普通客服范围 |
| catalog | `/catalog` → OperationsPage | 商品新增/编辑/上下架入口已有 |
| activities | `/activities` → OperationsPage | 活动新增/编辑/上下架入口已有 |
| participations | `/participations` → OperationsPage | 参与详情及通过/驳回已有 |
| earnings | `/earnings` → OperationsPage | 收益详情与到期结算入口已有 |
| withdrawals | `/withdrawals` → OperationsPage | 沙箱通过/驳回已有，不表示真实打款 |
| prices | `/system-models` → LegacyReadonlyPage/legacyConfigForm | 业务prices必交，不随模型配置暂缓；本轮检查免费模式表单与旧接口约束 |
| billing | `/billing` → LegacyReadonlyPage | 账号账单查询与分页入口已有 |
| invite-policy | `/invite-policy` → LegacyReadonlyPage/legacyConfigForm | 旧邀请奖励配置入口已有，单位/实际效果留对应运营验收 |
| registration-invites | `/registration-invites` → LegacyReadonlyPage/legacyConfigForm | 生成/停启/删除及结果操作已有 |
| cdk | `/cdk` → 生成表单/ExchangeCodeResult | 有生成和结果展示，无查询列表；不得写完全没有CDK |
| accounts | `/accounts` → OperationsPage | 沿用旧列表、导出、批停、停启与一次补录边界；v1建号/管理员页不是旧迁移必补项 |

新入口证据：`F/live/compat/v0/legacy-product.ts:3–22`、`legacy-readonly.tsx:34–60`、`shared-operations.ts:5–8,23–34`、`F/live/shared/operations/controller.ts:29,97,120–122,169`；具体表单/动作证据继续使用第5节，不因本表枚举而推定全量通过。

| 旧外部导航 | 当前归属/核实结果 | 第1项处理 |
| --- | --- | --- |
| providerAdmin | OLD ProductAdmin.vue:516–519；模型/供应商配置能力 | 按已定范围暂缓，不把模型CRUD列本轮缺口 |
| promptAdmin | OLD ProductAdmin.vue:516–519；PromptAdmin.vue:11,20,130–136的chat/rolling/short/long目录，chat调用ProviderAdmin的prompt-only | 独立模型控制面外链；用户已明确本轮只看Business Admin，不属于本轮业务后台替换必交，不再作为第1项阻塞 |
| controlAdmin | OLD ProductAdmin.vue:562；capabilities/tasks/actions已由Service Admin承接 | 属技术控制映射，不误记为Business Admin必须新增页面 |

Prompt实际旧功能证据：OLD `webapp2/src/views/ProviderAdmin.vue:399–454` 含PromptTest、灵芯/Agent选择、消息布局、压缩/高级配置与发布；`:457–462` 是调试API输入JSON及请求预览，不是已核实导入导出。旧 `webapp2/src/routes.ts:2` 将ProductAdmin、PromptAdmin、ProviderAdmin、ControlAdmin列为并列路由；`PromptAdmin.vue:75–80` 请求 `/admin/v1/memory-templates`，`ProviderAdmin.vue:235–236` 请求 `/admin/v1/{path}`，与业务 `product/*` 域分开。旧1206确实有Prompt能力，但ProductAdmin的17个业务tab不含Prompt，只有外链。当前Service模块未找到对应Prompt页不构成本轮Business Admin缺口；本文保留归属说明，不扩展实施范围。

Control实际链路证据：R `xyuno-service-admin/src/app/modules.ts:17,20–21`、`app/router.tsx:56–75` → `features/module-page.tsx:60,79–90,119` 选control调用；`features/module-actions.tsx:18–35,129` 含能力新增/编辑、revision与控制命令；`src/api/session.tsx:52–53` 接控制API，`xyuno-service-admin/vite.config.ts:21` 将capabilities/tasks/actions代理到SERVICE_POLICY_ORIGIN（默认18087/admin/v1）；B `api/admin/control.ts:16–40` 处理技术接口。以上为已找到实现，不替代Service真实入口动态验收。

### 1.2 本轮验证记录与未完成项

本轮仅第1项页面覆盖及入口/组件验证，不提前实现第2—13项的刷新、统计口径、后台同步、消息持久化等内容。已报告改动前检查：typecheck exit0；v0与legacy-operations-completion定向测试11文件、79测试通过，用时15.70秒。此结果不证明所有真实API、角色与浏览器交互均通过。

本轮已修正业务价格模式切换：`F/live/compat/v0/legacy-forms.ts:29` 按当前模式提交有效价格字段，free的unit/input/output/max_charge均为0；per_success仅保留单次价格，characters/tokens仅保留输入/输出价格，继续保留model、enabled及revision。解决从付费模式切到free时残留非零max_charge导致旧接口拒绝的确定表单缺口，不改价格接口或业务计费规则。

新增 `F/tests/v0/legacy-price-modes.test.ts:4–25` 的6例回归：三种付费模式切free清零并保留revision；characters/tokens保留各自输入/输出及上限；per_success清除不适用字段。修正后3文件26测试先通过；最终在 `xyuno-business-admin/` 执行 `bun run typecheck && bun run test -- src/tests/v0 src/tests/legacy-operations-completion.test.ts` 返回exit0，typecheck通过，12文件85测试全部通过，用时13.55秒。价格修复经独立代码review无阻断；本轮未新增UI visibleFields断言，也未验证旧真实接口，不能把定向套件通过写成第1项整体验收完成。

Prompt已按独立模型控制面外链移出本轮Business必交范围；逐入口真实API、权限、状态异常、键盘与布局等必要动态检查仍待。第1项保持未完成，不启动下一项；完成后先停下review。

#### 2026-12-09 后续执行增量

以下补充同日后续实际执行结果；上文85测试及未包含visibleFields断言的描述保留为前一轮事实，不代表本轮重跑整套。

- 本轮新增 `F/tests/v0/legacy-price-modes.test.ts` 四种价格模式的visibleFields与单位断言，单文件10测试通过；`bun run typecheck` 返回exit0。未重跑85或89测试的完整定向套件。
- 当前loopback监听探测成功，本地PostgreSQL `SELECT 1` 成功。默认npm cache写入仍返回 `EPERM`，改用工作区独立 `npm_config_cache` 后，固定锁依赖安装成功（contracts 12包、API 115包）；`.runtime/business-v0-local/dependencies/9057e84823d6fd7a/dependency-manifest.json` 状态为installed。2026-12-07的网络、监听与PG失败仍为历史执行事实，不作为当前环境失败结论。
- 固定 `6b2807d962d1d7534dc5ed73b796aa715ab4e661` 导出成功，本轮补丁制品为 `.runtime/business-v0-local/baseline/6b2807d962d1d7534dc5ed73b796aa715ab4e661-workflow-497af1c241631887`。但18084/19190仍运行旧源码与旧metadata，未加载该制品。经lsof的cwd、日志及pid文件确认本套Node PID为68649、Python PID为68661；向Node执行 `kill -TERM 68649` 返回 `operation not permitted`，服务未停止，未完成固定新基线的真实HTTP及浏览器验收。
- `node tools/business-v0-local/verify-email-config.mjs` 通过。`verify-registration-invites.mjs` 已在固定基线及真实本地PG运行；首次失败是脚本将PG返回的Date与幂等回执中的ISO字符串直接比较，现改为比较HTTP JSON序列化表示，未修改业务API。重跑9组检查通过：创建、同键重放、异内容冲突、暂停、revision冲突、删除、墓碑、应用所有权及权威读回；随机测试schema已清理。该结果为直接调用固定旧 `EmailAuth.adminHandle` 的真实数据库契约验证，不是实际管理HTTP或浏览器通过，也不包括邮件投递与平台身份分配。

#### 2026-12-09 停旧服务后的固定基线重启

以上 `kill` 权限失败保留为前轮执行事实。用户手动停止旧服务后，该阻碍解除；本轮启动固定基线 Node PID 28292、Python PID 28313，仍使用18084/19190端口。实际制品为 `.runtime/business-v0-local/baseline/6b2807d962d1d7534dc5ed73b796aa715ab4e661-workflow-b1c67b0ce90c7952`，独立业务库为 `xyuno_v0_readonly_88d3b8a18a91`；未改用旧可变HEAD或旧metadata数据库。

启动时发现固定 `6b2807d` 自身存在导出/导入不一致：历史提交 `58341cfb55d0f37b662b93fd8acf3ec999d6d2d1` 删除contracts中的 `memoryLayout`、`memoryText`、`shortMemoryEntries`，而backend仍导入，因而触发 `SyntaxError`。本轮仅在 R `xyuno-backend/legacy-v0/6b2807d-workflows.patch` 原样恢复 `51f0f63` 中这三个导出及parse5的 `serialize` 导入，保留固定基线的 `expandMemoryRows` 实现；补丁经独立Sol代码审查无阻断。固定提交、旧仓和此前制品保持不变。启动证据见 `.runtime/business-v0-local/server.log`、`baseline-metadata.json` 与上述制品内 `baseline-manifest.json`。

真实HTTP已验证：18084的 `/admin/v1/product/session`、`/admin/v1/product/prices`，以及5175的 `/business-targets/v0` 代理对应两接口均返回200；初始价格列表为 `items: []`。这证明上述认证/价格读取链路可达；后续价格写入验证如下，不代表所有入口已验收。

随后通过5175代理完成7项真实价格HTTP检查：仅在该随机隔离库创建合成model `local_price_http_baa9526f7c97`，`per_success` 的 `unit_price=1250000`、`max_charge=100000000`，revision由0升至1；原key重放结果一致且不增加revision；代理GET权威读回一致。携revision1切到free，四个金额字段全部为0、revision升至2；free原key重放一致，代理GET与直接18084旧权威GET结果一致。每个请求设置10秒超时，7项全部通过，合成记录留库作为证据，未修改已有记录。结果见 `.runtime/business-v0-local/price-http-verification.json`。本次没有操作前端表单，不能将HTTP验证写为浏览器端到端通过。

浏览器仍未完成验收：Playwright启动在macOS `MachPortRendezvousServer bootstrap_check_in` 返回 `Permission denied (1100)`；CUA打开Chrome等待约335秒未返回，主代理中断该次代理执行，未进行页面交互，未计为页面验证通过。

第1项仍未完成，逐入口真实API及浏览器交互待验；不推进第2—13项。以上改动尚未提交、推送或部署，未修改旧仓库。


#### 2026-12-09 入口HTTP与价格浏览器增量

本轮继续第1项，未新增业务代码。完成59次有界真实HTTP请求，证据分别为 `.runtime/business-v0-local/entry-http-reads.json`、`entry-commerce-http-verification.json`、`entry-config-http-verification.json`：

- 入口读取18次：17次返回200；账单入口未提供 `account_id` 时返回400，随后在账号/商品组使用合成账号有效查询返回200。此处验证请求可达，不代表17个旧入口的页面、权限及全部动作均已验收。
- 账号/商品/活动28次请求通过：账号搜索、详情与账单；积分包、会员、装扮三类商品及活动的创建、编辑、上下架、幂等与PG读回；三类缺凭据请求均返回401。合成商品与活动最终均下架。
- 配置13次请求通过：注册邀请生成、暂停、恢复、删除墓碑、幂等及revision冲突409；独立tenant邀请奖励保存、停用与读回；sandbox CDK生成及原请求重放，未执行领取。奖励最终停用，注册邀请保留删除墓碑。

前轮浏览器失败仍保留为历史。本轮CUA不能绑定属于其他会话的原标签，iab也无可用路由；随后通过受支持的原生Chrome界面新建标签访问5175，切换v0并使用本套已有合成管理凭据登录，已看到工作台概览及价格配置记录；未记录凭据，并拒绝Chrome保存密码。

价格表单已实际操作合成model `local_price_http_baa9526f7c97`：free仅显示model、mode、enabled；切per_success后显示单价及上限。按Esc出现「有未保存的修改，关闭后将放弃这些修改。」，点击「继续编辑」后保留per_success；输入1.25/100提交成功，弹窗关闭，重新打开读回1.250000/100.000000。再次切free，金额字段隐藏，提交成功并重新打开确认为free；未修改时按Esc直接关闭，焦点返回编辑按钮。最终只读旧权威GET确认mode为free、revision为4、四个金额字段均为0，证据为 `.runtime/business-v0-local/price-browser-authority-readback.json`。

以上仅覆盖部分浏览器交互；遮罩、关闭按钮、取消、放弃修改、其他入口、窄屏及其余必要状态尚未完整验收，不能据此标记全部关闭路径或第1项通过。第1项仍未完成，不推进第2—13项。未提交、推送或部署；本地服务保留。

#### 2026-12-09 真实页面巡检与运行缺口修复增量

本轮仍仅推进第1项。5175为Vite开发进程PID 37574，四个被核对的运行TS模块source map内容与当前磁盘逐字一致，证据为 `.runtime/business-v0-local/frontend-source-match.json`；这不是全部前后端源码一致性证明。页面实际发现creator/report依赖18188未启动而返回502，启动Node父进程50870/Bun 50896后，creator/report/publication/workflows代理均返回200；独立工单库为 `xyuno_v0_orders_92e5a11712ac`，旧权威仍为18084/19190，证据为 `.runtime/business-v0-local/workflow-page-dependencies.json`。

| 浏览器实际覆盖 | 本轮结果与边界 |
| --- | --- |
| 商品、活动、账号 | 看到三类合成商品及活动记录；账号详情打开、只读Esc关闭、搜索不存在账号空态及重置恢复均已操作。未据此认定账号全部批量/写入动作通过。 |
| 邀请、CDK、账单 | 注册邀请墓碑列表、生成表单打开后取消、邀请规则及CDK结果空态已浏览；账单使用有效合成账号读取。未在本轮浏览器执行邀请或CDK生成提交。 |
| 审核与财务入口 | 参与审核、收益、提现、creator/report队列空态已浏览；作品审核与published入口及状态控件已操作。非空审核决定、结算及提现动作仍未验。 |
| 六类看板 | 概览、实时、功能、用户、作品、推送均实际点击查询；只证明入口交互与返回展示，不计统计口径或数据对账通过。 |
| 商品Dialog | 会员改名后取消出现放弃提示，放弃后重新打开恢复原名；改回初始值后点击X直接关闭；新建输入后点击X出现规定提示，放弃后返回列表。遮罩原生坐标操作返回 `windowNotFound`，不计遮罩关闭验收通过。390 CSS px下表单纵排正常；首测打开时documentWidth为564、关闭后为390，复查打开时为397，超界元素是页头「退出并切换版本」按钮（right 397.69）。564尚未复现，不能据此认定Dialog/select根因；页头窄屏修复后再次登录并打开商品新建Dialog，实测innerWidth/documentWidth均为390，已消除本次复现的397页头溢出，随后恢复viewport。 |

客服页面真实WS连接暴露 `TypeError: upgradeSupport` 不存在并使Node退出。本轮修正 R `tools/business-v0-local/start.mjs` 与既有 `xyuno-backend/legacy-v0/6b2807d-workflows.patch`：复用 `support-socket.ts`，接固定旧 `GET /tickets/events` 的鉴权、租户与持久事件；用户创建、追问、状态变更在各自业务事务内追加事件。独立Sol静态review通过，6组真实WS验证覆盖ready版本0/checkpoint、三次事务递增seq的 `ticket.updated`、非法token关闭码4001及HTTP存活，证据为 `.runtime/business-v0-local/support-ws-fixed-baseline-verification.json`。浏览器随后实际显示「实时消息已连接」及合成closed工单。

本轮客服运行制品为 `6b2807d962d1d7534dc5ed73b796aa715ab4e661-workflow-a17614bd6c68319d`，Node PID 66931/Python PID 67308，继续使用同一独立业务库。随后源码追加 `support.close()` → `server.close()` 关闭顺序，但核实66931后发送SIGTERM仍返回 `EPERM`，该最后变更尚未加载；不能声称完整最终源码已经重启验证，已运行的WS修复与未加载的关闭变更分别记录。

另修复v0到共享页导航竞态：`LegacyReadonlyApp` 曾按新location分支，而Outlet仍使用旧matches，导致CDK跳共享页时旧OperationsPage按CDK抛出「该版本不支持」。两处分支改用已提交match.pathname；定向导航测试修前2项失败、修后通过，含index/messages/signout回归，共19测试及typecheck通过。浏览器已实际验证CDK→账号、审核导航成功；不代表所有页面切换均已遍历。

六类看板巡检另发现三个英文key直接显示，现补充 `api_success_rate`→「接口成功率」、`captured_at`→「采样时间」、`running_tasks`→「运行任务数」映射，未改统计公式；`legacy-dashboard`定向4测试及typecheck通过，页面新文案仍待最后复查。页头窄屏修复仅将退出按钮在sm以下显示为「切换版本」，sm以上及aria-label保留「退出并切换版本」，动作不变；未修改Dialog/select或全局overflow。最终typecheck通过；标签4项、门控19项定向通过；合跑23项时2个旧交互因5000ms超时失败，随后该2项单worker复核均通过，未为超时改代码。最终浏览器复查已确认390px下新建商品Dialog打开时documentWidth为390。随后尝试填名称时页面自动回到空登录页，原因尚未确认，不能归因为热更新；遮罩验收仍未完成。三项标签最终文案未重新做浏览器确认。

第1项仍未全验：全角色、非空审核及财务写入动作、全部Dialog关闭路径、其余窄屏场景与必要异常/未知结果等继续待验。未推进第2—13项，未提交、推送或部署。

## 2. 认证与权限

**v0 路径。** `F/live/auth/session.tsx:28–29` 对 v0 使用 legacy 登录；`F/live/auth/auth-store.ts:46–59,114–120` 先通过 `product/session` 核实旧 Token 后激活会话。`F/live/compat/v0/session.ts:4–9` 检查管理角色和 `review_tickets`；`B/infrastructure/v0/creator-peer.ts:19–25` 每次读取旧 session 并核租户；`B/runtime/v0-creators.ts:31–46` 强制 Bearer、旧权限及受限角色可用工单范围，不能只看前端菜单隐藏。

OLD `product/admin-auth.mjs:4–39` 包含 scoped 管理口令摘要、禁用/到期、路由限制、bootstrap 与租户约束。v1 有密码/Token及可配置SMS登录和会话实现：`F/live/auth/admin-auth.ts:11–21,51–61`、R `xyuno-business-admin/vite.config.ts:107`；R `xyuno-backend/services/service-admin-server/src/api/admin-auth.ts:66–85` 分派登录与短信挑战，`business/admin-auth.ts:173–189,201–202,216–264` 实现密码校验、配置依赖、短信挑战消费及签发会话。代码存在不表示真实短信已开通，运行及撤权全链仍待验。

**原内容修正。** v0 不是 fake 登录，但不能写成已拥有 v1 的密码/SMS新登录；真实管理凭据与用户 SK 仍要区分。

**动态待验。** 过期、禁用、撤权、跨租户同ID、受限角色直接调用、切换身份缓存清理，以及代理后的真实服务权限。

## 3. 三类审核闭环

**v0 路径。** `F/live/compat/v0/workflows.tsx:7–20` 复用工单/流程页并限制 publication、creator、report。`B/runtime/v0-creators.ts:33–36,69,80–85` 装配三类 adapter、请求前同步、共享 workflowAdmin、按领域 dispatch 与写后同步。`B/business/cases/v0-publications.ts`、`v0-creators.ts`、`v0-reports.ts` 将材料同步到 `cases.receive`，决定经 `cases.decide` 后调用旧权威 decision/resolve 并保存回执；旧调用见 `B/infrastructure/v0/creator-peer.ts:27–73`。

依赖 R `xyuno-backend/legacy-v0/6b2807d-workflows.patch` 与 `workflows.sql`；R `tools/business-v0-local/prepare-baseline.mjs:62–80` 明确应用适配增量。v1 共享 WorkflowService/工单 UI，但从 `B/runtime/business-admin.ts:152–161` 接入自己的案卷及执行链。

**原内容修正。** 三类链已有实现，不应重复标成完全未开发；也不能把“补丁后的旧权威契约”说成原始固定旧提交天然具备。

**动态待验。** 旧页面提交→新 v0审核→旧结果，送审快照、私稿继续编辑、撤回重送、同 publication 轮次、材料授权、事件与原请求回执，均须在实际数据库及发行入口验证。

## 4. 异常、并发与恢复

**已有机制。** `F/live/domains/workflows/shared.tsx:33–65` 在当前组件会话内保留 uncertain 请求的 path/body/key/target/token（不是为后台或重启恢复持久保存管理员Token） 并提供同一请求核实；`F/live/domains/workflows/orders.tsx:71–76` 对 failed/unknown/executing 显示“核实执行结果”。`B/business/cases/workflows.ts:288–295,336–364,398–425` 实现事务幂等、revision/权限/轮次、执行/核实与不确定结果；`B/data/cases/workflows.ts:68,109` 有 advisory 请求锁和行锁。

v0 三类分别核旧权威状态：`B/business/cases/v0-creators.ts:23–39,53–62` 绑定稳定 attempt/快照并核租户、当前轮次、pending；`v0-publications.ts:24–40,59–72` 使用旧 review ID 与快照；`v0-reports.ts:18–31,41–57` 核举报ID、revision及旧状态。共享机制同时服务 v1。

**原内容修正。** unknown/executing 整项“待开发”不准确：已有手动原请求/回执核实；持续受控查询、重启后自动扫描恢复仍待设计/验证。原回执不存在不能推断成功；管理员核实他人结果不等于代其重发。来源已外部处理与本单成功分开。

**动态待验。** 双审核人相反决定、重复键/异内容、撤权、提交丢响应、权威成功而回执保存失败、进程重启与原身份不可用。自动恢复必须保留原身份、来源及 key，不用换目标重发解决未知。

## 5. 账号与全部业务运营

本项按当前全部管理运营范围包含普通客服；旧文字中缩减普通客服范围的描述不适用于本次交付。v1 对应不表示动作完全等价。

| 子项 | v0 实际包含及边界 | v1 对应 / 差异 | 代码证据 |
| --- | --- | --- | --- |
| 账号 | 列表/搜索/状态、小红书缺失筛选、游标分页/详情、CSV、批量停用、启停、一次补录小红书；无新建客户及管理员管理页 | 有客户/管理员页面及更广操作；不能把其功能计入v0 | F `live/domains/accounts/accounts-page.tsx:11,29–30`；`live/shared/operations/toolbar.tsx:24–28`；`live/compat/v0/legacy-write-actions.tsx:10–22,36–55`；`live/shared/operations/controller.ts:70` |
| 商品与活动 | 有新增、编辑、上下架；此处不等于删除CRUD全部能力 | 有对应运营领域，筛选/排序等更广 | F `live/compat/v0/shared-operations.ts:23–34`；`live/domains/commerce/forms.ts:7–102`；`live/compat/v0/legacy-routes.ts:46–64` |
| 参与审核 | 有详情、通过/驳回，保持独立业务接口 | 有对应参与审核 | F `live/domains/commerce/forms.ts:103–124`；OLD `product/operations.mjs:1002`；B `business/product/operations-admin.ts:437` |
| 普通客服 | 会话详情、回复、实时事件已在；普通回复与提交客服审核分别核验 | 复用客服页/WS，执行后端不同 | F `live/domains/support/ticket-conversation.tsx:55`、`ticket-events.tsx:25–97`；F `live/compat/v0/legacy-routes.ts:7–20,46–64` |
| 收益结算 | 有列表/详情及到可结算时间后的pending确认结算 | 有对应业务 | OLD `product/operations.mjs:1029`；B `business/product/operations-admin.ts:447`；F `live/domains/commerce/forms.ts:103–124` |
| 提现 | 有列表/详情与沙箱通过/驳回，不能称真实打款 | 有对应沙箱业务；`real_withdrawal:false` | OLD `product/operations.mjs:1185`、`product/commerce.mjs:431,468`；B `business/product/operations-admin.ts:561`、`business/product/commerce.ts:228` |
| 价格与账单 | `/system-models`在v0映射业务prices，支持逐模型计价保存及revision；账单按账号查询/游标，非模型供应商配置迁移 | 有prices/账单对应；不能混同v1模型配置页面 | F `live/compat/v0/legacy-product.ts:43–49,69`；`legacy-readonly.tsx:140–147,182,196`；`legacy-forms.ts:25–29`；B `business/product/operations-admin.ts:309,430` |
| 邀请规则 | 有简单租户邀请奖励配置 | v1多policy/provider/channel能力不在v0简单表单内 | F `live/compat/v0/legacy-forms.ts:4,8–24`；OLD `product/operations.mjs:792,958` |
| 内测邀请码 | 有生成、暂停/恢复、删除、复制及下载 | 有对应，具体字段/规则逐项核验 | F `live/compat/v0/legacy-readonly.tsx:180,183,192–195`；`legacy-forms.ts:8–24` |
| CDK | 有生成与结果展示，生成`max_uses=1`；没有查询列表，不能写完全没有CDK | 有更广CDK管理链 | F `live/compat/v0/legacy-product.ts:31`；`legacy-readonly.tsx:92,98,181,191`；`legacy-forms.ts:30–33`；B `business/product/operations-admin.ts:590` |

旧权威统一读写路由证据为 OLD `product/operations.mjs:588–590`；v1 对应 `B/api/product/operations-admin.ts:13–14` 与 `B/business/product/operations-admin.ts:608–616` 等，不把前端表单存在当作数据库效果通过。

**原内容修正。** “运营代码补齐”过于笼统，应按上表区分已有、目标差异及缺口；管理员管理/新建客户等v1增量不属于已核实旧账号页面能力，缺失不算本轮必须补齐的迁移缺口。旧账号页 `webapp2/src/components/admin/AdminBetaAccounts.vue:25–31,139,183,251,269,341–359,468` 仅有停启、一次补录、导出及批停；当前v0对应边界保留旧行为。其他差异仍需对照固定旧动作。业务价格必须交付，不能被模型改造暂缓排除。

**动态待验。** 每个子项核真实API、权限/租户、金额/单位、revision、重复提交、列表分页与详情读回；重点验证结算时点、提现驳回只退款一次、客服发送结果未知不重复发送、CDK与邀请生成结果，以及账号批量动作。邀请政策表单积分标签、旧读字段与DTO金额单位转换也须核对，不能预判等价。不得称真实支付/出款已验。

## 6. 图表、统计与口径准确性

**已有视图。** `F/live/compat/v0/legacy-dashboard.tsx:24–32` 包含概览KPI/在线/时长桶/功能Top/漏斗、实时在线/任务/延迟/错误、功能趋势/热图/失败详情、作品图表、用户DAU/WAU/MAU/留存及推送审计。`F/live/compat/v0/legacy-readonly.tsx:169–174` 和 `legacy-product.ts:50–65` 提供视图、日期、租户、作品类型/审核/标签/作者/推送筛选。OLD `product/dashboard.mjs:48–65,91–165,199–295` 是旧事件、在线采样、作品聚合和各视图的实际查询/计算来源。

**已发现的准确性边界。**

| 核对点 | 代码事实及修正 | 证据 |
| --- | --- | --- |
| “最近增长”排序 | 当前实际按`updated_at || published_at`降序，不能解释为增长量排序 | F `live/compat/v0/legacy-dashboard.tsx:14,28` |
| 图表/表格排序范围 | 作品部分排序仅当前响应；热度Top10取当前返回数据；功能表未配置全部列排序 | F `live/compat/v0/legacy-dashboard.tsx:27–28`；`live/domains/analytics/works-charts.tsx:13–16` |
| 7日趋势与来源 | 7日窗口固定，不随主筛选周期；互动来源聚合也不能默认同主时间窗 | F `live/domains/analytics/works-charts.tsx:43–52`；OLD `product/dashboard.mjs:158–165` |
| 在线“平均”值 | `average_online_minutes`计算为`total_ms/60000`，未除人数；标签为平均不能证明公式是人均 | OLD `product/dashboard.mjs:199–203`；B `business/product/dashboard.ts:202–208`有同类边界 |
| 日期语义 | v0自定义瞬时时间区间、最大92天；v1按上海自然日含末日处理，不能直接对账认等价 | F `live/compat/v0/legacy-product.ts:56–61`；`live/domains/analytics/dashboard.tsx:122–132` |
| 单位与比例 | v0实时趋势未显式区分人/会话；v1对应单位为人/人/个。成功率与留存原值为0～1比例，展示转百分比 | F `live/compat/v0/legacy-dashboard.tsx:20,25`；`live/domains/analytics/dashboard-views.tsx:17–19,62–69`；OLD `product/dashboard.mjs:199–271` |
| 作品候选及热度 | 旧查询LIMIT500，热度由对话45%/赞30%/藏25%及衰减/倍率计算；v1全量候选范围不同 | OLD `product/dashboard.mjs:121–150`；B `business/product/dashboard.ts:139–178` |
| 推送分页 | 旧每页20条，新v0映射成10条展示，不是旧接口已改为10条 | OLD `product/dashboard.mjs:284–295`；F `live/compat/v0/legacy-product.ts:109–122` |

**原内容修正。** 可以确认主要字段链路与视图已接入，不能写“全部统计准确无误”或“所有筛选/排序完全等价”。在线平均公式、固定7日窗口/来源口径及LIMIT500是旧基线既有口径；v1差异不是新v0迁移缺陷。“最近增长”和单位展示仍需核定，本次不把所有问题认定为新增迁移回归；上述口径与展示差异需要核定/修正，现有图表及数据不可因处理差异而删除。

**动态待验。** 同一租户/时区/区间的旧权威结果与新v0展示对账，验证非零/零/空/未知、金额计数单位、跨日、权限、分页及详情；在浏览器确认图表无遗漏与单位清晰。本次未连接真实服务证明数据完整性。

## 7. 无访问时后台自动取单

**v0 路径。** `B/runtime/v0-creators.ts:29–36,53–59,69,85` 在请求处理内创建授权peer，提供显式同步、请求前同步和写后同步；返回接口没有独立定时同步器。管理员不访问时，不能据此保证旧申请自动进入新案卷/分派。

**v1 对应。** `B/runtime/case-delivery.ts:28–32` 有每2秒resume案卷投递；`B/runtime/application.ts:150` 仅Client角色装配 ClientCaseDelivery；`B/runtime/business-admin.ts:205–210` 接收案卷事件。这是另一条机制，不能代替v0后台三类同步；用户摘要5秒同步也不是三类工单同步。

**原内容修正及待验。** v0独立同步仍待开发，需要受权服务身份/租户范围，不能保存管理员Token作后台身份。动态验证无人访问提交、断连/重启、失败定位和追平；时效阈值另定义，不能编造SLA。

## 8. 通知、客服与审核刷新

**已有客服实时。** `F/live/domains/support/ticket-events.tsx:25–35,57–97` 订阅WS，具有鉴权、版本核对、断线退避、seq去重、`ticket.updated`、WS非live且未被拒绝、页面可见时每30秒降级刷新及online/visibility恢复。`controller.tsx:11` 刷列表，`ticket-conversation.tsx:55` 刷会话；R `xyuno-business-admin/vite.config.ts:96–98` 提供v0客服WS及新工单HTTP代理。v0/v1共用此客服机制。

**仍缺审核/工作台主动更新。** `F/live/infra/resource.ts:23–47` 由path/token/version等变化触发读取；`F/live/domains/workflows/orders.tsx:59–61` 只有操作后与手动刷新；`F/live/domains/workbench/workbench-messages.tsx:34–40` 资源读取及进入active刷新，没有持续订阅/轮询。客服ticket与审核work-order不能混称。

**原内容修正。** “全部通知/队列刷新待开发”不准确；应写客服实时已有，审核队列、已开详情随其他审核员操作更新，以及工作台消息主动刷新待补。v1共享页面也有此边界。

**动态待验。** 客服双会话、重连/去重、发送与读回；审核跨人处理时列表/详情一致、revision保护，工作台消息及断连恢复，分别验收。

## 9. 实时统计 10 秒刷新

**v0 现状。** `F/live/compat/v0/legacy-readonly.tsx:84,98–105,184` 有刷新state、列表读取及手动刷新；`F/live/infra/list-read.ts:5–10` 使用 R `packages/admin-ui/src/revalidating-read.ts`，无10秒统计轮询。实时数据视图存在不等于自动刷新已在。

**v1 对应。** `F/live/domains/analytics/dashboard.tsx:133,147–152,168` 默认60秒，按`refresh_interval_minutes`与最少15秒等策略轮询；实时sample_status也不是固定10秒。

**原内容修正及待验。** 固定旧 `webapp2/src/components/admin/AdminDashboard.vue:40,108` 有实时视图 `setInterval(load,10000)`；新v0缺失该行为，是明确旧功能回归，恢复10秒自动刷新仍是待开发项；不能声称v1已等价实现。上线前验证请求周期、筛选切换、卸载、错误恢复及不串请求，保留现有图表。

## 10. 已读与完整消息历史

**共同机制。** v0/v1复用 `F/live/domains/workbench/workbench-messages.tsx:33,41–45` 的内存Set/markRead；`:69–81` 铃铛显示前4条；`:84–109` 消息中心对当前返回集搜索、过滤、本地分页及全部已读。`B/data/cases/workflows.ts:258–262` 后端消息及recent固定最近8条。`F/app/shell.tsx:57–59` 的受限review_tickets身份不包WorkbenchProvider，不能忽略角色范围。

**原内容修正。** 有当前页已读和列表功能，但没有持久已读和服务端完整历史分页；前端分页不能证明能取第9条及更早消息。这一缺口在共享机制中也影响v1。

**动态待验。** 刷新、重开、跨会话、身份/租户切换的已读隔离；超过8条历史的稳定服务端分页和权限。不把搜索/分页视为表单脏修改。

## 11. 旧用户端兼容与WS边界

**实际能力及范围。** 旧用户页面继续使用固定旧服务。OLD `product/operations.mjs:25–26,88,201` 有creator申请及作品审核结果；`product/commerce.mjs:29–30,418–506` 有提现/收益，`:431,468`明确非真实提现。新v0管理读取白名单在 `F/live/compat/v0/legacy-routes.ts:6,13`。v1对应 `B/business/product/operations.ts:25–38,78–88`、`business/product/commerce.ts:202–250`，仍不能把沙箱界面当真实资金能力。

**旧页面刷新触发。** OLD `webapp2/src/views/ProductHub.vue:372–384,850–920` 读取creator申请、提现/收益，并由路由/id/key/身份等依赖变化加载；事件订阅仅覆盖notifications/community/support/socialChat，creatorApply及withdrawal不在其中。`:943–948` 财务页有手动刷新，creator申请页不显示该按钮，主要靠重新进入、状态依赖变化或409重载（`:484`）。但 OLD `webapp2/src/views/StudioView.vue:492–506,539–547` 的作品审核/发布状态在myCreation/myCharacters下有初始加载、focus/visibility及可见时每15秒刷新，不能概括为旧创作结果完全不自动更新。OLD `webapp2/src/views/ContentView.vue:159–190` 在loadContent读取私有作品审核/发布状态，仅有路由/page/id/tab/key/businessMode的immediate watch，没有focus、visibility、轮询或ProductEvents订阅；已打开详情不会因此主动读取审核/下架变化，须与Studio列表区别验证。

**旧会话路径。** OLD `webapp2/src/services/publication-session.ts:31–53` 保留既有快照，优先已有会话，否则用已有副本或copyPublication后openSession；打开不可用映射为“这个角色暂时无法对话”。旧来源下架后已有/新建会话仍需分别联调。

**已开内容语义。** `B/business/conversations/service.ts:124–153` 区分来源publication不可用与当前会话快照；`B/business/jobs/service.ts:519,763,888` 按work_snapshot生成。这是v1代码证据，不能替代旧页面联调，也不能推断“下架自动阻断已有会话”。

**WS须按类型核。** v1 `B/api/product/support-socket.ts:62–64` 已有5秒ping/pong、失活terminate及预算释放；产品/对话socket在 `B/api/product/socket.ts:149–150`、`api/conversations/socket.ts:162–163` 有应用ping回复，不等于同等半开治理。R `tools/business-v0-local/verify-support-ws.mjs:7–20` 测ready/checkpoint/更新送达，不是半开断网测试；也不能由v1客服服务端实现推断固定旧服务已部署同一机制。

**原内容修正及待验。** 保留creator、财务、已开内容三类兼容与半开场景评估，但不能笼统写全部WS无处理。分别测试旧用户申请/旧结果、沙箱财务刷新、已开会话与下架行为、客服/产品/对话断网半开；本次不改旧仓库、不重写用户端。

## 12. 测试基础、制品及当前环境

**v0已有基础。** R `tools/business-v0-local/prepare-baseline.mjs:7–8,32–68` 固定SHA/tree、核验导出并应用remake兼容补丁；`start.mjs:18–43` 检查端口、隔离PG及当前依赖。R `deploy/versions/compose.v0.yaml:21–33` 仍通过relay连接host的18084/19190；`prepare-local.mjs:12–20` 记录external-mode provenance、旧权威库未复制。不能称完整自含v0固定旧权威制品。

**v1/通用工具。** R `xyuno-backend/scripts/package-server.ts:68–102` 有portable三服务包、锁依赖完整性及hash manifest；`deploy/versions/record-release.mjs:7–22` 记录image/hash/locked compose，`build-local.sh:4–14` 有构建。真实测试代码包括 `xyuno-backend/services/xinyuzhou-api/tests/deployment/releases.test.ts:10–60`、`case-release-failover.test.ts:14–35`，覆盖制品/HTTP/隔离库、Nginx响应丢失及进程恢复；`tools/gin-test-server/verify-business.ts:11–24` 使用真实业务/仓储和测试库。它们存在不代表本次执行通过或都适用于v0发行路径。

**原内容修正。** 12/7依赖、HTTP、PG及Git失败只作历史；本次只读检查发现bun/docker/psql在PATH，nginx不在PATH，不能据此认定全部环境可用或整体阻断，也不能推定容器内无nginx。

**动态待验。** 固定锁依赖可安装、实际端口/PG可用、relay目标及manifest一致、数据库迁移已应用；分别运行适用版本的真实HTTP/事务/E2E并记录结果。后续Git交付另核双远端mark；本次无提交推送。

## 13. 存量、上线与回退

**v0已有。** 固定基线/补丁与发行锁定工具见#12；`B/business/cases/v0-creators.ts:55–60`、`v0-reports.ts:50–55` 将旧入口已处理识别为external_processed，不是自动关闭旧入口。R `tools/business-v0-local/verify-creator-work-orders.mjs:88–103`、`verify-report-work-orders.mjs:80–88` 已有旧入口先处理、commit后丢响应及回执恢复测试脚本；未在本次执行。

**v1对应但不可套入v0。** `B/data/case-delivery/backfill.ts:4–10,25–28,42–69` 为Client案卷体系提供五域存量、历史证据限制、事务锁、staging及增量启用，并要求操作者先冻结所有实例提交/决定。`B/runtime/case-archive-maintenance.ts:7–25` 有stage/status/check-rollback及pending非零拒绝；`B/runtime/application.ts:150` 的Client角色案卷装配与v0请求同步不同。这些不能证明v0已完成同样导入或回退。

**原内容修正。** “上线回退完全没有工具”不准确；但本次未发现统一生产切流、自动冻结全部旧写入口、unknown全量导出或完整反向数据回灌编排。工具存在也不证明T7/T8完成。

**动态待验。** 按本轮v0实际路径制定并演练冻结、pending当前轮/材料对账、增量追平、in-flight/unknown原身份来源key核对、切换失败与恢复、切后核验。保留sidecar及回执能力，不用旧快照覆盖新账务/资格/发布事实。部署与切流仍需具体授权，不能以本报告或代码存在当作已获授权。

## 对原 TODO 的结论修正

2026-12-09代码核对支持保留现有执行计划，且需按以下边界读取原状态：三类工单与多数运营已有实现但动态未验；客服实时刷新、unknown手动核实已有，不应整项列为未开发；审核/工作台自动刷新、v0无人访问同步、10秒统计刷新、持久已读、完整历史和自动受控恢复仍有待补内容。账号/CDK及统计口径按本文具体边界验收，不能再将“页面存在”“代码补齐”写成全覆盖或准确无误。历史执行表与测试结果继续保留其当时事实。
