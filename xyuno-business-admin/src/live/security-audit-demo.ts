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
const trend = (records: DemoRecord[], dimension = "all", period=demoPeriod) => Array.from({ length: period.days }, (_, day) => {
  const timestamp=Date.parse(period.start_at)+day*86400000,observed=timestamp>=start&&timestamp<start+30*86400000;
  const date = new Date(timestamp + 8 * 3600000).toISOString().slice(0, 10);
  const items = records.filter(r => new Date(Date.parse(r.request_time) + 8 * 3600000).toISOString().slice(0, 10) === date);
  return { date, total: observed?items.length:null, risk_count: observed?items.filter(r => risky(r, dimension)).length:null, active_users: observed?new Set(items.map(r => r.account_id).filter(Boolean)).size:null, observed, complete: observed };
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
const demoPeriod={days:30,time_zone:'Asia/Shanghai',start_at:new Date(start).toISOString(),end_at:new Date(start+30*86400000).toISOString()};
function dashboardPeriod(query:URLSearchParams){
 const from=query.get('start_date'),to=query.get('end_date');
 if(from===null&&to===null)return demoPeriod;
 if(from===null||to===null)throw new Error('开始和结束日期须同时提供。');
 const parse=(value:string)=>{const timestamp=Date.parse(value+'T00:00:00+08:00');if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(timestamp)||new Date(timestamp+8*3600000).toISOString().slice(0,10)!==value)throw new Error('请选择有效的日期。');return timestamp;};
 const begin=parse(from),end=parse(to)+86400000,days=(end-begin)/86400000;
 if(days<1||days>90||end>start+30*86400000)throw new Error('日期范围须为过去至今天的 1 至 90 天。');
 return {...demoPeriod,days,start_at:new Date(begin).toISOString(),end_at:new Date(end).toISOString()};
}
function summarySeries(records:DemoRecord[]){return trend(records).map(day=>{const items=records.filter(r=>new Date(Date.parse(r.request_time)+8*3600000).toISOString().slice(0,10)===day.date);return {date:day.date,record_count:items.length,linked_count:linked(items).length,unlinked_count:items.length-linked(items).length,participant_count:new Set(linked(items).map(r=>r.account_id)).size,observed:true,complete:true};});}
function summaryComparison(records:DemoRecord[]){
 const end=start+29*86400000,currentStart=end-7*86400000,previousStart=end-14*86400000;
 const totals=(from:number,to:number)=>{const items=records.filter(r=>Date.parse(r.request_time)>=from&&Date.parse(r.request_time)<to),associated=linked(items);return {record_count:items.length,linked_count:associated.length,unlinked_count:items.length-associated.length,participant_count:new Set(associated.map(r=>r.account_id)).size};};
 const current=totals(currentStart,end),previous=totals(previousStart,currentStart);
 const compare=(key:keyof typeof current)=>{const delta=current[key]-previous[key];return {current:current[key],previous:previous[key],delta,ratio:previous[key]?delta/previous[key]:null,state:delta===0?'same':previous[key]===0?'new':delta>0?'up':'down'};};
 return {period:{current_start:new Date(currentStart).toISOString(),current_end:new Date(end).toISOString(),previous_start:new Date(previousStart).toISOString(),previous_end:new Date(currentStart).toISOString(),time_zone:'Asia/Shanghai'},record_count:compare('record_count'),linked_count:compare('linked_count'),unlinked_count:compare('unlinked_count'),participant_count:compare('participant_count')};
}
function filteredRecords(query:URLSearchParams){
 const kind=query.get('kind'),q=query.get('q')||'';
 return auditDemoRecords.filter(r=>kind==='card'?r.object_type==='card':kind==='card_context'||kind==='conversation'?r.object_type==='conversation'&&!!r.account_id:true).filter(r=>(!q||JSON.stringify(r).includes(q))&&(!query.get('risk_level')||r.risk_level===query.get('risk_level'))&&(!query.get('linked')||!!r.account_id===(query.get('linked')==='true'))).sort((a,b)=>b.request_time.localeCompare(a.request_time));
}
function filteredUsers(query:URLSearchParams){return [...new Set(linked(auditDemoRecords).map(r=>r.account_id!))].map(account=>participant(auditDemoRecords,account)).filter(user=>(!query.get('q')||str(user.account_id).toLowerCase().includes(query.get('q')!.toLowerCase()))&&(query.get('risk')!=='risk'||Number(user.risk_count)>0));}
function demoCsv(kind:'records'|'users',items:Row[]):Row{
 if(items.length>5000)throw new Error('导出最多支持5000条，请缩小筛选范围。');
 const cell=(value:unknown)=>'"'+str(value).replace(/^[\s\u0000-\u001f]*[=+@-]/,match=>"'"+match).replaceAll('"','""')+'"';
 const headers=kind==='records'?['记录编号','检测时间','检测服务','风险等级','风险标签','供应商建议','关联账号','租户','关联卡片','关联对话']:['账号','租户','检测请求','检出风险','风险检出率','检测活跃天','最近检测','输入检测','输出检测','未分类'];
 const fields=kind==='records'?['id','request_time','service_code','risk_level','labels','suggestion','account_id','tenant_id','card_id','conversation_id']:['account_id','tenant_id','record_count','risk_count','risk_rate','active_days','last_detected_at','input_count','output_count','unknown_count'];
 return {filename:kind==='records'?'演示-安全审计记录.csv':'演示-用户安全行为.csv',csv:'\uFEFF'+[headers.map(cell).join(','),...items.map(item=>fields.map(field=>cell(item[field])).join(','))].join('\r\n')+'\r\n',content_type:'text/csv;charset=utf-8',record_count:items.length,limit:5000};
}
export function auditDemoRead(path: string): Row {
  const url = new URL(path, "https://audit-demo.invalid");
  const query = url.searchParams, route = url.pathname;
  const records = auditDemoRecords;
  if(route==="/records/export")return demoCsv("records",filteredRecords(query));
  if(route==="/users/export")return demoCsv("users",filteredUsers(query));
  if (route === "/dashboard") {
    const dimension = query.get("dimension") || "all", scenario = query.get("scenario") || "all";
    const period=dashboardPeriod(query),periodRecords=records.filter(r=>Date.parse(r.request_time)>=Date.parse(period.start_at)&&Date.parse(r.request_time)<Date.parse(period.end_at));
    const qps_trend=trend([], 'all',period).map(point=>{const index=Math.round((Date.parse(point.date+'T00:00:00+08:00')-start)/86400000);return {date:point.date,qps:point.observed?Math.round((25+15*Math.sin(index*.6)+index%7)*10)/10:null,qps_limit:point.observed?100:null,observed:point.observed};});
    const capacity={current_qps:qps_trend.at(-1)?.qps??null,qps_limit:qps_trend.some(point=>point.observed)?100:null};
    const dimensionItems = periodRecords.filter(r => dimension === "all" || dimension in r.checks);
    const items = dimensionItems.filter(r => scenario === "all" || stageOf(r) === scenario);
    const associated = linked(items), risks = items.filter(r => risky(r, dimension)).length;
    return { period,capacity,qps_trend,selected_dimension: dimension, selected_scenario: scenario, is_demo: true, scenario_available: true, total: items.length, risk_count: risks, linked_count: associated.length, unlinked_count: items.length - associated.length, risk_rate: items.length ? risks / items.length : null, trend: trend(items, dimension,period), top_labels: top(items, dimension), stages: stages(dimensionItems, dimension), dimensions: dimensions.map((id, index) => ({ id, name: names[index], total: periodRecords.filter(r => id in r.checks).length, risk_count: periodRecords.filter(r => r.checks[id] === true).length })), association: { card_context_count: associated.filter(r => r.object_type === "conversation" && r.card_id).length, conversation_count: associated.filter(r => r.conversation_id).length, card_content_count: associated.filter(r => r.object_type === "card").length }, state: { enabled: false, status: "idle", last_success_at: null, watermark: null }, health: { credential_configured: false, scheduler_enabled: false } };
  }
  if (route === "/users") {
    const associated = linked(records), accounts = [...new Set(associated.map(r => r.account_id!))];
    const items = filteredUsers(query);
    return { ...paginate(items, query),period:demoPeriod,summary_trend:summarySeries(records),summary_comparison:summaryComparison(records), visibility: { unlinked: true }, summary: { record_count: records.length, linked_count: associated.length, unlinked_count: records.length - associated.length, participant_count: accounts.length, linked_risk_count: associated.filter(r => risky(r)).length, risk_rate: associated.filter(r => risky(r)).length / associated.length }, trend: trend(associated), stages: stages(associated) };
  }
  if (route.startsWith("/users/")) {
    const account = decodeURIComponent(route.slice(7));
    const items = records.filter(r => r.account_id === account && r.tenant_id === query.get("tenant_id"));
    if (!items.length) throw new Error("演示用户不存在。");
    return { user: participant(items, account), trend: trend(items), stages: stages(items), top_labels: top(items), recent_records: [...items].sort((a, b) => b.request_time.localeCompare(a.request_time)||a.id.localeCompare(b.id)).slice(0, 8).map(item=>({id:item.id,request_time:item.request_time,service_code:item.service_code,risk_level:item.risk_level,conversation_id:item.conversation_id,input_summary:stageOf(item)==='input'?Array.from(str(item.content).replace(/\s+/g,' ')).slice(0,120).join('')||null:null})), by_risk: byRisk(items) };
  }
  if (route === "/records") {
    const items=filteredRecords(query);
    return paginate(items, query);
  }
  if (route.startsWith("/records/")) {
    const record = records.find(r => r.id === decodeURIComponent(route.slice(9)));
    if (!record) throw new Error("演示记录不存在。");
    return record;
  }
  throw new Error("此页面不支持演示读取。");
}
