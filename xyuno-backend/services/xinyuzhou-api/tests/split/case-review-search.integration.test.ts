// PG12: the review list keyword search. With the account search the archive query filters candidates in SQL and the service only re-checks them;
// without it (no search peer, a name matching too many accounts, a query whose case folding the database may not share) the service scans the archive in
// batches of 100 and matches in memory. The scan is the previous implementation, so every comparison below is "same data, same request, both ways".
// Business reads the archive from `business_archive.case_files`; the Client side (accounts, review ownership) is real SQL behind the real
// /internal/v1/case-display endpoint and the real peers, so a renamed account really is looked up by its current name.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type {AddressInfo} from 'node:net';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgCaseStore} from '../../src/data/cases/repository.js';
import {PgCaseEnrichment} from '../../src/data/cases/enrichment.js';
import {CaseEnrichment} from '../../src/business/cases/enrichment.js';
import {CaseService,accountSearchLimit,type CaseRequest} from '../../src/business/cases/service.js';
import {caseAccountSearchPeer,caseEnrichmentPeer,registerCaseEnrichment} from '../../src/api/cases/enrichment.js';
import type {AdminPeer} from '../../src/api/review-http.js';
import type {CaseAccountMatches,EnrichCases,Scope,SearchCaseAccounts} from '../../src/business/ports/case-archive.js';

const tenantA:Scope={id:'dealer-a',role:'dealer',tenant_id:'t1'}, tenantB:Scope={id:'dealer-b',role:'dealer',tenant_id:'t2'};
const root:Scope={id:'root',role:'superadmin',tenant_id:null};
const principal=(actor:Scope)=>Buffer.from(JSON.stringify(actor)).toString('base64url');
function random(seed:number) {
    return ()=>{seed=(seed+0x6D2B79F5)|0;let t=Math.imul(seed^(seed>>>15),1|seed);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};
}
// Names without spaces: a space only occurs at the joins between fields, which is where the accepted difference lives (tested separately).
const names=['Alice','alice','ALICEx','小明','小明同学','Bob_ÉCOLE','École','ÜnÏ','mixCase','MIXcase','星河Star','star-map','x','Zed','100%','a_b','a\\b','Ωmega','日本語'];
const works=['wk-alpha','WK-Beta','wk-gamma','作品一','作品二','Cat','cat-2'];

