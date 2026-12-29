# 玩家端接 v1：批 0 与批 1 实施设计（2026-12-29）

依据：[V4 功能差距清单](V4_FEATURES_ON_V1_GAP_20261229.md) 第 6 节批 0、批 1，第 7 节决定 1、2（用户 2026-12-29 已决定）。本文给编码代理按步骤实施，每步一个 commit。本文只做设计，未改代码，未运行 V4。

路径约定：`v2/` 指 V4 仓库 `/Users/markqin/xb-project/xyuno-v2`（只读）；`api/` 指 `xyuno-backend/services/xinyuzhou-api/src/`；`pw/` 指新目录 `xyuno-player-web/`。V4 行号取自本地工作树（`mark` `bc192cd`，下列文件在 `origin/main` 上行号未变的不另注）。

## 1. 结论

1. **V4 玩家端已经有一条"服务端会话"代码路径，接 v1 主要靠删除，不靠重写。** V4 的 `BusinessWorkspace` 把读写发到 `/api/v1` + 资源路径（`v2/packages/web-shared/src/services/business.ts:88-92,128-153`），回合走 `/conversations/:id/turns`、`/tasks/:id`、`/requests/:key` 与 `/api/v1/ws` 子协议 `xinban.business.v1`（同文件 `851-908`；`business-events.ts:40-41`）。这与 v1 Client 的路由一致（`api/api/router.ts:414-432`；`api/api/conversations/socket.ts:52`），因为两边都源自 webapp2。设备层只拦截 `/conversations*`、`/profile*`、`/assist/reply-hints`（`v2/packages/web-shared/src/services/local-chat/device.ts:60-62`），且只在 `/me` 返回 `device_chat` 时启用（`business.ts:340-343`）。v1 的 `/me` 不返回 `device_chat`（`api/` 内无此字段），浏览器里会自动走服务端路径。
2. **复制基线选 V4 `origin/main` `8c08553`。** 理由见 2.2。
3. **批 0 不需要改 v1 Client 代码。** 玩家端挂在 `/webapp2/`，由网关层把 `/webapp2/api/v1/*`、`/webapp2/app2-api/health` 去前缀转给 Client，Cookie `Path=/webapp2/`（`api/api/auth/browser-sessions.ts:17`）就与页面路径一致。`WEBAPP2_PUBLIC_ORIGIN` 设为玩家端源。
4. **网关（I4）静态比对已有结论**：V4 网关相对 v1 所用网关在账务 schema 上只做了追加（免费余额列、`adjust_free`），`billing.adjust` 签名和普通余额语义不变；另加了私密文本推理模式。批 1 不依赖这些变化，批 2 需要处理。见 4.2。
5. **阻塞与必须先定的点**：协议版本不一致（V4 `2026-11-24-internal-test-2`，v1 `2026-11-01-internal-test-1`，见 4.4）；V4 与 v1 的 contracts 运行时差异大，作品内容可能过不了 v1 服务端校验（见第 7 节 R1）。两者都不阻止开工，但批 1 验收前要有结论。

## 2. 目录与复制范围

### 2.1 目标目录

保留 V4 的相对目录结构，原有 `../../packages/...` 相对引用不用改：

```text
xyuno-player-web/
  package.json            新建，bun 管理，只含前端依赖
  bun.lock                bun install 生成
  README.md               新建：来源、基线、运行、检查
  SOURCE.md               新建：来源与许可标注（2.4）
  apps/player-web/        复制自 v2/apps/player-web（去掉 dist、站点服务）
  packages/web-shared/    复制自 v2/packages/web-shared
  packages/contracts/     复制自 v2/packages/contracts（前端专用副本）
  tests/                  新建：单元、集成、Playwright
```

`packages/contracts` 不与后端的 `xyuno-backend/packages/xinyuzhou-contracts` 合并。两者差异：后端副本 `runtime/` 43 个文件，V4 有 102 个；同名文件 23 个内容不同，V4 独有 68 个，后端独有 6 个（`diff -rq` 比对 `origin/main`）。批 1 合并会把前端改动带进后端校验，风险见 R1。

### 2.2 复制基线

| 候选 | 玩家相关路径相对分叉点 `18545739` 的变化 | 结论 |
| --- | --- | --- |
| `origin/main` `8c08553`（2026-12-27） | `apps/player-web`、`packages/web-shared`、`packages/contracts`、`package.json`、`package-lock.json` 共 51 个文件，+807/−293；含开场白美化、作品标签、停止生成前确认、FREE 上下文、旧浏览器钱包兼容等修复（`git log 18545739..origin/main` 21 个提交，含合并与回退） | **采用** |
| `mark` `bc192cd`（2026-12-29） | 同范围 8 个文件，+87/−4，全部是 iOS 宿主与 Apple 内购（`GuideNotice.vue`、`MembershipCenter.vue`、`PointsPurchase.vue`、`turn-cards.ts`、`vite.config.ts`、`product.ts`、`package.json`、`package-lock.json`） | 不作基线；批 7 做 A3、E3 时从 `mark` 补这 8 个文件的改动 |

理由：批 1 要的是玩家页面的现有修复，`mark` 多出的部分属批 7。差距清单第 0 节写的"`origin/main` 比 `mark` 多 10 个提交"是不计合并与回退的读数，本文按 `git log` 实数记 21 个。复制命令用 `git -C v2 archive 8c08553 apps/player-web packages/web-shared packages/contracts | tar -x -C xyuno-player-web`，不读 V4 工作树，自然不带 `.git`、`node_modules`、`dist`、`_tmp/`。

### 2.3 复制与排除清单

| 复制 | 说明 |
| --- | --- |
| `apps/player-web/{index.html,tsconfig.json,vite.config.ts,.gitignore,.prettierrc.json,.prettierignore}` | `vite.config.ts`、`tsconfig.json` 在 1-1 步改写（见 6.1） |
| `apps/player-web/src/**` | 12 个视图、69 个组件、46 个服务；1-2 步删除设备层文件 |
| `apps/player-web/resources/artwork/**`、`covers.sha256` | 内置作品封面，`v2/packages/web-shared/src/catalog.ts:12,36,60` 引用 `/artwork/*/cover.webp`；改放 Vite `public/artwork/` |
| `apps/player-web/resources/芯宇宙造物手册_写卡指南_第七版增补.html` | 写卡指南静态页，同上放 `public/` |
| `packages/web-shared/src/**` | 含字体与 OFL 许可文件 |
| `packages/contracts/{index.mjs,types.ts,package.json,README.md,runtime/**,lingxin/**}` | 1-2 步删除只被设备层引用的 `device-*.mjs` |

| 不复制 | 原因 |
| --- | --- |
| `v2/apps/player-web/dist/`、`main.mjs`、`site.mjs` | 构建产物与 V4 节点站点服务（`site.mjs` 按路径分流到 player-server、chat-server、admin-server）；v1 由 Nginx 静态托管 |
| `v2/apps/player-web/resources/legal.json` | 协议用 v1 `GET /api/v1/legal`（`api/api/legal.ts:7-9`），见 4.4 |
| `v2/apps/player-web/public/wxpay/` | 微信 JSAPI 收银页，属批 3（E1） |
| `v2/apps/admin-web/**` | V4 自带运营入口。`App.vue:3` 引入 `../../admin-web/index`，`tsconfig.json` 也包含 `../admin-web/**`；1-1 步删除这些引用与 `ProductAdmin`、`PromptAdmin`、`ControlAdmin`、`ProviderAdmin` 路由（`App.vue:55,82-87,411`） |
| `v2/apps/player-app/`、`v2/apps/player-ios/` | Android、iOS 宿主，批 7；`vite.config.ts` 里的 `android`、`ios` 构建插件在 1-1 步删除 |
| `v2/packages/server-runtime/`、`business-core/`、`apps/*-server`、`apps/gateway` | 服务端；`vite.config.ts:1` 只用了 `publicBasePath()`，改为本地常量 |
| `v2/tests/**`、`tools/**` | V4 的测试依赖 V4 服务端，重写为接 v1 的测试 |
| 任何 `.env*`、商户证书、密钥、`deploy/**` | 不复制凭据与生产配置 |

1-2 步删除（不迁的设备层与浏览器检测，差距清单第 5 节）：

- `packages/web-shared/src/services/local-chat/`（`device.ts`、`delivery.ts`、`material.ts`、`idle.ts`、`backup-transfer.ts`）与 `apps/player-web/src/services/local-chat/conversation-route.ts`；`business.ts` 中 `device` 字段与 `local()` 分流（`:87-88`）、`exportState` 的 `exportRooms`（`:329`）、`task()` 的本地分支（`:853`）。
- `apps/player-web/src/services/input-moderation.ts` 及 `ConversationPanel.vue:4,928,1109,1144` 的调用。v1 `/capabilities` 在服务端开启护栏时会返回 `input_moderation: true`（`api/api/router.ts:367-372`），不删就会去调 `/api/v1/moderation/token`。
- `apps/player-web/src/components/DeviceArchive.vue`、`services/backup-guidance.ts` 与 `.xybackup` 导出入口（批 7 的 J2 导入另做）。
- `packages/web-shared/src/services/local-test-session.ts` 与 `App.vue:41` 的本地测试会话（`/app2-api/local-test-session` 是 V4 站点服务独有）。
- `api.ts` 的 SK 直连与独立工作区模式：`Authorization: Bearer` 分支、`/gateway/v1/*` 路径改写（`api.ts:66-67`）、`/app2-api/state` 读写（`api.ts` `state()`/`save()`）、`/api/v1/local-chat*` 超时与候选窗口；`services/chat.ts`（`/gateway/v1/ws`、`/gateway/v1/requests`）。玩家端只用浏览器 Cookie 会话；用户持 SK 时走 `POST /api/v1/auth/exchange` 换 Cookie。
- `ndjson` 流式读取（`api.ts` 的 `TextDecoderStream` 分支）与 `contracts/runtime/stream-playout.mjs` 的边收边显。v1 回合结果只在 `task.done` 后经 `/requests/:key` 读取（`api/api/conversations/socket.ts:307`），不会有未检测文本到达浏览器。已交付全文的本地展示动效（`reply-reveal.ts`）不涉及未检测内容，保留。

### 2.4 来源与许可

- V4 仓库是本公司仓库（`origin https://github.com/XiBanLTD/xyuno-v2.git`），无根 `LICENSE`。`pw/SOURCE.md` 记录：来源仓库、提交 `8c08553`、复制日期、复制与排除清单、此后改动以 remake 提交为准。
- 第三方资源随文件保留许可：`packages/web-shared/src/assets/fonts/OFL.txt`、`Inter-OFL.txt`。npm 依赖的许可由锁文件追溯，不另抄。
- 不加文件头批注，不改原文件中的注释作者信息。

### 2.5 依赖与锁文件

V4 前端依赖写在仓库根 `package.json`，与服务端依赖混在一起（`pg`、`sharp`、`ws`、`ali-oss` 等）。`pw/package.json` 新建，只列前端与 contracts 用到的包，版本写 V4 `origin/main` `package-lock.json`（lockfileVersion 3）的解析值，精确版本，不写 `^`：

| 类别 | 包与版本 |
| --- | --- |
| dependencies | `vue` 3.5.43、`@lucide/vue` 1.54.0、`zod` 4.1.12、`qrcode` 1.5.4、`html2canvas` 1.4.1、`parse5` 8.0.1、`css-tree` 3.2.1、`@babel/parser` 7.29.9、`re2js` 2.10.0、`saxes` 6.0.0、`opus-recorder` 8.0.5、`@capacitor/core` 7.6.10 |
| devDependencies | `vite` 7.3.7、`@vitejs/plugin-vue` 6.0.9、`vue-tsc` 3.3.12、`typescript` 5.9.3、`@types/node` 22.20.5、`@types/qrcode` 1.5.6、`playwright-core` 1.66.1 |

- `@capacitor/core` 被 `player-platform.ts` 与 `turn-cards.ts` 引用，批 1 保留依赖，批 7 宿主再用。
- `playwright-core` 用 remake 已有版本（`xyuno-business-admin/package.json:57`），不用 V4 的 `playwright` 1.64.0。
- `@xinyuzhou/contracts` 不作为包依赖，沿用 V4 的相对路径引用。
- 1-1 步执行 `bun install` 生成 `bun.lock`，再用 `bun pm ls --all` 导出解析版本，与 V4 锁文件逐包比对直接依赖与传递依赖；差异写进该步 commit 说明。V4 的 `package-lock.json` 不复制，因此不存在"删旧锁文件"一步。
- `opus-recorder` 的 `recorder.min.js`、`encoderWorker.min.js`、`decoderWorker.min.js`（`web-shared/src/services/audio.ts:10,55,258`）在 V4 由站点服务从 `node_modules/opus-recorder/dist` 提供（`v2/packages/server-runtime/http.mjs:337-338,701-709`）。改为构建时复制到 `dist/vendor/`（Vite 插件或 `bun run` 前置脚本），开发时由 Vite 中间件映射同一目录。

### 2.6 构建与本地开发

- 挂载路径固定 `/webapp2/`：`paths.ts` 默认 `BASE_URL` 为 `/webapp2/`（`v2/packages/web-shared/src/paths.ts:2`），`appPath()` 把 `/api/v1/*`、`/app2-api/*` 都加此前缀。与 v1 Cookie `Path=/webapp2/` 一致。
- `vite.config.ts`：`base` 构建时 `./`、开发时 `/webapp2/`；端口 18083（V4 同值，`v2/apps/player-web/vite.config.ts:35`）。
- 开发代理（目标为本机 v1 Client，`scripts/run-business-admin.sh` 下默认 `127.0.0.1:18185`，即 `BUSINESS_ADMIN_PORT_BASE+5`，`scripts/run-business-admin.sh:65-67`；目标地址用环境变量 `PLAYER_WEB_CLIENT_ORIGIN` 传入，不写死）：

