# 分页查询 EXPLAIN 基线（2026-12-25）

对应 `BACKEND_ARCHITECTURE_TODO.md` 的 PG16：对 PG3、PG5、PG6、PG7、PG8、PG9 跑 `EXPLAIN (ANALYZE, BUFFERS)`，据此排先后顺序。只测量。没有改 `src`，没有加迁移；PG3 的候选索引只在临时库里建一次、测完即删。

脚本：

- `xyuno-backend/services/xinyuzhou-api/tests/bench-pagination.local.ts`：PG3（业务库各表、账本）、PG5、PG6、PG9（用户审计、内容留存）。
- `xyuno-backend/services/service-admin-server/tests/bench-pagination.local.ts`：PG3（审计来源表、`gw_requests`）、PG7、PG8、PG9（审计区间）。

## 1. 建议顺序

| 序 | 项 | 理由 | 改法 | 预计收益（实测；标“推算”的除外） |
| --- | --- | --- | --- | --- |
| 1 | PG3 业务库索引，一次迁移 | 每个索引都把整表顺序扫描换成索引定位，语句不变，行为不变。`conversation_memories` 在每个生成任务构建上下文时读一次（`business/jobs/service.ts:372`）。 | 先 `conversation_memories(conversation_id,id)`、`product_collections(account_id,album_id)`、`product_collections(account_id,id)`，再其余列表类索引。`billing.entries` 在用户 2026-12-28 同意后另行加入（billing 迁移 v5，`5e050a63`）。 | 记忆 50 ms → 0.01 ms；重度账号相册列表 1,304 ms → 0.18 ms；收藏 55 ms → 0.07 ms；其余 1.6–35 ms → 0.3 ms 以内 |
| 2 | PG6 工单事件轮询 | 每个管理端 WebSocket 每秒一次，最多 64 个连接；单次 `MAX(seq)` 约 95 ms，全表顺序扫描。64 个连接同时在线约占 6 个核。 | 部分索引 `product_events(seq) WHERE kind IN (…)`，并去掉每秒一次的 `MAX(seq)`。 | `MAX` 95 ms → 5–23 ms；支持事件稀少的租户，取页 169 ms → 4.4 ms |
| 3 | PG9 用户审计 `readAuditUsers` | 每页 11 条语句各扫一遍整张审计表。150 万条时 30 天区间 18.8 s，按行数线性外推 1,500 万条约 190 s，远超交互页面可接受的时间，也会撞上读取超时（`34786a8b`）。 | 需要设计：沿用 PG4 的投影和小时预聚合思路。工作量最大，与第 1、2 项并行开始设计。 | 目标参照 PG4（100 万条明细 12–35 ms） |
| 4 | PG8 service-admin 客户端列表与 `/api/access` | 客户端列表耗时随客户端数平方增长，200 个 4.1 s，而一页只返回 20 个；`/api/access`（超级管理员）2,932 条语句。 | 代码改造：无 `status` 筛选时列表先分页再补查（有筛选要先补查，因为状态在补查里算出）；`/api/access` 改成按实体类型批量查。需等价测试。 | 200 个客户端 4,059 ms → 约 0.4 s（推算：只补查当页 20 个，按每次链路读取约 10 ms 计）；`/api/access` SQL 时间 615 ms → 1.1 ms（6 条语句，实测下界） |
| 5 | PG5 prompts 列表 | 每次列表读出全部方案文档，1,000 个约 63 MB，5,000 个约 315 MB；请求 39–44 ms → 193–252 ms。 | 租户过滤与分页下推 SQL，配 `owner_id` 表达式索引与平台方案部分索引。触及业务层与数据层边界，要拆分过滤逻辑。 | 5,000 个方案 SQL 76.8 ms → 8.8 ms，且只返回一页字段 |
| 6 | PG9 内容留存列表、service-admin 审计区间 | 线性增长但基数小：内容留存 45 万行 580 ms/页；审计区间超级管理员 366 天 838 ms，代理商 31 ms。 | 内容留存：计数与取页共用一次投影；审计区间：每页不重复聚合、谓词改写为可用索引的形式。 | 未验证，先不估 |
| 7 | PG3 service-admin 审计来源表与 `gw_requests` | 仅运营后台读，超级管理员 `/api/audit` 约 266 ms，代理商约 16 ms。 | 先决定索引放哪里（见第 6 节）。 | 125 ms → 0.06 ms；`gw_requests` 租户范围 25 ms → 0.02 ms |
| 8 | PG7 排序补 `id` 兜底 | 补列后四处查询耗时没有可测差异（≤0.2 ms）。属于确定性排序修正，不是性能项。 | 动到这些接口时顺手补。 | 无 |

