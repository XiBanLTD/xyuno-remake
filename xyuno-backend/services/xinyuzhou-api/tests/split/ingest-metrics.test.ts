import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgIngestMetricsStore} from '../../src/data/ingest/ingest-metrics.js';
import {IngestMetrics} from '../../src/business/ingest/ingest-metrics.js';
import {registerIngestMetrics} from '../../src/api/ingest/ingest-metrics.js';
import {caseListener} from '../../src/api/cases/archive-listener.js';

async function setup(t:test.TestContext,now=()=>new Date()){
    const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
    t.after(async()=>{await db.close();await pg.close();});
    await migrateCaseSchema(db);
    return {db,service:new IngestMetrics(new PgIngestMetricsStore(db),now)};
}
const daily=(revision:number,data:Record<string,unknown>,extra:Record<string,unknown>={})=>({type:'users.daily',schema_version:1,metric_version:1,tenant_id:'dealer-1',
    period:{grain:'day',date:'2026-11-25'},revision,status:'provisional',fact_watermark:'2026-11-25T16:15:00+08:00',data,...extra});
const online=(revision:number,value:number|null,start='2026-11-25T08:15:00+08:00')=>({type:'accounts.online',schema_version:1,metric_version:1,tenant_id:'*',
    period:{grain:'minute',start},revision,status:'final',fact_watermark:start,data:{online:value}});
const day={from:new Date('2026-11-24T16:00:00Z'),to:new Date('2026-11-25T16:00:00Z')};

test('each node keeps its newest revision; reports from several nodes accumulate',async t=>{
    const {service}=await setup(t);
    assert.deepEqual(await service.receive([daily(5,{dau:100,new:7})],'client-a'),[{index:0,result:'accepted'}]);
    assert.deepEqual(await service.receive([daily(5,{dau:100,new:7})],'client-a'),[{index:0,result:'duplicate'}]);
    assert.deepEqual(await service.receive([daily(4,{dau:1})],'client-a'),[{index:0,result:'stale'}]);
    assert.deepEqual(await service.receive([daily(6,{dau:120})],'client-a'),[{index:0,result:'accepted'}]);
    assert.deepEqual((await service.series('users.daily','dau','dealer-1',day.from,day.to)).map(p=>[p.value,p.nodes]),[[120,1]]);
    // Simple accumulation: another node's report is added, not de-duplicated.
    assert.deepEqual(await service.receive([daily(1,{dau:30})],'client-b'),[{index:0,result:'accepted'}]);
    assert.deepEqual((await service.series('users.daily','dau','dealer-1',day.from,day.to)).map(p=>[p.value,p.nodes]),[[150,2]]);
    assert.deepEqual((await service.series('users.daily','new','dealer-1',day.from,day.to)).map(p=>p.value),[7]);
    await assert.rejects(service.series('users.daily','secret' as never,'dealer-1',day.from,day.to),{code:'unknown_metric'});
});

test('node metrics are stored per verified node and added when read; an unknown share keeps the total unknown',async t=>{
    const {service}=await setup(t);
    await service.receive([online(1,120)],'client-a');
    await service.receive([online(1,90)],'client-b');
    const minute={from:new Date('2026-11-25T00:00:00Z'),to:new Date('2026-11-25T01:00:00Z')};
    assert.deepEqual((await service.series('accounts.online','online','*',minute.from,minute.to)).map(p=>[p.value,p.nodes,p.status]),[[210,2,'final']]);
    // Each node owns its own row: a newer report from one node replaces only its share.
    await service.receive([online(2,100)],'client-a');
    assert.equal((await service.series('accounts.online','online','*',minute.from,minute.to))[0].value,190);
    await service.receive([online(1,null,'2026-11-25T08:16:00+08:00')],'client-c');
    await service.receive([online(1,50,'2026-11-25T08:16:00+08:00')],'client-a');
    const [,second]=await service.series('accounts.online','online','*',minute.from,minute.to);
    assert.deepEqual([second.value,second.nodes],[null,2]);
});

