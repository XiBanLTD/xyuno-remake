# 旧 xyuno 与 remake 接入审核（2026-12-07）

导航：[当前流程与文档职责](BUSINESS_ADMIN_WORKFLOW_GUIDE.md) · [本周候选替换计划](BUSINESS_ADMIN_REPLACEMENT_PLAN_20261207.md)。

## 1. 决策摘要

本报告针对四项问题开展跨层静态审核：管理端选择 v0 还是 v1、工单创建与审核闭环、统计完成范围、独立拆分后的接入关系。结论是：**近期管理指定旧版本，应走管理目标 v0 的兼容方向，但当前契约尚不足以直接接通全部工单；长期采用 remake 独立权威体系时使用管理目标 v1。两者不是一次版本开关，也不意味着立即迁库。**

| 问题 | 审核结论 | 当前不能据此宣称的结果 |
| --- | --- | --- |
| 管理 v0 / v1 | v0 指向旧业务权威，v1 指向 remake；接旧版本优先按 v0 评估 | 配置了旧 origin，不等于固定旧提交全部接口兼容 |
| 工单创建与审核 | remake 已有案卷、流程、决定、回执；v0 creator/report 有适配，但固定旧版本缺关键身份和轮次/回执契约 | 所有旧申请自动及时建单、所有旧作品审核已进入统一工单 |
| 统计 | 旧系统已有真实统计；remake 已有 Token 证据、容量测量、查询缓存及部分自动上报 | 全部指标自动上报、历史汇总、保留归档和灾备恢复均完成 |
| 独立拆分接入 | 旧系统已部分独立部署；remake 已有 Client / Business 的实际运行角色与数据边界 | 新管理旧系统就等于完成拆库；旧 Node 地址可直接作为新内部 peer |

优先阻断项如下：

1. 固定旧版本 session 返回 `role/access`，足以满足普通 v0 前端角色归一化，但不足以满足工单 peer 要求的可信 `actor.id` 及非超管租户身份。
2. 固定旧版本 creator 契约没有稳定申请 `attempt`、原子 `expectedAttempt` 比较和 creator 原请求回执；不能把依赖另行追加旧端契约的验收移用于本基线。
3. 当前 v0 工单同步由管理请求触发，只覆盖 creator/report；旧作品直审与普通客服入口不能推定已接入审核工单。
4. 自动上报已覆盖 `account.summary`、`account.stats` 和 checkpoints；未发现 `users.daily`、`accounts.online` 的对应自动生产发送链。
5. 用户前端迁入新 Client 与新管理端管理旧 xyuno 是两条路线；前者涉及完整业务数据、所有写入者和运行调度的切换，不能用管理代理或少量导入代替。

## 2. 审核基线、方法与限制

| 项目 | 本次使用的基线 |
| --- | --- |
| 旧仓库 | `/Users/markqin/xb-project/xyuno`，指定提交 `6b2807d962d1d7534dc5ed73b796aa715ab4e661` |
| remake | `/Users/markqin/xb-project/xyuno-remake`，HEAD `263b333ce58e6470cb823b82d04926b30ba68c1f` |
| 旧版本读取方式 | `git show` / `git grep` 固定提交，不以旧工作区当前文件替代 |
| 审核范围 | 四项决策涉及的前端入口、API/适配、业务边界、数据层、运行入口、测试源码与相关记录 |
| 本次写入 | 仅本报告；不修改实现、不提交、不推送、不部署 |

旧工作区当前 HEAD 为 `114ccc0`，与指定提交不同且不包含它，存在未跟踪文件。因此，在该工作区运行成功或历史接入记录成功，都不能单独证明 `6b2807d` 兼容。本报告所有旧代码链接固定到指定提交；新代码链接相对本报告所在目录。

本次属于上述四项范围的跨层静态盘点，辅以有限纯逻辑验证。它不是全仓所有功能的穷尽审计，也没有完成数据库、跨进程真实网络、完整浏览器操作和生产环境的全量动态验收。