第 1 项里没有排进去的索引：`billing.entries(tenant_id,user_id,id)`。普通用户和重度用户已经走 `(tenant_id,user_id,operation_id)` 唯一索引，耗时 0.05 ms 和 0.17 ms。只有“历史流水多、近期没有流水”的用户退化到 100.9 ms（计划沿主键倒序扫描 21,715 块）。该索引 57.6 MB，加在追加写的账本表上，原建议等有真实慢查询再加；用户 2026-12-28 同意后已作为 billing 迁移 v5 加入（`5e050a63`），上线时的锁影响见 [容量整改部署说明](CAPACITY_REMEDIATION_DEPLOYMENT_20261222.md)。

## 2. 机器与负载

- 机器：Apple M6，12 核，24 GiB，macOS 27.0；本机 PostgreSQL 18.3（Homebrew），回环连接，客户端和数据库在同一台机器。
- 数据库配置：`shared_buffers=128MB`、`work_mem=4MB`、`effective_cache_size=4GB`、`random_page_cost=4`。
- 测量连接：单连接串行；`max_parallel_workers_per_gather=0`、`jit=off`。目的是让结果可复现、只占一个核，不挤占同时运行的其他测试。
- 负载：测量期间另一个 agent 在跑测试。xinyuzhou-api 脚本运行 6.6 分钟，开始时 load average 为 4.3/5.8/6.6，结束时 5.7/5.8/6.3。service-admin 脚本运行 1.1 分钟，开始 4.5/5.3/6.1，结束 5.8/5.5/6.1。
- 磁盘：系统盘剩余约 16–19 GiB。业务库临时库约 3 GB，service-admin 临时库约 0.5 GB，测完删除。
- 数据全部能放进操作系统缓存，没有真实磁盘延迟。表里“读盘”指 `shared_buffers`（128 MB）未命中的块，大多来自操作系统缓存。也没有网络往返；跨主机部署时每条语句再加一次往返。

## 3. 数据规模与依据

`CAPACITY_TARGETS_20261221.md` 给出的数字：

- 峰值 DAU 30,000（产品口径，可信）。
- 每日对话轮次：现行口径约 17 万，设计值约 105 万。人均每月 17.2 轮。
- 审计记录每日增量 50 万–320 万行，30 天 1,500 万–9,500 万行。
- 运营管理 50 人同时在线。

文档没有给出注册账号数和各业务表行数。下面的行数是从上述数字推出的假设，规模按“中等”取：

