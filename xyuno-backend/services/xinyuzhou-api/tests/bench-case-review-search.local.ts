// Local-only benchmark for PG12, the review list keyword search (loopback PG and loopback HTTP only).
// One tenant with CASES archived review rounds and ACCOUNTS accounts at the Client side (minimal tables: accounts, product_reviews, generation_reviews).
// The Client runs the real /internal/v1/case-display endpoint; Business is CaseService on the real PgCaseStore, once with the account search
// (SQL candidates) and once without it (the previous batch scan). Each request is a full first page (limit 20), median of REPEATS runs.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 bun run tests/bench-case-review-search.local.ts   (CASES=100000 ACCOUNTS=100000 REPEATS=5)
import express from 'express';
import type {AddressInfo} from 'node:net';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
import {PgCaseStore} from '../src/data/cases/repository.js';
import {PgCaseEnrichment} from '../src/data/cases/enrichment.js';
import {CaseEnrichment} from '../src/business/cases/enrichment.js';
import {CaseService} from '../src/business/cases/service.js';
import {caseAccountSearchPeer,caseEnrichmentPeer,registerCaseEnrichment} from '../src/api/cases/enrichment.js';
const CASES=Number(process.env.CASES??100_000),ACCOUNTS=Number(process.env.ACCOUNTS??100_000),REPEATS=Number(process.env.REPEATS??5);
const log=(...a:unknown[])=>console.log(...a);
const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
try {
    await migrateCaseSchema(db);
    await db.query(`CREATE TABLE accounts(id text PRIMARY KEY,tenant_id text NOT NULL,display jsonb NOT NULL DEFAULT '{}',upstream_user_id text);
        CREATE TABLE product_reviews(id text PRIMARY KEY,account_id text NOT NULL);
        CREATE TABLE generation_reviews(id text PRIMARY KEY,account_id text NOT NULL)`);
    // Names: user-<n>; 20 accounts are called zebra-<n>. Cases: one round each, 'work <n>' snapshots, 20 of them called 'quokka <n>'.
    await db.query(`INSERT INTO accounts SELECT 'acc-'||i,'t1',jsonb_build_object('name',CASE WHEN i%($1/20)=7 THEN 'zebra-'||i ELSE 'user-'||i END),'up-'||i FROM generate_series(1,$1) i`,[ACCOUNTS]);
    await db.query(`INSERT INTO business_archive.case_files(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,recorded_at,evidence,outcome,status,source_version)
        SELECT 'review','rv-'||lpad(i::text,8,'0'),'rv-'||lpad(i::text,8,'0')||':1','t1','acc-'||(1+i%$2),now(),now(),
            jsonb_build_object('work_id','work-'||i,'publication_id','pub-'||i,'requested_visibility','public','snapshot',jsonb_build_object('name',CASE WHEN i%($1/20)=11 THEN 'quokka '||i ELSE 'work '||i END,'content','{}'::jsonb)),
            '{}',(ARRAY['pending','approved','rejected'])[1+i%3],1 FROM generate_series(1,$1) i`,[CASES,ACCOUNTS]);
    await db.query(`INSERT INTO product_reviews SELECT 'rv-'||lpad(i::text,8,'0'),'acc-'||(1+i%$2) FROM generate_series(1,$1) i`,[CASES,ACCOUNTS]);
    await db.query('ANALYZE');
    const app=express();app.use(express.json());
    registerCaseEnrichment(app,Promise.resolve(),new CaseEnrichment(new PgCaseEnrichment(db)));
    const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
    const peer={origin:'http://127.0.0.1:'+(server.address() as AddressInfo).port,token:'bench',timeoutMs:60_000};
    const enrich=caseEnrichmentPeer(peer);
    let enriched=0,reads=0;
    const counting:typeof enrich=async(...args)=>{enriched+=args[2].length;reads++;return enrich(...args);};
    const store=new PgCaseStore(db);
    const scan=new CaseService(store,counting),pushdown=new CaseService(store,counting,undefined,caseAccountSearchPeer(peer));
    const actor={id:'dealer',role:'dealer',tenant_id:'t1'};
    const request=(q:string)=>({actor,method:'GET',path:'/admin/v1/product/reviews',body:undefined,requestId:null,query:{q,limit:'20'}});
    const median=(values:number[])=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)]!;
    log(`cases=${CASES} accounts=${ACCOUNTS} repeats=${REPEATS}`);
    for(const [label,q] of [['account name, 20 matching accounts','zebra'],['snapshot name, 20 matching cases','quokka'],['one case id','rv-00001234'],
        ['no match anywhere','nothing-like-this'],['account name matching 11% of accounts (over the 1000 id limit, batch scan)','user-1'],['everything (limit reached on the first batch)','work']] as const) {
        const row:Record<string,string>={};
        for(const [name,service] of [['scan',scan],['pushdown',pushdown]] as const) {
            await service.read('review',undefined,request(q));
            const times:number[]=[];enriched=0;reads=0;let items=0;
            for(let i=0;i<REPEATS;i++){const start=performance.now();const page=await service.read('review',undefined,request(q)) as {items:unknown[]};times.push(performance.now()-start);items=page.items.length;}
            row[name]=`${median(times).toFixed(0)} ms, ${items} items, ${Math.round(enriched/REPEATS)} ids enriched in ${Math.round(reads/REPEATS)} calls`;
        }
        log(`${label} (q=${q})\n  scan:     ${row.scan}\n  pushdown: ${row.pushdown}`);
    }
    // The two statements the new path adds, with their plans.
    const explain=async(text:string,params:unknown[])=>(await db.query<{'QUERY PLAN':string}>('EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) '+text,params)).rows.map(row=>row['QUERY PLAN']).join('\n');
    log('\n-- Client: accounts whose current name contains the text\n'+await explain(`SELECT a.id FROM accounts a WHERE ('t1'::text IS NULL OR a.tenant_id='t1')
        AND strpos(lower(coalesce(a.display->>'name','')),lower($1::text))>0 AND a.id IN (SELECT x.account_id FROM product_reviews x) ORDER BY a.id LIMIT 1001`,['zebra']));
    log('\n-- Business: candidate page\n'+await explain(`SELECT * FROM (SELECT DISTINCT ON (case_id) * FROM business_archive.case_files WHERE domain='review' AND tenant_id='t1'
        AND NOT EXISTS(SELECT FROM business_archive.case_files newer WHERE newer.domain=case_files.domain AND newer.case_id=case_files.case_id AND newer.source_version>case_files.source_version)
        ORDER BY case_id,source_version DESC) current WHERE status<>'deleted' AND (strpos(lower(concat_ws(' ',evidence#>>'{snapshot,name}',case_id,evidence->>'work_id',evidence->>'publication_id',account_id)),lower($1::text))>0
        OR account_id=ANY($2::text[])) ORDER BY case_id LIMIT 21`,['quokka',['acc-7']]));
    await new Promise<void>(resolve=>server.close(()=>resolve()));
} finally {
    await db.close();await pg.close();
}
