// @vitest-environment jsdom
import '../ui-controls';
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,expect,test,vi} from 'vitest';
import {LegacyDashboard,sortLegacyDashboardWorks} from '@/live/compat/v0/legacy-dashboard';
vi.mock('@/live/domains/analytics/dashboard-trend',()=>({DashboardTrend:({title,items}:{title:string;items:unknown[]})=><div>{title}：{JSON.stringify(items)}</div>,featureTrendSeries:()=>({items:[],fields:[]})}));
vi.mock('@/live/domains/analytics/works-charts',()=>({WorksCharts:()=>null}));
let cleanup:(()=>Promise<void>)|undefined;
afterEach(async()=>{await cleanup?.();cleanup=undefined;});
test('uses legacy recent growth ordering without mutating the report and keeps absent metrics last',()=>{
 const items=[{id:'a',updated_at:'2026-01-01',heat:8},{id:'b',published_at:'2026-02-01',heat:2},{id:'c'}];
 expect(sortLegacyDashboardWorks(items,'recent').map(r=>r.id)).toEqual(['b','a','c']);
 expect(sortLegacyDashboardWorks(items,'heat').map(r=>r.id)).toEqual(['a','b','c']);
 expect(items.map(r=>r.id)).toEqual(['a','b','c']);
});
test('opens work exploration from legacy rows and retains all report data',async()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 cleanup=async()=>{await act(async()=>root.unmount());host.remove();};
 await act(async()=>root.render(<LegacyDashboard view="works" range="7d" data={{unmapped_metric:'保留数据',works:[{id:'work',name:'旧作品',heat:8,trend_7d:[{day:'2026-01-01',likes:2}],interaction_sources:[{source:'share',count:3}],weight_audits:[]}]}}/>));
 expect(host.textContent).toContain('保留数据');
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='旧作品')!.click());
 const dialog=document.querySelector('[role="dialog"]');
 expect(dialog?.textContent).toContain('旧作品');
 expect(dialog?.textContent).toContain('2026-01-01');
 expect(dialog?.textContent).toContain('互动来源');
 expect(dialog?.textContent).toContain('最近权重变更');
});
test('legacy errors without labels remain visible in overview and feature exploration; push audits remain structured',async()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 cleanup=async()=>{await act(async()=>root.unmount());host.remove();};
 await act(async()=>root.render(<LegacyDashboard view="overview" range="7d" data={{alerts:[{error_code:'legacy_timeout',count:7}]}}/>));
 expect(host.querySelector('dl[aria-label="异常原因"]')?.textContent).toContain('legacy_timeout');
 expect(host.querySelector('dl[aria-label="异常原因"]')?.textContent).toContain('7');
 await act(async()=>root.render(<LegacyDashboard view="features" range="7d" data={{features:[{feature:'chat',label:'旧对话',failure_reasons:[{error_code:'old_failure',count:3}]}]}}/>));
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='旧对话')!.click());
 expect(document.querySelector('[role="dialog"] dl[aria-label="异常原因"]')?.textContent).toContain('old_failure');
 await act(async()=>[...document.querySelectorAll('button')].find(b=>b.textContent==='关闭')!.click());
 await act(async()=>root.render(<LegacyDashboard view="push" range="7d" data={{audits:[{publication_id:'old-work',action:'boost',created_at:'2026-01-01',old_multiplier_bps:10000,new_multiplier_bps:20000,reason:'运营加精'}]}}/>));
 const panel=[...host.querySelectorAll('section')].find(node=>node.textContent?.includes('权重变更时间线'));
 expect(panel?.querySelector('table')?.textContent).toContain('old-work');
 expect(panel?.querySelector('table')?.textContent).toContain('运营加精');
});

test('legacy overview and realtime metric cards use Chinese labels for API success, capture time and running tasks',async()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 cleanup=async()=>{await act(async()=>root.unmount());host.remove();};
 await act(async()=>root.render(<LegacyDashboard view="overview" range="7d" data={{kpis:{api_success_rate:0.98}}}/>));
 expect(host.querySelector('dl')?.textContent).toContain('接口成功率');
 expect(host.querySelector('dl')?.textContent).not.toContain('api_success_rate');
 await act(async()=>root.render(<LegacyDashboard view="realtime" range="7d" data={{online:{captured_at:'2026-12-09T12:00:00Z',running_tasks:3}}}/>));
 expect(host.querySelector('dl')?.textContent).toContain('采样时间');
 expect(host.querySelector('dl')?.textContent).toContain('运行任务数');
 expect(host.querySelector('dl')?.textContent).not.toContain('captured_at');
 expect(host.querySelector('dl')?.textContent).not.toContain('running_tasks');
});
