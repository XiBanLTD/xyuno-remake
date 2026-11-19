# Business Admin 旧功能对照与验收

核验日期：2026-11-17。范围是旧 xyuno 的业务运营管理功能，以及这次前端到真实 business-admin-server 的接入；不包含 service-admin 技术管理、C++ 或 Python 资源适配器迁移。

结论：原型的 18 个业务入口已完成真实接入；本轮发现的字段/流程差异已逐项处理。真实 PostgreSQL + 拆分管理服务的联调通过，关键浏览器流程通过。此结论不是生产环境、真实邮件、OSS、网关或全量浏览器分支验收声明。

## 对照基准

旧根目录 `/Users/markqin/xb-project/xyuno/webapp2/src/`：

- `views/ProductAdmin.vue`：17 个导航入口及通用运营动作。
- `components/admin/AdminDashboard.vue`：六视图、筛选、图表与推流权限。
- `components/admin/AdminReviewWorkspace.vue`、`AdminWorkPreview.vue`：审核、已发布作品、详情快照和卡面。
- `components/admin/AdminBetaAccounts.vue`：账号、在线时长、CSV、停用/启用。
- `components/admin/AdminRegistrationInvites.vue`：注册邀请码生命周期。
- `services/admin-session.ts`：独立管理令牌持久化。

新入口 `src/app/navigation.ts`、路由 `src/app/router.tsx`；实际页面 `src/live/`。新 API 经 `xyuno-backend/services/business-admin-server` 暴露，共享 `services/xinyuzhou-api/src/business/product/` 业务实现，所有下表 API 都以 `/admin/v1/product/` 为前缀。没有修改旧业务后端的状态流或授权规则。

## 18 项功能闭环

| 入口 | 保留的字段与流程 / 修复的原型遗漏 | 真实接口与验收 |
| --- | --- | --- |
| 工作台 | 服务器待办计数与概览，不再使用种子趋势 | GET `overview`；真实读取通过 |
| 数据看板 | overview/realtime/features/works/users/push；时间范围、自定义日期、租户/类型/审核状态/标签/作者；实时 10 秒刷新、旧请求隔离；推流服务端分页、can_write、倍率 bps/有效期秒/原因、加精与撤销；服务端统计、趋势、漏斗、留存和热力图 | GET `dashboard` 六视图；POST `dashboard/push-weights` 加精/撤销通过 |
| 作品审核 | 搜索、状态、游标、送审快照；封面/授权图、共享角色卡模板隔离渲染、角色/章节/描述词、完整元数据；年龄分级、快捷原因、驳回必填与二次确认；审核后下一条、J/K/A/R、只读关闭恢复焦点 | GET `reviews[/:id]`；POST `reviews/:id/decision`；真实审核通过，浏览器驳回并进入下一条通过 |
| 已发布作品 | 独立入口、搜索/状态、快照与统计；下架原因、二次确认、publication_revision；可配置用户端作品链接 | GET `publications[/:id]`、`:id/stats`；POST `:id/takedown`；读取/统计/下架通过 |
| 创作者 | 申请账号/说明/状态/处理记录；通过/驳回及原因 | GET `creators[/:id]`、POST `:id/decision`；真实申请/通过通过，驳回表单原因校验覆盖 |
| 举报处理 | 原 target_type/id、reason、resolution；none/hide/suspend 联动动作由后端裁决，不在浏览器改关联记录 | GET `reports[/:id]`、POST `:id/resolve`；none 处理通过；hide/suspend 请求字段对照，未逐分支实网验收 |
| 内测账号 | 查询、状态/缺失小红书号、游标、详细身份与来源、在线总时长/按天/继续加载；CSV；仅补录未填写的小红书号；单个/批量停用、逐项结果；启用保留 expected_status 并提示重新登录 | GET `accounts[/:id]`、`accounts/export`；PATCH `:id`、POST `batch-suspend`；查询/详情/导出/补录/批停/启用/跨租户 404 通过 |
| 客服工单 | 未读标识、读取详情保留当前队列、author_role/消息/附件、授权附件 URL、回复 text；回复状态由后端自动更新 | GET `tickets[/:id]`、`:id/assets/:asset`；POST `:id/messages`；读取/回复 answered 通过；真实 OSS 下载待环境验收 |
| 商品与会员 | 名称、不可改 kind、积分价格；credits 数量、membership 天数/权益名、decoration 位置/值/权益名；非积分包受益人和 share_bps；编辑及直接上/下架 | GET/POST `catalog`、GET/PATCH `catalog/:id`；三种商品创建、编辑、上下架以及用户购买收益链通过 |
| 推广活动 | 标题/说明、primary_reward/secondary_reward、开始/结束、enabled；保留原时间精度；直接上下架；开始后奖励不可改的后端错误 | GET/POST `activities`、GET/PATCH `:id`；创建/上下架/已有参与时改奖励冲突通过 |
| 参与审核 | 活动、账号、evidence、review_status、原因；通过/驳回 | GET `participations[/:id]`、POST `:id/decision`；真实参与与通过通过 |
| 收益结算 | 受益人/来源订单/金额、available_at、状态；只有 pending 提供结算；服务端检查退款观察期、订单状态及幂等 | GET `earnings[/:id]`、POST `:id/settle`，空请求体；真实购买产生收益并结算通过；仅测试夹具缩短 available_at |
| 沙箱提现 | 账号/金额/状态、通过/驳回原因；显式保留沙箱，不增加真实打款承诺 | GET `withdrawals[/:id]`、POST `:id/decision`；申请到 completed 通过 |
| 模型计价 | model、mode、unit_price、每千输入/输出单位价格、max_charge、enabled、revision；按字符/token/每次成功和后端已有 free 模式 | GET/POST `prices`；创建/更新通过、旧 revision 返回冲突通过 |
| 账单查询 | account_id；wallet available/held/reserved、流水、推理执行；charged/reserved、字符/token 用量、request_id/operation_id/reason；流水与执行各自游标 | GET `billing`；真实购买/扣费后的读取通过；金额转换/边界单测通过 |
| 邀请规则 | 按实际规则分页，右侧抽屉创建、编辑奖励及启停；租户账号只可创建或编辑本租户，继承的全局行只读。点击规则查看关联邀请码 | GET/POST `invite-policy/records` 分页、创建；POST `invite-policy` 编辑；GET `registration-invites?policy_tenant_id=…` 按规则分页 |
| 内测邀请码 | 1–100 批量生成、服务端游标、复制/下载本次结果、used_by；暂停/恢复/删除 revision，保留后端已用码保护 | GET/POST `registration-invites`、PATCH/DELETE `:id`；生成/暂停/恢复/删除通过 |
| 兑换码 | amount、max_uses=1；真实 code 结果、复制/下载；没有虚构历史 CRUD | POST `cdk`；实际兑换通过；保存后丢响应重试使用同一幂等键且成功兑换通过 |

