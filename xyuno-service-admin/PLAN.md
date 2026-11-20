# xyuno-service-admin 迁移方案

> 2026-11-16 后续范围更新：用户已授权将 Python 管理后端重写为 Bun + Express + TS + Drizzle。当前只读接口批次已在 `xyuno-backend/services/service-admin-server` 实施，未达到全量替换条件；下文旧 Python API 仍是兼容基准。C++ 与独立资源适配器不改，前端页面未在本批实施。


本目录定位为服务与平台资源管理前端。方案依据原 `xyuno` 源码只读摸排，未访问生产；当前仅建立目录与计划，不表示页面或 Python/C++ 服务已迁移完成。

## 服务边界

原平台管理控制面是 `apps/webui/` 的 Python 服务与原生 JavaScript 页面，负责超级管理员/代理商、APP、SK、License/SN、上游同步、音色、资源配置及检查。C++ 网关 `apps/gateway/` 负责 SK 鉴权、平台会话、并发/SN 池与协议桥接。它们没有包含在当前 Express + TypeScript + Drizzle 业务后端迁移中。

第一阶段只替换管理前端，继续通过原有 API 调用 Python 管理服务和现有 Node 技术管理接口。不得直接访问数据库、在浏览器调用内部资源接口，或为了模板改动旧接口、权限及状态流转。

建议把原 `webapp2/src/views/ProviderAdmin.vue` 与 `ControlAdmin.vue` 对应的技术页面放入新服务管理端，作为新的 UI 归属；它们仍调用现有 Node 管理 API，不迁移其后端归属。作品审核、交易、工单等产品运营页面归 `xyuno-business-admin`。

## 页面、接口、权限与保留点

| 新页面 | 旧来源与现有 API | 必须保留 |
| --- | --- | --- |
| 运行总览 | Python `overview`；GET `/api/bootstrap`、`/api/licenses`、`/api/apps`、`/api/benchmark` | 原 UI 仅 superadmin；数据来自本地快照，历史压测不能展示成实时指标 |
| License 与 SN 设备 | Python `licenses`；GET `/api/licenses`，POST `/api/operations`、`/api/operations/reconcile` | 原 UI 仅 superadmin；激活确认、operation_id、running/completed/failed/uncertain 与结果核实；License Key 不下发浏览器 |
| 上游应用 | Python `apps`；GET `/api/apps`、`/api/app`，POST `/api/drafts`、`/api/sync`、`/api/operations` | 原 UI 仅 superadmin；本地草稿、版本、保存/同步分离；页面读取不自动拉上游 |
| 代理商应用 | Python `products`；GET `/api/access`，POST `/api/access` 的 create_application/configure_application/delete_application，POST `/api/sync` | superadmin 全局、dealer 自己名下；提示词/变量/音色/config version；删除仍保留审计 |
| SK 管理 | Python `devices`；GET `/api/access`、`/api/access/detail`；POST `/api/access` 的 create_device/configure_device/reveal_device_key/delete_device_key | 租户归属限制；SK 创建后不可修改或重发，只能查看、删除、新建；保留 assignment_version |
| 音色管理 | Python `voices`；GET/POST `/api/voices`；POST `/api/voices/upload`；GET/POST `/api/voices/preview`、`/api/voices/delete`；GET `/api/voices/preview/audio`、`/api/voices/bindings`；POST `/api/voices/bindings/reconcile` | root 公共音色、dealer 自有音色；注册/试听/删除任务、上传限制与绑定核实；克隆关闭时已有目录/绑定/试听仍可用 |
| 代理商与权益 | Python `access`；GET `/api/access`，POST `/api/access` 的 create_dealer/set_plan/rotate_login/disable_dealer | root 创建/停用/换管理口令和设置到期/上限；dealer 仅在允许时调整自身并发；当前 SK 数量与请求额度不限 |
| 数据库检查 | Python `database`；GET `/api/developer/database`、`/api/access/detail` | 数据库检查仅 superadmin；白名单只读、分页、字段脱敏，不添加任意 SQL 编辑器 |
| 架构与接入 | Python `guide`；GET `/api/developer/guide` | superadmin，继续受服务端权限约束 |
| 审计与操作核实 | GET `/api/audit`，POST `/api/operations/reconcile` | 可在新 UI 独立成页；uncertain 先核实，不按普通失败直接重放 |
| 模型供应商与模型 | 原 `ProviderAdmin.vue`；Node `/admin/v1/providers`、`/admin/v1/models` 及各 PATCH `/:id` | 保留现有管理身份、供应商密钥保护、ACL、版本冲突和配置规则；不是新增 Python 接口 |
| 能力控制、任务与动作 | 原 `ControlAdmin.vue`；Node `/admin/v1/capabilities`、`/admin/v1/tasks`、`/admin/v1/actions` 及已支持子路径 | 保留 Node 的能力开关、任务状态、审计、幂等和角色规则；不能用平台 APP/SK 配置代替业务能力控制 |

所有接口的方法、字段、分页、返回结构和支持子路径以现有服务实现及逐接口记录为准，表中路径是功能分组，不代表应扩展任意 REST CRUD。

## 双 API client 与登录

前端按 `features` 组织页面，设两个明确的网络适配器：

- `platform-admin-client`：调用原 Python `/api/*` 平台管理接口，保留动作式 POST、operation_id、同步任务轮询、上传与二进制音频等协议。
- `business-control-client`：调用 Node `/admin/v1/providers|models|capabilities|tasks|actions`，保留其 Idempotency-Key、revision 和错误语义。

