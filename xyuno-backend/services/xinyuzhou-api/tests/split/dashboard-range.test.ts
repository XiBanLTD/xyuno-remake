import test from 'node:test';
import assert from 'node:assert/strict';
import {dashboardRange} from '../../src/business/product/dashboard.js';

test('custom dashboard dates are Shanghai natural days, end inclusive, at most 92 days',()=>{
    const day=86400000;
    const one=dashboardRange({range:'custom',from:'2026-11-01',to:'2026-11-01'});
    assert.deepEqual([one.from.toISOString(),one.to.toISOString()],['2026-10-31T16:00:00.000Z','2026-11-01T16:00:00.000Z']);
    const longest=dashboardRange({range:'custom',from:'2026-08-01',to:'2026-10-31'});
    assert.equal(longest.to.getTime()-longest.from.getTime(),92*day);
    assert.throws(()=>dashboardRange({range:'custom',from:'2026-08-01',to:'2026-11-01'}),{code:'range_too_large'});
    for(const [from,to] of [['2026-11-02','2026-11-01'],['2026-02-30','2026-03-01'],['x','2026-11-01']])
        assert.throws(()=>dashboardRange({range:'custom',from,to}),{code:'invalid_range'},from+'..'+to);
    // Instants from older links and comparison windows keep their exact bounds under the same limit.
    const instant=dashboardRange({range:'custom',from:'2026-08-01T00:00:00Z',to:'2026-11-01T00:00:00Z'});
    assert.equal(instant.to.getTime()-instant.from.getTime(),92*day);
    assert.throws(()=>dashboardRange({range:'custom',from:'2026-08-01T00:00:00Z',to:'2026-11-01T00:00:00.001Z'}),{code:'range_too_large'});
    for(const value of ['24h','3d','7d','15d','30d','90d']) assert.equal(dashboardRange({range:value}).value,value);
});

import {calculateDashboard} from '../../src/business/product/dashboard.js';
import type {DashboardRepository} from '../../src/business/ports/product-dashboard.js';
/** A repository whose reads return empty results except the works and user aggregates under test. */
function fakeRepository(works:Record<string,unknown>[],calls:unknown[][]):DashboardRepository{
    const empty=async()=>({rows:[]});
    return new Proxy({} as DashboardRepository,{get:(_t,name)=>name==='workRows'?async()=>({rows:works})
        :name==='userAggregates'?async(values:unknown[])=>{calls.push(values);return {rows:[{dau:3,new_users:1}]};}:empty});
}
const work=(i:number,turns:number)=>({id:'w'+String(i).padStart(4,'0'),name:'作品'+i,published_at:new Date().toISOString(),conversation_turns:turns,likes:0,collections:0,
    multiplier_bps:10000,author_id:'a',author_label:'作者',categories:[]});

test('heat ranks every work in range, beyond the former 500 candidates, and reports heat_version 1',async()=>{
    // 700 works: the busiest one sits past the former LIMIT 500 when ordered by id.
    const works=Array.from({length:700},(_,i)=>work(i,i===650?1000:i%7));
    const result=await calculateDashboard(fakeRepository(works,[]),{scope:null,query:{view:'works',range:'7d'}} as never) as {works:{id:string;heat:number}[];heat_version:number};
    assert.equal(result.heat_version,1);
    // Under the former id-ordered LIMIT 500 this work was never ranked; now it holds the top heat.
    const busiest=result.works.find(w=>w.id==='w0650');
    assert.ok(busiest);assert.equal(busiest.heat,Math.max(...result.works.map(w=>w.heat)));
    assert.equal(result.works.length,500,'the list keeps its size bound, taken from the top of the ranking');
    const push=await calculateDashboard(fakeRepository(works,[]),{scope:null,query:{view:'push',range:'7d',push_limit:'20'}} as never) as {push_total:number;works:unknown[]};
    assert.equal(push.push_total,700);assert.equal(push.works.length,20);
});

test('under 24h, user counts cover today in Shanghai; other ranges use the range itself',async()=>{
    const calls:unknown[][]=[];
    const day=await calculateDashboard(fakeRepository([],calls),{scope:null,query:{view:'overview',range:'24h'}} as never) as {user_period:{from:string;today:boolean}};
    assert.equal(day.user_period.today,true);
    const start=new Date(calls[0][1] as Date);
    assert.equal(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false}).format(start),'00:00');
    assert.ok(Date.now()-start.getTime()<=86400000);
    const week=await calculateDashboard(fakeRepository([],calls),{scope:null,query:{view:'overview',range:'7d'}} as never) as {user_period:{today:boolean}};
    assert.equal(week.user_period.today,false);
    assert.ok((calls[1][2] as Date).getTime()-(calls[1][1] as Date).getTime()>=7*86400000-1000);
});

test('push dashboard defaults to ten and paginates the complete ranking without gaps', async () => {
    const works = Array.from({ length: 25 }, (_, i) => work(i, 25 - i));
    const ids: string[] = [];
    for (let page = 1; page <= 3; page++) {
        const result = await calculateDashboard(fakeRepository(works, []), { scope: null, query: { view: 'push', range: '7d', push_page: String(page) } } as never) as { works: { id: string }[]; push_page_size: number; push_page: number; push_total: number; push_has_more: boolean };
        assert.equal(result.push_page_size, 10);
        assert.equal(result.push_page, page);
        assert.equal(result.push_total, 25);
        assert.equal(result.push_has_more, page < 3);
        assert.equal(result.works.length, page < 3 ? 10 : 5);
        ids.push(...result.works.map(item => item.id));
    }
    assert.deepEqual(ids, works.map(item => item.id));
});
