# 芯宇宙业务管理台

当前工作计划：[业务管理前端完善](PLAN.md)。当前复用真实页面的组件与路由，连接实际认证与业务 API。2026-12-02 已移除无后端演示启动、构建及运行时数据切换入口；未接入的能力不能以样例数据替代。

2026-11-27 真实旧目标增量：v0 创作者与举报已复用现有工单页面、流程配置和独立 v0 工单服务，旧业务仍由旧目标执行，v1 保持原链路。实际完成和未验证范围分别见[创作者验收](../docs/ADMIN_V0_CREATOR_WORK_ORDER_ACCEPTANCE_20261127.md)、[举报验收](../docs/ADMIN_V0_REPORT_WORK_ORDER_ACCEPTANCE_20261127.md)；其余模块见[剩余集成清单](../docs/ADMIN_V0_REMAINING_INTEGRATION_20261127.md)。本地端口 5175／18084／19190／18188 的启动方式见[联调说明](../tools/business-v0-local/README.md)，不同于下文既有一键启动配置；未部署。

2026-11-27 客服增量：v0／v1 共用会话界面，主链接进入对话，关联审核单单独展示；普通文字回复与用户附件查看的原始交付见[客服会话验收记录](../docs/ADMIN_SUPPORT_CONVERSATION_ACCEPTANCE_20261127.md)。后续已加入独立管理 WebSocket 通知，正常连接时替代原 5 秒会话轮询，断线时重连并每 30 秒 HTTP 同步；回复仍走原 HTTP 幂等／回执链。实时通知、受限权限、游标恢复及本轮浏览器验证进度见[实时客服验收记录](../docs/ADMIN_SUPPORT_REALTIME_ACCEPTANCE_20261127.md)。客服附件上传与用户 HTTP 网关链不在已验范围。

