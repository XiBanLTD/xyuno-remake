# Business Admin v0 只读接入验收记录

日期：2026-11-27。状态：管理端 v0/v1 选择与旧业务只读适配已实现，关键本地浏览器链路已验收；全量测试含已定位的未处理冲突，未部署生产。

本轮在现有 remake Business Admin 内兼容旧 xyuno，复用 Shell、导航、共享列表与 DataTable、只读详情等组件。新增目标上下文、旧 DTO／路径适配和小型只读渲染层，不另建管理前端、不复制旧业务服务。新 Client 公共 API 未因本轮改动改变；用户 `/api/v0/*` 仍是独立未实现任务。

方案依据：[管理版本切换设计](API_VERSION_SWITCH_DESIGN.md)。本记录只描述当前只读阶段，不将旧业务写操作或生产控制面验收计作完成。

后续批次已增加账号一次补录／启停和作品审核两类限定写，见[写接入记录](ADMIN_V0_WRITES_ACCEPTANCE_20261127.md)。本文保留只读阶段当时的范围、数据与测试事实，不将后续写能力回写为早期已完成。

## 1 接入实现

| 能力 | 当前实现 |
| --- | --- |
| 登录目标 | 登录页提供 `v0 · xyuno`、`v1 · remake`；默认 v1，目标偏好存 sessionStorage，只作用当前标签页 |
| v0 认证 | 仅管理 Token，Token 保存在内存；调用旧 `product/session`，使用返回的 role/access，不伪造管理员 ID 或 tenant |
| 受限运营 | `review_tickets` 直接进入作品审核，仅开放作品审核与客服列表；不被 overview 准入挡住 |
| v1 | 保留现有认证配置及原业务路径，不将新会话交给旧控制面 |
| 目标隔离 | 目标 ID 由配置的 origin 组合区分；切换终止旧读取，递增请求代次，旧响应不得污染新状态 |
| v0 代理 | `/business-targets/v0/product/*` 映射旧 `/admin/v1/product/*`；bootstrap 使用独立 auth 映射，精确 GET 白名单 |
| 只读保护 | 非白名单和所有写方法拒绝；v0 不发送浏览器 Cookie，旧响应 Set-Cookie 不回写浏览器 |
| 本地限制 | v0 target 仅接受已配置的本地 HTTP origin；配置缺失明确拒绝，不回落 v1 或演示数据 |

主要实现：[目标上下文](../xyuno-business-admin/src/live/target.ts)、[登录与会话](../xyuno-business-admin/src/live/session.tsx)、[认证状态](../xyuno-business-admin/src/live/auth-store.ts)、[请求适配](../xyuno-business-admin/src/live/api.ts)、[代理与边界](../xyuno-business-admin/vite.config.ts)。

## 2 只读功能范围

旧 17 个入口加“已发布作品”共 18 个导航定义，复用当前导航和页面结构；这不表示 18 个入口都具有可调用的旧只读 API。

| 模块 | 本轮开放范围 |
| --- | --- |
| 概览、数据看板 | 旧概览及六类看板查询，按旧字段展示，不把缺失的新指标补成零 |
| 账号 | 旧字段映射、列表 cursor、详情及 before 历史查询；不开放新账号创建、删除及批量操作 |
| 作品审核、已发布作品、创作者、举报 | 列表与已接入的只读详情；无批准、驳回、处置或新工单调用 |
| 客服 | 仅列表。旧详情 GET 会标为已读，有写副作用，因此不开放该详情 |
| 商品、活动 | 列表查询，不开放编辑及上下架 |
| 参与审核、收益、沙箱提现 | 列表与只读详情，保留金额单位及沙箱说明，不执行决定或结算 |
| 模型计价 | 超级管理员只读；其他角色不获得此模块权限 |
| 账单、邀请规则、内测邀请码 | 按旧查询参数与分页读取；邀请码 upstream 保留 product 前缀 |
| 兑换码 | 明确该阶段不支持；旧端无可用的只读查询，不为占位发请求或开放生成动作 |
| remake 独有模块 | 新工单、流程、工作量、管理员账号与其他无旧等价能力的模块不在 v0 开放 |

复用点：[Shell](../xyuno-business-admin/src/app/shell.tsx)、[路由](../xyuno-business-admin/src/app/router.tsx)。兼容层：[旧 DTO 与能力](../xyuno-business-admin/src/live/legacy-product.ts)、[只读页面](../xyuno-business-admin/src/live/legacy-readonly.tsx)、[精确路由白名单](../xyuno-business-admin/src/live/legacy-routes.ts)。只读渲染层约 144 行；旧身份、分页、金额、权限和业务执行仍由旧服务负责。

## 3 本地目标与数据边界

