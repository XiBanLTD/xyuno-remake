import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {join,dirname} from 'node:path';
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {Database} from '../../src/data/database.ts';
import {localCaseDatabase} from '../helpers/case-split-postgres.ts';
import {deploymentRuntime,availablePort,stop,until} from './helpers/runtime.ts';
import {nginxProxy,tlsRequest} from './helpers/nginx.ts';

test('packaged business recovers one committed release through Nginx after responding Client dies',async t=>{
    const publicPort=await availablePort(), internalPort=await availablePort(), archivePort=await availablePort(), businessPort=await availablePort();
    const f=await deploymentRuntime(t,{publicOrigin:'https://127.0.0.1:'+publicPort,caseBusinessOrigin:'http://127.0.0.1:'+archivePort});
    const proxy=await nginxProxy(f.clients.map(c=>c.base),publicPort,undefined,{port:internalPort,upstreams:f.clients.map(c=>c.internalOrigin)});
    t.after(()=>proxy.close());
    const backend='http://127.0.0.1:'+internalPort;
    let lost=false, stoppedPid:number|undefined, recoveryPort:string|undefined;
    // Hold the committed internal HTTP response before Business sees it. Nginx logs
    // identify the exact responding process, allowing a precise process failure.
    const fault=http.createServer(async(req,res)=>{
        try {
            const chunks:Buffer[]=[];for await(const c of req)chunks.push(c);
            const headers=new Headers();
            for(const [k,v] of Object.entries(req.headers)) if(typeof v==='string' && !['host','connection','content-length'].includes(k)) headers.set(k,v);
            const remote=await fetch(backend+req.url,{method:req.method,headers,body:chunks.length?Buffer.concat(chunks):undefined});
            const body=await remote.text();
            if(!lost && remote.ok && req.url?.endsWith('/decision') && !req.headers['x-case-replay-only']) {
                const entry=()=>proxy.logs().trim().split('\n').filter(x=>x.includes(' '+req.url+' 200 ')).at(-1);
                // There is also a same-path replay probe. Wait for both access log entries.
                await until(()=>proxy.logs().split('\n').filter(x=>x.includes(' '+req.url+' 200 ')).length>=2);
                const hit=f.clients.find(c=>entry()?.endsWith(new URL(c.internalOrigin).host));assert.ok(hit);
                stoppedPid=hit.child.pid;await stop(hit.child,'SIGKILL');lost=true;res.destroy();return;
            }
            if(lost && req.headers['x-case-replay-only'] && remote.ok) {
                recoveryPort=proxy.logs().trim().split('\n').filter(x=>x.includes(' '+req.url+' 200 ')).at(-1)?.split(' ').at(-1);
            }
            res.writeHead(remote.status,{'content-type':remote.headers.get('content-type')||'application/json'});res.end(body);
        }catch(error){res.destroy(error as Error);}
    });
    fault.listen(0,'127.0.0.1');await once(fault,'listening');
    t.after(async()=>{fault.closeAllConnections();await new Promise<void>(r=>fault.close(()=>r()));});
    const businessPg=await localCaseDatabase();t.after(()=>businessPg.close());
    const bdb=new Database(businessPg.config,'public');t.after(()=>bdb.close());
    const ownUrl=new URL('postgresql://postgres@localhost/'+businessPg.config.database);ownUrl.searchParams.set('host',businessPg.config.host);
    const root=join(dirname(f.packageRoot),'business-admin-server');
    const scripts=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).scripts;
    function run(script:string){
        const child=spawn(process.execPath,[scripts[script].replace(/^bun run /,'')],{cwd:root,stdio:['ignore','pipe','pipe'],env:{
            PATH:process.env.PATH,HOME:f.directory,BUSINESS_ADMIN_DATABASE_URL:ownUrl.href,WEBAPP2_MANAGEMENT_URL:f.upstream,
            BUSINESS_ADMIN_SERVER_PORT:String(businessPort),CASE_ARCHIVE_INTERNAL_PORT:String(archivePort),
            ADMIN_SERVICE_TOKEN_FILE:f.adminTokenFile,CASE_ARCHIVE_TOKEN_FILE:f.archiveTokenFile,
            ADMIN_CLIENT_ORIGIN:'http://127.0.0.1:'+(fault.address() as {port:number}).port}});
        let log='';child.stdout.on('data',c=>log+=c);child.stderr.on('data',c=>log+=c);return {child,log:()=>log};
    }
    const migration=run('migrate');await once(migration.child,'exit');assert.equal(migration.child.exitCode,0,migration.log());
    const business=run('start');t.after(()=>stop(business.child));
    assert.equal(new Set([...f.clients.map(c=>c.child.pid),business.child.pid]).size,3);
    const admin='http://127.0.0.1:'+businessPort;
    await until(async()=>{assert.equal(business.child.exitCode,null,business.log());return fetch(admin+'/readyz').then(r=>r.ok,()=>false);});
    async function user(path:string,body:unknown,key=randomUUID()) {
        const r=await tlsRequest(proxy.base,'/webapp2/api/v1/'+path,proxy.ca,'POST',body,{Authorization:'Bearer '+f.token(),'Idempotency-Key':key,Origin:proxy.base});
        assert.equal(r.status,200,r.text);return r.body;
    }
    const work=await user('works',{kind:'character',name:'独立实例故障验收',content:{identity:'角色',opening:'开场'}});
    const key=randomUUID(), submission={work_id:work.id,visibility:'public'},pub=await user('publications',submission,key);
    assert.equal((await user('publications',submission,key)).review_id,pub.review_id);
    assert.equal(new Set(proxy.logs().split('\n').filter(x=>x.startsWith('POST /api/v1/publications 200 ')).map(x=>x.split(' ').at(-1))).size,2);
    const path='/admin/v1/product/reviews/'+pub.review_id+'/decision', decisionKey=randomUUID();
    const decide=()=>f.request(admin,'POST',path,{status:'approved',age_rating:'general'},{actor:'root',key:decisionKey});
    const first=await decide();assert.ok(first.status>=500,JSON.stringify(first.body));assert.ok(lost);
    const survivor=f.clients.find(c=>c.child.pid!==stoppedPid)!;
    // Let passive upstream health checks observe the dead socket before replay.
    for(let i=0;i<2;i++) await fetch(backend+'/internal/v1/test-upstream-health');
    const retry=await decide();assert.equal(retry.status,200,JSON.stringify(retry.body));
    assert.equal(recoveryPort,new URL(survivor.internalOrigin).host);
    const effect=await f.db.query("SELECT count(*)::int n FROM product_events WHERE resource_id=$1 AND kind='work_reviewed'",[pub.review_id]);assert.equal(effect.rows[0].n,1);
    const archive=await bdb.query("SELECT status FROM business_archive.case_files WHERE domain='review' AND case_id=$1",[pub.review_id]);assert.deepEqual(archive.rows,[{status:'approved'}]);
    const intents=await bdb.query("SELECT state FROM business_archive.case_decisions WHERE request_key=$1",[decisionKey]);assert.deepEqual(intents.rows,[{state:'applied'}]);
    await until(async()=>!(await f.db.query("SELECT 1 FROM case_archive_outbox WHERE case_id=$1 AND acknowledged_at IS NULL",[pub.review_id])).rowCount,45000);
});
