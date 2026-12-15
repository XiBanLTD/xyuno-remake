# xyuno-remake v1 工作导航

> 2026-12-14 起，remake 统一在 `mark` 开发。以原版 1212 日终 `fddef8b` 为基准，按 [v1 架构](V1_ARCHITECTURE_1212.md) 与 [统一 TODO](BUSINESS_ADMIN_V1_REVIEW_CHECKLIST.md) 执行。模型上下架、资源分发和 Client 调用已纳入，v0 冻结。

## 历史记录 · 12/13 管理后台替换计划

以下保留原验收依据。旧分支、旧基线及暂停模型改造的安排已被上方 1212 方案取代。

整理日期：2026-12-09；执行入口更新：2026-12-13。本页汇总旧 webapp2 管理后台替换流程；普通用户页面继续旧版。此前将普通前台纳入迁移是范围误解，现已纠正。任务与测试统一在原 TODO 维护，不新增平行计划。2026-12-09新增[逐项代码核对报告](BUSINESS_ADMIN_V0_V1_CODE_CHECKLIST_20261209.md)，用于区分v0实际包含、v1对应及动态待验，不作为第二份TODO。

> 2026-12-13 执行入口：[12/13 汇总 TODO](BUSINESS_ADMIN_REPLACEMENT_PLAN_20261207.md#1213-汇总-todo执行索引)。先完成三类工单与基础账号操作接管及必要保障，再推进v1首页/看板复用；其他既有运营、价格和图表保留。v1界面复用与旧数据、接口及业务兼容分别验收，按项留证并停下review。现状以代码报告及其执行增量为准，历史环境失败不推定仍阻断；12/13 补充三版页面和接口抽查，未修改业务实现。

[三版逐项对照与看板验收](BUSINESS_ADMIN_THREE_VERSION_GAPS_20261213.md) · [AI 辅助审计方案](AI_AUDIT_INTEGRATION_DESIGN_20261213.md)

## 1. 当前目标与决定边界

| 状态 | 内容 |
| --- | --- |
| 已确定目标 | 仅替换 webapp2 管理后台：审核、账号及全部业务运营；普通用户浏览/创作/对话页面沿用旧版，模型/供应商配置改造暂缓，业务价格必须接入，既有图表统计只补不删 |
| 已确定基线 | 旧 12 月 6 日提交 `6b2807d962d1d7534dc5ed73b796aa715ab4e661` 完整 tree（含此前已合入内容，非仅 diff）；remake 分支 `base-1130` 的 HEAD/审计基准 `263b333ce58e6470cb823b82d04926b30ba68c1f`；分支名不代表 11 月 30 日快照 |
| 暂排时间 | 12 月 11 日是此前候选日期，按管理接入缺口重评，不作为已完成承诺 |
| 已确认范围 / 待核映射 | BA 管理功能全部纳入；旧用户端只是提交/展示与跨端测试依赖，不是新实现交付，无需再确认范围 |
| 已定技术路线 | 新 v0 管理页面与功能统一接固定旧 `6b2807d` 完整 tree 的权威服务；缺失在新 v0 补齐，不回跳旧管理页面作为交付；补必要契约并动态验收，不恢复用户前台开发或默认全库迁移 |
| 本次整理授权 | 整理文档、代码定位与流程；不修改业务实现，不迁库、部署、切流或关闭旧入口，不提交推送 |

**日期范围覆盖目标提交内截至 12 月 6 日的全部已合入内容，不限 11 月 30 日，不排除 12 月 1—6 日功能。** 锚定 SHA 不随分支移动；未验证有名为 `12.6` 的 ref，不恢复目标 tree 已删除功能，也不拉入其他分支未合内容。17 菜单只是子集，遗漏须补差距，不能据此称完整后台盘点。tree/时间和补丁边界见周计划第 2 节。

旧业务是能力基线，新 v0 管理页面与功能是本轮已定统一入口，v1 的页面、组件与交互作为复用方向，其业务权威不在本轮迁移范围。publication/creator/report 统一工单必交；商品、活动、财务、邀请等 BA 运营不因非审核而排除。模型/供应商配置改造暂缓，业务价格必须接入；旧能力保障旧用户端与新管理端，必要阻断依赖处理。全部既有图表、统计与筛选/排序/详情只补不删。

旧待办还含客服、参与审核、提现审核及收益结算；三类工单不是全部管理范围，其他业务保持独立处理流程。review_tickets 是受限角色，不代表整个管理后台。

## 2. 文档职责：从问题找到唯一维护位置

| 要回答的问题 | 主文档 | 使用方式 |
| --- | --- | --- |
| 当前怎么推进、流程如何串联 | 本页 | 维护导航、责任和决定状态，不重复各模块任务表 |
| 本周交付什么、旧动作是否遗漏 | [替换周计划](BUSINESS_ADMIN_REPLACEMENT_PLAN_20261207.md) | 管理动作矩阵、旧用户兼容、接入测试及切换门禁；范围已确认，具体缺口待核 |
| 固定旧版本与 remake 差在哪里 | [接入审核](XYUNO_6B2807D_INTEGRATION_AUDIT_20261207.md) | 四项决策的代码证据、契约阻断、静态与动态边界 |
| v1 模块怎样分类和验收 | [v1 审查清单](BUSINESS_ADMIN_V1_REVIEW_CHECKLIST.md) | 区分代码问题、迁移缺口、依赖未接通、未验收与待复核；不是全部自动列为本周门槛 |
| 当前应用如何启动、源码在哪里 | [业务 README](../xyuno-business-admin/README.md)、[脚本索引](../scripts/README.md) | 当前命令与入口；历史 PLAN 中的演示命令不再有效 |
| v1 架构、接口和固定发行装配 | [v1 技术参考](REMAKE_V1_CURRENT_REFERENCE.md)、[API 索引](REMAKE_V1_API_REFERENCE.md) | 按其日期、提交与具体装配读取，不等同当前运行验收 |
| 数据归谁、谁执行最终业务 | [API 归属](CLIENT_BUSINESS_API_OWNERSHIP.md)、[拆库边界](CLIENT_BUSINESS_DATABASE_SPLIT_PLAN.md) | 区分 Client 执行态、Business 案卷和 Platform 管理权威；历史实施状态需看源码 |
| UI、已有工单规则与历史演进 | [UI 规范](ADMIN_UI_GUIDELINES.md)、[工单规则](WORK_ORDER_WORKFLOW_PLAN.md)、[业务 PLAN](../xyuno-business-admin/PLAN.md)、[两端方向](ADMIN_REWRITE.md) | 复用规范与已决规则，保留历史记录，不将旧阶段安排覆盖当前目标 |

同一缺口不在多份计划重复维护。动作取舍进入周计划；v1 复核结果留在相应验收记录；本页只更新其导航与决策影响。历史 v1 清单保留原审查范围，不能因本页汇总就视为扩大了它的开发授权。

## 3. 从页面定位到执行代码

| 层次 | 入口 | 查什么 |
| --- | --- | --- |
| 页面与导航 | [router.tsx](../xyuno-business-admin/src/app/router.tsx)、[navigation.ts](../xyuno-business-admin/src/app/navigation.ts) | 当前可达页面、参数和菜单，不以历史原型目录计功能 |
| 管理目标与认证 | [target.ts](../xyuno-business-admin/src/live/infra/target.ts)、[auth/](../xyuno-business-admin/src/live/auth/) | v0/v1 地址、固定发行目标、目标切换与会话边界 |
| 业务页面与组合 | [domains/](../xyuno-business-admin/src/live/domains/)、[shared/operations/](../xyuno-business-admin/src/live/shared/operations/) | 领域动作、表单、列表/详情与共享页面装配 |
| 旧接口适配 | [compat/v0/](../xyuno-business-admin/src/live/compat/v0/)、[Vite 代理](../xyuno-business-admin/vite.config.ts) | legacy 白名单、字段转换、页面覆盖及独立工单转发 |
| Business 运行装配 | [business-admin.ts](../xyuno-backend/services/xinyuzhou-api/src/runtime/business-admin.ts)、[server.ts](../xyuno-backend/services/xinyuzhou-api/src/runtime/server.ts) | 本地处理、Client 转发、案卷服务、双通道、同步与凭据 |
| 工单与 v0 扩展 | [business/cases/](../xyuno-backend/services/xinyuzhou-api/src/business/cases/)、[v0-creators.ts](../xyuno-backend/services/xinyuzhou-api/src/runtime/v0-creators.ts) | 轮次、决定、回执及旧目标同步 |
| 数据访问与上报 | [data/](../xyuno-backend/services/xinyuzhou-api/src/data/)、[client-reporting.ts](../xyuno-backend/services/xinyuzhou-api/src/business/ingest/client-reporting.ts) | 权威记录、投影、outbox、水位与统计证据 |
| Service Admin | [路由](../xyuno-service-admin/src/app/router.tsx)、[模块表](../xyuno-service-admin/src/app/modules.ts) | 已有资源/技术管理页面；具体能力仍逐项验收 |

后端遵守 API → business → data 三层边界；infrastructure 适配外部服务，runtime 装配。前端不复制审批、财务或租户裁决。业务管理 `src/demo` / `src/mock` / `src/features` 保留历史资料；当前 package 已无 `dev:demo` / `build:demo`，真实请求失败不回落假数据。

## 4. 两个管理目标的实际业务流

| 环节 | v0：旧业务权威 | v1：remake 权威 |
| --- | --- | --- |
| 页面请求 | `/business-targets/v0/` 经明确白名单适配 | `/admin/v1/` 进入 Business |
| 管理认证 | `/business-targets/v0/auth/` 对接旧控制面；运营准入另核 session | `/api/admin-auth/` 平台认证和管理会话；运营权限再核实 |
| 业务执行 | 旧 Node 仍执行业务写入 | Client 执行用户状态、作品、资格、账务等最终变更 |
| 审核扩展 | 独立 orders 服务保存 v0 案卷/流程；creator/report 请求驱动同步 | Business 保存送审材料、流程、决定与回执，通过内部通道请求 Client 执行 |
| 查询 | 旧业务读取与扩展库查询分别适配 | 案卷、Prompt、账号摘要等可本地处理；账号列表/详情读副本，其他按实际分支转 Client |

目标切换会中断旧读取并隔离请求代次；固定发行只暴露其构建目标。配置 origin 存在不等于固定旧提交契约兼容。普通 v0 session 的 role/access 可满足前端准入，但不能代替工单所需可信 actor ID、租户、attempt 与原请求回执。

下面仅表示 v1 的责任与通信拓扑，不表示所有链路已运行验收；v0 仍按上表走旧权威与独立扩展。

```mermaid
flowchart TD
    A[管理页面] -->|管理认证| P[Platform]
    A -->|运营请求| B[Business]
    B -->|命令与查询| C[Client]
    C -->|材料与回执| B
```

Client 业务身份/SK 映射与 Platform 资源 SK、管理凭据分层。Business 主体资料是证据快照或账号投影，不是当前业务账号权威。新业务 Prompt 的方案、版本、投递和调用者也不等同旧记忆模板或技术模型配置。

## 5. 核心流程与完成判据

### 审核

提交材料 → 固定快照/轮次 → 案卷与工单 → 分配/领取/检查 → 保存决定 → 权威端原子执行 → 原请求回执 → 页面及用户结果读回。决定保存、执行成功和最终展示应分别核实；unknown 不写成失败或成功。

旧作品编辑私稿不自动替换待审快照；审批发布的是送审 snapshot。作者撤回、同 publication 显式重送及 `refresh_content` 分支按固定旧行为验收，不能把再次创建另一 publication 混成轮次替换。历史 v1 清单中的待确认建议不覆盖已核实的旧事实；产品要改变行为时另行决定。

publication/creator/report 三类统一工单必须闭环；creator/report 的 v0 适配不能证明 publication 已接通。既有生成审核工单保留，不新增外部生产者门槛；普通客服回复与 ensure-review 分开验收。活动参与、收益结算、提现仍有独立接口。

### 客服

用户消息与唯一时间线保留在权威业务服务；Business 受权读取/回复 → 原幂等请求 → 权威保存 → 通知 → HTTP 读回。附件按归属授权；详情 GET 可能更新已读。通知不是最终业务回执，发送成功但读回失败不能自动重复发送。

普通客服回复与新增“提交客服审核”是不同动作；后者要求 ensure-review 与工单链接。必须分别验收，不把新审核依赖泛化为旧回复全部不可用。

### 账号

管理身份先验证 → 业务账号命令交权威端 → 核实命令结果 → 请求副本刷新/后台补同步 → Business 列表和详情展示。v1 的旧副本不应冒充刚执行操作的确定结果；核延迟、版本和失败补齐。客户账号与管理员账号不能合并。

### 统计

统计有两条不同链路，不能把所有指标都归入 entities 上报：

- Dashboard、Token 与账本统计：Client 按权限聚合业务事实和执行证据 → Business 查询 → 页面；缓存按各用例处理。
- 账号 summary/stats：采集与测量 → outbox/entities → Business 副本、逐项回执与 checkpoints → 页面。当前已自动生产 `account.summary/account.stats`，不能扩大成 `users.daily/accounts.online` metrics 全部完成。

Token 缺失/冲突不补零；当前逻辑容量不是磁盘占用或每日历史；dashboard 缓存不是历史 rollup。旧看板等价、现有自动上报、历史汇总和备份恢复分开验收，运行清理已存在不等于广义保留归档计划完成。

## 6. 当前 TODO 与验收闭环

执行与勾选统一维护在[接入与接入测试 TODO 第 6 节](BUSINESS_ADMIN_REPLACEMENT_PLAN_20261207.md#6-可勾选接入与接入测试清单)：T0 基线、T1 全功能映射、T2 身份契约、T3 旧用户端兼容、T4 BA 全运营、T5 跨端工单、T6 统计同步、T7 存量回退、T8 综合测试和发布。每阶段分别列接入、测试与通过标准，2026-12-07 已记录代码与部分逻辑测试成果，真实 HTTP/事务仍待验；当时环境失败在 2026-12-09 本次未复测，当前环境条件待复核，不以历史阻断或静态审计推定当前结果。

当前顺序：管理路由/动作及旧用户依赖映射 → 固定联调基线 → 身份/代理/权威契约 → BA 全业务与跨端闭环 → 统计/存量/回退测试 → 授权切换和核验。

1. 按周计划第 2.1 节固定旧 `6b2807d` 隔离来源/补丁制品、remake 实际提交、增量 manifest 与数据库兼容组合；不实际修改旧工作区，不以 `base-1130` 名称推定日期。
2. 核对全部新 v0 管理页面与功能，逐项验按钮、表单、权限、真实 API、加载/空态/错误/冲突/未知结果；缺失在新 v0 补齐，不回跳旧管理页面作为完成。普通用户页面沿用，仅做兼容与跨端联调；模型/供应商配置改造暂缓，业务价格必须接入，实际阻断单列。
3. 通过 TODO T0—T2 相应前置条件后才进入业务接入；逐动作核前端、Vite、Nginx、local harness（分别按实际路径）及权威 handler，真实发行入口独立测试。带 tenant 的 dashboard GET 审计不能绕权限或吞错。
4. 分类记录代码问题、兼容缺口、外部未接通和未验收；正常链之后验证租户拒绝、revision、重复、乱序、断连和未知恢复。
5. 记录实际版本/配置、pass/fail/error/skip、数据库结果/事件/审计及必要浏览器交互；更新原任务和验收位置，不新增重复总计划。
6. 可发布 → 授权切换管理入口 → 切后核验分别留证；旧用户前台继续运行。未授权不部署，未验证不称管理全量完成。

切换执行统一引用[周计划第 4.1 节](BUSINESS_ADMIN_REPLACEMENT_PLAN_20261207.md#41-存量并行写入与切换协议)：存量 pending 当前轮快照导入、分租户对账、增量追平、旧写入口治理、屏障切换和切后核验。`source_identity` 全程固定，外部已处理不等于本单回执成功。

unknown 保留原身份、来源与 key 核实；sidecar 及回执核实能力不得随回退删除，不用新 key/换 target 消除未决状态。回退涵盖应用、代理、schema、sidecar 与旧写门禁；账务和已生效业务不被旧快照逆覆盖。每条业务仍同时验页面、跨服务执行和读回，不把数据接通留到最后。

## 7. 历史方案与运行入口的使用规则

历史记录保留日期、绝对路径、测试结果和当时范围，不批量改成“当前”。判断现状按当前源码 → 实际配置/进程 → 同版本验收证据核对；三者不能互相代替。目录存在、测试源码存在和构建成功都不是业务闭环证明。

业务 PLAN 的假数据优先、后端接入后置及演示命令属于早期阶段；当前使用实际服务。v1 技术参考的固定 Docker 装配与当前预览、通用启动器要分别核对，尤其 worker 是否携带 reporting 所需 peer。

`xyuno-client` React 方向继续暂停、未接入空态保留；legacy Vue 启动器存在不等于本轮要迁移前台。普通用户继续使用旧页面，本轮只验证与新管理端的兼容链。

2026-12-07 历史代码与逻辑验证结果见[最终执行结果](BUSINESS_ADMIN_REPLACEMENT_PLAN_20261207.md#本轮最终执行结果不等于全量接入验收)：前端642 pass / 10既有fail / 7未运行，后端check、11逻辑测试与13补丁检查通过。当时 HTTP/PG 权限及固定锁依赖阻断真实接入；2026-12-09 本次未复测，不据此判断现在仍阻断。T7/T8 未完成，本次未 commit/push/deploy。图表统计只补未删，不将构建或逻辑测试等同全量动态验收。
