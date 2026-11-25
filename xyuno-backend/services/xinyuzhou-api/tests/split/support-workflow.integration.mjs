import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';

test('support enters review directly, preserves assignments, and delivers one customer outcome',async t=>{
    const f=await endpointFixture(t,'support-review',{caseArchive:true,separateAdminDatabase:true});
    const admin=(method,path,body,options={})=>f.call(method,'/admin/v1/product/'+path,body,{actor:'root',...options});
    const flow=await admin('POST','workflows',{tenant_id:'tenant-a',domain:'support',source:'support',
        config:{name:'客服审核',reviewers:['operator-root'],actions:['resolve'],reasons:[],checks:[]}});
    await admin('POST','workflows/'+flow.id+'/publish',{revision:flow.revision});
    const user=(method,path,body,options={})=>f.call(method,'/api/v1/support/tickets'+path,body,{actor:'alice',...options});
    const ticket=await user('POST','',{subject:'客服审核测试',text:'申请处理'});
    const path='tickets/'+ticket.id,ensure=path+'/ensure-review',sameKey=randomUUID();
    const linked=await admin('GET',path);
    assert.ok(linked.work_order_id,'A newly submitted ticket has a work order before an operator opens it');
    assert.equal(linked.can_open_work_order,true);
    assert.equal((await admin('GET','tickets')).items.find(row=>row.id===ticket.id).work_order_id,linked.work_order_id);
    const orderPath='work-orders/'+linked.work_order_id;
    const row=await admin('GET',orderPath);
    assert.equal(row.source,'support');
    assert.equal(row.approved_at,null);
    assert.equal(linked.approved_at,null);
    assert.equal(row.state,'assigned');
    assert.equal(row.evidence.subject,'客服审核测试');
    assert.equal(row.evidence.messages[0].text,'申请处理');
    assert.equal((await admin('GET',path,undefined,{actor:'dealer'})).can_open_work_order,false);
    await admin('GET',orderPath,undefined,{actor:'dealer',status:404});
    await admin('POST',path+'/decision',{status:'approved',reason:'attempt'},{status:409,code:'workflow_decision_required'});
    await user('POST','/'+ticket.id+'/messages',{text:'补充材料'});
    const withEvidence=await admin('GET',orderPath);
    assert.equal(withEvidence.evidence.messages.at(-1).text,'补充材料');
    await admin('POST',orderPath+'/decide',{revision:row.revision,conclusion:'approved',reason:'旧材料'},{status:409,code:'revision_conflict'});
    await admin('POST',orderPath+'/decide',{revision:withEvidence.revision,conclusion:'approved'},{status:400});
    const reason='已核实并处理',key=randomUUID(),body={revision:withEvidence.revision,conclusion:'approved',reason};
    const origin=f.reviewPeer.origin;
    let unknown;
    try {
        f.reviewPeer.origin='http://127.0.0.1:1';
        unknown=await admin('POST',orderPath+'/decide',body,{key});
    } finally {f.reviewPeer.origin=origin;}
    assert.equal(unknown.state,'unknown');
    const approvedAt=unknown.history.find(entry=>entry.event==='decide').at;
    assert.equal(unknown.approved_at,approvedAt);
    assert.equal((await admin('GET',path)).work_order_conclusion,null,'An unconfirmed outcome is not a customer-facing conclusion');
    const reconciled=await admin('POST',orderPath+'/reconcile',{revision:unknown.revision});
    assert.equal(reconciled.state,'completed',reconciled.error);
    assert.equal((await admin('POST',orderPath+'/decide',body,{key})).state,'completed');
    const decided=await admin('GET',path);
    assert.equal(decided.work_order_conclusion,'approved');
    assert.equal(decided.work_order_reason,reason);
    assert.equal(decided.approved_at,approvedAt);
    assert.equal((await admin('GET','tickets')).items.find(row=>row.id===ticket.id).approved_at,approvedAt);
    assert.equal(reconciled.approved_at,approvedAt);
    assert.equal(decided.status,'closed');
    const customer=await user('GET','/'+ticket.id);
    assert.equal(customer.status,'closed');
    assert.equal(customer.messages.filter(message=>message.author_role==='operator').length,1);
    assert.ok(customer.messages.at(-1).text.includes(reason));
    const notices=await f.db.query("SELECT kind FROM product_events WHERE resource_id=$1 AND kind='support_reply'",[ticket.id]);
    assert.equal(notices.rowCount,1);
    assert.equal((await admin('POST',ensure,{},{key:sameKey})).work_order_id,linked.work_order_id);

    await user('PATCH','/'+ticket.id,{status:'open'});
    const reopened=await admin('GET',path);
    assert.notEqual(reopened.work_order_id,linked.work_order_id);
    assert.equal(reopened.approved_at,null);
    const nextOrder=await admin('GET','work-orders/'+reopened.work_order_id);
    assert.notEqual(nextOrder.attempt_id,row.attempt_id);
    assert.equal((await admin('POST',ensure,{},{key:sameKey})).work_order_id,linked.work_order_id);
    await admin('POST',orderPath+'/decide',body,{key});
    assert.equal((await user('GET','/'+ticket.id)).status,'open','A replay of the old round does not close the reopened ticket');
    const refused=await admin('POST','work-orders/'+nextOrder.id+'/decide',{
        revision:nextOrder.revision,conclusion:'rejected',reason:'新一轮材料不足'});
    assert.equal(refused.state,'completed',refused.error);
    assert.equal((await admin('GET',path)).work_order_conclusion,'rejected');

    // These rows represent pre-migration tickets, which have no archive submission.
    const {account_id:owner}=await f.account('alice');
    const legacy='legacy_'+randomUUID(),closed='closed_'+randomUUID();
    await f.db.query(`INSERT INTO product_tickets(id,account_id,subject,status) VALUES
        ($1,$3,'历史未审','answered'),($2,$3,'已关闭的旧单','closed')`,[legacy,closed,owner]);
    const legacyPath='tickets/'+legacy,legacyKey=randomUUID();
    assert.equal((await admin('GET',legacyPath)).can_create_work_order,true);
    assert.equal((await admin('GET',legacyPath,undefined,{actor:'dealer'})).can_create_work_order,false);
    await admin('POST',legacyPath+'/ensure-review',{},{actor:'dealer',status:403});
    await admin('POST','tickets/'+closed+'/ensure-review',{},{status:409,code:'ticket_closed'});
    const attempts=await Promise.all([legacyKey,legacyKey,randomUUID()].map(key=>
        admin('POST',legacyPath+'/ensure-review',{},{key})));
    assert.equal(new Set(attempts.map(attempt=>attempt.work_order_id)).size,1);
    assert.ok(attempts[0].work_order_id);
    assert.equal((await admin('GET',legacyPath)).work_order_id,attempts[0].work_order_id);

    const foreign=await user('POST','',{subject:'另一个租户',text:'客户问题'},{actor:'carol'});
    await admin('POST','tickets/'+foreign.id+'/ensure-review',{}, {actor:'dealer',status:404});
    await admin('POST','tickets/'+foreign.id+'/ensure-review',{}, {key:sameKey,status:409,code:'idempotency_conflict'});
});

