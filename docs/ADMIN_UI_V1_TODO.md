# remake v1 管理端 UI TODO

以业务管理端 remake v1 为主。服务管理端只覆盖已有共享组件调用方及模型、节点页面。不纳入 v0、用户端或旧仓改造，不改变权限、租户隔离、分页、revision、幂等及未知结果处理。依据 [UI 规范](ADMIN_UI_GUIDELINES.md) 与[跨模块 Review](BUSINESS_CROSS_MODULE_REVIEW_20261215.md)。

**14 项计划内候选已完成实现、复用或延后判断，并按下述范围完成技术与浏览器核验。UI09 四类引用通过，内容引用因无同义入口延后；UI10、UI11、UI13 复用已有能力。** 编号 UI01–UI14 固定，组件清单中的状态仅表示计划内范围，不代表整站验收。页面通过条件继续保留，未覆盖范围独立记录。此表不计入统一业务 TODO 的 49 项，也不改变业务执行顺序。本轮不接入 Gr8r。

## 14 项计划内收尾状态

组件清单为唯一状态入口，原验收判据不变。以下记录本轮证据，各组测试存在交叉，数量不累加。

- UI01、UI02、UI12 相关 8 文件、37 项通过。
- UI03、UI04、UI05、UI08 相关 7 文件、51 项通过。
- UI06、UI07、UI10、UI11、UI13 原相关 7 文件、48 项通过。UI13 新增 8 条四路径回归后，dialog-focus 共 10 项通过，覆盖 Esc、遮罩、右上关闭、取消，以及 dirty、还原初值、重开与 busy 锁。
- UI09 相关 3 文件、11 项通过，覆盖空白 ID、特殊字符／中文、无队列及 conversation 目标。
- UI14 增加同步锁，测试覆盖同批次重复点击、处理中禁用、完整值、首尾空格及解锁。

### 本轮自动化与真实接口核验

两端均执行 `node_modules/.bin/vitest run --reporter=dot --maxWorkers=2`：业务端 124 文件、821 项，服务端 21 文件、87 项全部通过。两端 `npm run build -- --outDir "$ui_build_dir" --emptyOutDir` 输出至临时目录，含 `tsc` 与 Vite，均通过，均保留超过 500 kB 的分块提示。

隔离真实 API 的独立密码登录及登出返回 200；11 类未认证请求均返回 401。有业务管理权限但无风险复核权限的账号访问 risk-reviews 返回 403。2026-12-14 的工作台昨日已处理 2、已审核 1，带 `activity_date` 下钻的工单数分别为 2、1；无日期时分别为 3、2。这些结果核对对应接口和日期下钻，不扩展为全部权限组合验收。

### 本轮服务端浏览器核验

使用实际 v1 服务前端、后端及临时 PostgreSQL，通过 Token 登录模型发布管理。在 1280×720 桌面检查 9 个节点、8 个确认，“仅看异常（1）”准确定位 `ui14-node-09` 的应用失败。目标版本 `9007199254740993`、已确认版本 `9007199254740991` 展示准确；通过界面两个复制按钮读取浏览器剪贴板，内容分别与完整版本逐字相同。390×844 冰蓝、炭灰窄屏未出现整页横向溢出。

该环境为本轮临时模型目录模式，登录后另见工作台资源快照和列表读取失败，应与模型节点核验成功分别记录，不能据此认定服务端整站通过。原表中的未覆盖权限组合、冲突、异步任务及未知结果待验范围继续保留。未部署，不改变统一业务 TODO 的 49 项统计，本轮不接入 Gr8r。

### 本轮业务端浏览器核验

使用当前完整 remake v1 前端、真实本地 API、临时 PostgreSQL 与测试数据，测试管理员登录成功。