| 表 | 行数 | 依据 |
| --- | --- | --- |
| `accounts` | 100,000 | 取 DAU 上限的 3.3 倍（DAU/注册账号 ≈ 30%），假设 |
| `personas` / `shared_works`（作品发布）/ `product_albums` / `product_collections` | 150,200 / 60,300 / 100,050 / 600,400 | 每账号 1.5 个角色、0.6 个发布、1 个相册、6 个收藏，假设 |
| `conversation_memories` / `conversation_saves` | 1,000,300 / 100,100 | 150,000 个会话，每会话约 6.7 条记忆；会话数设为账号数的 1.5 倍，假设 |
| `product_orders` / `product_tickets`（含 120,000 条消息）/ `product_reports` / `product_invites` | 120,000 / 30,000 / 20,000 / 60,000 | 每账号 1.2 个订单、0.3 个工单、0.2 个举报，60% 的账号有邀请人，假设 |
| `product_threads`（含 200,600 个成员、600,000 条消息） | 100,300 | 每账号一个线程，假设 |
| `billing.entries` | 1,500,000 | 按现行口径每月人均 17.2 轮、每轮一条流水，10 万账号一个月约 170 万条，取 150 万 |
| `product_events` | 2,000,000 | 每账号约 20 条，假设；支持类事件占 1/199 |
| `security_audit_records` | 1,500,000 | 容量文档下限 50 万行/日的 30 天为 1,500 万；实测取其 1/10，结果按行数线性外推 |
| `content_provenance_records` / 图片 `assets` | 300,000 / 150,000 | 现行口径约 2 天的生成量，假设 |
| `prompt_schemes` | 1,000，放大到 5,000 | 40 个代理商各 24 个方案，加 40 个平台方案；每个文档约 63 KB（草稿加 3 个已发布版本，每个快照 8 个章节），可能比线上偏大 |
| service-admin：代理商 / 应用 / 设备 | 50 / 150 / 2,500 | 假设；`access_audit` 300,000（366 天）、`sync_jobs` 60,000、`voice_registrations` 20,000、`voice_deletions` 5,000、`voice_previews` 150,000、`gw_requests` 1,000,000（30 天、50 个租户、2,500 个用户）、`admin_sessions` 50,000 |
| service-admin：服务连接客户端 | 50 / 100 / 200 | 每个客户端 2 条链路、2 个证书（约 4 KB PEM）、3 次诊断；一个环境每个方向一条连接，状态随客户端增长 |

带“重度”变体的查询同时测了普通和重度两种。重度账号 `a0`、重度用户 `u0`（5 万条流水，每 30 条里 1 条）、历史多近期无流水的用户 `ustale`（5,000 条，全在表最早 10%）的行散布在整个主键范围内，不集中在表头或表尾。

## 4. 方法

- 数据库：xinyuzhou-api 用 `tests/helpers/case-split-postgres.ts` 的临时库（回环），schema 由各自迁移建表：核心、账本、产品、邮件、会话、控制（`migrateComponent`）与案卷（`migrateCaseSchema`）。service-admin 用 `tests/helpers/postgres.ts`，`001`、`006`–`009` 迁移建管理会话和服务连接表。
- service-admin 的 Python 控制面表（`accounts`、`access_audit`、`devices`、`device_keys` 等）和 C++ 网关的 `gw_requests` 没有 TS 迁移，也没有可用的 Python 环境。脚本按参考源码 `xyuno/apps/webui/access.py`、`tenancy.py`、`voices.py`、`voice_preview.py`、`storage.py` 和 `xyuno/apps/gateway/migrations/001_initial.sql` 的 DDL 建表（`INTEGER` 改 `BIGINT`，与 `platform_db.py` 的翻译一致）。
- 语句来源：原生 SQL 取自仓储原文；drizzle 构造的简单 select 按代码改写成等价 SQL；PG5、PG9、PG8 跑真实的服务和仓储类，捕获它们实际执行的每条语句再做 EXPLAIN。表中写明来源 `文件:行`。
- 度量：每条语句预热 1 次，再取 5 次 `EXPLAIN (ANALYZE, BUFFERS, SERIALIZE TEXT, FORMAT JSON)` 的中位数（PG9 的整页语句取 2–3 次）。耗时为 `Execution Time` 加序列化时间。块数为 `Shared Hit` 加 `Shared Read`。
- PG3 候选索引：对每个候选索引 `CREATE INDEX`，`ANALYZE` 该表，重测，再 `DROP INDEX`；同一组有多个候选时逐个累加测量。记录索引大小和建索引耗时。

## 5. 结果

### 5.1 PG3 业务库索引

“滤”为顺序扫描过滤掉的行数。块数为总访问块。

