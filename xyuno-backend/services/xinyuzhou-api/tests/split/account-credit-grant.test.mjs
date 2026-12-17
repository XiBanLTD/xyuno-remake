import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { endpointFixture } from '../helpers/endpoint-fixture.mjs';

test('credit requests, assigned reviews and lost payment acknowledgements span two independent databases', async t => {
    assert.equal(process.env.XYUNO_SPLIT_ENDPOINTS,'1');
    const applicant = 'test-credit-operator';
    const reviewer = 'test-credit-reviewer';
    const f = await endpointFixture(t,'account-credit-order',{
        separateAdminDatabase:true,caseArchive:true,
        upstreamHandler(req,res) {
            const principals = {
                [applicant]:{id:'grant-operator',tenant_id:'tenant-a',role:'admin',permissions:['product.account.credit.grant']},
                [reviewer]:{id:'reviewer',tenant_id:'tenant-a',role:'admin'},
                'test-foreign-reviewer':{id:'foreign-reviewer',tenant_id:'tenant-b',role:'admin'},
            };
            const token = req.headers.authorization?.slice(7);
            const result = req.url === '/api/bootstrap' ? principals[token] && {principal:principals[token]} :
                req.url === '/api/admin-users/reviewer' ? {...principals[reviewer],disabled:false} : undefined;
            if (!result) return false;
            res.writeHead(200,{'Content-Type':'application/json'}); res.end(JSON.stringify(result)); return true;
        },
    });
    const {account_id:account} = await f.account('alice');
    const path='/admin/v1/product/accounts/'+account+'/credit-grants';
    const payload={amount:'1.000001',reason:'体验补发'};
    const options = {actor:applicant,headers:{Origin:f.adminBase}};
    const admin = (method,path,body,actor='root',extra={}) => f.call(method,'/admin/v1/product/'+path,body,{actor,...extra});
    const submit = (key,extra={}) => f.call('POST',path,payload,{...options,key,...extra});
    const wallet = async () => (await admin('GET','billing?account_id='+account)).wallet;
    await submit(randomUUID(),{actor:null,status:401});
    await submit(randomUUID(),{actor:reviewer,status:403});
    await submit(randomUUID(),{headers:{Origin:'https://foreign.invalid'},status:403});
    // Preserve confirmed grants created before work-order approval was introduced.
    const oldKey=randomUUID(), oldAmount=1000001;
    const oldAudit='op_credit_'+createHash('sha256').update(JSON.stringify(['grant-operator',oldKey])).digest('hex');
    const oldResult={account_id:account,operation_id:oldKey,amount_microcredits:oldAmount,reason:payload.reason,entry_id:123};
    await f.db.query("INSERT INTO product_admin_requests(actor_id,request_id,fingerprint,result) VALUES('grant-operator',$1,'legacy',$2)",[oldKey,JSON.stringify(oldResult)]);
    await f.db.query("INSERT INTO product_operations(id,actor_id,tenant_id,action,resource_id,details) VALUES($1,'grant-operator','tenant-a','account_credit_grant',$2,$3)",[oldAudit,account,JSON.stringify(oldResult)]);
    assert.deepEqual(await submit(oldKey),{...oldResult,legacy_direct:true});
    assert.equal((await admin('GET','work-orders?source=credit_grant')).items.length,0);

    const key=randomUUID();
    const [first,retry]=await Promise.all([submit(key),submit(key)]);
    assert.equal(first.work_order_id,retry.work_order_id);
    assert.equal(first.work_order_state,'unconfigured');
    assert.equal((await wallet()).balance,0);
    const lookup=await f.call('GET',path+'/'+key,undefined,options);
    assert.deepEqual(lookup,{found:true,result:first});
    const flow=await admin('POST','workflows',{tenant_id:'tenant-a',domain:'credit_grant',source:'credit_grant',
        config:{name:'积分审核',reviewers:['reviewer'],actions:['grant_credit'],reasons:[]}});
    await admin('POST','workflows/'+flow.id+'/publish',{revision:flow.revision});
    const order='work-orders/'+first.work_order_id;
    const selected=await admin('GET',order,undefined,applicant);
    assert.equal(selected.state,'assigned');
    await admin('POST',order+'/decide',{revision:selected.revision,conclusion:'approved'},applicant,{status:404});
    await admin('POST',order+'/decide',{revision:selected.revision,conclusion:'approved',amount:'999'},reviewer,{status:400});

    // Lose a successful Client response after the ledger transaction committed.
    let lost=0;
    function dropAck(req,res) {
        if(req.url!=='/internal/v1/credit-grant-orders/execute') return;
        const end=res.end;
        res.end=function(...args){
            if(res.statusCode!==200 || lost) return end.apply(this,args);
            lost++; res.destroy();
        };
    }
    f.reviewClient.internal.prependListener('request',dropAck);
    let uncertain;
    try{uncertain=await admin('POST',order+'/decide',{revision:selected.revision,conclusion:'approved'},reviewer);}
    finally{f.reviewClient.internal.off('request',dropAck);}
    assert.equal(lost,1);assert.equal(uncertain.state,'unknown');
    assert.equal((await wallet()).balance,1000001);
    const completed=await admin('POST',order+'/reconcile',{revision:uncertain.revision},reviewer);
    assert.equal(completed.state,'completed');assert.ok(completed.result.entry_id);
    assert.equal(completed.result.reviewer_id,'reviewer');
    const ledger = (await admin('GET','billing?account_id='+account)).ledger.items;
    assert.equal(ledger.length,1);
    assert.equal(String(ledger[0].id),String(completed.result.entry_id));
    assert.equal(ledger[0].operation_id,'adjust:admin-credit-order:'+first.work_order_id);
    assert.equal(ledger[0].amount,1000001);
    assert.equal(ledger[0].metadata.order_id,first.work_order_id);
    assert.equal(ledger[0].metadata.applicant_id,'grant-operator');
    const repeats=await Promise.all(Array.from({length:4},()=>
        admin('POST',order+'/decide',{revision:selected.revision,conclusion:'approved'},reviewer,{status:409})));
    assert.equal(repeats.length,4);
    assert.equal((await wallet()).balance,1000001);
    assert.equal((await admin('GET','billing?account_id='+account)).ledger.items.length,1);
    const next=await submit(randomUUID());
    const nextPath='work-orders/'+next.work_order_id;
    const pending=await admin('GET',nextPath,undefined,reviewer);
    const rejected=await admin('POST',nextPath+'/decide',{revision:pending.revision,conclusion:'rejected',reason:'无需补发'},reviewer);
    assert.equal(rejected.conclusion,'rejected');assert.equal(rejected.state,'completed');
    assert.equal((await wallet()).balance,1000001);

    // Race the first decision with the same valid revision and distinct request keys.
    const racing=await submit(randomUUID());
    const racingPath='work-orders/'+racing.work_order_id;
    const racingOrder=await admin('GET',racingPath,undefined,reviewer);
    const responses=await Promise.all(Array.from({length:4},()=>fetch(
        f.adminBase+'/admin/v1/product/'+racingPath+'/decide',{
            method:'POST',headers:{Authorization:'Bearer '+reviewer,Origin:f.adminBase,
                'Content-Type':'application/json','Idempotency-Key':randomUUID()},
            body:JSON.stringify({revision:racingOrder.revision,conclusion:'approved'}),
        })));
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,409,409,409]);
    const winner=await responses.find(r=>r.status===200).json();
    assert.equal(winner.data.state,'completed');
    const raced=await admin('GET','billing?account_id='+account);
    assert.equal(raced.wallet.balance,2000002);
    const racedEntries=raced.ledger.items.filter(e=>e.metadata.order_id===racing.work_order_id);
    assert.equal(racedEntries.length,1);
    assert.equal(String(racedEntries[0].id),String(winner.data.result.entry_id));
    assert.equal(racedEntries[0].amount,1000001);

    const exactPath='billing?account_id='+account+'&limit=1&ledger_entry_id='+completed.result.entry_id;
    const historical=await admin('GET',exactPath);
    assert.equal(historical.ledger.items.length,1);
    assert.equal(String(historical.ledger.items[0].id),String(completed.result.entry_id));
    const {account_id:otherAccount}=await f.account('bob');
    const mismatch=await admin('GET','billing?account_id='+otherAccount+'&ledger_entry_id='+completed.result.entry_id);
    assert.deepEqual(mismatch.ledger.items,[]);
    for(const invalid of ['0','-1','1.5','abc','9223372036854775808'])
        await admin('GET','billing?account_id='+account+'&ledger_entry_id='+invalid,undefined,'root',{status:400});
    await admin('GET',exactPath,undefined,'test-foreign-reviewer',{status:404});

    // An applicant who already is an assigned reviewer may review their own request.
    const draft=await admin('GET','workflows');
    const row=draft.items.find(item=>item.id===flow.id);
    const changed=await admin('POST','workflows/'+flow.id+'/draft',{revision:row.revision,config:{...row.draft,reviewers:['operator-root']}});
    await admin('POST','workflows/'+flow.id+'/publish',{revision:changed.revision});
    const own=await submit(randomUUID(),{actor:'root'});
    const ownPath='work-orders/'+own.work_order_id;
    const ownOrder=await admin('GET',ownPath);
    const done=await admin('POST',ownPath+'/decide',{revision:ownOrder.revision,conclusion:'approved'});
    assert.equal(done.state,'completed');assert.equal(done.result.applicant_id,done.result.reviewer_id);
    assert.equal((await wallet()).balance,3000003);
});
