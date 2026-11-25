# Vue 用户端迁入历史记录（2026-11-20）

> 此文保留先前 Vue 迁入时的方案、路径和验证事实。用户随后选择 React 直接复用现有界面组件，改为先完成前端假数据交互。当前计划见 [CLIENT_MIGRATION_PLAN.md](CLIENT_MIGRATION_PLAN.md)。本文的构建和测试数字不作为当前 React 实现的验收结果。

日期：2026-11-20。来源为只读的 `/Users/markqin/xb-project/xyuno/webapp2`，目标为本仓库 `xyuno-client/`。本计划对应用户授权的「用户登录与个人中心、创作与内容发现、管理端到用户端的联动」。重复提及的创作与内容发现合并为一个范围。

## 迁移目标和边界

沿用 Vue 3、TypeScript、Vite、原 hash 路由和 `/webapp2/` 路径，保留既有页面、视觉、业务交互及能力开关。两个 React 管理端继续独立运行。迁入前端代码不代表复制旧 Node 后端；用户请求接入 `xyuno-backend/services/client-server`，后台任务仍由已有唯一 worker 执行。

共享状态、组件和页面存在相互引用，可以先迁入运行所需的完整前端依赖，再逐功能验收。依赖代码随包迁入，不代表聊天、语音、社交和商业用户入口已完成本轮验收。旧项目、C++ 网关和独立 Python 资源适配器保持不变；不复制生产凭据、数据库、运行目录、`node_modules` 或旧构建产物，不部署、不推送。

代码与技术接入由 `worker`（Astra 6.2）执行；计划和记录由 `docs_writer`（Astra 6）维护。只有实际实现与验证证据具备时，才把阶段标为完成。

## 分阶段清单

| 阶段 | 交付 | 完成条件 | 当前状态 |
| --- | --- | --- | --- |
| P0 依赖与入口盘点 | 确认旧页面、共享协议、字体图片、音频依赖、认证路径、后台链接及 SK 测试接收端 | 区分产品用户端与独立网关测试客户端；没有目录外旧后端依赖 | 已完成本批依赖盘点，见下方实施记录 |
| P1 可构建用户端 | 建立 `xyuno-client/`，冻结依赖、迁入前端源文件和静态资源、配置新 API 代理 | 类型检查与构建通过；资源路径正确；不启动旧后端或第二个调度器 | 已迁入并通过类型检查与构建 |
| P2 登录与个人中心 | 邮箱认证与会话恢复、个人资料、头像、自设、画像、偏好与安全页面接入新 API | 登录／退出／刷新恢复、账号切换隔离及资料保存有隔离验证；真实邮件单列 | 页面代码已迁入；认证受控浏览器与个人资料保存组件验证通过，成功登录与真实数据闭环待验 |
| P3 创作与内容发现 | 角色与故事创作、草稿、作品保存／发布、发现和详情、收藏与复制 | 保存与重开、revision 冲突、重复请求、公开副本与私有内容隔离；异步生成状态保持 | 页面代码已迁入；本批共 17 项定向回归通过，真实保存／发布链待验 |
| P4 管理端联动 | 业务后台打开用户端作品；服务后台 SK 测试客户端完整握手 | 两种作品深链接正确；SK 仅发送到经校验的测试窗口，不混入产品 Cookie 登录 | 受控联动验证通过；真实公开作品与设备网关待验 |
| P5 真实环境与切换 | HTTPS 同源配置、真实邮件／素材／网关验收、静态发布与回退说明 | 对目标环境逐链验证，历史数据与账号权限核对，用户另行授权发布 | 未开始，不自动部署 |

P1 可先迁入 P2、P3 所需页面代码，以保持旧前端内部依赖；阶段完成仍按各自验收记录判定，不能把一次文件复制或构建通过称为整站迁移完成。

## 页面、接口和验收映射

下表旧路径均以 `xyuno/webapp2/` 为根，新路径均以 `xyuno-remake/xyuno-client/` 为根。`/api/v1/*` 指后端路径，浏览器经 `/webapp2/` 同源前缀访问；精确参数、错误码和调用顺序以旧服务适配器为基准，不在前端重新定义。