test('items are validated one by one, dry run stores nothing, batches are bounded',async t=>{
    const {service}=await setup(t);
    const results=await service.receive([
        daily(1,{dau:1}),{...daily(1,{dau:1}),type:'users.secret'},daily(1,{dau:-1}),daily(1,{unknown:1}),daily(1,{dau:'1'}),
        {...daily(1,{dau:1}),period:{grain:'day',date:'2026-02-30'}},{...online(1,1),period:{grain:'minute',start:'2026-11-25T08:15:30+08:00'}},
        {...daily(1,{dau:1}),schema_version:2},{...daily(1,{dau:1}),extra:true},{...daily(1,{dau:1}),period:{grain:'minute',start:'2026-11-25T08:15:00+08:00'}},
    ],'client-a',true);
    assert.deepEqual(results.map(r=>r.result),['accepted',...Array(9).fill('rejected')]);
    assert.deepEqual(results.slice(1).map(r=>r.reason+':'+(r.field??'')),['unknown_metric:type','invalid_field:data.dau','unknown_metric:data.unknown',
        'invalid_field:data.dau','invalid_field:period','invalid_field:period','unsupported_schema:schema_version','invalid_field:extra','invalid_field:period']);
    assert.equal((await service.series('users.daily','dau','dealer-1',day.from,day.to)).length,0,'dry run stores nothing');
    await assert.rejects(service.receive([],'client-a'),{code:'invalid_request'});
    await assert.rejects(service.receive(Array(501).fill(daily(1,{dau:1})),'client-a'),{code:'invalid_request'});
});

test('checkpoints move forward only and their health is reported for superadmins',async t=>{
    let now=new Date();
    const {service}=await setup(t,()=>now);
    const cp=(stream:string,seq:number,extra:Record<string,unknown>={})=>({stream,acked_through_seq:seq,acked_through_occurred_at:new Date().toISOString(),pending:0,blocked:0,oldest_pending_at:null,...extra});
    await service.receiveCheckpoints([cp('account.stats',10),cp('auth.login.succeeded',5,{pending:3,blocked:1}),
        cp('users.daily',1,{pending:2,oldest_pending_at:new Date(Date.now()-10*60000).toISOString()})],'client-a');
    await service.receiveCheckpoints([cp('account.stats',8,{pending:2})],'client-b');
    await service.receiveCheckpoints([cp('account.stats',7)],'client-a');
    const rejected=await service.receiveCheckpoints([cp('BAD',1),cp('x.y',1,{pending:1,blocked:2}),cp('x.y',-1)],'client-a');
    assert.deepEqual(rejected.map(r=>r.field),['stream','blocked','acked_through_seq']);
    await assert.rejects(service.status({id:'d',role:'dealer'}),{code:'permission_denied'});
    const status=await service.status({id:'r',role:'superadmin'});
    const by=Object.fromEntries(status.streams.filter(s=>s.client_node==='client-a').map(s=>[s.stream,s]));
    const other=status.streams.find(s=>s.client_node==='client-b'&&s.stream==='account.stats')!;
    assert.deepEqual([other.acked_through_seq,other.pending],['8',2]);
    assert.equal(by['account.stats'].acked_through_seq,'10','an older report never rewinds the watermark');
    assert.equal(by['account.stats'].client_node,'client-a');
    assert.deepEqual([by['account.stats'].state,by['auth.login.succeeded'].state,by['users.daily'].state],['healthy','blocked','lagging']);
    now=new Date(Date.now()+4*60000);
    assert.ok((await service.status({id:'r',role:'superadmin'})).streams.every(s=>s.state==='silent'));
});

test('day values expire after 60 days and minute values after 7 days',async t=>{
    const {db,service}=await setup(t);
    const ago=(days:number)=>new Date(Date.now()-days*86400000);
    const shanghai=(date:Date)=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(date);
    await service.receive([{...daily(1,{dau:1}),period:{grain:'day',date:shanghai(ago(62))}},{...daily(1,{dau:2}),period:{grain:'day',date:shanghai(ago(58))}}],'client-a');
    const minute=(days:number)=>new Date(Math.floor(ago(days).getTime()/60000)*60000).toISOString();
    await service.receive([online(1,1,minute(8)),online(1,2,minute(6))],'client-a');
    assert.equal(await service.expire(),2);
    const {rows}=await db.query('SELECT metric,value::int FROM business_archive.metric_values ORDER BY metric');
    assert.deepEqual(rows,[{metric:'accounts.online.online',value:2},{metric:'users.daily.dau',value:2}]);
});