本轮执行 `bun test tests/split/dashboard-range.test.ts tests/split/client-reporting-sender.test.ts`：11 项通过，2 项失败。通过项为 4 个 range 排序测试和 7 个 sender 纯逻辑测试；2 个 HTTP adapter 测试因环境无法监听 port 0、报 `Failed to start server` 而失败。不能将该结果写成全套测试通过；也不能由此认定 adapter 本身已证明有缺陷。

未执行本轮前端构建、完整前端测试、数据库迁移或生产连接；引用测试源码时只说明已有覆盖意图，不冒充本轮运行结果。此前记录须保留其各自版本和环境边界。

## 3. 管理 v0 与 v1 的实际含义

这里的 v0/v1 是管理目标与适配语义，不是对同一后端做 API 版本协商。

| 名称 | 指向及责任 | 与本次决策的关系 |
| --- | --- | --- |
| 管理目标 v0 | `/business-targets/v0` 适配旧 `/admin/v1/product`，旧系统继续执行业务决定 | 适合近期管理旧 xyuno，但须逐项确认固定版本契约 |
| 管理目标 v1 | remake `/admin/v1` 与其新业务/案卷体系 | 适合已完成相应权威迁移的新体系 |
| 用户 API v0 | 旧用户前端兼容入口这一独立接入议题 | 不能由“管理 v0 已有”推定用户入口已完成 |
| gateway/v1 | 资源与执行网关协议 | 不作为管理目标选择依据 |

前端 v0 的 `configured` 判断只验证 origin 是否配置，没有验证旧提交版本和工单所需能力。目标配置与真实兼容性是两个不同检查结果。

