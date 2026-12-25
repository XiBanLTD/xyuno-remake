// Local-only EXPLAIN (ANALYZE, BUFFERS) baseline for the pagination backlog items PG3, PG5, PG6 and PG9 (client side, schemas inventory,
// billing, business_archive, public) on a temporary loopback database. See docs/PAGINATION_EXPLAIN_BASELINE_20261225.md.
// The service-admin items (PG3 audit tables, PG7, PG8, PG9 audit range) are in services/service-admin-server/tests/bench-pagination.local.ts.
//
// What it does: migrates the client schemas with their own migrations, seeds a "medium" production-like data set, then for each item
//   - runs the real statements (verbatim from the repository when it is raw SQL; the equivalent of the drizzle select otherwise; real services and
//     stores for PG5 and PG9, with every statement they execute captured), and
//   - measures them with EXPLAIN (ANALYZE, BUFFERS, SERIALIZE TEXT, FORMAT JSON) after one warm-up run, median of REPEATS runs, on a single connection; the reported time is
//     Execution Time plus Serialization Time (detoasting and output formatting of the result, which matters for the prompt documents);
//   - PG3: creates each candidate index once, re-analyzes the table, measures again, then drops it. Nothing is written to any migration.
// Measurement connection: max_parallel_workers_per_gather=0 and jit=off, so that the figures are single-core, reproducible and do not compete with
// other test runs. Seeding uses session_replication_role=replica (no FK checks, no triggers), one connection, batches of at most BATCH rows.
// Scale (all numbers multiply with SCALE, default 1; the basis is in docs/PAGINATION_EXPLAIN_BASELINE_20261225.md):
//   ACCOUNTS 100,000; personas 150,200; shared_works 60,300; memories 1,000,300; saves 100,100; albums 100,050; collections 600,400; orders 120,000;
//   tickets 30,000 with 120,000 messages; reports 20,000; threads 100,300 with 200,600 members and 600,000 messages; invites 60,000 (a0 has 2,000);
//   billing entries 1,500,000 (u0 has 50,000 of them, every 30th entry; ustale has 5,000, all in the first 10% of the table); product_events 2,000,000; prompts 1,000; audit records AUDIT (default 1,500,000);
//   content provenance records PROV (default 300,000) plus ready image assets PROV/2.
// Env: ONLY=pg3,pg5,pg6,pg9 (default all; pg9prov = only the content-provenance part of PG9 with just the accounts it needs, 450,000 rows at the default PROV), REPEATS (default 5), BENCH_KEEP=1 keeps the database and writes its name to
//   .runtime/pagination-bench/kept-db.txt (BENCH_KEPT_FILE=name.txt picks another file in that directory, so parallel work does not overwrite it); BENCH_REUSE=1 reuses that database (skips migrate and seed). The database must be dropped by hand when kept.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 bun run tests/bench-pagination.local.ts
// Results: .runtime/pagination-bench/client-<N>.json (plan summaries of every measurement) and one log line per measurement on stdout. A normal run (no BENCH_KEEP) drops its database.
import {mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {cpus,loadavg,totalmem} from 'node:os';
import assert from 'node:assert/strict';
import pg from 'pg';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateComponent} from '../src/data/migrations/runner.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
import {PgPromptRepository} from '../src/data/prompts.js';
import {PromptsService} from '../src/business/prompts/service.js';
import {PgProvenanceStore} from '../src/data/content-provenance/repository.js';
import {readAuditUsers} from '../src/data/security-audit/users.js';
import type {AuditPeriod} from '../src/business/ports/security-audit.js';

const SCALE=Number(process.env.SCALE??1),REPEATS=Number(process.env.REPEATS??5),BATCH=500_000;
const ONLY=new Set((process.env.ONLY??'pg3,pg5,pg6,pg9').split(','));
const N=(base:number)=>Math.round(base*SCALE);
const ACC=N(100_000),AUDIT=N(Number(process.env.AUDIT??1_500_000)),PROV=N(Number(process.env.PROV??300_000));
const log=(...a:unknown[])=>console.log(new Date().toISOString().slice(11,19),...a);
const outDir=new URL('../../../../.runtime/pagination-bench/',import.meta.url);

// ---------- plan summaries ----------
type Summary={ms:number;exec_ms:number;ser_ms:number;out_kb:number;planning_ms:number;rows:number;hit:number;read:number;temp:number;seq:string[];sorts:string[];index:string[];max_loops:{node:string;loops:number};top:string};
function summarise(root:any):Summary{
  const seq:string[]=[],sorts:string[]=[],index=new Set<string>();let max={node:'',loops:1};
  const walk=(n:any)=>{
    const loops=n['Actual Loops']??1,type=n['Node Type'] as string,relation=n['Relation Name'] as string|undefined;
    if(type.endsWith('Seq Scan'))seq.push(`${relation}（过滤掉 ${((n['Rows Removed by Filter']??0)*loops).toLocaleString('en')} 行）`);
    if(n['Index Name'])index.add(n['Index Name']);
    if(type==='Sort')sorts.push(`${n['Sort Method']} ${n['Sort Space Type']} ${n['Sort Space Used']}kB`);
    if(type==='Incremental Sort')sorts.push(`Incremental ${(n['Full-sort Groups']?.['Sort Methods Used']??[]).join('/')}`);
    if(loops>max.loops)max={node:type+(relation?' '+relation:n['Index Name']?' '+n['Index Name']:''),loops};
    for(const c of n.Plans??[])walk(c);
  };
  walk(root.Plan);
  const p=root.Plan;
  const ser=root['Serialization']??{Time:0,'Output Volume':0};
  return {ms:root['Execution Time']+ser.Time,exec_ms:root['Execution Time'],ser_ms:ser.Time,out_kb:ser['Output Volume'],planning_ms:root['Planning Time'],rows:p['Actual Rows'],hit:p['Shared Hit Blocks']??0,read:p['Shared Read Blocks']??0,
    temp:(p['Temp Read Blocks']??0)+(p['Temp Written Blocks']??0),seq,sorts,index:[...index],max_loops:max,top:p['Node Type']};
}
const median=<T extends {ms:number}>(runs:T[])=>[...runs].sort((a,b)=>a.ms-b.ms)[Math.floor(runs.length/2)]!;
async function measure(c:pg.Client,text:string,params:unknown[]=[],repeats=REPEATS):Promise<Summary>{
  await c.query(text,params);                                   // warm-up, result discarded
  const runs:Summary[]=[];
  for(let i=0;i<repeats;i++)runs.push(summarise((await c.query('EXPLAIN (ANALYZE, BUFFERS, SERIALIZE TEXT, FORMAT JSON) '+text,params)).rows[0]['QUERY PLAN'][0]));
  return median(runs);
}
const fmt=(s:Summary)=>`${s.ms.toFixed(1)} ms${s.ser_ms>=1?`（含序列化 ${s.ser_ms.toFixed(1)}，输出 ${s.out_kb.toLocaleString('en')} kB）`:''}；块 ${(s.hit+s.read).toLocaleString('en')}（读盘 ${s.read.toLocaleString('en')}）；${s.seq.length?'顺序扫描 '+s.seq.join('、'):'无顺序扫描'}；${s.sorts.length?'排序 '+s.sorts.join('、'):'无排序'}；最大循环 ${s.max_loops.loops.toLocaleString('en')}（${s.max_loops.node||'-'}）`;