| 页面 | 实际结果 |
| --- | --- |
| 工作台 | 1366×768 墨蓝首屏显示 4 条待我处理，切换我可领取显示 1 条，查看全部和详情均携带 `queue=available`。团队待配置与执行异常均为 0，入口可跳转。切换 30 天后仅剩一条图例时禁用切换 |
| 工单 | 昨日已审核下钻携带 `queue=reviewed&activity_date=2026-12-14`，共 1 条。详情多行理由、时间线及返回条件保留。移除日期后保留 reviewed 队列，列表变为 2 条 |
| 风险队列 | 3 条记录，未提交账号草稿时刷新仍为 3 条。查询无匹配后，输入正确账号回车恢复 3 条。已复核行只读，原低风险与人工确认风险同时保留，三行理由完整展示 |
| 风险复核弹层 | 未填理由时提交禁用。输入多行后，Esc、右上关闭、遮罩、取消均提示未保存。继续编辑保留输入，放弃后重开为空，改回原值直接关闭，焦点返回原行。390×844 下在一次性测试库驳回样例，成功关闭不额外提示，列表刷新，重开只读显示已驳回、两行理由及原高风险 |
| 账号详情 | 复制 `ui14-risk-account` 后浏览器剪贴板逐字一致。客户密钥与用量源未接入，未验证外部用量 |
| 数据看板 | 真实零值与无异常展示正常，内容热度仅显示一处空态。DAU 说明通过 Esc 关闭后焦点恢复。真实 7 天范围“会话存档数量已达上限”显示 1 次，点击携带 `range=7d&error_code=save_limit_reached`，明细共 1 条；返回异常统计后保留 `range=7d` 与计数 1。相同错误码的 API 明细 `total=1`、`items=1`。总览按范围读取定时快照，该隔离环境刷新间隔为 15 分钟，“读取最新数据”只重读，不强制重算。30 天快照生成于 14:09，样例发生于 14:12，因此与 14:17 生成的 7 天快照不同；30 天实时明细中相同错误码实际为 1 条。本次未启用定时 worker，未覆盖定时重算验收，不认定全周期实时一致 |
| 窄屏 | 390×844 云白、炭灰看板与墨蓝风险队列未出现整页横向溢出。公共页头面包屑截字已修复，仅 v1 窄屏省略首页和斜杠，版本显示 v1。标题可见宽度与内容实际宽度一致，数据看板由 9/57 改为 57/57，用户内容审计 86/86，审核工单 57/57，工作台 43/43，单位均为 px，四页均无整页横向溢出。1366×768 看板保留完整面包屑和版本 |

以上为本轮明确入口和状态的实测，未遍历所有页面、尺寸与主题组合。模型目录其他资源读取、外部用量、全部权限组合、冲突、异步任务和结果未知仍按原交付门槛核对，不以计划内组件完成代替上线前验收。

## 实施顺序与层级

先核对实际路由、现有封装及至少两处复用面，再以工作台做首个样板。随后依次覆盖数据看板、工单、风险审计、用户、模型与节点。每次只落地一个明确共性，不一次重建 14 个组件。

- **两端基础层**　无业务依赖的布局和交互放 [packages/admin-ui](../packages/admin-ui/src/index.ts)，沿各端现有再导出路径调用。已有 ListPage、DataTable、分页、上传、badge tone 与关闭守卫优先复用。
- **业务端组合层**　指标、引用、时间线等先放业务端 `live/shared`。确有两端同义需求才提升。两端工具栏、Dialog 的接口差异须先列清。两端均已使用 ListToolbar，先保留原有封装。StatusBadge 保留领域映射，不另造全局状态字典。
- **领域层**　工单状态、审计来源、指标口径、路由参数和写操作留在领域目录。共享组件不接管鉴权、请求、重试或业务状态机。

## 组件清单