| 候选索引（大小，建索引耗时） | 语句（来源） | 现状 | 加索引后 |
| --- | --- | --- | --- |
| `product_ticket_messages(ticket_id)`（1.4 MB，0.1 s） | 工单消息（`product-operations.ts:121`，`product-operations-admin.ts:325`） | 7.1 ms，4,800 块，顺序扫描（滤 119,996） | 0.01 ms，6 块 |
| `personas(account_id,id)`（5.7 MB，0.2 s） | 角色列表，普通账号（`personas.ts:11`） | 17.3 ms，4,835 块，顺序扫描（滤 150,198）+排序 | 0.01 ms，5 块 |
| 同上 | 重度账号 a0（200 个） | 3.7 ms，1,522 块，沿主键扫描 | 0.04 ms |
| `shared_works(account_id,id)`（2.3 MB，0.1 s） | 作品发布目录，普通账号（`resources.ts:16`） | 6.5 ms，1,471 块，顺序扫描（滤 60,299） | 0.01 ms，4 块 |
| 同上 | 重度账号 a0（300 个） | 0.64 ms，396 块 | 0.05 ms |
| `conversation_memories(conversation_id,id)`（38.1 MB，1.6 s） | 记忆列表（`conversations.ts:165`） | 52.6 ms，26,303 块，顺序扫描（滤 1,000,293） | 0.01 ms，10 块 |
| 同上 | 启用的记忆，每个生成任务一次（`jobs.ts:128`，`business/jobs/service.ts:372`） | 50.1 ms，26,303 块，顺序扫描 | 0.01 ms，10 块 |
| 同上 | 重度会话 c0（300 条） | 54.9 ms | 0.25 ms，18 块 |
| `conversation_saves(conversation_id,created_at DESC,id DESC)`（4.8 MB，0.2 s） | 存档列表（`conversations.ts:197`） | 9.8 ms，7,700 块，顺序扫描（滤 100,098）+排序 | 0.01 ms，5 块 |
| 同上 | 存档计数（`conversations.ts:216`） | 11.9 ms，7,700 块 | 0.02 ms，4 块 |
| `product_albums(account_id,id)`（3.9 MB，0.1 s） | 相册列表，普通账号（`product-library.ts:108`） | 34.2 ms，6,340 块 | 24.2 ms（相册表不再顺序扫描，收藏计数子查询仍顺序扫描） |
| `product_collections(account_id,album_id)`（7.7 MB，0.6 s），在上一条之后累加 | 同上 | 24.2 ms | 0.01 ms，7 块 |
| 同上 | 相册列表，重度账号 a0（50 个相册，每个相册一次计数子查询） | 1,304 ms，267,001 块，收藏表顺序扫描 50 次（共滤 30,019,600 行）；加相册索引后仍 1,164 ms | 加收藏索引后 0.18 ms，155 块 |
| `product_collections(account_id,id)`（22.8 MB，1.0 s） | 收藏列表，普通账号（`product-library.ts:155`） | 55.1 ms，5,326 块，顺序扫描（滤 600,394） | 0.07 ms，27 块 |
| 同上 | 重度账号 a0（400 个） | 1.7 ms | 0.14 ms |
| `product_orders(account_id,id)`（3.6 MB，0.2 s） | 订单列表（`product-commerce.ts:42`） | 9.6 ms，1,331 块，顺序扫描（滤 119,999） | 0.01 ms，4 块 |
| `product_tickets(account_id,id)`（0.9 MB） | 工单列表（`product-operations.ts:95`） | 2.5 ms，296 块 | 0.01 ms，3 块 |
| `product_reports(account_id,id)`（0.6 MB） | 举报列表（`product-operations.ts:76`） | 1.6 ms，283 块 | 0.00 ms，3 块 |
| `product_thread_members(account_id)`（3.9 MB，0.3 s） | 线程列表，普通账号（`product-social.ts:235`） | 7.7 ms，1,515 块，成员表顺序扫描（滤 200,598） | 0.07 ms，45 块 |
| 同上 | 重度账号 a0（300 个线程） | 0.53 ms | 0.62 ms（无变化，计划已按线程主键走索引） |
| `product_invites(inviter_id)`（0.5 MB） | 邀请人数（`product-commerce.ts:205`），普通 / 重度邀请人 | 2.1 ms / 2.0 ms，顺序扫描 | 0.01 ms / 0.09 ms |
| 同上 | 被邀请人列表，重度邀请人（`product-commerce.ts:217`） | 0.08 ms | 0.10 ms（无变化） |
| `billing.entries(tenant_id,user_id,id)`（57.6 MB，2.2 s） | 账本流水，普通用户（`billing.ts:49`） | 0.05 ms，18 块（走 `(tenant_id,user_id,operation_id)` 唯一索引） | 0.03 ms |
| 同上 | 重度用户 u0（50,000 条） | 0.17 ms，28 块 | 0.10 ms |
| 同上 | 历史多近期无流水的用户 ustale | 100.9 ms，21,715 块，沿主键倒序扫描 | 0.10 ms，24 块 |

