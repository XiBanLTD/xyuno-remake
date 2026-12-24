# 管理认证启动与首次开通

2026-11-24：两端共用 Token／用户名密码认证与管理员身份，各自登录，Bearer 各自保存在内存。本轮完善业务管理端已有的管理员手机号验证码登录、绑定与频控反馈，短信按环境配置启用。本文是隔离开发环境操作指南，本次未对生产或现有数据库执行迁移、未部署、未真实发送短信。

## 配置与显式迁移

使用已具备原 `platform` schema、账号及权限数据的隔离开发库。认证迁移只追加认证表和停用撤销触发器，不创建 PostgreSQL 数据库、不初始化原平台账号或复制旧凭据。

准备自己的私有 JSON 配置，结构以 [ManagementServerOptions](../xyuno-backend/services/service-admin-server/src/runtime/server.ts) 为准：`postgres`、`rootToken`、`bootstrap`、`secrets` 必填；按所需模块配置 `catalog`、`control`、`technical`。此处的 `rootToken` 是与该开发环境配套的原管理口令；不是业务用户 SK。不要将配置和凭据提交到 Git。

```sh
cd /Users/markqin/xb-project/xyuno-remake/xyuno-backend/services/service-admin-server
bun install --frozen-lockfile
export SERVICE_ADMIN_CONFIG=/absolute/path/to/isolated-config.json
bun run admin-auth migrate
bun run admin-auth init-root your_admin_username
SERVICE_ADMIN_READONLY_SLICE=1 bun run start
```

请将配置路径和用户名替换为实际值。迁移在事务中记录版本及校验和；常规启动不自动迁移。`init-root` 仅为已存在、启用且尚未绑定用户名的 `root` 绑定登录资料，不能重复覆盖，也不创建新 root 或设置密码。用户名为 3–64 位 ASCII 字母、数字、点、下划线或短横线，保存时 trim 并转为小写。

当前启动入口仍要求 `SERVICE_ADMIN_READONLY_SLICE=1` 显式开启隔离运行；该历史命名不表示新增认证操作只读，也不表示整个旧管理服务已可替换。默认监听 `127.0.0.1:18086`，可通过 `PORT` 和 `SERVICE_ADMIN_HOST` 配置。

## 启动两端与授权链

服务管理端开发入口：

```sh
cd /Users/markqin/xb-project/xyuno-remake/xyuno-service-admin
bun install --frozen-lockfile
SERVICE_PLATFORM_ORIGIN=http://127.0.0.1:18086 bun run dev
```

默认前端端口为 5175。`SERVICE_PLATFORM_ORIGIN` 指向上述 Node 管理服务；技术资源的 `SERVICE_CONTROL_ORIGIN` 默认同为 18086，策略接口的 `SERVICE_POLICY_ORIGIN` 默认 18087。按实际启动拓扑配置，不要将新会话发往未适配的旧 Python 服务。

业务端按 [Business 一键启动](BUSINESS_STARTUP.md) 配置并运行。其 `ADMIN_AUTH_ORIGIN`、业务服务管理授权地址，以及 Node 技术服务 JSON 中的 `technical.config.adminAuthOrigin` 必须指向同一个已适配管理认证服务。本工作区的 `scripts/run-business-admin.sh` 会在 18086 未运行时启动本地认证服务，已有进程则继续复用。

两个前端默认使用新会话模式。混合旧环境应在对应前端启动／构建环境设置 `VITE_ADMIN_AUTH_MODE=legacy`，使用原 Token 登录；Vite 配置变更后需重启开发服务或重新构建。新会话接入要求所有相关授权路径均已适配，不能只确认登录页可用。正式同源代理配置示例位于 `xyuno-backend/deploy/nginx/`；本次未部署这些示例。

## 业务管理端刷新恢复（2026-11-21）

须一起更新并重启业务前端与 `service-admin-server` 认证服务；服务控制台前端无需改动，仍使用原内存会话。本次验证仍在进行，以下是接入要求，不表示目标环境已部署或全量验收。

