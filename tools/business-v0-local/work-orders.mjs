// Separate loopback-only archive/process for v0. Legacy remains authoritative.
import { readFileSync,writeFileSync,existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
const root=fileURLToPath(new URL('../../',import.meta.url)).replace(/\/$/,'');
const runtime=root+'/.runtime/business-v0-local';
const require=createRequire(root+'/xyuno-backend/services/xinyuzhou-api/package.json');
const {default:pg}=await import(require.resolve('pg'));
const local=JSON.parse(readFileSync(root+'/.runtime/dev-admin/environment.json','utf8'));
const postgres=new URL(local.WEBAPP2_DATABASE_URL);
if(postgres.hostname!=='localhost'||!postgres.searchParams.get('host')?.startsWith('/private/tmp/xyuno-admin-pg-')) throw Error('Expected isolated local PostgreSQL socket');
const file=runtime+'/baseline-work-orders.json';
const targetId='legacy-local-18084-19190';
let metadata;
if(existsSync(file)) metadata=JSON.parse(readFileSync(file,'utf8'));
else{
    metadata={database:'xyuno_v0_orders_'+randomBytes(6).toString('hex'),targetId,origin:'http://127.0.0.1:18084',management:'http://127.0.0.1:19190',port:18188};
    const client=new pg.Client({connectionString:postgres.href});await client.connect();
    try{await client.query('CREATE DATABASE "'+metadata.database+'"');}finally{await client.end();}
    writeFileSync(file,JSON.stringify(metadata,null,2)+'\n',{mode:0o600});
}
if(metadata.targetId!==targetId||!/^xyuno_v0_orders_[0-9a-f]{12}$/.test(metadata.database)||metadata.origin!=='http://127.0.0.1:18084'||metadata.management!=='http://127.0.0.1:19190'||metadata.port!==18188) throw Error('Unexpected v0 workflow target');
postgres.pathname='/'+metadata.database;
const child=spawn('bun',[root+'/tools/business-v0-local/work-orders-server.ts'],{cwd:root,env:{PATH:process.env.PATH,V0_ORDERS_DATABASE_URL:postgres.href},stdio:'inherit'});
writeFileSync(runtime+'/work-orders-parent.pid',String(process.pid)+'\n');
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>child.kill(signal));
child.once('exit',code=>process.exit(code??1));