| 状态／编号 | 优先级／候选 | 提炼边界与首批落地 | 验收判据／可延后条件 |
| --- | --- | --- | --- |
| UI01（计划内通过） | P0 · MetricCard | [业务端共享入口](../xyuno-business-admin/src/live/shared/metrics/metric-card.tsx)已用于工作台、数据看板，并复用 MetricLabel | 缺失显示 — 且不可跳转，零可下钻，昨日下钻须有有效日期。单位、比较、跳转及口径留在领域层，整站验收待补 |
| UI02（计划内通过） | P0 · SectionCard | [业务端共享入口](../xyuno-business-admin/src/live/shared/section-card.tsx)复用 ListPanel，已用于我的工单、当前待办 | 按内容撑高，工单与待办排在趋势前，团队“待配置”“执行异常”两类待处理异常前置。无批准时间不显示通过时间，整站验收待补 |
| UI03（计划内通过） | P0 · StatusBadge | 新增[业务端展示封装](../xyuno-business-admin/src/live/shared/status-badge.tsx)，复用本端 Badge。工单与风险保留各自领域映射，服务端沿用原组件 | 来源与状态分开，未知枚举不当未决定。长文本换行，空白中性。工单、风险与模型节点已完成下述本地核验，整站验收待补 |
| UI04（计划内通过） | P0 · ListToolbar | 两端保留原 API，复用 [ListToolbarLayout](../packages/admin-ui/src/list-page.tsx) 的排列与插槽。首批用于 v1 工单、风险队列 | 操作和刷新位置一致，390px 不断字挤压。刷新沿用已生效筛选，不提交账号草稿，不改查询时机。已完成下述本地核验，整站验收待补 |
| UI05（计划内通过） | P0 · ListState | 两端复用 [ListState、ListLoadingLayout](../packages/admin-ui/src/list-state.tsx)，业务端增加 ListReadState。已接入 v1 工单、看板与异常明细 | 区分首次加载、保留数据刷新、读取失败、空队列与无匹配。看板内容热度无记录时合并空态，已完成下述本地核验，整站验收待补 |
| UI06（计划内通过） | P0 · DetailFields | [业务端 DetailFields／DetailField](../xyuno-business-admin/src/live/shared/detail-fields.tsx)已用于 v1 工单、异常明细范围和账号只读字段，保留 legacy 分支 | 标题列对齐，长 ID 和多行理由可读。空值不冒充零，时间不补猜，领域格式和行为不迁入组件。已完成下述本地核验，整站验收待补 |
| UI07（计划内通过） | P1 · FormFieldRow | [业务端字段行](../xyuno-business-admin/src/live/shared/form-field-row.tsx)沿用 form.css，接入风险复核与看板设置 | 标签关联控件，说明和错误由 describedBy 传给控件，提交与 dirty 留页面 |
| UI08（计划内通过） | P1 · FilterBar | [业务端筛选组合](../xyuno-business-admin/src/live/shared/lists/filter-bar.tsx)用于工单、风险与看板 | 有 onSubmit 时渲染 form，否则只排列。应用条件、查询及分页由调用方控制 |
| UI09（四类引用通过／内容引用延后） | P1 · EntityLink | [展示封装](../xyuno-business-admin/src/live/shared/entity-link.tsx)已用于 UserReference、ModelReference、WorkOrderReference、AuditReference | 页面传入已授权入口，历史 ID 保留文本。ContentReference 无同义入口，暂不建立空封装 |
| UI10（行内动作复用通过） | P1 · ActionMenu | 当前动作少，保留行内查看、复核等入口，不新增 ActionMenu | 后续出现真实多动作需求时复用既有菜单，主操作仍需可见 |
| UI11（领域增强通过） | P1 · Timeline | 工单同时显示理由与说明，风险详情使用北京时间并保留多行理由 | 当前只有一处同义时间线，不提炼通用 Timeline。决定、执行及检测证据保持区分 |
| UI12（计划内通过） | P1 · ChartPanel | [业务端图表面板](../xyuno-business-admin/src/live/shared/charts/chart-panel.tsx)复用 SectionCard、ListState，接入工作台与看板趋势 | 时间范围、图例、数据及请求状态留调用方。看板同范围异常前移，缺数不补零 |
| UI13（关闭守卫复用通过） | P1 · ConfirmActionDialog | 复用原 GuardedDialog 与关闭守卫，不新增第二层确认 | 保留原提交、幂等、dirty、未知结果与关闭限制，不将领域状态机搬入展示层 |
| UI14（计划内通过） | P2 · CopyableText | [CopyableTextLayout](../packages/admin-ui/src/copyable-text.tsx)用于业务端 v1 账号与服务端分发版本，由本端提供按钮与反馈 | 完整值复制，空值不展示复制按钮，处理中禁用，失败明确反馈。SK 生命周期不纳入 |

UI13 继续沿用原 GuardedDialog，并对照现有 [ActionDialog](../xyuno-business-admin/src/live/shared/action-dialog.tsx)，不新增确认外壳，不迁移其写入状态机。CopyableText 不接管 SK 等秘密的显示生命周期。

