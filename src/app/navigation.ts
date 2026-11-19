export const modules = [
  { id: "overview", title: "工作台", group: "总览", icon: "layout-dashboard" },
  { id: "dashboard", title: "数据看板", group: "总览", icon: "bar-chart" },
  { id: "accounts", title: "账号", group: "用户管理", icon: "user-circle" },
  { id: "registration-invites", title: "内测邀请码", group: "用户管理", icon: "mail-plus" },
  { id: "invite-policy", title: "邀请规则", group: "用户管理", icon: "network-node" },
  { id: "work-orders", title: "审核工单", group: "工单管理", icon: "clipboard-list" },
  { id: "workflows", title: "流程配置", group: "工单管理", icon: "flow-branch" },
  { id: "reviews", title: "作品审核", group: "内容管理", icon: "file-check" },
  { id: "publications", title: "已发布作品", group: "内容管理", icon: "book-open" },
  { id: "creators", title: "创作者", group: "内容管理", icon: "fountain-pen" },
  { id: "tickets", title: "客服工单", group: "客服与反馈", icon: "call-headset" },
  { id: "reports", title: "举报处理", group: "客服与反馈", icon: "flag" },
  { id: "catalog", title: "商品与会员", group: "商品与活动", icon: "bag" },
  { id: "activities", title: "推广活动", group: "商品与活动", icon: "megaphone" },
  { id: "participations", title: "参与审核", group: "商品与活动", icon: "clipboard-check" },
  { id: "cdk", title: "兑换码", group: "商品与活动", icon: "ticket" },
  { id: "earnings", title: "收益结算", group: "财务管理", icon: "coins" },
  { id: "withdrawals", title: "沙箱提现", group: "财务管理", icon: "wallet" },
  { id: "model-usage", title: "模型用量", group: "用量与计费", icon: "bar-chart" },
  { id: "prices", title: "模型计价", group: "用量与计费", icon: "tag-dollar" },
  { id: "billing", title: "账单查询", group: "用量与计费", icon: "receipt" },
];
export const configuration = { id: "business-capabilities", title: "业务能力配置", group: "配置", icon: "file-text" };
export const groups = [...new Set(modules.map((m) => m.group))];
export const getModule = (id: string) => id === configuration.id ? configuration : modules.find((m) => m.id === id);
