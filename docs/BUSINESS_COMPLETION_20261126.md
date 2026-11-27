# 业务能力补齐记录

日期：2026-11-26。状态：本地业务能力补齐与定向验证；API v0 尚未实现，未部署生产。

本轮先补齐接入盘点发现的业务能力，再实施旧前端兼容入口。现有新 Client 公共 API 保留，新增能力由共享业务层承接。已核对用户本地实际运行目录并按原 dev 模式刷新服务，HTTP/API 与热更新源码已读取本次改动；未做浏览器视觉全量验收。

接入和回滚方案见[旧前端接入方案](LEGACY_CLIENT_BUSINESS_ADMIN_INTEGRATION.md)，逐方法映射见[API v0 路由盘点](API_V0_ROUTE_INVENTORY.md)。

## 1 看板与统计

已在真实后端与管理界面补齐以下能力：

| 能力 | 本轮结果 | 语义与边界 |
| --- | --- | --- |
| 3 天与 15 天看板周期 | 支持 `3d`、`15d`，与原周期共同工作 | 分别为 72、360 小时；不能只增加前端选项 |
| 自定义看板范围 | 服务端上限由 90 天对齐为 92 天 | 保留日期有效性、起止顺序和范围错误处理 |
| 账号列表与导出 | 查询投影精简为所需 `display.name` | 详情仍保留所需头像等资料，不为列表搬运完整 display |
| 热门卡片浏览榜 | 真实返回 `cards_top` | 只计算带 `publication_id` 的 `work_view`，按事件计数，不作访问人数去重；没有归属 ID 的旧事件不猜配 |
| 热门卡片使用榜 | 真实返回 `cards_top_by_usage` | 基于有效 user 消息；优先 publication_id，缺失时只在 source 能唯一归属一个发布记录时计入，歧义不分摊 |
| Top 10 界面与缓存 | 支持浏览／使用两榜，更新快照缓存版本 | 不能把旧缓存缺字段当作新统计；演示数据没有浏览事件时显示未采集，不伪造浏览量 |

实现依据：[看板业务](../xyuno-backend/services/xinyuzhou-api/src/business/product/dashboard.ts)、[快照缓存](../xyuno-backend/services/xinyuzhou-api/src/business/product/dashboard-snapshots.ts)、[看板查询](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-dashboard.ts)、[账号查询](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-accounts.ts)、[看板界面](../xyuno-business-admin/src/live/dashboard-views.tsx)。

已确认的定向结果：后端 build 通过；`dashboard-cards.integration.mjs`、`product-accounts.integration.mjs`、`product-dashboard-window.test.mjs`、`product-dashboard.integration.mjs` 在临时 PostgreSQL 合计 21/21 通过。前端 typecheck 与 dashboard-cards、overview-comparison 等定向测试 16/16 通过，diff check 通过。该结果验证统计与界面逻辑，不代表生产历史数据已补采或目标环境已发布。

## 2 Client 工作区与账号同步

| 能力 | 已实现行为 | 保护条件 |
| --- | --- | --- |
| 草稿分片读取 | `GET /api/v1/me/drafts` 接受重复 key，最多 32 个、每个最多 200 字符；返回当前账号 revision 和选中的自有草稿 | 不读取其他账号草稿 |
| 草稿增量更新 | `PATCH /api/v1/me/preferences` 接受可选 `draft_changes:{set,remove}`，先 remove 再 set，返回目录 preferences | 同事务 lockAccount 与 revision；delta 模式须省略 `library.drafts`，保留未加载草稿，拒绝 `directory:true` 占位写入；无 delta 时原完整协议不变 |
| 账号目录 | `GET /api/v1/me?view=directory` 返回导航元数据和 directory 占位 | 与草稿懒加载配套，不把占位当完整内容保存 |
| 作品与会话目录 | works、conversations、publications 的 `view=directory` 走 SQL 投影 | works 仅卡片字段；conversations 仅一条 recent message、summary 为 null、不带任务 result/error |
| 审核目录 | `GET /api/v1/creator/reviews?view=directory` 仅返回审核目录 | 不带 snapshot；完整详情保持独立查询语义 |
| 账号持续发现 | 使用现有 Client 内部账号列表，每页 100 条；整页 observe 排队成功后才保存 cursor，末页回空 cursor 开始新轮 | 迁移 0015 增加 `account_discovery(source,cursor,updated_at)`；重启与失败重放幂等，可发现后续新注册 |
| 账号资料收敛 | 按 account_revision 与 synced_at 防止旧读取覆盖新副本，更新昵称和状态 | 分页缺席不推断硬删除，ingest tombstone 不被发现轮询复活 |

