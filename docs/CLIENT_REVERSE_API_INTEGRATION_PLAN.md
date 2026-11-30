# Client → Business 自动接入实施方案

日期 2026-11-30。状态为待开发方案，本次仅整理文档。当前完成情况和数据用途见[接入现状](CLIENT_ADMIN_DATA_INTEGRATION_RECORD.md#2026-11-30-当前数据来源与接入清单)。

## 1. 交付范围与已有基线

目标是在现有接收协议上补齐 Client 的真实生产、发送和查询，使注册后的用户摘要、账号统计、日指标、分钟在线指标、水位和审核结果能够自动流转。已完成的本地授权配置和热同步继续复用，接口放行与人工注入成功不等于生产端已接入。

| API | 当前能力 | 本次待开发内容 |
| --- | --- | --- |
| `POST /internal/v1/case-events` | Client 案卷事务及可靠投递、Business 接收与逐事件确认已闭环 | 作为回归基线，保持原 outbox、冲突及结果未知处理 |
| `GET /internal/v1/ingest/settings` | Business 返回同步设置 | Client 启动读取、定期刷新、持久保存有效配置 |
| `POST /internal/v1/ingest/entities` | 接收 `account.summary`、`account.stats` 并按 revision 更新副本 | 真实事务入口、统计生产、持久待发记录、自动投递和历史补齐 |
| `POST /internal/v1/ingest/metrics` | 接收 `users.daily`、`accounts.online`，按节点存储并汇总 | 口径明确的聚合、稳定来源、周期发送和修订 |
| `POST /internal/v1/ingest/checkpoints` | 接收水位，管理端展示正常、滞后、阻塞、无响应 | 根据本地待发事实自动报告连续水位和积压 |
| `GET /internal/v1/case-results/:domain/:case_id` | 按案卷及轮次读取 Business 工单结果 | 有需要的 Client 案卷恢复流程主动核实，持久记录观察结果 |

六项 API 的授权目录见[服务间通信授权设计](SERVICE_COMMUNICATION_AUTHORIZATION_DESIGN.md#411-client--business-的六项授权)。公告七项 API 属于 Business → Client，保持既有链路，本方案不增加公告业务。

沿用[共享数据库设计](CLIENT_SHARED_DATABASE_DESIGN.md)的多 Client HTTP 实例共享一库、唯一后台任务约束。[SDK 设计](CLIENT_REPORTING_SDK_DESIGN.md)保留为较大范围的规划参考；本期采用当前已实现协议，不引入其中尚未落地的通用 events、`user-daily`、contract/definitions_hash 或独立库跨来源去重系统。先在当前后端内部完成小型发送器和持久队列，不以发布通用 SDK 包作为前置条件。

## 2. 权威边界与运行位置

Client 业务库仍是账号、活跃、内容、账本和执行结果的权威来源。Business 保存摘要、统计副本和案卷归档。摘要接收后触发已有 UserSync 拉取完整详情，AccountDiscovery 和管理员命令成功后的同步继续运行。旧看板继续查询 Client 现有事实和快照；本次不切换看板数据源，不将统计数值当成业务账本。

生产逻辑放在对应业务用例，通过仓储或 UnitOfWork 在原事务中写入待发事实。API 层只处理边界和 DTO，数据层只做存储。唯一 worker 使用现有 [WorkerLease](../xyuno-backend/services/xinyuzhou-api/src/runtime/worker-lease.ts)，HTTP 请求处理实例只产生事实，不各自启动全量统计调度器。网络调用必须在事务外执行。

拟新增 ingest 专用待发存储、持久版本分配和发送任务；表名与迁移编号由实现时确定。复用现有连接与运行生命周期，不把新实体、指标混入案卷事件表，不改造已完成的[案卷投递器](../xyuno-backend/services/xinyuzhou-api/src/runtime/case-delivery.ts)。

## 3. 实体生产与账号生命周期

### 3.1 必须覆盖的入口

| 入口 | 生产时点与约束 |
| --- | --- |
| 用户邮箱注册 | 在 `email.register()` 真正创建账号、保存身份和邮箱、绑定 token 及消费邀请码的本地事务内写 summary 待发记录。既有邮箱重放仅激活会话，不重复产生“新增用户”。不把外部资源分配纳入长数据库事务 |
| 首次 SK 身份建立 | 在 `identity.authenticate()` 插入或确认账号的事务内识别真实新增/资料变化。普通鉴权读取不反复上报注册 |
| 管理员建号 | 在 `email.createCustomer()` 实际创建事务内写待发记录，保持 actor、requestId、fingerprint 的既有幂等；重放返回原结果，不新增一次注册或待发事件 |
| 资料、状态及 beta 变更 | 覆盖用户资料入口和 `product/accounts.ts` 的 `editProfile`、`changeAccountStatus`、`betaAccountsWrite` 等实际写入用例；批量停用按账号 savepoint 成功产生事件，失败账号的事件随 savepoint 回滚 |
| 注销及删除 | `product/operations.ts` 的注销保留账号身份和账务键，发送正常 summary 的 `status: deactivated` 及实际清理后的字段；`betaAccountsWrite` 的真实软删除 `markDeleted` 才发送 tombstone。停用、待处理状态不转换为删除，待发记录随各自事务提交 |
| 账号累计统计 | 周期读取已提交的活跃和数据量事实，生成 `account.stats`。未知数据保留未知，统计失败不能写成零 |

入口证据见[邮箱注册与管理员建号](../xyuno-backend/services/xinyuzhou-api/src/business/auth/email.ts)、[身份建立](../xyuno-backend/services/xinyuzhou-api/src/business/auth/identity.ts)、[账号变更](../xyuno-backend/services/xinyuzhou-api/src/business/product/accounts.ts)、[运营业务](../xyuno-backend/services/xinyuzhou-api/src/business/product/operations.ts)。实现前列出用户资料及删除的全部调用点并逐项验收，不能只接后台创建入口。

### 3.2 版本、快照与历史补齐

- summary 和 stats 各有持久、单调递增的版本序列。不能直接复用 `accounts.revision`，当前状态、beta 和删除更新并非都会递增它。版本分配、冻结 payload 和待发记录与对应事实同事务提交。
- 同一实体、同一类型、同一 revision 的内容永远不变。接收方相同 revision 直接判 duplicate，不比较内容。发生新修改必须生成更高版本，超时重发使用原始 payload。
- summary 正常写入始终携带 `tenant_id`、`status`、`created_at`。可选字段缺省保留、显式 null 清空。自动发送器统一带 `schema_version: 1` 和 revision，即使接收方允许省略。
- `deleted: true` 发送 ID 和新 revision。接收方会清空个人资料和详情；仅更高 summary 版本可以恢复。删除后的旧 stats 不应恢复账号。
- 历史补齐分页扫描当前账号，保存游标并限速。每个账号在与实时生产相同的锁和版本分配规则下读取当前快照，防止旧扫描快照拿到更高版本覆盖实时变更。中断可续跑，不重置版本。
- `online_ms`、`last_active_at`、`used_data_bytes` 使用与现有账号统计相符的事实来源和单位。stats revision 独立，先到可形成只有 ID 的副本；验收最终 summary 和详情均能补齐。

当前字段与行为以[实体解析器](../xyuno-backend/services/xinyuzhou-api/src/shared/ingest.ts)和[实体存储](../xyuno-backend/services/xinyuzhou-api/src/data/ingest/user-summaries.ts)为准。

## 4. 配置、发送与失败恢复

### 4.1 同步设置

启动读取 settings，随后拟每 60 秒刷新一次。有效响应包含 `revision`、`stats_interval_minutes` 和 `batch_items`；当前间隔允许 1–1440 分钟，默认 15，批次上限 500。保存最近一次有效配置及取得时间，新 revision 后安排下一轮统计，避免每次刷新重置为立即全量运行。

设置只决定周期统计发送，不延迟账号变更的及时投递。分钟在线按分钟采样，再按配置批量发送；当配置间隔大于一分钟时仍保留每个待发送分钟桶。日指标周期产生 provisional 修订，拟在次日上海时间 00:10 完成已关闭自然日的 final 计算；迟到事实到达后仍可用更高 revision 更正，final 不代表服务端禁止修改。

临时读取失败保留最后有效配置并显示过期状态。首次读取失败且无有效配置时，账号事务继续持久记录待发事实，周期统计任务等待有效配置并告警，不伪造“已应用配置”。设置和授权是两套状态，拉取设置成功不代表其他五项已放行。[设置服务](../xyuno-backend/services/xinyuzhou-api/src/business/ingest/ingest-settings.ts)

### 4.2 待发与确认

拟采用短事务认领待发记录、事务外发送、短事务确认的过程。持久记录至少包含流、序号、实体/指标键、revision、冻结 payload、状态、尝试次数、下次尝试时间及最近错误。认领有过期时间和所有权检查，worker 重启恢复原记录；保持现有唯一 worker 丢失锁后的停止行为。

所有批量请求外层严格为 `{ "items": [...] }`，最多 500 条。按字节控制请求，entities/metrics 上限 1 MB，checkpoints 上限 256 KB。不发送旧设计里的 `batch_id`、`report_id`、`seq`、`coverage` 或 `computed_at` 等额外字段。[实体路由](../xyuno-backend/services/xinyuzhou-api/src/api/ingest/user-summaries.ts)、[指标与水位路由](../xyuno-backend/services/xinyuzhou-api/src/api/ingest/ingest-metrics.ts)

| 响应或失败 | 发送端处理 |
| --- | --- |
| `code=ok` 且逐项 `accepted` / `duplicate` | 按 results 的 index 对应原批次记录确认，不能仅看 HTTP 200 |
| `stale` | 在本发送器独占版本且版本规则成立时记为已被更新版本覆盖；异常 stale 记录原因并排查版本来源，不降低版本补发 |
| 逐项 `rejected` | 保留 reason/field，单条阻塞，其余成功项确认。修复后生成新版本，不无限重试无效原内容 |
| 回执缺项、重复 index、越界、格式错误或连接中断 | 对无法确定的项保留未确认。不得把未知结果当成功，也不重新计算旧 revision 的内容 |
| 网络超时、408、429、5xx | 原内容重试，拟指数退避加抖动，从 1 秒增加到 60 秒上限，尊重有效 Retry-After，持久保存下一次尝试时间 |
| 401 / 403 或明确撤权 | 暂停对应操作的正常发送并显示鉴权阻塞，保留积压；拟每 60 秒进行受控恢复探测，授权恢复后继续，不用高频失败请求刷屏 |
| 413 | 拆小批次，保留每项版本和内容；单条仍超限则阻塞并修复 |

接收方按项处理，metrics 单条中的多个数值也可能先写入部分后请求失败，不具备整批原子性。因此未知结果必须允许原 payload 重放。`dry_run=1` 仅用于 entities/metrics 校验，不计为正式送达，checkpoint 没有 dry-run 语义。

认证复用既有 Client → Business 连接和服务凭据，不携带管理员登录凭据或用户 SK。正式节点身份由通信节点验证后注入，发送器不得自行设置可信 peer 身份。本地直连授权快照已自动同步，撤权/恢复验收须操作 Business admin 的实际配置并观察下一次新请求，记录其真实生效时间。

## 5. 指标口径与共享库唯一来源

### 5.1 本期指标

| 指标 | 拟实现的统计定义 |
| --- | --- |
| `users.daily.dau` | 上海自然日内 `active_ms > 0` 的不同账号数，按账号归属租户分组 |
| `wau` / `mau` / `active_90d` | 以目标日为末日的 7 / 30 / 90 个自然日窗口内活跃账号并集，不能把每日 DAU 相加 |
| `new` | 对应自然日内实际创建的不同账号数，来源覆盖用户注册、首次身份创建及管理员建号，幂等重放不新增 |
| `login_users` / `logins` | 本期无完整可靠登录事实时不承诺产出，可省略或显式 null；不得用活跃次数或建号数替代 |
| `accounts.online.online` | 每个已关闭分钟中最后一份有效租户 presence 快照的 `logged_in_count`，沿用 90 秒 presence 有效窗口；不混入游客和任务数。该分钟无有效快照则未知 |

分钟指标只取明确租户的快照，不把 `tenant_id=null` 的全局汇总再次作为租户上报。`period.start` 为整分钟 ISO 时间，日桶使用 `period.date`。`fact_watermark` 为本次计算实际覆盖的事实截止时间，不能用发送时间掩盖数据延迟。版本先固定为 `metric_version: 1`；若改变统计定义，另行确定新版本及并行核对，不能在同版本悄悄改口径。

当前看板存在不同的 DAU 输出口径，详情见[现状说明](CLIENT_ADMIN_DATA_INTEGRATION_RECORD.md#dau在线和节点汇总口径)。验收将本方案与对应 SQL 的同口径结果比较，不能要求所有名为 DAU 的旧输出天然相等。在线分钟末采样、账号列表最近五分钟活跃、看板区间峰值也分别核对。[看板查询](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-dashboard.ts)、[presence 快照](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-core.ts)

### 5.2 防止共享库与切主重复累计

Business 指标键包含经验证的 `node_id`，同节点同桶用更高 revision 覆盖，跨节点按数值相加。共享库两个节点各算一份全量会双计；先由 A 上报、切主后由 B 重报同一桶也会双计。唯一 worker 只能防止并发计算，不能解决节点身份变化后的历史分项重复。

本期发布条件是同一共享数据库的指标始终从一个稳定、已登记的通信出口节点身份发送。worker 可切换执行进程，但 Business 看到的来源必须不变，版本和待发记录由共享库延续。不得伪造 `X-Xyuno-Peer-Node` 达到稳定身份，也不能把自定义 source_id 加入当前严格协议。

若环境无法保持该身份，先停止 metrics 自动发送，保留待发事实；必须在切换前制定旧节点分项迁移/对账方案，明确处理仍保留的日桶 60 天、分钟桶 7 天以及未确认请求，再开放新节点。现有 API 没有来源迁移或删除分项操作，本期不承诺无迁移自动跨节点切换。通过改 metric_version 或把所有新值发给 B 不能消除旧版本/旧节点的重复贡献。

本地直连记录来源为 `local`，只能验证单来源行为。正式验收另覆盖稳定出口下的 worker 接管，并用 A/B 两个真实已验证节点展示未治理的重复风险与阻止切换策略。[指标存储和节点合计](../xyuno-backend/services/xinyuzhou-api/src/data/ingest/ingest-metrics.ts)

## 6. 水位与审核结果

### 6.1 Checkpoint

拟使用 `account.summary`、`account.stats`、`users.daily`、`accounts.online` 四个逻辑流名，均符合现有小写名称校验。每流由唯一任务串行上报当前快照，拟每 60 秒及积压状态明显变化时发送，不为 checkpoint 自身创建递归待发流。

本期拟每流在写待发记录的同一事务内锁定流游标并分配序号，使分配随事务回滚且同流提交有序。不能直接拿 PostgreSQL sequence 的最大值充当连续水位，sequence 回滚会留空号，并发事务也可能后分配先提交。若实现选择等价方案，必须显式区分不存在的序号、尚未提交和真实未确认记录，并有对应测试。

`acked_through_seq` 是连续已最终确认的最高序号，遇到未确认或阻塞记录必须停在空洞前，不能取成功记录的最大序号。`pending` 包含阻塞记录，`blocked <= pending`；`oldest_pending_at` 和 `acked_through_occurred_at` 从本地事实计算，无对应记录时为 null。这里的序号是本地待发流序号，不加入 entities/metrics 请求体。

被 rejected 的旧记录保留原错误和 payload。修正产生更高版本记录，并明确引用被修正记录；只有同一实体/指标键的修正版本已获 accepted/duplicate，且覆盖旧记录全部内容（含 metrics 多键）后，才将旧记录标为 superseded，记录替代序号、revision 和回执证据，再重新推进连续水位。修正未确认、只覆盖部分键或替代关系无法证明时，旧空洞继续阻塞。

接收存储以 stream 为唯一键，并未按节点分开。seq 使用最大值防倒退，但积压计数仍会被后到请求覆盖。因此禁止多个发送者并发写同名流，重试时生成最新快照并串行发送，避免旧积压覆盖新状态。先完成实体/指标回执持久化，再计算水位。当前案卷 outbox 不直接映射这四个新流；如需展示案卷水位，另行定义其连续确认语义。[水位接收与状态](../xyuno-backend/services/xinyuzhou-api/src/business/ingest/ingest-metrics.ts)

### 6.2 Case result

在 Client 已知案卷仍等待结果或恢复核实时，通过 domain、case_id 和**明确的 attempt_id**查询。当前 domain 为 `review`、`creator`、`report`、`support`、`credit_grant`。省略 attempt 会读取最新轮次，恢复旧轮次时不可省略。

只把 `result_confirmed=true` 作为结果已确认标记，当前要求存在结论且 work_order.state 为 completed。HTTP 200、case_status 或有 conclusion 之一均不足以单独判断终态。404 可能是案卷尚未归档，应结合原案卷送达状态继续等待。查询待确认状态拟低频退避并持久保存下一次检查时间，最终确认后停止轮询；401/403 与其他操作采用同样撤权暂停规则。

查询返回作为观察结果保存，不能根据它再次执行发积分、账号变更、审核发布等副作用。Business → Client 既有命令、执行幂等和账本回执仍决定业务效果。应测试有结果但未 completed、旧 attempt、新 attempt 和暂未归档四种情况。[结果路由](../xyuno-backend/services/xinyuzhou-api/src/api/cases/case-results.ts)、[结果判定](../xyuno-backend/services/xinyuzhou-api/src/business/cases/workflows.ts)

## 7. 最小协议样例

以下是当前解析器允许的请求体，ID、租户和时间为示意，验收时换成隔离环境真实事实。实体/指标 revision 使用十进制字符串避免 JavaScript 精度损失。

```json
{"items":[{"type":"account.summary","schema_version":1,"entity_id":"acct_example","revision":"1","data":{"tenant_id":"tenant_example","status":"active","created_at":"2026-11-30T01:00:00.000Z","display_name":"示例用户"}},{"type":"account.stats","schema_version":1,"entity_id":"acct_example","revision":"1","data":{"online_ms":"60000","last_active_at":"2026-11-30T02:00:00.000Z","used_data_bytes":null}}]}
```

```json
{"items":[{"type":"users.daily","schema_version":1,"metric_version":1,"tenant_id":"tenant_example","period":{"grain":"day","date":"2026-11-30"},"revision":"1","status":"provisional","fact_watermark":"2026-11-30T02:00:00.000Z","data":{"dau":1,"new":1}},{"type":"accounts.online","schema_version":1,"metric_version":1,"tenant_id":"tenant_example","period":{"grain":"minute","start":"2026-11-30T02:00:00.000Z"},"revision":"1","status":"final","fact_watermark":"2026-11-30T02:00:55.000Z","data":{"online":1}}]}
```

```json
{"items":[{"stream":"account.summary","acked_through_seq":"1","acked_through_occurred_at":"2026-11-30T01:00:00.000Z","pending":0,"blocked":0,"oldest_pending_at":null}]}
```

批量成功响应使用 `{"code":"ok","data":{"results":[{"index":0,"result":"accepted"}]},"message":"成功"}` 形式；失败项附 reason 等信息，按真实索引关联，不把此单项样例当成所有批次的固定结果。完整字段边界见[实体解析器](../xyuno-backend/services/xinyuzhou-api/src/shared/ingest.ts)和[指标/水位解析器](../xyuno-backend/services/xinyuzhou-api/src/shared/ingest-metrics.ts)。

## 8. 分段开发与验收

| 阶段 | 交付物 | 必须通过的验收 |
| --- | --- | --- |
| A 配置与可靠发送基础 | settings 读取、有效配置缓存、持久待发及认领确认、授权错误状态 | 改间隔后按新 revision 生效；超时重启后原 payload 恢复；逐项失败不吞成功；撤权后新请求被拒绝，恢复放行后无需手动刷新继续 |
| B 账号摘要与统计 | 注册、SK 建号、管理员建号及修改/删除入口，stats 聚合，历史补齐 | 三种建号到 Business 账号副本可读；注册重放仅一个逻辑新增；事务/savepoint 回滚不留事件；重复/乱序/删除后旧消息正确处理；并发补齐不覆盖新资料 |
| C 日与分钟指标 | 明确口径、稳定节点、周期修订和事实水位 | 同账号同日多次活跃只计一次；跨日窗口按并集；新账号来源及重放正确；在线未知不为零；同节点同桶重试不增量；worker 接管不换来源；A→B 未治理切换被阻止 |
| D 水位 | 四流连续确认、积压与阻塞报告 | 第 2 项失败、第 3 项成功时水位不跨 2；修正项确认后有据标记 superseded；序号事务回滚/并发提交不产生假空洞；blocked 包含于 pending；重启和旧请求不会倒置状态；管理端能显示真实阻塞及恢复 |
| E 审核结果读取与整体回归 | 恢复查询、attempt 关联和观察状态 | 未归档/未完成继续等待，completed 后停止；旧轮次不会被新轮次替代；没有二次执行；现有 case-events 原事件确认及冲突保护通过回归 |

每段独立提交和记录，不把阶段 A 完成称为六 API 全量接入。接收协议测试与真实生产链路测试分别保留。最小整体场景是用户注册 → 同事务产生 summary → Client 自动发送 → Business 副本可读 → 用户活动和数据变动 → stats/metrics 自动发送 → checkpoint 前进；另测真实客服案卷自动投递和对应轮次结果查询。

本地实施先核对实际端口、进程工作目录和环境配置，使用隔离账号/租户与可控上游，不复制生产凭据。记录配置 revision、实体 revision、投递序号、回执、Business 读回值、采样水位及撤权前后请求证据，日志不输出 token、SK 或完整个人资料。仅 HTTP 注入接收端的检查不能代替上述真实注册/活动入口验证。

## 9. 灰度与回退

拟为新实体发送、指标发送和结果查询分别提供运行开关，初期在本地隔离环境验证，再按明确部署授权推进。生产前必须确认稳定指标来源、唯一 worker 和初始历史补齐容量。当前文档不授权生产部署。

回退时停止新发送调度，保留已提交待发记录、版本、游标和错误状态，继续既有账号发现/详情同步及案卷投递。恢复后延续原版本和冻结 payload。不要清空 Business 副本、重置 revision 或通过重放审核结果恢复业务副作用。指标错误先停相关发送并对账来源和桶，再以受控修订处理；不能盲目改为另一节点继续累计。
