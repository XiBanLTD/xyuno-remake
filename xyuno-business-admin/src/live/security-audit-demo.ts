import { str, type Row } from "./infra/api";
const dimensions = ["contentModeration", "sensitiveData", "promptAttack", "maliciousUrl", "modelHallucination"];
const names = ["内容合规", "敏感内容", "提示词攻击", "恶意 URL", "模型幻觉"];
const labels = ["不当内容", "敏感信息", "提示词注入", "恶意链接", "事实偏差"];
type DemoRecord = Row & { id: string; request_time: string; account_id: string | null; tenant_id: string | null; service_code: string; risk_level: string; checks: Record<string, boolean> };
const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const start = Date.parse(today + "T00:00:00+08:00") - 29 * 86400000;
export const auditDemoRecords: DemoRecord[] = [];
for (let day = 0; day < 30; day++) for (let user = 0; user < 10; user++) {
  if ((day + user) % (user < 2 ? 1 : user < 7 ? 2 : 7)) continue;
  const volume = (user < 2 ? 5 : 2) + (day * 7 + user) % 4 + ([9, 21].includes(day) ? 4 : 0);
  for (let n = 0; n < volume; n++) {
    const seed = day * 173 + user * 31 + n * 7;
    const risk = seed % 11 === 0;
    const linked = seed % 17 !== 0;
    const stage = seed % 100 < 58 ? "input" : seed % 100 < 97 ? "output" : "unknown";
    const checks = { [dimensions[seed % 5]]: risk, [dimensions[(seed + 2) % 5]]: false };
    const id = "demo-audit-" + String(auditDemoRecords.length + 1).padStart(5, "0");
    auditDemoRecords.push({ object_type: "conversation", id, request_time: new Date(start + day * 86400000 + (9 + seed % 12) * 3600000 + n * 60000).toISOString(), account_id: linked ? "演示用户" + String(user + 1).padStart(2, "0") : null, tenant_id: linked ? "演示空间" : null, service_code: stage === "input" ? "query_security_check_pro" : stage === "output" ? "response_security_check_pro" : "demo_unknown", risk_level: risk ? seed % 2 ? "medium" : "high" : "none", checks, labels: risk ? labels[seed % 5] : null, card_id: linked ? ["演示卡片·星际旅店", "演示卡片·山间电台"][user % 2] : null, conversation_id: linked ? `演示会话-${user + 1}-${day + 1}` : null, detection_request_id: id, bailian_request_id: id, data_id: id, suggestion: risk ? "review" : "pass", content: `演示内容：${stage === "input" ? "用户输入" : "模型输出"}示例 ${day + 1}-${n + 1}`, scan_result: JSON.stringify({ Detail: Object.entries(checks).map(([Type, hit]) => ({ Type, Level: hit ? "high" : "none" })) }), raw: { source: "演示数据" }, link_evidence: linked ? { source: "虚构关联" } : null });
  }
}
for (let user = 0; user < 10; user++) {
  const account = "演示用户" + String(user + 1).padStart(2, "0");
  const source = auditDemoRecords.find(r => r.account_id === account)!;
  const risk = user % 4 === 0;
  auditDemoRecords.push({ ...source, id: `demo-card-${user + 1}`, detection_request_id: `demo-card-${user + 1}`, data_id: `demo-card-${user + 1}`, bailian_request_id: `demo-card-${user + 1}`, object_type: "card", request_time: new Date(start + (25 + user % 5) * 86400000 + 12 * 3600000).toISOString(), service_code: "demo_card_scan", card_id: ["演示卡片·星际旅店", "演示卡片·山间电台", "演示卡片·深海来信"][user % 3], conversation_id: null, risk_level: risk ? "medium" : "none", checks: { contentModeration: risk, sensitiveData: false }, labels: risk ? "不当内容" : null, scan_result: JSON.stringify({ Detail: [{ Type: "contentModeration", Level: risk ? "medium" : "none" }, { Type: "sensitiveData", Level: "none" }] }), content: `虚构卡片内容 · ${account}` });
}
const stageOf = (r: DemoRecord) => r.object_type === "card" ? "card" : r.service_code.startsWith("query_") ? "input" : r.service_code.startsWith("response_") ? "output" : "unknown";
const risky = (r: DemoRecord, dimension = "all") => dimension === "all" ? r.risk_level !== "none" : r.checks[dimension] === true;
const byRisk = (records: DemoRecord[]) => [...new Set(records.map(r => r.risk_level))].map(name => ({ name, count: records.filter(r => r.risk_level === name).length }));
const linked = (records: DemoRecord[]) => records.filter(r => r.account_id);
const top = (records: DemoRecord[], dimension = "all") => {
  const counts = new Map<string, number>();
  records.filter(r => risky(r, dimension)).forEach(r => { const label = dimension === "all" ? str(r.labels) : labels[dimensions.indexOf(dimension)]; if (label) counts.set(label, (counts.get(label) ?? 0) + 1); });
  return [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).slice(0, 5);
};
const trend = (records: DemoRecord[], dimension = "all") => Array.from({ length: 30 }, (_, day) => {
  const date = new Date(start + day * 86400000 + 8 * 3600000).toISOString().slice(0, 10);
  const items = records.filter(r => new Date(Date.parse(r.request_time) + 8 * 3600000).toISOString().slice(0, 10) === date);
  return { date, total: items.length, risk_count: items.filter(r => risky(r, dimension)).length, active_users: new Set(items.map(r => r.account_id).filter(Boolean)).size, observed: true, complete: true };
});
const stages = (records: DemoRecord[], dimension = "all") => ["card", "input", "output", "unknown"].map(id => ({ id, name: id, total: records.filter(r => stageOf(r) === id).length, risk_count: records.filter(r => stageOf(r) === id && risky(r, dimension)).length }));
function participant(records: DemoRecord[], account: string): Row {
  const items = records.filter(r => r.account_id === account);
  return { account_id: account, tenant_id: "演示空间", record_count: items.length, risk_count: items.filter(r => risky(r)).length, risk_rate: items.length ? items.filter(r => risky(r)).length / items.length : null, active_days: new Set(items.map(r => r.request_time.slice(0, 10))).size, last_detected_at: items.map(r => r.request_time).sort().at(-1), input_count: items.filter(r => stageOf(r) === "input").length, output_count: items.filter(r => stageOf(r) === "output").length, unknown_count: items.filter(r => stageOf(r) === "unknown").length, top_labels: top(items) };
}
function paginate(items: Row[], query: URLSearchParams): Row {
  const page = Number(query.get("page") || 1), size = Number(query.get("page_size") || 20);
  return { items: items.slice((page - 1) * size, page * size), total: items.length, page, page_size: size };
}
export function auditDemoRead(path: string): Row {
  const url = new URL(path, "https://audit-demo.invalid");
  const query = url.searchParams, route = url.pathname;
  const records = auditDemoRecords;
  if (route === "/dashboard") {
    const dimension = query.get("dimension") || "all", scenario = query.get("scenario") || "all";
    const dimensionItems = records.filter(r => dimension === "all" || dimension in r.checks);
    const items = dimensionItems.filter(r => scenario === "all" || stageOf(r) === scenario);
    const associated = linked(items), risks = items.filter(r => risky(r, dimension)).length;
    return { selected_dimension: dimension, selected_scenario: scenario, is_demo: true, scenario_available: true, total: items.length, risk_count: risks, linked_count: associated.length, unlinked_count: items.length - associated.length, risk_rate: items.length ? risks / items.length : null, trend: trend(items, dimension), top_labels: top(items, dimension), stages: stages(dimensionItems, dimension), dimensions: dimensions.map((id, index) => ({ id, name: names[index], total: records.filter(r => id in r.checks).length, risk_count: records.filter(r => r.checks[id] === true).length })), association: { card_context_count: associated.filter(r => r.object_type === "conversation" && r.card_id).length, conversation_count: associated.filter(r => r.conversation_id).length, card_content_count: associated.filter(r => r.object_type === "card").length }, state: { enabled: false, status: "idle", last_success_at: null, watermark: null }, health: { credential_configured: false, scheduler_enabled: false } };
  }
  if (route === "/users") {
    const associated = linked(records), accounts = [...new Set(associated.map(r => r.account_id!))];
    const allUsers = accounts.map(account => participant(associated, account));
    const items = allUsers.filter(user => (!query.get("q") || str(user.account_id).includes(query.get("q")!)) && (query.get("risk") !== "risk" || Number(user.risk_count) > 0));
    return { ...paginate(items, query), visibility: { unlinked: true }, summary: { record_count: records.length, linked_count: associated.length, unlinked_count: records.length - associated.length, participant_count: accounts.length, linked_risk_count: associated.filter(r => risky(r)).length, risk_rate: associated.filter(r => risky(r)).length / associated.length }, trend: trend(associated), stages: stages(associated) };
  }
  if (route.startsWith("/users/")) {
    const account = decodeURIComponent(route.slice(7));
    const items = records.filter(r => r.account_id === account && r.tenant_id === query.get("tenant_id"));
    if (!items.length) throw new Error("演示用户不存在。");
    return { user: participant(items, account), trend: trend(items), stages: stages(items), top_labels: top(items), recent_records: [...items].sort((a, b) => b.request_time.localeCompare(a.request_time)).slice(0, 8), by_risk: byRisk(items) };
  }
  if (route === "/records") {
    const kind = query.get("kind"), q = query.get("q") || "";
    const items = records.filter(r => kind === "card" ? r.object_type === "card" : kind === "card_context" || kind === "conversation" ? r.object_type === "conversation" && !!r.account_id : true).filter(r => (!q || JSON.stringify(r).includes(q)) && (!query.get("risk_level") || r.risk_level === query.get("risk_level")) && (!query.get("linked") || !!r.account_id === (query.get("linked") === "true"))).sort((a, b) => b.request_time.localeCompare(a.request_time));
    return paginate(items, query);
  }
  if (route.startsWith("/records/")) {
    const record = records.find(r => r.id === decodeURIComponent(route.slice(9)));
    if (!record) throw new Error("演示记录不存在。");
    return record;
  }
  throw new Error("此页面不支持演示读取。");
}