// ---------- statement capture for real services/stores ----------
type Captured={text:string;values:unknown[];ms:number;rows:number|null};
function spy(db:Database,sink:Captured[]){
  const original=db.transaction.bind(db);
  (db as unknown as {transaction:unknown}).transaction=(fn:(client:pg.PoolClient)=>Promise<unknown>,options?:object)=>original(async client=>{
    const view=new Proxy(client,{get(target,prop){
      if(prop==='query')return async(q:unknown,v?:unknown[])=>{
        const text=typeof q==='string'?q:(q as {text:string}).text,values=(typeof q==='string'?v:(q as {values?:unknown[]}).values??v)??[],started=performance.now();
        const result=await (target.query as (a:unknown,b?:unknown)=>Promise<pg.QueryResult>)(q,v);
        sink.push({text,values,ms:performance.now()-started,rows:result.rowCount});return result;
      };
      const member=(target as unknown as Record<string|symbol,unknown>)[prop];return typeof member==='function'?member.bind(target):member;
    }});
    return fn(view);
  },options) as never;
}
async function explainCaptured(c:pg.Client,statements:Captured[],repeats=REPEATS){
  const out:{ms:number;summary:Summary;text:string}[]=[];
  for(const s of statements.filter(s=>/^\s*(select|with)/i.test(s.text))){
    out.push({ms:s.ms,summary:await measure(c,s.text,s.values),text:s.text.replace(/\s+/g,' ').slice(0,160)});
  }
  return out;
}