async function fixture(t:test.TestContext) {
    const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
    t.after(async()=>{await db.close();await pg.close();});
    await migrateCaseSchema(db);
    await db.query(`CREATE TABLE accounts(id text PRIMARY KEY,tenant_id text NOT NULL,display jsonb NOT NULL DEFAULT '{}',upstream_user_id text);
        CREATE TABLE product_reviews(id text PRIMARY KEY,account_id text NOT NULL);
        CREATE TABLE generation_reviews(id text PRIMARY KEY,account_id text NOT NULL)`);
    const rand=random(20261228), pick=<T>(items:readonly T[])=>items[Math.floor(rand()*items.length)];
    const accounts:{id:string;tenant:string}[]=[];
    for(let i=0;i<30;i++) {
        const tenant=i<22?'t1':'t2', id=`acc-${String(i).padStart(2,'0')}`;
        accounts.push({id,tenant});
        await db.query('INSERT INTO accounts(id,tenant_id,display,upstream_user_id) VALUES($1,$2,$3,$4)',[id,tenant,JSON.stringify(i%11===10?{}:{name:pick(names)+(i%3?'':String(i))}),'up-'+id]);
    }
    const caseIds:string[]=[];
    for(let i=0;i<90;i++) {
        const account=accounts[Math.floor(rand()*accounts.length)], id=`rv-${String(i).padStart(3,'0')}`;
        caseIds.push(id);
        const evidence=(name:string)=>({work_id:'work-'+(i%7)+'-'+pick(works),publication_id:'pub-'+i,requested_visibility:i%9===8?'private':i%4===3?'unlisted':'public',
            snapshot:{name,content:{}},source_revision:1});
        const rounds=i%5===0?2:1;
        for(let round=1;round<=rounds;round++)
            await db.query(`INSERT INTO business_archive.case_files(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,recorded_at,evidence,outcome,status,source_version)
                VALUES('review',$1,$2,$3,$4,now(),now(),$5,'{}',$6,$7)`,[id,id+':'+round,account.tenant,account.id,
                JSON.stringify(evidence(round<rounds?'OLDROUND-'+pick(works):pick(names)+'-'+pick(works))),['pending','approved','rejected'][i%3],round]);
        // Every 13th archived case has no review row at the Client: the live join drops it from the list.
        if(i%13!==12) await db.query('INSERT INTO product_reviews(id,account_id) VALUES($1,$2)',[id,account.id]);
    }
    const app=express();
    app.use(express.json());
    registerCaseEnrichment(app,Promise.resolve(),new CaseEnrichment(new PgCaseEnrichment(db)));
    const server=app.listen(0,'127.0.0.1');
    await new Promise<void>(resolve=>server.once('listening',resolve));
    t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
    const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
    const peer:AdminPeer={origin,token:'test-token',timeoutMs:2000};
    const calls={enriched:0,searched:0,searches:[] as string[]};
    const enrich:EnrichCases=async(...args)=>{calls.enriched+=args[2].length;return caseEnrichmentPeer(peer)(...args);};
    const search:SearchCaseAccounts=async(...args)=>{calls.searched++;calls.searches.push(args[2]);return caseAccountSearchPeer(peer)(...args);};
    const store=new PgCaseStore(db);
    return {db,peer,origin,calls,enrich,search,store,caseIds,accounts,
        batchScan:new CaseService(store,enrich),
        pushdown:new CaseService(store,enrich,undefined,search)};
}
type Fixture=Awaited<ReturnType<typeof fixture>>;
const request=(actor:Scope,query:Record<string,string|null>):CaseRequest=>({actor,method:'GET',path:'/admin/v1/product/reviews',body:undefined,requestId:null,query});
/** Every page of one search, following next_cursor, from either implementation. */
async function walk(service:CaseService,actor:Scope,query:Record<string,string|null>) {
    const pages:unknown[]=[], ids:string[]=[];
    for(let cursor:string|null=null,guard=0;guard<200;guard++) {
        const page=await service.read('review',undefined,request(actor,{...query,cursor})) as {items:{id:string}[];next_cursor:string|null};
        pages.push(page);
        ids.push(...page.items.map(item=>item.id));
        if(!page.next_cursor) return {pages,ids};
        cursor=page.next_cursor;
    }
    throw new Error('pagination did not end');
}
/** Content sizes carry the time they were measured at, which differs between two reads. */
const stable=(value:unknown)=>JSON.parse(JSON.stringify(value,(key,item)=>key==='measured_at'?undefined:item));
async function same(f:Fixture,actor:Scope,query:Record<string,string|null>) {
    const [old,next]=[await walk(f.batchScan,actor,query),await walk(f.pushdown,actor,query)];
    assert.deepEqual(stable(next.pages),stable(old.pages),JSON.stringify(query));
    assert.equal(new Set(next.ids).size,next.ids.length,'no case twice');
    return next.ids;
}

