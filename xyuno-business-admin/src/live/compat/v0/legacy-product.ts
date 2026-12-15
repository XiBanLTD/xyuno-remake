import { object, str, type Row, type Value } from "../../infra/api";

export const legacyModules = [
  { id: "work-categories", title: "作品分类" }, { id: "recommended-tags", title: "推荐标签" },
  { id: "overview", title: "概览" }, { id: "dashboard", title: "数据看板" },
  { id: "workload", title: "人员工作量" }, { id: "messages", title: "消息中心" },
  { id: "work-orders", title: "审核工单" }, { id: "workflows", title: "流程配置" },
  { id: "reviews", title: "作品审核" }, { id: "creators", title: "创作者" },
  { id: "reports", title: "举报" }, { id: "tickets", title: "客服工单" },
  { id: "catalog", title: "商品与会员" }, { id: "activities", title: "推广活动" },
  { id: "participations", title: "参与审核" }, { id: "earnings", title: "收益结算" },
  { id: "withdrawals", title: "沙箱提现" }, { id: "system-models", title: "模型计价" },
  { id: "billing", title: "账单查询" }, { id: "invite-policy", title: "邀请规则" },
  { id: "registration-invites", title: "内测邀请码" }, { id: "cdk", title: "兑换码" },
  { id: "accounts", title: "内测账号" }, { id: "publications", title: "已发布作品" },
] as const;
export function legacyCanAccess(profile: Row, module: string): boolean {
  if (!legacyModules.some(item => item.id === module)) return false;
  if (profile.access === "review_tickets") return module === "reviews" || module === "tickets" || module === "work-orders";
  if (!["superadmin", "dealer", "admin"].includes(str(profile.role))) return false;
  if (["work-categories", "recommended-tags"].includes(module)) return profile.role === "superadmin";
  if (module === "workload") return profile.role === "superadmin" || profile.role === "dealer";
  return module !== "system-models" || profile.role === "superadmin";
}
export const legacyHome = (profile: Row) => profile.access === "review_tickets" ? "reviews" : "overview";
export const legacyDetailModules = new Set(["accounts", "reviews", "publications", "creators", "reports", "tickets", "participations", "earnings", "withdrawals"]);
export const legacyListModules = new Set(["accounts", "reviews", "publications", "creators", "reports", "tickets", "participations", "earnings", "withdrawals", "activities", "catalog", "registration-invites"]);
export const legacyStatusModules = new Set(["accounts", "reviews", "publications", "creators", "reports", "participations", "earnings", "withdrawals"]);
export const legacySearchModules = new Set(["accounts", "reviews", "publications"]);
export const legacyDashboardViews = [["overview", "概览"], ["realtime", "实时"], ["features", "功能"], ["users", "用户"], ["works", "作品"], ["push", "推送"]] as const;