正式业务端在登录、退出、改密和 `POST /api/admin-auth/me` 时携带 `X-XYUNO-Business-Session: 1`。同源代理须保留浏览器原 `Host`；不新增环境变量。使用 HTTPS，或仅在 loopback 上使用 HTTP。恢复 Cookie 设置 `HttpOnly`、`SameSite=Strict`、`Path=/api/admin-auth`，HTTPS 下另设 `Secure`。Cookie 名按 origin 区分正常应用，但 Cookie 不隔离端口；生产中不同信任域须使用独立主机。

无恢复 Cookie 时 `POST /me` 返回 `200 {session_token:null}`；过期或吊销返回 401 并清 Cookie。成功恢复仍使用原绝对有效期，Bearer 仅存内存，再查询身份和运营权限。刷新保留当前路由，新登录默认进入首页；正式凭据不写入 localStorage 或 sessionStorage。显式 `legacy` 模式不提供此恢复能力。

## 首次设置密码

1. 打开服务管理端，切换“Token 登录”，使用该开发环境的原 root 管理口令登录。
2. 进入“管理员账号”，打开 root 详情，选择“签发密码设置凭据”并确认。超过最近认证时限时，先按页面要求重新认证。
3. 妥善保存本次显示的一次性凭据；有效期 15 分钟，明文只显示一次。退出后，在服务端登录页选择“使用一次性凭据设置密码”，输入凭据和新密码。
4. 密码至少 12 个字符、最多 256 字节，原样处理，不 trim。设置成功后，用用户名密码登录任一管理端；两端共用账号，但不自动互相登录。

代理商账号先按原“代理商与权益”流程创建，由超级管理员在“管理员账号”保存用户名，再签发密码设置凭据交给账号使用者。系统不自动发送外部通知。不要通过修改账号 ID、角色或租户归属来开通登录。

签发响应丢失或操作结果未知时，使用页面提供的核实入口确认状态，不盲目重复签发。凭据兑换一次后失效；密码设置会撤销该账号已有会话。会话绝对有效期 8 小时；业务管理端通过 Cookie 恢复原会话，刷新不延长有效期，服务控制台刷新仍需重新登录。退出会撤销当前会话。原 root 管理口令仍保留为恢复入口。

## 业务管理端验证码登录与手机号绑定

先在隔离数据库执行上述 `admin-auth migrate`，应用 001、002 两版迁移。002 为既有管理身份增加唯一手机号查找摘要、脱敏号码和短信挑战表。为管理认证服务进程注入下列环境变量，然后重启该进程。

| 环境变量 | 用途 |
| --- | --- |
| `ADMIN_SMS_ENABLED` | 设为 `true` 开启渠道 |
| `ADMIN_SMS_ALIYUN_ACCESS_KEY_ID`、`ADMIN_SMS_ALIYUN_ACCESS_KEY_SECRET` | 经授权使用的阿里云短信发送凭据 |
| `ADMIN_SMS_ALIYUN_SIGN_NAME`、`ADMIN_SMS_ALIYUN_TEMPLATE_CODE` | 审核通过的国内签名及带 `code` 参数的六位验证码模板 |
| `ADMIN_SMS_HMAC_KEY_HEX` | 独立随机生成的 32 字节密钥，编码为 64 位十六进制。在各次启动间保持一致，直接替换会使现有号码无法定位。 |
| `ADMIN_SMS_HOURLY_BUDGET` | 全服务滚动一小时的最大发码请求数，正整数 |

本地业务端 5175 使用 `scripts/run-business-admin.sh dev` 或 `run` 启动时，脚本加载 `.runtime/dev-admin/admin-sms-provider.env` 与 `.runtime/dev-admin/admin-sms-local.env`，只将上述 7 个 `ADMIN_SMS_*` 白名单变量传给新建的认证进程；前端和业务服务继续使用清理后的环境，不接收短信凭据。若 18086 已运行，新配置不会注入旧进程；须通过该认证进程所属的启动器重启，脚本不会自动重启或发送短信。

