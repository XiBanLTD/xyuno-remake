import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { endpointFixture } from '../helpers/endpoint-fixture.mjs';

test('published workflows enforce assignments, isolate tenants and apply decisions through Client',async t=>{
    assert.equal(process.env.XYUNO_SPLIT_ENDPOINTS,'1');
    const tenant='tenant-a',token=randomUUID();
    const f=await endpointFixture(t,'workflows',{caseArchive:true,separateAdminDatabase:true,
        generationSubmissionTokens:{[tenant]:token},upstreamHandler(req,res){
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
    const orderFor=async id=>(await call('GET','work-orders')).items.find(o=>o.case_id===id);
    const generationRow=await submit('generated-case',{input_text:'输入',generated_text:'仅本人收件'});
    const initial=await orderFor(generationRow.id);
    assert.ok(initial);assert.equal(initial.approved_at,null);assert.equal(initial.state,'available');assert.equal(initial.display_title,'输入');
    assert.equal((await call('GET','work-orders/'+initial.id)).evidence.generated_text,'仅本人收件');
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
    const newConfig={...generation.published,reviewers:['operator-root'],checks:[{...checks[0],title:'新版校验名称'}]};
    const draft=await call('POST','workflows/'+generation.id+'/draft',{revision:generation.revision,config:newConfig});
    await call('POST','workflows/'+generation.id+'/publish',{revision:draft.revision});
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
    const checked=await call('POST','work-orders/'+owned.id+'/reconcile',{revision:uncertain.revision},{actor:'manager-readonly'});
    assert.equal(checked.state,'unknown','A different manager may check receipts but cannot send the command.');
    const done=await call('POST','work-orders/'+owned.id+'/reconcile',{revision:uncertain.revision},{actor});
    assert.equal(done.state,'completed',done.error);assert.equal(done.action,'release');
    assert.equal((await call('POST','work-orders/'+owned.id+'/decide',send,{actor,key})).state,'completed');
    assert.deepEqual((await f.call('GET','/api/v1/me/generated-results')).items.map(x=>x.generated_text),['仅本人收件']);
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
    const reportFlow=await create('report',['operator-root'],['none','hide','suspend']);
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
    await call('POST','workflows',{...autoFlow,tenant_id:'tenant-b'});
    assert.equal((await call('GET','workflows?limit=1')).create_tenant_id,null);
    await call('POST','workflows',autoFlow,{status:400,code:'workflow_scope_required'});
    assert.equal((await call('POST','workflows',autoFlow,{key:autoKey})).id,autoDraft.id);
    assert.equal((await call('GET','workflows',undefined,{actor:'manager-readonly'})).create_tenant_id,tenant);
    await call('POST','workflows',{...autoFlow,tenant_id:'tenant-b'},{actor:'manager-readonly',status:403,code:'permission_denied'});
});