// ---------- scenario catalogue (PG3 statements; sources are file:line of the repository at HEAD) ----------
type Q={id:string;label:string;source:string;sql:string;params:unknown[]};
type Group={name:string;queries:Q[];index:{name:string;ddl:string;table:string}[]};
const groups:Group[]=[
  {name:'product_ticket_messages(ticket_id)',queries:[
    {id:'ticket-messages',label:'工单消息（用户端与管理端同一语句）',source:'product-operations.ts:121，product-operations-admin.ts:325（按 drizzle 等价改写）',
     sql:`SELECT * FROM product_ticket_messages WHERE ticket_id=$1 ORDER BY created_at ASC,id ASC`,params:['tk777']}],
   index:[{name:'ticket_id',ddl:'CREATE INDEX bench_tm ON product_ticket_messages(ticket_id)',table:'product_ticket_messages'}]},
  {name:'personas(account_id,id)',queries:[
    {id:'personas-typical',label:'角色列表，普通账号（第 1 页 50 条）',source:'personas.ts:11',sql:`SELECT id,account_id,name,description,revision,updated_at,avatar_asset_id,client_ref FROM personas WHERE account_id=$1 AND id>$2 ORDER BY id ASC LIMIT 50`,params:['a50001','']},
    {id:'personas-heavy',label:'角色列表，重度账号 a0（200 个）',source:'personas.ts:11',sql:`SELECT id,account_id,name,description,revision,updated_at,avatar_asset_id,client_ref FROM personas WHERE account_id=$1 AND id>$2 ORDER BY id ASC LIMIT 50`,params:['a0','']}],
   index:[{name:'account_id,id',ddl:'CREATE INDEX bench_personas ON personas(account_id,id)',table:'personas'}]},
  {name:'shared_works 作品发布（publications）(account_id,id)',queries:[
    {id:'publications-typical',label:'作品发布目录，普通账号（50 条）',source:'resources.ts:16',sql:`SELECT id,source_work_id,revision,visibility,moderation_status,created_at,updated_at FROM shared_works WHERE account_id=$1 AND id>$2 ORDER BY id LIMIT 50`,params:['a50001','']},
    {id:'publications-heavy',label:'作品发布目录，重度账号 a0（300 个）',source:'resources.ts:16',sql:`SELECT id,source_work_id,revision,visibility,moderation_status,created_at,updated_at FROM shared_works WHERE account_id=$1 AND id>$2 ORDER BY id LIMIT 50`,params:['a0','']}],
   index:[{name:'account_id,id',ddl:'CREATE INDEX bench_publications ON shared_works(account_id,id)',table:'shared_works'}]},
  {name:'conversation_memories(conversation_id,id)',queries:[
    {id:'memories-list',label:'会话记忆列表（普通会话）',source:'conversations.ts:165',sql:`SELECT * FROM conversation_memories WHERE conversation_id=$1 ORDER BY id ASC`,params:['c77777']},
    {id:'memories-enabled',label:'会话启用记忆（生成时读取，普通会话）',source:'conversations.ts:138，jobs.ts:128',sql:`SELECT * FROM conversation_memories WHERE conversation_id=$1 AND enabled`,params:['c77777']},
    {id:'memories-heavy',label:'会话记忆列表（重度会话 c0，300 条）',source:'conversations.ts:165',sql:`SELECT * FROM conversation_memories WHERE conversation_id=$1 ORDER BY id ASC`,params:['c0']}],
   index:[{name:'conversation_id,id',ddl:'CREATE INDEX bench_memories ON conversation_memories(conversation_id,id)',table:'conversation_memories'}]},
  {name:'conversation_saves(conversation_id,created_at DESC,id DESC)',queries:[
    {id:'saves-list',label:'会话存档列表（最近 20 个）',source:'conversations.ts:197',sql:`SELECT id,conversation_id,name,created_at FROM conversation_saves WHERE conversation_id=$1 ORDER BY created_at DESC,id DESC LIMIT 20`,params:['c7777']},
    {id:'saves-count',label:'会话存档计数',source:'conversations.ts:216',sql:`SELECT count(*)::int AS total FROM conversation_saves WHERE conversation_id=$1`,params:['c7777']}],
   index:[{name:'conversation_id,created_at DESC,id DESC',ddl:'CREATE INDEX bench_saves ON conversation_saves(conversation_id,created_at DESC,id DESC)',table:'conversation_saves'}]},
  {name:'product_albums(account_id,id) 与 product_collections(account_id,album_id)',queries:[
    {id:'albums-typical',label:'相册列表，普通账号（50 条）',source:'product-library.ts:108',sql:`SELECT a.*,(SELECT count(*)::integer FROM product_collections x WHERE x.album_id=a.id AND x.account_id=$1) AS item_count FROM product_albums a WHERE a.account_id=$1 AND a.id>$2 ORDER BY a.id LIMIT $3`,params:['a50001','',50]},
    {id:'albums-heavy',label:'相册列表，重度账号 a0（50 个相册，每个相册子查询计数）',source:'product-library.ts:108',sql:`SELECT a.*,(SELECT count(*)::integer FROM product_collections x WHERE x.album_id=a.id AND x.account_id=$1) AS item_count FROM product_albums a WHERE a.account_id=$1 AND a.id>$2 ORDER BY a.id LIMIT $3`,params:['a0','',50]}],
   index:[{name:'albums(account_id,id)',ddl:'CREATE INDEX bench_albums ON product_albums(account_id,id)',table:'product_albums'},
          {name:'collections(account_id,album_id)',ddl:'CREATE INDEX bench_collections_album ON product_collections(account_id,album_id)',table:'product_collections'}]},
  {name:'product_collections(account_id,id)',queries:[
    {id:'collections-typical',label:'收藏列表，普通账号（20 条，含作品、点赞联表）',source:'product-library.ts:155',sql:collectionsSql(),params:['a50001','','',20,false]},
    {id:'collections-heavy',label:'收藏列表，重度账号 a0（400 条，取 20 条）',source:'product-library.ts:155',sql:collectionsSql(),params:['a0','','',20,false]}],
   index:[{name:'account_id,id',ddl:'CREATE INDEX bench_collections ON product_collections(account_id,id)',table:'product_collections'}]},
  {name:'product_orders(account_id,id)',queries:[
    {id:'orders',label:'订单列表（50 条）',source:'product-commerce.ts:42',sql:`SELECT * FROM product_orders WHERE account_id=$1 AND id>$2 ORDER BY id ASC LIMIT 50`,params:['a50001','']}],
   index:[{name:'account_id,id',ddl:'CREATE INDEX bench_orders ON product_orders(account_id,id)',table:'product_orders'}]},
  {name:'product_tickets(account_id,id)',queries:[
    {id:'tickets',label:'工单列表（用户端，50 条）',source:'product-operations.ts:95',sql:`SELECT * FROM product_tickets WHERE account_id=$1 AND id>$2 ORDER BY id ASC LIMIT 50`,params:['a5001','']}],
   index:[{name:'account_id,id',ddl:'CREATE INDEX bench_tickets ON product_tickets(account_id,id)',table:'product_tickets'}]},
  {name:'product_reports(account_id,id)',queries:[
    {id:'reports',label:'举报列表（用户端，50 条）',source:'product-operations.ts:76',sql:`SELECT id,target_type,target_id,reason,status,resolution,created_at FROM product_reports WHERE account_id=$1 AND id>$2 ORDER BY id ASC LIMIT 50`,params:['a5001','']}],
   index:[{name:'account_id,id',ddl:'CREATE INDEX bench_reports ON product_reports(account_id,id)',table:'product_reports'}]},
  {name:'product_thread_members(account_id)',queries:[
    {id:'threads-typical',label:'会话线程列表，普通账号（20 条）',source:'product-social.ts:235',sql:threadsSql(),params:['a50000','',20]},
    {id:'threads-heavy',label:'会话线程列表，重度账号 a0（300 个线程，取 20 条）',source:'product-social.ts:235',sql:threadsSql(),params:['a0','',20]}],
   index:[{name:'account_id',ddl:'CREATE INDEX bench_members ON product_thread_members(account_id)',table:'product_thread_members'}]},
  {name:'product_invites(inviter_id)',queries:[
    {id:'invite-count-typical',label:'邀请人数，普通邀请人',source:'product-commerce.ts:205',sql:`SELECT count(*)::integer AS n FROM product_invites WHERE inviter_id=$1`,params:['a1500']},
    {id:'invite-count-heavy',label:'邀请人数，重度邀请人 a0（2,000 人）',source:'product-commerce.ts:205',sql:`SELECT count(*)::integer AS n FROM product_invites WHERE inviter_id=$1`,params:['a0']},
    {id:'invitees-heavy',label:'被邀请人列表，重度邀请人 a0（20 条）',source:'product-commerce.ts:217',sql:inviteesSql(),params:['a0','',20]}],
   index:[{name:'inviter_id',ddl:'CREATE INDEX bench_invites ON product_invites(inviter_id)',table:'product_invites'}]},
  {name:'billing.entries(tenant_id,user_id,id)',queries:[
    {id:'entries-typical',label:'账本流水，普通用户（最近 50 条）',source:'billing.ts:49',sql:`SELECT to_jsonb(e) value FROM billing.entries e WHERE tenant_id=$1 AND user_id=$2 AND ($3::bigint IS NULL OR id<$3::bigint) AND ($5='' OR kind=ANY(string_to_array($5,','))) ORDER BY id DESC LIMIT $4`,params:['t1','u50001',null,50,'']},
    {id:'entries-stale',label:'账本流水，历史多但近期无流水的用户 ustale（5,000 条，全部在表的最早 10%）',source:'billing.ts:49',sql:`SELECT to_jsonb(e) value FROM billing.entries e WHERE tenant_id=$1 AND user_id=$2 AND ($3::bigint IS NULL OR id<$3::bigint) AND ($5='' OR kind=ANY(string_to_array($5,','))) ORDER BY id DESC LIMIT $4`,params:['t0','ustale',null,50,'']},
    {id:'entries-heavy',label:'账本流水，重度用户 u0（50,000 条，最近 50 条）',source:'billing.ts:49',sql:`SELECT to_jsonb(e) value FROM billing.entries e WHERE tenant_id=$1 AND user_id=$2 AND ($3::bigint IS NULL OR id<$3::bigint) AND ($5='' OR kind=ANY(string_to_array($5,','))) ORDER BY id DESC LIMIT $4`,params:['t0','u0',null,50,'']}],
   index:[{name:'tenant_id,user_id,id',ddl:'CREATE INDEX bench_entries ON billing.entries(tenant_id,user_id,id)',table:'billing.entries'}]},
];
function collectionsSql(){return `SELECT x.*,COALESCE(p.name,w.name) AS name,COALESCE(p.kind,w.kind) AS kind,
        COALESCE(p.content->>'cover',w.content->>'cover') AS cover,
        COALESCE(p.id,wp.id) AS interaction_publication_id,
        COALESCE(to_jsonb(p)->>'author_name',to_jsonb(wp)->>'author_name',pa.display->>'name',wpa.display->>'name',wa.display->>'name','创作者') AS author_name,
        COALESCE(likes.total,0)::integer AS like_count,COALESCE(likes.own,0)::integer AS own_like_count,
        (COALESCE(likes.own,0)>0) AS liked,
        CASE WHEN COALESCE(p.id,wp.id) IS NOT NULL THEN
          ((COALESCE(likes.total,0)+COALESCE(p.read_count,wp.read_count,0))*100+COALESCE(p.heat_seed,wp.heat_seed,500))::integer
          ELSE 0 END AS heat,
        jsonb_build_object('cover',COALESCE(p.content,w.content)->'cover',
          'imageId',COALESCE(p.content,w.content)->'imageId',
          'artwork',jsonb_build_object('cover',COALESCE(p.content,w.content)->'artwork'->'cover','holo',COALESCE(p.content,w.content)->'artwork'->'holo'),
          'subtitle',COALESCE(p.content,w.content)->'subtitle',
          'introduction',COALESCE(p.content,w.content)->'introduction',
          'tags',COALESCE(p.content,w.content)->'tags') AS content,
        CASE WHEN x.work_id IS NOT NULL THEN w.id IS NOT NULL ELSE p.id IS NOT NULL AND pa.product_status='active'
          AND (p.account_id=$1 OR (p.visibility<>'private' AND p.moderation_status='approved'))
          AND ($5::boolean=false OR (p.age_rating='general' AND p.kind='character' AND p.moderation_status='approved'))
          AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block' AND ((b.account_id=$1 AND b.target_id=p.account_id) OR (b.target_id=$1 AND b.account_id=p.account_id))) END AS available
        FROM product_collections x LEFT JOIN shared_works p ON p.id=x.publication_id LEFT JOIN accounts pa ON pa.id=p.account_id LEFT JOIN personal_works w ON w.id=x.work_id AND w.account_id=$1
        LEFT JOIN accounts wa ON wa.id=w.account_id
        LEFT JOIN LATERAL (
          SELECT sp.* FROM shared_works sp JOIN accounts sa ON sa.id=sp.account_id
          WHERE x.work_id IS NOT NULL AND (sp.id=w.source_publication_id OR (sp.source_work_id=w.id AND sp.account_id=$1))
            AND sa.product_status='active' AND sp.moderation_status='approved' AND sp.visibility<>'private'
            AND ($5::boolean=false OR (sp.age_rating='general' AND sp.kind='character'))
            AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block' AND ((b.account_id=$1 AND b.target_id=sp.account_id) OR (b.target_id=$1 AND b.account_id=sp.account_id)))
          ORDER BY sp.updated_at DESC,sp.id LIMIT 1
        ) wp ON true
        LEFT JOIN accounts wpa ON wpa.id=wp.account_id
        LEFT JOIN LATERAL (
          SELECT sum(l.like_count) AS total,sum(l.like_count) FILTER (WHERE l.account_id=$1) AS own
          FROM product_likes l WHERE l.target_type='publication' AND l.target_id=COALESCE(p.id,wp.id)
        ) likes ON true
        WHERE x.account_id=$1 AND x.id>$2 AND ($3='' OR x.album_id=$3) ORDER BY x.id LIMIT $4`;}