普通 v0 登录应与工单身份分开判断：旧 [api.mjs session](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/services/xinyuzhou-api/backend/api.mjs#L195) 已有 `GET /admin/v1/product/session`，在 product 子分发前处理，返回角色及可选 access。新 [session.ts](../xyuno-business-admin/src/live/compat/v0/session.ts#L5) 接受 `superadmin/dealer/admin` 角色及允许的 access 形状。因此不能声称“固定版本不存在 session，所以 v0 普通登录必失败”。

但 [creator-peer.ts](../xyuno-backend/services/xinyuzhou-api/src/infrastructure/v0/creator-peer.ts#L20) 要求字符串身份 ID，非超管还要求租户；该独立工单身份链仍有阻断。

当前 v0 模块表为 24 项，未包含 `data-statistics`、`data-access`、`prompts`、`service-connections`、`system-info`。不在 legacy 模块范围内的入口不会挂入 v1 页面。不能因两个目标共用 UI，就把 v1 能力算成 v0 已迁移能力。

证据：[legacy-product.ts](../xyuno-business-admin/src/live/compat/v0/legacy-product.ts#L3)、[legacy-readonly.tsx](../xyuno-business-admin/src/live/compat/v0/legacy-readonly.tsx#L31)、[Vite 目标配置](../xyuno-business-admin/vite.config.ts#L51)。

当前选择应分两阶段理解：

- 管理仍运行指定旧版本的业务：选择 v0 兼容方向，保留旧业务权威，以契约缺口决定哪些流程尚不能接入。
- 管理已迁入 remake 的业务：选择 v1，由新 Client 执行实际业务变更，Business 保存审核材料、流程和决定。

这个判断不授权部署、迁库或替换旧服务，也不把版本切换视为数据迁移。

## 4. 工单创建、审核与执行闭环

### 4.1 已经存在的能力

remake 不是只有工单页面。其实现包含案卷、轮次/版本、分配与领取、检查项、决定持久化、执行和回执状态。

| 环节 | 已有实现及边界 | 证据 |
| --- | --- | --- |
| v0 来源绑定 | 档案库永久绑定 targetId / origin / management，防止串源 | [v0-source.ts](../xyuno-backend/services/xinyuzhou-api/src/data/cases/v0-source.ts#L5) |
| 同步建案 | target、tenant、旧 ID 形成案卷身份；attempt/status 和确定性事件支持重复同步幂等 | [v0-creators.ts](../xyuno-backend/services/xinyuzhou-api/src/business/cases/v0-creators.ts#L25) |
| 流程决定 | 写幂等、revision、人员权限、候选领取、转派、当前审核人/轮次和检查项门禁 | [workflows.ts](../xyuno-backend/services/xinyuzhou-api/src/business/cases/workflows.ts#L288) |
| 执行与恢复 | 先查原请求回执，再预留决定并执行；区分 applied / refused / unknown | [service.ts](../xyuno-backend/services/xinyuzhou-api/src/business/cases/service.ts#L183) |
| 终态记录 | 明确成功 completed，明确拒绝 failed，其余保留 unknown；保存 revision 与历史 | [业务 workflows](../xyuno-backend/services/xinyuzhou-api/src/business/cases/workflows.ts#L398)、[数据 workflows](../xyuno-backend/services/xinyuzhou-api/src/data/cases/workflows.ts#L273) |

决定已保存不等于旧系统已生效；请求超时不等于明确失败。未知结果必须以原身份、原请求键和原回执恢复，不能直接改成新请求重做。

### 4.2 固定旧版本的 creator 契约缺口

旧 creator 提交已有账户锁和行锁，驳回后允许重提并复用原 ID，但没有申请 attempt。旧管理审核接收 status/reason，锁定 pending 行后更新审核人并发送 `creator_reviewed` 用户事件。

旧证据：[申请提交](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/services/xinyuzhou-api/backend/product/operations.mjs#L88)、[管理审核](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/services/xinyuzhou-api/backend/product/operations.mjs#L1084)。

| 接点 | 固定旧版本 | 当前适配要求 | 结论 |
| --- | --- | --- | --- |
| actor | session 仅 role/access | 可信 id，非超管 tenant_id | 普通登录与工单身份能力不等价 |
| 申请轮次 | 驳回重提复用 ID，没有 attempt | 正整数 attempt 与版本绑定 | 旧单不能可靠隔离后一次申请 |
| 执行时比较 | status/reason 审核 | expectedAttempt 的事务内原子比较 | 适配端先读不能替代旧端原子检查 |
| 结果恢复 | 无 creator 原请求回执查询契约 | 原请求回执恢复 unknown | 固定基线不足以完成该恢复契约 |

证据：[旧路由范围与幂等](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/services/xinyuzhou-api/backend/product/operations.mjs#L587)、[新轮次与执行要求](../xyuno-backend/services/xinyuzhou-api/src/business/cases/v0-creators.ts#L25)。旧端已有 actor 锁、请求指纹、同键异内容冲突和事务内回执/审计等基础，不代表上述新增 creator 契约已存在。

历史 11 月 27 日接入验收所依赖的另行追加旧端契约未包含在指定提交，不能作为本固定旧版本直接兼容的证明。

### 4.3 建单时机与恢复限制

当前 [v0 runtime](../xyuno-backend/services/xinyuzhou-api/src/runtime/v0-creators.ts#L36) 只对 creator/report 建立适配。每次工单请求前全量分页同步，两类同步完成后才继续；非 GET 请求后再次同步。这是管理请求驱动的同步，不是用户提交事务中的持续自动投递。

- 无人访问工单时，新申请不保证及时进入 Business。
- creator 或 report 任一同步失败，会阻断该次工单读取。
- 需要单独约定可接受的建单时效，不能将“访问后能同步”描述为后台持续消费已完成。

另有恢复能力限制：[workflows.ts](../xyuno-backend/services/xinyuzhou-api/src/business/cases/workflows.ts#L401) 允许管理员在特定情形只查询其他审核人的原回执，但 v0 dispatch 的身份检查仍要求原 actor，lookup 也受该限制，可能返回 `original_actor_required`。这应作为身份授权与恢复语义待明确项，不能简单放开身份检查。

### 4.4 作品审核、客服与审核工单不能混同

旧作品发布仍有自己的 publication → review 锁序、pending 检查、审核 snapshot、素材引用、可见性和年龄分级处理，通过后更新 shared_works、增加 revision 并发送 `work_reviewed` 用户事件。证据：[旧作品审核](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/services/xinyuzhou-api/backend/product/operations.mjs#L1320)。

当前 v0 作品/客服共享页面的行适配明确 `can_open_work_order: false`、`can_create_work_order: false`，注释说明旧 API 没有 work-order links。证据：[shared-operations.ts](../xyuno-business-admin/src/live/compat/v0/shared-operations.ts#L19)。

因此：creator/report 适配不证明旧作品已进入统一审核工单；普通客服入口不等于审核决定闭环；生成内容 release 也不能替代旧作品发布动作。必须分别看其真实动作、权威执行方和用户可见结果。

### 4.5 闭环验收判据

完整闭环应能追踪：提交材料 → 同步建单 → 轮次绑定 → 分配/领取 → 检查 → 决定落库 → 权威端原子执行 → 原请求回执 → completed → 用户资格或作品状态及用户事件读回。

至少覆盖驳回重提后旧单不得批准新轮次；同键重放只有一次业务/事件/审计；同键异内容拒绝；旧端提交后断线；Business 保存结果失败；旧入口先处理；撤权；跨租户；双来源同 ID。须区分本单完成、外部已处理、未知和失败，不以统一“成功/失败”覆盖。

现有 [creator-workflows 测试源码](../xyuno-business-admin/src/tests/v0/creator-workflows.test.tsx#L33) 涉及共享决定、丢响应和目标切换；本轮没有运行这些前端测试。

## 5. 统计已经完成什么，还缺什么

### 5.1 旧系统已有统计，但口径不能直接照搬

| 旧能力 | 固定基线事实 | 审核注意点 |
| --- | --- | --- |
| 调用统计 | 请求结束记录 usage；聚合调用、结果、延迟、p95 和任务 | 尽力写入、失败吞错，随机 ID 没有请求去重 |
| 在线时长 | visit/sequence 去重、账户锁、多标签 accounted_until、北京跨日、每日 16 小时上限 | 不能与简单 presence 次数等同 |
| 在线快照 | 每分钟采集 90 秒 presence | 旧全局 running_tasks 写入每租户快照，存在口径问题 |
| DAU / duration | 期间 distinct；期间末次活跃账户的累计 total_ms | 不是每日 DAU 之和，也不是自然的期间增量时长 |
| Token/费用 | billing 保存 usage、charged、cost，缺 Token 保留 pending_usage | 旧 dashboard 没有新通用 Token 统计能力 |

旧证据：[请求 usage](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/services/xinyuzhou-api/backend/api.mjs#L1153)、[dashboard](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/services/xinyuzhou-api/backend/product/dashboard.mjs#L174)、[在线活动](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/services/xinyuzhou-api/backend/product/accounts.mjs#L359)、[定时快照](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/services/xinyuzhou-api/backend/product/service.mjs#L69)。

### 5.2 remake 已有的真实统计链

| 能力 | 当前实现 | 不能扩大的结论 |
| --- | --- | --- |
| Token 证据 | 按 tenant/user/request 关联多来源；一致 pair 才计入 | 部分、缺失、冲突不补零，不能把未知当零消耗 |
| 统计查询 | 北京 1—90 日、租户及账号范围；游标绑定身份、筛选与排行指纹，来源变化 409 | 仍须数据库和并发动态验收 |
| 内容容量 | 源表事务触发器与续跑回填；当前 owner 的逻辑字段字节、ready assets | 不是数据库磁盘大小，也不是历史每日容量快照 |
| 容量删除/未知 | 正文删除同步移除测量；未完成回填输出 unknown / ready=false | 不能将未 ready 显示为已知零 |
| 快照缓存 | 持久查询缓存与 stale 元数据，每 5 秒扫描到期视图 | 不是历史日 rollup |
| dashboard 隔离 | 按租户计任务、保留租户零样本和空全局样本、排除 demo | 不继承旧全局任务混入租户的口径 |

证据：[统计数据层](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/data-statistics.ts#L10)、[Token 判定](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/token-evidence.ts#L9)、[统计业务层](../xyuno-backend/services/xinyuzhou-api/src/business/product/data-statistics.ts#L21)、[逻辑容量](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/account-content-bytes.ts#L3)、[租户快照](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-core.ts#L54)、[缓存](../xyuno-backend/services/xinyuzhou-api/src/business/product/dashboard-snapshots.ts#L26)、[刷新](../xyuno-backend/services/xinyuzhou-api/src/runtime/dashboard-refresh.ts#L19)。

### 5.3 自动上报已部分完成，metrics 仍应单列

当前 worker 在取得唯一 WorkerLease 后启动 reporting，失租停止；runtime 每 2 秒 tick。业务层拉取设置、生产 summaries/stats、冻结 outbox 后发送并处理 checkpoints；数据层有独立 stream 锁、revision/seq、持久 cycle/cursor、租约、逐项回执和水位。

证据：[运行入口](../xyuno-backend/services/xinyuzhou-api/src/runtime/application.ts#L191)、[tick](../xyuno-backend/services/xinyuzhou-api/src/runtime/client-reporting.ts#L20)、[发送业务](../xyuno-backend/services/xinyuzhou-api/src/business/ingest/client-reporting.ts#L15)、[生产及 outbox](../xyuno-backend/services/xinyuzhou-api/src/data/ingest/client-reporting.ts#L9)。

这意味着历史记录中“自动上报尚无生产链”的判断不能完整代表当前 HEAD。但现有自动生产仅明确覆盖 `account.summary` / `account.stats`，发送 entities 与 checkpoints，未见 `users.daily` / `accounts.online` 的 metrics 自动生产发送。因此应记录为部分完成，而不是全部统计自动上报完成。

Business 侧账号在线依据上次推送的 `last_active_at` 是否在最近 5 分钟；没有 stats 时为 null。这不同于旧 90 秒 presence，推送周期过长会影响新鲜度。证据：[账号投影读取](../xyuno-backend/services/xinyuzhou-api/src/data/ingest/user-summaries.ts#L194)。

### 5.4 历史汇总、保留与恢复仍未完成验收

[统计保留备份计划](STATISTICS_RETENTION_BACKUP_PLAN.md#L3) 仍处于文档阶段，其恢复验证、汇总和只导出归档不能由现有缓存、measurements 或 outbox 替代。尤其仍须证明日汇总、小时在线、每日容量历史及修正批次的口径和重跑结果。

旧 [backup-local.mjs](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/webapp2/tools/backup-local.mjs#L25) 有 SQLite backup/integrity_check、本机单库 pg_dump、pg_restore --list 与 token 拷贝；不是全范围恢复、PITR/WAL、跨库成组和 OSS 恢复证明。

现有运行时会清理过期 day/minute metrics，不能泛称没有统计清理。保留策略应以现有行为与计划逐项核对，而不是假设所有历史原始数据永远保留。

统计完成的验收判据包括：身份/租户/时区/期间粒度与未知契约；多租户同 user/request；非零、缺失和冲突 Token；晚到对账；跨日 distinct；删除与回填；排行并发；发送未知回执、重启、失租及周期一致性；隔离恢复的实际 RPO/RTO。daily distinct 与 p95 不能简单相加得到期间结果。

## 6. 独立拆分后的接入与权威边界

### 6.1 旧系统并非完全未拆分

旧 webapp2 已支持 `WEBAPP2_BUSINESS_URL`；启用后静态边缘不创建 BusinessApi，避免第二个 scheduler。独立 xinyuzhou-api 仍使用同一业务实例服务用户 API 和 `/admin/v1`，并在业务实例中组合数据、自动 migrate 和 jobs。

证据：[webapp2 独立业务地址](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/webapp2/server.mjs#L220)、[独立 Node 服务](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/services/xinyuzhou-api/server.mjs#L30)、[业务组合与 jobs](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/services/xinyuzhou-api/backend/api.mjs#L60)。schema/search_path 隔离不是独立数据库权限或独立部署证明。

旧 Python platform 已保存平台账号、管理密钥、应用所有权、审计、套餐、APP、设备及设备密钥等权威数据；workspace SQLite 不是完整业务主库。证据：[platform_db.py](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/apps/webui/platform_db.py#L11)。旧 nginx 文件只能证明配置意图，不能证明线上实际部署状态。

### 6.2 remake 当前已有运行角色与内部通道

Client 和 Business Admin 已有独立入口，runtime 按角色创建业务实例、使用独立 DSN/端口，并要求案卷与委托凭据不同；双内部通道已存在。split 模式拒绝在线 legacy workspace 来源，要求先离线导入。

证据：[Client 入口](../xyuno-backend/services/client-server/src/main.ts#L1)、[Business 入口](../xyuno-backend/services/business-admin-server/src/main.ts#L1)、[runtime server](../xyuno-backend/services/xinyuzhou-api/src/runtime/server.ts#L38)。历史设计文档中的空 Business 或纯转发描述是实施前基线，不能据此否定当前案卷、流程和账号投影源码。

旧 Node 没有新内部 peer 所需的服务 token、委托 actor 与回执契约，不能直接把旧 URL 填成新 Business 内部 peer。参见 [旧前端与新管理接入边界](LEGACY_CLIENT_BUSINESS_ADMIN_INTEGRATION.md#L84)。

| 权威主体 | 当前应负责的数据/效果 | 不应混淆的边界 |
| --- | --- | --- |
| Client | 当前账号有效状态、业务身份映射、用户会话、业务侧 SK 映射/摘要；草稿与线上作品、社交私信、任务事件；订单、收益钱包、账本、结算提现执行；工单唯一时间线与已读 | 实际上线/隐藏/封禁/资格/领取/提现由 Client 执行，Business 通过不等于生效 |
| Business | 固定送审材料、申请轮次、证据、流程、决定、执行回执与账号投影 | 主体资料快照不是当前账号主表，不直接退款或写财务账本 |
| Service Admin | 原 platform 管理身份、角色租户权限、管理会话、APP/资源控制及平台资源 SK | 不把平台资源 SK 与 Client 业务侧身份/SK 映射笼统合并 |

依据：[数据库拆分责任](CLIENT_BUSINESS_DATABASE_SPLIT_PLAN.md#L19)、[API 归属](CLIENT_BUSINESS_API_OWNERSHIP.md#L16)。财务与最终业务幂等继续依附 Client 强事务；工单 GET 可能更新已读，不能因它是 GET 就影子执行两次。

### 6.3 两条接入路线不能合并成一次切换

| 路线 | 流量与权威 | 必须保留的判断 |
| --- | --- | --- |
| 新管理端管理旧 xyuno | 管理目标 v0 → 旧 Node 适配；旧系统仍为业务权威 | 不等于案卷/业务拆库完成；先满足固定版本契约 |
| 旧用户前端迁入 remake | 用户兼容入口 → 新 Client 同套业务服务/权威库 → Business 案卷链 | 需要业务迁移和关闭旧相关写入口；兼容层不能另写一套业务或继续写旧库 |

依据：[独立接入任务](LEGACY_CLIENT_BUSINESS_ADMIN_INTEGRATION.md#L5)。管理目标 v0、用户 API 兼容和数据迁移必须分别评估。

迁移验收还必须覆盖完整旧 PostgreSQL 对象与数据，而不只是账号导入或五类案卷回填：schema、函数、sequence、约束、部分索引、稳定 ID、精确金额、任务/事件/outbox/回执水位均有独立意义。历史缺失证据和历次申请不能补造。

全部写入者也必须纳入：嵌入 webapp2、独立 Node、旧管理入口、worker、回调和工具。旧 scheduler 冻结与唯一新 worker 的运行事实，需要动态证明；仅有角色代码或 DSN 配置不足以证明切换完成。

实际接入验收包含固定版本的 Cookie、CSRF、Origin、WebSocket、HTTP 流、上传契约；双通道租户/actor 与幂等；未知结果、相反并发决定和中断恢复。新系统产生写入后，不能直接退回旧快照，须有已验证的逆迁或前向修复路径。

依据：[接入验收与切换边界](LEGACY_CLIENT_BUSINESS_ADMIN_INTEGRATION.md#L128)、[案卷切换记录](../xyuno-backend/docs/CASE_ARCHIVE_CUTOVER.md#L20)。这些是验收条件，不代表本次已经执行迁移或恢复。

## 7. 本次审核结论的使用范围

可以据此决定近期按管理 v0 兼容旧系统、长期按 v1 承接新权威，并据契约与验收缺口划定实际完成范围。当前不能宣称固定旧版本已经全面接通、所有审核已统一工单化、统计全部完成或独立拆分已生产切换。

本报告仅提供审核结论、证据与验收边界，不包含代码实施方案。后续是否补充旧端契约、迁移用户入口、实施历史统计或切换权威，应作为独立决定；本次未作这些实施。

## 8. 管理前端接入复核补充（2026-12-07，静态）

本轮范围已明确为替换管理后台，普通用户页面沿用旧版。以下仅为当前 v0 前端与固定旧提交的静态对照，未运行浏览器或 HTTP 接入测试；不代表整个 v1 页面不存在，也不宣称审核全量验收通过。模型 provider 配置/接入改造暂缓不排除 prices 业务计价运营。

| 发现 | 当前入口证据 | 影响与边界 |
| --- | --- | --- |
| 商品/活动页面动作未完整接入 v0 | [controller.ts](../xyuno-business-admin/src/live/shared/operations/controller.ts#L259)、[shared-operations.ts](../xyuno-business-admin/src/live/compat/v0/shared-operations.ts#L25) | 现有 UI 不等于 v0 可用：页面动作受限，兼容动作仅上下架，完整新增/编辑仍缺承接 |
| 邀请、CDK、计价和邀请规则写动作不齐 | [legacy-readonly.tsx](../xyuno-business-admin/src/live/compat/v0/legacy-readonly.tsx)、[legacy-routes.ts](../xyuno-business-admin/src/live/compat/v0/legacy-routes.ts) | 注册邀请码 v0 只读，旧已有生成/暂停恢复/删除；CDK unsupported，计价/邀请规则仅 DataView。属于 v0 接入遗漏，不是断言所有目标 UI 缺失 |
| v0 作品统计入口受禁且路径未放行 | [content/controller.tsx](../xyuno-business-admin/src/live/domains/content/controller.tsx#L37)、[legacy-routes.ts](../xyuno-business-admin/src/live/compat/v0/legacy-routes.ts#L11) | 旧 AdminReviewWorkspace 有统计入口；仅按原有权限验收，受限角色原本无权不算遗漏 |
| v0 作品驳回理由缺前端必填校验 | [legacy-write-actions.tsx](../xyuno-business-admin/src/live/compat/v0/legacy-write-actions.tsx#L24) | reason 无 required/validate，旧 AdminReviewWorkspace 强制理由；仅确认前端校验遗漏，不推断后端接受空理由 |
| v0 看板自定义日期与筛选未完整传递 | [legacy-readonly.tsx](../xyuno-business-admin/src/live/compat/v0/legacy-readonly.tsx#L137)、[legacy-product.ts](../xyuno-business-admin/src/live/compat/v0/legacy-product.ts#L53) | 当前只有六档 view/range，适配仅传 view/range/push_page，custom 重置 24h；旧支持 custom、from/to、tenant_id、kind、moderation_status、tag、author、push_q |
| v0 推流权重写路径缺失 | [legacy-routes.ts](../xyuno-business-admin/src/live/compat/v0/legacy-routes.ts) | 旧已有 dashboard/push-weights，当前兼容写白名单未承接 |

旧证据：[AdminReviewWorkspace 统计入口](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/webapp2/src/components/admin/AdminReviewWorkspace.vue#L89)、[驳回校验](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/webapp2/src/components/admin/AdminReviewWorkspace.vue#L219)、[看板日期与查询](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/webapp2/src/components/admin/AdminDashboard.vue#L15)。

作品用户链接可由 [preview.tsx](../xyuno-business-admin/src/live/domains/content/preview.tsx#L82) 的 `VITE_CLIENT_APP_V0_URL` 指向旧用户端；尚无错误跳转证据，不列为 bug。上述问题纳入既有接入 TODO 对应动作，不另建平行计划。

## 9. 消息时效与状态一致性复核（只读静态）

本轮按类别确认 **10 类时效/一致性关注项：新 v0 管理端 7 类，沿用旧用户页面 3 类**；另有 1 项待实测风险。这不是 10 个已复现生产故障，也不是全仓穷尽统计。未运行实时链路或半开连接故障测试，不在本节扩展 TODO 实施范围。

| 类别 | 静态发现 | 影响与证据 |
| --- | --- | --- |
| v0-1 建单同步 | 管理请求触发同步，三个 source 串行执行，单个失败阻断全部 | 新提交未必立即建单；[v0-creators.ts](../xyuno-backend/services/xinyuzhou-api/src/runtime/v0-creators.ts#L36) 的同步调用及请求路径需联测 |
| v0-2 工作台通知 | 首次加载、active 变化或手动 refresh 触发，没有定时刷新 | 页面持续打开时新消息未必自动出现；[workbench-messages.tsx](../xyuno-business-admin/src/live/domains/workbench/workbench-messages.tsx#L34) |
| v0-3 队列/详情 | 多审核人的领取、决定等状态不主动刷新 | 可能显示旧状态；revision/锁仍保护执行，不能推断可重复审批 |
| v0-4 实时看板 | 新 v0 无 timer，旧看板每 10 秒刷新 | 本轮刷新行为遗漏；图表未删除不等于时效已齐平；[旧 AdminDashboard.vue](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/webapp2/src/components/admin/AdminDashboard.vue#L106) |
| v0-5 消息已读 | React Set 仅存内存 | 刷新/重开与跨会话已读一致性待核；[workbench-messages.tsx](../xyuno-business-admin/src/live/domains/workbench/workbench-messages.tsx#L33) |
| v0-6 历史消息 | 后端仅取 8 条，前端本地分页 | 本地翻页不等于完整历史查询；[data/cases/workflows.ts](../xyuno-backend/services/xinyuzhou-api/src/data/cases/workflows.ts#L259) |
| v0-7 执行结果 | unknown/executing 依赖人工 reconcile | 自动发现结果的时效有限，但原 key 保护必须保留；不能以自动重发替代核实 |
| 旧页-1 创作者申请 | creatorApply 未订阅审批结果，且隐藏 refresh | 停留页面可能不展示最新资格结果；[ProductHub.vue](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/webapp2/src/views/ProductHub.vue) |
| 旧页-2 财务状态 | 钱包、会员、提现页面不订阅外部变更 | 管理端处理后旧页面可能保留原显示；同上 ProductHub，须结合真实导航与读回验证 |
| 旧页-3 内容下架 | 已打开 ContentView 仅在 route/key 变化时重读 | 停留页面不主动感知下架；不据此推断服务端后续读取仍放行；[ContentView.vue](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/webapp2/src/views/ContentView.vue) |

**额外待实测风险：**旧 [product.ts](https://github.com/XiBanLTD/xyuno/blob/6b2807d962d1d7534dc5ed73b796aa715ab4e661/webapp2/src/services/product.ts#L98) 的 WS 路径未见心跳 deadline / HTTP fallback；半开连接若未触发 onclose，可能停止更新。尚未故障复现，不列为已确认 bug，也不并入上述 10 类。

不能概括为“系统完全没有实时能力”：旧 social/product 已有 WebSocket 与持久游标；新客服也有 WS，并在页面可见且非 live 时以 30 秒 HTTP 回退，包含 ready/reset/online 恢复。工作台通知、审核队列与客服会话是不同链路，客服实时能力不能替代其他页面的刷新证明。

建议核验顺序：先建单、工作台通知、多审核人队列及旧 10 秒看板刷新回归，再处理已读、历史消息、旧页面状态读回与受控回执恢复。普通用户页面继续沿用旧版，不借时效审计恢复前台迁移；必要联动缺口单列，未知结果始终保留原身份、来源及请求键。
