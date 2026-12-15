import { legacyDependencyParent } from './legacy-dependencies.mjs';
import { prepareWorkflowBaseline } from './prepare-baseline.mjs';
// Isolated PostgreSQL verification of the real legacy report transaction methods.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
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
const { BrowserSessions } = await import(`${legacy}/services/xinyuzhou-api/backend/auth/browser-sessions.mjs`);
const { ProductService } = await import(`${legacy}/services/xinyuzhou-api/backend/product/service.mjs`);
const meta = JSON.parse(readFileSync(`${root}/.runtime/business-v0-local/baseline-metadata.json`));
const dsn = new URL(JSON.parse(readFileSync(`${root}/.runtime/dev-admin/environment.json`)).WEBAPP2_DATABASE_URL);
assert.equal(dsn.hostname, 'localhost');
assert.match(dsn.searchParams.get('host'), /^\/private\/tmp\/xyuno-admin-pg-/);
assert.match(meta.database, /^xyuno_v0_readonly_[a-f0-9]{12}$/);
dsn.pathname = '/' + meta.database;
const schema = 'report_contract_' + randomBytes(6).toString('hex');
const db = new Database(dsn.href, schema, 3);
const service = new ProductService(db);
const actor = { id: 'operator-a', role: 'dealer', tenant_id: 'tenant-a' };
const results = [];
const check = async (name, fn) => { await fn(); results.push(name); };
const call = (body, key, report = 'report-none', principal = actor) => service.adminHandle({actor: principal, method:'POST',path:`/admin/v1/product/reports/${report}/resolve`,body,requestId:key});
const receipt = (body, key, report = 'report-none', principal = actor) => service.adminHandle({actor: principal,method:'GET',path:`/admin/v1/product/reports/${report}/receipt`,url:new URL('http://local/?'+new URLSearchParams({request_id:key,expected_revision:String(body.expectedRevision),resolution:body.resolution,action:body.action}))});
const error = code => e => e.code === code;
try {
 await db.migrate(); await service.migrate(); await db.query(readFileSync(`${root}/xyuno-backend/legacy-v0/workflows.sql`, 'utf8')); await new BrowserSessions(db).migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('reporter','tenant-b','reporter','{}'),('target','tenant-a','target','{}')");
 const seed = async (id,type='account',target='target') => db.query('INSERT INTO product_reports(id,account_id,target_type,target_id,target_account_id,reason) VALUES($1,$2,$3,$4,$5,$6)',[id,'reporter',type,target,'target','合成举报']);
 for (const id of ['report-none','report-suspend','report-invalid','report-race','report-compat','report-stale']) await seed(id);
 await db.query("INSERT INTO product_posts(id,account_id,text) VALUES('post-one','target','合成动态')");
 await db.query("INSERT INTO product_comments(id,account_id,target_type,target_id,text) VALUES('comment-one','target','post','post-one','合成评论')");
 await db.query("INSERT INTO shared_works(id,account_id,kind,name,content,visibility) VALUES('publication-one','target','character','合成作品','{}','public')");
 await seed('report-publication','publication','publication-one');
 await seed('report-post','post','post-one'); await seed('report-comment','comment','comment-one');
 const body={resolution:'核实处理',action:'none',expectedRevision:1};
 await check('report list and detail use target tenant not reporter tenant',async()=>{
  const row=await service.adminHandle({actor,method:'GET',path:'/admin/v1/product/reports/report-none'}); assert.equal(row.tenant_id,'tenant-a'); assert.equal(row.revision,1);
  const list=await service.adminHandle({actor,method:'GET',path:'/admin/v1/product/reports'}); assert.equal(list.items.length,9); assert.ok(list.items.every(x=>x.tenant_id==='tenant-a'));
 });
 await check('cross tenant resolution forbidden',()=>assert.rejects(call(body,'report-cross-0001','report-none',{...actor,tenant_id:'tenant-b'}),error('not_found')));
 await check('non operator forbidden',()=>assert.rejects(call(body,'report-user-0001','report-none',{id:'user',role:'user'}),error('forbidden')));
 await check('stale revision conflicts without mutation',async()=>{await assert.rejects(call({...body,expectedRevision:2},'report-stale-0001','report-stale'),error('revision_conflict'));assert.equal((await db.query("SELECT status FROM product_reports WHERE id='report-stale'")).rows[0].status,'open');});
 const resolved=await call(body,'report-none-0001');
 await check('none resolves once and advances revision with timestamp',async()=>{assert.equal(resolved.status,'resolved');assert.equal(resolved.revision,2);assert.ok(resolved.resolved_at);assert.equal((await db.query("SELECT product_status FROM accounts WHERE id='target'")).rows[0].product_status,'active');});
 await check('exact retry returns original receipt without event repetition',async()=>{assert.deepEqual(await call(body,'report-none-0001'),JSON.parse(JSON.stringify(resolved)));assert.equal((await db.query("SELECT count(*)::int AS n FROM product_events WHERE kind='report_resolved'")).rows[0].n,1);});
 await check('changed body on existing key conflicts',()=>assert.rejects(call({...body,resolution:'另一个结论'},'report-none-0001'),error('idempotency_conflict')));
 await check('lost response recovered using original receipt',async()=>{const r=await receipt(body,'report-none-0001');assert.equal(r.found,true);assert.equal(r.result.id,'report-none');assert.equal(r.result.revision,2);});
 await check('receipt body and action mismatch rejected',()=>assert.rejects(receipt({...body,action:'suspend'},'report-none-0001'),error('idempotency_conflict')));
 await check('foreign tenant cannot query receipt',()=>assert.rejects(receipt(body,'report-none-0001','report-none',{...actor,tenant_id:'tenant-b'}),error('not_found')));
 await check('another actor cannot claim receipt',async()=>assert.deepEqual(await receipt(body,'report-none-0001','report-none',{...actor,id:'operator-other'}),{found:false}));
 await check('missing receipt remains unproven',async()=>assert.deepEqual(await receipt(body,'report-absent-0001'),{found:false}));
 await check('restricted review-ticket actor cannot query report receipt',()=>assert.rejects(receipt(body,'report-none-0001','report-none',{...actor,access:'review_tickets'}),error('permission_denied')));
 await check('invalid hide rolls back report, audit and receipt',async()=>{await assert.rejects(call({...body,action:'hide'},'report-invalid-0001','report-invalid'),error('invalid_action'));assert.equal((await db.query("SELECT status FROM product_reports WHERE id='report-invalid'")).rows[0].status,'open');assert.equal((await db.query("SELECT count(*)::int AS n FROM product_admin_requests WHERE request_id='report-invalid-0001'")).rows[0].n,0);});
 await check('post and comment hide preserve old effect',async()=>{await call({...body,action:'hide'},'report-post-0001','report-post');await call({...body,action:'hide'},'report-comment-0001','report-comment');assert.equal((await db.query("SELECT status FROM product_posts WHERE id='post-one'")).rows[0].status,'hidden');assert.equal((await db.query("SELECT status FROM product_comments WHERE id='comment-one'")).rows[0].status,'hidden');});
 await db.query("INSERT INTO browser_sessions(digest,account_id,credential,idle_until,expires_at) VALUES('session-one','target','synthetic',now()+interval '1 day',now()+interval '1 day')");
 await check('publication hide preserves withdrawal helper effect',async()=>{await call({...body,action:'hide'},'report-publication-0001','report-publication'); const p=(await db.query("SELECT * FROM shared_works WHERE id='publication-one'")).rows[0];assert.equal(p.visibility,'private');assert.equal(p.moderation_status,'taken_down');assert.equal(p.revision,1);});
 await check('ordinary admin suspend preserves account status helper effect',async()=>{await call({...body,action:'suspend'},'report-suspend-0001','report-suspend',{...actor,role:'admin'});assert.equal((await db.query("SELECT product_status FROM accounts WHERE id='target'")).rows[0].product_status,'suspended');assert.equal((await db.query("SELECT count(*)::int AS n FROM browser_sessions WHERE account_id='target'")).rows[0].n,0);});
 await check('suspend never resurrects deactivated account',async()=>{await seed('report-deactivated');await db.query("UPDATE accounts SET product_status='deactivated' WHERE id='target'");await call({...body,action:'suspend'},'report-deactivated-0001','report-deactivated');assert.equal((await db.query("SELECT product_status FROM accounts WHERE id='target'")).rows[0].product_status,'deactivated');});
 await check('concurrent distinct operators resolve only once',async()=>{const r=await Promise.allSettled([call(body,'report-race-0001','report-race'),call(body,'report-race-0002','report-race',{...actor,id:'operator-two'})]);assert.equal(r.filter(x=>x.status==='fulfilled').length,1);assert.equal(r.find(x=>x.status==='rejected').reason.code,'revision_conflict');});
 await check('direct old resolve without expectedRevision stays compatible',async()=>assert.equal((await call({resolution:'旧入口',action:'none'},'report-compat-0001','report-compat')).status,'resolved'));
 await check('historical migration infers resolved revision without invented time',async()=>{await db.query('ALTER TABLE product_reports DROP COLUMN revision');await db.query('ALTER TABLE product_reports DROP COLUMN resolved_at');await service.migrate(); await db.query(readFileSync(`${root}/xyuno-backend/legacy-v0/workflows.sql`, 'utf8'));const rows=(await db.query("SELECT status,revision,resolved_at FROM product_reports")).rows;assert.ok(rows.every(x=>x.revision===(x.status==='resolved'?2:1)&&x.resolved_at===null));});
 writeFileSync(`${root}/.runtime/business-v0-local/report-contract-verification.json`,JSON.stringify({at:new Date().toISOString(),results,count:results.length,source:`${legacy}/services/xinyuzhou-api/backend/product/operations.mjs`,isolation:'random schema in verified local v0 database; dropped after test'},null,2)+'\n');
 console.log(JSON.stringify({passed:results.length,results}));
} finally {clearInterval(service.dashboardSampler);await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);await db.pool.end();}