test('the internal listener takes the node from the verified header, never from the body',async t=>{
    const {service}=await setup(t);
    const token='t'.repeat(32);
    const server=caseListener(token,async()=>{},app=>registerIngestMetrics(app,service,async()=>{}));
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
    const post=async(path:string,body:unknown,headers:Record<string,string>={})=>{
        const res=await fetch('http://127.0.0.1:'+(server.address() as {port:number}).port+path,{method:'POST',
            headers:{'content-type':'application/json',authorization:'Bearer '+token,...headers},body:JSON.stringify(body)});
        return {status:res.status,body:await res.json() as {code:string;data:{results:{result:string}[]}}};
    };
    assert.equal((await post('/internal/v1/ingest/metrics',{items:[online(1,7)]},{authorization:'Bearer x'})).status,401);
    assert.equal((await post('/internal/v1/ingest/metrics',{items:[online(1,7)]},{'x-xyuno-peer-node':'client-a'})).body.data.results[0].result,'accepted');
    assert.equal((await post('/internal/v1/ingest/metrics',{items:[online(1,5)]})).body.data.results[0].result,'accepted');
    assert.equal((await post('/internal/v1/ingest/metrics',{items:[online(1,1)]},{'x-xyuno-peer-node':'bad node!'})).status,400);
    assert.equal((await post('/internal/v1/ingest/metrics',{items:[online(1,1)],node:'x'})).status,400);
    const minute={from:new Date('2026-11-25T00:00:00Z'),to:new Date('2026-11-25T01:00:00Z')};
    assert.deepEqual((await service.series('accounts.online','online','*',minute.from,minute.to)).map(p=>[p.value,p.nodes]),[[12,2]],'client-a plus local');
    assert.equal((await post('/internal/v1/ingest/checkpoints',{items:[{stream:'account.stats',acked_through_seq:1,pending:0,blocked:0}]})).body.data.results[0].result,'accepted');
});

test('checkpoint upgrade retains NULL history as local and managed nodes own separate watermarks',async t=>{
    const {db,service}=await setup(t);
    // Build a contiguous v15 baseline: deleting only v16 from the latest journal
    // leaves later versions present and correctly fails the production checksum guard.
    await db.query('DROP SCHEMA business_archive CASCADE; CREATE SCHEMA business_archive; CREATE TABLE business_archive.migrations(version integer PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
    const migrationDir=new URL('../../backend/migrations/business/',import.meta.url);
    for(const name of readdirSync(migrationDir).filter(name=>/^\d{4}-.*\.sql$/.test(name)&&Number(name.slice(0,4))<=15).sort()){
        const source=readFileSync(new URL(name,migrationDir),'utf8');
        await db.query(source);
        await db.query('INSERT INTO business_archive.migrations(version,checksum) VALUES($1,$2)',[Number(name.slice(0,4)),createHash('sha256').update(source).digest('hex')]);
    }
    await db.query(`INSERT INTO business_archive.ingest_checkpoints(stream,acked_through_seq,pending,blocked,client_node)
        VALUES('account.summary',100,2,1,NULL),('account.stats',200,0,0,'local')`);
    await migrateCaseSchema(db);
    const cp={stream:'account.summary',acked_through_seq:'3',pending:0,blocked:0};
    await service.receiveCheckpoints([cp],'managed-a');
    await service.receiveCheckpoints([{...cp,acked_through_seq:'8',pending:5,blocked:2}],'gin-node');
    await service.receiveCheckpoints([{...cp,acked_through_seq:'2',pending:1}],'managed-a');
    const rows=(await db.query(`SELECT client_node,stream,acked_through_seq::text,pending,blocked
        FROM business_archive.ingest_checkpoints ORDER BY client_node,stream`)).rows;
    assert.deepEqual(rows,[
        {client_node:'gin-node',stream:'account.summary',acked_through_seq:'8',pending:5,blocked:2},
        {client_node:'local',stream:'account.stats',acked_through_seq:'200',pending:0,blocked:0},
        {client_node:'local',stream:'account.summary',acked_through_seq:'100',pending:2,blocked:1},
        {client_node:'managed-a',stream:'account.summary',acked_through_seq:'3',pending:1,blocked:0},
    ]);
    const status=await service.status({id:'r',role:'superadmin'});
    assert.deepEqual(status.streams.map(row=>[row.client_node,row.stream]),rows.map(row=>[row.client_node,row.stream]));
});
