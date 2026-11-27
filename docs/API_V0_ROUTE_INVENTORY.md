# API v0 旧用户前端路由盘点与实施顺序

日期：2026-11-26。状态：静态调用盘点与业务补齐；API v0 尚未实现，旧浏览器经 v0 的网络验收与部署尚未执行。

本轮共享业务补齐及定向验证见[业务能力补齐记录](BUSINESS_COMPLETION_20261126.md)。下表的规划 v0 路径仍非现有路由；业务端能力已补齐的条目单独更新状态，不据此宣称旧入口已接通。

旧前端主要通过 `/webapp2/api/v1/*` 调用业务后端，可在独立旧用户入口将逐项白名单映射为 `/api/v0/*`。现有新 Client `/api/v1/*` 路径和契约保持不变。大部分业务接口已有新实现可作为复用候选，原盘点发现的草稿分片、目录加载和偏好增量更新已进入本轮共享业务补齐；即使定向测试通过，仍须验证旧入口契约，不能仅替换前缀就上线。

优先补齐旧登录后的初始化和保存链路，再接会话任务、发布审批及其余用户功能。API v0 复用 Client 业务用例和权威数据，不复制领域逻辑，不把管理接口开放给旧用户。完整迁移、切换和回滚约束见[接入方案](LEGACY_CLIENT_BUSINESS_ADMIN_INTEGRATION.md)。

## 1 盘点范围与分类

本清单从旧 `webapp2/src/main.ts` → `App.vue` → hash 路由、组件及服务调用追踪，再对照旧代理和新后端分派。这里的“现用”指当前源码中静态可达的用户调用，不代表该接口已经在生产抓包验证。能力开关和用户操作仍会决定是否实际发送。

`App.vue` 优先检查 `routeAvailable`，然后由 `productPages` 选择 ProductHub；其余视图按路由族挂载。`v1023.ts` 仅开放 v1，v2、internal、deferred 及服务端进一步禁用项不能因源码存在就算当前启用。动态 ID 用 `:id` 参数化，HTTP 方法分别列出；查询参数仍须按调用证据保留。

| 分类 | 含义 | 接入处理 |
| --- | --- | --- |
| 候选复用 | 新端已有对应业务分派，尚未逐字段证明同契约 | 复用业务用例，完成参数、返回、权限、副作用和错误回归后才允许透传 |
| 明确适配 | 已发现旧前端依赖与新端行为不一致 | 在 API v0 边界转换；需要领域能力时由共享业务层补齐，不改新 API 原契约 |
| 缺失 | 未找到旧调用所需的新公共能力 | 补能力与适配入口，未补前不得开放相关功能 |
| 待验证 | 已有调用和部分承接证据，但关键参数或传输语义未确认 | 先完成契约验证，不能计作通过 |
| 条件范围 | 功能代码存在，但受版本、能力或历史分支限制 | 单独评估，不自动扩大首发白名单 |

## 2 API v0 路由规则

| 旧浏览器可见路径 | API v0 规划 | 目标与限制 |
| --- | --- | --- |
| 本文逐项列出的 `/webapp2/api/v1/<suffix>` | `/api/v0/<suffix>` | 新 Client 同业务用例；新 `/api/v1/<suffix>` 继续保留 |
| `/webapp2/app2-api/*` | 独立 `/api/v0/legacy/*` 映射，见特殊通道清单 | 不与核心业务路径碰撞，不将整个旧 edge 透传 |
| `/gateway/*` | 按通道保留或显式代理 | 不统一改写成业务 v0，不改变网关流协议 |
| `/webapp2/v1/*` | 逐项确认业务端或网关落点 | 同步响应不能擅自换成异步任务 |
| `/admin/v1/*`、`/internal/v1/*` | 不映射 | 运营管理、技术控制和服务身份不属于用户 v0 |
| 静态资源、返回的 OSS／媒体 URL | 不作为 v0 JSON 路由 | 保留原资源类型、签名和访问权限 |

旧 `appPath` 根据 Vite `BASE_URL` 拼接前缀，默认 `/webapp2`；下表采用该默认值。实际部署必须核对构建 base。查询串原样进入对应参数校验，不丢弃 `view`、`cursor`、重复 `key`、`before_seq` 等字段。v0 是服务侧边界，旧浏览器不必立即改 URL。

## 3 原阻断项与当前状态

1. **草稿按键读取已补齐**：新增 `GET /api/v1/me/drafts?key=…`，返回账号 revision 和选中的自有草稿；最多 32 个 key、每个最多 200 字符。API v0 映射和旧浏览器懒加载仍待验收。
2. **草稿增量保存已补齐**：`PATCH /api/v1/me/preferences` 支持可选 `draft_changes:{set,remove}`，同事务锁账号并检查 revision，先 remove 再 set；要求省略 `library.drafts`、拒绝目录占位，保留未加载草稿。无 delta 的完整协议保持原行为。
3. **目录投影已补齐**：账号、作品、会话、发布记录及 creator/reviews 的 `view=directory` 已承接。资源列表走 SQL 投影，会话仅一条 recent message，审核目录不带 snapshot。目录／草稿 PostgreSQL 定向 2 项通过；尚未验证旧浏览器经 v0 端到端加载。
4. **法律文本业务能力已补齐**：新增 `GET /api/v1/legal`，返回完整已知版本正文；无认证且不依赖数据库 ready，未知配置版本返回 503。3 项 HTTP 测试通过。旧 `/webapp2/app2-api/legal` → `/api/v0/legacy/legal` 的映射尚未实施，仍须与 capabilities、consent 和注册勾选版本联调。
5. **传输边界需验收**：业务事件 WS、语音 fetch 流和同步聊天不能用普通 JSON 代理验收替代；内部认证和管理路由始终不进入 v0。

这些问题先于 Top 10 等管理端展示扩展。现有目录或同名路由不能证明数据契约已满足。

## 4 业务 HTTP 路由清单

下表每行是一个方法与参数化路径。新承接列中的 `/api/v1/*` 为保留的新 Client 公共契约，源码位置用于说明已找到的实现；v0 最终应复用其业务用例，不要求通过额外 HTTP 自调用。源码简称见第 8 节。分类为“候选复用”不等于当前可以无条件转发。