UI09 已落地 **UserReference、ModelReference、WorkOrderReference、AuditReference**。[ModelReference](../xyuno-business-admin/src/live/domains/billing/model-reference.tsx)用于 model-prices 与 model-usage 的同一 system-models/view=access 入口。ContentReference 无同义入口，历史只读对象与作品本页详情不另造跳转，消息组件保持原样。引用的授权、目标和筛选由领域提供，EntityLink 仅负责可点击或只读展示，缺失值保持准确。

## 页面落地与验收场景（不重复计数）

以下来自组件预览与源码核对。业务端工作台预览使用简化页头和合成数据，不代表完整应用验收。高度与首屏可见量需在实际页面复测。

| 顺序／页面 | 关联组件 | 本轮关注与通过条件 |
| --- | --- | --- |
| 1 工作台样板 | UI01、UI02、UI03、UI05、UI06、UI12 | 改造前 1366×768 预览中趋势约 360px、待办仅露一单，团队异常存在内滚。调整区块比例和滚动归属，有足量数据时建议首屏直接看到至少 3 条待处理工单。待办包含积压，标题使用“当前待办”。待审不显示通过时间。390px 标签和操作不逐字断开。保留已有日期与队列返回能力 |
| 2 数据看板、异常明细 | UI01、UI02、UI05、UI06、UI08、UI12 | 避免重复空卡。改造前异常入口过深，本轮已前移至首屏摘要，已抽查数字入口进入同一范围明细。异常类型中文化，必要时保留原码供核对。关闭详情和分页往返保持筛选，不破坏既有返回链路 |
| 3 工单 | UI03、UI04、UI05、UI06、UI08–UI11、UI13 | 来源、进度与执行结果分层。对象引用准确。长理由及事件可读。认领、决定、结果核实沿原状态机，详情返回保持日期、队列及适用页码 |
| 4 风险审计 | UI03–UI11、UI13 | 来源和状态分列。区分复核与只读查看。时间采用可读格式，复核理由支持多行输入并保留只读展示。人工结论不覆盖原检测证据 |
| 5 用户 | UI06、UI09、UI11、UI14 | 用户详情与工单、内容、审计引用保持同一对象及权限。缺失关联准确显示。用量、积分沿既有口径，不新增业务统计 |
| 6 模型、节点 | UI03、UI06、UI09、UI13、UI14 | 源码中每组展示 4 个节点，补充全量异常定位入口。以 9 个节点、最后一个异常为验收样例，能从汇总筛出该节点，核对目标／确认版本及原因。区分已确认、等待、异常与租期已过，不把回执当推理已生效 |

## 源码入口

| 用途 | 当前入口 |
| --- | --- |
| 公共布局与状态 | [ListPage](../packages/admin-ui/src/list-page.tsx)、[badge tone](../packages/admin-ui/src/badge-tone.ts)、[表单样式](../packages/admin-ui/src/form.css)、[关闭守卫](../packages/admin-ui/src/navigation.tsx) |
| 工作台样板 | [工作台](../xyuno-business-admin/src/live/domains/workbench/workbench.tsx)、[运营待办](../xyuno-business-admin/src/live/domains/workbench/operations-board.tsx) |
| 看板与异常 | [数据看板](../xyuno-business-admin/src/live/domains/analytics/dashboard.tsx)、[异常明细](../xyuno-business-admin/src/live/domains/analytics/failure-events.tsx) |
| 列表与详情 | [业务工具栏](../xyuno-business-admin/src/live/shared/lists/list-toolbar.tsx)、[只读详情](../xyuno-business-admin/src/live/shared/operations/record-detail.tsx)、[工单](../xyuno-business-admin/src/live/domains/workflows/orders.tsx) |
| 审计与用户 | [风险复核](../xyuno-business-admin/src/live/security-audit-risk-reviews.tsx)、[审计标签](../xyuno-business-admin/src/live/security-audit-badges.tsx)、[用户详情](../xyuno-business-admin/src/live/domains/accounts/customer-account.tsx) |
| 模型与节点 | [业务模型列表](../xyuno-business-admin/src/live/domains/billing/model-prices.tsx)、[模型目录](../xyuno-service-admin/src/features/model-catalog-page.tsx)、[节点分发](../xyuno-service-admin/src/features/model-delivery-panel.tsx) |