2026-11-24 本地接入使用两份 Git 忽略的私有文件：`admin-sms-provider.env` 仅保存用户授权借用的四项阿里云供应商配置；`admin-sms-local.env` 保存本项目独立随机 HMAC、启用开关及每滚动一小时 20 次的全服务预算。文件权限均为 `600`，父目录为 `700`。本次确认本地手机号查找摘要和短信挑战记录均为空后才创建 HMAC；后续须保留该密钥，不能通过重新生成密钥代替重启。

2026-11-24 已仅重启本地认证进程，健康检查通过；经业务端 `http://127.0.0.1:5175/api/admin-auth/config` 独立核对，返回 `methods={token:true,password:true,sms:true}`、`supported_regions=["+86"]`、`code_length=6`，确认本地短信配置已加载并启用。本次未调用发送接口、未发送短信、未修改远端；真实渠道投递仍未验收。

配置完整时，`GET /api/admin-auth/config` 返回 `methods.sms=true`、`supported_regions=["+86"]`。此值表示服务已加载本地渠道配置。签名、模板与授权能否真实投递需在对应环境单独验证。开发验收使用隔离 PostgreSQL 和测试专用发送器。阿里云 SendSms 的 HTTPS 出站请求按接口约定在查询参数中携带号码及模板变量，请在出站代理及监控中关闭对该请求 URL 查询串的记录。

1. 通过用户名密码或管理 Token 登录业务管理端，前往「账号管理 → 管理员 → 查看详情」，点击「绑定手机号」。普通管理员仅能修改自己的号码。敏感操作要求五分钟内验证过的会话；超过期限时，在原弹窗按提示用密码或 Token 重新认证，原号码、验证码保留，随后继续原操作。普通权限不足仍按原权限处理。
2. 输入 11 位中国大陆手机号，获取并填写验证码后确认。换绑要分别验证原号码和新号码。成功后目标账号的所有管理会话撤销。
3. 在业务端选择「手机号验证码」，使用已验证的绑定号码获取六位验证码并登录。验证码有效五分钟，六十秒重发冷却，每个挑战最多五次尝试。登录后保留账号原有的角色和租户范围。
4. 发码还受手机号每小时 5 次、IP 每小时 20 次及全服务滚动一小时预算约束。遇到 429 时按服务端 `Retry-After` 等待，页面显示剩余冷却；倒计时结束不代表绕过其他额度限制。
5. 网络结果未知时使用页面的核实操作。发送请求用同一 `request_id` 取回原挑战与剩余冷却，不重复发码或重置六十秒；供应商超时后若已收到短信，仍可在有效期内使用。后台将可能投递的挑战保留至消费或过期。绑定确认可在会话仍有效时按原挑战查询是否成功，核实前保留输入和关闭保护。
6. 本人绑定成功会立即撤销当前会话。若成功响应丢失且核实返回 401，旧会话无法继续查询，须重新登录后读取当前管理员已验证的手机号核对结果；不能把 401 当作绑定失败后重复提交，也不能继续使用已吊销会话查询。

流程参考 XBTT 的 `xb_tt/core/views/user_management.py` 与 `xb_tt/sms/services/sender.py`，以及商城后台 `xb_shop_tt/src/views/login/useSmsCountdown.js`。新服务使用自己的管理员、短信配置及管理会话，独立计算验证码，并由 PostgreSQL 原子处理消费与签发。

本轮只完善业务管理端现有管理员验证码链路与后端剩余冷却计算，不包含短信运营中心。后端类型检查通过、定向测试 5 项通过且 0 失败；业务管理端定向测试 64 项通过且 0 失败，`bun run build` 通过。未真实发送短信、未部署，真实渠道投递须在对应环境另行验收。