| 前端请求 | 转发到 Client | 备注 |
| --- | --- | --- |
| `/webapp2/api/v1/ws` | `/api/v1/ws` | `ws: true`；不改 `Origin` |
| `/webapp2/api/v1/social/ws` | `/api/v1/social/ws` | 同上 |
| `/webapp2/api/v1/**` | `/api/v1/**` | 去掉 `/webapp2` 前缀；不设 `changeOrigin`，保留 `Origin` 给 v1 的同源检查（`api/business/auth/browser-sessions.ts:57`） |
| `/webapp2/app2-api/health` | `/app2-api/health` | v1 中间件直接应答（`api/api/middleware/http-request.ts:74-77`） |
| `/local-private-assets/**` | 同路径 | 本地素材签名读取，v1 Nginx 已有同名 location（`deploy/versions/web/v1.conf:23`） |

- `/v1/session-widget` 角色卡挂件需要另一个主机名（`web-shared/src/components/ConversationSessionWidget.vue:30-40`），批 1 不配 `VITE_CARD_WIDGET_ORIGIN`，挂件显示"角色卡挂件暂不可用"。是否提供另列批 6。
- 脚本：`dev`（vite）、`build`（`vue-tsc --noEmit` 后 `vite build`）、`typecheck`、`test`（`bun test`）、`test:integration`、`test:e2e`。全部用 `bun run`。

## 3. 接口映射

v1 路由以 `api/api/router.ts`、`api/api/resources/controller.ts:8-42`、`api/runtime/product.ts:67-74` 汇总的 `social`、`library`、`commerce`、`operation` 路由表为准。表中"V4 调用"取自 `pw` 前端源码。状态：**直接**＝路径与主要字段一致；**适配**＝v1 有，形状或参数不同，玩家端改；**未开放**＝v1 没有，批 1 隐藏入口或显示未开放，括号内为归属批次。

### 3.1 登录与会话（决定 2：保留 v1 现规则）

| V4 调用 | v1 | 状态 | 处理 |
| --- | --- | --- | --- |
| `GET /api/v1/auth/capabilities`、`session`；`POST email-code`、`register`、`login`、`exchange`、`logout`、`appeal` | 同路径（`api/api/router.ts:256-280`；`api/api/auth/email.ts:34-47`；`api/api/auth/browser-sessions.ts:31-43`） | 直接 | 响应 `account_id`、`csrf_token` 与 V4 校验一致（`api/business/auth/browser-sessions.ts:111-113`）；写请求带 `X-CSRF-Token` |
| `register` 带 `friend_code` | v1 `fields` 不含该字段（`api/business/auth/email.ts:114`） | 适配 | 批 1 不发送 `friend_code`，注册页隐藏好友邀请码；邀请绑定属批 2（B3） |
| `POST reset-code`、`reset-password` | 无 | 未开放（批 4，B2） | 隐藏"忘记密码" |
| `POST feedback`（未登录反馈） | 无 | 未开放（批 4，G4） | 隐藏未登录反馈入口 |
| 401 `session_expired` 后提示重登 | v1 同码；跨浏览器会话并存（`api/business/auth/browser-sessions.ts:100-111`） | 直接 | 不实现 V4 的"另一浏览器登录踢下线"，删除相关提示文案 |
| `GET /app2-api/legal` | `GET /api/v1/legal`（`api/api/legal.ts:7-9`） | 适配 | 改路径；版本差异见 4.4 |
| `GET/POST /api/v1/platform/webapp/consent`、`GET platform/capabilities`、`platform/configurations` | 同路径（`api/api/router.ts:293-317`） | 直接 | — |
| `GET /app2-api/health` | 同路径（`api/api/middleware/http-request.ts:74-77`） | 直接 | — |
| `GET /api/v1/moderation/token`、`POST /moderation/report` | v1 保留给旧页（`api/api/router.ts:333-338`） | 不调用 | 1-2 步删除 |
| `POST /api/v1/presence`、`/account/activity`、`/account/deactivation` | 同路径（`api/api/router.ts:284`；`api/api/product/operation-routes.ts:9`） | 直接 | — |

### 3.2 账号资料、作品与创作

| V4 调用 | v1 | 状态 | 处理 |
| --- | --- | --- | --- |
| `GET /me?view=directory`、`/me/export`、`/me/drafts?key=`；`PATCH /me/preferences` | 同路径（`api/api/router.ts:362-364`；`controller.ts:8,23`） | 直接 | v1 不返回 `device_chat`、`support_attachments`、`support_conversation_diagnostics`，V4 代码在缺省时走服务端与通用附件路径 |
| `POST /migration/workspace`（`business.ts:165`） | 同路径（`controller.ts:22`） | 直接 | 显式导入、幂等；空结果不当成功 |
| `GET/POST /works`、`GET/PATCH/DELETE /works/:id`、`view=directory` | 同路径（`controller.ts:8-14,24-26`） | 直接 | 内容校验差异见 R1 |
| `POST /works/preview`、`/works/:id/preview` | 同路径（`api/api/router.ts:404-405`） | 直接 | 只读渲染 |
| `GET/POST /personas`、`/personas/:id` | 同路径 | 直接 | — |
| `GET/POST /publications`、`/publications/:id`；`/creator/reviews`、`/creator/applications` | 同路径（`controller.ts`；`operation-routes.ts:3-4`） | 直接 | 送审形成 Business 工单（K3） |
| `POST /assets`、`GET /assets/:id`、`/assets/:id/content` | 同路径（`api/api/router.ts:406-413`） | 直接 | V4 前端限 5 MB 与类型（`api.ts` `imageUpload`）保留 |
| `GET /catalog/works`、`/catalog/tags`、`/catalog/works/:id/{view,interaction}`、`POST like`、`/authors/:id` | 同路径（`api/api/product/library-routes.ts:8-16`） | 直接 | — |
| `GET/POST /api/v1/community/works/:id/comments`（`apps/player-web/src/services/discussion.ts:27`） | `GET/POST /catalog/works/:id/comments`（`library-routes.ts:15`） | 适配 | 改路径；回复、点赞（`parent_id`、评论点赞）未开放（批 4，G1） |
| `/library/{albums,collections,history,likes}`、`/discovery/works`、`POST /discovery/works/:id/copies` | 同路径 | 直接 | — |
| `POST /api/v1/card/import`（`components/CardImport.vue:54,76`） | 无 | 未开放（新增事项，建议并入批 6） | 隐藏"导入角色卡"；差距清单未列此项，批 1 结束时回填 |
| `GET /taxonomy?scope=&surface=` | 同路径（`api/api/router.ts:339-344`） | 核对 | 若 V4 页面调用，必须带 `scope`、`surface` |
| `POST /assist/{polish,character-draft,reply-hints,status-preview}` | 同路径（`api/api/router.ts:417-421`） | 直接 | `reply-hints` 原走设备层，删设备层后发服务端 |
| `GET /creator/center`、`/creator/works/:id/analysis` | 无 | 未开放（批 5，F2） | 隐藏创作者中心与作品数据分析入口 |

### 3.3 会话与消息（服务端持久）

| V4 调用 | v1 | 状态 | 处理 |
| --- | --- | --- | --- |
| `GET/POST /conversations`、`GET/PATCH/DELETE /conversations/:id`、`view=directory` | 同路径（`controller.ts:8,34-36`） | 直接 | 删设备层后由服务端处理 |
| `GET /conversations/:id/{view,messages,context,work-preview,memories,state,candidates,summaries,saves}` | 同路径（`controller.ts:10,17-18`） | 直接 | `view?candidates=latest`、`messages?limit&before_seq` 已支持（`api/api/conversations/message-query.ts`） |
| `POST /conversations/:id/{turns,summaries,close,candidates,inner-os}` | 同路径，入队任务（`api/api/router.ts:229,414-416`） | 直接 | 带 `Idempotency-Key` 与 `revision` |
| `GET /tasks/:id`、`POST /tasks/:id/cancel`、`GET /requests/:key` | 同路径（`api/api/router.ts:422-430`） | 直接 | 结果未知先按原键查（`business.ts:855-907`），不换键 |
| WS `/api/v1/ws`，`authenticate` 不带 `api_key`、`task.subscribe`、`task.done` | 同协议；无 `api_key` 时按 Cookie 认证并监听吊销（`socket.ts:139-157`） | 直接 | 断开不取消任务 |
| `POST /conversations/:id/{rollback,saves,candidates/:cid/select,saves/:id/restore}`、`PATCH /state`、`/appearance`、`memories` 增改删 | 同路径（`controller.ts:33-42`） | 直接 | — |
| `POST /conversations/:id/{read,shares}`、`GET /shares/:id` | 同路径（`api/api/conversations/product.ts:12`） | 直接 | 同键重试返回原链接（C8，验收核对） |
| `GET/PATCH /profile`、`/profile/settings`、`/profile/facts/:id` | 同路径（`controller.ts:8,30-31`） | 直接 | 原走设备层 |
| `GET /api/v1/models`、`/capabilities` | 同路径（`api/api/router.ts:365-372`） | 直接 | `input_moderation` 字段仅用于展示，不触发浏览器检测 |
| 语音：`/voices`、`/voices/registrations`、`/voices/:id/prepare`、`/voices/tts`、`/voices/jobs/:id[/audio|/stream|/cancel]` | 同路径（`api/api/voices/controller.ts`） | 直接 | 音频与 NDJSON 不按 JSON 解析 |
| `POST /api/v1/local-chat*`、`/backups/preview`、`/local-chat/backup*` | 无 | 删除 | 设备层 |
| `GET/POST /api/v1/chat-turn-cards`（`services/turn-cards.ts:21`） | 无 | 未开放（批 2，D1/D2） | 会话页不显示电卡选择 |
| 回合报价确认（C12） | 无 | 未开放（批 2，D1） | 不显示报价确认；停止生成前确认（`origin/main` `8c08553`）保留 |
| `POST /api/v1/support/assistant` | 无 | 未开放（批 6，C6） | 隐藏客服小助手，保留人工工单入口 |

### 3.4 社群、客服、举报

| V4 调用 | v1 | 状态 | 处理 |
| --- | --- | --- | --- |
| `/social/{users,relations,relations/:id,friends/:id/accept,posts,posts/:id,posts/:id/comments,posts/:id/like,comments/:id,threads,threads/:id,threads/:id/messages,threads/:id/read,threads/:id/members,events}`、`POST /social/events/read` | 同路径（`api/api/product/social-routes.ts:3-19`） | 直接 | 事件游标与读回执保留 |
| `GET /social/inbox?view=summary` | v1 忽略 `view`，返回完整 `threads` 与 `unread`（`api/business/product/social.ts:327-335`） | 适配 | 功能可用，读取更重；摘要视图属批 4（G2） |
| `POST /social/events/read-items`（`MessageNotifications.vue:67`） | 无 | 适配 | 改为按类别 `POST /social/events/read`；逐条已读属批 4（G2） |
| WS `/api/v1/social/ws` | 同路径（`deploy/versions/web/v1.conf:32`） | 直接 | — |
| `GET/POST /support/tickets`、`GET/PATCH /support/tickets/:id`、`POST /support/tickets/:id/messages` | 同路径（`operation-routes.ts:6-8`）；字段 `subject`、`text`、`attachments`（≤6 个 `asset_*`）（`api/business/product/operations.ts:128,158,169-176`） | 适配 | 附件走 `POST /assets` 后传 `asset_*`。V4 `FeedbackFloat.vue:148-162` 在 `support_attachments` 为假时已用通用上传，可直接用；视频、页面快照、`conversation_id` 不发送（批 4，G4） |
| `POST /support/tickets` 带 `charge_entry_id`、`page`、`viewport`、`diagnostics`（`WalletChargeQuestion.vue:39-47`） | v1 `fields` 不含 | 未开放（批 2，D3） | 隐藏"对这笔消耗有疑问" |
| `GET/POST /api/v1/support/attachments` | 无 | 未开放（批 4，G4） | 不调用 |
| `POST /reports`（`target_type`、`target_id`、`reason`） | 同路径与字段（`operations.ts:97`） | 直接 | 形成 Business 举报工单 |
| `GET /badges`、`POST /badges` | 无 | 未开放（批 4，F3） | 个人页不显示徽章 |
| `POST /commerce/notices/claim` | 无 | 未开放（批 4，G3） | 通知列表不显示"领取" |
| `GET/PATCH /safety`（青少年模式） | 同路径（`api/runtime/product.ts:73`） | 直接 | — |
| `GET /announcements`、`/announcements/:id` | 同路径（`api/api/router.ts:345-348`） | 直接 | — |

### 3.5 沙箱钱包与增长

V4 的玩家端同时有两套钱包页：旧 webapp2 同源的 `ProductHub.vue`（`/commerce/*`、`/growth/*`，`views/ProductHub.vue:364-387,645-657`）和 V4 新增的积分中心（`WalletOverview.vue`、`PointsPurchase.vue`、`MembershipCenter.vue`、`CheckinJourney.vue`、`DailyTasks.vue`、`MembershipDailyReward.vue`，调用 `/points/*`、`/wallet/*`）。批 1 用前者接 v1 沙箱，后者整体未开放。