## UI01、UI02 开发记录

2026-12-15 完成业务端两个共享组件及首批调用页改造。MetricCard 统一指标展示，SectionCard 统一区块布局，不迁移领域请求或业务状态。组件实现及调用范围见上表。

同口径工作台预览中，1366×768 首屏可见待处理工单从 1 条增至 5 条，390px 未出现横向溢出。预览使用真实组件、合成数据和简化页头，没有侧栏，尚未验证登录态业务链路。本轮核验结果见下文。

## UI03 实施记录

业务端新增 StatusBadge，要求显式传入 `label`、`tone`，复用本端 shadcn Badge，处理空白中性展示与长文本换行。状态语义留在领域层，不扩增全局字典。

| 范围 | 已落地内容与核验边界 |
| --- | --- |
| 工单列表、详情与工作台 | 使用 [workflows/badges.tsx](../xyuno-business-admin/src/live/domains/workflows/badges.tsx)。来源用中性色，进度和结论分别映射，区分结果待核实与已审核通过，未知枚举显示中文并在 title 保留原码，不显示为未决定 |
| 风险复核列表与详情 | 使用 [security-audit-badges.tsx](../xyuno-business-admin/src/live/security-audit-badges.tsx)。列表 evidence 不含 risk_level，队列仅展示归因、复核进度与人工结论，详情才展示原检测等级。已复核记录显示“查看详情”入口 |
| 服务端模型目录与节点 | 沿用本端 Badge 和原始状态映射，不根据中文猜色。节点“仅看异常”包含失败与租期过期，读取失败显示状态未知。9 节点定位结果见下方预览记录 |

2026-12-15 完成本地组件预览，使用真实组件、合成数据和内存路由，未验证登录态，也未执行真实写操作。抽查 1366×768、390×844 及浅色、深色、炭灰主题，覆盖工作台、工单列表、风险列表与详情、节点面板和模型目录标签样例。模型目录未作整页验收。

- 节点面板在第二组点击“仅看异常”可定位第 9 个节点，目标版本 8、已确认版本 7 及失败原因可见。切回全部返回首组，窄屏可用 Enter 操作。
- 风险详情核对了“原检测低风险、人工已确认风险”与“原检测高风险、人工尚未决定”两组状态，没有提交决定。

## UI04 实施记录

`ListToolbarLayout` 从 `packages/admin-ui/src/list-page.tsx` 与 `index.ts` 导出，仅负责 `children` 与可折行、右对齐的 `controls` 排列。两端 ListToolbar 保留原 API。

| 范围 | 实施内容 |
| --- | --- |
| 业务端工具栏 | [原包装](../xyuno-business-admin/src/live/shared/lists/list-toolbar.tsx)继续通过 `refresh` 函数与 `loading` 创建刷新按钮，actions 在刷新前、columnEditor 在刷新后，保留 embedded 与 below |
| 服务端工具栏 | [原包装](../xyuno-service-admin/src/components/shared/list-layout.tsx)继续接收调用方传入的 refresh、editor 节点，不改标题动作及查询时机 |
| v1 工单 | 筛选合为一组，操作日期解释放到下方 |
| 风险队列 | 复用 embedded 工具栏，账号输入显式提交。刷新保持已生效筛选，不提交草稿，保留关联审计与返回上下文 |

本轮本地预览使用合成数据，不涉及真实登录或接口。核对结果如下。

| 场景 | 核对结果 |
| --- | --- |
| 工单工具栏 | 移除外层重复日期标签后，390px 视口下内容宽度从 421px 降至可用的 321px。复测“我已处理”“我已审核”，清除、今天、刷新正常，切回全部工单移除日期 |
| 风险复核 | 刷新保留草稿、已应用条件与页码。回车提交去除首尾空格并回第一页。长关联 ID 可换行，返回关联审计正确携带 `tab=conversation` 与 `record_id` |
| 服务端工具栏组合样例 | 回车查询、刷新、加载禁用、编辑列与 Esc、窄屏换行均已核对，不作为服务端整页验收 |

