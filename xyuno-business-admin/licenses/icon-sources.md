# 图标来源

2026-12-01：审计总览按 dashboard overview 语义调用 IconMCP search_icons 后 get_icon 核对 layout-dashboard（interface / interface-layout），复用已有本地 SVG，不改变其他页面图标。

2026-12-01：安全审计导航与空态按语义调用 IconMCP search_icons 后 get_icon，新增 shield-search（security）、message-search（communication）、user-shield（security）本地 SVG，均为 18 px outline、1.5 px 笔画、currentColor。卡片审计与接入设置复用 file-check、settings，本次也经搜索及获取核对。工具未附独立许可证文本，保留来源，不代其声明其他许可证。

2026-11-16，通过 IconMCP（https://iconmcp.com/，MCP 端点 https://iconmcp.com/mcp）调用 search_icons 后调用 get_icon 获得下列本地 SVG。均使用 outline、20 px、currentColor。同一来源保持一致风格。

| 文件 / name | 搜索语义 | set |
| --- | --- | --- |
| dashboard.svg | dashboard | charts |
| users.svg | users | generic |
| file-text.svg | document | files |
| credit-card.svg | credit card | commerce |
| gift.svg | gift | commerce |
| file-chart.svg | chart | files |

保留 IconMCP 来源说明。工具返回 SVG 与元数据，未附独立许可证文本；本文件不代其声明 MIT 等许可证。模板复制代码的 MIT 许可另见 shadcn-admin-MIT.txt。

2026-11-18 业务导航使用 IconMCP 的 18 px outline SVG，笔画 1.5 px，继承 currentColor。通过 search_icons 按菜单语义选取后由 get_icon 导出：

layout-dashboard, bar-chart, file-check, book-open, fountain-pen, flag, user-circle, call-headset, bag, megaphone, clipboard-check, coins, wallet, tag-dollar, receipt, network-node, mail-plus, ticket。

2026-11-19 列表布局使用 IconMCP 的 user、search、refresh、plus 本地 SVG，均为 generic 集合、outline、20 px，搜索后按名称导出。

2026-11-19 流程配置和审核工单使用 IconMCP 的 flow-branch（ai）和 clipboard-list（files）。按语义 search_icons 后通过 get_icon 获取 18 px outline、1.5 px 笔画的本地 SVG。

2026-11-19 数据看板的日期选择器使用 IconMCP 的 calendar（generic，outline），通过 search_icons 和 get_icon 获取并保存在本地。

2026-11-20：工作台铃铛使用 IconMCP 的 bell（generic / status，outline），本地文件 bell.svg。

2026-11-24：头像菜单使用 IconMCP 的 settings、info、log-out（generic，outline），按语义 search_icons 后通过 get_icon 获取 16 px、1.5 px 笔画、currentColor 的本地 SVG。个人信息复用已有 user.svg；菜单内统一显示为 16 px、1.5 px 笔画。

2026-11-29：提示词管理导航使用 IconMCP 的 file-edit（files，提示词方案）、download（generic，导出记录）、send（communication，发送记录）。按菜单语义 search_icons 后通过 get_icon 获取 18 px outline、1.5 px 笔画、currentColor 的 SVG，保存为本地图标，沿用现有导航组件。

2026-11-29：侧边栏分组使用独立图标，按分组语义通过 IconMCP search_icons 后调用 get_icon 获取 18 px outline、1.5 px 笔画、currentColor 的 SVG，保存为 `group-*.svg`。展开标题与折叠菜单复用同一分组图标，不随首个可见子项改变。

| 本地文件 | IconMCP name | set | 分组 |
| --- | --- | --- | --- |
| group-overview.svg | dashboard | charts | 总览 |
| group-users.svg | user-group | communication | 用户管理 |
| group-work-orders.svg | kanban | interface | 工单管理 |
| group-content.svg | library | files | 内容管理 |
| group-support.svg | message-question | communication | 客服与反馈 |
| group-commerce.svg | shopping-bags | commerce | 商品与活动 |
| group-finance.svg | bank | commerce | 财务管理 |
| group-billing.svg | invoice | commerce | 用量与计费 |
| group-system.svg | cog | security | 系统配置 |
| group-prompts.svg | prompt-card-deck | ai | 提示词管理 |

工具本次仍未返回独立许可证文本，保留来源及元数据，不代其声明其他许可证。

2026-11-29：总览在线指标标题使用 IconMCP 的 activity（charts / charts-data）和 trending-up（charts / charts-charts）。按在线采样和峰值趋势语义调用 search_icons，再用 get_icon 获取 18 px outline、1.5 px 笔画、currentColor 的 SVG，保存为 activity.svg 与 trending-up.svg。工具未附独立许可证文本，保留 IconMCP 来源，不代其声明其他许可证。

2026-11-30：作品分类与推荐标签导航经 IconMCP search_icons 后 get_icon 获取 folder-tag（files）与 tag（generic），outline，currentColor，保存为本地 SVG。工具未附额外许可证文本，保留来源 https://iconmcp.com/。