| V4 调用 | v1 | 状态 | 处理 |
| --- | --- | --- | --- |
| `GET /commerce/{catalog,wallet,ledger,memberships,inventory,earnings}`、`GET/POST /commerce/{orders,checkins,withdrawals}`、`POST /commerce/orders/:id/pay-sandbox`、`/refund`、`/commerce/cdk/redeem`、`/commerce/inventory/:id/equip` | 同路径（`api/api/product/commerce-routes.ts:3-15`） | 直接 | 沙箱支付不是实际收款；结果未知保留原订单（`ProductHub.vue:645-664` 已有"继续此订单"） |
| `GET /growth/invite`、`POST /growth/invite/claim`、`GET /growth/activities`、`POST /growth/activities/:id/{join,claim}` | 同路径（`commerce-routes.ts:16-21`） | 直接 | 不调用 `POST /growth/invite/bind`（差距清单 B3） |
| `GET /commerce/wallet?sources=1` | v1 忽略未知查询，返回单类余额 | 适配 | 余额分类展示未开放（批 2，D2/D3） |
| `GET/POST /growth/checkin`、`POST /growth/checkin/makeup`（`CheckinJourney.vue:125-126`；`services/checkin.ts:14`） | `GET/POST /commerce/checkins` | 适配 | 签到改用 ProductHub 的 `/commerce/checkins`；补签未开放（批 2，D2） |
| `/wallet/{entries,sources,profile}`、`/points/*`（packs、orders、membership-orders、timed-rewards、daily-tasks、checkin-cards、first-recharge-record、apple-receipts、membership-daily-claims） | 无 | 未开放（批 2 D1–D3；批 3 E1/E2/E5；批 7 E3） | 积分中心、充值、会员开通、每日任务入口显示未开放 |

### 3.6 未开放入口的统一处理

V4 已有页面可用性表 `packages/web-shared/src/v1023.ts`（`availability: 'v1' | 'v2' | 'deferred' | 'internal'`，`v1023.ts:10-20`），`App.vue:381` 已按它决定是否显示返回首页按钮。批 1 在此表把 3.1–3.5 中"未开放"的页面标为 `deferred`，写 `reason`（例如"充值功能即将开放"）。导航与按钮按 `deferred` 隐藏；深链进入显示同一个"功能暂未开放"空态，不发请求。页面内的单个按钮（徽章、领取、导入角色卡、小助手、补签）按同一张清单在组件内隐藏。清单放 `pw/apps/player-web/src/services/v1-availability.ts`，由测试逐项断言。

### 3.7 需要 v1 新增接口的事项

批 1 不新增、不修改 v1 接口。以下差异在批 1 用"适配"或"未开放"处理，v1 侧的新增归入后续批次：

| 事项 | 归属 | 原因 |
| --- | --- | --- |
| 找回密码、注销后重注册、未登录反馈 | 批 4（B2、G4） | v1 邮箱认证没有这些动作 |
| 注册时绑定好友码 | 批 2（B3） | 邀请双向奖励规则未实施 |
| 逐条已读、收件箱摘要视图、评论回复与点赞 | 批 4（G1、G2） | v1 社交表无对应结构 |
| 角色卡导入 `card/import` | 建议批 6 | 解析与校验在 V4 player-server；需回填差距清单 |
| 回合报价、电卡、四类余额、积分中心 | 批 2、批 3 | 钱包与支付 |
| 客服小助手、角色卡挂件主机 | 批 6 | 对话增强 |
| 创作者中心与作品分析 | 批 5 | 创作者收益 |

## 4. 批 0：v1 侧准备

### 4.1 用户 HTTPS、Cookie Path、API 路径与 `WEBAPP2_PUBLIC_ORIGIN`

**现状**

| 项 | 现状 | 位置 |
| --- | --- | --- |
| Cookie | `__Secure-xyuno_session`，`Path=/webapp2/; HttpOnly; Secure; SameSite=Lax`，30 天 | `api/api/auth/browser-sessions.ts:6,17` |
| 同源检查 | 认证与写请求要求 `Origin` 恰等于 `WEBAPP2_PUBLIC_ORIGIN`，且 `Sec-Fetch-Site` 不是 `cross-site`；未配置时 `publicOrigin` 为空，全部拒绝 | `api/business/auth/browser-sessions.ts:57`；`api/runtime/config.ts:103` |
| Client 路由 | 只认根路径 `/api/v1/*`、`/app2-api/health`，不认 `/webapp2/` 前缀 | `api/api/router.ts:226,438-450`；`api/api/middleware/http-request.ts:74` |
| 固定 Docker | `WEBAPP2_PUBLIC_ORIGIN: http://v1.localhost:22801`；Nginx 把根 `/api/v1/` 转给 Client，`/webapp2` 返回 404 | `deploy/versions/compose.v1.yaml:12`；`deploy/versions/web/v1.conf:27-40,54` |
| 本地脚本 | 未配置时默认 `WEBAPP2_PUBLIC_ORIGIN=http://127.0.0.1:5188` | `scripts/run-business-admin.sh:222-224` |
| V4 玩家端 | 所有 API 走 `<挂载>/api/v1/*`，挂载默认 `/webapp2/`；邮箱认证要求安全上下文 | `v2/packages/web-shared/src/paths.ts:2-6`；`email-auth.ts:12-13` |

**差距**：浏览器只在 `/webapp2/` 下发送 Cookie，而 Docker 只在根路径暴露 API；`WEBAPP2_PUBLIC_ORIGIN` 只有一个值，现在指向管理端 22801 或 5188。

**做法（只改部署配置与本地脚本，不改 Client 代码与 Cookie）**

1. 玩家端用独立源（独立主机名或端口），静态文件挂在 `/webapp2/`。
2. 该源的 Nginx server 块：`location = /webapp2/api/v1/ws` 与 `= /webapp2/api/v1/social/ws` 升级 WS 后转 `/api/v1/ws`、`/api/v1/social/ws`；`location ^~ /webapp2/api/v1/` 转 `/api/v1/`（`proxy_pass http://client/api/v1/;` 去前缀）；`location = /webapp2/app2-api/health` 转 `/app2-api/health`；`/local-private-assets/` 照搬 `v1.conf:23`；`/webapp2/` 静态与 SPA 回退；其他路径 404。透传 `Origin`、`Sec-Fetch-Site`、`Cookie`。
3. `WEBAPP2_PUBLIC_ORIGIN` 设为玩家端源。管理端不使用用户 Cookie 会话（管理凭据与用户 SK 分开），改值不影响管理端登录；`run-business-admin.sh` 的默认值 5188 只供旧联调，玩家端本地开发时显式传 `WEBAPP2_PUBLIC_ORIGIN=http://127.0.0.1:18083`。
4. HTTPS：正式环境由入口终止 TLS。本地验收两种：`http://127.0.0.1:18083`、`http://v1.localhost:<端口>` 在 Chromium 中属于安全上下文，可写 `Secure` Cookie；另做一次本地自签证书 HTTPS 验收（证书本地生成，不入库，Playwright `ignoreHTTPSErrors`）。
5. 未采用的方案：把 Cookie Path 改成 `/`。它改了 v1 现有会话边界，而且会让同源的其他页面也带上用户 Cookie。

**批 0 验收**：用户在 HTTPS 下注册或登录、`GET /auth/session` 恢复、带 CSRF 的写入（创建作品）、退出后旧 Cookie 失效、WS 认证与 `task.subscribe`、断开重连后按原 `request_id` 订阅。以上用 Playwright 对真实 v1 Client（隔离库）执行；缺 `Origin` 或跨站写入返回 `origin_not_allowed`。

### 4.2 网关版本与账务 schema（I4）

**比对对象**：remake 的 `apps/gateway/` 只有测试页 `client/`，没有 C++ 源码。v1 所用网关来自原 xyuno 仓库，按根 `AGENTS.md` 的 1212 对照点 `fddef8b7` 取 `apps/gateway`；V4 取 `v2/apps/gateway`。V4 `mark` 与 `origin/main` 的网关目录完全相同（`diff -rq` 无差异），最后一次网关提交是 `6d763dc`（2026-12-18）。原 xyuno 当前 `HEAD` `114ccc0` 相对 `fddef8b7` 在网关上另有 3 个文件 +5/−9。

**方法（可重复）**：`git -C xyuno archive fddef8b7 apps/gateway` 与 `git -C xyuno-v2 archive origin/main apps/gateway` 解到临时目录后 `diff -rq`、`diff -u`；不构建、不运行。需比对的文件：`migrations/001_initial.sql`、`migrations/002_billing.sql`、`src/{server,service,control,upstream}.{cpp,hpp}`、`tests/integration.py`、`README.md`。另比对 Client 自带账务 DDL `xyuno-backend/services/xinyuzhou-api/backend/billing/002_billing.sql` 与网关 `002_billing.sql`。

**结论（静态）**：

| 文件 | 差异行 | 内容 |
| --- | --- | --- |
| `migrations/001_initial.sql` | 0 | 相同 |
| `migrations/002_billing.sql` | 39 | 追加：`billing.wallets` 加 `free_balance`、`free_held`；`billing.entries` 加 `free_amount`、`free_held_change`；`wallet_view` 多返回免费余额；`adjust` 改为调用新增的 `adjust_bucket(…, is_free=false)`，并新增 `adjust_free`。全部是 `ADD COLUMN IF NOT EXISTS` 与 `CREATE OR REPLACE`，`billing.adjust(t,u,op,delta,why,meta)` 签名不变，普通余额的校验、幂等冲突与入账结果不变 |
| `src/service.cpp` | 93 | 新增私密文本推理（`ephemeral-v1/v2`）：HMAC 指纹、不保存 `user_text`、不可重放、`private_text_status`；不可变策略版本 `immutable_policy`；`external_reserve`、`external_finish` 不再保存用户与助手原文（写空串） |
| `src/server.cpp` | 56 | 新路径 `/internal/v1/inference/ephemeral`、`…/ephemeral/status`；`X-Xinban-Content-Mode`、`X-Xinban-Expected-Policy-Hash` 头；受 `GATEWAY_ENABLE_EPHEMERAL_TEXT`、`GATEWAY_ENABLE_IMMUTABLE_POLICY` 控制 |
| `src/control.{cpp,hpp}`、`upstream.cpp`、`service.hpp` | 10、4、2、2 | 配套上面的策略解析 |
| Client `backend/billing/002_billing.sql` 对 1212 网关 | 4 | 网关的 `task_purpose` 白名单多 `metered_user`、`panel_continuation`，Client 副本没有 |

对批次的影响：

- 批 1：玩家端经 v1 Client 推理，不调用网关私密模式，不依赖上述变化。
- 批 2（D1、D2）：若 Client 与网关共用 `billing` schema，V4 的追加迁移对现有函数是兼容扩展，但 v1 按 K9 应在 Client 侧新增迁移与函数，不直接套用 V4 网关迁移；`task_purpose` 白名单的不一致要先查清哪一份是运行库的实际定义。
- 原文不落网关库（`external_*` 写空串）与 v1 的留痕设计相关，交给 [对话留痕方案](V4_CHAT_AUDIT_TRAIL_DESIGN_20261223.md) 决定，不随批 1 处理。
- 未核实：v1 固定 Docker 的上游 `18081` 实际运行哪一版网关二进制、运行库里 `billing` 函数的真实定义。需运维在运行主机执行 `\df+ billing.*` 与网关 `--version` 或构建提交号，结果补进本节。

### 4.3 V4 数据盘点（运维在 V4 主机执行，本文不执行）

要求：在 V4 库的只读副本上执行；会话开头 `SET default_transaction_read_only = on; SET statement_timeout = '60s';`；只输出计数、总量与分布，不输出邮箱、正文、密钥、订单号；结果存 CSV，带执行时间与库版本。表名按 V4 DDL（差距清单第 3 节），schema 以实际库为准。

| # | 盘点项 | SQL 要求 | 用途 |
| --- | --- | --- | --- |
| Q1 | 全库表行数与大小 | `pg_stat_user_tables.n_live_tup`（估算）＋ `pg_total_relation_size`，按大小降序 | J1 工作量与停写窗口估算 |
| Q2 | 关键表精确行数 | 账号、邮箱身份、作品、发布、人设、社交帖子与评论、私信、事件、工单与消息、商品、订单、钱包、分录、资产，逐表 `count(*)` | J1 |
| Q3 | 账号分布 | 按租户、状态（正常、停用、注销）、是否内测、最近 30/90 天活跃计数 | 迁移批次划分 |
| Q4 | 钱包 | 钱包行数；`balance`、`free_balance`、`held`、`free_held` 大于 0 的账户数与合计；`billing.timed_grants`、`timed_allocations` 未到期批次数与合计；`billing.entries` 行数与最早、最晚时间 | D2 余额无损迁移 |
| Q5 | 在途事项 | 各渠道订单按状态计数（待付、已付未发货、待核）；`wechat_discrepancies`、`payment_disputes` 未结数；`billing` 预留未结数；`creator_revenue_daily` 未结日 | J3 切换前排空 |
| Q6 | 资产与对象 | `assets` 按 `storage_origin`、`purpose`、`media_*` 分组的数量与字节合计；`media_store`、`media_copy` 行数；`chat_media_assets` 数量 | I1、J1 |
| Q7 | 外置展示图 | `presentation_changes` 行数；含外置展示图的作品与发布数（判定字段按 `v2/docs/architecture/runtime.md:137-145` 确认） | I2 |
| Q8 | 创作者 | 有电池包余额的作者数与合计；`creator_revenue_rules` 版本数 | F1 |
| Q9 | 备份解封 | 保存账号备份密钥记录的表（编码前从 `v2/packages/business-core/auth/backup-envelope.mjs` 确认）行数，及开过设备会话的账号数 | J2（决定 3） |
| Q10 | 能力开关 | 各租户 `app.capabilities.input_moderation` 及 `V4_CHAT_BILLING`、`V4_DAILY_BENEFITS`、`V4_TEST_COMMERCE` 的取值分布 | 差距清单未核实 6 |
| Q11 | 库信息 | `version()`、`pg_database_size`、扩展列表 | 迁移工具兼容性 |

### 4.4 协议版本

V4 玩家协议 `2026-11-24-internal-test-2`（`v2/apps/player-web/resources/legal.json`），v1 `2026-11-01-internal-test-1`（`api/business/legal/catalog.ts:3-4`）。v1 要求配置版本等于内置版本（`api/business/legal/service.ts:5-9`），注册同意按此版本记录。批 1 玩家端显示 v1 的协议与版本。V4 用户已同意的是新版本；若要沿用 V4 文本，需把 V4 文档与版本作为 v1 的协议更新单独提交，并由用户确认，不在批 1 顺带改。