export function legacyResourcePath(module: string, query: Record<string, string>, cursor = "", detail = "", before = ""): string {
  if (!legacyModules.some(item => item.id === module) || module === "cdk") throw new Error("该版本不支持此功能。");
  if (detail && !legacyDetailModules.has(module)) throw new Error("该版本不支持只读详情。");
  if (detail && !/^[A-Za-z0-9_-]+$/.test(detail)) throw new Error("记录标识无效。");
  const params = new URLSearchParams();
  if (legacyListModules.has(module)) {
    params.set("limit", query.limit || "10");
    if (cursor) params.set("cursor", cursor);
  }
  if (legacySearchModules.has(module) && query.q) params.set("q", query.q);
  if (legacyStatusModules.has(module) && query.status) params.set("status", query.status);
  if (module === "accounts" && query.missing === "true") params.set("missing", "true");
  if (module === "accounts" && detail && before) params.set("before", before);
  if (module === "billing") {
    params.set("limit", query.limit || "10");
    if (!query.account_id?.trim()) throw new Error("请填写旧环境账号 ID 后查询账单。");
    params.set("account_id", query.account_id.trim());
    if (query.ledger_cursor) params.set("cursor", query.ledger_cursor);
    if (query.execution_cursor) params.set("execution_cursor", query.execution_cursor);
  }
  if (module === "invite-policy" && query.tenant_id) params.set("tenant_id", query.tenant_id);
  if (module === "dashboard") {
    params.set("view", legacyDashboardViews.some(([id]) => id === query.view) ? query.view : "overview");
    params.set("range", ["24h", "3d", "7d", "15d", "30d", "90d", "custom"].includes(query.range) ? query.range : "24h");
    for (const key of ["tenant_id", "kind", "moderation_status", "tag", "author", "push_q"]) if (query[key]?.trim()) params.set(key, query[key].trim());
    if (query.range === "custom") {
      const from = new Date(query.from), to = new Date(query.to);
      if (!Number.isFinite(+from) || !Number.isFinite(+to) || +to <= +from || +to - +from > 92 * 86400000) throw Error("请选择有效的起止时间，跨度最多92天。");
      params.set("from", from.toISOString()); params.set("to", to.toISOString());
    }
    if (query.push_page && /^\d+$/.test(query.push_page)) params.set("push_page", query.push_page);
  }
  const resource = module === "system-models" ? "prices" : module;
  return `product/${resource}${detail ? "/" + detail : ""}${params.size ? "?" + params : ""}`;
}

