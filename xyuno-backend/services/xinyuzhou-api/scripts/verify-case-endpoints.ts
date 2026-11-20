import {execFileSync} from 'node:child_process';
import {openSync,closeSync,readdirSync,mkdirSync,readFileSync,mkdtempSync,writeFileSync,cpSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {restoreCaseSource} from './case-split-source.ts';

const svc=fileURLToPath(new URL('../',import.meta.url));
const directory=mkdtempSync(join(tmpdir(),'xyuno-case-endpoints-'));
const record=fileURLToPath(new URL('../../../docs/records/case-split-20261119/',import.meta.url));
mkdirSync(record,{recursive:true});
const compiled=mkdtempSync(join(svc,'.case-dist-'));
cpSync(join(svc,'dist'),compiled,{recursive:true});
const testDirectory=compiled.slice(svc.length)+'/tests';
const target=await restoreCaseSource();
try {
  const inspector=new pg.Client({...target.config,database:'postgres'});
  try{
    await inspector.connect();
    await inspector.query('ALTER DATABASE '+target.config.database+' WITH ALLOW_CONNECTIONS false');
  } finally{await inspector.end();}
  const env={...process.env,XYUNO_ENDPOINT_REPORT_DIR:directory,XYUNO_TEST_CASE_ARCHIVE:'1',XYUNO_SPLIT_ENDPOINTS:'1',
    XYUNO_ENDPOINT_DATA_SEED:'checked-local-template',XYUNO_CASE_TEMPLATE:target.config.database,XYUNO_VERIFY_ADMIN_DENIALS:'1'};
  const files=readdirSync(join(svc,testDirectory,'endpoints')).filter(name=>name.endsWith('.test.mjs')).sort().map(name=>testDirectory+'/endpoints/'+name);
  if(process.argv.includes('--extra')) files.push(testDirectory+'/split/case-extra-endpoints.test.mjs');
  let failed=false;
  for(const file of files){
    const output=openSync(join(directory,file.split('/').pop()+'.log'),'wx',0o600);
    try {execFileSync('node',['--test',file],{cwd:svc,env,stdio:['ignore',output,output]});console.log('PASS',file);}
    catch{console.log('FAIL',file);failed=true;}
    finally{closeSync(output);}
  }
  try{execFileSync('node',['scripts/summarize-endpoints.mjs',directory],{cwd:svc,stdio:'ignore'});}catch{failed=true;}
  const summary=JSON.parse(readFileSync(join(directory,'summary.json'),'utf8'));
  // Only publish aggregate evidence. Raw historical rows, bodies and credentials stay out of the repository.
  const byRoute=new Map(summary.endpoints.map((e:any)=>[e.method+' '+e.path,e]));
  const baseline=JSON.parse(readFileSync(join(record,'baseline-business-routes.json'),'utf8'));
  const coverage=Object.entries(baseline).map(([route,source])=>{
    const actual=byRoute.get(route) as any;
    return {route,source,result:!actual?'unexercised':actual.failed?'failed':actual.success?'success':'rejection-only',cases:actual?.cases??0};
  });
  const fixtures=readdirSync(directory).filter(n=>n.endsWith('.json')&&n!=='summary.json')
    .map(name=>JSON.parse(readFileSync(join(directory,name),'utf8'))).filter(x=>x.databaseFixture);
  const result={templates:coverage.length,requests:summary.requests,passed:summary.passed,failed:summary.failed,
    runnerFailed:failed,groups:summary.groups,restoredRows:fixtures[0]?.databaseFixture.originalRows,
    externalRequestsBlocked:fixtures.reduce((a,x)=>a+(x.databaseFixture.blockedExternalRequests??0),0),coverage};
  writeFileSync(join(record,'endpoint-coverage.json'),JSON.stringify(result,null,2)+'\n');
  console.log(directory,JSON.stringify({requests:result.requests,failed:result.failed,runnerFailed:failed,
    missing:coverage.filter(x=>x.result==='unexercised').map(x=>x.route)}));
  if(failed)process.exitCode=1;
}finally{await target.close();rmSync(compiled,{recursive:true,force:true});}
