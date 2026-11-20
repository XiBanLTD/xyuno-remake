# 业务管理端原计划基线（2026-11-20留档）

> 保留更新前的接口映射和迁移背景。当前执行入口为 [PLAN.md](../PLAN.md)，本文件中旧阶段状态不能覆盖最新代码和验收记录。

# 业务管理端实施计划与旧功能映射

2026-11-17 当前状态：18 个入口已接入真实 business-admin-server，旧字段/流程对照和本地验收已完成，详见 [功能对照与验收](FUNCTIONAL_PARITY.md)。2026-11-16 的假数据原型仅为历史阶段。下文保留规划背景；与实际核验不符的“工单状态修改、活动资格/分成”等条目，以对照清单的修正为准。原项目保持只读，未部署。

## 职责边界

`xyuno-business-admin` 承载作品、用户、社交内容、客服、经营和财务运营。通过 `xyuno-backend/services/business-admin-server` 暴露共享业务实现 `xinyuzhou-api` 的 `/admin/v1/product/*`。

`xyuno-service-admin` 承载服务平台治理，同时承接原业务站内的供应商/模型路由、能力开关、任务与动作台账技术页面。后者依然调用 Node TS 业务后端的 `/admin/v1/providers`、`/admin/v1/models`、`/admin/v1/capabilities`、`/admin/v1/tasks`、`/admin/v1/actions`。页面归属服务管理端不等于接口已转移到原服务平台后端，更不能认为服务管理端只对接一种后端。服务管理端应有按服务边界划分的 API 客户端。

模型计价与账单属于经营能力，保留在业务管理端；模型供应商凭据、模型路由和技术额度属于服务管理端。业务管理端可以提供权限化跳转，不复制技术配置的另一套写入口。

## 页面与接口清单

原主导航证据：`/Users/markqin/xb-project/xyuno/webapp2/src/views/ProductAdmin.vue:128`，17个导航项；审核工作区另外包含已发布作品管理。下表接口统一以 `/admin/v1` 为前缀，方括号表示列表与详情两个路径，不是实际URL。

| 页面/功能 | 现有接口 | 必须保留 |
| --- | --- | --- |
| 工作台概览 | GET `/product/overview` | 待办统计、租户范围 |
| 数据看板 | GET `/product/dashboard?view=overview/realtime/features/works/users/push` | 六视图、24h/7d/30d/90d/custom、租户/类型/审核/标签/作者过滤、实时刷新与过期响应隔离 |
| 推流调节 | POST `/product/dashboard/push-weights` | boost/revoke、倍率、到期时间、原因与特殊权限 |
| 作品审核 | GET `/product/reviews[/:id]`；POST `/product/reviews/:id/decision` | 审核快照、内容/图片预览、年龄分级、驳回原因与二次确认、审核后下一条 |
| 已发布作品 | GET `/product/publications[/:id]`；GET `/product/publications/:id/stats`；POST `/product/publications/:id/takedown` | 当前审核工作区的发布列表、作品统计、下架原因和revision |
| 创作者 | GET `/product/creators[/:id]`；POST `/product/creators/:id/decision` | 原申请审核与状态流 |
| 举报 | GET `/product/reports[/:id]`；POST `/product/reports/:id/resolve` | 处理结论及原联动动作 |
| 客服工单 | GET `/product/tickets[/:id]`；POST `/product/tickets/:id/messages`；GET `/product/tickets/:id/assets/:asset` | 对话、回复后服务端更新状态、授权附件链接，不公开OSS对象 |
| 商品与会员 | GET/POST `/product/catalog`；GET/PATCH `/product/catalog/:id` | 商品类型、价格、配置、受益账号/分成、启用状态 |
| 推广活动 | GET/POST `/product/activities`；GET/PATCH `/product/activities/:id` | 标题/说明、时间、两阶段奖励、启停 |
| 参与审核 | GET `/product/participations[/:id]`；POST `/product/participations/:id/decision` | 活动与收益链 |
| 收益结算 | GET `/product/earnings[/:id]`；POST `/product/earnings/:id/settle` | 精确金额、重复结算幂等 |
| 沙箱提现 | GET `/product/withdrawals[/:id]`；POST `/product/withdrawals/:id/decision` | 保留沙箱语义，不包装成真实打款 |
| 模型计价 | GET/POST/PATCH `/product/prices` | 业务经营价格、当前admin/dealer允许写的旧行为 |
| 账单查询 | GET `/product/billing` | 租户/账号过滤、microcredits精确展示，不用浮点计算账本 |
| 邀请规则 | GET/POST/PATCH `/product/invite-policy` | 租户规则与奖励参数 |
| 内测邀请码 | GET/POST `/product/registration-invites`；PATCH/DELETE `/product/registration-invites/:id` | 批量生成、游标分页、已用/暂停/删除状态、revision；区别CDK |
| 兑换码 | POST `/product/cdk` | 生成参数和结果，不虚构当前不存在的完整CRUD列表 |
| 内测账号 | GET `/product/accounts[/:id]`；GET `/product/accounts/export`；PATCH `/product/accounts/:id`；POST `/product/accounts/batch-suspend` | 搜索、CSV、小红书号补录不改注册来源、批量停用逐项结果、启用后重新登录 |

