import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgWorkflowStore} from '../../src/data/cases/workflows.js';
import {PgCaseStore} from '../../src/data/cases/repository.js';
import {CaseService} from '../../src/business/cases/service.js';
import {WorkflowService,type WorkflowRequest} from '../../src/business/cases/workflows.js';
import type {CaseArchiveEvent} from '../../src/shared/case-archive.js';

const manager={id:'manager',role:'dealer',tenant_id:'shop'};
const request=(body:unknown={}):WorkflowRequest=>({actor:manager,query:{},body,key:randomUUID(),path:'/test'});
const directory=async()=>{};
let clock=Date.parse('2026-11-25T00:00:00Z');
const report=(id:string):CaseArchiveEvent=>{
    const at=new Date(clock+=1000).toISOString();
    return {domain:'report',case_id:id,attempt_id:id,version:'1',event_id:id,tenant_id:'shop',account_id:'reporter',status:'open',
        submitted_at:at,recorded_at:at,evidence:{reason:'spam'},outcome:{status:'open'}};
};
async function setup(t:test.TestContext){
    const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
    t.after(async()=>{await db.close();await pg.close();});
    await migrateCaseSchema(db);
    const store=new PgWorkflowStore(db);
    return {db,cases:new CaseService(new PgCaseStore(db),async()=>[]),workflows:new WorkflowService(store,async()=>[])};
}
const flowConfig=(reviewers:string[],assignment?:string)=>({name:'举报',actions:['none','hide'],reviewers,reasons:[],
    ...(assignment?{assignment}:{})});
async function publish(workflows:WorkflowService,reviewers:string[],assignment?:string,id?:string,revision?:number){
    let flow=id?{id,revision:revision!}:await workflows.changeFlow(request({tenant_id:'shop',domain:'report',source:'report',
        config:flowConfig(reviewers,assignment)}),undefined,'',directory) as {id:string;revision:number};
    if(id) flow=await workflows.changeFlow(request({revision,config:flowConfig(reviewers,assignment)}),id,'draft',directory) as {id:string;revision:number};
    return await workflows.changeFlow(request({revision:flow.revision}),flow.id,'publish',directory) as {id:string;revision:number};
}
async function assignees(db:Database,ids:string[]){
    const {rows}=await db.query<{case_id:string;assignee:string|null;state:string;strategy:string|null}>(`SELECT case_id,assignee,state,
        history->0->>'strategy' AS strategy FROM business_archive.work_orders WHERE case_id=ANY($1::text[])`,[ids]);
    return ids.map(id=>rows.find(row=>row.case_id===id)!);
}

test('round-robin flows hand new rounds to candidates in turn and continue across versions',async t=>{
    const {db,cases,workflows}=await setup(t);
    const flow=await publish(workflows,['c','a','b'],'round_robin');
    const first=Array.from({length:7},(_,i)=>'r'+i);
    for(const id of first) await cases.receive(report(id));
    const rows=await assignees(db,first);
    assert.deepEqual(rows.map(r=>r.assignee),['a','b','c','a','b','c','a']);
    assert.ok(rows.every(r=>r.state==='assigned' && r.strategy==='round_robin'));
    // A replayed delivery does not create a round or advance the rotation.
    await cases.receive(report('r0')).catch(()=>{});
    // The cursor is at a; removing b and adding d continues with the next candidate after a.
    await publish(workflows,['a','c','d'],'round_robin',flow.id,flow.revision);
    const next=['s0','s1','s2'];
    for(const id of next) await cases.receive(report(id));
    assert.deepEqual((await assignees(db,next)).map(r=>r.assignee),['c','d','a']);
});

test('concurrent deliveries split evenly across candidates',async t=>{
    const {db,cases,workflows}=await setup(t);
    await publish(workflows,['a','b','c'],'round_robin');
    const ids=Array.from({length:30},(_,i)=>'p'+i);
    await Promise.all(ids.map(id=>cases.receive(report(id))));
    const counts=new Map<string,number>();
    for(const row of await assignees(db,ids)) counts.set(row.assignee!,(counts.get(row.assignee!)??0)+1);
    assert.deepEqual([...counts].sort(),[['a',10],['b',10],['c',10]]);
});

test('waiting rounds rotate on publication; claim and single-reviewer flows keep their behaviour',async t=>{
    const {db,cases,workflows}=await setup(t);
    // Rounds received before any flow wait as unconfigured, then rotate in submission order on publication.
    const waiting=['w0','w1','w2','w3'];
    for(const id of waiting) await cases.receive(report(id));
    assert.ok((await assignees(db,waiting)).every(r=>r.state==='unconfigured'));
    const flow=await publish(workflows,['a','b'],'round_robin');
    assert.deepEqual((await assignees(db,waiting)).map(r=>r.assignee),['a','b','a','b']);
    await publish(workflows,['a','b'],'claim',flow.id,flow.revision);
    await cases.receive(report('claim'));
    const [claim]=await assignees(db,['claim']);
    assert.equal(claim.state,'available');assert.equal(claim.assignee,null);
    await publish(workflows,['solo'],'round_robin',flow.id,(await workflows.flows(request()) as {items:{id:string;revision:number}[]}).items[0].revision);
    await cases.receive(report('solo'));
    const [solo]=await assignees(db,['solo']);
    assert.equal(solo.assignee,'solo');assert.equal(solo.strategy,null);
});
