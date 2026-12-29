# Business Admin v1 前端接口清单

核对日期：2026-12-21，基于提交 `90a00c5e` 的前端代码静态整理。范围只含 v1 · remake 目标实际发出的请求，不含 `xyuno-business-admin/src/live/compat/v0/` 的 v0 适配与测试代码。接口语义以后端实现为准；本清单用于查看前端按模块调用了哪些接口，不代表接口验收。

错误码、405 与 `Allow` 头、分页错误、判定顺序见 [Q13 错误码统一](ERROR_CODE_UNIFICATION_20261229.md)；对外可见的行为变化清单见该文 7.3。
## 路径映射

浏览器只使用同源 `/api/v1/*`，由 Vite 开发代理和 nginx 改写到后端原路径，映射来源为 `xyuno-business-admin/src/live/infra/proxy-routes.ts`，说明见 [README 浏览器 API 前缀](../xyuno-business-admin/README.md#浏览器-api-前缀)。

| 浏览器路径 | 后端路径 | 服务 |
| --- | --- | --- |
| `/api/v1/product/*`、`/api/v1/{capabilities,tasks,actions}` | `/admin/v1/*` | Business（18087） |
| `/api/v1/{admin-auth,admin-users,service-connections}/*` | `/api/*` | 管理认证与控制面（18086） |

下表只写浏览器路径。同一路径多个方法合并为一行；「（复用）」表示该接口已在其他模块列出；`:id` 为动态段；列表分页参数（`cursor`/`limit` 或 `page`/`page_size`）不逐一列出。

## 登录认证与个人资料

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/admin-auth/config` | 登录方式配置 |
| POST | `/api/v1/admin-auth/login/{password,token,sms}` | 三种登录方式 |
| POST | `/api/v1/admin-auth/sms/challenges` | 发送验证码 |
| GET / POST | `/api/v1/admin-auth/me` | GET 读取身份；POST 用 Cookie 恢复会话 |
| POST | `/api/v1/admin-auth/logout` | 退出 |
| GET / POST | `/api/v1/admin-auth/profile` | 个人资料、改密 |
| POST | `/api/v1/admin-auth/reauth` | 重新验证 |
| GET | `/api/v1/product/overview` | 登录后准入检查 |
| GET | `/api/v1/product/session` | 仅 `mk-ops-` 客服 Token |

## 工作台与消息中心

| 方法 | 路径 |
| --- | --- |
| GET | `/api/v1/product/work-orders/workbench` |
| GET | `/api/v1/product/work-orders/workbench/trend?from&to` |
| GET | `/api/v1/product/work-orders/summary` |
| GET | `/api/v1/product/work-orders/notices?unread&event&q` |
| POST | `/api/v1/product/work-orders/notices/read` |
| GET | `/api/v1/product/security-audit/alert-notices` |
| POST | `/api/v1/product/security-audit/alert-notices/read` |

## 全局搜索（均为复用）

`GET /api/v1/product/work-orders/:id`、`GET /api/v1/product/accounts/:id/summary`、`GET /api/v1/product/prices`

## 数据看板

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/product/dashboard?view&range&from&to&…` | view 取 overview、realtime、features、works、users、push 或 failures；约 60 秒轮询 |
| POST | `/api/v1/product/dashboard/push-weights` | 加精、撤销加精 |
| GET / PATCH | `/api/v1/product/dashboard/settings` | 刷新间隔 |

## 用户数据统计

| 方法 | 路径 |
| --- | --- |
| GET | `/api/v1/product/data-statistics/overview`（另带 `include=content` 读取内容数据） |
| GET | `/api/v1/product/data-statistics/users` |
| GET | `/api/v1/product/accounts/:id/data-statistics` |

## 客户账号

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/product/accounts` | 列表 |
| GET | `/api/v1/product/accounts/export` | 导出 CSV |
| POST | `/api/v1/product/accounts/create` | 创建 |
| POST | `/api/v1/product/accounts/batch-suspend` | 批量停用 |
| GET / PATCH / DELETE | `/api/v1/product/accounts/:id` | 详情（`?before` 加载更早日期）、编辑与启停、删除 |
| GET | `/api/v1/product/accounts/:id/summary` | 用户引用卡片 |
| GET | `/api/v1/product/accounts/:id/history` | 操作历史 |
| GET / POST | `/api/v1/product/accounts/:id/sk` | SK 状态、下发与重置 |
| POST | `/api/v1/product/accounts/:id/credit-grants` | 发放积分 |
| GET | `/api/v1/product/accounts/:id/credit-grants/:operationId` | 发放回执核实 |
| GET | `/api/v1/product/billing?account_id`（复用） | 钱包 |
| GET | `/api/v1/product/security-audit/risk-reviews/:id`（复用） | 风险来源 |

## 管理员账号

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET / POST | `/api/v1/admin-users` | 列表、创建 |
| GET / PATCH | `/api/v1/admin-users/:id` | 详情、改用户名 |
| GET | `/api/v1/admin-users/:id/sessions` | 会话列表 |
| POST | `/api/v1/admin-users/:id/sessions/revoke-all` | 撤销全部会话 |
| POST | `/api/v1/admin-users/:id/password-setup` | 签发改密凭据 |
| GET | `/api/v1/admin-users/:id/password-setup/:requestId` | 核实签发结果 |
| POST | `/api/v1/admin-users/:id/phone/challenges` | 换绑手机：发码 |
| POST | `/api/v1/admin-users/:id/phone/confirm` | 换绑手机：确认 |
| GET | `/api/v1/admin-users/:id/phone/confirm/:challengeId` | 换绑结果核实 |

## 内测邀请码与邀请规则

| 方法 | 路径 |
| --- | --- |
| GET / POST | `/api/v1/product/registration-invites` |
| GET / PATCH / DELETE | `/api/v1/product/registration-invites/:id` |
| GET / POST | `/api/v1/product/invite-policy/records` |
| POST | `/api/v1/product/invite-policy`（编辑规则） |

## 审核工单

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/product/work-orders?states&conclusions&domain&source&queue&tenant_id&sort` | 列表 |
| GET | `/api/v1/product/work-orders/counts` | 各队列计数 |
| GET | `/api/v1/product/work-orders/:id` | 详情 |
| POST | `/api/v1/product/work-orders/:id/{claim,assign,decide,reconcile,check}` | 领取、转派、审核决定、核实结果、检查项 |
| GET | `/api/v1/admin-users?reviewer_tenant&status=enabled`（复用） | 选择审核人 |

## 人员工作量

| 方法 | 路径 |
| --- | --- |
| GET | `/api/v1/product/work-orders/workload?from&to&source` |
| GET | `/api/v1/product/work-orders/workload/:adminId` |

## 流程配置

| 方法 | 路径 |
| --- | --- |
| GET / POST | `/api/v1/product/workflows` |
| POST | `/api/v1/product/workflows/:id/{draft,publish,disable}` |

## 作品审核、已发布作品、创作者、举报

| 方法 | 路径 |
| --- | --- |
| GET | `/api/v1/product/reviews`、`/api/v1/product/reviews/:id` |
| GET | `/api/v1/product/publications`、`/api/v1/product/publications/:id`、`/api/v1/product/publications/:id/stats` |
| POST | `/api/v1/product/publications/:id/takedown` |
| GET | `/api/v1/product/creators`、`/api/v1/product/creators/:id` |
| GET | `/api/v1/product/reports`、`/api/v1/product/reports/:id` |

## 作品分类与推荐标签

`GET /api/v1/product/taxonomy?kind`、`POST /api/v1/product/taxonomy`、`PATCH /api/v1/product/taxonomy/:id`

## 公告管理

| 方法 | 路径 |
| --- | --- |
| GET / POST | `/api/v1/product/announcements` |
| GET | `/api/v1/product/announcements/summary` |
| GET / PATCH / DELETE | `/api/v1/product/announcements/:id` |
| POST | `/api/v1/product/announcements/:id/{publish,offline,schedule,unschedule}` |

## 客服工单

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/product/tickets`、`/api/v1/product/tickets/:id` | 列表、详情与对话 |
| POST | `/api/v1/product/tickets/:id/messages` | 回复 |
| GET | `/api/v1/product/tickets/:id/receipt?request_id&text_sha256` | 回复结果核实 |
| GET | `/api/v1/product/tickets/:id/assets/:assetId` | 附件 |
| POST | `/api/v1/product/tickets/:id/ensure-review` | 关联审核工单 |
| WS | `/api/v1/product/tickets/events/ws` | 实时事件 |

## 商品、会员与活动

`GET / POST /api/v1/product/catalog`、`PATCH /api/v1/product/catalog/:id`、`GET / POST /api/v1/product/activities`、`PATCH /api/v1/product/activities/:id`

## 参与审核、收益结算、沙箱提现

| 方法 | 路径 |
| --- | --- |
| GET | `/api/v1/product/participations`、`/api/v1/product/participations/:id` |
| POST | `/api/v1/product/participations/:id/decision` |
| GET | `/api/v1/product/earnings`、`/api/v1/product/earnings/:id` |
| POST | `/api/v1/product/earnings/:id/settle` |
| GET | `/api/v1/product/withdrawals`、`/api/v1/product/withdrawals/:id` |
| POST | `/api/v1/product/withdrawals/:id/decision` |

## 兑换码

| 方法 | 路径 |
| --- | --- |
| GET / POST | `/api/v1/product/cdk` |
| GET | `/api/v1/product/cdk/:id/claims` |
| GET | `/api/v1/product/cdk/export`（循环分页导出） |
| POST | `/api/v1/product/cdk/:id/revoke` |

## 系统模型与账单

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET / POST | `/api/v1/product/prices` | 售价与路由 |
| GET | `/api/v1/product/model-usage/summary` | 用量汇总 |
| GET | `/api/v1/product/model-usage` | 调用账单列表 |
| GET | `/api/v1/product/billing/request?usage_id` | 单次调用详情 |
| GET | `/api/v1/product/billing?account_id&…` | 钱包、流水、执行记录 |

## 安全审计

前缀均为 `/api/v1/product/security-audit`。

| 页面 | 方法与路径 |
| --- | --- |
| 审计总览 | GET `/dashboard`、`/dashboard/records`、`/dashboard/records/export`<br>GET `/dashboard/metrics`、`/dashboard/metrics/records`、`/dashboard/metrics/records/export` |
| 告警与质量 | GET `/alerts`、`/alerts/:id`<br>POST `/alerts/:id/{claim,close}`<br>GET `/review-quality`<br>POST `/review-quality/spotchecks`<br>GET / POST `/alert-subscription`<br>GET `/monitor` |
| 用户内容审计 | GET `/records`、`/records/export`、`/records/:id`、`/records/:id/content` |
| 风险复核 | GET `/risk-reviews`、`/risk-reviews/:id`<br>POST `/risk-reviews/:id/{decision,appeal}` |
| 用户安全分析 | GET `/users`、`/users/export`、`/users/:accountId` |
| 接入设置 | GET / PATCH `/settings`<br>POST `/sync`、`/connection-check`<br>GET / PATCH `/guardrail-policies`<br>POST `/guardrail-policies/rollback` |

## 内容溯源

前缀均为 `/api/v1/product/content-provenance`。

| 方法 | 路径 |
| --- | --- |
| GET | `/records`、`/records/:id` |
| GET | `/records/:id/{artifact,original,attachment}` |
| GET / PUT | `/filing-settings` |
| POST | `/inspect` |
| GET | `/verifications`、`/verifications/:id` |

## 提示词

前缀均为 `/api/v1/product/prompts`。

| 方法 | 路径 |
| --- | --- |
| GET / POST | 前缀本身（列表、创建） |
| GET | `/tags` |
| GET | `/:id`、`/:id/versions`、`/:id/versions/:version` |
| POST | `/:id/{copy,save,publish,archive,restore,restore-version}` |
| GET | `/:id/operations/:operationId` |
| POST | `/:id/versions/:version/render` |
| GET | `/records?kind=export\|send`、`/records/:id` |

## 系统配置：服务间通信

共享 admin-ui 通信组件，前缀均为 `/api/v1/service-connections`。

| 方法 | 路径 |
| --- | --- |
| GET / POST | `/clients` |
| GET / POST | `/clients/:id`（更新使用 POST） |
| POST | `/clients/:id/{diagnostics,certificates,certificates/generate,tests,activations,reconcile,resume}` |
| GET | `/clients/requests/lookup`、`/clients/:id/download`、`/certificates/:certId/download` |
| GET | `/capabilities`、`/authorization` |
| POST | `/authorization/{business-to-client,client-to-business}` |

Model 调用方经 Business（前缀 `/api/v1/product/prompts/model-callers`）：GET / POST 前缀本身（列表、新建），GET `/prompts`，POST `/:id`、`/:id/rotate`，GET `/requests/:operationId`。

## 系统配置：数据接入

`GET / PATCH /api/v1/product/data-access/settings`、`GET /api/v1/product/data-access/status`、`GET /api/v1/service-connections/clients`（复用，循环读取全部）

## 系统信息

`GET /api/v1/product/overview`（复用）

## 统计

按「方法 + 路径」去重：

| 后端 | 接口数 |
| --- | --- |
| `/admin/v1/product/*`（含工单事件 WebSocket） | 176 |
| `/api/service-connections/*` | 18 |
| `/api/admin-auth/*` | 11 |
| `/api/admin-users/*` | 11 |
| 合计 | 216 |

## 未计入

- `reviews`、`creators`、`reports` 的 `/:id/decision`、`/:id/resolve`：v1 页面没有对应入口，审核改走工单。
- `product/reviewers`、`product/reviewers/directory`、`work-orders/:id/receipt`：仅 v0 使用。
- `xyuno-business-admin/src/live/shared/operations/controller.ts` 中执行不到的分支：`moreBilling`，以及把 cdk 列表改写为 `product/overview` 的分支。
- 列表的 `filter_*` 查询参数由共享包 `operation-sort` 生成，未逐一展开；不影响按路径去重的计数。
- 审核素材等资源 URL 来自后端响应中的签名外链，不属于接口。