## 5. 约束

1. v1 现有接口协议、业务流程、权限、租户隔离、幂等、revision、分页、异步任务和结果未知处理不变；差异一律在玩家端适配或标"未开放"。3.7 之外如发现必须改 v1，停下记录，不在批 1 实施。
2. v1 Client 仍为多实例共用一个 Client 库、完整 worker 全库唯一（K8）。批 1 的本地验收只起一个 Client 实例和一个 worker；多实例验证在批 7。
3. 不复制 V4 的凭据、`.env`、商户证书、生产配置、数据库与运行状态；`pw` 中出现的 V4 线上地址（若有）改为相对路径或环境变量。
4. 玩家端是 Vue 3 + Vite，沿用 V4 玩家端界面设计，不套用管理端的 React + shadcn/ui 与 `docs/ADMIN_UI_GUIDELINES.md`；包管理用 bun。
5. 浏览器不做输入检测、不收发未检测的生成内容；护栏只在 Client 服务端（K6）。
6. 不建立嵌套 Git；不部署。

## 6. 批 1 分步

每步一个 commit，只纳入该步文件；每步结束时 `bun run typecheck`、`bun run build`、`bun run test` 通过。集成与 E2E 用隔离库：`scripts/run-business-admin.sh` 起 Client、worker、Business（本地开发库 `xyuno_client_admin_local`），上游用受控桩（该脚本的 `WEBAPP2_UPSTREAM=http://127.0.0.1:19999`）与护栏桩，不连生产。

测试分层：

- **单元**（`bun test`）：适配函数（路径改写、字段裁剪）、`v1-availability` 清单、任务恢复逻辑（mock fetch）。
- **集成**（`bun test`，对真实本地 Client）：直接调用 `pw` 的 `GatewayApi`/`BusinessWorkspace`，在 Node 环境用 `fetch` 与 Cookie jar 执行登录、读写、任务与 `/requests/:key` 恢复。
- **E2E**（Playwright，`playwright-core` 1.66.1，复用本机 Chromium，参考 `xyuno-business-admin/scripts/communication.integration.mjs` 与 `package.json:13` 的 `test:communication` 写法）：启动 `pw` 开发服务器（代理到本地 Client），走页面操作。

### 6.1 步骤

| 步 | 内容 | 验收 |
| --- | --- | --- |
| 1-1 复制基线并能构建 | 按 2.2、2.3 从 `8c08553` 复制；新建 `package.json`、`bun install`、`bun.lock`；改 `vite.config.ts`（去 `server-runtime` 引用、去 `android`/`ios` 插件、2.6 的代理与 vendor 映射）；`tsconfig.json` 去 `../admin-web/**`；`App.vue` 去运营路由；资源移到 `public/`；写 `README.md`、`SOURCE.md`；根 `.gitignore` 忽略 `xyuno-player-web/node_modules`、`dist` | `bun run build` 通过；依赖版本对照表进 commit 说明；`git ls-files xyuno-player-web` 不含 `.git`、`dist`、`node_modules`、`.env*` |
| 1-2 去掉设备层与浏览器检测 | 按 2.3 删除列表执行；删除后无引用的 `contracts/runtime/device-*.mjs` 一并删 | `rg "local-chat|moderation/token|moderation/report|/gateway/v1|app2-api/state|local-test-session|ndjson"` 在 `pw/apps`、`pw/packages/web-shared` 无结果；构建通过；单元测试断言 `BusinessWorkspace` 对 `/conversations`、`/profile`、`/assist/reply-hints` 发往 `/api/v1` |
| 1-3 登录与会话接 v1 | 3.1 各项：认证动作集合裁剪、注册不发 `friend_code`、协议改 `/api/v1/legal`、同意走 `platform/webapp/consent`、去掉"另一浏览器登录"提示；SK 用户经 `auth/exchange` | 集成：注册（本地邮件桩）、登录、`session` 恢复、写入带 CSRF、退出后 401；E2E：登录页到首页，刷新保持登录；同账号两个浏览器上下文同时在线（v1 规则） |
| 1-4 浏览与作品 | 3.2 各项：发现、目录、作者页、收藏、历史、创作（角色、故事、人设）、上传图片、预览、送审与发布；评论改 `/catalog/works/:id/comments`；隐藏导入角色卡、创作者中心、作品分析 | 集成：作品创建、PATCH 带旧 revision 返回冲突、送审后 Business 出现审核工单、审核决定执行后作品状态变化（回执）；E2E：创建角色卡并送审 |
| 1-5 会话与消息 | 3.3 各项：建会话、回合、候选、回滚、存档、记忆、分享、总结、语音；去流式；隐藏电卡、报价、小助手 | 见 6.2 的护栏与恢复用例 |
| 1-6 社群、客服、举报 | 3.4 各项：关注、帖子、评论、私信、通知（按类别已读）、客服工单（文字与 `asset_*` 图片）、举报；隐藏徽章、通知领取、小助手、未登录反馈、钱包疑问工单 | 集成：举报后 Business 出现举报工单，处理决定经内部命令执行后 Client 状态变化；客服工单 Business 回复后玩家端可读并更新已读；E2E：提交带图片的反馈 |
| 1-7 沙箱钱包 | 3.5：ProductHub 的商品、沙箱下单与支付、签到、兑换码、库存、邀请领取、活动、提现申请；积分中心各页 `deferred` | 集成：同一 `Idempotency-Key` 重放下单只生成一单；`pay-sandbox` 超时后"继续此订单"不重复下单；提现申请形成 Business 工单 |
| 1-8 未开放入口 | 3.6：`v1023.ts` 标 `deferred`；`v1-availability.ts` 汇总按钮级隐藏；统一空态 | 单元：清单每项有对应页面或组件断言；E2E：逐个深链进入显示"功能暂未开放"，网络面板无对应请求（Playwright 拦截断言） |
| 1-9 批 1 验收 | 汇总 6.2 的 E2E 与集成用例为 `bun run test:e2e`；验收记录写 `docs/records/player-web-v1-20261229/`（命令、结果、截图路径） | 6.2 全部通过；未通过项如实记录 |

### 6.2 批 1 验收用例（细化差距清单第 6 节）

| 要求 | 用例 | 方式 |
| --- | --- | --- |
| 每轮护栏三次检测 | 一轮回合在护栏桩上恰好记录输入、上下文、输出 3 次检测（`api/runtime/inference-moderation.ts:198-228`）；改写后发送、候选、重新生成各验一次；输出被拒时玩家端显示拒绝提示，不显示被拒文本 | 集成（护栏桩计数）＋E2E |
| 缓冲交付 | 上游桩分段慢速返回时，浏览器在 `task.done` 前收不到任何回复文本（Playwright 监听 WS 帧与 HTTP 响应，断言无 `text.delta` 与部分文本） | E2E |
| 断网刷新恢复 | 提交回合后立即 `context.setOffline(true)`，再恢复并刷新页面；页面按原 `request_id` 经 `/requests/:key` 取回结果；上游桩只收到 1 次生成请求；任务进行中关闭 WS 不取消任务 | E2E＋上游桩计数 |
| 结果未知不重发 | 拦截 `POST /turns` 响应使其失败，玩家端改查 `/requests/:key`，不换键重发；404 时提示可稍后查询，不自动新建回合 | 集成 |
| 送审、举报、客服形成 Business 工单并执行回执 | 送审、举报、客服三类各一条：Business 工作单出现、决定、Client 执行回执、玩家端读到最终状态；决定保存但 Client 未执行时玩家端不显示为已生效 | 集成（Business API）＋E2E（玩家端读回） |
| 跨账号访问被拒 | 账号 B 读写账号 A 的作品、会话、`/tasks/:id`、`/requests/:key`、工单、私信线程、素材内容，均为 403/404，且不泄露存在性差异以外的信息 | 集成 |
| 跨租户访问被拒 | 两个租户各一账号，对已发布作品、作者页、社交关系、工单重复上一行；发现页不出现另一租户的作品 | 集成 |
| 未开放入口不发请求 | 1-8 的清单 | E2E |
| 选段分享同键重放（C8） | 同一键两次创建返回同一链接；撤回后再用原键不新建 | 集成 |

### 6.3 不在批 1

A2、A3（宿主）、模型卡失败率分档核对（C9，仅核对阈值，可在 1-5 顺带记录结论，不改代码）、批 2–7 的所有新增接口。

## 7. 风险与编码前先验证的点

| # | 风险 | 先验证 |
| --- | --- | --- |
| R1 | **作品内容校验差异。** V4 前端用新版 contracts（开场白美化、状态栏、XML 面板等，`origin/main` 21 个提交中多个改了内容结构），v1 服务端用后端 contracts 校验与渲染（`works.preview`、作品写入）。V4 前端生成的内容可能被 v1 拒绝（`invalid_*`）或渲染不一致 | 1-1 后立即：用 `pw` 前端创建 V4 三个内置作品与一张含开场白美化的角色卡，经 v1 `POST /works`、`/works/preview` 写入与渲染，记录被拒字段。若有，列出差异，交用户决定是否同步后端 contracts（属 v1 改动，不在批 1 顺带） | **（2026-12-29 已实测，见第 8 节 8.2：手动创建的角色卡被 v1 拒绝，快速创建卡的 SVG 被改写；用户选（a）后已在 v1 解决，见 8.6）**
| R2 | `__Secure-` Cookie 在 `http://127.0.0.1` 下的写入与发送 | 1-3 前用 Playwright Chromium 实测；不行则本地改用自签 HTTPS | **（已验证：Chromium 在 `http://127.0.0.1` 下可写入并发送 Secure Cookie，不需要自签 HTTPS，见 8.3）**
| R3 | `WEBAPP2_PUBLIC_ORIGIN` 只有一个值，若有其他用户页面（如 `xyuno-client/legacy` 联调）依赖旧值会失效 | 批 0 改值前检索仓库对 `WEBAPP2_PUBLIC_ORIGIN` 的使用（`scripts/run-business-admin.sh:222-224`、`deploy/versions/compose.v1.yaml:12`、`scripts/local/business.env.example:14`） |
| R4 | `fields()` 拒绝未知字段：V4 请求里可能还有本文未列出的 V4 新增字段（如工单 `conversation_id`、钱包 `sources`） | 1-3 至 1-7 各步对每个写接口跑一遍集成用例；凡 400 `invalid_field` 的都补进 3 节表 | **（登录页已发现两项，见 8.3；其余各步继续补）**
| R5 | V4 页面依赖 `/me` 中 v1 没有的字段（如会员档位、四类余额、`support_*`）而报错或空白 | 1-3 后用 v1 `/me?view=directory` 实际响应跑一遍各页面，记录报错 | **（登录后主页面巡检结果见 8.3）**
| R6 | 任务等待时长：v1 缓冲交付后首字延迟变为整段生成加检测时间，V4 的 `TASK_WAIT_TIMEOUT_MS` 与等待文案按流式设计 | 1-5 用上游桩模拟 60 秒以上的生成，确认不误报失败，文案不暗示"正在输出" |
| R7 | `social/inbox` 无摘要视图，每次读完整线程列表，账号私信多时首页变慢 | 1-6 用 100 个线程的账号测首页耗时，结果写入验收记录 |
| R8 | 协议版本不一致（4.4） | 批 1 验收前由用户决定是否更新 v1 协议 |
| R9 | V4 `origin/main` 是否就是线上玩家端版本 | 向运维确认线上构建提交；不同则在 `SOURCE.md` 记录差异 |
| R10 | 角色卡导入未列入差距清单 | 批 1 结束时回填差距清单第 4 节 |
| R11 | 本地 Client 端口与 `run-business-admin.sh` 的其他会话共用（另一会话正在改 `scripts/lib/local-service-*`） | 实施时只读该脚本，玩家端开发服务器通过环境变量指向 Client，不改脚本 |

## 8. 实施记录（批 1 步骤 1-1、1-2、1-3，2026-12-29）

### 8.1 提交与结果

| 步 | commit | 内容 | 验证 |
| --- | --- | --- | --- |
| 1-1 | `f8d22e79` | 从 V4 `8c08553` 复制基线，新建 bun 工程，去运营入口与 Android 构建插件，`vendor-plugin` 提供 opus-recorder worker | `bun run typecheck`、`bun run build` 通过；依赖核对见下 |
| R1 | `80b09a37` | R1 实测脚本 `tests/r1/` 与 V4 夹具 `tests/fixtures/v4/` | 结果见 8.2 |
| 1-2 | `21a52c15` | 删除设备层、浏览器端输入检测、SK 直连、NDJSON、本地测试会话 | 类型检查、构建、单元测试 12 项通过；2.3 指定的 `rg` 检索无结果 |
| 1-3 | `a929c033` | 登录与会话接 v1：开发服务器转发、认证动作裁剪、注册身份、协议路径 | 单元 24 项、集成 11 项（真实 Client）、E2E 3 项（Chromium）通过；类型检查、构建通过 |

依赖核对（`bun install` 解析 94 个包，对照 V4 `package-lock.json`）：19 个直接依赖与设计 2.5 一致；12 个包版本与 V4 锁文件不同。`playwright-core` 1.66.1（V4 1.64.0）是设计指定。其余 11 个是传递依赖，bun 解析到较新版本：`@babel/helper-string-parser`、`@babel/helper-validator-identifier` 7.29.20（7.29.7）、`@babel/types` 7.29.20（7.29.8）、`@rolldown/pluginutils` 1.1.2（1.0.1）、`rollup` 与 `@rollup/rollup-darwin-arm64` 4.71.1（4.64.3）、`@types/estree` 1.0.11（1.0.9）、`csstype` 3.2.4（3.2.3）、`postcss` 8.5.35（8.5.29）、`source-map-js` 1.3.0（1.2.2）、`tslib` 2.9.1（2.8.1）。V4 锁文件之外没有新增包。构建与测试在这些版本下通过，未用 `overrides` 钉回。