两端均执行下方测试与构建命令。业务端 109 文件、752 项，服务端 20 文件、86 项全部通过。两端 `tsc --noEmit` 与 Vite 构建通过，均保留压缩后分块超过 500 kB 的提醒。

## UI05 实施记录

共享 [ListState、ListLoadingLayout](../packages/admin-ui/src/list-state.tsx) 统一状态区的标题、说明、动作、图标及普通／紧凑布局，加载骨架继续使用 DeferredLoading。共享层只展示，不接管请求、权限、筛选或分页。

| 范围 | 实施内容与边界 |
| --- | --- |
| 业务端封装 | [list-state.tsx](../xyuno-business-admin/src/live/shared/lists/list-state.tsx)提供 ListLoading、ListReadState，list-layout 保留 ListEmpty 别名。无数据时展示加载或可重试状态，有数据时保留内容并提示刷新。错误通知继续使用 RequestNotification |
| 服务端封装 | [list-state.tsx](../xyuno-service-admin/src/components/shared/list-state.tsx)保留 text、illustration、error 等原 API，映射到共享展示组件。本端提供 Skeleton，不统一业务请求模型 |
| v1 工单 | 已区分“没有符合条件的工单”与“当前队列没有工单”，保留首次读取和已有数据刷新状态 |
| 看板与异常明细 | 接入 ListReadState，异常明细无匹配使用紧凑状态。dashboard-details、dashboard-views、dashboard-parts、dashboard-works 复用分区空态。总览内容热度无记录时不重复呈现作品与榜单空卡 |

两端执行下方测试及临时目录构建命令。业务端 112 文件、768 项，服务端 21 文件、87 项全部通过。两端 `tsc --noEmit` 与 Vite 构建通过，仍有压缩后分块超过 500 kB 的提醒。

本地合成数据预览抽查 1366×768、390×844 及浅色、深色、炭灰主题。未登录、未调用真实 API、未部署。

| 场景 | 本地核对结果 |
| --- | --- |
| 工单 | 首次加载显示骨架，空队列切换举报处理后显示无匹配。首次失败仅保留列表重试，回车可恢复。刷新失败保留数据及通知中的重试入口 |
| 作品与总览 | 无数据与筛选无匹配各显示一张空态，刷新失败保留作品。总览内容热度全空仅提示一次，核心指标与异常统计仍独立显示 |
| 异常明细弹窗 | 加载时不显示假总数，第二页读取失败不展示上一页数据。可返回上页或回车重试恢复第 2 页。页脚移除重复取消，只读关闭按钮、返回异常统计、遮罩及 Esc 均已核对 |
| 服务端状态组件样例 | 普通／紧凑骨架、错误状态、重试后转空态已核对，使用真实状态组件，不作为服务端整页验收 |

## UI06 实施记录

仅在业务端提炼 [DetailFields／DetailField](../xyuno-business-admin/src/live/shared/detail-fields.tsx) 只读布局，使用 dl、dt、dd。容器达到 20rem 时采用双列，窄容器单列，空值及空白字符串显示 —，数值 0 保留，长 ID 可换行，多行文字保留换行。组件不接管领域格式、请求或操作行为。

| 首批页面 | 实施范围 |
| --- | --- |
| v1 工单详情 | 元信息与审核原因复用字段布局，时间沿领域格式处理，无批准时间不补猜。旧目标继续使用 LegacyOrderFields／LegacyOrderField |
| 异常明细 | 错误码、租户与时间范围采用只读字段，保留异常查询范围、北京时间及原分页和关闭行为 |
| 账号详情 | 只读字段保留 MetricLabel 说明与领域格式，legacy 分支继续沿旧布局和能力限制，不扩展 SK 或积分操作 |

在 `xyuno-business-admin` 执行下方测试与临时目录构建命令，114 文件、775 项测试通过，`tsc --noEmit` 与 Vite 构建通过，仍有压缩后分块超过 500 kB 的提醒。本轮预览仅覆盖业务端，使用真实组件、合成数据与模拟接口，未做真实登录或真实 API 验收。