test('review keyword search in SQL returns what the batch scan returned',async t=>{
    const f=await fixture(t);
    const rows=(await f.db.query<{evidence:{snapshot:{name:string};work_id:string};account_id:string}>(
        `SELECT evidence,account_id FROM business_archive.case_files WHERE domain='review'`)).rows;
    const accountNames=(await f.db.query<{name:string|null}>(`SELECT display->>'name' AS name FROM accounts`)).rows.map(row=>row.name).filter(Boolean) as string[];
    const rand=random(7), sub=(text:string)=>{const from=Math.floor(rand()*text.length);return text.slice(from,from+1+Math.floor(rand()*Math.min(5,text.length-from)));};
    const pool=[...rows.flatMap(row=>[row.evidence.snapshot.name,row.evidence.work_id,row.account_id]),...accountNames,...f.caseIds];
    const queries=new Set<string>(['alice','ALICE','小明','star','mix','100%','a_b','a\\b','wk-','cat','pub-1','acc-0','rv-00','OLDROUND','nobody-matches','x','-']);
    while(queries.size<45) queries.add(sub(pool[Math.floor(rand()*pool.length)]!).trim()||'a');
    let matched=0,empty=0;
    for(const q of queries) for(const [limit,extra] of [['100',{}],['4',{}],['3',{status:'approved'}],['5',{sort:'name:asc'}],['4',{sort:'created_at:desc',statuses:'pending,rejected'}],['6',{visibilities:'unlisted'}]] as const) {
        for(const actor of [tenantA,root]) {
            const ids=await same(f,actor,{q,limit,...extra});
            ids.length?matched++:empty++;
        }
    }
    assert.ok(matched>200 && empty>20,`both hits and misses were exercised (${matched} / ${empty})`);
    // A byte-measured ordering ranks candidates in batches of 100; it takes the same candidates.
    await same(f,root,{q:'alice',limit:5,sort:'total_known_bytes:desc'});
    await same(f,tenantA,{q:'小明',limit:3,sort:'referenced_asset_bytes:asc'});
    assert.ok(f.calls.searched>0);
});

test('the search follows the account name as it is now, in the caller\'s tenant only',async t=>{
    const f=await fixture(t);
    const [mine,theirs]=[f.accounts.find(a=>a.tenant==='t1')!,f.accounts.find(a=>a.tenant==='t2')!];
    const owned=async(account:string)=>(await f.db.query<{id:string}>('SELECT id FROM product_reviews WHERE account_id=$1 ORDER BY id',[account])).rows.map(row=>row.id);
    const reachable=async(ids:string[])=>(await f.db.query<{case_id:string}>(
        `SELECT case_id FROM business_archive.case_files WHERE domain='review' AND case_id=ANY($1) AND evidence->>'requested_visibility' IN ('public','unlisted')
         AND source_version=(SELECT max(source_version) FROM business_archive.case_files n WHERE n.domain='review' AND n.case_id=case_files.case_id) ORDER BY case_id`,[ids])).rows.map(row=>row.case_id);
    const rename=(id:string,name:string)=>f.db.query(`UPDATE accounts SET display=jsonb_build_object('name',$2::text) WHERE id=$1`,[id,name]);
    await rename(mine.id,'Qq-Renamed-One');
    await rename(theirs.id,'Qq-Renamed-Two');
    const found=await same(f,tenantA,{q:'qq-renamed',limit:100});
    assert.deepEqual(found,await reachable(await owned(mine.id)));
    assert.ok(found.length>0,'the renamed account owns visible cases');
    assert.deepEqual(await same(f,tenantA,{q:'renamed-two',limit:100}),[],'another tenant\'s account name does not reach this tenant');
    assert.deepEqual(await same(f,tenantB,{q:'renamed-one',limit:100}),[]);
    assert.deepEqual(await same(f,root,{q:'qq-renamed',limit:100}),await reachable([...await owned(mine.id),...await owned(theirs.id)].sort()));
    // The previous name no longer finds it; the new one does, immediately.
    await rename(mine.id,'Plain-Name-Three');
    assert.deepEqual(await same(f,tenantA,{q:'qq-renamed',limit:100}),[]);
    assert.deepEqual(await same(f,tenantA,{q:'plain-name-three',limit:100}),found);
    // The account list is a prefilter in the tenant of the actor, never wider.
    assert.deepEqual(await f.search(tenantB,'review','plain-name-three',10),{ids:[],truncated:false});
    assert.deepEqual((await f.search(tenantA,'review','plain-name-three',10)).ids,[mine.id]);
});