### 8.2 R1 实测结果（作品内容校验）

方法：`tests/r1/make-samples.mjs` 用玩家端前端自己的代码生成 `POST /works` 的 `content`，共 14 个样例：快速创建 `finalizeQuickRole` 的 3 种草稿（猫、机械、普通）各生成"无 AI 文本"与"带润色开场白"两版，共 6 张；手动创建的 `blankRole()` 填入名称与身份后经 `roleContent()`，1 张；V4 测试夹具"旧钟表店"4 种展示模板；3 个内置剧本。`tests/r1/check-v1-validation.ts` 直接调用 v1 的 `validateContent` 与 `WorksService.preview`，另用真实 Client（隔离库）逐个发 `POST /works` 复核，两种方式结果一致。只读 v1，未改动。

| 样例 | `POST /works` | `POST /works/preview` |
| --- | --- | --- |
| 快速创建 6 张 | 通过 | 通过，`valid`，0 条诊断 |
| 手动创建（`blankRole`） | **400 `unknown_field`：`promptTier`；去掉后依次还有 `storyIntro`** | 通过（预览只带 `presentation` 与 `variables`） |
| 内置剧本 3 个 | 通过 | 不适用（预览只用于角色卡） |
| V4 夹具 `prose` | 通过 | 通过 |
| V4 夹具 `poster`、`shell`、`avatar` | 400 `style_placement`（`presentation.before/after` 含 `<style>`） | 通过 |

差异与影响：

1. **字段集不同，手动创建的角色卡无法保存。** V4 的 `CHARACTER_EXTRA_FIELDS` 比 v1 多 6 个：`protagonists`（仅多人卡）、`postHistoryInstruction`、`stageEnabled`、`promptTier`、`stories`、`storyIntro`。`blankRole()` 默认带 `promptTier: 'standard'`，编辑器载入时又补 `storyIntro`，所以每张手动创建的卡都会被 v1 以 `unknown_field` 拒绝。`BusinessWorkspace.save()` 只把 `style_placement`、`invalid_presentation` 当作单卡失败继续，其余 400 会中断整个工作区保存（`business.ts` 的 `catch` 分支），后果是用户保存任何内容都失败。快速创建不带这些字段，不受影响。
2. **v1 的展示模板清洗会删掉 SVG 的 `viewBox` 与 `preserveAspectRatio`。** 快速创建的默认开场卡含 2 处 `viewBox`、1 处 `preserveAspectRatio`，v1 保存后全部去掉（`showcase` 从 20208 字符变为 17683 字符），没有报错。V4 的清洗保留这些属性。SVG 缺少 `viewBox` 后按像素尺寸而不是等比缩放渲染。另外 `BusinessWorkspace.save()` 用"服务端内容与本地内容是否相同"判断是否需要 PATCH，内容被清洗后本地与服务端不再相同，可能导致每次保存都重复发 PATCH（未验证，1-4 用集成测试确认）。
3. **渲染外壳不同。** 对同一份展示模板，V4 与 v1 的 `renderPresentation` 输出的 `document` 有 35 与 26 条 CSS 规则互不相同：V4 多了隐藏滚动条、`overflow:hidden`、纯聊天头像与 `prefers-reduced-motion` 等规则，v1 保留较旧的 `.xyuno-prose p` 等规则。预览与会话中的卡片外观会与 V4 线上不一致。
4. **v1 没有 V4 的开场白格式检查。** V4 的 `inspectAuthoringFields` 还检查 `opening`（`OPENING_FORMAT_MESSAGE`），`normalizeOpening` 与 `statusPromptRule` 也只在 V4 contracts 里。v1 对不合规开场白不拒绝也不提示，不会导致保存失败。
5. 夹具 `poster`、`shell`、`avatar` 被拒不算 v1 差异：V4 自己的 `inspectAuthoringFields` 同样判它们不合格，这些夹具是旧版预览草稿，不是 V4 前端实际保存的内容。

结论：差异 1 阻止手动创建的卡保存，差异 2、3 影响卡片显示。解决办法都要同步后端 contracts 或改字段集，属于 v1 改动，按设计 5.1 停在此处，交用户决定：（a）把 `xinyuzhou-contracts` 的字段集与展示清洗对齐 V4（后端改动，需单独评估与回归）；（b）玩家端在 `roleContent()` 里去掉 v1 不认的 6 个字段，`promptTier`、`stories`（多世界线）等功能随之不可用，不改 v1。批 1 的 1-4 步在决定前不能验收"创建角色卡并送审"。

### 8.3 其他发现

- **R2：** `http://127.0.0.1:18083` 下 Chromium 接受 `__Secure-xyuno_session`（`Path=/webapp2/`、HttpOnly、Secure、SameSite=Lax），刷新后随请求发送。不需要自签 HTTPS，批 0 的 HTTPS 验收仍按 4.1 做。
- **R4（1-3 内发现）：** 设计 3.1 没有列出注册身份。v1 `capabilities` 返回 `registration_identity_required: true`，注册要在小红书号与内测邀请码中二选一，缺少时返回 `registration_identity_required`，V4 的 `friend_code` 返回 `unknown_field`。登录页已改为身份字段加切换。
- **R5（登录后主页面巡检）：** 逐页访问 `discover`、`messages`、`myCreation`、`collection`、`personal`、`settings`、`wallet`、`notifications`，无脚本错误，页面能渲染。v1 返回的错误只有：`GET /catalog/works?...sort=random&seed=...&view=card` 400 `invalid_field`（发现页，1-4 处理）；`GET /points/timed-rewards`、`/wallet/entries`、`/wallet/sources` 404（积分中心，设计已列为未开放，1-8 隐藏入口）。
- **`stream` 字段：** 回合请求在模型 `/models` 标 `stream: true` 时会带 `stream: true`（`store.ts` 的 `sendBusinessMessage`）。v1 回合接口是否接受该字段，留到 1-5 在真实回合中验证。

### 8.4 偏离设计之处

| 项 | 设计 | 实际 | 原因 |
| --- | --- | --- | --- |
| 复制范围 | 2.3 清单 | 另复制 `tools/web/card-widget-overlays.js`、`card-widget-runtime.js`；不复制 `packages/contracts/android-download.json` | `PreviewWidgetFrame.vue` 以 `?raw` 引用前两者，没有它们构建失败；后者含 V4 下载地址，属批 7 |
| 写卡指南 HTML | 放 `public/` | 留在 `resources/`，沿用 `?url` 引用 | 放 `public/` 后 `StudioView.vue` 的 `?url` 引用会失效，保留引用方式不用改源码 |
| `stream-playout.mjs` | 2.3 列入删除 | 保留 | `reply-reveal.ts` 用它对已交付全文做本地展示动效，2.3 同一段明确要求保留该动效 |
| `local-chat/conversation-route.ts` | 随设备层删除 | 改名为 `services/session-fetch.ts` 保留 | 它是通用的带 CSRF 请求封装，钱包明细、电卡、评论仍在用 |
| `store.ts` 旧分支 | "去掉 SK 直连" | 只删设备与 `ChatConnection` 相关代码，其余"无业务服务时"的本地分支保留 | `connect()` 在业务服务不可用时直接失败，这些分支不可达；逐段清理风险大，留待后续 |
| 玩家端原生 `device_chat` 检查 | 未提 | 随设备层一并删除 | 该检查要求账号必须开启设备会话才能在应用内加载，批 7 做原生宿主时重新设计 |
| 注册 | 只写"不发 `friend_code`" | 增加小红书号或内测邀请码字段 | v1 注册必须有身份，见 8.3 |
| 找回密码 | 隐藏入口 | 隐藏入口并删除 `reset-*` 动作调用 | v1 `capabilities.password_reset` 为 `false`，页面已不显示，同时从请求白名单去掉 |
| 测试位置 | 6.1 | 集成、E2E 在 1-3 就加了，复用 `endpointFixture` 而不是 `scripts/run-business-admin.sh` | 前者在进程内起隔离 Client，不依赖另一会话维护的脚本（R11） |

### 8.5 阻塞与待决

1. ~~R1 的差异 1、2、3 需要用户决定~~（8.2 结论）。用户 2026-12-29 选（a），已在 v1 解决，见 8.6；1-4 的"创建角色卡"验收不再被它阻塞。
2. 设计 4.4：协议版本仍是 v1 内置的 `2026-11-01-internal-test-1`，未改。
3. 设计 3.2 的"评论改 `/catalog/works/:id/comments`""discovery 的 `sort=random&seed=`" 等适配留给 1-4。

### 8.6 R1 解决记录（2026-12-29，用户决定（a）“全部放到 v1”）

范围只限内容校验、清洗与渲染规则；审核、工单、计费、权限、幂等不变。V4 取自 `8c08553`（只读）。

#### 8.6.1 提交

| commit | 内容 | 验证 |
| --- | --- | --- |
| `0efc806a` | 字段集：`promptTier`、`storyIntro`、`stories`、`postHistoryInstruction`、`stageEnabled`、`protagonists`；`story-lines` 模块；`stories` 逐条校验；内容审核与素材引用覆盖新字段 | 契约包 9 项，`tests/works-content-rules.test.ts` 8 项 |
| `0bc812a5` | 展示清洗：SVG 视口属性、状态栏标签、发言人气泡选择器；引入 V4 的 `role-presentation`、`xyuno-author-css` 测试并新增放宽项恶意载荷用例 | V4 两个套件 31 项全部通过，新增 74 项 |
| `620ae298` | 渲染外壳：气泡标记、低优先级默认样式、容器属性、纯文本开场白；`tests/r1/compare-render.mjs` | 契约包累计 119 项 |
| `9178f482` | 玩家端集成用例 `tests/integration/works-content.integration.test.ts`（真实 Client） | 集成 17 项（原 11 项加 6 项） |

没有玩家端临时绕行需要去掉：1-3 没有在 `roleContent()` 里裁字段。

#### 8.6.2 字段集与限制（取 V4 的值）

| 字段 | 校验 | 位置 |
| --- | --- | --- |
| `promptTier` | `standard` 或 `extended` | `validateCharacterExtras` |
| `stageEnabled` | 布尔 | 同上 |
| `postHistoryInstruction` | 文本，不含 `\0`；计入 8000 Token 卡片预算 | 同上，`work-budget.mjs` |
| `storyIntro` | 字符串，最多 300 字 | 同上（V4 只在 `stories[].intro` 限 300，根字段无限制；这里按 V4 界面的 300 收紧） |
| `protagonists` | 仅 `cardType: multi`；1 至 10 项，与配角合计不超过 10；每项仅 `name`（非空）、`persona`、`age`（1–999）；首位若与根 `characterName` 相同则预算只算一次 | 同上，`work-budget.mjs` |
| `stories` | 1 至 5 条；键限 `id title intro opening backgroundImageId outputRules plotRules postHistoryInstruction replyStyle presentation`；`id` 为 `legacy` 或 `story_…` 且唯一；`title` 非空最多 15 字；`intro` 最多 300 字；`opening` 非空；每条与根字段合并后按完整角色卡规则校验（含展示清洗与预算），第一条回填根字段 | `works/service.ts` 的 `validateStoryLines` |
| `supportingRoles` | 上限 8 改为 9，`description` 可空（V4） | `validateCharacterExtras` |

同时补了两处不补就会绕过的配套：`cases/frozen-moderation.ts` 的审核取材加入 `storyIntro`、`postHistoryInstruction`、`protagonists` 和每条故事线的文本与展示；`assets/images.ts` 的 `imageIds` 加入各故事线的背景图与展示素材，素材授权检查才会覆盖它们。

这些字段在 v1 服务端只做保存与展示的原样往返。推理时拼提示词（`promptTier` 档位、`postHistoryInstruction` 后置指令、多角色名单、故事线选择、舞台开关）v1 没有，`context/planner.ts` 未改，列入批 6。

#### 8.6.3 V4 相对 v1 放宽或不同之处的审阅