观察：

- 14 个候选索引里，13 个在至少一条语句上把顺序扫描换成索引定位。`billing.entries` 只对 ustale 一类用户有收益。`thread_members` 的重度账号和邀请人列表本来就走索引，没有变化。
- `product_albums(account_id,id)` 单独几乎没有收益。相册列表慢在对 `product_collections` 的相关子查询：现有的 `(account_id,publication_id)`、`(account_id,work_id)` 是部分唯一索引，谓词 `publication_id IS NOT NULL` 不被 `account_id=… AND album_id=…` 蕴含，计划用不上，每个相册一次整表扫描。真正起作用的是 `product_collections(account_id,album_id)`。
- PG3 里的 `memories` 表没有账号列，只能按 `conversation_id`；上表测的是 `(conversation_id,id)`。
- 索引体积合计约 154 MB：`billing.entries` 57.6 MB，`conversation_memories` 38.1 MB，`product_collections(account_id,id)` 22.8 MB，其余 11 个合计约 35 MB。不含 `billing.entries` 为 96 MB。

### 5.2 PG3 service-admin 审计来源表与 `gw_requests`

PG3 所列索引 `created_at`；另测一个 PG3 未列的补充候选 `(owner,created_at DESC,id DESC)`（`owner` 为 `actor_id` 或 `creator_id`）。每个表测两个范围：超级管理员（无过滤）和代理商 dealer7（`audit-repository.ts:32`，`ORDER BY created_at DESC,id DESC LIMIT 100`）。

| 表（行数） | 范围 | 现状 | `created_at`（大小，建耗时） | 补充 `(owner,created_at DESC,id DESC)` |
| --- | --- | --- | --- | --- |
| `access_audit`（300,000） | 超级管理员 | 125.2 ms，3,087 块，顺序扫描+top-N 排序 | 0.06 ms（11.6 MB，0.9 s） | 0.07 ms（16.9 MB） |
| 同上 | dealer7 | 9.1 ms，顺序扫描（滤 294,000） | 0.24 ms，79 块 | 0.04 ms，54 块 |
| `sync_jobs`（60,000） | 超级管理员 / dealer7 | 50.4 ms / 3.5 ms | 0.10 / 0.43 ms（2.3 MB） | 0.12 / 0.09 ms（3.4 MB） |
| `voice_registrations`（20,000） | 超级管理员 / dealer7 | 18.0 ms / 1.2 ms | 0.13 / 0.35 ms（0.8 MB） | 0.11 / 0.09 ms（1.1 MB） |
| `voice_deletions`（5,000） | 超级管理员 / dealer7 | 2.5 ms / 0.26 ms | 0.08 / 0.21 ms（0.2 MB） | 0.08 / 0.07 ms（0.3 MB） |
| `voice_previews`（150,000） | 超级管理员 / dealer7 | 70.3 ms / 2.0 ms | 0.06 / 0.29 ms（5.8 MB） | 0.07 / 0.04 ms（8.5 MB） |
| `public.gw_requests`（1,000,000，`audit-repository.ts:37`） | 租户范围 | 25.2 ms，20,191 块，沿主键扫描 | `(tenant_id,created_at)` 0.02 ms，15 块（37.2 MB，0.8 s） | `(tenant_id,created_at DESC,id DESC,user_id DESC)` 0.01 ms（62.9 MB） |
| 同上 | 设备范围 | 0.01 ms | 无变化 | 无变化 |

观察：

- 超级管理员打开 `/api/audit` 要跑 5 条审计来源语句，合计约 266 ms；代理商约 16 ms。加 `created_at` 索引后合计都在 1 ms 内。
- 代理商范围下，单独的 `created_at` 索引（0.21–0.43 ms）比带 `owner` 的复合索引（0.04–0.09 ms）慢约 5 倍，仍远小于现状。
- `voice_registrations` 的语句在选择列表里对每一行做 `voice_uploads` 子查询（此处该表为空，计划是 20,000 次顺序扫描）。

### 5.3 PG5 prompts 列表