- 工单在 390、1040、1366px 宽度核对长标题、ID、多行理由、键盘展开及返回，缺失通过时间显示 `-`，已有通过时间正确展示。
- 异常明细与账号资料在 390、1366px 下字段无横向溢出。异常范围完整展示北京时间或最近 24 小时，翻页失败后 Enter 重试回到第 2 页，Esc 可关闭。
- 账号核对弹窗切页返回、0 秒与空值、多行停用原因，以及关闭按钮和抽屉遮罩关闭。

本轮未修改服务管理端、跨端共享包或 v0 目录，未部署，不改变统一业务 TODO 的 49 项统计。

## UI07–UI14 本轮记录

本轮新增五项共享实现／接入，具体范围见组件清单，UI09 落地四类实际引用。UI10 保留行内动作，UI11 留在领域内增强，UI13 继续复用 GuardedDialog。14 项候选逐项处理不等于新增 14 个组件，也不等于整站验收。

本轮使用真实组件的简化入口、合成数据与内存 mock，在业务端 390、1366px 和浅色、深色、炭灰主题抽查。用户、审计、模型引用由定向测试核对，不宣称全部页面或链路覆盖。

| 场景 | 本轮抽查 |
| --- | --- |
| 风险与配置 | 账号草稿刷新不提交，Enter 查询，多行理由和原检测等级显示正确。修改后 Esc、叉、遮罩、取消均提示，继续编辑、放弃后重开、改回空值及模拟驳回成功关闭、只读详情已核对。配置间隔使用真实控件，从 5 改为 15 分钟在内存模拟中成功，UI13 沿用原 Dialog，无新增确认流程 |
| 工单与工作台 | 多行说明与理由同时展示，工作台进入工单后返回我的待办 |
| 看板与异常 | 图例可切，最后一项禁用。零数据有图、空数据无图。首屏异常 4 次入口携带同一租户与北京时间范围，完整表按次数升序，0 次或无码行不显示查看入口，第二页失败重试后的返回与重置已核对 |
| 复制与节点 | 账号及模型版本以内存复制成功和模拟拒绝核对反馈，长版本文本在移动端分行、桌面反馈已复测。服务端 9 节点仅看异常可定位第 9 个并显示原因 |

业务端最终 122 文件、795 项，服务端 21 文件、87 项测试全部通过。两端 `tsc --noEmit` 与 Vite 构建通过，均保留超过 500 kB 的分块提示。未验证真实登录、真实 API 或系统剪贴板，未部署。UI01–UI06 历史结果不替代本轮验证。

## 验证与记录

最新两端测试与实际接口、服务端浏览器结果见“14 项计划内收尾状态”。以下保留历史核验记录。该轮业务端执行 `node_modules/.bin/vitest run --maxWorkers=2 --reporter=dot`，服务端执行 `node_modules/.bin/vitest run --maxWorkers=4 --reporter=dot`。两端分别执行 `npm run build -- --outDir "$ui_build_dir"`，输出到临时目录。下方保留 UI01–UI06 的历史命令及结果，不代表本轮重复执行。

UI03 核验分别在 `xyuno-business-admin` 与 `xyuno-service-admin` 执行以下命令。业务端 108 文件、749 项，服务端 19 文件、85 项全部通过。两端构建均包含 `tsc --noEmit` 与 Vite，均通过，均保留 JavaScript 分块超过 500 kB 的提示。

```sh
node_modules/.bin/vitest run --maxWorkers=4 --reporter=dot
ui_build_dir=$(mktemp -d /tmp/xyuno-ui-build.XXXXXX)
npm run build -- --outDir "$ui_build_dir"
```

UI01、UI02 历史预览中，工作台与数据看板覆盖浅色、深色、炭灰三种主题，以及 1366×768 桌面和 390×844 窄屏。

| 页面 | UI01、UI02 历史核对结果 |
| --- | --- |
| 工作台 | 完整展示 5 条长短标题工单，个人／团队与可领取切换正常。核对四个下钻 href，其中两项含 `activity_date`。说明按钮、Esc 关闭及 Tab 整卡焦点正常 |
| 数据看板 | 核对 8 个核心指标、缺失值展示与 DAU 说明 |

以上为真实组件的合成数据预览，未做真实登录态、权限或整站验收。