test('pages fill up from sparse candidates without repeating or skipping a case',async t=>{
    const f=await fixture(t);
    // Make one account's cases the only match for 'sparsekey', spread over the archive, and leave one of them without a Client row.
    const account=(await f.db.query<{account_id:string}>(`SELECT p.account_id FROM product_reviews p JOIN accounts a ON a.id=p.account_id WHERE a.tenant_id='t1'
        GROUP BY p.account_id ORDER BY count(*) DESC,p.account_id LIMIT 1`)).rows[0]!;
    await f.db.query(`UPDATE accounts SET display='{"name":"SparseKey"}' WHERE id=$1`,[account.account_id]);
    const all=await same(f,tenantA,{q:'sparsekey',limit:100});
    assert.ok(all.length>=3);
    for(const limit of ['1','2','3']) {
        const ids=await same(f,tenantA,{q:'sparsekey',limit});
        assert.deepEqual(ids,all);
    }
    // A name hit and a text hit on the same case appear once; the archive row itself can also match by id text.
    const first=all[0]!;
    assert.ok((await same(f,tenantA,{q:first.toUpperCase(),limit:100})).includes(first));
    const before=f.calls.enriched;
    await walk(f.pushdown,tenantA,{q:'sparsekey',limit:'100'});
    const pushed=f.calls.enriched-before;
    await walk(f.batchScan,tenantA,{q:'sparsekey',limit:'100'});
    const scanned=f.calls.enriched-before-pushed;
    assert.ok(pushed<scanned,`only candidates are read from the Client: ${pushed} instead of ${scanned}`);
});

test('the text of a snapshot name and an account name no longer match across their boundary',async t=>{
    const f=await fixture(t);
    const account=f.accounts.find(a=>a.tenant==='t1')!;
    const own=(await f.db.query<{id:string}>(`SELECT p.id FROM product_reviews p JOIN business_archive.case_files c ON c.domain='review' AND c.case_id=p.id
        WHERE p.account_id=$1 AND c.evidence->>'requested_visibility' IN ('public','unlisted') AND c.source_version=1 ORDER BY p.id`,[account.id])).rows[0]!.id;
    await f.db.query(`UPDATE accounts SET display='{"name":"Nick"}' WHERE id=$1`,[account.id]);
    await f.db.query(`UPDATE business_archive.case_files SET evidence=jsonb_set(evidence,'{snapshot,name}','"Zork"') WHERE domain='review' AND case_id=$1`,[own]);
    for(const q of ['zork','nick']) {
        assert.ok((await walk(f.pushdown,tenantA,{q,limit:'100'})).ids.includes(own),q);
        assert.ok((await walk(f.batchScan,tenantA,{q,limit:'100'})).ids.includes(own),q);
    }
    // The old scan joined name, current account name, ids and account id with one space, so a query could span two of them.
    const spanning=(await walk(f.batchScan,tenantA,{q:'zork nick',limit:'100'})).ids;
    assert.ok(spanning.includes(own),'the previous behavior matched across the boundary');
    assert.ok(!(await walk(f.pushdown,tenantA,{q:'zork nick',limit:'100'})).ids.includes(own),'now each field is matched on its own');
    // A query spanning a field and its own tail still works: the space belongs to the text.
    await f.db.query(`UPDATE business_archive.case_files SET evidence=jsonb_set(evidence,'{snapshot,name}','"Zork Two"') WHERE domain='review' AND case_id=$1`,[own]);
    assert.ok((await walk(f.pushdown,tenantA,{q:'zork t',limit:'100'})).ids.includes(own));
});

