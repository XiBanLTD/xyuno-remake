import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgWorkflowStore} from '../../src/data/cases/workflows.js';
import {WorkflowService,type WorkflowRequest,type Dispatch} from '../../src/business/cases/workflows.js';

test('credit applications pin a tenant, wallet owner and published approval flow; rejection stays local and receipt recovery sends once',async t=>{
    const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
    t.after(async()=>{await db.close();await pg.close();});
    await migrateCaseSchema(db);
    const store=new PgWorkflowStore(db),service=new WorkflowService(store,async()=>[]);
    const actor={id:'requester',role:'admin',tenant_id:'shop',permissions:['product.account.credit.grant']};
    const reviewer={id:'reviewer',role:'admin',tenant_id:'shop'};
    const manager={id:'manager',role:'dealer',tenant_id:'shop'};
    const request=(actor:WorkflowRequest['actor'],body:unknown={},key:string=randomUUID()):WorkflowRequest=>({actor,query:{},body,key,path:'/test'});
    const target={id:'acct',display:'Account',tenant_id:'shop',upstream_user_id:'owner'};
    const credit={amount_microcredits:25000,reason:'纠正余额'};
    const key=randomUUID(),r=request(actor,{},key),directory=async()=>{};
    await assert.rejects(service.requestCredit(request(manager),target,credit),{code:'permission_denied'});
    await assert.rejects(service.requestCredit(r,{...target,tenant_id:'other'},credit),{code:'permission_denied'});
    const [receipt,duplicate]=await Promise.all([service.requestCredit(r,target,credit),service.requestCredit(r,target,credit)]);
    assert.deepEqual(receipt,duplicate);
    assert.equal(receipt.work_order_state,'unconfigured');
    await assert.rejects(service.requestCredit(r,target,{...credit,reason:'x'}),{code:'idempotency_conflict'});
    assert.deepEqual(await service.lookupCreditRequest(r,target.id,key),{found:true,result:receipt});
    assert.deepEqual(await service.lookupCreditRequest(r,'different',key),{found:false});
    assert.deepEqual(await service.lookupCreditRequest({...r,actor:{...actor,id:'other'}},target.id,key),{found:false});
    const flow=await service.changeFlow(request(manager,{tenant_id:'shop',domain:'credit_grant',source:'credit_grant',
        config:{name:'积分',actions:['grant_credit'],reviewers:[reviewer.id],reasons:[]}}),undefined,'',directory);
    assert.ok(flow);
    await service.changeFlow(request(manager,{revision:flow.revision}),flow.id,'publish',directory);
    const detail=await service.detail(receipt.work_order_id,reviewer);
    assert.equal(detail.assignee,reviewer.id);
    assert.equal(detail.evidence.upstream_user_id,target.upstream_user_id);
    let sends=0,received=false;
    const dispatch:Dispatch={lookup:async()=>received?{found:true,result:{entry_id:'entry'}}:{found:false},
        execute:async o=>{sends++;assert.equal(o.command?.body.work_order_revision,o.revision);received=true;throw Error('response lost');},
        definite:()=>false,message:()=> 'response lost'};
    const rejected={revision:detail.revision,conclusion:'rejected',reason:'不符'};
    await assert.rejects(service.changeOrder(request(actor,rejected),detail.id,'decide',dispatch,directory),{code:'not_found'});
    const result=await service.changeOrder(request(reviewer,rejected),detail.id,'decide',dispatch,directory);
    assert.equal(result.state,'completed');assert.equal(result.status,'rejected');assert.equal(sends,0);
    const second=await service.requestCredit(request(actor),target,credit);
    const next=await service.detail(second.work_order_id,reviewer);
    const approve=request(reviewer,{revision:next.revision,conclusion:'approved'});
    const pending=await service.changeOrder(approve,next.id,'decide',dispatch,directory);
    assert.equal(pending.state,'unknown');
    const confirmed=await service.changeOrder(approve,next.id,'decide',dispatch,directory);
    assert.equal(confirmed.state,'completed');assert.equal(confirmed.status,'approved');assert.equal(sends,1);
});
