import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn,execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir,userInfo} from 'node:os';
import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import pg from 'pg';
import {localCaseDatabase} from '../helpers/case-split-postgres.ts';

async function port() {
    const socket=createServer();
    socket.listen(0,'127.0.0.1');
    await once(socket,'listening');
    const value=(socket.address() as {port:number}).port;
    await new Promise<void>(resolve=>socket.close(()=>resolve()));
    return value;
}
function url(config:{host:string;database:string;port:number;user?:string}) {
    const result=new URL('postgresql://localhost/'+config.database);
    result.username=config.user ?? userInfo().username;
    result.port=String(config.port);
    result.searchParams.set('host',config.host);
    return result.toString();
}
test('two installed release directories independently migrate, start and deliver restored evidence',{timeout:45000},async () => {
    const releases=process.env.XYUNO_CASE_RELEASE_DIR;
    assert.ok(releases,'XYUNO_CASE_RELEASE_DIR must point to the freshly unpacked and installed artifacts');
    const client=await localCaseDatabase(), business=await localCaseDatabase();
    const directory=mkdtempSync(join(tmpdir(),'case-release-'));
    const newKey=(name:string)=>{const path=join(directory,name);writeFileSync(path,randomBytes(32).toString('hex'),{mode:0o600});return path;};
    const adminKey=newKey('admin'),captureKey=newKey('capture'),credential=newKey('client');
    console.log('release smoke isolated databases:',client.config.database,business.config.database);
    const cPort=await port(), bPort=await port(), ci=await port(), bi=await port();
    const common={PATH:process.env.PATH,ADMIN_SERVICE_TOKEN_FILE:adminKey,CASE_ARCHIVE_TOKEN_FILE:captureKey};
    const cEnv={...common,CLIENT_DATABASE_URL:url(client.config),WEBAPP2_SERVICE_TOKEN_FILE:credential,
        CASE_ARCHIVE_BUSINESS_ORIGIN:'http://127.0.0.1:'+bi,CLIENT_SERVER_PORT:String(cPort),ADMIN_INTERNAL_PORT:String(ci)};
    const bEnv={...common,BUSINESS_ADMIN_DATABASE_URL:url(business.config),ADMIN_CLIENT_ORIGIN:'http://127.0.0.1:'+ci,
        BUSINESS_ADMIN_SERVER_PORT:String(bPort),CASE_ARCHIVE_INTERNAL_PORT:String(bi)};
    const cDir=join(releases,'client-server'),bDir=join(releases,'business-admin-server');
    const commands=(name:string,args:string[],env:NodeJS.ProcessEnv)=>execFileSync(process.execPath,['run',...args],{cwd:name,env,encoding:'utf8',timeout:30000});
    const clients=[new pg.Client(client.config),new pg.Client(business.config)];
    const children:ReturnType<typeof spawn>[]=[];
    try {
        await Promise.all(clients.map(c=>c.connect()));
        commands(cDir,['migrate'],cEnv);
        commands(bDir,['migrate'],bEnv);
        await clients[0].query("INSERT INTO webapp2.accounts(id,tenant_id,upstream_user_id) VALUES('release-a','local','up'); INSERT INTO webapp2.product_creators(id,account_id,status,statement) VALUES('release-case','release-a','pending','retained')");
        const staged=JSON.parse(commands(cDir,['case-archive','stage'],cEnv));
        assert.equal(staged.staged.creator,1);
        assert.equal((await clients[1].query("SELECT to_regclass('webapp2.accounts') AS t")).rows[0].t,null);
        assert.equal((await clients[0].query("SELECT to_regclass('business_archive.case_files') AS t")).rows[0].t,null);
        for(const [cwd,env] of [[bDir,bEnv],[cDir,cEnv]] as const)
            children.push(spawn(process.execPath,['run','src/main.ts'],{cwd,env,stdio:'inherit'}));
        let delivered=false;
        for(let i=0;i<120&&!delivered;i++) {
            if(children.some(p=>p.exitCode!==null))throw Error('packaged service exited before readiness');
            const ready=await Promise.all([cPort,bPort].map(p=>fetch('http://127.0.0.1:'+p+'/readyz').then(r=>r.ok).catch(()=>false)));
            if(ready.every(Boolean) && (await clients[1].query("SELECT 1 FROM business_archive.case_files WHERE case_id='release-case' AND evidence->>'statement'='retained'")).rowCount) {
                const [row]=(await clients[0].query("SELECT acknowledged_at FROM webapp2.case_archive_outbox WHERE case_id='release-case'")).rows;
                delivered=!!row.acknowledged_at;
            }
            if(!delivered)await delay(150);
        }
        assert.ok(delivered,'Business restored case and Client must have durable ACK');
        assert.equal(JSON.parse(commands(cDir,['case-archive','check-rollback'],cEnv)).domains[0].pending,'0');
        commands(bDir,['migrate','--check-rollback'],bEnv);
    } finally {
        await Promise.all(children.map(async p=>{if(p.exitCode===null){const done=once(p,'exit');p.kill('SIGTERM');await done;}}));
        await Promise.all(clients.map(c=>c.end()));
        await business.close();await client.close();rmSync(directory,{recursive:true,force:true});
    }
});
