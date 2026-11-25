import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgUserSummaryStore} from '../../src/data/ingest/user-summaries.js';
import {UserSummaries} from '../../src/business/ingest/user-summaries.js';
import {UserSync,UserDataGone,type UserDataReader} from '../../src/business/ingest/user-sync.js';
import {registerUserSummaryIngest,userSummaryAdmin,userSummaryPath} from '../../src/api/ingest/user-summaries.js';
import {clientUserData,userDataPath} from '../../src/api/ingest/user-data-reader.js';
import {caseListener} from '../../src/api/cases/archive-listener.js';

const summary=(id:string,data:Record<string,unknown>={},extra:Record<string,unknown>={})=>({type:'account.summary',entity_id:id,data,...extra});
async function setup(t:test.TestContext){
    const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
    t.after(async()=>{await db.close();await pg.close();});
    await migrateCaseSchema(db);
    return {db,service:new UserSummaries(new PgUserSummaryStore(db))};
}
const shop={role:'dealer',tenant_id:'shop'},root={role:'superadmin',tenant_id:null};

test('a summary needs only the account ID; later posts merge, replays and stale revisions change nothing',async t=>{
    const {service}=await setup(t);
    assert.deepEqual(await service.receive([summary('a1')]),[{index:0,result:'accepted'}]);
    assert.deepEqual((await service.search(root,{})).items.map(i=>[i.account_id,i.tenant_id,i.display_name,i.revision]),[['a1',null,null,null]]);
    // Creation posts a few fields, a later login post only adds the login time: unmentioned fields stay.
    await service.receive([summary('a1',{tenant_id:'shop',display_name:'小明',status:'active',created_at:'2026-11-26T01:00:00Z'},{revision:1})]);
    await service.receive([summary('a1',{last_login_at:'2026-11-26T02:00:00+08:00'},{revision:'2'})]);
    const [row]=(await service.search(root,{})).items;
    assert.equal(row.display_name,'小明');assert.equal(row.tenant_id,'shop');assert.equal(row.revision,'2');
    assert.equal(row.last_login_at?.toISOString(),'2026-11-25T18:00:00.000Z');
    // The same revision again is a replay; an older one is stale; neither overwrites.
    assert.equal((await service.receive([summary('a1',{display_name:'覆盖'},{revision:2})]))[0].result,'duplicate');
    assert.equal((await service.receive([summary('a1',{display_name:'旧值'},{revision:1})]))[0].result,'stale');
    assert.equal((await service.search(root,{})).items[0].display_name,'小明');
    // An explicit null clears; an empty string is treated as empty too.
    await service.receive([summary('a1',{display_name:null,status:''},{revision:3})]);
    const cleared=(await service.search(root,{})).items[0];
    assert.equal(cleared.display_name,null);assert.equal(cleared.status,null);assert.equal(cleared.tenant_id,'shop');
});

test('bad items are rejected one by one without blocking the batch; dry run stores nothing',async t=>{
    const {service}=await setup(t);
    const results=await service.receive([summary('ok'),{type:'account.summary'},summary('x',{unknown:'1'}),summary('y',{created_at:'yesterday'}),
        {type:'other.thing',entity_id:'z'},summary('r',{},{revision:-1}),summary('s',{display_name:'x'.repeat(201)})]);
    assert.deepEqual(results.map(r=>[r.result,r.reason,r.field]),[
        ['accepted',undefined,undefined],['rejected','invalid_field','entity_id'],['rejected','invalid_field','data.unknown'],
        ['rejected','invalid_field','data.created_at'],['rejected','unsupported_type','type'],['rejected','invalid_field','revision'],
        ['rejected','invalid_field','data.display_name']]);
    assert.deepEqual((await service.receive([summary('dry')],true))[0],{index:0,result:'accepted'});
    assert.deepEqual((await service.search(root,{})).items.map(i=>i.account_id),['ok']);
    await assert.rejects(service.receive([]),{code:'invalid_request'});
    await assert.rejects(service.receive(Array.from({length:501},(_,i)=>summary('b'+i))),{code:'invalid_request'});
});

test('a deleted account disappears from search, loses its details and is only revived by a newer revision',async t=>{
    const {service,db}=await setup(t);
    await service.receive([summary('gone',{tenant_id:'shop',display_name:'待删除'},{revision:1})]);
    await service.receive([summary('gone',{},{revision:2,deleted:true})]);
    assert.deepEqual((await service.search(root,{})).items,[]);
    const {rows:[kept]}=await db.query('SELECT tenant_id,display_name,deleted FROM business_archive.client_accounts WHERE account_id=$1',['gone']);
    assert.deepEqual(kept,{tenant_id:null,display_name:null,deleted:true});
    assert.equal((await service.receive([summary('gone',{display_name:'迟到'},{revision:1})]))[0].result,'stale');
    assert.equal((await service.receive([summary('gone',{display_name:'无版本'})]))[0].result,'stale');
    assert.equal((await service.receive([summary('gone',{display_name:'重建',tenant_id:'shop'},{revision:3})]))[0].result,'accepted');
    assert.equal((await service.search(root,{})).items[0].display_name,'重建');
});