| 功能 | 旧位置 → 新位置 | 后端／接口适配 | 必须核对的行为 |
| --- | --- | --- | --- |
| 邮箱登录、注册与会话 | `src/views/AuthView.vue`、`services/email-auth.ts`、`browser-session.ts` → 同相对路径 | `client-server` 的 `/api/v1/auth/*`；原 Cookie 与 CSRF | 邮箱能力与邀请码约束；错误不丢输入；刷新恢复；注销后旧请求不能写回；不改 Secure／HttpOnly／SameSite／Path 来迁就测试 |
| 个人资料、头像与自设 | `src/views/PersonalView.vue`、`components/PersonaEditor.vue` → 同相对路径 | `services/business.ts` 与现有账号、personas、素材接口 | 实际保存与刷新；不同账号数据和缓存隔离；上传失败／结果未知；自设归属及 revision |
| 画像、偏好与安全 | `src/views/PersonalView.vue`、`PreferencesView.vue`、`components/AccountProfile.vue` → 同相对路径 | 原 `GatewayApi`／`BusinessWorkspace` 及能力接口 | 画像候选与确认状态；原能力开关；退出清理；不把管理账号登录加入普通用户登录 |
| 角色与故事创作 | `src/views/StudioView.vue`、创作组件、`services/creator-drafts.ts` 等 → 同相对路径 | works、assets、已有异步辅助生成接口 | 草稿恢复；手动保存；长度与内容校验；章节／参演角色；409 不能静默覆盖；结果未知不能换幂等键重发 |
| 发布与撤回 | `src/services/creator-publication.ts`、`views/StudioView.vue` → 同相对路径 | 原送审／发布／撤回 API | 冻结送审快照；待审核与已批准版区别；撤回不破坏合法私人副本 |
| 发现、详情与复制 | `src/views/ExploreView.vue`、`ContentView.vue`、`services/catalog.ts` → 同相对路径 | catalog 查询、作品详情、复制及权限接口 | 原分页、筛选、标签与排序；作品类型深链接；复制后归属当前账号，不继承作者私有凭据 |
| 卡册和收藏 | `src/views/CollectionView.vue` 及原适配器 → 同相对路径 | 原收藏／卡册和私人作品 API | 收藏状态、分页和取消；不把未加载数据当完整结果；切换账号清理 |
| 后台打开作品 | `xyuno-business-admin/src/live/preview.tsx` → 保留既有入口 | `VITE_CLIENT_APP_URL` 指向产品用户端 `/webapp2/` | `#cardDetail`／`#novelDetail` 的 id 与 `tab=public`；登录前后目标保留；下架或无权限的真实响应 |
| 后台测试 SK | `xyuno-service-admin/src/features/client-launch.tsx` → 保留既有入口；`apps/gateway/client/` 接收页面已迁入 | bootstrap 的 `client_url` 指向网关测试客户端，不是产品用户登录页 | popup 的 source、origin、launch 三者校验；ready／prefill／filled；超时／关闭清理；SK 不放入 URL |

旧路由基准：[routes.ts](../../xyuno/webapp2/src/routes.ts)。用户端 API 已存在，不将页面迁入等同于新建这些业务能力。服务后台的 SK 测试使用 `lingxin.client.*` 消息协议；不能只将 `client_url` 改为普通用户端地址就声称完成联动。

## 接入约束

- 产品用户使用原邮箱 Cookie 会话或原受控 SK 兼容流程；管理员凭据继续由两个独立管理端持有。
- 保持 `/webapp2/` 前缀及 Cookie 路径。登录的完整浏览器验收使用可信 HTTPS 与正确 public origin；HTTP 静态预览、手工带 Cookie 的 HTTP 测试不替代此项。
- 所有写请求保持原 Idempotency-Key、revision、分页与异步任务恢复语义。401、403、409、429 和结果未知分别按原规则展示，不回退假数据。
- 修改的 Dialog 按根 AGENTS 执行：未修改直接关闭；修改后提示「有未保存的修改，关闭后将放弃这些修改。」；继续编辑保留输入，放弃修改才重置；操作中及结果未知保留限制。验证遮罩、关闭、Esc、取消、改回原值、重新打开。
- 原前端图标资产按现有体系迁入，不批量更换。确需新图标时才按 IconMCP 约定选取和保存。
- 网关、管理控制面、邮件与 OSS 使用目标开发环境的显式配置，不从旧工程自动拷贝私密文件。管理 API 不因为配置用户端代理而向普通用户开放。

## 验收与证据记录

每批记录修改文件、旧新映射、执行命令和结果、受控依赖及未验范围。只运行受影响的构建与功能检查；旧项目历史通过不算本次新路径验证，纯文档改动不触发业务全量测试。

| 证据层次 | 能证明 | 不能证明 |
| --- | --- | --- |
| 类型检查、生产构建 | 导入、共享协议、前端打包和资源引用可解析 | 用户真实登录、数据保存或上游可用 |
| 受控 HTTP／浏览器测试 | 页面动作、请求协议、错误恢复、跳转、窗口消息及界面状态 | 真实邮件投递、真实 OSS 权限、供应商执行效果 |
| 隔离真实服务＋数据库 | 新后端下的权限、持久化、幂等／revision 与跨端业务链 | 生产配置、历史数据、容量与真实外部资源 |
| 明确目标环境的端到端验收 | 对应环境下的真实闭环 | 未验证环境和未覆盖分支；不自动构成发布授权 |