路径方法按当前实际业务采用；不得根据通用CRUD约定改成错误的方法，例如下架是POST、账号修改是PATCH、批量停用是POST。

## 角色与权限

以下后端证据路径相对于 `xyuno-backend/services/xinyuzhou-api`。迁移前同一文件位于原 `xyuno-remake/services/xinyuzhou-api`。

- `src/business/auth/admin-authorization.ts`：运营角色允许 `superadmin`、`dealer`、`admin`；superadmin不限租户，其余绑定tenant，后端最终裁决。前端菜单隐藏不是授权机制。
- `src/business/product/dashboard.ts` 的推流权重逻辑：`dealer`、`superadmin`，或明确持有 `product.push_weight.write` 才能写；普通admin不默认允许。
- `src/business/auth/admin-authorization.ts` 的 `registration()`：邀请码仅superadmin，或注册APP所属且有效的dealer/admin。
- `src/business/product/operations-admin.ts`：模型计价当前代码允许以上三类角色，错误提示文字仍写“仅超级管理员”。这是已记录的旧差异，本轮不得通过前端自行收紧，也不得以模板权限替代真实规则。
- `src/business/inference/models.ts`：供应商与模型路由配置仅superadmin，建议归服务管理端。
- `src/business/admin/control.ts`：非superadmin只能管理本tenant能力配置；任务与动作列表也按既有范围读取。

## shadcn-admin 应用方式

使用上游模板的布局、侧边栏、面包屑、主题、DataTable、Form、Dialog作为界面基础。业务实体、字段、规则、API与权限根据本计划重建，不把示例用户/任务页当作已实现功能。

建议模块结构：

```text
src/
  app/                 # 初始化、路由、Provider
  components/          # 通用UI与布局
  features/
    dashboard/
    reviews/
    publications/
    creators/
    reports/
    tickets/
    catalog/
    activities/
    earnings/
    withdrawals/
    billing/
    accounts/
    registration-invites/
  lib/
    api/               # 类型化业务管理客户端、错误和幂等
    auth/              # 独立管理员会话与权限
```

每个feature按需要拆 `api`、`queries`、`schemas`、`components`、`pages`。审核工作区、工单对话、精确金额和推流批量动作使用业务组件，不机械复用模板通用用户CRUD。

## 公共行为约束

