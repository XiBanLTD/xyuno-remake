# Business Admin v0 账号与作品审核写接入记录

日期：2026-11-27。状态：限定写接入已实现，账号补录／启停和作品审核已在当前本地页面完成关键写入验收；未提交或部署。

后续状态：同日已完成[真实旧 Python 认证与 UI 回归验收](ADMIN_V0_REAL_PYTHON_AUTH_ACCEPTANCE_20261127.md)，真实认证矩阵 49/49、Business Admin 全套测试 298/298 通过。下文保留本轮执行时使用 fixture 及 UI 56/59 的历史结果，不将后续结果回填为当时已通过。

本轮在 remake 管理界面兼容旧 xyuno 的账号补录、启停和作品审核，复用现有 ActionDialog、Field、请求状态与关闭守卫，不重建后台或复制旧业务。旧源码保持不变，v1 管理链路及新 Client 公共 API 不因本轮改动改变。

此前只读结果保留在[只读接入验收记录](ADMIN_V0_READONLY_ACCEPTANCE_20261127.md)。本轮仅放开以下两类写请求，不代表所有旧管理功能已经可写。

## 1 请求白名单

| 操作 | v0 浏览器请求 | 旧 upstream |
| --- | --- | --- |
| 账号一次补录或启停 | `PATCH /business-targets/v0/product/accounts/:id` | `PATCH /admin/v1/product/accounts/:id` |
| 作品审核决定 | `POST /business-targets/v0/product/reviews/:id/decision` | `POST /admin/v1/product/reviews/:id/decision` |

路径 ID 按已有白名单校验；其余写路径和方法仍拒绝。保留 v0 不携带浏览器 Cookie、响应 Set-Cookie 不写回的边界。请求 body、Idempotency-Key 和原错误响应发往所属旧目标，不回落 v1、不双写，也不因冲突更换目标。

## 2 旧业务语义

### 账号补录与启停

“编辑”只对应旧协议允许的 `xiaohongshu_id` 一次补录，使用共享 contracts 校验和 normalize；已有值不能修改，注销账号不能操作。不扩成昵称、头像、手机号或任意账号属性修改。账号启停使用 `status`、`expected_status` 和 `reason`，旧业务通过 `FOR UPDATE` 锁与预期状态检查保护并发。旧接口的 expected_status 虽为可选，本轮前端每次启停均发送，以保留状态比较保护。

旧账号接口没有通用 revision 字段，本轮不虚构 revision。若返回 409，ActionDialog 禁止再次提交，需取消并刷新原目标最新状态后重新开始，不能静默覆盖或原样自动重试。已注销或其他旧规则禁止的状态继续由旧业务拒绝。

### 作品审核

审核决定仍走旧直接决策接口，检查 pending 状态并锁定相关出版物，保持旧批准／驳回及原因语义，提交原 `status`、`reason` 和 `age_rating`（general／adult／unrated）。本轮不将旧审批改造成新案卷或工单，也不向旧请求添加并不存在的通用 revision。

同一操作保留原幂等键；结果未知时在原目标核实，不能直接生成新键再提交。已被其他管理员处理的记录需刷新，不以旧页面缓存判断仍可审批。

## 3 交互与版本隔离

复用 remake 现有 ActionDialog 与 Field，并接入实际待提交数据的 dirty 判断、busy 状态和 unknown 保护。未修改直接关闭；有修改时继续编辑保留输入、放弃才关闭；改回原值不提示。提交或结果未确认时保留关闭与版本切换限制。

退出、路由离开和切换目标接入 RouteLeaveGuard，不能通过离开页面绕过写入保护。成功后读取原目标最新数据；409 显示冲突并要求刷新；错误不显示为成功。新增 `conflictRequiresRefresh` 为可选 spec，仅本轮 v0 动作启用，v1 原行为不变。v0 的旧 Token、待确认请求及幂等记录不发送给 v1。

## 4 本地环境与验证

沿用 `.runtime/business-v0-local` 的同一隔离数据库、Token 与种子环境，旧 Node 与控制面 fixture 已恢复两条限定写白名单。普通管理身份仍使用 bootstrap fixture；受限运营身份沿用旧原生摘要认证。该环境不等于真实旧 Python 控制面或生产数据验收。

