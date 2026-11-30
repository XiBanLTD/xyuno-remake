import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {PgWorkflowStore} from '../../src/data/cases/workflows.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {WorkflowService} from '../../src/business/cases/workflows.js';
import type {Scope} from '../../src/business/ports/case-archive.js';
const window={from:'2026-11-19',to:'2026-11-21'};
type Event={event:string;actor?:string;assignee?:string;previous?:string;conclusion?:string;at:string};
test('crew workload counts audit events per Shanghai day, splits active time at midnight and respects tenant scope',async t=>{
    const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
    t.after(async()=>{await db.close();await pg.close();});
    await migrateCaseSchema(db);
    const config=JSON.stringify({name:'flow',reviewers:['alice','bob','carol'],actions:['publish'],reasons:[]});
    for(const [id,tenant] of [['wf-shop','shop'],['wf-other','other']]){
        await db.query(`INSERT INTO business_archive.workflows(id,tenant_id,domain,source,enabled,version,draft,published)
            VALUES($1,$2,'review','publication',true,1,$3,$3)`,[id,tenant,config]);
        await db.query(`INSERT INTO business_archive.workflow_versions(workflow_id,version,config,published_by,started_at)
            VALUES($1,1,$2,'root','2026-01-01T00:00:00Z')`,[id,config]);
    }
    async function order(id:string,tenant:string,state:string,assignee:string|null,history:Event[]){
        await db.query(`INSERT INTO business_archive.case_files(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence,outcome,status,source_version,recorded_at)
            VALUES('review',$1,$1,$2,'acct','2026-11-19T00:00:00Z','{"source":"publication","name":"作品"}','{}','pending',1,'2026-11-19T00:00:00Z')`,[id,tenant]);
        await db.query(`UPDATE business_archive.work_orders SET state=$2,assignee=$3,history=$4 WHERE case_id=$1`,[id,state,assignee,JSON.stringify(history)]);
    }
    const claim=(actor:string,at:string):Event=>({event:'claim',actor,assignee:actor,at});
    const act=(event:string,actor:string,at:string,conclusion?:string):Event=>({event,actor,at,...(conclusion?{conclusion}:{})});
    await order('o1','shop','completed','alice',[claim('alice','2026-11-19T02:00:00Z'),act('check','alice','2026-11-19T02:10:00Z'),act('decide','alice','2026-11-19T02:20:00Z','approved')]);
    await order('o2','shop','completed','alice',[claim('alice','2026-11-19T02:30:00Z'),act('check','alice','2026-11-19T02:50:00Z'),act('decide','alice','2026-11-19T03:00:00Z','rejected')]);
    // 23:55 to 00:10 Shanghai time: one 15 minute gap is still one session and is split at midnight.
    await order('o3','shop','completed','alice',[claim('alice','2026-11-19T15:55:00Z'),act('decide','alice','2026-11-19T16:10:00Z','approved')]);
    await order('o4','shop','completed','bob',[claim('bob','2026-11-20T02:00:00Z'),act('check','bob','2026-11-20T02:14:59Z'),act('decide','bob','2026-11-20T02:30:00Z','approved')]);
    await order('o5','shop','assigned','bob',[{event:'received',assignee:'alice',at:'2026-11-19T01:00:00Z'},
        {event:'assign',actor:'carol',assignee:'bob',previous:'alice',at:'2026-11-20T04:00:00Z'}]);
    await order('o6','shop','superseded','alice',[act('check','alice','2026-11-19T02:05:00Z'),{event:'superseded',at:'2026-11-19T02:06:00Z'}]);
    await order('o7','other','completed','zed',[claim('zed','2026-11-19T02:00:00Z'),act('decide','zed','2026-11-19T02:10:00Z','approved')]);
    const store=new PgWorkflowStore(db),service=new WorkflowService(store,async()=>[]);
    const dealer={id:'mgr',role:'dealer',tenant_id:'shop'} as Scope;
    // Workbench drill-down uses actor events, including superseded orders, rather than current assignment/state.
    const personal=async(queue:string,activity_date:string,extra:Record<string,string>={})=>service.orders({
        actor:{id:'alice',role:'admin',tenant_id:'shop'},query:{queue,activity_date,...extra},body:null,key:null,path:'/test'});
    const ids=(page:Awaited<ReturnType<typeof personal>>)=>page.items.map(o=>o.case_id).sort();
    assert.deepEqual(ids(await personal('handled','2026-11-19')),['o1','o2','o6']);
    assert.deepEqual(ids(await personal('reviewed','2026-11-19')),['o1','o2']);
    assert.deepEqual(ids(await personal('handled','2026-11-20')),['o3']);
    assert.deepEqual(ids(await personal('reviewed','2026-11-20')),['o3']);
    assert.deepEqual(ids(await personal('handled','2026-11-19',{states:'superseded'})),['o6']);
    assert.deepEqual(ids(await personal('handled','2026-11-19',{sort:'created_at:asc'})),['o1','o2','o6']);
    const first=await personal('handled','2026-11-19',{limit:'1'});
    assert.equal(first.items.length,1); assert.ok(first.next_cursor);
    assert.equal((await personal('handled','2026-11-19',{limit:'1',cursor:first.next_cursor!})).items.length,1);
    assert.deepEqual(ids(await personal('reviewed','')),['o1','o2','o3']);
    await assert.rejects(personal('handled','2026-02-30'),{code:'invalid_range'});
    await assert.rejects(personal('reviewed','not-a-date'),{code:'invalid_range'});

    const result=await service.workload({actor:dealer,query:{from:window.from,to:window.to}});
    assert.deepEqual(result.people.map(p=>p.admin_id),['alice','bob','carol']);
    const [alice,bob,carol]=result.people;
    assert.deepEqual(alice.daily.map(d=>[d.handled,d.decided,d.active_seconds,d.holding_end]),[[3,2,3300,2],[1,1,900,0],[0,0,0,0]]);
    assert.equal(alice.handled,4);assert.equal(alice.decided,3);
    assert.deepEqual(alice.conclusions,{approved:2,rejected:1,upheld:0,dismissed:0});
    assert.equal(alice.transferred_out,1);assert.equal(alice.holding,0);
    assert.equal(alice.duration_median_seconds,1200);assert.equal(alice.duration_p90_seconds,1680);
    // 14:59 between actions stays in one session, 15:01 starts another.
    assert.deepEqual(bob.daily.map(d=>[d.handled,d.decided,d.active_seconds,d.holding_end]),[[0,0,0,0],[1,1,1499,1],[0,0,0,1]]);
    assert.equal(bob.transferred_in,1);assert.equal(bob.holding,1);assert.equal(bob.oldest_holding_since,'2026-11-20T04:00:00.000Z');
    assert.equal(carol.handled,0);assert.equal(carol.holding,0);assert.equal(carol.duration_median_seconds,null);
    assert.equal(result.totals.handled,5);assert.equal(result.totals.duration_median_seconds,1500);
    assert.equal(result.days[0].handled,3);
    // The superuser sees the other tenant, the dealer does not.
    const root=await service.workload({actor:{id:'root',role:'superadmin',tenant_id:null} as Scope,query:{...window}});
    assert.ok(root.people.some(p=>p.admin_id==='zed'));
    assert.ok(!result.people.some(p=>p.admin_id==='zed'));
    // The source filter applies to orders and to the configured reviewers; no generation flow exists here.
    const generation=await service.workload({actor:dealer,query:{...window,source:'generation'}});
    assert.equal(generation.totals.handled,0);assert.equal(generation.people.length,0);
    assert.equal((await service.workload({actor:dealer,query:{...window,source:'publication'}})).totals.handled,5);
    const detail=await service.workloadDetail({actor:dealer,query:{...window}},'bob');
    assert.deepEqual(detail.holding.map(o=>o.id).length,1);
    assert.deepEqual(detail.by_source,[{day:'2026-11-20',source:'publication',handled:1}]);
    assert.ok(detail.recent.length>0 && detail.recent[0].event==='decide');
    await assert.rejects(service.workloadDetail({actor:dealer,query:{...window}},'zed'),{code:'not_found'});
    await assert.rejects(service.workload({actor:{id:'op',role:'admin',tenant_id:'shop'} as Scope,query:{}}),{code:'permission_denied'});
    await assert.rejects(service.workload({actor:dealer,query:{tenant:'other'}}),{code:'permission_denied'});
    for(const query of [{from:'2026-11-21',to:'2026-11-19'},{from:'2026-10-01',to:'2026-11-19'},{from:'bad',to:'2026-11-19'},{from:'2026-11-19',to:'2999-01-01'}])
        await assert.rejects(service.workload({actor:dealer,query}),{code:'invalid_range'});
    // 31 days is accepted, 32 is not.
    await service.workload({actor:dealer,query:{from:'2026-10-20',to:'2026-11-19'}});
    await assert.rejects(service.workload({actor:dealer,query:{from:'2026-10-19',to:'2026-11-19'}}),{code:'invalid_range'});
});