test('searches that cannot rely on the database fall back to the batch scan and find the same cases',async t=>{
    const f=await fixture(t);
    const account=f.accounts.find(a=>a.tenant==='t1')!;
    await f.db.query(`UPDATE accounts SET display='{"name":"ÉCOLE du Soir"}' WHERE id=$1`,[account.id]);
    const calls=()=>f.calls.searched;
    // A cased non-ASCII letter: the database lower() depends on its locale, so the batch scan decides.
    let before=calls();
    const accent=await same(f,tenantA,{q:'école',limit:'100'});
    assert.equal(calls(),before,'no account search was made');
    assert.ok(accent.length>0);
    for(const q of ['ÉCOLE','Ωmega','straße','ǅ']) await same(f,root,{q,limit:'100'});
    assert.equal(calls(),before);
    // Caseless text, digits and ASCII go through the account search.
    for(const q of ['小明','日本語','100%','a_b','wk-alpha','alice']) await same(f,root,{q,limit:'100'});
    assert.ok(calls()>before);
    // Too many matching accounts: the search says so and the batch scan runs; the result is the same as the scan alone.
    const truncating=new CaseService(f.store,f.enrich,undefined,async(...args):Promise<CaseAccountMatches>=>({...await f.search(...args),truncated:true}));
    for(const q of ['alice','小明']) assert.deepEqual(stable(await walk(truncating,root,{q,limit:'5'})),stable(await walk(f.batchScan,root,{q,limit:'5'})));
    // The Client returns an id list no longer than the limit and a truncated flag when more matched.
    const wide=await f.search(root,'review','a',2);
    assert.equal(wide.ids.length,2);
    assert.equal(wide.truncated,true);
    assert.equal((await f.search(root,'review','a',accountSearchLimit)).truncated,false);
    // Without a query nothing about the path changes: no account search, one batch read per page.
    before=calls();
    const noQuery=await same(f,tenantA,{limit:'7'});
    assert.ok(noQuery.length>0);
    assert.equal(calls(),before);
    assert.deepEqual((await f.pushdown.read('review',undefined,request(tenantA,{q:'   ',limit:'5'})) as {items:unknown[]}).items.length,5);
    assert.equal(calls(),before);
});

test('an unreachable Client fails the search the same way as the batch scan',async t=>{
    const f=await fixture(t);
    const dead:AdminPeer={origin:'http://127.0.0.1:1',token:'t',timeoutMs:300};
    const [scan,push]=[new CaseService(f.store,caseEnrichmentPeer(dead)),new CaseService(f.store,caseEnrichmentPeer(dead),undefined,caseAccountSearchPeer(dead))];
    const fail=async(service:CaseService)=>service.read('review',undefined,request(tenantA,{q:'alice',limit:'10'})).then(()=>assert.fail('read must fail'),error=>error as {status:number;code:string;message:string});
    const [a,b]=[await fail(scan),await fail(push)];
    assert.deepEqual([b.status,b.code,b.message],[a.status,a.code,a.message]);
    assert.equal(b.code,'admin_service_unavailable');
    // Not configured at all.
    const none=new CaseService(f.store,caseEnrichmentPeer(undefined),undefined,caseAccountSearchPeer(undefined));
    await assert.rejects(none.read('review',undefined,request(tenantA,{q:'alice',limit:'10'})),{code:'admin_service_unavailable',message:'运营服务尚未配置。'});
    // A Client that answers with something else than the search shape (an old Client rejects the new body) is an error, not an empty result.
    const old=express();
    old.use(express.json());
    old.post('/internal/v1/case-display',(req,res)=>{
        if(req.body.account_name_contains!==undefined) return void res.status(400).json({code:'invalid_request',data:null,message:'案卷查询无效。'});
        res.json({code:'ok',data:[],message:'成功'});
    });
    const server=old.listen(0,'127.0.0.1');
    await new Promise<void>(resolve=>server.once('listening',resolve));
    t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
    const legacyPeer:AdminPeer={origin:'http://127.0.0.1:'+(server.address() as AddressInfo).port,token:'t'};
    await assert.rejects(caseAccountSearchPeer(legacyPeer)(tenantA,'review','alice',10),{status:400,code:'invalid_request'});
});

