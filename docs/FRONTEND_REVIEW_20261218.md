# 业务管理端前端复查（2026-12-18）

只读复查。2026-12-18 已处理：#1（懒加载，首屏脚本约 730 kB）、#2（表单日期时间改用共享选择器）、#3（失败测试与超时修正，全量两次全绿）、#8（原型删除）；另修正开发代理未放行管理员会话与密码设置接口。其余待处理。范围以 `xyuno-business-admin` 为主，构建体积顺带核对了 `xyuno-service-admin`。数据来自构建输出与源码检索，未做浏览器性能测量。

## P1 · 建议优先处理

| # | 问题 | 现状（依据） | 建议 | 风险 |
| --- | --- | --- | --- | --- |
| 1 | 全部页面打成一个包 | 生产构建只有一个 JS：2,553 kB（gzip 770 kB），CSS 212 kB；没有任何 `lazy` 路由。服务端 1,198 kB（gzip 370 kB） | `router.tsx` 的 `ModulePage` 按模块懒加载；recharts、react-day-picker、cmdk 单独分块。预计首屏 JS 降到原来的一半以下 | 低：不改业务；需检查加载中状态与登录后深链 |
| 2 | 表单里的日期时间仍是浏览器原生控件 | `ActionDialog` 把 `datetime-local` 字段直接渲染成原生 `<input>`：公告截止时间与定时发布、兑换码到期、活动起止时间都受影响；与已统一的 `DatePicker` 外观、中文和键盘交互不一致，也不符合「不露出未适配的原生控件」 | `ActionDialog` 遇到 `datetime-local` 改用共享 `DatePicker withTime`，值格式保持不变 | 低：需回归这些表单的初始值、改回原值不提示、提交值 |
| 3 | 测试结果不可信 | `overview-comparison` 中「失败原因表」一项长期失败（找不到 `tbody` 行，组件与断言不再一致）；全量运行时 `model-guardrail-login-route`、`ticket-conversation`、`ui` 常因 5 秒超时失败，单独运行通过 | 先确认 `FailureReasons` 现行结构并修正断言或组件；对超时用例查出慢在哪（多为整页渲染与真实计时器），必要时拆分或调整并发 | 低 |

## P2 · 一致性与可维护性

| # | 问题 | 现状 | 建议 |
| --- | --- | --- | --- |
| 4 | 北京时间日期工具重复 | 至少 6 份实现：`workload/model.ts` 的 `addDays`、`security-audit-date.ts` 的 `beijingDay`/`shiftDay`、`dashboard.tsx` 与 `kpi-daily-bars.tsx` 各一个 `shanghaiDay`、`statistics-summary.tsx` 的 `dateRange`，以及共享包新的 `shiftDate`/`presetRange` | 统一到共享包一个模块，旧调用逐个替换；对跨零点、跨月补测试 |
| 5 | 同一组文案在多处各写一份 | 告警类别在 `security-audit/operations.tsx`（`alertType`）与 `alert-subscription.tsx`（`alertKindNames`）重复；账号状态、注册来源在 `user-reference.tsx` 与账号页各有一份 | 各领域导出一份映射，其他位置引用 |
| 6 | 部分列表没用共享表格 | 6 个文件手写 `<Table>`：数据接入、异常告警列表、风险指标矩阵、监控、看板局部、防护策略。其中**异常告警**是分页列表，列宽、列设置、固定操作列与行高密度都不生效 | 告警列表改用 `DataTable`；小型固定矩阵按规范保持原样 |
| 7 | 超长行集中 | 406 行超过 300 字符，集中在 `security-audit.tsx`（34）、`security-audit-users.tsx`（28）、`prompts/page.tsx`（28）、`security-audit-dashboard.tsx`（19）、`prompts/content-editor.tsx`（19） | 改到这些文件时顺带拆成小组件，不单独做大规模格式化 |
| 8 | 早期原型代码仍在源码树 | `src/features/`、`src/mock/` 只被 `legacy-prototype.test.tsx` 和 `form-fields.tsx` 的一个类型引用，不进入页面路由 | 确认无用后删除，并把 `Field` 类型移到 `live/shared/forms/model.ts` |
| 9 | 三套读取 hook 并存 | `useResourceRead`（26 处）、`useListRead`（7 处）、工单域 `useResource`（7 处，只是前者的别名） | 新代码统一用 `useResourceRead`；别名保留但不再扩散 |

## P3 · 可选

| # | 问题 | 建议 |
| --- | --- | --- |
| 10 | 大文件 | `security-audit-risk-reviews.tsx` 543 行、`security-audit.tsx` 504 行、`operations-board.tsx` 459 行；随功能修改时按视图拆分 |
| 11 | 测试里的路由替身多套并存 | 已有共享 `tests/router-search-store.tsx`，旧测试各自写的 `useSearch`/`useNavigate` 替身可在改到时迁移 |

## 不在本次范围

- 看板口径问题（粘性用末日 DAU、次日留存用 UTC 日）见 `DATA_DASHBOARD_GAP_20261218.md`，属后端统计。
- 视觉细节需要在 5175 登录后逐页看，本次未做。

## 建议顺序

1 → 2 → 3（各一个提交，可直接做），然后 6、4、5；7–11 随相关页面修改时处理。8 需确认后再删。