| # | V4 的做法 | 结论 | 理由与边界 |
| --- | --- | --- | --- |
| 1 | 隔离展示保留 `<svg>` 的 `viewBox`、`preserveAspectRatio`（parse5 把这两个名字规范成驼峰，v1 的小写白名单永远匹配不上） | **采纳** | 只放行 SVG 命名空间下的 `svg` 元素；值经转义输出；其余 svg 属性与事件属性规则不变 |
| 2 | 前后状态栏接受静态 SVG 形状：`svg g path rect circle ellipse line polyline polygon` | **采纳** | 逐属性值正则：几何属性只许数字与 `-+.,eE%` 和空白；`d` 只许路径命令与数字；`fill`、`stroke` 只许 `#hex` 或字母名（无 `url()`）；`stroke-linecap`、`stroke-linejoin` 枚举；`xmlns` 只许 SVG 命名空间。输出时只发射 SVG 命名空间下的这些形状，`foreignObject`、`use`、`image`、`animate`、`set`、`style`、`script`、`a`、`href`、`transform`、事件属性都不出现 |
| 3 | 状态栏接受 `message`、`think`、`charname`；`who`、`speaker`、`label` 取前 80 字符 | **采纳** | 属性值只出现在转义后的属性或文本里；沙盒中 `think`、`charname` 内部只留文本，标签、脚本、图片、`iframe` 全部丢弃 |
| 4 | 状态栏未知 HTML 包装标签解包，给警告 `html_tag_unwrapped`，不再报错 | **采纳** | 阻止清单仍报错：`html head body base link meta title script style iframe frame frameset object embed audio video source form input textarea select button template noscript noembed noframes xmp plaintext math foreignobject`。未知标签本身不输出，属性照常审计，所以 `<custom onclick=…>` 仍被拒。沙盒中 `textarea noscript xmp iframe object embed os state variables` 连同内容丢弃 |
| 5 | 作者样式允许 `.xyuno-message-bubble[data-who="…"]`，并为 `::before` 头像规则追加只隐藏默认头像的配套规则 | **采纳** | `data-who` 仅在选择器含气泡类时放行，其他位置仍为 `css_selector` 错误；属性值由 css-tree 序列化，引号逃逸只会留在同一个属性值里；配套规则只有 `display:none!important`，不带资源 |
| 6 | 允许 `-webkit-text-fill-color`、`-webkit-background-clip:text`；透明文字填充没有同块渐变与文字裁切时丢弃（`TEXT_FILL_UNSAFE`） | **采纳** | `-webkit-background-clip` 只许 `text`；防止文字被设为不可见 |
| 7 | 状态栏作者脚本在保存时移除（`status_script_removed`，V4 的加严） | **已处理（2026-12-29 用户决定“全部放到 v1”，`e285c189`）** | 见 8.7.1。原结论“v1 沙盒内状态栏脚本保留至今”只对契约层成立；API 的 `style_placement` 门禁一直拒绝输入里的状态栏脚本 |
| 8 | 平台 OS 控件保护：`filterLockedStyles`、`protectOsControls`、`protectInlineStyle`（给作者的 `span` 选择器追加 `:not(.xyuno-os-…)`，删除对 `.xyuno-think` 等锁定类的规则） | **未采纳** | v1 没有 `xyuno-os-*` 平台控件，守卫是空操作；`.xyuno-think` 在 v1 只出现在作者自己的状态栏里，作者改它的样式不越界 |
| 9 | `@font-face` 同源字体、`@import` 提示、字体素材 ID 映射 | **未采纳** | 依赖 V4 的字体素材管线与 `font-src`；v1 卡片 CSP 为 `font-src 'none'`，且无字体素材存储 |
| 10 | `xml-panels`、`agent-panels`、`opening-panels`、`status-filler`、`display-compat`、`author-api`（作者岛脚本）、`bodyCode`、`openingHtml`、`xmlDisplayRules` | **未采纳** | V4 的新功能与导入兼容，R1 的 14 个样例不涉及；v1 对这些展示字段仍报 `presentation_field`。需要时作为独立功能引入 |
| 11 | 开场白格式检查 `OPENING_FORMAT_MESSAGE`、`normalizeOpening`（V4 的加严） | **未采纳** | v1 不拒绝不合规开场白，保持 |
| 12 | 作者卡片预算 30000 / 35000（`authorUnits`），v1 为 8000 Token | **已处理（2026-12-29 用户决定“全部放到 v1”，`03a629f9`）** | 见 8.7.2，含推理侧影响 |
| 13 | `parseProse`、`plainProse`、`openingReference`、`completedReplyProse` 等解析与提示词侧改动 | **未改** | `jobs/service.ts`、`creator-content.mjs`、`planner.ts` 依赖现有解析语义，属批 6 |

#### 8.6.4 R1 重跑（真实 Client，隔离库，14 个样例）

`tests/r1/make-samples.mjs` 生成，逐个 `POST /works`，再 `GET` 与 `PATCH` 读回：

| 样例 | `POST /works` | 说明 |
| --- | --- | --- |
| 快速创建 6 张 | 全部保存 | `viewBox` 2→2，`preserveAspectRatio` 1→1，`showcase` 20208→17763（与 V4 清洗结果逐字节相同，不再丢属性）；读回内容再 `PATCH` 内容不变 |
| 手动创建（`blankRole`） | 保存 | 原为 `unknown_field: promptTier` |
| 内置剧本 3 个 | 保存 | |
| V4 夹具 `prose` | 保存 | |
| V4 夹具 `poster`、`shell`、`avatar` | 400 `style_placement` | V4 自己的 `inspectAuthoringFields` 同样拒绝，按预期，不计差异 |

8.2 中“每次保存都重复 PATCH”的疑问已验证：清洗结果稳定，读回内容再保存无变化。展示模板的保存结果与 V4 `inspectPresentation` 对 10 个展示样例逐字节相同。

#### 8.6.5 渲染外壳比对（`compare-render.mjs`，同一展示模板分别经 v1 与 V4 渲染）

规则集合（逐条按选择器加声明块比较）：快速创建卡 v1 239 条、V4 245 条；V4 夹具 `prose` 113 与 117，`poster` 149 与 155，`shell` 136 与 140，`avatar` 127 与 131。仍有差异的规则与原因：

| 规则 | 差异 | 为什么不采纳 |
| --- | --- | --- |
| `html,body`（V4 加 `overflow:hidden`） | v1 无 | 业务端预览用固定高度 iframe（`preview.tsx` 的 `h-[480px]` 等），没有高度回传。V4 的宿主按内容自适应高度，v1 照搬会让超出的内容既裁掉又没有滚动条 |
| `.xyuno-card{scrollbar-width:none}`、`::-webkit-scrollbar`、`@layer xyuno-scrollbars`（有 showcase 时） | v1 无 | 同上，隐藏滚动条以宿主自适应高度为前提 |
| `.xyuno-prose[data-xyuno-pure-chat="true"]`、`message:has(>.xyuno-pure-avatar)` | v1 无 | 依赖 V4 纯聊头像标记，v1 的纯聊用 `.xyuno-default-avatar` |
| 作者 `span`、`*` 选择器后追加的 `:not(:where(.xyuno-os-…))`（快速创建卡 9 条） | v1 无 | v1 没有平台 OS 控件（审阅表第 8 项） |

其余壳样式已一致：状态栏间距与 `flow-root`、正文段落无外边距、气泡与叙述等默认样式降为零优先级（作者样式必胜）、开场与回复的 `white-space` 规则、`scene`/`status` 的块显示、减少动画。配套的标记也已对齐：消息带 `xyuno-message-bubble` 与 `data-who`，叙述与强调带 `xyuno-message-narration`、`xyuno-message-emphasize`，容器带 `xyuno-para` 与 `data-xyuno-message-kind`，纯文本开场白渲染为单个 `<p>`（换行转 `<br>`）。强调仍用 `div`（V4 用行内 `span`，因为 v1 的 `parseProse` 对强调的子节点按块处理，不改解析）。

玩家端不依赖服务端壳：`RolePresentationFrame.vue` 用玩家端自己的 V4 contracts 本地渲染，`/works/preview` 的返回只取 `valid` 与 `diagnostics`。壳规则只影响业务端预览与冻结的 React 用户端。

#### 8.6.6 测试与基线

| 套件 | 结果 |
| --- | --- |
| 契约包 `bun run test` | 119 项通过（其中 V4 的 `role-presentation`、`xyuno-author-css` 套件 31 项原样通过，状态栏与气泡放宽项恶意载荷 74 项，渲染外壳 5 项，字段集 9 项） |
| xinyuzhou-api `bun run test` | 106 项通过 |
| `tests/works-content-rules.test.ts`（`node --import tsx --test`） | 8 项通过 |
| `bun run test:endpoints` | 2893 个请求，2891 通过；失败 2 项与基线相同（`auth`：账号详情 404 预期；`core-conversations`：审核决定 409 工单已分配） |
| `bun run test:all` | 419 项，413 通过；失败 6 项与基线同名 |
| 两份 `bunx tsc --noEmit`（`tsconfig.json`、`tsconfig.production.json`） | 通过 |
| xyuno-business-admin `bun run test`、`bun run build` | 164 个文件 1149 项通过；构建通过（与并发的 PG 套件同跑时 `ui.test.tsx` 有过一次超时失败，单跑与独立重跑全部通过） |
| xyuno-player-web | `typecheck`、`build` 通过；单元 24、集成 17、E2E 3 项通过 |
| 三个 services `bun install --frozen-lockfile` | 通过，锁文件无变化（未新增依赖） |
| business-admin-server `bun run test` | 722 项，710 通过，失败 11 项：8 项与基线同名；另 3 项 `M10` 是因为命令带了 `XYUNO_TEST_CASE_ARCHIVE=1`，该套件断言此变量未设置，去掉后单跑 3 项通过 |

#### 8.6.7 遗留

1. ~~状态栏脚本（审阅表第 7 项）与 8000 Token 预算（第 12 项）需要用户决定。~~ 已处理：状态栏脚本 `e285c189`，卡片大小上限 `03a629f9`，见 8.7。
2. 推理侧使用新字段（批 6）：`promptTier`、`postHistoryInstruction`、`protagonists` 名单、故事线选择、`stageEnabled`。
3. V4 的 XML 面板、Agent 状态栏、字体素材、卡片导入显示兼容未引入；含这些字段的 V4 作品在 v1 仍会被拒（`presentation_field`）。
4. 业务端预览若加上 iframe 自适应高度，可再采纳 `overflow:hidden` 与隐藏滚动条两组规则。
5. 契约包原先没有测试，现在 `bun run test` 在 `xyuno-backend/packages/xinyuzhou-contracts` 下运行；xinyuzhou-api 的 `test`、`test:endpoints`、`test:all` 没有包含它，需要时单独执行。


### 8.7 V4 差异处理：状态栏脚本与角色卡大小上限（2026-12-29，用户决定“全部放到 v1”）

V4 取自 `8c08553`（只读）。范围只限内容规则与大小上限；审核、工单、计费、权限、幂等不变。

#### 8.7.1 状态栏脚本（`e285c189`）

| 项 | 做法 |
| --- | --- |
| 保存与预览 | `inspectIsolatedPresentation` 对 `before`、`after` 以 `scripts: false` 解析：`<script>`（含 `src`）一律移除，每个字段报一次 `status_script_removed`（warning，不使内容无效）；`showcase` 仍可带脚本，在不透明沙盒里运行 |
| 渲染 | `renderPresentation` 对 `before`、`after` 同样不输出脚本，已存内容也一样；**不改写已存数据**（没有迁移） |
| 与 API 门禁的关系 | `inspectAuthoringFields`（`style_placement`）先于它运行，V4 与 v1 都一样：经 API 提交的 `before`/`after` 含 `<script>` 会被 400 拒绝，到不了移除这一步。所以真正受影响的是：展示预览、快照复核（发布、参演、开会话时的 `validateCardBudget`）、客户端本地渲染，以及这条规则之前就已存下的快照。8.6.3 第 7 项当时写“v1 沙盒内状态栏脚本保留至今”，只对契约层成立 |
| 实现 | `presentation-runtime.mjs`（`status_script_removed` 与 `inspectIsolatedPresentation` 的 `scripts` 参数）、`role-presentation.mjs`（渲染时 `path`、`scripts: field === 'showcase'`）。玩家端的 contracts 副本取自 V4，本来就是这个行为 |
| 测试 | 契约包 `tests/status-script.test.mjs` 7 项（保存后脚本被移除且其余状态栏内容与 showcase、css 不变；每字段只报一次；外链脚本；二次检查不再报；渲染不执行，新旧内容一样；移除脚本前后渲染文档逐字节相同）。去掉实现后 5 项失败。xinyuzhou-api `works-content-rules.test.ts` 加 1 项（API 门禁仍拒绝、快照复核移除并保留其余内容）；玩家端 `tests/unit/status-script.test.ts` 2 项 |

#### 8.7.2 角色卡大小上限（`03a629f9`）

**V4 的值与计数**（`business-core/works/service.mjs`、`contracts/runtime/story-lines.mjs`）：

| 项 | V4 |
| --- | --- |
| 保存硬限 | `authorSaveLimit = 35000`，保存角色卡（非预览）时 `authorUnits(content) > 35000` 返回 400 `character_card_too_large`，消息 `Token 超出 N，请删减后再提交。`，`details` 为 `{characters, limit: 35000, unit: 'chars'}`；世界线逐条按“根字段加该线字段”计数，消息前缀 `世界线N ` |
| 编辑器额度 | `authorLimit = 30000`，只在编辑器显示与每条世界线的“超出额度”提示，服务端不强制 |
| 计数 | `authorUnits`：`prompt`、角色名与人设（`identity` 与 `personality` 以两个单位的分隔连接，多人卡用主角名单）、配角名与描述、玩家名与描述、`openingForModel(opening)`、前后状态栏的提示规则（`statusPromptRule`）、`authoredOutputRules`、`plotRules`、`postHistoryInstruction`、`replyStyle`；每个字段先 `trim()`，长度是 UTF-16 单位；展示字段（简介、作者的话、`presentation`、`css`）不计 |
| 其他类型 | 快速创建、高级、多世界线共用同一个服务端上限；快速创建只在客户端把角色名取 `name`（`authorUnits(card, true)`）。剧本（`story`）不限 |
| 已存快照 | V4 的 `validateCardBudget` 只复核展示策略，不再按大小拒绝 |

**v1 的改动**：`validateContent` 在 `kind === 'character'` 且非预览时调用 `checkAuthoringBudget`（`works/service.ts`）；`validateCardBudget` 去掉原 8000 的大小检查，保留展示与字段校验（发布、参演、开会话、恢复存档照旧调用它）；预览改为不拒绝，返回 `budget: {characters: authorUnits, limit: 30000}`。契约包补 `opening-layout.mjs`、`imported-status-contract.mjs`（照抄 V4）、`statusPromptRule`、`authorUnits` 及常量；`work-budget.mjs` 的 `CHARACTER_CARD_LIMIT = 8000` 保留为兼容常量（V4 也保留），保存不再用它。

**与 V4 的差异**：

1. `statusPromptRule` 去掉 XML 面板分支（那条要 `saxes` 与 `re2js`，会给契约包加依赖，且 v1 没有 XML 面板，见 8.6.3 第 10 项）；统一状态栏源一律按 HTML 读：根级文字是规则，元素是展示。只有含 XML 面板的卡才会和 V4 的计数有细小出入。
2. V4 保存时把超过 5000 的卡自动标为 `promptTier: 'extended'`（走 Agent 路线）。v1 推理不看 `promptTier`（批 6），所以不自动升级，字段按提交值保存。
3. 预览的 `budget` 在 V4 是灵芯或 Agent 的提示词预算结构，v1 沿用原来的 `{characters, limit}` 形状，数值改为 `authorUnits` 与 30000。没有任何调用方读它（V4 玩家端与业务端都没有）。