test('the Client endpoint searches names inside the delegated scope and rejects malformed requests',async t=>{
    const f=await fixture(t);
    const post=async(actor:Scope|null,body:unknown)=>{
        const response=await fetch(f.origin+'/internal/v1/case-display',{method:'POST',headers:{'content-type':'application/json',...(actor?{'x-review-actor':principal(actor)}:{})},body:JSON.stringify(body)});
        return {status:response.status,json:await response.json() as {code:string;data:unknown}};
    };
    await f.db.query(`UPDATE accounts SET display=jsonb_build_object('name','Endpoint-'||id) WHERE id IN ('acc-00','acc-01','acc-25')`);
    await f.db.query(`INSERT INTO product_reviews(id,account_id) VALUES('extra-00','acc-00'),('extra-01','acc-01'),('extra-25','acc-25') ON CONFLICT DO NOTHING`);
    const ok=await post(tenantA,{domain:'review',account_name_contains:'ENDPOINT-acc',limit:10});
    assert.equal(ok.status,200);
    assert.deepEqual(ok.json.data,{account_ids:['acc-00','acc-01'],truncated:false}) ;
    assert.deepEqual((await post(tenantB,{domain:'review',account_name_contains:'endpoint-acc',limit:10})).json.data,{account_ids:['acc-25'],truncated:false});
    assert.deepEqual((await post(root,{domain:'review',account_name_contains:'endpoint-acc',limit:10})).json.data,{account_ids:['acc-00','acc-01','acc-25'],truncated:false});
    assert.deepEqual((await post(root,{domain:'review',account_name_contains:'endpoint-acc',limit:2})).json.data,{account_ids:['acc-00','acc-01'],truncated:true});
    // LIKE metacharacters are text: 'a_b' is a name in the data, 'a%b' is not a substring of it.
    assert.deepEqual((await post(root,{domain:'review',account_name_contains:'a%b',limit:10})).json.data,{account_ids:[],truncated:false});
    // An account that owns no review is not a candidate.
    await f.db.query(`INSERT INTO accounts(id,tenant_id,display) VALUES('no-reviews','t1','{"name":"Endpoint-lonely"}')`);
    assert.deepEqual((await post(tenantA,{domain:'review',account_name_contains:'lonely',limit:10})).json.data,{account_ids:[],truncated:false});
    for(const body of [{domain:'review',account_name_contains:'',limit:10},{domain:'review',account_name_contains:'x'.repeat(201),limit:10},{domain:'review',account_name_contains:'a\0b',limit:10},
        {domain:'review',account_name_contains:'a'},{domain:'review',account_name_contains:'a',limit:0},{domain:'review',account_name_contains:'a',limit:1001},{domain:'review',account_name_contains:'a',limit:1.5},
        {domain:'review',account_name_contains:'a',limit:'5'},{domain:'support',account_name_contains:'a',limit:5},{domain:'review',account_name_contains:7,limit:5},
        {domain:'review',account_name_contains:'a',limit:5,ids:['x']},{domain:'review',account_name_contains:'a',limit:5,previews:true},{domain:'review',account_name_contains:'a',limit:5,media_owner:'m'}])
        assert.equal((await post(tenantA,body)).status,400,JSON.stringify(body));
    assert.equal((await post(null,{domain:'review',account_name_contains:'a',limit:5})).status,403);
    // The id lookup is unchanged and does not accept a search field next to it.
    assert.equal((await post(tenantA,{domain:'review',ids:['rv-000']})).status,200);
    assert.equal((await post(tenantA,{domain:'review',ids:['rv-000'],account_name_contains:'a'})).status,400);
    assert.equal((await post(tenantA,{domain:'review',ids:[]})).status,400);
});