真实 `PromptsService.read`（`business/prompts/service.ts:91-94`）加 `PgPromptRepository`，第 1 页、每页 20 条。该路径执行一条 SQL：`SELECT document FROM business_prompt.prompt_schemes ORDER BY id`，读出所有租户的全部文档，在 Node 里过滤、排序、分页。

| 方案数（文档总量） | 角色 | 整个请求 | 唯一一条 SQL（含序列化） | 返回 / 可见总数 |
| --- | --- | --- | --- | --- |
| 1,000（63 MB） | 代理商 tenant-7 | 43.5 ms | 40.8 ms，序列化输出 61,608 kB | 20 / 65 |
| 同上 | 超级管理员 | 39.4 ms | 39.2 ms | 20 / 40 |
| 5,000（315 MB） | 代理商 tenant-7 | 193.1 ms | 207.2 ms，输出 308,055 kB | 20 / 325 |
| 同上 | 超级管理员 | 251.6 ms | 195.9 ms | 20 / 200 |

候选改法的估算（语义未与服务逐项对照）：租户过滤、排序、分页下推到 SQL，只取一页字段。

| 方案数 | 下推语句（页） | 加 `((document->>'owner_id'))` 索引和平台方案部分索引 `(id) WHERE document->>'owner_id' IS NULL` 后 |
| --- | --- | --- |
| 1,000 | 12.0 ms，7,024 块，顺序扫描 | 1.8 ms，906 块 |
| 5,000 | 76.8 ms，35,154 块，顺序扫描 | 8.8 ms，4,604 块 |

没有索引时下推仍顺序扫描，因为要逐个解开 TOAST 里的文档读取 `owner_id`；两个索引才把读取量降下来。`prompt_schemes` 表没有 `owner_id` 列，只能走 jsonb 表达式索引。

### 5.4 PG6 工单事件轮询

语句：`product-operations-admin.ts:73-76` 的 `supportEvents`，每次轮询执行两条：游标 `MAX(e.seq)`（连 `accounts` 做租户过滤）和 `e.seq>after ORDER BY e.seq LIMIT 1001`。轮询间隔 1 s（`support-socket.ts:64`），连接数上限 64（`support-socket.ts:84`）。测试数据 2,000,000 条事件，其中支持类事件约 7,500 条。

| 状态 | 范围 | `MAX(seq)` | 取页（`after`＝当前游标） |
| --- | --- | --- | --- |
| 现状 | 超级管理员 | 98.3 ms，18,949 块，`product_events` 顺序扫描（滤 1,992,455） | 0.01 ms，4 块 |
| 现状 | 常规租户 t1 | 93.4 ms，20,858 块，顺序扫描 | 0.02 ms，11 块 |
| 现状 | 支持事件稀少的租户 t3（最近一次在序号约 5,000 处） | 95.3 ms，顺序扫描 | 168.8 ms，54,298 块，`accounts` 索引扫描 7,521 次 |
| 部分索引 `product_events(seq) WHERE kind IN ('support_ticket_changed','support_reply')`（0.18 MB，建 59 ms） | 超级管理员 | 23.4 ms，8,045 块 | 0.00 ms |
| 同上 | t1 | 5.0 ms，9,862 块 | 0.01 ms |
| 同上 | t3 | 4.8 ms，9,862 块 | 4.4 ms，9,838 块 |

- 现状下 `MAX` 在每个连接每秒执行一次：64 个连接同时在线约 6 个核（64 × 98 ms）。加部分索引后仍要对全部支持事件逐个连 `accounts`，超级管理员 23.4 ms。
- 去掉每次轮询的 `MAX`（只在握手和 `reset` 时取游标）后，常态只剩取页语句。
- 稀少租户的取页语句在没有索引时是最坏情形：每秒顺序扫描游标之后的全部事件。

### 5.5 PG7 排序补 `id`

每处测“现状”和“补 `,id`”两种写法。

