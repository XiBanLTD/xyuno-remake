import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { endpointFixture } from '../helpers/endpoint-fixture.mjs';

test('published workflows enforce assignments, isolate tenants and apply decisions through Client',async t=>{
    assert.equal(process.env.XYUNO_SPLIT_ENDPOINTS,'1');
    const tenant='tenant-a',token=randomUUID(),nodeB=randomUUID(),otherTenant=randomUUID();
    const f=await endpointFixture(t,'workflows',{caseArchive:true,separateAdminDatabase:true,secondAdminPeer:true,
        generationSubmissionTokens:{[tenant]:{nodeA:token,nodeB},'tenant-b':otherTenant},upstreamHandler(req,res){
            let data;
            if(req.url==='/api/admin-users/tenant-a' && req.headers.authorization==='Bearer mk-root-fixture')
                data={id:tenant,role:'admin',disabled:false};
            if(req.url==='/api/bootstrap' && req.headers.authorization==='Bearer other-operator')
                data={principal:{id:'other',role:'admin',tenant_id:'tenant-b'}};
            if(req.url==='/api/bootstrap' && req.headers.authorization==='Bearer manager-readonly')
                data={principal:{id:'manager',role:'admin',tenant_id:tenant,permissions:['product.workflow.manage']}};
            if(!data)return false;
            res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data));return true;
        }});
    const call=(method,path,body,options={})=>f.call(method,'/admin/v1/product/'+path,body,{actor:'root',...options});
    const create=async(source,reviewers,actions,checks=[])=>{
        const config={name:source,reviewers,actions,reasons:['复核'],checks},key=randomUUID();
        const b={tenant_id:tenant,source,domain:['creator','report'].includes(source)?source:'review',config};
        const flow=await call('POST','workflows',b,{key});
        assert.equal((await call('POST','workflows',b,{key})).id,flow.id);
        await call('POST','workflows',{...b,config:{...config,name:'other'}},{key,status:409,code:'idempotency_conflict'});
        return call('POST','workflows/'+flow.id+'/publish',{revision:flow.revision});
    };
    const autoFlow={domain:'support',source:'support',config:{name:'自动归属',reviewers:[],actions:['resolve'],reasons:[]}};
    assert.equal((await call('GET','workflows')).create_tenant_id,null);
    await call('POST','workflows',autoFlow,{status:400,code:'workflow_scope_required'});
    const checks=[
        {id:'content',title:'核对原文',description:'查看原始材料',required:true},
        {id:'images',title:'核对图片',description:'核对已提供的图片',required:true},
        {id:'extra',title:'补充资料',description:'',required:false},
    ];
    const generation=await create('generation',['operator-root',tenant],['release'],checks);
    assert.equal((await call('GET','workflows')).create_tenant_id,tenant);
    const autoKey=randomUUID();
    const autoDraft=await call('POST','workflows',autoFlow,{key:autoKey});
    assert.equal(autoDraft.tenant_id,tenant);
    const person=await f.account('alice');
    async function submit(source_id,material,version=1){
        const resp=await fetch(f.reviewPeer.origin+'/internal/v1/generation-reviews',{method:'POST',
            headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
            body:JSON.stringify({tenant_id:tenant,account_id:person.account_id,source_id,source_version:version,...material})});
        const payload=await resp.json();assert.equal(resp.status,200,JSON.stringify(payload));return payload.data;
    }
    async function lookup(ids,credential=nodeB,status=200){
        const resp=await fetch(f.secondClientOrigin+'/internal/v1/generation-reviews/lookup',{method:'POST',
            headers:{Authorization:'Bearer '+credential,'Content-Type':'application/json'},body:JSON.stringify({ids})});
        const payload=await resp.json();
        assert.equal(resp.status,status,JSON.stringify(payload));
        assert.equal(resp.headers.get('cache-control'),'no-store');
        return payload.data;
    }
    async function notifications(ids,acknowledge=[],credential=nodeB,status=200,dropResponse=false){
        const resp=await fetch(f.secondClientOrigin+'/internal/v1/generation-reviews/result-notifications',{method:'POST',
            headers:{Authorization:'Bearer '+credential,'Content-Type':'application/json'},body:JSON.stringify({ids,acknowledge})});
        if(dropResponse) {
            assert.equal(resp.status,200);
            await resp.body.cancel();
            return;
        }
        const payload=await resp.json();
        assert.equal(resp.status,status,JSON.stringify(payload));
        if(status===200) assert.equal(resp.headers.get('cache-control'),'no-store');
        return payload.data;
    }
    const orderFor=async id=>(await call('GET','work-orders')).items.find(o=>o.case_id===id);
    const generationRow=await submit('generated-case',{input_text:'输入',generated_text:'仅本人收件'});
    assert.deepEqual(await notifications([generationRow.id]),{items:[]});
    const pending=(await lookup([generationRow.id])).items[0];
    assert.deepEqual(pending,{id:generationRow.id,attempt_id:generationRow.attempt_id,snapshot_digest:generationRow.snapshot_digest,
        source_id:'generated-case',source_version:1,status:'pending',decision:null,
        execution:{status:'not_started',applied_at:null},validity:{status:'valid',invalidated_at:null}});
    const initial=await orderFor(generationRow.id);
    assert.ok(initial);assert.equal(initial.approved_at,null);assert.equal(initial.state,'available');assert.equal(initial.display_title,'输入');
    const generationOrder = await call('GET','work-orders/'+initial.id);
    assert.equal(generationOrder.evidence.generated_text,'仅本人收件');
    const now = new Date().toISOString();
    const screening = await fetch(f.archiveOrigin+'/internal/v1/case-events',{method:'POST',
        headers:{Authorization:'Bearer '+f.archivePeer.token,'Content-Type':'application/json'},
        body:JSON.stringify({
            event_id:'routing:'+randomUUID(),domain:'review',case_id:generationRow.id,attempt_id:generationRow.attempt_id,
            version:'1',tenant_id:tenant,account_id:person.account_id,status:'pending',submitted_at:now,recorded_at:now,
            evidence:{},outcome:{},ai_evidence:{moderation:{
                schema_version:1,frozen_digest:generationOrder.frozen_digest,policy_version:'test-c14',
                assessments:[{level:'R1',categories:['political']},{level:'R0',categories:[]}],
            }},
        }),
    });
    assert.equal(screening.status,200);
    assert.equal((await call('GET','work-orders/'+initial.id)).ai_evidence[0].routing.action,'await_final_review');
    assert.equal((await f.call('GET','/api/v1/me/generated-results')).items.length,0);
    await call('GET','work-orders/'+initial.id,undefined,{actor:'other-operator',status:404});
    await call('POST','reviews/'+generationRow.id+'/decision',{status:'approved',action:'release'},{status:409,code:'workflow_decision_required'});
    const workbench=actor=>call('GET','work-orders/workbench',undefined,{actor});
    const waitingBoard=await workbench('dealer');
    assert.equal(waitingBoard.available_count,1);
    assert.equal(waitingBoard.available[0].id,initial.id);
    assert.equal(waitingBoard.mine_count,0);
    assert.equal((await workbench('other-operator')).available_count,0);
    const day=offset=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date(Date.now()+offset*86400000));
    const ranged=await call('GET',`work-orders/workbench/trend?from=${day(-30)}&to=${day(-1)}`,undefined,{actor:'dealer'});
    assert.equal(ranged.trend.length,30);assert.equal(ranged.trend.at(-1).day,day(-1));
    assert.deepEqual(ranged.trend.slice(-7),waitingBoard.trend);
    await call('GET',`work-orders/workbench/trend?from=${day(-32)}&to=${day(-1)}`,undefined,{actor:'dealer',status:400,code:'invalid_range'});
    await call('GET',`work-orders/workbench/trend?from=${day(-1)}&to=${day(0)}`,undefined,{actor:'dealer',status:400,code:'invalid_range'});
    // Processing windows: validated on the flow, frozen in the order config, reported through queues only.
    await call('POST','workflows/'+generation.id+'/draft',{revision:generation.revision,config:{...generation.published,sla_hours:0}},{status:400,code:'invalid_sla'});
    await call('POST','workflows/'+generation.id+'/draft',{revision:generation.revision,config:{...generation.published,sla_hours:1.5}},{status:400,code:'invalid_sla'});
    {
        const slaDb=f.adminServer.business.db;
        const {rows:[original]}=await slaDb.query('SELECT config,created_at,state,revision FROM business_archive.work_orders WHERE id=$1',[initial.id]);
        const place=hours=>slaDb.query(`UPDATE business_archive.work_orders SET config=config||'{"sla_hours":10}',created_at=now()-make_interval(hours=>$2) WHERE id=$1`,[initial.id,hours]);
        const inQueue=async queue=>(await call('GET','work-orders?limit=100&queue='+queue,undefined,{actor:'root'})).items.some(o=>o.id===initial.id);
        await place(5);
        assert.equal(await inQueue('due_soon'),false);assert.equal(await inQueue('overdue'),false);
        await place(9);
        assert.equal(await inQueue('due_soon'),true);assert.equal(await inQueue('overdue'),false);
        const due=(await call('GET','work-orders/'+initial.id,undefined,{actor:'root'})).due_at;
        assert.ok(Math.abs(Date.parse(due)-Date.now()-3600000)<60000,due);
        await place(11);
        assert.equal(await inQueue('overdue'),true);assert.equal(await inQueue('due_soon'),false);
        const {counts}=await call('GET','work-orders/counts',undefined,{actor:'root'});
        assert.equal(counts.overdue,(await call('GET','work-orders?limit=100&queue=overdue',undefined,{actor:'root'})).items.length);
        const after=(await slaDb.query('SELECT state,revision FROM business_archive.work_orders WHERE id=$1',[initial.id])).rows[0];
        assert.deepEqual(after,{state:original.state,revision:original.revision},'Overdue never changes the order');
        await slaDb.query('UPDATE business_archive.work_orders SET config=$2,created_at=$3 WHERE id=$1',[initial.id,original.config,original.created_at]);
        assert.equal((await call('GET','work-orders/'+initial.id,undefined,{actor:'root'})).due_at,null);
    }
    const newConfig={...generation.published,reviewers:['operator-root'],checks:[{...checks[0],title:'新版校验名称'}],sla_hours:48};
    const draft=await call('POST','workflows/'+generation.id+'/draft',{revision:generation.revision,config:newConfig});
    assert.equal((await call('POST','workflows/'+generation.id+'/publish',{revision:draft.revision})).published.sla_hours,48);
    assert.equal((await call('GET','work-orders/'+initial.id)).version,1);
    const contender=async actor=>{
        const res=await fetch(f.adminBase+'/admin/v1/product/work-orders/'+initial.id+'/claim',{method:'POST',
            headers:{Authorization:'Bearer '+f.token(actor),'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:JSON.stringify({revision:initial.revision})});
        return {actor,status:res.status};
    };
    const claims=await Promise.all(['root','dealer'].map(contender));
    assert.deepEqual(claims.map(c=>c.status).sort(),[200,409]);
    const owned=await call('GET','work-orders/'+initial.id);
    const winner=claims.find(c=>c.status===200).actor;
    const actor=winner==='root'?'dealer':'root',assignee=actor==='root'?'operator-root':tenant;
    const assigned=await call('POST','work-orders/'+owned.id+'/assign',{revision:owned.revision,assignee,reason:'交接'});
    await call('POST','work-orders/'+owned.id+'/decide',{revision:assigned.revision,conclusion:'approved'},{actor:winner,status:403});
    const checkPath='work-orders/'+owned.id+'/check', decisionPath='work-orders/'+owned.id+'/decide';
    const checkBody={revision:assigned.revision,check_id:'content'},checkKey=randomUUID();
    assert.deepEqual(assigned.config.checks,checks,'Work order keeps its original checklist after a template update');
    await call('POST',decisionPath,{revision:assigned.revision,conclusion:'approved'},{actor,status:400,code:'checks_incomplete'});
    await call('POST',checkPath,checkBody,{actor:winner,status:403});
    await call('POST',checkPath,checkBody,{actor:'other-operator',status:404});
    const firstCheck=await call('POST',checkPath,checkBody,{actor,key:checkKey});
    assert.equal((await call('POST',checkPath,checkBody,{actor,key:checkKey})).revision,firstCheck.revision);
    assert.deepEqual(firstCheck.history.filter(e=>e.event==='check').map(e=>[e.check_id,e.actor,!!Date.parse(e.at)]),[['content',assignee,true]]);
    await call('POST',checkPath,{revision:assigned.revision,check_id:'images'},{actor,status:409,code:'revision_conflict'});
    await call('POST',decisionPath,{revision:firstCheck.revision,conclusion:'approved'},{actor,status:400,code:'checks_incomplete'});
    const secondCheck=await call('POST',checkPath,{revision:firstCheck.revision,check_id:'images'},{actor});
    const finding={revision:secondCheck.revision,check_id:'extra',outcome:'issue',reason:'附件不完整'},issueKey=randomUUID();
    await call('POST',checkPath,{...finding,reason:'  '},{actor,status:400});
    const flagged=await call('POST',checkPath,finding,{actor,key:issueKey});
    assert.equal((await call('POST',checkPath,finding,{actor,key:issueKey})).revision,flagged.revision);
    await call('POST',decisionPath,{revision:flagged.revision,conclusion:'approved'},{actor,status:400,code:'checks_have_issues'});
    const resolved=await call('POST',checkPath,{revision:flagged.revision,check_id:'extra'},{actor});
    assert.deepEqual(resolved.history.filter(e=>e.check_id==='extra').map(e=>[e.event,e.reason,e.actor,!!Date.parse(e.at)]),
        [['check_issue','附件不完整',assignee,true],['check_resolved',undefined,assignee,true]]);
    const send={revision:resolved.revision,conclusion:'approved',reason:'已核对'},key=randomUUID();
    // Simulate loss of the internal command channel after the Business decision is durably recorded.
    const originalOrigin=f.reviewPeer.origin;
    f.reviewPeer.origin='http://127.0.0.1:1';
    let uncertain;
    try { uncertain=await call('POST','work-orders/'+owned.id+'/decide',send,{actor,key}); }
    finally { f.reviewPeer.origin=originalOrigin; }
    assert.equal(uncertain.state,'unknown');assert.equal(uncertain.conclusion,'approved');
    const decided=(await lookup([generationRow.id])).items[0];
    assert.deepEqual(decided,{...pending,decision:{status:'approved'},execution:{status:'unknown',applied_at:null}});
    assert.equal((await f.call('GET','/api/v1/me/generated-results')).items.length,0);
    assert.equal((await call('GET','work-orders/summary')).team.generation,0);
    assert.equal((await call('GET','work-orders/summary')).exception,1);
    const exceptionBoard=await workbench(actor);
    assert.equal(exceptionBoard.messages[0].event,'unknown');
    assert.equal(exceptionBoard.recent[0].event,'decide');
    assert.equal(exceptionBoard.recent[0].conclusion,'approved');
    assert.ok(exceptionBoard.messages.some(m=>m.event==='transferred_in'));
    assert.ok((await workbench(winner)).messages.some(m=>m.event==='transferred_out'));
    assert.ok(!(await workbench(winner)).recent.some(m=>m.event==='decide'));
    assert.deepEqual((await workbench('other-operator')).messages,[]);
    // Read marks persist per actor, only cover visible notices, and repeat without effect.
    assert.ok(exceptionBoard.messages.every(m=>m.read===false));
    assert.equal(exceptionBoard.unread_count,exceptionBoard.messages.length);
    const noticePage=await call('GET','work-orders/notices?limit=1',undefined,{actor});
    assert.equal(noticePage.items.length,1);assert.ok(noticePage.next_cursor);
    assert.deepEqual(noticePage.items[0],{...exceptionBoard.messages[0],at:noticePage.items[0].at});
    const allNotices=[...noticePage.items];
    for(let cursor=noticePage.next_cursor;cursor;){
        const next=await call('GET','work-orders/notices?limit=1&cursor='+cursor,undefined,{actor});
        allNotices.push(...next.items);cursor=next.next_cursor;
    }
    assert.equal(allNotices.length,exceptionBoard.unread_count);
    assert.equal(new Set(allNotices.map(n=>JSON.stringify([n.order_id,n.event,n.at]))).size,allNotices.length);
    const firstNotice=allNotices[0],noticeKey={order_id:firstNotice.order_id,event:firstNotice.event,at:firstNotice.at};
    assert.deepEqual(await call('POST','work-orders/notices/read',{items:[noticeKey]},{actor:'other-operator'}),{marked:0});
    assert.deepEqual(await call('POST','work-orders/notices/read',{items:[noticeKey]},{actor}),{marked:1});
    assert.deepEqual(await call('POST','work-orders/notices/read',{items:[noticeKey]},{actor}),{marked:0});
    const markedBoard=await workbench(actor);
    assert.equal(markedBoard.messages.find(m=>m.order_id===firstNotice.order_id&&m.event===firstNotice.event&&m.at===firstNotice.at)?.read,true);
    assert.equal(markedBoard.unread_count,exceptionBoard.unread_count-1);
    assert.equal((await workbench(winner)).messages.filter(m=>m.read).length,0);
    assert.equal((await call('GET','work-orders/notices?unread=1&limit=100',undefined,{actor})).items.length,exceptionBoard.unread_count-1);
    const oldestNotice=allNotices.at(-1);
    await call('POST','work-orders/notices/read',{before:oldestNotice.at},{actor});
    assert.equal((await workbench(actor)).unread_count,exceptionBoard.unread_count-1-(allNotices.length>1?1:0));
    await call('POST','work-orders/notices/read',{before:new Date().toISOString()},{actor});
    assert.equal((await workbench(actor)).unread_count,0);
    await call('POST','work-orders/notices/read',{items:[noticeKey],before:oldestNotice.at},{actor,status:400,code:'invalid_request'});
    await call('POST','work-orders/notices/read',{items:[{...noticeKey,event:'claim'}]},{actor,status:400});
    await call('GET','work-orders/notices?cursor=bogus',undefined,{actor,status:400,code:'invalid_pagination'});
    const unknownNotices=(await call('GET','work-orders/notices?limit=100&event=unknown',undefined,{actor})).items;
    assert.equal(unknownNotices.length,allNotices.filter(n=>n.event==='unknown').length);
    assert.ok(unknownNotices.length && unknownNotices.every(n=>n.event==='unknown'));
    assert.deepEqual((await call('GET','work-orders/notices?limit=100&q='+firstNotice.order_id.slice(0,8).toUpperCase(),undefined,{actor})).items.map(n=>n.order_id).filter((id,i,all)=>all.indexOf(id)===i),[firstNotice.order_id]);
    await call('GET','work-orders/notices?event=claim',undefined,{actor,status:400});
    {
        const readsDb=f.adminServer.business.db,count=async()=>(await readsDb.query('SELECT count(*)::int n FROM business_archive.work_order_notice_reads')).rows[0].n;
        const before=await count();
        await readsDb.query("UPDATE business_archive.work_order_notice_reads SET read_at=now()-interval '181 days' WHERE order_id=$1",[firstNotice.order_id]);
        const {PgWorkflowStore}=await import('../../src/data/cases/workflows.js');
        const purged=await new PgWorkflowStore(readsDb).purgeNoticeReads(180);
        assert.ok(purged>=1);assert.equal(await count(),before-purged);
    }
    const checked=await call('POST','work-orders/'+owned.id+'/reconcile',{revision:uncertain.revision},{actor:'manager-readonly'});
    assert.equal(checked.state,'unknown','A different manager may check receipts but cannot send the command.');
    const done=await call('POST','work-orders/'+owned.id+'/reconcile',{revision:uncertain.revision},{actor});
    assert.equal(done.state,'completed',done.error);assert.equal(done.action,'release');
    const completed=(await lookup([generationRow.id])).items[0];
    assert.ok(Date.parse(completed.execution.applied_at));
    assert.deepEqual(completed,{...decided,status:'approved',execution:{status:'applied',applied_at:completed.execution.applied_at}});
    const watched=[generationRow.id];
    const firstPoll=await notifications(watched);
    assert.ok(firstPoll.items.length>=2);
    assert.equal(new Set(firstPoll.items.map(item=>item.event_id)).size,firstPoll.items.length);
    assert.ok(firstPoll.items.every(item=>item.case_id===generationRow.id && item.attempt_id===generationRow.attempt_id));
    // A lost response leaves the same IDs available. Lookup by the submitted ID works without that response.
    await notifications(watched,[],nodeB,200,true);
    assert.deepEqual(await notifications(watched),firstPoll);
    assert.deepEqual((await lookup(watched)).items,[completed]);
    const eventIds=firstPoll.items.map(item=>item.event_id);
    assert.deepEqual(await notifications(watched,eventIds,otherTenant),{items:[]});
    assert.deepEqual(await notifications(watched),firstPoll);
    await notifications(watched,[...eventIds,eventIds[0]],nodeB,200,true);
    assert.deepEqual(await notifications(watched,eventIds),{items:[]},'lost ACK response is safe to retry');
    assert.deepEqual(await notifications(watched,[],token),firstPoll,'node B acknowledgment cannot affect A');
    await notifications(watched,[],f.archivePeer.token,401);
    const notificationDb=f.adminServer.business.db;
    const durableReceipts=await notificationDb.query('SELECT event_id,node_id FROM business_archive.generation_result_receipts');
    assert.equal(durableReceipts.rows.length,eventIds.length);
    assert.ok(durableReceipts.rows.every(receipt=>receipt.node_id==='nodeB' && eventIds.includes(receipt.event_id)));
    await assert.rejects(notificationDb.transaction(async tx=>{
        await tx.query('ALTER TABLE business_archive.generation_result_outbox ADD CONSTRAINT test_reject_new_event CHECK (false) NOT VALID');
        await tx.query("UPDATE business_archive.work_orders SET state='unknown',revision=revision+1 WHERE id=$1",[done.id]);
    }),/test_reject_new_event/);
    assert.equal((await call('GET','work-orders/'+owned.id)).state,'completed');
    assert.deepEqual(await notifications(watched,[],token),firstPoll);
    const generatedEffects=await f.db.query("SELECT count(*)::int AS count FROM product_operations WHERE resource_id=$1",[generationRow.id]);
    assert.equal(generatedEffects.rows[0].count,1);
    assert.equal((await call('POST','work-orders/'+owned.id+'/decide',send,{actor,key})).state,'completed');
    const inbox=await f.call('GET','/api/v1/me/generated-results');
    assert.deepEqual(inbox.items.map(x=>x.generated_text),['仅本人收件']);
    // PG11: the inbox pages by (decided_at, id); the cursor after the only result returns nothing and a former id cursor is refused.
    assert.equal(inbox.next_cursor,null);
    assert.deepEqual((await f.call('GET','/api/v1/me/generated-results?cursor='+encodeURIComponent(inbox.end_cursor))).items,[]);
    await f.call('GET','/api/v1/me/generated-results?cursor='+generationRow.id,undefined,{status:400,code:'invalid_pagination'});
    for(const third of ['bob','carol']) assert.equal((await f.call('GET','/api/v1/me/generated-results',undefined,{actor:third})).items.length,0);
    // Put the check and decision history inside yesterday's Shanghai day, with a
    // synthetic next-midnight report decision to prove the upper bound is exclusive.
    const testDb=f.adminServer.business.db;
    await testDb.query(`UPDATE business_archive.work_orders SET history=(
        SELECT jsonb_agg(e || jsonb_build_object('at',d::timestamp AT TIME ZONE 'Asia/Shanghai') ORDER BY seq)
        FROM jsonb_array_elements(history) WITH ORDINALITY h(e,seq)
    ) || jsonb_build_array(jsonb_build_object('event','decide','actor',$2::text,'conclusion','upheld',
        'at',(d+1)::timestamp AT TIME ZONE 'Asia/Shanghai'))
        FROM (SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date - 1 AS d) day
        WHERE id=$1`,[owned.id,assignee]);
    const yesterday=(await workbench(actor)).yesterday;
    assert.deepEqual({...yesterday,date:undefined},{date:undefined,claimed:0,assigned:1,handled:1,
        reviewed:1,approved:1,rejected:0,upheld:0,dismissed:0});
    assert.equal((await workbench(winner)).yesterday.claimed,1);
    // Drill-down must select unique orders using the same Shanghai event day as the card.
    for (const queue of ['handled','reviewed']) {
        for (const sort of ['', '&sort=created_at:desc']) {
            const page=await call('GET',`work-orders?queue=${queue}&activity_date=${yesterday.date}&limit=1${sort}`,undefined,{actor});
            assert.deepEqual(page.items.map(row=>row.id),[owned.id]);
            assert.equal(page.next_cursor,null);
        }
        const other=await call('GET',`work-orders?queue=${queue}&activity_date=${yesterday.date}`,undefined,{actor:'other-operator'});
        assert.deepEqual(other.items,[]);
    }

    const crew=await call('GET','work-orders/workload?from='+yesterday.date+'&to='+yesterday.date,undefined,{actor:'root'});
    assert.equal(crew.range.from,yesterday.date);assert.equal(crew.days.length,1);
    assert.ok(crew.totals.handled>=yesterday.handled && crew.people.length>0);
    const crewPerson=crew.people.find(p=>p.handled>0);
    assert.equal((await call('GET','work-orders/workload/'+encodeURIComponent(crewPerson.admin_id)+'?from='+yesterday.date+'&to='+yesterday.date,undefined,{actor:'root'})).person.admin_id,crewPerson.admin_id);
    await call('GET','work-orders/workload/nobody-here',undefined,{actor:'root',status:404,code:'not_found'});
    await call('GET','work-orders/workload',undefined,{actor:'other-operator',status:403});
    await call('GET','work-orders/workload?from=2026-13-01',undefined,{actor:'root',status:400,code:'invalid_range'});
    const isolatedBoard=await workbench('other-operator');
    assert.equal(isolatedBoard.yesterday.handled,0);
    assert.ok(isolatedBoard.trend.every(point=>point.pending===0 && point.handled===0));
    // Carry a claim from before the window, then transfer ownership exactly at Shanghai midnight.
    // The decision and repeated checks remain on yesterday, scoped to their actual actor.
    await testDb.query(`UPDATE business_archive.work_orders SET history=(
        SELECT jsonb_agg(CASE e->>'event'
            WHEN 'received' THEN e || jsonb_build_object('at',(d-8)::timestamp AT TIME ZONE 'Asia/Shanghai')
            WHEN 'claim' THEN e || jsonb_build_object('at',(d-7)::timestamp AT TIME ZONE 'Asia/Shanghai')
            WHEN 'assign' THEN e || jsonb_build_object('at',(d-2)::timestamp AT TIME ZONE 'Asia/Shanghai')
            ELSE e END ORDER BY seq)
        FROM jsonb_array_elements(history) WITH ORDINALITY h(e,seq)
    ) FROM (SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date - 1 AS d) day
    WHERE id=$1`,[owned.id]);
    const board=await workbench(actor), priorOwner=await workbench(winner);
    assert.deepEqual(board.trend.map(p=>p.pending),[0,0,0,0,1,1,0]);
    assert.deepEqual(priorOwner.trend.map(p=>p.pending),[1,1,1,1,0,0,0]);
    assert.deepEqual(board.trend.map(p=>p.handled),[0,0,0,0,0,0,1]);
    assert.equal(board.trend.at(-1).day,board.yesterday.date);
    assert.equal(board.trend.at(-1).handled,board.yesterday.handled);
    const incomplete=await submit('missing',{});assert.equal((await orderFor(incomplete.id)).state,'insufficient');
    const second=await submit('generated-case',{input_text:'无输出'},2),w=await orderFor(second.id);
    assert.equal(w.state,'assigned');assert.equal(w.version,2);
    await call('POST','work-orders/'+w.id+'/decide',{revision:w.revision,conclusion:'approved'},{status:400,code:'missing_output'});
    assert.equal((await call('POST','work-orders/'+w.id+'/decide',{revision:w.revision,conclusion:'rejected',reason:'材料不足'})).state,'completed');
    const rejected=(await lookup([second.id])).items[0];
    assert.deepEqual(rejected.decision,{status:'rejected'});
    assert.equal(rejected.execution.status,'applied');
    const disabled=await call('POST','workflows/'+generation.id+'/disable',{revision:draft.revision+1});
    // The wire format has millisecond precision. Exercise the exact exclusive end without sleeping.
    const versionTimes=(await f.adminServer.business.db.query(`SELECT started_at,ended_at,
        started_at=date_trunc('milliseconds',started_at) AND ended_at=date_trunc('milliseconds',ended_at) AS aligned
        FROM business_archive.workflow_versions WHERE workflow_id=$1 AND version=2`,[generation.id])).rows[0];
    assert.equal(versionTimes.aligned,true);
    const boundaryId='boundary-'+randomUUID(),at=versionTimes.ended_at.toISOString();
    const receipt=await fetch(f.archiveOrigin+'/internal/v1/case-events',{method:'POST',
        headers:{Authorization:'Bearer '+f.archivePeer.token,'Content-Type':'application/json'},
        body:JSON.stringify({event_id:boundaryId,domain:'review',case_id:boundaryId,attempt_id:boundaryId,version:'1',tenant_id:tenant,
            account_id:person.account_id,status:'pending',submitted_at:at,recorded_at:at,evidence:{source:'generation',generated_text:'边界'},outcome:{}})});
    assert.equal(receipt.status,200);assert.equal((await orderFor(boundaryId)).state,'unconfigured');
    const waiting=await submit('waiting',{generated_text:'稍后处理'});assert.equal((await orderFor(waiting.id)).state,'unconfigured');
    await call('POST','workflows/'+generation.id+'/publish',{revision:disabled.revision});
    assert.equal((await orderFor(waiting.id)).state,'assigned');
    const nextWaiting=await submit('waiting',{generated_text:'新版本'},2);
    const missing='gen_'+'0'.repeat(64);
    const ids=[waiting.id,nextWaiting.id,generationRow.id,missing,waiting.id];
    const batch=await lookup(ids);
    assert.deepEqual(batch.items.map(row=>row.id),[waiting.id,nextWaiting.id,generationRow.id].sort());
    assert.deepEqual(batch.errors,[{id:missing,code:'not_found'}]);
    const cancelled=batch.items.find(row=>row.id===waiting.id);
    assert.equal(cancelled.status,'cancelled');
    assert.equal(cancelled.validity.status,'superseded');
    assert.ok(Date.parse(cancelled.validity.invalidated_at));
    assert.equal(cancelled.attempt_id,waiting.attempt_id);
    assert.equal(cancelled.snapshot_digest,waiting.snapshot_digest);
    assert.equal(batch.items.find(row=>row.id===nextWaiting.id).source_version,2);
    assert.deepEqual(await lookup([generationRow.id,missing],otherTenant),{items:[],
        errors:[generationRow.id,missing].sort().map(id=>({id,code:'not_found'}))});
    const distinctMissing=Array.from({length:99},(_,i)=>'gen_'+i.toString(16).padStart(64,'0'));
    const maxBatch=await lookup([generationRow.id,...distinctMissing]);
    assert.deepEqual(maxBatch.items,[completed]);
    assert.deepEqual(maxBatch.errors,distinctMissing.map(id=>({id,code:'not_found'})));
    await lookup(Array(101).fill(generationRow.id),nodeB,400);
    await lookup([generationRow.id,'invalid-id'],nodeB,400);
    const scopedCase=new URL('/internal/v1/case-results/review/'+nextWaiting.id,f.archiveOrigin);
    scopedCase.searchParams.set('attempt_id',nextWaiting.id);
    scopedCase.searchParams.set('tenant_id','tenant-b');
    const wrongTenant=await fetch(scopedCase,{headers:{Authorization:'Bearer '+f.archivePeer.token}});
    assert.equal(wrongTenant.status,404);
    assert.equal((await wrongTenant.json()).code,'case_not_found');
    const archiveOrigin=f.archivePeer.origin;
    f.archivePeer.origin='http://127.0.0.1:1';
    try {
        const partial=await lookup([generationRow.id,nextWaiting.id,missing]);
        assert.deepEqual(partial.errors,[{id:missing,code:'not_found'},{id:nextWaiting.id,code:'lookup_unavailable'}]
            .sort((a,b)=>a.id.localeCompare(b.id)));
        assert.deepEqual(partial.items.find(row=>row.id===generationRow.id),completed);
        assert.equal(partial.items.find(row=>row.id===nextWaiting.id).execution.status,'unconfirmed');
    } finally { f.archivePeer.origin=archiveOrigin; }
    const reportFlow=await create('report',['operator-root'],['none','hide','suspend','hide_suspend']);
    assert.equal(reportFlow.version,1);
    const creator=await f.call('POST','/api/v1/creator/applications',{statement:'申请开通创作者'});
    const pendingCreator=await orderFor(creator.id);
    assert.equal(pendingCreator.state,'unconfigured');
    const overview=async actor=>call('GET','work-orders/summary',undefined,{actor});
    let summary=await overview('root');
    assert.equal(summary.team.creator,1);assert.equal(summary.mine.creator,0);
    assert.equal((await call('GET','work-orders?queue=team&source=creator')).items.length,summary.team.creator);
    assert.equal((await overview('dealer')).team.creator,0,'A non-manager cannot see unconfigured applications');
    assert.equal((await overview('other-operator')).team.generation,0);
    await call('POST','creators/'+creator.id+'/decision',{status:'approved'},{status:409,code:'workflow_decision_required'});
    await create('creator',['operator-root'],['approve'],checks.slice(0,1));
    const creatorOrder=await orderFor(creator.id);
    assert.equal(creatorOrder.id,pendingCreator.id);
    summary=await overview('root');assert.equal(summary.mine.creator,1);assert.equal(summary.team.creator,1);
    assert.equal((await call('GET','work-orders?queue=mine&source=creator')).items.length,1);
    const creatorPath='work-orders/'+creatorOrder.id;
    await call('POST',creatorPath+'/decide',{revision:creatorOrder.revision,conclusion:'approved'},{status:400,code:'checks_incomplete'});
    const confirmed=await call('POST',creatorPath+'/check',{revision:creatorOrder.revision,check_id:'content'});
    const acceptedCreator=await call('POST',creatorPath+'/decide',{revision:confirmed.revision,conclusion:'approved'});
    assert.equal(acceptedCreator.state,'completed',acceptedCreator.error);
    assert.equal(acceptedCreator.approved_at,acceptedCreator.history.find(entry=>entry.event==='decide').at);
    assert.equal((await call('GET','creators/'+creator.id)).approved_at,acceptedCreator.approved_at);
    assert.equal((await call('GET','creators/'+creator.id)).status,'approved');
    assert.equal((await overview('root')).team.creator,0);
    // Queue counts follow the list's scope and filters exactly.
    for(const [actor,filter] of [['root',''],['root','&source=creator'],['root','&states=completed'],['dealer',''],['other-operator','']]){
        const {counts,as_of}=await call('GET','work-orders/counts?'+filter.slice(1),undefined,{actor});
        assert.ok(Date.parse(as_of));
        for(const queue of ['team','available','mine','exception','completed','handled','reviewed','unassigned']){
            if(!(queue in counts)) { assert.equal(queue,'unassigned');assert.notEqual(actor,'root');continue; }
            const listed=await call('GET','work-orders?limit=100&queue='+queue+filter,undefined,{actor});
            assert.equal(listed.next_cursor,null);
            assert.equal(counts[queue],listed.items.length,actor+' '+queue+filter);
        }
        assert.equal(counts.all,(await call('GET','work-orders?limit=100'+filter,undefined,{actor})).items.length);
    }
    assert.equal((await call('GET','work-orders/counts?source=creator',undefined,{actor:'root'})).counts.reviewed,1);
    await call('GET','work-orders/counts?tenant_id='+tenant,undefined,{actor:'other-operator',status:403,code:'permission_denied'});
    await call('GET','work-orders/counts?states=bogus',undefined,{actor:'root',status:400});
    const work=await f.call('POST','/api/v1/works',{kind:'character',name:'需审核',content:{identity:'角色',opening:'你好'}});
    await create('publication',['operator-root'],['publish']);
    const pub=await f.call('POST','/api/v1/publications',{work_id:work.id,visibility:'public'}),p=await orderFor(pub.review_id);
    assert.equal(p.display_title,'需审核');
    assert.equal((await call('GET','reviews/'+pub.review_id)).work_order_id,p.id);
    assert.equal((await call('GET','reviews')).items.find(row=>row.id===pub.review_id).work_order_id,p.id);
    await call('GET','reviews/'+pub.review_id,undefined,{actor:'dealer',status:404});
    await call('GET','reviews/'+pub.review_id+'/archive',undefined,{actor:'dealer',status:404});
    assert.ok(!(await call('GET','reviews',undefined,{actor:'dealer'})).items.some(row=>row.id===pub.review_id));
    const approved=await call('POST','work-orders/'+p.id+'/decide',{revision:p.revision,conclusion:'approved',age_rating:'general'});
    assert.equal(approved.state,'completed',approved.error);
    assert.equal(approved.approved_at,approved.history.find(entry=>entry.event==='decide').at);
    assert.equal((await call('GET','reviews/'+pub.review_id)).approved_at,approved.approved_at);
    assert.equal((await call('GET','reviews')).items.find(row=>row.id===pub.review_id).approved_at,approved.approved_at);
    assert.equal((await orderFor(pub.review_id)).approved_at,approved.approved_at);
    const visiblePublication=await call('GET','publications/'+pub.id);
    assert.equal(visiblePublication.work_order_id,p.id);
    assert.ok(!('published_review_id' in visiblePublication));
    assert.equal((await call('GET','publications')).items.find(row=>row.id===pub.id).work_order_id,p.id);
    assert.ok(!('work_order_id' in await call('GET','publications/'+pub.id,undefined,{actor:'dealer'})));
    const resubmission=await f.call('PATCH','/api/v1/publications/'+pub.id,{revision:visiblePublication.revision,visibility:'public'});
    const nextApproval=await orderFor(resubmission.review_id);
    assert.notEqual(nextApproval.id,p.id);
    assert.equal((await call('GET','publications/'+pub.id)).work_order_id,p.id,'A pending resubmission does not replace the published review');
    assert.equal((await call('POST','work-orders/'+nextApproval.id+'/decide',{revision:nextApproval.revision,conclusion:'approved'})).state,'completed');
    assert.equal((await call('GET','publications/'+pub.id)).work_order_id,nextApproval.id,'Republishing identical content binds the new review');
    const report=await f.call('POST','/api/v1/reports',{target_type:'publication',target_id:pub.id,reason:'举报材料'},{actor:'bob'});
    const r=await orderFor(report.id);assert.equal(r.display_title,'需审核');
    const result=await call('POST','work-orders/'+r.id+'/decide',{revision:r.revision,conclusion:'upheld',action:'hide',reason:'成立，下架'});
    assert.equal(result.state,'completed',result.error);assert.equal(result.conclusion,'upheld');
    assert.equal(result.approved_at,null);
    assert.equal((await call('GET','reports/'+report.id)).approved_at,null);
    assert.equal(result.result.action_results[0].target_id,pub.id);
    assert.equal((await call('GET','publications?status=withdrawn')).items.find(row=>row.id===pub.id).work_order_id,nextApproval.id);
    await f.call('GET','/api/v1/catalog/works/'+pub.id+'/view',undefined,{actor:'bob',status:404});
    const reporter=await f.account('bob');
    const accountState=async id=>(await f.db.query('SELECT product_status FROM accounts WHERE id=$1',[id])).rows[0].product_status;
    assert.equal(await accountState(person.account_id),'active');
    assert.equal(await accountState(reporter.account_id),'active');
    for (const conclusion of ['upheld','dismissed']) {
        const recorded=await f.call('POST','/api/v1/reports',{target_type:'account',target_id:person.account_id,reason:'仅记录'+conclusion},{actor:'bob'});
        const ro=await orderFor(recorded.id);
        const body={revision:ro.revision,conclusion,action:'none',reason:'人工记录'}, key=randomUUID();
        const done=await call('POST','work-orders/'+ro.id+'/decide',body,{key});
        assert.equal(done.state,'completed');
        assert.equal((await call('POST','work-orders/'+ro.id+'/decide',body,{key})).id,done.id);
        assert.equal(await accountState(person.account_id),'active');
        assert.equal(await accountState(reporter.account_id),'active');
    }
    const accountReport=await f.call('POST','/api/v1/reports',{target_type:'account',target_id:person.account_id,reason:'账号举报'},{actor:'bob'});
    const comboWork=await f.call('POST','/api/v1/works',{kind:'character',name:'组合处置',content:{identity:'角色',opening:'你好'}},{actor:'alice'});
    const comboAuthor=await f.account('alice');
    const comboPub=await f.call('POST','/api/v1/publications',{work_id:comboWork.id,visibility:'public'},{actor:'alice'});
    const co=await orderFor(comboPub.review_id);
    await call('POST','work-orders/'+co.id+'/decide',{revision:co.revision,conclusion:'approved'});
    const staleReport=await f.call('POST','/api/v1/reports',{target_type:'publication',target_id:comboPub.id,reason:'旧版本'},{actor:'bob'});
    const staleOrder=await orderFor(staleReport.id);
    const before=await f.call('GET','/api/v1/publications/'+comboPub.id,undefined,{actor:'alice'});
    await f.call('PATCH','/api/v1/publications/'+comboPub.id,{revision:before.revision,visibility:'public',refresh_content:true},{actor:'alice'});
    const staleResult=await call('POST','work-orders/'+staleOrder.id+'/decide',{revision:staleOrder.revision,conclusion:'upheld',action:'hide_suspend',reason:'旧版本不得处罚'});
    assert.notEqual(staleResult.state,'completed');
    const staleAuthority=(await f.db.query('SELECT status FROM product_reports WHERE id=$1',[staleReport.id])).rows[0];
    assert.equal(staleAuthority.status,'open');
    assert.equal((await f.db.query('SELECT moderation_status FROM shared_works WHERE id=$1',[comboPub.id])).rows[0].moderation_status,'approved');
    assert.equal(await accountState(comboAuthor.account_id),'active');
    await f.call('GET','/api/v1/catalog/works/'+comboPub.id+'/view',undefined,{actor:'bob'});
    const comboReport=await f.call('POST','/api/v1/reports',{target_type:'publication',target_id:comboPub.id,reason:'最新版本'},{actor:'bob'});
    const cro=await orderFor(comboReport.id),comboBody={revision:cro.revision,conclusion:'upheld',action:'hide_suspend',reason:'明确组合'},comboKey=randomUUID();
    await call('POST','work-orders/'+cro.id+'/decide',comboBody,{actor:'manager-readonly',status:403});
    const combo=await call('POST','work-orders/'+cro.id+'/decide',comboBody,{key:comboKey});
    assert.equal(combo.state,'completed',combo.error);
    assert.deepEqual(combo.result.action_results.map(x=>x.action),['hide','suspend']);
    assert.equal((await call('POST','work-orders/'+cro.id+'/decide',comboBody,{key:comboKey})).id,combo.id);
    await f.call('GET','/api/v1/catalog/works/'+comboPub.id+'/view',undefined,{actor:'bob',status:404});
    assert.equal((await f.db.query('SELECT moderation_status FROM shared_works WHERE id=$1',[comboPub.id])).rows[0].moderation_status,'taken_down');
    assert.equal((await f.db.query('SELECT status FROM product_reports WHERE id=$1',[comboReport.id])).rows[0].status,'resolved');
    assert.equal(await accountState(comboAuthor.account_id),'suspended');
    assert.equal(await accountState(reporter.account_id),'active');
    const ar=await orderFor(accountReport.id);
    await call('POST','work-orders/'+ar.id+'/decide',{revision:ar.revision,conclusion:'upheld',action:'suspend',reason:'停用被举报账号'},{actor:'other-operator',status:404});
    assert.equal(await accountState(person.account_id),'suspended');
    const suspended=await call('POST','work-orders/'+ar.id+'/decide',{revision:ar.revision,conclusion:'upheld',action:'suspend',reason:'停用被举报账号'});
    assert.equal(suspended.state,'completed',suspended.error);
    assert.equal(await accountState(person.account_id),'suspended');
    assert.equal(await accountState(reporter.account_id),'active','The reporter must never be suspended');
    assert.equal(suspended.result.action_results[0].target_id,person.account_id);
    await call('POST','workflows',{...autoFlow,tenant_id:'tenant-b'});
    assert.equal((await call('GET','workflows?limit=1')).create_tenant_id,null);
    await call('POST','workflows',autoFlow,{status:400,code:'workflow_scope_required'});
    assert.equal((await call('POST','workflows',autoFlow,{key:autoKey})).id,autoDraft.id);
    assert.equal((await call('GET','workflows',undefined,{actor:'manager-readonly'})).create_tenant_id,tenant);
    await call('POST','workflows',{...autoFlow,tenant_id:'tenant-b'},{actor:'manager-readonly',status:403,code:'permission_denied'});
});