test('out-of-order support snapshots retain current messages and never revive an older round',async t=>{
    const f=await endpointFixture(t,'support-review-rounds',{caseArchive:true,separateAdminDatabase:true});
    const id='ticket_'+randomUUID(),ticket={domain:'support',case_id:id,attempt_id:id,tenant_id:'tenant-a',account_id:'fixture-user',
        submitted_at:new Date().toISOString(),recorded_at:new Date().toISOString(),status:'pending',
        evidence:{subject:'分轮材料',messages:[{text:'提交'}],ticket_status:'open'}};
    const event=(version,values)=>({...ticket,version:String(version),event_id:randomUUID(),...values});
    const receive=async packet=>{
        const response=await fetch(f.archiveOrigin+'/internal/v1/case-events',{method:'POST',
            headers:{Authorization:'Bearer '+f.archivePeer.token,'Content-Type':'application/json'},body:JSON.stringify(packet)});
        assert.equal(response.status,200,await response.text());
    };
    const get=(path)=>f.call('GET','/admin/v1/product/work-orders'+path,undefined,{actor:'root'});
    const later=event(2,{outcome:{messages:[{text:'提交'},{text:'补充'}],ticket_status:'open'}});
    await receive(later);
    const first=(await get('?source=support')).items[0];
    assert.equal(first.state,'unconfigured');
    assert.deepEqual((await get('/'+first.id)).evidence.messages,later.outcome.messages);
    await receive(event(1,{outcome:ticket.evidence}));
    await receive(later);
    assert.deepEqual((await get('/'+first.id)).evidence.messages,later.outcome.messages);
    await receive(event(4,{attempt_id:id+':4',outcome:{messages:[{text:'重开'}],ticket_status:'open'}}));
    await receive(event(3,{status:'closed',outcome:{ticket_status:'closed',messages:later.outcome.messages}}));
    const orders=(await get('?source=support')).items;
    assert.equal(orders.length,2);
    assert.equal(orders.find(o=>o.id===first.id).state,'superseded');
    assert.equal(orders.find(o=>o.id!==first.id).state,'unconfigured');
});