| 语句 | 现状 | 补 id |
| --- | --- | --- |
| `service_connection_assets`（clients、assets 列表，`data/service-connections.ts:25`），600 行 | 0.03 ms，顺序扫描+排序 | 0.03 ms |
| `admin_sessions`（`admin-auth.ts:298`），dealer7，已有索引 `(account_id,created_at DESC)` | 0.04 ms，索引扫描 | 0.04 ms，Incremental Sort |
| `voice_deletions`（`voices-repository.ts:49`），dealer7，5,000 行 | 0.24 ms | 0.23 ms |
| `voice_deletions`，超级管理员 | 1.1 ms | 0.89 ms |

补 `id` 没有可测的耗时变化。

### 5.6 PG8 逐行补查

**`/api/access`**（`application-access-read.ts:12-23` 对每个应用、设备、账号逐个补查）：

| 范围 | 数据量 | 语句数 | SQL 时间 | 整个请求 | 批量下界（6 条 `ANY` 语句） |
| --- | --- | --- | --- | --- | --- |
| 超级管理员 | 150 个应用、2,375 台设备、51 个账号 | 2,932 | 615 ms | 618 ms | 1.1 ms |
| 代理商 dealer7 | 3 个应用、47 台设备 | 63 | 14 ms | 13 ms | 0.3 ms |

其中设备密钥 `device_keys` 逐台补查 2,375 条，占 SQL 时间 580 ms。回环下每条语句约 0.2 ms；跨主机时每条再加一次往返，2,932 条在 1 ms 往返下多约 3 s。

**客户端列表 `service-connections/clients`**（`connection-clients.ts:155`）：真实 `ConnectionClients.read` 配 `ServiceConnections`（`clientFacade` 已接线，与线上一致）。列表先对全部客户端逐个 `refresh`，再过滤、分页；一页 20 条也要全部补查。

| 客户端数 | 语句数 | 事务数 | SQL 时间 | 整个请求 | 资产状态占用 |
| --- | --- | --- | --- | --- | --- |
| 50 | 1,104 | 251 | 181 ms | 250 ms | 0.26 MB |
| 100 | 2,204 | 501 | 662 ms | 919 ms | 0.52 MB |
| 200 | 4,404 | 1,001 | 2,530 ms | 4,059 ms | 1.03 MB |
| 100（证书签发能力已配置） | 3,204 | 701 | 804 ms | 1,093 ms | 0.52 MB |

- 语句数、事务数随客户端数线性增长（每个客户端约 22 条、5 个事务，每个事务先取同一把 `pg_advisory_xact_lock`），耗时却是平方增长：每个客户端两条链路各调一次 `ServiceConnections.read`（`connection-clients.ts:280`），后者每次先执行 `syncRegistry()`（`service-connections.ts:150,316`），在一个事务里读出全部资产。
- 另外 `data/service-connections.ts:28,77` 的 `WHERE id::text=$1` 让 `uuid` 主键用不上；资产表只有几百行时不显著。

### 5.7 PG9 重复聚合

**用户审计 `readAuditUsers`**（`data/security-audit/users.ts:66-84`），真实函数，超级管理员，第 1 页 20 个用户，`security_audit_records` 1,499,930 行：

| 区间 | 区间内记录 | 整个请求 | 语句数 |
| --- | --- | --- | --- |
| 7 天 | 349,935 | 6.1 s | 15 |
| 30 天 | 1,499,814 | 18.8 s | 15 |

30 天下 11 条语句各顺序扫描整张表（90,074 块，约 704 MB），其中 7 条各 0.9–4.3 s：

| 语句 | 30 天耗时 |
| --- | --- |
| `activity` 每日统计，已关联过滤 | 4,272 ms |
| `summaryActivity` 每日统计 | 3,542 ms |
| `activity` 每日统计，全部 | 3,846 ms |
| 用户分组取页 | 3,781 ms |
| 周期汇总（`sourceStats` 计数） | 3,286 ms |
| `summaryActivity` 两周对比窗口 | 2,934 ms |
| `activity` 阶段统计（全部 / 已关联） | 907 ms / 349 ms |
| 用户总数 | 325 ms |
| 标签取页、发布审核状态、近期未关联 | 156 ms、133 ms、0 ms |

7 天和 30 天都是整表顺序扫描：规划器没有选 `request_time` 索引。按行数线性外推，1,500 万条（容量文档下限）约 190 s，9,500 万条约 20 分钟，均未计入缓存放不下后的磁盘读取。