1. 管理令牌独立于用户SK。旧 `webapp2/src/services/admin-session.ts` 只保存验证成功的token；更换身份必须清空旧数据、屏蔽迟到响应；URL禁止带token。持久化方案若要升级，应另列安全设计，不在界面替换中悄悄更改登录协议。
2. 旧 `webapp2/src/services/product.ts:20` 对结果未知的写操作保留同一Idempotency-Key。网络错、超时、408/409/429不得自动更换请求身份。不要用默认写重试策略造成重复动作。
3. 保留revision、expected_status、409刷新/冲突反馈；修改后才生成新请求身份，显式重试原请求沿用旧身份。
4. 后端多数列表使用cursor，不假造总页数，也不把已分页数据的客户端过滤当全量搜索。过滤条件、详情定位和分页状态需要进入可分享的无秘密URL。
5. 账号/租户切换、过滤改变、列表刷新后清理不再有效的批量选择。不可跨租户残留选中项。
6. 保留审核桌面队列+详情、移动端详情路由、返回列表位置/焦点恢复、处理后自动定位下一条。证据：`webapp2/src/components/admin/AdminReviewWorkspace.vue:210`、`useAdminNavigation.ts`。
7. Dialog遵从仓库约定：比较实际待提交数据判断dirty；遮罩/Esc/关闭/取消共享检查；未修改关闭，有修改先确认；正在上传/提交或结果未知保留关闭限制；保存成功由业务主动关闭。
8. 新增图标优先IconMCP并本地保存；模板既有体系不主动批量替换，最终保持风格一致。

## 分阶段实施与验收

| 阶段 | 任务 | 验收 |
| --- | --- | --- |
| A 壳与请求边界（仅原型壳完成，真实请求/认证待接） | 确定上游模板版本/许可，React TS构建、路由、布局、管理会话、权限和API客户端 | 独立启动/构建；无mock登录冒充真实鉴权；401/403清晰；身份切换不串数据；token不进URL/日志 |
| B 只读工作台 | 概览、六看板、各列表和详情、URL筛选/cursor分页 | 数据逐字段对应旧API；租户范围正确；空/错误/加载状态可见；不能看到其他租户记录 |
| C 审核与客服 | 审核/发布/创作者/举报/工单/附件 | 真实状态流一致；原因与年龄分级保留；不泄露附件；失败与重试不重复动作；移动端返回/焦点正确 |
| D 经营与财务 | 商品、会员、活动、参与、收益、提现、价格、账单、邀请规则、CDK | 精确金额与幂等；支付/提现仍沙箱；revision冲突不覆盖新数据；既有角色权限不擅改 |
| E 账号与邀请码 | 筛选/CSV、详情/补录/停用/启用、邀请码生成与生命周期 | 批量逐项成功/跳过展示；补录不改来源；启用需重登；APP归属与已用邀请码限制正确 |
| F 回归交付 | 全模块迁移清单、真实HTTP与浏览器验收、移动端和键盘操作 | 正常/失败/越权/幂等/版本冲突/结果未知；Dialog所有关闭路径；无敏感信息泄露；每旧功能有映射，不以模板示例页充数 |

## 原文件证据索引

- `webapp2/src/views/ProductAdmin.vue`：原运营主导航与编辑动作。
- `webapp2/src/components/admin/AdminDashboard.vue`：六视图、筛选与推流动作。
- `webapp2/src/components/admin/AdminReviewWorkspace.vue`、`AdminWorkPreview.vue`：审查与发布工作区。
- `webapp2/src/components/admin/AdminBetaAccounts.vue`：账号CSV、补录、批量停用、启用。
- `webapp2/src/components/admin/AdminRegistrationInvites.vue`：邀请码生命周期。
- `webapp2/src/components/admin/useAdminNavigation.ts`：原路由/返回/移动端行为。
- `webapp2/src/services/admin-session.ts`、`product.ts`：会话隔离与写请求幂等。
- `webapp2/src/views/ProviderAdmin.vue`：供应商/模型技术配置，移至服务管理端UI但仍调用Node后端。
- `webapp2/src/views/ControlAdmin.vue`：能力/任务/动作技术页，同上。

上述旧文件路径均相对于 `/Users/markqin/xb-project/xyuno`。