2026-11-29 本地客服 P0 增量：原旧用户 SDK 已经实际 18084 HTTP 完成提问、附件、管理回复及用户读回，并补同租户不同用户、跨租户与撤权反例；v0／v1 既有会话 HTTP 回归各 10 组及管理 WS 通过。用户 gateway identity 使用显式进程内契约替身，未验真实用户认证，也没有本轮新浏览器验收或线上部署。精确接口、证据边界及回退见[本地 P0 验收](../docs/ADMIN_SUPPORT_LOCAL_P0_ACCEPTANCE_20261129.md)，启用命令见[联调说明](../tools/business-v0-local/README.md#2026-11-29-旧用户-sdk-与本地-http-试用)。上段用户 HTTP 未覆是 11 月 27 日边界，真实网关与客服上传仍未补齐。

## 服务接入

按下文「一键启动」配置本地服务，使用实际管理身份登录。开发与构建命令为 `bun run dev` 和 `bun run build`；不再提供演示账号或演示数据模式。请求失败应显示错误，不能回落假数据。

2026-11-17：18 个业务入口已从本地原型切换到真实 `business-admin-server`。使用原运营管理令牌，所有业务读取、写入、租户授权及状态流转由服务端处理。旧 `xyuno` 保持只读；本次没有部署。

## 公告管理与 client-server 对接

v1 的「公告管理」支持新建草稿、列表搜索与状态筛选、详情预览、编辑草稿、发布、下线及删除从未发布的草稿。标题必填且最多 200 字，正文必填且最多 20000 字，以纯文本展示。截止时间留空表示长期有效。保存草稿后需点击发布，用户才能读取此次内容。已发布公告可继续编辑草稿，详情同时展示草稿与最近发布版本。下线后可再次发布。发布时截止时间必须晚于当前时间。

`superadmin` 可跨租户查看，创建时指定一个目标租户。`dealer`、`admin` 管理自身租户的公告。管理接口前缀为 `/admin/v1/product/announcements`，集合支持 GET 列表、POST 创建，`/{id}` 支持 GET 详情、PATCH 草稿、DELETE 从未发布的草稿，`/{id}/publish` 与 `/{id}/offline` 支持 POST。写操作携带 `Idempotency-Key`，修改、发布、下线和删除携带当前 `revision`。遇到版本冲突需刷新核对，超时后保留原请求标识核实结果。

通过通信节点调用 Client 时，平台超级管理员进入「系统配置 → 服务间通信」，点击对应 Client 行的「授权」，选择「Admin → Client → 公告管理」。可分别勾选读取列表（GET）、读取详情（GET）、创建（POST）、修改（PATCH）、删除草稿（DELETE）、发布（POST）和下线（POST）七项权限。点击「保存并生效」后，弹窗依次显示「保存授权 → 测试节点 → 启用 → 已生效」。授权按环境和方向统一应用于所有 Client，任一步未完成时须根据弹窗状态继续核实。

本机直连启用自动同步时，同一入口显示「保存并同步到本机直连」，保存后自动更新授权快照，已配置该文件的 Client Server 在后续请求中读取新规则。两端配置、同步失败核实方式及完整 API 清单见[本地直连授权自动同步](../docs/SERVICE_COMMUNICATION_AUTHORIZATION_DESIGN.md#33-本地直连授权自动同步)。

已有授权清单的环境需要显式勾选新增公告权限。历史上从未配置授权的方向沿用放行全部已登记 API 的行为，首次保存后按所选清单执行。上述设置控制 Business 调用 Client 的内部管理接口，用户端读取仍独立校验用户认证、账号状态和租户范围。

client-server 沿用现有用户认证与账号访问校验，从当前账号取得租户范围。对接方使用以下读取接口。

| 接口 | 参数及返回业务数据 |
| --- | --- |
| `GET /api/v1/announcements` | `page` 默认 1，范围 1–1000000。`page_size` 默认 20，范围 1–100。返回 `items`、`total`、`page`、`page_size`，按发布时间倒序排列，同时间按 ID 排序。 |
| `GET /api/v1/announcements/{id}` | 返回单条有效公告。不存在、跨租户、未发布、已下线或已到期的公告返回 404。 |

列表每项与详情字段相同，包含 `id`、`title`、`content`、`expires_at`、`published_at`、`revision`。时间采用 ISO 格式，`expires_at` 可为 `null`。这里的 `revision` 是发布版本号，可用于识别公告更新。用户读取的是最近发布内容，草稿修改在再次发布后生效。每次读取依据服务端时间过滤有效公告，达到截止时间即失效。客户端应在进入或刷新公告列表时重新拉取，并按截止时间处理已缓存内容。

当前交付提供 HTTP 拉取能力。已读回执、未读数量、阅读统计和实时推送尚未实现，读取接口的成功响应仅表示取得内容。最终用户页面的展示入口仍待接入。实现入口见 [`announcements-page.tsx`](src/live/domains/content/announcements-page.tsx)、[公告业务服务](../xyuno-backend/services/xinyuzhou-api/src/business/announcements/service.ts)与 [client 路由](../xyuno-backend/services/xinyuzhou-api/src/api/router.ts)。

## 一键启动

在工作区根目录首次复制 `scripts/local/business.env.example` 为 `.env.business.local`，填写独立开发数据库连接和现有开发服务密钥文件路径，然后运行：

```sh
cd /Users/markqin/xb-project/xyuno-remake
./scripts/start-business.sh --migrate
```

以后运行 `./scripts/start-business.sh`。脚本启动运营前端（5173）、business-admin-server（18087）、client-server（18085）以及唯一 worker；Ctrl-C 停止本次进程。端口占用会报错，不自动改端口或停已有服务。

配置、外部依赖及可选参数见 [启动说明](../docs/BUSINESS_STARTUP.md)。默认登录需要运行已完成认证迁移的 Node 管理服务。首次在目标开发环境的 `xyuno-backend/services/service-admin-server` 目录显式执行 `SERVICE_ADMIN_CONFIG=<管理配置路径> bun run admin-auth migrate`。用户名密码和原管理 Token 都兑换为短期会话；Bearer 仅存页面内存，正式模式通过 HttpOnly Cookie 恢复原会话，刷新保留当前路由，新登录默认进入首页。若上游仍使用旧管理服务，在启动或构建前显式设置 `VITE_ADMIN_AUTH_MODE=legacy` 可使用旧管理令牌直接登录。

刷新恢复使用 Zustand 5.1.0 管理会话状态，正式 Token 不进入 localStorage／sessionStorage。须一起更新并重启业务前端和 `service-admin-server` 认证服务；服务控制台前端无需改动。使用 HTTPS 或 loopback HTTP，同源代理保留原 `Host`，无需新增环境变量。Cookie 不隔离端口，生产中不同信任域须使用独立主机。完整请求头、Cookie 与恢复响应契约见[管理认证启动指南](../docs/ADMIN_AUTH_STARTUP.md#业务管理端刷新恢复2026-11-21)。本次验证仍在进行，未宣称目标环境已验收。

## 对照与验收

[功能逐项对照、遗漏闭环及验收记录](docs/FUNCTIONAL_PARITY.md) 包含旧源码、真实接口和测试范围。18 个入口包括工作台、六视图看板、审核、已发布、创作者、举报、账号、工单、商品、活动、参与审核、结算、沙箱提现、计价、账单、邀请规则、邀请码、CDK。

业务字段以旧实现与后端协议为准；真实模式已移除早期运行时演示数据和不存在的工单手工状态修改、活动资格/分成字段、邀请码每日上限、演示 CDK 历史等原型功能。UI 使用 shadcn 布局，详情采用弹窗；不是旧 Vue 页面布局的像素复制。

## 开发与测试

```sh
cd /Users/markqin/xb-project/xyuno-remake/xyuno-business-admin
bun install --frozen-lockfile
bun run test
bun run build
```

单独启动前端：`BUSINESS_ADMIN_API_TARGET=http://127.0.0.1:18087 bun run dev`。业务接口转发到 `BUSINESS_ADMIN_API_TARGET`；登录、身份查询与退出接口转发到 `BUSINESS_ADMIN_AUTH_TARGET`（默认 `http://127.0.0.1:18086`）。发布部署时需提供等价同源反代，Vite 开发代理不会进入构建产物。

### 浏览器 API 前缀

前端只使用同源前缀，由 Vite 开发代理和 nginx 改写到后端原路径；后端路径、签名与幂等指纹不变。映射唯一来源为 `src/live/infra/proxy-routes.ts`，nginx 示例见 `scripts/deploy/business-admin-server/business-admin-server.nginx.conf.example` 与 `xyuno-backend/deploy/nginx/business-admin-auth.conf.example`。

| 目标 | 浏览器路径 | 后端路径 | 服务 |
| --- | --- | --- | --- |
| v1 · remake | `/api/v1/{product,capabilities,tasks,actions}/*`（含工单事件 WS） | `/admin/v1/*` | Business（18087） |
| v1 · remake | `/api/v1/{admin-auth,admin-users,service-connections}/*`（按白名单） | `/api/*` | 管理认证与控制面（18086） |
| v0 · xyuno | `/business-targets/v0/product/*`、`/business-targets/v0/auth/*` | 旧 `/admin/v1/product/*`、旧 `/api/*` | 旧 xyuno（仅本地开发代理） |

- v0/v1 表示选择哪套后端，不是 URL 版本号；v0 前缀本次不变。
- 管理会话 Cookie 由认证服务以 `Path=/api/admin-auth` 设置，代理改写为 `/api/v1/admin-auth`。切换前登录的会话不会随新前缀发送，需要重新登录一次。
- 原 `/admin/v1/*` 与 `/api/*` 浏览器入口继续保留，不删除；用户 2026-12-28 决定与未来的管理端口合并一起下线，届时单独评估。
- `/integrations/v1/prompts` 是对外集成接口，不属于浏览器前缀。
- 按模块整理的 v1 接口清单见 [Business Admin 接口清单](../docs/BUSINESS_ADMIN_API_ENDPOINTS.md)。

真实接口验收 `scripts/live-api.integration.ts`：`bun run test:live-api`（先构建 `xinyuzhou-api` 的 `dist`，再用 bun 运行；`--preserve-symlinks` 让 bun 按链接路径从本目录解析 `packages/admin-ui` 里的 `react` 等依赖，与 `tsconfig.json` 的 `preserveSymlinks` 一致，无需给该包单独安装依赖）。审核类决定按当前流程走工单：用例发布创作者、作品发布、举报三条流程，先断言旧决定路由返回 409 `workflow_decision_required`，再以 root 在审核工单上提交结论。数据库由 `localCaseDatabase` 创建并清理（`xyuno_case_<uuid>`，需要 `.runtime/dev-admin` 的本地 PostgreSQL，或设置 `XYUNO_CASE_TEST_LOOPBACK=1` 连接 127.0.0.1:5432；`XYUNO_PILOT_LOCAL_PG=1` 改用 `xyuno_pilot_` 库）。真实数据库及拆分管理服务，管理上游、邮件、OSS 使用受控测试依赖，不访问生产。
浏览器联调 `scripts/communication.integration.mjs`：`bun run test:communication`（先 `bun run build`，再用 bun 与 Playwright Chromium 运行）。首次需安装浏览器：`bunx playwright-core install chromium`（`playwright-core` 为开发依赖，版本 1.66.1 对应 Chromium 1260；也可用 `PLAYWRIGHT_CORE_MODULE` 指向其他安装，`CHROME_BIN` 指定浏览器可执行文件）。测试内的静态服务把 `/api/v1/product/*` 等转发到真实 Business Admin，并用最小桩代替 admin-auth（登录兑换、会话恢复、身份查询）；管理 Token 是否被接受仍由真实 `product/overview` 决定。用例用 Token 登录后展开侧边栏“商品与活动”进入“兑换码”页，点“生成兑换码”覆盖 502、504 两种结果未知后的“重试原请求”与幂等重放。数据库同上由 `localCaseDatabase` 创建并清理，需要案卷归档。
## 代码入口

当前运行入口以 `src/app/router.tsx` 和 `src/app/navigation.ts` 为准；目录保留不代表仍在当前页面链路使用。新增或修改页面先阅读 [管理端页面装修规范](../docs/ADMIN_UI_GUIDELINES.md)，从当前路由选择同类样板。

- `src/live/auth/`：管理员登录、会话恢复、本人资料和手机号绑定；`session.tsx` 验证后保存管理会话，与用户 SK 分离。
- `src/live/infra/`：`api.ts` 负责真实 HTTP、精确金额、幂等键、错误与结果未知处理；`query.ts` 是 URL 查询参数更新 hook，`resource.ts` 管理共享读取状态与刷新生命周期。
- `src/live/domains/`：业务配置、编排、表单与页面按账号（`accounts`）、内容（`content`）、客服（`support`）、经营（`commerce`）、邀请（`invitations`）、计费和计价（`billing`）、统计（`analytics`）、工作台（`workbench`）、系统（`system`）收拢；工单（`workflows`）、提示词（`prompts`）、工作量（`workload`）保留各自模块。仅在需要时设置 controller、表单或详情组件，不要求各目录具有相同层次。
- `src/live/shared/operations/`：跨领域运营页面组合。`page.tsx` 组合 controller、列、工具栏、结果和详情弹窗；`list-api.ts` 校验关键列表响应结构、记录标识和分页字段，`list-resource.ts` 维护列表请求生命周期；`model.ts`、`config.ts` 汇总领域元数据，`forms.ts` 分发领域表单。这里仍有跨领域协调，不代表所有业务页面已经独立。
- `src/live/shared/forms/`：通用表单结构、字段展示和请求回放；`shared/lists/`、`shared/charts/`、`shared/metrics/` 分别提供列表、图表与指标展示组合。
- `src/live/shared/action-dialog.tsx`：统一操作弹窗、幂等与结果未知状态、未保存和进行中关闭保护；`display.ts`、`data-view.tsx`、`choice.tsx`、`panel.tsx` 分别提供基础字段展示、详情视图、选择控件与面板。
- `src/app/`：路由、真实导航、布局；退出也经过导航关闭保护。
- `src/live/compat/v0/`：真实旧目标的兼容适配，保留既有接口和流程边界；不属于历史原型。
- `src/demo/`：历史演示实现与测试资料；已从运行时 API 和认证入口断开，不作为当前启动方式。
- 早期原型 `src/mock/`、`src/features/` 已于 2026-12-18 删除（未被任何路由引用）；当前页面全部在 `src/live/`。
- `scripts/live-api.integration.ts`：18 模块真实 API 联调；`scripts/preview-fixture.ts`：可复现的隔离浏览器验收环境，普通启动脚本不会调用它。

`xyuno-client` 仍通过 Vite 别名使用业务管理端 `src` 中的 UI，并直接引入业务管理端全局样式，同时依赖 `packages/admin-ui`。本轮结构整理未解除应用耦合；修改共享 UI、主题或全局样式时仍须评估用户端影响。

历史方案和验收记录保留当时路径与行号。查找现实现时，原 `live/pages.tsx` 对应 `live/shared/operations/` 中的页面组合，原 `forms.ts` 已拆到领域表单与 `shared/forms/`，原 `components.tsx` 对应 `shared/` 下的展示组件和 `action-dialog.tsx`；原 `workflows/`、`prompts/`、`workload/` 已移入 `domains/`，原 `v0/` 已移入 `compat/v0/`。旧行号不能直接套到新文件，历史验收结果也不能替代本次验证。

## 参考与来源

参考 [satnaing/shadcn-admin](https://github.com/satnaing/shadcn-admin)，核验提交 `e16c87f213a5ba5e45964e9b67c792105ec74d26`。直接复制其 Sidebar、Header、Main、主题、布局设置、DataTable 和底层 UI 依赖，共 46 个源码文件（清单见 `licenses/template-files.json`）；保留原版主题变量、字号和间距，并将文案与数据适配为业务模块。Users 的表格结构用于业务列表，Apps 的卡片结构用于商品与活动，Dashboard 的统计卡片与柱状图结构用于工作台。没有复制 Clerk 或 fake 登录。依赖版本固定在 `package.json`，独立 `bun.lock` 锁定实际安装树，未改后端依赖。

Sat Naing MIT 版权声明保留于 `licenses/shadcn-admin-MIT.txt`。
业务导航图标通过 IconMCP 按语义搜索后获取，保存为 `src/assets/icons/*.svg`，见 `licenses/icon-sources.md`。模板组件保留原有 lucide / Radix 图标，未批量替换。产品运行不依赖 MCP。

