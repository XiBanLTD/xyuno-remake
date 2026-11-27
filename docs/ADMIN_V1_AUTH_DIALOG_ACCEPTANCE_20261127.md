# 管理端 Dialog 与 v1 真实认证、双版本隔离本地验收

日期：2026-11-27。状态：v1 真实认证与 v0/v1 隔离 HTTP 矩阵 32/32、Service Admin 全套 57/57、Business Admin 全套 300/300 通过；当前页面真实登录、版本切换及 Service Admin Dialog 焦点恢复已完成限定浏览器验收。未提交、未推送、未部署，未操作生产数据。

本记录接续[真实旧 Python 认证验收](ADMIN_V0_REAL_PYTHON_AUTH_ACCEPTANCE_20261127.md)。前轮 Service Admin 47 项中 46 项通过、1 项 Dialog 焦点恢复失败，以及未重验 v1 真实浏览器登录，均保留为当时事实。本轮单独记录修复与新增证据，不将局部验收扩大为全管理功能或生产验收。

## 1 实际环境与身份来源

实际源码位于 `/Users/markqin/xb-project/xyuno-remake`，未建立另一开发副本。以下进程信息为本轮核对时的记录，后续启停须重新核对。

| 端口 | 进程与工作目录 | 用途 |
| --- | --- | --- |
| 5175 | PID 95089；`xyuno-business-admin` | 当前 Business Admin Vite 页面及两目标代理 |
| 5187 | 当前 `xyuno-service-admin` Vite 页面 | Service Admin 真实认证与管理员 Dialog 验收入口 |
| 18086 | PID 20511；`xyuno-backend/services/service-admin-server` | v1 真实管理认证 |
| 18185、18187 | PID 40388、40391；remake 根目录 | 当前 v1 本地后端链路 |
| 18084、19190 | PID 36149、36153；remake 根目录 | 隔离旧 Node 业务与原位导入的旧 Python 认证 |

v1 身份来自既有独立 dev-admin 随机 root 文件及本地 dealer 密码文件；v0 沿用前轮隔离状态中的真实旧认证身份。本轮没有新造认证 fixture，没有读取生产凭据；文档和脱敏证据不包含密码、Token 或 Cookie 明文。

Service Admin 当前入口的本地配置原将 PLATFORM／CONTROL 指向已无监听的 18176，导致认证 config 返回 502。按本轮授权，只将被 Git 忽略的 `xyuno-service-admin/.env.development.local` 这两项改到已确认的本工作区 18086；POLICY 18177 保持原样，Vite 自行 reload。18086 使用隔离 PostgreSQL `/private/tmp/xyuno-admin-pg-s5eusxuo` 中的 `xyuno_service_admin_local`。当前 5187 的 config、loginToken、me、bootstrap、admin-users、logout 真实 HTTP 均 200，脱敏证据为 `.runtime/dev-admin/service-admin-current-proxy-verification.json`。control providers/models 返回 404，当前配置不提供完整技术模块；POLICY 未验，不能称全控制面可用。

## 2 真实 HTTP 认证与隔离矩阵

可复现入口：[verify-isolation.mjs](../tools/business-auth-local/verify-isolation.mjs)。在本地服务运行且既有测试身份文件可用时，从工作区根目录执行 `node tools/business-auth-local/verify-isolation.mjs`。脱敏结果保存在 `.runtime/business-v0-local/v1-isolation-verification.json`，本轮 32/32 通过。

| 场景 | 实际结果 |
| --- | --- |
| v1 密码登录 | 既有本地 dealer 经真实认证成功，读取本人资料及真实业务 overview |
| v1 Token 登录 | 独立 v1 root Token 换取真实会话，读取业务 overview |
| v1 恢复 | Cookie 恢复同一会话，绝对过期时间不延长；无 Cookie 时返回空会话 |
| Cookie 边界 | HttpOnly、SameSite=Strict、Path=/api/admin-auth，名称按 Origin 区分；原 Cookie 在 localhost Origin 不恢复会话；外部 Origin 请求 403 |
| 业务准入 | 仅携 Cookie、无 Bearer 的 v1 业务请求 401 |
| v0 凭据发往 v1 | v0 root、dealer 在 v1 Token 换会话及业务入口均 401 |
| v1 凭据发往 v0 | v1 root、会话 Bearer 在原 Python、v0 Vite bootstrap 及旧 Node 业务入口均 401 |
| Cookie 与 v0 | v1 Cookie 不能认证 v0；有效 v0 dealer 同时携带 v1 Cookie 仍正常准入，v0 不签发 Cookie |
| v1 退出 | 当前会话撤销，原 Bearer、业务请求及旧恢复 Cookie 均 401，旧 Cookie 被清除 |
| v0 独立性 | v1 退出后 v0 长期 Token 仍有效；v0 代理不开放 logout/revoke，调用返回 403，不吊销长期 Token |

上述 Cookie 边界包含主动注入 HTTP Cookie Header 的测试，用于确认服务端不会误用另一目标凭据；不能据此声称浏览器已经验证 Path 限制或版本切换生命周期。v0 退出的契约仍是清除浏览器副本，不能写成服务端吊销。

## 3 Dialog 修复与自动化回归