function threadsSql(){return `SELECT t.*,m.through_seq,
        CASE WHEN t.kind='direct' THEN COALESCE((SELECT NULLIF(a.display->>'name','') FROM product_thread_members peer
          JOIN accounts a ON a.id=peer.account_id WHERE peer.thread_id=t.id AND peer.account_id<>$1 AND a.product_status='active' LIMIT 1),'已注销用户')
          ELSE t.title END AS display_name,
        latest.text AS last_message,latest.created_at AS last_message_at,
        (SELECT count(*)::integer FROM product_thread_messages x WHERE x.thread_id=t.id AND x.seq>m.through_seq AND x.account_id<>$1
          AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block' AND
            ((b.account_id=$1 AND b.target_id=x.account_id) OR (b.target_id=$1 AND b.account_id=x.account_id)))) AS unread_count
        FROM product_threads t JOIN product_thread_members m ON m.thread_id=t.id
        LEFT JOIN LATERAL (SELECT x.text,x.created_at FROM product_thread_messages x WHERE x.thread_id=t.id
          AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block' AND
            ((b.account_id=$1 AND b.target_id=x.account_id) OR (b.target_id=$1 AND b.account_id=x.account_id))) ORDER BY x.seq DESC LIMIT 1) latest ON true
        WHERE m.account_id=$1 AND m.active=true AND t.id>$2 ORDER BY t.id LIMIT $3`;}
function inviteesSql(){return `SELECT i.account_id AS id,i.account_id,a.display->>'name' AS name,i.bound_at,
      i.reward_snapshot,i.conversation_claimed_at,EXISTS(
        SELECT 1 FROM messages m JOIN conversations v ON v.id=m.conversation_id
        JOIN generation_jobs j ON j.account_id=v.account_id AND j.conversation_id=v.id AND j.request_id=m.request_id
        WHERE v.account_id=i.account_id AND m.role='assistant' AND m.active=true AND j.kind='turn' AND j.status='completed' AND j.created_at>=i.bound_at
      ) AS conversation_completed FROM product_invites i JOIN accounts a ON a.id=i.account_id
      WHERE i.inviter_id=$1 AND i.account_id>$2 ORDER BY i.account_id LIMIT $3`;}