export type LegacyAccount = { id: string; name: string; status: string; onlineMinutes: string; xiaohongshuId: string; tenantId: string; createdAt: string; lastActiveAt: string };
export function mapLegacyAccount(row: Row): LegacyAccount {
  const duration = row.online_ms;
  return { id: str(row.id), name: str(object(row.display).name), status: str(row.product_status),
    onlineMinutes: typeof duration === "number" && Number.isFinite(duration) ? String(Math.floor(duration / 60000)) : "",
    xiaohongshuId: str(row.xiaohongshu_id), tenantId: str(row.tenant_id), createdAt: str(row.created_at), lastActiveAt: str(row.last_active_at) };
}
export function legacyPage(data: Row): { items: Row[]; nextCursor: string; total?: number } {
  if (!Array.isArray(data.items)) throw new Error("旧版列表响应缺少 items，未显示为成功空列表。");
  if (data.items.some(item => !item || typeof item !== "object" || Array.isArray(item))) throw new Error("旧版列表记录格式无效。");
  if (data.next_cursor != null && typeof data.next_cursor !== "string" && typeof data.next_cursor !== "number") throw new Error("旧版分页标识格式无效。");
  return { items: data.items as Row[], nextCursor: data.next_cursor == null ? "" : String(data.next_cursor), ...(typeof data.total === "number" ? { total: data.total } : {}) };
}
export const legacyFieldLabels: Record<string, string> = {
  id: "记录 ID", name: "名称", title: "标题", display: "账号显示信息", account_name: "账号昵称", account_id: "账号 ID", tenant_id: "租户", upstream_user_id: "上游用户 ID", product_status: "账号状态", status: "状态", state: "状态", review_status: "审核状态", moderation_status: "审核状态", kind: "类型", reason: "原因", description: "说明", created_at: "创建时间", updated_at: "更新时间", revision: "版本", source_revision: "来源版本", publication_revision: "发布版本", online_ms: "在线时长（毫秒）", last_active_at: "最近活跃", xiaohongshu_id: "小红书号", registration_source: "注册来源", suspension_reason: "停用原因", days: "每日活跃", day: "日期", active_ms: "活跃时长（毫秒）", next_day: "更早记录游标", actions: "操作记录", actor_id: "操作人", action: "操作", details: "操作详情", timezone: "时区", snapshot: "审核快照", content: "内容", text: "文本", summary: "摘要", requested_visibility: "申请可见性", visibility: "可见性", work_id: "作品 ID", publication_id: "发布作品 ID", target_id: "目标 ID", target_type: "目标类型", target_account_id: "目标账号", category: "分类", decision: "审核决定", conclusion: "处理结论", resolved_at: "处理时间", reviewed_at: "审核时间", subject: "主题", is_read: "已读", operator_read_at: "运营阅读时间", amount: "金额（旧单位）", currency: "币种", amount_microcredits: "金额（微积分）", balance: "余额（旧单位）", available: "可用金额（旧单位）", reserved: "预留金额（旧单位）", charged: "计费金额（旧单位）", model: "模型", price: "价格（旧单位）", input_price: "输入价格（旧单位）", output_price: "输出价格（旧单位）", enabled: "已启用", code: "邀请码", used_by: "使用人", used_at: "使用时间", bind_reward: "绑定奖励（旧单位）", conversation_reward: "对话奖励（旧单位）", account: "账号", wallet: "钱包", ledger: "流水", executions: "调用记录", items: "记录", next_cursor: "下一页游标", total: "总数", online: "在线指标", reviews: "作品审核数", creators: "创作者数", reports: "举报数", tickets: "客服工单数", withdrawals: "沙箱提现数", participations: "参与审核数", earnings: "收益结算数", range: "时间范围", refreshed_at: "刷新时间", series: "趋势", metrics: "指标", features: "功能", trends: "趋势", heatmap: "热力分布", dau: "日活跃", wau: "周活跃", mau: "月活跃", works: "作品", task_status: "任务状态", latency: "延迟", errors: "错误", push_page: "推送页码", push_page_size: "推送每页条数", push_total: "推送总数", push_has_more: "推送还有更多", audits: "调整记录", can_write: "旧服务写权限（本页禁用）", capabilities: "旧服务能力", request_id: "请求 ID", usage: "用量", cost_microcredits: "成本（微积分）", input_characters: "输入字符数", output_characters: "输出字符数", reason_code: "原因码", type: "类型", sku: "商品编号", price_cents: "价格（分）", rewards: "奖励", starts_at: "开始时间", ends_at: "结束时间", materials: "参与材料", application: "申请材料", bio: "简介", links: "链接文本", message: "说明", count: "数量", value: "数值", label: "名称", date: "日期", heat: "热度", likes: "点赞数", collections: "收藏数", conversation_turns: "对话轮次", calls: "调用数", successes: "成功数", failures: "失败数", success_rate: "成功率", failure_reasons: "失败原因", logged_in_count: "登录在线数", guest_count: "访客数", active_sessions: "活跃会话", running_tasks: "运行任务", voice_playing: "语音播放", captured_at: "采样时间", users: "用户", overview: "概览", retention: "留存", new_users: "新用户", active_users: "活跃用户", feature: "功能", source: "来源", purpose: "用途", note: "备注",
};
const secretField = /token|password|secret|digest|credential|authorization|cookie|signed|asset|url|avatar/i;
/** Display only documented business fields; never dump raw DTOs or credentials. */
export function legacyVisibleFields(row: Row): [string, Value | undefined][] {
  return Object.entries(row).filter(([key]) => key in legacyFieldLabels && !["next_day", "next_cursor"].includes(key) && !secretField.test(key));
}
export const legacyStatusLabels: Record<string, string> = { active: "已启用", suspended: "已停用", deactivated: "已注销", pending: "待审核", approved: "已通过", rejected: "已驳回", published: "已发布", withdrawn: "已下架", open: "待回复", answered: "已回复", closed: "已关闭", resolved: "已解决", settled: "已结算", paused: "已暂停", deleted: "已删除", used: "已使用", enabled: "已启用", disabled: "已停用" };
Object.assign(legacyFieldLabels, {
  statement: "申请说明", reviewed_by: "审核人", resolution: "处理结论", share_bps: "分成（万分比）", beneficiary_id: "受益账号", config: "配置", primary_reward: "一级奖励（旧单位）", secondary_reward: "二级奖励（旧单位）", activity_id: "活动 ID", evidence: "参与材料", review_reason: "审核说明", order_id: "订单 ID", available_at: "可结算时间", settled_at: "结算时间", mode: "模式", kpis: "核心指标", freshness: "数据时效", online_peak: "在线峰值", average_online_minutes: "平均在线分钟", d1_retention: "次日留存率", active_works: "活跃作品", api_success_rate: "接口成功率", online_series: "在线趋势", duration_buckets: "时长分布", feature_top: "功能排行", works_top: "作品排行", funnel: "转化漏斗", alerts: "异常提示", stickiness: "用户黏性", sources: "注册来源", cohorts: "注册分组留存", segments: "活跃分组", wau_latest: "最近周活跃", mau_latest: "最近月活跃", cohort: "注册日期", registered: "注册数", retained: "留存数", segment: "用户分组", d1: "次日人数", d3: "三日人数", d7: "七日人数", d14: "十四日人数", d30: "三十日人数", d1_rate: "次日留存率", d3_rate: "三日留存率", d7_rate: "七日留存率", d14_rate: "十四日留存率", d30_rate: "三十日留存率", error_code: "错误码", hour: "小时", week: "周", month: "月", p50_ms: "中位延迟（毫秒）", p95_ms: "95分位延迟（毫秒）", multiplier: "推送权重", multiplier_bps: "推送权重（万分比）",
});
/** Adapt into the existing read-only DataView without reusing v1 amount units. */
export function legacyDisplayData(value: Value | undefined, field = ""): Value {
  if (value == null) return "未提供";
  if (field === "product_status") return ({ active: "内测中", suspended: "已停用", deactivated: "已注销" }[str(value)] || str(value));
  if (Array.isArray(value)) return value.map(item => legacyDisplayData(item));
  if (typeof value === "object") {
    const fields = legacyVisibleFields(value);
    return fields.length ? Object.fromEntries(fields.map(([key, item]) => [legacyFieldLabels[key], legacyDisplayData(item, key)])) : "暂无可展示字段";
  }
  if (["status", "state", "product_status", "review_status", "moderation_status"].includes(field)) return legacyStatusLabels[str(value)] || value;
  return value;
}
Object.assign(legacyFieldLabels, { default_mode: "默认计价模式", units_per_point: "每积分微单位", rate_units: "计价基数", unit_price: "单次价格（微积分）", max_charge: "计费上限（微积分）", input_price: "输入价格（微积分／计价基数）", output_price: "输出价格（微积分／计价基数）", balance_microcredits: "余额（微积分）", reserved_microcredits: "预留余额（微积分）" });

