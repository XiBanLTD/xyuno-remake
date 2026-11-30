// Isolated test adapter around the actual legacy v0 server. Never use with a live DB.
import { registerHooks, createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
const legacy = '/app/xyuno';
const deps = '/app/dependencies';
const database = process.env.DATABASE_URL;
if (new URL(database).pathname !== '/xyuno_sim_v0_20261130') throw new Error('Only isolated simulation database allowed');
const origin = 'http://127.0.0.1:18400';
const token = readFileSync('/run/secrets/ingest.token', 'utf8').trim();
const adminToken = readFileSync('/run/secrets/admin.token', 'utf8').trim();
const ginToken = readFileSync('/run/secrets/gin.token', 'utf8').trim();
if (token.length < 32 || adminToken.length < 32) throw new Error('Missing simulation credentials');
const authorized = (req, expected) => {
  const actual = Buffer.from(req.headers.authorization || '');
  const wanted = Buffer.from(`Bearer ${expected}`);
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
};
const contracts = JSON.parse(readFileSync(`${legacy}/packages/xinyuzhou-contracts/package.json`)).exports;
registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@xinyuzhou/contracts' || specifier.startsWith('@xinyuzhou/contracts/')) {
    const key = specifier === '@xinyuzhou/contracts' ? '.' : `.${specifier.slice('@xinyuzhou/contracts'.length)}`;
    if (!contracts[key]) throw new Error('Unknown contract export');
    return { url: pathToFileURL(`${legacy}/packages/xinyuzhou-contracts/${contracts[key]}`).href, shortCircuit: true };
  }
  if (context.parentURL?.startsWith('file:///app/xyuno/') && !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:')) return next(specifier, {...context, parentURL:`file://${deps}/package.json`});
  return next(specifier, context);
}});
const { default: pg } = await import(pathToFileURL(createRequire(`${deps}/package.json`).resolve('pg')).href);
const pool = new pg.Pool({connectionString:database});
// Disable the real v0 job runner before server construction. There is no source/live worker.
const { JobsService } = await import(`${legacy}/services/xinyuzhou-api/backend/jobs/service.mjs`);
JobsService.prototype.start = function () {
  // Native readiness requires the lifecycle timer; this inert timer never kicks a job.
  this.stopped = false;
  this.timer = setInterval(() => {}, 2147483647);
  this.timer.unref();
};
const realFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const management = url.origin === origin && url.pathname === '/api/bootstrap';
  const ginRead = url.origin === 'http://127.0.0.1:18401' && /^\/internal\/v1\/business-admin\/product\/accounts\/demo-gin-[a-f0-9]{32}$/.test(url.pathname) && (!options?.method || options.method === 'GET');
  if (!management && !ginRead) throw new Error('External requests disabled in isolated v0');
  return realFetch(input,options);
};
const { createXinyuzhouServer } = await import(`${legacy}/services/xinyuzhou-api/server.mjs`);
const server = createXinyuzhouServer({schema:'webapp2',assetStorage:null,config:{postgres:database,upstream:'http://127.0.0.1:1',management:origin,credentialFile:'/run/secrets/admin.token',legacyMode:'none',emailAuth:null}});
const native = server.listeners('request')[0];
server.removeAllListeners('request');
const send = (res,status,body) => {res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body));};
async function initialize() {
  for (let i=0;i<100;i++) {
    if(await server.business.health()) break;
    if(i===99) throw new Error('v0 native migrations failed');
    await new Promise(r=>setTimeout(r,100));
  }
  await pool.query('CREATE TABLE IF NOT EXISTS webapp2.sim_ingest(type text NOT NULL,id text NOT NULL,revision bigint NOT NULL,payload jsonb NOT NULL, PRIMARY KEY(type,id))');
}
await initialize();
function valid(item) {
  if (!item || !['account.summary','account.stats'].includes(item.type) || item.schema_version!==1 || !/^demo-gin-[a-f0-9]{32}$/.test(item.entity_id||'') || !/^[1-9][0-9]{0,14}$/.test(item.revision||'') || !item.data || typeof item.data!=='object') return false;
  const d=item.data;
  if(item.type==='account.summary') return d.tenant_id==='demo-gin' && d.status==='active' && typeof d.display_name==='string' && d.display_name.length<=200 && d.registration_source==='admin' && /^[a-f0-9]+@example\.invalid$/.test(d.email||'') && typeof d.is_beta==='boolean' && Number.isFinite(Date.parse(d.created_at));
  return ['online_ms','used_data_bytes'].every(k=>/^[0-9]{1,15}$/.test(d[k]||'')) && Number.isFinite(Date.parse(d.last_active_at));
}
server.on('request',async(req,res)=>{
  const url=new URL(req.url,origin);
  if(url.pathname.startsWith('/simulation/verify-source/')) {
    if(!authorized(req,adminToken))return send(res,401,{code:'unauthorized'});
    const id=url.pathname.slice('/simulation/verify-source/'.length);
    if(req.method!=='GET'||!/^demo-gin-[a-f0-9]{32}$/.test(id))return send(res,400,{code:'demo_data_only'});
    try {
      const row=(await pool.query(`SELECT a.id,a.display,a.tenant_id,s.total_ms::text AS online_ms,s.last_active_at FROM webapp2.accounts a JOIN webapp2.account_activity s ON s.account_id=a.id WHERE a.id=$1 AND a.tenant_id='demo-gin'`,[id])).rows[0];
      if(!row)return send(res,404,{code:'local_account_not_found'});
      const actor=Buffer.from(JSON.stringify({id:'sim-v0-reader',role:'superadmin',tenant_id:null})).toString('base64url');
      const sourcePath='/internal/v1/business-admin/product/accounts/'+id;
      const response=await fetch('http://127.0.0.1:18401'+sourcePath,{headers:{Authorization:`Bearer ${ginToken}`,'X-Review-Actor':actor},signal:AbortSignal.timeout(5000),redirect:'error'});
      if(!response.ok)return send(res,502,{code:'gin_read_failed',upstream_status:response.status});
      const source=(await response.json()).data;
      const checks={id:source?.id===row.id,tenant:source?.tenant_id===row.tenant_id,name:source?.display?.name===row.display.name,online_ms:String(source?.online_ms)===row.online_ms,last_active_at:Date.parse(source?.last_active_at)===row.last_active_at.getTime()};
      const matched=Object.values(checks).every(Boolean);
      console.log(JSON.stringify({event:'v0_process_gin_readback',account_id:id,destination:'127.0.0.1:18401',upstream_status:response.status,matched}));
      return send(res,matched?200:409,{code:matched?'ok':'source_mismatch',test_adapter:true,account_id:id,source:'gin-v0',destination:'127.0.0.1:18401',checks,matched});
    }catch(error){console.error('v0 readback failed',error.code||error.message);return send(res,502,{code:'gin_read_failed'});}
  }
  if(url.pathname==='/api/bootstrap') return authorized(req,adminToken) ? send(res,200,{test_only:true,principal:{id:'sim-v0-reader',role:'superadmin'}}) : send(res,401,{code:'unauthorized'});
  if(url.pathname==='/internal/v1/ingest/entities') {
    if(!authorized(req,token)) return send(res,401,{code:'unauthorized'});
    if(req.method!=='POST') return send(res,405,{code:'method_not_allowed'});
    let client;
    try {
      let size=0;const chunks=[];
      for await(const chunk of req){size+=chunk.length;if(size>1048576)return send(res,413,{code:'request_too_large'});chunks.push(chunk);}
      let body;try{body=JSON.parse(Buffer.concat(chunks));}catch{return send(res,400,{code:'invalid_json'});}
      if(!Array.isArray(body.items)||body.items.length<1||body.items.length>500||![null,'1','0','true','false'].includes(url.searchParams.get('dry_run')))return send(res,400,{code:'invalid_batch'});
      if(!body.items.every(valid))return send(res,400,{code:'demo_data_only'});
      const dry=['true','1'].includes(url.searchParams.get('dry_run'));
      client=await pool.connect();await client.query('BEGIN');await client.query("SET LOCAL search_path TO webapp2,public");
      const results=[];
      for(const [index,item] of body.items.entries()){
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[item.entity_id]);
        const old=(await client.query('SELECT revision::text,payload FROM sim_ingest WHERE type=$1 AND id=$2',[item.type,item.entity_id])).rows[0];
        let result='accepted';
        if(old && BigInt(old.revision)>BigInt(item.revision))result='stale';
        else if(old && old.revision===item.revision)result=isDeepStrictEqual(old.payload,item.data)?'duplicate':'rejected';
        if(result==='accepted'){
          if(item.type==='account.summary')await client.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,display,product_status,created_at) VALUES($1,'demo-gin',$1,$2,'active',$3) ON CONFLICT(id) DO UPDATE SET display=EXCLUDED.display`,[item.entity_id,JSON.stringify({name:item.data.display_name}),item.data.created_at]);
          else {
            const account=(await client.query("SELECT 1 FROM accounts WHERE id=$1 AND tenant_id='demo-gin'",[item.entity_id])).rowCount;
            if(!account)result='rejected';
            else await client.query(`INSERT INTO account_activity(account_id,total_ms,last_active_at) VALUES($1,$2,$3) ON CONFLICT(account_id) DO UPDATE SET total_ms=EXCLUDED.total_ms,last_active_at=EXCLUDED.last_active_at`,[item.entity_id,item.data.online_ms,item.data.last_active_at]);
          }
          if(result==='accepted')await client.query('INSERT INTO sim_ingest(type,id,revision,payload) VALUES($1,$2,$3,$4) ON CONFLICT(type,id) DO UPDATE SET revision=EXCLUDED.revision,payload=EXCLUDED.payload',[item.type,item.entity_id,item.revision,JSON.stringify(item.data)]);
        }
        results.push({index,result});
      }
      await client.query(dry?'ROLLBACK':'COMMIT');
      return send(res,200,{code:'ok',data:{results,dry_run:dry}});
    }catch(error){if(client)await client.query('ROLLBACK');console.error('simulation ingest failed',error.code||error.message);return send(res,500,{code:'ingest_failed'});}finally{client?.release();}
  }
  if(req.method==='GET' && (['/healthz','/readyz','/admin/v1/product/session'].includes(url.pathname)||/^\/admin\/v1\/product\/accounts(?:\/demo-gin-[a-f0-9]{32})?$/.test(url.pathname))) return native(req,res);
  return send(res,405,{code:'simulation_read_only'});
});
await new Promise(r=>server.listen(18400,'127.0.0.1',r));
console.log(JSON.stringify({service:'native-v0-business-simulation',port:18400,database:'xyuno_sim_v0_20261130',workers:false,source:`${legacy}/services/xinyuzhou-api/server.mjs`}));
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>pool.end()));
