# 页面与原版来源对照

参考：satnaing/shadcn-admin，提交 e16c87f213a5ba5e45964e9b67c792105ec74d26。
本轮按源码核对全部 18 个入口；未做浏览器截图级比对。

| 业务页面 | 原版依据 | 本轮核对 |
| --- | --- | --- |
| 工作台 | features/dashboard/index.tsx、components/overview.tsx | Card 统计、Tabs、柱状图与内容区间距 |
| 数据看板 | features/dashboard/index.tsx、ui/select、ui/table | 六视图保持原版组件；推流表单统一 |
| 作品审核 | features/chats/index.tsx、ui/card | 队列列表、头像、选中状态；移除装饰封面，详情使用 Card |
| 已发布作品 | features/users/components/users-table.tsx | DataTable、列头、筛选、菜单、分页 |
| 创作者 | 同上 | DataTable 与申请审核 Dialog |
| 举报处理 | 同上 | DataTable 与处理表单 |
| 内测账号 | features/users/index.tsx、users-table.tsx | 表格行高与原版一致、导出、批量停用 |
| 客服工单 | features/chats/index.tsx | 会话列表、对话区、气泡、回复框、窄屏返回；保留状态与附件 |
| 商品与会员 | features/apps/index.tsx | 原版卡片网格、筛选、编辑入口 |
| 推广活动 | features/apps/index.tsx | 原版卡片网格、日期与状态展示 |
| 参与审核 | features/users/components/users-table.tsx | 列表、审核 Dialog |
| 收益结算 | 同上 | 列表、结算确认 |
| 沙箱提现 | 同上 | 列表、沙箱审核确认 |
| 模型计价 | 同上 | 列表、原版六列表单排布 |
| 账单查询 | 同上 | 列表、筛选、详情 |
| 邀请规则 | 同上 | 列表、原版表单 |
| 内测邀请码 | 同上 | 列表、生成/暂停/恢复/删除表单 |
| 兑换码 | ui/card、users-action-dialog.tsx | 结果卡片、生成表单、DialogFooter |

## 公共核对

- `components/ui/` 21 个底层组件、Header/Main 两个布局组件、index.css/theme.css 两个样式文件，共 25 个文件与原版逐字节相同；结果见 upstream-parity.json。
- DataTable 原版组件仅中文化文案与业务列名，不另写表格 CSS。
- 删除 business.css，剩余两份 CSS 均为上游原版。字体使用上游 Inter 配置。
- 编辑/审核/推流/批量操作统一使用原版 Input、Textarea、Select；字段排布来自 UsersActionDialog，按钮位于同一 DialogFooter。
- 保留项目要求的 dirty 关闭检查，此业务保护优先于模板默认关闭行为。
- 所有品牌展示与新建记录租户改为芯宇宙；读取旧浏览器记录时只迁移对应租户名称，保留已有状态和补录信息。
- 搜索框尺寸和快捷键排布按原版 Search；页面搜索改为路由导航，避免整页刷新。
- 无演示说明条、空间卡片、功能标签、装饰性欢迎图或原型页脚。

## 验证边界

当前没有浏览器控制工具，以上为源码逐页核对、组件测试及构建验证，不冒充视觉截图验收。