历史基线沿用[跨模块 Review 第四节](BUSINESS_CROSS_MODULE_REVIEW_20261215.md)。工作台专项后业务前端 106 文件、737 项通过，TypeScript 与独立构建通过，隔离 Workflows API 集成 1 项通过。此前服务管理前端 82 项通过。UI01、UI02 随后的业务端核验为 107 文件、742 项通过。这些历史数字仅作对照，最新业务端结果见文末列表与生效条件整理，服务端最近结果保留在 UI07–UI14 记录。

工作台相关回归入口为 `workbench.test.tsx`、`workbench-routes.test.ts`、`work-order-filters.test.tsx`。

工作台 `activity_date`、趋势日期和队列返回已完成本地修复与技术复核，待用户确认。**不再列为未修问题**。其他筛选、下钻与返回复用 R11，新增组件只做相应回归，不另立重复业务任务。

每项实施记录复用判断、调用页、实际检查命令及结果、浏览器证据、未覆盖项。检查桌面与 390px、浅色／深色／炭灰、长内容、空态／失败／加载、键盘与禁用。触及弹层时覆盖所有关闭入口、改回初值、重开和未知结果保护。共享修改检查两端调用方及业务端样式对暂停用户端的影响，但不扩展用户端开发。

本轮五项共享实现／接入及三项复用判断已记录，UI09 四类引用落地、ContentReference 暂缓，本轮测试、构建及本地抽查已记录。该轮未勾选状态为历史记录，当前状态见组件清单；整站验收与未覆盖权限链路仍须分别核对。未部署，统一业务 TODO 的 49 项统计不变。

## v1 列表与生效条件整理

参考 [Gr8r Studio](https://gr8r-taskmanagement.vercel.app/) Home 的带数量 My tasks 队列切换，以及 Tasks 的主次字段对齐和组合筛选。借鉴信息排列与条件可见性，不移植任务状态或数据规则。本次延续 UI02、UI04、UI08，该轮不新增编号，也未改变当时的 14 项状态与业务清单。

| 位置 | 当前改动 |
| --- | --- |
| 工作台 | “待我处理／我可领取”及各自计数进入“我的工单”标题区，与查看全部并列，缺数保持 — |
| 风险队列 | 宽容器按账号／审计编号、归因、复核状态、人工结论、操作对齐。窄容器改为带字段标签的逐行展示，保留查看与复核、用户画像及分页 |
| 工单与看板 | 共用 [AppliedFilters](../xyuno-business-admin/src/live/shared/lists/applied-filters.tsx) 展示已生效条件，支持单项移除、按需清空和键盘操作后的焦点恢复。草稿、条件生效和页码回退仍由领域处理，看板保留可展开的组合筛选区 |

保持服务端分页，不对当前页假做全量分组，不引入拖拽修改业务状态。本次仅修改业务端。

在 `xyuno-business-admin` 执行 `node_modules/.bin/vitest run --maxWorkers=2 --reporter=dot`，124 文件、809 项通过。`npm run build -- --outDir "$ui_build_dir"` 输出到临时目录，包含 `tsc --noEmit` 与 Vite，构建通过，仍有超过 500 kB 的分块提示。

浏览器使用真实组件、合成数据与内存接口，在 1366×768、390×844 抽查，风险队列另验 960px。抽查浅色、深色、炭灰主题，并非全部尺寸与主题组合。

| 场景 | 核对结果 |
| --- | --- |
| 工作台 | 长标题、缺失时间、空队列显示正常，切换后详情与查看全部携带正确队列 |
| 工单 | 单项移除、类型连带来源移除、清空保留队列及无匹配状态已核对 |
| 看板 | 草稿保留与应用、成对移除日期恢复默认已核对。11 月 31 日不计入生效条件，仅显示校验通知 |
| 键盘 | 工单与看板移除条件后的焦点恢复已实测 |
| 风险队列 | 五列断点为容器 54rem，长编号可读，缺账号不显示画像入口。空态、加载、错误重试入口及刷新禁用已核对 |

未做真实登录、真实 API 或整站权限验收，未部署。该历史轮次的原编号、状态与业务清单保持不变，当前计划内状态见组件清单。