| 验证 | 当前结果 |
| --- | --- |
| 代理测试 | 真实 Vite 与 4 个 stub 目标测试共 8/8：6 项新增代理测试、2 项路径测试；覆盖 v1 隔离、Cookie、body、幂等键、409 和不回落 |
| 类型检查 | 已通过 |
| 当前页面服务 | 5175 当前实际源码页面已读取本轮改动，账号补录／启停和审核成功后均在原页面读回结果 |
| 写操作组件及相关回归 | 30 项通过，含新增 legacy-writes 8 项及原 legacy-readonly／product／admin-target／live；新增覆盖原 payload、dirty 改回、unknown 同键核实及关窗／退出阻断、409 刷新新操作（status_conflict／already_decided／idempotency_conflict）、权限与白名单 |
| 原 ui.test.tsx | 59 项中 56 通过、3 失败：恢复默认按钮、作品大小列、调用账单预留列与并行表格变动有关，本轮未修改这些契约；其中既有 ActionDialog unknown／关闭／同键用例通过 |
| 前端构建 | build 通过 |
| 真实旧 API 与 PostgreSQL | 新写测试 38 项全部通过；原只读 15 项重验全部通过，见本地 write-verification.json 与 verification.json |
| 生产 | 未部署、未修改生产数据、未提交 |

真实旧 API 测试覆盖：同键重放不重复 audit/events、同键不同 payload 为 409；账号一次补录、状态 CAS 冲突、停用删除 browser_sessions、admin/dealer 跨租户 404、非法角色与受限账号写 403；受限审核员在所属租户驳回成功；批准令共享作品公开且 revision 只增加一次，驳回保持私有；已处理审核 409，提交不支持的 expected_revision 返回 400 unknown_field。编码、多段 ID 和禁写路径仍拒绝。

API 验证使用独立测试账号、作品和审核记录，执行后保留原本地种子供浏览器操作；随后浏览器写入改变了种子状态，结果如下。fixture 同样拒绝客服详情及带 tenant_id 的看板 GET，因为旧处理会修改已读或审计状态；未修改旧业务来伪装只读。

### 当前页面浏览器验收

在 `http://127.0.0.1:5175` 登录 v0，针对本地隔离数据完成：

| 场景 | 实际结果 |
| --- | --- |
| 账号一次补录 | `acct_local_v0_fixture` 补录 `local_ui_202611` 成功，原页面读回该值，补录按钮消失 |
| 未保存关闭保护 | 修改后按 Esc 显示放弃修改确认；选择“继续编辑”保留输入 |
| 停用与恢复 | 填写停用原因并二次确认后成功；随后启用，账号恢复 active |
| 作品审核 | 在原作品审核页面批准 `review_local_v0_fixture`，年龄分级为全年龄，说明为“本地隔离兼容验收”；列表读回已通过 |

上述写入仅影响隔离本地种子，没有操作生产账号或作品。代理测试已改用独立 `cacheDir`，避免测试 Vite 与正在运行的页面共享预构建缓存；运行页面已恢复，并完成以上验收。该结果不替代完整浅深色、键盘及所有失败分支浏览器矩阵。

实现依据：[写动作适配](../xyuno-business-admin/src/live/legacy-write-actions.tsx)、[原页面接入](../xyuno-business-admin/src/live/legacy-readonly.tsx)、[请求白名单](../xyuno-business-admin/src/live/legacy-routes.ts)、[ActionDialog](../xyuno-business-admin/src/live/components.tsx)、[表单契约](../xyuno-business-admin/src/live/forms.ts)、[退出守卫](../xyuno-business-admin/src/app/shell.tsx)、[写交互测试](../xyuno-business-admin/src/tests/legacy-writes.test.tsx)、[代理测试](../xyuno-business-admin/src/tests/legacy-proxy.test.ts)。

## 5 后续边界

本轮不开放创建／删除账号、任意账号资料编辑、创作者决定、举报处置、商品活动编辑、财务结算、提现、邀请码或兑换码生成。客服详情 GET 的已读副作用也不因本轮放开，仍遵循只读阶段限制。

真实旧控制面的权限生命周期、全量浅深色与键盘矩阵、其他写模块继续分批验收。用户 `/api/v0/*` 兼容入口仍是独立任务，不能将管理 v0 写入完成等同于旧用户前端接通。