实现依据：[工作区目录](../xyuno-backend/services/xinyuzhou-api/src/business/accounts/workspace-directory.ts)、[账号服务](../xyuno-backend/services/xinyuzhou-api/src/business/accounts/service.ts)、[目录 SQL 投影](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/directory-projection.ts)、[账号发现](../xyuno-backend/services/xinyuzhou-api/src/business/ingest/account-discovery.ts)、[迁移 0015](../xyuno-backend/services/xinyuzhou-api/backend/migrations/business/0015-account-discovery.sql)。

隔离临时 PostgreSQL 本批合计 5/5 通过：账号发现 1 项、目录／草稿 2 项、权限／筛选 2 项。不能将这些子项再次累加为额外测试。API v0 路由尚未创建，业务测试不等于旧浏览器已经接通。

## 3 管理端查询与权限

模型价格读取与写入均恢复为仅 `superadmin`；在 adminHandle 前置校验，防止旧幂等回放绕过权限。工单 UI 的 `tenant_id` 不再只限演示模式，API 与业务查询贯通 scope：超管可筛选，租户操作员不能跨租户；旧 tickets API 同样应用租户过滤。两项定向测试通过，已计入第 2 节的 5/5。

账号本地历史详情已恢复分页：同步首次按 Client 原有 `before/next_day` 协议逐页拉取，每页最多 90 日；后续刷新最近 90 日，遇到已缓存覆盖边界时复用完整旧历史。本地详情按 `before` 返回最多 90 条和 `next_day`，管理页面不直接跨库读取 Client。异常游标使同步失败并保留已有副本，不能以截断历史伪装成功。

历史测试 3 项通过，覆盖 200 日数据分三页、二次同步仅一请求，以及权限、非法日期和错误游标。

账号深搜的 `422 deep_search_unavailable` 是原设计预留边界，并非本轮发现的旧功能漏迁。不把它列作必须补齐的迁移缺口；如将来启用深搜，需独立确定跨数据源查询语义和权限。

## 4 公开法律文本

新增 `GET /api/v1/legal`，无需用户凭据，也不依赖数据库 ready。返回版本 `2026-11-01-internal-test-1` 的完整法律文本，与旧 `webapp/src/data/legal.json` 及新 `legacy/public/legal.json` 内容一致。配置未知版本时返回 503，不把旧正文重标为新版本。

HTTP 定向测试 3 项通过：全文哈希及 192 段一致、无认证读取、错误方法 405、未知版本 503，以及管理侧该路由为 404。实现见[公开路由](../xyuno-backend/services/xinyuzhou-api/src/api/legal.ts)及[法律文本测试](../xyuno-backend/services/xinyuzhou-api/tests/split/public-legal.test.ts)。旧浏览器 `/webapp2/app2-api/legal` 到 API v0 的映射尚未实施。

## 5 验证与运行状态

| 项目 | 已确认状态 |
| --- | --- |
| 看板后端 PostgreSQL 定向测试 | 21 项通过 |
| 看板前端定向测试 | 16 项通过 |
| 账号发现、目录／草稿、权限／筛选 PostgreSQL 测试 | 合计 5/5：发现 1 项、目录／草稿 2 项、权限／筛选 2 项 |
| 公开法律文本 HTTP 定向测试 | 3 项通过 |
| 账号历史分页定向测试 | 3 项通过，与法律测试及原 user-summaries 回归合计 22/22；不重复累加 |
| 用户正在使用的本地服务 | 原 dev 启动器已安全 stop/dev 重启；5175 热更新模块读回含双榜、3d/15d 与真实租户筛选；18185 legal 200，18187 legal 404 |
| API v0 | 未实现，原入口映射和浏览器闭环未验收 |
| 本地数据库 | 已执行业务 schema 迁移至 15，account_discovery checkpoint 持续推进；数据目录为 `.runtime/dev-admin/pgdata` |
| 生产环境 | 未执行生产数据迁移、切换或部署 |

本地 API 已实测账号列表返回成功，工单传入不存在的 tenant_id 返回成功且 items 为空。Client legal 返回版本 `2026-11-01-internal-test-1` 的两份原文。运行进程来自本工作区，未在副本或 worktree 交付。

账号发现将本地已知账号从 839 条扩展至 1476 条：1452 条已成功同步，pending 为 0；剩余 24 条均因 Client 详情明确返回 404 而记录 `client_account_gone`。这些记录保留 failed，不自动硬删除，也不称全量同步完成；需进一步核对其上游状态。未观察到分页错误或整轮 sync failure。

最后一次修改后，法律／历史／原 user-summary 同批 22/22 已复验，check 和 diff check 通过。前述源码读回与 API 验证不代替浅深色、交互和浏览器端到端验收。

## 6 下一步

本地业务补齐与运行版本核对已完成上述范围；先核对 24 条 Client 账号不存在记录，再开展 API v0 独立入口、逐方法白名单和旧浏览器契约联调。数据迁移、案卷回执、唯一 worker、旧图片和写后回滚仍按接入方案执行，不因局部测试通过跳过。
