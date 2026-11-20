import {endpointFixture} from './endpoint-fixture.mjs';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

// Run from the repository root with the project development PostgreSQL running:
// bun xyuno-backend/services/xinyuzhou-api/tests/helpers/workflow-browser-demo.mjs --seed
// Open http://127.0.0.1:5199/work-orders and sign in with the fixture token mk-root-fixture.
// Interactive commands: seed creates demo cases, verify reads their outcomes, stop drops this run's two random databases.
process.env.XYUNO_TEST_CASE_ARCHIVE='1';
process.env.XYUNO_SPLIT_ENDPOINTS='1';
for (const name of ['XYUNO_CASE_TEMPLATE','XYUNO_ENDPOINT_DATA_SEED','XYUNO_ENDPOINT_SCHEMA_ARCHIVE']) delete process.env[name];
const token=randomUUID(), objects=new Map(), signed=new Map(), cleanup=[];
let fixture, vite;
const people=[{id:'operator-root',role:'superadmin',name:'演示管理员',disabled:false},
    {id:'tenant-a',role:'admin',tenant_id:'tenant-a',name:'演示审核员',disabled:false}];
const assetStorage={
    put:async(k,v)=>objects.set(k,Buffer.from(v)), delete:async k=>objects.delete(k), read:async k=>objects.get(k),
    sign:k=>{const key=randomUUID();signed.set(key,k);return fixture.upstream+'/demo-assets/'+key;}
};
async function upstreamHandler(req,res){
    const url=new URL(req.url,'http://localhost');
    if(url.pathname.startsWith('/demo-assets/')){
        const bytes=objects.get(signed.get(url.pathname.split('/').at(-1)));
        res.writeHead(bytes?200:404,{'Content-Type':'image/webp'});res.end(bytes);return true;
    }
    if(!url.pathname.startsWith('/api/admin-users'))return false;
    if(req.headers.authorization!=='Bearer mk-root-fixture'){res.writeHead(403);res.end();return true;}
    const data=url.pathname==='/api/admin-users'?{items:people.filter(p=>p.name.includes(url.searchParams.get('q')||'')||p.id.includes(url.searchParams.get('q')||''))}:people.find(p=>p.id===url.pathname.split('/').at(-1));
    res.writeHead(data?200:404,{'Content-Type':'application/json'});res.end(JSON.stringify(data));return true;
}
async function stop(){vite?.kill();for(const fn of cleanup.reverse())await fn();}
try{
    fixture=await endpointFixture({after:fn=>cleanup.push(fn)},'workflow_browser_demo',{caseArchive:true,separateAdminDatabase:true,generationSubmissionTokens:{'tenant-a':token},upstreamHandler,assetStorage});
    const frontend=fileURLToPath(new URL('../../../../../xyuno-business-admin/',import.meta.url));
    vite=spawn('node',['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5199','--strictPort'],{cwd:frontend,stdio:['ignore','inherit','inherit'],env:{...process.env,BUSINESS_ADMIN_AUTH_TARGET:fixture.upstream,BUSINESS_ADMIN_API_TARGET:fixture.adminBase,VITE_ADMIN_AUTH_MODE:'legacy'}});
    console.log('Fixture ready; login with local test token mk-root-fixture. Enter seed, verify or stop.');
    const run=async line=>{
        if(line==='stop')return false;
        if(['seed','verify'].includes(line)){
            const module=await import('./workflow-browser-seed.mjs');
            await module[line](fixture,token);
        }
        return true;
    };
    if(process.argv.includes('--seed'))await run('seed');
    const rl=createInterface({input:process.stdin});
    process.once('SIGTERM',()=>rl.close());process.once('SIGINT',()=>rl.close());
    for await(const line of rl){try{if(!await run(line.trim()))break;}catch(e){console.error(e);}}
}finally{await stop();}