所有详情保留完整返回字段的展开查看，不把列表简列误作后端字段删减。列表使用各接口真实游标，未套用原型本地分页或把未加载数据伪装成完整搜索结果。

## 横向遗漏及处理

- 真实认证：与旧版相同的管理员 Bearer 和独立存储键，验证概览成功后才持久化；没有默认账号、fake 登录或用户 SK 混用。
- 租户与权限：服务器最终裁决；跨租户隔离失败不会回落演示数据；推流按后端 can_write 展示可写入口。
- 写入身份：同一请求未确认时保留 Idempotency-Key；网络超时/5xx 锁定关闭和修改，可重试原请求；409 显示刷新版本提示，429 保留 Retry-After。不是把所有失败一律当作未保存。
- 金额：积分六位小数、分成两位百分数转换采用 BigInt；禁止不安全整数和超精度输入。价格、钱包、实际扣费、流水均精确展示。
- Dialog：遮罩、Esc、关闭、取消共用实际待提交数据比较；未改直接关、改回原值不提示；修改时“有未保存的修改，关闭后将放弃这些修改。”，继续编辑/放弃修改；提交和结果未知保护。页面导航和退出也经过导航保护。
- 过期响应：列表、详情、统计、筛选、账单继续加载、CSV 使用请求世代检查，避免旧请求覆盖新选择。
- 预览：复用 contracts 的 role-presentation，sandbox iframe 不给 same-origin；授权图片到期刷新；工单附件通过管理 API 获取，不暴露 OSS 对象权限。
- 原型误差修正：不保留不存在的手工改工单状态、活动资格/分成/每日限额、演示 CDK、fake 权益列表等；无对应旧功能不能算作“遗漏”。

## 验收结果与复现

1. `npm test`：2 文件、25 项通过。包含原有通用 UI 回归，以及真实路由 API 请求/游标、金额边界、表单字段、原时间精度、上下架、驳回必填、请求丢失/429 幂等、结果未知关闭/修改保护、等价金额不算修改。
2. `npm run build`：TypeScript + Vite 构建通过。当前主包约 1.37 MB（gzip 413 KB），有包体积提示；未做部署性能验收。
3. `scripts/live-api.integration.ts`：1 个跨 18 模块的真实 HTTP 场景通过。实际拆分 business-admin 角色 + 临时 PostgreSQL，复用浏览器的 formSpec/adminRequest；管理上游/邮件/OSS 受控。通过场景见上表，不等于每个模块每条失败分支均已浏览器自动化。
4. 根目录 `scripts/start-business.integration.mjs`：1 项通过。临时库迁移、四进程、两个 readyz、前端、管理代理、重复端口拒绝、SIGTERM 后端口关闭。
5. Chrome 真实页面：使用隔离数据和真实管理 HTTP；审核快照/卡面、编辑后取消确认、继续编辑保留、驳回二次确认、保存后下一条、只读关闭/焦点、实时看板；390×844 下 document/client 宽度均为 390，无页面水平溢出。截图：[审核](acceptance-20261117/review.jpg)、[看板缩略截图](acceptance-20261117/dashboard-thumbnail.jpg)。截图时的隔离服务已停止。

复现命令见 [README](../README.md) 与 [启动说明](../../docs/BUSINESS_STARTUP.md)。浏览器夹具 `scripts/preview-fixture.ts` 仅供测试；不会被日常脚本启动。

## 环境验收边界

本轮没有连接生产库或部署。实际开发环境应填写独立库、开发密钥、可用管理控制面/网关；邀请码需要现有注册 APP/邮箱配置，私有图片/附件需要开发 OSS。真实邮件投递、OSS 资源、网关推理、用户前端跳转与生产数据迁移在对应环境另行验收，不用受控测试替代这些结论。未发现本次对照范围内仍未接入的业务页面；此表记录的是代码对齐与已执行证据，而非宣称无任何潜在缺陷。