test('search is limited to the operator tenant, matches literally and pages without gaps',async t=>{
    const {service}=await setup(t);
    const batch=[];
    for(let i=0;i<7;i++) batch.push(summary('shop-'+i,{tenant_id:'shop',display_name:i===3?'100%_真':'用户'+i,status:i%2?'active':'suspended'}));
    batch.push(summary('other-1',{tenant_id:'other',display_name:'用户x'}),summary('nobody',{display_name:'无租户'}));
    await service.receive(batch);
    const seen:string[]=[];
    let cursor:string|undefined;
    do {
        const page=await service.search(shop,{limit:'3',...(cursor?{cursor}:{})});
        assert.ok(page.items.length<=3);seen.push(...page.items.map(i=>i.account_id));cursor=page.next_cursor??undefined;
    } while(cursor);
    assert.deepEqual([...seen].sort(),Array.from({length:7},(_,i)=>'shop-'+i));
    assert.equal(new Set(seen).size,7);
    assert.deepEqual((await service.search(shop,{q:'100%_'})).items.map(i=>i.account_id),['shop-3']);
    assert.deepEqual((await service.search(shop,{q:'%'})).items.map(i=>i.account_id),['shop-3']);
    assert.deepEqual((await service.search(shop,{status:'suspended'})).items.map(i=>i.account_id).sort(),['shop-0','shop-2','shop-4','shop-6']);
    // Accounts without a tenant, and other tenants, are only visible to the superadmin.
    assert.equal((await service.search(root,{})).items.length,9);
    assert.deepEqual((await service.search(root,{tenant_id:'other'})).items.map(i=>i.account_id),['other-1']);
    await assert.rejects(service.search(shop,{tenant_id:'other'}),{code:'permission_denied'});
    await assert.rejects(service.search({role:'admin',tenant_id:null},{}),{code:'tenant_required'});
    await assert.rejects(service.search(root,{limit:'0'}),{code:'invalid_limit'});
    await assert.rejects(service.search(root,{cursor:'garbage'}),{code:'invalid_cursor'});
    await assert.rejects(service.search(root,{mode:'deep'}),{code:'deep_search_unavailable'});
});

test('concurrent posts for one account keep the highest revision',async t=>{
    const {service}=await setup(t);
    await Promise.all(Array.from({length:12},(_,i)=>service.receive([summary('race',{display_name:'v'+(i+1)},{revision:i+1})])));
    const [row]=(await service.search(root,{})).items;
    assert.equal(row.revision,'12');assert.equal(row.display_name,'v12');
});