两端共享 Dialog 的自定义 `onOpenAutoFocus` 覆盖了 `useAdminCloseGuard` 原本记录打开者的处理器，导致关闭时焦点落到 body。两端均补回对 `contentProps.onOpenAutoFocus()` 的调用，再保留原有标题初始焦点处理；未移除未保存、busy 或结果未知保护。

Service Admin Dialog 测试由 5 项扩展到 15 项，覆盖遮罩、关闭按钮、Esc、取消四条路径下的未修改关闭、修改后继续编辑／放弃及 busy 保护；同时覆盖改回初值、默认／标题初始焦点、受控重开、放弃修改和业务保存主动关闭后的焦点恢复。测试移除原 5ms 等待，改用 fake timers 推进 Radix 现有延迟。Business Admin 新增 2 项焦点回归测试。

| 检查 | 本轮结果 |
| --- | --- |
| Service Admin 完整测试 | 13 个文件、57/57 通过 |
| Service Admin 类型检查 | 通过 |
| Business Admin Dialog 与 UI 定向测试 | 61/61 通过 |
| Business Admin 类型检查 | 通过 |
| Business Admin 完整测试 | 52 个文件、300/300 通过 |
| 两端生产构建 | 最终目录结构下各自执行 `npm run build`，均通过 |

实际命令为 Service Admin `npm test`、Business Admin `npm test -- --maxWorkers=2`，以及两端各自 `npm run typecheck`。Business 首轮存在沙箱 listen EPERM 及 1 项认证时序失败；允许本机 HTTP 测试服务监听后以 2 workers 完成全套重跑，认证时序项亦通过。首次失败不被改写为通过。

只读检查确认 5187 与 5174 的实际 Vite 响应已包含修复调用；浏览器交互结果单列于下节，不能用源码响应或单测代替。

## 4 当前页面浏览器验收

当前 `http://127.0.0.1:5175` 已完成以下真实浏览器验收：

| 场景 | 实际结果 |
| --- | --- |
| v1 密码登录 | 经真实后端登录，进入显示真实数据的工作台 |
| v1 刷新恢复 | reload 后通过 Cookie 恢复进入同一工作台 |
| v1 退出 | 用户菜单退出后回登录页，用户名、密码为空 |
| v1 → v0 | 选择 v0 后 Token 为空；使用真实旧 dealer Token 登录进入旧概览 |
| v0 退出及返回 v1 | 退出后 Token 为空；切回 v1，重新密码登录成功进入 v1 工作台 |

当前 `http://127.0.0.1:5187` 使用真实本地 root Token 登录，在管理员账号列表打开 root 的“详情与安全”Dialog；按 Esc 关闭后焦点回到原“详情与安全”按钮。重新打开后点击“取消”，DOM 中 Dialog 数为 0，焦点再次回到同一按钮，最后退出登录。过程中未提交表单、未修改账号。修改／放弃、busy 等其余分支由上节自动化覆盖，不冒称全部已在浏览器逐项重验。

本轮没有发送短信。Service Admin 首页技术资源仍提示接口尚未迁移，当前 18086 只配置对应认证、bootstrap 等模块；POLICY 18177 未改动、未验收。本次真实登录和 Dialog 验收不代表 Service Admin 所有业务已可用。

## 5 v0 与 v1 代码归属

按本轮追加要求，将旧协议适配集中到 `xyuno-business-admin/src/live/v0/`，v1 保持现有 `src/live/` 实现；共享 UI、关闭 guard、目标选择和 transport 继续共用。目标是让版本专属业务与认证校验有明确归属，不复制两套共享基础组件。

| 调整 | 最终路径与范围 |
| --- | --- |
| v0 业务模块 | `src/live/v0/legacy-product.ts`、`legacy-readonly.tsx`、`legacy-routes.ts`、`legacy-write-actions.tsx`，从 `src/live/` 原位迁移，保留文件名 |
| v0 身份归一化 | 新增 `src/live/v0/session.ts`，承接 role/access 校验及 `legacy_restricted` 归一化；共享 auth-store 调用此边界 |
| v0 回归测试 | `src/tests/v0/legacy-product.test.ts`、`legacy-readonly.test.tsx`、`legacy-writes.test.tsx`、`legacy-proxy.test.ts` |
| 调用方 | router、shell、api、auth-store 与 Vite 配置更新引用；测试 mock/import 和代理配置相对路径同步更新 |

结构调整后的最终全套结果仍为 Business Admin 52 个文件、300/300，Service Admin 13 个文件、57/57，两端类型检查通过。当前 5175 实际响应已确认 router 加载 `v0/legacy-readonly`、auth-store 加载 `v0/session`；5187 仍包含 Dialog 修复。v0 代理测试继续使用独立临时 cacheDir，不污染开发服务器缓存。

此前记录如出现 `src/live/legacy-*` 或 `src/tests/legacy-*`，指的是当时路径，当前实现以上述 `v0/` 目录为准；历史执行事实不因此改写。

## 6 保留边界

本轮尚未验证真实短信投递、完整浅深色／窄屏／键盘矩阵、全部管理功能、真实外部上游和生产环境。v0 仍只开放此前已确认的账号一次补录／启停及作品审核两类限定写，其他旧管理写模块及用户 `/api/v0/*` 不属于本轮完成范围。

“互不影响”仅指本记录实际验证的认证、凭据、恢复、退出及目标切换边界，不代表全部业务、并发时序或所有浏览器场景已穷尽。既有未提交改动保留，本轮不执行提交、推送、合并或部署。