Object.assign(legacyFieldLabels, { subtitle: "副标题", introduction: "介绍", tags: "标签", categories: "分类", identity: "身份", personality: "性格", scenario: "情境", before: "前置内容", after: "后置内容", prompt: "角色提示", plotRules: "剧情规则", replyStyle: "回复风格", authorNote: "作者说明", opening: "开场白", cast: "角色阵容", primary_claimed: "已领取一级奖励", secondary_claimed: "已领取二级奖励", decided_at: "决定时间", updated_by: "修改人", source_work_id: "来源作品 ID", author_name: "作者", age_rating: "内容分级", share_bps: "分成（万分比）" });

// v0's original dashboard endpoint returns fixed pages of 20 and ignores push_limit.
// Keep logical pages distinct while mapping two visible pages to one source page.
export function legacyPushSourcePage(page: number) {
  return Math.floor((page - 1) / 2) + 1;
}
export function legacyPushPage(data: Row, page: number): Row {
  if (data.push_page_size !== 20 || data.push_page !== legacyPushSourcePage(page) || !Array.isArray(data.works))
    throw new Error("旧环境推送分页格式不正确。");
  const start = ((page - 1) % 2) * 10;
  return { ...data, works: data.works.slice(start, start + 10), push_page: page, push_page_size: 10,
    push_has_more: data.works.length > start + 10 || data.push_has_more === true };
}