test('the internal listener authenticates the Client, accepts batches over HTTP and reports each item',async t=>{
    const {service}=await setup(t);
    const token='t'.repeat(32);
    const server=caseListener(token,async()=>{},app=>registerUserSummaryIngest(app,service,async()=>{}));
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>server.close());
    const post=async(body:unknown,auth=true,path='/internal/v1/ingest/entities')=>{
        const res=await fetch('http://127.0.0.1:'+(server.address() as {port:number}).port+path,{method:'POST',
            headers:{'content-type':'application/json',...(auth?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
        return {status:res.status,body:await res.json() as {code:string;data:{results:unknown[]}}};
    };
    assert.equal((await post({items:[summary('h1')]},false)).status,401);
    const ok=await post({items:[summary('h1',{display_name:'新用户',tenant_id:'shop'}),{type:'account.summary'}]});
    assert.equal(ok.status,200);
    assert.deepEqual(ok.body.data.results,[{index:0,result:'accepted'},{index:1,result:'rejected',reason:'invalid_field',field:'entity_id'}]);
    assert.equal((await post({items:[summary('h1',{display_name:'新用户'})]},true,'/internal/v1/ingest/entities?dry_run=1')).status,200);
    assert.equal((await post({items:'nope'})).status,400);
    assert.equal((await post({items:[summary('h2')],extra:1})).status,400);
    assert.deepEqual((await service.search(shop,{})).items.map(i=>i.account_id),['h1']);
    // Non-JSON bodies and oversized batches are refused as a whole.
    assert.equal((await post({items:Array.from({length:501},(_,i)=>summary('b'+i))})).status,400);
});

test('the operator search route is read-only, reserved for the summary list and passes the actor scope through',async t=>{
    const {service}=await setup(t);
    await service.receive([summary('own',{tenant_id:'shop',display_name:'本店'}),summary('foreign',{tenant_id:'other'})]);
    assert.ok(userSummaryPath.test('/admin/v1/product/user-summaries'));
    assert.ok(userSummaryPath.test('/admin/v1/product/user-summaries/'));
    assert.ok(!userSummaryPath.test('/admin/v1/product/accounts'));
    assert.equal(userSummaryPath.exec('/admin/v1/product/user-summaries/acc-1')?.[1],'acc-1');
    assert.ok(!userSummaryPath.test('/admin/v1/product/user-summaries/a/b'));
    const call=(method:string,query:string)=>userSummaryAdmin(service,{actor:shop as never,method,path:'/admin/v1/product/user-summaries',
        url:new URL('http://admin/admin/v1/product/user-summaries'+query),body:{},requestId:undefined});
    assert.deepEqual(((await call('GET','?q=本')) as {items:{account_id:string}[]}).items.map(i=>i.account_id),['own']);
    await assert.rejects(call('POST',''),{status:405});
    await assert.rejects(call('GET','?mode=deep'),{status:422,code:'deep_search_unavailable'});
    await assert.rejects(call('GET','?tenant_id=other'),{status:403});
});

const fullData=(id:string,extra:Record<string,unknown>={})=>({id,tenant_id:'shop',upstream_user_id:'u-'+id,display:{name:'名-'+id},product_status:'active',
    registration_source:'invitation',created_at:'2026-11-01T00:00:00Z',email:id+'@example.test',online_ms:62000,...extra});
const makeDue=(db:Database)=>db.query("UPDATE business_archive.client_accounts SET sync_next_at=clock_timestamp()-interval '1 second'");
async function syncSetup(t:test.TestContext,reader:UserDataReader,options={}){
    const base=await setup(t),store=new PgUserSummaryStore(base.db);
    return {...base,store,sync:new UserSync(store,reader,options)};
}

test('a posted summary makes the background sync copy the full data; pages then read it locally',async t=>{
    const reads:string[]=[];
    const {service,sync,db}=await syncSetup(t,{read:async id=>{reads.push(id);return fullData(id);}});
    await service.receive([summary('u1',{last_login_at:'2026-11-26T01:00:00Z'},{revision:1})]);
    assert.equal((await service.detail(root,'u1')).sync_state,'pending');
    assert.equal((await service.detail(root,'u1')).detail,null);
    assert.equal(await sync.tick(),1);
    const row=await service.detail(root,'u1');
    assert.deepEqual([row.sync_state,row.detail?.email,row.detail?.online_ms],['synced','u1@example.test',62000]);
    // Summary columns the Client did not post are filled from the full data, so local search finds the user.
    assert.deepEqual([row.tenant_id,row.display_name,row.status,row.upstream_user_id],['shop','名-u1','active','u-u1']);
    assert.deepEqual((await service.search(shop,{q:'名-u'})).items.map(i=>i.account_id),['u1']);
    // Nothing is read until a new request arrives; reading pages and searching never call the Client.
    await service.search(root,{});await service.detail(root,'u1');
    assert.equal(await sync.tick(),0);assert.deepEqual(reads,['u1']);
    // The 30 second debounce keeps a burst of posts from re-reading right away.
    await service.receive([summary('u1',{last_login_at:'2026-11-26T02:00:00Z'},{revision:2})]);
    assert.equal(await sync.tick(),0);assert.equal((await service.detail(root,'u1')).sync_state,'pending');
    await makeDue(db);
    assert.equal(await sync.tick(),1);assert.equal((await service.detail(root,'u1')).sync_state,'synced');
});

test('a request that arrives while the Client is being read stays pending',async t=>{
    let service!:UserSummaries;
    const {service:s,sync,db}=await syncSetup(t,{read:async id=>{
        await service.requestSync(id);
        return fullData(id);
    }});
    service=s;
    await service.receive([summary('busy')]);
    assert.equal(await sync.tick(),1);
    assert.equal((await service.detail(root,'busy')).sync_state,'pending');
    await makeDue(db);
    assert.equal(await sync.tick(),1);
});

test('failures back off and stop the round; a missing Client account is not retried; a new post resets',async t=>{
    let mode:'down'|'gone'|'ok'='down';const reads:string[]=[];
    const {service,sync,db,store}=await syncSetup(t,{read:async id=>{
        reads.push(id);
        if(mode==='down') throw new Error('socket closed');
        if(mode==='gone') throw new UserDataGone();
        return fullData(id);
    }},{concurrency:1});
    await service.receive(['f1','f2','f3'].map(id=>summary(id)));
    // The first failure ends the round so a down Client is not hammered with the rest.
    assert.equal(await sync.tick(),0);assert.equal(reads.length,1);
    const failed=(await service.search(root,{})).items.filter(i=>i.sync_state==='failed');
    assert.equal(failed.length,1);assert.equal(failed[0].sync_error,'socket closed');
    // The failed account backs off and the unread ones stay leased, so the next round does not touch the Client.
    assert.equal(await sync.tick(),0);assert.equal(reads.length,1);
    mode='ok';await makeDue(db);
    assert.equal(await sync.tick(),3);
    assert.ok((await service.search(root,{})).items.every(i=>i.sync_state==='synced'));
    mode='gone';
    await service.receive([summary('f1',{last_login_at:'2026-11-27T00:00:00Z'})]);
    await makeDue(db);
    assert.equal(await sync.tick(),0);
    const gone=await service.detail(root,'f1');
    assert.deepEqual([gone.sync_state,gone.sync_error],['failed','Client 中不存在该账号']);
    assert.ok(gone.detail,'the last good copy is kept');
    const before=reads.length;await makeDue(db);await sync.tick();assert.equal(reads.length,before,'no retry until a new request');
    mode='ok';await store.requestSync('f1');await makeDue(db);
    assert.equal(await sync.tick(),1);assert.equal((await service.detail(root,'f1')).sync_state,'synced');
});

test('stale copies are queued again, deleted accounts drop their copy and parallel claims never overlap',async t=>{
    const {service,sync,db,store}=await syncSetup(t,{read:async id=>fullData(id)});
    await service.receive(Array.from({length:6},(_,i)=>summary('c'+i)));
    const [first,second]=await Promise.all([store.claimSync(3),store.claimSync(3)]);
    assert.equal(new Set([...first,...second].map(j=>j.account_id)).size,6);
    await makeDue(db);
    assert.equal(await sync.tick(),6);
    assert.equal(await sync.tick(),0);
    await db.query("UPDATE business_archive.client_accounts SET synced_at=clock_timestamp()-interval '25 hours' WHERE account_id IN ('c0','c1')");
    assert.equal(await sync.tick(),2);
    await service.receive([summary('c0',{},{revision:5,deleted:true})]);
    const {rows:[gone]}=await db.query('SELECT detail,synced_at,sync_requested_at FROM business_archive.client_accounts WHERE account_id=$1',['c0']);
    assert.deepEqual(gone,{detail:null,synced_at:null,sync_requested_at:null});
    await assert.rejects(service.detail(root,'c0'),{code:'not_found'});
});

test('local detail follows the tenant scope and an operator command can name an account the Client has not posted yet',async t=>{
    const {service,sync}=await syncSetup(t,{read:async id=>fullData(id,id==='other-user'?{tenant_id:'other'}:{})});
    await service.requestSync('cmd-user');await service.requestSync('other-user');
    assert.equal(await sync.tick(),2);
    assert.equal((await service.detail(shop,'cmd-user')).detail?.id,'cmd-user');
    await assert.rejects(service.detail(shop,'other-user'),{code:'not_found'});
    assert.equal((await service.detail(root,'other-user')).tenant_id,'other');
    await assert.rejects(service.detail(shop,'missing'),{code:'not_found'});
    await assert.rejects(service.detail(shop,'bad id with spaces'),{code:'not_found'});
});

test('the Client reader asks for one account as the platform, maps a missing account and rejects another account\'s data',async t=>{
    const seen:{url:string;auth:string|undefined;actor:Record<string,unknown>}[]=[];
    const server=http.createServer((req,res)=>{
        const actor=JSON.parse(Buffer.from(String(req.headers['x-review-actor']),'base64url').toString());
        seen.push({url:req.url!,auth:req.headers.authorization,actor});
        const id=decodeURIComponent(req.url!.split('/').pop()!);
        res.setHeader('content-type','application/json');
        if(id==='nobody'){res.statusCode=404;res.end(JSON.stringify({code:'not_found',data:null,message:'账号不存在'}));return;}
        res.end(JSON.stringify({code:'ok',message:'成功',data:id==='mixed'?{id:'someone-else'}:{id,display:{name:'甲'}}}));
    });
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>server.close());
    const reader=clientUserData({origin:'http://127.0.0.1:'+(server.address() as {port:number}).port,token:'k'.repeat(32)});
    assert.deepEqual(await reader.read('acc 1'),{id:'acc 1',display:{name:'甲'}});
    assert.equal(seen[0].url,'/internal/v1/business-admin'+userDataPath('acc 1').slice('/admin/v1'.length));
    assert.equal(seen[0].auth,'Bearer '+'k'.repeat(32));
    assert.deepEqual(seen[0].actor,{id:'system:user-sync',role:'superadmin',tenant_id:null});
    await assert.rejects(reader.read('nobody'),UserDataGone);
    await assert.rejects(reader.read('mixed'),/不一致/);
    await assert.rejects(clientUserData(undefined).read('x'),{status:503});
});