| 方法 | 旧浏览器路径 | 规划 API v0 路径 | 用途与旧调用证据 | 新 Client 路径及承接证据 | 分类 | 优先级与可达性 |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/webapp2/api/v1/auth/capabilities` | `/api/v0/auth/capabilities` | AuthView:269 | `/api/v1/auth/capabilities`；auth/email.ts、router.ts:198 | 候选复用 | P0现用 |
| POST | `/webapp2/api/v1/auth/email-code` | `/api/v0/auth/email-code` | AuthView:114 | `/api/v1/auth/email-code`；auth/email.ts | 候选复用 | P0现用 |
| POST | `/webapp2/api/v1/auth/register` | `/api/v0/auth/register` | AuthView:143 action | `/api/v1/auth/register`；auth/email.ts | 候选复用 | P0注册能力控制 |
| POST | `/webapp2/api/v1/auth/login` | `/api/v0/auth/login` | AuthView:143 action | `/api/v1/auth/login`；auth/browser-sessions.ts | 候选复用 | P0现用 |
| GET | `/webapp2/api/v1/auth/session` | `/api/v0/auth/session` | store.ts session恢复、email-auth.ts | `/api/v1/auth/session`；auth/browser-sessions.ts | 候选复用 | P0现用 |
| POST | `/webapp2/api/v1/auth/exchange` | `/api/v0/auth/exchange` | store.ts:640 SK换浏览器会话 | `/api/v1/auth/exchange`；auth/browser-sessions.ts | 候选复用 | P0现用 |
| POST | `/webapp2/api/v1/auth/logout` | `/api/v0/auth/logout` | AuthView:176、store.ts | `/api/v1/auth/logout`；auth/browser-sessions.ts | 候选复用 | P0现用 |
| POST | `/webapp2/api/v1/auth/appeal` | `/api/v0/auth/appeal` | AuthView:167受限账号申诉会话 | `/api/v1/auth/appeal`；auth/browser-sessions.ts | 候选复用 | P0现用 |
| GET | `/webapp2/api/v1/platform/capabilities` | `/api/v0/platform/capabilities` | store.ts:646 browser session重写 | `/api/v1/platform/capabilities`；router.ts:234-254 application capabilities | 候选复用 | P0现用 |
| GET | `/webapp2/api/v1/platform/configurations` | `/api/v0/platform/configurations` | store.ts:661、ProductHub:724 | `/api/v1/platform/configurations`；router.ts:234-254 | 候选复用 | P0现用 |
| GET | `/webapp2/api/v1/platform/webapp/consent` | `/api/v0/platform/webapp/consent` | store.ts:648 | `/api/v1/platform/webapp/consent`；router.ts:234-254 | 候选复用 | P0现用 |
| POST | `/webapp2/api/v1/platform/webapp/consent` | `/api/v0/platform/webapp/consent` | store.ts:655 | `/api/v1/platform/webapp/consent`；router.ts:234-254 | 候选复用 | P0现用 |
| POST | `/webapp2/api/v1/migration/workspace` | `/api/v0/migration/workspace` | business.ts:146初始化 | `/api/v1/migration/workspace`；resources/controller.ts:22→workspace/import | 候选复用 | P0现用；旧SQLite迁移依赖 |
| GET | `/webapp2/api/v1/me` | `/api/v0/me` | business.ts:305 view=directory | `/api/v1/me`；router.ts:276 | 目录能力已补齐，v0 待接 | P0现用 |
| GET | `/webapp2/api/v1/me/drafts` | `/api/v0/me/drafts` | business.ts:248 重复key参数 | `/api/v1/me/drafts`；accounts/workspace-directory.ts | 业务已补齐，v0 待接 | P0 现用；定向测试通过 |
| GET | `/webapp2/api/v1/me/export` | `/api/v0/me/export` | business.ts:295完整导出 | `/api/v1/me/export`；router.ts:274→workspace/export | 候选复用 | P1现用 |
| PATCH | `/webapp2/api/v1/me/preferences` | `/api/v0/me/preferences` | business.ts:731 draft_changes | `/api/v1/me/preferences`；accounts/service.ts，支持 draft_changes | 业务已补齐，v0 待接 | P0 现用；完整模式保持兼容 |
| GET | `/webapp2/api/v1/works` | `/api/v0/works` | business.ts:307 view=directory、limit/cursor | `/api/v1/works`；resources/controller.ts:6→resources/service.ts:16 | 目录能力已补齐，v0 待接 | P0现用 |
| POST | `/webapp2/api/v1/works` | `/api/v0/works` | business.ts:172、543 | `/api/v1/works`；resources/controller.ts:26→works/service | 候选复用 | P0现用 |
| GET | `/webapp2/api/v1/works/:workId` | `/api/v0/works/:workId` | business.ts:182/217/232、store:1347 | `/api/v1/works/:workId`；resources/controller.ts:12 | 候选复用 | P0现用 |
| PATCH | `/webapp2/api/v1/works/:workId` | `/api/v0/works/:workId` | business.ts:194/539 | `/api/v1/works/:workId`；resources/controller.ts:29 | 候选复用 | P0现用revision |
| DELETE | `/webapp2/api/v1/works/:workId` | `/api/v0/works/:workId` | business.ts:699 draft_retention可选 | `/api/v1/works/:workId`；resources/controller.ts:31 | 候选复用 | P0现用；works/service.ts:256支持draft_retention |
| POST | `/webapp2/api/v1/works/preview` | `/api/v0/works/preview` | store.ts:1316 | `/api/v1/works/preview`；router.ts:284/314→works.preview | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/publications` | `/api/v0/publications` | StudioView:477 ContentView:147 view=directory | `/api/v1/publications`；resources/controller.ts:6/12 | 目录能力已补齐，v0 待接 | P1现用 |
| POST | `/webapp2/api/v1/publications` | `/api/v0/publications` | ContentView:291 creator-publication:59 | `/api/v1/publications`；resources/controller.ts:34 | 候选复用 | P0现用；案卷/outbox依赖 |
| PATCH | `/webapp2/api/v1/publications/:publicationId` | `/api/v0/publications/:publicationId` | ContentView:286 creator-publication:47 | `/api/v1/publications/:publicationId`；resources/controller.ts:37 | 候选复用 | P0现用；revision/审核依赖 |
| DELETE | `/webapp2/api/v1/publications/:publicationId` | `/api/v0/publications/:publicationId` | ContentView:272 | `/api/v1/publications/:publicationId`；resources/controller.ts:39 | 候选复用 | P0现用 |
| GET | `/webapp2/api/v1/discovery/works/:publicationId` | `/api/v0/discovery/works/:publicationId` | ExploreView:773 MessageNotifications:178 | `/api/v1/discovery/works/:publicationId`；resources/controller.ts:9 | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/discovery/works/:publicationId/copies` | `/api/v0/discovery/works/:publicationId/copies` | store.ts:1338 | `/api/v1/discovery/works/:publicationId/copies`；resources/controller.ts:42 | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/personas` | `/api/v0/personas` | business.ts:308 | `/api/v1/personas`；resources/controller.ts:6 | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/personas` | `/api/v0/personas` | business.ts:571 PersonaEditor:50 | `/api/v1/personas`；resources/controller.ts:44 | 候选复用 | P1现用 |
| PATCH | `/webapp2/api/v1/personas/:personaId` | `/api/v0/personas/:personaId` | business.ts:567 PersonaEditor:50 | `/api/v1/personas/:personaId`；resources/controller.ts:46 | 候选复用 | P1现用 |
| DELETE | `/webapp2/api/v1/personas/:personaId` | `/api/v0/personas/:personaId` | business.ts:692 | `/api/v1/personas/:personaId`；resources/controller.ts:46 | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/conversations` | `/api/v0/conversations` | business.ts:309 view=directory | `/api/v1/conversations`；resources/controller.ts:6 | 目录能力已补齐，v0 待接 | P0现用 |
| POST | `/webapp2/api/v1/conversations` | `/api/v0/conversations` | business.ts:592 | `/api/v1/conversations`；resources/controller.ts:52 | 候选复用 | P0现用 |
| GET | `/webapp2/api/v1/conversations/:conversationId` | `/api/v0/conversations/:conversationId` | ExploreView:602 SessionContextPanel:52 | `/api/v1/conversations/:conversationId`；resources/controller.ts:12 | 候选复用 | P0现用 |
| PATCH | `/webapp2/api/v1/conversations/:conversationId` | `/api/v0/conversations/:conversationId` | business.ts:624 ConversationWork:97 context政策/换快照 | `/api/v1/conversations/:conversationId`；resources/controller.ts:56 | 候选复用 | P0现用revision/fingerprint |
| DELETE | `/webapp2/api/v1/conversations/:conversationId` | `/api/v0/conversations/:conversationId` | business.ts:683 ExploreView:609 | `/api/v1/conversations/:conversationId`；resources/controller.ts:58 | 候选复用 | P0现用 |
| GET | `/webapp2/api/v1/conversations/:conversationId/view` | `/api/v0/conversations/:conversationId/view` | business.ts:399 candidates=latest | `/api/v1/conversations/:conversationId/view`；resources/controller.ts:15 | 候选复用 | P0现用 |
| GET | `/webapp2/api/v1/conversations/:conversationId/work-preview` | `/api/v0/conversations/:conversationId/work-preview` | ConversationWork:34 UpdateNotice:14 | `/api/v1/conversations/:conversationId/work-preview`；resources/controller.ts:15 | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/conversations/:conversationId/messages` | `/api/v0/conversations/:conversationId/messages` | business.ts:424/432 limit/before_seq | `/api/v1/conversations/:conversationId/messages`；resources/controller.ts:15 message-query.ts | 候选复用 | P0现用 |
| GET | `/webapp2/api/v1/conversations/:conversationId/memories` | `/api/v0/conversations/:conversationId/memories` | store:1475 | `/api/v1/conversations/:conversationId/memories`；resources/controller.ts:15 | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/conversations/:conversationId/memories` | `/api/v0/conversations/:conversationId/memories` | business.ts:655 | `/api/v1/conversations/:conversationId/memories`；resources/controller.ts:61 | 候选复用 | P1现用 |
| PATCH | `/webapp2/api/v1/conversations/:conversationId/memories/:memoryId` | `/api/v0/conversations/:conversationId/memories/:memoryId` | business.ts:655动态 | `/api/v1/conversations/:conversationId/memories/:memoryId`；resources/controller.ts:61 | 候选复用 | P1现用 |
| DELETE | `/webapp2/api/v1/conversations/:conversationId/memories/:memoryId` | `/api/v0/conversations/:conversationId/memories/:memoryId` | business.ts:670 | `/api/v1/conversations/:conversationId/memories/:memoryId`；resources/controller.ts:61 | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/conversations/:conversationId/state` | `/api/v0/conversations/:conversationId/state` | SessionStatePanel:221 | `/api/v1/conversations/:conversationId/state`；resources/controller.ts:15 | 候选复用 | P1现用 |
| PATCH | `/webapp2/api/v1/conversations/:conversationId/state` | `/api/v0/conversations/:conversationId/state` | SessionStatePanel:340 | `/api/v1/conversations/:conversationId/state`；resources/controller.ts:63 | 候选复用 | P1现用 |
| PATCH | `/webapp2/api/v1/conversations/:conversationId/appearance` | `/api/v0/conversations/:conversationId/appearance` | AppearanceControl:30 UpdateNotice:27 | `/api/v1/conversations/:conversationId/appearance`；resources/controller.ts:63 | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/conversations/:conversationId/context` | `/api/v0/conversations/:conversationId/context` | SessionStatePanel:223 SessionContextPanel:69 | `/api/v1/conversations/:conversationId/context`；resources/controller.ts:15 | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/conversations/:conversationId/saves` | `/api/v0/conversations/:conversationId/saves` | SessionStatePanel:222/447/475 | `/api/v1/conversations/:conversationId/saves`；resources/controller.ts:15 | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/conversations/:conversationId/saves` | `/api/v0/conversations/:conversationId/saves` | SessionStatePanel:363 | `/api/v1/conversations/:conversationId/saves`；resources/controller.ts:65 | 候选复用 | P1现用 |
| DELETE | `/webapp2/api/v1/conversations/:conversationId/saves/:saveId` | `/api/v0/conversations/:conversationId/saves/:saveId` | SessionStatePanel:376 | `/api/v1/conversations/:conversationId/saves/:saveId`；resources/controller.ts:67 | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/conversations/:conversationId/saves/:saveId/restore` | `/api/v0/conversations/:conversationId/saves/:saveId/restore` | SessionStatePanel:397 | `/api/v1/conversations/:conversationId/saves/:saveId/restore`；resources/controller.ts:69 | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/conversations/:conversationId/rollback` | `/api/v0/conversations/:conversationId/rollback` | store:2337 | `/api/v1/conversations/:conversationId/rollback`；resources/controller.ts:73 | 候选复用 | P0现用 |
| POST | `/webapp2/api/v1/conversations/:conversationId/candidates/:candidateId/select` | `/api/v0/conversations/:conversationId/candidates/:candidateId/select` | store:2453 | `/api/v1/conversations/:conversationId/candidates/:candidateId/select`；resources/controller.ts:71 | 候选复用 | P0现用 |
| POST | `/webapp2/api/v1/conversations/:conversationId/turns` | `/api/v0/conversations/:conversationId/turns` | store:1574/1965 | `/api/v1/conversations/:conversationId/turns`；router.ts:323→application.enqueue turn | 候选复用 | P0现用；持久任务 |
| POST | `/webapp2/api/v1/conversations/:conversationId/summaries` | `/api/v0/conversations/:conversationId/summaries` | store:1373 | `/api/v1/conversations/:conversationId/summaries`；router.ts:323→application.enqueue summary | 候选复用 | P0现用 |
| POST | `/webapp2/api/v1/conversations/:conversationId/candidates` | `/api/v0/conversations/:conversationId/candidates` | store:2385 | `/api/v1/conversations/:conversationId/candidates`；router.ts:323→application.enqueue candidate | 候选复用 | P0现用 |
| POST | `/webapp2/api/v1/conversations/:conversationId/inner-os` | `/api/v0/conversations/:conversationId/inner-os` | business.ts:744 | `/api/v1/conversations/:conversationId/inner-os`；router.ts:323→application.enqueue inner_os | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/assist/polish` | `/api/v0/assist/polish` | store:1762展开kind | `/api/v1/assist/polish`；router.ts:331→jobs.assist | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/assist/character-draft` | `/api/v0/assist/character-draft` | store:1762/1813 | `/api/v1/assist/character-draft`；router.ts:331→jobs.assist | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/assist/reply-hints` | `/api/v0/assist/reply-hints` | store:1627/1762 | `/api/v1/assist/reply-hints`；router.ts:331→jobs.assist | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/assist/status-preview` | `/api/v0/assist/status-preview` | store:1762展开kind | `/api/v1/assist/status-preview`；router.ts:331→jobs.assist | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/tasks/:taskId` | `/api/v0/tasks/:taskId` | business.ts:868 store:1986 | `/api/v1/tasks/:taskId`；router.ts:345→jobs.get | 候选复用 | P0现用 |
| POST | `/webapp2/api/v1/tasks/:taskId/cancel` | `/api/v0/tasks/:taskId/cancel` | store:1412/1428/2315/2321 | `/api/v1/tasks/:taskId/cancel`；router.ts:338→jobs.cancel | 候选复用 | P0现用 |
| GET | `/webapp2/api/v1/requests/:requestId` | `/api/v0/requests/:requestId` | business.ts:758 store:1950 | `/api/v1/requests/:requestId`；router.ts:347→application.requestTask | 候选复用 | P0现用；未知结果恢复 |
| POST | `/webapp2/api/v1/assets` | `/api/v0/assets` | api.ts:129 business.ts:191 SupportAssistant上传 | `/api/v1/assets`；router.ts:315→assets.upload | 候选复用 | P0现用；base64非multipart |
| GET | `/webapp2/api/v1/assets/:assetId` | `/api/v0/assets/:assetId` | api.ts:170 SupportAssistant:773 | `/api/v1/assets/:assetId`；router.ts:317→assets.resolve | 候选复用 | P0现用；URL过期/归属 |
| GET | `/webapp2/api/v1/assets/:assetId/content` | `/api/v0/assets/:assetId/content` | api.ts:149返回image/webp blob | `/api/v1/assets/:assetId/content`；router.ts:319→assets.content | 候选复用 | P1现用；二进制不可JSON包封 |
| GET | `/webapp2/api/v1/models` | `/api/v0/models` | store:1516 ModelPicker:42 configuration_id | `/api/v1/models`；router.ts:278 application.models | 候选复用 | P0现用 |
| POST | `/webapp2/api/v1/account/activity` | `/api/v0/account/activity` | account-activity.ts:101 | `/api/v1/account/activity`；product/service.ts heartbeat | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/presence` | `/api/v0/presence` | account-activity.ts:126访客 | `/api/v1/presence`；router.ts:229 application.presence | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/account/deactivation` | `/api/v0/account/deactivation` | PreferencesView:64 | `/api/v1/account/deactivation`；product/operation-routes.ts→operations | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/product/capabilities` | `/api/v0/product/capabilities` | ProductHub:324 | `/api/v1/product/capabilities`；runtime/product.ts 产品capabilities分派 | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/creator/applications` | `/api/v0/creator/applications` | ProductHub:384 | `/api/v1/creator/applications`；product/operation-routes.ts | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/creator/applications` | `/api/v0/creator/applications` | ProductHub:480 | `/api/v1/creator/applications`；product/operation-routes.ts | 候选复用 | P1现用；案卷outbox |
| GET | `/webapp2/api/v1/creator/reviews` | `/api/v0/creator/reviews` | StudioView:477 ContentView:147 view=directory | `/api/v1/creator/reviews`；product/operation-routes.ts + business/product/operations.ts:78 + data/repositories/product-operations.ts:68目录投影 | 目录能力已补齐，v0 待接 | P1现用；view 目录投影已补齐 |
| POST | `/webapp2/api/v1/reports` | `/api/v0/reports` | ContentView:319 ProductHub:665 | `/api/v1/reports`；product/operation-routes.ts | 候选复用 | P1现用；案卷依赖 |
| GET | `/webapp2/api/v1/support/tickets` | `/api/v0/support/tickets` | SupportAssistant:665 AccountAppeal:60 | `/api/v1/support/tickets`；product/operation-routes.ts | 候选复用 | P1现用；受限session权限 |
| POST | `/webapp2/api/v1/support/tickets` | `/api/v0/support/tickets` | SupportAssistant:353 AccountAppeal:85 | `/api/v1/support/tickets`；product/operation-routes.ts | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/support/tickets/:ticketId` | `/api/v0/support/tickets/:ticketId` | SupportAssistant:715 AccountAppeal:91 | `/api/v1/support/tickets/:ticketId`；product/operation-routes.ts | 候选复用 | P1现用 |
| PATCH | `/webapp2/api/v1/support/tickets/:ticketId` | `/api/v0/support/tickets/:ticketId` | SupportAssistant:738关闭 AccountAppeal:80 | `/api/v1/support/tickets/:ticketId`；product/operation-routes.ts | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/support/tickets/:ticketId/messages` | `/api/v0/support/tickets/:ticketId/messages` | SupportAssistant:738 AccountAppeal:80 | `/api/v1/support/tickets/:ticketId/messages`；product/operation-routes.ts | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/catalog/works` | `/api/v0/catalog/works` | ExploreView:265 kind/sort/view=card/q/tag/category/tags/筛选/cursor | `/api/v1/catalog/works`；product/library-routes.ts + library-query.ts全字段 | 候选复用 | P0现用 |
| GET | `/webapp2/api/v1/catalog/tags` | `/api/v0/catalog/tags` | ExploreView:138 | `/api/v1/catalog/tags`；product/library-routes.ts | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/catalog/works/status` | `/api/v0/catalog/works/status` | ExploreView:750 ids批量 | `/api/v1/catalog/works/status`；product/library-routes.ts | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/catalog/works/:publicationId/view` | `/api/v0/catalog/works/:publicationId/view` | ContentView:106 | `/api/v1/catalog/works/:publicationId/view`；product/library-routes.ts | 候选复用 | P0现用 |
| GET | `/webapp2/api/v1/catalog/works/:publicationId/interaction` | `/api/v0/catalog/works/:publicationId/interaction` | publication-likes.ts:57 ContentView:356 | `/api/v1/catalog/works/:publicationId/interaction`；product/library-routes.ts | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/catalog/works/:publicationId/like` | `/api/v0/catalog/works/:publicationId/like` | publication-likes.ts:51 | `/api/v1/catalog/works/:publicationId/like`；product/library-routes.ts | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/catalog/works/:publicationId/comments` | `/api/v0/catalog/works/:publicationId/comments` | ContentView:126 | `/api/v1/catalog/works/:publicationId/comments`；product/library-routes.ts | 候选复用 | P2故事详情v2；角色页跳过 |
| POST | `/webapp2/api/v1/catalog/works/:publicationId/comments` | `/api/v0/catalog/works/:publicationId/comments` | ContentView:354 | `/api/v1/catalog/works/:publicationId/comments`；product/library-routes.ts | 候选复用 | P2故事详情条件 |
| GET | `/webapp2/api/v1/authors/:authorId` | `/api/v0/authors/:authorId` | ContentView:103/129/350 publications=0 | `/api/v1/authors/:authorId`；product/library-routes.ts + library-query.ts | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/library/albums` | `/api/v0/library/albums` | ProductLibrary:99 | `/api/v1/library/albums`；product/library-routes.ts | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/library/albums` | `/api/v0/library/albums` | ProductLibrary.vue:155 | `/api/v1/library/albums`；product/library-routes.ts | 候选复用 | P1现用 |
| PATCH | `/webapp2/api/v1/library/albums/:albumId` | `/api/v0/library/albums/:albumId` | ProductLibrary.vue:155/225 | `/api/v1/library/albums/:albumId`；product/library-routes.ts | 候选复用 | P1现用 |
| DELETE | `/webapp2/api/v1/library/albums/:albumId` | `/api/v0/library/albums/:albumId` | ProductLibrary.vue:155/225 | `/api/v1/library/albums/:albumId`；product/library-routes.ts | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/library/collections` | `/api/v0/library/collections` | ExploreView:238 ProductLibrary:100 | `/api/v1/library/collections`；product/library-routes.ts | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/library/collections` | `/api/v0/library/collections` | store:1090 catalog.ts:37 WorkCollectionButton:43 | `/api/v1/library/collections`；product/library-routes.ts | 候选复用 | P1现用 |
| PATCH | `/webapp2/api/v1/library/collections/:collectionId` | `/api/v0/library/collections/:collectionId` | ProductLibrary:161 | `/api/v1/library/collections/:collectionId`；product/library-routes.ts | 候选复用 | P1现用 |
| DELETE | `/webapp2/api/v1/library/collections/:collectionId` | `/api/v0/library/collections/:collectionId` | store:1089 ProductLibrary:168 | `/api/v1/library/collections/:collectionId`；product/library-routes.ts | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/library/likes` | `/api/v0/library/likes` | ProductLibrary:100 | `/api/v1/library/likes`；product/library-routes.ts | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/library/history` | `/api/v0/library/history` | ProductLibrary:100 | `/api/v1/library/history`；product/library-routes.ts | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/library/history` | `/api/v0/library/history` | ExploreView:696 ContentView:141 | `/api/v1/library/history`；product/library-routes.ts | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/social/inbox` | `/api/v0/social/inbox` | business.ts:108 ExploreView:162 | `/api/v1/social/inbox`；product/social-routes.ts | 候选复用 | P0现用；消息聚合未读 |
| GET | `/webapp2/api/v1/social/threads` | `/api/v0/social/threads` | ExploreView:167 | `/api/v1/social/threads`；product/social-routes.ts | 候选复用 | P1现用列表；群聊写入v2 |
| GET | `/webapp2/api/v1/social/relations` | `/api/v0/social/relations` | ExploreView:239 ContentView:103 | `/api/v1/social/relations`；product/social-routes.ts | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/social/relations` | `/api/v0/social/relations` | ContentView:348 follow；ProductHub:511 | `/api/v1/social/relations`；product/social-routes.ts | 候选复用 | P1关注现用；friend_request条件 |
| DELETE | `/webapp2/api/v1/social/relations/:relationId` | `/api/v0/social/relations/:relationId` | ContentView:347 ProductHub:1192 | `/api/v1/social/relations/:relationId`；product/social-routes.ts | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/social/events` | `/api/v0/social/events` | MessageNotifications:91/104 ProductHub:331 category/after/before | `/api/v1/social/events`；product/social-routes.ts | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/social/events/read` | `/api/v0/social/events/read` | MessageNotifications:63 ProductHub:979 | `/api/v1/social/events/read`；product/social-routes.ts | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/voices` | `/api/v0/voices` | AuthoringVoicePicker:29 ConversationPanel:173/221 ProductHub:386 | `/api/v1/voices`；voices/controller.ts:15 | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/voices/registrations` | `/api/v0/voices/registrations` | AuthoringVoicePicker:84 ProductHub:694 | `/api/v1/voices/registrations`；voices/controller.ts:21 | 候选复用 | P1现用；base64/mime异步任务 |
| POST | `/webapp2/api/v1/voices/:voiceId/binding` | `/api/v0/voices/:voiceId/binding` | AuthoringVoicePicker:53 ProductHub:712 | `/api/v1/voices/:voiceId/binding`；voices/controller.ts:35 | 候选复用 | P1现用 |
| DELETE | `/webapp2/api/v1/voices/:voiceId/binding` | `/api/v0/voices/:voiceId/binding` | ProductHub:712 remove分支 | `/api/v1/voices/:voiceId/binding`；voices/controller.ts:35 | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/voices/:voiceId/prepare` | `/api/v0/voices/:voiceId/prepare` | ConversationPanel:224 | `/api/v1/voices/:voiceId/prepare`；voices/controller.ts:44 | 候选复用 | P1现用 |
| DELETE | `/webapp2/api/v1/voices/:voiceId` | `/api/v0/voices/:voiceId` | ProductHub:768 | `/api/v1/voices/:voiceId`；voices/controller.ts:55 | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/voices/tts` | `/api/v0/voices/tts` | ProductHub:754 VoiceStream.start | `/api/v1/voices/tts`；voices/controller.ts:60 | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/voices/jobs/:jobId` | `/api/v0/voices/jobs/:jobId` | voice-jobs.ts:15 ProductHub:1833 | `/api/v1/voices/jobs/:jobId`；voices/controller.ts:24 | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/voices/jobs/:jobId/cancel` | `/api/v0/voices/jobs/:jobId/cancel` | voice-stream.ts:19 | `/api/v1/voices/jobs/:jobId/cancel`；voices/controller.ts:27 | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/voices/jobs/:jobId/audio` | `/api/v0/voices/jobs/:jobId/audio` | voice-jobs.ts:23 base64/mime | `/api/v1/voices/jobs/:jobId/audio`；voices/controller.ts:32 | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/voices/jobs/:jobId/stream` | `/api/v0/voices/jobs/:jobId/stream` | voice-stream.ts:64/85 fetch reader NDJSON base64音频帧 | `/api/v1/voices/jobs/:jobId/stream`；router.ts:294 + voices/stream.ts | 待验证 | P0传输边界；非EventSource |
| POST | `/webapp2/api/v1/conversations/:conversationId/read` | `/api/v0/conversations/:conversationId/read` | ConversationPanel:262 | `/api/v1/conversations/:conversationId/read`；conversations/product.ts | 候选复用 | P1现用 |
| POST | `/webapp2/api/v1/conversations/:conversationId/shares` | `/api/v0/conversations/:conversationId/shares` | ConversationPanel:578 | `/api/v1/conversations/:conversationId/shares`；conversations/product.ts | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/shares/:shareId` | `/api/v0/shares/:shareId` | ProductHub:388 | `/api/v1/shares/:shareId`；conversations/product.ts | 候选复用 | P1现用 |
| DELETE | `/webapp2/api/v1/shares/:shareId` | `/api/v0/shares/:shareId` | ProductHub:1860 | `/api/v1/shares/:shareId`；conversations/product.ts | 候选复用 | P1现用 |
| GET | `/webapp2/api/v1/commerce/inventory` | `/api/v0/commerce/inventory` | decorations.ts:8以及ProductHub:370；App:41 装扮刷新 | `/api/v1/commerce/inventory`；product/commerce-routes.ts | 候选复用 | P1 现用，商城页不可达不影响此读取 |

## 5 特殊入口和传输通道

这些路由不套用第 4 节的前缀公式。旧 GatewayApi 只对 `/app2-api/` 和 `/api/v1/` 使用 appPath；因此 `/gateway/v1/*` 的浏览器 URL 位于根路径，不是 `/webapp2/gateway/v1/*`。浏览器会话模式会先把部分 gateway 请求改写到 `/api/v1/platform/*`，随后才加入 `/webapp2`。

语音任务 stream 使用 `fetch` 读取 **application/x-ndjson 中的 base64 音频帧**，不是 EventSource、SSE 或原始二进制流。业务任务 WS 另有二进制音频帧；两者不能混为一种代理协议。下列 v0 路径仍是设计，现有新端的 Upgrade 监听尚不识别 v0。

| 方法或协议 | 旧浏览器 URL | API v0 规划或保留方式 | 旧调用证据和用途 | 新承接证据 | 分类及优先级 |
| --- | --- | --- | --- | --- | --- |
| GET | /webapp2/app2-api/health | /api/v0/legacy/health | api.ts:21 enableBusiness | middleware/http-request.ts:64已有/app2-api/health，application值不同但前端只判business_available | 候选/入口适配 P0 |
| GET | /webapp2/app2-api/legal | /api/v0/legacy/legal | AuthView:225 | 已新增 GET /api/v1/legal；api/legal.ts，3 项 HTTP 测试通过 | 业务已补齐，v0 入口待实现 P0 |
| GET | /webapp2/app2-api/state | /api/v0/legacy/state（仅决定保留历史模式时） | api.ts:94，business不存在分支 | 新无该路由，现有业务用workspace/import/export | 缺失/历史分支 P2，不能继续写旧SQLite |
| PUT | /webapp2/app2-api/state | /api/v0/legacy/state（仅决定保留历史模式时） | api.ts:104 revision/writeId | 新无该路由 | 缺失/历史分支 P2 |
| POST | /webapp2/app2-api/local-test-session | 不进生产v0；隔离测试入口另行白名单 | local-test-session.ts:29，localTestEntry条件 | 新不存在edge绑定endpoint | 排除生产；测试模式P2 |
| POST | /webapp2/v1/chat/completions | /api/v0/inference/chat/completions（明确适配再映射） | SupportAssistant:139，JSON同步等choices[0].message.content，Idempotency-Key+X-Xinban-Configuration | router.ts:268→inference；现有/v1/chat/completions保留 | 候选但传输/错误待验 P0；不可改202任务或SSE |
| GET | /gateway/v1/capabilities | 继续原C++ gateway路径；browser session现用改/api/v1/platform/capabilities | api.ts:31、store:646 | router.ts:234平台白名单 | 历史SK通道 P2；现用platform P0 |
| GET | /gateway/v1/configurations | 继续原C++路径 | api.ts:31、store:661 | router.ts:234 | 历史SK P2；现用platform P0 |
| GET | /gateway/v1/webapp/consent | 继续原C++路径 | store:648 | router.ts:234 | 历史SK P2 |
| POST | /gateway/v1/webapp/consent | 继续原C++路径 | store:655 | router.ts:234 | 历史SK P2 |
| POST | /gateway/v1/webapp/images | 继续原C++路径，body action=upload或resolve | api.ts:135/173 非Business分支；Business legacy SHA图resolve也会进入此逻辑 | assets/service及gateway旧图依赖 | 历史/迁移资源 P0需决定旧图可访问；不能将action路径硬改/assets |
| GET | /gateway/v1/requests/:requestId | 继续原C++路径 | chat.ts:296回放；SupportAssistant:193 relative request在session被改写为/webapp2/api/v1/platform/requests/:id | 新platform仅允许capabilities/configurations/webapp/consent（router:236），不允许requests | 待验证/既有缺陷 P1：旧backend/api.mjs:223同样不允许platform/requests，小助手未知结果恢复分支旧新均会404（静态判断）；须确定旧gateway receipt与新同步inference action receipt映射，不能转持久任务GET/requests冒充 |
| POST | /gateway/v1/conversations/:conversationId/close | 继续原C++路径 | store:1278/1795非Business遗留生成收尾；session时api重写/platform/conversations/.../close但新白名单无此项 | 无可直接复用的平台分派 | 历史分支 P2，不能凭同名转业务close任务 |
| WS | /webapp2/api/v1/ws | /api/v0/ws（单独Upgrade白名单；新/api/v1/ws保留） | business-events.ts:27；xinban.business.v1；authenticate→session.ready→task.subscribe→task.subscribed；binary音频+JSON持久task事件；20s ping | runtime/server.ts:115 api/conversations/socket.ts | 候选但握手/吊销/断开取消待验 P0 |
| WS | /webapp2/api/v1/social/ws | /api/v0/social/ws（单独Upgrade白名单） | product.ts:100；xinban.social.v1；authenticate含after_seq；cursor/重连/账户切换 | runtime/server.ts:119 api/product/socket.ts | 候选但水位/吊销待验 P0 |
| WS | /gateway/v1/ws | 维持原C++网关路径/子协议，不强制v0 | chat.ts:100；lingxin.gateway.v1；旧非Business生成分支 | 旧edge server:653 proxy.ws C++未重写 | 保留/条件 P2，若保留旧通道则握手及流验收P0 |

同步小助手的未知结果恢复是单独问题：浏览器会话模式会将旧 `/gateway/v1/requests/:requestId` 改成 `/webapp2/api/v1/platform/requests/:requestId`，但旧新平台白名单都未允许 requests。该静态缺陷需通过回执协议确认，不能把它映射到持久任务 `/api/v0/requests/:requestId` 后宣称修复；两类 request ID 和结果语义未证明相同。确定兼容契约前，该平台路径不纳入 v0 白名单。

旧图片也不能只靠新上传接口接通：Business 模式中仍可能解析历史 SHA 图片并访问 gateway images。迁移验收必须包含已有图片，而不只是新上传图片。

## 6 条件范围及明确排除项

以下调用代码存在，但相关页面被 v2、internal 或其他能力边界拦截，不等于当前普通用户已启用。默认排在 P2；若发布范围明确启用，则提升为 P1 并完成相同契约验证。不得通过 v0 绕开版本或服务端能力约束。

| 方法 | 旧浏览器路径 | 规划 API v0 路径 | 调用证据 | 新 Client 路径及承接 | 可达条件 |
| --- | --- | --- | --- | --- | --- |
| GET | `/webapp2/api/v1/social/users` | `/api/v0/social/users` | ProductHub:341 用户搜索 | `/api/v1/social/users`；product/social-routes.ts | 候选复用；msgAdd v2 |
| POST | `/webapp2/api/v1/social/friends/:relationId/accept` | `/api/v0/social/friends/:relationId/accept` | ProductHub:1171 | `/api/v1/social/friends/:relationId/accept`；product/social-routes.ts | 候选复用；msgAdd v2 |
| GET | `/webapp2/api/v1/social/posts` | `/api/v0/social/posts` | ProductHub:335 | `/api/v1/social/posts`；product/social-routes.ts | 候选复用；moments v2 |
| POST | `/webapp2/api/v1/social/posts` | `/api/v0/social/posts` | ProductHub:490 | `/api/v1/social/posts`；product/social-routes.ts | 候选复用；moments v2 |
| DELETE | `/webapp2/api/v1/social/posts/:postId` | `/api/v0/social/posts/:postId` | ProductHub:1066 | `/api/v1/social/posts/:postId`；product/social-routes.ts | 候选复用；moments v2 |
| GET | `/webapp2/api/v1/social/posts/:postId/comments` | `/api/v0/social/posts/:postId/comments` | ProductHub:396 | `/api/v1/social/posts/:postId/comments`；product/social-routes.ts | 候选复用；moments v2 |
| POST | `/webapp2/api/v1/social/posts/:postId/comments` | `/api/v0/social/posts/:postId/comments` | ProductHub:571 | `/api/v1/social/posts/:postId/comments`；product/social-routes.ts | 候选复用；moments v2 |
| POST | `/webapp2/api/v1/social/posts/:postId/like` | `/api/v0/social/posts/:postId/like` | ProductHub:1050 | `/api/v1/social/posts/:postId/like`；product/social-routes.ts | 候选复用；moments v2 |
| DELETE | `/webapp2/api/v1/social/comments/:commentId` | `/api/v0/social/comments/:commentId` | ProductHub:1085 | `/api/v1/social/comments/:commentId`；product/social-routes.ts | 候选复用；moments v2 |
| POST | `/webapp2/api/v1/social/threads` | `/api/v0/social/threads` | ProductHub:518 | `/api/v1/social/threads`；product/social-routes.ts | 候选复用；msgAdd v2 |
| GET | `/webapp2/api/v1/social/threads/:threadId` | `/api/v0/social/threads/:threadId` | ProductHub:355 | `/api/v1/social/threads/:threadId`；product/social-routes.ts | 候选复用；socialChat v2 |
| PATCH | `/webapp2/api/v1/social/threads/:threadId` | `/api/v0/social/threads/:threadId` | ProductHub:544 | `/api/v1/social/threads/:threadId`；product/social-routes.ts | 候选复用；socialChat v2 |
| GET | `/webapp2/api/v1/social/threads/:threadId/messages` | `/api/v0/social/threads/:threadId/messages` | ProductHub:350/831 before历史 | `/api/v1/social/threads/:threadId/messages`；product/social-routes.ts | 候选复用；socialChat v2 |
| POST | `/webapp2/api/v1/social/threads/:threadId/messages` | `/api/v0/social/threads/:threadId/messages` | ProductHub:533 | `/api/v1/social/threads/:threadId/messages`；product/social-routes.ts | 候选复用；socialChat v2 |
| POST | `/webapp2/api/v1/social/threads/:threadId/read` | `/api/v0/social/threads/:threadId/read` | ProductHub:430 through_seq | `/api/v1/social/threads/:threadId/read`；product/social-routes.ts | 候选复用；socialChat v2 |
| PATCH | `/webapp2/api/v1/social/threads/:threadId/members` | `/api/v0/social/threads/:threadId/members` | ProductHub:784 | `/api/v1/social/threads/:threadId/members`；product/social-routes.ts | 候选复用；socialChat v2 |
| GET | `/webapp2/api/v1/commerce/wallet` | `/api/v0/commerce/wallet` | ProductHub:359 | `/api/v1/commerce/wallet`；product/commerce-routes.ts | 候选复用；points v2 |
| GET | `/webapp2/api/v1/commerce/ledger` | `/api/v0/commerce/ledger` | ProductHub:360 | `/api/v1/commerce/ledger`；product/commerce-routes.ts | 候选复用；points v2 |
| GET | `/webapp2/api/v1/commerce/orders` | `/api/v0/commerce/orders` | ProductHub:361 | `/api/v1/commerce/orders`；product/commerce-routes.ts | 候选复用；points v2 |
| POST | `/webapp2/api/v1/commerce/orders` | `/api/v0/commerce/orders` | ProductHub:593 product_id/Idempotency-Key | `/api/v1/commerce/orders`；product/commerce-routes.ts | 候选复用；membership/dressingStore v2 |
| POST | `/webapp2/api/v1/commerce/orders/:orderId/pay-sandbox` | `/api/v0/commerce/orders/:orderId/pay-sandbox` | ProductHub:602/615 | `/api/v1/commerce/orders/:orderId/pay-sandbox`；product/commerce-routes.ts | 候选复用；沙箱不是正式支付 |
| POST | `/webapp2/api/v1/commerce/orders/:orderId/refund` | `/api/v0/commerce/orders/:orderId/refund` | ProductHub:1399 | `/api/v1/commerce/orders/:orderId/refund`；product/commerce-routes.ts | 候选复用；沙箱退款 |
| GET | `/webapp2/api/v1/commerce/catalog` | `/api/v0/commerce/catalog` | ProductHub:367 | `/api/v1/commerce/catalog`；product/commerce-routes.ts | 候选复用；商城v2 |
| GET | `/webapp2/api/v1/commerce/memberships` | `/api/v0/commerce/memberships` | ProductHub:369 | `/api/v1/commerce/memberships`；product/commerce-routes.ts | 候选复用；会员v2 |
| POST | `/webapp2/api/v1/commerce/checkins` | `/api/v0/commerce/checkins` | ProductHub:1423 | `/api/v1/commerce/checkins`；product/commerce-routes.ts | 候选复用；会员v2 |
| POST | `/webapp2/api/v1/commerce/cdk/redeem` | `/api/v0/commerce/cdk/redeem` | ProductHub:1467 | `/api/v1/commerce/cdk/redeem`；product/commerce-routes.ts | 候选复用；会员v2 |
| POST | `/webapp2/api/v1/commerce/inventory/:inventoryId/equip` | `/api/v0/commerce/inventory/:inventoryId/equip` | ProductHub:808 | `/api/v1/commerce/inventory/:inventoryId/equip`；product/commerce-routes.ts | 候选复用；装扮商城v2 |
| GET | `/webapp2/api/v1/commerce/withdrawals` | `/api/v0/commerce/withdrawals` | ProductHub:374 | `/api/v1/commerce/withdrawals`；product/commerce-routes.ts | 候选复用；提现v2 |
| POST | `/webapp2/api/v1/commerce/withdrawals` | `/api/v0/commerce/withdrawals` | ProductHub:1499 | `/api/v1/commerce/withdrawals`；product/commerce-routes.ts | 候选复用；提现v2，案卷/账本依赖 |
| GET | `/webapp2/api/v1/commerce/earnings` | `/api/v0/commerce/earnings` | ProductHub:375 | `/api/v1/commerce/earnings`；product/commerce-routes.ts | 候选复用；提现v2 |
| GET | `/webapp2/api/v1/growth/invite` | `/api/v0/growth/invite` | ProductHub:380 nested invitations游标 | `/api/v1/growth/invite`；product/commerce-routes.ts | 候选复用；邀请v2 |
| POST | `/webapp2/api/v1/growth/invite/bind` | `/api/v0/growth/invite/bind` | ProductHub:1552 | `/api/v1/growth/invite/bind`；product/commerce-routes.ts | 候选复用；邀请v2 |
| POST | `/webapp2/api/v1/growth/invite/claim` | `/api/v0/growth/invite/claim` | ProductHub:1590 | `/api/v1/growth/invite/claim`；product/commerce-routes.ts | 候选复用；邀请v2 |
| GET | `/webapp2/api/v1/growth/activities` | `/api/v0/growth/activities` | ProductHub:382 | `/api/v1/growth/activities`；product/commerce-routes.ts | 候选复用；活动v2 |
| POST | `/webapp2/api/v1/growth/activities/:activityId/join` | `/api/v0/growth/activities/:activityId/join` | ProductHub:1619 | `/api/v1/growth/activities/:activityId/join`；product/commerce-routes.ts | 候选复用；活动v2，案卷依赖 |
| POST | `/webapp2/api/v1/growth/activities/:activityId/claim` | `/api/v0/growth/activities/:activityId/claim` | ProductHub:1645 | `/api/v1/growth/activities/:activityId/claim`；product/commerce-routes.ts | 候选复用；活动v2 |
| GET | `/webapp2/api/v1/safety` | `/api/v0/safety` | ProductHub:385 | `/api/v1/safety`；runtime/product.ts routes | 候选复用；youthMode v2 |
| PATCH | `/webapp2/api/v1/safety` | `/api/v0/safety` | ProductHub:643 age/youth_enabled/pin/current_pin | `/api/v1/safety`；runtime/product.ts routes | 候选复用；youthMode v2 |
| GET | `/webapp2/api/v1/profile` | `/api/v0/profile` | AccountProfile:21 | `/api/v1/profile`；resources/controller.ts:6 | 候选复用；internalProfile internal非公开入口 |
| PATCH | `/webapp2/api/v1/profile/settings` | `/api/v0/profile/settings` | AccountProfile:56 | `/api/v1/profile/settings`；resources/controller.ts:48 | 候选复用；internalProfile internal |
| PATCH | `/webapp2/api/v1/profile/facts/:factId` | `/api/v0/profile/facts/:factId` | AccountProfile:85 | `/api/v1/profile/facts/:factId`；resources/controller.ts:50 | 候选复用；internalProfile internal |
| DELETE | `/webapp2/api/v1/profile/facts/:factId` | `/api/v0/profile/facts/:factId` | AccountProfile:85 | `/api/v1/profile/facts/:factId`；resources/controller.ts:50 | 候选复用；internalProfile internal |

明确不纳入当前用户 v0 白名单：

- `ProviderAdmin`、`ProductAdmin`、`ControlAdmin` 及 `adminRequest` 管理调用。旧前端含这些组件不构成开放 `/admin/v1/*` 或 `/internal/v1/*` 的理由。
- 后端具备但本轮未找到当前前端调用的 `GET /v1/models`、`GET /api/v1/capabilities`、`GET /api/v1/voices/capabilities`、`GET /api/v1/voices/:id/binding`、`POST /api/v1/voices/:id/preview`、`GET /api/v1/commerce/checkins`、`GET /api/v1/reports`、`POST /api/v1/creator/reviews`。当前发布送审通过 POST／PATCH publications 发起，不能因后端有直接 reviews 路由就增加白名单。
- 被 ProductHub 优先分发覆盖的 CommunityView 同名历史分支，不重复算作当前调用；internal 的画像、usage、模型管理不算公开现用入口。
- 本地测试会话入口不进入生产 v0；旧 SQLite state 分支不能自动恢复为长期双写后门。
- Image、audio、video 和展示 iframe 消费的资源 URL 不按 JSON API 改写。静态资源加载与返回的签名 URL 另做访问验证。

扫描发现的网络实现为 fetch 及三种 WebSocket；未见 axios、EventSource、XMLHttpRequest 或第三方 HTTP SDK 的独立调用。该结果用于覆盖检查，不代替上线构建和浏览器网络验证。

## 7 优先级和实施队列

本表细化接入方案的 T01 至 T03；数据迁移、账号增量和案卷闭环仍沿用原方案 T04 至 T08。P0 是切换阻断；P1 是首发保留功能的完整验收项；P2 是条件能力或历史分支，不代表可以静默删掉既有承诺。

| 顺序 | 任务 | 优先级 | 依赖 | 交付与验收 |
| --- | --- | --- | --- | --- |
| V0-01 | 固定调用契约与环境路由 | P0 | 本清单 | 固定构建与提交，核对 BASE_URL、实际能力开关、代理配置；记录请求及响应样本，明确首发／条件范围 |
| V0-02 | API v0 独立入口及逐方法白名单 | P0 | V0-01 | 旧可见 URL 映射到 v0；新公共 API 保持原路径与行为；管理和内部路由拒绝；不启第二个 worker |
| V0-03 | health、legal、认证与初始化 | P0 | V0-02 | 登录、注册能力、SK exchange、会话恢复、受限申诉、consent、Cookie／CSRF／Origin／退出吊销通过 |
| V0-04 | 目录和草稿契约补齐 | P0 | V0-01、V0-02 | `/me/drafts`、目录投影、draft_changes 原子更新及 revision；未加载草稿不丢、删除和并发冲突正确 |
| V0-05 | 核心作品及会话读写 | P0 | V0-03、V0-04 | 新建、修改、删除、导入、懒加载、分页、会话历史及 draft_retention 对齐；既有数据可继续编辑 |
| V0-06 | 持久任务和两类业务 WS | P0 | V0-05 | 生成、候选、总结、取消、请求回执、任务订阅、重连水位、二进制音频及账号吊销；同键重放不重复副作用 |
| V0-07 | 同步推理与语音流边界 | P0 | V0-03、V0-06 的认证基础 | 小助手仍返回同步 choices；NDJSON 音频帧、取消和中断正常；未知结果恢复使用正确回执，不能伪装成持久任务 |
| V0-08 | 素材与旧图片承接 | P0 | V0-03、原迁移 T04 | 新 base64 上传、二进制 content、过期 URL、历史 SHA 图片、OSS 访问和对象归属均可验证 |
| V0-09 | 发布审批上下游闭环 | P0 | V0-05、原 T05/T06 | publications 送审、案卷 outbox、Business 决定、Client 发布及旧用户刷新一致；unknown 能核实 |
| V0-10 | 创作辅助及用户完整功能 | P1 | P0 基础 | 记忆、状态、存档、面具、发现、收藏、作者、通知、客服、账号注销、音色管理与分享按表验收；目录 reviews 不丢语义 |
| V0-11 | 既有异常分支治理 | P1 | V0-07 | 复核小助手 platform/requests 旧新共同缺陷，明确同步回执映射并测试超时恢复；不得直接新增通配平台代理 |
| V0-12 | 条件功能范围决策 | P2 | V0-01 | 逐项保留禁用、启用后提升验收，或确认退出历史模式；商业沙箱不称正式支付，旧网关与 SQLite 分支不自动开启 |
| V0-13 | 全量契约回归与切换演练 | P0 发布门槛 | 所有首发项、原 T04 至 T08 | 旧前端浏览器实际网络覆盖、新 API 不变、租户隔离、400/401/403/409/429、幂等、revision、unknown、回滚水位全部有结果 |

建议先执行 V0-01 至 V0-04，解决“能登录、能加载、能保存且不丢草稿”，再并行推进已明确边界的核心读写、传输和素材。共享业务能力已按本轮记录补齐并定向验证；API v0 入口及旧浏览器映射尚未实施。V0-03／V0-04 中已完成的业务能力不重复开发，后续重点为入口接线、契约回归和目标环境验收。

## 8 证据索引与验证边界

表内旧文件简称属于旧 `webapp2/src`，新文件简称属于新 `xyuno-backend/services/xinyuzhou-api/src`；`api/`、`business/`、`data/` 按下面链接定位。行号是本次工作区快照，仓库并行改动后须复核。旧仓只读对照，不是新部署依赖。

- 旧 [main.ts](../../xyuno/webapp2/src/main.ts)
- 旧 [App.vue](../../xyuno/webapp2/src/App.vue)
- 旧 [routes.ts](../../xyuno/webapp2/src/routes.ts)
- 旧 [v1023.ts](../../xyuno/webapp2/src/v1023.ts)
- 旧 [paths.ts](../../xyuno/webapp2/src/paths.ts)
- 旧 [services/business.ts](../../xyuno/webapp2/src/services/business.ts)
- 旧 [services/api.ts](../../xyuno/webapp2/src/services/api.ts)
- 旧 [services/email-auth.ts](../../xyuno/webapp2/src/services/email-auth.ts)
- 旧 [services/product.ts](../../xyuno/webapp2/src/services/product.ts)
- 旧 [store.ts](../../xyuno/webapp2/src/store.ts)
- 旧 [services/business-events.ts](../../xyuno/webapp2/src/services/business-events.ts)
- 旧 [services/voice-stream.ts](../../xyuno/webapp2/src/services/voice-stream.ts)
- 旧 [services/voice-jobs.ts](../../xyuno/webapp2/src/services/voice-jobs.ts)
- 旧 [services/chat.ts](../../xyuno/webapp2/src/services/chat.ts)
- 旧 [services/account-activity.ts](../../xyuno/webapp2/src/services/account-activity.ts)
- 旧 [services/decorations.ts](../../xyuno/webapp2/src/services/decorations.ts)
- 旧 [services/creator-publication.ts](../../xyuno/webapp2/src/services/creator-publication.ts)
- 旧 [catalog.ts](../../xyuno/webapp2/src/catalog.ts)
- 旧 [services/publication-likes.ts](../../xyuno/webapp2/src/services/publication-likes.ts)
- 旧 [views/AuthView.vue](../../xyuno/webapp2/src/views/AuthView.vue)
- 旧 [views/ProductHub.vue](../../xyuno/webapp2/src/views/ProductHub.vue)
- 旧 [views/ExploreView.vue](../../xyuno/webapp2/src/views/ExploreView.vue)
- 旧 [views/ContentView.vue](../../xyuno/webapp2/src/views/ContentView.vue)
- 旧 [views/StudioView.vue](../../xyuno/webapp2/src/views/StudioView.vue)
- 旧 [components/ProductLibrary.vue](../../xyuno/webapp2/src/components/ProductLibrary.vue)
- 旧 [components/SupportAssistant.vue](../../xyuno/webapp2/src/components/SupportAssistant.vue)
- 旧 [components/AccountAppeal.vue](../../xyuno/webapp2/src/components/AccountAppeal.vue)
- 旧 [components/SessionStatePanel.vue](../../xyuno/webapp2/src/components/SessionStatePanel.vue)
- 旧 [components/SessionContextPanel.vue](../../xyuno/webapp2/src/components/SessionContextPanel.vue)
- 旧 [components/ConversationPanel.vue](../../xyuno/webapp2/src/components/ConversationPanel.vue)
- 旧 [components/ConversationWork.vue](../../xyuno/webapp2/src/components/ConversationWork.vue)
- 旧 [components/ConversationUpdateNotice.vue](../../xyuno/webapp2/src/components/ConversationUpdateNotice.vue)
- 旧 [components/AuthoringVoicePicker.vue](../../xyuno/webapp2/src/components/AuthoringVoicePicker.vue)
- 旧 [components/AccountProfile.vue](../../xyuno/webapp2/src/components/AccountProfile.vue)
- 旧 [views/PreferencesView.vue](../../xyuno/webapp2/src/views/PreferencesView.vue)
- 旧 [components/MessageNotifications.vue](../../xyuno/webapp2/src/components/MessageNotifications.vue)
- 旧 [components/PersonaEditor.vue](../../xyuno/webapp2/src/components/PersonaEditor.vue)
- 旧 [components/ModelPicker.vue](../../xyuno/webapp2/src/components/ModelPicker.vue)
- 旧 [services/local-test-session.ts](../../xyuno/webapp2/src/services/local-test-session.ts)
- 旧代理 [server.mjs](../../xyuno/webapp2/server.mjs)；旧业务 [backend/api.mjs](../../xyuno/services/xinyuzhou-api/backend/api.mjs)。

- 新 [api/router.ts](../xyuno-backend/services/xinyuzhou-api/src/api/router.ts)
- 新 [api/resources/controller.ts](../xyuno-backend/services/xinyuzhou-api/src/api/resources/controller.ts)
- 新 [api/auth/email.ts](../xyuno-backend/services/xinyuzhou-api/src/api/auth/email.ts)
- 新 [api/auth/browser-sessions.ts](../xyuno-backend/services/xinyuzhou-api/src/api/auth/browser-sessions.ts)
- 新 [api/voices/controller.ts](../xyuno-backend/services/xinyuzhou-api/src/api/voices/controller.ts)
- 新 [api/voices/stream.ts](../xyuno-backend/services/xinyuzhou-api/src/api/voices/stream.ts)
- 新 [api/conversations/socket.ts](../xyuno-backend/services/xinyuzhou-api/src/api/conversations/socket.ts)
- 新 [api/product/socket.ts](../xyuno-backend/services/xinyuzhou-api/src/api/product/socket.ts)
- 新 [api/product/operation-routes.ts](../xyuno-backend/services/xinyuzhou-api/src/api/product/operation-routes.ts)
- 新 [api/product/library-routes.ts](../xyuno-backend/services/xinyuzhou-api/src/api/product/library-routes.ts)
- 新 [api/product/social-routes.ts](../xyuno-backend/services/xinyuzhou-api/src/api/product/social-routes.ts)
- 新 [api/product/commerce-routes.ts](../xyuno-backend/services/xinyuzhou-api/src/api/product/commerce-routes.ts)
- 新 [business/accounts/service.ts](../xyuno-backend/services/xinyuzhou-api/src/business/accounts/service.ts)
- 新 [business/works/service.ts](../xyuno-backend/services/xinyuzhou-api/src/business/works/service.ts)
- 新 [business/resources/service.ts](../xyuno-backend/services/xinyuzhou-api/src/business/resources/service.ts)
- 新 [business/conversations/product.ts](../xyuno-backend/services/xinyuzhou-api/src/business/conversations/product.ts)
- 新 [business/product/operations.ts](../xyuno-backend/services/xinyuzhou-api/src/business/product/operations.ts)
- 新 [data/repositories/product-operations.ts](../xyuno-backend/services/xinyuzhou-api/src/data/repositories/product-operations.ts)
- 新 [runtime/server.ts](../xyuno-backend/services/xinyuzhou-api/src/runtime/server.ts)
- 新 [runtime/product.ts](../xyuno-backend/services/xinyuzhou-api/src/runtime/product.ts)
- 新 [api/middleware/http-request.ts](../xyuno-backend/services/xinyuzhou-api/src/api/middleware/http-request.ts)

静态盘点阶段未运行服务；随后业务补齐、定向测试及本地运行核对以[补齐记录](BUSINESS_COMPLETION_20261126.md)为准。API v0 尚未实现，未执行的旧入口验证集中在 V0-01 与 V0-13：目标环境实际请求、完整 payload／响应样本、生产开关、登录会话、流式断线和外部依赖。完成这些验证之前，任何“候选复用”均不能标记为已兼容。