### P0／P1 工程迁入记录

- 新目录 `xyuno-client/` 保留 Vue 源码相对路径、`/webapp2/` 与 18083。前端共享协议改指本仓库的 contracts，未复制旧业务后端；浏览器所需 `legal.json`、三张内置封面及字体等资源随包，Opus vendor 由锁定的 npm 依赖准备。
- 用户 API 代理到新 `client-server`（默认 18085），网关兼容请求单独代理到 18081。Cookie 路径保持不变。旧嵌入管理 hash 提供独立后台入口，`VITE_BUSINESS_ADMIN_URL`／`VITE_SERVICE_ADMIN_URL` 指定目标，不传递用户或管理凭据。未使用的旧管理视图、专属组件和管理 Token 存储已从用户端移除。
- `npm run build` 在移除旧管理视图后再次通过，包含 Vue TypeScript 检查和 Vite 生产构建。主包压缩前约 0.9 MB，存在超过 600 KB 的 chunk 警告；尚未据此完成性能验收。

### P4 管理联动记录

- `xyuno-business-admin/src/tests/publication-client-link.test.tsx`：真实 `WorkPreview` 组件回归，1/1 通过。覆盖公开角色、公开小说、包含特殊字符的 publication id 和未发布作品不显示链接；不等于在真实数据环境打开作品并验证可见性。
- Chrome 真实浏览器：服务管理前端 `:18194` 使用隔离模拟 bootstrap/access，点击实际 SK 管理的「测试客户端」，与 `:18082/client/` 的迁入静态页面跨源握手通过。验证 SK 填入但不自动连接、原窗口收到确认、fragment 清除、静态资源返回 200；本次未发起真实设备网关调用。
- 网关测试页面可通过 `cd xyuno-service-admin && npm run dev:sk-client` 单独运行。开发管理配置使用 `bootstrap.clientUrl=http://127.0.0.1:18082/client/`（对外字段 `client_url`），`SK_TEST_GATEWAY_ORIGIN` 默认为 `http://127.0.0.1:18081`。保留原 C++ 网关 `/client/` 路径的兼容静态目录。

### P2／P3 本批验证与剩余工作

代码负责人执行以下检查通过：

| 命令（在 `xyuno-client/`） | 结果 | 证据边界 |
| --- | --- | --- |
| `npm ci --offline` | 成功 | 在现有依赖缓存下按锁文件安装；不代表任意离线机器均有缓存 |
| `npm run build` | 通过 | Vue 类型检查与 Vite 打包；包体积警告见 P1 |
| `npm test` | 17/17 通过 | 真实 PersonalView 组件在受控持久化失败时回滚已保存昵称、保留编辑输入、重试成功；创作预算、草稿排序／保留／清理、正式副本区别；发现分页游标、重复请求、迟到响应与账号切换等定向回归 |
| `npm run test:auth` | Chromium 1/1 通过，约 29 秒 | 登录／注册页校验、服务错误、页面导航、协议阅读与响应式主题；HTTP 认证响应为替身，未证明真实邮箱注册或成功登录 |

个人中心页面和接口适配代码已迁入，个人资料保存增加了真实组件的受控事务回归；该测试不连接真实数据库，本批仍没有运行新服务下的个人资料、自设和画像真实读写闭环。旧 `personal-browser.cjs` 使用 `business_available:false` 的旧 workspace 夹具，不能替代该项验收，未将它作为通过证据。

下一批按顺序执行：

1. 用隔离的新 client-server／数据库和可信 HTTPS 入口验证成功登录、刷新恢复、退出、账号切换，以及个人资料／头像／自设／画像保存。
2. 在同一隔离环境验证角色与故事保存重开、冲突、送审／撤回、发现分页和公开复制；涉及生成、OSS 的受控或真实依赖分别记录。
3. 用实际 publication id 从业务管理端打开用户端，核对登录后的目标恢复、角色／故事类型和已下架权限；用明确授权的测试设备另验 SK 手动连接网关。
4. 上述闭环通过后再开展 P5 的真实邮件、OSS、网关与部署切换验收；本批不部署。

本批没有把聊天、语音、社交、商业用户入口的依赖代码迁入标作这些模块的全量验收。


## 历史用户端启动说明

下列说明为 Vue 迁入批次当时的使用方式；当前 React 工程请使用 `xyuno-client/README.md`。

# xyuno-client

从旧 `xyuno/webapp2` 迁入的 Vue 3 + TypeScript + Vite 用户前端。沿用原 hash 路由、组件、样式与 `/webapp2/` 访问路径；本目录不包含旧 Node 后端。分阶段范围、页面对应和验收要求见[用户端迁入计划](../docs/CLIENT_MIGRATION_PLAN.md)。