**推理侧对大卡的保护（核对结果）**：

| 位置 | 现状 | 在大卡下 |
| --- | --- | --- |
| 开会话、恢复存档、改设置时 | `validateFixedContext`：把固定内容（卡、自设、记忆、状态）加一条最小输入与模型窗口比较，放不下返回 400 `context_length_exceeded`（“原文已保留”），不请求上游 | 仍成立。测得：灵芯路线的窗口是 `LingxinInference.budget` 写死的 12000 总量、10000 提示、2900 输入（`business/inference/service.ts:34-36`）；测试桩 12000/9100 下，7000 单位的卡可开会话，8000 单位起被拒（真实灵芯的提示窗口是 10000，边界略有不同）。**也就是说灵芯路线上超过 7000 到 8000 单位之间某处的卡能保存、能发布，但开不了会话**，原 8000 上限在这条路线上实际由窗口检查承担。V4 靠 `promptTier: extended` 走另一条路线，v1 没有（批 6） |
| 注册表模型（`HttpProviderInference`） | 窗口取 `context_tokens - output_tokens`，计量是 UTF-8 字节加每条消息 32（`estimatedTokens`） | 一个汉字约 3 个单位，35000 字的卡约 10.5 万，只有窗口不小于约 11 万的模型能开会话；测试里 128000 窗口的模型可用 |
| 每轮请求 | 整张卡作为系统消息随每轮发送，不截断；历史预算 = 窗口 − 固定内容，`compressionPlan` 在历史不足 200 字时返回 `context_length_exceeded` | 成立，大卡会让历史更早被摘要 |
| 成本 | 按上游实际用量结算（注册表路线经网关账本，`max_charge` 为单次上限）；灵芯路线的计费在网关 | 输入成本随卡大小线性增加：每轮都发整张卡，35000 单位的卡每轮输入约是 8000 单位卡的 4 倍多。没有新增保护，也没有改任何计费逻辑 |
| 硬编码 8000 | `work-budget.mjs` 的兼容常量（不再用于保存）；`creator-content.mjs:116` 的开场白分段总长（另一回事）；`service-admin-server` 的 `instructions` 上限（另一回事）；业务端没有；冻结的 `xyuno-client/legacy` 另有自己的前端校验，不动 | 无需处理 |

**测试**：契约包 `author-budget.test.mjs` 6 项（V4 的 `authoring-budget.test.mjs` 移植，另测快速创建计数、开场白、统一状态栏）；xinyuzhou-api `card-size-limit.test.ts` 7 项（8001、30000、30001、35000 保存成功，35001 返回 `character_card_too_large` 与 V4 的消息和 details；按字段之和计数；世界线逐条；剧本不限；预览不拒绝；快照复核不再按大小拒绝）；玩家端集成 `card-limit.integration.test.ts` 5 项（真实 Client：保存、更新被拒且原内容保留、世界线、预览、大卡开会话被拒且上游 0 次调用）。

#### 8.7.3 验证

| commit | 契约包 | xinyuzhou-api `test` | `tsx` 作品规则 | 两份 `tsc` | 玩家端 |
| --- | --- | --- | --- | --- | --- |
| `e285c189` | 126 通过 | 106 通过 | 9 通过 | 通过 | typecheck、build 通过；单元 26 |
| `03a629f9` | 132 通过 | 106 通过 | 16 通过（含 `card-size-limit` 7） | 通过 | typecheck、build 通过；单元 26、集成 22 |

### 8.8 步骤 1-4 浏览与作品（`dd601e53`）

#### 8.8.1 发现页 `catalog/works`

v1 `GET /catalog/works` 的参数（`library-query.ts`、`library.ts`）：`limit`、`cursor`、`q`、`kind`、`category`、`tag`、`tags`、`author_id`、`sort`、`view`、`orientation`、`preference`、`gameplay`、`world`。`sort` 只接受 `new`、`popular`、`recommend`、`published`；游标是 `c.` 加排序值与 id（Q11），排序值与游标不一致返回 `invalid_pagination`；不认识的参数被忽略。实测：

| V4 发出的 | v1 | 处理 |
| --- | --- | --- |
| `sort=random&seed=N`（发现页默认的推荐排序） | 400 `invalid_field` | 改为 `sort=recommend`，不带 `seed`；v1 没有随机排序，发现页的推荐是固定的热度排序，首页另在本地洗牌（保留） |
| `following=1`（关注流） | 被忽略，把全站作品当作“关注”返回 | 关闭关注流：隐藏“关注”页签，`follow` 路由改到发现页；`v1Features.followFeed = false` |
| `view=card` | 返回 `catalog_card`：`cover`、`introduction`、`subtitle`、`tags`、`categories`（没有 `opening`、`identity`） | 玩家端本来对缺字段取空串，不用改 |
| `tag`、`category`、`tags`、四个筛选组、`q`、`kind` | 同名同义，筛选结果与游标分页逐页读完不重复不遗漏 | 直接 |

参数构造抽成 `services/catalog-query.ts`，集成与 E2E 都用它；`sort=random` 在测试里固定为 400 `invalid_field`，防止回归。

#### 8.8.2 其他适配与新发现

| 项 | 内容 |
| --- | --- |
| `GET /role-template` | v1 返回 404（V4 的已发布角色模板接口），角色编辑器因此一直停在“重试加载作品”，**创建角色卡的第一步就失败**。改为一直用内置 `DEFAULT_LINGXIN_TEMPLATE`，不再请求。这是 E2E 才发现的，设计 3 节表里没有 |
| 评论 | 路径改 `/catalog/works/:id/comments`，删除走 `DELETE /social/comments/:id`，写入只发 `text`。v1 的行只有 `id`、`account_id`、`text`、`created_at`、`author_name`，没有总数、回复、点赞、提及、排序和按 id 定位。适配在 `services/v1-comments.ts`：补齐玩家端评论行的字段，只有本人可删除，隐藏回复、点赞、提及按钮，评论数显示已加载条数（还有下一页时加“+”）。**v1 的评论 id 是随机 UUID，按 id 分页不代表时间顺序**，玩家端只能把已加载的部分按时间倒序显示（旧问题，只记录） |
| 关闭的入口 | 导入角色卡（`POST /card/import`）、创作者中心收益（`/creator/center`）、作品数据分析（`/creator/works/:id/analysis`，路由改为 `deferred`）。创作者申请通过后显示“已是创作者”。清单在 `services/v1-availability.ts`，1-8 汇总并逐项测试 |
| 通知里点评论 | v1 不能按 id 定位评论，`focus` 只回到评论区 |

#### 8.8.3 验收（真实 Client、隔离库）

集成 `browse-works.integration.test.ts` 10 项：创建角色卡与剧本；旧 revision 的编辑返回 409 `revision_conflict`；他人读写得到 404；送审后作品仍是私有，`/creator/reviews` 与 Business 的 `/admin/v1/product/reviews` 都出现 `pending` 工单，读者的目录里没有；审核通过后发布状态为 `public/approved`，读者按发现页的各种参数读到；未通过的状态为 `rejected` 且不在目录；已发布作品更新需要重新审核，审核前读者看到上一版；游标分页；详情、互动、点赞、作者页；评论。E2E `browse-works.e2e.test.ts`：在编辑器里创建角色卡（展示信息、角色设定、故事设定），提交审核，Business 出现工单，另一账号审核前看不到、通过后在发现页看到并打开详情，作者端读回“已发布”；整个过程没有 4xx 响应与脚本错误，发现页的请求不含 `seed` 与 `following`。

测试技巧备忘：编辑器的 URL 里的 `id` 是草稿副本的 id，不是作品 id；E2E 深链进作品详情时从 store 取角色 id（动态 `import` 开发服务器里同一个 `store.ts` 模块）。

### 8.9 步骤 1-5 会话与消息（`ce446b89`）

#### 8.9.1 回合请求体

在真实 Client 上逐项试（`chat.integration.test.ts`）：

| 字段 | v1 | 处理 |
| --- | --- | --- |
| `stream: true` | 400 `unknown_field` | 去掉。V4 只在 `/models` 的行带 `stream: true` 时才发，v1 的 `/models` 没有这个字段，所以实际从未发出；仍删除了这段代码并加源码断言 |
| `replace_message_id`（改写已发出的玩家消息） | 400 `unknown_field` | 隐藏“改写消息”入口；回溯到该消息后重发可达到同样效果 |
| `input.prompt_hint`（指令助手） | 400 `unknown_field` | 隐藏“指令助手”入口 |
| `input.moderated`（候选的 `moderated`） | 同上 | 去掉（浏览器端检测已在 1-2 删除） |
| `chat_quote` | v1 没有 | 本来就不会出现 |
| `expected_revision`、`input.text`、`audio` | 接受 | 保留 |

回合请求现在只有 `expected_revision`、`input`（`{text}` 或 `{audio}`）、`audio`。候选请求只有 `expected_revision`、`instruction`。

#### 8.9.2 默认模型标识

V4 玩家端把平台默认模型叫 `bluecatfree`（V4 服务端在响应里做产品代号映射）。v1 直接返回路线标识 `qwen3.7-plus`，原来 `POST /conversations` 带的是 `model: 'bluecatfree'`，开出的会话到回合时会 `model_not_available`。全部改用常量 `LINGXIN_MODEL = 'qwen3.7-plus'`（`web-shared/src/services/models.ts`），涉及 `store.ts`、`business.ts`、`ModelPicker`、`ConversationPanel`、`SessionMemoryPage`、`CheckinJourney`。v1 的 `/models` 只列注册表里的模型、不列这个默认模型，`needsModelSwitch` 对它不再误报“需要切换模型”。**已知缺口**：模型选择器因此不显示默认模型，切到注册表模型后不能在选择器里切回默认（留给批 2 的模型与计费）。

#### 8.9.3 护栏检测次数（实测）

护栏桩复用 Client 自己的 `ModerationService`，按 `operation_id` 去重。一轮回合的实测是：**生成时 3 次**（当前输入 `input:current_user`、上下文 `input:mixed_context`、输出 `output:model_output`，同一个生成请求号），另外**读取已完成任务时按任务键再审 1 次结果**（`business/jobs/service.ts` 的 `get()` 与 `step()` 里的 `review`，`operation_id` 由任务键与结果摘要决定，重复读取是同一次检测，不随读取次数增加）。设计 6.2 写的“恰好 3 次”指前者；候选每个候选同样是一次生成，各 3 次。输出被拒时 Client 会按需向同一个 peer 的 `/inference-moderation/unavailable`、`/blocked` 回报审计（桩一律回 204），任务终态为 `failed`、`inference_moderation_unconfirmed`，被拒文本不进入会话，也不出现在任何响应里。

#### 8.9.4 测试搭建

`tests/integration/chat-harness.ts` 在 `endpointFixture` 上搭：注册表模型 `qwen-plus-direct`（供应商桩）加网关路线 `qwen3.7-plus`（`/internal/v1/inference` 桩），模型准入快照经 `synchronizeModels` 发布并每 8 秒续租（租约 30 秒）、价格、PostgreSQL 计费账本（桩网关代记账）、护栏桩。供应商桩可用 `gate` 把回复扣在上游，用 `reply` 控制正文，记录每次调用。`createBrowser().loseResponse()` 模拟“请求已执行但响应丢失”。

#### 8.9.5 验收（真实 Client）

| 用例 | 结果 |
| --- | --- |
| 每轮供应商 1 次、生成检测 3 次，回复经任务结果交付 | 通过（灵芯路线与注册表模型各一条；注册表路线账本多 1 笔 `settled`） |
| 同键重放回合、过期 revision | 返回原任务、供应商不再被调用；409 `revision_conflict` |
| 提交的响应丢失 | 按原请求键查 `/requests/:key` 取回，供应商仍 1 次，用户消息 1 条 |
| 上游处理中、客户端放弃等待 | 任务不取消，之后按原请求键取回，供应商 1 次 |
| 输出被护栏拒绝 | 见 8.9.3 |
| 候选、选择候选、回滚、历史分页（`latest=true` 加 `before_seq`） | 通过；候选保留旧回复 |
| 他人读会话、消息、`/tasks/:id`、`/requests/:key`，越权发回合 | 全部 404 |
| E2E：上游扣住时浏览器收不到回复 | 页面与全部 HTTP 响应、WebSocket 帧里都没有回复正文；回复正文最早随 WebSocket 的 `task.done` 帧到达（帧里带任务结果，v1 没有 `delta` 帧）；其后经 `/tasks/:id` 与 `/conversations/:id/view` 读到 |
| E2E：断网刷新 | 上游收到第二轮请求后断网、恢复、刷新（上游仍扣住）：页面显示“正在思考…”，`GET /requests/:id` 轮询并重新订阅 WebSocket，没有新的回合 POST；放行后回复出现，供应商共 2 次（每轮 1 次），用户消息不重复，每轮护栏 3 次 |

#### 8.9.6 本步没有覆盖

- R6（60 秒以上的生成不误报失败，等待文案不暗示正在输出）：E2E 只扣住几秒，没有跑长时等待；文案保持“正在思考…”。
- 候选、回滚、记忆、分享、语音、回复提示的界面操作：只在接口层验证（请求体与玩家端一致）。
- 世界线会话：`POST /conversations` 的 `workId`、`storyId`、`authorId` 字段 v1 不认（400 `unknown_field`），故事互动本来是 v2 隐藏，不处理。
- 灵芯路线的 12000 窗口对已有会话的影响见 8.7.2。