**内容留存列表**（`data/content-provenance/repository.ts:102` `list`，真实 `PgProvenanceStore`），450,000 行（300,000 条记录加 150,000 张图片）：

| 场景 | 整个请求 | 计数语句 | 取页语句 |
| --- | --- | --- | --- |
| 无筛选，第 1 页 | 580 ms | 406 ms | 529 ms |
| 日期筛选 7 天（107,308 条），第 1 页 | 267 ms | 150 ms | 128 ms |
| 无筛选，第 400 页 | 795 ms | 415 ms | 490 ms |

计数和取页各自把全部行投影一遍（150,000 次图片 `LATERAL … LIMIT 1`），第 400 页也不比第 1 页便宜。

**审计区间**（service-admin，`audit-range.ts:86,167`，每页请求先 `aggregate` 再 `page`）：

| 场景 | 区间内记录 | 整个请求 | 两条语句 |
| --- | --- | --- | --- |
| 超级管理员，30 天，第 1 页 | 43,115 | 150 ms | 140 ms + 129 ms |
| 超级管理员，366 天，第 1 页 | 534,264 | 838 ms | 712 ms + 627 ms |
| 代理商 dealer7，30 天 | 864 | 23 ms | 17 ms + 18 ms |
| 代理商 dealer7，366 天 | 10,687 | 31 ms | 29 ms + 27 ms |
| 超级管理员，30 天，汇总模式（含对比期） | 43,115 | 197 ms | 135 ms + 145 ms |

五张来源表每次都整表顺序扫描。范围谓词是 `NULLIF(created_at::text,'')::timestamptz >= …`，`created_at` 是文本列，PG3 列出的 `created_at` 索引对它无效：加索引前后 52.4 ms → 53.5 ms，仍顺序扫描。

## 6. 排序依据

- 先做收益确定、风险最低的：第 1、2 项只加索引或加索引加小改动，不改业务流程。
- 频率比单次耗时更重要。记忆查询每个生成任务一次，容量文档设计值 35 轮/秒下单条 50 ms 约 1.75 个核；该速率属于 V4 节点，v1 client 角色自身的轮次速率容量文档没有给出。（2026-12-29 方向变更：不做 V4 接入，由 v1 取代 V4，这 35 轮/秒会落在 v1 Client 与 worker 上，记忆查询的优先级应按此上调，见 [差距清单](V4_FEATURES_ON_V1_GAP_20261229.md)。）工单轮询的频率由连接数决定，与业务量无关。
- 第 3 项耗时最大但改造最重，需要先出设计，因此与前两项并行启动。
- 第 4、5 项只影响运营后台，请求量低，但每次耗时已到秒级或读取几百 MB；改法是重构查询，要求等价测试，排在索引之后。
- service-admin 审计来源表的索引放在哪里需要先定：`platform.*` 表由原 Python 控制面建表，现在由 `service-admin-server` 重写接管，可以由 service-admin 迁移添加；`public.gw_requests` 是 C++ 网关的表，C++ 保持不动，只能请求网关侧迁移。

## 7. 复跑

```sh
# xinyuzhou-api：PG3、PG5、PG6、PG9；约 7 分钟，临时库约 3.6 GB，结束时自动删除
cd xyuno-backend/services/xinyuzhou-api
env XYUNO_CASE_TEST_LOOPBACK=1 bun run tests/bench-pagination.local.ts
# 只跑部分项：ONLY=pg3,pg6；缩放数据：SCALE=0.5；留库调试：BENCH_KEEP=1（用完手动 DROP DATABASE）

# service-admin：PG3（审计来源表、gw_requests）、PG7、PG8、PG9；约 1 分钟
cd xyuno-backend/services/service-admin-server
env XINYUZHOU_TEST_PG_BIN=/opt/homebrew/bin XINYUZHOU_TEST_PG_LOOPBACK=1 bun run tests/bench-pagination.local.ts
# LARGE=1 使用 200 个代理商、600 个应用、10,000 台设备
```

结果 JSON 写到 `.runtime/pagination-bench/`，每次测量的计划要点（扫描方式、排序方式与是否落盘、最大循环次数、块数）都在里面。
