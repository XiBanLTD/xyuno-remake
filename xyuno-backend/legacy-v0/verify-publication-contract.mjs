import { legacyDependencyParent } from '../../tools/business-v0-local/legacy-dependencies.mjs';
import { prepareWorkflowBaseline } from '../../tools/business-v0-local/prepare-baseline.mjs';
// Isolated PostgreSQL verification of the real fixed legacy publication transaction methods.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const legacy = prepareWorkflowBaseline();
const deps = createRequire(`${root}/xyuno-backend/services/xinyuzhou-api/package.json`);
const exports = JSON.parse(readFileSync(`${legacy}/packages/xinyuzhou-contracts/package.json`)).exports;
registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@xinyuzhou/contracts' || specifier.startsWith('@xinyuzhou/contracts/')) {
    const key = specifier === '@xinyuzhou/contracts' ? '.' : `.${specifier.slice('@xinyuzhou/contracts'.length)}`;
    return { url: pathToFileURL(`${legacy}/packages/xinyuzhou-contracts/${exports[key]}`).href, shortCircuit: true };
  }
  if (context.parentURL?.startsWith(pathToFileURL(legacy + '/').href) && !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:'))
    return next(specifier, { ...context, parentURL: legacyDependencyParent(legacy, context.parentURL) });
  return next(specifier, context);
} });
const { Database } = await import(`${legacy}/services/xinyuzhou-api/backend/db/database.mjs`);
const { ProductService } = await import(`${legacy}/services/xinyuzhou-api/backend/product/service.mjs`);
const dsn = new URL(JSON.parse(readFileSync(`${root}/.runtime/dev-admin/environment.json`)).WEBAPP2_DATABASE_URL);
assert.equal(dsn.hostname,'localhost');
assert.match(dsn.searchParams.get('host'),/^\/private\/tmp\/xyuno-admin-pg-/);
const metadataPath=`${root}/.runtime/business-v0-local/baseline-metadata.json`;
if(existsSync(metadataPath)){
 const meta=JSON.parse(readFileSync(metadataPath));assert.match(meta.database,/^xyuno_v0_readonly_[a-f0-9]{12}$/);dsn.pathname='/'+meta.database;
}else{
 // No running harness is required. Touch only a random schema in the verified
 // isolated local PostgreSQL instance, never existing application schemas.
 dsn.pathname='/postgres';
}
const schema='publication_contract_'+randomBytes(6).toString('hex');
const db=new Database(dsn.href,schema,4),service=new ProductService(db);
const actor={id:'operator-a',role:'dealer',tenant_id:'tenant-a'};
const results=[],check=async(name,fn)=>{await fn();results.push(name);};
const call=(review,body,key,principal=actor)=>service.adminHandle({actor:principal,method:'POST',path:`/admin/v1/product/reviews/${review}/decision`,body,requestId:key});
const receipt=(review,body,key,principal=actor)=>service.adminHandle({actor:principal,method:'GET',path:`/admin/v1/product/reviews/${review}/receipt`,url:new URL('http://local/?'+new URLSearchParams({request_id:key,expected_attempt:body.expectedAttempt,status:body.status,reason:body.reason,age_rating:body.age_rating}))});
const isCode=code=>error=>error.code===code;
let initialized=false;
try{
 await db.migrate();initialized=true;await service.migrate();await db.query(readFileSync(`${root}/xyuno-backend/legacy-v0/workflows.sql`,'utf8'));
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('owner','tenant-a','owner','{}')");
 const snapshot={kind:'character',name:'Immutable submitted name',content:{description:'Submitted text'}};
 const seed=async(id,publication)=>{
  await db.query("INSERT INTO shared_works(id,account_id,kind,name,content,visibility,moderation_status) VALUES($1,'owner','character','Before approval','{}','private','pending')",[publication]);
  await db.query("INSERT INTO product_reviews(id,account_id,work_id,publication_id,source_revision,snapshot,requested_visibility) VALUES($1,'owner','work-source',$2,7,$3,'unlisted')",[id,publication,JSON.stringify(snapshot)]);
 };
 await seed('review-original','pub-original');
 const body={status:'approved',reason:'Verified adult publication',age_rating:'adult',expectedAttempt:'review-original'};
 await check('cross tenant decision and receipt denied',async()=>{const other={...actor,tenant_id:'tenant-b'};await assert.rejects(call('review-original',body,'publication-cross-1',other),isCode('not_found'));await assert.rejects(receipt('review-original',body,'publication-cross-1',other),isCode('not_found'));});
 await check('wrong attempt cannot mutate pending publication',async()=>{await assert.rejects(call('review-original',{...body,expectedAttempt:'other-review'},'publication-stale-1'),isCode('case_superseded'));assert.equal((await db.query("SELECT status FROM product_reviews WHERE id='review-original'")).rows[0].status,'pending');});
 const applied=await call('review-original',body,'publication-approve-1');
 await check('approval preserves submitted snapshot, visibility and selected adult rating',async()=>{const p=(await db.query("SELECT * FROM shared_works WHERE id='pub-original'")).rows[0];assert.equal(p.visibility,'unlisted');assert.equal(p.age_rating,'adult');assert.equal(p.name,snapshot.name);assert.deepEqual(p.content,snapshot.content);assert.equal(p.revision,1);assert.equal(applied.reason,body.reason);});
 await check('original key replay and receipt cause one event and audit',async()=>{assert.deepEqual(await call('review-original',body,'publication-approve-1'),JSON.parse(JSON.stringify(applied)));assert.deepEqual((await receipt('review-original',body,'publication-approve-1')).result,JSON.parse(JSON.stringify(applied)));assert.equal((await db.query("SELECT count(*)::int n FROM product_events WHERE kind='work_reviewed'")).rows[0].n,1);assert.equal((await db.query('SELECT count(*)::int n FROM product_operations')).rows[0].n,1);});
 await check('same key changed rating or reason conflicts',async()=>{await assert.rejects(call('review-original',{...body,age_rating:'general'},'publication-approve-1'),isCode('idempotency_conflict'));await assert.rejects(receipt('review-original',{...body,reason:'different'},'publication-approve-1'),isCode('idempotency_conflict'));});
 await check('another actor cannot own the receipt',async()=>assert.deepEqual(await receipt('review-original',body,'publication-approve-1',{...actor,id:'other-operator'}),{found:false}));
 await seed('review-race','pub-race');
 await check('opposing concurrent decisions produce one effect and one receipt',async()=>{const r=await Promise.allSettled([call('review-race',{...body,expectedAttempt:'review-race'},'publication-race-1'),call('review-race',{...body,status:'rejected',expectedAttempt:'review-race'},'publication-race-2',{...actor,id:'other-operator'})]);assert.equal(r.filter(x=>x.status==='fulfilled').length,1);assert.equal(r.find(x=>x.status==='rejected').reason.code,'already_decided');assert.equal((await db.query("SELECT count(*)::int n FROM product_admin_requests WHERE request_id LIKE 'publication-race-%'")).rows[0].n,1);});
 await seed('review-superseded','pub-superseded');
 await db.query("UPDATE product_reviews SET status='cancelled',reason='已提交新版本',decided_at=now() WHERE id='review-superseded'");
 await db.query("INSERT INTO product_reviews(id,account_id,work_id,publication_id,source_revision,snapshot,requested_visibility) VALUES('review-new','owner','work-source','pub-superseded',8,$1,'public')",[JSON.stringify(snapshot)]);
 await check('cancelled round cannot approve a new review on the same publication',async()=>{await assert.rejects(call('review-superseded',{...body,expectedAttempt:'review-superseded'},'publication-obsolete-1'),isCode('already_decided'));assert.equal((await db.query("SELECT status FROM product_reviews WHERE id='review-new'")).rows[0].status,'pending');assert.equal((await db.query("SELECT revision FROM shared_works WHERE id='pub-superseded'")).rows[0].revision,0);});
 await db.query("INSERT INTO review_ticket_operators(id,tenant_id,digest,expires_at) VALUES('restricted','tenant-a','isolated-test',now()+interval '1 hour'),('foreign','tenant-b','foreign-test',now()+interval '1 hour'),('expired','tenant-a','expired-test',now()-interval '1 hour')");
 await check('authority directory returns active same-tenant restricted identities without digests',async()=>{const r=await service.adminHandle({actor,method:'GET',path:'/admin/v1/product/reviewers'});assert.deepEqual(r.items.map(x=>x.id),['restricted']);assert.equal(r.items[0].access,'review_tickets');assert.equal('digest' in r.items[0],false);});
 await check('restricted actor can query publication receipt but never report or reviewer directory',async()=>{const restricted={id:'restricted',role:'admin',tenant_id:'tenant-a',access:'review_tickets'};assert.deepEqual(await receipt('review-original',body,'publication-approve-1',restricted),{found:false});await assert.rejects(service.adminHandle({actor:restricted,method:'GET',path:'/admin/v1/product/reviewers'}),isCode('permission_denied'));await assert.rejects(service.adminHandle({actor:restricted,method:'GET',path:'/admin/v1/product/reports'}),isCode('permission_denied'));});
 console.log(JSON.stringify({passed:results.length,results,baseline:legacy,isolation:'random schema, dropped after verification'}));
}finally{clearInterval(service.dashboardSampler);if(initialized)await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);await db.pool.end();}