// ---------- seeding ----------
async function seed(db:Database,label:string,statements:string[]){
  const started=performance.now();
  for(const statement of statements)await db.transaction(async client=>{await client.query('SET LOCAL session_replication_role=replica');await client.query(statement);});
  log('seeded',label,((performance.now()-started)/1000).toFixed(1)+'s');
}
const range=(total:number,run:(from:number,to:number)=>string)=>Array.from({length:Math.ceil(total/BATCH)},(_,i)=>run(i*BATCH,Math.min(total,(i+1)*BATCH)-1));
async function seedAccounts(db:Database){
  await seed(db,'accounts',range(ACC,(a,b)=>`INSERT INTO inventory.accounts(id,tenant_id,upstream_user_id,display,created_at,product_status)
    SELECT 'a'||g,'t'||(g%4),'u'||g,jsonb_build_object('name','用户'||g),now()-make_interval(secs=>g*30),'active' FROM generate_series(${a}::bigint,${b}::bigint) g`));
}
async function seedProduct(db:Database){
  await seedAccounts(db);
  await seed(db,'personas',range(N(150_200),(a,b)=>`INSERT INTO inventory.personas(id,account_id,name,description) SELECT 'p'||lpad((CASE WHEN g<200 THEN 2*(g*751) ELSE 2*g+1 END)::text,8,'0'),'a'||(CASE WHEN g<200 THEN 0 ELSE g%${ACC} END),'角色'||g,repeat('描述',30) FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await seed(db,'shared_works',range(N(60_300),(a,b)=>`INSERT INTO inventory.shared_works(id,account_id,kind,name,content,visibility,moderation_status,age_rating,read_count,heat_seed,created_at,updated_at)
    SELECT 'w'||lpad((CASE WHEN g<300 THEN 2*(g*200) ELSE 2*g+1 END)::text,8,'0'),'a'||(CASE WHEN g<300 THEN 0 ELSE g%${ACC} END),'character','作品'||g,jsonb_build_object('cover','c'||g,'tags',jsonb_build_array('x','y')),
      CASE WHEN g%10<7 THEN 'public' ELSE 'private' END,'approved','general',g%500,g%1000,now()-make_interval(secs=>g*60),now()-make_interval(secs=>g*30) FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await seed(db,'conversation_memories',range(N(1_000_300),(a,b)=>`INSERT INTO inventory.conversation_memories(id,conversation_id,text,enabled)
    SELECT 'm'||lpad(g::text,8,'0'),'c'||(CASE WHEN g<300 THEN 0 ELSE g%${N(150_000)} END),repeat('记忆',20)||g,g%10<9 FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await seed(db,'conversation_saves',range(N(100_100),(a,b)=>`INSERT INTO inventory.conversation_saves(id,conversation_id,name,snapshot,created_at)
    SELECT 's'||lpad(g::text,7,'0'),'c'||(CASE WHEN g<100 THEN 0 ELSE g%${N(50_000)} END),'存档'||g,jsonb_build_object('messages',repeat('x',500)),now()-make_interval(secs=>g*10) FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await seed(db,'product_albums',range(N(100_050),(a,b)=>`INSERT INTO inventory.product_albums(id,account_id,name) SELECT 'al'||lpad((CASE WHEN g<50 THEN 2*(g*2000) ELSE 2*g+1 END)::text,8,'0'),'a'||(CASE WHEN g<50 THEN 0 ELSE g%${ACC} END),'相册'||g FROM generate_series(${a}::bigint,${b}::bigint) g`));
  // a0's collections point at albums al0000000.. via a0's own album ids; other accounts' collections use the account's first album id (al<account>).
  await seed(db,'product_collections',range(N(600_400),(a,b)=>`INSERT INTO inventory.product_collections(id,account_id,publication_id,album_id,created_at)
    SELECT 'x'||lpad((CASE WHEN g<400 THEN 2*(g*1500) ELSE 2*g+1 END)::text,8,'0'),'a'||(CASE WHEN g<400 THEN 0 ELSE g%${ACC} END),'pub'||g,CASE WHEN g<400 THEN 'al'||lpad((2*((g%50)*2000))::text,8,'0') WHEN g%2=0 AND g%${ACC}>=50 THEN 'al'||lpad((2*(g%${ACC})+1)::text,8,'0') END,now()-make_interval(secs=>g*5) FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await seed(db,'product_orders',range(N(120_000),(a,b)=>`INSERT INTO inventory.product_orders(id,account_id,product_id,snapshot,status,created_at) SELECT 'o'||lpad(g::text,7,'0'),'a'||(g%${ACC}),'prod'||(g%20),'{}',CASE WHEN g%3=0 THEN 'paid' ELSE 'pending' END,now()-make_interval(secs=>g*20) FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await seed(db,'product_tickets',range(N(30_000),(a,b)=>`INSERT INTO inventory.product_tickets(id,account_id,subject,status,created_at,updated_at) SELECT 'tk'||g,'a'||(g%${ACC}),'工单'||g,CASE WHEN g%4=0 THEN 'open' ELSE 'closed' END,now()-make_interval(secs=>g*60),now()-make_interval(secs=>g*30) FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await seed(db,'product_ticket_messages',range(N(120_000),(a,b)=>`INSERT INTO inventory.product_ticket_messages(id,ticket_id,author_id,author_role,text,created_at) SELECT 'tm'||lpad(g::text,7,'0'),'tk'||(g%${N(30_000)}),'a'||(g%${ACC}),CASE WHEN g%2=0 THEN 'user' ELSE 'operator' END,repeat('消息',40),now()-make_interval(secs=>g*15) FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await seed(db,'product_reports',range(N(20_000),(a,b)=>`INSERT INTO inventory.product_reports(id,account_id,target_type,target_id,target_account_id,reason,status,created_at) SELECT 'r'||lpad(g::text,6,'0'),'a'||(g%${ACC}),'publication','w'||g,'a'||((g*7)%${ACC}),'举报原因'||g,CASE WHEN g%5=0 THEN 'open' ELSE 'resolved' END,now()-make_interval(secs=>g*90) FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await seed(db,'product_threads',range(N(100_300),(a,b)=>`INSERT INTO inventory.product_threads(id,owner_id,kind,title,created_at) SELECT (CASE WHEN g<300 THEN 'th'||lpad((2*(g*334))::text,8,'0') ELSE 'th'||lpad((2*g+1)::text,8,'0') END),'a'||g,'direct','线程'||g,now()-make_interval(secs=>g*20) FROM generate_series(${a}::bigint,${b}::bigint) g`));
  // two members per thread; the 300 heavy threads have a0 as one member.
  await seed(db,'product_thread_members',range(N(100_300),(a,b)=>`INSERT INTO inventory.product_thread_members(thread_id,account_id,active,through_seq)
    SELECT (CASE WHEN g<300 THEN 'th'||lpad((2*(g*334))::text,8,'0') ELSE 'th'||lpad((2*g+1)::text,8,'0') END),'a'||(CASE WHEN g<300 THEN 0 ELSE (g*13)%${ACC} END),true,0 FROM generate_series(${a}::bigint,${b}::bigint) g
    UNION ALL SELECT (CASE WHEN g<300 THEN 'th'||lpad((2*(g*334))::text,8,'0') ELSE 'th'||lpad((2*g+1)::text,8,'0') END),'a'||((g*13+1+CASE WHEN g<300 THEN g ELSE 0 END)%${ACC}),true,0 FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await seed(db,'product_thread_messages',range(N(600_000),(a,b)=>`INSERT INTO inventory.product_thread_messages(id,thread_id,account_id,seq,text,created_at)
    SELECT 'tmsg'||lpad(g::text,8,'0'),'th'||lpad((2*(300+g/6)+1)::text,8,'0'),'a'||((((300+g/6)*13)+(g%2))%${ACC}),g%6+1,repeat('聊',20),now()-make_interval(secs=>g*2) FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await seed(db,'product_invites',range(N(60_000),(a,b)=>`INSERT INTO inventory.product_invites(account_id,code,inviter_id,bound_at) SELECT 'a'||(g+10),'code'||g,CASE WHEN g<2000 THEN 'a0' ELSE 'a'||(1+g%3000) END,now()-make_interval(secs=>g*40) FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await seed(db,'billing.entries',[
    ...range(N(1_500_000),(a,b)=>`INSERT INTO billing.entries(tenant_id,user_id,operation_id,kind,amount,reason,created_at) SELECT CASE WHEN g%30=0 OR (g<${N(150_000)} AND g%30=1) THEN 't0' ELSE 't'||((g%${ACC})%4) END,CASE WHEN g%30=0 THEN 'u0' WHEN g<${N(150_000)} AND g%30=1 THEN 'ustale' ELSE 'u'||(g%${ACC}) END,'op'||g,CASE WHEN g%5=0 THEN 'adjust' ELSE 'consume' END,-(g%100),'turn',now()-make_interval(secs=>(${N(1_500_000)}-g)) FROM generate_series(${a}::bigint,${b}::bigint) g`),
    ]);
  // support events are rare (1/199 of the stream) and absent for tenant t3 after the first 5,000 events; the account is pseudo-random, so tenants interleave.
  await seed(db,'product_events',range(N(2_000_000),(a,b)=>`INSERT INTO inventory.product_events(account_id,kind,resource_id,payload,created_at)
    SELECT 'a'||((g*7919)%${ACC}),CASE WHEN g%199=0 AND (((g*7919)%${ACC})%4<>3 OR g<5000) THEN CASE WHEN g%2=0 THEN 'support_reply' ELSE 'support_ticket_changed' END
      ELSE (ARRAY['like','comment','follow','message','review','order','system'])[g%7+1] END,'tk'||(g%${N(30_000)}),'{}',now()-make_interval(secs=>(${N(2_000_000)}-g)/4) FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await db.query('VACUUM (ANALYZE)');
}
async function seedProvenance(db:Database){
  const total=PROV,assets=Math.round(PROV/2);
  await seed(db,'content_provenance_records',range(total,(a,b)=>`INSERT INTO inventory.content_provenance_records(id,tenant_id,account_id,job_id,step_name,conversation_id,request_id,created_at,content_type,content,content_hash,metadata,producer_name,algorithm_name,model,configuration_status)
    SELECT 'cp'||lpad(g::text,8,'0'),'t'||((g%${ACC})%4),'a'||(g%${ACC}),'job'||g,'answer','c'||(g%${N(150_000)}),'req'||g,now()-make_interval(secs=>(${total}-g)*2592000.0/${total}),'text',repeat('生成内容',60),md5(g::text),jsonb_build_object('label','x'),'producer','algo','model-'||(g%4),'configured' FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await seed(db,'content_output_assets',range(Math.round(total*0.4),(a,b)=>`INSERT INTO inventory.content_output_assets(record_id,tenant_id,account_id,job_id,step_name,produce_id,attachment_id,file_name,mime_type,content_hash,content_bytes,original_created_at,registered_at,artifact_hash)
    SELECT 'cp'||lpad(g::text,8,'0'),'t'||((g%${ACC})%4),'a'||(g%${ACC}),'job'||g,'answer','prod'||g,gen_random_uuid(),'f'||g||'.txt','text/plain; charset=utf-8',md5(g::text),'\\x00'::bytea,now(),now(),encode(sha256('\\x00'::bytea),'hex') FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await seed(db,'assets',range(assets,(a,b)=>`INSERT INTO inventory.assets(id,account_id,object_key,status,width,height,bytes,updated_at) SELECT 'im'||lpad(g::text,8,'0'),'a'||(g%${ACC}),'k/'||g,'ready',512,512,10000,now()-make_interval(secs=>g*20) FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await db.query('VACUUM (ANALYZE) inventory.content_provenance_records');await db.query('VACUUM (ANALYZE) inventory.content_output_assets');await db.query('VACUUM (ANALYZE) inventory.assets');
}
async function seedAudit(db:Database){
  // Time-ordered like production appends: record g is at (g/AUDIT) of the 30 days. 10% have no linked account (unlinked). Same mix as bench-audit-records.local.ts.
  await seed(db,'security_audit_records',range(AUDIT,(a,b)=>`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id)
    SELECT 'r'||g,'d'||g,CASE WHEN g%10=0 THEN 'card_publication_review' ELSE 'chat_detection' END,now()-make_interval(secs=>((${AUDIT}-g)*2592000.0/${AUDIT})::float8),
      CASE WHEN g%3=0 THEN 'R'||(1+g%4) WHEN g%3=1 THEN (ARRAY['high','medium','low','none'])[g%4+1] END,CASE WHEN g%5=0 THEN 'porn,abuse' END,'pass',repeat('内容',20),'{"Labels":[]}',
      jsonb_build_object('source',CASE WHEN g%3=0 THEN 'realtime_guardrail' WHEN g%7=0 THEN 'frozen_work_moderation' ELSE 'cloud_sync' END,'direction',CASE WHEN g%2=0 THEN 'input' ELSE 'output' END,'status','detected','request_id','q'||g,'extra',repeat('x',100)),
      CASE WHEN g%10=9 THEN NULL ELSE 'a'||((g*7919)%${ACC}) END,CASE WHEN g%10=9 THEN NULL ELSE 't'||(((g*7919)%${ACC})%4) END FROM generate_series(${a}::bigint,${b}::bigint) g`));
  await db.query('VACUUM (ANALYZE) business_archive.security_audit_records');
}
async function seedPrompts(db:Database,repository:PgPromptRepository){
  await repository.initialize();
  const prompts=N(1000),dealers=40;
  await db.transaction(async client=>{
    const section=(i:number)=>({id:'s'+i,title:'章节'+i,body:'这是一段提示词正文。'.repeat(60)+' {{name}}',enabled:true,includeTitle:true,headingLevel:2});
    const content={sections:Array.from({length:8},(_,i)=>section(i)),variables:[{id:'name',name:'name',label:'名称',group:'',description:'',type:'text',source:'admin',required:true}],configText:'{}'};
    const version=(n:number,visibility:string)=>({name:'方案',purpose:'用途',tags:['中文'],visibility,content,version:n,published_at:'2026-12-01T00:00:00.000Z',note:'',checksum:'0'.repeat(64),renderer_version:'1',revision:n});
    // 960 tenant-owned (40 dealers x 24, private, 3 versions) and 40 platform prompts (owner null, public, 3 versions).
    await client.query(`INSERT INTO business_prompt.prompt_schemes(id,document)
      SELECT 'pr'||lpad(g::text,5,'0'),$1::jsonb||jsonb_build_object('id','pr'||lpad(g::text,5,'0'),'name','方案'||g,'owner_id',CASE WHEN g%25=0 THEN NULL ELSE 'tenant-'||(g%${dealers}) END,'visibility',CASE WHEN g%25=0 THEN 'public' ELSE 'private' END,'updated_at',to_char(now()-make_interval(secs=>g*60),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
      FROM generate_series(1,${prompts}) g`,[JSON.stringify({archived:false,revision:3,purpose:'用途',tags:['中文','标签'+1],tag_colors:{},content,versions:[version(1,'public'),version(2,'public'),version(3,'public')]})]);
  });
  await db.query('VACUUM (ANALYZE) business_prompt.prompt_schemes');
}

// ---------- main ----------
mkdirSync(outDir,{recursive:true});
const keptFile=new URL(process.env.BENCH_KEPT_FILE??'kept-db.txt',outDir);
const reuse=process.env.BENCH_REUSE==='1'&&existsSync(keptFile);
const temp=reuse?undefined:await localCaseDatabase();
const config=reuse?(()=>{const name=readFileSync(keptFile,'utf8').trim();assert.match(name,/^xyuno_case_[a-f0-9]{32}$/);return {host:'127.0.0.1',port:5432,database:name};})():temp!.config;
if(process.env.BENCH_KEEP==='1'&&temp)writeFileSync(keptFile,config.database+'\n');
const db=new Database(config,'inventory'),cases=new Database(config,'public');
const measurement=new pg.Client(config);
const report:Record<string,unknown>={};
try{
  const started=new Date();
  if(!reuse){
    await db.migrate();await db.query('CREATE SCHEMA IF NOT EXISTS billing');
    for(const component of ['billing','product','email','sessions','control'] as const)await db.transaction(async client=>{await migrateComponent(client,component,component==='billing'?'billing':undefined);});
    await migrateCaseSchema(cases);
    if(ONLY.has('pg3')||ONLY.has('pg6'))await seedProduct(db);
    if(ONLY.has('pg9')||ONLY.has('pg9prov')){
      if(!ONLY.has('pg3')&&!ONLY.has('pg6'))await seedAccounts(db);   // the image rows join their owner account
      await seedProvenance(db);
    }
    if(ONLY.has('pg9'))await seedAudit(cases);
    if(ONLY.has('pg5'))await seedPrompts(cases,new PgPromptRepository(cases));
  }
  await measurement.connect();
  await measurement.query('SET max_parallel_workers_per_gather=0');await measurement.query('SET jit=off');
  await measurement.query('SET search_path TO inventory, public');
  const settings=Object.fromEntries((await measurement.query(`SELECT name,current_setting(name) AS value FROM pg_settings WHERE name IN ('shared_buffers','work_mem','effective_cache_size','random_page_cost','max_parallel_workers_per_gather','jit')`)).rows.map(r=>[r.name,r.value]));
  report.environment={cpus:cpus().length,memory_gib:+(totalmem()/2**30).toFixed(0),loadavg_start:loadavg().map(v=>+v.toFixed(1)),postgres:(await measurement.query('SHOW server_version')).rows[0].server_version,settings,scale:SCALE,repeats:REPEATS};
  const sizes=(await measurement.query(`SELECT n.nspname||'.'||c.relname AS name,c.reltuples::bigint AS rows,pg_size_pretty(pg_total_relation_size(c.oid)) AS size FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind='r' AND n.nspname IN ('inventory','billing','business_archive','business_prompt') AND c.reltuples>1000 ORDER BY pg_total_relation_size(c.oid) DESC LIMIT 25`)).rows;
  report.tables=sizes;log('tables',JSON.stringify(sizes));

  if(ONLY.has('pg3')){
    const results:unknown[]=[];
    for(const group of groups){
      const before=[];for(const q of group.queries)before.push({q,summary:await measure(measurement,q.sql,q.params)});
      // Indexes of a group are created one after another; every step is measured with the indexes built so far.
      const steps:{index:string;build_ms:number;size_mb:number;queries:{id:string;summary:Summary}[]}[]=[];
      for(const index of group.index){
        const name=index.ddl.split(' ')[2]!,t=performance.now();await measurement.query(index.ddl);
        const build_ms=Math.round(performance.now()-t),size_mb=+(Number((await measurement.query(`SELECT pg_relation_size(c.oid) AS bytes FROM pg_class c WHERE c.relname=$1`,[name])).rows[0].bytes)/1048576).toFixed(1);
        await measurement.query(`ANALYZE ${index.table}`);
        const queries=[];for(const q of group.queries)queries.push({id:q.id,summary:await measure(measurement,q.sql,q.params)});
        steps.push({index:index.name,build_ms,size_mb,queries});
      }
      for(const index of group.index)await measurement.query(`DROP INDEX IF EXISTS ${index.table.includes('.')?index.table.split('.')[0]+'.':''}${index.ddl.split(' ')[2]}`);
      for(const index of group.index)await measurement.query(`ANALYZE ${index.table}`);
      results.push({group:group.name,steps:steps.map(({index,build_ms,size_mb})=>({index,build_ms,size_mb})),queries:before.map((b,i)=>({id:b.q.id,label:b.q.label,source:b.q.source,before:b.summary,after:steps.map(step=>({index:step.index,summary:step.queries[i]!.summary}))}))});
      for(const r of (results.at(-1) as {queries:{id:string;before:Summary;after:{index:string;summary:Summary}[]}[]}).queries)log('PG3',r.id,'前',fmt(r.before),...r.after.map(a=>'| 加 '+a.index+' 后 '+fmt(a.summary)));
    }
    report.pg3=results;
  }

  if(ONLY.has('pg6')){
    const kinds=`e.kind IN ('support_ticket_changed','support_reply') AND ($1::text IS NULL OR a.tenant_id=$1)`;
    const maxSql=`SELECT COALESCE(MAX(e.seq),0)::text cursor FROM product_events e JOIN accounts a ON a.id=e.account_id WHERE ${kinds}`;
    const pageSql=`SELECT e.seq::text seq,e.resource_id ticket_id FROM product_events e JOIN accounts a ON a.id=e.account_id WHERE ${kinds} AND e.seq>$2 ORDER BY e.seq LIMIT 1001`;
    const scopes:[string,string|null][]=[['超级管理员（全部租户）',null],['常规租户 t1',  't1'],['支持事件稀少的租户 t3（最近一次在序号约 5,000 处）','t3']];
    const rows:unknown[]=[];
    const run=async(label:string)=>{
      for(const [name,tenant] of scopes){
        const cursor=(await measurement.query(maxSql,[tenant])).rows[0].cursor as string;
        const a=await measure(measurement,maxSql,[tenant]),b=await measure(measurement,pageSql,[tenant,cursor]);
        rows.push({state:label,scope:name,tenant,cursor,max_seq:a,page_after_cursor:b});log('PG6',label,name,'MAX',fmt(a),'| 页',fmt(b));
      }
    };
    await run('现状');
    const t=performance.now();await measurement.query(`CREATE INDEX bench_support_seq ON product_events(seq) WHERE kind IN ('support_ticket_changed','support_reply')`);
    const build_ms=Math.round(performance.now()-t),size_mb=+(Number((await measurement.query(`SELECT pg_relation_size('bench_support_seq') bytes`)).rows[0].bytes)/1048576).toFixed(2);
    await measurement.query('ANALYZE product_events');await run('候选：部分索引 product_events(seq) WHERE kind IN (…)');
    await measurement.query('DROP INDEX bench_support_seq');await measurement.query('ANALYZE product_events');
    report.pg6={rows,candidate_index:{build_ms,size_mb}};
  }

  if(ONLY.has('pg5')){
    const repository=new PgPromptRepository(cases),service=new PromptsService(repository);
    const captured:Captured[]=[];spy(cases,captured);
    const dealer={id:'dealer-7',role:'dealer',tenant_id:'tenant-7',name:'d'},root={id:'root',role:'superadmin',tenant_id:null,name:'root'};
    // The tenant-owned part of the filter and the page: only fields of the page leave the database (an estimate of the pushdown, semantics not verified against the service).
    const visible=`(document->>'owner_id'=$1 OR (document->>'owner_id' IS NULL AND document @? '$.versions[*] ? (@.visibility=="public")'))`;
    const pageSql=`SELECT id,document->>'name' name,document->>'updated_at' updated_at FROM business_prompt.prompt_schemes WHERE ${visible} ORDER BY document->>'updated_at' DESC,id LIMIT 20`;
    const countSql=`SELECT count(*) FROM business_prompt.prompt_schemes WHERE ${visible}`;
    const scales:unknown[]=[];
    const stage=async(count:number)=>{
      const rows:unknown[]=[];
      for(const [name,actor] of [['代理商（租户 tenant-7）',dealer],['超级管理员',root]] as const){
        const wall:number[]=[];let items=0,total=0;
        for(let i=0;i<REPEATS+1;i++){captured.length=0;const t=performance.now();const r=await service.read(actor,[],new Map([['page','1'],['page_size','20']])) as {items:unknown[];total:number};wall.push(performance.now()-t);items=r.items.length;total=r.total;}
        const statements=await explainCaptured(measurement,captured);wall.shift();
        rows.push({actor:name,wall_ms_median:+[...wall].sort((a,b)=>a-b)[Math.floor(wall.length/2)]!.toFixed(1),returned:items,total_visible:total,statements});
        log('PG5',count,'个方案',name,'整请求中位',(rows.at(-1) as {wall_ms_median:number}).wall_ms_median,'ms；',statements.map(x=>fmt(x.summary)).join(' | '));
      }
      const info=(await measurement.query(`SELECT count(*) n,sum(octet_length(document::text)) bytes FROM business_prompt.prompt_schemes`)).rows[0];
      const pushdown:Record<string,Summary>={page:await measure(measurement,pageSql,['tenant-7']),count:await measure(measurement,countSql,['tenant-7'])};
      await measurement.query(`CREATE INDEX bench_prompt_owner ON business_prompt.prompt_schemes((document->>'owner_id'))`);
      await measurement.query(`CREATE INDEX bench_prompt_platform ON business_prompt.prompt_schemes(id) WHERE document->>'owner_id' IS NULL`);
      await measurement.query('ANALYZE business_prompt.prompt_schemes');
      pushdown.page_with_indexes=await measure(measurement,pageSql,['tenant-7']);pushdown.count_with_indexes=await measure(measurement,countSql,['tenant-7']);
      await measurement.query('DROP INDEX business_prompt.bench_prompt_owner');await measurement.query('DROP INDEX business_prompt.bench_prompt_platform');await measurement.query('ANALYZE business_prompt.prompt_schemes');
      log('PG5 下推估算',count,'个方案：页',fmt(pushdown.page!),'| 带 owner_id 表达式索引和平台方案部分索引',fmt(pushdown.page_with_indexes!));
      scales.push({prompts:Number(info.n),document_bytes:Number(info.bytes),rows,pushdown_estimate:pushdown});
    };
    await stage(N(1000));
    // The same data set at five times the prompt count (copies of the existing documents with new ids).
    await cases.query(`INSERT INTO business_prompt.prompt_schemes(id,document) SELECT 'px'||k||'_'||id,jsonb_set(document,'{id}',to_jsonb('px'||k||'_'||id)) FROM business_prompt.prompt_schemes,generate_series(1,4) k`);
    await cases.query('VACUUM (ANALYZE) business_prompt.prompt_schemes');
    await stage(N(5000));
    report.pg5={scales};
    delete (cases as unknown as {transaction?:unknown}).transaction;
  }

  if(ONLY.has('pg9')||ONLY.has('pg9prov')){
    const out:Record<string,unknown>={};
    const spyDb=(d:Database)=>{const sink:Captured[]=[];spy(d,sink);return sink;};
    if(ONLY.has('pg9')){
    await measurement.query('SET search_path TO public');
    const sink=spyDb(cases);
    const periodOf=(days:number):AuditPeriod=>({days,time_zone:'Asia/Shanghai',start_at:new Date(Date.now()-days*86400e3).toISOString(),end_at:new Date(Date.now()+60e3).toISOString(),grain:'day',counting_unit:'scan_record'});
    const users:unknown[]=[];
    for(const days of [7,30]){
      const wall:number[]=[];let total=0;
      for(let i=0;i<3;i++){sink.length=0;const s=performance.now();const r=await readAuditUsers(cases,{superadmin:true},periodOf(days),{page:1,page_size:20,q:'',risk:'all'});wall.push(performance.now()-s);total=r.total;}
      const statements=await explainCaptured(measurement,sink,2);
      users.push({days,records_in_period:Number((await measurement.query(`SELECT count(*) n FROM business_archive.security_audit_records WHERE request_time>=$1`,[periodOf(days).start_at])).rows[0].n),wall_ms_median:+[...wall].sort((a,b)=>a-b)[1]!.toFixed(0),accounts_total:total,statement_count:statements.length,statements:statements.map(s=>({text:s.text,summary:s.summary}))});
      log('PG9 users',days,'天，整请求',(users.at(-1) as {wall_ms_median:number}).wall_ms_median,'ms，语句',statements.length,'条');
    }
    out.users=users;
    }
    await measurement.query('SET search_path TO inventory, public');
    const store=new PgProvenanceStore(db),sink2=spyDb(db),provenance:unknown[]=[];
    const day=(ago:number)=>new Date(Date.now()-ago*86400e3).toISOString().slice(0,10);
    // Per page: wall time of the whole request (median of REPEATS runs after one warm-up) and, from EXPLAIN (ANALYZE, BUFFERS) of every statement it ran,
    // the blocks touched (shared hit + read) and their sum. Every filter family of the list has a case; the data has no generation jobs, filing settings or
    // example rows, so input_summary/filing_status/produce_id cases measure the cost of evaluating the join and filter over every row.
    const scenarios:[string,{superadmin:boolean;tenant_id?:string},Record<string,string>][]=[
      ['无筛选，第 1 页',{superadmin:true},{page:'1',page_size:'25'}],
      ['按日期筛选 7 天，第 1 页',{superadmin:true},{page:'1',page_size:'25',start_date:day(7)}],
      ['无筛选，第 400 页',{superadmin:true},{page:'400',page_size:'25'}],
      ['租户 t1，第 1 页',{superadmin:false,tenant_id:'t1'},{page:'1',page_size:'25'}],
      ['q 子串（账号），第 1 页',{superadmin:true},{page:'1',page_size:'25',q:'a1234'}],
      ['content_type=image，第 1 页',{superadmin:true},{page:'1',page_size:'25',content_type:'image'}],
      ['content_name 子串，第 1 页',{superadmin:true},{page:'1',page_size:'25',content_name:'生成内容'}],
      ['task_id 子串，第 1 页',{superadmin:true},{page:'1',page_size:'25',task_id:'job1234'}],
      ['input_summary 子串，第 1 页',{superadmin:true},{page:'1',page_size:'25',input_summary:'输入'}],
      ['attachment_status=linked，第 1 页',{superadmin:true},{page:'1',page_size:'25',attachment_status:'linked'}],
      ['produce_id 子串，第 1 页',{superadmin:true},{page:'1',page_size:'25',produce_id:'prod1234'}],
      ['filing_status=not_recorded，第 1 页',{superadmin:true},{page:'1',page_size:'25',filing_status:'not_recorded'}],
      ['user_query 子串，第 1 页',{superadmin:true},{page:'1',page_size:'25',user_query:'用户1234'}],
    ];
    for(const [name,scope,query] of scenarios){
      const wall:number[]=[];let total=0,count=0;
      await store.list(scope,{...query});                                     // warm-up
      for(let i=0;i<REPEATS;i++){sink2.length=0;const s=performance.now();const r=await store.list(scope,{...query});wall.push(performance.now()-s);total=r.total;count=r.items.length;}
      const statements=await explainCaptured(measurement,sink2,2);
      const blocks=statements.reduce((n,s)=>n+s.summary.hit+s.summary.read,0);
      provenance.push({case:name,wall_ms_median:+[...wall].sort((a,b)=>a-b)[Math.floor(wall.length/2)]!.toFixed(0),wall_ms_runs:wall.map(v=>+v.toFixed(0)),total,returned:count,statement_count:statements.length,blocks_total:blocks,read_blocks_total:statements.reduce((n,s)=>n+s.summary.read,0),temp_blocks_total:statements.reduce((n,s)=>n+s.summary.temp,0),statements:statements.map(s=>({text:s.text,summary:s.summary}))});
      log('PG9 provenance',name,'整请求',(provenance.at(-1) as {wall_ms_median:number}).wall_ms_median,'ms，总数',total,'，返回',count,'，语句',statements.length,'条，块',blocks.toLocaleString('en'));
    }
    out.provenance=provenance;report.pg9=out;
  }
  (report.environment as Record<string,unknown>).loadavg_end=loadavg().map(v=>+v.toFixed(1));
  (report.environment as Record<string,unknown>).wall_minutes=+((Date.now()-started.getTime())/60000).toFixed(1);
  const file=new URL(`client-${Date.now()}.json`,outDir);writeFileSync(file,JSON.stringify(report,null,1));console.log('结果已写入',file.pathname);
}finally{
  await measurement.end().catch(()=>{});await db.close();await cases.close();
  if(temp&&process.env.BENCH_KEEP!=='1')await temp.close();
  else if(process.env.BENCH_KEEP==='1')console.log('数据库保留：',config.database,'（用完必须手动 DROP DATABASE）');
}