本批目标是登录与个人中心、创作与内容发现，以及管理端到用户端的联动。前端共享状态和路由关联的其他页面会随依赖迁入；目录存在或构建成功不表示那些页面已完成实际业务验收。

## 本地运行

要求 Node.js ≥22.13，使用本目录的 `package-lock.json` 安装依赖：

```sh
cd /Users/markqin/xb-project/xyuno-remake/xyuno-client
npm ci
npm run dev
```

默认地址为 `http://127.0.0.1:18083/webapp2/`。Vite 只提供前端和开发代理，不启动数据库、后端或任务 worker。新业务服务的启动配置见[业务启动说明](../docs/BUSINESS_STARTUP.md)。不要为使用本前端启动旧 `webapp2/server.mjs`。

可先复制 `.env.example` 为本目录的 `.env.local`，再按开发环境填写地址：

```dotenv
CLIENT_API_ORIGIN=http://127.0.0.1:18085
CLIENT_GATEWAY_ORIGIN=http://127.0.0.1:18081
VITE_BUSINESS_ADMIN_URL=http://127.0.0.1:5173/
VITE_SERVICE_ADMIN_URL=http://127.0.0.1:5175/
```

| 浏览器路径 | 开发代理目标 | 行为 |
| --- | --- | --- |
| `/webapp2/api/` | `CLIENT_API_ORIGIN` | 去掉 `/webapp2` 前缀；包含用户 HTTP 和 WebSocket |
| `/webapp2/v1/` | `CLIENT_API_ORIGIN` | 去掉 `/webapp2` 前缀 |
| `/webapp2/app2-api/` | `CLIENT_API_ORIGIN` | 去掉 `/webapp2` 前缀，保留原客户端健康与兼容入口 |
| `/gateway/` | `CLIENT_GATEWAY_ORIGIN` | 保留路径，供原 SK 网关交互使用 |

这些配置是 Vite 服务器的代理地址，不是用户凭据。不要在前端配置中加入管理 Token、服务密钥、数据库连接串或供应商密钥。两个管理端继续从各自应用访问管理 API。旧嵌入式管理 hash 页面提供进入独立后台的链接，不传递任何凭据；开发模式默认指向 5173／5175，生产构建须显式配置两个 `VITE_*_ADMIN_URL`，缺失时显示配置提示。

邮箱登录保留 Cookie、CSRF 和可信 origin 规则。完整浏览器认证需配置 HTTPS 同源入口及后端 `WEBAPP2_PUBLIC_ORIGIN`；HTTP 页面能显示不代表真实邮箱登录已验收。不得通过移除 Secure、HttpOnly、SameSite 或修改 Cookie 路径使测试通过。

## 构建与静态发布准备

```sh
npm run build
```

构建执行 `vue-tsc --noEmit` 和 Vite 打包，产物为 `dist/`。`predev`／`prebuild` 从锁定的 `opus-recorder` 依赖准备浏览器音频资源，不需要旧项目的 `node_modules` 或运行目录。

部署时静态页面仍挂在 `/webapp2/`，并按上表配置同源 API／WebSocket 反向代理。Vite 开发代理不会被打入静态文件，`vite preview` 也不能替代正式同源代理和认证配置。本批没有执行部署。

## 管理端联动

- 业务运营后台：将 `VITE_CLIENT_APP_URL` 配为本用户端的完整 `/webapp2/` 地址。已发布角色和故事分别使用 `#cardDetail`、`#novelDetail`，携带 publication id 和 `tab=public`。管理员令牌不转交给用户端。
- 服务后台「测试客户端」：目标是独立的网关测试客户端，使用 bootstrap 的 `client_url`，默认网关 `:18081/client/`。接收页面位于仓库 `apps/gateway/client/`，通过校验来源、窗口和 launch 标记的 `postMessage` 接收 SK。它不是本目录的邮箱登录页，不应把 `client_url` 简单改成 `/webapp2/`。本地可在 `xyuno-service-admin` 执行 `npm run dev:sk-client`，然后配置 `bootstrap.clientUrl=http://127.0.0.1:18082/client/`；网关代理使用 `SK_TEST_GATEWAY_ORIGIN`，详见[服务管理端说明](../xyuno-service-admin/README.md)。

## 验证状态

范围内的回归命令为 `npm test`（草稿、创作预算、发现视图及个人资料保存组件）和 `npm run test:auth`（邮箱认证浏览器场景；使用受控认证响应，需 Playwright 浏览器可用）。实际命令、通过结果和未完成项集中记录在[迁入计划](../docs/CLIENT_MIGRATION_PLAN.md)。真实邮件、OSS、云端推理、设备及生产数据切换必须单列验收；不使用受控上游结果代替这些结论。