本地管理页面为 `http://127.0.0.1:5175`。v0 对接 18084 上原位执行的旧 `xyuno/services/xinyuzhou-api/server.mjs` 及旧 contracts；loader 仅借用 remake 已安装的第三方依赖，不复制业务。随机隔离 PostgreSQL 库为 `xyuno_v0_readonly_47984b451bc1`，显式种子账号、作品和审核各 1 条。19190 仅为 bootstrap 授权协议 fixture，不是旧 Python 控制面。v1 保持既有本地 remake 目标。

运行材料位于 `.runtime/business-v0-local/`：README、启动脚本、verification.json、source-manifest.json（101 个旧文件哈希及依赖版本）和私有配置。凭据不写入文档或 Git。前端配置为 `BUSINESS_ADMIN_V0_API_TARGET=http://127.0.0.1:18084`、`BUSINESS_ADMIN_V0_AUTH_TARGET=http://127.0.0.1:19190`。

联调期间前台工具会话曾退出，两个端口随之停止；界面报告连接失败，没有回落 v1。已按同一数据库和 Token 恢复为独立会话，不重复创建数据或 worker。停止时先读取该目录 `server.pid`，核对进程命令确为该目录 `start.mjs` 后发送 TERM；不凭文档历史 PID 杀进程，不删除数据库。

受限 `mk-ops` 身份使用旧数据库摘要和原生业务认证，不经过 bootstrap fixture。普通超管使用 fixture 验证协议，因此该环境验证了新管理 UI 对旧 Node 业务协议的适配，不等于真实旧 Python 控制面的签发、吊销、过期、租户认证，或生产凭据、历史生产数据及外部服务已验收。数据为隔离种子，不能把概览中的种子数量当作用户真实业务数量。

旧项目仅作为实现来源对照，本轮未修改旧项目业务文件。v0/v1 不双写，也不自动同步两个目标的数据。

## 4 验证结果

| 验证 | 当前结果及边界 |
| --- | --- |
| 旧业务 API 直连 | 15 项全部通过：readyz、缺失／错误 Token、fixture bootstrap、普通 session／overview／accounts／reviews、受限 session／reviews、受限 overview／accounts 拒绝、API／fixture 写拒绝及用户路由拒绝 |
| 本地浏览器 | v0 登录→旧概览审核数 1→复用移动侧栏进账号→旧测试账号 1 条→详情→Esc 关闭→作品审核待审 1 条；无写按钮。退出切回 v1 后密码／短信／Token 三入口存在且凭据清空；错误 Token 验证通过 |
| 目标中断恢复 | 旧服务停止时明确连接失败；恢复同库目标后点击重试成功，没有回落 v1 |
| 页面与交互 | 初始桌面登录及深色窄屏目视正常；未完成全浅色和键盘矩阵，不称全视觉验收 |
| 认证与目标隔离 | 17 项通过：原 auth-store 12 项、新增 target 5 项；本轮未重新进行真实 v1 浏览器登录 |
| 新只读 UI 与适配 | 新增 9 项全部通过 |
| 类型检查与构建 | typecheck、build 通过 |
| 前端全量测试 | 首次 277 项中 270 通过、7 失败；相关修正与归因见下文，未重新跑全量，不能记为全量通过 |
| 生产 | 未部署、未迁移、未连接生产数据进行验证 |

全量失败处理：90／92 天断言与 auth 异步 toast 等待两项已修正并定向重跑通过；onboarding 独立重跑通过，初次失败为全量运行中的 5 秒负载超时。另 4 项是默认列／编辑器测试与当前已提交的并行 table-columns 契约冲突：work-orders 的 approved_at、publications 的 referenced_asset_bytes、billing 的 reserved 默认隐藏，以及隐藏最后一列后 editor 重挂关闭。它们不经过本次 Shell／target，本轮保留用户并行行为，未为使测试通过改变这些契约。这是归因结果，不表示另一次全量实测只剩 4 失败。

## 5 剩余工作

1. 补齐尚未覆盖的只读导航、受限运营浏览器、刷新恢复、多标签页、浅色及键盘矩阵；当前已验收的登录、账号详情、审核和退出切换不重复称作全矩阵通过。
2. 按当前 table-columns 契约处理 4 项已定位测试冲突，再安排完整回归；本轮未处理这些并行契约，不将定向通过替代全量结果。
3. 在真实获授权的旧开发控制面验证 bootstrap/access、Token 权限及注册 APP 归属；本地 fixture 不代替该项。
4. 旧写操作仍按模块逐项接入，保留幂等、revision、权限及未知结果核实。客服详情的已读副作用需纳入对应写批次。
5. 用户 API v0 的登录、初始化、草稿兼容继续按独立路由清单实施，不由本轮管理版本选择代替。