### 8.10 本轮验证、基线与待决

| 项 | 结果 |
| --- | --- |
| 契约包 `bun run test` | 132 通过 |
| xinyuzhou-api `bun run test`（带指定环境前缀） | 106 通过；两份 `bunx tsc --noEmit` 通过 |
| `test:all` | 419 项，413 通过，失败 6 项，与基线同名（500 simultaneous business reads、business verification history、customer ordering、pilot tenant、procurement account、review facets） |
| `test:endpoints` | 2896 个请求，2894 通过，失败 2 项，与基线同名（`auth` 账号详情、`core-conversations` 审核决定 409） |
| xyuno-business-admin | `bun run test` 164 个文件、1149 项通过；`bun run build` 通过 |
| 三个 services `bun install --frozen-lockfile` | 通过，锁文件无变化 |
| 玩家端（最后一个 commit） | typecheck、build 通过；单元 36、集成 44、E2E 5 |

待决与遗留：

1. 协议版本（4.4）仍是 v1 内置版本，未改。
2. 模型选择器缺默认模型（8.9.2）；`/models` 是否应列出灵芯路线属 v1 接口，不在批 1。
3. 灵芯路线 12000 窗口使 8000 单位上下及以上的卡开不了会话（8.7.2）。若要让 35000 的上限在灵芯路线上也能玩，需要 v1 侧新增大窗口路线或 Agent 路线（批 6），不在批 1 顺带。
4. 评论顺序（8.8.2）是 v1 的旧问题：评论 id 为随机 UUID 且按 id 分页。
5. 6.2 的“决定保存但 Client 未执行时玩家端不显示为已生效”与跨租户用例尚未覆盖：进程内的 Business 决定同步执行，harness 里所有账号同租户 `tenant-a`；留给 1-9。
6. R5 剩余的 404（`points/timed-rewards`、`wallet/entries`、`wallet/sources`）属积分中心，留给 1-8。

## 9. 实施记录（批 1 步骤 1-6 至 1-9，2026-12-30）

### 9.1 提交

| 步 | commit | 内容 |
| --- | --- | --- |
| 大卡 | `ca0a11a7` | 灵芯路线的大卡按 V4 方式截取设定（8.7.2 遗留的"7000～8000 单位以上的卡开不了会话"）：设定超过 5000 单位时，前后状态栏规则与变量先占位，其余设定依次填入剩余额度，句末截断，首个被截断字段之后的字段不再放入。其他路线与不超限的卡发送内容不变，保存的作品与会话快照不改。改 v1（`business/context/lingxin-role.ts`、`planner.ts`），带 `tests/lingxin-role.test.ts` |
| 大卡 | `0e6e89b3` | 玩家端大卡保存提示改为 v1 实际的截取说明；集成用例改为大卡可开会话（原来断言开会话被拒） |
| 1-6 | `90c87a05` | 社群、客服、举报 |
| 1-7 | `6f60c8cc` | 沙箱钱包与签到 |
| 测试 | `acd1e038` | 修复测试 harness 泄漏临时 PostgreSQL（见 9.5） |
| 1-8 | `902a44e6` | 未开放入口统一 deferred |
| 1-9 | `0658a114`、`723a9521`、`a7abef54` | 验收补缺：跨租户、决定未执行、会话界面操作、60 秒长等待、语音、选段分享 |

### 9.2 1-6 社群、客服、举报

| 项 | 做法 |
| --- | --- |
| 互动消息分类 | V4 的"赞""收藏与关注"对应 v1 的 `likes`、`follows`（`v1EventCategory`）；已读从逐条 `read-items` 改为按类别 `POST /social/events/read`，`through_seq` 取本页已显示的最大序号 |
| 未读数 | v1 收件箱只给 `likes`、`system`；评论与关注各读一条事件取 `unread_count`（`v1-unread.ts`） |
| 客服 | 没有小助手：客服页只保留人工工单，对话区用来整理问题与截图，"整理为工单"后提交 `subject`、`text`、`attachments`（≤6 个 `asset_*`）。附件走通用 `POST /assets`，用 `/assets/:id/content` 读回。V4 的 `conversation_id`、`card_snapshot`、`charge_entry_id`、`/support/attachments` 在 v1 是未知字段或没有接口，一律不发（集成用例逐个断言 `unknown_field`） |
| 举报 | 作品详情与作者页的举报原样可用（`target_type` 为 `publication`、`account`），形成 Business 举报工单；处理结果经 `report_resolved` 事件出现在系统消息 |
| 关闭的入口 | 徽章、通知领取、消耗疑问、美化反馈、小助手（`v1Features`） |
| R7 | 100 个线程的账号读 `GET /social/inbox?view=summary`：5 ms，返回第一页 30 条并带游标 |

### 9.3 1-7 沙箱钱包

| 项 | 做法 |
| --- | --- |
| 应用能力 | `store.ts` 原来读 `/api/v1/platform/capabilities`（网关原样转发，没有 `business`、`v1023`），改读 `/api/v1/capabilities`。`business.payments.available` 决定积分与会员页是否开放 |
| 路由 | V4 把 `points`、`membership` 重定向到充电中心（`/points/*`）。v1 没有那些接口，去掉重定向，两个路由仍是沙箱商品、订单与明细页（`ProductHub`） |
| 入口 | 我的 → 钱包：`SandboxWallet`（`/commerce/wallet`，单一余额，微积分）；我的 → 活动：`SandboxCheckin`（`/commerce/checkins`，每天一次，北京时间）与兑换码。账本 reason 与兑换码回执改中文 |
| 邀请 | 入口关闭：v1 注册没有 `friend_code`（批 2 的 B3），邀请页的一键领取（`{all: true}`）v1 返回 `unknown_field` |
| 收益与提现 | v1 的 `deferred_routes` 本来就含 `withdrawal`、`dressingStore`，页面保持未开放；接口层验证：创作者分账收益结算后申请提现，申请形成 Business 案卷，驳回后积分退回 |
| 订单 | 同键重放下单只生成一单；支付响应丢失后用原订单"继续此订单"，账本只入账一次；并发支付同一订单只扣一次（v1 靠账本 `operationId` 去重，订单状态检查不是唯一防线）；余额不足时订单保留，补足后继续支付 |

### 9.4 1-8 未开放入口

整页：`v1023.ts` 把 `wallet`、`charging`、`chargingOrders`、`walletLedger`、`inviteReward` 标 `deferred`（名称与原因），去掉邀请奖励按 `business.accounts` 放行的特例；`workAnalysis` 已是 `deferred`。清单 `v1DeferredPages` 在 `v1-availability.ts`。按钮级：`v1Features` 十二项全部为 `false`，单元测试逐项断言各有页面或组件在用。V4 的积分中心组件只被 `CommunityView` 在这四个 deferred 页面下渲染。R5 巡检的 23 个路由现在没有任何 4xx。

### 9.5 测试 harness 修复

bun 的 `afterAll` 写在被导入的模块里，只属于第一个导入它的测试文件。此后每个文件起的 Client 与临时 PostgreSQL 都不会停，一轮完整测试留下约 30 个 `postgres` 进程，耗尽系统共享内存段后 `initdb` 失败。停止函数改放 `tests/cleanup.ts`，由 `bunfig.toml` 的 `[test] preload`（`tests/setup.ts`）在整次运行结束时执行；在 hook 里再注册 `afterAll` 会立刻执行，不能用。修复后一轮测试结束没有残留进程与临时目录。

### 9.6 批 1 验收表（设计 6.2 与差距清单第 6 节批 1）

| # | 要求 | 结论 | 对应测试 |
| --- | --- | --- | --- |
| 1 | 每轮护栏三次检测（改写、候选、重新生成各验一次；输出被拒不显示被拒文本） | 通过。生成时 3 次（输入、上下文、输出），读已完成任务时按任务键再审 1 次，同键去重（8.9.3）；候选每个 3 次 | `chat.integration`（回合、候选、护栏拒绝）；`chat.e2e`、`chat-ui.e2e`（重说） |
| 2 | 缓冲交付：`task.done` 前浏览器收不到回复文本 | 通过 | `chat.e2e`（HTTP 响应与 WebSocket 帧） |
| 3 | 断网刷新后按原请求恢复，上游只收到一次，WebSocket 断开不取消任务 | 通过 | `chat.e2e`；`chat.integration`（响应丢失、客户端放弃等待） |
| 4 | 结果未知不重发 | 通过：同键重放、先按原键查 `/requests/:key` | `chat.integration`、`wallet.integration`（支付与签到响应丢失） |
| 5 | 送审形成 Business 工单并执行回执 | 通过 | `browse-works.integration`、`browse-works.e2e` |
| 6 | 举报形成 Business 工单并执行回执，玩家端看到结果 | 通过 | `support-report.integration`、`report.e2e` |
| 7 | 客服（含附件）形成 Business 工单并执行回执，玩家端看到结果 | 通过 | `support-report.integration`、`support.e2e` |
| 8 | 决定已保存但 Client 未执行时，玩家端不显示为已生效 | 通过：送审、举报、客服三类，对账后才生效；我的创作在对账前显示审核中 | `decision-unknown.integration`、`decision-unknown.e2e` |
| 9 | 跨账号访问被拒（作品、会话、任务、请求、工单、私信线程、素材） | 通过 | `auth-session`、`chat`、`browse-works`、`support-report`、`community`、`tenant` 的集成用例 |
| 10 | 跨租户访问被拒；发现页不出现另一租户的作品 | **部分成立**。运营与账务一侧按租户隔离（审核、客服、举报工单与流程，商品，兑换码）已验证；已发布作品、作者页、发现页、社交关系 v1 与 V4 都不按租户隔离，用例固定了这一现状。见 9.7 第 1 项 | `tenant.integration` |
| 11 | 未开放入口不发请求 | 通过 | `availability.test`、`deferred.e2e`、`login.e2e`（R5） |
| 12 | 选段分享同键重放（C8） | 通过 | `shares.integration`（同键重放返回同一条链接；撤回后链接失效，原键再提交不新建，别人不能撤回）；`chat-ui.e2e`（界面分享） |
| 13 | R6：60 秒以上的生成不误报失败，文案不暗示正在输出 | 通过：上游扣住 70 秒，页面一直是"正在思考"，没有失败文案、没有 4xx、回复不提前出现，放行后正常显示（任务等待上限 180 秒） | `chat-ui.e2e` |
| 14 | 候选、回滚、记忆、分享走界面 | 通过 | `chat-ui.e2e` |
| 15 | 语音走界面 | **不适用**。V4 玩家端没有语音界面：主角声音 `protagonistVoiceEnabled`、单句朗读 `sentenceSpeech` 写死为关，音色库 `voiceLib` 为 deferred。接口层已验证 | `voices.integration` |
| 16 | 差距清单批 1："用户流程全部走 v1 Client" | 通过：R5 巡检 23 个路由无 4xx | `login.e2e` |

### 9.7 偏离、发现与待决

1. **跨租户（设计 6.2 第 10 行）。** v1 的目录、作者页、社交查询没有租户条件，V4 `8c08553` 的 `library.mjs` 同样没有。租户隔离只在运营与账务一侧。没有改 v1：内容的租户隔离是平台级的行为变化，V4 也没有。若产品要求内容按租户隔离，需单独立项。
2. **玩家消息的操作条。** 点玩家消息不展开操作条（气泡本身是按钮，页面事件处理忽略按钮上的点击）；重说、回溯、记忆都从回复消息进入。没有改。
3. **回合的默认模型、评论顺序、模型选择器缺默认模型**（8.9.2、8.8.2）沿用 8.10 的结论，未处理。
4. **社群页面。** V4 的路由表把动态（`moments`）、好友与真人聊天（`msgAdd`、`socialChat`）列为 v2 隐藏，玩家端界面没有入口。接口层（关注、好友、动态、评论、私信、群聊、拉黑）已逐项验证；若要开放页面，另做。
5. **协议版本（4.4）** 仍是 v1 内置版本，未改。
6. **`stream`、小助手、电卡、报价、补签、四类余额** 等 V4 功能按设计留给批 2、批 6。
7. **8.10 遗留项的结果：** 第 3 项（灵芯路线大卡）由 `ca0a11a7` 处理；第 5、6 项由 1-9、1-8 处理；第 1、2、4 项不变。

### 9.8 本轮验证与基线

| 项 | 结果 |
| --- | --- |
| 玩家端 `typecheck`、`build` | 通过 |
| 玩家端单元 | 54 通过 |
| 玩家端集成（真实本地 Client，隔离库） | 93 通过，12 个文件 |
| 玩家端 E2E（Chromium） | 17 通过，9 个文件（含 70 秒长等待用例，全套约 150 秒） |
| xinyuzhou-api `bun run test`（带指定环境前缀） | 106 通过；两份 `bunx tsc --noEmit`（`tsconfig.json`、`tsconfig.production.json`）通过。本轮没有改 v1 的 commit，仅作回归 |
| `test:all` | 419 项，413 通过，失败 6 项，与基线同名（500 simultaneous business reads、business verification history、customer ordering、pilot tenant、procurement account、review facets） |
| `test:endpoints` | 2896 个请求，2894 通过，失败 2 项，与基线同名（`auth` 账号详情、`core-conversations` 审核决定） |
| xyuno-business-admin | `bun run test` 164 个文件、1149 项通过；`bun run build` 通过 |
| `bun install --frozen-lockfile` | xinyuzhou-api、business-admin-server、client-server 通过，锁文件无变化；service-admin-server 由另一会话在改，未执行 |

### 9.9 批 1 结论

玩家端 1-1 至 1-9 全部完成。验收表 16 行中 14 行通过，1 行部分成立（跨租户：内容不按租户隔离，是 v1 与 V4 共同的现状，未改），1 行不适用（语音界面，V4 没有）。未解决项见 9.7，其中第 1 项（内容的租户隔离）需要产品决定。