两者采用独立的基地址、查询缓存命名空间、错误适配、角色/能力判断。开发代理和部署反代必须明确落到各自服务，不能让两个 `/api` 模糊共用目标。浏览器只使用同源入口，不写入内部监听地址或服务端凭据。

原 Python 登录是管理口令 Bearer → GET `/api/bootstrap` 返回 `principal{id,name,role}`。令牌在页面内存 `state.token`，退出清空页面状态；不得照搬模板示例持久化令牌或替换成 Clerk/演示登录。Node 技术接口继续沿用其现有管理身份验证；共享同一管理身份并不意味着两类 API 权限完全相同。是否统一登录体验应在联调时按原协议验证，不新造服务端会话或默认放宽权限。

当前平台角色为 `superadmin` 与 `dealer`；`tenancy.py` 中存在旧 admin→dealer 的迁移兼容逻辑。隐藏菜单仅作 UI 提示，最终权限继续由后端校验。切换账号或退出必须清理两类 API 的缓存与敏感详情，防止跨代理商残留。

以下内部接口不进入浏览器调用清单：`/api/internal/resolve`、`/api/internal/runtime-routes`、`/api/internal/web-registration`、`/api/internal/business-voices`、`/api/internal/role-images`。现有要求为超级管理员且回环调用，不能通过新前端反代绕开。

## shadcn-admin 的使用范围

模板用于应用外壳、侧栏、面包屑、数据表格、筛选分页、表单、详情页和状态反馈。登录、角色权限、数据来源、业务动作及任务协议按本项目重新接入。移除演示数据和不需要的示例页面，避免把演示按钮当真实业务功能。

建议 feature 目录：`auth`、`overview`、`licenses`、`upstream-apps`、`applications`、`devices`、`voices`、`dealers`、`audit`、`database`、`guide`、`providers`、`models`、`control`。跨页面共享业务状态应限于真实需要；服务器数据由查询缓存管理，表单使用独立提交模型。

Dialog 遵守项目约定：遮罩、Esc、关闭、取消统一判断实际待提交数据；未修改直接关闭；修改后使用「有未保存的修改，关闭后将放弃这些修改。」确认；上传/提交/结果未知阶段保留关闭限制。新图标按 IconMCP 搜索获取、本地保存与许可要求执行，不主动批量替换现有图标。

## 阶段与验收

| 阶段 | 任务 | 验收标准 |
| --- | --- | --- |
| S0 契约冻结 | 固定旧页面/动作/角色/错误码、操作状态和 API 样例；确认双服务代理路径 | 每个旧功能有新页面归属和接口；明确哪些还由 Python/C++ 提供；无生产凭据进入仓库 |
| S1 外壳与认证 | 模板裁剪、中文导航、双 client、管理身份恢复/退出、路由守卫、缓存隔离 | superadmin/dealer 菜单正确；401/403行为一致；退出与换账号不残留数据；演示认证不可进入真实页面 |
| S2 只读视图 | 总览、License列表、APP/SK详情、权益、审计、技术配置只读页 | 数据与旧页面/接口同口径；搜索/分页正确；敏感字段不泄露；快照与实时/历史数据标识准确 |
| S3 平台写操作 | 代理商权益、APP配置、SK新增删除、上游草稿与同步 | 跨代理商拒绝；version/assignment_version冲突；SK不重发；保存与同步分离；相同操作标识重放不重复副作用；uncertain可核实 |
| S4 音色与技术管理 | 音色注册/上传/预览/删除/绑定；Node供应商/模型/能力/任务/动作页 | 克隆开关行为一致；上传上限和忙碌保护；任务轮询和失败恢复；密钥隐藏、ACL、revision、能力规则保持；两 client不串路由 |
| S5 开发工具与全量验收 | 只读数据库、文档、响应式、键盘操作、完整双角色回归 | 未修改/修改后继续或放弃/改回原值/重新打开/操作中保护均通过；数据库无任意写入口；全部旧流程映射完成后再切换入口 |

不在这一前端迁移中改写 Python 管理数据库、C++ 网关、License签发、资源同步算法或业务账本。后续如需统一为 TS 后端，应另立有新旧对照和数据归属验证的项目阶段。

## 源码证据

以下路径相对于原 `/Users/markqin/xb-project/xyuno`，只读作为对照：

- `apps/webui/README.md`：管理控制面职责与音色克隆开关。
- `apps/webui/static/index.html:23`：九个主导航入口与业务运营跳转。
- `apps/webui/static/app.js:26`：Bearer API封装；`:70` 起登录与角色导航限制。
- `apps/webui/static/tenancy.js`：APP/SK/权益表单、版本字段、删除与同步确认。
- `apps/webui/server.py:595`：GET 路由；`:980` 起 POST 路由和内部接口访问限制。
- `apps/webui/tenancy.py:350`：动作表、SK禁止重发、代理商权益规则。
- `apps/webui/inspector.py:107`：superadmin只读数据库检查。
- `webapp2/src/views/ProviderAdmin.vue`、`webapp2/src/views/ControlAdmin.vue`：现有 Node 技术管理页面。
- `docs/MIDDLEWARE_BOUNDARIES.md`：Python/C++/Node服务、端口与数据归属。

当前重写后端的 `src/api/router.ts` 将 `/admin/v1/product/*`、能力/任务/动作及供应商/模型分开调度；这些 Node 接口迁移记录不能作为 Python 管理平台已迁移的证明。
