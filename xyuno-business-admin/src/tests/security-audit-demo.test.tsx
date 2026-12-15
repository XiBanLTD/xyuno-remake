import { expect, test } from "vitest";
import { auditDemoRead, auditDemoRecords } from "./fixtures/security-audit-demo";
test("同一fixture驱动总览、用户、场景和真正独立的模拟卡片，不写真实数据", () => {
  const dashboard = auditDemoRead("/dashboard?dimension=all&scenario=all"), users = auditDemoRead("/users?page=1&page_size=20"), cards = auditDemoRead("/records?kind=card&page_size=100");
  expect(dashboard.total).toBe(auditDemoRecords.length);
  expect((users.summary as Record<string, number>).record_count).toBe(dashboard.total);
  expect(users.total).toBe(10); expect(cards.total).toBe(10);
  expect((cards.items as Record<string, unknown>[]).every(item => item.object_type === "card" && item.conversation_id === null)).toBe(true);
  expect((dashboard.trend as Record<string, number>[]).reduce((sum, day) => sum + day.total, 0)).toBe(dashboard.total);
  const cardDashboard = auditDemoRead("/dashboard?scenario=card&dimension=all"); expect(cardDashboard.total).toBe(cards.total);
  expect((cardDashboard.association as Record<string, number>).conversation_count).toBe(0);
  expect((cardDashboard.association as Record<string, number>).card_context_count).toBe(0);
  expect((cardDashboard.association as Record<string, number>).card_content_count).toBe(10);
  const items = users.items as Record<string, unknown>[];
  expect(items.reduce((sum, user) => sum + Number(user.record_count), 0)).toBe((users.summary as Record<string, number>).linked_count);
  const user = items[0], detail = auditDemoRead(`/users/${encodeURIComponent(String(user.account_id))}?tenant_id=${encodeURIComponent(String(user.tenant_id))}`);
  expect((detail.user as Record<string, unknown>).record_count).toBe(user.record_count);
  expect((detail.recent_records as unknown[]).length).toBeGreaterThan(0);
  for(const record of detail.recent_records as Record<string,unknown>[]){expect(record).not.toHaveProperty('content');expect(record).not.toHaveProperty('raw');if(String(record.service_code).startsWith('query_'))expect(String(record.input_summary).length).toBeLessThanOrEqual(120);else expect(record.input_summary).toBeNull();}
  expect((detail.by_risk as Record<string, number>[]).reduce((sum, item) => sum + item.count, 0)).toBe(user.record_count);
});
test('演示日期范围统一裁剪指标和趋势，覆盖外为缺失，QPS只给模拟观测',()=>{
 const full=auditDemoRead('/dashboard'),period=full.period as {start_at:string;end_at:string};
 const first=Date.parse(period.start_at),date=(timestamp:number)=>new Date(timestamp+8*3600000).toISOString().slice(0,10);
 const from=date(first+3*86400000),to=date(first+6*86400000);
 const selected=auditDemoRead(`/dashboard?start_date=${from}&end_date=${to}&dimension=contentModeration&scenario=input`);
 const expected=auditDemoRecords.filter(r=>Date.parse(r.request_time)>=first+3*86400000&&Date.parse(r.request_time)<first+7*86400000&&'contentModeration' in r.checks&&r.service_code.startsWith('query_'));
 expect(selected.total).toBe(expected.length);expect(selected.linked_count).toBe(expected.filter(r=>r.account_id).length);
 expect(selected.trend).toHaveLength(4);expect(selected.qps_trend).toHaveLength(4);
 expect((selected.trend as {total:number}[]).reduce((sum,p)=>sum+p.total,0)).toBe(expected.length);
 const outside=auditDemoRead(`/dashboard?start_date=${date(first-2*86400000)}&end_date=${date(first-86400000)}`);
 expect(outside.total).toBe(0);expect((outside.trend as {total:number|null}[]).every(p=>p.total===null)).toBe(true);
 expect((outside.qps_trend as {qps:number|null;observed:boolean}[]).every(p=>p.qps===null&&!p.observed)).toBe(true);
 expect(outside.capacity).toEqual({current_qps:null,qps_limit:null});
 expect(()=>auditDemoRead('/dashboard?start_date=2026-02-30&end_date=2026-03-01')).toThrow();
 expect(()=>auditDemoRead(`/dashboard?start_date=${from}`)).toThrow();
});
test("同步概况、设置及任务使用一致的过去时间，内容与导出无占位文案", () => {
  const dashboard = auditDemoRead("/dashboard"), settings = auditDemoRead("/settings");
  expect(dashboard.state).toEqual(settings.state);
  expect(dashboard.health).toEqual(settings.health);
  expect(dashboard.sync_trend).toBe(settings.sync_trend);
  const state = dashboard.state as Record<string, unknown>;
  const health = dashboard.health as Record<string, unknown>;
  expect(state.enabled).toBe(true);
  expect(health.credential_configured).toBe(true);
  expect(health.scheduler_enabled).toBe(true);
  const watermark = Date.parse(String(state.watermark)), lastSuccess = Date.parse(String(state.last_success_at));
  expect(Math.max(...auditDemoRecords.map(record => Date.parse(record.request_time)))).toBeLessThanOrEqual(watermark);
  expect(Math.max(...auditDemoRecords.map(record => Date.parse(String(record.synced_at))))).toBeLessThanOrEqual(watermark);
  expect(watermark).toBeLessThan(lastSuccess);
  expect(lastSuccess).toBeLessThanOrEqual(Date.now());
  expect(Date.now() - lastSuccess).toBeLessThan(5 * 60000);
  const tasks = settings.tasks as Record<string, unknown>[];
  expect(tasks[0].position).toBe(state.watermark);
  expect(tasks[0].last_success).toBe(state.last_success_at);
  expect(state.window_start).toBeNull();
  const syncTrend = settings.sync_trend as { bucket_start: string; synced_count: number }[];
  expect(syncTrend).toHaveLength(24);
  for (const point of syncTrend) {
    const begin = Date.parse(point.bucket_start);
    expect(begin + 3600000).toBeLessThanOrEqual(watermark);
    expect(point.synced_count).toBe(auditDemoRecords.filter(record => Date.parse(String(record.synced_at)) >= begin && Date.parse(String(record.synced_at)) < begin + 3600000).length);
  }
  for (const item of [auditDemoRecords, auditDemoRead("/records/export"), auditDemoRead("/users/export")]) {
    expect(JSON.stringify(item)).not.toMatch(/演示|虚构|样例|示例|demo_card_scan|demo_unknown/);
  }
  expect(auditDemoRead("/records/export").filename).toBe("安全审计记录.csv");
});
test('用户演示日期范围贯通汇总、明细、画像和导出', () => {
 const full=auditDemoRead('/users');
 // 画像仅包含已关联账号，选有账号的日期；最新日期可能只有待关联检测。
 const linked=auditDemoRecords.find(record=>record.account_id&&record.tenant_id)!;
 const date=new Date(Date.parse(linked.request_time)+8*3600000).toISOString().slice(0,10);
 const query=new URLSearchParams({start_date:date,end_date:date});
 const selected=auditDemoRead('/users?'+query);
 expect((selected.trend as unknown[]).length).toBe(1);
 const expected=auditDemoRecords.filter(record=>new Date(Date.parse(record.request_time)+8*3600000).toISOString().slice(0,10)===date);
 expect((selected.summary as {record_count:number}).record_count).toBe(expected.length);
 const user=(selected.items as {account_id:string;tenant_id:string;record_count:number}[])[0];
 expect(user).toBeDefined();
 const detail=auditDemoRead('/users/'+user.account_id+'?'+query+'&tenant_id='+user.tenant_id);
 expect((detail.user as {record_count:number}).record_count).toBe(user.record_count);
 expect((detail.trend as unknown[]).length).toBe(1);
 expect(auditDemoRead('/users/export?'+query).record_count).toBe((selected.items as unknown[]).length);
});